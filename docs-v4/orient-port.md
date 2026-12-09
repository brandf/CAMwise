# V4.5 — orientation search port (orient + toolplan + layout + multipart)

A faithful port of `multi_part.py` (739 lines) + `orient_search.py`
(378) + `auto_orient.py` (141) against the typed `OcctKernel` API —
never raw OCCT classes. Same behaviour: same orientation picked,
same scores, same pruned/ranked reasons, same per-part STEP exports
(by canonical comparison where the format allows). The classifier
stays a black-box oracle (the search calls `classifyStep`, it never
reaches into it), and the Python side stays the fallback while the
TS search runs side-by-side and its outputs are diffed against
Python's on every parity-suite job.

## What lives where

- `lib/kernel/kernel.ts` — two additions. `exportStep` is now
  stdout-silent (see § "exportStep stdout isolation"). `located`
  (new 2026-11-27): re-tag a shape with a `TopLoc_Location` from a
  3×4 row-major affine matrix — a pure move, O(1), sharing the
  underlying topology instead of deep-copying it. Rotation and
  placement both go through `located`, never the kernel's
  copy-`transform` (which reverses the outer wire — see § "Found
  differences" 1) and never the single `rotate()` call (different
  FP composition; the pre-fuse profile pick's 1-ULP tie-break
  sensitivity — that pick is the fuse-failure fallback now,
  other sampled quantities keep it).
- `lib/geometry/bbox.ts` (new) — `unionBoundingBoxes`,
  `solidBoundingBox` (union of per-face precise boxes — bit-identical
  to Python's `solid.bounding_box()` via `BRepBndLib.AddOptimal`;
  never `kernel.getBoundingBox(solid)`, which adds a uniform ±1e-7
  tolerance gap — machined spans 120.0000002 and trips
  `suggestMaterial` to 130×90), `bboxCentre`.
- `lib/pipeline/orient.ts` (new, ~700 lines) — the search itself.
  `ORIENTATIONS` (+Z identity; −Z (X, 180); +X (Y, −90); −X (Y, 90);
  +Y (X, 90); −Y (X, −90)), `DEFAULT_PENALTIES` (flip 25.0 charged
  once, hole_not_from_top 0.5, pocket_not_from_top 5.0, post_cnc_3d
  30, post_decision_needed 5, post_drill_press 3, post_router_table
  2, no_plan 60), `DEFAULT_TIE_MINUTES` 0.5. `rotateAboutCentre`
  is three `kernel.located` calls (translate −ctr, rotate about the
  origin axis, translate +ctr) with a Rodrigues matrix from
  `Math.cos`/`Math.sin` of the same radian doubles Python uses.
  `analyzeOrientation` (the `auto_orient` port), `orientSolid`,
  `scoreManifest`, `searchOrientations` (oracle injected as
  `SearchOracle = (stepPath, dir: JobDir) => PartManifest` — avoids
  a classify↔orient import cycle; the pipeline oracle is
  `classifyStep` in mode `manifest`), `toOrientationSearchResult`.
  The search releases non-best rotated handles in a `finally`;
  `bestSolid` is returned separately (for +Z it IS the input handle).
  `translationMatrix` is exported (multipart uses it for the
  placement move). Re-homes from classify.ts: `parseMaterial`,
  `materialFromCfg`, `pruneReason`.
- `lib/pipeline/toolplan.ts` (new, ~1,700 lines) — faithful
  `toolplan.py` port: `toolplanSettings` (merge over Python
  DEFAULTS, tabs sub-dict merged separately; explicit null overrides
  the default), `standardEndmillSizesMm`, `makeEndmill`/`makeDrill`
  (feed scales with dia when null: `min(30, max(8, 5*dia))`; plunge
  = feed/3 when null; stepdown = min(3.0, 0.5*dia); labels compact
  native — `"End Mill 1/4in"`), `passes`, the five estimators
  mirroring `ts/toolpaths.ts` move for move, `orderEntries` (re-homed
  from classify.ts — the V4.6 re-home pulled forward by an export
  collision), `finishVariant` (BRA-14), `cornerGateOk`,
  `tabsForLayer`, `toolCapMm`, `fits` (BRA-22), `profileToolDiameter`,
  `planProfileTools`, `planTools` / `choosePlan` /
  `planTotalSeconds`, `manifestTxt`, `postStepsFromFlags`,
  `formatToolPlanReport`. `planTotalSeconds` is exactly Python's
  stored `total_seconds` (change_seconds is an exact multiple of
  120 s, so cutting + change equals `round(total, 1)` exactly) —
  ranking/dedupe on it is faithful with no stored total. Python
  float formatting: `pyStrFloat` (str(float)) and `pyFormatG`.
