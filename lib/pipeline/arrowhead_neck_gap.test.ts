// Pure-line reflex neck gap (v426arrowheadneck, arcneckpinch
// §4.3 residual): pocketNarrowestGap reads parallel line pairs
// only, so a pure-line reflex corner facing a non-parallel
// wall (arrowhead shaft, tapered dumbbell, triangular-notch
// hourglass) records the bbox-min width and prices even-split
// where the flown offset splits into lobes at neck/2.
// Reflex-to-line detection in arcneckpinch is gated
// arc-incident by design; line-only forms were left relying
// on parallel pairs.
//
// Census (battery_v426arrowheadneck_2026-12-10.log §0,
// ~/workspace/tmp-scratch/v426arrowheadneck/census.ts):
// tapered dumbbell neck 1/2/4/6, arrow shaft 4->8 and 2->8,
// triangular hourglass neck 2/4/8 all record gap 20
// (= bbox min, no loop_outlines record) on base while
// offsetLoopAll splits 1 -> 2 lobes just past neck/2;
// chevron records null. Controls (L/T/plus/step/U/C/stair/
// zigzag/arrow-solid/rect-notch) already record their true
// width via parallel pairs and must not move; uncuttable
// neck 0.2 stays 20 by design (< 1/3 mm, generator fills).
//
// Run: bun test lib/pipeline/arrowhead_neck_gap.test.ts
import { describe, test, expect } from "bun:test";
import { pocketNarrowestGap } from "./classify.ts";
import { offsetLoopAll } from "../geometry/offset.ts";
import type { ClassSeg } from "../geometry/index.ts";

type P = [number, number];
const segs = (pts: P[]): ClassSeg[] =>
  pts.map((p, i) => {
    const q = pts[(i + 1) % pts.length]!;
    return {
      kind: "line" as const,
      p1: { x: p[0], y: p[1] },
      p2: { x: q[0], y: q[1] },
    };
  });
const poly = (pts: P[]) => pts.map((p) => ({ x: p[0], y: p[1] }));
const gap = (pts: P[]) => pocketNarrowestGap(segs(pts), poly(pts));
const lobes = (pts: P[], d: number) =>
  offsetLoopAll(
    {
      layer: "x",
      segs: segs(pts) as { kind: "line"; p1: { x: number; y: number }; p2: { x: number; y: number } }[],
      closed: true,
    },
    -d,
  ).length;

// Two 20x20 lobes joined by a tapered neck: width 2a at the
// left mouth, 2b at the right. Neck walls are non-parallel
// whenever a != b, so no parallel pair measures the neck.
const taper = (a: number, b: number): P[] => [
  [-30, -10], [-10, -10], [-10, -a], [10, -b], [10, -10], [30, -10],
  [30, 10], [10, 10], [10, b], [-10, a], [-10, 10], [-30, 10],
];
// Triangular notches top and bottom: neck = y2 - y1 between
// the two reflex notch tips; every neck wall is slanted.
const hourglass = (y1: number, y2: number): P[] => [
  [0, 0], [16, 0], [20, y1], [24, 0], [40, 0], [40, 20],
  [24, 20], [20, y2], [16, 20], [0, 20],
];

