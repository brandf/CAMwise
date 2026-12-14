// v426genringstopspike: pocketRings stopped at the first
// offsetLoop-null ring on spike/tab filled shapes while the
// estimator prices the offsetLoopAll true-contour (lobe) form
// (battery_v426filledtrimknots §4.3). Census on base 19d97c2:
// 60x40 body + 4x14 slot notch (fills for dia > 4) + feature.
// - spike (base 29..31, apex (30,70)) EM6.35 wallOff 3.675:
//   ring0 single offset null, pocketRings returns ZERO rings —
//   the whole 60x40 body is never cut — while offsetLoopAll
//   lobes exist at every k=0..6 (170.6/150.3/130.0/109.6/89.3/
//   69.0/48.7 mm, the plain body's march).
// - tab (25..35 x 40..60) EM6.35: k0 flies (210.6), k1 single
//   null at d=6.215 stops the march; lobes continue k=1..6.
// - tab EM12.7 wallOff 6.85: zero rings; lobes k=0..2.
// - dumbbell (two 30x30 lobes, 4-wide neck) EM6.35: k0 flies,
//   k1 null stops; lobes are two per k for k=1..4.
// Past the first null the single offset can also REAPPEAR as a
// spurious ring (spike k1 single 251.5 mm vs lobe 150.3 — the
// inverted spike shadow), so a resumed march must stay in
// offsetLoopAll form, never return to the single offset.
// Run: bun test lib/execution/pocket_ring_stop.test.ts
import { describe, test, expect } from "bun:test";
import { pocketRings, pocketGeometry, buildPocket } from "./toolpaths.ts";
import type { Loop, Seg } from "../geometry/index.ts";

type Pt = { x: number; y: number };
function loopFromPts(layer: string, pts: [number, number][]): Loop {
  const segs = pts.map(([a, b], i) => {
    const [c, d] = pts[(i + 1) % pts.length]!;
    return { kind: "line" as const, p1: { x: a, y: b }, p2: { x: c, y: d } };
  });
  return { layer, segs, closed: true };
}
// 60x40 body + slot notch x10..14 up to y14 + feature on top edge.
function shape(feature: "spike" | "tab" | "none"): [number, number][] {
  const pts: [number, number][] = [[0, 0], [10, 0], [10, 14], [14, 14], [14, 0], [60, 0], [60, 40]];
  if (feature === "spike") pts.push([31, 40], [30, 70], [29, 40]);
  if (feature === "tab") pts.push([35, 40], [35, 60], [25, 60], [25, 40]);
  pts.push([0, 40]);
  return pts;
}
const dumbbell: [number, number][] = [
  [0, 0], [30, 0], [30, 13], [50, 13], [50, 0], [80, 0],
  [80, 30], [50, 30], [50, 17], [30, 17], [30, 30], [0, 30],
];
function segLen(s: Seg): number {
  if (s.kind === "line") return Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y);
  let sweep = s.ccw ? s.a1 - s.a0 : s.a0 - s.a1;
  while (sweep < 0) sweep += 2 * Math.PI;
  return s.r * sweep;
}
type Rings = ReturnType<typeof pocketRings>;
function perK(r: Rings): Map<number, number> {
  const m = new Map<number, number>();
  for (const item of r.rings) {
    const len = item.segs
      ? item.segs.reduce((a, s) => a + segLen(s), 0)
      : item.runs.reduce((a, run) => a + run.reduce((b, s) => b + segLen(s), 0), 0);
    m.set(item.k, (m.get(item.k) ?? 0) + len);
  }
  return m;
}
function expectMarch(r: Rings, lens: number[]): void {
  const m = perK(r);
  expect([...m.keys()].sort((a, b) => a - b)).toEqual(lens.map((_, k) => k));
  lens.forEach((len, k) => expect(Math.abs(m.get(k)! - len)).toBeLessThan(0.25));
}
function distToOutline(p: Pt, pts: [number, number][]): number {
  let md = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const [ax, ay] = pts[i]!;
    const [bx, by] = pts[(i + 1) % pts.length]!;
    const dx = bx - ax, dy = by - ay;
    const t = Math.max(0, Math.min(1, ((p.x - ax) * dx + (p.y - ay) * dy) / (dx * dx + dy * dy || 1)));
    md = Math.min(md, Math.hypot(p.x - (ax + t * dx), p.y - (ay + t * dy)));
  }
  return md;
}

