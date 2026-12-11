// v426offsetarclinedjoin — borediscsideexact §4.5 residual:
// pocketRings r600/r200 D stops early, offsetLoop(filledLoop,
// -1.25) null. Census on base: the raw arc+line join is exact
// (join point (±sqrt((R-d)^2-d^2), d), true distance d from both
// the arc and the line), but offsetLoop's min-dist guard measures
// distance to the 5-degree sampled chord polygon. At large R the
// chord cuts the corner (sagitta R*(1-cos2.5deg): 0.571 at R600),
// so the join point reads 1.196 from the sampled boundary at
// R600/d1.25 — under the |d|-0.05 = 1.20 threshold — and the
// guard rejects a valid offset. Failure onset tracks sagitta vs
// the 0.05 guard slack: R80 fails from d2, R150 from d1.25,
// R50 forms at every d probed. loopCollapseMm inherits the null,
// so a large D pocket reads collapse ~1 instead of ~R/2.
import { describe, expect, test } from "bun:test";
import { loopCollapseMm, offsetLoop } from "./offset.ts";
import { areaOf, loopPoints, segEnd, segStart, type Loop, type Seg } from "./loops.ts";

/** D loop: semicircle arc over the top + bottom line (CCW). */
function dLoop(R: number, tx = 0, ty = 0): Loop {
  return {
    layer: "",
    closed: true,
    segs: [
      { kind: "arc", c: { x: tx, y: ty }, r: R, a0: 0, a1: Math.PI, ccw: true },
      { kind: "line", p1: { x: tx - R, y: ty }, p2: { x: tx + R, y: ty } },
    ],
  };
}
function dLoopCw(R: number): Loop {
  return {
    layer: "",
    closed: true,
    segs: [
      { kind: "line", p1: { x: R, y: 0 }, p2: { x: -R, y: 0 } },
      { kind: "arc", c: { x: 0, y: 0 }, r: R, a0: Math.PI, a1: 0, ccw: false },
    ],
  };
}
function expectDOffset(segs: Seg[] | null, R: number, d: number): void {
  expect(segs).not.toBeNull();
  const out = segs!;
  expect(out.length).toBe(2);
  const arc = out.find((s) => s.kind === "arc")!;
  const line = out.find((s) => s.kind === "line")!;
  if (arc.kind !== "arc" || line.kind !== "line") throw new Error("shape");
  expect(arc.r).toBeCloseTo(R - d, 9);
  expect(line.p1.y).toBeCloseTo(d, 9);
  expect(line.p2.y).toBeCloseTo(d, 9);
  const jx = Math.sqrt((R - d) ** 2 - d ** 2);
  const xs = [segStart(arc).x, segEnd(arc).x].sort((a, b) => a - b);
  expect(xs[0]).toBeCloseTo(-jx, 6);
  expect(xs[1]).toBeCloseTo(jx, 6);
  // Closed walk: arc end meets line start (in some rotation).
  const gap = Math.min(
    Math.hypot(segEnd(arc).x - line.p1.x, segEnd(arc).y - line.p1.y),
    Math.hypot(segEnd(line).x - segStart(arc).x, segEnd(line).y - segStart(arc).y),
  );
  expect(gap).toBeLessThan(1e-6);
  expect(Math.abs(areaOf(loopPoints({ segs: out })))).toBeGreaterThan(0);
}

describe("offsetLoop arc-line D join at large R (v426offsetarclinedjoin)", () => {
  test("R600 d1.25 forms (pocketRings k3 cell)", () => {
    expectDOffset(offsetLoop(dLoop(600), -1.25), 600, 1.25);
  });
  test("R200 d1.25 and R80 d2 form", () => {
    expectDOffset(offsetLoop(dLoop(200), -1.25), 200, 1.25);
    expectDOffset(offsetLoop(dLoop(80), -2), 80, 2);
  });
  test("R600 deeper offsets form", () => {
    expectDOffset(offsetLoop(dLoop(600), -5), 600, 5);
    expectDOffset(offsetLoop(dLoop(600), -50), 600, 50);
  });
  test("controls: R30 d1.25 and R600 d0.5 already form on base", () => {
    expectDOffset(offsetLoop(dLoop(30), -1.25), 30, 1.25);
    expectDOffset(offsetLoop(dLoop(600), -0.5), 600, 0.5);
  });
  test("cross-shift: translated and CW R600 agree", () => {
    const t = offsetLoop(dLoop(600, 1000, -500), -1.25);
    expect(t).not.toBeNull();
    const arc = t!.find((s) => s.kind === "arc")!;
    if (arc.kind !== "arc") throw new Error("shape");
    expect(arc.c).toEqual({ x: 1000, y: -500 });
    expect(arc.r).toBeCloseTo(598.75, 9);
    expectDOffset(offsetLoop(dLoopCw(600), -1.25), 600, 1.25);
  });
  test("hostile: past-collapse offsets still null", () => {
    // D inradius is R/2; d beyond it has no join.
    expect(offsetLoop(dLoop(600), -301)).toBeNull();
    expect(offsetLoop(dLoop(10), -10)).toBeNull();
    expect(offsetLoop(dLoop(30), -16)).toBeNull();
  });
  test("loopCollapseMm R600 D reads ~R/2, not ~1", () => {
    const loop = dLoop(600);
    const c = loopCollapseMm(loop, loopPoints(loop));
    expect(c).toBeGreaterThan(290);
    expect(c).toBeLessThan(310);
  });
});
