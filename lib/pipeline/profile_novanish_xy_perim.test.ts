// Recorded no-vanish XY contourPerim
// (splitvanishxyperim §4.2 first sub-form,
// v426novanishxyperim): estProfile XY traversals
// (levels + bottom) charge the merged contourPerim =
// perim - shrink*wallOff on every count form. On a
// proven recorded no-vanish form (complete
// loop_outlines, perims === contours ===
// survivingWires, one flown contour per wire) that
// charges the merged linear length instead of the
// flown sum(lobe perims) when a pinched wire's
// neck/tail vanishes in the offset. Count-disjoint
// from the sibling XY forms: splitxyperim
// (perims > contours, survivingWires === contours),
// splitvanishxyperim (perims != contours,
// survivingWires < contours), coincidxyperim
// (perims === contours, survivingWires < contours),
// vanish-only/all-vanish (survivingWires < contours,
// profilepartialvanish / tabbedphantomxy domain).
// novanishhelicalperim prices the helical hypot on
// this form, finishnovanishperim the finish helical,
// neither XY; tab distribution already reads the
// exact perims (tabbedlobesplit).
//
// Census (EM6.35 feed30 plunge10 stepdown3, depth10
// gap5, tabs thick1 len5 count4; deltas with-record
// minus bare, loop_rings kept; flown perims from
// offsetLoopAll at wallOff; traversals tabbed 3 levels
// + bottom = 4, tab-less 4 + 1 = 5; XY diff =
// (sum - merged) * traversals / feed):
//   UNEQ+R12 (exact 54.635+22.600, merged 148.103):
//     XY diff -9.449 tabbed / -11.811 tab-less, base
//     delta 0/0. Null-sibling, +wire-starts and
//     coincident starts+offsets identical.
//   TAIL+R12 (exact 6.645+22.600, merged 240.103):
//     XY diff -28.114 / -35.143, base -0.920 tabbed
//     (tab vert already exact) / 0. TAIL single base
//     -0.867, same XY diff. UNEQ single base 0.
//   WIDE neck-8 +R12 EM6.35 (exact 158.600+22.600,
//     merged 192.103): XY diff -1.454, base 0.
//   Cross-shift WIDE+R12 EM3.175 (feed15.88,
//     stepdown1.5875, traversals 7/8, exact
//     171.300+35.300, merged 212.051): XY diff
//     -2.403 / -2.746, base 0.
// Controls exact on base: R12+R20 exact==merged 0;
// split-no-vanish SMALL+null +4.972 (splitxyperim
// domain); count-coinciding C -0.720 (coincidxyperim
// domain); split+vanish A 0 (splitvanishxyperim
// domain); vanish-only D 0; all-vanish F 0; UNEQ+R12
// EM3.175 split +15.901; EM12.70 vanish -1.020;
// NaN/huge/incomplete/null-without-rings/outer 0.
// Stored bench jobs carry no loop_outlines (0/5
// job.json).
//
// Run: bun test lib/pipeline/profile_novanish_xy_perim.test.ts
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
const BIG = dumbbell(20, 2, 20); // perim 196, lobes 54.635x2
const SMALL = dumbbell(8, 1, 8); // perim 78, lobes 6.604x2
const WIDE = dumbbell(20, 8, 20); // perim 184, neck 8: no split
const VAN = rect(0, 0, 4, 4); // perim 16, vanishes at EM6.35
const R12 = rect(50, 0, 12, 12);
const R20 = rect(70, 0, 20, 20);
const UNEQ: Pt[] = [[0, 0], [20, 0], [20, 9], [40, 9], [40, 7], [46, 7], [46, 13], [40, 13], [40, 11], [20, 11], [20, 20], [0, 20]];
const TAIL: Pt[] = [[0, 0], [8, 0], [8, 3], [108, 3], [108, 5], [8, 5], [8, 8], [0, 8]]; // perim 232
const ring = (perim_mm: number, shrink: number, collapse_mm = 6) =>
  ({ perim_mm, shrink, notches: [], collapse_mm });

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

const UNEQ_R12 = (extra: Record<string, unknown> = {}) =>
  layer(188, {
    loop_count: 2, shrink: 12.566,
    loop_rings: [ring(140, 4.566, 7), ring(48, 8)],
    loop_outlines: [records(UNEQ), records(R12)],
    ...extra,
  });
