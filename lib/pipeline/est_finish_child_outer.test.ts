// estFinish ignores child-pocket outer finish contours
// (estfinishisland §4.1, v426childouterprice).
//
// A child pocket nested inside an island has its outline added
// to the parent pocket's layer (classify.ts: addLayer with no
// est, so perimeter_mm / loop_count exclude it; the record is
// est.child_outers[] with perimeter + shrink). The generator's
// pocket finish entry flies it as a second outer loop
// (toolpaths.ts pocketGeometry: even nesting depth; buildPocket
// finish: per outer loop the wall contour helical + flat,
// re-entered from clearance) — but estFinish priced the parent
// wall + island contours only, never reading child_outers, so
// the child wall contour priced at zero.
//
// Measured §0 (battery_v426childouterprice_2026-12-09.log, probe
// ~/workspace/tmp-scratch/v426childouterprice/probe.ts, EM6.35
// feed 30 plunge 10, depth 8, gap 5, generator
// toolpathsEnvelope):
//   circles outer R30 / island R18 / child R10: finish feed
//     690.121 (outer 168.736+168.546, island 133.287+133.046,
//     child 43.623+42.883), plunge 15.000 (3 entries), flown at
//     nominal approach 25.884 s. Base estFinish 22.041 s —
//     under 3.844 s (14.8%), exactly the child increment:
//     contour 62.832 - 6.283*3.175 = 42.883 (flown flat),
//     helical + flat + plunge + inter-contour rapid.
//   sharp rects outer 80x80 / island 40x40 / child 20x20:
//     child contour flown flat 54.600 = 80 - 8*3.175 exactly
//     (inward offset trims the sharp corners — the record's
//     shrink, not Steiner 80 - 2*pi*3.175 = 60.051), so
//     perimeter - shrink*toolR is the exact child contour,
//     the form estPocketIsland prices its ring sets with.
//
// Run: bun test lib/pipeline/est_finish_child_outer.test.ts
import { describe, test, expect } from "bun:test";
import {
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
// EM6.35: feed 30, plunge 10 (makeEndmill defaults) — the
// minimal case's tool.
const tool = makeEndmill(6.35, st);

function child(
  perimeter: number,
  shrink: number,
  collapse?: number,
  hairpinOrTipArcs?:
    | { factor: number; dmin: number }
    | [number, number][],
  extra: Record<string, unknown> = {},
  kink?: {
    base: number;
    arcs: [number, number, number, number, number, number][];
  },) {
  return {
    bbox_mm: [40, 40, 60, 60] as [number, number, number, number],
    perimeter_mm: perimeter,
    shrink,
    start_mm: [60, 50] as [number, number],
    ...(collapse !== undefined ? { collapse_mm: collapse } : {}),
    ...(hairpinOrTipArcs !== undefined
      ? Array.isArray(hairpinOrTipArcs)
        ? { tip_arcs: hairpinOrTipArcs }
        : {
            hairpin_factor: hairpinOrTipArcs.factor,
            hairpin_dmin_mm: hairpinOrTipArcs.dmin,
          }
      : {}),
    ...extra,
    ...(kink !== undefined
      ? { kink_base: kink.base, kink_arcs: kink.arcs }
      : {}),
  };
}

function pocket(est: PlanInputLayer["est"]): PlanInputLayer {
  return {
    layer: "POCKET_D8.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 8,
    est,
  };
}

// Outer R30 / island R18 / child R10 as the classifier emits
// them (perims + shrink rounded to 3 dp, loop_count 1 — the
// child outline merges with no est, so neither perimeter_mm
// nor loop_count carries it).
const CIRCLE = {
  perimeter_mm: 188.496,
  depth_mm: 8,
  loop_count: 1,
  shrink: 6.283,
  island_count: 1,
  islands: [
    {
      perim_mm: 113.097,
      bbox_mm: [32, 32, 68, 68] as [number, number, number, number],
      start_mm: [68, 50] as [number, number],
      outward_mm: [1, 0] as [number, number],
    },
  ],
};

describe("estFinish: child-pocket outer finish contours are priced", () => {
  test("circle child pocket: est == flown 25.884 s", () => {
    const L = pocket({ ...CIRCLE, child_outers: [child(62.832, 6.283)] });
    // Outer + island contours as priced today (22.041) plus the
    // child contour 42.883 helical+flat, its plunge 5/10 and
    // inter-contour rapid 23/50: +3.844. Base: 22.041 — the
    // child contour priced at zero.
    expect(estFinish(L, tool, st)).toBeCloseTo(25.884, 3);
  });

  test("sharp-rect child increment: shrink contour, helical + entry", () => {
    // Increment form, so the pin is invariant under the outer
    // contour's own pricing (Steiner today, the parallel
    // estfinish slice's shrink contour): child contour
    // 80 - 8*3.175 = 54.600 (flown flat exactly, §0), feed
    // (54.600 + hypot(54.600, 8)) / 30, plunge 5/10,
    // inter-contour rapid 23/50.
    const withChild = pocket({
      perimeter_mm: 320, depth_mm: 8, loop_count: 1, shrink: 8,
      child_outers: [child(80, 8)],
    });
    const without = pocket({
      perimeter_mm: 320, depth_mm: 8, loop_count: 1, shrink: 8,
    });
    expect(estFinish(withChild, tool, st) - estFinish(without, tool, st))
      .toBeCloseTo(4.619, 3);
  });

  test("two child outers: each contour priced, each entered", () => {
    // The generator flies every child outer loop; the additive
    // term prices each record. Second child R5: contour
    // 31.416 - 6.283*3.175 = 11.467 helical+flat + plunge +
    // inter rapid = +1.808 over the one-child case.
    const L = pocket({
      ...CIRCLE,
      child_outers: [child(62.832, 6.283), child(31.416, 6.283)],
    });
    expect(estFinish(L, tool, st)).toBeCloseTo(27.692, 3);
  });

  test("no child outer: parent + island only, no child leak", () => {
    // Hostile: the child term must not leak into child-less
    // pockets (the estfinishisland price stands).
    expect(estFinish(pocket({ ...CIRCLE }), tool, st)).toBeCloseTo(22.041, 3);
  });

  test("degenerate child records are ignored", () => {
    const L = pocket({
      ...CIRCLE,
      child_outers: [child(0, 6.283), child(-5, 6.283), child(Number.NaN, 6.283)],
    });
    expect(estFinish(L, tool, st)).toBeCloseTo(22.041, 3);
  });

  test("degenerate shrink falls back to the Steiner contour", () => {
    // A hairpin child can carry an absurd shrink (the
    // classifier's loopShrink on near-degenerate outlines);
    // perimeter - shrink*toolR <= 0 must not price a negative
    // contour — the Steiner contour perim - 2*pi*toolR stands,
    // mirroring the estfinish degenerate-shrink guard. Child
    // perim 80: contour 60.051, increment 4.981.
    const withChild = pocket({
      perimeter_mm: 320, depth_mm: 8, loop_count: 1, shrink: 8,
      child_outers: [child(80, 1e9)],
    });
    const without = pocket({
      perimeter_mm: 320, depth_mm: 8, loop_count: 1, shrink: 8,
    });
    expect(estFinish(withChild, tool, st) - estFinish(without, tool, st))
      .toBeCloseTo(4.981, 3);
  });

  test("child too small to form a contour prices nothing", () => {
    // Perimeter below the Steiner offset (2*pi*3.175 = 19.949):
    // the generator's inward offset vanishes and no wall
    // contour is flown — never a negative contour price.
    const L = pocket({ ...CIRCLE, child_outers: [child(10, 6.283)] });
    expect(estFinish(L, tool, st)).toBeCloseTo(22.041, 3);
  });

  test("non-pocket layer never prices child outers", () => {
    // A profile finish flies no child contours; child records
    // on a non-pocket est (stored/hand-written) price nothing.
    // Outer contour 188.496 + 2*pi*3.175 = 208.445 helical+flat
    // + 0.96 entry terms (the est_finish_island profile pin).
    const L: PlanInputLayer = {
      layer: "PROFILE_THRU",
      operation: "profile",
      part: "P01",
      start_depth: 0,
      cut_depth: 8,
      est: { ...CIRCLE, child_outers: [child(62.832, 6.283)] },
    };
    expect(estFinish(L, tool, st)).toBeCloseTo(14.861, 3);
  });
});

// childouterprice §4.2 (v426steinerchild): the degenerate-shrink
// Steiner fallback over-prices a sharp/hairpin child whose ring
// does not form at the tool radius at all — the generator skips
// it (tool_too_large, no ring fits at wall offset toolR) while
// estFinish prices the Steiner contour. Measured §0 (battery
// v426steinerchild, probe ~/workspace/tmp-scratch/
// v426steinerchild/probe.ts, outer rect 80 / island 40, EM6.35,
// no-child flown = est 33.5662 s):
//   rect 6x6 (P24 S8, shrink contour -1.400, Steiner 4.051):
//     skipped, flown incr 0, est incr +1.394.
//   hairpin 6x30 (P66.299 S24.420, Steiner 46.350): skipped,
//     flown 0, est +4.073.
//   tri 10.9 (P32.7 S10.392, Steiner 12.751): skipped, est +1.887.
//   rect 6x20 (P52 S8, shrink contour +26.600): skipped,
//     est +2.773 — vanishing is not fallback-only.
//   spike-body (P107.801 S284.028, Steiner 87.852): FLIES, flat
//     contour 104.88, flown incr 7.966, est Steiner incr 6.829 —
//     the forming-hairpin fallback UNDER-prices; no exact contour
//     is a function of (perimeter, shrink), so it stays (pin).
// The exact signal is the record's collapse_mm (largest wall
// offset forming a ring, loop_rings convention): measured
// rect6/rect6x20 3.026, tri10.9 3.164, hairpin 2.720 — all
// <= toolR 3.175, exactly the skipped set; spike-body 5.065 and
// rect20 10.026 > toolR, flown.
describe("estFinish: vanishing child (collapse <= toolR) prices nothing", () => {
  const base = { perimeter_mm: 320, depth_mm: 8, loop_count: 1, shrink: 8 };
  const incr = (c: ReturnType<typeof child>, t = tool) =>
    estFinish(pocket({ ...base, child_outers: [c] }), t, st) -
    estFinish(pocket({ ...base }), t, st);

  test("sharp rect 6x6: Steiner fallback priced a skipped contour", () => {
    // Base incr +1.394 (Steiner 4.051 helical+flat+entry);
    // generator flies nothing.
    expect(incr(child(24, 8, 3.026))).toBeCloseTo(0, 3);
  });

  test("hairpin child: Steiner fallback priced a skipped contour", () => {
    // Base incr +4.073 (Steiner 46.350); generator flies nothing.
    expect(incr(child(66.299, 24.42, 2.72))).toBeCloseTo(0, 3);
  });

  test("sharp tri 10.9: collapse just under toolR prices nothing", () => {
    // Base incr +1.887 (Steiner 12.751); collapse 3.164 <= 3.175.
    expect(incr(child(32.7, 10.392, 3.164))).toBeCloseTo(0, 3);
  });

  test("vanishing rect 6x20: positive shrink contour still skipped", () => {
    // Shrink contour +26.600 priced +2.773 on base; the ring
    // does not form (collapse 3.026 <= toolR), generator skips.
    expect(incr(child(52, 8, 3.026))).toBeCloseTo(0, 3);
  });

  test("forming child (collapse > toolR) priced as today", () => {
    // Rect 20x20 collapse 10.026: shrink contour 54.600,
    // increment 4.619 — the collapse guard must not eat it.
    expect(incr(child(80, 8, 10.026))).toBeCloseTo(4.619, 3);
  });

  test("collapse is tool-relative: rect 6x6 forms under EM3.175", () => {
    // toolR 1.5875 < collapse 3.026: shrink contour
    // 24 - 8*1.5875 = 11.300, feed 15.88 / plunge 5.29,
    // increment 2.989 measured on base.
    expect(incr(child(24, 8, 3.026), makeEndmill(3.175, st)))
      .toBeCloseTo(2.989, 3);
  });

  test("absent collapse: stored record keeps Steiner fallback", () => {
    // No collapse signal, never invented: rect 6x6 without the
    // field prices the Steiner contour as today (+1.394).
    expect(incr(child(24, 8))).toBeCloseTo(1.394, 3);
  });

  test("non-finite / never-collapse records price as today", () => {
    // NaN collapse is no signal; 9999 is the degenerate
    // never-collapses cap — neither may skip a priced contour.
    expect(incr(child(80, 8, Number.NaN))).toBeCloseTo(4.619, 3);
    expect(incr(child(80, 8, 9999))).toBeCloseTo(4.619, 3);
  });

  test("decision pin: forming hairpin without arc factor keeps Steiner", () => {
    // Spike-body collapse 5.065 > toolR, shrink contour
    // -793.988: Steiner 87.852 prices incr 6.829 against flown
    // 7.966 (flat contour 104.88, §0) — under by 1.137 s. A
    // record carrying hairpin_factor prices the arc contour
    // instead (v426hairpinsteiner below); a stored record
    // without it keeps the Steiner guard, never invented.
    expect(incr(child(107.801, 284.028, 5.065))).toBeCloseTo(6.829, 3);
  });
});

// steinerchild §4.2 (v426steinersliver): the collapse sliver
// edge — tri side 11 collapse 3.193 > toolR priced +1.227
// while the generator skips it. Measured §0 (battery
// v426steinersliver, probes ~/workspace/tmp-scratch/
// v426steinersliver/probe{,2,3,4}.ts, EM6.35, depth 8): the
// generator skip is a single exact-degeneracy point per
// family, non-monotonic in collapse_mm — tri 10.99 (collapse
// 3.190) FLIES an inverted sliver, tri 11.00 (3.193) skips,
// tri 11.01 (3.196) flies; rect 6.34 (3.196) flies, rect
// 6.35 = tool dia (3.201) skips, rect 6.36 (3.206) flies.
// No estimator threshold separates flown from skipped (the
// skipped collapse is bracketed by flown values on both
// sides); widening the skip test to toolR + 0.05 would
// under-price every flown band child (tri 10.95..11.11,
// rect 6.30..6.39 all form) by the same ~1.23 s entry term
// to fix the exact points, breaking err-toward-charging.
// Decision pin: the bound stands — priced-but-skipped only
// at exact degeneracy, collapse in (toolR, toolR + ~0.03],
// over-price one entry term (+ Steiner-fallback contour
// when the shrink contour vanishes): 1.227 s tri / 1.464 s
// rect in this minimal case. Outside the band the skip
// test is exact (collapse <= toolR <=> offset null;
// collapse > toolR + 0.05 always forms, both sweeps).
describe("decision pin: collapse sliver band err-toward-charging", () => {
  const base = { perimeter_mm: 320, depth_mm: 8, loop_count: 1, shrink: 8 };
  const incr = (c: ReturnType<typeof child>) =>
    estFinish(pocket({ ...base, child_outers: [c] }), tool, st) -
    estFinish(pocket({ ...base }), tool, st);

  test("tri 11.00 exact degeneracy: priced 1.227, generator skips", () => {
    // Shrink contour 33 - 10.392*3.175 = +0.005: the price is
    // the entry term (plunge 0.5 + rapid 0.46 + helical
    // hypot(0.005, 8)/30 = 0.267). Flown incr 0 (§0).
    expect(incr(child(33, 10.392, 3.193))).toBeCloseTo(1.227, 3);
  });

  test("tri 11.01 flown bracket above the skip prices the same", () => {
    // Collapse 3.196 > 3.193 and the generator FLIES it — a
    // threshold widened to catch tri 11.00 would skip this
    // flown contour and under-price by the same entry term.
    expect(incr(child(33.03, 10.392, 3.196))).toBeCloseTo(1.228, 3);
  });

  test("rect 6.35 = tool dia: Steiner fallback priced 1.464, skipped", () => {
    // Shrink contour 25.4 - 8*3.175 = 0, so the Steiner
    // contour 5.451 prices on top of the entry term — the
    // rect-family bound. Flown incr 0 (§0).
    expect(incr(child(25.4, 8, 3.201))).toBeCloseTo(1.464, 3);
  });

  test("rect 6.36 flown bracket above the skip prices entry only", () => {
    // Collapse 3.206, generator flies the 0.04 contour:
    // entry term 1.228, as priced.
    expect(incr(child(25.44, 8, 3.206))).toBeCloseTo(1.228, 3);
  });
});

// steinerchild §4.1 (v426hairpinsteiner): the forming-hairpin
// Steiner fallback under-prices the wall contour the generator
// actually flies — the UNTRIMMED offsetLoop contour, whose
// hairpin tip join becomes an arc excursion up the spike once
// toolR passes the junction's flip radius (far miter outside
// the offsetter's join tolerance). Contour = perimeter -
// F*toolR in the arc regime, F the signed arc factor (ordinary
// junctions at their miter contribution 2*tan(theta/2),
// hairpin junctions at -|theta|). Measured §0 (battery
// v426hairpinsteiner, probes ~/workspace/tmp-scratch/
// v426hairpinsteiner/probe*.ts, EM6.35 toolR 3.175):
//   spike-body (source): P107.801 S284.028 F0.920 dMin0.138,
//     flown contour 104.88, incr 7.962 form / 7.966 flown;
//     base Steiner incr 6.829.
//   spike hw2 (intermediate: linear contour positive but the
//     spike already arc-joined): P116.200 S24.380 F1.438
//     dMin3.137, flown contour 111.632, incr 8.412; base
//     linear incr 3.573. Below dMin (EM3.175) the linear
//     contour 77.496 is exact — the factor must not apply.
//   two-spike: P175.601 S560.057 F-6.198 (contour longer than
//     perimeter), flown 195.273, incr 13.984; base 11.344.
//   notch (concave hairpin): P107.601 S266.029 F8.844, flown
//     contour 79.609 vs factor form 79.521, incr 6.275;
//     base Steiner 6.816 over-prices.
describe("estFinish: forming hairpin child prices the arc contour", () => {
  const base = { perimeter_mm: 320, depth_mm: 8, loop_count: 1, shrink: 8 };
  const incr = (c: ReturnType<typeof child>, t = tool) =>
    estFinish(pocket({ ...base, child_outers: [c] }), t, st) -
    estFinish(pocket({ ...base }), t, st);

  test("spike-body: arc factor prices the flown contour, not Steiner", () => {
    // Base incr 6.829 (Steiner 87.852); flown contour 104.88.
    expect(incr(child(107.801, 284.028, 5.065, { factor: 0.92, dmin: 0.138 })))
      .toBeCloseTo(7.962, 3);
  });

  test("intermediate spike: arc factor beats the positive linear contour", () => {
    // Base incr 3.573 (linear contour 38.793); flown 111.632.
    expect(incr(child(116.2, 24.38, 6.299, { factor: 1.438, dmin: 3.137 })))
      .toBeCloseTo(8.412, 3);
  });

  test("below the flip radius the linear contour stands", () => {
    // EM3.175 toolR 1.5875 < dMin 3.137: linear contour
    // 77.496 is the flown contour; factor must not apply.
    expect(
      incr(child(116.2, 24.38, 6.299, { factor: 1.438, dmin: 3.137 }),
        makeEndmill(3.175, st)),
    ).toBeCloseTo(11.191, 3);
  });

  test("two-spike child: negative factor, contour longer than perimeter", () => {
    // Base incr 11.344 (Steiner 155.652); flown 195.273.
    expect(incr(child(175.601, 560.057, 4.94, { factor: -6.198, dmin: 0.138 })))
      .toBeCloseTo(13.984, 3);
  });

  test("notch child: arc factor removes the Steiner over-price", () => {
    // Base incr 6.816 (Steiner 87.652); factor contour
    // 79.521 vs flown 79.609.
    expect(incr(child(107.601, 266.029, 4.968, { factor: 8.844, dmin: 0.138 })))
      .toBeCloseTo(6.275, 3);
  });

  test("hostile hairpin fields fall back to today's pricing", () => {
    // Non-finite / implausible factor or dMin is no signal:
    // the Steiner fallback stands, never an invented contour.
    expect(incr(child(107.601, 282.029, 5.068, { factor: Number.NaN, dmin: 0 })))
      .toBeCloseTo(6.816, 3);
    expect(incr(child(107.601, 282.029, 5.068, { factor: -1e9, dmin: 0 })))
      .toBeCloseTo(6.816, 3);
    expect(incr(child(107.601, 282.029, 5.068, { factor: 0.902, dmin: Number.NaN })))
      .toBeCloseTo(6.816, 3);
  });
});

// hairpinfilletedtip §4.1 (v426concavefilletednotch): a child
// outline with a concave filleted notch — the signed miter sum
// is negative (tri notch hw0.5 rf0.05 reads -48.131), so
// loopShrink's absolute value is not the contour baseline:
// perimeter - shrink*toolR vanishes into the Steiner fallback
// at large toolR and under-prices hugely at small toolR, while
// the concave arc grows as (r + d)*|theta| and never vanishes.
// The flown contour is perimeter - F*toolR with F the signed
// sum taking each concave tangent arc at its sweep theta
// instead of the miter term 2*tan(theta/2) — exact (err 0.000)
// on every tangent form measured §0 (battery
// v426concavefilletednotch, probes ~/workspace/tmp-scratch/
// v426concavefilletednotch/probe{,2}.ts, generator offsetLoop):
//   tri notch hw0.5 rf0.05: P106.170 S48.131 F8.794
//     collapse3.225; EM6.35 contour flown 78.250 vs Steiner
//     86.220, incr 6.190 vs 6.720; EM3.175 flown 92.210 vs
//     linear-abs 29.762, incr 13.040 vs 5.220.
//   stadium notch w0.5: P110.571 S6.283 (run -pi, shrink
//     astronomic -> Steiner emitted) F8.858 collapse2.250;
//     EM3.175 flown 96.508 vs Steiner 100.596, incr 13.581
//     vs 14.095.
//   rect slot fillet r1 (signed sum positive 8): P99.142 S8
//     F8.858 collapse4.000; EM6.35 flown 71.016 vs linear
//     73.742, incr 5.709 vs 5.891 — the same mechanism past
//     the negative-signed headline.
//   two tri notches: P172.341 S104.262 F9.588 collapse3.225;
//     EM3.175 flown 157.120 vs linear-abs 6.825, incr 21.206
//     vs 2.497.
//   tri notch hw2 rf0.5: P100.204 S3.498 F8.626
//     collapse4.144; EM6.35 flown 72.818 vs linear-abs
//     89.098, incr 5.829 vs 6.912.
//   filled combo (sharp rect slot + tri notch): EM6.35 fills
//     the slot, filled perim 146.170, flown contour 118.250
//     = filled - F*toolR (the slot's corners cancel in F),
//     incr 8.852 vs Steiner-on-filled 9.383.
// concavefilletednotch §4.2 + hairpinfilletedtip §4.2
// (v426kinkedjunctiondetour): kinked (non-tangent) arc
// junctions on a child outline are unmodelled — the tangent
// forms (signed_shrink / tip_arcs siblings) exclude them, so
// the linear shrink contour stands and mis-prices both ways.
// Measured §0 (battery v426kinkedjunctiondetour, probe
// ~/workspace/tmp-scratch/v426kinkedjunctiondetour/probe5.ts,
// generator offsetLoop contour = pocket-ring call, err 0.0000
// on every form flown):
//   kinked concave notch arc r2 (theta -3.840, junction turns
//     0.631): P94.914 shrink4.105 base7.819; EM6.35 flown
//     contour 68.091 vs today linear 81.879 (incr 5.515 vs
//     6.432); EM3.175 flown 81.491 vs today 88.396.
//   semicircular scallop r5 (mouth turns pi/2): P125.708
//     shrink8 base6.858; EM3.175 flown 112.002 vs today
//     113.008 (the sibling body's +1.006 contour err at
//     d1.5875); EM6.35 flown 98.694 vs today 100.308.
//   kinked filleted tip arc r0.5 (theta 3.491, turns -0.282):
//     P105.735 shrink22.867 base7.616; EM3.175 flown 76.829
//     vs today 69.432 (constant 7.396 past r — the vanish
//     extension); EM1.0 (d = r) flown 101.697 vs 94.301;
//     EM0.8 (intersect regime) flown 102.805 vs 96.588.
//   kinked tip theta pi/2 r1 (turns 0.698): EM1.5875 trim
//     regime flown 100.177 vs today 85.598; EM3.175 vanish
//     flown 78.676 vs 64.098.
//   two scallops r3+r2: EM6.35 flown 97.986 vs today 100.308.
//   kinked rounded corner r2 (turns -0.176/+0.173): EM6.35
//     flown 54.533 vs today 53.742 (constant 0.791 past r).
// Fix form: classifier emits kink_base + kink_arcs
// ([theta, r, dIn, dOut, lenIn, lenOut] per arc) only when a
// kinked arc junction is present; estFinish prices
// perimeter - kink_base*toolR + per-arc regime correction
// (intersect / trim / detour / vanish). Hairpin precedence
// stands; absent/hostile fields price as today.
describe("estFinish: kinked-junction child prices the flown contour", () => {
  const base = { perimeter_mm: 320, depth_mm: 8, loop_count: 1, shrink: 8 };
  const incr = (c: ReturnType<typeof child>, t = tool) =>
    estFinish(pocket({ ...base, child_outers: [c] }), t, st) -
    estFinish(pocket({ ...base }), t, st);

  test("tri notch EM6.35: signed contour, not the Steiner over-price", () => {
    expect(
      incr(child(106.170, 48.131, 3.225, undefined, { signed_shrink: 8.794 })),
    ).toBeCloseTo(6.190, 3);
  });

  test("tri notch EM3.175: signed contour, not the linear-abs under-price", () => {
    expect(
      incr(
        child(106.170, 48.131, 3.225, undefined, { signed_shrink: 8.794 }),
        makeEndmill(3.175, st),
      ),
    ).toBeCloseTo(13.040, 3);
  });

  test("stadium notch EM3.175: semicircle arc at its sweep", () => {
    expect(
      incr(
        child(110.571, 6.283, 2.250, undefined, { signed_shrink: 8.858 }),
        makeEndmill(3.175, st),
      ),
    ).toBeCloseTo(13.581, 3);
  });

  test("rect slot fillet EM6.35: signed-positive form exact too", () => {
    expect(
      incr(child(99.142, 8, 4.000, undefined, { signed_shrink: 8.858 })),
    ).toBeCloseTo(5.709, 3);
  });

  test("two tri notches EM3.175: both arcs at their sweep", () => {
    expect(
      incr(
        child(172.341, 104.262, 3.225, undefined, { signed_shrink: 9.588 }),
        makeEndmill(3.175, st),
      ),
    ).toBeCloseTo(21.206, 3);
  });

  test("tri notch hw2 EM6.35: signed contour", () => {
    expect(
      incr(child(100.204, 3.498, 4.144, undefined, { signed_shrink: 8.626 })),
    ).toBeCloseTo(5.829, 3);
  });

  test("filled slot + tri notch EM6.35: signed factor on the filled perimeter", () => {
    expect(
      incr(
        child(166.170, 48.131, 3.225, undefined, {
          signed_shrink: 8.794,
          notches: [
            { width_mm: 4, mouth_mm: 4, orig_mm: 24, bbox_mm: [43, 40, 47, 50] },
          ],
        }),
      ),
    ).toBeCloseTo(9.383, 3); // cohort F re-pin: filled-island composition
  });

  test("absent field: linear/Steiner stands (stored record)", () => {
    // No signed_shrink: the Steiner fallback price is today's,
    // never invented from shrink alone.
    expect(incr(child(106.170, 48.131, 3.225))).toBeCloseTo(6.720, 3);
  });

  test("hostile signed_shrink falls back to today's pricing", () => {
    // Negative / zero / non-finite / absurd is no signal: the
    // Steiner fallback stands, never an invented contour.
    for (const signed_shrink of [-48.131, 0, Number.NaN, 1e9]) {
      expect(
        incr(child(106.170, 48.131, 3.225, undefined, { signed_shrink })),
      ).toBeCloseTo(6.720, 3);
    }
  });

  test("collapse gate stands with the field present", () => {
    // Stadium notch collapse 2.250 <= toolR 3.175: no ring
    // forms, the signed contour prices nothing.
    expect(
      incr(child(110.571, 6.283, 2.250, undefined, { signed_shrink: 8.858 })),
    ).toBeCloseTo(0, 3);
  });

  test("convex filleted tip without the field: linear stands", () => {
    // Tri spike hw2 rf0.5 (the tip_arcs sibling's form): no
    // concave arc, no signed_shrink emitted, the linear
    // contour price is unchanged by this slice.
    expect(
      incr(child(107.671, 24.380, 2.210), makeEndmill(3.175, st)),
    ).toBeCloseTo(10.120, 3);
  });

  test("hairpin factor keeps precedence over a signed field", () => {
    // Sharp notch form: the arc factor owns the contour past
    // its flip radius; a (hand-written) signed_shrink on the
    // same record must not displace it.
    expect(
      incr(
        child(107.601, 266.029, 4.968, { factor: 8.844, dmin: 0.138 }, {
          signed_shrink: 8.794,
        }),
      ),
    ).toBeCloseTo(6.275, 3);
  });
});

// hairpinsteiner §4.2 (v426hairpinfilletedtip): a filleted
// hairpin tip spreads its ~pi turn over a tangent arc, so the
// sharp-hairpin factor reads no junction and the miter shrink
// under-prices the flown contour. Measured §0 (battery
// v426hairpinfilletedtip, probes ~/workspace/tmp-scratch/
// v426hairpinfilletedtip/probe{,3,4}.ts, generator offsetLoop
// contour, faithful 12-sample/edge shrink): the flown contour
// is perimeter - shrink*toolR + (2*tan(theta/2) - theta) *
// min(toolR, r) per convex tangent arc, exact (err 0.000) on
// every form flown — tri spike hw2 L20 rf0.5 (P107.671
// S24.380 collapse 2.210, theta 2.942256): EM3.175 contour
// 77.496 vs linear 68.970; rf1 below-rf EM1.0: 95.481 vs
// 86.952; hw5 rf1 EM6.35: 70.347 vs 65.000; hw0.5 rf0.05
// EM0.8: 85.373 vs 81.527; two-spike EM1.0: 117.895 vs
// 107.310; rounded rect r2 x4 EM6.35: 54.600 vs 51.166.
// Controls: stadium spike (theta = pi, collapse = half-width)
// prices nothing past collapse and linear before it — no
// field owed; absent/hostile tip_arcs price as today.
// Mixed convex+concave (verifier §5): a rounded L child
// (5 convex r2 + concave inner-corner fillet r2, P154.850
// S8.000) — the concave arc's signed term prices uncapped
// at toolR, contour flown 148.566 at toolR 1 and 132.379
// at 3.175; convex-only records over-priced by 0.429 /
// 1.363 mm (incr 31.782 / 9.884 vs flown 31.696 / 9.793).
describe("estFinish: filleted hairpin tip arc-vanish add-back", () => {
  const base = { perimeter_mm: 320, depth_mm: 8, loop_count: 1, shrink: 8 };
  const incr = (c: ReturnType<typeof child>, t = tool) =>
    estFinish(pocket({ ...base, child_outers: [c] }), t, st) -
    estFinish(pocket({ ...base }), t, st);

  test("tri spike hw2 rf0.5 EM3.175: incr 11.191, not linear 10.120", () => {
    expect(
      incr(child(107.671, 24.38, 2.21, [[2.942256, 0.5]]), makeEndmill(3.175, st)),
    ).toBeCloseTo(11.191, 3);
  });

  test("below the fillet radius the add-back scales with toolR", () => {
    // rf1, EM1.0 toolR 0.5 < r: contour 95.481 flown.
    expect(
      incr(child(99.142, 24.38, 2.21, [[2.942256, 1]]), makeEndmill(1.0, st)),
    ).toBeCloseTo(26.245, 3);
  });

  test("hw5 rf1 EM6.35: incr 5.665, not linear 5.310", () => {
    expect(incr(child(105.883, 12.877, 6.404, [[2.651636, 1]]))).toBeCloseTo(5.665, 3);
  });

  test("hw0.5 rf0.05 EM0.8: incr 23.723, not linear 22.763", () => {
    expect(
      incr(child(115.167, 84.099, 0.513, [[3.091611, 0.05]]), makeEndmill(0.8, st)),
    ).toBeCloseTo(23.723, 3);
  });

  test("two filleted spikes sum their add-backs", () => {
    expect(
      incr(
        child(163.45, 112.281, 0.518, [[3.070195, 0.1], [3.070195, 0.1]]),
        makeEndmill(1.0, st),
      ),
    ).toBeCloseTo(31.84, 3);
  });

  test("rounded rect child: four r2 arcs add back to flown 54.600", () => {
    expect(
      incr(child(76.566, 8, 10.025, [
        [1.570796, 2], [1.570796, 2], [1.570796, 2], [1.570796, 2],
      ])),
    ).toBeCloseTo(4.619, 3);
  });

  test("mixed L: concave fillet prices uncapped, EM6.35 incr 9.793", () => {
    expect(
      incr(child(154.85, 8, 10, [
        [1.570796, 2], [1.570796, 2], [1.570796, 2],
        [1.570796, 2], [1.570796, 2], [-1.570796, 2],
      ])),
    ).toBeCloseTo(9.793, 3);
  });

  test("mixed L at toolR 1 (EM2.0): incr 31.696, contour flown 148.566", () => {
    expect(
      incr(
        child(154.85, 8, 10, [
          [1.570796, 2], [1.570796, 2], [1.570796, 2],
          [1.570796, 2], [1.570796, 2], [-1.570796, 2],
        ]),
        makeEndmill(2.0, st),
      ),
    ).toBeCloseTo(31.696, 3);
  });

  test("collapse gate still wins: hw2 rf0.5 at EM6.35 prices nothing", () => {
    expect(incr(child(107.671, 24.38, 2.21, [[2.942256, 0.5]]))).toBeCloseTo(0, 3);
  });

  test("absent tip_arcs: stored record prices linear as today", () => {
    expect(incr(child(105.883, 12.877, 6.404))).toBeCloseTo(5.31, 3);
  });

  test("hostile tip_arcs price as today, never invented", () => {
    // Sweep at/past pi either sign (stadium form), zero
    // sweep, absurd radius, non-finite entries: no add-back,
    // linear stands. (A concave sweep inside (-pi, 0) is a
    // valid signed arc now — the mixed-L pins above.)
    expect(incr(child(105.883, 12.877, 6.404, [[Math.PI, 1]]))).toBeCloseTo(5.31, 3);
    expect(incr(child(105.883, 12.877, 6.404, [[-Math.PI, 1]]))).toBeCloseTo(5.31, 3);
    expect(incr(child(105.883, 12.877, 6.404, [[0, 1]]))).toBeCloseTo(5.31, 3);
    expect(incr(child(105.883, 12.877, 6.404, [[3.14, 1e9]]))).toBeCloseTo(5.31, 3);
    expect(incr(child(105.883, 12.877, 6.404, [[Number.NaN, 1]]))).toBeCloseTo(5.31, 3);
    expect(incr(child(105.883, 12.877, 6.404, [[2.652, -1]]))).toBeCloseTo(5.31, 3);
  });

  test("decision pin: stadium spike needs no field (collapse = half-width)", () => {
    // Semicircle cap w0.5: collapse 0.500, EM6.35 flies
    // nothing; EM0.8 (toolR 0.4 < w) linear contour exact.
    expect(incr(child(120.571, 7.159, 0.5))).toBeCloseTo(0, 3);
    expect(incr(child(120.571, 7.159, 0.5), makeEndmill(0.8, st))).toBeCloseTo(31.793, 3);
  });
});

describe("estFinish: kinked-junction arcs (stacked)", () => {
  const base = { perimeter_mm: 320, depth_mm: 8, loop_count: 1, shrink: 8 };
  const incr = (c: ReturnType<typeof child>, t = tool) =>
    estFinish(pocket({ ...base, child_outers: [c] }), t, st) -
    estFinish(pocket({ ...base }), t, st);
  const kinkNotch = {
    base: 7.819,
    arcs: [[-3.839724, 2, 0.631195, 0.631195, 7.617, 7.617]] as [
      number, number, number, number, number, number,
    ][],
  };
  const scallop = {
    base: 6.858,
    arcs: [[-3.141593, 5, 1.570796, 1.570796, 15, 15]] as [
      number, number, number, number, number, number,
    ][],
  };
  const kinkTip = {
    base: 7.616,
    arcs: [[3.490659, 0.5, -0.282469, -0.282469, 13.995, 13.995]] as [
      number, number, number, number, number, number,
    ][],
  };

  test("kinked concave notch: EM6.35 flown 68.091, not linear 81.879", () => {
    expect(incr(child(94.914, 4.105, 3.426, undefined, {}, kinkNotch)))
      .toBeCloseTo(5.515, 3);
  });

  test("kinked concave notch: EM3.175 flown 81.491, not linear 88.396", () => {
    expect(
      incr(child(94.914, 4.105, 3.426, undefined, {}, kinkNotch),
        makeEndmill(3.175, st)),
    ).toBeCloseTo(11.693, 3);
  });

  test("scallop r5: EM6.35 flown 98.694, not linear 100.308", () => {
    // Record rounding (base 6.858 vs exact 6.858407) moves the
    // contour by 0.0013: measured incr 7.551.
    expect(incr(child(125.708, 8, 7.5, undefined, {}, scallop)))
      .toBeCloseTo(7.551, 3);
  });

  test("scallop r5: EM3.175 flown 112.002 (+1.006 contour err removed)", () => {
    // Sibling body P85.708: flown contour 72.002 at d1.5875.
    expect(
      incr(child(85.708, 8, 2.753, undefined, {}, {
        base: 6.858,
        arcs: [[-3.141593, 5, 1.570796, 1.570796, 5, 5]],
      }), makeEndmill(3.175, st)),
    ).toBeCloseTo(10.501, 3);
  });

  test("kinked tip arc: EM3.175 vanish constant, flown 76.829", () => {
    expect(
      incr(child(105.735, 22.867, 2.228, undefined, {}, kinkTip),
        makeEndmill(3.175, st)),
    ).toBeCloseTo(11.108, 3);
  });

  test("kinked tip arc: EM1.0 at d = r, flown 101.697", () => {
    expect(
      incr(child(105.735, 22.867, 2.228, undefined, {}, kinkTip),
        makeEndmill(1, st)),
    ).toBeCloseTo(27.796, 3);
  });

  test("kinked tip arc: EM0.8 intersect regime, flown 102.805", () => {
    expect(
      incr(child(105.735, 22.867, 2.228, undefined, {}, kinkTip),
        makeEndmill(0.8, st)),
    ).toBeCloseTo(28.073, 3);
  });

  test("kinked tip pi/2: EM1.5875 trim regime, flown 100.177", () => {
    expect(
      incr(child(107.098, 27.087, 2.184, undefined, {}, {
        base: 6.634,
        arcs: [[1.570796, 1, 0.697714, 0.697714, 14.764, 14.764]],
      }), makeEndmill(1.5875, st)),
    ).toBeCloseTo(27.417, 3);
  });

  test("two scallops: EM6.35 flown 97.986, not linear 100.308", () => {
    expect(incr(child(125.708, 8, 4.168, undefined, {}, {
      base: 5.717,
      arcs: [
        [-3.141593, 3, 1.570796, 1.570796, 7, 15],
        [-3.141593, 2, 1.570796, 1.570796, 15, 8],
      ],
    }))).toBeCloseTo(7.503, 3);
  });

  test("kinked rounded corner: EM6.35 flown 54.533, not linear 53.742", () => {
    expect(incr(child(79.142, 8, 10.016, undefined, {}, {
      base: 7.576,
      arcs: [[1.570796, 2, -0.176254, 0.172877, 17.653, 18.347]],
    }))).toBeCloseTo(4.615, 3);
  });

  test("absent kink fields: stored record keeps linear pricing", () => {
    // Kinked notch without the record: linear contour 81.879
    // stands, never invented (incr 6.432).
    expect(incr(child(94.914, 4.105, 3.426))).toBeCloseTo(6.432, 3);
  });

  test("hostile kink fields price as today", () => {
    const today = 6.432;
    expect(incr(child(94.914, 4.105, 3.426, undefined,
      { base: Number.NaN, arcs: kinkNotch.arcs }))).toBeCloseTo(today, 3);
    expect(incr(child(94.914, 4.105, 3.426, undefined,
      { base: 1e9, arcs: kinkNotch.arcs }))).toBeCloseTo(today, 3);
    expect(incr(child(94.914, 4.105, 3.426, undefined,
      { base: 7.819, arcs: [] }))).toBeCloseTo(today, 3);
    expect(incr(child(94.914, 4.105, 3.426, undefined, {
      base: 7.819,
      arcs: [[-3.839724, -2, 0.631195, 0.631195, 7.617, 7.617]],
    }))).toBeCloseTo(today, 3);
    expect(incr(child(94.914, 4.105, 3.426, undefined, {
      base: 7.819,
      arcs: [[99, 2, 0.631195, 0.631195, 7.617, 7.617]],
    }))).toBeCloseTo(today, 3);
    expect(incr(child(94.914, 4.105, 3.426, undefined, {
      base: 7.819,
      arcs: [[-3.839724, 2, 99, 0.631195, 7.617, 7.617]],
    }))).toBeCloseTo(today, 3);
    expect(incr(child(94.914, 4.105, 3.426, undefined, {
      base: 7.819,
      arcs: [[-3.839724, 2, 0.631195, 0.631195, -7.617, 7.617]],
    }))).toBeCloseTo(today, 3);
  });

  test("hairpin precedence stands over kink fields", () => {
    // Hairpin notch pin (6.275) with kink fields attached:
    // the hairpin arc factor prices, kink record ignored.
    expect(incr(child(107.601, 266.029, 4.968,
      { factor: 8.844, dmin: 0.138 }, kinkNotch))).toBeCloseTo(6.275, 3);
  });

  test("collapse gate stands with kink fields", () => {
    // Kinked tip collapse 2.228 <= EM6.35 toolR: no ring, no
    // price, kink record does not resurrect it.
    expect(incr(child(105.735, 22.867, 2.228, undefined, {}, kinkTip)))
      .toBeCloseTo(0, 3);
  });
});

// concavefilletednotch §4.1 (v426notchfilletedtipgate): notch +
// convex filleted tip composition. Neither sibling mechanism is
// on this base (v426hairpinfilletedtip tip_arcs and
// v426concavefilletednotch signed_shrink are DONE awaiting the
// cohort merge), so this slice pins the estimator composition
// contract only, disjoint from both: a record carrying BOTH a
// valid signed_shrink baseline and valid tip_arcs prices
// perim - signed_shrink*toolR + convex add-back
// (2*tan(theta/2)-theta)*min(toolR, r). Concave tip_arcs entries
// are already inside the signed baseline (concave tangent arc
// at theta, not 2*tan(theta/2)) and must NOT be priced again —
// double-counting the headline concave arc reads contour
// 12.038 vs flown 102.406. Signed-only / tip-only / absent
// records price byte-identical to today (the siblings own
// those branches at stack composition; the classifier emission
// gate — emit tip_arcs when concaveNotchShrink is non-null
// even when the signed miter sum is <= 0 — is likewise owed at
// stack, battery §4).
// Measured §0 (probe ~/workspace/tmp-scratch/
// v426notchfilletedtipgate/probe.ts, generator offsetLoop
// flown, faithful 12-sample/edge loopShrink):
//   notch hw0.5 rf0.05 + spike hw2 rf0.5: P133.841 signed
//     miter sum -31.751 (record shrink 31.751) F25.174 collapse
//     2.210 arcs [2.942255, 0.5] / [-3.074951, 0.05];
//     EM3.175 flown contour 102.406 = composed exact,
//     signed-only 93.877, today linear-abs 83.436;
//     incr 11.938 today -> 14.322 flown.
//   same, spike rf2 (toolR < rf): P108.254, EM3.175 flown
//     95.370 incr 13.438 (today 8.726); EM0.8 flown 105.008
//     incr 28.623 (today 26.263).
//   notch hw2 rf0.5 + spike hw5 rf1: P126.086 signed +1.379
//     F13.502 collapse 4.266; EM6.35 flown 88.564 incr 6.876
//     (today linear 121.708 incr 9.083); EM3.175 flown
//     110.000 incr 15.277 (today 17.026).
//   kinked tip arc + notch: no tangent convex arc, composed
//     form under-reads flown by 2.679 at d1.5875 — excluded
//     at emission (tangency), no record, residual §4.
describe("estFinish: notch+tip composition (signed_shrink + tip_arcs)", () => {
  const base = { perimeter_mm: 320, depth_mm: 8, loop_count: 1, shrink: 8 };
  const TIP: [number, number][] = [[2.942255, 0.5], [-3.074951, 0.05]];
  const mk = (extra: Record<string, unknown> = {}) => ({
    bbox_mm: [30, 10, 50, 50] as [number, number, number, number],
    perimeter_mm: 133.841,
    shrink: 31.751,
    start_mm: [50, 40] as [number, number],
    collapse_mm: 2.21,
    ...extra,
  });
  const incr = (c: ReturnType<typeof mk>, dia = 3.175) => {
    const t = makeEndmill(dia, st);
    return (
      estFinish(pocket({ ...base, child_outers: [c] as never }), t, st) -
      estFinish(pocket({ ...base }), t, st)
    );
  };

  test("headline notch+spike EM3.175: composed contour 102.406", () => {
    expect(incr(mk({ signed_shrink: 25.174, tip_arcs: TIP })))
      .toBeCloseTo(14.322, 3);
  });

  test("spike rf2 below-rf regime: add-back scales with toolR", () => {
    const c = mk({
      perimeter_mm: 108.254,
      signed_shrink: 25.174,
      tip_arcs: [[2.942255, 2], [-3.074951, 0.05]],
    });
    expect(incr(c)).toBeCloseTo(13.438, 3);
    expect(incr(c, 0.8)).toBeCloseTo(28.623, 3);
  });

  test("signed-positive notch+spike: composed exact at EM6.35/EM3.175", () => {
    const c = mk({
      perimeter_mm: 126.086,
      shrink: 1.379,
      collapse_mm: 4.266,
      signed_shrink: 13.502,
      tip_arcs: [[2.651635, 1], [-2.87649, 0.5]],
    });
    expect(incr(c, 6.35)).toBeCloseTo(6.876, 3);
    expect(incr(c)).toBeCloseTo(15.277, 3);
  });

  test("concave tip_arcs entry is not double-counted on the signed baseline", () => {
    // Concave-only list: signed baseline alone, contour
    // 93.877 incr 13.250 — pricing the concave term again
    // would read contour 12.038.
    expect(incr(mk({ signed_shrink: 25.174, tip_arcs: [[-3.074951, 0.05]] })))
      .toBeCloseTo(13.25, 3);
  });

  test("filled notch site composes on the filled perimeter", () => {
    // Slot width 2.5 < tool dia 3.175 fills: filled perim
    // 165.841 - (34.5 - 2.5) = 133.841, composed contour
    // 102.406 as the headline (slot corners cancel in F).
    expect(incr(mk({
      perimeter_mm: 165.841,
      signed_shrink: 25.174,
      tip_arcs: TIP,
      notches: [{
        width_mm: 2.5, mouth_mm: 2.5, orig_mm: 34.5,
        bbox_mm: [48, 46, 52, 60],
      }],
    }))).toBeCloseTo(14.322, 3);
  });

  test("cross-shift: stored record JSON round-trip prices identical", () => {
    const stored = JSON.parse(JSON.stringify(
      mk({ signed_shrink: 25.174, tip_arcs: TIP }),
    ));
    expect(incr(stored)).toBeCloseTo(14.322, 3);
  });

  test("controls: absent / signed-only / tip-only / empty tip_arcs composed", () => {
    // Cohort F re-pin: siblings in tree. Absent linear-abs
    // incr 11.938; signed-only baseline 13.250; tip-only
    // (inconsistent record — classifier emits tip_arcs
    // with the signed baseline for this form) prices the
    // sibling tip branch 2.019; empty tip list is the
    // signed-only form.
    expect(incr(mk())).toBeCloseTo(11.938, 3);
    expect(incr(mk({ signed_shrink: 25.174 }))).toBeCloseTo(13.25, 3);
    expect(incr(mk({ tip_arcs: TIP }))).toBeCloseTo(2.019, 3);
    expect(incr(mk({ signed_shrink: 25.174, tip_arcs: [] })))
      .toBeCloseTo(13.25, 3);
  });

  test("hairpin factor keeps precedence over composition", () => {
    // Hairpin contour 133.841 - 1.438*1.5875 = 131.558,
    // incr 17.990 as today.
    expect(incr(mk({
      signed_shrink: 25.174,
      tip_arcs: TIP,
      hairpin_factor: 1.438,
      hairpin_dmin_mm: 0.138,
    }))).toBeCloseTo(17.99, 3);
  });

  test("hostile composition fields fall back to the surviving branch", () => {
    // Cohort F re-pin: hostile signed_shrink leaves the
    // tip branch (2.019); hostile tip_arcs leaves the
    // signed baseline (13.250). Neither invents a contour
    // beyond its sibling branch.
    for (const bad of [Number.NaN, -5, 0, 1001, Number.POSITIVE_INFINITY]) {
      expect(incr(mk({ signed_shrink: bad, tip_arcs: TIP })))
        .toBeCloseTo(2.019, 3);
    }
    for (const badTip of [
      [[Math.PI, 0.5]], [[-Math.PI, 0.5]], [[0, 0.5]],
      [[2.942255, 0]], [[2.942255, -1]], [[2.942255, 1001]],
      [[Number.NaN, 0.5]], [[2.942255, Number.NaN]],
      [[3.13, 1000]], // add-back past perimeter
      Array.from({ length: 65 }, () => [0.1, 0.1]),
      "nope", 42, [null], [[2.942255]],
    ]) {
      expect(incr(mk({ signed_shrink: 25.174, tip_arcs: badTip })))
        .toBeCloseTo(13.25, 3);
    }
  });

  test("non-positive composed contour falls back, never zero-prices", () => {
    // P30: composed 30 - 25.174*1.5875 + 8.529 = -1.440;
    // today linear is negative too, Steiner contour
    // 30 - 2*pi*1.5875 = 20.026 prices incr 4.024.
    expect(incr(mk({
      perimeter_mm: 30,
      signed_shrink: 25.174,
      tip_arcs: TIP,
    }))).toBeCloseTo(4.024, 3);
  });
});

// hostiletiparcbound §4.1 (v426tiparcshrink): shrink-consistency
// of tip_arcs — DECISION PIN, census-refuted as a shrink-only
// cross-check. Measured §0 (battery v426tiparcshrink, probe
// ~/workspace/tmp-scratch/v426tiparcshrink/probe.ts, legit forms
// from primitives, faithful 12-sample/edge shrink): the arc
// miter sum A = sum 2*tan(theta/2) vs record shrink S is not
// bounded by any function of (tip_arcs, S) that separates the
// hostile lists from legit emission —
//   rounded rect / filleted L: A - S = 0 (signed form:
//     A_signed = signed_shrink 8.429 exactly);
//   L sharp concave corner + filleted convex: A - S = +2;
//   comb, 10 teeth filleted tips r2 + sharp reflex bases:
//     emits exactly the hostile list 20x[pi/2, 2], S = 8,
//     A - S = +32 > hostile hw5 record's +27.123; bottom
//     spikes tune S continuously (8.03 -> 11.05 at 2 spikes,
//     apex turn -> 2.214) and base height tunes P at fixed S,
//     reaching S = 12.877 and P = 105.883 — the hostile hw5
//     record's exact (tip_arcs, shrink, perimeter). Only
//     collapse_mm / bbox differ (comb gap 0.02, collapse ~0;
//     hw5 collapse 6.404): a shrink/perimeter cross-check
//     refusing the hostile list refuses this legit comb.
//   comb, 16 teeth filleted reflex bases + sharp tips: emits
//     exactly 30x[-pi/2, 2], S = 8, signed_shrink 20.876,
//     A - S = -68; + kinked scallop (signed_shrink null) +
//     spikes: S tunes 8.06 -> 14.11 across the hostile
//     12.877 with no signed field, A - S -68.1 -> -74.1
//     across the hostile -72.877. Only perimeter separates
//     (legit P >= ~156: 15 gaps x 4 mm fillet width + arc
//     length 94.2; hostile P 105.883) — a tangent-width /
//     collapse joint bound, not a shrink cross-check.
// Five-job stored census: 0 tip_arcs in runs/jobs/*/job.json.
// So the lists price as today; the residual fix form is a
// joint (tip_arcs, collapse_mm, bbox/perimeter) consistency
// bound, filed in battery §4. These pins keep a future guard
// honest: it must refuse the hw5 records below without moving
// the comb records.
describe("estFinish: tip_arcs shrink-consistency decision pin", () => {
  const base = { perimeter_mm: 320, depth_mm: 8, loop_count: 1, shrink: 8 };
  const incr = (c: ReturnType<typeof child>, t = tool) =>
    estFinish(pocket({ ...base, child_outers: [c] }), t, st) -
    estFinish(pocket({ ...base }), t, st);
  const rep = (n: number, e: [number, number]) =>
    Array.from({ length: n }, () => [...e] as [number, number]);

  test("hostile-scale convex list prices as today (comb-realizable)", () => {
    // 20x[pi/2, 2] on the hw5 record: contour 82.2, incr
    // 6.451 — identical (tip_arcs, S, P) to the tuned legit
    // comb above, so no shrink cross-check may refuse it.
    expect(incr(child(105.883, 12.877, 6.404, rep(20, [Math.PI / 2, 2]))))
      .toBeCloseTo(6.451, 3);
    // The plain comb record (S = 8, same arcs/perimeter):
    expect(incr(child(105.883, 8, 6.404, rep(20, [Math.PI / 2, 2]))))
      .toBeCloseTo(7.481, 3);
  });

  test("hostile-scale concave list prices as today (comb-realizable)", () => {
    expect(incr(child(105.883, 12.877, 6.404, rep(30, [-Math.PI / 2, 2]))))
      .toBeCloseTo(2.611, 3);
    // Legit comb16 bases with its signed_shrink (concave
    // entries skipped against that baseline):
    expect(
      incr(child(614.248, 8, 6.404, rep(30, [-Math.PI / 2, 2]), {
        signed_shrink: 20.876,
      })),
    ).toBeCloseTo(37.493, 3);
    // Legit comb16 + kinked scallop: no signed field, concave
    // entries price uncapped as today.
    expect(incr(child(620.107, 10.352, 6.404, rep(30, [-Math.PI / 2, 2]))))
      .toBeCloseTo(37.386, 3);
  });

  test("hostile descriptors still price linear, bounded finite", () => {
    expect(incr(child(105.883, 12.877, 6.404, rep(65, [Math.PI / 2, 2]))))
      .toBeCloseTo(5.31, 3);
    expect(
      incr(child(105.883, 12.877, 6.404, "x" as unknown as [number, number][])),
    ).toBeCloseTo(5.31, 3);
    expect(
      incr(child(105.883, 12.877, 6.404, [[Number.POSITIVE_INFINITY, 2]])),
    ).toBeCloseTo(5.31, 3);
  });

  test("cross-shift: same stored record priced twice, identical, unmutated", () => {
    const arcs = rep(20, [Math.PI / 2, 2]);
    const snapshot = JSON.stringify(arcs);
    const rec = child(105.883, 12.877, 6.404, arcs);
    const first = incr(rec);
    const second = incr(rec);
    expect(second).toBe(first);
    expect(JSON.stringify(arcs)).toBe(snapshot);
    // Absent-field stored record (pre-tip_arcs) unchanged:
    expect(incr(child(105.883, 12.877, 6.404))).toBeCloseTo(5.31, 3);
  });
});
