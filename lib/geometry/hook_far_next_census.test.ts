// v426hookfarnext — census / decision pins (hookneighbourwall
// §4.4 + §6 sweep residual: walls10L10 at d = 6.35 prices
// +1.129 mm over flown, the only production-path sweep case
// > 0.05; local loop takes the split path at d ~6.3, corr
// 32.154 flat, while the flown diagonal lands on the
// far-corner arc, implied corr 33.283; single-form
// extrapolation 34.585 overshoots and is the anti-pattern).
//
// Decision record (measured Dec 10, 2026 on base 22204d8):
// the contour_arc_hooks record this residual lives on is
// NOT in this tree — v426hookneighbourwall (tip 3989351,
// READY conditional) is DONE awaiting cohort merge, as are
// hookarcbite/mouthclosedbite. Extending the record here
// would duplicate that mechanism, so this slice pins the
// flown geometry any stacked fix must hit, and records
// that the brief's mechanism sketch is refuted for the
// headline case: reconstructing the local loop with the
// TRUE far lengths + next turns gives corr 32.154 at
// d = 6.35, identical to the long-ray form (split lobe,
// 247 segs vs 243) — far-next geometry does not move the
// local correction. Census below: flown-perim is invariant
// to far length 1..44.7 and next turn 45/90 deg at
// d = 6.35; far-next only bites when the next segment
// intrudes into bridge reach (next 120 deg, long far:
// flown-perim 7.485 vs 7.641), and short-far + intruding
// next self-intersects (generator []). The residual is
// the local loop's split-path form vs the flown
// diagonal-to-far-corner-arc form at d >~ 6.28, intrinsic
// to the reconstructed closure (far-ray length F 30..150
// also invariant). Fix home: stacked on hookneighbourwall
// after cohort merge — a bounded split-regime correction
// (local lobe in split-polyline form, segs > 40) that
// never overshoots flown; record extension with far
// length/next turn only for the intrusion regime, gated,
// hostile far-next values pricing nothing. Bench census:
// docs-v4 JSON carries 10 contour_arcs entries, 0 negative
// — zero production exposure today; stored/hand layers
// without the record keep the factor/bound byte-identical.
// Pins here are generator truths (offsetLoopAll flown),
// stack-safe across the sibling merge.
import { describe, expect, test } from "bun:test";
import { offsetLoopAll } from "./offset.ts";
import { contourFactors, type ClassSeg } from "./segments.ts";
import type { Seg } from "./loops.ts";

type V = { x: number; y: number };
const ln = (p1: V, p2: V): Seg => ({ kind: "line", p1, p2 });
const segStart = (s: Seg): V =>
  s.kind === "line" ? s.p1 : { x: s.c.x + s.r * Math.cos(s.a0), y: s.c.y + s.r * Math.sin(s.a0) };
const segEnd = (s: Seg): V =>
  s.kind === "line" ? s.p2 : { x: s.c.x + s.r * Math.cos(s.a1), y: s.c.y + s.r * Math.sin(s.a1) };
function movesLen(lobes: Seg[][]): number {
  let tot = 0;
  for (const l of lobes) {
    let cur = segStart(l[0]!);
    for (const s of l) {
      if (s.kind === "line") {
        tot += Math.hypot(s.p2.x - cur.x, s.p2.y - cur.y);
        cur = s.p2;
      } else {
        let sw = s.ccw ? (s.a1 - s.a0) % (2 * Math.PI) : (s.a0 - s.a1) % (2 * Math.PI);
        if (sw < 0) sw += 2 * Math.PI;
        if (sw === 0) sw = 2 * Math.PI;
        tot += s.r * sw;
        cur = segEnd(s);
      }
    }
  }
  return tot;
}
function perimOf(segs: Seg[]): number {
  return segs.reduce((a, s) => {
    if (s.kind === "line") return a + Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y);
    let sw = s.ccw ? (s.a1 - s.a0) % (2 * Math.PI) : (s.a0 - s.a1) % (2 * Math.PI);
    if (sw < 0) sw += 2 * Math.PI;
    if (sw === 0) sw = 2 * Math.PI;
    return a + s.r * sw;
  }, 0);
}

