// Host-island filled child: ledge runs also clip against the
// island (bullchildrunpitch §4.2 / fillednotchrunclip §4.2,
// v426hostfilledchild).
//
// estPocketIsland priced a filled child's ledge-clipped runs
// only when !set.clip; a filled child hosting the island (or
// straddled by it) kept the disc-classify ring model on the
// filled perimeter. The generator flies that pocket form as
// rect rings inset from the filled outline, clipped against
// BOTH the ledge rects (ringRuns, dist >= toolR - 0.01) and
// the island (islandKeep, dist >= wallOff - 0.01), each run
// re-entered, plus the island contour — and skips the loop
// whole when every ring clips empty (tool_too_large, no
// contour either).
//
// Measured §0 (battery_v426hostfilledchild_2026-12-11.log,
// probe ~/workspace/tmp-scratch/v426hostfilledchild/; outer
// R40, wide filled child 30x20 slot ledge [48,46,52,60],
// EM6.35 feed 30 plunge 10 stepover 2.54 stepdown 3 gap 5):
//   host circle island R5: independent interval model
//     83.260 (4 runs, sum 81.785, + contour); base 81.442.
//     Generator child-pocket form flown 14.015 vs child-set
//     model portion 13.717 (clipRing sampling class).
//   host rect island 10x10: model 83.010; base 82.014.
//   straddle circle island at child edge: model 106.538;
//     base 106.327.
//   host big rect island 24x14 (all rings clip empty):
//     model 69.592 (outer set only, loop skipped whole —
//     generator flown 0 / tool_too_large on the child form);
//     base 76.928 (phantom rings + contour).
//   host circle depth 8: model 240.960; base 227.752.
// Controls passing on base: non-host filled child inside a
// big island (runs unclipped by its host island — the clip
// must NOT apply there) 61.823; no/malformed notches
// 73.817; cross-shift repeat identical.
//
// Run: bun test lib/pipeline/filled_child_host_clip.test.ts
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

function wideChild(extra: Record<string, unknown> = {}) {
  return {
    bbox_mm: [35, 40, 65, 60] as [number, number, number, number],
    perimeter_mm: 128,
    shrink: 8,
    start_mm: [65, 50] as [number, number],
    collapse_mm: 3.026,
    notches: [NOTCH],
    ...extra,
  };
}

type Island = {
  perim_mm: number;
  bbox_mm: [number, number, number, number];
  start_mm: [number, number];
  outward_mm: [number, number];
};

const islCircle: Island = {
  perim_mm: 31.416,
  bbox_mm: [45, 45, 55, 55],
  start_mm: [55, 50],
  outward_mm: [1, 0],
};

function layer(
  island: Island,
  childRec?: ReturnType<typeof wideChild>,
  depth = 3,
): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: {
      // Drain stack3 landing: legit outer area (R40 circle
      // pi*40^2); 3063.053 was below the area-witness lower
      // bound (0.75*80*80 - island 78.5 = 4721.5) and the
      // HEAD guard refused the island branch to the MRR
      // fallback 49.630. Pins below re-measured at legit
      // area on the landed stack (HEAD legit-area values:
      // host circle 81.442, host rect 86.355, straddle
      // 105.703, all-empty 80.853, depth8 227.752, hostile
      // perim999 145.945, non-host/no-notch identical).
      area_mm2: 5026.548,
      perimeter_mm: 251.327,
      min_width_mm: 15,
      depth_mm: depth,
      corner_angles_deg: [],
      bbox_mm: [10, 10, 90, 90],
      shrink: 6.283,
      loop_count: 1,
      notches: [],
      island_count: 1,
      islands: [island],
      start_mm: [90, 50],
      winding_ccw: true,
      ...(childRec ? { child_outers: [childRec] } : {}),
    },
  } as PlanInputLayer;
}

const est = (l: PlanInputLayer) => estPocket(l, tool, st, null, 0, 0);

describe("filled child hosting/straddling the island: runs clip both", () => {
  test("host circle island: ledge+island-clipped runs + contour", () => {
    expect(est(layer(islCircle, wideChild()))).toBeCloseTo(84.032, 3);
  });

  test("host rect island: expanded-rect keep zone", () => {
    const islRect = { ...islCircle, perim_mm: 40 };
    expect(est(layer(islRect, wideChild()))).toBeCloseTo(84.189, 3);
  });

  test("straddled filled child clips against the island part inside it", () => {
    const islStraddle: Island = {
      perim_mm: 31.416,
      bbox_mm: [60, 45, 70, 55],
      start_mm: [70, 50],
      outward_mm: [1, 0],
    };
    expect(est(layer(islStraddle, wideChild()))).toBeCloseTo(106.927, 3);
  });

  test("all rings clip empty: loop skipped whole, no contour", () => {
    const islBigRect: Island = {
      perim_mm: 76,
      bbox_mm: [38, 43, 62, 57],
      start_mm: [62, 50],
      outward_mm: [1, 0],
    };
    expect(est(layer(islBigRect, wideChild()))).toBeCloseTo(69.592, 3);
  });

  test("host runs re-enter every level (depth 8)", () => {
    expect(est(layer(islCircle, wideChild(), 8))).toBeCloseTo(243.276, 3);
  });

  test("hostile island perim: disc clip, contour reads record, finite", () => {
    expect(est(layer({ ...islCircle, perim_mm: 999 }, wideChild()))).toBeCloseTo(
      148.535,
      3,
    );
    // Degenerate perim refuses the island branch whole
    // (islandEntryConsistent) — MRR fallback, base-identical.
    expect(
      est(layer({ ...islCircle, perim_mm: 0.001 }, wideChild())),
    ).toBeCloseTo(74.538, 3);
  });

  test("non-host filled child inside big island: runs unclipped, unchanged", () => {
    const islBig: Island = {
      perim_mm: 157.08,
      bbox_mm: [25, 25, 75, 75],
      start_mm: [75, 50],
      outward_mm: [1, 0],
    };
    expect(est(layer(islBig, wideChild()))).toBeCloseTo(62.172, 3);
  });

  test("no/malformed notches on host child: ring model unchanged", () => {
    expect(est(layer(islCircle, wideChild({ notches: undefined })))).toBeCloseTo(
      73.817,
      3,
    );
    const bad = { ...NOTCH, width_mm: Number.NaN };
    expect(est(layer(islCircle, wideChild({ notches: [bad] })))).toBeCloseTo(
      73.817,
      3,
    );
  });

  test("cross-shift: repeat pricing identical", () => {
    const a = est(layer(islCircle, wideChild()));
    const b = est(layer(islCircle, wideChild()));
    expect(b).toBe(a);
  });
});
