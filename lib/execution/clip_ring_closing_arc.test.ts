// v426clipringclosingarc: clipRing arc sampling must respect
// the clip step, so the closing sample interval is sampled
// and the 0.25 mm re-clip actually refines an arc.
//
// Source: clipringwrapdrop §4.1 (closing gap chord interior
// not dense-sampled; keep-fail zone wholly inside the closing
// gap with both endpoint samples keeping returns whole, fails
// verification at both lattices, drops). Census (battery log,
// scratch v426clipringclosingarc/census*.ts): literal closing
// seg gap is 0 in every offsetLoop/offsetLoopAll form; the
// closing *sample* interval is the cell. clipRing sampled
// arcs at fixed segPoints(s, 2) degrees, ignoring stepMm, so
// every arc interval is 2deg (1.984 mm at ring r56.825) at
// both the 1 mm lattice and the 0.25 mm re-clip.
//
// Cell: circular pocket R60 + island disc r2, wallOff 3.175,
// island centre angle -1deg (mid closing interval, samples
// 358/0deg) at radial 51.710, exact k0 clearance 3.115 <
// 3.165. Base: k0 dropped whole after the identical-lattice
// re-clip (flown depth3 162.992, 2x island_clip_unresolved);
// clear neighbour delta-0.05 k0 whole, ang10 sole-failing-
// sample form clips and survives (207.656, no skip). R20-120,
// islR 0.1-10, wallOff 1.5875-6.35, cross-shift and
// two-island forms all drop on base.
//
// Fix: sample arcs at min(2deg, stepMm/r) in clipRing, like
// lines and gap chords; small arcs keep 2deg sampling and
// all-keep rings return themselves byte-identical. The
// re-clip then refines, so a first-lattice whole return
// clips at 0.25 mm instead of dropping. Estimator untouched.
//
// Run: bun test lib/execution/clip_ring_closing_arc.test.ts
import { describe, test, expect } from "bun:test";
import { buildPocket, pocketGeometry, pocketRings } from "./toolpaths.ts";
import { segStart, segEnd } from "../geometry/loops.ts";
import type { Loop, Seg } from "../geometry/loops.ts";

