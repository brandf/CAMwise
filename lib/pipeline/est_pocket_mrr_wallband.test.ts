// v426bullmrrwallband (bullmrrpitch §4.2 residual): where the
// MRR term IS the cut term (pure-MRR records: no bbox/shrink
// ring model, multi-loop, island fail-safe) and the generator
// pitch cap binds (pitch < stepover: bull-nose / wide-stepover
// flat), area/pitch charges the wall band the rings do not
// tile. Measured fresh on base ce75833 (probe
// ~/workspace/tmp-scratch/v426bullmrrwallband/probe.ts,
// generator toolpathsEnvelope, depth 3, feed 30, plunge 10):
//   disc R40 bull rc2:   pure est 151.170, flown 134.330 (+16.840)
//   square 80 bull rc2:  pure est 192.240, flown 171.024 (+21.216)
//   disc flat-wide:      pure est 61.345,  flown 58.201 (+3.144)
//   square flat-wide:    pure est 77.872,  flown 74.087 (+3.785)
// The else-branch twins (bbox+shrink present) already price the
// traversal: disc bull 134.530, square bull 170.721 — the pure
// record differs only by missing bbox/shrink, and perim is
// present (bench census: 21/21 pocket layers carry
// perimeter_mm + shrink + bbox; 3 multi-loop; tools 32 endmill
// + 17 drill, pitch == stepover, so production is unmoved by a
// pitch<stepover scope).
//
// Form: midpoint Steiner tile. Ring lengths L(d) = perim -
// shrink*d at d = genWallOff + k*pitch sum (midpoint rule,
// exact for linear L) to A(genWallOff - pitch/2)/pitch where
// A(d) = area - perim*d + shrink/2*d^2 is the offset area.
// The naive A(genWallOff)/pitch under-prices by L(genWallOff)/2
// (disc bull cut 120.86 vs ring sum 124.75). Plus the else
// branch's inter-ring feed jogs, ring count from min_width
// (slot formula), jog length capped at 2*area/perim so a
// hostile min_width cannot invent travel. Scope guards, all
// byte-identical fallback to area/pitch: pitch == stepover
// (flat production, ball/V/T, absent/NaN/negative/rc>=R bull),
// slot branch and else ring-model cap (mrrT stays the bound
// there — tile would cap slot/cap records below traversal:
// slot tile cut 18.360 vs ring 18.92, cap tile negative),
// island_count > 0, multi-loop without shrink (merged Steiner
// undercounts), perim absent/hostile or tile area outside
// (0, area] (comb perim>>area). Single-loop absent shrink
// prices Steiner 2*pi, the tail's existing convention.
// Allowance area override: tile derives from full area/perim
// at genWallOff (which carries the allowance), not the
// caller's linear area - perim*allowance override.
//
// Run: bun test lib/pipeline/est_pocket_mrr_wallband.test.ts
import { describe, test, expect } from "bun:test";
import {
  estPocket,
  makeBullNosePlanTool,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { PlanTool, ToolplanConfig } from "../model/index.ts";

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

const st = toolplanSettings(CFG);
st._part_z_top = {};

function layer(est: Record<string, unknown>, depth = 3): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: {
      depth_mm: depth,
      corner_angles_deg: [],
      loop_count: 1,
      notches: [],
      ...est,
    },
  } as PlanInputLayer;
}

const DISC_PURE = {
  area_mm2: Math.PI * 1600,
  perimeter_mm: 2 * Math.PI * 40,
  min_width_mm: 80,
};
const DISC = { ...DISC_PURE, bbox_mm: [10, 10, 90, 90], shrink: 2 * Math.PI };
const SQUARE_PURE = { area_mm2: 6400, perimeter_mm: 320, min_width_mm: 80, shrink: 8 };
const SQUARE = { ...SQUARE_PURE, bbox_mm: [10, 10, 90, 90] };
const SLOT = {
  area_mm2: 1200,
  perimeter_mm: 224,
  min_width_mm: 12,
  bbox_mm: [0, 44, 100, 56],
  shrink: 8,
};
const CAP = {
  area_mm2: 2000,
  perimeter_mm: 2000,
  min_width_mm: 40,
  bbox_mm: [0, 0, 100, 40],
  shrink: 8,
};
const COMB_PURE = { area_mm2: 2000, perimeter_mm: 2000, min_width_mm: 40, shrink: 8 };

const flat = makeEndmill(6.35, st);
const bull2 = makeBullNosePlanTool(6.35, 2, st);
const flatWide = { ...flat, stepover_mm: 3.81 };
const est = (
  e: Record<string, unknown>,
  tool: PlanTool,
  depth = 3,
  area: number | null = null,
  allowance = 0,
) => estPocket(layer(e, depth), tool, st, area, allowance, 0);

