// estFinish prices a finish the generator clips away
// (estfinishisland §4.2, v426finishclipprice).
//
// The generator's pocket finish entry skips a loop whole — wall
// contour AND its island contours, recorded
// finish_clipped_by_island — when the outermost finish ring is
// clipped by an island (wall-island gap < dia - 0.01). estFinish
// priced both contours unconditionally: the whole price phantom
// on a clipped loop.
//
// Measured §0 (battery_v426finishclipprice_2026-12-09.log, probes
// ~/workspace/tmp-scratch/v426finishclipprice/probe{,2,3}.ts,
// EM6.35 feed 30 plunge 10, depth 8, gap 5, stored/hand plan):
//   circles R30 / island R10 offset to gap 5: generator moves 0
//     + finish_clipped_by_island, flown 0; base est 18.694.
//   rects 60x60 / island 20x20 gap 5: moves 0, flown 0;
//     base est 23.269. Boundary exact: gap 6.34 flown,
//     gap 6.30 clipped (threshold dia - 0.01).
//   L-notch true gap 6 / bbox gap 14: clipped, est 28.601, and
//     LIVE-reachable (min_width folds the island bbox gap, so
//     finishVariant EM9.53 and bull-nose BR12.70 both price a
//     phantom 28.600) — the bbox model below cannot see a
//     reentrant wall; that residual needs a classifier true-gap
//     field (battery §4.1).
//
// Model: single-loop pocket, no child_outers, valid layer bbox
// with the island bbox inside it — bbox side gap g proves the
// clip when g < dia - 0.01 (true wall-island gap <= g: the ray
// from the island's extreme point toward its bbox side exits
// the pocket within g). A clipped single loop flies no moves,
// so the price is 0. Everything unprovable prices as today.
//
// Run: bun test lib/pipeline/est_finish_clip.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFinish,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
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
const tool = makeEndmill(6.35, st); // feed 30, plunge 10

function island(perim: number, bbox: [number, number, number, number]) {
  return {
    perim_mm: perim,
    bbox_mm: bbox,
    start_mm: [bbox[2], (bbox[1] + bbox[3]) / 2] as [number, number],
    outward_mm: [1, 0] as [number, number],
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

// Circles R30 / island R10 offset: island bbox right gap 5.
const CIRCLE_CLIP = {
  perimeter_mm: 188.496, depth_mm: 8, loop_count: 1,
  bbox_mm: [20, 20, 80, 80] as [number, number, number, number],
  island_count: 1, islands: [island(62.832, [55, 40, 75, 60])],
};
// Rects 60x60 / island 20x20, right gap variable.
const rectClip = (gap: number) => ({
  perimeter_mm: 240, depth_mm: 8, loop_count: 1,
  bbox_mm: [20, 20, 80, 80] as [number, number, number, number],
  island_count: 1, islands: [island(80, [60 - gap, 40, 80 - gap, 60])],
});

describe("estFinish: clipped-by-island finish prices zero", () => {
  test("circle island gap 5 < dia: est 0, generator flies 0", () => {
    // Base: 18.694 (outer + island contours, both skipped).
    expect(estFinish(pocket({ ...CIRCLE_CLIP }), tool, st)).toBe(0);
  });

  test("rect island gap 5: est 0", () => {
    // Base: 23.269.
    expect(estFinish(pocket(rectClip(5)), tool, st)).toBe(0);
  });

  test("boundary: gap 6.30 clipped, gap 6.34 flown at full price", () => {
    // Generator threshold dia - 0.01 = 6.34 (§0: 6.34 moves 30,
    // 6.30 moves 0). The flown price is the rect island price.
    expect(estFinish(pocket(rectClip(6.3)), tool, st)).toBe(0);
    expect(estFinish(pocket(rectClip(6.34)), tool, st)).toBeCloseTo(23.269, 3);
  });

  test("control gap 20: full island price, no clip leak", () => {
    const L = pocket({
      ...CIRCLE_CLIP, islands: [island(62.832, [40, 40, 60, 60])],
    });
    expect(estFinish(L, tool, st)).toBeCloseTo(18.694, 3);
  });

  test("smaller tool fits the gap: priced, not clipped", () => {
    // EM3.175 (feed 15.88, plunge 5.29): dia 3.175 < gap 5, the
    // generator flies both contours; base price stands.
    const small = makeEndmill(3.175, st);
    expect(estFinish(pocket({ ...CIRCLE_CLIP }), small, st)).toBeCloseTo(34.503, 3);
  });

  test("two islands, one proves the clip: est 0", () => {
    // The generator skips the loop and ALL its islands.
    const L = pocket({
      ...CIRCLE_CLIP, island_count: 2,
      islands: [island(31.416, [40, 40, 50, 50]), island(62.832, [55, 40, 75, 60])],
    });
    expect(estFinish(L, tool, st)).toBe(0);
  });

  test("multi-loop merged layer: priced as today (no attribution)", () => {
    // Hostile: one loop clipped, one clean — generator flies the
    // clean loop only (§0: nominal 12.203), but the merged est
    // cannot attribute the island to a loop, so zeroing would
    // under-price the flown loop. Residual battery §4.2.
    const L = pocket({
      perimeter_mm: 376.992, depth_mm: 8, loop_count: 2,
      bbox_mm: [20, 20, 200, 80], island_count: 1,
      islands: [island(62.832, [55, 40, 75, 60])],
    });
    expect(estFinish(L, tool, st)).toBeCloseTo(32.226, 3);
  });

  test("child_outers present: priced as today", () => {
    // The child loop's finish flies (unpriced, estfinishisland
    // §4.1) even when the main loop clips — zeroing the whole
    // entry would misprice it the other way.
    const L = pocket({
      ...CIRCLE_CLIP,
      child_outers: [{
        bbox_mm: [58, 43, 72, 57] as [number, number, number, number],
        perimeter_mm: 43.982, shrink: 6.283, start_mm: [72, 50] as [number, number],
      }],
    });
    expect(estFinish(L, tool, st)).toBeCloseTo(18.694, 3);
  });

  test("no layer bbox: clip unprovable, priced as today", () => {
    const { bbox_mm: _drop, ...noBbox } = CIRCLE_CLIP;
    expect(estFinish(pocket(noBbox), tool, st)).toBeCloseTo(18.694, 3);
  });

  test("degenerate / outside island bbox: priced as today", () => {
    // Hand-written nonsense must not zero a flown finish.
    for (const bbox of [
      [75, 40, 55, 60], // inverted
      [55, 40, 85, 60], // pokes outside the layer bbox
      [55, 40, Number.NaN, 60],
    ] as [number, number, number, number][]) {
      const L = pocket({ ...CIRCLE_CLIP, islands: [island(62.832, bbox)] });
      expect(estFinish(L, tool, st)).toBeCloseTo(18.694, 3);
    }
  });

  test("non-pocket layer never clips", () => {
    const L: PlanInputLayer = {
      layer: "PROFILE_THRU", operation: "profile", part: "P01",
      start_depth: 0, cut_depth: 8, est: { ...CIRCLE_CLIP },
    };
    expect(estFinish(L, tool, st)).toBeCloseTo(14.861, 3);
  });
});
