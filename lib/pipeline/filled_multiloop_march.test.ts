// Merged multi-loop filled pockets: per-loop filled trim
// knots in the aggregate ring march (filledtrimknots §4.2,
// v426filledmultiloopmarch).
//
// The filled branch (estPocketFilled) is single-contour, so a
// merged layer (contours > 1) with ledge-filled loops falls
// through to the aggregate consumers: the slot ring march
// (merged perim - sFactor*d), the else MRR, the per-loop tail
// (filled loops skipped — their runs flatten every level),
// and the entry count (one per cutting loop). None read the
// per-loop filled_trim_events the classifier rides on
// loop_rings (filledtrimknots), so a filled loop whose filled
// outline trims (spike/tab elsewhere on the loop) marches at
// the linear filled length in the aggregate even though the
// single-contour branch prices the true contour P(d).
//
// Census (battery_v426filledmultiloopmarch_2026-12-10.log §0,
// probe ~/workspace/tmp-scratch/v426filledmultiloopmarch/):
// two filled loops — spike+slot (pFilled 258.033, shrink
// 64.131, P(3.175) 174.635 vs linear 54.417) and tab+slot
// (pFilled 240, shrink 8, P(6.35) 150.713 vs linear 189.200),
// merged perim 554.033, shrink 72.131, min_width 12 (slot
// branch, 2 rings at EM6.35 pitch 2.54, 1 ring at EM12.7).
// Base prices the knots exactly as absent: EM6.35 39.656,
// EM12.7 23.041, else-branch 34.607.
//
// Fix form: delta, not replacement. The aggregate march is a
// calibrated bundle on the RAW merged perimeter (ring0LoopLens
// note: phantom lengths compensate unpriced filled-run
// flats), so the march keeps today's length and adds only
// the trim deviation the bundle never priced, per filled
// loop: P_i(d) - max(0, pFilled_i - shrink_i*d), summed over
// loops, at each march offset (ring 0 ramp lens per loop,
// rings k>=1 on the merged length). Absent field on a filled
// loop is measured-linear / pre-field (delta 0, the
// classifier's conditional emission); incomplete loop_rings
// (count/perim-sum mismatch) or any hostile knot record
// keeps the whole aggregate linear, byte-identical. Else
// (pure MRR, no march), tail (filled skipped) and entry
// (run count, not contour length) do not move.
//
// Hand-derived expectations (probe2.ts): EM6.35 delta0 =
// 120.218 (spike; tab before its knot), delta1 at d=5.715 =
// 154.300; cut delta = (2*154.300 + 2*(hypot(82.417+120.218,
// 3) - hypot(82.417, 3))) / 30 = 18.299 -> 57.955. EM12.7
// ring 0 only: spike delta 149.216 on its clamped 0 lens,
// tab delta -38.487 on 217.200; cut delta 7.184 -> 30.226.
//
// Run: bun test lib/pipeline/filled_multiloop_march.test.ts
// Suite-debt re-pin (2026-12-20): filled nominal APPROACH rapid 10mm/50=0.200 (d1880clip 2fe1ecca, decision 0194b6c5 E3-netted); pins predate it, fresh-measured.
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
const st = toolplanSettings(CFG);
st._part_z_top = {};
const em635 = makeEndmill(6.35, st);
const em127 = makeEndmill(12.7, st);

const NOTCH = {
  width_mm: 4,
  mouth_mm: 4,
  orig_mm: 32,
  bbox_mm: [10, 0, 14, 14] as [number, number, number, number],
};
const SPIKE_KNOTS = [
  { min_dia_mm: 4.001, perim_mm: 258.033, events: [[3.175, 174.635, -8.006]] },
];
const TAB_KNOTS = [
  { min_dia_mm: 4.001, perim_mm: 240, events: [[6.35, 150.713, -8.0]] },
];

function layer(
  spikeExtra: Record<string, unknown> = {},
  tabExtra: Record<string, unknown> = {},
  opts: { area?: number; rings?: number } = {},
): PlanInputLayer {
  const perim = 286.033 + 268;
  const rings = [
    {
      perim_mm: 286.033, shrink: 64.131, notches: [NOTCH],
      collapse_mm: 20, start_mm: [0, 20], ...spikeExtra,
    },
    {
      perim_mm: 268, shrink: 8, notches: [NOTCH],
      collapse_mm: 20, start_mm: [80, 20], ...tabExtra,
    },
  ];
  return {
    layer: "POCKET_D6.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 6,
    est: {
      area_mm2: opts.area ?? (perim * 12) / 2,
      perimeter_mm: perim,
      min_width_mm: 12,
      depth_mm: 6,
      bbox_mm: [0, 0, 140, 70],
      shrink: 64.131 + 8,
      loop_count: 2,
      notches: [NOTCH, NOTCH],
      loop_rings: rings.slice(0, opts.rings ?? 2),
    },
  } as PlanInputLayer;
}
const bothKnots = () =>
  layer(
    { filled_trim_events: SPIKE_KNOTS },
    { filled_trim_events: TAB_KNOTS },
  );

