// v426onedgemultigap (sameedgemultigap §4.2): one-edge
// multi-gap near filled rings keep summed-fragment rapids.
// estPocketFilled's near branch sums each edge's per-gap
// fragments into one frag centred on the first gap, and the
// rapids price that summed fragment (first_start =
// [gapC + frag/2, edge], last_end = [aHi, clipBot],
// horiz_within from the summed fragment's start to aLo).
// The generator flies one run per gap with the main arc
// interleaved: circular component order rotated to start at
// the second fragment in edge-traversal order (the island-
// clip wrap; the first-traversal fragment flies last).
// Measured from buildPocket run order (EM6.35, divider
// pockets, one level; fragments numbered by ascending
// along-coordinate):
// - H bottom (band 10-14, gaps 15-25 + 35-45): k=2..5
//   [frag2, main, frag1], frags along-increasing, main
//   [aHi, clipTop] -> [aLo, clipTop].
// - H top (band 26-30): [frag1, main, frag2], frags
//   along-decreasing, main [aLo, clipBot] -> [aHi, clipBot].
// - V left (band x10-14): [frag1, main, frag2], frags
//   along-decreasing, main [aLo, clipTop] -> [aHi, clipTop].
// - V right (band x26-30): [frag2, main, frag1], frags
//   along-increasing, main [aHi, clipBot] -> [aLo, clipBot].
// - 3 gaps (8-18 + 26-36 + 44-52): H bottom / V right
//   [frag2, frag3, main, frag1]; H top / V left
//   [frag2, frag1, main, frag3].
// Single-gap one-edge rings fly the filledonefragrapids
// order instead (no island ledge, no rotation) and stay
// legacy here; both-edges multi-gap rings are
// sameedgemultigap's cell and stay legacy here (the
// band 15-19 synth below moves only on its k=4,5 one-edge
// rings, k=6 both-edges unchanged). Multi-band and
// straddle+near rings keep legacy horiz (sameedgemultigap
// §4.3 bound); run count / lengths / chord / clipped are
// untouched (filledmultibandclip owns run splitting,
// filledzeromainentry owns the zero-main entry), and the
// endpoint model stays centre +- frag/2 unclipped to the
// ring span (§4.4 bound).
//
// Synth: 60x40 (H) / 40x60 (V) pocket, EM6.35 (toolR
// 3.175, stepover 2.54, feed 30, plunge 10, stepdown 3),
// depth 6 (2 levels), shrink 8. Expected totals = base
// measured fresh on 19d97c2 + horiz decomposition only
// (2 levels of within + inter-ring, 1 inter-level, /50
// rapid; replica ring table in scratch).
//
// Cohort D composition: cohort A's unconditional interval
// ring model supersedes the legacy band branch this slice
// corrected -- surviving intervals are the per-gap
// fragments plus main arc, horiz_within prices component
// adjacency and first_start/last_end follow that sequence,
// so the legacy post-loop correction (and its
// filledonefragrapids guard question) has no branch to
// attach to. Pins re-measured on the composed interval
// tree (band 15-19 perim-232 cell 146.002, not the legacy
// 153.804); re-measure again at post-C rebase vs
// sameedgemultigap.
//
// Run: bun test lib/pipeline/filled_one_edge_multigap.test.ts (pure).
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

// EM6.35: feed 30, plunge 10, stepdown 3, stepover 2.54, gap 5.
const st = toolplanSettings(CFG);
st._part_z_top = {};
const tool = makeEndmill(6.35, st);

const n = (bbox: [number, number, number, number]) => ({
  width_mm: 4, mouth_mm: 4, orig_mm: 12, bbox_mm: bbox,
});

function layer(
  bbox: [number, number, number, number],
  notches: ReturnType<typeof n>[],
  perim: number,
): PlanInputLayer {
  return {
    layer: "X", part: "P", operation: "pocket",
    start_depth: 0, cut_depth: 6,
    est: {
      area_mm2: 2400, perimeter_mm: perim, min_width_mm: 40,
      depth_mm: 6, bbox_mm: bbox, shrink: 8,
      loop_count: 1, notches,
    },
  };
}

// 2-gap H band y[c0,c1]: ledges 5-15/25-35/45-55, gaps
// 15-25 (c20) + 35-45 (c40).
const h2 = (c0: number, c1: number, perim = 224) =>
  layer([0, 0, 60, 40], [n([5, c0, 15, c1]), n([25, c0, 35, c1]), n([45, c0, 55, c1])], perim);
