// v426midvalidpointgrid M1: census + RED — offsetMidpointsValid
// (offsetLoopAll fast path) runs pointInLoop(mid, pts) per
// offset segment midpoint: O(off x pts) ray-cast scans
// (midpointsdisttree §4.1 residual; pointinloopgrid covers
// the offsetLoop side guard + midpointsOnOffsetBoundary,
// not this site — disjoint call site, standalone on base).
// Replicated scan (load-noisy): gon n=400/800/1600 midpoint
// queries x pts = 85/25/257 ms. The y-band index form
// (verbatim from pointinloopgrid, keep ONE helper at stack)
// returns the identical boolean: an edge toggles parity only
// when min(a.y,b.y) <= p.y < max(a.y,b.y), bandOf is
// monotone, candidates go through the verbatim predicate
// with endpoint order preserved. RED = source pin (no
// indexed point query inside offsetMidpointsValid on base);
// every verdict pin below is exact on base and must stay
// byte-identical after M2.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { offsetLoopAll } from "./offset.ts";
import { areaOf, loopPoints, type Loop, type Pt, type Seg } from "./loops.ts";

const loop = (pts: Pt[]): Loop => ({
  layer: "",
  closed: true,
  segs: pts.map((p, i) => ({ kind: "line" as const, p1: p, p2: pts[(i + 1) % pts.length]! })),
});
const summ = (segs: Seg[] | null): [number, number] | null =>
  segs === null ? null : [segs.length, +Math.abs(areaOf(loopPoints({ segs }))).toFixed(6)];
const summAll = (lobes: Seg[][]): [number, ([number, number] | null)[]] =>
  [lobes.length, lobes.map((s) => summ(s))];
const sqPts: Pt[] = [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }, { x: 0, y: 40 }];
const combPts = (teeth: number): Pt[] => {
  const pts: Pt[] = [{ x: 0, y: 0 }];
  for (let i = 0; i < teeth; i++) {
    const x = i * 10;
    pts.push({ x, y: 40 }, { x: x + 5, y: 40 }, { x: x + 5, y: 10 }, { x: x + 10, y: 10 });
  }
  pts.push({ x: teeth * 10, y: 0 });
  return pts;
};
const gearPts = (teeth: number, r1: number, r2: number): Pt[] =>
  Array.from({ length: teeth * 2 }, (_, i) => {
    const a = (Math.PI * i) / teeth, r = i % 2 ? r1 : r2;
    return { x: r * Math.cos(a), y: r * Math.sin(a) };
  });
const gonPts = (n: number, r: number): Pt[] =>
  Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * i) / n;
    return { x: r * Math.cos(a), y: r * Math.sin(a) };
  });

