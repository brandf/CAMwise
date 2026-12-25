// v428stockoopsie — fresh kookabus stock_oopsie 0.1mm3
// (Round 11 residual).
//
// Verify-first on base v4 d348b462 (TMPDIR=tmp-scratch,
// node_modules copied boundaryraster sibling, never bun
// install; bench home copied read-only to scratch):
// fresh kookabus margin-20 remedy job (default margin-15
// guides refuse under-clamped, v428loopkeepout) plan ->
// guides (4 clamps) -> toolpaths 462 ops / 334,366 moves
// -> gcode both setups -> sim: clamp pass 0 collisions
// min +2.495, holder pass 0 min +3.600, check-A gouge 0,
// side-B residual 26 features / 3,975 probes / 0 failed,
// gouge 0.062 mm3, leftover 1,278.699 mm3 (the adjudicated
// slug/windowweb extra — Brandon decision, untouched).
// The named failure is stock_oopsie on P01: 0.057 mm3
// over 2 columns, max depth 11.30, worst cluster
// (165.675, 46.225); plus P02 0.005 mm3 over 1 column,
// max depth 2.00 at (235.275, 61.225). Pitch 0.05,
// column area 0.0025, so P01 is exactly two isolated
// columns uncovered 11.3 mm each (2*11.3*0.0025=0.0565)
// and P02 one column uncovered 2.0 mm.
//
// Decomposition (exact columns/material):
//  P01 (165.675,46.225) + NW twin: the SW/NW corner
//  wedges of P01_P01__POCKET_D11.30, the sharp rect
//  [165.525,46.2]-[168.525,63.65] floor z10.5, EM1.00.
//  Its west wall x165.525 is shared with the deeper
//  P01_P01__POCKET_D18.80 (floor z3, east wall the same
//  plane), so the F13 step-overcut ring flies with its
//  centre ON the shared wall (moves x165.525
//  y63.15->46.7 at every level) and its disc clears the
//  west corner wedges to the floor — correct design
//  clearing, the wedge is inside the design rect. But
//  the cross-flip overlay (side_b_sim sharp-pocket
//  branch) voids the pocket as a filleted rect at tool
//  radius 0.5, on the stated assumption that classifier
//  pockets carry design corner arcs and never take the
//  branch; this classifier pocket is sharp, so the
//  wedge columns read as solid [0,21.8] against sim
//  [0,10.5]: uncovered [10.5,21.8] = 11.30 exactly.
//  Verifier reachable-void artifact, not a flown
//  defect: the east corners (no shared wall) keep their
//  wedge and match the fillet.
//  P02 (235.275,61.225): the 2.0 mm web [9.9,11.9]
//  between the D9.90 bottom cavity ceiling and the
//  part top, 0.078 mm outside the P02_P02__THROUGH_CUT
//  window outline. The through-cut flies EM0.50 with
//  declared overcut 0.069/side (centre offset
//  0.25-0.069-0.01=0.171 inside the outline); its disc
//  grazes the column centre (dist 0.2489 < r0.25) and
//  cuts the web. The overlay hole mask is the design
//  outline with NO overcut expansion (buildStockOverlay
//  applies overcutByLayer to pocket voids only), so
//  the column sits 3 columns outside the mask edge —
//  one past the 2-column boundary-excuse ring — and
//  reads oopsie. Declared-overcut verifier artifact:
//  the solid must exclude the declared overcut band
//  for profile holes exactly as it does for pockets.
//
// Fix shape (M2): (1) the sharp-pocket reachable void
// fillets only corners whose walls are not shared with
// a deeper adjacent pocket of the same part (a shared
// deeper wall is flown centre-on-wall by the step
// overcut, so that corner is reachable sharp); hostile
// control: same ring with the neighbour NOT deeper
// still oopsies by name. (2) buildStockOverlay expands
// a profile hole mask by its declared overcut (and
// shrinks an outer profile mask by its overcut — the
// solid excludes the declared cut band either way);
// hostile controls: no overcut, and a column cut well
// past the overcut band, still oopsie by name. The
// verifier is never weakened: no excuse radius grows,
// no tolerance moves, slug/windowweb extra untouched.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test
//   lib/app/stock_oopsie.test.ts
import { describe, test, expect } from "bun:test";
import { join } from "node:path";
import { prepareSim } from "../execution/sim.ts";
import { createSimGrid, setGridEndpointValue } from "../execution/sim_grid.ts";
import { verifySideBSim } from "../execution/side_b_sim.ts";
import { buildStockOverlay, validateStock } from "../execution/sim_validate.ts";

