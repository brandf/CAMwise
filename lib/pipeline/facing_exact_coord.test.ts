// V4.26 facingexactcoord (hugeradiusangle §4 composition
// residual): facing outline coords/radius are emitted 9 dp
// (facingcoord3dp) and arc angles 9 dp on this base
// (hugeradiusangle owns exact angles, not merged here).
// Census Dec 16, 2026 (base 5327669e; battery log §0):
// deterministic synthetic wires x 6 standard dias, replica
// facingContourStart vs flown offsetLoop contour:
// general-coordinate huge rounded rects (40 wires r400-700,
// coords >9 dp, 240 checks, flown contour itself vanishes
// 70) — extra vanish vs flown: 9dp coords+9dp angles 145,
// EXACT coords+9dp angles 158, 9dp coords+exact angles 71,
// exact+exact 0 with max start err 0 (bit-exact replica);
// general normal (40 wires r3-43, 240 checks) vanish 0 in
// every variant, max err 2.8e-4 at 9dp coords, 0 exact;
// aligned huge (4 wires, 24 checks) 15/15/0/0; boundary
// (3 wires, 18 checks) 0 everywhere, err 1.3e-7 at 9dp, 0
// exact. Neither rounding removal alone closes the huge
// general-coordinate residual — the offsetLoop predicates
// flip on either perturbation — only exact coords composed
// with exact angles replicates the flown survive/vanish
// pattern. Exact coords are therefore the record this
// slice owns: they remove the coord perturbation (start
// err 0 whenever the contour survives, vs 1.1e-3 max at
// 9dp on the huge family) and compose with
// hugeradiusangle's exact angles to close the residual;
// the interim exact-coords+9dp-angles vanish count on
// r400-700 general wires is angle-bound, not coord-bound
// (production facing radii max 50, general-normal vanish
// 0 in every variant). Fix (M2): coords/radius emitted
// unrounded (full double) on every wire form and layout()
// translation adds dx/dy unrounded. Angles stay 9 dp here
// (hugeradiusangle's record, not re-litigated). Old
// estimates carrying 9 dp tuples price exactly as before.
//
// Run: bun test lib/pipeline/facing_exact_coord.test.ts
import { describe, test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  entryExit,
  facingContourStart,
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
import { offsetLoop, segStart, type Seg } from "../geometry/index.ts";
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

type XY = [number, number];
const lineSeg = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
  kind: "line",
  p1: { x: x1, y: y1 },
  p2: { x: x2, y: y2 },
});
const arcSeg = (x: number, y: number, r: number, a0: number, a1: number): ClassSeg => ({
  kind: "arc",
  c: { x, y },
  r,
  a0,
  a1,
});
const ptsOf = (pts: XY[]): Pt[] => pts.map(([x, y]) => ({ x, y }));

function roundedRect(x0: number, y0: number, x1: number, y1: number, r: number) {
  const segs: ClassSeg[] = [
    lineSeg(x0, y1 - r, x0, y0 + r),
    arcSeg(x0 + r, y0 + r, r, 180, 270),
    lineSeg(x0 + r, y0, x1 - r, y0),
    arcSeg(x1 - r, y0 + r, r, -90, 0),
    lineSeg(x1, y0 + r, x1, y1 - r),
    arcSeg(x1 - r, y1 - r, r, 0, 90),
    lineSeg(x1 - r, y1, x0 + r, y1),
    arcSeg(x0 + r, y1 - r, r, 90, 180),
  ];
  const pts: XY[] = [
    [x0, y1 - r], [x0, y0 + r], [x0 + r, y0], [x1 - r, y0],
    [x1, y0 + r], [x1, y1 - r], [x1 - r, y1], [x0 + r, y1],
  ];
  const flown: Seg[] = [
    { kind: "line", p1: { x: x0, y: y1 - r }, p2: { x: x0, y: y0 + r } },
    { kind: "arc", c: { x: x0 + r, y: y0 + r }, r, a0: Math.PI, a1: (3 * Math.PI) / 2, ccw: true },
    { kind: "line", p1: { x: x0 + r, y: y0 }, p2: { x: x1 - r, y: y0 } },
    { kind: "arc", c: { x: x1 - r, y: y0 + r }, r, a0: -Math.PI / 2, a1: 0, ccw: true },
    { kind: "line", p1: { x: x1, y: y0 + r }, p2: { x: x1, y: y1 - r } },
    { kind: "arc", c: { x: x1 - r, y: y1 - r }, r, a0: 0, a1: Math.PI / 2, ccw: true },
    { kind: "line", p1: { x: x1 - r, y: y1 }, p2: { x: x0 + r, y: y1 } },
    { kind: "arc", c: { x: x0 + r, y: y1 - r }, r, a0: Math.PI / 2, a1: Math.PI, ccw: true },
  ];
  return { segs, pts, flown };
}

