// v426swingdmaxnan (sharpcensus §4.3 residual): adjacent
// descriptor census — swing dMax NaN, and hostile
// perimeter_mm / area_mm2 / bbox_mm on stored/hand-written
// ests. Census on base a0f3ee6 (probe in battery log §0):
// - swing dMax is a pure gate (toolR <= dMax): NaN / negative
//   / -Inf never charge (the refused-swing price), +Inf /
//   huge charges exactly the absent-field free-arc price.
//   Safe by construction — pinned, no guard owed.
// - perimeter_mm NaN/Inf poisons or explodes every estimator
//   that reads it (facing/pocket/profile/finish/vcarve);
//   negative facing perim inflates the raster inset
//   (46.533 vs legit 7.483); profile perim -100 prices
//   NEGATIVE (-4.103).
// - area_mm2 NaN/Inf poisons facing/pocket/vcarve; negative
//   area is clamped safe in facing (raster 0) but not pocket
//   (-Infinity -> -Infinity).
// - bbox_mm height NaN poisons facing; height 1e5 prices
//   29188.290 (26232 raster lines) and height Infinity
//   OOM-killed the probe (facingLineYs' grid loop is
//   unbounded in h/stepover); inverted bbox silently prices
//   contour-only. Profile ignores bbox/area (safe, pinned).
// Guard design (plausibleShrink pattern): a present-but-
// implausible descriptor prices from the cross-field
// fallback — perim from the bbox rectangle 2(w+h), area
// from the bbox w*h, bbox as absent — never the exploded
// value, never free. Absent fields keep absent semantics.
// Expectations below are the fallback-descriptor prices
// measured on base with this file's own fixtures (perim=102
// rect / area=440 bbox on the 40x11 facing; perim=100 rect /
// area=600 bbox on the 30x20 rect, where the rect perim
// equals the legit perim), never computed from the fix.
//
// Run: bun test lib/pipeline/descriptor_guard.test.ts
// Suite-debt re-pin (2026-12-20): capramp3d ac4187ab entry-ramp true-3D term (+0.0158/contour EM6.35 depth8; probe L40 22.991058@ac4187ab^ -> 23.006840@HEAD, cap_ramp_3d 8/0). Fresh-measured pins; decomposition comments predate ramp term.
import { describe, test, expect } from "bun:test";
import {
  entryPos,
  estFinish,
  estPocket,
  estProfile,
  estVCarve,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  adaptive_clearing: false, // v428fullpasspinsweep: conventional-model pins; adaptive default-ON reprices morph pockets x1.1/chip-factor (fullpass_pin_sweep.test.ts)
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

function layer(
  operation: PlanInputLayer["operation"],
  est: PlanInputLayer["est"],
): PlanInputLayer {
  return {
    layer: `X__${operation.toUpperCase()}`,
    part: "X",
    operation,
    start_depth: 0,
    cut_depth: 3,
    est,
  };
}

// 40x11 r4 rounded rect (the swingprice fixture): EM9.53
// swings refused (dMax 4.525 < toolR 4.765), EM8.80 accepted.
const facing = (): PlanInputLayer["est"] => ({
  area_mm2: 426.265,
  perimeter_mm: 95.133,
  min_width_mm: 11,
  depth_mm: 3,
  bbox_mm: [0, 0, 40, 11],
  loop_count: 1,
  edge_ys_mm: [0, 11],
  contour_sharp: 0,
  contour_round: 0,
  contour_arcs: [
    [1.571, 4, 4.525],
    [1.571, 4, 4.525],
    [1.571, 4, 4.525],
    [1.571, 4, 4.525],
  ],
});
const facingPrice = (est: PlanInputLayer["est"], dia = 9.53) =>
  estPocket(layer("facing", est), makeEndmill(dia, st), st);

// 30x20 sharp rect: rect perim 100 == legit perim, bbox
// area 600 vs legit area 597.917.
const rect = (): PlanInputLayer["est"] => ({
  area_mm2: 597.917,
  perimeter_mm: 100,
  min_width_mm: 20,
  depth_mm: 3,
  bbox_mm: [0, 0, 30, 20],
  loop_count: 1,
  shrink: 8,
  contour_sharp: 8,
  contour_round: 14.283,
  contour_round_joins: [
    [1.571, 9999],
    [1.571, 9999],
    [1.571, 9999],
    [1.571, 9999],
  ],
});
const pocketPrice = (est: PlanInputLayer["est"]) =>
  estPocket(layer("pocket", est), makeEndmill(6.35, st), st);

describe("swing dMax hostile values (safe by construction)", () => {
  test("NaN / negative / -Inf dMax never charges: refused price", () => {
    // Base-measured: refused 7.483 at EM9.53; at EM8.80 the
    // legit dMax charges (8.015) and a never-charge dMax
    // drops to the miter price 7.657 — bounded under-price,
    // the swing term only.
    for (const v of [NaN, -1, 0, -Infinity]) {
      const e = facing();
      e.contour_arcs = e.contour_arcs!.map(
        ([t, r]) => [t, r, v] as [number, number, number],
      );
      expect(facingPrice(e)).toBeCloseTo(7.483, 2);
      expect(facingPrice(e, 8.8)).toBeCloseTo(7.657, 2);
    }
  });

  test("+Inf / huge dMax charges exactly the free-arc price", () => {
    for (const v of [Infinity, 1e15]) {
      const e = facing();
      e.contour_arcs = e.contour_arcs!.map(
        ([t, r]) => [t, r, v] as [number, number, number],
      );
      expect(facingPrice(e)).toBeCloseTo(8.168, 2);
      expect(facingPrice(e, 8.8)).toBeCloseTo(8.015, 2);
    }
    const free = facing();
    free.contour_arcs = free.contour_arcs!.map(
      ([t, r]) => [t, r] as [number, number],
    );
    expect(facingPrice(free)).toBeCloseTo(8.168, 2);
  });
});

describe("facing descriptor guard (perim/area/bbox)", () => {
  test("legit + large-sheet controls stand", () => {
    expect(facingPrice(facing())).toBeCloseTo(7.483, 2);
    // 2400x1200 sheet facing, EM12.70: base-measured.
    const big: PlanInputLayer["est"] = {
      area_mm2: 2880000,
      perimeter_mm: 7200,
      min_width_mm: 1200,
      depth_mm: 3,
      bbox_mm: [0, 0, 2400, 1200],
      loop_count: 1,
      contour_sharp: 8,
      contour_round: 14.283,
      contour_round_joins: [
        [1.571, 9999],
        [1.571, 9999],
        [1.571, 9999],
        [1.571, 9999],
      ],
    };
    expect(facingPrice(big, 12.7)).toBeCloseTo(19216.06, 1);
  });

  test("hostile perimeter prices the bbox-rectangle perim", () => {
    // Fallback descriptor (perim = 2*(40+11) = 102) measured
    // on base: 6.228.
    for (const v of [NaN, Infinity, -Infinity, -100, 1e12]) {
      const e = facing();
      e.perimeter_mm = v;
      expect(facingPrice(e)).toBeCloseTo(6.228, 2);
    }
  });

  test("hostile area prices the bbox area", () => {
    // Fallback descriptor (area = 40*11 = 440) measured on
    // base: 8.106. 10000 exceeds the bbox area — geometrically
    // impossible for an outline inside its bbox.
    for (const v of [NaN, Infinity, -Infinity, -426, 10000, 1e12]) {
      const e = facing();
      e.area_mm2 = v;
      expect(facingPrice(e)).toBeCloseTo(8.106, 2);
    }
  });

  test("hostile bbox prices as absent (pocket-model dispatch)", () => {
    // Absent-bbox facing dispatch measured on base: 5.209.
    // (Height Infinity is not in this list: on base it
    // OOM-kills facingLineYs — the guard's plausible-bbox
    // check is the same one NaN/huge exercise here.)
    for (const b of [
      [0, 0, 40, NaN],
      [0, NaN, 40, 11],
      [0, 0, Infinity, 11],
      [40, 11, 0, 0],
      [0, 0, 40, 1e5],
    ] as [number, number, number, number][]) {
      const e = facing();
      e.bbox_mm = b;
      expect(facingPrice(e)).toBeCloseTo(5.209, 2);
    }
  });
});

describe("pocket/profile/finish/vcarve descriptor guard", () => {
  test("legit controls stand; profile ignores area/bbox", () => {
    expect(pocketPrice(rect())).toBeCloseTo(8.946, 2);
    expect(estProfile(layer("profile", rect()), makeEndmill(6.35, st), st))
      .toBeCloseTo(9.24, 2);
    expect(estFinish(layer("profile", rect()), makeEndmill(6.35, st), st))
      .toBeCloseTo(8.857, 2);
    const e = rect();
    e.area_mm2 = NaN;
    e.bbox_mm = [0, 0, Infinity, 20];
    expect(estProfile(layer("profile", e), makeEndmill(6.35, st), st))
      .toBeCloseTo(9.24, 2);
  });

  test("hostile perimeter prices the bbox-rectangle perim (= legit here)", () => {
    for (const v of [NaN, Infinity, -Infinity, -100, 1e9]) {
      const e = rect();
      e.perimeter_mm = v;
      expect(pocketPrice(e)).toBeCloseTo(8.946, 2);
      expect(estProfile(layer("profile", e), makeEndmill(6.35, st), st))
        .toBeCloseTo(9.24, 2);
      expect(estFinish(layer("profile", e), makeEndmill(6.35, st), st))
        .toBeCloseTo(8.857, 2);
    }
  });

  test("hostile area prices the bbox area", () => {
    // Pocket fallback descriptor (area = 600) measured on
    // base: 8.946 (the area term saturates on this fixture).
    for (const v of [NaN, Infinity, -Infinity, -100, 1e9]) {
      const e = rect();
      e.area_mm2 = v;
      expect(pocketPrice(e)).toBeCloseTo(8.946, 2);
    }
    // The allowance-adjusted area parameter (call sites
    // compute it from raw est fields): hostile param prices
    // the guarded full area — measured on base at
    // area=597.917/allowance 0.5: 8.413.
    for (const v of [NaN, Infinity, -5]) {
      expect(
        estPocket(layer("pocket", rect()), makeEndmill(6.35, st), st, v, 0.5),
      ).toBeCloseTo(8.413, 2);
    }
  });

  test("hostile pocket bbox prices as absent", () => {
    // Absent-bbox pocket measured on base: 11.193.
    for (const b of [
      [0, 0, 30, NaN],
      [30, 20, 0, 0],
      [0, 0, 1e5, 20],
    ] as [number, number, number, number][]) {
      const e = rect();
      e.bbox_mm = b;
      expect(pocketPrice(e)).toBeCloseTo(11.193, 2);
    }
  });

  test("vcarve hostile perim/area price the bbox fallbacks", () => {
    const tool = { ...makeEndmill(6.35, st), feed_mm_s: 30, plunge_mm_s: 10 };
    const vc = (e: PlanInputLayer["est"]) =>
      estVCarve(layer("vcarve", e), tool, st);
    const legit = rect();
    legit.vbit_angle_deg = 90;
    expect(vc(legit)).toBeCloseTo(202.639, 2);
    for (const v of [NaN, Infinity, -100, 1e9]) {
      const e = rect();
      e.vbit_angle_deg = 90;
      e.perimeter_mm = v;
      expect(vc(e)).toBeCloseTo(202.639, 2);
    }
    // Area fallback descriptor (area = 600) measured: 203.333.
    for (const v of [NaN, Infinity, -100, 1e9]) {
      const e = rect();
      e.vbit_angle_deg = 90;
      e.area_mm2 = v;
      expect(vc(e)).toBeCloseTo(203.333, 2);
    }
  });
});

describe("entryPos hostile bbox", () => {
  test("implausible bbox yields no centroid, legit stands", () => {
    const mk = (bbox_mm: [number, number, number, number]) =>
      entryPos({
        operation: "pocket",
        kind: "endmill",
        _L: layer("pocket", { ...rect(), bbox_mm }),
      } as Parameters<typeof entryPos>[0]);
    expect(mk([0, 0, 30, 20])).toEqual([15, 10]);
    // Base: [20, NaN] / [Infinity, 10] — travel poison.
    expect(mk([0, 0, 30, NaN])).toBeNull();
    expect(mk([0, 0, Infinity, 20])).toBeNull();
    expect(mk([30, 20, 0, 0])).toBeNull();
  });
});
