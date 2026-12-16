// v426incidentgrid M1: census + RED — incidentOffsets
// (offsetLoop's parallel-curve guard, selfintersectsbbox
// §4.1 dense downstream) scans every out segment for
// every endpoint sample (~2 per seg, 2 dist() hypot each,
// 4n^2 hypot). Replicated dense-circle scan r100
// (shared-CPU throttled): n=500/1000/2000 =
// 1191/5026/10213 ms, the largest remaining guard term
// (distToLoop 988/4267/5176, pointInLoop 214/218/708 on
// the same samples). dist(p,q)<0.01 implies |dx|,|dy|
// <0.01, so q's 0.01-cell is within 1 of p's per axis: a
// 3x3-cell candidate grid + the original exact dist test
// (indices sorted/deduped) returns the identical offs
// array. RED = source pin (no grid on base); every
// verdict pin below is exact on base and must stay
// byte-identical after M2.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { offsetLoop, offsetLoopAll } from "./offset.ts";
import { areaOf, loopPoints, type Loop, type Pt, type Seg } from "./loops.ts";

const loop = (pts: Pt[]): Loop => ({
  layer: "",
  closed: true,
  segs: pts.map((p, i) => ({ kind: "line" as const, p1: p, p2: pts[(i + 1) % pts.length]! })),
});
const summ = (segs: Seg[] | null): [number, number] | null =>
  segs === null ? null : [segs.length, +Math.abs(areaOf(loopPoints({ segs }))).toFixed(6)];
const sqPts: Pt[] = [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }, { x: 0, y: 40 }];
const circle = (n: number, r: number, ox = 0, oy = 0): Loop =>
  loop(Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * i) / n;
    return { x: ox + r * Math.cos(a), y: oy + r * Math.sin(a) };
  }));

