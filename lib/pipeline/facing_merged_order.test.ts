// V4.26 facingmergedorder (facingarcstart residual 3):
// merged multi-outer facing entry/exit assumes the est
// outlines order == the generator's outer order.
// facingContourStart prices the first surviving outline's
// contour, facingRasterEnds the first/last raster-bearing
// outline; buildFacing flies contours then raster per outer
// in pocketGeometry order (assemble order over the DXF
// layer's segments). If the two orders disagree, entry and
// exit both price the wrong outer.
//
// Census Dec 10, 2026 (base 919b377; battery log §0): the
// invariant holds by construction for every produced job,
// and no production multi-outer facing exists at all.
// - facingOutlinesMm returns exactly one outline (line/arc
//   wire) or null (freeform poly); the classifier's FACING
//   addLayer runs once per part over the single profile
//   wire, multipart facing layers are per-part prefixed
//   (never merged across parts), fixFacingLayers copies the
//   profile est's list, syncFacingDxf copies the single
//   PROFILE_THRU wire, layout translation maps in order.
// - The merge path is order-consistent if a future producer
//   ever merges facing ests through addLayer: addLayer
//   pushes the DXF segments and mergeLayerEstimate
//   concatenates the outlines in the same call order, so
//   est order == DXF segment-block order == assemble
//   first-segment order (entitiesToSegs preserves entity
//   order; pocketGeometry preserves loop order). A poly
//   outline nulls facingOutlinesMm and the merge drops the
//   key all-or-nothing, so a priced multi-outline est is
//   LINE/ARC/CIRCLE only — the reader's LWPOLYLINE append
//   (appendLwplSegs puts poly chains after line/arc segs,
//   reordering assembled loops vs entity order) cannot
//   bite a priced est.
// - Empirically: 181 corpus DXFs under docs-v4, 35 facing
//   layers, 0 multi-loop, 0 islands, 0 open; stored bench
//   job.json (container/eight/kookabus/machined/real) carry
//   no facing layers (plan-time fix-up), so no stored
//   multi-outer case either.
// A reordered facing arrives only via a hand-edited DXF/job
// (the est is written before the DXF and cannot see it) or
// a future producer that breaks the addLayer order
// contract. The outlines list order IS the explicit order
// record — an extra order field would duplicate it (dead
// record, zero production delta). Decision (M2, in
// toolplan.ts facingContourStart): outline-order pricing
// stands; a future multi-outer producer must emit outlines
// in DXF loop order through the addLayer merge (or thread
// an explicit order then, with these pins flipping
// deliberately).
//
// These pins characterise the synthetic misprice, measured
// from the generator's own primitives (assemble +
// pocketGeometry + offsetLoop + facingRaster, buildFacing's
// traversal), never arithmetic.
//
// Run: bun test lib/pipeline/facing_merged_order.test.ts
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
import { offsetLoop, segStart, segEnd, assemble, type Loop, type Seg } from "../geometry/index.ts";
import { appendLwplSegs } from "../geometry/dxf_read.ts";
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
const A = rectPts(0, 0, 40, 30);
const B = rectPts(100, 0, 140, 30);
// 5 tall (< 2*toolR at EM6.35): no contour, no raster.
const V = rectPts(0, 0, 40, 5);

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

function facingEntry(outlines: Pt[][] | undefined): AssignedEntry {
  return {
    layer: "L",
    operation: "facing",
    tool: makeEndmill(6.35, SETTINGS),
    tool_id: "EM6.35",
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
      est: {
        bbox_mm: [0, 0, 140, 30],
        perimeter_mm: 280,
        start_mm: [0, 0],
        outward_mm: [0, -1],
        offset_mm: [-1, -1],
        ...(outlines === undefined
          ? {}
          : { facing_outlines_mm: outlines.map(tuples) }),
      } as PlanInputLayer["est"],
    },
  };
}
const err = (a: [number, number], b: Pt): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

