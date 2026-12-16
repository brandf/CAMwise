// Pocket-inradius grid index (v426pocketinradiusgridindex,
// curvedwitnessdisttree 1f9c7880 §4.3): pocketInradius runs
// a 0.1 mm grid (caller bbox <= 200 mm^2, ~19.6k cells at
// 14x14) paying pointInPolygon O(poly) per cell plus
// distToClassSegs O(items) per interior cell — both halves
// quadratic. Census base 5bb10b1c (single rep, load ~15-19
// inflated, qxe exact): gon100 1426.5 ms, gon500 1896.4,
// gon2000 6611.4, poly500 1374.1; pipOnly gon500 862.6 vs
// dist+pip 2402.1 — indexing only dist leaves pip residual
// dominant, so both halves index at this one site.
// islandLineFaceDistances censused too: gap residual
// dominates 500x500 (813.3 vs gapOnly 800.2) and its
// samples loop is same-order quadratic — not this slice.
// Few/small dead: gon8 19.6 ms, rect1x1 0.5 ms — threshold
// cells >= 256 and items/poly > 64, verbatim fallback each
// half independently (few/small/non-finite/huge/neg-r).
// AABB dist tree prune only past best + rounding margin,
// verbatim leaf dist; y-bucket inside index, verbatim
// toggle expression, parity order-free: value identical.
// Guard grids keep-all, one AABB builder keep-one at stack
// (wallgap/witnessdist/tangentface/curvedwitness/this),
// pointInLoopIndexed keep-one disjoint. Dedupe twice, no
// pocketinradiusgridindex/inradiusdisttree branch;
// inradiusgridcap cap composes (step coarsening, index
// inside loop). Pins exact on base; RED is source pin.
//
// Run: bun test lib/pipeline/pocket_inradius_grid_index.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { pocketInradius } from "./classify.ts";
import type { ClassSeg } from "../geometry/index.ts";

type Pt = { x: number; y: number };
const gon = (n: number, r: number, cx = 7, cy = 7): Pt[] =>
  Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * i) / n;
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
  });
const lines = (pts: Pt[]): ClassSeg[] => pts.map((p, i) => {
  const q = pts[(i + 1) % pts.length]!;
  return { kind: "line", p1: p, p2: q } as ClassSeg;
});
const polySeg = (pts: Pt[]): ClassSeg[] =>
  [{ kind: "poly", pts: [...pts, pts[0]!] } as ClassSeg];
function comb(teeth: number): Pt[] {
  const pts: Pt[] = [];
  const tw = 14 / teeth;
  for (let t = 0; t < teeth; t++) {
    const xa = t * tw + tw * 0.25, xb = t * tw + tw * 0.75;
    pts.push({ x: xa, y: 0 }, { x: xa, y: 10 },
      { x: xb, y: 10 }, { x: xb, y: 0 });
  }
  pts.push({ x: 14, y: 0 }, { x: 14, y: 14 }, { x: 0, y: 14 });
  return pts;
}

describe("pocket inradius grid index", () => {
  test("dense gon / comb / arc / circle pins exact", () => {
    expect(pocketInradius(lines(gon(200, 7)), gon(200, 7))).toBe(6.928);
    expect(pocketInradius(polySeg(gon(200, 7)), gon(200, 7))).toBe(6.928);
    const c = comb(25);
    expect(pocketInradius(lines(c), c)).toBe(1.954);
    const arcs = Array.from({ length: 180 }, (_, i) =>
      ({ kind: "arc", c: { x: 7, y: 7 }, r: 7, a0: i * 2, a1: (i + 1) * 2 }) as ClassSeg);
    expect(pocketInradius(arcs, gon(360, 7))).toBe(6.929);
    // Dist items=1 (dead half), pip half pays: pin unchanged.
    expect(pocketInradius(
      [{ kind: "circle", c: { x: 7, y: 7 }, r: 7 } as ClassSeg],
      gon(200, 7))).toBe(6.929);
  }, 120_000);

  test("clean small / rect / empty pins exact", () => {
    const l = [
      { x: 0, y: 0 }, { x: 14, y: 0 }, { x: 14, y: 7 },
      { x: 7, y: 7 }, { x: 7, y: 14 }, { x: 0, y: 14 },
    ];
    expect(pocketInradius(lines(l), l)).toBe(4.05);
    expect(pocketInradius(lines(gon(8, 7)), gon(8, 7))).toBe(6.402);
    const rect = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
    expect(pocketInradius(lines(rect), rect)).toBe(0.45);
    expect(pocketInradius([], gon(200, 7))).toBe(Infinity);
    expect(pocketInradius(lines(gon(200, 7)), [])).toBeNull();
  }, 120_000);

  test("hostile dense pins exact", () => {
    const bad = (s: ClassSeg) =>
      pocketInradius([...lines(gon(200, 7)), s], gon(200, 7));
    expect(bad({ kind: "line", p1: { x: NaN, y: 0 }, p2: { x: 1, y: 1 } } as ClassSeg))
      .toBeNull();
    expect(bad({ kind: "line", p1: { x: Infinity, y: 0 }, p2: { x: 1, y: 1 } } as ClassSeg))
      .toBeNull();
    // Huge / duplicate / empty-poly: verbatim or no-item.
    expect(bad({ kind: "line", p1: { x: 1e8, y: 0 }, p2: { x: 1e8 + 1, y: 1 } } as ClassSeg))
      .toBe(6.928);
    expect(pocketInradius(
      [...lines(gon(200, 7)), ...lines(gon(200, 7))], gon(200, 7))).toBe(6.928);
    expect(pocketInradius([
      { kind: "poly", pts: [] } as ClassSeg,
      { kind: "poly", pts: [{ x: 99, y: 99 }] } as ClassSeg,
      ...lines(gon(200, 7)),
    ], gon(200, 7))).toBe(6.928);
    // Negative-radius arc: verbatim fallback, value as base.
    expect(bad({ kind: "arc", c: { x: 7, y: 7 }, r: -3, a0: 0, a1: 90 } as ClassSeg))
      .toBe(4.998);
  }, 120_000);

  test("cross-shift pins exact, input unmutated, repeat", () => {
    const shifted = gon(200, 7, 1e6 + 7, 1e6 + 7);
    const segs = lines(shifted);
    const before = JSON.stringify([segs, shifted]);
    expect(pocketInradius(segs, shifted)).toBe(6.928);
    expect(JSON.stringify([segs, shifted])).toBe(before);
    const rev = gon(200, 7).reverse();
    expect(pocketInradius(lines(rev), rev)).toBe(6.928);
    const big = gon(200, 14, 14, 14);
    expect(pocketInradius(lines(big), big)).toBe(13.928);
    expect(pocketInradius(lines(gon(200, 7)), gon(200, 7))).toBe(6.928);
  }, 120_000);

  test("source pin: grid uses pocket-inradius index helpers", () => {
    const src = readFileSync(new URL("./classify.ts", import.meta.url), "utf8");
    expect(src.includes("pocketInradiusDistTree")).toBe(true);
    expect(src.includes("pocketInradiusInsideIndex")).toBe(true);
    expect(src.split("pocketInradiusDistTree(segs,").length - 1).toBe(1);
    expect(src.split("pocketInradiusInsideIndex(poly,").length - 1).toBe(1);
  });
});
