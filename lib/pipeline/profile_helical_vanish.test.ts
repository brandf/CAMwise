// estProfile helical delta prices a vanishing through-cut
// wire (helicalvanishpartial §4.2, v426profilehelicalvanish).
//
// The later-level helical term drops contour_i <= 0 only. A
// narrow wire whose inward offset vanishes (rect 6x20 at
// EM6.35: perim 52, shrink 8, contour_i 26.6 > 0, collapse
// 3.026 <= toolR 3.175) still prices hypot(26.6, drop) -
// 26.6 per later level — 0.005621 s at depth 6 (one later
// level, drop 3, feed 30), measured fresh on base 19d97c2
// (battery §0: the partial price 37.766411 is identical for
// collapse 0 / 3.026 / 3.175 / 3.176 / 9999 / NaN / -1 /
// absent — collapse ignored entirely).
//
// Collapse alone is NOT the proof in profile, unlike the
// pocket/estFinish form: buildProfile flies offsetLoopAll,
// which recovers lobes where the whole-loop offsetLoop the
// collapse bisection reads has already failed. Measured
// first-hand (battery §0): a notched 40x20 (2 mm slot,
// collapse 2.501 <= toolR) flies 2 lobes at wallOff 3.175;
// kookabus P03's THROUGH_CUT wire (collapse 0.201) flies 1
// lobe at EM1.59 wallOff 0.794; a dogbone (collapse 0.408)
// flies 2 lobes at d 1.9. The sound proof is the
// generator's own tool_too_large branch: collapse <=
// wallOff AND the wire's bbox min dimension (loops[]
// min_width_mm, classifier-emitted per wire in the same
// order as loop_rings) under 2*wallOff — no wallOff disc
// fits the bbox, so offsetLoopAll has no lobe to recover.
// Kookabus P02 loop 2 is the real instance at EM1.59
// (collapse 0.019, minDim 1.438 < 1.5875, lobes 0); its
// three sibling wires also fly no lobe at EM1.59 but their
// minDims (2.078/4.049/2.067) prove nothing — priced,
// err-toward-charging. Profile has no filled-notch
// analogue (fillNarrowSlots is pocket-only); lobe recovery
// is the analogue, and the min-width conjunct is its guard.
//
// Fix form (estimator only, helical term only): on a
// through-cut with complete, consistent loop_rings AND
// loops[] (length == loop_count, perim/shrink sums within
// 3 dp tol — the existing guard, widened to single-loop
// for the vanishing read only), a wire with well-formed
// notches, 0 <= collapse_mm <= wallOff, and
// 0 < min_width_mm < 2*wallOff contributes no helical
// delta, whatever contour_i reads. wallOff is the
// generator's inward offset (toolR + allowance - overcut -
// centreline nudge), so overcut pulls a wire back to
// priced and allowance pushes it to vanishing exactly as
// flown. The sliver band collapse in (wallOff, wallOff +
// ~0.03] stays priced (v426steinersliver decision).
// Absent/NaN/negative/huge/non-number collapse or
// min_width, malformed notches, inconsistent records,
// loops[]-only / rings-only bundles, and outer profiles
// price as today, byte-identical. Composed with
// v426profilevanishbundle on the cohort-C stack, the same
// proof also drops the flat/entry/tab bundle, so the
// composed pins below read the flown-only bundle exactly
// (all-vanishing zero), re-measured fresh on the stacked
// tree.
//
// Run: bun test lib/pipeline/profile_helical_vanish.test.ts
import { describe, test, expect } from "bun:test";
import {
  estProfile,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";
import { loopCollapseMm, offsetLoopAll } from "../geometry/offset.ts";
import { loopPoints, type Loop, type Pt } from "../geometry/loops.ts";

const CFG: ToolplanConfig = {
  feed_mm_s: null,
  finish_allowance_mm: 0.5,
  finish_corners: true,
  max_corner_radius_mm: null,
  max_plans: 3,
  plunge_mm_s: null,
  spindle_rpm: 20000,
  standard_endmills_in: [0.25],
  standard_endmills_mm: [1],
  stepdown_mm: 3,
  stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: false, length_mm: 5, thickness_mm: 1 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);
st._part_z_top = {};
const stTabs = toolplanSettings({
  ...CFG,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 1 },
});
stTabs._part_z_top = {};
// EM6.35: feed 30, stepdown 3, toolR 3.175.
// EM1.59: feed 8, stepdown 0.79375, toolR 0.79375.
const tool = makeEndmill(6.35, st);
const tool159 = makeEndmill(1.5875, st);

