// v426clipringgapchord: clipRing dense sampling must sample the
// gap chord between consecutive ring segments.
//
// A pocket outer with a semicircular bay into the material
// (arc ccw, r=5) offset inward by wallOff=5 (= r) drops the bay
// arc; the offset ring carries one join arc and then GAPS
// 6.180 mm from the join arc's end (40.53,77.76) to the west
// north line's start (35,75). clipRing sampled only seg
// geometry, so the chord interior was never keep-tested: an
// island near the chord whose clearance to every sampled seg
// point passes (>= wallOff - 0.01) but whose exact chord
// clearance fails made clipRing return the whole ring, the
// exact ringIslandGap verification then failed, the 0.25 mm
// re-clip sampled the same seg geometry and also returned the
// ring, and the wall ring was DROPPED whole (recorded in
// droppedRuns) instead of being clipped into the runs that
// stay clear. Sampling the chord at the clip step splits the
// run at the chord crossings and the ring survives as runs.
//
// Census (probe5, 0.5 mm island grid around the chord): bay
// d=r=5, 613 chord-violating placements, 5 dropped-k0; hook
// (270 deg bay) 611 / 2; bay d=6, 782 / 2. No gouge form: the
// exact verification backstops every kept run, so the failure
// mode is lost clearing (dropped ring), never an island gouge.
//
// Run: bun test lib/execution/clip_ring_gap_chord.test.ts
import { describe, test, expect } from "bun:test";
import { pocketRings, pocketGeometry } from "./toolpaths.ts";
import { segStart, segEnd } from "../geometry/loops.ts";
import type { Loop, Pt, Seg } from "../geometry/loops.ts";

