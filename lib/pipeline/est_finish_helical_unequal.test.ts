// estFinish helical term even-splits the merged contour
// across loops (helicalunequal §4.2, v426helicalunequalfinish).
//
// The generator flies each finish loop's helical descent at
// hypot(contour_i, depth) plus its flat contour_i, but the
// main estFinish path priced contours*hypot(contourPerim/
// contours, depth) — hypot is convex in contour, so unequal
// loops under-price (Jensen): contours 10+190 at depth 8 fly
// hypot(10,8)+hypot(190,8) = 202.975 mm of helical length,
// the even split prices 2*hypot(100,8) = 200.639 — 2.336 mm
// = 0.077854 s at feed 30, measured fresh on base 919b377
// (battery §0; loop_rings on the est changed nothing).
// Fresh-classify kookabus: P03 pocket 2 loops (perim 63/27,
// shrink 8/8, depth 4.2) contours 56.65/20.65 at EM1.59 —
// under-price 0.015401 s; P02 THROUGH_CUT 4 loops, one
// hairpin shrink, contours 5.497/18.352/2.208/10.376 at
// EM1.59 depth 11.9 — 0.254010 s; P02 pocket D0.60 11 loops
// at EM1.59, three contour_i <= 0 — 0.167754 s. P01's two
// loops are equal (124.2/124.2): exact already. Stored
// five-job multi-loop layers carry no loop_rings/loops[]
// records, so the stored replan cannot move; the fix bites
// on fresh-classified layers. estPocket's ring0Ramp already
// prices the per-loop hypot sum (v426rampring0, slot branch;
// the else branch is single-contour guarded) — no merged
// hypot remains there.
//
// Fix form (estProfile v426helicalunequal precedent, estimator
// only — loop_rings already carries pocket/through-cut
// perims+shrink): the helical term is the per-loop hypot sum
// when records are complete and consistent (length ==
// loop_count > 1, perim_i > 0 finite, shrink_i finite,
// perim/shrink sums match the merged est within 3 dp
// rounding). contour_i: pocket/through-cut perim_i -
// shrinkFactor(shrink_i)*toolR (exact; a hairpin shrink_i
// prices Steiner for that loop only — the merged contourPerim
// flat term keeps its all-Steiner fallback, best model per
// term), outer perim_i + (contourPerim - perim)/contours
// (equal outward-factor share; per-loop factor not carried).
// Without loop_rings, loops[].perimeter_mm prices the same
// sum with the equal offset share. A contour_i <= 0 loop
// (generator skips it) contributes no helical length; the
// flat/entry bundle is unchanged. contourPerim <= 0 and a
// clipped parent keep today's zero helical term. Anything
// absent/inconsistent prices the even split, byte-identical.
//
// Run: bun test lib/pipeline/est_finish_helical_unequal.test.ts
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
  tabs: { count: 4, enabled: false, length_mm: 5, thickness_mm: 1 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);
st._part_z_top = {};
// EM6.35: feed 30, toolR 3.175. EM1.59: feed 8, toolR 0.79375.
const tool = makeEndmill(6.35, st);
const tool159 = makeEndmill(1.5875, st);

const ring = (perim_mm: number, shrink: number) => ({
  perim_mm,
  shrink,
  notches: [],
  collapse_mm: 9999,
});

function layer(
  name: string,
  operation: PlanInputLayer["operation"],
  est: PlanInputLayer["est"],
  depth: number,
): PlanInputLayer {
  return {
    layer: name,
    operation,
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: { depth_mm: depth, ...est },
  };
}
const pocket = (est: PlanInputLayer["est"], depth = 8) =>
  layer("POCKET", "pocket", est, depth);

