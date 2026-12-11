// v426vcarvecenterlinesplit: vcarve centerline chains must not
// depend on split vertices. closestSecondFoot counts a foot on a
// different segment as a second wall whatever the angle, so a
// collinear split vertex (or a co-arc split) turns one wall into
// two "walls" and the ridge test fires along spurious branches
// (facingcanon §4.2; census on 92adf0bd: rect 60x40 split-midpoint
// chains 479+159+159 -> 14 chains, flat total 186.451 -> 197.799 s,
// entries 7 -> 15; split-all-edges 233.681 s / 38 entries; narrow
// 60x10 split 5.508 -> 12.204 s; circle r15 1 arc chain 5 -> 2 arcs
// 15 chains, 4 arcs 25 chains; estimator stats mirror the blowup,
// runs 4 -> 12 -> 35). The centerline computation canonicalizes
// the loop first (contiguous collinear/co-arc segments merged
// wrap-safely, zero-length segs dropped), so generator chains,
// chain-end extension vertices, and the estimator stats mirror all
// see one wall per wall. Flat-clearing contours are facingcanon's
// surface; only the total seconds are pinned here.
//
// Run: bun test lib/execution/vcarve_centerline_split.test.ts
import { describe, test, expect } from "bun:test";
import { buildVCarve, vcarveCenterline, vcarveCenterlineStats } from "./toolpaths.ts";
import type { Loop } from "../geometry/index.ts";

type Pt = [number, number];
const RECT: Pt[] = [[0, 0], [30, 0], [30, 20], [0, 20]];
const NARROW: Pt[] = [[0, 0], [30, 0], [30, 8], [0, 8]];
const splitMid = (p: Pt[], i: number): Pt[] => {
  const a = p[i]!, b = p[(i + 1) % p.length]!;
  return [...p.slice(0, i + 1), [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], ...p.slice(i + 1)];
};
const splitAll = (p: Pt[]): Pt[] =>
  p.flatMap((a, i) => {
    const b = p[(i + 1) % p.length]!;
    return [a, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]] as Pt[];
  });
const dup = (p: Pt[], i: number): Pt[] => [...p.slice(0, i + 1), p[i]!, ...p.slice(i + 1)];
const loopOf = (pts: Pt[]): Loop => ({
  layer: "VCARVE", closed: true,
  segs: pts.map(([a, b], i) => {
    const [c, d] = pts[(i + 1) % pts.length]!;
    return { kind: "line" as const, p1: { x: a, y: b }, p2: { x: c, y: d } };
  }),
});
const arcLoop = (n: number): Loop => ({
  layer: "VCARVE", closed: true,
  segs: Array.from({ length: n }, (_, i) => ({
    kind: "arc" as const, c: { x: 15, y: 12 }, r: 10,
    a0: (i * 2 * Math.PI) / n, a1: ((i + 1) * 2 * Math.PI) / n, ccw: true,
  })),
});
type Move = { t: string; x: number; y: number; z: number };
function flownSec(moves: Move[]): number {
  let sec = 0, prev: Move | null = null;
  for (const m of moves) {
    if (prev) {
      const dxy = Math.hypot(m.x - prev.x, m.y - prev.y);
      const dz = Math.abs(m.z - prev.z);
      sec += m.t === "rapid" ? Math.hypot(dxy, dz) / 50
        : dxy < 1e-9 ? dz / 10 : Math.hypot(dxy, dz) / 30;
    }
    prev = m;
  }
  return sec;
}
function vcarve(loop: Loop, useFlat: boolean) {
  const entries = buildVCarve(
    { layer: "VCARVE", operation: "vcarve", part: "P", start_depth: 0, cut_depth: 6.35 } as never,
    { operation: "vcarve", kind: "finish", layer: "VCARVE", tool_id: "VB", allowance_mm: 0, tabs: null } as never,
    { id: "VB", kind: "v-bit", dia_mm: 12.7, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54, angle_deg: 90 } as never,
    { name: "P", z_top: 10, top_z: 10 } as never,
    15, [loop],
    useFlat
      ? { flatTool: { id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54 } as never }
      : undefined,
  );
  const center = entries.filter((e) => /centerline points/.test(e.notes.join(" ")));
  return {
    sec: entries.reduce((a, e) => a + flownSec(e.moves as Move[]), 0),
    centerMoves: center.map((e) => e.moves),
    moves: entries.map((e) => e.moves),
  };
}

describe("vcarve centerline split-vertex invariance", () => {
  for (const [name, pts] of [["rect", RECT], ["narrow", NARROW]] as const) {
    test(`${name}: split/dup forms give plain chains + stats`, () => {
      const plain = loopOf(pts);
      const chains = vcarveCenterline(plain).chains;
      const stats = vcarveCenterlineStats(plain, 6.35, 90);
      for (const form of [splitMid(pts, 0), splitMid(pts, 1), splitAll(pts), dup(pts, 0), dup(splitMid(pts, 0), 1)]) {
        const l = loopOf(form);
        expect(vcarveCenterline(l).chains).toEqual(chains);
        expect(vcarveCenterlineStats(l, 6.35, 90)).toEqual(stats);
      }
    });
  }
  test("circle: co-arc splits give the one-arc chains", () => {
    const chains = vcarveCenterline(arcLoop(1)).chains;
    for (const n of [2, 3, 4]) {
      expect(vcarveCenterline(arcLoop(n)).chains).toEqual(chains);
    }
  });
  test("narrow: split forms give identical buildVCarve moves", () => {
    const plain = vcarve(loopOf(NARROW), false);
    for (const form of [splitMid(NARROW, 0), splitAll(NARROW)]) {
      const r = vcarve(loopOf(form), false);
      expect(r.moves).toEqual(plain.moves);
      expect(r.sec).toBeCloseTo(plain.sec, 9);
    }
  });
  test("rect flat: split forms keep centerline entries + total seconds", () => {
    const plain = vcarve(loopOf(RECT), true);
    for (const form of [splitMid(RECT, 0), splitAll(RECT)]) {
      const r = vcarve(loopOf(form), true);
      expect(r.centerMoves).toEqual(plain.centerMoves);
      expect(r.sec).toBeCloseTo(plain.sec, 6);
    }
  });
  test("cross-shift: JSON round-trip of a split loop is invariant", () => {
    const l = loopOf(splitAll(RECT));
    const rt = JSON.parse(JSON.stringify(l)) as Loop;
    expect(vcarveCenterline(rt).chains).toEqual(vcarveCenterline(loopOf(RECT)).chains);
  });
});
