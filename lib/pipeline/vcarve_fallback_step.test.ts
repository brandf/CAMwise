// v426vcarvefallbackstep: estVCarve analytic flat fallback
// area/(step*feed), step = 0.1*tan(angle/2) recomputed from
// the layer's vbit_angle_deg, prices astronomically as
// angle -> 0 when no flat stats are present (tinystep §4.1).
// The planner pre-check admits any angle in (0,180), so a
// 1e-6-degree bit is validated input: base price on the
// 60x40 fixture below is 9.17e10 s (1e-9 deg: 9.17e13 s),
// and a hostile flat_feed_mm that the stats guard drops to
// this fallback re-opens the same hole. Direct estVCarve
// calls with angle 0/-1/NaN/Infinity price Infinity /
// negative / NaN (the pre-check refuses those, the estimator
// seam does not).
//
// Decision (mirrors the flown cap, v426vcarvetinystep): the
// generator caps fallback contours at 2000 insets by flooring
// the effective step at span/2000 (span = bound - toolR), so
// the estimator floors its step the same way, estimating the
// span from the descriptor (bbox min dim / min_width, half
// minus toolR — exact for a rectangle). Where no span can be
// estimated (min_width == dia, no bbox) the fallback feed is
// capped at the stats guard's own plausibility bound
// (1e6 mm summed feed), so dropping implausible measured
// stats to the fallback can never price past the cap the
// measured form was held to. A non-finite / out-of-(0,180)
// angle prices no fallback term (absent-field price).
// Legit angles above the bind threshold are byte-identical:
// 90 deg and 15 deg on this fixture do not move; 5 deg binds
// exactly as the flown contours do (span 14, effStep 0.007).
//
// Run: bun test lib/pipeline/vcarve_fallback_step.test.ts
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

const st = toolplanSettings(CFG);
st._part_z_top = { P: 12 };

// Rect 60x40, dia 12 (feed 30): perim term 200/30 = 6.667,
// span estimate 40/2 - 6 = 14, step floor 14/2000 = 0.007,
// saturated fallback 2400/(0.007*30) = 11428.571.
function layer(angle: number, extra: Record<string, unknown> = {}): PlanInputLayer {
  return {
    layer: "P__VCARVE",
    part: "P",
    operation: "vcarve",
    start_depth: 0,
    cut_depth: 6,
    est: {
      area_mm2: 2400,
      bbox_mm: [0, 0, 60, 40],
      loop_count: 1,
      min_width_mm: 40,
      depth_mm: 6,
      perimeter_mm: 200,
      vbit_angle_deg: angle,
      vbit_dia_mm: 12,
      ...extra,
    },
  } as PlanInputLayer;
}

function price(l: PlanInputLayer): number {
  const angle = l.est.vbit_angle_deg!;
  const toolAngle = Number.isFinite(angle) && angle > 0 && angle < 180 ? angle : 90;
  return estVCarve(l, makeVBitPlanTool(toolAngle, 12, st), st);
}

describe("vcarve fallback step floor (v426vcarvefallbackstep)", () => {
  test("legit controls unmoved: 90 and 15 degrees", () => {
    expect(price(layer(90))).toBeCloseTo(806.667, 3);
    expect(price(layer(15))).toBeCloseTo(6083.27, 2);
  });

  test("tiny validated angle saturates at the flown-cap mirror", () => {
    // 5 deg step 0.004366 < floor 0.007: binds, as flown.
    expect(price(layer(5))).toBeCloseTo(11435.238, 3);
    expect(price(layer(1))).toBeCloseTo(11435.238, 3);
    expect(price(layer(0.01))).toBeCloseTo(11435.238, 3);
    expect(price(layer(1e-6))).toBeCloseTo(11435.238, 3);
    expect(price(layer(1e-9))).toBeCloseTo(11435.238, 3);
  });

  test("hostile direct angles price the absent-field fallback", () => {
    for (const a of [0, -1, NaN, Infinity, -Infinity, 180, 270]) {
      const v = price(layer(a));
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeCloseTo(200 / 30, 9);
    }
  });

  test("no estimable span: feed capped at the stats plausibility bound", () => {
    const l = layer(1e-6, { min_width_mm: 12 });
    delete (l.est as Record<string, unknown>).bbox_mm;
    // min(2400/step, 1e6)/30 + perim term.
    expect(price(l)).toBeCloseTo(200 / 30 + 1e6 / 30, 6);
  });

  test("hostile flat stats dropping to fallback stay bounded", () => {
    const v = price(layer(0.01, { flat_feed_mm: 1e9, flat_plunges: 10 }));
    expect(v).toBeCloseTo(11435.238, 3);
  });

  test("large legit part: 30 degrees binds at span/2000 like flown", () => {
    // 120x120, span estimate 60-6=54, floor 0.027 > step
    // 0.026795: 480/30 + 14400/(0.027*30).
    const l = layer(30, {
      area_mm2: 14400,
      bbox_mm: [0, 0, 120, 120],
      min_width_mm: 120,
      perimeter_mm: 480,
    });
    expect(price(l)).toBeCloseTo(480 / 30 + 14400 / (0.027 * 30), 6);
    // Same part at 90 deg is far above the floor: unmoved.
    const l90 = layer(90, {
      area_mm2: 14400,
      bbox_mm: [0, 0, 120, 120],
      min_width_mm: 120,
      perimeter_mm: 480,
    });
    expect(price(l90)).toBeCloseTo(480 / 30 + 14400 / (0.1 * 30), 6);
  });

  test("cross-shift: stored record round-trip prices identically", () => {
    for (const a of [90, 5, 1e-6]) {
      const stored = JSON.parse(JSON.stringify(layer(a))) as PlanInputLayer;
      expect(price(stored)).toBe(price(layer(a)));
      expect(price(stored)).toBe(price(stored));
    }
  });
});
