// filledTipArcs emission (v426filledtipaddback): tangent arcs
// of the spliced filled outline, signed, only when the filled
// miter sum is the record's shrink baseline. Shapes are the
// §0 probe forms (battery_v426filledtipaddback_2026-12-10.log):
// RR notch, mixed-L signed, mouth-adjacent kink exclusion,
// sharp control, no-notch control, CW winding.
//
// Run: bun test lib/geometry/filled_tip_arcs.test.ts
import { describe, expect, test } from "bun:test";
import { filledTipArcs, type ClassSeg } from "./segments.ts";
import type { Pt } from "./loops.ts";

const L = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
  kind: "line",
  p1: { x: x1, y: y1 },
  p2: { x: x2, y: y2 },
});
const A = (cx: number, cy: number, r: number, a0: number, a1: number): ClassSeg => ({
  kind: "arc",
  c: { x: cx, y: cy },
  r,
  a0,
  a1,
});

// Faithful 12-sample/edge densified poly in traversal order
// (chaining decides a reversed arc's direction, as the
// classifier's wire sampling does).
function poly(segs: ClassSeg[]): Pt[] {
  const ends = (s: ClassSeg): [Pt, Pt] => {
    if (s.kind === "line") return [s.p1, s.p2];
    if (s.kind !== "arc") return [{ x: 0, y: 0 }, { x: 0, y: 0 }];
    const p = (a: number) => ({
      x: s.c.x + s.r * Math.cos((a * Math.PI) / 180),
      y: s.c.y + s.r * Math.sin((a * Math.PI) / 180),
    });
    return [p(s.a0), p(s.a1)];
  };
  // First seg's direction is decided by closure (try as
  // listed, else flipped), like contourFactors' walk.
  const revs = (firstRev: boolean): boolean[] => {
    const out: boolean[] = [];
    let prev: Pt | null = null;
    segs.forEach((s, i) => {
      const [e0, e1] = ends(s);
      const rev =
        i === 0
          ? firstRev
          : Math.hypot(e1.x - prev!.x, e1.y - prev!.y) <
            Math.hypot(e0.x - prev!.x, e0.y - prev!.y);
      out.push(rev);
      prev = rev ? e0 : e1;
    });
    return out;
  };
  const closes = (rs: boolean[]): boolean => {
    const [f0, f1] = ends(segs[0]!);
    const [l0, l1] = ends(segs[segs.length - 1]!);
    const first = rs[0] ? f1 : f0;
    const last = rs[rs.length - 1] ? l0 : l1;
    return Math.hypot(last.x - first.x, last.y - first.y) <= 1e-6;
  };
  const rs = closes(revs(false)) ? revs(false) : revs(true);
  const pts: Pt[] = [];
  segs.forEach((s, i) => {
    const rev = rs[i]!;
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
  });
  return pts;
}

const RR_NOTCH: ClassSeg[] = [
  L(5, 0, 35, 0), A(35, 5, 5, -90, 0), L(40, 5, 40, 25), A(35, 25, 5, 0, 90),
  L(35, 30, 22, 30), L(22, 30, 22, 20), L(22, 20, 18, 20), L(18, 20, 18, 30),
  L(18, 30, 5, 30), A(5, 25, 5, 90, 180), L(0, 25, 0, 5), A(5, 5, 5, 180, 270),
];

const MIXED_L: ClassSeg[] = [
  L(2, 0, 10, 0), L(10, 0, 10, 10), L(10, 10, 14, 10), L(14, 10, 14, 0),
  L(14, 0, 38, 0), A(38, 2, 2, -90, 0), L(40, 2, 40, 18), A(38, 18, 2, 0, 90),
  L(38, 20, 23, 20), A(23, 23, 3, 180, 270), L(20, 23, 20, 38), A(18, 38, 2, 0, 90),
  L(18, 40, 2, 40), A(2, 38, 2, 90, 180), L(0, 38, 0, 2), A(2, 2, 2, 180, 270),
];

