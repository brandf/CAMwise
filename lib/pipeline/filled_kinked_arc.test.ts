// Mouth-adjacent / kinked filled arc (filledtipaddback §4.2,
// v426filledkinkedarc).
//
// When a notch fills, an arc tangent to the slot side is
// kinked against the mouth line in the filled outline. The
// tangent filled-tip form excludes such outlines whole (one
// kinked arc voids every arc's add-back) and the linear
// P_filled - shrink*d stands: mouth-adjacent r5 arc flown
// 132.429 vs linear 122.454 at d 3.175 (offsetLoop on the
// filled outline, probe ~/workspace/tmp-scratch/
// v426filledkinkedarc/probe2.ts; err 0.0000 for the regime
// formula below across r2/r5/r10, east/west/both mouths,
// slanted mouth, tangent corners, concave tangent arc, CW
// listing, second notch). Regimes per arc: intersect (offset
// line meets offset arc, d < r/2 here), detour (it misses —
// join arc sweep 2pi+delta around the mouth vertex), trim
// (neighbour lines cross and drop the arc), vanish-miter
// (d >= r, lines meet within join tolerance), vanish-detour
// (d >= r, parallel/out-of-tolerance lines — join arc around
// the arc-entry vertex). Tangent and concave arcs in the
// same outline ride the same whole-contour formula, so they
// keep their terms (isolation) and no signed delta is added
// twice. The correction applies only while every candidate
// notch fills for the tool (the record is computed on the
// all-candidate spliced outline) and only at d below the
// filled outline's collapse (filled_kink_dmax_mm), where
// the filled ring forms.
//
// Pins (EM6.35, feed 30, stepover 2.54, depth 3; derived
// from the flown contours + the entry models, probe7.ts):
//   estPocketFilled adj pocket: base 37.264 -> 42.362
//     (rings d 3.175/5.715/8.255 contour 132.429/127.693/
//     122.850 vs linear 122.454/102.134/81.814, clipped
//     20.7 straddle, two runs; deeper rings d >= dmax 9.619
//     stay linear).
//   filled-child finish incr: 9.025 -> 9.690 (contour
//     132.429 helical + flat + entry terms).
//   filled-child island incr: 19.729 -> 22.614 (closed
//     rings at the same three offsets, chain connectors).
//   tangent corners + mouth arc child finish: 8.596 ->
//     9.533 (contour 130.079 vs linear 116.016 — the three
//     tangent r5 corners keep their add-back inside the
//     whole-contour base).
//   concave tangent r3 + mouth arc child finish: 10.005 ->
//     10.580 (contour 145.778 vs linear 137.166, concave
//     arc priced once, signed form).
// Controls pass on base: absent record, hostile records,
// all-tangent record, partial fill (a second notch the tool
// does not fill), dmax at/below the offset.
//
// Run: bun test lib/pipeline/filled_kinked_arc.test.ts
// Suite-debt re-pin (2026-12-20): filled nominal APPROACH rapid 10mm/50=0.200 (d1880clip 2fe1ecca, decision 0194b6c5 E3-netted); pins predate it, fresh-measured.
import { describe, test, expect } from "bun:test";
import {
  estFinish,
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
const tool = makeEndmill(6.35, st);

// Mouth-adjacent r5 record: base 8.571 - shrink 8 = 0.571.
const REC = {
  filled_kink_base_delta: 0.571,
  filled_kink_arcs: [[1.570796, 5, 0, -1.570796, 13, 4]],
  filled_kink_dmax_mm: 9.619,
};
const NOTCH = {
  width_mm: 4, mouth_mm: 4, orig_mm: 24,
  bbox_mm: [18, 20, 22, 30] as [number, number, number, number],
};

function pocketLayer(extra: Record<string, unknown> = {}): PlanInputLayer {
  return {
    layer: "POCKET_D3.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 3,
    est: {
      area_mm2: 1250, perimeter_mm: 167.854, min_width_mm: 30,
      depth_mm: 3, bbox_mm: [0, 0, 40, 35], shrink: 8, loop_count: 1,
      notches: [NOTCH], ...extra,
    },
  } as PlanInputLayer;
}

function child(extra: Record<string, unknown> = {}) {
  return {
    bbox_mm: [35, 35, 70, 70] as [number, number, number, number],
    perimeter_mm: 167.854, shrink: 8,
    start_mm: [75, 50] as [number, number], collapse_mm: 3.026,
    notches: [{ ...NOTCH, bbox_mm: [53, 55, 57, 65] as [number, number, number, number] }],
    ...extra,
  };
}
function layer(c?: ReturnType<typeof child>): PlanInputLayer {
  return {
    layer: "POCKET_D3.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 3,
    est: {
      area_mm2: 3063.053, perimeter_mm: 251.327, min_width_mm: 15,
      depth_mm: 3, corner_angles_deg: [], bbox_mm: [10, 10, 90, 90],
      shrink: 6.283, loop_count: 1, notches: [], island_count: 1,
      islands: [{
        perim_mm: 157.08, bbox_mm: [25, 25, 75, 75],
        start_mm: [75, 50], outward_mm: [1, 0],
      }],
      start_mm: [90, 50], winding_ccw: true,
      ...(c ? { child_outers: [c] } : {}),
    },
  } as PlanInputLayer;
}
const finishIncr = (c: ReturnType<typeof child>) =>
  estFinish(layer(c), tool, st) - estFinish(layer(), tool, st);
const pocketIncr = (c: ReturnType<typeof child>) =>
  estPocket(layer(c), tool, st, null, 0, 0) - estPocket(layer(), tool, st, null, 0, 0);

describe("filled kinked arc: estPocketFilled rings", () => {
  test("mouth-adjacent arc rings price the flown contour", () => {
    // Stacked re-pin (cohort D): cohort A filled pricing moved
    // the base; delta measured fresh on the stacked tree.
    expect(estPocket(pocketLayer(), tool, st, null, 0, 0)).toBeCloseTo(29.19, 2);
    expect(estPocket(pocketLayer(REC), tool, st, null, 0, 0)).toBeCloseTo(33.74, 2);
  });

  test("partial fill keeps linear (record is all-candidate)", () => {
    const wide = {
      width_mm: 8, mouth_mm: 8, orig_mm: 24,
      bbox_mm: [4, 22, 12, 30] as [number, number, number, number],
    };
    const partial = pocketLayer({ notches: [NOTCH, wide] });
    const partialRec = pocketLayer({ notches: [NOTCH, wide], ...REC });
    expect(estPocket(partialRec, tool, st, null, 0, 0))
      .toBeCloseTo(estPocket(partial, tool, st, null, 0, 0), 9);
  });

  test("hostile / all-tangent / past-collapse records price as today", () => {
    const base = estPocket(pocketLayer(), tool, st, null, 0, 0);
    const hostile: Record<string, unknown>[] = [
      { ...REC, filled_kink_base_delta: NaN },
      { ...REC, filled_kink_base_delta: 1e9 },
      { ...REC, filled_kink_arcs: [[1.570796, 5, 0, 0, 13, 4]] },
      { ...REC, filled_kink_arcs: [[1.570796, -5, 0, -1.570796, 13, 4]] },
      { ...REC, filled_kink_arcs: [[7, 5, 0, -1.570796, 13, 4]] },
      { ...REC, filled_kink_arcs: Array(65).fill(REC.filled_kink_arcs[0]) },
      { ...REC, filled_kink_arcs: "x" },
      { ...REC, filled_kink_dmax_mm: NaN },
      { ...REC, filled_kink_dmax_mm: 0 },
      { ...REC, filled_kink_dmax_mm: 3.0 },
    ];
    for (const h of hostile) {
      expect(estPocket(pocketLayer(h), tool, st, null, 0, 0)).toBeCloseTo(base, 9);
    }
  });
});

describe("filled kinked arc: filled-child finish / island", () => {
  test("child finish contour prices the detour", () => {
    expect(finishIncr(child())).toBeCloseTo(9.025, 2);
    expect(finishIncr(child(REC))).toBeCloseTo(9.690, 2);
  });

  test("child island closed rings price the detour", () => {
    expect(pocketIncr(child())).toBeCloseTo(19.729, 2);
    expect(pocketIncr(child(REC))).toBeCloseTo(22.614, 2);
  });

  test("tangent corners keep their term (isolation)", () => {
    const trec = {
      filled_kink_base_delta: -0.717,
      filled_kink_arcs: [
        [1.570796, 5, 0, 0, 30, 30],
        [1.570796, 5, 0, -1.570796, 13, 4],
        [1.570796, 5, 0, 0, 13, 20],
        [1.570796, 5, 0, 0, 20, 30],
      ],
      filled_kink_dmax_mm: 9.619,
    };
    const c = (extra: Record<string, unknown> = {}) =>
      child({ perimeter_mm: 161.416, ...extra });
    expect(finishIncr(c())).toBeCloseTo(8.596, 2);
    expect(finishIncr(c(trec))).toBeCloseTo(9.533, 2);
  });

  test("concave tangent arc priced once (signed, no double delta)", () => {
    const crec = {
      filled_kink_base_delta: 1.0,
      filled_kink_arcs: [
        [1.570796, 5, 0, -1.570796, 13, 4],
        [-1.570796, 3, 0, 0, 5, 5],
      ],
      filled_kink_dmax_mm: 5.0,
    };
    const c = (extra: Record<string, unknown> = {}) =>
      child({ perimeter_mm: 182.566, bbox_mm: [35, 35, 75, 73], ...extra });
    expect(finishIncr(c())).toBeCloseTo(10.005, 2);
    expect(finishIncr(c(crec))).toBeCloseTo(10.580, 2);
  });

  test("hostile child records price as today", () => {
    const baseF = finishIncr(child());
    const baseP = pocketIncr(child());
    for (const h of [
      { ...REC, filled_kink_base_delta: Infinity },
      { ...REC, filled_kink_arcs: [[1.570796, 5, 0, 0, 13, 4]] },
      { ...REC, filled_kink_dmax_mm: -1 },
      {
        ...REC,
        notches: [
          { ...NOTCH, bbox_mm: [53, 55, 57, 65] },
          { width_mm: 8, mouth_mm: 8, orig_mm: 24, bbox_mm: [40, 57, 48, 65] },
        ],
      },
    ]) {
      // The partial-fill case changes the filled perimeter
      // itself, so it is compared against its own no-record
      // price, not the single-notch base.
      const own = finishIncr(child({ notches: (h as { notches?: unknown }).notches ?? child().notches }));
      expect(finishIncr(child(h))).toBeCloseTo(
        (h as { notches?: unknown }).notches ? own : baseF, 9);
      if (!(h as { notches?: unknown }).notches) {
        expect(pocketIncr(child(h))).toBeCloseTo(baseP, 9);
      }
    }
  });
});
