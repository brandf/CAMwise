// Tangent golden-section recompute (v426tangentfacesegrecompute).
//
// Census (brief §0): the classifier island sequence runs
// islandWallGapTangentFaceArcMm's full coarse+golden search
// twice identically (FaceMm tangent fallback + ArcMm), plus
// SecondArc's single-candidate tangent search whose candidate
// the full search already evaluated and discarded. Each
// candidate is ~63+ distToClassSegs queries over all island
// items. The memo must return byte-identical face/arc/second
// results for every input, hostile and mutated included.
//
// Run: bun test lib/pipeline/tangent_faceseg_recompute.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import {
  islandWallGapMm,
  islandWallGapFaceMm,
  islandWallGapArcMm,
  islandWallGapSecondArcMm,
} from "./classify.ts";
import type { ClassSeg } from "../geometry/index.ts";

const gon = (n: number, r: number, cx = 0, cy = 0): ClassSeg[] => {
  const pts = Array.from({ length: n }, (_, i) => {
    const a = (i / n) * 2 * Math.PI;
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
  });
  return pts.map((p, i) => ({ kind: "line" as const, p1: p, p2: pts[(i + 1) % n]! }));
};
const arcRing = (n: number, r: number, cx = 0, cy = 0): ClassSeg[] =>
  Array.from({ length: n }, (_, i) => ({
    kind: "arc" as const, c: { x: cx, y: cy }, r,
    a0: (i / n) * 360, a1: ((i + 1) / n) * 360,
  }));
