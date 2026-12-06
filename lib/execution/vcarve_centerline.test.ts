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
import { parseDxf, entitiesToSegs, repairArcsInLayer, assemble } from "../geometry/index.ts";
import type { Loop } from "../geometry/index.ts";
import { distToLoopExact } from "../geometry/offset.ts";
import { vcarveCenterline, vcarveCenterlineStats, vcarveRidgeFeet, type VCarveCenterPoint } from "./toolpaths.ts";

const dxfText = readFileSync("test/fixtures/vcarve-job/vcarve-job.dxf", "utf8");

function vcarveLoops(): Loop[] {
  const byLayer = entitiesToSegs(parseDxf(dxfText));
  const segs = byLayer.get("P01_P01__VCARVE_D6")!;
  repairArcsInLayer(segs);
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
