// wallOff ~= 0.01 island clip (discdeepovercut §4.2,
// v426walloffboundaryclip).
//
// pocketRings clips a ring against an island with the EXACT
// distance (islandKeep: distToLoopExact >= wallOff - 0.01),
// but verifies each clipped run with ringIslandGap, which
// chords island arcs at 2 deg. The chord sagitta at island
// r15 is 0.00228 mm, so a run endpoint sitting at exact
// thr = wallOff - 0.01 reads a chorded gap of about
// thr - sagitta: whenever thr < sagitta the verification
// fails, the 0.25 mm re-clip fails identically (its
// endpoints are still exact-thr), and the run is dropped
// (island_clip_unresolved) even though it is exact-clean.
// The estimator prices those clipped runs (rect/C15
// boundary est 104.787 vs flown 65.661, discdeepovercut
// §0); the generator must fly them.
//
// Census on base fbc6db86 (rect 80x60 / island C15,
// stepover 2.54, toolR 3.175): wallOff 0.015 -> 11 rings,
// 12 runs, length 1745.054, dropped 0; 0.011 -> length
// 1593.190, dropped 6; 0.010001 and 3.165-3.155
// (0.010000000000000231) -> 6 whole rings only, length
// 1374.720, dropped 12. Exactly 0.01 (thr = 0, gate never
// fires) and the deep form 0.005 fly whole rings; rect
// island and circ-outer boundary forms are unaffected.
//
// Run: bun test lib/execution/walloff_boundary_clip.test.ts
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

describe("wallOff boundary island clip (v426walloffboundaryclip)", () => {
  test("boundary arc island: exact-clipped runs kept, none dropped", () => {
    const control = rectC15(0.015);
    expect(control.dropped).toBe(0);
    for (const w of [3.165 - 3.155, 0.010001, 0.011]) {
      const got = rectC15(w);
      expect(got.dropped).toBe(0);
      expect(got.runs).toBeGreaterThan(0);
      // Length continuous with the 0.015 control: the
      // clipped form, not the whole-ring (2017.920) or
      // dropped-run (1374.720) forms.
      expect(Math.abs(got.len - control.len)).toBeLessThan(5);
    }
  });

  test("exact 0.01 clips (walloff001clip); deep form flies whole rings", () => {
    // v426walloff001clip c71a0438: gap 0 at thr 0 clips —
    // 2017.920 whole-through-island -> 1746.523 clipped,
    // identical to the rescued float form. Deep <0.01
    // whole stance unchanged.
    const exact = rectC15(0.01);
    expect(exact).toMatchObject({ rings: 11, whole: 6, runs: 12, dropped: 0 });
    expect(exact.len).toBeCloseTo(1746.523, 2);
    const deep = rectC15(0.005);
    expect(deep).toMatchObject({ rings: 12, whole: 12, runs: 0, dropped: 0 });
    expect(deep.len).toBeCloseTo(2018.405, 2);
  });

  test("controls: rect island + circ outer boundary unchanged", () => {
    const rectIsl = form(rectLoop(10, 20, 90, 80), rectLoop(35, 35, 65, 65), 3.165 - 3.155);
    expect(rectIsl).toMatchObject({ rings: 10, whole: 6, runs: 8, dropped: 0 });
    expect(rectIsl.len).toBeCloseTo(1644.798, 2);
    const circ = form(circLoop(50, 50, 40), circLoop(50, 50, 15), 3.165 - 3.155);
    expect(circ).toMatchObject({ rings: 10, whole: 10, runs: 0, dropped: 0 });
    expect(circ.len).toBeCloseTo(1794.478, 2);
    const normal = rectC15(0.175);
    expect(normal).toMatchObject({ rings: 10, whole: 6, runs: 8, dropped: 0 });
    expect(normal.len).toBeCloseTo(1716.977, 2);
  });

  test("hostile wallOff: NaN/Infinity/huge give no rings, no drops", () => {
    for (const w of [NaN, Infinity, -Infinity, 1e6]) {
      const got = rectC15(w);
      expect(got.rings).toBe(0);
      expect(got.dropped).toBe(0);
    }
  });

  test("cross-shift: repeat after interleaved control identical", () => {
    const a = rectC15(0.010001);
    rectC15(0.175);
    expect(rectC15(0.010001)).toEqual(a);
  });
});