function circ(cx: number, cy: number, r: number): Loop {
  return {
    layer: "P", closed: true,
    segs: [{ kind: "arc", c: { x: cx, y: cy }, r, a0: 0, a1: 2 * Math.PI, ccw: true }],
  };
}
/** Island centre for a graze of depth delta on the k0 ring. */
function graze(R: number, delta: number, angDeg: number, islR = 2, wallOff = 3.175, ox = 0, oy = 0) {
  const ringR = R - wallOff;
  const a = (angDeg * Math.PI) / 180;
  const centreRad = ringR - (islR + wallOff - 0.01 - delta);
  return { cx: ox + centreRad * Math.cos(a), cy: oy + centreRad * Math.sin(a), r: islR };
}
function rings(loops: Loop[], wallOff = 3.175) {
  return pocketRings(pocketGeometry(loops).outers[0]!, wallOff, 2.54, wallOff);
}
function runLen(run: Seg[]): number {
  let L = 0;
  for (const s of run) {
    const a = segStart(s), b = segEnd(s);
    L += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return L;
}
/** Min signed clearance from run polyline to an island disc. */
function discClearance(run: Seg[], cx: number, cy: number, r: number): number {
  let md = Infinity;
  for (const s of run) {
    const a = segStart(s), b = segEnd(s);
    for (let i = 0; i <= 20; i++) {
      const p = { x: a.x + ((b.x - a.x) * i) / 20, y: a.y + ((b.y - a.y) * i) / 20 };
      md = Math.min(md, Math.hypot(p.x - cx, p.y - cy) - r);
    }
  }
  return md;
}
function flown(delta: number, angDeg: number, depth = 3) {
  const isl = graze(60, delta, angDeg);
  const entries = buildPocket(
    { layer: "P", operation: "pocket", part: "P", start_depth: 0, cut_depth: depth, floor_z: 10 - depth } as never,
    { operation: "pocket", kind: "endmill", layer: "P", tool_id: "EM6.35", allowance_mm: 0, overcut_mm_per_side: 0, tabs: null } as never,
    { id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54 } as never,
    { name: "P", z_top: 10, top_z: 10 } as never,
    15,
    [circ(0, 0, 60), circ(isl.cx, isl.cy, isl.r)] as never,
  );
  let t = 0;
  const skipped: string[] = [];
  for (const e of entries as { moves: { x: number; y: number; z: number; t: string; i?: number; j?: number; cw?: boolean }[]; skipped: { reason: string }[] }[]) {
    for (const s of e.skipped) skipped.push(s.reason);
    let prev: (typeof e.moves)[number] | null = null;
    for (const m of e.moves) {
      if (prev) {
        const d = Math.hypot(m.x - prev.x, m.y - prev.y, m.z - prev.z);
        const vert = Math.abs(m.x - prev.x) < 1e-9 && Math.abs(m.y - prev.y) < 1e-9;
        if (m.t === "arc") {
          const ccx = prev.x + (m.i ?? 0), ccy = prev.y + (m.j ?? 0);
          const rr = Math.hypot(prev.x - ccx, prev.y - ccy);
          let sw = m.cw
            ? Math.atan2(prev.y - ccy, prev.x - ccx) - Math.atan2(m.y - ccy, m.x - ccx)
            : Math.atan2(m.y - ccy, m.x - ccx) - Math.atan2(prev.y - ccy, prev.x - ccx);
          while (sw <= 0) sw += 2 * Math.PI;
          t += Math.hypot(rr * sw, m.z - prev.z) / 30;
        } else t += m.t === "rapid" ? d / 50 : vert ? d / 10 : d / 30;
      }
      prev = m;
    }
  }
  return { t: Math.round(t * 1000) / 1000, skipped };
}

describe("clipRing closing-arc interval graze (v426clipringclosingarc)", () => {
  test("closing interval graze delta0.02/0.05/0.1: k0 survives clipped, not dropped", () => {
    for (const delta of [0.02, 0.05, 0.1]) {
      const isl = graze(60, delta, -1);
      const res = rings([circ(0, 0, 60), circ(isl.cx, isl.cy, isl.r)]);
      const k0 = res.rings.find((r) => r.k === 0);
      expect(k0).toBeDefined();
      expect(res.droppedRuns).toEqual([]);
      expect(k0!.segs).toBeNull();
      expect(k0!.runs.length).toBe(1);
      const run = k0!.runs[0]!;
      // Near-whole ring: circumference 357.0 minus the graze cut.
      expect(runLen(run)).toBeGreaterThan(354);
      expect(discClearance(run, isl.cx, isl.cy, isl.r)).toBeGreaterThanOrEqual(3.165 - 0.01);
    }
  });

  test("R / island / wallOff / internal-interval forms survive", () => {
    const cases: [number, number, number, number][] = [
      // [R, angDeg, islR, wallOff]
      [20, -1, 2, 3.175], [35, -1, 2, 3.175], [80, -1, 2, 3.175],
      [60, 11, 2, 3.175], [60, 91, 2, 3.175],
      [60, -1, 0.5, 3.175], [60, -1, 5, 3.175],
      [60, -1, 2, 6.35],
    ];
    for (const [R, ang, islR, wallOff] of cases) {
      const isl = graze(R, 0.05, ang, islR, wallOff);
      const res = rings([circ(0, 0, R), circ(isl.cx, isl.cy, isl.r)], wallOff);
      const k0 = res.rings.find((r) => r.k === 0);
      expect(k0).toBeDefined();
      expect(res.droppedRuns.filter((s) => s.includes("k=0"))).toEqual([]);
      if (k0!.segs === null)
        for (const run of k0!.runs)
          expect(discClearance(run, isl.cx, isl.cy, isl.r)).toBeGreaterThanOrEqual(wallOff - 0.01 - 0.01);
    }
  });

  test("two-island and cross-shift forms survive", () => {
    const isl = graze(60, 0.05, -1);
    for (const loops of [
      [circ(0, 0, 60), circ(isl.cx, isl.cy, 2), circ(0, 0, 2)],
      [circ(0, 0, 60), circ(0, 0, 2), circ(isl.cx, isl.cy, 2)],
      [circ(0, 0, 60), circ(isl.cx, isl.cy, 2), circ(-30, 20, 3)],
    ]) {
      const res = rings(loops);
      expect(res.rings.find((r) => r.k === 0)).toBeDefined();
      expect(res.droppedRuns.filter((s) => s.includes("k=0"))).toEqual([]);
    }
    // Cross-shift +100/+50: same drop on base, run shifted.
    const shifted = graze(60, 0.05, -1, 2, 3.175, 100, 50);
    const res = rings([circ(100, 50, 60), circ(shifted.cx, shifted.cy, 2)]);
    const k0 = res.rings.find((r) => r.k === 0)!;
    expect(k0).toBeDefined();
    expect(res.droppedRuns.filter((s) => s.includes("k=0"))).toEqual([]);
    const run = k0.runs[0]!;
    expect(runLen(run)).toBeGreaterThan(354);
    expect(discClearance(run, shifted.cx, shifted.cy, 2)).toBeGreaterThanOrEqual(3.165 - 0.01);
    const maxX = Math.max(...run.map((s) => segStart(s).x));
    expect(maxX).toBeGreaterThan(156);
    expect(maxX).toBeLessThan(157);
  });

  test("flown: no island_clip_unresolved, time rejoins clipped neighbour", () => {
    const f = flown(0.05, -1);
    expect(f.skipped).toEqual([]);
    // Base 162.992 (k0+k4 dropped); post-fix 207.510 on the
    // slice base. In the drain stack the exact-arc offset
    // guards (rrect/offsetarc) also admit the inner rings
    // the chord guard rejected: 210.106.
    // v428fullpassh2pins re-pin: 210.106 -> 210.006
    // (v428em1cavityrest disc-safe island-contour clip
    // trims the contour run crossing the graze island).
    expect(f.t).toBe(210.006);
  });

  test("controls: clear / no island / centre / hostile huge unchanged in kind", () => {
    // Clear neighbour delta-0.05: k0 whole, byte-identical arc.
    const clear = graze(60, -0.05, -1);
    const res = rings([circ(0, 0, 60), circ(clear.cx, clear.cy, 2)]);
    expect(res.rings.find((r) => r.k === 0)!.segs).toEqual([
      { kind: "arc", c: { x: 0, y: 0 }, r: 56.825, a0: 0, a1: 2 * Math.PI, ccw: true },
    ]);
    // No island: all rings whole, nothing dropped.
    const none = rings([circ(0, 0, 60)]);
    // 23 = every k with 3.175 + k*2.54 < 60; the chord guard
    // rejected the inner three on the slice base (20), the
    // stack's exact-arc guards admit them.
    expect(none.rings.length).toBe(23);
    expect(none.rings.every((r) => r.segs !== null)).toBe(true);
    expect(none.droppedRuns).toEqual([]);
    // Centre island: k0 whole.
    const centre = rings([circ(0, 0, 60), circ(0, 0, 2)]);
    expect(centre.rings.find((r) => r.k === 0)!.segs).not.toBeNull();
    expect(centre.droppedRuns).toEqual([]);
    // Hostile huge island covering the east ring: clipped runs
    // clear the disc, nothing dropped, never whole through it.
    const huge = rings([circ(0, 0, 60), circ(40, 0, 15)]);
    const hk0 = huge.rings.find((r) => r.k === 0)!;
    expect(huge.droppedRuns).toEqual([]);
    expect(hk0.segs).toBeNull();
    for (const run of hk0.runs)
      expect(discClearance(run, 40, 0, 15)).toBeGreaterThanOrEqual(3.165 - 0.01);
    // Small ring R15 (2deg spacing 0.413) already survived.
    const small = graze(15, 0.05, -1);
    const sres = rings([circ(0, 0, 15), circ(small.cx, small.cy, 2)]);
    expect(sres.rings.find((r) => r.k === 0)).toBeDefined();
    expect(sres.droppedRuns).toEqual([]);
  });
});
