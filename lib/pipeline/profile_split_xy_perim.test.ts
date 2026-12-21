// Split-no-vanish XY perim sum (coincidxyperim §4.2 first
// sub-form, v426splitxyperim): a pinched wire splitting
// into lobes with every wire surviving (perims > contours,
// survivingWires === contours) already flies the lobe
// contours for entry/helical/tab terms (tabbedlobeentry /
// tabbedlobesplit), but the XY term still charges merged
// contourPerim = perim - shrink*wallOff on every level
// traversal plus the bottom traversal, instead of
// sum(flown lobe perims). tabbedperloopperim distributes
// tabs over per-loop contours and leaves XY merged;
// coincidxyperim prices only the count-coinciding
// split+vanish form. Helical hypot already reads lobe
// perims here; its delta hypot(c)-c is independent of the
// XY base, so the terms compose disjointly.
//
// Census (EM6.35 feed30 plunge10 stepdown3, depth10, tabs
// thick1 len5 count4, gap5; deltas with-record minus bare,
// loop_rings kept; flown perims from offsetLoopAll at
// wallOff; traversals tabbed 3 levels + bottom = 4,
// tab-less 4 + 1 = 5):
//   A SMALL dumbbell (lobes 6.604x2) + 12x12 null/recorded
//     sibling (22.600): merged 86.103, flown sum 35.809,
//     XY diff -6.706 tabbed / -8.382 tab-less; base delta
//     +4.972 / +7.597 => -1.734 / -0.786. Recorded-sibling
//     and +wire-starts forms identical base.
//   B SMALL alone: merged 63.503, sum 13.209, same XY
//     diff; base +7.192 / +9.597 => +0.486 / +1.214.
//   D BIG dumbbell (54.635x2) alone: merged 181.503, sum
//     109.269, XY diff -9.631 / -12.039; base +7.519 /
//     +9.520 => -2.112 / -2.519. BIG + 20x20 (54.600):
//     merged 236.103, sum 163.869, base +5.619 / +7.520
//     => -4.012 / -4.519.
//   E cross-shift C (SMALL + 4x4 + 12x12) at EM3.175
//     (feed15.88, stepdown1.5, wallOff1.5875; traversals
//     tabbed 6 levels + bottom = 7, tab-less 7 + 1 = 8):
//     every wire survives, SMALL lobes 19.317x2 + 3.300 +
//     35.300 = 77.235, merged 109.351, XY diff -14.157
//     tabbed / -16.180 tab-less; base +15.900 / +19.160
//     => +1.742 / +2.980. SMALL alone at EM3.175: merged
//     70.751, sum 38.635, base +19.046 => +4.889.
// Controls delta unmoved: count-coinciding C EM6.35
// -0.720 (coincidxyperim domain), C EM12.70 all-vanish
// +0.120, vanish-only 0, perims>contours split+vanish
// -0.800 and perims<contours -0.700 (splitvanishflown
// domain), single-lobe-per-wire 0, UNEQ+R12 recorded
// no-vanish 0, NaN/huge/incomplete/null-without-rings/
// outer 0. Stored bench jobs carry no loop_outlines
// (0/5 job.json) — five-job delta expected zero.
//
// Run: bun test lib/pipeline/profile_split_xy_perim.test.ts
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
const tool3175 = makeEndmill(3.175, stTabs); // feed 15.88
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
const A = layer(126, {
  loop_count: 2, shrink: 12.566,
  loop_rings: [C_RINGS[0], C_RINGS[2]],
  loop_outlines: [records(SMALL), null],
});
const C = layer(142, {
  loop_count: 3, shrink: 20.566, loop_rings: C_RINGS,
  loop_outlines: [records(SMALL), records(R4), records(R12)],
});

