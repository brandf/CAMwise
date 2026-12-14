// v426facingngridceil (levelceilaudit §4.2 residual): estFacing's
// facingLineYs nGrid = ceil(h / stepover) is a BARE ceil — does a
// height a hair over k*stepover price a phantom raster line, the
// XY analogue of the passes() phantom level?
//
// Census Dec 10, 2026 (base 19d97c2; battery log §0, probes
// ~/workspace/tmp-scratch/v426facingngridceil/): NO phantom, and
// the bare ceil is lockstep with the generator, not a bug:
// facingRaster (toolpaths.ts) uses the identical bare ceil, and
// in both implementations the extra iteration a hair-over height
// buys lands at y = min(y0 + k*stepover, y1) = y1 — outside the
// inset band (candidate gate y <= y1 - toolR + 1e-9; generator
// runsAt finds no runs, dist to the top wall 0 < toolR - 0.01).
// An eps ceil (ceil(h/so - 1e-9), the passes()/zLevels form)
// would change the loop bound in 182/1620 sweep cases and the
// output in none of them for legit tools — and would DIVERGE
// from the generator for a near-zero tool radius, where the
// clamped y1 line is inside the band and flown. Measured:
// - rect sweep h = k*so + delta (9 standard dias, k 3..14,
//   delta -0.06..+0.06 incl. 0, ±1e-9, ±1e-12, y0 0/13.7):
//   3240 cases, candidate count == flown count in all.
// - grid line crossing yTop (h = k*so + toolR + delta): 1350
//   cases, 0 mismatches — a grid line a hair above yTop is
//   flown by the generator within its 0.01 keep tolerance and
//   suppresses the boundary line; the candidate drops it and
//   adds yTop instead. Same count either way.
// - grid line crossing yBot (toolR = k*so + delta): 135, 0.
// - L-shape edge_ys interplay, both insets in band: 4207, 0.
// - five jobs (facingisland fresh plan dirs, stored ests/tools)
//   + 9-dia sweep + 35 corpus DXF facing layers x 9 dias: 361
//   rows, 0 candidate/flown mismatches. Exact-integer h/so
//   occurs in production geometry (container P02 h=100, dia 1,
//   q=250) and a grid line lands on the inset bound to 2.8e-14
//   (eight P03, dia 0.8) — both price the flown count.
// - estFacing seconds across h = k*so are continuous: hair
//   +1e-9 moves the price -4.5e-10 s (EM12.70 k=8), not the
//   ~2.8 s a phantom line's entry + cut would add.
//
// What IS broken (RED below): facingLineYs has no hostile-input
// guard on toolR/stepover (plausibleBbox guards the bbox only).
// NaN toolR returns six NaN "lines"; negative toolR returns 21
// lines including y=-1 and y=41, outside the bbox; NaN/Inf/
// negative stepover returns the two boundary lines. Worse,
// stepover <= 0 (or tiny positive) makes nGrid infinite/huge
// and the loop never terminates (measured: stepover=0 hangs;
// not pinned here because the pin itself would hang on base —
// M2 adds it once the guard lands). Callers clamp stepover
// >= 0.1 today (estFacing, entryExit), so this is unreachable
// in production pricing; the guard makes the exported function
// safe for the next caller, same pattern as plausibleBbox.
//
// Characterised, NOT this slice: an edge_ys inset line outside
// the inset band (ey - toolR < yBot, L-notch ey=6.85 EM12.70)
// is counted by the candidate (9) but flies no runs (8) — the
// known empty-candidate class. Entry pricing already takes the
// flown count when outlines ship (facinglinecount); the
// candidate still prices raster cutting length
// (facingrasterexactlen, live). Pinned as-is below so this
// slice's guard cannot silently change it.
//
// Run: bun test lib/pipeline/facing_ngrid_ceil.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFacing,
  facingFlownLineCount,
  facingLineYs,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { pocketGeometry, facingRaster } from "../execution/toolpaths.ts";
