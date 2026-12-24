// V4.24 E1: port the V3 facing estimator to V4 — M1 regression test.
// The facing estimator mirrors V4's buildFacing move for move (a
// zigzag raster + a contour pass per level, every run re-entered
// from clearance with a full feed down), not V3's: V4 has no
// rapid-to-approach, so V3's (1+drop)/level plunge term is off by
// ~47x here and is deliberately NOT ported. Expected values are
// from the first-hand audit in battery_v424e1 §1 (five jobs,
// re-planned + toolpaths regenerated on the base tree; candidate
// model validated at mean |error| 2.8%, max 10.8% vs motion).
//
// Run: bun test lib/pipeline/facing_est.test.ts (pure, no kernel).
import { describe, test, expect } from "bun:test";
import {
  estPocket,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  adaptive_clearing: false, // v428fullpasspinsweep: conventional-model pins; adaptive default-ON reprices morph pockets x1.1/chip-factor (fullpass_pin_sweep.test.ts)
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

function facingLayer(
  layer: string,
  part: string,
  cutDepth: number,
  est: PlanInputLayer["est"],
): PlanInputLayer {
  return { layer, part, operation: "facing", start_depth: 0, cut_depth: cutDepth, est };
}

describe("facing estimator (V4.24 E1)", () => {
  const st = toolplanSettings(CFG);
  st._part_z_top = {};

  test("container P02 circle, 1 level: raster + contour + full feed-down entries", () => {
    // Ø100 circle, depth 2, EM12.70 (feed 30, plunge 10, stepdown 3,
    // stepover 5.08). Motion 71.97 s (feed 39.46 + plunge 14.0 +
    // rapid 9.37 + arc 9.14); the old pocket-MRR price was 59.4 s.
    // Contour factors: sharp 0, one arc [2π, 50] — a circle's
    // offset shrinks by its angle, so the price must not move vs
    // the 2π fallback: the contour-shrink slice's guard (see the
    // P08 test below).
    const L = facingLayer("P02_P02__FACING", "P02_P02", 2, {
      area_mm2: 7500,
      perimeter_mm: 314.159,
      min_width_mm: 100,
      depth_mm: 2,
      bbox_mm: [163.1, 32.7, 263.1, 132.7],
      loop_count: 1,
      contour_sharp: 0,
      contour_arcs: [[6.283, 50]],
    });
    expect(estPocket(L, makeEndmill(12.7, st), st)).toBeCloseTo(70.7, 0);
  });

  test("machined rectangle, 1 level: contour priced by Steiner, raster by line count", () => {
    // 120x80, depth 1, EM12.70. Motion 79.20 s; old price 75.0 s.
    // Contour 346.4 mm = perim - 2*pi*toolR exactly (smooth outline).
    // Contour factors: sharp 0, four arcs [π/2, 8] — the outline
    // is a rounded rect, its arcs shrink by their angle, its
    // straight edges do not shorten — so the factor is 2π, NOT
    // the classifier shrink 8.0: the contour-shrink slice's guard
    // against the naive shrink-port, which would price this
    // contour 335.5 mm.
    const L = facingLayer("FACING", "MACHINED", 1, {
      area_mm2: 9543.895,
      perimeter_mm: 386.265,
      min_width_mm: 80,
      depth_mm: 1,
      bbox_mm: [-60, -40, 60, 40],
      loop_count: 1,
      contour_sharp: 0,
      contour_arcs: [
        [1.571, 8],
        [1.571, 8],
        [1.571, 8],
        [1.571, 8],
      ],
    });
    expect(estPocket(L, makeEndmill(12.7, st), st)).toBeCloseTo(79.8, 0);
  });

  test("eight_parts P08 small rectangle, 1 level", () => {
    // 30x20, depth 3, EM6.35. Motion 17.00 s; old price 11.7 s.
    // Contour 74.6 mm = perim - 8*toolR (rectangular corners);
    // Steiner 2*pi over-prices it by 5.45 mm — the E1 follow-up (b)
    // gap (battery_v424facing_shrink §1: the generator's offset
    // loop measures 74.600, true factor 8.0000, on the real DXF
    // loop). Contour factors: sharp 8, no arcs (a sharp rectangle
    // has none — the field is omitted, as the classifier omits
    // it). Priced at precision 1: base exact 16.620970,
    // corrected = base + (2π−8)·3.175/30 = 16.439274 (RED on the
    // base tree, which ignores the fields).
    const L = facingLayer("P08_P08__FACING", "P08_P08", 3, {
      area_mm2: 597.917,
      perimeter_mm: 100,
      min_width_mm: 20,
      depth_mm: 3,
      bbox_mm: [550.25, 26.35, 580.25, 46.35],
      loop_count: 1,
      contour_sharp: 8,
    });
    expect(estPocket(L, makeEndmill(6.35, st), st)).toBeCloseTo(16.4, 1);
  });

  test("kookabus P02 deep facing, 30 levels: plunge dominates", () => {
    // Depth 88.1 in 30 levels, EM6.35. Motion 15072.99 s (feed
    // 6389 + plunge 7098 + rapid 1581); old price 6255.7 s.
    // Known residual: 4 edgeYs inset lines the est cannot see,
    // so the model prices 41 lines + 1 contour vs 45 + 1 true
    // (-8.4% vs motion — inside the +/-25% bar, filed not fixed).
    // Contour factors: sharp 0, four arcs [π/2, 4]. At EM6.35
    // (toolR 3.175) the r=4 arcs SURVIVE (3.175 < 4), so the
    // contour is perim − 2π·toolR = 470.184 mm — the same as the
    // 2π fallback, and the price returns to the base exact
    // 13803.742006 (scratch estPocket run, Dec 6, 2026). M1
    // pinned this test at 13801.7 on the single-number
    // contour_shrink 6.919 — WRONG for EM6.35: that factor is
    // the EM12.70 (vanish) value, and the factor is
    // tool-dependent, so the M1 pin is corrected here, not
    // carried. The vanish case is the new EM12.70 test below.
    const L = facingLayer("P02_P02__FACING", "P02_P02", 88.1, {
      area_mm2: 14580.925,
      perimeter_mm: 490.133,
      min_width_mm: 105.5,
      depth_mm: 88.1,
      bbox_mm: [183.05, 26.35, 322.05, 131.85],
      loop_count: 1,
      contour_sharp: 0,
      contour_arcs: [
        [1.571, 4],
        [1.571, 4],
        [1.571, 4],
        [1.571, 4],
      ],
    });
    expect(estPocket(L, makeEndmill(6.35, st), st)).toBeCloseTo(13803.7, 0);
  });

  test("kookabus P02, EM12.70: the r=4 arcs vanish and the contour swings", () => {
    // The same outline at EM12.70 (toolR 6.35): the r=4 arcs
    // VANISH (6.35 ≥ 4). The contour used to miter (446.200 mm,
    // audit_facing2) and leave a full-depth crescent at every
    // corner — the kookabus P02 above-top residue at EM9.53
    // (14.949 mm³ counted, v426p02facing §0). The generator now
    // swings the centre around each vanished arc's centre
    // (ρ = toolR−r = 2.35, detour sweep 2π−θ, lines run ρ past
    // the miter): contour +4·ρ·(2·tan(θ/2)+2π−θ) = +63.1 mm per
    // level, +63.1 s over 30 levels at feed 30 on the miter
    // price 6984.237041 (Dec 6 scratch runs) = 7047.3. RED on
    // the base tree, which prices the miter.
    const L = facingLayer("P02_P02__FACING", "P02_P02", 88.1, {
      area_mm2: 14580.925,
      perimeter_mm: 490.133,
      min_width_mm: 105.5,
      depth_mm: 88.1,
      bbox_mm: [183.05, 26.35, 322.05, 131.85],
      loop_count: 1,
      contour_sharp: 0,
      contour_arcs: [
        [1.571, 4],
        [1.571, 4],
        [1.571, 4],
        [1.571, 4],
      ],
    });
    expect(estPocket(L, makeEndmill(12.7, st), st)).toBeCloseTo(7047.3, 0);
  });

  test("kookabus P02 prices the same with the merged-job part tops", () => {
    // The facing gap is clearance minus STOCK top (5.0 mm — the
    // generator's `clearanceZ = stockTop + 5.0`), not clearance
    // minus part top: kookabus has a third part P03 at z=100, so
    // clearanceGapMm is 93.1 mm for P02, and the old estimator
    // priced its plunges/rapids from that (plan 6255.7 s vs
    // 5938.6 s with empty tops). The true entry plunge is
    // 5 + cumDrop per level (verified: 46 entries x 1543.1 mm =
    // 70,982.6 mm exactly). A facing price must not move with
    // the part-top map.
    const stTops = toolplanSettings(CFG);
    stTops._part_z_top = { P01_P01: 21.8, P02_P02: 11.9, P03_P03: 100 };
    const L = facingLayer("P02_P02__FACING", "P02_P02", 88.1, {
      area_mm2: 14580.925,
      perimeter_mm: 490.133,
      min_width_mm: 105.5,
      depth_mm: 88.1,
      bbox_mm: [183.05, 26.35, 322.05, 131.85],
      loop_count: 1,
      contour_sharp: 0,
      contour_arcs: [
        [1.571, 4],
        [1.571, 4],
        [1.571, 4],
        [1.571, 4],
      ],
    });
    expect(estPocket(L, makeEndmill(6.35, stTops), stTops)).toBeCloseTo(13803.7, 0);
  });

  test("control: the same geometry as a pocket still prices by the pocket model", () => {
    // The dispatch is by operation, not by geometry: a pocket
    // layer with the container facing's outline keeps the old
    // MRR-based price (59.4 s in the plan; pinned here to the
    // value estPocket computes on the base tree).
    const L = facingLayer("P02_P02__FACING", "P02_P02", 2, {
      area_mm2: 7500,
      perimeter_mm: 314.159,
      min_width_mm: 100,
      depth_mm: 2,
      bbox_mm: [163.1, 32.7, 263.1, 132.7],
      loop_count: 1,
    });
    const pocket = { ...L, operation: "pocket" as const };
    expect(estPocket(pocket, makeEndmill(12.7, st), st)).toBeCloseTo(59.4, 0);
  });
});

// V4.24 facing-vanish (facing-shrink follow-up (a)): when the tool
// radius exceeds half the shortest side of a sharp-cornered facing
// outline, estFacing's contour formula stays positive after the
// generator's offsetLoop returns null — eight_parts P07 20x12 at
// d=6.35 prices a 13.2 mm contour the generator never emits
// (battery_v424facing_shrink §5(a); reproduced first-hand in
// probe_vanish.ts: formula 13.200 mm, offsetLoop null). The fix is
// a vanish test on the sharp sum: the contour is 0 when the offset
// collapses (the theta>=pi arc pinch already exists; the sharp
// case needs its own). Expected values are the corrected prices
// measured with contour_sharp=16 on the BASE tree (which forces
// the contour to 0 with everything else identical) — NOT motion:
// the generator emits no contour here, and no raster lines in
// orientation A either (tool too large for the outline), so the
// true price is 0. RED on the base tree, which prices the phantom
// contour. The P08 guard (above) must NOT move: its min_width
// 20 mm exceeds 2d = 6.35 mm.
describe("facing estimator sharp-rect vanish (V4.24 facing-vanish)", () => {
  const st = toolplanSettings(CFG);
  st._part_z_top = {};

  test("eight_parts P07 20x12, EM12.70: the contour has vanished, price 0", () => {
    // Depth 3, 1 level. The 12 mm side is y (h=12 <= 2d=12.7),
    // so the raster has no lines either — entries 0, the whole
    // facing emits no moves. Base prices the phantom 13.2 mm
    // contour at 1.644400 s — RED by 1.64 s.
    const L = facingLayer("P07_P07__FACING", "P07_P07", 3, {
      area_mm2: 240,
      perimeter_mm: 64,
      min_width_mm: 12,
      depth_mm: 3,
      bbox_mm: [0, 0, 20, 12],
      loop_count: 1,
      contour_sharp: 8,
    });
    expect(estPocket(L, makeEndmill(12.7, st), st)).toBeCloseTo(0, 0);
  });

  test("eight_parts P07 20x12, EM12.70, long side vertical: only the contour vanishes", () => {
    // The same outline with the 12 mm side on x (h=20 > 2d): the
    // raster lines survive and only the contour term vanishes —
    // this isolates the contour fix. Base 4.989200 s, corrected
    // 3.443200 s (probe_vanish.ts, sharp=16 measurement) — RED
    // by 1.546 s, the contour term exactly (cut 0.44 + plunge
    // 0.8 + rapid 0.306).
    const L = facingLayer("P07_P07__FACING", "P07_P07", 3, {
      area_mm2: 240,
      perimeter_mm: 64,
      min_width_mm: 12,
      depth_mm: 3,
      bbox_mm: [0, 0, 12, 20],
      loop_count: 1,
      contour_sharp: 8,
    });
    expect(estPocket(L, makeEndmill(12.7, st), st)).toBeCloseTo(3.4, 1);
  });

  test("boundary: 20x12.7 at EM12.70, 2d == min_width exactly, price 0", () => {
    // 2d == min_width: the inset degenerates to a 7.3x0 line
    // (zero area), offsetLoop returns null — the vanish test is
    // >=, not >. Base 1.705067 s — RED by 1.71 s.
    const L = facingLayer("X__FACING", "X", 3, {
      area_mm2: 254,
      perimeter_mm: 65.4,
      min_width_mm: 12.7,
      depth_mm: 3,
      bbox_mm: [0, 0, 20, 12.7],
      loop_count: 1,
      contour_sharp: 8,
    });
    expect(estPocket(L, makeEndmill(12.7, st), st)).toBeCloseTo(0, 0);
  });
});

// V4.14 follow-up (a): P02 estimator over-price — the estimator prices the
// facing round joins unconditionally (+22.674 mm per level at d=3.175), but
// the generator's gouge guard refuses both of kookabus P02's notch corners
// (the join arc, radius d centred at the vertex, would come within d−0.05
// of the opposite notch wall 4 mm away), so the generator emits NO join arc
// on kookabus at all — the plan over-prices a contour the generator never
// cuts (battery_v424facing_wedge §3–§4: +45.4 s on the home-config kookabus
// plan, motion byte-identical). The fix is per-junction clearance
// (contour_round_joins): the estimator charges a round join only where the
// generator will actually emit one. This test pins the gap at the estFacing
// level: the as-classified P02 facing est (contour_round 7.142 — two 90°
// notch joins, 2×3.5708) must price the contour at 470.184 mm/level — the
// no-round price 13803.7, the E1 pin above — not the 492.858 mm/level the
// scalar round term prices. RED on the base tree, which prices the scalar
// unconditionally (13826.4). M2 adds the contour_round_joins list to the
// fixture (both joins refused at d=3.175 — dMax 2.026, the guard threshold
// (4+0.05)/2 = 2.025 as bisected on the sampled guard, see contourFactors'
// roundJoins) and the pin holds without moving.
describe("facing estimator P02 over-price (V4.14 follow-up (a))", () => {
  const st = toolplanSettings(CFG);
  st._part_z_top = {};

  test("kookabus P02, EM6.35: the two shadowed notch joins price 0", () => {
    // Depth 88.1 in 30 levels, EM6.35 — the E1 P02 fixture plus the
    // as-classified contour_round. The r=4 arcs survive (3.175 < 4),
    // so the true contour is perim − 2π·toolR = 470.184 mm/level and
    // the price is the E1 pin 13803.7; the scalar round term adds
    // 30 × 22.674 / 30 = 22.7 s of contour the generator never cuts.
    const L = facingLayer("P02_P02__FACING", "P02_P02", 88.1, {
      area_mm2: 14580.925,
      perimeter_mm: 490.133,
      min_width_mm: 105.5,
      depth_mm: 88.1,
      bbox_mm: [183.05, 26.35, 322.05, 131.85],
      loop_count: 1,
      contour_sharp: 0,
      contour_round: 7.142,
      contour_round_joins: [
        [1.571, 2.026],
        [1.571, 2.026],
      ],
      contour_arcs: [
        [1.571, 4],
        [1.571, 4],
        [1.571, 4],
        [1.571, 4],
      ],
    });
    expect(estPocket(L, makeEndmill(6.35, st), st)).toBeCloseTo(13803.7, 0);
  });

  test("kookabus P02, EM12.70: the joins stay refused and the arcs vanish", () => {
    // The same outline at EM12.70 (toolR 6.35): the joins are refused
    // a fortiori (6.35 > 2.026) and the r=4 arcs VANISH, so the contour
    // swing (v426p02facing) — the E1 EM12.70 pin 7047.3, unchanged by
    // the round list (the scalar would have added 6.35 × 7.142 = 45.4 mm
    // per level, +45.4 s over 30 levels at feed 30).
    const L = facingLayer("P02_P02__FACING", "P02_P02", 88.1, {
      area_mm2: 14580.925,
      perimeter_mm: 490.133,
      min_width_mm: 105.5,
      depth_mm: 88.1,
      bbox_mm: [183.05, 26.35, 322.05, 131.85],
      loop_count: 1,
      contour_sharp: 0,
      contour_round: 7.142,
      contour_round_joins: [
        [1.571, 2.026],
        [1.571, 2.026],
      ],
      contour_arcs: [
        [1.571, 4],
        [1.571, 4],
        [1.571, 4],
        [1.571, 4],
      ],
    });
    expect(estPocket(L, makeEndmill(12.7, st), st)).toBeCloseTo(7047.3, 0);
  });

  test("control: free joins price the round term (eight_parts P08 rectangle)", () => {
    // The same shape as the E1 P08 test (30x20, depth 3, EM6.35, 1 level)
    // with its four 90° joins free (dMax 9999 — no wall within reach):
    // the contour is perim − 8·toolR + 14.283·toolR = 119.9 mm and the
    // price rises by the round term, 3.175 × 14.283 / 30 ≈ 1.51 s over
    // the no-round 16.44. This is the wedge's eight_parts behaviour —
    // the estimator must still price the fix exactly where the generator
    // emits the arcs (est +16.2 vs motion +16.3 on the plan).
    const L = facingLayer("P08_P08__FACING", "P08_P08", 3, {
      area_mm2: 597.917,
      perimeter_mm: 100,
      min_width_mm: 20,
      depth_mm: 3,
      bbox_mm: [550.25, 26.35, 580.25, 46.35],
      loop_count: 1,
      contour_sharp: 8,
      contour_round: 14.283,
      contour_round_joins: [
        [1.571, 9999],
        [1.571, 9999],
        [1.571, 9999],
        [1.571, 9999],
      ],
    });
    expect(estPocket(L, makeEndmill(6.35, st), st)).toBeCloseTo(17.95, 1);
  });
});

// V4.16 facing-edgeYs (F12 follow-up (b) / E1 follow-up (a)): the
// facing estimator does not mirror facingRaster's edgeYs inset lines
// (ey ± toolR for horizontal edges), so outlines with intermediate
// horizontal edges under-price by ~1 line per edge — kookabus P02 by
// 4 lines / −1205 s, eight_parts P04 by 2 lines / −15 s (measured
// first-hand, battery_v424facing_edgeys §1). The `edge_ys_mm` field
// reaches the estimator through a cast here (RED on the base tree —
// the field is not typed yet); M2 types it and the casts go away.
// Expected values are the probe-computed post-fix model prices
// (predict.ts, an independent reimplementation of estFacing's
// arithmetic that reproduces all 13 base plan prices within
// ±0.045 s) — NOT motion: the fix prices the inset lines, and the
// residual vs motion is the pre-existing E1 rapid model (+47.39 s
// on P02: a phantom retract per level + the horizontal mis-split —
// filed as a follow-up, §1/§4), so P02 pins 8240.95 against motion
// 8193.56, and P04 pins 136.97 against motion 138.45 (−1.47 s).
// The `edge_ys_mm` field is typed now (M2); the M1 casts are gone.
describe("facing estimator edgeYs inset lines (V4.16 facing-edgeYs)", () => {
  const st = toolplanSettings(CFG);
  st._part_z_top = {};

  test("kookabus P02, EM12.70, 30 levels: 4 inset lines from 2 edges", () => {
    // Depth 88.1 in 30 levels. Generator lines 24 = 20 grid+boundary
    // + 4 inset (edges at local y 43.025 / 60.475, each giving both
    // sides). Base prices 6988.3 (20 lines) — RED by 1252.7 s.
    const L = facingLayer("P02_P02__FACING", "P02_P02", 88.1, {
      area_mm2: 14580.925,
      perimeter_mm: 490.133,
      min_width_mm: 105.5,
      depth_mm: 88.1,
      bbox_mm: [183.05, 26.35, 322.05, 131.85],
      loop_count: 1,
      edge_ys_mm: [43.025, 60.475],
    });
    expect(estPocket(L, makeEndmill(12.7, st), st)).toBeCloseTo(8240.95, 0);
  });

  test("kookabus P02, EM6.35, 30 levels: the same edges at the finer stepover", () => {
    // The same outline at the finer tool (stepover 2.54, toolR
    // 3.175): the grid+boundary predictor counts 41 lines and the
    // generator runs 45 — the same 4 inset lines (the insets sit
    // at 39.85/46.20 and 57.30/63.65, none near a grid line).
    // Base prices 13803.7 (41 lines) — the E1 test below pins the
    // no-field fallback at that value. Motion 15072.99 s; the fix
    // lands +4.27 s off it (the rapid model again, smaller here
    // because the horizontal proxy errs less at the fine stepover).
    const L = facingLayer("P02_P02__FACING", "P02_P02", 88.1, {
      area_mm2: 14580.925,
      perimeter_mm: 490.133,
      min_width_mm: 105.5,
      depth_mm: 88.1,
      bbox_mm: [183.05, 26.35, 322.05, 131.85],
      loop_count: 1,
      edge_ys_mm: [43.025, 60.475],
    });
    expect(estPocket(L, makeEndmill(6.35, st), st)).toBeCloseTo(15077.26, 0);
  });

  test("eight_parts P04, EM6.35, 3 levels: 2 inset lines from 1 edge", () => {
    // Depth 7 in 3 levels. Generator lines 17 = 15 grid+boundary +
    // 2 inset (edge at y 46.35, giving 43.175 / 49.525). Base prices
    // 123.5 (15 lines) — RED by 13.4 s.
    const L = facingLayer("P04_P04__FACING", "P04_P04", 7, {
      area_mm2: 1496.528,
      perimeter_mm: 180,
      min_width_mm: 40,
      depth_mm: 7,
      bbox_mm: [269.45, 26.35, 319.45, 66.35],
      loop_count: 1,
      edge_ys_mm: [46.35],
    });
    expect(estPocket(L, makeEndmill(6.35, st), st)).toBeCloseTo(136.97, 0);
  });

  test("control: rectangle edges at the bbox gate to the boundary lines", () => {
    // 120x80, depth 1, EM12.70. The outline's horizontal edges are
    // its top/bottom (y ±40); their insets coincide with yBot/yTop
    // and the near-line gate suppresses them — the price must not
    // move. Passes on the base tree (the field is ignored there)
    // AND after the fix (the gate suppresses both insets).
    const L = facingLayer("FACING", "MACHINED", 1, {
      area_mm2: 9543.895,
      perimeter_mm: 386.265,
      min_width_mm: 80,
      depth_mm: 1,
      bbox_mm: [-60, -40, 60, 40],
      loop_count: 1,
      edge_ys_mm: [-40, 40],
    });
    expect(estPocket(L, makeEndmill(12.7, st), st)).toBeCloseTo(79.8, 0);
  });
});

// v426swingprice (p02facing §4.2): gouge-guard-refused swing
// over-price. A 40x11 rounded rect with r=4 corners: at EM9.53
// (R=4.7625) the vanished-arc swing's samples come within
// R-0.05 of the opposite corner arc's endpoint (5.0 mm from the
// arc centre; guard flips at R ~4.525), so the generator keeps
// the miter at all four corners — flown contour 63.900 mm
// at R=4.7625 (offset.test.ts). The estimator prices the
// swing growth unconditionally: at toolR 4.765 (EM9.53 dia
// 9.53) +4*0.765*(2+3pi/2) = +20.541 mm/level, +0.685 s at
// feed 30 on the 1-level price. RED on the base tree (8.168
// vs the flown-contour 7.483). M2 carries a per-arc
// dMax on contour_arcs ([theta, r, dMax] — 4.525 here, the
// contourFactors bisection on the guard, rounded to 3 dp as
// the classifier emits it; the contour_round_joins pattern)
// and the pin holds without moving; the EM8.80 control
// (R=4.4, below the flip — the generator swings, flown
// 77.540) must keep pricing the growth.
describe("facing estimator refused swing (v426swingprice)", () => {
  const st = toolplanSettings(CFG);
  st._part_z_top = {};
  const narrow = () =>
    facingLayer("X__FACING", "X", 3, {
      area_mm2: 426.265,
      perimeter_mm: 95.133,
      min_width_mm: 11,
      depth_mm: 3,
      bbox_mm: [0, 0, 40, 11],
      loop_count: 1,
      edge_ys_mm: [0, 11],
      contour_sharp: 0,
      contour_round: 0,
      contour_arcs: [
        [1.571, 4, 4.525],
        [1.571, 4, 4.525],
        [1.571, 4, 4.525],
        [1.571, 4, 4.525],
      ],
    });

  test("40x11 r4, EM9.53: the refused swings price 0", () => {
    expect(estPocket(narrow(), makeEndmill(9.53, st), st)).toBeCloseTo(7.48, 2);
  });

  test("control: 40x11 r4, EM8.80: the accepted swings still price", () => {
    expect(estPocket(narrow(), makeEndmill(8.8, st), st)).toBeCloseTo(8.01, 2);
  });
});

// v426kinkstub (miterkinkprice §4.1): surviving kink arc
// round-join stubs. A 40x40 outline with one r4 quarter arc
// whose line neighbours kink 8deg past tangent: at EM6.00
// (R=3, inside the emission window [2.592, 3.581]) the
// generator flies a round-join detour at both kink junctions,
// 2*3*(delta + 2*tan(delta/2)) = 1.677 mm/level longer than
// the miter baseline the estimator prices (flown contour
// 158.296 vs est 156.620, probe-measured). The layer carries
// the classifier's contour fields for that outline (rounded
// 3dp as emitted, delta 0.14) plus contour_kink_joins; depth
// 30 is 10 levels at feed 30, so the stub term is
// 10*1.681/30 = 0.560 s on the base price 667.354. RED on
// the base tree (the field is typed but not priced). The
// EM5.00 control (R=2.5, below the window) must keep the
// miter price.
describe("facing estimator kink-join stubs (v426kinkstub)", () => {
  const st = toolplanSettings(CFG);
  st._part_z_top = {};
  const kink8 = () =>
    facingLayer("X__FACING", "X", 30, {
      area_mm2: 1414.425,
      perimeter_mm: 148.872,
      min_width_mm: 40,
      depth_mm: 30,
      bbox_mm: [0, 0, 40, 40],
      loop_count: 1,
      edge_ys_mm: [40],
      contour_sharp: 5.757,
      contour_round: 9.91,
      contour_arcs: [[1.571, 4]],
      contour_round_joins: [
        [1.431, 17.581],
        [1.571, 17.495],
        [1.431, 17.581],
      ],
      contour_kink_joins: [
        [0.14, 2.592, 3.581],
        [0.14, 2.592, 3.581],
      ],
    });

  test("kink8, EM6.00: both stub detours price", () => {
    expect(estPocket(kink8(), makeEndmill(6, st), st)).toBeCloseTo(667.91, 2);
  });

  test("control: kink8, EM5.00 (below the window): miter price stands", () => {
    expect(estPocket(kink8(), makeEndmill(5, st), st)).toBeCloseTo(1090.04, 2);
  });
});

// v426swingnontangent (swingprice §4.1): non-tangent/arc-
// neighbour swing refusal. The generator's emission geometry
// (natural ends on the rho circle, miter on both offset
// neighbour segs, neighbour survival, gouge guard) makes the
// swing an interval [dMin, dMax] in tool radius: a 2deg kink
// at an r4 corner refuses below R~5.2 (natural-end deviation
// decreasing in R) and emits above it, a 5deg kink never
// emits, a tangent arc neighbour guard-refuses above its
// flip. contour_arcs carries [theta, r, dMax, dMin] when
// dMin > r (quad), [theta, r, dMax] otherwise; estFacing
// charges the growth only inside the interval. Fixture: 40x20
// layer, four r4 arcs with interval [5.2, 8] — EM9.53
// (toolR 4.765, below dMin) and EM8.80 (4.4) price no swing
// (12.371 / 14.634, the dMax=r price), EM12.70 (6.35, inside)
// prices the growth (11.444, the pair price). RED on base:
// the fourth element is ignored, EM9.53 reads 13.055.
describe("facing estimator swing interval (v426swingnontangent)", () => {
  const st = toolplanSettings(CFG);
  st._part_z_top = {};
  const layer = () =>
    facingLayer("X__FACING", "X", 3, {
      area_mm2: 800,
      perimeter_mm: 120,
      min_width_mm: 20,
      depth_mm: 3,
      bbox_mm: [0, 0, 40, 20],
      loop_count: 1,
      edge_ys_mm: [0, 20],
      contour_sharp: 0,
      contour_round: 0,
      contour_arcs: [
        [1.571, 4, 8, 5.2],
        [1.571, 4, 8, 5.2],
        [1.571, 4, 8, 5.2],
        [1.571, 4, 8, 5.2],
      ],
    });

  test("EM9.53 below dMin: the refused swings price 0", () => {
    expect(estPocket(layer(), makeEndmill(9.53, st), st)).toBeCloseTo(12.37, 2);
  });

  test("EM8.80 below dMin: the refused swings price 0", () => {
    expect(estPocket(layer(), makeEndmill(8.8, st), st)).toBeCloseTo(14.63, 2);
  });

  test("control: EM12.70 inside [dMin, dMax]: the swings price", () => {
    expect(estPocket(layer(), makeEndmill(12.7, st), st)).toBeCloseTo(11.44, 2);
  });
});

// v426miterkinkprice (swingnontangent §4.1): miter-baseline
// residual at non-tangent arc kinks. The vanished-arc miter
// term prices a tangent-neighbour corner; a 5deg kink at an
// r4 theta90 arc over-prices the flown miter contour by
// 0.194 mm/level at EM9.53 (affine in R: 0.524 at EM12.70,
// 1.053 at EM17.78 past 2r), and an adjacent r10+r4 pair
// both dropped over-prices by 1.952 mm/level at EM25.40 (rounded descriptor) —
// measured flown-vs-estimator in battery_v426miterkinkprice
// §0 (probe0/2, chain form exact). contour_arc_clusters
// carries the cluster geometry (arcs + kink deltas +
// contour_arcs indices, classifier-rounded 3dp here);
// estFacing adds the exact offset-chain correction, gated
// on no arc in the cluster charging swing growth — these
// fixtures carry dMax=r (swing refused) so the miter price
// is the flown price. 4 kink clusters / 2 adjacent clusters,
// depth 30 = 10 levels at feed 30. RED on base: the field
// is ignored (436.13 / 311.32 / 135.92).
describe("facing estimator miter kink price (v426miterkinkprice)", () => {
  const st = toolplanSettings(CFG);
  st._part_z_top = {};
  const kinkLayer = () =>
    facingLayer("X__FACING", "X", 30, {
      area_mm2: 1600,
      perimeter_mm: 160,
      min_width_mm: 40,
      depth_mm: 30,
      bbox_mm: [0, 0, 40, 40],
      loop_count: 1,
      edge_ys_mm: [0, 40],
      contour_sharp: 5.84,
      contour_round: 0,
      contour_round_joins: [],
      contour_arcs: [
        [1.571, 4, 4],
        [1.571, 4, 4],
        [1.571, 4, 4],
        [1.571, 4, 4],
      ],
      contour_arc_clusters: [0, 1, 2, 3].map((i) => ({
        arcs: [[1.571, 4]] as [number, number][],
        deltas: [0.087, 0.087],
        arc_indices: [i],
      })),
    });
  const adjLayer = () =>
    facingLayer("X__FACING", "X", 30, {
      area_mm2: 1600,
      perimeter_mm: 160,
      min_width_mm: 40,
      depth_mm: 30,
      bbox_mm: [0, 0, 40, 40],
      loop_count: 1,
      edge_ys_mm: [0, 40],
      contour_sharp: 6,
      contour_round: 0,
      contour_round_joins: [],
      contour_arcs: [
        [0.785, 10, 10],
        [0.785, 4, 4],
        [0.785, 10, 10],
        [0.785, 4, 4],
      ],
      contour_arc_clusters: [
        {
          arcs: [
            [0.785, 10],
            [0.785, 4],
          ] as [number, number][],
          deltas: [0, 0, 0],
          arc_indices: [0, 1],
        },
        {
          arcs: [
            [0.785, 10],
            [0.785, 4],
          ] as [number, number][],
          deltas: [0, 0, 0],
          arc_indices: [2, 3],
        },
      ],
    });

  test("kink5 x4, EM9.53 refused swing: miter price exact", () => {
    expect(estPocket(kinkLayer(), makeEndmill(9.53, st), st)).toBeCloseTo(435.87, 2);
  });

  test("kink5 x4, EM12.70: correction grows with R", () => {
    expect(estPocket(kinkLayer(), makeEndmill(12.7, st), st)).toBeCloseTo(310.62, 2);
  });

  test("kink5 x4, EM17.78 past 2r: miter stands, correction applies", () => {
    expect(estPocket(kinkLayer(), makeEndmill(17.78, st), st)).toBeCloseTo(216.38, 2);
  });

  test("adjacent r10+r4 x2, EM25.40 both dropped: exact", () => {
    expect(estPocket(adjLayer(), makeEndmill(25.4, st), st)).toBeCloseTo(134.61, 2);
  });
});
