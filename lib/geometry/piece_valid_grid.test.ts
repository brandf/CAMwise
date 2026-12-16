// v426piecevalidgrid M1: census + RED — pieceIsValid runs
// distToLoop + pointInLoop full scans O(origPts) per sample
// (samples at <=0.25mm + midpoints + interior vertices),
// per split piece in offsetLoopSplit: checks x origPts
// quadratic (midvalidpointgrid e4110a8a §4 other sites;
// guard grids incident/distloop/joinpts/pointinloop/
// witness/midpointsdist/midpointspoint+midvalid keep-one/
// selfintersects/rawprobefloor are disjoint sites).
// Gon half-arc piece vs orig: n=200/400/800 checks
// <=1385/1591/1994, product 277k/636k/1.60M. Chambers
// split: checks*orig 41k..3.09M for 4..32 chambers.
// Fix form: shared lazy queries (midpointDistTree +
// pointInLoopIndexed texts verbatim, keep ONE helper each
// at stack), verbatim fallback small/non-finite/
// degenerate/few-check/tall forms — identical verdict.
// RED = source pin; verdict pins exact on base.
// Hostile cap note: an Inf-endpoint piece hangs on base
// (steps=Inf sample loop, pre-existing) — excluded here,
// behaviour unchanged by M2.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { offsetLoopAll, pieceIsValid } from "./offset.ts";
import { areaOf, loopPoints, type Loop, type Pt, type Seg } from "./loops.ts";

const loop = (pts: Pt[]): Loop => ({
  layer: "",
  closed: true,
  segs: pts.map((p, i) => ({ kind: "line" as const, p1: p, p2: pts[(i + 1) % pts.length]! })),
});
const gon = (n: number, r: number, cx = 0, cy = 0): Pt[] =>
  Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * i) / n;
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
  });
const chambers = (n: number): Pt[] => {
  const pts: Pt[] = [{ x: 0, y: 0 }];
  for (let i = 0; i < n; i++) {
    const x = i * 24;
    pts.push({ x: x + 20, y: 0 });
    if (i < n - 1) pts.push({ x: x + 20, y: 9 }, { x: x + 24, y: 9 });
  }
  pts.push({ x: (n - 1) * 24 + 20, y: 20 });
  for (let i = n - 1; i >= 0; i--) {
    const x = i * 24;
    pts.push({ x, y: 20 });
    if (i > 0) pts.push({ x, y: 11 }, { x: x - 4, y: 11 });
  }
  return pts;
};
const summ = (lobes: Seg[][]): [number, number][] =>
  lobes.map((s) => [loopPoints({ segs: s }).length, +Math.abs(areaOf(loopPoints({ segs: s }))).toFixed(6)]);
const CH4: [number, number][] = [[5, 128.943436], [6, 61.886872], [6, 61.886872], [5, 128.943436]];
const sq: Pt[] = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];

