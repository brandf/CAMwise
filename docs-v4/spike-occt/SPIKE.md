# V4.1 spike: occt-wasm covers the classifier — proven in code

**Verdict: PASS. All six classifier needs from V4_SCOPE.md §4.2 are proven
in running code against real STEP fixtures, plus every supporting call the
port actually needs. No capability gap in the typed API; `getRawModule()` was
not needed for anything. The V4.2 gate holds on the kernel side (the DXF
writer is the other half of V4.2 and is not covered here).**

- Package: `occt-wasm` **5.18.6** (npm, MIT OR Apache-2.0), installed in this
  directory only (`package.json`, `bun.lock`); no shipped code touched.
- Run: `bun test spike.test.ts` — **19 pass, 0 fail, 295 expect() calls,
  ~14 s** (kernel init dominates). Probes: `probe.ts` (broad walk),
  `probe2.ts` (the subtle questions). Raw numbers: `results.json`.
- Python reference: `step_to_vcarve.py --mode check` on the same four parts
  (plus a direct `BRepClass3d_SolidClassifier` ground-truth run for the
  island points). Everything below was checked against it, not assumed.

## Per-call results

| Classifier need (scope §4.2) | occt-wasm call | Result |
|---|---|---|
| STEP import | `importStep(ArrayBuffer)` | All four parts import. `container.step` compound/2 solids/18 faces; `real_container.step` compound/2 solids/48 faces; `machined.step` solid/45 faces; `donut.step` solid/4 faces — face/edge/solid counts **identical** to the Python classifier on all four. |
| Topology walk | `getSubShapes(shape, "face" \| "edge" \| "wire" \| "solid")` | Works on compounds, solids, and faces. `getSubShapes(face, "wire")` returns outer + inner wires (container Z 12 face: 10 wires); `outerWire(face)` identifies the outer one (verified `isSame`). The through-cut logic (top-face inner wires) has what it needs. |
| Surface type + parameters | `surfaceType` + `surfaceData` | Plane (normal + frame), cylinder (radius + axis + location), cone (refRadius + semiAngle), torus (major + minor radii), sphere, bspline (full NURBS data). All five kinds present across the fixtures read correctly. |
| Curve type + parameters | `curveType` + `curveData` + `curveParameters` + `curvePointAtParam` | Line (point + direction), circle (centre + axis + xDirection + radius), bspline (degree, knots, poles, weights). `curvePointAtParam` samples spline edges — the port's `poly` fallback is covered by sampling it at N params. |
| Point classification | `classifyPointOnFace(face, u, v)` → `"in" \| "on" \| "out"` | Works — with one trap (see §2 below): the UV point must actually be inside the face. `containsPoint(shape, pt)` is the true solid test and **matches Python's `BRepClass3d_SolidClassifier` exactly on all 7 ground-truth points** (rib interior, counterbore, pocket void, magnet-hole void). |
| Tessellation | `tessellate(shape, {linearDeflection: 0.1})` | container 1,864 verts / 1,864 tris; real_container 4,230 / 5,392; machined 1,141 / 1,090; donut 508 / 504. `meshShape` reports one face group per face (18/48/45/4) and reuses the triangulation (2–18 ms after a tessellate). |
| Rotate / export (orient search) | `transform(shape, 3x4 matrix)` + `exportStep` | Rotate 90° about X: bbox axes swap exactly on all parts. `exportStep` round-trips face count + bbox exactly (to 1e-6) on all four parts. |

Supporting calls the port needs, all verified: `getBoundingBox` (exact,
per-shape and per-face), `getSurfaceArea` (face area), `getSurfaceCenterOfMass`
(face centre), `surfaceNormal(face, u, v)` (oriented normal — see §1),
`uvBounds` (cylinder angular span — see §4), `uvFromPoint`,
`shapeOrientation`, `getVolume`, `getSurfaceCenterOfMass`, `vertexPosition`.

## Python cross-check (all match)

- Face counts: 18 / 48 / 45 / 4 — identical on all four parts.
- Holes/pockets: container 8 holes dia 5.00 + 2 pockets; real_container
  8 holes dia 2.25 + 3 pockets; machined 8 holes + 4 pockets; donut 0/0.
