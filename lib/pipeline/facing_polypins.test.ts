// V4.26 facingpolypins (facingcanon residual §4.5): the 3
// pre-existing base fails on the classify poly-outline
// surface. Census Dec 11, 2026 (base 92adf0bd, probe.ts):
// an empty outline [[]] is documented well-formed with zero
// counts (facingOutlinesWellFormed), but
// facingRasterReplication's bbox is ±Infinity for it and the
// hostile-height guard returns null for the WHOLE record —
// flown entries/raster length/line count fall back to the
// model instead of exact 0, and a mixed [rect, []] /
// [[], rect] record loses the rect's exact counts entirely
// (null vs lines/runs 11, rasterLen 370.369). Point and
// single-seg degenerate outlines already read zero counts.
// Separately the facing_merged_order producer pin predates
// facingpolyoutline: a poly seg expands to chord tuples
// (one outline), it no longer nulls facingOutlinesMm.
//
// M2 contract (RED on base): empty outlines contribute zero
// counts and never null the replication; bogus (NaN) and
// hostile-huge outlines still null (model fallback);
// absent / empty-list still null; poly producer pin updated
// to chord tuples. Degenerate estFacing price is the
// stacked-union pin 5.5622 (zero flown + hasContour floor).
//
// Run: bun test lib/pipeline/facing_polypins.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFacing,
  facingFlownEntries,
  facingFlownLineCount,
  facingFlownRasterLength,
  facingRasterEnds,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { facingOutlinesMm } from "./classify.ts";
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
const RECT = [
  [0, 0, 0, 40, 0],
  [0, 40, 0, 40, 30],
  [0, 40, 30, 0, 30],
  [0, 0, 30, 0, 0],
];
const estOf = (outlines: unknown): PlanInputLayer["est"] =>
  ({ facing_outlines_mm: outlines }) as PlanInputLayer["est"];
const R = 3.175;
const STEP = 2.54;

describe("facing degenerate/poly outline pins (V4.26 facingpolypins)", () => {
  test("empty outline: zero flown counts, exact 0 raster (not null)", () => {
    const est = estOf([[]]);
    expect(facingFlownEntries(est, R, STEP)).toEqual({
      lines: 0,
      runs: 0,
      contours: 0,
    });
    expect(facingFlownRasterLength(est, R, STEP)).toBe(0);
    expect(facingFlownLineCount(est, R, STEP)).toBe(0);
    expect(facingRasterEnds(est, R, STEP)).toBeNull();
    const two = estOf([[], []]);
    expect(facingFlownEntries(two, R, STEP)).toEqual({
      lines: 0,
      runs: 0,
      contours: 0,
    });
    expect(facingFlownRasterLength(two, R, STEP)).toBe(0);
  });

  test("mixed rect + empty outline: rect exact counts survive", () => {
    const rect = estOf([RECT]);
    const want = facingFlownEntries(rect, R, STEP);
    expect(want).toEqual({ lines: 11, runs: 11, contours: 1 });
    for (const outlines of [[RECT, []], [[], RECT]]) {
      const est = estOf(outlines);
      expect(facingFlownEntries(est, R, STEP)).toEqual(want);
      expect(facingFlownRasterLength(est, R, STEP)).toBe(
        facingFlownRasterLength(rect, R, STEP),
      );
      expect(facingRasterEnds(est, R, STEP)).toEqual(
        facingRasterEnds(rect, R, STEP),
      );
    }
  });

  test("point / single-seg degenerate: zero counts (pin)", () => {
    for (const outlines of [[[[0, 5, 5, 5, 5]]], [[[0, 0, 0, 40, 0]]]]) {
      const est = estOf(outlines);
      expect(facingFlownEntries(est, R, STEP)).toEqual({
        lines: 0,
        runs: 0,
        contours: 0,
      });
      expect(facingFlownRasterLength(est, R, STEP)).toBe(0);
    }
  });

  test("absent / empty list / bogus / hostile-huge: null fallback (pin)", () => {
    const huge = [
      [
        [0, 0, 0, 40, 0],
        [0, 40, 0, 40, 1e9],
        [0, 40, 1e9, 0, 1e9],
        [0, 0, 1e9, 0, 0],
      ],
    ];
    for (const outlines of [
      undefined,
      [],
      [[[0, Number.NaN, 0, 40, 0]]],
      huge,
      [RECT, [[0, Number.NaN, 0, 40, 0]]],
    ]) {
      const est = estOf(outlines);
      expect(facingFlownEntries(est, R, STEP)).toBeNull();
      expect(facingFlownRasterLength(est, R, STEP)).toBeNull();
    }
  });

  test("degenerate outline estFacing price: exact-zero pin", () => {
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
    const layer = (est: unknown): PlanInputLayer =>
      ({
        layer: "L",
        operation: "facing",
        start_depth: 0,
        cut_depth: 3,
        est,
      }) as PlanInputLayer;
    for (const outlines of [[[]], [[[0, 5, 5, 5, 5]]]]) {
      const est = { ...rect, facing_outlines_mm: outlines };
      expect(estFacing(layer(est), tool, SETTINGS)).toBeCloseTo(5.5622, 6);
    }
    const withRect = { ...rect, facing_outlines_mm: [RECT] };
    const rectEmpty = { ...rect, facing_outlines_mm: [RECT, []] };
    expect(estFacing(layer(rectEmpty), tool, SETTINGS)).toBe(
      estFacing(layer(withRect), tool, SETTINGS),
    );
  });

  test("facingOutlinesMm poly producer: chord tuples, one outline", () => {
    const poly = [
      { x: 0, y: 0 },
      { x: 40, y: 0 },
      { x: 40, y: 30 },
      { x: 0, y: 30 },
    ];
    expect(
      facingOutlinesMm([{ kind: "poly", pts: poly }] as never, poly),
    ).toEqual([
      [
        [0, 0, 0, 40, 0],
        [0, 40, 0, 40, 30],
        [0, 40, 30, 0, 30],
      ],
    ]);
    expect(facingOutlinesMm([] as never, poly)).toBeNull();
    expect(
      facingOutlinesMm(
        [
          { kind: "poly", pts: poly },
          { kind: "circle", c: { x: 50, y: 50 }, r: 50 },
        ] as never,
        poly,
      ),
    ).toBeNull();
  });

  test("cross-shift: JSON round-trip empty+rect identical", () => {
    const est = estOf([[], RECT]);
    const clone = JSON.parse(JSON.stringify(est)) as PlanInputLayer["est"];
    expect(facingFlownEntries(clone, R, STEP)).toEqual(
      facingFlownEntries(est, R, STEP),
    );
    expect(facingFlownEntries(clone, R, STEP)).toEqual({
      lines: 11,
      runs: 11,
      contours: 1,
    });
  });
});
