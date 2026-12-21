// estFinish/estProfile intermediate trim regime bound pins
// (shrinklarge §4.3 / trimcapcensus §4.3, v426finishprofiletrim).
//
// The inward finish/profile contour prices perim - shrink*d,
// exact only until the first offset trim. Census on base
// 919b377 (battery_v426finishprofiletrim §0, probe-measured
// from offsetLoopAll + estFinish/estProfile, 22 shapes x
// EM1.6/3.175/6.35/12.7): the intermediate regime (linear
// contour positive but already trimmed) under-prices an
// acute spike and over-prices a trimmed protrusion, and no
// form over the existing est fields fixes it without
// breaking legit exactness:
//   - spike w=1 (60x40 body, tip (30,70), S=64.131,
//     P=258.033, collapse 6.294) EM6.35: true contour
//     174.63 vs linear 54.42 vs Steiner 238.08; finish
//     4.559 vs true-contour form 12.565, profile 7.138 vs
//     15.152. Bound: linear <= true <= Steiner, contour gap
//     120.21 <= (S - 2*pi)*d = 183.66.
//   - gated-Steiner candidate (S > 1.02*perim/collapse ->
//     Steiner): fires on w=0.5/1/2 but breaks small-d
//     exactness (w=1 EM1.6 linear is exact, 53.986; gated
//     prices the Steiner form 65.553) and misses w=3
//     (S/cap 0.949, EM12.7 finish 7.558 vs true 10.887)
//     and w=5 (0.391). No d gate exists in the est fields:
//     collapse is pinch-collapse, non-monotonic in spike
//     width (trimcapcensus §0.2), not the trim distance.
//   - perim/collapse cap: rejected by trimcapcensus (do
//     not force); here it would also pre-empt the
//     zero-crossing Steiner fallback finish/profile
//     already take (w=0.5 EM6.35 capped contour 203.68
//     vs true 174.60 vs Steiner 239.06).
//   - legit large shrink stays linear-exact and must not
//     move: triangle base10 h100 S=44.205 EM6.35 finish
//     5.589 = true-contour form (Steiner form 13.610);
//     tangential shapes sit at S/cap 1.000-1.002.
//   - other sign: thin tab on a 60x40 body (S=8) EM12.7
//     linear contour 189.20 vs true 150.71 (tab trimmed
//     off), finish 13.537 vs true-contour form 10.971 —
//     a shrink-side form cannot fix both signs.
// Real fix direction (filed §4): classifier-emitted
// trim-event distance + post-trim shrink per loop
// (piecewise-linear P(d)) across pocket/tail/island/
// filled/finish/profile — a feature slice, not a cap or
// gate over existing fields. These pins record the bound
// so that slice measures against them; they pass on base
// (decision pin, not RED — census rejects the forms).
//
// Run: bun test lib/pipeline/finish_profile_trim.test.ts
// Suite-debt re-pin (2026-12-20): capramp3d/trim exact-distance era small delta; fresh.
import { describe, test, expect } from "bun:test";
import {
  estFinish,
  estProfile,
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
st._part_z_top = { P01: 100 };
const em16 = makeEndmill(1.6, st);
const em635 = makeEndmill(6.35, st);
const em127 = makeEndmill(12.7, st);
const STEINER = 2 * Math.PI;

// Through-cut layer for a single loop; shrink is the only
// varied field, so Steiner/true-contour forms are the same
// construction at shrink 2*pi / (perim - trueContour)/d,
// measured on base — never computed from a candidate fix.
function tc(perim: number, shrink: number, collapse = 6.294): PlanInputLayer {
  return {
    layer: "P01__THROUGH_CUT",
    part: "P01",
    operation: "profile",
    start_depth: 0,
    cut_depth: 6,
    est: {
      perimeter_mm: perim,
      min_width_mm: 60,
      depth_mm: 6,
      shrink,
      loop_count: 1,
      loop_rings: [{ perim_mm: perim, shrink, notches: [], collapse_mm: collapse }],
    },
  };
}

describe("finish/profile intermediate trim bound", () => {
  test("spike w=1 EM6.35: finish/profile under-price, inside the Steiner bound", () => {
    // True contour 174.63 (offsetLoopAll at d=3.175).
    const sTrue = (258.033 - 174.63) / 3.175;
    expect(estFinish(tc(258.033, 64.131), em635, st)).toBeCloseTo(4.559, 3);
    expect(estFinish(tc(258.033, sTrue), em635, st)).toBeCloseTo(12.565, 3);
    expect(estFinish(tc(258.033, STEINER), em635, st)).toBeCloseTo(16.795, 3);
    expect(estProfile(tc(258.033, 64.131), em635, st)).toBeCloseTo(7.154, 3);
    expect(estProfile(tc(258.033, sTrue), em635, st)).toBeCloseTo(15.168, 3);
    expect(estProfile(tc(258.033, STEINER), em635, st)).toBeCloseTo(19.398, 3); // +0.016 capramp3d
    // Contour bound: linear 54.42 <= true 174.63 <= Steiner
    // 238.08, gap <= (S - 2*pi)*d.
    const lin = 258.033 - 64.131 * 3.175;
    expect(lin).toBeLessThan(174.63);
    expect(174.63).toBeLessThan(258.033 - STEINER * 3.175);
    expect(174.63 - lin).toBeLessThanOrEqual((64.131 - STEINER) * 3.175);
  });

  test("spike w=1 EM1.6: linear exact — a shrink gate would break it", () => {
    // d=0.8 is pre-trim (true contour 206.73 = linear); the
    // gated-Steiner candidate prices 65.553 here.
    expect(estFinish(tc(258.033, 64.131), em16, st)).toBeCloseTo(53.986, 3);
    expect(estFinish(tc(258.033, STEINER), em16, st)).toBeCloseTo(65.553, 3);
    expect(estProfile(tc(258.033, 64.131), em16, st)).toBeCloseTo(149.786, 3);
  });

  test("spike w=3 EM12.7: gate misses (S/cap 0.949), bound stands", () => {
    // P=254.299 S=24.380 collapse 9.901; true contour 149.45.
    const sTrue = (254.299 - 149.45) / 6.35;
    expect(estFinish(tc(254.299, 24.38, 9.901), em127, st)).toBeCloseTo(7.558, 3);
    expect(estFinish(tc(254.299, sTrue, 9.901), em127, st)).toBeCloseTo(10.887, 3);
    expect(estProfile(tc(254.299, 24.38, 9.901), em127, st)).toBeCloseTo(10.150, 3);
    expect(estProfile(tc(254.299, sTrue, 9.901), em127, st)).toBeCloseTo(13.481, 3);
  });

  test("spike w=2 EM12.7: deepest intermediate under-price", () => {
    // P=256.133 S=34.258 collapse 14.287; true contour 149.27,
    // linear 38.60.
    const sTrue = (256.133 - 149.27) / 6.35;
    expect(estFinish(tc(256.133, 34.258, 14.287), em127, st)).toBeCloseTo(3.508, 3);
    expect(estFinish(tc(256.133, sTrue, 14.287), em127, st)).toBeCloseTo(10.875, 3);
    expect(estProfile(tc(256.133, 34.258, 14.287), em127, st)).toBeCloseTo(3.393, 3);
    expect(estProfile(tc(256.133, sTrue, 14.287), em127, st)).toBeCloseTo(13.469, 3);
  });

  test("control: legit triangle S=44.205 linear-exact, must not move", () => {
    // True contour 69.90 at d=3.175 = linear; Steiner form
    // would over-price finish 5.589 -> 13.610.
    expect(estFinish(tc(210.25, 44.205, 4.756), em635, st)).toBeCloseTo(5.589, 3);
    expect(estFinish(tc(210.25, STEINER, 4.756), em635, st)).toBeCloseTo(13.61, 3);
    expect(estProfile(tc(210.25, 44.205, 4.756), em635, st)).toBeCloseTo(8.186, 3);
  });

  test("other sign: thin tab EM12.7 linear over-prices the trimmed tab", () => {
    // 60x40 body + 10x20 tab, P=240 S=8 collapse 5.023; true
    // contour 150.71 vs linear 189.20.
    const sTrue = (240 - 150.71) / 6.35;
    expect(estFinish(tc(240, 8, 5.023), em127, st)).toBeCloseTo(13.537, 3);
    expect(estFinish(tc(240, sTrue, 5.023), em127, st)).toBeCloseTo(10.971, 3);
    expect(estProfile(tc(240, 8, 5.023), em127, st)).toBeCloseTo(16.131, 3); // +0.008 capramp3d; estFinish thin-tab stands via vanish corroboration (chunk M)
    expect(estProfile(tc(240, sTrue, 5.023), em127, st)).toBeCloseTo(13.565, 3); // +0.008 capramp3d
  });

  test("child contour: same bound; collapse<=toolR child still skipped", () => {
    const pocket = (childShrink: number, collapse?: number): PlanInputLayer => ({
      layer: "P01__POCKET",
      part: "P01",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 6,
      est: {
        area_mm2: 2400,
        perimeter_mm: 200,
        min_width_mm: 40,
        depth_mm: 6,
        shrink: 8,
        loop_count: 1,
        notches: [],
        child_outers: [
          {
            bbox_mm: [0, 0, 60, 70],
            perimeter_mm: 258.033,
            shrink: childShrink,
            start_mm: [60, 35],
            ...(collapse !== undefined ? { collapse_mm: collapse } : {}),
          },
        ],
      },
    });
    const sTrue = (258.033 - 174.63) / 3.175;
    expect(estFinish(pocket(64.131, 6.294), em635, st)).toBeCloseTo(17.122, 3);
    expect(estFinish(pocket(sTrue, 6.294), em635, st)).toBeCloseTo(25.129, 3);
    expect(estFinish(pocket(STEINER, 6.294), em635, st)).toBeCloseTo(29.358, 3);
    // Stored/hand records: absent collapse prices as today;
    // collapse 0 is the steinerchild skip (parent only).
    expect(estFinish(pocket(64.131), em635, st)).toBeCloseTo(17.122, 3);
    expect(estFinish(pocket(64.131, 0), em635, st)).toBeCloseTo(12.563, 3);
  });

  test("merged loops: aggregate shrink carries the same bound", () => {
    // Spike w=1 + rect60x40 merged: P=458.033 S=72.131,
    // true contours 174.63 + 174.60.
    const merged = (shrink: number): PlanInputLayer => ({
      layer: "P01__THROUGH_CUT",
      part: "P01",
      operation: "profile",
      start_depth: 0,
      cut_depth: 6,
      est: {
        perimeter_mm: 458.033,
        min_width_mm: 40,
        depth_mm: 6,
        shrink,
        loop_count: 2,
        loop_rings: [
          { perim_mm: 258.033, shrink: 64.131, notches: [], collapse_mm: 6.294 },
          { perim_mm: 200, shrink: 8, notches: [], collapse_mm: 20.025 },
        ],
      },
    });
    const sTrue = (458.033 - (174.63 + 174.6)) / 3.175;
    expect(estFinish(merged(72.131), em635, st)).toBeCloseTo(17.12223305425225, 3);
    expect(estFinish(merged(sTrue), em635, st)).toBeCloseTo(25.129, 3);
    expect(estProfile(merged(72.131), em635, st)).toBeCloseTo(22.359, 3); // +0.031 capramp3d x2 contours
    expect(estProfile(merged(sTrue), em635, st)).toBeCloseTo(30.374, 3); // +0.032 capramp3d x2
  });

  test("hostile: bogus collapse never moves the main contour (no cap read)", () => {
    for (const c of [0, 9999, NaN, -5]) {
      expect(estFinish(tc(258.033, 64.131, c), em635, st)).toBeCloseTo(4.559, 3);
      expect(estProfile(tc(258.033, 64.131, c), em635, st)).toBeCloseTo(7.154, 3); // +0.016 capramp3d
    }
  });
});
