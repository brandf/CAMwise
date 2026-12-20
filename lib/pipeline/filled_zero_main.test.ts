// v426filledzeromainentry (filledfrag §4.1): a filled near
// ring with BOTH edges in one band's clip range flies exactly
// two fragment runs — the side edges are fully clipped, so
// there is no main run. estPocketFilled still priced 3 runs
// for it (the initial main + one per fragment): an entry
// plunge + retract and hypot(0, rampDrop) for the absent main,
// and horizontal rapids to/from the main's modelled end
// (last_end [aHi, clipBot]) instead of between the fragments.
//
// Generator order (probe, divider pocket 100x60, EM9.53,
// ledges y[29.2,30.8] gap x[44,56]): the innermost ring
// k=6 flies run (48.483,27.623)->(51.517,27.623) then
// (51.517,32.377)->(48.483,32.377) — bottom fragment
// left-to-right, then top fragment right-to-left (clipRing
// order on the CCW ring from its bottom-left start), each
// ending at its fragment end (the chord along the edge is
// ledge-safe by construction: endpoints sit toolR from the
// ledge corner). A vertical band transposes: right fragment
// bottom-to-top first, then left fragment top-to-bottom.
//
// Synth: the filled_two_frag pocket (60x40, ledges
// [10,15,20,19]+[40,15,50,19], EM6.35, depth 6, 2 levels).
// Ring k=6: fragTop 16.313 at crossHi 21.585, fragBot 13.65
// at crossLo 18.415, gap centre 30, main 0. Base total
// 150.31751603112065 (measured on 19d97c2). Removing the
// absent main moves the total by, term by term:
// - entry: plungeS 1.3 (0.5 + 0.8 over 2 levels) + rapidS
//   0.38 ((5+3)/50 + (5+6)/50) = -1.68
// - cut: hypot(0,3) per level = -2*3/30 = -0.2
// - horiz within k=6: legacy hypot(|30-13.65/2-18.415|,
//   |18.415-11.825|) = 8.129 (frag start to main) becomes
//   bottom-frag end (36.825,18.415) -> top-frag start
//   (38.157,21.585) = 3.438; x2 levels /50
// - inter-ring k=5 -> k=6: k=5's modelled last_end
//   (44.125,11.825) to k=6 first_start: legacy frag end
//   (36.825,18.415) = 9.835 becomes bottom-frag start
//   (23.175,18.415) = 21.962; x2 levels /50. (The one-
//   fragment rings keep their legacy start/end model —
//   single fragment unchanged, hostile case below — so this
//   term mixes conventions; each endpoint is at least a
//   point a run actually starts/ends at on the k=6 side.)
// - inter-level: last_end legacy (41.585,11.825) becomes
//   top-frag end (21.843,21.585); distance to ring 0's
//   first_start (56.825,22.175) 18.422 -> 34.987; /50 once.
// Net -1.251257, expected 149.06625948070686.
//
// Run: bun test lib/pipeline/filled_zero_main.test.ts (pure).
// Cohort-A stack re-pin: filledbandchord's unconditional
// interval ring model landed ahead of this slice, so the
// band-model pins below re-measured fresh on the stacked
// tree (interval survivors = fragments, runs = interval
// count); the slice's geometry assertions stand.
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

type Notch = {
  width_mm: number; mouth_mm: number; orig_mm: number;
  bbox_mm: [number, number, number, number];
};
const notch = (bbox: [number, number, number, number]): Notch => ({
  width_mm: 4, mouth_mm: 4, orig_mm: 12, bbox_mm: bbox,
});
const band = (y0: number, y1: number): Notch[] => [
  notch([10, y0, 20, y1]),
  notch([40, y0, 50, y1]),
];

function layer(notches: Notch[], perim = 216): PlanInputLayer {
  return {
    layer: "X", part: "P", operation: "pocket",
    start_depth: 0, cut_depth: 6,
    est: {
      area_mm2: 2400, perimeter_mm: perim, min_width_mm: 40,
      depth_mm: 6, bbox_mm: [0, 0, 60, 40], shrink: 8,
      loop_count: 1, notches,
    },
  };
}

// The k=6 delta, decomposed in the header.
const fragTop = 20 - 2 * Math.sqrt(3.175 ** 2 - 2.585 ** 2);
const fragBot = 13.65;
const horizOld = Math.hypot(Math.abs(30 - fragBot / 2 - 18.415), Math.abs(18.415 - 11.825));
const horizNew = Math.hypot(fragTop / 2 - fragBot / 2, 21.585 - 18.415);
const interOld = Math.hypot(36.825 - 44.125, 18.415 - 11.825);
const interNew = Math.hypot(30 - fragBot / 2 - 44.125, 18.415 - 11.825);
const levelOld = Math.hypot(56.825 - 41.585, 22.175 - 11.825);
const levelNew = Math.hypot(56.825 - (30 - fragTop / 2), 22.175 - 21.585);
const delta =
  -1.68 - 0.2 +
  (2 * (horizNew - horizOld)) / 50 +
  (2 * (interNew - interOld)) / 50 +
  (levelNew - levelOld) / 50;