const TAIL_R12 = () =>
  layer(280, {
    loop_count: 2, shrink: 12.566,
    loop_rings: [ring(232, 4.566, 4), ring(48, 8)],
    loop_outlines: [records(TAIL), records(R12)],
  });
const WIDE_R12 = () =>
  layer(232, {
    loop_count: 2, shrink: 12.566,
    loop_rings: [ring(184, 4.566, 10), ring(48, 8)],
    loop_outlines: [records(WIDE), records(R12)],
  });

describe("estProfile: recorded no-vanish XY over lobe perim sum", () => {
  test("UNEQ+R12 tabbed: XY over 77.235, delta -9.449 s", () => {
    expect(delta(UNEQ_R12())).toBeCloseTo(-9.449096, 6);
  });
  test("UNEQ+R12 tab-less: delta -11.811 s", () => {
    expect(delta(UNEQ_R12(), tool, stNoTabs)).toBeCloseTo(-11.811371, 6);
  });
  test("UNEQ+R12 null-sibling: delta -9.449 s", () => {
    expect(delta(UNEQ_R12({ loop_outlines: [records(UNEQ), null] })))
      .toBeCloseTo(-9.449096, 6);
  });
  test("UNEQ+R12 with wire starts: starts unmoved, delta -9.449 s", () => {
    const L = UNEQ_R12({
      loops: [
        { perimeter_mm: 140, start_mm: [0, 0] },
        { perimeter_mm: 48, start_mm: [50, 0] },
      ],
    });
    expect(delta(L)).toBeCloseTo(-9.449096, 6);
  });
  test("hostile: UNEQ+R12 coincident starts+offsets, delta -9.449 s", () => {
    const L = UNEQ_R12({
      loops: [
        { perimeter_mm: 140, start_mm: [0, 0], offset_mm: [1, 0] },
        { perimeter_mm: 48, start_mm: [0, 0], offset_mm: [1, 0] },
      ],
    });
    expect(delta(L)).toBeCloseTo(-9.449096, 6);
  });
  test("TAIL+R12 tabbed: -0.920 tab vert + XY -28.114 s", () => {
    expect(delta(TAIL_R12())).toBeCloseTo(-29.034378, 6);
  });
  test("TAIL+R12 tab-less: delta -35.143 s", () => {
    expect(delta(TAIL_R12(), tool, stNoTabs)).toBeCloseTo(-35.142973, 6);
  });
  test("TAIL single contour: -0.867 tab vert + XY -28.114 s", () => {
    const L = layer(232, {
      shrink: 4.566, loop_rings: [ring(232, 4.566, 4)],
      loop_outlines: [records(TAIL)],
    });
    expect(delta(L)).toBeCloseTo(-28.981045, 6);
  });
  test("UNEQ single with shrink: delta -9.449 s", () => {
    const L = layer(140, {
      shrink: 4.566, loop_rings: [ring(140, 4.566, 7)],
      loop_outlines: [records(UNEQ)],
    });
    expect(delta(L)).toBeCloseTo(-9.449096, 6);
  });
  test("WIDE+R12 EM6.35 no-split: delta -1.454 s", () => {
    expect(delta(WIDE_R12())).toBeCloseTo(-1.453727, 6);
  });
  test("cross-shift: WIDE+R12 EM3.175, -2.403 / -2.746 s", () => {
    expect(delta(WIDE_R12(), tool3175)).toBeCloseTo(-2.403043, 6);
    expect(delta(WIDE_R12(), tool3175, stNoTabs)).toBeCloseTo(-2.746335, 6);
  });
  test("control: R12+R20 recorded exact==merged delta 0", () => {
    const L = layer(128, {
      loop_count: 2, shrink: 16,
      loop_rings: [ring(48, 8), ring(80, 8, 10)],
      loop_outlines: [records(R12), records(R20)],
    });
    expect(delta(L)).toBeCloseTo(0, 9);
  });
  // Drain stack3 composition: splitxyperim (same stack)
  // prices this form, delta -1.734047 exact (was +4.971871
  // scope pin; XY diff -6.705918).
  test("control: split-no-vanish SMALL+null (splitxyperim domain) -1.734 composed", () => {
    const L = layer(126, {
      loop_count: 2, shrink: 12.566,
      loop_rings: [ring(78, 4.566, 4), ring(48, 8)],
      loop_outlines: [records(SMALL), null],
    });
    expect(delta(L)).toBeCloseTo(-1.734047, 6);
  });
  test("control: count-coinciding C null delta -1.734 composed (= A null)", () => {
    const L = layer(142, {
      loop_count: 3, shrink: 20.566,
      loop_rings: [ring(78, 4.566, 4), ring(16, 8, 2), ring(48, 8)],
      loop_outlines: [records(SMALL), records(VAN), null],
    });
    expect(delta(L)).toBeCloseTo(-1.734047, 6);
  });
  // Survivor equivalence exact: with/bare == BIG+SMALL.
  test("control: split+vanish A delta +0.682 composed (survivor exact)", () => {
    const L = layer(290, {
      loop_count: 3, shrink: 17.132,
      loop_rings: [ring(196, 4.566), ring(78, 4.566), ring(16, 8, 2)],
      loop_outlines: [records(BIG), records(SMALL), records(VAN)],
    });
    expect(delta(L)).toBeCloseTo(0.682108, 6);
  });
  // Drain stack3 composition: 8.9e-16 float residue on
  // this delta-0 form; pin close, not exact.
  test("control: vanish-only D (no split) delta 0 (float residue)", () => {
    const L = layer(64, {
      loop_count: 2, shrink: 16,
      loop_rings: [ring(16, 8, 2), ring(48, 8)],
      loop_outlines: [records(VAN), records(R12)],
    });
    expect(delta(L)).toBeCloseTo(0, 9);
  });
  // Recorded all-vanish with = 0 (chunk22 fix); bare
  // merged phantom 10.400236.
  test("control: all-vanish F delta -10.400 (with = 0 flown)", () => {
    const L = layer(32, {
      loop_count: 2, shrink: 16,
      loop_rings: [ring(16, 8, 2), ring(16, 8, 2)],
      loop_outlines: [records(VAN), records(rect(50, 0, 4, 4))],
    });
    expect(delta(L)).toBeCloseTo(-10.400236, 6);
  });
  // pin + XY -23.725809 + entry +9.438020 exact.
  test("control cross-shift: UNEQ+R12 EM3.175 split, delta +1.614 composed", () => {
    expect(delta(UNEQ_R12(), tool3175)).toBeCloseTo(1.613627, 6);
  });
  // R12 vanishes, UNEQ lobe 29.209 survives; with 7.523
  // vs UNEQ-only 7.515 survivor form.
  test("control cross-shift: UNEQ+R12 EM12.70, delta -19.043 composed", () => {
    expect(delta(UNEQ_R12(), tool127)).toBeCloseTo(-19.043436, 6);
  });
  test("hostile: NaN record falls back byte-identical", () => {
    const bad = records(UNEQ).map((r) => [...r]) as OutlineSegRecord[];
    (bad[0] as unknown[])[1] = Number.NaN;
    const L = layer(188, {
      loop_count: 2, shrink: 12.566,
      loop_rings: [ring(140, 4.566, 7), ring(48, 8)],
      loop_outlines: [bad, records(R12)],
    });
    expect(delta(L)).toBe(0);
  });
  test("hostile: huge coordinates fall back byte-identical", () => {
    const huge = records(UNEQ).map((r) =>
      (r as unknown[]).map((v, i) => (i === 0 ? v : (v as number) * 1e9)),
    ) as OutlineSegRecord[];
    const L = layer(188, {
      loop_count: 2,
      loop_outlines: [huge, records(R12)],
    });
    expect(delta(L)).toBe(0);
  });
  test("hostile: incomplete record (length != loop_count) falls back", () => {
    const L = layer(188, {
      loop_count: 2,
      loop_outlines: [records(UNEQ)],
    });
    expect(delta(L)).toBe(0);
  });
  test("hostile: null wire without loop_rings falls back", () => {
    const L = layer(188, {
      loop_count: 2,
      loop_outlines: [records(UNEQ), null],
    });
    expect(delta(L)).toBe(0);
  });
  test("hostile: outer profile carrying the field is ignored", () => {
    const L = layer(188, {
      loop_count: 2, shrink: 12.566,
      loop_rings: [ring(140, 4.566, 7), ring(48, 8)],
      loop_outlines: [records(UNEQ), records(R12)],
    }, "PROFILE_THRU");
    expect(delta(L)).toBe(0);
  });
});
