// v426elsesliverring (em953rectinterval §4.1): else-branch
// sliver ring. Unfilled rect 60x40 EM9.53 est 22.123 vs flown
// 23.594 (0.9377): the generator flies a fifth ring at
// d = 20.013, past min(bbox)/2 = 20, where the else branch's
// ceil-eps ring count stops — offsetLoop forms for d in
// (min/2, min/2 + 0.025] (window-edge 20.025 flown 23.590,
// exact-half 20.000 flown 22.086, past-window 20.026 flown
// 22.076; probe.ts). The slot branch shares the form
// (100x40 slotR 0.714: 35.456 vs 39.594; 80x20 with d2 =
// 10.013: 16.437 vs 20.397).
//
// Census guard (probe2/probe3): the sliver is a RECTANGLE
// phenomenon. Chamfered 60x40 (est 20.355 vs flown 20.186),
// rounded rect r5 (23.365 vs 23.562), stadium, 64-gon and
// T/plus orthogonal forms fly no bbox sliver — adding one
// would over-price by ~1.5 s. L/U orthogonal forms DO fly
// an arm sliver at minWidth/2, but T/plus with the same
// shrink/perim/bbox records do not, so no record-only guard
// separates them: only a rect-fill proof (area fills bbox,
// perim = bbox perim, shrink = 8, single contour) may add
// the window rings. Non-rect forms stay byte-identical.
//
// Flown anchors (toolpathsEnvelope, depth 3, feed 30,
// plunge 10, gap 5, allowance 0): rect 60x40 EM9.53 23.594;
// square 40 15.598 (both axes inverted); 80x40 31.594;
// 50x40 19.594; depth 6 (2 levels) 42.583; slot 100x40
// 39.594; slot 80x20 d2=10.013 20.397 (exact-half control
// 16.274, standing slot systematic +0.164).
//
// Run: bun test lib/pipeline/else_sliver_ring.test.ts (pure).
import { describe, test, expect } from "bun:test";
import {
  estPocket,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  adaptive_clearing: false, // v428fullpasspinsweep: conventional-model pins; adaptive default-ON reprices morph pockets x1.1/chip-factor (fullpass_pin_sweep.test.ts)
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
const em = (dia: number, stepover?: number) => ({
  ...makeEndmill(dia, st),
  feed_mm_s: 30,
  plunge_mm_s: 10,
  stepdown_mm: 3,
  ...(stepover !== undefined ? { stepover_mm: stepover } : {}),
});

function layer(est: PlanInputLayer["est"], depth = 3): PlanInputLayer {
  return { layer: "X", part: "P", operation: "pocket", start_depth: 0, cut_depth: depth, est };
}

const rect = (W: number, H: number): PlanInputLayer["est"] => ({
  area_mm2: W * H, perimeter_mm: 2 * (W + H), min_width_mm: Math.min(W, H),
  depth_mm: 3, bbox_mm: [0, 0, W, H], shrink: 8, loop_count: 1, notches: [],
});

describe("else/slot sliver ring past min/2 (v426elsesliverring)", () => {
  test("headline else rect 60x40 EM9.53: est near flown 23.594, not 22.123", () => {
    const got = estPocket(layer(rect(60, 40)), em(9.53), st);
    expect(Math.abs(got - 23.594)).toBeLessThan(0.1);
  });

  test("square 40x40 (both axes inverted): est near flown 15.598", () => {
    const got = estPocket(layer(rect(40, 40)), em(9.53), st);
    expect(Math.abs(got - 15.598)).toBeLessThan(0.1);
  });

  test("else rect 80x40 / 50x40: est near flown 31.594 / 19.594", () => {
    expect(Math.abs(estPocket(layer(rect(80, 40)), em(9.53), st) - 31.594)).toBeLessThan(0.1);
    expect(Math.abs(estPocket(layer(rect(50, 40)), em(9.53), st) - 19.594)).toBeLessThan(0.1);
  });

  test("depth 6, two levels (span + feed per level): est near flown 42.583", () => {
    // 0.354 under flown: the level-boundary span prices
    // gapSum*pitch at fac 1 (no corner_angles_deg on this
    // record) vs the flown diagonal corner-to-corner return
    // — a standing span systematic, not the sliver term
    // (base was 39.239, ratio 0.9215).
    const got = estPocket(layer({ ...rect(60, 40), depth_mm: 6 }, 6), em(9.53), st);
    expect(Math.abs(got - 42.583)).toBeLessThan(0.4);
  });

  test("window-edge ring (d4 = 20.025) forms: est near flown 23.590", () => {
    const got = estPocket(layer(rect(60, 40)), em(9.53, (20.025 - 4.765) / 4), st);
    expect(Math.abs(got - 23.590)).toBeLessThan(0.1);
  });

  test("slot branch rect 100x40 EM9.53: est near flown 39.594, not 35.456", () => {
    const got = estPocket(layer(rect(100, 40)), em(9.53), st);
    expect(Math.abs(got - 39.594)).toBeLessThan(0.1);
  });

  test("slot rect 80x20 d2 = 10.013: est near flown 20.397 (slot systematic)", () => {
    const got = estPocket(layer(rect(80, 20)), em(9.53, (10.013 - 4.765) / 2), st);
    expect(Math.abs(got - 20.397)).toBeLessThan(0.25);
  });

  test("cross-shift controls exact: EM6.35 33.705, EM12.70 17.029, EM7.94 27.942", () => {
    expect(estPocket(layer(rect(60, 40)), em(6.35), st)).toBeCloseTo(33.705, 2);
    expect(estPocket(layer(rect(60, 40)), em(12.7), st)).toBeCloseTo(17.029, 2);
    expect(estPocket(layer(rect(60, 40)), em(7.94), st)).toBeCloseTo(27.942, 2);
  });

  test("exact-half (d4 = 20) and past-window (d4 = 20.03) do not form", () => {
    expect(estPocket(layer(rect(60, 40)), em(9.53, (20 - 4.765) / 4), st)).toBeCloseTo(22.128, 2);
    expect(estPocket(layer(rect(60, 40)), em(9.53, (20.03 - 4.765) / 4), st)).toBeCloseTo(22.117, 2);
    expect(estPocket(layer(rect(80, 20)), em(9.53, (10 - 4.765) / 2), st)).toBeCloseTo(16.438, 2);
  });

  test("non-rect records unmoved: chamfer, rounded rect, L else-record", () => {
    const chamfer = estPocket(layer({
      area_mm2: 2200, perimeter_mm: 176.569, min_width_mm: 40, depth_mm: 3,
      bbox_mm: [0, 0, 60, 40], shrink: 6.627, loop_count: 1, notches: [],
    }), em(9.53), st);
    expect(chamfer).toBeCloseTo(20.355, 2);
    const rounded = estPocket(layer({
      area_mm2: 2378.54, perimeter_mm: 191.416, min_width_mm: 40, depth_mm: 3,
      bbox_mm: [0, 0, 60, 40], shrink: 2 * Math.PI, loop_count: 1, notches: [],
    }), em(9.53), st);
    expect(rounded).toBeCloseTo(23.365, 2);
    const ell = estPocket(layer({
      area_mm2: 1600, perimeter_mm: 200, min_width_mm: 40, depth_mm: 3,
      bbox_mm: [0, 0, 60, 40], shrink: 8, loop_count: 1, notches: [],
    }), em(9.53), st);
    expect(ell).toBeCloseTo(20.628, 2);
  });

  test("hostile: huge tool 0, NaN bbox finite unmoved, first-ring sliver unmoved", () => {
    expect(estPocket(layer(rect(60, 40)), em(50), st)).toBe(0);
    const nan = estPocket(layer({ ...rect(60, 40), bbox_mm: [NaN, 0, 60, 40] }), em(9.53), st);
    expect(nan).toBeCloseTo(27.242, 2);
    // wallOff itself in the window (min/2 = 4.75 < 4.765):
    // the max(1, ...) floor already prices the one flown ring.
    expect(estPocket(layer(rect(60, 9.5)), em(9.53), st)).toBeCloseTo(7.587, 2);
  });

  test("allowance pushes d4 past window: unmoved 22.106", () => {
    const got = estPocket(layer(rect(60, 40)), em(9.53), st, null, 0.013, 0);
    expect(got).toBeCloseTo(22.106, 2);
  });
});
