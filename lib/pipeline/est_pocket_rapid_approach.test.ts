// v426bullrapidsystematic (bullpitchisland §4.6 +
// bullslotpitch §4.7 residual): the pocket estimator stands
// +0.200 s concentric / +0.216 eccentric (island) and
// +0.200 slot / +0.202 else over flown nominal, pre-existing,
// not pitch. DECISION PIN — premise refuted as an over-price:
// the constant is exactly one nominal first-approach rapid,
// APPROACH_MM (10 mm) / RAPID_MM_S (50) = 0.200 s, priced
// once per pocket operation (island: level 0 entry 0 only;
// slot/else: level 0 only, span/true starts after). The
// source probes' flown() excludes the generator's first
// rapid (the approach from the previous operation's end,
// invisible to a layer estimator), so est - flownExclFirst
// must carry it. At plan level E3 nets it exactly:
// pricedTravelSeconds subtracts APPROACH_MM/RAPID_MM_S per
// approach-carrying entry and adds the true inter-operation
// jump, so removing it from estPocket would under-price
// every approach by 0.200 s/op and double-subtract in E3.
// No mechanism change; these pins keep the accounting honest.
//
// Census on base ce75833 (probe
// ~/workspace/tmp-scratch/v426bullrapidsystematic/probe.ts,
// generator envelope, feed 30 plunge 10 rapid 50, gap 5,
// stepover 2.54 stepdown 3; flown excludes first rapid):
//   concentric R40/R25 d3: flat diff +0.200148, bull R2
//     +0.200281, bull rc3.0 (floorR 0.175) +0.201648;
//     d8 (3 levels): +0.200432 / +0.200830 / +0.204932 —
//     constant per operation, NOT per level/ring.
//   eccentric R40/R15@(60,50) d3: flat +0.207206, bull R2
//     +0.215731 (the filed +0.216), rc3.0 +0.302889;
//     d8: +0.221606 / +0.247182 / +0.508655 — the excess
//     over 0.200 scales with clipped-run entries/levels
//     (connector/feed approximation), not the rapid term:
//     later horizontals price true start-to-start.
//   slot 80x12: diff +0.200000 EXACT, flat/bull R2/rc3.0,
//     d3 and d8 — every non-approach term is exact here.
//   else R40 d3: flat +0.201741 (filed +0.202), bull R2
//     +0.203794, rc3.0 +1.738533; d8 +0.205212 / +0.211369
//     / +4.878588. Flown rapid is one 8 mm retract; est
//     rapid is retract + approach, so the rapid excess is
//     exactly 0.200 and the rest is cut/feed-term (tiny-
//     floorR else: MRR/feed form, filed residual §4).
//
// Run: bun test lib/pipeline/est_pocket_rapid_approach.test.ts
import { describe, test, expect } from "bun:test";
import {
  estPocket,
  makeBullNosePlanTool,
  makeEndmill,
  pricedTravelSeconds,
  toolplanSettings,
  type AssignedEntry,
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
const flat = makeEndmill(6.35, st);
const bull2 = makeBullNosePlanTool(6.35, 2, st);
const bullTiny = makeBullNosePlanTool(6.35, 3.0, st); // floorR 0.175

function concentric(d: number): PlanInputLayer {
  return {
    layer: "POCKET", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: d,
    est: {
      area_mm2: 3063.053, perimeter_mm: 251.327, min_width_mm: 15,
      depth_mm: d, corner_angles_deg: [], bbox_mm: [10, 10, 90, 90],
      shrink: 6.283, loop_count: 1, notches: [], island_count: 1,
      islands: [{ perim_mm: 157.08, bbox_mm: [25, 25, 75, 75], start_mm: [75, 50], outward_mm: [1, 0] }],
      start_mm: [90, 50], winding_ccw: true,
    },
  } as PlanInputLayer;
}
function eccentric(d: number): PlanInputLayer {
  return {
    layer: "POCKET", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: d,
    est: {
      area_mm2: 4319.69, perimeter_mm: 251.327, min_width_mm: 15,
      depth_mm: d, corner_angles_deg: [], bbox_mm: [10, 10, 90, 90],
      shrink: 6.283, loop_count: 1, notches: [], island_count: 1,
      islands: [{ perim_mm: 94.248, bbox_mm: [45, 35, 75, 65], start_mm: [75, 50], outward_mm: [1, 0] }],
      start_mm: [90, 50], winding_ccw: true,
    },
  } as PlanInputLayer;
}
function slot(d: number): PlanInputLayer {
  return {
    layer: "POCKET", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: d,
    est: {
      area_mm2: 960, perimeter_mm: 184, min_width_mm: 12,
      depth_mm: d, corner_angles_deg: [90, 90, 90, 90],
      bbox_mm: [10, 44, 90, 56], shrink: 8, loop_count: 1,
      notches: [], start_mm: [10, 44], winding_ccw: true,
    },
  } as PlanInputLayer;
}
function elsePocket(d: number): PlanInputLayer {
  return {
    layer: "POCKET", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: d,
    est: {
      area_mm2: 5026.548, perimeter_mm: 251.327, min_width_mm: 80,
      depth_mm: d, corner_angles_deg: [], bbox_mm: [10, 10, 90, 90],
      shrink: 6.283, loop_count: 1, notches: [],
      start_mm: [90, 50], winding_ccw: true,
    },
  } as PlanInputLayer;
}

describe("pocket rapid systematic: one nominal approach, E3-netted (decision pin)", () => {
  // Flown constants: generator envelope on ce75833, first
  // rapid excluded (probe.ts). est - flown = 0.200 + the
  // form's non-rapid excess documented in the header.
  test("concentric island: +0.200 approach, excess < 0.001 at d3", () => {
    expect(estPocket(concentric(3), flat, st, null, 0, 0) - 48.769204).toBeCloseTo(0.200148, 5);
    expect(estPocket(concentric(3), bull2, st, null, 0, 0) - 75.929008).toBeCloseTo(0.200281, 5);
    // Depth 8 = 3 levels: still one approach, not three.
    expect(estPocket(concentric(8), flat, st, null, 0, 0) - 133.248031).toBeCloseTo(0.200432, 5);
    expect(estPocket(concentric(8), bullTiny, st, null, 0, 0) - 1072.506195).toBeCloseTo(0.204932, 5);
  });

  test("eccentric island: filed +0.216 = 0.200 approach + clipped-run excess", () => {
    expect(estPocket(eccentric(3), flat, st, null, 0, 0) - 88.772526).toBeCloseTo(0.207206, 5);
    expect(estPocket(eccentric(3), bull2, st, null, 0, 0) - 165.876951).toBeCloseTo(0.215731, 5);
    expect(estPocket(eccentric(8), bull2, st, null, 0, 0) - 500.891272).toBeCloseTo(0.247182, 5);
  });

  test("slot: exactly +0.200000 every tool/depth (flat rapids unmoved)", () => {
    expect(estPocket(slot(3), flat, st, null, 0, 0) - 15.963349).toBeCloseTo(0.2, 6);
    expect(estPocket(slot(3), bull2, st, null, 0, 0) - 20.978392).toBeCloseTo(0.2, 6);
    expect(estPocket(slot(3), bullTiny, st, null, 0, 0) - 89.606272).toBeCloseTo(0.2, 6);
    expect(estPocket(slot(8), flat, st, null, 0, 0) - 38.519873).toBeCloseTo(0.2, 6);
    expect(estPocket(slot(8), bullTiny, st, null, 0, 0) - 259.46335).toBeCloseTo(0.2, 6);
  });

  test("else: +0.202 flat; tiny-floorR excess is cut/feed, rapid still 0.200", () => {
    expect(estPocket(elsePocket(3), flat, st, null, 0, 0) - 69.390224).toBeCloseTo(0.201741, 5);
    expect(estPocket(elsePocket(3), bull2, st, null, 0, 0) - 134.329597).toBeCloseTo(0.203794, 5);
    // Cohort F stack re-pin: bullmrrwallband's pure-MRR
    // tile (same cohort) prices the rc3.0 else traversal,
    // so the excess over flown is 0.223 — the 0.200
    // approach plus 0.023 residual (was 1.739 pre-tile).
    expect(estPocket(elsePocket(3), bullTiny, st, null, 0, 0) - 823.422459).toBeCloseTo(0.223136, 5);
  });

  test("hostile descriptor: absent/NaN corner radius invents no rapid", () => {
    const noRc: any = { ...bull2 };
    delete noRc.corner_radius_mm;
    const nanRc: any = { ...bull2, corner_radius_mm: NaN };
    for (const t of [noRc, nanRc]) {
      const v = estPocket(slot(3), t, st, null, 0, 0);
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThan(0);
    }
  });

  test("cross-shift: E3 nets the approach across sequential pocket ops", () => {
    const pocket = (cx: number): AssignedEntry =>
      ({
        layer: `POCKET_${cx}`,
        operation: "pocket",
        tool: flat,
        tool_id: flat.id,
        kind: "rough",
        note: "",
        seconds: 10,
        allowance_mm: 0,
        overcut_mm_per_side: 0,
        depends_on_entry: null,
        _L: {
          layer: `POCKET_${cx}`,
          operation: "pocket",
          start_depth: 0,
          cut_depth: 3,
          est: { bbox_mm: [cx - 10, 40, cx + 10, 60] },
        },
      }) as AssignedEntry;
    // One op: travel 0 by convention, priced -0.200 cancels
    // the +0.200 inside estPocket. Two ops 100 mm apart:
    // true jump 100/50 = 2.000, net of two approaches 1.600;
    // plus the two in-est approaches the plan prices the
    // jump exactly once at its true length.
    const one = pricedTravelSeconds([pocket(50)]);
    expect(one.firstApproachCount).toBe(1);
    expect(one.travelPricedS).toBeCloseTo(-0.2, 9);
    const two = pricedTravelSeconds([pocket(50), pocket(150)]);
    expect(two.travelMm).toBeCloseTo(100, 9);
    expect(two.firstApproachCount).toBe(2);
    expect(two.travelPricedS).toBeCloseTo(1.6, 9);
    expect(two.travelPricedS + 2 * 0.2).toBeCloseTo(2.0, 9);
  });
});
