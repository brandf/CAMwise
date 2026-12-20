// Curved proving-wall reach witness (reachfaceproof §4.1,
// v426curvedprovingwall): a thick island at an arc/circle/poly
// proving wall with wall_gap_mm in (0, 0.01] clips the finish
// for every sibling form, but the hairline bound prices it
// guarded because no line face exists for a reach witness.
//
// Measured §0 (battery_v426curvedprovingwall_2026-12-10.log,
// probe ~/workspace/tmp-scratch/v426curvedprovingwall/,
// EM6.35 feed 30 plunge 10, depth 8):
//   circle pocket R30 c(35,35), island R10 gap 0.004 east:
//     generator 0 + finish_clipped_by_island under no sibling,
//     deeper-west and annular deeper alike; base est 18.694.
//   poly diamond pocket, island rect gap 0.004 to the NE edge:
//     generator 0 clipped (+ deeper west); base est 15.262.
//   EXACT tangency was the hostile exception: circle island
//     gap 0 flew 10 moves, so a witness must never zero
//     recorded gap 0 — emission and proof both require
//     wall_gap_mm >= 0.001. (Batch4 fullpass: those 10 moves
//     were the island mis-assigned as a second outer — its
//     first point lies on the outer boundary — flying a
//     contour inside the island material. The point-touch
//     boundary-aware parent probe (loopInsideLoop) now
//     assigns it as an island and the finish clips to 0
//     like gap 0.004; est still prices 18.694, an over-price,
//     never a false zero. Oracle repinned, witness unchanged.)
//   hairline crescent sliver following the circle wall
//     (gap 0.004, thickness 0.001) flies 96 moves; a point
//     1 mm along the wall from the proving point sits 0.0217
//     from the TANGENT line but only 0.005 radially from the
//     wall, so tangent-line reach is unsound for a concave
//     wall — the witness carries radial reach (centre +
//     radius), never tangent distance.
//
// Design: islands[].curved_reach_witness_mm, disjoint from
// reachfaceproof's line-face witness (absent in this tree;
// line proving walls emit nothing here and price as today).
// Arc/circle: [px, py, cx, cy, r] — island-region point P at
// radial reach >= 0.01 from the proving arc, its radial
// projection within the recorded tangent face
// (wall_gap_face_mm). Poly: [px, py, ex1, ey1, ex2, ey2] —
// P at reach >= 0.01 from the proving poly edge, projection
// inside the edge and within the tangent face. Beside a
// recorded gap in [0.001, 0.01] the clip holds for every
// step-ring offset d in [0, toolR] on the proving wall, so
// no sibling guard. Absent/bogus witness prices as today.
//
// Run: bun test lib/pipeline/island_curved_reach_witness.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { toolpathsEnvelope } from "../execution/toolpaths.ts";
import {
  estFinish,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ClassSeg } from "../geometry/index.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  feed_mm_s: null,
  finish_allowance_mm: 0.5,
  finish_corners: true,
  max_corner_radius_mm: null,
  max_plans: 3,
  plunge_mm_s: null,
  spindle_rpm: 20000,
  standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625],
  standard_endmills_mm: [1, 0.8, 0.5],
  stepdown_mm: 3,
  stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);
st._part_z_top = {};
const tool = makeEndmill(6.35, st);

const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426curvedprovingwall");
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

function pocket(est: PlanInputLayer["est"]): PlanInputLayer {
  return {
    layer: "POCKET_D8.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8, floor_z: 2, est,
  };
}
function deeper(bbox: [number, number, number, number]): PlanInputLayer {
  return {
    layer: "POCKET_D12.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 12, floor_z: 0,
    est: { bbox_mm: bbox },
  } as PlanInputLayer;
}

// Circle pocket R30 c(35,35), thick island R10 gap 0.004 east.
const CIRC_WITNESS = [64.988, 35, 35, 35, 30];
const circLayer = (opts: {
  gap?: number;
  witness?: unknown;
  face?: [number, number, number, number] | null;
} = {}) => {
  const gap = opts.gap ?? 0.004;
  return pocket({
    perimeter_mm: 188.496, depth_mm: 8, loop_count: 1,
    bbox_mm: [5, 5, 65, 65], island_count: 1,
    islands: [{
      perim_mm: 62.832,
      bbox_mm: [45 - gap, 25, 65 - gap, 45],
      start_mm: [65 - gap, 35], outward_mm: [1, 0],
      wall_gap_mm: gap,
      ...(opts.face === null
        ? {}
        : { wall_gap_face_mm: opts.face ?? [65, 34, 65, 36] }),
      ...(opts.witness !== undefined
        ? { curved_reach_witness_mm: opts.witness }
        : {}),
    } as never],
  });
};

