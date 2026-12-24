// v426filledonefragrapids (filledzeromainentry §4.1): a
// one-fragment near ring in estPocketFilled kept the legacy
// rapids model — first_start = [gapC + frag/2, edge],
// last_end = [aHi, clipBot], horiz_within from [aLo, clipBot]
// to the fragment's low end — for every band orientation and
// near edge. The generator (buildPocket run order, probed
// Dec 10 2026 on divider pockets in all four orientations)
// flies, in (along, cross) coordinates:
// - H band, bottom edge near: fragment along-increasing,
//   then main arc [aHi, clipTop] -> [aLo, clipTop].
// - H band, top edge near: fragment along-decreasing, then
//   main arc [aLo, clipBot] -> [aHi, clipBot]. (The legacy
//   model already equals this case exactly — control below.)
// - V band, left edge near: main arc [aLo, clipTop] ->
//   [aHi, clipTop] FIRST, then fragment along-decreasing.
// - V band, right edge near: fragment along-increasing,
//   then main arc [aHi, clipBot] -> [aLo, clipBot].
// (Fragment first except V-left is clipRing's wrap-merge
// order from the ring's bottom-left start; every run ends at
// its end because the fragment chord and the main arc's
// far-clip-line chord are ledge-safe by construction.)
// A single-band V straddle ring likewise flies right arc
// [aLo, clipTop] -> [aHi, clipTop] then left arc ending
// [aLo, clipBot]; legacy stored both endpoints at aHi (H
// straddle legacy is already correct). Horiz_within (the
// clip span) is unchanged for straddle.
//
// Guard: exactly one fragment, single band, far edge clear
// of the clip range. Two-fragment (zero-main, the source
// slice), multi-band, and straddle+near forms keep the
// legacy model byte-identical; same-edge multi-gap fragments
// stay summed into one frag centred on the first gap
// (filledfrag §4.3) and only its traversal endpoints move.
//
// Synth family (filled_two_frag geometry, EM6.35, depth 6,
// 2 levels, RAPID 50): rings k=0..3 straddle, k=4,5
// one-fragment, k=6 two-fragment. Expected totals are the
// base totals measured fresh on 19d97c2 plus the horiz-term
// decomposition (within + inter-ring, x2 levels, plus the
// inter-level term once, all /50):
// - H bottom (band 15-19): base 150.31751603112065,
//   horiz 131.817339 -> 163.537283 (+31.719944), inter-level
//   unchanged 18.422272; delta +1.268798.
// - H top (band 21-25): base 132.33277370926226, delta 0
//   exactly (legacy already generator order).
// - V left (40x60, band x15-19): base 150.31751603112065,
//   horiz +7.918235, inter-level 18.422272 -> 39.780028
//   (V-straddle first_start aHi -> aLo); delta +0.743885.
// - V right (band x21-25): base 132.33277370926226,
//   horiz +16.291769, inter-level as V left;
//   delta +1.078826.
// - H band 10-14 (k=2..5 bottom one-fragment, k=6 closed):
//   base 140.04591017045396, horiz -16.833233;
//   delta -0.673329.
// - Same-edge multi-gap (3 ledges, gaps 15-25 + 35-45,
//   frag summed, gap_c = 20 first gap): base
//   154.29381495266918, horiz +18.473658; delta +0.738946.
//
// Run: bun test lib/pipeline/filled_one_frag_rapids.test.ts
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

const st = toolplanSettings(CFG);
st._part_z_top = {};
const tool = makeEndmill(6.35, st);

type BBox = [number, number, number, number];
const notch = (bbox_mm: BBox) => ({
  width_mm: 4, mouth_mm: 4, orig_mm: 12, bbox_mm,
});

function filledLayer(
  bbox: BBox,
  notches: ReturnType<typeof notch>[],
  perimeter = 216,
): PlanInputLayer {
  return {
    layer: "X", part: "P", operation: "pocket",
    start_depth: 0, cut_depth: 6,
    est: {
      area_mm2: 2400, perimeter_mm: perimeter, min_width_mm: 40,
      depth_mm: 6, bbox_mm: bbox, shrink: 8,
      loop_count: 1, notches,
    },
  };
}

describe("filled one-fragment near ring rapids follow generator order (v426filledonefragrapids)", () => {
  test("H band, bottom edge near: fragment then main ending at far clip line", () => {
    const got = estPocket(
      filledLayer([0, 0, 60, 40], [notch([10, 15, 20, 19]), notch([40, 15, 50, 19])]),
      tool, st,
    );
    expect(got).toBeCloseTo(131.802829, 6);
  });

  test("H band, top edge near: legacy already generator order, unmoved", () => {
    const got = estPocket(
      filledLayer([0, 0, 60, 40], [notch([10, 21, 20, 25]), notch([40, 21, 50, 25])]),
      tool, st,
    );
    expect(got).toBeCloseTo(132.008060, 6);
  });

  test("V band, left edge near: main arc first, then fragment; V straddle endpoints at aLo", () => {
    const got = estPocket(
      filledLayer([0, 0, 40, 60], [notch([15, 10, 19, 20]), notch([15, 40, 19, 50])]),
      tool, st,
    );
    expect(got).toBeCloseTo(129.727565, 6);
  });

  test("V band, right edge near: fragment then main ending at far clip line", () => {
    const got = estPocket(
      filledLayer([0, 0, 40, 60], [notch([21, 10, 25, 20]), notch([21, 40, 25, 50])]),
      tool, st,
    );
    expect(got).toBeCloseTo(130.225400, 6);
  });

  test("H band 10-14: four bottom one-fragment rings, innermost closed", () => {
    const got = estPocket(
      filledLayer([0, 0, 60, 40], [notch([10, 10, 20, 14]), notch([40, 10, 50, 14])]),
      tool, st,
    );
    expect(got).toBeCloseTo(122.914551, 6);
  });

  test("same-edge multi-gap: summed frag centred on first gap stands, endpoints move", () => {
    const got = estPocket(
      filledLayer(
        [0, 0, 60, 40],
        [notch([5, 15, 15, 19]), notch([25, 15, 35, 19]), notch([45, 15, 55, 19])],
        232,
      ),
      tool, st,
    );
    expect(got).toBeCloseTo(145.041725, 6);
  });

  test("control: multi-band one-fragment-per-band keeps legacy model", () => {
    const got = estPocket(
      filledLayer(
        [0, 0, 60, 40],
        [
          notch([10, 10, 20, 14]), notch([40, 10, 50, 14]),
          notch([10, 26, 20, 30]), notch([40, 26, 50, 30]),
        ],
      ),
      tool, st,
    );
    expect(got).toBeCloseTo(121.833451, 6);
  });

  test("control: straddle+near multi-band keeps legacy model", () => {
    const got = estPocket(
      filledLayer(
        [0, 0, 60, 40],
        [
          notch([10, 8, 20, 12]), notch([40, 8, 50, 12]),
          notch([10, 30, 20, 34]), notch([40, 30, 50, 34]),
        ],
      ),
      tool, st,
    );
    expect(got).toBeCloseTo(125.823083, 6);
  });

  test("hostile: NaN notch bbox invents no filled geometry", () => {
    const hostile = estPocket(
      filledLayer([0, 0, 60, 40], [notch([NaN, 15, 20, 19])]),
      tool, st,
    );
    const absent = estPocket(filledLayer([0, 0, 60, 40], []), tool, st);
    expect(Number.isFinite(hostile)).toBe(true);
    expect(hostile).toBe(absent);
  });
});
