// V4.26 facinganchor3dp (facingcoord3dp §4 residual):
// facing outline coords are exact (facingexactcoord), but
// the facing est anchors — start_mm / outward_mm /
// offset_mm (facing_start/outward/offset on the profile
// est) and bbox_mm — remain 3 dp at emission, edge_ys_mm
// is the generator's 6 dp collection, and layout()
// re-rounds every translated anchor/bbox/edge_y to 3 dp.
//
// Consumers (census Dec 16, 2026, base 5bb10b1c; battery
// log §0): with facing_outlines_mm present entryExit
// prices entry/exit from the outlines alone (anchors are
// only the gate + the no-contour/no-raster phantom) and
// estFacing prices flown runs/length from the outlines
// (bbox height still feeds the rapid traverse term).
// Anchor-only records (old/stored/hand ests, a merged
// facing whose outline set dropped, a degenerate wire
// with no outline tuples) price entry from
// start - toolR*offset and the raster line count /
// chord-parity exit from bbox + edge_ys. fixFacingLayers
// copies the profile anchors/bbox/edge_ys onto an
// appended facing; mergeLayerEstimate unions bbox,
// concatenates edge_ys, keeps the first side's anchors.
//
// Census (deterministic synthetic wires x 6 standard
// dias, exact anchors vs 3 dp anchors, all other est
// fields identical): fresh (outlines present) entry/exit
// delta 0 on general/rotated/rounded/circle/boundary
// wires (thin-height phantom-anchor checks move
// <= 0.0007 mm), estFacing delta <= 7.2e-5 s (bbox-height
// rapid term). Anchor-only: entry shift <= 0.0045 mm
// continuous, but the bbox 3 dp grid-phase shift flips
// the raster line count on general coordinates —
// rotated exemplar below: 21 -> 22 lines, exit parity
// flips 56.007 mm, estFacing +2.231 s at EM6.35, driven
// by bbox alone (start/dir rounding alone move entry
// <= 0.0011 mm, price nothing); thin-height anchor-only
// flips to 78.413 mm / 11.0 s; facingLineYs sweep
// 24000 checks, 20 count flips. Stored five-job records
// carry no facing layers/anchors (old records); fresh
// production facings price from outlines, so the priced
// exposure is anchor-only records a fresh classifier
// can still produce (merge-dropped outlines, degenerate
// wires) plus the phantom/thin fresh cases — the record
// should carry exact geometry like the outlines do.
// Fix (M2): exact facing anchors/bbox at emission
// (edge_ys keeps the generator's 6 dp collection),
// unrounded layout translation for them,
// unrounded merge bbox union; other layers' anchors
// (pocket/profile/island) stay 3 dp. Old estimates
// carrying 3 dp anchors price exactly as before (the
// anchors are the record; only emission/translation
// change).
//
// Run: bun test lib/pipeline/facing_anchor_precision.test.ts
import { describe, test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  entryExit,
  estFacing,
  facingLineYs,
  fixFacingLayers,
  makeEndmill,
  toolplanSettings,
  type AssignedEntry,
  type PlanInputLayer,
} from "./toolplan.ts";
import {
  facingOutlinesMm,
  loopOffsetDirMm,
  loopStartOutwardMm,
  mergeLayerEstimate,
} from "./classify.ts";
import { layout } from "./stages.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ClassSeg, Pt } from "../geometry/index.ts";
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
const r3 = (v: number) => Math.round(v * 1000) / 1000;

