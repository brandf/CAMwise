// Degenerate-loop adjacency in the bottom-reposition
// coincident skip (coincidentfullalign §4.2,
// v426degenerateadjacency).
//
// A per-loop contour_i <= 0 loop is generator-skipped:
// tab distribution already filters it from the perim list
// and the helical term prices it no length. But the
// coincident-start skip still read WIRE-space cyclic pairs
// (loops[i-1], loops[i]), so the flown cyclic adjacency —
// neighbours of the degenerate loop becoming consecutive,
// the return pair closing over it — was miscounted both
// ways: a coincident neighbour pair across the degenerate
// loop skipped in the generator but priced a reposition
// (over-price, one SKIP per missed pair), and a coincident
// pair naming the degenerate loop itself priced a skip no
// flown contour makes (phantom, under-price one SKIP).
//
// Generator probe (battery §0): tangent nested circles
// (r10 c(20,20), r5 c(25,20), shared east point) plus a
// 1.25 mm square vanishing at EM6.35 fly bottom step
// 19 moves / plunge-feed 25 mm vs 24 moves / 54 mm with
// the small circle shifted distinct — both bottom
// repositions skip across the vanishing loop, tabbed.
// Assembly reorders the vanishing loop last, so the
// between form is the same flown adjacency.
//
// Census (EM6.35 feed30 plunge10, depth10 gap5, tabs
// count2 length5 thickness1; SKIP = 15/50 + 15/10 = 1.800;
// tabbed levels 3, horiz delta ((levels+1)*dPath +
// levels*dRet)/RAPID): loops 40/40/5 have loopContours
// 20.05/20.05/-14.95 (Steiner share -19.95), placed tabs
// [1,1] over the survivors, no full-coverage loop, so
// only the skip term moves against distinct-start
// controls. Base deltas: end-degenerate coincident
// neighbours -6.000 (horiz -4.200, one wire skip; flown
// two skips, correct -7.800); degenerate between
// coincident neighbours (4 loops) -3.600 horiz only
// (correct -5.400; tab-less -4.800 -> -6.600); phantom
// pair naming the degenerate loop -6.600 (correct
// -4.800 horiz only); single survivor 0.000 vs the
// absent-offset same-starts control (correct -1.800, the
// cyclic self-pair skips — the descent ends at its
// start); loop_rings form -6.000 -> -7.800;
// degenerate run between neighbours -3.000 -> -4.800;
// all-coincident with degenerate third -13.800 (three
// wire skips, flown two, correct -12.000). The degenerate
// loop's own reposition count (flown == contours) is
// profilepartialvanish/splitvanishflown composition, not
// this slice; split/vanish loop_outlines adjacency is
// lobestartskip's derived-start form. Bench census:
// kookabus P02 is the only multi-contour bench profile
// and no stored profile layer carries loops[] /
// loop_rings / loop_outlines — five-job delta zero.
//
// Run: bun test lib/pipeline/profile_degenerate_adjacency.test.ts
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
  standard_endmills_in: [0.25],
  standard_endmills_mm: [1],
  stepdown_mm: 3,
  stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 2, enabled: true, length_mm: 5, thickness_mm: 1 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
function settings(tabs: ToolplanConfig["tabs"]) {
  const st = toolplanSettings({ ...CFG, tabs });
  st._part_z_top = {};
  return st;
}
const stTabs = settings(CFG.tabs);
const stOff = settings({ ...CFG.tabs, enabled: false });
const tool = makeEndmill(6.35, stTabs); // feed 30 plunge 10
const SKIP = 15 / RAPID_MM_S + 15 / tool.plunge_mm_s; // 1.800

