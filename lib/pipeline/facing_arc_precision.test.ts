// V4.26 facingarc9dp (facingpolyoutline residual): arc-angle
// precision on outlined-only (line/arc) facing wires.
// facingOutlinesMm emitted arc angles at 6 dp on outlined
// wires, 9 dp only on poly-bearing wires. At 6 dp the arc
// endpoint mismatch (~3e-6 mm at r=8) can vanish the
// replicated contour (facingContourStart's offsetLoop) on a
// wire whose generator contour flies, so entryExit prices
// the first raster run instead of the contour start.
//
// Census Dec 10, 2026 (base d566778; battery log §0): REAL
// production delta. Fresh home-config five-job plans, every
// facing layer x standard dias (12.7/9.525/6.35/4.7625/
// 3.175/1.5875), stored 6 dp outlines vs 9 dp vs flown DXF
// primitives (offsetLoop round + facingRaster): machined
// FACING contour vanishes at EM6.35/EM3.175 (entry priced
// first raster run, 68.973/70.672 mm from the flown contour
// start); kookabus P01/P02/P03 vanish at EM1.5875 (entry
// 4.359/4.359/0.253 off); container/real/eight circle
// facings delta 0.000 at every dia. Plan-chosen tools
// (EM12.70/EM9.53) are unaffected — totals stand — but
// candidate pricing at the smaller standard dias prices a
// phantom raster entry. Corpus: 249 DXFs, 39 facing layers,
// 29 arc-bearing (62 arc segs) x 6 dias = 174 checks; 6 dp
// vanishes 18 (machined/kookabus forms), 9 dp vanishes 0;
// raster ends/line count delta 0 everywhere (max raster
// delta 1.5e-12), contour delta 0 where both survive
// (max err vs flown 1.5e-5 at 6 dp, 2.8e-7 at 9 dp).
// Fix (M2): arc angles 9 dp on every wire (outlined, poly,
// lone circle 2pi); coords/radius stay 3 dp. Old estimates
// carrying 6 dp tuples price exactly as before (the tuples
// are the record; only new emission changes).
//
// Run: bun test lib/pipeline/facing_arc_precision.test.ts
import { describe, test, expect } from "bun:test";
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

// The machined FACING wire verbatim (rounded rect 120x80,
// r8 corners, seam (-60,32)): the production vanish case.
const M_SEGS: ClassSeg[] = [
  lineSeg(-60, 32, -60, -32),
  arcSeg(-52, -32, 8, 180, 270),
  lineSeg(-52, -40, 52, -40),
  arcSeg(52, -32, 8, -90, 0),
  lineSeg(60, -32, 60, 32),
  arcSeg(52, 32, 8, 0, 90),
  lineSeg(52, 40, -52, 40),
  arcSeg(-52, 32, 8, 90, 180),
];
const M_PTS: XY[] = [
  [-60, 32], [-60, -32], [-52, -40], [52, -40],
  [60, -32], [60, 32], [52, 40], [-52, 40],
];
// The same wire as the generator flies it (true angles).
const M_FLOWN: Seg[] = [
  { kind: "line", p1: { x: -60, y: 32 }, p2: { x: -60, y: -32 } },
  { kind: "arc", c: { x: -52, y: -32 }, r: 8, a0: Math.PI, a1: (3 * Math.PI) / 2, ccw: true },
  { kind: "line", p1: { x: -52, y: -40 }, p2: { x: 52, y: -40 } },
  { kind: "arc", c: { x: 52, y: -32 }, r: 8, a0: -Math.PI / 2, a1: 0, ccw: true },
  { kind: "line", p1: { x: 60, y: -32 }, p2: { x: 60, y: 32 } },
  { kind: "arc", c: { x: 52, y: 32 }, r: 8, a0: 0, a1: Math.PI / 2, ccw: true },
  { kind: "line", p1: { x: 52, y: 40 }, p2: { x: -52, y: 40 } },
  { kind: "arc", c: { x: -52, y: 32 }, r: 8, a0: Math.PI / 2, a1: Math.PI, ccw: true },
];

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

