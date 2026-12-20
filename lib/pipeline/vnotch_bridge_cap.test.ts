// V-notch bridge plausibility cap (v426vnotchbridgecap,
// facingvnotchcopy §4.1): outerContourPerim's symmetric
// V-notch correction (bridge -2L + 2d(asin(a/d) - phi +
// tan(phi)), tan(phi) = 2h/w) is unbounded for hostile
// extreme-aspect contour_outer_v_notches records —
// [[0.001,1e9]] prices estProfile 1.2698e12 s on the base
// (probe ~/workspace/tmp-scratch/v426vnotchbridgecap/).
// A legit record's apex contributes -2*tan(phi) to
// contour_sharp, whose plausibility cap is 1000/loop
// (plausibleSharp; emission past it drops the record,
// sharpsourcecap), and its slopes are outline segments
// (sum 2L <= perim), so the charged corrections' total
// magnitude is legitimately bounded by perim +
// 1000*d*loops. Past that the record set is inconsistent
// with the est it rides on and prices Steiner per loop,
// mirroring kinkjoinbogus's charged-term aggregate cap.
// Malformed field/entry forms price the absent form
// (base throws on a non-array field / null entry).
//
// Fixture: V4x20 layer from est_profile_outer.test.ts
// (perim 236.2, EM6.35 d 3.175): legit [[4,20]] profile
// 27.160 / finish 15.649, absent 25.332 / 14.431, Steiner
// contour 30.749 / 18.041.
//
// Run: bun test lib/pipeline/vnotch_bridge_cap.test.ts
// Suite-debt re-pin (2026-12-20): capramp3d ac4187ab entry-ramp true-3D term (+0.0158/contour EM6.35 depth8; probe L40 22.991058@ac4187ab^ -> 23.006840@HEAD, cap_ramp_3d 8/0). Fresh-measured pins; decomposition comments predate ramp term.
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
const tool = makeEndmill(6.35, st);

const vJoins = (phi: number): [number, number][] => [
  [1.571, 10.025], [1.571, 10.025], [phi, 10.025],
  [phi, 10.025], [1.571, 10.025], [1.571, 10.025],
];
function layer(vn?: unknown, extra: Record<string, unknown> = {}): PlanInputLayer {
  return {
    layer: "PROFILE_THRU",
    operation: "profile",
    part: "P06",
    start_depth: 0,
    cut_depth: 8,
    est: {
      perimeter_mm: 236.2, depth_mm: 8, loop_count: 1,
      contour_sharp: -8.38, contour_round: 20.845,
      contour_round_joins: vJoins(1.471),
      ...(vn !== undefined ? { contour_outer_v_notches: vn } : {}),
      ...extra,
    },
  } as PlanInputLayer;
}
const STEINER_P = 30.764; // +capramp3d
const STEINER_F = 18.041;
const ABSENT_P = 25.348; // +capramp3d

describe("v426vnotchbridgecap: charged V-notch correction bound", () => {
  test("controls: legit / absent / unequal / degenerate unmoved", () => {
    expect(estProfile(layer([[4, 20]]), tool, st)).toBeCloseTo(27.176, 3);
    expect(estFinish(layer([[4, 20]]), tool, st)).toBeCloseTo(15.649, 3);
    expect(estProfile(layer(), tool, st)).toBeCloseTo(ABSENT_P, 3);
    // Unequal cohort form [w,h,minArm] rides verbatim
    // (F unequal pricing: 27.163 composed).
    expect(estProfile(layer([[4, 20, 1.5]]), tool, st)).toBeCloseTo(27.179, 3);
    expect(estProfile(layer([[0, 20], [4, -1], [Number.NaN, 20],
      [4, Number.POSITIVE_INFINITY]]), tool, st)).toBeCloseTo(ABSENT_P, 3);
    // Wide-shallow / huge-square already price the absent form.
    expect(estProfile(layer([[1e9, 0.001]]), tool, st)).toBeCloseTo(ABSENT_P, 3);
    expect(estProfile(layer([[1e9, 1e9]]), tool, st)).toBeCloseTo(ABSENT_P, 3);
  });

  test("controls: plausible-but-large legit forms stand", () => {
    // tan(phi)=400 with consistent sharp -800: correction
    // 2490 mm under perim + 1000*d = 3411 — byte-identical.
    expect(estProfile(layer([[0.1, 20]], { contour_sharp: -800 }), tool, st))
      .toBeCloseTo(23.022, 3);
    // Huge legit part: [[2000,2000]] on perim 6000,
    // |correction| 4456 under 6000 + 3175.
    expect(estProfile(layer([[2000, 2000]], { perimeter_mm: 6000 }), tool, st))
      .toBeCloseTo(601.727, 3);
  });

  test("RED hostile extreme-aspect prices Steiner, not 1.2698e12 s", () => {
    expect(estProfile(layer([[0.001, 1e9]]), tool, st)).toBeCloseTo(STEINER_P, 3);
    expect(estFinish(layer([[0.001, 1e9]]), tool, st)).toBeCloseTo(STEINER_F, 3);
  });

  test("RED hairline record inconsistent with plausible sharp prices Steiner", () => {
    // [[0.002,39]] tan 39000: emission past the sharp cap
    // drops the record, so it cannot legitimately ride a
    // plausible-sharp est. Base: 24781.534 s.
    expect(estProfile(layer([[0.002, 39]]), tool, st)).toBeCloseTo(STEINER_P, 3);
  });

  test("RED aggregate explosion prices Steiner", () => {
    const many = Array.from({ length: 10000 }, () => [4, 20]);
    expect(estProfile(layer(many), tool, st)).toBeCloseTo(STEINER_P, 3);
    // Legit + hostile: the hostile term busts the bound.
    expect(estProfile(layer([[4, 20], [0.001, 1e9]]), tool, st))
      .toBeCloseTo(STEINER_P, 3);
  });

  test("RED malformed field/entry prices Steiner, never throws", () => {
    // F plausibleTupleList guard: a malformed whole field
    // or entry is a bogus record, Steiner per loop.
    expect(estProfile(layer(42), tool, st)).toBeCloseTo(STEINER_P, 3);
    expect(estProfile(layer([null]), tool, st)).toBeCloseTo(STEINER_P, 3);
    expect(estProfile(layer([["4", "20"]]), tool, st)).toBeCloseTo(ABSENT_P, 3); // string entry filtered, absent form
    expect(estProfile(layer([[4, 20], null, "x"]), tool, st)).toBeCloseTo(STEINER_P, 3);
  });

  test("cross-shift: stored round-trip and repeat plan identical", () => {
    const stored = JSON.parse(JSON.stringify(layer([[4, 20]]))) as PlanInputLayer;
    expect(estProfile(stored, tool, st)).toBe(estProfile(layer([[4, 20]]), tool, st));
    const hostile = JSON.parse(JSON.stringify(layer([[0.001, 1e9]]))) as PlanInputLayer;
    expect(estProfile(hostile, tool, st)).toBeCloseTo(STEINER_P, 3);
    expect(estProfile(hostile, tool, st)).toBe(estProfile(hostile, tool, st));
  });
});
