// estProfile bottom reposition charged for coincident
// contour starts the generator never repositions
// (tabbedreposition §4.4, v426tabbedcoincidentstart).
//
// Flown geometry (toolpaths.ts buildProfile bottom pass,
// tabbed and tab-less alike): each contour is repositioned
// from clearance (retract rapid + horizontal rapid + plunge
// feed) ONLY when the tool is not already at its start
// (dist(at, start) > 0.001). The descent ends at the last
// contour's start and each bottom traversal ends at its own
// start, so a bottom reposition is skipped exactly for the
// cyclic consecutive pairs whose contour starts coincide:
// pair (i-1, i) for i >= 1, plus the return pair
// (last, first). Generator probe (battery §0, depth 10,
// clearance z=15, EM3.175 plunge 5.29): duplicate 10 mm
// square holes and tangent nested circles (r10 c(0,0),
// r5 c(5,0), shared east point) fly ZERO bottom
// reposition plunges tabbed and tab-less, where distinct
// squares fly two 15 mm plunges. Later levels always
// reposition (unconditional rapids), so only the bottom
// reposition term moves.
//
// Estimator form: estProfile charged contours *
// ((gap+depth)/RAPID + (gap+depth)/plunge) regardless.
// Coincidence is provable from stored fields only when the
// cyclic pair's loops[] records carry equal start_mm AND
// equal finite offset_mm — the flown contour start is
// start_mm - wallOff*offset_mm (exitanchor), so equal
// pairs coincide at any wallOff. Equal starts with
// differing/absent/bogus offsets prove nothing (contour
// starts differ by wallOff*|dv|; old estimates carry no
// offset) and price as today. Near-coincident starts are
// not provable at 3 dp storage and price as today
// (residual). Guarded on contourPerim > 0: a degenerate
// through-cut the generator skips flies no contour whose
// start could coincide. Single contour has no reposition
// term and must not move. Bench census (battery §0): the
// only multi-contour bench profile layer is kookabus P02
// (stored est carries no loops[] at all), so the five-job
// delta is zero; the form is reachable on classifier-
// emitted duplicate/tangent wires and stored records
// carrying both fields.
//
// Each case is a delta against a matched control whose
// every other term is identical (same perimeters, tabs,
// tool; horizontal path+ret accounted exactly), so the
// reposition skip is the only term that moves. RED on base
// by exactly the named skip term, controls pass on both
// trees.
//
// Run: bun test lib/pipeline/profile_coincident_start.test.ts
import { describe, test, expect } from "bun:test";
import {
  estProfile,
  makeEndmill,
  toolplanSettings,
  RAPID_MM_S,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig, ThroughCutLoopRecord } from "../model/index.ts";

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
const stOff = settings({ count: 4, enabled: false, length_mm: 5, thickness_mm: 1 });
const stTabs = settings({ count: 4, enabled: true, length_mm: 5, thickness_mm: 1 });
// EM3.175: feed 15.88, plunge 5.29.
const tool = makeEndmill(3.175, stOff);

// Horizontal path/ret also price per level (level 0:
// APPROACH + path; later levels: ret + path) plus once in
// the bottom reposition, so a start-geometry delta carries
// ((levels+1) * dPath + levels * dRet) / RAPID (path also
// rides level 0) with the sign of
// case-minus-control. EM3.175 stepdown 1.587: tabbed levels
// = passes(10 - 1, 1.587) = 6, tab-less passes(10, 1.587) = 7.
const LEVELS_TABBED = 6;
const LEVELS_TABLESS = 7;
const horiz = (levels: number, dPath: number, dRet: number) =>
  ((levels + 1) * dPath + levels * dRet) / RAPID_MM_S;

// depth 10, no part z-top: gap = 5 (clearanceGapMm default).
const GAP_DEPTH = 15;
const SKIP = GAP_DEPTH / RAPID_MM_S + GAP_DEPTH / tool.plunge_mm_s;
// Composition (v426tabstartdrop, cohort C): a tabbed
// coincident return pair also flies the +1 tabThick drop
// at plunge rate (first atom outside a span in these
// fixtures), so tabbed deltas are horiz - skips*SKIP + DROP.
const DROP = 1 / tool.plunge_mm_s;

