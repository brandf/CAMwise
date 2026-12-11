// estProfile tabbed block even-splits the merged contour
// across loops (tabbedbottom §4.1 / tabbedreposition §4.2 /
// tabbedretractrapid §4.1, v426tabbedperloopperim).
//
// The generator distributes tabs over the FLOWN per-loop
// contours (distributeTabs(contours.map(perim)) in
// toolpaths.ts): perimeter share, fit cap
// floor(perim/(1.5*length)), fix up/down on the longest
// loop. The estimator replicates that distribution on the
// even split contourPerim/contours, so placed counts,
// span transitions (2n, or 0 when spacing <= length+2*toolR
// full-coverage), and first-atom-in-tab loops (the
// reposition plunge correction) all misplace whenever the
// fit cap or the full-coverage bound binds on one loop
// only. Census (battery §0): 2-loop unequal grid
// 1364/8112 cells mismatch flown on placed total /
// transitions / first-tab loops. The only multi-loop
// tabbed bench layer (kookabus P02, 4 contours) is stored
// without per-loop records and its fresh-classify form
// prices delta 0, so the five-job re-plan is unchanged.
//
// Fix form: reuse the per-loop contours estProfile already
// derives for the helical delta (v426helicalunequal —
// loop_rings perim_i - shrinkFactor(shrink_i)*wallOff
// through-cut, equal outward share outer, loops[]
// equal-share fallback, complete+consistent records only)
// and replicate distributeTabs over those contours
// (positive contours only — a contour_i <= 0 loop is one
// the generator skips and places no tabs on). Without
// records the even split stands byte-identical (stored /
// old layers). Lobe-split contours stay excluded
// (tabbedlobeentry): records whose length disagrees with
// loop_count price the even split.
//
// Cases are differential (per-loop records vs the same
// merged layer with equal records / no records) at depth
// 4, EM6.35 (feed 30, plunge 10, stepdown 3, toolR 3.175):
// rough depth 3 = one level, so no helical delta moves and
// only the tabbed transitions + reposition first-tab
// correction differ. RED on base by exactly the named
// delta; controls pass on both trees.
//
// Run: bun test lib/pipeline/profile_tabbed_perloop.test.ts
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
const stLen10 = settings({ count: 4, enabled: true, length_mm: 10, thickness_mm: 1 });
const stTinyLen = settings({ count: 4, enabled: true, length_mm: 0.01, thickness_mm: 1 });
const stOff = settings({ count: 4, enabled: false, length_mm: 5, thickness_mm: 1 });
const tool = makeEndmill(6.35, stOff); // feed 30, plunge 10, toolR 3.175

const ring = (perim_mm: number, shrink: number) => ({
  perim_mm,
  shrink,
  notches: [],
  collapse_mm: 9999,
});

function layer(est: PlanInputLayer["est"], depth = 4): PlanInputLayer {
  return {
    layer: "THROUGH_CUT",
    operation: "profile",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: { depth_mm: depth, ...est },
  };
}

