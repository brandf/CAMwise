// V4.16 F7: estVCarve prices no flat clearing when
// est.min_width_mm < dia — the taper's flat raster is unpriced in
// the plan total.
//
// The fixture's taper layer as classified (est area 1558.377, perim
// 235.389, min_width 8, angle 90, dia 12) prices 7.8 s (perim/feed
// only). The generator's flat raster on the same layer is 377.33 s
// of motion (171 lines, feed 4478.4 mm, 171 plunges of 11 mm,
// measured first-hand in battery_v416f7 §1). The layer carries the
// raster's own stats now (flat_feed_mm / flat_plunges /
// flat_across_mm, as vcarveFlatStats measures them from the loops);
// the estimator must price them. M1: RED — estVCarve ignores the
// stats on the base tree and returns the perim-only 7.85 s.
//
// Run: bun test lib/pipeline/vcarve_flat.test.ts (pure, no kernel).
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
// flat stats vcarveFlatStats measures from its loops (taper 171
// lines, feed 4478.425 mm, across 56.567 mm; rect contributes 0).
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
      flat_feed_mm: 4478.425,
      flat_plunges: 171,
      flat_across_mm: 56.567,
    },
  };
}

describe("vcarve flat clearing (V4.16 F7)", () => {
  test("taper layer: the flat raster is priced, not just the centerline", () => {
    const st = settingsWithTops({ P01_P01: 12 });
    const tool = makeVBitPlanTool(90, 12, st);
    expect(tool.feed_mm_s).toBe(30);
    expect(tool.plunge_mm_s).toBe(10);
    const got = estVCarve(taperLayer(), tool, st);
    // Centerline perim/feed 7.85 + flat: feed 4478.425/30 = 149.28,
    // plunges 171 x (5 + 6)/10 = 188.10, vertical rapids
    // 171 x 11/50 = 37.62, across 56.567/50 = 1.13 — total 383.98
    // vs raster motion 377.33 + centerline motion 14.38 = 391.71.
    // The remaining -7.7 s is the centerline approximation (-6.58,
    // documented) + line 1's across rapid (-1.19, E3 plan-level).
    expect(got).toBeCloseTo(383.98, 1);
    expect(Math.abs(got - 7.85)).toBeGreaterThan(100);
  });

  test("control: without the flat stats the gap stands (perim only)", () => {
    const st = settingsWithTops({ P01_P01: 12 });
    const tool = makeVBitPlanTool(90, 12, st);
    const layer = taperLayer();
    delete (layer.est as Record<string, unknown>).flat_feed_mm;
    delete (layer.est as Record<string, unknown>).flat_plunges;
    delete (layer.est as Record<string, unknown>).flat_across_mm;
    expect(estVCarve(layer, tool, st)).toBeCloseTo(7.85, 1);
  });
});

// V4.16 F10: estVCarve prices no flat-boundary pass when the
// whole-loop offset survives — the generator emits one (rapid in,
// feed plunge to zFlat, contourMoves around the offset loop, rapid
// back) but the layer carries no boundary term, so the pass is free
// in the estimate.
//
// The wide rect 80x40 as classified (est area 3200, perim 240,
// min_width 40, angle 90, dia 12) with the raster's own stats
// (281 lines, feed 19113.488 mm, 281 plunges, across 28.000 mm)
// prices 1016.596 s — the generator's boundary pass on the same
// loop is 192.000 mm of feed + 1 plunge of 11 mm = 7.720 s
// (measured first-hand in battery_v424f10 §1). The layer carries
// the boundary term now (flat_boundary_feed_mm /
// flat_boundary_plunges, as vcarveFlatStats measures them from the
// loops); the estimator must price it. M1: RED — the stats return
// no boundary term on the base tree.
function wideRectLayer(): PlanInputLayer {
  return {
    layer: "V",
    part: "P01_P01",
    operation: "vcarve",
    start_depth: 0,
    cut_depth: 6,
    est: {
      area_mm2: 3200,
      bbox_mm: [0, 0, 80, 40],
      loop_count: 1,
      min_width_mm: 40,
      depth_mm: 6,
      perimeter_mm: 240,
      vbit_angle_deg: 90,
      vbit_dia_mm: 12,
      flat_feed_mm: 19113.488,
      flat_plunges: 281,
      flat_across_mm: 28,
      flat_boundary_feed_mm: 192,
      flat_boundary_plunges: 1,
    },
  };
}

describe("vcarve flat-boundary pass (V4.16 F10)", () => {
  test("wide rect: the boundary pass is priced", () => {
    const st = settingsWithTops({ P01_P01: 12 });
    const tool = makeVBitPlanTool(90, 12, st);
    const got = estVCarve(wideRectLayer(), tool, st);
    // Perim/centerline 8.00 + flat 1008.60 + boundary: feed 192/30
    // = 6.40, plunge 1 x 11/10 = 1.10, up-rapid 1 x 11/50 = 0.22 —
    // total 1024.316 s (estgap.ts: pre-fix 1016.596 s).
    expect(got).toBeCloseTo(1024.316, 1);
  });

  test("control: without the boundary fields the gap stands", () => {
    const st = settingsWithTops({ P01_P01: 12 });
    const tool = makeVBitPlanTool(90, 12, st);
    const layer = wideRectLayer();
    delete (layer.est as Record<string, unknown>).flat_boundary_feed_mm;
    delete (layer.est as Record<string, unknown>).flat_boundary_plunges;
    expect(estVCarve(layer, tool, st)).toBeCloseTo(1016.596, 1);
  });
});
