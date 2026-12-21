// v426bullfilledpitch (bullslotpitch §4.2 residual):
// estPocketFilled steps its band rings at the raw stepover,
// but the generator's pocketRings caps the ring pitch at
// the tool's floor radius when 0 < floorR < stepover
// (bull-nose floor coverage, V4.17: pitch = floorR; flat
// floorR = R; ball-nose / V-bit floorR = 0, never capped).
// A bull-nose (or wide-stepover flat) filled pocket
// therefore flies more rings than the estimator prices.
// Adjacent lines own the other forms and are NOT touched
// here: bullpitchisland (island), bullslotpitch (slot/else
// rings), bullmrrpitch (MRR denominator). Filled has no
// MRR cap, so the pitched band sum prices directly.
//
// Measured on base 919b377 (probe in
// ~/workspace/tmp-scratch/v426bullfilledpitch/, real loop
// 60x40 rect with a 4 mm wide, 10 mm deep slot in the top
// edge — ledge [28,30,32,40], notch width/mouth 4,
// orig 24, perim 220, shrink 8; depth 3 one level, gap 5,
// feed 30, plunge 10, stepover 2.54; flown = generator
// envelope feed/30 + plunge/10 + rapid/50):
//   flat: est 63.990, flown 55.611 (7 rings both; the
//     band model's +15.1% systematic — chord/run terms,
//     pre-existing, not pitch).
//   bull BR6.35R2.00 (floorR 1.175): est 63.990 (identical
//     to flat — the model never reads the corner radius),
//     flown 113.480 (15 rings flown, 7 priced; gap
//     -49.491). Pitched est 131.260: est/flown 1.157,
//     the flat model's own 1.151 calibration ratio —
//     pitch preserves the model, it does not recalibrate.
//   flat stepover 3.81 > toolR: est 45.677, flown 46.454
//     (6 rings flown at pitch toolR, 5 priced); pitched
//     est 53.570 (ratio 1.153, again the flat ratio).
//     Ball-nose stepover 3.81: est 45.677, flown 39.753
//     (floorR 0 — no cap; 5 rings both).
//   bull R0.50 (floorR 2.675 > stepover) and R0.635
//     (floorR == stepover): flown = flat, est = flat.
//   Bull absent corner_radius_mm: generator envelope
//     refuses loud (profileForPlanTool) — the estimator
//     must invent no cap.
// Census five jobs (stored plans, read-only): 74 pocket
// tool assignments across all candidate plans, zero pitch
// binds — every pocket tool is a flat endmill at 40%
// stepover = 0.8*toolR < floorR = toolR; planner prices
// bull-nose via estFinish only. Live exposure is
// stored/hand plans assigning a bull-nose (or wide-stepover
// flat) as the pocket tool; five-job totals must not move.
// Post-fix pins are the filled band arithmetic at
// pitch = min(stepover, floorR): stepover enters
// estPocketFilled only as the ring pitch (ring count and
// d = wallOff + k*stepover, twice), so each pin equals the
// base estimator at stepover_mm = pitch with every other
// tool field held — an exact replica, cross-checked
// against flown above. Ring-count form is the filled
// floor+1 bbox form at pitch (15 bull / 6 flat-wide /
// 5 ball-wide, matching pocketRings on the same loop);
// boundary semantics unchanged, only the step.
//
// Run: bun test lib/pipeline/est_pocket_filled_bull_pitch.test.ts
// Suite-debt re-pin (2026-12-20): filled APPROACH +0.200 d1880clip; fresh.
// Suite-debt chunk M: synthLayer pins at d1880clip
// composition (sole mover, see filled_island_contour).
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

// Real filled loop above: 60x40, top slot ledge [28,30,32,40].
function filledLayer(depth = 3): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: {
      area_mm2: 2360,
      perimeter_mm: 220,
      min_width_mm: 40,
      depth_mm: depth,
      bbox_mm: [0, 0, 60, 40],
      shrink: 8,
      loop_count: 1,
      notches: [{ width_mm: 4, mouth_mm: 4, orig_mm: 24, bbox_mm: [28, 30, 32, 40] }],
    },
  } as PlanInputLayer;
}

// Centred-ledge synth (filled_island_contour geometry).
function synthLayer(depth = 6, island = false): PlanInputLayer {
  return {
    layer: "X",
    operation: "pocket",
    part: "P",
    start_depth: 0,
    cut_depth: depth,
    est: {
      area_mm2: 2400,
      perimeter_mm: 200,
      min_width_mm: 40,
      depth_mm: depth,
      bbox_mm: [0, 0, 60, 40],
      shrink: 8,
      loop_count: 1,
      notches: [{ width_mm: 4, mouth_mm: 4, orig_mm: 12, bbox_mm: [25, 18, 35, 22] }],
      ...(island
        ? {
            island_count: 1,
            islands: [
              {
                perim_mm: 12 * Math.PI,
                bbox_mm: [8, 8, 20, 20] as [number, number, number, number],
                start_mm: [20, 14] as [number, number],
                outward_mm: [1, 0] as [number, number],
              },
            ],
          }
        : {}),
    },
  } as PlanInputLayer;
}

const flat = makeEndmill(6.35, st);
const bull2 = makeBullNosePlanTool(6.35, 2, st); // floorR 1.175 < stepover 2.54
const est = (tool: PlanTool, depth = 3, allowance = 0) =>
  estPocket(filledLayer(depth), tool, st, null, allowance, 0);

