// estProfile partial multi-loop vanishing (pocketvanishsibling
// §4.3, v426profilepartialvanish): a multi-loop through-cut
// where some loops vanish at wallOff and others fly prices
// the merged contour + a per-contour entry bundle for every
// wire, overstating by the vanishing loops' share (rect
// 40x20 survivor + rect 20x6 vanishing at EM6.35: 35.194 s
// vs the survivor-only layer's 16.527 s, tabs+starts).
// Proof forms: (a) loop_outlines complete record with
// survivingWires < contours (generator-exact offset);
// (b) consistent loop_rings, collapse_mm in [0, wallOff]
// AND bbox min side <= 2*wallOff (ring bbox_mm or
// loops[].min_width_mm) — collapse alone proves nothing
// (buildProfile lobe-splits a pinched body+tab).
// Oracle: the partial layer prices exactly as the
// survivor-only layer. All-vanishing / single-loop forms
// are pocketvanishsibling's composition, unchanged here.
//
// Run: bun test lib/pipeline/est_profile_partial_vanish.test.ts
import { describe, test, expect } from "bun:test";
import {
  estProfile,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { OutlineSegRecord, ToolplanConfig } from "../model/index.ts";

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
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 1 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
function settings(tabs: ToolplanConfig["tabs"]) {
  const st = toolplanSettings({ ...CFG, tabs });
  st._part_z_top = {};
  return st;
}
const stTabs = settings({ count: 4, enabled: true, length_mm: 5, thickness_mm: 1 });
const stNoTabs = settings({ count: 0, enabled: false, length_mm: 5, thickness_mm: 1 });
const tool = makeEndmill(6.35, stTabs);
const toolSmall = makeEndmill(3.175, stTabs);
const tool127 = makeEndmill(12.7, stTabs);

const L = (est: Record<string, unknown>, name = "THROUGH_CUT"): PlanInputLayer =>
  ({
    layer: name,
    operation: "profile",
    part: "P01",
    start_depth: 0,
    cut_depth: 10,
    est: { depth_mm: 10, ...est },
  }) as PlanInputLayer;

// Survivor rect 40x20 (perim 120, shrink 8, collapse 10);
// vanishing rect 20x6 (perim 52, shrink 8, collapse 3.0,
// bbox min side 6 <= 2*3.175; offsetLoopAll flies 0 lobes).
const surv = { perim_mm: 120, shrink: 8, notches: [], collapse_mm: 10, bbox_mm: [0, 0, 40, 20] };
const van = { perim_mm: 52, shrink: 8, notches: [], collapse_mm: 3.0, bbox_mm: [60, 0, 80, 6] };
const partialStarts = () =>
  L({
    perimeter_mm: 172, shrink: 16, loop_count: 2,
    loop_rings: [surv, van],
    loops: [
      { perimeter_mm: 120, min_width_mm: 20, start_mm: [0, 0] },
      { perimeter_mm: 52, min_width_mm: 6, start_mm: [60, 0] },
    ],
  });
const survivorStarts = () =>
  L({
    perimeter_mm: 120, shrink: 8, loop_count: 1,
    loop_rings: [surv],
    loops: [{ perimeter_mm: 120, min_width_mm: 20, start_mm: [0, 0] }],
  });
const partialBare = (vanRec: Record<string, unknown> = van) =>
  L({ perimeter_mm: 172, shrink: 16, loop_count: 2, loop_rings: [surv, vanRec] });
const survivorBare = () => L({ perimeter_mm: 120, shrink: 8, loop_count: 1 });

type Pt = [number, number];
function dumbbell(S: number, w: number, g: number): Pt[] {
  const y0 = (S - w) / 2, y1 = (S + w) / 2, x1 = S + g, x2 = 2 * S + g;
  return [[0, 0], [S, 0], [S, y0], [x1, y0], [x1, 0], [x2, 0], [x2, S], [x1, S], [x1, y1], [S, y1], [S, S], [0, S]];
}
const records = (pts: Pt[]): OutlineSegRecord[] =>
  pts.map((p, i) => {
    const q = pts[(i + 1) % pts.length]!;
    return ["L", p[0], p[1], q[0], q[1]] as OutlineSegRecord;
  });
const SMALL = dumbbell(8, 1, 8); // perim 78, vanishes at EM12.70
const BIG = dumbbell(20, 2, 20); // perim 196, lobes fly at EM12.70

describe("estProfile: partial multi-loop vanishing drops proven-vanishing loops", () => {
  // Tabs forms differ from the survivor-only layer by the
  // tab-count cap reading the MERGED perimeter (172 -> 4
  // tabs vs 120 -> 3; tabsForLayer, generator-identical):
  // one extra tab on the survivor contour = 2 transitions
  // * tabThick/plunge = +0.200 s exactly.
  test("rings+bbox, tabs+starts: survivor-only + extra-tab 0.200", () => {
    expect(estProfile(partialStarts(), tool, stTabs) -
      estProfile(survivorStarts(), tool, stTabs)).toBeCloseTo(0.2, 9);
  });
  test("rings+bbox, no starts, tabs: survivor-only + extra-tab 0.200", () => {
    expect(estProfile(partialBare(), tool, stTabs) -
      estProfile(survivorBare(), tool, stTabs)).toBeCloseTo(0.2, 9);
  });
  test("rings+bbox, no starts, tab-less: prices as survivor-only", () => {
    expect(estProfile(partialBare(), tool, stNoTabs)).toBeCloseTo(
      estProfile(survivorBare(), tool, stNoTabs), 9);
  });
  test("loops[].min_width_mm proof (no ring bbox, fresh classify form)", () => {
    const noBbox = (r: typeof surv) => {
      const { bbox_mm, ...rest } = r;
      return rest;
    };
    const partial = L({
      perimeter_mm: 172, shrink: 16, loop_count: 2,
      loop_rings: [noBbox(surv), noBbox(van)],
      loops: [
        { perimeter_mm: 120, min_width_mm: 20, start_mm: [0, 0] },
        { perimeter_mm: 52, min_width_mm: 6, start_mm: [60, 0] },
      ],
    });
    expect(estProfile(partial, tool, stTabs) -
      estProfile(survivorStarts(), tool, stTabs)).toBeCloseTo(0.2, 9);
  });
  test("loop_outlines vanished wire + null survivor at EM12.70", () => {
    const mixed = L({
      perimeter_mm: 198, shrink: 16, loop_count: 2,
      loop_outlines: [records(SMALL), null],
      loop_rings: [
        { perim_mm: 78, shrink: 8, notches: [], collapse_mm: 4.5 },
        { perim_mm: 120, shrink: 8, notches: [], collapse_mm: 10 },
      ],
    });
    // Merged-perim tab cap: 4 tabs on the 69.2 survivor
    // contour is full-coverage (spacing 17.3 <= 5+2*6.35,
    // 0 transitions) vs survivor-only 3 tabs / 7
    // transitions: -0.700 s exactly.
    expect(estProfile(mixed, tool127, stTabs) -
      estProfile(survivorBare(), tool127, stTabs)).toBeCloseTo(-0.7, 9);
  });
  test("loop_outlines vanished wire + lobe-split survivor at EM12.70", () => {
    const mixed = L({
      perimeter_mm: 274, shrink: 16, loop_count: 2,
      loop_outlines: [records(SMALL), records(BIG)],
      loop_rings: [
        { perim_mm: 78, shrink: 8, notches: [], collapse_mm: 4.5 },
        { perim_mm: 196, shrink: 8, notches: [], collapse_mm: 10 },
      ],
    });
    const bigOnly = L({
      perimeter_mm: 196, shrink: 8, loop_count: 1,
      loop_outlines: [records(BIG)],
      loop_rings: [{ perim_mm: 196, shrink: 8, notches: [], collapse_mm: 10 }],
    });
    expect(estProfile(mixed, tool127, stTabs)).toBeCloseTo(
      estProfile(bigOnly, tool127, stTabs), 9);
  });
  test("cross-shift: same layer at EM3.175 the loop flies, prices as today", () => {
    const raised = partialBare({ ...van, collapse_mm: 9999 });
    expect(estProfile(partialBare(), toolSmall, stTabs)).toBeCloseTo(
      estProfile(raised, toolSmall, stTabs), 9);
  });

  // Controls: no proof, no drop — byte-identical to the
  // collapse-raised (unproven) form.
  test("pinch control: collapse<=wallOff but bbox min>2*wallOff (lobe flies)", () => {
    const pinch = partialBare({ ...van, bbox_mm: [60, 0, 80, 20] });
    const raised = partialBare({ ...van, collapse_mm: 9999, bbox_mm: [60, 0, 80, 20] });
    expect(estProfile(pinch, tool, stTabs)).toBeCloseTo(estProfile(raised, tool, stTabs), 9);
  });
  test("bogus records prove nothing (NaN collapse, inverted bbox, negative min_width)", () => {
    const raised = estProfile(partialBare({ ...van, collapse_mm: 9999 }), tool, stTabs);
    expect(estProfile(partialBare({ ...van, collapse_mm: NaN }), tool, stTabs)).toBeCloseTo(raised, 9);
    expect(estProfile(partialBare({ ...van, bbox_mm: [80, 6, 60, 0] }), tool, stTabs)).toBeCloseTo(raised, 9);
  });
  test("inconsistent loop_rings prove nothing", () => {
    const bad = L({
      perimeter_mm: 172, shrink: 16, loop_count: 2,
      loop_rings: [surv, { ...van, perim_mm: 999 }],
    });
    const raised = L({
      perimeter_mm: 172, shrink: 16, loop_count: 2,
      loop_rings: [surv, { ...van, perim_mm: 999, collapse_mm: 9999 }],
    });
    expect(estProfile(bad, tool, stTabs)).toBeCloseTo(estProfile(raised, tool, stTabs), 9);
  });
  // HEAD composition: pocketvanishsibling all-vanish proof
  // (collapse+bbox on every wire) prices 0, not the phantom.
  test("all-vanishing prices 0 (pocketvanishsibling composition)", () => {
    const all = L({
      perimeter_mm: 104, shrink: 16, loop_count: 2,
      loop_rings: [van, { ...van, bbox_mm: [90, 0, 110, 6] }],
    });
    const raised = L({
      perimeter_mm: 104, shrink: 16, loop_count: 2,
      loop_rings: [
        { ...van, collapse_mm: 9999 },
        { ...van, collapse_mm: 9999, bbox_mm: [90, 0, 110, 6] },
      ],
    });
    expect(estProfile(all, tool, stTabs)).toBe(0);
    expect(estProfile(raised, tool, stTabs)).toBeGreaterThan(0);
  });
  test("single-loop vanishing prices 0 (composition)", () => {
    const single = L({ perimeter_mm: 52, shrink: 8, loop_count: 1, loop_rings: [van] });
    const raised = L({
      perimeter_mm: 52, shrink: 8, loop_count: 1,
      loop_rings: [{ ...van, collapse_mm: 9999 }],
    });
    expect(estProfile(single, tool, stTabs)).toBe(0);
    expect(estProfile(raised, tool, stTabs)).toBeGreaterThan(0);
  });
  test("outer profile unchanged", () => {
    const outer = L(
      { perimeter_mm: 172, shrink: 16, loop_count: 2, loop_rings: [surv, van] },
      "PROFILE_THRU",
    );
    const raised = L(
      {
        perimeter_mm: 172, shrink: 16, loop_count: 2,
        loop_rings: [surv, { ...van, collapse_mm: 9999 }],
      },
      "PROFILE_THRU",
    );
    expect(estProfile(outer, tool, stTabs)).toBeCloseTo(estProfile(raised, tool, stTabs), 9);
  });
});
