// Island contour Steiner form: exact convex, approximate
// concave (filledisland §4.2, v426islandsteinerconcave).
//
// Every estimator site priced the island contour
// perim + 2*pi*d (Steiner): estPocketIsland (d = toolR +
// allowance) and estFinish (d = toolR, main + attributed
// paths). The generator flies offsetLoop(island, +d) — round
// joins at convex corners, miter trim at concave — so the
// flown length is perim + F*d with F < 2*pi at concave
// corners, and when a notch is narrower than 2d offsetLoop
// returns null and the generator skips the contour whole
// (island_too_small) while the estimator priced it full.
//
// Measured §0 (battery_v426islandsteinerconcave_2026-12-10.log,
// probe ~/workspace/tmp-scratch/v426islandsteinerconcave/
// probe.ts, EM6.35 d = 3.175, offsetLoop flown): L bite20
// flown 178.586 vs Steiner 179.949 (F 5.854); U notch20
// 257.224 vs 259.949 (F 5.425); plus 254.498 vs 259.949
// (F 4.566); comb 371.773 vs 379.949 (F 3.708); rect/bite-r5
// Steiner exact (F capped 2*pi). U notch4 (< 2d): offsetLoop
// null at d >= 2.1 — no contour flown at all.
//
// The fix: the classifier emits per-island contour_factor
// (F, capped 2*pi) and contour_max_mm (smallest proven-null
// outward offset, collapse_mm convention mirrored); the
// estimator prices perim + F*d and prices nothing (no entry)
// at d >= contour_max_mm. Absent/degenerate fields keep the
// Steiner price exactly (stored records).
//
// Run: bun test lib/pipeline/island_contour_concave.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFinish,
  estPocket,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { islandContourFields } from "./classify.ts";
import type { ClassSeg, Pt } from "../geometry/index.ts";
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
st._part_z_top = {};
const tool = makeEndmill(6.35, st); // feed 30, plunge 10, R 3.175

// U-notch island, perim 240 (60x40, notch20x20): flown
// contour 257.224 = 240 + 5.425*3.175 at classifier rounding.
function island(extra: Record<string, number> = {}) {
  return {
    perim_mm: 240,
    bbox_mm: [0, 0, 60, 40] as [number, number, number, number],
    start_mm: [60, 20] as [number, number],
    outward_mm: [1, 0] as [number, number],
    ...extra,
  };
}
function pocket(est: PlanInputLayer["est"]): PlanInputLayer {
  return {
    layer: "POCKET_D8.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 8,
    est,
  };
}
const BASE = { perimeter_mm: 240, depth_mm: 8, loop_count: 1 };
// Island finish increment: contour helical + flat at feed 30,
// plunge 5/10, inter-contour rapid 23/50.
const incr = (L: number) => (L + Math.hypot(L, 8)) / 30 + 0.5 + 0.46;
function finishIncr(extra: Record<string, number> = {}): number {
  const withIsl = pocket({ ...BASE, island_count: 1, islands: [island(extra)] });
  return estFinish(withIsl, tool, st) - estFinish(pocket({ ...BASE }), tool, st);
}

describe("estFinish island contour: concave factor, not Steiner", () => {
  test("U-notch island (F 5.425): incr 18.112 s, not Steiner 18.294", () => {
    expect(finishIncr({ contour_factor: 5.425 })).toBeCloseTo(incr(257.224375), 3);
    expect(finishIncr({ contour_factor: 5.425 })).toBeCloseTo(18.112, 3);
  });

  test("plus island (F 4.566): incr 17.931 s", () => {
    expect(finishIncr({ contour_factor: 4.566 })).toBeCloseTo(incr(254.49705), 3);
    expect(finishIncr({ contour_factor: 4.566 })).toBeCloseTo(17.931, 3);
  });

  test("vanished contour (notch < 2d): incr 0, no entry priced", () => {
    // contour_max_mm 2.001 (notch4 threshold) < toolR: the
    // generator skips the contour; base priced 18.294 phantom.
    expect(finishIncr({ contour_factor: 5.425, contour_max_mm: 2.001 })).toBeCloseTo(0, 6);
  });

  test("contour_max above toolR prices the factor contour", () => {
    expect(finishIncr({ contour_factor: 5.425, contour_max_mm: 3.2 }))
      .toBeCloseTo(incr(257.224375), 3);
  });

  test("controls: absent fields / cap / degenerate keep Steiner", () => {
    const steiner = incr(240 + 2 * Math.PI * 3.175);
    expect(finishIncr()).toBeCloseTo(steiner, 3); // stored record
    expect(finishIncr({ contour_factor: 99 })).toBeCloseTo(steiner, 3); // capped 2*pi
    expect(finishIncr({ contour_factor: -1e15 })).toBeCloseTo(steiner, 3); // degenerate
    expect(finishIncr({ contour_max_mm: 9999 })).toBeCloseTo(steiner, 3); // never vanishes
  });
});

