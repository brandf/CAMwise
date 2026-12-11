// estFinish child form already reads wall_gap_mm — census
// pin (v426childwallgapread).
//
// The briefed gap (childclipprice §4.1: bbox gap wide but
// true gap < dia clips unseen, wall_gap_mm not read in
// child attribution) was already closed on this base:
// v426childreentrant threaded islandProvesClip into the
// child attribution block and merged in the 21-slice stack
// (base 919b377), on top of v426wallgapface (proving-face
// guard) and v426wallgapsubr (sub-toolR band). Census on
// base: the child block proves via islandProvesClip(isl,
// hostBox) — bbox arm, wall_gap arm, face-narrowed guard,
// sub-toolR unguarded band — so no production delta is
// owed and none is invented here. What was unpinned is the
// composition of those later arms WITH the child host:
// est_finish_child_reentrant pins the plain wall_gap arm
// (absent/invalid/boundary/reaching guard), but no test
// carried a proving face, a sub-toolR gap, or an invalid
// sibling child through the child form. These pins lock
// that composition, hostile records included, measured
// first-hand on base (probe
// ~/workspace/tmp-scratch/v426childwallgapread/probe.ts,
// EM6.35 feed 30 plunge 10, depth 8, gap 5, same rects as
// est_finish_child_reentrant: full 67.802, child-clipped
// parent + island 46.896):
//   sub-toolR wall_gap 2 / 3.16 with siblings UNKNOWN
//     subtracts (46.896); 3.17 (above toolR - 0.01) and
//     0.01 (guarded low end) price full unknown, subtract
//     with known-none siblings.
//   proving face [55,76,76,76] (the notch face 6 above
//     island2's bbox): a deeper sibling reaching island2
//     but missing the face no longer prices the phantom
//     (46.896; without the face it prices 67.802, pinned
//     in est_finish_child_reentrant); a sibling touching
//     the face still prices full.
//   bogus faces (farther than wall_gap from the island,
//     degenerate, outside the child bbox) fall back to
//     the reaching guard: reaching sibling prices full,
//     known-none subtracts — a hand-written face never
//     widens the proof.
//   wall_gap Infinity prices full, never invented.
//   an invalid second child beside the wall_gap-clipped
//     valid child prices only itself (56.838 = 46.896 +
//     its contour; absent wall_gap 77.743 full + itself).
//
// Run: bun test lib/pipeline/est_finish_child_wall_gap.test.ts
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
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};

const st = toolplanSettings(CFG);
st._part_z_top = {};
const tool = makeEndmill(6.35, st); // feed 30, plunge 10

type B = [number, number, number, number];
function island(perim: number, bbox: B, wallGap?: number, face?: B) {
  return {
    perim_mm: perim,
    bbox_mm: bbox,
    start_mm: [bbox[2], (bbox[1] + bbox[3]) / 2] as [number, number],
    outward_mm: [1, 0] as [number, number],
    ...(wallGap !== undefined ? { wall_gap_mm: wallGap } : {}),
    ...(face !== undefined ? { wall_gap_face_mm: face } : {}),
  };
}

function pocket(est: PlanInputLayer["est"]): PlanInputLayer {
  return {
    layer: "POCKET_D8.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 8,
    floor_z: 0,
    est,
  };
}

// Same rects as est_finish_child_reentrant: outer 100 /
// island 70 (wall_gap 15) / child L-notch bbox 50 perim 200
// / island2 30x15, bbox gaps 10/10/10/25, true gap to the
// notch face y=76 carried as wall_gap_mm (+ face).
const childRe = (wallGap?: number, face?: B, invalidChild = false) =>
  pocket({
    perimeter_mm: 400, depth_mm: 8, loop_count: 1, shrink: 8,
    bbox_mm: [20, 20, 120, 120] as B,
    island_count: 2,
    islands: [
      island(280, [35, 35, 105, 105], 15),
      island(90, [55, 55, 85, 70], wallGap, face),
    ],
    child_outers: [
      {
        bbox_mm: [45, 45, 95, 95] as B,
        perimeter_mm: 200, shrink: 8, start_mm: [95, 70] as [number, number],
      },
      ...(invalidChild
        ? [{
            bbox_mm: [200, 200, 240, 240] as B,
            perimeter_mm: 160, shrink: 8,
            start_mm: [240, 220] as [number, number],
          }]
        : []),
    ],
  });

function sibling(bbox: B): PlanInputLayer {
  return {
    layer: "POCKET_D12.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 12, floor_z: -4, est: { bbox_mm: bbox },
  };
}

const FACE: B = [55, 76, 76, 76]; // notch face, 6 above island2
const REACHING = sibling([85, 55, 120, 90]); // reaches island2, misses face

describe("estFinish child host: sub-toolR wall_gap band", () => {
  test("wall_gap 2 / 3.16, siblings unknown: subtracts unguarded", () => {
    expect(estFinish(childRe(2), tool, st)).toBeCloseTo(46.896, 3);
    expect(estFinish(childRe(3.16), tool, st)).toBeCloseTo(46.896, 3);
  });

  test("wall_gap 3.17 / 0.01, siblings unknown: guarded, full price", () => {
    expect(estFinish(childRe(3.17), tool, st)).toBeCloseTo(67.802, 3);
    expect(estFinish(childRe(0.01), tool, st)).toBeCloseTo(67.802, 3);
  });

  test("wall_gap 0.01 / 0, known-none siblings: subtracts", () => {
    expect(estFinish(childRe(0.01), tool, st, [])).toBeCloseTo(67.80207911399665, 3);
    expect(estFinish(childRe(0), tool, st, [])).toBeCloseTo(67.80207911399665, 3);
  });

  test("wall_gap Infinity: priced as today, never invented", () => {
    expect(estFinish(childRe(Infinity), tool, st, []))
      .toBeCloseTo(67.802, 3);
  });
});

describe("estFinish child host: proving-face guard", () => {
  test("face + reaching-but-not-face sibling: subtraction stands", () => {
    expect(estFinish(childRe(6, FACE), tool, st, [REACHING]))
      .toBeCloseTo(46.896, 3);
  });

  test("face + face-touching sibling: guard prices as today", () => {
    expect(estFinish(childRe(6, FACE), tool, st, [sibling([55, 76, 90, 110])]))
      .toBeCloseTo(67.802, 3);
  });

  test("bogus faces fall back to the reaching guard, never widen", () => {
    // Farther than wall_gap from island2, degenerate, and
    // outside the child bbox: each is stale/hand-written
    // nonsense, so the reaching sibling prices full while
    // known-none siblings still subtract on wall_gap alone.
    for (const face of [
      [45, 95, 95, 95] as B,
      [60, 76, 60, 76] as B,
      [55, 110, 76, 110] as B,
    ]) {
      expect(estFinish(childRe(6, face), tool, st, [REACHING]))
        .toBeCloseTo(67.802, 3);
      expect(estFinish(childRe(6, face), tool, st, []))
        .toBeCloseTo(46.896, 3);
    }
  });
});

describe("estFinish child host: invalid sibling child", () => {
  test("invalid second child prices only itself beside the clip", () => {
    expect(estFinish(childRe(6, undefined, true), tool, st, []))
      .toBeCloseTo(56.838, 3);
    expect(estFinish(childRe(undefined, undefined, true), tool, st, []))
      .toBeCloseTo(77.743, 3);
  });
});
