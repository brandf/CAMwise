// estFinish ignores pocket island finish contours
// (estfinish §4.2, v426estfinishisland).
//
// The generator's pocket finish entry flies, per outer loop, the
// wall contour and then each island's outward-offset contour
// (toolpaths.ts buildPocket: offsetLoop(isl.loop, +toolR),
// helical descent + flat revolution, re-entered from clearance) —
// but estFinish priced the outer wall only, never reading the
// classifier's island records (est.islands[].perim_mm).
// perimeter_mm / loop_count exclude islands, so the island
// contour was priced at zero: a pre-existing under-price on every
// island pocket that takes a finish pass (finishVariant /
// bull-nose pair).
//
// Measured §0 (battery_v426estfinishisland_2026-12-09.log, probe
// ~/workspace/tmp-scratch/v426estfinishisland/probe.ts, EM6.35
// feed 30 plunge 10, depth 8, gap 5, generator toolpathsEnvelope):
//   circles outer R30 / island R10: flown feed 503.230 (outer
//     helical 168.736 + flat 168.546; island helical 83.167 +
//     flat 82.781), plunge 10.000, flown at nominal approach
//     18.694 s. Base estFinish 12.196 s — under 6.498 s (34.8%);
//     the island increment is 6.492 s of it.
//   sharp rects 60x60 / island 20x20: flown nominal 22.906 s,
//     base est 15.630 s. The island contour flown flat is
//     99.949 = 80 + 2*pi*3.175 exactly (outward offset round
//     joins), so perim + 2*pi*toolR is the exact island contour
//     (the form estPocketIsland already prices).
//
// Run: bun test lib/pipeline/est_finish_island.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFinish,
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
// EM6.35: feed 30, plunge 10 (makeEndmill defaults) — the
// minimal case's tool.
const tool = makeEndmill(6.35, st);

function island(perim: number) {
  return {
    perim_mm: perim,
    bbox_mm: [40, 40, 60, 60] as [number, number, number, number],
    start_mm: [60, 50] as [number, number],
    outward_mm: [1, 0] as [number, number],
  };
}

function pocket(est: PlanInputLayer["est"]): PlanInputLayer {
  return {
    layer: "POCKET_D8.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 8,
    est,
  };
}

// Outer R30 / island R10 as the classifier emits them (perims
// rounded to 3 dp, island record present, loop_count 1).
const CIRCLE = { perimeter_mm: 188.496, depth_mm: 8, loop_count: 1 };

describe("estFinish: pocket island finish contours are priced", () => {
  test("circle island pocket: est == flown 18.694 s", () => {
    const L = pocket({ ...CIRCLE, island_count: 1, islands: [island(62.832)] });
    // Outer contour 168.548 helical+flat, island contour 82.780
    // helical+flat, 2x plunge 5/10, approach 10/50, inter-contour
    // 23/50, final retract 13/50. Base: 12.196 (outer 2x flat
    // only — the island contour priced at zero).
    expect(estFinish(L, tool, st)).toBeCloseTo(18.694, 3);
  });

  test("sharp-rect island increment: Steiner contour, helical + entry", () => {
    // Increment form, so the pin is invariant under the outer
    // contour's own pricing (the parallel estfinish slice's
    // shrink contour): island contour 80 + 2*pi*3.175 = 99.949
    // (flown flat exactly, §0), feed (99.949 + hypot(99.949, 8))
    // / 30, plunge 5/10, inter-contour rapid 23/50.
    const withIsland = pocket({
      perimeter_mm: 240, depth_mm: 8, loop_count: 1,
      island_count: 1, islands: [island(80)],
    });
    const without = pocket({ perimeter_mm: 240, depth_mm: 8, loop_count: 1 });
    expect(estFinish(withIsland, tool, st) - estFinish(without, tool, st))
      .toBeCloseTo(7.634, 3);
  });

  test("two islands: each contour priced, each entered", () => {
    // The generator flies every island contour; the additive
    // term prices each record (estPocketIsland's single-island
    // guard is its ring model, not this term). Second island
    // R5: contour 51.364 helical+flat + plunge + inter rapid.
    // Its bbox is the R5 box (v426bogusislandfields: the
    // shared island() helper's R10 bbox made perim 31.416
    // inconsistent — below 2*max(span) — and the finish term
    // now drops such records; price unchanged, bbox unread
    // beyond the bound).
    const L = pocket({
      ...CIRCLE, island_count: 2,
      islands: [
        island(62.832),
        { ...island(31.416), bbox_mm: [45, 45, 55, 55] as [number, number, number, number] },
      ],
    });
    expect(estFinish(L, tool, st)).toBeCloseTo(23.099, 3);
  });

  test("no island: helical outer contour only, no island leak", () => {
    // Hostile: the island term must not leak into island-less
    // pockets. Contour 168.548 helical+flat + plunge 0.5 +
    // approach 0.2 + retract 0.26. Base (2x flat): 12.196.
    expect(estFinish(pocket({ ...CIRCLE }), tool, st)).toBeCloseTo(12.203, 3);
  });

  test("island_count without records: priced as today, never invented", () => {
    // A pocket whose island records are missing (incomplete
    // record skipped by the classifier) has no island perim to
    // price — the estimate stands at the outer contour, it does
    // not fabricate an island.
    const L = pocket({ ...CIRCLE, island_count: 1 });
    expect(estFinish(L, tool, st)).toBeCloseTo(12.203, 3);
  });

  test("degenerate island records are ignored", () => {
    const L = pocket({
      ...CIRCLE, island_count: 3,
      islands: [island(0), island(-5), island(Number.NaN)],
    });
    expect(estFinish(L, tool, st)).toBeCloseTo(12.203, 3);
  });

  test("non-pocket layer never prices islands", () => {
    // A profile finish flies no island contours; island records
    // on a non-pocket est (stored/hand-written) price nothing.
    // Outer contour 188.496 + 2*pi*3.175 = 208.445 helical+flat
    // + 0.96 entry terms.
    const L: PlanInputLayer = {
      layer: "PROFILE_THRU",
      operation: "profile",
      part: "P01",
      start_depth: 0,
      cut_depth: 8,
      est: { ...CIRCLE, island_count: 1, islands: [island(62.832)] },
    };
    expect(estFinish(L, tool, st)).toBeCloseTo(14.861, 3);
  });
});
