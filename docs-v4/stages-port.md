# V4.6 — stage wiring + calibration re-derivation (stages.ts)

The V4.3 stage signatures (`orient()` / `layout()` / `plan()` in
`lib/pipeline/stages.ts`) were deliberately unwired stubs and
`runMultiPart` (`lib/pipeline/multipart.ts`) was the only entry
point. V4.6 wires the stages so the pipeline drives the ported
modules (`orient.ts`, `layout.ts`, `toolplan.ts`) directly — and
re-derives the calibration pairs (estimate vs motion) on the TS
build against the V4.1 baseline (`docs-v4/baseline-timings.json`).
The stages and `runMultiPart` agree on every fixture: same
orientations, same layouts, same plans. (The V4.6 acceptance:
layout (21.35,21.35)/(85.05,21.35), suggested 160×90×10, Plan A
455.6 s / 7.6 min — exact, on the real container; Kookabus plan
order unchanged, drill plan is A.)

## What lives where

- `lib/pipeline/stages.ts` (rewritten) — `orient()` / `layout()` /
  `plan()` wired; `runPipeline(ctx, stepPath, opts?)` threads
  `PipelineOptions` (`auto`, `partsCfg`, `cfgFile`, `material`,
  `mode`, `only`, `minTool`, `plan`). `classify()` is unchanged
  (it returns the as-is job; orient does the searching).
- `lib/pipeline/multipart.ts` — exported `classifyPart`,
  `solidSortKey`, `compareSortKey` (previously module-private)
  for the stages to use. No cycle: multipart.ts does not import
  stages.ts; import lint allows same-layer deep imports.
