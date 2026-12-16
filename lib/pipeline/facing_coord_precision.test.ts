// V4.26 facingcoord3dp (facingarc9dp residual): facing
// outline coordinate/radius precision. facingOutlinesMm
// emits arc angles at 9 dp on every wire, but coords/radius
// at 3 dp, and layout() re-rounds translated outline coords
// to 3 dp. At 3 dp the line-endpoint / arc-endpoint mismatch
// reaches 0.001 mm, which can vanish the replicated contour
// (facingContourStart's offsetLoop) on a wire whose generator
// contour flies, so entryExit prices the first raster run
// instead of the contour start; where the contour survives
// its start can shift far past the 0.0005 mm rounding bound
// (offset trim amplification at the seam arc).
//
// Census Dec 11, 2026 (base 5f4baaf; battery log §0):
// production delta ZERO — corpus 39 facing layers (29
// arc-bearing, 62 arc segs, 10 line-only) x 6 standard dias
// = 234 checks, 3 dp vs 9 dp coords/radius vs flown DXF
// primitives (offsetLoop round + facingRaster): vanish 0/0,
// max contour/raster/entry/exit delta 2.83e-7, line/run/
// contour-count diffs 0, raster-length diff 0; production
// coords are exact at 3 dp up to 2.0e-7 residue and radii
// exact. Hostile delta REAL — 781 synthetic wires (rounded-
// rect 3 dp-boundary frac grid x2 frames, 200 deterministic
// general-coordinate rounded rects, line-only rects, lone
// circles, tiny/huge radius, wrap seam, poly-bearing) x 6
// dias = 4686 checks from generator primitives: 3 dp
// vanishes 151 (boundary grid 72/2916, general coords
// 77/1200), 9 dp vanishes 2 (both the r=500.00049 huge wire,
// where the 9 dp ANGLE endpoint gap is 2.1e-7 — an angle
// residual, not coords); max contour err vs flown 0.169 mm
// at 3 dp; max tuple endpoint gap 0.001 mm at 3 dp vs
// 2.1e-7 at 9 dp. Exemplars: the boundary wire below
// (0.00049,0.00049)-(120,80) r8.00049 vanishes at EM12.7,
// entry priced at the first raster run 65.666 mm from the
// flown contour start; the 0.00051 wire's contour survives
// shifted 0.058-0.114 mm (EM12.7-EM3.175) and vanishes at
// EM1.5875 (entry 71.532 mm off); a general-coordinate wire
// shifts 0.169 mm at EM3.175 and vanishes at EM1.5875
// (62.876 mm off). Raster ends shift up to 0.030 mm (wrap
// seam wire); line counts unchanged in the raster sample.
// Any DXF whose facing coords are not 3 dp-aligned (general
// CAD coordinates) can carry this; the bench corpus happens
// to be aligned. Fix (M2): coords/radius 9 dp on every wire
// (outlined, poly chords, lone circle) and layout()
// translation re-rounds at 9 dp. Old estimates carrying
// 3 dp tuples price exactly as before (the tuples are the
// record; only new emission/translation changes).
//
// Run: bun test lib/pipeline/facing_coord_precision.test.ts
import { describe, test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  entryExit,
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
import { facingRaster, pocketGeometry } from "../execution/toolpaths.ts";
import { offsetLoop, segStart, segEnd, type Loop, type Seg } from "../geometry/index.ts";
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

/** Rounded-rect facing wire in machined traversal, plus the
 * same wire as the generator flies it (true coords/angles). */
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

// The 3 dp-boundary vanish wire: coords/radius just under
// the rounding boundary, so line endpoints round down while
// arc centres round up — 0.001 mm endpoint mismatch.
const V = roundedRect(0.00049, 0.00049, 120, 80, 8.00049);
// The just-over-boundary shift wire.
const S = roundedRect(0.00051, 0, 120, 80, 8.00051);

/** buildFacing's first/last flown XY from its primitives. */
function flownSegs(outlinesSegs: Seg[][], diaMm: number): { first: XY; last: XY } {
  const tool = makeEndmill(diaMm, SETTINGS);
  const toolR = diaMm / 2;
  const stepover = tool.stepover_mm > 0 ? tool.stepover_mm : diaMm * 0.4;
  const loops: Loop[] = outlinesSegs.map((segs) => ({
    layer: "FACING",
    closed: true,
    segs,
  }));
  const geom = pocketGeometry(loops);
  let first: XY | null = null;
  let last: XY | null = null;
  for (const o of geom.outers) {
    const off = offsetLoop(o.loop, -toolR, { join: "round" });
    if (off) {
      const s = segStart(off[0]!);
      first ??= [s.x, s.y];
      const e = segEnd(off[off.length - 1]!);
      last = [e.x, e.y];
    }
  }
  for (const o of geom.outers) {
    let dir = 1;
    for (const line of facingRaster(o, toolR, stepover)) {
      const runs =
        dir === 1 ? line.runs : [...line.runs].reverse().map(([a, b]) => [b, a] as [number, number]);
      for (const [a, b] of runs) {
        first ??= [a, line.y];
        last = [b, line.y];
      }
      dir = -dir;
    }
  }
  if (first === null || last === null) throw new Error("nothing flies");
  return { first, last };
}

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

const err = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1]);

