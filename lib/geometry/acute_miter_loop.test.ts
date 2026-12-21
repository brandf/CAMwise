// Acute-miter loop start (v426acutemiterloop): rhombus/chevron
// pockets flew no ring at EM3.175+ while offsetLoopAll formed.
// Census on base 19d97c2 (battery log section 0): the defect is
// start-vertex dependent -- the same loop rotated to start at an
// obtuse vertex forms at every d below true collapse, starting
// at the acute vertex it is null from d=1 (rhombus 60x20 diag,
// trim amount at the acute miter = 3d, closing-gap guard
// 2|d|+1 rejects when 3d > 2d+1). offsetLoopAll (trimming)
// forms one lobe of the exact miter area throughout, so the
// contour exists; pocketRings (single offsetLoop) flew 0 rings
// and loopCollapseMm reported ~1.001 instead of ~9.512, so the
// estimator honestly skipped a pocket the tool can cut.
// Run: bun test lib/geometry/acute_miter_loop.test.ts
import { describe, expect, test } from "bun:test";
import { offsetLoop, offsetLoopAll, loopCollapseMm } from "./offset.ts";
import { areaOf, loopPoints, type Loop, type Pt } from "./loops.ts";
import { pocketRings } from "../execution/toolpaths.ts";

function polyLoop(pts: [number, number][]): Loop {
  const P: Pt[] = pts.map(([x, y]) => ({ x, y }));
  return {
    layer: "", closed: true,
    segs: P.map((p, i) => ({ kind: "line" as const, p1: p, p2: P[(i + 1) % P.length]! })),
  };
}
const RHOMBUS: [number, number][] = [[30, 0], [0, 10], [-30, 0], [0, -10]];
const CHEVRON: [number, number][] = [[0, 0], [40, 20], [0, 40], [10, 20]];
const TRI: [number, number][] = [[0, 0], [60, 0], [30, 10]];
const area = (segs: NonNullable<ReturnType<typeof offsetLoop>>) =>
  Math.abs(areaOf(loopPoints({ segs })));
const rot = (pts: [number, number][], k: number) =>
  pts.slice(k).concat(pts.slice(0, k));

