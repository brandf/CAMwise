// V4.26 facingrasterexactlen (facinglinecount residual §4):
// estFacing prices raster CUTTING length as candidate lines x
// meanRun (inset/(h-2*toolR), a Steiner-area model), not the
// flown run-length sum. The generator flies facingRaster runs
// whose total length the facingRasterEnds replication already
// computes line by line over facing_outlines_mm and discards.
//
// Census Dec 10, 2026 (base 919b377; battery log §0): exact -
// model = -41.945..+9.974 mm/layer/level over the five bench
// jobs, every facing layer in every plan (46 instances; the
// brief's -10.0..+41.9 was model - exact). Every production
// facing moves: container P02 EM12.70 -41.945 (Plan A/B -1.398 s),
// eight P01 -20.019 / P04 +9.974, real -11.481 x2, machined
// -4.842, kookabus +0.737/+0.519. Candidate == flown line count
// everywhere on the five jobs, so this is purely the run-length
// model error, not the linecount gap. Synthetic (generator
// primitives, below): rect40x30 +4.244, circle R50 -118.985,
// single line model 0 vs exact 30.494 (inset clamps at 0),
// tab +30.646, multi-outer -51.920, strip 0 == 0.
//
// M2 contract (RED on base): estFacing prices raster cutting
// from the exact flown run-length sum when the est carries
// facing_outlines_mm (facingFlownRasterLength over the
// facingRasterEnds replication, summed per outer, cached);
// no outlines / empty outline list keeps candidate x meanRun
// byte-identical. Entry/plunge/rapid pricing is untouched by
// this slice (the flown entry count is v426facinglinecount,
// stacked before this one — absolute-second pins below are
// only on shapes where candidate == flown, so they hold on
// either side of that stack; tab/multi/strip assert the
// length form only). Merged layers (outlines concatenated)
// and fix-up facings (outlines inherited) price exact through
// the same path. Island-clipped raster stays unpriced
// (facingisland decision: outlines are outer-only).
//
// Run: bun test lib/pipeline/facing_raster_exactlen.test.ts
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
// Rect 60x30 + 8-wide tab to y44 (the facing_linecount shape).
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
const rectEst = (): PlanInputLayer["est"] =>
  ({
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
/** Generator truth: flown raster run-length sum, per outer. */
function flownLength(outlines: Pt[][], diaMm: number, stepoverMm?: number): number {
  const tool = makeEndmill(diaMm, SETTINGS);
  const stepover = stepoverMm ?? Math.max(tool.stepover_mm, 0.1);
  let len = 0;
  for (const o of pocketGeometry(outlines.map(loopOf)).outers) {
    for (const ln of facingRaster(o, diaMm / 2, stepover)) {
      for (const [a, b] of ln.runs) len += b - a;
    }
  }
  return len;
}
/** The candidate x meanRun model estFacing prices on base. */
function modelLength(
  est: PlanInputLayer["est"],
  diaMm: number,
  stepoverMm?: number,
): number {
  const tool = makeEndmill(diaMm, SETTINGS);
  const stepover = stepoverMm ?? Math.max(tool.stepover_mm, 0.1);
  const toolR = diaMm / 2;
  const cand = facingLineYs(
    est.bbox_mm ?? null,
    est.edge_ys_mm ?? [],
    toolR,
    stepover,
  ).length;
  const h = est.bbox_mm ? est.bbox_mm[3] - est.bbox_mm[1] : 0;
  const inset = Math.max(
    0,
    (est.area_mm2 ?? 0) - (est.perimeter_mm ?? 0) * toolR + Math.PI * toolR * toolR,
  );
  return cand * (h > 2 * toolR ? inset / (h - 2 * toolR) : 0);
}
const flownRasterLength = (
  tp as Record<string, unknown>
).facingFlownRasterLength as
  | ((est: PlanInputLayer["est"], toolR: number, stepover: number) => number | null)
  | undefined;

describe("estFacing raster cutting = exact flown run length (V4.26 facingrasterexactlen)", () => {
  test("rect40x30 EM6.35: exact 370.369 vs model 366.125, price 28.885 -> 29.027", () => {
    const tool = makeEndmill(6.35, SETTINGS);
    const exact = flownLength([rectPts(0, 0, 40, 30)], 6.35);
    expect(exact).toBeCloseTo(370.369141, 6);
    expect(modelLength(rectEst(), 6.35)).toBeCloseTo(366.125217, 6);
    // Candidate == flown (11), 1 level, feed 30: the whole
    // delta is cutting, +4.243923/30 s.
    expect(estFacing(layer(rectEst()), tool, SETTINGS)).toBeCloseTo(29.026638, 6);
    expect(typeof flownRasterLength).toBe("function");
    expect(flownRasterLength!(rectEst(), 3.175, tool.stepover_mm)).toBeCloseTo(exact, 9);
  });

  test("circle R50 EM12.70: exact 1183.755 vs model 1302.740, price 73.282 -> 69.315", () => {
    const est = {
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
    const tool = makeEndmill(12.7, SETTINGS);
    const loop: Loop = {
      layer: "FACING",
      closed: true,
      segs: [{ kind: "arc", c: { x: 50, y: 50 }, r: 50, a0: 0, a1: Math.PI * 2, ccw: true }],
    };
    let exact = 0;
    for (const o of pocketGeometry([loop]).outers) {
      for (const ln of facingRaster(o, 6.35, tool.stepover_mm)) {
        for (const [a, b] of ln.runs) exact += b - a;
      }
    }
    expect(exact).toBeCloseTo(1183.754883, 6);
    expect(modelLength(est, 12.7)).toBeCloseTo(1302.74038, 5);
    // Candidate == flown (19), 1 level: -118.985497/30 s.
    expect(estFacing(layer(est), tool, SETTINGS)).toBeCloseTo(69.315361, 6);
    expect(flownRasterLength!(est, 6.35, tool.stepover_mm)).toBeCloseTo(exact, 9);
  });

  test("single line 40x9.565 stepover 20: model clamps to 0, exact 30.494 priced", () => {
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
    expect(modelLength(est, 9.525, 20)).toBe(0);
    expect(flownLength([rectPts(0, 0, 40, 9.565)], 9.525, 20)).toBeCloseTo(30.494141, 6);
    // Candidate == flown (1): 4.315133 + 30.494141/30.
    expect(estFacing(layer(est), tool, SETTINGS)).toBeCloseTo(5.331605, 6);
    expect(flownRasterLength!(est, 4.7625, 20)).toBeCloseTo(30.494141, 6);
  });

  test("tab EM9.525: exact 354.677 vs model 324.031 (length form; entries are linecount's)", () => {
    const tool = makeEndmill(9.525, SETTINGS);
    expect(flownLength([tab], 9.525)).toBeCloseTo(354.676758, 6);
    expect(modelLength(tabEst(6), 9.525)).toBeCloseTo(324.031171, 6);
    expect(flownRasterLength!(tabEst(6), 4.7625, tool.stepover_mm)).toBeCloseTo(
      354.676758,
      6,
    );
  });

  test("multi-outer EM6.35: exact sum 536.059 vs union model 587.979; merged outlines same", async () => {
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
    expect(flownLength(outlines, 6.35)).toBeCloseTo(536.058594, 6);
    expect(modelLength(est, 6.35)).toBeCloseTo(587.978851, 6);
    expect(flownRasterLength!(est, 3.175, tool.stepover_mm)).toBeCloseTo(536.058594, 6);
    // Merged layers concatenate outlines: same exact sum.
    const classify = (await import("./classify.ts")) as Record<string, unknown>;
    const merge = classify.mergeLayerEstimate as (
      e0: Record<string, unknown>,
      incoming: Record<string, unknown>,
    ) => void;
    const e0: Record<string, unknown> = { ...(rectEst() as object) };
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
    expect(
      flownRasterLength!(e0 as PlanInputLayer["est"], 3.175, tool.stepover_mm),
    ).toBeCloseTo(536.058594, 6);
    // A side without outlines drops the key: model price.
    merge(e0, { area_mm2: 5 });
    expect(e0.facing_outlines_mm).toBeUndefined();
    expect(flownRasterLength!(e0 as PlanInputLayer["est"], 3.175, tool.stepover_mm)).toBeNull();
  });

  test("strip 5x40 EM6.35: nothing flies, exact 0 == model 0 (length pin)", () => {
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
    expect(flownLength([rectPts(0, 0, 5, 40)], 6.35)).toBe(0);
    expect(modelLength(est, 6.35)).toBe(0);
    expect(flownRasterLength!(est, 3.175, tool.stepover_mm)).toBe(0);
  });

  test("old estimate / empty outline list: model price byte-identical (pin)", () => {
    const tool = makeEndmill(9.525, SETTINGS);
    const noOut = { ...tabEst(6), facing_outlines_mm: undefined };
    const emptyOut = { ...tabEst(6), facing_outlines_mm: [] };
    expect(estFacing(layer(noOut), tool, SETTINGS)).toBeCloseTo(70.703211, 6);
    expect(estFacing(layer(emptyOut), tool, SETTINGS)).toBe(
      estFacing(layer(noOut), tool, SETTINGS),
    );
  });

  test("absent/degenerate/bogus outlines: null absent, 0 degenerate (no crash)", () => {
    const tool = makeEndmill(6.35, SETTINGS);
    const noOut = { ...rectEst(), facing_outlines_mm: undefined };
    const emptyOut = { ...rectEst(), facing_outlines_mm: [] };
    expect(flownRasterLength!(noOut, 3.175, tool.stepover_mm)).toBeNull();
    expect(flownRasterLength!(emptyOut, 3.175, tool.stepover_mm)).toBeNull();
    // Stored-hand degenerate outlines fly nothing: exact 0,
    // coherent with the flown line count form.
    const emptyOutline = { ...rectEst(), facing_outlines_mm: [[]] };
    const pointOutline = { ...rectEst(), facing_outlines_mm: [[[0, 0, 0, 0, 0]]] };
    const nanOutline = {
      ...rectEst(),
      facing_outlines_mm: [[[0, Number.NaN, 0, 40, 0]]],
    };
    expect(flownRasterLength!(emptyOutline as never, 3.175, tool.stepover_mm)).toBe(0);
    expect(flownRasterLength!(pointOutline as never, 3.175, tool.stepover_mm)).toBe(0);
    expect(flownRasterLength!(nanOutline as never, 3.175, tool.stepover_mm)).toBeNull(); // well-formed guard (perouter) covers rasterLen: bogus => model
  });

  test("fix-up facing inherits outlines: appended facing prices exact length", () => {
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
    expect(flownRasterLength!(facing.est, 4.7625, tool.stepover_mm)).toBeCloseTo(
      354.676758,
      6,
    );
  });

  test("cache is stepover-keyed: repeat and clone agree, other stepover differs", () => {
    const est = rectEst();
    const a = flownRasterLength!(est, 3.175, 2.54);
    expect(a).toBeCloseTo(flownLength([rectPts(0, 0, 40, 30)], 6.35, 2.54), 9);
    expect(flownRasterLength!(est, 3.175, 2.54)).toBe(a);
    expect(flownRasterLength!({ ...est }, 3.175, 2.54)).toBe(a);
    const b = flownRasterLength!(est, 3.175, 5.08);
    expect(b).toBeCloseTo(flownLength([rectPts(0, 0, 40, 30)], 6.35, 5.08), 9);
    expect(b).not.toBe(a);
    expect(flownRasterLength!(est, 3.175, 2.54)).toBe(a);
  });
});
