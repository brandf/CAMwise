// loopShrink: exact 2*pi for fully-curved loops (V4.24 slice 6,
// port of V3 finding-6 (l), commit 508f442).
//
// The per-vertex sum 2*tan(turn/2) only approaches 2*pi
// asymptotically — for the 12-point circle it reads 6.431, not
// 2*pi = 6.283. A loop with no straight run and no single turn
// above the densification step (30deg for the 12-sample circle)
// is fully curved, so it returns 2*pi exactly
// (turning-tangent theorem). The turn cap is the discriminator:
// a sparse 4-point rectangle also has no zero turn, but its
// 90deg corner turns exceed 30deg, so it falls through to the
// per-vertex sum (8.0).
import { describe, expect, test } from "bun:test";
import {
  loopShrink,
  filletedTipArcs,
  kinkedChildContour,
  hairpinArcFactor,
  concaveNotchShrink,
  contourFactors,
  segEnds,
  pocketNotches,
  filledKinkContour,
  polyArea,
  polySignedArea,
  type ClassSeg,
} from "./segments.ts";
import type { Pt } from "./loops.ts";

function circlePts(n: number, r = 30): Pt[] {
  const pts: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    pts.push({ x: r * Math.cos(a), y: r * Math.sin(a) });
  }
  return pts;
}

describe("loopShrink fully-curved loops (V4.24 slice 6)", () => {
  test("12-point circle returns exactly 2*pi", () => {
    expect(loopShrink(circlePts(12))).toBe(2 * Math.PI);
  });

  test("25-point circle returns exactly 2*pi", () => {
    expect(loopShrink(circlePts(25))).toBe(2 * Math.PI);
  });

  test("ellipse returns exactly 2*pi", () => {
    const pts: Pt[] = [];
    for (let i = 0; i < 24; i++) {
      const a = (2 * Math.PI * i) / 24;
      pts.push({ x: 30 * Math.cos(a), y: 15 * Math.sin(a) });
    }
    expect(loopShrink(pts)).toBe(2 * Math.PI);
  });

  test("4-point rectangle falls through to the per-vertex sum (8.0)", () => {
    const rect: Pt[] = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 60 },
      { x: 0, y: 60 },
    ];
    expect(Math.abs(loopShrink(rect) - 8.0)).toBeLessThan(1e-9);
  });

  test("L-shape falls through to the per-vertex sum (8.0)", () => {
    const ell: Pt[] = [
      { x: 0, y: 0 },
      { x: 60, y: 0 },
      { x: 60, y: 20 },
      { x: 20, y: 20 },
      { x: 20, y: 60 },
      { x: 0, y: 60 },
    ];
    expect(Math.abs(loopShrink(ell) - 8.0)).toBeLessThan(1e-9);
  });

  test("faithful rounded rect (12 samples per edge) keeps its straight-run zeroes and reads 8.0", () => {
    // As wire_sample_points emits: 12 samples per edge, edge end
    // excluded (next edge's first sample is the junction vertex).
    const pts: Pt[] = [];
    for (let i = 0; i < 12; i++) pts.push({ x: 10 + (80 * i) / 12, y: 0 });
    for (let i = 0; i < 12; i++) {
      const a = (-90 + (90 * i) / 12) * (Math.PI / 180);
      pts.push({ x: 90 + 10 * Math.cos(a), y: 10 + 10 * Math.sin(a) });
    }
    for (let i = 0; i < 12; i++) pts.push({ x: 100, y: 10 + (40 * i) / 12 });
    for (let i = 0; i < 12; i++) {
      const a = ((90 * i) / 12) * (Math.PI / 180);
      pts.push({ x: 90 + 10 * Math.cos(a), y: 50 + 10 * Math.sin(a) });
    }
    for (let i = 0; i < 12; i++) pts.push({ x: 90 - (80 * i) / 12, y: 60 });
    for (let i = 0; i < 12; i++) {
      const a = (90 + (90 * i) / 12) * (Math.PI / 180);
      pts.push({ x: 10 + 10 * Math.cos(a), y: 50 + 10 * Math.sin(a) });
    }
    for (let i = 0; i < 12; i++) pts.push({ x: 0, y: 50 - (40 * i) / 12 });
    for (let i = 0; i < 12; i++) {
      const a = (180 + (90 * i) / 12) * (Math.PI / 180);
      pts.push({ x: 10 + 10 * Math.cos(a), y: 10 + 10 * Math.sin(a) });
    }
    expect(Math.abs(loopShrink(pts) - 8.0)).toBeLessThan(1e-9);
  });

  test("mixed loop with a straight run is unchanged (D-shape)", () => {
    // Semicircle + diameter: the straight run keeps its zero
    // turn, so the 2*pi early return never fires and the
    // per-vertex/run sum stands (7.8924, as on the base tree).
    const pts: Pt[] = [];
    for (let i = 0; i <= 6; i++) {
      const a = (i / 6) * Math.PI;
      pts.push({ x: 10 * Math.cos(a), y: 10 * Math.sin(a) });
    }
    pts.push({ x: -10, y: 0 });
    expect(loopShrink(pts)).toBeCloseTo(7.89239341567605, 9);
  });

  test("sharp small-turn vertex takes the per-vertex sum, not 2*pi", () => {
    // House shape: a rectangle with a peaked top. The peak
    // vertex turns 22.62deg (< 30deg, smaller than the step),
    // but the 90deg corners exceed the cap, so the loop falls
    // through to the per-vertex sum. Hand-computed: two 90deg
    // corners at 2.0 each; the peak turn has tan(turn/2) = 0.2
    // exactly (cos = 12/13, sin = 5/13), contributing 0.4; the
    // two shoulder turns are atan(5) each, 2*tan(turn/2) =
    // 2*(sqrt(26)-1)/5 = 1.639608 each. Total 7.679216 — not
    // 2*pi, and the peak's error vs the exact turning is
    // third-order, negligible.
    const house: Pt[] = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 60 },
      { x: 50, y: 70 },
      { x: 0, y: 60 },
    ];
    expect(loopShrink(house)).toBeCloseTo(7.679216, 5);
  });
});

// hairpinArcFactor (v426hairpinsteiner): the arc-regime factor
// F in contour = P - F*d once a hairpin tip's join flips from
// far miter to arc excursion. Measured against offsetLoop
// (battery v426hairpinsteiner §0): spike hw0.1/L13.9 F0.902
// dMin0.138 (flown contour 104.735 at d3.175), hw2/L20 F1.438
// dMin3.137, notch F8.844, two-spike F-6.198. No hairpin (rect,
// circle) and a long-edged acute triangle (flip d~13.2, past
// plan tools) return null.
describe("hairpinArcFactor (v426hairpinsteiner)", () => {
  const spike = (hw: number, L: number): Pt[] => [
    { x: 30, y: 30 }, { x: 50, y: 30 }, { x: 50, y: 50 },
    { x: 40 + hw, y: 50 }, { x: 40, y: 50 + L }, { x: 40 - hw, y: 50 },
    { x: 30, y: 50 },
  ];

  test("spike-body: factor 0.901, flip radius 0.138", () => {
    const h = hairpinArcFactor(spike(0.1, 13.9))!;
    expect(h.factor).toBeCloseTo(0.901, 3);
    expect(h.dMin).toBeCloseTo(0.138, 3);
  });

  test("wide spike: factor 1.438, flip radius 3.137", () => {
    const h = hairpinArcFactor(spike(2, 20))!;
    expect(h.factor).toBeCloseTo(1.438, 3);
    expect(h.dMin).toBeCloseTo(3.137, 3);
  });

  test("notch (concave hairpin): factor 8.844", () => {
    const notch: Pt[] = [
      { x: 30, y: 30 }, { x: 50, y: 30 }, { x: 50, y: 50 },
      { x: 40.1, y: 50 }, { x: 40, y: 36.1 }, { x: 39.9, y: 50 },
      { x: 30, y: 50 },
    ];
    const h = hairpinArcFactor(notch)!;
    expect(h.factor).toBeCloseTo(8.844, 3);
    expect(h.dMin).toBeCloseTo(0.138, 3);
  });

  test("two spikes: negative factor (contour longer than perimeter)", () => {
    const two: Pt[] = [
      { x: 20, y: 20 }, { x: 60, y: 20 }, { x: 60, y: 40 },
      { x: 50.1, y: 40 }, { x: 50, y: 54 }, { x: 49.9, y: 40 },
      { x: 30.1, y: 40 }, { x: 30, y: 54 }, { x: 29.9, y: 40 },
      { x: 20, y: 40 },
    ];
    expect(hairpinArcFactor(two)!.factor).toBeCloseTo(-6.198, 3);
  });

  test("winding-independent: CW spike reads the same factor", () => {
    const cw = [...spike(0.1, 13.9)].reverse();
    const h = hairpinArcFactor(cw)!;
    expect(h.factor).toBeCloseTo(0.901, 3);
    expect(h.dMin).toBeCloseTo(0.138, 3);
  });

  test("no hairpin: rectangle and circle return null", () => {
    expect(hairpinArcFactor([
      { x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 },
    ])).toBeNull();
    expect(hairpinArcFactor(circlePts(12))).toBeNull();
  });

  test("long-edged acute triangle flips past plan tools: null", () => {
    // Tip turn 2.942 but edges ~100: flip radius ~13.2 > 12.7,
    // the linear contour is exact at every plan tool.
    expect(hairpinArcFactor([
      { x: 30, y: 20 }, { x: 50, y: 20 }, { x: 40, y: 120 },
    ])).toBeNull();
  });
});

// Degenerate emission (shrinkguard §4.1, v426degenerateshrinkemit):
// a hairpin/slit loop's turn approaches pi and 2*tan(run/2)
// explodes (kookabus P02 fresh shrink ~7.06e15; the slit below
// reads 3.27e16 on the base tree). Every estimator consumer now
// guards (toolplan shrinkFactor: implausible -> Steiner 2*pi per
// loop), but the classifier still EMITS the exploded value on
// pocket / loop_rings / child_outers / THROUGH_CUT ests and the
// merge sums it across wires — so a merged degenerate+legit layer
// loses the legit loop's exact shrink to the all-Steiner
// fallback, and any future consumer must re-derive the guard.
// Emission stops at the source: a loop whose raw shrink exceeds
// the consumer plausibility cap (1000 per loop, a 0.23-degree
// interior angle) emits the Steiner factor 2*pi — exactly what
// shrinkFactor already prices for it, so single-loop prices are
// unmoved and merged layers keep per-loop exactness.
describe("loopShrink degenerate emission (shrinkguard §4.1)", () => {
  const slit: Pt[] = [
    { x: 0, y: 0 },
    { x: 40, y: 0 },
    { x: 40, y: 8 },
    { x: 20, y: 8 },
    { x: 20, y: 20 },
    { x: 20, y: 8 },
    { x: 0, y: 8 },
  ];
  const rect: Pt[] = [
    { x: 0, y: 0 },
    { x: 40, y: 0 },
    { x: 40, y: 8 },
    { x: 0, y: 8 },
  ];
  // Spike of half-width w on a 60x40 body, 30 tall: raw shrink
  // measured on the base tree (w=1: 64.131, w=0.5: 124.066,
  // w=0.1: 604.013, w=0.05: 1204.007).
  const spike = (w: number): Pt[] => [
    { x: 0, y: 0 },
    { x: 60, y: 0 },
    { x: 60, y: 40 },
    { x: 30 + w, y: 40 },
    { x: 30, y: 70 },
    { x: 30 - w, y: 40 },
    { x: 0, y: 40 },
  ];

  test("slit (exact-pi turn) emits Steiner 2*pi, not ~3.27e16", () => {
    expect(loopShrink(slit)).toBe(2 * Math.PI);
  });

  test("near-hairpin emits Steiner 2*pi, not ~4.8e8", () => {
    const hairpin: Pt[] = [
      { x: 0, y: 0 },
      { x: 40, y: 0 },
      { x: 40, y: 8 },
      { x: 20, y: 8 },
      { x: 20 + 1e-7, y: 20 },
      { x: 20 - 1e-7, y: 8 },
      { x: 0, y: 8 },
    ];
    expect(loopShrink(hairpin)).toBe(2 * Math.PI);
  });

  test("spike past the 1000 cap emits Steiner 2*pi (raw 1204.007)", () => {
    expect(loopShrink(spike(0.05))).toBe(2 * Math.PI);
  });

  test("merged degenerate+legit keeps the legit loop exact (2*pi + 8)", () => {
    // The merge sums shrink across wires; per-loop emission
    // means the sum is Steiner for the slit plus the rect's
    // exact 8 — not the exploded sum the consumer guard would
    // replace with 2*pi per loop (4*pi), losing the rect.
    expect(loopShrink(slit) + loopShrink(rect)).toBeCloseTo(2 * Math.PI + 8, 9);
  });

  test("plausible-but-large spike is untouched (raw 604.013 < cap)", () => {
    expect(loopShrink(spike(0.1))).toBeCloseTo(604.0133111111586, 9);
  });

  test("legit spike and rect are untouched (64.131 / 8.0)", () => {
    expect(loopShrink(spike(1))).toBeCloseTo(64.13111172805222, 9);
    expect(Math.abs(loopShrink(rect) - 8.0)).toBeLessThan(1e-9);
  });
});

// contourFactors (V4.24 facing contour-shrink): the (sharp, arcs)
// pair estFacing prices the generator's offsetLoop contour with.
// Unlike loopShrink, whose curved-run rule is the MITER value
// (2*tan(run/2) — it reads 8.0 on any rounded outline), the arc
// rule here is the arc's angle: a rounded rect reads sharp 0
// with four [pi/2, r] arcs (factor 2*pi), a sharp rectangle
// reads sharp 8 with no arcs. Arc angles are degrees, CCW span
// (the ClassSeg contract); sweeps come back in radians, signed
// in traversal direction. Expectations are the DXF-measured
// values (battery_v424facing_shrink §1), cross-checked against
// offsetLoop over the tool-radius sweep in the probe
// verify_contour_factors.ts (exact to 1e-6 on all 13 real
// outlines).
describe("contourFactors (V4.24 facing contour-shrink)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line",
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  });
  const arc = (cx: number, cy: number, r: number, a0: number, a1: number): ClassSeg => ({
    kind: "arc",
    c: { x: cx, y: cy },
    r,
    a0,
    a1,
  });
  // 30x20 sharp rectangle (eight_parts P08).
  const rect: ClassSeg[] = [
    line(0, 0, 30, 0),
    line(30, 0, 30, 20),
    line(30, 20, 0, 20),
    line(0, 20, 0, 0),
  ];
  // 120x80 rounded rect, R8 corners (machined): lines end where
  // the arcs start; arcs stored CCW (a0 -> a1).
  const rounded: ClassSeg[] = [
    line(8, 0, 112, 0),
    arc(112, 8, 8, -90, 0),
    line(120, 8, 120, 72),
    arc(112, 72, 8, 0, 90),
    line(112, 80, 8, 80),
    arc(8, 72, 8, 90, 180),
    line(0, 72, 0, 8),
    arc(8, 8, 8, 180, 270),
  ];

  test("sharp rectangle reads sharp 8, no arcs", () => {
    const f = contourFactors(rect);
    expect(f.sharp).toBeCloseTo(8, 9);
    expect(f.arcs).toEqual([]);
  });

  test("rounded rect reads sharp 0, four quarter-circle arcs", () => {
    const f = contourFactors(rounded);
    expect(f.sharp).toBeCloseTo(0, 9);
    expect(f.arcs).toEqual([
      [Math.PI / 2, 8],
      [Math.PI / 2, 8],
      [Math.PI / 2, 8],
      [Math.PI / 2, 8],
    ]);
  });

  test("lone full-circle arc reads sharp 0, one [2pi, r] arc", () => {
    const f = contourFactors([arc(0, 0, 50, 0, 360)]);
    expect(f.sharp).toBe(0);
    expect(f.arcs).toEqual([[2 * Math.PI, 50]]);
  });

  test("lone partial arc reads sharp 0, not 2*tan(pi/2) (V4.14 follow-up (b))", () => {
    // A single arc has no junction with itself: the wrap-around
    // "next" seg is the arc itself, and the next-entry lookup
    // picks the exit end (distance 0), so the turn compares the
    // exit tangent with its own negation — a spurious ±π whose
    // tan is 2*tan(pi/2) = 32662478706390740. A circle has no
    // sharp corner; the factor is 0 and the arc entry carries
    // the CCW sweep in radians. Reproduced first-hand on the
    // base: every lone partial arc (90/180/270 deg) reads
    // ±32662478706390740, as does the DXF facing-layer
    // single-arc loop (eight_parts P01 r30, a0=0, a1=2π rad
    // read as degrees — see the next test).
    for (const [a0, a1, sweep] of [
      [0, 90, Math.PI / 2],
      [0, 180, Math.PI],
      [0, 270, (3 * Math.PI) / 2],
    ] as const) {
      const f = contourFactors([arc(0, 0, 50, a0, a1)]);
      expect(f.sharp).toBe(0);
      expect(f.arcs).toEqual([[sweep, 50]]);
      expect(f.round).toBe(0);
      expect(f.roundJoins).toEqual([]);
    }
  });

  test("DXF single-arc circle loop reads sharp 0 (V4.14 follow-up (b))", () => {
    // The exact reported loop, first-hand: readDxfLoops on the
    // eight_parts facing DXF returns one Seg arc a0=0, a1=2π
    // (radians — a full circle in Seg terms); read as a ClassSeg
    // (degrees) it is a 6.283° arc, below the 360° guard, and
    // the base returns sharp +32662478706390740 with arcs
    // [[-0.10966, 30]]. The factor is 0; the arc entry carries
    // the 6.283° sweep in radians.
    const f = contourFactors([arc(56.35, 56.35, 30, 0, 2 * Math.PI)]);
    expect(f.sharp).toBe(0);
    expect(f.arcs).toHaveLength(1);
    expect(f.arcs[0]![0]).toBeCloseTo(0.1096622711232147, 12);
    expect(f.arcs[0]![1]).toBe(30);
    expect(f.round).toBe(0);
    expect(f.roundJoins).toEqual([]);
  });

  test("lone line reads sharp 0 (V4.14 follow-up (b))", () => {
    // Same degenerate self-junction: a single line's exit
    // tangent is compared with its own negation — the base
    // reads +32662478706390740. One segment has no junction.
    const f = contourFactors([line(0, 0, 10, 0)]);
    expect(f.sharp).toBe(0);
    expect(f.arcs).toEqual([]);
    expect(f.round).toBe(0);
    expect(f.roundJoins).toEqual([]);
  });

  test("L-shape reads sharp 8 (two reflex corners cancel two convex ones)", () => {
    // 40x40 with a 20x20 bite: 4 convex 90deg turns (+2 each)
    // and 2 reflex -90deg turns (-2 each) — the miter sum is 8.
    const l: ClassSeg[] = [
      line(0, 0, 40, 0),
      line(40, 0, 40, 40),
      line(40, 40, 20, 40),
      line(20, 40, 20, 20),
      line(20, 20, 0, 20),
      line(0, 20, 0, 0),
    ];
    const f = contourFactors(l);
    expect(f.sharp).toBeCloseTo(8, 9);
    expect(f.arcs).toEqual([]);
  });

  test("CW-wound loop normalises to the same factors", () => {
    // The same rounded rect, listed in reverse with each seg's
    // ends swapped (arcs keep their CCW span — the traversal
    // direction comes from the chaining, not the angle order).
    const cw: ClassSeg[] = [...rounded].reverse().map((s) =>
      s.kind === "line"
        ? { kind: "line" as const, p1: s.p2, p2: s.p1 }
        : s,
    );
    const f = contourFactors(cw);
    expect(f.sharp).toBeCloseTo(0, 9);
    expect(f.arcs).toEqual([
      [Math.PI / 2, 8],
      [Math.PI / 2, 8],
      [Math.PI / 2, 8],
      [Math.PI / 2, 8],
    ]);
  });

  test("stadium reads sharp 0, two semicircle arcs", () => {
    const st: ClassSeg[] = [
      line(5, 0, 15, 0),
      arc(15, 5, 5, -90, 90),
      line(15, 10, 5, 10),
      arc(5, 5, 5, 90, 270),
    ];
    const f = contourFactors(st);
    expect(f.sharp).toBeCloseTo(0, 9);
    expect(f.arcs).toEqual([
      [Math.PI, 5],
      [Math.PI, 5],
    ]);
  });

  test("concave arc reads a negative sweep, sharp 12", () => {
    // 40x30 rect with a semicircular bite (r=5) in the top edge:
    // the bite's arc is concave (sweep -pi) and its two junctions
    // each turn +90deg (the outline turns INTO the bite), so the
    // sharp sum is 4 corners x 2 + 2 x 2 = 12. The arc is stored
    // with its CCW span (180 -> 0) and entered at a1, so it
    // traverses clockwise.
    const bite: ClassSeg[] = [
      line(0, 0, 40, 0),
      line(40, 0, 40, 30),
      line(40, 30, 25, 30),
      arc(20, 30, 5, 180, 0),
      line(15, 30, 0, 30),
      line(0, 30, 0, 0),
    ];
    const f = contourFactors(bite);
    expect(f.sharp).toBeCloseTo(12, 9);
    expect(f.arcs).toEqual([[-Math.PI, 5]]);
  });

  test("triangle reads sharp ~10.392 (three 120deg turns)", () => {
    const tri: ClassSeg[] = [
      line(0, 0, 30, 0),
      line(30, 0, 15, 30 * Math.sin(Math.PI / 3)),
      line(15, 30 * Math.sin(Math.PI / 3), 0, 0),
    ];
    const f = contourFactors(tri);
    expect(f.sharp).toBeCloseTo(3 * 2 * Math.tan(Math.PI / 3), 9);
    expect(f.arcs).toEqual([]);
  });
});

