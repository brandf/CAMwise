// estFinish ignores child-pocket outer finish contours
// (estfinishisland §4.1, v426childouterprice).
//
// A child pocket nested inside an island has its outline added
// to the parent pocket's layer (classify.ts: addLayer with no
// est, so perimeter_mm / loop_count exclude it; the record is
// est.child_outers[] with perimeter + shrink). The generator's
// pocket finish entry flies it as a second outer loop
// (toolpaths.ts pocketGeometry: even nesting depth; buildPocket
// finish: per outer loop the wall contour helical + flat,
// re-entered from clearance) — but estFinish priced the parent
// wall + island contours only, never reading child_outers, so
// the child wall contour priced at zero.
//
// Measured §0 (battery_v426childouterprice_2026-12-09.log, probe
// ~/workspace/tmp-scratch/v426childouterprice/probe.ts, EM6.35
// feed 30 plunge 10, depth 8, gap 5, generator
// toolpathsEnvelope):
//   circles outer R30 / island R18 / child R10: finish feed
//     690.121 (outer 168.736+168.546, island 133.287+133.046,
//     child 43.623+42.883), plunge 15.000 (3 entries), flown at
//     nominal approach 25.884 s. Base estFinish 22.041 s —
//     under 3.844 s (14.8%), exactly the child increment:
//     contour 62.832 - 6.283*3.175 = 42.883 (flown flat),
//     helical + flat + plunge + inter-contour rapid.
//   sharp rects outer 80x80 / island 40x40 / child 20x20:
//     child contour flown flat 54.600 = 80 - 8*3.175 exactly
//     (inward offset trims the sharp corners — the record's
//     shrink, not Steiner 80 - 2*pi*3.175 = 60.051), so
//     perimeter - shrink*toolR is the exact child contour,
//     the form estPocketIsland prices its ring sets with.
//
// Run: bun test lib/pipeline/est_finish_child_outer.test.ts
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

function child(perimeter: number, shrink: number) {
  return {
    bbox_mm: [40, 40, 60, 60] as [number, number, number, number],
    perimeter_mm: perimeter,
    shrink,
    start_mm: [60, 50] as [number, number],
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

// Outer R30 / island R18 / child R10 as the classifier emits
// them (perims + shrink rounded to 3 dp, loop_count 1 — the
// child outline merges with no est, so neither perimeter_mm
// nor loop_count carries it).
const CIRCLE = {
  perimeter_mm: 188.496,
  depth_mm: 8,
  loop_count: 1,
  shrink: 6.283,
  island_count: 1,
  islands: [
    {
      perim_mm: 113.097,
      bbox_mm: [32, 32, 68, 68] as [number, number, number, number],
      start_mm: [68, 50] as [number, number],
      outward_mm: [1, 0] as [number, number],
    },
  ],
};

describe("estFinish: child-pocket outer finish contours are priced", () => {
  test("circle child pocket: est == flown 25.884 s", () => {
    const L = pocket({ ...CIRCLE, child_outers: [child(62.832, 6.283)] });
    // Outer + island contours as priced today (22.041) plus the
    // child contour 42.883 helical+flat, its plunge 5/10 and
    // inter-contour rapid 23/50: +3.844. Base: 22.041 — the
    // child contour priced at zero.
    expect(estFinish(L, tool, st)).toBeCloseTo(25.884, 3);
  });

  test("sharp-rect child increment: shrink contour, helical + entry", () => {
    // Increment form, so the pin is invariant under the outer
    // contour's own pricing (Steiner today, the parallel
    // estfinish slice's shrink contour): child contour
    // 80 - 8*3.175 = 54.600 (flown flat exactly, §0), feed
    // (54.600 + hypot(54.600, 8)) / 30, plunge 5/10,
    // inter-contour rapid 23/50.
    const withChild = pocket({
      perimeter_mm: 320, depth_mm: 8, loop_count: 1, shrink: 8,
      child_outers: [child(80, 8)],
    });
    const without = pocket({
      perimeter_mm: 320, depth_mm: 8, loop_count: 1, shrink: 8,
    });
    expect(estFinish(withChild, tool, st) - estFinish(without, tool, st))
      .toBeCloseTo(4.619, 3);
  });

  test("two child outers: each contour priced, each entered", () => {
    // The generator flies every child outer loop; the additive
    // term prices each record. Second child R5: contour
    // 31.416 - 6.283*3.175 = 11.467 helical+flat + plunge +
    // inter rapid = +1.808 over the one-child case.
    const L = pocket({
      ...CIRCLE,
      child_outers: [child(62.832, 6.283), child(31.416, 6.283)],
    });
    expect(estFinish(L, tool, st)).toBeCloseTo(27.692, 3);
  });

  test("no child outer: parent + island only, no child leak", () => {
    // Hostile: the child term must not leak into child-less
    // pockets (the estfinishisland price stands).
    expect(estFinish(pocket({ ...CIRCLE }), tool, st)).toBeCloseTo(22.041, 3);
  });

  test("degenerate child records are ignored", () => {
    const L = pocket({
      ...CIRCLE,
      child_outers: [child(0, 6.283), child(-5, 6.283), child(Number.NaN, 6.283)],
    });
    expect(estFinish(L, tool, st)).toBeCloseTo(22.041, 3);
  });

  test("degenerate shrink falls back to the Steiner contour", () => {
    // A hairpin child can carry an absurd shrink (the
    // classifier's loopShrink on near-degenerate outlines);
    // perimeter - shrink*toolR <= 0 must not price a negative
    // contour — the Steiner contour perim - 2*pi*toolR stands,
    // mirroring the estfinish degenerate-shrink guard. Child
    // perim 80: contour 60.051, increment 4.981.
    const withChild = pocket({
      perimeter_mm: 320, depth_mm: 8, loop_count: 1, shrink: 8,
      child_outers: [child(80, 1e9)],
    });
    const without = pocket({
      perimeter_mm: 320, depth_mm: 8, loop_count: 1, shrink: 8,
    });
    expect(estFinish(withChild, tool, st) - estFinish(without, tool, st))
      .toBeCloseTo(4.981, 3);
  });

  test("child too small to form a contour prices nothing", () => {
    // Perimeter below the Steiner offset (2*pi*3.175 = 19.949):
    // the generator's inward offset vanishes and no wall
    // contour is flown — never a negative contour price.
    const L = pocket({ ...CIRCLE, child_outers: [child(10, 6.283)] });
    expect(estFinish(L, tool, st)).toBeCloseTo(22.041, 3);
  });

  test("non-pocket layer never prices child outers", () => {
    // A profile finish flies no child contours; child records
    // on a non-pocket est (stored/hand-written) price nothing.
    // Outer contour 188.496 + 2*pi*3.175 = 208.445 helical+flat
    // + 0.96 entry terms (the est_finish_island profile pin).
    const L: PlanInputLayer = {
      layer: "PROFILE_THRU",
      operation: "profile",
      part: "P01",
      start_depth: 0,
      cut_depth: 8,
      est: { ...CIRCLE, child_outers: [child(62.832, 6.283)] },
    };
    expect(estFinish(L, tool, st)).toBeCloseTo(14.861, 3);
  });
});
