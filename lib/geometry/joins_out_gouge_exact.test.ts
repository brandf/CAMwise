import { describe, expect, test } from "bun:test";
import { contourFactors, type ClassSeg } from "./segments.ts";
import { distToLoop, distToLoopExact, offsetLoopRaw } from "./offset.ts";
import { loopPoints, segReverse, type Loop, type Seg } from "./loops.ts";

// Outward line-line join gouge guard on true segments
// (v426joinsoutgougeexact): roundJoinsOut (farjoinland)
// measured its per-junction clearance against the chorded
// boundary (guardChords), the one join-gouge site
// roundjoingougeexact did not touch (generator outward +
// kinkJoinWindowsOut exact there; inward/swing already
// exact). A bay wall r600 arc concave toward the junction
// vertex, midpoint mid-chord (sagitta 0.397), reads closer
// than it is, so dMaxOut understates the exact guard
// threshold ((10+g)+0.05)/2 and the estimator prices the
// miter excess in a band where the exact generator guard
// admits the join arc. Shape: line-line V=(0,0) turn
// +20deg, wall midpoint Q at 10+g from V along the join
// mid-sample direction -80deg, span -73.75..-86.25deg.
describe("roundJoinsOut exact gouge (v426joinsoutgougeexact)", () => {
  const D2R = Math.PI / 180;
  function bay(g: number, dx = 0, dy = 0) {
    const u = { x: Math.cos(-80 * D2R), y: Math.sin(-80 * D2R) };
    const Q = { x: (10 + g) * u.x, y: (10 + g) * u.y };
    const C = { x: Q.x - 600 * u.x, y: Q.y - 600 * u.y };
    const A = { x: C.x + 600 * Math.cos(-73.75 * D2R), y: C.y + 600 * Math.sin(-73.75 * D2R) };
    const B = { x: C.x + 600 * Math.cos(-86.25 * D2R), y: C.y + 600 * Math.sin(-86.25 * D2R) };
    const top = { x: 29 * Math.cos(20 * D2R), y: 29 * Math.sin(20 * D2R) };
    const line = (x1: number, y1: number, x2: number, y2: number): Seg =>
      ({ kind: "line", p1: { x: x1 + dx, y: y1 + dy }, p2: { x: x2 + dx, y: y2 + dy } });
    const loop: Loop = {
      layer: "", closed: true,
      segs: [
        line(-50, 0, 0, 0),
        line(0, 0, top.x, top.y),
        line(top.x, top.y, -90, top.y),
        line(-90, top.y, -90, -60),
        line(-90, -60, 90, -60),
        line(90, -60, 90, A.y),
        line(90, A.y, A.x, A.y),
        { kind: "arc", c: { x: C.x + dx, y: C.y + dy }, r: 600, a0: -73.75 * D2R, a1: -86.25 * D2R, ccw: false },
        line(B.x, B.y, -50, B.y),
        line(-50, B.y, -50, 0),
      ],
    };
    const cs: ClassSeg[] = loop.segs.map((s) =>
      s.kind === "line"
        ? { kind: "line" as const, p1: s.p1, p2: s.p2 }
        : { kind: "arc" as const, c: s.c, r: s.r, a0: -86.25, a1: -73.75 },
    );
    return { loop, cs, u };
  }
  const dMax20 = (cs: ClassSeg[]) =>
    contourFactors(cs).roundJoinsOut.find(([theta]) => Math.abs(theta - 20 * D2R) < 1e-9)?.[1];
  const kinds = (segs: Seg[] | null) => segs?.map((s) => s.kind[0]).join("");
  const joinAtV = (segs: Seg[] | null, dx = 0, dy = 0) =>
    segs?.some((s) => s.kind === "arc" && Math.abs(s.r - 5) < 1e-9 && Math.hypot(s.c.x - dx, s.c.y - dy) < 1e-9);

  test("headline g=0.2: dMax at exact threshold ~5.125, generator join emits at d=5", () => {
    const { loop, cs, u } = bay(0.2);
    const p = { x: 5 * u.x, y: 5 * u.y };
    expect(distToLoop(p, loopPoints(loop))).toBeCloseTo(4.803, 2);
    expect(distToLoopExact(p, loop)).toBeCloseTo(5.0, 3);
    expect(dMax20(cs)).toBeCloseTo(5.125, 1);
    const raw = offsetLoopRaw(loop, 5);
    expect(joinAtV(raw)).toBe(true);
    expect(kinds(raw)).toBe("lalalalalalalaaall");
  });

  test("hostile g=-0.2: wall truly too close, join still refused, dMax ~4.925", () => {
    const { loop, cs, u } = bay(-0.2);
    const p = { x: 5 * u.x, y: 5 * u.y };
    expect(distToLoopExact(p, loop)).toBeCloseTo(4.8, 3);
    expect(dMax20(cs)).toBeCloseTo(4.925, 1);
    const raw = offsetLoopRaw(loop, 5);
    expect(joinAtV(raw)).toBe(false);
    expect(kinds(raw)).toBe("llalalalalalaaall");
  });

  test("control g=1.0: dMax ~5.525, join emits; g=0 exact-clearing dMax ~5.025", () => {
    expect(dMax20(bay(1.0).cs)).toBeCloseTo(5.525, 1);
    expect(joinAtV(offsetLoopRaw(bay(1.0).loop, 5))).toBe(true);
    expect(dMax20(bay(0).cs)).toBeCloseTo(5.025, 1);
  });

  test("cross-shift: translated and CW copies read the same dMax and raw form", () => {
    const moved = bay(0.2, 1000, -500);
    expect(dMax20(moved.cs)).toBeCloseTo(5.125, 1);
    expect(kinds(offsetLoopRaw(moved.loop, 5))).toBe("lalalalalalalaaall");
    expect(joinAtV(offsetLoopRaw(moved.loop, 5), 1000, -500)).toBe(true);
    const { loop, cs } = bay(0.2);
    const cwLoop: Loop = { ...loop, segs: [...loop.segs].reverse().map(segReverse) };
    expect(kinds(offsetLoopRaw(cwLoop, 5))).toBe("lalalalalalalaaall");
    const cwCs: ClassSeg[] = [...cs].reverse().map((s) =>
      s.kind === "line" ? { kind: "line" as const, p1: s.p2, p2: s.p1 } : s,
    );
    expect(dMax20(cwCs)).toBeCloseTo(5.125, 1);
  });

  test("controls/hostile: line-wall step and rect unchanged, degenerate offsets safe", () => {
    const loop = (pts: [number, number][]): ClassSeg[] =>
      pts.map(([x, y], i) => {
        const [nx, ny] = pts[(i + 1) % pts.length]!;
        return { kind: "line" as const, p1: { x, y }, p2: { x: nx, y: ny } };
      });
    // Farjoinland step land g2: line wall, chord == exact.
    const step = contourFactors(loop([[0, 0], [85, 0], [85, 38], [60, 38], [60, 40], [0, 40]])).roundJoinsOut;
    expect(step.length).toBe(1);
    expect(step[0]![1]).toBeCloseTo(2.05, 2);
    expect(contourFactors(loop([[0, 0], [85, 0], [85, 40], [0, 40]])).roundJoinsOut).toEqual([]);
    const { loop: bayLoop } = bay(0.2);
    expect(offsetLoopRaw(bayLoop, 0)).not.toBeNull();
    expect(offsetLoopRaw(bayLoop, Number.NaN)).toBeNull();
    expect(offsetLoopRaw(bayLoop, Number.POSITIVE_INFINITY)).toBeNull();
  });
});