function rec(
  perim: number,
  start: [number, number],
  offset?: [number, number],
): ThroughCutLoopRecord {
  return {
    min_width_mm: 10,
    perimeter_mm: perim,
    start_mm: start,
    ...(offset !== undefined ? { offset_mm: offset } : {}),
  };
}

function layer(perim: number, contours: number, loops?: ThroughCutLoopRecord[]): PlanInputLayer {
  return {
    layer: "P01_THROUGH_CUT",
    operation: "profile",
    part: "P01",
    start_depth: 0,
    cut_depth: 10,
    est: {
      perimeter_mm: perim,
      depth_mm: 10,
      loop_count: contours,
      ...(loops !== undefined ? { loops } : {}),
    },
  };
}

// Two 40 mm-perimeter loops; control starts 30 mm apart
// (path = ret = 30), coincident starts equal (path = ret = 0).
const distinct = layer(80, 2, [rec(40, [0, 0], [1, 1]), rec(40, [30, 0], [1, 1])]);
const duplicate = layer(80, 2, [rec(40, [0, 0], [1, 1]), rec(40, [0, 0], [1, 1])]);

describe("coincident contour starts skip the bottom reposition", () => {
  test("duplicate loops, tabbed: both cyclic pairs skip", () => {
    const delta = estProfile(duplicate, tool, stTabs) - estProfile(distinct, tool, stTabs);
    expect(delta).toBeCloseTo(horiz(LEVELS_TABBED, -30, -30) - 2 * SKIP + DROP, 9);
  });

  test("duplicate loops, tab-less: both cyclic pairs skip", () => {
    const delta = estProfile(duplicate, tool, stOff) - estProfile(distinct, tool, stOff);
    expect(delta).toBeCloseTo(horiz(LEVELS_TABLESS, -30, -30) - 2 * SKIP, 9);
  });

  test("tangent circles (shared east point, unequal perimeters)", () => {
    const tangent = layer(94.248, 2, [rec(62.832, [10, 0], [1, 0]), rec(31.416, [10, 0], [1, 0])]);
    const control = layer(94.248, 2, [rec(62.832, [10, 0], [1, 0]), rec(31.416, [40, 0], [1, 0])]);
    const delta = estProfile(tangent, tool, stTabs) - estProfile(control, tool, stTabs);
    expect(delta).toBeCloseTo(horiz(LEVELS_TABBED, -30, -30) - 2 * SKIP + DROP, 9);
  });

  test("return pair only (starts A,B,A): one skip", () => {
    const aba = layer(120, 3, [rec(40, [0, 0], [1, 1]), rec(40, [30, 0], [1, 1]), rec(40, [0, 0], [1, 1])]);
    // Control A,B,D: path 60, ret 60. Case: path 60, ret 0.
    const abd = layer(120, 3, [rec(40, [0, 0], [1, 1]), rec(40, [30, 0], [1, 1]), rec(40, [60, 0], [1, 1])]);
    const delta = estProfile(aba, tool, stTabs) - estProfile(abd, tool, stTabs);
    expect(delta).toBeCloseTo(horiz(LEVELS_TABBED, 0, -60) - SKIP + DROP, 9);
  });

  test("all three coincident: every reposition skips", () => {
    const aaa = layer(120, 3, [rec(40, [0, 0], [1, 1]), rec(40, [0, 0], [1, 1]), rec(40, [0, 0], [1, 1])]);
    const abd = layer(120, 3, [rec(40, [0, 0], [1, 1]), rec(40, [30, 0], [1, 1]), rec(40, [60, 0], [1, 1])]);
    const delta = estProfile(aaa, tool, stTabs) - estProfile(abd, tool, stTabs);
    expect(delta).toBeCloseTo(horiz(LEVELS_TABBED, -60, -60) - 3 * SKIP + DROP, 9);
  });
});

