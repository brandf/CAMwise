// estFinish charges flat + entry for vanishing finish loops
// (helicalunequalfinish §4.3, v426helicalvanishfinish).
//
// The generator flies a pocket/through-cut finish loop only
// when its inward offset at toolR forms a ring (buildPocket
// finish: no k=0 ring, no moves, no entry — toolpaths.ts
// finishLoopIndices). loop_rings.collapse_mm is that proof
// (largest offset still forming a ring, rounded up; the
// estPocket ringfit skip test, collapse <= wall offset, with
// the filled-notch exception: a ledge notch's filled outline
// forms a ring where the raw outline collapses). But
// estFinish's main path priced the merged contourPerim flat
// term and entered = loop_count regardless: a vanishing loop
// still charged its entry (and its flat share, sign included),
// and a contourPerim <= 0 layer kept the full approach bundle
// with zero feed length.
//
// Measured §0 (battery log, base 919b377): generator offsetLoop
// rect 6x6 at -3.175 is null (vanishes), 20x20 flies 54.600 =
// 80 - 8*3.175 exact. Contours -5+205 (EM6.35 feed 30 plunge
// 10 depth 8 gap 5): base est 15.274633, flown exact 14.631868
// (flat 205 + helical hypot(205,8) + one entry 0.960); the
// flat+entry share of the gap is entry 0.960 over, flat 5/30
// under — the helical 0.150569 under is the adjacent
// v426helicalunequalfinish per-loop hypot term, not this
// slice. Fresh-classify kookabus: P02 POCKET_D0.60 11 loops
// collapse 0.165-0.482, all vanish at EM1.59 (toolR 0.794)
// while 8 contour_i read positive — base estFinish 28.902718
// for zero flown; P03 POCKET_D4.20 collapse 0.776 both loops,
// base 23.895201 at EM1.59, flown zero. contour_i <= 0 alone
// is NOT the proof (a spike loop's linear contour reads
// negative while its ring forms — shrinklarge), so the form
// prices exactly where collapse (or a single-loop
// contourPerim <= 0, perim <= 2*pi*toolR, which no ring at
// toolR can fit inside) proves vanishing. Stored five-job
// layers carry no loop_rings, so the stored replan cannot
// move; the fix bites on fresh-classified layers.
//
// Fix form (estimator only): consistent loop_rings (length ==
// loop_count >= 1, perim/shrink sums match the merged est
// within 3 dp rounding — the estProfile/adjacent guard) with
// a vanishing loop (0 <= collapse_mm <= toolR, not filled)
// price flat as the flown loops' per-loop contour sum
// (trimmedShrinkFactor, the estPocket tail form) and entered
// as the flown count; all-vanishing prices zero feed/entry
// (islands/children still price theirs). A single-loop
// contourPerim <= 0 layer enters zero main contours. The
// helical term is unchanged (adjacent slice owns per-loop
// hypot; all-vanishing zeroes it with the feed). Absent,
// inconsistent, bogus, filled, sliver-band (collapse just
// above toolR), outer-profile, and multi-loop
// contourPerim <= 0 without records price as today,
// byte-identical.
//
// Run: bun test lib/pipeline/est_finish_vanish.test.ts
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
// EM6.35: feed 30, plunge 10, toolR 3.175, gap 5, depth 8:
// one entry bundle is 5/10 + 10/50 + 13/50 = 0.960 s, and each
// extra entered contour adds the same 0.960 (5/10 + 23/50).
const tool = makeEndmill(6.35, st);
const tool159 = makeEndmill(1.5875, st);