const rect = (x0: number, y0: number, x1: number, y1: number): ClassSeg[] => {
  const p = [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
  return p.map((a, i) => ({ kind: "line" as const, p1: a, p2: p[(i + 1) % 4]! }));
};
const polyRing = (n: number, r: number): ClassSeg[] => [{
  kind: "poly" as const,
  pts: Array.from({ length: n + 1 }, (_, i) => {
    const a = (i / n) * 2 * Math.PI;
    return { x: r * Math.cos(a), y: r * Math.sin(a) };
  }),
}];
// Classifier order: face, secondArc, arc, then repeats.
const seq = (o: ClassSeg[], i: ClassSeg[]) => ({
  gap: islandWallGapMm(o, i),
  face: islandWallGapFaceMm(o, i),
  secondArc: islandWallGapSecondArcMm(o, i),
  arc: islandWallGapArcMm(o, i),
  face2: islandWallGapFaceMm(o, i),
  arc2: islandWallGapArcMm(o, i),
});
const clone = (s: ClassSeg[]): ClassSeg[] =>
  JSON.parse(JSON.stringify(s)) as ClassSeg[];

describe("tangent faceseg recompute pins (base-measured)", () => {
  test("arcs24 x gon64: face/second/arc exact, repeats identical", () => {
    expect(seq(arcRing(24, 60), gon(64, 40))).toEqual({
      gap: 19.999999999999993,
      face: [-32.502744368873586, 50.44374697117231, -34.16568359347868, 49.33260650513311],
      secondArc: { gap: 19.999999999999996, face: [53.3866725977273, 27.4018829452115, 52.44387912407531, 29.165725473908214], clip: null },
      arc: [0, 0, 60, 120, 15],
      face2: [-32.502744368873586, 50.44374697117231, -34.16568359347868, 49.33260650513311],
      arc2: [0, 0, 60, 120, 15],
    });
  });
  test("arcs24 x gon64 offset: arc null (end margin), second tied arc", () => {
    expect(seq(arcRing(24, 60), gon(64, 40, 5, 0))).toEqual({
      gap: 15,
      face: [60.0000000000086, -0.9999999994841761, 59.9999999999914, 1.0000000005158238],
      secondArc: { gap: 15, face: [59.99999999728741, -1.0000001627552106, 60.00000000271259, 0.9999998372447894], clip: null },
      arc: null,
      face2: [60.0000000000086, -0.9999999994841761, 59.9999999999914, 1.0000000005158238],
      arc2: null,
    });
  });
  test("arcs12 x arcs12 exact", () => {
    const s = seq(arcRing(12, 60), arcRing(12, 40));
    expect(s.gap).toBe(19.999999999999993);
    expect(s.face).toEqual([59.617217874648674, 6.840126671829284, 59.35616549020857, 8.823016394576905]);
    expect(s.secondArc).toEqual({ gap: 19.999999999999993, face: [44.47543666389301, 40.28567404867444, 43.10825205984726, 41.74540219407011], clip: null });
    expect(s.arc).toEqual([0, 0, 60, 0, 30]);
    expect(s.face2).toEqual(s.face);
    expect(s.arc2).toEqual(s.arc);
  });
  test("poly48 x gon64 exact (poly-edge candidates)", () => {
    const s = seq(polyRing(48, 60), gon(64, 40));
    expect(s.gap).toBe(19.871535394316204);
    expect(s.face).toEqual([-32.43137325795906, 50.33693255528981, -34.094312482564156, 49.22579208925061]);
    expect(s.secondArc).toBeNull();
    expect(s.arc).toBeNull();
    expect(s.face2).toEqual(s.face);
  });
  test("circle host x gon64 exact (single candidate, whole arc)", () => {
    const s = seq([{ kind: "circle", c: { x: 0, y: 0 }, r: 60 }], gon(64, 40));
    expect(s.face).toEqual([60.0000000000086, -0.9999999994841761, 59.9999999999914, 1.0000000005158238]);
    expect(s.arc).toEqual([0, 0, 60, 0, 360]);
    expect(s.secondArc).toBeNull();
    expect(s.face2).toEqual(s.face);
    expect(s.arc2).toEqual(s.arc);
  });
  test("small arcs8 x rect exact (below memo threshold, verbatim)", () => {
    const s = seq(arcRing(8, 60), rect(-20, -20, 20, 20));
    expect(s.gap).toBe(31.715728752538094);
    expect(s.face).toEqual([43.1335136523794, 41.7193000900063, 41.71930009000631, 43.13351365237939]);
    expect(s.secondArc).toEqual({ gap: 31.715728752538094, face: [43.1335136523794, 41.7193000900063, 41.71930009000631, 43.13351365237939], clip: null });
    expect(s.arc).toBeNull();
  });
  test("rect x rect: line attains, tangent never engages", () => {
    const s = seq(rect(-60, -60, 60, 60), rect(-20, -20, 20, 20));
    expect(s).toEqual({
      gap: 40, face: [-60, -60, 60, -60], secondArc: null, arc: null,
      face2: [-60, -60, 60, -60], arc2: null,
    });
  });
  test("mixed line+arc: line proving, arc second channel", () => {
    const outer: ClassSeg[] = [...rect(-60, -60, 60, 60).slice(0, 3),
      { kind: "arc", c: { x: 0, y: 0 }, r: 60, a0: 180, a1: 270 }];
    const s = seq(outer, gon(32, 40));
    expect(s.face).toEqual([-60, -60, 60, -60]);
    expect(s.secondArc).toEqual({ gap: 19.999999999999993, face: [-60.0000000000086, 0.99999999948418, -59.9999999999914, -1.00000000051582], clip: null });
    expect(s.arc).toBeNull();
  });
});

describe("tangent faceseg recompute hostile", () => {
  test("empty / NaN / Inf / neg-r / huge / degenerate", () => {
    expect(islandWallGapMm([], gon(8, 10))).toBe(Infinity);
    expect(islandWallGapFaceMm([], gon(8, 10))).toBeNull();
    expect(islandWallGapFaceMm(arcRing(8, 60), [])).toBeNull();
    expect(islandWallGapArcMm(arcRing(8, 60), [])).toBeNull();
    const nanOuter: ClassSeg[] = [{ kind: "arc", c: { x: NaN, y: 0 }, r: 60, a0: 0, a1: 90 }];
    expect(Number.isNaN(islandWallGapMm(nanOuter, rect(-5, -5, 5, 5)))).toBe(true);
    expect(islandWallGapFaceMm(nanOuter, rect(-5, -5, 5, 5))).toBeNull();
    expect(islandWallGapFaceMm(nanOuter, rect(-5, -5, 5, 5))).toBeNull();
    const negR: ClassSeg[] = [{ kind: "circle", c: { x: 0, y: 0 }, r: -60 }];
    expect(islandWallGapMm(negR, rect(-5, -5, 5, 5))).toBe(52.930153008671816);
    expect(islandWallGapFaceMm(negR, rect(-5, -5, 5, 5))).toBeNull();
    expect(islandWallGapArcMm(negR, rect(-5, -5, 5, 5))).toBeNull();
    const huge: ClassSeg[] = [{ kind: "arc", c: { x: 0, y: 0 }, r: 1e5, a0: 0, a1: 0.01 }];
    expect(islandWallGapMm(huge, rect(-5, -5, 5, 5))).toBe(99994.99925237415);
    expect(islandWallGapFaceMm(huge, rect(-5, -5, 5, 5))).toBeNull();
    const infIsl: ClassSeg[] = [{ kind: "line", p1: { x: Infinity, y: 0 }, p2: { x: 0, y: 0 } }];
    expect(Number.isNaN(islandWallGapMm([{ kind: "circle", c: { x: 0, y: 0 }, r: 60 }], infIsl))).toBe(true);
    expect(islandWallGapFaceMm([{ kind: "circle", c: { x: 0, y: 0 }, r: 60 }], infIsl)).toBeNull();
    const nanIsl: ClassSeg[] = [{ kind: "circle", c: { x: NaN, y: 0 }, r: 10 }];
    expect(islandWallGapFaceMm([{ kind: "circle", c: { x: 0, y: 0 }, r: 60 }], nanIsl)).toBeNull();
    expect(islandWallGapFaceMm([{ kind: "poly", pts: [{ x: 0, y: 0 }] }], rect(-5, -5, 5, 5))).toBeNull();
    const dup: ClassSeg[] = [{ kind: "poly", pts: [
      { x: 60, y: 0 }, { x: 0, y: 60 }, { x: -60, y: 0 }, { x: 0, y: -60 }, { x: 60, y: 0 }] }];
    expect(islandWallGapFaceMm(dup, rect(-20, -20, 20, 20)))
      .toEqual([30.707106922071432, 29.292893077928568, 29.29289335969834, 30.70710664030166]);
    expect(islandWallGapFaceMm(dup, rect(-20, -20, 20, 20)))
      .toEqual([30.707106922071432, 29.292893077928568, 29.29289335969834, 30.70710664030166]);
  });
});

describe("tangent faceseg recompute cross-shift + mutation", () => {
  test("translated 1e6 / reversed / scaled / swapped = fresh clone", () => {
    const outer = arcRing(24, 60, 1e6, -1e6);
    const isl = gon(64, 40, 1e6, -1e6);
    expect(seq(outer, isl)).toEqual(seq(clone(outer), clone(isl)));
    const revO = arcRing(24, 60).reverse();
    const revI = gon(64, 40).reverse();
    expect(seq(revO, revI)).toEqual(seq(clone(revO), clone(revI)));
    const bigO = arcRing(24, 120);
    const bigI = gon(64, 80);
    const s = seq(bigO, bigI);
    expect(s).toEqual(seq(clone(bigO), clone(bigI)));
    expect(s.gap).toBeCloseTo(40, 9);
    const swO = gon(64, 60);
    const swI = arcRing(24, 40);
    expect(seq(swO, swI)).toEqual(seq(clone(swO), clone(swI)));
  }, 60000);
  test("mutation between repeats misses; restore hits pin; returned-object mutation safe", () => {
    const outer = arcRing(24, 60);
    const isl = gon(64, 40);
    const before = seq(outer, isl);
    // Interleave a different island on the same outer.
    const other = seq(outer, gon(64, 30, 5, 0));
    expect(other).toEqual(seq(clone(outer), gon(64, 30, 5, 0)));
    expect(seq(outer, isl)).toEqual(before);
    // Mutate an island coordinate: must equal fresh mutated clone.
    const seg0 = isl[0]!;
    if (seg0.kind !== "line") throw new Error("shape");
    const origX = seg0.p1.x;
    seg0.p1.x = origX + 3;
    expect(seq(outer, isl)).toEqual(seq(clone(outer), clone(isl)));
    seg0.p1.x = origX;
    expect(seq(outer, isl)).toEqual(before);
    // Push a segment, then pop it back.
    isl.push({ kind: "circle", c: { x: 55, y: 0 }, r: 2 });
    expect(seq(outer, isl)).toEqual(seq(clone(outer), clone(isl)));
    isl.pop();
    expect(seq(outer, isl)).toEqual(before);
    // Mutate an outer arc radius, then restore.
    const arc0 = outer[0]!;
    if (arc0.kind !== "arc") throw new Error("shape");
    arc0.r = 55;
    expect(seq(outer, isl)).toEqual(seq(clone(outer), clone(isl)));
    arc0.r = 60;
    expect(seq(outer, isl)).toEqual(before);
    // Mutating a returned face must not corrupt later results.
    const face = islandWallGapFaceMm(outer, isl)!;
    face[0] = 99999;
    expect(islandWallGapFaceMm(outer, isl)).toEqual(before.face);
    const arc = islandWallGapArcMm(outer, isl)!;
    arc[0] = 99999;
    expect(islandWallGapArcMm(outer, isl)).toEqual(before.arc);
  }, 60000);
  test("source pin: tangentFaceSegMemo present in classify.ts", () => {
    const src = readFileSync(new URL("./classify.ts", import.meta.url), "utf8");
    expect(src.includes("tangentFaceSegMemo")).toBe(true);
  });
});