type Obj = Record<string, any>;

const rectLoop = (layer: string, x1: number, y1: number, x2: number, y2: number) => ({
  layer,
  closed: true,
  segs: ([[x1, y1, x2, y1], [x2, y1, x2, y2], [x2, y2, x1, y2], [x1, y2, x1, y1]] as const)
    .map(([ax, ay, bx, by]) => ({
      kind: "line" as const, p1: { x: ax, y: ay }, p2: { x: bx, y: by },
    })),
});
const mv = (t: string, x: number, y: number, z: number) => ({ t, x, y, z });

/** Raster-clear rect [x1,y1,x2,y2] at floor z, tool radius
 * r, stepover s (centre inset r from the walls). */
function clearRect(x1: number, y1: number, x2: number, y2: number, z: number, r: number, s: number) {
  const moves: Obj[] = [mv("rapid", x1 + r, y1 + r, 25), mv("feed", x1 + r, y1 + r, z)];
  let dir = 1;
  for (let y = y1 + r; y <= y2 - r + 1e-9; y += s) {
    const xa = dir > 0 ? x1 + r : x2 - r;
    const xb = dir > 0 ? x2 - r : x1 + r;
    moves.push(mv("feed", xa, y, z), mv("feed", xb, y, z));
    dir = -dir;
  }
  moves.push(mv("rapid", x1 + r, y1 + r, 25));
  return moves;
}

/** The kookabus P01 shape in miniature: sheet 60x40x20,
 * part [10,10]-[50,30] h20, deep pocket [12,12]-[30,28]
 * floor `deepFloor`, sharp shallow pocket [30,16]-[33,24]
 * floor 10.5 sharing the west wall x=30 with the deep
 * pocket, flown EM1 with the step-overcut ring centre on
 * the shared wall; bottom pocket [38,14]-[46,22] depth 2
 * flown on side B; deferred profile on side B. */
