// v426sharedstepfillet M1 RED: the sharedStep sibling filter
// skips floor-filleted deeper siblings outright
// (childfilletexpand §4.4). Their layer outline is the V4.17
// fillet-expanded WALL outline — the outline the generator's
// stepDeeperRegions reads — not the floor poly, so a filleted
// sibling whose wall shares the proving face (floor edge inset
// filletRc from it) emits no shared_step_mm pair and the
// planner rescue refuses a finish the generator flies.
// sharedStepSiblingRegion resolves the region the classifier
// measures: fillet-less identity, filleted expanded, spline
// filleted null (skip, never admit unproven).
//
// Run: bun test lib/pipeline/shared_step_fillet.test.ts
import { describe, test, expect } from "bun:test";
import * as classify from "./classify.ts";
import type { ClassSeg } from "../geometry/index.ts";

type Region = { poly: { x: number; y: number }[]; innerPolys: { x: number; y: number }[][] };
const sharedStepSiblingRegion = (classify as Record<string, unknown>)[
  "sharedStepSiblingRegion"
] as
  | ((segs: ClassSeg[], poly: Region["poly"], innerPolys: Region["innerPolys"],
      filletRc: number | undefined | null) => Region | null)
  | undefined;
const islandSharedStepMm = classify.islandSharedStepMm;

const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg =>
  ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
const rectSegs = (x0: number, y0: number, x1: number, y1: number) => [
  line(x0, y0, x1, y0), line(x1, y0, x1, y1),
  line(x1, y1, x0, y1), line(x0, y1, x0, y0),
];
const rectPoly = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 },
];
// Host/island from planner_shared_step_record: proving face
// x=80, island wall gap 5.
const outer = rectSegs(20, 20, 80, 80);
const island = rectSegs(55, 40, 75, 60);

describe("sharedStepSiblingRegion: filleted sibling measured on wall outline", () => {
  test("helper exists", () => {
    expect(typeof sharedStepSiblingRegion).toBe("function");
  });

  test("filleted rect sibling: wall lands on face, full-face pair", () => {
    // Floor 82..142 x 18..82, filletRc 2 -> wall 80..144 x 16..84.
    const region = sharedStepSiblingRegion!(
      rectSegs(82, 18, 142, 82), rectPoly(82, 18, 142, 82), [], 2)!;
    expect(region).not.toBeNull();
    const xs = region.poly.map((p) => p.x);
    const ys = region.poly.map((p) => p.y);
    expect(Math.min(...xs)).toBeCloseTo(80, 9);
    expect(Math.max(...xs)).toBeCloseTo(144, 9);
    expect(Math.min(...ys)).toBeCloseTo(16, 9);
    expect(Math.max(...ys)).toBeCloseTo(84, 9);
    // Raw floor region shares no interval with the face.
    expect(islandSharedStepMm(outer, island, [
      { poly: rectPoly(82, 18, 142, 82), innerPolys: [] },
    ])).toBeNull();
    expect(islandSharedStepMm(outer, island, [region]))
      .toEqual([[80, 20, 80, 80, 19.9, 20]]);
  });

  test("filleted annular sibling: inner polys raw, extent stops at island", () => {
    const inner = [rectPoly(84, 40, 94, 60)];
    const region = sharedStepSiblingRegion!(
      rectSegs(82, 18, 142, 82), rectPoly(82, 18, 142, 82), inner, 2)!;
    expect(region.innerPolys).toBe(inner);
    expect(islandSharedStepMm(outer, island, [region]))
      .toEqual([[80, 20, 80, 80, 3.9, 20]]);
  });

  test("wall short of the face still emits nothing", () => {
    // Floor inset 4, filletRc 2 -> wall at x=82, no shared interval.
    const region = sharedStepSiblingRegion!(
      rectSegs(84, 18, 144, 82), rectPoly(84, 18, 144, 82), [], 2)!;
    expect(islandSharedStepMm(outer, island, [region])).toBeNull();
  });

  test("circle sibling expands by radius", () => {
    const poly = rectPoly(85, 45, 95, 55);
    const region = sharedStepSiblingRegion!(
      [{ kind: "circle", c: { x: 90, y: 50 }, r: 5 }],
      [{ x: 95, y: 50 }, { x: 90, y: 55 }, { x: 85, y: 50 }, { x: 90, y: 45 }],
      [], 2)!;
    expect(region).not.toBeNull();
    for (const p of region.poly) {
      expect(Math.hypot(p.x - 90, p.y - 50)).toBeCloseTo(7, 9);
    }
    expect(poly.length).toBe(4);
  });

  test("fillet-less identity: same refs", () => {
    const poly = rectPoly(80, 20, 140, 80);
    const inner = [rectPoly(84, 40, 94, 60)];
    for (const rc of [undefined, null]) {
      const region = sharedStepSiblingRegion!(
        rectSegs(80, 20, 140, 80), poly, inner, rc)!;
      expect(region.poly).toBe(poly);
      expect(region.innerPolys).toBe(inner);
    }
  });

  test("hostile radius 0/negative/NaN/Infinity: raw identity, never invented", () => {
    const poly = rectPoly(82, 18, 142, 82);
    for (const rc of [0, -2, NaN, Infinity, -Infinity]) {
      const region = sharedStepSiblingRegion!(
        rectSegs(82, 18, 142, 82), poly, [], rc)!;
      expect(region.poly).toBe(poly);
    }
  });

  test("spline filleted sibling: null (skip as today)", () => {
    const segs: ClassSeg[] = [
      { kind: "poly", pts: rectPoly(82, 18, 142, 82) },
    ];
    expect(sharedStepSiblingRegion!(
      segs, rectPoly(82, 18, 142, 82), [], 2)).toBeNull();
    // Spline fillet-less sibling still measures raw.
    const poly = rectPoly(80, 20, 140, 80);
    expect(sharedStepSiblingRegion!(segs, poly, [], undefined)!.poly).toBe(poly);
  });

  test("cross-shift: translated form shifts pair, extent invariant", () => {
    const dx = 100, dy = -40;
    const shiftSegs = (segs: ClassSeg[]) => segs.map((s) =>
      s.kind === "line"
        ? line(s.p1.x + dx, s.p1.y + dy, s.p2.x + dx, s.p2.y + dy)
        : s);
    const region = sharedStepSiblingRegion!(
      shiftSegs(rectSegs(82, 18, 142, 82)),
      rectPoly(82 + dx, 18 + dy, 142 + dx, 82 + dy), [], 2)!;
    expect(islandSharedStepMm(
      shiftSegs(outer), shiftSegs(island), [region],
    )).toEqual([[180, -20, 180, 40, 19.9, 20]]);
  });
});
