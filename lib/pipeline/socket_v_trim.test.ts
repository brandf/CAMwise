// v426socketvtrim (socketmouthclosure §4.1): V/notch
// trim-path interaction beside a closing socket. A hook
// socket whose mouth closes (a = r*sin(phi/2) < d < r)
// switches the loop to the trimming offsetter, like a
// filled notch or bridging channel already do for the
// shallow-notch delta — but the V-notch term still priced
// its raw-loop miter/spike form and the shallow-notch
// delta did not subtract beside a socket. On the trim
// path the V flies round mouth arcs: the bridge term
// -2L + 2d*(asin(a_v/d) - phi_v + tan(phi_v)) replaces
// both the miter and spike terms (socket315+V4x10 resid
// 18.762 = closure C 11.735 + spike-bridge 7.027;
// V6x12 miter-bridge 1.398). Census (battery
// battery_v426socketvtrim_2026-12-11.log §0, probe
// ~/workspace/tmp-scratch/v426socketvtrim/): socket
// phi/r x V w/h x d sweep 388 spike cases, 382 improve
// to |resid-C-I| <= 0.033, worsens only the tangency
// flip band d-a <= 0.010 (generator switch measured
// between d-a 0.010 and 0.015, gate d > a + 0.0125);
// shallow-notch sweep 275 cases, 271 improve, same
// band. Filled-notch trigger beside a V spike/miter
// measured exact too (same trim switch, trimPath
// already carries it for shallow notches). Single-loop
// only: merged records concatenate across loops and
// arc/V records carry no loop tag. d <= a, d >= r,
// tangency band, merged, bogus/absent records keep the
// base price. Fixtures carry classifier-rounded fields
// of the probe outlines (socket315+V record shared with
// socket_mouth_closure.test.ts; this slice subtracts
// only the interaction I, closure C is that slice's
// term — stacked, resid -> 0).
//
// Drain stack2 landing: absolute pins re-measured on HEAD
// c344b231 (capramp3d entry-ramp +0.008..0.031; shallow-
// notch cell 49.823 - C*0.1 1.174 + capramp 0.016 = 48.665
// stacked with socketmouthclosure).
// Suite-debt chunk36: filled-notch and socket270 cells
// carried socket315 scalars/kink records — apex guard
// (sharpconsistency + arc-tied kink allowance) correctly
// Steiner-rejected the inconsistent records (bare price).
// Fixtures below are classifier-consistent records of the
// actual 110x50 outlines (contourFactors on the probe
// geometry; socket315 fixture reproduced exact as control):
// filled4x20+V perim376.396 sharp1.279 round27.451, flown
// contour d3.175 340.603 vs est-implied 340.59 exact;
// socket270 r6.35+V perim357.339 sharp10.936, kink delta
// 2.356 = |theta|/2.
// Run: bun test lib/pipeline/socket_v_trim.test.ts
import { describe, test, expect } from "bun:test";
import {
  estProfile,
  estFinish,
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
const tool = makeEndmill(6.35, st); // d = 3.175, feed 30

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
const joins = (n: number): [number, number][] =>
  Array.from({ length: n }, () => [1.571, 10.025]);
// Socket+V joins: 4 rect corners + 2 V-mouth joins theta=phi
// 1.373 (round 20.309 = 4*3.571 + 2*3.012; joins(6) all-corner
// form is aggregate-inconsistent and Steinered by the join
// guard, masking the trim interaction).
const vJoins: [number, number][] = [
  [1.571, 10.025], [1.571, 10.025], [1.373, 10.025],
  [1.373, 10.025], [1.571, 10.025], [1.571, 10.025],
];

// Socket phi315 r5 + V4x10 in a 110x50 outline (a = 1.913).
const sockV = (
  arcs: [number, number][],
  v: [number, number][],
  extra: Partial<PlanInputLayer["est"]> = {},
) =>
  layer({
    perimeter_mm: 360.058, depth_mm: 8, loop_count: 1,
    contour_sharp: 21.389, contour_round: 20.309,
    contour_round_joins: vJoins,
    contour_arcs: arcs,
    contour_outer_v_notches: v,
    contour_kink_joins_out: [[2.749, 0.002, 0.19], [2.749, 0.002, 0.19]],
    ...extra,
  });
const A = sockV([[-5.498, 5]], [[4, 10]]);

describe("socket V trim interaction (v426socketvtrim)", () => {
  test("socket315+V4x10 EM6.35: estProfile 42.672, estFinish 25.978 (stacked C+I)", () => {
    // Stacked composition (suite-debt chunk26): spike
    // 44.533 - closure C 11.737mm*0.1 - interaction I
    // 7.027mm*0.1 + capramp 0.016 = 42.672 exact; finish
    // 27.229 - (C+I)*2/30 = 25.978. The old pins subtracted
    // I only (43.830/26.761) and read Steiner 43.150 while
    // the join-aggregate + kink-cap guards masked both terms.
    expect(estProfile(A, tool, st)).toBeCloseTo(42.672, 3);
    expect(estFinish(A, tool, st)).toBeCloseTo(25.978, 3);
  });

  test("socket315+V6x12 miter regime EM6.35: estProfile 41.986 (stacked C+I)", () => {
    // Miter 43.284 - I 1.398mm*0.1 - C 1.174 + capramp
    // 0.016 = 41.986 exact (old pin subtracted I only).
    expect(estProfile(sockV([[-5.498, 5]], [[6, 12]]), tool, st)).toBeCloseTo(41.986, 3);
  });

  test("socket315+shallow notch10x1 EM6.35: estProfile 48.665 (not detour 49.967)", () => {
    const b = layer({
      perimeter_mm: 425.662, depth_mm: 8, loop_count: 1,
      contour_sharp: 28.109, contour_round: 21.425,
      contour_round_joins: [
        [1.571, 30.025], [1.571, 15.19], [1.571, 0.525],
        [1.571, 0.525], [1.571, 17.525], [1.571, 30.025],
      ],
      contour_arcs: [[-5.498, 5]],
      contour_outer_notches: [[10, 1, -1, -1]],
      contour_kink_joins_out: [[2.749, 0.002, 0.19], [2.749, 0.002, 0.19]],
    });
    expect(estProfile(b, tool, st)).toBeCloseTo(48.665, 3);
  });

  test("filled notch4x20+V4x10 (trim trigger, no socket): estProfile 39.209 flown-exact", () => {
    // Classifier-consistent filled+V record (chunk36 header):
    // trim bridge prices, flown contour 340.603 exact.
    const c = layer({
      perimeter_mm: 376.396, depth_mm: 8, loop_count: 1,
      contour_sharp: 1.279, contour_round: 27.451,
      contour_round_joins: [
        [1.571, 10.025], [1.571, 10.025], [1.571, 10.025],
        [1.571, 10.025], [1.571, 10.025], [1.571, 10.025],
        [1.373, 10.025], [1.373, 10.025],
      ],
      contour_arcs: [],
      contour_outer_v_notches: [[4, 10]],
      contour_outer_notches: [[4, 20]],
    });
    expect(estProfile(c, tool, st)).toBeCloseTo(39.209, 3);
  });

  // Classifier-consistent socket270 r6.35+V record (chunk36).
  const sock270 = layer({
    perimeter_mm: 357.339, depth_mm: 8, loop_count: 1,
    contour_sharp: 10.936, contour_round: 20.309,
    contour_round_joins: vJoins,
    contour_arcs: [[-4.712, 6.35]],
    contour_outer_v_notches: [[4, 10]],
    contour_kink_joins_out: [[2.356, 0.006, 0.93], [2.356, 0.006, 0.93]],
  });

  test("cross-shift EM9 (d=4.5): estProfile 43.756; socket270 r6.35 EM10 (d=5): 44.196", () => {
    // EM9 stacked: old I-only pin 45.782 - C(d4.5)
    // 20.371mm*0.1 + capramp ~0.011 = 43.756.
    expect(estProfile(A, makeEndmill(9, st), st)).toBeCloseTo(43.756, 3);
    expect(estProfile(sock270, makeEndmill(10, st), st))
      .toBeCloseTo(44.196, 3);
  });

  test("control d<=a: socket315+V EM3 (d=1.5<a) spike stands 136.421", () => {
    expect(estProfile(A, makeEndmill(3, st), st)).toBeCloseTo(136.421, 3);
  });

  test("control tangency band: socket270 r6.35+V EM9 (d-a=0.010) spike stands 46.414", () => {
    // Gate d > a+0.0125 keeps the spike price in the flip
    // band (flown bridged contour 384.563, spike over by
    // design); consistent fixture, not Steiner bare 43.883.
    expect(estProfile(sock270, makeEndmill(9, st), st))
      .toBeCloseTo(46.414, 3);
  });

  test("control merged two loops: no interaction, closure per arc 87.270", () => {
    // Old pin 89.586 = 2x spike-form; stacked closure
    // -2*(C 1.174 - capramp 0.016) = 87.270 exact.
    const merged = layer({
      perimeter_mm: 720.116, depth_mm: 8, loop_count: 2,
      contour_sharp: 42.778, contour_round: 40.618,
      contour_round_joins: [...vJoins, ...vJoins],
      contour_arcs: [[-5.498, 5], [-5.498, 5]],
      contour_outer_v_notches: [[4, 10], [4, 10]],
      contour_kink_joins_out: [
        [2.749, 0.002, 0.19], [2.749, 0.002, 0.19],
        [2.749, 0.002, 0.19], [2.749, 0.002, 0.19],
      ],
    });
    expect(estProfile(merged, tool, st)).toBeCloseTo(87.27, 3);
  });

  test("controls bogus/absent keep base price: arc theta -7 / absent fields 43.150, bogus V 43.150", () => {
    expect(estProfile(sockV([[-7, 5]], [[4, 10]]), tool, st)).toBeCloseTo(43.150, 3);
    expect(estProfile(layer({ perimeter_mm: 360.058, depth_mm: 8, loop_count: 1 }), tool, st))
      .toBeCloseTo(43.150, 3);
    // Bogus V records price nothing; closure C still fires
    // on the socket arc: 43.150 - 1.174 = 41.976 exact.
    expect(estProfile(sockV([[-5.498, 5]], [[Number.NaN, 10], [-4, 10]]), tool, st))
      .toBeCloseTo(41.976, 3);
  });

  test("control tiny perim: Steiner fallback stands 6.9460", () => {
    const tiny = layer({
      perimeter_mm: 10, depth_mm: 8, loop_count: 1,
      contour_sharp: 0, contour_round: 0,
      contour_arcs: [[-5.498, 5]],
    });
    expect(estProfile(tiny, tool, st)).toBeCloseTo(6.946, 3);
  });
});
