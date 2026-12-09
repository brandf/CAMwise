// V4.16 F6: estVCarve prices the centerline runs the generator
// actually cuts — the perim term over-prices the feed (7.85 s vs
// 3.28 s of chain feed) and prices no per-run plunge or rapid, so
// the fixture's centerline motion (14.38 s) is under-priced by
// 6.53 s. The layer carries the runs' own stats now
// (centerline_feed_mm / centerline_runs / centerline_first_depth_mm
// / centerline_last_depth_mm / centerline_across_mm, as
// vcarveCenterlineStats measures them from the loops); the estimator
// must price them and drop the perim term when they are present.
// M1: RED — estVCarve ignores the stats on the base tree and
// returns the perim-only 7.85 s (+ flat 376.13 s).
//
// Run: bun test lib/pipeline/vcarve_centerline.test.ts (pure, no kernel).
import { describe, test, expect } from "bun:test";
import {
  estVCarve,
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

function settingsWithTops(tops: Record<string, number>) {
  const st = toolplanSettings(CFG);
  st._part_z_top = tops;
  return st;
}

// The fixture's vcarve layer as classified (job.json est), plus the
// centerline stats the generator's own runs measure on the refined
// tree (probe ~/workspace/v416f6-probes/probe6.ts: 7 runs, feed
// 95.431 mm, first depths sum 19.848 mm, last depths sum 10.160 mm,
// within-loop inter-run rapids 173.434 mm) and the flat stats (F7).
function taperLayer(): PlanInputLayer {
  return {
    layer: "P01_P01__VCARVE_D6",
    part: "P01_P01",
    operation: "vcarve",
    start_depth: 0,
    cut_depth: 6,
    est: {
      area_mm2: 1558.377,
      bbox_mm: [32, 45, 115, 95],
      loop_count: 2,
      min_width_mm: 8,
      depth_mm: 6,
      perimeter_mm: 235.389,
      vbit_angle_deg: 90,
      vbit_dia_mm: 12,
      flat_feed_mm: 4409.88,
      flat_plunges: 77,
      flat_across_mm: 9.448,
      flat_boundary_feed_mm: 114.597,
      flat_boundary_plunges: 1,
      centerline_feed_mm: 95.431,
      centerline_runs: 7,
      centerline_first_depth_mm: 19.848,
      centerline_last_depth_mm: 10.16,
      centerline_across_mm: 173.434,
    },
  };
}

describe("vcarve centerline pricing (V4.16 F6)", () => {
  test("taper layer: centerline runs priced, perim term replaced", () => {
    const st = settingsWithTops({ P01_P01: 12 });
    const tool = makeVBitPlanTool(90, 12, st);
    expect(tool.feed_mm_s).toBe(30);
    expect(tool.plunge_mm_s).toBe(10);
    // Centerline: feed 95.431/30 = 3.181; plunges (7*5 + 19.848)/10
    // = 5.485; up-rapids (7*5 + 10.16)/50 = 0.903; across
    // 173.434/50 = 3.469; total 13.038. Fallback contours +
    // boundary (F4 §4): 253.965. Layer: 267.00. The perim term
    // (7.85) must NOT also be charged.
    expect(estVCarve(taperLayer(), tool, st)).toBeCloseTo(267.00, 2);
  });

  test("centerline alone: no flat stats, no perim term", () => {
    const st = settingsWithTops({ P01_P01: 12 });
    const tool = makeVBitPlanTool(90, 12, st);
    const layer = taperLayer();
    delete layer.est.flat_feed_mm;
    delete layer.est.flat_plunges;
    delete layer.est.flat_across_mm;
    delete layer.est.flat_boundary_feed_mm;
    delete layer.est.flat_boundary_plunges;
    // min_width 8 < dia 12, so the old flat fallback does not apply.
    expect(estVCarve(layer, tool, st)).toBeCloseTo(13.04, 2);
  });

  test("no centerline stats: the perim fallback is preserved", () => {
    const st = settingsWithTops({ P01_P01: 12 });
    const tool = makeVBitPlanTool(90, 12, st);
    const layer = taperLayer();
    delete layer.est.centerline_feed_mm;
    delete layer.est.centerline_runs;
    delete layer.est.centerline_first_depth_mm;
    delete layer.est.centerline_last_depth_mm;
    delete layer.est.centerline_across_mm;
    // Perim fallback: perim 7.85 + contours/boundary 253.97 = 261.81.
    expect(estVCarve(layer, tool, st)).toBeCloseTo(261.81, 1);
  });

  test("single-point triangle: centerline-alone pricing (V4.16 F13)", () => {
    // The [2,1] triangle's stats as vcarveCenterlineStats measures
    // them on the refined tree (probe measure3.ts, re-run after the
    // fix): 2 runs, feed 1.296 mm, first depths 0.4707 mm, last
    // depths 0.4755 mm, across 0.7163 mm. The 1-point dot
    // contributes one plunge + one up-rapid and zero feed.
    // Centerline term: 1.296/30 = 0.043 + (2·5 + 0.4707)/10 = 1.047
    // + (2·5 + 0.4755)/50 = 0.210 + 0.7163/50 = 0.014 → 1.31 s.
    // (M1 pinned the base-tree stats: firstD 0.4466, lastD 0.4514,
    // across 0.6904 → 1.3107 s; the refined est is 1.3141 s, still
    // 1.31 at 2 decimals.) No flat stats, no perim term (min_width
    // 0.7 < dia 12, so the flat fallback does not apply).
    const st = settingsWithTops({ P01_P01: 12 });
    const tool = makeVBitPlanTool(90, 12, st);
    const layer: PlanInputLayer = {
      layer: "P01_P01__VCARVE_D6",
      part: "P01_P01",
      operation: "vcarve",
      start_depth: 0,
      cut_depth: 6,
      est: {
        area_mm2: 0.6,
        bbox_mm: [9, 10, 11, 12],
        loop_count: 1,
        min_width_mm: 0.7,
        depth_mm: 6,
        perimeter_mm: 3.5,
        vbit_angle_deg: 90,
        vbit_dia_mm: 12,
        centerline_feed_mm: 1.296,
        centerline_runs: 2,
        centerline_first_depth_mm: 0.4707,
        centerline_last_depth_mm: 0.4755,
        centerline_across_mm: 0.7163,
      },
    };
    expect(estVCarve(layer, tool, st)).toBeCloseTo(1.31, 2);
  });
});