- `lib/pipeline/layout.ts` (new, ~700 lines) — faithful `layout.py`
  port: `PackError` (the pipeline boundary maps it to named
  `CamwiseError "fit_error"`), `clampMarginMm` / `webMinMm` /
  `pinClearanceMm`, `pairGap`, `usableArea`, `suggestMaterial`
  (takes the REQUIRED extents from `requiredUsableExtents`, not raw
  packed bounds), `ceilTo`, `checkFitsUsable`, `packShelf`,
  `verifySpacing` / `verifyEdgeInsets`, `requiredUsableExtents`,
  `checkMarginWeb`, `checkMarginForClamps`, `packedBounds`,
  `pinPositions` (returns `{pins, error}` — the caller records the
  reason as a flag instead of failing). `suggestMaterial` re-homed
  from classify.ts (same formula, one definition).
- `lib/pipeline/multipart.ts` (new, ~900 lines) — faithful
  `multi_part.py` port as `runMultiPart(kernel, stepPath, opts)`
  returning `{manifest, outDir}` (null manifest in check mode).
  Flow: material resolution (CLI wins; bad spec → `usage_error`
  exit 1 — Python returns 2, its own script convention); layout
  scalars; search up front (explicit entries skip it; a prune
  failure fails the whole run before any classification); prepare
  phase (search result + flip_x/flip_y/rotate_z, height + footprint
  checks before any output); BRA-20 plan-aware profile-tool
  pre-pass (one temp dir, `classifyStep` mode manifest per part);
  pack via `packShelf` or scene union check; suggested material;
  two-sided pins; final loop (pack rotation, bottom-align +
  placement translation via `kernel.located`, per-part STEP export,
  `classifyPart` in a fresh temp dir + copy of the per-part
  artifacts into `parts/<prefix>/`); merged plan on combined
  layers; spacing re-check against the chosen plan's actual profile
  tools; writes `manifest.json`, `manifest.txt` (+
  `manifest_plan_<id>.txt`), `report.md`, `<stem>.dxf`,
  `parts/<prefix>.step` + per-part artifacts. Merged DXF is built
  from `ClassifyResult.dxfs` segment maps via the shared
  `segmentsToDxfEntities` (extracted from `classifySolid`'s inline
  loop) + `writeDxf` with `Pxx_label__` prefixed layer names — no
  DXF reader needed. The library never prints (Python's progress
  prints are CLI UX; the V4.7 CLI re-adds them).
