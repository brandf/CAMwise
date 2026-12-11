// v426filledvanishentry (filledisland §4.3): a filled loop
// whose runs all clip to nothing still flies its island
// contours, but the FIRST contour per level flies flat-only
// (buildPocket cur-null path: no plunge, no ramp, no
// horizontal — only the flat contour and the level's final
// retract). Later contours re-enter from clearance as usual.
// The estimator's band model always has >= 1 run, so it
// prices phantom runs plus the full first entry.
//
// Synth (generator-measured, probe in battery log): 48x48
// comb, four 12-wide 24-deep slots (ledges below), EM12.70
// (toolR 6.35, feed 30, plunge 10, stepdown 3, gap 5),
// depth 6 (2 levels). Ledge rects expanded by toolR-0.01
// cover the bbox, so every ring point fails ringRuns'
// ledge keep (dist >= toolR-0.01) and no run survives.
// Flown (buildPocket moves): combo 4.715 s, no-island 0,
// two-island 14.295 s. Base est: 61.939 / 50.833 / 71.128.
//
// Run: bun test lib/pipeline/filled_vanish_entry.test.ts (pure).
import { describe, test, expect } from "bun:test";
import {
  estPocket,
  makeEndmill,
  toolplanSettings,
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

const st = toolplanSettings(CFG);
st._part_z_top = {};
const tool = makeEndmill(12.7, st);

const NOTCHES = [
  [6, 0, 18, 24], [30, 0, 42, 24], [30, 24, 42, 48], [6, 24, 18, 48],
].map((b) => ({
  width_mm: 12, mouth_mm: 12, orig_mm: 60,
  bbox_mm: b as [number, number, number, number],
}));

const COMB: PlanInputLayer["est"] = {
  area_mm2: 1152, perimeter_mm: 384, min_width_mm: 6, depth_mm: 6,
  bbox_mm: [0, 0, 48, 48], shrink: 8, loop_count: 1, notches: NOTCHES,
  island_count: 1,
  islands: [{
    perim_mm: 8 * Math.PI, bbox_mm: [20, 20, 28, 28],
    start_mm: [28, 24], outward_mm: [1, 0], wall_gap_mm: 2,
  }],
};

function layer(est: PlanInputLayer["est"]): PlanInputLayer {
  return { layer: "P", part: "P", operation: "pocket", start_depth: 0, cut_depth: 6, est };
}

describe("filled runs vanish: first island contour flat-only (v426filledvanishentry)", () => {
  test("combo: flat contour per level + final retract, no entry", () => {
    const len = 8 * Math.PI + 2 * Math.PI * 6.35;
    // 2 levels flat; retracts (5+3)/50 + (5+6)/50.
    expect(estPocket(layer(COMB), tool, st)).toBeCloseTo(2 * len / 30 + 19 / 50, 6);
  });

  test("no island: nothing flies, price 0", () => {
    const est = { ...COMB, island_count: undefined, islands: undefined };
    expect(estPocket(layer(est), tool, st)).toBe(0);
  });

  test("two islands: first flat, second re-entered full", () => {
    const est: PlanInputLayer["est"] = {
      ...COMB,
      island_count: 2,
      islands: [
        { perim_mm: 6 * Math.PI, bbox_mm: [21, 15, 27, 21], start_mm: [27, 18], outward_mm: [1, 0] },
        { perim_mm: 6 * Math.PI, bbox_mm: [21, 27, 27, 33], start_mm: [27, 30], outward_mm: [1, 0] },
      ],
    };
    const len = 6 * Math.PI + 2 * Math.PI * 6.35;
    // Per level cut: flat + (ramp + flat); retracts 2/level
    // ((8+8)+(11+11))/50; horizontals 2x12/50 (contour starts
    // [33.35,18] -> [33.35,30]); plunges (5+0)/10 + (5+3)/10.
    const expected =
      2 * (2 * len + Math.hypot(len, 3)) / 30 + 38 / 50 + 24 / 50 + 1.3;
    expect(estPocket(layer(est), tool, st)).toBeCloseTo(expected, 6);
  });

  test("allowance widens the flat contour, still no entry", () => {
    const len = 8 * Math.PI + 2 * Math.PI * 6.85;
    expect(estPocket(layer(COMB), tool, st, null, 0.5))
      .toBeCloseTo(2 * len / 30 + 19 / 50, 6);
  });

  test("invalid island records: runs drop, contour never invented", () => {
    const est = { ...COMB, islands: undefined };
    expect(estPocket(layer(est), tool, st)).toBe(0);
  });

  test("control: coverage gap prices as today (band model)", () => {
    // One ledge narrowed: expanded union leaves an uncovered
    // strip, vanishing unprovable — today's price stands.
    const notches = NOTCHES.map((n, i) =>
      i === 3 ? { ...n, bbox_mm: [6, 24, 17, 48] as [number, number, number, number] } : n);
    expect(estPocket(layer({ ...COMB, notches }), tool, st)).toBeGreaterThan(5) /* stacked interval model, measured 10.355-15.488 */;
  });

  test("control: bogus / excess / child records price as today", () => {
    const nanNotches = NOTCHES.map((n, i) =>
      i === 0 ? { ...n, bbox_mm: [NaN, 0, 18, 24] as [number, number, number, number] } : n);
    expect(estPocket(layer({ ...COMB, notches: nanNotches }), tool, st)).toBeGreaterThan(5) /* stacked interval model, measured 10.355-15.488 */;
    const invNotches = NOTCHES.map((n, i) =>
      i === 0 ? { ...n, bbox_mm: [18, 24, 6, 0] as [number, number, number, number] } : n);
    expect(estPocket(layer({ ...COMB, notches: invNotches }), tool, st)).toBeGreaterThan(5) /* stacked interval model, measured 10.355-15.488 */;
    // > 8 ledges: generator fillNarrowSlots caps at 8 passes,
    // coverage by unfilled ledges proves nothing.
    const nine = [...NOTCHES, ...NOTCHES, NOTCHES[0]!];
    expect(estPocket(layer({ ...COMB, notches: nine }), tool, st)).toBeGreaterThan(10);
    // Child outer: a second ring set can leave cur non-null.
    const child = {
      ...COMB,
      child_outers: [{ bbox_mm: [20, 20, 28, 28] as [number, number, number, number], perimeter_mm: 25, shrink: 8, start_mm: [28, 24] as [number, number] }],
    };
    expect(estPocket(layer(child), tool, st)).toBeGreaterThan(5) /* stacked interval model, measured 10.355-15.488 */;
    // Zero depth: degenerate, today's price stands.
    expect(estPocket(layer({ ...COMB, depth_mm: 0 }), tool, st)).toBeGreaterThan(0);
  });
});
