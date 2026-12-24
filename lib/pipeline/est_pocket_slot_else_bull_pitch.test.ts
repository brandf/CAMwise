// Stacked re-pin (v426stack57): bullslotpitch+bullmrrpitch both pitch;
// absorbed pins re-measured fresh on the stacked tree.
// v426bullslotpitch (bullpitchisland §4.2 residual): the
// slot branch and the else-branch ring cap/span in estPocket
// step their rings at the raw stepover, but the generator's
// pocketRings caps the ring pitch at the tool's floor radius
// when 0 < floorR < stepover (bull-nose floor coverage,
// V4.17: pitch = floorR; flat floorR = R; ball-nose / V-bit
// floorR = 0, never capped). A bull-nose (or wide-stepover
// flat) slot/broad pocket therefore flies more rings than
// the estimator prices. The MRR area term (area/stepover)
// is the adjacent v426bullmrrpitch line and is NOT touched
// here: where the pitched ring sum exceeds the MRR, cutT
// still caps at the (raw-stepover) MRR, so the pins below
// move only part-way to flown — the residual is MRR's.
//
// Measured on base 919b377 (probe in
// ~/workspace/tmp-scratch/v426bullslotpitch/, depth 3 one
// level, gap 5, feed 30, plunge 10, stepover 2.54; flown =
// generator envelope feed/30 + plunge/10 + rapid/50):
//   slot 80x12 rect: flat est 16.163, flown 15.963 (+0.200
//     systematic); bull BR6.35R2.00 (floorR 1.175) est
//     16.163 (identical to flat — the model never reads the
//     corner radius), flown 20.978 (3 rings flown, 2 priced).
//   else R40 circle: flat est 69.592, flown 69.390; bull R2
//     est 69.592, flown 134.330 (32 rings flown, 15 priced).
//   flat stepover 3.81 > toolR: else est 50.935, flown
//     58.201 (generator caps pitch at toolR 3.175, 12 rings
//     flown vs 10 priced); ball-nose stepover 3.81: est
//     50.935, flown 50.734 (floorR 0 — no cap; a naive
//     toolR-corner formula would wrongly cap it like flat).
//   bull R0.50 (floorR 2.675 > stepover): flown = flat both
//     branches. Bull absent corner_radius_mm: generator
//     envelope refuses loud (profileForPlanTool) — the
//     estimator must invent no cap.
// Census: no stored five-job plan binds the cap (every
// pocket tool is a flat endmill at 40% stepover = 0.8*toolR
// < floorR; planner prices bull-nose via estFinish), so the
// live exposure is stored/hand plans assigning a bull-nose
// or wide-stepover flat as the pocket tool. Five-job totals
// must not move.
// Post-fix pins are the slot/else entry-model arithmetic at
// pitch = min(stepover, floorR) (analytic replica validated
// exact, diff 0, against base estPocket at pitch = stepover
// on every geometry below): slot bull 18.745 (cutT flips
// ring 14.921 -> MRR cap 12.598; flown 20.978, residual
// -2.233 is the MRR term), else bull 75.752 (fullT 124.747
// vs MRR cap 65.965; flown 134.330), else flat-wide 53.714
// (flown 58.201). Slot16 flat-wide keeps ringT < MRR, so
// its pin exercises pitched ring lengths + feed/span
// directly (16.685 -> 16.824).
//
// Run: bun test lib/pipeline/est_pocket_slot_else_bull_pitch.test.ts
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

function slotLayer(width = 12, depth = 3): PlanInputLayer {
  // 80 x width rect: slotR = area / (perim*minWidth/2) is
  // 0.87 (w12) / 0.83 (w16), inside the slot branch.
  const y0 = 50 - width / 2;
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: {
      area_mm2: 80 * width,
      perimeter_mm: 2 * (80 + width),
      min_width_mm: width,
      depth_mm: depth,
      corner_angles_deg: [90, 90, 90, 90],
      bbox_mm: [10, y0, 90, y0 + width],
      shrink: 8,
      loop_count: 1,
      notches: [],
      start_mm: [10, y0],
      winding_ccw: true,
    },
  } as PlanInputLayer;
}

function elseLayer(depth = 3): PlanInputLayer {
  // R40 circle: slotR 0.50, else branch (bbox + shrink).
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: {
      area_mm2: 5026.548,
      perimeter_mm: 251.327,
      min_width_mm: 80,
      depth_mm: depth,
      corner_angles_deg: [],
      bbox_mm: [10, 10, 90, 90],
      shrink: 6.283,
      loop_count: 1,
      notches: [],
      start_mm: [90, 50],
      winding_ccw: true,
    },
  } as PlanInputLayer;
}

const flat = makeEndmill(6.35, st);
const bull2 = makeBullNosePlanTool(6.35, 2, st); // floorR 1.175 < stepover 2.54
const estSlot = (tool: PlanTool, width = 12, depth = 3, allowance = 0, overcut = 0) =>
  estPocket(slotLayer(width, depth), tool, st, null, allowance, overcut);