describe("facingOutlinesMm: coords/radius exact (V4.26 facingcoord3dp, exact facingexactcoord)", () => {
  test("boundary wire: tuples carry exact coords/radius", () => {
    expect(facingOutlinesMm(V.segs, ptsOf(V.pts))).toEqual([
      [
        [0, 0.00049, 71.99951, 0.00049, 8.000979999999998],
        [1, 8.000979999999998, 8.000979999999998, 8.00049, 3.141592654, 4.71238898, 1],
        [0, 8.000979999999998, 0.00049, 111.99951, 0.00049],
        [1, 111.99951, 8.000979999999998, 8.00049, -1.570796327, 0, 1],
        [0, 120, 8.000979999999998, 120, 71.99951],
        [1, 111.99951, 71.99951, 8.00049, 0, 1.570796327, 1],
        [0, 111.99951, 80, 8.000979999999998, 80],
        [1, 8.000979999999998, 71.99951, 8.00049, 1.570796327, 3.141592654, 1],
      ],
    ]);
  });

  test("lone circle, line-only, wrap seam, tiny/huge radius: exact coords", () => {
    expect(
      facingOutlinesMm(
        [{ kind: "circle", c: { x: 50.00049, y: 50.00051 }, r: 50.00049 }],
        [{ x: 100.00098, y: 50.00051 }],
      ),
    ).toEqual([[[1, 50.00049, 50.00051, 50.00049, 0, 6.283185307, 1]]]);
    const lineOnly = facingOutlinesMm(
      [
        lineSeg(0.00049, 0.00051, 120.00049, 0.00051),
        lineSeg(120.00049, 0.00051, 120.00049, 80.00051),
        lineSeg(120.00049, 80.00051, 0.00049, 80.00051),
        lineSeg(0.00049, 80.00051, 0.00049, 0.00051),
      ],
      ptsOf([[0.00049, 0.00051], [120.00049, 0.00051], [120.00049, 80.00051], [0.00049, 80.00051]]),
    );
    expect(lineOnly![0]![0]).toEqual([0, 0.00049, 0.00051, 120.00049, 0.00051]);
    // Arc crossing pi (90 -> 270 deg through 180), boundary centre/radius.
    const wrap = facingOutlinesMm(
      [
        lineSeg(0.00049, -19.99998, 40.00051, -19.99998),
        lineSeg(40.00051, -19.99998, 40.00051, 20.001),
        lineSeg(40.00051, 20.001, 0.00049, 20.001),
        arcSeg(0.00049, 0.00051, 20.00049, 90, 270),
      ],
      ptsOf([[0.00049, -19.99998], [40.00051, -19.99998], [40.00051, 20.001], [0.00049, 20.001], [-19.99998, 0.00051]]),
    );
    expect(wrap![0]![3]).toEqual([1, 0.00049, 0.00051, 20.00049, 1.570796327, 4.71238898, 1]);
    const tiny = facingOutlinesMm(
      [lineSeg(0, 0, 40, 0), arcSeg(40, 0.50049, 0.50049, -90, 90), lineSeg(40, 1.00098, 0, 1.00098), lineSeg(0, 1.00098, 0, 0)],
      ptsOf([[0, 0], [40, 0], [40.50049, 0.50049], [40, 1.00098], [0, 1.00098]]),
    );
    expect(tiny![0]![1]).toEqual([1, 40, 0.50049, 0.50049, -1.570796327, 1.570796327, 1]);
    const huge = facingOutlinesMm(
      [lineSeg(0, 0, 400, 0), arcSeg(400, 500.00049, 500.00049, -90, 0), lineSeg(900.00049, 500.00049, 900.00049, 600), lineSeg(900.00049, 600, 0, 600), lineSeg(0, 600, 0, 0)],
      ptsOf([[0, 0], [400, 0], [900.00049, 500.00049], [900.00049, 600], [0, 600]]),
    );
    expect(huge![0]![1]).toEqual([1, 400, 500.00049, 500.00049, -1.570796327, 0, 1]);
  });

  test("poly-bearing wire: chord coords exact", () => {
    const base = roundedRect(0.00049, 0.00051, 120.00049, 80.00051, 8.00049);
    const topPts: Pt[] = [
      { x: 112, y: 80.00051 },
      { x: 80.123456, y: 80.00051 },
      { x: 40.654321, y: 80.00051 },
      { x: 8.00098, y: 80.00051 },
    ];
    const segs: ClassSeg[] = [...base.segs.slice(0, 6), { kind: "poly", pts: topPts }, base.segs[7]!];
    const outlines = facingOutlinesMm(segs, ptsOf(base.pts))!;
    // Seam rotation: first line/arc seg first, poly chords in place.
    expect(outlines[0]![6]).toEqual([0, 112, 80.00051, 80.123456, 80.00051]);
    expect(outlines[0]![7]).toEqual([0, 80.123456, 80.00051, 40.654321, 80.00051]);
    expect(outlines[0]![1]).toEqual([1, 8.000979999999998, 8.001, 8.00049, 3.141592654, 4.71238898, 1]);
  });
});

