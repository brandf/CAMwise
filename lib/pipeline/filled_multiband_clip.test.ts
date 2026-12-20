// v426filledmultibandclip (filledfrag §4.2-4.3): multi-band
// near rings and same-edge multi-gap fragments in
// estPocketFilled's band model.
//
// §4.2: side clips were counted once per band, so overlapping
// clip ranges across bands double-counted side span (and each
// band re-added the along-edge clip), understating surviving
// below the fragment sum — fragments then scaled down in
// proportion instead of carrying at exact length. §4.3:
// same-edge multi-gap fragments were summed into one frag (one
// run priced for what are several fragment runs); gap_c is the
// first gap's centre.
//
// Exact band accounting (rect ring, per ring): a participating
// band-edge's fragment set is its gap intervals
// [gx0+half, gx1-half] (half = sqrt(toolR^2-dy^2)) clipped to
// the ring's along span; an edge's surviving fragments are the
// INTERSECTION of its participating bands' sets (a point must
// clear every ledge), each interval its own run. Side-blocked
// span is the UNION of active bands' clip ranges. Clipped =
// 2*|side union| + sum over participating edges of
// (alongLen - |edge fragment set|). Runs are the surviving
// perimeter components (fragment intervals, arcs, side
// stretches between disjoint clip ranges), fragment lengths
// carried exact, the remainder over the other components in
// rect proportion; the zero-length main of a fragment-only
// near ring stands (filledfrag §4.1, separate slice). Chord is
// each component's endpoint distance (+ the zero main's legacy
// per-edge alongLen). Single-band single-gap rings reduce to
// the legacy formulas exactly (control below).
//
// Expected totals from an independent replica of the estimator
// (scratch replica.py): legacy mode reproduced the base totals
// exactly on every case before exact mode was trusted.
// EM6.35 (toolR 3.175, stepover 2.54, feed 30, plunge 10,
// stepdown 3), depth 6 (2 levels, ramp drop 3), shrink 8.
//
// Run: bun test lib/pipeline/filled_multiband_clip.test.ts (pure).
// Cohort-A stack re-pin: filledbandchord's unconditional
// interval ring model landed ahead of this slice, so the
// band-model pins below re-measured fresh on the stacked
// tree (interval survivors = fragments, runs = interval
// count); the slice's geometry assertions stand.
// Suite-debt re-pin (2026-12-20): cohort interval-ring composition + d1880clip supersede stacked-tree pins; probe 137.905 pre-d1880clip, 138.105 HEAD (+0.200 APPROACH); fresh-measured.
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

type Notch = { width_mm: number; mouth_mm: number; orig_mm: number; bbox_mm: [number, number, number, number] };
const n = (x0: number, y0: number, x1: number, y1: number): Notch => ({
  width_mm: 4, mouth_mm: 4, orig_mm: 12, bbox_mm: [x0, y0, x1, y1],
});

function filledLayer(W: number, H: number, notches: Notch[], perim: number): PlanInputLayer {
  return {
    layer: "X", part: "P", operation: "pocket",
    start_depth: 0, cut_depth: 6,
    est: {
      area_mm2: W * H, perimeter_mm: perim, min_width_mm: Math.min(W, H),
      depth_mm: 6, bbox_mm: [0, 0, W, H], shrink: 8,
      loop_count: 1, notches,
    },
  };
}

