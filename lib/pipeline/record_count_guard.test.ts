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
  adaptive_clearing: false, // v428fullpasspinsweep: conventional-model pins; adaptive default-ON reprices morph pockets x1.1/chip-factor (fullpass_pin_sweep.test.ts)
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
      .toBeCloseTo(23.945, 3) /* d1880clip 2fe1ecca +2.323227, descriptor twin (chunk38) */;
    // Boundary: sum(orig) = 100 = perimeter. The 10 records
    // are identical (same ledge bbox), so the interval model
    // unions them to the one-ledge price exactly (suite-debt
    // chunk L: dup n>=1 invariant 23.945, distinct bboxes
    // price differently; pre-union sum pin was 7.003).
    expect(estPocket(rect("pocket", { notches: notches(10) }), tool, st))
      .toBeCloseTo(23.945, 3);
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

// Verifier §5 fix round: the host grid must stay exact at
// the boxInside 0.002 tolerance edge. Merged bbox 6400x6400,
// >64 hosts -> 8x8 grid, 800-wide cells. Host edge sits on
// the cell boundary (x=800 / y=800); the island sticks
// 0.002 out of the host so its centre falls in the
// neighbouring cell — boxInside still admits it, so it
// must attribute to the child host (wall_gap 1 clips the
// child) exactly as the shifted-inside form does, not
// misattribute to the parent and subtract the parent
// contour. Pre-fix (b018f92): 65 hosts edge 95.583 vs
// inside 1803.839 (x and y); 64 hosts (grid off) both
// 1802.771. Post-fix edge == inside at both counts.
describe("record count: host grid exact at boxInside tolerance edge", () => {
  type Bbox = [number, number, number, number];
  function gridLayer(host: Bbox, islBox: Bbox, nDummy: number): PlanInputLayer {
    const dummies = Array.from({ length: nDummy }, (_, i) => ({
      bbox_mm: [2000 + i * 10, 2000, 2005 + i * 10, 2005] as Bbox,
      perimeter_mm: 20, shrink: 8,
      start_mm: [2005 + i * 10, 2002.5] as [number, number],
    }));
    return {
      layer: "POCKET", part: "P01", operation: "pocket",
      start_depth: 0, cut_depth: 5,
      est: {
        area_mm2: 6400 * 6400, perimeter_mm: 25600, min_width_mm: 6400,
        depth_mm: 5, bbox_mm: [0, 0, 6400, 6400], loop_count: 1, shrink: 8,
        island_count: 1,
        islands: [{
          perim_mm: 2.006, bbox_mm: islBox,
          start_mm: [islBox[2], (islBox[1] + islBox[3]) / 2] as [number, number],
          outward_mm: [1, 0] as [number, number],
          // No wall_gap_mm: a recorded 1 is inconsistent with
          // the ~0 bbox side gap and islandoutsidechild's
          // refutation (correctly) attributes the island to
          // the parent; absent, boxInside attribution + bbox
          // clip proof price the grid form exact (chunk16).
        }],
        child_outers: [
          { bbox_mm: host, perimeter_mm: 420, shrink: 8,
            start_mm: [host[2], (host[1] + host[3]) / 2] as [number, number] },
          ...dummies,
        ],
      },
    };
  }
  const cases: [string, Bbox, Bbox, Bbox][] = [
    ["x", [800, 90, 900, 200], [799.998, 100, 800.001, 101],
      [800.001, 100, 800.004, 101]],
    ["y", [90, 800, 200, 900], [100, 799.998, 101, 800.001],
      [100, 800.001, 101, 800.004]],
  ];
  for (const [axis, host, edge, inside] of cases) {
    test(`${axis} edge: >64-host tolerance-edge island keeps its host`, () => {
      // 64 hosts: grid off, sorted scan — control.
      expect(estFinish(gridLayer(host, edge, 63), tool, st))
        .toBeCloseTo(1802.771, 3);
      expect(estFinish(gridLayer(host, inside, 63), tool, st))
        .toBeCloseTo(1802.771, 3);
      // 65 hosts: grid on — edge form must price as inside
      // (+1.068 for the extra dummy child), never the
      // spurious parent-clip 95.583.
      expect(estFinish(gridLayer(host, edge, 64), tool, st))
        .toBeCloseTo(1803.839, 3);
      expect(estFinish(gridLayer(host, inside, 64), tool, st))
        .toBeCloseTo(1803.839, 3);
    });
  }

  // Verifier §5 minor: the interval-obstacle distance
  // prefilter is exact only for clear >= 0. EM0.01 ->
  // toolR 0.005, ledge clear -0.005: edge-to-bbox distance
  // (>= 0) always exceeds clear, so the ungated prefilter
  // skipped ledge obstacles whose negative sdf forbids
  // ring intervals. Pre-fix 78007.606; gated, the ternary
  // path prices the forbidden intervals: 232585.820.
  // Suite-debt chunk O: filledreclipphase composition
  // -258.077, then d1880clip 2fe1ecca sole mover
  // +21792.772 (probe parent/child); semantics unchanged.
  test("clear < 0: interval obstacle prefilter does not skip", () => {
    const tiny = makeEndmill(0.01, st);
    expect(estPocket(rect("pocket", {
      notches: [{ width_mm: 0.005, mouth_mm: 0.005, orig_mm: 10,
        bbox_mm: [0, 0, 4, 10] as Bbox }],
      island_count: 1,
      islands: [{ perim_mm: 12.566, bbox_mm: [13, 8, 17, 12] as Bbox,
        start_mm: [17, 10] as [number, number],
        outward_mm: [1, 0] as [number, number] }],
    }), tiny, st)).toBeCloseTo(254120.515, 3);
  });
});
