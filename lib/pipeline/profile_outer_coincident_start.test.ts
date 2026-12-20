// Outer-profile coincident starts: census / decision pin
// (tabbedcoincidentstart §4.3+§4.4, v426outercoincidentstart).
//
// Generator (buildProfile bottom pass, tabbed and tab-less):
// a bottom reposition is skipped exactly when consecutive
// contour starts coincide (dist <= 0.001), cyclically. Outer
// contours rotate to their farthest point, so duplicate
// outer loops and tangent outer circles (r20 c(0,0) + r10
// c(10,0), both offset starts (21.588,0) at EM3.175) fly
// ZERO bottom repositions where distinct loops fly two
// (probe ~/workspace/tmp-scratch/v426outercoincidentstart/
// probe.ts, depth 10, clearance z=15). estProfile charges
// contours * ((gap+depth)/RAPID + (gap+depth)/plunge) +
// contours*APPROACH/RAPID regardless: over-price per
// skipped pair (gap+depth)(1/RAPID + 1/plunge) +
// APPROACH/RAPID (3.336 s at gap+depth 15, plunge 5.29),
// plus the tabbed return-pair start drop tabThick/plunge
// when the first atom is outside a span (the descent ends
// at tabHeight; first-atom-in-span is exactly the
// full-coverage case). The single-contour start drop is
// already priced (+1 transition, tabbedbottom); only the
// coincident multi-contour form is invisible.
//
// No stored field proves flown coincidence soundly:
// - profile_anchors (design farthest + outward unit,
//   exact since v426profilepocketislandanchor3dp) is
//   approximate by construction (classify profileFar-
//   thestMm caveats: offset-centroid shift breaks ties the
//   design loop cannot see). Measured: square (0,0)-(20,20)
//   vs the same square with its SE vertex nudged +0.0004 mm
//   had IDENTICAL 3 dp anchors [0,20,-0.707,0.707] (exact
//   anchors now differ in the outward's 5th decimal) and
//   had identical outline_segs records at 3 dp (exact
//   since v426outline3dpexact — the records now
//   distinguish the outlines), yet their flown offset
//   starts sit 31.459 mm apart (the farthest-corner tie
//   flips) — subtracting a reposition on anchor/outline
//   equality would under-price a flown reposition by the
//   full term. Direction compounds it: climb vs conventional
//   traversal picks different tied corners, and the est
//   carries no per-loop direction record.
// - loops[] start_mm/offset_mm (the through-cut exact
//   proof, tabbedcoincidentstart) is never emitted on an
//   outer profile; the flown start is the offset contour's
//   farthest point, tool-dependent, so no classifier-side
//   linear record exists. The sound route is an exact
//   (full-precision) outline record the est offsets itself
//   (lobeContourPerims precedent) with a both-directions
//   farthest agreement guard — new classifier/merge/layout
//   plumbing for a form with zero production exposure:
//   bench census all 16 outer PROFILE_THRU layers
//   loop_count 1, no anchors/outline/loops records stored;
//   multi-loop outer arises only by merge concatenation,
//   and coincident farthest points need duplicate/tangent
//   part outlines. Decision: nominal stands (over-price
//   only, safe direction), pinned below; revisit if a
//   producer emits multi-loop outer or an exact outline
//   record lands for another reason.
//
// Superseded in part (v426coincidentstartsubtract): the
// exact outline record landed (v426outline3dpexact), and
// estProfile now offsets it with the both-directions
// agreement guard this decision named — proven pairs
// subtract (profile_outer_coincident_subtract.test.ts).
// The pins below stand unchanged: anchor equality alone,
// absent/hostile records, and the tie-flip pair still
// price nominal exactly as here.
//
// Run: bun test lib/pipeline/profile_outer_coincident_start.test.ts
// Suite-debt re-pin (2026-12-20): capramp3d ac4187ab entry-ramp true-3D term (+0.0158/contour EM6.35 depth8; probe L40 22.991058@ac4187ab^ -> 23.006840@HEAD, cap_ramp_3d 8/0). Fresh-measured pins; decomposition comments predate ramp term.
import { describe, test, expect } from "bun:test";
import {
  estProfile,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { profileFarthestMm, outlineSegRecords } from "./classify.ts";
import { offsetLoopAll } from "../geometry/index.ts";
import { farthestPoint } from "../execution/toolpaths.ts";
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
const stTabless = toolplanSettings({
  ...CFG,
  tabs: { count: 4, enabled: false, length_mm: 5, thickness_mm: 3 },
});
stTabless._part_z_top = {};
const tool = makeEndmill(6.35, st); // feed 30, plunge 10, stepdown 3

function layer(est: PlanInputLayer["est"]): PlanInputLayer {
  return {
    layer: "PROFILE_THRU",
    operation: "profile",
    part: "P06",
    start_depth: 0,
    cut_depth: 8,
    est,
  };
}
const multi = { perimeter_mm: 160, depth_mm: 8, loop_count: 2 };
const eqAnchors: [number, number, number, number][] = [
  [0, 20, -0.707, 0.707],
  [0, 20, -0.707, 0.707],
];

describe("outer coincident starts: nominal stands (no sound proof)", () => {
  test("multi-loop outer, absent anchors: 30.809 tabbed / 38.236 tab-less", () => {
    expect(estProfile(layer(multi), tool, st)).toBeCloseTo(30.809, 3);
    expect(estProfile(layer(multi), tool, stTabless)).toBeCloseTo(38.236, 3);
  });

  test("equal anchors (duplicate/tangent form) price nominal, delta-0", () => {
    const est = { ...multi, profile_anchors: eqAnchors };
    expect(estProfile(layer(est), tool, st)).toBeCloseTo(30.809, 3);
    expect(estProfile(layer(est), tool, stTabless)).toBeCloseTo(38.236, 3);
  });

  test("distinct and near-coincident (0.0005) anchors delta-0", () => {
    const distinct = {
      ...multi,
      profile_anchors: [eqAnchors[0]!, [40, 20, -0.707, 0.707]] as typeof eqAnchors,
    };
    const near = {
      ...multi,
      profile_anchors: [eqAnchors[0]!, [0.0005, 20, -0.707, 0.707]] as typeof eqAnchors,
    };
    expect(estProfile(layer(distinct), tool, st)).toBeCloseTo(30.809, 3);
    expect(estProfile(layer(near), tool, st)).toBeCloseTo(30.809, 3);
  });

  test("hostile anchors (NaN/Infinity/huge, wrong count) delta-0, finite", () => {
    const hostile = {
      ...multi,
      profile_anchors: [
        [NaN, Infinity, 1e9, -1e9],
        [NaN, Infinity, 1e9, -1e9],
      ] as typeof eqAnchors,
    };
    const wrongCount = { ...multi, profile_anchors: [eqAnchors[0]!] };
    for (const est of [hostile, wrongCount]) {
      const v = estProfile(layer(est), tool, st);
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeCloseTo(30.809, 3);
    }
  });

  test("single outer tabbed start drop already priced (+1 transition)", () => {
    // Contour 80 + 2*pi*3.175 = 99.949; 4 tabs placed,
    // spacing 24.99 > length + 2R 11.35, so 2*4+1 = 9
    // verticals x 3/10 = 2.700 s incl. the start drop.
    const single = { perimeter_mm: 80, depth_mm: 8, loop_count: 1 };
    expect(estProfile(layer(single), tool, st)).toBeCloseTo(14.545, 3);
    expect(estProfile(layer(single), tool, stTabless)).toBeCloseTo(17.358, 3);
  });

  test("anchor/outline equality does not prove flown coincidence (tie flip)", () => {
    const seg = (pts: [number, number][]) =>
      pts.map(([x, y], i) => {
        const [x2, y2] = pts[(i + 1) % pts.length]!;
        return { kind: "line" as const, p1: { x, y }, p2: { x: x2, y: y2 } };
      });
    const A: [number, number][] = [[0, 0], [20, 0], [20, 20], [0, 20]];
    const B: [number, number][] = [[0.0004, 0], [20, 0], [20, 20], [0, 20]];
    const anchor = (pts: [number, number][]) =>
      profileFarthestMm(seg(pts) as never, pts.map(([x, y]) => ({ x, y })));
    // Exact anchors (profilepocketislandanchor3dp): A is
    // the exact diagonal unit; B's outward differs in
    // the 5th decimal — the anchor now distinguishes
    // the outlines, but equality still would not prove
    // flown coincidence (tie-break + direction, header).
    // Exact outline records (v426outline3dpexact) also
    // distinguish them now; the both-directions proof
    // (v426coincidentstartsubtract) refuses this pair on
    // the tie band, so the nominal price stands.
    expect(anchor(A)!.start_mm).toEqual([0, 20]);
    expect(anchor(A)!.outward_mm[0]).toBeCloseTo(-Math.SQRT1_2, 12);
    expect(anchor(A)!.outward_mm[1]).toBeCloseTo(Math.SQRT1_2, 12);
    expect(anchor(B)!.start_mm).toEqual([0, 20]);
    expect(anchor(B)).not.toEqual(anchor(A));
    expect(outlineSegRecords(seg(B) as never)).not.toEqual(
      outlineSegRecords(seg(A) as never),
    );
    expect(outlineSegRecords(seg(B) as never)[0]).toEqual(["L", 0.0004, 0, 20, 0]);
    // Flown starts (offset +toolR, reversed traversal as the
    // generator's climb outer contour, farthest rotation):
    const rev = (segs: ReturnType<typeof offsetLoopAll>[number]) =>
      [...segs].reverse().map((s) =>
        s.kind === "line"
          ? { kind: "line" as const, p1: s.p2, p2: s.p1 }
          : { ...s, a0: s.a1, a1: s.a0, ccw: !s.ccw },
      );
    const flown = (pts: [number, number][]) =>
      farthestPoint(
        rev(offsetLoopAll({ layer: "", segs: seg(pts) as never, closed: true }, 1.5875)[0]!) as never,
      ).p;
    const pa = flown(A);
    const pb = flown(B);
    expect(Math.hypot(pa.x - pb.x, pa.y - pb.y)).toBeCloseTo(31.459, 3);
  });
});
