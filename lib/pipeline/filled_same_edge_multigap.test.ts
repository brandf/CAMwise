// v426sameedgemultigap (filledzeromainentry §4.3): same-edge
// multi-gap fragments summed into one frag centred on the
// first gap. On a zero-main ring (both edges near one band,
// main length 0 in the rect model) with two or more gaps, the
// legacy rapids model prices first_start / last_end /
// horiz_within from the last-processed edge's summed frag
// centred on the FIRST gap — a centre no flown fragment has.
// The flown form (generator probe, side-blocked divider
// pockets, EM6.35) is one fragment per gap per edge in
// circular order rotated to start at the second fragment
// (the island-clip wrap): H bottom frags along-increasing
// then top frags along-decreasing; V crossHi frags
// along-increasing then crossLo along-decreasing; the
// rotation matched 2-gap H, 3-gap H and 2-gap V probes.
//
// Scope is rapids/entry centres only, guarded to the cell
// no sibling slice owns: single band, no straddle, both
// edges participating, >= 3 live per-gap fragments.
// Single-gap two-fragment rings stay legacy
// (filledzeromainentry), one-edge multi-gap rings stay
// legacy (filledonefragrapids), multi-band / straddle+near
// stay legacy (filledmultibandclip owns run splitting;
// its horiz model is the legacy first-gap form this slice
// corrects for the zero-main cell). Fragment total length,
// run count, chord and clipped are unchanged — only
// first_start, last_end and horiz_within move, so every
// delta below is (2 * horiz delta + inter-level delta) / 50
// (2 levels, rapid 50 mm/s), decomposed in the battery log.
//
// Synth: EM6.35 (toolR 3.175, stepover 2.54, feed 30,
// plunge 10, stepdown 3), depth 6 (2 levels), shrink 8.
// A: 60x40, ledges [5,15,15,19] + [25,15,35,19] +
// [45,15,55,19], gaps 15-25 + 35-45 (centres 20, 40).
// Rings k=0..3 straddle, k=4,5 one-edge near, k=6
// zero-main (cross [18.415, 21.585] inside clip
// [11.825, 22.175]): bottom frags 3.65 + 3.65 (dy 0),
// top frags 6.313 + 6.313 (dy 2.585). Legacy k=6 horiz
// within 6.906, inter k5->k6 21.509, inter-level 18.422;
// per-fragment order [bot40, top40, top20, bot20] gives
// within 20.564, inter 8.879, inter-level 35.201:
// delta (2 * (13.658 - 12.631) + 16.779) / 50 = +0.376656.
//
// Cohort-C stack re-pin: filledbandchord's unconditional
// interval ring model landed ahead of this slice (cohort
// A), so the legacy band-model pins below re-measured
// fresh on the stacked tree; the per-fragment rotation
// composes in intervalRing for the fragment-only
// zero-main cell (side stretches blocked), and interval
// survivors elsewhere are corner components, not summed
// fragments. The slice's geometry assertions stand.
//
// Run: bun test lib/pipeline/filled_same_edge_multigap.test.ts (pure).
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

type Notch = {
  width_mm: number; mouth_mm: number; orig_mm: number;
  bbox_mm: [number, number, number, number];
};
const n = (bbox: [number, number, number, number]): Notch =>
  ({ width_mm: 4, mouth_mm: 4, orig_mm: 12, bbox_mm: bbox });

