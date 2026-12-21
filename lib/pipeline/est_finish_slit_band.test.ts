// Slit-band guard (loopsminwidthpartial §4.1 /
// loopsminwidthvanish §4.2, v426slitbandguard).
//
// Census (battery §0, base fbc6db86, EM6.35 feed 30
// plunge 10): a rect 14xw wire offset at -3.175 flies
// no lobe for w <= 6.329, a degenerate slit lobe
// (perim 15.340/15.320/15.302 at w 6.33/6.34/6.349,
// linear share perim-8*wallOff within 0.08 of flown),
// nothing at exact w = 6.35, and a normal lobe above.
// Producer collapse_mm for the slit rect reads
// 3.191/3.196/3.200 — above wallOff, so every
// collapse <= wallOff proof already stands it; the
// proposed unscoped guard (collapse > wallOff-0.01
// stands) would phantom-price producer vanishing
// rects w 6.28-6.30 (collapse 3.166-3.176, no lobe).
// The over-zero that remains is the corroborated
// hand/inconsistent form: collapse in
// (wallOff-0.01, wallOff] beside a loops[] min_width
// in the slit band (2*wallOff-0.021, 2*wallOff) —
// geometry flies the slit, but estFinish's vanishing
// maps (flat/entry + helical) drop the loop whole:
// slit 14x6.34 (perim 40.68, contour 15.28) beside a
// 14.7x8 survivor (perim 45.4, contour 20) prices
// 2.344689 (survivor-only) vs 4.388941 standing.
// estProfile already stands the slit partial at its
// linear share on base (7.212 tabbed) — pinned as a
// control; the partial/vanish composition proofs
// must carry the same veto (battery §4).
//
// Fix form: slit-band veto in estFinish's two
// vanishing maps — collapse in (toolR-0.01, toolR]
// does not prove vanishing when a complete,
// perim-matched loops[] record puts that loop's
// min_width in (2*toolR-0.021, 2*toolR). Equality
// min_width == 2*toolR still drops (exact
// degeneracy flies nothing); absent/hostile/
// mismatched loops records veto nothing.
//
// Run: bun test lib/pipeline/est_finish_slit_band.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFinish,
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
const st = toolplanSettings(CFG);
st._part_z_top = {};
const stTabs = toolplanSettings({
  ...CFG,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 1 },
});
stTabs._part_z_top = {};
const tool = makeEndmill(6.35, st); // feed 30, plunge 10, toolR 3.175
const tool159 = makeEndmill(1.5875, st);

const ring = (perim_mm: number, shrink: number, collapse_mm: number) => ({
  perim_mm,
  shrink,
  notches: [],
  collapse_mm,
});
const loopRec = (perimeter_mm: number, min_width_mm: number, x = 0) => ({
  perimeter_mm,
  min_width_mm,
  start_mm: [x, 0] as [number, number],
});

function tc(est: PlanInputLayer["est"], depth = 8): PlanInputLayer {
  return {
    layer: "THROUGH_CUT",
    operation: "profile",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: { depth_mm: depth, ...est },
  };
}

// Slit 14x6.34 (perim 40.68, contour 15.28) + survivor
// 14.7x8 (perim 45.4, contour 20), depth 8.
const slitEst = (collapse: number, minWidth: number) => ({
  perimeter_mm: 86.08,
  loop_count: 2,
  shrink: 16,
  loop_rings: [ring(40.68, 8, collapse), ring(45.4, 8, 4.026)],
  loops: [loopRec(40.68, minWidth), loopRec(45.4, 8, 20)],
});
// Standing: flat 35.28 + helical hypot(15.28,8)+hypot(20,8)
// at feed 30, two entry bundles 1.92.
const STANDING =
  (35.28 + Math.hypot(15.28, 8) + Math.hypot(20, 8)) / 30 + 1.92;
const DROPPED = 2.344689; // survivor-only, census pin