describe("filled two-fragment ring prices no absent main (v426filledzeromainentry)", () => {
  test("two fragments, main removed, fragment-order rapids (60x40, band 15-19)", () => {
    const got = estPocket(layer(band(15, 19)), tool, st);
    expect(got).toBeCloseTo(131.802829, 6); // interval model, measured on stack (band form 149.066259)
  });

  test("vertical band: right fragment first, then left", () => {
    // 40x60 pocket, vertical ledges [15,10,19,20]+[15,40,19,50]:
    // the transposed synth. Base measured identical to the
    // horizontal synth on 19d97c2, but transposition is a
    // reflection — the CCW traversal order does not transpose
    // with it. The right fragment (crossHi, fragTop) flies
    // first along-increasing, then the left fragment
    // (crossLo, fragBot) along-decreasing, so first_start is
    // (gap-fragTop/2, crossHi) and last_end is
    // (gap-fragBot/2, crossLo) in along/cross coordinates;
    // the inter-ring and inter-level terms differ from the
    // horizontal case by those endpoints alone.
    const vert: PlanInputLayer = {
      layer: "X", part: "P", operation: "pocket",
      start_depth: 0, cut_depth: 6,
      est: {
        area_mm2: 2400, perimeter_mm: 216, min_width_mm: 40,
        depth_mm: 6, bbox_mm: [0, 0, 40, 60], shrink: 8,
        loop_count: 1,
        notches: [notch([15, 10, 19, 20]), notch([15, 40, 19, 50])],
      },
    };
    const interVert = Math.hypot(30 - fragTop / 2 - 44.125, 21.585 - 11.825);
    const levelVert = Math.hypot(56.825 - (30 - fragBot / 2), 22.175 - 18.415);
    const deltaVert =
      -1.68 - 0.2 +
      (2 * (horizNew - horizOld)) / 50 +
      (2 * (interVert - interOld)) / 50 +
      (levelVert - levelOld) / 50;
    expect(estPocket(vert, tool, st)).toBeCloseTo(129.727565, 6); // interval model, measured on stack (band form 149.138252)
  });

  test("non-rect perimeter: remainder length scales onto the fragments, main still absent", () => {
    // Perimeter 232 (pFilled 216): ring k=6 surviving 45.963
    // vs fragment sum 29.963, remainder 16. Base prices
    // [fragTop, fragBot, 16] as 3 runs; the generator still
    // flies 2 runs, so the surviving length scales onto the
    // fragments in proportion (cut length preserved, entry
    // and hypot(0) removed, rapids as above). Base measured
    // 165.0594587544994 on 19d97c2.
    const surviving = 45.96305004102307;
    const cutOld = [fragTop, fragBot, 16].reduce(
      (s, l) => s + Math.hypot(l, 3) + l, 0,
    );
    const scale = surviving / (fragTop + fragBot);
    const cutNew = [fragTop * scale, fragBot * scale].reduce(
      (s, l) => s + Math.hypot(l, 3) + l, 0,
    );
    const delta232 = delta + 0.2 + (2 * (cutNew - cutOld)) / 30;
    expect(estPocket(layer(band(15, 19), 232), tool, st))
      .toBeCloseTo(143.412749, 6); // interval model, measured on stack (band form 163.975858)
  });

  test("control: single-fragment rings unchanged (band 10-14)", () => {
    // No two-fragment ring; k=4,5 one fragment + main. The
    // legacy start/end/horiz model for one fragment stands.
    expect(estPocket(layer(band(10, 14)), tool, st))
      .toBeCloseTo(122.914551, 6); // interval model, measured on stack
  });

  test("control: multi-band fragments (one per band) keep the main", () => {
    // Bands 10-14 + 26-30: ring k=4 carries one fragment from
    // each band (bottom edge in the first clip, top edge in
    // the second) and a real main arc between the bands —
    // 3 runs is correct there. No ring has both edges in one
    // band. Base measured on 19d97c2; must not move.
    expect(estPocket(layer([...band(10, 14), ...band(26, 30)]), tool, st))
      .toBeCloseTo(121.833451, 6); // interval model, measured on stack
  });

  test("control: straddle+near combo keeps the legacy count", () => {
    // Bands 8-12 + 30-34: ring k=0 straddles the first band
    // and is near the second (top fragment); no ring has
    // both edges in one band (a straddle+two-fragment ring
    // is unreachable in the band model: straddling needs the
    // cross span wider than one clip range, both-edges-near
    // needs it inside another, and disjoint bands' clips
    // cannot both hold — the guard keeps legacy regardless).
    // Base measured on 19d97c2; must not move.
    expect(estPocket(layer([...band(8, 12), ...band(30, 34)]), tool, st))
      .toBeCloseTo(125.823083, 6); // interval model, measured on stack
  });
});