- `lib/model/job.ts` — `PartInfo` gains optional `raw_bbox_mm?:
  {x_min, y_min, z_min, x_max, y_max, z_max}` — the searched
  solid's bbox in the part's local frame, UNROUNDED (see § "The
  raw-bbox mechanism").
- `lib/pipeline/stages.test.ts` — 8 tests (was 5): container
  auto, real container acceptance, eight_parts non-auto, label
  entries rename, classify() untouched, plus the three new ones
  — machined raw height, eight_parts flags, kookabus
  translation (see § "Tests").
- `docs-v4/parity/run-stages-parity.ts` — the stages parity +
  calibration runner (see § "The harness"). Runs the four stages
  directly per fixture (runPipeline stays blocked on `guides()`,
  V4.8), diffs the Job against the multipart-ref manifest at
  1e-9, builds the merged DXF, and re-derives estimate/motion/
  moves against the V4.1 baseline. Exit code = failed fixtures.

## The seam: why the stages operate on the Job, not a manifest

V4.3's stage boundaries assume separable stages, but the
multi-part assembly interleaves search → pre-pass → pack →
final-classify → plan. The Job↔manifest conversion is V4.7's —
do NOT build it here. The stages operate on the Job directly,
calling the same ported functions `runMultiPart` calls. No
manifest exists on the stages path.

- **`orient(ctx, job, opts?)`** ALWAYS runs the full prepare
  loop (transforms + fit checks + bottom-align + export +
  re-classify) for every part, auto or not — the search loop
  alone is conditional on auto. (`runMultiPart` bottom-aligns
  + re-classifies even for non-auto jobs; verified against the
  eight_parts classify-ref vs multipart-ref stocks.) Non-auto
  returns no `orientation_search` keys. Per solid: import
  `job.source_step`, sort solids by bbox-min (`solidSortKey`,
  `compareSortKey`), match each sorted solid to a job part by
  as-is stock bbox (tolerance 1e-6, must be unique, else
  `internal_error`). Search uses the oracle (`classifyStep` in
  mode manifest, minTool, maxDrill 20.0, `only`; the oracle
  classifies against the config material, never `--material`).
  Entry transforms (flipX/flipY/rotZ from partsCfg entries,
  indexed by sorted position; explicit = `flip_x`/`flip_y`/
  `rotate_z_deg` key present or `auto: false`) apply on top of
  `bestSolid`; bottom-align (dz = −bb.zmin, only when
  `align_z` is "bottom" and zmin ≠ 0, mirroring
  `runMultiPart`'s nonzero guard on the `located` call);
  export part STEP to `parts/<prefix>.step`; re-classify via
  `classifyPart` (mode `opts.mode ?? "full"`) in a temp dir;
  replace the job's part fields/layers/flags (replicating
  `classifyStep`'s `PartInfo` construction exactly, including
  `profile_tool_dia_mm: 0`, `pack_rotate_z_deg: 0`,
  `x_mm`/`y_mm` = stock min); refresh `job.outputs`
  (recompute hashes for rewritten per-part artifacts, add
  `parts/<prefix>.step`, drop orphaned old-name entries);
  `writeJob`.
  - **Rename handling (the footprint-area re-sort):** when
    `autoMode && partEntries.length === 0`, `runMultiPart`
    re-sorts items by footprint area (largest first, stable)
    AFTER the search, and names parts positionally
    (`P<nn>_<label>`). `orient()` mirrors the re-sort,
    computes the positional prefix per item, and renames any
    part whose name changes (two-phase dir moves via
    `.camwise-rename-tmp`, map-based single-pass layer/output
    fixes so a P01↔P02 swap cannot corrupt, stale
    `<oldName>.dxf` removed since re-classification rewrites
    it under the new name; `depends_on` renamed too). On the
    five fixtures no rename fires (auto fixtures have equal
    footprints; the rest are non-auto with no entries). Part
    STEPs are in the part's local frame — searched +
    bottom-aligned — NOT sheet frame; sheet placement lives
    in the Job.
- **`layout(ctx, job, opts?)`** scalars mirror `runMultiPart`
  (margin via `clampMarginMm`, material parsed with
  `usage_error` on bad spec, `usableArea`, `webMinMm`,
  `checkMarginWeb` → `usage_error`, `pinClearanceMm`,
  `twoSided` = partsCfg → cfgFile → false, `pinDia` = cfgFile
  → partsCfg → `DEFAULT_PIN_DIAMETER_MM` (6.0) — note: NOT
  `config.pin_diameter_mm`, mirroring `runMultiPart`
  exactly). Profile tools from the Job: pre-pass
  `planTools(job.layers, settings, partMinDims, partZTops)` →
  chosen pre-plan → `planProfileTools`, falling back to
  per-part `profileToolDiameter` when no plan (source string
  `plan <id>` or `"fit-rule maxima (no merged plan)"`). Packs
  via `packShelf` (`PackError` → `fit_error`); scene layout
  keeps scene XY with the union fit check computed from
  `job.parts[].stock` (after `orient()` the stocks ARE the
  scene stocks — search rotates about the centre,
  bottom-align moves Z only). Suggested material via
  `requiredUsableExtents` + `suggestMaterial` when no material
  given. Pins for two-sided only. Writes `job.layout`
  (`x_mm`/`y_mm` = `pyRound(margin + placement, 3)`),
  `job.spacing` (rule `"max(gap_mm, D_A + D_B +
  web_min_mm)"`, the exact edge-inset string from
  `runMultiPart`, `check: null`), `job.suggested_material`,
  `job.usable_area_mm`, `job.registration_pins`. Translates
  the part stock into sheet frame AND the holes (`cx`/`cy`),
  drill-layer `centres`, and `est.bbox_mm` (see § "Found
  differences" 2 and § "The raw-bbox mechanism"). Scene layout
  sets `x_mm`/`y_mm` = null, `profile_tool_dia_mm` = null,
  `pack_rotate_z_deg` = 0. `rotate_z_deg` becomes entry rotZ +
  pack rotZ (layout adds the pack rotation to the orient-set
  entry rotation).
- **`plan(ctx, job, opts?)`** `planTools(job.layers, settings,
  partMinDims, partZTops)` → `choosePlan` → sort `job.layers`
  into chosen order (order map, `?? 99` fallback, exactly as
  `runMultiPart`) → `job.tool_plan`; empty-plan branch appends
  the `TOOL PLAN: … — no tool recommendations; gadget falls
  back to its TOOLS table` flag. Spacing re-check (only when
  `job.layout.length > 0` + plans + chosen): reconstruct
  `PackPlacement[]` from `job.layout` (x = x_mm − margin),
  `actualDias` via `planProfileTools(chosen)`, `verifySpacing`
  + `verifyEdgeInsets` (when material + usable exist) →
  `fit_error` with the exact `runMultiPart` message, else
  `job.spacing.check = "verified against plan <id> (profile
  tools <name> <dia> mm, …)"` with entries sorted by part
  name, `pyFormatFixed(v, 2)`.

No fixture pack-rotates (all `rotate_z_deg` 0 in multipart
refs). The notch-band code in `toolplan.ts` (~lines 490–600)
is rotation-sensitive in principle — if a future fixture
pack-rotates a notched part, `plan()` must account for the
pack rotation in notch bboxes (follow-up, § "Follow-ups").

Per-part artifacts are local-frame by design (they describe
the part STEPs `orient()` wrote); only the Job is sheet-frame
after `layout()`. The V4.5 multipart runner's per-part
comparisons do not apply to the stages path.

## Found differences (stages vs runMultiPart) — fixed at the root

### 1. `depends_on` not prefixed (eight_parts Plan A 675.8 s vs 674.0 s)

Symptom: stages Plan A cutting 675.8 s vs ref 674.0 s; the
only differing layer was
`P08_P08__DRILL_D8.00_D6.00_START5.00` (3.5 s vs 1.7 s).
Cause: `orient()`'s layer rebuild copied `...rest`
(including `depends_on`) without prefixing it, so the drill's
`depends_on` read `POCKET_D5.00` instead of
`P08_P08__POCKET_D5.00`; `planTools`' `_layer_names` set
never contained the target, so the drill plunged from the top
instead of rapiding down through its pocket. Fix: prefix
`depends_on` in `orient()`'s rebuild AND in `classifyStep`'s
job-layer construction (same latent bug; V4.4 parity never
covered it because classify-ref holds per-part dirs only, no
merged job manifest). Python prefixes it at both merge sites
(`multi_part.py:343` and `:542`); TS `prefixLayers` does the
same. Test asserts the drill's `depends_on` is
`P08_P08__POCKET_D5.00` and Plan A is 674.0 s exactly.

### 2. `layout()` translated only the stock (machined motion 239.8 s vs 237.1 s)

Symptom on machined: holes `(-50,-30)` vs ref
`(31.35,31.35)`, drill centres local vs sheet, motion 239.8 s
vs baseline 237.1 s (generator drilled at local coords).
Fix: `layout()` now also translates `part.holes[].cx/cy`,
each layer's `centres`, and `est.bbox_mm` by the same (dx,
dy). Motion improved to 237.9 s (still 0.8 s off — the
machined baseline is single-part, see § "Calibration").

## The raw-bbox mechanism

One mechanism explains the machined suggested thickness, the
real_container motion, the kookabus holes/centres/notches, and
most of the manifest diffs: **the classifier rounds the stock
to 3 dp, losing the ~1e-7 OCCT noise, while `runMultiPart`'s
final classify measures the moved solid and keeps the raw
values.** The raw values decide ceil boundaries and tie-breaks
downstream. `orient()` therefore carries the searched solid's
bbox unrounded (`PartInfo.raw_bbox_mm`, from the per-face-union
bbox — bit-identical to Python's `bounding_box()` per
`lib/geometry/bbox.ts`, including the 14.0000001 noise), and
`layout()` + the harness DXF builder use it.

- **Machined suggested thickness (14 vs 15).** build123d shows
  the machined solid's raw bbox height is **14.0000001**
  (zmin 0.0, zmax 14.0000001); `runMultiPart` passes the raw
  bbox height to `suggestMaterial`, whose `ceilTo(maxHeight,
  1)` rounds 14.0000001 up to 15. The classifier's stock
  rounds everything to 3 decimals, so the Job's `height_mm`
  is exactly 14.0. Fixed by carrying the raw height;
  `layout()` uses it for `suggestMaterial`'s `maxH` (falls
  back to `height_mm` when `raw_bbox_mm` is absent).
  Machined suggested thickness is now 15.