function rec(
  perim: number,
  start: [number, number],
  offset?: [number, number],
): ThroughCutLoopRecord {
  return {
    min_width_mm: 5,
    perimeter_mm: perim,
    start_mm: start,
    ...(offset !== undefined ? { offset_mm: offset } : {}),
  };
}
function layer(
  perim: number,
  loops: ThroughCutLoopRecord[],
  extra: Record<string, unknown> = {},
  name = "P01_THROUGH_CUT",
): PlanInputLayer {
  return {
    layer: name,
    operation: "profile",
    part: "P01",
    start_depth: 0,
    cut_depth: 10,
    est: { perimeter_mm: perim, depth_mm: 10, loop_count: loops.length, loops, ...extra },
  } as PlanInputLayer;
}

// End-degenerate: coincident survivors, degenerate third.
const endCase = layer(85, [rec(40, [0, 0], [1, 1]), rec(40, [0, 0], [1, 1]), rec(5, [30, 0], [1, 1])]);
const endCtrl = layer(85, [rec(40, [0, 0], [1, 1]), rec(40, [30, 0], [1, 1]), rec(5, [60, 0], [1, 1])]);
// Degenerate between coincident neighbours (loops 1 and 3).
const betweenCase = layer(125, [
  rec(40, [0, 0], [1, 1]), rec(40, [30, 0], [1, 1]), rec(5, [60, 0], [1, 1]), rec(40, [30, 0], [1, 1]),
]);
const betweenCtrl = layer(125, [
  rec(40, [0, 0], [1, 1]), rec(40, [30, 0], [1, 1]), rec(5, [60, 0], [1, 1]), rec(40, [90, 0], [1, 1]),
]);

describe("flown adjacency across a degenerate loop skips", () => {
  test("end-degenerate, coincident survivors: both flown pairs skip", () => {
    expect(estProfile(endCase, tool, stTabs) - estProfile(endCtrl, tool, stTabs))
      .toBeCloseTo(-4.2 - 2 * SKIP, 9);
  });

  test("degenerate between coincident neighbours: neighbour pair skips", () => {
    expect(estProfile(betweenCase, tool, stTabs) - estProfile(betweenCtrl, tool, stTabs))
      .toBeCloseTo(-3.6 - SKIP, 9);
  });

  test("degenerate between neighbours, tab-less: same skip", () => {
    // Tab-less levels 4: horiz (5*0 + 4*(-60))/50 = -4.800.
    expect(estProfile(betweenCase, tool, stOff) - estProfile(betweenCtrl, tool, stOff))
      .toBeCloseTo(-4.8 - SKIP, 9);
  });

  test("phantom pair naming the degenerate loop prices no skip", () => {
    const phantom = layer(85, [rec(40, [0, 0], [1, 1]), rec(5, [0, 0], [1, 1]), rec(40, [30, 0], [1, 1])]);
    const ctrl = layer(85, [rec(40, [0, 0], [1, 1]), rec(5, [60, 0], [1, 1]), rec(40, [30, 0], [1, 1])]);
    expect(estProfile(phantom, tool, stTabs) - estProfile(ctrl, tool, stTabs))
      .toBeCloseTo(-4.8, 9);
  });

  test("single survivor: cyclic self-pair skips", () => {
    // Same starts, offsets absent in the control: horiz
    // identical, only the self-pair skip moves. (A
    // distinct-start control also has one survivor and
    // self-skips too, so it cannot isolate the term.)
    const single = layer(45, [rec(40, [0, 0], [1, 1]), rec(5, [30, 0], [1, 1])]);
    const ctrl = layer(45, [rec(40, [0, 0]), rec(5, [30, 0])]);
    expect(estProfile(single, tool, stTabs) - estProfile(ctrl, tool, stTabs))
      .toBeCloseTo(-SKIP, 9);
  });

  test("loop_rings degenerate form: same adjacency", () => {
    const rings = [
      { perim_mm: 40, shrink: 8, notches: [], collapse_mm: 5 },
      { perim_mm: 40, shrink: 8, notches: [], collapse_mm: 5 },
      { perim_mm: 5, shrink: 8, notches: [], collapse_mm: 0.6 },
    ];
    const extra = { shrink: 24, loop_rings: rings };
    const a = layer(85, [rec(40, [0, 0], [1, 1]), rec(40, [0, 0], [1, 1]), rec(5, [30, 0], [1, 1])], extra);
    const b = layer(85, [rec(40, [0, 0], [1, 1]), rec(40, [30, 0], [1, 1]), rec(5, [60, 0], [1, 1])], extra);
    expect(estProfile(a, tool, stTabs) - estProfile(b, tool, stTabs))
      .toBeCloseTo(-4.1 - 2 * SKIP, 9);
  });

  test("degenerate run between neighbours: neighbour pair skips", () => {
    const run = layer(130, [
      rec(40, [0, 0], [1, 1]), rec(40, [30, 0], [1, 1]), rec(5, [60, 0], [1, 1]),
      rec(5, [90, 0], [1, 1]), rec(40, [30, 0], [1, 1]),
    ]);
    const ctrl = layer(130, [
      rec(40, [0, 0], [1, 1]), rec(40, [30, 0], [1, 1]), rec(5, [60, 0], [1, 1]),
      rec(5, [90, 0], [1, 1]), rec(40, [120, 0], [1, 1]),
    ]);
    expect(estProfile(run, tool, stTabs) - estProfile(ctrl, tool, stTabs))
      .toBeCloseTo(-3.0 - SKIP, 9);
  });

  test("all coincident, degenerate third: two flown skips, not three wire", () => {
    const all = layer(85, [rec(40, [0, 0], [1, 1]), rec(40, [0, 0], [1, 1]), rec(5, [0, 0], [1, 1])]);
    expect(estProfile(all, tool, stTabs) - estProfile(endCtrl, tool, stTabs))
      .toBeCloseTo(-8.4 - 2 * SKIP, 9);
  });
});

