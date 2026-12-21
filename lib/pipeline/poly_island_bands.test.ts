// v426polyislandbands (pinchbandrecord §4.2): poly (spline)
// island contour collapse bands unemitted — islandContourMaxMm
// chord path returns the bisection first-null max only, and
// form bands above it are invisible to the estimator, which
// skips (prices nothing for) a contour the generator flies
// when the plan offset lands in a band.
//
// Census (scratch v426polyislandbands census2/3/5, base
// 5f4baaf; offsetLoop on the flown chord loop, fine scan
// step 0.01 to bracket top max(bw,bh)+0.1):
//   - Densified spline notch/dent/scallop/ellipse forms are
//     monotone above the max: uMixed U notch4/8/20 at
//     production 25-pt densification, vPoly V n>=9, dent
//     n32, scallop/ellipse — no bands, no standard offset
//     {0.25..12.7}+0.5 allowance forms above the max
//     (93-shape standard-offset census, sole hit below).
//     Finer chords collapse the max itself toward 0
//     (uAll step0.3 n1068: max 0.275) — densification
//     breaks the offsetter's joins, it does not band.
//   - Coarse-chord poly bands wide: vPoly 30x30 w2dep15
//     n3 max 1.400, bands [1.40,1.50]+[1.53,1.54] — the
//     standard offset 1.5 (EM2.0+0.5 / EM3.0 finish)
//     forms above the max; vPoly 40x30 w14dep24 n3 max
//     15.018, 109 fine bands to 20.998, widest 0.16.
//   - Production-plausible mixed form bands too: line
//     V-notch + 25-pt spline edge elsewhere (edgeSegments
//     emits exactly 25 pts per spline edge) — 40x30
//     w14dep24 bow0.5 spline bottom: max 15.018, 18
//     bands at 0.05 resolution to 20.968; 30x30 w2dep15
//     straight spline bottom: max 1.400, band to 1.50.
//     Clustered-param spline V (25 pts, p3/p0.34) and
//     scaled 300mm 25-pt V: monotone, max collapses.
// So the poly chord path needs the same band record the
// arc/line path gets from v426pinchbandrecord
// (contour_bands_mm, loopFormBandsMm — same field/function
// names so the stack stitch is one mechanism): classifier
// emits forming intervals above the first proven null on
// the chord loop, estimator charges inside a band, bands
// never create a skip. Monotone poly islands emit nothing
// (records byte-identical); absent/hostile bands price as
// today (stored records).
//
// Run: bun test lib/pipeline/poly_island_bands.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFinish,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { islandContourFields, islandContourMaxMm } from "./classify.ts";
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
const st = toolplanSettings(CFG);
st._part_z_top = {};

// Rect W x H, line V notch w/dep in top, bottom edge a 25-pt
// spline (bow = sagitta; 0 = straight spline edge).
function vLineSplineBottom(W: number, H: number, w: number, dep: number, bow: number) {
  const x0 = W / 2 - w / 2, x1 = W / 2 + w / 2;
  const pp: Pt[] = [];
  for (let i = 0; i <= 24; i++) {
    const t = i / 24;
    pp.push({ x: W * t, y: -bow * Math.sin(Math.PI * t) });
  }
  const segs: ClassSeg[] = [
    { kind: "poly", pts: pp },
    { kind: "line", p1: { x: W, y: 0 }, p2: { x: W, y: H } },
    { kind: "line", p1: { x: W, y: H }, p2: { x: x1, y: H } },
    { kind: "line", p1: { x: x1, y: H }, p2: { x: W / 2, y: H - dep } },
    { kind: "line", p1: { x: W / 2, y: H - dep }, p2: { x: x0, y: H } },
    { kind: "line", p1: { x: x0, y: H }, p2: { x: 0, y: H } },
    { kind: "line", p1: { x: 0, y: H }, p2: { x: 0, y: 0 } },
  ];
  const poly: Pt[] = [
    ...pp, { x: W, y: H }, { x: x1, y: H },
    { x: W / 2, y: H - dep }, { x: x0, y: H }, { x: 0, y: H },
  ];
  return { segs, poly };
}