describe("pocketRings marches past the first offsetLoop-null ring (v426genringstopspike)", () => {
  test("spike EM6.35: zero rings on base, lobe march k=0..6 is the plain body", () => {
    const o = pocketGeometry([loopFromPts("P", shape("spike"))]).outers[0]!;
    const r = pocketRings(o, 3.675, 2.54, 3.175);
    expect(r.filled).toBe(true);
    // k1 pins the sticky form: lobe 150.3, not the spurious
    // single-offset shadow ring (251.5) that reappears at d=6.215.
    expectMarch(r, [170.6, 150.3, 130.0, 109.6, 89.3, 69.0, 48.7]);
  });

  test("tab EM6.35: march resumes after the k1 null", () => {
    const o = pocketGeometry([loopFromPts("P", shape("tab"))]).outers[0]!;
    const r = pocketRings(o, 3.675, 2.54, 3.175);
    expectMarch(r, [210.6, 151.9, 130.6, 110.0, 89.6, 69.2, 48.8]);
  });

  test("tab EM12.7: zero rings on base, lobe march k=0..2", () => {
    const o = pocketGeometry([loopFromPts("P", shape("tab"))]).outers[0]!;
    const r = pocketRings(o, 6.85, 5.08, 6.35);
    expectMarch(r, [146.4, 104.9, 64.1]);
  });

  test("dumbbell EM6.35: two lobes per resumed k, resumed lobes keep wall clearance", () => {
    const o = pocketGeometry([loopFromPts("P", dumbbell)]).outers[0]!;
    const r = pocketRings(o, 3.675, 2.54, 3.175);
    // Stacked HEAD offsetLoop splits at k0 too (neck 4 < 2*wallOff):
    // two lobes per k from k0 (measured 90.830 each), not one
    // spurious connected ring through the neck.
    expect(r.rings.map((item) => item.k)).toEqual([0, 0, 1, 1, 2, 2, 3, 3, 4, 4]);
    const m = perK(r);
    [140.8, 100.0, 59.4, 18.8].forEach((len, i) =>
      expect(Math.abs(m.get(i + 1)! - len)).toBeLessThan(0.25));
    // Resumed centre paths stay at least d-0.02 from every wall
    // (the offsetLoopAll midpoint-validity bound): no gouge into
    // the 4-wide neck walls or the lobe walls.
    for (const item of r.rings) {
      if (item.k === 0) continue;
      const d = 3.675 + item.k * 2.54;
      const segSets = item.segs ? [item.segs] : item.runs;
      for (const segs of segSets) for (const s of segs) {
        if (s.kind !== "line") continue;
        for (const p of [s.p1, { x: (s.p1.x + s.p2.x) / 2, y: (s.p1.y + s.p2.y) / 2 }]) {
          expect(distToOutline(p, dumbbell)).toBeGreaterThanOrEqual(d - 0.02);
        }
      }
    }
  });

  test("spike + island EM6.35: resumed rings never gouge the island", () => {
    const outer = loopFromPts("P", shape("spike"));
    const island = loopFromPts("P", [[20, 15], [40, 15], [40, 25], [20, 25]]);
    const o = pocketGeometry([outer, island]).outers[0]!;
    expect(o.islands.length).toBe(1);
    const r = pocketRings(o, 3.675, 2.54, 3.175);
    expect(r.rings.length).toBeGreaterThan(0);
    expect(r.rings[0]!.k).toBe(0);
    const islPts: [number, number][] = [[20, 15], [40, 15], [40, 25], [20, 25]];
    for (const item of r.rings) {
      const segSets = item.segs ? [item.segs] : item.runs;
      for (const segs of segSets) for (const s of segs) {
        if (s.kind !== "line") continue;
        for (const p of [s.p1, { x: (s.p1.x + s.p2.x) / 2, y: (s.p1.y + s.p2.y) / 2 }]) {
          // Outside the island and at the islandKeep clearance
          // (wallOff-0.01, small chord tolerance).
          const inside = p.x > 20 && p.x < 40 && p.y > 15 && p.y < 25;
          expect(inside).toBe(false);
          expect(distToOutline(p, islPts)).toBeGreaterThanOrEqual(3.675 - 0.08);
        }
      }
    }
  });

  test("tab EM12.7 finish: wall contour flies the lobe, not nothing", () => {
    const entries = buildPocket(
      { layer: "P", operation: "pocket", part: "P", start_depth: 0, cut_depth: 3, floor_z: 7 },
      { operation: "pocket", kind: "finish", layer: "P", tool_id: "EM12.70", allowance_mm: 0, tabs: null },
      { id: "EM12.70", kind: "endmill", dia_mm: 12.7, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 5.08 },
      { name: "P", z_top: 10, top_z: 10 },
      15,
      [loopFromPts("P", shape("tab"))],
    );
    expect(entries.length).toBe(1);
    let feedLen = 0;
    let prev: { x: number; y: number } | null = null;
    for (const m of entries[0]!.moves) {
      if (prev && m.t !== "rapid") feedLen += Math.hypot(m.x - prev.x, m.y - prev.y);
      prev = m;
    }
    // Lobe contour at d=6.35 is 150.7 mm; helical + planar
    // revolutions fly it twice.
    expect(feedLen).toBeGreaterThan(250);
  });
});

describe("hostile bounds (v426genringstopspike)", () => {
  test("normal march byte-identical: plain body + slot, k=0..6", () => {
    const o = pocketGeometry([loopFromPts("P", shape("none"))]).outers[0]!;
    const r = pocketRings(o, 3.675, 2.54, 3.175);
    expect(r.filled).toBe(true);
    expectMarch(r, [170.6, 150.3, 130.0, 109.6, 89.3, 69.0, 48.7]);
    expect(r.firstFailedD).toBeCloseTo(-21.455, 3);
  });

  test("collapse-proven vanish still flies nothing: rect 60x6 EM6.35", () => {
    const o = pocketGeometry([loopFromPts("P", [[0, 0], [60, 0], [60, 6], [0, 6]])]).outers[0]!;
    const r = pocketRings(o, 3.675, 2.54, 3.175);
    expect(r.rings).toEqual([]);
    expect(r.firstFailedD).toBeCloseTo(-3.675, 9);
  });
});

describe("hostile offsets never invent a ring (v426genringstopspike)", () => {
  test("NaN / Infinity / huge wallOff fly nothing and return", () => {
    const o = pocketGeometry([loopFromPts("P", [[0, 0], [60, 0], [60, 40], [0, 40]])]).outers[0]!;
    for (const w of [NaN, Infinity, 1e6]) {
      expect(pocketRings(o, w, 2.54, 3.175).rings).toEqual([]);
    }
  });
});
