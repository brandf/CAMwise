// estProfile phantom for a loops[]-only all-vanished
// through-cut (tabbedphantomxy §4.3,
// v426loopsminwidthvanish).
//
// tabbedphantomxy prices 0 when loop_rings.collapse_mm
// proves every loop vanished, but a stored/hand layer
// carrying only loops[] (no rings/outlines) still charges
// the full phantom: two 14x1 rect wires with loops[]
// records price 5.393 s tabbed / 8.467 tab-less at depth
// 4 EM6.35 (13.966 at depth 10) for zero flown — the
// generator's inward offset of a 14x1 wire at wallOff
// 3.175 is empty and buildProfile skips it.
//
// loops[].min_width_mm is the wire's min bbox side
// (classifier through-cut emission, not gap-folded; the
// layer est.min_width_mm is the gap-folded one). Every
// interior point lies within min_width/2 of a bbox side
// and the ray to that side crosses the boundary, so
// inradius <= min_width/2: a wire with min_width well
// under 2*wallOff cannot form an inward ring. Census
// generator probe (offsetLoopAll, rect 14xw at -3.175):
// w <= 6.325 empty, w in [6.33, 6.35) flies a degenerate
// slit lobe (perim ~15.3, the generator's 0.01 clearance
// tolerance), w = 6.35 empty but 6.351 flies. So the
// proof threshold is strict with margin for the slit
// band + 3 dp rounding: min_width <= 2*wallOff - 0.021.
// The slit/equality band stands priced (conservative).
//
// Fix form (estimator only, all-vanished scope): a
// through-cut whose complete consistent loops[] record
// (length == contours, perim sum matches merged within
// 3 dp tol, per-loop perim >= 2*min_width, finite
// starts) has every min_width_mm in (0, 2*wallOff-0.021]
// prices 0, unless loop_rings collapse > wallOff or a
// complete loop_outlines record with a surviving lobe
// vetoes. Partial (one wider loop) stands —
// profilepartialvanish composition. Absent/bogus/
// inconsistent/outer forms price as today.
//
// Run: bun test lib/pipeline/profile_loops_minwidth_vanish.test.ts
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

// Two 14x1 rect wires, loops[] only: perim 60, shrink 16.
const rects = { perimeter_mm: 60, loop_count: 2, shrink: 16 };
const rectLoops = [loop(1, 30), loop(1, 30, 20)];

