// Re-pin (v426bullmrrwallband): pure-MRR cap-binding records now
// price the midpoint Steiner tile instead of area/pitch (wall
// band removed: bull disc 151.170->134.532 vs flown 134.330,
// square 192.240->170.725 vs 171.024, flat-wide 61.345->58.403,
// multi 152.030->134.178, depth-8 439.144->390.288, allowance
// 121.943->131.076 tile-from-full-outline, tiny-floorR
// 33518.894->28415.343); cap/min/flat/ball/hostile pins unchanged.
// Stacked re-pin (v426stack57): bullslotpitch+bullmrrpitch both pitch;
// absorbed pins re-measured fresh on the stacked tree.
// v426bullmrrpitch (bullpitchisland §4.2 residual): estPocket's
// MRR area term prices nPasses*area/(feed*stepover) at the RAW
// stepover, but the generator's pocketRings caps the ring pitch
// at the tool's floor radius when 0 < floorR < stepover
// (bull-nose floor coverage, V4.17: pitch = floorR; flat
// floorR = R; ball-nose / V-bit / T-slot floorR = 0, never
// capped). The rings therefore tile the area at pitch, not at
// stepover, and the MRR term under-prices — and, where it caps
// the ring sum via min(mrrT, ringT/fullT), caps below the flown
// traversal.
//
// Measured on base 919b377 (probe
// ~/workspace/tmp-scratch/v426bullmrrpitch/probe.ts, generator
// toolpathsEnvelope, depth 3 one level, gap 5, feed 30, plunge
// 10, stepover 2.54 unless noted; flown = feed/30 + plunge/10 +
// rapid/50):
//   disc R40:      flat est 69.590 flown 69.390;
//                  bull R2.00 (floorR 1.175) est 69.590 (never
//                  reads rc) flown 134.330;
//                  flat stepover 3.81 est 50.934 flown 58.201;
//                  ball stepover 3.81 est 50.934 flown 50.734.
//   square 80x80:  flat 88.046/88.337, bull 88.046/171.024,
//                  flat-wide 64.304/74.087, ball-wide 64.304/64.577.
//   slot 100x12:   flat 20.128/19.963, bull 20.128/26.312,
//                  flat-wide = ball-wide 14.101/13.901.
// Census: planner endmills step 40% of dia (0.8*toolR < floorR
// = toolR) and the 49 stored bench tools (32 endmill + 17 drill)
// all have pitch == stepover, so production is byte-identical;
// exposure is stored/hand plans assigning a bull-nose (or a
// wide-stepover flat, stepover_pct > 50) as the pocket tool.
//
// Form: pitch in the MRR denominator, mirroring pocketRings.
// Where the MRR term binds (pure-MRR records: no bbox/shrink,
// multi-loop, island fail-safe; and MRR-cap records where the
// ring model explodes) this is the tiling length area/pitch.
// It over-prices the pure-MRR disc/square vs flown (151.170 vs
// 134.330, 192.240 vs 171.024) where the old form under-priced
// by far more (74.538, 94.667): area/pitch is a bound on the
// ring traversal (it charges the wall band the rings do not
// tile), which is the safe side for a term that also caps the
// ring sum. Where the ring sum already sits below the old MRR
// (convex else/slot census above) the raise is absorbed by the
// min and the total is unchanged — those branches still step
// their rings at raw stepover (adjacent slices own them), so
// the bull disc/square/slot totals stay under flown until the
// ring models take the pitch too; the pins below record that
// bound explicitly rather than claiming the gap closed.
//
// Run: bun test lib/pipeline/est_pocket_mrr_bull_pitch.test.ts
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

// Disc R40, stored/hand record (no bbox/shrink): pure MRR.
const DISC_PURE = {
  area_mm2: Math.PI * 1600,
  perimeter_mm: 2 * Math.PI * 40,
  min_width_mm: 80,
};
// Same disc with bbox/shrink: else branch, min(mrrT, fullT).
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
// MRR-cap record: ring model explodes (perim >> area), MRR caps.
const CAP = {
  area_mm2: 2000,
  perimeter_mm: 2000,
  min_width_mm: 40,
  bbox_mm: [0, 0, 100, 40],
  shrink: 8,
};

const flat = makeEndmill(6.35, st);
const bull2 = makeBullNosePlanTool(6.35, 2, st); // floorR 1.175 < stepover 2.54
const flatWide = { ...flat, stepover_mm: 3.81 }; // stepover > toolR 3.175
const est = (
  e: Record<string, unknown>,
  tool: PlanTool,
  depth = 3,
  area: number | null = null,
  allowance = 0,
) => estPocket(layer(e, depth), tool, st, area, allowance, 0);