import type { Loop, Seg } from "../geometry/index.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  feed_mm_s: null,
  finish_allowance_mm: 0.5,
  finish_corners: true,
  max_corner_radius_mm: null,
  max_plans: 3,
  plunge_mm_s: null,
  spindle_rpm: 20000,
  standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625],
  standard_endmills_mm: [1, 0.8, 0.5],
  stepdown_mm: 3,
  stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);

type Pt = [number, number];
const loopOf = (pts: Pt[]): Loop => ({
  layer: "FACING",
  closed: true,
  segs: pts.map((p, i): Seg => {
    const q = pts[(i + 1) % pts.length]!;
    return { kind: "line", p1: { x: p[0], y: p[1] }, p2: { x: q[0], y: q[1] } };
  }),
});
function flownCount(pts: Pt[], toolR: number, so: number): number {
  let n = 0;
  for (const o of pocketGeometry([loopOf(pts)]).outers)
    n += facingRaster(o, toolR, so).length;
  return n;
}
const rect = (y0: number, h: number): Pt[] =>
  [[0, y0], [60, y0], [60, y0 + h], [0, y0 + h]];

describe("nGrid bare ceil: no hair-over phantom line (decision pin)", () => {
  test("exact k*stepover and hair over/under: candidate == flown", () => {
    for (const dia of [12.7, 6.35, 3.175]) {
      const toolR = dia / 2;
      const so = Math.max(dia * 0.4, 0.1);
      for (const k of [5, 8]) {
        for (const d of [-0.011, -0.001, -1e-9, 0, 1e-12, 1e-9, 0.001, 0.011]) {
          const h = k * so + d;
          const cand = facingLineYs([0, 0, 60, h], [0, h], toolR, so);
          expect(cand.length).toBe(flownCount(rect(0, h), toolR, so));
        }
      }
    }
  });

  test("exact line set at h = 8*stepover (EM6.35), hair over moves only yTop", () => {
    // so=2.54, h=20.32: grid 5.08..15.24 in band, boundary
    // 3.175 / 17.145; the k=8 grid line clamps to y1=20.32 and
    // is inset-gated. Hair over: same 7 lines.
    expect(facingLineYs([0, 0, 60, 20.32], [0, 20.32], 3.175, 2.54))
      .toEqual([3.175, 5.08, 7.62, 10.16, 12.7, 15.24, 17.145]);
    const hair = facingLineYs(
      [0, 0, 60, 20.32 + 1e-9], [0, 20.32 + 1e-9], 3.175, 2.54);
    expect(hair.length).toBe(7);
    expect(hair[6]).toBeCloseTo(17.145, 8);
  });

  test("grid line crossing yTop by a hair: candidate == flown", () => {
    for (const dia of [12.7, 6.35]) {
      const toolR = dia / 2;
      const so = dia * 0.4;
      for (const d of [-0.011, -0.001, 0, 0.001, 0.009, 0.011]) {
        const h = 6 * so + toolR + d;
        const cand = facingLineYs([0, 0, 60, h], [0, h], toolR, so);
        expect(cand.length).toBe(flownCount(rect(0, h), toolR, so));
      }
    }
  });

  test("L-shape edge_ys insets in band: candidate == flown", () => {
    const dia = 6.35, toolR = dia / 2, so = dia * 0.4, H = 8 * so;
    for (const ey of [2 * toolR, 9.1, 12.7, H - 2 * toolR]) {
      const pts: Pt[] = [[0, 0], [60, 0], [60, ey], [30, ey], [30, H], [0, H]];
      const cand = facingLineYs([0, 0, 60, H], [0, ey, H], toolR, so);
      expect(cand.length).toBe(flownCount(pts, toolR, so));
    }
  });

  test("edge inset outside band: empty candidate characterised (not nGrid)", () => {
    // ey=6.85 < 2*toolR: ey-toolR=0.5 < yBot=6.35 counted by
    // candidate, no flown runs. Known empty-candidate class;
    // entry pricing is flown-based when outlines ship.
    const pts: Pt[] = [[0, 0], [60, 0], [60, 6.85], [30, 6.85], [30, 40.64], [0, 40.64]];
    expect(facingLineYs([0, 0, 60, 40.64], [0, 6.85, 40.64], 6.35, 5.08).length)
      .toBe(9);
    expect(flownCount(pts, 6.35, 5.08)).toBe(8);
  });

  test("estFacing seconds continuous across h = k*stepover", () => {
    const tool = makeEndmill(12.7, st); // so 5.08
    const secs = (h: number) => estFacing({
      layer: "FACING", operation: "facing", part: "P01",
      start_depth: 0, cut_depth: 3,
      est: {
        area_mm2: 60 * 8 * 5.08, perimeter_mm: 2 * (60 + 8 * 5.08),
        depth_mm: 3, bbox_mm: [0, 0, 60, h], loop_count: 1,
        edge_ys_mm: [0, h], contour_sharp: 8,
      },
    } as PlanInputLayer, tool, st);
    const exact = secs(8 * 5.08);
    // v426facingabovebandmeanrun: exact replicated flown
    // rect price (= outlines), was meanRun 24.97200449584899.
    expect(exact).toBeCloseTo(25.265578385416667, 9);
    // A phantom line would add entry + cut, ~2.8 s. Hair over
    // moves the price by <1e-6 s (continuous terms only).
    expect(Math.abs(secs(8 * 5.08 + 1e-9) - exact)).toBeLessThan(1e-6);
    expect(Math.abs(secs(8 * 5.08 - 1e-9) - exact)).toBeLessThan(1e-6);
  });
});