// walls10L10 (hookneighbourwall sweep shape): 270 deg hook arc
// r = 5, neighbours L = 10 angled 10 deg, far neighbours
// horizontal to the side walls, rectangular closure.
function walls10Class(): ClassSeg[] {
  const cx = 50, H = 45, r = 5, a = r * Math.SQRT1_2, cy = H - a;
  const E = { x: cx + a, y: H }, X = { x: cx - a, y: H };
  const s = Math.sin((10 * Math.PI) / 180), c = Math.cos((10 * Math.PI) / 180);
  const Ep = { x: E.x + 10 * s, y: E.y + 10 * c };
  const Xp = { x: X.x - 10 * s, y: X.y + 10 * c };
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 },
  });
  return [
    line(0, 0, 100, 0), line(100, 0, 100, Ep.y), line(100, Ep.y, Ep.x, Ep.y),
    line(Ep.x, Ep.y, E.x, E.y),
    { kind: "arc", c: { x: cx, y: cy }, r, a0: 135, a1: 45 },
    line(X.x, X.y, Xp.x, Xp.y), line(Xp.x, Xp.y, 0, Xp.y), line(0, Xp.y, 0, 0),
  ];
}
function walls10Segs(): Seg[] {
  const cx = 50, H = 45, r = 5, a = r * Math.SQRT1_2, cy = H - a;
  const E = { x: cx + a, y: H }, X = { x: cx - a, y: H };
  const s = Math.sin((10 * Math.PI) / 180), c = Math.cos((10 * Math.PI) / 180);
  const Ep = { x: E.x + 10 * s, y: E.y + 10 * c };
  const Xp = { x: X.x - 10 * s, y: X.y + 10 * c };
  return [
    ln({ x: 0, y: 0 }, { x: 100, y: 0 }), ln({ x: 100, y: 0 }, { x: 100, y: Ep.y }),
    ln({ x: 100, y: Ep.y }, Ep), ln(Ep, E),
    { kind: "arc", c: { x: cx, y: cy }, r, a0: (45 * Math.PI) / 180, a1: (135 * Math.PI) / 180, ccw: false },
    ln(X, Xp), ln(Xp, { x: 0, y: Xp.y }), ln({ x: 0, y: Xp.y }, { x: 0, y: 0 }),
  ];
}
// Same hook, far length Lf and next-turn nextDeg (90 = vertical
// down, >90 intrudes back toward the mouth), symmetric.
function walls10FarNext(Lf: number, nextDeg: number): Seg[] {
  const cx = 50, H = 45, r = 5, a = r * Math.SQRT1_2, cy = H - a;
  const E = { x: cx + a, y: H }, X = { x: cx - a, y: H };
  const s = Math.sin((10 * Math.PI) / 180), c = Math.cos((10 * Math.PI) / 180);
  const Ep = { x: E.x + 10 * s, y: E.y + 10 * c };
  const Xp = { x: X.x - 10 * s, y: X.y + 10 * c };
  const Pr = { x: Ep.x + Lf, y: Ep.y }, Pl = { x: Xp.x - Lf, y: Xp.y };
  const th = (nextDeg * Math.PI) / 180, Lnext = 60;
  const Qr = { x: Pr.x + Lnext * Math.cos(th), y: Pr.y - Lnext * Math.sin(th) };
  const Ql = { x: Pl.x - Lnext * Math.cos(th), y: Pl.y - Lnext * Math.sin(th) };
  const botY = Math.min(Qr.y, Ql.y) - 5;
  return [
    ln({ x: Ql.x, y: botY }, { x: Qr.x, y: botY }), ln({ x: Qr.x, y: botY }, Qr),
    ln(Qr, Pr), ln(Pr, Ep), ln(Ep, E),
    { kind: "arc", c: { x: cx, y: cy }, r, a0: (45 * Math.PI) / 180, a1: (135 * Math.PI) / 180, ccw: false },
    ln(X, Xp), ln(Xp, Pl), ln(Pl, Ql), ln(Ql, { x: Ql.x, y: botY }),
  ];
}

describe("hook far-next census (v426hookfarnext decision pins)", () => {
  test("walls10L10 contour_arcs hook entry and flown pins d6.25/6.35", () => {
    const cf = contourFactors(walls10Class());
    expect(cf.arcs.length).toBe(1);
    expect(cf.arcs[0]![0]).toBeCloseTo(-4.712, 3);
    expect(cf.arcs[0]![1]).toBeCloseTo(5, 6);
    const segs = walls10Segs();
    expect(perimOf(segs)).toBeCloseTo(342.714, 3);
    for (const [d, flown] of [[5, 348.539], [6.25, 349.229], [6.35, 350.355]] as const) {
      const lobes = offsetLoopAll({ layer: "", segs, closed: true }, d);
      expect(lobes.length).toBe(1);
      expect(movesLen(lobes)).toBeCloseTo(flown, 3);
    }
  });

  test("far length / next turn do not move flown at d6.35 (non-intruding)", () => {
    for (const [Lf, nd] of [[44.7, 90], [20, 90], [5, 90], [1, 90], [5, 45], [44.7, 45]] as const) {
      const segs = walls10FarNext(Lf, nd);
      const lobes = offsetLoopAll({ layer: "", segs, closed: true }, 6.35);
      expect(lobes.length).toBe(1);
      expect(movesLen(lobes) - perimOf(segs)).toBeCloseTo(7.641, 3);
    }
  });

  test("hostile: intruding next turn trims flown; short-far intrusion flies []", () => {
    const segs = walls10FarNext(44.7, 120);
    const lobes = offsetLoopAll({ layer: "", segs, closed: true }, 6.35);
    expect(lobes.length).toBe(1);
    expect(movesLen(lobes) - perimOf(segs)).toBeCloseTo(7.485, 3);
    // Self-intersecting outline: generator returns no lobe —
    // a far-next record must never invent geometry here.
    expect(offsetLoopAll({ layer: "", segs: walls10FarNext(5, 120), closed: true }, 6.35).length).toBe(0);
  });

  test("cross-shift: repeated / interleaved d calls are stateless-identical", () => {
    const segs = walls10Segs();
    const first = movesLen(offsetLoopAll({ layer: "", segs, closed: true }, 6.35));
    movesLen(offsetLoopAll({ layer: "", segs, closed: true }, 5));
    const again = movesLen(offsetLoopAll({ layer: "", segs, closed: true }, 6.35));
    expect(again).toBe(first);
    expect(first).toBeCloseTo(350.355, 3);
  });

  test("d>6.35 bound regime: flown keeps rising past the record window", () => {
    const segs = walls10Segs();
    for (const [d, flown] of [[6.5, 352.999], [8, 379.437]] as const) {
      const lobes = offsetLoopAll({ layer: "", segs, closed: true }, d);
      expect(lobes.length).toBe(1);
      expect(movesLen(lobes)).toBeCloseTo(flown, 3);
    }
  });
});

