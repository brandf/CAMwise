// V4.26 facingarcstart (facingexitchord residual 1): the
// facing ENTRY anchor prices the flown contour-pass start,
// not start - toolR*v, when the contour start lies on an arc
// (or a reentrant seam) — v is the classifier's poly-chord
// offset direction and misses the generator's offset seam.
//
// Measured first-hand Dec 10, 2026 on fresh home-config plans
// (base b67eae5; probe: entryExit vs the generator's first
// rapid per Plan A facing entry, toolpathsEnvelope):
// - eight P04 FACING (EM6.35, reentrant seam start
//   (289.45,61.35), offset_mm [0,1]): entry error 3.175 mm —
//   model (289.450,58.175), flown (286.275,58.175), the
//   concave-seam miter (start - toolR*[1,1]).
// - kookabus P02/P03 (arc seam): 0.762/0.606 mm home
//   (2.140/2.350 in the exitanchor layout/tool).
// - machined FACING (zero-move phantom, rounded-rect seam
//   start (-60,32), offset_mm [-1,0.033]): model entry
//   (-53.650,31.790), contour start (-53.650,32.000) —
//   0.210 mm of phantom travel mispriced.
// - Every other flown facing entry (container/real circles,
//   eight P01/P03/P05/P06/P07/P08 rect/circle seams): 0.000 —
//   the seam miter equals start - toolR*v there.
// - Exit errors 0.000 everywhere flown (facingexitchord) —
//   do not regress.
//
// Generator truth (toolpaths.ts buildFacing): contours first
// (per outer: offsetLoop(outer, -toolR, {join:"round"}), then
// island contours), then the per-outer serpentine raster. The
// flown entry is the first surviving outer contour's
// segStart; no contour anywhere = the first raster run start
// (facingRasterEnds.first). offsetLoop replication over the
// classifier's facing_outlines_mm matched the generator's
// first rapid to 0.000 on every flown facing above.
//
// M2 contract (RED on base): entryExit prices the facing
// entry at that replicated contour start (cached per
// est/tool, first outer whose contour survives); contour
// vanished on every outer -> first raster run start; old
// estimates without outlines keep start - toolR*v
// byte-identical (and the no-outlines chord exit).
//
// Run: bun test lib/pipeline/facing_entry.test.ts (pure).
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
// eight P04 outline, local frame: reentrant seam at (25,40).
const notch: SegTuple[] = [
  line(25, 40, 0, 40),
  line(0, 40, 0, 0),
  line(0, 0, 50, 0),
  line(50, 0, 50, 20),
  line(50, 20, 25, 20),
  line(25, 20, 25, 40),
];
// machined outline verbatim: rounded rect, seam (-60,32)
// where the r8 corner arc meets the left edge.
const roundedRect: SegTuple[] = [
  line(-60, 32, -60, -32),
  [1, -52, -32, 8, 3.141593, -1.570796, 1],
  line(-52, -40, 52, -40),
  [1, 52, -32, 8, -1.570796, 0, 1],
  line(60, -32, 60, 32),
  [1, 52, 32, 8, 0, 1.570796, 1],
  line(52, 40, -52, 40),
  [1, -52, 32, 8, 1.570796, 3.141593, 1],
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

describe("facing entry = flown contour start (V4.26 facingarcstart)", () => {
  test("reentrant seam (eight P04 shape): entry is the seam miter, exit flown", () => {
    // offset_mm [0,1] as classified: start - toolR*v =
    // (25,36.825), a full toolR from the flown (21.825,36.825).
    const e = facingEntry(6.35, {
      bbox_mm: [0, 0, 50, 40],
      perimeter_mm: 180,
      start_mm: [25, 40],
      outward_mm: [0, 1],
      offset_mm: [0, 1],
      facing_outlines_mm: [notch],
    });
    const ee = entryExit(e)!;
    expect(ee.entry[0]).toBeCloseTo(21.825, 3);
    expect(ee.entry[1]).toBeCloseTo(36.825, 3);
    expect(ee.exit[0]).toBeCloseTo(21.835, 3);
    expect(ee.exit[1]).toBeCloseTo(36.825, 3);
  });

  test("arc seam (machined shape): entry is the offset arc start, not the tilted v", () => {
    // offset_mm [-1,0.033] as classified: start - toolR*v =
    // (-53.65,31.790); flown contour start (-53.65,32.000).
    const e = facingEntry(12.7, {
      bbox_mm: [-60, -40, 60, 40],
      perimeter_mm: 386.265,
      start_mm: [-60, 32],
      outward_mm: [-1, 0],
      offset_mm: [-1, 0.033],
      facing_outlines_mm: [roundedRect],
    });
    const ee = entryExit(e)!;
    expect(ee.entry[0]).toBeCloseTo(-53.65, 3);
    expect(ee.entry[1]).toBeCloseTo(32, 3);
    expect(ee.exit[0]).toBeCloseTo(52.182, 3);
    expect(ee.exit[1]).toBeCloseTo(33.65, 3);
  });

  test("line seam rect corner: entry stays the seam miter (pin, 0.000 family)", () => {
    const seamRect = [line(0, 50, 0, 0), line(0, 0, 70, 0), line(70, 0, 70, 50), line(70, 50, 0, 50)];
    const e = facingEntry(6.35, {
      bbox_mm: [0, 0, 70, 50],
      perimeter_mm: 240,
      start_mm: [0, 50],
      outward_mm: [-1, 0],
      offset_mm: [-1, 1],
      facing_outlines_mm: [seamRect],
    });
    const ee = entryExit(e)!;
    expect(ee.entry[0]).toBeCloseTo(3.175, 3);
    expect(ee.entry[1]).toBeCloseTo(46.825, 3);
  });

  test("circle seam: entry stays start - toolR*v (pin)", () => {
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

  test("contour vanished (pinch splits): entry is the first raster run start", () => {
    // Dumbbell, 4 mm neck, EM6.35: offsetLoop splits -> null,
    // generator skips the contour and flies the raster first;
    // first run start (3.165,3.175) incl. snap band. The
    // perim gate alone would price start - toolR*v = (3.175,3.175)
    // at the seam corner (0,0) offset [-1,-1]... measured
    // classifier v for a rect corner; either way not the run.
    const dumb = [
      line(0, 0, 30, 0), line(30, 0, 30, 13), line(30, 13, 50, 13),
      line(50, 13, 50, 0), line(50, 0, 80, 0), line(80, 0, 80, 30),
      line(80, 30, 50, 30), line(50, 30, 50, 17), line(50, 17, 30, 17),
      line(30, 17, 30, 30), line(30, 30, 0, 30), line(0, 30, 0, 0),
    ];
    const e = facingEntry(6.35, {
      bbox_mm: [0, 0, 80, 30],
      perimeter_mm: 260,
      start_mm: [0, 0],
      outward_mm: [0, -1],
      offset_mm: [-1, -1],
      facing_outlines_mm: [dumb],
    });
    const ee = entryExit(e)!;
    expect(ee.entry[0]).toBeCloseTo(3.165, 3);
    expect(ee.entry[1]).toBeCloseTo(3.175, 3);
    expect(ee.exit[0]).toBeCloseTo(76.835, 3);
    expect(ee.exit[1]).toBeCloseTo(26.825, 3);
  });

  test("multi-outer: entry from the first outer's contour", () => {
    const e = facingEntry(6.35, {
      bbox_mm: [0, 0, 140, 30],
      perimeter_mm: 280,
      start_mm: [0, 0],
      outward_mm: [0, -1],
      offset_mm: [-1, -1],
      facing_outlines_mm: [rect(0, 0, 40, 30), rect(100, 0, 140, 30)],
    });
    const ee = entryExit(e)!;
    expect(ee.entry[0]).toBeCloseTo(3.175, 3);
    expect(ee.entry[1]).toBeCloseTo(3.175, 3);
    expect(ee.exit[0]).toBeCloseTo(136.835, 3);
    expect(ee.exit[1]).toBeCloseTo(26.825, 3);
  });

  test("multi-outer: first outer contour vanished -> second outer's contour flies first", () => {
    // Outer 1 is 5 tall (< 2*toolR): no contour, no raster.
    // Generator contours run outer by outer, so the first
    // flown move is outer 2's contour start (103.175,3.175),
    // not outer 2's first raster run (103.165,3.175).
    const e = facingEntry(6.35, {
      bbox_mm: [0, 0, 140, 30],
      perimeter_mm: 230,
      start_mm: [0, 0],
      outward_mm: [0, -1],
      offset_mm: [-1, -1],
      facing_outlines_mm: [rect(0, 0, 40, 5), rect(100, 0, 140, 30)],
    });
    const ee = entryExit(e)!;
    expect(ee.entry[0]).toBeCloseTo(103.175, 3);
    expect(ee.entry[1]).toBeCloseTo(3.175, 3);
  });

  test("no raster anywhere: entry = exit = contour start (closed)", () => {
    // Rect 40x9.565 EM9.525 stepover 20 has one raster line;
    // use a contour-only shape instead: rect 12x12 EM9.525 —
    // contour offset survives (12 > 2*4.7625), raster line at
    // yBot=4.7625 has runs, so this still rasters. A 10x10
    // rect: contour survives (10 > 9.525), yBot 4.7625 run
    // exists too. Truly raster-less + contour: none at these
    // sizes — pin the contour entry on the 10x10 instead.
    const e = facingEntry(9.525, {
      bbox_mm: [0, 0, 10, 10],
      perimeter_mm: 40,
      start_mm: [0, 0],
      outward_mm: [0, -1],
      offset_mm: [-1, -1],
      facing_outlines_mm: [rect(0, 0, 10, 10)],
    });
    const ee = entryExit(e)!;
    expect(ee.entry[0]).toBeCloseTo(4.7625, 3);
    expect(ee.entry[1]).toBeCloseTo(4.7625, 3);
  });

  test("old estimate without outlines: entry + chord exit unchanged (pin)", () => {
    const e = facingEntry(6.35, {
      bbox_mm: [0, 0, 50, 40],
      perimeter_mm: 180,
      start_mm: [25, 40],
      outward_mm: [0, 1],
      offset_mm: [0, 1],
    });
    const ee = entryExit(e)!;
    expect(ee.entry[0]).toBeCloseTo(25, 3);
    expect(ee.entry[1]).toBeCloseTo(36.825, 3);
  });

  test("fix-up facing inherits the outlines (entry flown, not start - toolR*v)", () => {
    const layers = [
      {
        layer: "P04_P04__PROFILE_THRU",
        part: "P04_P04",
        operation: "profile",
        start_depth: 0,
        cut_depth: 10,
        segment_count: 6,
        est: {
          area_mm2: 1500,
          min_width_mm: 20,
          perimeter_mm: 180,
          bbox_mm: [0, 0, 50, 40],
          contour_sharp: 0,
          facing_start_mm: [25, 40],
          facing_offset_mm: [0, 1],
          facing_outward_mm: [0, 1],
          facing_outlines_mm: [notch],
        },
      },
    ] as never[];
    const fix = fixFacingLayers(layers, [{ name: "P04_P04", z_top: 10 }], 12);
    expect(fix.added).toEqual(["P04_P04__FACING"]);
    const facing = (layers as { layer: string; est: Record<string, unknown> }[]).find(
      (l) => l.layer === "P04_P04__FACING",
    )!;
    expect(facing.est.facing_outlines_mm).toEqual([notch]);
    const ee = entryExit(facingEntry(6.35, facing.est))!;
    expect(ee.entry[0]).toBeCloseTo(21.825, 3);
    expect(ee.entry[1]).toBeCloseTo(36.825, 3);
  });

  test("merged outlines dropped (all-or-nothing): entry falls back to start - toolR*v", async () => {
    const classify = (await import("./classify.ts")) as Record<string, unknown>;
    const merge = classify.mergeLayerEstimate as (
      e0: Record<string, unknown>,
      incoming: Record<string, unknown>,
    ) => void;
    const e0: Record<string, unknown> = {
      bbox_mm: [0, 0, 50, 40],
      perimeter_mm: 180,
      start_mm: [25, 40],
      outward_mm: [0, 1],
      offset_mm: [0, 1],
      facing_outlines_mm: [notch],
    };
    merge(e0, { area_mm2: 5 });
    expect(e0.facing_outlines_mm).toBeUndefined();
    const ee = entryExit(facingEntry(6.35, e0))!;
    expect(ee.entry[0]).toBeCloseTo(25, 3);
    expect(ee.entry[1]).toBeCloseTo(36.825, 3);
  });
});
