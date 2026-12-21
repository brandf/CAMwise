// v426socketmouthclosure (kinkvarccapthread §4.2): socket
// phi315-class mouth-closure regime. A hook concave arc
// (theta < -pi-0.01, phi = -theta) was priced by the factor
// until d >= r, where the bounded zero-wall term T fires
// (v426hookarcbite). But the mouth closes earlier: the two
// mouth join circles (radius d at the arc endpoints, chord
// 2a, a = r*sin(phi/2)) overlap once d > a, the trimming
// offsetter splits the loop, and the flown contour is the
// bridged main lobe plus the inner socket lobe. For the
// plain socket that sum is exact: perim + 4*d*asin(a/d)
// (main 320+2*pi*d-2a+2*d*asin(a/d), inner
// phi*(r-d)+2*d*((phi-pi)/2-acos(a/d)); the phi terms
// cancel), so the factor price over-prices by
// C = (2*pi - 4*asin(a/d))*d for a < d < r — 11.735 mm at
// phi315 r5 d3.175 (18.762 beside a V4x10, whose trim-path
// interaction delta stands as residual), 7.785 at phi270
// d4. C is continuous at d = a (C = 0) and the d >= r term
// T stands past r. Census (battery
// battery_v426socketmouthclosure_2026-12-11.log §0, probe
// ~/workspace/tmp-scratch/v426socketmouthclosure/): 60
// shapes x d grid, 372 cases with C > 0 improve, worsens
// only the generator tangency flip band d in (a, a+0.02)
// (socket270 r6.35 d4.5 flies +15.2 over the factor there
// either way) and float-zero boundary cells; plain socket
// exact to <= 0.002 across phi/r/d, gated and above-dMin
// kink forms alike (cap absorbs the kink excess).
// Fixtures carry classifier-rounded fields of the probe
// outlines. RED on the base: closure pins read the factor
// price. Controls (d <= a, d >= r, bogus arcs, absent
// fields, tiny perim) pass on the base and must not move.
//
// Drain stack2 landing: pins re-measured on HEAD
// c344b231 (capramp3d +0.008..0.031; HEAD factor 41.510
// -> 40.337, delta 1.174 = C 11.735 x 0.1 exact). The
// socket+V cell reads HEAD price 43.150 both trees —
// known-fail identical-on-base (see socket_v_trim).
// Run: bun test lib/pipeline/socket_mouth_closure.test.ts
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

// Socket phi315 r5 in a 110x50 outline (a = 1.913).
const socket315 = (arcs: [number, number][]) =>
  layer({
    perimeter_mm: 343.662, depth_mm: 8, loop_count: 1,
    contour_sharp: 28.109, contour_round: 14.283,
    contour_round_joins: joins(4),
    contour_arcs: arcs,
    contour_kink_joins_out: [[2.749, 0.002, 0.19], [2.749, 0.002, 0.19]],
  });
// Socket phi270 r5 (a = 3.536), hookarcbite fixture.
const socket270 = layer({
  perimeter_mm: 276.491, depth_mm: 8, loop_count: 1,
  contour_sharp: 17.657, contour_round: 14.283,
  contour_round_joins: joins(4),
  contour_arcs: [[-4.712, 5]],
});

describe("socket mouth closure (v426socketmouthclosure)", () => {
  test("socket315 r5 EM6.35 (a<d<r): estProfile 40.337, estFinish 24.421 (not factor 41.510/25.204)", () => {
    // Contour perim + 4*d*asin(a/d) = 351.876 flown exact;
    // C = 11.737 mm at 3 charges / feed 30 = 1.174 s.
    expect(estProfile(socket315([[-5.498, 5]]), tool, st)).toBeCloseTo(40.337, 3);
    expect(estFinish(socket315([[-5.498, 5]]), tool, st)).toBeCloseTo(24.421, 3);
  });

  test("socket270 r5 EM8 (d=4, a=3.536): estProfile 34.640 (not factor 35.406)", () => {
    expect(estProfile(socket270, makeEndmill(8, st), st)).toBeCloseTo(34.640, 3);
  });

  test("socket315 + V4x10 EM6.35: estProfile 42.672 — closure + V trim stacked", () => {
    // Spike 44.533 - C 1.174 - I 0.703 + capramp 0.016
    // = 42.672 exact (old pin subtracted C only).
    const v = layer({
      perimeter_mm: 360.058, depth_mm: 8, loop_count: 1,
      contour_sharp: 21.389, contour_round: 20.309,
      contour_round_joins: [[1.571, 10.025], [1.571, 10.025], [1.373, 10.025], [1.373, 10.025], [1.571, 10.025], [1.571, 10.025]], // V-mouth joins theta=phi (round 20.309)
      contour_arcs: [[-5.498, 5]],
      contour_outer_v_notches: [[4, 10]],
      contour_kink_joins_out: [[2.749, 0.002, 0.19], [2.749, 0.002, 0.19]],
    });
    expect(estProfile(v, tool, st)).toBeCloseTo(42.672, 3);
  });

  test("merged two loops, two socket315: term per arc, estProfile 81.193", () => {
    const merged = layer({
      perimeter_mm: 687.324, depth_mm: 8, loop_count: 2,
      contour_sharp: 56.218, contour_round: 28.566,
      contour_round_joins: joins(8),
      contour_arcs: [[-5.498, 5], [-5.498, 5]],
      contour_kink_joins_out: [
        [2.749, 0.002, 0.19], [2.749, 0.002, 0.19],
        [2.749, 0.002, 0.19], [2.749, 0.002, 0.19],
      ],
    });
    expect(estProfile(merged, tool, st)).toBeCloseTo(81.193, 3);
  });

  test("cross-shift same record EM9 (d=4.5<r): estProfile 40.478; EM12.70 (d>=r): T stands 41.571", () => {
    expect(estProfile(socket315([[-5.498, 5]]), makeEndmill(9, st), st)).toBeCloseTo(40.478, 3);
    expect(estProfile(socket315([[-5.498, 5]]), makeEndmill(12.7, st), st)).toBeCloseTo(41.571, 3);
  });

  test("control d<=a: socket270 EM6.35 factor stands 34.793; socket315 EM3 (d=1.5<a) stands 130.956", () => {
    expect(estProfile(socket270, tool, st)).toBeCloseTo(34.793, 3);
    expect(estProfile(socket315([[-5.498, 5]]), makeEndmill(3, st), st)).toBeCloseTo(130.956, 3);
  });

  test("controls bogus arcs keep factor price: theta -7 / r 0 / NaN", () => {
    for (const arcs of [
      [[-7, 5]],
      [[-5.498, 0]],
      [[-5.498, Number.NaN]],
      [[Number.NaN, 5]],
    ] as [number, number][][]) {
      expect(estProfile(socket315(arcs), tool, st)).toBeCloseTo(41.510, 3);
    }
  });

  test("control absent contour fields (stored): Steiner stands 41.510", () => {
    const absent = layer({ perimeter_mm: 343.662, depth_mm: 8, loop_count: 1 });
    expect(estProfile(absent, tool, st)).toBeCloseTo(41.510, 3);
  });

  test("control tiny perim: exact-C non-positive keeps Steiner fallback 6.9460", () => {
    const tiny = layer({
      perimeter_mm: 10, depth_mm: 8, loop_count: 1,
      contour_sharp: 0, contour_round: 0,
      contour_arcs: [[-5.498, 5]],
    });
    expect(estProfile(tiny, tool, st)).toBeCloseTo(6.946, 3);
  });
});