// contourFactors roundJoins (V4.14 follow-up (a)): the per-junction
// form of `round` — [θ, dMax] per convex line-line junction, dMax
// the largest tool radius at which the generator emits the join
// arc there (bisection on the generator's gouge guard). A free
// corner's dMax is ~half the part size (the arc reaches the far
// wall); a corner shadowed by a nearby wall reads the wall
// distance: dMax = (wall + 0.05)/2. Expectations are analytic
// (the guard threshold), cross-checked against offsetLoop in the
// verify_round sweep (exact to 1e-6 on all 13 real outlines).
describe("contourFactors roundJoins (V4.14 follow-up (a))", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line",
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  });

  test("20x20 square: four joins, dMax (20+0.05)/2", () => {
    const sq: ClassSeg[] = [
      line(0, 0, 20, 0),
      line(20, 0, 20, 20),
      line(20, 20, 0, 20),
      line(0, 20, 0, 0),
    ];
    const f = contourFactors(sq);
    expect(f.round).toBeCloseTo(4 * (Math.PI / 2 + 2), 9);
    expect(f.roundJoins.length).toBe(4);
    for (const [theta, dMax] of f.roundJoins) {
      expect(theta).toBeCloseTo(Math.PI / 2, 9);
      expect(dMax).toBeCloseTo(10.025, 2);
    }
  });

  test("4 mm notch: the two notch joins read 2.026, the free corners stay free", () => {
    // The P02 shape in miniature: 40x20 with a 4 mm-deep notch on
    // the east edge. The notch's outer corners (40,5) and (40,15)
    // are convex joins shadowed by the opposite notch wall 4 mm
    // away, so the guard refuses them at d ≥ (4+0.05)/2 = 2.025
    // (the inner corners (36,5)/(36,15) are concave — no join).
    // The bottom/top outer corners (40,0)/(40,20) are shadowed
    // in turn by the notch's outer corners 5 mm away (dMax 2.525);
    // only the far corners (0,20)/(0,0) are free at every tool
    // radius the plan uses. Wire order: (40,0), (40,5), (40,15),
    // (40,20), (0,20), (0,0).
    const notch: ClassSeg[] = [
      line(0, 0, 40, 0),
      line(40, 0, 40, 5),
      line(40, 5, 36, 5),
      line(36, 5, 36, 15),
      line(36, 15, 40, 15),
      line(40, 15, 40, 20),
      line(40, 20, 0, 20),
      line(0, 20, 0, 0),
    ];
    const f = contourFactors(notch);
    expect(f.round).toBeCloseTo(6 * (Math.PI / 2 + 2), 9);
    expect(f.roundJoins.length).toBe(6);
    expect(f.roundJoins[0]![1]).toBeCloseTo(2.525, 2);
    expect(f.roundJoins[1]![1]).toBeCloseTo(2.026, 2);
    expect(f.roundJoins[2]![1]).toBeCloseTo(2.026, 2);
    expect(f.roundJoins[3]![1]).toBeCloseTo(2.525, 2);
    for (const k of [4, 5]) {
      expect(f.roundJoins[k]![0]).toBeCloseTo(Math.PI / 2, 9);
      expect(f.roundJoins[k]![1]).toBeGreaterThan(6.35);
    }
  });

  test("rounded rect and circle: no line-line junctions, no joins", () => {
    const rounded: ClassSeg[] = [
      line(8, 0, 112, 0),
      { kind: "arc", c: { x: 112, y: 8 }, r: 8, a0: -90, a1: 0 },
      line(120, 8, 120, 72),
      { kind: "arc", c: { x: 112, y: 72 }, r: 8, a0: 0, a1: 90 },
      line(112, 80, 8, 80),
      { kind: "arc", c: { x: 8, y: 72 }, r: 8, a0: 90, a1: 180 },
      line(0, 72, 0, 8),
      { kind: "arc", c: { x: 8, y: 8 }, r: 8, a0: 180, a1: 270 },
    ];
    expect(contourFactors(rounded).roundJoins).toEqual([]);
    expect(contourFactors([{ kind: "circle", c: { x: 0, y: 0 }, r: 50 }]).roundJoins).toEqual([]);
  });
});

// contourFactors swing dMax (v426swingprice): the per-arc form
// of the vanished-arc swing price — a third element on the arc
// entry, dMax the largest tool radius at which the generator
// emits the swing there (bisection on the generator's gouge
// guard), carried only when dMax <= 2r. A 40x11 rounded rect's
// r=4 corners are shadowed by the opposite arc's endpoint
// (5.0 mm from the arc centre): the guard flips at R ~4.525
// (analytic 5-rho = R-0.05, sample grid shifts it slightly),
// so EM9.53 (R=4.7625) flies the miter and must price no
// swing, while R=4.4 swings. A free corner (40x40) swings
// throughout (r, 2r] and stays a pair. Expectations are
// analytic (the guard threshold), cross-checked against
// offsetLoop in the probe sweep (660 HxR cases, 0 mismatches).
describe("contourFactors swing dMax (v426swingprice)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line",
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  });
  const roundedRect = (H: number): ClassSeg[] => [
    line(4, 0, 36, 0),
    { kind: "arc", c: { x: 36, y: 4 }, r: 4, a0: -90, a1: 0 },
    line(40, 4, 40, H - 4),
    { kind: "arc", c: { x: 36, y: H - 4 }, r: 4, a0: 0, a1: 90 },
    line(36, H, 4, H),
    { kind: "arc", c: { x: 4, y: H - 4 }, r: 4, a0: 90, a1: 180 },
    line(0, H - 4, 0, 4),
    { kind: "arc", c: { x: 4, y: 4 }, r: 4, a0: 180, a1: 270 },
  ];

  test("40x11 r4: four shadowed arcs read dMax ~4.525", () => {
    const f = contourFactors(roundedRect(11));
    expect(f.arcs.length).toBe(4);
    for (const arc of f.arcs) {
      expect(arc.length).toBe(3);
      expect(arc[0]).toBeCloseTo(Math.PI / 2, 9);
      expect(arc[1]).toBe(4);
      expect(arc[2]).toBeCloseTo(4.525, 2);
    }
  });

  test("40x14 r4: dMax ~5.631 (EM9.53 swings, EM12.70 refused)", () => {
    for (const arc of contourFactors(roundedRect(14)).arcs) {
      expect(arc.length).toBe(3);
      expect(arc[2]).toBeCloseTo(5.631, 2);
    }
  });

  test("40x40 r4: free arcs stay pairs (no dMax owed)", () => {
    expect(contourFactors(roundedRect(40)).arcs).toEqual([
      [Math.PI / 2, 4],
      [Math.PI / 2, 4],
      [Math.PI / 2, 4],
      [Math.PI / 2, 4],
    ]);
  });

  test("CW-wound 40x11 reads the same dMax", () => {
    const cw: ClassSeg[] = [...roundedRect(11)].reverse().map((s) =>
      s.kind === "line" ? { kind: "line" as const, p1: s.p2, p2: s.p1 } : s,
    );
    const f = contourFactors(cw);
    expect(f.arcs.length).toBe(4);
    for (const arc of f.arcs) {
      expect(arc.length).toBe(3);
      expect(arc[2]).toBeCloseTo(4.525, 2);
    }
  });
});

// contourFactors kinkJoins (v426kinkstub, miterkinkprice §4.1):
// a surviving arc whose line neighbours kink by delta (the
// neighbour direction turns delta past the arc tangent) takes
// a round-join detour at the kink junction — stubs plus a join
// arc of radius toolR around the vertex — when the offset
// curves' intersection stands off the vertex by more than
// toolR + 0.01 and the join arc passes the gouge guard. The
// detour is longer than the miter baseline the sharp sum
// prices by toolR*(delta + 2*tan(delta/2)) per junction (the
// round-join term), and emission is a WINDOW in tool radius:
// kink8 (r4) flies the detour at R3/3.5 (est under by
// 1.68/1.96 mm/level on the base, both junctions) but not at
// R2.5 or R3.9; kink12.5 flies it at R2/2.5/3 (under by
// 1.75/2.19/2.63) but not R3.5 (gouge guard — the join arc
// nears the arc's other neighbour line). kinkJoins carries
// [delta, dMin, dMax] per emitting junction, the window edges
// bisected on the generator's own emission predicate
// (intersection stand-off, detour on-segment, gouge guard —
// the contour_round_joins pattern). Expectations are the
// probe-measured windows (battery_v426kinkstub §0, predicate
// vs flown offsetLoop sweep), cross-checked against flown
// lengths there. RED on the base: kinkJoins is an empty stub.
describe("contourFactors kinkJoins (v426kinkstub)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line",
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  });
  const arc = (cx: number, cy: number, r: number, a0: number, a1: number): ClassSeg => ({
    kind: "arc",
    c: { x: cx, y: cy },
    r,
    a0,
    a1,
  });
  // 40x40 box, one r4 quarter arc, both line neighbours kinked
  // d degrees past tangent (the miterkinkprice probe shape).
  const kink = (d: number): ClassSeg[] => {
    const t = Math.tan((d * Math.PI) / 180);
    return [
      line(0, 36 * t, 36, 0),
      arc(36, 4, 4, -90, 0),
      line(40, 4, 40 - 36 * t, 40),
      line(40 - 36 * t, 40, 0, 40),
      line(0, 40, 0, 36 * t),
    ];
  };

  test("kink8: two junctions, window ~[2.592, 3.581]", () => {
    const f = contourFactors(kink(8));
    expect(f.kinkJoins.length).toBe(2);
    for (const [delta, dMin, dMax] of f.kinkJoins) {
      expect(delta).toBeCloseTo((8 * Math.PI) / 180, 9);
      expect(dMin).toBeCloseTo(2.592, 2);
      expect(dMax).toBeCloseTo(3.581, 2);
    }
  });

  test("kink12.5: two junctions, window ~[1.369, 3.389]", () => {
    const f = contourFactors(kink(12.5));
    expect(f.kinkJoins.length).toBe(2);
    for (const [delta, dMin, dMax] of f.kinkJoins) {
      expect(delta).toBeCloseTo((12.5 * Math.PI) / 180, 9);
      expect(dMin).toBeCloseTo(1.369, 2);
      expect(dMax).toBeCloseTo(3.389, 2);
    }
  });

  test("kink5: no window at any radius (stand-off never clears before the guard)", () => {
    expect(contourFactors(kink(5)).kinkJoins).toEqual([]);
  });

  test("tangent neighbours: no kink joins", () => {
    expect(contourFactors(kink(0)).kinkJoins).toEqual([]);
  });

  test("CW-wound kink8 reads the same windows", () => {
    const cw: ClassSeg[] = [...kink(8)].reverse().map((s) =>
      s.kind === "line" ? { kind: "line" as const, p1: s.p2, p2: s.p1 } : s,
    );
    const f = contourFactors(cw);
    expect(f.kinkJoins.length).toBe(2);
    for (const [delta, dMin, dMax] of f.kinkJoins) {
      expect(delta).toBeCloseTo((8 * Math.PI) / 180, 9);
      expect(dMin).toBeCloseTo(2.592, 2);
      expect(dMax).toBeCloseTo(3.581, 2);
    }
  });

  test("arc-arc kink12.5 (r4+r6): one junction, window ~[1.236, 2.746]", () => {
    const u = { x: Math.cos(-Math.PI / 4), y: Math.sin(-Math.PI / 4) };
    const J = { x: 36 + 4 * u.x, y: 4 + 4 * u.y };
    const a = -Math.PI / 4 + (12.5 * Math.PI) / 180;
    const w = { x: Math.cos(a), y: Math.sin(a) };
    const c2 = { x: J.x - 6 * w.x, y: J.y - 6 * w.y };
    const ex = c2.x + 6;
    const shape: ClassSeg[] = [
      line(0, 0, 36, 0),
      arc(36, 4, 4, -90, -45),
      arc(c2.x, c2.y, 6, (a * 180) / Math.PI, 0),
      line(ex, c2.y, ex, 40),
      line(ex, 40, 0, 40),
      line(0, 40, 0, 0),
    ];
    const f = contourFactors(shape);
    expect(f.kinkJoins.length).toBe(1);
    const [delta, dMin, dMax] = f.kinkJoins[0]!;
    expect(delta).toBeCloseTo((12.5 * Math.PI) / 180, 9);
    expect(dMin).toBeCloseTo(1.236, 2);
    expect(dMax).toBeCloseTo(2.746, 2);
  });

  test("concave fillet kink20 (r6): two junctions, window ~[0.686, 10.025]", () => {
    const cd = Math.cos((20 * Math.PI) / 180);
    const sd = Math.sin((20 * Math.PI) / 180);
    const entryStart = { x: 26 + 14 * cd, y: 20 - 14 * sd };
    const exitEnd = { x: 20 - 14 * sd, y: 26 + 14 * cd };
    const shape: ClassSeg[] = [
      line(0, 0, 40, 0),
      line(40, 0, entryStart.x, entryStart.y),
      line(entryStart.x, entryStart.y, 26, 20),
      arc(26, 26, 6, 180, 270),
      line(20, 26, exitEnd.x, exitEnd.y),
      line(exitEnd.x, exitEnd.y, exitEnd.x, 44),
      line(exitEnd.x, 44, 0, 44),
      line(0, 44, 0, 0),
    ];
    const f = contourFactors(shape);
    expect(f.kinkJoins.length).toBe(2);
    for (const [delta, dMin, dMax] of f.kinkJoins) {
      expect(delta).toBeCloseTo((20 * Math.PI) / 180, 9);
      expect(dMin).toBeCloseTo(0.686, 2);
      expect(dMax).toBeCloseTo(10.025, 2);
    }
  });
});

// contourFactors swing emission interval (v426swingnontangent,
// swingprice §4.1): the generator emits the vanished-arc swing
// only where its full emission geometry passes — natural ends
// of the offset neighbours on the rho circle, miter on both
// offset neighbour segs, neighbour survival, gouge guard —
// not just the guard, and not only for tangent line
// neighbours. A kink delta at a junction makes the natural-end
// deviation sqrt(rho^2+2Rr(1-cos delta))-rho, decreasing in
// R: refusal is a LOWER bound (dMin) as well as the guard's
// upper bound (dMax), so the entry may carry a fourth element
// [theta, r, dMax, dMin]. Measured flown-vs-est in
// battery_v426swingnontangent §0: delta=5deg never emits
// (EM9.53 over-price +5.312 mm/level), delta=2deg emits only
// R>=~5.282 (refused EM9.53 +5.180, exact R6), a tangent r10
// arc neighbour swings exact to R5.6 then guard-refuses
// (flip (5.6,5.65), R6 over-price +12.687), adjacent r4+r6
// flips in (4.4,4.6), a concave fillet neighbour swings exact
// to R6 and refuses by R7.9. On the base tree every one of
// these arcs is a pair (no dMax carried) — RED.
describe("contourFactors swing emission interval (v426swingnontangent)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line",
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  });
  const arc = (cx: number, cy: number, r: number, a0: number, a1: number): ClassSeg => ({
    kind: "arc",
    c: { x: cx, y: cy },
    r,
    a0,
    a1,
  });
  // r4 theta90 corner, both line neighbours kinked by delta.
  const kink = (deltaDeg: number): ClassSeg[] => {
    const t = Math.tan((deltaDeg * Math.PI) / 180);
    return [
      line(0, 36 * t, 36, 0),
      arc(36, 4, 4, -90, 0),
      line(40, 4, 40 - 36 * t, 40),
      line(40 - 36 * t, 40, 0, 40),
      line(0, 40, 0, 36 * t),
    ];
  };
  // Tangent r10 arc + tangent line neighbours, r4 theta45.
  const arcNeighbour = (): ClassSeg[] => {
    const u = { x: Math.cos(-Math.PI / 4), y: Math.sin(-Math.PI / 4) };
    const J = { x: 30 + 10 * u.x, y: 10 + 10 * u.y };
    const cB = { x: J.x - 4 * u.x, y: J.y - 4 * u.y };
    const ex = cB.x + 4;
    return [
      line(0, 0, 30, 0),
      arc(30, 10, 10, -90, -45),
      arc(cB.x, cB.y, 4, -45, 0),
      line(ex, cB.y, ex, 40),
      line(ex, 40, 0, 40),
      line(0, 40, 0, 0),
    ];
  };

  test("kink delta=5deg: never emits, dMax = r", () => {
    const f = contourFactors(kink(5));
    expect(f.arcs.length).toBe(1);
    expect(f.arcs[0]!.length).toBe(3);
    expect(f.arcs[0]![0]).toBeCloseTo(Math.PI / 2, 9);
    expect(f.arcs[0]![1]).toBe(4);
    expect(f.arcs[0]![2]).toBe(4);
  });

  test("kink delta=2deg: emission interval [dMin ~5.282, dMax = 2r]", () => {
    const f = contourFactors(kink(2));
    expect(f.arcs.length).toBe(1);
    const a = f.arcs[0] as number[];
    expect(a.length).toBe(4);
    expect(a[2]).toBeCloseTo(8, 6);
    expect(a[3]).toBeCloseTo(5.282, 2);
  });

  test("tangent arc neighbour r10: guard dMax ~5.601; r10 arc never swings", () => {
    const f = contourFactors(arcNeighbour());
    expect(f.arcs.length).toBe(2);
    // r10 arc: its r4 neighbour drops first (gap 2), so its
    // own swing can never emit — dMax = r.
    expect(f.arcs[0]).toEqual([Math.PI / 4, 10, 10]);
    expect(f.arcs[1]!.length).toBe(3);
    expect(f.arcs[1]![2]).toBeCloseTo(5.601, 2);
  });

  test("CW-wound arc neighbour reads the same dMax", () => {
    const cw: ClassSeg[] = [...arcNeighbour()].reverse().map((s) =>
      s.kind === "line" ? { kind: "line" as const, p1: s.p2, p2: s.p1 } : s,
    );
    const f = contourFactors(cw);
    const r4 = f.arcs.find((a) => a[1] === 4)!;
    expect(r4.length).toBe(3);
    expect(r4[2]).toBeCloseTo(5.601, 2);
  });

  test("adjacent tangent arcs r4+r6: r4 flip ~4.425, r6 never swings", () => {
    const u = { x: Math.cos(-Math.PI / 4), y: Math.sin(-Math.PI / 4) };
    const J = { x: 36 + 4 * u.x, y: 4 + 4 * u.y };
    const c2 = { x: J.x - 6 * u.x, y: J.y - 6 * u.y };
    const ex = c2.x + 6;
    const f = contourFactors([
      line(0, 0, 36, 0),
      arc(36, 4, 4, -90, -45),
      arc(c2.x, c2.y, 6, -45, 0),
      line(ex, c2.y, ex, 40),
      line(ex, 40, 0, 40),
      line(0, 40, 0, 0),
    ]);
    expect(f.arcs[0]!.length).toBe(3);
    expect(f.arcs[0]![2]).toBeCloseTo(4.425, 2);
    expect(f.arcs[1]).toEqual([Math.PI / 4, 6, 6]);
  });

  test("concave fillet neighbour: dMax in (6, 7.9), fillet stays a pair", () => {
    const f = contourFactors([
      line(10, 0, 40, 0),
      line(40, 0, 40, 40),
      line(40, 40, 20, 40),
      line(20, 40, 20, 26),
      arc(14, 26, 6, -90, 0),
      arc(14, 16, 4, 90, 180),
      line(10, 16, 10, 0),
    ]);
    expect(f.arcs[0]).toEqual([-Math.PI / 2, 6]);
    expect(f.arcs[1]!.length).toBe(3);
    expect(f.arcs[1]![2]).toBeGreaterThan(6);
    expect(f.arcs[1]![2]).toBeLessThan(7.9);
  });
});

// contourFactors outerNotches (v426trimrecord, outersteiner
// §4.1): rectangular-notch records [width, depth] for the
// outer contour's offset trim — a notch narrower than 2d
// fills (U-notch4 flown 220.276 vs factor 257.209 at d
// 3.175) and a shallow notch flies (4-pi)d over the factor.
// Detection is the exact rectangle: three line segs with
// turns +90/-90/-90/+90 (mouth/bottom), equal sides,
// mouth == width, line mouth neighbours. A tab (convex
// bottom corners), an L (one concave corner), and a plain
// rect carry no record. RED on the base: outerNotches is
// undefined.
describe("contourFactors outerNotches (v426trimrecord)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line",
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  });
  // 50x50, notch width w depth h centred on the top edge.
  const uNotch = (w: number, h: number): ClassSeg[] => {
    const x0 = 25 - w / 2;
    const x1 = 25 + w / 2;
    return [
      line(0, 0, 50, 0),
      line(50, 0, 50, 50),
      line(50, 50, x1, 50),
      line(x1, 50, x1, 50 - h),
      line(x1, 50 - h, x0, 50 - h),
      line(x0, 50 - h, x0, 50),
      line(x0, 50, 0, 50),
      line(0, 50, 0, 0),
    ];
  };

  test("U-notch4x20 reads [[4, 20]], shallow 20x1 reads [[20, 1]]", () => {
    expect(contourFactors(uNotch(4, 20)).outerNotches).toEqual([[4, 20, -1, -1, -1, -1]]);
    expect(contourFactors(uNotch(20, 1)).outerNotches).toEqual([[20, 1, -1, -1, -1, -1]]);
  });

  test("CW-wound U-notch reads the same record", () => {
    const cw: ClassSeg[] = [...uNotch(4, 20)].reverse().map((s) =>
      s.kind === "line" ? { kind: "line" as const, p1: s.p2, p2: s.p1 } : s,
    );
    expect(contourFactors(cw).outerNotches).toEqual([[4, 20, -1, -1, -1, -1]]);
  });

  test("rect, L, and tab carry no record", () => {
    const rect = [line(0, 0, 30, 0), line(30, 0, 30, 20), line(30, 20, 0, 20), line(0, 20, 0, 0)];
    expect(contourFactors(rect).outerNotches).toEqual([]);
    const l = [
      line(0, 0, 40, 0), line(40, 0, 40, 40), line(40, 40, 20, 40),
      line(20, 40, 20, 20), line(20, 20, 0, 20), line(0, 20, 0, 0),
    ];
    expect(contourFactors(l).outerNotches).toEqual([]);
    const tab = [
      line(0, 0, 50, 0), line(50, 0, 50, 50), line(50, 50, 27, 50),
      line(27, 50, 27, 60), line(27, 60, 23, 60), line(23, 60, 23, 50),
      line(23, 50, 0, 50), line(0, 50, 0, 0),
    ];
    expect(contourFactors(tab).outerNotches).toEqual([]);
  });
});

// contourFactors outerVNotches (v426trimvnotch, trimrecord
// §4.1): symmetric V-notch records [width, depth] for the
// outer contour's offset trim — the mouth join arcs gouge
// the opposite slope once d nears width/2, so the generator
// keeps the mouth miters (V6x20 flown 223.000 vs factor
// 221.092 at d 3.175), and past the apex miter's join
// tolerance the split path bridges the mouth (V4x20 flown
// 220.275 vs factor 201.990). Detection is the exact
// symmetric V: two equal line slopes with turns
// +phi/-2phi/+phi (phi = atan2(depth, width/2)) and line
// mouth neighbours. A rectangular notch, an unequal V, a
// triangular tab (convex apex), and a plain rect carry no
// record. RED on the base: outerVNotches is [].
describe("contourFactors outerVNotches (v426trimvnotch)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line",
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  });
  // 50x50, V-notch width w depth h centred on the top edge.
  const vNotch = (w: number, h: number): ClassSeg[] => {
    const x0 = 25 - w / 2;
    const x1 = 25 + w / 2;
    return [
      line(0, 0, 50, 0),
      line(50, 0, 50, 50),
      line(50, 50, x1, 50),
      line(x1, 50, 25, 50 - h),
      line(25, 50 - h, x0, 50),
      line(x0, 50, 0, 50),
      line(0, 50, 0, 0),
    ];
  };

  test("V4x20 reads [[4, 20]], shallow V20x1 reads [[20, 1]]", () => {
    expect(contourFactors(vNotch(4, 20)).outerVNotches).toEqual([[4, 20, -1, -1, -1, -1]]);
    expect(contourFactors(vNotch(20, 1)).outerVNotches).toEqual([[20, 1, -1, -1, -1, -1]]);
  });

  test("CW-wound V-notch reads the same record", () => {
    const cw: ClassSeg[] = [...vNotch(4, 20)].reverse().map((s) =>
      s.kind === "line" ? { kind: "line" as const, p1: s.p2, p2: s.p1 } : s,
    );
    expect(contourFactors(cw).outerVNotches).toEqual([[4, 20, -1, -1, -1, -1]]);
  });

  test("rect, rectangular notch, and triangular tab carry no record", () => {
    const rect = [line(0, 0, 30, 0), line(30, 0, 30, 20), line(30, 20, 0, 20), line(0, 20, 0, 0)];
    expect(contourFactors(rect).outerVNotches).toEqual([]);
    const u = [
      line(0, 0, 50, 0), line(50, 0, 50, 50), line(50, 50, 27, 50),
      line(27, 50, 27, 30), line(27, 30, 23, 30), line(23, 30, 23, 50),
      line(23, 50, 0, 50), line(0, 50, 0, 0),
    ];
    expect(contourFactors(u).outerVNotches).toEqual([]);
    const peak = [
      line(0, 0, 50, 0), line(50, 0, 50, 50), line(50, 50, 27, 50),
      line(27, 50, 25, 60), line(25, 60, 23, 50),
      line(23, 50, 0, 50), line(0, 50, 0, 0),
    ];
    expect(contourFactors(peak).outerVNotches).toEqual([]);
  });
});

