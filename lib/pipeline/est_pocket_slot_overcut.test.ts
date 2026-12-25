// v426slotovercut (filledovercut battery §4.1 residual): the
// SLOT branch of estPocket prices its rings at toolR — ring
// count ceil((minWidth/2 - toolR)/pitch), lengths
// perim - shrink*(toolR + k*pitch), ring-0 ramp offset toolR —
// while the generator flies them at genWallOff =
// toolR + allowance - overcut - (overcut > 0 ? 0.01 : 0)
// (buildPocket/pocketRings). The bottom tail already reads
// genWallOff, so est moves a little with overcut (+0.27 s at
// oc 1 below) but the cut term is blind: flown moves far more,
// and a ring gained/lost at the wall offset is invisible.
//
// Measured on base 5f4baaf (probe
// ~/workspace/tmp-scratch/v426slotovercut/, EM6.35 feed30
// plunge10 stepdown3 stepover2.54, depth 3 one level unless
// noted; flown = buildPocket moves rapid50/plunge10/feed30):
//   80x12 slot (slotR 0.870, 2 rings): est 16.163/16.342/
//     16.433 at oc 0/0.66/1.0 vs flown 15.963/16.499/16.771.
//   80x16 slot (slotR 0.833): oc 0.375 gains a 3rd flown ring
//     (wallOff 2.79, 2.79+2*2.54 < 8): est 17.066 vs flown
//     21.492; oc 1.0 est 17.233 vs flown 22.159. Legit planner
//     range (B24 overcut <= 1.0 mm/side).
//   80x5 slot, tool wider than the slot (legit oc 0.675):
//     est 10.684 vs flown 10.666 at oc 0.675 — blind length
//     144.6 mm vs flown ring ~150.1 mm, masked by the tail.
//   Allowance is the same blindness with the opposite sign:
//     80x12 allow 0.5 flies ONE ring (wallOff 3.675) flown
//     10.968, est prices two at 16.030; allow 0.5 + oc 0.66
//     (wallOff 3.005, 2 rings) flown 16.099, est 16.209.
//     Negative overcut -0.5 is the allow-0.5 form flown.
//   Hostile: oc 3 on 80x12 gains a ring, flown 23.226; the
//     MRR cap still bounds cutT (ringT 16.237 > mrrT 12.598),
//     so even the fixed est (19.548) under-prices — the MRR
//     residual class, not this slice. oc 10/100/1e6 est is
//     finite on base only because the blind count never loops
//     on overcut; a genWallOff count MUST cap at the
//     generator's 202 rings (pocketRings k > 200 break) or
//     oc = +Inf loops forever. NaN/+Inf est is NaN/+Inf on
//     base via the tail/genWallOff upstream — the price-0
//     entry guard is ringcounthostiletool's (DONE awaiting
//     cohort, not in this tree); this slice must not hang or
//     invent a second guard.
//   Island composition: slot + island record takes
//     estPocketIsland (already genWallOff-aware) before the
//     slot branch — pins below must not move (no double
//     count). Filled branch is contours==1 + ledges and
//     returns before here; its overcut form is
//     filledovercut's (DONE awaiting), same genWallOff.
//   Census: stored five-job plans carry no overcut field and
//     allowance 0 on every slotR-range pocket layer (kookabus
//     21 such plan layers over 3 plans, others 0); fresh
//     re-plan is the proof. Live exposure is planner B24
//     overcut on a narrow slot + finish-allowance rough pass
//     on a slot layer, and stored/hand plans carrying
//     overcut_mm_per_side/allowance_mm to both sides.
// Post-fix pins are the slot-branch arithmetic at genWallOff
// (analytic replica delta validated oc 0 = 0 and against base
// estPocket term-by-term; ring count capped 202), overcut 0 +
// allowance 0 byte-identical.
//
// Run: bun test lib/pipeline/est_pocket_slot_overcut.test.ts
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

const st = toolplanSettings(CFG);
st._part_z_top = {};
const tool = makeEndmill(6.35, st);

