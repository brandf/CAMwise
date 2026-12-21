// v426distloopgrid M1: census + RED — distToLoop in
// offsetLoop's parallel-curve guard (selfintersectsbbox
// §4.1 dense downstream; incidentOffsets taken by
// incidentgrid, pointInLoop stays §4) scans every sampled
// edge for every guard sample (~2 per seg, O(n^2)
// distToSeg). Census base: gon400/800 offsetLoop -3 =
// 1605/2466 ms; replicated dist scan n=800/1600 =
// 93/1092 ms vs pointInLoop 3/115 ms same samples. The
// guard compares the value (< threshold, > 0.01) and
// traces it, so the exact md is required: a uniform grid
// over edge bboxes + expanding-ring query stops when the
// best distance <= p's distance to the searched-rect
// boundary (unseen edges lie outside the rect), giving
// the identical md. RED = source pin (no grid on base);
// every verdict pin is exact on base, byte-identical M2.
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
const gonPts = (n: number, r = 100, ox = 0, oy = 0): Pt[] =>
  Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * i) / n;
    return { x: ox + r * Math.cos(a), y: oy + r * Math.sin(a) };
  });
const wavy = (n: number): Loop =>
  loop(Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * i) / n, r = 100 + 10 * Math.sin(8 * a);
    return { x: r * Math.cos(a), y: r * Math.sin(a) };
  }));
const denseSq = (k = 50, s = 100): Loop => {
  const pts: Pt[] = [];
  const e = (a: Pt, b: Pt) => { for (let i = 0; i < k; i++) pts.push({ x: a.x + (b.x - a.x) * i / k, y: a.y + (b.y - a.y) * i / k }); };
  e({ x: 0, y: 0 }, { x: s, y: 0 }); e({ x: s, y: 0 }, { x: s, y: s });
  e({ x: s, y: s }, { x: 0, y: s }); e({ x: 0, y: s }, { x: 0, y: 0 });
  return loop(pts);
};

describe("distToLoop guard grid (v426distloopgrid)", () => {
  test("dense verdicts: gon/wavy in+out, collapse null", () => {
    expect(summ(offsetLoop(loop(gonPts(400)), -3))).toEqual([400, 29557.973326]);
    expect(summ(offsetLoop(loop(gonPts(200)), 3))).toEqual([200, 33323.913815]);
    expect(summ(offsetLoop(wavy(400), -6))).toEqual([400, 27368.180238]);
    expect(summ(offsetLoop(wavy(400), 2))).toEqual([400, 33021.5328]);
    expect(summ(offsetLoop(loop(gonPts(200)), -97))).toEqual([200, 28.044576]);
    expect(offsetLoop(loop(gonPts(200)), -101)).toBeNull();
  });

  test("long-edge / collinear dense forms (grid insertion fallback family)", () => {
    // Subdivided square: guard rejects inward direct form,
    // split path recovers; outward flies. Long collinear
    // edges span many cells — verdicts must not move.
    expect(offsetLoop(denseSq(), -3)).toBeNull();
    expect(offsetLoopAll(denseSq(), -3).map(summ)).toEqual([[192, 8836]]);
    expect(summ(offsetLoop(denseSq(), 3))).toEqual([204, 11228.238461]);
    const circ: Loop = { layer: "", closed: true, segs: [{ kind: "arc", c: { x: 0, y: 0 }, r: 100, a0: 0, a1: 2 * Math.PI, ccw: true }] };
    expect(summ(offsetLoop(circ, -3))).toEqual([1, 29521.741806]);
    expect(summ(offsetLoop(circ, 3))).toEqual([1, 33286.869893]);
  });

  test("hostile: NaN/Inf d, NaN coord, huge coords, dup pts", () => {
    expect(offsetLoop(loop(gonPts(50)), NaN)).toBeNull();
    expect(offsetLoop(loop(gonPts(50)), Infinity)).toBeNull();
    const nanPts = gonPts(50); nanPts[10] = { x: NaN, y: 40 };
    // Hostile coord refuses (null), never a NaN-poisoned ring
    // (chunk17; finite-coord guard in the capped scanner).
    expect(offsetLoop(loop(nanPts), -3)).toBeNull();
    expect(summ(offsetLoop(loop(gonPts(200, 100, 1e6, -1e6)), -3))).toEqual([200, 29554.156982]);
    expect(summ(offsetLoop(loop(gonPts(200, 100, 1e9, 1e9)), -3))).toEqual([200, 30080]);
    const dup = gonPts(100); dup.splice(10, 0, { ...dup[10]! });
    expect(summ(offsetLoop(loop(dup), -3))?.[0]).toBe(100);
  });

  test("cross-shift: translated/scaled/reversed/rotated, repeat, unmutated", () => {
    const pts = gonPts(200);
    const want = summ(offsetLoop(loop(pts), -3));
    expect(want).toEqual([200, 29554.15766]);
    const snapshot = JSON.stringify(pts);
    expect(summ(offsetLoop(loop([...pts].reverse()), -3))).toEqual(want);
    expect(summ(offsetLoop(loop([...pts.slice(57), ...pts.slice(0, 57)]), -3))).toEqual(want);
    expect(summ(offsetLoop(loop(gonPts(200, 1)), -0.03))).toEqual([200, 2.955416]);
    expect(summ(offsetLoop(loop(pts), -3))).toEqual(want);
    expect(JSON.stringify(pts)).toBe(snapshot);
  });

  test("source pin: distGrid expanding-ring in offsetLoop guard (RED on base)", () => {
    const src = readFileSync(new URL("./offset.ts", import.meta.url), "utf8");
    expect(src).toContain("distGrid");
    expect(src).toContain("distToLoopGrid");
  });
});
