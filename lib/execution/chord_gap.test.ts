// v426chordgap — sibling chord gaps (channelsliver §4.2 via
// contourcoincid §4.3): chordBoundaryGap + ringLedgeGap chord
// arcs at 2deg, so the measured gap is the chord's gap, not the
// arc's. Sagitta R(1-cos1deg) (0.0152 at R100, 0.0609 at R400)
// shifts the tangency decision at toolR-0.01: an arc bulging
// toward the ledge/wall reads clear when it is inside the tool
// disc (unsafe keep / forward-flat chord = gouge class; the
// sampled-pt bbox pre-filter even returns Infinity), and the
// concave side reads inside when it is clear (safe run dropped /
// backward flat). Census on f5114154: bulge R100 true 3.15738
// (< 3.165) -> Infinity keep; concave R100 true 3.17132 -> 3.157
// drop; boundary replica true 3.15738 -> 3.173 safe.
//
// Forms: arc centre origin, span -9deg..11deg so 2deg samples
// land on odd degrees and the +x apex sits mid-chord.
// Run: bun test lib/execution/chord_gap.test.ts
import { describe, test, expect } from "bun:test";
import { ringLedgeGap, chordBoundaryGap } from "./toolpaths.ts";
import type { Loop, Seg } from "../geometry/index.ts";

const D = Math.PI / 180;
const TOOL_R = 3.175; // EM6.35
const THR = TOOL_R - 0.01;
const sag = (R: number) => R * (1 - Math.cos(D));
const arc = (R: number): Seg[] => [
  { kind: "arc", c: { x: 0, y: 0 }, r: R, a0: -9 * D, a1: 11 * D, ccw: true },
];
const wall = (R: number): Loop => ({ layer: "x", segs: arc(R), closed: false });

describe("ringLedgeGap exact arc distance", () => {
  test("bulge toward ledge inside disc reads inside, not Infinity", () => {
    for (const R of [25, 100, 400]) {
      const trueGap = THR - sag(R) / 2;
      const gap = ringLedgeGap(arc(R), [{ x0: R + trueGap, y0: -5, x1: R + trueGap + 10, y1: 5 }], TOOL_R);
      expect(gap).toBeCloseTo(trueGap, 6);
      expect(gap).toBeLessThan(THR);
    }
  });

  test("bulge finite band measures true gap, not true+sagitta", () => {
    const R = 100, trueGap = THR - 2 * sag(R);
    const gap = ringLedgeGap(arc(R), [{ x0: R + trueGap, y0: -5, x1: R + trueGap + 10, y1: 5 }], TOOL_R);
    expect(gap).toBeCloseTo(trueGap, 6);
  });

  test("concave side clear of disc reads clear", () => {
    for (const R of [100, 400]) {
      const nominal = THR + sag(R) / 2;
      const trueGap = R - Math.sqrt((R - nominal) ** 2 + 0.25);
      const gap = ringLedgeGap(arc(R), [{ x0: R - nominal - 10, y0: -0.5, x1: R - nominal, y1: 0.5 }], TOOL_R);
      expect(gap).toBeCloseTo(trueGap, 6);
      expect(gap).toBeGreaterThanOrEqual(THR);
    }
  });

  test("cw arc bulge same exact gap", () => {
    const R = 100, trueGap = THR - sag(R) / 2;
    const cw: Seg[] = [{ kind: "arc", c: { x: 0, y: 0 }, r: R, a0: 11 * D, a1: -9 * D, ccw: false }];
    const gap = ringLedgeGap(cw, [{ x0: R + trueGap, y0: -5, x1: R + trueGap + 10, y1: 5 }], TOOL_R);
    expect(gap).toBeCloseTo(trueGap, 6);
    expect(gap).toBeLessThan(THR);
  });

  test("controls: line exact, entering/inside zero, far clear, full circle", () => {
    expect(ringLedgeGap(
      [{ kind: "line", p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } }],
      [{ x0: 4, y0: 3.16, x1: 6, y1: 5 }], TOOL_R)).toBeCloseTo(3.16, 9);
    expect(ringLedgeGap(arc(100), [{ x0: 99, y0: -5, x1: 110, y1: 5 }], TOOL_R)).toBe(0);
    expect(ringLedgeGap(arc(100), [{ x0: 80, y0: -20, x1: 120, y1: 20 }], TOOL_R)).toBe(0);
    expect(ringLedgeGap(arc(100), [{ x0: 200, y0: -5, x1: 210, y1: 5 }], TOOL_R))
      .toBeGreaterThanOrEqual(THR);
    const full: Seg[] = [{ kind: "arc", c: { x: 0, y: 0 }, r: 100, a0: 0, a1: 0, ccw: true }];
    expect(ringLedgeGap(full, [{ x0: 103.16, y0: -5, x1: 120, y1: 5 }], TOOL_R))
      .toBeCloseTo(3.16, 6);
    // hostile/degenerate: empty inputs stay clear, NaN never keeps
    expect(ringLedgeGap([], [{ x0: 0, y0: 0, x1: 1, y1: 1 }], TOOL_R)).toBe(Infinity);
    expect(ringLedgeGap(arc(100), [], TOOL_R)).toBe(Infinity);
    const nan: Seg[] = [{ kind: "arc", c: { x: 0, y: 0 }, r: NaN, a0: 0, a1: 1, ccw: true }];
    expect(ringLedgeGap(nan, [{ x0: 10, y0: -5, x1: 20, y1: 5 }], TOOL_R) >= THR).toBe(false);
  });
});

describe("chordBoundaryGap exact arc distance", () => {
  test("wall bulging toward chord inside disc reads inside", () => {
    for (const R of [25, 100, 400]) {
      const trueGap = THR - sag(R) / 2;
      const gap = chordBoundaryGap({ x: R + trueGap, y: -5 }, { x: R + trueGap, y: 5 }, wall(R));
      expect(gap).toBeCloseTo(trueGap, 6);
      expect(gap).toBeLessThan(THR);
    }
  });

  test("concave wall clear of disc reads clear", () => {
    for (const R of [100, 400]) {
      const nominal = THR + sag(R) / 2;
      const trueGap = R - Math.sqrt((R - nominal) ** 2 + 0.25);
      const gap = chordBoundaryGap({ x: R - nominal, y: -0.5 }, { x: R - nominal, y: 0.5 }, wall(R));
      expect(gap).toBeCloseTo(trueGap, 6);
      expect(gap).toBeGreaterThanOrEqual(THR);
    }
  });

  test("controls: crossing zero, line wall exact, far clear", () => {
    expect(chordBoundaryGap({ x: 90, y: 0 }, { x: 110, y: 0 }, wall(100))).toBe(0);
    const rect: Loop = {
      layer: "x", closed: true,
      segs: [
        { kind: "line", p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 } },
        { kind: "line", p1: { x: 50, y: 0 }, p2: { x: 50, y: 50 } },
        { kind: "line", p1: { x: 50, y: 50 }, p2: { x: 0, y: 50 } },
        { kind: "line", p1: { x: 0, y: 50 }, p2: { x: 0, y: 0 } },
      ],
    };
    expect(chordBoundaryGap({ x: 10, y: 3.16 }, { x: 40, y: 3.16 }, rect)).toBeCloseTo(3.16, 9);
    expect(chordBoundaryGap({ x: 200, y: -5 }, { x: 200, y: 5 }, wall(100)))
      .toBeGreaterThanOrEqual(THR);
  });
});