// Mixed U 60x60 notch w, notch walls+floor one 25-pt poly seg.
function uMixed(w: number) {
  const x0 = 30 - w / 2, x1 = 30 + w / 2;
  const path: [number, number][] = [[x1, 60], [x1, 20], [x0, 20], [x0, 60]];
  const lens = [40, w, 40];
  const tot = 80 + w;
  const pp: Pt[] = [];
  for (let i = 0; i <= 24; i++) {
    let s = (tot * i) / 24;
    let j = 0;
    while (j < 2 && s > lens[j]!) { s -= lens[j]!; j++; }
    const a = path[j]!, b = path[j + 1]!;
    pp.push({ x: a[0] + ((b[0] - a[0]) * s) / lens[j]!, y: a[1] + ((b[1] - a[1]) * s) / lens[j]! });
  }
  const segs: ClassSeg[] = [
    { kind: "line", p1: { x: 0, y: 0 }, p2: { x: 60, y: 0 } },
    { kind: "line", p1: { x: 60, y: 0 }, p2: { x: 60, y: 60 } },
    { kind: "line", p1: { x: 60, y: 60 }, p2: { x: x1, y: 60 } },
    { kind: "poly", pts: pp },
    { kind: "line", p1: { x: x0, y: 60 }, p2: { x: 0, y: 60 } },
    { kind: "line", p1: { x: 0, y: 60 }, p2: { x: 0, y: 0 } },
  ];
  const poly: Pt[] = [
    { x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 60 }, { x: x1, y: 60 },
    ...pp.slice(1), { x: 0, y: 60 },
  ];
  return { segs, poly };
}

type Fields = ReturnType<typeof islandContourFields> & {
  contour_bands_mm?: [number, number][];
};

describe("poly island contour bands: emission", () => {
  // Composed with suite-debt chunk11 single-form contour
  // max: the generator island contour is a single
  // offsetLoop, so max is its finite vanish bound, not
  // the lobe-recovery 9999 (w2 1.542, w14 21.001 named
  // exact in chunk11; U notch8 3.509). No bands emit on
  // these forms — band charging pins below use stored
  // records.
  test("premise composed: w2 straight-spline-bottom max 1.542 single-form", () => {
    const s = vLineSplineBottom(30, 30, 2, 15, 0);
    expect(islandContourMaxMm(s.segs, s.poly)).toBe(1.542);
  });
  test("w2 composed: max 1.542, no bands", () => {
    const s = vLineSplineBottom(30, 30, 2, 15, 0);
    const f = islandContourFields(s.segs, s.poly) as Fields;
    expect(f.contour_max_mm).toBe(1.542);
    expect(f.contour_bands_mm).toBeUndefined();
  }, 60000);
  test("w14 bow0.5 composed: max 21.001, no bands", () => {
    const s = vLineSplineBottom(40, 30, 14, 24, 0.5);
    const f = islandContourFields(s.segs, s.poly) as Fields;
    expect(f.contour_max_mm).toBe(21.001);
    expect(f.contour_bands_mm).toBeUndefined();
  }, 60000);
  test("control: monotone production poly (U notch8 25-pt) emits no bands", () => {
    const s = uMixed(8);
    const f = islandContourFields(s.segs, s.poly) as Fields;
    expect(f.contour_max_mm).toBe(3.509); // single-form vanish bound
    expect(f.contour_bands_mm).toBeUndefined();
  }, 60000);
  test("control: convex spline blob 9999 emits no bands", () => {
    const pts: Pt[] = [];
    for (let i = 0; i < 48; i++) {
      const a = (i / 48) * 2 * Math.PI;
      pts.push({ x: 30 + 20 * Math.cos(a), y: 30 + 12 * Math.sin(a) });
    }
    const f = islandContourFields(
      [{ kind: "poly", pts: [...pts, pts[0]!] }], pts,
    ) as Fields;
    expect(f.contour_max_mm).toBe(9999);
    expect(f.contour_bands_mm).toBeUndefined();
  }, 60000);
  test("hostile: degenerate poly 9999, no bands, no crash", () => {
    const f = islandContourFields(
      [{ kind: "poly", pts: [{ x: 0, y: 0 }, { x: NaN, y: 0 }, { x: 0, y: 10 }, { x: 0, y: 0 }] }],
      [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }],
    ) as Fields;
    expect(f.contour_max_mm).toBe(9999);
    expect(f.contour_bands_mm).toBeUndefined();
  });
});

