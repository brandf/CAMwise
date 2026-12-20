// Cap composition across excursion corrections
// (v426gapcapcompose, lobegapband §4.2): the gap-band
// correction (v426lobegapband) reads the 2*pi cap
// cumulatively among gap pairs only, while a same-d
// lobe-band record (v426elbowlobeband capAdj) and a
// channel record (v426nonrecttrimrecord factorAfter)
// each read the cap from factorRaw independently —
// does the composed price double-absorb the cap when
// gap+lobe/channel excursions coexist at one d?
// None of the three records is in this tree (all DONE
// awaiting cohort merge); census on the sibling forms
// read read-only + flown geometry (probe
// ~/workspace/tmp-scratch/v426gapcapcompose/probe{,2}.ts,
// battery_v426gapcapcompose_2026-12-10.log §0):
//
// Legit factorExc is always negative (chain junction
// terms: convex theta, concave 2*tan(theta/2) < theta,
// turn sum over the chain is 0 against the mouth
// segment, so fexc < 0; measured hook -1.288, bulb
// -1.717, spiral -3.004, dove -1.343). Write the
// remainder R = factorRaw - sum(fexc) — the rest
// outline's factor. Composed-minus-cumulative error
// per d, swept over factorRaw x fexc for GC/GL/CL/
// GCL/LL: exactly 0 when R <= cap (every legit fresh
// record: R is the rest factor, <= 2*pi*loops once
// kink excess is subtracted via contour_kink_joins_out,
// and rect-rest shapes read R = cap exactly —
// twoExc hook+bulb F 3.279, threeExc F 1.936, both
// R 6.283; composed vs offsetLoopAll flown diff
// <= 0.047 mm contour at 8 d values, the known
// lobe-knot/gap-tail residuals, cap component 0).
// When R > cap by E (stored est whose kink excess was
// never subtracted — no contour_kink_joins_out), the
// error is an OVER-price in [0, E*d] for every kind
// combination (sweep max err/(E*d) = 1.0000), never an
// under-price: each independent cap read absorbs at
// most the shared excess once too often, in the
// conservative direction. The brief's bound
// (factorRaw-cap)*d is not the bound — factorRaw-cap
// is negative in the common case (F 3.279 above) while
// E = R-cap is the quantity that matters, and E = 0
// on fresh records. Positive/hostile fexc (never
// emitted; validation bounds |fexc| <= 100) can flip
// the sign against the cumulative form, but a single
// such record already prices through the corr clamp /
// exact>0 Steiner fallback below — composition adds
// no new hostile surface.
//
// Decision: no single-cumulative-read mechanism. The
// composed sibling forms are exact on legit records
// and bounded-conservative (<= E*d, E the unsubtracted
// kink excess, ~0.025 for two 30deg kinks) on stored
// ones; threading one factorAfter through three
// sibling corrections at stack time would buy back at
// most that stored-est over-price. Stack instruction:
// keep each sibling's cap read as built; if a future
// slice threads them, single-excursion forms must stay
// byte-identical and the delta is bounded by E*d.
//
// Pins below are the in-tree cap behaviour the decision
// rests on (cap absorbed once at 2*pi*loops, corrections
// after the cap additive in full, kink excess subtracted
// before the cap), measured fresh on base 5f4baaf.
// Minimal estimator case as est_profile_outer: depth 8,
// tabs 3, stepdown 3 — 3 contour charges at feed 30.
//
// Run: bun test lib/pipeline/gap_cap_compose_census.test.ts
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
const tool = makeEndmill(6.35, st); // d 3.175, feed 30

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