// M2 decision record: no production change on this branch.
// The fix home is stacked on v426hookneighbourwall after
// cohort merge (bounded split-regime correction, never
// overshooting flown; far-next record fields only for the
// intrusion regime above). Socket/keyhole named forms are
// pinned flown here as controls — a stacked far-next /
// split-regime term must leave these unmoved (their
// record prices are already exact to <=0.034 in the
// sibling sweep; only walls10L10 d6.35 stood out).
function classToSegs(cs: ClassSeg[]): Seg[] {
  const out: Seg[] = [];
  let cur: V = { x: 0, y: 0 };
  cs.forEach((sg, i) => {
    if (sg.kind === "line") {
      out.push({ kind: "line", p1: sg.p1, p2: sg.p2 });
      cur = sg.p2;
    } else if (sg.kind === "arc") {
      const e0 = { x: sg.c.x + sg.r * Math.cos((sg.a0 * Math.PI) / 180), y: sg.c.y + sg.r * Math.sin((sg.a0 * Math.PI) / 180) };
      const e1 = { x: sg.c.x + sg.r * Math.cos((sg.a1 * Math.PI) / 180), y: sg.c.y + sg.r * Math.sin((sg.a1 * Math.PI) / 180) };
      const entryE0 = i === 0 || Math.hypot(e0.x - cur.x, e0.y - cur.y) <= Math.hypot(e1.x - cur.x, e1.y - cur.y);
      out.push({
        kind: "arc", c: sg.c, r: sg.r,
        a0: ((entryE0 ? sg.a0 : sg.a1) * Math.PI) / 180,
        a1: ((entryE0 ? sg.a1 : sg.a0) * Math.PI) / 180,
        ccw: entryE0,
      });
      cur = entryE0 ? e1 : e0;
    }
  });
  return out;
}
function socket270(): ClassSeg[] {
  const r = 5, a = r * Math.SQRT1_2, H = 60, cx = 50, cy = H - a;
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 },
  });
  return [
    line(0, 0, 100, 0), line(100, 0, 100, H), line(100, H, cx + a, H),
    { kind: "arc", c: { x: cx, y: cy }, r, a0: 135, a1: 45 },
    line(cx - a, H, 0, H), line(0, H, 0, 0),
  ];
}
function keyhole270(wall: number): ClassSeg[] {
  const r = 5, a = r * Math.SQRT1_2, H = 60, cx = 50, y = H - wall, cy = y - a;
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 },
  });
  return [
    line(0, 0, 100, 0), line(100, 0, 100, H), line(100, H, cx + a, H),
    line(cx + a, H, cx + a, y),
    { kind: "arc", c: { x: cx, y: cy }, r, a0: 135, a1: 45 },
    line(cx - a, y, cx - a, H), line(cx - a, H, 0, H), line(0, H, 0, 0),
  ];
}

describe("hook far-next controls (socket/keyhole named pins unmoved)", () => {
  test("socket270 / keyhole270 flown pins", () => {
    const cases: [ClassSeg[], number, number][] = [
      [socket270(), 5, 352.155], [socket270(), 6.35, 360.547],
      [keyhole270(15), 5, 352.198], [keyhole270(15), 6.35, 360.324],
      [keyhole270(25), 6.25, 359.713],
    ];
    for (const [cs, d, flown] of cases) {
      const lobes = offsetLoopAll({ layer: "", segs: classToSegs(cs), closed: true }, d);
      expect(lobes.length).toBe(1);
      expect(movesLen(lobes)).toBeCloseTo(flown, 3);
    }
  });
});
