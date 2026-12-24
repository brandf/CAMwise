// V4.24 slice 5: the kept/cap cut model, re-derived against
// V4's generator — measurement first, port only what the
// evidence supports.
//
// - The kept-ring sum is NOT ported: V4's generator traverses
//   every ring (no finding-13 drop was ever ported), and the
//   motion cut tracks the FULL ring sum on every layer, never
//   the kept sum (kookabus D33.00: kept 132.04 s vs motion cut
//   210.13 s; full 193.83 s).
// - The ring-cap IS ported: cutT = min(mrrT, fullT) under
//   V3's guards, plus the inter-ring feed term outside the min.
// - The MRR prices WHOLE levels (V3 gap-check fix): a pocket
//   1.5 mm deep with a 3.0 mm stepdown runs one full level,
//   not half a level.
//
// Run: bun test lib/pipeline/kept_cap.test.ts (pure, no kernel).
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

describe("ring-cap (V4.24 slice 5)", () => {
  // Kookabus P03_P03__POCKET_D33.00 as classified — a 6x5.6
  // slot, area 33.483, perim 23.2, shrink 8, depth 33 in 42
  // passes, EM1.59 (feed 8, plunge 2.67, stepdown 0.794,
  // stepover 0.635), loop_count 1. Else branch (slot_r
  // 0.515): cut min(276.83, 193.93) = 193.93 + feed 14.14 +
  // plunges/rapids/tail. Base (MRR cut) was 631.7 s; the
  // motion cut is 210.13 s and the motion total 569.62 s.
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

  test("D33.00 prices the full ring sum, not the MRR and not the kept sum", () => {
    const st = settingsWithTops({ P01_P01: 21.8, P02_P02: 11.9, P03_P03: 100 });
    const got = estPocket(d33Layer(), makeEndmill(1.5875, st), st);
    // V4.24 D33.00: the ring-0 ramp term (+0.098) moved this pin
    // from 565.72 — the generator ramps ring 0 once per level in
    // 3D, so the ring sum prices its ramp length, not its XY
    // length. The motion cut (210.13 s) comparison stays inside
    // ±2 (was -0.05, now +0.05).
    expect(got).toBeCloseTo(565.81, 2);
    // The kept-sum price would be 503.83 s (kept 132.04 +
    // feed + plunges/rapids/tail); the MRR price is 631.7 s.
    // The full-ring-sum price sits 60+ s above kept and 60+
    // s below MRR — this pin discriminates all three.
    expect(got).toBeGreaterThan(560);
    expect(got).toBeLessThan(570);
  });

  // Kookabus P03_P03__POCKET_D61.40 as classified — a 3x4.6
  // slot, area 13.752, perim 15.2, shrink 8, depth 61.4 in
  // 78 passes, EM1.59, loop_count 1. Else branch (slot_r
  // 0.603): cut min(209.34, 123.05) = 123.05 + feed 8.76.
  // Base was 1307.8 s (the +76.2 total residual — its est
  // plunges+rapids 1097.35 s vs motion 1097.99 s agree to
  // 0.6 s, so the whole residual was the MRR cut over-price).
  function d6140Layer(): PlanInputLayer {
    return {
      layer: "P03_P03__POCKET_D61.40",
      part: "P03_P03",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 61.4,
      est: {
        area_mm2: 13.752,
        perimeter_mm: 15.2,
        min_width_mm: 3,
        depth_mm: 61.4,
        corner_angles_deg: [90, 90, 90, 90],
        corner_radius_mm: 0,
        bbox_mm: [360.388, 42.7, 363.388, 47.3],
        shrink: 8,
        loop_count: 1,
        notches: [],
      },
    };
  }

  test("D61.40 ring-cap pin", () => {
    const st = settingsWithTops({ P01_P01: 21.8, P02_P02: 11.9, P03_P03: 100 });
    const got = estPocket(d6140Layer(), makeEndmill(1.5875, st), st);
    // V4.24 D33.00: the ring-0 ramp term (+0.347) moved this pin
    // from 1230.30 (same mechanism as D33.00 above).
    // v426ramphoriz: partial last level drop 0.262, not 0.794
    // (-0.004) — 1230.65 -> 1230.64, measured.
    expect(got).toBeCloseTo(1230.64, 2);
  });

  // Real-container P02_P02__POCKET_D1.50 as classified — a
  // Ø36 circle, area 972, perim 113.097, shrink 6.283 (V4.24
  // slice 6: exact 2*pi for the fully-curved loop; was
  // 6.431), depth 1.5 in 1 pass, EM6.35, loop_count 1. Else
  // branch: the whole-level MRR is 12.76 s (1 full level, not
  // 0.5), so the cap binds at fullT 10.65 s: cut 10.65 + feed
  // 0.42 + plunges/rapids/tail. Base (fractional MRR) was
  // 10.5 s against motion total 16.59 s. The slice-6 move
  // (+0.30) decomposes exactly: fullT +0.2819 and the ring0
  // tail +0.0157.
  function d150Layer(): PlanInputLayer {
    return {
      layer: "P02_P02__POCKET_D1.50",
      part: "P02_P02",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 1.5,
      est: {
        area_mm2: 972,
        perimeter_mm: 113.097,
        min_width_mm: 36,
        depth_mm: 1.5,
        corner_angles_deg: [],
        corner_radius_mm: 18,
        bbox_mm: [95.05, 31.35, 131.05, 67.35],
        shrink: 6.283,
        loop_count: 1,
        notches: [],
      },
    };
  }

  test("whole-level MRR: a 1.5 mm pocket prices one full level", () => {
    const st = settingsWithTops({ P01_P01: 9.5, P02_P02: 8 });
    const got = estPocket(d150Layer(), makeEndmill(6.35, st), st);
    expect(got).toBeCloseTo(15.19, 2);
    // The fractional-level price was 10.5 s — half a level
    // for a pocket the generator cuts in one full level.
    expect(got).toBeGreaterThan(14);
  });

  // Real-container P02_P02__POCKET_D5.00_START1.50 as
  // classified — a Ø30 circle, area 675, perim 94.248,
  // shrink 6.283 (V4.24 slice 6: exact 2*pi; was 6.431),
  // depth 3.5 in 2 passes, EM6.35. The whole-level MRR is
  // 17.72 s (2 levels, not 1.167), so the cap binds at fullT
  // 14.13 s: cut 14.13 + feed 0.68. Base was 15.2 s against
  // motion total 20.15 s. The slice-6 move (+0.42)
  // decomposes exactly: fullT +0.4100 and the ring0 tail
  // +0.0157.
  function d500Layer(): PlanInputLayer {
    return {
      layer: "P02_P02__POCKET_D5.00_START1.50",
      part: "P02_P02",
      operation: "pocket",
      start_depth: 1.5,
      cut_depth: 3.5,
      est: {
        area_mm2: 675,
        perimeter_mm: 94.248,
        min_width_mm: 30,
        depth_mm: 3.5,
        corner_angles_deg: [],
        corner_radius_mm: 15,
        bbox_mm: [98.05, 34.35, 128.05, 64.35],
        shrink: 6.283,
        loop_count: 1,
        notches: [],
      },
    };
  }

  test("D5.00_START1.50 ring-cap + whole-level MRR pin", () => {
    const st = settingsWithTops({ P01_P01: 9.5, P02_P02: 8 });
    const got = estPocket(d500Layer(), makeEndmill(6.35, st), st);
    // V4.24 D33.00: the ring-0 ramp term (+0.004) moved this pin
    // from 19.67 (same mechanism as D33.00 above; the old pin was
    // already 0.0045 from the true 19.6745, inside its tolerance).
    expect(got).toBeCloseTo(19.68, 2);
  });
});
