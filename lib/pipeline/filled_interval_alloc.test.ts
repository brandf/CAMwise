// v426intervalringalloc (filledperf §4.3): intervalRing's
// remaining cost after the analytic-interval fix is
// allocation/GC in its forbidden/merged/surviving/run
// arrays (~0.09-0.17 ms/call min batch, cpu-prof 61% self);
// further shaving was filed as diminishing returns unless
// filled+island layers become common. Census whether they
// now are, first-hand on base 22204d8 (stack34).
//
// Census Dec 10, 2026: five bench stored jobs, 61 layers —
// 2 filled (notch) layers, both kookabus (D18.80, D0.60),
// 0 island layers, 0 filled+island. The premise's form is
// refuted on this base: filledperf's analytic intervals are
// DONE awaiting cohort merge, not in this tree, so
// intervalRing here is still the 80-step ternary + two
// 60-step bisections per edge x obstacle pair and cost is
// sdf-eval-dominated, not allocation-dominated — min batch
// (21x20, loadavg 2.5-6) synth filled-only EM6.35
// 1.36 ms/call, synth filled+island EM6.35 0.86, D18.80
// filled-only EM9.53 5.51, D18.80+island EM9.53 1.96 (the
// filledbandchord gate flip already landed in stack34, so
// the interval model is unconditional: filled-only layers
// pay it too, not just filled+island). Frequency is the
// other half: an instrumented kookabus replan prices
// estPocketFilled 1184 times / intervalRing 20664 rings
// (candidate tools x variants for the 2 filled layers), so
// per-call cost is multiplied ~1.2k-fold per replan even
// though filled layers are 2/61. Post-filledperf that is
// ~0.1-0.2 s of allocation-class cost per kookabus replan;
// shaving the tuple arrays is worth doing only in the form
// that composes with filledperf (flat scratch buffers for
// forbidden/merged/surviving, scalar ring points — the
// sites filledperf leaves), with prices bit-identical.
// Perf is probe-measured in the battery log, not pinned
// here: min-batch wall time on the ternary base flakes
// past any tight budget under fleet load (filledperf
// §4.4; observed min batch 0.86 ms/call at loadavg ~3 and
// 5.24 at loadavg ~20 for the same code). These pins are
// the acceptance: exact base prices,
// hostile records, and cross-shift determinism (interleaved
// calls must not leak scratch state between layers/tools).
//
// Run: bun test lib/pipeline/filled_interval_alloc.test.ts
// Suite-debt re-pin (2026-12-20): filled nominal APPROACH rapid 10mm/50=0.200 (d1880clip 2fe1ecca, decision 0194b6c5 E3-netted); pins predate it, fresh-measured.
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

const FILLED: PlanInputLayer["est"] = {
  area_mm2: 2392, perimeter_mm: 208, min_width_mm: 40, depth_mm: 6,
  bbox_mm: [0, 0, 60, 40], shrink: 8, loop_count: 1,
  notches: [{ width_mm: 2, mouth_mm: 2, orig_mm: 10, bbox_mm: [29, 36, 31, 40] }],
};

function layer(est: PlanInputLayer["est"]): PlanInputLayer {
  return { layer: "X", part: "P", operation: "pocket", start_depth: 0, cut_depth: 6, est };
}
function withIsland(perim: number, bbox: [number, number, number, number],
  start: [number, number]) {
  return layer({
    ...FILLED, island_count: 1,
    islands: [{ perim_mm: perim, bbox_mm: bbox, start_mm: start, outward_mm: [1, 0] }],
  });
}
const CENTRE = withIsland(20 * Math.PI, [20, 10, 40, 30], [40, 20]);

describe("intervalRing allocation census pins (v426intervalringalloc)", () => {
  test("base prices exact: filled-only and filled+island", () => {
    expect(estPocket(layer(FILLED), makeEndmill(6.35, st), st))
      .toBe(118.30218748615303); // +APPROACH 0.200 exact
    expect(estPocket(CENTRE, makeEndmill(6.35, st), st))
      .toBe(122.23930662047817); // firstseg/reclip composition -0.384591 + APPROACH 0.200; = interval_perf synthIsl pin
    expect(estPocket(CENTRE, makeEndmill(9.53, st), st))
      .toBe(72.57525882194533); // composition -0.027270 + APPROACH 0.200; = interval_perf pin
    expect(estPocket(layer(FILLED), makeEndmill(9.53, st), st))
      .toBe(68.55351401640404); // +APPROACH 0.200 exact (chunk2 missed)
  });

  test("hostile: NaN perim prices filled-only exact; covering/huge finite", () => {
    const filledOnly = estPocket(layer(FILLED), makeEndmill(6.35, st), st);
    expect(estPocket(withIsland(NaN, [20, 10, 40, 30], [40, 20]),
      makeEndmill(6.35, st), st)).toBe(filledOnly);
    expect(estPocket(withIsland(200, [0, 0, 60, 40], [60, 20]),
      makeEndmill(6.35, st), st)).toBe(15.043274223353013); // stacked HEAD analytic island clip (base=stacked measured)
    for (const perim of [0.001, 10000, -5]) {
      const got = estPocket(withIsland(perim, [8, 8, 20, 20], [20, 14]),
        makeEndmill(6.35, st), st);
      expect(Number.isFinite(got)).toBe(true);
      expect(got).toBeGreaterThan(0);
    }
  });

  test("cross-shift: interleaved layers/tools repeat bit-identical", () => {
    // Scratch reuse (M2) must not carry state across calls:
    // price A, then a different layer/tool/allowance, then A
    // again — exact repeat, and a many-ring call in between
    // must not perturb a few-ring call.
    const a1 = estPocket(CENTRE, makeEndmill(6.35, st), st);
    const b1 = estPocket(layer(FILLED), makeEndmill(1.59, st), st, null, 0.5);
    const c1 = estPocket(withIsland(72, [20, 12, 40, 28], [40, 20]),
      makeEndmill(19.05, st), st);
    expect(estPocket(CENTRE, makeEndmill(6.35, st), st)).toBe(a1);
    expect(estPocket(layer(FILLED), makeEndmill(1.59, st), st, null, 0.5)).toBe(b1);
    expect(estPocket(withIsland(72, [20, 12, 40, 28], [40, 20]),
      makeEndmill(19.05, st), st)).toBe(c1);
    for (let i = 0; i < 5; i++) {
      expect(estPocket(CENTRE, makeEndmill(6.35, st), st)).toBe(a1);
    }
  });

});
