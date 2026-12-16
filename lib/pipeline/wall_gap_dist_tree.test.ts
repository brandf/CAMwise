// Island wall-gap dist degradation (witnessdisttree
// 894b8a15 other distToClassSegs site, v426wallgapdisttree):
// islandWallGapMm samples both boundaries and calls
// distToClassSegs full O(samples x items) in each direction
// — census on base 5327669e (min-of-3, load ~5-21): gon500
// gap5 samp 1000x1000 qxe 1.0M 699 ms, gon1000 qxe 4.0M
// 1723 ms, poly2000 qxe 8.0M 1663 ms, arc720 qxe 2.07M
// 3096 ms, interleaved combline500 gap2 qxe 16.0M 4120 ms;
// one-sided dense (gon2000 vs rect, qxe 32k) 1.7 ms and
// touching dense (gap 0 early exit) ~0 ms, so the index
// needs a per-direction threshold + lazy build past the
// first verbatim queries. An AABB tree over flattened items
// (poly chain subsegments, tight arc bbox), pruning only
// past the running best (cap) by a rounding margin with
// verbatim leaf dist, preserves the sampled gap exactly:
// a query that cannot beat the cap returns the cap, and
// Math.min(cap, cap) is the cap. Pins below are exact on
// base 5327669e; RED is the source pin.
//
// Run: bun test lib/pipeline/wall_gap_dist_tree.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { islandWallGapMm } from "./classify.ts";
import type { ClassSeg } from "../geometry/index.ts";

type Pt = { x: number; y: number };
const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg =>
  ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } }) as ClassSeg;
function segs(poly: Pt[]): ClassSeg[] {
  return poly.map((p, i) => {
    const q = poly[(i + 1) % poly.length]!;
    return line(p.x, p.y, q.x, q.y);
  });
}
function gon(n: number, r = 50, cx = 50, cy = 50): Pt[] {
  return Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * i) / n;
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
  });
}
function combLine(teeth: number, yBase: number, yTip: number, x0 = 0): ClassSeg[] {
  const pts: Pt[] = [];
  const tw = 120 / teeth;
  for (let t = 0; t < teeth; t++) {
    const xa = x0 + t * tw + tw * 0.25, xb = x0 + t * tw + tw * 0.75;
    pts.push({ x: xa, y: yBase }, { x: xa, y: yTip },
      { x: xb, y: yTip }, { x: xb, y: yBase });
  }
  const out: ClassSeg[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    out.push(line(pts[i]!.x, pts[i]!.y, pts[i + 1]!.x, pts[i + 1]!.y));
  }
  return out;
}
const arcs = (n: number, r: number): ClassSeg[] =>
  Array.from({ length: n }, (_, i) =>
    ({ kind: "arc", c: { x: 50, y: 50 }, r, a0: (i * 360) / n, a1: ((i + 1) * 360) / n }) as ClassSeg);
const GON200_GAP5 = 4.999383162408276;

