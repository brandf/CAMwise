// v426vcarvefeedsegsum: offset.ts vcarve feed sums (boundaryFeedMm,
// vcarveContourTraversal feedMm) seg-sum lobes — a gapped lobe
// under-reads the length contourMoves actually flies, the
// contourLength way (battery_v426contourlengthsegsum §4.2).
//
// Census (battery §0): inward offset of a convex arc with r < d
// drops the arc; the guarded whole-loop offset keeps a join arc
// whose end does not meet the next seg (bump r5 at d=6: join arc
// ends (29.86,36.91), next line starts (25,34), gap 5.68) and
// contourMoves flies the chord across it. offsetLoopAll lobes
// polygonize/empty instead (0 gapped of 4352 swept), so the
// production lobe forms (strip/fallback/boundaryLobes) are
// gapless today — the gapped form reaches the stats through the
// guarded boundary (raster/strip mode, boundaryLobes unset) and
// would reach the traversal through any future gapped
// split/rescue lobe the generator flies verbatim. The sums must
// price flown length (chord for a gapped line, shifted-centre
// arc for a gapped arc — moves.ts semantics), not seg-sum and
// not the healed erosion contour.
//
// Run: bun test lib/geometry/vcarve_feed_flown.test.ts (pure).
// v428fullpassh3env: explicit 60 s test timeouts — solo the
// file runs 2.6 s, but bun's 5 s default tripped at 5.3 s
// under full-pass contention; assertions unchanged.
import { describe, test, expect } from "bun:test";
import { vcarveContourTraversal, vcarveFlatStats } from "./offset.ts";
import type { Loop, Seg } from "./loops.ts";

const D = Math.PI / 180;
const line = (x1: number, y1: number, x2: number, y2: number): Seg =>
  ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
const arc = (cx: number, cy: number, r: number, a0: number, a1: number, ccw = true): Seg =>
  ({ kind: "arc", c: { x: cx, y: cy }, r, a0, a1, ccw });
const L = (segs: Seg[]): Loop => ({ layer: "", segs, closed: true });

// 60x40 rect with a semicircular convex bump r on top.
const bump = (r: number) => L([
  line(0, 0, 60, 0), line(60, 0, 60, 40), line(60, 40, 30 + r, 40),
  arc(30, 40, r, 0, 180 * D), line(30 - r, 40, 0, 40), line(0, 40, 0, 0),
]);
const twoBumps = (r: number) => L([
  line(0, 0, 70, 0), line(70, 0, 70, 40), line(70, 40, 50 + r, 40),
  arc(50, 40, r, 0, 180 * D), line(50 - r, 40, 20 + r, 40),
  arc(20, 40, r, 0, 180 * D), line(20 - r, 40, 0, 40), line(0, 40, 0, 0),
]);
const rect = L([line(0, 0, 60, 0), line(60, 0, 60, 40), line(60, 40, 0, 40), line(0, 40, 0, 0)]);

