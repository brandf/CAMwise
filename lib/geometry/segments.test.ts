// loopShrink: exact 2*pi for fully-curved loops (V4.24 slice 6,
// port of V3 finding-6 (l), commit 508f442).
//
// The per-vertex sum 2*tan(turn/2) only approaches 2*pi
// asymptotically — for the 12-point circle it reads 6.431, not
// 2*pi = 6.283. A loop with no straight run and no single turn
// above the densification step (30deg for the 12-sample circle)
// is fully curved, so it returns 2*pi exactly
// (turning-tangent theorem). The turn cap is the discriminator:
// a sparse 4-point rectangle also has no zero turn, but its
// 90deg corner turns exceed 30deg, so it falls through to the
// per-vertex sum (8.0).
import { describe, expect, test } from "bun:test";
import { loopShrink } from "./segments.ts";
import type { Pt } from "./loops.ts";

function circlePts(n: number, r = 30): Pt[] {
  const pts: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    pts.push({ x: r * Math.cos(a), y: r * Math.sin(a) });
  }
  return pts;
}

describe("loopShrink fully-curved loops (V4.24 slice 6)", () => {
  test("12-point circle returns exactly 2*pi", () => {
    expect(loopShrink(circlePts(12))).toBe(2 * Math.PI);
  });

  test("25-point circle returns exactly 2*pi", () => {
    expect(loopShrink(circlePts(25))).toBe(2 * Math.PI);
  });

  test("ellipse returns exactly 2*pi", () => {
    const pts: Pt[] = [];
    for (let i = 0; i < 24; i++) {
      const a = (2 * Math.PI * i) / 24;
      pts.push({ x: 30 * Math.cos(a), y: 15 * Math.sin(a) });
    }
    expect(loopShrink(pts)).toBe(2 * Math.PI);
  });

  test("4-point rectangle falls through to the per-vertex sum (8.0)", () => {
    const rect: Pt[] = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 60 },
      { x: 0, y: 60 },
    ];
    expect(Math.abs(loopShrink(rect) - 8.0)).toBeLessThan(1e-9);
  });

  test("L-shape falls through to the per-vertex sum (8.0)", () => {
    const ell: Pt[] = [
      { x: 0, y: 0 },
      { x: 60, y: 0 },
      { x: 60, y: 20 },
      { x: 20, y: 20 },
      { x: 20, y: 60 },
      { x: 0, y: 60 },
    ];
    expect(Math.abs(loopShrink(ell) - 8.0)).toBeLessThan(1e-9);
  });

  test("faithful rounded rect (12 samples per edge) keeps its straight-run zeroes and reads 8.0", () => {
    // As wire_sample_points emits: 12 samples per edge, edge end
    // excluded (next edge's first sample is the junction vertex).
    const pts: Pt[] = [];
    for (let i = 0; i < 12; i++) pts.push({ x: 10 + (80 * i) / 12, y: 0 });
    for (let i = 0; i < 12; i++) {
      const a = (-90 + (90 * i) / 12) * (Math.PI / 180);
      pts.push({ x: 90 + 10 * Math.cos(a), y: 10 + 10 * Math.sin(a) });
    }
    for (let i = 0; i < 12; i++) pts.push({ x: 100, y: 10 + (40 * i) / 12 });
    for (let i = 0; i < 12; i++) {
      const a = ((90 * i) / 12) * (Math.PI / 180);
      pts.push({ x: 90 + 10 * Math.cos(a), y: 50 + 10 * Math.sin(a) });
    }
    for (let i = 0; i < 12; i++) pts.push({ x: 90 - (80 * i) / 12, y: 60 });
    for (let i = 0; i < 12; i++) {
      const a = (90 + (90 * i) / 12) * (Math.PI / 180);
      pts.push({ x: 10 + 10 * Math.cos(a), y: 50 + 10 * Math.sin(a) });
    }
    for (let i = 0; i < 12; i++) pts.push({ x: 0, y: 50 - (40 * i) / 12 });
    for (let i = 0; i < 12; i++) {
      const a = (180 + (90 * i) / 12) * (Math.PI / 180);
      pts.push({ x: 10 + 10 * Math.cos(a), y: 10 + 10 * Math.sin(a) });
    }
    expect(Math.abs(loopShrink(pts) - 8.0)).toBeLessThan(1e-9);
  });

  test("mixed loop with a straight run is unchanged (D-shape)", () => {
    // Semicircle + diameter: the straight run keeps its zero
    // turn, so the 2*pi early return never fires and the
    // per-vertex/run sum stands (7.8924, as on the base tree).
    const pts: Pt[] = [];
    for (let i = 0; i <= 6; i++) {
      const a = (i / 6) * Math.PI;
      pts.push({ x: 10 * Math.cos(a), y: 10 * Math.sin(a) });
    }
    pts.push({ x: -10, y: 0 });
    expect(loopShrink(pts)).toBeCloseTo(7.89239341567605, 9);
  });

  test("sharp small-turn vertex takes the per-vertex sum, not 2*pi", () => {
    // House shape: a rectangle with a peaked top. The peak
    // vertex turns 22.62deg (< 30deg, smaller than the step),
    // but the 90deg corners exceed the cap, so the loop falls
    // through to the per-vertex sum. Hand-computed: two 90deg
    // corners at 2.0 each; the peak turn has tan(turn/2) = 0.2
    // exactly (cos = 12/13, sin = 5/13), contributing 0.4; the
    // two shoulder turns are atan(5) each, 2*tan(turn/2) =
    // 2*(sqrt(26)-1)/5 = 1.639608 each. Total 7.679216 — not
    // 2*pi, and the peak's error vs the exact turning is
    // third-order, negligible.
    const house: Pt[] = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 60 },
      { x: 50, y: 70 },
      { x: 0, y: 60 },
    ];
    expect(loopShrink(house)).toBeCloseTo(7.679216, 5);
  });
});
