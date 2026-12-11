// Fractional tab count (v426fractionaltabcount, from
// tabbedtinyspan §4.1): a count of 0.5 at length in
// (0.01, 0.02] centred its one generator span on the loop
// end, the clamp halved/filtered it, and the bottom pass
// flew the tab-height diagonal while estProfile priced
// 2 verticals (2*thick/plunge vs the diagonal bound
// thick/feed — safe over-price, inexact).
//
// Census on base ce75833: the real config routes already
// reject fractional counts (validatePreferences /
// loadRunConfigFile: integer >= 1), and all 75 tabbed
// layers in the 17 bench plans carry integer counts
// (2/3/4) with snapshot config count 4. The fractional
// forms reach the planner only by bypassing validation:
// direct toolplanSettings/tabsForLayer settings,
// resolveConfig alone (it merges, never validates), a
// hand-edited config_snapshot fed to replanJob, or a
// stored/hand plan read by the generator (pins in
// lib/execution/fractional_tab_count.test.ts).
// tabsForLayer passed the fraction through (tier cap
// only), so estProfile's placed count and transition
// count went fractional too (0.4 -> 1.8 transitions
// priced, 0 tabs flown; NaN -> no placed-0 bound priced
// at all, delta -thick/feed).
//
// Fix pinned here: tabsForLayer rounds the tier-capped
// count to the nearest integer (0.5 -> 1: the headline
// form keeps its tab, span unclamped, verticals priced
// exactly), hostile negative/non-finite counts -> 0
// (placed-0 diagonal bound), integer counts unchanged.
//
// Run: bun test lib/pipeline/fractional_tab_count.test.ts
import { describe, test, expect } from "bun:test";
import { estProfile, makeEndmill, toolplanSettings, tabsForLayer, type PlanInputLayer } from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  feed_mm_s: null, finish_allowance_mm: 0.5, finish_corners: true,
  max_corner_radius_mm: null, max_plans: 3, plunge_mm_s: null,
  spindle_rpm: 20000, standard_endmills_in: [0.25], standard_endmills_mm: [1],
  stepdown_mm: 3, stepover_pct: 40, tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 1 },
  max_endmill_ratio: 1 / 6, max_endmill_floor_mm: 6.35,
};
function settings(tabs: ToolplanConfig["tabs"]) {
  const st = toolplanSettings({ ...CFG, tabs });
  st._part_z_top = {};
  return st;
}
// EM1: feed 8, plunge 2.67 (makeEndmill).
const tool = makeEndmill(1, settings(CFG.tabs));
function layer(perim: number): PlanInputLayer {
  return {
    layer: "THROUGH_CUT", operation: "profile", part: "P01",
    start_depth: 0, cut_depth: 10,
    est: { perimeter_mm: perim, depth_mm: 10, loop_count: 1 },
  };
}
const L = layer(32);

describe("fractional tab count: tabsForLayer rounds, est prices the integer", () => {
  test("0.5 at length 0.02 rounds to 1 tab; est prices 3 verticals, not 2", () => {
    const frac = settings({ count: 0.5, enabled: true, length_mm: 0.02, thickness_mm: 1 });
    const guardOff = settings({ count: 0.5, enabled: true, length_mm: 0.01, thickness_mm: 1 });
    expect(tabsForLayer(L, frac)).toEqual({ count: 1, length_mm: 0.02, thickness_mm: 1 });
    // 1 placed tab, single contour: 2n+1 = 3 verticals over
    // the length-0.01 placed-0 diagonal bound (thick/feed).
    const delta = estProfile(L, tool, frac) - estProfile(L, tool, guardOff);
    expect(delta).toBeCloseTo(3 / 2.67 - 1 / 8, 9);
  });

  test("rounding is nearest after the perimeter tier cap; integers unchanged", () => {
    const cases: [number, number, number][] = [
      // [perim, configured, expected]
      [32, 0.4, 0], [32, 0.5, 1], [32, 1.5, 2], [32, 2.5, 2], // tier cap 2 first
      [100, 2.5, 3], [100, 3.5, 3], // tier cap 3 first
      [200, 3.5, 4], [200, 4, 4], [200, 2, 2], [32, 1, 1],
      [0, 0.5, 1], [0, 10000, 10000], // no perim: no tier cap, integer huge stands
    ];
    for (const [perim, count, want] of cases) {
      const st = settings({ count, enabled: true, length_mm: 5, thickness_mm: 1 });
      expect(tabsForLayer(layer(perim), st)!.count).toBe(want);
    }
  });

  test("hostile counts: negative / NaN -> 0 with the placed-0 bound priced; Infinity tier-caps", () => {
    for (const count of [-1, -0.5, NaN]) {
      const st = settings({ count, enabled: true, length_mm: 0.02, thickness_mm: 1 });
      const guardOff = settings({ count, enabled: true, length_mm: 0.01, thickness_mm: 1 });
      expect(tabsForLayer(L, st)!.count).toBe(0);
      // Placed 0 at both lengths: diagonal bound thick/feed
      // priced in both, delta 0 — never a NaN/short price.
      const delta = estProfile(L, tool, st) - estProfile(L, tool, guardOff);
      expect(Number.isFinite(delta)).toBe(true);
      expect(delta).toBeCloseTo(0, 9);
    }
    const inf = settings({ count: Infinity, enabled: true, length_mm: 5, thickness_mm: 1 });
    expect(tabsForLayer(L, inf)!.count).toBe(2); // tier cap, as integer huge
    const infNoPerim = settings({ count: Infinity, enabled: true, length_mm: 5, thickness_mm: 1 });
    expect(tabsForLayer(layer(0), infNoPerim)!.count).toBe(0); // non-finite never stored
  });

  test("0.4 rounds to 0: est prices only the placed-0 diagonal bound", () => {
    const frac = settings({ count: 0.4, enabled: true, length_mm: 0.02, thickness_mm: 1 });
    const guardOff = settings({ count: 0.4, enabled: true, length_mm: 0.01, thickness_mm: 1 });
    expect(tabsForLayer(L, frac)!.count).toBe(0);
    expect(estProfile(L, tool, frac) - estProfile(L, tool, guardOff)).toBeCloseTo(0, 9);
  });

  test("cross-shift: planner output fed back as config is idempotent, settings unmutated", () => {
    const st = settings({ count: 0.5, enabled: true, length_mm: 0.02, thickness_mm: 1 });
    const once = tabsForLayer(L, st)!;
    expect(st.tabs.count).toBe(0.5); // normalization does not rewrite the settings
    const stored = settings({ count: once.count, enabled: true, length_mm: once.length_mm, thickness_mm: once.thickness_mm });
    expect(tabsForLayer(L, stored)).toEqual(once);
    expect(estProfile(L, tool, stored)).toBe(estProfile(L, tool, st));
  });
});
