// Filled-outline filleted-tip add-back (hairpintipouter §4.2,
// v426filledtipaddback).
//
// The raw-outline tip add-back (hairpinfilletedtip /
// hairpintipouter, DONE awaiting verification, not on this
// base) prices a tangent arc's flown offset length
// P - S*d + (2*tan(theta/2) - theta) * min(d, r) per convex
// arc, the same term uncapped per concave arc. The FILLED
// consumers never got it: estPocketFilled's ring lengths and
// the filled-child finish/island forms price the filled
// outline at the linear P_filled - S*d, under-pricing every
// ring/contour by the add-back. The filled geometry's arcs
// are not the raw outline's blind: an arc adjacent to a
// notch mouth is tangent to the slot side in the raw outline
// but kinked against the mouth segment once filled (probe:
// flown exceeds even the raw-arc form by 8.612 mm at
// d = 3.175 on the mouth-adjacent form), so the field is
// computed on the spliced (all candidate notches filled)
// outline and emitted only when every arc there is tangent
// and the filled miter sum is the record's shrink. Partial
// filling is then exact for a certified set: an arc adjacent
// to any candidate notch would kink in one of the two
// outlines, so a non-empty set has no notch-adjacent arc and
// the same arcs fly whichever subset fills (probe: two-notch
// RR, w4-only fill, err 0.000 at d = 1 / 3.175).
//
// Measured §0 (battery_v426filledtipaddback_2026-12-10.log,
// probes ~/workspace/tmp-scratch/v426filledtipaddback/
// probe{,2,3}.ts, generator offsetLoop on the filled
// outline, faithful 12-sample/edge loopShrink):
//   RR 40x30 r5 + top notch w4 depth10: P 151.416,
//   P_filled 131.416, S 8, tips 4x[pi/2, 5]; flown filled
//   err 0.000 at d 0.5..8.255 (d3.175: 111.467 vs linear
//   106.016). estPocketFilled EM6.35 base 22.944; ring
//   add-backs delta_k = 4*(2-pi/2)*min(d_k, 5) at
//   d_k = 3.175 + 2.54k (k 0..4) price +2.581 s on the
//   slice base; stacked cohort A interval/band model
//   re-prices the base 28.037 -> 22.944 and scales the
//   add-back with the surviving fraction: +2.366 s ->
//   25.310 (measured stacked, composition re-pin):
//   the ledge band straddles every ring (clip 20.700, two
//   equal runs), so each ring's feed delta is
//   2*(hypot((S_k+delta_k)/2, 3) - hypot(S_k/2, 3)) +
//   delta_k over 30 mm/s, S_k = L_k - 20.700. (M1 derived
//   +2.650 on a single-run assumption; corrected by this
//   derivation in M2, not re-pinned to the received value.)
//   RR 30x30 r5 child + notch: finish contour flown 91.467
//   vs linear 86.016, incr 6.596 -> 6.959; island child
//   rings (d_k as above, L_k = 111.416 - 8*d_k) incr
//   11.757 -> 13.265 (+1.508 derived ring by ring).
//   Mixed L (5 convex r2 + concave r3, bottom notch):
//   P_filled 154.420, S 8, signed tips; flown err 0.000 at
//   d 0.5..8.255 (d3.175: 131.950; convex-only form
//   over-prices by 1.363 there — the signed term is owed).
//   Finish incr 9.463 -> 9.658.
// Controls: sharp filled outline (no tips) exact linear;
// absent/hostile field = today; no notch filled for the
// tool = raw pricing, field ignored (the raw add-back is
// the sibling slices' consumer, not this one); Steiner
// baseline (degenerate shrink, or linear contour <= 0)
// stands without the add-back (hairpintipouter §4.3).
//
// Run: bun test lib/pipeline/filled_tip_addback.test.ts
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

const TIPS: [number, number][] = [
  [Math.PI / 2, 5],
  [Math.PI / 2, 5],
  [Math.PI / 2, 5],
  [Math.PI / 2, 5],
];
const NOTCH = {
  width_mm: 4,
  mouth_mm: 4,
  orig_mm: 24,
  bbox_mm: [18, 20, 22, 30] as [number, number, number, number],
};

function filledLayer(extra: Record<string, unknown> = {}): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 3,
    est: {
      area_mm2: 1100,
      perimeter_mm: 151.416,
      min_width_mm: 30,
      depth_mm: 3,
      bbox_mm: [0, 0, 40, 30],
      shrink: 8,
      loop_count: 1,
      notches: [NOTCH],
      ...extra,
    },
  } as PlanInputLayer;
}

function child(extra: Record<string, unknown> = {}) {
  return {
    bbox_mm: [35, 35, 65, 65] as [number, number, number, number],
    perimeter_mm: 131.416,
    shrink: 8,
    start_mm: [65, 50] as [number, number],
    collapse_mm: 3.026,
    notches: [
      { width_mm: 4, mouth_mm: 4, orig_mm: 24, bbox_mm: [48, 55, 52, 65] as [number, number, number, number] },
    ],
    ...extra,
  };
}

function layer(childRec?: ReturnType<typeof child>): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 3,
    est: {
      area_mm2: 3063.053,
      perimeter_mm: 251.327,
      min_width_mm: 15,
      depth_mm: 3,
      corner_angles_deg: [],
      bbox_mm: [10, 10, 90, 90],
      shrink: 6.283,
      loop_count: 1,
      notches: [],
      island_count: 1,
      islands: [
        {
          perim_mm: 157.08,
          bbox_mm: [25, 25, 75, 75] as [number, number, number, number],
          start_mm: [75, 50] as [number, number],
          outward_mm: [1, 0] as [number, number],
        },
      ],
      start_mm: [90, 50],
      winding_ccw: true,
      ...(childRec ? { child_outers: [childRec] } : {}),
    },
  } as PlanInputLayer;
}

