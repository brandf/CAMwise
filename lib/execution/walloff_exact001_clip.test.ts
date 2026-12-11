// wallOff exactly 0.01 literal island clip
// (walloffboundaryclip §4.2, v426walloff001clip).
//
// pocketRings flies a ring whole when ringIslandGap >=
// wallOff - 0.01. At the literal wallOff == 0.01 the
// threshold thr = 0 and ringIslandGap's bbox prefilter
// skips every island (hypot(dx, dy) >= 0 always), so the
// gap reads Infinity and every ring flies whole THROUGH
// the island. Just above the literal (float form
// 3.165 - 3.155 = 0.010000000000000231) the gate fires
// and rings clip; the estimator prices the clipped form
// at equality too (disc t = islandR + wallOff - 0.01).
// The literal point must clip like its neighbours. The
// deep form wallOff < 0.01 keeps the whole-ring stance
// (discdeepovercut) — only the exact point moves.
//
// Census on base 92adf0bd (stepover 2.54, toolR 3.175):
// rect 80x60/C15 wallOff 0.015 -> len 1745.054, 12 runs,
// dropped 0; exactly 0.01 -> len 2017.920, 12 whole,
// 0 runs; 0.005 deep -> 2018.405 whole. Rect island
// R30 exact 2017.920 whole vs 0.015 clipped 1644.318;
// circ R40/C15 exact 2105.118 whole vs 0.015 1794.164.
//
// Run: bun test lib/execution/walloff_exact001_clip.test.ts
import { describe, test, expect } from "bun:test";
import { pocketRings, pocketGeometry } from "./toolpaths.ts";
import type { Loop, Seg } from "../geometry/index.ts";

function rectLoop(x0: number, y0: number, x1: number, y1: number): Loop {
  const pts: [number, number][] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  return {
    layer: "P",
    closed: true,
    segs: pts.map(([a, b], i) => {
      const [c, d] = pts[(i + 1) % pts.length]!;
      return { kind: "line" as const, p1: { x: a, y: b }, p2: { x: c, y: d } };
    }),
  };
}

function circLoop(cx: number, cy: number, r: number): Loop {
  return {
    layer: "P",
    closed: true,
    segs: [{ kind: "arc", c: { x: cx, y: cy }, r, a0: 0, a1: 2 * Math.PI, ccw: true }],
  };
}

function segLen(s: Seg): number {
  if (s.kind === "line") return Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y);
  let d = s.a1 - s.a0;
  if (s.ccw) { while (d < 0) d += 2 * Math.PI; } else { while (d > 0) d -= 2 * Math.PI; }
  return Math.abs(d) * s.r;
}

function form(outer: Loop, island: Loop, wallOff: number) {
  const o = pocketGeometry([outer, island]).outers[0]!;
  const r = pocketRings(o, wallOff, 2.54, 3.175);
  let len = 0, runs = 0, whole = 0;
  for (const ring of r.rings) {
    if (ring.segs) { whole++; len += ring.segs.reduce((a, s) => a + segLen(s), 0); }
    for (const run of ring.runs) { runs++; len += run.reduce((a, s) => a + segLen(s), 0); }
  }
  return { rings: r.rings.length, whole, runs, len, dropped: r.droppedRuns.length };
}

const rectC15 = (w: number) => form(rectLoop(10, 20, 90, 80), circLoop(50, 50, 15), w);
const rectR30 = (w: number) => form(rectLoop(10, 20, 90, 80), rectLoop(35, 35, 65, 65), w);
const circC15 = (w: number) => form(circLoop(50, 50, 40), circLoop(50, 50, 15), w);

describe("wallOff exactly 0.01 island clip (v426walloff001clip)", () => {
  test("literal 0.01 clips like just-above, all island forms", () => {
    for (const f of [rectC15, rectR30, circC15]) {
      const control = f(0.015);
      const exact = f(0.01);
      expect(exact.dropped).toBe(0);
      // Clipped form continuous with the 0.015 control,
      // not the whole-through-island form (+270..+375).
      expect(Math.abs(exact.len - control.len)).toBeLessThan(5);
      expect(exact.len).toBeLessThan(control.len + 5);
    }
    expect(rectC15(0.01).runs).toBeGreaterThan(0);
    expect(rectR30(0.01).runs).toBeGreaterThan(0);
  });

  test("deep and normal forms unchanged (whole-ring stance below)", () => {
    const deep = rectC15(0.005);
    expect(deep).toMatchObject({ rings: 12, whole: 12, runs: 0, dropped: 0 });
    expect(deep.len).toBeCloseTo(2018.405, 2);
    const justBelow = rectC15(0.009999);
    expect(justBelow).toMatchObject({ whole: 12, runs: 0, dropped: 0 });
    const normal = rectC15(0.175);
    expect(normal.dropped).toBe(0);
    expect(normal.len).toBeCloseTo(1716.977, 2);
    const control = rectC15(0.015);
    expect(control).toMatchObject({ rings: 11, runs: 12, dropped: 0 });
    expect(control.len).toBeCloseTo(1745.054, 2);
  });

  test("hostile wallOff and no-island forms unchanged", () => {
    for (const w of [NaN, Infinity, -Infinity, 1e6]) {
      expect(rectC15(w)).toMatchObject({ rings: 0, dropped: 0 });
    }
    const o = pocketGeometry([rectLoop(10, 20, 90, 80)]).outers[0]!;
    const r = pocketRings(o, 0.01, 2.54, 3.175);
    expect(r.rings.length).toBe(12);
    expect(r.droppedRuns.length).toBe(0);
  });

  test("cross-shift repeat identical (state-free)", () => {
    expect(rectC15(0.01)).toEqual(rectC15(0.01));
    expect(rectC15(0.005)).toEqual(rectC15(0.005));
  });
});