describe("pieceIsValid sample grid (v426piecevalidgrid)", () => {
  test("dense gon piece verdicts: valid / dist-fail / side-fail / outward", () => {
    expect(pieceIsValid(gon(400, 97).slice(0, 200), gon(400, 100), -3)).toBe(true);
    expect(pieceIsValid(gon(400, 99).slice(0, 200), gon(400, 100), -3)).toBe(false);
    expect(pieceIsValid(gon(400, 103).slice(0, 200), gon(400, 100), -3)).toBe(false);
    expect(pieceIsValid(gon(400, 103).slice(0, 200), gon(400, 100), 3)).toBe(true);
    expect(pieceIsValid([{ x: -90, y: 0 }, { x: 90, y: 0 }], gon(800, 100), -3)).toBe(true);
    expect(pieceIsValid([{ x: -90, y: 0 }, { x: 90, y: 0 }], gon(800, 100), 3)).toBe(false);
  }, 30000);

  test("split path lobes exact: chambers 4 and 8", () => {
    expect(summ(offsetLoopAll(loop(chambers(4)), -3))).toEqual(CH4);
    expect(summ(offsetLoopAll(loop(chambers(8)), -3))).toEqual([
      [5, 128.943436], [6, 61.886872], [6, 61.886872], [6, 61.886872],
      [6, 61.886872], [6, 61.886872], [6, 61.886872], [5, 128.943436],
    ]);
  }, 30000);

  test("hostile: NaN/dup/flat/tiny/huge/dNaN/dInf/d0/on-edge", () => {
    expect(pieceIsValid([{ x: NaN, y: 5 }, { x: 5, y: 5 }], sq, -1)).toBe(true);
    expect(pieceIsValid([{ x: 2, y: 5 }, { x: 8, y: 5 }],
      [{ x: 0, y: 0 }, { x: NaN, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }], -1)).toBe(true);
    expect(pieceIsValid([{ x: 5, y: 5 }, { x: 5, y: 5 }, { x: 5, y: 5 }], sq, -1)).toBe(true);
    expect(pieceIsValid([], sq, -1)).toBe(true);
    expect(pieceIsValid([{ x: 5, y: 5 }], sq, -1)).toBe(true);
    expect(pieceIsValid([{ x: 2, y: 0 }, { x: 8, y: 0 }],
      [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 0 }], -1)).toBe(false);
    expect(pieceIsValid([{ x: 0.001, y: 0.001 }, { x: 0.002, y: 0.001 }],
      [{ x: 0, y: 0 }, { x: 0.01, y: 0 }, { x: 0.01, y: 0.01 }, { x: 0, y: 0.01 }], -0.001)).toBe(true);
    expect(pieceIsValid([{ x: 1e8 + 5, y: 1e8 + 5 }, { x: 1e8 + 6, y: 1e8 + 5 }],
      sq.map((p) => ({ x: p.x + 1e8, y: p.y + 1e8 })), -1)).toBe(true);
    expect(pieceIsValid([{ x: 2, y: 5 }, { x: 8, y: 5 }], sq, NaN)).toBe(false);
    expect(pieceIsValid([{ x: 2, y: 5 }, { x: 8, y: 5 }], sq, Infinity)).toBe(false);
    expect(pieceIsValid([{ x: 2, y: 5 }, { x: 8, y: 5 }], sq, 0)).toBe(false);
    expect(pieceIsValid([{ x: 20, y: 5 }, { x: 30, y: 5 }], sq, -1)).toBe(false);
    expect(pieceIsValid([{ x: 0, y: 2 }, { x: 0, y: 8 }], sq, -0.01)).toBe(true);
  }, 30000);

  test("cross-shift: reversed/translated/rot90/scaled/repeat/unmutated", () => {
    const base = chambers(4);
    const snap = JSON.stringify(base);
    expect(summ(offsetLoopAll(loop([...base].reverse()), -3))).toEqual(CH4);
    expect(summ(offsetLoopAll(loop(base.map((p) => ({ x: p.x + 1000, y: p.y - 500 }))), -3))).toEqual(CH4);
    expect(summ(offsetLoopAll(loop(base.map((p) => ({ x: -p.y, y: p.x }))), -3))).toEqual(CH4);
    expect(summ(offsetLoopAll(loop(base.map((p) => ({ x: p.x * 2, y: p.y * 2 }))), -6))).toEqual([
      [5, 515.773743], [6, 247.547486], [6, 247.547486], [5, 515.773743],
    ]);
    expect(summ(offsetLoopAll(loop(chambers(4)), -3))).toEqual(CH4);
    expect(JSON.stringify(base)).toBe(snap);
    expect(pieceIsValid(gon(400, 97, 1000, -500).slice(0, 200), gon(400, 100, 1000, -500), -3)).toBe(true);
    expect(pieceIsValid(
      gon(400, 97).slice(0, 200).map((p) => ({ x: -p.y, y: p.x })),
      gon(400, 100).map((p) => ({ x: -p.y, y: p.x })), -3)).toBe(true);
    expect(pieceIsValid(gon(400, 194).slice(0, 200), gon(400, 200), -6)).toBe(true);
    const piece = gon(400, 97).slice(0, 200), orig = gon(400, 100);
    const ps = JSON.stringify(piece), os = JSON.stringify(orig);
    expect(pieceIsValid(piece, orig, -3)).toBe(pieceIsValid(piece, orig, -3));
    expect(JSON.stringify(piece)).toBe(ps);
    expect(JSON.stringify(orig)).toBe(os);
  }, 30000);

  test("source pin: indexed shared queries at pieceIsValid site", () => {
    const src = readFileSync(new URL("./offset.ts", import.meta.url), "utf8");
    expect(src).toContain("function pointInLoopIndexed");
    expect(src).toContain("function midpointDistTree");
    const body = src.slice(src.indexOf("function pieceIsValid"), src.indexOf("function extractFaces"));
    expect(body).toContain("pieceValidQueries");
    expect(body).not.toContain("distToLoop(p, origPts)");
    expect(body).not.toContain("pointInLoop(p, origPts)");
    const split = src.slice(src.indexOf("function offsetLoopSplit"), src.indexOf("function segsCross"));
    expect(split).toContain("pieceValidQueries");
  });
});
