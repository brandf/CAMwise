// Outer-profile per-loop contour factor in estFinish
// (helicalunequalfinish §4.1, v426outerperloopfactor):
// decision pin, the estFinish twin of
// profile_helical_outer_factor.test.ts (estProfile).
//
// estFinish's per-loop helical allocation for an outer
// profile is contour_i = perim_i + (contourPerim - perim) /
// contours — the equal outward-factor share. The generator
// flies contour_i = perim_i + F_i*toolR (F_i that loop's
// outward factor, outerContourPerim's form per loop), so
// the share is exact only when the F_i are equal. Synthetic
// bound: perim_i 10/190, F = 0 / 2*pi, toolR 3.175
// (EM6.35), depth 8: true contours 10 / 209.949 fly
// hypot-sum 0.041872 s more at feed 30 than the equal share
// (19.975 / 199.975) prices. Without per-loop records at
// all (the merged/hand form: loop_count 2, no loop_rings /
// loops — profile ests never carry either) the even split
// under-prices the same form by 0.079248 s. Real
// arithmetic, but no producer emits the layer it needs:
//
// - The classifier emits PROFILE_THRU once per part from
//   ONE silhouette outer wire, loop_count 1, no loop_rings
//   / loops on the est (profile_helical_outer_factor
//   census pin). Stored bench census (battery §0): 16/16
//   PROFILE_THRU layers across the five jobs read
//   loop_count 1 with no loop_rings and no loops.
// - The planner never prices a profile finish: the only
//   estFinish caller (finishVariant) splits pocket entries
//   only, so the outer branch is reachable solely by a
//   direct/hand call.
// - A scalar per-loop factor would not even be exact if
//   carried: contour_i(d) also carries that loop's outward
//   kink excess (windowed in d), rectangular-notch trim
//   correction (d-dependent), and the per-loop 2*pi cap —
//   none of which a single F_i encodes. The merged records
//   that do exist (contour_sharp/round sums, joins/arcs/
//   kinks lists) carry no per-loop attribution to recover
//   F_i from. Carrying the full per-loop descriptor set
//   for a layer shape no producer emits is a dead field
//   with parity churn on every fresh profile est.
//
// Decision: the equal share stands in estFinish too, pinned
// below with its synthetic bound. Revisit trigger: a
// producer emitting a multi-loop outer profile
// (loop_count > 1 PROFILE_THRU, or loop_rings on one), or
// the planner pricing profile finishes — then carry
// per-loop descriptors and price contour_i by
// outerContourPerim's form per loop. Hostile hand/merged
// records keep today's guards: inconsistent rings price
// the even split, a degenerate contour_i <= 0 contributes
// no helical length, implausible merged factors price the
// Steiner fallback, and a single-loop outer (the
// production form) is byte-identical with or without a
// ring.
//
// Run: bun test lib/pipeline/est_finish_outer_perloop_factor.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFinish,
  makeEndmill,
  planTools,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { mergeLayerEstimate } from "./classify.ts";
import type { LayerEstimate, ToolplanConfig } from "../model/index.ts";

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
const st = toolplanSettings(CFG);
st._part_z_top = {};
// EM6.35: feed 30, toolR 3.175.
const tool = makeEndmill(6.35, st);

const ring = (perim_mm: number, shrink: number) => ({
  perim_mm,
  shrink,
  notches: [],
  collapse_mm: 9999,
});

function layer(est: PlanInputLayer["est"], depth: number): PlanInputLayer {
  return {
    layer: "PROFILE_THRU",
    operation: "profile",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: { depth_mm: depth, ...est },
  };
}

// Merged outer est whose contourPerim is perim + 2*pi*toolR
// (F = 2*pi total over the two loops): sharp carries the
// whole factor, round 0, no joins/arcs/kinks/notches.
const EST = {
  perimeter_mm: 200,
  loop_count: 2,
  contour_sharp: 2 * Math.PI,
  contour_round: 0,
};
const D = 3.175;
const helical = (cs: number[]) =>
  cs.reduce((s, c) => s + Math.hypot(c, 8), 0) / 30;