const ring = (perim_mm: number, shrink: number, collapse_mm: unknown = 9999, notches: unknown = []) =>
  ({ perim_mm, shrink, notches, collapse_mm }) as NonNullable<PlanInputLayer["est"]["loop_rings"]>[number];
const wire = (perimeter_mm: number, min_width_mm: unknown, x = 0) =>
  ({ min_width_mm, perimeter_mm, start_mm: [x, 0] }) as NonNullable<PlanInputLayer["est"]["loops"]>[number];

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

// Partial: vanishing rect 6x20 (perim 52, shrink 8, contour
// 26.6, min_width 6) beside a flown contour-190 wire
// (perim 215.4, shrink 8). Depth 6: one later level, drop 3.
const partial = (collapse: unknown, minWidth: unknown = 6) => ({
  perimeter_mm: 267.4,
  loop_count: 2,
  shrink: 16,
  loops: [wire(52, minWidth), wire(215.4, 50, 100)],
  loop_rings: [ring(52, 8, collapse), ring(215.4, 8)],
});
const DELTA = (Math.hypot(26.6, 3) - 26.6) / 30; // 0.005621
// Flown-only reference: the contour-190 wire alone at its
// start (x=100), as the composed bundle+helical proof
// prices the partial form.
const flownOnly = (depth = 6, stx = st, overcut = 0, allowance = 0) =>
  estProfile(
    layer("THROUGH_CUT", {
      perimeter_mm: 215.4, loop_count: 1, shrink: 8,
      loops: [wire(215.4, 50, 100)],
      loop_rings: [ring(215.4, 8)],
    }, depth),
    tool, stx, overcut, allowance,
  );

describe("generator proof: collapse + min-width, not collapse alone", () => {
  const poly = (pts: Pt[]): Loop => ({
    layer: "",
    closed: true,
    segs: pts.map((p, i) => ({ kind: "line" as const, p1: p, p2: pts[(i + 1) % pts.length]! })),
  });
  test("rect 6x20 vanishes at wallOff; notched 40x20 recovers lobes", () => {
    const rect = poly([{ x: 0, y: 0 }, { x: 6, y: 0 }, { x: 6, y: 20 }, { x: 0, y: 20 }]);
    expect(Math.ceil(loopCollapseMm(rect, loopPoints(rect)) * 1000) / 1000).toBe(3.026);
    expect(offsetLoopAll(rect, -3.175)).toEqual([]);
    // Slot 2 wide, 15 deep: collapse 2.501 <= toolR, but the
    // two side lobes fly — collapse alone would skip a cut.
    const notched = poly([
      { x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 20 }, { x: 21, y: 20 },
      { x: 21, y: 5 }, { x: 19, y: 5 }, { x: 19, y: 20 }, { x: 0, y: 20 },
    ]);
    expect(Math.ceil(loopCollapseMm(notched, loopPoints(notched)) * 1000) / 1000).toBe(2.501);
    expect(offsetLoopAll(notched, -3.175)).toHaveLength(2);
  });
});

