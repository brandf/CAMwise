// V-notch sharp-consistency guard (v426sharpconsistency,
// vnotchbridgecap §4.1): a V record's apex contributes
// -2*tan(phi) = -4h/w to contour_sharp, its mouths and every
// other convex line-line junction contribute the round-join
// sum b = sum 2*tan(theta/2), and every remaining junction
// is concave (<= 0) except convex arc kinks. So a legit
// record set satisfies
//   sum 4h/w <= b - contour_sharp + arc-kink allowance
// (slack exactly 0 on a plain V outline, census probe
// ~/workspace/tmp-scratch/v426sharpconsistency/: spike+slit
// cancellation slack 3.99 with b carrying the spike, rect
// notch/serrated/channel/poly slack >= 0, semicircular
// bite+V slack -4 = its two delta=pi/2 kink terms, thin
// arc-leaf tip slack -1.9..-278 by leaf radius — no uncapped
// separator, the allowance is capped). The sibling
// aggregate cap (v426vnotchbridgecap, READY unmerged at
// this base) bounds charged corrections by perim + 1000*d,
// but plausible-but-large inconsistent records stand under
// it: tan400 [[0.1,20]] on the V4x20 sharp (-8.38) prices
// 274.346 s and 100x[[4,20]] 208.192 s against legit
// 27.160 / Steiner 30.749. Inconsistent records price
// Steiner per loop, like the other charged-term guards.
// RED on base fbc6db86: the inconsistent forms price their
// bridge corrections; controls pass.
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

// V4x20 classifier-rounded fields (est_profile_outer pins):
// sharp -8.38, b = 11.620, sum 4h/w = 20, slack ~0.
const vJoins: [number, number][] = [
  [1.571, 10.025], [1.571, 10.025], [1.471, 10.025],
  [1.471, 10.025], [1.571, 10.025], [1.571, 10.025],
];
const base = {
  perimeter_mm: 236.2, depth_mm: 8, loop_count: 1,
  contour_sharp: -8.38, contour_round: 20.845,
  contour_round_joins: vJoins,
};
// Steiner per loop on this outline: contour 236.2 + 2*pi*3.175.
const STEINER_PROFILE = 30.764; // +capramp3d
const STEINER_FINISH = 18.041;

