// v426facingtoolchange M1 RED: a zero-depth facing flies no move
// (buildFacing zLevels empty -> one zero-move entry, zero_depth
// skip), yet planTools splices its tool into the tool-change
// sequence — a change into/out of that tool alone is phantom
// (battery_v426facingphantomzero §4 residual). Synthetic hostile
// shape: zero-depth facing takes EM12.70, the pocket EM4.76 —
// base counts 1 change / 300 s for a tool that never cuts. No
// five-job case (facing tool == neighbour tool in every affected
// fresh plan; stored plans carry no facing layer at all).
//
// The tool itself stays in plan.tools: the generator and the post
// look the plan layer's tool_id up there, so dropping it would
// break tool_unknown / post_tool_missing. Only the change count
// (and change_seconds) skip it. Depth authority is the
// zeroDepthFacingSkips one: est.depth_mm ?? cut_depth; only a
// finite depth <= 0 is proven zero-move — absent/NaN depth keeps
// counting (conservative, stored hand records byte-identical).
//
// Run: bun test lib/pipeline/facing_tool_change.test.ts (pure).
import { describe, test, expect } from "bun:test";
import { planTools, toolplanSettings, type PlanInputLayer } from "./toolplan.ts";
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
  tool_change_seconds: 300,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const SETTINGS = toolplanSettings(CFG);

function facing(depthMm: number | undefined, cutDepth: number): PlanInputLayer {
  return {
    layer: "P01__FACING",
    part: "P01",
    operation: "facing",
    start_depth: 0,
    cut_depth: cutDepth,
    floor_z: 10 - cutDepth,
    est: {
      area_mm2: 9600,
      min_width_mm: 80,
      ...(depthMm !== undefined ? { depth_mm: depthMm } : {}),
      perimeter_mm: 400,
      bbox_mm: [0, 0, 120, 80],
      loop_count: 1,
    },
  };
}

function pocket(): PlanInputLayer {
  return {
    layer: "P01__POCKET",
    part: "P01",
    operation: "pocket",
    start_depth: 0,
    cut_depth: 2,
    floor_z: 8,
    est: {
      area_mm2: 100,
      min_width_mm: 4,
      depth_mm: 2,
      perimeter_mm: 40,
      bbox_mm: [10, 10, 20, 20],
      loop_count: 1,
    },
  };
}

function plansFor(layers: PlanInputLayer[]) {
  const { plans, error } = planTools(layers, SETTINGS, { P01: 120, P02: 120 }, { P01: 10, P02: 10 });
  expect(error).toBeNull();
  expect(plans.length).toBeGreaterThan(0);
  return plans;
}

/** The candidate where the facing tool differs from the pocket's. */
function splitPlan(layers: PlanInputLayer[]) {
  const plans = plansFor(layers);
  const split = plans.find(
    (p) => p.layers[0]!.operation === "facing" && p.layers[0]!.tool_id !== p.layers[1]!.tool_id,
  );
  expect(split).toBeDefined();
  return split!;
}

describe("zero-depth facing tool-change sequence (v426facingtoolchange)", () => {
  test("depth 0: no phantom change, tool still listed for generator/post lookup", () => {
    const p = splitPlan([facing(0, 0), pocket()]);
    expect(p.layers[0]!.tool_id).toBe("EM12.70");
    expect(p.tool_changes).toBe(0);
    expect(p.change_seconds).toBe(0);
    expect(p.tools.map((t) => t.id)).toContain("EM12.70");
  });

  test("positive depth control: the same shape still counts its change", () => {
    const p = splitPlan([facing(1, 1), pocket()]);
    expect(p.tool_changes).toBe(1);
    expect(p.change_seconds).toBe(300);
  });

  test("hair depth 0.001 flies one level and still counts", () => {
    const p = splitPlan([facing(0.001, 0.001), pocket()]);
    expect(p.tool_changes).toBe(1);
    expect(p.change_seconds).toBe(300);
  });

  test("depth authority: est.depth_mm 0 over cut_depth 2 skips; absent est falls back to cut_depth 0", () => {
    expect(splitPlan([facing(0, 2), pocket()]).tool_changes).toBe(0);
    expect(splitPlan([facing(undefined, 0), pocket()]).tool_changes).toBe(0);
  });

  test("depth authority: est.depth_mm 2 over cut_depth 0 counts; absent est + cut_depth 2 counts", () => {
    expect(splitPlan([facing(2, 0), pocket()]).tool_changes).toBe(1);
    expect(splitPlan([facing(undefined, 2), pocket()]).tool_changes).toBe(1);
  });

  test("hostile negative depth is proven zero-move (zLevels empty) and skips", () => {
    expect(splitPlan([facing(-1, -1), pocket()]).tool_changes).toBe(0);
  });

  test("two zero-depth facings on different tools: every plan counts zero changes", () => {
    const f2: PlanInputLayer = {
      ...facing(0, 0),
      layer: "P02__FACING",
      part: "P02",
      est: { ...facing(0, 0).est, min_width_mm: 10, bbox_mm: [0, 0, 40, 10], area_mm2: 400, perimeter_mm: 100 },
    };
    for (const p of plansFor([facing(0, 0), f2, pocket()])) {
      expect(p.tool_changes).toBe(0);
      expect(p.change_seconds).toBe(0);
    }
  });
});
