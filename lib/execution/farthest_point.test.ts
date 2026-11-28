// Deterministic epsilon tie-break for farthestPoint (V4.10 motion
// determinism): on a (near-)circular loop every sampled point is
// (nearly) equidistant from the centroid, so a strict argmax over
// the distances is a noise-argmax — a +-1e-7 perturbation of the
// input centres flips the pick (the scratch probe
// /tmp/old_argmax_sensitivity.ts saw 5° -> 315° on a rigid shift
// and 0°/65°/175°/270°/315°/... across independent per-arc shifts
// of the same P02-sized circle). The tie-break must return the
// same point for every such perturbation, and must not change the
// pick where the distances genuinely differ.
//
// Ported from ts/farthest_point.test.ts (commit 7ee5cd1); the only
// change is the import paths (the library's geometry layer).
import { describe, test, expect } from "bun:test";
import { farthestPoint } from "./toolpaths";
import { dist, loopPoints } from "../geometry/index.ts";
import type { Seg } from "../geometry/index.ts";

type Pt = { x: number; y: number };

// The pre-tie-break strict argmax, inline: the sensitivity control.
// If this does NOT flip across a perturbation set, the set cannot
// prove the tie-break does anything.
function oldFarthest(segs: Seg[]): Pt {
  const pts = loopPoints({ segs });
  const c = { x: pts.reduce((a, p) => a + p.x, 0) / pts.length, y: pts.reduce((a, p) => a + p.y, 0) / pts.length };
  let best = pts[0], bd = -1;
  for (const p of pts) { const d = dist(p, c); if (d > bd) { bd = d; best = p; } }
  return best;
}

const CX = 108.05, CY = 44.35, R = 26.175; // the real P02 offset loop's size
const DELTAS = [0, 1e-7, -1e-7];
const near = (a: Pt, b: Pt) => Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9;

describe("farthestPoint epsilon tie-break", () => {
  test("circular loop: same pick under every +-1e-7 rigid centre shift", () => {
    const picks: Pt[] = [];
    const olds: string[] = [];
    for (const dx of DELTAS) for (const dy of DELTAS) {
      const segs: Seg[] = [{ kind: "arc", c: { x: CX + dx, y: CY + dy }, r: R, a0: 0, a1: 0, ccw: true }];
      picks.push(farthestPoint(segs).p);
      const o = oldFarthest(segs);
      olds.push(`${o.x.toFixed(6)},${o.y.toFixed(6)}`);
    }
    // The pick is the loop's first sample: the 0° point, moving rigidly with the centre.
    for (let i = 0; i < picks.length; i++) {
      const dx = DELTAS[Math.floor(i / 3)], dy = DELTAS[i % 3];
      expect(near(picks[i], { x: CX + dx + R, y: CY + dy })).toBe(true);
    }
    expect(new Set(picks.map((p) => `${p.x},${p.y}`)).size).toBe(9); // each pick moves with its own centre
    // Control: the strict argmax flips across the same set (5° vs 315°).
    expect(new Set(olds).size).toBeGreaterThan(1);
  });

  test("circular loop: same pick under independent per-arc +-1e-7 shifts", () => {
    const picks: string[] = [];
    const olds = new Set<string>();
    for (const dx1 of DELTAS) for (const dy1 of DELTAS) for (const dx2 of DELTAS) {
      const segs: Seg[] = [
        { kind: "arc", c: { x: CX + dx1, y: CY + dy1 }, r: R, a0: 0, a1: Math.PI, ccw: true },
        { kind: "arc", c: { x: CX + dx2, y: CY - dy1 }, r: R, a0: Math.PI, a1: 0, ccw: true },
      ];
      const p = farthestPoint(segs).p;
      picks.push(`${p.x},${p.y}`);
      const o = oldFarthest(segs);
      olds.add(`${o.x.toFixed(6)},${o.y.toFixed(6)}`);
    }
    // The pick is the first arc's first sample in every case: it
    // moves only with the first arc's centre, so 9 distinct picks
    // across the 27 perturbations (dx2 never moves it).
    expect(new Set(picks).size).toBe(9);
    for (let i = 0; i < picks.length; i++) {
      const dx1 = DELTAS[Math.floor(i / 9)], dy1 = DELTAS[Math.floor(i / 3) % 3];
      expect(picks[i]).toBe(`${CX + dx1 + R},${CY + dy1}`);
    }
    // Control: the strict argmax scatters across the circle (10+ distinct picks).
    expect(olds.size).toBeGreaterThan(9);
  });

  test("genuinely-decided loop: the true farthest point, unchanged", () => {
    for (const dx of DELTAS) for (const dy of DELTAS) {
      const segs: Seg[] = [
        { kind: "line", p1: { x: dx, y: dy }, p2: { x: 100 + dx, y: dy } },
        { kind: "line", p1: { x: 100 + dx, y: dy }, p2: { x: dx, y: 10 + dy } },
        { kind: "line", p1: { x: dx, y: 10 + dy }, p2: { x: dx, y: dy } },
      ];
      expect(farthestPoint(segs).p).toEqual({ x: 100 + dx, y: dy });
    }
  });
});
