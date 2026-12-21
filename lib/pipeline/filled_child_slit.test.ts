// Filled child slit ring past bbox half (filledcollapseextend
// §4.5, v426childfilledslit).
//
// filledChildRuns marches the filled child outline's rings
// while dK < min(W,H)/2. The generator's filled outline
// collapse is min/2 + offset tolerance (~0.025, scale-free:
// offsetLoop rect 60x40/600x400/40x40 forms at min/2+0.025,
// null at +0.026), so a ring at dK in (min/2, min/2+0.026)
// flies as a slit and prices 0 here.
//
// Census (battery_v426childfilledslit_2026-12-11.log §0):
// island layer (outer R70, island R40), child 60x40 with a
// 4x10 top slot (raw perim 220, filled 200 = bbox rect),
// EM9.53 feed30/plunge10/stepover3.812: dK 4.765..16.201
// priced, dK4=20.013 slit ring (x50.013..69.987,
// y59.987..60.013, perimeter 40.0) flown by pocketRings
// (5 rings) but unpriced — est incr 32.503 at depth 3,
// missing one re-entered run/level (~3.4 s: cut
// (hypot(40,3)+40)/30 + plunge/retract/horizontals).
// Transposed 40x60 and square 40x40 (slit both dims, tiny
// ring perimeter 0.104) same class. EM6.35 control: dK max
// 18.415 < 20, count exact.
//
// Run: bun test lib/pipeline/filled_child_slit.test.ts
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
const tool = makeEndmill(9.53, st);
const small = makeEndmill(6.35, st);

const NOTCH = {
  width_mm: 4,
  mouth_mm: 4,
  orig_mm: 24,
  bbox_mm: [58, 70, 62, 80] as [number, number, number, number],
};

function child(extra: Record<string, unknown> = {}) {
  return {
    bbox_mm: [30, 40, 90, 80] as [number, number, number, number],
    perimeter_mm: 220,
    shrink: 8,
    start_mm: [90, 60] as [number, number],
    collapse_mm: 2.026,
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
      area_mm2: 15393.8,
      perimeter_mm: 439.823,
      min_width_mm: 15,
      depth_mm: depth,
      corner_angles_deg: [],
      bbox_mm: [-10, -10, 130, 130],
      shrink: 6.283,
      loop_count: 1,
      notches: [],
      island_count: 1,
      islands: [
        {
          perim_mm: 251.327,
          bbox_mm: [20, 20, 100, 100],
          start_mm: [100, 60],
          outward_mm: [1, 0],
        },
      ],
      start_mm: [130, 60],
      winding_ccw: true,
      ...(childRec ? { child_outers: [childRec] } : {}),
    },
  } as PlanInputLayer;
}

const incr = (c: ReturnType<typeof child>, t = tool, depth = 3) =>
  estPocket(layer(c, depth), t, st, null, 0, 0) -
  estPocket(layer(undefined, depth), t, st, null, 0, 0);

describe("filled child slit ring past bbox half", () => {
  test("60x40 EM9.53: slit ring at dK=20.013 priced", () => {
    // Base 32.503 (4 rings); slit run adds ~3.4/level.
    const v = incr(child());
    expect(v).toBeGreaterThan(35.2);
    expect(v).toBeLessThan(36.6);
  });

  test("60x40 depth 8: slit run re-enters every level", () => {
    // Base 103.695 (3 levels).
    const v = incr(child(), tool, 8);
    expect(v).toBeGreaterThan(112.5);
    expect(v).toBeLessThan(115.0);
  });

  test("transposed 40x60: slit ring priced", () => {
    // Base 32.218.
    const c = child({
      bbox_mm: [40, 30, 80, 90],
      start_mm: [80, 60],
      notches: [{ ...NOTCH, bbox_mm: [70, 58, 80, 62] }],
    });
    const v = incr(c);
    expect(v).toBeGreaterThan(34.9);
    expect(v).toBeLessThan(36.3);
  });

  test("square 40x40: tiny slit ring entry priced", () => {
    // Base 21.799; slit perimeter 0.104, entry terms dominate.
    const c = child({
      bbox_mm: [40, 40, 80, 80],
      perimeter_mm: 180,
      start_mm: [80, 60],
    });
    const v = incr(c);
    expect(v).toBeGreaterThan(22.2);
    expect(v).toBeLessThan(23.2);
  });

  test("EM6.35 control: no ring past min/2, exact", () => {
    expect(incr(child(), small)).toBeCloseTo(56.634964, 5);
  });

  test("no notches: collapse cap pricing unchanged", () => {
    expect(incr(child({ notches: undefined }))).toBeCloseTo(0, 9);
  });

  test("wide notch (not filled): unchanged", () => {
    const c = child({
      notches: [{ ...NOTCH, width_mm: 20, mouth_mm: 20 }],
    });
    expect(incr(c)).toBeCloseTo(0, 9);
  });

  test("hostile inverted notch bbox: base pricing exact", () => {
    const c = child({
      notches: [{ ...NOTCH, bbox_mm: [62, 80, 58, 70] }],
    });
    // Malformed notch (inverted bbox) never fills
    // (filledChildRuns/childFilledPerim guards): prices as
    // the absent/wide-notch controls, collapse cap 0. The
    // old 24.338 pin priced the inverted ledge as filled.
    expect(incr(c)).toBeCloseTo(0, 9);
  });

  test("cross-shift: repeat identical, record unmutated", () => {
    const c = child();
    const snapshot = JSON.stringify(c);
    expect(incr(c)).toBe(incr(c));
    expect(JSON.stringify(c)).toBe(snapshot);
  });
});
