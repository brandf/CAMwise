// v426offsetconnectindex: offset.ts connectSafe index census pins.
// vcarveContourTraversal links PASS their samples (passing-sample
// form: samples = sum(ceil(link/0.5)+1), each a full pointInLoop
// O(pts) + distToLoopExact O(segs) scan — strip step0.1 94
// samples, nested340 678, long-link x100 13700); vcarveFlatStats
// raster connects fail at sample i=0 (plunges == lines), samples
// = connects. The index (offsetConnectDistIndex AABB dist<T +
// offsetConnectInsideIndex y-bucket inside, estSamples>=64 and
// items>64 per half, verbatim leaf/fallback) must keep every
// verdict byte-identical. Pins measured on base 5bb10b1c.
// Run: bun test lib/geometry/offset_connect_index.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { vcarveContourTraversal, vcarveFlatStats } from "./offset.ts";
import type { Loop, Pt, Seg } from "./loops.ts";

const gon = (n: number, r = 40, cx = 0, cy = 0): Loop => {
  const pts: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  }
  return { layer: "", closed: true, segs: pts.map((p, i) => ({ kind: "line" as const, p1: p, p2: pts[(i + 1) % n]! })) };
};
const arcs = (n: number, r = 40): Loop => ({
  layer: "", closed: true,
  segs: Array.from({ length: n }, (_, i) => ({
    kind: "arc" as const, c: { x: 0, y: 0 }, r,
    a0: (2 * Math.PI * i) / n, a1: (2 * Math.PI * (i + 1)) / n, ccw: true,
  })),
});
const rect = (w = 80, h = 80): Loop => {
  const pts = [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
  return { layer: "", closed: true, segs: pts.map((p, i) => ({ kind: "line" as const, p1: p, p2: pts[(i + 1) % 4]! })) };
};
const nested = (count: number, r0 = 34, step = 0.1, cx = 0, cy = 0): Seg[][] =>
  Array.from({ length: count }, (_, k) => {
    const s = { x: cx + r0 - k * step, y: cy };
    return [{ kind: "line" as const, p1: s, p2: { x: s.x, y: s.y + 0.001 } }];
  });
const long = (count: number): Seg[][] =>
  Array.from({ length: count }, (_, k) => {
    const s = { x: k % 2 ? -34 : 34, y: 0 };
    return [{ kind: "line" as const, p1: s, p2: { x: s.x, y: 0.001 } }];
  });
const r3 = (v: number) => Math.round(v * 1000) / 1000;

describe("offset connect index (v426offsetconnectindex)", () => {
  test("dense traversal: nested + long-link passing samples", () => {
    const a = vcarveContourTraversal(gon(200), nested(340), 6);
    expect([r3(a.feedMm), a.plunges, r3(a.acrossMm), a.linked.filter(Boolean).length]).toEqual([34.24, 1, 0, 339]);
    const b = vcarveContourTraversal(gon(500), nested(100), 6);
    expect([r3(b.feedMm), b.plunges, b.linked.filter(Boolean).length]).toEqual([10, 1, 99]);
    const c = vcarveContourTraversal(arcs(180), nested(100), 6);
    expect([r3(c.feedMm), c.plunges, c.linked.filter(Boolean).length]).toEqual([10, 1, 99]);
    const d = vcarveContourTraversal(gon(200), long(21), 6);
    expect([r3(d.feedMm), d.plunges, r3(d.acrossMm), d.linked.filter(Boolean).length]).toEqual([1360.021, 1, 0, 20]);
  }, 60_000);

  test("reject + clean forms: clearance, rect, empty", () => {
    const a = vcarveContourTraversal(gon(200), nested(20, 39), 6);
    expect([r3(a.feedMm), a.plunges, r3(a.acrossMm), a.linked.filter(Boolean).length]).toEqual([0.02, 20, 1.9, 0]);
    const b = vcarveContourTraversal(rect(), nested(48, 34, 0.1, 40, 40), 6);
    expect([r3(b.feedMm), b.plunges, b.linked.filter(Boolean).length]).toEqual([4.748, 1, 47]);
    const c = vcarveContourTraversal(gon(200), [], 6);
    expect([c.feedMm, c.plunges, c.acrossMm, c.linked.length]).toEqual([0, 0, 0, 0]);
  }, 60_000);

  test("flatStats raster/strip/fallback pins", () => {
    const a = vcarveFlatStats(gon(200), 6, 0.5, { rasterInsetMm: 6 });
    // Connected raster (chunk17): across travel folds into
    // feed exactly (7263.301 + 105.641 = 7368.942), plunges
    // 137 -> 1, lines/boundary unmoved.
    expect([r3(a.feedMm), a.plunges, r3(a.acrossMm), a.lines, r3(a.boundaryFeedMm), a.boundaryPlunges])
      .toEqual([7368.942, 1, 0, 137, 213.615, 1]);
    const b = vcarveFlatStats(arcs(180), 6, 2, { rasterInsetMm: 6 });
    expect([r3(b.feedMm), b.plunges, r3(b.acrossMm), b.lines]).toEqual([1915.418, 1, 0, 35]); // connected: +105.076 across
    const c = vcarveFlatStats(rect(), 6, 0.5, { rasterInsetMm: 6 });
    expect([r3(c.feedMm), c.plunges, r3(c.acrossMm), c.lines]).toEqual([9386.676, 1, 0, 137]); // connected: +68 across
    const d = vcarveFlatStats(gon(65), 6, 1);
    expect([r3(d.feedMm), d.plunges, r3(d.acrossMm), d.lines]).toEqual([3549.959, 1, 0, 33]);
    const e = vcarveFlatStats(gon(65), 6, 0.5, { rasterInsetMm: 6, maxInsetMm: 10.7625, boundaryLobes: true });
    expect([r3(e.feedMm), e.plunges, r3(e.acrossMm), e.lines]).toEqual([1967.849, 1, 0, 10]);
  }, 60_000);

  test("hostile toolR: no link, verbatim", () => {
    for (const toolR of [NaN, -6, Infinity]) {
      const t = vcarveContourTraversal(gon(200), nested(10), toolR);
      expect([r3(t.feedMm), t.plunges, r3(t.acrossMm), t.linked.filter(Boolean).length]).toEqual([0.01, 10, 0.9, 0]);
    }
  }, 60_000);

  test("cross-shift: shift1e5, reversed, repeat, unmutated", () => {
    const a = vcarveContourTraversal(gon(200, 40, 1e5, -1e5), nested(100, 34, 0.1, 1e5, -1e5), 6);
    expect([r3(a.feedMm), a.plunges, a.linked.filter(Boolean).length]).toEqual([10, 1, 99]);
    expect(a.firstPt).toEqual({ x: 100034, y: -100000 });
    const b = vcarveContourTraversal(gon(200), [...nested(100)].reverse(), 6);
    expect([r3(b.feedMm), b.plunges, b.linked.filter(Boolean).length]).toEqual([10, 1, 99]);
    const loop = gon(200);
    const contours = nested(100);
    const before = JSON.stringify({ loop, contours });
    const c1 = vcarveContourTraversal(loop, contours, 6);
    const c2 = vcarveContourTraversal(loop, contours, 6);
    expect(JSON.stringify(c1)).toBe(JSON.stringify(c2));
    expect(JSON.stringify({ loop, contours })).toBe(before);
  }, 60_000);

  test("source pin: offset connect index helpers wired", () => {
    const src = readFileSync("lib/geometry/offset.ts", "utf8");
    expect(src).toContain("offsetConnectDistIndex");
    expect(src).toContain("offsetConnectInsideIndex");
  });
});
