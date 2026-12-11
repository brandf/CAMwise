// estProfile flat/entry/tab bundle for a collapse-proven
// vanishing wire (profilehelicalvanish §4.2,
// v426profilevanishbundle). The helical slice removes the
// later-level hypot delta for a wire proven vanishing
// (0 <= collapse_mm <= wallOff AND 0 < min_width_mm <
// 2*wallOff, complete consistent loop_rings + loops[]);
// the flat bundle still prices it whole at base 19d97c2:
// contourPerim levels + bottom traversal, entry plunges,
// rapids (vertical + start path), tab verticals, and the
// multi-loop bottom reposition. Measured (EM6.35 feed 30
// plunge 10 depth 6, vanishing rect-6x20-form wire perim 52
// shrink 8 contour_i 26.6 min_width 6 beside a flown
// contour-190 wire): base 27.766458 for collapse 0 / 3.026
// / 3.175 / 3.176 / 9999 / NaN alike — collapse ignored.
// The bundle over-price is 6.930 s (contour 26.6*3/30 =
// 2.660, plunge 1.250, rapids vertical 0.380, bottom
// reposition 2.640); all-vanishing over-prices 16.420,
// single-loop 4.490, starts 100 mm apart 16.930 (the path/
// ret to the vanishing start prices too). The generator
// flies none of it (offsetLoopAll recovers no lobe: no
// wallOff disc fits the bbox, min_width < 2*wallOff).
//
// Fix form: the same collapse+min-width proof drops the
// wire from every flat/entry/tab term — effective contour
// (merged form's own share: linear contour_i, Steiner
// share under the Steiner fallback), effective loop count
// for plunges/rapids/tab distribution/bottom reposition,
// and the start path/ret recomputed over flying starts
// only. The helical delta is NOT touched here (the helical
// slice owns it; composition leaves exactly that delta,
// pinned below as the residual over the flown-only
// reference). Pinch-form wires without min-width proof and
// the sliver band (wallOff, wallOff+~0.03] stay priced;
// hostile/absent/inconsistent records price byte-identical
// to the collapse-9999 control. Stored bench jobs carry no
// loop_rings, so the five-job replan cannot move.
//
// Run: bun test lib/pipeline/profile_vanish_bundle.test.ts
import { describe, test, expect } from "bun:test";
import {
  estProfile,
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
  tabs: { count: 4, enabled: false, length_mm: 5, thickness_mm: 1 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const stOff = toolplanSettings(CFG);
stOff._part_z_top = {};
const stTabs = toolplanSettings({
  ...CFG,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 1 },
});
stTabs._part_z_top = {};
// EM6.35: feed 30, plunge 10, stepdown 3, wallOff 3.175.
const tool = makeEndmill(6.35, stOff);

// Vanishing wire: perim 52, shrink 8, contour_i 26.6,
// min_width 6. Flown wire: perim 215.4, shrink 8,
// contour_i 190, min_width 20.
const ABSENT = Symbol("absent");
const ring = (perim_mm: number, shrink: number, collapse_mm: unknown = 9999) =>
  (collapse_mm === ABSENT
    ? { perim_mm, shrink, notches: [] }
    : { perim_mm, shrink, notches: [], collapse_mm }) as never;
const loop = (perimeter_mm: number, min_width_mm: unknown, start_mm: unknown = [0, 0]) =>
  (min_width_mm === ABSENT
    ? { perimeter_mm, start_mm }
    : { perimeter_mm, min_width_mm, start_mm }) as never;

function layer(name: string, est: PlanInputLayer["est"], depth = 6): PlanInputLayer {
  return {
    layer: name,
    operation: "profile",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: { depth_mm: depth, ...est },
  };
}

const partialEst = (collapse: unknown, mw: unknown = 6, vanishStart: unknown = [0, 0], flownStart: unknown = [0, 0]) => ({
  // (mw/collapse ABSENT sentinel: explicit undefined would
  // hit the default parameter and never reach the estimator)
  perimeter_mm: 267.4,
  loop_count: 2,
  shrink: 16,
  loop_rings: [ring(52, 8, collapse), ring(215.4, 8)],
  loops: [loop(52, mw, vanishStart), loop(215.4, 20, flownStart)],
});
const flownOnly = (depth = 6, st = stOff, overcut = 0, allowance = 0) =>
  estProfile(
    layer("THROUGH_CUT", {
      perimeter_mm: 215.4,
      loop_count: 1,
      shrink: 8,
      loop_rings: [ring(215.4, 8)],
      loops: [loop(215.4, 20)],
    }, depth),
    tool, st, overcut, allowance,
  );
// The helical delta this slice deliberately leaves for the
// helical slice: one later level at depth 6, drop 3.
const helicalDelta = (contour: number, laterLevels = 1) =>
  (laterLevels * (Math.hypot(contour, 3) - contour)) / 30;

describe("estProfile: vanishing wire drops the flat/entry/tab bundle", () => {
  test("partial: collapse 0/3.026/exact wallOff prices flown bundle + helical residual only", () => {
    const control = estProfile(layer("THROUGH_CUT", partialEst(9999)), tool, stOff);
    for (const c of [0, 3.026, 3.175]) {
      const got = estProfile(layer("THROUGH_CUT", partialEst(c)), tool, stOff);
      expect(got).toBeCloseTo(flownOnly() + helicalDelta(26.6), 9);
      expect(control - got).toBeCloseTo(6.93, 6);
    }
  });

  test("starts apart: path/ret to the vanishing start drops too", () => {
    const got = estProfile(
      layer("THROUGH_CUT", partialEst(3.026, 6, [0, 0], [100, 0])), tool, stOff,
    );
    expect(got).toBeCloseTo(flownOnly() + helicalDelta(26.6), 9);
  });

  test("three loops: one vanishing, two flying price the two-flying bundle exactly", () => {
    const est = {
      perimeter_mm: 482.8,
      loop_count: 3,
      shrink: 24,
      loop_rings: [ring(52, 8, 3.026), ring(215.4, 8), ring(215.4, 8)],
      loops: [loop(52, 6, [0, 0]), loop(215.4, 20, [100, 0]), loop(215.4, 20, [100, 100])],
    };
    const ref = estProfile(
      layer("THROUGH_CUT", {
        perimeter_mm: 430.8,
        loop_count: 2,
        shrink: 16,
        loop_rings: [ring(215.4, 8), ring(215.4, 8)],
        loops: [loop(215.4, 20, [100, 0]), loop(215.4, 20, [100, 100])],
      }),
      tool, stOff,
    );
    expect(estProfile(layer("THROUGH_CUT", est), tool, stOff))
      .toBeCloseTo(ref + helicalDelta(26.6), 9);
  });

  test("all-vanishing and single-loop: bundle zero, helical residual only", () => {
    const all = estProfile(
      layer("THROUGH_CUT", {
        perimeter_mm: 104,
        loop_count: 2,
        shrink: 16,
        loop_rings: [ring(52, 8, 3.026), ring(52, 8, 0)],
        loops: [loop(52, 6), loop(52, 6, [50, 0])],
      }),
      tool, stOff,
    );
    expect(all).toBeCloseTo(2 * helicalDelta(26.6), 9);
    const single = estProfile(
      layer("THROUGH_CUT", {
        perimeter_mm: 52,
        loop_count: 1,
        shrink: 8,
        loop_rings: [ring(52, 8, 3.026)],
        loops: [loop(52, 6)],
      }),
      tool, stOff,
    );
    expect(single).toBeCloseTo(helicalDelta(26.6), 9);
  });

  test("tabbed: tabs redistribute over flying loops as generated", () => {
    const got = estProfile(layer("THROUGH_CUT", partialEst(3.026), 10), tool, stTabs);
    // Depth 10, tab 1: 3 rough levels, 2 later levels.
    expect(got).toBeCloseTo(flownOnly(10, stTabs) + helicalDelta(26.6, 2), 9);
  });

  test("contour_i <= 0 vanishing wire: exactly the flown bundle (helical already skipped)", () => {
    const got = estProfile(
      layer("THROUGH_CUT", {
        perimeter_mm: 235.4,
        loop_count: 2,
        shrink: 16,
        loop_rings: [ring(20, 8, 3.026), ring(215.4, 8)],
        loops: [loop(20, 6), loop(215.4, 20)],
      }),
      tool, stOff,
    );
    expect(got).toBeCloseTo(flownOnly(), 9);
  });

  test("allowance pushes to vanishing, overcut pulls back to priced", () => {
    // Allowance 0.5: wallOff 3.675, collapse 3.5, min_width 7
    // < 7.35 vanishes; contour_i 52 - 8*3.675 = 22.6.
    const got = estProfile(
      layer("THROUGH_CUT", partialEst(3.5, 7)), tool, stOff, 0, 0.5,
    );
    expect(got).toBeCloseTo(flownOnly(6, stOff, 0, 0.5) + helicalDelta(22.6), 9);
    // Overcut 0.5: wallOff 2.665 < collapse 3.026, priced
    // byte-identical to the control.
    const over = estProfile(layer("THROUGH_CUT", partialEst(3.026)), tool, stOff, 0.5, 0);
    const overControl = estProfile(layer("THROUGH_CUT", partialEst(9999)), tool, stOff, 0.5, 0);
    expect(over).toBe(overControl);
  });

  test("controls stay priced byte-identical: sliver, pinch, hostile, inconsistent, outer", () => {
    const control = estProfile(layer("THROUGH_CUT", partialEst(9999)), tool, stOff);
    // Sliver band (wallOff, wallOff+~0.03] and beyond.
    for (const c of [3.176, 3.205]) {
      expect(estProfile(layer("THROUGH_CUT", partialEst(c)), tool, stOff)).toBe(control);
    }
    // Pinch form without min-width proof; min_width exactly
    // 2*wallOff is not proof.
    for (const mw of [20, 6.35]) {
      expect(estProfile(layer("THROUGH_CUT", partialEst(3.026, mw)), tool, stOff)).toBe(control);
    }
    // Hostile collapse / min_width values never invent a skip.
    for (const c of [NaN, -1, 1e308, "3", null, ABSENT]) {
      expect(estProfile(layer("THROUGH_CUT", partialEst(c)), tool, stOff)).toBe(control);
    }
    for (const mw of [NaN, -6, 0, 1e308, "6", null, ABSENT]) {
      expect(estProfile(layer("THROUGH_CUT", partialEst(3.026, mw)), tool, stOff)).toBe(control);
    }
    // Malformed notches on the vanishing record.
    const badNotch = partialEst(3.026);
    (badNotch.loop_rings[0] as { notches: unknown }).notches = [{ width_mm: NaN, mouth_mm: 1 }];
    expect(estProfile(layer("THROUGH_CUT", badNotch), tool, stOff)).toBe(control);
    // Rings-only and loops-only bundles price as today.
    const ringsOnly = { ...partialEst(3.026), loops: undefined };
    const ringsOnlyControl = { ...partialEst(9999), loops: undefined };
    expect(estProfile(layer("THROUGH_CUT", ringsOnly), tool, stOff))
      .toBe(estProfile(layer("THROUGH_CUT", ringsOnlyControl), tool, stOff));
    const loopsOnly = { ...partialEst(3.026), loop_rings: undefined };
    const loopsOnlyControl = { ...partialEst(9999), loop_rings: undefined };
    expect(estProfile(layer("THROUGH_CUT", loopsOnly), tool, stOff))
      .toBe(estProfile(layer("THROUGH_CUT", loopsOnlyControl), tool, stOff));
    // Inconsistent sums and positional swap are not this
    // layer's records.
    const inconsistent = {
      ...partialEst(3.026),
      loop_rings: [ring(60, 8, 3.026), ring(215.4, 8)],
    };
    const inconsistentControl = {
      ...partialEst(9999),
      loop_rings: [ring(60, 8, 9999), ring(215.4, 8)],
    };
    expect(estProfile(layer("THROUGH_CUT", inconsistent), tool, stOff))
      .toBe(estProfile(layer("THROUGH_CUT", inconsistentControl), tool, stOff));
    const swapped = {
      ...partialEst(3.026),
      loops: [loop(215.4, 20), loop(52, 6)],
    };
    const swappedControl = {
      ...partialEst(9999),
      loops: [loop(215.4, 20), loop(52, 6)],
    };
    expect(estProfile(layer("THROUGH_CUT", swapped), tool, stOff))
      .toBe(estProfile(layer("THROUGH_CUT", swappedControl), tool, stOff));
    // Outer profiles never vanish inward.
    const outer = estProfile(layer("PROFILE_THRU", partialEst(3.026)), tool, stOff);
    const outerControl = estProfile(layer("PROFILE_THRU", partialEst(9999)), tool, stOff);
    expect(outer).toBe(outerControl);
  });
});