// contourFactors unequal V (v426unequalvtrim,
// nonrecttrimrecord §4.3): a two-seg V whose apex foot
// splits the mouth w into a1 != a2 carries
// [width, depth, min(a1, a2)] — the arm split the
// estimator's regime model needs (mouth arcs gouge the
// opposite slope asymmetrically; uneqV w4 h20 a1=1 flown
// 221.583 vs factor 209.190 at d 2.5, bridged 220.276 vs
// 201.884 at d 3.175). Symmetric stays the legacy
// two-element record. A V inside a longer channel chain
// (mouth neighbours not the straight edge) and an apex
// foot outside the mouth carry no record. RED on the
// base: unequal reads [].
describe("contourFactors outerVNotches unequal (v426unequalvtrim)", () => {
});

// contourFactors outerBottomNotches (v426shallowbottomtrim,
// nonrecttrimrecord §4.2): three-line-seg excursions with
// concave bottom corners and a non-widening bottom — the
// narrowing trapezoid and the unequal-side shallow notch
// whose bottom offset interacts with the mouth fill /
// mouth-arc gouge guard. Record [mouth, x1, h1, x2, h2]
// in the mouth frame (bottom corners (x1,-h1), (-x2,-h2)).
// Rectangular notches (own record), symmetric V (own
// record), widening dovetail bottoms (chamber/elbow lobe
// family), mouth > 50, a kinked (non-collinear) mouth
// neighbour, a convex bottom corner, and an arc bottom
// carry no record. RED on the base: outerBottomNotches
// is [].
describe("contourFactors outerBottomNotches (v426shallowbottomtrim)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line",
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  });
  // 50x50, V mouth 23..29 (w6) depth 20, apex x25:
  // arm splits 2 / 4.
  const unequal = [
    line(0, 0, 50, 0), line(50, 0, 50, 50), line(50, 50, 29, 50),
    line(29, 50, 25, 30), line(25, 30, 23, 50),
    line(23, 50, 0, 50), line(0, 50, 0, 0),
  ];

  test("unequal V6x20 split 2/4 reads [[6, 20, 2]], CW same", () => {
    expect(contourFactors(unequal).outerVNotches).toEqual([[6, 20, 2]]);
    const cw: ClassSeg[] = [...unequal].reverse().map((s) =>
      s.kind === "line" ? { kind: "line" as const, p1: s.p2, p2: s.p1 } : s,
    );
    expect(contourFactors(cw).outerVNotches).toEqual([[6, 20, 2]]);
  });

  test("V inside a channel chain carries no V record", () => {
    // Excursion chain down / V / up (>=3 segs): the V arms'
    // neighbours are the channel walls, not the mouth edge
    // — channel selection owns it (nonrecttrimrecord).
    const chain = [
      line(0, 0, 50, 0), line(50, 0, 50, 50), line(50, 50, 29, 50),
      line(29, 50, 29, 40), line(29, 40, 25, 30), line(25, 30, 21, 40),
      line(21, 40, 21, 50), line(21, 50, 0, 50), line(0, 50, 0, 0),
    ];
    expect(contourFactors(chain).outerVNotches).toEqual([]);
  });

  test("apex foot outside the mouth carries no record", () => {
    const overhang = [
      line(0, 0, 50, 0), line(50, 0, 50, 50), line(50, 50, 27, 50),
      line(27, 50, 29, 30), line(29, 30, 23, 50),
      line(23, 50, 0, 50), line(0, 50, 0, 0),
    ];
    expect(contourFactors(overhang).outerVNotches).toEqual([]);
  });

  // 50x50, quad excursion [w,x1,h1,x2,h2] centred on top.
  const quad = (rec: [number, number, number, number, number]): ClassSeg[] => {
    const [w, x1, h1, x2, h2] = rec;
    return [
      line(0, 0, 50, 0),
      line(50, 0, 50, 50),
      line(50, 50, 25 + w / 2, 50),
      line(25 + w / 2, 50, 25 + x1, 50 - h1),
      line(25 + x1, 50 - h1, 25 - x2, 50 - h2),
      line(25 - x2, 50 - h2, 25 - w / 2, 50),
      line(25 - w / 2, 50, 0, 50),
      line(0, 50, 0, 0),
    ];
  };

  test("trap mouth4 bot2 h20 and uneq w20 h1/3 read their records", () => {
    expect(contourFactors(quad([4, 1, 20, 1, 20])).outerBottomNotches).toEqual([[4, 1, 20, 1, 20]]);
    expect(contourFactors(quad([20, 10, 1, 10, 3])).outerBottomNotches).toEqual([[20, 10, 1, 10, 3]]);
    expect(contourFactors(quad([8, 2, 5, 3, 9])).outerBottomNotches).toEqual([[8, 2, 5, 3, 9]]);
  });

  test("CW-wound trap reads the mirrored record", () => {
    const cw: ClassSeg[] = [...quad([8, 2, 5, 3, 9])].reverse().map((s) =>
      s.kind === "line" ? { kind: "line" as const, p1: s.p2, p2: s.p1 } : s,
    );
    expect(contourFactors(cw).outerBottomNotches).toEqual([[8, 3, 9, 2, 5]]);
  });

  test("two bottom notches on one edge read both records", () => {
    const two = [
      line(0, 0, 80, 0), line(80, 0, 80, 50), line(80, 50, 65, 50),
      line(65, 50, 65, 49), line(65, 49, 45, 47), line(45, 47, 45, 50),
      line(45, 50, 22, 50), line(22, 50, 21, 30), line(21, 30, 19, 30),
      line(19, 30, 18, 50), line(18, 50, 0, 50), line(0, 50, 0, 0),
    ];
    expect(contourFactors(two).outerBottomNotches).toEqual([
      [20, 10, 1, 10, 3],
      [4, 1, 20, 1, 20],
    ]);
  });

  test("rect notch, V, dovetail, wide mouth, kinked neighbour, convex bottom carry no record", () => {
    // Rectangular notch: contour_outer_notches owns it.
    expect(contourFactors(quad([4, 2, 20, 2, 20])).outerBottomNotches).toEqual([]);
    // Symmetric V: two segs, contour_outer_v_notches owns it.
    const v = [
      line(0, 0, 50, 0), line(50, 0, 50, 50), line(50, 50, 27, 50),
      line(27, 50, 25, 30), line(25, 30, 23, 50), line(23, 50, 0, 50),
      line(0, 50, 0, 0),
    ];
    expect(contourFactors(v).outerBottomNotches).toEqual([]);
    // Dovetail (bottom wider than mouth): chamber family.
    expect(contourFactors(quad([4, 6, 20, 6, 20])).outerBottomNotches).toEqual([]);
    // Mouth > 50: factor stands.
    const wide = [
      line(0, 0, 100, 0), line(100, 0, 100, 50), line(100, 50, 80, 50),
      line(80, 50, 80, 49), line(80, 49, 20, 47), line(20, 47, 20, 50),
      line(20, 50, 0, 50), line(0, 50, 0, 0),
    ];
    expect(contourFactors(wide).outerBottomNotches).toEqual([]);
    // Kinked mouth neighbour (neighbour not collinear with mouth).
    const kinked = [
      line(0, 0, 50, 0), line(50, 0, 50, 40), line(50, 40, 27, 50),
      line(27, 50, 26, 30), line(26, 30, 24, 30), line(24, 30, 23, 50),
      line(23, 50, 0, 50), line(0, 50, 0, 0),
    ];
    expect(contourFactors(kinked).outerBottomNotches).toEqual([]);
    // Convex bottom corner (shallow side, bottom falls away).
    expect(contourFactors(quad([12, 1, 1, 5, 4])).outerBottomNotches).toEqual([]);
    // Plain rect.
    const rect = [line(0, 0, 30, 0), line(30, 0, 30, 20), line(30, 20, 0, 20), line(0, 20, 0, 0)];
    expect(contourFactors(rect).outerBottomNotches).toEqual([]);
  });
});

// contourFactors outerVNotches lands (v426twonotchinteract,
// trimvnotch §4.3): the V record gains the mouth-neighbour
// land on each side when that neighbour ends at a concave
// right-angle corner (a step riser) — [width, depth,
// landPrev, landNext], -1 when the neighbour ends convex /
// at another notch mouth / straight (pair gaps additive-
// exact, battery §0). RED on the base: records are
// [width, depth].
describe("contourFactors outerVNotches lands (v426twonotchinteract)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line",
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  });
  const loop = (pts: [number, number][]): ClassSeg[] =>
    pts.map(([x, y], i) => {
      const [nx, ny] = pts[(i + 1) % pts.length]!;
      return line(x, y, nx, ny);
    });
  // Step tread y=50, riser at x=40, V w x h land g from it.
  const step = (w: number, h: number, g: number): ClassSeg[] =>
    loop([[0, 0], [120, 0], [120, 50], [40 + g + w, 50],
      [40 + g + w / 2, 50 - h], [40 + g, 50], [40, 50], [40, 80], [0, 80]]);

  test("V8x10 2 mm from riser reads [8, 10, -1, 2, -1, 30]", () => {
    expect(contourFactors(step(8, 10, 2)).outerVNotches).toEqual([[8, 10, -1, 2, -1, 30]]);
  });

  test("channel V, land 2 both sides, reads [8, 10, 2, 2, 30, 30]", () => {
    const ch = loop([[0, 0], [120, 0], [120, 80], [52, 80], [52, 50],
      [50, 50], [46, 40], [42, 50], [40, 50], [40, 80], [0, 80]]);
    expect(contourFactors(ch).outerVNotches).toEqual([[8, 10, 2, 2, 30, 30]]);
  });

  test("pair gap and convex-corner land carry -1 (additive-exact)", () => {
    const pair = loop([[0, 0], [120, 0], [120, 50], [56, 50], [54, 30],
      [52, 50], [50, 50], [48, 30], [46, 50], [0, 50]]);
    expect(contourFactors(pair).outerVNotches).toEqual(
      [[4, 20, -1, -1, -1, -1], [4, 20, -1, -1, -1, -1]]);
    const corner = loop([[0, 0], [120, 0], [120, 50], [118, 50],
      [116, 30], [114, 50], [0, 50]]);
    expect(contourFactors(corner).outerVNotches).toEqual([[4, 20, -1, -1, -1, -1]]);
  });

  test("CW-wound step V swaps the land sides", () => {
    const cw: ClassSeg[] = [...step(8, 10, 2)].reverse().map((s) =>
      s.kind === "line" ? { kind: "line" as const, p1: s.p2, p2: s.p1 } : s,
    );
    expect(contourFactors(cw).outerVNotches).toEqual([[8, 10, 2, -1, 30, -1]]);
  });
});

// contourFactors kinkJoinsOut (v426kinkfinish, kinkstub
// §4.3): the OUTWARD form of the kink junction. On the
// outward offset the generator flies a plain join arc of
// sweep delta at a convex kink junction once the offset
// curves' intersection stands off the vertex by more than
// d + 0.01 and the gouge guard passes — shorter than the
// sharp sum's 2*tan(delta/2) miter term by
// (2*tan(delta/2) - delta)*d per junction. The outward
// window is NOT the inward detour window: kink8 detours
// inward at R in [2.592, 3.581] but its outward join
// emits only from d ~7.42; kink20 emits outward from
// d ~0.71 with no upper edge (guard never refuses, dMax
// 9999). Expectations are the probe-measured predicate
// thresholds (battery_v426kinkfinish §0, cross-checked
// against flown offsetLoopAll nsegs transitions there).
// RED on the base: kinkJoinsOut is an empty stub.
describe("contourFactors kinkJoinsOut (v426kinkfinish)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line",
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  });
  const arc = (cx: number, cy: number, r: number, a0: number, a1: number): ClassSeg => ({
    kind: "arc",
    c: { x: cx, y: cy },
    r,
    a0,
    a1,
  });
  const kink = (d: number): ClassSeg[] => {
    const t = Math.tan((d * Math.PI) / 180);
    return [
      line(0, 36 * t, 36, 0),
      arc(36, 4, 4, -90, 0),
      line(40, 4, 40 - 36 * t, 40),
      line(40 - 36 * t, 40, 0, 40),
      line(0, 40, 0, 36 * t),
    ];
  };

  test("kink20: two junctions, window ~[0.71, 9999]", () => {
    const f = contourFactors(kink(20));
    expect(f.kinkJoinsOut.length).toBe(2);
    for (const [delta, dMin, dMax] of f.kinkJoinsOut) {
      expect(delta).toBeCloseTo((20 * Math.PI) / 180, 9);
      expect(dMin).toBeCloseTo(0.71, 2);
      expect(dMax).toBe(9999);
    }
  });

  test("kink8: outward window starts ~7.42, not the inward [2.592, 3.581]", () => {
    const f = contourFactors(kink(8));
    expect(f.kinkJoinsOut.length).toBe(2);
    for (const [, dMin, dMax] of f.kinkJoinsOut) {
      expect(dMin).toBeCloseTo(7.42, 2);
      expect(dMax).toBe(9999);
    }
  });

  test("kink5 / tangent neighbours: no outward window", () => {
    expect(contourFactors(kink(5)).kinkJoinsOut).toEqual([]);
    expect(contourFactors(kink(0)).kinkJoinsOut).toEqual([]);
  });

  test("CW-wound kink20 reads the same outward window", () => {
    const cw: ClassSeg[] = [...kink(20)].reverse().map((s) =>
      s.kind === "line" ? { kind: "line" as const, p1: s.p2, p2: s.p1 } : s,
    );
    const f = contourFactors(cw);
    expect(f.kinkJoinsOut.length).toBe(2);
    for (const [, dMin, dMax] of f.kinkJoinsOut) {
      expect(dMin).toBeCloseTo(0.71, 2);
      expect(dMax).toBe(9999);
    }
  });

  test("concave fillet kink20 (r6): window ~[0.61, 5.82], ends before arc vanish", () => {
    const cd = Math.cos((20 * Math.PI) / 180);
    const sd = Math.sin((20 * Math.PI) / 180);
    const entryStart = { x: 26 + 14 * cd, y: 20 - 14 * sd };
    const exitEnd = { x: 20 - 14 * sd, y: 26 + 14 * cd };
    const shape: ClassSeg[] = [
      line(0, 0, 40, 0),
      line(40, 0, entryStart.x, entryStart.y),
      line(entryStart.x, entryStart.y, 26, 20),
      arc(26, 26, 6, 180, 270),
      line(20, 26, exitEnd.x, exitEnd.y),
      line(exitEnd.x, exitEnd.y, exitEnd.x, 44),
      line(exitEnd.x, 44, 0, 44),
      line(0, 44, 0, 0),
    ];
    const f = contourFactors(shape);
    expect(f.kinkJoinsOut.length).toBe(2);
    for (const [delta, dMin, dMax] of f.kinkJoinsOut) {
      expect(delta).toBeCloseTo((20 * Math.PI) / 180, 9);
      expect(dMin).toBeCloseTo(0.61, 2);
      expect(dMax).toBeCloseTo(5.82, 2);
    }
  });
});

// Outward kink-join gouge guard on true segments
// (v426roundjoingougeexact, trimdistexact §4.2): the estimator
// mirror of the generator's outward guard measured the chorded
// boundary (guardChords), so a bay wall r600 arc concave toward
// the kink vertex, midpoint mid-chord (sagitta 0.397), refused
// the priced join window early — dMax 4.928 at wall distance
// D=10.2 from V along the join mid-sample direction, where the
// exact guard refuses only at d>(D+0.05)/2=5.125. Same shape
// as offset.test.ts's kinkBay (generator raw emits at d=5).
describe("contourFactors kinkJoinsOut exact gouge (v426roundjoingougeexact)", () => {
  const D2R = Math.PI / 180;
  const kinkBay = (g: number): ClassSeg[] => {
    const u = { x: Math.cos(-80 * D2R), y: Math.sin(-80 * D2R) };
    const Q = { x: (10 + g) * u.x, y: (10 + g) * u.y };
    const C = { x: Q.x - 600 * u.x, y: Q.y - 600 * u.y };
    const A = { x: C.x + 600 * Math.cos(-73.75 * D2R), y: C.y + 600 * Math.sin(-73.75 * D2R) };
    const B = { x: C.x + 600 * Math.cos(-86.25 * D2R), y: C.y + 600 * Math.sin(-86.25 * D2R) };
    const kc = { x: 4 * Math.cos(110 * D2R), y: 4 * Math.sin(110 * D2R) };
    const exit = { x: kc.x + 4 * Math.cos(20 * D2R), y: kc.y + 4 * Math.sin(20 * D2R) };
    const top = { x: exit.x + 25 * Math.cos(110 * D2R), y: exit.y + 25 * Math.sin(110 * D2R) };
    const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg =>
      ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
    return [
      line(-50, 0, 0, 0),
      { kind: "arc", c: kc, r: 4, a0: -70, a1: 20 },
      line(exit.x, exit.y, top.x, top.y),
      line(top.x, top.y, -90, top.y),
      line(-90, top.y, -90, -60),
      line(-90, -60, 90, -60),
      line(90, -60, 90, A.y),
      line(90, A.y, A.x, A.y),
      { kind: "arc", c: C, r: 600, a0: -86.25, a1: -73.75 },
      line(B.x, B.y, -50, B.y),
      line(-50, B.y, -50, 0),
    ];
  };
  const kinkWindow = (g: number) =>
    contourFactors(kinkBay(g)).kinkJoinsOut.find(([delta]) => Math.abs(delta - (20 * Math.PI) / 180) < 1e-9);

  test("g=0.2: window dMax at exact guard threshold ~5.125, not chorded 4.928", () => {
    const w = kinkWindow(0.2);
    expect(w).toBeDefined();
    expect(w![1]).toBeCloseTo(0.71, 2);
    expect(w![2]).toBeCloseTo(5.125, 2);
  });

  test("hostile g=-0.2: dMax ~4.925 (exact refusal (9.8+0.05)/2)", () => {
    expect(kinkWindow(-0.2)![2]).toBeCloseTo(4.925, 2);
  });

  test("control g=1.0: dMax ~5.525", () => {
    expect(kinkWindow(1.0)![2]).toBeCloseTo(5.525, 2);
  });
});

// Concave kink junctions (v426kinkconcavejunction,
// kinkfinish §4.2): turn delta < 0 next to an arc. No join
// arc emits there (cross < 0); the generator flies the
// miter trim of the offset line/arc, whose length differs
// from the sharp sum's linear 2*tan(delta/2) term by a
// third-order curvature residual (kinkNeg20 r4: est under
// flown 0.008 mm at d 3.175, 0.024 at d 6.35, both
// junctions; battery_v426kinkconcavejunction §0). Census
// of the bench outlines (16 profile wires, fresh classify)
// found zero kink junctions of either sign, so no
// descriptor field is emitted for the concave form —
// these pins hold that decision: contourFactors carries
// no record for it and the sharp sum stands.
describe("contourFactors concave kink junctions (v426kinkconcavejunction)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line",
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  });
  const arc = (cx: number, cy: number, r: number, a0: number, a1: number): ClassSeg => ({
    kind: "arc",
    c: { x: cx, y: cy },
    r,
    a0,
    a1,
  });
  // Neighbour lines slanted the other way: turn -20deg at
  // both arc junctions (the kinkfinish probe's kinkNeg20).
  const kinkNeg = (d: number): ClassSeg[] => {
    const t = Math.tan((d * Math.PI) / 180);
    return [
      line(0, -36 * t, 36, 0),
      arc(36, 4, 4, -90, 0),
      line(40, 4, 40 + 36 * t, 40),
      line(40 + 36 * t, 40, 0, 40),
      line(0, 40, 0, -36 * t),
    ];
  };

  test("kinkNeg20: no kink record either direction, sharp 7.007", () => {
    const f = contourFactors(kinkNeg(20));
    expect(f.kinkJoins).toEqual([]);
    expect(f.kinkJoinsOut).toEqual([]);
    expect(f.sharp).toBeCloseTo(7.007, 3);
    expect(f.arcs).toEqual([[Math.PI / 2, 4, 4]]);
  });

  test("kinkNeg30 / tangent: still no record", () => {
    expect(contourFactors(kinkNeg(30)).kinkJoinsOut).toEqual([]);
    expect(contourFactors(kinkNeg(0)).kinkJoinsOut).toEqual([]);
    expect(contourFactors(kinkNeg(0)).sharp).toBeCloseTo(6, 9);
  });

  // v426kinkconcavedescriptor: alpha -> 0 hostile edge. The
  // residual is third-order in alpha (flown-vs-factor sweep,
  // battery §0: both junctions under 0.0001 mm at alpha 2deg /
  // d 3.175, 0.0005 at alpha 8deg), so small concave kinks
  // stay record-free and the sharp sum approaches the tangent
  // value 6 smoothly — no threshold cliff at the tangent.
  test("alpha -> 0: sharp approaches tangent 6, still no record", () => {
    for (const [deg, sharp] of [
      [0.5, 6.018],
      [1, 6.036],
      [2, 6.072],
      [5, 6.191],
    ] as const) {
      const f = contourFactors(kinkNeg(deg));
      expect(f.kinkJoins).toEqual([]);
      expect(f.kinkJoinsOut).toEqual([]);
      expect(f.sharp).toBeCloseTo(sharp, 3);
    }
  });

  // Concave-arc (fillet) kink: turn -20deg at both junctions
  // of an r6 fillet. Same decision — no record either
  // direction; the outward over-price bound (0.017 mm at
  // d 3.175, growing as d approaches r) is pinned at the
  // estimator in est_profile_outer.test.ts. d >= r is the
  // arc-vanish regime, excluded here.
  test("filletNeg20: no kink record, sharp 11.007, arc -pi/2 r6", () => {
    const t = Math.tan((20 * Math.PI) / 180);
    const f = contourFactors([
      line(0, 0, 40, 0),
      line(40, 0, 40, 20 + 14 * t),
      line(40, 20 + 14 * t, 26, 20),
      arc(26, 26, 6, 180, 270),
      line(20, 26, 20 + 14 * t, 40),
      line(20 + 14 * t, 40, 0, 40),
      line(0, 40, 0, 0),
    ]);
    expect(f.kinkJoins).toEqual([]);
    expect(f.kinkJoinsOut).toEqual([]);
    expect(f.sharp).toBeCloseTo(11.007, 3);
    expect(f.arcs).toEqual([[-Math.PI / 2, 6]]);
  });

  test("CW-wound kinkNeg20 reads the same (no record, sharp 7.007)", () => {
    const cw: ClassSeg[] = [...kinkNeg(20)].reverse().map((s) =>
      s.kind === "line" ? { kind: "line" as const, p1: s.p2, p2: s.p1 } : s,
    );
    const f = contourFactors(cw);
    expect(f.kinkJoins).toEqual([]);
    expect(f.kinkJoinsOut).toEqual([]);
    expect(f.sharp).toBeCloseTo(7.007, 3);
  });
});

