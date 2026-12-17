import { describe, expect, test } from "bun:test";
import { contourFactors, type ClassSeg } from "./segments.ts";
import { offsetLoopRaw } from "./offset.ts";
import { segReverse, type Loop, type Seg } from "./loops.ts";

// Swing-arc exact minimum (v426swingarcgougeexact): the
// vanished-arc swing gouge guard sampled the swing arc at
// 5deg steps (generator offsetLoopRaw swing block;
// estimator swingArcGouges mirror), so a wall whose
// closest approach falls mid-sample reads farther than
// it is and a gouging swing passes — refusal direction
// only when exacted. Shape: rounded corner r=40,
// theta=90deg (swing sweep 270deg clockwise from 180deg,
// samples every exactly 5deg), spike vertex Q at Rq along
// the mid-sample direction 177.5deg, spike walls running
// outward +-50deg so Q is the nearest rest point; the
// rest of the boundary is far (>300mm excursions), so Q
// alone sets the guard. Exact threshold: refuse iff
// Rq - rho < R - 0.05 with rho = R - 40, i.e.
// R > (Rq + 40.05) / 2. Rq=109.95: exact dMax 75.000,
// base sampled dMax 75.024490 and at R=75.01 the base
// raw swing emits while the exact arc minimum
// 109.95 - 35.01 = 74.940 < thr 74.960 refuses.
describe("swing arc exact minimum (v426swingarcgougeexact)", () => {
  const D2R = Math.PI / 180;
  function spike(Rq: number, dx = 0, dy = 0) {
    const alpha = 177.5 * D2R;
    const Q = { x: Rq * Math.cos(alpha), y: Rq * Math.sin(alpha) };
    const Pa = { x: Q.x + 60 * Math.cos(127.5 * D2R), y: Q.y + 60 * Math.sin(127.5 * D2R) };
    const Pb = { x: Q.x + 60 * Math.cos(227.5 * D2R), y: Q.y + 60 * Math.sin(227.5 * D2R) };
    const line = (a: [number, number], b: [number, number]): Seg => ({
      kind: "line",
      p1: { x: a[0] + dx, y: a[1] + dy },
      p2: { x: b[0] + dx, y: b[1] + dy },
    });
    const segs: Seg[] = [
      line([40, -300], [40, 0]),
      { kind: "arc", c: { x: dx, y: dy }, r: 40, a0: 0, a1: Math.PI / 2, ccw: true },
      line([0, 40], [-300, 40]),
      line([-300, 40], [-300, 300]),
      line([-300, 300], [Pa.x, Pa.y]),
      line([Pa.x, Pa.y], [Q.x, Q.y]),
      line([Q.x, Q.y], [Pb.x, Pb.y]),
      line([Pb.x, Pb.y], [-300, -300]),
      line([-300, -300], [40, -300]),
    ];
    const loop: Loop = { layer: "", closed: true, segs };
    const cs: ClassSeg[] = segs.map((s) =>
      s.kind === "line"
        ? { kind: "line" as const, p1: s.p1, p2: s.p2 }
        : { kind: "arc" as const, c: s.c, r: s.r, a0: 0, a1: 90 },
    );
    return { loop, cs };
  }
  const swingDMax = (cs: ClassSeg[]) =>
    contourFactors(cs).arcs.find(([, r]) => Math.abs(r - 40) < 1e-9)?.[2];
  const swingAt = (segs: Seg[] | null, R: number, dx = 0, dy = 0) =>
    segs?.some(
      (s) =>
        s.kind === "arc" &&
        Math.abs(s.r - (R - 40)) < 1e-9 &&
        Math.hypot(s.c.x - dx, s.c.y - dy) < 1e-9,
    );

  test("headline Rq=109.95: dMax at exact 75.000, generator refuses gouging swing at R=75.01", () => {
    const { loop, cs } = spike(109.95);
    expect(swingDMax(cs)).toBeCloseTo(75.0, 2);
    expect(swingAt(offsetLoopRaw(loop, -75.01, { join: "round" }), 75.01)).toBe(false);
  });

  test("hostile Rq=100: wall truly too close, still refused, dMax exact 70.025", () => {
    const { loop, cs } = spike(100);
    expect(swingDMax(cs)).toBeCloseTo(70.025, 2);
    expect(swingAt(offsetLoopRaw(loop, -75, { join: "round" }), 75)).toBe(false);
  });

  test("control Rq=120 / Rq=109.95 at R=74.9: clearing swings still emit, no dMax cap past 2r", () => {
    expect(swingDMax(spike(120).cs)).toBeUndefined();
    expect(swingAt(offsetLoopRaw(spike(120).loop, -79, { join: "round" }), 79)).toBe(true);
    expect(swingAt(offsetLoopRaw(spike(109.95).loop, -74.9, { join: "round" }), 74.9)).toBe(true);
  });

  test("cross-shift: translated, rotated and CW copies read the same dMax and refusal", () => {
    const moved = spike(109.95, 1000, -500);
    expect(swingDMax(moved.cs)).toBeCloseTo(75.0, 2);
    expect(swingAt(offsetLoopRaw(moved.loop, -75.01, { join: "round" }), 75.01, 1000, -500)).toBe(false);
    const { loop, cs } = spike(109.95);
    const rot = (p: { x: number; y: number }) => ({ x: -p.y, y: p.x });
    const rotLoop: Loop = {
      ...loop,
      segs: loop.segs.map((s) =>
        s.kind === "line"
          ? { kind: "line" as const, p1: rot(s.p1), p2: rot(s.p2) }
          : { kind: "arc" as const, c: rot(s.c), r: s.r, a0: s.a0 + Math.PI / 2, a1: s.a1 + Math.PI / 2, ccw: s.ccw },
      ),
    };
    const rotCs: ClassSeg[] = cs.map((s) =>
      s.kind === "arc"
        ? { kind: "arc" as const, c: rot(s.c), r: s.r, a0: s.a0 + 90, a1: s.a1 + 90 }
        : s.kind === "line"
          ? { kind: "line" as const, p1: rot(s.p1), p2: rot(s.p2) }
          : s,
    );
    expect(swingDMax(rotCs)).toBeCloseTo(75.0, 2);
    expect(swingAt(offsetLoopRaw(rotLoop, -75.01, { join: "round" }), 75.01)).toBe(false);
    const cwLoop: Loop = { ...loop, segs: [...loop.segs].reverse().map(segReverse) };
    expect(swingAt(offsetLoopRaw(cwLoop, -75.01, { join: "round" }), 75.01)).toBe(false);
  });

  test("controls/hostile: rect and far-rest rounded corner unchanged, degenerate offsets safe", () => {
    const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
      kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 },
    });
    expect(
      contourFactors([line(0, 0, 85, 0), line(85, 0, 85, 40), line(85, 40, 0, 40), line(0, 40, 0, 0)]).arcs,
    ).toEqual([]);
    const rounded: ClassSeg[] = [
      line(40, -300, 40, 0),
      { kind: "arc", c: { x: 0, y: 0 }, r: 40, a0: 0, a1: 90 },
      line(0, 40, -300, 40),
      line(-300, 40, -300, -300),
      line(-300, -300, 40, -300),
    ];
    const arcs = contourFactors(rounded).arcs;
    expect(arcs.length).toBe(1);
    expect(arcs[0]![0]).toBeCloseTo(Math.PI / 2, 9);
    expect(arcs[0]![2]).toBeUndefined();
    const { loop } = spike(109.95);
    expect(offsetLoopRaw(loop, 0, { join: "round" })).not.toBeNull();
    expect(offsetLoopRaw(loop, Number.NaN, { join: "round" })).toBeNull();
    expect(offsetLoopRaw(loop, Number.POSITIVE_INFINITY, { join: "round" })).toBeNull();
  });
});
