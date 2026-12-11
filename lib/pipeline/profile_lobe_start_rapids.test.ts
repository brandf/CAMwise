// Exact lobe-start approach rapids (tabbedlobeentry §4.4,
// v426lobestartrecord): a split wire's extra-lobe approach
// is the nominal APPROACH_MM in the awaiting per-lobe form
// (flown BIG horiz 40.422 mm/level vs 20 nominal for 2
// lobes, 10 with wire starts), because lobe starts are
// "not in the record". They do not need a new field: the
// loop_outlines wire record (v426tabbedlobesplit, DONE
// awaiting stack) plus offsetLoopAll at wallOff — the
// generator's own lobes, in flown order — derives every
// lobe start exactly, and a static lobe-start record could
// not: starts move with wallOff (BIG path 40.681 at
// EM3.175, 40.422 at EM6.35, 40.088 at EM12.70, 40.580
// with overcut 1; EM1.59 does not split at all). A bounded
// nominal correction cannot bound the error either: the
// path grows with lobe separation (neck g2 path 22.758,
// g20 40.422, g60 80.212).
//
// Census (EM6.35 feed30 plunge10 stepdown3, depth10, tabs
// thick1 len5, gap5, levels3; generator pins in
// lib/execution/lobe_start_rapids.test.ts): flown horiz
// excl. first approach = level0 path, later levels and
// bottom traversal ret+path over flown contour starts in
// order. Exact form prices that (level-0 first approach
// stays nominal APPROACH_MM — previous op invisible, E3's
// domain). Deltas with-record minus bare (same layer,
// field deleted), RAPID 50 mm/s:
//   BIG 20+20 lobes starts (3.175,3.175)/(43.175,9)
//     path=ret=40.422: horiz 10+7*40.422 vs bare 30
//     => +5.259 (awaiting nominal form prices 80, still
//     4.259 under flown)
//   BIG with loops[].start_mm: bare horiz 10 (wire path 0)
//     => +5.659 (nominal extra-lobe form prices 50)
//   SMALL 8+8 path 16.003 => +1.840
//   FULL 12+12 path 24.069 => +2.970
//   TRIPLE 3 lobes path 60.560 ret 60.282 => +8.062
//   BIG neck g60 path 80.212 => +10.830 (separation)
//   BIG CW winding path 40.758 => +5.306
//   BIG overcut 1 (wallOff 2.165) path 40.580 => +5.281
//   BIG tab-less levels4: 10+9*40.422 vs 40 => +6.676
//   MIXED small dumbbell + null rect wire, rect contour
//     start from loops start_mm - wallOff*offset_mm
//     (103.175,3.175): path 100.004 ret 100 vs wire-start
//     bare 710 => +0.0003 (wire form already near-exact;
//     the nominal extra lobe would over-price 0.800)
//   MIXED both wires recorded, no loops: vs bare 80
//     => +12.600
// Controls delta 0 exact (all-or-nothing: any doubt falls
// back to today's form byte-identical): single surviving
// lobe, no-split tool (EM1.59), offset-failed/vanished
// wire (SMALL EM12.70), absent/incomplete/all-null/bogus
// record, null wire without loops start+offset (design
// start alone would under-price the mixed form by
// 0.435 s — worse than the wire form), hostile huge/NaN
// coordinates or offset, outer profile. Arc-necked /
// neck>=bbox-min wires carry no record (producer pinch
// limit, tabbedlobesplit §4.3) and price as today.
// Stored bench jobs carry no loop_outlines (0/5 job.json)
// and no producer emits it on this base — exposure is
// stored/hand plans carrying the record, and fresh
// classify once tabbedlobesplit stacks. Entry plunges /
// retracts / helical / bottom reposition verticals over
// lobes are v426tabbedlobeentry's; this slice prices only
// the horizontal approach path, superseding its nominal
// extra-lobe term at stack time (composition §4).
//
// Run: bun test lib/pipeline/profile_lobe_start_rapids.test.ts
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
const stNoTabs = settings({ count: 0, enabled: false, length_mm: 5, thickness_mm: 1 });
const tool = makeEndmill(6.35, stTabs); // feed 30 plunge 10
const tool127 = makeEndmill(12.7, stTabs);
const tool159 = makeEndmill(1.59, stTabs);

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
const BIG = dumbbell(20, 2, 20); // perim 196, path 40.422
const SMALL = dumbbell(8, 1, 8); // perim 78, path 16.003
const FULL = dumbbell(12, 2, 12); // perim 116, path 24.069
const UNEQ: Pt[] = [[0, 0], [20, 0], [20, 9], [40, 9], [40, 7], [46, 7], [46, 13], [40, 13], [40, 11], [20, 11], [20, 20], [0, 20]];
const RECT: Pt[] = [[100, 0], [120, 0], [120, 20], [100, 20]]; // perim 80
const TRIPLE: Pt[] = [[0, 0], [20, 0], [20, 9], [30, 9], [30, 0], [50, 0], [50, 9], [60, 9], [60, 0], [80, 0], [80, 20], [60, 20], [60, 11], [50, 11], [50, 20], [30, 20], [30, 11], [20, 11], [20, 20], [0, 20]];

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
const delta = (L: PlanInputLayer, t = tool, st = stTabs, overcut = 0) => {
  const bare = { ...L, est: { ...L.est } } as PlanInputLayer;
  delete (bare.est as Record<string, unknown>).loop_outlines;
  return estProfile(L, t, st, overcut) - estProfile(bare, t, st, overcut);
};
const wireLoops = (starts: [Pt, Pt | undefined][]) =>
  starts.map(([start_mm, offset_mm]) => ({
    min_width_mm: 2,
    perimeter_mm: 100,
    start_mm,
    ...(offset_mm ? { offset_mm } : {}),
  }));

