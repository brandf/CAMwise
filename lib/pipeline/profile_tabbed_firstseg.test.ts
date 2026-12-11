// estProfile placed-0 diagonal priced exact from the
// classifier's first-segment record (v426tabbedfirstseg,
// tabbedplaced0 §4.1).
//
// On base 19d97c2 a single contour placing no tab (fit
// cap, count 0, length <= 0.01) prices the bound
// tabThick/feed for the first bottom segment's diagonal
// hypot(seg, tabThick) - seg at feed, because seg (the
// flown first segment of the OFFSET contour) is invisible
// to the est. The bound over-prices worst on a large
// contour: count-0 100x8 through slot, EM6.35, seg 93.650,
// true extra 0.000178 s vs bound 0.033333 s (feed 30);
// 8x8 fit-cap seg 1.650, true 0.009313 vs 0.033333; outer
// 100x80 count-0 first seg is the farthest-point join-arc
// remainder 2.771, true 0.005832 vs 0.033333 (generator
// probe ~/workspace/tmp-scratch/v426tabbedfirstseg/).
//
// The record first_seg_mm = [a, b, dMax]: seg = a + b*d
// for offset distance d in (0, dMax] — d = wallOff on a
// through-cut, toolR + allowance on an outer profile.
// Linear in d within a regime (through rect a - 2d, outer
// rect 0.873d, circle 2*pi*(r -/+ d)); the classifier
// measures it on the generator's contour construction
// and caps dMax where the regime breaks. Absent /
// hostile / out-of-window records price the bound exactly
// as on base (stored bench ests carry no record: five-job
// delta 0). Multi-contour placed-0 loops fly flat exact
// and never read the record; placed > 0 and full-coverage
// forms are unmoved (the record does not change placed
// determination — the even-split disagreement class stays
// tabbedperloopperim's). The finish pass (allowance > 0,
// stored/hand plans) is not priced by estProfile at all;
// the allowance cases below price only the ROUGH contour's
// diagonal at its offset distance.
//
// Each case is record-vs-absent on the same layer: the
// delta is exactly (hypot(seg, thick) - seg - thick)/feed
// where the record applies, 0 where it must not. RED on
// base by that delta; controls pass on both trees.
//
// Run: bun test lib/pipeline/profile_tabbed_firstseg.test.ts
import { describe, test, expect } from "bun:test";
import {
  estProfile,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";
import { mergeLayerEstimate } from "./classify.ts";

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
  tabs: { count: 4, enabled: false, length_mm: 5, thickness_mm: 1 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};

function settings(tabs: ToolplanConfig["tabs"]) {
  const st = toolplanSettings({ ...CFG, tabs });
  st._part_z_top = {};
  return st;
}
const stOff = settings({ count: 4, enabled: false, length_mm: 5, thickness_mm: 1 });
const stTabs = settings({ count: 4, enabled: true, length_mm: 5, thickness_mm: 1 });
const stThick3 = settings({ count: 4, enabled: true, length_mm: 5, thickness_mm: 3 });
const stCount0 = settings({ count: 0, enabled: true, length_mm: 5, thickness_mm: 1 });
const stCount1 = settings({ count: 1, enabled: true, length_mm: 5, thickness_mm: 1 });
const stLen0 = settings({ count: 4, enabled: true, length_mm: 0, thickness_mm: 1 });
// EM6.35 / EM12.70: feed 30, plunge 10, stepdown 3.
const tool = makeEndmill(6.35, stOff);
const tool127 = makeEndmill(12.7, stOff);

type Rec = [number, number, number] | undefined;
function layer(
  name: string,
  perim: number,
  depth: number,
  contours = 1,
  rec?: Rec,
): PlanInputLayer {
  return {
    layer: name,
    operation: "profile",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: {
      perimeter_mm: perim,
      depth_mm: depth,
      loop_count: contours,
      ...(rec !== undefined ? { first_seg_mm: rec } : {}),
    },
  };
}

/** Record-vs-absent delta on the same layer/tool/settings. */
function delta(
  name: string,
  perim: number,
  depth: number,
  contours: number,
  rec: Rec,
  t: ReturnType<typeof makeEndmill>,
  st: ReturnType<typeof settings>,
  overcut = 0,
  allowance = 0,
): number {
  const withRec = estProfile(layer(name, perim, depth, contours, rec), t, st, overcut, allowance);
  const without = estProfile(layer(name, perim, depth, contours), t, st, overcut, allowance);
  return withRec - without;
}

/** Exact-minus-bound at feed 30. */
const exactDelta = (seg: number, thick = 1) =>
  (Math.hypot(seg, thick) - seg - thick) / 30;

describe("estProfile: placed-0 diagonal exact from first_seg_mm", () => {
  test("fit cap, through: seg 1.650 at wallOff 6.35 priced exact, not bound", () => {
    // profile_tabbed_bottom's fit-cap case (perim 45,
    // EM12.70, contour 5.102, placed 0). Record
    // [14.35, -2, 7]: seg = 14.35 - 2*6.35 = 1.650, the
    // 8x8 slot's flown first segment.
    const d = delta("THROUGH_CUT", 45, 10, 1, [14.35, -2, 7], tool127, stTabs);
    expect(d).toBeCloseTo(exactDelta(1.65), 9);
    expect(d).toBeCloseTo(-0.02402, 5);
  });

  test("count 0, large through contour: true extra ~0, bound retired", () => {
    // 100x8 slot perim 216, EM6.35 wallOff 3.175, record
    // [100, -2, 9.525]: seg 93.650, extra 0.000178 s.
    const d = delta("THROUGH_CUT", 216, 10, 1, [100, -2, 9.525], tool, stCount0);
    expect(d).toBeCloseTo(exactDelta(93.65), 9);
  });

  test("count 0, outer: join-arc remainder seg 0.873*d priced exact", () => {
    // 100x80 outer, EM6.35 d = toolR 3.175, record
    // [0, 0.873, 9.525]: seg 2.771 (farthest-point split
    // of the corner join arc, generator-measured 2.7705).
    const d = delta("PROFILE_THRU", 360, 10, 1, [0, 0.873, 9.525], tool, stCount0);
    expect(d).toBeCloseTo(exactDelta(0.873 * 3.175), 9);
  });

  test("length 0 (span-filter form), outer: same exact diagonal", () => {
    const d = delta("PROFILE_THRU", 360, 10, 1, [0, 0.873, 9.525], tool, stLen0);
    expect(d).toBeCloseTo(exactDelta(0.873 * 3.175), 9);
  });

  test("thickness 3: exact form scales with thickness", () => {
    const d = delta("THROUGH_CUT", 45, 10, 1, [14.35, -2, 7], tool127, stThick3);
    expect(d).toBeCloseTo(exactDelta(1.65, 3), 9);
  });

  test("allowance: rough contour d = toolR + allowance (finish itself unpriced)", () => {
    // Stored/hand allowance 0.5: rough offset 3.675, seg
    // 0.873*3.675. The finish pass flies its own contour
    // and no estProfile term prices it (tabbedplaced0
    // §4.5) — only the rough diagonal moves.
    const d = delta("PROFILE_THRU", 360, 10, 1, [0, 0.873, 9.525], tool, stCount0, 0, 0.5);
    expect(d).toBeCloseTo(exactDelta(0.873 * 3.675), 9);
  });

  test("overcut: through wallOff = toolR - overcut - 0.01 nudge", () => {
    // 40x20 slot perim 120 count 0, overcut 1: wallOff
    // 2.165, record [40, -2, 9.525] seg 35.670.
    const d = delta("THROUGH_CUT", 120, 10, 1, [40, -2, 9.525], tool, stCount0, 1);
    expect(d).toBeCloseTo(exactDelta(40 - 2 * 2.165), 9);
  });

  test("tiny contour (span clamped <= 0.01 form): seg ~ contour, extra ~ bound", () => {
    // contourPerim 0.010 (perim 19.959, Steiner form):
    // any placed tab's span would clamp to the contour
    // width and filter out; fit cap places 0 anyway.
    // Record seg 0.010: extra hypot(0.01,1)-0.01, a hair
    // under the bound — the exact form must not invent a
    // discount the geometry does not fly.
    const d = delta("THROUGH_CUT", 19.959, 10, 1, [0.01, 0, 9.525], tool, stTabs);
    expect(d).toBeCloseTo(exactDelta(0.01), 9);
    expect(Math.abs(d)).toBeLessThan(0.001);
  });

  test("control: multi-contour placed-0 — record never read, delta 0", () => {
    const d = delta("THROUGH_CUT", 45, 10, 2, [14.35, -2, 7], tool127, stCount1);
    expect(d).toBe(0);
  });

  test("control: placed > 0 — record does not move placed/transitions", () => {
    // Outer perim 96 places 3 tabs; a record claiming a
    // tiny first seg must not resurrect the diagonal
    // (even-split placed determination is unchanged).
    const d = delta("PROFILE_THRU", 96, 10, 1, [0.01, 0, 9.525], tool, stTabs);
    expect(d).toBe(0);
  });

  test("control: full-coverage — delta 0", () => {
    const d = delta("THROUGH_CUT", 40, 10, 1, [12, -2, 9.525], tool, stTabs);
    expect(d).toBe(0);
  });

  test("control: tabs off — delta 0", () => {
    const d = delta("PROFILE_THRU", 360, 10, 1, [0, 0.873, 9.525], tool, stOff);
    expect(d).toBe(0);
  });

  test("hostile records price the bound (delta 0), never invent a discount", () => {
    const cases: [string, Rec][] = [
      ["NaN a", [NaN, -2, 9.525]],
      ["Infinity b", [100, Infinity, 9.525]],
      ["negative seg at d", [1, -2, 9.525]],
      ["zero seg at d", [6.35, -2, 9.525]],
      ["seg beyond contourPerim", [1e6, 0, 9.525]],
      ["huge slope", [0, 100, 9.525]],
      ["d beyond dMax window", [100, -2, 1]],
      ["negative dMax", [100, -2, -1]],
      ["huge dMax", [100, -2, 1e9]],
    ];
    for (const [name, rec] of cases) {
      const d = delta("THROUGH_CUT", 216, 10, 1, rec, tool, stCount0);
      expect(d, name).toBe(0);
    }
    // Wrong-length / non-array stored shapes.
    const bad = layer("THROUGH_CUT", 216, 10, 1);
    (bad.est as Record<string, unknown>).first_seg_mm = [100, -2];
    expect(estProfile(bad, tool, stCount0)).toBe(
      estProfile(layer("THROUGH_CUT", 216, 10, 1), tool, stCount0),
    );
    (bad.est as Record<string, unknown>).first_seg_mm = "93.65";
    expect(estProfile(bad, tool, stCount0)).toBe(
      estProfile(layer("THROUGH_CUT", 216, 10, 1), tool, stCount0),
    );
  });

  test("merge drops the record (merged = multi-contour, flat exact)", () => {
    const e0 = { perimeter_mm: 216, first_seg_mm: [100, -2, 9.525] as [number, number, number] };
    mergeLayerEstimate(e0, { perimeter_mm: 216, first_seg_mm: [100, -2, 9.525] });
    expect(e0.first_seg_mm).toBeUndefined();
    expect(e0.perimeter_mm).toBe(432);
    const e1 = { perimeter_mm: 216, first_seg_mm: [100, -2, 9.525] as [number, number, number] };
    mergeLayerEstimate(e1, { perimeter_mm: 100 });
    expect(e1.first_seg_mm).toBeUndefined();
  });
});