describe("wall-gap dist tree", () => {
  test("dense gon / comb pins exact", () => {
    expect(islandWallGapMm(segs(gon(200, 80)), segs(gon(200, 75))))
      .toBe(GON200_GAP5);
    expect(islandWallGapMm(segs(gon(200, 80)), segs(gon(200, 40))))
      .toBe(39.9950652992664);
    expect(islandWallGapMm(combLine(100, 42, 12), combLine(100, 0, 10, 0.6)))
      .toBe(2);
  });

  test("dense poly / arc pins exact", () => {
    expect(islandWallGapMm(
      [{ kind: "poly", pts: gon(500, 80) } as ClassSeg],
      [{ kind: "poly", pts: gon(500, 75) } as ClassSeg]))
      .toBe(4.9999013042806615);
    expect(islandWallGapMm(arcs(180, 80), arcs(180, 75)))
      .toBe(4.999999999999986);
  });

  test("clean small / empty / touching pins exact", () => {
    expect(islandWallGapMm(
      segs([{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 60 }, { x: 0, y: 60 }]),
      segs([{ x: 20, y: 20 }, { x: 40, y: 20 }, { x: 40, y: 40 }, { x: 20, y: 40 }])))
      .toBe(20);
    expect(islandWallGapMm(
      [{ kind: "circle", c: { x: 50, y: 50 }, r: 80 } as ClassSeg],
      [{ kind: "circle", c: { x: 50, y: 50 }, r: 75 } as ClassSeg]))
      .toBe(4.999999999999986);
    expect(islandWallGapMm([], segs(gon(10, 10)))).toBe(Infinity);
    expect(islandWallGapMm(segs(gon(10, 10)), [])).toBe(Infinity);
    expect(islandWallGapMm(segs(gon(200, 80)), segs(gon(200, 80)))).toBe(0);
  });

  test("hostile dense pins exact", () => {
    expect(Number.isNaN(islandWallGapMm(
      [...segs(gon(200, 80)), line(NaN, 0, 1, 1)], segs(gon(200, 75)))))
      .toBe(true);
    expect(Number.isNaN(islandWallGapMm(
      [...segs(gon(200, 80)), line(Infinity, 0, 1, 1)], segs(gon(200, 75)))))
      .toBe(true);
    expect(islandWallGapMm(
      [...segs(gon(200, 80)), line(1e8, 0, 1e8 + 1, 1)], segs(gon(200, 75))))
      .toBe(GON200_GAP5);
    const dense = segs(gon(200, 80));
    expect(islandWallGapMm([...dense, ...dense], segs(gon(200, 75))))
      .toBe(GON200_GAP5);
    expect(islandWallGapMm(
      [{ kind: "poly", pts: [] } as ClassSeg,
       { kind: "poly", pts: [{ x: 1, y: 1 }] } as ClassSeg,
       ...segs(gon(200, 80))],
      segs(gon(200, 75)))).toBe(GON200_GAP5);
    expect(islandWallGapMm(arcs(180, 80),
      [...arcs(180, 75),
       { kind: "arc", c: { x: 50, y: 50 }, r: -10, a0: 0, a1: 90 } as ClassSeg]))
      .toBe(4.999999999999986);
  });

  test("hostile order pins exact (zero vs NaN sample)", () => {
    const v = gon(200, 80)[0]!;
    expect(islandWallGapMm(segs(gon(200, 80)),
      [line(v.x, v.y, v.x + 1, v.y), line(NaN, 0, 1, 1),
       ...segs(gon(200, 75))])).toBe(0);
    expect(Number.isNaN(islandWallGapMm(segs(gon(200, 80)),
      [line(NaN, 0, 1, 1), line(v.x, v.y, v.x + 1, v.y),
       ...segs(gon(200, 75))]))).toBe(true);
  });

  test("cross-shift pins exact, input unmutated", () => {
    const tr = (p: Pt) => ({ x: p.x + 1e6, y: p.y + 1e6 });
    const outer = segs(gon(200, 80).map(tr));
    const isl = segs(gon(200, 75).map(tr));
    const before = JSON.stringify([outer, isl]);
    expect(islandWallGapMm(outer, isl)).toBe(4.999383162270056);
    expect(JSON.stringify([outer, isl])).toBe(before);
    expect(islandWallGapMm(
      segs(gon(200, 80)).reverse(), segs(gon(200, 75)).reverse()))
      .toBe(GON200_GAP5);
    const sc = (p: Pt) => ({ x: p.x * 2, y: p.y * 2 });
    expect(islandWallGapMm(segs(gon(200, 80).map(sc)), segs(gon(200, 75).map(sc))))
      .toBe(9.998766324816552);
    expect(islandWallGapMm(segs(gon(200, 80)), segs(gon(200, 75))))
      .toBe(islandWallGapMm(segs(gon(200, 80)), segs(gon(200, 75))));
  });

  test("source pin: both directions use wall-gap dist tree", () => {
    const src = readFileSync(new URL("./classify.ts", import.meta.url), "utf8");
    expect(src.includes("wallGapDistTree")).toBe(true);
    expect(src.split("wallGapDistTree(outerSegs, islandSamples.length)").length - 1)
      .toBe(1);
    expect(src.split("wallGapDistTree(islandSegs, outerSamples.length)").length - 1)
      .toBe(1);
  });
});
