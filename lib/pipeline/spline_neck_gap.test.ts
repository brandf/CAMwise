// Spline/ellipse neck gap (arcneckpinch §4.2, v426splineneckpinch).
//
// Spline/ellipse edges arrive as "poly" segs (edgeSegments:
// 25-point densified chords). pocketNarrowestGap read parallel
// LINE pairs only, so a spline-necked wire recorded the bbox
// width (or null) instead of its neck: min_width overstated
// (planner admits a tool the neck pinches off) and, after the
// tabbedlobesplit stack, no loop_outlines record (tabs priced
// even-split, not lobe-exact). Census §0
// (battery_v426splineneckpinch_2026-12-10.log): spline
// hourglass neck 8/2/16, one-notch 11, ellipse hourglass 8,
// spline slot 5 (bboxMin 8), peanut single-spline 8, ellipse
// lobes 16.413, spline tab 0.525 — base gap 20/40/null on
// every one, flown lobes splitting at wallOff > neck/2.
//
// The neck is a LOCAL MINIMUM of boundary separation: plain
// ellipse / teardrop / crescent local widths (separation
// monotone toward a tip/junction) are not necks and must stay
// null; an uncuttable spline neck (< 1/3 mm) is skipped like
// the line/arc forms, not recorded at the 0.336 mm widening
// just past the threshold.
import { describe, expect, test } from "bun:test";
import { pocketNarrowestGap } from "./classify.ts";
import { offsetLoopAll } from "../geometry/offset.ts";
import type { ClassSeg } from "../geometry/segments.ts";
import type { Pt, Seg } from "../geometry/loops.ts";

const P = (x: number, y: number): Pt => ({ x, y });