// Rotated-rect exemplar (census rot14): general
// coordinates, no horizontal edge (no edge_ys).
const ROT = { cx: 73.83363723754883, cy: 75.4350471496582, w: 45.619168281555176, h: 53.37997168302536, th: 1.341333998025006 };
function rotWire() {
  const c = Math.cos(ROT.th);
  const s = Math.sin(ROT.th);
  const P = (lx: number, ly: number) => ({ x: ROT.cx + lx * c - ly * s, y: ROT.cy + lx * s + ly * c });
  const pts = [P(-ROT.w / 2, -ROT.h / 2), P(ROT.w / 2, -ROT.h / 2), P(ROT.w / 2, ROT.h / 2), P(-ROT.w / 2, ROT.h / 2)];
  const segs: ClassSeg[] = pts.map((p, i) => ({ kind: "line", p1: p, p2: pts[(i + 1) % 4]! }));
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const bbox: [number, number, number, number] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  return { c, s, pts, segs, bbox };
}
function rotEst(exact: boolean, outlines: boolean) {
  const { c, s, pts, segs, bbox } = rotWire();
  const f = exact ? (v: number) => v : r3;
  const est: Record<string, unknown> = {
    area_mm2: r3(ROT.w * ROT.h),
    perimeter_mm: r3(2 * (ROT.w + ROT.h)),
    depth_mm: 3,
    min_width_mm: r3(Math.min(bbox[2] - bbox[0], bbox[3] - bbox[1])),
    bbox_mm: bbox.map(f),
    loop_count: 1,
    start_mm: [pts[0]!.x, pts[0]!.y].map(f),
    outward_mm: [s, -c].map(f),
    offset_mm: [s - c, -c - s].map(f),
  };
  if (outlines) est.facing_outlines_mm = facingOutlinesMm(segs, pts);
  return est;
}
function facingLayer(est: Record<string, unknown>): PlanInputLayer {
  return { layer: "L", operation: "facing", start_depth: 0, cut_depth: 3, est } as PlanInputLayer;
}
function facingEntry(diaMm: number, est: Record<string, unknown>): AssignedEntry {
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
    _L: facingLayer(est),
  } as AssignedEntry;
}