function sharedWallJob(deepFloor: number) {
  const jobLayers = [
    { layer: "P01__PROFILE", operation: "profile", part: "P01" },
    { layer: "P01__DEEP", operation: "pocket", part: "P01" },
    { layer: "P01__SHALLOW", operation: "pocket", part: "P01" },
    { layer: "P01__SIDE_B_POCKET", operation: "pocket", part: "P01", side: "bottom", footprint_mm: [38, 14, 46, 22], cut_depth: 2 },
  ];
  const loadedLayers = [
    { layer: "P01__PROFILE", operation: "profile", part: "P01", side: "B", z_bottom_mm: 0, z_top_mm: 20, loops: [rectLoop("P01__PROFILE", 10, 10, 50, 30)], floor_fillet_radius_mm: null },
    { layer: "P01__DEEP", operation: "pocket", part: "P01", side: "A", z_bottom_mm: deepFloor, z_top_mm: 20, loops: [rectLoop("P01__DEEP", 12, 12, 30, 28)], floor_fillet_radius_mm: null },
    { layer: "P01__SHALLOW", operation: "pocket", part: "P01", side: "A", z_bottom_mm: 10.5, z_top_mm: 20, loops: [rectLoop("P01__SHALLOW", 30, 16, 33, 24)], floor_fillet_radius_mm: null },
    { layer: "P01__SIDE_B_POCKET", operation: "pocket", part: "P01", side: "B", z_bottom_mm: 18, z_top_mm: 20, loops: [], floor_fillet_radius_mm: null },
  ];
  const ops = [
    { layer: "P01__DEEP", operation: "pocket", tool_id: "EM2", side: "A", z_bottom_mm: deepFloor, moves: clearRect(12, 12, 30, 28, deepFloor, 1, 1.2) },
    { layer: "P01__SHALLOW", operation: "pocket", tool_id: "EM1", side: "A", z_bottom_mm: 10.5, moves: [
      mv("rapid", 32.5, 23.5, 25), mv("feed", 32.5, 23.5, 10.5),
      mv("feed", 30.5, 23.5, 10.5), mv("feed", 30, 23.5, 10.5), mv("feed", 30, 16.5, 10.5),
      mv("feed", 30.5, 16.5, 10.5), mv("feed", 32.5, 16.5, 10.5), mv("feed", 32.5, 23.5, 10.5),
      mv("feed", 31.5, 23.5, 10.5), mv("feed", 31.5, 16.5, 10.5), mv("feed", 32.5, 16.5, 10.5),
      mv("rapid", 32.5, 23.5, 25),
    ] },
    { layer: "P01__SIDE_B_POCKET", operation: "pocket", tool_id: "EM2", side: "B", z_bottom_mm: 18, moves: clearRect(14, 14, 22, 22, 18, 1, 1.2) },
    { layer: "P01__PROFILE", operation: "profile", tool_id: "EM2", side: "B", z_bottom_mm: 0, z_top_mm: 20,
      tabs: { count: 4, length_mm: 5, thickness_mm: 3, positions: [{ loop: 0, s_mm: 20 }, { loop: 0, s_mm: 50 }, { loop: 0, s_mm: 80 }, { loop: 0, s_mm: 110 }] },
      moves: [
        mv("rapid", 9, 9, 25), mv("feed", 9, 9, 0), mv("feed", 51, 9, 0),
        mv("feed", 51, 31, 0), mv("feed", 9, 31, 0), mv("feed", 9, 9, 0),
        mv("rapid", 9, 9, 25),
      ] },
  ];
  const job: Obj = {
    material: { x: 60, y: 40, thickness: 20 },
    suggested_material: { x: 60, y: 40, thickness: 20 },
    parts: [{ name: "P01", height_mm: 20, z_top: 20, footprint_mm: [40, 20], x_mm: 10, y_mm: 10, bottom_features: [
      { part: "P01", type: "pocket", depth_mm: 2, floor_z_mm: 2, footprint_mm: [38, 14, 46, 22],
        side_a_centre_mm: [42, 18], side_b_centre_mm: [18, 18],
        side_a_footprint_mm: [38, 14, 46, 22], side_b_footprint_mm: [14, 14, 22, 22], area_mm2: 64 },
    ] }],
    layout: [{ name: "P01", x_mm: 10, y_mm: 10, w_mm: 40, d_mm: 20, sheet: 0 }],
    layers: jobLayers,
    tool_plan: { chosen: "A", plans: [{ id: "A",
      tools: [
        { id: "EM1", kind: "endmill", dia_mm: 1, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000 },
        { id: "EM2", kind: "endmill", dia_mm: 2, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000 },
      ],
      layers: jobLayers.map((l) => ({
        layer: l.layer, operation: l.operation,
        tool_id: l.layer === "P01__SHALLOW" ? "EM1" : "EM2",
        overcut_mm_per_side: 0,
      })),
    }] },
    toolpaths: { version: 1, clearance_z_mm: 25, operations: ops },
    flip_registration: { status: "ready", sheets: [{
      sheet: 0, status: "ready", reason: null, sheet_mm: [60, 40], thickness_mm: 20,
      frame: { axis: "vertical", centreline_mm: 30, formula: "x' = 60 - x, y' = y" },
      fence_datum: { edge: "bottom", line: "y = 0", instruction: "mark" },
      registration_holes: [
        { x_mm: 5, y_mm: 5, diameter_mm: 6, depth_mm: 20, through: true },
        { x_mm: 55, y_mm: 5, diameter_mm: 6, depth_mm: 20, through: true },
      ],
      hole_separation_mm: 50, relocated: false, relocation_reason: null,
      clamp_collision_checked: true, bottom_features: [], flip_instruction: "flip",
    }] },
  };
  const prep = prepareSim(job, null);
  const loaded: Obj = { job, layers: loadedLayers, bounds: null };
  return verifySideBSim({
    jobDir: join(import.meta.dir, "..", ".."),
    job, loaded: loaded as never, prep,
    gridDims: { nx: 1200, ny: 800, pitchMm: 0.05 }, tol: 0.1, signal: null,
  });
}

