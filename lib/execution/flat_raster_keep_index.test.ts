// v426flatrasterkeepindex (flatstatskeepindex §4.2
// residual): vcarveFlatRaster keep() — the flown sibling
// of the indexed estimator mirror — pays pointInLoop
// O(pts) + distToLoopExact O(segs) per grid sample
// (5313 keeps at 80x80/step2.54, 25921 at step0.5,
// qxe millions on dense outlines, base census). Index
// both halves at this one site: AABB threshold tree for
// the dist boolean, y-bucket for inside; verbatim leaf /
// fallback, gate estKeeps>=64 and items>64 per half.
// flatstatskeepindex (estimator mirror), facinggridindex
// (facingRaster keep), supplementkeepindex,
// offsetconnectindex disjoint sites, untouched.
//
// Pins exact on base dab3910a. RED = source pin (no
// helpers yet); value pins pass on base and must stay
// byte-identical after M2.
// Run: bun test lib/execution/flat_raster_keep_index.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { vcarveFlatRaster } from "./toolpaths.ts";
import type { Loop, Seg } from "../geometry/index.ts";

const gon = (n: number, cx = 40, cy = 40, rx = 40, ry = 40, ph = 0): Loop => ({
  layer: "V", closed: true,
  segs: Array.from({ length: n }, (_, i): Seg => {
    const a = ph + (i / n) * 2 * Math.PI, b = ph + ((i + 1) / n) * 2 * Math.PI;
    return { kind: "line", p1: { x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) }, p2: { x: cx + rx * Math.cos(b), y: cy + ry * Math.sin(b) } };
  }),
});
const rect = (x0 = 0, y0 = 0, x1 = 80, y1 = 80): Loop => ({
  layer: "V", closed: true,
  segs: [[[x0, y0], [x1, y0]], [[x1, y0], [x1, y1]], [[x1, y1], [x0, y1]], [[x0, y1], [x0, y0]]]
    .map(([a, b]): Seg => ({ kind: "line", p1: { x: a![0]!, y: a![1]! }, p2: { x: b![0]!, y: b![1]! } })),
});
const comb = (t: number): Loop => {
  const pts: [number, number][] = [[0, 0], [80, 0], [80, 40]];
  for (let i = 0; i < t; i++) { const x = 80 - (i + 0.5) * (80 / t); pts.push([x + 1, 40], [x + 1, 10], [x - 1, 10], [x - 1, 40]); }
  pts.push([0, 40]);
  return { layer: "V", closed: true, segs: pts.map((p, i): Seg => { const q = pts[(i + 1) % pts.length]!; return { kind: "line", p1: { x: p[0], y: p[1] }, p2: { x: q[0], y: q[1] } }; }) };
};
const arcs = (n: number, r = 40): Loop => ({
  layer: "V", closed: true,
  segs: Array.from({ length: n }, (_, i): Seg => ({ kind: "arc", c: { x: 40, y: 40 }, r, a0: (i / n) * 2 * Math.PI, a1: ((i + 1) / n) * 2 * Math.PI, ccw: true })),
});
const summ = (loop: Loop, inset = 6.35, step = 2.54) => {
  const lines = vcarveFlatRaster(loop, inset, step);
  return {
    lines: lines.length,
    runs: lines.reduce((s, l) => s + l.runs.length, 0),
    len: +lines.reduce((s, l) => s + l.runs.reduce((a, r) => a + (r[1] - r[0]), 0), 0).toFixed(9),
    first: lines[0] ?? null,
    last: lines.at(-1) ?? null,
  };
};

describe("flat raster keep index: dense pins (exact on base)", () => {
  test("dense gon/arc/comb", () => {
    expect(summ(gon(200))).toEqual({ lines: 28, runs: 28, len: 1399.541015625, first: { y: 6.35, runs: [[39.41357421875, 40.58642578125]] }, last: { y: 73.65, runs: [[39.41357421875, 40.58642578125]] } });
    expect(summ(gon(500)).len).toBe(1400.638671875);
    expect(summ(gon(65))).toMatchObject({ lines: 26, len: 1395.11328125 });
    expect(summ(arcs(180))).toMatchObject({ lines: 28, len: 1399.099609375 });
    expect(summ(comb(25), 3.175)).toMatchObject({ lines: 3, len: 221.009765625 });
  });
  test("dense step forms", () => {
    expect(summ(gon(200), 6.35, 0.5)).toMatchObject({ lines: 137, len: 7121.8515625 });
    expect(summ(gon(65), 6.35, 0.001)).toMatchObject({ lines: 1683, len: 88832.736816406 });
  });
  test("clean small/rect/empty (few/small verbatim)", () => {
    expect(summ(rect())).toMatchObject({ lines: 28, len: 1884.94140625 });
    expect(summ(gon(8))).toMatchObject({ lines: 26, len: 1223.272460938 });
    expect(summ(arcs(1)).len).toBe(1399.099609375);
    expect(summ(gon(500, 7, 7, 7, 7), 1)).toMatchObject({ lines: 7, len: 46.80859375 });
    expect(summ({ layer: "V", closed: true, segs: [] }).lines).toBe(0);
  });
  test("hostile NaN/huge/neg-r/tiny-inset/bad-step verbatim", () => {
    const nanGon = gon(200);
    (nanGon.segs[3] as { p1: { x: number; y: number } }).p1 = { x: NaN, y: 0 };
    expect(summ(nanGon).lines).toBe(0);
    expect(summ(gon(200, 20000040, 20000040))).toMatchObject({ lines: 28, len: 1399.541015625 });
    expect(summ(arcs(180, -40))).toMatchObject({ lines: 28, len: 1401.668945313 });
    expect(summ(gon(200), 0.005)).toMatchObject({ lines: 33, len: 1975.794921875 });
    expect(summ(gon(200), NaN)).toMatchObject({ lines: 31, len: 1974.5234375 });
    expect(summ(gon(200), -1)).toMatchObject({ lines: 31, len: 1974.5234375 });
    expect(summ(gon(200), 6.35, 0).lines).toBe(0);
    expect(summ(gon(200), 6.35, NaN).lines).toBe(0);
    expect(summ(gon(200), 6.35, Infinity).lines).toBe(0);
  });
  test("cross-shift translated/reversed/scaled/repeat/unmutated", () => {
    expect(summ(gon(200, 100040, 100040))).toMatchObject({ lines: 28, len: 1399.541015625 });
    const rev = gon(200);
    rev.segs.reverse();
    expect(summ(rev)).toMatchObject({ lines: 28, len: 1399.541015625 });
    expect(summ(gon(200, 80, 80, 80, 80), 12.7, 5.08)).toMatchObject({ lines: 28, len: 2795.8203125 });
    const g = gon(200);
    const before = JSON.stringify(g);
    expect(summ(g)).toEqual(summ(g));
    expect(JSON.stringify(g)).toBe(before);
  });
  test("source pin: keep index helpers wired at vcarveFlatRaster", () => {
    const src = readFileSync(join(import.meta.dir, "toolpaths.ts"), "utf8");
    expect(src).toContain("function flatRasterKeepDistIndex(");
    expect(src).toContain("function flatRasterKeepInsideIndex(");
    expect(src).toContain("flatRasterKeepDistIndex(loop, estKeeps, insetMm - 0.01)");
    expect(src).toContain("flatRasterKeepInsideIndex(pts, estKeeps)");
  });
});
