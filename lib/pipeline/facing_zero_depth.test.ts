// V4.26 facingphantomzero: a zero-depth facing flies nothing
// (buildFacing: zLevels(stockTop, partTop) is empty at depth
// <= 0, zero-move entry + zero_depth skip), so it must price
// nothing — no cutting seconds, and (via seconds === 0, the
// orderTravelMm/firstApproachCount skip) no entry/exit travel
// and no first-approach netting. Before the fix estFacing's
// passes() floored at one level, pricing a full phantom
// raster+contour (kookabus P01 153.2 s, machined 77.8 s, real
// P01 33.4 s on the Dec 10 census) plus phantom travel where
// the exit anchored the next jump (real +85.233 mm, machined
// +25.670 mm even as first entry).
//
// Run: bun test lib/pipeline/facing_zero_depth.test.ts (pure).
import { describe, test, expect } from "bun:test";
import {
  estFacing,
  estPocket,
  makeEndmill,
  pricedTravelSeconds,
  toolplanSettings,
  type E3Entry,
  type PlanInputLayer,
} from "./toolplan.ts";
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

// Container P02 circle shape (facing_est.test.ts): depth 2
// prices 70.713519 s at EM12.70 on the base tree.
function facing(cutDepth: number, est: PlanInputLayer["est"]): PlanInputLayer {
  return { layer: "P__FACING", part: "P", operation: "facing", start_depth: 0, cut_depth: cutDepth, est };
}
const CIRCLE: PlanInputLayer["est"] = {
  area_mm2: 7500,
  perimeter_mm: 314.159,
  min_width_mm: 100,
  bbox_mm: [163.1, 32.7, 263.1, 132.7],
  loop_count: 1,
  contour_sharp: 0,
  contour_arcs: [[6.283, 50]],
};

describe("zero-depth facing prices nothing (v426facingphantomzero)", () => {
  const st = toolplanSettings(CFG);
  const tool = makeEndmill(12.7, st);

  test("depth_mm 0: estPocket dispatch and estFacing both 0", () => {
    const L = facing(0, { ...CIRCLE, depth_mm: 0 });
    expect(estPocket(L, tool, st)).toBe(0);
    expect(estFacing(L, tool, st)).toBe(0);
  });

  test("bbox-less zero-depth facing: pocket-model fallback also 0", () => {
    const L = facing(0, { ...CIRCLE, depth_mm: 0, bbox_mm: undefined });
    expect(estPocket(L, tool, st)).toBe(0);
  });

  test("depth_mm absent: cut_depth 0 is the depth, prices 0", () => {
    expect(estPocket(facing(0, { ...CIRCLE }), tool, st)).toBe(0);
  });

  test("depth_mm is the authority: 0 over positive cut_depth prices 0", () => {
    expect(estPocket(facing(2, { ...CIRCLE, depth_mm: 0 }), tool, st)).toBe(0);
  });

  test("hostile depths price 0, never NaN or a phantom level", () => {
    for (const d of [-1, NaN, Infinity, -Infinity]) {
      expect(estFacing(facing(d, { ...CIRCLE, depth_mm: d }), tool, st)).toBe(0);
      expect(estPocket(facing(d, { ...CIRCLE, depth_mm: d }), tool, st)).toBe(0);
    }
  });

  test("positive depth unchanged: depth 2 circle pin, depth_mm over cut_depth 0", () => {
    expect(estPocket(facing(2, { ...CIRCLE, depth_mm: 2 }), tool, st)).toBeCloseTo(70.713519, 6);
    expect(estPocket(facing(0, { ...CIRCLE, depth_mm: 2 }), tool, st)).toBeCloseTo(70.713519, 6);
    // A hair of real depth still flies one level (generator
    // zLevels depth > 0): priced, not zeroed.
    expect(estPocket(facing(0.001, { ...CIRCLE, depth_mm: 0.001 }), tool, st)).toBeGreaterThan(60);
  });

  test("travel: zero-depth facing between pockets adds no jump, no approach", () => {
    const pocket = (x: number): E3Entry => ({
      operation: "pocket",
      kind: "endmill",
      tool,
      seconds: 10,
      allowance_mm: 0,
      overcut_mm_per_side: 0,
      _L: {
        layer: `PK${x}`, operation: "pocket", start_depth: 0, cut_depth: 3,
        est: { entry_mm: [x, 0], exit_mm: [x, 0] },
      },
    });
    const zeroFacing: E3Entry = {
      operation: "facing",
      kind: "endmill",
      tool,
      seconds: estPocket(facing(0, { ...CIRCLE, depth_mm: 0 }), tool, st),
      allowance_mm: 0,
      overcut_mm_per_side: 0,
      _L: facing(0, { ...CIRCLE, depth_mm: 0, start_mm: [50, 50], outward_mm: [0, 1] }),
    };
    const withFacing = pricedTravelSeconds([pocket(0), zeroFacing, pocket(30)]);
    const without = pricedTravelSeconds([pocket(0), pocket(30)]);
    expect(withFacing.travelMm).toBe(without.travelMm);
    expect(withFacing.travelMm).toBe(30);
    expect(withFacing.firstApproachCount).toBe(without.firstApproachCount);
    expect(withFacing.travelPricedS).toBe(without.travelPricedS);
    // First position too: the phantom exit must not anchor the
    // first real jump (real/machined census shape).
    const first = pricedTravelSeconds([zeroFacing, pocket(30)]);
    expect(first.travelMm).toBe(0);
    expect(first.firstApproachCount).toBe(1);
  });
});