describe("polySignedArea (v426loopccw)", () => {
  // polyArea is abs by design (Python poly_area parity);
  // winding decisions need the sign. Same summation, sign kept:
  // magnitude must match polyArea exactly on both windings.
  const ccw: Pt[] = [
    { x: 0, y: 0 },
    { x: 40, y: 0 },
    { x: 40, y: 20 },
    { x: 0, y: 20 },
  ];
  const cw = [...ccw].reverse();

  test("CCW positive, CW negative, magnitude == polyArea", () => {
    expect(polySignedArea(ccw)).toBe(800);
    expect(polySignedArea(cw)).toBe(-800);
    expect(polyArea(ccw)).toBe(800);
    expect(polyArea(cw)).toBe(800);
    expect(Math.abs(polySignedArea(cw))).toBe(polyArea(cw));
  });

  test("degenerate loop is zero, not positive", () => {
    expect(polySignedArea([{ x: 1, y: 1 }, { x: 2, y: 2 }])).toBe(0);
    expect(polySignedArea([])).toBe(0);
  });
});

// contourFactors degenerate source cap (v426sharpsourcecap,
// degenerateshrinkemit §4.2): contour_sharp/contour_round
// emission is uncapped at source — a spike outline reads
// sharp 200004 / round 200010.283, a pointed slit sharp
// -39988, a backtrack sharp -3.27e16 (probe-measured on base
// 919b377) — and classify emits those values on the profile +
// facing ests, merge summing them across outlines. The
// consumers already guard (v426sharpcensus plausibleSharp:
// |sharp| > 1000/loop prices the absent-field fallback at
// BOTH estFacing — contour perim - 2*pi*toolR — and
// outerContourPerim — Steiner per loop, for every tool
// radius), so the source cap emits exactly that fallback as
// a tuple: sharp 2*pi, round 0, no joins/arcs/kink/notches
// (the loopShrink Steiner pattern). Single-loop consumer
// prices are then unchanged; a merged degenerate+legit layer
// keeps the legit loop exact instead of losing it to the
// all-fallback guard. Round alone does NOT trigger: a
// serrated sawtooth reads sharp 44.1 / round 1298.592
// (a 140-tooth comb reads sharp 8 / round 1014.106), where facing
// prices the exact cancellation (scalar round is not charged
// under joins) and only the outer consumer falls back —
// capping that loop at source would move the facing price,
// so the consumer guard stands there.
describe("contourFactors degenerate source cap (v426sharpsourcecap)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line",
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  });
  const poly = (pts: [number, number][]): ClassSeg[] =>
    pts.map((p, i) => {
      const q = pts[(i + 1) % pts.length]!;
      return line(p[0], p[1], q[0], q[1]);
    });
  const steiner = {
    sharp: 2 * Math.PI,
    arcs: [],
    round: 0,
    roundJoins: [],
    roundJoinsOut: [],
    kinkJoins: [],
    outerNotches: [],
    outerVNotches: [],
    outerChannels: [],
    shortSegments: [],
    outerLobes: [],
    outerTabs: [],
    stairTreads: [],
    landRisers: [],
    outerBottomNotches: [],
    outerLobeWindows: [],
    arcClusters: [],
    kinkJoinsOut: [],
    arcBites: [],
    islandShortSegments: [],
    arcBiteChains: [],
    arcBiteBoth: [],
    arcHooks: [],
    arcMouths: [],
  };

  test("spike past the cap emits the Steiner tuple, not 200004/200010.283", () => {
    expect(contourFactors(poly([[0, 0], [100, 0.001], [0, 0.002]]))).toEqual(steiner);
    // CW winding reads the same degenerate sharp on base.
    expect(contourFactors(poly([[0, 0], [0, 0.002], [100, 0.001]]))).toEqual(steiner);
    // Just past the cap: spike 30x0.1 reads sharp 1204.007.
    expect(contourFactors(poly([[0, 0], [30, 0.05], [0, 0.1]]))).toEqual(steiner);
  });

  test("pointed slit and backtrack emit the Steiner tuple", () => {
    // Slit reads sharp -39988 / round 21.424 on base.
    expect(
      contourFactors(
        poly([[0, 0], [40, 0], [40, 40], [20.001, 40], [20, 20], [19.999, 40], [0, 40]]),
      ),
    ).toEqual(steiner);
    // Backtrack reads sharp -3.27e16 / round 2.0e9 on base.
    expect(
      contourFactors(poly([[0, 0], [50, 0], [0, 0.0000001], [0, 20]])),
    ).toEqual(steiner);
  });

  test("controls: legit, plausible-large and round-only serrated unmoved", () => {
    const rect = contourFactors(poly([[0, 0], [30, 0], [30, 20], [0, 20]]));
    expect(rect.sharp).toBeCloseTo(8, 9);
    expect(rect.round).toBeCloseTo(14.283185307179586, 9);
    expect(rect.roundJoins.length).toBe(4);
    // Plausible-but-large (<= 1000): spike 30x0.2 sharp
    // 604.013 / round 610.297 stands, joins and all.
    const large = contourFactors(poly([[0, 0], [30, 0.1], [0, 0.2]]));
    expect(large.sharp).toBeCloseTo(604.0133555554794, 9);
    expect(large.round).toBeCloseTo(610.2965408626591, 9);
    expect(large.roundJoins.length).toBe(3);
    // Round-only serrated: 30-tooth sawtooth sharp 44.1 /
    // round 1298.592 — facing prices the exact cancellation,
    // so emission stands and the outer consumer guard prices
    // Steiner (see the describe comment).
    const pts: [number, number][] = [[0, 0], [60, 0], [60, 10]];
    for (let i = 29; i >= 0; i--) {
      pts.push([i * 2 + 1, 30], [i * 2, 10]);
    }
    const saw = contourFactors(poly(pts));
    expect(saw.sharp).toBeCloseTo(44.09993757800313, 9);
    expect(saw.round).toBeCloseTo(1298.5917228874137, 9);
    expect(saw.roundJoins.length).toBe(34);
  });
});

describe("polySignedArea (v426loopccw)", () => {
  // polyArea is abs by design (Python poly_area parity);
  // winding decisions need the sign. Same summation, sign kept:
  // magnitude must match polyArea exactly on both windings.
  const ccw: Pt[] = [
    { x: 0, y: 0 },
    { x: 40, y: 0 },
    { x: 40, y: 20 },
    { x: 0, y: 20 },
  ];
  const cw = [...ccw].reverse();

  test("CCW positive, CW negative, magnitude == polyArea", () => {
    expect(polySignedArea(ccw)).toBe(800);
    expect(polySignedArea(cw)).toBe(-800);
    expect(polyArea(ccw)).toBe(800);
    expect(polyArea(cw)).toBe(800);
    expect(Math.abs(polySignedArea(cw))).toBe(polyArea(cw));
  });

  test("degenerate loop is zero, not positive", () => {
    expect(polySignedArea([{ x: 1, y: 1 }, { x: 2, y: 2 }])).toBe(0);
    expect(polySignedArea([])).toBe(0);
  });
});

// contourFactors outerNotches lands (v426trimnotchpairinteract,
// trimrecord §4.3): the record gains the mouth-neighbour land
// on each side when that neighbour ends at a concave
// right-angle corner (a step riser) — [width, depth, landPrev,
// landNext], -1 when the neighbour ends convex / at another
// notch mouth / straight. A land shorter than d interacts
// with the offset (battery §0: wide-deep notch 2 mm from a
// riser flies (2-pi/2)d over the additive model at d 3.175;
// pair gaps and convex-corner lands are additive-exact, so
// they carry -1). RED on the base: records are [width, depth].
describe("contourFactors outerNotches lands (v426trimnotchpairinteract)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line",
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  });
  const loop = (pts: [number, number][]): ClassSeg[] =>
    pts.map(([x, y], i) => {
      const [nx, ny] = pts[(i + 1) % pts.length]!;
      return line(x, y, nx, ny);
    });
  // Step tread y=50, riser at x=40, notch w x h land g from it.
  const step = (w: number, h: number, g: number): ClassSeg[] =>
    loop([[0, 0], [100, 0], [100, 50], [40 + g + w, 50], [40 + g + w, 50 - h],
      [40 + g, 50 - h], [40 + g, 50], [40, 50], [40, 80], [0, 80]]);

  test("wide-deep notch 2 mm from riser reads [8, 10, -1, 2]", () => {
    expect(contourFactors(step(8, 10, 2)).outerNotches).toEqual([[8, 10, -1, 2, -1, 30]]);
  });

  test("channel notch, land 2 both sides, reads [8, 10, 2, 2]", () => {
    const ch = loop([[0, 0], [92, 0], [92, 80], [52, 80], [52, 50], [50, 50],
      [50, 40], [42, 40], [42, 50], [40, 50], [40, 80], [0, 80]]);
    expect(contourFactors(ch).outerNotches).toEqual([[8, 10, 2, 2, 30, 30]]);
  });

  test("pair gap and convex-corner land carry -1 (additive-exact)", () => {
    const pair = loop([[0, 0], [100, 0], [100, 50], [54, 50], [54, 30], [50, 30],
      [50, 50], [48, 50], [48, 30], [44, 30], [44, 50], [0, 50]]);
    expect(contourFactors(pair).outerNotches).toEqual([[4, 20, -1, -1, -1, -1], [4, 20, -1, -1, -1, -1]]);
    const corner = loop([[0, 0], [100, 0], [100, 50], [98, 50], [98, 40], [90, 40],
      [90, 50], [0, 50]]);
    expect(contourFactors(corner).outerNotches).toEqual([[8, 10, -1, -1, -1, -1]]);
  });

  test("CW-wound step notch swaps the land sides", () => {
    const cw: ClassSeg[] = [...step(8, 10, 2)].reverse().map((s) =>
      s.kind === "line" ? { kind: "line" as const, p1: s.p2, p2: s.p1 } : s,
    );
    expect(contourFactors(cw).outerNotches).toEqual([[8, 10, 2, -1, 30, -1]]);
  });
});

// concaveNotchShrink (v426concavefilletednotch,
// hairpinfilletedtip §4.1): the effective shrink factor of a
// child outline with a concave tangent arc — signed miter sum
// with concave arcs at their sweep. Measured §0 (battery
// v426concavefilletednotch, generator offsetLoop flown
// contours exact at perimeter - F*d, err 0.000): tri notch
// hw0.5 rf0.05 F8.794 (signed -48.131), stadium notch w0.5
// F8.858, rect slot fillet r1 F8.858, two tri notches F9.588,
// notch + convex filleted spike F25.174 (convex arc keeps its
// miter term — the tip add-back baseline).
describe("concaveNotchShrink (v426concavefilletednotch)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 },
  });
  // Generator-style arc (radians + direction) as a ClassSeg
  // (degrees, CCW span; a clockwise traversal enters at e1).
  const arc = (
    cx: number, cy: number, r: number, a0: number, a1: number, ccw: boolean,
  ): ClassSeg => ({
    kind: "arc", c: { x: cx, y: cy }, r,
    a0: ((ccw ? a0 : a1) * 180) / Math.PI,
    a1: ((ccw ? a1 : a0) * 180) / Math.PI,
  });
  function triNotch(hw: number, L: number, rf: number, cx = 40): ClassSeg[] {
    const alpha = Math.atan2(hw, L), t = rf / Math.tan(alpha), sl = Math.hypot(hw, L);
    const ux = hw / sl, uy = L / sl;
    const tr = { x: cx + t * ux, y: 50 - L + t * uy };
    const tl = { x: cx - t * ux, y: 50 - L + t * uy };
    const c = { x: cx, y: 50 - L + rf / Math.sin(alpha) };
    return [
      line(30, 30, 50, 30), line(50, 30, 50, 50), line(50, 50, cx + hw, 50),
      line(cx + hw, 50, tr.x, tr.y),
      arc(c.x, c.y, rf, Math.atan2(tr.y - c.y, tr.x - c.x), Math.atan2(tl.y - c.y, tl.x - c.x), false),
      line(tl.x, tl.y, cx - hw, 50), line(cx - hw, 50, 30, 50), line(30, 50, 30, 30),
    ];
  }
  const stadiumNotch = (w: number, L: number): ClassSeg[] => [
    line(30, 30, 50, 30), line(50, 30, 50, 50), line(50, 50, 40 + w, 50),
    line(40 + w, 50, 40 + w, 50 - L),
    arc(40, 50 - L, w, 0, Math.PI, false),
    line(40 - w, 50 - L, 40 - w, 50), line(40 - w, 50, 30, 50), line(30, 50, 30, 30),
  ];
  const rectNotchFillet = (r: number): ClassSeg[] => [
    line(30, 30, 50, 30), line(50, 30, 50, 50), line(50, 50, 42, 50),
    line(42, 50, 42, 40 + r),
    arc(42 - r, 40 + r, r, 0, -Math.PI / 2, false),
    line(42 - r, 40, 38 + r, 40),
    arc(38 + r, 40 + r, r, -Math.PI / 2, Math.PI, false),
    line(38, 40 + r, 38, 50), line(38, 50, 30, 50), line(30, 50, 30, 30),
  ];

  test("tri notch hw0.5 rf0.05: F8.794, not |signed| 48.131", () => {
    expect(concaveNotchShrink(triNotch(0.5, 15, 0.05))).toBeCloseTo(8.794, 3);
  });

  test("stadium notch w0.5: semicircle at its sweep, F8.858", () => {
    expect(concaveNotchShrink(stadiumNotch(0.5, 15))).toBeCloseTo(8.858, 3);
  });

  test("rect slot fillet r1: signed-positive form, F8.858", () => {
    expect(concaveNotchShrink(rectNotchFillet(1))).toBeCloseTo(8.858, 3);
  });

  test("CW-wound tri notch reads the same factor", () => {
    // A CW wire lists segs in traversal order with lines
    // oriented along it (arcs keep their CCW span, entered
    // at e1) — winding-normalised, same factor.
    const cw = [...triNotch(0.5, 15, 0.05)]
      .reverse()
      .map((s) => (s.kind === "line" ? line(s.p2.x, s.p2.y, s.p1.x, s.p1.y) : s));
    expect(concaveNotchShrink(cw)).toBeCloseTo(8.794, 3);
  });

  test("convex filleted tip: no concave arc, no factor", () => {
    const hw = 2, L = 20, rf = 0.5;
    const alpha = Math.atan2(hw, L), t = rf / Math.tan(alpha), sl = Math.hypot(hw, L);
    const ux = hw / sl, uy = -L / sl;
    const tr = { x: 40 + t * ux, y: 50 + L + t * uy };
    const tl = { x: 40 - t * ux, y: 50 + L + t * uy };
    const c = { x: 40, y: 50 + L - rf / Math.sin(alpha) };
    const spike: ClassSeg[] = [
      line(30, 30, 50, 30), line(50, 30, 50, 50), line(50, 50, 42, 50),
      line(42, 50, tr.x, tr.y),
      arc(c.x, c.y, rf, Math.atan2(tr.y - c.y, tr.x - c.x), Math.atan2(tl.y - c.y, tl.x - c.x), true),
      line(tl.x, tl.y, 38, 50), line(38, 50, 30, 50), line(30, 50, 30, 30),
    ];
    expect(concaveNotchShrink(spike)).toBeNull();
  });

  test("sharp rect notch: no arc, no factor (shrink exact)", () => {
    const sharp: ClassSeg[] = [
      line(30, 30, 50, 30), line(50, 30, 50, 50), line(50, 50, 42, 50),
      line(42, 50, 42, 40), line(42, 40, 38, 40), line(38, 40, 38, 50),
      line(38, 50, 30, 50), line(30, 50, 30, 30),
    ];
    expect(concaveNotchShrink(sharp)).toBeNull();
  });

  test("kinked concave arc: no factor (detour terms unmodelled)", () => {
    // Semicircular scallop r5 in the top edge: mouth turns
    // +pi/2 — the arc is not tangent to its neighbours.
    const scallop: ClassSeg[] = [
      line(30, 30, 50, 30), line(50, 30, 50, 50), line(50, 50, 45, 50),
      arc(40, 50, 5, 0, Math.PI, false),
      line(35, 50, 30, 50), line(30, 50, 30, 30),
    ];
    expect(concaveNotchShrink(scallop)).toBeNull();
  });

  test("poly/circle segs: no factor", () => {
    expect(concaveNotchShrink([{ kind: "circle", c: { x: 40, y: 40 }, r: 10 }])).toBeNull();
    expect(
      concaveNotchShrink([
        line(30, 30, 50, 30),
        { kind: "poly", pts: [{ x: 50, y: 30 }, { x: 50, y: 50 }, { x: 30, y: 50 }] },
        line(30, 50, 30, 30),
      ]),
    ).toBeNull();
  });
});

// contourFactors outerChannels (v426nonrecttrimrecord,
// trimrecord §4.1 / trimvnotch §4.4): the general
// outer-channel trim record [mouth, length, factor,
// clearance] for a non-rectangular excursion cut into a
// straight edge — arc-bottom notch, unequal sides,
// hook/spiral channel, bulb chamber. Once the offset
// bridges the mouth, flown = factor price
// -(length-mouth) - factor*d + bridge excess (probe grid
// battery §0: hook/spiral/arcBot/uneqRect/trap bridged
// exact at d > mouth/2 once d reaches the void clearance;
// a chamber lobe survives below clearance). Rectangular
// notches (own record), V-notches (two-seg chain,
// trimvnotch), a semicircular bite (one arc), tabs, and
// plain rects carry no channel record; a channel whose
// chain contains a rectangular notch (wide mouth, inner
// rect neck) carries none either — the rect record stands.
// RED on the base: outerChannels is an empty stub.
describe("contourFactors outerChannels (v426nonrecttrimrecord)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line",
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  });
  const poly = (pts: [number, number][]): ClassSeg[] =>
    pts.map((p, i) => {
      const q = pts[(i + 1) % pts.length]!;
      return line(p[0], p[1], q[0], q[1]);
    });
  const hook = poly([[0,0],[50,0],[50,50],[27,50],[27,30],[11,30],[11,34],[23,34],[23,50],[0,50]]);
  const spiral = poly([[0,0],[50,0],[50,50],[27,50],[27,24],[8,24],[8,44],[20,44],[20,32],[13,32],[13,36],[16,36],[16,40],[12,40],[12,28],[23,28],[23,50],[0,50]]);

  test("hook channel reads [4, 68, -1.288, ~2.41]", () => {
    const ch = contourFactors(hook).outerChannels;
    expect(ch.length).toBe(1);
    expect(ch[0]![0]).toBeCloseTo(4, 6);
    expect(ch[0]![1]).toBeCloseTo(68, 6);
    expect(ch[0]![2]).toBeCloseTo(-1.288, 3);
    expect(ch[0]![3]).toBeGreaterThan(2.3);
    expect(ch[0]![3]).toBeLessThan(2.5);
  });

  test("spiral channel reads [4, 156, -3.004, ~2.46]", () => {
    const ch = contourFactors(spiral).outerChannels;
    expect(ch.length).toBe(1);
    expect(ch[0]![0]).toBeCloseTo(4, 6);
    expect(ch[0]![1]).toBeCloseTo(156, 6);
    expect(ch[0]![2]).toBeCloseTo(-3.004, 3);
    expect(ch[0]![3]).toBeGreaterThan(2.3);
    expect(ch[0]![3]).toBeLessThan(2.6);
  });

  test("arc-bottom notch w4 h18 reads [4, 42.283, 0, ~2.03]", () => {
    const arcBot: ClassSeg[] = [
      line(0, 0, 50, 0), line(50, 0, 50, 50), line(50, 50, 27, 50),
      line(27, 50, 27, 32),
      { kind: "arc", c: { x: 25, y: 32 }, r: 2, a0: 180, a1: 360 },
      line(23, 32, 23, 50), line(23, 50, 0, 50), line(0, 50, 0, 0),
    ];
    const ch = contourFactors(arcBot).outerChannels;
    expect(ch.length).toBe(1);
    expect(ch[0]![0]).toBeCloseTo(4, 6);
    expect(ch[0]![1]).toBeCloseTo(42.283, 3);
    expect(ch[0]![2]).toBeCloseTo(0, 3);
    expect(ch[0]![3]).toBeGreaterThan(1.95);
    expect(ch[0]![3]).toBeLessThan(2.15);
  });

  test("unequal-sided channel w4 h20/10 reads bottom-notch record, no channel (shallowbottomtrim exclusion)", () => {
    const uneq = poly([[0,0],[50,0],[50,50],[27,50],[27,30],[23,40],[23,50],[0,50]]);
    // Stack composition: the three-seg bottom-notch chain is
    // owned by outerBottomNotches [4,2,20,2,10]; the channel
    // scan excludes it or the bridged correction double-counts.
    expect(contourFactors(uneq).outerBottomNotches).toEqual([[4, 2, 20, 2, 10]]);
    const ch = contourFactors(uneq).outerChannels;
    expect(ch.length).toBe(0);
    expect(contourFactors(uneq).outerNotches).toEqual([]);
  });

  test("bulb chamber reads [4, 76, -1.717, ~7.18] (clearance gates the price)", () => {
    const bulb = poly([[0,0],[50,0],[50,50],[27,50],[27,44],[35,44],[35,30],[15,30],[15,44],[23,44],[23,50],[0,50]]);
    const ch = contourFactors(bulb).outerChannels;
    expect(ch.length).toBe(1);
    expect(ch[0]![0]).toBeCloseTo(4, 6);
    expect(ch[0]![1]).toBeCloseTo(76, 6);
    expect(ch[0]![2]).toBeCloseTo(-1.717, 3);
    expect(ch[0]![3]).toBeGreaterThan(6.9);
    expect(ch[0]![3]).toBeLessThan(7.4);
  });

  test("CW-wound hook reads the same record", () => {
    const cw: ClassSeg[] = [...hook].reverse().map((s) =>
      s.kind === "line" ? { kind: "line" as const, p1: s.p2, p2: s.p1 } : s,
    );
    const ch = contourFactors(cw).outerChannels;
    expect(ch.length).toBe(1);
    expect(ch[0]![0]).toBeCloseTo(4, 6);
    expect(ch[0]![1]).toBeCloseTo(68, 6);
    expect(ch[0]![2]).toBeCloseTo(-1.288, 3);
  });

  test("rect notch, V-notch, bite, tab, rect carry no channel record", () => {
    const rectNotch = poly([[0,0],[50,0],[50,50],[27,50],[27,30],[23,30],[23,50],[0,50]]);
    expect(contourFactors(rectNotch).outerChannels).toEqual([]);
    expect(contourFactors(rectNotch).outerNotches).toEqual([[4, 20, -1, -1, -1, -1]]);
    const v = poly([[0,0],[50,0],[50,50],[27,50],[25,30],[23,50],[0,50]]);
    expect(contourFactors(v).outerChannels).toEqual([]);
    const bite: ClassSeg[] = [
      line(0, 0, 50, 0), line(50, 0, 50, 50), line(50, 50, 27, 50),
      { kind: "arc", c: { x: 25, y: 50 }, r: 2, a0: 180, a1: 360 },
      line(23, 50, 0, 50), line(0, 50, 0, 0),
    ];
    expect(contourFactors(bite).outerChannels).toEqual([]);
    const tab = poly([[0,0],[50,0],[50,50],[27,50],[27,60],[23,60],[23,50],[0,50]]);
    expect(contourFactors(tab).outerChannels).toEqual([]);
    const rect = poly([[0,0],[30,0],[30,20],[0,20]]);
    expect(contourFactors(rect).outerChannels).toEqual([]);
  });

  test("wide mouth with inner rect neck: rect record stands, no channel", () => {
    const wide = poly([[0,0],[50,0],[50,50],[35,50],[35,44],[27,44],[27,30],[23,30],[23,44],[15,44],[15,50],[0,50]]);
    expect(contourFactors(wide).outerNotches).toEqual([[4, 14, 8, 8, 6, 6]]);
    expect(contourFactors(wide).outerChannels).toEqual([]);
  });

  test("two hooks read two records", () => {
    const two = poly([[0,0],[60,0],[60,50],[52,50],[52,30],[40,30],[40,34],[48,34],[48,50],[32,50],[32,30],[20,30],[20,34],[28,34],[28,50],[0,50]]);
    const ch = contourFactors(two).outerChannels;
    expect(ch.length).toBe(2);
    for (const r of ch) {
      expect(r[0]).toBeCloseTo(4, 6);
      expect(r[1]).toBeCloseTo(60, 6);
    }
  });
});

