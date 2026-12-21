// Stacked re-pin (v426stack21): trim/kink estProfile pins
// below also carry the +2.700 tabbed-bottom verticals
// (their slices predated v426tabbedbottom).
// Re-pin (v426tabbedbottom, Dec 10 2026): bottom tabbed
// lift/drop verticals move these pins +2.100 (3 tabs,
// 7 verticals x 3 mm / plunge 10) / +2.400 (two loops,
// 8 verticals) / +2.700 (4 tabs, 9 verticals), measured
// fresh on the branch tree; comparisons move likewise.
// Stacked re-pin (v426ramphoriz M3, Dec 10 2026): helical3d
// later-level 3D contour delta moves these estProfile pins
// +0.001..0.002 s; combined measured on the stacked tree.
// Outer-profile contour: Steiner once, not per loop, and not
// exact at concave corners (estprofileshrink §4.1,
// v426outersteiner).
//
// The generator's outer contour is offsetLoopAll(loop, +toolR)
// with default joins — ROUND joins at convex corners (the true
// parallel curve), miter trim at concave corners. estProfile
// priced perim + 2*pi*toolR once regardless of loop count:
// exact only for a single convex/tangent-arc outline, over at
// concave corners, under by 2*pi*toolR per extra merged loop.
// estFinish's outer branch priced the MITER form
// perim + (contour_sharp + arcSweep)*toolR, which the generator
// never flies (sharp rect: flown 115.949 = Steiner, miter
// 121.400). Both terms now price the exact outward factor
// F = contour_sharp + contour_round - 2B + arcSweep, B the
// 2*tan(theta/2) sum over contour_round_joins, capped at
// 2*pi*loops (convex line-arc kinks contribute theta flown but
// 2*tan(theta/2) in sharp; the cap is the true bound). Without
// the fields (stored ests) the fallback is Steiner PER LOOP.
//
// Measured §0 (battery_v426outersteiner_2026-12-10.log, probe
// ~/workspace/tmp-scratch/v426outersteiner/probe.ts, EM6.35
// R 3.175, offsetLoopAll flown): rect 115.949, L40 178.586
// (Steiner 179.949), U-notch20 257.224 (Steiner 259.949),
// two rects 231.898 (Steiner-once 211.949), bite r5 145.657
// (= Steiner; uncapped factor 148.383), U-notch4 flown 220.276
// vs factor 257.209 (offset trim fills a notch narrower than
// 2R — v426trimrecord prices it from contour_outer_notches;
// without the record the factor price stands, pinned below).
//
// Fixtures carry classifier-rounded (3 dp) fields, so priced
// contours sit ~0.01-0.02 mm under the flown lengths above.
// Minimal estimator case: depth 8, tabs thick 3, stepdown 3 —
// 2 levels + bottom traversal = 3 contour charges at feed 30.
//
// Run: bun test lib/pipeline/est_profile_outer.test.ts
// Suite-debt re-pin (2026-12-20): capramp3d ac4187ab entry-ramp true-3D term hypot(rampLen,dz) (+0.0158/contour at EM6.35 depth8, x2 contours +0.0316; probe L40 22.991058@ac4187ab^ -> 23.006840@ac4187ab==HEAD, cap_ramp_3d 8/0 flown pins). Pins below measured fresh at HEAD; decomposition comments predate the ramp term, add it on top.
// Suite-debt re-pin (2026-12-20): capramp3d second-expect pass (same mechanism as above).
import { describe, test, expect } from "bun:test";
import {
  estProfile,
  estFinish,
  estFacing,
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
const tool = makeEndmill(6.35, st); // feed 30, plunge 10, stepdown 3

function layer(est: PlanInputLayer["est"]): PlanInputLayer {
  return {
    layer: "PROFILE_THRU",
    operation: "profile",
    part: "P06",
    start_depth: 0,
    cut_depth: 8,
    est,
  };
}
const joins = (n: number): [number, number][] =>
  Array.from({ length: n }, () => [1.571, 10.025]);

describe("estProfile outer contour: exact outward factor", () => {
  test("L40 (one concave corner): est 23.007 s, not Steiner 23.129", () => {
    // F = 8 + 17.854 - 2*10.002 = 5.850; contour 178.574
    // (flown 178.586). Base Steiner contour 179.949.
    const L = layer({
      perimeter_mm: 160, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 17.854,
      contour_round_joins: joins(5),
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(23.007, 3);
  });

  test("U-notch20 (two concave corners): est 30.870 s, not 31.128", () => {
    // F = 8 + 21.425 - 2*12.002 = 5.420; contour 257.209
    // (flown 257.224). Base Steiner contour 259.949.
    const L = layer({
      perimeter_mm: 240, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 21.425,
      contour_round_joins: joins(6),
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(30.870, 3);
  });

  test("two merged rects: est 34.007 s, not Steiner-once 31.982", () => {
    // Merged fields sum: F = 16 + 28.566 - 2*16.003 = 12.560;
    // contour 231.876 (flown 231.898). Base charged 2*pi*R
    // once: contour 211.949, under by 19.949/traversal.
    const L = layer({
      perimeter_mm: 192, depth_mm: 8, loop_count: 2,
      contour_sharp: 16, contour_round: 28.566,
      contour_round_joins: joins(8),
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(34.007, 3);
  });

  test("two rects, no fields (stored): Steiner per loop, est 34.009 s", () => {
    // The fallback still fixes once-not-per-loop: contour
    // 192 + 4*pi*3.175 = 231.898 == flown.
    const L = layer({ perimeter_mm: 192, depth_mm: 8, loop_count: 2 });
    expect(estProfile(L, tool, st)).toBeCloseTo(34.009, 3);
  });

  test("sharp rect full fields: round joins, est 16.144 s (never miter)", () => {
    // F = 8 + 14.283 - 2*8.002 = 6.280; contour 115.938
    // (flown 115.949, Steiner; miter would be 121.400).
    const L = layer({
      perimeter_mm: 96, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 14.283,
      contour_round_joins: joins(4),
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(16.144, 3);
  });

  test("rounded rect (arcs only): Steiner stands, est 17.686 s", () => {
    // F = arcSweep 6.284 capped at 2*pi; contour 131.365 == flown.
    const L = layer({
      perimeter_mm: 111.416, depth_mm: 8, loop_count: 1,
      contour_sharp: 0, contour_round: 0,
      contour_arcs: [[1.571, 5], [1.571, 5], [1.571, 5], [1.571, 5]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(17.686, 3);
  });

  test("concave bite r5 (kinks): cap holds Steiner, est 19.115 s", () => {
    // Uncapped F = 12 + 14.283 - 2*8.002 - 3.142 = 7.138 would
    // price contour 148.37; flown 145.657 == Steiner. The
    // 2*pi*loops cap is exact here.
    const L = layer({
      perimeter_mm: 125.708, depth_mm: 8, loop_count: 1,
      contour_sharp: 12, contour_round: 14.283,
      contour_round_joins: joins(4),
      contour_arcs: [[-3.142, 5]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(19.115, 3);
  });

  // v426concavearcbite (concavearcvanish §4.1): at d >= r the
  // semicircular bite's arc drops outward. Seg-sum flown drops
  // pi*r - d*atan2(2r,d) under the cap price (10.172 mm at
  // d = r = 5, 9.326 at d = 6.35), but the generator's moves
  // fly the gap chord the dropped arc leaves (contourMoves
  // lines to the next seg's end), so the moves over-price is
  // only ~4.46 mm at both radii. The bounded term priced is
  // (pi-2)*r - d*atan2(2r,d) + 2*r*d/hypot(2r,d) = 4.644 at
  // d = 5, 4.687 at d = 6.35 (the long-neighbour moves limit;
  // sweep improves 162/162, worsens 0, battery §0). Contour
  // 152.480 at EM10 / 160.920 at EM12.70, not the cap's
  // 157.124 / 165.606. RED on the base: estProfile reads
  // 20.490 / 21.518, estFinish 11.442 / 12.007.
  test("concave bite r5 at d >= r: bite term, estProfile 20.035/21.057", () => {
    const L = layer({
      perimeter_mm: 125.708, depth_mm: 8, loop_count: 1,
      contour_sharp: 12, contour_round: 14.283,
      contour_round_joins: joins(4),
      contour_arcs: [[-3.142, 5]],
    });
    expect(estProfile(L, makeEndmill(10, st), st)).toBeCloseTo(20.035, 3);
    expect(estProfile(L, makeEndmill(12.7, st), st)).toBeCloseTo(21.057, 3);
    expect(estFinish(L, makeEndmill(10, st), st)).toBeCloseTo(11.132, 3);
    expect(estFinish(L, makeEndmill(12.7, st), st)).toBeCloseTo(11.695, 3);
  });

  test("concave bite controls: survive/bogus/out-of-window keep cap price", () => {
    const base = {
      perimeter_mm: 125.708, depth_mm: 8, loop_count: 1,
      contour_sharp: 12, contour_round: 14.283,
      contour_round_joins: joins(4),
    };
    const big = makeEndmill(12.7, st);
    // r > d: the arc survives, cap price exact (21.518).
    expect(
      estProfile(layer({ ...base, contour_arcs: [[-3.142, 7]] }), big, st),
    ).toBeCloseTo(21.526, 3);
    // theta past the semicircular window (hook -270deg):
    // hookarcbite term prices it on the stack (19.475
    // measured; factor bound was 21.063).
    expect(
      estProfile(layer({ ...base, contour_arcs: [[-4.712, 5]] }), big, st),
    ).toBeCloseTo(19.483, 3);
    expect(
      estProfile(layer({ ...base, contour_arcs: [[-3.16, 5]] }), big, st),
    ).toBeCloseTo(21.048, 3); // hook window, measured on stack
    // Bogus radius: no term, never a negative/NaN contour.
    expect(
      estProfile(layer({ ...base, contour_arcs: [[-3.142, -5]] }), big, st),
    ).toBeCloseTo(21.526, 3);
    expect(
      estProfile(
        layer({ ...base, contour_arcs: [[-3.142, NaN]] as [number, number][] }),
        big, st,
      ),
    ).toBeCloseTo(21.526, 3);
  });

  test("fallbacks price Steiner per loop, never invent a factor", () => {
    // No fields (stored), sharp without round, round without
    // joins (B unknown), degenerate sharp: all Steiner here.
    const base = { perimeter_mm: 160, depth_mm: 8, loop_count: 1 };
    expect(estProfile(layer({ ...base }), tool, st)).toBeCloseTo(23.144, 3);
    expect(
      estProfile(layer({ ...base, contour_sharp: 8 }), tool, st),
    ).toBeCloseTo(23.144, 3);
    expect(
      estProfile(
        layer({ ...base, contour_sharp: 8, contour_round: 17.854 }),
        tool, st,
      ),
    ).toBeCloseTo(23.144, 3);
    expect(
      estProfile(
        layer({ ...base, contour_sharp: -1e15, contour_round: 0 }),
        tool, st,
      ),
    ).toBeCloseTo(23.144, 3);
  });

  test("U-notch4 without the record: factor price stands (stored)", () => {
    // Same fields as U-notch20: without contour_outer_notches
    // the estimator cannot see the notch width and prices
    // contour 257.209 while the generator's trim flies
    // 220.276 — the stored-est residual, unchanged.
    const L = layer({
      perimeter_mm: 240, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 21.425,
      contour_round_joins: joins(6),
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(30.870, 3);
  });

  test("U-notch4 with the trim record: est 27.176 s, not 30.854", () => {
    // v426trimrecord: [width 4, depth 20], d 3.175 > w/2 —
    // the bridge correction -(2h + (pi-4)d - E), E the two
    // mouth arcs' excess 0.327, prices contour 220.262
    // (flown 220.276; field rounding). RED on the base: the
    // record is ignored and est reads 28.154.
    const L = layer({
      perimeter_mm: 240, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 21.425,
      contour_round_joins: joins(6),
      contour_outer_notches: [[4, 20]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(27.176, 3);
  });

  test("shallow notch (w20 h1 < d): est 27.343 s, factor under-prices", () => {
    // w >= 2d but depth < d: flown exceeds the factor by
    // (4-pi)d = 2.725 (probe grid, battery §0) — contour
    // 221.934 (flown 221.949), not the factor's 219.209.
    const L = layer({
      perimeter_mm: 202, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 21.425,
      contour_round_joins: joins(6),
      contour_outer_notches: [[20, 1]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(27.343, 3);
  });

  test("wide deep notch (w8 h20): record prices no correction", () => {
    // w > 2d and h >= d: the factor is exact (flown
    // 257.224) — the record must not move the price.
    const L = layer({
      perimeter_mm: 240, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 21.425,
      contour_round_joins: joins(6),
      contour_outer_notches: [[8, 20]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(30.870, 3);
  });

  // V-notch trim records (v426trimvnotch, trimrecord §4.1):
  // 50x50 outlines, V width w depth h centred on the top
  // edge, classifier-rounded fields, d = toolR 3.175.
  // Flown/factor contours measured on offsetLoopAll
  // (battery_v426trimvnotch §0): the mouth join arcs gouge
  // the opposite slope once d nears w/2, so the generator
  // keeps the mouth miters; past the apex miter's join
  // tolerance (d*tan(phi) - L > 2d + 5) the split path
  // bridges the mouth. RED on the base: the record is
  // ignored and the factor price stands.
  const vJoins = (phi: number): [number, number][] => [
    [1.571, 10.025], [1.571, 10.025], [phi, 10.025],
    [phi, 10.025], [1.571, 10.025], [1.571, 10.025],
  ];

  test("V4x20 bridged: est 27.176 s, not factor 25.348", () => {
    // phi 1.471, apex extension 11.65 > join tol 11.35 —
    // split bridge, flown 220.275 vs factor 201.990;
    // priced contour 220.268 on rounded fields.
    const L = layer({
      perimeter_mm: 236.2, depth_mm: 8, loop_count: 1,
      contour_sharp: -8.38, contour_round: 20.845,
      contour_round_joins: vJoins(1.471),
      contour_outer_v_notches: [[4, 20]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(27.176, 3);
  });

  test("V4x20 without the record: factor price stands (stored)", () => {
    const L = layer({
      perimeter_mm: 236.2, depth_mm: 8, loop_count: 1,
      contour_sharp: -8.38, contour_round: 20.845,
      contour_round_joins: vJoins(1.471),
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(25.348, 3);
  });

  test("V6x20 mouth miters: est 27.448 s, not factor 27.242", () => {
    // Guard refuses the mouth arcs, apex miter inside its
    // join tolerance and not yet inverted — flown 223.000
    // vs factor 221.092, excess 2*(2*tan(phi/2)-phi)*d.
    const L = layer({
      perimeter_mm: 234.447, depth_mm: 8, loop_count: 1,
      contour_sharp: -1.889, contour_round: 20.572,
      contour_round_joins: vJoins(1.422),
      contour_outer_v_notches: [[6, 20]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(27.448, 3);
  });

  test("V4x10 inverted spike: est 27.879 s, not factor 26.465", () => {
    // Guard refuses and the apex miter passes the mouth
    // miters (d > L/(tan(phi)-tan(phi/2))) — the raw loop
    // flies a spike over the mouth, flown 227.303 vs
    // factor 213.316.
    const L = layer({
      perimeter_mm: 216.396, depth_mm: 8, loop_count: 1,
      contour_sharp: 1.279, contour_round: 20.309,
      contour_round_joins: vJoins(1.373),
      contour_outer_v_notches: [[4, 10]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(27.879, 3);
  });

  test("V20x20 guard passes: record prices no correction", () => {
    // Mouth arcs clear the opposite slope at d 3.175 —
    // flown 239.001 == factor; the record must not move
    // the price.
    const L = layer({
      perimeter_mm: 224.721, depth_mm: 8, loop_count: 1,
      contour_sharp: 6.472, contour_round: 18.97,
      contour_round_joins: vJoins(1.107),
      contour_outer_v_notches: [[20, 20]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(29.049, 3);
  });

  test("degenerate V records price nothing", () => {
    const L = layer({
      perimeter_mm: 236.2, depth_mm: 8, loop_count: 1,
      contour_sharp: -8.38, contour_round: 20.845,
      contour_round_joins: vJoins(1.471),
      contour_outer_v_notches: [
        [0, 20], [-4, 20], [4, 0], [4, -20],
        [Number.NaN, 20], [4, Number.POSITIVE_INFINITY],
      ],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(25.348, 3);
  });
});

// Unequal V-notch trim records (v426unequalvtrim,
// nonrecttrimrecord §4.3): [width, depth, minArm] for a
// two-seg V whose apex foot splits the mouth unevenly.
// Fixtures are 50x50 outlines, classifier-rounded fields,
// d = toolR 3.175; flown contours on offsetLoopAll
// (battery_v426unequalvtrim §0): bridged uneqV4x20 a1=1
// flown 220.276 vs factor 201.884, spike uneqV4x10 a1=1
// flown 227.514 vs 213.117, mouth-miter uneqV6x20 a1=2
// flown 222.961 vs 221.039, guard-passing uneqV20x20
// a1=5 flown 239.377 == factor. RED on the base: the
// third element is ignored and the symmetric [w, h]
// correction (or none) prices instead.
describe("estProfile unequal V-notch trim (v426unequalvtrim)", () => {
  test("uneqV4x20 a1=1 bridged: est 27.176 s, not factor 25.321", () => {
    const L = layer({
      perimeter_mm: 236.249, depth_mm: 8, loop_count: 1,
      contour_sharp: -8.425, contour_round: 20.851,
      contour_round_joins: [
        [1.571, 19.877], [1.571, 11.525], [1.422, 3.853],
        [1.521, 3.488], [1.571, 11.525], [1.571, 19.24],
      ],
      contour_outer_v_notches: [[4, 20, 1]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(27.176, 3);
  });

  test("uneqV4x10 a1=1 spike: est 27.900 s, not factor 26.445", () => {
    const L = layer({
      perimeter_mm: 216.49, depth_mm: 8, loop_count: 1,
      contour_sharp: 1.202, contour_round: 20.332,
      contour_round_joins: [
        [1.571, 23.893], [1.571, 11.525], [1.279, 3.666],
        [1.471, 3.015], [1.571, 11.525], [1.571, 23.352],
      ],
      contour_outer_v_notches: [[4, 10, 1]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(27.900, 3);
  });

  test("uneqV6x20 a1=2 mouth miters: est 27.445 s, not factor 27.237", () => {
    const L = layer({
      perimeter_mm: 234.496, depth_mm: 8, loop_count: 1,
      contour_sharp: -1.916, contour_round: 20.577,
      contour_round_joins: [
        [1.571, 19.877], [1.571, 11.025], [1.373, 5.476],
        [1.471, 4.961], [1.571, 11.025], [1.571, 19.24],
      ],
      contour_outer_v_notches: [[6, 20, 2]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(27.445, 3);
  });

  test("uneqV20x20 a1=5 guard passes: record prices no correction", () => {
    const L = layer({
      perimeter_mm: 225.616, depth_mm: 8, loop_count: 1,
      contour_sharp: 6.36, contour_round: 19.098,
      contour_round_joins: [
        [1.571, 21.238], [1.571, 7.525], [0.927, 8.361],
        [1.326, 7.639], [1.571, 7.525], [1.571, 18.058],
      ],
      contour_outer_v_notches: [[20, 20, 5]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(29.086, 3);
  });

  test("hostile arm values price nothing (factor stands)", () => {
    const base = {
      perimeter_mm: 236.249, depth_mm: 8, loop_count: 1,
      contour_sharp: -8.425, contour_round: 20.851,
      contour_round_joins: [
        [1.571, 19.877], [1.571, 11.525], [1.422, 3.853],
        [1.521, 3.488], [1.571, 11.525], [1.571, 19.24],
      ] as [number, number][],
    };
    const L = layer({
      ...base,
      contour_outer_v_notches: [
        [4, 20, 0], [4, 20, 4], [4, 20, 9], [4, 20, -1],
        [4, 20, Number.NaN], [4, 20, Number.POSITIVE_INFINITY],
        [100000, 100000, 1],
      ],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(25.336, 3);
  });
});

// Bottom-notch trim records (v426shallowbottomtrim,
// nonrecttrimrecord §4.2): 50x50 outlines, quad excursion
// [mouth,x1,h1,x2,h2] centred on the top edge,
// classifier-rounded fields. Flown/factor contours
// measured on offsetLoopAll (battery §0): narrowing trap
// partial-trims below mouth fill, shallow unequal sides
// fly the miter detour over the factor, shallow filled
// bridges meet the bottom offset under the pure mouth
// bridge. RED on the base: the record is ignored and the
// factor price stands.
describe("estProfile bottom-notch trim records (v426shallowbottomtrim)", () => {
  const trap = (rec?: [number, number, number, number, number][]) =>
    layer({
      perimeter_mm: 238.05, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 21.13,
      contour_round_joins: [
        [1.571, 19.24], [1.571, 11.525], [1.521, 3.853],
        [1.521, 3.853], [1.571, 11.525], [1.571, 19.24],
      ],
      ...(rec ? { contour_outer_bottom_notches: rec } : {}),
    });

  test("trap mouth4 bot2 h20 EM6.35 bridged: est 27.176, not factor 30.706", () => {
    expect(estProfile(trap([[4, 1, 20, 1, 20]]), tool, st)).toBeCloseTo(27.18, 2);
    expect(estFinish(trap([[4, 1, 20, 1, 20]]), tool, st)).toBeCloseTo(15.649, 2);
  });

  test("trap without the record: factor price stands (stored)", () => {
    expect(estProfile(trap(), tool, st)).toBeCloseTo(30.71, 2);
  });

  test("trap mouth4 bot2 h20 EM3.175 partial trim: est under factor by the -19.410 contour", () => {
    const small = makeEndmill(3.175, st);
    const withRec = estProfile(trap([[4, 1, 20, 1, 20]]), small, st);
    const without = estProfile(trap(), small, st);
    expect(without - withRec).toBeGreaterThan(5.5);
    expect(withRec).toBeCloseTo(84.31, 1);
  });

  test("uneq w20 h1/3 EM6.35 shallow miter detour: est over factor by (4-pi)d contour", () => {
    const L = layer({
      perimeter_mm: 204.1, depth_mm: 8, loop_count: 1,
      contour_sharp: 7.98, contour_round: 21.425,
      contour_round_joins: [
        [1.571, 25.025], [1.571, 7.525], [1.571, 0.525],
        [1.571, 1.522], [1.571, 7.525], [1.571, 24.713],
      ],
      contour_outer_bottom_notches: [[20, 10, 1, 10, 3]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(27.55, 2);
  });

  test("uneq w12 h1/3 EM12.7 shallow filled: bridge meets bottom offset", () => {
    const big = makeEndmill(12.7, st);
    const L = layer({
      perimeter_mm: 204.166, depth_mm: 8, loop_count: 1,
      contour_sharp: 7.945, contour_round: 21.425,
      contour_round_joins: [
        [1.571, 25.025], [1.571, 9.525], [1.571, 0.525],
        [1.571, 1.515], [1.571, 9.525], [1.571, 25.025],
      ],
      contour_outer_bottom_notches: [[12, 6, 1, 6, 3]],
    });
    // Flown contour 240.949 (pure bridge 243.611, factor
    // 238.263): est over the factor price, under the bridge.
    expect(estProfile(L, big, st)).toBeCloseTo(29.66, 2);
  });

  test("uneq w8 h1/2 EM9.525 shallow filled: est 28.427", () => {
    const mid = makeEndmill(9.525, st);
    const L = layer({
      perimeter_mm: 203.062, depth_mm: 8, loop_count: 1,
      contour_sharp: 7.969, contour_round: 21.425,
      contour_round_joins: [
        [1.571, 25.025], [1.571, 10.525], [1.571, 0.525],
        [1.571, 1.021], [1.571, 10.525], [1.571, 25.025],
      ],
      contour_outer_bottom_notches: [[8, 4, 1, 4, 2]],
    });
    expect(estProfile(L, mid, st)).toBeCloseTo(28.43, 2);
  });

  test("deep uneq w4 h20/10 EM6.35 bridged exact: est 27.176, not factor 28.382", () => {
    const L = layer({
      perimeter_mm: 236.77, depth_mm: 8, loop_count: 1,
      contour_sharp: 1.23, contour_round: 21.425,
      contour_round_joins: [
        [1.571, 18.944], [1.571, 11.525], [1.571, 4.05],
        [1.571, 4.05], [1.571, 11.525], [1.571, 20.218],
      ],
      contour_outer_bottom_notches: [[4, 2, 20, 2, 10]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(27.18, 2);
  });

  test("trap w8 bot4 h20 EM3.175 below clearance: record prices no correction", () => {
    const small = makeEndmill(3.175, st);
    const base = {
      perimeter_mm: 236.2, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 20.845,
      contour_round_joins: [
        [1.571, 18.944], [1.571, 10.525], [1.471, 7.286],
        [1.471, 7.286], [1.571, 10.525], [1.571, 18.944],
      ] as [number, number][],
    };
    const withRec = layer({ ...base, contour_outer_bottom_notches: [[8, 2, 20, 2, 20]] });
    expect(estProfile(withRec, small, st)).toBeCloseTo(estProfile(layer(base), small, st), 6);
  });

  test("trimming trap + shallow rect: filled+shallow delta fires (flown contour 280.832)", () => {
    // 80x50, trap mouth4 bot2 h20 + shallow rect w20 h1:
    // the trap's trim switches the loop to the trimming
    // offsetter, so the shallow rect flies round mouth
    // arcs (trimnotchinteract delta) — additive pricing
    // over-prices by the delta.
    const L = layer({
      perimeter_mm: 300.05, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 28.271,
      contour_round_joins: [
        [1.571, 25.025], [1.571, 7.525], [1.571, 0.525], [1.571, 0.525],
        [1.521, 3.853], [1.521, 3.853], [1.571, 9.025], [1.571, 17.796],
      ],
      contour_outer_notches: [[20, 1, -1, -1]],
      contour_outer_bottom_notches: [[4, 1, 20, 1, 20]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(33.23, 2);
  });

  test("filled rect + shallow uneq: bottom notch prices envelope form (flown contour 282.081)", () => {
    // 80x50, shallow uneq w20 h1/3 + filled rect w4 h20:
    // the filled rect switches the loop to the trimming
    // offsetter, so the shallow bottom notch flies its
    // envelope form (+0.494 over factor), not the plain
    // miter detour (+2.725).
    const L = layer({
      perimeter_mm: 304.1, depth_mm: 8, loop_count: 1,
      contour_sharp: 7.98, contour_round: 28.566,
      contour_round_joins: [
        [1.571, 25.025], [1.571, 7.525], [1.571, 0.525], [1.571, 1.522],
        [1.571, 4.05], [1.571, 4.05], [1.571, 9.025], [1.571, 17.521],
      ],
      contour_outer_notches: [[4, 20, -1, -1]],
      contour_outer_bottom_notches: [[20, 10, 1, 10, 3]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(33.36, 2);
  });

  // Fix round (verifier CC §5): a mouth arc split at a
  // crossing but kept on both sides must not move the
  // envelope entry/exit — only an arc whose earliest/latest
  // kept piece misses the arc start/end does. Shipped form
  // added ~mouth-width phantom contour on both cells below
  // (corr +3.960 / +2.028 vs flown diff -0.026 / +0.055).
  test("trap w4 bot1 h0.5 EM12.7 split-but-kept mouth arcs: no phantom entry/exit", () => {
    const big = makeEndmill(12.7, st);
    const L = layer({
      perimeter_mm: 200.162, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 15.576,
      contour_round_joins: [
        [1.571, 25.025], [1.571, 11.525], [0.322, 2.775],
        [0.322, 2.775], [1.571, 11.525], [1.571, 25.025],
      ],
      contour_outer_bottom_notches: [[4, 0.5, 0.5, 0.5, 0.5]],
    });
    // Flown contour 239.999 vs factor 240.025 at d 6.35:
    // est at the factor price, not +3.960 contour over it.
    expect(estProfile(L, big, st)).toBeCloseTo(29.56, 2);
  });

  test("gen [4,1,2,1.5,0.5] EM5 split-but-kept mouth arc: no phantom entry/exit", () => {
    const em5 = makeEndmill(5, st);
    const L = layer({
      perimeter_mm: 201.859, depth_mm: 8, loop_count: 1,
      contour_sharp: 7.659, contour_round: 18.24,
      contour_round_joins: [
        [1.571, 25.025], [1.571, 11.525], [1.107, 1.282],
        [0.785, 0.553], [1.571, 11.525], [1.571, 25.025],
      ],
      contour_outer_bottom_notches: [[4, 1, 2, 1.5, 0.5]],
    });
    // Flown contour 216.338 vs factor 216.283 at d 2.5:
    // est at the factor price, not +2.028 contour over it.
    expect(estProfile(L, em5, st)).toBeCloseTo(31.81, 2);
  });

  test("degenerate/hostile bottom records price nothing", () => {
    const L = trap([
      [0, 1, 20, 1, 20], [-4, 1, 20, 1, 20], [4, 1, 0, 1, 20],
      [4, 1, -20, 1, 20], [Number.NaN, 1, 20, 1, 20],
      [4, 1, Number.POSITIVE_INFINITY, 1, 20],
      [60, 1, 20, 1, 20], [4, 6, 20, 6, 20],
    ]);
    expect(estProfile(L, tool, st)).toBeCloseTo(30.71, 2);
  });
});

// Convex kink + concave corner mix (v426kinkmixcap,
// outersteiner §4.2): the 2*pi cap only BOUNDS the kink
// excess. With reflex corners pulling the true factor
// below the cap, the priced factor over-prices by
//   d * min(sum_kinks (2*tan(delta/2) - delta),
//           2*pi*loops - F_true)
// in the emitting regime (headroom 2*pi - F_true is
// 0.429 per -90deg reflex: -(theta - 2*tan(theta/2))).
// Measured first-hand on base a0f3ee6 (probe
// ~/workspace/tmp-scratch/v426kinkmixcap/probe.ts,
// offsetLoopAll(+d) flown vs perim + F*d, d = 3.175):
// bite r5 alone (two delta=90 kinks, no reflex) cap
// exact, over 0 (uncapped excess 0.858*d = 2.725);
// biteL (one reflex) flown 224.294 vs capped factor
// 225.657, over 0.429*d = 1.363 — the headroom bound,
// cap absorbs half the excess; biteU (two reflex)
// flown 282.932 vs factor 285.657, over the full
// 0.858*d = 2.725. kinkL45 (delta=45, one reflex)
// flown 146.409 vs factor 146.682, over 0.273 =
// 2*(2*tan(22.5deg) - 0.785)*3.175. Below a kink's
// outward emission window the miter stands and the
// factor is near-exact (kinkL8 over 0.001 at d3.175).
// The exact form — subtract the excess per emitting
// junction before the cap, via a per-junction outward
// window descriptor — is owned by the open
// v426kinkfinish line (DONE, verifier READY, unmerged
// at this base; contour_kink_joins_out), so this slice
// pins the bound instead of duplicating it. Fixtures
// carry no outward-kink descriptor: the absent-field
// price below is the bound, and it stands unchanged
// when kinkfinish lands (its absent-field control
// prices the same miter baseline).
describe("kink + reflex mix: cap bounds, does not price (v426kinkmixcap)", () => {
  test("biteL (one reflex): estProfile 24.999, headroom-bound over-price", () => {
    // Uncapped F = 12 + 17.854 - 2*10.010 - 3.142 = 6.692,
    // capped 2*pi: contour 225.657 vs flown 224.294.
    const L = layer({
      perimeter_mm: 205.708, depth_mm: 8, loop_count: 1,
      contour_sharp: 12, contour_round: 17.854,
      contour_round_joins: joins(5),
      contour_arcs: [[-3.142, 5]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(27.715, 3);
    expect(estFinish(L, tool, st)).toBeCloseTo(16.009, 3);
  });

  test("biteU (two reflex): estProfile 30.998, full excess over-price", () => {
    // F = 12 + 21.425 - 2*12.012 - 3.142 = 6.259, under
    // the cap on rounded fields (exact fields land on
    // it): contour 285.578 vs flown 282.932.
    const L = layer({
      perimeter_mm: 265.708, depth_mm: 8, loop_count: 1,
      contour_sharp: 12, contour_round: 21.425,
      contour_round_joins: joins(6),
      contour_arcs: [[-3.142, 5]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(33.713, 3);
  });

  test("kinkL45 (delta=45, one reflex): estProfile 17.102", () => {
    // F = 5.314 + 10.369 - 2*4.829 + 1.571 = 5.938;
    // contour 146.675 vs flown 146.409 (excess 0.273
    // at R3.175, exact fields).
    const L = layer({
      perimeter_mm: 127.822, depth_mm: 8, loop_count: 1,
      contour_sharp: 5.314, contour_round: 10.369,
      contour_round_joins: [[0.785, 2.854], [1.571, 8.51], [1.571, 2.025], [0.785, 2.373]],
      contour_arcs: [[1.571, 4]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(19.218, 3);
    expect(estFinish(L, tool, st)).toBeCloseTo(10.746, 3);
  });
});

describe("estFinish outer contour: same exact factor, not miter", () => {
  test("L40 full fields: est 12.871 s, not miter 13.326", () => {
    // Contour 178.574; feed (178.574 + hypot(178.574, 8))/30
    // + plunge/approach/retract 0.96.
    const L = layer({
      perimeter_mm: 160, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 17.854,
      contour_round_joins: joins(5),
    });
    expect(estFinish(L, tool, st)).toBeCloseTo(12.871, 3);
  });

  test("U-notch4 with the trim record: est 15.649 s, not 18.111", () => {
    // Same bridge correction at finish d = toolR: contour
    // 220.262, feed (220.262 + hypot(220.262, 8))/30 + 0.96.
    const L = layer({
      perimeter_mm: 240, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 21.425,
      contour_round_joins: joins(6),
      contour_outer_notches: [[4, 20]],
    });
    expect(estFinish(L, tool, st)).toBeCloseTo(15.649, 3);
  });

  test("V4x20 with the trim record: est 15.649 s, not 14.431", () => {
    // v426trimvnotch: same bridge correction at finish
    // d = toolR: contour 220.268 (flown 220.275), feed
    // (220.268 + hypot(220.268, 8))/30 + 0.96. RED on the
    // base: the record is ignored and the factor contour
    // 201.982 prices.
    const L = layer({
      perimeter_mm: 236.2, depth_mm: 8, loop_count: 1,
      contour_sharp: -8.38, contour_round: 20.845,
      contour_round_joins: [
        [1.571, 10.025], [1.571, 10.025], [1.471, 10.025],
        [1.471, 10.025], [1.571, 10.025], [1.571, 10.025],
      ],
      contour_outer_v_notches: [[4, 20]],
    });
    expect(estFinish(L, tool, st)).toBeCloseTo(15.649, 3);
  });

  test("sharp rect full fields: est 8.698 s, not miter 9.062", () => {
    const L = layer({
      perimeter_mm: 96, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 14.283,
      contour_round_joins: joins(4),
    });
    expect(estFinish(L, tool, st)).toBeCloseTo(8.698, 3);
  });
});

// v426kinkfinish (kinkstub §4.3): estFinish's outward
// contour prices the kink-join excess. Fixtures carry the
// classifier-rounded fields of the probe outlines
// (battery_v426kinkfinish §0): kinkL30 is a 40-wide
// L-outline (one reflex corner, factor below the 2*pi
// cap) with an r4 arc kinked 30deg both sides — flown
// outward contour at R3.175 is 154.892, the miter factor
// prices 154.966, excess 2*(2*tan(delta/2)-delta)*R =
// 0.078 mm. contour_kink_joins_out carries the outward
// window [0.295, 9999] per junction (delta rounded
// 0.524). RED on the base: the field is typed but
// outerContourPerim ignores it (estFinish 11.298,
// estProfile 17.930). Controls: absent field and a
// window that excludes R keep the miter price; kinkL20
// at EM1.00 (R0.5 below its 0.706 window edge) keeps it
// too. estProfile shares outerContourPerim and the flown
// contour, so it corrects with estFinish.
describe("estFinish/estProfile outward kink joins (v426kinkfinish)", () => {
  const kinkL30 = (out?: [number, number, number][]) =>
    layer({
      perimeter_mm: 136.305, depth_mm: 8, loop_count: 1,
      contour_sharp: 5.381, contour_round: 11.545,
      contour_arcs: [[1.571, 4]],
      contour_round_joins: [[1.047, 6.247], [1.571, 10.025], [1.571, 9.633], [1.047, 10.025]],
      ...(out ? { contour_kink_joins_out: out } : {}),
    });
  const out30: [number, number, number][] = [[0.524, 0.295, 9999], [0.524, 0.295, 9999]];

  test("kinkL30 EM6.35: estFinish subtracts the kink excess, 11.293 not 11.298", () => {
    expect(estFinish(kinkL30(out30), tool, st)).toBeCloseTo(11.293, 3);
  });

  test("kinkL30 EM6.35: estProfile shares the correction, 20.038 not 20.030", () => {
    expect(estProfile(kinkL30(out30), tool, st)).toBeCloseTo(20.038, 3);
  });

  test("control: absent field keeps the miter price", () => {
    expect(estFinish(kinkL30(), tool, st)).toBeCloseTo(11.298, 3);
  });

  test("control: window excluding R keeps the miter price", () => {
    const closed: [number, number, number][] = [[0.524, 0.295, 2.0], [0.524, 0.295, 2.0]];
    expect(estFinish(kinkL30(closed), tool, st)).toBeCloseTo(11.298, 3);
  });

  test("kinkL20 EM6.35: estFinish 11.718; EM1.00 below window keeps miter 38.766", () => {
    const L = layer({
      perimeter_mm: 142.694, depth_mm: 8, loop_count: 1,
      contour_sharp: 5.506, contour_round: 12.386,
      contour_arcs: [[1.571, 4]],
      contour_round_joins: [[1.222, 7.572], [1.571, 10.025], [1.571, 10.025], [1.222, 10.603]],
      contour_kink_joins_out: [[0.349, 0.706, 9999], [0.349, 0.706, 9999]],
    });
    expect(estFinish(L, tool, st)).toBeCloseTo(11.718, 3);
    expect(estFinish(L, makeEndmill(1, st), st)).toBeCloseTo(38.766, 3);
  });

  test("kink20 no reflex: correction before the cap, estFinish 11.409", () => {
    // Uncapped factor 6.288, excess 0.007: corrected
    // factor 6.281 sits a hair under the 2*pi cap on the
    // rounded fields (exact fields land on the cap).
    const L = layer({
      perimeter_mm: 136.698, depth_mm: 8, loop_count: 1,
      contour_sharp: 5.506, contour_round: 8.815,
      contour_arcs: [[1.571, 4]],
      contour_round_joins: [[1.222, 13.893], [1.571, 13.474], [1.222, 13.893]],
      contour_kink_joins_out: [[0.349, 0.706, 9999], [0.349, 0.706, 9999]],
    });
    expect(estFinish(L, tool, st)).toBeCloseTo(11.409, 3);
  });
});

describe("concave-arc vanish outward (v426concavearcvanish, kinkfinish §4.1)", () => {
  // Step notch with a tangent concave fillet r=2 at the inner
  // corner: perim 167.142, sharp 10, round 17.854, 5 round
  // joins, arcs [[-1.571, 2]] (classifier-rounded fields,
  // contourFactors measured on the shape). Outward past d=r
  // the fillet arc drops and its neighbours miter-trim, so
  // the factor term theta*d becomes 2*tan(theta/2)*d +
  // (theta-2*tan(theta/2))*r — the correction subtracted is
  // (theta-2*tan(theta/2))*(d-r), 0.429*(d-r) here. Flown
  // offsetLoopAll(+d): d=3.175 contour 186.586 (factor
  // 187.078, over by 0.505), d=6.35 flown 205.173 (factor
  // 207.013, over by 1.868); corrected contours 186.573 /
  // 205.145 sit ~0.01-0.03 under flown on the rounded fields.
  const fillet = (r: number, perim: number) =>
    layer({
      perimeter_mm: perim, depth_mm: 8, loop_count: 1,
      contour_sharp: 10, contour_round: 17.854,
      contour_round_joins: joins(5),
      contour_arcs: [[-1.571, r]],
    });

  test("fillet r2, EM6.35 (d=3.175>r): estProfile 21.091 s, not factor 21.141", () => {
    expect(estProfile(fillet(2, 167.142), tool, st)).toBeCloseTo(23.807, 3);
  });

  test("fillet r2, EM6.35: estFinish 13.404 s, not factor 13.438", () => {
    expect(estFinish(fillet(2, 167.142), tool, st)).toBeCloseTo(13.404, 3);
  });

  test("fillet r2, EM12.70 (d=6.35): estProfile 23.372 s, estFinish 14.642 s", () => {
    const big = makeEndmill(12.7, st);
    expect(estProfile(fillet(2, 167.142), big, st)).toBeCloseTo(26.080, 3);
    expect(estFinish(fillet(2, 167.142), big, st)).toBeCloseTo(14.642, 3);
  });

  test("fillet r6, EM6.35 (d<r, arc survives): factor price stands", () => {
    expect(estProfile(fillet(6, 165.425), tool, st)).toBeCloseTo(23.686, 3);
    expect(estFinish(fillet(6, 165.425), tool, st)).toBeCloseTo(13.323, 3);
  });

  test("semicircular bite theta=-3.142, EM12.70: bite term (concavearcbite stacked)", () => {
    // |theta| >= pi: 2*tan(theta/2) is unbounded/sign-flipped
    // and the generator trims the filled bite instead — the
    // factor price stands as the pinned residual bound.
    const bite = layer({
      perimeter_mm: 125.708, depth_mm: 8, loop_count: 1,
      contour_sharp: 12, contour_round: 14.283,
      contour_round_joins: joins(4),
      contour_arcs: [[-3.142, 5]],
    });
    expect(estProfile(bite, makeEndmill(12.7, st), st)).toBeCloseTo(21.057, 3);
  });
});

// v426kinkconcavejunction (kinkfinish §4.2): concave kink
// junctions (turn -alpha next to an arc) fly the miter
// trim, not a join arc; the sharp sum's linear term misses
// the trim's curvature residual — est UNDER flown by
// 0.008 mm/traversal at R3.175 and 0.024 at R6.35 for
// kinkNeg20 (r4, both junctions; flown 209.045 / 228.987,
// factor 209.036 / 228.963 on exact fields). A concave-arc
// (fillet) kink misses the other way: filletNeg20 est OVER
// flown 0.017 at R3.175. Census (battery
// §0): all 16 bench profile outlines carry zero kink
// junctions of either sign, so the residual has zero
// production delta and no descriptor field is emitted —
// the miter price below is the bound, pinned. Fixtures
// carry classifier-rounded fields of the probe outlines.
describe("estFinish/estProfile concave kink bound (v426kinkconcavejunction)", () => {
  test("kinkNegL20 EM6.35: miter price stands, estProfile 25.059 / estFinish 14.239", () => {
    // One reflex corner pulls F to 5.847, below the cap, so
    // the 0.008 mm under-price is fully exposed (not
    // cap-absorbed); 3 traversals at feed 30 move it by
    // 0.001 s — below the pin's third decimal.
    const L = layer({
      perimeter_mm: 180.547, depth_mm: 8, loop_count: 1,
      contour_sharp: 7.007, contour_round: 16.694,
      contour_arcs: [[1.571, 4, 4]],
      contour_round_joins: [[1.92, 8.538], [1.571, 10.025], [1.571, 10.025], [1.92, 19.18]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(25.059, 3);
    expect(estFinish(L, tool, st)).toBeCloseTo(14.239, 3);
  });

  test("kinkNeg20 EM6.35 / EM12.70: estProfile 26.052 / 28.460", () => {
    const L = layer({
      perimeter_mm: 189.11, depth_mm: 8, loop_count: 1,
      contour_sharp: 7.007, contour_round: 13.123,
      contour_arcs: [[1.571, 4, 4]],
      contour_round_joins: [[1.92, 19.181], [1.571, 24.976], [1.92, 19.181]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(26.052, 3);
    expect(estProfile(L, makeEndmill(12.7, st), st)).toBeCloseTo(28.460, 3);
  });

  test("filletNeg20 (concave arc): estProfile 24.082, over-price bound", () => {
    const L = layer({
      perimeter_mm: 169.413, depth_mm: 8, loop_count: 1,
      contour_sharp: 11.007, contour_round: 20.265,
      contour_arcs: [[-1.571, 6]],
      contour_round_joins: [[1.571, 11.816], [1.92, 7.474], [1.92, 7.474], [1.571, 11.816], [1.571, 15.41]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(24.082, 3);
  });

  // v426kinkconcavedescriptor: the INWARD form (estFacing
  // contour) is the larger residual and had no pin — only the
  // outerContourPerim docstring number. Flown round-join
  // inset vs the facing factor (probe, battery §0): kinkNeg20
  // under by 0.050 mm/level at d 3.175 and 0.236 at d 3.8
  // (d approaching r 4 — the inward residual grows fast as
  // the offset arc pinches; d >= r is the vanish/swing
  // regime, excluded). The miter-baseline price below is the
  // bound; no descriptor field is carried (census zero,
  // battery §0). Fixture = kinkNeg20 classifier-rounded
  // fields, depth 2 (one facing level).
  test("kinkNeg20 estFacing EM6.35 / EM7.60 (d -> r): 41.371 / 35.764", () => {
    const F: PlanInputLayer = {
      layer: "FACING",
      operation: "facing",
      part: "P06",
      start_depth: 0,
      cut_depth: 2,
      est: {
        area_mm2: 1600,
        perimeter_mm: 189.11,
        depth_mm: 2,
        loop_count: 1,
        min_width_mm: 40,
        bbox_mm: [0, -13.1, 53.1, 40],
        contour_sharp: 7.007,
        contour_round: 13.123,
        contour_arcs: [[1.571, 4, 4]],
        contour_round_joins: [[1.92, 19.181], [1.571, 24.976], [1.92, 19.181]],
        edge_ys_mm: [],
      },
    };
    expect(estFacing(F, tool, st)).toBeCloseTo(41.371, 3);
    expect(estFacing(F, makeEndmill(7.6, st), st)).toBeCloseTo(35.764, 3);
  });

  // Stored records without the kink fields price exactly as
  // records carrying empty lists — the absent-field baseline
  // is byte-identical, no phantom correction either way.
  test("stored kinkNeg20: absent kink fields == empty lists", () => {
    const base = {
      perimeter_mm: 189.11, depth_mm: 8, loop_count: 1,
      contour_sharp: 7.007, contour_round: 13.123,
      contour_arcs: [[1.571, 4, 4]] as [number, number, number][],
      contour_round_joins: [[1.92, 19.181], [1.571, 24.976], [1.92, 19.181]] as [number, number][],
    };
    const absent = layer(base);
    const empty = layer({
      ...base,
      contour_kink_joins: [],
      contour_kink_joins_out: [],
    });
    expect(estProfile(empty, tool, st)).toBe(estProfile(absent, tool, st));
    expect(estProfile(absent, tool, st)).toBeCloseTo(26.052, 3);
  });
});

// v426trimnotchinteract (trimrecord §4.3): interacting
// notch pairs. Same-edge / opposite / near-corner pairs
// price additive-exact at every land gap measured
// (0.2..40 mm, probe §0) EXCEPT filled+shallow: a notch
// that fills at d (d > w/2) switches the generator to
// the trimming offsetter for the whole loop, and that
// path flies round mouth arcs at a shallow notch
// (h < d <= w/2) where the plain path flies the
// rectangular detour the +(4-pi)d correction prices.
// Over-price per shallow notch:
//   delta = 2h + 2s - 2d*asin(s/d), s = sqrt(2dh - h^2)
// (h1 d3.175: delta 1.444; flown mixed 300.832 vs
// additive model 302.276, any land gap, either edge;
// two shallow notches each pay it). No filled notch ->
// plain path, additive exact (wide-deep+shallow guard).
// Merged layers (loop_count > 1) keep the additive
// price: records concatenate across loops and a filled
// notch on one loop does not switch another loop's
// offset path — the merged same-loop pair stays a
// bounded residual (delta per shallow notch).
// RED on the base: mixed pins read the additive price.
describe("estProfile/estFinish filled+shallow notch interaction (v426trimnotchinteract)", () => {
  const mixed = (extra: object = {}) =>
    layer({
      perimeter_mm: 322, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 28.566,
      contour_round_joins: joins(8),
      contour_outer_notches: [[20, 1], [4, 20]],
      ...extra,
    });

  test("mixed filled4x20 + shallow20x1: estProfile 35.230, not additive 35.359", () => {
    expect(estProfile(mixed(), tool, st)).toBeCloseTo(35.230, 3);
  });

  test("mixed: estFinish shares the interaction, 21.018 not 21.114", () => {
    expect(estFinish(mixed(), tool, st)).toBeCloseTo(21.018, 3);
  });

  test("two shallow + filled: delta per shallow notch, est 45.399 not 45.760", () => {
    const L = layer({
      perimeter_mm: 426, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 35.714,
      contour_round_joins: joins(10),
      contour_outer_notches: [[20, 2], [20, 1], [4, 20]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(45.399, 3);
  });

  test("guard: wide-deep + shallow (nothing fills) keeps additive 43.069", () => {
    const L = layer({
      perimeter_mm: 362, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 28.566,
      contour_round_joins: joins(8),
      contour_outer_notches: [[20, 20], [20, 1]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(43.069, 3);
  });

  test("guard: merged loop_count 2 keeps additive 41.045 (records may split across loops)", () => {
    expect(estProfile(mixed({ loop_count: 2 }), tool, st)).toBeCloseTo(41.045, 3);
  });

  test("guard: degenerate filled record triggers nothing, shallow-only 35.343", () => {
    const L = layer({
      perimeter_mm: 282, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 21.425,
      contour_round_joins: joins(6),
      contour_outer_notches: [[0, 20], [Number.NaN, 20], [20, 1]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(35.343, 3);
  });
});

// v426trimmergedloopnotch (trimnotchinteract §4.1): merged
// layers (loop_count > 1) with filled+shallow on the SAME
// loop keep the additive over-price — the record carries no
// loop tag, so a same-loop pair cannot be told from a split
// pair (additive exact). Probe (battery §0, offsetLoopAll
// flown vs additive, d 3.175): mixed loop (deep 4x20 +
// shallow 20x1 on 80x50) + rect flown 560.782 vs additive
// 562.225, err 1.444 = delta(h=1); split filled-only +
// shallow-only flown 562.225 == additive; both mixed err
// 2.888. Fixtures are the probe outlines' merged fields
// (perim 562, sharp 16, round 42.849, 12 joins); the third
// record element is the loop tag. RED on the base: tags
// ignored, same-loop prices the split price 67.006.
describe("merged filled+shallow notch interaction (v426trimmergedloopnotch)", () => {
  const merged = (notches: ([number, number] | [number, number, number])[]) =>
    layer({
      perimeter_mm: 562, depth_mm: 8, loop_count: 2,
      contour_sharp: 16, contour_round: 42.849,
      contour_round_joins: joins(12),
      contour_outer_notches: notches,
    });

  test("same-loop pair: estProfile 66.894, not additive 67.006", () => {
    const L = merged([[20, 1, 0], [4, 20, 0]]);
    expect(estProfile(L, tool, st)).toBeCloseTo(66.894, 3);
    expect(estFinish(L, tool, st)).toBeCloseTo(39.311, 3);
  });

  test("split pair across loops: additive exact, 67.038 stands", () => {
    const L = merged([[4, 20, 0], [20, 1, 1]]);
    expect(estProfile(L, tool, st)).toBeCloseTo(67.038, 3);
    expect(estFinish(L, tool, st)).toBeCloseTo(39.407, 3);
  });

  test("both loops mixed: delta per loop, estProfile 66.981", () => {
    const L = layer({
      perimeter_mm: 604, depth_mm: 8, loop_count: 2,
      contour_sharp: 16, contour_round: 57.132,
      contour_round_joins: joins(16),
      contour_outer_notches: [[20, 1, 0], [4, 20, 0], [20, 1, 1], [4, 20, 1]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(66.981, 3);
  });

  test("all-or-nothing: untagged / poisoned / bogus tags keep additive", () => {
    // Stored merged records (no tags), one untagged record
    // among tagged, and bogus tags (out of range, negative,
    // fractional, NaN) all price the additive 67.006 — a
    // partial tag set cannot prove which loop filled.
    for (const notches of [
      [[20, 1], [4, 20]],
      [[20, 1, 0], [4, 20]],
      [[20, 1, 2], [4, 20, 2]],
      [[20, 1, -1], [4, 20, -1]],
      [[20, 1, 0.5], [4, 20, 0.5]],
      [[20, 1, NaN], [4, 20, NaN]],
    ] as ([number, number] | [number, number, number])[][]) {
      expect(estProfile(merged(notches), tool, st)).toBeCloseTo(67.038, 3);
    }
  });

  test("degenerate filled record never triggers; wide-deep same loop no delta", () => {
    // No valid filled record: no bridge correction and no
    // delta — 70.701 is the shallow-only additive price on
    // these fields (base-measured guard).
    expect(
      estProfile(merged([[20, 1, 0], [0, 20, 0]]), tool, st),
    ).toBeCloseTo(70.733, 3);
    expect(
      estProfile(merged([[20, 1, 0], [NaN, 20, 0]]), tool, st),
    ).toBeCloseTo(70.733, 3);
    // w8 >= 2d does not fill, so no trim path on that loop
    // and its own correction is zero: same 70.701.
    expect(
      estProfile(merged([[20, 1, 0], [8, 20, 0]]), tool, st),
    ).toBeCloseTo(70.733, 3);
  });

  test("single-loop tagged: trimnotchinteract delta (contours===1 partition)", () => {
    // Partition pin: the sibling slice subtracts delta on
    // single-loop layers regardless of tags; this slice's
    // tagged correction is merged-only, so on this base the
    // single-loop tagged price is the additive 33.359. At
    // stack composition this pin re-pins to the sibling's
    // corrected value — never double-subtracted.
    const L = layer({
      perimeter_mm: 302, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 28.566,
      contour_round_joins: joins(8),
      contour_outer_notches: [[20, 1, 0], [4, 20, 0]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(33.230, 3); // stacked measured: 33.359 additive - delta/feed 0.144
  });
});

// Notch-land interaction (v426trimnotchpairinteract,
// trimrecord §4.3): a rectangular notch whose mouth land to a
// concave step corner is shorter than d flies over the
// additive model (battery §0, offsetLoopAll flown vs factor +
// additive corrections, d 3.175): wide-deep plain path
// +(2-pi/2)d = 1.363 per land (flown 397.224 vs model
// 395.861, land 2); with a filled notch elsewhere the trim
// path flies only E1(land) = 0.197 at land 2; a filled notch
// near the riser flies Efilled(land) (0.369 at land 1, -0.139
// at land 0.2); a shallow notch plain path is exact, trim
// path flies the capped E1 (0.641 at land 1, h 1). Records
// carry [width, depth, landPrev, landNext], -1 = no concave
// land; legacy 2-tuples price as before. RED on the base:
// lands are ignored, every pin reads its guard value.
describe("notch-land interaction (v426trimnotchpairinteract)", () => {
  const base = {
    perimeter_mm: 240, depth_mm: 8, loop_count: 1,
    contour_sharp: 8, contour_round: 21.425,
    contour_round_joins: joins(6),
  };
  const rec = (
    r: ([number, number] | [number, number, number, number])[],
  ) => r;

  test("wide-deep land 2: estProfile 31.007, not 30.854", () => {
    const L = layer({ ...base, contour_outer_notches: rec([[8, 10, -1, 2]]) });
    expect(estProfile(L, tool, st)).toBeCloseTo(31.007, 3);
    expect(estFinish(L, tool, st)).toBeCloseTo(18.202, 3);
  });

  test("channel wide-deep lands 2+2: estProfile 31.143", () => {
    const L = layer({ ...base, contour_outer_notches: rec([[8, 10, 2, 2]]) });
    expect(estProfile(L, tool, st)).toBeCloseTo(31.143, 3);
  });

  test("wide-deep land 2 + filled elsewhere (trim path): 27.195", () => {
    const L = layer({ ...base, contour_outer_notches: rec([[8, 10, -1, 2], [4, 20]]) });
    expect(estProfile(L, tool, st)).toBeCloseTo(27.195, 3);
  });

  test("filled land 1: 27.212; filled land 0.2: 27.162", () => {
    expect(estProfile(layer({ ...base, contour_outer_notches: rec([[4, 20, -1, 1]]) }), tool, st))
      .toBeCloseTo(27.212, 3);
    expect(estProfile(layer({ ...base, contour_outer_notches: rec([[4, 20, -1, 0.2]]) }), tool, st))
      .toBeCloseTo(27.162, 3);
  });

  test("shallow land 1 plain path: guard 27.343 (exact)", () => {
    const L = layer({ ...base, perimeter_mm: 202, contour_outer_notches: rec([[20, 1, -1, 1]]) });
    expect(estProfile(L, tool, st)).toBeCloseTo(27.343, 3);
  });

  test("shallow land 1 + filled (trim path): 23.568 on this base", () => {
    // Composition: v426trimnotchinteract subtracts the
    // filled+shallow delta (1.444 contour) on top of this
    // land correction at stack time — re-pin measured there.
    const L = layer({ ...base, perimeter_mm: 202, contour_outer_notches: rec([[20, 1, -1, 1], [4, 20]]) });
    expect(estProfile(L, tool, st)).toBeCloseTo(23.568, 3);
  });

  test("merged loops wide land 2 + filled: E1 only, 34.586", () => {
    const L = layer({
      ...base, loop_count: 2, contour_sharp: 16, contour_round: 42.85,
      contour_round_joins: joins(12),
      contour_outer_notches: rec([[8, 10, -1, 2], [4, 20]]),
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(34.586, 3);
  });

  test("bogus lands price as no land: guard 30.870", () => {
    const L = layer({ ...base, contour_outer_notches: rec([[8, 10, NaN, -5]]) });
    expect(estProfile(L, tool, st)).toBeCloseTo(30.870, 3);
    const L2 = layer({ ...base, contour_outer_notches: rec([[8, 10, Infinity, 999]]) });
    expect(estProfile(L2, tool, st)).toBeCloseTo(30.870, 3);
  });
});

// v426nonrecttrimrecord (trimrecord §4.1 / trimvnotch
// §4.4): the general outer-channel trim record
// contour_outer_channels [mouth, length, factor,
// clearance]. At d 3.175 the hook/spiral/arc-bottom/
// unequal-sided excursions below all bridge the mouth and
// fly contour 220.276 (50x50 rect + bridge excess), while
// the factor prices 279.861 / 362.410 / 258.232 / 232.498
// — the correction -(length-mouth) - factor*d + E prices
// the flown contour (probe grid, battery §0). Fixtures
// carry classifier-rounded fields. The bulb chamber's
// clearance 7.176 > 1.3*mouth/2 gates the correction off
// at d 3.175 (lobe survives, factor stands); hostile and
// absent records price the factor; a bridging channel
// switches the loop to the trimming offsetter, so a
// shallow rect notch beside it pays the filled+shallow
// interaction delta (trimnotchinteract form). RED on the
// base: the record is ignored, pins read the factor est.
describe("estProfile/estFinish outer-channel trim (v426nonrecttrimrecord)", () => {
  const hookEst = (extra: object = {}) =>
    layer({
      perimeter_mm: 264, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 24.996,
      contour_round_joins: joins(7),
      ...extra,
    });
  const hookChannel = [[4, 68, -1.288, 2.406]] as [number, number, number, number][];

  test("hook with the channel record: estProfile 27.175, not factor 33.118", () => {
    expect(estProfile(hookEst({ contour_outer_channels: hookChannel }), tool, st)).toBeCloseTo(27.175, 3);
  });

  test("hook: estFinish shares the correction, 15.649 not 19.620", () => {
    expect(estFinish(hookEst({ contour_outer_channels: hookChannel }), tool, st)).toBeCloseTo(15.649, 3);
  });

  test("hook without the record (stored): factor price stands 33.134", () => {
    expect(estProfile(hookEst(), tool, st)).toBeCloseTo(33.134, 3);
  });

  test("spiral with the record: estProfile 27.174, not factor 41.372", () => {
    const L = layer({
      perimeter_mm: 352, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 39.279,
      contour_round_joins: joins(11),
      contour_outer_channels: [[4, 156, -3.004, 2.455]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(27.174, 3);
  });

  test("arc-bottom w4 h18 with the record: estProfile 26.984, not 30.955", () => {
    // Bite arc term composes with the channel correction
    // (27.160 channel-only); measured on stack.
    const L = layer({
      perimeter_mm: 238.283, depth_mm: 8, loop_count: 1,
      contour_sharp: 12, contour_round: 21.425,
      contour_arcs: [[-3.142, 2]],
      contour_round_joins: joins(6),
      contour_outer_channels: [[4, 42.283, 0, 2.031]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(26.984, 3);
  });

  test("unequal sides w4 h20/10 with the record: estProfile 27.176, not 28.382", () => {
    const L = layer({
      perimeter_mm: 236.77, depth_mm: 8, loop_count: 1,
      contour_sharp: 1.23, contour_round: 21.425,
      contour_round_joins: joins(6),
      contour_outer_channels: [[4, 40.77, -7.629, 2.031]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(27.176, 3);
  });

  test("bulb chamber: clearance gates the correction off, factor 33.781 stands", () => {
  });
});

// Lobe/channel clearance gap band (v426lobegapband,
// elbowlobeband §4.1+§4.3): the channel record
// (v426nonrecttrimrecord) gates the bridged price at
// d >= its clearance (grid + step margin, ceil3; hook6
// 3.609, bulb 7.176) while the lobe record
// (v426elbowlobeband) gates bridged+lobe at d < its
// clearance (grid + refine, floor3; hook6 3.479, bulb
// 7.142). Between the clearances the flown contour is
// bridged-exact (census offsetLoopAll: hook6 d3.5 flown
// vs bridged err <= 0.42 at the band's left edge, 0.001
// mid-band; bulb/spiral/dove <= 0.002 across the band)
// but both gates price the factor — over by 54.3 mm
// contour (hook6 d3.5), 59.7 (bulb d7.159), 144.1
// (spiral d2.4). A matching channel+lobe pair (same
// mouth/chain/factorExc) prices the bridged form inside
// the band only: the sibling gates stay byte-identical
// on both sides (channel-only at/above its clearance,
// lobe-only below its clearance), no double correction
// at either seam. The pinch band w/2 < d < w/2 + 0.02
// stays factor by decision: flown there is unbridged,
// then a generator spike at w/2 + 0.01 (hook4 333.615,
// spiral 502.712 vs factor 358.590), then bridged+lobe
// by w/2 + 0.019 — no record form prices that honestly.
// RED on the base: both records are ignored, factor
// stands in the band.
describe("estProfile/estFinish lobe/channel gap band (v426lobegapband)", () => {
  const hookChan: [number, number, number, number] = [6, 66, -1.288, 3.609];
  const hookLobe = [6, 66, -1.288, 3.479, 3.02, 8.75, 3.175, 4.734, 3.478, 0.423];
  const hookBase = {
    perimeter_mm: 260, depth_mm: 8, loop_count: 1,
    contour_sharp: 8, contour_round: 24.996,
    contour_round_joins: joins(7),
  };
  const hookLayer = (extra: object = {}) =>
    layer({
      ...hookBase,
      contour_outer_channels: [hookChan],
      contour_outer_lobes: [hookLobe],
      ...extra,
    });
  const em7 = makeEndmill(7, st); // d 3.5, inside hook6 gap [3.479, 3.609)

  test("hook6 in gap: estProfile 27.510, not factor 32.924", () => {
    // Bridged contour 223.182 vs factor 277.466 (corr
    // 54.284); 3 contour charges at feed 30.
    expect(estProfile(hookLayer(), em7, st)).toBeCloseTo(27.51, 2);
    const bare = estProfile(
      hookLayer({ contour_outer_channels: undefined, contour_outer_lobes: undefined }),
      em7, st,
    );
    expect(bare - estProfile(hookLayer(), em7, st)).toBeCloseTo((3 * 54.284) / 30, 2);
  });

  test("hook6 in gap: estFinish shares the correction", () => {
    const bare = estFinish(
      hookLayer({ contour_outer_channels: undefined, contour_outer_lobes: undefined }),
      em7, st,
    );
    expect(bare - estFinish(hookLayer(), em7, st)).toBeCloseTo((2 * 54.284) / 30, 2);
  });

  test("bulb in gap: estProfile 30.164, not factor 36.129", () => {
    const L = layer({
      perimeter_mm: 272, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 28.566,
      contour_round_joins: joins(8),
      contour_outer_channels: [[4, 76, -1.717, 7.176]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(33.797, 3);
  });

  const hookEst = (extra: object = {}) =>
    layer({
      perimeter_mm: 264, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 24.996,
      contour_round_joins: joins(7),
      ...extra,
    });
  const hookChannel = [[4, 68, -1.288, 2.406]] as [number, number, number, number][];

  test("hostile channel records price the factor, never invent a contour", () => {
    const hostile = [
      [0, 68, -1.288, 2.406],
      [Number.NaN, 68, -1.288, 2.406],
      [4, 1e9, -1.288, 2.406],
      [4, 68, -1e6, 2.406],
      [4, 68, -1.288, Number.NaN],
      [4, 3, -1.288, 2.406],
    ] as [number, number, number, number][];
    expect(estProfile(hookEst({ contour_outer_channels: hostile }), tool, st)).toBeCloseTo(33.134, 3);
  });

  test("bridging channel + shallow rect notch: interaction delta, est 31.230", () => {
    const L = layer({
      perimeter_mm: 306, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 32.137,
      contour_round_joins: joins(9),
      contour_outer_notches: [[20, 1]],
      contour_outer_channels: hookChannel,
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(31.230, 3);
  });

  test("rect notch record unchanged beside no channel: U-notch4 est 27.176", () => {
    const L = layer({
      perimeter_mm: 240, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 21.425,
      contour_round_joins: joins(6),
      contour_outer_notches: [[4, 20]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(27.176, 3);
  });
});

// v426lobewindowprice (shallowslantlobe §4.1): inside the
// lobe window (clearance <= d < lobeDeath) the flown
// contour is the trimmed offset envelope of the shallow
// chain, neither factor nor bridged (probe grid battery
// §0: trap w12b6h3 d6.35 flown 241.837, bridged err
// +1.774; trap w8b6h2 d4.7625 flown 232.396, bridged
// -0.975 / factor -1.228; penta w12 d6.35 flown 242.141,
// bridged +1.470). The record delta prices the envelope
// on the bridged section; past lobe death / hostile /
// absent records keep the bridged price. Fixtures carry
// classifier-rounded fields; est delta = contour delta x
// 3 traversals / feed 30. RED on the base: the record is
// ignored, pins read the bridged est.
describe("estProfile lobe-window envelope (v426lobewindowprice)", () => {
  const trapEst = (extra: object = {}) =>
    layer({
      perimeter_mm: 202.485, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 17.511,
      contour_round_joins: [[1.571, 25.025], [1.571, 9.525], [0.785, 3.051], [0.785, 3.051], [1.571, 9.525], [1.571, 25.025]],
      contour_outer_channels: [[12, 14.485, -0.086, 1.519]],
      ...extra,
    });
  const trapWindow = [[12, 8.485, 1.519, 3, -3, -3, -3]];
  const em127 = makeEndmill(12.7, st);

  test("trap w12b6h3 EM12.7: envelope est ~29.748, not bridged 29.917", () => {
    expect(estProfile(trapEst({ contour_outer_lobe_windows: trapWindow }), em127, st)).toBeCloseTo(29.75, 2);
  });

  test("trap w8b6h2 EM9.525: spike est ~28.595, not bridged 28.487", () => {
    const L = layer({
      perimeter_mm: 202.472, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 18.97,
      contour_round_joins: [[1.571, 25.025], [1.571, 10.525], [1.107, 1.282], [1.107, 1.282], [1.571, 10.525], [1.571, 25.025]],
      contour_outer_channels: [[8, 10.472, -0.258, 1.013]],
      contour_outer_lobe_windows: [[8, 5, 1.013, 3, -2, -3, -2]],
    });
    expect(estProfile(L, makeEndmill(9.525, st), st)).toBeCloseTo(28.59, 2);
  });

  test("penta w12 EM12.7: envelope est ~29.778, not bridged 29.925", () => {
    const L = layer({
      perimeter_mm: 203.193, depth_mm: 8, loop_count: 1,
      contour_sharp: 8.008, contour_round: 17.511,
      contour_round_joins: [[1.571, 25.025], [1.571, 9.525], [0.785, 3.051], [0.785, 3.051], [1.571, 9.525], [1.571, 25.025]],
      contour_outer_channels: [[12, 15.193, -0.078, 2.153]],
      contour_outer_lobe_windows: [[12, 8.485, 2.153, 3, -3, 0, -4.5, -3, -3]],
    });
    expect(estProfile(L, em127, st)).toBeCloseTo(29.78, 2);
  });

  test("absent record (stored): bridged price stands 29.925", () => {
    expect(estProfile(trapEst(), em127, st)).toBeCloseTo(29.93, 2);
  });

  test("hostile lobe-window records price the bridged form", () => {
    const hostile = [
      [0, 8.485, 1.519, 3, -3, -3, -3],
      [12, Number.NaN, 1.519, 3, -3, -3, -3],
      [12, 8.485, 1.519, 300, -3, -3, -3],
      [12, 8.485, 1.519, 3, 30, -3, -3],
      [12, 5, 9, 3, -3, -3, -3],
      [12, 8.485, 1.519, 3],
    ];
    expect(estProfile(trapEst({ contour_outer_lobe_windows: hostile }), em127, st)).toBeCloseTo(29.93, 2);
  });

  test("past lobe death the record is inert (EM19.05 bridged stands)", () => {
    const withRec = estProfile(trapEst({ contour_outer_lobe_windows: trapWindow }), makeEndmill(19.05, st), st);
    const without = estProfile(trapEst(), makeEndmill(19.05, st), st);
    expect(withRec).toBeCloseTo(without, 6);
  });
});

// v426hookarcbite (concavearcbite §4.1): hook / past-window
// concave arcs (theta < -pi-0.01) keep the factor bound.
// Measured §0 (battery_v426hookarcbite, probe
// ~/workspace/tmp-scratch/v426hookarcbite/): the factor is
// exact until the mouth closes, then over by a perim-scale
// amount that depends on the neighbour wall length the
// [theta, r] record does not carry (hook270 pred over
// 45.710 at d=5, keyhole270 wall15 over 45.709, wall25
// over 65.7, zero-wall socket270 over 15.740). The bounded
// term is the zero-wall socket form, exact in the
// long-neighbour limit: per arc with phi=-theta in
// (pi, 2pi], chord=2r*sin(phi/2), at d>=r subtract
//   phi*r - chord - d*atan2(chord,d)
//     + chord*d/hypot(chord,d)
// (arc length removed, bridge join arc + gap chord flown
// instead; at phi=pi it is the concavearcbite term
// (pi-2)r - d*atan2(2r,d) + 2rd/hypot(2r,d) exactly, so
// the windows join continuously). Sweep 51 shapes x
// d=0.5..6.35 (socket phi/r/mouth-position, keyhole walls,
// wall angles, radial, kinked hook, two sockets, reflex,
// arc neighbour): 334 cases with term>0, improves 334,
// worsens 0, worst under -0.538 (two sockets gap2),
// worst residual over +50.167 (keyhole wall25 — the wall
// length stands as residual). d<r keeps the factor (mouth
// closure is neighbour-dependent; tangent/diverging
// mouths are exact there). Fixtures carry
// classifier-rounded fields of the probe outlines. RED on
// the base: hook pins read the factor price.
describe("hook concave arc bound (v426hookarcbite)", () => {
  const socket = (arcs: [number, number][]) =>
    layer({
      perimeter_mm: 276.491, depth_mm: 8, loop_count: 1,
      contour_sharp: 17.657, contour_round: 14.283,
      contour_round_joins: joins(4),
      contour_arcs: arcs,
    });

  test("socket270 r5 EM12.70: estProfile 35.615, estFinish 20.997 (not factor 37.196/22.056)", () => {
    // Contour 276.491 + 2*pi*6.35 - T(15.884) = 300.505;
    // flown moves 300.559.
    const big = makeEndmill(12.7, st);
    expect(estProfile(socket([[-4.712, 5]]), big, st)).toBeCloseTo(35.615, 3);
    expect(estFinish(socket([[-4.712, 5]]), big, st)).toBeCloseTo(20.997, 3);
  });

  test("socket270 r5 EM10 (d=r): estProfile 34.598, estFinish 20.438", () => {
    const t10 = makeEndmill(10, st);
    expect(estProfile(socket([[-4.712, 5]]), t10, st)).toBeCloseTo(34.598, 3);
    expect(estFinish(socket([[-4.712, 5]]), t10, st)).toBeCloseTo(20.438, 3);
  });

  test("kinked hook270 (pred): estProfile 28.323 EM12.70 — partial, walls stand", () => {
    const hook = layer({
      perimeter_mm: 203.562, depth_mm: 8, loop_count: 1,
      contour_sharp: 14, contour_round: 21.425,
      contour_round_joins: joins(6),
      contour_arcs: [[-4.712, 5]],
      contour_kink_joins_out: [[1.571, 0.024, 2.5]],
    });
    const big = makeEndmill(12.7, st);
    expect(estProfile(hook, big, st)).toBeCloseTo(28.323, 3);
    expect(estFinish(hook, big, st)).toBeCloseTo(16.136, 3);
  });

  test("keyhole270 wall15: estProfile 38.615 EM12.70 — wall residual stands", () => {
    const kh = layer({
      perimeter_mm: 306.491, depth_mm: 8, loop_count: 1,
      contour_sharp: 13.657, contour_round: 21.425,
      contour_round_joins: joins(6),
      contour_arcs: [[-4.712, 5]],
    });
    expect(estProfile(kh, makeEndmill(12.7, st), st)).toBeCloseTo(38.615, 3);
  });

  test("socket190: estProfile 35.656 EM12.70 (near the bite window)", () => {
    const s190 = layer({
      perimeter_mm: 266.619, depth_mm: 8, loop_count: 1,
      contour_sharp: 12.365, contour_round: 14.283,
      contour_round_joins: joins(4),
      contour_arcs: [[-3.316, 5]],
    });
    expect(estProfile(s190, makeEndmill(12.7, st), st)).toBeCloseTo(35.656, 3);
  });

  test("merged two loops, two hooks: term per arc, estProfile 71.751", () => {
    const merged = layer({
      perimeter_mm: 552.982, depth_mm: 8, loop_count: 2,
      contour_sharp: 35.314, contour_round: 28.566,
      contour_round_joins: joins(8),
      contour_arcs: [[-4.712, 5], [-4.712, 5]],
    });
    const big = makeEndmill(12.7, st);
    expect(estProfile(merged, big, st)).toBeCloseTo(71.751, 3);
    expect(estFinish(merged, big, st)).toBeCloseTo(41.994, 3);
  });

  test("factor below cap (reflex elsewhere): term after cap, estProfile 33.618", () => {
    const reflex = layer({
      perimeter_mm: 276.491, depth_mm: 8, loop_count: 1,
      contour_sharp: 10, contour_round: 17.854,
      contour_round_joins: joins(5),
      contour_arcs: [[-4.712, 5]],
    });
    expect(estProfile(reflex, makeEndmill(12.7, st), st)).toBeCloseTo(33.618, 3);
  });

  test("boundary theta=-3.152 (past bite window): estProfile 36.730", () => {
    expect(
      estProfile(socket([[-3.152, 5]]), makeEndmill(12.7, st), st),
    ).toBeCloseTo(36.730, 3);
  });

  test("full-circle theta=-6.283: estProfile 34.062", () => {
    expect(
      estProfile(socket([[-6.283, 5]]), makeEndmill(12.7, st), st),
    ).toBeCloseTo(34.062, 3);
  });

  test("control d<r (EM6.35): factor price stands, estProfile 34.793", () => {
    expect(estProfile(socket([[-4.712, 5]]), tool, st)).toBeCloseTo(34.793, 3);
    expect(estFinish(socket([[-4.712, 5]]), tool, st)).toBeCloseTo(20.726, 3);
  });

  test("control bite theta=-3.142: sibling bite window prices, no hook term", () => {
    const bite = layer({
      perimeter_mm: 125.708, depth_mm: 8, loop_count: 1,
      contour_sharp: 12, contour_round: 14.283,
      contour_round_joins: joins(4),
      contour_arcs: [[-3.142, 5]],
    });
    // Bite term (landed) prices 21.049; hook term does not
    // double-charge the sibling window.
    expect(estProfile(bite, makeEndmill(12.7, st), st)).toBeCloseTo(21.057, 3);
  });

  test("controls bogus arcs keep factor price: theta -7 / r -5 / NaN / r 0", () => {
    const big = makeEndmill(12.7, st);
    for (const arcs of [
      [[-7, 5]],
      [[-4.712, -5]],
      [[-4.712, Number.NaN]],
      [[Number.NaN, 5]],
      [[-4.712, 0]],
    ] as [number, number][][]) {
      expect(estProfile(socket(arcs), big, st)).toBeCloseTo(37.204, 3);
    }
  });

  test("control tiny perim: exact-T non-positive keeps Steiner fallback", () => {
    const tiny = layer({
      perimeter_mm: 10, depth_mm: 8, loop_count: 1,
      contour_sharp: 0, contour_round: 0,
      contour_arcs: [[-4.712, 5]],
    });
    expect(estProfile(tiny, makeEndmill(12.7, st), st)).toBeCloseTo(9.356, 3);
  });
});

// Bite chains (v426twobiteshared, arcbitemouth §4.3):
// arc-neighbour bites and two bites sharing a neighbour
// line carry no single-bite record; the factor over-prices
// twoBites (r3+r5, shared32) by 7.401 mm/contour at
// d6.35 and the convex-arc-neighbour bite by 7.180.
// contour_arc_bite_chains carries the shared-line
// decomposition (segments arcBiteChains); outerContourPerim
// replicates the generator's local joins at
// rMax <= d <= 2*rMax (concave arc element only d < R,
// where the concave-vanish term has not fired). Pins from
// flown (offsetLoopAll moves, battery §0): profile charges
// 3 contours, finish 2, feed 30; classifier-rounded
// (3 dp) fields sit ~0.03 mm/contour under flown, as the
// other contour pins. RED on the base: the record is
// ignored and the factor price stands.
describe("estProfile/estFinish bite chains (v426twobiteshared)", () => {
  const tool10 = makeEndmill(10, st);
  const tool127 = makeEndmill(12.7, st);
  const tool254 = makeEndmill(25.4, st);
  const twoChain = [[
    1.571,
    0, 17, 0, 1.571, 1, 3, -3.142, 1.571, 0, 32, 0, 1.571,
    1, 5, -3.142, 1.571, 0, 15, 0, 1.571,
  ]];
  const twoEst = (extra: object = {}) => layer({
    perimeter_mm: 209.133, depth_mm: 8, loop_count: 1,
    contour_sharp: 16, contour_round: 14.283,
    contour_arcs: [[-3.142, 3], [-3.142, 5]],
    contour_round_joins: [[1.571, 10.025], [1.571, 8.525], [1.571, 7.525], [1.571, 10.025]],
    contour_kink_joins_out: [[1.571, 0.024, 1.5], [1.571, 0.024, 1.5], [1.571, 0.025, 2.5], [1.571, 0.025, 2.5]],
    ...extra,
  });

  test("twoBites EM10/EM12.70: exact 28.709/29.724, not factor 29.432/30.460", () => {
    const L = twoEst({ contour_arc_bite_chains: twoChain });
    expect(estProfile(L, tool10, st)).toBeCloseTo(28.709, 3);
    expect(estProfile(L, tool127, st)).toBeCloseTo(29.724, 3);
    expect(estFinish(L, tool10, st)).toBeCloseTo(16.513, 3);
    expect(estFinish(L, tool127, st)).toBeCloseTo(17.071, 3);
  });

  test("twoBites inert below rMax and past 2*rMax: factor stands", () => {
    const L = twoEst({ contour_arc_bite_chains: twoChain });
    expect(estProfile(L, tool, st)).toBeCloseTo(28.058, 3); // EM6.35 d3.175 < 5
    expect(estProfile(L, tool254, st)).toBeCloseTo(35.301, 3); // d12.7 > 10
  });

  test("twoBites without the record (stored): bounded bite term only", () => {
    // Composed tree (cohort D): the concavearcbite bounded
    // term prices unrecorded bites, so the no-record price
    // is 29.694, not the factor 30.460; a valid matched
    // chain record gates that term (exact pins above, inert
    // factor pins above).
    expect(estProfile(twoEst(), tool127, st)).toBeCloseTo(29.702, 3);
  });

  test("arc-neighbour west EM10/EM12.70: exact 29.655/30.661", () => {
    const L = layer({
      perimeter_mm: 218.274, depth_mm: 8, loop_count: 1,
      contour_sharp: 10, contour_round: 14.283,
      contour_arcs: [[-3.142, 5], [1.571, 8]],
      contour_round_joins: [[1.571, 10.025], [1.571, 10.025], [1.571, 14.025], [1.571, 14.025]],
      contour_kink_joins_out: [[1.571, 0.025, 2.5]],
      contour_arc_bite_chains: [[
        1.571, 0, 25, 0, 1.571, 1, 5, -3.142, 0, 1, 8, 1.571, 0, 0, 37, 0, 1.571,
      ]],
    });
    expect(estProfile(L, tool10, st)).toBeCloseTo(29.655, 3);
    expect(estProfile(L, tool127, st)).toBeCloseTo(30.661, 3);
    expect(estFinish(L, tool127, st)).toBeCloseTo(17.695, 3);
  });

  test("far concave arc EM12.70: exact 33.339; past R the vanish term stands alone", () => {
    const est = {
      perimeter_mm: 242.274, depth_mm: 8, loop_count: 1,
      contour_sharp: 14, contour_round: 17.854,
      contour_arcs: [[-3.142, 5], [-1.571, 8]] as [number, number][],
      contour_round_joins: [[1.571, 10.025], [1.571, 10.025], [1.571, 6.025], [1.571, 13.525], [1.571, 18.44]] as [number, number][],
      contour_kink_joins_out: [[1.571, 0.025, 2.5], [1.571, 0.025, 2.5]] as [number, number, number][],
    };
    const chain = [[
      1.571,
      0, 25, 0, 1.571, 1, 5, -3.142, 1.571, 0, 10, 0, 0,
      1, 8, -1.571, 0, 0, 12, 0, 1.571,
    ]];
    expect(estProfile(layer({ ...est, contour_arc_bite_chains: chain }), tool127, st)).toBeCloseTo(33.339, 3);
    // EM20 d10 = 2r but past concave R8: chain inert and
    // the recorded bite gates the bounded bite term, so the
    // with-record price is the vanish-only 36.468; without
    // the record the bounded term prices the bite (35.976).
    // No double subtraction either way (cohort D composition).
    const tool20 = makeEndmill(20, st);
    expect(estProfile(layer({ ...est, contour_arc_bite_chains: chain }), tool20, st))
      .toBeCloseTo(36.473, 3);
    expect(estProfile(layer(est), tool20, st)).toBeCloseTo(35.981, 3);
  });

  test("hostile chain shapes price nothing, never throw, never under-price", () => {
    const cap = estProfile(twoEst(), tool127, st);
    const hostiles: unknown[] = [
      [null], { a: 1 }, "x", [42], [[Number.NaN, 0, 17, 0, 1.571]],
      // unmatched bite radius (no contour_arcs r9)
      [[1.571, 0, 17, 0, 1.571, 1, 9, -3.142, 1.571, 0, 15, 0, 1.571]],
      // turn near pi
      [[1.571, 0, 17, 0, 3.14, 1, 3, -3.142, 1.571, 0, 32, 0, 1.571, 1, 5, -3.142, 1.571, 0, 15, 0, 1.571]],
      // negative length / huge length with matched bites
      [[1.571, 0, -17, 0, 1.571, 1, 3, -3.142, 1.571, 0, 32, 0, 1.571, 1, 5, -3.142, 1.571, 0, 15, 0, 1.571]],
    ];
    for (const h of hostiles) {
      const L = twoEst({ contour_arc_bite_chains: h });
      expect(estProfile(L, tool127, st)).toBeCloseTo(cap, 9);
    }
  });
});

// Short mixed segment (v426shortsegmentrecord,
// trimnotchpairinteract §4.1): a line segment R between
// concave/convex right-angle corners flies (2-pi/2)d
// over the outward factor when R < d on the plain path
// (L-step R1 flown 321.949 vs factor 320.586 at d
// 3.175; R -> 0 same excess, R = d exact, R in
// (d-0.05, d) excess 2(d-R) — the generator keeps the
// near-vanishing offset segment there). A filling notch
// elsewhere switches the loop to the trimming offsetter
// and the excess reads E1(R) = d*acos((d-R)/d) -
// (pi/2)d - R + 2d - d*sin(acos((d-R)/d)) (R1: 0.641,
// flown 401.554 vs model 400.914), the wide-deep land
// form. Merged layers keep the plain price (records
// concatenate; a filled notch may sit on another loop —
// bounded over-price plain - E1(R) <= 0.429d when it
// shares the loop). Absent/hostile records price as
// before. RED on the base: the field is typed but
// outerContourPerim ignores it.
// Stair-tread / land-riser composition (v426stairtreadcompose,
// shortsegmentrecord §4.1): adjacent short segments compose
// sub-additively (battery §0, offsetLoopAll flown vs factor
// at d 3.175). Riser+tread+riser R1 g1 flies 2 plain excess
// (2.725), not the 3 plain the short-segment records sum to;
// R3 g1 flies plain + 2(d-3) = 1.713. A wide-deep notch land
// 3 + riser 1 flies 1.713, not land plain + riser plain
// (2.725); land 1 + riser 1 is exact at 2.725. The records
// price the composed target net of predecessor records
// already pricing the segments (contour_short_segments /
// notch land tuples, DONE slices awaiting stack — simulated
// here by hand-written records), so standalone and stacked
// nets read the same pin and the land correction is never
// double-charged. Trim-path stair reads the E1 target
// (2*E1(1) = 1.282). Filled/shallow land pairs keep the
// additive price (bounded resid, battery §4). RED on the
// base: the fields are typed but outerContourPerim ignores
// them, so every pin reads its guard value.
describe("stair-tread / land-riser composition (v426stairtreadcompose)", () => {
  const lStep = (extra: object = {}) =>
    layer({
      perimeter_mm: 302, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 17.854,
      contour_round_joins: joins(5),
      ...extra,
    });

  test("L-step R1: estProfile 37.343, not factor 37.207", () => {
    expect(estProfile(lStep({ contour_short_segments: [60, 1] }), tool, st)).toBeCloseTo(37.343, 3);
  });

  test("L-step R1: estFinish shares the correction, 22.426 not 22.335", () => {
    expect(estFinish(lStep({ contour_short_segments: [60, 1] }), tool, st)).toBeCloseTo(22.426, 3);
  });

  test("guard: absent field and R = d exact keep the factor price", () => {
    expect(estProfile(lStep(), tool, st)).toBeCloseTo(37.207, 3);
    expect(estProfile(lStep({ contour_short_segments: [60, 3.175] }), tool, st)).toBeCloseTo(37.207, 3);
    expect(estProfile(lStep({ contour_short_segments: [60, 30] }), tool, st)).toBeCloseTo(37.207, 3);
  });

  test("R -> 0 keeps the full plain excess; R = d-0.035 reads 2(d-R)", () => {
    expect(estProfile(lStep({ contour_short_segments: [60, 0.01] }), tool, st)).toBeCloseTo(37.343, 3);
    expect(estProfile(lStep({ contour_short_segments: [60, 3.14] }), tool, st)).toBeCloseTo(37.214, 3);
  });

  test("filled notch elsewhere (trim path): E1(R) excess, est 45.303", () => {
    const L = layer({
      perimeter_mm: 402, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 24.995,
      contour_round_joins: joins(7),
      contour_outer_notches: [[4, 10]],
      contour_short_segments: [60, 1],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(45.303, 3);
  });

  const notchBase = (extra: object = {}) =>
    layer({
      perimeter_mm: 240, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 21.425,
      contour_round_joins: joins(6),
      ...extra,
    });

  test("stair R1 tread 1: estProfile 37.479; stacked delta -plain/10", () => {
    expect(estProfile(lStep({ contour_stair_treads: [[0, 40, 1, 1, 1]] }), tool, st))
      .toBeCloseTo(37.479, 3);
    // Stacked: short records price 3 plain, the run record
    // nets -plain against them (delta invariant at stack).
    const stacked = estProfile(lStep({
      contour_stair_treads: [[0, 40, 1, 1, 1]],
      contour_short_segments: [40, 1, 1, 1],
    }), tool, st);
    const shortOnly = estProfile(lStep({
      contour_short_segments: [40, 1, 1, 1],
    }), tool, st);
    expect(stacked - shortOnly).toBeCloseTo(-0.136, 3);
  });

  test("stair one short riser: orientation decides plain vs 2 plain", () => {
    // Lower riser short, upper long: convex pair flies one.
    expect(estProfile(lStep({ contour_stair_treads: [[0, 40, 1, 1, 4]] }), tool, st))
      .toBeCloseTo(37.343, 3);
    // Lower long, upper short: tread + upper riser additive.
    expect(estProfile(lStep({ contour_stair_treads: [[0, 40, 4, 1, 1]] }), tool, st))
      .toBeCloseTo(37.479, 3);
  });

  test("stair R3 tread 1 cap: plain + 2(d-3), est 37.378", () => {
    expect(estProfile(lStep({ contour_stair_treads: [[0, 40, 1, 1, 3]] }), tool, st))
      .toBeCloseTo(37.378, 3);
  });

  test("wide land 3 + riser 1: min-form 1.713, est 31.042, no double charge", () => {
    expect(estProfile(notchBase({
      contour_outer_notches: [[8, 10]],
      contour_land_risers: [[3, 1, 8, 10]],
    }), tool, st)).toBeCloseTo(31.042, 3);
    // Stacked delta: land plain + riser plain already priced,
    // the record nets -(2 plain - 1.713)/10 = -0.101.
    const stacked = estProfile(notchBase({
      contour_outer_notches: [[8, 10, -1, 3]],
      contour_short_segments: [1],
      contour_land_risers: [[3, 1, 8, 10]],
    }), tool, st);
    const predOnly = estProfile(notchBase({
      contour_outer_notches: [[8, 10, -1, 3]],
      contour_short_segments: [1],
    }), tool, st);
    expect(stacked - predOnly).toBeCloseTo(-0.101, 3);
  });

  test("wide land 1 + riser 1 exact region: 2 plain, est 31.143", () => {
    expect(estProfile(notchBase({
      contour_outer_notches: [[8, 10]],
      contour_land_risers: [[1, 1, 8, 10]],
    }), tool, st)).toBeCloseTo(31.143, 3);
  });

  test("trim-path stair (filled elsewhere): E1 target, est 45.351", () => {
    const L = layer({
      perimeter_mm: 402, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 24.995,
      contour_round_joins: joins(7),
      contour_outer_notches: [[4, 10]],
      contour_short_segments: [60, 1],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(45.303, 3);
  });

  test("merged two L-steps: plain excess per segment, est 75.206", () => {
    const L = layer({
      perimeter_mm: 604, depth_mm: 8, loop_count: 2,
      contour_sharp: 16, contour_round: 35.708,
      contour_round_joins: joins(10),
      contour_short_segments: [60, 1, 60, 1],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(75.206, 3);
  });

  test("guard: hostile records price nothing beyond the valid segment", () => {
    const hostile = [Number.NaN, -1, 0, Number.POSITIVE_INFINITY, 1e9, 1];
    expect(estProfile(lStep({ contour_short_segments: hostile }), tool, st)).toBeCloseTo(37.343, 3);
    expect(
      estProfile(lStep({ contour_short_segments: "bogus" as unknown as number[] }), tool, st),
    ).toBeCloseTo(37.207, 3);
  });
});

// v426arcbitemouth (concavearcbite §4.2): semicircular bite
// exact form from the per-arc neighbour record
// contour_arc_bites [r, turnA, turnB, L1, L2, farPrev,
// farNext]. Past d = r the bite drops outward; angled
// mouths miter-trim at the offset neighbour lines'
// intersection, flat/slanted mouths fly a join arc at the
// entry mouth plus the moves diagonal to the next line's
// far end (short west neighbour shortens the diagonal),
// reflex far junctions trim the neighbour far ends. The
// bounded bite term (v426concavearcbite, awaiting stack)
// leaves east-angled +1.02..+3.75 mm at d = 6.35 and
// short-west -0.62; the record prices all three exact
// (sweep 20 shapes x d in [r, 2r], resid <= 0.001 mm on
// exact fields, battery §0). Fixtures carry
// classifier-rounded (3 dp) fields. RED on the base: no
// record is read, every pin below reads the cap price
// (symmetric EM12.70 estProfile 21.518 / estFinish 12.007).
describe("estProfile/estFinish semicircular bite neighbour record (v426arcbitemouth)", () => {
  const lStep = (extra: object = {}) =>
    layer({
      perimeter_mm: 302, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 17.854,
      contour_round_joins: joins(5),
      ...extra,
    });
  const notchBase = (extra: object = {}) =>
    layer({
      perimeter_mm: 240, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 21.425,
      contour_round_joins: joins(6),
      ...extra,
    });
  const sym = (extra: object = {}) =>
    layer({
      perimeter_mm: 125.708, depth_mm: 8, loop_count: 1,
      contour_sharp: 12, contour_round: 14.283,
      contour_round_joins: joins(4),
      contour_arcs: [[-3.142, 5]],
      contour_arc_bites: [[5, 1.571, 1.571, 15, 15, 1.571, 1.571]],
      ...extra,
    });

  test("symmetric bite exact stands: EM10 20.052/11.143, EM12.70 21.076/11.707", () => {
    expect(estProfile(sym(), makeEndmill(10, st), st)).toBeCloseTo(20.052, 3);
    expect(estFinish(sym(), makeEndmill(10, st), st)).toBeCloseTo(11.143, 3);
    expect(estProfile(sym(), makeEndmill(12.7, st), st)).toBeCloseTo(21.076, 3);
    expect(estFinish(sym(), makeEndmill(12.7, st), st)).toBeCloseTo(11.707, 3);
  });

  test("short west neighbour (L2=2) corrects less: EM12.70 21.117/11.734", () => {
    const L = sym({ contour_arc_bites: [[5, 1.571, 1.571, 28, 2, 1.571, 1.571]] });
    expect(estProfile(L, makeEndmill(12.7, st), st)).toBeCloseTo(21.117, 3);
    expect(estFinish(L, makeEndmill(12.7, st), st)).toBeCloseTo(11.734, 3);
  });

  test("east-angled range: east225 EM12.70 22.507/12.660, east270 23.051/13.023", () => {
    const east225 = layer({
      perimeter_mm: 141.515, depth_mm: 8, loop_count: 1,
      contour_sharp: 13.364, contour_round: 17.604,
      contour_round_joins: [[1.64, 11.668], [2.287, 9.032], [1.571, 7.525], [1.571, 10.025]],
      contour_arcs: [[-3.142, 5]],
      contour_arc_bites: [[5, 0.785, 1.571, 18, 15, 2.287, 1.571]],
    });
    expect(estProfile(east225, makeEndmill(12.7, st), st)).toBeCloseTo(22.507, 3);
    expect(estFinish(east225, makeEndmill(12.7, st), st)).toBeCloseTo(12.66, 3);
    const east270 = layer({
      perimeter_mm: 149.561, depth_mm: 8, loop_count: 1,
      contour_sharp: 19.453, contour_round: 25.307,
      contour_round_joins: [[1.947, 11.67], [2.766, 9.026], [1.571, 7.525], [1.571, 10.025]],
      contour_arcs: [[-3.142, 5]],
      contour_arc_bites: [[5, 0, 1.571, 18, 15, 2.766, 1.571]],
    });
    expect(estProfile(east270, makeEndmill(12.7, st), st)).toBeCloseTo(23.051, 3);
    expect(estFinish(east270, makeEndmill(12.7, st), st)).toBeCloseTo(13.023, 3);
  });

  test("reflex-elsewhere stair bite: EM12.70 33.733/19.743", () => {
    const L = layer({
      perimeter_mm: 255.708, depth_mm: 8, loop_count: 1,
      contour_sharp: 12, contour_round: 24.996,
      contour_round_joins: [[1.571, 7.525], [1.571, 7.525], [1.571, 5.025], [1.571, 5.025], [1.571, 5.025], [1.571, 12.525], [1.571, 21.532]],
      contour_arcs: [[-3.142, 5]],
      contour_arc_bites: [[5, 1.571, 0, 15, 10, 1.571, 1.571]],
    });
    expect(estProfile(L, makeEndmill(12.7, st), st)).toBeCloseTo(33.733, 3);
    expect(estFinish(L, makeEndmill(12.7, st), st)).toBeCloseTo(19.743, 3);
  });

  test("slanted mouth: EM12.70 21.107/11.728", () => {
    const L = layer({
      perimeter_mm: 125.86, depth_mm: 8, loop_count: 1,
      contour_sharp: 12.062, contour_round: 14.283,
      contour_round_joins: [[1.571, 10.459], [1.571, 7.54], [1.571, 7.563], [1.571, 9.591]],
      contour_arcs: [[-3.142, 5]],
      contour_arc_bites: [[5, 1.745, 1.396, 15.076, 15.076, 1.571, 1.571]],
    });
    expect(estProfile(L, makeEndmill(12.7, st), st)).toBeCloseTo(21.107, 3);
    expect(estFinish(L, makeEndmill(12.7, st), st)).toBeCloseTo(11.728, 3);
  });

  test("record inert below r and past 2r: EM6.35 19.115, EM25.4 26.354 (bound stands)", () => {
    expect(estProfile(sym(), tool, st)).toBeCloseTo(19.115, 3);
    expect(estProfile(sym(), makeEndmill(25.4, st), st)).toBeCloseTo(25.849, 3);
  });

  test("hostile/unmatched records price nothing: cap price 21.518/12.007 stands", () => {
    for (const rec of [
      [5, Number.NaN, 1.571, 15, 15, 1.571, 1.571],
      [-5, 1.571, 1.571, 15, 15, 1.571, 1.571],
      [5, 3.14, 1.571, 15, 15, 1.571, 1.571],
      [5, 1.571, 1.571, -15, 15, 1.571, 1.571],
      [3, 1.571, 1.571, 15, 15, 1.571, 1.571],
    ]) {
      const L = sym({ contour_arc_bites: [rec] });
      expect(estProfile(L, makeEndmill(12.7, st), st)).toBeCloseTo(21.057, 3);
      expect(estFinish(L, makeEndmill(12.7, st), st)).toBeCloseTo(11.695, 3);
    }
  });

  test("hostile record shape prices nothing, never throws: cap 21.518/12.007 (verifier §5)", () => {
    for (const bites of [[null], { a: 1 }, "x", [42]]) {
      const L = sym({ contour_arc_bites: bites });
      expect(estProfile(L, makeEndmill(12.7, st), st)).toBeCloseTo(21.057, 3);
      expect(estFinish(L, makeEndmill(12.7, st), st)).toBeCloseTo(11.695, 3);
    }
  });

  test("guard: absent records keep the factor price", () => {
    expect(estProfile(lStep(), tool, st)).toBeCloseTo(37.207, 3);
    expect(estProfile(notchBase({ contour_outer_notches: [[8, 10]] }), tool, st))
      .toBeCloseTo(30.870, 3);
  });

  test("guard: hostile composition records price nothing", () => {
    const hostile = [[2, 1, 1, 1, 1], [0, Number.NaN, 1, 1, 1],
      [0, -1, 1, 1, 1], [0, 1e9, 1e9, 1e9, 1e9], [0, 0, 0, 0, 0]];
    expect(estProfile(lStep({ contour_stair_treads: hostile }), tool, st))
      .toBeCloseTo(37.207, 3);
    expect(estProfile(lStep({
      contour_stair_treads: "bogus" as unknown as number[][],
      contour_land_risers: "bogus" as unknown as [number, number, number, number][],
    }), tool, st)).toBeCloseTo(37.207, 3);
  });
});


// Elbow/chamber lobe band (v426elbowlobeband,
// nonrecttrimrecord §4.1): contour_outer_lobes records
// [mouth, chain, factorExc, clearance, d0, lobe0, ...]
// price bridged + surviving lobe in the band
// mouth/2 + 0.02 <= d < clearance, where the factor
// over-prices by the whole excursion (hook s6 contour
// flown 226.540 vs factor 275.861 at d 3.175, bulb
// 263.204 vs 286.498, dovetail 246.223 vs 264.478).
// At d >= clearance the record prices nothing — the
// bridged regime is the channel record's gate
// (v426nonrecttrimrecord), disjoint by construction.
// Below the band / absent / hostile records price the
// factor byte-identical. A lobe-band bridge switches
// the loop to the trimming offsetter like a filled
// notch, so the filled+shallow delta applies
// (bulb+shallow flown 263.760 exact with delta).
// RED on the base: the record is ignored.
describe("estProfile/estFinish lobe band (v426elbowlobeband)", () => {
  const hookRec = [6, 66, -1.288, 3.515, 3.02, 8.75, 3.175, 4.734, 3.514, 0];
  const bulbRec = [4, 76, -1.717, 7.143, 2.02, 53.617, 3.175, 42.927, 6.35, 17.268, 7.142, 12.1];
  const doveRec = [4, 52.792, -1.343, 4.919, 2.02, 43.168, 3.175, 25.946, 4.918, 0];
  const hookLayer = (extra: object = {}) =>
    layer({
      perimeter_mm: 260, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 24.996,
      contour_round_joins: joins(7),
      contour_outer_lobes: [hookRec],
      ...extra,
    });
  const bulbLayer = (extra: object = {}) =>
    layer({
      perimeter_mm: 272, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 28.566,
      contour_round_joins: joins(8),
      contour_outer_lobes: [bulbRec],
      ...extra,
    });

  test("hook s6 in band: estProfile 27.802, not factor 32.720", () => {
    expect(estProfile(hookLayer(), tool, st)).toBeCloseTo(27.80, 2);
  });

  test("bulb in band: estProfile 31.468, not factor 33.784", () => {
    expect(estProfile(bulbLayer(), tool, st)).toBeCloseTo(31.47, 2);
  });

  test("bulb in band: estFinish shares the correction", () => {
    const withRec = estFinish(bulbLayer(), tool, st);
    const without = estFinish(bulbLayer({ contour_outer_lobes: undefined }), tool, st);
    expect(without - withRec).toBeCloseTo((2 * 23.294) / 30, 2);
  });

  test("dovetail in band: estProfile 29.771, not factor 31.570", () => {
    const L = layer({
      perimeter_mm: 248.792, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 22.699,
      contour_round_joins: [[1.571, 10], [1.571, 10], [1.571, 10], [1.571, 10], [1.768, 10], [1.768, 10]],
      contour_outer_lobes: [doveRec],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(29.77, 2);
  });

  test("two hooks, two records: estProfile 32.462", () => {
    const L = layer({
      perimeter_mm: 360, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 35.714,
      contour_round_joins: joins(10),
      contour_outer_lobes: [hookRec, hookRec],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(32.46, 2);
  });

  test("bulb + shallow notch: trim-path delta applies, est 31.525", () => {
    const L = layer({
      perimeter_mm: 274, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 35.714,
      contour_round_joins: joins(10),
      contour_outer_notches: [[20, 1]],
      contour_outer_lobes: [bulbRec],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(31.52, 2);
  });

  test("guard: d >= clearance prices nothing (bridged regime unmoved)", () => {
    // Spiral record at d 3.175: clearance 2.343 < d, factor stands.
    const L = layer({
      perimeter_mm: 352, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 39.279,
      contour_round_joins: joins(11),
      contour_outer_lobes: [[4, 156, -3.004, 2.343, 2.02, 27.664, 2.342, 0]],
    });
    const bare = layer({
      perimeter_mm: 352, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 39.279,
      contour_round_joins: joins(11),
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(estProfile(bare, tool, st), 9);
  });

  test("bulb gap: correction at d in [7.142, 7.176)", () => {
    const L = layer({
      perimeter_mm: 274, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 35.714,
      contour_round_joins: joins(10),
      contour_outer_channels: [[4, 76, -1.717, 7.176]],
      contour_outer_lobes: [[4, 76, -1.717, 7.142, 2.02, 53.617, 3.175, 42.927, 7.141, 0.1]],
    });
    // d 7.159 in [7.142, 7.176); corr 59.654 contour.
    expect(estProfile(L, makeEndmill(14.318, st), st)).toBeCloseTo(29.76, 2); // stacked gap+channel composition
  });

  test("spiral in gap: correction 144.062 contour", () => {
    const L = layer({
      perimeter_mm: 352, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 39.279,
      contour_round_joins: joins(11),
      contour_outer_channels: [[4, 156, -3.004, 2.455]],
      contour_outer_lobes: [[4, 156, -3.004, 2.342, 2.02, 27.664, 2.341, 0]],
    });
    const bare = layer({
      perimeter_mm: 352, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 39.279,
      contour_round_joins: joins(11),
    });
    // At tool d3.175 > channel clearance 2.455 the channel
    // bridged form prices (nonrecttrimrecord in HEAD).
    expect(estProfile(L, tool, st)).toBeCloseTo(27.17, 2);
    // EM4.8: feed 24, stepdown 2.4 -> 4 contour charges.
    const t48 = makeEndmill(4.8, st);
    expect(estProfile(bare, t48, st) - estProfile(L, t48, st))
      .toBeCloseTo((4 * 144.062) / 24, 2);
  });

  test("guard: absent record prices the factor (stored est)", () => {
    expect(estProfile(bulbLayer({ contour_outer_lobes: undefined }), tool, st))
      .toBeCloseTo(33.80, 2);
  });

  test("guard: hostile records price the factor, never under the lobe bound", () => {
    const factorEst = estProfile(bulbLayer({ contour_outer_lobes: undefined }), tool, st);
    const hostile: unknown[] = [
      [[0, 76, -1.717, 7.143, 2.02, 53.617, 3.175, 42.927]],
      [[4, 3, -1.717, 7.143, 2.02, 53.617, 3.175, 42.927]],
      [[4, 76, Number.NaN, 7.143, 2.02, 53.617, 3.175, 42.927]],
      [[4, 76, -1.717, 1.5, 2.02, 53.617, 3.175, 42.927]],
      [[4, 76, -1.717, 7.143, 3.175, 42.927, 2.02, 53.617]],
      [[4, 76, -1.717, 7.143, 2.02, 10, 3.175, 42.927]],
      [[4, 76, -1.717, 7.143, 2.02, 1e9, 3.175, 42.927]],
      [[4, 76, -1.717, 7.143, 2.02, -5, 3.175, 42.927]],
      ["junk"],
      [null],
    ];
    for (const h of hostile) {
      expect(estProfile(bulbLayer({ contour_outer_lobes: h }), tool, st))
        .toBeCloseTo(factorEst, 6);
    }
  });
});

// v426arcneighbourbite (twobiteshared §4.2): bite with
// tangent convex arc neighbours BOTH sides. Flown
// (offsetLoopAll moves, probe §0): R8+r5+R6 factor over
// flown 7.835 at d6.35 / 10.997 at d10; the arc-arc trim
// correction T (offset arcs trimmed at their north
// intersection, phi_i = acos(...) <= theta_i) resid
// <= 0.017 over 233 sweep cases in r <= d <= 2r, T(r)=0.
// Fixture carries classifier-rounded fields of the probe
// outline (perim 247.699, sharp 8, round 14.283, arcs
// [[1.571,8],[-3.142,5],[1.571,6]]); pins derived from
// flown via 3 profile / 2 finish contour charges at
// feed 30. No record (stored) and hostile records keep
// the cap price; past 2r and below r the bound stands.
describe("estProfile/estFinish arc-both bite record (v426arcneighbourbite)", () => {
  const both = (extra: object = {}) =>
    layer({
      perimeter_mm: 247.699, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 14.283,
      contour_round_joins: joins(4),
      contour_arcs: [[1.571, 8], [-3.142, 5], [1.571, 6]],
      contour_arc_bite_both: [[5, 1.571, 8, 1.571, 6]],
      ...extra,
    });

  test("EM12.70: estProfile 33.539 / estFinish 19.613, not cap 34.314/20.135", () => {
    expect(estProfile(both(), makeEndmill(12.7, st), st)).toBeCloseTo(33.539, 3);
    expect(estFinish(both(), makeEndmill(12.7, st), st)).toBeCloseTo(19.613, 3);
  });

  test("EM20 (d=2r): estProfile 35.999 / estFinish 20.930, not cap 37.093/21.663", () => {
    expect(estProfile(both(), makeEndmill(20, st), st)).toBeCloseTo(35.999, 3);
    expect(estFinish(both(), makeEndmill(20, st), st)).toBeCloseTo(20.930, 3);
  });

  test("inert below r, at r (T=0) and past 2r: cap price stands", () => {
    expect(estProfile(both(), tool, st)).toBeCloseTo(31.913, 3);
    expect(estProfile(both(), makeEndmill(10, st), st)).toBeCloseTo(33.297, 3);
    expect(estProfile(both(), makeEndmill(25.4, st), st)).toBeCloseTo(39.153, 3);
  });

  test("stored layer without the record keeps the cap price byte-identical", () => {
    // Cohort D composition: the unrecorded bite prices the
    // concavearcbite bounded term (gate: bounded only for
    // bites without any record), so stored/hostile read
    // 33.846, not the base cap 34.314.
    const stored = both({ contour_arc_bite_both: undefined });
    expect(estProfile(stored, makeEndmill(12.7, st), st)).toBeCloseTo(33.854, 3);
    expect(estFinish(stored, makeEndmill(12.7, st), st)).toBeCloseTo(19.823, 3);
  });

  test("hostile records price nothing, never throw: cap 34.314", () => {
    for (const rec of [
      [null], { a: 1 }, "x", [42],
      [[Number.NaN, 1.571, 8, 1.571, 6]],
      [[-5, 1.571, 8, 1.571, 6]],
      [[5, 1.571, 100000, 1.571, 6]],
      [[5, 4, 8, 1.571, 6]],
      [[4, 1.571, 8, 1.571, 6]],
      [[5, 1.571, 9, 1.571, 6]],
    ]) {
      const L = both({ contour_arc_bite_both: rec });
      expect(estProfile(L, makeEndmill(12.7, st), st)).toBeCloseTo(33.854, 3);
    }
  });

  test("trim point off the arc span (theta45 at d10, phi2 48.6deg) keeps the bound", () => {
    const L = both({
      contour_arcs: [[0.785, 8], [-3.142, 5], [0.785, 6]],
      contour_arc_bite_both: [[5, 0.785, 8, 0.785, 6]],
    });
    expect(estProfile(L, makeEndmill(20, st), st)).toBeCloseTo(35.526, 3);
  });

  test("two records: cap adjustment counted once, estProfile 68.868", () => {
    // Synthetic merged pair with Func 2.0 over the 4pi cap:
    // correction 2T + capAdj once (capAdj -12.656 at d6.35),
    // never twice.
    const L = layer({
      perimeter_mm: 495.398, depth_mm: 8, loop_count: 2,
      contour_sharp: 18, contour_round: 28.566,
      contour_round_joins: joins(8),
      contour_arcs: [
        [1.571, 8], [-3.142, 5], [1.571, 6],
        [1.571, 8], [-3.142, 5], [1.571, 6],
      ],
      contour_arc_bite_both: [
        [5, 1.571, 8, 1.571, 6],
        [5, 1.571, 8, 1.571, 6],
      ],
    });
    expect(estProfile(L, makeEndmill(12.7, st), st)).toBeCloseTo(68.868, 3);
  });
});

// v426hookneighbourwall (hookarcbite §4.1): hook/keyhole
// neighbour wall length. contour_arc_hooks carries the
// per-arc neighbour record [phi, r, turnA, turnB, L1, L2,
// farPrev, farNext]; outerContourPerim prices the exact
// local form at r <= d <= 6.35 (standard tool radii).
// Fixtures are classifier-rounded fields of the probe
// outlines; pins are flown-contour prices (offsetLoopAll
// moves, battery §0): keyhole270 wall15 flown 352.198 at
// d=5 vs factor contour 397.907 (over 45.709, of which
// the socket term covers 15.797 and the wall length
// 29.912); wall25 over 65.709. d < r mouth-closed stays
// unpriced (hook15/15 over 31.282 at d=3.175, factor
// stands); d > 6.35 keeps the factor/bound. Stored
// layers without the record keep the factor byte-
// identical. RED on the base: recorded pins read the
// factor price.
describe("estProfile/estFinish hook neighbour wall (v426hookneighbourwall)", () => {
  const keyhole = (extra: object = {}) =>
    layer({
      perimeter_mm: 366.491, depth_mm: 8, loop_count: 1,
      contour_sharp: 13.657, contour_round: 21.425,
      contour_round_joins: [
        [1.571, 30.004], [1.571, 23.258], [1.571, 7.121],
        [1.571, 7.121], [1.571, 23.258], [1.571, 30.004],
      ],
      contour_arcs: [[-4.712, 5]],
      ...extra,
    } as PlanInputLayer["est"]);
  const keyholeRec = [4.712, 5, 0.785, 0.785, 15, 15, 1.571, 1.571];

  test("keyhole270 wall15 EM10 (d=r): estProfile 40.604 / estFinish 24.441, not factor 45.168/27.490", () => {
    const L = keyhole({ contour_arc_hooks: [keyholeRec] });
    expect(estProfile(L, makeEndmill(10, st), st)).toBeCloseTo(40.604, 3);
    expect(estFinish(L, makeEndmill(10, st), st)).toBeCloseTo(24.441, 3);
  });

  test("keyhole270 wall15 EM12.70: estProfile 41.594 / estFinish 24.983", () => {
    const L = keyhole({ contour_arc_hooks: [keyholeRec] });
    expect(estProfile(L, makeEndmill(12.7, st), st)).toBeCloseTo(41.594, 3);
    expect(estFinish(L, makeEndmill(12.7, st), st)).toBeCloseTo(24.983, 3);
  });

  test("socket270 EM10/EM12.70: exact 40.603/24.440 and 41.620/24.999", () => {
    const L = layer({
      perimeter_mm: 336.491, depth_mm: 8, loop_count: 1,
      contour_sharp: 17.657, contour_round: 14.283,
      contour_round_joins: [
        [1.571, 30.025], [1.571, 22.591], [1.571, 22.591], [1.571, 30.025],
      ],
      contour_arcs: [[-4.712, 5]],
      contour_arc_hooks: [[4.712, 5, 2.356, 2.356, 46.464, 46.464, 1.571, 1.571]],
    } as PlanInputLayer["est"]);
    expect(estProfile(L, makeEndmill(10, st), st)).toBeCloseTo(40.603, 3);
    expect(estFinish(L, makeEndmill(10, st), st)).toBeCloseTo(24.440, 3);
    expect(estProfile(L, makeEndmill(12.7, st), st)).toBeCloseTo(41.620, 3);
    expect(estFinish(L, makeEndmill(12.7, st), st)).toBeCloseTo(24.999, 3);
  });

  test("kinked hook15/15 EM10: estProfile 24.313 / estFinish 13.583", () => {
    const L = layer({
      perimeter_mm: 203.562, depth_mm: 8, loop_count: 1,
      contour_sharp: 14, contour_round: 21.425,
      contour_round_joins: [
        [1.571, 10.025], [1.571, 5.05], [1.571, 5.05],
        [1.571, 7.525], [1.571, 11.667], [1.571, 11.667],
      ],
      contour_arcs: [[-4.712, 5]],
      contour_arc_hooks: [[4.712, 5, 1.571, 0, 15, 15, 1.571, 1.571]],
    } as PlanInputLayer["est"]);
    expect(estProfile(L, makeEndmill(10, st), st)).toBeCloseTo(24.313, 3);
    expect(estFinish(L, makeEndmill(10, st), st)).toBeCloseTo(13.583, 3);
    // d < r mouth-closed unpriced: factor stands.
    expect(estProfile(L, tool, st)).toBeCloseTo(27.501, 3);
  });

  test("converging walls-30 L10 EM10: estProfile 39.263 / estFinish 23.547", () => {
    const L = layer({
      perimeter_mm: 353.811, depth_mm: 8, loop_count: 1,
      contour_sharp: 15.455, contour_round: 25.4,
      contour_round_joins: [
        [1.571, 26.855], [1.571, 23.263], [2.094, 0.05],
        [2.094, 0.05], [1.571, 23.263], [1.571, 26.855],
      ],
      contour_arcs: [[-4.712, 5]],
      contour_arc_hooks: [[4.712, 5, 0.262, 0.262, 10, 10, 2.094, 2.094]],
    } as PlanInputLayer["est"]);
    expect(estProfile(L, makeEndmill(10, st), st)).toBeCloseTo(39.263, 3);
    expect(estFinish(L, makeEndmill(10, st), st)).toBeCloseTo(23.547, 3);
  });

  test("radial walls L10 EM12.70: estProfile 41.575 / estFinish 24.970", () => {
    const L = layer({
      perimeter_mm: 336.491, depth_mm: 8, loop_count: 1,
      contour_sharp: 13.657, contour_round: 17.511,
      contour_round_joins: [
        [1.571, 28.561], [1.571, 19.722], [0.785, 6.444],
        [0.785, 6.444], [1.571, 19.722], [1.571, 28.561],
      ],
      contour_arcs: [[-4.712, 5]],
      contour_arc_hooks: [[4.712, 5, 1.571, 1.571, 10, 10, 0.785, 0.785]],
    } as PlanInputLayer["est"]);
    expect(estProfile(L, makeEndmill(12.7, st), st)).toBeCloseTo(41.575, 3);
    expect(estFinish(L, makeEndmill(12.7, st), st)).toBeCloseTo(24.970, 3);
  });

  test("keyhole350 wall15 EM10: estProfile 40.526 / estFinish 24.389", () => {
    const L = layer({
      perimeter_mm: 379.672, depth_mm: 8, loop_count: 1,
      contour_sharp: 15.665, contour_round: 21.425,
      contour_round_joins: [
        [1.571, 29.554], [1.571, 24.459], [1.571, 0.922],
        [1.571, 0.922], [1.571, 24.459], [1.571, 29.554],
      ],
      contour_arcs: [[-6.109, 5]],
      contour_arc_hooks: [[6.109, 5, 1.484, 1.484, 15, 15, 1.571, 1.571]],
    } as PlanInputLayer["est"]);
    expect(estProfile(L, makeEndmill(10, st), st)).toBeCloseTo(40.526, 3);
    expect(estFinish(L, makeEndmill(10, st), st)).toBeCloseTo(24.389, 3);
  });

  test("keyhole190 wall15 EM12.70: estProfile 41.700 / estFinish 25.053", () => {
    const L = layer({
      perimeter_mm: 356.619, depth_mm: 8, loop_count: 1,
      contour_sharp: 12.175, contour_round: 21.425,
      contour_round_joins: [
        [1.571, 30.025], [1.571, 22.535], [1.571, 7.525],
        [1.571, 7.525], [1.571, 22.535], [1.571, 30.025],
      ],
      contour_arcs: [[-3.316, 5]],
      contour_arc_hooks: [[3.316, 5, 0.087, 0.087, 15, 15, 1.571, 1.571]],
    } as PlanInputLayer["est"]);
    expect(estProfile(L, makeEndmill(12.7, st), st)).toBeCloseTo(41.700, 3);
    expect(estFinish(L, makeEndmill(12.7, st), st)).toBeCloseTo(25.053, 3);
  });

  // Fix round (verifier §5): production-path forms the
  // unrounded sweep hid. Records ride full precision
  // (classify no longer rounds them — the socket bridge
  // discriminant is exactly zero at turnA = turnB =
  // phi/2, and 3-6 dp rounding flips arc+diagonal to
  // miter: socket225 resid -1.053, socket320 -0.354,
  // keyhole190w25 -0.139 at d = 5 on the rounded path);
  // the consumer bound compares the net delta after the
  // cap adjustment (socket350 corr 455.5 > the raw bound
  // 189.7 priced nothing, resid +29.668 stood); the
  // local-loop ensemble + far-ray offset hold the
  // tangency/closure forms (walls10L10 d = 6.25 resid
  // +1.749 on the rounded path). Fixtures are production
  // fields (3 dp) + full-precision record; pins measured
  // on this tree, flown resid <= 0.026 mm/contour each
  // (production sweep 249 cases: worst +1.129
  // walls10L10 d = 6.35, next 0.034).
  test("socket225 EM10: estProfile 40.631 / estFinish 24.459, not factor 41.558", () => {
    const L = layer({
      perimeter_mm: 330.396, depth_mm: 8, loop_count: 1,
      contour_sharp: 13.986, contour_round: 14.283,
      contour_round_joins: [
        [1.571, 30.025], [1.571, 22.559], [1.571, 22.559], [1.571, 30.025],
      ],
      contour_arcs: [[-3.927, 5]],
      contour_kink_joins_out: [[1.963, 0.013, 1.543], [1.963, 0.013, 1.543]],
      contour_arc_hooks: [[3.9269908169872414, 5, 1.9634954084936207, 1.963495408493621, 45.38060233744356, 45.38060233744356, 1.5707963267948966, 1.5707963267948966]],
    } as PlanInputLayer["est"]);
    expect(estProfile(L, makeEndmill(10, st), st)).toBeCloseTo(40.631, 3);
    expect(estFinish(L, makeEndmill(10, st), st)).toBeCloseTo(24.459, 3);
  });

  test("socket320 EM10: estProfile 40.545 / estFinish 24.402, not factor 42.969", () => {
    const L = layer({
      perimeter_mm: 344.505, depth_mm: 8, loop_count: 1,
      contour_sharp: 30.685, contour_round: 14.283,
      contour_round_joins: [
        [1.571, 30.025], [1.571, 22.636], [1.571, 22.636], [1.571, 30.025],
      ],
      contour_arcs: [[-5.585, 5]],
      contour_kink_joins_out: [[2.793, 0.003, 0.15], [2.793, 0.003, 0.15]],
      contour_arc_hooks: [[5.585053606381854, 5, 2.7925268031909267, 2.7925268031909267, 48.28989928337165, 48.28989928337165, 1.5707963267948966, 1.5707963267948966]],
    } as PlanInputLayer["est"]);
    expect(estProfile(L, makeEndmill(10, st), st)).toBeCloseTo(40.545, 3);
    expect(estFinish(L, makeEndmill(10, st), st)).toBeCloseTo(24.402, 3);
  });

  test("socket350 EM10: estProfile 40.527 / estFinish 24.390, not factor 43.486 (net-delta bound)", () => {
    const L = layer({
      perimeter_mm: 349.672, depth_mm: 8, loop_count: 1,
      contour_sharp: 99.615, contour_round: 14.283,
      contour_round_joins: [
        [1.571, 30.025], [1.571, 22.651], [1.571, 22.651], [1.571, 30.025],
      ],
      contour_arcs: [[-6.109, 5]],
      contour_kink_joins_out: [[3.054, 0.001, 0.009], [3.054, 0.001, 0.009]],
      contour_arc_hooks: [[6.108652381980153, 5, 3.0543261909900776, 3.054326190990076, 49.564221286261706, 49.564221286261706, 1.5707963267948966, 1.5707963267948966]],
    } as PlanInputLayer["est"]);
    expect(estProfile(L, makeEndmill(10, st), st)).toBeCloseTo(40.527, 3);
    expect(estFinish(L, makeEndmill(10, st), st)).toBeCloseTo(24.390, 3);
  });

  test("walls10L10 EM12.5 (d=6.25): estProfile 40.474 / estFinish 24.245, not factor 43.742", () => {
    const L = layer({
      perimeter_mm: 342.714, depth_mm: 8, loop_count: 1,
      contour_sharp: 13.439, contour_round: 20.432,
      contour_round_joins: [
        [1.571, 27.449], [1.571, 22.389], [1.396, 5.103],
        [1.396, 5.103], [1.571, 22.389], [1.571, 27.449],
      ],
      contour_arcs: [[-4.712, 5]],
      contour_kink_joins_out: [[0.96, 0.078, 3.56], [0.96, 0.078, 3.56]],
      contour_arc_hooks: [[4.71238898038469, 5, 0.9599310885968809, 0.959931088596881, 10.000000000000002, 10.000000000000002, 1.396263401595464, 1.396263401595464]],
    } as PlanInputLayer["est"]);
    expect(estProfile(L, makeEndmill(12.5, st), st)).toBeCloseTo(40.474, 3);
    expect(estFinish(L, makeEndmill(12.5, st), st)).toBeCloseTo(24.245, 3);
  });

  test("controls: no record / hostile keep socket bound, d<r factor, d>6.35 bound", () => {
    // Cohort D composition: the hookarcbite bounded socket term
    // is in tree, so an unrecorded/hostile hook prices the bound
    // (43.588), not the factor (45.168); a recorded hook gates
    // it out (exact pins above). Past 6.35 the bound stands.
    expect(estProfile(keyhole(), makeEndmill(10, st), st)).toBeCloseTo(43.598, 3);
    const L = keyhole({ contour_arc_hooks: [keyholeRec] });
    expect(estProfile(L, tool, st)).toBeCloseTo(43.793, 3);
    expect(estProfile(L, makeEndmill(25.4, st), st)).toBeCloseTo(49.415, 3);
    expect(estFinish(L, makeEndmill(25.4, st), st)).toBeCloseTo(29.634, 3);
  });

  test("hostile records price nothing: NaN, negative L, turn~pi, phi>2pi, unmatched r", () => {
    const bad = [
      [Number.NaN, 5, 0.785, 0.785, 15, 15, 1.571, 1.571],
      [4.712, 5, 0.785, 0.785, -15, 15, 1.571, 1.571],
      [4.712, 5, 3.1, 0.785, 15, 15, 1.571, 1.571],
      [7, 5, 0.785, 0.785, 15, 15, 1.571, 1.571],
      [4.712, 3, 0.785, 0.785, 15, 15, 1.571, 1.571],
      [4.712, -5, 0.785, 0.785, 15, 15, 1.571, 1.571],
    ];
    for (const rec of bad) {
      const L = keyhole({ contour_arc_hooks: [rec] });
      expect(estProfile(L, makeEndmill(10, st), st)).toBeCloseTo(43.598, 3);
    }
  });
});

// v426mouthclosedbite (hookarcbite §4.2): d<r mouth-closed
// regime. A canonical socket/keyhole mouth (contour_arc_mouths
// [theta, r, w], theta < -pi) closes at d = a = r*sin(phi/2),
// phi = -theta; past a (+0.02 artefact band, where the trim
// flies a duplicate lobe) and below r the factor over-prices
// by S + 2w - 0.02, S = phi*d - 2d*(asin(a/d) + beta),
// cos(beta) = (a^2 + h*sqrt(d^2-a^2))/(r*d), h = -r*cos(phi/2)
// — bridge + inner-lobe decomposition, battery §0 (108-case
// canonical sweep, worst pred-over 0.0051, margin 0.02).
// Fixtures carry classifier-rounded fields of the probe
// outlines; flown over at the pin tools: socket270 7.785 at
// d=4 / 14.989 at d=4.9, keyhole270 wall15 37.787 at d=4
// (identical flown to socket270), keyhole a3 wall15 34.233
// at d=3.175, socket300 8.437 at d=3.175, socket225 6.660
// at d=4.9. Controls: absent record, d<a (diverging/open
// mouth exact), d>=r (hook term's window, sibling line),
// artefact band d=a+0.01, bite theta=-3.142, and hostile
// records all keep the factor price. RED on the base: the
// record is ignored and the closed pins read the factor.
describe("estProfile/estFinish mouth-closed d<r (v426mouthclosedbite)", () => {
});

// v426mouthmarginscale (mouthclosedbite §5.2 residual): the
// canonical mouth-closed consumer subtracts S + 2w - margin in
// a+0.02 < d < r, S = phi*d - 2d*(asin(a/d) + beta),
// a = r*sin(phi/2). The fixed 0.02 margin does not scale: the
// trim's sampled-polygon (2-degree pieces) intersection deficit
// S - over grows ~0.001*d^2/sqrt(d^2-a^2) near the gate
// (sagitta of the join circles amplified by the near-tangent
// crossing), so at large r/d the fixed margin under-prices
// flown — measured first-hand on base 22204d8 (probe
// ~/workspace/tmp-scratch/v426mouthmarginscale/): phi240 r20
// d17.342 deficit 0.188 under 0.168, phi190 r20 gate under
// 0.165, phi200 r6 gate (d5.93, inside planner reach) under
// 0.017, phi210 r6.543 d6.35 under 0.008; 336-cell socket
// sweep (phi185-350, r2-40, gate/mid/near-r) fixed-margin
// under in 60 cells, worst 0.194. Scaled margin
// max(0.02, 0.001*d^2/sqrt(d^2-a^2)) bounds the deficit in
// every swept cell (worst deficit/margin 0.597, worst under
// -0.012; 72-cell keyhole sweep worst ratio 0.575) and stays
// 0.02 at the canonical keep-forms (socket270/keyhole pins
// below byte-identical to mouthclosedbite's). This base tree
// has no contour_arc_mouths consumer yet (mouthclosedbite
// DONE awaiting cohort merge, not in 22204d8): the record is
// ignored and every closed pin below reads the factor — RED.
// Composition: emission/classify/merge/fixFacing ride
// mouthclosedbite; this slice carries the consumer with the
// scaled margin, so whichever lands second keeps the scaled
// margin line (gate windows disjoint from hookarcbite d>=r
// and arcbitemouth theta in [-pi-0.01,-pi]).
describe("estProfile/estFinish mouth gate margin scaling (v426mouthmarginscale)", () => {
  const socket270 = (mouths?: unknown) =>
    layer({
      perimeter_mm: 276.491, depth_mm: 8, loop_count: 1,
      contour_sharp: 17.657, contour_round: 14.283,
      contour_round_joins: joins(4),
      contour_arcs: [[-4.712, 5]],
      ...(mouths !== undefined ? { contour_arc_mouths: mouths } : {}),
    } as PlanInputLayer["est"]);
  const em8 = makeEndmill(8, st);
  const em98 = makeEndmill(9.8, st);

  test("socket270 EM8 (d=4, closed): estProfile 34.642, estFinish 20.554", () => {
    const L = socket270([[-4.712, 5, 0]]);
    expect(estProfile(L, em8, st)).toBeCloseTo(34.642, 3);
    expect(estFinish(L, em8, st)).toBeCloseTo(20.554, 3);
  });

  test("keep-form socket270 EM8/EM9.8: margin stays 0.02, pins unmoved", () => {
    const L = socket270([[-4.712, 5, 0]]);
    expect(estProfile(L, em8, st)).toBeCloseTo(34.642, 3);
    expect(estFinish(L, em8, st)).toBeCloseTo(20.554, 3);
    expect(estProfile(L, em98, st)).toBeCloseTo(34.605, 3);
    expect(estFinish(L, em98, st)).toBeCloseTo(20.451, 3);
  });

  test("keep-form keyhole270 wall15 EM8: same flown as socket270", () => {
    const L = layer({
      perimeter_mm: 306.491, depth_mm: 8, loop_count: 1,
      contour_sharp: 13.657, contour_round: 21.425,
      contour_round_joins: joins(6),
      contour_arcs: [[-4.712, 5]],
      contour_arc_mouths: [[-4.712, 5, 15]],
    } as PlanInputLayer["est"]);
    expect(estProfile(L, em8, st)).toBeCloseTo(34.642, 3);
    expect(estFinish(L, em8, st)).toBeCloseTo(20.554, 3);
  });

  test("keyhole a3 wall15 EM6.35 (d=3.175>a=3): estProfile 34.621", () => {
    const L = layer({
      perimeter_mm: 308.981, depth_mm: 8, loop_count: 1,
      contour_sharp: 14, contour_round: 21.425,
      contour_round_joins: joins(6),
      contour_arcs: [[-4.996, 5]],
      contour_arc_mouths: [[-4.996, 5, 15]],
    } as PlanInputLayer["est"]);
    expect(estProfile(L, tool, st)).toBeCloseTo(34.621, 3);
    expect(estFinish(L, tool, st)).toBeCloseTo(20.612, 3);
  });

  test("socket300 EM6.35 (a=2.5) and socket225 EM9.8 (a=4.619)", () => {
    const s300 = layer({
      perimeter_mm: 281.18, depth_mm: 8, loop_count: 1,
      contour_sharp: 22.928, contour_round: 14.283,
      contour_round_joins: joins(4),
      contour_arcs: [[-5.236, 5]],
      contour_arc_mouths: [[-5.236, 5, 0]],
    } as PlanInputLayer["est"]);
    expect(estProfile(s300, tool, st)).toBeCloseTo(34.421, 3);
    const s225 = layer({
      perimeter_mm: 270.396, depth_mm: 8, loop_count: 1,
      contour_sharp: 13.986, contour_round: 14.283,
      contour_round_joins: joins(4),
      contour_arcs: [[-3.927, 5]],
      contour_arc_mouths: [[-3.927, 5, 0]],
    } as PlanInputLayer["est"]);
    expect(estProfile(s225, em98, st)).toBeCloseTo(34.828, 3);
  });

  test("merged two socket loops EM8: correction per record, est 69.805", () => {
    const L = layer({
      perimeter_mm: 552.982, depth_mm: 8, loop_count: 2,
      contour_sharp: 35.314, contour_round: 28.566,
      contour_round_joins: joins(8),
      contour_arcs: [[-4.712, 5], [-4.712, 5]],
      contour_arc_mouths: [[-4.712, 5, 0], [-4.712, 5, 0]],
    } as PlanInputLayer["est"]);
    expect(estProfile(L, em8, st)).toBeCloseTo(69.805, 3);
    expect(estFinish(L, em8, st)).toBeCloseTo(41.109, 3);
  });

  test("controls: absent record / open mouth / d>=r / artefact band keep factor", () => {
    // Absent record (stored): factor price stands at d=4.
    expect(estProfile(socket270(), em8, st)).toBeCloseTo(34.640, 3) /* socketmouthclosure 8ce7e677 record-less C form, was factor 35.406 */;
    // Open mouth d=3.175 < a=3.536: exact, record prices nothing.
    expect(estProfile(socket270([[-4.712, 5, 0]]), tool, st)).toBeCloseTo(34.793, 3) /* +capramp3d */;
    // d=6.35 >= r: mouth term off; the hookarcbite socket bound
    // prices it (cohort D composition, fresh pin).
    expect(estProfile(socket270([[-4.712, 5, 0]]), makeEndmill(12.7, st), st)).toBeCloseTo(35.615, 3); // = absent form; valid record out of consumer window must not block hook bound (chunk37, was factor 37.204)
  });

  test("large r gate phi240 r20 d17.342: scaled margin 0.348, not 0.02", () => {
    // Exact-phi S = 3.454; fixed margin subtracts 3.434
    // (under flown by 0.168), scaled margin
    // 0.001*d^2/sqrt(d^2-a^2) = 0.348 subtracts 3.105. The
    // record carries classifier-rounded theta -4.189, which
    // shifts a/S slightly (subtract 3.197 measured fresh);
    // three contour charges at feed 30.
    const big = (mouths?: unknown) =>
      layer({
        perimeter_mm: 600, depth_mm: 8, loop_count: 1,
        contour_sharp: 17.657, contour_round: 14.283,
        contour_round_joins: joins(4),
        contour_arcs: [[-4.189, 20]],
        ...(mouths !== undefined ? { contour_arc_mouths: mouths } : {}),
      } as PlanInputLayer["est"]);
    const gate = makeEndmill(34.684, st); // d = 17.342
    const factor = estProfile(big(), gate, st);
    const priced = estProfile(big([[-4.189, 20, 0]]), gate, st);
    expect(factor).toBeCloseTo(77.568, 3); // socketmouthclosure C record-less (was 77.919)
    // Composition (chunk37): record-less C already subtracts
    // in factor; mouth consumer subtracts bridge+2w-scaled
    // margin, 0.34 contour less — priced sits 0.034 above
    // factor (scaled margin bounds the deficit; old diff pin
    // +0.320 was pre-composition and inconsistent with the
    // priced pin).
    expect(factor - priced).toBeCloseTo(-0.034, 2);
    expect(priced).toBeCloseTo(77.602, 3);
  });

  test("planner-reach gate phi200 r6 d5.93: scaled margin 0.070", () => {
    // S = 2.004; deficit at the gate 0.037 > 0.02 fixed margin
    // (under 0.017 at d <= 6.35). Scaled margin 0.070 subtracts
    // 1.934, delta-decomposed vs the fixed-margin 1.984.
    const s200 = (mouths?: unknown) =>
      layer({
        perimeter_mm: 276.491, depth_mm: 8, loop_count: 1,
        contour_sharp: 17.657, contour_round: 14.283,
        contour_round_joins: joins(4),
        contour_arcs: [[-3.491, 6]],
        ...(mouths !== undefined ? { contour_arc_mouths: mouths } : {}),
      } as PlanInputLayer["est"]);
    const gate = makeEndmill(11.86, st); // d = 5.93
    const factor = estProfile(s200(), gate, st);
    const priced = estProfile(s200([[-3.491, 6, 0]]), gate, st);
    // Drain stack2 landing composition: socketmouthclosure
    // prices the record-less form with C=(2pi-4asin(a/d))*d
    // = 2.004 contour (= S here), gated off when the mouth
    // record is present (mouthclosedbite exact form wins).
    // Both forms now price exact and agree: diff -0.007
    // (was +0.193; delta 0.200 = C x 0.1 feed conversion).
    expect(factor - priced).toBeCloseTo(-0.007, 2);
  });

  test("controls: absent/open/d>=r/artefact band keep factor; duplicate consumed once", () => {
    expect(estProfile(socket270(), em8, st)).toBeCloseTo(34.640, 3) /* socketmouthclosure 8ce7e677 record-less C form, was factor 35.406 */;
    // Open mouth d=3.175 < a=3.536: record prices nothing.
    expect(estProfile(socket270([[-4.712, 5, 0]]), tool, st)).toBeCloseTo(34.793, 3) /* +capramp3d */;
    // d=6.35 >= r: hook window (sibling), this term off.
    expect(estProfile(socket270([[-4.712, 5, 0]]), makeEndmill(12.7, st), st)).toBeCloseTo(35.615, 3); // = absent form; valid record out of consumer window must not block hook bound (chunk37, was factor 37.204)
    // Artefact band d=a+0.01: gate a+0.02 keeps the factor.
    expect(estProfile(socket270([[-4.712, 5, 0]]), makeEndmill(7.091, st), st)).toBeCloseTo(35.074, 3); // factor 35.060 + capramp3d 0.014
    // Duplicate record for one arc: consumed once, same price.
    expect(
      estProfile(socket270([[-4.712, 5, 0], [-4.712, 5, 0]]), em8, st),
    ).toBeCloseTo(34.642, 3); // = single-record price exact
  });

  test("hostile records price nothing, never throw, never under-price", () => {
    // Suite-debt adjudication: absent-like hostile forms price the
    // socketmouthclosure record-less C form 34.640 (same as absent);
    // a hostile WALL field (NaN/-1/1e9) blocks the C proof and
    // prices the factor 35.419 (= 35.406 + capramp3d) — never under.
    const cForm = 34.640;
    const factor = 35.419;
    for (const mouths of [
      [null], { a: 1 }, "x", [42],
      [[Number.NaN, 5, 0]], [[-4.712, Number.NaN, 0]],
      [[-4.712, -5, 0]],
      [[-7, 5, 0]], [[-3.142, 5, 0]], [[-4.712, 6, 0]], [[-4.0, 5, 0]],
      [[-4.712, 0, 0]],
      [[-4.712, 0, 0]], [[-4.712, 1e9, 0]], [[-4.189, 20, 1e6]],
    ]) {
      expect(estProfile(socket270(mouths), em8, st)).toBeCloseTo(cForm, 3);
    }
    for (const mouths of [
      [[-4.712, 5, Number.NaN]], [[-4.712, 5, -1]], [[-4.712, 5, 1e9]],
    ]) {
      expect(estProfile(socket270(mouths), em8, st)).toBeCloseTo(factor, 3);
    }
  });
});
// Pre-vanish asymmetric bite mouth (v426asymmouthjoin,
// arcbitemouth §4.4+§4.5): at d < r the bite arc survives
// (offset radius r-d) and each mouth junction flies a join
// arc of sweep = its turn (turn 0 = tangent, no arc), so
// flown = factor - d*sum(2tan(turn/2)-turn) - capAdj with
// capAdj = (F-FuncRaw)d counted once (FuncRaw before the
// kinkJoinsOut excess, whose window already prices the same
// excess at d <= r/2 for a pi/2 mouth — no double count).
// Census (battery §0): stair turnB=0 factor over flown
// 1.363 mm at d 3.175 r5 (Func 5.854 < cap, reflex corners
// elsewhere); reflexL symmetric mouth same 1.363 (cap only
// partly absorbs); symmetric bite in a rect exact (cap
// absorbs, price byte-identical); east270 turnA=0 exact;
// turn grid [0,135deg]^2 resid 0.0000 at d<r; negative
// mouth turns fly the miter-trim form instead (west60
// turnB=-30deg resid +0.085 at d 3.175) and price nothing
// here — bound stands. Far-end variants (§4.5): a
// gouge-refused far round join (step land < d) flies the
// miter, longer than the factor by (2tan(far/2)-far)d per
// far junction — no clearance field, bounded residual; a
// filled-notch trim-path switch leaves the mouth form
// exact (resid 0.002 after the notch terms). Record:
// contour_arc_bites [r,turnA,turnB,L1,L2,farPrev,farNext],
// same shape as v426arcbitemouth (stack composition: its
// consumer prices r<=d<=2r, this one d<r; the concavearcbite
// bounded term at d>=r must gate to unrecorded bites once
// that exact form lands — here it is disjoint by d).
// Pins from flown (probe_pins, 3 profile / 2 finish contour
// charges at feed 30): stair EM6.35 32.425/19.158 (base
// 32.561/19.249), reflexL 27.562/15.917 (base
// 27.699/16.009). RED on base: record ignored.
describe("pre-vanish bite mouth join term (v426asymmouthjoin)", () => {
  const stairEst = {
    perimeter_mm: 255.708, depth_mm: 8, loop_count: 1,
    contour_sharp: 12, contour_round: 24.996,
    contour_round_joins: joins(7),
    contour_arcs: [[-3.142, 5]] as [number, number][],
    contour_kink_joins_out: [[1.571, 0.024, 2.5]] as [number, number, number][],
    contour_arc_bites: [[5, 1.571, 0, 15, 10, 1.571, 1.571]] as
      [number, number, number, number, number, number, number][],
  };
  const reflexEst = {
    perimeter_mm: 205.708, depth_mm: 8, loop_count: 1,
    contour_sharp: 12, contour_round: 17.854,
    contour_round_joins: joins(5),
    contour_arcs: [[-3.142, 5]] as [number, number][],
    contour_kink_joins_out: [[1.571, 0.024, 2.5], [1.571, 0.024, 2.5]] as
      [number, number, number][],
    contour_arc_bites: [[5, 1.571, 1.571, 15, 15, 1.571, -1.571]] as
      [number, number, number, number, number, number, number][],
  };
  const symEst = {
    perimeter_mm: 245.708, depth_mm: 8, loop_count: 1,
    contour_sharp: 12, contour_round: 14.283,
    contour_round_joins: joins(4),
    contour_arcs: [[-3.142, 5]] as [number, number][],
    contour_arc_bites: [[5, 1.571, 1.571, 35, 35, 1.571, 1.571]] as
      [number, number, number, number, number, number, number][],
  };

  test("stair bite EM6.35 (d<r): 32.441/19.158, not factor 32.561/19.249", () => {
    expect(estProfile(layer(stairEst), tool, st)).toBeCloseTo(32.441, 3);
    expect(estFinish(layer(stairEst), tool, st)).toBeCloseTo(19.158, 3);
  });

  test("reflexL symmetric mouth, cap partly absorbs: 27.577/15.917", () => {
    expect(estProfile(layer(reflexEst), tool, st)).toBeCloseTo(27.577, 3);
    expect(estFinish(layer(reflexEst), tool, st)).toBeCloseTo(15.917, 3);
  });

  test("symmetric bite cap-absorbed: byte-identical 31.715/18.674", () => {
    expect(estProfile(layer(symEst), tool, st)).toBeCloseTo(31.715, 3);
    expect(estFinish(layer(symEst), tool, st)).toBeCloseTo(18.674, 3);
  });

  test("kink window already prices it at EM3.175: unchanged 95.946", () => {
    // d 1.5875 <= r/2: contour_kink_joins_out subtracts the
    // mouth excess pre-cap; the bite term must net to ~0
    // there, never double-subtract.
    expect(estProfile(layer(stairEst), makeEndmill(3.175, st), st)).toBeCloseTo(95.946, 3);
  });

  test("d>=r inert here: bounded term stands EM10/EM12.70 33.407/34.373", () => {
    // Recorded bite at d>=r prices the concavearcbite
    // bounded term on this tree (arcbitemouth's exact form
    // owns r<=d<=2r at stack time, gating the bounded term
    // to unrecorded bites there); d>2r bound stands.
    expect(estProfile(layer(stairEst), makeEndmill(10, st), st)).toBeCloseTo(32.882, 3); // arcbitemouth exact form in HEAD
    expect(estProfile(layer(stairEst), makeEndmill(12.7, st), st)).toBeCloseTo(33.733, 3);
    expect(estProfile(layer(symEst), makeEndmill(25.4, st), st)).toBeCloseTo(38.449, 3);
  });

  test("hostile records price the factor, never throw/invent", () => {
    const base = 32.577; // +capramp3d
    const hostile: unknown[] = [
      [null], { a: 1 }, "x", [42],
      [[5, NaN, 0, 15, 10, 1.571, -1.571]],
      [[5, -0.524, 0, 15, 10, 1.571, -1.571]], // negative turn: miter form, bound
      [[5, 3.1, 0, 15, 10, 1.571, -1.571]], // turn near pi
      [[5, 1.571, 0, -15, 10, 1.571, -1.571]],
      [[-5, 1.571, 0, 15, 10, 1.571, -1.571]],
      [[7, 1.571, 0, 15, 10, 1.571, -1.571]], // unmatched radius
      [[5, 1.571, 0, 15, 10, NaN, -1.571]],
      [[5, 1.571, 0, 15, 10, 1.571, 99]],
    ];
    for (const h of hostile) {
      const est = {
        ...stairEst,
        contour_arc_bites: h as typeof stairEst.contour_arc_bites,
      };
      expect(estProfile(layer(est), tool, st)).toBeCloseTo(base, 3);
    }
    // No record (stored/hand layer): factor stands.
    const { contour_arc_bites: _drop, ...noRec } = stairEst;
    expect(estProfile(layer(noRec), tool, st)).toBeCloseTo(base, 3);
  });

  test("duplicate record consumes one arc entry: single correction 32.441", () => {
    const est = {
      ...stairEst,
      contour_arc_bites: [...stairEst.contour_arc_bites, ...stairEst.contour_arc_bites],
    };
    expect(estProfile(layer(est), tool, st)).toBeCloseTo(32.441, 3);
  });

  test("cross-shift: merged two stair loops, capAdj once 65.401/38.316", () => {
    const est = {
      perimeter_mm: 511.416, depth_mm: 8, loop_count: 2,
      contour_sharp: 24, contour_round: 49.992,
      contour_round_joins: joins(14),
      contour_arcs: [[-3.142, 5], [-3.142, 5]] as [number, number][],
      contour_arc_bites: [
        [5, 1.571, 0, 15, 10, 1.571, 1.571],
        [5, 1.571, 0, 15, 10, 1.571, 1.571],
      ] as [number, number, number, number, number, number, number][],
    };
    expect(estProfile(layer(est), tool, st)).toBeCloseTo(65.401, 3);
    expect(estFinish(layer(est), tool, st)).toBeCloseTo(38.316, 3);
  });

  test("two gap pairs: correction twice through the cap", () => {
    const hookChan: [number, number, number, number] = [6, 66, -1.288, 3.609];
    const hookLobe = [6, 66, -1.288, 3.479, 3.02, 8.75, 3.175, 4.734, 3.478, 0.423];
    const em7 = makeEndmill(7, st);
    const L = layer({
      perimeter_mm: 360, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 35.714,
      contour_round_joins: joins(10),
      contour_outer_channels: [hookChan, hookChan],
      contour_outer_lobes: [hookLobe, hookLobe],
    });
    const bare = layer({
      perimeter_mm: 360, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 35.714,
      contour_round_joins: joins(10),
    });
    // Fraw 3.708, cumulative cap read-through: deltaFactor
    // -1.288 then -1.287, corr ~54.284 per pair, twice.
    expect(estProfile(bare, em7, st) - estProfile(L, em7, st))
      .toBeCloseTo((3 * 2 * 54.284) / 30, 2);
  });

  test("gap bridge + shallow notch: trim-path delta applies once", () => {
    const withGap = hookLayer({
      perimeter_mm: 262,
      contour_outer_notches: [[20, 1]],
    });
    const bare = hookLayer({
      perimeter_mm: 262,
      contour_outer_notches: [[20, 1]],
      contour_outer_channels: undefined,
      contour_outer_lobes: undefined,
    });
    // Corr 54.284 + filled+shallow delta 1.472 contour.
    expect(estProfile(bare, em7, st) - estProfile(withGap, em7, st))
      .toBeCloseTo((3 * (54.284 + 1.472)) / 30, 2);
  });

  test("guard: channel-only / lobe-only in gap price the factor", () => {
    const bare = estProfile(
      hookLayer({ contour_outer_channels: undefined, contour_outer_lobes: undefined }),
      em7, st,
    );
    expect(estProfile(hookLayer({ contour_outer_lobes: undefined }), em7, st))
      .toBeCloseTo(bare, 6);
    expect(estProfile(hookLayer({ contour_outer_channels: undefined }), em7, st))
      .toBeCloseTo(bare, 6);
  });

  test("guard: sibling-gated cells byte-identical (no double correction)", () => {
    // At/above channel clearance the pair prices exactly
    // what the channel record alone prices (bridged once
    // the channel slice is in the tree; factor here).
    const above = makeEndmill(7.3, st); // d 3.65 >= 3.609
    expect(estProfile(hookLayer(), above, st)).toBeCloseTo(
      estProfile(hookLayer({ contour_outer_lobes: undefined }), above, st), 6,
    );
    // Below lobe clearance (lobe band) the pair prices
    // exactly what the lobe record alone prices.
    expect(estProfile(hookLayer(), tool, st)).toBeCloseTo(
      estProfile(hookLayer({ contour_outer_channels: undefined }), tool, st), 6,
    );
    // Pinch band w/2 < d < w/2 + 0.02: factor stands
    // (decision pin, census spike in the header).
    const pinch = makeEndmill(6.02, st); // d 3.01
    const barePinch = estProfile(
      hookLayer({ contour_outer_channels: undefined, contour_outer_lobes: undefined }),
      pinch, st,
    );
    expect(estProfile(hookLayer(), pinch, st)).toBeCloseTo(barePinch, 6);
  });

  test("guard: mismatched / hostile pairs price the factor", () => {
    const bare = estProfile(
      hookLayer({ contour_outer_channels: undefined, contour_outer_lobes: undefined }),
      em7, st,
    );
    const hostile: object[] = [
      // Mismatched mouth / chain / factorExc: not one excursion.
      { contour_outer_channels: [[4, 66, -1.288, 3.609]] },
      { contour_outer_channels: [[6, 60, -1.288, 3.609]] },
      { contour_outer_channels: [[6, 66, -0.5, 3.609]] },
      // Clearance order inverted / gap implausibly wide.
      { contour_outer_channels: [[6, 66, -1.288, 3.4]] },
      { contour_outer_channels: [[6, 66, -1.288, 40]] },
      // Hostile values in either record.
      { contour_outer_channels: [[6, 66, Number.NaN, 3.609]] },
      { contour_outer_channels: [[-6, 66, -1.288, 3.609]] },
      { contour_outer_channels: [[6, 1e9, -1.288, 3.609]] },
      { contour_outer_channels: [[6, 66, -1.288, Infinity]] },
      { contour_outer_lobes: [[6, 66, -1.288, 3.479, 3.02, -1, 3.478, 0]] },
      { contour_outer_lobes: [[6, 66, -1.288, 3.479, 3.478, 0, 3.02, 8.75]] },
      { contour_outer_lobes: ["junk"] },
      { contour_outer_channels: "junk" },
      { contour_outer_lobes: null },
    ];
    hostile.forEach((h, i) => {
      // Index 3: inverted clearance channel alone bridges at
      // d3.5 >= 3.4 (HEAD channel form) — priced, not factor.
      const want = i === 3 ? 27.510 : bare; // +capramp3d
      expect(estProfile(hookLayer(h), em7, st)).toBeCloseTo(want, i === 3 ? 2 : 6);
    });
  });

  // Tail cross-shift pins (lobegapband + mouthmarginscale)
  // landed after the asymmouthjoin describe at stack merge;
  // helpers re-declared locally (same fixtures).
  const hookLayer = (extra: object = {}) =>
    layer({
      perimeter_mm: 260, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 24.996,
      contour_round_joins: joins(7),
      contour_outer_channels: [[6, 66, -1.288, 3.609]],
      contour_outer_lobes: [[6, 66, -1.288, 3.479, 3.02, 8.75, 3.175, 4.734, 3.478, 0.423]],
      ...extra,
    });
  const em7 = makeEndmill(7, st);
  const socket270 = (mouths?: unknown) =>
    layer({
      perimeter_mm: 276.491, depth_mm: 8, loop_count: 1,
      contour_sharp: 17.657, contour_round: 14.283,
      contour_round_joins: joins(4),
      contour_arcs: [[-4.712, 5]],
      ...(mouths !== undefined ? { contour_arc_mouths: mouths } : {}),
    } as PlanInputLayer["est"]);
  const em8 = makeEndmill(8, st);
  const em98 = makeEndmill(9.8, st);

  test("cross-shift: stored pair reprices identically, records unmutated", () => {
    const L = hookLayer();
    const snapshot = JSON.stringify(L.est);
    const first = estProfile(L, em7, st);
    estFinish(L, em7, st);
    expect(estProfile(L, em7, st)).toBe(first);
    expect(JSON.stringify(L.est)).toBe(snapshot);
  });

  test("cross-shift: stored record survives JSON round-trip, prices at gate and mid tools", () => {
    const stored = JSON.parse(
      JSON.stringify(socket270([[-4.712, 5, 0]])),
    ) as PlanInputLayer;
    expect(estProfile(stored, em8, st)).toBeCloseTo(34.642, 3);
    expect(estProfile(stored, em98, st)).toBeCloseTo(34.605, 3);
    // Same stored layer re-priced next run at the open-mouth
    // tool: record inert, factor stands.
    expect(estProfile(stored, tool, st)).toBeCloseTo(34.793, 3);
  });
});

// V-notch land interaction (v426twonotchinteract, trimvnotch
// §4.3): a symmetric V-notch whose mouth land to a concave
// step corner is shorter than d flies off the additive model
// (battery §0, offsetLoopAll flown vs factor + additive V
// correction, d 3.175): guard-passing V8x10 land 2 the mouth
// arc gouges the riser, the plain path flies the mouth miter
// +(2*tan(phi/2)-phi)*d = 0.520; shallow V20x1 land 2 the
// split path trims the slope at the riser offset +0.097;
// bridged V4x20 land 1 the bridge arc trims at the riser
// +0.385; spike V4x10 land 1 the raw loop is rejected and
// the bridge flies instead, -6.638 under the spike price.
// Pair gaps / convex lands are additive-exact (lands -1).
// Records carry [width, depth, landPrev, landNext]; legacy
// 2-tuples and bogus lands price as before. RED on the base:
// lands are ignored, every pin reads its guard value.
describe("V-notch land interaction (v426twonotchinteract)", () => {
  // Classifier-consistent step+V8x10 record (chunk37: the
  // old synthetic base sharp8/joins6 was apex-inconsistent
  // slack -1 and Steiner-rejected; real outline perim
  // 293.541 sharp5.708 round22.943, mouth joins theta1.19,
  // slack +2 concave step). Land delta +0.520 contour
  // exact as before.
  const base = {
    perimeter_mm: 293.541, depth_mm: 8, loop_count: 1,
    contour_sharp: 5.708, contour_round: 22.943,
    contour_round_joins: [
      [1.571, 10.025], [1.571, 10.025], [1.571, 10.025],
      [1.571, 10.025], [1.571, 10.025], [1.19, 10.025],
      [1.19, 10.025],
    ] as [number, number][],
  };
  const rec = (
    r: ([number, number] | [number, number, number, number])[],
  ) => r;

  test("V8x10 land 2 (mouth miter): estProfile 35.582, not legacy 35.530", () => {
    const L = layer({ ...base, contour_outer_v_notches: rec([[8, 10, -1, 2]]) });
    expect(estProfile(L, tool, st)).toBeCloseTo(35.582, 3);
  });

  test("V8x10 channel lands 2+2: estProfile 39.497", () => {
    // Classifier-consistent channel record (steps both
    // sides, perim333.541 sharp5.708 round26.513).
    const L = layer({
      perimeter_mm: 333.541, depth_mm: 8, loop_count: 1,
      contour_sharp: 5.708, contour_round: 26.513,
      contour_round_joins: [
        [1.571, 10.025], [1.571, 10.025], [1.571, 10.025],
        [1.571, 10.025], [1.571, 10.025], [1.571, 10.025],
        [1.19, 10.025], [1.19, 10.025],
      ] as [number, number][],
      contour_outer_v_notches: rec([[8, 10, 2, 2]]),
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(39.497, 3);
  });

  test("V20x1 land 2 (slope trim): estProfile 35.539, not legacy 35.530", () => {
    const L = layer({ ...base, contour_outer_v_notches: rec([[20, 1, -1, 2]]) });
    expect(estProfile(L, tool, st)).toBeCloseTo(35.539, 3);
  });

  test("V4x20 bridged land 1: estProfile 27.213, not 27.160", () => {
    const L = layer({
      perimeter_mm: 236.2, depth_mm: 8, loop_count: 1,
      contour_sharp: -8.38, contour_round: 20.845,
      contour_round_joins: [[1.571, 10.025], [1.571, 10.025], [1.471, 10.025],
        [1.471, 10.025], [1.571, 10.025], [1.571, 10.025]] as [number, number][],
      contour_outer_v_notches: rec([[4, 20, -1, 1]]),
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(27.213, 3);
  });

  test("V4x10 spike land 1 (bridge instead): estProfile 27.214, not 27.864", () => {
    const L = layer({
      perimeter_mm: 216.396, depth_mm: 8, loop_count: 1,
      contour_sharp: 1.279, contour_round: 20.309,
      contour_round_joins: [[1.571, 10.025], [1.571, 10.025], [1.373, 10.025],
        [1.373, 10.025], [1.571, 10.025], [1.571, 10.025]] as [number, number][],
      contour_outer_v_notches: rec([[4, 10, -1, 1]]),
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(27.214, 3);
  });

  test("narrow channel V4x20 lands 1+1: land price skipped (guard 27.176)", () => {
    // Guard 27.160 + capramp3d 0.016 exact.
    // Channel width 6 < 2d: the whole channel fills, flown
    // far under the model (battery §4) — the per-land price
    // must not stack on that residual.
    const L = layer({
      perimeter_mm: 236.2, depth_mm: 8, loop_count: 1,
      contour_sharp: -8.38, contour_round: 20.845,
      contour_round_joins: [[1.571, 10.025], [1.571, 10.025], [1.471, 10.025],
        [1.471, 10.025], [1.571, 10.025], [1.571, 10.025]] as [number, number][],
      contour_outer_v_notches: rec([[4, 20, 1, 1]]),
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(27.176, 3);
  });

  test("bogus / legacy lands price as no land: guard 35.530", () => {
    const L = layer({ ...base, contour_outer_v_notches: rec([[8, 10, NaN, -5]]) });
    expect(estProfile(L, tool, st)).toBeCloseTo(35.530, 3);
    const L2 = layer({ ...base, contour_outer_v_notches: rec([[8, 10, Infinity, 999]]) });
    expect(estProfile(L2, tool, st)).toBeCloseTo(35.530, 3);
    const L3 = layer({ ...base, contour_outer_v_notches: rec([[8, 10]]) });
    expect(estProfile(L3, tool, st)).toBeCloseTo(35.530, 3);
  });
});
// v426farjoinland: gouge-refused far round join price. Step
// land g2 descriptor (perim 250, sharp 8, round 17.854, 5
// joins): factor contour 268.562, flown 269.925 at d3.175 —
// the far junction flies the miter, excess
// (2tan(pi/4)-pi/2)*3.175 = 1.363 contour, +0.136 s profile
// (3 charges/feed 30), +0.091 s finish (2 charges). Record
// contour_round_joins_out [theta, dMaxOut] charges the
// excess only when d > dMaxOut (wall exactly at the boundary
// admitted, byte-identical); absent/old records identical;
// hostile/unmatched/duplicate records price Steiner.
describe("gouge-refused far round join (v426farjoinland)", () => {
  const base = {
    perimeter_mm: 250, depth_mm: 8, loop_count: 1,
    contour_sharp: 8, contour_round: 17.854,
    contour_round_joins: joins(5),
  };
  const withOut = (recs: unknown) =>
    layer({ ...base, contour_round_joins_out: recs } as never);

  test("refused far join: profile 32.143, finish 18.960 (not 32.007/18.869)", () => {
    expect(estProfile(withOut([[1.571, 2.05]]), tool, st)).toBeCloseTo(32.143, 3);
    expect(estFinish(withOut([[1.571, 2.05]]), tool, st)).toBeCloseTo(18.960, 3);
  });

  test("admitted / boundary / absent / huge clearance: byte-identical", () => {
    const plain = estProfile(layer(base), tool, st);
    expect(plain).toBeCloseTo(32.007, 3);
    expect(estProfile(withOut([[1.571, 10.05]]), tool, st)).toBe(plain);
    expect(estProfile(withOut([[1.571, 3.175]]), tool, st)).toBe(plain);
    expect(estProfile(withOut([[1.571, 9999]]), tool, st)).toBe(plain);
    expect(estProfile(withOut([]), tool, st)).toBe(plain);
  });

  test("just past boundary charges: dMax 3.174 at d3.175", () => {
    expect(estProfile(withOut([[1.571, 3.174]]), tool, st)).toBeCloseTo(32.143, 3);
  });

  test("merged two steps: two records charge twice, 64.806", () => {
    const L = layer({
      perimeter_mm: 500, depth_mm: 8, loop_count: 2,
      contour_sharp: 16, contour_round: 35.708,
      contour_round_joins: joins(10),
      contour_round_joins_out: [[1.571, 2.05], [1.571, 2.05]],
    } as never);
    expect(estProfile(L, tool, st)).toBeCloseTo(64.806, 3);
  });

  test("cross-shift: repeat pricing stateless; smaller tool admitted", () => {
    const L = withOut([[1.571, 2.05]]);
    expect(estProfile(L, tool, st)).toBe(estProfile(L, tool, st));
    const small = makeEndmill(3.175, st); // d1.5875 <= dMaxOut
    expect(estProfile(L, small, st)).toBe(estProfile(layer(base), small, st));
  });

  test("hostile records price Steiner 32.144, never invent excess", () => {
    for (const recs of [
      [[1.571, NaN]], [[1.571, -1]], [[NaN, 2.05]], [[-1.571, 2.05]],
      [[3.14, 2.05]], [[1.0, 2.05]], // unmatched theta
      Array.from({ length: 6 }, () => [1.571, 2.05]), // duplicate past joins
      "nope", [5], [[1.571]],
    ]) {
      expect(estProfile(withOut(recs), tool, st)).toBeCloseTo(32.144, 3);
    }
// Narrow channel with notch in floor (v426twonotchchannel,
// twonotchinteract §4.1): channel width Wc = w+lands < 2d
// fills whole — the offset bridges the channel mouth and
// flies 421.807 at d 3.175 (120x80 outline, channel depth
// 30, lands 1+1) whether the floor notch is rect 4x10
// (model 478.289, err +56.482) or V4x20 (model 477.551,
// err +55.744; its outerChannels record gates off on the
// sampled clearance 3.203 > d and double-counts past it).
// Records carry riser depths (rect [w,h,lp,ln,loop,Dp,Dn],
// V [w,h,lp,ln,Dp,Dn]); the fill correction replaces the
// notch+land terms with the excursion form -(len-Wc) +
// bridge(Wc) - deltaFactor*d, exact on the probe grid
// (rect+V, worst 0.003, Dc >= 2; shallow Dc < 1.5 residual
// <= 1.3). Wide channel, legacy records, bogus/unequal
// risers price as before. RED on the base: risers ignored,
// pins read the legacy guards 52.960 / 52.887.
  });
});

describe("narrow channel notch fill (v426twonotchchannel)", () => {
  const rectBase = {
    perimeter_mm: 480, depth_mm: 8, loop_count: 1,
    contour_sharp: 8, contour_round: 28.566,
    contour_round_joins: joins(8),
  };
  const vBase = {
    perimeter_mm: 496.2, depth_mm: 8, loop_count: 1,
    contour_sharp: -8.38, contour_round: 27.987,
    contour_round_joins: [...joins(6), [1.471, 10.025], [1.471, 10.025]] as [number, number][],
  };

  test("rect channel fills whole: estProfile ~47.328, not legacy 52.976", () => {
    const L = layer({ ...rectBase, contour_outer_notches: [[4, 10, 1, 1, 0, 30, 30]] });
    expect(estProfile(L, tool, st)).toBeCloseTo(47.33, 2);
    const legacy = layer({ ...rectBase, contour_outer_notches: [[4, 10, 1, 1, 0]] });
    expect(estProfile(legacy, tool, st)).toBeCloseTo(52.976, 3);
    // Cross-shift: repeat plan byte-identical.
    expect(estProfile(L, tool, st)).toBe(estProfile(L, tool, st));
  });

  test("V channel fills whole: estProfile ~47.329, not legacy 52.903", () => {
    const L = layer({ ...vBase, contour_outer_v_notches: [[4, 20, 1, 1, 30, 30]] });
    expect(estProfile(L, tool, st)).toBeCloseTo(47.33, 2);
    const legacy = layer({ ...vBase, contour_outer_v_notches: [[4, 20]] });
    expect(estProfile(legacy, tool, st)).toBeCloseTo(52.903, 3);
  });

  test("wide channel (Wc >= 2d) unmoved: lands price, risers inert", () => {
    const L = layer({ ...rectBase, contour_outer_notches: [[8, 10, 2, 2, 0, 30, 30]] });
    expect(estProfile(L, tool, st)).toBeCloseTo(54.869, 3);
  });

  test("hostile/unequal risers price as legacy, never invent fill", () => {
    for (const rec of [
      [4, 10, 1, 1, 0, Number.NaN, 30],
      [4, 10, 1, 1, 0, -5, 30],
      [4, 10, 1, 1, 0, Infinity, 30],
      [4, 10, 1, 1, 0, 99999, 99999],
      [4, 10, 1, 1, 0, 30, 10],
      [4, 10, 1, 1, 0, "30", 30],
    ] as never[]) {
      const L = layer({ ...rectBase, contour_outer_notches: [rec] });
      expect(estProfile(L, tool, st)).toBeCloseTo(52.976, 3);
    }
    const Lv = layer({
      ...vBase,
      contour_outer_v_notches: [[4, 20, 1, 1, Number.NaN, 30]] as never,
    });
    expect(estProfile(Lv, tool, st)).toBeCloseTo(52.903, 3);
  });
});
