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
  entryPos,
  estPocket,
  facingStockTopMm,
  firstApproachCount,
  fixFacingLayers,
  formatToolPlanReport,
  makeEndmill,
  makeVBitPlanTool,
  makeBullNosePlanTool,
  manifestTxt,
  orderEntries,
  orderTravelMm,
  planTools,
  pricedTravelSeconds,
  ringFeedFactor,
  tallestLayeredPartZTop,
  toolplanSettings,
  traversedRingGaps,
  type AssignedEntry,
  type FacingFixupLayer,
  type PlanInputLayer,
  type ToolplanSettings,
} from "./toolplan.ts";
import { pocketNarrowestGap } from "./classify.ts";
import type { ToolplanConfig } from "../model/index.ts";
import { planTotalSeconds } from "../model/job.ts";
import type { ClassSeg, Pt } from "../geometry/index.ts";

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

  test("an appended facing carries the profile est's edgeYs (V4.16 facing-edgeYs)", () => {
    // The classifier emits edge_ys_mm on the profile est too, so
    // an appended facing prices its inset lines — copied, not
    // aliased (the ests are mutated elsewhere).
    const pest = {
      area_mm2: 1587,
      min_width_mm: 46,
      depth_mm: 8.0,
      perimeter_mm: 144.513,
      bbox_mm: [0, 0, 46, 46] as [number, number, number, number],
      loop_count: 1,
      edge_ys_mm: [10, 30],
    };
    const layers = [layer("P01_P01__PROFILE_THRU", "profile", "P01_P01", 8.0, pest)];
    const out = fixFacingLayers(layers, [{ name: "P01_P01", z_top: 8.0 }], 10);
    expect(out.added).toEqual(["P01_P01__FACING"]);
    const f = layers.find((L) => L.layer === "P01_P01__FACING")!;
    expect(f.est.edge_ys_mm).toEqual([10, 30]);
    expect(f.est.edge_ys_mm).not.toBe(pest.edge_ys_mm);
  });

  test("an appended facing carries the profile est's contour factors (V4.24 facing contour-shrink)", () => {
    // The classifier emits contour_sharp / contour_arcs on the
    // profile est too, so an appended facing prices the
    // generator's contour exactly — copied, not aliased (the ests
    // are mutated elsewhere). contour_sharp 0 is a valid value
    // (a rounded outline reads 0) and must still be copied: the
    // copy checks undefined, not truthiness.
    const pest = {
      area_mm2: 1587,
      min_width_mm: 46,
      depth_mm: 8.0,
      perimeter_mm: 144.513,
      bbox_mm: [0, 0, 46, 46] as [number, number, number, number],
      loop_count: 1,
      contour_sharp: 0,
      contour_arcs: [
        [1.571, 8],
        [1.571, 8],
      ] as [number, number][],
    };
    const layers = [layer("P01_P01__PROFILE_THRU", "profile", "P01_P01", 8.0, pest)];
    const out = fixFacingLayers(layers, [{ name: "P01_P01", z_top: 8.0 }], 10);
    expect(out.added).toEqual(["P01_P01__FACING"]);
    const f = layers.find((L) => L.layer === "P01_P01__FACING")!;
    expect(f.est.contour_sharp).toBe(0);
    expect(f.est.contour_arcs).toEqual([
      [1.571, 8],
      [1.571, 8],
    ]);
    expect(f.est.contour_arcs).not.toBe(pest.contour_arcs);
  });

  test("an appended facing carries the profile est's contour_arc_mouths (v426mouthclosedbite fix round)", () => {
    // Verifier AS §5.1 defect 2: the appended-facing copy
    // carried contour_arcs/notches/kink_joins_out but not
    // contour_arc_mouths, so an appended facing over-priced
    // a canonical mouth the profile est prices exactly.
    // Copied, not aliased, like the contour factors above.
    const pest = {
      area_mm2: 1587,
      min_width_mm: 46,
      depth_mm: 8.0,
      perimeter_mm: 144.513,
      bbox_mm: [0, 0, 46, 46] as [number, number, number, number],
      loop_count: 1,
      contour_arcs: [[-4.712, 5]] as [number, number][],
      contour_arc_mouths: [[-4.712, 5, 15]] as [number, number, number][],
    };
    const layers = [layer("P01_P01__PROFILE_THRU", "profile", "P01_P01", 8.0, pest)];
    const out = fixFacingLayers(layers, [{ name: "P01_P01", z_top: 8.0 }], 10);
    expect(out.added).toEqual(["P01_P01__FACING"]);
    const f = layers.find((L) => L.layer === "P01_P01__FACING")!;
    expect(f.est.contour_arc_mouths).toEqual([[-4.712, 5, 15]]);
    expect(f.est.contour_arc_mouths).not.toBe(pest.contour_arc_mouths);
  });

  test("an appended facing without contour factors prices the 2pi fallback", () => {
    // A profile predating the fields carries neither — the
    // appended facing must not gain them, so estFacing falls
    // back to 2π (the old price) instead of reading undefined.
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
    expect(f.est.contour_sharp).toBeUndefined();
    expect(f.est.contour_arcs).toBeUndefined();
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

  test("keeps a facing layer at depth 0 when the part top is the stock top (B7 M3)", () => {
    // The B7 stockTop IS the tallest cut part's top, so that
    // part's facing excess is 0 by construction — the layer is
    // kept at depth 0 (the generator emits a zero-move entry
    // and the validator cross-checks z_bottom = stockTop − 0),
    // not dropped.
    const layers = [
      layer("P01_P01__FACING", "facing", "P01_P01", 0.5, { ...facingEst }, { floor_z: 9.5 }),
      layer("P01_P01__PROFILE_THRU", "profile", "P01_P01", 9.5, { perimeter_mm: 144.513, depth_mm: 9.5 }),
    ];
    const out = fixFacingLayers(layers, [{ name: "P01_P01", z_top: 9.5 }], 9.5);
    expect(out.corrected).toEqual(["P01_P01__FACING"]);
    expect(out.dropped).toEqual([]);
    expect(layers.map((L) => L.layer)).toEqual(["P01_P01__FACING", "P01_P01__PROFILE_THRU"]);
    const f = layers.find((L) => L.layer === "P01_P01__FACING")!;
    expect(f.cut_depth).toBe(0);
    expect(f.depth_total).toBe(0);
    expect(f.est.depth_mm).toBe(0);
    expect(f.floor_z).toBe(9.5);
  });

  test("drops a facing layer when the part sits above the merged stock", () => {
    // Negative excess is impossible under the B7 stock rule
    // (the stock is the tallest layered part) — a data error;
    // the facing is dropped rather than emitted negative.
    const layers = [
      layer("P01_P01__FACING", "facing", "P01_P01", 0.5, { ...facingEst }, { floor_z: 9.5 }),
      layer("P01_P01__PROFILE_THRU", "profile", "P01_P01", 9.5, { perimeter_mm: 144.513, depth_mm: 9.5 }),
    ];
    const out = fixFacingLayers(layers, [{ name: "P01_P01", z_top: 9.5 }], 9.0);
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

describe("facingStockTopMm (B7 M3 — the plan prices facing from the B7 stockTop)", () => {
  const BARTOP_PARTS = [
    { name: "P07_P07", z_top: 276.814 },
    { name: "P17_P17", z_top: 101.6 },
  ];
  const BARTOP_LAYERS = [
    { layer: "P17_P17__FACING", part: "P17_P17" },
    { layer: "P17_P17__PROFILE_THRU", part: "P17_P17" },
  ];

  test("tallestLayeredPartZTop excludes a part with zero layers", () => {
    expect(tallestLayeredPartZTop(BARTOP_LAYERS, BARTOP_PARTS)).toBe(101.6);
  });

  test("tallestLayeredPartZTop names the part from the __ prefix when part is absent", () => {
    const layers = [{ layer: "P17_P17__PROFILE_THRU" }];
    expect(tallestLayeredPartZTop(layers, BARTOP_PARTS)).toBe(101.6);
  });

  test("tallestLayeredPartZTop is null when no part has a layer", () => {
    expect(tallestLayeredPartZTop([], BARTOP_PARTS)).toBeNull();
  });

  test("facingStockTopMm is the tallest cut part, never the suggestion (container)", () => {
    // The v25 API container job: suggested 10, tallest cut part
    // 9.5 — the plan must price facing from 9.5 (depths 0 / 1.5),
    // or the validator refuses the job.
    const layers = [
      { layer: "P01_P01__FACING", part: "P01_P01" },
      { layer: "P01_P01__PROFILE_THRU", part: "P01_P01" },
      { layer: "P02_P02__FACING", part: "P02_P02" },
      { layer: "P02_P02__PROFILE_THRU", part: "P02_P02" },
    ];
    const parts = [
      { name: "P01_P01", z_top: 9.5 },
      { name: "P02_P02", z_top: 8.0 },
    ];
    expect(facingStockTopMm(null, layers, parts)).toBe(9.5);
  });

  test("facingStockTopMm takes the explicit material when it is thicker", () => {
    expect(facingStockTopMm(150, BARTOP_LAYERS, BARTOP_PARTS)).toBe(150);
  });

  test("facingStockTopMm does not shrink below the tallest cut part", () => {
    expect(facingStockTopMm(25.4, BARTOP_LAYERS, BARTOP_PARTS)).toBe(101.6);
  });

  test("facingStockTopMm falls back to the tallest part when no part has a layer", () => {
    expect(facingStockTopMm(null, [], BARTOP_PARTS)).toBe(276.814);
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

// F11 config/planner surface: planTools carries the resolved cut
// direction onto every PlanLayer it emits — but only when the
// resolved config names one. Absent config emits NO key (absent =
// climb by default, the builders' `?? "climb"`), so a job without
// a configured cut direction keeps its plan byte-identical.
describe("planTools emits cut_direction (F11)", () => {
  function twoLayers() {
    return [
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
  }

  test("settings carrying cut_direction emit it on every plan layer", () => {
    const st = toolplanSettings(CFG, "conventional");
    const { plans, error } = planTools(twoLayers(), st, { P01_P01: 46 }, { P01_P01: 9.5 });
    expect(error).toBeNull();
    expect(plans.length).toBeGreaterThan(0);
    const a = plans[0]!;
    expect(a.layers.length).toBeGreaterThan(0);
    for (const l of a.layers) expect(l.cut_direction).toBe("conventional");
  });

  test("settings without cut_direction emit no cut_direction key", () => {
    const { plans, error } = planTools(twoLayers(), SETTINGS, { P01_P01: 46 }, { P01_P01: 9.5 });
    expect(error).toBeNull();
    expect(plans.length).toBeGreaterThan(0);
    for (const plan of plans) {
      for (const l of plan.layers) expect("cut_direction" in l).toBe(false);
    }
  });
});

// B24: cost-aware tool selection — a tool change costs its
// effective 300 s (120 s wall clock + the stop/swap/re-zero
// hassle, Brandon Nov 28, 2026), and a pocket whose narrowest
// spot is within max_overcut_mm_per_side (default 1.0 mm/side,
// capped at 0.25x the pocket width) of a tool already in the
// set is overcut with that tool instead of adding a smaller
// one. Port of test_b24_cost.py (main), with the lib's own
// numbers: the lib enumerates drill modes, so the magnet holes
// take the D2.25 drill (faster than boring with EM1.59) —
// Python's fixture forces the bore with owned_drills=set(),
// which the lib has no equivalent for.
describe("B24 cost-aware tool selection", () => {
  const B24_CFG: ToolplanConfig = {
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
    tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
    max_endmill_ratio: 1 / 6,
    max_endmill_floor_mm: 6.35,
  };

  // The real container's Bottom part (test_b24_cost.py
  // container_layers): a facing, the step pocket whose rib
  // annulus is 5.03 mm wide, a wide pocket, the 8x magnet
  // holes (blind, 2.25 mm), the profile. part_min_dim 46 mm,
  // so the tool-size cap is 7.67 mm.
  function containerLayers(): PlanInputLayer[] {
    return [
      { layer: "P01_FACING", operation: "facing", start_depth: 0, cut_depth: 0.5,
        est: { area_mm2: 2070.0, min_width_mm: 46.0, depth_mm: 0.5, perimeter_mm: 144.513, corner_radius_mm: null } },
      { layer: "P01_P01__POCKET_D1.50", operation: "pocket", start_depth: 1.5, cut_depth: 1.5,
        est: { area_mm2: 1587.0, min_width_mm: 5.03, depth_mm: 1.5, perimeter_mm: 144.513, corner_radius_mm: 23.0 } },
      { layer: "P01_P01__POCKET_D6.50_START1.50", operation: "pocket", start_depth: 1.5, cut_depth: 5.0,
        est: { area_mm2: 675.0, min_width_mm: 30.0, depth_mm: 5.0, perimeter_mm: 94.248, corner_radius_mm: 15.0 } },
      { layer: "P01_P01__DRILL_D2.25_D1.55_START1.50", operation: "drill", start_depth: 0, cut_depth: 1.55,
        diameter: 2.25, depends_on: "P01_FACING",
        est: { hole_dia_mm: 2.25, hole_count: 8 }, floor_z: 6.45 },
      { layer: "P01_P01__PROFILE_THRU", operation: "profile", start_depth: 0, cut_depth: 9.5,
        est: { perimeter_mm: 144.513, depth_mm: 9.5 } },
    ];
  }

  function planA(cfg: ToolplanConfig, partMinDim: number | null = 46.0) {
    const st = toolplanSettings(cfg);
    const result = planTools(containerLayers(), st, partMinDim);
    expect(result.error).toBeNull();
    expect(result.plans.length).toBeGreaterThan(0);
    return result.plans[0]!;
  }

  test("tool change costs 300 s by default", () => {
    const plan = planA(B24_CFG);
    expect(plan.tool_change_seconds).toBe(300);
    expect(plan.tool_changes).toBe(2);
    expect(plan.change_seconds).toBe(600);
    // V4.24 slice 5: the whole-level MRR prices the 0.5 mm
    // facing at one full level (was 0.167 levels, 9.5 s) and
    // the 1.5 mm pockets at one full level (was 0.5 levels):
    // facing 32.1 + D1.50 25.9 + D6.50 22.3 + drill 14.1 +
    // profile 28.0 = 122.5 (v426tabbedbottom: profile
    // 25.9 -> 28.0, tabbed-bottom verticals 7 x 3 mm /
    // plunge 10 = 2.1; measured fresh). V4.24 D33.00 moved D1.50 25.8 ->
    // 25.9: the bottom-traversal tail is now overcut-aware
    // (the step pocket overcuts 0.66 mm/side, so its ring 0
    // sits further out and is longer by shrink x 0.67 (the
    // 0.66 overcut + 0.01 centreline nudge)). The tool set
    // is unchanged.
    // v428adaptivedefault re-pin: 122.5 -> 124.7 (adaptive default ON pocket morph pricing).
    expect(plan.cutting_seconds).toBe(124.2); // ADc feed-up 124.7 -> 124.2
    expect(planTotalSeconds(plan)).toBe(724.2); // ADc feed-up (ADb 724.7)
    expect(plan.tools.map((t) => t.id)).toEqual(["EM6.35", "D2.25"]);
  });

  test("change cost is configurable", () => {
    const plan120 = planA({ ...B24_CFG, tool_change_seconds: 120 });
    expect(plan120.tool_change_seconds).toBe(120);
    expect(plan120.change_seconds).toBe(240);
    expect(planTotalSeconds(plan120)).toBe(364.2); // ADc feed-up (ADb 364.7)
    // 0 disables the change cost entirely (the overcut still
    // applies — it is a time saving, not a cost).
    const plan0 = planA({ ...B24_CFG, tool_change_seconds: 0 });
    expect(planTotalSeconds(plan0)).toBe(124.2); // ADc feed-up (ADb 124.7)
  });

  test("step pocket overcuts with the 1/4 in tool (0.66 mm/side)", () => {
    const plan = planA(B24_CFG);
    const step = plan.layers.find((e) => e.layer === "P01_P01__POCKET_D1.50")!;
    expect(step.tool_id).toBe("EM6.35");
    // (6.35 - 5.03) / 2 = 0.66 mm per side.
    expect(Math.abs(step.overcut_mm_per_side - 0.66)).toBeLessThan(0.005);
    expect(step.note).toContain("overcut");
    expect(plan.overcuts.length).toBe(1);
    const oc = plan.overcuts[0]!;
    expect(oc.layer).toBe("P01_P01__POCKET_D1.50");
    expect(oc.tool_id).toBe("EM6.35");
    expect(Math.abs(oc.overcut_mm_per_side - 0.66)).toBeLessThan(0.005);
    expect(Math.abs(oc.min_width_mm - 5.03)).toBeLessThan(0.005);
  });

  test("overcut reported in report + manifest", () => {
    const plan = planA(B24_CFG);
    const report = formatToolPlanReport({ plans: [plan], error: null }).join("\n");
    expect(report.toLowerCase()).toContain("overcut");
    expect(report).toContain("0.66");
    expect(report).toContain("300 s/change");
    const st = toolplanSettings(B24_CFG);
    const manifest = manifestTxt(plan, containerLayers(), "x.dxf", st);
    expect(manifest.toLowerCase()).toContain("overcut");
    expect(manifest).toContain("300 s/change");
  });

  test("overcut threshold is respected (0.5 / 0)", () => {
    // 0.5 mm/side does not admit the 0.66 mm/side overcut: the
    // step pocket goes back to the 1/8 in tool and nothing
    // overcuts.
    const plan05 = planA({ ...B24_CFG, max_overcut_mm_per_side: 0.5 });
    const step05 = plan05.layers.find((e) => e.layer === "P01_P01__POCKET_D1.50")!;
    expect(step05.tool_id).toBe("EM3.17");
    expect(plan05.overcuts).toEqual([]);
    // 0 disables overcutting entirely.
    const plan0 = planA({ ...B24_CFG, max_overcut_mm_per_side: 0 });
    const step0 = plan0.layers.find((e) => e.layer === "P01_P01__POCKET_D1.50")!;
    expect(step0.tool_id).toBe("EM3.17");
    expect(plan0.overcuts).toEqual([]);
  });

  test("no plan overcuts beyond the threshold", () => {
    const st = toolplanSettings(B24_CFG);
    const result = planTools(containerLayers(), st, 46.0);
    expect(result.plans.length).toBeGreaterThan(0);
    for (const p of result.plans) {
      for (const oc of p.overcuts) {
        expect(oc.overcut_mm_per_side).toBeLessThanOrEqual(1.0 + 1e-9);
      }
    }
  });

  test("3-endmill plan wins when it pays", () => {
    // Three pockets at three scales: a huge wide one (wants the
    // 1/2 in tool), a medium one 4.0 mm wide (wants the 3/16 in
    // tool — the 1/4 in tool overcuts it by 1.18 mm/side, over
    // the threshold), a narrow one 1.0 mm wide (wants the 0.5 mm
    // tool — the 1 mm tool fails clearance and the 1/16 in tool
    // overcuts 0.30 mm/side, over the relative cap 0.25).
    const layers: PlanInputLayer[] = [
      { layer: "A_POCKET", operation: "pocket", start_depth: 0, cut_depth: 10,
        est: { area_mm2: 100000.0, min_width_mm: 40.0, depth_mm: 10.0, perimeter_mm: 1200.0, corner_radius_mm: null } },
      { layer: "B_POCKET", operation: "pocket", start_depth: 0, cut_depth: 5,
        est: { area_mm2: 50000.0, min_width_mm: 4.0, depth_mm: 5.0, perimeter_mm: 800.0, corner_radius_mm: null } },
      { layer: "C_POCKET", operation: "pocket", start_depth: 0, cut_depth: 2,
        est: { area_mm2: 500.0, min_width_mm: 1.0, depth_mm: 2.0, perimeter_mm: 100.0, corner_radius_mm: null } },
    ];
    // max_plans 200 so the ranking keeps 2-endmill plans for the
    // comparison (the default 3 would be all 3-endmill plans).
    const st = toolplanSettings({ ...B24_CFG, max_plans: 200 });
    const result = planTools(layers, st, null);
    expect(result.error).toBeNull();
    expect(result.plans.length).toBeGreaterThan(0);
    const plan = result.plans[0]!;
    expect(new Set(plan.tools.map((t) => t.id))).toEqual(new Set(["EM12.70", "EM4.76", "EM0.50"]));
    expect(plan.tool_changes).toBe(2);
    expect(result.plans.length).toBeGreaterThanOrEqual(2);
    // The best 2-endmill plan is far slower: the cap is the
    // ranking, not a hard limit.
    const two = result.plans.filter((p) => p.tools.length === 2);
    expect(two.length).toBeGreaterThan(0);
    const bestTwo = Math.min(...two.map((p) => planTotalSeconds(p)));
    expect(planTotalSeconds(plan)).toBeLessThan(bestTwo - 300);
  });

  test("profile cap binds profiles, not pockets", () => {
    // B24 kookabus fix: the layout is packed for the pre-plan's
    // profile tools, so the final plan's profile tools must not
    // exceed them (else the BRA-16 spacing re-check fails the
    // run). profileCaps caps PROFILE layers only: the pocket may
    // still use the big tool.
    const layers: PlanInputLayer[] = [
      { layer: "P01_P01__POCKET", operation: "pocket", start_depth: 0, cut_depth: 10,
        est: { area_mm2: 100000.0, min_width_mm: 40.0, depth_mm: 10.0, perimeter_mm: 1200.0, corner_radius_mm: null } },
      { layer: "P01_P01__PROFILE_THRU", operation: "profile", start_depth: 0, cut_depth: 10,
        est: { perimeter_mm: 1200.0, depth_mm: 10.0 } },
    ];
    const st = toolplanSettings(B24_CFG);
    // Control: no cap — the single 1/2 in tool does everything.
    const control = planTools(layers, st, 200.0);
    expect(control.error).toBeNull();
    expect(control.plans[0]!.tools.map((t) => t.id)).toEqual(["EM12.70"]);
    expect(control.plans[0]!.layers.find((e) => e.operation === "profile")!.tool_id).toBe("EM12.70");
    // Capped at the packed 4.76 mm: the profile drops to the
    // 3/16 in tool while the pocket keeps the 1/2 in tool. (The
    // cap is the exact 3/16 in diameter, 4.7625 mm — the 4.76 in
    // the log is the 2-decimal display; a rounded 4.76 would
    // exclude the 4.7625 tool by 0.0025 mm.)
    const capped = planTools(layers, st, 200.0, null, { "P01_P01": 4.7625 });
    expect(capped.error).toBeNull();
    const plan = capped.plans[0]!;
    expect(new Set(plan.tools.map((t) => t.id))).toEqual(new Set(["EM12.70", "EM4.76"]));
    expect(plan.layers.find((e) => e.operation === "profile")!.tool_id).toBe("EM4.76");
    expect(plan.layers.find((e) => e.operation === "pocket")!.tool_id).toBe("EM12.70");
    // No ranked plan's profile tool exceeds the cap.
    const allowed = new Set(["EM4.76", "EM3.17", "EM1.59", "EM1.00", "EM0.80", "EM0.50"]);
    for (const p of capped.plans) {
      for (const e of p.layers) {
        if (e.operation === "profile") expect(allowed.has(e.tool_id)).toBe(true);
      }
    }
  });

  test("facing keeps the hard fit rule (no overcut)", () => {
    // A facing layer narrower than the smallest fitting tool in
    // the set must NOT take an overcut tool — its width is the
    // part outline, so an overcut would cut outside the part.
    // The fixture's facing is 46 mm wide; force the issue with a
    // 5.03 mm facing (same width as the step pocket) in a set
    // that only holds the 1/4 in tool: the pocket overcuts, the
    // facing fails the plan (no tool fits it).
    const layers: PlanInputLayer[] = [
      { layer: "P01_FACING", operation: "facing", start_depth: 0, cut_depth: 0.5,
        est: { area_mm2: 100.0, min_width_mm: 5.03, depth_mm: 0.5, perimeter_mm: 40.0, corner_radius_mm: null } },
      { layer: "P01_POCKET", operation: "pocket", start_depth: 0, cut_depth: 1.5,
        est: { area_mm2: 100.0, min_width_mm: 5.03, depth_mm: 1.5, perimeter_mm: 40.0, corner_radius_mm: null } },
    ];
    const st = toolplanSettings({ ...B24_CFG, standard_endmills_in: [0.25], standard_endmills_mm: [] });
    const result = planTools(layers, st, null);
    // No plan: the facing cannot take the 6.35 mm tool even
    // though the pocket could overcut with it.
    expect(result.plans).toEqual([]);
    expect(result.error).toContain("P01_FACING");
  });
});

describe("B24 narrowest gap (pocketNarrowestGap)", () => {
  function line(x1: number, y1: number, x2: number, y2: number): ClassSeg {
    return { kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } };
  }
  function poly(pts: [number, number][]): Pt[] {
    return pts.map(([x, y]) => ({ x, y }));
  }

  test("finds the D35.00 tab (1.5 mm), not the bbox width", () => {
    // The Kookabus P03 D35.00 outline, from the job DXF (8 lines):
    // 6 x 3.5 mm by bbox, but a 1.5 mm tab hangs off the bottom edge.
    const segs = [
      line(329.813, 69.563, 331.013, 69.563),
      line(331.013, 69.563, 331.013, 68.063),
      line(331.013, 68.063, 332.513, 68.063),
      line(332.513, 68.063, 332.513, 69.563),
      line(332.513, 69.563, 335.813, 69.563),
      line(335.813, 69.563, 335.813, 71.563),
      line(335.813, 71.563, 329.813, 71.563),
      line(329.813, 71.563, 329.813, 69.563),
    ];
    const p = poly([[329.813, 69.563], [331.013, 69.563], [331.013, 68.063], [332.513, 68.063],
      [332.513, 69.563], [335.813, 69.563], [335.813, 71.563], [329.813, 71.563]]);
    const gap = pocketNarrowestGap(segs, p);
    expect(gap).not.toBeNull();
    expect(Math.abs(gap! - 1.5)).toBeLessThan(1e-9);
  });

  test("plain rectangle reports its bbox width", () => {
    const segs = [
      line(0, 0, 6, 0), line(6, 0, 6, 3.5), line(6, 3.5, 0, 3.5), line(0, 3.5, 0, 0),
    ];
    const gap = pocketNarrowestGap(segs, poly([[0, 0], [6, 0], [6, 3.5], [0, 3.5]]));
    expect(gap).not.toBeNull();
    expect(Math.abs(gap! - 3.5)).toBeLessThan(1e-9);
  });

  test("arcs only (circular pocket) report null", () => {
    const segs: ClassSeg[] = [{ kind: "arc", c: { x: 0, y: 0 }, r: 5, a0: 0, a1: 6.283 }];
    expect(pocketNarrowestGap(segs, poly([[0, 0], [6, 0], [6, 3.5], [0, 3.5]]))).toBeNull();
  });

  test("a 0.3 mm tab is a notch, not a passage (reports the main body)", () => {
    // Same shape as D35.00 but with a 0.3 mm tab: the answer is
    // the main body's 2.0 mm, not the tab — a gap narrower than
    // 1/3 mm cannot be cut by any standard tool, so the generator
    // fills it.
    const segs = [
      line(0, 1, 2.85, 1), line(2.85, 1, 2.85, 0), line(2.85, 0, 3.15, 0),
      line(3.15, 0, 3.15, 1), line(3.15, 1, 6, 1), line(6, 1, 6, 3),
      line(6, 3, 0, 3), line(0, 3, 0, 1),
    ];
    const p = poly([[0, 1], [2.85, 1], [2.85, 0], [3.15, 0], [3.15, 1], [6, 1], [6, 3], [0, 3]]);
    const gap = pocketNarrowestGap(segs, p);
    expect(gap).not.toBeNull();
    expect(Math.abs(gap! - 2.0)).toBeLessThan(1e-9);
  });
});

// V4.16 slice B: the planner wires V-carve layers — a plan layer
// with operation "vcarve" takes its V-bit from the layer's est
// (angle + diameter), and orders after pocket, before profile.
// The generator dispatch (toolpathsEnvelope's vcarve arm) has no
// unit test here — it needs a full job dir, so the fixture slice
// exercises it end-to-end instead.
describe("planTools wires vcarve layers (V4.16 slice B)", () => {
  const vcarveLayer = (extra?: Partial<FacingFixupLayer>) =>
    layer("P01_P01__VCARVE_D6", "vcarve", "P01_P01", 6, {
      area_mm2: 1200,
      min_width_mm: 20,
      depth_mm: 6,
      perimeter_mm: 200,
      bbox_mm: [0, 0, 40, 60],
      loop_count: 1,
      vbit_angle_deg: 90,
      vbit_dia_mm: 12,
    }, extra);

  test("makeVBitPlanTool names the bit VB{angle}-{dia}", () => {
    const tool = makeVBitPlanTool(90, 6.35, SETTINGS);
    expect(tool.id).toBe("VB90-6.35");
    expect(tool.kind).toBe("v-bit");
    expect(tool.dia_mm).toBe(6.35);
    expect(tool.angle_deg).toBe(90);
  });

  test("a vcarve layer plans with its V-bit and a positive estimate", () => {
    const { plans, error } = planTools([vcarveLayer()], SETTINGS, { P01_P01: 46 }, { P01_P01: 12 });
    expect(error).toBeNull();
    expect(plans.length).toBeGreaterThan(0);
    const a = plans[0]!;
    expect(a.layers.length).toBe(1);
    expect(a.layers[0]!.operation).toBe("vcarve");
    expect(a.layers[0]!.kind).toBe("v-bit");
    expect(a.layers[0]!.tool_id).toBe("VB90-12.00");
    expect(a.tools.map((t) => t.id)).toEqual(["VB90-12.00"]);
    // Wide layer (min_width 20 >= dia 12): the estimate prices the
    // flat clearing too — perimeter/feed (200/30) plus flat area
    // over the ridge step (1200/(0.1*30)) = 406.7 s.
    expect(a.layers[0]!.seconds).toBeCloseTo(406.7, 0);
  });

  test("a vcarve layer without a bit refuses the plan with a named reason", () => {
    const noAngle = vcarveLayer();
    delete (noAngle.est as Record<string, unknown>).vbit_angle_deg;
    const { plans, error } = planTools([noAngle], SETTINGS, { P01_P01: 46 }, { P01_P01: 12 });
    expect(plans).toEqual([]);
    expect(error).toContain("P01_P01__VCARVE_D6");
    expect(error).toContain("vbit_angle_deg");
  });

  test("vcarve orders after pocket, before profile", () => {
    const layers = [
      layer("P01_P01__PROFILE_THRU", "profile", "P01_P01", 12, {
        area_mm2: 1587, min_width_mm: 46, depth_mm: 12, perimeter_mm: 144.513, bbox_mm: [0, 0, 46, 46], loop_count: 1,
      }),
      vcarveLayer(),
      layer("P01_P01__POCKET_D1.50", "pocket", "P01_P01", 1.5, {
        area_mm2: 800, min_width_mm: 20, depth_mm: 1.5, perimeter_mm: 120, bbox_mm: [0, 0, 40, 40], loop_count: 1,
      }),
    ];
    const { plans, error } = planTools(layers, SETTINGS, { P01_P01: 46 }, { P01_P01: 12 });
    expect(error).toBeNull();
    expect(plans.length).toBeGreaterThan(0);
    expect(plans[0]!.layers.map((l) => l.operation)).toEqual(["pocket", "vcarve", "profile"]);
  });
});

describe("bull-nose finish for a floor fillet (V4.17)", () => {
  // One 40x40x5 pocket, round plan outline (corner_radius_mm
  // null, so the plan-corner finish variant does not fire) on a
  // big part (cap 40 mm) — the pocket tool is EM12.70.
  function filletedPocket(rc: number | null, corner: number | null = null, depth = 5): PlanInputLayer {
    const est: PlanInputLayer["est"] = {
      area_mm2: 1600.0,
      min_width_mm: 40.0,
      depth_mm: depth,
      perimeter_mm: 160.0,
      corner_radius_mm: corner,
    };
    if (rc !== null) est.floor_fillet_radius_mm = rc;
    return { layer: "P01__POCKET_D5.00", operation: "pocket", start_depth: 0, cut_depth: depth, est };
  }

  test("a filleted pocket gets a rough + bull-nose finish in every plan", () => {
    const { plans, error } = planTools([filletedPocket(2)], SETTINGS, 240.0);
    expect(error).toBeNull();
    expect(plans.length).toBeGreaterThan(0);
    const plan = plans[0]!;
    const entries = plan.layers.filter((e) => e.layer === "P01__POCKET_D5.00");
    expect(entries.map((e) => e.kind)).toEqual(["rough", "finish"]);
    const [rough, finish] = entries as [typeof entries[0], typeof entries[1]];
    expect(rough!.tool_id).toBe("EM12.70");
    expect(rough!.allowance_mm).toBe(0.5);
    expect(finish!.tool_id).toBe("BR12.70R2.00");
    expect(finish!.allowance_mm).toBe(0.0);
    expect(finish!.note).toContain("floor fillet");
    const bn = plan.tools.find((t) => t.id === "BR12.70R2.00")!;
    expect(bn.kind).toBe("bull-nose");
    expect(bn.dia_mm).toBe(12.7);
    expect(bn.corner_radius_mm).toBe(2);
    expect(plan.tools.map((t) => t.id)).toEqual(["EM12.70", "BR12.70R2.00"]);
    expect(plan.tool_changes).toBe(1);
  });

  test("no fillet, no bull-nose", () => {
    const { plans, error } = planTools([filletedPocket(null)], SETTINGS, 240.0);
    expect(error).toBeNull();
    expect(plans.length).toBeGreaterThan(0);
    for (const plan of plans) {
      expect(plan.tools.some((t) => t.kind === "bull-nose")).toBe(false);
    }
    const plan = plans[0]!;
    const entries = plan.layers.filter((e) => e.layer === "P01__POCKET_D5.00");
    expect(entries.map((e) => e.kind)).toEqual(["endmill"]);
  });

  test("a fillet at/above the tool radius falls back flat with a note", () => {
    // Depth 10: rc 8 must be plausible (<= depth span,
    // v426toolplanfloorflat) yet above the EM12.70 radius —
    // rc 8 on the depth-5 pocket is an impossible solid and
    // now reads as absent (toolplan_floor_flat_guard.test.ts).
    const { plans, error } = planTools([filletedPocket(8, null, 10)], SETTINGS, 240.0);
    expect(error).toBeNull();
    expect(plans.length).toBeGreaterThan(0);
    const plan = plans[0]!;
    expect(plan.tools.some((t) => t.kind === "bull-nose")).toBe(false);
    const entry = plan.layers.find((e) => e.layer === "P01__POCKET_D5.00")!;
    expect(entry.kind).toBe("endmill");
    expect(entry.note).toContain("NOT cut");
  });

  test("the plan-corner finish variant does not re-split a bull-nose pair", () => {
    // Sharp plan corners (0.0) would normally earn a smaller
    // flat finish — the filleted pocket keeps its bull-nose
    // finish instead, and takes no third pass. Since
    // v427sharpplanthirdpass ranking prices the tool change,
    // the chosen plan is the smaller EM4.76 + BR4.76R2.00
    // pair that reaches the sharp corners directly, not the
    // larger EM12.70 + BR12.70R2.00 pair (which now carries
    // an explicit smaller bull-nose third pass instead).
    const { plans, error } = planTools([filletedPocket(2, 0.0)], SETTINGS, 240.0);
    expect(error).toBeNull();
    const plan = plans[0]!;
    const entries = plan.layers.filter((e) => e.layer === "P01__POCKET_D5.00");
    expect(entries.map((e) => e.kind)).toEqual(["rough", "finish"]);
    expect(entries.map((e) => e.tool_id).sort()).toEqual(["BR4.76R2.00", "EM4.76"]);
  });

  test("hostile: sharp corners add no third pass to the chosen bull-nose pair", () => {
    // The no-re-split pin above must discriminate: the chosen
    // smaller pair takes exactly two entries and one tool
    // change with a bull-nose (not flat) finish, while a
    // larger-pair alternate still carries the explicit
    // BR4.76R2.00 third pass — so the chosen plan avoids the
    // re-split by tool choice, not because the third-pass
    // mechanism stopped firing.
    const { plans, error } = planTools([filletedPocket(2, 0.0)], SETTINGS, 240.0);
    expect(error).toBeNull();
    const plan = plans[0]!;
    const entries = plan.layers.filter((e) => e.layer === "P01__POCKET_D5.00");
    expect(entries.length).toBe(2);
    expect(entries.map((e) => e.kind)).toEqual(["rough", "finish"]);
    expect(plan.tool_changes).toBe(1);
    const finishTool = plan.tools.find((t) => t.id === entries[1]!.tool_id)!;
    expect(finishTool.kind).toBe("bull-nose");
    const largerAlternate = plans.slice(1).find((p) =>
      p.layers.some((e) => e.tool_id === "BR12.70R2.00"),
    )!;
    expect(largerAlternate).toBeDefined();
    const altEntries = largerAlternate.layers.filter(
      (e) => e.layer === "P01__POCKET_D5.00",
    );
    expect(altEntries.map((e) => e.kind)).toEqual(["rough", "finish", "finish"]);
    expect(altEntries[2]!.tool_id).toBe("BR4.76R2.00");
  });

  test("makeBullNosePlanTool ids and guards", () => {
    const tool = makeBullNosePlanTool(12.7, 2, SETTINGS);
    expect(tool.id).toBe("BR12.70R2.00");
    expect(tool.kind).toBe("bull-nose");
    expect(tool.dia_mm).toBe(12.7);
    expect(tool.corner_radius_mm).toBe(2);
    expect(tool.name).toContain("Bull-Nose");
    expect(tool.name).toContain("R2.00");
    expect(() => makeBullNosePlanTool(12.7, 6.35, SETTINGS)).toThrow(/corner radius/);
    expect(() => makeBullNosePlanTool(12.7, 0, SETTINGS)).toThrow(/corner radius/);
  });

  test("the bull-nose shows stepover in the report, not peck drilling", () => {
    const { plans } = planTools([filletedPocket(2)], SETTINGS, 240.0);
    const report = formatToolPlanReport({ plans: [plans[0]!], error: null }).join("\n");
    expect(report).toContain("Bull-Nose");
    expect(report).not.toContain("peck drilling");
    expect(report).toContain("stepover");
  });
});

describe("approach span (V4.23, finding-6 (n) port)", () => {
  // Kookabus P01_P01__POCKET_D21.20 as classified — a 1.8 mm
  // slot, perim 45.2, area 37.31, shrink 8.0, depth 21.2 in 85
  // passes, EM0.50 (feed 8, plunge 2.67, stepdown 0.25,
  // stepover 0.2), loop_count 1, part top 21.8 with the max part
  // top 100 (P03 on edge) so the clearance gap is 83.2 mm.
  // Hand-computed (V3 test_d2120_level_span_priced mirror, V4
  // numbers): slot_r = 37.31/(45.2x0.9) = 0.917, so the slot
  // branch; rings = floor((0.9-0.25)/0.2)+1 = 4, lens with the
  // classifier shrink 8.0: 43.2/41.6/40.0/38.4, cut = 163.2x85/8
  // = 1734.00 s; inter-ring feeds 3 x 0.2 x sqrt(2) x 85/8 =
  // 9.0155 s (factor sqrt(2) — the classifier emits
  // corner_angles_deg [90, 90, 90, 90] since V4.24 slice 1, and
  // the all-lines check passes: 4 x 2*tan(45deg) = 8.0 =
  // shrink); plunge (85x83.2 + 0.25x3570)/2.67 = 2982.9588 s;
  // vertical retracts (7072+913.7)/50 = 159.714 s; approaches
  // 0.20 s (level 0 nominal 10 mm) + 84 x 0.8485/50 = 1.4255 s
  // (levels 1+ span 3 x 0.2 x sqrt(2) = 0.8485 mm); ring0
  // (45.2-8x0.25)/8 = 5.4 s. Total 4892.7139 s against V4
  // motion 4898.5270 s (gap -5.81 s — NOT within the +/-2 s
  // bar, and the reason is named, not hidden: the level-0
  // inter-op entry rapid is 300.272 mm = 6.005 s vs the
  // nominal 10 mm = 0.2 s (-5.8 s, E3's domain — the layer
  // estimator cannot see the previous operation's end). Net
  // of that known residual the layer-estimator gap is ~0 s.
  // The pin discriminates the span: without it (and without
  // the shrink port and the feed term — the pre-fix value) the
  // total is 4939.20 s; with the span charged twice on levels
  // 1+ it would be 4891.2884 s; with the span on level 0 too
  // (the inter-op approach is E3's, not the span's) it would
  // be 4892.5309 s.
  const D2120_MOTION = 4898.5270;
  function d2120Layer(): PlanInputLayer {
    return {
      layer: "P01_P01__POCKET_D21.20",
      part: "P01_P01",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 21.2,
      floor_z: 0.6,
      est: {
        area_mm2: 37.31,
        perimeter_mm: 45.2,
        min_width_mm: 1.8,
        depth_mm: 21.2,
        corner_radius_mm: 0,
        bbox_mm: [33.9, 75.05, 35.7, 95.85],
        shrink: 8.0,
        // V4.24: the classifier emits the four 90-degree
        // corners, so the ring-feed factor is sqrt(2) (the
        // all-lines check passes: 4 x 2*tan(45deg) = 8.0).
        corner_angles_deg: [90, 90, 90, 90],
        loop_count: 1,
        notches: [],
      },
    };
  }
  function d2120Settings() {
    // Conventional estimator pin: adaptive default ON since
    // v428adaptivedefault would price the morph (x1.1) here.
    const st = toolplanSettings({ ...CFG, adaptive_clearing: false });
    st._part_z_top = { P01_P01: 21.8, P02_P02: 11.9, P03_P03: 100 };
    return st;
  }

  test("D21.20 absolute pin (span + shrink + feed, factor sqrt(2))", () => {
    const got = estPocket(d2120Layer(), makeEndmill(0.5, d2120Settings()), d2120Settings());
    // v426ramphoriz: slot ring-0 ramp at 3D length (+0.0077).
    expect(got).toBeCloseTo(4892.7216, 2);
    // Gap against V4 motion, with the known residual named in
    // the comment above: -5.8 s level-0 inter-op entry (E3).
    expect(got - D2120_MOTION).toBeCloseTo(-5.8054, 2);
    expect(Math.abs(got - 4939.20)).toBeGreaterThan(2.0);
    expect(Math.abs(got - 4891.2884)).toBeGreaterThan(0.05);
    expect(Math.abs(got - 4892.5309)).toBeGreaterThan(0.05);
  });

  // D21.20 on the LIVE plan's tool (EM1.00, V4.24 slot residuals):
  // the slot branch counts rings = floor((minWidth/2 - toolR)/stepover)+1
  // = floor(1.0)+1 = 2, but ring 1 sits at offset 0.9 = minWidth/2
  // exactly — the loop has collapsed to a zero-width segment and
  // offsetLoop returns null, so pocketRings stops after ring 0 and
  // the generator traverses ONE ring (41.2 mm/level). The estimator
  // charges the degenerate ring's Steiner length (38.0 mm x 43 levels
  // / 8 = 204.25 s) plus its feed term (3.04 s) and span (0.48 s),
  // over-pricing the cut by 207.29 s. Post-fix the ring count is
  // ceil((minWidth/2 - toolR)/stepover) = 1 and the total is 1816.85
  // (1816.83 + slot ring-0 3D ramp 0.016, v426ramphoriz).
  // Motion total 1819.39 s; the remaining -2.54 s is the level-0
  // inter-op entry rapid (E3's domain — same story as the -5.8 s
  // residual in the EM0.50 pin above).
  test("D21.20 on EM1.00: no degenerate ring at the collapse point", () => {
    const got = estPocket(d2120Layer(), makeEndmill(1.0, d2120Settings()), d2120Settings());
    expect(got).toBeCloseTo(1816.85, 2);
    expect(got - 1819.39).toBeCloseTo(-2.54, 1);
    // Discrimination: the pre-fix value counts the degenerate ring.
    expect(Math.abs(got - 2024.6)).toBeGreaterThan(2.0);
  });

  test("ringFeedFactor: 1.0 without angles, sqrt(2) for 90-degree first corners", () => {
    const plain = d2120Layer();
    delete plain.est.corner_angles_deg;
    expect(ringFeedFactor(plain)).toBe(1.0);
    expect(ringFeedFactor(d2120Layer())).toBeCloseTo(Math.SQRT2, 10);
    // Arc loop: the all-lines check fails (sum 2*tan(45deg) =
    // 8.0 vs shrink 2*pi), so the factor falls back to 1.0.
    const arced = d2120Layer();
    arced.est.corner_angles_deg = [90, 90, 90, 90];
    arced.est.shrink = 2 * Math.PI;
    expect(ringFeedFactor(arced)).toBe(1.0);
  });

  test("traversedRingGaps: every ring is traversed (V4.24 slice 5)", () => {
    // V4's generator traverses EVERY ring — there is no
    // finding-13 drop in V4 — so every gap is 1. (V4.23 pinned
    // the V3 drop pattern [2, 1] / [2, 2]; that pattern was a
    // false model of V4's generator and is removed. The sums
    // are unchanged — the gaps telescope to n-1 either way —
    // so no priced number moves on this change alone.)
    expect(traversedRingGaps(4, 0.2, 0.25)).toEqual([1, 1, 1]);
    expect(traversedRingGaps(5, 5.08, 6.35)).toEqual([1, 1, 1, 1]);
    expect(traversedRingGaps(2, 0.32, 0.4)).toEqual([1]);
    expect(traversedRingGaps(3, 0.4, 0.4)).toEqual([1, 1]);
    // The gaps telescope: the sum is always n-1, so the span
    // and the feed depend only on the ring count.
    for (const n of [2, 3, 4, 5, 8]) {
      expect(traversedRingGaps(n, 0.2, 0.25).reduce((a, b) => a + b, 0)).toBe(n - 1);
    }
  });

  // Container P01_P01__POCKET_D6.00 as classified — a Ø60
  // circle, area 2700, perim 188.496, shrink 6.283 (V4.24
  // slice 6: the classifier returns exactly 2*pi for the
  // fully-curved loop; was 6.431, the per-vertex sum), depth 6
  // in 2 passes, EM12.70 (feed 30, plunge 10, stepdown 3,
  // stepover 5.08), loop_count 1. Else branch (slot_r 0.477):
  // the ring-cap (V4.24 slice 5) prices the cut as the FULL
  // ring sum, not the MRR: cut min(35.4331, 28.2546) = 28.2546
  // + inter-ring feed 1.3547 + plunge 1.3 + rapids 0.9864
  // (0.78 nominal + the 20.32 mm span on level 1, 4 x 5.08 x
  // 1.0, instead of 10/50) + ring0 tail 4.9533 = 36.8489 s.
  // The slice-6 move (+0.8458) decomposes exactly: fullT
  // +0.8145 (longer rings under 2*pi) and the ring0 tail
  // +0.0313.
  // The kept-ring sum is NOT applied: V4's generator
  // traverses all 5 rings (kept would be 16.46 s — the
  // finding-13 drop does not exist in V4), and the motion cut
  // is 34.56 s, i.e. the full ring sum + tail + feed, not the
  // kept sum. The feed term belongs here now that the cut is
  // a ring traversal: the generator feeds between the ring
  // starts at feed, and the MRR no longer wins the min.
  function d6Layer(): PlanInputLayer {
    return {
      layer: "P01_P01__POCKET_D6.00",
      part: "P01_P01",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 6.0,
      est: {
        area_mm2: 2700,
        perimeter_mm: 188.496,
        min_width_mm: 60,
        depth_mm: 6.0,
        corner_radius_mm: 0,
        bbox_mm: [0, 0, 60, 60],
        shrink: 6.283,
        // V4.24: a lone circle has no corners — the classifier
        // emits [], so the factor stays 1.0.
        corner_angles_deg: [],
        loop_count: 1,
        notches: [],
      },
    };
  }
  function d6Settings() {
    const st = toolplanSettings({ ...CFG, adaptive_clearing: false });
    st._part_z_top = { P01_P01: 9.5, P02_P02: 8.0 };
    return st;
  }

  test("D6.00 else-branch span pin, and the island guard", () => {
    const got = estPocket(d6Layer(), makeEndmill(12.7, d6Settings()), d6Settings());
    expect(got).toBeCloseTo(36.8489, 2);
    expect(Math.abs(got - 42.6414)).toBeGreaterThan(0.05);
    // An island pocket's rings clip into runs re-entered from
    // clearance, so no inter-ring span applies: the nominal
    // stands and the total is the no-span value. The island
    // branch prices its cut off the MRR, not the ring-cap
    // fullT, so the slice-6 move here is the ring0 tail only
    // (+0.0313; was 42.4350).
    const island = d6Layer();
    island.est.island_count = 1;
    expect(estPocket(island, makeEndmill(12.7, d6Settings()), d6Settings())).toBeCloseTo(42.4664, 2);
  });

  // Kookabus P02_P02__POCKET_D0.60 as classified — the comb: 11 loops
  // merged into one layer (area 19.385, perim 88.777, shrink 88,
  // min_width 0.402, depth 0.6 in 3 passes, EM0.50 feed 8 / plunge
  // 2.67 / stepdown 0.25 / stepover 0.2, loop_count 11). Slot branch
  // (slot_r 1.086): one ring per level, ringT = 66.777 x 3 / 8 =
  // 25.0414 s, feedT 0 (one ring, no gaps). The tail is the story:
  // the generator traverses ring0 flat at the floor on the bottom
  // level once per traversed loop — but the estimator charged the
  // MERGED ring0 sum (66.777 mm, already the sum over all 11 loops)
  // once per loop: 11 x 66.777 / 8 = 91.8184 s. The motion actually
  // cuts a 4.548 s bottom flat (only 6 of the 9 traversed loops —
  // loops 0/4/9 are filled, their runs flatten at every level, so
  // no extra flat; loops 5/6 are skipped outright, "no ring fits
  // at wall offset 0.191 mm"). Measured cut gap +87.86 s
  // decomposes exactly: tail over-charge +87.27 s + ring-term
  // over-charge +0.59 s. The fix charges the merged ring0 sum ONCE:
  // tail 8.3471 s, total 1255.4955 s. The remaining cut gap (+4.39 s)
  // is the per-loop remainder — skipped loops' share (+0.95 s) and
  // filled loops' share (+3.22 s) of the merged sums, net of the
  // overcut adjustment (-0.35 s) — which the estimator cannot see
  // without per-loop ring-fit data (filed follow-up, not this slice).
  function d060Layer(): PlanInputLayer {
    return {
      layer: "P02_P02__POCKET_D0.60",
      part: "P02_P02",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 0.6,
      est: {
        area_mm2: 19.385,
        perimeter_mm: 88.777,
        min_width_mm: 0.402,
        depth_mm: 0.6,
        corner_radius_mm: 0,
        bbox_mm: [246.47, 62.611, 336.443, 88.237],
        shrink: 88,
        corner_angles_deg: [90, 90, 90, 90, 270, 270, 90, 90, 270, 270, 90, 90, 90, 90, 90, 90, 270, 90, 90, 90, 90, 90, 270, 90, 90, 90, 90, 90, 90, 90, 90, 90, 270, 270, 90, 90, 270, 270, 90, 90, 90, 90, 90, 90, 270, 90, 90, 90, 90, 90, 270, 90, 90, 90, 90, 90, 270, 90, 90, 90, 270, 90, 90, 270, 90, 90, 90, 90, 90, 90, 270, 270, 90, 90, 270, 270, 90, 90, 90, 90, 270, 90, 90, 270, 90, 90],
        loop_count: 11,
        notches: [
          { bbox_mm: [247.1, 63.086, 248.206, 63.644], mouth_mm: 0.567, orig_mm: 2.67, width_mm: 0.558 },
          { bbox_mm: [247.1, 64.119, 248.17, 64.579], mouth_mm: 0.465, orig_mm: 2.537, width_mm: 0.461 },
          { bbox_mm: [335.728, 75.62, 336.115, 76.386], mouth_mm: 0.393, orig_mm: 1.849, width_mm: 0.387 },
          { bbox_mm: [335.081, 75.62, 335.399, 76.361], mouth_mm: 0.322, orig_mm: 1.756, width_mm: 0.319 },
          { bbox_mm: [311.902, 86.571, 312.838, 87.043], mouth_mm: 0.48, orig_mm: 2.26, width_mm: 0.472 },
          { bbox_mm: [311.902, 87.445, 312.808, 87.835], mouth_mm: 0.394, orig_mm: 2.146, width_mm: 0.39 },
        ],
      },
    };
  }

  test("D0.60 multi-loop tail: the merged ring0 sum is charged once, not once per loop", () => {
    const got = estPocket(d060Layer(), makeEndmill(0.5, d2120Settings()), d2120Settings());
    expect(got).toBeCloseTo(1255.4955, 2);
    expect(Math.abs(got - 1338.9668)).toBeGreaterThan(0.05);
  });

  test("D0.60 per-loop ring-fit tail: filled and skipped loops contribute no flat", () => {
    // V4.24 ringfit, milestone 1: the per-loop records for the
    // fresh kookabus D0.60 layer (probe perloop.ts +
    // collapse.ts on parts/P02_P02/P02_P02.dxf; collapse ceiled
    // to 3 dp, as the classifier emits it). Loops 0/4/9 are
    // filled (ledges in notches); loops 5/6 are skipped
    // (collapse 0.165 <= wallOff 0.191); loops 1/2/3/7/8/10
    // are closed and keep their ring-0 flat: genR0 36.283 / 8
    // = 4.5354 s, vs the merged tail 66.777 / 8 = 8.3471 s
    // today. Post-fix total: 1255.4955 - 3.8117 = 1251.68.
    // RED on the base tree: estPocket ignores loop_rings and
    // returns 1255.4955. The overcutMm 0.049 is the real plan's
    // (planTools passes e.overcut_mm_per_side) — it sets
    // genWallOff 0.191, which the collapse test reads; without
    // it the test would use 0.25 and wrongly skip loops 1/2/7/8/10.
    // V4.24 entry-count fix: the entry terms (plunge + vertical
    // retracts + horizontal approaches) now charge 9 entries/
    // level (the cutting loops) instead of 11 contours, so the
    // total moves 1251.68 -> 1029.48 (delta 222.20 = 2/11 of the
    // entry terms). The ringfit TAIL itself is unchanged — the
    // delta is purely the entry count. The cut + tail + feed
    // terms are identical to the ringfit pin.
    // v426rampring0 re-pin (measured fresh 1029.4994): the slot
    // ring-0 ramp splits per loop over these records, +0.02 s
    // at 2 dp; tail/entry terms unchanged.
    // Suite-debt chunk O: slotovercut e7dbcdbd slot rings at
    // genWallOff 0.191 (oc 0.049): ring-0 merged length
    // 66.777 -> 71.969 (+5.192 mm/level / feed 8 x 3 levels
    // = +1.947, ramp hypot net +1.946); tail/entry unchanged.
    const layer = d060Layer();
    layer.est.loop_rings = [
      { perim_mm: 12.509, shrink: 8, collapse_mm: 0.238, notches: [
        { bbox_mm: [228.05, 56.736, 229.156, 57.294], mouth_mm: 0.567, orig_mm: 2.67, width_mm: 0.558 },
        { bbox_mm: [228.05, 57.769, 229.12, 58.229], mouth_mm: 0.465, orig_mm: 2.537, width_mm: 0.461 },
      ] },
      { perim_mm: 8.357, shrink: 8, collapse_mm: 0.238, notches: [] },
      { perim_mm: 8.357, shrink: 8, collapse_mm: 0.238, notches: [] },
      { perim_mm: 5.777, shrink: 8, collapse_mm: 0.482, notches: [] },
      { perim_mm: 8.66, shrink: 8, collapse_mm: 0.165, notches: [
        { bbox_mm: [316.678, 69.27, 317.065, 70.036], mouth_mm: 0.393, orig_mm: 1.849, width_mm: 0.387 },
        { bbox_mm: [316.031, 69.27, 316.349, 70.011], mouth_mm: 0.322, orig_mm: 1.756, width_mm: 0.319 },
      ] },
      { perim_mm: 5.786, shrink: 8, collapse_mm: 0.165, notches: [] },
      { perim_mm: 5.786, shrink: 8, collapse_mm: 0.165, notches: [] },
      { perim_mm: 7.072, shrink: 8, collapse_mm: 0.201, notches: [] },
      { perim_mm: 7.944, shrink: 8, collapse_mm: 0.201, notches: [] },
      { perim_mm: 10.585, shrink: 8, collapse_mm: 0.201, notches: [
        { bbox_mm: [292.852, 80.221, 293.788, 80.693], mouth_mm: 0.48, orig_mm: 2.26, width_mm: 0.472 },
        { bbox_mm: [292.852, 81.095, 293.758, 81.485], mouth_mm: 0.394, orig_mm: 2.146, width_mm: 0.39 },
      ] },
      { perim_mm: 7.944, shrink: 8, collapse_mm: 0.201, notches: [] },
    ];
    const got = estPocket(layer, makeEndmill(0.5, d2120Settings()), d2120Settings(), null, 0, 0.049);
    expect(got).toBeCloseTo(1031.445, 2);
  });

  test("D18.80 filled clip model tracks motion (v426d1880clip)", () => {
    // Kookabus P01 D18.80, the filled branch's live instance:
    // 133x99.5 pocket, two 1.6 mm slot ledges at y 91.525-93.125,
    // EM9.53 (feed 30, plunge 10, stepdown 3, stepover 3.81),
    // 7 levels, 12 rings (7 straddle, 3 near, 2 closed), 22
    // entries/level. First-hand (fresh plan --mode full, no
    // --auto; stored-job envelope): est 1757.0 vs motion 1779.5.
    // The -22.5 s gap decomposes exactly: cut 5458.2 vs feed
    // 5500.2 mm/level (ring-length intercept: pFilled 463.283 is
    // the filleted outline's perimeter, but the rings at
    // d >= 4.7625 are sharp rectangles 465-8d — 1.717 mm/ring
    // x 12 rings x 2 traversals = 41.2 of the 42.0 mm; the rest
    // is the clip keep distance toolR vs the generator's
    // toolR-0.01), horiz rapids 1542.9 vs 1552.1 mm/level
    // (straddle within-ring is hypot(along, clip), not along;
    // first/last run starts are swapped, which the
    // straddle->near transition exposes), inter-level rapid
    // 43.8 vs 84.9 mm (same swap), and no nominal approach term.
    // Plunge + vertical retract terms are exact. The corrected
    // model prices 1773.22; the residual vs motion is the true
    // 281.6 mm approach from the previous op vs the nominal
    // 10 mm (E3's domain) plus ramp-slope length.
    // RED on the base tree: 1756.99. v426ramphoriz then priced
    // filled runs at hypot(len, rampDrop): +0.89, exactly the
    // ramp-slope residual above — pin 1774.11, residual is the
    // approach term alone. v426kookgougefix then restored the
    // ledge-safe divider chord to generator + estimator
    // (+213.56 here); with the clip corrections the pin is
    // 1987.67 (base without them 1977.7). Upstream since:
    // filledbandchord interval rings +1.44, filledfirstsegphase
    // -6.36 — pin 1981.31 measured fresh (base 1972.8; the
    // rectangle-intercept delta +8.5 stands).
    const layer: PlanInputLayer = {
      layer: "P01_P01__POCKET_D18.80",
      part: "P01_P01",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 18.8,
      est: {
        area_mm2: 13032.435,
        perimeter_mm: 705.283,
        min_width_mm: 99.5,
        depth_mm: 18.8,
        corner_radius_mm: 0,
        bbox_mm: [27.525, 27.525, 160.525, 127.025],
        shrink: 8,
        loop_count: 1,
        notches: [
          { bbox_mm: [100.025, 91.525, 160.525, 93.125], mouth_mm: 1.6, orig_mm: 122.6, width_mm: 1.6 },
          { bbox_mm: [27.525, 91.525, 88.025, 93.125], mouth_mm: 1.6, orig_mm: 122.6, width_mm: 1.6 },
        ],
      },
    };
    const got = estPocket(layer, makeEndmill(9.525, SETTINGS), SETTINGS);
    expect(got).toBeCloseTo(1981.31, 2);
  });
});

describe("E3 travel proxy (V4.24 slice 7, milestone 1 — measurement)", () => {
  // The proxy functions are pure measurement of an ordered entry
  // list: they change no estimate until the planner wires them in
  // (milestone 2). The pins below are the real five-job numbers
  // from the slice-7 measurement (battery_v424g §1,
  // probe_travel.ts): the container Plan A centroid sequence and
  // the kookabus D21.20 jump (drill centres centroid (334.1,
  // 67.7) -> D21.20 bbox centroid (34.8, 85.45)).
  function entry(
    layer: string,
    operation: AssignedEntry["operation"],
    kind: AssignedEntry["kind"],
    est: PlanInputLayer["est"],
    centres?: [number, number][],
    seconds = 1,
  ): AssignedEntry {
    return {
      layer,
      operation,
      tool: makeEndmill(6.35, SETTINGS),
      tool_id: "EM6.35",
      kind,
      note: "",
      // Nonzero by default: E3 skips zero-second entries (they
      // generate no motion), so a helper entry that means "a
      // moving entry" must carry time (V4.24 E3 redesign).
      seconds,
      allowance_mm: 0,
      overcut_mm_per_side: 0,
      depends_on_entry: null,
      _L: {
        layer,
        operation,
        start_depth: 0,
        cut_depth: 1,
        est,
        ...(centres ? { centres } : {}),
      },
    };
  }

  test("entryPos: bbox centroid, else centres centroid, else null", () => {
    const bb = entry("A", "pocket", "endmill", { bbox_mm: [0, 0, 10, 20] });
    expect(entryPos(bb)).toEqual([5, 10]);
    const c = entry("B", "drill", "drill", {}, [[0, 0], [10, 20]]);
    expect(entryPos(c)).toEqual([5, 10]);
    const none = entry("C", "profile", "endmill", {});
    expect(entryPos(none)).toBeNull();
  });

  test("orderTravelMm sums centroid jumps; unpositioned entries are skipped over", () => {
    const ordered = [
      entry("A", "pocket", "endmill", { bbox_mm: [0, 0, 10, 10] }),
      entry("B", "profile", "endmill", {}), // unpositioned: no bbox, no centres
      entry("C", "pocket", "endmill", { bbox_mm: [100, 0, 110, 10] }),
    ];
    const t = orderTravelMm(ordered);
    expect(t.travelMm).toBeCloseTo(100, 9);
    expect(t.maxJumpMm).toBeCloseTo(100, 9);
    expect(t.jumpsOver100Mm).toBe(0);
    const big = [
      entry("A", "pocket", "endmill", { bbox_mm: [0, 0, 10, 10] }),
      entry("C", "pocket", "endmill", { bbox_mm: [300, 400, 310, 410] }),
    ];
    const t2 = orderTravelMm(big);
    expect(t2.travelMm).toBeCloseTo(500, 9);
    expect(t2.jumpsOver100Mm).toBe(1);
  });

  test("firstApproachCount: one per positioned approach-carrying entry", () => {
    const ordered = [
      entry("DRILL", "drill", "drill", {}, [[0, 0]]), // positioned, not carrying
      entry("BORE", "drill", "bore", {}, [[0, 0]]), // positioned, not carrying
      entry("FACE", "facing", "endmill", { bbox_mm: [0, 0, 10, 10] }),
      entry("POCK", "pocket", "endmill", { bbox_mm: [0, 0, 10, 10] }),
      entry("PROF", "profile", "endmill", { bbox_mm: [0, 0, 10, 10] }),
      entry("FIN", "pocket", "finish", { bbox_mm: [0, 0, 10, 10] }), // kind finish
      entry("SCULPT", "finish", "endmill", { bbox_mm: [0, 0, 10, 10] }), // operation finish
      entry("VCARVE", "vcarve", "v-bit", { bbox_mm: [0, 0, 10, 10] }), // positioned, not carrying
      entry("NOPOS", "pocket", "endmill", {}), // carrying but unpositioned: not counted
    ];
    expect(firstApproachCount(ordered)).toBe(5);
  });

  test("container Plan A: travel 652.00 mm, count 5, priced 12.04 s", () => {
    // Real centroids from the container job (v424e-fivejob/home-new):
    // P01 (82.7, 82.7), P02 (213.1, 82.7) — every jump is 130.4 mm.
    const p01: [number, number, number, number] = [0, 0, 165.4, 165.4];
    const p02: [number, number, number, number] = [130.4, 0, 295.8, 165.4];
    const ordered = [
      entry("P01_P01__DRILL_D5.00_THRU", "drill", "bore", {}, [[82.7, 82.7]]),
      entry("P02_P02__FACING", "facing", "endmill", { bbox_mm: p02 }),
      entry("P01_P01__POCKET_D6.00", "pocket", "endmill", { bbox_mm: p01 }),
      entry("P02_P02__POCKET_D5.00", "pocket", "endmill", { bbox_mm: p02 }),
      entry("P01_P01__PROFILE_THRU", "profile", "endmill", { bbox_mm: p01 }),
      entry("P02_P02__PROFILE_THRU", "profile", "endmill", { bbox_mm: p02 }),
    ];
    const t = pricedTravelSeconds(ordered);
    expect(t.travelMm).toBeCloseTo(652.0, 2);
    expect(t.maxJumpMm).toBeCloseTo(130.4, 2);
    expect(t.jumpsOver100Mm).toBe(5);
    expect(t.firstApproachCount).toBe(5);
    expect(t.travelPricedS).toBeCloseTo(12.04, 2);
  });

  test("kookabus D21.20: proxy jump 299.83 mm, priced 5.80 s", () => {
    // Real positions: P02 drill centres centroid (334.1, 67.7) ->
    // D21.20 bbox [33.9, 75.05, 35.7, 95.85], centroid (34.8, 85.45).
    // True motion entry rapid is 300.27 mm — the proxy is 0.44 mm off.
    const ordered = [
      entry("P02_P02__DRILL_D3.40_THRU", "drill", "drill", {}, [[334.1, 67.7]]),
      entry("P01_P01__POCKET_D21.20", "pocket", "endmill", { bbox_mm: [33.9, 75.05, 35.7, 95.85] }),
    ];
    const t = pricedTravelSeconds(ordered);
    expect(t.travelMm).toBeCloseTo(299.83, 2);
    expect(t.firstApproachCount).toBe(1);
    expect(t.travelPricedS).toBeCloseTo(5.8, 2);
  });
});

describe("E3 travel wiring (V4.24 slice 7, milestone 2)", () => {
  test("planTools prices the travel into cutting and records it on the plan", () => {
    // Three layers on two centroids (real container geometry):
    // P01 (82.7, 82.7), P02 (213.1, 82.7) — every jump 130.4 mm.
    // Order is facing, pocket, profile (OP_RANK), so travel is
    // 130.4 + 130.4 = 260.8 mm, count 3, priced 260.8/50 − 0.6
    // = 4.616 s. The span term must not move: estPocket is
    // untouched by the wiring — the travel is plan-level only.
    const layers: PlanInputLayer[] = [
      {
        layer: "P01_FACING", operation: "facing", part: "P01",
        start_depth: 0, cut_depth: 0.5,
        est: { area_mm2: 2070.0, min_width_mm: 46.0, depth_mm: 0.5, perimeter_mm: 144.513, bbox_mm: [0, 0, 165.4, 165.4] },
      },
      {
        layer: "P02_POCKET_D5.00", operation: "pocket", part: "P01",
        start_depth: 0, cut_depth: 5.0,
        est: { area_mm2: 675.0, min_width_mm: 30.0, depth_mm: 5.0, perimeter_mm: 94.248, bbox_mm: [130.4, 0, 295.8, 165.4] },
      },
      {
        layer: "P01_PROFILE_THRU", operation: "profile", part: "P01",
        start_depth: 0, cut_depth: 9.5,
        est: { perimeter_mm: 144.513, depth_mm: 9.5, min_width_mm: 46.0, bbox_mm: [0, 0, 165.4, 165.4] },
      },
    ];
    const result = planTools(layers, SETTINGS);
    expect(result.error).toBeNull();
    const plan = result.plans[0]!;
    expect(plan.travel_mm).toBeCloseTo(260.8, 1);
    expect(plan.travel_priced_seconds).toBeCloseTo(4.6, 1);
    expect(plan.first_entry_approach_seconds).toBeCloseTo(0.6, 2);
    // V4.24 E1: the facing now prices by its own estimator
    // (40.7 s, was 17.9 s under the pocket model), so cutting
    // is 89.2 (v426tabbedbottom: 87.1 -> 89.2, profile
    // tabbed-bottom verticals +2.1; measured fresh), not
    // layerSum + 4.616 = 87.016: the three layer
    // seconds round to 1 decimal, and the rounding drift
    // (0.084) exceeds the old precision-1 tolerance. The
    // travel wiring itself is unchanged (260.8 mm, priced
    // 4.6 s, first approach 0.6 s — asserted above).
    // v428adaptivedefault re-pin: 89.2 -> 90.4 (adaptive default ON).
    expect(plan.cutting_seconds).toBe(90.2); // ADc feed-up 90.4 -> 90.2
    const report = formatToolPlanReport({ plans: [plan], error: null }).join("\n");
    expect(report).toContain("Inter-entry travel (E3)");
    expect(report).toContain("260.8 mm");
  });

  test("a plan with no positioned entries prices zero travel", () => {
    const layers: PlanInputLayer[] = [
      {
        layer: "P01_POCKET_D5.00", operation: "pocket", part: "P01",
        start_depth: 0, cut_depth: 5.0,
        est: { area_mm2: 675.0, min_width_mm: 30.0, depth_mm: 5.0, perimeter_mm: 94.248 },
      },
    ];
    const result = planTools(layers, SETTINGS);
    expect(result.error).toBeNull();
    const plan = result.plans[0]!;
    expect(plan.travel_mm).toBe(0);
    expect(plan.travel_priced_seconds).toBe(0);
    expect(plan.first_entry_approach_seconds).toBe(0);
  });

});

// Through-cut flute (V4.21d): the tool model gains flute geometry —
// a compression bit for through-cuts in plywood (down-cut for top-face
// finish, up-cut for chip evacuation are the same field's other values).
// RED (M1): no flute concept exists anywhere on the base tree — the
// planner has no through_cut_flute setting, no fluted endmill maker,
// and PlanTool carries no flute, so a through-cut layer cannot select
// a compression bit and no plan carries one.
describe("through-cut flute (V4.21d)", () => {
  // One outer profile layer: a through-cut by construction
  // (isOuterProfile — PROFILE_THRU, cut_depth the full 9.5 mm).
  // The tool-size cap (46 mm part, ratio 1/6) admits up to 7.67 mm,
  // so the largest standard endmill is EM6.35.
  function thruLayers(): PlanInputLayer[] {
    return [
      {
        layer: "P01_P01__PROFILE_THRU", operation: "profile", part: "P01_P01",
        start_depth: 0, cut_depth: 9.5,
        est: { perimeter_mm: 144.513, depth_mm: 9.5 },
      },
    ];
  }

  function planWithFlute(): { plans: ReturnType<typeof planTools>["plans"]; error: string | null } {
    // The setting does not exist on the base tree — the cast is the
    // test stating the shape the fix must accept; planTools ignores
    // the unknown key today, so the profile keeps its plain endmill.
    const st = {
      ...toolplanSettings(CFG),
      through_cut_flute: "compression",
    } as unknown as ToolplanSettings;
    return planTools(thruLayers(), st, 46.0);
  }

  test("a through-cut layer selects the compression bit when requested", () => {
    const { plans, error } = planWithFlute();
    expect(error).toBeNull();
    expect(plans.length).toBeGreaterThan(0);
    const a = plans[0]!;
    const prof = a.layers.find((l) => l.layer === "P01_P01__PROFILE_THRU")!;
    expect(prof).toBeDefined();
    expect(prof.tool_id).toBe("EC6.35");
    const tool = a.tools.find((t) => t.id === "EC6.35")!;
    expect(tool).toBeDefined();
    expect(tool.kind).toBe("endmill");
    expect(tool.dia_mm).toBe(6.35);
    expect(tool.flute).toBe("compression");
  });

  test("without the setting the through-cut keeps its plain endmill (default-off)", () => {
    const { plans, error } = planTools(thruLayers(), SETTINGS, 46.0);
    expect(error).toBeNull();
    expect(plans.length).toBeGreaterThan(0);
    const a = plans[0]!;
    const prof = a.layers.find((l) => l.layer === "P01_P01__PROFILE_THRU")!;
    expect(prof.tool_id).toBe("EM6.35");
    const tool = a.tools.find((t) => t.id === "EM6.35")!;
    expect(tool.flute).toBeUndefined();
  });

  test("the compression through-cut costs the same cutting seconds as the plain one", () => {
    const { plans: compPlans } = planWithFlute();
    const { plans: plainPlans } = planTools(thruLayers(), SETTINGS, 46.0);
    // Same feeds, same diameter, same estimator (feeds/speeds do not
    // model grain — stated limit): only the tool identity moves, and
    // a single-tool plan takes no extra change either way.
    expect(compPlans[0]!.cutting_seconds).toBe(plainPlans[0]!.cutting_seconds);
    expect(compPlans[0]!.tool_changes).toBe(plainPlans[0]!.tool_changes);
  });
});

describe("through-cut flute mixed plan (V4.21d, M2)", () => {
  // A pocket + a through-cut on one part: the pocket keeps its plain
  // endmill, the profile takes the fluted variant of the same diameter,
  // and the plan pays the one honest extra tool change. Cutting seconds
  // are identical to the default plan (same feeds, same diameters).
  function mixedLayers(): PlanInputLayer[] {
    return [
      {
        layer: "P01_P01__POCKET_D5.00", operation: "pocket", part: "P01_P01",
        start_depth: 0, cut_depth: 5.0,
        est: { area_mm2: 675.0, min_width_mm: 30.0, depth_mm: 5.0, perimeter_mm: 94.248 },
      },
      {
        layer: "P01_P01__PROFILE_THRU", operation: "profile", part: "P01_P01",
        start_depth: 0, cut_depth: 9.5,
        est: { perimeter_mm: 144.513, depth_mm: 9.5 },
      },
    ];
  }

  test("pockets keep plain endmills while through-cuts take the compression bit", () => {
    const st = {
      ...toolplanSettings(CFG),
      through_cut_flute: "compression",
    } as unknown as ToolplanSettings;
    const { plans, error } = planTools(mixedLayers(), st, 46.0);
    expect(error).toBeNull();
    const a = plans[0]!;
    const pocket = a.layers.find((l) => l.layer === "P01_P01__POCKET_D5.00")!;
    const prof = a.layers.find((l) => l.layer === "P01_P01__PROFILE_THRU")!;
    expect(pocket.tool_id).toBe("EM6.35");
    expect(prof.tool_id).toBe("EC6.35");
    expect(a.tools.find((t) => t.id === "EM6.35")!.flute).toBeUndefined();
    expect(a.tools.find((t) => t.id === "EC6.35")!.flute).toBe("compression");
    // The mixed plan carries both bits of one diameter: one change.
    expect(a.tool_changes).toBe(1);
    // Same cutting seconds as the default single-tool plan.
    const plain = planTools(mixedLayers(), SETTINGS, 46.0).plans[0]!;
    expect(plain.tool_changes).toBe(0);
    expect(a.cutting_seconds).toBe(plain.cutting_seconds);
  });
});

describe("B11 tool-plan error over-reports cap-blocked layers", () => {
  // BACKLOG.md:955 (B11, V4.25 corpus): the no-plan error listed
  // ColletWrench's POCKET_D6.00 as cap-blocked although EM6.35
  // fits it — cap = max(37/6, 6.35) = 6.35 and fits(6.35, 24.506)
  // (6.35 <= 24.506 - 0.5) — and only the 0.28 mm pocket truly
  // has no tool. The cap-blocked list accumulated across
  // endmill-set combinations: a set holding only tools above the
  // cap pushed the layer even though the {EM6.35} set fits it.
  // Acceptance: the error lists only layers with no fitting tool
  // in *any* combination.
  //
  // The live ColletWrench job no longer reaches the no-plan error
  // on this base (the 0.28 mm D12.00 pocket is skipped by the B3
  // unadmitted-pocket rule, so the job plans) — so the job-killer
  // here is a facing no tool fits (facing keeps the hard fit rule
  // and is never skipped), standing in for D12.00's role as the
  // layer that truly has no tool. The D6.00 layer carries the
  // spec's numbers (min_width 24.506, part smallest side 37).
  // The pocket leads the layer list on purpose: a cap-failing
  // candidate breaks at the first layer the cap empties, so a
  // facing first would shield the pocket from ever being pushed
  // (the same flaw, one layer earlier — the base error then lists
  // the facing instead). The acceptance is order-independent: no
  // layer with a fitting tool in any combination may be listed.
  function colletLayers(): PlanInputLayer[] {
    return [
      {
        layer: "ColletWrench__POCKET_D6.00", operation: "pocket", part: "ColletWrench",
        start_depth: 0, cut_depth: 6.0,
        est: { area_mm2: 432.625, min_width_mm: 24.506, depth_mm: 6.0, perimeter_mm: 175.549, corner_radius_mm: 0 },
      },
      {
        layer: "ColletWrench__PROFILE_THRU", operation: "profile", part: "ColletWrench",
        start_depth: 0, cut_depth: 30.0,
        est: { perimeter_mm: 261.106, depth_mm: 30.0, min_width_mm: 37.0 },
      },
      {
        layer: "ColletWrench__FACING", operation: "facing", part: "ColletWrench",
        start_depth: 0, cut_depth: 1.0,
        est: { area_mm2: 2070.829, min_width_mm: 37.0, depth_mm: 1.0, perimeter_mm: 261.106 },
      },
      // The job-killer: a facing 0.50 mm wide — no standard
      // endmill fits it (smallest is 0.50 mm, and fits needs
      // clearance), so no combination plans.
      {
        layer: "ColletWrench__FACING_NARROW", operation: "facing", part: "ColletWrench",
        start_depth: 0, cut_depth: 0.5,
        est: { area_mm2: 1.0, min_width_mm: 0.5, depth_mm: 0.5, perimeter_mm: 4.0 },
      },
    ];
  }

  test("cap-blocked error names only layers with no fitting tool in any combination", () => {
    const result = planTools(colletLayers(), SETTINGS, 37.0);
    expect(result.plans).toEqual([]);
    expect(result.error).not.toBeNull();
    // EM6.35 fits POCKET_D6.00 (fits + the 6.35 cap), so the
    // pocket — and the facing / outer profile, which EM6.35 also
    // fits — must not appear in a cap-blocked clause at all.
    expect(result.error).not.toContain("tool cap");
    expect(result.error).not.toContain("POCKET_D6.00");
    // The only layer with no fitting tool is the narrow facing,
    // and the error names it as the cause.
    expect(result.error).toContain("ColletWrench__FACING_NARROW");
  });

  test("a layer the cap truly blocks in every combination is still named", () => {
    // Positive control: floor off, part smallest side 2.9 mm, so
    // the cap is 2.9/6 = 0.48 mm — below the smallest standard
    // endmill (0.50 mm). The pocket fits tools but none under
    // the cap, in any combination, so it IS cap-blocked.
    const st = toolplanSettings({ ...CFG, max_endmill_floor_mm: null });
    const result = planTools(colletLayers(), st, 2.9);
    expect(result.plans).toEqual([]);
    expect(result.error).not.toBeNull();
    expect(result.error).toContain("tool cap");
    expect(result.error).toContain("ColletWrench__POCKET_D6.00");
  });

  test("profile-cap clause names only layers the packed cap truly blocks", () => {
    // Positive control for the packed profile cap: the tool-size
    // cap admits every tool (part smallest side 200 mm) but the
    // packed profile cap is 0.40 mm — below the smallest endmill —
    // so the outer profile has no fitting tool under it in any
    // combination. The pocket is unaffected (profileCaps caps
    // profiles only), so no tool-cap clause may appear.
    const layers: PlanInputLayer[] = [
      {
        layer: "P01__POCKET", operation: "pocket", part: "P01",
        start_depth: 0, cut_depth: 10.0,
        est: { area_mm2: 100000.0, min_width_mm: 30.0, depth_mm: 10.0, perimeter_mm: 1200.0, corner_radius_mm: null },
      },
      {
        layer: "P01__PROFILE_THRU", operation: "profile", part: "P01",
        start_depth: 0, cut_depth: 10.0,
        est: { perimeter_mm: 1200.0, depth_mm: 10.0 },
      },
      {
        layer: "P01__FACING_NARROW", operation: "facing", part: "P01",
        start_depth: 0, cut_depth: 0.5,
        est: { area_mm2: 1.0, min_width_mm: 0.5, depth_mm: 0.5, perimeter_mm: 4.0 },
      },
    ];
    const result = planTools(layers, SETTINGS, 200.0, null, { P01: 0.4 });
    expect(result.plans).toEqual([]);
    expect(result.error).not.toBeNull();
    expect(result.error).toContain("packed profile cap");
    expect(result.error).toContain("P01__PROFILE_THRU");
    expect(result.error).not.toContain("tool cap");
  });
});
