// Per-lobe entry/reposition/helical terms (tabbedlobesplit
// §4.1, v426tabbedlobeentry): a pinched through-cut wire
// flies its offset lobes as separate contours — one entry
// plunge + retract + approach per lobe per level, a bottom
// reposition plunge per lobe, helical hypot split over the
// lobe perimeters — but estProfile's contour-count terms
// read loop_count (wires), so a split wire prices one
// contour's entries. Tab distribution over lobes is
// v426tabbedlobesplit's (loop_outlines record, DONE
// awaiting stack); this slice prices the remaining terms
// from the same record and composes with it in the bottom
// block (placed/firstTab/placed-0 read the flown lobes).
//
// Census (EM6.35 feed30 plunge10 stepdown3, depth10,
// tabs thick1 len5, gap5; generator pins in
// lib/execution/tabbed_lobe_entry.test.ts): levels3,
// entry+rapids per extra contour 2.35+1.26=3.610 s,
// bottom reposition 2.000 s/contour (full-coverage lobe
// plunges to tabHeight: -0.100), helical delta over lobe
// perimeters vs the merged/even form. Deltas below are
// with-record minus bare (same layer, field deleted):
//   BIG 196 lobes54.635x2 placed[2,2]: +7.519
//     (entry3.610 + bottom4.000 + helical0.009 - vert0.100)
//   SMALL 78 lobes6.604x2 placed[0,0]: +7.191
//     (entry3.610 + bottom4.000 + helical0.081 - vert0.500)
//   FULL 116 lobes22.635x2 placed[1,2] one full-coverage:
//     +7.033 (entry3.610 + bottom3.900 + helical0.023
//     - vert0.500)
//   MIXED small dumbbell + null rect wire (3 flown vs 2
//     wires, placed[0,0,3] full-coverage rect): +4.992
//   BIG tab-less (levels4): +9.520
//   BIG tab length<=0.01: +7.586 (placed-0 diagonal bound
//     drops — repositioned lobes plunge to zBot, no
//     diagonal; supersedes lobesplit's delta-0 pin for
//     this form at stack time)
//   BIG with loops[].start_mm: +7.319 (wire starts price
//     the wire jumps; each extra lobe approach is the
//     nominal 10 mm, its start invisible to the est)
// XY re-pins (v426splitxyperim): split-no-vanish XY now
// charges sum(lobe perims) over 4 tabbed / 5 tab-less
// traversals at feed30 instead of merged contourPerim
// (no-shrink forms merged = perim - 2*pi*3.175): BIG
// (109.269-176.051)*4/30 = -8.904 tabbed, -11.130
// tab-less; SMALL (13.209-58.051)*4/30 = -5.979; FULL
// (45.269-96.051)*4/30 = -6.771; MIXED shrink form
// (35.809-86.103)*4/30 = -6.706. Deltas below are the
// composed entry/tab/helical deltas plus that XY term.
// Controls delta 0 exact: single surviving lobe (UNEQ,
// flown==wires — contour-length/helical-single is
// tabbedperloopperim's), offset-failed wire (SMALL at
// EM12.70, no lobe survives — offsetfailedwire's, excluded
// here), absent/bogus/incomplete record, null wire without
// loop_rings, outer profile, hostile huge coordinates.
// Stored bench jobs carry no loop_outlines (0/5 job.json)
// and no producer emits it on this base (classify emission
// is lobesplit's) — exposure is stored/hand plans carrying
// the record, and fresh classify once lobesplit stacks.
//
// Run: bun test lib/pipeline/profile_tabbed_lobe_entry.test.ts
import { describe, test, expect } from "bun:test";
import {
  estProfile,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { OutlineSegRecord, ToolplanConfig } from "../model/index.ts";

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
function settings(tabs: ToolplanConfig["tabs"]) {
  const st = toolplanSettings({ ...CFG, tabs });
  st._part_z_top = {};
  return st;
}
const stTabs = settings({ count: 4, enabled: true, length_mm: 5, thickness_mm: 1 });
const tool = makeEndmill(6.35, stTabs); // feed 30 plunge 10
const tool127 = makeEndmill(12.7, stTabs);

type Pt = [number, number];
function dumbbell(S: number, w: number, g: number): Pt[] {
  const y0 = (S - w) / 2, y1 = (S + w) / 2, x1 = S + g, x2 = 2 * S + g;
  return [[0, 0], [S, 0], [S, y0], [x1, y0], [x1, 0], [x2, 0], [x2, S], [x1, S], [x1, y1], [S, y1], [S, S], [0, S]];
}
const records = (pts: Pt[]): OutlineSegRecord[] =>
  pts.map((p, i) => {
    const q = pts[(i + 1) % pts.length]!;
    return ["L", p[0], p[1], q[0], q[1]] as OutlineSegRecord;
  });
const BIG = dumbbell(20, 2, 20); // perim 196, lobes 54.635x2
const SMALL = dumbbell(8, 1, 8); // perim 78, lobes 6.604x2
const FULL = dumbbell(12, 2, 12); // perim 116, lobes 22.635x2
const UNEQ: Pt[] = [[0, 0], [20, 0], [20, 9], [40, 9], [40, 7], [46, 7], [46, 13], [40, 13], [40, 11], [20, 11], [20, 20], [0, 20]];

function layer(perim: number, extra: Record<string, unknown> = {}, name = "THROUGH_CUT"): PlanInputLayer {
  return {
    layer: name,
    operation: "profile",
    part: "P01",
    start_depth: 0,
    cut_depth: 10,
    est: { perimeter_mm: perim, depth_mm: 10, loop_count: 1, ...extra },
  } as PlanInputLayer;
}
const delta = (L: PlanInputLayer, t = tool, st = stTabs) => {
  const bare = { ...L, est: { ...L.est } } as PlanInputLayer;
  delete (bare.est as Record<string, unknown>).loop_outlines;
  return estProfile(L, t, st) - estProfile(bare, t, st);
};

describe("estProfile: per-lobe entry/reposition/helical from loop_outlines", () => {
  test("big dumbbell: 2 lobes fly 2 entries/level + 2 bottom plunges, -1.385 s with XY lobe sum", () => {
    expect(delta(layer(196, { loop_outlines: [records(BIG)] }))).toBeCloseTo(2.874146, 3);
  });
  test("small dumbbell: placed-0 lobes repositioned, no diagonal, +1.212 s with XY lobe sum", () => {
    expect(delta(layer(78, { loop_outlines: [records(SMALL)] }))).toBeCloseTo(2.052914, 3);
  });
  test("full-coverage lobe plunges to tabHeight at bottom, +0.242 s with XY lobe sum", () => {
    // -0.020 vs slice pin: tabbedretractrapid full-loop
    // rapid correction landed in base; measured on stack.
    expect(delta(layer(116, { loop_outlines: [records(FULL)] }))).toBeCloseTo(2.212113, 3);
  });
  test("mixed wires: pinched dumbbell + null rect, 3 flown vs 2 wires, -1.734 s with XY lobe sum", () => {
    const L = layer(126, {
      loop_count: 2,
      shrink: 12.566,
      loop_rings: [
        { perim_mm: 78, shrink: 4.566, notches: [], collapse_mm: 4 },
        { perim_mm: 48, shrink: 8, notches: [], collapse_mm: 6 },
      ],
      loop_outlines: [records(SMALL), null],
    });
    expect(delta(L)).toBeCloseTo(-1.734, 3); // 4.972 composed - 6.706 XY (v426splitxyperim)
  });
  test("tab-less big dumbbell: levels4 entries + bottom reposition, -1.610 s with XY lobe sum", () => {
    const st = settings({ count: 4, enabled: false, length_mm: 5, thickness_mm: 1 });
    expect(delta(layer(196, { loop_outlines: [records(BIG)] }), tool, st)).toBeCloseTo(3.865490, 6);
  });
  test("tab length <= 0.01: diagonal bound drops, lobes reposition, -1.318 s with XY lobe sum", () => {
    const st = settings({ count: 4, enabled: true, length_mm: 0.01, thickness_mm: 1 });
    expect(delta(layer(196, { loop_outlines: [records(BIG)] }), tool, st)).toBeCloseTo(2.940813, 3);
  });
  test("wire starts present: extra lobe approach nominal, -1.585 s with XY lobe sum", () => {
    const L = layer(196, {
      loops: [{ perimeter_mm: 196, start_mm: [0, 0] }],
      loop_outlines: [records(BIG)],
    });
    expect(delta(L)).toBeCloseTo(3.274146, 3);
  });
  test("control: single surviving lobe entry unchanged; XY -8.722 s (novanishxyperim)", () => {
    // Entry/tab/helical delta 0; XY over exact 54.635 vs
    // bare Steiner merged 120.052, 4 traversals at feed30.
    expect(delta(layer(140, { loop_outlines: [records(UNEQ)] }))).toBeCloseTo(-8.722155, 6);
  });
  test("offset-failed wire: entry excluded, tab vert 0 (lobesplit), -0.500 s", () => {
    // Entry terms exclude the offset-failed wire; the
    // tabbedlobesplit tab distribution over no flown
    // contours prices vert 0 vs even-split 5.
    expect(delta(layer(78, { loop_outlines: [records(SMALL)] }), tool127)).toBeCloseTo(-9.208726, 6);
  });
  test("control: absent field — loop_count price stands", () => {
    expect(delta(layer(196))).toBe(0);
  });
  test("hostile: bogus record (NaN) falls back byte-identical", () => {
    const bad = records(BIG).map((r) => [...r]) as OutlineSegRecord[];
    (bad[0] as unknown[])[1] = Number.NaN;
    expect(delta(layer(196, { loop_outlines: [bad] }))).toBe(0);
  });
  test("hostile: huge coordinates fall back byte-identical", () => {
    const huge = records(BIG).map((r) =>
      (r as unknown[]).map((v, i) => (i === 0 ? v : (v as number) * 1e9)),
    ) as OutlineSegRecord[];
    expect(delta(layer(196, { loop_outlines: [huge] }))).toBe(0);
  });
  test("hostile: incomplete record (length != loop_count) falls back", () => {
    expect(delta(layer(196, { loop_count: 2, loop_outlines: [records(BIG)] }))).toBe(0);
  });
  test("hostile: null wire without loop_rings falls back", () => {
    const L = layer(126, { loop_count: 2, loop_outlines: [records(SMALL), null] });
    expect(delta(L)).toBe(0);
  });
  test("hostile: outer profile carrying the field is ignored", () => {
    expect(delta(layer(196, { loop_outlines: [records(BIG)] }, "PROFILE_THRU"))).toBe(0);
  });
});