- `lib/pipeline/classify.ts` — `classifyStep` gains
  `autoOrient?: boolean`: analyzes `solids[0]` only with
  `analyzeOrientation` (the analysis's own 0.01 default tol — the
  run's tol is NOT passed, mirroring Python's
  `analyze_orientation(solids[0])`). Dominant + not ambiguous →
  `orientSolid` replaces `solids[0]`; ambiguous → seeds the
  `AUTO-ORIENT AMBIGUOUS — classified as-is, check orientation:
  <notes>` flag FIRST via a new `autoOrientNote` 6th parameter on
  `classifySolid` (only the first part's flags). Also:
  `segmentsToDxfEntities` extracted + exported (multipart's merged
  DXF); `classifySolid` uses `unionBoundingBoxes` for the solid
  bbox; `suggestMaterial` / `parseMaterial` / `orderEntries`
  re-homed out (see above).
- `lib/model/job.ts` — `Plan` gains `variant`, `tool_changes`,
  `tools: PlanTool[]`; `PlanLayer.kind` gains `"bore" | "rough" |
  "finish"`; new `PlanTool` (peck is a boolean — the peck depth is
  the drill's own diameter in the estimator). `PartInfo` /
  `LayoutPlacement` / `Spacing` x/y/profile_tool_dia_mm widened to
  `| null`.
- `lib/model/config.ts` — `ToolplanConfig` gains `stepdown_mm`,
  `stepover_pct`, `tool_change_seconds`, `tabs`, `max_endmill_ratio?
  | null`, `max_endmill_floor_mm? | null` (nullable: null disables
  the tool-size cap, mirroring Python). `ResolvedConfig` gains
  `web_min_mm` (default 5). `RunConfig` gains `two_sided?` and
  `web_min_mm?`.
- `lib/pipeline/stages.ts` — NOT wired in V4.5 (decision):
  `runMultiPart` is the standalone multipart entry point; the
  Job↔manifest conversion is V4.7's (the CLI owns the Job
  assembly). `orient()` / `layout()` / `plan()` stay stubs. The
  V4.3 stage boundaries assume separable stages, but the multi-part
  assembly interleaves search→pre-pass→pack→final-classify→plan —
  the stage seam is a V4.6/V4.7 concern.
- `lib/pipeline/orient.test.ts` (new, 10 tests) — the parity proof
  inside `bun test`: `analyzeOrientation` vs Python's
  `analyze_orientation` on 5 fixture solids (container P01/P02,
  machined, real_container P02, eight_parts P07 — the ambiguous
  one); `searchOrientations` on container P01 (best +Z 4.73) and
  P02 (best −Z 1.48) with the full ranked lists; `classifyStep`
  `autoOrient` (flip path on a single-solid container-P02 fixture,
  ambiguous-flag path on a single-solid eight-parts-P07 fixture,
  no-op on container as-is). Fixtures `test/container-p02.step`
  and `test/eight-parts-p07.step` are single-solid exports (Python
  build123d) of the respective solids.
- `docs-v4/parity/gen-multipart-ref.py` +
  `docs-v4/parity/multipart-ref/` — fresh Python references for
  all five fixtures (`multi_part.py` directly, mode full, no
  config/material — NOT `mldxf.py plan`, whose CLI adds `owned`
  annotation, `config_snapshot`, `machine_profile`, `job_id`;
  those are V4.7's territory). Fixtures: container `--auto`,
  real_container_auto `--auto`, kookabus, eight_parts, machined.
- `docs-v4/parity/run-multipart-parity.ts` — the Bun parity runner:
  per fixture it runs `runMultiPart` with the Python DEFAULTS
  config and `auto` detected from whether any ref part carries
  `orientation_search`; compares manifest.json (jsonDiff 1e-9,
  ignoring `source_step`, with `total_seconds` added to the TS
  copy via `planTotalSeconds`), merged `<stem>.dxf` signature,
  report.md / manifest.txt / every `manifest_plan_*.txt` exact
  bytes, per-part manifest.json / manifest.txt / report.md, per-part
  DXF signature, and the per-part STEP round-trip (Python
  `step_to_vcarve.py` on each TS-exported `parts/<prefix>.step`,
  diffing its manifest 1e-9 plus manifest.txt/report.md exact
  bytes). Exit code = number of failed fixtures.

## Parity results (2026-11-27, final run)

0/5 fixtures fully clean. Every remaining diff is a floating-point
noise artifact (see § "Found differences") — no structural, layer,
plan, or ranking difference anywhere. Manifests, plans, layouts,
materials, and the search's picked orientations are identical on
all five fixtures; the diffs are confined to rounded display
values and the direction-sensitive DXF signature.

| Fixture | Manifest | Merged DXF | Per-part DXF | Text | Round-trip |
|---|---|---|---|---|---|
| container (2 parts, auto) | clean | OK | OK | P02 report.md: `Z -0.00` (ref) vs `Z 0.00` (TS) | clean |
| eight_parts (8 parts) | clean | DIFF | P03: 4 PROFILE_THRU lines reversed | all OK | clean |
| kookabus (3 parts) | 0.01 centre diffs (see below) | DIFF | P01: 2 drill circles cy 102.43/102.42; P03: 2 circles cy 81.68/81.67 | report.md centre flags (same 0.01s) | P02: 2 manifest diffs (0.01 centre texts) + report.md (same); the phantom 123-vs-83 flag count is gone after the runner fix (see §4) |
| machined (1 part) | clean | DIFF | P01: 4 PROFILE_THRU lines reversed | all OK | clean |
| real_container_auto (2 parts, auto) | best_score 5.17 vs 5.16, cut_minutes 3.17 vs 3.16 (P02) | OK | OK | all OK | P02 report.md: `Z 0.00` (Python on TS file) vs `Z -0.00` (TS) |

Kookabus manifest diffs in full (15): holes cy 102.43 vs 102.42
(P01 holes[4], holes[10]) and 81.68 vs 81.67 (P03 holes[3],
holes[4]); the same values in layers centres; PARTIAL CYLINDER
flag centres (191.77,28.72) vs (191.78,28.73),
(191.77,125.82) vs (191.78,125.82), (192.47,29.42) vs
(192.47,29.43), (321.67,125.12) vs (321.68,125.12),
(322.38,28.72) vs (322.38,28.73); POST-PROCESS chamfer
locations (354.2,32.0) vs (354.2,31.9) and (354.2,84.0) vs
(354.2,83.9). All are 0.01 rounding-boundary flips (see §2).

Container search results (ref manifest, reproduced exactly by
the TS search — the orient test asserts the full ranked lists):
P01 best +Z 4.73 (cut 4.73, 3 layers, 0 flags); −Z 33.77
(pocket not from top → flip, cut 3.77); +X/−X/+Y/−Y all 110.0
(no_plan 60 + post decision_needed 10×5=50, 0 layers, 11
flags). P02 best −Z 1.48 (2 layers, 0 flags); +Z 30.82 (pocket
not from top, cut 0.82); +X/−X/+Y/−Y all 70.0 (no_plan 60 +
post 2×5). No pruned entries in any fixture (no material given)
— the prune path is ported + unit-testable but not
fixture-covered.

`bun test`: 166 pass, 0 fail (was 156; +10 orient tests).
`bun run check` green (layer lint 32 files, 0 violations).

## exportStep stdout isolation — SOLVED

Probe-proven: `exportStep` prints OCCT "Statistics on Transfer
(Write)" to **stdout** (fd 1); stderr empty; the export still
returns the STEP string (39,567 bytes for container P01).
Injecting `print: () => {}` via a custom `createModule` passed
to `OcctKernel.init` silences the chatter completely (overriding
only `print` — same result, stderr empty, export byte-identical
in length). The worker route is NOT viable: the `OcctWorker`
proxy lacks `pointOnSurface`, `curvePointAtParam`,
`curveTangent`, `projectPointOnEdge`, `getFaceCylinderData`,
`outerWire`, `containsPoint`, `getSurfaceCenterOfMass`,
`vertexPosition`, `uvFromPoint`, `projectPointOnFace`,
`curveParameters`, `curveIsClosed`, `curveIsPeriodic` — the
classifier needs them. The spike's "worker or capture" allows
capture; capture is the proportionate answer. Implementation: in
`createKernel`, when the caller supplies no `createModule`, wrap
the default factory (`occt-wasm/dist/occt-wasm.js`, `//
@ts-expect-error` like occt-wasm's own code) to inject `print: ()
=> {}`. `printErr` stays at default so real WASM errors still
surface on stderr. Test `lib/kernel/kernel.test.ts` asserts 0
stdout writes during `exportStep` + the 39,567-byte export + a
second silent export. Gotcha: `importStep(data)` takes STEP
*content*, not a path.

## Found differences

All four are the same family: **1-ULP (or ~1e-6 relative)
floating-point differences between the two OCCT builds/writers,
amplified by exact comparisons or rounding boundaries.** The TS
port is faithful — proven at each step by running the TS code on
the Python file (same file → same result). The divergence is in
the intermediate STEP files the two pipelines export, and in the
kernels' own area integration — not in the ported logic.

### 1. DXF wire-direction reversal (machined P01, eight_parts P03)

The 4 differing entities in each are PROFILE_THRU LINEs with
identical geometry and REVERSED direction (e.g. machined ref
`(133.35, 21.35)->(29.35, 21.35)`, TS `(29.35, 21.35)->(133.35,
21.35)`). Root cause, probe-proven end to end:

- The profile was (pre-fuse; superseded by the corpus-b2
  silhouette fuse — see the Follow-ups decision below) the
  largest outer wire among ALL planar Z faces
  (`max(planar_z, key=outer_wire_area)` in Python; the same
  first-max loop in TS, now the fuse-failure fallback only). Top and bottom faces have
  (mathematically) identical outer wires, so the pick is decided
  by FP noise in the sampled-polygon area.
- Measured on machined: top area − bottom area = **+1.82e-12**
  on the original STEP (top wins → CCW DXF), **−1.82e-12** on
  the Python-exported per-part STEP (bottom wins → CW DXF), and
  **exactly 0.0** on the TS-exported STEP (tie → first face → top
  → CCW). Python's export bakes the placement as
  `21.349999999999994` (1 ULP below 21.35); the TS export bakes
  it exactly (`21.35`).
- The bottom face's outer wire traverses CW from above, the top
  face's CCW — so the pick flips the 4 PROFILE_THRU LINEs, and
  the direction-sensitive DXF signature flips with it.
- Ruled out along the way: the wire itself (both kernels read
  identical stored order + orientation flags from all three
  files); the face order (identical [14.0, 0.0, …] everywhere);
  the chaining (`wireSegments` is faithful — the TS classifier
  on the *Python* per-part STEP reproduces Python's pick and
  direction exactly, CW/bottom).
- The V4.4 note already flagged this exact fragility ("a future
  fixture breaking it wants a tie-break tolerance, a deliberate
  decision, not silent drift"). NOT changed in V4.5: a tolerance
  would make the TS pick deterministic (top face) but would NOT
  close the parity gap (Python's ref picks bottom on its own
  exported files, by its own noise), and it risks the V4.4
  eight_parts P03 parity that currently passes by 1 ULP. Filed
  as a follow-up decision (see § "Follow-ups").

### 2. Centre / score rounding-boundary flips (kookabus, real_container)

Values sitting exactly on a 2-decimal rounding boundary flip by
0.01 when the underlying value differs by ~1 ULP:

- Kookabus hole centres: raw cylinder-axis location
  `102.42500000000001` on the Python file (→ 102.43) vs
  `102.42500000000000` on the TS file (exact tie → round-half-even
  → 102.42). Both kernels return the *identical* raw value on the
  *same* file (probe-proven); `pyRound`/`pyFormatFixed` are correct
  (102.42500000000001 → "102.43"). The 1-ULP difference is in the
  files: the Python file stores the local coordinate plus a
  placement (102.5 − 0.075 computes to …001 at import), the TS
  file bakes it and writes the shortest repr "102.425" (parses
  back to …000). Same for 81.675 (81.68 vs 81.67) and the flag
  centres (191.77/191.78, 28.72/28.73, 29.42/29.43, 32.0/31.9,
  84.0/83.9 — all the same boundary mechanism on cylinder centres
  and face centres).
- Real_container P02 search score 5.17 vs 5.16 / cut_minutes 3.17
  vs 3.16: same orientation, same flags, same layers, per-part
  manifests clean — the plan total straddles the 3.165-minute
  (189.9 s) rounding boundary by ~1 ULP of rotated-geometry
  difference (Rodrigues matrix vs OCCT's SetRotation quaternion
  path differ by 1 ULP in one entry on 90° rotations).
- `analyzeOrientation` axis_scores on real_container P02: 3445.9
  (Python) vs 3446.0 (TS). Raw sums: Python `3445.9448475991285`,
  TS `3445.9508640408822` — a 0.006 mm² (1.7e-6 relative)
  difference in the kernels' surface-area integration on the
  sculpted face, flipping the 1dp rounding. The decision (axis Z,
  dominant, flip) is identical. The orient test asserts
  axis_scores within 0.1 (one rounding unit) for this reason.

### 3. Negative-zero stock bound (container P02, real_container P02)

`Z -0.00..10.00` (ref) vs `Z 0.00..10.00` (TS) on container P02;
the reverse on the real_container round-trip (`Z 0.00` Python on
the TS file vs `Z -0.00` TS). The stock `z_min` is −0.0 in one
pipeline and +0 in the other — a negative zero from the 180°
rotation's FP arithmetic (sin(180°) = 1.22e-16 leaks a ±1e-17
residual into the bbox). Numerically identical (the manifest
comparison passes at 1e-9); only the report text shows it, and
the sign flips by file and kernel. Not chased; recorded.

### 4. Round-trip SPLINE flag count — runner bug, fixed

The parity runner's round-trip ran Python in `--mode manifest`,
but the `SPLINE / NON-ARC EDGE` flag is appended while writing
the DXF (full/dxf modes only — the TS code documents the same
rule). So the kookabus P02 round-trip compared a manifest-mode
Python manifest (83 flags) against a full-mode TS manifest (123
flags): a phantom 123-vs-83 diff, entirely the ×40 SPLINE flag.
The file is fine — OCP reads identical edge counts from the TS
file (1747 lines, 55 circles, 852 bsplines) and the flag sets are
otherwise identical. Fix: the runner's `pythonClassifyStep` now
uses `--mode full`, replicating the per-part classification
exactly. Verified on kookabus P02: 123 vs 123 flags, manifest
diffs down to the two 0.01 centre texts, manifest.txt identical.

## Behaviour differences found (Python vs TS, by design)

- **Oracle material quirk (preserved):** the search's oracle
  classifies against the CONFIG material, never the search
  material — Python's `orient_search.py` passes `--config` and
  never `--material`. The TS oracle passes the multipart's
  `config` and bakes in `maxDrill: 20.0` (the search's default,
  never the config's).
- **Bad material exit code:** Python `multi_part.py` returns 2
  on a bad material spec (its own script convention); the TS
  raises named `CamwiseError "usage_error"` (exit 1, the V4.3
  error policy).
- **Margin-web violation:** Python returns an error string;
  the TS raises `usage_error`.
- **Rotation composition:** Python rotates via OCCT's
  `SetRotation` (quaternion path); the TS builds a Rodrigues
  matrix from the same radian doubles and applies it via three
  `located` calls. The matrices differ by 1 ULP in one entry on
  90° rotations (quaternion gives 1.0000000000000002, Rodrigues
  1.0) — the parity run is the arbiter, and it shows only the
  rounding-boundary diffs in §2, no ranking or pick difference.
- **STEP export:** occt-wasm's `exportStep` bakes locations into
  coordinates (no placement option in `StepExportOptions` — only
  `unit` and `schema`); OCP's export writes local geometry + a
  placement. The baked coordinates differ by 1 ULP from the
  placed computation (see §1/§2). The rotated-STEP round-trip is
  therefore verified by classification outcome, not STEP bytes,
  per the acceptance.
- **`transform` vs `located`:** the kernel's copy-`transform`
  reverses the outer wire relative to a location move (probe:
  Python `BRepBuilderAPI_Transform` copy=False → ref signature,
  copy=True → TS signature). All rotation/placement in the port
  uses `located` (pure TopLoc_Location re-tag, composes with an
  existing location like Python's `moved`).

## Follow-ups (deliberately left, with reasons)

- **Profile-face tie-break tolerance (V4.9/V4.10 cleanup) —
  DECIDED 2026-12-08: no tolerance; the pick is moot on the
  normal path and plain first-max stays in the fallback.** The
  exact-FP `max` on the top/bottom outer-wire area (§1) was the
  known fragile pick the V4.4 note deferred. Since then the
  corpus-b2 silhouette fuse (`silhouetteOuterWire` in
  `lib/pipeline/classify.ts`) replaced the largest-single-face
  pick: the profile is the fused union wire, whose direction
  does not depend on which end face's sampled area was larger
  by 1 ULP. Measured 2026-12-08 (battery
  `battery_v426profiletie_2026-12-08.log` §0) over 67 solids —
  the five bench jobs' parts, the test fixtures, and the
  Python-exported multipart refs: the fuse succeeds on every
  solid with planar Z faces (64/64; the other 3 have no planar
  Z face and never reach the pick), including located (moved)
  solids, so the largest-face first-max runs on no measurable
  input. The §1 flips still reproduce in the fallback
  candidates — machined top−bottom = +1.82e-12 on the original
  STEP (top wins), bottom wins on the Python-exported STEP;
  eight_parts P03 top wins on the original, bottom on the
  bench/Python part, top again after a TS export round-trip —
  but they no longer reach the emitted profile. The fallback
  keeps plain first-max deliberately: it matches Python's
  `max()` on the same input, and no tie-break rule reproduces
  Python's noise-driven pick (prefer-lower breaks machined,
  prefer-first breaks eight_parts P03). A relative tolerance
  would make the fallback deterministic at the cost of Python
  parity on exactly the inputs it fires for, and it fires on
  none we can measure — so the robustness it buys is
  hypothetical and the parity it costs is real. The other
  exact-FP area picks were audited in the same pass: the fused
  regions' largest-face pick (disjoint-region margins ≥ 0.97
  relative on every measurable input), the per-face outer-wire
  pick (margins ≥ 0.30 wherever the wire is consumed; the one
  exact tie is a vertical face whose outer wire is never
  read), and `analyzeOrientation`'s axis argmax (already
  guarded by the dominant/ambiguous gates). Both halves are
  pinned by `lib/pipeline/profile_tiebreak.test.ts`: CCW
  profile direction via the fuse on machined / eight_parts P03
  / kookabus P03, and the plain-first-max fallback picks under
  a forced fuse failure. The Python parity gap itself —
  Python's ref pick is noise-driven on its own exports — stays
  open by design; it is Python-side and no TS change closes
  it. The ARC-span repair retirement (0 repairs on 16 TS
  DXFs, 97 ARC entities — verified vestigial) was completed
  separately in V4.26.
- **V4.6 re-scope:** `multi_part.py` needed essentially all of
  `layout.py` + most of `toolplan.py`, so V4.5 owns
  `lib/pipeline/layout.ts` + `lib/pipeline/toolplan.ts`. V4.6
  keeps stage wiring + calibration re-derivation + verification;
  the parent re-scopes V4.6 on filing. The `stages.ts`
  `orient()` / `layout()` / `plan()` seam (the multipart
  interleaves search→pre-pass→pack→final-classify→plan) is a
  V4.6/V4.7 concern; the Job↔manifest conversion is V4.7's.
- **Prune path fixture coverage:** no fixture prunes any
  orientation (no material given), so the prune path is ported
  + unit-testable but not fixture-covered. A material-given
  parity fixture would cover it.
- **Scene-layout `null`-vs-`[]`, check-mode:** noted seams in
  the multipart port (see `multipart.ts` header); unchanged
  behaviour, V4.7's to settle with the CLI.
- **Known V4.7 gaps (do not expand scope):** no `max_drill_mm`,
  no `post_method_overrides` in `ResolvedConfig`; no central
  default-config builder (parity runners construct a literal).

## Commits (branch v4)

- `3b8975f` — kernel `exportStep` stdout isolation +
  `docs-v4/parity/gen-multipart-ref.py` + `lib/kernel/kernel.test.ts`.
- `64fd7ad` — orient.ts + toolplan.ts + job/config model fixes +
  geometry/bbox.ts + classify.ts re-homes.
- `6a6f2a7` — layout.ts port + suggestMaterial re-home +
  `web_min_mm` in config.
- `7d65969` — multipart.ts assembly + classifyStep `autoOrient`
  wiring + shared `segmentsToDxfEntities` + PartInfo /
  LayoutPlacement / Spacing `| null` widenings + `RunConfig.two_sided`.
- (this session) — `lib/pipeline/orient.test.ts` + fixtures
  `test/container-p02.step` / `test/eight-parts-p07.step`,
  parity-runner fixes (per-part text-diff path, round-trip
  `--mode full`), and this document.