describe("filled multi-loop march: slot aggregate reads per-loop knots", () => {
  test("EM6.35: spike trim deviation marches (39.656 -> 57.955)", () => {
    expect(estPocket(bothKnots(), em635, st)).toBeCloseTo(57.955, 3);
  });

  test("EM12.7: spike + tab deviations net on ring 0 (23.041 -> 30.226)", () => {
    expect(estPocket(bothKnots(), em127, st)).toBeCloseTo(30.226, 3);
  });

  test("one filled loop absent (measured-linear) still marches the other", () => {
    // Tab delta is 0 at EM6.35's offsets, so spike-only
    // records price the complete-records total.
    expect(
      estPocket(layer({ filled_trim_events: SPIKE_KNOTS }), em635, st),
    ).toBeCloseTo(57.955, 3);
  });

  test("absent field: today's aggregate, byte-identical", () => {
    expect(estPocket(layer(), em635, st)).toBeCloseTo(39.656, 3);
    expect(estPocket(layer(), em127, st)).toBeCloseTo(23.041, 3);
  });

  test("measured-linear records (events []): today's aggregate", () => {
    const lin = (perim_mm: number) => [
      { min_dia_mm: 4.001, perim_mm, events: [] },
    ];
    expect(
      estPocket(
        layer(
          { filled_trim_events: lin(258.033) },
          { filled_trim_events: lin(240) },
        ),
        em635, st,
      ),
    ).toBeCloseTo(39.656, 3);
  });

  test("incomplete loop_rings: knots never price, aggregate as today", () => {
    expect(
      estPocket(
        layer(
          { filled_trim_events: SPIKE_KNOTS },
          { filled_trim_events: TAB_KNOTS },
          { rings: 1 },
        ),
        em635, st,
      ),
    ).toBeCloseTo(46.286, 3);
  });

  test("hostile knot records keep the whole aggregate linear", () => {
    const hostile: unknown[] = [
      "x",
      [{ min_dia_mm: Number.NaN, perim_mm: 258.033, events: [[3.175, 174.635, -8]] }],
      [{ min_dia_mm: 4.001, perim_mm: 258.033, events: [[-1, 174.635, -8]] }],
      [{ min_dia_mm: 4.001, perim_mm: 258.033, events: [[3.175, 1e9, -8]] }],
      [{ min_dia_mm: 4.001, perim_mm: 258.033, events: [[3.175, 174.635, Number.POSITIVE_INFINITY]] }],
      [{ min_dia_mm: 4.001, perim_mm: 999, events: [[3.175, 174.635, -8]] }],
      [{ min_dia_mm: 4.001, perim_mm: 258.033, events: [[3.175, 174.635]] }],
      [{ min_dia_mm: 4.001, perim_mm: 258.033, events: [[6.35, 150, -8], [3.175, 174.635, -8]] }],
      [{ min_dia_mm: 4.001, perim_mm: 258.033, events: "x" }],
    ];
    for (const h of hostile) {
      expect(
        estPocket(
          layer(
            { filled_trim_events: h },
            { filled_trim_events: TAB_KNOTS },
          ),
          em635, st,
        ),
      ).toBeCloseTo(39.656, 3);
    }
  });

  test("else branch (pure MRR, no march): knots do not move it", () => {
    const els = layer(
      { filled_trim_events: SPIKE_KNOTS },
      { filled_trim_events: TAB_KNOTS },
      { area: 1000 },
    );
    expect(estPocket(els, em635, st)).toBeCloseTo(34.607, 3);
  });

  test("single-contour filled absent field: byte-identical", () => {
    const single = {
      layer: "POCKET_D6.00",
      operation: "pocket",
      part: "P01",
      start_depth: 0,
      cut_depth: 6,
      est: {
        area_mm2: 2400,
        perimeter_mm: 286.033,
        min_width_mm: 40,
        depth_mm: 6,
        bbox_mm: [0, 0, 60, 70],
        shrink: 64.131,
        loop_count: 1,
        notches: [NOTCH],
        loop_rings: [
          { perim_mm: 286.033, shrink: 64.131, notches: [NOTCH], collapse_mm: 20 },
        ],
      },
    } as PlanInputLayer;
    // Stacked re-pin (cohort D): large-shrink filled pricing
    // moved in cohort A; measured fresh on the stacked tree.
    expect(estPocket(single, em635, st)).toBeCloseTo(29.391, 3);
  });
});
