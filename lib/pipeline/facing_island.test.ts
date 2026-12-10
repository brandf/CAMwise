// V4.26 facingisland (facingexitchord residual 4 /
// facingarcstart residual 1): island-bearing facing outlines.
// buildFacing flies, per outer, the outer contour then island
// contours (offsetLoop(island, +toolR)), then the per-outer
// raster (runs clipped by islands); entryExit prices from
// facing_outlines_mm, which is outer-only — an outer contour
// that vanishes while an island contour survives prices the
// next outer / first raster run start, and a no-raster exit
// prices the outer raster end the island clipping removed.
//
// Census Dec 10, 2026 (base 071a0c5; battery log §0): NO
// production case exists. By construction the classifier's
// FACING layer is the single profile wire (classify.ts
// addLayer("FACING", ..., profileSegs) — silhouette outer
// wire or largest Z face's outer wire, one loop, no inner
// wires), fixFacingLayers appends from the profile est, and
// syncFacingDxf copies the single PROFILE_THRU wire; no path
// emits a nested loop on a facing layer. Empirically: fresh
// home-config plans of container/real/eight/machined (+
// kookabus) — every facing layer outlines=1, DXF loops=1,
// pocketGeometry islands=0, entry/exit err 0.000 flown; all
// 82 corpus DXFs under docs-v4: 35 facing layers, 0
// multi-loop, 0 islands. An island-bearing facing can only
// arrive via a hand-edited DXF/job (the generator honours
// it; the est, written before the DXF exists, cannot see
// it) or a future classifier that emits inner wires on
// FACING. Threading a facing_islands_mm est field today
// would thread a field no producer can fill — dead record,
// parity churn, zero production delta. Decision (M2, in
// toolplan.ts facingContourStart): outer-only pricing
// stands until a producer exists; then thread island
// outlines through classifier/layout/merge/fix-up
// all-or-nothing and price flown island start/end (and
// estFacing's island contour length / clipped raster,
// which are likewise unpriced today).
//
// These pins characterise the synthetic misprice, measured
// from the generator's own primitives (pocketGeometry +
// offsetLoop + facingRaster, buildFacing's traversal:
// contours per outer in order, then raster per outer
// serpentine), never arithmetic. An island-threading slice
// flips them deliberately.
//
// Run: bun test lib/pipeline/facing_island.test.ts
import { describe, test, expect } from "bun:test";
import {
  entryExit,
  fixFacingLayers,
  makeEndmill,
  toolplanSettings,
  type AssignedEntry,
  type PlanInputLayer,
} from "./toolplan.ts";
import { pocketGeometry, facingRaster } from "../execution/toolpaths.ts";
import { offsetLoop, segStart, segEnd, type Loop, type Seg } from "../geometry/index.ts";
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
// Dumbbell, 4 mm neck: offsetLoop(outer, -3.175, round) splits
// -> null (the facing_entry pinch shape).
const dumb: Pt[] = [
  [0, 0], [30, 0], [30, 13], [50, 13], [50, 0], [80, 0],
  [80, 30], [50, 30], [50, 17], [30, 17], [30, 30], [0, 30],
];

/** buildFacing's first/last flown XY, replicated from its
 * primitives: contours per outer (outer, then islands), then
 * raster per outer, serpentine direction reset per outer. */
function flown(loops: Loop[], diaMm: number): { first: Pt; last: Pt } {
  const tool = makeEndmill(diaMm, SETTINGS);
  const toolR = diaMm / 2;
  const stepover = tool.stepover_mm > 0 ? tool.stepover_mm : diaMm * 0.4;
  const geom = pocketGeometry(loops);
  const contours: Seg[][] = [];
  for (const o of geom.outers) {
    const off = offsetLoop(o.loop, -toolR, { join: "round" });
    if (off) contours.push(off);
    for (const isl of o.islands) {
      const io = offsetLoop(isl.loop, toolR);
      if (io) contours.push(io);
    }
  }
  let first: Pt | null = null;
  let last: Pt | null = null;
  if (contours.length) {
    const p = segStart(contours[0]![0]!);
    first = [p.x, p.y];
    const q = segEnd(contours[contours.length - 1]!.at(-1)!);
    last = [q.x, q.y];
  }
  for (const o of geom.outers) {
    let dir = 1;
    for (const line of facingRaster(o, toolR, stepover)) {
      const runs =
        dir === 1 ? line.runs : [...line.runs].reverse().map(([a, b]) => [b, a] as [number, number]);
      for (const [rx0, rx1] of runs) {
        if (!first) first = [rx0, line.y];
        last = [rx1, line.y];
      }
      dir = -dir;
    }
  }
  return { first: first!, last: last! };
}

function facingEntry(
  diaMm: number,
  outlines: Pt[][],
  bbox: [number, number, number, number],
  perim: number,
  cutDepth = 1,
): AssignedEntry {
  return {
    layer: "L",
    operation: "facing",
    tool: makeEndmill(diaMm, SETTINGS),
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
      cut_depth: cutDepth,
      est: {
        bbox_mm: bbox,
        perimeter_mm: perim,
        start_mm: outlines[0]![0],
        outward_mm: [0, -1],
        offset_mm: [-1, -1],
        facing_outlines_mm: outlines.map(tuples),
      } as PlanInputLayer["est"],
    },
  };
}
const err = (a: [number, number], b: Pt): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

