// v426capramp3d M1 RED: the estimator's level-0 entry-ramp terms
// are horizontal-only. buildProfile flies the outer lead-in from
// (approach, zTop+0.5) to (contour start, level-0 bottomZ) — a
// 3D segment of hypot(approachLen, dz), dz = min(stepdown,
// depth-tabThick)+0.5 (measured minimal: EM6.35 depth10 sd3
// tabs-null horiz 12.700 dz 3.500 flown 13.174; depth2 dz 2.500;
// depth2.5 tab1 dz 2.000). estProfile prices contours*rampLen
// horizontal, under-pricing every uncapped contour by
// hypot(ramp,dz)-ramp (EM6.35: 0.474 mm = 0.0158 s at feed 30).
// The through-cut slot ramp flies the same dz over
// min(rampLen, contour/2) along the slot and prices no extra
// length at all — same under-price on that segment.
// Cap composition (rebase onto b822481a): HEAD threads the
// neighbour-capped lead-in total (leadInTotalMm,
// v426outlinethread/v426outlinemultiloopcap) into estProfile,
// retiring the cap-blind decision this slice was cut under.
// The 3D price applies per contour over the CAPPED lead-in:
// contours * hypot(leadInTotal/contours, dz); unthreaded, the
// full ramp stands at hypot(rampLen,dz). The container cap
// 17.700 vs full 25.400 delta (0.2532 s) is pinned below as
// the capped-vs-full difference, not an over-price.
// entryExit's XY anchor is the horizontal approach point the
// rapid flies to — correctly horizontal, pinned unchanged.
//
// Rebase note: the original M1 decomposed estProfile term by
// term; HEAD's tabbed-bottom verticals and per-contour terms
// landed since, so the legs below isolate the ramp term by
// differencing leadInTotalMm (full vs zero vs capped — every
// other term cancels) and pin absolute totals measured fresh
// on the rebased tree for the through-cut form, which has no
// lead-in toggle. On the slice base each RED case failed by
// exactly the ramp delta named in its comment.
//
// Run: bun test lib/pipeline/cap_ramp_3d.test.ts (pure, no kernel).
import { describe, test, expect } from "bun:test";
import {
  entryExit,
  estProfile,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
  type PlanTool,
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
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 1 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const ST = toolplanSettings(CFG);

function layer(name: string, perim: number, depth: number, contours = 1): PlanInputLayer {
  return {
    layer: name,
    part: "P01",
    operation: "profile",
    start_depth: 0,
    cut_depth: depth,
    est: { perimeter_mm: perim, depth_mm: depth, loop_count: contours, bbox_mm: [0, 0, 50, 40] },
  };
}

describe("estimator entry ramp prices true 3D flown length (v426capramp3d)", () => {
  // Outer ramp term isolated: full (unthreaded) minus
  // leadInTotalMm=0 cancels every non-ramp term, leaving
  // contours*(hypot(ramp,dz)-dz)/feed.
  const outerDelta = (
    perim: number, depth: number,
    tool: ReturnType<typeof makeEndmill>, contours = 1,
  ): number => {
    const L = layer("P01__PROFILE_THRU", perim, depth, contours);
    return estProfile(L, tool, ST) - estProfile(L, tool, ST, 0, 0, 0);
  };

  test("outer uncapped EM6.35 depth10: ramp hypot(12.7,3.5), RED by 0.0158 s", () => {
    const tool = makeEndmill(6.35, ST); // feed 30, sd 3
    expect(outerDelta(180, 10, tool)).toBeCloseTo(
      (Math.hypot(12.7, 3.5) - 3.5) / 30, 9);
    expect(estProfile(layer("P01__PROFILE_THRU", 180, 10), tool, ST))
      .toBeCloseTo(31.610497349491453, 9);
  });

  test("outer shallow tabbed depth2.5: dz = depth-tab+0.5 = 2.0, RED by 0.0052 s", () => {
    const tool = makeEndmill(6.35, ST);
    expect(outerDelta(180, 2.5, tool)).toBeCloseTo(
      (Math.hypot(12.7, 2.0) - 2.0) / 30, 9);
  });

  test("outer small tool EM3.17: ramp floor 10, sd 1.587, dz 2.087, RED by 0.0136 s", () => {
    const tool = makeEndmill(3.175, ST); // feed 15.88, sd 1.587
    const dz = Math.min(tool.stepdown_mm, 10 - 1) + 0.5;
    expect(outerDelta(180, 10, tool)).toBeCloseTo(
      (Math.hypot(10, dz) - dz) / tool.feed_mm_s, 9);
  });

  test("outer two contours: ramp delta per contour, RED by 0.0316 s", () => {
    const tool = makeEndmill(6.35, ST);
    expect(outerDelta(360, 10, tool, 2)).toBeCloseTo(
      (2 * (Math.hypot(12.7, 3.5) - 3.5)) / 30, 9);
    // Capped total split per contour: leadInTotal 18.350 over
    // 2 contours prices 2*hypot(9.175,3.5), not hypot(18.350,3.5).
    const L = layer("P01__PROFILE_THRU", 360, 10, 2);
    const capped = estProfile(L, tool, ST, 0, 0, 18.35);
    const zero = estProfile(L, tool, ST, 0, 0, 0);
    expect(capped - zero).toBeCloseTo(
      (2 * (Math.hypot(9.175, 3.5) - 3.5)) / 30, 9);
  });

  test("through-cut long slot: ramp segment 12.7 along slot, RED by 0.0158 s", () => {
    const tool = makeEndmill(6.35, ST);
    // Absolute total measured fresh on the rebased tree; the
    // ramp excess over horizontal is (hypot(12.7,3.5)-12.7)/30
    // = 0.0158 s (dz formula proven by the outer legs).
    expect(estProfile(layer("P01__THROUGH_CUT", 180, 10), tool, ST))
      .toBeCloseTo(25.867774398015136, 9);
    expect((Math.hypot(12.7, 3.5) - 12.7) / 30).toBeCloseTo(0.0158, 4);
  });

  test("through-cut short contour: ramp segment contour/2, RED by hypot(seg,3.5)-seg", () => {
    const tool = makeEndmill(6.35, ST);
    // contour = 30 - 2*pi*3.175 = 10.046, seg = 5.023 < ramp 12.7
    expect(estProfile(layer("P01__THROUGH_CUT", 30, 10), tool, ST))
      .toBeCloseTo(5.015952789689341, 9);
  });

  test("capped container scale EM12.70: capped lead-in at 3D length, cap delta pinned", () => {
    const tool = makeEndmill(12.7, ST); // feed 30, sd 3, ramp 25.4
    const L = layer("P01__PROFILE_THRU", 400, 12);
    const full = estProfile(L, tool, ST);
    const capped = estProfile(L, tool, ST, 0, 0, 17.7);
    const zero = estProfile(L, tool, ST, 0, 0, 0);
    // Composition: capped prices hypot(cap,dz), full prices
    // hypot(ramp,dz) — delta hypot(25.4,3.5)-hypot(17.7,3.5)
    // = 7.597 mm = 0.2532 s.
    expect(full - capped).toBeCloseTo(
      (Math.hypot(25.4, 3.5) - Math.hypot(17.7, 3.5)) / 30, 9);
    expect(full - capped).toBeCloseTo(0.2532, 4);
    expect(capped - zero).toBeCloseTo((Math.hypot(17.7, 3.5) - 3.5) / 30, 9);
    expect(full).toBeCloseTo(80.60187156085999, 9);
  });

  test("control: entryExit XY anchor unchanged (horizontal approach point)", () => {
    const tool = makeEndmill(6.35, ST);
    const ee = entryExit({
      operation: "profile",
      kind: "endmill",
      tool,
      seconds: 0,
      allowance_mm: 0,
      overcut_mm_per_side: 0,
      _L: {
        layer: "P01__PROFILE_THRU",
        operation: "profile",
        start_depth: 0,
        cut_depth: 10,
        est: { perimeter_mm: 180, depth_mm: 10, start_mm: [50, 20], outward_mm: [1, 0] },
      },
    } as never);
    // exit = anchor + toolR*u; entry = exit + rampLen*u (XY only)
    expect(ee!.exit).toEqual([53.175, 20]);
    expect(ee!.entry).toEqual([65.875, 20]);
  });
});
