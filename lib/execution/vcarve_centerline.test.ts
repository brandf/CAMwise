// V4.16 F6: vcarveCenterline refines its chain points off-grid
// onto the true ridge. The grid chain is a 0.125 mm staircase
// approximating the smooth medial axis: on the fixture's taper loop
// the chain points sit up to 0.125 mm off the ridge (clearance up
// to 0.108 mm short, so the cone cuts up to 0.108 mm shallow at the
// worst point — past the 0.10 mm sim tolerance there). The refined
// chain maximises clearance along the perpendicular to the local
// chain direction, so every point sits on the ridge it cuts.
// M1: RED — the base tree returns grid chains, max off-ridge
// 0.125 mm on the taper loop (probe ~/workspace/v416f6-probe/probe1.ts).
//
// Run: bun test lib/execution/vcarve_centerline.test.ts (pure, no kernel).
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { parseDxf, entitiesToSegs, assemble } from "../geometry/index.ts";
import type { Loop } from "../geometry/index.ts";
import { distToLoopExact } from "../geometry/offset.ts";
import { vcarveFlatStats } from "../geometry/offset.ts";
import { vcarveCenterline, vcarveCenterlineStats, vcarveRidgeFeet, buildVCarve, type VCarveCenterPoint } from "./toolpaths.ts";

const dxfText = readFileSync("test/fixtures/vcarve-job/vcarve-job.dxf", "utf8");

function vcarveLoops(): Loop[] {
  const byLayer = entitiesToSegs(parseDxf(dxfText));
  const segs = byLayer.get("P01_P01__VCARVE_D6")!;
  const loops = assemble(segs);
  expect(loops.length).toBe(2);
  return loops as Loop[];
}

/** How far a chain point sits from the true ridge: the offset along
 * the ridge normal to the clearance maximum. The normal comes from
 * the point's two feet (vcarveRidgeFeet) — NOT from the chain: the
 * chain is a grid staircase, so its neighbour direction zigzags and
 * its perpendicular has an along-ridge component, and the search
 * then runs to the boundary instead of finding the ridge. The
 * ridge direction t keeps the distances to the two walls equal to
 * first order (t·u1 = t·u2), so the normal is u1 − u2, normalised.
 * Points with no second foot, or feet nearly in the same direction,
 * have no reliable normal and are skipped — the refinement leaves
 * them alone too. */
function maxOffRidge(chains: VCarveCenterPoint[][], loop: Loop): number {
  const pitch = 0.125;
  let worst = 0;
  for (const chain of chains) {
    for (const p of chain) {
      const feet = vcarveRidgeFeet(p, loop);
      if (feet === null) continue;
      const u1x = (feet.first.foot.x - p.x) / feet.first.d;
      const u1y = (feet.first.foot.y - p.y) / feet.first.d;
      const u2x = (feet.second.foot.x - p.x) / feet.second.d;
      const u2y = (feet.second.foot.y - p.y) / feet.second.d;
      let nx = u1x - u2x, ny = u1y - u2y;
      const nl = Math.hypot(nx, ny);
      if (nl < 0.1) continue;
      nx /= nl; ny /= nl;
      let bestT = 0, bestC = distToLoopExact(p, loop);
      for (let t = -pitch; t <= pitch + 1e-9; t += 0.005) {
        const c = distToLoopExact({ x: p.x + t * nx, y: p.y + t * ny }, loop);
        if (c > bestC) { bestC = c; bestT = t; }
      }
      worst = Math.max(worst, Math.abs(bestT));
    }
  }
  return worst;
}

describe("vcarveCenterline refinement (V4.16 F6)", () => {
  test("taper loop: chain points sit on the true ridge", () => {
    const [taper] = vcarveLoops();
    const { chains } = vcarveCenterline(taper!, 0.125);
    expect(chains.length).toBeGreaterThan(0);
    // Base tree: 0.1250 mm (one full pitch). Refined: the search
    // step is 0.005 mm, so the residual is bounded by half a step
    // plus the perpendicular-line approximation — 0.01 mm is margin.
    expect(maxOffRidge(chains, taper!)).toBeLessThanOrEqual(0.01);
  });

  test("narrow rect loop: already on-grid, stays put", () => {
    const [, rect] = vcarveLoops();
    const { chains } = vcarveCenterline(rect!, 0.125);
    expect(chains.length).toBeGreaterThan(0);
    expect(maxOffRidge(chains, rect!)).toBeLessThanOrEqual(0.01);
  });
});

