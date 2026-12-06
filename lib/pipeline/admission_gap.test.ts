// V4.24 slice 9: admission-gap pricing — a level that cuts
// nothing prices nothing (V4.24 follow-up (3)).
//
// The planner admits a tool for pockets the generator cannot
// ring, so entries were charged for pockets with no moves.
// Live instance: kookabus P03 POCKET_D49.00_START33.00 —
// 21 levels, zero moves, motion 0, est 107.7 s (cut already
// zeroed by slice 5's ring cap; the rest is plunges + rapids).
//
// The guard mirrors the generator's ring-fit predicate
// (buildPocket: wallOff = toolR + allowance - overcut - 0.01
// when overcut > 0; pocketRings returns no rings when the
// k=0 offset vanishes). The estimator tests the ring-0
// length, perim - shrink * genWallOff <= 0, with the
// GENERATOR's wall offset — the overcut matters: a pocket
// that fits only via the overcut must keep its price.
//
// Run: bun test lib/pipeline/admission_gap.test.ts (pure, no kernel).
import { describe, test, expect } from "bun:test";
import {
  estPocket,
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

function settingsWithTops(tops: Record<string, number>) {
  const st = toolplanSettings(CFG);
  st._part_z_top = tops;
  return st;
}

describe("admission gap (V4.24 slice 9)", () => {
  // Kookabus P03_P03__POCKET_D49.00_START33.00 as classified —
  // a 1.5 x 1.5 right triangle (legs 1.5, area 1.125, perim
  // 5.121, shrink 11.657, inradius 0.44), depth 16 in 21
  // passes, EM1.59 (feed 8, plunge 2.67, stepdown 0.794,
  // stepover 0.635), loop_count 1, overcut 0.044/side.
  // The generator emits 21 empty entries (tool_too_large:
  // no ring fits at wall offset 0.740 mm) and zero moves.
  // Base est is 107.7 s: cut 0 (ring cap), plunges 101.78,
  // rapids 5.95 — all charged for levels that cut nothing.
  function d49Layer(): PlanInputLayer {
    return {
      layer: "P03_P03__POCKET_D49.00_START33.00",
      part: "P03_P03",
      operation: "pocket",
      start_depth: 33,
      cut_depth: 16,
      est: {
        area_mm2: 1.125,
        perimeter_mm: 5.121,
        min_width_mm: 1.5,
        depth_mm: 16,
        corner_angles_deg: [90, 45, 45],
        corner_radius_mm: 0,
        bbox_mm: [364.588, 46.9, 366.088, 48.4],
        shrink: 11.657,
        loop_count: 1,
        notches: [],
      },
    };
  }

  test("D49.00 prices zero: no ring fits, so no plunge/rapid/cut is charged", () => {
    const st = settingsWithTops({ P01_P01: 21.8, P02_P02: 11.9, P03_P03: 100 });
    const tool = makeEndmill(1.5875, st);
    // With the plan's overcut (wallOff 0.740): ring0 length
    // 5.121 - 11.657 * 0.740 < 0, no ring fits.
    expect(estPocket(d49Layer(), tool, st, null, 0, 0.044)).toBe(0);
    // Without the overcut (wallOff 0.794): still no ring.
    expect(estPocket(d49Layer(), tool, st, null, 0, 0)).toBe(0);
  });

  // Kookabus P03_P03__POCKET_D33.00 as classified (slice-5
  // pin, shrink 8 — a slot, untouched by the slice-6 shrink
  // change): cut min(273.94, 193.83) = 193.83 + feed + plunges
  // /rapids/tail = 565.72 s. The guard must not fire on a
  // pocket the generator cuts.
  function d33Layer(): PlanInputLayer {
    return {
      layer: "P03_P03__POCKET_D33.00",
      part: "P03_P03",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 33.0,
      est: {
        area_mm2: 33.483,
        perimeter_mm: 23.2,
        min_width_mm: 5.6,
        depth_mm: 33,
        corner_angles_deg: [90, 90, 90, 90],
        corner_radius_mm: 0,
        bbox_mm: [363.388, 42.3, 369.388, 47.9],
        shrink: 8,
        loop_count: 1,
        notches: [],
      },
    };
  }

  test("control: a pocket the generator cuts keeps its price", () => {
    const st = settingsWithTops({ P01_P01: 21.8, P02_P02: 11.9, P03_P03: 100 });
    expect(estPocket(d33Layer(), makeEndmill(1.5875, st), st)).toBeCloseTo(565.72, 2);
  });

  // A 1.55 x 1.55 square pocket (perim 6.2, shrink 8) with
  // EM1.59: it fits ONLY via the overcut. pickPocketTool
  // would admit overcut (1.5875 - 1.55) / 2 = 0.019/side, so
  // the generator's wall offset is 0.794 - 0.019 - 0.01 =
  // 0.765 and ring0 length 6.2 - 8 * 0.765 = 0.08 > 0 — the
  // generator cuts a tiny ring. A guard that ignored the
  // overcut would see 6.2 - 8 * 0.794 < 0 and wrongly zero it.
  function tightSquareLayer(): PlanInputLayer {
    return {
      layer: "TIGHT_SQUARE",
      part: "P01_P01",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 1.6,
      est: {
        area_mm2: 2.4025,
        perimeter_mm: 6.2,
        min_width_mm: 1.55,
        depth_mm: 1.6,
        corner_angles_deg: [90, 90, 90, 90],
        corner_radius_mm: 0,
        bbox_mm: [0, 0, 1.55, 1.55],
        shrink: 8,
        loop_count: 1,
        notches: [],
      },
    };
  }

  test("control: a pocket that fits only via the overcut keeps its price", () => {
    const st = settingsWithTops({ P01_P01: 21.8, P02_P02: 11.9, P03_P03: 100 });
    const tool = makeEndmill(1.5875, st);
    // With the overcut the ring fits: price > 0.
    expect(estPocket(tightSquareLayer(), tool, st, null, 0, 0.019)).toBeGreaterThan(0);
    // Without it the same pocket fits nothing: price 0.
    expect(estPocket(tightSquareLayer(), tool, st, null, 0, 0)).toBe(0);
  });
});