describe("filledTipArcs", () => {
  test("RR notch: four convex tangent arcs of the filled outline", () => {
    const tips = filledTipArcs(RR_NOTCH, poly(RR_NOTCH));
    expect(tips.length).toBe(4);
    for (const [theta, r] of tips) {
      expect(theta).toBeCloseTo(Math.PI / 2, 9);
      expect(r).toBe(5);
    }
  });

  test("mixed L: signed arcs, concave fillet negative", () => {
    const tips = filledTipArcs(MIXED_L, poly(MIXED_L));
    expect(tips.length).toBe(6);
    expect(tips.filter(([t]) => t > 0).length).toBe(5);
    const concave = tips.filter(([t]) => t < 0);
    expect(concave.length).toBe(1);
    expect(concave[0]![0]).toBeCloseTo(-Math.PI / 2, 9);
    expect(concave[0]![1]).toBe(3);
  });

  test("mouth-adjacent arc: kinked in the filled outline, no field", () => {
    // Arc tangent to the slot side raw, kinked against the
    // mouth segment filled — reusing the raw arc under-prices
    // the flown excursion (§0), so the set is void.
    const adj: ClassSeg[] = [
      L(0, 0, 40, 0), L(40, 0, 40, 35), L(40, 35, 27, 35), A(27, 30, 5, 90, 180),
      L(22, 30, 22, 20), L(22, 20, 18, 20), L(18, 20, 18, 30), L(18, 30, 0, 30),
      L(0, 30, 0, 0),
    ];
    expect(filledTipArcs(adj, poly(adj))).toEqual([]);
  });

  test("sharp filled outline: no arcs, no field", () => {
    const sharp: ClassSeg[] = [
      L(0, 0, 40, 0), L(40, 0, 40, 30), L(40, 30, 22, 30), L(22, 30, 22, 20),
      L(22, 20, 18, 20), L(18, 20, 18, 30), L(18, 30, 0, 30), L(0, 30, 0, 0),
    ];
    expect(filledTipArcs(sharp, poly(sharp))).toEqual([]);
  });

  test("no candidate notch: raw arcs are not this field", () => {
    const rr: ClassSeg[] = [
      L(5, 0, 35, 0), A(35, 5, 5, -90, 0), L(40, 5, 40, 25), A(35, 25, 5, 0, 90),
      L(35, 30, 5, 30), A(5, 25, 5, 90, 180), L(0, 25, 0, 5), A(5, 5, 5, 180, 270),
    ];
    expect(filledTipArcs(rr, poly(rr))).toEqual([]);
  });

  test("CW-wound outline: same signed set", () => {
    // Reverse the traversal: segs in reverse order, lines
    // flipped, arcs keep their CCW (a0, a1) span (the
    // classifier stream's convention).
    const cw = [...RR_NOTCH].reverse().map((s): ClassSeg =>
      s.kind === "line" ? L(s.p2.x, s.p2.y, s.p1.x, s.p1.y) : s,
    );
    const tips = filledTipArcs(cw, poly(cw));
    expect(tips.length).toBe(4);
    for (const [theta, r] of tips) {
      expect(theta).toBeCloseTo(Math.PI / 2, 9);
      expect(r).toBe(5);
    }
  });

  test("two notches: certified set is the all-spliced outline's", () => {
    const two: ClassSeg[] = [
      L(5, 0, 35, 0), A(35, 5, 5, -90, 0), L(40, 5, 40, 25), A(35, 25, 5, 0, 90),
      L(35, 30, 30, 30), L(30, 30, 30, 18), L(30, 18, 22, 18), L(22, 18, 22, 30),
      L(22, 30, 14, 30), L(14, 30, 14, 20), L(14, 20, 10, 20), L(10, 20, 10, 30),
      L(10, 30, 5, 30), A(5, 25, 5, 90, 180), L(0, 25, 0, 5), A(5, 5, 5, 180, 270),
    ];
    const tips = filledTipArcs(two, poly(two));
    expect(tips.length).toBe(4);
    for (const [theta, r] of tips) {
      expect(theta).toBeCloseTo(Math.PI / 2, 9);
      expect(r).toBe(5);
    }
  });
});
