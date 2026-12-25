// estPocketIsland multi-island rectangular outer unported
// (islandouterrect §4.7, v426multiislandrectouter).
//
// The island branch's single-island guard
// (islands.length !== 1) sends every multi-island pocket to
// the MRR area sweep, including the exact-rectangular outer
// whose ring/clip construction v426islandouterrect ported
// for one island. The generator clips each inset-rectangle
// ring against EVERY island's keep zone, re-enters each kept
// run (ramp + backward flat), and flies every island
// contour; the MRR prices the area once.
//
// Census (battery_v426multiislandrectouter_2026-12-10.log
// §0): the five stored bench jobs carry zero island_count
// records, so the five-job delta is zero either way. Probe
// ~/workspace/tmp-scratch/v426multiislandrectouter/probe.ts
// (EM6.35 feed 30 plunge 10 stepover 2.54 stepdown 3, depth
// 3 one level unless noted; generator toolpathsEnvelope,
// flown feed/30 + plunge/10 + rapid/50):
//   rect80x60 two C10 @(30,50),(70,50): est 65.813 (MRR),
//     flown 116.145 (-43%). Depth 8: est 183.446, flown
//     354.719. CW outer flown identical 116.145.
//   rect80x60 two R20x16: est 65.660, flown 117.220.
//   rect80x60 C10 + R20x16 mixed: est 65.736, flown 121.862.
//   rect100x60 three C8: est 84.084, flown 122.662.
//   rect80x60 C12@(30,42) + C6@(68,58): est 66.638,
//     flown 119.144.
//   rect40x40 two C7: est 24.024, flown 41.506.
//   rect80x60 C10 wall-gap2 + C10: est 65.813, flown 123.774.
//   rect80x60 two C10 gap5 / gap2 between islands: flown
//     85.060 / 84.066 (keep zones merge, fewer runs).
//   rect80x60 overlapping C12 pair: flown 92.522 via the
//     generator nesting read (double outer set) — undefined
//     form, admission refuses, MRR pin below.
//   rect80x6 two C2: flown 0 (tool_too_large, no ring fits),
//     est 12.354 (MRR).
//   single C15 control (admitted): est 84.865, flown 84.665.
//   circle R30 two C8 (non-rect multi): est 40.026, flown
//     71.472 — still unported, hostile pin below (this slice
//     is the rectangular outer only).
//
// Port (M2): multi-island admission only for the exact-
// rectangular outer with no child outers, every island
// exact-circle or exact-rectangle by perim/bbox and inside
// the outer bbox; blocked perimeter intervals union over
// all islands (the generator's islandKeep against each),
// kept intervals are the runs, every island contour priced.
// Single-island and every other form byte-identical.
//
// Run: bun test lib/pipeline/est_pocket_island_multi_rect.test.ts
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

type Isl =
  | { kind: "circle"; cx: number; cy: number; r: number }
  | { kind: "rect"; cx: number; cy: number; w: number; h: number };
const C = (cx: number, cy: number, r: number): Isl => ({ kind: "circle", cx, cy, r });
const R = (cx: number, cy: number, w: number, h: number): Isl => ({ kind: "rect", cx, cy, w, h });

// Rectangular outer W x H centred (50,50), islands as given,
// as the classifier emits them. Depth 3 = one level.
function layer(W: number, H: number, isls: Isl[], depth = 3): PlanInputLayer {
  const area = isls.reduce(
    (s, i) => s + (i.kind === "circle" ? Math.PI * i.r ** 2 : i.w * i.h),
    0,
  );
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: {
      area_mm2: W * H - area,
      perimeter_mm: 2 * (W + H),
      min_width_mm: Math.min(W, H),
      depth_mm: depth,
      corner_angles_deg: [90, 90, 90, 90],
      bbox_mm: [50 - W / 2, 50 - H / 2, 50 + W / 2, 50 + H / 2],
      shrink: 8,
      loop_count: 1,
      notches: [],
      island_count: isls.length,
      islands: isls.map((i) => {
        const iw = i.kind === "circle" ? 2 * i.r : i.w;
        const ih = i.kind === "circle" ? 2 * i.r : i.h;
        const per = i.kind === "circle" ? 2 * Math.PI * i.r : 2 * (i.w + i.h);
        return {
          perim_mm: Math.round(per * 1000) / 1000,
          bbox_mm: [i.cx - iw / 2, i.cy - ih / 2, i.cx + iw / 2, i.cy + ih / 2] as [
            number, number, number, number,
          ],
          start_mm: [i.cx + iw / 2, i.cy] as [number, number],
          outward_mm: [1, 0] as [number, number],
        };
      }),
      start_mm: [50 - W / 2, 50 - H / 2],
      winding_ccw: true,
    },
  } as PlanInputLayer;
}

