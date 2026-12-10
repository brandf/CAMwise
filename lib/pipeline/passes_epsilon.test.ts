// passes() epsilon (helical3d §4.4, v426passeseps).
//
// The generator's zLevels (toolpaths.ts) counts levels as
// ceil(depth/stepdown - 1e-9): a depth a hair over k*stepdown
// (9.0000000001 at stepdown 3, quotient 3.00000000003) flies
// k levels. The estimator's passes() was a bare
// ceil(cut/stepdown), so it priced a phantom (k+1)th level —
// a full XY contour + plunge + rapids the generator never
// flies (profile case below: ~5.7 s on a 96 mm perimeter).
// ceilEps already existed in toolplan.ts for pecks/revs/rings
// with exactly this rationale; passes() was the one level
// count not using it. Fix: passes() routes through ceilEps,
// so est levels == generator levels at the boundary for every
// caller (bore fallback, pocket filled/island/ring, facing,
// profile).
//
// Boundary width: the epsilon is in quotient units, so depths
// within stepdown*1e-9 above k*stepdown collapse to k levels
// (matching zLevels exactly); a real overage (9.001) still
// prices the extra level — pinned as control.
//
// Run: bun test lib/pipeline/passes_epsilon.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFacing,
  estProfile,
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
  tabs: { count: 4, enabled: false, length_mm: 5, thickness_mm: 1 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};

const stOff = toolplanSettings(CFG);
stOff._part_z_top = {};
const stTabs = toolplanSettings({
  ...CFG,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 1 },
});
stTabs._part_z_top = {};
// EM6.35: feed 30, plunge 10, stepdown 3 (makeEndmill).
const tool = makeEndmill(6.35, stOff);

function profile(depth: number): PlanInputLayer {
  return {
    layer: "PROFILE_THRU",
    operation: "profile",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: { perimeter_mm: 96, depth_mm: depth, loop_count: 1 },
  };
}

function facing(depth: number): PlanInputLayer {
  return {
    layer: "FACING",
    operation: "facing",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: {
      perimeter_mm: 300,
      area_mm2: 5000,
      depth_mm: depth,
      bbox_mm: [0, 0, 100, 50],
      loop_count: 1,
    },
  };
}

describe("passes(): estimator levels match generator zLevels at k*stepdown", () => {
  test("profile depth 9.0000000001 prices 3 levels, not a phantom 4th", () => {
    const exact = estProfile(profile(9), tool, stOff);
    const hair = estProfile(profile(9.0000000001), tool, stOff);
    // Only the depth-proportional terms move (~1e-10 mm).
    expect(Math.abs(hair - exact)).toBeLessThan(1e-6);
  });

  test("profile tabbed depth 10.0000000001 (D = 9.0000000001) prices 3 rough levels", () => {
    const exact = estProfile(profile(10), tool, stTabs);
    const hair = estProfile(profile(10.0000000001), tool, stTabs);
    expect(Math.abs(hair - exact)).toBeLessThan(1e-6);
  });

  test("facing depth 9.0000000001 prices 3 levels, not a phantom 4th", () => {
    const exact = estFacing(facing(9), tool, stOff);
    const hair = estFacing(facing(9.0000000001), tool, stOff);
    expect(Math.abs(hair - exact)).toBeLessThan(1e-6);
  });

  test("control: real overage depth 9.001 still prices the 4th level", () => {
    const exact = estProfile(profile(9), tool, stOff);
    const over = estProfile(profile(9.001), tool, stOff);
    // Phantom-free 4th level: contour 115.949/30 + plunge
    // (5+9)/10 + rapids (5+9.001)/50 + 10/50 ≈ 5.7 s.
    expect(over - exact).toBeGreaterThan(3);
  });

  test("control: depth a hair under 9 prices 3 levels on both trees", () => {
    const exact = estProfile(profile(9), tool, stOff);
    const under = estProfile(profile(8.9999999999), tool, stOff);
    expect(Math.abs(under - exact)).toBeLessThan(1e-6);
  });
});
