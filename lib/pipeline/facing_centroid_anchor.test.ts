// V4.26 facingcentroidanchor (facingarcstart/facingexitchord
// residual): a facing WITHOUT the start/outward anchor priced
// the bbox-centroid fallback even when facing_outlines_mm was
// present — the outlines fully determine the flown entry
// (facingContourStart) and exit (facingRasterEnds), so the
// anchor gate was the only thing discarding them.
//
// Census Dec 10, 2026 (base 919b377; battery log §0): no fresh
// production producer emits outlines without the anchor — the
// classifier gates facing_start/outward on both non-null and
// the facing est's start/outward the same way, fixFacingLayers
// copies both-or-start-only from the profile est, and the
// stored bench jobs carry neither field (pre-field records).
// The reachable shapes are split/stored/hand records: a
// profile est with facing_start_mm but no facing_outward_mm
// (fix-up appends start-only + outlines), a merged facing
// whose FIRST side lacked the anchor (mergeLayerEstimate keeps
// e0's start/outward, concatenates outlines), or a hand-edited
// est. Measured synthetic misprice on base (probe from the
// generator's own replication primitives, never arithmetic):
// rect 100x60 EM6.35 centroid entry/exit error 53.964/53.973
// mm; circle R50 EM12.70 43.650/43.660; multi-outer
// 81.374/81.383. Fix: entryExit prices the outlines whenever
// present, anchor or not; no contour + no raster keeps the
// centroid phantom (nothing flies); no outlines keeps every
// old price byte-identical.
//
// Run: bun test lib/pipeline/facing_centroid_anchor.test.ts
import { describe, test, expect } from "bun:test";
import {
  entryExit,
  fixFacingLayers,
  makeEndmill,
  toolplanSettings,
  type AssignedEntry,
  type PlanInputLayer,
} from "./toolplan.ts";
import { mergeLayerEstimate } from "./classify.ts";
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