- **Real container profile centre (44.3500001, not 44.35).**
  The raw local bbox min is (-23.0000001, -23.0000001), so
  the raw dx/dy are 44.3500001. The ref DXF's profile CIRCLE
  centres are 44.3500001; the stages DXF had 44.35 (P01) and
  44.350000000000016 (P02 — a float artifact of the
  translation). The generator's `buildProfile` rotates each
  contour to start at its farthest point (`farthestPoint`,
  `ts/toolpaths.ts:188` — on a circle all points tie, so the
  winner is decided by floating-point ties in the sampled
  vertex order), and the 1e-7 centre difference flips the
  tie-break: the stages profile entered at 115°, the ref at
  240° (motion 220 vs 218.8, all in profile: 56.8 vs 55.6 s;
  drill 33.8 and pocket 129.4 identical). The harness DXF
  builder now translates by the raw dx/dy and rounds the
  translated coordinates to 7 dp (the OCCT noise level — see
  § "The harness"), which puts the centre at 44.3500001
  exactly; the entry point is now 240° and the motion is
  218.8.
- **Kookabus holes / centres / notches.** The ref rounds
  sheet-frame hole centres to 2 dp, the stages kept 3 dp
  (systematically +0.005). Fixed by re-rounding holes and
  drill-layer `centres` to 2 dp after translation in
  `layout()` (`pyRound` verified to match Python's round on
  every observed value: 79.025→79.03, 50.025→50.02,
  51.275→51.27, 307.075→307.07, 103.275→103.28,
  356.625→356.62, 30.525→30.52, 82.525→82.53,
  67.275→67.28). The classifier writes hole dicts RAW (no
  rounding): cx/cy/dia are the group-key values (already exact
  at 2/2/3 dp) and z0/z1 are the raw min/max of the
  cylinder-face bboxes, including ~1e-7 noise; the stock is
  rounded to 3 dp; the hole group keys are 2 dp. `est.notches
  [].bbox_mm` were never translated (only the top-level
  `est.bbox_mm` was): the pocket estimator's filled branch
  (`estPocketFilled`, `toolplan.ts:534` — it merges ledges
  into bands by their bbox positions against the pocket bbox)
  read local-frame notches against a sheet-frame pocket bbox,
  corrupting the plan (kookabus POCKET_D18.80 was 2008.7 s vs
  1976.8 s). Translating the notch bboxes fixed both the
  manifest diffs and the plan seconds (kookabus Plan A cutting
  is now exactly 15296.3 s). Float dust in `est.bbox_mm`
  (75.52799999999999 vs 75.528) fixed by re-rounding translated
  bboxes to 3 dp.