- Cylinder spans: machined's four 90° partial cylinders (r=8 at
  (±52,±32)) read **exactly 90.0°** via `uvBounds`; all full cylinders read
  360.0°. Container's eight r=2.5 hole cylinders and two r=50 outer walls
  read 360.0° with the right centres and Z ranges.
- Pocket-floor direction (BRA-21): container.step floors at Z 12 and 17
  read oriented-normal Z = −1; the Z 0 bottom face also reads −1 (correctly
  — it is the bottom face, and Python skips top/bottom faces before the
  check). The two flagged floors are exactly Python's two
  `POCKET NOT FROM TOP` flags.
- Island test (`_wire_is_island`): rib-interior points (16.5, 0, 8.1) and
  (16.5, 0, 9.4) read inside; pocket-void (0, 0, 8.1) and magnet-hole void
  (20.5, 0, 8) read outside — on the compound and per-solid, matching
  `BRepClass3d` point for point. (One probe expectation was wrong, not the
  API: (16.5, 0, 10) is inside the Top — the counterbore floor is at Z 9.5,
  the rib top — and Python agrees.)

## Timings (this VM, steady state unless noted)

| Operation | Time |
|---|---|
| `OcctKernel.init()` (WASM load + compile, once per process) | 1,400–1,700 ms |
| `importStep`, container.step (51 KB) | 84–88 ms |
| `importStep`, donut.step (9 KB) | ~130 ms |
| `importStep`, real_container.step (155 KB, 48 faces) | 130–200 ms |
| `importStep`, machined.step (140 KB, 4 bspline faces) | 240–290 ms |
| First import/export in a process (warmup) | +~700 ms on the first call only |
| `tessellate` (0.1 / 0.5) | 28 ms (donut) – 389 ms (real_container) |
| `exportStep` | ~20–50 ms steady state |
| Per-face walk (48 faces: surfaceData + area + CoM + bbox + uvBounds + normal) | sub-ms per call; whole 4-part probe ≈ 10 s wall including init + warmups |
| Python baseline for comparison | `from build123d import import_step` alone: **12.7 s** wall; the 4-part `--mode check` run: 76 s total |

Cold start to first classification: WASM ≈ 2.5 s (init + first import) vs
Python ≈ 13 s (library import alone). The WASM path is ~5× faster to first
answer and ~50× faster per import after warmup.

## Gotchas the port must handle (all proven, none blocking)

1. **`surfaceData`'s plane normal ignores face orientation; `surfaceNormal`
   respects it.** For the two reversed pocket floors, `surfaceData.normal.z`
   reads +1 while `surfaceNormal.z` reads −1. The port must take the normal
   from `surfaceNormal(face, u, v)` at the face-centre UV (or multiply the
   surface normal by the face orientation) — never from `surfaceData` alone.
   The BRA-21 pocket-direction test depends on this.
2. **The UV-box centre is not an interior point on holed faces.** Donut's
   annular faces classify their UV centre `"out"` — the centre is the hole.
   `classifyPointOnFace` needs a sampled interior UV: a triangle centroid
   from the face's own tessellation works (proven in the test on every planar
   face of all four parts). Note also that `classifyPointOnFace` is a 2D
   face-boundary test, not the solid test — the island test is `containsPoint`.
3. **Wire order needs `shapeOrientation`; raw curve order does not chain.**
   On machined.step's outer wire, chaining raw first→last points leaves a
   65.5 mm max gap; applying `shapeOrientation` (swap first/last on
   `"reversed"` edges) closes it to 0. Vertex order from
   `getSubShapes(edge, "vertex")` is also raw order — use the orientation,
   not the vertices. This replicates Python's `wire_segments`
   endpoint-matching with one call per edge.
4. **Cylinder angular span comes from `uvBounds`, not `curveData`.**
   `uMax − uMin` in radians is the face's angular span (90.0° / 360.0°
   verified). `getFaceCylinderData` gives radius only.
5. **`containsPoint` works on compounds.** On the 2-solid files it returns
   true if the point is in either solid — which is what the island test
   wants (the test only asks "is there material here"). The port can test
   against the whole imported shape; per-solid tests agree with Python too.
