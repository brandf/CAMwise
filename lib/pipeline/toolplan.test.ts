// V4.14 facing tests: the planner prices facing like a pocket
// (hard fit rule, _est_pocket), orders it first per part via
// the implicit facing dependency (toolplan.py OP_RANK +
// order_entries facing dep, 906-935), and the merged-stock
// fix-up re-derives each part's facing excess
// (multi_part.py:609-618 + 640-680).
//
// Run: bun test lib/pipeline/toolplan.test.ts (pure, no kernel).
import { describe, test, expect } from "bun:test";
import {
  fixFacingLayers,
  orderEntries,
  planTools,
  toolplanSettings,
  type FacingFixupLayer,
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
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 1 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const SETTINGS = toolplanSettings(CFG);

function layer(
  name: string,
  operation: FacingFixupLayer["operation"],
  part: string,
  cut: number,
  est: FacingFixupLayer["est"],
  extra?: Partial<FacingFixupLayer>,
): FacingFixupLayer {
  return {
    layer: name,
    operation,
    part,
    start_depth: 0,
    cut_depth: cut,
    segment_count: 1,
    est,
    ...extra,
  };
}

describe("facing cut order (B16 implicit dependency)", () => {
  test("a facing entry orders before every other entry of its part", () => {
    const entries = [
      { layer: "P01__POCKET_D1.50", operation: "pocket" },
      { layer: "P01__FACING", operation: "facing" },
      { layer: "P01__PROFILE_THRU", operation: "profile" },
    ];
    const [ordered] = orderEntries(entries, (e) => e.layer);
    expect(ordered.map((e) => e.layer)).toEqual([
      "P01__FACING",
      "P01__POCKET_D1.50",
      "P01__PROFILE_THRU",
    ]);
  });

  test("the facing dependency is per part, not across parts", () => {
    const entries = [
      { layer: "P02__POCKET_D1.50", operation: "pocket", part: "P02" },
      { layer: "P01__POCKET_D1.50", operation: "pocket", part: "P01" },
      { layer: "P02__FACING", operation: "facing", part: "P02" },
      { layer: "P01__FACING", operation: "facing", part: "P01" },
    ];
    const [ordered] = orderEntries(entries, (e) => e.layer, (e) => e.part);
    // Each part's pocket waits on its own facing; the two
    // facings rank 0, so each part's facing runs before its
    // pocket, and the tool-grouping walks P01's pair before
    // P02's (smallest group first, ties by name).
    expect(ordered.map((e) => e.layer)).toEqual([
      "P01__FACING",
      "P01__POCKET_D1.50",
      "P02__FACING",
      "P02__POCKET_D1.50",
    ]);
  });

  test("a missing facing layer adds nothing (subset is the user's choice)", () => {
    const entries = [
      { layer: "P01__POCKET_D1.50", operation: "pocket" },
      { layer: "P01__PROFILE_THRU", operation: "profile" },
    ];
    const [ordered, warnings] = orderEntries(entries, (e) => e.layer);
    expect(ordered.map((e) => e.layer)).toEqual(["P01__POCKET_D1.50", "P01__PROFILE_THRU"]);
    expect(warnings).toEqual([]);
  });
});

describe("fixFacingLayers (merged-stock fix-up)", () => {
  const parts = [
    { name: "P01_P01", z_top: 9.5 },
    { name: "P02_P02", z_top: 8.0 },
  ];
  const facingEst = {
    area_mm2: 1587,
    min_width_mm: 46,
    depth_mm: 0.5,
    perimeter_mm: 144.513,
    bbox_mm: [21.35, 21.35, 67.35, 67.35] as [number, number, number, number],
    loop_count: 1,
  };
  test("corrects the depths when the merged stock is thicker (P02 1.0 -> 2.0)", () => {
    const layers = [
      layer("P01_P01__FACING", "facing", "P01_P01", 0.5, { ...facingEst }, { floor_z: 9.5 }),
      layer("P02_P02__FACING", "facing", "P02_P02", 1.0, { ...facingEst, depth_mm: 1.0 }, { floor_z: 8.0 }),
      layer("P02_P02__PROFILE_THRU", "profile", "P02_P02", 8.0, { perimeter_mm: 144.513, depth_mm: 8.0 }),
    ];
    const out = fixFacingLayers(layers, parts, 10);
    expect(out.corrected).toEqual(["P02_P02__FACING"]);
    expect(out.added).toEqual([]);
    expect(out.dropped).toEqual([]);
    const p02 = layers.find((L) => L.layer === "P02_P02__FACING")!;
    expect(p02.cut_depth).toBe(2.0);
    expect(p02.depth_total).toBe(2.0);
    expect(p02.est.depth_mm).toBe(2.0);
    expect(p02.floor_z).toBe(8.0);
  });

  test("adds a facing layer from the profile est when the per-part stock had none", () => {
    const layers = [
      layer("P01_P01__PROFILE_THRU", "profile", "P01_P01", 8.0, {
        area_mm2: 1587,
        min_width_mm: 46,
        depth_mm: 8.0,
        perimeter_mm: 144.513,
        bbox_mm: [0, 0, 46, 46],
        loop_count: 1,
      }),
    ];
    const out = fixFacingLayers(layers, [{ name: "P01_P01", z_top: 8.0 }], 10);
    expect(out.added).toEqual(["P01_P01__FACING"]);
    const f = layers.find((L) => L.layer === "P01_P01__FACING")!;
    expect(f.operation).toBe("facing");
    expect(f.cut_depth).toBe(2.0);
    expect(f.floor_z).toBe(8.0);
    expect(f.depth_total).toBe(2.0);
    expect(f.est.min_width_mm).toBe(46);
    expect(f.est.depth_mm).toBe(2.0);
    expect(f.segment_count).toBe(1);
  });

  test("derives the width from the bbox when the profile est has no min_width", () => {
    const layers = [
      layer("P01_P01__PROFILE_THRU", "profile", "P01_P01", 8.0, {
        area_mm2: 1587,
        depth_mm: 8.0,
        perimeter_mm: 144.513,
        bbox_mm: [0, 0, 46, 46],
        loop_count: 1,
      }),
    ];
    const out = fixFacingLayers(layers, [{ name: "P01_P01", z_top: 8.0 }], 10);
    expect(out.added).toEqual(["P01_P01__FACING"]);
    const f = layers.find((L) => L.layer === "P01_P01__FACING")!;
    expect(f.est.min_width_mm).toBe(46);
    expect(f.est.loop_count).toBe(1);
  });

  test("drops a facing layer with no excess in the merged stock", () => {
    const layers = [
      layer("P01_P01__FACING", "facing", "P01_P01", 0.5, { ...facingEst }, { floor_z: 9.5 }),
      layer("P01_P01__PROFILE_THRU", "profile", "P01_P01", 9.5, { perimeter_mm: 144.513, depth_mm: 9.5 }),
    ];
    const out = fixFacingLayers(layers, [{ name: "P01_P01", z_top: 9.5 }], 9.5);
    expect(out.dropped).toEqual(["P01_P01__FACING"]);
    expect(layers.map((L) => L.layer)).toEqual(["P01_P01__PROFILE_THRU"]);
  });

  test("skips the add when the part has no profile layer to copy", () => {
    const layers: FacingFixupLayer[] = [];
    const out = fixFacingLayers(layers, [{ name: "P01_P01", z_top: 8.0 }], 10);
    expect(out).toEqual({ corrected: [], added: [], dropped: [] });
    expect(layers).toEqual([]);
  });
});

describe("planTools prices facing like a pocket", () => {
  test("§0D-shaped part: facing first, largest fitting endmill, pocket estimate", () => {
    const layers = [
      layer("P01_P01__FACING", "facing", "P01_P01", 0.5, {
        area_mm2: 1587,
        min_width_mm: 46,
        depth_mm: 0.5,
        perimeter_mm: 144.513,
        bbox_mm: [21.35, 21.35, 67.35, 67.35],
        loop_count: 1,
      }, { floor_z: 9.5 }),
      layer("P01_P01__PROFILE_THRU", "profile", "P01_P01", 9.5, {
        area_mm2: 1587,
        min_width_mm: 46,
        depth_mm: 9.5,
        perimeter_mm: 144.513,
        bbox_mm: [21.35, 21.35, 67.35, 67.35],
        loop_count: 1,
      }),
    ];
    const { plans, error } = planTools(layers, SETTINGS, { P01_P01: 46 }, { P01_P01: 9.5 });
    expect(error).toBeNull();
    expect(plans.length).toBeGreaterThan(0);
    const a = plans[0]!;
    expect(a.layers[0]!.layer).toBe("P01_P01__FACING");
    expect(a.layers[0]!.operation).toBe("facing");
    expect(a.layers[0]!.kind).toBe("endmill");
    expect(a.layers[0]!.tool_id).toBe("EM6.35");
    expect(a.layers[0]!.note).toBe("largest endmill that fits");
    expect(a.layers[0]!.seconds).toBeGreaterThan(0);
    expect(a.layers[a.layers.length - 1]!.operation).toBe("profile");
  });
});
