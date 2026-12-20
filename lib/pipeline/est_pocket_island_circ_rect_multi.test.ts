// estPocketIsland circular outer, multiple RECT islands
// (v426circouterrectmulti, circoutermultiisland §4.2).
//
// The island branch refused islands.length !== 1 whole, so a
// circular outer pocket with two or more islands fell to the
// MRR area sweep. The exact-circle multi cell is
// v426circoutermultiisland (unmerged); rect-outer multi is
// v426multiislandrectouter. This is the remaining cell:
// >= 2 proven-rect islands in a circular outer — the rect
// keep-zone (v426rectislandkeepzone, single island) unioned
// per ring. Mixed rect+circle stays refused (its own cell).
//
// Census (battery_v426circouterrectmulti_2026-12-14.log §0,
// probe ~/workspace/tmp-scratch/v426circouterrectmulti/
// probe.ts, EM6.35 feed 30 plunge 10 stepover 2.54 stepdown
// 3, depth 3 one level unless noted; generator buildPocket,
// flown feed/30 + plunge/10 + rapid/50):
//   R40 two 12x8: est 73.738 (MRR), flown 118.793.
//   R30 two 8x8: 43.624 / 70.682. R40 three 8x8 triangle:
//     74.598 / 125.284. Long+tall (20x8 + 8x20): 72.058 /
//     133.628. Close gap2/gap5: 43.624 / 58.878, 55.741.
//     Gap 0.01: 43.624 / 52.112. Asym 16x12+6x6: 73.266 /
//     120.721. Depth 8: 208.769 / 360.255. CW flown
//     identical 118.793. Wall-gap2: 74.578 / 117.438.
//     R25 two 6x6: 31.974 / 48.819. R50 two 20x12:
//     109.158 / 176.528. Diagonal: 43.624 / 82.930.
//     R20 two 4x4: 22.175 / 34.618. Corner-diag pair:
//     74.578 / 114.781. Stacked vert gap3: 73.738 / 94.723.
//     Allowance 0.5: 73.633 / 115.282; overcut 0.5:
//     73.845 / 115.297.
//   Control (admitted today): single 12x8 est 104.924,
//     flown 104.719 — the branch model prices flown + 0.205;
//     only the multi admission + keep-zone union is missing.
//   Exact tangency (shared edge) diverges in the generator
//     nesting read (flown 42.494, 55 moves — the pair reads
//     as one loop); overlap likewise (45.015). Both refuse.
//
// Admission (M2): >= 2 islands iff circular outer (the
// angles-[] proof as today), no child outers, every island
// plausible/consistent and proven-rect (perim 2(w+h), the
// rectislandkeepzone proof), every corner inside the outer
// disc, pairwise rect separation >= 0.005 (overlap + exact
// tangency refuse; gap 0.01 admits). Rings classify by the
// union of the per-island exact keep zones (outline expanded
// by wallOff - 0.01); kept arcs are runs in generator
// clipRing order. Anything else keeps the MRR fallback
// byte-identical, never invented. Single-island forms are
// byte-identical.
//
// Run: bun test lib/pipeline/est_pocket_island_circ_rect_multi.test.ts
import { describe, test, expect } from "bun:test";
import {
  estPocket,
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
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};

const st = toolplanSettings(CFG);
st._part_z_top = {};
// EM6.35: feed 30, plunge 10, stepover 2.54, stepdown 3.
const tool = makeEndmill(6.35, st);

const R3 = (x: number) => Math.round(x * 1000) / 1000;
type B = [number, number, number, number];
const rect = (b: B) => ({
  perim_mm: R3(2 * (b[2] - b[0] + (b[3] - b[1]))),
  bbox_mm: b,
  start_mm: [b[2], (b[1] + b[3]) / 2] as [number, number],
  outward_mm: [1, 0] as [number, number],
});