// Shallow slant lobe clearance (v426shallowslantlobe,
// kinkedarcchannel §4.1): the void inradius does not bound
// the shallow-slant lobe — a wide shallow excursion's offset
// walls meet in a spike past the mouth line that survives
// until the spike apex enters the mouth-corner arcs, well
// past mouth/2 and the inradius. Penta w12 (slant walls,
// shallow V bottom) flown vs bridged: err +1.470 at d 6.35
// (factor +0.454), bridged exact only from ~8.3; tangent
// slant arc a-45 r2 w9.657: factor exact at d 6.35, bridged
// -1.827; trap w12b6h3 bridged +1.774 at d 6.35, factor
// exact. Clearance must read the lobe-death d (spike apex
// entry: penta/trap 8.485, tangent slant arc 6.828), not
// the inradius (2.153 / 2.023 / 1.519 on the base — RED).
// Deep/chamber forms keep their inradius clearance (hook,
// bulb, arc-bottom pins above stand).
describe("contourFactors shallow slant lobe clearance (v426shallowslantlobe)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line",
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  });
  const poly = (pts: [number, number][]): ClassSeg[] =>
    pts.map((p, i) => {
      const q = pts[(i + 1) % pts.length]!;
      return line(p[0], p[1], q[0], q[1]);
    });

  test("penta w12 slant walls: clearance is lobe death 8.485, not inradius", () => {
    const penta = poly([[0,0],[50,0],[50,50],[31,50],[28,47],[25,45.5],[22,47],[19,50],[0,50]]);
    const ch = contourFactors(penta).outerChannels;
    expect(ch.length).toBe(1);
    expect(ch[0]![0]).toBeCloseTo(12, 6);
    expect(ch[0]![3]).toBeCloseTo(8.485, 3);
  });

  test("CW penta reads the same lobe clearance", () => {
    const penta = poly([[0,0],[50,0],[50,50],[31,50],[28,47],[25,45.5],[22,47],[19,50],[0,50]]);
    const cw: ClassSeg[] = [...penta].reverse().map((s) =>
      s.kind === "line" ? { kind: "line" as const, p1: s.p2, p2: s.p1 } : s,
    );
    const ch = contourFactors(cw).outerChannels;
    expect(ch.length).toBe(1);
    expect(ch[0]![3]).toBeCloseTo(8.485, 3);
  });

  test("tangent slant arc a-45 r2: clearance is lobe death 6.828", () => {
    const mx = 25 + 2 * Math.cos(-Math.PI / 4) + (50 - (48 + 2 * Math.sin(-Math.PI / 4)));
    const tx = 25 + 2 * Math.cos(-Math.PI / 4);
    const ty = 48 + 2 * Math.sin(-Math.PI / 4);
    const shape: ClassSeg[] = [
      line(0, 0, 50, 0), line(50, 0, 50, 50), line(50, 50, mx, 50),
      line(mx, 50, tx, ty),
      { kind: "arc", c: { x: 25, y: 48 }, r: 2, a0: 225, a1: 315 },
      line(50 - tx, ty, 50 - mx, 50), line(50 - mx, 50, 0, 50), line(0, 50, 0, 0),
    ];
    const ch = contourFactors(shape).outerChannels;
    expect(ch.length).toBe(1);
    expect(ch[0]![0]).toBeCloseTo(9.657, 3);
    expect(ch[0]![3]).toBeCloseTo(6.828, 3);
  });

  // Rebase composition (onto b822481a): v426shallowbottomtrim
  // landed after this slice was cut and owns the flat-bottom
  // trap form exact (outerBottomNotches trim record, flown-
  // measured pricing in est_profile_outer.test.ts) — the trap
  // no longer reads a channel record, so the lobe-clearance
  // leg stands on the penta / tangent-arc chains above and
  // the trap pins the bottom-notch classification instead.
  test("shallow trap w12b6h3: bottom-notch record, no channel (shallowbottomtrim owns trap)", () => {
    const trap = poly([[0,0],[50,0],[50,50],[31,50],[28,47],[22,47],[19,50],[0,50]]);
    const f = contourFactors(trap);
    expect(f.outerChannels).toEqual([]);
    expect(f.outerBottomNotches).toEqual([[12, 3, 3, 3, 3]]);
  });

  test("deep trap w8b4h10: bottom-notch record, no channel (no lobe overreach)", () => {
    const trap = poly([[0,0],[50,0],[50,50],[29,50],[27,40],[23,40],[21,50],[0,50]]);
    const f = contourFactors(trap);
    expect(f.outerChannels).toEqual([]);
    expect(f.outerBottomNotches).toEqual([[8, 2, 10, 2, 10]]);
  });
});

// contourFactors outerLobeWindows (v426lobewindowprice,
// shallowslantlobe §4.1): shallow line-chain excursions
// (trap/penta) whose spike lobe survives past the channel
// clearance. Record [mouth, lobeDeath, clearance, interior
// chain pts in mouth frame]. Trap w12b6h3 death 8.485,
// w8b6h2 death 5.000, penta w12 death 8.485 (probe grid
// battery §0). Deep/hook/bulb/dovetail/rect carry none.
// RED on the base: outerLobeWindows is an empty stub.
describe("contourFactors outerLobeWindows (v426lobewindowprice)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line",
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  });
  const poly = (pts: [number, number][]): ClassSeg[] =>
    pts.map((p, i) => {
      const q = pts[(i + 1) % pts.length]!;
      return line(p[0], p[1], q[0], q[1]);
    });
  const trap = poly([[0,0],[50,0],[50,50],[31,50],[28,47],[22,47],[19,50],[0,50]]);

  // Drain stack2 landing composition: HEAD
  // shallowbottomtrim/shallowslantlobe own the flat-bottom
  // trap exact (outerBottomNotches trim record, no channel)
  // — a lobe window on top would double-price the envelope.
  // The window stands on the penta chain (no bottom record).
  test("trap w12b6h3: bottom-notch record, no lobe window (HEAD owns trap)", () => {
    const f = contourFactors(trap);
    expect(f.outerLobeWindows).toEqual([]);
    expect(f.outerBottomNotches).toEqual([[12, 3, 3, 3, 3]]);
  });

  test("trap w8b6h2 bottom-notch owned; penta w12 death 8.485", () => {
    const t8 = poly([[0,0],[50,0],[50,50],[29,50],[28,48],[22,48],[21,50],[0,50]]);
    const tf = contourFactors(t8);
    expect(tf.outerLobeWindows).toEqual([]);
    expect(tf.outerBottomNotches).toEqual([[8, 3, 2, 3, 2]]);
    const penta = poly([[0,0],[50,0],[50,50],[31,50],[28,47],[25,45.5],[22,47],[19,50],[0,50]]);
    const prec = contourFactors(penta).outerLobeWindows;
    expect(prec.length).toBe(1);
    expect(prec[0]![0]).toBeCloseTo(12, 6);
    expect(prec[0]![1]).toBeGreaterThan(8.4);
    expect(prec[0]![1]).toBeLessThan(8.6);
    expect(prec[0]!.slice(3)).toEqual([3, -3, 0, -4.5, -3, -3]);
  });

  test("CW-wound trap: bottom-notch owned, no lobe window", () => {
    const cw: ClassSeg[] = [...trap].reverse().map((s) =>
      s.kind === "line" ? { kind: "line" as const, p1: s.p2, p2: s.p1 } : s,
    );
    expect(contourFactors(cw).outerLobeWindows).toEqual([]);
  });

  test("deep trap, hook, bulb, dovetail, rect carry no lobe window", () => {
    const deep = poly([[0,0],[50,0],[50,50],[29,50],[27,40],[23,40],[21,50],[0,50]]);
    expect(contourFactors(deep).outerLobeWindows).toEqual([]);
    const hook = poly([[0,0],[50,0],[50,50],[27,50],[27,30],[11,30],[11,34],[23,34],[23,50],[0,50]]);
    expect(contourFactors(hook).outerLobeWindows).toEqual([]);
    const bulb = poly([[0,0],[50,0],[50,50],[27,50],[27,44],[35,44],[35,30],[15,30],[15,44],[23,44],[23,50],[0,50]]);
    expect(contourFactors(bulb).outerLobeWindows).toEqual([]);
    const dove = poly([[0,0],[50,0],[50,50],[27,50],[29,48],[21,48],[23,50],[0,50]]);
    expect(contourFactors(dove).outerLobeWindows).toEqual([]);
    const rect = poly([[0,0],[30,0],[30,20],[0,20]]);
    expect(contourFactors(rect).outerLobeWindows).toEqual([]);
  });
});

// filletedTipArcs (v426hairpinfilletedtip, hairpinsteiner
// §4.2): signed tangent arcs of a child outline, [sweep, r]
// winding-normalised (concave sweep negative) — the
// arc-vanish add-back records. Tangent tri-spike hw2 L20
// rf0.5 reads [[2.942256, 0.5]]; a rounded L (5 convex r2 +
// concave inner-corner fillet r2) reads five [pi/2, 2] and
// one [-pi/2, 2] (dropping the concave arc over-priced the
// flown contour by 0.429 mm at d 1, 1.363 at d 3.175);
// filletedTipArcs (v426hairpinfilletedtip, hairpinsteiner
// §4.2): convex tangent arcs of an outline, [sweep, r]
// winding-normalised — the arc-vanish add-back records.
// Tangent tri-spike hw2 L20 rf0.5 reads [[2.942256, 0.5]];
// stadium (sweep pi), concave filleted notch (signed miter
// sum negative), kinked tip (non-tangent neighbours), sharp
// hairpin (junction turn past the flip), and a plain rect
// carry no record.
describe("filletedTipArcs (v426hairpinfilletedtip / v426hairpintipouter)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line",
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  });
  const arc = (cx: number, cy: number, r: number, a0: number, a1: number): ClassSeg => ({
    kind: "arc",
    c: { x: cx, y: cy },
    r,
    a0,
    a1,
  });
  // Body (30,30)-(50,50) + tri spike hw2 L20 filleted rf0.5:
  // tangent points (40.498, 65.025) / (39.502, 65.025), centre
  // (40, 64.975), sweep 168.578deg = 2.942256 rad.
  const triSpike = (): ClassSeg[] => {
    const alpha = Math.atan2(2, 20);
    const t = 0.5 / Math.tan(alpha);
    const sl = Math.hypot(2, 20);
    const tr = { x: 40 + (t * 2) / sl, y: 70 - (t * 20) / sl };
    const tl = { x: 40 - (t * 2) / sl, y: 70 - (t * 20) / sl };
    const c = { x: 40, y: 70 - 0.5 / Math.sin(alpha) };
    const deg = (p: { x: number; y: number }) =>
      (Math.atan2(p.y - c.y, p.x - c.x) * 180) / Math.PI;
    return [
      line(30, 30, 50, 30), line(50, 30, 50, 50), line(50, 50, 42, 50),
      line(42, 50, tr.x, tr.y), arc(c.x, c.y, 0.5, deg(tr), deg(tl)),
      line(tl.x, tl.y, 38, 50), line(38, 50, 30, 50), line(30, 50, 30, 30),
    ];
  };

  test("tangent filleted spike reads [[2.942256, 0.5]]", () => {
    const tips = filletedTipArcs(triSpike());
    expect(tips.length).toBe(1);
    expect(tips[0]![0]).toBeCloseTo(2.942255, 6);
    expect(tips[0]![1]).toBeCloseTo(0.5, 9);
  });

  test("CW-wound spike reads the same record", () => {
    const cw = [...triSpike()].reverse().map((s) =>
      s.kind === "line" ? { kind: "line" as const, p1: s.p2, p2: s.p1 } : s,
    );
    const tips = filletedTipArcs(cw);
    expect(tips.length).toBe(1);
    expect(tips[0]![0]).toBeCloseTo(2.942255, 6);
    expect(tips[0]![1]).toBeCloseTo(0.5, 9);
  });

  test("rounded rect reads four [pi/2, r] arcs", () => {
    const tips = filletedTipArcs([
      line(32, 30, 48, 30), arc(48, 32, 2, -90, 0),
      line(50, 32, 50, 48), arc(48, 48, 2, 0, 90),
      line(48, 50, 32, 50), arc(32, 48, 2, 90, 180),
      line(30, 48, 30, 32), arc(32, 32, 2, 180, 270),
    ]);
    expect(tips.length).toBe(4);
    for (const [theta, r] of tips) {
      expect(theta).toBeCloseTo(Math.PI / 2, 9);
      expect(r).toBe(2);
    }
  });

  test("rounded L reads five convex arcs and one signed concave arc", () => {
    // L 40x40, convex corners r2 x5, concave inner corner
    // filleted r2 (centre (22,22), tangent points (22,20) /
    // (20,22)): P154.850 S8.000, flown contour 148.566 at
    // d 1 and 132.379 at d 3.175 — exact only with the
    // concave term priced uncapped.
    const tips = filletedTipArcs([
      line(2, 0, 38, 0), arc(38, 2, 2, -90, 0),
      line(40, 2, 40, 18), arc(38, 18, 2, 0, 90),
      line(38, 20, 22, 20), arc(22, 22, 2, 180, 270),
      line(20, 22, 20, 38), arc(18, 38, 2, 0, 90),
      line(18, 40, 2, 40), arc(2, 38, 2, 90, 180),
      line(0, 38, 0, 2), arc(2, 2, 2, 180, 270),
    ]);
    expect(tips.length).toBe(6);
    const convex = tips.filter(([theta]) => theta > 0);
    const concave = tips.filter(([theta]) => theta < 0);
    expect(convex.length).toBe(5);
    for (const [theta, r] of convex) {
      expect(theta).toBeCloseTo(Math.PI / 2, 9);
      expect(r).toBe(2);
    }
    expect(concave.length).toBe(1);
    expect(concave[0]![0]).toBeCloseTo(-Math.PI / 2, 9);
    expect(concave[0]![1]).toBe(2);
  });

  test("concave fillet alone (sharp convex corners) reads signed", () => {
    // Same L with sharp convex corners: the lone concave
    // arc still corrects the signed-shrink linear form
    // (flown 150.712 at d 1 vs linear 151.142).
    const tips = filletedTipArcs([
      line(0, 0, 40, 0), line(40, 0, 40, 20), line(40, 20, 22, 20),
      arc(22, 22, 2, 180, 270),
      line(20, 22, 20, 40), line(20, 40, 0, 40), line(0, 40, 0, 0),
    ]);
    expect(tips.length).toBe(1);
    expect(tips[0]![0]).toBeCloseTo(-Math.PI / 2, 9);
    expect(tips[0]![1]).toBe(2);
  });

  test("stadium spike (sweep pi) carries no record", () => {
    expect(filletedTipArcs([
      line(30, 30, 50, 30), line(50, 30, 50, 50), line(50, 50, 40.5, 50),
      line(40.5, 50, 40.5, 70), arc(40, 70, 0.5, 0, 180),
      line(39.5, 70, 39.5, 50), line(39.5, 50, 30, 50), line(30, 50, 30, 30),
    ])).toEqual([]);
  });

  test("concave filleted notch carries no record", () => {
    // Tri notch hw0.5 L15 rf0.05: signed miter sum -48.131,
    // loopShrink's absolute value is not the add-back baseline.
    const alpha = Math.atan2(0.5, 15);
    const t = 0.05 / Math.tan(alpha);
    const sl = Math.hypot(0.5, 15);
    const tr = { x: 40 + (t * 0.5) / sl, y: 35 + (t * 15) / sl };
    const tl = { x: 40 - (t * 0.5) / sl, y: 35 + (t * 15) / sl };
    const c = { x: 40, y: 35 + 0.05 / Math.sin(alpha) };
    const deg = (p: { x: number; y: number }) =>
      (Math.atan2(p.y - c.y, p.x - c.x) * 180) / Math.PI;
    expect(filletedTipArcs([
      line(30, 30, 50, 30), line(50, 30, 50, 50), line(50, 50, 40.5, 50),
      line(40.5, 50, tr.x, tr.y), arc(c.x, c.y, 0.05, deg(tr), deg(tl)),
      line(tl.x, tl.y, 39.5, 50), line(39.5, 50, 30, 50), line(30, 50, 30, 30),
    ])).toEqual([]);
  });

  test("kinked tip arc (non-tangent neighbours) carries no record", () => {
    const r = 0.5;
    const e0 = { x: 40 + r * Math.cos(-10 * Math.PI / 180), y: 64 + r * Math.sin(-10 * Math.PI / 180) };
    const e1 = { x: 40 + r * Math.cos(190 * Math.PI / 180), y: 64 + r * Math.sin(190 * Math.PI / 180) };
    expect(filletedTipArcs([
      line(30, 30, 50, 30), line(50, 30, 50, 50), line(50, 50, 42, 50),
      line(42, 50, e0.x, e0.y), arc(40, 64, r, -10, 190),
      line(e1.x, e1.y, 38, 50), line(38, 50, 30, 50), line(30, 50, 30, 30),
    ])).toEqual([]);
  });

  test("sharp hairpin and plain rect carry no record", () => {
    expect(filletedTipArcs([
      line(30, 30, 50, 30), line(50, 30, 50, 50), line(50, 50, 40.1, 50),
      line(40.1, 50, 40, 63.9), line(40, 63.9, 39.9, 50),
      line(39.9, 50, 30, 50), line(30, 50, 30, 30),
    ])).toEqual([]);
    expect(filletedTipArcs([
      line(30, 30, 50, 30), line(50, 30, 50, 50),
      line(50, 50, 30, 50), line(30, 50, 30, 30),
    ])).toEqual([]);
  });
});