describe("acute-miter loop start forms the ring offsetLoopAll forms", () => {
  test("rhombus/chevron/tri single offset forms at EM sizes, exact miter area", () => {
    // Areas are the offsetLoopAll lobe areas on base (the exact
    // mitered erosion); the single offset must match them.
    const cases: [[number, number][], number, number][] = [
      [RHOMBUS, 1.5875, 416.00], [RHOMBUS, 3.175, 265.59], [RHOMBUS, 6.35, 65.60],
      [CHEVRON, 1.5875, 405.92], [CHEVRON, 3.175, 249.63], [CHEVRON, 6.35, 50.48],
      [TRI, 1.5875, 136.25], [TRI, 3.175, 36.29],
    ];
    for (const [pts, d, want] of cases) {
      const off = offsetLoop(polyLoop(pts), -d);
      expect(off).not.toBeNull();
      expect(area(off!)).toBeCloseTo(want, 1);
      const all = offsetLoopAll(polyLoop(pts), -d);
      expect(all.length).toBe(1);
      expect(area(off!)).toBeCloseTo(area(all[0]!), 6);
    }
  });

  test("rotation invariance: start vertex does not decide form/null", () => {
    for (const pts of [RHOMBUS, CHEVRON, TRI]) {
      for (const d of [1.5875, 3.175]) {
        const areas = pts.map((_, k) => {
          const off = offsetLoop(polyLoop(rot(pts, k)), -d);
          expect(off).not.toBeNull();
          return area(off!);
        });
        for (const a of areas) expect(a).toBeCloseTo(areas[0]!, 6);
      }
    }
  });

  test("round-join inward and miter outward acute starts form too", () => {
    // Facing contour (join:"round", inward detour branch) and the
    // classifier solid outline (join:"miter", outward) take the
    // same i=0 join; both were null acute-start on base while
    // obtuse-start formed (areas 230.0 / 1068.8 at d=3.175).
    const round = offsetLoop(polyLoop(RHOMBUS), -3.175, { join: "round" });
    expect(round).not.toBeNull();
    expect(area(round!)).toBeCloseTo(230.0, 0);
    const miterOut = offsetLoop(polyLoop(RHOMBUS), 3.175, { join: "miter" });
    expect(miterOut).not.toBeNull();
    expect(area(miterOut!)).toBeCloseTo(1068.8, 0);
    const perSeg = offsetLoop(polyLoop(RHOMBUS), [-3.175, -3.175, -3.175, -3.175]);
    expect(perSeg).not.toBeNull();
    expect(area(perSeg!)).toBeCloseTo(265.59, 1);
  });

  test("pocketRings flies rings; collapse re-measures to true collapse", () => {
    for (const pts of [RHOMBUS, CHEVRON]) {
      const loop = polyLoop(pts);
      const outer = { loop, pts: pts.map(([x, y]) => ({ x, y })), islands: [] };
      const r = pocketRings(outer as Parameters<typeof pocketRings>[0], 3.175, 2.54, 3.175);
      expect(r.rings.length).toBe(3); // d = 3.175, 5.715, 8.255
    }
    // Rotated-start collapse on base (the honest value): rhombus
    // 9.512 (inradius 9.487 + sliver tolerance), chevron 9.271
    // (chunk17: single offset null from ~8.957, but the
    // offsetLoopAll lobe pocketRings flies forms to 9.27),
    // tri 4.881. Acute-start reported 1.001 / 1.001 / 0.241.
    expect(loopCollapseMm(polyLoop(RHOMBUS), loopPoints(polyLoop(RHOMBUS))))
      .toBeCloseTo(9.512, 2);
    expect(loopCollapseMm(polyLoop(CHEVRON), loopPoints(polyLoop(CHEVRON))))
      .toBeCloseTo(9.271, 2);
    expect(loopCollapseMm(polyLoop(TRI), loopPoints(polyLoop(TRI))))
      .toBeCloseTo(4.881, 2);
  });

  test("true collapse still null -- no invented contour", () => {
    expect(offsetLoop(polyLoop(RHOMBUS), -10)).toBeNull();
    expect(offsetLoopAll(polyLoop(RHOMBUS), -10)).toEqual([]);
    expect(offsetLoop(polyLoop(TRI), -6.35)).toBeNull();
    expect(offsetLoopAll(polyLoop(TRI), -6.35)).toEqual([]);
    const sq6 = polyLoop([[0, 0], [6, 0], [6, 6], [0, 6]]);
    expect(offsetLoop(sq6, -3.175)).toBeNull(); // width 6 < tool dia
    const rectDeg = polyLoop([[0, 0], [6.35, 0], [6.35, 20], [0, 20]]);
    expect(offsetLoop(rectDeg, -3.175)).toBeNull(); // exact degeneracy
  });

  test("pinched loop still splits, never single-forms", () => {
    // Dog-bone 0.01 mm waist (offset.test.ts pin): single null,
    // trimming recovers both lobes -- the acute fix must not
    // single-form a pinch.
    const db = polyLoop([
      [0, 0], [5, 0], [5, 1.995], [6, 1.995], [6, 0], [11, 0],
      [11, 4], [6, 4], [6, 2.005], [5, 2.005], [5, 4], [0, 4],
    ]);
    expect(offsetLoop(db, -0.25)).toBeNull();
    expect(offsetLoopAll(db, -0.25).length).toBe(2);
  });

  test("hostile offsets never invent geometry", () => {
    const r = polyLoop(RHOMBUS);
    expect(offsetLoop(r, NaN)).toBeNull();
    expect(offsetLoop(r, Infinity)).toBeNull();
    expect(offsetLoop(r, -Infinity)).toBeNull();
    expect(offsetLoop(r, [NaN, -1, -1, -1])).toBeNull();
    expect(offsetLoop(r, -1e6)).toBeNull();
    expect(offsetLoopAll(r, NaN)).toEqual([]);
    expect(offsetLoopAll(r, Infinity)).toEqual([]); // hung on base
    expect(offsetLoopAll(r, -Infinity)).toEqual([]);
    expect(offsetLoopAll(r, -1e6)).toEqual([]);
  });
});
