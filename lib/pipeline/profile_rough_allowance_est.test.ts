// estProfile allowance mirror (roughfinish §4.2, v426outerrough).
//
// The generator's profile rough contour sits toolR + allowance
// from the wall — outward on an outer profile, inward on a
// through-cut (buildProfile). estProfile priced toolR alone on
// both branches, so a profile rough carrying an allowance was
// priced on a contour the generator does not fly. The estimator
// now takes the allowance and prices the flown contour:
// outer perim + 2*pi*(toolR + allowance), through-cut
// perim - 2*pi*(toolR + allowance - overcut - nudge) per loop.
//
// The planner never emits a profile allowance (entry()
// hardcodes allowance_mm 0; finishVariant and the bull-nose
// pair split pockets only), so no planner caller passes it
// today and allowance 0 prices exactly as before — the
// five-job pins are unmoved. The term exists so the estimator
// mirrors the generator for stored/hand-written plans and a
// future profile finish variant.
//
// Pin: 40x30 outer rect (perim 140) / through-cut slot, EM6.35
// feed 30, stepdown 3, depth 8, tabs off -> 3 levels + bottom
// traversal = 4 contour traversals. Allowance 0.5 moves the
// contour perimeter by 2*pi*0.5 = pi per traversal, so the
// estimate moves by 4*pi/30 = 0.4189 s — up on the outer
// profile (longer contour), down on the through-cut (shorter).
// v426stack15: later levels fly helical hypot(perContour,drop)
// (v426helical3d), so the measured deltas are 0.418853 outer /
// -0.418831 through — the XY delta less the helical-delta
// change on the moved contour.
//
// Run: bun test lib/pipeline/profile_rough_allowance_est.test.ts
import { describe, test, expect } from "bun:test";
import {
  estProfile, makeEndmill, TOOLPLAN_DEFAULTS,
  type PlanInputLayer, type ToolplanSettings,
} from "./toolplan.ts";

const st: ToolplanSettings = {
  ...TOOLPLAN_DEFAULTS,
  tabs: { ...TOOLPLAN_DEFAULTS.tabs, enabled: false },
};
const tool = makeEndmill(6.35, st);

function layer(name: string): PlanInputLayer {
  return {
    layer: name, operation: "profile", part: "P01",
    start_depth: 0, cut_depth: 8,
    est: { depth_mm: 8, perimeter_mm: 140, loop_count: 1 },
  };
}

describe("estProfile prices the toolR+allowance rough contour", () => {
  test("outer profile: allowance 0.5 adds 0.418853 s over allowance 0 (helical incl.)", () => {
    const base = estProfile(layer("PROFILE_THRU"), tool, st);
    const explicit0 = estProfile(layer("PROFILE_THRU"), tool, st, 0, 0);
    const allow = estProfile(layer("PROFILE_THRU"), tool, st, 0, 0.5);
    expect(explicit0).toBe(base);
    expect(allow - base).toBeCloseTo(0.418853, 6);
    console.log(
      `outerrough est outer: allow0 ${base.toFixed(4)} s allow0.5 ${allow.toFixed(4)} s ` +
      `delta ${(allow - base).toFixed(4)} s`,
    );
  });

  test("through-cut: allowance 0.5 subtracts 0.418831 s (contour shrinks, helical incl.)", () => {
    const base = estProfile(layer("THROUGH_CUT"), tool, st);
    const allow = estProfile(layer("THROUGH_CUT"), tool, st, 0, 0.5);
    expect(allow - base).toBeCloseTo(-0.418831, 6);
    console.log(
      `outerrough est through: allow0 ${base.toFixed(4)} s allow0.5 ${allow.toFixed(4)} s ` +
      `delta ${(allow - base).toFixed(4)} s`,
    );
  });
});
