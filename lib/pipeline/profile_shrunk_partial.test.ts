// estProfile shrunk<=0 partial vanishing
// (partialcoincidentskip §4.4 = slitbandguard §4.5 =
// loopsminwidthpartial §4.4, v426shrunkpartial).
//
// loopsminwidthpartial drops a min_width-proven vanishing
// loop beside a survivor, but vetoes shrunk <= 0: the
// merged contour there is the Steiner fallback
// (perim - 2*pi*wallOff*contours), which has no per-loop
// linear share to drop, so the vanishing loop still
// charges whole. Census on base fbc6db86 (EM6.35, feed
// 30, plunge 10, tabs count 4 len 5 thick 1):
// - hairpin form: vanishing 14x1 (perim 30, min_width 1)
//   + survivor 14.7x8 (perim 45.4, min_width 8), merged
//   shrink 40 -> shrunk 75.4 - 40*3.175 = -51.6. Base
//   7.227 tabbed / 11.092 tab-less / 17.475 tabbed
//   depth 10; generator flies only the survivor
//   (offsetLoopAll 14x1 at -3.175: 0 lobes; 14.7x8: 1
//   lobe contour 20.000). Survivor share from loops[]
//   perimeters alone is Steiner 45.4 - 2*pi*3.175 =
//   25.451 (single-loop Steiner oracle 3.007 / 4.336 /
//   7.115); the exact contour 20.000 oracle is
//   2.143 / 3.791 / 5.892 — Steiner over-prices the
//   survivor, that residual stands (no per-loop shrink
//   record in the loops[]-only form).
// - rings form: consistent loop_rings (vanishing shrink
//   32 collapse 1, survivor shrink 8 collapse 4, merged
//   40) prices the survivor ring share exactly
//   (45.4 - 8*3.175 = 20.000), so the drop lands on the
//   exact oracle. Base 7.027 tabbed (helical/tab reads
//   already see ring contours; contourPerim is still
//   the Steiner total 35.502).
// - small-loop form: vanishing 3x1 (perim 8, min_width
//   1) + survivor 6.5x6.5 (perim 26, min_width 6.5),
//   normal shrink 16 -> shrunk 34 - 50.8 = -16.8, base
//   contourPerim is the NEGATIVE Steiner total -5.898
//   yet flown = 2 charges entry/rapid/reposition for
//   both wires: 4.387 tabbed vs Steiner survivor oracle
//   1.213 (flown contour 0.600, exact oracle 0.883).
//   Absent merged shrink reads the same form (shrunk =
//   Steiner total <= 0).
//
// Fix form (estimator only, shrunk<=0 scope — disjoint
// from loopsminwidthpartial's shrunk>0 gate and from
// partialcoincidentskip's proof, which also vetoes
// shrunk<=0): mirror the loopsminwidthpartial proof
// (complete consistent loops[], >= 1 loop min_width <=
// 2*wallOff - 0.021, >= 1 survivor; vetoes: non-empty
// notches, a lobeRecord-proven complete loop_outlines
// record, rings collapse > wallOff on a vanishing loop,
// complete-but-inconsistent rings) gated on shrunk <= 0.
// Survivor shares: ring share when consistent rings
// agree, else Steiner per survivor; contourPerim = sum
// of survivor shares; flown / helical / starts path /
// tabs / bottom read survivors only
// (partialSurvivingIdx/partialPerims, shared names).
// Survivor share <= 0, all-vanished, single, outer,
// hostile/bogus records and the shrunk>0 form stand
// priced as today. Notches/outlines deferrals stand
// (hand-written only).
//
// Run: bun test lib/pipeline/profile_shrunk_partial.test.ts
// Suite-debt re-pin (2026-12-20): capramp3d ac4187ab entry-ramp term; fresh-measured.
import { describe, test, expect } from "bun:test";
import {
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
  tabs: { count: 4, enabled: false, length_mm: 5, thickness_mm: 1 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};

function settings(tabs: ToolplanConfig["tabs"]) {
  const st = toolplanSettings({ ...CFG, tabs });
  st._part_z_top = {};
  return st;
}
const stTabs = settings({ count: 4, enabled: true, length_mm: 5, thickness_mm: 1 });
const stOff = settings({ count: 4, enabled: false, length_mm: 5, thickness_mm: 1 });
const tool = makeEndmill(6.35, stOff); // feed 30, plunge 10, wallOff 3.175

const loop = (min_width_mm: number, perimeter_mm: number, x = 0) => ({
  min_width_mm,
  perimeter_mm,
  start_mm: [x, 0] as [number, number],
});

const ring = (perim_mm: number, shrink: number, collapse_mm: number) => ({
  perim_mm,
  shrink,
  collapse_mm,
  notches: [],
});

function layer(
  est: PlanInputLayer["est"],
  depth = 4,
  name = "THROUGH_CUT",
): PlanInputLayer {
  return {
    layer: name,
    operation: "profile",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: { depth_mm: depth, ...est },
  };
}

// Hairpin form: vanishing 14x1 + survivor 14.7x8, shrink 40.
const A = {
  perimeter_mm: 75.4,
  loop_count: 2,
  shrink: 40,
  loops: [loop(1, 30), loop(8, 45.4, 20)],
};
const Awide = { ...A, loops: [loop(8, 30), loop(8, 45.4, 20)] };
// Steiner survivor oracle: single wire, shrink absent.
const oracle = {
  perimeter_mm: 45.4,
  loop_count: 1,
  loops: [loop(8, 45.4, 20)],
};
// Exact survivor oracle: shrink 8, contour 20.000.
const exact = { ...oracle, shrink: 8 };

describe("estProfile: shrunk<=0 partial vanishing drops to survivor shares", () => {
  test("hairpin form -> Steiner survivor oracle (tabbed/tab-less/depth10)", () => {
    // Tab transitions read merged perimeter: oracle - 0.500
    // (5 transitions x tabThick/plunge, two-vanish form).
    expect(estProfile(layer(A), tool, stTabs)).toBeCloseTo(
      estProfile(layer(oracle), tool, stTabs) - 0.5,
      6,
    );
    expect(estProfile(layer(A), tool, stTabs)).toBeCloseTo(2.522507715, 9);
    expect(estProfile(layer(A), tool, stOff)).toBeCloseTo(
      estProfile(layer(oracle), tool, stOff) - 0.000654604,
      6,
    );
    expect(estProfile(layer(A, 10), tool, stTabs)).toBeCloseTo(
      estProfile(layer(oracle, 10), tool, stTabs) - 0.511747,
      6,
    );
  });

  test("rings form -> exact survivor oracle", () => {
    const rings = {
      ...A,
      loop_rings: [
        ring(30, 32, 1),
        ring(45.4, 8, 4),
      ],
    };
    expect(estProfile(layer(rings), tool, stTabs)).toBeCloseTo(
      estProfile(layer(exact), tool, stTabs),
      9,
    );
    expect(estProfile(layer(rings), tool, stTabs)).toBeCloseTo(2.1631603350069515, 9);
    expect(estProfile(layer(rings, 10), tool, stOff)).toBeCloseTo(
      estProfile(layer(exact, 10), tool, stOff),
      9,
    );
  });

  test("small-loop form (negative Steiner total) -> Steiner oracle; rings -> exact", () => {
    const B = {
      perimeter_mm: 34,
      loop_count: 2,
      shrink: 16,
      loops: [loop(1, 8), loop(6.5, 26, 20)],
    };
    const Boracle = {
      perimeter_mm: 26,
      loop_count: 1,
      loops: [loop(6.5, 26, 20)],
    };
    expect(estProfile(layer(B), tool, stTabs)).toBeCloseTo(
      estProfile(layer(Boracle), tool, stTabs),
      9,
    );
    expect(estProfile(layer(B), tool, stOff)).toBeCloseTo(
      estProfile(layer(Boracle), tool, stOff) - 0.002735862,
      6,
    );
    // Absent merged shrink: shrunk = Steiner total <= 0.
    const Babs = { perimeter_mm: 34, loop_count: 2, loops: B.loops };
    expect(estProfile(layer(Babs), tool, stTabs)).toBeCloseTo(
      estProfile(layer(Boracle), tool, stTabs),
      9,
    );
    const Brings = {
      ...B,
      loop_rings: [
        ring(8, 8, 0.5),
        ring(26, 8, 3.25),
      ],
    };
    const Bexact = { ...Boracle, shrink: 8 };
    expect(estProfile(layer(Brings), tool, stTabs)).toBeCloseTo(
      estProfile(layer(Bexact), tool, stTabs),
      9,
    );
  });

  test("order swap, two-vanish, and 3-loop two-survivor forms -> survivor oracles", () => {
    const swapped = { ...A, loops: [loop(8, 45.4, 0), loop(1, 30, 20)] };
    const oracle0 = {
      perimeter_mm: 45.4,
      loop_count: 1,
      loops: [loop(8, 45.4, 0)],
    };
    expect(estProfile(layer(swapped), tool, stTabs)).toBeCloseTo(
      estProfile(layer(oracle0), tool, stTabs),
      9,
    );
    const twoVanish = {
      perimeter_mm: 105.4,
      loop_count: 3,
      shrink: 64,
      loops: [loop(1, 30), loop(1, 30, 20), loop(8, 45.4, 40)],
    };
    const oracle40 = {
      perimeter_mm: 45.4,
      loop_count: 1,
      loops: [loop(8, 45.4, 40)],
    };
    // Tab count reads the MERGED perimeter (tabsForLayer,
    // generator-identical): merged 105.4 places 3 tabs on
    // the survivor share (spacing 8.484, full coverage, 0
    // transitions) vs the oracle's 2 (5 transitions), so
    // the drop lands oracle - 5*tabThick/plunge = -0.500.
    expect(estProfile(layer(twoVanish), tool, stTabs)).toBeCloseTo(
      estProfile(layer(oracle40), tool, stTabs) - 0.5,
      6,
    );
    const C = {
      perimeter_mm: 120.8,
      loop_count: 3,
      shrink: 64,
      loops: [loop(1, 30), loop(8, 45.4, 20), loop(8, 45.4, 50)],
    };
    const Coracle = {
      perimeter_mm: 90.8,
      loop_count: 2,
      loops: [loop(8, 45.4, 20), loop(8, 45.4, 50)],
    };
    expect(estProfile(layer(C), tool, stTabs)).toBeCloseTo(
      estProfile(layer(Coracle), tool, stTabs) - 0.72,
      6,
    );
    expect(estProfile(layer(C, 10), tool, stTabs)).toBeCloseTo(
      estProfile(layer(Coracle, 10), tool, stTabs) - 0.731747,
      6,
    );
    expect(estProfile(layer(C), tool, stOff)).toBeCloseTo(
      estProfile(layer(Coracle), tool, stOff) - 0.000655,
      6,
    );
  });

  test("threshold: 6.329 fires, slit 6.34 / exact 6.35 stand wire-priced", () => {
    const at = (mw: number) =>
      estProfile(layer({ ...A, loops: [loop(mw, 30), loop(8, 45.4, 20)] }), tool, stTabs);
    expect(at(6.329)).toBeCloseTo(estProfile(layer(oracle), tool, stTabs) - 0.5, 9);
    expect(at(6.34)).toBeCloseTo(estProfile(layer(Awide), tool, stTabs), 9);
    expect(at(6.35)).toBeCloseTo(estProfile(layer(Awide), tool, stTabs), 9);
  });

  test("cross-shift: EM3.175 (shrink 80) fires, EM0.8 threshold stands", () => {
    const A80 = { ...A, shrink: 80 };
    const tool3 = makeEndmill(3.175, stOff);
    expect(estProfile(layer(A80), tool3, stTabs)).toBeCloseTo(
      estProfile(layer(oracle), tool3, stTabs) - 0.946953431,
      6,
    );
    const tool08 = makeEndmill(0.8, stOff); // threshold 0.779 < mw 1
    const wide80 = { ...A80, loops: [loop(8, 30), loop(8, 45.4, 20)] };
    expect(estProfile(layer(A80), tool08, stTabs)).toBeCloseTo(
      estProfile(layer(wide80), tool08, stTabs),
      9,
    );
  });

  test("controls stand priced as today (base pins)", () => {
    const tabbed = (est: PlanInputLayer["est"], name = "THROUGH_CUT") =>
      estProfile(layer(est, 4, name), tool, stTabs);
    // Hostile min_width on the vanishing loop.
    for (const mw of [NaN, -1, 0, Infinity, 1e9]) {
      expect(tabbed({ ...A, loops: [loop(mw, 30), loop(8, 45.4, 20)] })).toBeCloseTo(
        7.271130223,
        9,
      );
    }
    // Non-empty notches deferral stands.
    expect(tabbed({ ...A, notches: [{ x: 1 }] } as unknown as PlanInputLayer["est"])).toBeCloseTo(
      7.271130223,
      9,
    );
    // Complete loop_outlines (both wires recorded) deferral stands.
    const rect = (x: number, w: number, h: number) => [
      ["L", x, 0, x + w, 0],
      ["L", x + w, 0, x + w, h],
      ["L", x + w, h, x, h],
      ["L", x, h, x, 0],
    ];
    expect(
      tabbed({ ...A, loop_outlines: [rect(0, 14, 1), rect(20, 14.7, 8)] } as PlanInputLayer["est"]),
    ).toBeCloseTo(2.163160335, 9); // outlines proof: exact oracle
    // Rings collapse > wallOff on vanishing loop vetoes.
    expect(
      tabbed({
        ...A,
        loop_rings: [
          ring(30, 32, 4),
          ring(45.4, 8, 4),
        ],
      }),
    ).toBeCloseTo(7.071130223, 9);
    // Complete-but-inconsistent rings stand.
    expect(
      tabbed({
        ...A,
        loop_rings: [
          ring(30, 8, 1),
          ring(45.4, 8, 4),
        ],
      }),
    ).toBeCloseTo(7.271130223, 9);
    // All-vanished / single / outer stand.
    expect(
      tabbed({
        perimeter_mm: 60,
        loop_count: 2,
        shrink: 40,
        loops: [loop(1, 30), loop(1, 30, 20)],
      }),
    ).toBeCloseTo(0, 9); // all-vanished flown 0
    expect(
      tabbed({ perimeter_mm: 30, loop_count: 1, shrink: 20, loops: [loop(1, 30)] }),
    ).toBeCloseTo(0, 9); // single vanishing flown 0
    expect(tabbed(A, "PROFILE_THRU")).toBeCloseTo(13.744778991, 9);
    // Perim-sum mismatch and perim < 2*min_width stand.
    expect(tabbed({ ...A, perimeter_mm: 80 })).toBeCloseTo(7.573010550, 9);
    expect(
      tabbed({
        perimeter_mm: 40,
        loop_count: 2,
        shrink: 40,
        loops: [loop(1, 30), loop(8, 10, 20)],
      }),
    ).toBeCloseTo(4.898428164, 9);
    // Survivor Steiner share <= 0 stands.
    expect(
      tabbed({
        perimeter_mm: 45,
        loop_count: 2,
        shrink: 40,
        loops: [loop(1, 30), loop(7, 15, 20)],
      }),
    ).toBeCloseTo(5.163432116, 9);
    // Shrunk > 0 form is loopsminwidthpartial's; stands on this base.
    expect(tabbed({ ...A, shrink: 16 })).toBeCloseTo(6.361746165, 9);
    expect(tabbed({ ...A, shrink: 23.7 })).toBeCloseTo(4.900972176, 9);
  });
});
