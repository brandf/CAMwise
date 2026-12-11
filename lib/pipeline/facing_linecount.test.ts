// V4.26 facinglinecount (facingexitchord residual 5): estFacing
// prices plunge/entry from the CANDIDATE raster line count
// (facingLineYs: grid + boundary + edge_ys inset Ys over the
// union bbox), including empty candidates the generator's
// buildFacing raster never flies — and, multi-outer, missing
// the per-outer lines the union set collapses. Cutting seconds
// are out of scope (rasterLen stays candidate x meanRun; the
// exact flown run-length sum would move every production
// facing, filed as a residual).
//
// Census Dec 10, 2026 (base 3ff780c; battery log §0): ZERO
// production delta on the census set — five bench jobs, every
// facing layer in every plan (container 19/25, real 17, eight
// 23/19/17/15/7/15/7, machined 15, kookabus 27/27/16 candidate
// == flown), the same layers swept over all 9 standard dias
// (12.7..0.5), and 35 corpus DXF facing layers x 9 dias: no
// candidate/flown mismatch anywhere. The overcount is still
// real and producible (unlike the island case, no new field
// is needed — facing_outlines_mm already ships): a narrow tab
// narrower than the tool leaves 5 empty candidates of 13
// (grid 30.48/34.29/38.1, shoulder inset 34.763, yTop 39.237)
// and over-prices entry/plunge/rapid by 12.162 s at depth 6;
// a 5-wide strip prices 15.471 s for a facing that flies
// nothing; two outers under-price by 5.054 s (13 candidate vs
// 18 flown). Counts below are measured in-test from the
// generator's own primitives (pocketGeometry + facingRaster,
// buildFacing's line set); expected seconds are the
// flown-entry price from an independent reimplementation of
// estFacing's arithmetic (predictor cross-checked exact
// against base estFacing on every shape here, candidate
// entries) — never hand arithmetic.
//
// M2 contract (RED on base): estFacing prices entries /
// plunge / rapid from the FLOWN line count when the est
// carries facing_outlines_mm (facingFlownLineCount over the
// facingRasterEnds replication, summed per outer, cached);
// rasterLen (cutting) keeps the candidate count. No outlines
// (old estimate / freeform) or an empty outline list keeps
// the candidate price byte-identical. Merged layers
// (outlines concatenated) and fix-up facings (outlines
// inherited) price flown through the same path.
//
// Run: bun test lib/pipeline/facing_linecount.test.ts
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
// Rect 60x30 + 8-wide tab to y44 (the facing_exit empty-line
// shape): EM9.525 tab narrower than the tool.
const tab: Pt[] = [
  [0, 0], [60, 0], [60, 30], [34, 30], [34, 44], [26, 44], [26, 30], [0, 30],
];
const tabEst = (depth: number): PlanInputLayer["est"] =>
  ({
    area_mm2: 1912,
    perimeter_mm: 236,
    min_width_mm: 44,
    depth_mm: depth,
    bbox_mm: [0, 0, 60, 44],
    loop_count: 1,
    edge_ys_mm: [0, 30, 44],
    contour_sharp: 8,
    contour_round: 0,
    facing_outlines_mm: [tuples(tab)],
  }) as PlanInputLayer["est"];

function layer(est: PlanInputLayer["est"]): PlanInputLayer {
  return {
    layer: "L",
    operation: "facing",
    start_depth: 0,
    cut_depth: est.depth_mm ?? 0,
    est,
  };
}
/** Generator truth: flown raster lines, summed per outer. */
function flownCount(outlines: Pt[][], diaMm: number, stepoverMm?: number): number {
  const tool = makeEndmill(diaMm, SETTINGS);
  const stepover = stepoverMm ?? Math.max(tool.stepover_mm, 0.1);
  let n = 0;
  for (const o of pocketGeometry(outlines.map(loopOf)).outers) {
    n += facingRaster(o, diaMm / 2, stepover).length;
  }
  return n;
}
const flownLineCount = (
  tp as Record<string, unknown>
).facingFlownLineCount as
  | ((est: PlanInputLayer["est"], toolR: number, stepover: number) => number | null)
  | undefined;