describe("incidentOffsets endpoint grid (v426incidentgrid)", () => {
  test("clean controls: square in/out/zero, pinch null", () => {
    expect(summ(offsetLoop(loop(sqPts), -3))).toEqual([4, 1156]);
    expect(summ(offsetLoop(loop(sqPts), 3))).toEqual([8, 2108.238461]);
    expect(summ(offsetLoop(loop(sqPts), 0))).toEqual([4, 1600]);
    expect(offsetLoop(loop(sqPts), -25)).toBeNull();
    expect(summ(offsetLoop(loop(sqPts), -3, { join: "round" }))).toEqual([16, 1148.238461]);
  });

  test("mixed per-seg offsets: shared-endpoint min-incident + 0-step side", () => {
    // The endpoint where the 0-offset seg meets a -3 seg is
    // checked against min incident |d| = 0 and may sit on
    // the shared edge; dropping either incident seg from
    // the lookup flips the guard verdict/area.
    expect(summ(offsetLoop(loop(sqPts), [-3, 0, -3, -3]))).toEqual([4, 1258]);
    expect(summ(offsetLoop(loop(sqPts), [-3, -1, -3, -3]))).toEqual([4, 1224]);
    expect(summ(offsetLoop(loop(sqPts), [3, 0, 3, 3]))).toEqual([6, 1974.11923]);
  });

  test("pinch split + arc forms unchanged", () => {
    const dog = loop([
      { x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 1.995 }, { x: 6, y: 1.995 },
      { x: 6, y: 0 }, { x: 11, y: 0 }, { x: 11, y: 4 }, { x: 6, y: 4 },
      { x: 6, y: 2.005 }, { x: 5, y: 2.005 }, { x: 5, y: 4 }, { x: 0, y: 4 },
    ]);
    expect(offsetLoop(dog, -0.25)).toBeNull();
    expect(offsetLoopAll(dog, -0.25).map(summ)).toEqual([[7, 15.75], [7, 15.75]]);
    const halfDisc: Loop = {
      layer: "",
      closed: true,
      segs: [
        { kind: "arc", c: { x: 0, y: 0 }, r: 20, a0: 0, a1: Math.PI, ccw: true },
        { kind: "line", p1: { x: -20, y: 0 }, p2: { x: 20, y: 0 } },
      ],
    };
    expect(summ(offsetLoop(halfDisc, -3))).toEqual([2, 351.983229]);
    expect(summ(offsetLoop(halfDisc, 3, { join: "round" }))).toEqual([4, 964.016213]);
  });

  test("hostile: NaN/Inf d, duplicate pts, NaN/Inf coords, huge coords", () => {
    expect(offsetLoop(loop(sqPts), NaN)).toBeNull();
    expect(offsetLoop(loop(sqPts), Infinity)).toBeNull();
    expect(offsetLoop(loop(sqPts), [1, NaN, 1, 1])).toBeNull();
    const dup = loop([{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }, { x: 0, y: 40 }]);
    expect(summ(offsetLoop(dup, -3))).toEqual([4, 1156]);
    const nanPt = offsetLoop(loop([{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: NaN, y: 40 }, { x: 0, y: 40 }]), -3);
    expect(nanPt?.length).toBe(4);
    expect(Number.isNaN(Math.abs(areaOf(loopPoints({ segs: nanPt! }))))).toBe(true);
    const infPt = offsetLoop(loop([{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: Infinity, y: 40 }, { x: 0, y: 40 }]), -3);
    expect(infPt?.length).toBe(4);
    // Huge-coordinate squares: FP area shift at 1e9 and the
    // null verdict at 1e12 are base behaviour; the grid
    // fallback must not move either.
    const big = loop(sqPts.map((p) => ({ x: p.x + 1e9, y: p.y + 1e9 })));
    expect(summ(offsetLoop(big, -3))).toEqual([4, 1152]);
    const huge = loop(sqPts.map((p) => ({ x: p.x + 1e12, y: p.y - 1e12 })));
    expect(offsetLoop(huge, -3)).toBeNull();
  });

  test("dense many-seg + tiny-seg verdicts stable (timing in battery)", () => {
    const dense = summ(offsetLoop(circle(800, 100), -3));
    expect(dense?.[0]).toBe(800);
    expect(dense?.[1]).toBeCloseTo(29558.927287, 3);
    // Tiny segs: chord 0.00785 < 0.01, so non-adjacent
    // endpoints are also incident — the candidate set is
    // wider than the two shared-endpoint neighbours.
    const tiny = summ(offsetLoop(circle(800, 1), -0.25));
    expect(tiny?.[0]).toBe(800);
    expect(tiny?.[1]).toBeCloseTo(Math.PI * 0.75 * 0.75, 2);
  });

  test("cross-shift: translated/scaled/reversed/rotated identical, unmutated", () => {
    const want = summ(offsetLoop(loop(sqPts), [-3, 0, -3, -3]));
    const snapshot = JSON.stringify(sqPts);
    expect(summ(offsetLoop(loop(sqPts.map((p) => ({ x: p.x + 1234.5, y: p.y - 987.25 }))), [-3, 0, -3, -3])))
      .toEqual(want);
    expect(summ(offsetLoop(loop(sqPts.map((p) => ({ x: p.x * 2, y: p.y * 2 }))), [-6, 0, -6, -6])))
      .toEqual([4, 5032]);
    expect(summ(offsetLoop(loop([...sqPts].reverse()), [-3, -3, 0, -3]))).toEqual(want);
    expect(summ(offsetLoop(loop([...sqPts.slice(1), sqPts[0]!]), [0, -3, -3, -3]))).toEqual(want);
    // Dense translated past the grid coordinate bound and
    // scaled: base FP areas pinned exact.
    expect(summ(offsetLoop(circle(200, 100), -3))).toEqual([200, 29554.15766]);
    expect(summ(offsetLoop(circle(200, 100, 1e8, -1e8), -3))).toEqual([200, 29554]);
    expect(summ(offsetLoop(circle(200, 3750), -112.5))).toEqual([200, 41560534.209786]);
    // Repeat call stable + input unmutated.
    expect(summ(offsetLoop(loop(sqPts), [-3, 0, -3, -3]))).toEqual(want);
    expect(JSON.stringify(sqPts)).toBe(snapshot);
  });

  test("source pin: 0.01-cell endpoint grid in offsetLoop guard (RED on base)", () => {
    const src = readFileSync(new URL("./offset.ts", import.meta.url), "utf8");
    expect(src).toContain("incidentGrid");
    expect(src).toContain("Math.floor(q.x / 0.01)");
  });
});