function slotLayer(w: number, h: number, depth = 3, extra: object = {}): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: {
      area_mm2: w * h,
      perimeter_mm: 2 * (w + h),
      min_width_mm: Math.min(w, h),
      depth_mm: depth,
      corner_angles_deg: [90, 90, 90, 90],
      bbox_mm: [0, 0, w, h],
      shrink: 8,
      loop_count: 1,
      notches: [],
      start_mm: [0, 0],
      winding_ccw: true,
      ...extra,
    },
  } as PlanInputLayer;
}

const est = (w: number, h: number, depth = 3, allowance = 0, overcut = 0, extra: object = {}) =>
  estPocket(slotLayer(w, h, depth, extra), tool, st, null, allowance, overcut);

describe("estPocket slot branch overcut (v426slotovercut)", () => {
  test("overcut 0 + allowance 0 byte-identical (controls)", () => {
    expect(est(80, 12)).toBeCloseTo(16.163349, 6);
    expect(est(80, 16)).toBeCloseTo(16.963304, 6);
    expect(est(80, 5)).toBeCloseTo(10.501037, 6);
    expect(est(80, 16, 6)).toBeCloseTo(28.605116, 6);
  });

  test("80x12: ring lengths move with overcut (flown 16.271/16.499/16.771)", () => {
    expect(est(80, 12, 3, 0, 0.375)).toBeCloseTo(16.471331, 6);
    expect(est(80, 12, 3, 0, 0.66)).toBeCloseTo(16.699318, 6);
    expect(est(80, 12, 3, 0, 1.0)).toBeCloseTo(16.971303, 6);
  });

  test("80x16: overcut gains the third ring inside legit range (flown 21.492/22.159)", () => {
    expect(est(80, 16, 3, 0, 0.375)).toBeCloseTo(21.692357, 6);
    expect(est(80, 16, 3, 0, 0.66)).toBeCloseTo(21.996346, 6);
    expect(est(80, 16, 3, 0, 1.0)).toBeCloseTo(22.358999, 6);
    expect(est(80, 16, 6, 0, 1.0)).toBeCloseTo(39.199015, 6);
  });

  test("80x5 tool wider than slot: legit overcut lengthens the sole ring", () => {
    expect(est(80, 5, 3, 0, 0.66)).toBeCloseTo(10.858334, 6);
    expect(est(80, 5, 3, 0, 1.0)).toBeCloseTo(11.039649, 6);
  });

  test("allowance loses a ring; allowance+overcut compose at genWallOff", () => {
    // 80x12 allow 0.5: wallOff 3.675, one flown ring (10.968).
    expect(est(80, 12, 3, 0.5, 0)).toBeCloseTo(11.167637, 6);
    expect(est(80, 12, 3, 0.5, 0.66)).toBeCloseTo(16.299341, 6);
    expect(est(80, 16, 3, 0.5, 0)).toBeCloseTo(16.563326, 6);
    expect(est(80, 16, 3, 0.5, 0.66)).toBeCloseTo(17.099296, 6);
  });

  test("negative overcut is the allowance form (bounded, ring loss priced)", () => {
    expect(est(80, 12, 3, 0, -0.5)).toBeCloseTo(11.167637, 6);
    expect(est(80, 16, 3, 0, -0.5)).toBeCloseTo(16.563326, 6);
  });

  test("multi-loop slot: merged lengths + per-loop ring-0 at genWallOff", () => {
    const ml = slotLayer(80, 12, 3, {
      // Merged bbox spans both loops (area <= bbox area, or
      // the descriptor guard rewrites area and the layer
      // leaves the slot branch — M1 geometry error, fixed M2).
      bbox_mm: [0, 0, 80, 36],
      area_mm2: 1920,
      perimeter_mm: 368,
      shrink: 16,
      corner_angles_deg: [90, 90, 90, 90, 90, 90, 90, 90],
      loop_count: 2,
      loop_rings: [
        { perim_mm: 184, shrink: 8, collapse_mm: 6, notches: [] },
        { perim_mm: 184, shrink: 8, collapse_mm: 6, notches: [] },
      ],
    });
    expect(estPocket(ml, tool, st, null, 0, 0)).toBeCloseTo(32.206961, 6);
    expect(estPocket(ml, tool, st, null, 0, 0.66)).toBeCloseTo(33.278900, 6);
    expect(estPocket(ml, tool, st, null, 0, 1.0)).toBeCloseTo(33.822870, 6);
  });

  test("slot+island composition: island branch owns it, pins unmoved (no double-count)", () => {
    const isl = {
      island_count: 1,
      islands: [{ perim_mm: 6 * Math.PI, bbox_mm: [37, 5, 43, 11], start_mm: [43, 8], outward_mm: [1, 0] }],
    };
    expect(est(80, 16, 3, 0, 0, isl)).toBeCloseTo(25.381585, 6);
    expect(est(80, 16, 3, 0, 0.66, isl)).toBeCloseTo(36.060319, 6);
    expect(est(80, 16, 3, 0, 1.0, isl)).toBeCloseTo(36.447878, 6);
  });

  test("hostile overcut >> toolR: finite, ring count capped, MRR still bounds cut", () => {
    // oc3 wallOff 0.165 >= 0: slotmrrcap uncapped ringT
    // (23.426 vs flown 23.226; MRR-capped pin 19.548 stale).
    expect(est(80, 12, 3, 0, 3)).toBeCloseTo(23.425628, 6);
    // oc10/100 wallOff<0: MRR gate caps cut (chunk15);
    // slotmrrcap unconditional feed/span move pins +0.599/+4.789.
    expect(est(80, 12, 3, 0, 10)).toBeCloseTo(22.013109, 6);
    expect(est(80, 12, 3, 0, 100)).toBeCloseTo(50.203895, 6);
    const huge = est(80, 12, 3, 0, 1e6);
    expect(Number.isFinite(huge)).toBe(true);
    // Tail extrapolation dominates (pre-existing); slot terms
    // add only the capped-ring delta over the oc-100 form's
    // structure, never an unbounded loop.
    expect(huge).toBeLessThan(300000);
    expect(est(80, 12, 3, 0, -10)).toBeCloseTo(6.101908, 6);
    expect(est(80, 12, 3, 0, -1e6)).toBeCloseTo(0.96, 6);
  });

  test("non-finite overcut: hostile-tool guard prices 0, no hang", () => {
    // Composed with ringcounthostiletool (cohort D): the
    // upstream guard this pin waited for now prices
    // non-finite overcut as zero moves.
    expect(est(80, 12, 3, 0, NaN)).toBe(0);
    expect(est(80, 12, 3, 0, Infinity)).toBe(0);
    expect(est(80, 12, 3, 0, -Infinity)).toBe(0);
  });

  test("old stored record (no angles/notches/start/bbox): oc0 pin, oc1 moves", () => {
    const old = {
      layer: "POCKET_D3.00",
      operation: "pocket",
      part: "P01",
      start_depth: 0,
      cut_depth: 3,
      est: { area_mm2: 960, perimeter_mm: 184, min_width_mm: 12, depth_mm: 3, shrink: 8, loop_count: 1 },
    } as PlanInputLayer;
    expect(estPocket(old, tool, st, null, 0, 0)).toBeCloseTo(16.128279, 6);
    expect(estPocket(old, tool, st, null, 0, 1)).toBeCloseTo(16.936233, 6);
  });

  test("cross-shift: interleaved overcut values repeat byte-identical (no state)", () => {
    const a1 = est(80, 16, 3, 0, 1.0);
    const b1 = est(80, 12, 3, 0.5, 0);
    const a2 = est(80, 16, 3, 0, 1.0);
    const b2 = est(80, 12, 3, 0.5, 0);
    expect(a2).toBe(a1);
    expect(b2).toBe(b1);
    expect(est(80, 16)).toBeCloseTo(16.963304, 6);
  });
});