// General-coordinate wire: every coord/radius carries
// digits past 9 dp.
const G = roundedRect(
  0.123456789123,
  0.234567891234,
  120.345678912345,
  80.456789123456,
  8.123456789123,
);
// Census exemplar: general huge wire whose flown contour
// survives EM9.525 but every 9 dp variant vanishes; only
// exact coords + exact angles replicates it.
const H = roundedRect(
  0.6019843225309731,
  0.29778969393907384,
  0.6019843225309731 + 2 * 589.7451681650409 + 37.123456789123,
  0.29778969393907384 + 2 * 589.7451681650409 + 11.987654321987,
  589.7451681650409,
);

function facingEst(segs: ClassSeg[], outlinePts: XY[]): Record<string, unknown> {
  const poly = ptsOf(outlinePts);
  const [start, outward] = loopStartOutwardMm(segs, poly);
  const v = loopOffsetDirMm(segs, poly);
  const xs = outlinePts.map((p) => p[0]);
  const ys = outlinePts.map((p) => p[1]);
  const outlines = facingOutlinesMm(segs, poly);
  return {
    bbox_mm: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
    perimeter_mm: 400,
    start_mm: start,
    outward_mm: outward,
    offset_mm: v,
    ...(outlines !== null ? { facing_outlines_mm: outlines } : {}),
  };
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
    _L: {
      layer: "L",
      operation: "facing",
      start_depth: 0,
      cut_depth: 1,
      est: est as PlanInputLayer["est"],
    },
  };
}

