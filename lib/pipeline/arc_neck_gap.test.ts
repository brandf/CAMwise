// v426arcneckpinch: arc-necked wire pinch record.
//
// pocketNarrowestGap reads parallel LINE pairs only, so a wire
// whose neck is bounded by arcs carries no pinch record: the
// pocket / through-cut min_width fold stays at the bbox min
// dimension (or null), the planner sizes the tool from that
// lie, and the lobe-split tab record (tabbedlobesplit, whose
// emission reads this same gap) never fires — the estimator
// prices the tabbed bottom even-split while the generator
// distributes tabs over the flown lobes. Census (scratch
// census.ts, offsetLoopAll flown): discs r10 c±8 neck 12
// gap null, lobes 1 @wallOff<=6 -> 2 @7; hourglass notch r6
// neck 8 gap 20, lobes 2 @5; one-notch r9 neck 11 gap 20;
// annulus sector r12-20 neck 8 gap null; reflex-vertex-to-arc
// neck 8 gap 20. Parallel-line dumbbell control: neck 2
// gap 2. Neck at/above bbox min: no two-lobe split exists
// there (a split at wallOff d needs neck < 2d and a surviving
// lobe disc 2d <= bbox min, so neck < bbox min) — slot /
// stadium neck = bbox min vanish unsplit, S-web web 12 >
// bbox min 10 never splits and its bars already record 4.
import { describe, test, expect } from "bun:test";
import { pocketNarrowestGap } from "./classify.ts";
import { offsetLoopAll } from "../geometry/offset.ts";
import type { ClassSeg } from "../geometry/segments.ts";
import type { Pt, Seg } from "../geometry/loops.ts";

const D = Math.PI / 180;
type Shape = { cls: ClassSeg[]; geom: Seg[]; poly: Pt[] };

function linePart(s: Shape, a: [number, number], b: [number, number]) {
  s.cls.push({ kind: "line", p1: { x: a[0], y: a[1] }, p2: { x: b[0], y: b[1] } });
  s.geom.push({ kind: "line", p1: { x: a[0], y: a[1] }, p2: { x: b[0], y: b[1] } });
  s.poly.push({ x: a[0], y: a[1] });
}
// Arc in traversal order entry->exit (deg); ClassSeg stores the
// CCW span (angles may wrap / go negative, classifier form).
function arcPart(s: Shape, cx: number, cy: number, r: number, aIn: number, aOut: number, ccw: boolean) {
  s.cls.push(ccw
    ? { kind: "arc", c: { x: cx, y: cy }, r, a0: aIn, a1: aOut }
    : { kind: "arc", c: { x: cx, y: cy }, r, a0: aOut, a1: aIn });
  let sweep = ccw ? ((aOut - aIn) % 360 + 360) % 360 : -(((aIn - aOut) % 360 + 360) % 360);
  if (sweep === 0) sweep = ccw ? 360 : -360;
  s.geom.push({ kind: "arc", c: { x: cx, y: cy }, r, a0: aIn * D, a1: (aIn + sweep) * D, ccw });
  const steps = Math.max(4, Math.ceil(Math.abs(sweep) / 2));
  for (let i = 0; i < steps; i++) {
    const a = (aIn + (sweep * i) / steps) * D;
    s.poly.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  }
}
const blank = (): Shape => ({ cls: [], geom: [], poly: [] });
function lineShape(pts: [number, number][]): Shape {
  const s = blank();
  pts.forEach((a, i) => linePart(s, a, pts[(i + 1) % pts.length]!));
  return s;
}
function discs(half: number, r = 10): Shape {
  const s = blank();
  const top = Math.atan2(Math.sqrt(r * r - half * half), half) / D;
  arcPart(s, half, 0, r, 180 - top, 180 + top, false);
  arcPart(s, -half, 0, r, 360 - top, top, false);
  return s;
}
function hourglass(r: number, both = true): Shape {
  const s = blank();
  if (both) {
    linePart(s, [0, 0], [20 - r, 0]);
    arcPart(s, 20, 0, r, 180, 0, false);
    linePart(s, [20 + r, 0], [40, 0]);
  } else {
    linePart(s, [0, 0], [40, 0]);
  }
  linePart(s, [40, 0], [40, 20]);
  linePart(s, [40, 20], [20 + r, 20]);
  arcPart(s, 20, 20, r, 0, 180, false);
  linePart(s, [20 - r, 20], [0, 20]);
  linePart(s, [0, 20], [0, 0]);
  return s;
}
function gap(s: Shape): number | null {
  return pocketNarrowestGap(s.cls, s.poly);
}
function lobes(s: Shape, d: number): number {
  return offsetLoopAll({ layer: "", segs: s.geom, closed: true }, -d).length;
}

