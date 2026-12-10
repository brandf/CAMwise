// estFinish/estVCarve level-ceil audit (passeseps §4.2,
// v426levelceilaudit) — decision pin, no defect found.
//
// passeseps fixed passes() (bare ceil(depth/stepdown) priced a
// phantom level a hair over k*stepdown; generator zLevels ceils
// with -1e-9) and left §4.2: estFinish/estVCarve do not go
// through passes() — if they ceil depth/stepdown bare, same
// phantom class. Audit on base a0f3ee6 (passeseps itself still
// unmerged there; passes() untouched here, no duplication):
//
// - estFinish has NO level count at all. It never reads
//   tool.stepdown_mm; depth enters only continuously
//   (hypot(contour, depth) helical length, (gap+depth) rapids).
//   That mirrors the generator: buildFinish flies one helical
//   descent + one flat revolution per contour, not zLevels
//   (zLevels callers are buildPocket rough / buildFacing /
//   buildProfile rough only). So there is no ceil to epsilon.
// - estVCarve likewise never reads stepdown or a depth/stepdown
//   quotient. Its counts (centerline_runs, flat_plunges,
//   flat_boundary_plunges, flat_strip_plunges) are measured
//   stats from the layer builder (vcarveFlatStats on the loops
//   the generator flies), priced per plunge; depth enters only
//   continuously via centerline first/last depth. The fallback
//   area term has no depth term at all.
// - Remaining bare ceils in toolplan.ts are not levels:
//   passes() (passeseps line), nGrid facing line count
//   (estFacing, XY raster lines — audited in its own slices),
//   rings already ceil(x - 1e-9).
//
// Measured §0 (battery_v426levelceilaudit_2026-12-10.log, probe
// ~/workspace/tmp-scratch/v426levelceilaudit/probe.ts, EM6.35
// feed 30 plunge 10 stepdown 3, rect perim 240):
//   estFinish depth 9 = 15.656191491126641; depth 9.0000000001
//     delta +2.14e-12 s (continuous only; a phantom level would
//     add a full contour, ~7.3 s). Depth 9.001 delta +2.14e-5 s.
//   estFinish stepdown 0.5/1/3/7/100: identical to the last bit.
//   estVCarve (stats layer) depth 9 = 267.84486; hair over delta
//     +1.2e-11 s; stepdown 0.5/3/100 identical. Fallback layer
//     depth 9 vs hair: identical 341.33333333333337.
//
// Pins below lock the decision: if a future change gives either
// estimator a depth/stepdown level count, the hair-over and
// stepdown-invariance pins fail and that change must route
// through ceilEps/passes() in lockstep with zLevels.
//
// Run: bun test lib/pipeline/est_level_ceil_audit.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFinish,
  estVCarve,
  makeEndmill,
  makeVBitPlanTool,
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
const tool = makeEndmill(6.35, st); // feed 30, plunge 10, stepdown 3
const vbit = makeVBitPlanTool(90, 12, st);

const pocket = (depth: number): PlanInputLayer => ({
  layer: "POCKET",
  operation: "pocket",
  part: "P01",
  start_depth: 0,
  cut_depth: depth,
  est: {
    perimeter_mm: 240,
    depth_mm: depth,
    loop_count: 1,
    bbox_mm: [20, 20, 80, 80],
  },
});

const profile = (depth: number): PlanInputLayer => ({
  ...pocket(depth),
  layer: "PROFILE",
  operation: "profile",
});

const vcarveStats = (depth: number): PlanInputLayer => ({
  layer: "VCARVE",
  operation: "vcarve",
  part: "P01",
  start_depth: 0,
  cut_depth: depth,
  est: {
    area_mm2: 1558.377,
    perimeter_mm: 235.389,
    loop_count: 2,
    min_width_mm: 8,
    depth_mm: depth,
    vbit_angle_deg: 90,
    vbit_dia_mm: 12,
    flat_feed_mm: 4409.88,
    flat_plunges: 77,
    flat_across_mm: 9.448,
    flat_boundary_feed_mm: 114.597,
    flat_boundary_plunges: 1,
    centerline_runs: 4,
    centerline_feed_mm: 300,
    centerline_first_depth_mm: depth,
    centerline_last_depth_mm: depth,
    centerline_across_mm: 20,
  },
});

const vcarveFallback = (depth: number): PlanInputLayer => ({
  layer: "VCARVE",
  operation: "vcarve",
  part: "P01",
  start_depth: 0,
  cut_depth: depth,
  est: {
    area_mm2: 1000,
    perimeter_mm: 240,
    min_width_mm: 20,
    depth_mm: depth,
    vbit_angle_deg: 90,
    vbit_dia_mm: 12,
  },
});

describe("estFinish: no depth/stepdown level count (passeseps §4.2)", () => {
  test("hair over k*stepdown prices no phantom level (pocket)", () => {
    const exact = estFinish(pocket(9), tool, st, []);
    expect(exact).toBeCloseTo(15.656191491126641, 12);
    // Continuous depth terms only: +2.14e-12 s, not a contour.
    expect(estFinish(pocket(9.0000000001), tool, st, []) - exact)
      .toBeLessThan(1e-9);
    // Real overage is likewise continuous, no level step.
    expect(estFinish(pocket(9.001), tool, st, []) - exact)
      .toBeLessThan(1e-3);
  });

  test("hair over k*stepdown prices no phantom level (profile)", () => {
    const exact = estFinish(profile(9), tool, st, []);
    expect(exact).toBeCloseTo(18.31513265876882, 12);
    expect(estFinish(profile(9.0000000001), tool, st, []) - exact)
      .toBeLessThan(1e-9);
  });

  test("stepdown-invariant: finish is one helical + flat descent", () => {
    const base = estFinish(pocket(9.0000000001), tool, st, []);
    for (const sd of [0.5, 1, 7, 100]) {
      expect(estFinish(pocket(9.0000000001), { ...tool, stepdown_mm: sd }, st, []))
        .toBe(base);
    }
  });

  test("sweep across k*stepdown boundaries is continuous", () => {
    let prev = estFinish(pocket(0.5), tool, st, []);
    for (let d = 1; d <= 15; d += 0.5) {
      const cur = estFinish(pocket(d), tool, st, []);
      // No jump larger than the continuous depth slope allows.
      expect(cur - prev).toBeLessThan(0.05);
      expect(cur).toBeGreaterThan(prev);
      prev = cur;
    }
  });
});

describe("estVCarve: no depth/stepdown level count (passeseps §4.2)", () => {
  test("hair over k*stepdown prices no phantom level (stats layer)", () => {
    const exact = estVCarve(vcarveStats(9), vbit, st);
    expect(exact).toBeCloseTo(267.84486, 9);
    expect(estVCarve(vcarveStats(9.0000000001), vbit, st) - exact)
      .toBeLessThan(1e-9);
    expect(estVCarve(vcarveStats(9.001), vbit, st) - exact)
      .toBeLessThan(1e-3);
  });

  test("hair over k*stepdown: fallback area term depth-free", () => {
    expect(estVCarve(vcarveFallback(9.0000000001), vbit, st))
      .toBe(estVCarve(vcarveFallback(9), vbit, st));
  });

  test("stepdown-invariant: counts are measured stats, not ceils", () => {
    const base = estVCarve(vcarveStats(9.0000000001), vbit, st);
    for (const sd of [0.5, 7, 100]) {
      expect(estVCarve(vcarveStats(9.0000000001), { ...vbit, stepdown_mm: sd }, st))
        .toBe(base);
    }
  });
});
