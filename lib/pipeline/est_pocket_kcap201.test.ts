// v426pocketkcap201 (islandkcap201 §4.3 residual): the
// generator's pocketRings pushes ring k=201 then breaks
// k>200 — at most 202 rings per loop fly, however large the
// pocket / fine the pitch. The island estimator caps its
// ring loop (k<=200 in base; islandkcap201 raises to 201),
// but the NON-island formula branches count rings uncapped:
// estPocketFilled rings, slot rings, else nRings (all
// ceil((half - wallOff)/pitch)), and the pocket exit-anchor
// march. A large pocket at fine pitch therefore prices
// hundreds of rings that never fly (err-charging).
//
// Measured on base 92adf0bd (probe
// ~/workspace/tmp-scratch/v426pocketkcap201/, EM1 toolR0.5
// pitch0.4 feed30 plunge10 stepdown3 depth3 gap5 unless
// noted; flown = pocketRings ring count/length):
//   else rect300: est 7515.727, flown 202 rings k<=201,
//     cut len 176628.8 (5887.627 s); priced 374 rings.
//   else rect170: est 2417.567, flown 202 (2386.293 s cut).
//   slot rect600x200: est 10010.727, flown 202
//     (8580.960 s cut); priced 249 rings.
//   filled EM6.35 stepover0.4 rect300 notch4: est
//     14647.653, flown 202 filled rings (5743.533 s ring
//     length; filled runs fly ramp+flat, ~2x); priced 368.
//   bull BR6.35R2 pitch1.175 rect600: est 10127.237,
//     flown 202 (9627.993 s cut).
//   else rect300 depth6: est 14994.731 (2 levels).
//   exit anchor rect300 collapse150: march 149.699 mm,
//     flown innermost ring start march 201*0.4=80.4
//     (+wallOff 0.5 = 80.9 from outline start).
// Controls (<=202 rings priced, cap must not move):
//   sq161.3 (201 rings) 2176.9402339350886, sq162.2
//   (exactly 202) 2201.24689929568, sq60 303.7273022342126.
// Hostile: NaN bbox 7540.7266666666665 (MRR path), huge
// 1e6 bbox 0 (descriptor guard) — unchanged by the cap.
// MRR area term: cutT=min(mrr, ring sum) on single-loop
// slot/else, so capping the ring sum caps the price; the
// pure-MRR multi-loop/no-structure form has no ring record
// to cap from (residual §4).
//
// Run: bun test lib/pipeline/est_pocket_kcap201.test.ts
import { describe, test, expect } from "bun:test";
import {
  estPocket,
  entryExit,
  makeBullNosePlanTool,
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
const tool = { ...makeEndmill(1, st), feed_mm_s: 30, plunge_mm_s: 10, stepover_mm: 0.4, stepdown_mm: 3 };

function rectLayer(W: number, H: number, depth = 3, extra: object = {}): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: {
      area_mm2: W * H,
      perimeter_mm: 2 * (W + H),
      min_width_mm: Math.min(W, H),
      depth_mm: depth,
      bbox_mm: [0, 0, W, H],
      shrink: 8,
      loop_count: 1,
      notches: [],
      start_mm: [0, 0],
      winding_ccw: true,
      ...extra,
    },
  } as PlanInputLayer;
}
const filledLayer = (s: number) =>
  rectLayer(s, s, 3, {
    area_mm2: s * s - 40,
    perimeter_mm: 4 * s + 20,
    notches: [{ width_mm: 4, mouth_mm: 4, orig_mm: 24, bbox_mm: [s / 2 - 2, s - 10, s / 2 + 2, s] }],
  });
const tool635 = { ...makeEndmill(6.35, st), feed_mm_s: 30, plunge_mm_s: 10, stepover_mm: 0.4, stepdown_mm: 3 };

describe("non-island pocket ring count caps at generator k201 (202 rings)", () => {
  test("else branch: rect300/170 price flown 202 rings, not 374/211", () => {
    const e300 = estPocket(rectLayer(300, 300), tool, st);
    expect(e300).toBeGreaterThan(5887.627); // flown cut
    expect(e300).toBeLessThan(6000); // + tail/feed/plunge/rapid
    expect(estPocket(rectLayer(170, 170), tool, st)).toBeLessThan(2450);
    expect(estPocket(rectLayer(300, 300, 6), tool, st)).toBeLessThan(12000);
  });

  test("slot branch: rect600x200 prices 202 rings, not 249", () => {
    const e = estPocket(rectLayer(600, 200), tool, st);
    expect(e).toBeGreaterThan(8580.96);
    expect(e).toBeLessThan(8800);
  });

  test("filled branch: EM6.35 rect300 notch prices 202 rings, not 368", () => {
    const e = estPocket(filledLayer(300), tool635, st);
    expect(e).toBeGreaterThan(5743.533);
    expect(e).toBeLessThan(12000); // filled runs fly ramp+flat (~2x cut len)
  });

  test("bull pitch: rect600 at floorR pitch caps too", () => {
    const bull = { ...makeBullNosePlanTool(6.35, 2, st), feed_mm_s: 30, plunge_mm_s: 10 };
    const e = estPocket(rectLayer(600, 600), bull, st);
    expect(e).toBeGreaterThan(9627.993);
    expect(e).toBeLessThan(9850);
  });

  test("exit anchor march caps at k201 ring start", () => {
    const layer = rectLayer(300, 300, 3, {
      loop_rings: [
        {
          collapse_mm: 150,
          perim_mm: 1200,
          shrink: 8,
          start_mm: [0, 0],
          offset_mm: [0.7071, 0.7071],
          outward_mm: [-0.7071, -0.7071],
          notches: [],
        },
      ],
    });
    const ee = entryExit({
      operation: "pocket",
      kind: "endmill",
      tool,
      seconds: 1,
      allowance_mm: 0,
      overcut_mm_per_side: 0,
      _L: layer,
      ...layer.est,
    } as never)!;
    // exit = start - (wallOff + 201*pitch) * v = -80.9 * v
    expect(ee.exit[0]).toBeCloseTo(-80.9 * 0.7071, 6);
    expect(ee.exit[1]).toBeCloseTo(-80.9 * 0.7071, 6);
  });

  test("controls at/below 202 rings byte-identical", () => {
    expect(estPocket(rectLayer(161.3, 161.3), tool, st)).toBeCloseTo(2176.9402339350886, 9);
    expect(estPocket(rectLayer(162.2, 162.2), tool, st)).toBeCloseTo(2201.24689929568, 9);
    expect(estPocket(rectLayer(60, 60), tool, st)).toBeCloseTo(303.7273022342126, 9);
  });

  test("hostile records unchanged; cross-shift repeat identical", () => {
    expect(estPocket(rectLayer(300, 300, 3, { bbox_mm: [0, 0, NaN, 300] }), tool, st)).toBeCloseTo(
      7540.7266666666665,
      9,
    );
    expect(estPocket(rectLayer(1e6, 1e6), tool, st)).toBe(0);
    const a = estPocket(rectLayer(300, 300), tool, st);
    expect(estPocket(rectLayer(300, 300), tool, st)).toBe(a);
  });
});
