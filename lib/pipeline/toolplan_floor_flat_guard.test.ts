// v426toolplanfloorflat (floorfilletguard §4.1 residual): the
// toolplan-side reads of est.floor_fillet_radius_mm /
// est.flat_endmill_dia_mm — estimator twin of the generator
// guard. Census on base 19d97c2 (probe, battery log §0):
// - flatDia pricing (estVCarve) + toolSeq makeEndmill are
//   typeof-only: NaN prices NaN seconds and invents an EMNaN
//   plan tool; -5/0 price 177.1 (feed floor 8) vs absent 55.2
//   and invent EM-5.00/EM0.00 + a tool change; 20 (> V-bit
//   12), Infinity and 1e9 invent EM20.00/EMInfinity/
//   EM1000000000.00 + a change the generator guard would
//   never fly. Legit producer form: largest standard
//   endmill <= V-bit dia (vcarveFlatEndmillDiaMm, +1e-9);
//   fixture 9.525 on a 12 mm bit; bench stored jobs carry
//   neither field.
// - floor fillet: the bull-nose gate is rc>0 && rc<toolR
//   only, so rc past the pocket depth span (rc 6 on depth
//   5, rc 3 on depth 2) invents a bull-nose pair with
//   floor_stock_mm above the layer top; a string rc crashes
//   planTools in makeBullNosePlanTool; huge/Infinity rc
//   writes an R100/RInfinity NOT-cut note and, via
//   filletedLayers (>0 only), defeats the legit-sibling
//   fillet filter (w40 pair: 4 plans, all cutting the legit
//   R2, becomes 9 with flat-only plans surviving).
// Guard design (generator caps, coordinated): flat dia
// plausible iff finite, >0, <= V-bit dia + 1e-9, else the
// absent form (V-bit raster rates, no spliced tool); fillet
// rc plausible iff finite, >0, <= depth span (cut_depth —
// the generator's zTop-floorZ; est.depth_mm is not the span
// and a hostile value must not widen it) and <= 1000, else
// the absent form (sharp floor, no note, not filleted).
// Plausible-but-uncuttable (rc <= span, rc >= toolR) keeps
// its NOT-cut note. Expectations are absent-form equality
// measured on base, never computed from the fix.
//
// Run: bun test lib/pipeline/toolplan_floor_flat_guard.test.ts
import { describe, test, expect } from "bun:test";
import {
  estVCarve,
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
  max_plans: 10,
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

function vcarve(flat?: unknown): PlanInputLayer {
  return {
    layer: "P01__VCARVE",
    operation: "vcarve",
    part: "P01",
    start_depth: 0,
    cut_depth: 6,
    est: {
      area_mm2: 1200,
      min_width_mm: 20,
      depth_mm: 6,
      perimeter_mm: 200,
      bbox_mm: [0, 0, 40, 60],
      loop_count: 1,
      vbit_angle_deg: 90,
      vbit_dia_mm: 12,
      flat_feed_mm: 1000,
      flat_plunges: 10,
      flat_across_mm: 100,
      ...(flat !== undefined ? { flat_endmill_dia_mm: flat as number } : {}),
    },
  };
}

function pocket(name: string, rc?: unknown, depth = 5, estDepth?: number): PlanInputLayer {
  return {
    layer: name,
    operation: "pocket",
    start_depth: 0,
    cut_depth: depth,
    est: {
      area_mm2: 1600,
      min_width_mm: 40,
      depth_mm: estDepth ?? depth,
      perimeter_mm: 160,
      corner_radius_mm: null,
      ...(rc !== undefined ? { floor_fillet_radius_mm: rc as number } : {}),
    },
  };
}

const plansJson = (layers: PlanInputLayer[]) => {
  const { plans, error } = planTools(layers, st, 240);
  expect(error).toBeNull();
  return JSON.stringify(plans);
};

describe("toolplan flat_endmill_dia_mm guard", () => {
  test("absent/null flat prices the V-bit raster, no spliced tool", () => {
    expect(estVCarve(vcarve(), makeVBitPlanTool(90, 12, st), st)).toBeCloseTo(55.2, 9);
    expect(plansJson([vcarve(null)])).toBe(plansJson([vcarve()]));
    const { plans } = planTools([vcarve()], st, 240);
    expect(plans[0]!.tools.map((t) => t.id)).toEqual(["VB90-12.00"]);
    expect(plans[0]!.tool_changes).toBe(0);
  });

  test("legit flat dia (<= bit) prices and splices exactly as before", () => {
    // 3.175 feed 15.875: distinct from the absent price.
    expect(estVCarve(vcarve(3.175), makeVBitPlanTool(90, 12, st), st)).toBeCloseTo(94.63290970876406, 9);
    for (const dia of [9.525, 12]) {
      const { plans } = planTools([vcarve(dia)], st, 240);
      expect(plans[0]!.tools.map((t) => t.id)).toEqual([
        "VB90-12.00",
        dia === 12 ? "EM12.00" : "EM9.53",
      ]);
      expect(plans[0]!.tool_changes).toBe(1);
      expect(plans[0]!.cutting_seconds).toBe(55.2);
    }
  });

  test("hostile flat dia reads as absent in price and tool sequence", () => {
    const absent = plansJson([vcarve()]);
    const absentEst = estVCarve(vcarve(), makeVBitPlanTool(90, 12, st), st);
    for (const dia of [-5, 0, NaN, Infinity, -Infinity, 1e9, 20, 12.001, "9.525"]) {
      expect(estVCarve(vcarve(dia), makeVBitPlanTool(90, 12, st), st)).toBe(absentEst);
      expect(plansJson([vcarve(dia)])).toBe(absent);
    }
  });
});

describe("toolplan floor_fillet_radius_mm guard", () => {
  test("absent/null fillet is a sharp single-tool pocket", () => {
    expect(plansJson([pocket("P01__POCKET", null)])).toBe(plansJson([pocket("P01__POCKET")]));
    const { plans } = planTools([pocket("P01__POCKET")], st, 240);
    expect(plans[0]!.tools.map((t) => t.id)).toEqual(["EM12.70"]);
  });

  test("legit fillet (rc <= span, incl. rc == span) keeps its bull-nose pair", () => {
    for (const rc of [0.3, 2, 5]) {
      const { plans } = planTools([pocket("P01__POCKET", rc)], st, 240);
      expect(plans[0]!.layers.map((l) => l.kind)).toEqual(["rough", "finish"]);
      expect(plans[0]!.layers[0]!.floor_stock_mm).toBe(rc);
      expect(plans[0]!.tools[1]!.kind).toBe("bull-nose");
      expect(plans[0]!.tools[1]!.corner_radius_mm).toBe(rc);
    }
    // Span is cut_depth (generator zTop-floorZ): a smaller
    // est.depth_mm does not shrink it.
    const { plans } = planTools([pocket("P01__POCKET", 3, 5, 2)], st, 240);
    expect(plans[0]!.layers.map((l) => l.kind)).toEqual(["rough", "finish"]);
  });

  test("plausible but uncuttable fillet keeps its NOT-cut note", () => {
    const { plans } = planTools([pocket("P01__POCKET", 6.35, 10)], st, 240);
    expect(plans[0]!.layers[0]!.note).toContain("floor fillet R6.35 mm NOT cut");
    expect(plans[0]!.tools.map((t) => t.id)).toEqual(["EM12.70"]);
  });

  test("hostile fillet reads as absent (no pair, no note, no crash)", () => {
    const absent = plansJson([pocket("P01__POCKET")]);
    for (const rc of [-2, 0, NaN, Infinity, -Infinity, 100, 1000, 1e9, "2"]) {
      expect(plansJson([pocket("P01__POCKET", rc)])).toBe(absent);
    }
    // Past the depth span, incl. est.depth_mm trying to widen it.
    expect(plansJson([pocket("P01__POCKET", 5.001)])).toBe(absent);
    expect(plansJson([pocket("P01__POCKET", 6)])).toBe(absent);
    expect(plansJson([pocket("P01__POCKET", 3, 2)])).toBe(
      plansJson([pocket("P01__POCKET", undefined, 2)]),
    );
    expect(plansJson([pocket("P01__POCKET", 3, 2, 5)])).toBe(
      plansJson([pocket("P01__POCKET", undefined, 2, 5)]),
    );
    // Past the 1000 cap even with a hostile span.
    expect(plansJson([pocket("P01__POCKET", 1500, 2000)])).toBe(
      plansJson([pocket("P01__POCKET", undefined, 2000)]),
    );
  });

  test("hostile sibling does not defeat the legit fillet filter", () => {
    const absentSibling = plansJson([pocket("P01__A", 2), pocket("P01__B")]);
    for (const rc of [100, Infinity, 1e9, 6]) {
      const json = plansJson([pocket("P01__A", 2), pocket("P01__B", rc)]);
      expect(json).toBe(absentSibling);
      const plans = JSON.parse(json) as { layers: { layer: string; kind: string }[] }[];
      expect(plans.length).toBe(4);
      for (const p of plans) {
        expect(p.layers.some((l) => l.layer === "P01__A" && l.kind === "finish")).toBe(true);
      }
    }
  });
});
