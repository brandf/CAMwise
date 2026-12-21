// Count-coinciding split+vanish XY perim sum
// (coincidhelicalperim §4.2, v426coincidxyperim): a
// pinched wire splitting into 2 lobes plus a sibling wire
// vanishing at wallOff plus a surviving sibling flies
// perims == contours contours, so the flown count and tab
// distribution are already right — but the XY term still
// charges merged contourPerim (split wire's merged linear
// length + vanished wire's linear share + sibling) on
// every level traversal plus the bottom traversal, instead
// of sum(flown lobe perims). Helical hypot stays on
// loop_rings here (coincidhelicalperim's form, composes at
// stack); the wire-start skip phantom is
// lobestartskip/coincidentfullalign's, untouched.
//
// Census (EM6.35 feed30 plunge10 stepdown3, depth10,
// tabs thick1 len5 count4, gap5; deltas with-record
// minus bare, loop_rings kept; flown perims from
// offsetLoopAll at wallOff; traversals tabbed 3 levels +
// bottom = 4, tab-less 4 + 1 = 5, feed30):
//   C SMALL dumbbell (lobes 6.604x2) + 4x4 vanish +
//     12x12 (22.600): merged 76.703, flown sum 35.809,
//     XY diff -5.453 tabbed / -6.816 tab-less; base
//     delta -0.720 / 0 => -6.173 / -6.816. Null-sibling
//     (12x12 from its ring, 22.600 exact) and +starts
//     identical.
//   Cbig BIG dumbbell (54.635x2) + 4x4 vanish + 20x20
//     (54.600): merged 226.703, flown sum 163.869, base
//     delta 0/0 => -8.378 tabbed / -10.472 tab-less.
//   Cbig at EM12.70 cross-shift (BIG lobes 29.209x2 +
//     20x20 29.200 survive, 4x4 vanishes — still
//     count-coinciding): merged 161.406, flown sum
//     87.617, XY diff -9.839; base -0.520 => -10.359.
// Controls delta unmoved: C at EM3.175 (4x4 survives,
// split-no-vanish already priced, +15.900), C at
// EM12.70 (all vanish, +0.120), split-no-vanish
// +4.972, vanish-only 0, perims>contours split+vanish
// -0.800 and perims<contours -0.700 (splitvanishflown
// domain), single-lobe-per-wire recorded 0, UNEQ+R12
// recorded no-vanish 0, absent/NaN/huge/incomplete/
// null-without-rings/outer 0. Stored bench jobs carry
// no loop_outlines (0/5 job.json) — five-job delta
// expected zero, none invented.
//
// Run: bun test lib/pipeline/profile_coincid_xy_perim.test.ts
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
const stNoTabs = settings({ count: 4, enabled: false, length_mm: 5, thickness_mm: 1 });
const tool = makeEndmill(6.35, stTabs); // feed 30 plunge 10
const tool3175 = makeEndmill(3.175, stTabs);
const tool127 = makeEndmill(12.7, stTabs);