describe("estPocketIsland contour: same factor form", () => {
  // Annulus fixture (island_branch.test.ts): island contour
  // entry ramp+flat, drop 1.5, 1 level, allowance 0.
  function annulus(extra: Record<string, number> = {}): PlanInputLayer {
    return {
      layer: "P01_P01__POCKET_D1.50",
      part: "P01_P01",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 1.5,
      est: {
        area_mm2: 1587,
        perimeter_mm: 144.513,
        min_width_mm: 5.03,
        depth_mm: 1.5,
        corner_angles_deg: [],
        corner_radius_mm: 23,
        bbox_mm: [26.35, 26.35, 72.35, 72.35],
        shrink: 6.431,
        loop_count: 1,
        notches: [],
        island_count: 1,
        islands: [{
          perim_mm: 112.909,
          bbox_mm: [31.38, 31.38, 67.32, 67.32],
          start_mm: [67.32, 49.35],
          outward_mm: [1, 0],
          ...extra,
        }],
        start_mm: [72.35, 49.35],
        winding_ccw: true,
        child_outers: [{
          bbox_mm: [34.35, 34.35, 64.35, 64.35],
          perimeter_mm: 94.248,
          shrink: 6.431,
          start_mm: [64.35, 49.35],
        }],
      },
    };
  }
  const st2 = toolplanSettings(CFG);
  st2._part_z_top = { P01_P01: 9.5, P02_P02: 8 };
  const price = (extra: Record<string, number> = {}) =>
    estPocket(annulus(extra), makeEndmill(6.35, st2), st2, null, 0.0, 0.66);

  test("factor island: 30.034 s, not Steiner 30.216", () => {
    // Contour 132.858 -> 130.133; feed delta
    // ((Ls+hypot(Ls,1.5)) - (Lf+hypot(Lf,1.5)))/30 = 0.182.
    expect(price()).toBeCloseTo(29.909, 3); // contour at wallOff (v428estimatorisland)
    expect(price({ contour_factor: 5.425 })).toBeCloseTo(29.766, 3);
  });

  test("vanished island contour: entry dropped, price falls", () => {
    const v = price({ contour_max_mm: 2.001 });
    // Whole contour entry (feed ~8.86 + plunge/rapid/horiz)
    // leaves; the rings/child entries stand.
    expect(v).toBeLessThan(price() - 8);
    expect(v).toBeGreaterThan(15);
  });
});

describe("classifier islandContourFields emission", () => {
  const loop = (pts: [number, number][]): ClassSeg[] =>
    pts.map((p, i) => ({
      kind: "line" as const,
      p1: { x: p[0], y: p[1] },
      p2: { x: pts[(i + 1) % pts.length]![0], y: pts[(i + 1) % pts.length]![1] },
    }));
  const poly = (pts: [number, number][]): Pt[] => pts.map(([x, y]) => ({ x, y }));
  const fields = (pts: [number, number][]) => islandContourFields(loop(pts), poly(pts));

  test("convex rect / circle: factor 6.283 (Steiner), never vanishes", () => {
    expect(fields([[0, 0], [20, 0], [20, 20], [0, 20]]))
      .toEqual({ contour_factor: 6.283, contour_max_mm: 9999 });
    expect(islandContourFields(
      [{ kind: "circle", c: { x: 10, y: 10 }, r: 10 }],
      poly([[20, 10], [10, 20], [0, 10], [10, 0]]),
    )).toEqual({ contour_factor: 6.283, contour_max_mm: 9999 });
  });

  test("concave L / plus: factor below 2*pi, no pinch", () => {
    expect(fields([[0, 0], [40, 0], [40, 40], [20, 40], [20, 20], [0, 20]]))
      .toEqual({ contour_factor: 5.854, contour_max_mm: 9999, short_segments: [20, 20] });
    expect(fields([[20, 0], [40, 0], [40, 20], [60, 20], [60, 40], [40, 40],
      [40, 60], [20, 60], [20, 40], [0, 40], [0, 20], [20, 20]]))
      .toEqual({ contour_factor: 4.566, contour_max_mm: 9999, short_segments: [20, 20, 20, 20, 20, 20, 20, 20] });
  });

  test("U-notch: vanish offset is half the notch width", () => {
    // Notch20 forms up to d = 10, notch4 up to d = 2 (probe
    // sweep); emitted smallest proven-null, ceil 3 dp.
    expect(fields([[0, 0], [60, 0], [60, 40], [40, 40], [40, 20], [20, 20], [20, 40], [0, 40]]))
      .toEqual({ contour_factor: 5.425, contour_max_mm: 10.001, short_segments: [20, 20] });
    expect(fields([[0, 0], [60, 0], [60, 40], [32, 40], [32, 20], [28, 20], [28, 40], [0, 40]]))
      .toEqual({ contour_factor: 5.425, contour_max_mm: 2.001, short_segments: [20, 20] });
  });
});