const ring = (perim_mm: number, shrink: number, collapse_mm: number, notches: never[] = []) => ({
  perim_mm,
  shrink,
  notches,
  collapse_mm,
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

describe("estFinish: vanishing loops price no flat/entry", () => {
  test("contours -5+205, small loop collapse-proven: flat 205, one entry", () => {
    const est = { perimeter_mm: 250.8, loop_count: 2, shrink: 16 };
    const base = estFinish(pocket(est), tool, st, []);
    expect(base).toBeCloseTo(15.274633, 6);
    const got = estFinish(
      pocket({ ...est, loop_rings: [ring(20.4, 8, 2.0), ring(230.4, 8, 9999)] }),
      tool, st, [],
    );
    // Flat 205 (not merged 200), per-loop helical
    // hypot(205, 8) (helicalunequalfinish composed), one
    // entry bundle: flown exact 14.631868.
    expect(got).toBeCloseTo((205 + Math.hypot(205, 8)) / 30 + 0.96, 9);
    expect(base - got).toBeCloseTo(0.642765, 6);
  });

  test("positive-contour vanishing loop (6x20 rect) drops flat + entry", () => {
    // 6x20: perim 52, contour 26.6 positive, collapse 3.0 <=
    // toolR 3.175 — the offset vanishes (child precedent).
    // 100x20: perim 240, contour 214.6 flown.
    const est = { perimeter_mm: 292, loop_count: 2, shrink: 16 };
    const got = estFinish(
      pocket({ ...est, loop_rings: [ring(52, 8, 3.0), ring(240, 8, 9999)] }),
      tool, st, [],
    );
    expect(got).toBeCloseTo(
      (214.6 + Math.hypot(214.6, 8)) / 30 + 0.96, 9);
  });

  test("all loops vanish (kookabus P03 form at EM1.59): zero", () => {
    const est = { perimeter_mm: 90, loop_count: 2, shrink: 16 };
    const base = estFinish(pocket(est, 4.2), tool159, st, []);
    expect(base).toBeCloseTo(23.895201, 6);
    const got = estFinish(
      pocket(
        { ...est, loop_rings: [ring(63, 8, 0.776), ring(27, 8, 0.776)] },
        4.2,
      ),
      tool159, st, [],
    );
    expect(got).toBe(0);
  });

  test("single ring vanishing, Steiner fallback resurrected it: zero", () => {
    // 6x6 rect: perim 24 shrink 8, exact contour -1.4, merged
    // fallback contourPerim 4.051 priced 1.393934 on base.
    const est = { perimeter_mm: 24, loop_count: 1, shrink: 8 };
    expect(estFinish(pocket(est), tool, st, [])).toBeCloseTo(1.393934, 6);
    expect(
      estFinish(pocket({ ...est, loop_rings: [ring(24, 8, 3.0)] }), tool, st, []),
    ).toBe(0);
  });

  test("contourPerim <= 0 single loop: no approach bundle", () => {
    expect(
      estFinish(pocket({ perimeter_mm: 10, loop_count: 1, shrink: 8 }), tool, st, []),
    ).toBe(0);
    expect(
      estFinish(pocket({ perimeter_mm: 0, loop_count: 1, shrink: 8 }), tool, st, []),
    ).toBe(0);
  });

  test("island beside a dead main loop: island entry only", () => {
    const islContour = 20 + 2 * Math.PI * 3.175;
    const got = estFinish(
      pocket({
        perimeter_mm: 10, loop_count: 1, shrink: 8,
        islands: [{
          perim_mm: 20,
          bbox_mm: [0, 0, 5, 5] as [number, number, number, number],
          start_mm: [0, 0] as [number, number],
          outward_mm: [1, 0] as [number, number],
        }],
      }),
      tool, st, [],
    );
    expect(got).toBeCloseTo(
      (islContour + Math.hypot(islContour, 8)) / 30 + 0.96, 9);
  });

  test("through-cut vanishing loop drops flat + entry", () => {
    const est = { perimeter_mm: 250.8, loop_count: 2, shrink: 16 };
    const tc = (e: PlanInputLayer["est"]) => layer("THROUGH_CUT", "profile", e, 8);
    const got = estFinish(
      tc({ ...est, loop_rings: [ring(20.4, 8, 2.0), ring(230.4, 8, 9999)] }),
      tool, st,
    );
    expect(got).toBeCloseTo((205 + Math.hypot(205, 8)) / 30 + 0.96, 9);
  });

  test("controls: filled / sliver / bogus / inconsistent / absent price as today", () => {
    const est = { perimeter_mm: 250.8, loop_count: 2, shrink: 16 };
    const base = estFinish(pocket(est), tool, st, []);
    const cases = [
      // Filled ledge notch: filled outline forms a ring.
      [ring(20.4, 8, 2.0, [{ width_mm: 4, mouth_mm: 4, depth_mm: 2 } as never]), ring(230.4, 8, 9999)],
      // Sliver band just above toolR: ring forms, stays priced.
      [ring(20.4, 8, 3.176), ring(230.4, 8, 9999)],
      // No vanishing loop.
      [ring(20.4, 8, 9999), ring(230.4, 8, 9999)],
      // Bogus collapse: NaN / negative prove nothing.
      [ring(20.4, 8, NaN), ring(230.4, 8, 9999)],
      [ring(20.4, 8, -1), ring(230.4, 8, 9999)],
      // Inconsistent records: perim / shrink sum mismatch,
      // length mismatch.
      [ring(20.4, 8, 2.0), ring(200, 8, 9999)],
      [ring(20.4, 8, 2.0), ring(230.4, 9, 9999)],
      [ring(20.4, 8, 2.0)],
    ];
    // Composed forms, measured fresh on the B+C stack:
    // the filled-notch ring still vanishes at toolR (its
    // filled outline is 6 mm wide, no ring forms), pricing
    // the flown form; consistent non-vanishing rings price
    // the per-loop helical form; inconsistent records keep
    // the even-split base byte-identical.
    const perLoop = 15.425201272527453;
    // Filled-notch form: named residual (chunk M) — ledge
    // record proves no filled-outline collapse, filled
    // exception stands, safe over-price perLoop vs
    // flown-form (205+hypot(205,8))/30+0.96 = 14.631868.
    const expected = [perLoop, perLoop, perLoop, perLoop, perLoop, base, base, base];
    cases.forEach((rings, i) => {
      expect(estFinish(pocket({ ...est, loop_rings: rings }), tool, st, []))
        .toBeCloseTo(expected[i]!, 9);
    });
    // Outer profile: inward collapse never vanishes an outward
    // contour.
    const outer = (e: PlanInputLayer["est"]) => layer("PROFILE_THRU", "profile", e, 8);
    const outerEst = { perimeter_mm: 250.8, loop_count: 2 };
    // Outer rings price the per-loop helical form on the
    // composed stack (measured fresh); no vanishing skip.
    expect(
      estFinish(outer({ ...outerEst, loop_rings: [ring(20.4, 8, 2.0), ring(230.4, 8, 9999)] }), tool, st),
    ).toBeCloseTo(21.33032252778058, 9);
    expect(estFinish(outer(outerEst), tool, st)).toBeCloseTo(21.31454798647237, 9);
    // Multi-loop contourPerim <= 0 without records: the merged
    // sum cannot prove which loops vanish — today stands.
    expect(
      estFinish(pocket({ perimeter_mm: 30, loop_count: 2, shrink: 16 }), tool, st, []),
    ).toBeCloseTo(1.92, 9);
    // Single loop, contour_i <= 0 but no collapse record: a
    // spike ring may form — fallback stands (shrinklarge).
    expect(
      estFinish(pocket({ perimeter_mm: 24, loop_count: 1, shrink: 8 }), tool, st, []),
    ).toBeCloseTo(1.393934, 6);
  });
});