- **Flags.** `orient()` prefixes each classify flag with
  `[<prefix>] ` (mirroring `runMultiPart`'s combinedFlags);
  the TOOL PLAN and REGISTRATION PINS flags (added by plan() /
  layout() later) stay unprefixed. `layout()` translates flag
  coordinate pairs by the part's (dx, dy), each coordinate
  keeping its original decimal count (`pyFormatFixed`). Two
  flag allowances, both reported as info, never hidden:
  - **The 1 dp flag-coordinate boundary** (eight_parts P07,
    kookabus P03): most flag coordinates are 2 dp, but the
    POST-PROCESS decision_needed face centre is 1 dp. The
    classifier rounds the local face centre to 1 dp, losing
    the sub-0.05 raw value that decides the sheet 1 dp
    boundary — e.g. local `(606.0,-0.0)` + (dx,dy) =
    (-132.45, 31.35) → (473.55, 31.35) → 1 dp → (473.6,
    31.4), while the ref says (473.6, 31.3) (the raw local y
    is slightly negative, so the raw sheet y is < 31.35).
    The harness allows a flags diff when the two strings are
    identical except for coordinate pairs differing by ≤0.1
    mm in one component (`flagDiffAllowed`). A location note,
    not a cut coordinate.
  - **The profile-face Z note** (kookabus P03 flags[172], at
    the V4.6 measurement): "profile taken from Z 6.00 face"
    (ref) vs "Z 9.00 face" (stages). Pre-fuse, the profile
    face was picked by largest outer-wire area with a strict
    `>` (first max wins); the Z 6.00 and Z 9.00 faces have
    the same outer wire, so they tie and the pick was decided
    by face order, which differs between the local-part
    classify and the moved-solid classify. The outline is
    identical (the profile est and the DXF arcs match), so
    only the flag's Z note differed. Superseded: since the
    corpus-b2 silhouette fuse the normal profile is the fused
    CCW wire (the flag names the silhouette source), the
    first-max pick is the fuse-failure fallback only, and the
    tie-break tolerance was decided moot 2026-12-08 — no
    tolerance, plain first-max in the fallback
    (`docs-v4/orient-port.md` Follow-ups;
    `lib/pipeline/profile_tiebreak.test.ts`). The Python
    parity gap stays open by design. (The ARC repair
    retirement was completed separately in V4.26.)
- **The 1-ULP area** (kookabus layers[12].est.area_mm2:
  62.782 vs 62.781 on P03_P01__POCKET_D4.20 — the local
  classify rounds the area one way, the moved-solid classify
  the other; not fixable by translation, does not affect any
  plan seconds). Allowed (≤0.002), reported as info. The
  orientation-search scores (best_score / `.score` /
  `.cut_minutes` within 0.02) are the same V4.5 1-ULP noise
  the stages path shares with TS runMultiPart.

## The direction flip (the moved-solid classify reverses LINEs)

The merged DXF signature differed ONLY on the profile lines,
geometrically identical with swapped endpoints. A flip-test
(classifying the original STEP vs the round-tripped part STEP)
showed ORIGINAL and ROUND-TRIP give IDENTICAL profile line
directions — the STEP round-trip does NOT flip. The reversal
is in `runMultiPart`'s final classify of the MOVED solid
(running Python `multi_part.py --mode dxf` on machined.step
produced a per-part DXF whose profile lines run the ref's
direction, while the classify-ref runs the stages' direction).
The merge itself (ezdxf read + re-emit) does not reverse
anything; the moved-solid classify does (an OCCT wire-order
artifact of the export/import of the moved solid). Only the
straight LINEs flipped on machined; the ARCs matched. The
generator normalizes direction, so the motion is unaffected
there — but the entry-point tie-break IS direction-sensitive
on other fixtures (see § "Calibration", eight_parts).

The harness uses a direction-insensitive (undirected) DXF
signature as the pass/fail check (LINE endpoints canonically
ordered, ARC angles normalized to [0, 360) with -0.0 → 0.0,
all values at 3 dp); the strict signature is still computed
and reported as info, never hidden.

## The harness (`docs-v4/parity/run-stages-parity.ts`)

- Runs the four stages directly per fixture (runPipeline stays
  blocked on `guides()`, V4.8), diffs the Job against the
  multipart-ref manifest at 1e-9 (ignoring `source_step`;
  `total_seconds` derived onto the TS plans like the multipart
  runner does), builds the merged DXF by re-classifying each
  part STEP (`classifyStep` mode dxf → `segmentsToDxfEntities`
  → translate by (dx,dy) from the raw bbox → prefix layers →
  `writeDxf`), compares it by canonical DXF signature, then
  runs `bun ts/toolpaths.ts <jobdir> --json` (merge
  `toolpaths` into job.json via `writeJob`) and `bun
  ts/cuttime.ts <jobdir> --json`, comparing estimate/motion/
  moves against `docs-v4/baseline-timings.json` (read at
  runtime). Fails loudly if any placement has `rotate_z_deg ≠
  0` (translator has no rotation support). Exit code = failed
  fixtures; job dirs kept under `/tmp/stages-parity/<fixture>/`.
  Usage: `bun docs-v4/parity/run-stages-parity.ts [--fixture
  <name>]`.
- **DXF translation precision.** The translated coordinates
  are rounded to 7 dp (the OCCT noise level): the float
  addition (local + dx) leaves ULP dust beyond 7 dp (the real
  container's profile centre came out 44.35000010000003
  instead of the ref's 44.3500001), and that dust flips the
  generator's profile entry-point tie-break. Drill-layer
  CIRCLE centres are re-rounded to 2 dp — but the RAW
  translated value, directly, exactly as `layout()` does for
  the Job's holes. Do NOT round to 7 dp first: that
  normalizes the value onto the float nearest the 7 dp
  decimal, which can sit on the wrong side of the 2 dp
  rounding boundary (kookabus: the raw sum is
  102.42500000000001, which rounds direct to 102.43, but the
  7 dp step gives 102.425, which rounds to 102.42).
- **ARC angle normalization.** The moved-solid classify emits
  arcs with negated angles (180 vs -180) and dust angles
  (-6.36e-15 vs 0.0). The undirected signature normalizes
  angles to [0, 360) — rounding BEFORE the mod, because a
  dust value like -6e-15 mods to 359.99999999999994, which
  rounds to 360.0; rounding first gives -0.0, which mods to
  0.0.
- **Signature precision is 3 dp, not 4 dp.** The classifier's
  own precision for stocks. The local and moved-solid
  classifies differ by ~1e-7 OCCT noise in the sampled points,
  and a 4 dp rounding straddles a boundary on about one value
  per fixture (kookabus: one LWPOLYLINE point, 226.3659 vs
  226.366); 3 dp is the precision that matters for the cut.
- **Manifest projection** strips `raw_bbox_mm` from parts (it
  is not a manifest field). `maxBuffer: 512 * 1024 * 1024` on
  the toolpaths/cuttime `execFileSync` calls (kookabus's
  70,767-move toolpaths JSON exceeded the default 1 MB buffer
  — the earlier `spawnSync bun ENOBUFS` failure).
  `DEFAULT_CONFIG` is exported (a flip-test script imported
  the harness and accidentally executed the whole run; the
  harness is a script, not a module — importing it executes
  it). Per-fixture `info: string[]` printed as `(info)` lines
  after the notes; PASS/FAIL depends only on `notes`.
- **The machined baseline is single-part, not a stages
  defect.** The bench job at `docs-v4/bench/runs/jobs/machined/`
  is a SINGLE-PART job (V2 model: top-level holes/stock/z_top,
  no `parts` array, `clamp_margin_mm` absent, unprefixed
  layers, local-frame DXF + a GUIDE_CLAMP LWPOLYLINE); the
  other four bench jobs are multi-part (prefixed, clamp 15).
  The baseline motion 237.1 was measured on that single-part
  job. A job constructed from the REFERENCE manifest also
  gives motion 237.9 — the stages job is faithful to current
  Python, and the V4.1 baseline's machined motion is stale
  relative to the ref. The harness handles it: when the bench
  job lacks a `parts` key, the stages motion is checked
  against the ref-manifest job's motion (helper `refJobMotion`
  — builds a job from the ref manifest + ref DXF, generator +
  cuttime on it), and the baseline gap is reported as info.
- **The V3.10 refresh job is a different calibration point
  from the V4.1 baseline.** The refresh job
  (`~/workspace/v310r-home/jobs/20261126-175634-real-container/
  job.json`, Plan A cutting 224.1 s) ran through the CLI with
  the parity home's `tools.json` (EM6.35 feeds override: feed
  30 mm/s, plunge 10 mm/s, 20000 rpm) and `preferences.json`
  merged in; the baseline runs `multi_part.py` with pure
  defaults. V4.6 follows the baseline.

## Calibration (TS vs V4.1 baseline)

Baseline pairs (`docs-v4/baseline-timings.json`): container
estimate 243.5/363.5 s, motion 243 s, 293 moves; machined
228.7/348.7, 237.1, 433; eight_parts 674.0/794.0, 718.3,
1161; kookabus 15296.3/15776.3, 14969.4, 70767;
real_container_auto 215.6/455.6, 218.8, 217. Motion is
r1-rounded by cuttime, so the motion comparison is exact at
0.1 s. Full harness run 2026-11-27 (exit=1, one fixture):

| fixture | estimate cutting/total | motion | moves | verdict |
|---|---|---|---|---|
| container | 243.5/363.5 (baseline 243.5/363.5) | 243 (243) | 293 (293) | PASS |
| eight_parts | 674/794 (674/794) | **721.1 (718.3)** | 1161 (1161) | FAIL — motion only |
| kookabus | 15296.3/15776.3 (15296.3/15776.3) | 14969.4 (14969.4) | 70767 (70767) | PASS |
| machined | 228.7/348.7 (228.7/348.7) | 237.9 (ref-manifest 237.9) | 433 (433) | PASS |
| real_container_auto | 215.6/455.6 (215.6/455.6) | 218.8 (218.8) | 217 (217) | PASS |

### The eight_parts motion gap (721.1 vs 718.3) — the known difference

The estimate and the moves match exactly; the gap is entirely
in profile (428.2 vs 425.4; bore 135.1 and pocket 157.9
identical). A swap experiment proves it: ref DXF in the stages
job → exactly 718.3. The cause is the direction flip alone:
the reversed loop traversal changes the assembled loop's start
vertex, which flips the farthest-point tie-break on the
rectangular profiles (4 corners tie). The DXF is geometrically
identical (undirected signature matches), the cut is the same;
only the profile entry point — and with it the rapid distances
to the approach point — differs. (The mechanism, pinned on
real_container: `farthestPoint` samples the loop at fixed 5°
steps; on a symmetric loop all samples tie, and the winner is
decided by float noise in the centroid/distance computation,
which the centre's exact float value — and the loop's vertex
order — decide. The arc sweep in `flattenToolpaths`
(`ts/view3d/model.ts`) is computed from the start/end angles,
so the contour itself is the full circle either way; the
motion difference is in the rapids between operations, whose
distances depend on the approach point.) Changing the
generator's tie-break to a canonical rule would be a
V3-generator change that invalidates the baseline — explicitly
out of scope for V4.6. Do NOT make the harness classify the
moved solid (that tests runMultiPart's path, not the stages
path's).

## Tests

`bun test lib/pipeline/stages.test.ts`: 8/8 pass (94 s; the
kookabus test alone is ~66 s). The three new tests:

- **machined (raw height → suggested thickness):** the
  14.0000001 mm solid suggests 15 mm stock, not 14
  (`raw_bbox_mm.z_max` in (14, 14.001)); suggested 170×130×15;
  Plan A 228.7/348.7 s.
- **eight_parts flags (prefix + sheet-frame coordinates):**
  every flag carries a `[P<nn>_<label>] ` prefix; flags[1]
  and flags[5] (2 dp coordinate pairs) match the ref exactly;
  flags[4] matches except for the documented 1 dp boundary
  (31.3 vs 31.4).
- **kookabus (hole / centre / notch translation):** holes
  re-round to 2 dp (P01 (50.02, 51.27), (50.02, 103.28),
  (57.02, 31.02); P03 (356.62, 30.52), (356.62, 82.53),
  (363.62, 67.28)); drill-layer centres the same way
  ((57.02, 31.02), (57.02, 88.03)); POCKET_D18.80 notch bbox
  [100.025, 91.525, 160.525, 93.125] and pocket bbox
  [27.525, 27.525, 160.525, 127.025]; suggested 480×160×22;
  Plan A 15296.3/15776.3 s, layers in the chosen order.

One failure of the "label entries rename" test occurred once
in a full-file run, then passed on re-run and 3/3 in
isolation — looks like parallel-load contention, not a code
change; watch for recurrence in the full suite run.

## Follow-ups (deliberately left, with reasons)

- **Notch-band rotation sensitivity** (`toolplan.ts`
  ~490–600): the notch-band code is rotation-sensitive in
  principle. No fixture pack-rotates, so `plan()` does not
  account for the pack rotation in notch bboxes. If a future
  fixture pack-rotates a notched part, `plan()` must account
  for it.
- **The Python DEFAULTS config literal duplicated across
  runners/tests** (the harness, the multipart runner, the
  stages test) — a shared fixture is a V4.9 cleanup.
- **`pinDia` precedence** mirrors `runMultiPart` (cfgFile →
  partsCfg → default) rather than `config.pin_diameter_mm` —
  a faithful mirror of the Python behaviour, not a design
  choice; flag it if the precedence is ever revisited.
- **The generator's direction-sensitive farthest-point
  tie-break** (the eight_parts motion gap, and the
  real_container centre sensitivity): a canonical tie-break
  rule in the generator would make the motion deterministic
  across the direction flip, but it is a V3-generator change
  that invalidates the V4.1 baseline — out of scope for V4.6,
  a V4.9/V4.10 (or V3) decision.
- **The profile-face tie-break tolerance** (kookabus P03 Z
  6.00 vs Z 9.00) was deferred to the V4.9/V4.10 cleanup and
  DECIDED 2026-12-08: no tolerance — the silhouette fuse
  makes the pick moot on the normal path and plain first-max
  stays in the fuse-failure fallback (`docs-v4/orient-port.md`
  Follow-ups). The **ARC-span repair retirement** (verified
  vestigial, 0/97 arcs, in V4.4) was completed in V4.26.
- **`toolplan.ts` contains 2 literal NUL bytes** (intentional
  `\x00` key separators in template literals) — grep treats
  it as binary; use `grep -a`. Not an encoding problem.

## Re-plan proof (v424storedplan, F1 §4)

The five-job re-plan proof has ONE entry point:
`replanJob(job, toolplanCfg)` in `lib/pipeline/toolplan.ts`
(non-mutating; `planJobLayers` is the mutating core
`stages.plan()` itself calls, so the recipe cannot drift from
the pipeline). It derives part min-dims/z-tops, B24 profile
caps (packed layout, else pre-plan, else fit-rule maxima),
runs the B16 facing fix-up against the B7 stockTop, then
`planTools`. For the bench jobs the cfg is the preferences
toolplan recorded in each job's `config_snapshot`
(`tool_change_seconds` 120, tabs thickness 1.0) — code
defaults (300 / 3.0, no caps/min-dims/z-tops) are a different,
wrong recipe (container 229.2/300 vs the canonical 240.6/120).
Multipart's final plan calls the same core with caller-measured
overrides (`opts.profileCaps` / `opts.partMinDims`, used
verbatim — v426multipartplan): its caps are measured on
pre-classify layers before packing (scene layout: `{}` no caps,
never derived), and its min-dims are unrounded bbox minima.

What it proves, and what it does not:

- **Fresh CLI job → exact reproduction.** Re-planning a fresh
  home-series job's layers returns its Plan A exactly (all
  five: container 437.4, real_container_auto 487.5, machined
  505.4, eight_parts 1460.7, kookabus 36987.7 total). This is
  the sanity bar for the recipe itself.
- **Stored bench jobs → pinned drift, not reproduction.** The
  stored `tool_plan`s are Nov-27 cli 2.0.0 Python-era plans
  (D-drill tools, EM0.50 pockets, pre-B24 overcut eligibility,
  an older estimator) over layers the current classifier no
  longer emits. Canonical re-plan vs stored (cutting/change):
  container 246.2/120 vs 243.5/120, real_container_auto
  171.3/240 vs 215.6/240, machined 214.5/120 vs 228.7/120,
  eight_parts 685.9/120 vs 674.0/120, kookabus 5383.6/360 vs
  15296.3/480. Pinned in `lib/pipeline/replan_job.test.ts`
  (this list pinned to it by
  `lib/pipeline/stages_doc_replan_pin.test.ts`); a move there
  is an estimator/eligibility change to decompose per layer,
  never a harness bug to "fix" toward the stored numbers.
  Kookabus provenance: re-pinned 5353.7 → 5133.9 by
  v426kookpin (measured fresh on 6ffc79e) — f6fe3db
  (kookgouge M2) removed the filled-pocket chord from
  generator + estimator (D18.80 est 1976.8 → 1757.0, −219.8;
  motion −207.7), and 5353.7 − 219.8 = 5133.9 exactly; that
  slice re-pinned T24 but missed the replan/multipart pins,
  and this list lagged until v426stagesdoc5353. Then
  5133.9 → 5135.6 by the v426ramphoriz + v426helical3d
  stacked 3D ramp/contour pricing (combined measured on the
  stacked tree; container/machined/eight moved with it),
  then 5135.6 → 5143.2 by v426tabbedbottom (bottom tabbed
  lift/drop verticals at plunge rate; all five moved:
  container +1.8, real/machined +1.4, eight +8.0), then
  5143.2 → 5363.0 by v426kookgougefix (ledge-safe filled
  chord restored to generator + estimator, +219.8;
  stacked combined measured fresh on the 21-slice tree),
  then 5363.0 → 5364.5 by v426filledbandchord (filled-only
  interval ring model; D18.80 EM9.53 +1.44, other four jobs
  identical, measured fresh branch vs base), then
  5364.5 → 5358.1 by v426filledfirstsegphase (forward-flat
  first-segment phase excess removed; only D18.80 EM9.53
  moved, 1979.1 → 1972.8, other four jobs identical,
  measured fresh branch vs base).
  5364.5 → 5366.7 by v426slotovercut (slot-branch rings at
  genWallOff; three 1.5 mm slot layers on EM1.59 overcut
  0.044 +0.9/+0.7/+0.6, other four jobs identical, measured
  fresh branch vs base), then 5358.1 → 5360.3 cohort G
  stacked (slotovercut +2.2 exact), then 5360.3 → 5368.8 by
  v426d1880clip (rectangle ring intercept in the filled
  clip model; only D18.80 EM9.53 moved, 1972.8 → 1981.3,
  +8.5, other four jobs identical, measured fresh branch
  vs base archive), then 5368.8 → 5368.9 by v426capramp3d
  (entry ramp at true 3D length over the capped lead-in;
  machined 210.3 → 210.4, eight 680.7 → 680.9, container/
  real unmoved at 0.1 rounding, measured fresh rebased
  tree vs HEAD), then 5368.9 → 5387.8 by
  v428adaptivedefault (adaptive clearing default ON at
  stepover engagement, ADb bench adjudication; all five
  moved: container 240.6 → 247.9, real 167.2 → 172.5,
  machined 210.4 → 215.7, eight 680.9 → 687.3, kookabus
  +18.9 POCKET_D11.30 only; explicit adaptive_clearing:false
  reproduces the pre-flip figures exact), then
  5387.8 → 5383.6 by v428chipthinning (ADc chip-thinning
  feed-up priced in the estimator; all five moved down:
  container 247.9 → 246.2, real 172.5 → 171.3, machined
  215.7 → 214.5, eight 687.3 → 685.9, kookabus −4.2;
  adaptive_feed_up_max:1 reproduces the ADb figures exact).
- **The slice proof is branch-vs-base under this helper**
  (same stored job files both sides), plus fresh-CLI totals
  branch == base when the estimator/classifier is touched.
  Stored totals are provenance, never the bar.