// Poly diamond pocket, island rect gap 0.004 to the NE edge.
const POLY_WITNESS = [24.99, 4.994, 30, 0, 0, 30];
const polyLayer = (witness?: unknown) => pocket({
  perimeter_mm: 169.706, depth_mm: 8, loop_count: 1,
  bbox_mm: [-30, -30, 30, 30], island_count: 1,
  islands: [{
    perim_mm: 30, bbox_mm: [19.996, -5, 24.996, 5],
    start_mm: [24.996, 0], outward_mm: [1, 0], wall_gap_mm: 0.004,
    wall_gap_face_mm: [25.705, 4.295, 24.291, 5.709],
    ...(witness !== undefined ? { curved_reach_witness_mm: witness } : {}),
  } as never],
});

describe("estFinish: curved reach witness zeroes the guarded price", () => {
  test("circle thick gap 0.004 + witness: 0 under every sibling form", () => {
    const L = circLayer({ witness: CIRC_WITNESS });
    expect(estFinish(L, tool, st, [])).toBe(0);
    expect(estFinish(L, tool, st, [deeper([25, 25, 39, 45])])).toBe(0);
    expect(estFinish(L, tool, st, [deeper([-5, -5, 75, 75])])).toBe(0);
    expect(estFinish(L, tool, st, undefined)).toBe(0);
  });

  test("poly thick gap 0.004 + witness: 0 under deeper west / unknown", () => {
    const L = polyLayer(POLY_WITNESS);
    expect(estFinish(L, tool, st, [deeper([-25, -10, -5, 10])])).toBe(0);
    expect(estFinish(L, tool, st, undefined)).toBe(0);
  });

  test("convex arc wall + witness: 0", () => {
    const L = pocket({
      perimeter_mm: 200, depth_mm: 8, loop_count: 1,
      bbox_mm: [10, 10, 70, 50], island_count: 1,
      islands: [{
        perim_mm: 60, bbox_mm: [30.004, 20, 50, 40],
        start_mm: [50, 30], outward_mm: [1, 0], wall_gap_mm: 0.004,
        wall_gap_face_mm: [30, 29, 30, 31],
        curved_reach_witness_mm: [30.012, 30, 10, 30, 20],
      } as never],
    });
    expect(estFinish(L, tool, st, [deeper([55, 15, 68, 45])])).toBe(0);
  });

  test("fillet arc wall + witness: 0", () => {
    const L = pocket({
      perimeter_mm: 220, depth_mm: 8, loop_count: 1,
      bbox_mm: [0, 0, 60, 60], island_count: 1,
      islands: [{
        perim_mm: 68.268, bbox_mm: [40, 40, 57.067, 57.067],
        start_mm: [57.067, 48], outward_mm: [1, 0], wall_gap_mm: 0.006,
        wall_gap_face_mm: [57.778, 56.364, 56.364, 57.778],
        curved_reach_witness_mm: [57.063, 57.063, 50, 50, 10],
      } as never],
    });
    expect(estFinish(L, tool, st, undefined)).toBe(0);
  });
});

describe("estFinish: curved witness controls price as today", () => {
  test("absent witness: circle 18.694 / poly 15.262 guarded", () => {
    expect(estFinish(circLayer(), tool, st, [deeper([25, 25, 39, 45])]))
      .toBeCloseTo(18.694, 3);
    expect(estFinish(polyLayer(), tool, st, [deeper([-25, -10, -5, 10])]))
      .toBeCloseTo(15.262, 3);
  });

  test("exact tangency gap 0 + witness: priced (witness refuses gap 0)", () => {
    expect(estFinish(circLayer({ gap: 0, witness: CIRC_WITNESS }), tool, st, []))
      .toBeCloseTo(18.694, 3);
  });

  test("hairline reach 0.005 witness: priced", () => {
    expect(estFinish(
      circLayer({ witness: [64.995, 35, 35, 35, 30] }), tool, st, []))
      .toBeCloseTo(18.694, 3);
  });

  test("bogus witnesses: priced as today", () => {
    const bogus: unknown[] = [
      [Number.NaN, 35, 35, 35, 30],
      [64.988, 35, 35, 35, -30],
      [64.988, 35, 35, 35, 0],
      [20, 35, 35, 35, 30], // P outside island bbox
      [64.988, 35, 0, 0, 30], // projection nowhere near the face
      [64.988, 35, 35, 35], // wrong length
      [64.988, 35, 35, 35, 30, 1, 2], // wrong length
      "witness",
      42,
      [64.988, 35, 35, 35, Number.POSITIVE_INFINITY],
    ];
    for (const w of bogus) {
      expect(estFinish(circLayer({ witness: w }), tool, st, []))
        .toBeCloseTo(18.694, 3);
    }
  });

  test("witness without the tangent face: priced", () => {
    expect(estFinish(
      circLayer({ witness: CIRC_WITNESS, face: null }), tool, st, []))
      .toBeCloseTo(18.694, 3);
  });

  test("bogus wall_gap above the bbox gap + witness: priced", () => {
    // Island bbox east gap 0.004; recorded gap 0.01 overstates
    // the channel bound and earns no proof.
    const L = circLayer({ gap: 0.01, witness: CIRC_WITNESS });
    (L.est.islands![0] as { bbox_mm: number[] }).bbox_mm = [44.996, 25, 64.996, 45];
    expect(estFinish(L, tool, st, [])).toBeCloseTo(18.694, 3);
  });

  test("line proving wall, no curved witness: priced as today", () => {
    // reachfaceproof's territory; byte-identical here.
    const L = pocket({
      perimeter_mm: 240, depth_mm: 8, loop_count: 1,
      bbox_mm: [20, 20, 80, 80], island_count: 1,
      islands: [{
        perim_mm: 80, bbox_mm: [60, 40, 79.996, 60],
        start_mm: [79.996, 50], outward_mm: [1, 0], wall_gap_mm: 0.004,
        wall_gap_face_mm: [80, 20, 80, 80],
      }],
    });
    expect(estFinish(L, tool, st, [deeper([85, 30, 100, 70])]))
      .toBeCloseTo(23.269, 3);
  });
});

