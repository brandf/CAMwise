// v426plungefallthroughentries (plungeentry §4.1): an island
// pocket whose island-branch guards fail falls through to the
// generic estPocket model, whose entry term prices only the
// per-loop first-ring entries (pocketEntryCount) — the island
// contours the generator re-enters from clearance every level
// (buildPocket unfilled branch, enterRingFromClearance ramp
// form) are not modelled as entries at all.
//
// Census (battery §0): guard-fail forms with complete island
// records — non-circular outer (corner_angles_deg non-empty),
// multi-island, missing outer start/winding, absent
// corner_angles_deg, incomplete child outer, multi-loop —
// all reach the generic model while the generator still flies
// one re-entered contour entry per island per level (probe:
// rect 60x40 + rect island 20x12 flies 6 entries/level, of
// which 1 is the contour; R30 + two R6 islands flies
// 18/level, 2 contours; the generic model prices 1 entry).
// The clipped-run entries stay unmodelled (their count needs
// the ring-clipping geometry the full island models own) —
// this slice prices only the proven contour entries: plunge
// to entryZ (gap + entryDepth, the plungeentry/filled form),
// retract gap + levelDepth, nominal APPROACH horizontal (the
// generic model's own per-entry convention; the true
// start-to-start distance needs the unmodelled run sequence).
// Records absent/mismatched/incomplete price nothing — never
// invented (the filled branch's guard, verbatim in spirit).
//
// EM6.35: feed 30, plunge 10, stepdown 3, gap 5, depth 7
// (levels 3/6/7, entryDepths 0/3/4). Per island:
// plunge (5+8+9)/10 = 2.2, retract (8+11+12)/50 = 0.62,
// approach 3*10/50 = 0.6 — total 3.42.
//
// Run: bun test lib/pipeline/island_fallthrough_entries.test.ts
import { describe, test, expect } from "bun:test";
import {
  estPocket,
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
const tool = makeEndmill(6.35, st);

function layer(est: PlanInputLayer["est"]): PlanInputLayer {
  return { layer: "X", part: "P", operation: "pocket", start_depth: 0, cut_depth: 7, est };
}

// Per-island contour-entry term at depth 7 (see header).
const ENTRY = (5 + 8 + 9) / 10 + (8 + 11 + 12) / 50 + (3 * 10) / 50;

// Rect outer 60x40, rect island 20x12: corner_angles_deg
// non-empty fails the circular guard.
const RECT: PlanInputLayer["est"] = {
  area_mm2: 2160, perimeter_mm: 200, min_width_mm: 14, depth_mm: 7,
  bbox_mm: [0, 0, 60, 40], shrink: 8, loop_count: 1, notches: [],
  corner_angles_deg: [90, 90, 90, 90],
  island_count: 1,
  islands: [{ perim_mm: 64, bbox_mm: [20, 14, 40, 26], start_mm: [40, 20], outward_mm: [1, 0] }],
  start_mm: [60, 20], winding_ccw: true,
};
// Circle R30, two R6 islands: multi-island guard fails.
const MULTI: PlanInputLayer["est"] = {
  area_mm2: Math.PI * 900 - 2 * Math.PI * 36, perimeter_mm: 2 * Math.PI * 30,
  min_width_mm: 12, depth_mm: 7, bbox_mm: [-30, -30, 30, 30],
  shrink: 2 * Math.PI, loop_count: 1, notches: [], corner_angles_deg: [],
  island_count: 2,
  islands: [
    { perim_mm: 2 * Math.PI * 6, bbox_mm: [-18, -6, -6, 6], start_mm: [-6, 0], outward_mm: [1, 0] },
    { perim_mm: 2 * Math.PI * 6, bbox_mm: [6, -6, 18, 6], start_mm: [18, 0], outward_mm: [1, 0] },
  ],
  start_mm: [30, 0], winding_ccw: true,
};
// Concentric R20/R10 (the ramp_horiz island synth) minus the
// outer start/winding: that guard fails, records complete.
const NOWIND: PlanInputLayer["est"] = {
  area_mm2: 942.478, perimeter_mm: 125.664, min_width_mm: 10, depth_mm: 7,
  corner_angles_deg: [], bbox_mm: [0, 0, 40, 40], shrink: 2 * Math.PI,
  loop_count: 1, notches: [], island_count: 1,
  islands: [{ perim_mm: 62.832, bbox_mm: [10, 10, 30, 30], start_mm: [30, 20], outward_mm: [1, 0] }],
};

describe("island guard-fail fallthrough prices contour entries (v426plungefallthroughentries)", () => {
  test("rect outer: one contour entry per level over the no-records price", () => {
    const noRec = estPocket(layer({ ...RECT, islands: undefined }), tool, st);
    expect(estPocket(layer(RECT), tool, st)).toBeCloseTo(noRec + ENTRY, 6);
  });

  test("multi-island: one contour entry per island per level", () => {
    const noRec = estPocket(layer({ ...MULTI, islands: undefined }), tool, st);
    expect(estPocket(layer(MULTI), tool, st)).toBeCloseTo(noRec + 2 * ENTRY, 6);
  });

  test("missing outer start/winding: contour entry still priced", () => {
    const noRec = estPocket(layer({ ...NOWIND, islands: undefined }), tool, st);
    expect(estPocket(layer(NOWIND), tool, st)).toBeCloseTo(noRec + ENTRY, 6);
  });

  test("controls: absent/mismatched/incomplete records price nothing", () => {
    const noRec = estPocket(layer({ ...RECT, islands: undefined }), tool, st);
    // Count mismatch (island_count 2, one record).
    expect(estPocket(layer({ ...RECT, island_count: 2 }), tool, st)).toBeCloseTo(noRec, 6);
    // Non-unit outward.
    expect(
      estPocket(layer({ ...RECT, islands: [{ ...RECT.islands![0]!, outward_mm: [2, 0] }] }), tool, st),
    ).toBeCloseTo(noRec, 6);
    // Non-positive perim.
    expect(
      estPocket(layer({ ...RECT, islands: [{ ...RECT.islands![0]!, perim_mm: 0 }] }), tool, st),
    ).toBeCloseTo(noRec, 6);
    // Non-finite bbox.
    expect(
      estPocket(
        layer({ ...RECT, islands: [{ ...RECT.islands![0]!, bbox_mm: [20, 14, NaN, 26] }] }),
        tool, st,
      ),
    ).toBeCloseTo(noRec, 6);
  });

  test("control: island branch success unchanged (no double entry)", () => {
    // ramp_horiz_3d island synth at depth 7, plungeentry pin.
    const got = estPocket(
      layer({ ...NOWIND, start_mm: [40, 20], winding_ccw: true }),
      tool, st,
    );
    expect(got).toBeCloseTo(46.142130, 6);
  });
});