// --- estimator consumer: charge inside a band ---

function island(perim: number, extra: Record<string, unknown> = {}) {
  return {
    perim_mm: perim,
    bbox_mm: [40, 40, 60, 60] as [number, number, number, number],
    start_mm: [60, 50] as [number, number],
    outward_mm: [1, 0] as [number, number],
    ...extra,
  };
}
function pocket(est: PlanInputLayer["est"]): PlanInputLayer {
  return { layer: "POCKET_D8.00", operation: "pocket", part: "P01", start_depth: 0, cut_depth: 8, est };
}
const CIRCLE = { perimeter_mm: 188.496, depth_mm: 8, loop_count: 1 };
const tool3 = makeEndmill(3.0, st); // toolR 1.5, inside the w2 band

describe("estFinish: poly island band charges, absent/hostile bands price as today", () => {
  test("max 1.4 + band covering 1.5: contour priced (base: skipped, phantom-free but flown)", () => {
    const withBand = pocket({
      ...CIRCLE, island_count: 1,
      islands: [island(150, { contour_max_mm: 1.4, contour_bands_mm: [[1.399, 1.541]] })],
    });
    const without = pocket({ ...CIRCLE });
    expect(estFinish(withBand, tool3, st) - estFinish(without, tool3, st)).toBeGreaterThan(1);
  });
  test("max 1.4, no bands (stored record): still skipped, byte-identical", () => {
    const stored = pocket({
      ...CIRCLE, island_count: 1,
      islands: [island(150, { contour_max_mm: 1.4 })],
    });
    const without = pocket({ ...CIRCLE });
    expect(estFinish(stored, tool3, st) - estFinish(without, tool3, st)).toBeCloseTo(0, 6);
  });
  test("hostile bands never resurrect: NaN/inverted/huge/non-array ignored", () => {
    const without = pocket({ ...CIRCLE });
    for (const bands of [
      [[NaN, 2]], [[2, 1]], [[-1, 2]], [[1, 10000]], [[1, Infinity]],
      "x", [1.5], [[1.4]], null, 42,
    ]) {
      const l = pocket({
        ...CIRCLE, island_count: 1,
        islands: [island(150, { contour_max_mm: 1.4, contour_bands_mm: bands })],
      });
      expect(estFinish(l, tool3, st) - estFinish(without, tool3, st)).toBeCloseTo(0, 6);
    }
  });
  test("cross-shift: band record JSON round-trip prices identically", () => {
    const rec = island(150, { contour_max_mm: 1.4, contour_bands_mm: [[1.399, 1.541]] });
    const fresh = pocket({ ...CIRCLE, island_count: 1, islands: [rec] });
    const carried = pocket({
      ...CIRCLE, island_count: 1,
      islands: [JSON.parse(JSON.stringify(rec))],
    });
    expect(estFinish(carried, tool3, st)).toBe(estFinish(fresh, tool3, st));
    expect(estFinish(fresh, tool3, st)).toBeGreaterThan(estFinish(pocket({ ...CIRCLE }), tool3, st));
  });
  test("band below plan offset does not charge past it (no skip created, none removed)", () => {
    const tool635 = makeEndmill(6.35, st); // toolR 3.175, past band hi
    const l = pocket({
      ...CIRCLE, island_count: 1,
      islands: [island(150, { contour_max_mm: 1.4, contour_bands_mm: [[1.399, 1.541]] })],
    });
    const without = pocket({ ...CIRCLE });
    expect(estFinish(l, tool635, st) - estFinish(without, tool635, st)).toBeCloseTo(0, 6);
  });
});
