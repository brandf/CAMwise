// V4.24 inradius slice: classifier `inradius_mm` emission — the
// ring-forming width V3 has and V4 lacked (slice-9 residual).
// triangleInradius is analytic (r = 2A/perim, floored); pocketInradius
// is the 0.1 mm grid over the bbox, measured against the TRUE
// segments (arcs honoured). The emission gate lives at the pocket
// branch in classify.ts (triangle at any size, else small
// non-rectangular outlines only); these tests pin the functions
// themselves plus the merge fold.
//
// Run: bun test lib/pipeline/inradius.test.ts (pure, no kernel).
import { describe, test, expect } from "bun:test";
import {
  triangleInradius,
  pocketInradius,
  distToClassSegs,
  mergeLayerEstimate,
} from "./classify.ts";
import type { ClassSeg } from "../geometry/segments.ts";
import type { Pt } from "../geometry/loops.ts";
import type { LayerEstimate } from "../model/index.ts";

function lineSegs(pts: Pt[]): ClassSeg[] {
  const segs: ClassSeg[] = [];
  for (let i = 0; i < pts.length; i++) {
    segs.push({ kind: "line", p1: pts[i]!, p2: pts[(i + 1) % pts.length]! });
  }
  return segs;
}

describe("triangleInradius (analytic, V3 finding-6 (ii))", () => {
  test("D49.00 1.5x1.5 right triangle: r = 2*1.125/5.121 = 0.439 (floored)", () => {
    const poly: Pt[] = [
      { x: 0, y: 0 },
      { x: 1.5, y: 0 },
      { x: 0, y: 1.5 },
    ];
    expect(triangleInradius(lineSegs(poly), poly)).toBe(0.439);
  });

  test("16x14 triangle (finding-6 (ii)): r = 224/51.260 = 4.369 (floored, V3 rounds 4.370)", () => {
    const poly: Pt[] = [
      { x: 0, y: 0 },
      { x: 16, y: 0 },
      { x: 0, y: 14 },
    ];
    expect(triangleInradius(lineSegs(poly), poly)).toBe(4.369);
  });

  test("non-triangle returns null (4 segments, arcs, circles)", () => {
    const quad: Pt[] = [
      { x: 0, y: 0 },
      { x: 2, y: 0 },
      { x: 2, y: 1 },
      { x: 0, y: 1 },
    ];
    expect(triangleInradius(lineSegs(quad), quad)).toBeNull();
    const arcSegs: ClassSeg[] = [
      { kind: "line", p1: { x: 0, y: 0 }, p2: { x: 1, y: 0 } },
      { kind: "arc", c: { x: 1, y: 1 }, r: 1, a0: -90, a1: 0 },
      { kind: "line", p1: { x: 1, y: 2 }, p2: { x: 0, y: 0 } },
    ];
    expect(triangleInradius(arcSegs, quad)).toBeNull();
  });

  test("degenerate triangle (zero area) returns null", () => {
    const flat: Pt[] = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 2, y: 0 },
    ];
    expect(triangleInradius(lineSegs(flat), flat)).toBeNull();
  });
});

describe("pocketInradius (0.1 mm grid, V3 _pocket_inradius)", () => {
  test("skinny trapezoid (M1 shape): grid 0.450 (true ~0.499)", () => {
    const poly: Pt[] = [
      { x: 0, y: 0 },
      { x: 20, y: 0 },
      { x: 19, y: 0.9 },
      { x: 0, y: 1 },
    ];
    expect(pocketInradius(lineSegs(poly), poly)).toBe(0.45);
  });

  test("1x1 square: grid 0.45 (true 0.5 — the incenter falls between samples)", () => {
    const poly: Pt[] = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ];
    expect(pocketInradius(lineSegs(poly), poly)).toBe(0.45);
  });

  test("empty / degenerate poly returns null", () => {
    const poly: Pt[] = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ];
    expect(pocketInradius(lineSegs(poly), [])).toBeNull();
    expect(pocketInradius([], [])).toBeNull();
  });
});

describe("distToClassSegs (exact arc distance)", () => {
  // Quarter arc, centre (0,0), r 1, a0 0 -> a1 90 (CCW).
  const arc: ClassSeg[] = [{ kind: "arc", c: { x: 0, y: 0 }, r: 1, a0: 0, a1: 90 }];

  test("point on the arc: distance 0 (radial foot inside the sweep)", () => {
    expect(distToClassSegs(0.7071, 0.7071, arc)).toBeCloseTo(0, 3);
  });

  test("point on the sweep ray outside: radial distance", () => {
    expect(distToClassSegs(2, 0, arc)).toBeCloseTo(1, 9);
  });

  test("point outside the sweep: nearer endpoint, not the radial foot", () => {
    // (0,-2): the radial foot would read |2-1| = 1, but the angle
    // -90 is outside the 0..90 sweep, so the distance is to the
    // endpoint (1,0): sqrt(1+4) = 2.236.
    expect(distToClassSegs(0, -2, arc)).toBeCloseTo(2.23607, 4);
  });

  test("circle: circumference distance", () => {
    const circ: ClassSeg[] = [{ kind: "circle", c: { x: 0, y: 0 }, r: 2 }];
    expect(distToClassSegs(5, 0, circ)).toBeCloseTo(3, 9);
    expect(distToClassSegs(0, 0, circ)).toBeCloseTo(2, 9);
  });
});

describe("mergeLayerEstimate inradius_mm fold", () => {
  test("min-fold: the tightest loop governs", () => {
    const e0: LayerEstimate = { area_mm2: 10, inradius_mm: 0.6 };
    mergeLayerEstimate(e0, { area_mm2: 5, inradius_mm: 0.45 });
    expect(e0.inradius_mm).toBe(0.45);
    expect(e0.area_mm2).toBe(15);
  });

  test("one-sided: the field survives the merge", () => {
    const e0: LayerEstimate = { area_mm2: 10 };
    mergeLayerEstimate(e0, { area_mm2: 5, inradius_mm: 0.45 });
    expect(e0.inradius_mm).toBe(0.45);
    const e1: LayerEstimate = { area_mm2: 10, inradius_mm: 0.6 };
    mergeLayerEstimate(e1, { area_mm2: 5 });
    expect(e1.inradius_mm).toBe(0.6);
  });
});