describe("facingLineYs hostile toolR/stepover (RED on base)", () => {
  const bbox: [number, number, number, number] = [0, 0, 60, 40];
  test("NaN toolR invents no lines", () => {
    expect(facingLineYs(bbox, [0, 40], NaN, 2.54)).toEqual([]);
  });
  test("negative toolR invents no lines (base: 21, incl. outside bbox)", () => {
    expect(facingLineYs(bbox, [0, 40], -1, 2.54)).toEqual([]);
  });
  test("infinite toolR invents no lines", () => {
    expect(facingLineYs(bbox, [0, 40], Infinity, 2.54)).toEqual([]);
  });
  test("NaN stepover invents no lines (base: boundary pair)", () => {
    expect(facingLineYs(bbox, [0, 40], 3.175, NaN)).toEqual([]);
  });
  test("infinite stepover invents no lines", () => {
    expect(facingLineYs(bbox, [0, 40], 3.175, Infinity)).toEqual([]);
  });
  test("negative stepover invents no lines", () => {
    expect(facingLineYs(bbox, [0, 40], 3.175, -2.54)).toEqual([]);
  });
  // M2 pins (hang on base, so not in the M1 RED set):
  test("zero stepover returns, invents no lines", () => {
    expect(facingLineYs(bbox, [0, 40], 3.175, 0)).toEqual([]);
  });
  test("tiny positive stepover returns, invents no lines", () => {
    expect(facingLineYs(bbox, [0, 40], 3.175, 1e-9)).toEqual([]);
  });
  test("legit boundary ratio still prices lines (h=10000, so=0.1 cap edge)", () => {
    // Ratio exactly 100000 is the largest legit clamped call;
    // a smaller height at the clamp stepover is untouched.
    expect(facingLineYs([0, 0, 60, 40], [0, 40], 3.175, 0.1).length)
      .toBeGreaterThan(0);
  });
  test("facingFlownLineCount hostile tool/stepover is null, never hangs", () => {
    const est = {
      facing_outlines_mm: [[[0, 0, 0, 60, 0], [0, 60, 0, 60, 40],
        [0, 60, 40, 0, 40], [0, 0, 40, 0, 0]]],
    } as PlanInputLayer["est"];
    expect(facingFlownLineCount(est, 3.175, 2.54)).toBeGreaterThan(0);
    expect(facingFlownLineCount(est, 3.175, 0)).toBeNull();
    expect(facingFlownLineCount(est, 3.175, 1e-9)).toBeNull();
    expect(facingFlownLineCount(est, NaN, 2.54)).toBeNull();
    expect(facingFlownLineCount(est, -1, 2.54)).toBeNull();
  });
});
