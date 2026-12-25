// v428estimatorisland — estimator island-contour model length
// at the generator's wallOff (Round 6).
//
// Since v428v25test16sim the generator flies rough island
// contours at rs.wallOff = toolR + allowance - overcut - 0.01
// (overcut > 0; toolR + allowance exactly with no overcut),
// in both the unfilled and filled buildPocket branches, and
// the contour-vanished gate reads the same offset. The
// estimator still priced the contour at toolR + allowance
// everywhere: estPocketIsland (rescue / filled-child / main
// contour entries, the forward-chord contourVanished gate,
// parity child contours + their coincidence gate),
// estPocketFilled (covered-locus + main contour entries),
// and estPocket's fallthrough contour-entry gate + aggregate
// cap contour bound. Plan A totals for island pockets with a
// B24 overcut therefore overpriced every island contour by
// F*(overcut + 0.01) per traversal (F = contour_factor,
// 2*pi convex), and a contour whose contour_max_mm sits
// between wallOff and toolR + allowance was dropped whole
// though the generator flies it (hostile vanished gate,
// both directions: negative overcut pushes wallOff past
// toolR + allowance and the generator skips a contour the
// estimator priced).
//
// M1 measurement on base v4 c4013cbf (probe
// ~/workspace/tmp-scratch/v428estimatorisland/probe2.ts,
// EM6.35 feed 30 plunge 10 stepdown 3 stepover 2.54,
// flown = buildPocket moves rapid 50 / plunge / feed):
//   circ R50 / island R20 depth 3: est 95.945 / 97.502 /
//     96.539 at (allow,over) (0,0) / (0,0.66) / (0.5,0.66);
//     contour component via vanish twin = 10.398 s at
//     overcut 0.66 (len 145.61 at toolR; flown len 141.40
//     at wallOff 2.505 — overprice 2*4.21/30 = 0.281 s).
//   container annulus rect 46 / island 35.94 depth 1.5,
//     overcut 0.66: est 24.233 flown 22.770 (contour
//     overprice 0.281 s of the gap; overcut 0 both 0 —
//     no ring fits, byte-identical control).
//   filled 60x40 slot + island R6 depth 6: est 128.102 /
//     129.064 / 139.181 at overcut 0 / 0.66 / 1.0 (contour
//     overprice 2 levels * 2 trav * 4.21/30 = 0.561 s at
//     0.66).
//   vanished gate: contour_max 2.8 + factor 5.5 on the
//     circ form, overcut 0.66 (wallOff 2.505 < 2.8 flies,
//     toolR 3.175 >= 2.8): est 87.104 vs plain 97.502 —
//     the whole contour + entry (~10.4 s) dropped.
//   deep overcut (disc_deep_overcut forms): pins predate
//     the generator fix, contour priced at toolR while
//     flown contour sits at wallOff <= 0.165 — re-pin
//     decomposed in M2, flown-anchored.
// Fix: every rough island-contour site above reads wallOff
// (genWallOff in estPocket / estPocketFilled); no-overcut
// prices byte-identical (wallOff == toolR + allowance);
// finish contours stay at toolR (generator finish offset,
// estFinish already exact). islandContourLen at d <= 0
// (deep/hostile overcut): inward Steiner form, null once
// the length collapses (offsetLoop vanished) — never a
// negative contour price.
//
// Run: bun test lib/pipeline/est_island_contour_walloff.test.ts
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
const tool = makeEndmill(6.35, st);

const L = (est: PlanInputLayer["est"], depth = 3): PlanInputLayer =>
  ({
    layer: "P",
    part: "P01",
    operation: "pocket",
    start_depth: 0,
    cut_depth: depth,
    est,
  }) as PlanInputLayer;

// Circ R50 / island R20, depth 3 (disc_clip exact fixture).
const circ = (islExtra: object = {}): PlanInputLayer["est"] =>
  ({
    area_mm2: Math.PI * 2500 - Math.PI * 400,
    perimeter_mm: 2 * Math.PI * 50,
    min_width_mm: 100,
    depth_mm: 3,
    corner_angles_deg: [],
    bbox_mm: [0, 0, 100, 100],
    shrink: 2 * Math.PI,
    loop_count: 1,
    notches: [],
    island_count: 1,
    islands: [
      {
        perim_mm: 2 * Math.PI * 20,
        bbox_mm: [30, 30, 70, 70],
        start_mm: [70, 50],
        outward_mm: [1, 0],
        ...islExtra,
      },
    ],
    start_mm: [100, 50],
    winding_ccw: true,
  }) as PlanInputLayer["est"];
const estCirc = (allow: number, over: number, islExtra: object = {}) =>
  estPocket(L(circ(islExtra)), tool, st, null, allow, over);

// Container annulus: rect 46 / island 35.94, depth 1.5.
const annulus = (): PlanInputLayer["est"] =>
  ({
    area_mm2: 46 * 46 - 35.94 * 35.94,
    perimeter_mm: 184,
    min_width_mm: 5.03,
    depth_mm: 1.5,
    corner_angles_deg: [90, 90, 90, 90],
    bbox_mm: [0, 0, 46, 46],
    shrink: 8,
    loop_count: 1,
    start_mm: [0, 0],
    winding_ccw: true,
    notches: [],
    island_count: 1,
    islands: [
      {
        perim_mm: 4 * 35.94,
        bbox_mm: [5.03, 5.03, 40.97, 40.97],
        start_mm: [40.97, 23],
        outward_mm: [1, 0],
      },
    ],
  }) as PlanInputLayer["est"];
