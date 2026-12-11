// v426vbitinfinityprecheck: the planner pre-check admitted
// vbit_dia_mm = Infinity (!(dia > 0) is false for Infinity),
// so makeVBitPlanTool built VB90-Infinity (dia_mm/stepover
// Infinity, serializing to null) and estVCarve priced
// hMax = Infinity whenever flat/boundary/strip stats were
// present (cutting_seconds Infinity); without stats it
// under-priced at the perim term alone. The generator's
// makeVBit already refuses non-finite dia/angle
// (checkDiameter, lib/model/tools.ts) — the planner seam
// must refuse the same forms with its named error, never
// invent a tool or a price. Legit bits are byte-identical.
//
// Run: bun test lib/pipeline/vbit_infinity_precheck.test.ts
import { describe, test, expect } from "bun:test";
import {
  makeVBitPlanTool,
  planTools,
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
const SETTINGS = toolplanSettings(CFG);

function vcarveLayer(dia: unknown, angle: unknown = 90, flat = false): PlanInputLayer {
  return {
    layer: "P01_P01__VCARVE_D6",
    part: "P01_P01",
    operation: "vcarve",
    start_depth: 0,
    cut_depth: 6,
    est: {
      area_mm2: 1200,
      min_width_mm: 20,
      depth_mm: 6,
      perimeter_mm: 200,
      bbox_mm: [0, 0, 40, 60],
      loop_count: 1,
      vbit_angle_deg: angle as number,
      vbit_dia_mm: dia as number,
      ...(flat
        ? {
            flat_feed_mm: 100,
            flat_plunges: 2,
            flat_across_mm: 5,
            flat_boundary_feed_mm: 50,
            flat_boundary_plunges: 1,
            flat_strip_feed_mm: 20,
            flat_strip_plunges: 1,
            flat_strip_across_mm: 2,
          }
        : {}),
    },
  };
}

const plan = (l: PlanInputLayer) =>
  planTools([l], SETTINGS, { P01_P01: 46 }, { P01_P01: 12 });

describe("vbit infinity pre-check (v426vbitinfinityprecheck)", () => {
  test("legit bit plans byte-identical (controls)", () => {
    const bare = plan(vcarveLayer(12));
    expect(bare.error).toBeNull();
    expect(bare.plans[0]!.tools[0]!.id).toBe("VB90-12.00");
    expect(bare.plans[0]!.cutting_seconds).toBeCloseTo(406.7, 1);
    const flat = plan(vcarveLayer(12, 90, true));
    expect(flat.error).toBeNull();
    expect(flat.plans[0]!.cutting_seconds).toBeCloseTo(17.8, 1);
    expect(Number.isFinite(flat.plans[0]!.cutting_seconds)).toBe(true);
  });

  test("vbit_dia_mm = Infinity refuses with the named error", () => {
    for (const flat of [false, true]) {
      const { plans, error } = plan(vcarveLayer(Infinity, 90, flat));
      expect(plans).toEqual([]);
      expect(error).toContain("P01_P01__VCARVE_D6");
      expect(error).toContain("vbit_dia_mm");
    }
  });

  test("other unusable dia/angle forms refuse (already-safe pins)", () => {
    for (const dia of [-Infinity, NaN, 0, -6, "12", undefined]) {
      const { plans, error } = plan(vcarveLayer(dia, 90, true));
      expect(plans).toEqual([]);
      expect(error).toContain("vbit_dia_mm");
    }
    for (const angle of [Infinity, -Infinity, NaN, 0, 180, -90]) {
      const { plans, error } = plan(vcarveLayer(12, angle, true));
      expect(plans).toEqual([]);
      expect(error).toContain("vbit_angle_deg");
    }
  });

  test("makeVBitPlanTool refuses non-finite dia/angle like makeVBit", () => {
    expect(() => makeVBitPlanTool(90, Infinity, SETTINGS)).toThrow();
    expect(() => makeVBitPlanTool(90, NaN, SETTINGS)).toThrow();
    expect(() => makeVBitPlanTool(90, -6, SETTINGS)).toThrow();
    expect(() => makeVBitPlanTool(Infinity, 12, SETTINGS)).toThrow();
    expect(() => makeVBitPlanTool(NaN, 12, SETTINGS)).toThrow();
    const tool = makeVBitPlanTool(90, 12, SETTINGS);
    expect(tool.id).toBe("VB90-12.00");
    expect(tool.dia_mm).toBe(12);
    expect(tool.stepover_mm).toBe(4.8);
  });

  test("cross-shift: hostile refusal leaves the legit plan unmoved", () => {
    const before = plan(vcarveLayer(12, 90, true));
    expect(plan(vcarveLayer(Infinity, 90, true)).plans).toEqual([]);
    const after = plan(vcarveLayer(12, 90, true));
    expect(JSON.stringify(after)).toBe(JSON.stringify(before));
  });
});
