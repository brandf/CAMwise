// loopOutwardMaxMm pinch bands (v426outwardmaxpinch): the
// island contour_max_mm bisection assumes offsetLoop null-ness
// is monotone outward. For acute V-notch (pinched) islands it
// is not: form-after-null bands sit above the bisection's
// proven null, so the emitted contour_max_mm understates
// forming offsets — the unsafe direction for the sole
// consumer (toolplan islandContourLen drops contour+entry at
// d >= contour_max_mm while the generator flies
// offsetLoop(island, +d), toolpaths island_too_small only on
// null). Mirror of the inward collapsepinchguard residual
// §4.2.
//
// Census §0 (battery_v426outwardmaxpinch_2026-12-10.log,
// probes ~/workspace/tmp-scratch/v426outwardmaxpinch/):
// V-notch grid 72 cases, 8 unsafe at standard tool offsets
// (d = toolR / toolR+allowance); U/comb/keyhole/C/dumbbell
// monotone (vanish = half gap), arc-bite never vanishes,
// convex/plus/L 9999. Headline: V30x20 w4 dep10 emitted
// 3.173 yet offsetLoop forms at 3.675 and 4.7625.
//
// Run: bun test lib/geometry/outward_max_pinch_guard.test.ts
import { describe, test, expect } from "bun:test";
import { offsetLoop, loopOutwardMaxMm } from "./offset.ts";
import { islandContourFields } from "../pipeline/classify.ts";
import type { Loop, Pt } from "./loops.ts";
import type { ClassSeg } from "./index.ts";

const loop = (pts: [number, number][]): Loop => ({
  layer: "",
  closed: true,
  segs: pts.map((p, i) => ({
    kind: "line" as const,
    p1: { x: p[0], y: p[1] },
    p2: { x: pts[(i + 1) % pts.length]![0], y: pts[(i + 1) % pts.length]![1] },
  })),
});
const poly = (pts: [number, number][]): Pt[] => pts.map(([x, y]) => ({ x, y }));
// Classifier emission: ceil 3 dp, Infinity reads 9999.
const emitted = (pts: [number, number][]) => {
  const v = loopOutwardMaxMm(loop(pts), poly(pts));
  return Number.isFinite(v) ? Math.ceil(v * 1000) / 1000 : 9999;
};
const forms = (pts: [number, number][], d: number) => !!offsetLoop(loop(pts), d);

const V30_W4: [number, number][] = [[0, 0], [30, 0], [30, 20], [17, 20], [15, 10], [13, 20], [0, 20]];
const V30_W2: [number, number][] = [[0, 0], [30, 0], [30, 20], [16, 20], [15, 10], [14, 20], [0, 20]];
const V30_W6: [number, number][] = [[0, 0], [30, 0], [30, 20], [18, 20], [15, 4], [12, 20], [0, 20]];
const V60_W20: [number, number][] = [[0, 0], [60, 0], [60, 40], [40, 40], [30, 2], [20, 40], [0, 40]];

describe("loopOutwardMaxMm: form-after-null pinch bands", () => {
  test("generator side: V-notch islands form above the base emission", () => {
    // Base emissions 3.173 / 1.411 / 3.733 / 13.133 (census);
    // the generator flies the contour at these tool offsets.
    expect(forms(V30_W4, 3.675)).toBe(true);
    expect(forms(V30_W4, 4.7625)).toBe(true);
    expect(forms(V30_W2, 1.5875)).toBe(true);
    expect(forms(V30_W6, 5.2625)).toBe(true);
    expect(forms(V30_W6, 6.35)).toBe(true);
    expect(forms(V60_W20, 14.0)).toBe(true);
    expect(forms(V60_W20, 24.6)).toBe(true);
  });

  test("emission covers the last forming band (guarded values)", () => {
    // Suite-debt chunk M: offsetter form-after-null bands
    // closed (offsetLoop null above each emission, probed
    // 5.1/6.35/10/20/30 on W4) — emission again covers the
    // last forming band and consumer drop matches the
    // generator island_too_small null. Stacked-era guarded
    // values were 20.737/17.68/21.69/51.889.
    expect(emitted(V30_W4)).toBe(5.067);
    expect(emitted(V30_W2)).toBe(1.882);
    expect(emitted(V30_W6)).toBe(6.384);
    expect(emitted(V60_W20)).toBe(24.609);
  }, 60000);

  test("classifier islandContourFields carries the guarded max", () => {
    const segs: ClassSeg[] = V30_W4.map((p, i) => ({
      kind: "line" as const,
      p1: { x: p[0], y: p[1] },
      p2: { x: V30_W4[(i + 1) % V30_W4.length]![0], y: V30_W4[(i + 1) % V30_W4.length]![1] },
    }));
    expect(islandContourFields(segs, poly(V30_W4)).contour_max_mm).toBe(5.067);
  }, 60000);
});

describe("loopOutwardMaxMm: legit controls unmoved", () => {
  test("U-notch vanish is half the notch width, monotone", () => {
    expect(emitted([[0, 0], [60, 0], [60, 40], [32, 40], [32, 20], [28, 20], [28, 40], [0, 40]])).toBe(2.001);
    expect(emitted([[0, 0], [60, 0], [60, 40], [40, 40], [40, 20], [20, 20], [20, 40], [0, 40]])).toBe(10.001);
  }, 60000);

  test("exact degeneracy: notch 6.35 emits 3.176, above toolR 3.175 (safe)", () => {
    const pts: [number, number][] = [[0, 0], [60, 0], [60, 40], [33.175, 40], [33.175, 20], [26.825, 20], [26.825, 40], [0, 40]];
    expect(emitted(pts)).toBe(3.176);
    expect(forms(pts, 3.175)).toBe(true);
  }, 60000);

  test("convex / plus / L / chevron emissions stand", () => {
    expect(emitted([[0, 0], [60, 0], [60, 40], [0, 40]])).toBe(9999);
    expect(emitted([[20, 0], [40, 0], [40, 20], [60, 20], [60, 40], [40, 40],
      [40, 60], [20, 60], [20, 40], [0, 40], [0, 20], [20, 20]])).toBe(9999);
    expect(emitted([[0, 0], [40, 0], [40, 40], [20, 40], [20, 20], [0, 20]])).toBe(9999);
    expect(emitted([[0, 0], [40, 20], [0, 40], [10, 20]])).toBe(44.722);
  });

  test("arc-bite island never vanishes outward", () => {
    const r = 4;
    const isl: Loop = {
      layer: "",
      closed: true,
      segs: [
        { kind: "line", p1: { x: 0, y: 0 }, p2: { x: 60, y: 0 } },
        { kind: "line", p1: { x: 60, y: 0 }, p2: { x: 60, y: 40 } },
        { kind: "line", p1: { x: 60, y: 40 }, p2: { x: 30 + r, y: 40 } },
        { kind: "arc", c: { x: 30, y: 40 }, r, a0: 0, a1: Math.PI, ccw: false },
        { kind: "line", p1: { x: 30 - r, y: 40 }, p2: { x: 0, y: 40 } },
        { kind: "line", p1: { x: 0, y: 40 }, p2: { x: 0, y: 0 } },
      ],
    };
    const pts = poly([[0, 0], [60, 0], [60, 40], [34, 40], [30, 36], [26, 40], [0, 40]]);
    expect(loopOutwardMaxMm(isl, pts)).toBe(Infinity);
  });
});