const twoC10 = () => layer(80, 60, [C(30, 50, 10), C(70, 50, 10)]);

describe("estPocketIsland multi-island rectangular outer (v426multiislandrectouter)", () => {
  // Exact pins measured on the M2 tree; circular-island
  // cases sit flown + 0.200 (nominal first approach the
  // flown sum excludes), rect-island cases carry the contour
  // residual (+0.237 twoR, +0.684 mixed).
  const cases: [string, PlanInputLayer, number, number][] = [
    ["twoC10", twoC10(), 116.145, 116.345373],
    ["twoC10 depth8", layer(80, 60, [C(30, 50, 10), C(70, 50, 10)], 8), 354.719, 354.921013],
    ["twoR20x16", layer(80, 60, [R(30, 50, 20, 16), R(70, 50, 20, 16)]), 117.22, 117.456561],
    ["mixed C10+R20x16", layer(80, 60, [C(28, 50, 10), R(68, 50, 20, 16)]), 121.862, 122.545807],
    ["threeC8 100x60", layer(100, 60, [C(25, 50, 8), C(50, 50, 8), C(75, 50, 8)]), 122.662, 122.862083],
    ["asym C12+C6", layer(80, 60, [C(30, 42, 12), C(68, 58, 6)]), 119.144, 119.344227],
    ["twoC7 40x40", layer(40, 40, [C(40, 50, 7), C(60, 50, 7)]), 41.506, 41.706061],
    ["wallgap C10+C10", layer(80, 60, [C(22, 50, 10), C(70, 50, 10)]), 123.774, 124.051633],
    ["close gap5", layer(80, 60, [C(37.5, 50, 10), C(62.5, 50, 10)]), 85.06, 85.259621],
    ["close gap2", layer(80, 60, [C(39, 50, 10), C(61, 50, 10)]), 84.066, 84.266338],
  ];
  for (const [name, l, flown, pin] of cases) {
    test(`${name}: prices entries, not MRR (flown ${flown})`, () => {
      const got = estPocket(l, tool, st, null, 0, 0);
      expect(Math.abs(got - flown) / flown).toBeLessThan(0.04);
      expect(got).toBeCloseTo(pin, 6);
    });
  }

  test("allowance 0.5 / overcut 0.5 move wallOff (115.384 / 121.408)", () => {
    expect(estPocket(twoC10(), tool, st, null, 0.5, 0)).toBeCloseTo(115.384274, 6);
    expect(estPocket(twoC10(), tool, st, null, 0, 0.5)).toBeCloseTo(120.990566, 6);
  });

  test("CW winding prices its run order (flown 116.145)", () => {
    const l = twoC10();
    l.est.winding_ccw = false;
    const got = estPocket(l, tool, st, null, 0, 0);
    expect(Math.abs(got - 116.145) / 116.145).toBeLessThan(0.04);
    // Cohort F re-pin: cwccwrunorder normalises CW to the
    // CCW traversal, so CW == CCW 116.345373.
    expect(got).toBeCloseTo(116.345373, 6);
  });

  test("thin rect 80x6 two C2: no ring fits, flown 0, est 0", () => {
    expect(estPocket(layer(80, 6, [C(30, 50, 2), C(70, 50, 2)]), tool, st, null, 0, 0)).toBe(0);
  });

  test("single-island control unchanged (84.864907)", () => {
    expect(estPocket(layer(80, 60, [C(50, 50, 15)]), tool, st, null, 0, 0)).toBeCloseTo(
      84.864907, 6,
    );
  });

  // Cross-shift: no state carried between calls — pricing
  // the multi form, then the single form, then multi again
  // (and at allowance) returns identical values each time.
  test("cross-shift: repeated/interleaved pricing is stateless", () => {
    const a = estPocket(twoC10(), tool, st, null, 0, 0);
    const single = estPocket(layer(80, 60, [C(50, 50, 15)]), tool, st, null, 0, 0);
    const allow = estPocket(twoC10(), tool, st, null, 0.5, 0);
    expect(estPocket(twoC10(), tool, st, null, 0, 0)).toBe(a);
    expect(single).toBeCloseTo(84.864907, 6);
    expect(estPocket(twoC10(), tool, st, null, 0.5, 0)).toBe(allow);
    expect(Math.abs(a - 116.145) / 116.145).toBeLessThan(0.04);
  });

  // Hostile / stored-hand records: admission fails safe to
  // today's MRR fallback, byte-identical (pins measured on
  // base ce75833).
  const fallback = 65.813143;
  const hostile: [string, (l: PlanInputLayer) => void, number][] = [
    ["angles absent", (l) => delete l.est.corner_angles_deg, fallback],
    ["angles [] circle-claim on rect bbox", (l) => (l.est.corner_angles_deg = []), fallback],
    ["non-rect angles 80/100", (l) => (l.est.corner_angles_deg = [80, 100, 80, 100]), fallback],
    ["one island shape neither", (l) => (l.est.islands![1]!.perim_mm = 85), fallback],
    // Cohort F re-pins: composed fallback forms shifted
    // (island entry guards in tree): NaN 64.953143,
    // huge/outside 64.093143.
    ["one island NaN perim", (l) => (l.est.islands![1]!.perim_mm = NaN), 64.953143],
    ["one island huge bbox", (l) => (l.est.islands![1]!.bbox_mm = [0, 0, 1e9, 1e9]), 64.093143],
    [
      "island outside outer bbox",
      (l) => {
        l.est.islands![1]!.bbox_mm = [85, 40, 105, 60];
        l.est.islands![1]!.start_mm = [105, 50];
      },
      64.093143,
    ],
    [
      "child outer present (multi + child unported)",
      (l) =>
        (l.est.child_outers = [
          { bbox_mm: [20, 40, 40, 60], perimeter_mm: 62.832, shrink: 6.283, start_mm: [40, 50], collapse_mm: 10.001 },
        ]),
      fallback,
    ],
    ["island_count mismatch", (l) => (l.est.island_count = 3), 64.093143],
    [
      "overlapping C12 pair (undefined nesting form)",
      (l) => {
        l.est.islands = [
          { perim_mm: 75.398, bbox_mm: [28, 38, 52, 62], start_mm: [52, 50], outward_mm: [1, 0] },
          { perim_mm: 75.398, bbox_mm: [48, 38, 72, 62], start_mm: [72, 50], outward_mm: [1, 0] },
        ];
        l.est.area_mm2 = 4800 - 2 * Math.PI * 144;
      },
      62.185057,
    ],
  ];
  for (const [name, mut, pin] of hostile) {
    test(`hostile ${name}: MRR fallback ${pin}`, () => {
      const l = twoC10();
      mut(l);
      expect(estPocket(l, tool, st, null, 0, 0)).toBeCloseTo(pin, 6);
    });
  }

  test("non-rect (circular) outer multi-island stays MRR (40.026458, flown 71.472)", () => {
    const l = layer(60, 60, [C(38, 50, 8), C(62, 50, 8)]);
    l.est.corner_angles_deg = [];
    l.est.perimeter_mm = 188.496;
    l.est.shrink = 6.283;
    l.est.area_mm2 = Math.PI * 900 - 2 * Math.PI * 64;
    l.est.start_mm = [80, 50];
    expect(estPocket(l, tool, st, null, 0, 0)).toBeCloseTo(40.026458, 6);
  });
});