describe("stock_oopsie shared-wall sharp pocket (kookabus P01)", () => {
  test("deeper neighbour sharing the wall: step-overcut corner clearing is not oopsie", () => {
    const r = sharedWallJob(3);
    expect(r.validation.parts[0]!.oopsie_volume_mm3).toBe(0);
    expect(r.residual.gouge_mm3).toBe(0);
    expect(r.failures.map((f) => f.code)).not.toContain("stock_oopsie");
  });

  test("hostile: neighbour NOT deeper, same centre-on-wall ring still oopsies by name", () => {
    const r = sharedWallJob(12);
    expect(r.validation.parts[0]!.oopsie_volume_mm3).toBeGreaterThan(0);
    expect(r.validation.parts[0]!.error).toBe("stock_oopsie");
  });
});

/** The kookabus P02 shape at overlay level: part
 * [10,10]-[50,30] h10, through window [20.03,16]-[26,24],
 * one column at (xColCentre, 20.025) cut through outside
 * the window (the overcut disc graze), everything else
 * exact. */
function overcutHole(overcut: number, xColCentre: number) {
  const nx = 1200, ny = 800, pitch = 0.05;
  const loaded: Obj = { job: {}, layers: [
    { layer: "P01__PROFILE", operation: "profile", part: "P01", z_bottom_mm: 0, z_top_mm: 10, loops: [rectLoop("P01__PROFILE", 10, 10, 50, 30)], floor_fillet_radius_mm: null },
    { layer: "P01__THROUGH", operation: "profile", part: "P01", z_bottom_mm: 0, z_top_mm: 10, loops: [rectLoop("P01__THROUGH", 20.03, 16, 26, 24)], floor_fillet_radius_mm: null },
  ] };
  const entries = [
    { layer: "P01__PROFILE", operation: "profile", tool_id: "EM2", tabs: null, skipped: [], moves: [] },
    { layer: "P01__THROUGH", operation: "profile", tool_id: "EM0.50", tabs: null, skipped: [], moves: [] },
  ];
  const overlay = buildStockOverlay(
    loaded as never, new Map([["P01", 10]]),
    { nx, ny, pitchMm: pitch, x0: 0, y0: 0, topMm: 20 },
    entries as never,
    new Map([["EM2", 1], ["EM0.50", 0.25]]),
    new Map(overcut > 0 ? [["P01__THROUGH", overcut]] : []),
  );
  const grid = createSimGrid(
    { x_min: 0, y_min: 0, x_mm: 60, y_mm: 40, top_mm: 20, suggested_thickness_mm: 20 },
    pitch, nx, ny,
  );
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const cx = (i + 0.5) * pitch, cy = (j + 0.5) * pitch;
    let hi = 0;
    if (cx >= 10 && cx <= 50 && cy >= 10 && cy <= 30) hi = 10;
    if (cx >= 20.03 && cx <= 26 && cy >= 16 && cy <= 24) hi = 0;
    if (Math.abs(cx - xColCentre) < 1e-9 && Math.abs(cy - 20.025) < 1e-9) hi = 0;
    setGridEndpointValue(grid, j * nx + i, 1, hi);
  }
  return validateStock(grid, overlay).parts[0]!;
}

describe("stock_oopsie declared-overcut profile hole (kookabus P02)", () => {
  test("graze column inside the declared overcut band's boundary ring is not oopsie", () => {
    // Column centre 0.105 west of the window outline
    // (kookabus: 0.078): 3 columns outside the design
    // mask edge, on the boundary ring of the
    // overcut-expanded mask.
    const p = overcutHole(0.069, 19.925);
    expect(p.oopsie_volume_mm3).toBe(0);
  });

  test("hostile: no declared overcut, same graze column oopsies by name", () => {
    const p = overcutHole(0, 19.925);
    expect(p.oopsie_volume_mm3).toBeGreaterThan(0);
    expect(p.error).toBe("stock_oopsie");
  });

  test("hostile: column cut well past the overcut band still oopsies by name", () => {
    const p = overcutHole(0.069, 19.775);
    expect(p.oopsie_volume_mm3).toBeGreaterThan(0);
    expect(p.error).toBe("stock_oopsie");
  });
});
