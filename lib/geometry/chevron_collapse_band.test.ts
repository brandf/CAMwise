// Chevron-class collapse band (v426chevroncollapseband —
// acutemiterloop §4.2 residual).
//
// A concave-notch (chevron/dart) loop's single miter offset is
// the intersection of offset half-planes: at the notch the true
// erosion boundary arcs around the notch vertex at radius d,
// so the miter polygon collapses to a point BEFORE the true
// erosion (the trimming offsetter's lobe) vanishes. Measured
// first-hand on base ce75833 (rotated start, tip first — the
// acute-start form is acutemiterloop's line, READY not in this
// tree; genringstopspike's lobe march is likewise READY):
//   chevron [[40,20],[0,40],[10,20],[0,0]]: single collapse
//     8.957, single null at d=9 (min-dist guard, miter vertex
//     8.777 from the boundary — it would gouge), trimming lobe
//     area 0.387 at d=9, lobe vanishes ~9.257, inradius 9.271
//     (centre (19.271,20): dist to notch vertex == dist to
//     wing edge). pocketRings on this base flies 0 rings at
//     wall 9; the lobe march (genringstopspike) flies it.
//   Family: S (half scale) 4.485 -> inradius 4.635; L (double)
//     17.901 -> 18.541; notch-20 5.487 -> 6.180; dart3
//     9.696 -> 9.758. Extension 0.05-0.68, ext/collapse <= 0.124.
//   Controls (lobe vanishes at/below single collapse, no band):
//     rhombus rotated 9.512 (inradius 9.487), rect 20.026,
//     kite 13.715, tri 4.882, sq6 3.026, L-shape 10.026.
//   Acute-start / pinch forms are NOT this band: chevron acute
//     collapse 1.001 with single area ~421 just below it (the
//     miter polygon has not collapsed to a point) — extension
//     there would charge rings this base's generator does not
//     fly; acutemiterloop/genringstopspike own those forms.
// loopCollapseMm must report the band bound (inradius, the
// lobe-vanish upper bound) so the estimator's skip test
// (collapse_mm > genWallOff) charges the lobe ring the
// generator flies in the stacked tree; outside the band the
// value is byte-identical to the single-offset bisection.
//
// Run: bun test lib/geometry/chevron_collapse_band.test.ts
import { describe, expect, test } from "bun:test";
import { loopCollapseMm, offsetLoop, offsetLoopAll } from "./offset.ts";
import { areaOf, loopPoints, type Loop, type Pt } from "./loops.ts";

function polyLoop(pts: [number, number][]): Loop {
  const pp: Pt[] = pts.map(([x, y]) => ({ x, y }));
  return {
    layer: "",
    closed: true,
    segs: pp.map((p, i) => ({ kind: "line" as const, p1: p, p2: pp[(i + 1) % pp.length]! })),
  };
}
const ceil3 = (v: number) => Math.ceil(v * 1000) / 1000;
const collapse = (pts: [number, number][]) => {
  const loop = polyLoop(pts);
  return loopCollapseMm(loop, loopPoints(loop));
};

const CHEV: [number, number][] = [[40, 20], [0, 40], [10, 20], [0, 0]];

describe("chevron collapse band", () => {
  test("premise: single null in band, trimming lobe exists", () => {
    const loop = polyLoop(CHEV);
    expect(offsetLoop(loop, -8.9)).not.toBeNull();
    expect(offsetLoop(loop, -9)).toBeNull();
    const lobes = offsetLoopAll(loop, -9);
    expect(lobes.length).toBe(1);
    expect(Math.abs(areaOf(loopPoints({ segs: lobes[0]! })))).toBeCloseTo(0.387, 2);
    expect(offsetLoopAll(loop, -9.5).length).toBe(0);
  });

  test("collapse reports the band bound, not the single bound", () => {
    // Inradius 9.2705 -> ceil3 9.271 (base: 8.957).
    expect(ceil3(collapse(CHEV))).toBe(9.271);
    expect(ceil3(collapse([[20, 10], [0, 20], [5, 10], [0, 0]]))).toBe(4.636);
    expect(ceil3(collapse([[80, 40], [0, 80], [20, 40], [0, 0]]))).toBe(18.542);
    expect(ceil3(collapse([[40, 20], [0, 40], [20, 20], [0, 0]]))).toBe(6.181);
    expect(ceil3(collapse([[30, 25], [0, 50], [5, 25], [0, 0]]))).toBe(9.758);
  });

  test("controls outside the band are byte-identical", () => {
    expect(ceil3(collapse([[0, 10], [-30, 0], [0, -10], [30, 0]]))).toBe(9.512); // rhombus
    expect(ceil3(collapse([[0, 0], [60, 0], [60, 40], [0, 40]]))).toBe(20.026); // rect
    expect(ceil3(collapse([[30, 0], [0, 20], [-10, 0], [0, -20]]))).toBe(13.715); // kite
    expect(ceil3(collapse([[30, 10], [0, 0], [60, 0]]))).toBe(4.882); // tri
    expect(ceil3(collapse([[0, 0], [6, 0], [6, 6], [0, 6]]))).toBe(3.026); // sq6
    expect(ceil3(collapse([[0, 0], [60, 0], [60, 20], [20, 20], [20, 40], [0, 40]]))).toBe(10.026); // L
  });

  test("arc loop unmoved (closing-gap cap territory untouched)", () => {
    const segs = [0, 1, 2, 3].map((i) => ({
      kind: "arc" as const, c: { x: 0, y: 0 }, r: 20,
      a0: (i * Math.PI) / 2, a1: ((i + 1) * Math.PI) / 2, ccw: true,
    }));
    const pts = [{ x: 20, y: 0 }, { x: 0, y: 20 }, { x: -20, y: 0 }, { x: 0, y: -20 }];
    expect(ceil3(loopCollapseMm({ layer: "", closed: true, segs }, pts))).toBe(20.0);
  });

  test("acute-start forms composed (acutemiterloop + band)", () => {
    // Cohort F stack re-pin (§5 stack-order flag): with
    // acutemiterloop in tree the acute-start single bound
    // reads 8.957 (not 1.001) and the band extension then
    // gives the inradius 9.271, all rotations; the other
    // acute forms compose likewise (measured on stack).
    expect(ceil3(collapse([[0, 0], [40, 20], [0, 40], [10, 20]]))).toBe(9.271);
    expect(ceil3(collapse([[30, 0], [0, 10], [-30, 0], [0, -10]]))).toBe(9.512);
    expect(ceil3(collapse([[50, 15], [0, 30], [15, 15], [0, 0]]))).toBe(7.813);
  });

  test("hostile inputs invent no bound; cross-shift deterministic", () => {
    expect(Number.isNaN(collapse([[0, 0], [NaN, 0], [10, 10]]))).toBe(true);
    expect(collapse([[0, 0], [Infinity, 0], [10, 10]])).toBe(Infinity);
    // Same loop measured twice (fresh objects, as across runs)
    // gives the identical bound — no state carried.
    expect(collapse(CHEV)).toBe(collapse(CHEV));
  });
});