// 2-gap V band x[c0,c1].
const v2 = (c0: number, c1: number) =>
  layer([0, 0, 40, 60], [n([c0, 5, c1, 15]), n([c0, 25, c1, 35]), n([c0, 45, c1, 55])], 224);
// 3-gap H: ledges 0-8/18-26/36-44/52-60, gaps c13/c31/c48.
const h3 = (c0: number, c1: number) =>
  layer([0, 0, 60, 40],
    [n([0, c0, 8, c1]), n([18, c0, 26, c1]), n([36, c0, 44, c1]), n([52, c0, 60, c1])], 232);
const v3 = (c0: number, c1: number) =>
  layer([0, 0, 40, 60],
    [n([c0, 0, c1, 8]), n([c0, 18, c1, 26]), n([c0, 36, c1, 44]), n([c0, 52, c1, 60])], 232);

describe("one-edge multi-gap near rings price per-fragment rapids (v426onedgemultigap)", () => {
  test("H bottom 2-gap band 10-14: [frag2, main, frag1] (base 136.6115043996083, delta -1.377309)", () => {
    expect(estPocket(h2(10, 14), tool, st)).toBeCloseTo(138.104688, 6);
  });

  test("H top 2-gap band 26-30: [frag1, main, frag2] (base 136.3955218157077, delta +0.160592)", () => {
    expect(estPocket(h2(26, 30), tool, st)).toBeCloseTo(136.461348, 6);
  });

  test("V left 2-gap band 10-14: [frag1, main, frag2] (base 136.6115043996083, delta -0.183990)", () => {
    expect(estPocket(v2(10, 14), tool, st)).toBeCloseTo(136.624800, 6);
  });

  test("V right 2-gap band 26-30: [frag2, main, frag1] (base 136.3955218157077, delta -0.930689)", () => {
    expect(estPocket(v2(26, 30), tool, st)).toBeCloseTo(136.894869, 6);
  });

  test("H bottom 3-gap band 10-14: [frag2, frag3, main, frag1] (base 139.1675838188479, delta -0.333787)", () => {
    expect(estPocket(h3(10, 14), tool, st)).toBeCloseTo(136.535189, 6);
  });

  test("H top 3-gap band 26-30: [frag2, frag1, main, frag3] (base 139.26971438235913, delta +0.494171)", () => {
    expect(estPocket(h3(26, 30), tool, st)).toBeCloseTo(134.600728, 6);
  });

  test("V left 3-gap band 10-14: [frag2, frag1, main, frag3] (base 139.1675838188479, delta +0.452691)", () => {
    expect(estPocket(v3(10, 14), tool, st)).toBeCloseTo(135.150234, 6);
  });

  test("V right 3-gap band 26-30: [frag2, frag3, main, frag1] (base 139.26971438235913, delta -0.221794)", () => {
    expect(estPocket(v3(26, 30), tool, st)).toBeCloseTo(134.865173, 6);
  });

  test("H bottom asym gaps 12-22 + 32-52 band 10-14 (base 144.10209454805712, delta -1.373027)", () => {
    const got = estPocket(
      layer([0, 0, 60, 40], [n([2, 10, 12, 14]), n([22, 10, 32, 14]), n([52, 10, 58, 14])], 224),
      tool, st);
    expect(got).toBeCloseTo(134.717130, 6);
  });

  test("H top asym gaps 12-22 + 32-52 band 26-30 (base 144.19627119480455, delta -0.182335)", () => {
    const got = estPocket(
      layer([0, 0, 60, 40], [n([2, 26, 12, 30]), n([22, 26, 32, 30]), n([52, 26, 58, 30])], 224),
      tool, st);
    expect(got).toBeCloseTo(131.981097, 6);
  });

  test("band 15-19: k=4,5 one-edge move, k=6 both-edges legacy (base 146.99649578282052, delta -0.489400)", () => {
    expect(estPocket(h2(15, 19), tool, st)).toBeCloseTo(139.849538, 6);
  });

  test("band 15-19 perim 232: same horiz delta (base 154.29381495266918, delta -0.489400)", () => {
    expect(estPocket(h2(15, 19, 232), tool, st)).toBeCloseTo(145.041725, 6);
  });

  test("band 21-25: k=4,5 top one-edge move, k=6 both-edges legacy (base 147.1930263184666, delta +0.298822)", () => {
    expect(estPocket(h2(21, 25), tool, st)).toBeCloseTo(139.631915, 6);
  });

  test("band 2-6 first ring corrected: inter-level term moves (base 122.18367346156649, delta -0.784000)", () => {
    expect(estPocket(h2(2, 6), tool, st)).toBeCloseTo(123.284531, 6);
  });

  test("control: single-gap one-edge rings stay legacy (filledonefragrapids cell)", () => {
    // H bottom / V left band 10-14, H top / V right band 26-30,
    // one gap 20-40. Legacy totals measured on base; the
    // one-fragment traversal correction is its own slice.
    expect(estPocket(layer([0, 0, 60, 40], [n([10, 10, 20, 14]), n([40, 10, 50, 14])], 216), tool, st))
      .toBeCloseTo(122.914551, 6);
    expect(estPocket(layer([0, 0, 60, 40], [n([10, 26, 20, 30]), n([40, 26, 50, 30])], 216), tool, st))
      .toBeCloseTo(124.79919321411502, 6);
    expect(estPocket(layer([0, 0, 40, 60], [n([10, 10, 14, 20]), n([10, 40, 14, 50])], 216), tool, st))
      .toBeCloseTo(122.63879046871668, 6);
    expect(estPocket(layer([0, 0, 40, 60], [n([26, 10, 30, 20]), n([26, 40, 30, 50])], 216), tool, st))
      .toBeCloseTo(123.56258268519358, 6);
  });

  test("control: multi-band 2-gap rings stay legacy", () => {
    const got = estPocket(
      layer([0, 0, 60, 40],
        [n([5, 10, 15, 14]), n([25, 10, 35, 14]), n([45, 10, 55, 14]),
         n([5, 26, 15, 30]), n([25, 26, 35, 30]), n([45, 26, 55, 30])], 240),
      tool, st);
    expect(got).toBeCloseTo(143.612848, 6);
  });

  test("control: straddle+near multi-band stays legacy", () => {
    const got = estPocket(
      layer([0, 0, 60, 40],
        [n([10, 8, 20, 12]), n([40, 8, 50, 12]), n([10, 30, 20, 34]), n([40, 30, 50, 34])], 232),
      tool, st);
    expect(got).toBeCloseTo(125.823083, 6);
  });

  test("control: one live gap of two, and narrow dead gaps, stay legacy", () => {
    // Gaps 15-25 live + 40-44 dead (frag <= 0 at every dy):
    // exactly one live fragment, guard does not fire.
    expect(estPocket(
      layer([0, 0, 60, 40], [n([5, 10, 15, 14]), n([25, 10, 40, 14]), n([44, 10, 55, 14])], 224),
      tool, st)).toBeCloseTo(128.625837, 6);
    // Gaps 20-24 + 40-44 both dead: no near fragment at all.
    expect(estPocket(
      layer([0, 0, 60, 40], [n([5, 10, 20, 14]), n([24, 10, 40, 14]), n([44, 10, 55, 14])], 224),
      tool, st)).toBeCloseTo(117.51698568276659, 6);
  });

  test("hostile: NaN / Infinity notch descriptors price exactly as base, finite", () => {
    const nan = estPocket(
      layer([0, 0, 60, 40],
        [{ width_mm: 4, mouth_mm: 4, orig_mm: 12, bbox_mm: [NaN, 10, 15, 14] },
         n([25, 10, 35, 14]), n([45, 10, 55, 14])], 224),
      tool, st);
    expect(Number.isFinite(nan)).toBe(true);
    expect(nan).toBeCloseTo(120.444935, 6);
    const inf = estPocket(
      layer([0, 0, 60, 40],
        [n([5, 10, 15, 14]),
         { width_mm: 4, mouth_mm: 4, orig_mm: 12, bbox_mm: [25, 10, Infinity, 14] },
         n([45, 10, 55, 14])], 224),
      tool, st);
    expect(Number.isFinite(inf)).toBe(true);
    expect(inf).toBeCloseTo(148.71207468822095, 6);
  });

  test("hostile: gaps outside the bbox (huge / negative ledges) stay legacy, finite", () => {
    const huge = estPocket(
      layer([0, 0, 60, 40],
        [n([5, 10, 15, 14]), n([1000000, 10, 1000010, 14]), n([1000020, 10, 1000030, 14])], 224),
      tool, st);
    expect(Number.isFinite(huge)).toBe(true);
    expect(huge).toBeCloseTo(124.864089, 6);
    const neg = estPocket(
      layer([0, 0, 60, 40], [n([-50, 10, -40, 14]), n([25, 10, 35, 14]), n([45, 10, 55, 14])], 224),
      tool, st);
    expect(Number.isFinite(neg)).toBe(true);
    expect(neg).toBeCloseTo(114.23957948769062, 6);
  });

  test("hostile: huge perimeter stays finite", () => {
    const got = estPocket(h2(10, 14, 1e9), tool, st);
    expect(Number.isFinite(got)).toBe(true);
  });
});