function facingEntry(diaMm: number, est: Record<string, unknown>): AssignedEntry {
  const tool = makeEndmill(diaMm, SETTINGS);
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

describe("facing without anchor prices its outlines (V4.26 facingcentroidanchor)", () => {
  test("no anchor, rect outlines: contour entry + raster exit, not centroid", () => {
    const ee = entryExit(
      facingEntry(6.35, {
        bbox_mm: [0, 0, 100, 60],
        perimeter_mm: 320,
        facing_outlines_mm: [rect(0, 0, 100, 60)],
      }),
    )!;
    expect(ee.entry[0]).toBeCloseTo(3.175, 3);
    expect(ee.entry[1]).toBeCloseTo(3.175, 3);
    expect(ee.exit[0]).toBeCloseTo(96.835, 3);
    expect(ee.exit[1]).toBeCloseTo(56.825, 3);
  });

  test("start-only (fix-up split shape): outlines still price", () => {
    const ee = entryExit(
      facingEntry(6.35, {
        bbox_mm: [0, 0, 100, 60],
        perimeter_mm: 320,
        start_mm: [0, 0],
        facing_outlines_mm: [rect(0, 0, 100, 60)],
      }),
    )!;
    expect(ee.entry[0]).toBeCloseTo(3.175, 3);
    expect(ee.exit[0]).toBeCloseTo(96.835, 3);
  });

  test("outward-only: outlines still price", () => {
    const ee = entryExit(
      facingEntry(6.35, {
        bbox_mm: [0, 0, 100, 60],
        perimeter_mm: 320,
        outward_mm: [0, -1],
        facing_outlines_mm: [rect(0, 0, 100, 60)],
      }),
    )!;
    expect(ee.entry[0]).toBeCloseTo(3.175, 3);
    expect(ee.exit[1]).toBeCloseTo(56.825, 3);
  });

  test("no anchor, circle outlines: seam entry + snapped exit", () => {
    const ee = entryExit(
      facingEntry(12.7, {
        bbox_mm: [0, 0, 100, 100],
        perimeter_mm: 314.159,
        facing_outlines_mm: [circle(50, 50, 50)],
      }),
    )!;
    expect(ee.entry[0]).toBeCloseTo(93.65, 3);
    expect(ee.entry[1]).toBeCloseTo(50, 3);
    expect(ee.exit[0]).toBeCloseTo(50.934, 3);
    expect(ee.exit[1]).toBeCloseTo(93.65, 3);
  });

  test("no anchor, contour vanished: first raster run start", () => {
    const dumb = [
      line(0, 0, 30, 0), line(30, 0, 30, 13), line(30, 13, 50, 13),
      line(50, 13, 50, 0), line(50, 0, 80, 0), line(80, 0, 80, 30),
      line(80, 30, 50, 30), line(50, 30, 50, 17), line(50, 17, 30, 17),
      line(30, 17, 30, 30), line(30, 30, 0, 30), line(0, 30, 0, 0),
    ];
    const ee = entryExit(
      facingEntry(6.35, {
        bbox_mm: [0, 0, 80, 30],
        perimeter_mm: 260,
        facing_outlines_mm: [dumb],
      }),
    )!;
    expect(ee.entry[0]).toBeCloseTo(3.165, 3);
    expect(ee.entry[1]).toBeCloseTo(3.175, 3);
    expect(ee.exit[0]).toBeCloseTo(76.835, 3);
    expect(ee.exit[1]).toBeCloseTo(26.825, 3);
  });

  test("no anchor, multi-outer: first contour entry, last raster exit", () => {
    const ee = entryExit(
      facingEntry(6.35, {
        bbox_mm: [0, 0, 160, 60],
        perimeter_mm: 640,
        facing_outlines_mm: [rect(0, 0, 100, 60), rect(110, 0, 160, 60)],
      }),
    )!;
    expect(ee.entry[0]).toBeCloseTo(3.175, 3);
    expect(ee.exit[0]).toBeCloseTo(156.835, 3);
    expect(ee.exit[1]).toBeCloseTo(56.825, 3);
  });

  test("fix-up split record: facing_start without outward + outlines prices flown", () => {
    const layers = [
      {
        layer: "P01_P01__PROFILE_THRU",
        part: "P01_P01",
        operation: "profile",
        start_depth: 0,
        cut_depth: 10,
        segment_count: 4,
        est: {
          area_mm2: 6000,
          min_width_mm: 60,
          perimeter_mm: 320,
          bbox_mm: [0, 0, 100, 60],
          contour_sharp: 4,
          facing_start_mm: [0, 0],
          facing_outlines_mm: [rect(0, 0, 100, 60)],
        },
      },
    ] as never[];
    const fix = fixFacingLayers(layers, [{ name: "P01_P01", z_top: 10 }], 12);
    expect(fix.added).toEqual(["P01_P01__FACING"]);
    const facing = (layers as { layer: string; est: Record<string, unknown> }[]).find(
      (l) => l.layer === "P01_P01__FACING",
    )!;
    expect(facing.est.start_mm).toEqual([0, 0]);
    expect(facing.est.outward_mm).toBeUndefined();
    const ee = entryExit(facingEntry(6.35, facing.est))!;
    expect(ee.entry[0]).toBeCloseTo(3.175, 3);
    expect(ee.exit[0]).toBeCloseTo(96.835, 3);
  });

  test("merged facing, first side anchorless: concatenated outlines price", () => {
    const e0: Record<string, unknown> = {
      bbox_mm: [0, 0, 100, 60],
      perimeter_mm: 320,
      facing_outlines_mm: [rect(0, 0, 100, 60)],
    };
    mergeLayerEstimate(e0 as never, {
      bbox_mm: [110, 0, 160, 60],
      perimeter_mm: 220,
      start_mm: [110, 0],
      outward_mm: [0, -1],
      facing_outlines_mm: [rect(110, 0, 160, 60)],
    } as never);
    const ee = entryExit(facingEntry(6.35, e0))!;
    expect(ee.entry[0]).toBeCloseTo(3.175, 3);
    expect(ee.exit[0]).toBeCloseTo(156.835, 3);
  });

  test("pins: no outlines / empty outlines / nothing flies keep centroid", () => {
    const noOutlines = entryExit(
      facingEntry(6.35, { bbox_mm: [0, 0, 100, 60], perimeter_mm: 320 }),
    )!;
    expect(noOutlines).toEqual({ entry: [50, 30], exit: [50, 30] });
    const empty = entryExit(
      facingEntry(6.35, {
        bbox_mm: [0, 0, 100, 60],
        perimeter_mm: 320,
        facing_outlines_mm: [],
      }),
    )!;
    expect(empty).toEqual({ entry: [50, 30], exit: [50, 30] });
    // Outlines but no contour and no raster: nothing flies,
    // the centroid phantom stands (unchanged kind).
    const tiny = entryExit(
      facingEntry(6.35, {
        bbox_mm: [0, 0, 4, 4],
        perimeter_mm: 16,
        facing_outlines_mm: [rect(0, 0, 4, 4)],
      }),
    )!;
    expect(tiny).toEqual({ entry: [2, 2], exit: [2, 2] });
  });

  test("pins: anchored facing and explicit entry_mm unchanged", () => {
    const anchored = entryExit(
      facingEntry(6.35, {
        bbox_mm: [0, 0, 100, 60],
        perimeter_mm: 320,
        start_mm: [0, 0],
        outward_mm: [0, -1],
        offset_mm: [-1, -1],
        facing_outlines_mm: [rect(0, 0, 100, 60)],
      }),
    )!;
    expect(anchored.entry[0]).toBeCloseTo(3.175, 3);
    expect(anchored.exit[0]).toBeCloseTo(96.835, 3);
    const explicit = entryExit(
      facingEntry(6.35, {
        bbox_mm: [0, 0, 100, 60],
        entry_mm: [1, 2],
        exit_mm: [3, 4],
        facing_outlines_mm: [rect(0, 0, 100, 60)],
      }),
    )!;
    expect(explicit).toEqual({ entry: [1, 2], exit: [3, 4] });
  });
});
