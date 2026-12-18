// V4.26 facingpolyoutline (facingarcstart residual 2 /
// facingisland residual 2): freeform (poly) facing outlines.
// A spline/ellipse profile edge discretises to a ClassSeg
// "poly" chain (classify.ts edgeSegments, 25 pts); the DXF
// carries it as an LWPOLYLINE and the generator flies it as
// chord line segs (dxf_read.ts appendLwplSegs -> buildFacing
// offsetLoop round join + facingRaster). But
// facingOutlinesMm returned null for any poly-bearing wire,
// so the est carried no facing_outlines_mm and entryExit
// priced the chord fallback: entry start - toolR*v (v from
// the first NON-poly seg's start — loopStartMm skips poly,
// so a poly-first wire prices a seam mid-outline) and the
// bbox chord/parity exit.
//
// Census Dec 10, 2026 (base e7d6384; battery log §0): the
// five bench jobs' facings all carry outlines (no poly
// profile), and no stored corpus DXF bears an LWPOLYLINE on
// a FACING layer (docs-v4 190 DXFs / 35 facing layers, test
// 68 / 4 — 0 poly). The producer is nevertheless real:
// SlingShot (test/external/SlingShot.step, corpus-b19/b20)
// has a spline profile whose FACING outline is 8 poly
// chains joining end-to-end; any spline/ellipse-profile
// part with stock thicker than the part reaches the
// estimator outline-less with a flown contour+raster.
// Measured on SlingShot with 25 mm stock (Plan A EM12.70,
// contour offset vanishes at the tip): entry err 129.594
// (model chord seam (44.113,27.688) vs flown first raster
// run (-0.632,-93.936)), exit err 81.112 (chord
// (46.101,27.610) vs flown last run end (-24.311,-12.656)).
// At suggested stock its facing is a zero-depth phantom
// priced at the same chord points.
// Synthetic misprice, measured from the generator's own
// primitives (offsetLoop + facingRaster, buildFacing
// traversal; EM6.35 unless noted), never arithmetic:
// - poly-first bulge-top wire: exit err 32.508 (chord
//   (56.825,41.825) vs flown last run end (24.339,40.640));
//   entry ~exact (the generator seam is the first line seg
//   — DXF reader appends LWPOLYLINE chords after LINE/ARC
//   segs — and the anchor v captures its miter).
// - arc+poly wire: exit err 46.199; ellipse all-poly
//   EM12.7: exit err 24.259 (entry ~exact — v's poly chords
//   capture a smooth seam; the exit chord does not).
// - contour-vanished dumbbell poly (neck 4): entry err
//   55.320 (model contour seam vs flown first raster run).
// Fix (M2): facingOutlinesMm expands poly chains to their
// chord line tuples — the exact segs the generator flies —
// rotated to the generator's seam (first line/arc seg, or
// first chord when all-poly), mixed with line/arc tuples
// as before; arc angles 9 dp on poly-bearing wires (6 dp
// can vanish the replicated contour, measured 15.524).
// No new est field: classifier/layout/merge/fix-up already
// thread facing_outlines_mm all-or-nothing; old estimates
// without outlines keep the chord price byte-identical.
//
// Run: bun test lib/pipeline/facing_poly_outline.test.ts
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
const polySeg = (pts: XY[]): ClassSeg => ({
  kind: "poly",
  pts: pts.map(([x, y]) => ({ x, y })),
});
const lineSeg = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
  kind: "line",
  p1: { x: x1, y: y1 },
  p2: { x: x2, y: y2 },
});
const ptsOf = (pts: XY[]): Pt[] => pts.map(([x, y]) => ({ x, y }));

/** buildFacing's first/last flown XY from its primitives:
 * contours per outer (offsetLoop round), then raster per
 * outer, serpentine direction reset per outer. The loop is
 * the chord-line loop the generator assembles from the DXF. */
function flown(outlinesPts: XY[][], diaMm: number): { first: XY; last: XY } {
  return flownSegs(
    outlinesPts.map((pts) =>
      pts.map((p, i): Seg => {
        const q = pts[(i + 1) % pts.length]!;
        return { kind: "line", p1: { x: p[0], y: p[1] }, p2: { x: q[0], y: q[1] } };
      }),
    ),
    diaMm,
  );
}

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

/** The facing est the classifier emits for a profile wire:
 * anchor from loopStartOutwardMm/loopOffsetDirMm, outlines
 * from facingOutlinesMm (absent when it returns null). */
