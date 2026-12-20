// v426zeromainmultigapentry (sameedgemultigap §4.1): a
// zero-main filled ring with several gaps. Both cross edges
// sit inside one band's clip range, so the side edges are
// fully clipped and no main run exists — but estPocketFilled
// priced the ring as [summed frag per edge, zero main]:
// 3 entries whatever the gap count, while the generator
// flies one entry per live per-gap fragment (measured
// side-blocked divider probes, EM6.35: H 2-gap innermost
// ring 4 fragment runs, H 3-gap 6, V 2-gap 4). Entry count
// must be the live per-gap fragment count, never under it,
// with each fragment ramping separately and no zero-length
// main; chord/clipped/horiz keep the legacy form (the
// sameedgemultigap horiz and filledmultibandclip splitting
// slices own those terms — composition in the battery log).
//
// Synth: EM6.35 (toolR 3.175, stepover 2.54, feed 30,
// plunge 10, stepdown 3), depth 6 (2 levels, ramp drop 3,
// per-run entry plunge+retract 1.3+0.38=1.68 s). Rings
// k=0..6; band 15-19 clip [11.825,22.175], k=6 cross span
// [18.415,21.585] inside it. Expected totals from an
// independent replica whose legacy mode reproduced every
// base total exactly; delta = entry-count change x 1.68
// plus the per-fragment ramp split (hypot per fragment,
// hypot(0,3) main removed), x 2 levels / feed 30.
// - A 2-gap (gaps 10+10): live frags top 6.313+6.313,
//   bottom 3.65+3.65; runs 15->16, delta +1.68-0.029431.
// - 3-gap: 6 live frags; runs 15->18, delta +5.04+0.164266.
// - live-3 (gaps 10+4): top 6.313+0.313, bottom 3.65;
//   runs 15->15 (summed+zero replaced by 3 fragments),
//   delta -0.017847 ramp only.
// - one-edge-zero 3-live (gaps 5+5+5): bottom frags 0
//   (gap < 2*toolR), top 1.313x3, both edges in clip so
//   still zero-main; runs 12->13, delta +1.68+0.016614.
// Controls byte-identical: exactly-two single-gap
// (filledzeromainentry's cell), one-edge multi-gap (main
// real), multi-band (fragment sets intersect across bands),
// straddle+near, narrow 2-live same-edge, NaN notch.
//
// Cohort D composition: the A interval ring model subsumes
// this slice's legacy-branch entry correction — intervalRing
// run_lens are the surviving per-gap fragment components
// (no trailing 0.0 zero-main run), runs is their count, and
// each ramps separately downstream. The legacy M2 hunk is
// dropped as subsumed; pins re-measured on the composed
// interval model (A 2-gap 140.748 = cohort A sameedge pin).
// sameedgemultigap (C) re-pins horiz at its stack.
//
// Run: bun test lib/pipeline/filled_zero_main_multigap.test.ts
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

type Bbox = [number, number, number, number];
const notch = (bbox_mm: Bbox) => ({
  width_mm: 4, mouth_mm: 4, orig_mm: 12, bbox_mm,
});
function layer(bbox: Bbox, notches: ReturnType<typeof notch>[], perim: number): PlanInputLayer {
  return {
    layer: "X", part: "P", operation: "pocket",
    start_depth: 0, cut_depth: 6,
    est: {
      area_mm2: 2400, perimeter_mm: perim, min_width_mm: 40,
      depth_mm: 6, bbox_mm: bbox, shrink: 8, loop_count: 1, notches,
    },
  };
}
const band2gap = (y0: number, y1: number): ReturnType<typeof notch>[] => [
  notch([5, y0, 15, y1]), notch([25, y0, 35, y1]), notch([45, y0, 55, y1]),
];

