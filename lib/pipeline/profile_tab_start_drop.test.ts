// Tabbed coincident start drop (tabbedcoincidentstart
// §4.4, v426tabstartdrop).
//
// Flown geometry (toolpaths.ts buildProfile bottom pass):
// a contour whose start coincides with the tool's current
// XY (dist <= 0.001) is not repositioned; tabbedContourMoves
// starts from startZ = tabHeight (the descent's end). The
// extra vertical drop to zBot flies ONLY for the first
// bottom contour when its start coincides with the last
// descent contour's start (the return pair, last -> first)
// and its first atom is outside a lifted span: the descent
// really ends at tabHeight. A later coincident contour
// (i >= 1) flies no drop: the previous traversal ends at
// its own start at zBot whenever the first atom is outside
// (first-out implies last-out, spans are equal-spaced), so
// the emitted drop move is zero-length. First atom inside
// a span is exactly the full-coverage form (lifted interval
// wraps the start iff spacing <= length + 2*toolR): no
// drop, and the skipped plunge is tabbedcoincidentstart's
// term, not double-charged here. Placed-0 (count 0 / fit
// cap / length <= 0.01 filtering every span): the return
// contour flies its first segment diagonal from tabHeight,
// extra hypot(seg, tabThick) - seg < tabThick, priced at
// the tabThick/feed bound (tabbedplaced0 precedent); later
// coincident placed-0 contours end/start flat at zBot.
// Generator probe (battery §0): duplicate 10 mm squares
// fly 9 tabThick verticals vs 8 distinct (+1, not +2);
// A,B,A flies 13 vs 12 A,B,C; full-coverage duplicate
// flies 0; placed-0 duplicate flies 1 diagonal drop.
//
// Provability: loops[].start_mm is the design start, the
// flown contour start is start_mm - wallOff*offset_mm
// (exitanchor), so equal start_mm AND equal finite
// offset_mm on the return pair proves coincident contour
// starts at any wallOff. Absent/bogus offsets and
// near-coincident starts prove nothing and price as today.
//
// Each case is a delta against the same starts with
// offsets absent (path+ret and the reposition term are
// identical; the reposition skip itself is
// tabbedcoincidentstart's term and composes additively).
// RED on base by exactly the named drop; controls pass on
// both trees.
//
// Run: bun test lib/pipeline/profile_tab_start_drop.test.ts
import { describe, test, expect } from "bun:test";
import {
  estProfile,
  makeEndmill,
  RAPID_MM_S,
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

function settings(tabs: ToolplanConfig["tabs"]) {
  const st = toolplanSettings({ ...CFG, tabs });
  st._part_z_top = {};
  return st;
}
const stTabs = settings({ count: 4, enabled: true, length_mm: 5, thickness_mm: 1 });
const stOff = settings({ count: 4, enabled: false, length_mm: 5, thickness_mm: 1 });
const stCount0 = settings({ count: 0, enabled: true, length_mm: 5, thickness_mm: 1 });
const stLenTiny = settings({ count: 4, enabled: true, length_mm: 0.01, thickness_mm: 1 });
const stThick10 = settings({ count: 4, enabled: true, length_mm: 5, thickness_mm: 10 });
// EM3.175: feed 15.88, plunge 5.29. EM12.70: feed 30, plunge 10.
const tool = makeEndmill(3.175, stTabs);
const tool127 = makeEndmill(12.7, stTabs);
const DROP = 1 / tool.plunge_mm_s; // tabThick 1 at plunge rate
// Composition (v426tabbedcoincidentstart, cohort A): the
// offsets-present case also skips each coincident cyclic
// pair's bottom reposition (gap 5 + depth 10), so every
// delta below is drop - skips*SKIP, not the drop alone.
const SKIP = 15 / RAPID_MM_S + 15 / tool.plunge_mm_s;
const SKIP127 = 15 / RAPID_MM_S + 15 / tool127.plunge_mm_s;
const DIAG = 1 / tool.feed_mm_s; // placed-0 diagonal bound

type Rec = {
  min_width_mm: number;
  perimeter_mm: number;
  start_mm: [number, number];
  offset_mm?: [number, number];
};
const rec = (x: number, y: number, off?: unknown): Rec =>
  ({
    min_width_mm: 10,
    perimeter_mm: 40,
    start_mm: [x, y],
    ...(off !== undefined ? { offset_mm: off } : {}),
  }) as Rec;
const A = () => rec(0, 0, [1, 0]);
const B = () => rec(30, 0, [1, 0]);

function layer(perim: number, loops: Rec[], contours = loops.length): PlanInputLayer {
  return {
    layer: "THROUGH_CUT",
    operation: "profile",
    part: "P01",
    start_depth: 0,
    cut_depth: 10,
    est: { perimeter_mm: perim, depth_mm: 10, loop_count: contours, loops },
  } as PlanInputLayer;
}
/** Same starts, offsets absent: the unprovable control. */
function absent(loops: Rec[]): Rec[] {
  return loops.map((r) => rec(r.start_mm[0], r.start_mm[1]));
}
function delta(
  perim: number,
  loops: Rec[],
  st = stTabs,
  t = tool,
  contours = loops.length,
): number {
  return (
    estProfile(layer(perim, loops, contours), t, st) -
    estProfile(layer(perim, absent(loops), contours), t, st)
  );
}

// perim 160, EM3.175: tabs count 4 length 5 thick 1,
// contourPerim 140.05, per contour 70.03, placed 2,
// spacing 35.01 > extended 8.175 — first atom outside.
describe("tabbed coincident return-pair start drop", () => {
  test("duplicate loops: +1 drop, not +2", () => {
    expect(delta(160, [A(), A()])).toBeCloseTo(DROP - 2 * SKIP, 9);
  });
  test("return pair only (A,B,A): +1 drop", () => {
    expect(delta(240, [A(), B(), A()])).toBeCloseTo(DROP - SKIP, 9);
  });
  test("consecutive-only coincidence (A,A,B): no drop", () => {
    expect(delta(240, [A(), A(), B()])).toBeCloseTo(-SKIP, 9);
  });
  test("placed-0 duplicate (count 0): diagonal bound once", () => {
    expect(delta(160, [A(), A()], stCount0)).toBeCloseTo(DIAG - 2 * SKIP, 9);
  });
  test("length <= 0.01 duplicate: diagonal bound once", () => {
    expect(delta(160, [A(), A()], stLenTiny)).toBeCloseTo(DIAG - 2 * SKIP, 9);
  });
});

describe("controls: unprovable / no-drop forms price as today", () => {
  test("full-coverage duplicate (first atom in span): no drop", () => {
    // perim 150, EM12.70: tabs count 4, contourPerim
    // 70.21, per contour 35.11, placed 2, spacing 17.55
    // <= extended 17.7 — full coverage.
    expect(delta(150, [A(), A()], stTabs, tool127)).toBeCloseTo(-2 * SKIP127 + 2 * (1 / RAPID_MM_S + 1 / tool127.plunge_mm_s), 9); // skipped full loops lose retract/plunge correction
  });
  test("equal starts, differing offsets: unprovable", () => {
    expect(delta(160, [A(), rec(0, 0, [-1, 0])])).toBeCloseTo(0, 9);
  });
  test("near-coincident return starts 0.0005 apart: unprovable", () => {
    expect(delta(160, [A(), rec(0.0005, 0, [1, 0])])).toBeCloseTo(0, 9);
  });
  test("bogus offsets price as absent, never throw", () => {
    for (const bad of [null, "ab", [1], [1, 1, 1], [Infinity, 0], [NaN, 0], 5, {}]) {
      expect(delta(160, [rec(0, 0, bad), rec(0, 0, bad)])).toBeCloseTo(0, 9);
      expect(delta(160, [A(), rec(0, 0, bad)])).toBeCloseTo(0, 9);
    }
  });
  test("single contour: start drop already in 2n+1, no extra", () => {
    expect(delta(80, [A()])).toBeCloseTo(0, 9);
  });
  test("loops count mismatch: nominal stands", () => {
    expect(delta(160, [A(), B(), A()], stTabs, tool, 2)).toBeCloseTo(0, 9);
  });
  test("tab-less duplicate: no drop", () => {
    expect(delta(160, [A(), A()], stOff)).toBeCloseTo(-2 * SKIP, 9);
  });
  test("thickness >= depth (no tabs flown): no drop", () => {
    expect(delta(160, [A(), A()], stThick10)).toBeCloseTo(-2 * SKIP, 9);
  });
  test("degenerate contourPerim <= 0: no drop", () => {
    expect(delta(10, [A(), A()])).toBeCloseTo(0, 9);
  });
  test("distinct starts: no drop", () => {
    expect(delta(160, [A(), B()])).toBeCloseTo(0, 9);
  });
});