describe("V-notch sharp consistency (v426sharpconsistency)", () => {
  test("controls: legit V4x20 and absent record unmoved", () => {
    expect(estProfile(layer({ ...base, contour_outer_v_notches: [[4, 20]] }), tool, st))
      .toBeCloseTo(27.176, 3);
    expect(estProfile(layer({ ...base }), tool, st)).toBeCloseTo(25.348, 3);
    expect(estFinish(layer({ ...base, contour_outer_v_notches: [[4, 20]] }), tool, st))
      .toBeCloseTo(15.649, 3);
  });

  test("control: spike+slit cancellation stands (b carries the spike)", () => {
    // Spike w0.1 h20 (join theta 3.137 rounded, b 882.95)
    // cancels the V0.1x20 apex in sharp (net 8); rounding
    // slack is covered by the join-derivative tolerance.
    // Spike w0.11 form: sharp -64.726, theta 3.136, b 727.21,
    // raw slack -8.06 — tolerance, not the cap, keeps it.
    const joins: [number, number][] = [
      [1.571, 10], [1.571, 10], [1.568, 10], [1.568, 10],
      [3.137, 10], [1.571, 10], [1.571, 10],
    ];
    const L = layer({
      perimeter_mm: 279.8, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 824.546,
      contour_round_joins: joins,
      contour_outer_v_notches: [[0.1, 20]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(35.124, 3);
    const joins011 = joins.map(([t, d]) => [t === 3.137 ? 3.136 : t, d] as [number, number]);
    const L2 = layer({
      perimeter_mm: 279.8, depth_mm: 8, loop_count: 1,
      contour_sharp: -64.726, contour_round: 735,
      contour_round_joins: joins011,
      contour_outer_v_notches: [[0.1, 20]],
    });
    expect(estProfile(L2, tool, st)).toBeCloseTo(33.175, 3);
  });

  test("control: semicircular bite + V stands (kink allowance)", () => {
    // Bite junctions are convex arc kinks delta pi/2: slack
    // -4, kink terms 2+2 (window [0.024, 2.5] excludes
    // d 3.175 — allowance reads the records, capped).
    const L = layer({
      perimeter_mm: 241.908, depth_mm: 8, loop_count: 1,
      contour_sharp: -4.38, contour_round: 20.845,
      contour_round_joins: vJoins,
      contour_arcs: [[-3.142, 5]],
      contour_kink_joins_out: [[1.571, 0.024, 2.5], [1.571, 0.024, 2.5]],
      contour_kink_joins: [[1.571, 0.024, 2.5], [1.571, 0.024, 2.5]],
      contour_outer_v_notches: [[4, 20]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(28.019, 3);
  });

  test("control: unequal [w,h,minArm] apex form stands", () => {
    // Unequal V w4 h20 split 1/3 (v426unequalvtrim record):
    // apex 2*tan((phi1+phi2)/2) = 20.050, slack ~0. Base
    // prices the symmetric form; the guard must not move it.
    const L = layer({
      perimeter_mm: 236.249, depth_mm: 8, loop_count: 1,
      contour_sharp: -8.425, contour_round: 20.851,
      contour_round_joins: [
        [1.571, 10], [1.571, 10], [1.422, 10],
        [1.521, 10], [1.571, 10], [1.571, 10],
      ],
      contour_outer_v_notches: [[4, 20, 1]] as unknown as [number, number][],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(27.176, 3) // cohort H: unequal form repriced 27.149->27.159908 (vnotchbridgecap/unequalvtrim stack);
  });

  test("control: degenerate/hostile entries price nothing", () => {
    const L = layer({
      ...base,
      contour_outer_v_notches: [
        [0, 20], [-4, 20], [4, 0], [4, -20],
        [Number.NaN, 20], [4, Number.POSITIVE_INFINITY],
      ],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(25.348, 3);
  });

  test("tan400 on inconsistent sharp prices Steiner, not 274.346", () => {
    const L = layer({ ...base, contour_outer_v_notches: [[0.1, 20]] });
    expect(estProfile(L, tool, st)).toBeCloseTo(STEINER_PROFILE, 3);
    expect(estFinish(L, tool, st)).toBeCloseTo(STEINER_FINISH, 3);
  });

  test("100x legit-form records on one sharp price Steiner, not 208.192", () => {
    const L = layer({
      ...base,
      contour_outer_v_notches: Array.from({ length: 100 }, () => [4, 20] as [number, number]),
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(STEINER_PROFILE, 3);
  });

  test("hostile: bogus arc / gated kink records do not evade", () => {
    // A free arc record or a gated-off kink record must not
    // inflate the allowance past its cap.
    const arc = layer({
      ...base,
      contour_arcs: [[0.001, 1]],
      contour_outer_v_notches: [[0.1, 20]],
    });
    expect(estProfile(arc, tool, st)).toBeCloseTo(STEINER_PROFILE, 3);
    const kink = layer({
      ...base,
      contour_kink_joins_out: [[3.139, 100, 200]],
      contour_kink_joins: [[3.139, 100, 200]],
      contour_outer_v_notches: [[0.1, 20]],
    });
    expect(estProfile(kink, tool, st)).toBeCloseTo(STEINER_PROFILE, 3);
  });

  test("hostile: hairline aggregate prices Steiner, bounded finite", () => {
    const L = layer({ ...base, contour_outer_v_notches: [[0.001, 20]] });
    const p = estProfile(L, tool, st);
    expect(Number.isFinite(p)).toBe(true);
    expect(p).toBeCloseTo(STEINER_PROFILE, 3);
  });

  test("cap decision: two bites stand, thin-leaf cancellation past cap prices Steiner", () => {
    // Two semicircular bites + V: slack -8, kink terms 8,
    // inside the 16/loop allowance cap — price unmoved.
    const twoBite = layer({
      perimeter_mm: 297.416, depth_mm: 8, loop_count: 1,
      contour_sharp: -0.38, contour_round: 20.845,
      contour_round_joins: vJoins,
      contour_arcs: [[-3.142, 5], [-3.142, 5]],
      contour_kink_joins_out: Array.from({ length: 4 }, () => [1.571, 0.024, 2.5] as [number, number, number]),
      contour_kink_joins: Array.from({ length: 4 }, () => [1.571, 0.024, 2.5] as [number, number, number]),
      contour_outer_v_notches: [[4, 20]],
    });
    expect(estProfile(twoBite, tool, st)).toBeCloseTo(33.843, 3);
    // Thin arc-leaf tip (R100) cancelling a V0.1x20 slit:
    // slack -44.7, kink term 48.9 — past the cap, Steiner
    // (bounded fallback; no uncapped separator exists, a
    // bogus gated kink record would otherwise evade).
    const leaf = layer({
      perimeter_mm: 280, depth_mm: 8, loop_count: 1,
      contour_sharp: -743.265, contour_round: 21.41,
      contour_round_joins: [
        [1.571, 10], [1.571, 10], [1.568, 10],
        [1.568, 10], [1.571, 10], [1.571, 10],
      ],
      contour_kink_joins_out: [[3.06, 0, 0.279]],
      contour_kink_joins: [[3.06, 0, 0.279]],
      contour_outer_v_notches: [[0.1, 20]],
    });
    expect(estProfile(leaf, tool, st)).toBeCloseTo(35.144, 3);
  });

  test("cross-shift: stored inconsistent record round-trips to Steiner, repeat identical", () => {
    const stored = JSON.parse(JSON.stringify({
      ...base, contour_outer_v_notches: [[0.1, 20]],
    })) as PlanInputLayer["est"];
    const first = estProfile(layer(stored), tool, st);
    const second = estProfile(layer(JSON.parse(JSON.stringify(stored))), tool, st);
    expect(first).toBeCloseTo(STEINER_PROFILE, 3);
    expect(second).toBe(first);
    // Stored legit record written pre-fix reads post-fix unmoved.
    const legit = JSON.parse(JSON.stringify({
      ...base, contour_outer_v_notches: [[4, 20]],
    })) as PlanInputLayer["est"];
    expect(estProfile(layer(legit), tool, st)).toBeCloseTo(27.176, 3);
  });
});