const estAnn = (allow: number, over: number) =>
  estPocket(L(annulus(), 1.5), tool, st, null, allow, over);

// Filled 60x40 slot + island R6, depth 6 (filledovercut form).
const filled = (): PlanInputLayer["est"] =>
  ({
    area_mm2: 2392,
    perimeter_mm: 208,
    min_width_mm: 40,
    depth_mm: 6,
    bbox_mm: [0, 0, 60, 40],
    shrink: 8,
    loop_count: 1,
    notches: [{ width_mm: 2, mouth_mm: 2, orig_mm: 10, bbox_mm: [29, 36, 31, 40] }],
    island_count: 1,
    islands: [
      { perim_mm: 12 * Math.PI, bbox_mm: [8, 8, 20, 20], start_mm: [20, 14], outward_mm: [1, 0] },
    ],
  }) as PlanInputLayer["est"];
const estFilled = (allow: number, over: number) =>
  estPocket(L(filled(), 6), tool, st, null, allow, over);

describe("estimator island contour at wallOff (v428estimatorisland)", () => {
  test("no-overcut controls byte-identical to base", () => {
    expect(estCirc(0, 0)).toBeCloseTo(95.944981, 5);
    expect(estCirc(0.5, 0)).toBeCloseTo(90.034, 3);
    expect(estAnn(0, 0)).toBe(0);
    expect(estFilled(0, 0)).toBeCloseTo(128.102, 3);
  });

  test("overcut contour priced at wallOff: circ / annulus / filled drop by the contour delta", () => {
    // Contour delta at overcut 0.66: F*(0.67) = 4.21 mm per
    // traversal, ramp + flat, feed 30.
    // circ depth 3 (1 level): -2*4.21/30 = -0.281 s (+ start
    // horizontal shift) from base 97.502 / 96.539.
    expect(estCirc(0, 0.66)).toBeLessThan(97.502 - 0.2);
    expect(estCirc(0.5, 0.66)).toBeLessThan(96.539 - 0.2);
    // annulus depth 1.5 (1 level): -0.281 s from base 24.233.
    expect(estAnn(0, 0.66)).toBeLessThan(24.233 - 0.2);
    expect(estAnn(0, 0.66)).toBeGreaterThan(24.233 - 0.45);
    // filled depth 6 (2 levels): -0.561 s from base 129.064.
    expect(estFilled(0, 0.66)).toBeLessThan(129.064 - 0.45);
    expect(estFilled(0, 0.66)).toBeGreaterThan(129.064 - 0.75);
  });

  test("vanished gate reads wallOff: contour_max between wallOff and toolR flies", () => {
    // max 2.8, factor 5.5: at overcut 0.66 wallOff 2.505 <
    // 2.8, generator flies the contour; base est dropped it
    // whole (87.104 vs plain 97.502). With the gate at
    // wallOff the max record prices like its no-max twin.
    const withMax = estCirc(0, 0.66, { contour_factor: 5.5, contour_max_mm: 2.8 });
    const twin = estCirc(0, 0.66, { contour_factor: 5.5 });
    expect(withMax).toBe(twin);
    expect(withMax).toBeGreaterThan(95);
    // At overcut 0 the contour truly vanishes (3.175 >= 2.8):
    // still dropped, byte-identical to base.
    expect(estCirc(0, 0, { contour_factor: 5.5, contour_max_mm: 2.8 })).toBeCloseTo(85.561, 3);
  });

  test("vanished gate, hostile direction: negative overcut pushes wallOff past contour_max", () => {
    // overcut -1: wallOff 4.175 >= max 3.8, generator skips
    // the contour; base priced it at toolR 3.175 < 3.8.
    const withMax = estCirc(0, -1, { contour_factor: 5.5, contour_max_mm: 3.8 });
    const vanished = estCirc(0, -1, { contour_factor: 5.5, contour_max_mm: 2.8 });
    expect(withMax).toBe(vanished);
    // Plain negative-overcut contour is longer (wallOff
    // 4.175): prices above the base 88.778.
    expect(estCirc(0, -1)).toBeGreaterThan(88.778 + 0.3);
  });

  test("hostile huge overcut: finite, no negative contour price", () => {
    for (const v of [estCirc(0, 1e6), estAnn(0, 1e6), estFilled(0, 1e6)]) {
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
    }
    expect(estCirc(0, Number.NaN)).toBe(0);
  });

  test("cross-shift: repeat + interleaved no-overcut identical", () => {
    const a = estCirc(0, 0.66);
    expect(estCirc(0, 0)).toBeCloseTo(95.944981, 5);
    expect(estCirc(0, 0.66)).toBe(a);
    expect(estAnn(0, 0.66)).toBe(estAnn(0, 0.66));
  });
});
