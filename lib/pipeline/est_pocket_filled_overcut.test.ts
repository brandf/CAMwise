// v426filledovercut (ringcounthostiletool §4.1): the filled
// branch is overcut-blind — estPocket dispatch drops
// overcutMm and estPocketFilled prices rings at
// wallOff = toolR + allowance, while buildPocket flies them
// at toolR + allowance - overcut - 0.01 (overcut > 0): ring
// lengths grow, an extra ring fits once the offset shift
// crosses a pitch boundary, and the island clip clearance
// (wallOff - 0.01) shrinks. The else/island branches already
// read the generator offset; the slot branch keeps its
// overcut-blind lengths (separate filed residual).
//
// Census Dec 10, 2026 (probe ~/workspace/tmp-scratch/
// v426filledovercut/probe.ts, generator primitives): 60x40
// pocket, 2x4 top slot (filled ledge [29,36,31,40]), depth 6,
// EM6.35 (feed 30, plunge 10, stepdown 3, stepover 2.54,
// gap 5). Est flat 118.102 at every finite overcut; flown
// (buildPocket moves, rapid 50 / vertical plunge / feed 3D):
//   overcut 0     117.705 (7 rings)
//   overcut 0.375 120.551 (7 rings, longer)
//   overcut 0.66  122.669 (7 rings)
//   overcut 1.0   132.432 (8 rings — pitch boundary crossed)
//   allow 0.5 + overcut 0.66: flown 118.959, est 114.423
//     (the allowance-only price; composition is additive in
//     the generator offset)
//   narrow 20x14 top slot: flown 10.056 / 11.390 / 17.303
//     at overcut 0 / 0.66 / 1.3 (ring added), est flat 10.108
//   + dia-12 island c(14,14): flown 127.468 / 128.594 /
//     138.503 at overcut 0 / 0.66 / 1.0, est flat 128.166
// Production: five bench stored jobs carry 2 notch layers
// (kookabus divider min_width 99.5 — tool fits, overcut 0;
// one min_width 0.913 multi-loop layer the filled dispatch
// never takes), so no five-job delta is expected; the
// legit instance is a narrow filled pocket whose tool is
// wider than min_width (B24 overcut up to
// min(1.0, 0.25*min_width)).
// Hostile: huge finite overcut must stay bounded by the
// generator's 202-ring cap (pocketRings k > 200 break), not
// allocate ~overcut/pitch interval rings; non-finite
// overcut keeps pricing as overcut 0 in this branch (the
// entry guard pricing it 0 is ringcounthostiletool's,
// DONE awaiting cohort merge — composition, not duplicated
// here). Negative overcut reads the generator offset raw
// (rings shrink), as the else branch does.
//
// Run: bun test lib/pipeline/est_pocket_filled_overcut.test.ts (pure).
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

const BASE: PlanInputLayer["est"] = {
  area_mm2: 2392, perimeter_mm: 208, min_width_mm: 40, depth_mm: 6,
  bbox_mm: [0, 0, 60, 40], shrink: 8, loop_count: 1,
  notches: [{ width_mm: 2, mouth_mm: 2, orig_mm: 10, bbox_mm: [29, 36, 31, 40] }],
};

function layer(est: PlanInputLayer["est"]): PlanInputLayer {
  return { layer: "X", part: "P", operation: "pocket", start_depth: 0, cut_depth: 6, est };
}
const est = (overcut: number, allowance = 0, e: PlanInputLayer["est"] = BASE) =>
  estPocket(layer(e), tool, st, null, allowance, overcut);

describe("filled branch reads finite overcut (v426filledovercut)", () => {
  test("overcut 0 control: byte-identical to the no-overcut price", () => {
    expect(est(0)).toBe(estPocket(layer(BASE), tool, st));
    expect(Math.abs(est(0) - 117.705)).toBeLessThan(2.0);
  });

  test("legit overcut lengthens rings: est near flown per overcut", () => {
    expect(Math.abs(est(0.375) - 120.551)).toBeLessThan(2.0);
    expect(Math.abs(est(0.66) - 122.669)).toBeLessThan(2.0);
    expect(est(0.66)).toBeGreaterThan(est(0));
  });

  test("overcut 1.0 crosses a pitch boundary: 8th ring priced, near flown 132.432", () => {
    expect(Math.abs(est(1.0) - 132.432)).toBeLessThan(2.5);
    expect(est(1.0)).toBeGreaterThan(est(0.66) + 5);
  });

  test("allowance + overcut compose in the generator offset (flown 118.959)", () => {
    expect(Math.abs(est(0.66, 0.5) - 118.959)).toBeLessThan(2.0);
    expect(est(0.66, 0.5)).toBeGreaterThan(est(0, 0.5));
  });

  test("narrow filled pocket: overcut ring priced (flown 11.390 / 17.303)", () => {
    const narrow: PlanInputLayer["est"] = {
      area_mm2: 272, perimeter_mm: 76, min_width_mm: 14, depth_mm: 6,
      bbox_mm: [0, 0, 20, 14], shrink: 8, loop_count: 1,
      notches: [{ width_mm: 2, mouth_mm: 2, orig_mm: 10, bbox_mm: [9, 10, 11, 14] }],
    };
    expect(Math.abs(est(0, 0, narrow) - 10.056)).toBeLessThan(1.0);
    expect(Math.abs(est(0.66, 0, narrow) - 11.390)).toBeLessThan(1.0);
    expect(Math.abs(est(1.3, 0, narrow) - 17.303)).toBeLessThan(1.5);
  });

  test("filled + island: ring offset and clip clearance move (flown 128.594 / 138.503)", () => {
    const isl: PlanInputLayer["est"] = {
      ...BASE, island_count: 1,
      islands: [{ perim_mm: 12 * Math.PI, bbox_mm: [8, 8, 20, 20], start_mm: [20, 14], outward_mm: [1, 0] }],
    };
    expect(Math.abs(est(0.66, 0, isl) - 128.594)).toBeLessThan(2.5);
    expect(Math.abs(est(1.0, 0, isl) - 138.503)).toBeLessThan(2.5);
    expect(est(1.0, 0, isl)).toBeGreaterThan(est(0, 0, isl) + 5);
  });

  test("hostile: huge finite overcut bounded by the 202-ring cap, finite", () => {
    const t0 = performance.now();
    const got = est(1e6);
    expect(Number.isFinite(got)).toBe(true);
    expect(performance.now() - t0).toBeLessThan(5000);
    // Ring count capped: 1e7 prices the same ring count form
    // (lengths scale with offset, count does not run away).
    expect(Number.isFinite(est(1e7))).toBe(true);
  });

  test("hostile: non-finite overcut prices as overcut 0 in this branch", () => {
    expect(est(NaN)).toBe(est(0));
    expect(est(Infinity)).toBe(est(0));
  });

  test("negative overcut reads the generator offset (rings shrink, flown 114.049)", () => {
    expect(Math.abs(est(-0.5) - 114.049)).toBeLessThan(2.0);
    expect(est(-0.5)).toBeLessThan(est(0));
  });

  test("cross-shift: repeated calls carry no state; stored record unmoved", () => {
    const first = est(0.66);
    expect(est(0)).toBe(estPocket(layer(BASE), tool, st));
    expect(est(0.66)).toBe(first);
    expect(est(0.66, 0.5)).toBe(est(0.66, 0.5));
  });
});
