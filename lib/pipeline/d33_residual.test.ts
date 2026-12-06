// V4.24 D33.00 plunges+rapids residual — the filed slice-5 residual,
// re-measured on the current tree (slice 11 re-ranked kookabus and
// D33.00 changed character: EM1.59/42 passes/est 565.7 -> EM6.35/
// 11 passes/est 27.3).
//
// Measurement (§1 of the battery log): the plunges are EXACT (22.000 vs
// 22.000) and the rapids gap (-1.683) is entirely the level-0 entry
// rapid — E3's domain, filed not fixed. The live mechanism is the CUT
// (-1.176), in two parts:
//   (a1) overcut-blind ring lengths: the plan prices D33.00 with
//   overcut 0.375, so the generator's wall offset is 2.79 and its ring
//   is the 0.42 x 0.02 mm sliver (0.88 mm perimeter), while the
//   estimator's else-branch ring lengths use toolR + allowance = 3.175
//   and clamp to 0 — 0.352 s.
//   (a2) the ring-0 ramp is 3D: the generator ramps ring 0 once per
//   level from prevZ to levelZ (3.126 mm/level), the estimator prices
//   its XY length — 0.823 s.
// Expected fixed price: 22 (plunge) + 5.26 (rapid) + 1.146 (cut) +
// 0.029 (tail) = 28.44 s; motion total 30.118 s, so the total gap
// goes -2.818 -> -1.68 (inside ±2; the -1.68 remainder is the E3
// entry rapid).
//
// Run: bun test lib/pipeline/d33_residual.test.ts (pure, no kernel).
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

describe("D33.00 residual (V4.24 slice D33)", () => {
  // Kookabus P03_P03__POCKET_D33.00 as classified on the current
  // tree — a 6x5.6 mm rectangular pocket, 33 mm deep, area 33.483,
  // perim 23.2, shrink 8, depth 33 in 11 passes, EM6.35 (feed 30,
  // plunge 10, stepdown 3, stepover 2.54), loop_count 1. Else branch
  // (slot_r 0.515). The plan carries overcut 0.375 ("overcuts walls
  // by 0.38 mm/side (pocket 5.60 mm wide, End Mill 1/4in) — avoids
  // a tool change"), so the generator's wall offset is 2.79 and its
  // ring is the 0.42 x 0.02 mm sliver.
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
        bbox_mm: [342.75, 35.95, 348.75, 41.55],
        shrink: 8,
        loop_count: 1,
        notches: [],
      },
    };
  }

  test("D33.00 prices the overcut-aware ring + the ring-0 ramp", () => {
    const st = settingsWithTops({ P01_P01: 21.8, P02_P02: 11.9, P03_P03: 100 });
    // The planner's call shape: area, allowance, overcutMm.
    const got = estPocket(d33Layer(), makeEndmill(6.35, st), st, 33.483, 0, 0.375);
    expect(got).toBeCloseTo(28.44, 2);
    // The base price is 27.26 (cut 0, tail 0); the fixed price sits
    // ~1.18 s above it (cut 1.146 + tail 0.029). Motion total is
    // 30.118 s, so the total gap goes -2.818 -> -1.68.
    expect(got).toBeGreaterThan(28);
    expect(got).toBeLessThan(29);
  });

  test("control: without the overcut the pocket prices 0 (no-ring guard)", () => {
    const st = settingsWithTops({ P01_P01: 21.8, P02_P02: 11.9, P03_P03: 100 });
    // wallOff 3.175 empties both dimensions of the 6x5.6 rect, so
    // the generator emits no ring and the slice-9 guard returns 0.
    const got = estPocket(d33Layer(), makeEndmill(6.35, st), st, 33.483, 0, 0);
    expect(got).toBe(0);
  });
});
