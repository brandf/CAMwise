// Grain/conventional reversal of the placed-0 diagonal
// (v426grainfirstseg, tabbedfirstseg §4.1).
//
// The climb first-segment record (first_seg_mm,
// v426tabbedfirstseg) measures the climb-default contour.
// A loop the generator flips — grain-aligned conventional
// (decideLoopCutDirection: long axis == grain) or a
// conventional layer default — flies the REVERSED first
// segment on the placed-0 bottom diagonal instead.
// Measured on base 19d97c2 (probe
// ~/workspace/tmp-scratch/v426grainfirstseg/probe.ts,
// EM6.35 feed 30, tabs thick 1 count 0): through 40x8
// climb seg 33.650 extra 0.000495 s, grain-x / conventional
// seg 1.650 extra 0.009313 s (climb pricing under-prices
// by 0.008818 s; bound thick/feed 0.033333 s); grain-y
// (cross-grain) stays climb 33.650; outer 100x80 seg
// 2.683 both ways (symmetric join arc); outer L 100x60
// climb 3.175 extra 0.005125, grain-x 1.644 extra
// 0.009342.
//
// Fix form: first_seg_rev_mm [a,b,dMax] (reversed seg form)
// + loop_long_axis on the est, grain_direction in the
// planner settings; estProfile prices the exact reversed
// diagonal iff flipped (conventional default OR
// grain-aligned), else the bound stands on this tree
// (climb exact is tabbedfirstseg's record, composition
// keeps both). Absent/hostile/out-of-window rev record
// keeps the bound — never the climb seg, never invented.
//
// Delta method: same layer with vs without the rev record;
// RED on base by exactly exact-minus-bound on flipped
// cases, controls delta 0 on both trees.
//
// Run: bun test lib/pipeline/profile_grain_firstseg.test.ts
import { describe, test, expect } from "bun:test";
import {
  estProfile,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
  type ToolplanSettings,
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
  tabs: { count: 0, enabled: true, length_mm: 5, thickness_mm: 1 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};

function settings(
  tabs: ToolplanConfig["tabs"],
  cut?: "climb" | "conventional",
  grain?: "x" | "y",
): ToolplanSettings {
  const st = toolplanSettings({ ...CFG, tabs }, cut ?? null, grain ?? null);
  st._part_z_top = {};
  return st;
}
const T0 = { count: 0, enabled: true, length_mm: 5, thickness_mm: 1 };
// EM6.35: feed 30, plunge 10, stepdown 3.
const tool = makeEndmill(6.35, settings(T0));

function layer(
  name: string,
  perim: number,
  est: Record<string, unknown> = {},
  contours = 1,
): PlanInputLayer {
  return {
    layer: name,
    operation: "profile",
    part: "P01",
    start_depth: 0,
    cut_depth: 10,
    est: { perimeter_mm: perim, depth_mm: 10, loop_count: contours, ...est },
  } as PlanInputLayer;
}

// Through 40x8: reversed seg = 8 - 2d; at d = 3.175 seg
// 1.650, exact extra (hypot(1.65,1)-1.65)/30 = 0.009313 s,
// bound 1/30 = 0.033333 s, delta -0.024020 s.
const REV_THROUGH: [number, number, number] = [8, -2, 12];
const exact = (seg: number, thick = 1) => (Math.hypot(seg, thick) - seg) / 30;
const BOUND = 1 / 30;

function delta(
  st: ToolplanSettings,
  name: string,
  perim: number,
  est: Record<string, unknown>,
  contours = 1,
): number {
  const withRec = estProfile(layer(name, perim, est, contours), tool, st);
  const { first_seg_rev_mm: _drop, ...rest } = est;
  const without = estProfile(layer(name, perim, rest, contours), tool, st);
  return withRec - without;
}

describe("grain/conventional reversed placed-0 diagonal", () => {
  test("grain-aligned through: exact reversed seg, not bound", () => {
    const st = settings(T0, "climb", "x");
    const d = delta(st, "THROUGH_CUT", 96, {
      first_seg_rev_mm: REV_THROUGH,
      loop_long_axis: "x",
    });
    expect(d).toBeCloseTo(exact(1.65) - BOUND, 9);
  });

  test("conventional default through (no grain): exact reversed", () => {
    const st = settings(T0, "conventional");
    const d = delta(st, "THROUGH_CUT", 96, {
      first_seg_rev_mm: REV_THROUGH,
      loop_long_axis: "x",
    });
    expect(d).toBeCloseTo(exact(1.65) - BOUND, 9);
  });

  test("conventional default, no long axis recorded: still flipped", () => {
    const st = settings(T0, "conventional");
    const d = delta(st, "THROUGH_CUT", 96, { first_seg_rev_mm: REV_THROUGH });
    expect(d).toBeCloseTo(exact(1.65) - BOUND, 9);
  });

  test("grain-aligned outer: exact reversed (farthest-rotation form)", () => {
    // Outer L 100x60 reversed seg 1.644 at d = 3.175:
    // record [0, 0.518, 12] -> seg 1.645.
    const st = settings(T0, "climb", "x");
    const d = delta(st, "PROFILE_THRU", 320, {
      first_seg_rev_mm: [0, 0.518, 12],
      loop_long_axis: "x",
    });
    expect(d).toBeCloseTo(exact(0.518 * 3.175) - BOUND, 9);
  });

  test("length-0 branch flipped: exact reversed", () => {
    const st = settings(
      { count: 4, enabled: true, length_mm: 0, thickness_mm: 1 },
      "climb",
      "x",
    );
    const d = delta(st, "THROUGH_CUT", 96, {
      first_seg_rev_mm: REV_THROUGH,
      loop_long_axis: "x",
    });
    expect(d).toBeCloseTo(exact(1.65) - BOUND, 9);
  });

  test("thick 3 flipped: exact at thick 3", () => {
    const st = settings(
      { count: 0, enabled: true, length_mm: 5, thickness_mm: 3 },
      "climb",
      "x",
    );
    const d = delta(st, "THROUGH_CUT", 96, {
      first_seg_rev_mm: REV_THROUGH,
      loop_long_axis: "x",
    });
    expect(d).toBeCloseTo(exact(1.65, 3) - 3 / 30, 9);
  });

  // ---- controls: delta 0 on both trees ----
  test("climb default, no grain: bound stands (byte-identical)", () => {
    const st = settings(T0);
    expect(
      delta(st, "THROUGH_CUT", 96, {
        first_seg_rev_mm: REV_THROUGH,
        loop_long_axis: "x",
      }),
    ).toBe(0);
  });

  test("cross-grain (grain y, long x): climb, bound stands", () => {
    const st = settings(T0, "climb", "y");
    expect(
      delta(st, "THROUGH_CUT", 96, {
        first_seg_rev_mm: REV_THROUGH,
        loop_long_axis: "x",
      }),
    ).toBe(0);
  });

  test("grain recorded, long axis absent (square/unknown): bound", () => {
    const st = settings(T0, "climb", "x");
    expect(delta(st, "THROUGH_CUT", 96, { first_seg_rev_mm: REV_THROUGH })).toBe(0);
  });

  test("placed>0: unmoved", () => {
    const st = settings(
      { count: 4, enabled: true, length_mm: 5, thickness_mm: 1 },
      "climb",
      "x",
    );
    expect(
      delta(st, "THROUGH_CUT", 960, {
        first_seg_rev_mm: REV_THROUGH,
        loop_long_axis: "x",
      }),
    ).toBe(0);
  });

  test("multi-contour placed-0: flat exact, unmoved", () => {
    const st = settings(T0, "climb", "x");
    expect(
      delta(
        st,
        "THROUGH_CUT",
        192,
        { first_seg_rev_mm: REV_THROUGH, loop_long_axis: "x" },
        2,
      ),
    ).toBe(0);
  });

  test("hostile rev records keep the bound", () => {
    const st = settings(T0, "climb", "x");
    for (const rec of [
      [Number.NaN, -2, 12],
      [8, Number.POSITIVE_INFINITY, 12],
      [-8, -2, 12],
      [8, -20, 12],
      [8, -2, 1], // d = 3.175 outside window
      [8, -2, 0],
      [10000, 0, 12], // seg > contour perim
      [8, -2], // wrong shape
      "nope",
    ]) {
      expect(
        delta(st, "THROUGH_CUT", 96, {
          first_seg_rev_mm: rec,
          loop_long_axis: "x",
        }),
      ).toBe(0);
    }
  });

  test("hostile long axis keeps the bound under grain", () => {
    const st = settings(T0, "climb", "x");
    for (const axis of ["z", 1, null, ["x"]]) {
      expect(
        delta(st, "THROUGH_CUT", 96, {
          first_seg_rev_mm: REV_THROUGH,
          loop_long_axis: axis,
        }),
      ).toBe(0);
    }
  });
});