describe("estFinish outer: equal factor share decision pin", () => {
  test("unequal F_i (0 / 2pi): equal share under-prices by 0.041872 s", () => {
    const even = estFinish(layer(EST, 8), tool, st);
    const perLoop = estFinish(
      layer({ ...EST, loop_rings: [ring(10, 8), ring(190, 8)] }, 8),
      tool,
      st,
    );
    // Priced contours are the equal share, not the flown
    // 10 / 209.949: the diff vs the even split is exactly
    // the equal-share allocation's helical delta.
    const share = Math.PI * D;
    const per = (200 + 2 * Math.PI * D) / 2;
    expect(perLoop - even).toBeCloseTo(
      helical([10 + share, 190 + share]) - helical([per, per]),
      9,
    );
    // The synthetic bound vs the generator form: true
    // contours 10 + 0*d and 190 + 2*pi*d fly 0.041872 s
    // more than the share prices; the record-less merged
    // form (even split) under-prices by 0.079248 s.
    expect(
      helical([10, 190 + 2 * Math.PI * D]) -
        helical([10 + share, 190 + share]),
    ).toBeCloseTo(0.041872, 6);
    expect(helical([10, 190 + 2 * Math.PI * D]) - helical([per, per])).toBeCloseTo(
      0.079248,
      6,
    );
  });

  test("equal F_i (pi / pi): the share is exact", () => {
    const share = Math.PI * D;
    const perLoop = estFinish(
      layer({ ...EST, loop_rings: [ring(10, 8), ring(190, 8)] }, 8),
      tool,
      st,
    );
    const even = estFinish(layer(EST, 8), tool, st);
    const per = (200 + 2 * Math.PI * D) / 2;
    expect(perLoop - even).toBeCloseTo(
      helical([10 + share, 190 + share]) - helical([per, per]),
      9,
    );
  });

  test("hairpin merged factor: cap binds merged, share sums to contourPerim", () => {
    // F total 100 (a hairpin loop past the per-loop 2*pi
    // cap): the merged cap is 2*pi*contours, so
    // contourPerim = 200 + 4*pi*d and each share is
    // 2*pi*d — sum(contour_i) == contourPerim by
    // construction, unlike the pocket hairpin form where
    // the per-loop Steiner terms need not sum to the flat
    // term. The per-loop cap asymmetry (F_i capped at
    // 2*pi each) is part of the decision bound above.
    const est = { ...EST, contour_sharp: 100 };
    const even = estFinish(layer(est, 8), tool, st);
    const perLoop = estFinish(
      layer({ ...est, loop_rings: [ring(10, 8), ring(190, 8)] }, 8),
      tool,
      st,
    );
    const per = (200 + 4 * Math.PI * D) / 2;
    expect(perLoop - even).toBeCloseTo(
      helical([10 + 2 * Math.PI * D, 190 + 2 * Math.PI * D]) -
        helical([per, per]),
      9,
    );
  });

  test("degenerate contour_i <= 0: no helical length for that loop", () => {
    // Negative merged factor: contourPerim = 200 - 20*d,
    // share -10*d, so the small loop's contour_i is
    // 10 - 31.75 < 0 — skipped helically, flat/entry
    // bundle unchanged (the estProfile precedent).
    const est = { ...EST, contour_sharp: -20 };
    const even = estFinish(layer(est, 8), tool, st);
    const perLoop = estFinish(
      layer({ ...est, loop_rings: [ring(10, 8), ring(190, 8)] }, 8),
      tool,
      st,
    );
    const per = (200 - 20 * D) / 2;
    expect(perLoop - even).toBeCloseTo(
      helical([190 - 10 * D]) - helical([per, per]),
      9,
    );
  });

  test("hostile: inconsistent outer records price the even split", () => {
    const even = estFinish(layer(EST, 8), tool, st);
    for (const rings of [
      [ring(10, 8)], // length mismatch
      [ring(10, 8), ring(180, 8)], // perim-sum mismatch
      [ring(10, NaN), ring(190, 8)], // NaN shrink
      [ring(-10, 8), ring(210, 8)], // negative perim
      [ring(Infinity, 8), ring(190, 8)], // non-finite perim
    ]) {
      expect(estFinish(layer({ ...EST, loop_rings: rings }, 8), tool, st)).toBeCloseTo(
        even,
        12,
      );
    }
    // Implausible merged factor prices the Steiner fallback,
    // byte-identical to the record-less stored form.
    const stored = { perimeter_mm: 200, loop_count: 2 };
    expect(
      estFinish(layer({ ...stored, contour_sharp: 1e9, contour_round: 0 }, 8), tool, st),
    ).toBeCloseTo(estFinish(layer(stored, 8), tool, st), 12);
    expect(
      estFinish(layer({ ...stored, contour_sharp: NaN, contour_round: 0 }, 8), tool, st),
    ).toBeCloseTo(estFinish(layer(stored, 8), tool, st), 12);
  });

  test("production form: single-loop outer unchanged with/without a ring", () => {
    const single = { perimeter_mm: 200, loop_count: 1, contour_sharp: 8, contour_round: 0 };
    expect(
      estFinish(layer({ ...single, loop_rings: [ring(200, 8)] }, 8), tool, st),
    ).toBeCloseTo(estFinish(layer(single, 8), tool, st), 12);
    // No loop_count at all (stored est): same price.
    const { loop_count: _lc, ...noLc } = single;
    expect(estFinish(layer(noLc, 8), tool, st)).toBeCloseTo(
      estFinish(layer(single, 8), tool, st),
      12,
    );
  });

  test("cross-shift: merged profile ests carry sums, no per-loop factor", () => {
    // Two single-loop profile ests folded by
    // mergeLayerEstimate (the addLayer profile merge, which
    // also bumps loop_count): perimeter/sharp/round sum,
    // outline_segs concatenate, but no loop_rings/loops
    // appear and no per-loop factor is recoverable — the
    // merged form prices the even split, and folding a
    // third est (next shift) keeps that form.
    const one = (): LayerEstimate =>
      ({
        perimeter_mm: 100,
        depth_mm: 8,
        loop_count: 1,
        contour_sharp: Math.PI,
        contour_round: 0,
        outline_segs: [[["C", 25, 20, 15.915]]],
      }) as LayerEstimate;
    const merged = one();
    mergeLayerEstimate(merged, one());
    merged.loop_count = 2; // addLayer's profile bump
    expect(merged.perimeter_mm).toBe(200);
    expect(merged.contour_sharp).toBeCloseTo(2 * Math.PI, 3);
    expect(merged.loop_rings).toBeUndefined();
    expect(merged.loops).toBeUndefined();
    expect(merged.outline_segs).toHaveLength(2);
    // The merge rounds the sharp sum to 3 dp (6.283, not
    // 2*pi), so the merged price is EST's form at that
    // rounded factor — the even split either way.
    expect(merged.contour_sharp).toBe(6.283);
    expect(estFinish(layer(merged, 8), tool, st)).toBeCloseTo(
      estFinish(layer({ ...EST, contour_sharp: 6.283 }, 8), tool, st),
      9,
    );
    mergeLayerEstimate(merged, one());
    merged.loop_count = 3;
    expect(merged.loop_rings).toBeUndefined();
    expect(Number.isFinite(estFinish(layer(merged, 8), tool, st))).toBe(true);
  });

  test("planner: a profile layer never gets a finish entry", () => {
    const r = planTools(
      [layer({ ...EST, bbox_mm: [0, 0, 50, 50] }, 8)],
      st,
      { P01: 40 },
      { P01: 8 },
      { P01: 6.35 },
    );
    expect(r.error).toBeNull();
    expect(JSON.stringify(r.plans)).not.toContain('"finish"');
  });
});