describe("pure-MRR wall band: Steiner tile where pitch cap binds", () => {
  test("pure bull disc/square price the traversal, not the wall band", () => {
    // Flown 134.330 / 171.024; else twins 134.530 / 170.721.
    expect(est(DISC_PURE, bull2)).toBeCloseTo(134.532082167, 6);
    expect(est(SQUARE_PURE, bull2)).toBeCloseTo(170.724822695, 6);
  });

  test("pure flat-wide (pitch = toolR) tiles too", () => {
    expect(est(DISC_PURE, flatWide)).toBeCloseTo(58.403267792, 6);
    expect(est(SQUARE_PURE, flatWide)).toBeCloseTo(73.808267717, 6);
  });

  test("multi-level: tile + jogs + span on every pass (cross-shift)", () => {
    expect(est(DISC_PURE, bull2, 8)).toBeCloseTo(390.288026572, 6);
    // Repeat pricing is deterministic and does not mutate the record.
    const e = { ...DISC_PURE };
    const before = JSON.stringify(e);
    expect(est(e, bull2)).toBe(est(e, bull2));
    expect(JSON.stringify(e)).toBe(before);
  });

  test("multi-loop with shrink tiles (merged sums); without shrink falls back", () => {
    expect(est({ ...DISC, loop_count: 2 }, bull2)).toBeCloseTo(134.1779155, 6);
    expect(est({ ...DISC_PURE, loop_count: 2 }, bull2)).toBeCloseTo(152.029723319, 6);
  });

  test("allowance override: tile from full outline at genWallOff", () => {
    expect(est(DISC_PURE, bull2, 3, 4000, 0.5)).toBeCloseTo(131.07615498, 6);
  });

  test("no min_width: tile cut stands, no invented jogs", () => {
    const { min_width_mm: _mw, ...noMw } = DISC_PURE;
    expect(est(noMw, bull2)).toBeCloseTo(133.3179155, 6);
  });

  test("pitch == stepover byte-identical: flat, ball-wide, absent/NaN rc", () => {
    expect(est(DISC_PURE, flat)).toBeCloseTo(74.53781004, 6);
    expect(est(SQUARE_PURE, flat)).toBeCloseTo(94.669501, 6);
    expect(est(DISC_PURE, { ...flatWide, kind: "ball-nose" as const }))
      .toBeCloseTo(52.549410015, 6);
    const wide = { ...bull2, stepover_mm: 3.81 };
    const noRc: PlanTool = { ...wide };
    delete noRc.corner_radius_mm;
    for (const tool of [
      noRc,
      { ...wide, corner_radius_mm: Number.NaN },
      { ...wide, corner_radius_mm: -1 },
      { ...wide, corner_radius_mm: 3.175 },
    ]) {
      expect(est(DISC_PURE, tool)).toBeCloseTo(52.549410015, 6);
    }
  });

  test("cap branches unchanged: slot, else ring model, MRR-cap record", () => {
    expect(est(SLOT, bull2)).toBeCloseTo(26.479088577261326, 6);
    expect(est(DISC, bull2)).toBeCloseTo(134.52959719149834, 6);
    expect(est(SQUARE, bull2)).toBeCloseTo(170.7213424851034, 6);
    expect(est(CAP, bull2)).toBeCloseTo(123.96592198581561, 6);
    expect(est(CAP, flatWide)).toBeCloseTo(88.20654199475065, 6);
  });

  test("hostile/absent fields fall back to area/pitch, never invent", () => {
    // Comb: tile area negative.
    expect(est(COMB_PURE, bull2)).toBeCloseTo(123.417589, 6);
    // No perim: tile area would exceed area.
    const { perimeter_mm: _p, ...noPerim } = DISC_PURE;
    expect(est(noPerim, bull2)).toBeCloseTo(143.457113, 6);
    // Island fail-safe record: excluded.
    expect(est({ ...DISC_PURE, island_count: 1 }, bull2)).toBeCloseTo(151.169723319, 6);
    // Hostile min_width cannot invent jog travel beyond the cap:
    // jog capped at 2*area/perim = 40 mm.
    const hostile = est({ ...DISC_PURE, min_width_mm: 10000 }, bull2);
    expect(Number.isFinite(hostile)).toBe(true);
    expect(hostile).toBeCloseTo(134.532082167 - 36.425 / 30 + 40 / 30, 6);
    // Zero area stays the plunge/rapid/tail residue.
    expect(est({ ...DISC_PURE, area_mm2: 0 }, bull2)).toBeCloseTo(8.572609965, 6);
  });

  test("tiny floorR: tile bound still finite, explodes as 1/pitch", () => {
    const tiny = est(DISC_PURE, { ...bull2, corner_radius_mm: 3.17 });
    expect(Number.isFinite(tiny)).toBe(true);
    expect(tiny).toBeCloseTo(28415.342573683, 3);
  });
});