describe("vcarve feed sums price flown length (v426vcarvefeedsegsum)", () => {
  test("bump r5, toolR 6 (d>r): boundary feed is flown, not seg-sum, not healed", () => {
    // Guarded offset seg-sum 173.517; contourMoves flies 178.549
    // (gap chord replaces the west top line's start); the healed
    // erosion contour (bump gone, inset rect x[6,54] y[6,34])
    // would be 152.000 — pricing healed is offsetter territory,
    // pricing seg-sum under-reads the flown pass by 5.032.
    const raster = vcarveFlatStats(bump(5), 6, 0.5, { rasterInsetMm: 6 });
    expect(raster.boundaryFeedMm).toBeCloseTo(178.549, 2);
    expect(raster.boundaryPlunges).toBe(1);
    const strip = vcarveFlatStats(bump(5), 6, 0.5, { rasterInsetMm: 6, maxInsetMm: 9.175 });
    expect(strip.boundaryFeedMm).toBeCloseTo(178.549, 2);
    // Production lobe form (chunk52): offsetLoopAll now
    // forms the polygonized lobe (trim recovery; census-era
    // it emptied), so boundaryLobes prices its flown length
    // 153.822 (healed inset 152 + bump stub) and the
    // fallback feed drops by the covered supplement.
    const lobes = vcarveFlatStats(bump(5), 6, 0.5, { rasterInsetMm: 6, boundaryLobes: true });
    expect(lobes.boundaryFeedMm).toBeCloseTo(153.822, 2);
    const fallback = vcarveFlatStats(bump(5), 6, 0.5);
    expect(fallback.boundaryFeedMm).toBeCloseTo(153.822, 2);
    expect(fallback.feedMm).toBeCloseTo(2646.812, 2);
  }, 60_000);

  test("two bumps r5, toolR 6: both gaps priced (delta 10.183)", () => {
    const s = vcarveFlatStats(twoBumps(5), 6, 0.5, { rasterInsetMm: 6 });
    expect(s.boundaryFeedMm).toBeCloseTo(225.217, 2);
  }, 60_000);

  test("gapless controls byte-identical: bump r5 toolR 3 (d<r), rect", () => {
    // d<r: guarded contour continuous, flown == seg-sum 200.558;
    // lobe form polygonizes to 181.707 — both unchanged.
    expect(vcarveFlatStats(bump(5), 3, 0.5, { rasterInsetMm: 3 }).boundaryFeedMm)
      .toBeCloseTo(200.558, 2);
    expect(vcarveFlatStats(bump(5), 3, 0.5, { rasterInsetMm: 3, boundaryLobes: true }).boundaryFeedMm)
      .toBeCloseTo(181.707, 2);
    expect(vcarveFlatStats(rect, 6, 0.5, { rasterInsetMm: 6 }).boundaryFeedMm)
      .toBeCloseTo(152.0, 9);
  }, 60_000);

  test("traversal: gapped line flies the chord to its end", () => {
    // Seg-sum 90 (40+20+10+20); flown 120 — the third seg is
    // flown from (50,30) straight to (10,30), not from (20,30).
    const lobe: Seg[] = [line(10, 10, 50, 10), line(50, 10, 50, 30), line(20, 30, 10, 30), line(10, 30, 10, 10)];
    const t = vcarveContourTraversal(rect, [lobe], 1);
    expect(t.feedMm).toBeCloseTo(120, 9);
    expect(t.plunges).toBe(1);
  }, 60_000);

  test("traversal: gapped arc flies the shifted-centre arc", () => {
    // Prev end (40,10), arc start (50,10): contourMoves emits
    // i/j from the seg start, so the centre shifts to (40,20)
    // and the sweep to (50,30) is 135° of r10 = 23.562, not the
    // seg's 180° = 31.416. Flown total 113.562 < seg-sum 121.416.
    const lobe: Seg[] = [line(10, 10, 40, 10), arc(50, 20, 10, -90 * D, 90 * D), line(50, 30, 10, 30), line(10, 30, 10, 10)];
    expect(vcarveContourTraversal(rect, [lobe], 1).feedMm).toBeCloseTo(113.562, 2);
    // Continuous arc control: flown == seg-sum exactly.
    const cont: Seg[] = [line(10, 10, 50, 10), arc(50, 20, 10, -90 * D, 90 * D), line(50, 30, 10, 30), line(10, 30, 10, 10)];
    expect(vcarveContourTraversal(rect, [cont], 1).feedMm).toBeCloseTo(131.416, 2);
  }, 60_000);

  test("traversal: closing gap is not flown, not priced", () => {
    // Last seg ends (10,20), first starts (10,10): contourMoves
    // stops at the last end (the boundary entry rapids back to
    // the start), so feed is the seg-sum 110, no closing chord.
    const lobe: Seg[] = [line(10, 10, 50, 10), line(50, 10, 50, 30), line(50, 30, 10, 30), line(10, 30, 10, 20)];
    expect(vcarveContourTraversal(rect, [lobe], 1).feedMm).toBeCloseTo(110, 9);
  }, 60_000);

  test("hostile: NaN propagates, negative-r gapped arc reads |r| flown", () => {
    const nan: Seg[] = [line(10, 10, NaN, 10), line(50, 10, 50, 30)];
    expect(vcarveContourTraversal(rect, [nan], 1).feedMm).toBeNaN();
    // moves.ts radius is hypot(i,j) = |r|: centre shifts to
    // (40,0), sweep 315° of r10 = 54.978, and the following
    // line is gapped too (arc ends (50,10), line starts
    // (50,30): chord 44.721); total 149.699, never the
    // seg-sum's negative arc term (58.584).
    const neg: Seg[] = [line(10, 10, 40, 10), arc(50, 20, -10, -90 * D, 90 * D), line(50, 30, 10, 30), line(10, 30, 10, 10)];
    expect(vcarveContourTraversal(rect, [neg], 1).feedMm).toBeCloseTo(149.699, 2);
  }, 60_000);
});
