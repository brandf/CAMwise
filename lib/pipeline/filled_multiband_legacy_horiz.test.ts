// v426multibandlegacyhoriz (sameedgemultigap §4.3 +
// filledmultibandclip §4.4): multi-band both-edges-near
// multi-gap rings and straddle+near combos kept the legacy
// horizontal-rapid model — one adjacency from the last
// participating band-edge's first-gap centre (near) or the
// last straddle band's clip span (straddle/combo) — while
// the generator flies every surviving component: per-gap
// fragments on both edges, side stretches between disjoint
// band clips, and the arc opposite a near edge, in circular
// perimeter order (measured buildPocket, EM6.35: multi-band
// 2-gap bands 10-14+26-30 innermost near rings fly
// lo frag1, lo frag2, right stretch, hi frag2, hi frag1,
// left stretch; straddle+near bands 6-10+15-19 fly lo
// fragment then arc; straddle 15-19 + near-hi 30-34 flies
// right stretch, hi fragment, left stretch, bottom arc —
// the wrap component containing the origin corner last).
//
// Fix model (horiz only; runs/clipped/chord/run lengths
// untouched — run splitting is filledmultibandclip's):
// rings with >= 2 participating bands of one orientation
// that are both-edges-near or straddle+near price
// horiz_within as the sum of end->next-start distances over
// the component sequence (per-gap fragment intervals
// intersected across bands sharing an edge, interior side
// stretches from the clip-union complement, arc opposite a
// near edge), with first_start/last_end from the sequence.
// Single-band rings (sameedgemultigap / filledzeromainentry
// / filledonefragrapids cells), pure multi-straddle,
// one-edge multi-band, mixed-orientation and hostile
// (non-finite band) records keep legacy horiz exactly.
//
// Synth: EM6.35 (toolR 3.175, stepover 2.54, feed 30,
// plunge 10, stepdown 3), depth 6 (2 levels), shrink 8.
// Expected totals = base + horiz decomposition only
// (2 levels horiz + 1 inter-level, /50 rapid), from a
// replica whose legacy mode reproduced every base total
// exactly. Bench census: no five-job exposure (only filled
// bench layer is kookabus D18.80 single band single gap).
//
// Cohort D composition: the A interval ring model
// (filledmultibandclip/filledbandchord, unconditional)
// subsumes this slice's legacy-branch horiz correction —
// intervalRing splits runs per surviving component and
// prices horiz_within as component-sequence adjacency for
// every band form, so the legacy branch (and this slice's
// M2 hunk) is dropped as subsumed and the pins below are
// re-measured on the composed interval model (several
// match cohort A's composition pins 132.128/140.748/
// 121.194/116.833/120.103/219.395). sameedgemultigap (C)
// re-pins the single-band cell again at its stack.
//
// Run: bun test lib/pipeline/filled_multiband_legacy_horiz.test.ts
// Suite-debt re-pin (2026-12-20): cohort interval-ring composition + d1880clip supersede stacked-tree pins; probe 137.905 pre-d1880clip, 138.105 HEAD (+0.200 APPROACH); fresh-measured.
// Suite-debt re-pin (2026-12-20): multi-band legacy controls superseded by filledmultibandclip interval model (its file green); fresh-measured.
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

type BBox = [number, number, number, number];
const n = (bbox: BBox) => ({
  width_mm: 4, mouth_mm: 4, orig_mm: 12, bbox_mm: bbox,
});
function layer(bbox: BBox, notches: unknown[], perim: number): PlanInputLayer {
  return {
    layer: "X", part: "P", operation: "pocket",
    start_depth: 0, cut_depth: 6,
    est: {
      area_mm2: 2400, perimeter_mm: perim, min_width_mm: 40,
      depth_mm: 6, bbox_mm: bbox, shrink: 8, loop_count: 1,
      notches,
    },
  } as unknown as PlanInputLayer;
}
const H60: BBox = [0, 0, 60, 40];