type Pt = [number, number];
function dumbbell(S: number, w: number, g: number): Pt[] {
  const y0 = (S - w) / 2, y1 = (S + w) / 2, x1 = S + g, x2 = 2 * S + g;
  return [[0, 0], [S, 0], [S, y0], [x1, y0], [x1, 0], [x2, 0], [x2, S], [x1, S], [x1, y1], [S, y1], [S, S], [0, S]];
}
const rect = (x: number, y: number, w: number, h: number): Pt[] =>
  [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const records = (pts: Pt[]): OutlineSegRecord[] =>
  pts.map((p, i) => {
    const q = pts[(i + 1) % pts.length]!;
    return ["L", p[0], p[1], q[0], q[1]] as OutlineSegRecord;
  });
const SMALL = dumbbell(8, 1, 8); // perim 78, lobes 6.604x2
const BIG = dumbbell(20, 2, 20); // perim 196, lobes 54.635x2
const R4 = rect(40, 0, 4, 4);
const R12 = rect(50, 0, 12, 12);
const R20 = rect(70, 0, 20, 20);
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

const C_RINGS = [
  { perim_mm: 78, shrink: 4.566, notches: [], collapse_mm: 4 },
  { perim_mm: 16, shrink: 8, notches: [], collapse_mm: 2 },
  { perim_mm: 48, shrink: 8, notches: [], collapse_mm: 6 },
];
const C = layer(142, {
  loop_count: 3, shrink: 20.566, loop_rings: C_RINGS,
  loop_outlines: [records(SMALL), records(R4), records(R12)],
});

describe("estProfile: count-coinciding split+vanish XY over lobe perim sum", () => {
  // Composed (suite-debt chunk22): C == A recorded exactly
  // (vanish wire 0 both sides); entry rapids exact
  // path 50.0049/ret 50 independently computed.
  test("C tabbed: delta +3.066 composed (= A recorded)", () => {
    expect(delta(C)).toBeCloseTo(3.066341, 6);
  });
  test("C tab-less: delta +5.415 composed", () => {
    expect(delta(C, tool, stNoTabs)).toBeCloseTo(5.414715, 6);
  });
  test("C null sibling priced from ring: delta -1.734 composed (= A null)", () => {
    const L = layer(142, {
      loop_count: 3, shrink: 20.566, loop_rings: C_RINGS,
      loop_outlines: [records(SMALL), records(R4), null],
    });
    expect(delta(L)).toBeCloseTo(-1.734047, 6);
  });
  test("C with wire starts: delta -2.534 composed (= A starts)", () => {
    const L = layer(142, {
      loop_count: 3, shrink: 20.566, loop_rings: C_RINGS,
      loop_outlines: [records(SMALL), records(R4), records(R12)],
      loops: [
        { perimeter_mm: 78, start_mm: [0, 0] },
        { perimeter_mm: 16, start_mm: [40, 0] },
        { perimeter_mm: 48, start_mm: [50, 0] },
      ],
    });
    expect(delta(L)).toBeCloseTo(-2.533659, 6);
  });
  test("Cbig tabbed/tab-less: delta +3.667 / +5.379 composed (= D2)", () => {
    const L = layer(292, {
      loop_count: 3, shrink: 20.566,
      loop_rings: [
        { perim_mm: 196, shrink: 4.566, notches: [], collapse_mm: 10 },
        { perim_mm: 16, shrink: 8, notches: [], collapse_mm: 2 },
        { perim_mm: 80, shrink: 8, notches: [], collapse_mm: 10 },
      ],
      loop_outlines: [records(BIG), records(R4), records(R20)],
    });
    expect(delta(L)).toBeCloseTo(3.666763, 6);
    expect(delta(L, tool, stNoTabs)).toBeCloseTo(5.379142, 6);
  });
  test("cross-shift Cbig EM12.70: delta -1.753 composed (= D2 EM12.70)", () => {
    const L = layer(292, {
      loop_count: 3, shrink: 20.566,
      loop_rings: [
        { perim_mm: 196, shrink: 4.566, notches: [], collapse_mm: 10 },
        { perim_mm: 16, shrink: 8, notches: [], collapse_mm: 2 },
        { perim_mm: 80, shrink: 8, notches: [], collapse_mm: 10 },
      ],
      loop_outlines: [records(BIG), records(R4), records(R20)],
    });
    expect(delta(L, tool127)).toBeCloseTo(-1.753451, 6);
  });
  // pin + XY -14.157257 + entry +7.626597 exact.
  test("cross-shift control C EM3.175: delta +9.369 composed", () => {
    expect(delta(C, tool3175)).toBeCloseTo(9.369031, 6);
  });
  test("cross-shift control C EM12.70: all vanish, delta -17.301 (with = 0)", () => {
    expect(delta(C, tool127)).toBeCloseTo(-17.301476, 6);
  });
  // Drain stack3 composition: splitxyperim prices this
  // form, delta -1.734047 exact (was +4.971871 scope pin).
  test("control split-no-vanish: delta -1.734 composed", () => {
    const L = layer(126, {
      loop_count: 2, shrink: 12.566,
      loop_rings: [C_RINGS[0], C_RINGS[2]],
      loop_outlines: [records(SMALL), null],
    });
    expect(delta(L)).toBeCloseTo(-1.734047, 6);
  });
  // Drain stack3 composition: 8.9e-16 float residue on
  // this delta-0 form; pin close, not exact.
  test("control vanish-only (no split): delta 0 (float residue)", () => {
    const L = layer(64, {
      loop_count: 2, shrink: 16,
      loop_rings: [C_RINGS[1], C_RINGS[2]],
      loop_outlines: [records(R4), records(R12)],
    });
    expect(delta(L)).toBeCloseTo(0, 9);
  });
  test("control perims>contours split+vanish: delta -1.027 composed (survivor exact)", () => {
    const L = layer(172, {
      loop_count: 3, shrink: 17.132,
      loop_rings: [C_RINGS[0], C_RINGS[0], C_RINGS[1]],
      loop_outlines: [records(SMALL), records(SMALL), records(R4)],
    });
    expect(delta(L)).toBeCloseTo(-1.027104, 6);
  });
  // with == SMALL-alone with exact; bare +0.200 nominal.
  test("control perims<contours split+vanish: delta +1.126 composed", () => {
    const L = layer(110, {
      loop_count: 3, shrink: 20.566,
      loop_rings: [C_RINGS[0], C_RINGS[1], C_RINGS[1]],
      loop_outlines: [records(SMALL), records(R4), records(R4)],
    });
    expect(delta(L)).toBeCloseTo(1.126415, 6);
  });
  // Drain stack3 composition: 3.6e-15 float residue on
  // this delta-0 form; pin close, not exact.
  test("control single-lobe-per-wire recorded: delta 0 (float residue)", () => {
    const L = layer(96, {
      loop_count: 2, shrink: 16,
      loop_rings: [C_RINGS[2], C_RINGS[2]],
      loop_outlines: [records(R12), records(R12)],
    });
    expect(delta(L)).toBeCloseTo(0, 9);
  });
  // Drain stack3 composition: novanishxyperim prices this
  // form; composed -9.449096.
  test("control recorded no-vanish UNEQ+R12: delta -9.449 composed (scope pin)", () => {
    const L = layer(188, {
      loop_count: 2, shrink: 12.566,
      loop_rings: [
        { perim_mm: 140, shrink: 4.566, notches: [], collapse_mm: 7 },
        C_RINGS[2],
      ],
      loop_outlines: [records(UNEQ), records(R12)],
    });
    expect(delta(L)).toBeCloseTo(-9.449096, 6);
  });
  test("hostile NaN record: delta 0 exact", () => {
    const bad = records(SMALL).map((r) => [...r]) as OutlineSegRecord[];
    (bad[0] as unknown[])[1] = Number.NaN;
    const L = layer(142, {
      loop_count: 3, shrink: 20.566, loop_rings: C_RINGS,
      loop_outlines: [bad, records(R4), records(R12)],
    });
    expect(delta(L)).toBe(0);
  });
  test("hostile huge coordinates: delta 0 exact", () => {
    const huge = records(SMALL).map((r) =>
      (r as unknown[]).map((v, i) => (i === 0 ? v : (v as number) * 1e9)),
    ) as OutlineSegRecord[];
    const L = layer(142, {
      loop_count: 3, shrink: 20.566, loop_rings: C_RINGS,
      loop_outlines: [huge, records(R4), records(R12)],
    });
    expect(delta(L)).toBe(0);
  });
  test("hostile incomplete record: delta 0 exact", () => {
    expect(delta(layer(142, { loop_count: 3, loop_outlines: [records(SMALL)] }))).toBe(0);
  });
  test("hostile null wire without loop_rings: delta 0 exact", () => {
    const L = layer(142, {
      loop_count: 3,
      loop_outlines: [records(SMALL), records(R4), null],
    });
    expect(delta(L)).toBe(0);
  });
  test("hostile outer profile carrying the field: delta 0 exact", () => {
    const L = layer(142, {
      loop_count: 3, shrink: 20.566, loop_rings: C_RINGS,
      loop_outlines: [records(SMALL), records(R4), records(R12)],
    }, "PROFILE_THRU");
    expect(delta(L)).toBe(0);
  });
});