describe("facingOutlinesMm: arc angles 9 dp on outlined wires (V4.26 facingarc9dp)", () => {
  test("machined rounded-rect wire: tuples carry 9 dp angles, coords exact", () => {
    expect(facingOutlinesMm(M_SEGS, ptsOf(M_PTS))).toEqual([
      [
        [0, -60, 32, -60, -32],
        [1, -52, -32, 8, 3.141592654, 4.71238898, 1],
        [0, -52, -40, 52, -40],
        [1, 52, -32, 8, -1.570796327, 0, 1],
        [0, 60, -32, 60, 32],
        [1, 52, 32, 8, 0, 1.570796327, 1],
        [0, 52, 40, -52, 40],
        [1, -52, 32, 8, 1.570796327, 3.141592654, 1],
      ],
    ]);
  });

  test("lone circle: full-arc angle 9 dp", () => {
    expect(
      facingOutlinesMm([{ kind: "circle", c: { x: 50, y: 50 }, r: 50 }], [{ x: 100, y: 50 }]),
    ).toEqual([[[1, 50, 50, 50, 0, 6.283185307, 1]]]);
  });

  test("arc seam at angle wrap, tiny and huge radius: 9 dp emission", () => {
    // Arc crossing pi (90 -> 270 deg through 180).
    const wrap = facingOutlinesMm(
      [lineSeg(0, -20, 40, -20), lineSeg(40, -20, 40, 20), lineSeg(40, 20, 0, 20), arcSeg(0, 0, 20, 90, 270)],
      ptsOf([[0, -20], [40, -20], [40, 20], [0, 20], [-20, 0]]),
    );
    expect(wrap![0]![3]).toEqual([1, 0, 0, 20, 1.570796327, 4.71238898, 1]);
    const tiny = facingOutlinesMm(
      [lineSeg(0, 0, 40, 0), arcSeg(40, 0.5, 0.5, -90, 90), lineSeg(40, 1, 0, 1), lineSeg(0, 1, 0, 0)],
      ptsOf([[0, 0], [40, 0], [40.5, 0.5], [40, 1], [0, 1]]),
    );
    expect(tiny![0]![1]).toEqual([1, 40, 0.5, 0.5, -1.570796327, 1.570796327, 1]);
    const huge = facingOutlinesMm(
      [lineSeg(0, 0, 400, 0), arcSeg(400, 500, 500, -90, 0), lineSeg(900, 500, 900, 600), lineSeg(900, 600, 0, 600), lineSeg(0, 600, 0, 0)],
      ptsOf([[0, 0], [400, 0], [900, 500], [900, 600], [0, 600]]),
    );
    expect(huge![0]![1]).toEqual([1, 400, 500, 500, -1.570796327, 0, 1]);
  });
});

describe("outlined facing entry = flown contour start at every standard dia", () => {
  test("machined wire EM6.35/EM3.175: contour survives (6 dp vanished, entry 68.973/70.672 off)", () => {
    for (const dia of [6.35, 3.175]) {
      const ee = entryExit(facingEntry(dia, facingEst(M_SEGS, M_PTS)))!;
      const fl = flownSegs([M_FLOWN], dia);
      expect(err(ee.entry, fl.first)).toBeLessThan(0.01);
      expect(err(ee.exit, fl.last)).toBeLessThan(0.01);
    }
    const ee = entryExit(facingEntry(6.35, facingEst(M_SEGS, M_PTS)))!;
    expect(ee.entry[0]).toBeCloseTo(-56.825, 3);
    expect(ee.entry[1]).toBeCloseTo(32, 3);
  });

  test("machined wire all standard dias: entry/exit flown", () => {
    for (const dia of [12.7, 9.525, 6.35, 4.7625, 3.175, 1.5875]) {
      const ee = entryExit(facingEntry(dia, facingEst(M_SEGS, M_PTS)))!;
      const fl = flownSegs([M_FLOWN], dia);
      expect(err(ee.entry, fl.first)).toBeLessThan(0.01);
      expect(err(ee.exit, fl.last)).toBeLessThan(0.01);
    }
  });

  test("old estimate carrying 6 dp tuples: price byte-identical (pin)", () => {
    // The pre-fix emission, hand-carried: the tuples are the
    // record, so EM6.35 still prices the first raster run.
    const est = facingEst(M_SEGS, M_PTS);
    est.facing_outlines_mm = [
      [
        [0, -60, 32, -60, -32],
        [1, -52, -32, 8, 3.141593, 4.712389, 1],
        [0, -52, -40, 52, -40],
        [1, 52, -32, 8, -1.570796, 0, 1],
        [0, 60, -32, 60, 32],
        [1, 52, 32, 8, 0, 1.570796, 1],
        [0, 52, 40, -52, 40],
        [1, -52, 32, 8, 1.570796, 3.141593, 1],
      ],
    ];
    const ee = entryExit(facingEntry(6.35, est))!;
    expect(ee.entry[0]).toBeCloseTo(-52.311, 3);
    expect(ee.entry[1]).toBeCloseTo(-36.825, 3);
    expect(ee.exit[0]).toBeCloseTo(52.311, 3);
    expect(ee.exit[1]).toBeCloseTo(36.825, 3);
  });

  test("merged outlined wires concatenate; fix-up inherits 9 dp outlines", () => {
    const e0 = facingEst(M_SEGS, M_PTS);
    const shiftedSegs: ClassSeg[] = M_SEGS.map((s) =>
      s.kind === "line"
        ? lineSeg(s.p1.x + 200, s.p1.y, s.p2.x + 200, s.p2.y)
        : arcSeg((s as { c: Pt }).c.x + 200, (s as { c: Pt }).c.y, (s as { r: number }).r,
            (s as { a0: number }).a0, (s as { a1: number }).a1),
    );
    const shiftedPts: XY[] = M_PTS.map(([x, y]) => [x + 200, y]);
    mergeLayerEstimate(e0 as never, facingEst(shiftedSegs, shiftedPts) as never);
    expect((e0.facing_outlines_mm as unknown[]).length).toBe(2);
    const ee = entryExit(facingEntry(6.35, e0))!;
    expect(ee.entry[0]).toBeCloseTo(-56.825, 3);
    expect(ee.entry[1]).toBeCloseTo(32, 3);

    const est = facingEst(M_SEGS, M_PTS);
    const layers = [
      {
        layer: "P01_P01__PROFILE_THRU",
        part: "P01_P01",
        operation: "profile",
        start_depth: 0,
        cut_depth: 10,
        segment_count: 8,
        est: {
          area_mm2: 9000,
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
    const fee = entryExit(facingEntry(6.35, facing.est))!;
    expect(fee.entry[0]).toBeCloseTo(-56.825, 3);
  });
});
