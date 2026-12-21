// estPocketIsland child shape model: rect child priced as a
// circle (islandcollapse §4.6, v426islandchildshape).
//
// A child ring set's centre/radius/start come from its bbox
// as a circle: ring k starts at centre + (r - dK)*startDir
// and chained rings connect over one stepover. Ring LENGTHS
// are already shape-true (perim - shrink*dK: a rect's shrink
// 8 is exact), but a rectangular child's rings start at the
// offset corner — start_mm (the classifier's first vertex)
// moved inward dK on each axis — and chain connectors run
// corner-to-corner, sqrt(2)*stepover. The circle model
// under-prices both the entry rapid and every connector.
//
// Measured §0 (battery_v426islandchildshape_2026-12-10.log,
// probe ~/workspace/tmp-scratch/v426islandchildshape/probe.ts
// + probe2.ts, outer circle R40 / island R25 / child
// variants, EM6.35 feed 30 plunge 10 stepover 2.54 stepdown
// 3, depth 3 one level, gap 5; generator toolpathsEnvelope,
// flown nominal feed/30 + plunge/10 + rapid/50, no-child
// est 48.969 / flown 48.769; child records classifier-true:
// start at the first vertex):
//   rect 20x20 (start SW corner): est incr 6.747, flown
//     6.863 — gap 0.116 = connectors 2*(sqrt2-1)*2.54 mm
//     feed (0.070) + entry rapid 35.659 vs circle-model
//     33.351 (0.046). Ring lengths exact both sides.
//   rect 30x20 / 20x30: est 9.518 / 9.395, flown 9.628 /
//     9.555 (aspect moves the corner, hence the rapid).
//   rect 12x12 / 24x24: est 2.939 / 9.318, flown 2.992 /
//     9.485. Start corner NE: est 6.557, flown 6.599.
//   circle R10 / R6: est = flown (5.382 / 2.503) — the
//     circle model is exact where the child is circular.
// Census: no child_outers in any of the five bench jobs, so
// the production delta on the five jobs is zero; the gap is
// synthetic-but-real geometry the classifier emits whenever
// a rect child nests in an island.
//
// The rect form is recoverable from stored fields alone:
// start_mm at a bbox corner, perimeter = 2(w+h), shrink = 8
// (classifier rounds all to 3 dp). Anything else — circle,
// rounded rect, polygon, hand/bogus record — keeps today's
// circle model byte-identical; no new field.
//
// Run: bun test lib/pipeline/est_pocket_island_child_shape.test.ts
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
// EM6.35: feed 30, plunge 10, stepover 2.54, stepdown 3.
const tool = makeEndmill(6.35, st);

type Child = {
  bbox_mm: [number, number, number, number];
  perimeter_mm: number;
  shrink: number;
  start_mm: [number, number];
  collapse_mm?: number;
};

// Classifier-true rect record: start at the first vertex
// (SW corner unless overridden), shrink 8, collapse
// min(w,h)/2 + 0.026 as loopCollapseMm measures it.
const rect = (
  w: number,
  h: number,
  start: [number, number] = [50 - w / 2, 50 - h / 2],
  extra: Partial<Child> = {},
): Child => ({
  bbox_mm: [50 - w / 2, 50 - h / 2, 50 + w / 2, 50 + h / 2],
  perimeter_mm: 2 * (w + h),
  shrink: 8,
  start_mm: start,
  collapse_mm: Math.min(w, h) / 2 + 0.026,
  ...extra,
});

const circ = (r: number): Child => ({
  bbox_mm: [50 - r, 50 - r, 50 + r, 50 + r],
  perimeter_mm: Math.round(2 * Math.PI * r * 1000) / 1000,
  shrink: 6.283,
  start_mm: [50 + r, 50],
  collapse_mm: r + 0.001,
});

