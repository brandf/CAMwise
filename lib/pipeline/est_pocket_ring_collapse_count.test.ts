// v426ringcollapsecnt (bullfilledpitch §4.3 + bullslotpitch
// §4.4 residual): the filled and else ring-count forms
// floor((minBbox/2 - wallOff)/step) + 1 count a ring at
// exact bbox-half collapse, where the generator's
// pocketRings stops (offsetLoop null at d == min(W,H)/2 for
// a rect, d == R for a circle). The slot branch already
// uses ceil(x - 1e-9) for exactly this (V4.24 slot
// residuals, kookabus D21.20); filled/else never got it.
// ceil-eps equals floor+1 for every non-integer ratio, so
// only the exact hit changes.
//
// Measured on base 19d97c2 (probe
// ~/workspace/tmp-scratch/v426ringcollapsecnt/probe.ts,
// EM6.35 R3.175 stepover 2.54 feed 30 plunge 10 stepdown 3
// gap 5; flown = generator envelope feed/30 + plunge/10 +
// rapid/50):
//   filled 60x16.51, 2x4 notch: ratio (8.255-3.175)/2.54 =
//     2.0 exactly. pocketRings flies 2 rings (k=0,1;
//     firstFailedD -8.255), est prices 3: base 23.967 vs
//     flown 15.993. Removing the phantom ring: 17.611
//     (the band model's own +10% systematic on this loop).
//     H16.53 (+eps): 3 rings flown, est 23.979, flown
//     22.826 — both forms agree. H16.49: est 17.603 both
//     forms (see tolerance note below).
//   else rect 20x16.51: 2 rings flown, est prices 3:
//     base 5.420 vs flown 4.868; fixed 5.068 = flown +
//     0.200, the branch's standing rapid systematic
//     (bullslotpitch §4.7). H16.53: est 5.425, flown
//     5.225 (+0.200). Bull pitch 1.175 rect 20x15.75
//     (ratio 4.0 at pitch): base 7.171, flown 6.633,
//     fixed 6.833 (+0.200).
//   else circle D16.51 (non-rect bbox): 2 rings flown;
//     the phantom ring's Steiner length is 0, so only the
//     inter-ring feed/span over-price: base 3.694, fixed
//     3.609 (delta = pitch/feed = 0.084667 at one level).
// Rect tolerance band: pocketRings flies a third ring for
// H in [16.46, 16.51) (offsetLoop tolerance, excess up to
// ~0.025 mm past collapse) but not at exact 16.51 — the
// flown count is non-monotonic in H (3, 2, 3 across
// -eps/exact/+eps), so no ratio-threshold form matches all
// three; ceil-eps matches exact and +eps, as slot does,
// and the -eps sliver ring stays unpriced (pre-existing,
// both forms). One-ring degenerate (min/2 == wallOff,
// H6.35): generator flies 0 rings, both forms price 1 via
// the max(1, ...) floor the slot branch also keeps —
// unchanged here, filed in the battery log.
// Census five jobs (stored plans, all candidate plans, 74
// pocket assignments with bbox; 3 filled + 47 else rows):
// zero exact-integer ratios; nearest is eight_parts plan B
// P03_P03__POCKET_D4.00 EM4.76 else ratio 3.999344, where
// floor+1 == ceil == 4. Five-job totals must not move;
// live exposure is stored/hand plans whose bbox/tool land
// the ratio exactly on an integer (round-number geometry
// with round stepovers does this readily: 16.51 above).
// Post-fix pins are the ceil-eps replica (toolplan copy
// with only the two count forms swapped) cross-checked
// against flown above; every non-exact pin is byte-equal
// on base.
//
// Run: bun test lib/pipeline/est_pocket_ring_collapse_count.test.ts
// Suite-debt re-pin (2026-12-20): filled nominal APPROACH rapid 10mm/50=0.200 (d1880clip 2fe1ecca, decision 0194b6c5 E3-netted); pins predate it, fresh-measured.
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
const flat = makeEndmill(6.35, st); // R3.175, stepover 2.54
const bull2 = makeBullNosePlanTool(6.35, 2, st); // pitch 1.175 in else