6. **`exportStep` prints OCCT "Statistics on Transfer (Write)" to
   STDOUT.** `importStep` is silent; `exportStep` is not, and there is no
   print hook in `InitOptions`. The CLI contract is exactly one JSON object
   on stdout — so the kernel layer must isolate the WASM module's stdout
   (the package ships `OcctWorker` + `worker-entry`, so a worker-based
   kernel is the natural shape) or capture stdout around export calls.
   Do not let this chatter near `--json` output.
7. **First-call warmup is ~+700 ms** on the first import/export in a
   process. The CLI pays it once per invocation; the server pays it once at
   startup (init once, hold the kernel — do not init per job).
8. **Face centre: use `getSurfaceCenterOfMass`, not a mesh centroid.**
   The API docs warn the two diverge on non-planar and holed faces; the
   classifier uses the centre for face identity (Z levels) and the
   normal-at-centre, so the area-weighted centre is the right one.
9. **B-spline faces/edges need no evaluation in the classifier** — only the
   kind (flag non-prismatic) plus sampling for edges. Both are present:
   `surfaceData` returns full NURBS data for bspline faces; `curveData`
   returns degree/knots/poles for bspline edges and `curvePointAtParam`
   evaluates them.
10. **WASM payload is 21.4 MB on disk** (`dist/occt-wasm.wasm`; ~4.7 MB
    brotli per the brepjs docs). `OcctKernel.init({ wasm })` accepts a path
    or buffer, so the CLI can ship it as a file — the Windows setup must
    account for it (V4_SCOPE §8.3 already carries this).

## What this changes for V4.2 / V4.3

- **V4.2 gate (kernel half): PASS.** Nothing in the typed API failed; the
  escape hatch was not needed. V4.2's remaining work is the DXF-writer
  spike (both candidates) plus two measurements this spike did not take:
  Kookabus import time/memory (the STEP is 2.0 MB —
  the 343 MB figure is the Kookabus job dir, sim/delta.bin
  ~331 MB; the largest job by output, untested here) and browser-side WASM load.
- **Kernel interface (V4.3):** a narrow typed wrapper around `OcctKernel`
  with exactly the calls used above. Two requirements come out of this
  spike: (a) stdout isolation for `exportStep` (worker or capture — see §6);
  (b) handle discipline — the probes release handles liberally and the
  real layer must not leak them across jobs (use `releaseSince` marks or
  per-job release). Init once per process.
- **Classifier port (V4.4) is a 1:1 mapping, not a redesign.** Python →
  occt-wasm: `import_step` → `importStep`; `solids()/faces()` →
  `getSubShapes`; `BRepAdaptor_Surface` → `surfaceType` + `surfaceData`;
  `f.normal_at()` → `surfaceNormal` at the centre UV (gotcha §1);
  `f.bounding_box()` → `getBoundingBox`; `f.area` → `getSurfaceArea`;
  `f.center()` → `getSurfaceCenterOfMass`; `f.outer_wire()` → `outerWire`;
  face wires → `getSubShapes(face, "wire")`; `BRepAdaptor_Curve` →
  `curveType` + `curveData` + `curveParameters` + `curvePointAtParam`;
  edge start/end + wire direction → `curvePointAtParam` +
  `shapeOrientation` (gotcha §3); `BRepClass3d_SolidClassifier` →
  `containsPoint`; `export_step` → `exportStep`; `Location`/rotate →
  `transform` with a 3x4 matrix. The orient-search rotation needs a
  rotated-classification parity check in V4.4 (this spike proved the bbox
  swap, not classification-after-rotation).
- **Risks carried forward:** Kookabus scale (import time/memory unknown);
  browser WASM load unproven; the stdout chatter (§6) is a real CLI hazard
  if the kernel runs in-process; `meshShape` reusing a stale triangulation
  after a `transform` needs a check in V4.4 (tessellate after transforming,
  not before).

## Files in this directory

- `SPIKE.md` — this document.
- `spike.test.ts` — 19 tests, 295 expects, green (`bun test`).
- `probe.ts`, `probe2.ts` — exploratory probes (broad walk; subtle questions).
- `results.json` — probe 1's full per-face output (all four parts).
- `package.json` / `bun.lock` — `occt-wasm@5.18.6` only; private, not shipped.
