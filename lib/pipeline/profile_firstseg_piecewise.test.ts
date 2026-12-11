// estProfile placed-0 diagonal priced exact from the
// piecewise first-segment record (v426firstsegpiecewise,
// tabbedfirstseg §4.2 + grainfirstseg §4.2).
//
// The single-window record [a, b, dMax] (first_seg_mm /
// first_seg_rev_mm, DONE awaiting cohort merge, not in
// this tree) caps where seg(d) breaks regime: outer
// rounded rect climb dMax 0.5, through rounded rect
// 4.763 -- at production radii those shapes price the
// tabThick/feed bound, correct but not exact. Census on
// base 22204d8 (probe ~/workspace/tmp-scratch/
// v426firstsegpiecewise/census.ts, generator contour
// construction offsetLoopAll + outer reverse/farthest-
// rotate mirror): seg(d) is piecewise linear with few
// regimes (through rounded 40x20 r5: 30 const to d=5,
// then 40-2d; through rounded rev: 7.854-1.571d to d=5,
// then 20-2d), EXCEPT the outer farthest-point selection
// jumps UP in narrow d bands (outer rounded 40x20 r5
// climb: regime line 1.746+0.349d, but seg 7.079 at
// d=0.794, 9.988 at d=3.175, 17.746 at d=9.525 --
// sampled-centroid corner alternation; bands ~0.01-0.02
// wide, dev always positive in census, so pricing the
// regime line inside an unsampled band over-prices,
// never under). The piecewise record therefore carries
// interval pieces [dLo, dHi, a, b] per verified regime
// plus degenerate point pieces [d, d, seg, 0] for
// sampled jumps, priced ahead of interval pieces. Gaps,
// absent, hostile: the bound stands byte-identical.
// Flipped loops (conventional default or grain-aligned,
// decideLoopCutDirection mirror) price the rev record,
// never the climb seg; a stored rev record without
// loop_long_axis never invents a grain flip.
//
// Each case is record-vs-absent: delta is exactly
// (hypot(seg, thick) - seg - thick)/feed where the
// record applies, 0 where it must not. RED on base by
// that delta; controls pass on both trees.
//
// Run: bun test lib/pipeline/profile_firstseg_piecewise.test.ts
import { describe, test, expect } from "bun:test";
import {
  estProfile,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { CutDirection, GrainDirection, ToolplanConfig } from "../model/index.ts";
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

function settings(
  tabs: ToolplanConfig["tabs"],
  cut?: CutDirection | null,
  grain?: GrainDirection | null,
) {
  const st = toolplanSettings({ ...CFG, tabs }, cut, grain);
  st._part_z_top = {};
  return st;
}
const stOff = settings({ count: 4, enabled: false, length_mm: 5, thickness_mm: 1 });
const stTabs = settings({ count: 4, enabled: true, length_mm: 5, thickness_mm: 1 });
const stThick3 = settings({ count: 0, enabled: true, length_mm: 5, thickness_mm: 3 });
const stCount0 = settings({ count: 0, enabled: true, length_mm: 5, thickness_mm: 1 });
const stLen001 = settings({ count: 4, enabled: true, length_mm: 0.01, thickness_mm: 1 });
const stGrainX = settings({ count: 0, enabled: true, length_mm: 5, thickness_mm: 1 }, null, "x");
const stGrainY = settings({ count: 0, enabled: true, length_mm: 5, thickness_mm: 1 }, null, "y");
const stConv = settings({ count: 0, enabled: true, length_mm: 5, thickness_mm: 1 }, "conventional");
// EM6.35 / EM12.70: feed 30, plunge 10, stepdown 3.
const tool = makeEndmill(6.35, stOff);
const tool127 = makeEndmill(12.7, stOff);
const tool11 = makeEndmill(11, stOff);

type Pw = [number, number, number, number][] | undefined;
interface Recs { pw?: Pw; revPw?: Pw; axis?: "x" | "y" }
function layer(
  name: string,
  perim: number,
  depth: number,
  contours = 1,
  recs: Recs = {},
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
      ...(recs.pw !== undefined ? { first_seg_pw_mm: recs.pw } : {}),
      ...(recs.revPw !== undefined ? { first_seg_rev_pw_mm: recs.revPw } : {}),
      ...(recs.axis !== undefined ? { loop_long_axis: recs.axis } : {}),
    },
  };
}

function delta(
  name: string,
  perim: number,
  recs: Recs,
  t: ReturnType<typeof makeEndmill>,
  st: ReturnType<typeof settings>,
  contours = 1,
): number {
  const withRec = estProfile(layer(name, perim, 10, contours, recs), t, st);
  const without = estProfile(layer(name, perim, 10, contours), t, st);
  return withRec - without;
}
/** Exact-minus-bound at feed 30. */
const exact = (seg: number, thick = 1) =>
  (Math.hypot(seg, thick) - seg - thick) / 30;

// Outer rounded rect 40x20 r5 climb census record: regime
// line + point knots at the sampled jump radii.
const OUTER_RR: Pw = [
  [0, 12, 1.746, 0.349],
  [0.794, 0.794, 7.079, 0],
  [3.175, 3.175, 9.988, 0],
  [9.525, 9.525, 17.746, 0],
];
const RR_PERIM = 111.416; // 2*(30+10) + 2*pi*5