describe("offsetMidpointsValid point grid (v426midvalidpointgrid)", () => {
  test("clean controls: square/neck in+out, split verdict", () => {
    expect(summAll(offsetLoopAll(loop(sqPts), 3))).toEqual([1, [[8, 2108.238461]]]);
    expect(summAll(offsetLoopAll(loop(sqPts), -3))).toEqual([1, [[4, 1156]]]);
    // Pinched neck: midpoint-invalid single splits in two.
    const neck = loop([
      { x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 18 }, { x: 50, y: 18 },
      { x: 50, y: 0 }, { x: 80, y: 0 }, { x: 80, y: 40 }, { x: 50, y: 40 },
      { x: 50, y: 22 }, { x: 30, y: 22 }, { x: 30, y: 40 }, { x: 0, y: 40 },
    ]);
    expect(summAll(offsetLoopAll(neck, -3)))
      .toEqual([2, [[47, 816.961653], [47, 816.961653]]]);
  }, 60000);

  test("dense forms: gon/comb/gear (indexed pts x off)", () => {
    expect(summAll(offsetLoopAll(loop(gonPts(200, 100)), -3)))
      .toEqual([1, [[200, 29554.15766]]]);
    expect(summAll(offsetLoopAll(loop(gonPts(200, 100)), 3)))
      .toEqual([1, [[200, 33323.913815]]]);
    expect(summAll(offsetLoopAll(loop(gonPts(400, 100)), -3)))
      .toEqual([1, [[400, 29557.973326]]]);
    expect(summAll(offsetLoopAll(loop(combPts(20)), 2)))
      .toEqual([1, [[125, 8218.91709]]]);
    expect(summAll(offsetLoopAll(loop(combPts(20)), -2)))
      .toEqual([1, [[82, 1776]]]);
    expect(summAll(offsetLoopAll(loop(gearPts(50, 80, 100)), -3)))
      .toEqual([1, [[100, 19270.529991]]]);
  }, 60000);

  test("hostile: NaN/Inf d+pts, duplicate, huge, flat, tiny", () => {
    expect(offsetLoopAll(loop(gonPts(50, 100)), NaN)).toEqual([]);
    expect(offsetLoopAll(loop(gonPts(50, 100)), Infinity)).toEqual([]);
    // Non-finite coords refuse uniform (chunk17 offsetLoop;
    // hang adjudication: the split path never returned on an
    // Infinity vertex, >300 s) — no invented lobe. Base
    // priced a 4-seg ring here; that pin is superseded.
    const nanPts = sqPts.map((p) => ({ ...p }));
    nanPts[1] = { x: NaN, y: 0 };
    expect(offsetLoopAll(loop(nanPts), 3)).toEqual([]);
    const infPts = sqPts.map((p) => ({ ...p }));
    infPts[1] = { x: Infinity, y: 0 };
    expect(offsetLoopAll(loop(infPts), -3)).toEqual([]);
    const dup = loop([{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }, { x: 0, y: 40 }]);
    expect(summAll(offsetLoopAll(dup, 3))).toEqual([1, [[7, 2110.178845]]]);
    expect(summAll(offsetLoopAll(dup, -3))).toEqual([1, [[4, 1156]]]);
    // Dense duplicate vertex: zero-length edge in the index.
    const g = gonPts(100, 100);
    expect(summAll(offsetLoopAll(loop([...g.slice(0, 51), ...g.slice(50)]), -3)))
      .toEqual([1, [[100, 29538.897859]]]);
    // Huge-coordinate FP verdicts are base behaviour; the
    // index (and its verbatim fallback) must not move them.
    expect(summAll(offsetLoopAll(loop(sqPts.map((p) => ({ x: p.x + 1e9, y: p.y + 1e9 }))), 3)))
      .toEqual([1, [[8, 1280]]]);
    expect(offsetLoopAll(loop(sqPts.map((p) => ({ x: p.x + 1e12, y: p.y - 1e12 }))), -3))
      .toEqual([]);
    expect(summAll(offsetLoopAll(loop(gonPts(200, 100).map((p) => ({ x: p.x + 1e9, y: p.y + 1e9 }))), -3)))
      .toEqual([1, [[200, 30080]]]);
    // Flat (zero y extent) and tiny dense forms.
    expect(summAll(offsetLoopAll(loop([{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 80, y: 0 }]), 3)))
      .toEqual([0, []]);
    expect(summAll(offsetLoopAll(loop([{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 80, y: 0 }]), -3)))
      .toEqual([0, []]);
    expect(summAll(offsetLoopAll(loop(gonPts(100, 1e-6)), 3)))
      .toEqual([1, [[200, 28.269702]]]);
    expect(summAll(offsetLoopAll(loop(gonPts(100, 1e-6)), -3))).toEqual([0, []]);
  }, 60000);

  test("cross-shift: translated/reversed/rotated/scaled, unmutated", () => {
    const want: [number, ([number, number] | null)[]] = [1, [[200, 29554.15766]]];
    const pts = gonPts(200, 100);
    const snapshot = JSON.stringify(pts);
    expect(summAll(offsetLoopAll(loop(pts.map((p) => ({ x: p.x + 1234.5, y: p.y - 987.25 }))), -3)))
      .toEqual(want);
    expect(summAll(offsetLoopAll(loop([...pts].reverse()), -3))).toEqual(want);
    expect(summAll(offsetLoopAll(loop([...pts.slice(37), ...pts.slice(0, 37)]), -3)))
      .toEqual(want);
    expect(summAll(offsetLoopAll(loop(combPts(10)), 2)))
      .toEqual([1, [[65, 4136.164955]]]);
    expect(summAll(offsetLoopAll(loop(combPts(10).map((p) => ({ x: p.x * 2, y: p.y * 2 }))), 4)))
      .toEqual([1, [[65, 16544.65982]]]);
    // Repeat call stable + input unmutated.
    expect(summAll(offsetLoopAll(loop(pts), -3))).toEqual(want);
    expect(JSON.stringify(pts)).toBe(snapshot);
  }, 60000);

  test("source pin: offsetMidpointsValid point query is indexed", () => {
    const src = readFileSync(new URL("./offset.ts", import.meta.url), "utf8");
    const start = src.indexOf("function offsetMidpointsValid");
    const body = src.slice(start, src.indexOf("\n}\n", start));
    expect(body).toContain("pointInLoopIndexed");
  });
});