describe("vcarveCenterlineStats (V4.16 F6)", () => {
  test("taper loop: the runs the generator emits, to 3 decimals", () => {
    const [taper] = vcarveLoops();
    const s = vcarveCenterlineStats(taper!, 6, 90);
    // Generator-measured (probe ~/workspace/v416f6-probes/probe6.ts
    // on the same fixture): 4 runs, feed 95.434 mm total across
    // both loops; first depths sum 19.848 mm, last depths sum
    // 10.161 mm; within-loop inter-run rapids 173.44 mm. The
    // taper's own shares are pinned here.
    expect(s.runs).toBe(4);
    expect(s.feedMm).toBeCloseTo(41.732, 2);
    expect(s.firstDepthMm).toBeCloseTo(16.028, 2);
    expect(s.lastDepthMm).toBeCloseTo(6.341, 2);
    expect(s.acrossMm).toBeCloseTo(134.228, 2);
  });

  test("narrow rect loop: 3 runs, no wide middle", () => {
    const [, rect] = vcarveLoops();
    const s = vcarveCenterlineStats(rect!, 6, 90);
    expect(s.runs).toBe(3);
    expect(s.feedMm).toBeCloseTo(53.7, 2);
    expect(s.firstDepthMm).toBeCloseTo(3.819, 2);
    expect(s.lastDepthMm).toBeCloseTo(3.819, 2);
    expect(s.acrossMm).toBeCloseTo(39.206, 2);
  });

  test("layer sums: what the fixture builder carries in the est", () => {
    const loops = vcarveLoops();
    let feed = 0, runs = 0, first = 0, last = 0, across = 0;
    for (const loop of loops) {
      const s = vcarveCenterlineStats(loop, 6, 90);
      feed += s.feedMm; runs += s.runs; first += s.firstDepthMm; last += s.lastDepthMm; across += s.acrossMm;
    }
    expect(runs).toBe(7);
    expect(feed).toBeCloseTo(95.431, 2);
    expect(first).toBeCloseTo(19.848, 2);
    expect(last).toBeCloseTo(10.16, 2);
    expect(across).toBeCloseTo(173.434, 2);
  });
});

/** Isosceles triangle with the apex at (ax, ay), apex half-angle
 * halfDeg, and inradius rin: h = rin·(1+sin α)/sin α, half-width
 * h·tan α. Small triangles throw off single-point centerline chains
 * — isolated base-vertex bisector stubs the greedy walk cannot
 * connect to the main chain (probe ~/workspace/v424f13-probe/
 * search1.ts; diamonds/circles/rects never yield one). */
function triLoop(ax: number, ay: number, halfDeg: number, rin: number): Loop {
  const al = (halfDeg * Math.PI) / 180;
  const h = (rin * (1 + Math.sin(al))) / Math.sin(al);
  const hw = h * Math.tan(al);
  return {
    layer: "L",
    closed: true,
    segs: [
      { kind: "line", p1: { x: ax, y: ay }, p2: { x: ax - hw, y: ay + h } },
      { kind: "line", p1: { x: ax - hw, y: ay + h }, p2: { x: ax + hw, y: ay + h } },
      { kind: "line", p1: { x: ax + hw, y: ay + h }, p2: { x: ax, y: ay } },
    ],
  };
}

// V4.16 F10 follow-up (a) — single-arc circle: a loop built from
// one full-circle arc seg gets ZERO entries from buildVCarve.
// The chain machinery finds no chains for it: closestSecondFoot
// computes one foot per segment, and on the single arc that foot
// IS the first foot (radial projection, 0° away, same segment),
// so it is skipped and no second wall exists — the centre is
// never a ridge point, no chain forms, hasWide stays false, and
// the loop is silently uncut (no raster, no boundary pass, not
// even a skipped record). The chorded 64-gon cuts fine, so this
// is the single-arc form, not circular outlines. M1: RED — the
// base tree returns 0 chains / null feet / 0 entries (probe
// ~/workspace/v424vcircle-arc-probe/probe.ts: stats 481 lines,
// feed 18110.705 mm; offset perimeter 150.796 mm).

const TAU = Math.PI * 2;

/** Circle r30 as ONE arc seg (un-chorded full circle). */
function circleArcLoop(r: number): Loop {
  return {
    layer: "L",
    closed: true,
    segs: [{ kind: "arc", c: { x: 0, y: 0 }, r, a0: 0, a1: TAU, ccw: true }],
  };
}