describe("piecewise first-seg placed-0 diagonal", () => {
  test("outer rounded climb point knot at d=3.175 prices seg 9.988, not regime 2.854", () => {
    expect(delta("PROFILE_THRU", RR_PERIM, { pw: OUTER_RR }, tool, stCount0))
      .toBeCloseTo(exact(9.988), 9);
  });
  test("outer rounded climb interval piece at d=6.35 prices regime seg 3.962", () => {
    expect(delta("PROFILE_THRU", RR_PERIM, { pw: OUTER_RR }, tool127, stCount0))
      .toBeCloseTo(exact(1.746 + 0.349 * 6.35), 9);
  });
  test("through rounded regime-2 piece at d=6.35 prices seg 27.300 (past single-window cap 4.763)", () => {
    const pw: Pw = [[0, 5, 30, 0], [5, 9.525, 40, -2]];
    expect(delta("THROUGH_CUT", RR_PERIM, { pw }, tool127, stCount0))
      .toBeCloseTo(exact(27.3), 9);
  });
  test("through rounded regime-1 piece at d=3.175 prices seg 30 (in-window form unmoved)", () => {
    const pw: Pw = [[0, 5, 30, 0], [5, 9.525, 40, -2]];
    expect(delta("THROUGH_CUT", RR_PERIM, { pw }, tool, stCount0))
      .toBeCloseTo(exact(30), 9);
  });
  test("grain-aligned flipped prices rev piece seg 1.650, never climb seg 33.650", () => {
    const recs: Recs = {
      pw: [[0, 12, 40, -2]],
      revPw: [[0, 3.175, 8, -2]],
      axis: "x",
    };
    expect(delta("THROUGH_CUT", 96, recs, tool, stGrainX))
      .toBeCloseTo(exact(1.65), 9);
  });
  test("conventional default without axis prices rev piece seg 1.650", () => {
    const recs: Recs = { revPw: [[0, 3.175, 8, -2]] };
    expect(delta("THROUGH_CUT", 96, recs, tool, stConv))
      .toBeCloseTo(exact(1.65), 9);
  });
  test("length=0.01 branch prices the diagonal exact (branch unmoved, no transitions)", () => {
    expect(delta("PROFILE_THRU", RR_PERIM, { pw: OUTER_RR }, tool, stLen001))
      .toBeCloseTo(exact(9.988), 9);
  });
  test("thick 3 point knot", () => {
    expect(delta("PROFILE_THRU", RR_PERIM, { pw: OUTER_RR }, tool, stThick3))
      .toBeCloseTo(exact(9.988, 3), 9);
  });
  test("outer rect single piece = single-window form seg 0.873*d (byte-identical in-window)", () => {
    expect(delta("PROFILE_THRU", 360, { pw: [[0, 12, 0, 0.873]] }, tool, stCount0))
      .toBeCloseTo(exact(0.873 * 3.175), 9);
  });
});

describe("piecewise controls: bound stands byte-identical", () => {
  test("gap between pieces (d=5.5 in (4.763, 6.35)) prices bound", () => {
    const pw: Pw = [[0, 4.763, 30, 0], [6.35, 9.525, 40, -2]];
    expect(delta("THROUGH_CUT", RR_PERIM, { pw }, tool11, stCount0)).toBe(0);
  });
  test("cross-grain: rev record not priced, no climb record -> bound", () => {
    const recs: Recs = { revPw: [[0, 3.175, 8, -2]], axis: "x" };
    expect(delta("THROUGH_CUT", 96, recs, tool, stGrainY)).toBe(0);
  });
  test("stored rev without axis + grain: bound (never invent flip)", () => {
    const recs: Recs = { revPw: [[0, 3.175, 8, -2]] };
    expect(delta("THROUGH_CUT", 96, recs, tool, stGrainX)).toBe(0);
  });
  test("hostile knots bounded: NaN / negative a / huge slope / seg>contour / inverted / >8 pieces", () => {
    const hostiles: Pw[] = [
      [[0, 12, NaN, 0.349]],
      [[0, 12, -1, 0.349]],
      [[0, 12, 1.746, 100]],
      [[0, 12, 10000, 0]],
      [[12, 0, 1.746, 0.349]],
      Array.from({ length: 9 }, (_, i) => [i, i + 0.5, 1, 0] as [number, number, number, number]),
      [[0, 12, 1.746, 0.349], [3.175, 3.175, Infinity, 0]],
    ];
    for (const pw of hostiles) {
      expect(delta("PROFILE_THRU", RR_PERIM, { pw }, tool, stCount0)).toBe(0);
    }
  });
  test("placed>0, multi-contour, tabs off: record unread", () => {
    expect(delta("PROFILE_THRU", RR_PERIM, { pw: OUTER_RR }, tool, stTabs)).toBe(0);
    expect(delta("PROFILE_THRU", RR_PERIM, { pw: OUTER_RR }, tool, stCount0, 2)).toBe(0);
    expect(delta("PROFILE_THRU", RR_PERIM, { pw: OUTER_RR }, tool, stOff)).toBe(0);
  });
  test("merge drops pw + rev-pw + axis (multi-contour flies flat)", () => {
    const e0 = {
      perimeter_mm: 100,
      first_seg_pw_mm: OUTER_RR,
      first_seg_rev_pw_mm: [[0, 3.175, 8, -2]] as Pw,
      loop_long_axis: "x" as const,
    };
    mergeLayerEstimate(e0, { perimeter_mm: 50 });
    expect(e0.first_seg_pw_mm).toBeUndefined();
    expect(e0.first_seg_rev_pw_mm).toBeUndefined();
    expect(e0.loop_long_axis).toBeUndefined();
  });
});