// Classifier emission. Dynamic import so the estimator
// controls above still run (and pass) on a base without the
// function — the RED is per-test, not a file-level import fail.
const classify = await import("./classify.ts") as unknown as {
  islandCurvedReachWitnessMm?: (
    outer: ClassSeg[], island: ClassSeg[], islandPoly: { x: number; y: number }[],
  ) => number[] | null;
};
const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
  kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 },
});
const rectSegs = (x0: number, y0: number, x1: number, y1: number): ClassSeg[] => [
  line(x0, y0, x1, y0), line(x1, y0, x1, y1),
  line(x1, y1, x0, y1), line(x0, y1, x0, y0),
];
const rectPoly = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 },
];
const circPoly = (cx: number, cy: number, r: number) =>
  Array.from({ length: 72 }, (_, i) => ({
    x: cx + r * Math.cos((i * 2 * Math.PI) / 72),
    y: cy + r * Math.sin((i * 2 * Math.PI) / 72),
  }));

describe("classifier: islandCurvedReachWitnessMm emission", () => {
  test("circle thick gap 0.004: radial witness, reach >= 0.01", () => {
    const w = classify.islandCurvedReachWitnessMm!(
      [{ kind: "circle", c: { x: 35, y: 35 }, r: 30 }],
      [{ kind: "circle", c: { x: 54.996, y: 35 }, r: 10 }],
      circPoly(54.996, 35, 10),
    )!;
    expect(w).not.toBeNull();
    expect(w.length).toBe(5);
    const reach = Math.abs(Math.hypot(w[0]! - w[2]!, w[1]! - w[3]!) - w[4]!);
    expect(reach).toBeGreaterThanOrEqual(0.01);
    expect(w[2]).toBeCloseTo(35, 3);
    expect(w[4]).toBeCloseTo(30, 3);
  });

  test("hairline crescent sliver: null (radial reach < 0.01)", () => {
    const pts: { x: number; y: number }[] = [];
    for (let a = -20; a <= 20; a += 2) {
      pts.push({ x: 35 + 29.996 * Math.cos((a * Math.PI) / 180), y: 35 + 29.996 * Math.sin((a * Math.PI) / 180) });
    }
    for (let a = 20; a >= -20; a -= 2) {
      pts.push({ x: 35 + 29.995 * Math.cos((a * Math.PI) / 180), y: 35 + 29.995 * Math.sin((a * Math.PI) / 180) });
    }
    expect(classify.islandCurvedReachWitnessMm!(
      [{ kind: "circle", c: { x: 35, y: 35 }, r: 30 }],
      [{ kind: "poly", pts }],
      pts,
    )).toBeNull();
  });

  test("exact tangency gap 0: null (witness refuses gap 0)", () => {
    expect(classify.islandCurvedReachWitnessMm!(
      [{ kind: "circle", c: { x: 35, y: 35 }, r: 30 }],
      [{ kind: "circle", c: { x: 55, y: 35 }, r: 10 }],
      circPoly(55, 35, 10),
    )).toBeNull();
  });

  test("line proving wall: null (reachfaceproof territory)", () => {
    expect(classify.islandCurvedReachWitnessMm!(
      rectSegs(20, 20, 80, 80), rectSegs(60, 40, 79.996, 60),
      rectPoly(60, 40, 79.996, 60),
    )).toBeNull();
  });

  test("poly proving wall: edge witness, reach >= 0.01", () => {
    const w = classify.islandCurvedReachWitnessMm!(
      [{ kind: "poly", pts: [{ x: 30, y: 0 }, { x: 0, y: 30 }, { x: -30, y: 0 }, { x: 0, y: -30 }] }],
      rectSegs(19.996, -5, 24.996, 5),
      rectPoly(19.996, -5, 24.996, 5),
    )!;
    expect(w).not.toBeNull();
    expect(w.length).toBe(6);
  });

  test("convex arc wall: radial witness", () => {
    const outer: ClassSeg[] = [
      line(10, 50, 70, 50), line(70, 50, 70, 10), line(70, 10, 10, 10),
      { kind: "arc", c: { x: 10, y: 30 }, r: 20, a0: -90, a1: 90 },
    ];
    const w = classify.islandCurvedReachWitnessMm!(
      outer, rectSegs(30.004, 20, 50, 40), rectPoly(30.004, 20, 50, 40))!;
    expect(w).not.toBeNull();
    expect(w.length).toBe(5);
    expect(w[4]).toBeCloseTo(20, 3);
  });
});