const finishIncr = (c: ReturnType<typeof child>) =>
  estFinish(layer(c), tool, st) - estFinish(layer(), tool, st);
const pocketIncr = (c: ReturnType<typeof child>) =>
  estPocket(layer(c), tool, st, null, 0, 0) - estPocket(layer(), tool, st, null, 0, 0);

describe("filled tip add-back: estPocketFilled rings", () => {
  test("RR r5 notch: ring lengths carry the add-back", () => {
    // Base 22.944 (linear rings); derived +2.581 (§0).
    expect(estPocket(filledLayer({ filled_tip_arcs: TIPS }), tool, st, null, 0, 0))
      .toBeCloseTo(25.510, 3);
  });

  test("absent field: linear filled rings as today", () => {
    expect(estPocket(filledLayer(), tool, st, null, 0, 0)).toBeCloseTo(23.144, 3);
  });

  test("no notch filled for the tool: field ignored, raw pricing", () => {
    const raw = estPocket(filledLayer({ notches: [] }), tool, st, null, 0, 0);
    expect(
      estPocket(filledLayer({ notches: [], filled_tip_arcs: TIPS }), tool, st, null, 0, 0),
    ).toBeCloseTo(raw, 9);
  });

  test("hostile field prices as today", () => {
    for (const bad of [
      [[Math.PI, 5]],
      [[Math.PI / 2, -1]],
      [[Number.NaN, 5]],
      [[Math.PI / 2, 1e9]],
      "x",
      Array.from({ length: 65 }, () => [Math.PI / 2, 5]),
    ]) {
      expect(
        estPocket(filledLayer({ filled_tip_arcs: bad }), tool, st, null, 0, 0),
      ).toBeCloseTo(23.144, 3);
    }
  });
});

describe("filled tip add-back: filled-child finish contour", () => {
  test("RR r5 child: contour 86.016 -> flown 91.467", () => {
    expect(finishIncr(child({ filled_tip_arcs: TIPS }))).toBeCloseTo(6.959, 3);
  });

  test("mixed L child: signed arcs, concave term uncapped", () => {
    const ell = child({
      perimeter_mm: 174.42,
      filled_tip_arcs: [
        ...Array.from({ length: 5 }, () => [Math.PI / 2, 2] as [number, number]),
        [-Math.PI / 2, 3] as [number, number],
      ],
    });
    // Contour 129.020 + 2.929 = 131.949 = flown (§0).
    expect(finishIncr(ell)).toBeCloseTo(9.658, 3);
  });

  test("absent field: linear filled contour as today", () => {
    expect(finishIncr(child())).toBeCloseTo(6.596, 3);
  });

  test("notch too wide for the tool: raw contour, field ignored", () => {
    const wide = child({
      collapse_mm: 8.026,
      notches: [{ width_mm: 6.35, mouth_mm: 6.35, orig_mm: 24, bbox_mm: [48, 55, 52, 65] }],
      filled_tip_arcs: TIPS,
    });
    // Raw contour 131.416 - 8*3.175 = 106.016.
    const incr = (106.016 + Math.hypot(106.016, 3)) / 30 + 5 / 10 + (5 + 3 + 10) / 50;
    expect(finishIncr(wide)).toBeCloseTo(incr, 3);
  });

  test("Steiner baseline stands: degenerate shrink, no add-back", () => {
    const deg = child({ shrink: 7e15, filled_tip_arcs: TIPS });
    // Filled Steiner contour 111.416 - 2*pi*3.175 = 91.467
    // (coincidentally the flown RR contour at d <= r; the
    // r2-tips form below separates the two).
    expect(finishIncr(deg)).toBeCloseTo(6.959, 3);
    const deg2 = child({
      shrink: 7e15,
      filled_tip_arcs: Array.from({ length: 4 }, () => [Math.PI / 2, 2] as [number, number]),
    });
    expect(finishIncr(deg2)).toBeCloseTo(6.959, 3);
  });

  test("linear contour <= 0: Steiner stands, no add-back", () => {
    const steep = child({
      shrink: 36,
      filled_tip_arcs: Array.from({ length: 4 }, () => [Math.PI / 2, 2] as [number, number]),
    });
    expect(finishIncr(steep)).toBeCloseTo(6.959, 3);
  });

  test("hostile field prices as today", () => {
    for (const bad of [
      [[Math.PI, 5]],
      [[0, 5]],
      [[Math.PI / 2, 0]],
      [[-Math.PI, 5]],
      [[2.9, 1000]],
    ]) {
      expect(finishIncr(child({ filled_tip_arcs: bad }))).toBeCloseTo(6.596, 3);
    }
  });
});

describe("filled tip add-back: filled-child island rings", () => {
  test("RR r5 child: closed ring lengths carry the add-back", () => {
    // Base 11.757; derived +1.508 ring by ring (§0).
    expect(pocketIncr(child({ filled_tip_arcs: TIPS }))).toBeCloseTo(13.265, 3);
  });

  test("absent field: linear filled rings as today", () => {
    expect(pocketIncr(child())).toBeCloseTo(11.757, 3);
  });

  test("hostile field prices as today", () => {
    expect(pocketIncr(child({ filled_tip_arcs: [[Math.PI, 5]] }))).toBeCloseTo(11.757, 3);
    expect(pocketIncr(child({ filled_tip_arcs: [[Math.PI / 2, -5]] }))).toBeCloseTo(11.757, 3);
  });
});
