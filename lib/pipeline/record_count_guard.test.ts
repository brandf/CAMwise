// Record-count explosion (descriptorfields2 §4.3,
// v426recordcountexplosion): child / island / notch /
// loop_rings record counts. Census on base 19d97c2
// (battery_v426recordcountexplosion §0, 30x20 rect EM6.35,
// pocket 15.646 / finish 5.879; stored bench 61 ests:
// notches <= 6, loop_count <= 11, no stored child/island/
// loop_rings records):
//   child_outers / islands (finish): price linear in count
//     (1000 children 3224.526, 1000 islands 6429.649) and
//     time ~linear — records are geometry (a perforated /
//     comb part legitimately carries 1000 contours), so NO
//     count cap: capping would under-price legit geometry
//     exactly where loop_count's 1000 cap already bounds
//     merged loops (1000-loop merged layer prices exact).
//   loop_rings: price follows loop_count (capped 1000),
//     time ~linear. No cap beyond loop_count's.
//   notches: the exception. A notch's orig_mm is a disjoint
//     segment of the outline (pocketNotches splices each
//     found notch out), so a legit set has sum(orig) <=
//     perimeter. Past that the set is inconsistent/hostile
//     and the filled model under-prices: 10 notches
//     (sum orig = perim 100) 7.478, 20 -> 5.711, 10000 ->
//     5.711 (below the no-notch 15.646), at quadratic time
//     (1000 dup notches ~0.1-0.2 s, 10000 ~11.6 s/call:
//     horiz.includes + per-notch band Math.max in
//     estPocketFilled). Child notches likewise vanish the
//     finish child contour (9.098 -> 5.879 at 10 notches,
//     sum orig 100 > child perim 60).
//   islands x children (finish clip attribution): price
//     linear, time quadratic (1000+1000 ~110 ms,
//     3000+3000 ~1.4 s/call: every island scans every
//     child host).
//
// Guard semantics pinned here: a ledge set whose sum(orig)
// exceeds the outline perimeter (3 dp rounding tolerance)
// is implausible as a set and prices the absent-notch
// fallback (pocket: unfilled; child: raw perimeter, not
// filled) — the descriptor-guard pattern. Legit sets
// (sum orig <= perim, incl. the boundary) and every large
// legit child/island/loop count price exactly as before.
// The quadratic time paths are made linearithmic with
// exact-semantics acceleration (partition/running-max,
// obstacle dedupe + distance prefilter, host grid index);
// timing itself is census evidence in the battery log, not
// a test assert (VM load makes ms asserts flaky).
//
// Run: bun test lib/pipeline/record_count_guard.test.ts
import { describe, test, expect } from "bun:test";
import {
  estPocket,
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
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);
st._part_z_top = { P01: 13 };
const tool = makeEndmill(6.35, st);

function rect(op: string, est: PlanInputLayer["est"] = {}): PlanInputLayer {
  return {
    layer: op.toUpperCase(),
    part: "P01",
    operation: op as PlanInputLayer["operation"],
    start_depth: 0,
    cut_depth: 5,
    est: {
      area_mm2: 600,
      perimeter_mm: 100,
      min_width_mm: 20,
      depth_mm: 5,
      bbox_mm: [0, 0, 30, 20],
      loop_count: 1,
      shrink: 8,
      ...est,
    },
  };
}
const notch = () => ({
  width_mm: 4, mouth_mm: 4, orig_mm: 10,
  bbox_mm: [0, 0, 4, 10] as [number, number, number, number],
});
const notches = (n: number) => Array.from({ length: n }, notch);
const child = () => ({
  bbox_mm: [5, 5, 25, 15] as [number, number, number, number],
  perimeter_mm: 60, shrink: 8,
  start_mm: [25, 10] as [number, number],
});
const island = () => ({
  perim_mm: 62.832,
  bbox_mm: [40, 40, 60, 60] as [number, number, number, number],
  start_mm: [60, 50] as [number, number],
  outward_mm: [1, 0] as [number, number],
});

describe("record count: legit counts price exact, no cap (decision)", () => {
  test("controls: rect, one notch, boundary notch set", () => {
    expect(estPocket(rect("pocket"), tool, st)).toBeCloseTo(15.646, 3);
    expect(estPocket(rect("pocket", { notches: notches(1) }), tool, st))
      .toBeCloseTo(24.444, 3);
    // Boundary: sum(orig) = 100 = perimeter — a legit comb
    // whose whole outline is notch detours; filled price
    // stands, the guard must not fire.
    expect(estPocket(rect("pocket", { notches: notches(10) }), tool, st))
      .toBeCloseTo(7.478, 3);
    expect(estFinish(rect("pocket", { child_outers: [child()] }), tool, st))
      .toBeCloseTo(9.098, 3);
    expect(estFinish(rect("pocket", {
      child_outers: [{ ...child(), notches: notches(1) }],
    }), tool, st)).toBeCloseTo(8.7, 3);
  });

  test("1000 child / island records price linear exact", () => {
    expect(estFinish(rect("pocket", {
      child_outers: Array.from({ length: 1000 }, child),
    }), tool, st)).toBeCloseTo(3224.526, 3);
    expect(estFinish(rect("pocket", {
      island_count: 1000,
      islands: Array.from({ length: 1000 }, island),
    }), tool, st)).toBeCloseTo(6429.649, 3);
  });

  test("legit merged many-loop layer prices exact at the cap", () => {
    expect(estPocket(rect("pocket", {
      loop_count: 1000, perimeter_mm: 100000, area_mm2: 600000,
    }), tool, st)).toBeCloseTo(5408.235, 3);
  });

  test("islands x children host attribution price exact", () => {
    const n = 100;
    const islands = Array.from({ length: n }, (_, i) => ({
      perim_mm: 62.832,
      bbox_mm: [(i % 50) * 2, Math.floor(i / 50) * 2,
        (i % 50) * 2 + 1, Math.floor(i / 50) * 2 + 1] as
        [number, number, number, number],
      start_mm: [1, 1] as [number, number],
      outward_mm: [1, 0] as [number, number],
    }));
    const children = Array.from({ length: n }, (_, i) => ({
      bbox_mm: [(i % 50) * 2, Math.floor(i / 50) * 2,
        (i % 50) * 2 + 1.5, Math.floor(i / 50) * 2 + 1.5] as
        [number, number, number, number],
      perimeter_mm: 60, shrink: 8,
      start_mm: [25, 10] as [number, number],
    }));
    expect(estFinish(rect("pocket", {
      island_count: n, islands, child_outers: children,
      bbox_mm: [0, 0, 100, 20],
    }), tool, st)).toBeCloseTo(970.121, 3);
  });
});

describe("record count: inconsistent notch set prices absent-notch", () => {
  test("pocket: sum(orig) past perimeter is not a ledge set", () => {
    for (const n of [11, 20, 100, 1000]) {
      expect(estPocket(rect("pocket", { notches: notches(n) }), tool, st))
        .toBeCloseTo(15.646, 3);
    }
  });

  test("child: sum(orig) past child perimeter does not fill", () => {
    for (const n of [7, 20, 1000]) {
      expect(estFinish(rect("pocket", {
        child_outers: [{ ...child(), notches: notches(n) }],
      }), tool, st)).toBeCloseTo(9.098, 3);
    }
  });
});
