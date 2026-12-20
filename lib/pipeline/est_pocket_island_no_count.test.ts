// estPocketIsland refuses the single-outer exact model for a
// validated count-less multi-record loop_rings set
// (v426islandnocount, finishnocount §4.2 island arm).
//
// loopCount() reads an absent/implausible loop_count as 1, so
// estPocketIsland's single-loop guard admitted a validated
// multi-wire set to the exact island model, pricing the merged
// perimeter/shrink as one outer ring set (census EM6.35,
// circular outer R30 + island R15 + second 96-perim wire,
// merged 284.496/14.283, depth 3: explicit loop_count 2 =
// 47.071772 island-refused fallback, absent count = 45.07970639990958,
// byte-identical to explicit 1 and to absent loop_rings). The
// set carries its own count claim: judged at records.length,
// the perim-sum proof (ringsOk tolerance, plausible record
// perimeters) plus loopRingsShrinkOk's shrink proof validate
// it, and a validated count-less set must refuse the island
// model exactly as explicit loop_count >= 2 does. The
// island-refused price here is the estPocket fallback at
// contours = 1 (45.739706399909586, cross-checked on base by three
// independent island-refusal equivalents: corner_angles
// [90,90], absent corner_angles, centre start_mm); full
// explicit-twin equality (47.071772) additionally needs
// estnocount's pocket-contours arm — composition at stack,
// keep-one validatedContours helper candidate at union.
// Bogus/unvalidated sets and every plausible explicit count
// keep the loopCount reading, byte-identical.
// Run: bun test lib/pipeline/est_pocket_island_no_count.test.ts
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
const toolS = makeEndmill(1.59, st);

const ring = (p: number, s: number, extra: object = {}) => ({
  perim_mm: p, shrink: s, collapse_mm: 20, notches: [] as never[],
  start_mm: [80, 50] as [number, number],
  bbox_mm: [20, 20, 80, 80] as [number, number, number, number],
  ...extra,
});
const base = (extra: object = {}) => ({
  area_mm2: Math.PI * 900 - Math.PI * 225 + 576,
  perimeter_mm: 284.496, depth_mm: 3, shrink: 14.283,
  min_width_mm: 30, corner_angles_deg: [] as number[],
  bbox_mm: [20, 20, 80, 80], start_mm: [80, 50], winding_ccw: true,
  notches: [] as never[], island_count: 1,
  islands: [{ perim_mm: 94.248, bbox_mm: [35, 35, 65, 65],
              start_mm: [65, 50], outward_mm: [1, 0] }],
  loop_rings: [
    ring(188.496, 6.283),
    ring(96, 8, { start_mm: [124, 0], bbox_mm: [100, 0, 124, 24] }),
  ],
  ...extra,
}) as PlanInputLayer["est"];
const price = (est: PlanInputLayer["est"], t = tool, depth = 3) =>
  estPocket(
    { layer: "POCKET_D3.00", operation: "pocket" as never, part: "P01",
      start_depth: 0, cut_depth: depth, est },
    t, st,
  );

describe("estPocketIsland: validated count-less set refuses island model", () => {
  test("absent + implausible counts price island-refused fallback", () => {
    expect(price(base())).toBeCloseTo(47.07177246433733, 6);
    for (const c of [0, -1, 1.5, "2", 1001, null, Infinity, NaN]) {
      expect(price(base({ loop_count: c }))).toBeCloseTo(47.07177246433733, 6);
    }
    expect(price(JSON.parse(JSON.stringify(base())))).toBeCloseTo(47.07177246433733, 6);
    expect(price(base(), toolS)).toBeCloseTo(2193.8462660096810, 6);
    expect(price(base({ depth_mm: 8 }), tool, 8)).toBeCloseTo(130.61628452186744, 6);
  });

  test("validated forms refuse; no-merged-shrink already refused", () => {
    const forms: [object, number][] = [
      // unequal wires
      [{ loop_rings: [ring(100, 6.283), ring(184.496, 8)] }, 45.739706399909586],
      // bare records (no collapse/notches/start/bbox)
      [{ loop_rings: [{ perim_mm: 188.496, shrink: 6.283 },
                      { perim_mm: 96, shrink: 8 }] }, 45.07970639990958],
      // 3-record set
      [{ loop_rings: [ring(188.496, 6.283), ring(48, 4), ring(48, 4)] },
       46.39970639990959],
      // perim sum within ringsOk tolerance
      [{ loop_rings: [ring(188.496, 6.283), ring(96.003, 8)] }, 45.07970639990958],
      // no merged shrink: island guard already refuses on base
      [{ shrink: undefined }, 47.07177246433733],
    ];
    for (const [form, pin] of forms) {
      expect(price(base(form))).toBeCloseTo(pin, 6);
    }
  });

  test("bogus count-less sets keep island model, byte-identical", () => {
    const bogus: object[] = [
      { loop_rings: [ring(500, 6.283), ring(500, 8)] },
      { loop_rings: [ring(188.496, 0), ring(96, 0)] },
      { loop_rings: [ring(188.496, -1.717), ring(96, 16)] },
      { loop_rings: [null, ring(96, 8)] },
      { loop_rings: [] },
      { loop_rings: "x" },
      { loop_rings: Array.from({ length: 1001 }, () => ring(0.284, 0.014)) },
      { loop_rings: [ring(284.496, 14.283)] },
      { loop_rings: [ring(188.496, 6.283), ring(96, 9)] },
      { loop_rings: [{ perim_mm: 188.496 }, { perim_mm: 96 }] },
      { loop_rings: [ring(188.496, 6.283), ring(96.01, 8)] },
      { loop_rings: undefined },
    ];
    for (const form of bogus) {
      const v = price(base(form));
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeCloseTo(45.07970639990958, 6);
    }
    // Absent/bogus merged perimeter: validation cannot prove
    // the set; base forms stand.
    expect(price(base({ perimeter_mm: undefined }))).toBeCloseTo(36.248124, 6);
    expect(price(base({ perimeter_mm: -5 }))).toBeCloseTo(28.896792, 6);
  });

  test("explicit counts stand", () => {
    expect(price(base({ loop_count: 1 }))).toBeCloseTo(45.07970639990958, 6);
    expect(price(base({ loop_count: 2 }))).toBeCloseTo(47.071772, 6);
    expect(price(base({ loop_count: 3 }))).toBeCloseTo(46.799706, 6);
  });
});