// 60xH rect, 2-wide 4-deep notch in the top edge (filled).
// Exact collapse at H16.51: (16.51/2 - 3.175)/2.54 = 2.
function filledLayer(H = 16.51, depth = 3): PlanInputLayer {
  return {
    layer: "POCKET_D3.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: depth,
    est: {
      area_mm2: 60 * H - 8, perimeter_mm: 2 * (60 + H) + 8,
      min_width_mm: H, depth_mm: depth, bbox_mm: [0, 0, 60, H],
      shrink: 8, loop_count: 1,
      notches: [{ width_mm: 2, mouth_mm: 2, orig_mm: 10, bbox_mm: [29, H - 4, 31, H] }],
    },
  } as PlanInputLayer;
}

// W x H rect in the else branch (slotR = W/(W+H) < 0.7).
function elseRect(W = 20, H = 16.51, depth = 3): PlanInputLayer {
  return {
    layer: "POCKET_D3.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: depth,
    est: {
      area_mm2: W * H, perimeter_mm: 2 * (W + H), min_width_mm: H,
      depth_mm: depth, corner_angles_deg: [90, 90, 90, 90],
      bbox_mm: [0, 0, W, H], shrink: 8, loop_count: 1, notches: [],
    },
  } as PlanInputLayer;
}

function elseCircle(D = 16.51, depth = 3): PlanInputLayer {
  const r = D / 2;
  return {
    layer: "POCKET_D3.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: depth,
    est: {
      area_mm2: Math.PI * r * r, perimeter_mm: Math.PI * D,
      min_width_mm: D, depth_mm: depth, corner_angles_deg: [],
      bbox_mm: [0, 0, D, D], shrink: 2 * Math.PI, loop_count: 1, notches: [],
    },
  } as PlanInputLayer;
}

const est = (l: PlanInputLayer, t: PlanTool = flat, allow = 0, over = 0) =>
  estPocket(l, t, st, null, allow, over);

