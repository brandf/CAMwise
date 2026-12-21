// estFinish helical term prices hypot for a collapse-proven
// vanishing loop whose linear contour_i reads positive
// (v426helicalvanishpartial, helicalvanishfinish §4.1).
//
// The per-loop helical sum (v426helicalunequalfinish) drops
// only contour_i <= 0 loops. But contour_i <= 0 is not the
// generator's skip proof: buildPocket flies a finish loop
// only when its inward offset at toolR forms a k=0 ring
// (toolpaths.ts finishLoopIndices — no ring, no moves, no
// entry, no helical descent), and loop_rings.collapse_mm is
// that proof (largest offset still forming a ring; the
// estPocket ringfit skip test is collapse <= wall offset,
// filled-notch exception). A 6x20 rect loop reads contour
// 52 - 8*3.175 = 26.6 > 0 yet collapse 3.0 <= toolR 3.175:
// it vanishes whole, but beside a flown loop the helical
// term still prices hypot(26.6, depth) for it — measured
// fresh on base 19d97c2 (battery §0): partial pocket
// 16.404844 s for every collapse value 0/1.5/3.0/3.175/
// 3.176/9999/NaN/-1/absent, i.e. collapse is ignored and
// the over-price is exactly hypot(26.6,8)/30 = 0.925899 s.
// P03-form at EM1.59 (perim 63/27, collapse 0.776 <=
// toolR 0.794 on the 27 loop): over by hypot(20.65,4.2)/8
// = 2.634099 s. The flat/entry half is the adjacent
// v426helicalvanishfinish slice (DONE awaiting stack;
// all-vanishing zeroes feed+entry there, which also zeroes
// this term — the skip here must compose, never resurrect).
// Stored five-job layers carry no loop_rings (0/5 job.json),
// so the stored replan cannot move; fresh-classified ests
// are the exposure.
//
// Fix form (estimator only, helical term only): on complete,
// consistent loop_rings (the existing guard), a pocket/
// through-cut loop with 0 <= collapse_mm <= toolR and no
// filled notch (notch width < 2*toolR and mouth <= 2*toolR)
// contributes no helical length, whatever contour_i reads —
// including the single-loop form. Absent/NaN/negative/huge
// collapse, a filled notch, malformed notches, inconsistent
// records, loops[]-only / no-record bundles, and outer
// profiles (outward contour never vanishes) price as today.
//
// Run: bun test lib/pipeline/est_finish_helical_vanish_partial.test.ts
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

const ring = (perim_mm: number, shrink: number, collapse_mm?: unknown, notches: unknown = []) =>
  ({ perim_mm, shrink, notches, ...(collapse_mm === undefined ? {} : { collapse_mm }) }) as never;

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

// Partial vanish: 6x20 loop (perim 52, contour 26.6) beside a
// flown loop (perim 215.4, contour 190), depth 8, EM6.35.
const partial = { perimeter_mm: 267.4, loop_count: 2, shrink: 16 };
const partialWith = (collapse: unknown, notches: unknown = []) =>
  estFinish(
    pocket({ ...partial, loop_rings: [ring(52, 8, collapse, notches), ring(215.4, 8, 9999)] }),
    tool, st, [],
  );
const flown = partialWith(9999); // no vanishing loop: today's price
// Composed delta on the stack: helicalvanishfinish (landed)
// drops the flat revolution + entry too, so the vanishing
// loop's whole price goes: flat 26.6/30 + helical
// hypot(26.6,8)/30 + entry bundle = 2.772566 s measured
// fresh (helical-only slice pin was -0.925899).
const skipDelta = -2.7725656292370395;

