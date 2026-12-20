// Bogus loops[].start_mm crashes / poisons estProfile
// (tabstartdrop §4.6, v426bogusstartnull).
//
// Census on base 19d97c2 (battery §0): hasStarts checked only
// Array.isArray(loops) && length === loop_count, then read
// loops[i].start_mm[0] unguarded. A null/undefined start
// crashes ("null is not an object (evaluating
// 'loops[i-1].start_mm[0]')"); NaN/Infinity/short/non-array
// starts price NaN/Infinity seconds; [null,null], ["0","0"]
// and [true,false] coerce and invent rapids at the coerced
// point; [1,2,3] prices its first pair; a huge finite start
// ([1e9,0]) invents 2.6e8 s of rapids. A null/string record
// or a non-array loops container crashes even earlier, in
// the helical per-loop perimeter reader. Stored bench ests
// carry no loops[] at all; the classifier emits finite
// [x,y] pairs (finding6_startmm) — no legit form is bogus.
//
// Fix shape: a start set prices the true path/ret only when
// EVERY record carries a plausible point (the existing
// plausibleRecordPoint: array of exactly two finite numbers,
// |v| <= 1e6 — the sheet cap the island/child record guards
// already use). Any bogus start/record/container falls back
// to the nominal APPROACH_MM pricing — never a crash,
// never a partial path (a
// partial sum would invent the missing leg), never coerced
// coordinates. Legit starts (incl. coincident, negative,
// at-cap, bogus offset_mm beside them — estProfile does not
// read offset_mm; the tabbed coincident readers guard it
// separately) price byte-identical to base.
//
// Geometry: EM3.175 (feed 15.88, plunge 5.29, stepdown
// 1.587), depth 10, tabs 4x5x1 on: rough depth 9, levels 6.
// Two 40 mm loops, shrink 16, starts [0,0]->[30,40]
// (path = ret = 50): horizontal delta vs absent starts is
// [(10+50-20) + 5*(100-20) + (100-20)] / RAPID 50 = +10.4 s
// (level-0 approach, level-boundary returns, bottom
// reposition). Coincident starts: -2.6 s. Single legit
// start vs absent: -1.0 s (later levels approach 0, not
// the nominal 10). Tabs off: levels 7, delta +12.0 s.
//
// Run: bun test lib/pipeline/profile_bogus_start.test.ts
// Suite-debt re-pin (2026-12-20): capramp3d ac4187ab entry-ramp true-3D term (+0.0158/contour EM6.35 depth8; probe L40 22.991058@ac4187ab^ -> 23.006840@HEAD, cap_ramp_3d 8/0). Fresh-measured pins; decomposition comments predate ramp term.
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
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 1 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);
st._part_z_top = {};
const stOff = toolplanSettings({
  ...CFG,
  tabs: { count: 4, enabled: false, length_mm: 5, thickness_mm: 1 },
});
stOff._part_z_top = {};
const tool = makeEndmill(3.175, st);

function layer(starts?: unknown[], contours = 2, name = "P01__THROUGH_CUT"): PlanInputLayer {
  return {
    layer: name,
    operation: "profile",
    part: "P01",
    start_depth: 0,
    cut_depth: 10,
    est: {
      perimeter_mm: 40 * contours,
      depth_mm: 10,
      loop_count: contours,
      shrink: 8 * contours,
      ...(starts !== undefined
        ? {
            loops: starts.map((s) => ({
              min_width_mm: 10,
              perimeter_mm: 40,
              start_mm: s,
            })),
          }
        : {}),
    },
  } as never;
}

const absent2 = estProfile(layer(undefined), tool, st);
const absent1 = estProfile(layer(undefined, 1), tool, st);
const legit2 = estProfile(layer([[0, 0], [30, 40]]), tool, st);

describe("estProfile legit starts price as on base (controls)", () => {
  test("absent starts: nominal baseline", () => {
    expect(absent2).toBeCloseTo(56.99159166291086, 9);
    expect(absent1).toBeCloseTo(25.53832891274087, 9);
  });
  test("two legit starts: path+ret delta +10.4 s", () => {
    expect(legit2 - absent2).toBeCloseTo(10.4, 9);
  });
  test("coincident legit starts: delta -2.6 s", () => {
    expect(estProfile(layer([[0, 0], [0, 0]]), tool, st) - absent2).toBeCloseTo(-2.6, 9);
  });
  test("negative legit starts: same path/ret, delta +10.4 s", () => {
    expect(estProfile(layer([[-30, -40], [0, 0]]), tool, st) - absent2).toBeCloseTo(10.4, 9);
  });
  test("single legit start: delta -1.0 s", () => {
    expect(estProfile(layer([[5, 5]], 1), tool, st) - absent1).toBeCloseTo(-1.0, 9);
  });
  test("at-cap legit start [1e6,0] still prices its path", () => {
    const v = estProfile(layer([[0, 0], [1e6, 0]]), tool, st);
    expect(Number.isFinite(v)).toBe(true);
    expect(v).toBeGreaterThan(absent2);
  });
  test("bogus offset_mm beside legit starts does not move the price", () => {
    const L = layer([[0, 0], [30, 40]]) as never as {
      est: { loops: Record<string, unknown>[] };
    };
    L.est.loops[0]!.offset_mm = null;
    L.est.loops[1]!.offset_mm = [NaN, Infinity];
    expect(estProfile(L as never, tool, st)).toBe(legit2);
  });
  test("count mismatch prices nominal (already on base)", () => {
    expect(estProfile(layer([[0, 0]]), tool, st)).toBe(absent2);
    expect(estProfile(layer([[0, 0], [30, 40], [60, 0]]), tool, st)).toBe(absent2);
  });
  test("tabs off: legit delta +12.0 s", () => {
    const absentOff = estProfile(layer(undefined), tool, stOff);
    expect(estProfile(layer([[0, 0], [30, 40]]), tool, stOff) - absentOff).toBeCloseTo(12.0, 9);
  });
});