// contourFactors arcBiteChains (v426twobiteshared,
// arcbitemouth §4.3): a semicircular bite whose neighbour
// is an arc, or two bites sharing a neighbour line, carry
// no single-bite record (v426arcbitemouth owns the single
// line-neighbour bite; its emission requires line
// neighbours AND line far neighbours, so these forms are
// disjoint). The chain record is the shared-line
// decomposition: one flat record per maximal bite cluster,
// [farPrev, (kind, size, theta, turnAfter) x elements] in
// CCW traversal — kind 0 line (size = length, theta 0),
// kind 1 arc (size = r, theta = signed sweep; a bite reads
// -pi) — boundary elements are lines, farPrev/farNext (the
// last turnAfter) are the far junction turns.
// outerContourPerim replicates the generator's local joins
// from it at rMax <= d <= 2*rMax. Census (battery §0):
// twoBites r3+r5 shared32 factor over flown 7.401 at
// d6.35, arc-neighbour convex R8 over 7.180, far concave
// R8 over 4.392; sweep resid <=0.0001 in window.
// RED on the base: arcBiteChains is undefined.
describe("contourFactors arcBiteChains (v426twobiteshared)", () => {
// contourFactors arcBites (v426asymmouthjoin, arcbitemouth
// §4.4+§4.5): the semicircular-bite neighbour record
// [r, turnA, turnB, L1, L2, farPrev, farNext] (CCW) — same
// shape as v426arcbitemouth's record (DONE awaiting cohort,
// not in this tree) so the stack composes one emission; this
// slice's consumer prices the PRE-VANISH join-arc form at
// d < r (stair turnB=0 factor over flown 1.363 mm at
// d 3.175, r 5). Line neighbours + line far neighbours
// only: two bites sharing a neighbour line and arc
// neighbours carry no record (bound stands). RED on base:
// arcBites is undefined.
describe("contourFactors arcBites (v426asymmouthjoin)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 },
  });
  const arc = (cx: number, cy: number, r: number, a0: number, a1: number): ClassSeg => ({
    kind: "arc", c: { x: cx, y: cy }, r, a0, a1,
  });
  const r3 = (chains: number[][]) => chains.map((c) => c.map((v) => Math.round(v * 1000) / 1000));
  const twoBites: ClassSeg[] = [
    line(0, 0, 80, 0), line(80, 0, 80, 20), line(80, 20, 63, 20),
    arc(60, 20, 3, 180, 0), line(57, 20, 25, 20), arc(20, 20, 5, 180, 0),
    line(15, 20, 0, 20), line(0, 20, 0, 0),
  ];

  test("two bites sharing a neighbour line: one chain record", () => {
    expect(r3(contourFactors(twoBites).arcBiteChains)).toEqual([[
      1.571,
      0, 17, 0, 1.571, 1, 3, -3.142, 1.571, 0, 32, 0, 1.571,
      1, 5, -3.142, 1.571, 0, 15, 0, 1.571,
    ]]);
  });

  test("CW listing records the identical chain", () => {
    const cw: ClassSeg[] = [...twoBites].reverse().map((seg) =>
      seg.kind === "line" ? { kind: "line" as const, p1: seg.p2, p2: seg.p1 } : seg,
    );
    expect(r3(contourFactors(cw).arcBiteChains)).toEqual(
      r3(contourFactors(twoBites).arcBiteChains),
    );
  });

  test("arc neighbour (convex R8 tangent, west): chain record", () => {
    const cs: ClassSeg[] = [
      line(0, 0, 80, 0), line(80, 0, 80, 20), line(80, 20, 55, 20),
      arc(50, 20, 5, 180, 0), arc(37, 20, 8, 0, 90),
      line(37, 28, 0, 28), line(0, 28, 0, 0),
    ];
    expect(r3(contourFactors(cs).arcBiteChains)).toEqual([[
      1.571, 0, 25, 0, 1.571, 1, 5, -3.142, 0, 1, 8, 1.571, 0, 0, 37, 0, 1.571,
    ]]);
  });

  test("far concave arc (R8 fillet past the west line): chain record", () => {
    const cs: ClassSeg[] = [
      line(0, 0, 80, 0), line(80, 0, 80, 20), line(80, 20, 55, 20),
      arc(50, 20, 5, 180, 0), line(45, 20, 35, 20), arc(35, 28, 8, 180, 270),
      line(27, 28, 27, 40), line(27, 40, 0, 40), line(0, 40, 0, 0),
    ];
    expect(r3(contourFactors(cs).arcBiteChains)).toEqual([[
      1.571,
      0, 25, 0, 1.571, 1, 5, -3.142, 1.571, 0, 10, 0, 0,
      1, 8, -1.571, 0, 0, 12, 0, 1.571,
    ]]);
  });

  test("single line-neighbour bite: no chain (arcbitemouth owns it)", () => {
    const cs: ClassSeg[] = [
      line(0, 0, 80, 0), line(80, 0, 80, 20), line(80, 20, 55, 20),
      arc(50, 20, 5, 180, 0), line(45, 20, 0, 20), line(0, 20, 0, 0),
    ];
    expect(contourFactors(cs).arcBiteChains).toEqual([]);
  });

  test("arc neighbours both sides: no chain (arc-arc join residual)", () => {
    const cs: ClassSeg[] = [
      line(0, 0, 80, 0), line(80, 0, 80, 28), line(80, 28, 58, 28),
      arc(58, 20, 8, 90, 180), arc(45, 20, 5, 180, 0), arc(34, 20, 6, 0, 90),
      line(34, 26, 0, 26), line(0, 26, 0, 0),
    ];
    expect(contourFactors(cs).arcBiteChains).toEqual([]);
  });

  test("rect: no chain", () => {
    const cs: ClassSeg[] = [line(0, 0, 40, 0), line(40, 0, 40, 30), line(40, 30, 0, 30), line(0, 30, 0, 0)];
    expect(contourFactors(cs).arcBiteChains).toEqual([]);
  });
});

// contourFactors shortSegments (v426shortsegmentrecord,
// trimnotchpairinteract §4.1): a line segment between a
// concave and a convex right-angle corner (either order)
// whose length R < d flies (2-pi/2)d over the outward
// factor on the plain offset path — L-step R0.01..3 err
// -1.363 at d 3.175, R = d exact, mirror step identical,
// staircase additive, tab sides exact to d 20 (probe
// ~/workspace/tmp-scratch/v426shortsegmentrecord/probe*.ts).
// The record is the segment length per mixed segment,
// excluding recorded-notch sides and mouth lands (the
// notch record + its land correction own those; a shallow
// notch's h1 sides must not double-charge). Non-right-
// angle turns carry no record (slant riser 15deg err
// -0.717/-2.457 by sign — nonrect trim residual).
// RED on the base: shortSegments is an empty stub.
// contourFactors stairTreads / landRisers
// (v426stairtreadcompose, shortsegmentrecord §4.1): adjacent
// short mixed segments compose sub-additively. A stair tread
// between two risers is itself a mixed segment, so riser +
// tread + riser records would price 3 plain excesses where
// the flown contour carries 2 (R1 g1 excess 2.725 at
// d 3.175, every tread 0.01..30); the convex-shared
// riser/tread pair flies one plain, the concave-shared pair
// caps at plain + 2(d - riser) once per run (R3 g1 excess
// 1.713, 3-riser R3 excess 3.075). Records carry
// [tread, riser at convex end, riser at concave end, cap]
// with cap 1 only on a run's final tread. A notch mouth land
// + short riser pair flies min(2 plain, plain +
// 2(d - max(land, riser))) on the wide-deep plain path
// (land 3 riser 1 excess 1.713, land 1 riser 1 exact 2.725);
// records carry [land, riser, notch width, notch depth] on
// either side of the notch. Tab tops (convex-convex) and
// single steps carry no record. RED on the base: both scans
// are stubbed [].
describe("contourFactors stairTreads/landRisers (v426stairtreadcompose)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line",
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  });
  const poly = (pts: [number, number][]): ClassSeg[] =>
    pts.map((p, i) => {
      const q = pts[(i + 1) % pts.length]!;
      return line(p[0], p[1], q[0], q[1]);
    });
  // L-step: tread 60 (convex->concave) + riser R
  // (concave->convex).
  const lStep = (r: number): ClassSeg[] =>
    poly([[0, 0], [100, 0], [100, 50], [40, 50], [40, 50 + r], [0, 50 + r]]);

  test("L-step R1 reads [60, 1]; mirror step reads [1, 60]", () => {
    expect(contourFactors(lStep(1)).shortSegments).toEqual([60, 1]);
    const mirror = poly([[0, 0], [100, 0], [100, 51], [60, 51], [60, 50], [0, 50]]);
    expect(contourFactors(mirror).shortSegments).toEqual([1, 60]);
  });

  test("CW-wound L-step reads the same lengths", () => {
    const cw: ClassSeg[] = [...lStep(1)].reverse().map((s) =>
      s.kind === "line" ? { kind: "line" as const, p1: s.p2, p2: s.p1 } : s,
    );
    expect([...contourFactors(cw).shortSegments].sort((a, b) => a - b)).toEqual([1, 60]);
  });

  test("rect and recorded notch (sides + lands excluded) read []", () => {
    expect(contourFactors(poly([[0, 0], [30, 0], [30, 20], [0, 20]])).shortSegments).toEqual([]);
    // Shallow 20x1 and filled 4x10 notches on a 100x50 top:
    // sides/lands are the notch record's, not this one.
    const notch = (w: number, h: number): ClassSeg[] =>
      poly([[0, 0], [100, 0], [100, 50], [50 + w / 2, 50], [50 + w / 2, 50 - h], [50 - w / 2, 50 - h], [50 - w / 2, 50], [0, 50]]);
    expect(contourFactors(notch(20, 1)).shortSegments).toEqual([]);
    expect(contourFactors(notch(4, 10)).shortSegments).toEqual([]);
  });

  test("tab reads [23, 10, 10, 23]; staircase reads each tread + riser", () => {
    const tab = poly([[0, 0], [50, 0], [50, 50], [27, 50], [27, 60], [23, 60], [23, 50], [0, 50]]);
    expect(contourFactors(tab).shortSegments).toEqual([23, 10, 10, 23]);
    const stair = poly([[0, 0], [100, 0], [100, 50], [70, 50], [70, 51], [40, 51], [40, 52], [0, 52]]);
    expect(contourFactors(stair).shortSegments).toEqual([30, 1, 30, 1]);
  });

  test("wide notch land g2 + short riser R1: land excluded, riser reads [1]", () => {
    const step = poly([[0, 0], [100, 0], [100, 50], [50, 50], [50, 40], [42, 40], [42, 50], [40, 50], [40, 51], [0, 51]]);
    expect(contourFactors(step).outerNotches).toEqual([[8, 10, -1, 2, -1, 1]]);
    expect(contourFactors(step).shortSegments).toEqual([1]);
  });

  test("unequal notch sides carry records (no notch record owns them)", () => {
    const uneq = poly([[0, 0], [100, 0], [100, 50], [54, 50], [54, 49], [46, 49], [46, 40], [0, 40]]);
    expect(contourFactors(uneq).outerNotches).toEqual([]);
    // Down side 1, bottom 8, up side 9, left land 46 — all
    // mixed; only the R1 side charges at d 3.175.
    expect(contourFactors(uneq).shortSegments).toEqual([1, 8, 9, 46]);
  });

  test("non-right-angle riser (15deg slant) carries no record", () => {
    const a = (15 * Math.PI) / 180;
    const slant = poly([[0, 0], [100, 0], [100, 50], [40, 50], [40 + Math.sin(a), 50 + Math.cos(a)], [0, 50 + Math.cos(a)]]);
    expect(contourFactors(slant).shortSegments).toEqual([]);
  });
});

// contourFactors arcBites (v426arcbitemouth, concavearcbite
// §4.2): the per-arc neighbour record for a semicircular
// concave bite with line neighbours/far neighbours —
// [r, turnA, turnB, L1, L2, farPrev, farNext] in CCW
// traversal. Past d = r the flown outward form depends on
// that geometry (angled mouths miter-trim, flat/slanted
// fly a join arc + moves diagonal, short neighbours
// shorten it), so [theta, r] alone cannot price it:
// east-angled residual +1.02..+3.75 mm after the bounded
// bite term at d = 6.35, short west under by 0.62,
// symmetric exact (battery §0 sweep). A bite sharing a
// neighbour line with another bite (far neighbour is an
// arc) carries no record and keeps the bound.
describe("contourFactors arcBites (v426arcbitemouth)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line",
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  });
  const arc = (cx: number, cy: number, r: number, a0: number, a1: number): ClassSeg => ({
    kind: "arc",
    c: { x: cx, y: cy },
    r,
    a0,
    a1,
  });
  const bite: ClassSeg[] = [
    line(0, 0, 40, 0),
    line(40, 0, 40, 20),
    line(40, 20, 25, 20),
    arc(20, 20, 5, 180, 0),
    line(15, 20, 0, 20),
    line(0, 20, 0, 0),
  ];

  test("symmetric bite records [5, pi/2, pi/2, 15, 15, pi/2, pi/2]", () => {
    const rec = contourFactors(bite).arcBites;
    expect(rec.length).toBe(1);
    expect(rec[0]![0]).toBe(5);
    expect(rec[0]![1]).toBeCloseTo(Math.PI / 2, 9);
    expect(rec[0]![2]).toBeCloseTo(Math.PI / 2, 9);
    expect(rec[0]![3]).toBeCloseTo(15, 9);
    expect(rec[0]![4]).toBeCloseTo(15, 9);
    expect(rec[0]![5]).toBeCloseTo(Math.PI / 2, 9);
    expect(rec[0]![6]).toBeCloseTo(Math.PI / 2, 9);
  });

  test("east-angled mouth records the angled turnA, CW listing reads the same", () => {
    const h = (225 * Math.PI) / 180;
    const ex = 25 - 18 * Math.cos(h);
    const ey = 20 - 18 * Math.sin(h);
    const east: ClassSeg[] = [
      line(0, 0, 40, 0),
      line(40, 0, ex, ey),
      line(ex, ey, 25, 20),
      arc(20, 20, 5, 180, 0),
      line(15, 20, 0, 20),
      line(0, 20, 0, 0),
    ];
    const rec = contourFactors(east).arcBites;
    expect(rec.length).toBe(1);
    expect(rec[0]![1]).toBeCloseTo(Math.PI / 4, 9);
    expect(rec[0]![3]).toBeCloseTo(18, 9);
    expect(rec[0]![5]).toBeCloseTo(2.287, 3);
    const cw = [...east].reverse().map((s) =>
      s.kind === "line" ? { kind: "line" as const, p1: s.p2, p2: s.p1 } : s,
    );
    expect(contourFactors(cw).arcBites).toEqual(rec);
  });

  test("two bites sharing a neighbour line carry no record (bound stands)", () => {
    const two: ClassSeg[] = [
      line(0, 0, 80, 0),
      line(80, 0, 80, 20),
      line(80, 20, 63, 20),
      arc(60, 20, 3, 180, 0),
      line(57, 20, 25, 20),
      arc(20, 20, 5, 180, 0),
      line(15, 20, 0, 20),
      line(0, 20, 0, 0),
    ];
    expect(contourFactors(two).arcBites).toEqual([]);
  });

  test("no bite, no record", () => {
    const rect: ClassSeg[] = [line(0, 0, 40, 0), line(40, 0, 40, 20), line(40, 20, 0, 20), line(0, 20, 0, 0)];
    expect(contourFactors(rect).arcBites).toEqual([]);
  });
});

// kinkedChildContour (v426kinkedjunctiondetour): the classifier
// record for a child outline with a kinked (non-tangent) arc
// junction — base + per-arc [theta, r, dIn, dOut, lenIn,
// lenOut], winding-normalised. Tangent forms emit nothing (the
// signed_shrink / tip_arcs siblings own them); arc-arc
// junctions and poly/circle outlines emit nothing.
describe("kinkedChildContour (v426kinkedjunctiondetour)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg =>
    ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
  // Kinked concave notch arc r2 centre (40,42), CCW span
  // 160deg -> 20deg through the bottom in traversal (theta
  // -3.840), mouth lines from (44,50) / to (36,50).
  const kinkNotch: ClassSeg[] = (() => {
    const r = 2;
    const c = { x: 40, y: 42 };
    const e0 = {
      x: c.x + r * Math.cos((20 * Math.PI) / 180),
      y: c.y + r * Math.sin((20 * Math.PI) / 180),
    };
    const e1 = {
      x: c.x + r * Math.cos((160 * Math.PI) / 180),
      y: c.y + r * Math.sin((160 * Math.PI) / 180),
    };
    return [
      line(30, 30, 50, 30), line(50, 30, 50, 50), line(50, 50, 44, 50),
      line(44, 50, e0.x, e0.y),
      { kind: "arc", c, r, a0: 160, a1: 20 },
      line(e1.x, e1.y, 36, 50), line(36, 50, 30, 50), line(30, 50, 30, 30),
    ];
  })();

  test("kinked concave notch: base 7.819, arc tuple measured", () => {
    const k = kinkedChildContour(kinkNotch)!;
    expect(k.base).toBeCloseTo(7.819, 3);
    expect(k.arcs.length).toBe(1);
    const [theta, r, dIn, dOut, lenIn, lenOut] = k.arcs[0]!;
    expect(theta).toBeCloseTo(-3.839724, 6);
    expect(r).toBe(2);
    expect(dIn).toBeCloseTo(0.631195, 6);
    expect(dOut).toBeCloseTo(0.631195, 6);
    expect(lenIn).toBeCloseTo(7.617, 3);
    expect(lenOut).toBeCloseTo(7.617, 3);
  });

  test("CW-listed outline reads the same record", () => {
    // Reverse the wire: lines swap ends, the arc keeps its CCW
    // (a0, a1) span (reverseSegs convention).
    const cw = [...kinkNotch].reverse().map((s) =>
      s.kind === "line" ? line(s.p2.x, s.p2.y, s.p1.x, s.p1.y) : s);
    const k = kinkedChildContour(cw)!;
    expect(k.base).toBeCloseTo(7.819, 3);
    expect(k.arcs[0]![0]).toBeCloseTo(-3.839724, 6);
    expect(k.arcs[0]![2]).toBeCloseTo(0.631195, 6);
    expect(k.arcs[0]![3]).toBeCloseTo(0.631195, 6);
  });

  test("scallop r5: mouth turns pi/2, base 6.858", () => {
    const k = kinkedChildContour([
      line(20, 30, 60, 30), line(60, 30, 60, 50), line(60, 50, 45, 50),
      { kind: "arc", c: { x: 40, y: 50 }, r: 5, a0: 180, a1: 0 },
      line(35, 50, 20, 50), line(20, 50, 20, 30),
    ])!;
    expect(k.base).toBeCloseTo(6.858, 3);
    expect(k.arcs[0]![0]).toBeCloseTo(-Math.PI, 6);
    expect(k.arcs[0]![2]).toBeCloseTo(Math.PI / 2, 6);
    expect(k.arcs[0]![3]).toBeCloseTo(Math.PI / 2, 6);
  });

  test("tangent filleted tip emits nothing (tip_arcs sibling)", () => {
    // Tri spike hw2 L20 rf0.5, tangent arc junctions.
    const hw = 2;
    const L = 20;
    const rf = 0.5;
    const alpha = Math.atan2(hw, L);
    const t = rf / Math.tan(alpha);
    const sl = Math.hypot(hw, L);
    const ux = hw / sl;
    const uy = -L / sl;
    const tr = { x: 40 + t * ux, y: 50 + L + t * uy };
    const tl = { x: 40 - t * ux, y: 50 + L + t * uy };
    const c = { x: 40, y: 50 + L - rf / Math.sin(alpha) };
    const deg = (p: { x: number; y: number }) =>
      (Math.atan2(p.y - c.y, p.x - c.x) * 180) / Math.PI;
    expect(kinkedChildContour([
      line(30, 30, 50, 30), line(50, 30, 50, 50), line(50, 50, 42, 50),
      line(42, 50, tr.x, tr.y),
      { kind: "arc", c, r: rf, a0: deg(tr), a1: deg(tl) },
      line(tl.x, tl.y, 38, 50), line(38, 50, 30, 50), line(30, 50, 30, 30),
    ])).toBeNull();
  });

  test("thin stadium-end + scallop: winding from traversal, emits nothing", () => {
    // Rect x20..50 y30..40, tangent semicircle r5 c(50,35),
    // scallop r5 c(35,40) (verifier §5). Stored-ends chord area
    // flips the winding sign (the CW-traversed scallop's chord
    // reverses), emitting base -6 with flipped arc signs and
    // pricing est contour 105.027 vs flown 79.073 at EM3.175.
    // With the traversal sign the semicircle's arcRun = pi hits
    // the degenerate cap: null, linear pricing stands (79.081).
    const stadium: ClassSeg[] = [
      line(20, 30, 50, 30),
      { kind: "arc", c: { x: 50, y: 35 }, r: 5, a0: -90, a1: 90 },
      line(50, 40, 40, 40),
      { kind: "arc", c: { x: 35, y: 40 }, r: 5, a0: 180, a1: 0 },
      line(30, 40, 20, 40), line(20, 40, 20, 30),
    ];
    expect(kinkedChildContour(stadium)).toBeNull();
    const cw = [...stadium].reverse().map((s) =>
      s.kind === "line" ? line(s.p2.x, s.p2.y, s.p1.x, s.p1.y) : s);
    expect(kinkedChildContour(cw)).toBeNull();
  });

  test("sharp outline, circle, and arc-arc junction emit nothing", () => {
    expect(kinkedChildContour([
      line(30, 30, 50, 30), line(50, 30, 50, 50),
      line(50, 50, 30, 50), line(30, 50, 30, 30),
    ])).toBeNull();
    expect(kinkedChildContour([
      { kind: "circle", c: { x: 40, y: 40 }, r: 10 },
    ])).toBeNull();
    // Two arcs meeting at a kink (no line neighbour).
    expect(kinkedChildContour([
      line(30, 30, 50, 30), line(50, 30, 50, 50), line(50, 50, 45, 50),
      { kind: "arc", c: { x: 40, y: 50 }, r: 5, a0: 0, a1: 90 },
      { kind: "arc", c: { x: 35, y: 55 }, r: 5, a0: -90, a1: 180 },
      line(30, 55, 30, 30),
    ])).toBeNull();
  });
});

