// v426filledislandcontours (ramphoriz §4.5 re-prime):
// "filled branch prices no island contours" — REFUTED on
// base ce75833 by census (Dec 11, 2026). The residual was
// closed after priming by v426filledisland (d5d4cd1, in
// HEAD ancestry: one re-entered contour run per island per
// level in estPocketFilled), then composed by
// v426filledislandclip (rings clip against islands,
// interval model), v426filledvanishentry (runs vanish:
// first contour flat-only) and
// v426plungefallthroughentries (dispatch-fail forms price
// contour entries). This file is the decision pin: census
// forms not already pinned exactly elsewhere, flown-
// anchored where the generator form is buildable. No
// mechanism change; a future regression that drops the
// contour term fails here by seconds, not by pin drift.
//
// Census (probe ~/workspace/tmp-scratch/
// v426filledislandcontours/census.ts; 60x40 top-edge 2x4
// slot ledge [29,36,31,40], depth 6, EM6.35 feed 30 /
// plunge 10 / stepdown 3 / stepover 2.54 / gap 5; flown =
// buildPocket moves, rapid 50 / vertical feed at plunge /
// other feed 3D at feed):
//   filled-only       flown 117.705  est 118.102 (+0.397)
//   +dia12 c(14,14)   flown 127.468  est 128.166 (+0.698)
//   +dia20 centre     flown 121.565  est 122.424 (+0.859)
//   +rect [20,12,40,28] flown 118.181 est 120.083 (+1.902)
//   +2 islands        flown 155.072  est 156.370 (+1.298)
//   +dia12 allow 0.5  flown 122.917  est 123.553 (+0.636)
// The dia-12 contour alone is 57.648 mm (perim + Steiner),
// 3.846 s/level of ramp+flat cut — priced, not missing.
// Bench stored jobs: 348 est layers scanned (incl. part
// manifests), 12 notch, 0 island, 0 both — zero production
// combo; five-job delta of this slice is zero by
// construction (test + comment only).
// Dispatch-fail forms (loop_count 2 / no shrink / no bbox)
// do not reach the filled branch: the island delta there
// is exactly the fallthrough contour-entry term (2.080 s
// hand form below); contour cut length stays in the
// generic MRR/slot bundle — plungefallthroughentries §4.2,
// filed there, not re-fixed here. Filled child hosting
// the island: contour priced by the island branch, child
// runs unclipped — fillednotchrunclip §4.2, filed there.
//
// Run: bun test lib/pipeline/filled_island_contours_census.test.ts (pure).
// Suite-debt chunk M: census pins at d1880clip
// composition; two-island est 155.365 nearer flown
// 155.072 than prior pin 156.370.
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
const tool = makeEndmill(6.35, st);

const FILLED: PlanInputLayer["est"] = {
  area_mm2: 2392, perimeter_mm: 208, min_width_mm: 40, depth_mm: 6,
  bbox_mm: [0, 0, 60, 40], shrink: 8, loop_count: 1,
  notches: [{ width_mm: 2, mouth_mm: 2, orig_mm: 10, bbox_mm: [29, 36, 31, 40] }],
};
const ISL1 = {
  perim_mm: 12 * Math.PI, bbox_mm: [8, 8, 20, 20] as [number, number, number, number],
  start_mm: [20, 14] as [number, number], outward_mm: [1, 0] as [number, number],
};
const ISL2 = {
  perim_mm: 8 * Math.PI, bbox_mm: [44, 26, 52, 34] as [number, number, number, number],
  start_mm: [52, 30] as [number, number], outward_mm: [1, 0] as [number, number],
};

function layer(est: PlanInputLayer["est"], depth = 6): PlanInputLayer {
  return {
    layer: "X", part: "P", operation: "pocket",
    start_depth: 0, cut_depth: depth, est: { ...est, depth_mm: depth },
  };
}

