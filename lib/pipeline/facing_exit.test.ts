// V4.26 facingexitchord (exitanchor residual 2): the facing
// EXIT anchor prices the flown last raster run end, not a
// bbox chord/parity approximation.
//
// Measured first-hand Dec 10, 2026 on fresh home-config plans
// (base b19c0d3; probe: entryExit model vs the generator's
// first rapid / last feed per Plan A facing entry,
// toolpathsEnvelope on the fresh job dirs):
// - container P02 FACING (circle R50, EM12.70): exit error
//   42.716 mm — model (256.750, 126.350) = bbox right - toolR
//   on the top line; flown (214.034, 126.350), the snapped
//   right end of the short chord at yTop (halfwidth 0.934).
// - real P02 FACING (circle R23, EM6.35): 19.196 mm — model
//   (132.875, 69.175), flown (113.679, 69.175).
// - eight P04 FACING (EM6.35): 24.990 mm — model
//   (316.275, 63.175), flown (291.285, 63.175): the chord is
//   short AND the parity flips (empty candidate lines the
//   estimator counts, the generator drops).
// - eight P01 (circle R30): 26.093; P05 (circle R20): 16.245.
// - Rect-outline facings (eight P03/P06/P07/P08, kookabus
//   P02/P03): 0.010 mm — the keep() snap band (toolR - 0.01).
// - Entry errors unchanged by this slice (arc-start residual
//   4): kookabus home P02 0.762 / P03 0.606 mm measured fresh
//   (2.140/2.350 on the exitanchor verify layout/tool).
//
// Generator truth (toolpaths.ts buildFacing/facingRaster):
// contours first (all outers), then per outer a serpentine
// raster — lines in Y order, direction alternating per line
// and RESET per outer; only lines with runs exist (grid +
// boundary + horizontal-edge inset candidates whose runsAt
// is non-empty); a run's ends snap outward to the keep()
// boundary (inside, dist to wall >= toolR - 0.01). The flown
// exit is the last raster-bearing outer's last line's last
// run end (right end when the line count is odd, left end
// when even); no raster anywhere = the contour end = entry.
//
// M2 contract (RED on base): the classifier emits
// `facing_outlines_mm` on the facing est AND the profile est
// (the B16 edge_ys pattern, so fixFacingLayers copies it to
// an appended facing): a list of outlines, each a list of
// seg tuples — line [0, x1, y1, x2, y2], arc
// [1, cx, cy, r, a0, a1, ccw01] — coords rounded 3 dp,
// angles 6 dp. entryExit replicates facingRaster per outer
// from the outlines (cached per est/tool) and prices the
// flown exit; the no-contour entry prices the first run
// start. Old estimates without the field keep the
// chord/parity price byte-identical. mergeLayerEstimate
// concatenates outlines per outline (a side without the
// field drops the key — merged outlines unknown); the layout
// translation shifts line endpoints and arc centres.
//
// Run: bun test lib/pipeline/facing_exit.test.ts (pure).
import { describe, test, expect } from "bun:test";
import {
  entryExit,
  fixFacingLayers,
  makeEndmill,
  toolplanSettings,
  type AssignedEntry,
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

type SegTuple = number[];
const line = (x1: number, y1: number, x2: number, y2: number): SegTuple => [0, x1, y1, x2, y2];
const rect = (x0: number, y0: number, x1: number, y1: number): SegTuple[] => [
  line(x0, y0, x1, y0),
  line(x1, y0, x1, y1),
  line(x1, y1, x0, y1),
  line(x0, y1, x0, y0),
];
const circle = (cx: number, cy: number, r: number): SegTuple[] => [
  [1, cx, cy, r, 0, Math.PI * 2, 1],
];

function facingEntry(
  diaMm: number,
  est: Record<string, unknown>,
  stepoverMm?: number,
): AssignedEntry {
  const tool = makeEndmill(diaMm, SETTINGS);
  if (stepoverMm !== undefined) tool.stepover_mm = stepoverMm;
  return {
    layer: "L",
    operation: "facing",
    tool,
    tool_id: `EM${diaMm}`,
    kind: "endmill",
    note: "",
    seconds: 100,
    allowance_mm: 0,
    overcut_mm_per_side: 0,
    depends_on_entry: null,
    _L: {
      layer: "L",
      operation: "facing",
      start_depth: 0,
      cut_depth: 1,
      est: est as PlanInputLayer["est"],
    },
  };
}

describe("facing exit = flown last run end (V4.26 facingexitchord)", () => {
  test("circle R50 EM12.70: exit is the snapped chord end (container shape, 42.716)", () => {
    // 19 raster lines (odd, last left->right); top line
    // y=93.65, run [49.066, 50.934] — the chord halfwidth
    // sqrt(43.66^2 - 43.65^2) = 0.934, not bbox right - toolR.
    const e = facingEntry(12.7, {
      bbox_mm: [0, 0, 100, 100],
      perimeter_mm: 314.159,
      start_mm: [100, 50],
      outward_mm: [1, 0],
      offset_mm: [1, 0],
      facing_outlines_mm: [circle(50, 50, 50)],
    });
    const ee = entryExit(e)!;
    expect(ee.entry[0]).toBeCloseTo(93.65, 3);
    expect(ee.entry[1]).toBeCloseTo(50, 3);
    expect(ee.exit[0]).toBeCloseTo(50.934, 3);
    expect(ee.exit[1]).toBeCloseTo(93.65, 3);
  });

  test("arc-start entry pin: entry follows the outline seam, exit flown", () => {
    // start_mm at the circle's top vertex, but the outline
    // tuple's seam is angle 0 (100,50): the flown contour
    // start (facingarcstart) is (93.65,50), not start -
    // toolR*v = (50,93.65). Real lone-circle ests carry
    // start_mm at the seam (container (258.1,77.7) rightmost),
    // where the two coincide; arc seams where v itself is
    // off are pinned in facing_entry.test.ts.
    const e = facingEntry(12.7, {
      bbox_mm: [0, 0, 100, 100],
      perimeter_mm: 314.159,
      start_mm: [50, 100],
      outward_mm: [0, 1],
      offset_mm: [0, 1],
      facing_outlines_mm: [circle(50, 50, 50)],
    });
    const ee = entryExit(e)!;
    expect(ee.entry[0]).toBeCloseTo(93.65, 3);
    expect(ee.entry[1]).toBeCloseTo(50, 3);
    expect(ee.exit[0]).toBeCloseTo(50.934, 3);
    expect(ee.exit[1]).toBeCloseTo(93.65, 3);
  });

  test("rect even parity: 4 lines, exit left run end incl. snap band + true last Y", () => {
    // Rect 40x20 EM9.525: generator lines [4.7625, 7.62,
    // 11.43, 15.24] (grid 15.24 survives — dist to top 4.76
    // >= toolR - 0.01 — and covers yTop 15.2375). Even count:
    // last line right->left, exit = left end 4.7529 (snap to
    // toolR - 0.01), y 15.24. Chord model: (4.7625, 15.2375).
    const e = facingEntry(9.525, {
      bbox_mm: [0, 0, 40, 20],
      perimeter_mm: 120,
      start_mm: [0, 0],
      outward_mm: [0, -1],
      offset_mm: [-1, -1],
      edge_ys_mm: [0, 20],
      facing_outlines_mm: [rect(0, 0, 40, 20)],
    });
    const ee = entryExit(e)!;
    expect(ee.exit[0]).toBeCloseTo(4.753, 3);
    expect(ee.exit[1]).toBeCloseTo(15.24, 3);
  });

  test("rect odd parity: 7 lines, exit right run end", () => {
    // Rect 40x30 EM9.525: lines [4.7625, 7.62, 11.43, 15.24,
    // 19.05, 22.86, 25.2375]; odd: exit right end 35.247.
    const e = facingEntry(9.525, {
      bbox_mm: [0, 0, 40, 30],
      perimeter_mm: 140,
      start_mm: [0, 0],
      outward_mm: [0, -1],
      offset_mm: [-1, -1],
      edge_ys_mm: [0, 30],
      facing_outlines_mm: [rect(0, 0, 40, 30)],
    });
    const ee = entryExit(e)!;
    expect(ee.exit[0]).toBeCloseTo(35.247, 3);
    expect(ee.exit[1]).toBeCloseTo(25.2375, 3);
  });

  test("single-pass facing: one boundary line only, exit its right end", () => {
    // Rect 40x9.565 EM9.525 stepover 20: yBot 4.7625 is the
    // only line (yTop 4.8025 within 0.05 of it — generator
    // adds no second boundary line). Chord model counts both
    // boundary Ys (2, even) and prices the LEFT end.
    const e = facingEntry(
      9.525,
      {
        bbox_mm: [0, 0, 40, 9.565],
        perimeter_mm: 99.13,
        start_mm: [0, 0],
        outward_mm: [0, -1],
        offset_mm: [-1, -1],
        edge_ys_mm: [0, 9.565],
        facing_outlines_mm: [rect(0, 0, 40, 9.565)],
      },
      20,
    );
    const ee = entryExit(e)!;
    expect(ee.exit[0]).toBeCloseTo(35.247, 3);
    expect(ee.exit[1]).toBeCloseTo(4.7625, 3);
  });

  test("L outline: last line spans the tower, not the bbox (chord + edge lines)", () => {
    // L: 60x20 bar + 20-wide tower to y50, EM6.35. 21 lines
    // (incl. edge insets 16.825/23.175 around the y=20
    // shoulder); odd: exit = tower right end 16.835 at
    // yTop 46.825. Chord model: (56.825, 46.825).
    const ell = [
      line(0, 0, 60, 0),
      line(60, 0, 60, 20),
      line(60, 20, 20, 20),
      line(20, 20, 20, 50),
      line(20, 50, 0, 50),
      line(0, 50, 0, 0),
    ];
    const e = facingEntry(6.35, {
      bbox_mm: [0, 0, 60, 50],
      perimeter_mm: 220,
      start_mm: [0, 0],
      outward_mm: [0, -1],
      offset_mm: [-1, -1],
      edge_ys_mm: [0, 20, 50],
      facing_outlines_mm: [ell],
    });
    const ee = entryExit(e)!;
    expect(ee.exit[0]).toBeCloseTo(16.835, 3);
    expect(ee.exit[1]).toBeCloseTo(46.825, 3);
  });

  test("empty candidate lines flip parity and yLast (narrow top tab, P04 family)", () => {
    // Rect 60x30 + 8-wide tab to y44, EM9.525: the tab is
    // narrower than the tool, so every candidate line above
    // the shoulder inset (26.67) has no runs — the generator
    // drops them; 8 lines survive, last y 26.67 (the y=30
    // edge inset), run [29.391, 30.609] under the tab, even
    // count: exit LEFT end 29.391. Chord model counts the
    // empty lines: (55.2375, 39.2375).
    const tab = [
      line(0, 0, 60, 0),
      line(60, 0, 60, 30),
      line(60, 30, 34, 30),
      line(34, 30, 34, 44),
      line(34, 44, 26, 44),
      line(26, 44, 26, 30),
      line(26, 30, 0, 30),
      line(0, 30, 0, 0),
    ];
    const e = facingEntry(9.525, {
      bbox_mm: [0, 0, 60, 44],
      perimeter_mm: 236,
      start_mm: [0, 0],
      outward_mm: [0, -1],
      offset_mm: [-1, -1],
      edge_ys_mm: [0, 30, 44],
      facing_outlines_mm: [tab],
    });
    const ee = entryExit(e)!;
    expect(ee.exit[0]).toBeCloseTo(29.391, 3);
    expect(ee.exit[1]).toBeCloseTo(26.67, 3);
  });

  test("multi-outer: exit from the last outer, direction reset per outer", () => {
    // Outer 1 rect 40x30 (11 lines EM6.35), outer 2 rect
    // 100..130 x 0..20 (7 lines): the raster runs outer by
    // outer with dir reset, so the exit is outer 2's last
    // run end (126.835, 16.825), not a merged-bbox chord.
    const e = facingEntry(6.35, {
      bbox_mm: [0, 0, 130, 30],
      perimeter_mm: 240,
      start_mm: [0, 0],
      outward_mm: [0, -1],
      offset_mm: [-1, -1],
      edge_ys_mm: [0, 20, 30],
      facing_outlines_mm: [rect(0, 0, 40, 30), rect(100, 0, 130, 20)],
    });
    const ee = entryExit(e)!;
    expect(ee.exit[0]).toBeCloseTo(126.835, 3);
    expect(ee.exit[1]).toBeCloseTo(16.825, 3);
  });

  test("multi-outer: last outer with no raster lines falls back to the earlier outer", () => {
    // Outer 2 is 5 tall (< 2*toolR): no lines; the flown
    // exit is outer 1's last run end (36.835, 26.825).
    const e = facingEntry(6.35, {
      bbox_mm: [0, 0, 130, 30],
      perimeter_mm: 210,
      start_mm: [0, 0],
      outward_mm: [0, -1],
      offset_mm: [-1, -1],
      edge_ys_mm: [0, 5, 30],
      facing_outlines_mm: [rect(0, 0, 40, 30), rect(100, 0, 130, 5)],
    });
    const ee = entryExit(e)!;
    expect(ee.exit[0]).toBeCloseTo(36.835, 3);
    expect(ee.exit[1]).toBeCloseTo(26.825, 3);
  });

  test("perim gate under-prices contour: entry is the flown contour start, exit the last run end", () => {
    // perimeter_mm 20 is inconsistent with the 40x20 outline
    // (a surviving contour implies perim >= 2*pi*toolR); the
    // generator flies the contour regardless of the est's
    // perim gate, so entry = contour start (4.7625, 4.7625),
    // not the first run start (4.753, 4.7625) facingexitchord
    // priced. Contour truly vanished -> first run start is
    // pinned in facing_entry.test.ts.
    const e = facingEntry(9.525, {
      bbox_mm: [0, 0, 40, 20],
      perimeter_mm: 20,
      start_mm: [0, 0],
      outward_mm: [0, -1],
      offset_mm: [-1, -1],
      edge_ys_mm: [0, 20],
      facing_outlines_mm: [rect(0, 0, 40, 20)],
    });
    const ee = entryExit(e)!;
    expect(ee.entry[0]).toBeCloseTo(4.7625, 3);
    expect(ee.entry[1]).toBeCloseTo(4.7625, 3);
    expect(ee.exit[0]).toBeCloseTo(4.753, 3);
    expect(ee.exit[1]).toBeCloseTo(15.24, 3);
  });

  test("old estimate without outlines: chord/parity price unchanged (pin)", () => {
    const e = facingEntry(12.7, {
      bbox_mm: [0, 0, 100, 100],
      perimeter_mm: 314.159,
      start_mm: [100, 50],
      outward_mm: [1, 0],
      offset_mm: [1, 0],
    });
    const ee = entryExit(e)!;
    expect(ee.exit[0]).toBeCloseTo(93.65, 3);
    expect(ee.exit[1]).toBeCloseTo(93.65, 3);
  });

  test("fix-up facing inherits the outlines (exit flown, not chord)", () => {
    const layers = [
      {
        layer: "P01_P01__PROFILE_THRU",
        part: "P01_P01",
        operation: "profile",
        start_depth: 0,
        cut_depth: 10,
        segment_count: 4,
        est: {
          area_mm2: 7853.982,
          min_width_mm: 100,
          perimeter_mm: 314.159,
          bbox_mm: [0, 0, 100, 100],
          contour_sharp: 0,
          facing_start_mm: [100, 50],
          facing_offset_mm: [1, 0],
          facing_outward_mm: [1, 0],
          facing_outlines_mm: [circle(50, 50, 50)],
        },
      },
    ] as never[];
    const fix = fixFacingLayers(layers, [{ name: "P01_P01", z_top: 10 }], 12);
    expect(fix.added).toEqual(["P01_P01__FACING"]);
    const facing = (layers as { layer: string; est: Record<string, unknown> }[]).find(
      (l) => l.layer === "P01_P01__FACING",
    )!;
    expect(facing.est.facing_outlines_mm).toEqual([circle(50, 50, 50)]);
    const ee = entryExit(facingEntry(12.7, facing.est))!;
    expect(ee.exit[0]).toBeCloseTo(50.934, 3);
    expect(ee.exit[1]).toBeCloseTo(93.65, 3);
  });
});

describe("classifier facing outlines emission (V4.26 facingexitchord)", () => {
  test("facingOutlinesMm: seg tuples, rounded; merge concatenates / drops unknown", async () => {
    const classify = (await import("./classify.ts")) as Record<string, unknown>;
    const fn = classify.facingOutlinesMm as
      | ((segs: unknown[], poly: { x: number; y: number }[]) => number[][][] | null)
      | undefined;
    expect(typeof fn).toBe("function");
    const segLine = (x1: number, y1: number, x2: number, y2: number) => ({
      kind: "line",
      p1: { x: x1, y: y1 },
      p2: { x: x2, y: y2 },
    });
    // ClassSeg arcs store a0->a1 CCW in DEGREES; the tuple
    // carries radians + traversal ccw (classSegsToGeomSegs).
    const outlines = fn!(
      [
        segLine(0.12345, 0, 40, 0),
        { kind: "arc", c: { x: 40, y: 10 }, r: 10, a0: -90, a1: 90 },
      ],
      [
        { x: 0, y: 0 },
        { x: 40, y: 0 },
        { x: 50, y: 10 },
        { x: 40, y: 20 },
        { x: 0, y: 20 },
      ],
    );
    expect(outlines).toEqual([
      [
        [0, 0.12345, 0, 40, 0],
        [1, 40, 10, 10, -1.570796327, 1.570796327, 1],
      ],
    ]);
    // Lone circle -> full arc tuple; poly (freeform) chains
    // expand to chord line tuples (facingpolyoutline;
    // pinned in facing_poly_outline.test.ts).
    expect(fn!([{ kind: "circle", c: { x: 50, y: 50 }, r: 50 }], [{ x: 100, y: 50 }])).toEqual([
      [[1, 50, 50, 50, 0, 6.283185307, 1]],
    ]);
    expect(
      fn!(
        [{ kind: "poly", pts: [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 0 }] }],
        [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 1, y: 1 }],
      ),
    ).toEqual([[[0, 0, 0, 1, 1], [0, 1, 1, 2, 0]]]);
    // Merge: outlines concatenate per outline; a side
    // without the field drops the key (unknown merged set).
    const merge = classify.mergeLayerEstimate as (
      e0: Record<string, unknown>,
      incoming: Record<string, unknown>,
    ) => void;
    const e0: Record<string, unknown> = { facing_outlines_mm: [[line(0, 0, 1, 0)]] };
    merge(e0, { facing_outlines_mm: [[line(2, 0, 3, 0)]] });
    expect(e0.facing_outlines_mm).toEqual([[line(0, 0, 1, 0)], [line(2, 0, 3, 0)]]);
    const e1: Record<string, unknown> = { facing_outlines_mm: [[line(0, 0, 1, 0)]] };
    merge(e1, { area_mm2: 5 });
    expect(e1.facing_outlines_mm).toBeUndefined();
  });
});
