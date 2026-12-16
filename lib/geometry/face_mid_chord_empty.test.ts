// Split face-midpoint chord empty cell
// (v426facemidchordempty): piecesidechordempty fcfbe900
// §4.1 — the offsetLoopSplit face edge-midpoint side gate
// still reads the 5deg chord polygon, so face midpoints
// in the chord/arc lens (sagitta 0.571 at r600) read
// chord-outside with chord dd > 0.01 though truly inside
// at exact distance |d|, and the chained lobe drops.
// Base 5bb10b1c census: slit-pinched D r600 d=-0.25
// (genuine split, single null) offsetLoopAll [] — both
// lobes dropped; plain D r600 span175 d=-0.1..-0.5 and
// D r200 span175 d=-0.1 single exists, all []. These are
// the residual cells piece-only rescue still masked.
// Rescue-only exact recheck at the face gate (plus the
// identical piece rescue as enabling half, keep-one at
// stack) recovers them. Assertions are lobe count/area
// only (stack-tolerant: with midpoint exact-side stacked
// plain D may return via the fast path, same lobe).
// Run: bun test lib/geometry/face_mid_chord_empty.test.ts
import { describe, expect, test } from "bun:test";
import { offsetLoop, offsetLoopAll } from "./offset.ts";
import { areaOf, loopPoints, type Loop, type Pt, type Seg } from "./loops.ts";

const lobeAreas = (lobes: Seg[][]): number[] =>
  lobes.map((s) => Math.abs(areaOf(loopPoints({ segs: s }))));

const dshape = (r: number, spanDeg: number, cx = 0, cy = 0): Loop => {
  const half = (spanDeg * Math.PI) / 360;
  const p1 = { x: cx + r * Math.cos(-half), y: cy + r * Math.sin(-half) };
  const p2 = { x: cx + r * Math.cos(half), y: cy + r * Math.sin(half) };
  return {
    layer: "", closed: true,
    segs: [
      { kind: "arc", c: { x: cx, y: cy }, r, a0: -half, a1: half, ccw: true },
      { kind: "line", p1: p2, p2: p1 },
    ],
  };
};
// D with a narrow slit from the flat side nearly to the arc:
// bridge 0.4 mm < 2|d| at d=-0.25, so the erosion genuinely
// pinches into two lobes (single offset null) — the split
// path is the only route, with or without midpoint fixes.
const slitD = (r: number, cx = 0, cy = 0): Loop => {
  const half = (175 * Math.PI) / 360;
  const p1 = { x: cx + r * Math.cos(-half), y: cy + r * Math.sin(-half) };
  const p2 = { x: cx + r * Math.cos(half), y: cy + r * Math.sin(half) };
  const fx = p2.x, hw = 0.18, end = cx + r - 0.4;
  const L = (a: Pt, b: Pt): Seg => ({ kind: "line", p1: a, p2: b });
  return {
    layer: "", closed: true,
    segs: [
      { kind: "arc", c: { x: cx, y: cy }, r, a0: -half, a1: half, ccw: true },
      L(p2, { x: fx, y: cy + hw }), L({ x: fx, y: cy + hw }, { x: end, y: cy + hw }),
      L({ x: end, y: cy + hw }, { x: end, y: cy - hw }),
      L({ x: end, y: cy - hw }, { x: fx, y: cy - hw }), L({ x: fx, y: cy - hw }, p1),
    ],
  };
};
const polyLoop = (pts: Pt[]): Loop => ({
  layer: "", closed: true,
  segs: pts.map((p, i) => ({ kind: "line" as const, p1: p, p2: pts[(i + 1) % pts.length]! })),
});
const dogbone = (neckHalf: number): Loop => {
  const y0 = 2 - neckHalf, y1 = 2 + neckHalf;
  return polyLoop([
    { x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: y0 }, { x: 6, y: y0 },
    { x: 6, y: 0 }, { x: 11, y: 0 }, { x: 11, y: 4 }, { x: 6, y: 4 },
    { x: 6, y: y1 }, { x: 5, y: y1 }, { x: 5, y: 4 }, { x: 0, y: 4 },
  ]);
};

describe("face-midpoint exact-side recheck", () => {
  test("headline slit D r600 d=-0.25 recovers both lobes via split", () => {
    expect(offsetLoop(slitD(600), -0.25)).toBeNull();
    const all = offsetLoopAll(slitD(600), -0.25);
    expect(all.length).toBe(2);
    for (const a of lobeAreas(all)) {
      expect(a).toBeGreaterThan(260000);
      expect(a).toBeLessThan(272000);
    }
  });

  test("plain D residual chord cells form one lobe", () => {
    for (const d of [-0.1, -0.25, -0.5]) {
      expect(offsetLoopAll(dshape(600, 175), d).length).toBe(1);
    }
    expect(offsetLoopAll(dshape(200, 175), -0.1).length).toBe(1);
    const a = lobeAreas(offsetLoopAll(dshape(600, 175), -0.25));
    expect(a[0]!).toBeGreaterThan(525000);
    expect(a[0]!).toBeLessThan(540000);
  });

  test("cross-shift slit + plain D recover same areas", () => {
    const a = lobeAreas(offsetLoopAll(slitD(600), -0.25)).sort((x, y) => x - y);
    for (const [cx, cy] of [[100, 50], [-37, 11]] as const) {
      const b = lobeAreas(offsetLoopAll(slitD(600, cx, cy), -0.25)).sort((x, y) => x - y);
      expect(b.length).toBe(2);
      for (let i = 0; i < 2; i++) expect(Math.abs(a[i]! - b[i]!)).toBeLessThan(1);
    }
    expect(offsetLoopAll(dshape(600, 175, 100, 50), -0.25).length).toBe(1);
    expect(JSON.stringify(offsetLoopAll(slitD(600), -0.25)))
      .toBe(JSON.stringify(offsetLoopAll(slitD(600), -0.25)));
  });

  test("controls + hostile unchanged", () => {
    expect(offsetLoopAll(dshape(600, 170), -0.25).length).toBe(1);
    expect(offsetLoopAll(dshape(600, 175), 0.25).length).toBe(1);
    expect(offsetLoopAll(dshape(30, 170), -2).length).toBe(1);
    // Snake bridge still rejected: dogbone splits, no bridge lobe.
    const db = offsetLoopAll(dogbone(0.18), -0.25);
    expect(db.length).toBe(2);
    for (const a of lobeAreas(db)) expect(a).toBeCloseTo(15.76, 1);
    // Past-collapse / tiny stay empty; d=0 keeps the loop.
    expect(offsetLoopAll(dshape(1, 175), -2)).toEqual([]);
    const tiny = polyLoop([{ x: 0, y: 0 }, { x: 0.4, y: 0 }, { x: 0.4, y: 0.4 }, { x: 0, y: 0.4 }]);
    expect(offsetLoopAll(tiny, -0.25)).toEqual([]);
    expect(offsetLoopAll(dshape(600, 175), 0).length).toBe(1);
    // Thin rect: forms inside half-width, empty past it.
    const thin = polyLoop([{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 5 }, { x: 0, y: 5 }]);
    expect(offsetLoopAll(thin, -2.4).length).toBe(1);
    expect(offsetLoopAll(thin, -2.6)).toEqual([]);
    // Non-finite d invents nothing.
    expect(offsetLoopAll(dshape(600, 175), Number.NaN)).toEqual([]);
    expect(offsetLoopAll(dshape(600, 175), Number.POSITIVE_INFINITY)).toEqual([]);
  });
});