describe("estFinish: slit-band collapse does not prove vanishing", () => {
  test("collapse in (toolR-0.01, toolR] + slit min_width stands", () => {
    for (const collapse of [3.166, 3.17, 3.175]) {
      expect(estFinish(tc(slitEst(collapse, 6.34)), tool, st)).toBeCloseTo(
        STANDING,
        6,
      );
    }
    for (const minWidth of [6.33, 6.34, 6.349]) {
      expect(estFinish(tc(slitEst(3.17, minWidth)), tool, st)).toBeCloseTo(
        STANDING,
        6,
      );
    }
  });

  test("single-loop slit finish stands, not zero", () => {
    const got = estFinish(
      tc({
        perimeter_mm: 40.68,
        loop_count: 1,
        shrink: 8,
        loop_rings: [ring(40.68, 8, 3.17)],
        loops: [loopRec(40.68, 6.34)],
      }),
      tool,
      st,
    );
    // Flat 15.28 + hypot(15.28,8) at feed 30 + one entry 0.96.
    expect(got).toBeCloseTo((15.28 + Math.hypot(15.28, 8)) / 30 + 0.96, 6);
  });

  test("cross-shift EM1.5875 slit stands", () => {
    // Slit 14x1.577 (perim 31.154, contour 24.804 at
    // toolR 0.79375) + survivor; collapse 0.79 in
    // (toolR-0.01, toolR], min_width 1.577 in band.
    const got = estFinish(
      tc({
        perimeter_mm: 76.554,
        loop_count: 2,
        shrink: 16,
        loop_rings: [ring(31.154, 8, 0.79), ring(45.4, 8, 4.026)],
        loops: [loopRec(31.154, 1.577), loopRec(45.4, 8, 20)],
      }),
      tool159,
      st,
    );
    expect(got).toBeCloseTo(20.887474, 6); // census standing pin
  });

  test("controls: below-band / equality / hostile / mismatched still drop", () => {
    // Collapse at/below the guard floor: proof stands.
    for (const collapse of [3.0, 3.16, 3.165]) {
      expect(estFinish(tc(slitEst(collapse, 6.34)), tool, st)).toBeCloseTo(
        DROPPED,
        6,
      );
    }
    // Min_width at/below the slit band (truly vanishing
    // w <= 6.329) and at exact degeneracy 6.35: drops.
    for (const minWidth of [6.29, 6.329, 6.35, 8]) {
      expect(estFinish(tc(slitEst(3.17, minWidth)), tool, st)).toBeCloseTo(
        DROPPED,
        6,
      );
    }
    // Hostile min_width vetoes nothing.
    for (const minWidth of [NaN, -6.34, 0, Infinity, 1e9]) {
      expect(estFinish(tc(slitEst(3.17, minWidth)), tool, st)).toBeCloseTo(
        DROPPED,
        6,
      );
    }
    // Absent loops record: no corroboration, drops.
    const { loops: _loops, ...noLoops } = slitEst(3.17, 6.34);
    expect(estFinish(tc(noLoops), tool, st)).toBeCloseTo(DROPPED, 6);
    // Loops length / perim mismatch: no veto.
    expect(
      estFinish(
        tc({ ...slitEst(3.17, 6.34), loops: [loopRec(40.68, 6.34)] }),
        tool,
        st,
      ),
    ).toBeCloseTo(DROPPED, 6);
    expect(
      estFinish(
        tc({
          ...slitEst(3.17, 6.34),
          loops: [loopRec(99, 6.34), loopRec(45.4, 8, 20)],
        }),
        tool,
        st,
      ),
    ).toBeCloseTo(DROPPED, 6);
    // Producer collapse above toolR already stands.
    expect(estFinish(tc(slitEst(3.196, 6.34)), tool, st)).toBeCloseTo(
      STANDING,
      6,
    );
  });

  test("control: estProfile slit partial stands at linear share on base", () => {
    const est = {
      perimeter_mm: 86.08,
      loop_count: 2,
      shrink: 16,
      loop_rings: [ring(40.68, 8, 3.17), ring(45.4, 8, 4.026)],
      loops: [loopRec(40.68, 6.34), loopRec(45.4, 8, 20)],
    };
    // Suite-debt chunk1 sole mover (probe parent = old
    // pins exact, chunk1 = HEAD exact): vanishing-wire
    // phantom capramp removal, -0.024777 at depth 4 both
    // tab forms.
    expect(estProfile(tc(est, 4), tool, stTabs)).toBeCloseTo(2.1631603350069515, 6);
    expect(estProfile(tc(est, 4), tool, st)).toBeCloseTo(3.810659814823645, 6);
  });
});