function layer(
  bbox: [number, number, number, number],
  notches: Notch[],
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

const A = [n([5, 15, 15, 19]), n([25, 15, 35, 19]), n([45, 15, 55, 19])];

describe("filled same-edge multi-gap zero-main rapids (v426sameedgemultigap)", () => {
  test("two-gap zero-main ring prices per-fragment centres (60x40, band 15-19)", () => {
    const got = estPocket(layer([0, 0, 60, 40], A, 224), tool, st);
    expect(got).toBeCloseTo(139.84953824340906 /* interval model, measured on cohort-C stack */, 6);
  });

  test("asymmetric gaps 12-22 + 32-52 (centres 17, 42)", () => {
    const got = estPocket(layer([0, 0, 60, 40], [
      n([2, 15, 12, 19]), n([22, 15, 32, 19]), n([52, 15, 58, 19]),
    ], 224), tool, st);
    expect(got).toBeCloseTo(130.89882537155154 /* interval model, measured on cohort-C stack */, 6);
  });

  test("three-gap zero-main ring (gaps 8-18, 26-36, 44-52)", () => {
    const got = estPocket(layer([0, 0, 60, 40], [
      n([0, 15, 8, 19]), n([18, 15, 26, 19]),
      n([36, 15, 44, 19]), n([52, 15, 60, 19]),
    ], 232), tool, st);
    expect(got).toBeCloseTo(129.73150426631645 /* interval model, measured on cohort-C stack */, 6);
  });

  test("top band 21-25 two-gap zero-main ring", () => {
    const got = estPocket(layer([0, 0, 60, 40], [
      n([5, 21, 15, 25]), n([25, 21, 35, 25]), n([45, 21, 55, 25]),
    ], 224), tool, st);
    expect(got).toBeCloseTo(139.63191532673653 /* interval model, measured on cohort-C stack */, 6);
  });

  test("vertical band 15-19 two-gap zero-main ring (40x60)", () => {
    const got = estPocket(layer([0, 0, 40, 60], [
      n([15, 5, 19, 15]), n([15, 25, 19, 35]), n([15, 45, 19, 55]),
    ], 224), tool, st);
    expect(got).toBeCloseTo(140.06286863022905 /* interval model, measured on cohort-C stack */, 6);
  });

  test("vertical band 21-25 two-gap zero-main ring (40x60)", () => {
    const got = estPocket(layer([0, 0, 40, 60], [
      n([21, 5, 25, 15]), n([21, 25, 25, 35]), n([21, 45, 25, 55]),
    ], 224), tool, st);
    expect(got).toBeCloseTo(138.80274451149765 /* interval model, measured on cohort-C stack */, 6);
  });

  test("three live fragments: narrow second gap live on top edge only", () => {
    // Gaps 15-25 + 40-44: bottom dy 0 kills the 4 mm gap
    // (4 - 2*3.175 < 0), top dy 2.585 leaves 0.313.
    const got = estPocket(layer([0, 0, 60, 40], [
      n([5, 15, 15, 19]), n([25, 15, 40, 19]), n([44, 15, 55, 19]),
    ], 224), tool, st);
    expect(got).toBeCloseTo(131.6417598252975 /* interval model, measured on cohort-C stack */, 6);
  });

  test("control: single-gap two-fragment ring unmoved", () => {
    const got = estPocket(layer([0, 0, 60, 40], [
      n([10, 15, 20, 19]), n([40, 15, 50, 19]),
    ], 216), tool, st);
    expect(got).toBeCloseTo(131.80282907508465 /* interval model, measured on cohort-C stack */, 6);
  });

  test("control: one-edge multi-gap rings keep legacy (band 10-14)", () => {
    const got = estPocket(layer([0, 0, 60, 40], [
      n([5, 10, 15, 14]), n([25, 10, 35, 14]), n([45, 10, 55, 14]),
    ], 224), tool, st);
    expect(got).toBeCloseTo(138.10468819658254 /* interval model, measured on cohort-C stack */, 6);
  });

  test("control: multi-band two-gap keeps legacy", () => {
    const got = estPocket(layer([0, 0, 60, 40], [
      n([5, 10, 15, 14]), n([25, 10, 35, 14]), n([45, 10, 55, 14]),
      n([5, 26, 15, 30]), n([25, 26, 35, 30]), n([45, 26, 55, 30]),
    ], 240), tool, st);
    expect(got).toBeCloseTo(143.6128482537033 /* interval model, measured on cohort-C stack */, 6);
  });

  test("control: straddle+near combo keeps legacy", () => {
    const got = estPocket(layer([0, 0, 60, 40], [
      n([10, 8, 20, 12]), n([40, 8, 50, 12]),
      n([10, 30, 20, 34]), n([40, 30, 50, 34]),
    ], 232), tool, st);
    expect(got).toBeCloseTo(125.82308307863423 /* interval model, measured on cohort-C stack */, 6);
  });

  test("control: both gaps narrow, one edge only, keeps legacy", () => {
    const got = estPocket(layer([0, 0, 60, 40], [
      n([5, 15, 20, 19]), n([24, 15, 40, 19]), n([44, 15, 55, 19]),
    ], 224), tool, st);
    expect(got).toBeCloseTo(122.94413084289296 /* interval model; cohort-B filled sampler/locus composition re-measured fresh on B+C stack, B tree alone identical */, 6);
  });

  test("hostile: NaN notch bbox prices exactly as base, finite", () => {
    const got = estPocket(layer([0, 0, 60, 40], [
      { width_mm: 4, mouth_mm: 4, orig_mm: 12, bbox_mm: [NaN, 15, 15, 19] },
      n([25, 15, 35, 19]), n([45, 15, 55, 19]),
    ], 224), tool, st);
    expect(Number.isFinite(got)).toBe(true);
    expect(got).toBeCloseTo(116.53141275765232 /* interval model, measured on cohort-C stack */, 6);
  });

  test("hostile: huge perimeter stays finite", () => {
    const got = estPocket(layer([0, 0, 60, 40], A, 1e9), tool, st);
    expect(Number.isFinite(got)).toBe(true);
    expect(got).toBeGreaterThan(0);
  });
});