describe("unprovable / non-degenerate forms price as today (controls)", () => {
  test("aligned coincident pair, no degenerate loop: unchanged", () => {
    // min_width 10: rec's 5 is under 2*wallOff, so the
    // all-vanish proof (profilevanishbundle) prices both
    // forms 0 — the coincident control needs survivors.
    const wide = (r: ThroughCutLoopRecord) => ({ ...r, min_width_mm: 10 });
    const a = layer(80, [wide(rec(40, [0, 0], [1, 1])), wide(rec(40, [0, 0], [1, 1]))]);
    const b = layer(80, [wide(rec(40, [0, 0], [1, 1])), wide(rec(40, [30, 0], [1, 1]))]);
    expect(estProfile(a, tool, stTabs) - estProfile(b, tool, stTabs))
      .toBeCloseTo(-4.1 - 2 * SKIP, 9);
  });

  test("degenerate loop, neighbours distinct: horiz only", () => {
    const a = layer(85, [rec(40, [0, 0], [1, 1]), rec(5, [30, 0], [1, 1]), rec(40, [60, 0], [1, 1])]);
    const b = layer(85, [rec(40, [0, 0], [1, 1]), rec(5, [30, 0], [1, 1]), rec(40, [90, 0], [1, 1])]);
    expect(estProfile(a, tool, stTabs) - estProfile(b, tool, stTabs))
      .toBeCloseTo(-4.2, 9);
  });

  test("absent offsets across degenerate loop: no skip invented", () => {
    const a = layer(125, [rec(40, [0, 0]), rec(40, [30, 0]), rec(5, [60, 0]), rec(40, [30, 0])]);
    const b = layer(125, [rec(40, [0, 0]), rec(40, [30, 0]), rec(5, [60, 0]), rec(40, [90, 0])]);
    expect(estProfile(a, tool, stTabs) - estProfile(b, tool, stTabs))
      .toBeCloseTo(-3.6, 9);
  });

  test("differing offsets across degenerate loop: no skip", () => {
    const a = layer(125, [
      rec(40, [0, 0], [1, 1]), rec(40, [30, 0], [1, 0]), rec(5, [60, 0], [1, 1]), rec(40, [30, 0], [-1, 0]),
    ]);
    expect(estProfile(a, tool, stTabs) - estProfile(betweenCtrl, tool, stTabs))
      .toBeCloseTo(-3.6, 9);
  });

  test("outer profile: wire adjacency stands, no degenerate skip", () => {
    const a = layer(85, [rec(40, [0, 0], [1, 1]), rec(40, [0, 0], [1, 1]), rec(5, [30, 0], [1, 1])], {}, "P01_PROFILE");
    const b = layer(85, [rec(40, [0, 0], [1, 1]), rec(40, [30, 0], [1, 1]), rec(5, [60, 0], [1, 1])], {}, "P01_PROFILE");
    expect(estProfile(a, tool, stTabs) - estProfile(b, tool, stTabs))
      .toBeCloseTo(-4.2 - SKIP, 9);
  });

  test("cross-shift small tool: degenerate contour survives, wire adjacency", () => {
    // EM1.5875 wallOff 0.794: loopContours 35.01x3 / 0.01,
    // every loop flies, neighbours are not wire-adjacent.
    // Levels passes(9, 0.794) = 12, horiz (13*0 + 12*(-60))/50.
    const small = makeEndmill(1.5875, stTabs);
    expect(estProfile(betweenCase, small, stTabs) - estProfile(betweenCtrl, small, stTabs))
      .toBeCloseTo(-14.4, 9);
  });

  test("repeat plan byte-identical (cross-shift)", () => {
    expect(estProfile(betweenCase, tool, stTabs)).toBe(estProfile(betweenCase, tool, stTabs));
    expect(estProfile(endCase, tool, stOff)).toBe(estProfile(endCase, tool, stOff));
  });

  test("hostile offsets on the neighbour pair: horiz only, finite", () => {
    for (const off of [null, "ab", [1], [1, 1, 1], [NaN, 1], [Infinity, 1], 42] as unknown[]) {
      const a = layer(125, [
        rec(40, [0, 0], [1, 1]),
        { ...rec(40, [30, 0]), offset_mm: off } as ThroughCutLoopRecord,
        rec(5, [60, 0], [1, 1]),
        { ...rec(40, [30, 0]), offset_mm: off } as ThroughCutLoopRecord,
      ]);
      const price = estProfile(a, tool, stTabs);
      expect(Number.isFinite(price)).toBe(true);
      expect(price - estProfile(betweenCtrl, tool, stTabs)).toBeCloseTo(-3.6, 9);
    }
  });

  test("hostile starts: nominal approaches, bounded finite, no throw", () => {
    // A record with no usable start prices nominal
    // approaches; a bogus start must price the same,
    // never NaN/throw.
    const noStart = layer(125, [
      rec(40, [0, 0], [1, 1]),
      { ...rec(40, [30, 0], [1, 1]), start_mm: undefined } as unknown as ThroughCutLoopRecord,
      rec(5, [60, 0], [1, 1]),
      { ...rec(40, [30, 0], [1, 1]), start_mm: undefined } as unknown as ThroughCutLoopRecord,
    ]);
    const barePrice = estProfile(noStart, tool, stTabs);
    for (const s of [[NaN, 0], null, "ab", [0], [Infinity, 0], 42, [1e308, 0]] as unknown[]) {
      const a = layer(125, [
        rec(40, [0, 0], [1, 1]),
        { ...rec(40, [30, 0], [1, 1]), start_mm: s } as ThroughCutLoopRecord,
        rec(5, [60, 0], [1, 1]),
        { ...rec(40, [30, 0], [1, 1]), start_mm: s } as ThroughCutLoopRecord,
      ]);
      const price = estProfile(a, tool, stTabs);
      expect(Number.isFinite(price)).toBe(true);
      expect(price).toBeCloseTo(barePrice, 9);
    }
  });
});