describe("filled+island census decision pin (v426filledislandcontours)", () => {
  test("two islands: both contours priced, est near flown 155.072", () => {
    const got = estPocket(
      layer({ ...FILLED, island_count: 2, islands: [ISL1, ISL2] }), tool, st,
    );
    expect(got).toBeCloseTo(155.365216038141, 6);
    expect(Math.abs(got - 155.072)).toBeLessThan(2.0);
    // Dropping either contour term would move this by >3 s.
    expect(got).toBeGreaterThan(
      estPocket(layer({ ...FILLED, island_count: 1, islands: [ISL1] }), tool, st) + 3,
    );
  });

  test("allowance 0.5: contour widens, est near flown 122.917", () => {
    const got = estPocket(
      layer({ ...FILLED, island_count: 1, islands: [ISL1] }), tool, st, null, 0.5,
    );
    expect(got).toBeCloseTo(123.55741986761937, 6);
    expect(Math.abs(got - 122.917)).toBeLessThan(2.0);
  });

  test("partial last level / shallow: contour entry plunge composes", () => {
    // Depth 7 = 3 levels, last step 1 mm (entryZ shallower
    // on the partial level); depth 1.5 = single shallow
    // level, ramp drop = depth. Exact pins measured fresh.
    expect(estPocket(layer({ ...FILLED, island_count: 1, islands: [ISL1] }, 7), tool, st))
      .toBeCloseTo(195.2826740697374, 6);
    expect(estPocket(layer({ ...FILLED, island_count: 1, islands: [ISL1] }, 1.5), tool, st))
      .toBeCloseTo(61.79354148799432, 6);
  });

  test("hostile island records price filled-only, byte-identical", () => {
    const filledOnly = estPocket(layer(FILLED), tool, st);
    const bogus = [
      { ...ISL1, perim_mm: NaN },
      { ...ISL1, perim_mm: -5 },
      { ...ISL1, perim_mm: 1e9 },
      { ...ISL1, perim_mm: Infinity },
      { ...ISL1, bbox_mm: [NaN, 8, 20, 20] as [number, number, number, number] },
      { ...ISL1, start_mm: [Infinity, 14] as [number, number] },
    ];
    for (const isl of bogus) {
      const got = estPocket(layer({ ...FILLED, island_count: 1, islands: [isl] }), tool, st);
      expect(Number.isFinite(got)).toBe(true);
      expect(got).toBe(filledOnly);
    }
  });

  test("dispatch-fail multi-loop: island delta is the entry term only", () => {
    // loop_count 2 never reaches estPocketFilled; the
    // fallthrough prices contour entries (plunge to entryZ
    // + retract + nominal approach per level), contour cut
    // length stays in the generic bundle (filed residual).
    const noIsl = estPocket(layer({ ...FILLED, loop_count: 2 }), tool, st);
    const withIsl = estPocket(
      layer({ ...FILLED, loop_count: 2, island_count: 1, islands: [ISL1] }), tool, st,
    );
    let hand = 0;
    for (let li = 0; li < 2; li++) {
      const levelDepth = Math.min((li + 1) * 3, 6);
      const prevDepth = li === 0 ? 0 : Math.min(li * 3, 6);
      const entryDepth = Math.min(prevDepth, Math.max(0, levelDepth - 3));
      hand += (5 + entryDepth) / 10 + (5 + levelDepth + 10) / 50;
    }
    expect(hand).toBeCloseTo(2.08, 9);
    expect(withIsl - noIsl).toBeCloseTo(hand, 9);
  });

  test("cross-shift: repeat identical, est unmutated, old record identical", () => {
    const est = { ...FILLED, island_count: 1, islands: [ISL1] };
    const snap = JSON.stringify(est);
    const a = estPocket(layer(est), tool, st);
    const b = estPocket(layer(est), tool, st);
    expect(a).toBe(b);
    expect(JSON.stringify(est)).toBe(snap);
    // Stored record predating island fields: filled-only.
    expect(estPocket(layer(FILLED), tool, st)).toBeCloseTo(118.30218748615303, 6);
  });
});