// Circular outer radius Ro centred (50,50), proven-rect
// islands, as the classifier emits them. Depth 3 = 1 level.
function layer(Ro: number, bs: B[], depth = 3, extra: object = {}, cw = false): PlanInputLayer {
  const area = Math.PI * Ro * Ro - bs.reduce((s, b) => s + (b[2] - b[0]) * (b[3] - b[1]), 0);
  return {
    layer: `POCKET_D${depth.toFixed(2)}`,
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: {
      area_mm2: R3(area),
      perimeter_mm: R3(2 * Math.PI * Ro),
      min_width_mm: 8,
      depth_mm: depth,
      corner_angles_deg: [],
      bbox_mm: [50 - Ro, 50 - Ro, 50 + Ro, 50 + Ro],
      shrink: 6.283,
      loop_count: 1,
      notches: [],
      island_count: bs.length,
      islands: bs.map(rect),
      start_mm: [50 + Ro, 50],
      winding_ccw: !cw,
      ...extra,
    },
  } as PlanInputLayer;
}

const est = (l: PlanInputLayer, al = 0, oc = 0) => estPocket(l, tool, st, null, al, oc);

const TWO: B[] = [
  [26, 46, 38, 54],
  [62, 46, 74, 54],
];

describe("estPocketIsland circular outer multi rect-island (v426circouterrectmulti)", () => {
  // Flown-anchored bands: the single-island branch model
  // prices flown + 0.205 (nominal approach + entry model);
  // the multi union must land in the same neighbourhood.
  // The MRR fallback sits at 0.54-0.78x flown, far below.
  const cases: [string, PlanInputLayer, number][] = [
    ["R40 two12x8", layer(40, TWO), 118.793],
    ["R30 two8x8", layer(30, [[34, 46, 42, 54], [58, 46, 66, 54]]), 70.682],
    ["R40 three8x8", layer(40, [[46, 62, 54, 70], [30, 34, 38, 42], [62, 34, 70, 42]]), 125.284],
    ["R40 long+tall", layer(40, [[20, 30, 40, 38], [62, 40, 70, 60]]), 133.628],
    ["R30 close gap2", layer(30, [[37, 46, 45, 54], [47, 46, 55, 54]]), 58.878],
    ["R30 close gap5", layer(30, [[35.5, 46, 43.5, 54], [48.5, 46, 56.5, 54]]), 55.741],
    // Near-tangent gap 0.01 admits; exact tangency refuses.
    ["R30 gap0.01", layer(30, [[37.995, 46, 45.995, 54], [46.005, 46, 54.005, 54]]), 52.112],
    ["R40 asym", layer(40, [[24, 44, 40, 56], [64, 47, 70, 53]]), 120.721],
    ["R40 two12x8 depth8", layer(40, TWO, 8), 360.255],
    ["R40 two12x8 CW", layer(40, TWO, 3, {}, true), 118.793],
    ["R40 wallgap2", layer(40, [[70, 46, 78, 54], [26, 46, 34, 54]]), 117.438],
    ["R25 two6x6", layer(25, [[37, 47, 43, 53], [57, 47, 63, 53]]), 48.819],
    ["R50 two20x12", layer(50, [[18, 44, 38, 56], [62, 44, 82, 56]]), 176.528],
    ["R30 diag", layer(30, [[34, 34, 42, 42], [58, 58, 66, 66]]), 82.93],
    ["R20 two4x4", layer(20, [[40, 48, 44, 52], [56, 48, 60, 52]]), 34.618],
    ["R40 corner-diag", layer(40, [[30, 30, 38, 38], [42, 42, 50, 50]]), 114.781],
    ["R40 stacked gap3", layer(40, [[44, 30, 56, 38], [44, 41, 56, 49]]), 94.723],
  ];
  for (const [name, l, flown] of cases) {
    test(name, () => {
      const e = est(l)!;
      expect(e).toBeGreaterThan(flown * 0.92);
      expect(e).toBeLessThan(flown * 1.03 + 0.2);
    });
  }

  test("allowance / overcut cross-shift", () => {
    const l = layer(40, TWO);
    expect(est(l, 0.5)!).toBeGreaterThan(115.282 * 0.92);
    expect(est(l, 0.5)!).toBeLessThan(115.282 * 1.03 + 0.2);
    expect(est(l, 0, 0.5)!).toBeGreaterThan(115.297 * 0.92);
    expect(est(l, 0, 0.5)!).toBeLessThan(115.297 * 1.03 + 0.2);
  });

  // Cross-shift: island order in the record must not move
  // the price beyond entry-rapid order (contours price in
  // record order; the ring union is order-free).
  test("record order cross-shift", () => {
    const a = est(layer(40, TWO))!;
    const b = est(layer(40, [TWO[1]!, TWO[0]!]))!;
    expect(Math.abs(a - b)).toBeLessThan(1.0);
    expect(b).toBeGreaterThan(118.793 * 0.92);
  });

  // Single-island control byte-identical (base pin).
  test("single control unchanged", () => {
    expect(est(layer(40, [[62, 46, 74, 54]]))!).toBeCloseTo(104.92368655875313, 9);
  });

  // Exact pins (M2 tree, flown + 0.20..0.21 per level).
  test("exact pins", () => {
    expect(est(layer(40, TWO))!).toBeCloseTo(118.99944806303796, 9);
    expect(est(layer(40, [[46, 62, 54, 70], [30, 34, 38, 42], [62, 34, 70, 42]]))!)
      .toBeCloseTo(125.4900402877991, 9);
    expect(est(layer(40, TWO, 8))!).toBeCloseTo(360.8587523840424, 9);
    expect(est(layer(30, [[37.995, 46, 45.995, 54], [46.005, 46, 54.005, 54]]))!)
      .toBeCloseTo(52.313296491360994, 9);
    const l = layer(40, TWO);
    expect(est(l, 0.5)!).toBeCloseTo(115.48719051856426, 9);
    expect(est(l, 0, 0.5)!).toBeCloseTo(115.50133439000018, 9);
  });

  // Hostile refusals: MRR fallback byte-identical to base.
  test("tangent pair refuses", () => {
    expect(est(layer(30, [[38, 46, 46, 54], [46, 46, 54, 54]]))!)
      .toBeCloseTo(43.623879087926504, 9);
  });
  test("overlap pair refuses", () => {
    expect(est(layer(30, [[36, 46, 46, 54], [44, 46, 54, 54]]))!)
      .toBeCloseTo(43.20393158136483, 9);
  });
  test("mixed rect+circle refuses (own cell)", () => {
    const l = layer(40, [[26, 46, 38, 54]]);
    (l.est as { island_count: number }).island_count = 2;
    (l.est.islands as object[]).push({
      perim_mm: R3(2 * Math.PI * 8),
      bbox_mm: [58, 42, 74, 58],
      start_mm: [74, 50],
      outward_mm: [1, 0],
    });
    expect(est(l)!).toBeCloseTo(74.99797016404199, 9);
  });
  test("island corner outside outer disc refuses", () => {
    expect(est(layer(30, [[34, 46, 42, 54], [70, 46, 82, 54]]))!)
      .toBeCloseTo(41.48393158136483, 9);
  });
  test("bogus island perim refuses", () => {
    const l = layer(40, TWO);
    (l.est.islands as { perim_mm: number }[])[1]!.perim_mm = 99;
    expect(est(l)!).toBeCloseTo(73.73812764435695, 9);
  });
  test("NaN island perim refuses", () => {
    const l = layer(40, TWO);
    (l.est.islands as { perim_mm: number }[])[0]!.perim_mm = NaN;
    expect(est(l)!).toBeCloseTo(72.87812764435695, 9);
  });
  test("count mismatch refuses", () => {
    expect(est(layer(40, TWO, 3, { island_count: 3 }))!)
      .toBeCloseTo(72.01812764435695, 9);
  });
  test("child outers present refuses", () => {
    const l = layer(40, TWO, 3, {
      child_outers: [{
        perimeter_mm: R3(2 * Math.PI * 10),
        bbox_mm: [40, 40, 60, 60],
        start_mm: [60, 50],
        shrink: 6.283,
        collapse_mm: 10.001,
      }],
    });
    expect(est(l)!).toBeCloseTo(73.73812764435695, 9);
  });
  test("rect outer rect-multi admits (multi_rect cell, suite-debt)", () => {
    const l = {
      layer: "POCKET_D3.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 3,
      est: {
        area_mm2: 80 * 60 - 2 * 12 * 8, perimeter_mm: 280,
        min_width_mm: 8, depth_mm: 3, corner_angles_deg: [90, 90, 90, 90],
        bbox_mm: [10, 20, 90, 80], shrink: 8, loop_count: 1, notches: [],
        island_count: 2,
        islands: [rect([29, 46, 41, 54]), rect([59, 46, 71, 54])],
        start_mm: [10, 20], winding_ccw: true,
      },
    } as PlanInputLayer;
    expect(est(l)!).toBeCloseTo(97.5188008851474, 9);
  });
});
