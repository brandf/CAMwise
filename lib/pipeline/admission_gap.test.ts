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
  adaptive_clearing: false, // v428fullpasspinsweep: conventional-model pins; adaptive default-ON reprices morph pockets x1.1/chip-factor (fullpass_pin_sweep.test.ts)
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
  // change): cut min(276.83, 193.93) = 193.93 + feed + plunges
  // /rapids/tail = 565.81 s (565.72 before the V4.24 D33.00
  // ring-0 ramp term; kept_cap pins the same call). The guard
  // must not fire on a pocket the generator cuts.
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
    // Decomposition (EM1.59: feed 8, plunge 2.67, stepdown
    // 0.794, stepover 0.635, gap 5, 42 passes, 4 rings of XY
    // length 16.85/11.77/6.69/1.61, span 2.694077):
    //   cut     = (41*hypot(16.85,0.794)
    //              + hypot(16.85,0.446)   (partial last level)
    //              + (11.77+6.69+1.61)*42)/8 = 193.926559438
    //   feed    = 2.694077*42/8              =  14.143903391
    //   plunges = sum_li (5+li*0.794)/2.67   = 334.694382022
    //   rapids  = sum_li (5+levelDepth)/50
    //             + 10/50 + 41*2.694077/50   =  20.941823006
    //   tail    = 16.85/8                    =   2.10625
    //   total                                = 565.812917857
    // V4.24 D33.00 (d9bf518) moved this pin from 565.72:
    // ring 0 is traversed once per level as a 3D ramp, so
    // the cut prices hypot(16.85, 0.794) for ring 0, not
    // its XY length — delta (hypot(16.85,0.794)-16.85)*42/8
    // = 0.098158864, all in the cut. feed/plunges/rapids/
    // tail unchanged (overcut 0 here, so the overcut-aware
    // half of d9bf518 does not bite). d9bf518 re-pinned
    // kept_cap's copy of this call (565.81) and missed this
    // one; adjudication in battery_v426admissionpin §0:
    // estimator correct (the generator's
    // contourMoves(prevZ, levelZ) ramp, toolpaths.ts
    // buildPocket), pin stale.
    const st = settingsWithTops({ P01_P01: 21.8, P02_P02: 11.9, P03_P03: 100 });
    const got = estPocket(d33Layer(), makeEndmill(1.5875, st), st);
    const cut = 193.926559438; // v426ramphoriz: last-level drop 0.446, not 0.794
    const feed = 14.143903391;
    const plunges = 334.694382022;
    const rapids = 20.941823006;
    const tail = 2.10625;
    expect(got).toBeCloseTo(cut + feed + plunges + rapids + tail, 6);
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

  // A long thin trapezoid (0,0)-(20,0)-(19,0.9)-(0,1) — V4.24
  // inradius slice, M1. Non-rectangular (area 18.5 < 0.99 x bbox
  // 20), no parallel pair, so min_width is the bbox min (1.0) and
  // the planner's width rules admit EM1.59. Measured first-hand:
  // perim 41.346, shrink 9.984, grid inradius 0.450 (true ~0.499 —
  // the grid underestimates by 0.049, inside the 0.071 bound);
  // the perim test reads 41.346 - 9.984*0.794 = 33.42 > 0, so the
  // slice-9 guard does NOT fire and the base prices 114.75 s
  // (with this file's three-part tops — the clearance gap is
  // 83.2 mm, P03_P03's top is 100; a single-part st gives 22.19 s
  // at gap 5.0 — either way > 0 while the generator cuts nothing).
  // The generator emits no ring: offsetLoop(d=-0.794) is null
  // (and d=-0.5 is null; the ring first forms at d=-0.45).
  // The inradius test (0.450 + 0.071 <= 0.794) must zero it.
  function trapLayer(): PlanInputLayer {
    return {
      layer: "TRAP_SKINNY",
      part: "P01_P01",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 1.6,
      est: {
        area_mm2: 18.5,
        perimeter_mm: 41.346,
        min_width_mm: 1.0,
        depth_mm: 1.6,
        corner_angles_deg: [90, 42, 138, 90],
        corner_radius_mm: 0,
        bbox_mm: [0, 0, 20, 1],
        shrink: 9.984,
        loop_count: 1,
        notches: [],
        inradius_mm: 0.45,
      },
    };
  }

  test("skinny trapezoid prices zero: inradius 0.45 <= wall offset 0.794, no ring forms", () => {
    const st = settingsWithTops({ P01_P01: 21.8, P02_P02: 11.9, P03_P03: 100 });
    expect(estPocket(trapLayer(), makeEndmill(1.5875, st), st)).toBe(0);
  });

  test("control: the same trapezoid with EM0.50 keeps its price (ring forms at wall offset 0.25)", () => {
    const st = settingsWithTops({ P01_P01: 21.8, P02_P02: 11.9, P03_P03: 100 });
    // inradius 0.45 + tolerance 0.071 = 0.521 > 0.25: the guard
    // must not fire — offsetLoop(d=-0.25) is non-null.
    expect(estPocket(trapLayer(), makeEndmill(0.5, st), st)).toBeGreaterThan(0);
  });
});