describe("estProfile: loops[]-only all-vanished through-cut prices no phantom", () => {
  test("all min_width <= 2*wallOff-0.021, tabbed: 5.393 -> 0", () => {
    expect(estProfile(layer({ ...rects, loops: rectLoops }), tool, stTabs)).toBe(0);
  });

  test("tab-less: 8.467 -> 0; depth 10 tabbed: 13.966 -> 0", () => {
    expect(estProfile(layer({ ...rects, loops: rectLoops }), tool, stOff)).toBe(0);
    expect(
      estProfile(layer({ ...rects, loops: rectLoops }, 10), tool, stTabs),
    ).toBe(0);
  });

  test("single-loop loops-only vanish: 1.117 -> 0", () => {
    const est = { perimeter_mm: 30, loop_count: 1, shrink: 8, loops: [loop(1, 30)] };
    expect(estProfile(layer(est), tool, stTabs)).toBe(0);
  });

  test("cross-shift: EM1.59 still vanishes -> 0, EM0.8 flies > 0", () => {
    // EM0.8 wallOff 0.4: 2*wallOff-0.021 = 0.779 < 1, the
    // 14x1 offset forms (generator probe d=0.4 flies).
    expect(
      estProfile(layer({ ...rects, loops: rectLoops }), makeEndmill(1.59, stOff), stTabs),
    ).toBe(0);
    expect(
      estProfile(layer({ ...rects, loops: rectLoops }), makeEndmill(0.8, stOff), stTabs),
    ).toBeGreaterThan(0);
  });

  test("controls: slit band / equality / above / partial stand", () => {
    // Forming reference: same records, min_width wide.
    const forming = estProfile(
      layer({ ...rects, loops: [loop(8, 30), loop(8, 30, 20)] }),
      tool,
      stTabs,
    );
    expect(forming).toBeCloseTo(5.519205221218293, 9); // capramp3d ac4187ab sole mover (bisect chunk53)
    // Slit band 6.34 and equality 6.35: generator flies a
    // degenerate slit just under 2*wallOff, so the proof
    // excludes the band — price stands byte-identical.
    for (const mw of [6.33, 6.34, 6.35, 6.4]) {
      expect(
        estProfile(layer({ ...rects, loops: [loop(mw, 30), loop(mw, 30, 20)] }), tool, stTabs),
      ).toBe(forming);
    }
    // Partial: one narrow, one wide loop — stands
    // (profilepartialvanish composition).
    expect(
      estProfile(
        layer({
          perimeter_mm: 75.4,
          loop_count: 2,
          shrink: 16,
          loops: [loop(1, 30), loop(8, 45.4, 20)],
        }),
        tool,
        stTabs,
      ),
    ).toBeCloseTo(6.361746165267345, 9); // capramp3d +0.061746
  });

  test("controls: hostile / inconsistent / outer / vetoes stand", () => {
    const forming = estProfile(
      layer({ ...rects, loops: [loop(8, 30), loop(8, 30, 20)] }),
      tool,
      stTabs,
    );
    for (const mw of [NaN, -1, 0, 1e9, Infinity]) {
      expect(
        estProfile(layer({ ...rects, loops: [loop(mw, 30), loop(mw, 30, 20)] }), tool, stTabs),
      ).toBe(forming);
    }
    // Perim sum mismatch / length mismatch / perim < 2*mw.
    expect(
      estProfile(layer({ ...rects, loops: [loop(1, 10), loop(1, 10, 20)] }), tool, stTabs),
    ).toBe(forming);
    expect(
      estProfile(layer({ ...rects, loops: [loop(1, 30)] }), tool, stTabs),
    ).toBeCloseTo(4.919205221218292, 9); // capramp3d, same +0.125872
    const degenerate = (mw: number) =>
      estProfile(
        layer({ perimeter_mm: 3, loop_count: 1, shrink: 8, loops: [loop(mw, 3)] }),
        tool,
        stTabs,
      );
    expect(degenerate(2)).toBe(degenerate(8));
    // Outer profile: outward offset never vanishes this way.
    expect(
      estProfile(layer({ ...rects, loops: rectLoops }, 4, "PROFILE_THRU"), tool, stTabs),
    ).toBeCloseTo(12.71811232430942, 9); // capramp3d +0.031564 = 2 contours
    // Rings collapse > wallOff vetoes (inconsistent records
    // trust the collapse proof of survival).
    const ring = (collapse_mm: number) => ({ perim_mm: 30, shrink: 8, notches: [], collapse_mm });
    expect(
      estProfile(
        layer({ ...rects, loops: rectLoops, loop_rings: [ring(9999), ring(9999)] }),
        tool,
        stTabs,
      ),
    ).toBe(forming);
    // Complete outlines with surviving lobes veto.
    const rectOut = (x: number, w: number) => [
      ["L", x, 0, x + 14, 0],
      ["L", x + 14, 0, x + 14, w],
      ["L", x + 14, w, x, w],
      ["L", x, w, x, 0],
    ];
    const withOutlines = (mw: number) =>
      estProfile(
        layer({
          ...rects,
          loops: [loop(mw, 30), loop(mw, 30, 20)],
          loop_outlines: [rectOut(0, 8), rectOut(20, 8)] as never,
        }),
        tool,
        stTabs,
      );
    expect(withOutlines(1)).toBe(withOutlines(8));
    expect(withOutlines(1)).toBeGreaterThan(0);
  });
});