describe("estFinish: unequal loops price the per-loop hypot sum", () => {
  test("pocket contours 10+190: +0.077854 s vs even split", () => {
    const est = { perimeter_mm: 250.8, loop_count: 2, shrink: 16 };
    const even = estFinish(pocket(est), tool, st, []);
    const perLoop = estFinish(
      pocket({ ...est, loop_rings: [ring(35.4, 8), ring(215.4, 8)] }),
      tool, st, [],
    );
    expect(perLoop - even).toBeCloseTo(
      (Math.hypot(10, 8) + Math.hypot(190, 8) - 2 * Math.hypot(100, 8)) / 30, 9);
    expect(perLoop - even).toBeCloseTo(0.077854, 6);
  });

  test("pocket unequal shrink: exact contour_i wins over equal share", () => {
    // contour_i 35.4-8*3.175=10, 209.949-2pi*3.175=190;
    // merged perim 245.349 shrink 14.283 (rounded), so the
    // even contour is 100.0002, not 100.
    const est = { perimeter_mm: 245.349, loop_count: 2, shrink: 14.283 };
    const even = estFinish(pocket(est), tool, st, []);
    const perLoop = estFinish(
      pocket({ ...est, loop_rings: [ring(35.4, 8), ring(209.949, 2 * Math.PI)] }),
      tool, st, [],
    );
    const per = (245.349 - 14.283 * 3.175) / 2;
    const c1 = 35.4 - 8 * 3.175;
    const c2 = 209.949 - 2 * Math.PI * 3.175;
    expect(perLoop - even).toBeCloseTo(
      (Math.hypot(c1, 8) + Math.hypot(c2, 8) - 2 * Math.hypot(per, 8)) / 30, 9);
    expect(perLoop - even).toBeCloseTo(0.077834, 6);
  });

  test("kookabus P03 pocket fresh rings at EM1.59: +0.015401 s", () => {
    const est = { perimeter_mm: 90, loop_count: 2, shrink: 16 };
    const even = estFinish(pocket(est, 4.2), tool159, st, []);
    const perLoop = estFinish(
      pocket({ ...est, loop_rings: [ring(63, 8), ring(27, 8)] }, 4.2),
      tool159, st, [],
    );
    expect(perLoop - even).toBeCloseTo(0.015401, 6);
  });

  test("kookabus P02 through-cut hairpin shrink at EM1.59: +0.254010 s", () => {
    // Fresh-classify records; merged shrink hairpin-exploded
    // (contourPerim all-Steiner), per-loop exact/Steiner.
    const perims = [10.688, 23.339, 7.399, 16.414];
    const shrinks = [6.54, 7060228642434320, 6.54, 7.607];
    const est = { perimeter_mm: 57.84, loop_count: 4, shrink: 7060228642434342 };
    const tc = (e: PlanInputLayer["est"]) => layer("THROUGH_CUT", "profile", e, 11.9);
    const even = estFinish(tc(est), tool159, st);
    const perLoop = estFinish(
      tc({ ...est, loop_rings: perims.map((p, i) => ring(p, shrinks[i]!)) }),
      tool159, st,
    );
    const wall = tool159.dia_mm / 2;
    const cs = perims.map((p, i) =>
      p - (shrinks[i]! <= 1000 ? shrinks[i]! : 2 * Math.PI) * wall);
    const perC = (57.84 - 2 * Math.PI * wall * 4) / 4;
    expect(perLoop - even).toBeCloseTo(
      (cs.reduce((s, c) => s + Math.hypot(c, 11.9), 0) - 4 * Math.hypot(perC, 11.9)) /
        tool159.feed_mm_s, 9);
    expect(perLoop - even).toBeCloseTo(0.25401, 6);
  });

  test("outer contours 30+190 (equal factor share): +0.021188 s", () => {
    const perim = 220 - 2 * Math.PI * 3.175 * 2;
    const est = { perimeter_mm: perim, loop_count: 2 };
    const outer = (e: PlanInputLayer["est"]) => layer("PROFILE_THRU", "profile", e, 8);
    const even = estFinish(outer(est), tool, st);
    const perLoop = estFinish(
      outer({
        ...est,
        loop_rings: [
          ring(30 - 2 * Math.PI * 3.175, 8),
          ring(190 - 2 * Math.PI * 3.175, 8),
        ],
      }),
      tool, st,
    );
    expect(perLoop - even).toBeCloseTo(0.021188, 6);
  });

  test("loops[]-only fallback: equal offset share prices 10+190", () => {
    const est = { perimeter_mm: 250.8, loop_count: 2, shrink: 16 };
    const even = estFinish(pocket(est), tool, st, []);
    const perLoop = estFinish(
      pocket({
        ...est,
        loops: [
          { min_width_mm: 5, perimeter_mm: 35.4, start_mm: [0, 0] as [number, number] },
          { min_width_mm: 50, perimeter_mm: 215.4, start_mm: [100, 0] as [number, number] },
        ],
      }),
      tool, st, [],
    );
    expect(perLoop - even).toBeCloseTo(0.077854, 6);
  });

  test("hostile: degenerate contour_i <= 0 loop contributes no helical length", () => {
    // Contours -5 + 205: the generator skips the -5 loop;
    // per-loop helical is hypot(205,8) only. Flat/entry
    // bundle unchanged (estProfile precedent).
    const est = { perimeter_mm: 250.8, loop_count: 2, shrink: 16 };
    const even = estFinish(pocket(est), tool, st, []);
    const perLoop = estFinish(
      pocket({ ...est, loop_rings: [ring(20.4, 8), ring(230.4, 8)] }),
      tool, st, [],
    );
    expect(perLoop - even).toBeCloseTo(
      (Math.hypot(205, 8) - 2 * Math.hypot(100, 8)) / 30, 9);
    expect(perLoop - even).toBeCloseTo(0.150569, 6);
  });

  test("island term unchanged beside per-loop wall contours", () => {
    const est = {
      perimeter_mm: 250.8, loop_count: 2, shrink: 16,
      islands: [{
        perim_mm: 20,
        bbox_mm: [0, 0, 5, 5] as [number, number, number, number],
        start_mm: [0, 0] as [number, number],
        outward_mm: [1, 0] as [number, number],
      }],
    };
    const even = estFinish(pocket(est), tool, st, []);
    const perLoop = estFinish(
      pocket({ ...est, loop_rings: [ring(35.4, 8), ring(215.4, 8)] }),
      tool, st, [],
    );
    expect(perLoop - even).toBeCloseTo(0.077854, 6);
  });

  test("controls: equal/single/inconsistent/absent price as today", () => {
    const est = { perimeter_mm: 250.8, loop_count: 2, shrink: 16 };
    const even = estFinish(pocket(est), tool, st, []);
    // Equal loops (kookabus P01 form): per-loop == even.
    expect(
      estFinish(pocket({ ...est, loop_rings: [ring(125.4, 8), ring(125.4, 8)] }), tool, st, []),
    ).toBeCloseTo(even, 12);
    // Length / perim-sum / shrink-sum mismatch, NaN shrink,
    // negative perim: even split, byte-identical.
    for (const rings of [
      [ring(35.4, 8)],
      [ring(35.4, 8), ring(200, 8)],
      [ring(35.4, 8), ring(215.4, 9)],
      [ring(35.4, NaN), ring(215.4, 8)],
      [ring(-35.4, 8), ring(286.2, 8)],
    ]) {
      expect(estFinish(pocket({ ...est, loop_rings: rings }), tool, st, [])).toBe(even);
    }
    // Inconsistent loops[] likewise.
    expect(
      estFinish(pocket({
        ...est,
        loops: [
          { min_width_mm: 5, perimeter_mm: 35.4, start_mm: [0, 0] as [number, number] },
          { min_width_mm: 50, perimeter_mm: 200, start_mm: [100, 0] as [number, number] },
        ],
      }), tool, st, []),
    ).toBe(even);
    // Stored-hand: rings without loop_count (contours == 1).
    expect(
      estFinish(pocket({
        perimeter_mm: 250.8, shrink: 16,
        loop_rings: [ring(35.4, 8), ring(215.4, 8)],
      }), tool, st, []),
    ).toBe(estFinish(pocket({ perimeter_mm: 250.8, shrink: 16 }), tool, st, []));
    // Single loop with a ring: unchanged.
    const single = { perimeter_mm: 96, loop_count: 1, shrink: 8 };
    expect(
      estFinish(pocket({ ...single, loop_rings: [ring(96, 8)] }), tool, st, []),
    ).toBe(estFinish(pocket(single), tool, st, []));
    // contourPerim <= 0 guard: no helical resurrection.
    const dead = { perimeter_mm: 30, loop_count: 2, shrink: 16 };
    expect(
      estFinish(pocket({ ...dead, loop_rings: [ring(29, 0), ring(1, 16)] }), tool, st, []),
    ).toBe(estFinish(pocket(dead), tool, st, []));
  });
});