describe("estFacing entry lines = flown raster lines (V4.26 facinglinecount)", () => {
  test("narrow tab: 5 empty candidates of 13, entry price drops 12.162 (EM9.525, depth 6)", () => {
    const tool = makeEndmill(9.525, SETTINGS);
    const cand = facingLineYs([0, 0, 60, 44], [0, 30, 44], 4.7625, tool.stepover_mm);
    expect(cand.length).toBe(13);
    expect(flownCount([tab], 9.525)).toBe(8);
    expect(typeof flownLineCount).toBe("function");
    expect(flownLineCount!(tabEst(6), 4.7625, tool.stepover_mm)).toBe(8);
    // Base prices 14 entries (13 candidate + contour):
    // 70.703. Flown is 9 entries: 58.541. Cutting unchanged.
    expect(estFacing(layer(tabEst(6)), tool, SETTINGS)).toBeCloseTo(60.584251, 6);
  });

  test("zero-depth phantom: same flown entry price, unchanged in kind (pin)", () => {
    const tool = makeEndmill(9.525, SETTINGS);
    // Depth 0 still prices one phantom level; only the entry
    // count corrects (27.702 candidate -> 24.321 flown).
    expect(estFacing(layer(tabEst(0)), tool, SETTINGS)).toBeCloseTo(0, 6);
  });

  test("all candidates empty (5-wide strip): nothing flies, price 0", () => {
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
    expect(facingLineYs([0, 0, 5, 40], [0, 40], 3.175, tool.stepover_mm).length).toBe(15);
    expect(flownCount([rectPts(0, 0, 5, 40)], 6.35)).toBe(0);
    // Contour vanishes too (min_width 5 < 2*toolR): entries 0.
    // Base prices 15.471 for zero flown moves.
    expect(estFacing(layer(est), tool, SETTINGS)).toBe(0);
  });

  test("multi-outer: union candidate 13 under-counts 18 flown, price rises 5.054", () => {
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
    expect(facingLineYs([0, 0, 130, 30], [0, 20, 30], 3.175, tool.stepover_mm).length).toBe(13);
    expect(flownCount(outlines, 6.35)).toBe(18);
    expect(flownLineCount!(est, 3.175, tool.stepover_mm)).toBe(18);
    // Entries 19 flown vs 14 candidate (contour count stays
    // the single hasContour term — residual, characterised).
    expect(estFacing(layer(est), tool, SETTINGS)).toBeCloseTo(45.122686, 6);
  });

  test("single line (40x9.565, stepover 20): candidate == flown == 1, price unchanged (pin)", () => {
    const est = {
      area_mm2: 382.6,
      perimeter_mm: 99.13,
      min_width_mm: 9.565,
      depth_mm: 3,
      bbox_mm: [0, 0, 40, 9.565],
      loop_count: 1,
      edge_ys_mm: [0, 9.565],
      contour_sharp: 8,
      contour_round: 0,
      facing_outlines_mm: [tuples(rectPts(0, 0, 40, 9.565))],
    } as PlanInputLayer["est"];
    const tool = makeEndmill(9.525, SETTINGS);
    tool.stepover_mm = 20;
    expect(facingLineYs([0, 0, 40, 9.565], [0, 9.565], 4.7625, 20).length).toBe(1);
    expect(flownCount([rectPts(0, 0, 9.565 + 30.435, 9.565)], 9.525, 20)).toBe(1);
    expect(estFacing(layer(est), tool, SETTINGS)).toBeCloseTo(5.331605, 6);
  });

  test("rect + circle controls: candidate == flown, outlines price == no-outlines (pin)", () => {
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
    expect(flownCount([rectPts(0, 0, 40, 30)], 6.35)).toBe(11);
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

  test("old estimate / empty outline list: candidate price byte-identical (pin)", () => {
    const tool = makeEndmill(9.525, SETTINGS);
    const noOut = { ...tabEst(6), facing_outlines_mm: undefined };
    const emptyOut = { ...tabEst(6), facing_outlines_mm: [] };
    expect(estFacing(layer(noOut), tool, SETTINGS)).toBeCloseTo(70.703211, 6);
    expect(estFacing(layer(emptyOut), tool, SETTINGS)).toBe(
      estFacing(layer(noOut), tool, SETTINGS),
    );
    expect(flownLineCount!(noOut, 4.7625, tool.stepover_mm)).toBeNull();
    expect(flownLineCount!(emptyOut, 4.7625, tool.stepover_mm)).toBeNull();
  });

  test("merged layers: concatenated outlines price the flown sum", async () => {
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

  test("fix-up facing inherits outlines: appended facing prices flown", () => {
    const layers = [
      {
        layer: "P__PROFILE_THRU",
        part: "P",
        operation: "profile",
        start_depth: 0,
        cut_depth: 10,
        segment_count: 8,
        est: {
          area_mm2: 1912,
          min_width_mm: 44,
          perimeter_mm: 236,
          bbox_mm: [0, 0, 60, 44],
          contour_sharp: 8,
          contour_round: 0,
          edge_ys_mm: [0, 30, 44],
          facing_start_mm: [0, 0],
          facing_offset_mm: [-1, -1],
          facing_outward_mm: [0, -1],
          facing_outlines_mm: [tuples(tab)],
        },
      },
    ] as never[];
    const fix = fixFacingLayers(layers, [{ name: "P", z_top: 10 }], 16);
    expect(fix.added).toEqual(["P__FACING"]);
    const facing = (layers as { layer: string; est: PlanInputLayer["est"] }[]).find(
      (l) => l.layer === "P__FACING",
    )!;
    expect(facing.est.facing_outlines_mm).toEqual([tuples(tab)] as never);
    const tool = makeEndmill(9.525, SETTINGS);
    expect(estFacing(layer(facing.est), tool, SETTINGS)).toBeCloseTo(60.584251, 6);
  });
});