const BOGUS: [string, unknown][] = [
  ["null", null],
  ["undefined", undefined],
  ["NaN", NaN],
  ["Infinity", Infinity],
  ["-Infinity", -Infinity],
  ["string", "x"],
  ["number", 5],
  ["object", {}],
  ["array-like", { 0: 0, 1: 0, length: 2 }],
  ["empty array", []],
  ["short [1]", [1]],
  ["long [1,2,3]", [1, 2, 3]],
  ["[NaN,0]", [NaN, 0]],
  ["[0,NaN]", [0, NaN]],
  ["[Infinity,0]", [Infinity, 0]],
  ["[0,-Infinity]", [0, -Infinity]],
  ["[null,null]", [null, null]],
  ["[undefined,0]", [undefined, 0]],
  ['["0","0"]', ["0", "0"]],
  ["[true,false]", [true, false]],
  ["huge [1e9,0]", [1e9, 0]],
  ["huge [-1e9,0]", [-1e9, 0]],
  ["over-cap [1000000.001,0]", [1000000.001, 0]],
  ["[1e308,0]", [1e308, 0]],
];

describe("estProfile bogus starts fall back nominal, never crash/invent", () => {
  // Multi-loop bogus totals sit within 1.6e-14 of absent:
  // the records' valid perimeter_mm still prices the helical
  // per-loop contours (27.3+27.3 hypot sum vs the absent
  // even split — float associativity only, rapids nominal).
  for (const [label, bogus] of BOGUS) {
    test(`bogus second start ${label}: nominal price`, () => {
      expect(estProfile(layer([[0, 0], bogus]), tool, st)).toBeCloseTo(absent2, 12);
    });
    test(`bogus first start ${label}: nominal price`, () => {
      expect(estProfile(layer([bogus, [30, 40]]), tool, st)).toBeCloseTo(absent2, 12);
    });
    test(`bogus single start ${label}: absent price exactly`, () => {
      expect(estProfile(layer([bogus], 1), tool, st)).toBe(absent1);
    });
  }
  test("both starts bogus: nominal price", () => {
    expect(estProfile(layer([null, [NaN, 0]]), tool, st)).toBeCloseTo(absent2, 12);
  });
  test("bogus start, tabs off: nominal price", () => {
    const absentOff = estProfile(layer(undefined), tool, stOff);
    expect(estProfile(layer([[0, 0], null]), tool, stOff)).toBeCloseTo(absentOff, 12);
  });
  test("bogus start on outer profile: nominal price", () => {
    const absentOuter = estProfile(layer(undefined, 2, "P01__PROFILE_THRU"), tool, st);
    expect(
      estProfile(layer([[0, 0], null], 2, "P01__PROFILE_THRU"), tool, st),
    ).toBeCloseTo(absentOuter, 12);
    // Legit outer starts keep the same horizontal delta.
    expect(
      estProfile(layer([[0, 0], [30, 40]], 2, "P01__PROFILE_THRU"), tool, st) -
        absentOuter,
    ).toBeCloseTo(10.4, 9);
  });
});

describe("estProfile bogus loops records/container fall back nominal", () => {
  function withLoops(loops: unknown): PlanInputLayer {
    const L = layer([[0, 0], [30, 40]]) as never as { est: Record<string, unknown> };
    L.est.loops = loops;
    return L as never;
  }
  const legitRec = { min_width_mm: 10, perimeter_mm: 40, start_mm: [0, 0] };
  for (const [label, loops] of [
    ["null second record", [legitRec, null]],
    ["null first record", [null, legitRec]],
    ["undefined second record", [legitRec, undefined]],
    ["string second record", [legitRec, "x"]],
    ["number second record", [legitRec, 5]],
    ["empty-object second record", [legitRec, {}]],
    ["loops null", null],
    ["loops string", "ab"],
    ["loops array-like", { length: 2 }],
    ["loops number", 5],
  ] as [string, unknown][]) {
    test(`${label}: absent price exactly`, () => {
      expect(estProfile(withLoops(loops), tool, st)).toBe(absent2);
    });
  }
});