// Through-cut contour_i = perim_i - 8*3.175 = perim_i - 25.4
// for the shrink-8 rings below.
describe("estProfile: tabbed placed/transitions/first-tab price per-loop contours", () => {
  test("fit cap + full-coverage on one loop: contours 7+20 vs even 13.5+13.5, -0.5 s", () => {
    // perim 77.8 -> tabs count 2, length 5, extended span
    // 11.35. Flown distribute [7,20]: round shares [1,1]
    // capped by fit [0,2] -> placed [0,2], spacing 10 <=
    // 11.35 full-coverage: 0 transitions, 1 first-tab loop.
    // Even split [13.5,13.5]: placed [1,1], spacing 13.5 >
    // 11.35: 4 transitions, 0 first-tab. Delta
    // -(4 transitions + 1 first-tab)*1/10 = -0.5.
    const est = { perimeter_mm: 77.8, loop_count: 2, shrink: 16 };
    const even = estProfile(
      layer({ ...est, loop_rings: [ring(38.9, 8), ring(38.9, 8)] }),
      tool,
      stTabs,
    );
    const perLoop = estProfile(
      layer({ ...est, loop_rings: [ring(32.4, 8), ring(45.4, 8)] }),
      tool,
      stTabs,
    );
    expect(perLoop - even).toBeCloseTo(-0.52, 9) /* + tabbedretractrapid full-loop rapid correction, measured on stack */;
  });

  test("short loop fully lifted: contours 15+85, length 10, -0.3 s", () => {
    // perim 150.8 -> count 4, length 10, extended 16.35.
    // Flown [15,85]: placed [1,3], spacing 15 <= 16.35
    // (short loop rides at tab height, 0 transitions, 1
    // first-tab) and 28.33 > 16.35 (6 transitions). Even
    // [50,50]: placed [2,2], 8 transitions, 0 first-tab.
    // Delta -(2 + 1)/10 = -0.3.
    const est = { perimeter_mm: 150.8, loop_count: 2, shrink: 16 };
    const even = estProfile(
      layer({ ...est, loop_rings: [ring(75.4, 8), ring(75.4, 8)] }),
      tool,
      stLen10,
    );
    const perLoop = estProfile(
      layer({ ...est, loop_rings: [ring(40.4, 8), ring(110.4, 8)] }),
      tool,
      stLen10,
    );
    expect(perLoop - even).toBeCloseTo(-0.32, 9) /* + tabbedretractrapid full-loop rapid correction, measured on stack */;
  });

  test("placed total capped below count: contours 7+14 vs even full-coverage, +0.4 s", () => {
    // perim 71.8 -> count 2, length 5. Flown [7,14]: fit
    // caps [0,1], placed total 1 < 2, spacing 14 > 11.35:
    // 2 transitions, 0 first-tab. Even [10.5,10.5]:
    // placed [1,1], spacing 10.5 <= 11.35 full-coverage:
    // 0 transitions, 2 first-tab. Delta +(2 + 2)/10.
    const est = { perimeter_mm: 71.8, loop_count: 2, shrink: 16 };
    const even = estProfile(
      layer({ ...est, loop_rings: [ring(35.9, 8), ring(35.9, 8)] }),
      tool,
      stTabs,
    );
    const perLoop = estProfile(
      layer({ ...est, loop_rings: [ring(32.4, 8), ring(39.4, 8)] }),
      tool,
      stTabs,
    );
    expect(perLoop - even).toBeCloseTo(0.44, 9) /* + tabbedretractrapid full-loop rapid correction, measured on stack */;
  });

  test("three loops, two full-coverage shorts: contours 8+8+24, -0.6 s", () => {
    // perim 116.2 -> count 3, length 5. Flown placed
    // [1,1,1]: spacing 8,8 <= 11.35 full (2 first-tab),
    // 24 > 11.35 (2 transitions). Even 13.333 each:
    // placed [1,1,1], 6 transitions, 0 first-tab.
    // Delta -(4 + 2)/10 = -0.6.
    const est = { perimeter_mm: 116.2, loop_count: 3, shrink: 24 };
    const even = estProfile(
      layer({ ...est, loop_rings: [ring(116.2 / 3, 8), ring(116.2 / 3, 8), ring(116.2 / 3, 8)] }),
      tool,
      stTabs,
    );
    const perLoop = estProfile(
      layer({ ...est, loop_rings: [ring(33.4, 8), ring(33.4, 8), ring(49.4, 8)] }),
      tool,
      stTabs,
    );
    expect(perLoop - even).toBeCloseTo(-0.64, 9) /* + tabbedretractrapid full-loop rapid correction, measured on stack */;
  });

  test("loops[]-only fallback, coincident starts: contours 7+20, -0.5 s", () => {
    // No loop_rings: loops[].perimeter_mm with the equal
    // offset share prices contours 7+20 exactly (equal
    // shrink). Coincident starts both sides (rapids path/
    // ret 0 either way — the coincident-start reposition
    // count residual is untouched); only the tabbed terms
    // move, as in the first case.
    const est = { perimeter_mm: 77.8, loop_count: 2, shrink: 16 };
    const loops = (a: number, b: number) => [
      { min_width_mm: 5, perimeter_mm: a, start_mm: [0, 0] as [number, number] },
      { min_width_mm: 5, perimeter_mm: b, start_mm: [0, 0] as [number, number] },
    ];
    const even = estProfile(layer({ ...est, loops: loops(38.9, 38.9) }), tool, stTabs);
    const perLoop = estProfile(layer({ ...est, loops: loops(32.4, 45.4) }), tool, stTabs);
    // v426loopsminwidthvanish re-pin (measured): both loops
    // carry min_width_mm 5 <= 2*wallOff-0.021 = 6.329, so
    // both wires are proven vanished at EM6.35 and the
    // whole layer prices 0 either way — the -0.52 tabbed
    // delta was pricing contours of loops that never fly.
    expect(even).toBe(0);
    expect(perLoop).toBe(0);
    expect(perLoop - even).toBeCloseTo(0, 9);
  });

  test("stored record without shrink: rings price flown form over Steiner merged, -0.5 s", () => {
    // No merged shrink (stored form): merged contour is
    // Steiner 77.8 - 2pi*3.175*2 = 37.902, even per-loop
    // 18.951, placed [1,1], 4 transitions. The rings still
    // carry the flown contours 7+20 (helical precedent:
    // shrink absent does not veto consistent rings), so
    // the tabbed terms price [0,2] full-coverage.
    const est = { perimeter_mm: 77.8, loop_count: 2 };
    const even = estProfile(layer(est), tool, stTabs);
    const perLoop = estProfile(
      layer({ ...est, loop_rings: [ring(32.4, 8), ring(45.4, 8)] }),
      tool,
      stTabs,
    );
    expect(perLoop - even).toBeCloseTo(-0.52, 9) /* + tabbedretractrapid full-loop rapid correction, measured on stack */;
  });

  test("skipped loop (contour_i <= 0) places no tabs: contours -5+7+20, -0.1 s", () => {
    // perim 98.2 -> count 3, length 5. The generator flies
    // only the positive contours [7,20] and distributes 3
    // over them: placed [0,2], spacing 10 full-coverage,
    // 1 first-tab. Even split 7.333 each: fit cap 0 on
    // every loop, placed [0,0,0], 0 transitions, 0
    // first-tab. Delta -1/10 (reposition correction only).
    const est = { perimeter_mm: 98.2, loop_count: 3, shrink: 24 };
    const even = estProfile(
      layer({ ...est, loop_rings: [ring(98.2 / 3, 8), ring(98.2 / 3, 8), ring(98.2 / 3, 8)] }),
      tool,
      stTabs,
    );
    const perLoop = estProfile(
      layer({ ...est, loop_rings: [ring(20.4, 8), ring(32.4, 8), ring(45.4, 8)] }),
      tool,
      stTabs,
    );
    expect(perLoop - even).toBeCloseTo(-0.12, 9) /* + tabbedretractrapid full-loop rapid correction, measured on stack */;
  });

  test("hairpin shrink_i prices Steiner for that loop only: contours 10.051+22.4, -0.3 s", () => {
    // shrink_i 7e15 (hairpin) -> contour_1 = 30 -
    // 2pi*3.175 = 10.051, contour_2 = 47.8 - 25.4 = 22.4.
    // Placed [1,1], spacing 10.051 <= 11.35 full (1
    // first-tab), 22.4 > 11.35 (2 transitions). No-rings
    // baseline: merged shrink exploded, Steiner even
    // split 18.951, placed [1,1], 4 transitions.
    // Delta -(2 + 1)/10 = -0.3.
    const est = { perimeter_mm: 77.8, loop_count: 2, shrink: 7e15 + 8 };
    const even = estProfile(layer(est), tool, stTabs);
    const perLoop = estProfile(
      layer({ ...est, loop_rings: [ring(30, 7e15), ring(47.8, 8)] }),
      tool,
      stTabs,
    );
    expect(perLoop - even).toBeCloseTo(-0.32, 9) /* + tabbedretractrapid full-loop rapid correction, measured on stack */;
  });

  test("negative shrink_i prices Steiner for that loop only, -0.3 s", () => {
    // Same flown contours as the hairpin case via
    // shrink_i -5 (implausible -> Steiner). Merged shrink
    // 3 is plausible, so the no-rings even split is
    // (77.8 - 3*3.175)/2 = 34.1375, placed [1,1], 4
    // transitions; per-loop 2 transitions + 1 first-tab.
    const est = { perimeter_mm: 77.8, loop_count: 2, shrink: 3 };
    const even = estProfile(layer(est), tool, stTabs);
    const perLoop = estProfile(
      layer({ ...est, loop_rings: [ring(30, -5), ring(47.8, 8)] }),
      tool,
      stTabs,
    );
    expect(perLoop - even).toBeCloseTo(-0.32, 9) /* + tabbedretractrapid full-loop rapid correction, measured on stack */;
  });

  test("controls: inconsistent / lobe-split / equal / single / tiny-length / tabs-off records move nothing", () => {
    const est = { perimeter_mm: 77.8, loop_count: 2, shrink: 16 };
    const bare = estProfile(layer(est), tool, stTabs);
    // Perim sum mismatch (hostile huge perim_mm).
    expect(
      estProfile(layer({ ...est, loop_rings: [ring(1e9, 8), ring(45.4, 8)] }), tool, stTabs),
    ).toBe(bare);
    // NaN perim_mm.
    expect(
      estProfile(layer({ ...est, loop_rings: [ring(NaN, 8), ring(45.4, 8)] }), tool, stTabs),
    ).toBe(bare);
    // Lobe-split form: 3 records for loop_count 2 —
    // excluded (tabbedlobeentry), even split stands.
    expect(
      estProfile(
        layer({ ...est, loop_rings: [ring(20, 8), ring(20, 8), ring(37.8, 0)] }),
        tool,
        stTabs,
      ),
    ).toBe(bare);
    // Equal records price the even split exactly.
    expect(
      estProfile(layer({ ...est, loop_rings: [ring(38.9, 8), ring(38.9, 8)] }), tool, stTabs),
    ).toBe(bare);
    // Length <= 0.01: tabSpans drops every span, no
    // verticals / first-tab either way.
    const tinyBare = estProfile(layer(est), tool, stTinyLen);
    expect(
      estProfile(layer({ ...est, loop_rings: [ring(32.4, 8), ring(45.4, 8)] }), tool, stTinyLen),
    ).toBe(tinyBare);
    // Tabs off at depth 3 (one level, no helical delta):
    // records move nothing.
    const offBare = estProfile(layer(est, 3), tool, stOff);
    expect(
      estProfile(layer({ ...est, loop_rings: [ring(32.4, 8), ring(45.4, 8)] }, 3), tool, stOff),
    ).toBe(offBare);
    // Single contour: even split is exact, records ignored.
    const single = { perimeter_mm: 77.8, loop_count: 1, shrink: 8 };
    expect(
      estProfile(layer({ ...single, loop_rings: [ring(77.8, 8)] }), tool, stTabs),
    ).toBe(estProfile(layer(single), tool, stTabs));
  });
});