describe("estProfile: split-no-vanish XY over lobe perim sum", () => {
  test("A tabbed: XY over 6.604+6.604+22.600, delta -1.734 s", () => {
    expect(delta(A)).toBeCloseTo(-1.734047, 6);
  });
  test("A tab-less: delta -0.786 s", () => {
    expect(delta(A, tool, stNoTabs)).toBeCloseTo(-0.785770, 6);
  });
  // Composed (suite-debt chunk22): pin + exact lobe-start
  // entry rapids (path 50.0049/ret 50 vs nominal, +4.800388
  // independently computed from offsetLoopAll starts).
  test("A recorded sibling: delta +3.066 composed (entry exact)", () => {
    const L = layer(126, {
      loop_count: 2, shrink: 12.566,
      loop_rings: [C_RINGS[0], C_RINGS[2]],
      loop_outlines: [records(SMALL), records(R12)],
    });
    expect(delta(L)).toBeCloseTo(3.066341, 6);
  });
  test("A with wire starts: delta -2.534 composed (entry exact)", () => {
    const L = layer(126, {
      loop_count: 2, shrink: 12.566,
      loop_rings: [C_RINGS[0], C_RINGS[2]],
      loop_outlines: [records(SMALL), records(R12)],
      loops: [
        { perimeter_mm: 78, start_mm: [0, 0] },
        { perimeter_mm: 48, start_mm: [50, 0] },
      ],
    });
    expect(delta(L)).toBeCloseTo(-2.533659, 6);
  });
  test("B SMALL alone tabbed/tab-less: delta +1.326 / +2.295 composed", () => {
    const L = layer(78, {
      loop_count: 1, shrink: 4.566, loop_rings: [C_RINGS[0]],
      loop_outlines: [records(SMALL)],
    });
    expect(delta(L)).toBeCloseTo(1.326415, 6);
    expect(delta(L, tool, stNoTabs)).toBeCloseTo(2.294824, 6);
  });
  test("D BIG alone tabbed/tab-less: delta +2.147 / +2.957 composed", () => {
    const L = layer(196, {
      loop_count: 1, shrink: 4.566,
      loop_rings: [{ perim_mm: 196, shrink: 4.566, notches: [], collapse_mm: 10 }],
      loop_outlines: [records(BIG)],
    });
    expect(delta(L)).toBeCloseTo(2.147255, 6);
    expect(delta(L, tool, stNoTabs)).toBeCloseTo(2.956867, 6);
  });
  test("D2 BIG+R20 tabbed/tab-less: delta +3.667 / +5.379 composed", () => {
    const L = layer(276, {
      loop_count: 2, shrink: 12.566,
      loop_rings: [
        { perim_mm: 196, shrink: 4.566, notches: [], collapse_mm: 10 },
        { perim_mm: 80, shrink: 8, notches: [], collapse_mm: 10 },
      ],
      loop_outlines: [records(BIG), records(R20)],
    });
    expect(delta(L)).toBeCloseTo(3.666763, 6);
    expect(delta(L, tool, stNoTabs)).toBeCloseTo(5.379142, 6);
  });
  test("cross-shift E C at EM3.175 all survive: delta +9.369 / +11.811 composed", () => {
    expect(delta(C, tool3175)).toBeCloseTo(9.369031, 6);
    expect(delta(C, tool3175, stNoTabs)).toBeCloseTo(11.810514, 6);
  });
  test("cross-shift F SMALL at EM3.175: delta +6.479 composed", () => {
    const L = layer(78, {
      loop_count: 1, shrink: 4.566, loop_rings: [C_RINGS[0]],
      loop_outlines: [records(SMALL)],
    });
    expect(delta(L, tool3175)).toBeCloseTo(6.478550, 6);
  });
  // Composed: C == A recorded exactly (vanishing R4
  // contributes 0 both sides; survivor equivalence).
  test("control count-coinciding C EM6.35: delta +3.066 composed (= A)", () => {
    expect(delta(C)).toBeCloseTo(3.066341, 6);
  });
  // Recorded all-vanish prices 0 (chunk22 code fix);
  // bare merged phantom 17.301476.
  test("control C EM12.70 all vanish: delta -17.301 (with = 0 flown)", () => {
    expect(delta(C, tool127)).toBeCloseTo(-17.301476, 6);
  });
  // Drain stack3 composition: xy-trio arithmetic leaves a
  // 8.9e-16 float residue on this delta-0 form (HEAD exact
  // 0); pin close, not exact.
  test("control vanish-only (no split): delta 0 (float residue)", () => {
    const L = layer(64, {
      loop_count: 2, shrink: 16,
      loop_rings: [C_RINGS[1], C_RINGS[2]],
      loop_outlines: [records(R4), records(R12)],
    });
    expect(delta(L)).toBeCloseTo(0, 9);
  });
  // Survivor equivalence exact: with/bare == SMALL+SMALL.
  test("control perims>contours split+vanish: delta -1.027 composed", () => {
    const L = layer(172, {
      loop_count: 3, shrink: 17.132,
      loop_rings: [C_RINGS[0], C_RINGS[0], C_RINGS[1]],
      loop_outlines: [records(SMALL), records(SMALL), records(R4)],
    });
    expect(delta(L)).toBeCloseTo(-1.027104, 6);
  });
  test("control perims<contours split+vanish: delta +1.126 composed (survivor exact)", () => {
    const L = layer(110, {
      loop_count: 3, shrink: 20.566,
      loop_rings: [C_RINGS[0], C_RINGS[1], C_RINGS[1]],
      loop_outlines: [records(SMALL), records(R4), records(R4)],
    });
    expect(delta(L)).toBeCloseTo(1.126415, 6);
  });
  // Drain stack3 composition: novanishxyperim arithmetic
  // leaves a 3.6e-15 float residue on this delta-0 form.
  test("control single-lobe-per-wire recorded: delta 0 (float residue)", () => {
    const L = layer(96, {
      loop_count: 2, shrink: 16,
      loop_rings: [C_RINGS[2], C_RINGS[2]],
      loop_outlines: [records(R12), records(R12)],
    });
    expect(delta(L)).toBeCloseTo(0, 9);
  });
  // Drain stack3 composition: novanishxyperim prices this
  // recorded no-vanish form; composed -9.449096.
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
    const L = layer(126, {
      loop_count: 2, shrink: 12.566,
      loop_rings: [C_RINGS[0], C_RINGS[2]],
      loop_outlines: [bad, records(R12)],
    });
    expect(delta(L)).toBe(0);
  });
  test("hostile huge coordinates: delta 0 exact", () => {
    const huge = records(SMALL).map((r) =>
      (r as unknown[]).map((v, i) => (i === 0 ? v : (v as number) * 1e9)),
    ) as OutlineSegRecord[];
    const L = layer(126, {
      loop_count: 2, shrink: 12.566,
      loop_rings: [C_RINGS[0], C_RINGS[2]],
      loop_outlines: [huge, records(R12)],
    });
    expect(delta(L)).toBe(0);
  });
  test("hostile incomplete record: delta 0 exact", () => {
    expect(delta(layer(126, { loop_count: 2, loop_outlines: [records(SMALL)] }))).toBe(0);
  });
  test("hostile null wire without loop_rings: delta 0 exact", () => {
    const L = layer(126, {
      loop_count: 2,
      loop_outlines: [records(SMALL), null],
    });
    expect(delta(L)).toBe(0);
  });
  test("hostile outer profile carrying the field: delta 0 exact", () => {
    const L = layer(126, {
      loop_count: 2, shrink: 12.566,
      loop_rings: [C_RINGS[0], C_RINGS[2]],
      loop_outlines: [records(SMALL), records(R12)],
    }, "PROFILE_THRU");
    expect(delta(L)).toBe(0);
  });
});
