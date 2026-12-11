// Estimator side of the tiny-span decision record
// (v426tabbedtinyspan; generator pins and the refutation
// proof in lib/execution/tabbed_tinyspan.test.ts).
//
// Integer counts: placed > 0 implies spacing >= 1.5 *
// length (fit cap), span width is exactly length, so the
// estProfile guard length > 0.01 is exactly the span-
// filter boundary — no empty-span diagonal exists to
// price. tabsForLayer also rounds length to 2 dp, so a
// configured 0.011 reaches the plan as 0.01 (the placed-0
// length form, v426tabbedplaced0).
//
// Hostile fractional config count 0.5 at length 0.02: the
// generator's one span clamps to width 0.01 at the loop
// end and filters empty, flying the tabHeight diagonal
// (extra < thickness/feed). estProfile places 0.5 and
// prices 2 verticals (2n + single-contour start drop),
// 2*thickness/plunge — above the diagonal bound at any
// feed/plunge with plunge < 2*feed. No term owed; the
// over-price is the safe direction.
//
// Run: bun test lib/pipeline/tabbed_tinyspan_est.test.ts
import { describe, test, expect } from "bun:test";
import { estProfile, makeEndmill, toolplanSettings, tabsForLayer, type PlanInputLayer } from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  feed_mm_s: null, finish_allowance_mm: 0.5, finish_corners: true,
  max_corner_radius_mm: null, max_plans: 3, plunge_mm_s: null,
  spindle_rpm: 20000, standard_endmills_in: [0.25], standard_endmills_mm: [1],
  stepdown_mm: 3, stepover_pct: 40, tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 1 },
  max_endmill_ratio: 1 / 6, max_endmill_floor_mm: 6.35,
};
function settings(tabs: ToolplanConfig["tabs"]) {
  const st = toolplanSettings({ ...CFG, tabs });
  st._part_z_top = {};
  return st;
}
// EM1: feed 8, plunge 2.67 (makeEndmill).
const tool = makeEndmill(1, settings(CFG.tabs));
const L: PlanInputLayer = {
  layer: "THROUGH_CUT", operation: "profile", part: "P01",
  start_depth: 0, cut_depth: 10,
  est: { perimeter_mm: 32, depth_mm: 10, loop_count: 1 },
};

describe("estProfile tiny-span decision pins", () => {
  test("configured length 0.011 rounds to 0.01 in tabsForLayer (placed-0 length form)", () => {
    const st = settings({ count: 4, enabled: true, length_mm: 0.011, thickness_mm: 1 });
    expect(tabsForLayer(L, st)).toEqual({ count: 2, length_mm: 0.01, thickness_mm: 1 });
  });

  test("fractional count 0.5 length 0.02 prices 2 verticals over the length-0.01 guard-off form", () => {
    const frac = settings({ count: 0.5, enabled: true, length_mm: 0.02, thickness_mm: 1 });
    const guardOff = settings({ count: 0.5, enabled: true, length_mm: 0.01, thickness_mm: 1 });
    expect(tabsForLayer(L, frac)).toEqual({ count: 0.5, length_mm: 0.02, thickness_mm: 1 });
    const delta = estProfile(L, tool, frac) - estProfile(L, tool, guardOff);
    expect(delta).toBeCloseTo(2 / 2.67 - 1 / 8, 9); // guard-off diagonal bound (placed0, stacked)
    // Diagonal bound thickness/feed = 1/8 = 0.125 s: priced
    // verticals cover it with margin.
    expect(delta).toBeGreaterThan(1 / 8);
  });

  test("integer tiny length 0.02 count 4: verticals priced, no diagonal term needed", () => {
    const tiny = settings({ count: 4, enabled: true, length_mm: 0.02, thickness_mm: 1 });
    const guardOff = settings({ count: 4, enabled: true, length_mm: 0.01, thickness_mm: 1 });
    // tabsForLayer caps count at 2 (perim 32 < 80); placed 2,
    // spacing > length + 2*toolR, so 2n+1 = 5 verticals.
    const delta = estProfile(L, tool, tiny) - estProfile(L, tool, guardOff);
    expect(delta).toBeCloseTo(5 / 2.67 - 1 / 8, 9); // guard-off diagonal bound (placed0, stacked)
  });
});