// Densify like edgeSegments: 25 points, uniform in parameter.
function densify(f: (t: number) => Pt): Pt[] {
  const pts: Pt[] = [];
  for (let i = 0; i <= 24; i++) pts.push(f(i / 24));
  return pts;
}
function bez(p0: Pt, p1: Pt, p2: Pt, p3: Pt) {
  return (t: number): Pt => {
    const u = 1 - t;
    return P(
      u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
      u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
    );
  };
}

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
  arc(cx: number, cy: number, r: number, aIn: number, aOut: number, ccw: boolean) {
    const D = Math.PI / 180;
    this.cls.push(
      ccw
        ? { kind: "arc", c: P(cx, cy), r, a0: aIn, a1: aOut }
        : { kind: "arc", c: P(cx, cy), r, a0: aOut, a1: aIn },
    );
    const sweep = ccw ? (((aOut - aIn) % 360) + 360) % 360 : -(((aIn - aOut) % 360) + 360) % 360;
    this.geom.push({ kind: "arc", c: P(cx, cy), r, a0: aIn * D, a1: (aIn + sweep) * D, ccw });
    const steps = Math.max(4, Math.ceil(Math.abs(sweep) / 2));
    for (let i = 0; i < steps; i++) {
      const a = ((aIn + (sweep * i) / steps) * D);
      this.poly.push(P(cx + r * Math.cos(a), cy + r * Math.sin(a)));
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

// 40x20, spline notches mouth x14..26 dipping `depth` from
// top (and bottom): neck 20-2*depth (both) / 20-depth (one).
function splineHourglass(depth: number, both = true, asym = 0): Builder {
  const b = new Builder();
  const c = (4 / 3) * depth;
  if (both) {
    b.line(P(0, 0), P(14, 0));
    b.polySeg(densify(bez(P(14, 0), P(14 + asym, c), P(26 - asym, c), P(26, 0))));
    b.line(P(26, 0), P(40, 0));
  } else {
    b.line(P(0, 0), P(40, 0));
  }
  b.line(P(40, 0), P(40, 20));
  b.line(P(40, 20), P(26, 20));
  b.polySeg(densify(bez(P(26, 20), P(26 - asym, 20 - c), P(14 + asym, 20 - c), P(14, 20))));
  b.line(P(14, 20), P(0, 20));
  b.line(P(0, 20), P(0, 0));
  return b;
}
function ellipseHourglass(depth: number): Builder {
  const b = new Builder();
  b.line(P(0, 0), P(14, 0));
  b.polySeg(densify((t) => {
    const a = Math.PI * (1 - t);
    return P(20 + 6 * Math.cos(a), depth * Math.sin(a));
  }));
  b.line(P(26, 0), P(40, 0));
  b.line(P(40, 0), P(40, 20));
  b.line(P(40, 20), P(26, 20));
  b.polySeg(densify((t) => {
    const a = Math.PI * t;
    return P(20 + 6 * Math.cos(a), 20 - depth * Math.sin(a));
  }));
  b.line(P(14, 20), P(0, 20));
  b.line(P(0, 20), P(0, 0));
  return b;
}
// 40 wide, spline walls bowed inward: neck at centre, bbox 40x8.
function splineSlot(neck: number): Builder {
  const b = new Builder();
  const h = (x: number) => neck / 2 + (4 - neck / 2) * (x / 20) ** 2;
  b.polySeg(densify((t) => {
    const x = -20 + 40 * t;
    return P(x, -h(x));
  }));
  b.line(P(20, -4), P(20, 4));
  b.polySeg(densify((t) => {
    const x = 20 - 40 * t;
    return P(x, h(x));
  }));
  b.line(P(-20, 4), P(-20, -4));
  return b;
}
// Single closed spline edge (25 pts total), neck 8 at centre.
function peanut(): Builder {
  const b = new Builder();
  const pts = densify((t) => {
    const a = 2 * Math.PI * t;
    return P(18 * Math.cos(a), (4 + 6 * Math.cos(a) ** 2) * Math.sin(a));
  });
  b.polySeg(pts);
  b.geom.push({ kind: "line", p1: pts[pts.length - 1]!, p2: pts[0]! });
  return b;
}
// Two overlapping ellipse lobes (centres +-8, a14 b10) as poly
// chains meeting at reflex junctions (0, +-8.207): neck 16.413.
function ellipseLobes(): Builder {
  const b = new Builder();
  const aTop = Math.acos(-8 / 14);
  b.polySeg(densify((t) => {
    const a = aTop - 2 * aTop * t;
    return P(8 + 14 * Math.cos(a), 10 * Math.sin(a));
  }));
  const aL = Math.PI - aTop;
  b.polySeg(densify((t) => {
    const a = -aL - 2 * (Math.PI - aL) * t;
    return P(-8 + 14 * Math.cos(a), 10 * Math.sin(a));
  }));
  return b;
}
function plainEllipse(a: number, bb: number): Builder {
  const b = new Builder();
  const pts = densify((t) => {
    const th = 2 * Math.PI * t;
    return P(a * Math.cos(th), bb * Math.sin(th));
  });
  b.polySeg(pts);
  b.geom.push({ kind: "line", p1: pts[pts.length - 1]!, p2: pts[0]! });
  return b;
}

describe("spline/ellipse neck gap (v426splineneckpinch)", () => {
  test("spline hourglass records the neck, not the bbox width", () => {
    expect(splineHourglass(6).gap()).toBeCloseTo(8, 3);
    expect(splineHourglass(9).gap()).toBeCloseTo(2, 3);
    expect(splineHourglass(2).gap()).toBeCloseTo(16, 3);
    expect(splineHourglass(6, true, 4).gap()).toBeCloseTo(8, 3);
  });

  test("flown lobes split at wallOff > neck/2 (hourglass neck 8)", () => {
    const s = splineHourglass(6);
    expect(s.lobes(3)).toBe(1);
    expect(s.lobes(5)).toBe(2);
  });

  test("one spline notch vs line wall records the passage", () => {
    expect(splineHourglass(9, false).gap()).toBeCloseTo(11, 3);
  });

  test("ellipse-arc notches record the neck", () => {
    expect(ellipseHourglass(6).gap()).toBeCloseTo(8, 3);
    expect(ellipseHourglass(9).gap()).toBeCloseTo(2, 3);
  });

  test("spline slot walls record the centre neck below bboxMin", () => {
    expect(splineSlot(5).gap()).toBeCloseTo(5, 3);
    expect(splineSlot(7.9).gap()).toBeCloseTo(7.9, 3);
  });

  test("single closed spline (peanut) records its neck", () => {
    expect(peanut().gap()).toBeCloseTo(8, 3);
  });

  test("ellipse lobes record the junction neck", () => {
    const s = ellipseLobes();
    expect(s.gap()).toBeCloseTo(16.413, 3);
    expect(s.lobes(7)).toBe(1);
    expect(s.lobes(9)).toBe(2);
  });

  test("spline-walled tab records its narrowest width", () => {
    const b = new Builder();
    b.line(P(0, 2), P(9.25, 2));
    b.polySeg(densify(bez(P(9.25, 2), P(9.9, 1.4), P(9.9, 0.6), P(9.25, 0))));
    b.line(P(9.25, 0), P(10.75, 0));
    b.polySeg(densify(bez(P(10.75, 0), P(10.1, 0.6), P(10.1, 1.4), P(10.75, 2))));
    b.line(P(10.75, 2), P(20, 2));
    b.line(P(20, 2), P(20, 12));
    b.line(P(20, 12), P(0, 12));
    b.line(P(0, 12), P(0, 2));
    expect(b.gap()).toBeCloseTo(0.525, 3);
  });

  test("spline notch vs arc notch records the neck", () => {
    const b = new Builder();
    b.line(P(0, 0), P(14, 0));
    b.arc(20, 0, 6, 180, 0, false);
    b.line(P(26, 0), P(40, 0));
    b.line(P(40, 0), P(40, 20));
    b.line(P(40, 20), P(26, 20));
    const c = (4 / 3) * 6;
    b.polySeg(densify(bez(P(26, 20), P(26, 20 - c), P(14, 20 - c), P(14, 20))));
    b.line(P(14, 20), P(0, 20));
    b.line(P(0, 20), P(0, 0));
    expect(b.gap()).toBeCloseTo(8, 3);
  });

  test("rotated and CW spline hourglass record the same neck", () => {
    const s = splineHourglass(6);
    const a = (30 * Math.PI) / 180;
    const rot = (p: Pt) => P(p.x * Math.cos(a) - p.y * Math.sin(a), p.x * Math.sin(a) + p.y * Math.cos(a));
    const cls: ClassSeg[] = s.cls.map((sg) =>
      sg.kind === "line"
        ? { kind: "line", p1: rot(sg.p1), p2: rot(sg.p2) }
        : sg.kind === "poly"
          ? { kind: "poly", pts: sg.pts.map(rot) }
          : sg,
    );
    expect(pocketNarrowestGap(cls, s.poly.map(rot))).toBeCloseTo(8, 3);
    const cw: ClassSeg[] = [...s.cls].reverse().map((sg) =>
      sg.kind === "line"
        ? { kind: "line", p1: sg.p2, p2: sg.p1 }
        : sg.kind === "poly"
          ? { kind: "poly", pts: [...sg.pts].reverse() }
          : sg,
    );
    expect(pocketNarrowestGap(cw, [...s.poly].reverse())).toBeCloseTo(8, 3);
  });

  test("controls: plain ellipse / teardrop / crescent invent no neck", () => {
    expect(plainEllipse(20, 10).gap()).toBeNull();
    expect(plainEllipse(20, 4).gap()).toBeNull();
    const tear = new Builder();
    const pts = densify((t) => {
      const a = 2 * Math.PI * t;
      const r = 10 * (1 - 0.45 * Math.cos(a));
      return P(r * Math.cos(a) * 1.6, r * Math.sin(a));
    });
    tear.polySeg(pts);
    expect(tear.gap()).toBeNull();
    const cres = new Builder();
    cres.polySeg(densify(bez(P(10, 8), P(-28, 10), P(-28, -10), P(10, -8))));
    cres.polySeg(densify(bez(P(10, -8), P(-20, -6), P(-20, 6), P(10, 8))));
    expect(cres.gap()).toBeNull();
  });

  test("uncuttable spline neck (<1/3) skipped like the line form", () => {
    // Neck 0.2: the widening past 1/3 (0.336) is the same
    // pinch, not a passage — record stays the body width 20.
    expect(splineHourglass(9.9).gap()).toBeCloseTo(20, 9);
    // Shallow pinch (kookabus comb form): neck 0.329, walls
    // separating so slowly the widening candidate at 0.334
    // sits within 0.01 of its closer neighbour — still the
    // same pinch, record stays the line-form 40.
    const h = (x: number) => 0.1645 + 0.0005 * x * x;
    const bot: Pt[] = [];
    const top: Pt[] = [];
    const poly: Pt[] = [];
    for (let i = 0; i <= 240; i++) {
      const x = -20 + (40 * i) / 240;
      bot.push(P(x, -h(x)));
      poly.push(P(x, -h(x)));
    }
    for (let i = 0; i <= 240; i++) {
      const x = 20 - (40 * i) / 240;
      top.push(P(x, h(x)));
    }
    poly.push(P(20, -h(20)), ...top.slice(0, -1));
    const cls: ClassSeg[] = [
      { kind: "poly", pts: bot },
      { kind: "line", p1: P(20, -h(20)), p2: P(20, h(20)) },
      { kind: "poly", pts: top },
      { kind: "line", p1: P(-20, h(20)), p2: P(-20, -h(20)) },
    ];
    expect(pocketNarrowestGap(cls, poly)).toBeCloseTo(40, 9);
  });

  test("line forms unmoved; hostile poly values invent nothing", () => {
    const rect: ClassSeg[] = [
      { kind: "line", p1: P(0, 0), p2: P(40, 0) },
      { kind: "line", p1: P(40, 0), p2: P(40, 20) },
      { kind: "line", p1: P(40, 20), p2: P(0, 20) },
      { kind: "line", p1: P(0, 20), p2: P(0, 0) },
    ];
    const poly = [P(0, 0), P(40, 0), P(40, 20), P(0, 20)];
    expect(pocketNarrowestGap(rect, poly)).toBeCloseTo(20, 9);
    for (const bad of [
      [P(NaN, 0), P(1, 1), P(2, NaN)],
      [P(1e9, 1e9), P(-1e9, 1e9), P(0, -1e9)],
      [P(5, 5), P(5, 5), P(5, 5)],
      [P(Infinity, 0), P(0, Infinity), P(-Infinity, -Infinity)],
    ]) {
      expect(pocketNarrowestGap([...rect, { kind: "poly", pts: bad }], poly)).toBeCloseTo(20, 9);
    }
  });
});