/** Feed length of an entry's moves, arcs at r × sweep (a full
 * circle returns to its start, so a zero sweep is 2π). */
function entryFeedMm(e: { moves: { t: string; x: number; y: number; i?: number; j?: number; cw?: boolean }[] }): number {
  let total = 0;
  let prev: { x: number; y: number } | null = null;
  for (const m of e.moves) {
    if (m.t === "feed" && prev) total += Math.hypot(m.x - prev.x, m.y - prev.y);
    else if (m.t === "arc" && prev) {
      const r = Math.hypot(m.i ?? 0, m.j ?? 0);
      const cx = prev.x + (m.i ?? 0), cy = prev.y + (m.j ?? 0);
      const a0 = Math.atan2(prev.y - cy, prev.x - cx);
      const a1 = Math.atan2(m.y - cy, m.x - cx);
      let sweep = m.cw ? a0 - a1 : a1 - a0;
      sweep = ((sweep % TAU) + TAU) % TAU;
      if (sweep === 0) sweep = TAU;
      total += r * sweep;
    }
    prev = { x: m.x, y: m.y };
  }
  return total;
}

describe("single-arc circle (V4.16 vcircle-arc)", () => {
  const layer = { layer: "VCARVE", operation: "vcarve", part: "P1", start_depth: 0, cut_depth: 12 } as never;
  const plan = { operation: "vcarve", kind: "finish", layer: "VCARVE", tool_id: "T1", allowance_mm: 0, tabs: null } as never;
  const part = { name: "P1", z_top: 12, top_z: 12 } as never;
  const tool = { id: "T1", kind: "v-bit", dia_mm: 12, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 12000, stepdown_mm: 1, stepover_mm: 1, angle_deg: 90 } as never;

  test("centerline: the centre is one chain at clearance r", () => {
    const loop = circleArcLoop(30);
    const { chains } = vcarveCenterline(loop, 0.125);
    // The ridge is the centre plus its four axis neighbours (a
    // grid point 0.125 mm from the centre passes the ridge test
    // by 0.0002 mm: d2 − d1 = 0.06230 against the 0.0625 bar),
    // chained into one 5-point cross and refined toward the
    // centre — the medial axis of a circle is a point, and the
    // grid's plus-shape is its discrete form. All five points
    // are wide (clearance ~30 >= R 6), so the flat clearing
    // covers them and no centerline entry is emitted.
    expect(chains.length).toBe(1);
    expect(chains[0]!.length).toBe(5);
    expect(Math.max(...chains[0]!.map((p) => p.clearance))).toBeCloseTo(30, 2);
    for (const p of chains[0]!) {
      expect(Math.hypot(p.x, p.y)).toBeLessThanOrEqual(0.13);
      expect(p.clearance).toBeGreaterThanOrEqual(29.8);
    }
  });

  test("ridge feet: the centre has a second wall on the same arc", () => {
    const loop = circleArcLoop(30);
    const feet = vcarveRidgeFeet({ x: 0, y: 0 }, loop);
    expect(feet).not.toBeNull();
    expect(feet!.first.d).toBeCloseTo(30, 9);
    expect(feet!.second.d).toBeCloseTo(30, 2);
  });

  test("buildVCarve: contours + boundary, feed agreeing with the stats", () => {
    const loop = circleArcLoop(30);
    const entries = buildVCarve(layer, plan, tool, part, 17, [loop]);
    expect(entries.flatMap((e) => e.skipped)).toEqual([]);
    const cut = entries.filter((e) => e.moves.length > 0);
    expect(cut.length).toBe(2);
    const raster = cut.filter((e) => e.notes[0]?.includes("flat contours"));
    const boundary = cut.filter((e) => e.notes[0]?.includes("flat-boundary pass"));
    expect(raster.length).toBe(1);
    expect(boundary.length).toBe(1);
    // No centerline entry: the single centre point is wide
    // (clearance 30 >= R 6), so the flat clearing covers it.
    expect(cut.filter((e) => e.notes[0]?.includes("centerline points")).length).toBe(0);
    const s = vcarveFlatStats(loop, 6, 0.1);
    // F4 §4 family: 239 passes to the centre (direct insets past
    // 21 mm need the exact-validated rescue); the raster was 481
    // lines / 18110.705 mm.
    expect(s.lines).toBe(239);
    expect(raster[0]!.notes[0]).toContain("239 passes");
    expect(entryFeedMm(raster[0]!)).toBeCloseTo(s.feedMm, 0);
    expect(entryFeedMm(boundary[0]!)).toBeCloseTo(2 * Math.PI * 24, 2);
    expect(boundary[0]!.z_bottom_mm).toBeCloseTo(6, 0);
    expect(raster[0]!.z_bottom_mm).toBeCloseTo(6, 0);
  }, 60_000);
});

