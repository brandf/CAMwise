// Intermediate trim regime piecewise pricing
// (v426trimregimepiecewise; finishprofiletrim §4.1 /
// trimcapcensus §4.1 feature slice).
//
// Census on base 19d97c2 (battery log §0, probe-measured
// offsetLoopAll total contour P(d) vs linear perim-shrink*d):
// P(d) is piecewise-linear with JUMP discontinuities at trim
// events — spike w=1 jumps UP 191.74 -> 192.30 at d=1.034
// (arc stub appears), thin tab DROPS 200.02 -> 165.02 at
// d=4.998 (tab top edge vanishes, contour bridges),
// dumbbell drops 260.02 -> 210.04 at d=4.998 (neck pinch
// splits lobes). Post-trim slope decays toward the body
// shrink (spike1: 9.98 -> 8.01), so one event + one slope is
// not exact; a knot list [d_mm, contour_mm,
// post_trim_shrink] per event prices P(d) within 0.05 mm at
// every standard tool radius on the census shapes, vs
// linear errors of 120.22 (spike1 EM6.35), 38.49 (tab
// EM12.7, other sign), 67.77 (dumbbell EM12.7). Legit
// rect/triangle: P(d) linear until collapse, no events.
// Stored five jobs carry no loop_rings/child_outers (old
// records): absent field must price byte-identical.
//
// M1 RED: constructions carry hand-measured trim_events
// (probe knots, rounded 3 dp as the classifier will emit);
// on base the field is ignored and finish/profile price the
// linear bound pins from finish_profile_trim.test.ts.
//
// Run: bun test lib/pipeline/trim_regime_piecewise.test.ts
// Suite-debt re-pin (2026-12-20): capramp3d ac4187ab entry-ramp true-3D term (+0.0158/contour EM6.35 depth8; probe L40 22.991058@ac4187ab^ -> 23.006840@HEAD, cap_ramp_3d 8/0). Fresh-measured pins; decomposition comments predate ramp term.
import { describe, test, expect } from "bun:test";
import {
  estFinish,
  estPocket,
  estProfile,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import * as geometry from "../geometry/index.ts";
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
st._part_z_top = { P01: 100 };
const em16 = makeEndmill(1.6, st);
const em635 = makeEndmill(6.35, st);
const em127 = makeEndmill(12.7, st);

// Probe-measured knots (offsetLoopAll, census §0).
const SPIKE1_EVENTS: [number, number, number][] = [
  [1.034, 191.735, -45.481],
  [1.046, 192.295, 9.983],
  [1.194, 190.821, 8.704],
  [1.391, 189.107, 8.17],
  [2.381, 181.014, 8.006],
];
const SPIKE05_EVENTS: [number, number, number][] = [
  [0.5, 196.975, 55.354],
  [0.513, 196.283, 12.714],
  [0.525, 196.124, 9.894],
  [0.6, 195.382, 8.51],
  [0.8, 193.68, 8.08],
  [1.588, 187.317, 8.002],
];
const TAB_EVENTS: [number, number, number][] = [
  [4.998, 200.015, 2821.653],
  [5.011, 165.02, 26.864],
  [5.035, 164.353, 19.794],
  [5.06, 163.862, 16.306],
  [5.11, 163.053, 13.891],
  [5.159, 162.364, 12.346],
  [5.259, 161.139, 11.133],
  [5.358, 160.035, 10.3],
  [5.556, 157.991, 9.429],
  [5.953, 154.249, 8.908],
  [6.35, 150.713, 8.549],
  [7.144, 143.928, 8.325],
  [7.937, 137.319, 8.183],
  [9.525, 124.328, 8.078],
];
const DUMB_EVENTS: [number, number, number][] = [
  [4.998, 260.015, 4029.51],
  [5.011, 210.039, 59.863],
  [5.023, 209.297, 45.185],
  [5.048, 208.176, 34.909],
  [5.085, 206.877, 31.06],
  [5.11, 206.107, 27.782],
  [5.159, 204.729, 24.692],
  [5.259, 202.279, 22.265],
  [5.358, 200.07, 20.6],
  [5.556, 195.982, 19.242],
  [5.755, 192.163, 18.474],
  [5.953, 188.497, 17.817],
  [6.35, 181.427, 17.26],
  [6.747, 174.576, 16.935],
  [7.144, 167.855, 16.65],
  [7.937, 154.639, 16.367],
  [9.525, 128.656, 16.195],
  [11.112, 102.947, 16.119],
];

function tc(
  perim: number,
  shrink: number,
  collapse: number,
  events?: [number, number, number][],
): PlanInputLayer {
  return {
    layer: "P01__THROUGH_CUT",
    part: "P01",
    operation: "profile",
    start_depth: 0,
    cut_depth: 6,
    est: {
      perimeter_mm: perim,
      min_width_mm: 60,
      depth_mm: 6,
      shrink,
      loop_count: 1,
      loop_rings: [
        {
          perim_mm: perim,
          shrink,
          notches: [],
          collapse_mm: collapse,
          ...(events ? { trim_events: events } : {}),
        } as never,
      ],
    },
  };
}

describe("trim regime piecewise pricing", () => {
  test("spike w=1 EM6.35: finish/profile price the true contour, not linear", () => {
    // True contour 174.635 at d=3.175; true-form finish
    // 12.565 / profile 15.152 (finish_profile_trim pins);
    // linear prices 4.559 / 7.138 on base.
    const layer = tc(258.033, 64.131, 6.294, SPIKE1_EVENTS);
    expect(estFinish(layer, em635, st)).toBeCloseTo(12.565, 2);
    expect(estProfile(layer, em635, st)).toBeCloseTo(15.17, 2);
  });

  test("spike w=1 EM1.6 pre-trim: linear exactness unmoved", () => {
    const layer = tc(258.033, 64.131, 6.294, SPIKE1_EVENTS);
    expect(estFinish(layer, em16, st)).toBeCloseTo(53.986, 3);
    expect(estProfile(layer, em16, st)).toBeCloseTo(149.786, 3);
  });

  test("spike w=0.5 zero-crossing: piecewise beats Steiner over-price", () => {
    // True contour 174.604 at d=3.175, linear negative,
    // Steiner contour 239.059 prices finish 16.860 on base;
    // true-form finish is the spike1 true-form 12.565 (same
    // body contour within 0.03 mm).
    const layer = tc(259.008, 124.066, 14.862, SPIKE05_EVENTS);
    expect(estFinish(layer, em635, st)).toBeCloseTo(12.565, 2);
    expect(estFinish(tc(259.008, 124.066, 14.862), em635, st)).toBeCloseTo(16.86, 2);
  });

  test("thin tab EM12.7 other sign: jump drop prices true contour", () => {
    // True contour 150.713 at d=6.35; true-form finish
    // 10.971 / profile 13.557; linear 13.537 / 16.123.
    const layer = tc(240, 8, 5.023, TAB_EVENTS);
    expect(estFinish(layer, em127, st)).toBeCloseTo(10.971, 2);
    expect(estProfile(layer, em127, st)).toBeCloseTo(13.57, 2);
    // Pre-jump EM6.35 (d=3.175 < 4.998) stays linear-exact:
    // same price with and without the record.
    expect(estFinish(layer, em635, st)).toBeCloseTo(
      estFinish(tc(240, 8, 5.023), em635, st),
      9,
    );
  });

  test("dumbbell EM12.7 merged-lobe split prices true contour", () => {
    // P=300 S=8, true contour 181.427 at d=6.35 (two lobes),
    // linear 249.2. True-form via shrink (300-181.427)/6.35.
    const sTrue = (300 - 181.427) / 6.35;
    const layer = tc(300, 8, 15.023, DUMB_EVENTS);
    expect(estFinish(layer, em127, st)).toBeCloseTo(
      estFinish(tc(300, sTrue, 15.023), em127, st),
      2,
    );
    expect(estFinish(layer, em127, st)).toBeLessThan(
      estFinish(tc(300, 8, 15.023), em127, st) - 2,
    );
  });

  test("merged spike+rect: per-loop events sum to true contours", () => {
    const merged: PlanInputLayer = {
      layer: "P01__THROUGH_CUT",
      part: "P01",
      operation: "profile",
      start_depth: 0,
      cut_depth: 6,
      est: {
        perimeter_mm: 458.033,
        min_width_mm: 40,
        depth_mm: 6,
        shrink: 72.131,
        loop_count: 2,
        loop_rings: [
          {
            perim_mm: 258.033,
            shrink: 64.131,
            notches: [],
            collapse_mm: 6.294,
            trim_events: SPIKE1_EVENTS,
          } as never,
          { perim_mm: 200, shrink: 8, notches: [], collapse_mm: 20.025 },
        ],
      },
    };
    // True-form merged pins: finish 25.129 / profile 30.342;
    // linear 17.122 / 22.328 on base.
    expect(estFinish(merged, em635, st)).toBeCloseTo(25.129, 2);
    expect(estProfile(merged, em635, st)).toBeCloseTo(30.38, 2);
  });

  test("child contour with events prices true; absent field unchanged", () => {
    const pocket = (events?: [number, number, number][]): PlanInputLayer => ({
      layer: "P01__POCKET",
      part: "P01",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 6,
      est: {
        area_mm2: 2400,
        perimeter_mm: 200,
        min_width_mm: 40,
        depth_mm: 6,
        shrink: 8,
        loop_count: 1,
        notches: [],
        child_outers: [
          {
            bbox_mm: [0, 0, 60, 70],
            perimeter_mm: 258.033,
            shrink: 64.131,
            start_mm: [60, 35],
            collapse_mm: 6.294,
            ...(events ? { trim_events: events } : {}),
          } as never,
        ],
      },
    });
    // Child true-form finish 25.129; linear 17.122 on base.
    expect(estFinish(pocket(SPIKE1_EVENTS), em635, st)).toBeCloseTo(25.129, 2);
    expect(estFinish(pocket(), em635, st)).toBeCloseTo(17.122, 3);
  });

  test("pocket spike EM6.35: piecewise closes most of the pocket gap", () => {
    const pocket = (events?: [number, number, number][]): PlanInputLayer => ({
      layer: "P01__POCKET",
      part: "P01",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 6,
      est: {
        area_mm2: 2430,
        perimeter_mm: 258.033,
        min_width_mm: 40,
        depth_mm: 6,
        shrink: 64.131,
        loop_count: 1,
        bbox_mm: [0, 0, 60, 70],
        notches: [],
        loop_rings: [
          {
            perim_mm: 258.033,
            shrink: 64.131,
            notches: [],
            collapse_mm: 6.294,
            start_mm: [0, 0],
            ...(events ? { trim_events: events } : {}),
          } as never,
        ],
      },
    });
    const lin = estPocket(pocket(), em635, st);
    const pw = estPocket(pocket(SPIKE1_EVENTS), em635, st);
    // Ring march contours are ~120 mm/ring longer post-trim;
    // the piecewise price must move materially toward the
    // flown traversal, never down.
    expect(pw).toBeGreaterThan(lin + 3.5); // stacked measured pw 13.537 vs lin 9.529
  });

  test("hostile trim fields fall back to today's price", () => {
    const base = estFinish(tc(258.033, 64.131, 6.294), em635, st);
    const hostiles: unknown[] = [
      [[-1, 100, 8]],
      [[1, NaN, 8]],
      [[1, 100, Infinity]],
      [[1, 1e9, 8]],
      [[2, 100, 8], [1, 90, 8]], // unsorted
      [[1, 100, 8], [2, 500, 8]], // contour grows past perim
      "bogus",
      [[1, 100]],
      [],
    ];
    for (const h of hostiles) {
      const layer = tc(258.033, 64.131, 6.294, h as never);
      expect(estFinish(layer, em635, st)).toBeCloseTo(base, 9);
      expect(estProfile(layer, em635, st)).toBeCloseTo(
        estProfile(tc(258.033, 64.131, 6.294), em635, st),
        9,
      );
    }
  });

  test("classifier measurement: loopTrimEvents fires only on trim shapes", () => {
    const loopTrimEvents = (geometry as Record<string, unknown>)[
      "loopTrimEvents"
    ] as
      | ((loop: unknown, perim: number, shrink: number) => [number, number, number][] | null)
      | undefined;
    expect(typeof loopTrimEvents).toBe("function");
    const mk = (pts: [number, number][]) => ({
      layer: "",
      closed: true,
      segs: pts.map(([x, y], i) => ({
        kind: "line",
        p1: { x, y },
        p2: { x: pts[(i + 1) % pts.length]![0], y: pts[(i + 1) % pts.length]![1] },
      })),
    });
    const spike = mk([[0, 0], [60, 0], [60, 40], [31, 40], [30, 70], [29, 40], [0, 40]]);
    const ev = loopTrimEvents!(spike, 258.033, 64.131);
    expect(ev).not.toBeNull();
    expect(ev![0]![0]).toBeCloseTo(1.034, 1);
    const rect = mk([[0, 0], [60, 0], [60, 40], [0, 40]]);
    expect(loopTrimEvents!(rect, 200, 8)).toBeNull();
    const tri = mk([[0, 0], [10, 0], [5, 100]]);
    expect(loopTrimEvents!(tri, 210.25, 44.205)).toBeNull();
    const tab = mk([[0, 0], [60, 0], [60, 40], [35, 40], [35, 60], [25, 60], [25, 40], [0, 40]]);
    const tev = loopTrimEvents!(tab, 240, 8);
    expect(tev).not.toBeNull();
    // The jump: consecutive events near d=5 drop ~35 mm.
    const drop = Math.max(
      ...tev!.slice(1).map((e, i) => tev![i]![1] - e[1]),
    );
    expect(drop).toBeGreaterThan(30);
  }, 30000);
});