describe("estFinish helical: collapse-proven vanishing loop prices no hypot", () => {
  test("partial pocket collapse 3.0 < toolR: drops hypot(26.6,8)", () => {
    expect(partialWith(3.0) - flown).toBeCloseTo(skipDelta, 9);
    expect(partialWith(3.0) - flown).toBeCloseTo(-2.772566, 6);
    expect(partialWith(0) - flown).toBeCloseTo(skipDelta, 9);
  });

  test("collapse exactly toolR vanishes; wide notch is not filled", () => {
    expect(partialWith(3.175) - flown).toBeCloseTo(skipDelta, 9);
    expect(
      partialWith(3.0, [{ width_mm: 9, mouth_mm: 9 }]) - flown,
    ).toBeCloseTo(skipDelta, 9);
  });

  test("P03-form partial at EM1.59: drops hypot(20.65,4.2)", () => {
    const p03 = { perimeter_mm: 90, loop_count: 2, shrink: 16 };
    const control = estFinish(
      pocket({ ...p03, loop_rings: [ring(63, 8, 9999), ring(27, 8, 9999)] }, 4.2),
      tool159, st, [],
    );
    const partialVanish = estFinish(
      pocket({ ...p03, loop_rings: [ring(63, 8, 9999), ring(27, 8, 0.776)] }, 4.2),
      tool159, st, [],
    );
    // Composed with vanishfinish flat/entry: -7.472008
    // measured on stack (helical-only was -2.634099).
    expect(partialVanish - control).toBeCloseTo(-7.472007990140774, 9);
    expect(partialVanish - control).toBeCloseTo(-7.472008, 6);
  });

  test("through-cut partial vanishes the same way", () => {
    const tc = (collapse: unknown) =>
      estFinish(
        layer("THROUGH_CUT", "profile",
          { ...partial, loop_rings: [ring(52, 8, collapse), ring(215.4, 8, 9999)] }, 8),
        tool, st,
      );
    expect(tc(3.0) - tc(9999)).toBeCloseTo(skipDelta, 9);
  });

  test("all-vanishing multi-loop: no helical length at all", () => {
    const est = { perimeter_mm: 104, loop_count: 2, shrink: 16 };
    const control = estFinish(
      pocket({ ...est, loop_rings: [ring(52, 8, 9999), ring(52, 8, 9999)] }),
      tool, st, [],
    );
    const dead = estFinish(
      pocket({ ...est, loop_rings: [ring(52, 8, 3.0), ring(52, 8, 3.175)] }),
      tool, st, [],
    );
    // Helical half only; flat/entry zeroing is vanishfinish's,
    // and enteredMain=0 there zeroes the whole feed term.
    expect(dead - control).toBeCloseTo(2 * skipDelta, 9);
  });

  test("single-loop vanishing prices no hypot", () => {
    const single = { perimeter_mm: 52, loop_count: 1, shrink: 8 };
    const control = estFinish(
      pocket({ ...single, loop_rings: [ring(52, 8, 9999)] }), tool, st, [],
    );
    const dead = estFinish(
      pocket({ ...single, loop_rings: [ring(52, 8, 3.0)] }), tool, st, [],
    );
    expect(dead - control).toBeCloseTo(skipDelta, 9);
  });

  test("island beside vanishing loop: delta is the helical skip only", () => {
    const est = {
      ...partial,
      islands: [{
        perim_mm: 20,
        bbox_mm: [0, 0, 5, 5] as [number, number, number, number],
        start_mm: [0, 0] as [number, number],
        outward_mm: [1, 0] as [number, number],
      }],
    };
    const control = estFinish(
      pocket({ ...est, loop_rings: [ring(52, 8, 9999), ring(215.4, 8, 9999)] }),
      tool, st, [],
    );
    const dead = estFinish(
      pocket({ ...est, loop_rings: [ring(52, 8, 3.0), ring(215.4, 8, 9999)] }),
      tool, st, [],
    );
    expect(dead - control).toBeCloseTo(skipDelta, 9);
  });

  test("controls: sliver/absent/hostile/filled/bundle/outer price as today", () => {
    // Sliver band just above toolR stays priced.
    expect(partialWith(3.176)).toBe(flown);
    // Absent / NaN / negative / huge / non-number collapse:
    // no proof, no invented skip.
    for (const c of [undefined, NaN, -1, 1e308, "3", null]) {
      expect(partialWith(c)).toBe(flown);
    }
    // Filled notch: named residual (chunk M) — ledge
    // record proves no filled-outline collapse, filled
    // exception stands, safe over-price flown vs
    // flown-form 13.632278.
    expect(partialWith(3.0, [{ width_mm: 2, mouth_mm: 2 }])).toBe(flown);
    // Malformed notches: no proof either way, price as today.
    expect(partialWith(3.0, null)).toBe(flown);
    expect(partialWith(3.0, [null])).toBe(flown);
    // Multi-loop without loop_rings: bundle stands (even split
    // and loops[] per-loop alike — neither carries collapse).
    const bundle = estFinish(pocket(partial), tool, st, []);
    expect(bundle).toBeCloseTo(16.379672, 6);
    expect(
      estFinish(pocket({
        ...partial,
        loops: [
          { min_width_mm: 6, perimeter_mm: 52, start_mm: [0, 0] as [number, number] },
          { min_width_mm: 50, perimeter_mm: 215.4, start_mm: [100, 0] as [number, number] },
        ],
      }), tool, st, []),
    ).toBe(flown);
    // Inconsistent records (perim sum mismatch): even split,
    // collapse on a record proves nothing.
    expect(
      estFinish(pocket({
        ...partial,
        loop_rings: [ring(52, 8, 3.0), ring(200, 8, 9999)],
      }), tool, st, []),
    ).toBe(bundle);
    // Outer profile: outward contour never vanishes.
    const outer = (collapse: unknown) =>
      estFinish(
        layer("PROFILE_THRU", "profile",
          { ...partial, loop_rings: [ring(52, 8, collapse), ring(215.4, 8, 9999)] }, 8),
        tool, st,
      );
    expect(outer(3.0)).toBe(outer(9999));
    // contourPerim <= 0 with collapse-proven vanishing
    // records: enteredMain=0 zeroes the approach bundle too
    // (vanishfinish composition; no-record bundle is 1.92).
    const dead = { perimeter_mm: 30, loop_count: 2, shrink: 16 };
    expect(
      estFinish(pocket({ ...dead, loop_rings: [ring(29, 0, 0.1), ring(1, 16, 0.1)] }), tool, st, []),
    ).toBe(0);
    // contour_i <= 0 loop already dropped from helical;
    // collapse proof additionally drops its flat/entry
    // (vanishfinish composition, measured on stack).
    const neg = { perimeter_mm: 250.8, loop_count: 2, shrink: 16 };
    const negControl = estFinish(
      pocket({ ...neg, loop_rings: [ring(20.4, 8, 9999), ring(230.4, 8, 9999)] }),
      tool, st, [],
    );
    expect(
      estFinish(pocket({ ...neg, loop_rings: [ring(20.4, 8, 1.0), ring(230.4, 8, 9999)] }), tool, st, []),
    ).toBeCloseTo(14.631868, 6);
    expect(negControl).toBeCloseTo(15.425201, 6);
  });
});