describe("MRR area term steps at generator pitch (floorR cap)", () => {
  test("pure-MRR bull-nose: Steiner tile at floorR pitch (wallband)", () => {
    expect(est(DISC_PURE, bull2)).toBeCloseTo(134.532082167, 6);
    expect(est(SQUARE_PURE, bull2)).toBeCloseTo(170.724822695, 6);
  });

  test("pure-MRR flat wide stepover caps pitch at toolR; drill too", () => {
    expect(est(DISC_PURE, flatWide)).toBeCloseTo(58.403267792, 6);
    expect(est(DISC_PURE, { ...flatWide, kind: "drill" as const })).toBeCloseTo(58.403267792, 6);
    // Bull rc = 0 normalises flat (floorR = toolR).
    expect(est(DISC_PURE, { ...flatWide, kind: "bull-nose" as const, corner_radius_mm: 0 }))
      .toBeCloseTo(58.403267792, 6);
  });

  test("multi-loop pure MRR and multi-level: pitch on every pass", () => {
    expect(est({ ...DISC, loop_count: 2 }, bull2)).toBeCloseTo(134.1779155, 6);
    expect(est(DISC_PURE, bull2, 8)).toBeCloseTo(390.288026572, 6);
  });

  test("allowance area override still tiles at pitch", () => {
    expect(est(DISC_PURE, bull2, 3, 4000, 0.5)).toBeCloseTo(131.07615498, 6);
  });

  test("MRR-cap record: the cap rises to area/(feed*pitch)", () => {
    expect(est(CAP, bull2)).toBeCloseTo(123.96592198581561, 6);
    expect(est(CAP, flatWide)).toBeCloseTo(88.20654199475065, 6);
  });

  test("min branches: raise absorbed where ring sum < old MRR (bound, unchanged)", () => {
    // Else/slot ring models still step raw stepover (adjacent
    // slices); until they take the pitch, these totals equal the
    // flat price and stay under the bull flown times in the
    // header. The MRR raise must not move them either way.
    expect(est(DISC, bull2)).toBeCloseTo(134.52959719149834, 6);
    // Stacked: slot/else ring pitch landed, bull no longer
    // equals the flat price here.
    expect(est(SQUARE, bull2)).toBeCloseTo(170.7213424851034, 6);
    expect(est(SLOT, bull2)).toBeCloseTo(26.479088577261326, 6);
    expect(est(DISC, flatWide)).toBeCloseTo(58.4006950970655, 6);
  });

  test("no cap when floorR >= stepover: flat, bull R0.50, floorR == stepover", () => {
    expect(est(DISC_PURE, flat)).toBeCloseTo(74.53781004, 6);
    expect(est(DISC_PURE, makeBullNosePlanTool(6.35, 0.5, st))).toBeCloseTo(74.53781004, 6);
    expect(est(DISC_PURE, makeBullNosePlanTool(6.35, 0.635, st))).toBeCloseTo(74.53781004, 6);
  });

  test("ball-nose / V-bit / T-slot floorR is 0 — never capped, even wide", () => {
    expect(est(DISC_PURE, { ...flatWide, kind: "ball-nose" as const })).toBeCloseTo(52.549410015, 6);
    expect(est(DISC_PURE, { ...flatWide, kind: "v-bit" as const, angle_deg: 90 }))
      .toBeCloseTo(52.549410015, 6);
    expect(est(DISC_PURE, { ...flatWide, kind: "t-slot" } as unknown as PlanTool))
      .toBeCloseTo(52.549410015, 6);
  });

  test("bull-nose absent / NaN / negative / >= R corner radius invents no cap", () => {
    // Generator refuses absent/NaN/negative/>R loudly; rc == R is
    // a ball-nose profile (floorR 0). Wide stepover makes an
    // invented toolR cap visible.
    const wide = { ...bull2, stepover_mm: 3.81 };
    const noRc: PlanTool = { ...wide };
    delete noRc.corner_radius_mm;
    for (const tool of [
      noRc,
      { ...wide, corner_radius_mm: Number.NaN },
      { ...wide, corner_radius_mm: -1 },
      { ...wide, corner_radius_mm: 3.175 },
      { ...wide, corner_radius_mm: 4 },
    ]) {
      expect(est(DISC_PURE, tool)).toBeCloseTo(52.549410015, 6);
    }
  });

  test("degenerate records stay finite: zero area, tiny floorR bound", () => {
    expect(est({ ...DISC_PURE, area_mm2: 0 }, bull2)).toBeCloseTo(8.572609965, 6);
    // rc -> R: pitch -> 0.005, tile bound explodes as
    // tileArea/(feed*pitch); generator rings truncate at k > 200, so
    // this is a stated bound, not a flown claim. Finite, no NaN.
    const tiny = est(DISC_PURE, { ...bull2, corner_radius_mm: 3.17 });
    expect(Number.isFinite(tiny)).toBe(true);
    expect(tiny).toBeCloseTo(28415.342573683, 3);
  });
});