describe("arrowhead neck gap (pure-line reflex)", () => {
  test("tapered dumbbell records the narrow mouth, lobes split there", () => {
    for (const [a, b] of [[4, 0.5], [4, 1], [4, 2], [4, 3], [6, 1], [1, 4]] as const) {
      const pts = taper(a, b);
      const neck = 2 * Math.min(a, b);
      expect(lobes(pts, neck / 2 - 0.25)).toBe(1);
      expect(lobes(pts, neck / 2 + 0.5)).toBe(2);
      expect(gap(pts)).toBeCloseTo(neck, 9);
    }
  });

  test("arrowhead shaft widening from the lobe records the junction width", () => {
    // Shaft top wall horizontal, bottom wall slanted: width 4
    // at the lobe junction widening to 8 at the end cap.
    const pts: P[] = [[-20, -10], [0, -10], [0, -2], [20, -6], [20, 2], [0, 2], [0, 10], [-20, 10]];
    expect(lobes(pts, 1.5)).toBe(1);
    expect(lobes(pts, 2.5)).toBe(2);
    expect(gap(pts)).toBeCloseTo(4, 9);
    const pts2: P[] = [[-20, -10], [0, -10], [0, -1], [20, -6], [20, 2], [0, 2], [0, 10], [-20, 10]];
    expect(gap(pts2)).toBeCloseTo(3, 9);
  });

  test("triangular-notch hourglass records the tip-to-tip neck", () => {
    for (const [y1, y2] of [[9, 11], [8, 12], [6, 14]] as const) {
      const pts = hourglass(y1, y2);
      const neck = y2 - y1;
      expect(lobes(pts, neck / 2 - 0.25)).toBe(1);
      expect(lobes(pts, neck / 2 + 0.5)).toBe(2);
      expect(gap(pts)).toBeCloseTo(neck, 9);
    }
  });

  test("one triangular notch records the remaining width", () => {
    const pts: P[] = [[0, 0], [40, 0], [40, 20], [24, 20], [20, 12], [16, 20], [0, 20]];
    expect(gap(pts)).toBeCloseTo(12, 9);
  });

  test("chevron arrowhead records its arm thickness, not null", () => {
    const pts: P[] = [[0, 0], [30, 10], [0, 20], [8, 10]];
    // Reflex tip (8,10) to either outer edge: 220/sqrt(1000).
    expect(gap(pts)).toBeCloseTo(220 / Math.sqrt(1000), 9);
  });

  test("CW traversal records the same neck", () => {
    expect(gap([...taper(4, 1)].reverse())).toBeCloseTo(2, 9);
    expect(gap([...hourglass(8, 12)].reverse())).toBeCloseTo(4, 9);
  });

  test("controls already measured by parallel pairs do not move", () => {
    const controls: [P[], number][] = [
      [taper(1, 1), 2], // parallel dumbbell
      [[[0, 0], [30, 0], [30, 10], [10, 10], [10, 30], [0, 30]], 10], // L arm
      [[[-3, -20], [3, -20], [3, 0], [20, 0], [20, 10], [-20, 10], [-20, 0], [-3, 0]], 6], // T stem
      [[[0, 0], [40, 0], [40, 20], [20, 20], [20, 12], [0, 12]], 12], // step
      [[[0, 0], [30, 0], [30, 20], [24, 20], [24, 6], [6, 6], [6, 20], [0, 20]], 6], // U wall
      [[[0, 0], [30, 0], [30, 8], [8, 8], [8, 12], [30, 12], [30, 20], [0, 20]], 8], // C hook
      [[[0, -3], [20, -3], [20, -10], [35, 0], [20, 10], [20, 3], [0, 3]], 6], // arrow solid shaft
      [[[0, 0], [40, 0], [40, 8], [0, 8]], 8], // slot
      [[[0, 0], [40, 0], [40, 20], [0, 20]], 20], // rect
    ];
    for (const [pts, want] of controls) expect(gap(pts)).toBeCloseTo(want, 9);
    // Rect notch: remaining width, never the notch width.
    for (const [w, dep] of [[2, 4], [4, 4], [8, 10], [4, 16]] as const) {
      const pts: P[] = [[0, 0], [40, 0], [40, 20], [20 + w / 2, 20], [20 + w / 2, 20 - dep], [20 - w / 2, 20 - dep], [20 - w / 2, 20], [0, 20]];
      expect(gap(pts)).toBeCloseTo(20 - dep, 9);
    }
    expect(gap([[0, 0], [40, 0], [20, 20]])).toBeNull(); // triangle
  });

  test("uncuttable neck below 1/3 mm stays skipped", () => {
    const pts = hourglass(9.9, 10.1); // neck 0.2, lobes fly split
    expect(lobes(pts, 0.5)).toBe(2);
    expect(gap(pts)).toBeCloseTo(20, 9);
  });

  test("arc/poly outlines unmoved: reflex path is pure-line only", () => {
    // Same tapered outline but one seg carried as a poly
    // (spline form) or an arc: no line-reflex candidate may
    // fire; the parallel-pair result stands exactly.
    const pts = taper(4, 1);
    const asPoly = segs(pts);
    asPoly[2] = { kind: "poly", pts: [poly(pts)[2]!, poly(pts)[3]!] };
    expect(pocketNarrowestGap(asPoly, poly(pts))).toBe(2); // HEAD spline pieces measure the neck
    const asArc = segs(pts);
    asArc[2] = { kind: "arc", c: { x: 0, y: -2.5 }, r: 10, a0: 180, a1: 0 };
    expect(pocketNarrowestGap(asArc, poly(pts))).toBe(20);
  });

  test("hostile geometry invents no gap", () => {
    // Bowtie (zero signed area), NaN vertex, duplicate points.
    expect(gap([[0, 0], [20, 20], [20, 0], [0, 20]])).toBeNull();
    const nanPts: P[] = [[0, 0], [40, 0], [40, 20], [Number.NaN, 10], [0, 20]];
    expect(gap(nanPts)).toBe(40); // pre-existing parallel result, nothing invented
    const dup: P[] = [[-30, -10], [-10, -10], [-10, -10], [-10, -4], [10, -1], [10, -10], [30, -10], [30, 10], [10, 10], [10, 1], [-10, 4], [-10, 10], [-30, 10]];
    expect(gap(dup)).toBeCloseTo(2, 9);
    expect(pocketNarrowestGap([], [])).toBeNull();
  });

  test("cross-shift: repeated classify of the same outline is identical", () => {
    // State carried across runs: the gap is a pure function of
    // the outline segs; a stored record from a prior run and a
    // fresh classify agree bit-for-bit.
    const pts = taper(4, 1);
    const first = gap(pts);
    for (let i = 0; i < 3; i++) expect(gap(pts)).toBe(first);
    expect(first).toBeCloseTo(2, 9);
  });
});