function bayOuter(): Loop {
  return {
    layer: "P", closed: true, segs: [
      { kind: "line", p1: { x: 0, y: 0 }, p2: { x: 80, y: 0 } },
      { kind: "line", p1: { x: 80, y: 0 }, p2: { x: 80, y: 80 } },
      { kind: "line", p1: { x: 80, y: 80 }, p2: { x: 45, y: 80 } },
      { kind: "arc", c: { x: 40, y: 80 }, r: 5, a0: 0, a1: Math.PI, ccw: true },
      { kind: "line", p1: { x: 35, y: 80 }, p2: { x: 0, y: 80 } },
      { kind: "line", p1: { x: 0, y: 80 }, p2: { x: 0, y: 0 } },
    ],
  };
}
function hookOuter(): Loop {
  return {
    layer: "P", closed: true, segs: [
      { kind: "line", p1: { x: 0, y: 0 }, p2: { x: 80, y: 0 } },
      { kind: "line", p1: { x: 80, y: 0 }, p2: { x: 80, y: 80 } },
      { kind: "line", p1: { x: 80, y: 80 }, p2: { x: 45, y: 80 } },
      { kind: "arc", c: { x: 40, y: 80 }, r: 5, a0: 0, a1: 1.5 * Math.PI, ccw: true },
      { kind: "line", p1: { x: 40, y: 75 }, p2: { x: 0, y: 75 } },
      { kind: "line", p1: { x: 0, y: 75 }, p2: { x: 0, y: 0 } },
    ],
  };
}
function rectLoop(x0: number, y0: number, x1: number, y1: number, cw = true): Loop {
  const pts: [number, number][] = cw
    ? [[x0, y0], [x0, y1], [x1, y1], [x1, y0]]
    : [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  return {
    layer: "P", closed: true,
    segs: pts.map(([a, b], i) => {
      const [c, d] = pts[(i + 1) % 4]!;
      return { kind: "line" as const, p1: { x: a, y: b }, p2: { x: c, y: d } };
    }),
  };
}
function ptSeg(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
  let t = l2 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}
function segSeg(a: Pt, b: Pt, c: Pt, d: Pt): number {
  const cr = (p: Pt, q: Pt, s: Pt) => (q.x - p.x) * (s.y - p.y) - (q.y - p.y) * (s.x - p.x);
  if (((cr(a, b, c) > 0) !== (cr(a, b, d) > 0)) && ((cr(c, d, a) > 0) !== (cr(c, d, b) > 0))) return 0;
  return Math.min(ptSeg(a, c, d), ptSeg(b, c, d), ptSeg(c, a, b), ptSeg(d, a, b));
}
/** Exact clearance of a run polyline to an island loop. */
function runClearance(run: Seg[], isl: Loop): number {
  const pts: Pt[] = run.map((s) => segStart(s));
  pts.push(segEnd(run[run.length - 1]!));
  const ip: Pt[] = isl.segs.map((s) => segStart(s));
  let md = Infinity;
  for (let i = 0; i + 1 < pts.length; i++)
    for (let j = 0; j < ip.length; j++)
      md = Math.min(md, segSeg(pts[i]!, pts[i + 1]!, ip[j]!, ip[(j + 1) % ip.length]!));
  return md;
}

describe("clipRing samples the gap chord (v426clipringgapchord)", () => {
  test("bay island near chord: wall ring clips to runs, not dropped", () => {
    // Island 0.5x0.5 at (39.8,72.4): exact chord clearance
    // 4.137 < 4.99, every seg sample keeps. Base: k=0 absent,
    // droppedRuns records the 0.25 mm re-clip drop.
    const isl = rectLoop(39.55, 72.15, 40.05, 72.65);
    const res = pocketRings(pocketGeometry([bayOuter(), isl]).outers[0]!, 5, 4, 5);
    const k0 = res.rings.find((r) => r.k === 0);
    expect(k0).toBeDefined();
    expect(res.droppedRuns.filter((s) => s.includes("k=0"))).toEqual([]);
    expect(k0!.segs).toBeNull();
    expect(k0!.runs.length).toBe(1);
    // The kept run never gouges the island: exact clearance
    // holds the clip threshold.
    expect(runClearance(k0!.runs[0]!, isl)).toBeGreaterThanOrEqual(4.99 - 1e-9);
    // Run endpoints lie on the gap chord (40.53,77.76)->(35,75):
    // collinear with it and between its ends.
    const a = { x: 40.528, y: 77.764 }, b = { x: 35, y: 75 };
    for (const p of [segStart(k0!.runs[0]![0]!), segEnd(k0!.runs[0]![k0!.runs[0]!.length - 1]!)]) {
      const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
      expect(Math.abs(cross)).toBeLessThan(0.05);
      expect(p.x).toBeGreaterThanOrEqual(b.x - 0.01);
      expect(p.x).toBeLessThanOrEqual(a.x + 0.01);
    }
  });

  test("census dropped placements all survive as clear runs", () => {
    // Every dropped-k0 placement from the probe5 grid census
    // (bay d=r, hook d=r, bay d=6): k0 present, no k0 drop,
    // exact run clearance at threshold — chord never keeps a
    // ring that gouges the island.
    const cases: [Loop, number, number, number][] = [
      // bay d=r=5 island centres
      [bayOuter(), 5, 39.3, 71.4], [bayOuter(), 5, 39.8, 71.9],
      [bayOuter(), 5, 39.8, 72.4], [bayOuter(), 5, 40.3, 71.9],
      [bayOuter(), 5, 40.3, 72.4],
      // hook d=5
      [hookOuter(), 5, 45.4, 69.3], [hookOuter(), 5, 45.4, 69.8],
      // bay d=6
      [bayOuter(), 6, 39.4, 69.5], [bayOuter(), 6, 39.9, 70.0],
    ];
    for (const [outer, wallOff, cx, cy] of cases) {
      const isl = rectLoop(cx - 0.25, cy - 0.25, cx + 0.25, cy + 0.25);
      const res = pocketRings(
        pocketGeometry([outer, isl]).outers[0]!, wallOff, wallOff * 0.8, wallOff);
      const k0 = res.rings.find((r) => r.k === 0);
      expect(k0).toBeDefined();
      expect(res.droppedRuns.filter((s) => s.includes("k=0"))).toEqual([]);
      if (k0!.segs) {
        // Whole ring only if its flown vertices clear exactly.
        const pts = k0!.segs.map((s) => segEnd(s));
        const ip: Pt[] = isl.segs.map((s) => segStart(s));
        let md = Infinity;
        const ring = [...pts, pts[0]!];
        for (let i = 0; i + 1 < ring.length; i++)
          for (let j = 0; j < ip.length; j++)
            md = Math.min(md, segSeg(ring[i]!, ring[i + 1]!, ip[j]!, ip[(j + 1) % ip.length]!));
        expect(md).toBeGreaterThanOrEqual(wallOff - 0.01 - 1e-9);
      } else {
        for (const run of k0!.runs)
          expect(runClearance(run, isl)).toBeGreaterThanOrEqual(wallOff - 0.01 - 1e-9);
      }
    }
  });

  test("controls: ungapped and all-keep forms byte-identical", () => {
    // Bay, no island: whole gapped ring unchanged (all-keep
    // clip returns the ring itself; no clip at all here).
    const a = pocketRings(pocketGeometry([bayOuter()]).outers[0]!, 5, 4, 5);
    // 9 since the lobed-march rescue (v426genringstopspike):
    // k0..k7 single-offset forms unchanged, k8 is the lobed
    // ring at d=-37 past the single-offset pinch (chunk M).
    expect(a.rings.length).toBe(9);
    expect(a.rings[8]!.lobed).toBe(true);
    expect(a.rings[0]!.segs).toEqual([
      { kind: "line", p1: { x: 5, y: 5 }, p2: { x: 75, y: 5 } },
      { kind: "line", p1: { x: 75, y: 5 }, p2: { x: 75, y: 75 } },
      { kind: "line", p1: { x: 75, y: 75 }, p2: { x: 45, y: 75 } },
      { kind: "arc", c: { x: 45, y: 80 }, r: 5, a0: -Math.PI / 2, a1: -2.677945044588987, ccw: true },
      { kind: "line", p1: { x: 35, y: 75 }, p2: { x: 5, y: 75 } },
      { kind: "line", p1: { x: 5, y: 75 }, p2: { x: 5, y: 5 } },
    ]);
    // Bay, far island: every ring whole, nothing dropped.
    const c = pocketRings(pocketGeometry([bayOuter(), rectLoop(39, 39, 41, 41)]).outers[0]!, 5, 4, 5);
    // k8 lobed ring (37..43) sits 2 mm from the island on
    // every side (corner clearance 2.83 < 4.99): no run
    // survives, correctly absent with no drop record.
    expect(c.rings.map((r) => r.k)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(c.rings.every((r) => r.segs !== null)).toBe(true);
    expect(c.droppedRuns).toEqual([]);
    // Plain rect + big island: legit ungapped clip unmoved
    // (k4 clips to 4 runs of 4 segs on base).
    const b = pocketRings(
      pocketGeometry([rectLoop(0, 0, 80, 80, false), rectLoop(25, 25, 55, 55)]).outers[0]!, 5, 4, 5);
    expect(b.rings.map((r) => `k${r.k}:${r.segs ? "whole" + r.segs.length : "runs" + r.runs.map((x) => x.length).join("/")}`))
      .toEqual(["k0:whole4", "k1:whole4", "k2:whole4", "k3:whole4", "k4:runs4/4/4/4"]);
    expect(b.droppedRuns).toEqual([]);
  });
});
