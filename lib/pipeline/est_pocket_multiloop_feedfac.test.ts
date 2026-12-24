// Multi-loop slot inter-ring feed factor (v426multiloopfeedfac,
// elsemultiloopmarch §4.4 second clause): ringFeedFactor reads
// the merged corner_angles_deg concat as a single loop — the
// LAST loop's first-vertex angle — and the slot branch applies
// it to the merged gap count (rings-1 from min_width), so a
// multi-loop slot's inter-ring feed is order-dependent and
// under-counted. The generator feeds between consecutive ring
// starts per loop: gaps_i * pitch * fac_i, fac_i =
// 1/sin(firstAngle_i/2) = |offset_mm_i| (the classifier's
// offset direction v = fac*bisector, capped at 4, exitanchor).
// Census on base 92adf0bd (EM6.35 feed 30 plunge 10 stepover
// 2.54 stepdown 3, depth 3 unless noted; flown = pocketRings
// ring-start distances):
//   rect 200x20: 3 rings, flown feed 7.184205 mm/level
//     (2 gaps * 2.54 * sqrt2); rect 200x36: 6 rings,
//     17.960512 (5 gaps); trap 180/200x20 first angle 135:
//     3 rings, 5.498552 (2 * 2.54 * 1.082392).
//   A rect20+rect20 (slotR 0.909): base feedT prices ONE
//     loop's gaps (2*2.54*sqrt2/30 = 0.239473) for two flown
//     loops (0.478947); est 110.256197 -> 110.495671.
//   B rect36+rect20 (slotR 1.228): flown gaps 5+2, base
//     merged min_width gaps 2; est 114.522838 -> 115.121522
//     (+5*2.54*sqrt2/30 = +0.598684).
//   C trap+rect vs rect+trap (slotR 0.898): same geometry,
//     base est differs by loop order alone (109.689990 vs
//     109.633801, merged fac sqrt2 vs 1.082392); per-loop
//     feed (2*2.54*|v_trap| + 2*2.54*sqrt2)/30 with
//     |v_trap| = hypot(0.414,-1) = 1.082310 (3dp record)
//     makes both 109.873261 exactly. Depth 8 (3 levels):
//     feed delta triples, order gap 0.168565 -> 0.
// Controls (byte-identical to base): absent/hostile offset_mm
// (merged form), ledge notch on a loop (filled runs stand
// down whole), single loop, else-branch multi-loop (pure MRR
// in this base; the else march composes on stack), a dead
// loop (collapse 2 <= toolR: gaps 0, per-loop feed equals the
// merged form), hostile collapse 9999 (length-bound cap),
// cross-shift JSON round-trip.
//
// Run: bun test lib/pipeline/est_pocket_multiloop_feedfac.test.ts
import { describe, test, expect } from "bun:test";
import { estPocket, makeEndmill, toolplanSettings } from "./toolplan.ts";
import { pocketRings } from "../execution/toolpaths.ts";
import { segStart } from "../geometry/loops.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  adaptive_clearing: false, // v428fullpasspinsweep: conventional-model pins; adaptive default-ON reprices morph pockets x1.1/chip-factor (fullpass_pin_sweep.test.ts)
  feed_mm_s: null, finish_allowance_mm: 0.5, finish_corners: true,
  max_corner_radius_mm: null, max_plans: 3, plunge_mm_s: null,
  spindle_rpm: 20000, standard_endmills_in: [0.25],
  standard_endmills_mm: [1], stepdown_mm: 3, stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6, max_endmill_floor_mm: 6.35,
} as ToolplanConfig;
const st = toolplanSettings(CFG);
st._part_z_top = {};
const tool = makeEndmill(6.35, st); // feed 30, plunge 10, stepover 2.54, stepdown 3

const R20 = { perim_mm: 440, shrink: 8, notches: [] as never[], collapse_mm: 10.026, start_mm: [0, 0] as [number, number], offset_mm: [-1, -1] as [number, number] };
const R20b = { ...R20, start_mm: [0, 100] as [number, number] };
const R36 = { perim_mm: 472, shrink: 8, notches: [] as never[], collapse_mm: 18.026, start_mm: [0, 0] as [number, number], offset_mm: [-1, -1] as [number, number] };
const TRAP = { perim_mm: 428.284, shrink: 9.657, notches: [] as never[], collapse_mm: 10.026, start_mm: [180, 0] as [number, number], offset_mm: [0.414, -1] as [number, number] };
const rA = [90, 90, 90, 90];
const tA = [45, 90, 90, 135];

function layer(recs: unknown[], angles: number[], area: number, depth = 3, minW = 20) {
  const rs = recs as { perim_mm: number; shrink: number }[];
  return {
    layer: "POCKET_D3.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: depth,
    est: {
      area_mm2: area,
      perimeter_mm: rs.reduce((s, r) => s + r.perim_mm, 0),
      shrink: rs.reduce((s, r) => s + r.shrink, 0),
      loop_count: rs.length,
      bbox_mm: [0, 0, 200, 120],
      depth_mm: depth,
      notches: [],
      min_width_mm: minW,
      corner_angles_deg: angles,
      loop_rings: recs,
    },
  } as Parameters<typeof estPocket>[0];
}
const est = (l: ReturnType<typeof layer>) => estPocket(l, tool, st);