describe("filled band ring pitch = generator pitch (floorR cap)", () => {
  test("bull-nose bands step at floorR (15 rings, not 7)", () => {
    expect(est(bull2)).toBeCloseTo(113.680328, 6);
    // Re-pinned Dec 11, 2026 (v426filledfirstsegphase):
    // 226.629 -> 226.481 (-0.148), 232.829 -> 231.605
    // (-1.224), 117.217 -> 116.691 (-0.527), 111.081 ->
    // 110.957 (-0.124): first-segment phase excess removed,
    // measured fresh branch vs base. Depth-3 topslot-form
    // pins above unmoved (backward/closed runs only).
    expect(estPocket(synthLayer(6), bull2, st)).toBeCloseTo(239.81074335490504, 6);
  });

  test("multi-level: pitch applies on every level (depth 6 / 8)", () => {
    expect(est(bull2, 6)).toBeCloseTo(232.920092, 6);
    expect(est(bull2, 8)).toBeCloseTo(355.759855, 6);
  });

  test("allowance moves wallOff, pitch stays floorR", () => {
    expect(est(bull2, 3, 0.5)).toBeCloseTo(106.588536, 6);
  });

  test("filled + island: rings pitched, contour term unchanged in kind", () => {
    expect(estPocket(synthLayer(6, true), bull2, st)).toBeCloseTo(243.04505028962058, 6);
    expect(estPocket(synthLayer(6, true), flat, st)).toBeCloseTo(122.33722274659675, 6);
  });

  test("flat tool with stepover > toolR caps pitch at toolR (generator floorR = R)", () => {
    const flatWide = { ...flat, stepover_mm: 3.81 };
    expect(est(flatWide)).toBeCloseTo(46.654439, 6);
    expect(est(flatWide, 8)).toBeCloseTo(146.071025, 6);
    expect(est(flatWide, 3, 0.5)).toBeCloseTo(45.65953584415604, 6);
    // Drill profile is flat too (profileForPlanTool).
    expect(est({ ...flatWide, kind: "drill" as const })).toBeCloseTo(46.65443908045129, 6);
    // Bull rc == 0 normalises flat (floorR = R), so it caps too.
    expect(est({ ...bull2, stepover_mm: 3.81, corner_radius_mm: 0 })).toBeCloseTo(
      46.65443908045129,
      6,
    );
  });

  test("no cap when floorR >= stepover: flat, bull R0.50, bull floorR == stepover", () => {
    expect(est(flat)).toBeCloseTo(55.811278, 6);
    expect(est(makeBullNosePlanTool(6.35, 0.5, st))).toBeCloseTo(55.811278, 6);
    expect(est(makeBullNosePlanTool(6.35, 0.635, st))).toBeCloseTo(55.81127765011255, 6);
    expect(estPocket(synthLayer(6), flat, st)).toBeCloseTo(117.48858148553899, 6);
  });

  test("ball-nose / V-bit / T-slot floorR is 0 — never capped, even at wide stepover", () => {
    const wide = { ...flat, stepover_mm: 3.81 };
    expect(est({ ...wide, kind: "ball-nose" as const })).toBeCloseTo(39.953565, 6);
    expect(est({ ...wide, kind: "v-bit" as const, angle_deg: 90 })).toBeCloseTo(
      39.95356547545697,
      6,
    );
    // T-slot is outside the PlanTool kind union; a stored/hand
    // record carrying it must still price uncapped (floorR 0).
    expect(est({ ...wide, kind: "t-slot" } as unknown as PlanTool)).toBeCloseTo(
      39.95356547545697,
      6,
    );
  });

  test("bull-nose with absent / NaN / >= R / < 0 corner radius invents no cap", () => {
    // The generator refuses absent/NaN/>R loudly
    // (profileForPlanTool / makeBullNose); rc == R is a
    // ball-nose profile (floorR 0). The estimator must not
    // invent a floor radius for any of them: stepover
    // pricing stands (wide stepover makes an invented
    // toolR cap visible).
    const wide = { ...bull2, stepover_mm: 3.81 };
    const noRc: PlanTool = { ...wide };
    delete noRc.corner_radius_mm;
    for (const tool of [
      noRc,
      { ...wide, corner_radius_mm: Number.NaN },
      { ...wide, corner_radius_mm: 3.175 },
      { ...wide, corner_radius_mm: 4 },
      { ...wide, corner_radius_mm: -1 },
    ]) {
      expect(est(tool)).toBeCloseTo(39.953565, 6);
    }
  });

  test("tiny floorR (rc -> R): pitch -> 0, ring count closed-form, finite", () => {
    // rc 3.00: floorR 0.175, rings floor((20-3.175)/0.175)+1
    // = 97. No loop guard needed — the count is closed-form.
    expect(est({ ...bull2, corner_radius_mm: 3 })).toBeCloseTo(721.584648, 6);
  });

  test("degenerate bbox: one ring either way, bull prices as flat", () => {
    const tiny = {
      layer: "X",
      operation: "pocket",
      part: "P",
      start_depth: 0,
      cut_depth: 3,
      est: {
        area_mm2: 64,
        perimeter_mm: 40,
        min_width_mm: 8,
        depth_mm: 3,
        bbox_mm: [0, 0, 8, 8],
        shrink: 8,
        loop_count: 1,
        notches: [{ width_mm: 4, mouth_mm: 4, orig_mm: 12, bbox_mm: [2, 2, 6, 6] }],
      },
    } as PlanInputLayer;
    expect(estPocket(tiny, flat, st)).toBeCloseTo(0, 6);
    expect(estPocket(tiny, bull2, st)).toBeCloseTo(0, 6);
  });
});
