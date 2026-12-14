// V4.26 facingabovebandmeanrun
// (facingabovebandmiss §4.2 first residual): inset > 0
// meanRun underprice above band. A wide/square full
// rectangle h > 2*toolR, w >= h, whose Steiner inset no
// longer clamps ((w-2toolR)(h-2toolR) > (4-pi)toolR^2)
// prices rasterLen = candidate lines x meanRun with
// meanRun = inset/(h-2toolR) = (w-2toolR) -
// (4-pi)toolR^2/(h-2toolR), while the generator flies
// snapped runs of w-2toolR+0.02 — a per-line deficit of
// (4-pi)toolR^2/(h-2toolR)+0.02 that is huge just past
// the clamp edge and decays to the constant
// (4-pi)toolR^2/stepover raster deficit at large h
// (rect EM6.35 depth5: 40x6.61 outlines 16.362656 vs
// model 11.922419; 40x6.7 16.378256 vs 13.079111;
// 40x10 21.456518 vs 20.978381; 100x6.5 32.343590 vs
// 24.649127; 10x10 11.456518 vs 10.978381). Candidate
// entries can miss too (extra edge_ys overcount), so
// entries price the replicated flown lines + 1 contour
// entry (offsetLoop rect inset survives h > 2toolR).
// Disjoint from aboveBandMiss (inset-clamp <=),
// transposed below-band (h < 2toolR), wide/square
// degenerate (h = 2toolR), tall degenerate/boundary/
// strip/narrowband (w-side, h > w), discband (proven
// disc). Non-rect above-band forms stay shape-dependent
// residual; tall meanRun stays residual.
//
// M2 contract (RED on base): no flown outlines, loop_count
// 1, bboxW >= bboxH > 2*toolR, inset > 0, raw
// area/perimeter prove the full rectangle, min_width
// consistent => rasterLen is replicated flown lines x
// snapped run length (generator line collection for a
// rect + 0.5-grid sample/keep(toolR-0.01) snap) and
// entries are flown lines + 1, contour length untouched.
// Else byte-identical.
//
// Run: bun test lib/pipeline/facing_above_band_meanrun.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFacing,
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
const SETTINGS = toolplanSettings(CFG);

const layer = (est: PlanInputLayer["est"]): PlanInputLayer => ({
  layer: "L",
  operation: "facing",
  start_depth: 0,
  cut_depth: est.depth_mm ?? 0,
  est,
});

function shapeEst(
  pts: [number, number][],
  outlines: boolean,
  extra: Record<string, unknown> = {},
): PlanInputLayer["est"] {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  let area = 0;
  let per = 0;
  pts.forEach((p, i) => {
    const q = pts[(i + 1) % pts.length]!;
    area += p[0] * q[1] - q[0] * p[1];
    per += Math.hypot(q[0] - p[0], q[1] - p[1]);
  });
  const bbox = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  const est = {
    area_mm2: Math.abs(area) / 2,
    perimeter_mm: per,
    min_width_mm: Math.min(bbox[2]! - bbox[0]!, bbox[3]! - bbox[1]!),
    depth_mm: 5,
    bbox_mm: bbox,
    loop_count: 1,
    edge_ys_mm: [...new Set(ys)],
    contour_sharp: 8,
    contour_round: 0,
    ...extra,
  } as unknown as PlanInputLayer["est"];
  if (outlines) {
    (est as { facing_outlines_mm?: number[][][] }).facing_outlines_mm = [
      pts.map((p, i) => {
        const q = pts[(i + 1) % pts.length]!;
        return [0, p[0], p[1], q[0], q[1]];
      }),
    ];
  }
  return est;
}

const rect = (w: number, h: number, x0 = 0, y0 = 0): [number, number][] => [
  [x0, y0],
  [x0 + w, y0],
  [x0 + w, y0 + h],
  [x0, y0 + h],
];
const price = (pts: [number, number][], outlines: boolean, dia = 6.35, extra = {}) =>
  estFacing(layer(shapeEst(pts, outlines, extra)), makeEndmill(dia, SETTINGS), SETTINGS);

