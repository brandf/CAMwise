// Filled child runs flatten FORWARD when the chord is
// ledge-safe (filledfirstsegphase §4.3, v426filledchildforward).
//
// The generator's filled-loop traversal (buildPocket) ramps
// down a ledge-clipped run, then flattens forward — first feed
// runEnd -> second vertex, then the rest of the run — whenever
// that chord keeps the clip clearance (toolR - 0.01) from every
// ledge; only a ledge-crossing chord flattens backward. The
// island estimator's filled-child entries (fillednotchrunclip)
// price every run backward: flat = len, entry end = run start.
// A forward run therefore under-prices by
// (|end - v2| - firstSeg)/feed plus the horizontal-rapid delta
// from ending at the run end, where v2 is the run's second
// sampled vertex (clipRing's 2 mm lattice) and firstSeg the
// start -> v2 length. This is the chord-minus-first-seg-excess
// form: pricing len + |end - start| would double-count the
// excess the main filled model over-prices (filledfirstsegphase).
//
// Census (battery_v426filledchildforward_2026-12-10.log §0,
// probe ~/workspace/tmp-scratch/v426filledchildforward/;
// outer circle / island / notched child, EM6.35 feed 30
// plunge 10 stepover 2.54 stepdown 3, gap 5; flown nominal):
//   wide 30x20 slot4 d14: est incr 12.853 vs flown 13.202
//     (6 runs, 3 forward, flat extra 12.664 mm)
//   shallow 16x20 slot4 d6: 4.944 vs 5.050
//   offset slot 30x20: 10.965 vs 11.364
//   tall 24x30 slot4 d10: 14.573 vs 14.627
//   36x28 / EM9.53 40x30 / EM12.70 60x40 (larger hosts):
//     gaps -0.623 / -0.622 / -0.421
//   all-backward controls exact: 30x24 slot3 and 22x22 slot5
//     gap 0.000 — backward pricing is exact where it applies.
//   base 16x20 slot4 d14: 2.461 vs 2.471 (both runs' forward
//     extra is 0; only the end-position horizontals move).
//
// Run: bun test lib/pipeline/filled_child_forward.test.ts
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

const NOTCH = {
  width_mm: 4,
  mouth_mm: 4,
  orig_mm: 32,
  bbox_mm: [48, 46, 52, 60] as [number, number, number, number],
};

function child(extra: Record<string, unknown> = {}) {
  return {
    bbox_mm: [42, 40, 58, 60] as [number, number, number, number],
    perimeter_mm: 100,
    shrink: 8,
    start_mm: [58, 50] as [number, number],
    collapse_mm: 3.026,
    notches: [NOTCH],
    ...extra,
  };
}

function layer(
  childRec?: ReturnType<typeof child>,
  depth = 3,
): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: {
      area_mm2: 3063.053,
      perimeter_mm: 251.327,
      min_width_mm: 15,
      depth_mm: depth,
      corner_angles_deg: [],
      bbox_mm: [10, 10, 90, 90],
      shrink: 6.283,
      loop_count: 1,
      notches: [],
      island_count: 1,
      islands: [
        {
          perim_mm: 157.08,
          bbox_mm: [25, 25, 75, 75] as [number, number, number, number],
          start_mm: [75, 50] as [number, number],
          outward_mm: [1, 0] as [number, number],
        },
      ],
      start_mm: [90, 50],
      winding_ccw: true,
      ...(childRec ? { child_outers: [childRec] } : {}),
    },
  } as PlanInputLayer;
}

const incr = (c: ReturnType<typeof child>, depth = 3) =>
  estPocket(layer(c, depth), tool, st, null, 0, 0) -
  estPocket(layer(undefined, depth), tool, st, null, 0, 0);

const wide = () =>
  child({
    bbox_mm: [35, 40, 65, 60],
    perimeter_mm: 128,
    start_mm: [65, 50],
  });