describe("zero-main multi-gap ring entries are per-gap fragments (v426zeromainmultigapentry)", () => {
  test("A 2-gap: 4 live fragments, not 2 summed + zero main", () => {
    const got = estPocket(layer([0, 0, 60, 40], band2gap(15, 19), 224), tool, st);
    expect(got).toBeCloseTo(139.850, 3);
  });

  test("asym gaps 10+20", () => {
    const got = estPocket(layer([0, 0, 60, 40], [
      notch([2, 15, 12, 19]), notch([22, 15, 32, 19]), notch([52, 15, 58, 19]),
    ], 224), tool, st);
    expect(got).toBeCloseTo(130.899, 3);
  });

  test("3-gap: 6 live fragments", () => {
    const got = estPocket(layer([0, 0, 60, 40], [
      notch([0, 15, 8, 19]), notch([18, 15, 26, 19]),
      notch([36, 15, 44, 19]), notch([52, 15, 60, 19]),
    ], 232), tool, st);
    expect(got).toBeCloseTo(129.732, 3);
  });

  test("top band 21-25", () => {
    const got = estPocket(layer([0, 0, 60, 40], band2gap(21, 25), 224), tool, st);
    expect(got).toBeCloseTo(139.632, 3);
  });

  test("vertical band", () => {
    const got = estPocket(layer([0, 0, 40, 60], [
      notch([15, 5, 19, 15]), notch([15, 25, 19, 35]), notch([15, 45, 19, 55]),
    ], 224), tool, st);
    expect(got).toBeCloseTo(140.063, 3);
  });

  test("vertical band right", () => {
    const got = estPocket(layer([0, 0, 40, 60], [
      notch([21, 5, 25, 15]), notch([21, 25, 25, 35]), notch([21, 45, 25, 55]),
    ], 224), tool, st);
    expect(got).toBeCloseTo(138.803, 3);
  });

  test("live-3 fragments: entry count holds, ramp splits", () => {
    const got = estPocket(layer([0, 0, 60, 40], [
      notch([5, 15, 15, 19]), notch([25, 15, 40, 19]), notch([44, 15, 55, 19]),
    ], 224), tool, st);
    expect(got).toBeCloseTo(131.642, 3);
  });

  test("one edge zero, 3 live on the other, both in clip", () => {
    const got = estPocket(layer([0, 0, 60, 40], [
      notch([2, 15, 12, 19]), notch([17, 15, 27, 19]),
      notch([32, 15, 42, 19]), notch([47, 15, 57, 19]),
    ], 232), tool, st);
    expect(got).toBeCloseTo(123.635, 3);
  });

  test("non-rect perimeter 232: surviving scales onto fragments", () => {
    const got = estPocket(layer([0, 0, 60, 40], band2gap(15, 19), 232), tool, st);
    expect(got).toBeCloseTo(145.042, 3);
  });

  test("control: exactly-two single-gap byte-identical", () => {
    const got = estPocket(layer([0, 0, 60, 40], [
      notch([10, 15, 20, 19]), notch([40, 15, 50, 19]),
    ], 216), tool, st);
    expect(got).toBeCloseTo(131.803, 3);
  });

  test("control: one-edge multi-gap (band 10-14, main real) unchanged", () => {
    const got = estPocket(layer([0, 0, 60, 40], band2gap(10, 14), 224), tool, st);
    expect(got).toBeCloseTo(138.105, 3);
  });

  test("control: multi-band overlapping clips unchanged", () => {
    const got = estPocket(layer([0, 0, 60, 40], [
      ...band2gap(15, 19),
      notch([5, 21, 15, 24]), notch([25, 21, 35, 24]), notch([45, 21, 55, 24]),
    ], 240), tool, st);
    expect(got).toBeCloseTo(132.985, 3);
  });

  test("control: multi-band 2-gap unchanged", () => {
    const got = estPocket(layer([0, 0, 60, 40], [
      ...band2gap(10, 14), ...band2gap(26, 30),
    ], 240), tool, st);
    expect(got).toBeCloseTo(143.613, 3);
  });

  test("control: straddle+near unchanged", () => {
    const got = estPocket(layer([0, 0, 60, 40], [
      notch([10, 8, 20, 12]), notch([40, 8, 50, 12]),
      notch([10, 30, 20, 34]), notch([40, 30, 50, 34]),
    ], 232), tool, st);
    expect(got).toBeCloseTo(125.823, 3);
  });

  test("control: narrow gaps, 2 live same-edge, unchanged", () => {
    const got = estPocket(layer([0, 0, 60, 40], [
      notch([5, 15, 20, 19]), notch([24, 15, 40, 19]), notch([44, 15, 55, 19]),
    ], 224), tool, st);
    expect(got).toBeCloseTo(122.944, 3); // post-B filledonefragrapids fresh pin
  });

  test("control: NaN notch exact and finite", () => {
    const got = estPocket(layer([0, 0, 60, 40], [
      notch([NaN, 15, 15, 19]), notch([25, 15, 35, 19]), notch([45, 15, 55, 19]),
    ], 224), tool, st);
    expect(got).toBeCloseTo(116.531, 3);
  });

  test("control: huge perimeter finite", () => {
    const got = estPocket(layer([0, 0, 60, 40], band2gap(15, 19), 1e9), tool, st);
    expect(Number.isFinite(got)).toBe(true);
    expect(got).toBeGreaterThan(0);
  });
});