describe("merged multi-outer facing order (V4.26 facingmergedorder)", () => {
  test("consistent order est[A,B] gen[A,B]: entry/exit exact (invariant pin)", () => {
    const f = flown([loopOf(A), loopOf(B)], 6.35);
    const ee = entryExit(facingEntry([A, B]))!;
    expect(err(ee.entry, f.first)).toBeCloseTo(0, 3);
    expect(err(ee.exit, f.last)).toBeCloseTo(0, 3);
  });

  test("reordered est[A,B] gen[B,A]: entry and exit price the wrong outer (100/100)", () => {
    const f = flown([loopOf(B), loopOf(A)], 6.35);
    const ee = entryExit(facingEntry([A, B]))!;
    expect(ee.entry[0]).toBeCloseTo(3.175, 3);
    expect(f.first[0]).toBeCloseTo(103.175, 3);
    expect(err(ee.entry, f.first)).toBeCloseTo(100, 3);
    expect(err(ee.exit, f.last)).toBeCloseTo(100, 3);
  });

  test("reordered est[B,A] gen[A,B]: symmetric (100/100)", () => {
    const f = flown([loopOf(A), loopOf(B)], 6.35);
    const ee = entryExit(facingEntry([B, A]))!;
    expect(err(ee.entry, f.first)).toBeCloseTo(100, 3);
    expect(err(ee.exit, f.last)).toBeCloseTo(100, 3);
  });

  test("first outline vanishes: reorder is exact (one contour/raster bearer)", () => {
    // est[V,B] with gen[B,V] or gen[V,B]: V flies nothing, so
    // B's contour is first and B's raster last either way.
    const ee = entryExit(facingEntry([V, B]))!;
    for (const gen of [[B, V], [V, B]]) {
      const f = flown(gen.map(loopOf), 6.35);
      expect(err(ee.entry, f.first)).toBeCloseTo(0, 3);
      expect(err(ee.exit, f.last)).toBeCloseTo(0, 3);
    }
  });

  test("LWPOLYLINE-first DXF: reader append reorders assembled loops (100/100)", () => {
    // Entity order poly-A then LINE-B: entitiesToSegs collects
    // B's line segs, appendLwplSegs appends A's poly chain
    // after them, assemble yields [B,A] — the generator flies
    // B first although the DXF lists A first. A priced est
    // cannot carry a poly outline (facingOutlinesMm nulls it
    // and the merge drops the key), so this bites only a
    // hand/stored DXF whose est was written for [A,B].
    const byLayer = new Map<string, Seg[]>([["FACING", loopOf(B).segs]]);
    appendLwplSegs(byLayer, [
      { layer: "FACING", pts: A.map(([x, y]) => ({ x, y })), closed: true },
    ]);
    const loops = assemble(byLayer.get("FACING")!);
    expect(loops.map((l) => segStart(l.segs[0]!).x)).toEqual([100, 0]);
    const f = flown(loops, 6.35);
    const ee = entryExit(facingEntry([A, B]))!;
    expect(err(ee.entry, f.first)).toBeCloseTo(100, 3);
    expect(err(ee.exit, f.last)).toBeCloseTo(100, 3);
  });

  test("open first loop in DXF: generator skips it, est prices its contour (100 entry)", () => {
    const openA = loopOf(A);
    openA.segs = openA.segs.slice(0, 3);
    const loops = assemble([...openA.segs, ...loopOf(B).segs]);
    expect(loops.map((l) => l.closed)).toEqual([false, true]);
    const f = flown(loops, 6.35);
    const ee = entryExit(facingEntry([A, B]))!;
    expect(err(ee.entry, f.first)).toBeCloseTo(100, 3);
    expect(err(ee.exit, f.last)).toBeCloseTo(0, 3);
  });

  test("merge concatenation preserves call order; missing side drops key (pin)", async () => {
    const classify = (await import("./classify.ts")) as Record<string, unknown>;
    const merge = classify.mergeLayerEstimate as (
      e0: Record<string, unknown>,
      incoming: Record<string, unknown>,
    ) => void;
    const e0: Record<string, unknown> = { facing_outlines_mm: [tuples(A)] };
    merge(e0, { facing_outlines_mm: [tuples(B)] });
    const merged = e0.facing_outlines_mm as number[][][];
    expect(merged.map((o) => o[0]![1])).toEqual([0, 100]);
    merge(e0, { area_mm2: 5 });
    expect(e0.facing_outlines_mm).toBeUndefined();
  });

  test("facingOutlinesMm: one outline or null, never multi (producer pin)", async () => {
    const classify = (await import("./classify.ts")) as Record<string, unknown>;
    const outlinesMm = classify.facingOutlinesMm as (
      segs: unknown[],
      poly: { x: number; y: number }[],
    ) => unknown[] | null;
    const poly = A.map(([x, y]) => ({ x, y }));
    expect(outlinesMm(loopOf(A).segs, poly)?.length).toBe(1);
    expect(
      outlinesMm([{ kind: "circle", c: { x: 50, y: 50 }, r: 50 }], poly)?.length,
    ).toBe(1);
    // All-poly wire: one outline of chord tuples since
    // v426facingpolyoutline (this pin read null before it;
    // stale on base 5f4baaf, flipped v426facingcoord3dp).
    expect(outlinesMm([{ kind: "poly", pts: poly }], poly)?.length).toBe(1);
    expect(outlinesMm([], poly)).toBeNull();
  });

  test("fix-up inherit preserves outline order; absent/empty outlines fall back (pin)", () => {
    const layers = [
      {
        layer: "P__PROFILE_THRU",
        part: "P",
        operation: "profile",
        start_depth: 0,
        cut_depth: 10,
        segment_count: 8,
        est: {
          area_mm2: 2400,
          min_width_mm: 30,
          perimeter_mm: 280,
          bbox_mm: [0, 0, 140, 30],
          contour_sharp: 0,
          facing_start_mm: [0, 0],
          facing_offset_mm: [-1, -1],
          facing_outward_mm: [0, -1],
          facing_outlines_mm: [tuples(A), tuples(B)],
        },
      },
    ] as never[];
    const fix = fixFacingLayers(layers, [{ name: "P", z_top: 10 }], 12);
    expect(fix.added).toEqual(["P__FACING"]);
    const facing = (layers as { layer: string; est: Record<string, unknown> }[]).find(
      (l) => l.layer === "P__FACING",
    )!;
    expect(
      (facing.est.facing_outlines_mm as number[][][]).map((o) => o[0]![1]),
    ).toEqual([0, 100]);
    // Old estimate (no outlines) and bogus empty list keep the
    // start - toolR*v price byte-identical in kind.
    for (const outlines of [undefined, []] as (Pt[][] | undefined)[]) {
      const ee = entryExit(facingEntry(outlines))!;
      expect(ee.entry[0]).toBeCloseTo(3.175, 3);
      expect(ee.entry[1]).toBeCloseTo(3.175, 3);
    }
  });
});