function facingEst(segs: ClassSeg[], outlinePts: XY[]): Record<string, unknown> {
  const poly = ptsOf(outlinePts);
  const [start, outward] = loopStartOutwardMm(segs, poly);
  const v = loopOffsetDirMm(segs, poly);
  const xs = outlinePts.map((p) => p[0]);
  const ys = outlinePts.map((p) => p[1]);
  let perim = 0;
  outlinePts.forEach((p, i) => {
    const q = outlinePts[(i + 1) % outlinePts.length]!;
    perim += Math.hypot(q[0] - p[0], q[1] - p[1]);
  });
  const outlines = facingOutlinesMm(segs, poly);
  return {
    bbox_mm: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
    perimeter_mm: perim,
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

// Poly-first bulge-top wire (synth G): spline top edge first,
// then lines. loopStartMm skips the poly, so the anchor seam
// sits at (60,30) while the flown contour starts at (0,30)'s
// offset.
const G_PTS: XY[] = [[0, 30], [15, 42], [30, 45], [45, 42], [60, 30], [60, 0], [0, 0]];
const G_SEGS: ClassSeg[] = [
  polySeg([[0, 30], [15, 42], [30, 45], [45, 42], [60, 30]]),
  lineSeg(60, 30, 60, 0),
  lineSeg(60, 0, 0, 0),
  lineSeg(0, 0, 0, 30),
];
// Arc+poly wire (synth F).
// CCW wire (the classifier's outer-wire order): poly bulge
// along the bottom first, then line/arc/line/arc/line.
const F_PTS: XY[] = [
  [0, 10], [15, 0], [30, -2], [45, 0], [60, 10], [60, 30], [57, 37],
  [50, 40], [10, 40], [3, 37], [0, 30],
];
const F_SEGS: ClassSeg[] = [
  polySeg([[0, 10], [15, 0], [30, -2], [45, 0], [60, 10]]),
  lineSeg(60, 10, 60, 30),
  { kind: "arc", c: { x: 50, y: 30 }, r: 10, a0: 0, a1: 90 },
  lineSeg(50, 40, 10, 40),
  { kind: "arc", c: { x: 10, y: 30 }, r: 10, a0: 90, a1: 180 },
  lineSeg(0, 30, 0, 10),
];
// Contour-vanished dumbbell, all-poly, seam at the top lobe
// (synth H): offsetLoop splits on the 4 mm neck.
const H_PTS: XY[] = [
  [50, 30], [80, 30], [80, 0], [50, 0], [50, 13], [30, 13], [30, 0], [0, 0],
  [0, 30], [30, 30], [30, 17], [50, 17],
];
const H_SEGS: ClassSeg[] = [polySeg([...H_PTS, H_PTS[0]!])];

describe("facingOutlinesMm: poly chains expand to chord line tuples", () => {
  test("mixed line/poly/arc wire: wire order, rounded, arc tuple unchanged", () => {
    const outlines = facingOutlinesMm(F_SEGS, ptsOf(F_PTS));
    expect(outlines).not.toBeNull();
    const o = outlines![0]!;
    // Rotated to the generator seam (first line seg):
    // line + arc + line + arc + line + 4 poly chords.
    expect(o.length).toBe(9);
    expect(o[0]).toEqual([0, 60, 10, 60, 30]);
    expect(o[1]).toEqual([1, 50, 30, 10, 0, 1.570796327, 1]);
    expect(o.slice(5)).toEqual([
      [0, 0, 10, 15, 0],
      [0, 15, 0, 30, -2],
      [0, 30, -2, 45, 0],
      [0, 45, 0, 60, 10],
    ]);
  });

  test("all-poly wire, two chains joining end-to-end (SlingShot form)", () => {
    const segs = [
      polySeg([[25, 40], [12.12345, 41], [0, 40], [0, 20], [0, 0]]),
      polySeg([[0, 0], [25, -1], [50, 0], [50, 20], [25, 20], [25, 40]]),
    ];
    const outlines = facingOutlinesMm(segs, ptsOf([[25, 40], [0, 40], [0, 0], [50, 0], [50, 20], [25, 20]]));
    expect(outlines).not.toBeNull();
    expect(outlines![0]!.length).toBe(9);
    expect(outlines![0]![0]).toEqual([0, 25, 40, 12.12345, 41]);
    expect(outlines![0]![8]).toEqual([0, 25, 20, 25, 40]);
  });

  test("degenerate poly chains contribute no chords; empty/circle-in-multi stay null", () => {
    // A one-point poly (degenerate edge) adds no chord; the
    // rest of the wire still outlines.
    const outlines = facingOutlinesMm(
      [polySeg([[5, 5]]), lineSeg(0, 0, 40, 0), lineSeg(40, 0, 40, 30), lineSeg(40, 30, 0, 30), lineSeg(0, 30, 0, 0)],
      ptsOf([[0, 0], [40, 0], [40, 30], [0, 30]]),
    );
    expect(outlines![0]!.length).toBe(4);
    expect(facingOutlinesMm([], [])).toBeNull();
    // A full circle inside a multi-seg wire is degenerate —
    // no tuple form; the chord fallback stands (unchanged).
    expect(
      facingOutlinesMm(
        [{ kind: "circle", c: { x: 50, y: 50 }, r: 50 }, polySeg([[0, 0], [10, 0]])],
        ptsOf([[0, 0], [100, 0], [100, 100], [0, 100]]),
      ),
    ).toBeNull();
    // Lone circle unchanged.
    expect(facingOutlinesMm([{ kind: "circle", c: { x: 50, y: 50 }, r: 50 }], [{ x: 100, y: 50 }])).toEqual([
      [[1, 50, 50, 50, 0, 6.283185307, 1]],
    ]);
  });
});

describe("poly facing entry/exit = flown contour/raster (V4.26 facingpolyoutline)", () => {
  test("poly-first wire: entry is the flown contour start, exit the last run end", () => {
    const ee = entryExit(facingEntry(6.35, facingEst(G_SEGS, G_PTS)))!;
    // Generator seam: first line seg (60,30), chords appended.
    const fl = flown([[[60, 30], [60, 0], [0, 0], [0, 30], [15, 42], [30, 45], [45, 42]]], 6.35);
    expect(err(ee.entry, fl.first)).toBeLessThan(0.01);
    expect(err(ee.exit, fl.last)).toBeLessThan(0.01);
    expect(ee.entry[0]).toBeCloseTo(56.825, 3);
    expect(ee.exit[0]).toBeCloseTo(24.339, 2);
    expect(ee.exit[1]).toBeCloseTo(40.64, 3);
  });

  test("arc+poly wire: exit flown (chord was 46.199 off)", () => {
    const ee = entryExit(facingEntry(6.35, facingEst(F_SEGS, F_PTS)))!;
    // Flown loop: true arcs + poly chords (the DXF form).
    const fl = flownSegs(
      [
        [
          { kind: "line", p1: { x: 60, y: 10 }, p2: { x: 60, y: 30 } },
          { kind: "arc", c: { x: 50, y: 30 }, r: 10, a0: 0, a1: Math.PI / 2, ccw: true },
          { kind: "line", p1: { x: 50, y: 40 }, p2: { x: 10, y: 40 } },
          { kind: "arc", c: { x: 10, y: 30 }, r: 10, a0: Math.PI / 2, a1: Math.PI, ccw: true },
          { kind: "line", p1: { x: 0, y: 30 }, p2: { x: 0, y: 10 } },
          { kind: "line", p1: { x: 0, y: 10 }, p2: { x: 15, y: 0 } },
          { kind: "line", p1: { x: 15, y: 0 }, p2: { x: 30, y: -2 } },
          { kind: "line", p1: { x: 30, y: -2 }, p2: { x: 45, y: 0 } },
          { kind: "line", p1: { x: 45, y: 0 }, p2: { x: 60, y: 10 } },
        ],
      ],
      6.35,
    );
    expect(err(ee.entry, fl.first)).toBeLessThan(0.01);
    expect(err(ee.exit, fl.last)).toBeLessThan(0.01);
    expect(ee.exit[1]).toBeCloseTo(36.825, 3);
  });

  test("contour-vanished dumbbell poly: entry is the first raster run start", () => {
    const ee = entryExit(facingEntry(6.35, facingEst(H_SEGS, H_PTS)))!;
    const fl = flown([H_PTS], 6.35);
    expect(err(ee.entry, fl.first)).toBeLessThan(0.01);
    expect(err(ee.exit, fl.last)).toBeLessThan(0.01);
    expect(ee.entry[0]).toBeCloseTo(3.165, 2);
    expect(ee.entry[1]).toBeCloseTo(3.175, 3);
  });

  test("all-poly ellipse EM12.7: exit flown (chord was 24.259 off)", () => {
    const ell: XY[] = [];
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * 2 * Math.PI;
      ell.push([50 + 50 * Math.cos(a), 30 + 30 * Math.sin(a)]);
    }
    const ee = entryExit(facingEntry(12.7, facingEst([polySeg([...ell, ell[0]!])], ell)))!;
    const fl = flown([ell], 12.7);
    expect(err(ee.entry, fl.first)).toBeLessThan(0.01);
    expect(err(ee.exit, fl.last)).toBeLessThan(0.01);
  });

  test("old estimate without outlines: chord price byte-identical (pin)", () => {
    const est = facingEst(G_SEGS, G_PTS);
    delete est.facing_outlines_mm;
    const ee = entryExit(facingEntry(6.35, est))!;
    // The chord price on this wire (no outlines record).
    // Entry y re-measured exact-anchor
    // (profilepocketislandanchor3dp: helper defaults
    // exact, as production facing emission always did;
    // the 28.472825 pin was the helper's old 3 dp form).
    expect(ee.entry[0]).toBeCloseTo(56.825, 3);
    expect(ee.entry[1]).toBeCloseTo(28.474016109230142, 9);
    expect(ee.exit).toEqual([56.825, 41.825]);
  });

  test("phantom poly facing (nothing flies): anchor point, as before", () => {
    const tiny: XY[] = [[0, 0], [5, 0], [5, 5], [0, 5]];
    const ee = entryExit(facingEntry(12.7, facingEst([polySeg([...tiny, tiny[0]!])], tiny)))!;
    expect(ee.entry).toEqual(ee.exit);
  });

  test("merged poly outlines concatenate; merge with outline-less drops (all-or-nothing)", () => {
    const e0 = facingEst(G_SEGS, G_PTS);
    const shifted: XY[] = G_PTS.map(([x, y]) => [x + 100, y]);
    const shiftedSegs: ClassSeg[] = [
      polySeg([[100, 30], [115, 42], [130, 45], [145, 42], [160, 30]]),
      lineSeg(160, 30, 160, 0),
      lineSeg(160, 0, 100, 0),
      lineSeg(100, 0, 100, 30),
    ];
    mergeLayerEstimate(e0 as never, facingEst(shiftedSegs, shifted) as never);
    expect((e0.facing_outlines_mm as unknown[]).length).toBe(2);
    const ee = entryExit(facingEntry(6.35, e0))!;
    const fl = flown([[[60, 30], [60, 0], [0, 0], [0, 30], [15, 42], [30, 45], [45, 42]], [[160, 30], [160, 0], [100, 0], [100, 30], [115, 42], [130, 45], [145, 42]] as XY[]], 6.35);
    expect(err(ee.entry, fl.first)).toBeLessThan(0.01);
    expect(err(ee.exit, fl.last)).toBeLessThan(0.01);
    // A side without outlines: merged set unknown, key drops.
    const e1 = facingEst(G_SEGS, G_PTS);
    mergeLayerEstimate(e1 as never, { area_mm2: 5 } as never);
    expect(e1.facing_outlines_mm).toBeUndefined();
  });

  test("fix-up facing inherits poly outlines from the profile est", () => {
    const est = facingEst(G_SEGS, G_PTS);
    const layers = [
      {
        layer: "P01_P01__PROFILE_THRU",
        part: "P01_P01",
        operation: "profile",
        start_depth: 0,
        cut_depth: 10,
        segment_count: 4,
        est: {
          area_mm2: 2000,
          min_width_mm: 30,
          perimeter_mm: est.perimeter_mm,
          bbox_mm: est.bbox_mm,
          contour_sharp: 0,
          facing_start_mm: est.start_mm,
          facing_offset_mm: est.offset_mm,
          facing_outward_mm: est.outward_mm,
          ...(est.facing_outlines_mm !== undefined
            ? { facing_outlines_mm: est.facing_outlines_mm }
            : {}),
        },
      },
    ] as never[];
    const fix = fixFacingLayers(layers, [{ name: "P01_P01", z_top: 10 }], 12);
    expect(fix.added).toEqual(["P01_P01__FACING"]);
    const facing = (layers as { layer: string; est: Record<string, unknown> }[]).find(
      (l) => l.layer === "P01_P01__FACING",
    )!;
    expect(facing.est.facing_outlines_mm).toEqual(est.facing_outlines_mm);
    const ee = entryExit(facingEntry(6.35, facing.est))!;
    const fl = flown([[[60, 30], [60, 0], [0, 0], [0, 30], [15, 42], [30, 45], [45, 42]]], 6.35);
    expect(err(ee.entry, fl.first)).toBeLessThan(0.01);
    expect(err(ee.exit, fl.last)).toBeLessThan(0.01);
  });
});
