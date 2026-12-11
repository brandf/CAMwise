// Island reach witness (islandthicknessfield §4.1,
// v426reachfaceproof).
//
// The thick-island clip proof is sibling-guarded: a thick
// island touching the wall (gap 0, thickness 20) plus a
// qualifying deeper sibling still over-prices 23.269 though
// the generator clips it even with the step ring (measured
// §0, battery_v426reachfaceproof_2026-12-10.log, probe
// ~/workspace/tmp-scratch/v426reachfaceproof/probe.ts, EM6.35
// feed 30 plunge 10, depth 8: thick touching / thick gap
// 0.004 + deeper east sibling flies 0 clipped, est 23.269
// known-empty, deeper-east, deeper-west and unknown-sibling
// alike; hairline sliver reach 0.005 + deeper east also
// clips 0 but prices 20.609 — the safe over-price, unmoved;
// C strip following the wall + deeper east clips 0, est
// 49.927, but without the sibling it flies, so no witness
// may be emitted for it).
//
// The unconditional proof needs the reach point's proving
// face recorded: islands[].reach_witness_mm =
// [px, py, fx1, fy1, fx2, fy2], an island-REGION point P at
// distance >= 0.01 from the outer wall segment F nearest it.
// With a recorded gap g <= 0.01 (wall_gap_mm, or a bbox side
// gap) the finish clips for every step-ring offset
// d in [0, toolR] on every wall segment, so no sibling guard
// and no known sibling set are needed: if the ring offset on
// F is within toolR - 0.01 of P's reach it clips at P; if it
// is farther toward the wall, P lies deep inside the ring
// while the gap point lies outside it (or clips directly),
// and the connected island crosses the ring. Absent/bogus
// witness prices exactly as today (sibling-guarded form).
// The field is disjoint from wall_reach_mm
// (v426islandthicknessfield, DONE awaiting merge): a
// recorded hairline reach (< 0.01) contradicts a witness and
// wins — the witness proves nothing beside it.
//
// Run: bun test lib/pipeline/island_reach_witness.test.ts
import { describe, test, expect, beforeAll } from "bun:test";
import {
  estFinish,
  makeEndmill,
  planTools,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
// Dynamic so M1 RED shows the estimator failures instead of
// an import error masking the whole file.
let islandReachWitnessMm: (
  outer: ClassSeg[], island: ClassSeg[], poly: { x: number; y: number }[],
) => number[] | null;
beforeAll(async () => {
  const m = await import("./classify.ts") as Record<string, unknown>;
  islandReachWitnessMm = m.islandReachWitnessMm as typeof islandReachWitnessMm;
});
import type { ClassSeg } from "../geometry/index.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  feed_mm_s: null,
  finish_allowance_mm: 0.5,
  finish_corners: true,
  max_corner_radius_mm: null,
  max_plans: 10,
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

type Island = NonNullable<PlanInputLayer["est"]["islands"]>[number];
const isl = (r: Record<string, unknown>): Island => r as unknown as Island;

function pocket(est: PlanInputLayer["est"]): PlanInputLayer {
  return {
    layer: "POCKET_D8.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 8,
    floor_z: 2,
    est,
  };
}

const rect = (island: Island, extra: PlanInputLayer["est"] = {}) =>
  pocket({
    perimeter_mm: 240, depth_mm: 8, loop_count: 1,
    bbox_mm: [20, 20, 80, 80], island_count: 1,
    min_width_mm: 60, corner_radius_mm: 0, area_mm2: 3600,
    islands: [island],
    ...extra,
  });

// Thick island touching the east wall; witness P=(60,50),
// proving face the east wall segment, reach 20.
const WITNESS = [60, 50, 80, 20, 80, 80];
const thick = (extra: Record<string, unknown> = {}) => rect(isl({
  perim_mm: 80, bbox_mm: [60, 40, 80, 60],
  start_mm: [80, 50], outward_mm: [1, 0], wall_gap_mm: 0,
  ...extra,
}));
const deeperEast = (): PlanInputLayer => {
  const d = pocket({
    perimeter_mm: 200, depth_mm: 12, loop_count: 1,
    bbox_mm: [80, 20, 120, 80], min_width_mm: 40, area_mm2: 2400,
  });
  d.layer = "POCKET_D12.00";
  d.cut_depth = 12;
  d.floor_z = -2;
  return d;
};
const deeperWest = (): PlanInputLayer => {
  const d = pocket({
    perimeter_mm: 200, depth_mm: 12, loop_count: 1,
    bbox_mm: [-20, 20, 20, 80], min_width_mm: 40, area_mm2: 2400,
  });
  d.layer = "POCKET_D12.00";
  d.cut_depth = 12;
  d.floor_z = -2;
  return d;
};

describe("estFinish: reach witness proves thick clip unconditionally", () => {
  test("thick touching + witness + deeper east sibling: zero", () => {
    // Generator flies 0 clipped (step ring cannot rescue);
    // base est 23.269 sibling-guarded.
    expect(estFinish(thick({ reach_witness_mm: WITNESS }), tool, st, [deeperEast()]))
      .toBe(0);
  });

  test("thick touching + witness, unknown siblings: zero", () => {
    expect(estFinish(thick({ reach_witness_mm: WITNESS }), tool, st)).toBe(0);
  });

  test("thick touching + witness + deeper west sibling: zero", () => {
    // No shared proving face; generator still clips 0 (§0) —
    // the witness proof needs no shared face.
    expect(estFinish(thick({ reach_witness_mm: WITNESS }), tool, st, [deeperWest()]))
      .toBe(0);
  });

  test("thick gap 0.004 + witness + deeper east: zero", () => {
    const L = rect(isl({
      perim_mm: 80.008, bbox_mm: [59.996, 40, 79.996, 60],
      start_mm: [79.996, 50], outward_mm: [1, 0], wall_gap_mm: 0.004,
      reach_witness_mm: [59.996, 50, 80, 20, 80, 80],
    }));
    expect(estFinish(L, tool, st, [deeperEast()])).toBe(0);
    expect(estFinish(L, tool, st)).toBe(0);
  });

  test("notch wall_gap 0, bbox gaps wide + witness: zero", () => {
    const L = pocket({
      perimeter_mm: 280, depth_mm: 8, loop_count: 1,
      bbox_mm: [0, 0, 70, 70], island_count: 1,
      islands: [isl({
        perim_mm: 132, bbox_mm: [14, 18, 54, 44],
        start_mm: [54, 31], outward_mm: [1, 0], wall_gap_mm: 0,
        reach_witness_mm: [14, 31, 70, 0, 70, 70],
      })],
    });
    expect(estFinish(L, tool, st, [deeperEast()])).toBe(0);
    expect(estFinish(L, tool, st)).toBe(0);
  });

  test("witness reach exactly 0.01: zero (boundary)", () => {
    // Generator: reach 0.01 clips (§0 boundary form).
    const L = rect(isl({
      perim_mm: 40.012, bbox_mm: [79.99, 40, 79.996, 60],
      start_mm: [79.996, 50], outward_mm: [1, 0], wall_gap_mm: 0.004,
      reach_witness_mm: [79.99, 50, 80, 20, 80, 80],
    }));
    expect(estFinish(L, tool, st, [deeperEast()])).toBe(0);
  });

  test("absent witness: sibling-guarded form stands (control)", () => {
    expect(estFinish(thick(), tool, st, [])).toBeCloseTo(23.269, 3);
    expect(estFinish(thick(), tool, st, [deeperEast()])).toBeCloseTo(23.269, 3);
    expect(estFinish(thick(), tool, st)).toBeCloseTo(23.269, 3);
  });

  test("hairline witness reach 0.005: priced, unmoved (control)", () => {
    const L = rect(isl({
      perim_mm: 40.002, bbox_mm: [79.995, 40, 79.996, 60],
      start_mm: [79.996, 50], outward_mm: [1, 0], wall_gap_mm: 0.004,
      reach_witness_mm: [79.995, 50, 80, 20, 80, 80],
    }));
    expect(estFinish(L, tool, st, [])).toBeCloseTo(20.609, 3);
    expect(estFinish(L, tool, st, [deeperEast()])).toBeCloseTo(20.609, 3);
  });

  test("bogus witness is no signal: prices as today", () => {
    const bogus: unknown[] = [
      [Number.NaN, 50, 80, 20, 80, 80],
      [60, 50, 80, 20, 80, Number.POSITIVE_INFINITY],
      [10, 50, 80, 20, 80, 80], // P outside island bbox
      [60, 50, 200, 20, 200, 80], // face outside loop bbox
      [60, 50, 80, 50, 80, 50], // degenerate face
      [60, 50, 80, 55, 80, 60], // P projection outside face
      [79.995, 50, 80, 20, 80, 80], // reach 0.005 < 0.01
      [60, 50, 80, 20, 80], // wrong length
      "witness",
      42,
    ];
    for (const w of bogus) {
      expect(estFinish(thick({ reach_witness_mm: w }), tool, st, [deeperEast()]))
        .toBeCloseTo(23.269, 3);
      expect(estFinish(thick({ reach_witness_mm: w }), tool, st))
        .toBeCloseTo(23.269, 3);
    }
  });

  test("bogus wall_gap above bbox gap: witness proves nothing", () => {
    // wall_gap 5 with bbox gap 0 is geometrically impossible
    // (boguswallgap bound); the record earns no proof.
    const L = thick({ wall_gap_mm: 5, reach_witness_mm: WITNESS });
    expect(estFinish(L, tool, st, [deeperEast()])).toBeCloseTo(23.269, 3);
  });

  test("hairline wall_reach_mm beside witness: hairline wins", () => {
    // Composition with v426islandthicknessfield: a recorded
    // reach < 0.01 contradicts the witness; price as today.
    const L = thick({ reach_witness_mm: WITNESS, wall_reach_mm: 0.005 });
    expect(estFinish(L, tool, st, [deeperEast()])).toBeCloseTo(23.269, 3);
    expect(estFinish(L, tool, st, [])).toBeCloseTo(23.269, 3);
  });

  test("planner: thick + witness still refuses finish (control)", () => {
    const { plans, error } = planTools(
      [thick({ reach_witness_mm: WITNESS })], st, 70, { P01: 10 },
    );
    expect(error).toBeNull();
    const finishes = plans.flatMap((p) =>
      p.layers.filter((l) => l.kind === "finish").map((l) => l.tool_id));
    expect(finishes).toEqual([]);
  });
});

describe("classifier: islandReachWitnessMm measures region witness", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line",
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  });
  const rectSegs = (x0: number, y0: number, x1: number, y1: number): ClassSeg[] => [
    line(x0, y0, x1, y0),
    line(x1, y0, x1, y1),
    line(x1, y1, x0, y1),
    line(x0, y1, x0, y0),
  ];
  const polyOf = (pts: [number, number][]) => pts.map(([x, y]) => ({ x, y }));
  const outer = rectSegs(20, 20, 80, 80);
  const reachOf = (w: number[]) => {
    const [px, py, x1, y1, x2, y2] = w as [number, number, number, number, number, number];
    const dx = x2 - x1;
    const dy = y2 - y1;
    const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  };

  test("thick touching island: witness reach >= 0.01 on a wall face", () => {
    const w = islandReachWitnessMm(
      outer, rectSegs(60, 40, 80, 60),
      polyOf([[60, 40], [80, 40], [80, 60], [60, 60]]),
    );
    expect(w).not.toBeNull();
    expect(reachOf(w!)).toBeGreaterThanOrEqual(0.01);
    // P inside the island bbox, face endpoints on the loop bbox.
    expect(w![0]).toBeGreaterThanOrEqual(60);
    expect(w![0]).toBeLessThanOrEqual(80);
    expect(w![1]).toBeGreaterThanOrEqual(40);
    expect(w![1]).toBeLessThanOrEqual(60);
  });

  test("hairline sliver reach 0.005: no witness", () => {
    const w = islandReachWitnessMm(
      outer, rectSegs(79.995, 40, 79.996, 60),
      polyOf([[79.995, 40], [79.996, 40], [79.996, 60], [79.995, 60]]),
    );
    expect(w).toBeNull();
  });

  test("C strip following the wall: no witness (thick bbox, hairline region)", () => {
    const pts: [number, number][] = [
      [20.004, 20.004], [79.996, 20.004], [79.996, 79.996], [20.004, 79.996],
      [20.004, 79.995], [79.995, 79.995], [79.995, 20.005], [20.005, 20.005],
    ];
    const segs = pts.map((p, i) => {
      const q = pts[(i + 1) % pts.length]!;
      return line(p[0], p[1], q[0], q[1]);
    });
    expect(islandReachWitnessMm(outer, segs, polyOf(pts))).toBeNull();
  });

  test("square filling the pocket: interior witness found", () => {
    // Boundary reach 0.004 but interior deep — region, not
    // boundary (islandthicknessfield §0 filling-square form).
    const w = islandReachWitnessMm(
      outer, rectSegs(20.004, 20.004, 79.996, 79.996),
      polyOf([[20.004, 20.004], [79.996, 20.004], [79.996, 79.996], [20.004, 79.996]]),
    );
    expect(w).not.toBeNull();
    expect(reachOf(w!)).toBeGreaterThanOrEqual(0.01);
  });

  test("circular outer wall: no line proving face, no witness", () => {
    const circ: ClassSeg[] = [{ kind: "circle", c: { x: 50, y: 50 }, r: 30 }];
    const w = islandReachWitnessMm(
      circ, rectSegs(60, 40, 79.996, 60),
      polyOf([[60, 40], [79.996, 40], [79.996, 60], [60, 60]]),
    );
    expect(w).toBeNull();
  });
});