describe("filled/else ring count at exact bbox-half collapse (ceil-eps, as slot)", () => {
  test("filled: exact collapse prices the 2 flown rings, not 3 (every level)", () => {
    expect(est(filledLayer())).toBeCloseTo(16.192541, 6);
    expect(est(filledLayer(16.51, 6))).toBeCloseTo(32.956876, 6);
    expect(est(filledLayer(16.51, 8))).toBeCloseTo(50.201212, 6) /* +APPROACH 0.200 */;
  });

  test("filled: +/-eps and non-exact control unchanged", () => {
    expect(est(filledLayer(16.53))).toBeCloseTo(23.026234, 6);
    expect(est(filledLayer(16.49))).toBeCloseTo(16.187209, 6);
    expect(est(filledLayer(40))).toBeCloseTo(57.792603, 6);
  });

  test("filled: allowance / finer step / rotated bbox exact hits", () => {
    // wallOff 3.675: (17.51/2 - 3.675)/2.54 = 2.
    expect(est(filledLayer(17.51), flat, 0.5)).toBeCloseTo(15.981286, 6);
    // Finer step 1.175 (the bull-pitch value filled adopts
    // when bullfilledpitch lands): (15.75/2 - 3.175)/1.175 = 4.
    expect(est(filledLayer(15.75), { ...flat, stepover_mm: 1.175 }))
      .toBeCloseTo(30.828374, 6);
    // Bull tool steps at floorR pitch in filled
    // (bullfilledpitch landed): measured on stack. Filled
    // pins re-measured under the unconditional interval
    // model (filledbandchord) at the cohort-A stack.
    expect(est(filledLayer(), bull2)).toBeCloseTo(38.288012, 6);
    // Rotated: min bbox side is W.
    const rot = filledLayer(60);
    rot.est.bbox_mm = [0, 0, 16.51, 60];
    rot.est.notches = [{ width_mm: 2, mouth_mm: 2, orig_mm: 10, bbox_mm: [12.51, 29, 16.51, 31] }];
    rot.est.area_mm2 = 60 * 16.51 - 8;
    rot.est.perimeter_mm = 2 * (60 + 16.51) + 8;
    rot.est.min_width_mm = 16.51;
    expect(est(rot)).toBeCloseTo(16.192541, 6);
  });

  test("else: exact collapse prices the 2 flown rings, not 3 (every level)", () => {
    expect(est(elseRect())).toBeCloseTo(5.067550233, 6);
    expect(est(elseRect(20, 16.51, 8))).toBeCloseTo(12.829920667, 6);
  });

  test("else: +/-eps and non-exact control unchanged", () => {
    expect(est(elseRect(20, 16.53))).toBeCloseTo(5.425284345, 6);
    // H16.49 re-pinned v426elsesliverring: d2 = 8.255 sits
    // 0.01 past half 8.245, inside the sliver window — the
    // ring this header called unpriced now prices (est
    // 5.415 = flown 5.217 + the standing +0.200 rapid
    // systematic, measured fresh).
    expect(est(elseRect(20, 16.49))).toBeCloseTo(5.414622955, 6);
    expect(est(elseRect(20, 40))).toBeCloseTo(11.682392055, 6);
  });

  test("else: non-rect bbox (circle) exact hit drops feed/span phantom", () => {
    expect(est(elseCircle())).toBeCloseTo(3.609237571, 6);
    expect(est(elseCircle(16.51, 8))).toBeCloseTo(9.458804765, 6);
  });

  test("else: bull pitch / wide-stepover pitch exact hits", () => {
    // pitch 1.175: (15.75/2 - 3.175)/1.175 = 4.
    expect(est(elseRect(20, 15.75), bull2)).toBeCloseTo(6.832753785, 6);
    expect(est(elseRect(20, 15.77), bull2)).toBeCloseTo(7.179474338, 6);
    // H15.73 re-pinned v426elsesliverring: d4 = 7.875 sits
    // 0.01 past half 7.865, sliver window (est 7.163 =
    // flown 6.966 + 0.197, measured fresh).
    expect(est(elseRect(20, 15.73), bull2)).toBeCloseTo(7.163479967, 6);
    // flatWide pitch capped at toolR 3.175: (19.05/2 - 3.175)/3.175 = 2.
    expect(est(elseRect(20, 19.05), { ...flat, stepover_mm: 3.81 }))
      .toBeCloseTo(5.435848266, 6);
  });

  test("else: allowance / overcut move genWallOff onto the exact hit", () => {
    // genWallOff 3.675: (17.51/2 - 3.675)/2.54 = 2.
    expect(est(elseRect(20, 17.51), flat, 0.5)).toBeCloseTo(4.867687899, 6);
    // genWallOff 3.175 - 0.5 - 0.01 = 2.665: (15.49/2 - 2.665)/2.54 = 2.
    expect(est(elseRect(20, 15.49), flat, 0, 0.5)).toBeCloseTo(5.271421204, 6);
  });

  test("one-ring degenerate: max(1, ...) floor retained, as slot", () => {
    // min/2 == wallOff: generator flies 0 rings; the count
    // floor prices 1 in slot/filled/else alike — unchanged.
    expect(est(filledLayer(6.35))).toBeCloseTo(7.735879, 6);
    expect(est(filledLayer(6.33))).toBeCloseTo(0, 6);
    expect(est(elseRect(20, 6.35))).toBeCloseTo(2.685478017, 6);
    expect(est(elseRect(20, 6.33))).toBeCloseTo(2.682819341, 6);
  });

  test("hostile bbox descriptors never invent rings (guarded, finite)", () => {
    for (const bbox of [
      [0, 0, NaN, 16.51], [0, 0, 20, -16.51], [0, 0, Infinity, 16.51],
    ] as [number, number, number, number][]) {
      const l = elseRect();
      l.est.bbox_mm = bbox;
      expect(est(l)).toBeCloseTo(6.780666667, 6);
    }
    const huge = elseRect(20000, 16510);
    expect(est(huge)).toBeCloseTo(2434.013333333, 6);
    const fNaN = filledLayer();
    fNaN.est.bbox_mm = [0, 0, 60, NaN];
    expect(est(fNaN)).toBeCloseTo(13.83043923, 6);
    const fHuge = filledLayer();
    fHuge.est.bbox_mm = [0, 0, 60000, 16510];
    expect(est(fHuge)).toBeCloseTo(13.83043923, 6);
  });
});