// Outer R40 / island R25 as the classifier emits them; the
// child sits inside the island. Depth 3 = one level.
function layer(children: Child[] = []): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 3,
    est: {
      area_mm2: 3063.053,
      perimeter_mm: 251.327,
      min_width_mm: 15,
      depth_mm: 3,
      corner_angles_deg: [],
      bbox_mm: [10, 10, 90, 90],
      shrink: 6.283,
      loop_count: 1,
      notches: [],
      island_count: 1,
      islands: [
        {
          perim_mm: 157.08,
          bbox_mm: [25, 25, 75, 75],
          start_mm: [75, 50],
          outward_mm: [1, 0],
        },
      ],
      start_mm: [90, 50],
      winding_ccw: true,
      ...(children.length ? { child_outers: children } : {}),
    },
  };
}

const incr = (children: Child[]) =>
  estPocket(layer(children), tool, st, null, 0, 0) -
  estPocket(layer([]), tool, st, null, 0, 0);

describe("estPocketIsland: rect child shape model", () => {
  test("rect 20x20 prices its corner starts and diagonal connectors", () => {
    // Flown incr 6.863; circle model 6.747.
    expect(incr([rect(20, 20)])).toBeCloseTo(6.863, 3);
  });

  test("aspect moves the corner: rect 30x20 and 20x30", () => {
    // Flown 9.628 / 9.555; circle model 9.518 / 9.395.
    expect(incr([rect(30, 20)])).toBeCloseTo(9.628, 3);
    expect(incr([rect(20, 30)])).toBeCloseTo(9.555, 3);
  });

  test("size sweep: rect 12x12 and 24x24", () => {
    // Flown 2.992 / 9.485; circle model 2.939 / 9.318.
    expect(incr([rect(12, 12)])).toBeCloseTo(2.992, 3);
    expect(incr([rect(24, 24)])).toBeCloseTo(9.485, 3);
  });

  test("start corner is the record's: NE start prices NE corner", () => {
    // Flown 6.599 (rapid to (56.825,56.825)); circle 6.557.
    expect(incr([rect(20, 20, [60, 60])])).toBeCloseTo(6.599, 3);
  });

  test("absent collapse still gets the rect form (stored record)", () => {
    // Shape reads bbox/perimeter/shrink/start only; the
    // collapse cap is a separate signal. Flown 6.863.
    const c = rect(20, 20);
    delete c.collapse_mm;
    expect(incr([c])).toBeCloseTo(6.863, 3);
  });

  test("circle child unchanged: circle model is exact there", () => {
    expect(incr([circ(10)])).toBeCloseTo(5.382, 3);
  });

  test("mid-edge start is not a rect record: circle model stands", () => {
    // Hand/stored record whose start is no corner — the
    // rect form is not provable, price as today (6.507).
    expect(incr([rect(20, 20, [60, 50])])).toBeCloseTo(6.507, 3);
  });

  test("bogus shrink/perimeter at a corner: circle model stands", () => {
    // Corner start alone proves nothing: shrink 6.283 or a
    // circle perimeter keeps today's pricing byte-identical.
    expect(incr([rect(20, 20, [40, 40], { shrink: 6.283 })]))
      .toBeCloseTo(7.910, 3);
    expect(incr([rect(20, 20, [40, 40], { perimeter_mm: 62.832 })]))
      .toBeCloseTo(4.566, 3);
    expect(incr([rect(20, 20, [40, 40], { shrink: Number.NaN })]))
      .toBeCloseTo(7.910, 3);
  });

  test("degenerate zero-width child prices nothing", () => {
    expect(
      incr([
        {
          bbox_mm: [50, 40, 50, 60],
          perimeter_mm: 40,
          shrink: 8,
          start_mm: [50, 40],
          collapse_mm: 0.026,
        },
      ]),
    ).toBeCloseTo(0.661, 3); // plungefallthroughentries b537ff6a sole mover (bisect chunk53): guard-fail fallthrough prices proven island contour entries; child rings none
  });
});