describe("unprovable coincidence prices as today (controls)", () => {
  test("equal starts, differing offsets: no skip", () => {
    const diffOff = layer(80, 2, [rec(40, [0, 0], [1, 0]), rec(40, [0, 0], [-1, 0])]);
    const delta = estProfile(diffOff, tool, stTabs) - estProfile(distinct, tool, stTabs);
    expect(delta).toBeCloseTo(horiz(LEVELS_TABBED, -30, -30), 9);
  });

  test("equal starts, offsets absent (old estimate): no skip", () => {
    const old = layer(80, 2, [rec(40, [0, 0]), rec(40, [0, 0])]);
    const delta = estProfile(old, tool, stTabs) - estProfile(distinct, tool, stTabs);
    expect(delta).toBeCloseTo(horiz(LEVELS_TABBED, -30, -30), 9);
  });

  test("equal starts, one offset absent: no skip", () => {
    const half = layer(80, 2, [rec(40, [0, 0], [1, 1]), rec(40, [0, 0])]);
    const delta = estProfile(half, tool, stTabs) - estProfile(distinct, tool, stTabs);
    expect(delta).toBeCloseTo(horiz(LEVELS_TABBED, -30, -30), 9);
  });

  test("bogus non-finite offsets: no skip", () => {
    const bogus = layer(80, 2, [rec(40, [0, 0], [Infinity, 1]), rec(40, [0, 0], [Infinity, 1])]);
    const delta = estProfile(bogus, tool, stTabs) - estProfile(distinct, tool, stTabs);
    expect(delta).toBeCloseTo(horiz(LEVELS_TABBED, -30, -30), 9);
  });

  test("bogus stored offsets (null/string/wrong length): price as absent, never throw", () => {
    // Fix round (verifier §5): offset_mm: null crashed
    // estProfile ('null is not an object') where base priced
    // the record fine; a length-3 pair wrongly proved
    // coincidence. Every bogus form prices exactly as the
    // absent-offset record.
    const absent = layer(80, 2, [rec(40, [0, 0]), rec(40, [0, 0])]);
    const absentPrice = estProfile(absent, tool, stTabs);
    const bogusOffsets: unknown[] = [null, "ab", [1], [1, 1, 1], []];
    for (const off of bogusOffsets) {
      const both = layer(
        80,
        2,
        [rec(40, [0, 0]), rec(40, [0, 0])].map(
          (r) => ({ ...r, offset_mm: off }) as ThroughCutLoopRecord,
        ),
      );
      expect(estProfile(both, tool, stTabs)).toBeCloseTo(absentPrice, 9);
      const one = layer(80, 2, [
        { ...rec(40, [0, 0]), offset_mm: off } as ThroughCutLoopRecord,
        rec(40, [0, 0], [1, 1]),
      ]);
      expect(estProfile(one, tool, stTabs)).toBeCloseTo(absentPrice, 9);
    }
  });

  test("near-coincident starts (0.0005 mm apart): no skip", () => {
    const near = layer(80, 2, [rec(40, [0, 0], [1, 1]), rec(40, [0.0005, 0], [1, 1])]);
    const delta = estProfile(near, tool, stTabs) - estProfile(distinct, tool, stTabs);
    expect(delta).toBeCloseTo(horiz(LEVELS_TABBED, 0.0005 - 30, 0.0005 - 30), 9);
  });

  test("loops count mismatch: nominal stands, no skip", () => {
    const mismatch = layer(80, 2, [rec(40, [0, 0], [1, 1]), rec(40, [0, 0], [1, 1]), rec(40, [0, 0], [1, 1])]);
    const noLoops = layer(80, 2);
    expect(estProfile(mismatch, tool, stTabs)).toBeCloseTo(estProfile(noLoops, tool, stTabs), 9);
  });

  test("single contour: no reposition term to skip", () => {
    const single = layer(40, 1, [rec(40, [0, 0], [1, 1])]);
    const noLoops = layer(40, 1);
    // Pre-existing hasStarts form: later levels price ret+path
    // (= 0) instead of the nominal approach; no reposition
    // skip on top of it.
    const delta = estProfile(single, tool, stTabs) - estProfile(noLoops, tool, stTabs);
    expect(delta).toBeCloseTo(-((LEVELS_TABBED - 1) * 10) / RAPID_MM_S, 9);
  });

  test("degenerate contour (contourPerim <= 0): no skip", () => {
    // perim 4 over 2 loops: Steiner contour 4 - 2*pi*1.5875*2 < 0.
    const degen = layer(4, 2, [rec(2, [0, 0], [1, 1]), rec(2, [0, 0], [1, 1])]);
    const degenDistinct = layer(4, 2, [rec(2, [0, 0], [1, 1]), rec(2, [30, 0], [1, 1])]);
    const delta = estProfile(degen, tool, stTabs) - estProfile(degenDistinct, tool, stTabs);
    expect(delta).toBeCloseTo(horiz(LEVELS_TABBED, -30, -30), 9);
  });
});
