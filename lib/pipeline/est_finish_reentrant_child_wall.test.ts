// Reentrant child/parent wall already reads wall_gap_mm —
// census decision pin (v426reentrantchildwall).
//
// The briefed gap (childclipprice §4.1: bbox gap wide but
// true gap < dia clips unseen, wall_gap_mm not read in
// child attribution; planner refuses selection but stored
// re-price over-prices) is refuted on base ce75833:
// v426childreentrant threaded islandProvesClip into the
// child attribution block and merged in the 21-slice stack
// (914d4f9, ancestor of base), and v426childwallgapread
// (e88c292/b1a11c7, also ancestors) pinned the face /
// sub-toolR / bogus-face / invalid-sibling compositions.
// Census first-hand on base (probe
// ~/workspace/tmp-scratch/v426reentrantchildwall/probe.ts,
// EM6.35 feed 30 plunge 10, depth 8, gap 5, same rects as
// est_finish_child_reentrant): child wall_gap 6 prices
// 46.896 (parent + island, the flown price), absent
// 67.802 — no phantom remains and no production delta is
// owed. What was unpinned is the remaining hostile
// composition set on the child host, locked here:
//   bogus overstated wall_gap (5 > bbox side gap 4) earns
//     no wall proof: with a sibling touching the bbox
//     proving side it prices full 67.802 even carrying a
//     proving face, while known-none siblings still
//     subtract on the bbox arm alone (46.896) and the
//     consistent twin (wall_gap 5, min bbox gap 10, face)
//     subtracts past a reaching sibling. Huge finite
//     wall_gap (1e6) prices full, never invented.
//   attaining interval (wall_gap_clip_mm [0,21,0,0] on
//     the 21 mm face) subtracts on the child host even
//     past a face-sharing sibling (46.896; without the
//     interval 67.802); bogus intervals (reversed, huge,
//     negative/huge trims, NaN/Infinity) fall back to the
//     face guard and price full.
//   invalid / layer-sized host child disengages the child
//     host: the island re-attributes to the parent and
//     its wall_gap 6 proves the parent clip (child contour
//     only, 12.606); absent wall_gap prices full 67.802.
//     Provenance bound: a wall_gap measured to the child
//     wall on such a hand record is read as the parent
//     gap — no classifier form emits an invalid child
//     bbox, and absent loop_index there is no provenance
//     to read it any other way (cf. islandnotchattrib).
//   cross-shift: a JSON round-trip of the stored layer
//     (wall_gap + face carried) re-prices byte-identical
//     (46.896 == in-memory); NaN wall_gap serializes to
//     null and prices full in both forms, never invented.
//
// Run: bun test lib/pipeline/est_finish_reentrant_child_wall.test.ts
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
function island(perim: number, bbox: B, extra: object = {}) {
  return {
    perim_mm: perim,
    bbox_mm: bbox,
    start_mm: [bbox[2], (bbox[1] + bbox[3]) / 2] as [number, number],
    outward_mm: [1, 0] as [number, number],
    ...extra,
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
// / island2 30x15, bbox gaps 10/10/10/25. Full 67.802,
// child-clipped (parent + island) 46.896.
const childRe = (
  isl2: ReturnType<typeof island>,
  childBbox: B = [45, 45, 95, 95],
) => pocket({
  perimeter_mm: 400, depth_mm: 8, loop_count: 1, shrink: 8,
  bbox_mm: [20, 20, 120, 120] as B,
  island_count: 2,
  islands: [island(280, [35, 35, 105, 105], { wall_gap_mm: 15 }), isl2],
  child_outers: [{
    bbox_mm: childBbox,
    perimeter_mm: 200, shrink: 8, start_mm: [95, 70] as [number, number],
  }],
});

const isl2 = (extra: object = {}) => island(90, [55, 55, 85, 70], extra);

function sibling(bbox: B): PlanInputLayer {
  return {
    layer: "POCKET_D12.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 12, floor_z: -4, est: { bbox_mm: bbox },
  };
}

describe("reentrant child wall: premise already closed on base", () => {
  test("child wall_gap 6 subtracts, absent prices full", () => {
    expect(estFinish(childRe(isl2({ wall_gap_mm: 6 })), tool, st, []))
      .toBeCloseTo(46.896, 3);
    expect(estFinish(childRe(isl2()), tool, st, []))
      .toBeCloseTo(67.802, 3);
  });
});

describe("reentrant child wall: hand bogus wall_gap bounded", () => {
  test("overstated wall_gap earns no wall proof, bbox arm stands", () => {
    // Island2 shifted to a 4 mm left bbox gap; wall_gap 5
    // overstates the true gap bound, face 5 above its top.
    const bogus = island(90, [49, 55, 79, 70], {
      wall_gap_mm: 5, wall_gap_face_mm: [49, 75, 70, 75] as B,
    });
    // Cohort F stack re-pin: islandoutsidechild (same
    // cohort) refutes the child host — wall_gap 5 exceeds
    // the 4 mm child bbox gap, so the island attributes
    // to the parent and wg < dia clips the parent ring
    // (12.606, the wg3 parent-clip form); the left sibling
    // does not reach the top face interval. Known-none
    // reads the same parent-clip price.
    expect(estFinish(childRe(bogus), tool, st, [sibling([20, 55, 45, 70])]))
      .toBeCloseTo(12.606, 3);
    expect(estFinish(childRe(bogus), tool, st, []))
      .toBeCloseTo(12.606, 3);
    // Consistent twin (min bbox gap 10, same wall_gap/face
    // shape): the wall proof subtracts past a reaching
    // sibling that misses the face.
    const consistent = isl2({
      wall_gap_mm: 5, wall_gap_face_mm: [55, 75, 76, 75] as B,
    });
    expect(estFinish(childRe(consistent), tool, st, [sibling([85, 55, 120, 90])]))
      .toBeCloseTo(46.896, 3);
  });

  test("huge finite wall_gap prices full, never invented", () => {
    expect(estFinish(childRe(isl2({ wall_gap_mm: 1e6 })), tool, st, []))
      .toBeCloseTo(67.802, 3);
  });
});

describe("reentrant child wall: attaining interval on child host", () => {
  const faceTouch = sibling([55, 76, 90, 110]);
  const withClip = (clip: number[]) => isl2({
    wall_gap_mm: 6,
    wall_gap_face_mm: [55, 76, 76, 76] as B,
    wall_gap_clip_mm: clip,
  });

  test("interval subtracts past a face-sharing sibling", () => {
    expect(estFinish(childRe(withClip([0, 21, 0, 0])), tool, st, [faceTouch]))
      .toBeCloseTo(46.896, 3);
    // Without the interval the face guard prices full.
    const noClip = isl2({
      wall_gap_mm: 6, wall_gap_face_mm: [55, 76, 76, 76] as B,
    });
    expect(estFinish(childRe(noClip), tool, st, [faceTouch]))
      .toBeCloseTo(67.802, 3);
  });

  test("bogus intervals fall back to the face guard", () => {
    for (const clip of [
      [21, 0, 0, 0], [0, 1e9, 0, 0], [0, 21, -1, 0],
      [0, 21, 0, 99], [Number.NaN, 21, 0, 0], [0, Infinity, 0, 0],
    ]) {
      expect(estFinish(childRe(withClip(clip)), tool, st, [faceTouch]))
        .toBeCloseTo(67.802, 3);
    }
  });
});

describe("reentrant child wall: invalid host child disengages", () => {
  test("outside / layer-sized child: island re-attributes to parent", () => {
    for (const childBbox of [[200, 200, 250, 250], [20, 20, 120, 120]] as B[]) {
      // Child host disengaged; wall_gap 6 proves the parent
      // clip, child contour only prices.
      expect(estFinish(childRe(isl2({ wall_gap_mm: 6 }), childBbox), tool, st, []))
        .toBeCloseTo(12.606, 3);
      // Absent wall_gap: nothing proves, full price.
      expect(estFinish(childRe(isl2(), childBbox), tool, st, []))
        .toBeCloseTo(67.802, 3);
    }
  });
});

describe("reentrant child wall: cross-shift stored record", () => {
  test("JSON round-trip re-prices identical; NaN becomes null, full", () => {
    const layer = childRe(isl2({
      wall_gap_mm: 6, wall_gap_face_mm: [55, 76, 76, 76] as B,
    }));
    const roundTripped = JSON.parse(JSON.stringify(layer)) as PlanInputLayer;
    expect(estFinish(roundTripped, tool, st, []))
      .toBe(estFinish(layer, tool, st, []));
    expect(estFinish(roundTripped, tool, st, [])).toBeCloseTo(46.896, 3);

    const nanLayer = childRe(isl2({ wall_gap_mm: Number.NaN }));
    const nanStored = JSON.parse(JSON.stringify(nanLayer)) as PlanInputLayer;
    expect(estFinish(nanLayer, tool, st, [])).toBeCloseTo(67.802, 3);
    expect(estFinish(nanStored, tool, st, [])).toBeCloseTo(67.802, 3);
  });
});