describe("boundary facing entry = flown contour start at every standard dia", () => {
  test("vanish wire EM12.7: contour survives (3 dp vanished, entry 65.666 off)", () => {
    const ee = entryExit(facingEntry(12.7, facingEst(V.segs, V.pts)))!;
    const fl = flownSegs([V.flown], 12.7);
    expect(err(ee.entry, fl.first)).toBeLessThan(0.01);
    expect(err(ee.exit, fl.last)).toBeLessThan(0.01);
    expect(ee.entry[0]).toBeCloseTo(6.35049, 3);
    expect(ee.entry[1]).toBeCloseTo(71.99951, 3);
  });

  test("vanish + shift wires, all standard dias: entry/exit flown", () => {
    for (const w of [V, S]) {
      for (const dia of [12.7, 9.525, 6.35, 4.7625, 3.175, 1.5875]) {
        const ee = entryExit(facingEntry(dia, facingEst(w.segs, w.pts)))!;
        const fl = flownSegs([w.flown], dia);
        expect(err(ee.entry, fl.first)).toBeLessThan(0.01);
        expect(err(ee.exit, fl.last)).toBeLessThan(0.01);
      }
    }
  });

  test("old estimate carrying 3 dp tuples: price byte-identical (pin)", () => {
    // The pre-fix emission, hand-carried: the tuples are the
    // record, so EM12.7 still prices the first raster run.
    const est = facingEst(V.segs, V.pts);
    est.facing_outlines_mm = [
      [
        [0, 0, 72, 0, 8.001],
        [1, 8.001, 8.001, 8, 3.141592654, 4.71238898, 1],
        [0, 8.001, 0, 112, 0],
        [1, 112, 8.001, 8, -1.570796327, 0, 1],
        [0, 120, 8.001, 120, 72],
        [1, 112, 72, 8, 0, 1.570796327, 1],
        [0, 112, 80, 8.001, 80],
        [1, 8.001, 72, 8, 1.570796327, 3.141592654, 1],
      ],
    ];
    const ee = entryExit(facingEntry(12.7, est))!;
    expect(ee.entry[0]).toBeCloseTo(7.82861328125, 6);
    expect(ee.entry[1]).toBeCloseTo(6.35, 6);
    expect(ee.exit[0]).toBeCloseTo(112.181640625, 6);
    expect(ee.exit[1]).toBeCloseTo(73.65, 6);
  });

  test("merged boundary wires concatenate; fix-up inherits 9 dp outlines", () => {
    const e0 = facingEst(V.segs, V.pts);
    const shifted = roundedRect(200.00049, 0.00049, 320, 80, 8.00049);
    mergeLayerEstimate(e0 as never, facingEst(shifted.segs, shifted.pts) as never);
    expect((e0.facing_outlines_mm as unknown[]).length).toBe(2);
    const ee = entryExit(facingEntry(12.7, e0))!;
    expect(ee.entry[0]).toBeCloseTo(6.35049, 3);
    expect(ee.entry[1]).toBeCloseTo(71.99951, 3);

    const est = facingEst(V.segs, V.pts);
    const layers = [
      {
        layer: "P01_P01__PROFILE_THRU",
        part: "P01_P01",
        operation: "profile",
        start_depth: 0,
        cut_depth: 10,
        segment_count: 8,
        est: {
          area_mm2: 9600,
          min_width_mm: 80,
          perimeter_mm: 400,
          bbox_mm: est.bbox_mm,
          contour_sharp: 0,
          facing_start_mm: est.start_mm,
          facing_offset_mm: est.offset_mm,
          facing_outward_mm: est.outward_mm,
          facing_outlines_mm: est.facing_outlines_mm,
        },
      },
    ] as never[];
    const fix = fixFacingLayers(layers, [{ name: "P01_P01", z_top: 10 }], 12);
    expect(fix.added).toEqual(["P01_P01__FACING"]);
    const facing = (layers as { layer: string; est: Record<string, unknown> }[]).find(
      (l) => l.layer === "P01_P01__FACING",
    )!;
    expect(facing.est.facing_outlines_mm).toEqual(est.facing_outlines_mm);
    const fee = entryExit(facingEntry(12.7, facing.est))!;
    expect(fee.entry[0]).toBeCloseTo(6.35049, 3);
  });

  test("layout translation preserves 9 dp outline coords", () => {
    const est = facingEst(V.segs, V.pts);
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
    const dir = jobDirFromPath(mkdtempSync(join(tmpdir(), "facingcoord-")));
    const out = layout({ config, dir, kernel: null } as never, job, {});
    const placed = (out.layers[0]!.est as Record<string, unknown>)
      .facing_outlines_mm as number[][][];
    // Placement is (+15, +15); coords keep their 9 dp values.
    expect(placed[0]![0]).toEqual([0, 15.00049, 86.99951, 15.00049, 23.00098]);
    expect(placed[0]![1]).toEqual([1, 23.00098, 23.00098, 8.00049, 3.141592654, 4.71238898, 1]);
    const ee = entryExit(facingEntry(12.7, out.layers[0]!.est as Record<string, unknown>))!;
    expect(ee.entry[0]).toBeCloseTo(21.35049, 3);
    expect(ee.entry[1]).toBeCloseTo(86.99951, 3);
  });
});
