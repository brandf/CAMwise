// wire_is_single_circle.test.ts — the fillDisc double-tolerance corner,
// pinned at the classifier (V4.14 follow-up (f)).
//
// The corner: wireIsSingleCircle accepts any set of circle/arc edges
// that share one centre and radius "within 0.05" per axis — so a wire
// whose two semicircular arcs disagree by the full 0.05 in centre AND
// 0.05 in radius is still one circle to the classifier, while the
// generator drills at the hole-group centre and the verifier builds
// its disc from the wire's points. The (generator centre, verifier
// disc) pair can then sit 0.05 apart with the verifier radius 0.05
// under the tool — and the fine-grid sim cuts stock columns the
// pitch/2-expanded fillDisc leaves at the stock top, past the global
// check's 0.075 mm boundary band: 4 reported survivors on the worst
// measured config (g=(10,10.025), c=(10,9.975), R=3.175 —
// probe_corner2.ts), 12 at R=6.35, 42 at R=9.525 on the diagonal
// per-axis corner (dx=dy=0.05).
//
// The fix tightens the tolerance to 0.03: at t=0.03 the worst
// fully-cut column sits at v-r <= 0.037 (analytic diagonal bound
// t(1+sqrt2) - 0.025*sqrt2), inside the 0.05 expansion, and the
// full sweep (R 1.5875-9.525, all grid phases, Euclidean + diagonal)
// shows 0 reported survivors and 0 raw mismatches
// (probe_corner3.ts). Real jobs sit at spread 0.0000 on all 243
// candidate wires across the five acceptance jobs, so 0.03 rejects
// nothing real (probe_spreads.ts + CIRCLE_SPREADS classify runs).
//
// The tests use a stub kernel: the real kernel builds no shapes
// (it only imports STEP and reads), so the wire is faked at exactly
// the methods wireIsSingleCircle reads through — getSubShapes,
// curveType, curveParameters, curvePointAtParam, curveData,
// shapeOrientation — with two semicircle edges. The stub is
// validated by the exact-circle control: it must be accepted with
// the first arc's centre and radius, before and after the fix.
//
// Run: bun test lib/pipeline/wire_is_single_circle.test.ts
import { describe, test, expect } from "bun:test";
import { wireIsSingleCircle } from "./classify.ts";
import type { Kernel, ShapeHandle } from "../kernel/index.ts";

interface FakeEdge {
  cx: number; cy: number; r: number;
  first: number; last: number;
  kind?: "circle" | "line";
  x1?: number; y1?: number; x2?: number; y2?: number;
}

/** A kernel over fake edges: curvePointAtParam evaluates the arc
 * (parameter = angle) or interpolates the line. The wire handle
 * is returned alongside so the test passes it straight in. */
function stub(edges: FakeEdge[]): { kernel: Kernel; wire: ShapeHandle } {
  const byHandle = new Map<ShapeHandle, FakeEdge>();
  const handles = edges.map((e) => {
    const h = {} as ShapeHandle;
    byHandle.set(h, e);
    return h;
  });
  const wire = {} as ShapeHandle;
  const kernel = {
    getSubShapes: (shape: ShapeHandle) => (shape === wire ? handles : []),
    curveType: (e: ShapeHandle) => byHandle.get(e)!.kind ?? "circle",
    curveParameters: (e: ShapeHandle) => {
      const ed = byHandle.get(e)!;
      return { first: ed.first, last: ed.last };
    },
    curvePointAtParam: (e: ShapeHandle, p: number) => {
      const ed = byHandle.get(e)!;
      if (ed.kind === "line") {
        const t = (p - ed.first) / (ed.last - ed.first || 1);
        return { x: ed.x1! + (ed.x2! - ed.x1!) * t, y: ed.y1! + (ed.y2! - ed.y1!) * t, z: 0 };
      }
      return { x: ed.cx + ed.r * Math.cos(p), y: ed.cy + ed.r * Math.sin(p), z: 0 };
    },
    curveData: (e: ShapeHandle) => {
      const ed = byHandle.get(e)!;
      return { kind: "circle", center: { x: ed.cx, y: ed.cy, z: 0 }, radius: ed.r };
    },
    shapeOrientation: () => "forward",
  } as unknown as Kernel;
  return { kernel, wire };
}

/** Two semicircles forming a full circle of radius 3.175 about
 * (0, 0); the second arc's centre/radius may disagree by
 * (dcx, dcy, dr). The wire is centred on the origin on purpose:
 * 0.05 - 0 is exactly the double 0.05, so a 0.05 disagreement is
 * accepted at the 0.05 tolerance (0.05 > 0.05 is false) — with
 * the centre at (10, 10) the subtraction rounds to
 * 0.05000000000000071 and the base rejects the wire on float
 * noise, which would make the RED test pass before the fix. */
function twoArc(dcx: number, dcy: number, dr: number): FakeEdge[] {
  return [
    { cx: 0, cy: 0, r: 3.175, first: 0, last: Math.PI },
    { cx: 0 + dcx, cy: 0 + dcy, r: 3.175 + dr, first: Math.PI, last: 2 * Math.PI },
  ];
}

describe("wireIsSingleCircle tolerance (fillDisc corner)", () => {
  test("rejects arcs disagreeing by the full 0.05 in centre and radius", () => {
    // The double-tolerance corner: centre 0.05 off (x), radius
    // 0.05 under. At the 0.05 tolerance this is still one circle
    // (0.05 is not > 0.05) — the config the pitch/2 expansion
    // cannot clear. At 0.03 it is not a circle.
    const { kernel, wire } = stub(twoArc(0.05, 0, -0.05));
    expect(wireIsSingleCircle(kernel, wire)).toBeNull();
  });

  test("rejects the diagonal per-axis corner (dx=dy=0.05)", () => {
    // The tolerance is per axis, so (0.05, 0.05) also passes at
    // 0.05 — Euclidean delta 0.0707, the worst of the box, 42
    // reported survivors at R=9.525. At 0.03 it is not a circle.
    const { kernel, wire } = stub(twoArc(0.05, 0.05, -0.05));
    expect(wireIsSingleCircle(kernel, wire)).toBeNull();
  });

  test("accepts an exact two-arc circle", () => {
    // Control: the stub wire is a real circle to the function,
    // before and after the fix — the first arc's centre/radius.
    const { kernel, wire } = stub(twoArc(0, 0, 0));
    expect(wireIsSingleCircle(kernel, wire)).toEqual({ cx: 0, cy: 0, r: 3.175 });
  });

  test("accepts arcs disagreeing by 0.02 (inside the tightened tolerance)", () => {
    // Control: the tightened tolerance still absorbs small
    // disagreement — real wires measure 0.0000, so 0.02 is far
    // inside the margin, and the function must keep accepting it.
    const { kernel, wire } = stub(twoArc(0.02, 0, -0.02));
    expect(wireIsSingleCircle(kernel, wire)).toEqual({ cx: 0, cy: 0, r: 3.175 });
  });

  test("rejects a wire containing a line segment", () => {
    // Control: non-circle geometry never was a circle, before
    // or after the fix — the stub exercises the real branches.
    const { kernel, wire } = stub([
      { cx: 0, cy: 0, r: 3.175, first: 0, last: Math.PI },
      { cx: 0, cy: 0, r: 0, first: 0, last: 1, kind: "line", x1: -3.175, y1: 0, x2: 3.175, y2: 0 },
    ]);
    expect(wireIsSingleCircle(kernel, wire)).toBeNull();
  });
});