describe("arc-neck pinch record (v426arcneckpinch)", () => {
  test("overlapping discs: neck chord between reflex corners", () => {
    expect(gap(discs(8))).toBeCloseTo(12, 9);
    expect(gap(discs(6))).toBeCloseTo(16, 9);
    expect(gap(discs(9.9))).toBeCloseTo(2 * Math.sqrt(100 - 9.9 * 9.9), 9);
    expect(gap(discs(3))).toBeCloseTo(2 * Math.sqrt(91), 9);
  });
  test("hourglass concave arc walls (arc-arc)", () => {
    expect(gap(hourglass(6))).toBeCloseTo(8, 9);
    expect(gap(hourglass(9))).toBeCloseTo(2, 9);
    expect(gap(hourglass(2))).toBeCloseTo(16, 9);
  });
  test("one notch: arc wall to opposite line (arc-line)", () => {
    expect(gap(hourglass(9, false))).toBeCloseTo(11, 9);
    expect(gap(hourglass(6, false))).toBeCloseTo(14, 9);
  });
  test("annulus sector: concentric arc walls", () => {
    const s = blank();
    arcPart(s, 0, 0, 20, -60, 240, true);
    const a = 240 * D;
    linePart(s, [20 * Math.cos(a), 20 * Math.sin(a)], [12 * Math.cos(a), 12 * Math.sin(a)]);
    arcPart(s, 0, 0, 12, 240, -60, false);
    const b = -60 * D;
    linePart(s, [12 * Math.cos(b), 12 * Math.sin(b)], [20 * Math.cos(b), 20 * Math.sin(b)]);
    expect(gap(s)).toBeCloseTo(8, 9);
  });
  test("reflex vertex to arc wall", () => {
    const s = blank();
    linePart(s, [0, 0], [14, 0]);
    linePart(s, [14, 0], [20, 6]);
    linePart(s, [20, 6], [26, 0]);
    linePart(s, [26, 0], [40, 0]);
    linePart(s, [40, 0], [40, 20]);
    linePart(s, [40, 20], [26, 20]);
    arcPart(s, 20, 20, 6, 0, 180, false);
    linePart(s, [14, 20], [0, 20]);
    linePart(s, [0, 20], [0, 0]);
    expect(gap(s)).toBeCloseTo(8, 9);
  });
  test("CW winding hourglass records the same neck", () => {
    const s = hourglass(6);
    const cls: ClassSeg[] = [...s.cls].reverse().map((c) =>
      c.kind === "line" ? { kind: "line" as const, p1: c.p2, p2: c.p1 } : c);
    expect(pocketNarrowestGap(cls, [...s.poly].reverse())).toBeCloseTo(8, 9);
  });
  test("flown split pins: split iff neck < bbox min", () => {
    expect(lobes(discs(8), 5)).toBe(1);
    expect(lobes(discs(8), 7)).toBe(2); // wallOff > neck/2 = 6
    expect(lobes(hourglass(6), 3)).toBe(1);
    expect(lobes(hourglass(6), 5)).toBe(2); // wallOff > neck/2 = 4
  });
});

describe("arc-neck controls (unchanged forms)", () => {
  test("parallel-line dumbbell control", () => {
    const s = lineShape([[0,0],[20,0],[20,9],[28,9],[28,0],[48,0],[48,20],[28,20],[28,11],[20,11],[20,20],[0,20]]);
    expect(gap(s)).toBeCloseTo(2, 9);
  });
  test("neck exactly bbox min: slot and stadium record bbox min, never split", () => {
    expect(gap(lineShape([[0,0],[40,0],[40,8],[0,8]]))).toBeCloseTo(8, 9);
    const s = blank();
    linePart(s, [4, 0], [36, 0]);
    arcPart(s, 36, 4, 4, -90, 90, true);
    linePart(s, [36, 8], [4, 8]);
    arcPart(s, 4, 4, 4, 90, 270, true);
    expect(gap(s)).toBeCloseTo(8, 9);
    expect(lobes(s, 3)).toBe(1);
    expect(lobes(s, 5)).toBe(0); // vanishes, does not split
  });
  test("rounded rect and circle carry no pinch", () => {
    const s = blank();
    linePart(s, [6, 0], [34, 0]);
    arcPart(s, 34, 6, 6, -90, 0, true);
    linePart(s, [40, 6], [40, 14]);
    arcPart(s, 34, 14, 6, 0, 90, true);
    linePart(s, [34, 20], [6, 20]);
    arcPart(s, 6, 14, 6, 90, 180, true);
    linePart(s, [0, 14], [0, 6]);
    arcPart(s, 6, 6, 6, 180, 270, true);
    expect(gap(s)).toBeCloseTo(20, 9);
    const poly: Pt[] = [];
    for (let i = 0; i < 180; i++) { const a = i * 2 * D; poly.push({ x: 10 * Math.cos(a), y: 10 * Math.sin(a) }); }
    expect(pocketNarrowestGap([{ kind: "circle", c: { x: 0, y: 0 }, r: 10 }], poly)).toBeNull();
  });
  test("uncuttable arc neck (< 1/3) is a notch, not a passage", () => {
    expect(gap(hourglass(9.9))).toBeCloseTo(20, 9); // neck 0.2 skipped
  });
  test("neck above bbox min (S-web): bars record, web never splits", () => {
    const s = lineShape([[0,0],[30,0],[30,4],[21,4],[21,6],[30,6],[30,10],[0,10],[0,6],[9,6],[9,4],[0,4]]);
    expect(gap(s)).toBeCloseTo(4, 9);
    expect(lobes(s, 1)).toBe(1);
    expect(lobes(s, 4)).toBe(1);
  });
  test("L-shape and triangle unchanged", () => {
    expect(gap(lineShape([[0,0],[30,0],[30,10],[10,10],[10,30],[0,30]]))).toBeCloseTo(10, 9);
    expect(gap(lineShape([[0,0],[40,0],[20,10]]))).toBeNull();
  });
  test("hostile arc values never invent a gap", () => {
    const s = lineShape([[0,0],[40,0],[40,8],[0,8]]);
    const bogus: ClassSeg[] = [
      ...s.cls,
      { kind: "arc", c: { x: NaN, y: 0 }, r: 5, a0: 0, a1: 90 },
      { kind: "arc", c: { x: 20, y: 4 }, r: -3, a0: 0, a1: 90 },
      { kind: "arc", c: { x: 20, y: 1e9 }, r: 1e9, a0: -90, a1: -80 },
      { kind: "arc", c: { x: 20, y: 4 }, r: Infinity, a0: 0, a1: 90 },
    ];
    expect(pocketNarrowestGap(bogus, s.poly)).toBeCloseTo(8, 9);
  });
});
