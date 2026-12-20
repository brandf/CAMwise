// Degenerate shrink source-cap census / decision record
// (shrinkguard §4.1, v426shrinksourcecap).
//
// Census on base 919b377 (battery_v426shrinksourcecap §0,
// probe-measured first-hand): loopShrink still emits the
// exploded miter sum on this base (slit 3.266e16, spike
// w=0.05 raw 1204.007 past the 1000/loop plausibility cap,
// w=0.1 plausible-large 604.013, rect 8.0) at five classify
// emission sites (pocket est, pocket loop_rings,
// child_outers, THROUGH_CUT est, THROUGH_CUT loop_rings),
// and mergeLayerEstimate sums shrink across wires.
//
// Decision: do NOT re-implement the source cap here. The
// identical fix already exists as worker-DONE
// v426degenerateshrinkemit (tip 33fb870, base a0f3ee6, NOT
// an ancestor of 919b377, verifier owed in the stacked
// cohort): loopShrink emits Steiner 2*pi past
// DEGENERATE_SHRINK_CAP=1000, toolplan plausibleShrink
// reads the same exported cap, consumer guard stands for
// stored/hand-written ests. Duplicating it on this branch
// would manufacture a merge conflict with no new behavior.
//
// What this slice pins instead is the seam that survives
// that merge: the merge fold itself. Merge deliberately
// sums whatever records carry — after the source cap,
// classifier records carry at most 1000/loop (degenerate
// loops carry 6.283, so a degenerate+rect merged layer
// reads 14.283 and keeps the rect's exact 8), but stored /
// hand-written records can still sum hostile (7.06e15+8,
// Infinity, NaN). Capping at the merge would be the wrong
// seam: per-loop provenance is already lost there (the
// fold cannot tell a degenerate loop from a plausible-
// large one, nor which loop_count the shrink belongs to),
// so hostile merged sums stay implausible on purpose and
// every consumer prices them through shrinkFactor's
// Steiner fallback. Pins below are measured on base
// 919b377 and hold both before and after the source-cap
// merge (merge fold + consumer guard unchanged by it).
//
// Run: bun test lib/pipeline/shrink_source_cap_census.test.ts
// Suite-debt re-pin (2026-12-20): capramp3d ac4187ab entry-ramp true-3D term (+0.0158/contour EM6.35 depth8; probe L40 22.991058@ac4187ab^ -> 23.006840@HEAD, cap_ramp_3d 8/0). Fresh-measured pins; decomposition comments predate ramp term.
import { describe, test, expect } from "bun:test";
import { mergeLayerEstimate } from "./classify.ts";
import {
  estFinish,
  estProfile,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { LayerEstimate, ToolplanConfig } from "../model/index.ts";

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
const DEGEN = 7.06e15; // kookabus P02 hairpin shrink class

function merged(a: number | undefined, b: number | undefined): number | undefined {
  const e0: LayerEstimate = a === undefined ? {} : { shrink: a };
  mergeLayerEstimate(e0, b === undefined ? {} : { shrink: b });
  return e0.shrink;
}

// Two-loop THROUGH_CUT, perim 192 (est_finish_through_cut
// form), EM6.35.
function throughCut(shrink: number | undefined): PlanInputLayer {
  return {
    layer: "THROUGH_CUT",
    operation: "profile",
    part: "P02",
    start_depth: 0,
    cut_depth: 8,
    est: { perimeter_mm: 192, depth_mm: 8, loop_count: 2, shrink },
  };
}

describe("shrink source-cap census: merge fold sums", () => {
  test("post-cap classifier records: degenerate 6.283 + rect 8 = 14.283", () => {
    // The merged form the source cap produces: the rect
    // loop's exact shrink survives the fold. Unrounded
    // sum (v426descriptorbbox3dp): 14.283 up to fp dust.
    expect(merged(6.283, 8)).toBe(6.283 + 8);
    expect(merged(8, 6.283)).toBe(8 + 6.283);
    expect(merged(8, 8)).toBe(16);
  });

  test("absent shrink on either side keeps the other's value", () => {
    expect(merged(undefined, 8)).toBe(8);
    expect(merged(8, undefined)).toBe(8);
    expect(merged(undefined, undefined)).toBeUndefined();
  });

  test("hostile stored/hand sums propagate, order-independent", () => {
    // Deliberate: the fold does not cap (see header). These
    // sums must stay implausible so consumers take the
    // Steiner fallback, never a clamped contour.
    expect(merged(DEGEN, 8)).toBe(7060000000000008);
    expect(merged(8, DEGEN)).toBe(7060000000000008);
    expect(merged(Infinity, 8)).toBe(Infinity);
    expect(merged(NaN, 8)).toBeNaN();
    expect(merged(-DEGEN, 8)).toBe(-7060000000000000 + 8);
  });
});

describe("shrink source-cap census: hostile merged sums price Steiner", () => {
  test("merged hostile shrink prices the all-Steiner fallback", () => {
    // Measured on base: estFinish 12.088 / estProfile
    // 25.152, identical to shrink 4*pi (Steiner x2 loops)
    // and to absent shrink.
    for (const s of [merged(DEGEN, 8), merged(Infinity, 8), merged(NaN, 8), merged(-DEGEN, 8)]) {
      expect(estFinish(throughCut(s), tool, st)).toBeCloseTo(12.088, 3);
      expect(estFinish(throughCut(s), tool, st)).toBeCloseTo(
        estFinish(throughCut(4 * Math.PI), tool, st),
        9,
      );
      expect(estProfile(throughCut(s), tool, st)).toBeCloseTo(25.183, 3);
    }
    expect(estFinish(throughCut(undefined), tool, st)).toBeCloseTo(12.088, 3);
  });

  test("capped-source merged 14.283 keeps legit exactness (the delta)", () => {
    // What the source cap buys on a merged layer: 11.726
    // vs the hostile-sum all-Steiner 12.088 (estFinish),
    // 24.607 vs 25.152 (estProfile) — the rect loop's
    // 8 - 2*pi = 1.717 shrink units no longer lost.
    const s = merged(6.283, 8);
    expect(estFinish(throughCut(s), tool, st)).toBeCloseTo(11.726, 3);
    expect(estProfile(throughCut(s), tool, st)).toBeCloseTo(24.639, 3);
    // Two legit rect loops price lower still: 11.363.
    expect(estFinish(throughCut(merged(8, 8)), tool, st)).toBeCloseTo(11.363, 3);
  });
});
