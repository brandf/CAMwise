# V4.4 — classifier port (STEP import → layers on occt-wasm)

A faithful port of `step_to_vcarve.py` (the Python classifier, 1,967
lines) against the typed `OcctKernel` API — never raw OCCT classes.
Same behaviour: same layers, same plans (the plan itself is V4.6;
the classifier only attaches the time-estimate inputs), same numbers,
same flags, same DXF (by canonical signature), same report. The
`main()` monolith is reproduced, not refactored: the orientation
search (V4.5) keeps treating it as a black-box oracle, and the
Python side stays the fallback while the TS classifier runs
side-by-side and its outputs are diffed against Python's on every
parity-suite job.

## What lives where

- `lib/geometry/segments.ts` — the classifier's segment vocabulary
  (`ClassSeg`: line / arc-in-degrees-CCW / circle / poly) and the
  pure 2D helpers (`pointInPolygon`, `polyArea`, `segsPerimeter`,
  `loopShrink`, `pocketNotches`, `sharesEdge`, …) plus the
  Python-faithful numerics (`pyRound` / `pyFormatFixed` /
  `fmt`: round-half-even on decimal digits, `-0.00` preserved).
  `ClassSeg` is deliberately NOT `loops.ts` `Seg` (radians + ccw
  flag, the offsetter's vocabulary) — conversion is V4.10's job.
- `lib/pipeline/classify.ts` (~2,500 lines) — the port itself:
  `classifyStep(kernel, stepPath, config, dir, opts?)` imports a
  STEP, classifies each solid as-is, and writes the per-part
  artifacts (`parts/<id>/{manifest.json, <stem>.dxf, report.md,
  manifest.txt}`) plus the job (`job.json` + byte-identical
  `manifest.json`). `classifySolid` is the `main()` monolith:
  face walk → holes (+ counterbore/countersink fixups) →
  Z-levels → pockets (BRA-21, suppression) → profile (+
  vertical-wall check) → through cuts (+ bottom recovery) →
  post-processing plan → layer building → material fit-or-error →
  DXF / manifest / report / manifest.txt.
- `lib/pipeline/stages.ts` — `classify()` now delegates to
  `classifyStep`; orient/layout/plan/guides are still stubs.
- `lib/kernel/kernel.ts` — one addition: `surfacePoint(face, u, v)`
  wrapping the raw `pointOnSurface` (see § "Found differences" 5).
- `lib/model/job.ts` — corrected against the real job file:
  top-level `z_zero`; `HoleInfo.kind` pinned; `OrientationSearchResult`
  `pruned`/`ranked` as lists; `LayerEstimate` broadened to the
  all-optional drill+pocket+profile shape; `Job` widens
  `workholding` / `suggested_material` / `spacing` /
  `config_snapshot` / `machine_profile` to `| null` (each with the
  owning stage named — classify() cannot build config snapshots
  or machine profiles; the JobDir carries no home).
- `lib/pipeline/classify.test.ts` — the parity proof inside
  `bun test`: container P01 + P02 and machined, manifest
  deep-compared (1e-9 relative, ignoring `source_step`) and DXF
  compared by canonical signature (a minimal group-code parser
  replicating `mldxf_dxf.dxf_signature`, including Python's
  `str(tuple)` format and the writer's implicit `"0"` /
  `"Defpoints"` layers).
- `docs-v4/parity/gen-classify-ref.py` + `docs-v4/parity/classify-ref/`
  — fresh Python references for all 16 parts (`step_to_vcarve.py
  --mode full --no-toolplan` on the per-part STEPs), zero drift vs
  the stored V4.1 bench manifests.
- `docs-v4/parity/run-classify-parity.ts` — the Bun parity runner:
  one kernel, per-part `classifyStep` into `/tmp/classify-parity/`,
  manifest JSON (1e-9), DXF by canonical signature via the venv
  Python, report.md and manifest.txt exact bytes.
  `bun docs-v4/parity/run-classify-parity.ts [--fixture <name>]
  [--part <id>]`; exit code = number of failed parts.

## Scope boundaries (deliberate)

- No per-part transforms, no auto-orient (V4.5); no toolplan
  (V4.6 — per-part manifests carry no `tool_plan` anyway, and the
  classifier attaches only the estimate inputs); no layout (V4.6).
  Part naming: one solid → the STEP stem; N solids → `P01_P01`,
  `P02_P02`, … (multi_part's default). Part scene position
  x_mm/y_mm = stock min until layout() moves it;
  `profile_tool_dia_mm` = 0 until plan(); `orientation_search`
  absent until V4.5. `cli_version` = `"0.1.0"` (`CAMWISE_VERSION`;
  V4.7 owns the version). Per-part artifacts are always under
  `parts/<name>/` (the V4.7 CLI owns the single-part root-file
  presentation). `tool_plan` is the not-run shape `{chosen: "",
  error: null, plans: []}`; `layout: []`, `toolpaths: null`,
  `sim: null`, `gcode: []`; `outputs` = the inventory of files
  actually written (sha256 each, excluding job.json/manifest.json
  — the self-hash circularity, same as `_collect_outputs`);
  `inputs_embedded: false` (embedding is the CLI's, V4.7).
- Three pure helpers live in `classify.ts` temporarily and are
  re-homed by the stage that owns them (each is marked):
  `suggestMaterial` → layout (V4.6); `parseMaterial` /
  `pruneReason` → orient search (V4.5); `orderEntries` → toolplan
  (V4.6). A planned migration, not a turd. Config gaps noted for
  V4.7: `ResolvedConfig` has no `max_drill_mm` and no
  `post_method_overrides` (Python's config supports both);
  classify() defaults maxDrill 20.0 and overrides `{}` unless the
  caller passes them.
- No `exportStep` in V4.4: the classifier never exports STEP in
  V3 (the per-part STEPs are V4.5's, via multi_part), so the
  stdout-isolation problem does not need solving here (kernel
  worker isolation is deferred; it is a known V4.5 dependency).
  The rotated-classification check below used `exportStep` in a
  one-off script, where the stdout chatter is harmless noise.

## Parity results (2026-11-27, full run, rc=0)

16/16 parts clean — manifest JSON, DXF canonical signature,
report.md, and manifest.txt all identical to the fresh Python
references:

| fixture | parts | layers / holes / pockets / flags (per part) | TS classify |
|---|---|---|---|
| container | 2/2 | P01 3/8/1/0, P02 2/0/1/0 | 0.6 s + 0.1 s |
| eight_parts | 8/8 | 2–4 layers, 0–4 holes, 0–2 pockets | ≤ 0.4 s each |
| kookabus | 3/3 | P01 8/18/7/39, P02 5/5/54/123, P03 5/7/2/29 | 4.3 s + 23.2 s + 0.4 s |
| machined | 1/1 | 9 layers, 8 holes, 4 pockets, 10 flags | 0.3 s |
| real_container_auto | 2/2 | 4 layers, 8 holes, 2 pockets | 0.3 s + 0.5 s |

Full parity run: ~72 s wall for all 16 parts (includes kernel
init ~1.5 s and a Python ezdxf signature check per part). The
Python reference generation for the same 16 parts took 245 s;
the V4.1 classify walls were container 42.8 s, eight_parts
113.9 s, kookabus 159.2 s, real_container_auto 59.8 s.
`bun run check` green; `bun test` 155 pass / 0 fail (152 at
V4.3 + the 3 new classifier parity tests).

## Found differences (Python vs the port — all fixed in the port)

Each of these was a real cross-kernel semantic gap, found by the
parity diffs and fixed at the root (never by fudging numbers):

1. **`outerWire` returns a fresh handle** — `kernel.outerWire(f)`
   never `===`-matches any `getSubShapes(f, "wire")` handle (the
   spike's handle-equality claim was wrong). The container P01
   pocket floor's single wire read as an inner wire, producing a
   spurious `POCKET INNER WIRE` flag on both container parts.
   Fix: identify the outer wire geometrically — the wire whose
   sampled outline encloses the largest area.
2. **Hole centres are the group-key values** — Python iterates
   `sorted(groups.items())` and the hole's cx/cy/dia come from
   the key (rounded 2/2/3 dp), not from any one cylinder's raw
   location. The raw occt-wasm cylinder location sits ~0.002 mm
   off the key on the container holes (48 → 48.002, 107.4 →
   107.398). Fix: store the key values in the group.
3. **Solid bbox = union of per-face bboxes** — the kernel's
   `getBoundingBox(solid)` adds a uniform ±1e-7 tolerance gap
   (machined spans 120.0000002 → `suggestMaterial` 130×90 instead
   of 120×80, and stock Z printed `-0.00`), while Python's
   build123d `bounding_box()` uses `BRepBndLib.AddOptimal` —
   per-face optimal boxes unioned. The per-face precise boxes
   reproduce AddOptimal bit-identically (machined BSpline faces:
   -2.0000001 / 14.0000001 on both sides; the union is
   (-60,-40,0)..(60,40,14.0000001), Python's solid bbox exactly).
   Fix: union `FaceRec.bbox` over the faces. The union also
   supplies the zmax the counterbore fixup writes into a hole's
   z1 (14.0000001, not 14.0).
4. **Holes are written raw; `count` is kept when ≥ 2** — the
   Python manifest writes hole dicts unrounded (z0/z1 carry the
   ~1e-7 bbox noise, e.g. machined holes[4].z1 14.0000001) and
   only adds a `count` key when a second face dedups into a
   post-process entry. The port had rounded holes to 3dp and
   stripped `count` always. Fix: raw holes; include `count` iff
   > 1. (Affected machined, kookabus P01/P02, real_container_auto
   P01/P02.)
5. **Face centre = UV-box-centre surface point (non-planar)** —
   build123d `Face.center()` returns the centre of mass for
   planar faces but the surface point at the UV-box centre for
   non-planar ones. The real-container BSpline roundover's centre
   of mass is the part centre (44.35,44.35,2.19) while the
   UV-centre point is on the skirt (22.85,44.35,1.5) — and
   `_locate_feature` reads the centre, so the wrong one flipped
   "sculpted surface / outer bottom edge" to "tapered wall /
   pocket floor (Z 3.00)". The same gap moved the eight_parts P07
   fillet location (473.6,31.3), Z 7.50 → (473.6,31.4), Z 5.00.
   Fix: `readFaces` uses the centre of mass for planes and
   `kernel.surfacePoint` at mid-UV otherwise; `surfacePoint`
   (wrapping the raw `pointOnSurface`) was added to the `Kernel`
   interface for exactly this.
6. **Wire edges arrive in stored order, not connection order** —
   build123d's `Wire.edges()` uses `BRepTools_WireExplorer`
   (connection order); the kernel's `getSubShapes(wire, "edge")`
   returns the stored order. On eight_parts P03 the stored order
   is [left, bottom, right, top] (a CW chain) while the connected
   order is [left, top, right, bottom] (CCW) — every LINE in the
   DXF came out reversed, breaking the canonical signature while
   the geometry was identical (P03, P07, P08, kookabus P01/P02/
   P03, machined). The raw occt-wasm API exposes no
   WireExplorer, so the classifier chains the edges itself
   (`wireEdgesOrdered`: start at the first stored edge, take the
   unused edge whose oriented start meets the current oriented
   end) and uses it in `wireSegments`, `wireSamplePoints`, and
   `wireIsSingleCircle`. (Kookabus P02's 42 notch diffs were the
   same root cause: the notch scan order follows the segment
   order, so the notches came out pairwise swapped.)
7. **Parameter interpolation form is multiply-then-divide** —
   Python samples `p0 + (p1-p0)*i/n`; the port had
   `first + (last-first)*(i/n)`. The two differ by 1 ULP, and the
   profile tie-break on eight_parts P03 was decided by exactly
   1 ULP in the sampled-polygon area (pre-fuse; that pick is
   the fuse-failure fallback now — Python: top
   3487.847222222222, bottom ...223 — bottom wins; the port had
   both ...222 and picked the top face, flipping the profile loop
   CW↔CCW). Fix: Python's form in all three interpolation sites
   (`edgeSegments` spline, `wireSamplePoints`, `edgeCenterOfMass`
   poly). After the fix the areas are bit-identical to Python's.

## Extra checks run in this port

- **ARC-span repair (FOLLOW-UP 1, verified; retired V4.26):** the V3
  `ts/offset.ts` reader (`parseDxf` + `entitiesToSegs` +
  `repairArcsInLayer` + `assemble`) run over all 16 TS-written
  DXFs: **0 arcs repaired** (97 ARC entities, 61 layers), and 0
  on the Python references too. The TS classifier's segment list
  carries the true span (global XY endpoint angles, CCW-vs-CW by
  span match), so the downstream repair is vestigial for current
  classifier output — both Python and TS. The repair was not
  removed in V4.4 (it lived in `ts/`, used by the V3 pipeline on
  Python-produced DXFs); it was retired in V4.26 after V3 closed
  and the current bench/parity DXFs re-measured at zero repairs.
- **Rotated-classification parity (spike's V4.4 check):**
  container P01 rotated 180° about X through its bbox centre
  via `kernel.transform` (in-memory), exported, classified:
  pocket flips to `POCKET NOT FROM TOP`, 2 layers, 8 thru holes.
  TS vs Python classifying the same TS-exported file: **0
  manifest diffs, identical DXF signature, identical report**.
  TS vs Python's own `orient_search.rotate_solid` + export:
  identical DXF signature; the only manifest diff is the
  `source_step` path. So `transform` + classification compose,
  and the kernel rotation is equivalent to `rotate_solid`. (A
  90° X-rotation of the same part was also tried: the part is a
  Ø100 disc, so the rotated part has no planar-Z face at all and
  both classifiers correctly report `NO PLANAR Z FACE FOUND` —
  the 90° case is not a useful parity fixture for this part.)

## Follow-ups (deliberately left)

- **FOLLOW-UP 1 — ARC-span repair belongs in the classifier's
  output, not as a downstream repair** (V4_BACKLOG.md V4.4 known
  follow-up). Verified above: the TS classifier needs no repair
  (0/97 arcs). DONE in V4.26: `repairArcsInLayer` /
  `repairArcSpans` and every caller were retired after V3 closed;
  legacy pre-fix kookabus DXFs under `test/external` are the known
  incompatibility.
- **Re-homes** (see § Scope boundaries): `suggestMaterial` →
  layout (V4.6); `parseMaterial` / `pruneReason` →
  orient search (V4.5); `orderEntries` → toolplan (V4.6).
  `ResolvedConfig` needs `max_drill_mm` and
  `post_method_overrides` (V4.7 config model).
- **`exportStep` stdout isolation** (kernel worker) — not needed
  in V4.4; a known V4.5 dependency (multi_part exports per-part
  STEPs; the server must not inherit the transfer-statistics
  chatter).
- **The 1-ULP profile tie-break** (§7) was inherently fragile:
  it depended on the two kernels' curve evaluation agreeing to
  the last ULP. DECIDED 2026-12-08 (pre-fuse claim superseded):
  the corpus-b2 silhouette fuse replaced the pick on the normal
  path, so no tie-break tolerance — plain first-max stays in the
  fuse-failure fallback for Python `max()` parity
  (`docs-v4/orient-port.md` Follow-ups;
  `lib/pipeline/profile_tiebreak.test.ts`).

## How to run the parity

```sh
cd ~/workspace/camwise-v4
bun run check && bun test            # green: 155 pass / 0 fail
bun docs-v4/parity/run-classify-parity.ts            # 16/16 clean
bun docs-v4/parity/run-classify-parity.ts --fixture kookabus
# regenerate the Python references (245 s):
env -u no_proxy -u NO_PROXY /home/hatch/workspace/multi_layer_dxf/.venv/bin/python docs-v4/parity/gen-classify-ref.py
```
