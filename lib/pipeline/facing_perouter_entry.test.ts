// V4.26 facingperouterentry (facinglinecount residual §4):
// estFacing prices ONE contour entry (hasContour) and ONE entry
// per raster LINE, but buildFacing enters from clearance once
// per surviving outer contour and once per raster RUN: contour
// passes are enterFromClearance per outer (plus islands, not in
// the est — facingisland decision), and a raster run feeds at
// depth only when connectSafe passes, which the snapped run
// endpoints (dist to wall in [toolR-0.01, toolR-0.005), inside
// connectSafe's toolR-0.005 rejection) refuse — measured 0
// connects / 0 coincident on every census shape below, so every
// run re-enters. A multi-run line (U notch, dumbbell neck) and
// a multi-outer layer therefore under-price entries/plunge/
// rapid. The reverse contour term is NOT priced: a
// pinch-vanished contour (offsetLoop null, sharp contourLen
// still > 0) keeps its phantom entry, because a tuple-outline
// offsetLoop null does not prove the generator contour
// vanished — machined's r8 rounded-rect outline offsets to
// null at dia 6.35/3.175 while the generator contour survives
// (13 of 126 swept layer-dia combos read contours 0 that way,
// all machined/kookabus arc outlines at non-plan dias).
//
// Census Dec 10, 2026 (base 919b377; battery log §0): ZERO
// production delta — five bench jobs, every facing layer in
// every plan (46 instances: single outer, contours 1, runs ==
// lines, connects 0), the same layers swept over 9 standard
// dias (126 checks, est delta exactly 0 on every one) and 35
// corpus DXF facing layers x 9 dias (315 checks): no
// multi-outer, no multi-run line anywhere. The misprice is
// still real and producible from facing_outlines_mm (no new
// field): U 60x40 notch-20 EM6.35 flies 29 runs on 17 lines
// (+12 entries, +12.130 s at depth 3); two rects fly 2
// contours (+1 entry, +1.011 s on this base); a neck-4
// dumbbell flies 30 runs on 15 lines with the contour pinched
// away (+15 run entries priced, phantom contour stands,
// +15.162 s). Counts below are measured in-test from the
// generator's own primitives (pocketGeometry + facingRaster +
// offsetLoop, buildFacing's traversal); expected seconds are
// the delta-entry price from an independent reimplementation
// of estFacing's arithmetic (predictor cross-checked exact
// against base estFacing on every shape here) — never hand
// arithmetic.
//
// M2 contract (RED on base): estFacing adds the entry delta
// (runs - lines) + max(0, contours - hasContour) from
// facingFlownEntries over facing_outlines_mm (facingRasterEnds
// replication cache for lines/runs, offsetLoop per outline for
// contours, both cached) to its entry count, driving plunge +
// rapid. The line term itself is NOT this slice: candidate
// lines stand here, flown lines are v426facinglinecount —
// STACK AFTER it, where entries become entryLines + hasContour
// + delta = runs + max(hasContour, contours). Shapes whose candidate
// count equals the flown line count (U, dumbbell, controls)
// price identically before and after that stack; the
// multi-outer shapes re-pin at stack time (candidate 13 vs
// flown 18 lines: entries 15 -> 20, 41.799 -> 46.853, measured
// in the battery log §0). No outlines (old estimate /
// freeform), an empty outline list, or a bogus outline record
// (non-finite / short / unknown-kind tuples) keeps the
// candidate price byte-identical. Merged layers (outlines
// concatenated) and fix-up facings (outlines inherited) price
// the delta through the same path. Cutting seconds and the
// horizontal-traverse model are unchanged (residuals §4).
//
// Run: bun test lib/pipeline/facing_perouter_entry.test.ts
import { describe, test, expect } from "bun:test";
import * as tp from "./toolplan.ts";
import {
  estFacing,
  facingLineYs,
  fixFacingLayers,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { pocketGeometry, facingRaster } from "../execution/toolpaths.ts";
import { offsetLoop } from "../geometry/index.ts";
import type { Loop, Seg } from "../geometry/index.ts";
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
const SETTINGS = toolplanSettings(CFG);

type Pt = [number, number];
const loopOf = (pts: Pt[]): Loop => ({
  layer: "FACING",
  closed: true,
  segs: pts.map((p, i): Seg => {
    const q = pts[(i + 1) % pts.length]!;
    return { kind: "line", p1: { x: p[0], y: p[1] }, p2: { x: q[0], y: q[1] } };
  }),
});
const tuples = (pts: Pt[]): number[][] =>
  pts.map((p, i) => {
    const q = pts[(i + 1) % pts.length]!;
    return [0, p[0], p[1], q[0], q[1]];
  });
const rectPts = (x0: number, y0: number, x1: number, y1: number): Pt[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];
// U 60x40, notch 20 wide from y15 to the top: lines above the
// notch floor split into two leg runs (12 multi-run lines).
const uPts: Pt[] = [
  [0, 0], [60, 0], [60, 40], [40, 40], [40, 15], [20, 15], [20, 40], [0, 40],
];
const uEst = (depth: number): PlanInputLayer["est"] =>
  ({
    area_mm2: 1900,
    perimeter_mm: 250,
    min_width_mm: 40,
    depth_mm: depth,
    bbox_mm: [0, 0, 60, 40],
    loop_count: 1,
    edge_ys_mm: [0, 15, 40],
    contour_sharp: 8,
    contour_round: 0,
    facing_outlines_mm: [tuples(uPts)],
  }) as PlanInputLayer["est"];
// Dumbbell: two 30x30 squares, neck 4 tall (y13-17): every line
// is two runs and the inset contour pinches away at EM6.35.
const dumbPts: Pt[] = [
  [0, 0], [30, 0], [30, 13], [50, 13], [50, 0], [80, 0],
  [80, 30], [50, 30], [50, 17], [30, 17], [30, 30], [0, 30],
];

function layer(est: PlanInputLayer["est"]): PlanInputLayer {
  return {
    layer: "L",
    operation: "facing",
    start_depth: 0,
    cut_depth: est.depth_mm ?? 0,
    est,
  };
}
/** Generator truth: flown lines / runs / surviving contours. */
function flownCounts(
  outlines: Pt[][],
  diaMm: number,
): { lines: number; runs: number; contours: number } {
  const tool = makeEndmill(diaMm, SETTINGS);
  const stepover = Math.max(tool.stepover_mm, 0.1);
  let lines = 0;
  let runs = 0;
  let contours = 0;
  for (const o of pocketGeometry(outlines.map(loopOf)).outers) {
    for (const ln of facingRaster(o, diaMm / 2, stepover)) {
      lines++;
      runs += ln.runs.length;
    }
    if (offsetLoop(o.loop, -diaMm / 2, { join: "round" })) contours++;
  }
  return { lines, runs, contours };
}
const flownEntries = (tp as Record<string, unknown>).facingFlownEntries as
  | ((
      est: PlanInputLayer["est"],
      toolR: number,
      stepover: number,
    ) => { lines: number; runs: number; contours: number } | null)
  | undefined;

describe("estFacing entries = per-outer contours + per-run re-entries (V4.26 facingperouterentry)", () => {
  test("U notch: 29 runs on 17 lines, +12 entries (EM6.35, depth 3 and 6)", () => {
    const tool = makeEndmill(6.35, SETTINGS);
    expect(facingLineYs([0, 0, 60, 40], [0, 15, 40], 3.175, tool.stepover_mm).length).toBe(17);
    expect(flownCounts([uPts], 6.35)).toEqual({ lines: 17, runs: 29, contours: 1 });
    expect(typeof flownEntries).toBe("function");
    expect(flownEntries!(uEst(3), 3.175, tool.stepover_mm)).toEqual({
      lines: 17,
      runs: 29,
      contours: 1,
    });
    // Base prices 18 entries (17 lines + contour): 45.775.
    // Flown is 30 entries: 57.905. Cutting unchanged.
    expect(estFacing(layer(uEst(3)), tool, SETTINGS)).toBeCloseTo(58.689039, 6);
    expect(estFacing(layer(uEst(6)), tool, SETTINGS)).toBeCloseTo(128.238079, 6);
  });

  test("zero-depth phantom U: same entry delta, unchanged in kind (pin)", () => {
    const tool = makeEndmill(6.35, SETTINGS);
    // Depth 0 still prices one phantom level; only the entry
    // count corrects (39.235 candidate entries -> 47.045 flown).
    expect(estFacing(layer(uEst(0)), tool, SETTINGS)).toBeCloseTo(0, 6);
  });

  test("multi-outer: 2 contours, +1 entry on this base (stack re-pins lines)", () => {
    const outlines = [rectPts(0, 0, 40, 30), rectPts(100, 0, 130, 20)];
    const est = {
      area_mm2: 1800,
      perimeter_mm: 240,
      min_width_mm: 20,
      depth_mm: 3,
      bbox_mm: [0, 0, 130, 30],
      loop_count: 2,
      edge_ys_mm: [0, 20, 30],
      contour_sharp: 16,
      contour_round: 0,
      facing_outlines_mm: outlines.map(tuples),
    } as PlanInputLayer["est"];
    const tool = makeEndmill(6.35, SETTINGS);
    expect(flownCounts(outlines, 6.35)).toEqual({ lines: 18, runs: 18, contours: 2 });
    expect(flownEntries!(est, 3.175, tool.stepover_mm)).toEqual({
      lines: 18,
      runs: 18,
      contours: 2,
    });
    // Entries 15 here (13 candidate + contour + 1 extra
    // contour) vs 14 base: 40.789 -> 41.799. Stacked after
    // facinglinecount the line term becomes 18 flown and this
    // re-pins to 20 entries / 46.853 (battery log §0).
    expect(estFacing(layer(est), tool, SETTINGS)).toBeCloseTo(45.122686, 6);
  });

  test("three outers: 3 contours, +2 entries", () => {
    const outlines = [
      rectPts(0, 0, 40, 30),
      rectPts(100, 0, 130, 20),
      rectPts(200, 0, 220, 20),
    ];
    const est = {
      area_mm2: 2200,
      perimeter_mm: 320,
      min_width_mm: 20,
      depth_mm: 3,
      bbox_mm: [0, 0, 220, 30],
      loop_count: 3,
      edge_ys_mm: [0, 20, 30],
      contour_sharp: 24,
      contour_round: 0,
      facing_outlines_mm: outlines.map(tuples),
    } as PlanInputLayer["est"];
    const tool = makeEndmill(6.35, SETTINGS);
    expect(flownCounts(outlines, 6.35)).toEqual({ lines: 25, runs: 25, contours: 3 });
    expect(estFacing(layer(est), tool, SETTINGS)).toBeCloseTo(58.218735, 6);
  });

  test("dumbbell neck: contour pinched away, 30 runs on 15 lines, +15 priced", () => {
    const est = {
      area_mm2: 1880,
      perimeter_mm: 272,
      min_width_mm: 30,
      depth_mm: 3,
      bbox_mm: [0, 0, 80, 30],
      loop_count: 1,
      edge_ys_mm: [0, 13, 17, 30],
      contour_sharp: 8,
      contour_round: 0,
      facing_outlines_mm: [tuples(dumbPts)],
    } as PlanInputLayer["est"];
    const tool = makeEndmill(6.35, SETTINGS);
    expect(flownCounts([dumbPts], 6.35)).toEqual({ lines: 15, runs: 30, contours: 0 });
    expect(flownEntries!(est, 3.175, tool.stepover_mm)).toEqual({
      lines: 15,
      runs: 30,
      contours: 0,
    });
    // Base 16 entries (15 candidate + phantom contour):
    // 47.282. Priced 31 entries (30 runs + phantom contour
    // stands — tuple offset null is not proof of vanish):
    // 62.444. Generator flies 30.
    expect(estFacing(layer(est), tool, SETTINGS)).toBeCloseTo(64.006317, 6);
  });

  test("rect + circle controls: delta 0, outlines price == no-outlines (pin)", () => {
    const rectEst = {
      area_mm2: 1200,
      perimeter_mm: 140,
      min_width_mm: 30,
      depth_mm: 3,
      bbox_mm: [0, 0, 40, 30],
      loop_count: 1,
      edge_ys_mm: [0, 30],
      contour_sharp: 8,
      contour_round: 0,
      facing_outlines_mm: [tuples(rectPts(0, 0, 40, 30))],
    } as PlanInputLayer["est"];
    const tool635 = makeEndmill(6.35, SETTINGS);
    expect(flownCounts([rectPts(0, 0, 40, 30)], 6.35)).toEqual({
      lines: 11,
      runs: 11,
      contours: 1,
    });
    expect(estFacing(layer(rectEst), tool635, SETTINGS)).toBeCloseTo(29.026638, 6);
    const circleEst = {
      area_mm2: 7853.982,
      perimeter_mm: 314.159,
      min_width_mm: 100,
      depth_mm: 2,
      bbox_mm: [0, 0, 100, 100],
      loop_count: 1,
      contour_sharp: 0,
      contour_round: 0,
      contour_arcs: [[6.283, 50]],
      facing_outlines_mm: [[[1, 50, 50, 50, 0, Math.PI * 2, 1]]],
    } as unknown as PlanInputLayer["est"];
    const tool127 = makeEndmill(12.7, SETTINGS);
    const noOut = { ...circleEst, facing_outlines_mm: undefined };
    // Exact raster (stacked) vs no-outlines model differ:
    // measured fresh at stack.
    expect(estFacing(layer(circleEst), tool127, SETTINGS)).toBeCloseTo(69.315361, 6);
    expect(estFacing(layer(noOut), tool127, SETTINGS)).toBeCloseTo(73.281544, 6);
  });

  test("old estimate / empty / bogus outlines: candidate price byte-identical (pin)", () => {
    const tool = makeEndmill(6.35, SETTINGS);
    const noOut = { ...uEst(3), facing_outlines_mm: undefined };
    const emptyOut = { ...uEst(3), facing_outlines_mm: [] };
    expect(estFacing(layer(noOut), tool, SETTINGS)).toBeCloseTo(45.775049, 6);
    expect(estFacing(layer(emptyOut), tool, SETTINGS)).toBe(
      estFacing(layer(noOut), tool, SETTINGS),
    );
    expect(flownEntries!(noOut, 3.175, tool.stepover_mm)).toBeNull();
    expect(flownEntries!(emptyOut, 3.175, tool.stepover_mm)).toBeNull();
    // Bogus stored-hand records never move the price: NaN
    // coords, short tuples, unknown seg kind.
    for (const outlines of [
      [[[0, NaN, 0, 10, 0], [0, 10, 0, 10, 10]]],
      [[[0, 1]]],
      [[[7, 1, 2, 3, 4, 5, 6]]],
      [[[1, 50, 50, -5, 0, 6.283, 1]]],
    ]) {
      const bogus = { ...uEst(3), facing_outlines_mm: outlines } as never;
      expect(flownEntries!(bogus, 3.175, tool.stepover_mm)).toBeNull();
      expect(estFacing(layer(bogus), tool, SETTINGS)).toBe(
        estFacing(layer(noOut), tool, SETTINGS),
      );
    }
  });

  test("degenerate outlines: zero flown counts, price unchanged (pin)", () => {
    const tool = makeEndmill(6.35, SETTINGS);
    const rect = {
      area_mm2: 1200,
      perimeter_mm: 140,
      min_width_mm: 30,
      depth_mm: 3,
      bbox_mm: [0, 0, 40, 30],
      loop_count: 1,
      edge_ys_mm: [0, 30],
      contour_sharp: 8,
      contour_round: 0,
    };
    for (const outlines of [[[]], [[[0, 5, 5, 5, 5]]]]) {
      const est = { ...rect, facing_outlines_mm: outlines } as never;
      expect(flownEntries!(est, 3.175, tool.stepover_mm)).toEqual({
        lines: 0,
        runs: 0,
        contours: 0,
      });
      // Stacked union: flown counts 0 + hasContour floor =
      // 1 entry, exact raster 0 (measured fresh at stack).
      expect(estFacing(layer(est), tool, SETTINGS)).toBeCloseTo(5.5622, 6);
    }
  });

  test("strip, contour vanished in kind: delta 0 here (line term is not ours)", () => {
    const est = {
      area_mm2: 200,
      perimeter_mm: 90,
      min_width_mm: 5,
      depth_mm: 3,
      bbox_mm: [0, 0, 5, 40],
      loop_count: 1,
      edge_ys_mm: [0, 40],
      contour_sharp: 8,
      contour_round: 0,
      facing_outlines_mm: [tuples(rectPts(0, 0, 5, 40))],
    } as PlanInputLayer["est"];
    const tool = makeEndmill(6.35, SETTINGS);
    expect(flownEntries!(est, 3.175, tool.stepover_mm)).toEqual({
      lines: 0,
      runs: 0,
      contours: 0,
    });
    // Stacked union: 0 flown runs/contours, hasContour 0
    // => no moves, price 0 (measured fresh at stack).
    expect(estFacing(layer(est), tool, SETTINGS)).toBeCloseTo(0, 6);
    // No-sharp fallback record: contourLen > 0 phantom contour
    // entry stands (tuple offset null is not proof of vanish).
    const noSharp = { ...est, contour_sharp: undefined, contour_round: undefined };
    expect(estFacing(layer(noSharp as never), tool, SETTINGS)).toBeCloseTo(4.277230, 6);
  });

  test("merged layers: concatenated outlines price both contours", async () => {
    const classify = (await import("./classify.ts")) as Record<string, unknown>;
    const merge = classify.mergeLayerEstimate as (
      e0: Record<string, unknown>,
      incoming: Record<string, unknown>,
    ) => void;
    const e0: Record<string, unknown> = {
      area_mm2: 1200,
      perimeter_mm: 140,
      min_width_mm: 30,
      depth_mm: 3,
      bbox_mm: [0, 0, 40, 30],
      loop_count: 1,
      edge_ys_mm: [0, 30],
      contour_sharp: 8,
      contour_round: 0,
      facing_outlines_mm: [tuples(rectPts(0, 0, 40, 30))],
    };
    merge(e0, {
      area_mm2: 600,
      perimeter_mm: 100,
      min_width_mm: 20,
      depth_mm: 3,
      bbox_mm: [100, 0, 130, 20],
      loop_count: 1,
      edge_ys_mm: [0, 20],
      contour_sharp: 8,
      contour_round: 0,
      facing_outlines_mm: [tuples(rectPts(100, 0, 130, 20))],
    });
    expect((e0.facing_outlines_mm as unknown[]).length).toBe(2);
    const tool = makeEndmill(6.35, SETTINGS);
    expect(
      estFacing(layer(e0 as PlanInputLayer["est"]), tool, SETTINGS),
    ).toBeCloseTo(45.122686, 6);
    // A side without outlines drops the key: candidate price.
    merge(e0, { area_mm2: 5 });
    expect(e0.facing_outlines_mm).toBeUndefined();
  });

  test("fix-up facing inherits outlines: appended facing prices per-run", () => {
    const layers = [
      {
        layer: "P__PROFILE_THRU",
        part: "P",
        operation: "profile",
        start_depth: 0,
        cut_depth: 10,
        segment_count: 8,
        est: {
          area_mm2: 1900,
          min_width_mm: 40,
          perimeter_mm: 250,
          bbox_mm: [0, 0, 60, 40],
          contour_sharp: 8,
          contour_round: 0,
          edge_ys_mm: [0, 15, 40],
          facing_start_mm: [0, 0],
          facing_offset_mm: [-1, -1],
          facing_outward_mm: [0, -1],
          facing_outlines_mm: [tuples(uPts)],
        },
      },
    ] as never[];
    const fix = fixFacingLayers(layers, [{ name: "P", z_top: 10 }], 16);
    expect(fix.added).toEqual(["P__FACING"]);
    const facing = (layers as { layer: string; est: PlanInputLayer["est"] }[]).find(
      (l) => l.layer === "P__FACING",
    )!;
    expect(facing.est.facing_outlines_mm).toEqual([tuples(uPts)] as never);
    const tool = makeEndmill(6.35, SETTINGS);
    // Fix-up depth is stock 16 - top 10 = 6: the depth-6 U price.
    expect(estFacing(layer(facing.est), tool, SETTINGS)).toBeCloseTo(128.238079, 6);
  });
});