// Generator hostile pins: the flown forms the witness zeroes
// really fly nothing; the tangency form it refuses now
// clips too (batch4 island assignment) and stays priced.
function fly(name: string, ents: string, layers: PlanInputLayer[]) {
  mkdirSync(SCRATCH, { recursive: true });
  const dir = mkdtempSync(join(SCRATCH, name + "-"));
  DIRS.push(dir);
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3, job_id: name, config_snapshot: {}, z_top: 10,
    parts: [{ name: "P01", height_mm: 10, z_top: 10, top_z: 10 }],
    material: null, suggested_material: { x: 200, y: 200, thickness: 10 },
    layers,
    tool_plan: { chosen: "A", plans: [{ id: "A",
      tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30,
        plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3.0, stepover_mm: 2.54 }],
      layers: [{ operation: "pocket", kind: "finish", layer: "POCKET_D8.00",
        tool_id: "EM6.35", allowance_mm: 0, tabs: null }] }] },
    cut_order: ["drill", "pocket", "profile"],
  }, null, 2));
  const env = toolpathsEnvelope(dir) as {
    ok: boolean;
    toolpaths?: { operations: { moves: unknown[]; skipped?: { reason: string }[] }[] };
  };
  expect(env.ok).toBe(true);
  const op = env.toolpaths!.operations[0]!;
  return {
    moves: op.moves.length,
    skipped: (op.skipped ?? []).map((s) => s.reason),
    estS: estFinish(layers[0]!, tool, st, layers.slice(1)),
  };
}
const circEnt = (layer: string, x: number, y: number, r: number) =>
  `  0\nCIRCLE\n  8\n${layer}\n 10\n${x}\n 20\n${y}\n 40\n${r}\n`;
const polyEnt = (layer: string, pts: [number, number][]) =>
  `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n` +
  pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");

describe("generator hostile: curved-wall forms", () => {
  test("circle gap 0.004 + deeper west: flies 0, est 0 with witness", () => {
    const r = fly("circ-gap004-west",
      circEnt("POCKET_D8.00", 35, 35, 30) + circEnt("POCKET_D8.00", 54.996, 35, 10) +
      polyEnt("POCKET_D12.00", [[25, 25], [39, 25], [39, 45], [25, 45]]),
      [circLayer({ witness: CIRC_WITNESS }), deeper([25, 25, 39, 45])]);
    expect(r.moves).toBe(0);
    expect(r.skipped).toContain("finish_clipped_by_island");
    expect(r.estS).toBe(0);
  });

  test("circle gap 0 tangency: flies 0 clipped, est priced even with witness", () => {
    // Batch4: tangent island assigned as island (was a second
    // outer flying inside island material); ring clips whole.
    const r = fly("circ-gap0",
      circEnt("POCKET_D8.00", 35, 35, 30) + circEnt("POCKET_D8.00", 55, 35, 10),
      [circLayer({ gap: 0, witness: CIRC_WITNESS })]);
    expect(r.moves).toBe(0);
    expect(r.skipped).toContain("finish_clipped_by_island");
    expect(r.estS).toBeCloseTo(18.694, 3);
  });

  test("poly gap 0.004 + deeper west: flies 0, est 0 with witness", () => {
    const r = fly("poly-gap004-west",
      polyEnt("POCKET_D8.00", [[30, 0], [0, 30], [-30, 0], [0, -30]]) +
      polyEnt("POCKET_D8.00", [[19.996, -5], [24.996, -5], [24.996, 5], [19.996, 5]]) +
      polyEnt("POCKET_D12.00", [[-25, -10], [-5, -10], [-5, 10], [-25, 10]]),
      [polyLayer(POLY_WITNESS), deeper([-25, -10, -5, 10])]);
    expect(r.moves).toBe(0);
    expect(r.skipped).toContain("finish_clipped_by_island");
    expect(r.estS).toBe(0);
  });
});
