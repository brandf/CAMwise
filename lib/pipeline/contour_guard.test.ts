// Degenerate contour-factor guard census (shrinkguard §4.3,
// v426sharpcensus).
//
// contour_sharp / contour_round share shrink's miter-sum form
// (contourFactors: sharp = sum 2*tan(turn/2) over all
// junctions, signed; round = sum theta+2*tan(theta/2) over
// convex line-line junctions) and were not censused for
// degenerate values when shrink was guarded. Census on base
// f9d3b6e (battery_v426sharpcensus §0, probe-measured):
//   emission: a spike outline reads sharp 200004 / round
//             200010.283 (facing cancels only while the tip
//             join charges; gated off, the contour clamps
//             to 0); a pointed-slit outline reads sharp
//             -59988 with round 21.425 (no cancellation —
//             the facing contour explodes).
//   guarded:  outerContourPerim (estProfile/estFinish outer)
//             caps the factor at 2*pi*loops and falls back
//             to Steiner/loop on non-finite or <= 0 exact —
//             EXCEPT exact > 0 at a huge negative factor
//             (sharp -2000, perim 10000: 367.433 s vs
//             Steiner 1004.428).
//   unguarded: estFacing — sharp +7.06e15 clamps the contour
//             to 0 (priced free), sharp -7.06e15 / scalar
//             round +7.06e15 explode, NaN prices NaN, a
//             charged join/kink theta ~ pi explodes, a
//             hostile arc sweep explodes/NaNs. Scalar round
//             under legit joins and NaN join theta/dMax are
//             not charged and already safe.
//
// Guard semantics pinned here (plausibleShrink pattern,
// signed): sharp finite and |sharp| <= 1000/loop, round
// finite and 0 <= round <= 1000/loop, a charged join/kink
// term <= 1000 with theta in (0, pi), an arc sweep finite
// with |theta| <= 2*pi and r finite >= 0. Implausible prices
// the absent-field fallback (facing contour perim -
// 2*pi*toolR; outer Steiner per loop). Only charged forms
// guard, so legit prices — including the arc pinch and the
// plausible-but-large sharp -500 — do not move.
//
// Run: bun test lib/pipeline/contour_guard.test.ts
// Suite-debt re-pin (2026-12-20): capramp3d ac4187ab entry-ramp true-3D term (+0.0158/contour EM6.35 depth8; probe L40 22.991058@ac4187ab^ -> 23.006840@HEAD, cap_ramp_3d 8/0). Fresh-measured pins; decomposition comments predate ramp term.
import { describe, test, expect } from "bun:test";
import {
  estFacing,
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
const D = 7.06e15; // hairpin miter-sum class (shrinkguard DEGEN)
const joins = (n: number): [number, number][] =>
  Array.from({ length: n }, () => [1.571, 10.025]);

describe("contour guard: estFacing", () => {
  // eight_parts P08 30x20 facing (facing_est pin), EM6.35.
  // Absent-sharp fallback measured on base: 16.621.
  function facing(est: PlanInputLayer["est"]): PlanInputLayer {
    return {
      layer: "FACING",
      part: "P08",
      operation: "facing",
      start_depth: 0,
      cut_depth: 3,
      est: {
        area_mm2: 597.917,
        perimeter_mm: 100,
        min_width_mm: 20,
        depth_mm: 3,
        bbox_mm: [550.25, 26.35, 580.25, 46.35],
        loop_count: 1,
        ...est,
      },
    };
  }
  const FALLBACK = 16.621;

  test("controls: legit sharp/round/joins/kink/arc prices unmoved", () => {
    expect(estFacing(facing({}), tool, st)).toBeCloseTo(FALLBACK, 3);
    expect(
      estFacing(
        facing({ contour_sharp: 8, contour_round: 14.283, contour_round_joins: joins(4) }),
        tool, st,
      ),
    ).toBeCloseTo(17.951, 3);
    expect(
      estFacing(facing({ contour_sharp: 8, contour_round: 14.283 }), tool, st),
    ).toBeCloseTo(17.951, 3);
    expect(estFacing(facing({ contour_sharp: 8 }), tool, st)).toBeCloseTo(16.439, 3);
    // Scalar round is not charged under joins — hostile scalar
    // with legit joins already prices legit and must stay.
    expect(
      estFacing(
        facing({ contour_sharp: 8, contour_round: D, contour_round_joins: joins(4) }),
        tool, st,
      ),
    ).toBeCloseTo(17.951, 3);
    // NaN join theta/dMax: not charged, sharp-only price stands.
    expect(
      estFacing(
        facing({ contour_sharp: 8, contour_round: 14.283, contour_round_joins: [[NaN, 9999]] }),
        tool, st,
      ),
    ).toBeCloseTo(16.439, 3);
    expect(
      estFacing(
        facing({ contour_sharp: 8, contour_round: 14.283, contour_round_joins: [[1.571, NaN]] }),
        tool, st,
      ),
    ).toBeCloseTo(16.439, 3);
    // Legit kink stub and arc pinch / circle arc.
    expect(
      estFacing(
        facing({ contour_sharp: 8, contour_round: 0, contour_kink_joins: [[0.14, 0, 9999]] }),
        tool, st,
      ),
    ).toBeCloseTo(16.469, 3);
    expect(
      estFacing(
        facing({ contour_sharp: 0, contour_round: 0, contour_arcs: [[3.5, 2]] }),
        tool, st,
      ),
    ).toBeCloseTo(12.72, 3);
    expect(
      estFacing(
        facing({ contour_sharp: 0, contour_round: 0, contour_arcs: [[6.283, 50]] }),
        tool, st,
      ),
    ).toBeCloseTo(16.621, 3);
    // Plausible-but-large stands (linear-model limit, §4):
    // sharp -500 is inside the cap and keeps its price.
    expect(
      estFacing(facing({ contour_sharp: -500, contour_round: 0 }), tool, st),
    ).toBeCloseTo(70.203, 3);
    // Merged cap scales with loop_count: sharp 1500 over 2
    // loops is plausible and keeps the clamp-0 contour price.
    expect(
      estFacing(
        facing({ loop_count: 2, contour_sharp: 1500, contour_round: 0 }),
        tool, st,
      ),
    ).toBeCloseTo(12.72, 3);
  });

  test("degenerate sharp prices the Steiner-contour fallback", () => {
    // Base: +D/+Inf 12.720 (contour free), -D 7.47e14 s,
    // -Inf Infinity, NaN NaN, slit -59988 6368.284,
    // spike-gated 200004 12.720, merged loop2 2500 12.720.
    for (const sharp of [D, -D, NaN, Infinity, -Infinity, -59988, 200004]) {
      expect(
        estFacing(facing({ contour_sharp: sharp, contour_round: 0 }), tool, st),
      ).toBeCloseTo(FALLBACK, 3);
    }
    expect(
      estFacing(
        facing({
          contour_sharp: 200004,
          contour_round: 200010.283,
          contour_round_joins: [[3.141573, 0.01]],
        }),
        tool, st,
      ),
    ).toBeCloseTo(FALLBACK, 3);
    expect(
      estFacing(
        facing({ loop_count: 2, contour_sharp: 2500, contour_round: 0 }),
        tool, st,
      ),
    ).toBeCloseTo(FALLBACK, 3);
  });

  test("degenerate scalar round prices the fallback", () => {
    // Base: +D 7.47e14 s, -D 12.720, NaN NaN, +Inf Infinity.
    for (const round of [D, -D, NaN, Infinity]) {
      expect(
        estFacing(facing({ contour_sharp: 8, contour_round: round }), tool, st),
      ).toBeCloseTo(FALLBACK, 3);
    }
  });

  test("degenerate charged join/kink/arc prices the fallback", () => {
    // Base: join pi 3.46e15 s, join 3.14 (term 2516) 282.575,
    // kink pi 3.46e15 s, kink NaN NaN, arc -D 7.47e14 s,
    // arc NaN NaN.
    const cases: PlanInputLayer["est"][] = [
      { contour_sharp: 8, contour_round: 14.283, contour_round_joins: [[Math.PI, 9999]] },
      { contour_sharp: 8, contour_round: 14.283, contour_round_joins: [[3.14, 9999]] },
      { contour_sharp: 8, contour_round: 0, contour_kink_joins: [[Math.PI, 0, 9999]] },
      { contour_sharp: 8, contour_round: 0, contour_kink_joins: [[NaN, 0, 9999]] },
      { contour_sharp: 0, contour_round: 0, contour_arcs: [[-D, 5]] },
      { contour_sharp: 0, contour_round: 0, contour_arcs: [[NaN, 5]] },
    ];
    for (const est of cases) {
      expect(estFacing(facing(est), tool, st)).toBeCloseTo(FALLBACK, 3);
    }
  });
});

describe("contour guard: outerContourPerim (estProfile/estFinish outer)", () => {
  function profile(est: PlanInputLayer["est"]): PlanInputLayer {
    return {
      layer: "PROFILE_THRU",
      operation: "profile",
      part: "P06",
      start_depth: 0,
      cut_depth: 8,
      est: { perimeter_mm: 160, depth_mm: 8, loop_count: 1, ...est },
    };
  }
  // Steiner per loop, perim 160, measured on base.
  const STEINER_P = 23.144; // +capramp3d // +2.700 tabbed-bottom verticals (v426stack21 composition)
  const STEINER_F = 12.963;

  test("controls: L40 legit and already-guarded degenerate price Steiner", () => {
    const l40 = {
      contour_sharp: 8,
      contour_round: 17.854,
      contour_round_joins: joins(5),
    };
    expect(estProfile(profile(l40), tool, st)).toBeCloseTo(23.007, 3);
    expect(estFinish(profile(l40), tool, st)).toBeCloseTo(12.871, 3);
    // Cap + finite/>0 check already guard these on base.
    const cases: PlanInputLayer["est"][] = [
      {},
      { contour_sharp: -D, contour_round: 0 },
      { contour_sharp: D, contour_round: 0 },
      { contour_sharp: NaN, contour_round: 0 },
      { contour_sharp: 8, contour_round: D, contour_round_joins: joins(5) },
      { contour_sharp: 8, contour_round: -D, contour_round_joins: joins(5) },
      { contour_sharp: 8, contour_round: NaN, contour_round_joins: joins(5) },
      { contour_sharp: 8, contour_round: 17.854, contour_round_joins: [[NaN, 10]] },
      { ...l40, contour_arcs: [[NaN, 5]] as [number, number][] },
    ];
    for (const est of cases) {
      expect(estProfile(profile(est), tool, st)).toBeCloseTo(STEINER_P, 3);
      expect(estFinish(profile(est), tool, st)).toBeCloseTo(STEINER_F, 3);
    }
  });

  test("huge negative factor at large perim prices Steiner, not exact>0", () => {
    // Base: sharp -2000/perim 10000 estProfile 367.433,
    // round -2000+joins5 363.622, loop2 sharp -3000 55.887.
    // Fallbacks measured on base with fields absent.
    expect(
      estProfile(
        profile({ perimeter_mm: 10000, contour_sharp: -2000, contour_round: 0 }),
        tool, st,
      ),
    ).toBeCloseTo(1007.144, 3);
    expect(
      estFinish(
        profile({ perimeter_mm: 10000, contour_sharp: -2000, contour_round: 0 }),
        tool, st,
      ),
    ).toBeCloseTo(668.957, 3);
    expect(
      estProfile(
        profile({
          perimeter_mm: 10000,
          contour_sharp: 8,
          contour_round: -2000,
          contour_round_joins: joins(5),
        }),
        tool, st,
      ),
    ).toBeCloseTo(1007.144, 3);
    expect(
      estProfile(
        profile({
          perimeter_mm: 10000,
          loop_count: 2,
          contour_sharp: -3000,
          contour_round: 0,
        }),
        tool, st,
      ),
    ).toBeCloseTo(1014.808, 3);
    // Merged cap scales: loop2 sharp -1500 is plausible and
    // keeps its exact price (measured on base).
    expect(
      estProfile(
        profile({
          perimeter_mm: 10000,
          loop_count: 2,
          contour_sharp: -1500,
          contour_round: 0,
        }),
        tool, st,
      ),
    ).toBeCloseTo(534.568, 3);
  });

  // v426kinkjoinbogus (kinkconcavejunction §4.4): hand/stored
  // contour_kink_joins_out records were trusted as-is. The
  // classifier only emits delta in (0, pi) (turn > 1e-4 next
  // to an arc; delta can round to 0.000 at 3 dp), but a bogus
  // charged delta near pi subtracts excess 2*tan(delta/2) -
  // delta ~ 2513 at delta 3.14, pulling the factor far below
  // the 2*pi cap: at perim 10000 exact stays > 0 and prices
  // 210.577/137.923 against Steiner 1007.128/668.957 (base
  // probe). Negative delta adds instead (delta -0.5 prices
  // 22.994 over the legit 22.991; -2 caps to Steiner), and
  // many plausible records sum unbounded (10000 x delta
  // 1.571, excess 4292, at perim 100000 prices 8643.622
  // against Steiner 10007.128). Guard semantics mirror
  // estFacing's charged kink term: a charged record is
  // plausible only for delta 0 (the rounded-to-zero form,
  // excess 0) or a plausibleJoinTerm delta, and the charged
  // excess sum stays under the same 1000/loop cap; implausible
  // prices Steiner per loop. Gated-off records (window
  // excludes d, NaN/inverted window) are not charged and keep
  // the legit price, like estFacing.
  test("bogus charged kink-out delta prices Steiner, controls unmoved", () => {
    const l40 = {
      contour_sharp: 8,
      contour_round: 17.854,
      contour_round_joins: joins(5),
    };
    const out = (delta: number): [number, number, number][] => [[delta, 0, 9999]];
    // Controls: legit record, rounded-to-zero delta, and
    // gated-off bogus records keep their base prices.
    expect(
      estProfile(profile({ ...l40, contour_kink_joins_out: [...out(0.524), ...out(0.524)] }), tool, st),
    ).toBeCloseTo(22.999, 3);
    expect(
      estFinish(profile({ ...l40, contour_kink_joins_out: [...out(0.524), ...out(0.524)] }), tool, st),
    ).toBeCloseTo(12.866, 3);
    expect(estProfile(profile({ ...l40, contour_kink_joins_out: out(0) }), tool, st)).toBeCloseTo(23.007, 3);
    for (const rec of [[3.14, 10, 9999], [3.14, NaN, 9999], [3.14, 9999, 0]] as [number, number, number][]) {
      expect(estProfile(profile({ ...l40, contour_kink_joins_out: [rec] }), tool, st)).toBeCloseTo(23.007, 3);
      expect(estFinish(profile({ ...l40, contour_kink_joins_out: [rec] }), tool, st)).toBeCloseTo(12.871, 3);
    }
    // Plausible-but-large stands (linear-model limit, like
    // sharp -500): delta 3.137 has term 874 <= 1000 and keeps
    // its exact price at perim 10000 (base probe).
    expect(
      estProfile(profile({ ...l40, perimeter_mm: 10000, contour_kink_joins_out: out(3.137) }), tool, st),
    ).toBeCloseTo(731.474, 3);
    // Bogus charged deltas price Steiner. Base: 3.14 at
    // perim 10000 under-prices (above), -0.5 over-prices
    // 22.994/12.873, malformed entries throw or charge a
    // string delta (22.987); pi/>pi/NaN/Inf already fell
    // back to Steiner through exact <= 0 / NaN / the cap.
    for (const delta of [3.14, Math.PI, 3.2, -0.5, -2, NaN, Infinity]) {
      expect(estProfile(profile({ ...l40, contour_kink_joins_out: out(delta) }), tool, st)).toBeCloseTo(STEINER_P, 3);
      expect(estFinish(profile({ ...l40, contour_kink_joins_out: out(delta) }), tool, st)).toBeCloseTo(STEINER_F, 3);
    }
    expect(
      estProfile(profile({ ...l40, perimeter_mm: 10000, contour_kink_joins_out: out(3.14) }), tool, st),
    ).toBeCloseTo(1007.144, 3);
    expect(
      estFinish(profile({ ...l40, perimeter_mm: 10000, contour_kink_joins_out: out(3.14) }), tool, st),
    ).toBeCloseTo(668.957, 3);
    for (const bad of [[5], [null], [["0.524", 0, 9999]]] as unknown[]) {
      const est = { ...l40, contour_kink_joins_out: bad } as PlanInputLayer["est"];
      expect(estProfile(profile(est), tool, st)).toBeCloseTo(STEINER_P, 3);
      expect(estFinish(profile(est), tool, st)).toBeCloseTo(STEINER_F, 3);
    }
  });

  test("aggregate charged kink-out excess over 1000/loop prices Steiner", () => {
    const l40 = {
      contour_sharp: 8,
      contour_round: 17.854,
      contour_round_joins: joins(5),
    };
    const many = (n: number): [number, number, number][] =>
      Array.from({ length: n }, () => [1.571, 0, 9999]);
    // Base: 10000 records (excess 4292) at perim 100000
    // price 8643.622/5759.953, not Steiner.
    expect(
      estProfile(profile({ ...l40, perimeter_mm: 100000, contour_kink_joins_out: many(10000) }), tool, st),
    ).toBeCloseTo(10007.144, 3);
    expect(
      estFinish(profile({ ...l40, perimeter_mm: 100000, contour_kink_joins_out: many(10000) }), tool, st),
    ).toBeCloseTo(6668.957, 3);
    // Under the cap stands: 1000 records (excess 429) keep
    // the base price; the cap scales with loops, so 3000
    // records (excess 1288) stand at loop_count 2 but price
    // Steiner at loop_count 1 (base loop2 price 9603.633).
    expect(
      estProfile(profile({ ...l40, perimeter_mm: 10000, contour_kink_joins_out: many(1000) }), tool, st),
    ).toBeCloseTo(870.670, 3);
    expect(
      estProfile(
        profile({ ...l40, perimeter_mm: 100000, loop_count: 2, contour_kink_joins_out: many(3000) }),
        tool, st,
      ),
    ).toBeCloseTo(9603.665, 3);
    expect(
      estProfile(profile({ ...l40, perimeter_mm: 100000, contour_kink_joins_out: many(3000) }), tool, st),
    ).toBeCloseTo(10007.144, 3);
  });

  // v426kinkwindowguard (kinkjoinbogus §4.2-4.3): the kink
  // window edges and the sibling round-join/arc terms in
  // outerContourPerim are unguarded. Emission census: stored
  // bench jobs carry neither contour_kink_joins_out nor
  // contour_round_joins (grep docs-v4/bench/runs/jobs: 0
  // files), so the surface is hand/stored records; fresh
  // contourFactors windows read [0.295, 9999] (kinkL30),
  // [0.71, 9999] (kink20), [7.42, 9999] (kink8),
  // [0.61, 5.82] (concave fillet kink20) — dMin > 0 (stored
  // >= 0.001 after inward rounding), dMax <= 9999 sentinel.
  // A charged record whose window is not that form prices
  // Steiner; gated-off windows (NaN/inverted/excluding d,
  // incl. the inward-rounded narrow-window form) keep the
  // miter price, like estFacing's gated-off terms.
  const l40 = {
    contour_sharp: 8,
    contour_round: 17.854,
    contour_round_joins: joins(5),
  };
  const kink2 = (w: [number, number, number]) => ({
    ...l40,
    contour_kink_joins_out: [w, w] as [number, number, number][],
  });

  test("kink window controls: legit/zero-dMin/gated-off/plausible-large stand", () => {
    // Legit charged window subtracts the excess.
    expect(estProfile(profile(kink2([0.524, 0.295, 9999])), tool, st)).toBeCloseTo(22.999, 3);
    expect(estFinish(profile(kink2([0.524, 0.295, 9999])), tool, st)).toBeCloseTo(12.866, 3);
    // Zero dMin is the hand form of the same window (charges
    // identically at every estimator radius); delta 0 is the
    // rounded-to-zero classifier form.
    expect(estProfile(profile(kink2([0.524, 0, 9999])), tool, st)).toBeCloseTo(22.999, 3);
    expect(estProfile(profile(kink2([0, 0.295, 9999])), tool, st)).toBeCloseTo(23.007, 3);
    // Gated-off windows never charge: miter price stands.
    for (const w of [
      [0.524, NaN, 9999],
      [0.524, 0.295, NaN],
      [0.524, 5, 2],
      [0.524, -5, -1],
      [0.524, 0, 0],
      [0.524, 0.295, 2],
      [0.524, 4, 9999],
    ] as [number, number, number][]) {
      expect(estProfile(profile(kink2(w)), tool, st)).toBeCloseTo(23.007, 3);
      expect(estFinish(profile(kink2(w)), tool, st)).toBeCloseTo(12.871, 3);
    }
    // Plausible-but-large delta with a legit window stands
    // by the shared cap philosophy (kinkjoinbogus §4.1).
    expect(
      estProfile(
        profile({ perimeter_mm: 10000, ...l40, contour_kink_joins_out: [[3.137, 0.001, 9999]] }),
        tool, st,
      ),
    ).toBeCloseTo(731.474, 3);
  });

  test("bogus charged kink window prices Steiner", () => {
    // Base: every case charges the legit-size excess
    // (22.983/12.866, the legit-window price) at radii the
    // generator never emits; negative dMin also charges
    // below the legit window at EM1.00 (265.896 vs 265.901).
    for (const w of [
      [0.524, -5, 9999],
      [0.524, -Infinity, 9999],
      [0.524, 0.295, 10000],
      [0.524, 0.295, 1e9],
      [0.524, 0.295, Infinity],
    ] as [number, number, number][]) {
      expect(estProfile(profile(kink2(w)), tool, st)).toBeCloseTo(STEINER_P, 3);
      expect(estFinish(profile(kink2(w)), tool, st)).toBeCloseTo(STEINER_F, 3);
    }
    const small = makeEndmill(1, st);
    expect(
      estProfile(profile(kink2([0.349, -1, 9999])), small, st),
    ).toBeCloseTo(estProfile(profile({}), small, st), 3);
  });

  test("sibling round-join/arc terms: bogus charged prices Steiner, controls stand", () => {
    // Controls: theta 0 (rounded-to-zero form), the join
    // dMax (inward guard, never gates outward), a legit
    // concave arc, and its swing window (inward-only) are
    // unmoved.
    expect(
      estProfile(profile({ ...l40, contour_round_joins: [...joins(5), [0, 9999]] }), tool, st),
    ).toBeCloseTo(23.007, 3);
    expect(
      estProfile(
        profile({ ...l40, contour_round_joins: joins(5).map(([t]) => [t, -5] as [number, number]) }),
        tool, st,
      ),
    ).toBeCloseTo(23.007, 3);
    expect(
      estProfile(profile({ ...l40, contour_arcs: [[-1.571, 2]] }), tool, st),
    ).toBeCloseTo(22.458, 3);
    expect(estFinish(profile({ ...l40, contour_arcs: [[-1.571, 2]] }), tool, st)).toBeCloseTo(12.505, 3);
    // Plausible-but-large join theta 3.137 (term 872 <=
    // 1000) stands by the cap philosophy, like the delta.
    expect(
      estProfile(
        profile({ perimeter_mm: 10000, ...l40, contour_round_joins: [...joins(5), [3.137, 9999]] }),
        tool, st,
      ),
    ).toBeCloseTo(1007.144, 3); // cohort F re-pin: outwardroundjoinagg aggregate guard prices Steiner
    // Base bogus: extra join theta 3.139 (term > 1000) at
    // perim 10000 prices 27.300/15.743 (exact > 0
    // under-price, the kinkjoinbogus sibling form); string
    // theta 21.721; arc theta -100 at perim 10000 975.241;
    // concave arc r -2 over-subtracts the vanish (22.270
    // vs legit 22.442); r NaN/Inf price the no-vanish form.
    const bogus: PlanInputLayer["est"][] = [
      { perimeter_mm: 10000, ...l40, contour_round_joins: [...joins(5), [3.139, 9999]] },
      { ...l40, contour_round_joins: [...joins(5), ["1.571", 9999]] as never },
      { ...l40, contour_round_joins: [...joins(5), [-1.571, 9999]] },
      { perimeter_mm: 10000, ...l40, contour_arcs: [[-100, 5]] },
      { ...l40, contour_arcs: [[100, 5]] },
      { ...l40, contour_arcs: [[-1.571, -2]] },
      { ...l40, contour_arcs: [[-1.571, NaN]] },
      { ...l40, contour_arcs: [[-1.571, Infinity]] },
    ];
    for (const est of bogus) {
      const steinerP = est.perimeter_mm === 10000 ? 1007.144 : STEINER_P; // +capramp3d
      const steinerF = est.perimeter_mm === 10000 ? 668.957 : STEINER_F;
      expect(estProfile(profile(est), tool, st)).toBeCloseTo(steinerP, 3);
      expect(estFinish(profile(est), tool, st)).toBeCloseTo(steinerF, 3);
    }
    // Aggregate join b past the 1000/loop cap (600 x 1.571,
    // b = 1200, against a legit scalar round) under-prices
    // at large perim on base (9251.187 vs Steiner
    // 10007.128); under the cap it stands by cap philosophy.
    expect(
      estProfile(
        profile({ perimeter_mm: 100000, ...l40, contour_round_joins: joins(600) }),
        tool, st,
      ),
    ).toBeCloseTo(10007.144, 3);
  });

  test("malformed whole-field/entry forms price Steiner, never throw", () => {
    // Base: kink field number/object and entry number/null
    // THROW TypeError; arcs field string throws on reduce;
    // joins field number throws; kink field string and
    // string components charge by coercion (22.987).
    const cases: PlanInputLayer["est"][] = [
      { ...l40, contour_kink_joins_out: 5 as never },
      { ...l40, contour_kink_joins_out: {} as never },
      { ...l40, contour_kink_joins_out: "abc" as never },
      { ...l40, contour_kink_joins_out: null as never },
      { ...l40, contour_kink_joins_out: [5] as never },
      { ...l40, contour_kink_joins_out: [null] as never },
      { ...l40, contour_kink_joins_out: [["0.524", "0", "9999"]] as never },
      { ...l40, contour_round_joins: 5 as never },
      { ...l40, contour_round_joins: [5] as never },
      { ...l40, contour_arcs: "abc" as never },
      { ...l40, contour_arcs: null as never },
      { ...l40, contour_arcs: [5] as never },
    ];
    for (const est of cases) {
      expect(estProfile(profile(est), tool, st)).toBeCloseTo(STEINER_P, 3);
      expect(estFinish(profile(est), tool, st)).toBeCloseTo(STEINER_F, 3);
    }
  });
});

// v426kinkwindowinward (kinkwindowguard §4.4): the inward
// twins of the outward window guard. estFacing's
// contour_kink_joins window edges were unguarded: a charged
// record with negative/-Inf dMin, dMax past the 9999
// never-refuses sentinel (10000/1e9/+Inf), or string/bool/
// null edges charged the stub term by coercion at radii the
// generator never emits (emission windows round inward,
// dMin > 0 stored >= 0.001, dMax capped by arc r / bbox;
// zero dMin is the hand form and charges as legit, outward
// precedent). Malformed field/entry forms threw TypeError
// (number/object field or entry, null entry) or priced the
// miter by NaN comparison (string field/entry). A hairline
// delta rounds to 0.000 at emission (3 dp) and priced the
// fallback instead of the zero term. contour_outer_notches
// malformed field/entry forms threw TypeError (number/
// object/string/bool field, number/null/object entry);
// string/bool/null components already price nothing (the
// finite check does not coerce) and degenerate numeric
// records price nothing beside legit siblings
// (trimnotchinteract precedent) — that semantics stands.
// Guard philosophy mirrors kinkwindowguard: only charged
// forms guard, gated-off windows (NaN/inverted incl. the
// narrow inward-rounded form/excluding/short) keep the
// miter price, plausible-but-large delta with a legit
// window stands by cap, malformed kink field/entry prices
// the absent-sharp fallback, malformed notch field/entry
// prices nothing (absent-field factor), never throws,
// never charges by coercion. No bench stored job carries
// either field (grep docs-v4/bench/runs/jobs: 0 files
// each), so production delta is zero; hand/stored surface.
// Census: battery_v426kinkwindowinward §0 (probe-measured).
describe("kink window inward + notch malformed (v426kinkwindowinward)", () => {
  const tool1 = makeEndmill(1, st); // toolR 0.5
  function facing(est: PlanInputLayer["est"]): PlanInputLayer {
    return {
      layer: "FACING",
      part: "P08",
      operation: "facing",
      start_depth: 0,
      cut_depth: 3,
      est: {
        area_mm2: 597.917,
        perimeter_mm: 100,
        min_width_mm: 20,
        depth_mm: 3,
        bbox_mm: [550.25, 26.35, 580.25, 46.35],
        loop_count: 1,
        ...est,
      },
    };
  }
  const kink = (v: unknown): PlanInputLayer["est"] =>
    ({ contour_sharp: 8, contour_round: 0, contour_kink_joins: v }) as never;
  const FALLBACK = 16.621; // absent-sharp, measured on base
  const MITER = 16.439; // sharp-only, measured on base
  const LEGIT = 16.469; // [0.14, 0, 9999] charged, measured on base

  test("kink window controls: legit/zero-dMin/gated-off/plausible-large stand", () => {
    expect(estFacing(facing(kink([[0.14, 2.592, 3.581]])), tool, st)).toBeCloseTo(LEGIT, 3);
    // Zero dMin hand form charges as legit at every radius.
    expect(estFacing(facing(kink([[0.14, 0, 9999]])), tool, st)).toBeCloseTo(LEGIT, 3);
    expect(estFacing(facing(kink([[0.14, 0, 9999]])), tool1, st)).toBeCloseTo(1938.932, 3);
    // Gated-off windows keep the miter price: NaN edges,
    // inverted (incl. narrow inward-rounded), excluding,
    // negative-both, zero-both, short entries.
    for (const v of [
      [[0.14, NaN, 9999]],
      [[0.14, 0, NaN]],
      [[0.14, 3.581, 2.592]],
      [[0.14, 3.176, 3.175]],
      [[0.14, 0, 3]],
      [[0.14, 4, 9999]],
      [[0.14, -5, -1]],
      [[0.14, 0, 0]],
      [[0.14]],
      [[0.14, 0]],
      [[]],
    ]) {
      expect(estFacing(facing(kink(v)), tool, st)).toBeCloseTo(MITER, 3);
    }
    // Plausible-but-large delta with a legit window stands
    // by cap philosophy (term 872 <= 1000).
    expect(estFacing(facing(kink([[3.137, 0, 9999]])), tool, st)).toBeCloseTo(108.947, 3);
    // Gated-off bogus delta beside a legit record stands.
    expect(
      estFacing(facing(kink([[0.14, 0, 9999], [Math.PI, 4, 9999]])), tool, st),
    ).toBeCloseTo(LEGIT, 3);
    // Below the legit window the miter stands (EM1.00).
    expect(estFacing(facing(kink([[0.14, 2.592, 3.581]])), tool1, st)).toBeCloseTo(1938.827, 3);
  });

  test("bogus charged kink window prices the fallback, never charges", () => {
    // Base: every form below charges LEGIT (16.469) except
    // delta-0, which prices FALLBACK on base (hairline
    // emission form, zero term — must price MITER).
    for (const v of [
      [[0.14, -1, 9999]],
      [[0.14, -Infinity, 9999]],
      [[0.14, 0, 10000]],
      [[0.14, 0, 1e9]],
      [[0.14, 0, Infinity]],
      [[0.14, 0, 9999.001]],
      [[0.14, "0", "9999"]],
      [[0.14, true, 9999]],
      [[0.14, null, 9999]],
      [[0.14, 0, 9999], [0.14, -1, 9999]],
    ]) {
      expect(estFacing(facing(kink(v)), tool, st)).toBeCloseTo(FALLBACK, 3);
    }
    // Negative dMin charges below the legit window on base
    // (1938.932 at EM1.00, the zero-dMin price); the bogus
    // charged form prices the fallback instead.
    expect(estFacing(facing(kink([[0.14, -1, 9999]])), tool1, st)).toBeCloseTo(1939.471, 3);
    // Hairline delta 0.000 with a legit window: zero term,
    // miter price (base: FALLBACK).
    expect(estFacing(facing(kink([[0, 0, 9999]])), tool, st)).toBeCloseTo(MITER, 3);
  });

  test("malformed kink field/entry prices the fallback, never throws", () => {
    // Base: number/object field and number/null/object
    // entry throw TypeError; string field/entry and null
    // field price MITER by NaN comparison / ?? [].
    for (const v of [5, {}, "abc", null, [5], [null], ["abc"], [{}]]) {
      expect(estFacing(facing(kink(v)), tool, st)).toBeCloseTo(FALLBACK, 3);
    }
  });

  // U-notch4 profile (est_profile_outer pin): factor
  // 30.870/18.111 absent the record, legit [[4, 20]]
  // 27.160/15.649, measured on base.
  function profile(est: PlanInputLayer["est"]): PlanInputLayer {
    return {
      layer: "PROFILE_THRU",
      operation: "profile",
      part: "P06",
      start_depth: 0,
      cut_depth: 8,
      est: {
        perimeter_mm: 240,
        depth_mm: 8,
        loop_count: 1,
        contour_sharp: 8,
        contour_round: 21.425,
        contour_round_joins: joins(6),
        ...est,
      },
    };
  }
  const notch = (v: unknown): PlanInputLayer["est"] =>
    ({ contour_outer_notches: v }) as never;

  test("notch controls: legit/degenerate/coercion-proof forms stand", () => {
    expect(estProfile(profile(notch([[4, 20]])), tool, st)).toBeCloseTo(27.176, 3);
    expect(estFinish(profile(notch([[4, 20]])), tool, st)).toBeCloseTo(15.649, 3);
    // Degenerate numeric records price nothing beside legit.
    expect(
      estProfile(profile(notch([[0, 20], [NaN, 20], [4, 20]])), tool, st),
    ).toBeCloseTo(27.176, 3);
    // String/bool/null components and short entries never
    // charge by coercion: the factor price stands.
    for (const v of [[["4", "20"]], [["4", 20]], [[true, 20]], [[null, 20]], [[4]], [[]]]) {
      expect(estProfile(profile(notch(v)), tool, st)).toBeCloseTo(30.870, 3);
      expect(estFinish(profile(notch(v)), tool, st)).toBeCloseTo(18.111, 3);
    }
    // Cohort F re-pin: a non-tuple entry ("42") is a
    // malformed descriptor — Steiner factor, as below.
    expect(estProfile(profile(notch(["42"])), tool, st)).toBeCloseTo(31.144, 3);
    expect(estFinish(profile(notch(["42"])), tool, st)).toBeCloseTo(18.294, 3);
    expect(
      estProfile(profile(notch([[4, 20], ["4", "20"]])), tool, st),
    ).toBeCloseTo(27.176, 3);
    // Null field: malformed descriptor, Steiner factor
    // (cohort F re-pin).
    expect(estProfile(profile(notch(null)), tool, st)).toBeCloseTo(31.144, 3);
  });

  test("malformed notch field/entry prices the factor, never throws", () => {
    // Base: every form below throws TypeError in
    // outerContourPerim's filter/destructure.
    // Cohort F re-pin: a malformed notch FIELD (non-array
    // or malformed-entry list) prices the Steiner factor
    // 31.129/18.294 on the composed tree, never throws.
    for (const v of [5, {}, "ab", true, [5], [null], [{}]]) {
      expect(estProfile(profile(notch(v)), tool, st)).toBeCloseTo(31.144, 3);
      expect(estFinish(profile(notch(v)), tool, st)).toBeCloseTo(18.294, 3);
    }
    // A malformed entry beside a legit record: the whole
    // descriptor is malformed, Steiner factor stands
    // (cohort F re-pin).
    expect(estProfile(profile(notch([[4, 20], 5])), tool, st)).toBeCloseTo(31.144, 3);
    expect(estFinish(profile(notch([[4, 20], 5])), tool, st)).toBeCloseTo(18.294, 3);
  });
});

// v426inwardkinkagg (kinkwindowinward §4.2): the inward kink
// aggregate was per-entry guarded only — 600 x [0.14,0,9999]
// (each term 0.280, sum 168, under any 1000/loop cap) prices
// 34.234 vs miter 16.439 on the P08 facing fixture, because
// nothing checks the aggregate against the outline that
// could carry it. A kink junction sits next to an arc, so a
// classifier record carries at most 2 kink junctions per
// contour_arcs entry (merged records concat both lists);
// the charged count must stay within 2*arcs + 2/loop (the
// pair-per-loop slack keeps the single/pair hand form
// byte-identical). The charged term sum also caps at
// 1000/loop, mirroring kinkjoinbogus's outward excess cap.
// Bogus aggregate prices the absent-sharp fallback (16.621);
// gated-off entries are not charged and do not trigger it.
describe("contour guard: inward kink aggregate (v426inwardkinkagg)", () => {
  function facing(est: PlanInputLayer["est"]): PlanInputLayer {
    return {
      layer: "FACING",
      part: "P08",
      operation: "facing",
      start_depth: 0,
      cut_depth: 3,
      est: {
        area_mm2: 597.917,
        perimeter_mm: 100,
        min_width_mm: 20,
        depth_mm: 3,
        bbox_mm: [550.25, 26.35, 580.25, 46.35],
        loop_count: 1,
        ...est,
      },
    };
  }
  const FALLBACK = 16.621;
  const kink = (n: number, delta = 0.14): [number, number, number][] =>
    Array.from({ length: n }, () => [delta, 0, 9999]);
  const arcs = (n: number): [number, number][] =>
    Array.from({ length: n }, () => [0.01, 4]);

  test("controls: single/pair, legit comb aggregate, gated-off stand", () => {
    // Single legit entry byte-identical; pair (kink8 form)
    // without arcs stands under the per-loop slack.
    expect(
      estFacing(facing({ contour_sharp: 8, contour_round: 0, contour_kink_joins: kink(1) }), tool, st),
    ).toBeCloseTo(16.469, 3);
    expect(
      estFacing(facing({ contour_sharp: 8, contour_round: 0, contour_kink_joins: kink(2) }), tool, st),
    ).toBeCloseTo(16.499, 3);
    // Legit many-junction comb: 600 kinks carried by 300 arc
    // entries, term sum 168 <= 1000 — unmoved.
    expect(
      estFacing(
        facing({ contour_sharp: 8, contour_round: 0, contour_arcs: arcs(300), contour_kink_joins: kink(600) }),
        tool, st,
      ),
    ).toBeCloseTo(33.916, 3);
    // Gated-off aggregate is not charged: miter stands.
    expect(
      estFacing(
        facing({
          contour_sharp: 8, contour_round: 0,
          contour_kink_joins: Array.from({ length: 600 }, () => [0.14, 9, 10] as [number, number, number]),
        }),
        tool, st,
      ),
    ).toBeCloseTo(16.439, 3);
    // Term cap scales with loop_count: 4000 x 0.14 (term sum
    // 1121) carried by 2000 arcs stands over 2 loops.
    expect(
      estFacing(
        facing({ loop_count: 2, contour_sharp: 8, contour_round: 0, contour_arcs: arcs(2000), contour_kink_joins: kink(4000) }),
        tool, st,
      ),
    ).toBeCloseTo(132.953, 3);
  });

  test("bogus aggregate prices the fallback", () => {
    // Headline: 600 kinks, no arcs to carry them (base 34.234).
    expect(
      estFacing(facing({ contour_sharp: 8, contour_round: 0, contour_kink_joins: kink(600) }), tool, st),
    ).toBeCloseTo(FALLBACK, 3);
    // Just past the pair slack (base 16.528).
    expect(
      estFacing(facing({ contour_sharp: 8, contour_round: 0, contour_kink_joins: kink(3) }), tool, st),
    ).toBeCloseTo(FALLBACK, 3);
    // Count-consistent but term sum past 1000/loop:
    // 600 x 1.571 (term sum 2143) on 300 arcs (base 242.906),
    // and 4000 x 0.14 (term sum 1121) on 2000 arcs, 1 loop
    // (base 132.953; the 2-loop control above stands).
    expect(
      estFacing(
        facing({ contour_sharp: 8, contour_round: 0, contour_arcs: arcs(300), contour_kink_joins: kink(600, 1.571) }),
        tool, st,
      ),
    ).toBeCloseTo(FALLBACK, 3);
    expect(
      estFacing(
        facing({ contour_sharp: 8, contour_round: 0, contour_arcs: arcs(2000), contour_kink_joins: kink(4000) }),
        tool, st,
      ),
    ).toBeCloseTo(FALLBACK, 3);
  });
});

// Notch bbox-consistency (v426notchplausiblecap,
// kinkwindowinward §4.3): a charged outer-notch record
// [width, depth] whose width or depth exceeds the outline
// bbox diagonal is geometrically impossible — both are
// outline segment lengths with endpoints inside the bbox
// (merged bbox is the union). The diagonal, not the max
// side: a rotated legit notch attains depth 100 in an
// 86.267x86.267 bbox (diag 122, census battery §0), so a
// max-side cap refutes legit geometry. Without the check
// [[4,100]] in a 60x40 bbox (diag 72.111) prices the
// filled-bridge correction at face value, 11.176 s vs
// Steiner 31.129 — the exact<=0 fallback only catches
// [[4,1e9]]. Absent/null/implausible bbox keeps today's
// price (no invented refutation); a gated-off record
// (width >= 2d, depth >= d: no correction charged) keeps
// the factor price, the only-charged-forms philosophy.
// Refuted charged records price Steiner per loop.
describe("contour guard: notch bbox consistency (outerContourPerim)", () => {
// Arc aggregate consistency (v426arcaggconsistency,
// kinkwindowguard §4.3): per-entry arc guards cannot see an
// aggregate sweep inconsistent with the sharp/round junction
// evidence. Census on base 19d97c2 (probe-measured from
// contourFactors primitives): a legit 50-tooth filleted comb
// carries the SAME 100 arcs [-1.571, 5] (net sweep -157.1)
// with sharp 208 / round 371.363 / 104 joins at perim
// 4845.398 — the reflex fillets are paid for by convex tooth
// junctions. The bogus form pastes those arcs onto L40 fields
// (sharp 8 / round 17.854 / 5 joins) at perim 10000 and
// under-prices outer 957.111 vs Steiner 1007.128 (facing
// over-prices 34.956 vs fallback 16.621; 100 convex arcs
// clamp the facing contour, 12.720). A legit 50-bump comb
// reads net sweep +157.1 with sharp -192. Net sweep is the
// guarded quantity, never sum |theta|: a tangent wave reads
// sum |theta| 65.973 with sharp 4 / round 7.142 and net
// +3.142 (alternating bumps/bites cancel legitimately).
// Stored bench jobs carry no contour_arcs (grep runs/jobs:
// 0 files), so production delta is zero; the surface is
// hand/stored records. Single-arc forms — including concave
// r = 1e9 at perim 160, price-identical to r = 5 at EM6.35
// (no vanish either way) — stand.
describe("contour guard: arc aggregate consistency", () => {
  function profile(est: PlanInputLayer["est"]): PlanInputLayer {
    return {
      layer: "PROFILE_THRU",
      operation: "profile",
      part: "P06",
      start_depth: 0,
      cut_depth: 8,
      est: {
        perimeter_mm: 240,
        depth_mm: 8,
        loop_count: 1,
        contour_sharp: 8,
        contour_round: 21.425,
        contour_round_joins: joins(6),
        ...est,
      },
    };
  }
  const BBOX: [number, number, number, number] = [0, 0, 60, 40]; // diag 72.111
  const STEINER_P = 31.144; // +capramp3d
  const STEINER_F = 18.294;

  test("controls: legit within bbox, rotated, boundary, plausible-large stand", () => {
    const cases: [PlanInputLayer["est"], number, number][] = [
      // Legit U-notch4x20, with and without bbox.
      [{ contour_outer_notches: [[4, 20]] }, 27.176, 15.649], // +capramp3d
      [{ bbox_mm: BBOX, contour_outer_notches: [[4, 20]] }, 27.176, 15.649], // +capramp3d
      // Legit deep (39 < bbox height 40) and wide shallow.
      [{ bbox_mm: BBOX, contour_outer_notches: [[4, 39]] }, 23.376, 13.117], // +capramp3d
      [{ bbox_mm: BBOX, contour_outer_notches: [[50, 1]] }, 31.143, 18.293],
      // Rotated legit form: depth 90 > max side 80, < diag 113.137.
      [{ bbox_mm: [0, 0, 80, 80], contour_outer_notches: [[4, 90]] }, 13.176, 6.324],
      // Boundary: depth at diag + rounding slack stands.
      [{ bbox_mm: BBOX, contour_outer_notches: [[4, 72.12]] }, 16.752, 8.704],
      // Plausible-but-large under the diagonal stands (cap philosophy).
      [{ bbox_mm: BBOX, contour_outer_notches: [[4, 70]] }, 17.176, 8.986], // +capramp3d
      // Gated-off bogus record charges nothing: factor stands.
      [{ bbox_mm: BBOX, contour_outer_notches: [[1000, 20]] }, 30.870, 18.111],
      // Degenerate records price nothing beside the factor.
      [{ bbox_mm: BBOX, contour_outer_notches: [[0, 1e9]] }, 30.870, 18.111],
      // Absent/null/implausible bbox: no invented refutation.
      [{ contour_outer_notches: [[4, 100]] }, 11.176, 4.995],
      [{ bbox_mm: null, contour_outer_notches: [[4, 100]] }, 11.176, 4.995],
      [{ bbox_mm: [0, 0, 1e9, 40], contour_outer_notches: [[4, 100]] }, 11.176, 4.995],
      // Huge depth already falls back via exact <= 0.
      [{ bbox_mm: BBOX, contour_outer_notches: [[4, 1e9]] }, STEINER_P, STEINER_F],
    ];
    for (const [est, p, f] of cases) {
      expect(estProfile(profile(est), tool, st)).toBeCloseTo(p, 3);
      expect(estFinish(profile(est), tool, st)).toBeCloseTo(f, 3);
    }
  });

  test("charged notch beyond bbox diagonal prices Steiner", () => {
    // Base: [[4,100]] 11.176/4.995, [[4,73]] 16.560/8.587,
    // legit+bogus 4.768/2.559, wide shallow [[1000,1]]
    // 31.127/18.293 (shallow term charged at face value).
    const cases: PlanInputLayer["est"][] = [
      { bbox_mm: BBOX, contour_outer_notches: [[4, 100]] },
      { bbox_mm: BBOX, contour_outer_notches: [[4, 73]] },
      { bbox_mm: BBOX, contour_outer_notches: [[4, 20], [4, 100]] },
      { bbox_mm: BBOX, contour_outer_notches: [[1000, 1]] },
    ];
    for (const est of cases) {
      expect(estProfile(profile(est), tool, st)).toBeCloseTo(STEINER_P, 3);
      expect(estFinish(profile(est), tool, st)).toBeCloseTo(STEINER_F, 3);
    }
  });
});

describe("contour guard: arc aggregate consistency", () => {
  function profile(est: PlanInputLayer["est"]): PlanInputLayer {
    return {
      layer: "PROFILE_THRU",
      operation: "profile",
      part: "P06",
      start_depth: 0,
      cut_depth: 8,
      est: { perimeter_mm: 160, depth_mm: 8, loop_count: 1, ...est },
    };
  }
  function facing(est: PlanInputLayer["est"]): PlanInputLayer {
    return {
      layer: "FACING",
      part: "P08",
      operation: "facing",
      start_depth: 0,
      cut_depth: 3,
      est: {
        area_mm2: 597.917,
        perimeter_mm: 100,
        min_width_mm: 20,
        depth_mm: 3,
        bbox_mm: [550.25, 26.35, 580.25, 46.35],
        loop_count: 1,
        ...est,
      },
    };
  }
  const l40 = {
    contour_sharp: 8,
    contour_round: 17.854,
    contour_round_joins: joins(5),
  };
  const arcs = (n: number, theta: number, r: number): [number, number][] =>
    Array.from({ length: n }, () => [theta, r]);
  // Legit filleted comb fields (census above, 3 dp as emitted).
  const comb = {
    perimeter_mm: 4845.398,
    contour_sharp: 208,
    contour_round: 371.363,
    contour_round_joins: Array.from(
      { length: 104 },
      () => [1.571, 9999] as [number, number],
    ),
    contour_arcs: arcs(100, -1.571, 5),
  };

  test("controls: legit comb / bump comb / single arc unmoved", () => {
    expect(estProfile(profile(comb), tool, st)).toBeCloseTo(491.651, 3);
    expect(estFinish(profile(comb), tool, st)).toBeCloseTo(325.294, 3);
    // Merged comb x2: evidence and sweep both double.
    expect(
      estProfile(
        profile({
          perimeter_mm: 9690.796,
          loop_count: 2,
          contour_sharp: 416,
          contour_round: 742.726,
          contour_round_joins: Array.from(
            { length: 208 },
            () => [1.571, 9999] as [number, number],
          ),
          contour_arcs: arcs(200, -1.571, 5),
        }),
        tool, st,
      ),
    ).toBeCloseTo(983.821, 3);
    // Legit positive aggregate: 50 semicircular bumps.
    expect(
      estProfile(
        profile({
          perimeter_mm: 2305.398,
          contour_sharp: -192,
          contour_round: 14.283,
          contour_round_joins: joins(4),
          contour_arcs: arcs(50, 3.142, 5),
        }),
        tool, st,
      ),
    ).toBeCloseTo(224.062, 3);
    // Rounded rect: net sweep 6.284 on 3 dp fields, sharp/
    // round 0 — the rounding slack must not trip the guard.
    expect(
      estProfile(
        profile({
          perimeter_mm: 111.416,
          contour_sharp: 0,
          contour_round: 0,
          contour_arcs: arcs(4, 1.571, 5),
        }),
        tool, st,
      ),
    ).toBeCloseTo(17.686, 3);
    // Single-arc forms byte-identical, r huge-finite included.
    for (const r of [5, 1e9]) {
      expect(
        estProfile(profile({ ...l40, contour_arcs: [[-1.571, r]] }), tool, st),
      ).toBeCloseTo(22.508, 3);
      expect(
        estFinish(profile({ ...l40, contour_arcs: [[-1.571, r]] }), tool, st),
      ).toBeCloseTo(12.539, 3);
    }
    // Legit comb on the facing consumer (its own fixture).
    expect(
      estFacing(
        facing({
          area_mm2: 30000,
          perimeter_mm: 4845.398,
          min_width_mm: 30,
          bbox_mm: [0, 0, 1520, 30],
          contour_sharp: comb.contour_sharp,
          contour_round: comb.contour_round,
          contour_round_joins: comb.contour_round_joins,
          contour_arcs: comb.contour_arcs,
        }),
        tool, st,
      ),
    ).toBeCloseTo(435.39, 3);
  });

  test("bogus aggregate prices Steiner outer / fallback facing", () => {
    // Base: 957.111/635.612 (r 5), 943.482 (r 0.001 — the
    // perimeter cannot acquit it), loop2 1914.743.
    for (const r of [5, 0.001]) {
      const est = { ...l40, perimeter_mm: 10000, contour_arcs: arcs(100, -1.571, r) };
      expect(estProfile(profile(est), tool, st)).toBeCloseTo(1007.144, 3);
      expect(estFinish(profile(est), tool, st)).toBeCloseTo(668.957, 3);
    }
    expect(
      estProfile(
        profile({
          perimeter_mm: 20000,
          loop_count: 2,
          contour_sharp: 16,
          contour_round: 35.708,
          contour_round_joins: joins(10),
          contour_arcs: arcs(200, -1.571, 5),
        }),
        tool, st,
      ),
    ).toBeCloseTo(2014.808, 3);
    // Facing twins: base 34.956 (concave aggregate) and
    // 12.720 (convex aggregate clamps the contour to 0);
    // fallback 16.621. A hostile scalar round under joins is
    // not charged and must not acquit the aggregate either.
    expect(
      estFacing(facing({ ...l40, contour_arcs: arcs(100, -1.571, 5) }), tool, st),
    ).toBeCloseTo(16.621, 3);
    expect(
      estFacing(
        facing({
          contour_sharp: 0,
          contour_round: 0,
          contour_arcs: arcs(100, 1.571, 50),
        }),
        tool, st,
      ),
    ).toBeCloseTo(16.621, 3);
    expect(
      estFacing(
        facing({ ...l40, contour_round: D, contour_arcs: arcs(100, -1.571, 5) }),
        tool, st,
      ),
    ).toBeCloseTo(16.621, 3);
  });
});

// Inward round-join aggregate (v426roundjoinagg,
// inwardkinkagg §4.3): estFacing charges each
// contour_round_joins term under the per-entry
// plausibleJoinTerm guard only, so 600 x [1.571, 9999]
// prices 243.224 against the miter 16.439 (probe-measured
// on base 19d97c2, P08 facing sharp 8 / EM6.35) even
// though the carried scalar contour_round 14.283 is the
// sum over ALL convex line-line junctions
// (contourFactors: round accumulates theta+2*tan(theta/2)
// at exactly the junctions roundJoins lists, merge sums
// the scalar and concatenates the joins) — a charged
// subset can never exceed the scalar beyond 3-dp rounding
// drift (theta and scalar both round to 3 dp; the drift
// scales with the term derivative 1+sec^2(theta/2) — the
// 30-tooth sawtooth, sharp 44.1 / round 1298.592, drifts
// 3.923 on rounded thetas). A plain 1000/loop term cap is
// NOT the bound: that sawtooth (and a 140-tooth comb,
// round 1014.106) legitimately charges past 1000 at small
// tool radii, scalar carrying the sum. The cap is only
// the secondary bound when no usable scalar is carried
// (absent / NaN / negative — classifier records always
// carry it); a finite scalar, however large, is the
// consistency bound, so a consistently inflated scalar
// stands as the serrated/comb form it is indistinguishable
// from. Gated-off joins are not charged and do not
// trigger; the outward consumer is untouched.
describe("contour guard: inward round-join aggregate (v426roundjoinagg)", () => {
  function facing(est: PlanInputLayer["est"]): PlanInputLayer {
    return {
      layer: "FACING",
      part: "P08",
      operation: "facing",
      start_depth: 0,
      cut_depth: 3,
      est: {
        area_mm2: 597.917,
        perimeter_mm: 100,
        min_width_mm: 20,
        depth_mm: 3,
        bbox_mm: [550.25, 26.35, 580.25, 46.35],
        loop_count: 1,
        ...est,
      },
    };
  }
  const FALLBACK = 16.621;
  const many = (n: number, theta = 1.571, dMax = 9999): [number, number][] =>
    Array.from({ length: n }, () => [theta, dMax]);

  test("controls: legit, consistent-large, gated-off, hostile-scalar prices unmoved", () => {
    // Miter (sharp only) and absent-field fallback exact.
    expect(
      estFacing(facing({ contour_sharp: 8, contour_round: 0 }), tool, st),
    ).toBeCloseTo(16.439, 3);
    expect(estFacing(facing({}), tool, st)).toBeCloseTo(FALLBACK, 3);
    // Legit 4 joins, scalar-consistent within rounding.
    expect(
      estFacing(
        facing({ contour_sharp: 8, contour_round: 14.283, contour_round_joins: joins(4) }),
        tool, st,
      ),
    ).toBeCloseTo(17.951, 3);
    // Consistent charged sum past 1000 stands (serrated/comb
    // form: the scalar carries the sum).
    expect(
      estFacing(
        facing({ contour_sharp: 8, contour_round: 2142.844, contour_round_joins: many(600) }),
        tool, st,
      ),
    ).toBeCloseTo(243.224, 3);
    // Gated-off aggregate charges nothing, miter stands.
    expect(
      estFacing(
        facing({ contour_sharp: 8, contour_round: 14.283, contour_round_joins: many(600, 1.571, 0.01) }),
        tool, st,
      ),
    ).toBeCloseTo(16.439, 3);
    // Hostile/absent scalar under legit joins already prices
    // legit (scalar uncharged under joins) and must stay.
    for (const round of [D, -D, NaN, undefined]) {
      expect(
        estFacing(
          facing({ contour_sharp: 8, contour_round: round, contour_round_joins: joins(4) }),
          tool, st,
        ),
      ).toBeCloseTo(17.951, 3);
    }
    // Secondary cap scales with loops: absent scalar, 500
    // joins (term sum 1785.7 < 2000) over 2 loops stands.
    expect(
      estFacing(
        facing({ loop_count: 2, contour_sharp: 8, contour_round_joins: many(500) }),
        tool, st,
      ),
    ).toBeCloseTo(205.426, 3);
    // Outward consumer byte-identical: L40 legit and the
    // 600-join Steiner fallback.
    const profile = (est: PlanInputLayer["est"]): PlanInputLayer => ({
      layer: "PROFILE_THRU",
      operation: "profile",
      part: "P06",
      start_depth: 0,
      cut_depth: 8,
      est: { perimeter_mm: 160, depth_mm: 8, loop_count: 1, ...est },
    });
    const l40 = { contour_sharp: 8, contour_round: 17.854, contour_round_joins: joins(5) };
    expect(estProfile(profile(l40), tool, st)).toBeCloseTo(23.007, 3);
    expect(estFinish(profile(l40), tool, st)).toBeCloseTo(12.871, 3);
    const bogusOuter = { contour_sharp: 8, contour_round: 17.854, contour_round_joins: many(600) };
    expect(estProfile(profile(bogusOuter), tool, st)).toBeCloseTo(23.144, 3);
    expect(estFinish(profile(bogusOuter), tool, st)).toBeCloseTo(12.963, 3);
  });

  test("bogus aggregate inconsistent with the scalar prices the fallback", () => {
    // Base prices: headline 600x1.571 243.224, 600x0.2
    // 41.882, 100x1.571 54.237, scalar-0 4-join form 17.951
    // (classifier never emits it: scalar is the joins sum).
    const cases: PlanInputLayer["est"][] = [
      { contour_sharp: 8, contour_round: 14.283, contour_round_joins: many(600) },
      { contour_sharp: 8, contour_round: 14.283, contour_round_joins: many(600, 0.2) },
      { contour_sharp: 8, contour_round: 14.283, contour_round_joins: many(100) },
      { contour_sharp: 8, contour_round: 0, contour_round_joins: joins(4) },
      { loop_count: 2, contour_sharp: 8, contour_round: 14.283, contour_round_joins: many(600) },
    ];
    for (const est of cases) {
      expect(estFacing(facing(est), tool, st)).toBeCloseTo(FALLBACK, 3);
    }
  });

  test("bogus aggregate with no usable scalar prices the fallback (term cap)", () => {
    // Base: absent / NaN / -D scalar with 600 joins all
    // price 243.224; loop-2 absent-scalar 600 (sum 2142.8
    // past the 2000 cap) likewise.
    const cases: PlanInputLayer["est"][] = [
      { contour_sharp: 8, contour_round_joins: many(600) },
      { contour_sharp: 8, contour_round: NaN, contour_round_joins: many(600) },
      { contour_sharp: 8, contour_round: -D, contour_round_joins: many(600) },
      { loop_count: 2, contour_sharp: 8, contour_round_joins: many(600) },
    ];
    for (const est of cases) {
      expect(estFacing(facing(est), tool, st)).toBeCloseTo(FALLBACK, 3);
    }
  });
});

// Notch aggregate bound (v426notchaggregatebound,
// notchplausiblecap §4.2): the per-entry diagonal cap
// cannot see a bogus SUM — 3x[[4,20]] in a 60x40 bbox
// prices 19.770 and each extra filled notch subtracts
// another ~3.694 s until exact <= 0 crosses to Steiner
// at 7x. But each record is three disjoint outline segs
// (depth+width+depth; the +90/-90/-90/+90 turn pattern
// cannot overlap the next triple), so sum(2h+w) over the
// valid records cannot exceed the perimeter they were
// read from (merged records concatenate and merged perim
// sums, so the bound holds merged too). Census on base
// 19d97c2 (probe, U-notch fixture perim 240, EM6.35):
// 6x[[4,20]] sum 264 > 240 prices 5.988/3.358,
// 20x shallow [[20,1]] sum 440 prices 36.305/21.745,
// merged 12x at perim 480 prices 17.895/6.716; legit
// combs from contourFactors sit at sum/perim 0.18-0.84
// (3-notch 60x40 comb perim 320 sum 132; tight 10-notch
// 4x39 comb perim 980 sum 820). No bench job.json carries
// the field (0/5), so production delta is zero; surface
// is hand/stored records. The bound needs no bbox, so
// absent/null/implausible bbox guards too (decision
// explicit, unlike the diagonal cap). Only charged forms
// guard (filled d > w/2 or shallow h < d, the
// notchplausiblecap definition): a gated-off aggregate
// charges no correction and keeps the factor price.
// Slack 0.01 + 0.002/record covers 3dp rounding of w, h
// and perim. Plausible aggregates under the bound (3x,
// 5x) stand — filed residual, like plausible-but-large.
describe("contour guard: notch aggregate bound (v426notchaggregatebound)", () => {
  const STEINER_P = 31.144; // +capramp3d
  const STEINER_F = 18.294;
  const rep = (n: number, w: number, h: number): [number, number][] =>
    Array.from({ length: n }, () => [w, h]);
  function profile(
    notches: [number, number][],
    extra: PlanInputLayer["est"] = {},
  ): PlanInputLayer {
    return {
      layer: "PROFILE_THRU",
      operation: "profile",
      part: "P06",
      start_depth: 0,
      cut_depth: 8,
      est: {
        perimeter_mm: 240,
        depth_mm: 8,
        loop_count: 1,
        bbox_mm: [0, 0, 60, 40],
        contour_sharp: 8,
        contour_round: 21.425,
        contour_round_joins: joins(6),
        contour_outer_notches: notches,
        ...extra,
      },
    };
  }
  const price = (L: PlanInputLayer, p: number, f: number) => {
    expect(estProfile(L, tool, st)).toBeCloseTo(p, 3);
    expect(estFinish(L, tool, st)).toBeCloseTo(f, 3);
  };

  test("controls: legit, plausible, gated-off and boundary prices unmoved", () => {
    price(profile([[4, 20]]), 27.176, 15.649); // +capramp3d // single legit
    price(profile([[4, 70]]), 17.176, 8.986); // plausible-large under diag+bound
    // Legit multi-notch combs at their true perimeters.
    price(profile(rep(3, 4, 20), { perimeter_mm: 320 }), 27.786, 16.056);
    price(profile(rep(5, 4, 20), { perimeter_mm: 400 }), 28.397, 16.463);
    price(profile(rep(4, 20, 1), { perimeter_mm: 288 }), 36.760, 22.037);
    // Plausible aggregate under the bound stands (residual).
    price(profile(rep(3, 4, 20)), 19.786, 10.725);
    price(profile(rep(5, 4, 20)), 12.397, 5.806);
    // Gated-off aggregate (w >= 2d, h >= d) charges nothing.
    price(profile(rep(6, 20, 20)), 30.870, 18.111);
    // Boundary: sum 240.02 <= perim 240 + slack 0.022 stands.
    price(profile([...rep(5, 4, 20), [4, 8.01]]), 11.101, 4.945);
    // Degenerate records are filtered before the sum.
    price(
      profile([[4, 20], [0, 1e9], [4, -5], [NaN, 20], [Infinity, 20]]),
      27.176, 15.649, // +capramp3d
    );
    // Merged legit: 6 records against merged perim 480.
    price(
      profile(rep(6, 4, 20), {
        loop_count: 2, perimeter_mm: 480,
        contour_sharp: 16, contour_round: 42.85,
        contour_round_joins: joins(12),
      }),
      40.093, 21.45,
    );
  });

  test("aggregate past perimeter prices Steiner per loop", () => {
    // Base: 6x[[4,20]] 5.988/3.358 in every bbox form,
    // 20x shallow 36.305/21.745, boundary 240.04
    // 11.083/4.944, merged 12x 17.895/6.716.
    price(profile(rep(6, 4, 20)), STEINER_P, STEINER_F);
    price(profile(rep(6, 4, 20), { bbox_mm: undefined }), STEINER_P, STEINER_F);
    price(
      profile(rep(6, 4, 20), { bbox_mm: null as unknown as [number, number, number, number] }),
      STEINER_P, STEINER_F,
    );
    price(profile(rep(6, 4, 20), { bbox_mm: [0, 0, 1e9, 1e9] }), STEINER_P, STEINER_F);
    price(profile(rep(6, 4, 20), { bbox_mm: [NaN, 0, 60, 40] }), STEINER_P, STEINER_F);
    price(profile(rep(20, 20, 1)), STEINER_P, STEINER_F);
    price(profile([...rep(5, 4, 20), [4, 8.02]]), STEINER_P, STEINER_F);
    price(
      profile([...rep(6, 4, 20), [0, 1e9], [4, -5], [NaN, 20]]),
      STEINER_P, STEINER_F,
    );
    price(
      profile(rep(12, 4, 20), {
        loop_count: 2, perimeter_mm: 480,
        contour_sharp: 16, contour_round: 42.85,
        contour_round_joins: joins(12),
      }),
      62.809, 36.588, // +2x capramp3d
    );
  });
});
});

// v426outwardroundjoinagg (roundjoinagg §4.2): the outward
// consumer outerContourPerim subtracts 2B (B the 2*tan(theta/2)
// sum over contour_round_joins) from sharp + scalar round,
// but nothing checked the joins aggregate against the scalar.
// Classifier identity: scalar contour_round is exactly the
// per-join term sum theta + 2*tan(theta/2) over the same
// convex line-line junctions (contourFactors walk; classify
// rounds theta and scalar to 3 dp, merge sums scalar +
// concatenates joins), so term sum == scalar within
// derivative-scaled rounding drift. Base census (probe,
// P06 perim 160 EM6.35, legit L40 profile 22.991 / finish
// 12.871, Steiner 23.129 / 12.963): 10x[1.571,9999] under
// scalar 17.854 prices 16.640 / 8.640 (b subtraction
// under-prices; 600 joins fall to Steiner only through
// exact <= 0), one extra join 21.721 / 12.024, scalar-0
// 5 joins 17.323 / 9.095, dMax-gated-off joins still charge
// outward (10x[1.571,0.01] 16.640 — dMax is the inward
// guard, never gates here), merged loop2 20 joins under
// scalar 35.708 prices 17.803 / 6.655. Reverse inconsistency
// is charged too (both scalar and B enter the factor):
// scalar 17.900 over 5 joins (term sum 17.857) prices
// 23.006 / 12.881, empty joins under scalar 17.854 with
// sharp -20 prices 20.452 / 11.179 (absent joins already
// price Steiner), 1 join sharp -20 prices 19.182 / 10.333.
// Malformed joins field/entry throws on base. kinkwindowguard
// (READY pool, not in this tree) caps aggregate B at
// 1000/loop and guards per-entry theta — headline B is 20,
// so composition does not close this; the aggregate
// consistency guard is the remaining mechanism. Guard
// semantics: |term sum - scalar| <= 0.001*(1+sec^2(theta/2))
// per join + 0.001/loop (3 dp rounding of theta, derivative
// 1+sec^2(theta/2), plus scalar/merged rounding), else
// Steiner per loop; malformed field/entry Steiner, never
// throws. Consistently inflated scalar stands (indistinguish-
// able from a legit comb whose scalar carries the sum).
describe("contour guard: outward round-join aggregate (v426outwardroundjoinagg)", () => {
  function profile(est: PlanInputLayer["est"]): PlanInputLayer {
    return {
      layer: "PROFILE_THRU",
      operation: "profile",
      part: "P06",
      start_depth: 0,
      cut_depth: 8,
      est: { perimeter_mm: 160, depth_mm: 8, loop_count: 1, ...est },
    };
  }
  const STEINER_P = 23.144; // +capramp3d
  const STEINER_F = 12.963;
  const many = (n: number, dMax = 9999): [number, number][] =>
    Array.from({ length: n }, () => [1.571, dMax]);
  const l40 = {
    contour_sharp: 8,
    contour_round: 17.854,
    contour_round_joins: joins(5),
  };

  test("controls: legit / consistent-large / near-boundary / merged stand", () => {
    expect(estProfile(profile(l40), tool, st)).toBeCloseTo(23.007, 3);
    expect(estFinish(profile(l40), tool, st)).toBeCloseTo(12.871, 3);
    // Consistently inflated scalar stands: 10 joins with the
    // scalar carrying their term sum, and a 200-join comb
    // form (term sum 714.281 == scalar, sharp carrying B).
    expect(
      estProfile(profile({ contour_sharp: 8, contour_round: 35.708, contour_round_joins: many(10) }), tool, st),
    ).toBeCloseTo(22.324, 3);
    expect(
      estFinish(profile({ contour_sharp: 8, contour_round: 35.708, contour_round_joins: many(10) }), tool, st),
    ).toBeCloseTo(12.416, 3);
    expect(
      estProfile(profile({ contour_sharp: 91.73, contour_round: 714.281, contour_round_joins: many(200, 10) }), tool, st),
    ).toBeCloseTo(23.006, 3);
    expect(
      estFinish(profile({ contour_sharp: 91.73, contour_round: 714.281, contour_round_joins: many(200, 10) }), tool, st),
    ).toBeCloseTo(12.87, 3);
    // Near-boundary rounding excess/deficit within the
    // derivative-scaled tolerance (5 joins: tol 0.016) stands.
    expect(
      estProfile(profile({ ...l40, contour_round: 17.845 }), tool, st),
    ).toBeCloseTo(23.004, 3);
    expect(
      estProfile(profile({ ...l40, contour_round: 17.866 }), tool, st),
    ).toBeCloseTo(23.011, 3);
    // Rounded-to-zero extra joins charge nothing.
    expect(
      estProfile(
        profile({ ...l40, contour_round_joins: [...joins(5), [0, 9999], [0, 9999]] as [number, number][] }),
        tool, st,
      ),
    ).toBeCloseTo(23.007, 3);
    // Merged legit (loop2, scalar summed + joins concatenated)
    // and scalar-0 empty/absent joins keep base prices.
    expect(
      estProfile(
        profile({ loop_count: 2, contour_sharp: 16, contour_round: 35.708, contour_round_joins: many(10, 10) }),
        tool, st,
      ),
    ).toBeCloseTo(30.534, 3);
    expect(
      estFinish(
        profile({ loop_count: 2, contour_sharp: 16, contour_round: 35.708, contour_round_joins: many(10, 10) }),
        tool, st,
      ),
    ).toBeCloseTo(15.085, 3);
    expect(
      estProfile(profile({ contour_sharp: 8, contour_round: 0, contour_round_joins: [] }), tool, st),
    ).toBeCloseTo(STEINER_P, 3);
    // Cross-shift: same record priced repeatedly (profile,
    // finish, profile) is stateless and byte-identical.
    const rec = profile(l40);
    expect(estProfile(rec, tool, st)).toBeCloseTo(23.007, 3);
    expect(estFinish(rec, tool, st)).toBeCloseTo(12.871, 3);
    expect(estProfile(rec, tool, st)).toBeCloseTo(23.007, 3);
    // Inward twin legit form unmoved (composition: the inward
    // aggregate guard is roundjoinagg's, disjoint consumer).
    expect(
      estFacing(
        {
          layer: "FACING",
          part: "P08",
          operation: "facing",
          start_depth: 0,
          cut_depth: 3,
          est: {
            area_mm2: 597.917,
            perimeter_mm: 100,
            min_width_mm: 20,
            depth_mm: 3,
            bbox_mm: [550.25, 26.35, 580.25, 46.35],
            loop_count: 1,
            contour_sharp: 8,
            contour_round: 14.283,
            contour_round_joins: joins(4),
          },
        },
        tool, st,
      ),
    ).toBeCloseTo(17.951, 3);
  });

  test("aggregate-inconsistent joins price Steiner, not b-subtraction", () => {
    const cases: PlanInputLayer["est"][] = [
      // Headline + one-extra-join + scalar-0 forms.
      { contour_sharp: 8, contour_round: 17.854, contour_round_joins: many(10) },
      { contour_sharp: 8, contour_round: 17.854, contour_round_joins: many(6) },
      { contour_sharp: 8, contour_round: 0, contour_round_joins: many(5) },
      // dMax gates inward only; outward still charges.
      { contour_sharp: 8, contour_round: 17.854, contour_round_joins: many(10, 0.01) },
      // Near-boundary excess past tolerance (0.054 > 0.016).
      { ...l40, contour_round: 17.8 },
      // Reverse inconsistency: scalar over joins / empty joins.
      { ...l40, contour_round: 17.9 },
      { contour_sharp: -20, contour_round: 17.854, contour_round_joins: [] },
      { contour_sharp: -20, contour_round: 17.854, contour_round_joins: many(1) },
    ];
    for (const est of cases) {
      expect(estProfile(profile(est), tool, st)).toBeCloseTo(STEINER_P, 3);
      expect(estFinish(profile(est), tool, st)).toBeCloseTo(STEINER_F, 3);
    }
    // Merged aggregate inconsistency prices Steiner per loop
    // (loop2 Steiner measured on base: 30.778 / 15.268).
    const merged = {
      loop_count: 2,
      contour_sharp: 16,
      contour_round: 35.708,
      contour_round_joins: many(20),
    };
    expect(estProfile(profile(merged), tool, st)).toBeCloseTo(30.809, 3);
    expect(estFinish(profile(merged), tool, st)).toBeCloseTo(15.268, 3);
    // Malformed field/entry: Steiner, never throws (base throws).
    for (const bad of [[5], [null], [["1.571", 9999]], "nope", 5] as unknown[]) {
      const est = { ...l40, contour_round_joins: bad } as PlanInputLayer["est"];
      expect(estProfile(profile(est), tool, st)).toBeCloseTo(STEINER_P, 3);
      expect(estFinish(profile(est), tool, st)).toBeCloseTo(STEINER_F, 3);
    }
  });
});

// v426mixedsignarcagg (arcaggconsistency §4.1): mixed-sign arc
// aggregate (net ~0, sum |theta| large) — DECISION PIN, premise
// refuted by census (battery_v426mixedsignarcagg §0, probe in
// ~/workspace/tmp-scratch/v426mixedsignarcagg/). The filed form
// (L40 fields + 50x[-1.571,0.001] + 50x[+1.571,0.001], perim
// 10000) prices estProfile 1000.176 vs no-arcs 1006.991 — the
// 6.815 s is the aggregated concave vanish correction
// (50 x 0.429 x (3.175-0.001) = 68.147 mm of contour x 3 levels
// / feed 30), and facing 16.058 vs L40-form 18.329 is the same
// 68.147 mm as convex vanish extra contraction. But the form is
// geometrically REALIZABLE and flown-exact: a rect with 25
// rectangular teeth whose every tooth corner is filleted r0.001
// (pitch 40, tooth 20 wide x 154.4 tall, base 1020x100) reads
// through contourFactors as sharp 8 / round 14.283 / joins 4 /
// arcs 50 convex + 50 concave quarter arcs r0.001, perim
// 9959.957 — the same descriptor class as the filed form — and
// its flown outer contour offsetLoopAll(+3.175) is 9911.792 mm,
// exactly the priced formula contour (perim + 2pi*d - 68.147).
// The teeth5 form is likewise flown-exact outer (1646.318) and
// its facing vanish delta vs no-arcs is the exact 13.630 mm.
// At facing scale the same teeth shrunk (pitch 1.2, perim
// 101.157, identical sharp/round/joins/arcs) price facing
// 14.899 on the P08 fixture — a stub-demand/perimeter guard
// (sum (d-r)tan(theta/2) = 158.732 > perim 100) cannot separate
// that legit form from the filed one (ratio 1.57 vs 1.59), and
// fallback would over-price the legit form by more than the
// filed form under-prices vs fallback (16.058 vs 16.621). A
// vanish-aggregate cap or sum |theta| cap false-positives the
// legit teeth (and the tangent wave, sum |theta| 65.973).
// Decision: the mixed-sign aggregate STANDS — plausible-but-
// large philosophy, like sharp -500 above; an invented
// descriptor's under-price is bounded by the vanish aggregate
// it invents, and no descriptor-only check separates it from
// the legit tiny-fillet comb. Pins below lock the decision;
// revisiting it must move them deliberately. Single-sign
// aggregates are arcaggconsistency's net-sweep guard (not this
// slice, composition in battery §4) and are deliberately not
// pinned here.
describe("mixed-sign arc aggregate: decision pin (stands)", () => {
  function profile(est: PlanInputLayer["est"]): PlanInputLayer {
    return {
      layer: "PROFILE_THRU",
      operation: "profile",
      part: "P06",
      start_depth: 0,
      cut_depth: 8,
      est: { perimeter_mm: 160, depth_mm: 8, loop_count: 1, ...est },
    };
  }
  function facing(est: PlanInputLayer["est"]): PlanInputLayer {
    return {
      layer: "FACING",
      part: "P08",
      operation: "facing",
      start_depth: 0,
      cut_depth: 3,
      est: {
        area_mm2: 597.917,
        perimeter_mm: 100,
        min_width_mm: 20,
        depth_mm: 3,
        bbox_mm: [550.25, 26.35, 580.25, 46.35],
        loop_count: 1,
        ...est,
      },
    };
  }
  const mixed = (n: number, r: number): [number, number][] => [
    ...Array.from({ length: n }, () => [-1.571, r] as [number, number]),
    ...Array.from({ length: n }, () => [1.571, r] as [number, number]),
  ];
  const l40 = {
    contour_sharp: 8,
    contour_round: 17.854,
    contour_round_joins: joins(5),
  };

  test("filed form and legit tiny-fillet teeth price the same vanish aggregate", () => {
    // Filed form (arcaggconsistency §4.1), base-measured.
    expect(
      estProfile(profile({ ...l40, perimeter_mm: 10000, contour_arcs: mixed(50, 0.001) }), tool, st),
    ).toBeCloseTo(1000.192, 3);
    expect(
      estFinish(profile({ ...l40, perimeter_mm: 10000, contour_arcs: mixed(50, 0.001) }), tool, st),
    ).toBeCloseTo(664.322, 3);
    expect(estProfile(profile({ ...l40, perimeter_mm: 10000 }), tool, st)).toBeCloseTo(1007.006, 3);
    expect(estFacing(facing({ ...l40, contour_arcs: mixed(50, 0.001) }), tool, st)).toBeCloseTo(16.058, 3);
    expect(estFacing(facing(l40), tool, st)).toBeCloseTo(18.329, 3);
    // Legit teeth25 descriptor (contourFactors-measured, §0):
    // same 6.815 s outer delta, flown contour exact.
    const teeth = {
      perimeter_mm: 9959.957,
      contour_sharp: 8,
      contour_round: 14.283,
      contour_round_joins: joins(4),
    };
    expect(
      estProfile(profile({ ...teeth, contour_arcs: mixed(50, 0.001) }), tool, st),
    ).toBeCloseTo(996.324, 3);
    expect(
      estFinish(profile({ ...teeth, contour_arcs: mixed(50, 0.001) }), tool, st),
    ).toBeCloseTo(661.743, 3);
    expect(estProfile(profile(teeth), tool, st)).toBeCloseTo(1003.139, 3);
    // Facing on the teeth shape's own fixture: vanish delta
    // 68.147 mm / feed 30 = 2.272 s vs no-arcs, round evidence
    // (joins 4) charged and unmoved.
    const teethFacing = {
      ...teeth,
      area_mm2: 1020 * 100 + 25 * 20 * 154.4,
      min_width_mm: 254.4,
      bbox_mm: [0, 0, 1020, 254.4] as [number, number, number, number],
    };
    expect(
      estFacing(facing({ ...teethFacing, contour_arcs: mixed(50, 0.001) }), tool, st),
    ).toBeCloseTo(2400.445, 3);
    expect(estFacing(facing(teethFacing), tool, st)).toBeCloseTo(2402.717, 3);
    // Cross-shift / merged: two loops carry the aggregate
    // additively (descriptor merge is concat); absent fields
    // (stored record) price Steiner/fallback byte-identical.
    expect(
      estProfile(
        profile({
          perimeter_mm: 20000,
          loop_count: 2,
          contour_sharp: 16,
          contour_round: 35.708,
          contour_round_joins: joins(10),
          contour_arcs: mixed(100, 0.001),
        }),
        tool, st,
      ),
    ).toBeCloseTo(2000.904, 3);
    expect(estProfile(profile({ perimeter_mm: 10000 }), tool, st)).toBeCloseTo(1007.144, 3);
    expect(estFacing(facing({}), tool, st)).toBeCloseTo(16.621, 3);
  });

  test("tangent wave and hostile r/theta controls stand as measured", () => {
    // Tangent wave21 (contourFactors: sharp 4, round 7.142,
    // joins 2, 11x[+3.142,10] + 10x[-3.142,10], sum |theta|
    // 65.973, net 3.142): no vanish at EM6.35 (r10 > toolR,
    // concave theta=-pi excluded outer), prices unmoved.
    const wave: [number, number][] = [
      ...Array.from({ length: 11 }, () => [3.142, 10] as [number, number]),
      ...Array.from({ length: 10 }, () => [-3.142, 10] as [number, number]),
    ];
    const waveEst = {
      perimeter_mm: 1119.734,
      contour_sharp: 4,
      contour_round: 7.142,
      contour_round_joins: joins(2),
      contour_arcs: wave,
    };
    expect(estProfile(profile(waveEst), tool, st)).toBeCloseTo(119.117, 3);
    expect(estFinish(profile(waveEst), tool, st)).toBeCloseTo(76.94, 3);
    expect(estFacing(facing(waveEst), tool, st)).toBeCloseTo(45.942, 3);
    // Hostile theta near pi: vanish coefficient
    // 2tan(1.5)-3.0 = 25.2/arc aggregates to a 400 s outer
    // under-price at perim 10000 — stands as the filed
    // residual (hairpin-tooth realizable, battery §4); facing
    // contour clamps to the no-contour price.
    const hairpin: [number, number][] = [
      ...Array.from({ length: 50 }, () => [-3.0, 0.001] as [number, number]),
      ...Array.from({ length: 50 }, () => [3.0, 0.001] as [number, number]),
    ];
    expect(
      estProfile(profile({ ...l40, perimeter_mm: 10000, contour_arcs: hairpin }), tool, st),
    ).toBeCloseTo(607.037, 3);
    expect(estFacing(facing({ ...l40, contour_arcs: hairpin }), tool, st)).toBeCloseTo(12.72, 3);
    // Many small arcs: vanish coefficient ~theta^3/12, aggregate
    // negligible — near no-arcs price.
    const small: [number, number][] = [
      ...Array.from({ length: 500 }, () => [-0.1571, 0.001] as [number, number]),
      ...Array.from({ length: 500 }, () => [0.1571, 0.001] as [number, number]),
    ];
    expect(
      estProfile(profile({ ...l40, perimeter_mm: 10000, contour_arcs: small }), tool, st),
    ).toBeCloseTo(1006.955, 3);
    expect(estFacing(facing({ ...l40, contour_arcs: small }), tool, st)).toBeCloseTo(18.312, 3);
    // r = 0 hand record (classifier drops r<=1e-12 at source):
    // bounded, stands. Single pair: one vanish term.
    expect(
      estProfile(profile({ ...l40, perimeter_mm: 10000, contour_arcs: mixed(50, 0) }), tool, st),
    ).toBeCloseTo(1000.190, 3);
    expect(
      estProfile(
        profile({ ...l40, perimeter_mm: 10000, contour_arcs: [[-1.571, 0.001], [1.571, 0.001]] }),
        tool, st,
      ),
    ).toBeCloseTo(1006.870, 3);
    // NaN never invents a price: NaN r prices no-arcs outer /
    // fallback facing; NaN theta prices Steiner / fallback.
    expect(
      estProfile(profile({ ...l40, perimeter_mm: 10000, contour_arcs: mixed(50, NaN) }), tool, st),
    ).toBeCloseTo(1007.144, 3); // cohort F re-pin
    expect(estFacing(facing({ ...l40, contour_arcs: mixed(50, NaN) }), tool, st)).toBeCloseTo(16.621, 3);
    const nanTheta: [number, number][] = Array.from({ length: 50 }, () => [NaN, 0.001] as [number, number]);
    expect(
      estProfile(profile({ ...l40, perimeter_mm: 10000, contour_arcs: nanTheta }), tool, st),
    ).toBeCloseTo(1007.144, 3);
    expect(estFacing(facing({ ...l40, contour_arcs: nanTheta }), tool, st)).toBeCloseTo(16.621, 3);
  });
});