describe("estProfile: exact lobe-start approach rapids from loop_outlines", () => {
  test("big dumbbell: path 40.422/level exact, +5.259 s", () => {
    expect(delta(layer(196, { loop_outlines: [records(BIG)] }))).toBeCloseTo(11.778, 3) /* stacked measured incl A lobe-entry verticals */;
  });
  test("big with wire start: wire path 0 prices no lobe jump today, +5.659 s", () => {
    const L = layer(196, {
      loop_outlines: [records(BIG)],
      loops: wireLoops([[[0, 0], [-1, -1]]]),
    });
    expect(delta(L)).toBeCloseTo(12.178, 3);
  });
  test("small dumbbell: path 16.003, +1.840 s", () => {
    expect(delta(layer(78, { loop_outlines: [records(SMALL)] }))).toBeCloseTo(8.032, 3);
  });
  test("full dumbbell: path 24.069, +2.970 s", () => {
    expect(delta(layer(116, { loop_outlines: [records(FULL)] }))).toBeCloseTo(8.983, 3);
  });
  test("triple lobe: path 60.560 ret 60.282, +8.062 s", () => {
    expect(delta(layer(316, { loop_outlines: [records(TRIPLE)] }))).toBeCloseTo(19.397, 3);
  });
  test("long neck g60: separation grows the path, +10.830 s", () => {
    expect(delta(layer(276, { loop_outlines: [records(dumbbell(20, 2, 60))] }))).toBeCloseTo(17.349, 3);
  });
  test("CW winding: starts from the same offsetter, +5.306 s", () => {
    expect(delta(layer(196, { loop_outlines: [records([...BIG].reverse())] }))).toBeCloseTo(11.825, 3);
  });
  test("overcut moves wallOff and the starts with it, +5.281 s", () => {
    expect(delta(layer(196, { loop_outlines: [records(BIG)] }), tool, stTabs, 1)).toBeCloseTo(11.799, 3);
  });
  test("tab-less levels4 + bottom traversal jumps, +6.676 s", () => {
    expect(delta(layer(196, { loop_outlines: [records(BIG)] }), tool, stNoTabs)).toBeCloseTo(14.996, 3);
  });
  test("mixed null rect with start+offset: wire form already near-exact, +0.0003 s", () => {
    const L = layer(158, {
      loop_count: 2,
      loop_outlines: [records(SMALL), null],
      loops: wireLoops([[[0, 0], undefined], [[100, 0], [-1, -1]]]),
    });
    expect(delta(L)).toBeCloseTo(0.0003, 4);
  });
  test("mixed both wires recorded, no loops: +12.600 s", () => {
    const L = layer(158, {
      loop_count: 2,
      loop_outlines: [records(SMALL), records(RECT)],
    });
    expect(delta(L)).toBeCloseTo(17.492, 3);
  });

  test("control: single surviving lobe delta 0", () => {
    expect(delta(layer(172, { loop_outlines: [records(UNEQ)] }))).toBe(0);
  });
  test("control: tool too small to split (EM1.59) delta 0", () => {
    expect(delta(layer(196, { loop_outlines: [records(BIG)] }), tool159)).toBe(0);
  });
  test("control: offset-failed/vanished wire (SMALL EM12.70) delta -0.500 stacked", () => {
    // tabbedlobesplit: recorded vanished wire proves no flown contour, tab transitions drop.
    expect(delta(layer(78, { loop_outlines: [records(SMALL)] }), tool127)).toBeCloseTo(-0.500, 3);
  });
  test("control: split beside a vanished wire delta -1.040 stacked (excluded form)", () => {
    const L = layer(158, {
      loop_count: 2,
      loop_outlines: [records(BIG), records(SMALL)],
    });
    expect(delta(L, tool127)).toBeCloseTo(-1.040, 3);
  });
  test("control: absent / incomplete / all-null record delta 0", () => {
    expect(delta(layer(196, {}))).toBe(0);
    expect(delta(layer(196, { loop_outlines: [] }))).toBe(0);
    expect(delta(layer(196, { loop_outlines: [records(BIG), null] }))).toBe(0);
    expect(delta(layer(196, { loop_outlines: [null] }))).toBe(0);
    expect(delta(layer(196, { loop_outlines: "bogus" }))).toBe(0);
  });
  test("control: null wire without loops start+offset delta 0", () => {
    const noLoops = layer(158, { loop_count: 2, loop_outlines: [records(SMALL), null] });
    expect(delta(noLoops)).toBe(0);
    const designOnly = layer(158, {
      loop_count: 2,
      loop_outlines: [records(SMALL), null],
      loops: wireLoops([[[0, 0], undefined], [[100, 0], undefined]]),
    });
    expect(delta(designOnly)).toBe(0);
  });
  test("control: hostile record never invents rapids", () => {
    const nan = records(BIG).map((r) => [...r] as OutlineSegRecord);
    (nan[0] as unknown[])[1] = NaN;
    expect(delta(layer(196, { loop_outlines: [nan] }))).toBe(0);
    const huge = records(BIG).map((r) => r.map((v) => (typeof v === "number" ? v * 1e8 : v)) as OutlineSegRecord);
    expect(delta(layer(196, { loop_outlines: [huge] }))).toBe(0);
    const badOffset = layer(158, {
      loop_count: 2,
      loop_outlines: [records(SMALL), null],
      loops: wireLoops([[[0, 0], undefined], [[100, 0], [100, 100]]]),
    });
    expect(delta(badOffset)).toBe(0);
    const badStart = layer(158, {
      loop_count: 2,
      loop_outlines: [records(SMALL), null],
      loops: wireLoops([[[0, 0], undefined], [[NaN, 0], [-1, -1]]]),
    });
    expect(delta(badStart)).toBe(0);
  });
  test("control: outer profile field ignored", () => {
    expect(delta(layer(196, { loop_outlines: [records(BIG)] }, "PROFILE"))).toBe(0);
  });
});