describe("estProfile: vanishing through-cut wire prices no helical delta", () => {
  test("partial: collapse 3.026 / exact toolR / 0 drop the delta", () => {
    const control = estProfile(layer("THROUGH_CUT", partial(9999)), tool, st);
    for (const c of [3.026, 3.175, 0]) {
      // Bundle + helical both drop: flown-only exactly
      // (control - 16.930 bundle/path - DELTA).
      expect(estProfile(layer("THROUGH_CUT", partial(c)), tool, st)).toBeCloseTo(flownOnly(), 9);
      expect(control - flownOnly()).toBeCloseTo(16.93 + DELTA + 0.015782, 6); // +capramp3d phantom ramp in control
    }
    expect(DELTA).toBeCloseTo(0.005621, 6);
  });

  test("all-vanishing and single-loop forms drop every delta", () => {
    const all = (c: unknown) => ({
      perimeter_mm: 104, loop_count: 2, shrink: 16,
      loops: [wire(52, 6), wire(52, 6, 100)],
      loop_rings: [ring(52, 8, c), ring(52, 8, c)],
    });
    expect(estProfile(layer("THROUGH_CUT", all(3.026)), tool, st)).toBe(0);
    const single = (c: unknown) => ({
      perimeter_mm: 52, loop_count: 1, shrink: 8,
      loops: [wire(52, 6)],
      loop_rings: [ring(52, 8, c)],
    });
    expect(estProfile(layer("THROUGH_CUT", single(3.026)), tool, st)).toBe(0);
  });

  test("EM1.59 small wire: collapse 0.776 / exact toolR drop the delta", () => {
    // Wire perim 27 shrink 8 contour 20.65 min_width 1.5
    // beside perim 63 contour 56.65; depth 1.5875, one later
    // level, drop = stepdown.
    const small = (c: unknown) => ({
      perimeter_mm: 90, loop_count: 2, shrink: 16,
      loops: [wire(27, 1.5), wire(63, 20, 100)],
      loop_rings: [ring(27, 8, c), ring(63, 8)],
    });
    const drop = 1.5875 - tool159.stepdown_mm; // partial last level
    const delta = (Math.hypot(20.65, drop) - 20.65) / tool159.feed_mm_s;
    const flownSmall = estProfile(
      layer("THROUGH_CUT", {
        perimeter_mm: 63, loop_count: 1, shrink: 8,
        loops: [wire(63, 20, 100)],
        loop_rings: [ring(63, 8)],
      }, 1.5875),
      tool159, st,
    );
    for (const c of [0.776, 0.79375]) {
      expect(estProfile(layer("THROUGH_CUT", small(c), 1.5875), tool159, st))
        .toBeCloseTo(flownSmall, 9);
    }
    expect(delta).toBeCloseTo(0.001905, 6);
  });

  test("tabbed composition: delta drops per later level, tab terms unmoved", () => {
    // Depth 10, tab 1: rough depth 9, levels 3, drops 3+3.
    expect(estProfile(layer("THROUGH_CUT", partial(3.026), 10), tool, stTabs))
      .toBeCloseTo(flownOnly(10, stTabs), 9);
  });

  test("wallOff is the threshold: overcut re-prices, allowance vanishes", () => {
    // Overcut 0.5: wallOff 2.665 < collapse 3.026 and
    // min_width 6 >= 2*wallOff — the offset forms, priced.
    expect(estProfile(layer("THROUGH_CUT", partial(3.026)), tool, st, 0.5))
      .toBe(estProfile(layer("THROUGH_CUT", partial(9999)), tool, st, 0.5));
    // Allowance 0.5: wallOff 3.675, contour_i 22.6.
    expect(estProfile(layer("THROUGH_CUT", partial(3.026)), tool, st, 0, 0.5))
      .toBeCloseTo(flownOnly(6, st, 0, 0.5), 9);
  });

  test("controls price as today, byte-identical", () => {
    const control = estProfile(layer("THROUGH_CUT", partial(9999)), tool, st);
    // Sliver band (steinersliver decision) and hostile collapse.
    for (const c of [3.176, 3.205, NaN, -1, 1e308, "3", null, undefined]) {
      expect(estProfile(layer("THROUGH_CUT", partial(c)), tool, st)).toBe(control);
    }
    // Lobe-recovery form: collapse 2.501 but min_width 20 —
    // the notched wire flies lobes, priced.
    expect(estProfile(layer("THROUGH_CUT", partial(2.501, 20)), tool, st)).toBe(control);
    // Hostile / absent min_width: no proof, priced.
    for (const w of [NaN, -6, 0, 1e308, "6", null]) {
      expect(estProfile(layer("THROUGH_CUT", partial(3.026, w)), tool, st)).toBe(control);
    }
    const noWidth = {
      ...partial(3.026),
      loops: [
        { perimeter_mm: 52, start_mm: [0, 0] },
        wire(215.4, 50, 100),
      ] as PlanInputLayer["est"]["loops"],
    };
    expect(estProfile(layer("THROUGH_CUT", noWidth), tool, st)).toBe(control);
    // Malformed notches: record untrusted, priced.
    const badNotches = {
      ...partial(3.026),
      loop_rings: [ring(52, 8, 3.026, null), ring(215.4, 8)],
    };
    expect(estProfile(layer("THROUGH_CUT", badNotches), tool, st)).toBe(control);
    // Rings-only (no loops[]): no min-width proof, priced —
    // against its own no-loops control (rapids differ).
    const ringsOnly = (c: unknown) => ({
      perimeter_mm: 267.4, loop_count: 2, shrink: 16,
      loop_rings: [ring(52, 8, c), ring(215.4, 8)],
    });
    expect(estProfile(layer("THROUGH_CUT", ringsOnly(3.026)), tool, st))
      .toBe(estProfile(layer("THROUGH_CUT", ringsOnly(9999)), tool, st));
    // Loops-only (no collapse signal): priced.
    const { loop_rings: _drop, ...loopsOnly } = partial(3.026);
    expect(estProfile(layer("THROUGH_CUT", loopsOnly), tool, st)).toBe(control);
    // Inconsistent rings (perim-sum mismatch): even split, priced.
    const inconsistent = {
      ...partial(3.026),
      loop_rings: [ring(52, 8, 3.026), ring(200, 8)],
    };
    expect(estProfile(layer("THROUGH_CUT", inconsistent), tool, st))
      .toBe(estProfile(layer("THROUGH_CUT", { ...inconsistent, loop_rings: [ring(52, 8, 9999), ring(200, 8)] }), tool, st));
    // Positional mismatch: loops[] swapped against rings —
    // the narrow min_width must not pair with the other
    // wire's collapse, priced.
    const swapped = {
      ...partial(3.026),
      loops: [wire(215.4, 50), wire(52, 6, 100)],
    };
    expect(estProfile(layer("THROUGH_CUT", swapped), tool, st))
      .toBe(estProfile(layer("THROUGH_CUT", { ...swapped, loop_rings: [ring(52, 8, 9999), ring(215.4, 8)] }), tool, st));
    // Outer profile: inward collapse is irrelevant, priced.
    expect(estProfile(layer("PROFILE_THRU", partial(3.026)), tool, st))
      .toBe(estProfile(layer("PROFILE_THRU", partial(9999)), tool, st));
    // contour_i <= 0 vanishing wire: bundle drops too
    // (composed), pricing the flown wire alone; the
    // unproven form keeps the whole bundle.
    const dead = (c: unknown) => ({
      perimeter_mm: 250.8, loop_count: 2, shrink: 16,
      loops: [wire(20.4, 5), wire(230.4, 50, 100)],
      loop_rings: [ring(20.4, 8, c), ring(230.4, 8)],
    });
    const flownDead = estProfile(
      layer("THROUGH_CUT", {
        perimeter_mm: 230.4, loop_count: 1, shrink: 8,
        loops: [wire(230.4, 50, 100)],
        loop_rings: [ring(230.4, 8)],
      }),
      tool, st,
    );
    expect(estProfile(layer("THROUGH_CUT", dead(1)), tool, st))
      .toBeCloseTo(flownDead, 9);
    expect(estProfile(layer("THROUGH_CUT", dead(9999)), tool, st))
      .toBeGreaterThan(flownDead);
  });
});