describe("contourFactors stairTreads/landRisers composition (v426stairtreadcompose)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg =>
    ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
  const loop = (pts: [number, number][]): ClassSeg[] =>
    pts.map(([x, y], i) => {
      const [nx, ny] = pts[(i + 1) % pts.length]!;
      return line(x, y, nx, ny);
    });
  const stair = (rs: number[], gs: number[]): ClassSeg[] => {
    const pts: [number, number][] = [[0, 0], [100, 0], [100, 50], [60, 50]];
    let x = 60;
    let y = 50;
    rs.forEach((r, i) => {
      y += r;
      pts.push([x, y]);
      if (i < gs.length) {
        x -= gs[i]!;
        pts.push([x, y]);
      }
    });
    pts.push([0, y]);
    return loop(pts);
  };
  const step = (w: number, h: number, g: number, r: number): ClassSeg[] =>
    loop([[0, 0], [100, 0], [100, 50], [40 + g + w, 50], [40 + g + w, 50 - h],
      [40 + g, 50 - h], [40 + g, 50], [40, 50], [40, 50 + r], [0, 50 + r]]);

  test("stair R1 tread 1 reads the mixed run, no land record", () => {
    const f = contourFactors(stair([1, 1], [1]));
    expect(f.stairTreads).toEqual([[0, 40, 1, 1, 1]]);
    expect(f.landRisers).toEqual([]);
  });

  test("unequal risers and long run read as one run record", () => {
    expect(contourFactors(stair([1, 3], [1])).stairTreads).toEqual([[0, 40, 1, 1, 3]]);
    expect(contourFactors(stair([3, 1], [1])).stairTreads).toEqual([[0, 40, 3, 1, 1]]);
expect(contourFactors(stair([1, 1, 1], [1, 1])).stairTreads).toEqual([[0, 40, 1, 1, 1, 1, 1]]);
  });

  test("mirror stair and CW stair read the same tread record", () => {
    const mirror = loop([[0, 0], [100, 0], [100, 52], [61, 52], [61, 51],
      [60, 51], [60, 50], [0, 50]]);
    expect(contourFactors(mirror).stairTreads).toEqual([[0, 1, 1, 1, 60]]);
    const cw: ClassSeg[] = [...stair([1, 1], [1])].reverse().map((s) =>
      s.kind === "line" ? { kind: "line" as const, p1: s.p2, p2: s.p1 } : s,
    );
    expect(contourFactors(cw).stairTreads).toEqual([[0, 1, 1, 1, 40]]);
  });

  test("single step, tab and rect carry no composition record", () => {
    expect(contourFactors(stair([1], [])).stairTreads).toEqual([]);
    const tab = loop([[0, 0], [100, 0], [100, 50], [50.5, 50], [50.5, 51],
      [49.5, 51], [49.5, 50], [0, 50]]);
    expect(contourFactors(tab).stairTreads).toEqual([]);
    expect(contourFactors(loop([[0, 0], [10, 0], [10, 10], [0, 10]])).landRisers)
      .toEqual([]);
  });

  test("wide notch land 3 + riser 1 reads [[3, 1, 8, 10]] either side", () => {
    expect(contourFactors(step(8, 10, 3, 1)).landRisers).toEqual([[3, 1, 8, 10]]);
    const mirror = loop([[0, 0], [100, 0], [100, 51], [60, 51], [60, 50],
      [57, 50], [57, 40], [49, 40], [49, 50], [0, 50]]);
    expect(contourFactors(mirror).landRisers).toEqual([[3, 1, 8, 10]]);
    expect(contourFactors(step(8, 10, 3, 1)).stairTreads).toEqual([]);
  });

  test("channel lands both sides; filled/shallow lands record too", () => {
    const chan = loop([[0, 0], [100, 0], [100, 51], [53, 51], [53, 50],
      [52, 50], [52, 40], [44, 40], [44, 50], [43, 50], [43, 51], [0, 51]]);
    expect(contourFactors(chan).landRisers).toEqual([
      [1, 1, 8, 10],
      [1, 1, 8, 10],
    ]);
    expect(contourFactors(step(4, 20, 1, 1)).landRisers).toEqual([[1, 1, 4, 20]]);
    expect(contourFactors(step(20, 1, 1, 1)).landRisers).toEqual([[1, 1, 20, 1]]);
  });
});
// contourFactors outerLobes (v426elbowlobeband,
// nonrecttrimrecord §4.1): elbow/chamber lobe band
// w/2 < d < clearance — the outward contour bridges the
// mouth and still flies the surviving void lobe, while
// the factor prices the whole excursion chain (hook s6
// flown 226.540 = bridged 221.806 + lobe 4.734 vs factor
// 275.861 at d 3.175; spiral d 2.05 lobe 22.849, factor
// err 121.459; bulb d 3.175 lobe 42.927). Record per
// line-chain excursion: [mouth, chain, factorExc,
// clearance, d0, lobe0, ...] knots of lobe perimeter
// (erosion of the void extended past the mouth — the
// dovetail transition lobe bulges through the mouth
// plane). Rect notch / unequal rect (clearance ~ w/2),
// rect, L, tab carry no record. RED on the base:
// outerLobes is an empty stub.
describe("contourFactors outerLobes (v426elbowlobeband)", () => {

// contourFactors arcBiteBoth (v426arcneighbourbite,
// twobiteshared §4.2): a semicircular bite with tangent
// CONVEX arc neighbours on BOTH sides and line far
// neighbours carries one record [r, thetaPrev, Rprev,
// thetaNext, Rnext] (CCW traversal). At d >= r the bite
// drops and the offset neighbour arcs trim at their
// north circle-circle intersection — the arc-arc trim
// rule outerContourPerim prices (factor over flown
// 7.835 at d6.35, 10.997 at d10 on R8+r5+R6; T resid
// <= 0.017 over 233 sweep cases, probe §0). Line-
// neighbour bites (arcbitemouth), one-sided arc
// neighbours and shared-line clusters (twobiteshared),
// kinked mouths and concave neighbours carry no record
// here — disjoint forms, no double subtract at stack.
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line",
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  });
  const poly = (pts: [number, number][]): ClassSeg[] =>
    pts.map((p, i) => {
      const q = pts[(i + 1) % pts.length]!;
      return line(p[0], p[1], q[0], q[1]);
    });
  const hook = (s: number) =>
    poly([[0, 0], [50, 0], [50, 50], [25 + s / 2, 50], [25 + s / 2, 30],
      [25 + s / 2 - 16, 30], [25 + s / 2 - 16, 30 + s], [25 - s / 2, 30 + s],
      [25 - s / 2, 50], [0, 50]]);
  const spiral = poly([[0, 0], [50, 0], [50, 50], [27, 50], [27, 24], [8, 24],
    [8, 44], [20, 44], [20, 32], [13, 32], [13, 36], [16, 36], [16, 40],
    [12, 40], [12, 28], [23, 28], [23, 50], [0, 50]]);
  const bulb = poly([[0, 0], [50, 0], [50, 50], [27, 50], [27, 44], [35, 44],
    [35, 30], [15, 30], [15, 44], [23, 44], [23, 50], [0, 50]]);
  const dove = poly([[0, 0], [50, 0], [50, 50], [27, 50], [31, 30], [19, 30],
    [23, 50], [0, 50]]);
  const lobeAt = (rec: number[], d: number): number => {
    let p = rec[rec.length - 1]!;
    for (let k = 4; k + 3 < rec.length; k += 2) {
      if (d >= rec[k]! && d <= rec[k + 2]!) {
        p = rec[k + 1]! + ((rec[k + 3]! - rec[k + 1]!) * (d - rec[k]!)) / (rec[k + 2]! - rec[k]!);
        break;
      }
    }
    return p;
  };

  test("hook s6 record [6, 66, -1.288, ~3.515], lobe 4.734 at d 3.175", () => {
    const recs = contourFactors(hook(6)).outerLobes;
    expect(recs.length).toBe(1);
    const r = recs[0]!;
    expect(r[0]).toBeCloseTo(6, 3);
    expect(r[1]).toBeCloseTo(66, 3);
    expect(r[2]).toBeCloseTo(-1.288, 3);
    expect(r[3]).toBeGreaterThan(3.4);
    expect(r[3]).toBeLessThan(3.6);
    expect(lobeAt(r, 3.175)).toBeCloseTo(4.734, 1);
    expect(r[4]).toBeCloseTo(3.02, 3);
  });

  test("bulb record [4, 76, -1.717, ~7.14], lobe 42.927 at d 3.175", () => {
    const recs = contourFactors(bulb).outerLobes;
    expect(recs.length).toBe(1);
    const r = recs[0]!;
    expect(r[0]).toBeCloseTo(4, 3);
    expect(r[1]).toBeCloseTo(76, 3);
    expect(r[2]).toBeCloseTo(-1.717, 3);
    expect(r[3]).toBeGreaterThan(7.0);
    expect(r[3]).toBeLessThan(7.3);
    expect(lobeAt(r, 3.175)).toBeCloseTo(42.927, 1);
    expect(lobeAt(r, 6.35)).toBeCloseTo(17.268, 1);
  });

  test("spiral record [4, 156, -3.004, ~2.343], lobe 22.849 at d 2.05", () => {
    const recs = contourFactors(spiral).outerLobes;
    expect(recs.length).toBe(1);
    const r = recs[0]!;
    expect(r[0]).toBeCloseTo(4, 3);
    expect(r[1]).toBeCloseTo(156, 3);
    expect(r[2]).toBeCloseTo(-3.004, 3);
    expect(r[3]).toBeGreaterThan(2.25);
    expect(r[3]).toBeLessThan(2.45);
    expect(lobeAt(r, 2.05)).toBeCloseTo(22.849, 1);
  });

  test("dovetail record [4, 52.792, -1.343, ~4.92], lobe 25.946 at d 3.175", () => {
    const recs = contourFactors(dove).outerLobes;
    expect(recs.length).toBe(1);
    const r = recs[0]!;
    expect(r[0]).toBeCloseTo(4, 3);
    expect(r[1]).toBeCloseTo(52.792, 2);
    expect(r[2]).toBeCloseTo(-1.343, 2);
    expect(r[3]).toBeGreaterThan(4.8);
    expect(r[3]).toBeLessThan(5.05);
    expect(lobeAt(r, 3.175)).toBeCloseTo(25.946, 1);
    // Transition band: lobe bulges through the mouth plane,
    // 42.686 at d 2.05 (void erosion alone reads 40.067).
    expect(lobeAt(r, 2.05)).toBeCloseTo(42.686, 1);
  });

  test("CW hook reads the same record head; two hooks read two", () => {
    const cw: ClassSeg[] = [...hook(6)].reverse().map((s) =>
      s.kind === "line" ? { kind: "line" as const, p1: s.p2, p2: s.p1 } : s,
    );
    const recs = contourFactors(cw).outerLobes;
    expect(recs.length).toBe(1);
    expect(recs[0]![0]).toBeCloseTo(6, 3);
    expect(recs[0]![1]).toBeCloseTo(66, 3);
    const two = poly([[0, 0], [70, 0], [70, 50], [58, 50], [58, 30], [42, 30],
      [42, 36], [52, 36], [52, 50], [28, 50], [28, 30], [12, 30], [12, 36],
      [22, 36], [22, 50], [0, 50]]);
    expect(contourFactors(two).outerLobes.length).toBe(2);
  });

  test("rect, rect notch, unequal rect, tab carry no record", () => {
    const rect = poly([[0, 0], [50, 0], [50, 50], [0, 50]]);
    const notch = poly([[0, 0], [50, 0], [50, 50], [27, 50], [27, 30], [23, 30], [23, 50], [0, 50]]);
    const uneq = poly([[0, 0], [50, 0], [50, 50], [27, 50], [27, 30], [23, 40], [23, 50], [0, 50]]);
    const tab = poly([[0, 0], [50, 0], [50, 50], [27, 50], [27, 60], [23, 60], [23, 50], [0, 50]]);
    for (const s of [rect, notch, uneq, tab]) {
      expect(contourFactors(s).outerLobes).toEqual([]);
    }
  });
});

describe("arcBiteBoth (v426arcneighbourbite)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg =>
    ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
  const arc = (cx: number, cy: number, r: number, a0: number, a1: number): ClassSeg => ({
    kind: "arc",
    c: { x: cx, y: cy },
    r,
    a0,
    a1,
  });
  // R8 east + bite r5 + R6 west, tangent mouths, line far
  // neighbours (the twobiteshared arc-both shape).
  const both: ClassSeg[] = [
    line(0, 0, 90, 0), line(90, 0, 90, 28), line(90, 28, 58, 28),
    arc(58, 20, 8, 90, 180), arc(45, 20, 5, 180, 0), arc(34, 20, 6, 0, 90),
    line(34, 26, 0, 26), line(0, 26, 0, 0),
  ];

  test("arc neighbours both sides read [[5, pi/2, 8, pi/2, 6]]", () => {
    expect(contourFactors(both).arcBiteBoth).toEqual([
      [5, Math.PI / 2, 8, Math.PI / 2, 6],
    ]);
  });

  test("CW-wound listing reads the same record", () => {
    const cw: ClassSeg[] = [...both].reverse().map((s) =>
      s.kind === "line" ? line(s.p2.x, s.p2.y, s.p1.x, s.p1.y) : s);
    expect(contourFactors(cw).arcBiteBoth).toEqual([
      [5, Math.PI / 2, 8, Math.PI / 2, 6],
    ]);
  });

  test("controls: line/one-sided/shared-line bites and rect carry no record", () => {
    const single = [
      line(0, 0, 80, 0), line(80, 0, 80, 20), line(80, 20, 55, 20),
      arc(50, 20, 5, 180, 0), line(45, 20, 0, 20), line(0, 20, 0, 0),
    ];
    const arcWest = [
      line(0, 0, 80, 0), line(80, 0, 80, 20), line(80, 20, 55, 20),
      arc(50, 20, 5, 180, 0), arc(37, 20, 8, 0, 90),
      line(37, 28, 0, 28), line(0, 28, 0, 0),
    ];
    const arcEast = [
      line(0, 0, 80, 0), line(80, 0, 80, 28), line(80, 28, 58, 28),
      arc(58, 20, 8, 90, 180), arc(45, 20, 5, 180, 0),
      line(40, 20, 0, 20), line(0, 20, 0, 0),
    ];
    const twoBites = [
      line(0, 0, 80, 0), line(80, 0, 80, 20), line(80, 20, 63, 20),
      arc(60, 20, 3, 180, 0), line(57, 20, 25, 20), arc(20, 20, 5, 180, 0),
      line(15, 20, 0, 20), line(0, 20, 0, 0),
    ];
    const rect = [line(0, 0, 30, 0), line(30, 0, 30, 20), line(30, 20, 0, 20), line(0, 20, 0, 0)];
    for (const cs of [single, arcWest, arcEast, twoBites, rect]) {
      expect(contourFactors(cs).arcBiteBoth).toEqual([]);
    }
  });

  test("kinked mouth (east arc exit tangent 30deg off) carries no record", () => {
    // East arc R8 ending at the bite entry (50, 20) heading
    // south+30deg: centre (50+8cos30, 20+8sin30), entry at
    // angle 120 (52.928, 30.928).
    const kinked: ClassSeg[] = [
      line(0, 0, 90, 0), line(90, 0, 90, 30.928), line(90, 30.928, 52.928, 30.928),
      arc(56.928, 24, 8, 120, 210), arc(45, 20, 5, 180, 0), arc(34, 20, 6, 0, 90),
      line(34, 26, 0, 26), line(0, 26, 0, 0),
    ];
    expect(contourFactors(kinked).arcBiteBoth).toEqual([]);
  });
});

describe("filledKinkContour (v426filledkinkedarc)", () => {
  const L = (x1: number, y1: number, x2: number, y2: number): ClassSeg =>
    ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
  const A = (cx: number, cy: number, r: number, a0: number, a1: number): ClassSeg =>
    ({ kind: "arc", c: { x: cx, y: cy }, r, a0, a1 });
  // Faithful 12-sample/edge densified poly, chained traversal.
  function poly(segs: ClassSeg[]): Pt[] {
    const pts: Pt[] = [];
    let prev: Pt | null = null;
    for (const s of segs) {
      const [e0, e1] = segEnds(s);
      const rev: boolean = prev !== null &&
        Math.hypot(e1.x - prev.x, e1.y - prev.y) < Math.hypot(e0.x - prev.x, e0.y - prev.y);
      if (s.kind === "line") {
        const a = rev ? s.p2 : s.p1;
        const b = rev ? s.p1 : s.p2;
        for (let i = 0; i < 12; i++) {
          pts.push({ x: a.x + ((b.x - a.x) * i) / 12, y: a.y + ((b.y - a.y) * i) / 12 });
        }
      } else if (s.kind === "arc") {
        let span = ((s.a1 - s.a0) % 360 + 360) % 360;
        if (rev) span = -span;
        const start = rev ? s.a1 : s.a0;
        for (let i = 0; i < 12; i++) {
          const a = ((start + (span * i) / 12) * Math.PI) / 180;
          pts.push({ x: s.c.x + s.r * Math.cos(a), y: s.c.y + s.r * Math.sin(a) });
        }
      }
      prev = rev ? e0 : e1;
    }
    return pts;
  }
  // Mouth-adjacent r5 arc east of a 4-wide notch.
  const adj = [
    L(0, 0, 40, 0), L(40, 0, 40, 35), L(40, 35, 27, 35), A(27, 30, 5, 90, 180),
    L(22, 30, 22, 20), L(22, 20, 18, 20), L(18, 20, 18, 30), L(18, 30, 0, 30),
    L(0, 30, 0, 0),
  ];

  test("mouth-adjacent arc: baseDelta 0.571, one kinked arc record", () => {
    const rec = filledKinkContour(adj, poly(adj));
    expect(rec).not.toBeNull();
    expect(rec!.baseDelta).toBeCloseTo(0.570796, 6);
    expect(rec!.arcs.length).toBe(1);
    expect(rec!.arcs[0]![0]).toBeCloseTo(Math.PI / 2, 9);
    expect(rec!.arcs[0]![1]).toBe(5);
    expect(rec!.arcs[0]![2]).toBeCloseTo(0, 9);
    expect(rec!.arcs[0]![3]).toBeCloseTo(-Math.PI / 2, 9);
    expect(rec!.arcs[0]![4]).toBeCloseTo(13, 9);
    expect(rec!.arcs[0]![5]).toBeCloseTo(4, 9);
    // Spliced outline is the filled outline (mouth line in).
    expect(rec!.spliced.length).toBe(7);
    expect(pocketNotches(adj, poly(adj)).length).toBe(1);
  });

  test("CW listing reads the same record (densified winding)", () => {
    const cw = [...adj].reverse().map((s) =>
      s.kind === "line" ? L(s.p2.x, s.p2.y, s.p1.x, s.p1.y) : s);
    const rec = filledKinkContour(cw, poly(cw));
    expect(rec).not.toBeNull();
    expect(rec!.baseDelta).toBeCloseTo(0.570796, 6);
    expect(rec!.arcs[0]![3]).toBeCloseTo(-Math.PI / 2, 9);
  });

  test("tangent-only filled outline: no record (filled-tip form owns it)", () => {
    const rr = [
      L(5, 0, 35, 0), A(35, 5, 5, -90, 0), L(40, 5, 40, 25), A(35, 25, 5, 0, 90),
      L(35, 30, 22, 30), L(22, 30, 22, 20), L(22, 20, 18, 20), L(18, 20, 18, 30),
      L(18, 30, 5, 30), A(5, 25, 5, 90, 180), L(0, 25, 0, 5), A(5, 5, 5, 180, 270),
    ];
    expect(filledKinkContour(rr, poly(rr))).toBeNull();
  });

  test("no notch: no record even with a kinked arc", () => {
    const kinked = [
      L(0, 0, 40, 0), L(40, 0, 40, 35), L(40, 35, 27, 35), A(27, 30, 5, 90, 180),
      L(22, 30, 0, 30), L(0, 30, 0, 0),
    ];
    expect(filledKinkContour(kinked, poly(kinked))).toBeNull();
  });

  test("tangent corners + concave arc ride the record (isolation)", () => {
    const tang = [
      L(5, 0, 35, 0), A(35, 5, 5, -90, 0), L(40, 5, 40, 35), L(40, 35, 27, 35),
      A(27, 30, 5, 90, 180), L(22, 30, 22, 20), L(22, 20, 18, 20), L(18, 20, 18, 30),
      L(18, 30, 5, 30), A(5, 25, 5, 90, 180), L(0, 25, 0, 5), A(5, 5, 5, 180, 270),
    ];
    const rec = filledKinkContour(tang, poly(tang));
    expect(rec).not.toBeNull();
    expect(rec!.baseDelta).toBeCloseTo(-0.716815, 6);
    expect(rec!.arcs.length).toBe(4);
    const conc = [
      L(0, 0, 40, 0), L(40, 0, 40, 35), L(40, 35, 27, 35), A(27, 30, 5, 90, 180),
      L(22, 30, 22, 20), L(22, 20, 18, 20), L(18, 20, 18, 30), L(18, 30, 13, 30),
      A(13, 33, 3, 180, 270), L(10, 33, 10, 38), L(10, 38, 0, 38), L(0, 38, 0, 0),
    ];
    const crec = filledKinkContour(conc, poly(conc));
    expect(crec).not.toBeNull();
    expect(crec!.baseDelta).toBeCloseTo(1.0, 6);
    expect(crec!.arcs.length).toBe(2);
    expect(crec!.arcs[1]![0]).toBeCloseTo(-Math.PI / 2, 9);
  });
});

// v426hookneighbourwall (hookarcbite §4.1): per-arc
// neighbour record for a hook/keyhole concave arc
// (theta in [-2pi,-pi-0.01)) with line neighbours and
// line far neighbours: arcHooks [phi, r, turnA, turnB,
// L1, L2, farPrev, farNext] (mm / radians, CCW
// traversal). Past d = r the arc drops outward and the
// flown bridge depends on the neighbour wall length the
// [theta, r] entry does not carry: keyhole wall25 keeps
// +50.167 mm/contour residual after the socket term at
// d = 6.25, wall0.1 keeps +0.367 — same arc entry.
// RED on the base: contourFactors emits no arcHooks.
describe("contourFactors hook neighbour record (v426hookneighbourwall)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 },
  });
  const arc = (cx: number, cy: number, r: number, a0: number, a1: number): ClassSeg => ({
    kind: "arc", c: { x: cx, y: cy }, r, a0, a1,
  });
  const hooks = (segs: ClassSeg[]): number[][] =>
    (contourFactors(segs) as { arcHooks?: number[][] }).arcHooks ?? [];
  // Keyhole phi270 r5 wall15 in a 100x60 rect (mouth top
  // y=60, walls x=53.536/46.464 down to y=45).
  const keyhole: ClassSeg[] = [
    line(0, 0, 100, 0), line(100, 0, 100, 60), line(100, 60, 53.536, 60),
    line(53.536, 60, 53.536, 45), arc(50, 41.464, 5, 135, 45),
    line(46.464, 45, 46.464, 60), line(46.464, 60, 0, 60), line(0, 60, 0, 0),
  ];

  test("keyhole270 wall15 emits [4.712, 5, 0.785, 0.785, 15, 15, 1.571, 1.571]", () => {
    const recs = hooks(keyhole);
    expect(recs.length).toBe(1);
    const want = [4.712389, 5, 0.785398, 0.785398, 15, 15, 1.570796, 1.570796];
    recs[0]!.forEach((v, i) => expect(v).toBeCloseTo(want[i]!, 3));
  });

  test("CW listing emits the identical record", () => {
    const cw = [...keyhole].reverse().map((s) =>
      s.kind === "line" ? line(s.p2.x, s.p2.y, s.p1.x, s.p1.y) : s,
    );
    const recs = hooks(cw);
    expect(recs.length).toBe(1);
    const want = [4.712389, 5, 0.785398, 0.785398, 15, 15, 1.570796, 1.570796];
    recs[0]!.forEach((v, i) => expect(v).toBeCloseTo(want[i]!, 3));
  });

  test("socket270 (zero wall) emits neighbour lengths 46.464", () => {
    const socket: ClassSeg[] = [
      line(0, 0, 100, 0), line(100, 0, 100, 60), line(100, 60, 53.536, 60),
      arc(50, 56.464, 5, 135, 45),
      line(46.464, 60, 0, 60), line(0, 60, 0, 0),
    ];
    const recs = hooks(socket);
    expect(recs.length).toBe(1);
    expect(recs[0]![4]).toBeCloseTo(46.464, 3);
    expect(recs[0]![5]).toBeCloseTo(46.464, 3);
    expect(recs[0]![2]).toBeCloseTo(2.356194, 3);
  });

  test("two hooks sharing a neighbour line emit no record", () => {
    // Sockets at cx=40 and cx=57.071 sharing the top line
    // between them: each far neighbour is the other arc.
    const two: ClassSeg[] = [
      line(0, 0, 120, 0), line(120, 0, 120, 50), line(120, 50, 60.607, 50),
      arc(57.071, 46.464, 5, 135, 45), line(53.536, 50, 43.536, 50),
      arc(40, 46.464, 5, 135, 45), line(36.464, 50, 0, 50), line(0, 50, 0, 0),
    ];
    expect(hooks(two)).toEqual([]);
  });

  test("controls: rect and semicircular bite emit no hook record", () => {
    const rect: ClassSeg[] = [
      line(0, 0, 40, 0), line(40, 0, 40, 20), line(40, 20, 0, 20), line(0, 20, 0, 0),
    ];
    expect(hooks(rect)).toEqual([]);
    const bite: ClassSeg[] = [
      line(0, 0, 80, 0), line(80, 0, 80, 40), line(80, 40, 45, 40),
      arc(40, 40, 5, 180, 0), line(35, 40, 0, 40), line(0, 40, 0, 0),
    ];
    expect(hooks(bite)).toEqual([]);
  });
});