describe("facingOutlinesMm: coords/radius exact (V4.26 facingexactcoord)", () => {
  test("general wire: tuples carry full-precision coords/radius, angles 9 dp", () => {
    const out = facingOutlinesMm(G.segs, ptsOf(G.pts))!;
    expect(out[0]![0]).toEqual([
      0,
      0.123456789123,
      80.456789123456 - 8.123456789123,
      0.123456789123,
      0.234567891234 + 8.123456789123,
    ]);
    expect(out[0]![1]).toEqual([
      1,
      0.123456789123 + 8.123456789123,
      0.234567891234 + 8.123456789123,
      8.123456789123,
      3.141592654,
      4.71238898,
      1,
    ]);
    expect(out[0]![4]).toEqual([
      0,
      120.345678912345,
      0.234567891234 + 8.123456789123,
      120.345678912345,
      80.456789123456 - 8.123456789123,
    ]);
  });

  test("lone circle, line-only, poly chords: exact coords", () => {
    expect(
      facingOutlinesMm(
        [{ kind: "circle", c: { x: 50.123456789123, y: 50.234567891234 }, r: 50.123456789123 }],
        [{ x: 100.246913578246, y: 50.234567891234 }],
      ),
    ).toEqual([[[1, 50.123456789123, 50.234567891234, 50.123456789123, 0, 6.283185307, 1]]]);
    const lineOnly = facingOutlinesMm(
      [
        lineSeg(0.123456789123, 0.234567891234, 120.123456789123, 0.234567891234),
        lineSeg(120.123456789123, 0.234567891234, 120.123456789123, 80.234567891234),
        lineSeg(120.123456789123, 80.234567891234, 0.123456789123, 80.234567891234),
        lineSeg(0.123456789123, 80.234567891234, 0.123456789123, 0.234567891234),
      ],
      ptsOf([
        [0.123456789123, 0.234567891234],
        [120.123456789123, 0.234567891234],
        [120.123456789123, 80.234567891234],
        [0.123456789123, 80.234567891234],
      ]),
    );
    expect(lineOnly![0]![0]).toEqual([
      0, 0.123456789123, 0.234567891234, 120.123456789123, 0.234567891234,
    ]);
    const base = roundedRect(0.123456789123, 0.234567891234, 120.123456789123, 80.234567891234, 8.123456789123);
    const topPts: Pt[] = [
      { x: 112.123456789123, y: 80.234567891234 },
      { x: 80.123456789123, y: 80.234567891234 },
      { x: 40.654321987654, y: 80.234567891234 },
      { x: 8.246913578246, y: 80.234567891234 },
    ];
    const segs: ClassSeg[] = [...base.segs.slice(0, 6), { kind: "poly", pts: topPts }, base.segs[7]!];
    const outlines = facingOutlinesMm(segs, ptsOf(base.pts))!;
    expect(outlines[0]![6]).toEqual([
      0, 112.123456789123, 80.234567891234, 80.123456789123, 80.234567891234,
    ]);
    expect(outlines[0]![7]).toEqual([
      0, 80.123456789123, 80.234567891234, 40.654321987654, 80.234567891234,
    ]);
    expect(outlines[0]![1]![3]).toBe(8.123456789123);
  });

  test("composed exact coords + exact angles replicates flown huge contour", () => {
    // Hand-carried exact/exact tuples (the composition
    // record): contour start bit-identical to flown.
    const exact = [
      H.flown.map((s) =>
        s.kind === "line"
          ? [0, s.p1.x, s.p1.y, s.p2.x, s.p2.y]
          : [1, s.c.x, s.c.y, s.r, s.a0, s.a1, 1],
      ),
    ];
    const off = offsetLoop({ layer: "FACING", segs: H.flown, closed: true }, -9.525 / 2, {
      join: "round",
    })!;
    const flownStart = segStart(off[0]!);
    const cs = facingContourStart(
      { facing_outlines_mm: exact } as never,
      9.525 / 2,
    )!;
    expect(cs[0]).toBe(flownStart.x);
    expect(cs[1]).toBe(flownStart.y);
    expect(cs[0]).toBeCloseTo(5.3644843225309735, 12);
    // The emitted record carries the exact coords half of
    // the composition (angles are hugeradiusangle's).
    const emitted = facingOutlinesMm(H.segs, ptsOf(H.pts))!;
    expect(emitted[0]![1]![1]).toBe(0.6019843225309731 + 589.7451681650409);
    expect(emitted[0]![1]![3]).toBe(589.7451681650409);
    expect(emitted[0]![0]![1]).toBe(0.6019843225309731);
  });

  test("old estimate carrying 9 dp tuples: price unchanged (pin)", () => {
    const est = facingEst(G.segs, G.pts);
    const r9 = (v: number) => Math.round(v * 1e9) / 1e9;
    est.facing_outlines_mm = [
      G.flown.map((s) =>
        s.kind === "line"
          ? [0, r9(s.p1.x), r9(s.p1.y), r9(s.p2.x), r9(s.p2.y)]
          : [1, r9(s.c.x), r9(s.c.y), r9(s.r), r9(s.a0), r9(s.a1), 1],
      ),
    ];
    const ee = entryExit(facingEntry(12.7, est))!;
    // Contour start of the 9 dp record, measured on base.
    expect(ee.entry[0]).toBeCloseTo(6.473456789, 6);
    expect(ee.entry[1]).toBeCloseTo(72.33333227824497, 9);
  });

  test("merged + fix-up inherit exact outlines; layout translation unrounded", () => {
    const e0 = facingEst(G.segs, G.pts);
    const shifted = roundedRect(200.123456789123, 0.234567891234, 320.123456789123, 80.234567891234, 8.123456789123);
    mergeLayerEstimate(e0 as never, facingEst(shifted.segs, shifted.pts) as never);
    expect((e0.facing_outlines_mm as unknown[]).length).toBe(2);
    expect((e0.facing_outlines_mm as number[][][])[1]![0]![1]).toBe(200.123456789123);

    const est = facingEst(G.segs, G.pts);
    const config = {
      clamp_margin_mm: 15,
      material: null,
      cut_direction: null,
      web_min_mm: 5,
      pin_clearance_mm: 3,
      pin_diameter_mm: 6,
      toolplan: CFG,
    } as never;
    const job = {
      flags: [],
      parts: [
        {
          name: "P01",
          footprint_mm: [120, 80],
          z_top: 10,
          stock: { x_min: 0, y_min: 0, x_max: 120, y_max: 80, z_min: 0, z_max: 10 },
          holes: [],
        },
      ],
      layers: [
        {
          layer: "P01__FACING",
          part: "P01",
          operation: "facing",
          start_depth: 0,
          cut_depth: 1,
          segment_count: 8,
          est: { ...est, area_mm2: 9600, min_width_mm: 80 },
        },
      ],
    } as never;
    const dir = jobDirFromPath(mkdtempSync(join(tmpdir(), "facingexact-")));
    const out = layout({ config, dir, kernel: null } as never, job, {});
    const placed = (out.layers[0]!.est as Record<string, unknown>)
      .facing_outlines_mm as number[][][];
    // Placement is (+15, +15); exact coords survive the add.
    expect(placed[0]![0]![1]).toBe(0.123456789123 + 15);
    expect(placed[0]![1]![1]).toBe(0.123456789123 + 8.123456789123 + 15);
    expect(placed[0]![1]![3]).toBe(8.123456789123);
  });
});
