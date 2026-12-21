// v426flatstatskeepindex: vcarveFlatStats raster keep-grid index
// census pins. keep(x,y) = inside && !(distToLoopExact <
// inset-0.01) is paid per grid sample (0.5mm x-step, effStep
// y-step) + snap bisections: 80x80 step0.5 = 25921 grid keeps,
// gon200 qxe pip 5.18M + dist 4.01M, gon500 12.96M + 10.04M;
// step0.1 gon200 128961 keeps. Supplement connectSafe stood
// down in census (runs 0/few natural forms, keep scan dominates
// split-edge form). The index (flatStatsKeepDistIndex AABB
// dist<T + flatStatsKeepInsideIndex y-bucket inside,
// estKeeps>=64 and items>64 per half, verbatim leaf/fallback)
// must keep every keep verdict byte-identical. Pins measured
// on base 5bb10b1c.
// Run: bun test lib/geometry/flatstats_keep_index.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { vcarveFlatStats } from "./offset.ts";
import type { Loop, Pt } from "./loops.ts";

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
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const pin = (s: ReturnType<typeof vcarveFlatStats>) =>
  [r3(s.feedMm), s.plunges, r3(s.acrossMm), s.lines, r3(s.boundaryFeedMm), s.boundaryPlunges];

// Suite-debt chunk L: raster stats now price the connected
// serpentine the generator flies — feed_new = feed_old +
// across_old exact on every pin, plunges lines -> 1, across 0;
// NaN-seg boundaryPlunges 1 -> 0 (hostile guard). Pins updated
// by that decomposition, verified fresh.
describe("flatStats keep index (v426flatstatskeepindex)", () => {
  test("dense raster keep grid: gon/arc pins", () => {
    expect(pin(vcarveFlatStats(gon(200), 6, 0.5, { rasterInsetMm: 6 })))
      .toEqual([7368.942, 1, 0, 137, 213.615, 1]);
    expect(pin(vcarveFlatStats(gon(500), 6, 2, { rasterInsetMm: 6 })))
      .toEqual([1915.340, 1, 0, 35, 213.626, 1]);
    expect(pin(vcarveFlatStats(arcs(180), 6, 0.5, { rasterInsetMm: 6 })))
      .toEqual([7370.861, 1, 0, 137, 213.628, 1]);
    expect(pin(vcarveFlatStats(gon(200), 6, 2, { rasterInsetMm: 20 })))
      .toEqual([684.813, 1, 0, 21, 213.615, 1]);
  }, 60_000);

  test("clean + untouched modes: rect, empty, strip, fallback", () => {
    expect(pin(vcarveFlatStats(rect(), 6, 0.5, { rasterInsetMm: 6 })))
      .toEqual([9386.676, 1, 0, 137, 272, 1]);
    expect(pin(vcarveFlatStats({ layer: "", closed: true, segs: [] }, 6, 0.5, { rasterInsetMm: 6 })))
      .toEqual([0, 0, 0, 0, 0, 0]);
    expect(pin(vcarveFlatStats(gon(65), 6, 1)))
      .toEqual([3549.959, 1, 0, 33, 213.501, 1]);
    expect(pin(vcarveFlatStats(gon(65), 6, 0.5, { rasterInsetMm: 6, maxInsetMm: 10.7625, boundaryLobes: true })))
      .toEqual([1967.849, 1, 0, 10, 213.501, 1]);
  }, 60_000);

  test("hostile: NaN seg, tiny inset (T<=0), huge shift verbatim", () => {
    const nanLoop = gon(200);
    (nanLoop.segs[10] as { p1: Pt }).p1 = { x: NaN, y: 0 };
    const a = vcarveFlatStats(nanLoop, 6, 2, { rasterInsetMm: 6 });
    expect([a.feedMm, a.plunges, a.acrossMm, a.lines, a.boundaryPlunges]).toEqual([0, 0, 0, 0, 0]);
    expect(pin(vcarveFlatStats(gon(200), 6, 2, { rasterInsetMm: 0.005 })))
      .toEqual([2628.543, 1, 0, 41, 213.615, 1]);
    const b = vcarveFlatStats(gon(200, 40, 2e7, 0), 6, 2, { rasterInsetMm: 6 });
    expect([r3(b.feedMm), b.plunges, r3(b.acrossMm), b.lines]).toEqual([1914.616, 1, 0, 35]);
    for (const inset of [NaN, -6, Infinity]) {
      const s = vcarveFlatStats(gon(200), 6, 0.5, { rasterInsetMm: inset });
      expect([s.feedMm, s.plunges, s.lines]).toEqual([0, 0, 0]);
    }
  }, 60_000);

  test("cross-shift: shift1e5, reversed, repeat, unmutated", () => {
    const a = vcarveFlatStats(gon(200, 40, 1e5, -1e5), 6, 2, { rasterInsetMm: 6 });
    expect(pin(a)).toEqual([1914.616, 1, 0, 35, 213.615, 1]);
    expect(a.firstPt).toEqual({ x: 99999.41064453125, y: -100034 });
    const rev = gon(200);
    rev.segs = [...rev.segs].reverse().map((s) =>
      s.kind === "line" ? { kind: "line" as const, p1: s.p2, p2: s.p1 } : s);
    expect(pin(vcarveFlatStats(rev, 6, 2, { rasterInsetMm: 6 })))
      .toEqual([1914.616, 1, 0, 35, 213.615, 1]);
    const loop = gon(200);
    const before = JSON.stringify(loop);
    const c1 = vcarveFlatStats(loop, 6, 2, { rasterInsetMm: 6 });
    const c2 = vcarveFlatStats(loop, 6, 2, { rasterInsetMm: 6 });
    expect(JSON.stringify(c1)).toBe(JSON.stringify(c2));
    expect(JSON.stringify(loop)).toBe(before);
  }, 60_000);

  test("source pin: flatStats keep index helpers wired", () => {
    const src = readFileSync("lib/geometry/offset.ts", "utf8");
    expect(src).toContain("flatStatsKeepDistIndex");
    expect(src).toContain("flatStatsKeepInsideIndex");
  });
});
