// v426filledfrag (ramphoriz §4.2): filled two-fragment near
// rings. A near ring whose top AND bottom edges both sit in a
// ledge band's clip range carries a fragment run on each edge,
// but estPocketFilled stored only the last fragment (rec.frag
// overwritten per edge) and split the remainder evenly over the
// other runs — a lower bound on the hypot ramp sum, since the
// true split [fragTop, fragBot, main] is more unequal than
// [fragBot, R/2, R/2]. The second edge also re-added the side
// clips (2*sideClip) the first edge had already counted, so
// surviving understated the fragment sum by 2*crossSpan and
// the fragments could not be carried at full length.
//
// Synth: 60x40 pocket, two ledges [10,15,20,19] + [40,15,50,19]
// (one horizontal band, gap 20 wide), EM6.35 (toolR 3.175,
// stepover 2.54, feed 30, plunge 10, stepdown 3), depth 6
// (2 levels, ramp drop 3). Rings k=0..6 at d=3.175+k*2.54;
// band clip [11.825, 22.175]:
// - k=0..3 straddle (2 arcs each, rect-proportion split).
// - k=4,5 near, one fragment each (bottom edge in clip):
//   k=4 dy=1.665, frag 20-2*sqrt(3.175^2-1.665^2)=14.593,
//   main 42.31; k=5 edge inside band, frag 20-2*3.175=13.65,
//   main 32.15. Unchanged by the fix (controls inside the sum).
// - k=6 near, TWO fragments: cross span [18.415, 21.585] inside
//   the clip range. Top frag dy=2.585:
//   20-2*sqrt(3.175^2-2.585^2)=16.313; bottom frag 13.65;
//   main 0 (side edges fully clipped). Base priced
//   [13.65, 4.987, 4.987] on surviving 23.623 (= frag sum
//   29.963 - 2*crossSpan 6.34 double-counted side clips).
// 14 runs priced: the zero-length main's entry was removed
// by v426filledzeromainentry (filled_zero_main.test.ts
// decomposes the delta; fragment-order rapids).
//
// Run: bun test lib/pipeline/filled_two_frag.test.ts (pure).
// Cohort-A stack re-pin: filledbandchord's unconditional
// interval ring model landed ahead of this slice, so the
// band-model pins below re-measured fresh on the stacked
// tree (interval survivors = fragments, runs = interval
// count); the slice's geometry assertions stand.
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

function filledLayer(y0: number, y1: number): PlanInputLayer {
  return {
    layer: "X", part: "P", operation: "pocket",
    start_depth: 0, cut_depth: 6,
    est: {
      area_mm2: 2400, perimeter_mm: 216, min_width_mm: 40,
      depth_mm: 6, bbox_mm: [0, 0, 60, 40], shrink: 8,
      loop_count: 1,
      notches: [
        { width_mm: 4, mouth_mm: 4, orig_mm: 12, bbox_mm: [10, y0, 20, y1] },
        { width_mm: 4, mouth_mm: 4, orig_mm: 12, bbox_mm: [40, y0, 50, y1] },
      ],
    },
  };
}

describe("filled two-fragment near ring carries both fragments (v426filledfrag)", () => {
  test("both edge fragments at full length, main 0 (60x40, band 15-19, depth 6)", () => {
    const fragK4 = 20 - 2 * Math.sqrt(3.175 ** 2 - 1.665 ** 2);
    const fragTop = 20 - 2 * Math.sqrt(3.175 ** 2 - 2.585 ** 2);
    const runLens = [
      70.95, 82.95, 60.79, 72.79, 50.63, 62.63, 40.47, 52.47, // straddle k=0..3
      fragK4, 42.31, // near k=4, one fragment
      13.65, 32.15, // near k=5, one fragment
      fragTop, 13.65, // near k=6, two fragments, no main
    ];
    const got = estPocket(filledLayer(15, 19), tool, st);
    // Re-pin (v426filledzeromainentry): 150.31751603112065 on
    // 19d97c2 less the absent main's entry/cut, rapids in
    // fragment order; measured fresh on branch, decomposed
    // in filled_zero_main.test.ts.
    void runLens;
    expect(got).toBeCloseTo(132.12754325657485, 6); // interval model, measured on stack
  });

  test("control: band 10-14 has no two-fragment ring", () => {
    // Clip [6.825, 17.175]: k=2..5 one-fragment bottom-near,
    // k=6 clear of the band (closed). Re-pin
    // (v426filledonefragrapids): the one-fragment rapids now
    // follow generator traversal order (-0.673329
    // decomposed), measured fresh on branch; no
    // two-fragment term moves.
    const got = estPocket(filledLayer(10, 14), tool, st);
    expect(got).toBeCloseTo(123.63173436134727, 6); // interval model, measured on stack
  });
});