function flownFeedMm(pts: [number, number][]): { rings: number; feedMm: number } {
  const segs = pts.map((p, i) => {
    const q = pts[(i + 1) % pts.length]!;
    return { kind: "line" as const, p1: { x: p[0], y: p[1] }, p2: { x: q[0], y: q[1] } };
  });
  const outer = { loop: { layer: "", segs, closed: true }, pts: pts.map((p) => ({ x: p[0], y: p[1] })), islands: [] };
  const r = pocketRings(outer as Parameters<typeof pocketRings>[0], 3.175, tool.stepover_mm, 3.175);
  const starts = r.rings.map((x) => segStart(x.segs![0]!));
  let d = 0;
  for (let i = 1; i < starts.length; i++) d += Math.hypot(starts[i]!.x - starts[i - 1]!.x, starts[i]!.y - starts[i - 1]!.y);
  return { rings: r.rings.length, feedMm: d };
}

describe("multi-loop slot per-loop inter-ring feed factor", () => {
  test("generator flown feed per loop (premise)", () => {
    expect(flownFeedMm([[0, 0], [200, 0], [200, 20], [0, 20]])).toEqual({ rings: 3, feedMm: expect.closeTo(7.184204896855324, 12) });
    expect(flownFeedMm([[0, 0], [200, 0], [200, 36], [0, 36]]).feedMm).toBeCloseTo(17.96051224213831, 12);
    expect(flownFeedMm([[180, 0], [200, 20], [0, 20], [0, 0]]).feedMm).toBeCloseTo(5.49855237748536, 12);
  });

  test("A rect20+rect20: both loops' gaps priced", () => {
    expect(est(layer([R20, R20b], [...rA, ...rA], 8000))).toBeCloseTo(110.495670572654, 9);
    expect(est(layer([R20, R20b], [...rA, ...rA], 8000, 8))).toBeCloseTo(281.926609731672, 9);
  });

  test("B rect36+rect20: per-loop gap counts from collapse", () => {
    expect(est(layer([R36, R20b], [...rA, ...rA], 11200))).toBeCloseTo(115.121521561635, 9);
  });

  test("C trap+rect order-invariant", () => {
    const a = est(layer([TRAP, R20b], [...tA, ...rA], 7800));
    const b = est(layer([R20b, TRAP], [...rA, ...tA], 7800));
    expect(a).toBeCloseTo(109.873261155649, 9);
    expect(b).toBeCloseTo(109.873261155649, 9);
    const a8 = est(layer([TRAP, R20b], [...tA, ...rA], 7800, 8));
    const b8 = est(layer([R20b, TRAP], [...rA, ...tA], 7800, 8));
    expect(a8 - b8).toBeCloseTo(0, 9);
  });

  test("controls byte-identical to base", () => {
    const noOff = [{ ...R20, offset_mm: undefined }, { ...R20b, offset_mm: undefined }];
    expect(est(layer(noOff, [...rA, ...rA], 8000))).toBeCloseTo(110.256197076092, 9);
    expect(est(layer([{ ...R20, offset_mm: [100, 0] }, R20b], [...rA, ...rA], 8000))).toBeCloseTo(110.256197076092, 9);
    expect(est(layer([{ ...R20, offset_mm: [0, 0] }, R20b], [...rA, ...rA], 8000))).toBeCloseTo(110.256197076092, 9);
    expect(est(layer([{ ...R20, offset_mm: [Number.NaN, 0] }, R20b], [...rA, ...rA], 8000))).toBeCloseTo(110.256197076092, 9);
    // Ledge notch: stand-down, base value (filled tail/entry
    // terms already price the notch on base: 96.436197).
    expect(est(layer([{ ...R20, notches: [{ width_mm: 4, mouth_mm: 4, orig_mm: 12, bbox_mm: [98, 0, 102, 4] }] }, R20b], [...rA, ...rA], 8000))).toBeCloseTo(96.436197076092, 9);
    expect(est(layer([R20], rA, 4000))).toBeCloseTo(54.347835286327, 9);
    expect(est(layer([R20, R20b], [...rA, ...rA], 8000, 3, 60))).toBeCloseTo(110.495670572654, 9); // HEAD else-march composes: march+per-loop feed, not pure MRR
    expect(est(layer([{ ...R20, collapse_mm: 2 }, R20b], [...rA, ...rA], 8000))).toBeCloseTo(93.776197076092, 9);
  });

  test("hostile collapse 9999 length-bound capped, finite", () => {
    const v = est(layer([{ ...R20, collapse_mm: 9999 }, R20b], [...rA, ...rA], 8000));
    expect(Number.isFinite(v)).toBe(true);
    // Length bound: rings while 3.175+k*2.54 < 440/8=55 -> k<=20,
    // gaps 20 for loop A + 2 for loop B vs merged 2: delta
    // (20+2-2)*2.54*sqrt2/30 = 2.394735 over base A.
    expect(v).toBeCloseTo(110.256197076092 + (20 * 2.54 * Math.SQRT2) / 30, 9);
  });

  test("cross-shift JSON round-trip identical", () => {
    const l = layer([TRAP, R20b], [...tA, ...rA], 7800);
    const rt = JSON.parse(JSON.stringify(l)) as ReturnType<typeof layer>;
    expect(est(rt)).toBe(est(l));
    expect(est(l)).toBe(est(l));
  });
});