describe("filled child runs: forward flat when ledge-safe", () => {
  test("wide child prices its forward chords (flown 13.202)", () => {
    // Base 12.853 (backward); forward extra 12.664 mm of flat
    // less the end-position horizontal saving.
    expect(incr(wide())).toBeGreaterThan(13.05);
    expect(incr(wide())).toBeLessThan(13.35);
  });

  test("forward runs re-enter every level (wide, depth 8)", () => {
    // Base 45.655; three levels of forward extra.
    expect(incr(wide(), 8)).toBeGreaterThan(46.3);
  });

  test("shallow notch child (flown 5.050)", () => {
    const c = child({
      perimeter_mm: 84,
      notches: [{ ...NOTCH, orig_mm: 16, bbox_mm: [48, 54, 52, 60] }],
    });
    expect(incr(c)).toBeGreaterThan(5.0);
    expect(incr(c)).toBeLessThan(5.15);
  });

  test("offset slot child (flown 11.364)", () => {
    const c = child({
      bbox_mm: [35, 40, 65, 60],
      perimeter_mm: 128,
      start_mm: [65, 50],
      notches: [{ ...NOTCH, bbox_mm: [42, 46, 46, 60] }],
    });
    expect(incr(c)).toBeGreaterThan(11.2);
    expect(incr(c)).toBeLessThan(11.5);
  });

  test("tall child (flown 14.627)", () => {
    const c = child({
      bbox_mm: [38, 35, 62, 65],
      perimeter_mm: 128,
      start_mm: [62, 50],
      collapse_mm: 5.001,
      notches: [{ ...NOTCH, orig_mm: 24, bbox_mm: [48, 55, 52, 65] }],
    });
    expect(incr(c)).toBeGreaterThan(14.6);
    expect(incr(c)).toBeLessThan(14.75);
  });

  test("base child stays at flown (forward extra 0, ends move)", () => {
    expect(Math.abs(incr(child()) - 2.471)).toBeLessThan(0.06);
  });

  test("all-backward child byte-identical (backward is exact)", () => {
    // 22x22 slot5: every run's chord crosses the ledge, so the
    // generator flattens backward and the base price is exact
    // (census gap 0.000 on the larger host).
    const c = child({
      bbox_mm: [39, 39, 61, 61],
      perimeter_mm: 110,
      start_mm: [61, 50],
      collapse_mm: 3.001,
      notches: [
        { width_mm: 5, mouth_mm: 5, orig_mm: 27, bbox_mm: [47.5, 50, 52.5, 61] },
      ],
    });
    expect(incr(c)).toBe(6.83937125289183);
  });

  test("absent notches (stored record) unchanged", () => {
    expect(incr(child({ notches: undefined }))).toBeCloseTo(0, 6);
    expect(incr(child({ notches: [] }))).toBeCloseTo(0, 6);
  });

  test("hostile notch data finite and bounded, never throws", () => {
    const bad = [
      { ...NOTCH, bbox_mm: [Number.NaN, 46, 52, 60] },
      { ...NOTCH, bbox_mm: [-1e9, -1e9, 1e9, 1e9] },
      { ...NOTCH, width_mm: Number.NaN },
      { ...NOTCH, orig_mm: 1e12 },
      null,
      "x",
    ];
    for (const n of bad) {
      const v = incr(child({
        bbox_mm: [35, 40, 65, 60],
        perimeter_mm: 128,
        start_mm: [65, 50],
        notches: [n],
      }));
      expect(Number.isFinite(v)).toBe(true);
      expect(Math.abs(v)).toBeLessThan(1e6);
    }
  });

  test("cross-shift: repeat pricing byte-identical", () => {
    const a = incr(wide());
    const b = incr(wide());
    expect(b).toBe(a);
    // A stored record written pre-fix (no notches) reads the
    // same post-fix: the collapse cap stands.
    expect(incr(child({ notches: undefined }))).toBeCloseTo(0, 6);
  });
});
