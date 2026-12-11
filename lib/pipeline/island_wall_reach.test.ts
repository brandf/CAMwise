// Island thickness/reach field (hairlinisland §4.1-4.3,
// wallgapsubr §4.1, v426islandthicknessfield).
//
// The hairline bound (v426hairlinisland) prices every island
// with wall_gap_mm <= 0.01 or a bbox side gap <= 0.01 as
// flown, because a hairline island (gap + thickness < 0.01)
// escapes the finish ring — but thickness was not recorded,
// so the thick touching island over-prices (23.269 vs flown
// 0), an absent-wall_gap hairline at a reentrant wall still
// zeroes (notch L strip, flies 36, est 0), and the planner
// refuses the hairline finish that flies (wall_gap guard +
// min_width fold: a folded 0.004 min_width leaves no plan at
// all). The classifier now emits islands[].wall_reach_mm —
// the farthest island-region point's distance to the pocket
// wall, sampled lower bound floored to 3 dp, threshold-exact
// at 0.01 (generator measured: reach < 0.01 flies, reach
// >= 0.01 clips). Reach < 0.01 is a proven hairline: the
// estimator prices it and the planner admits its finish.
// Reach >= 0.01 is proven thick: the guarded clip proof
// stands at gap <= 0.01 and the planner refusal stands.
// Absent/bogus reach prices/refuses exactly as today.
//
// Measured §0 on base 19d97c2 (battery
// battery_v426islandthicknessfield_2026-12-10.log, probe
// ~/workspace/tmp-scratch/v426islandthicknessfield/probe.ts,
// EM6.35 feed 30 plunge 10, depth 8): sliver reach 0.005 /
// 0.0095 flies 26, reach 0.01 / 0.0105 / 0.011 clips 0;
// thick gap 0.004 flies 0, est 23.269; square filling the
// pocket at gap 0.004 (boundary reach 0.004, interior deep)
// flies 0 tool_too_large, est 33.927 — reach is over the
// island REGION, not its boundary; C strip following the
// wall flies 38. Planner: sliver min_width folded 0.004 ->
// no plan; stale min_width 60 -> single pass only (finish
// refused). Thick touching + deeper east sibling still
// clips 0 (step ring cannot rescue a thick island), so the
// reach proof stays sibling-guarded like the pre-hairline
// zero.
//
// Run: bun test lib/pipeline/island_wall_reach.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFinish,
  makeEndmill,
  planTools,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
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

const thickTouching = (reach?: number) => rect(isl({
  perim_mm: 80, bbox_mm: [60, 40, 80, 60],
  start_mm: [80, 50], outward_mm: [1, 0], wall_gap_mm: 0,
  ...(reach !== undefined ? { wall_reach_mm: reach } : {}),
}));

const sliver = (reach?: number, wallGap: number | undefined = 0.004) =>
  rect(isl({
    perim_mm: 40.002, bbox_mm: [79.995, 40, 79.996, 60],
    start_mm: [79.996, 50], outward_mm: [1, 0],
    ...(wallGap !== undefined ? { wall_gap_mm: wallGap } : {}),
    ...(reach !== undefined ? { wall_reach_mm: reach } : {}),
  }));

