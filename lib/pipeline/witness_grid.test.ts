// Witness interior-grid dense cost (distloopgrid §4.1,
// classifynewbboxspread §4.2, v426witnessgrid): the reach
// witness grids call pointInPolygon O(pts) per cell
// (~96x96 cells), so a dense island poly makes the grid
// O(cells x pts) — replicated grid gon n=20000 = 9216
// cells, 4129 ms on base 5327669e. A y-band edge index
// (edges bucketed by y-interval; only edges with
// (yi>py)!==(yj>py) can toggle parity) with the verbatim
// toggle expression gives the identical boolean.
// Pins below are exact on base; RED is the source pin.
// Re-pinned at drain stack (Dec 19, 2026): wallgapcompanions
// exact emission (b822481a) superseded the 3dp witness record;
// values measured identical on base b822481a and stacked tree.
//
// Run: bun test lib/pipeline/witness_grid.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { islandReachWitnessMm } from "./classify.ts";
import type { ClassSeg } from "../geometry/index.ts";

type Pt = { x: number; y: number };
const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg =>
  ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } }) as ClassSeg;
const outer = [line(0, 0, 100, 0)];
const islSegs = [
  line(0, 0, 60, 0), line(60, 0, 60, 40),
  line(60, 40, 0, 40), line(0, 40, 0, 0),
];
function gon(n: number, r = 50, cx = 50, cy = 50): Pt[] {
  return Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * i) / n;
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
  });
}
function denseRect(n: number, w = 60, h = 40): Pt[] {
  const per = 2 * (w + h);
  const pts: Pt[] = [];
  for (let i = 0; i < n; i++) {
    let s = (per * i) / n;
    if (s < w) pts.push({ x: s, y: 0 });
    else if ((s -= w) < h) pts.push({ x: w, y: s });
    else if ((s -= h) < w) pts.push({ x: w - s, y: h });
    else pts.push({ x: 0, y: h - (s - w) });
  }
  return pts;
}
function comb(teeth: number, sub: number): Pt[] {
  const pts: Pt[] = [{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 10 }];
  const tw = 60 / teeth;
  for (let t = teeth - 1; t >= 0; t--) {
    const x1 = t * tw + tw * 0.75, x0 = t * tw + tw * 0.25;
    pts.push({ x: x1, y: 10 }, { x: x1, y: 40 }, { x: x0, y: 40 }, { x: x0, y: 10 });
  }
  pts.push({ x: 0, y: 10 });
  const out: Pt[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!, b = pts[(i + 1) % pts.length]!;
    for (let k = 0; k < sub; k++) {
      out.push({ x: a.x + ((b.x - a.x) * k) / sub, y: a.y + ((b.y - a.y) * k) / sub });
    }
  }
  return out;
}

describe("witness grid y-band index", () => {
  test("dense gon/comb/rect witness pins exact", () => {
    expect(islandReachWitnessMm(outer, islSegs, gon(2000)))
      .toEqual([43.22916666666666, 99.47916666666677, 0, 0, 100, 0]);
    expect(islandReachWitnessMm(outer, islSegs, comb(10, 25)))
      .toEqual([60, 40, 0, 0, 100, 0]);
    expect(islandReachWitnessMm(outer, islSegs, denseRect(2000)))
      .toEqual([60, 40, 0, 0, 100, 0]);
    expect(islandReachWitnessMm(outer, islSegs,
      [{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 40 }, { x: 0, y: 40 }]))
      .toEqual([60, 40, 0, 0, 100, 0]);
  });

  test("hostile pins exact", () => {
    const nan = gon(2000); nan[500] = { x: NaN, y: NaN };
    expect(islandReachWitnessMm(outer, islSegs, nan))
      .toEqual([60, 40, 0, 0, 100, 0]);
    const inf = gon(2000); inf[500] = { x: Infinity, y: 50 };
    expect(islandReachWitnessMm(outer, islSegs, inf))
      .toEqual([60, 40, 0, 0, 100, 0]);
    expect(islandReachWitnessMm(outer, islSegs, gon(1000).flatMap((p) => [p, p])))
      .toEqual([43.22916666666666, 99.47916666666677, 0, 0, 100, 0]);
    expect(islandReachWitnessMm(outer, islSegs,
      Array.from({ length: 2000 }, (_, i) => ({ x: i / 10, y: 5 }))))
      .toEqual([60, 40, 0, 0, 100, 0]);
    expect(islandReachWitnessMm(outer, islSegs, gon(2000, 0.004, 30, 20)))
      .toEqual([60, 40, 0, 0, 100, 0]);
    expect(islandReachWitnessMm([], islSegs, denseRect(4))).toBeNull();
    expect(islandReachWitnessMm(outer,
      [line(0, 0, 60, 0), line(60, 0, 60, 0.005),
       line(60, 0.005, 0, 0.005), line(0, 0.005, 0, 0)],
      [{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 0.005 }, { x: 0, y: 0.005 }]))
      .toBeNull();
  });

  test("cross-shift pins exact, input unmutated", () => {
    expect(islandReachWitnessMm(outer, islSegs, gon(2000).reverse()))
      .toEqual([43.22916666666666, 99.47916666666677, 0, 0, 100, 0]);
    const tr = gon(2000).map((q) => ({ x: q.x + 1e6, y: q.y + 1e6 }));
    const before = JSON.stringify(tr);
    expect(islandReachWitnessMm(
      [line(1e6, 1e6, 1e6 + 100, 1e6)],
      [line(1e6, 1e6, 1e6 + 60, 1e6), line(1e6 + 60, 1e6, 1e6 + 60, 1e6 + 40),
       line(1e6 + 60, 1e6 + 40, 1e6, 1e6 + 40), line(1e6, 1e6 + 40, 1e6, 1e6)],
      tr)).toEqual([1000043.2291666651, 1000099.479166663, 1000000, 1000000, 1000100, 1000000]);
    expect(JSON.stringify(tr)).toBe(before);
    const g = gon(2000);
    expect(islandReachWitnessMm(outer, islSegs, g))
      .toEqual(islandReachWitnessMm(outer, islSegs, g));
  });

  test("source pin: both witness grids use the y-band index", () => {
    const src = readFileSync(new URL("./classify.ts", import.meta.url), "utf8");
    expect(src).toContain("witnessGridInside");
    expect(src.split("witnessGridInside(islandPoly)").length - 1).toBe(2);
  });
});