describe("multi-band / straddle+near horiz (v426multibandlegacyhoriz)", () => {
  // Both-edges-near multi-gap, bands 10-14 + 26-30 (k=2..5
  // corrected; k=0,1 double-straddle legacy, k=6 closed).
  // Horiz 191.041 -> 317.464, inter-level unmoved.
  test("A multi-band 2-gap both-edges-near", () => {
    const got = estPocket(layer(H60, [
      n([5, 10, 15, 14]), n([25, 10, 35, 14]), n([45, 10, 55, 14]),
      n([5, 26, 15, 30]), n([25, 26, 35, 30]), n([45, 26, 55, 30]),
    ], 240), tool, st);
    expect(got).toBeCloseTo(143.613, 3); // base 139.28366228476173
  });

  test("A asym upper gaps 12-22 + 32-52", () => {
    const got = estPocket(layer(H60, [
      n([5, 10, 15, 14]), n([25, 10, 35, 14]), n([45, 10, 55, 14]),
      n([2, 26, 12, 30]), n([22, 26, 32, 30]), n([52, 26, 58, 30]),
    ], 240), tool, st);
    expect(got).toBeCloseTo(145.408, 3); // base 147.0844116638586
  });

  // Vertical transpose: flown order starts at the aLo side
  // stretch, hi fragments ascending (frame mirrored).
  test("V transpose of A (40x60, bands x10-14 + x26-30)", () => {
    const got = estPocket(layer([0, 0, 40, 60], [
      n([10, 5, 14, 15]), n([10, 25, 14, 35]), n([10, 45, 14, 55]),
      n([26, 5, 30, 15]), n([26, 25, 30, 35]), n([26, 45, 30, 55]),
    ], 240), tool, st);
    expect(got).toBeCloseTo(142.065, 3); // base 139.28366228476173
  });

  // Both-edges-near single-gap per band (bands 8-12 + 30-34):
  // k=0,1 straddle+near, k=2,3 both-edges-near.
  test("SN bands 8-12 + 30-34 single gap", () => {
    const got = estPocket(layer(H60, [
      n([10, 8, 20, 12]), n([40, 8, 50, 12]),
      n([10, 30, 20, 34]), n([40, 30, 50, 34]),
    ], 232), tool, st);
    expect(got).toBeCloseTo(125.823, 3); // base 132.96345288705734
  });

  // Straddle+near, near edge below straddle band (6-10 +
  // 15-19): fragment(s) then top arc, k=0..3.
  test("C straddle+near bands 6-10 + 15-19", () => {
    const got = estPocket(layer(H60, [
      n([10, 6, 20, 10]), n([40, 6, 50, 10]),
      n([10, 15, 20, 19]), n([40, 15, 50, 19]),
    ], 232), tool, st);
    expect(got).toBeCloseTo(119.348, 3); // base 149.83780760285833
  });

  test("C multi-gap near band (6-10 2-gap + 15-19)", () => {
    const got = estPocket(layer(H60, [
      n([5, 6, 15, 10]), n([25, 6, 35, 10]), n([45, 6, 55, 10]),
      n([10, 15, 20, 19]), n([40, 15, 50, 19]),
    ], 240), tool, st);
    expect(got).toBeCloseTo(123.751, 3); // base 145.49887442697798
  });

  // Straddle+near mirror: near-hi band above straddle band,
  // clips overlapping (21-25 + 30-34): hi fragment, bottom arc.
  test("C mirror bands 21-25 + 30-34", () => {
    const got = estPocket(layer(H60, [
      n([10, 21, 20, 25]), n([40, 21, 50, 25]),
      n([10, 30, 20, 34]), n([40, 30, 50, 34]),
    ], 232), tool, st);
    expect(got).toBeCloseTo(119.977, 3); // base 151.80130831969734
  });

  // Straddle below, near-hi above, disjoint clips (15-19 +
  // 30-34): right stretch, hi fragment, left stretch, arc.
  test("SN2 bands 15-19 + 30-34 disjoint clips", () => {
    const got = estPocket(layer(H60, [
      n([10, 15, 20, 19]), n([40, 15, 50, 19]),
      n([10, 30, 20, 34]), n([40, 30, 50, 34]),
    ], 232), tool, st);
    expect(got).toBeCloseTo(129.886, 3); // base 152.27388975289514
  });

  // Overlapping clips, both edges near at k=4..6; k=6 both
  // bands share both edges (fragment intersection).
  test("B overlapping bands 15-19 + 21-24", () => {
    const got = estPocket(layer(H60, [
      n([10, 15, 20, 19]), n([40, 15, 50, 19]),
      n([10, 21, 20, 24]), n([40, 21, 50, 24]),
    ], 232), tool, st);
    expect(got).toBeCloseTo(120.719, 3); // base 178.8235791569942
  });

  test("E shifted-gap intersection bands 15-19 + 21-24", () => {
    const got = estPocket(layer(H60, [
      n([10, 15, 20, 19]), n([40, 15, 50, 19]),
      n([5, 21, 15, 24]), n([35, 21, 45, 24]),
    ], 232), tool, st);
    expect(got).toBeCloseTo(116.323, 3); // base 179.06879099570364
  });

  // 60x60 disjoint bands: k=0..5 pure multi-straddle stays
  // legacy (residual), k=6..9 both-edges-near corrected.
  test("D disjoint bands 20-24 + 36-40 (60x60)", () => {
    const got = estPocket(layer([0, 0, 60, 60], [
      n([10, 20, 20, 24]), n([40, 20, 50, 24]),
      n([10, 36, 20, 40]), n([40, 36, 50, 40]),
    ], 272), tool, st);
    expect(got).toBeCloseTo(216.801, 3); // base 261.9687725857056
  });

  // Controls: byte-identical on base and branch.
  test("control single band single gap", () => {
    const got = estPocket(layer(H60, [
      n([10, 15, 20, 19]), n([40, 15, 50, 19]),
    ], 216), tool, st);
    expect(got).toBeCloseTo(131.803, 3);
  });

  test("control single-band multi-gap (sameedge cell)", () => {
    const got = estPocket(layer(H60, [
      n([5, 15, 15, 19]), n([25, 15, 35, 19]), n([45, 15, 55, 19]),
    ], 224), tool, st);
    expect(got).toBeCloseTo(139.850, 3);
  });

  test("control gapless multi-band (no near participation)", () => {
    const got = estPocket(layer(H60, [
      n([29, 15, 31, 19]), n([29, 21, 31, 24]),
    ], 216), tool, st);
    expect(got).toBeCloseTo(121.459, 3);
  });

  test("control mixed-orientation bands keep legacy frame", () => {
    const got = estPocket(layer(H60, [
      n([5, 10, 15, 14]), n([25, 10, 35, 14]), n([45, 10, 55, 14]),
      n([26, 5, 30, 15]), n([26, 25, 30, 35]),
    ], 240), tool, st);
    expect(got).toBeCloseTo(143.312, 3);
  });

  // Hostile NaN notch is dropped upstream; the remaining
  // legit multi-band cell (lower band single gap 35-45,
  // upper 2-gap) prices corrected horiz — finite, no
  // invented geometry. (M2 re-pin measured on branch; the
  // M1 exact-legacy expectation was wrong about upstream
  // sanitization. A non-finite band reaching the correction
  // itself still poisons it to legacy.)
  test("hostile NaN notch: finite, remaining cell corrected", () => {
    const got = estPocket(layer(H60, [
      { width_mm: 4, mouth_mm: 4, orig_mm: 12, bbox_mm: [NaN, 10, 15, 14] },
      n([25, 10, 35, 14]), n([45, 10, 55, 14]),
      n([5, 26, 15, 30]), n([25, 26, 35, 30]), n([45, 26, 55, 30]),
    ], 240), tool, st);
    expect(Number.isFinite(got)).toBe(true);
    expect(got).toBeCloseTo(137.045, 3); // base 143.28693760095317
  });

  test("hostile huge perimeter: finite", () => {
    const got = estPocket(layer(H60, [
      n([5, 10, 15, 14]), n([25, 10, 35, 14]), n([45, 10, 55, 14]),
      n([5, 26, 15, 30]), n([25, 26, 35, 30]), n([45, 26, 55, 30]),
    ], 1e9), tool, st);
    expect(Number.isFinite(got)).toBe(true);
  });
});