const estElse = (tool: PlanTool, depth = 3, allowance = 0, overcut = 0) =>
  estPocket(elseLayer(depth), tool, st, null, allowance, overcut);

describe("slot/else ring pitch = generator pitch (floorR cap)", () => {
  test("slot: bull-nose rings step at floorR (cutT flips to the MRR cap)", () => {
    expect(estSlot(bull2)).toBeCloseTo(21.178392420004823, 6);
    expect(estSlot(bull2, 16)).toBeCloseTo(31.269127078606786, 6);
  });

  test("else: bull-nose ring cap/span/feed step at floorR", () => {
    expect(estElse(bull2)).toBeCloseTo(134.53339076123677, 6);
  });

  test("multi-level: pitch applies on every level, span rapids pitched (depth 8)", () => {
    expect(estSlot(bull2, 12, 8)).toBeCloseTo(53.75425463856503, 6);
    expect(estElse(bull2, 8)).toBeCloseTo(390.29158047863865, 6);
  });

  test("allowance / overcut move genWallOff, pitch stays floorR", () => {
    // Slot pins re-measured v426slotovercut: slot rings now
    // read genWallOff (allow 0.5: 2 rings at pitch 1.175, was
    // 3 blind rings 21.045; oc 0.5: 3 longer rings, was
    // 21.314 blind). Else pins unmoved.
    expect(estSlot(bull2, 12, 3, 0.5, 0)).toBeCloseTo(20.64508355019532, 6);
    expect(estSlot(bull2, 12, 3, 0, 0.5)).toBeCloseTo(21.72236870624318, 6);
    expect(estElse(bull2, 3, 0.5, 0)).toBeCloseTo(131.05929301660373, 6);
    expect(estElse(bull2, 3, 0, 0.5)).toBeCloseTo(138.0581449069138, 6);
  });

  test("flat tool with stepover > toolR caps pitch at toolR (generator floorR = R)", () => {
    const flatWide = { ...flat, stepover_mm: 3.81 };
    // Else: 12 rings priced at pitch 3.175, not 10 at 3.81.
    expect(estElse(flatWide)).toBeCloseTo(58.40206576123675, 6);
    expect(estElse(flatWide, 8)).toBeCloseTo(161.83760547863866, 6);
    // Slot16: ring count unchanged (2), ring-1 length and
    // inter-ring feed/span step pitch; ringT stays under MRR.
    expect(estSlot(flatWide, 16)).toBeCloseTo(16.823904556, 6);
    // Drill profile is flat too (profileForPlanTool).
    expect(estElse({ ...flatWide, kind: "drill" as const })).toBeCloseTo(58.40206576123675, 6);
    expect(estSlot({ ...flatWide, kind: "drill" as const }, 16)).toBeCloseTo(16.823904556, 6);
  });

  test("no cap when floorR >= stepover: flat, bull R0.50, bull floorR == stepover", () => {
    expect(estSlot(flat)).toBeCloseTo(16.163349106, 6);
    expect(estElse(flat)).toBeCloseTo(69.591964928, 6);
    expect(estSlot(makeBullNosePlanTool(6.35, 0.5, st))).toBeCloseTo(16.163349106, 6);
    expect(estElse(makeBullNosePlanTool(6.35, 0.5, st))).toBeCloseTo(69.591964928, 6);
    expect(estSlot(makeBullNosePlanTool(6.35, 0.635, st))).toBeCloseTo(16.163349106, 6);
    expect(estElse(makeBullNosePlanTool(6.35, 0.635, st))).toBeCloseTo(69.591964928, 6);
  });

  test("ball-nose / V-bit / T-slot floorR is 0 — never capped, even at wide stepover", () => {
    const wide = { ...flat, stepover_mm: 3.81 };
    expect(estElse({ ...wide, kind: "ball-nose" as const })).toBeCloseTo(50.935077428, 6);
    expect(estElse({ ...wide, kind: "v-bit" as const, angle_deg: 90 })).toBeCloseTo(50.935077428, 6);
    // T-slot is outside the PlanTool kind union; a stored/hand
    // record carrying it must still price uncapped (floorR 0).
    expect(estElse({ ...wide, kind: "t-slot" } as unknown as PlanTool)).toBeCloseTo(50.935077428, 6);
    expect(estSlot({ ...wide, kind: "ball-nose" as const }, 16)).toBeCloseTo(16.68450541, 6);
  });

  test("bull-nose with absent / NaN / >= R corner radius invents no cap", () => {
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
      expect(estElse(tool)).toBeCloseTo(50.935077428, 6);
      expect(estSlot(tool, 16)).toBeCloseTo(16.68450541, 6);
    }
  });
});
