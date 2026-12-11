// estPocketIsland rect-outer admission vs a proven-concave
// island (ringclipbboxcircle §4.2, v426ringclipconcaveveto).
//
// An L island's perimeter equals its bbox rectangle's
// (bbox 30x20, perim 100 for every notch size), so the
// rect-outer admission's perim proof reads it as a rectangle
// and classifyRect clips rings against the full bbox keep
// zone. The record DOES prove concavity where the classifier
// emitted contour_factor below the 2*pi cap (L 5.854, plus
// 4.566; rect/circle 6.283) or a kink_joins_out entry (a
// rectangle has none) — but the notch size/position is not
// in the record, so no shape-true clip is derivable.
//
// Census (battery log §0, EM6.35, depth 3, flown = pocketRings
// runs priced with the estimator's entry model): rect-clip
// always underprices (its keep zone is a superset of the
// island's), and the MRR/slot fallback a veto would refuse
// to also underprices — which one is closer flips with
// geometry. Large outer / offset island: clip wins by a lot
// (80x60 L15x10 clip -5.65 vs fallback -11.14; offset
// -4.04 vs -33.54; plus40 -1.2 vs -21.7). Tight outer where
// the notch rings are most of the cut: fallback wins
// (50x40 L15x10 clip -7.04 vs fallback -4.96; 44x34 -6.70
// vs -5.83; 60x60 isl30x30 -10.62 vs -7.02). A plain veto
// to the fallback is worse in the common case; keeping
// rect-clip alone is worse in the tight case. Both are
// lower-bound-flavoured prices of the same flown cut, so
// the proven-concave price is max(rect-clip, fallback).
//
// Guards: absent/hostile contour_factor (stored records)
// and cap factor with no kink keep today's rect-clip price
// byte-identical; a child outer keeps rect-clip (the
// fallback prices no child set); a layer area outside
// [outer - island bbox, outer) is not the honest pocket
// area the fallback's MRR needs, so it keeps rect-clip.
//
// Run: bun test lib/pipeline/est_pocket_island_rect_concave.test.ts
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

// Rect outer W x H centred (50,50); island bbox iw x ih
// centred, perim the bbox-rectangle perimeter, true island
// area islArea (L notch 15x10 in 30x20 => 450).
function layer(
  W: number,
  H: number,
  iw: number,
  ih: number,
  islArea: number,
  extra: Record<string, unknown> = {},
  depth = 3,
): PlanInputLayer {
  return {
    layer: "POCKET",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: {
      area_mm2: W * H - islArea,
      perimeter_mm: 2 * (W + H),
      min_width_mm: Math.min(W, H),
      depth_mm: depth,
      corner_angles_deg: [90, 90, 90, 90],
      bbox_mm: [50 - W / 2, 50 - H / 2, 50 + W / 2, 50 + H / 2],
      shrink: 8,
      loop_count: 1,
      notches: [],
      island_count: 1,
      islands: [
        {
          perim_mm: 2 * (iw + ih),
          bbox_mm: [50 - iw / 2, 50 - ih / 2, 50 + iw / 2, 50 + ih / 2],
          start_mm: [50 + iw / 2, 50],
          outward_mm: [1, 0],
          ...extra,
        },
      ],
      start_mm: [50 - W / 2, 50 - H / 2],
      winding_ccw: true,
    },
  } as PlanInputLayer;
}

const L = { contour_factor: 5.854 };
const tight = (extra: Record<string, unknown> = L, depth = 3) =>
  layer(50, 40, 30, 20, 450, extra, depth);

