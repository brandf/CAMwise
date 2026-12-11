// v426genstepextent — generator step extent sampling.
//
// The classifier's shared-step pair samples extent just inside
// region-vertex projections (v426stepextentsample), so a narrow
// notch island in the deeper sibling between grid samples makes
// the pair exact (x81 notch pair 0.9, EM6.35 refused). The
// generator (stepOvercutOffsets) still samples the shared edge
// every 1 mm and takes the minimum extent over those samples: a
// 0.18 mm notch at y[50.06,50.24] falls between the y=50/51
// samples, the extent reads full tool radius, overcutDepth 0,
// and the ring flies to the edge — the tool disc gouges the
// notch island (solid in the deeper pocket) by up to
// toolR - extent. Wide / on-grid forms read depth
// toolR - 1.02 = 2.155 (march + boundary tolerance) correctly.
import { describe, test, expect } from "bun:test";
import { stepOvercutOffsets, type StepDeeperRegion } from "../geometry/step_overcut.ts";
import type { Loop, Pt } from "../geometry/index.ts";

const TOOL_R = 3.175; // EM6.35

function rectLoop(x0: number, y0: number, x1: number, y1: number): Loop {
  return {
    layer: "L",
    closed: true,
    segs: [
      { kind: "line", p1: { x: x0, y: y0 }, p2: { x: x1, y: y0 } },
      { kind: "line", p1: { x: x1, y: y0 }, p2: { x: x1, y: y1 } },
      { kind: "line", p1: { x: x1, y: y1 }, p2: { x: x0, y: y1 } },
      { kind: "line", p1: { x: x0, y: y1 }, p2: { x: x0, y: y0 } },
    ],
  };
}
const rectPts = (x0: number, y0: number, x1: number, y1: number): Pt[] => [
  { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 },
];
// Host pocket [20,20,80,80]; deeper sibling [80,20,140,80] sharing
// the x=80 edge; islands are solid in the sibling.
const sibling = (islands: Pt[][]): StepDeeperRegion[] => [
  { name: "deep", pts: rectPts(80, 20, 140, 80), islands },
];
function minDepth(islands: Pt[][]): number {
  const oc = stepOvercutOffsets(rectLoop(20, 20, 80, 80), sibling(islands), TOOL_R);
  const fin = oc.overcutDepth.filter((d) => Number.isFinite(d));
  expect(fin.length).toBeGreaterThan(0);
  return Math.min(...fin);
}

describe("v426genstepextent generator extent sampling", () => {
  test("between-sample narrow notch caps the overcut depth", () => {
    // True extent at the notch: x81-80 = 1 (+0.02 march/tol).
    expect(minDepth([rectPts(81, 50.06, 91, 50.24)])).toBeCloseTo(2.155, 3);
    expect(minDepth([rectPts(82, 50.06, 92, 50.24)])).toBeCloseTo(1.155, 3);
    // Even narrower: 0.06 mm wide, still between samples.
    expect(minDepth([rectPts(81, 50.06, 91, 50.12)])).toBeCloseTo(2.155, 3);
  });

  test("between-sample apex island caps the overcut depth", () => {
    const apex: Pt[] = [{ x: 81, y: 50.12 }, { x: 91, y: 50.02 }, { x: 91, y: 50.22 }];
    // Shallow apex under the march's 0.02 boundary tolerance: the
    // ray rides the apex edges until ~x83, so depth caps at
    // ~0.175 rather than the exact-extent 2.155 (residual, §4).
    expect(minDepth([apex])).toBeGreaterThan(0.1);
  });

  test("controls unchanged: wide, on-grid, far, and no island", () => {
    expect(minDepth([rectPts(81, 40, 91, 60)])).toBeCloseTo(2.155, 3);
    expect(minDepth([rectPts(81, 49.96, 91, 50.14)])).toBeCloseTo(2.155, 3);
    // Extent 4 / 10 exceeds toolR: full overcut is correct.
    expect(minDepth([rectPts(84, 50.06, 94, 50.24)])).toBe(0);
    expect(minDepth([rectPts(90, 50.06, 100, 50.24)])).toBe(0);
    expect(minDepth([])).toBe(0);
  });

  test("arc edge: between-sample notch island caps the depth", () => {
    const circle: Loop = {
      layer: "L", closed: true,
      segs: [{ kind: "arc", c: { x: 0, y: 0 }, r: 15, a0: 0, a1: 2 * Math.PI, ccw: true }],
    };
    const ring: Pt[] = [];
    for (let i = 0; i < 180; i++) {
      const a = (2 * Math.PI * i) / 180;
      ring.push({ x: 25 * Math.cos(a), y: 25 * Math.sin(a) });
    }
    const inner: Pt[] = [];
    for (let i = 0; i < 180; i++) {
      const a = (2 * Math.PI * i) / 180;
      inner.push({ x: 15 * Math.cos(a), y: 15 * Math.sin(a) });
    }
    const oc = stepOvercutOffsets(circle, [
      { name: "deep", pts: ring, islands: [inner, rectPts(16, 0.06, 26, 0.24)] },
    ], TOOL_R);
    const fin = oc.overcutDepth.filter((d) => Number.isFinite(d));
    expect(fin.length).toBeGreaterThan(0);
    expect(Math.min(...fin)).toBeGreaterThan(2.0);
  });

  test("hostile inputs stay bounded and invent no overcut", () => {
    // NaN island vertex: no NaN depth, result finite-or-Infinity.
    const nan = stepOvercutOffsets(rectLoop(20, 20, 80, 80),
      sibling([[{ x: NaN, y: 50 }, { x: 91, y: 50 }, { x: 91, y: 51 }]]), TOOL_R);
    for (const d of nan.overcutDepth) expect(Number.isNaN(d)).toBe(false);
    // Huge island extent still caps at the notch face.
    expect(minDepth([rectPts(81, 50.06, 1e9, 50.24)])).toBeCloseTo(2.155, 3);
    // Degenerate tool radius: no overcut at all.
    for (const r of [NaN, -1, 0, Infinity]) {
      const oc = stepOvercutOffsets(rectLoop(20, 20, 80, 80), sibling([]), r);
      expect(oc.overcutDepth.every((d) => d === Infinity)).toBe(true);
      expect(oc.into).toEqual([]);
    }
  });

  test("cross-shift: repeat + stored-JSON round-trip identical", () => {
    const regions = sibling([rectPts(81, 50.06, 91, 50.24)]);
    const a = stepOvercutOffsets(rectLoop(20, 20, 80, 80), regions, TOOL_R);
    // Same region objects again (prepared-region cache carried over).
    const b = stepOvercutOffsets(rectLoop(20, 20, 80, 80), regions, TOOL_R);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    // Regions as stored/reloaded JSON (pre-fix record read post-fix).
    const reloaded = JSON.parse(JSON.stringify(regions)) as StepDeeperRegion[];
    const c = stepOvercutOffsets(rectLoop(20, 20, 80, 80), reloaded, TOOL_R);
    expect(JSON.stringify(c)).toBe(JSON.stringify(a));
  });
});