describe("estFinish: wall_reach_mm separates hairline from thick", () => {
  test("thick touching island, reach 20: zero restored", () => {
    // Generator flies 0 clipped; base (no reach read) 23.269.
    expect(estFinish(thickTouching(20), tool, st, [])).toBe(0);
  });

  test("thick island gap 0.004, reach 20.004: zero restored", () => {
    const L = rect(isl({
      perim_mm: 80.008, bbox_mm: [59.996, 40, 79.996, 60],
      start_mm: [79.996, 50], outward_mm: [1, 0],
      wall_gap_mm: 0.004, wall_reach_mm: 20.004,
    }));
    expect(estFinish(L, tool, st, [])).toBe(0);
  });

  test("thick notch island wall_gap 0, bbox gaps wide: zero", () => {
    // Wall_gap arm: no bbox side proves, reach proves thick.
    const L = pocket({
      perimeter_mm: 280, depth_mm: 8, loop_count: 1,
      bbox_mm: [0, 0, 70, 70], island_count: 1,
      islands: [isl({
        perim_mm: 132, bbox_mm: [14, 18, 54, 44],
        start_mm: [54, 31], outward_mm: [1, 0],
        wall_gap_mm: 0, wall_reach_mm: 26,
      })],
    });
    expect(estFinish(L, tool, st, [])).toBe(0);
  });

  test("reach boundary: 0.01 thick zeroes, 0.009 hairline prices", () => {
    // Generator: reach 0.01 clips, reach 0.0095 flies (§0).
    const at = rect(isl({
      perim_mm: 40.012, bbox_mm: [79.99, 40, 79.996, 60],
      start_mm: [79.996, 50], outward_mm: [1, 0],
      wall_gap_mm: 0.004, wall_reach_mm: 0.01,
    }));
    expect(estFinish(at, tool, st, [])).toBe(0);
    expect(estFinish(sliver(0.009), tool, st, [])).toBeCloseTo(20.609, 3);
  });

  test("hairline reach 0.005: priced, not zero (control)", () => {
    expect(estFinish(sliver(0.005), tool, st, [])).toBeCloseTo(20.609, 3);
  });

  test("absent wall_gap, bbox gap 5, hairline reach: priced", () => {
    // hairlinisland §4.1: notch L strip flies 36; base est 0
    // on the bbox arm. Reach < 0.01 blocks every proof.
    const L = pocket({
      perimeter_mm: 280, depth_mm: 8, loop_count: 1,
      bbox_mm: [0, 0, 70, 70], island_count: 1,
      islands: [isl({
        perim_mm: 102, bbox_mm: [14, 43.995, 43.996, 65],
        start_mm: [43.996, 54], outward_mm: [1, 0],
        wall_reach_mm: 0.005,
      })],
    });
    expect(estFinish(L, tool, st, [])).toBeCloseTo(27.4, 3);
  });

  test("absent reach: hairline bound stands (control)", () => {
    expect(estFinish(thickTouching(), tool, st, [])).toBeCloseTo(23.269, 3);
    expect(estFinish(sliver(), tool, st, [])).toBeCloseTo(20.609, 3);
  });

  test("sibling step rescue interplay: thick reach stays guarded", () => {
    // Deeper east sibling: generator still clips the thick
    // touching island (§0), but the proof is guarded like
    // the pre-hairline zero — sibling/unknown prices.
    const deeper = pocket({
      perimeter_mm: 200, depth_mm: 12, loop_count: 1,
      bbox_mm: [80, 20, 120, 80], min_width_mm: 40, area_mm2: 2400,
    });
    deeper.layer = "POCKET_D12.00";
    deeper.cut_depth = 12;
    deeper.floor_z = -2;
    expect(estFinish(thickTouching(20), tool, st, [deeper]))
      .toBeCloseTo(23.269, 3);
    expect(estFinish(thickTouching(20), tool, st)).toBeCloseTo(23.269, 3);
  });

  test("bogus reach is no signal: prices as today", () => {
    // NaN / negative / huge (past gap + island bbox diagonal:
    // geometrically impossible) never invent a zero; a
    // hairline claim under the recorded gap (reach < gap) is
    // inconsistent and never blocks a proof.
    for (const r of [Number.NaN, -1, 999]) {
      expect(estFinish(thickTouching(r), tool, st, []))
        .toBeCloseTo(23.269, 3);
    }
    const inconsistent = rect(isl({
      perim_mm: 80, bbox_mm: [55, 40, 75, 60],
      start_mm: [75, 50], outward_mm: [1, 0],
      wall_gap_mm: 5, wall_reach_mm: 0.005,
    }));
    expect(estFinish(inconsistent, tool, st, [])).toBe(0);
  });
});

describe("planner: wall_reach_mm admits the hairline finish", () => {
  const finishEntries = (L: PlanInputLayer) => {
    const { plans, error } = planTools([L], st, 70, { P01: 10 });
    expect(error).toBeNull();
    return plans.flatMap((p) =>
      p.layers
        .filter((l) => l.kind === "finish")
        .map((l) => l.tool_id),
    );
  };

  test("hairline sliver reach 0.005: EM6.35 finish admitted", () => {
    // Base: wall_gap 0.004 refuses every finish (single pass).
    expect(finishEntries(sliver(0.005))).toContain("EM6.35");
  });

  test("thick touching reach 20: no finish (control)", () => {
    expect(finishEntries(thickTouching(20))).toEqual([]);
  });

  test("absent reach: refusal stands (control)", () => {
    expect(finishEntries(sliver())).toEqual([]);
  });

  test("bogus hairline claim (reach < gap): refusal stands", () => {
    const L = rect(isl({
      perim_mm: 120, bbox_mm: [14, 18, 54, 38],
      start_mm: [54, 28], outward_mm: [1, 0],
      wall_gap_mm: 6, wall_reach_mm: 0.005,
    }), { bbox_mm: [0, 0, 70, 70], perimeter_mm: 280, min_width_mm: 14 });
    expect(finishEntries(L)).not.toContain("EM6.35");
  });
});
