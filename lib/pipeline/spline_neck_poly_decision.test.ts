// Spline/ellipse neck poly chords (arcneckpinch §4.2,
// v426splineneckpoly) — DECISION PIN, no duplicate mechanism.
//
// Census on base ce75833 (battery log §0): spline hourglass
// neck 8 / 2 and ellipse hourglass neck 8 record gap 20 (the
// bbox width), never the neck — densified poly chords (24 per
// edge, max chord turn 7.5-9.6 deg) have no arc candidate and
// miss the 1 deg parallel-line test; flown lobes split at
// wallOff > neck/2, so the even-split tab price is wrong.
// That premise is REAL on this base but already closed by
// v426splineneckpinch (tip 83165fe, verifier READY, awaiting
// stacked merge; not an ancestor of ce75833): its
// pocketNarrowestGap poly boundary-separation path records
// exactly these necks (spline_neck_gap.test.ts, 13/0 there).
// Re-implementing it here would duplicate a READY slice.
//
// These pins therefore cover only the seam invariants that
// must hold BOTH on this base and after that merge lands:
// pure-line neck records unmoved, plain closed spline invents
// no neck, uncuttable spline neck stays body width, hostile
// poly values invent nothing, and the flown split truth the
// record exists to price. The neck-recording pins themselves
// live in the sibling's spline_neck_gap.test.ts.
import { describe, expect, test } from "bun:test";
import { pocketNarrowestGap } from "./classify.ts";
import { offsetLoopAll } from "../geometry/offset.ts";
import type { ClassSeg } from "../geometry/segments.ts";
import type { Pt, Seg } from "../geometry/loops.ts";

const P = (x: number, y: number): Pt => ({ x, y });
const densify = (f: (t: number) => Pt, n = 24): Pt[] =>
  Array.from({ length: n + 1 }, (_, i) => f(i / n));
const bez = (p0: Pt, p1: Pt, p2: Pt, p3: Pt) => (t: number): Pt => {
  const u = 1 - t;
  return P(
    u ** 3 * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t ** 3 * p3.x,
    u ** 3 * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t ** 3 * p3.y,
  );
};

class Builder {
  cls: ClassSeg[] = [];
  geom: Seg[] = [];
  poly: Pt[] = [];
  line(a: Pt, b: Pt) {
    this.cls.push({ kind: "line", p1: a, p2: b });
    this.geom.push({ kind: "line", p1: a, p2: b });
    this.poly.push(a);
    return this;
  }
  polySeg(pts: Pt[]) {
    this.cls.push({ kind: "poly", pts });
    for (let i = 0; i + 1 < pts.length; i++) {
      this.geom.push({ kind: "line", p1: pts[i]!, p2: pts[i + 1]! });
      this.poly.push(pts[i]!);
    }
    return this;
  }
  gap(): number | null {
    return pocketNarrowestGap(this.cls, this.poly);
  }
  lobes(d: number): number {
    return offsetLoopAll({ layer: "", segs: this.geom, closed: true }, -d).length;
  }
}

// 40x20 spline hourglass, notch depth d both sides: neck 20-2d.
function splineHourglass(depth: number): Builder {
  const b = new Builder();
  const c = (4 / 3) * depth;
  b.line(P(0, 0), P(14, 0));
  b.polySeg(densify(bez(P(14, 0), P(14, c), P(26, c), P(26, 0))));
  b.line(P(26, 0), P(40, 0)).line(P(40, 0), P(40, 20)).line(P(40, 20), P(26, 20));
  b.polySeg(densify(bez(P(26, 20), P(26, 20 - c), P(14, 20 - c), P(14, 20))));
  b.line(P(14, 20), P(0, 20)).line(P(0, 20), P(0, 0));
  return b;
}

describe("spline neck poly decision pin (v426splineneckpoly)", () => {
  test("flown truth: spline hourglass neck 8 splits at wallOff > 4", () => {
    const b = splineHourglass(6);
    expect(b.lobes(3)).toBe(1);
    expect(b.lobes(5)).toBe(2);
  });

  test("pure-line neck record unmoved (straight-notch hourglass neck 8)", () => {
    const b = new Builder();
    const pts = [
      P(0, 0), P(14, 0), P(14, 6), P(26, 6), P(26, 0), P(40, 0),
      P(40, 20), P(26, 20), P(26, 14), P(14, 14), P(14, 20), P(0, 20),
    ];
    for (let i = 0; i < pts.length; i++) b.line(pts[i]!, pts[(i + 1) % pts.length]!);
    expect(b.gap()).toBeCloseTo(8, 9);
  });

  test("near-parallel (0.5 deg) line neck still records ~8", () => {
    const b = new Builder();
    const dy = Math.tan((0.5 * Math.PI) / 180) * 12;
    const pts = [
      P(0, 0), P(14, 0), P(14, 6), P(26, 6 + dy), P(26, 0), P(40, 0),
      P(40, 20), P(26, 20), P(26, 14), P(14, 14), P(14, 20), P(0, 20),
    ];
    for (let i = 0; i < pts.length; i++) b.line(pts[i]!, pts[(i + 1) % pts.length]!);
    const g = b.gap();
    expect(g).not.toBeNull();
    expect(Math.abs(g! - 8)).toBeLessThan(0.2);
  });

  test("plain closed ellipse (poly) invents no neck", () => {
    const b = new Builder();
    b.polySeg(densify((t) => P(20 + 20 * Math.cos(2 * Math.PI * t), 10 + 10 * Math.sin(2 * Math.PI * t)), 48));
    expect(b.gap()).toBeNull();
  });

  test("uncuttable spline neck 0.2 stays body width 20", () => {
    expect(splineHourglass(9.9).gap()).toBeCloseTo(20, 9);
  });

  test("hostile poly values (NaN / huge / duplicate) invent no gap", () => {
    const b = splineHourglass(9.9);
    const cls = JSON.parse(JSON.stringify(b.cls)) as ClassSeg[];
    const polySeg = cls.find((s) => s.kind === "poly") as { kind: "poly"; pts: Pt[] };
    polySeg.pts[3] = { x: NaN, y: 1e308 };
    polySeg.pts[4] = polySeg.pts[5]!;
    const g = pocketNarrowestGap(cls, b.poly);
    // Never a fabricated narrow neck: body width or null only.
    expect(g === null || g >= 20 - 1e-9).toBe(true);
  });
});