describe("rect-outer proven-concave island (v426ringclipconcaveveto)", () => {
  // RED on base: tight outers price rect-clip alone
  // (25.132228 / 18.924813 / 43.663254), below the fallback
  // lower bound the same record prices when refused.
  test("tight 50x40 L: max(clip, fallback) = fallback 27.214541", () => {
    expect(estPocket(tight(), tool, st, null, 0, 0)).toBeCloseTo(27.214541, 6);
  });
  test("tight 44x34 L: fallback 19.800367", () => {
    expect(estPocket(layer(44, 34, 30, 20, 450, L), tool, st, null, 0, 0))
      .toBeCloseTo(19.800367, 6);
  });
  test("60x60 isl30x30 L: fallback 47.259160", () => {
    expect(estPocket(layer(60, 60, 30, 30, 675, L), tool, st, null, 0, 0))
      .toBeCloseTo(47.25916, 6);
  });
  test("tight depth8 / allowance0.5: fallback 73.356955 / 27.081207", () => {
    expect(estPocket(tight(L, 8), tool, st, null, 0, 0)).toBeCloseTo(73.356955, 6);
    expect(estPocket(tight(), tool, st, null, 0.5, 0)).toBeCloseTo(27.081207, 6);
  });
  test("barely-concave cf 6.282 and kink-at-cap prove not-rect: fallback", () => {
    expect(estPocket(tight({ contour_factor: 6.282 }), tool, st, null, 0, 0))
      .toBeCloseTo(27.214541, 6);
    expect(
      estPocket(
        tight({ contour_factor: 6.283, kink_joins_out: [[0.5, 0, 9999]] }),
        tool, st, null, 0, 0,
      ),
    ).toBeCloseTo(27.214541, 6);
  });

  // Controls: byte-identical to base.
  test("large 80x60 L: clip already above fallback, unmoved 72.774332", () => {
    expect(estPocket(layer(80, 60, 30, 20, 450, L), tool, st, null, 0, 0))
      .toBeCloseTo(72.774332, 6);
  });
  test("true rect cf 6.283 / stored no-cf / hostile cf: rect-clip unmoved", () => {
    expect(estPocket(layer(50, 40, 30, 20, 600, { contour_factor: 6.283 }), tool, st, null, 0, 0))
      .toBeCloseTo(25.223018, 6);
    expect(estPocket(tight({}), tool, st, null, 0, 0)).toBeCloseTo(25.223058, 6);
    for (const cf of [Number.NaN, 0, -1, 99, Infinity, "x", null]) {
      expect(estPocket(tight({ contour_factor: cf }), tool, st, null, 0, 0))
        .toBeCloseTo(25.223058, 6);
    }
    // Bogus kink entries prove nothing.
    expect(
      estPocket(
        tight({ contour_factor: 6.283, kink_joins_out: [[Number.NaN, 0, 1], [9, 0, 1], "x"] }),
        tool, st, null, 0, 0,
      ),
    ).toBeCloseTo(25.223018, 6);
  });
  test("hostile layer area keeps rect-clip (no invented MRR)", () => {
    for (const area of [1e9, 2000, 100, -5, Number.NaN]) {
      const l = tight();
      l.est.area_mm2 = area;
      const got = estPocket(l, tool, st, null, 0, 0);
      expect(Number.isFinite(got)).toBe(true);
      expect(got).toBeCloseTo(25.132228, 6);
    }
  });
  test("child outer present: rect-clip stands (fallback prices no child)", () => {
    const l = tight();
    l.est.child_outers = [
      { bbox_mm: [45, 45, 55, 55], perimeter_mm: 31.416, shrink: 6.283, start_mm: [55, 50], collapse_mm: 5.001 },
    ];
    expect(estPocket(l, tool, st, null, 0, 0)).toBeCloseTo(26.89659, 6);
  });
  test("cross-shift: repeat + interleaved pricing byte-identical", () => {
    const a = estPocket(tight(), tool, st, null, 0, 0);
    estPocket(layer(80, 60, 30, 20, 450, L), tool, st, null, 0, 0);
    estPocket(tight({}), tool, st, null, 0, 0);
    expect(estPocket(tight(), tool, st, null, 0, 0)).toBe(a);
    expect(a).toBeCloseTo(27.214541, 6);
  });
});