describe("single-point chains (V4.16 F13)", () => {
  test("narrow triangle: the single-point chain sits on the true ridge", () => {
    // Half-angle 21°, inradius 0.46, apex (10,10): chains [2,1].
    // The 2-point chain is already refined (≤ 0.01 mm); the single
    // point is the worst off-ridge point in the loop on the base
    // tree — 0.030 mm, 3× over the F6 bar — because
    // refineVCarveChains returns length-1 chains unchanged.
    // M1: RED — base tree 0.030 mm (probe measure3.ts).
    const loop = triLoop(10, 10, 21, 0.46);
    const { chains } = vcarveCenterline(loop, 0.125);
    expect(chains.map((c) => c.length)).toEqual([2, 1]);
    expect(maxOffRidge(chains, loop)).toBeLessThanOrEqual(0.01);
  });

  test("narrow triangle: the stats mirror the generator's runs", () => {
    // Refined-tree values (probe measure3.ts, re-run after the fix):
    // 2 runs — a 12-point run (after end extension) plus the
    // 1-point dot, which contributes one plunge + one up-rapid and
    // zero feed. M1 pinned the base values (firstD 0.4466, lastD
    // 0.4514, across 0.6904); the refined dot is 0.0241 mm deeper
    // and moves 0.030 mm, so firstD/lastD rise by 0.0241 and
    // across by 0.0259. Feed is unchanged (the dot contributes 0).
    const loop = triLoop(10, 10, 21, 0.46);
    const s = vcarveCenterlineStats(loop, 6, 90);
    expect(s.runs).toBe(2);
    expect(s.feedMm).toBeCloseTo(1.296, 2);
    expect(s.firstDepthMm).toBeCloseTo(0.4707, 2);
    expect(s.lastDepthMm).toBeCloseTo(0.4755, 2);
    expect(s.acrossMm).toBeCloseTo(0.7163, 2);
  });

  test("all-single triangle: the generator emits one dot entry per chain", () => {
    // Half-angle 40°, inradius 0.43, apex (10,10): chains [1,1] —
    // the entire centerline is two single-point chains. The
    // generator must still emit them (one plunge dot each), never
    // skip or refuse them.
    const loop = triLoop(10, 10, 40, 0.43);
    const { chains } = vcarveCenterline(loop, 0.125);
    expect(chains.map((c) => c.length)).toEqual([1, 1]);
    const layer = { layer: "VCARVE", operation: "vcarve", part: "P1", start_depth: 0, cut_depth: 12 } as never;
    const plan = { operation: "vcarve", kind: "finish", layer: "VCARVE", tool_id: "T1", allowance_mm: 0, tabs: null } as never;
    const part = { name: "P1", z_top: 12, top_z: 12 } as never;
    const tool = { id: "T1", kind: "v-bit", dia_mm: 12, feed_mm_s: 10, plunge_mm_s: 5, spindle_rpm: 12000, stepdown_mm: 1, stepover_mm: 1, angle_deg: 90 } as never;
    const entries = buildVCarve(layer, plan, tool, part, 17, [loop]);
    expect(entries.length).toBe(2);
    for (const e of entries) {
      expect(e.moves.length).toBe(3);
      expect(e.moves[0]!.t).toBe("rapid");
      expect(e.moves[0]!.z).toBe(17);
      expect(e.moves[1]!.t).toBe("feed");
      // Tip Z = surface 12 − depth; depths 0.349 / 0.336 mm
      // (refined; the second dot was 0.327 mm on the base tree).
      expect(e.moves[1]!.z).toBeGreaterThan(11.6);
      expect(e.moves[1]!.z).toBeLessThan(11.7);
      expect(e.moves[2]!.t).toBe("rapid");
      expect(e.moves[2]!.z).toBe(17);
      expect(e.skipped).toEqual([]);
      expect(e.notes.join(" ")).toContain("1 centerline points");
    }
  });
});