describe("facing above-band inset>0 meanRun underprice h > 2toolR wide/square full rect", () => {
  test("wide rect above clamp edge prices snapped raster + contour entry", () => {
    // No-outlines model == outlines price.
    expect(price(rect(40, 6.7), false)).toBeCloseTo(16.378256, 5);
    expect(price(rect(40, 6.7), true)).toBeCloseTo(16.378256, 5);
    // Clamp edge out: inset just positive.
    expect(price(rect(40, 6.61), false)).toBeCloseTo(16.362656, 5);
    expect(price(rect(40, 7), false)).toBeCloseTo(16.430256, 5);
    expect(price(rect(40, 8), false)).toBeCloseTo(16.60359, 5);
    expect(price(rect(40, 10), false)).toBeCloseTo(21.456518, 5);
    expect(price(rect(40, 20), false)).toBeCloseTo(41.214897, 5);
    expect(price(rect(40, 40), false)).toBeCloseTo(80.731655, 5);
    // Widths / square.
    expect(price(rect(100, 6.5), false)).toBeCloseTo(32.34359, 5);
    expect(price(rect(20, 10), false)).toBeCloseTo(14.789851, 5);
    expect(price(rect(10, 10), false)).toBeCloseTo(11.456518, 5);
    expect(price(rect(12, 12), false)).toBeCloseTo(15.109446, 5);
  });

  test("cross-shift: phase, tool, depth, sharp-absent, contour scalars", () => {
    expect(price(rect(40, 6.7, 1.27, 2.5), false)).toBeCloseTo(16.378256, 5);
    expect(price(rect(40, 6.7, 0, 1.27), false)).toBeCloseTo(16.378256, 5);
    expect(price(rect(40, 3.6), false, 3.175)).toBeCloseTo(60.602372, 5);
    expect(price(rect(40, 14.5), false, 12.7)).toBeCloseTo(15.037778, 5);
    expect(price(rect(40, 6.7), false, 6.35, { depth_mm: 6 })).toBeCloseTo(16.758256, 5);
    // Sharp-absent fallback contour kept (= outlines price).
    const sharpAbsent = { contour_sharp: undefined, contour_round: undefined };
    expect(price(rect(40, 6.7), false, 6.35, sharpAbsent)).toBeCloseTo(16.741649, 5);
    // Inward-max zeroes contourLen; flown contour entry still prices.
    expect(price(rect(40, 6.7), false, 6.35, { contour_inward_max_mm: 3 })).toBeCloseTo(11.932523, 5);
    // Extra edge_ys candidate line is not a flown line.
    expect(price(rect(40, 6.7), false, 6.35, { edge_ys_mm: [0, 3, 6.7] })).toBeCloseTo(16.378256, 5);
    expect(price(rect(40, 6.7), false, 6.35, { min_width_mm: undefined })).toBeCloseTo(16.378256, 5);
    expect(price(rect(40, 6.7), false, 6.35, { edge_ys_mm: undefined })).toBeCloseTo(16.378256, 5);
  });

  test("controls: clamp cell, at/below 2toolR, tall, non-rect byte-identical", () => {
    // Inset-clamp sibling cell (<=): candidate price stands here.
    expect(price(rect(40, 6.607), false)).toBeCloseTo(11.872813, 5);
    // Degenerate / below-band sibling cells.
    expect(price(rect(40, 6.35), false)).toBe(0);
    expect(price(rect(40, 6.349), false)).toBe(0);
    // Tall narrowband/boundary form (h > w > 2toolR).
    expect(price(rect(6.7, 40), false)).toBeCloseTo(42.714578, 5);
    // Non-rect above-band: candidate price stands, shape residual.
    const L: [number, number][] = [[0,0],[40,0],[40,3],[20,3],[20,6.7],[0,6.7]];
    const chamfer: [number, number][] = [[0.05,0],[39.95,0],[40,0.05],[40,6.65],[39.95,6.7],[0.05,6.7],[0,6.65],[0,0.05]];
    const notch: [number, number][] = [[0,0],[40,0],[40,6.7],[22,6.7],[22,5.7],[18,5.7],[18,6.7],[0,6.7]];
    expect(price(L, false)).toBeCloseTo(14.150533, 5);
    expect(price(chamfer, false)).toBeCloseTo(13.211101, 5);
    expect(price(notch, false)).toBeCloseTo(14.283867, 5);
  });

  test("hostile scalars keep candidate price", () => {
    expect(price(rect(40, 6.7), false, 6.35, { loop_count: 2 })).toBeCloseTo(13.079111, 5);
    expect(price(rect(40, 6.7), false, 6.35, { area_mm2: 999 })).toBeCloseTo(13.079111, 5);
    expect(price(rect(40, 6.7), false, 6.35, { area_mm2: undefined })).toBeCloseTo(11.888933, 5);
    expect(price(rect(40, 6.7), false, 6.35, { perimeter_mm: 999 })).toBeCloseTo(72.262267, 5);
    expect(price(rect(40, 6.7), false, 6.35, { perimeter_mm: undefined })).toBeCloseTo(119.341302, 5);
    expect(price(rect(40, 6.7), false, 6.35, { min_width_mm: 1 })).toBeCloseTo(6.371778, 5);
    expect(price(rect(40, 6.7), false, 6.35, { min_width_mm: 20 })).toBeCloseTo(13.079111, 5);
    // Contour fields inconsistent with a full rectangle
    // (arc-bearing rounded form, sharp/round mismatch):
    // candidate price stands.
    expect(price(rect(40, 6.7), false, 6.35, {
      contour_arcs: [[1.571, 4], [1.571, 4], [1.571, 4], [1.571, 4]],
    })).toBeCloseTo(11.748998, 5);
    expect(price(rect(40, 6.7), false, 6.35, { contour_sharp: 0 })).toBeCloseTo(14.772445, 5);
    expect(price(rect(40, 6.7), false, 6.35, { contour_round: 5 })).toBeCloseTo(14.137445, 5);
  });
});