describe("facing anchors exact (v426facinganchor3dp)", () => {
  test("exact start/outward/offset on a general-coordinate wire", () => {
    const { c, s, pts, segs } = rotWire();
    const [start, outward] = loopStartOutwardMm(segs, pts, true);
    expect(start).toEqual([pts[0]!.x, pts[0]!.y]);
    // Direction from the poly edge, normalized — exact
    // geometry, not the analytic [s, -c] bit-for-bit.
    expect(outward![0]).toBeCloseTo(s, 12);
    expect(outward![1]).toBeCloseTo(-c, 12);
    const v = loopOffsetDirMm(segs, pts, true)!;
    expect(v[0]).toBeCloseTo(s - c, 12);
    expect(v[1]).toBeCloseTo(-c - s, 12);
    // Default is exact on every layer since
    // v426profilepocketislandanchor3dp; explicit false
    // keeps the old 3 dp record form.
    const [startD, outwardD] = loopStartOutwardMm(segs, pts);
    expect(startD).toEqual(start);
    expect(outwardD).toEqual(outward);
    const [start3, outward3] = loopStartOutwardMm(segs, pts, false);
    expect(start3).toEqual([r3(pts[0]!.x), r3(pts[0]!.y)]);
    expect(outward3).toEqual([r3(s), r3(-c)]);
  });

  test("exact lone-circle and rounded-rect tangent anchors", () => {
    const circ: ClassSeg[] = [{ kind: "circle", c: { x: 40.123456789, y: 35.987654321 }, r: 21.345678912 }];
    const poly: Pt[] = [
      { x: 61.469135701, y: 35.987654321 },
      { x: 40.123456789, y: 57.333333233 },
      { x: 18.777777877, y: 35.987654321 },
      { x: 40.123456789, y: 14.641975409 },
    ];
    const [start, outward] = loopStartOutwardMm(circ, poly, true);
    expect(start).toEqual([40.123456789 + 21.345678912, 35.987654321]);
    expect(outward).toEqual([1, 0]);
    expect(loopOffsetDirMm(circ, poly, true)).toEqual([1, 0]);

    // Rounded rect, start on the left edge below the top
    // arc: outward (-1, 0), offset v = (-1, sqrt2 - 1)
    // from the poly neighbours (arc-side diagonal normal
    // + left-edge normal).
    const x0 = 0.123456789;
    const y0 = 0.234567891;
    const x1 = 120.123456789;
    const y1 = 80.234567891;
    const r = 8.345678912;
    const segs: ClassSeg[] = [
      { kind: "line", p1: { x: x0, y: y1 - r }, p2: { x: x0, y: y0 + r } },
      { kind: "arc", c: { x: x0 + r, y: y0 + r }, r, a0: 180, a1: 270 },
      { kind: "line", p1: { x: x0 + r, y: y0 }, p2: { x: x1 - r, y: y0 } },
      { kind: "arc", c: { x: x1 - r, y: y0 + r }, r, a0: -90, a1: 0 },
      { kind: "line", p1: { x: x1, y: y0 + r }, p2: { x: x1, y: y1 - r } },
      { kind: "arc", c: { x: x1 - r, y: y1 - r }, r, a0: 0, a1: 90 },
      { kind: "line", p1: { x: x1 - r, y: y1 }, p2: { x: x0 + r, y: y1 } },
      { kind: "arc", c: { x: x0 + r, y: y1 - r }, r, a0: 90, a1: 180 },
    ];
    const rpoly: Pt[] = [
      { x: x0, y: y1 - r }, { x: x0, y: y0 + r }, { x: x0 + r, y: y0 }, { x: x1 - r, y: y0 },
      { x: x1, y: y0 + r }, { x: x1, y: y1 - r }, { x: x1 - r, y: y1 }, { x: x0 + r, y: y1 },
    ];
    const [rstart, routward] = loopStartOutwardMm(segs, rpoly, true);
    expect(rstart).toEqual([x0, y1 - r]);
    expect(routward).toEqual([-1, 0]);
    const v = loopOffsetDirMm(segs, rpoly, true)!;
    expect(v[0]).toBeCloseTo(-1, 12);
    expect(v[1]).toBeCloseTo(Math.SQRT2 - 1, 12);
  });

  test("anchor-only exemplar: exact bbox keeps 21 lines, 3 dp flips to 22", () => {
    const tool = makeEndmill(6.35, SETTINGS);
    const exact = rotEst(true, false);
    const rounded = rotEst(false, false);
    expect(facingLineYs(exact.bbox_mm as never, [], 3.175, tool.stepover_mm).length).toBe(21);
    expect(facingLineYs(rounded.bbox_mm as never, [], 3.175, tool.stepover_mm).length).toBe(22);
    expect(estFacing(facingLayer(exact), tool, SETTINGS)).toBeCloseTo(55.059573974606636, 9);
    // Old 3 dp estimate prices exactly as before.
    expect(estFacing(facingLayer(rounded), tool, SETTINGS)).toBeCloseTo(57.2905399594238, 9);
    const eeExact = entryExit(facingEntry(6.35, exact))!;
    const eeRounded = entryExit(facingEntry(6.35, rounded))!;
    expect(eeExact.exit[0]).toBeCloseTo(101.83717800921828, 9);
    expect(eeExact.exit[1]).toBeCloseTo(100.49258541095443, 9);
    expect(eeRounded.exit).toEqual([45.83, 100.543]);
  });

  test("fresh outlines: entry/exit identical exact vs 3 dp anchors", () => {
    const exact = rotEst(true, true);
    const rounded = rotEst(false, true);
    for (const dia of [12.7, 6.35, 1.5875]) {
      expect(entryExit(facingEntry(dia, exact))).toEqual(entryExit(facingEntry(dia, rounded)));
      const d = Math.abs(
        estFacing(facingLayer(exact), makeEndmill(dia, SETTINGS), SETTINGS) -
          estFacing(facingLayer(rounded), makeEndmill(dia, SETTINGS), SETTINGS),
      );
      expect(d).toBeLessThan(0.001);
    }
  });

  test("merged bbox union + edge_ys exact; fix-up copies exact anchors", () => {
    const e0: Record<string, unknown> = {
      area_mm2: 100, perimeter_mm: 40, bbox_mm: [0.123456789, 0.234567891, 10.123456789, 10.234567891],
      edge_ys_mm: [0.234567891], start_mm: [0.123456789, 0.234567891],
      outward_mm: [0.9737888312162084, -0.2274539781990429], offset_mm: [0.7463348530171655, -1.2012428094152514],
    };
    mergeLayerEstimate(e0 as never, {
      area_mm2: 100, perimeter_mm: 40, bbox_mm: [5.345678912, -1.456789123, 20.345678912, 8.456789123],
      edge_ys_mm: [8.456789123],
    } as never);
    expect(e0.bbox_mm).toEqual([0.123456789, -1.456789123, 20.345678912, 10.234567891]);
    expect(e0.edge_ys_mm).toEqual([0.234567891, 8.456789123]);
    expect(e0.start_mm).toEqual([0.123456789, 0.234567891]);

    const layers = [
      {
        layer: "P01__PROFILE_THRU", part: "P01", operation: "profile", start_depth: 0, cut_depth: 10,
        segment_count: 4,
        est: {
          area_mm2: 9600, perimeter_mm: 400, min_width_mm: 80,
          bbox_mm: [0.123456789, 0.234567891, 120.123456789, 80.234567891],
          edge_ys_mm: [0.234567891, 80.234567891],
          facing_start_mm: [0.123456789, 71.888888979],
          facing_outward_mm: [-1, 0],
          facing_offset_mm: [-1, Math.SQRT2 - 1],
        },
      },
    ] as never[];
    const parts = [{ name: "P01", z_top: 10, thickness: 10 }] as never[];
    fixFacingLayers(layers as never, parts as never, 13);
    const facing = (layers as unknown as { operation: string; est: Record<string, unknown> }[])
      .find((l) => l.operation === "facing")!;
    expect(facing.est.start_mm).toEqual([0.123456789, 71.888888979]);
    expect(facing.est.offset_mm).toEqual([-1, Math.SQRT2 - 1]);
    expect(facing.est.bbox_mm).toEqual([0.123456789, 0.234567891, 120.123456789, 80.234567891]);
    expect(facing.est.edge_ys_mm).toEqual([0.234567891, 80.234567891]);
  });

  test("layout translation unrounded for facing/profile anchors (pocket too since profilepocketislandanchor3dp)", () => {
    const config = {
      clamp_margin_mm: 15, material: null, cut_direction: null, web_min_mm: 5,
      pin_clearance_mm: 3, pin_diameter_mm: 6, toolplan: CFG,
    } as never;
    const anchorEst = {
      area_mm2: 9600, perimeter_mm: 400, min_width_mm: 80,
      bbox_mm: [0.123456789, 0.234567891, 120.123456789, 80.234567891],
      edge_ys_mm: [0.234567891, 80.234567891],
      start_mm: [0.123456789, 71.888888979],
      outward_mm: [-1, 0],
      offset_mm: [-1, Math.SQRT2 - 1],
      facing_start_mm: [0.123456789, 71.888888979],
      facing_outward_mm: [-1, 0],
      facing_offset_mm: [-1, Math.SQRT2 - 1],
    };
    const job = {
      flags: [],
      parts: [{
        name: "P01", footprint_mm: [120, 80], z_top: 10,
        stock: { x_min: 0, y_min: 0, x_max: 120, y_max: 80, z_min: 0, z_max: 10 }, holes: [],
      }],
      layers: [
        { layer: "P01__FACING", part: "P01", operation: "facing", start_depth: 0, cut_depth: 1, segment_count: 8, est: { ...anchorEst } },
        { layer: "P01__PROFILE_THRU", part: "P01", operation: "profile", start_depth: 0, cut_depth: 10, segment_count: 8, est: { ...anchorEst } },
        { layer: "P01__POCKET", part: "P01", operation: "pocket", start_depth: 0, cut_depth: 5, segment_count: 4, est: { ...anchorEst } },
      ],
    } as never;
    const dir = jobDirFromPath(mkdtempSync(join(tmpdir(), "facinganchor-")));
    const out = layout({ config, dir, kernel: null } as never, job, {});
    const byOp = (op: string) =>
      (out.layers.find((l) => l.operation === op)!.est as Record<string, unknown>);
    // Exact anchors survive the placement add unrounded
    // (dx/dy read off the placed stock).
    const dx = out.parts[0]!.stock.x_min;
    const dy = out.parts[0]!.stock.y_min;
    for (const op of ["facing", "profile"]) {
      const est = byOp(op);
      expect((est.bbox_mm as number[])[0]).toBe(0.123456789 + dx);
      expect((est.edge_ys_mm as number[])[0]).toBe(0.234567891 + dy);
      expect((est.facing_start_mm as number[])[0]).toBe(0.123456789 + dx);
    }
    expect((byOp("facing").start_mm as number[])[0]).toBe(0.123456789 + dx);
    // Profile farthest + pocket anchors exact/unrounded
    // since v426profilepocketislandanchor3dp; pocket bbox
    // exact since v426descriptorbbox3dp.
    expect((byOp("profile").start_mm as number[])[0]).toBe(0.123456789 + dx);
    expect((byOp("pocket").start_mm as number[])[0]).toBe(0.123456789 + dx);
    expect((byOp("pocket").bbox_mm as number[])[0]).toBe(0.123456789 + dx);
  });
});
