// v426ringrunskeepindex — ringRuns keep index (filled-notch
// path): keep(p) = (pointInLoop(p, regionPts) || (overcut &&
// distToLoop(p, regionPts) <= boundaryTolMm)) && ledges clear,
// per clipRing dense sample + crossing bisections. Dense
// outline (regionPts = loopPoints 5deg chords) makes both
// halves keeps x pts quadratic (census battery §0: gon2000
// dense2000 pipQxe 4.0M, overcut distQxe 2.002M). M2 indexes
// inside (y-bucket) + overcut-dist (AABB tree) halves behind
// estKeeps>=64 && pts>64 gates, verbatim fallback each;
// ledges verbatim (dead by census). Verdict identical.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { ringRuns } from "./toolpaths.ts";
import type { Pt, Seg } from "../geometry/index.ts";

const gon = (n: number, r: number, cx = 0, cy = 0, rev = false): Pt[] =>
  Array.from({ length: n }, (_, i) => {
    const a = (rev ? -1 : 1) * 2 * Math.PI * i / n;
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
  });
const ringOf = (pts: Pt[]): Seg[] =>
  pts.map((p, i) => ({ kind: "line" as const, p1: p, p2: pts[(i + 1) % pts.length]! }));
const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] =>
  [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const ledge = [{ x0: -5, y0: -40, x1: 5, y1: 0 }];
const summary = (runs: Seg[][]) => {
  let segs = 0, len = 0;
  for (const r of runs) for (const s of r) {
    segs++;
    if (s.kind === "line") len += Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y);
  }
  return [runs.length, segs, Math.round(len * 1e6) / 1e6];
};

describe("ringRuns keep index", () => {
  test("dense gon / arc / rect pins", () => {
    expect(summary(ringRuns(ringOf(gon(200, 37)), gon(200, 40), ledge, 2, 3)))
      .toEqual([1, 188, 216.36124]);
    expect(summary(ringRuns(ringOf(gon(200, 37)), gon(200, 40), ledge, 0.25, 3)))
      .toEqual([1, 932, 216.361467]);
    expect(summary(ringRuns(ringOf(gon(65, 37)), gon(65, 40), ledge, 2, 3)))
      .toEqual([1, 121, 216.276742]);
    const arcRing: Seg[] = [{ kind: "arc", c: { x: 0, y: 0 }, r: 37, a0: 0, a1: 2 * Math.PI, ccw: true }];
    expect(summary(ringRuns(arcRing, gon(72, 40), ledge, 2, 3)))
      .toEqual([1, 168, 216.357892]);
    expect(summary(ringRuns(ringOf(rect(-30, -20, 30, 20)), rect(-40, -30, 40, 30),
      [{ x0: -5, y0: -30, x1: 5, y1: 0 }], 2, 3))).toEqual([1, 94, 184.019531]);
  });

  test("overcut boundary + clean forms", () => {
    expect(summary(ringRuns(ringOf(gon(200, 40)), gon(200, 40), ledge, 2, 3, true)))
      .toEqual([1, 188, 235.227507]);
    expect(summary(ringRuns(ringOf(gon(200, 40)), gon(200, 40), [], 2, 3, true)))
      .toEqual([1, 200, 251.317077]);
    expect(summary(ringRuns(ringOf(gon(200, 37)), gon(200, 40), [], 2, 3)))
      .toEqual([1, 200, 232.468296]);
    expect(summary(ringRuns(ringOf(gon(8, 37)), gon(8, 40), ledge, 2, 3)))
      .toEqual([1, 112, 209.2514]);
    expect(ringRuns([], gon(200, 40), ledge, 2, 3)).toEqual([]);
  });

  test("hostile: NaN region / huge shift / NaN toolR / tol forms", () => {
    expect(summary(ringRuns(ringOf(gon(200, 37)),
      [...gon(199, 40), { x: NaN, y: 0 }], ledge, 2, 3))).toEqual([3, 187, 213.835077]);
    expect(summary(ringRuns(ringOf(gon(200, 37, 2e7, 0)), gon(200, 40, 2e7, 0),
      [{ x0: 2e7 - 5, y0: -40, x1: 2e7 + 5, y1: 0 }], 2, 3))).toEqual([1, 188, 216.36124]);
    expect(ringRuns(ringOf(gon(200, 37)), gon(200, 40), ledge, 2, NaN)).toEqual([]);
    expect(summary(ringRuns(ringOf(gon(200, 40.005)), gon(200, 40), [], 2, 3, true, 0.01)))
      .toEqual([1, 200, 251.348492]);
    expect(summary(ringRuns(ringOf(gon(200, 41)), gon(200, 40), [], 2, 3, true, 2)))
      .toEqual([1, 200, 257.600004]);
    expect(summary(ringRuns(ringOf(gon(200, 40)), gon(200, 40), [], 2, 3, true, -1)))
      .toEqual([1, 101, 126.057971]);
  });

  test("cross-shift: shift / reversed / repeat / mutated / unmutated", () => {
    const region = gon(200, 40);
    const ring = ringOf(gon(200, 37));
    const before = JSON.stringify([ring, region, ledge]);
    const a = ringRuns(ring, region, ledge, 2, 3);
    expect(JSON.stringify([ring, region, ledge])).toBe(before);
    expect(ringRuns(ring, region, ledge, 2, 3)).toEqual(a);
    expect(summary(ringRuns(ringOf(gon(200, 37, 100000, 50000)),
      gon(200, 40, 100000, 50000),
      [{ x0: 99995, y0: 49960, x1: 100005, y1: 50000 }], 2, 3))).toEqual(summary(a));
    expect(summary(ringRuns(ringOf(gon(200, 37, 0, 0, true)),
      gon(200, 40, 0, 0, true), ledge, 2, 3))).toEqual(summary(a));
    // Mutated region between calls rebuilds (no stale cache).
    region[0] = { x: 10, y: 0 };
    expect(summary(ringRuns(ring, region, ledge, 2, 3))).not.toEqual(summary(a));
  });

  test("RED: keep index helpers wired", () => {
    const src = readFileSync(new URL("./toolpaths.ts", import.meta.url), "utf8");
    expect(src).toContain("ringRunsInsideIndex");
    expect(src).toContain("ringRunsDistIndex");
  });
});