// contourFactors arcMouths (v426mouthclosedbite, hookarcbite
// §4.2): the d<r mouth-closed record. A concave arc past the
// bite (theta < -pi) whose mouth neighbours are canonical —
// socket (neighbours collinear with the mouth chord, wall 0)
// or keyhole (parallel walls perpendicular to the chord, equal
// length w, far neighbours collinear with the chord) — closes
// at offset d = a = r*sin(phi/2), phi = -theta: past a the
// generator's trim drops the walls and flies a bridge + inner
// lobe, over-priced by S(phi,r,d) + 2w (battery §0). The record
// is [theta, r, w]. Angled/radial walls, the kinked hook, and
// the semicircular bite (phi = pi, closure at d = r) carry no
// record — their closure is neighbour-dependent and the factor
// bound stands. Diverging keyhole walls inside the direction
// tolerance likewise carry none beyond 0.0001mm net top
// widening (fix round, pinned below). RED on the base:
// arcMouths is undefined.
describe("contourFactors arcMouths (v426mouthclosedbite)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line",
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  });
  const arc = (cx: number, cy: number, r: number, a0: number, a1: number): ClassSeg => ({
    kind: "arc",
    c: { x: cx, y: cy },
    r,
    a0,
    a1,
  });
  // 80x50, socket270 r5 centred x=40 on the top edge.
  const a270 = 5 * Math.SQRT1_2;
  const socket270: ClassSeg[] = [
    line(0, 0, 80, 0), line(80, 0, 80, 50), line(80, 50, 40 + a270, 50),
    arc(40, 50 - a270, 5, 135, 45),
    line(40 - a270, 50, 0, 50), line(0, 50, 0, 0),
  ];
  // Keyhole phi270, parallel walls length w.
  const keyhole = (w: number, a = a270): ClassSeg[] => {
    const y = 50 - w;
    const cy = y - Math.sqrt(25 - a * a);
    const al = (Math.atan2(Math.sqrt(25 - a * a), a) * 180) / Math.PI;
    return [
      line(0, 0, 80, 0), line(80, 0, 80, 50), line(80, 50, 40 + a, 50),
      line(40 + a, 50, 40 + a, y), arc(40, cy, 5, 180 - al, al),
      line(40 - a, y, 40 - a, 50), line(40 - a, 50, 0, 50), line(0, 50, 0, 0),
    ];
  };

  test("socket270 reads [[-4.712, 5, 0]], keyhole wall15 [[-4.712, 5, 15]]", () => {
    const s = contourFactors(socket270).arcMouths;
    expect(s.length).toBe(1);
    expect(s[0]![0]).toBeCloseTo(-4.712, 3);
    expect(s[0]![1]).toBe(5);
    expect(s[0]![2]).toBe(0);
    const k = contourFactors(keyhole(15)).arcMouths;
    expect(k.length).toBe(1);
    expect(k[0]![0]).toBeCloseTo(-4.712, 3);
    expect(k[0]![2]).toBeCloseTo(15, 9);
    // Narrower mouth a=3 (phi 286deg): theta -4.996, wall 15.
    const k3 = contourFactors(keyhole(15, 3)).arcMouths;
    expect(k3.length).toBe(1);
    expect(k3[0]![0]).toBeCloseTo(-4.996, 3);
    expect(k3[0]![2]).toBeCloseTo(15, 9);
  });

  test("CW-wound socket/keyhole read the same record", () => {
    const cw = (cs: ClassSeg[]): ClassSeg[] =>
      [...cs].reverse().map((s) =>
        s.kind === "line" ? { kind: "line" as const, p1: s.p2, p2: s.p1 } : s,
      );
    expect(contourFactors(cw(socket270)).arcMouths[0]![2]).toBe(0);
    expect(contourFactors(cw(keyhole(15))).arcMouths[0]![2]).toBeCloseTo(15, 9);
  });

  test("angled/radial walls, kinked hook, bite, rect carry no record", () => {
    // Radial walls (45deg diverging, L=10): closure form is the
    // socket's but the walls are not canonical — no record.
    const ex = 40 + a270 + 10 * Math.SQRT1_2;
    const ey = 50 + 10 * Math.SQRT1_2;
    const radial: ClassSeg[] = [
      line(0, 0, 80, 0), line(80, 0, 80, ey), line(80, ey, ex, ey),
      line(ex, ey, 40 + a270, 50), arc(40, 50 - a270, 5, 135, 45),
      line(40 - a270, 50, 80 - ex, ey), line(80 - ex, ey, 0, ey), line(0, ey, 0, 0),
    ];
    expect(contourFactors(radial).arcMouths).toEqual([]);
    // Kinked hook270 (neighbour lines perpendicular, gap r):
    // over 31.282 at d=3.175, closure neighbour-set — no record.
    const hook: ClassSeg[] = [
      line(0, 0, 40, 0), line(40, 0, 40, 20), line(40, 20, 25, 20),
      arc(20, 20, 5, 90, 0),
      line(20, 25, 35, 25), line(35, 25, 35, 40), line(35, 40, 0, 40),
      line(0, 40, 0, 0),
    ];
    expect(contourFactors(hook).arcMouths).toEqual([]);
    // Semicircular bite phi=pi: diverging mouth, exact at d<r.
    const bite: ClassSeg[] = [
      line(0, 0, 80, 0), line(80, 0, 80, 40), line(80, 40, 45, 40),
      arc(40, 40, 5, 180, 0),
      line(35, 40, 0, 40), line(0, 40, 0, 0),
    ];
    expect(contourFactors(bite).arcMouths).toEqual([]);
    const rect = [line(0, 0, 30, 0), line(30, 0, 30, 20), line(30, 20, 0, 20), line(0, 20, 0, 0)];
    expect(contourFactors(rect).arcMouths).toEqual([]);
    // Stepped keyhole (west top edge 5 lower, walls 15 vs 10):
    // far neighbours not on the chord line — no record.
    const stepped: ClassSeg[] = [
      line(0, 0, 80, 0), line(80, 0, 80, 50), line(80, 50, 40 + a270, 50),
      line(40 + a270, 50, 40 + a270, 35), arc(40, 35 - a270, 5, 135, 45),
      line(40 - a270, 35, 40 - a270, 45), line(40 - a270, 45, 0, 45),
      line(0, 45, 0, 0),
    ];
    expect(contourFactors(stepped).arcMouths).toEqual([]);
  });

  // Fix round (verifier AS §5.1): diverging keyhole walls
  // inside the ~1.1deg direction tolerance were recorded, and
  // the consumer's S+2w-0.02 under-priced the flown loop —
  // walls +1.1deg both (top wider by w*tan(tilt) per side)
  // under 13.677 at d=3.6, +0.2deg under 0.766, +0.05deg
  // under 0.134 (1.180 at the gate d=a+0.021): the closure
  // shifts by the top widening, unbounded in w, and the
  // bridge excess derivative at the gate is ~17/mm per mm
  // of widening, so even 0.01mm/side under-prices by 0.206
  // at the gate. Emission must reject net top widening
  // beyond a displacement bound (sum of both walls'
  // widening <= 0.0001mm — tilt allowance scales as
  // bound/w); converging walls (top narrower, over >=
  // subtract) and slanted walls (net widening zero) keep
  // the record. RED on 672d190: every diverging case below
  // reads [[-4.712, 5, ~15]].
  test("diverging walls carry no record; converging/slanted/tiny keep it", () => {
    const keyTilt = (degE: number, degW: number, w = 15): ClassSeg[] => {
      const H = Math.max(50, w + 20);
      const y = H - w;
      const dxE = w * Math.tan((degE * Math.PI) / 180);
      const dxW = w * Math.tan((degW * Math.PI) / 180);
      return [
        line(0, 0, 80, 0), line(80, 0, 80, H), line(80, H, 40 + a270 + dxE, H),
        line(40 + a270 + dxE, H, 40 + a270, y), arc(40, y - a270, 5, 135, 45),
        line(40 - a270, y, 40 - a270 - dxW, H), line(40 - a270 - dxW, H, 0, H),
        line(0, H, 0, 0),
      ];
    };
    for (const deg of [0.05, 0.2, 1.1]) {
      expect(contourFactors(keyTilt(deg, deg)).arcMouths).toEqual([]);
      expect(contourFactors(keyTilt(deg, 0)).arcMouths).toEqual([]);
      expect(contourFactors(keyTilt(0, deg)).arcMouths).toEqual([]);
    }
    // Long wall, same small angle: widening scales with w.
    expect(contourFactors(keyTilt(0.05, 0.05, 60)).arcMouths).toEqual([]);
    // CW-wound diverging reads the same rejection.
    const cw = (cs: ClassSeg[]): ClassSeg[] =>
      [...cs].reverse().map((s) =>
        s.kind === "line" ? { kind: "line" as const, p1: s.p2, p2: s.p1 } : s,
      );
    expect(contourFactors(cw(keyTilt(0.2, 0.2))).arcMouths).toEqual([]);
    // Converging (-1.1deg both) and slanted (both east,
    // net widening zero) are safe forms — record stands.
    expect(contourFactors(keyTilt(-1.1, -1.1)).arcMouths.length).toBe(1);
    expect(contourFactors(keyTilt(1.1, -1.1)).arcMouths.length).toBe(1);
    // Displacement bound: net widening at the 0.0001mm bound
    // (0.00005 per wall at w=15) keeps the record; 0.00012mm
    // drops it.
    const degForDx = (dx: number) => (Math.atan(dx / 15) * 180) / Math.PI;
    expect(contourFactors(keyTilt(degForDx(0.00005), degForDx(0.00005))).arcMouths.length).toBe(1);
    expect(contourFactors(keyTilt(degForDx(0.00006), degForDx(0.00006))).arcMouths).toEqual([]);
  });
});
});

describe("contourFactors arcBites (v426asymmouthjoin)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line",
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  });
  const arc = (cx: number, cy: number, r: number, a0: number, a1: number): ClassSeg => ({
    kind: "arc",
    c: { x: cx, y: cy },
    r,
    a0,
    a1,
  });
  const stair: ClassSeg[] = [
    line(0, 0, 80, 0), line(80, 0, 80, 15), line(80, 15, 65, 15),
    line(65, 15, 65, 25), line(65, 25, 50, 25), arc(45, 25, 5, 180, 0),
    line(40, 25, 40, 35), line(40, 35, 25, 35), line(25, 35, 25, 45),
    line(25, 45, 0, 45), line(0, 45, 0, 0),
  ];
  const sym: ClassSeg[] = [
    line(0, 0, 80, 0), line(80, 0, 80, 40), line(80, 40, 45, 40),
    arc(40, 40, 5, 180, 0), line(35, 40, 0, 40), line(0, 40, 0, 0),
  ];
  const closeRec = (rec: number[], want: number[]) => {
    expect(rec.length).toBe(want.length);
    rec.forEach((v, i) => expect(v).toBeCloseTo(want[i]!, 9));
  };

  test("stair bite: turnB=0 record [5, pi/2, 0, 15, 10, pi/2, pi/2]", () => {
    const f = contourFactors(stair);
    expect(f.arcBites.length).toBe(1);
    closeRec(f.arcBites[0]!, [5, Math.PI / 2, 0, 15, 10, Math.PI / 2, Math.PI / 2]);
  });

  test("symmetric bite + CW listing: identical record", () => {
    const f = contourFactors(sym);
    expect(f.arcBites.length).toBe(1);
    closeRec(f.arcBites[0]!, [5, Math.PI / 2, Math.PI / 2, 35, 35, Math.PI / 2, Math.PI / 2]);
    const cw: ClassSeg[] = [...stair].reverse().map((s) =>
      s.kind === "line" ? { kind: "line" as const, p1: s.p2, p2: s.p1 } : s,
    );
    const fcw = contourFactors(cw);
    expect(fcw.arcBites.length).toBe(1);
    closeRec(fcw.arcBites[0]!, [5, Math.PI / 2, 0, 15, 10, Math.PI / 2, Math.PI / 2]);
  });

  test("two bites sharing a neighbour line / arc neighbour / rect: no record", () => {
    const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
      kind: "line",
      p1: { x: x1, y: y1 },
      p2: { x: x2, y: y2 },
    });
    const two: ClassSeg[] = [
      line(0, 0, 100, 0), line(100, 0, 100, 40), line(100, 40, 73, 40),
      arc(70, 40, 3, 180, 0), line(67, 40, 35, 40), arc(30, 40, 5, 180, 0),
      line(25, 40, 0, 40), line(0, 40, 0, 0),
    ];
    expect(contourFactors(two).arcBites).toEqual([]);
    const arcNb: ClassSeg[] = [
      line(0, 0, 80, 0), line(80, 0, 80, 32), arc(72, 32, 8, 0, 90),
      line(72, 40, 45, 40), arc(40, 40, 5, 180, 0), line(35, 40, 0, 40),
      line(0, 40, 0, 0),
    ];
    // Far neighbour is an arc: no record (arcneighbourbite
    // owns arc-neighbour forms; bound stands here).
    expect(contourFactors(arcNb).arcBites).toEqual([]);
    const rect: ClassSeg[] = [
      line(0, 0, 40, 0), line(40, 0, 40, 20), line(40, 20, 0, 20), line(0, 20, 0, 0),
    ];
    expect(contourFactors(rect).arcBites).toEqual([]);
  });
});

describe("roundJoinsOut far-join clearance records (v426farjoinland)", () => {
  const loop = (pts: [number, number][]): ClassSeg[] =>
    pts.map(([x, y], i) => {
      const [nx, ny] = pts[(i + 1) % pts.length]!;
      return { kind: "line" as const, p1: { x, y }, p2: { x: nx, y: ny } };
    });
  const out = (cs: ClassSeg[]): [number, number][] =>
    (contourFactors(cs) as unknown as { roundJoinsOut: [number, number][] }).roundJoinsOut;
  const stepG = (g: number): ClassSeg[] =>
    loop([[0, 0], [85, 0], [85, 40 - g], [60, 40 - g], [60, 40], [0, 40]]);

  test("step land g2: one record [pi/2, ~2.05]; g10: [pi/2, ~10.05]", () => {
    const r2 = out(stepG(2));
    expect(r2.length).toBe(1);
    expect(r2[0]![0]).toBeCloseTo(Math.PI / 2, 6);
    expect(r2[0]![1]).toBeCloseTo(2.05, 2);
    const r10 = out(stepG(10));
    expect(r10.length).toBe(1);
    expect(r10[0]![1]).toBeCloseTo(10.05, 2);
  });

  test("CW step reads the same record", () => {
    const cw: ClassSeg[] = [...stepG(2)].reverse().map((s) =>
      s.kind === "line" ? { kind: "line" as const, p1: s.p2, p2: s.p1 } : s,
    );
    const r = out(cw);
    expect(r.length).toBe(1);
    expect(r[0]![1]).toBeCloseTo(2.05, 2);
  });

  test("admitted forms carry none: rect, L, rect-notch mouth, V-notch mouth", () => {
    expect(out(loop([[0, 0], [85, 0], [85, 40], [0, 40]]))).toEqual([]);
    expect(out(loop([[0, 0], [60, 0], [60, 20], [20, 20], [20, 40], [0, 40]]))).toEqual([]);
    // Filled rect notch w4h10: mouth joins shadowed by the
    // opposite wall, priced by the notch trim term.
    expect(out(loop([[0, 0], [80, 0], [80, 40], [42, 40], [42, 30], [38, 30], [38, 40], [0, 40]]))).toEqual([]);
    // V-notch w6h20: mouth excess priced by the V term.
    expect(out(loop([[0, 0], [80, 0], [80, 40], [43, 40], [40, 20], [37, 40], [0, 40]]))).toEqual([]);
  });
});

describe("contourFactors channel risers (v426twonotchchannel)", () => {
  const loop = (pts: [number, number][]): ClassSeg[] =>
    pts.map(([x, y], i) => {
      const [nx, ny] = pts[(i + 1) % pts.length]!;
      return { kind: "line" as const, p1: { x, y }, p2: { x: nx, y: ny } };
    });
  const rectChan = loop([[0, 0], [120, 0], [120, 80], [63, 80], [63, 50],
    [62, 50], [62, 40], [58, 40], [58, 50], [57, 50], [57, 80], [0, 80]]);
  const vChan = loop([[0, 0], [120, 0], [120, 80], [63, 80], [63, 50],
    [62, 50], [60, 30], [58, 50], [57, 50], [57, 80], [0, 80]]);

  test("rect notch in channel floor reads lands + risers", () => {
    expect(contourFactors(rectChan).outerNotches).toEqual([[4, 10, 1, 1, 30, 30]]);
  });

  test("V notch in channel floor reads lands + risers, no channel record", () => {
    const f = contourFactors(vChan);
    expect(f.outerVNotches).toEqual([[4, 20, 1, 1, 30, 30]]);
    expect(f.outerChannels).toEqual([]);
  });

  test("one-sided step: riser only on the step side", () => {
    const step = loop([[0, 0], [100, 0], [100, 50], [50, 50], [50, 40],
      [42, 40], [42, 50], [40, 50], [40, 80], [0, 80]]);
    expect(contourFactors(step).outerNotches).toEqual([[8, 10, -1, 2, -1, 30]]);
  });

  test("plain notch: no lands, no risers", () => {
    const plain = loop([[0, 0], [100, 0], [100, 50], [52, 50], [52, 30],
      [48, 30], [48, 50], [0, 50]]);
    expect(contourFactors(plain).outerNotches).toEqual([[4, 20, -1, -1, -1, -1]]);
  });

  test("CW-wound channel swaps land/riser sides", () => {
    const cw: ClassSeg[] = [...rectChan].reverse().map((s) =>
      s.kind === "line" ? { kind: "line" as const, p1: s.p2, p2: s.p1 } : s,
    );
    expect(contourFactors(cw).outerNotches).toEqual([[4, 10, 1, 1, 30, 30]]);
  });
});

// contourFactors arc clusters (v426miterkinkprice,
// swingnontangent §4.1): the vanished-arc miter term is
// exact only for tangent line neighbours. A kink delta at
// an arc junction leaves estNoSwing - flown +0.194 mm/level
// at EM9.53 for delta=5deg r4 theta90 (+0.812 at 12.5deg,
// affine in R, exact surviving), and adjacent arcs leave
// +0.016-0.695 — contour_arcs [theta, r, dMax] plus the
// aggregated sharp do not carry the deltas / neighbour
// radii to correct either. contourFactors therefore emits
// one arc cluster per maximal arc run whose correction can
// be nonzero (2+ arcs, or a kinked junction): arcs
// [theta, r], the kink delta at every cluster junction,
// and each arc's contour_arcs index. A lone tangent arc
// reads no cluster (its miter price is already exact).
// Measured in battery_v426miterkinkprice §0. RED on base:
// arcClusters is the empty stub.
describe("contourFactors arc clusters (v426miterkinkprice)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line",
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  });
  const arc = (cx: number, cy: number, r: number, a0: number, a1: number): ClassSeg => ({
    kind: "arc",
    c: { x: cx, y: cy },
    r,
    a0,
    a1,
  });
  // r4 theta90 corner, both line neighbours kinked by delta.
  const kink = (deltaDeg: number): ClassSeg[] => {
    const t = Math.tan((deltaDeg * Math.PI) / 180);
    return [
      line(0, 36 * t, 36, 0),
      arc(36, 4, 4, -90, 0),
      line(40, 4, 40 - 36 * t, 40),
      line(40 - 36 * t, 40, 0, 40),
      line(0, 40, 0, 36 * t),
    ];
  };

  test("kink delta=5deg: one cluster, deltas 5deg both sides", () => {
    const f = contourFactors(kink(5));
    expect(f.arcClusters.length).toBe(1);
    const c = f.arcClusters[0]!;
    expect(c.arcs).toEqual([[Math.PI / 2, 4]]);
    expect(c.arc_indices).toEqual([0]);
    expect(c.deltas.length).toBe(2);
    expect(c.deltas[0]).toBeCloseTo((5 * Math.PI) / 180, 9);
    expect(c.deltas[1]).toBeCloseTo((5 * Math.PI) / 180, 9);
  });

  test("control: tangent lone arc reads no cluster", () => {
    expect(contourFactors(kink(0)).arcClusters).toEqual([]);
  });

  test("CW-wound kink reads the same cluster", () => {
    const cw: ClassSeg[] = [...kink(5)].reverse().map((s) =>
      s.kind === "line" ? { kind: "line" as const, p1: s.p2, p2: s.p1 } : s,
    );
    const f = contourFactors(cw);
    expect(f.arcClusters.length).toBe(1);
    expect(f.arcClusters[0]!.deltas[0]).toBeCloseTo((5 * Math.PI) / 180, 9);
    expect(f.arcClusters[0]!.deltas[1]).toBeCloseTo((5 * Math.PI) / 180, 9);
  });

  test("adjacent tangent arcs r10+r4: one cluster, deltas 0", () => {
    const u = { x: Math.cos(-Math.PI / 4), y: Math.sin(-Math.PI / 4) };
    const J = { x: 30 + 10 * u.x, y: 10 + 10 * u.y };
    const cB = { x: J.x - 4 * u.x, y: J.y - 4 * u.y };
    const ex = cB.x + 4;
    const f = contourFactors([
      line(0, 0, 30, 0),
      arc(30, 10, 10, -90, -45),
      arc(cB.x, cB.y, 4, -45, 0),
      line(ex, cB.y, ex, 40),
      line(ex, 40, 0, 40),
      line(0, 40, 0, 0),
    ]);
    expect(f.arcClusters.length).toBe(1);
    const c = f.arcClusters[0]!;
    expect(c.arcs).toEqual([
      [Math.PI / 4, 10],
      [Math.PI / 4, 4],
    ]);
    expect(c.arc_indices).toEqual([0, 1]);
    expect(c.deltas.length).toBe(3);
    for (const d of c.deltas) expect(d).toBeCloseTo(0, 9);
  });

  test("concave fillet + convex arc: signed thetas, deltas 0", () => {
    const f = contourFactors([
      line(10, 0, 40, 0),
      line(40, 0, 40, 40),
      line(40, 40, 20, 40),
      line(20, 40, 20, 26),
      arc(14, 26, 6, -90, 0),
      arc(14, 16, 4, 90, 180),
      line(10, 16, 10, 0),
    ]);
    expect(f.arcClusters.length).toBe(1);
    const c = f.arcClusters[0]!;
    expect(c.arcs).toEqual([
      [-Math.PI / 2, 6],
      [Math.PI / 2, 4],
    ]);
    for (const d of c.deltas) expect(d).toBeCloseTo(0, 9);
  });

  test("concave bite: kink deltas 90deg both sides", () => {
    const f = contourFactors([
      line(0, 0, 40, 0),
      line(40, 0, 40, 30),
      line(40, 30, 25, 30),
      arc(20, 30, 5, 180, 0),
      line(15, 30, 0, 30),
      line(0, 30, 0, 0),
    ]);
    expect(f.arcClusters.length).toBe(1);
    const c = f.arcClusters[0]!;
    expect(c.arcs).toEqual([[-Math.PI, 5]]);
    expect(c.deltas[0]).toBeCloseTo(Math.PI / 2, 9);
    expect(c.deltas[1]).toBeCloseTo(Math.PI / 2, 9);
  });
});
