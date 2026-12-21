// v426collapsepinchguard — loopCollapseMm pinch guard.
//
// collapse_mm's consumers are ring-proof/skip/cap tests, all under
// the err-toward-charging convention (loopCollapseMm doc): a loop
// is skipped only when collapse_mm <= genWallOff, so collapse must
// never UNDERSTATE an offset at which offsetLoop actually forms —
// that skips a ring the generator flies. The plain bisection
// assumes offsetLoop null-ness is monotone in d; pinched loops
// violate it (form-after-null bands), and the bisection lands on
// an arbitrary null inside the bands, understating forming
// offsets above it. Census (battery log §0): spike half-width 1.5
// on a 60x40 body reads collapse 1.578 yet offsetLoop forms at
// wall offsets 3.175 and 6.35 (EM6.35 / EM12.7) — the estimator
// skips both flown rings. Spike w=1 forms at 9.5 (collapse
// 6.294), w=5 at 18.5 (collapse 5.902), w=0.75 at 6.35
// (collapse 5.790).
//
// The rhombus/chevron 1.000 readings are NOT the same defect:
// offsetLoop itself is null there from d ~= 1 on (the acute
// miter fails the guards), pocketRings flies no ring at
// EM3.175+, so collapse ~= 1 is the correct ring-proof value —
// it is pinch-collapse of the non-trimming offsetter, never an
// inradius (rhombus inradius 9.49, trimming offsetLoopAll forms
// to 9.49) or a trim distance. No consumer may treat it as one
// (trimcapcensus §0.2 rejected the perim/collapse cap on this).
import { describe, expect, test } from "bun:test";
import { loopCollapseMm, offsetLoop, offsetLoopAll } from "./offset.ts";
import type { Loop, Pt } from "./loops.ts";

function poly(pts: [number, number][]): { loop: Loop; pts: Pt[] } {
  const p = pts.map(([x, y]) => ({ x, y }));
  const segs = p.map((a, i) => ({
    kind: "line" as const,
    p1: a,
    p2: p[(i + 1) % p.length]!,
  }));
  return { loop: { layer: "", segs, closed: true }, pts: p };
}

// Classifier emission: bisection result rounded UP to 3 dp.
function emitted(pts: [number, number][]): number {
  const { loop, pts: p } = poly(pts);
  const c = loopCollapseMm(loop, p);
  return Number.isFinite(c) ? Math.ceil(c * 1000) / 1000 : 9999;
}

function forms(pts: [number, number][], d: number): boolean {
  return offsetLoop(poly(pts).loop, -d) !== null;
}

const spike = (w: number): [number, number][] => [
  [0, 0], [60, 0], [60, 40], [30 + w, 40], [30, 70], [30 - w, 40], [0, 40],
];

describe("loopCollapseMm pinch guard (v426collapsepinchguard)", () => {
  test("spike pinch bands: strict touch rejection, collapse agrees with offsetLoop", () => {
    // Cohort-A composition with v426segscrosstolerance: the
    // form-after-null bands above were T-touch artifacts —
    // inward/mixed offsets keep strict touch rejection, so
    // offsetLoop (and pocketRings, which reads it) now forms
    // NO ring at these wall offsets, and a collapse at/below
    // the wall correctly skips. The pinch-guard scan stands
    // for any band that still forms; measured on the stack:
    // every case forms=false, emitted collapse <= wall.
    const cases: [number, number][] = [
      [1.5, 3.175],
      [1.5, 6.35],
      [0.75, 6.35],
      [3.5, 6.35],
      [1, 9.5],
      [5, 18.5],
    ];
    for (const [w, wall] of cases) {
      expect(forms(spike(w), wall)).toBe(false);
      expect(emitted(spike(w))).toBeLessThanOrEqual(wall);
    }
  });

  test("rhombus/chevron acute-miter forms; collapse is true collapse", () => {
    // Superseded premise (chunk17): v426acutemiterloop fixed
    // the acute-start null, so offsetLoop forms at EM3.175
    // and pocketRings flies; collapse re-measures to the
    // true form bound — rhombus 9.512 (inradius 9.487 +
    // sliver), chevron 9.271 (single null from ~8.957, the
    // offsetLoopAll lobe pocketRings' lobed march flies
    // forms to 9.27, area 0.520 at 8.957 -> 0).
    const rhombus: [number, number][] = [[30, 0], [0, 10], [-30, 0], [0, -10]];
    const chevron: [number, number][] = [[0, 0], [40, 20], [0, 40], [10, 20]];
    expect(forms(rhombus, 3.175)).toBe(true);
    expect(forms(chevron, 3.175)).toBe(true);
    expect(emitted(rhombus)).toBe(9.512);
    expect(emitted(chevron)).toBe(9.271);
    expect(offsetLoopAll(poly(rhombus).loop, -3.175).length).toBe(1);
    expect(offsetLoopAll(poly(chevron).loop, -3.175).length).toBe(1);
  });

  test("legit rect/circle/triangle collapse unmoved", () => {
    expect(emitted([[0, 0], [60, 0], [60, 40], [0, 40]])).toBe(20.026);
    const circle: [number, number][] = Array.from({ length: 64 }, (_, i) => {
      const a = (2 * Math.PI * i) / 64;
      return [20 * Math.cos(a), 20 * Math.sin(a)];
    });
    expect(emitted(circle)).toBe(20.001);
    expect(emitted([[0, 0], [10, 0], [5, 100]])).toBe(4.757);
    expect(emitted([[0, 30], [15, 0], [0, -40], [-15, 0]])).toBe(13.791);
  });

  test("ceil-3dp edge: exact-degeneracy rect keeps its sliver band", () => {
    // Rect width 6.35 at EM6.35 (genWallOff 3.175): collapse
    // reads 3.201, above the wall offset — the documented
    // exact-degeneracy over-charge band (pocketCuttingRings),
    // unchanged by the pinch guard.
    const c = emitted([[0, 0], [6.35, 0], [6.35, 20], [0, 20]]);
    expect(c).toBe(3.201);
    expect(c).toBeGreaterThan(3.175);
  });
});