describe("island-bearing facing: outer-only entry/exit characterised (V4.26 facingisland)", () => {
  test("outer vanishes + island survives: entry prices first raster run, flown is island contour (7.744)", () => {
    const f = flown([loopOf(dumb), loopOf(rectPts(10, 10, 20, 20))], 6.35);
    expect(f.first[0]).toBeCloseTo(6.825, 3);
    expect(f.first[1]).toBeCloseTo(10, 3);
    const ee = entryExit(facingEntry(6.35, [dumb], [0, 0, 80, 30], 260))!;
    expect(ee.entry[0]).toBeCloseTo(3.165, 3);
    expect(ee.entry[1]).toBeCloseTo(3.175, 3);
    expect(err(ee.entry, f.first)).toBeCloseTo(7.744, 3);
    // Exit: last raster line is island-clear, exact.
    expect(err(ee.exit, f.last)).toBeCloseTo(0, 3);
  });

  test("multi-outer order: outer1 island flies before outer2 contour, entry prices outer2 (96.591)", () => {
    const f = flown(
      [loopOf(dumb), loopOf(rectPts(10, 10, 20, 20)), loopOf(rectPts(100, 0, 140, 30))],
      6.35,
    );
    expect(f.first[0]).toBeCloseTo(6.825, 3);
    const ee = entryExit(
      facingEntry(6.35, [dumb, rectPts(100, 0, 140, 30)], [0, 0, 140, 30], 400),
    )!;
    expect(ee.entry[0]).toBeCloseTo(103.175, 3);
    expect(err(ee.entry, f.first)).toBeCloseTo(96.591, 3);
    expect(err(ee.exit, f.last)).toBeCloseTo(0, 3);
  });

  test("outer survives + island survives: entry/exit exact (outer contour first, last line island-clear)", () => {
    const f = flown([loopOf(rectPts(0, 0, 80, 50)), loopOf(rectPts(30, 20, 50, 35))], 6.35);
    const ee = entryExit(facingEntry(6.35, [rectPts(0, 0, 80, 50)], [0, 0, 80, 50], 260))!;
    expect(err(ee.entry, f.first)).toBeCloseTo(0, 3);
    expect(err(ee.exit, f.last)).toBeCloseTo(0, 3);
  });

  test("island contour vanishes (C-island 4 mm slot) + outer survives: entry/exit exact", () => {
    const cIsland: Pt[] = [
      [30, 10], [70, 10], [70, 28], [40, 28], [40, 32], [70, 32], [70, 50], [30, 50],
    ];
    // Generator truth: offsetLoop(C-island, +toolR) is null.
    expect(offsetLoop(loopOf(cIsland), 3.175)).toBeNull();
    const f = flown([loopOf(rectPts(0, 0, 100, 60)), loopOf(cIsland)], 6.35);
    const ee = entryExit(facingEntry(6.35, [rectPts(0, 0, 100, 60)], [0, 0, 100, 60], 320))!;
    expect(err(ee.entry, f.first)).toBeCloseTo(0, 3);
    expect(err(ee.exit, f.last)).toBeCloseTo(0, 3);
  });

  test("no raster (island clips every line): exit prices outer raster end, flown is island contour end (12.115)", () => {
    const f = flown([loopOf(rectPts(0, 0, 14, 14)), loopOf(rectPts(4, 4, 10, 10))], 6.35);
    expect(f.last[0]).toBeCloseTo(0.825, 3);
    expect(f.last[1]).toBeCloseTo(4, 3);
    const ee = entryExit(facingEntry(6.35, [rectPts(0, 0, 14, 14)], [0, 0, 14, 14], 56))!;
    expect(err(ee.entry, f.first)).toBeCloseTo(0, 3);
    expect(ee.exit[0]).toBeCloseTo(10.835, 3);
    expect(ee.exit[1]).toBeCloseTo(10.825, 3);
    expect(err(ee.exit, f.last)).toBeCloseTo(12.115, 3);
  });

  test("zero-depth phantom: same outer-only price, unchanged in kind (pin)", () => {
    const flownEE = entryExit(facingEntry(6.35, [dumb], [0, 0, 80, 30], 260, 1))!;
    const phantomEE = entryExit(facingEntry(6.35, [dumb], [0, 0, 80, 30], 260, 0))!;
    expect(phantomEE).toEqual(flownEE);
  });

  test("fix-up inherit + merge all-or-nothing: outlines only, no island field to inherit (pin)", async () => {
    const layers = [
      {
        layer: "P__PROFILE_THRU",
        part: "P",
        operation: "profile",
        start_depth: 0,
        cut_depth: 10,
        segment_count: 12,
        est: {
          area_mm2: 2100,
          min_width_mm: 30,
          perimeter_mm: 260,
          bbox_mm: [0, 0, 80, 30],
          contour_sharp: 0,
          facing_start_mm: [0, 0],
          facing_offset_mm: [-1, -1],
          facing_outward_mm: [0, -1],
          facing_outlines_mm: [tuples(dumb)],
        },
      },
    ] as never[];
    const fix = fixFacingLayers(layers, [{ name: "P", z_top: 10 }], 12);
    expect(fix.added).toEqual(["P__FACING"]);
    const facing = (layers as { layer: string; est: Record<string, unknown> }[]).find(
      (l) => l.layer === "P__FACING",
    )!;
    expect(facing.est.facing_outlines_mm).toEqual([tuples(dumb)]);
    expect(facing.est.facing_islands_mm).toBeUndefined();
    const classify = (await import("./classify.ts")) as Record<string, unknown>;
    const merge = classify.mergeLayerEstimate as (
      e0: Record<string, unknown>,
      incoming: Record<string, unknown>,
    ) => void;
    const e0: Record<string, unknown> = { facing_outlines_mm: [tuples(dumb)] };
    merge(e0, { facing_outlines_mm: [tuples(rectPts(100, 0, 140, 30))] });
    expect((e0.facing_outlines_mm as unknown[]).length).toBe(2);
    merge(e0, { area_mm2: 5 });
    expect(e0.facing_outlines_mm).toBeUndefined();
  });
});
