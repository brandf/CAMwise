// Witness boundary-candidate dist degradation
// (witnesstalledge 2cc8e8ce §4.2, v426witnessdisttree):
// islandReachWitnessMm calls distToClassSegs full
// O(candidates x outerSegs) per boundary/grid candidate
// — dense comb teeth 100/250/500: cand 12754/13890/
// 15868 x outerSegs 404/1004/2004 = qxe 5.15M/13.9M/
// 31.8M, replicated dist scan dominates witness total
// (grid scan 109/196/212 ms). An AABB tree over flattened
// outer items (poly chain subsegments, tight arc bbox)
// with verbatim leaf dist and margin pruning preserves
// every candidate distance exactly. Pins below are exact
// on base 5327669e; RED is the source pin. Re-pinned at
// drain stack (Dec 19, 2026): wallgapcompanions exact
// emission (b822481a) superseded the 3dp witness record;
// values measured identical on base and stacked tree.
//
// Run: bun test lib/pipeline/witness_dist_tree.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { islandReachWitnessMm } from "./classify.ts";
import type { ClassSeg } from "../geometry/index.ts";

type Pt = { x: number; y: number };
const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg =>
  ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } }) as ClassSeg;
function comb(teeth: number, W = 60, base = 10, top = 40, ox = 0, oy = 0): Pt[] {
  const pts: Pt[] = [{ x: ox, y: oy }, { x: ox + W, y: oy }, { x: ox + W, y: oy + base }];
  const tw = W / teeth;
  for (let t = teeth - 1; t >= 0; t--) {
    const x1 = t * tw + tw * 0.75, x0 = t * tw + tw * 0.25;
    pts.push({ x: ox + x1, y: oy + base }, { x: ox + x1, y: oy + top },
      { x: ox + x0, y: oy + top }, { x: ox + x0, y: oy + base });
  }
  pts.push({ x: ox, y: oy + base });
  return pts;
}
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
const islRect = [
  line(0, 0, 60, 0), line(60, 0, 60, 40),
  line(60, 40, 0, 40), line(0, 40, 0, 0),
];
const rectPoly = [{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 40 }, { x: 0, y: 40 }];
const gonOuter = () => segs(gon(500, 80, 50, 50));
const gonIsl = () => segs(gon(500, 40, 50, 50));
const gonPoly = () => gon(500, 40, 50, 50);
const GON_PIN: [number, number, number, number, number, number] =
  [49.583333333333364, 49.583333333333364, -6.922854176742838,
   -6.21199758390793, -6.211997583907944, -6.922854176742817];

describe("witness candidate dist tree", () => {
  test("dense comb / gon pins exact", () => {
    expect(islandReachWitnessMm(
      segs(comb(100, 120, 20, 80, -30, -20)), segs(comb(100)), comb(100)))
      .toEqual([0, 10, 0.3000000000000007, 60, 0.3000000000000007, 0]);
    expect(islandReachWitnessMm(gonOuter(), gonIsl(), gonPoly()))
      .toEqual(GON_PIN);
  });

  test("dense poly / arc outer pins exact (no line face)", () => {
    expect(islandReachWitnessMm(
      [{ kind: "poly", pts: gon(1000, 80, 50, 50) } as ClassSeg],
      islRect, rectPoly)).toBeNull();
    const arcs = Array.from({ length: 360 }, (_, i) =>
      ({ kind: "arc", c: { x: 50, y: 50 }, r: 80, a0: i, a1: i + 1 }) as ClassSeg);
    expect(islandReachWitnessMm(arcs, islRect, rectPoly)).toBeNull();
    expect(islandReachWitnessMm(
      [{ kind: "circle", c: { x: 50, y: 50 }, r: 80 } as ClassSeg],
      islRect, rectPoly)).toBeNull();
  });

  test("hostile outer pins exact", () => {
    expect(islandReachWitnessMm(
      [...gonOuter(), line(NaN, 0, 1, 1)], gonIsl(), gonPoly())).toBeNull();
    expect(islandReachWitnessMm(
      [...gonOuter(), line(Infinity, 0, 1, 1)], gonIsl(), gonPoly())).toBeNull();
  });

  test("hostile huge / dup / empty-poly outer pins exact", () => {
    expect(islandReachWitnessMm(
      [...gonOuter(), line(1e8, 0, 1e8 + 1, 1)], gonIsl(), gonPoly()))
      .toEqual(GON_PIN);
    const dense = gonOuter();
    expect(islandReachWitnessMm([...dense, ...dense], gonIsl(), gonPoly()))
      .toEqual(GON_PIN);
    expect(islandReachWitnessMm(
      [{ kind: "poly", pts: [] } as ClassSeg,
       { kind: "poly", pts: [{ x: 1, y: 1 }] } as ClassSeg,
       ...gonOuter()], gonIsl(), gonPoly())).toEqual(GON_PIN);
    expect(islandReachWitnessMm([line(0, 0, 100, 0)], islRect, rectPoly))
      .toEqual([60, 40, 0, 0, 100, 0]);
    expect(islandReachWitnessMm([line(0, 0, 100, 0)],
      [line(0, 0, 60, 0), line(60, 0, 60, 0.005),
       line(60, 0.005, 0, 0.005), line(0, 0.005, 0, 0)],
      [{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 0.005 }, { x: 0, y: 0.005 }]))
      .toBeNull();
  });

  test("cross-shift pins exact, input unmutated", () => {
    expect(islandReachWitnessMm(
      segs(comb(100, 120, 20, 80, -30, -20)).reverse(),
      segs(comb(100)), comb(100))).toEqual([0, 10, 0.3000000000000007, 60, 0.3000000000000007, 0]);
    const tr = (p: Pt) => ({ x: p.x + 1e6, y: p.y + 1e6 });
    const poly = gonPoly().map(tr);
    const before = JSON.stringify(poly);
    expect(islandReachWitnessMm(
      segs(gon(500, 80, 50, 50).map(tr)),
      segs(gon(500, 40, 50, 50).map(tr)), poly))
      .toEqual([1000049.5833333351, 1000049.5833333351, 999993.0771458233,
        999993.7880024161, 999993.7880024161, 999993.0771458233]);
    expect(JSON.stringify(poly)).toBe(before);
    expect(islandReachWitnessMm(gonOuter(), gonIsl(), gonPoly()))
      .toEqual(islandReachWitnessMm(gonOuter(), gonIsl(), gonPoly()));
  });

  test("source pin: candidate loop uses dist tree", () => {
    const src = readFileSync(new URL("./classify.ts", import.meta.url), "utf8");
    expect(src.includes("witnessDistTree")).toBe(true);
    expect(src.split("witnessDistTree(outerSegs, candidates.length)").length - 1)
      .toBe(1);
  });
});
