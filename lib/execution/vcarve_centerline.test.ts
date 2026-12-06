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
import { vcarveCenterline, type VCarveCenterPoint } from "./toolpaths.ts";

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
 * the perpendicular to the local chain direction to the clearance
 * maximum (same search the refinement itself runs, so a refined
 * chain must score ~0 here). */
function maxOffRidge(chains: VCarveCenterPoint[][], loop: Loop): number {
  const pitch = 0.125;
  let worst = 0;
  for (const chain of chains) {
    for (let i = 0; i < chain.length; i++) {
      const p = chain[i]!;
      const prev = chain[Math.max(0, i - 1)]!;
      const next = chain[Math.min(chain.length - 1, i + 1)]!;
      let dx = next.x - prev.x, dy = next.y - prev.y;
      const dl = Math.hypot(dx, dy);
      if (dl < 1e-9) continue;
      dx /= dl; dy /= dl;
      const nx = -dy, ny = dx;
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