describe("cap composition decision pins (v426gapcapcompose)", () => {
  // F = 8 + 21.425 - 2*12.005 = 5.420 (below cap);
  // filled notch [4,20] at d 3.175 corr = 40 +
  // (pi-4)*3.175 - bridge(0.327) = 36.947 contour.
  const base = {
    perimeter_mm: 240, depth_mm: 8, loop_count: 1,
    contour_sharp: 8, contour_round: 21.425,
    contour_round_joins: joins(6),
  };

  test("cap absorbed once: F 8.56 prices Steiner contour", () => {
    const L = layer({
      perimeter_mm: 200, depth_mm: 8, loop_count: 1,
      contour_sharp: 8, contour_round: 28.566,
      contour_round_joins: joins(7),
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(27.144, 3);
    expect(estFinish(L, tool, st)).toBeCloseTo(15.628, 3);
  });

  test("two coexisting corrections below cap: additive in full", () => {
    const none = estProfile(layer(base), tool, st);
    const one = estProfile(
      layer({ ...base, contour_outer_notches: [[4, 20]] }), tool, st);
    const two = estProfile(
      layer({ ...base, contour_outer_notches: [[4, 20], [4, 20]] }), tool, st);
    expect(none).toBeCloseTo(30.870, 3);
    expect(one).toBeCloseTo(27.176, 3);
    expect(two).toBeCloseTo(23.481, 3);
    // Second correction subtracts the first (to the
    // helical later-level 3D delta, ~2e-5 s): no cap
    // re-read, no double absorption below cap.
    expect(one - two).toBeCloseTo(none - one, 4);
    expect(none - one).toBeCloseTo((3 * 36.947) / 30, 2);
  });

  test("two corrections above cap: cap once, corrections full", () => {
    // F = 8 + 28.566 - 24.010 = 12.556; contour =
    // perim + cap*d - 2*36.947, only (cap-5.420)*d
    // above the below-cap two-correction price.
    const L = layer({
      ...base, contour_sharp: 16,
      contour_outer_notches: [[4, 20], [4, 20]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(23.755, 3);
    expect(estFinish(L, tool, st)).toBeCloseTo(13.369, 3);
  });

  test("excursions at different d unmoved: unfilled at EM3.175", () => {
    // d 1.5875 < w/2: notch does not fill, h > d, no
    // correction — price is the bare factor price.
    const small = makeEndmill(3.175, st);
    const withRec = estProfile(
      layer({ ...base, contour_outer_notches: [[4, 20], [4, 20]] }), small, st);
    expect(withRec).toBeCloseTo(estProfile(layer(base), small, st), 6);
    expect(withRec).toBeCloseTo(91.000, 3);
  });

  test("merged loops: cap is 2*pi per loop, corrections additive", () => {
    const L = layer({
      perimeter_mm: 480, depth_mm: 8, loop_count: 2,
      contour_sharp: 16, contour_round: 42.85,
      contour_round_joins: joins(12),
      contour_outer_notches: [[4, 20], [4, 20]],
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(54.871, 3);
  });

  test("kink excess subtracted before cap (E=0 fresh form)", () => {
    // kink20 fields: uncapped F 6.288, excess 0.007;
    // with the record the remainder sits under cap and
    // a coexisting filled notch subtracts in full;
    // without it (stored) the price is higher by at
    // most E*d per traversal — bounded over-price.
    const kink = {
      perimeter_mm: 136.698, depth_mm: 8, loop_count: 1,
      contour_sharp: 5.506, contour_round: 8.815,
      contour_arcs: [[1.571, 4]] as [number, number][],
      contour_round_joins: [[1.222, 13.893], [1.571, 13.474], [1.222, 13.893]] as [number, number][],
      contour_outer_notches: [[4, 20]] as [number, number][],
    };
    const fresh = estProfile(layer({
      ...kink,
      contour_kink_joins_out: [[0.349, 0.706, 9999], [0.349, 0.706, 9999]] as [number, number, number][],
    }), tool, st);
    const stored = estProfile(layer(kink), tool, st);
    expect(fresh).toBeCloseTo(16.519, 3);
    expect(stored).toBeGreaterThan(fresh);
    expect(stored - fresh).toBeLessThan((3 * 0.007 * 3.175) / 30 + 0.001);
  });

  test("hostile records never invent price: Steiner / ignored", () => {
    // NaN sharp and huge-negative sharp price Steiner.
    const nanSharp = layer({
      perimeter_mm: 200, depth_mm: 8, loop_count: 1,
      contour_sharp: Number.NaN, contour_round: 28.566,
      contour_round_joins: joins(7),
    });
    expect(estProfile(nanSharp, tool, st)).toBeCloseTo(27.144, 3);
    const negSharp = layer({
      perimeter_mm: 10000, depth_mm: 8, loop_count: 1,
      contour_sharp: -2000, contour_round: 28.566,
      contour_round_joins: joins(7),
    });
    expect(estProfile(negSharp, tool, st)).toBeCloseTo(1007.144, 3);
    // NaN / infinite notch records price nothing.
    const hostileNotch = layer({
      ...base,
      contour_outer_notches: [[Number.NaN, 20], [4, Infinity]] as [number, number][],
    });
    expect(estProfile(hostileNotch, tool, st)).toBeCloseTo(30.870, 3);
    // Absurd filled depth drives exact <= 0: Steiner
    // fallback, never a negative/free contour.
    const huge = layer({ ...base, contour_outer_notches: [[4, 1e9]] as [number, number][] });
    expect(estProfile(huge, tool, st)).toBeCloseTo(31.144, 3);
  });

  test("cross-shift: stored layer reprices identically, unmutated", () => {
    const est = {
      ...base,
      contour_outer_notches: [[4, 20], [4, 20]] as [number, number][],
    };
    const snapshot = JSON.stringify(est);
    const first = estProfile(layer(est), tool, st);
    // Interleave other work, then reprice the same
    // stored record (next shift / re-plan).
    estProfile(layer(base), makeEndmill(12.7, st), st);
    estFinish(layer(est), tool, st);
    expect(estProfile(layer(est), tool, st)).toBe(first);
    expect(JSON.stringify(est)).toBe(snapshot);
  });
});