describe("filled multi-band clip + multi-gap fragments (v426filledmultibandclip)", () => {
  test("control: single band single gap unchanged (filledfrag synth)", () => {
    const got = estPocket(
      filledLayer(60, 40, [n(10, 15, 20, 19), n(40, 15, 50, 19)], 216), tool, st);
    expect(got).toBeCloseTo(131.802829, 6); // interval model, measured on stack
  });

  test("multi-gap: each gap fragment its own run (3 ledges, gaps 10+10)", () => {
    // Band 15-19, gaps [15,25] + [35,45]; gap_c = 20 (first
    // gap's centre, legacy horiz). k=4 bottom frags
    // 4.593+4.593 (was one summed 9.186 run), k=5 3.65+3.65,
    // k=6 four frags 3.41/3.41/4.742/4.742 clipped to the ring
    // span [18.415,41.585] + zero main. Runs 15 -> 19; base
    // 146.996496 (summed frags, k=6 frag overrunning the span).
    const got = estPocket(
      filledLayer(60, 40, [n(5, 15, 15, 19), n(25, 15, 35, 19), n(45, 15, 55, 19)], 224),
      tool, st);
    expect(got).toBeCloseTo(139.849538, 6); // interval model, measured on stack
  });

  test("multi-band overlapping clips: side union, fragments exact", () => {
    // Bands 15-19 (clip [11.825,22.175]) + 21-24 (clip
    // [17.825,27.175]), gap 20 each. k=0..3 both straddle:
    // side union 15.35 (was 10.35+9.35 double-counted), arcs
    // [70.95,72.95] etc., chord 2*along (was 4*along). k=4/5
    // near opposite edges: frags carried exact (14.593/16.548,
    // 13.65/13.655; was scaled to ~10.5/11.9, ~9.3/9.3). k=6
    // both edges in both clips: edge fragment sets intersect
    // to 13.65 each, runs 5 -> 3. Total runs 23 -> 17; base
    // 178.823579.
    const got = estPocket(
      filledLayer(60, 40, [n(10, 15, 20, 19), n(40, 15, 50, 19), n(10, 21, 20, 24), n(40, 21, 50, 24)], 232),
      tool, st);
    expect(got).toBeCloseTo(120.719150, 6); // interval model, measured on stack
  });

  test("multi-band same-edge intersection is partial, not union", () => {
    // Second band's gap shifted to [15,35]: k=6 top fragment
    // sets [21.844,38.157] (band 15-19, dy 2.585) and
    // [18.175,31.825] (band 21-24, dy 0) intersect to
    // [21.844,31.825] = 9.982, likewise bottom. Base
    // 179.068791 (four summed frags scaled to ~1.7-2.0 each).
    const got = estPocket(
      filledLayer(60, 40, [n(10, 15, 20, 19), n(40, 15, 50, 19), n(5, 21, 15, 24), n(35, 21, 45, 24)], 232),
      tool, st);
    expect(got).toBeCloseTo(116.322964, 6); // interval model, measured on stack
  });

  test("straddle+near combo: fragment + top arc, no double clip", () => {
    // Bands 6-10 (clip [2.825,13.175]) + 15-19 (clip
    // [11.825,22.175]). k=0..3 near the low band's bottom edge
    // and straddle the high band: runs [frag, top arc]
    // (17.102/82.95 at k=0), side union [2.825,22.175],
    // chord frag+along (was 3*along+frag, 3 runs with only 2
    // run lengths priced). k=4..6 as the control. Base
    // 149.837808.
    const got = estPocket(
      filledLayer(60, 40, [n(10, 6, 20, 10), n(40, 6, 50, 10), n(10, 15, 20, 19), n(40, 15, 50, 19)], 232),
      tool, st);
    expect(got).toBeCloseTo(119.347684, 6); // interval model, measured on stack
  });

  test("disjoint multi-band: side stretches between clips are runs", () => {
    // 60x60, bands 20-24 + 36-40 (clips [16.825,27.175],
    // [32.825,43.175], disjoint). k=0..5 straddle both: arcs
    // + two 5.65 side stretches = 4 runs (was 3 runs, 2 arc
    // lengths in last-band proportion, chord 4*along). k=6..9
    // near both: [frag, 5.65, frag, 5.65]. Runs 31 -> 41;
    // base 261.968773.
    const got = estPocket(
      filledLayer(60, 60, [n(10, 20, 20, 24), n(40, 20, 50, 24), n(10, 36, 20, 40), n(40, 36, 50, 40)], 272),
      tool, st);
    expect(got).toBeCloseTo(216.801305, 6); // interval model, measured on stack
  });
});
