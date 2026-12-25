// v426bogusislandfields (boguswallgap §4.4): island-record
// field consistency. Census of IslandRecord consumers:
//   estPocketFilled  perim (contour) + start/outward (entry
//                    rapid); outward unit-guarded, the rest
//                    trusted — far start +58.6 s, NaN start
//                    NaN total, Infinity perim Infinity.
//   estPocketIsland  same fields + bbox centre/radius;
//                    outward unit-guarded, far start +40 s
//                    of phantom rapid, tiny perim under-prices.
//   estFinish        perim only (start/outward unread);
//                    tiny perim under-prices; bogus/absent
//                    bbox refutes nothing (prior pin).
//   planner clip     wall_gap_mm only (adjacent slice).
//   stages shift     translates bbox/start, decides nothing.
// Refutable inconsistencies: perim < 2*max(bbox w,h) (a closed
// curve's projection varies by 2w and 2h), start far outside
// the bbox (classifier bbox is sampled-poly, so an honest
// start can sit up to ~1/10 of the bbox span outside it —
// wireSamplePoints i/12 excludes edge ends), non-finite
// fields, invalid bbox. Unrefutable: perim too LARGE (a
// serpentine island in the same bbox), outward direction
// (unit already guarded where read) — decision-pinned below.
//
// Run: bun test lib/pipeline/bogus_island_fields.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFinish,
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

function layer(est: PlanInputLayer["est"], cut = 6): PlanInputLayer {
  return { layer: "X", part: "P", operation: "pocket", start_depth: 0, cut_depth: cut, est };
}

// Filled 60x40 (filled_island_contour synth) + dia-12 island.
const FILLED: PlanInputLayer["est"] = {
  area_mm2: 2400, perimeter_mm: 200, min_width_mm: 40, depth_mm: 6,
  bbox_mm: [0, 0, 60, 40], shrink: 8, loop_count: 1,
  notches: [{ width_mm: 4, mouth_mm: 4, orig_mm: 12, bbox_mm: [25, 18, 35, 22] }],
};
const ISL = {
  perim_mm: 12 * Math.PI,
  bbox_mm: [8, 8, 20, 20] as [number, number, number, number],
  start_mm: [20, 14] as [number, number],
  outward_mm: [1, 0] as [number, number],
};
const filled = (isl: unknown) =>
  estPocket(layer({ ...FILLED, island_count: 1, islands: [isl] as never }), tool, st);
const filledOnly = estPocket(layer(FILLED), tool, st);

// Island-branch annulus (island_branch synth).
const ANN: PlanInputLayer["est"] = {
  area_mm2: 1587, perimeter_mm: 144.513, min_width_mm: 5.03, depth_mm: 1.5,
  corner_angles_deg: [], corner_radius_mm: 23,
  bbox_mm: [26.35, 26.35, 72.35, 72.35], shrink: 6.431, loop_count: 1,
  notches: [], island_count: 1, start_mm: [72.35, 49.35], winding_ccw: true,
  child_outers: [{
    bbox_mm: [34.35, 34.35, 64.35, 64.35], perimeter_mm: 94.248,
    shrink: 6.431, start_mm: [64.35, 49.35],
  }],
};
const A = {
  perim_mm: 112.909,
  bbox_mm: [31.38, 31.38, 67.32, 67.32] as [number, number, number, number],
  start_mm: [67.32, 49.35] as [number, number],
  outward_mm: [1, 0] as [number, number],
};
const annulus = (isl: unknown) =>
  estPocket(layer({ ...ANN, islands: [isl] as never }, 1.5), tool, st, null, 0, 0.66);

// Finish circle (est_finish_island synth).
const CIRC = { perimeter_mm: 188.496, depth_mm: 8, loop_count: 1 };
const F = {
  perim_mm: 62.832,
  bbox_mm: [40, 40, 60, 60] as [number, number, number, number],
  start_mm: [60, 50] as [number, number],
  outward_mm: [1, 0] as [number, number],
};
const finish = (isl: unknown) =>
  estFinish(layer({ ...CIRC, island_count: 1, islands: [isl] as never }, 8), tool, st, []);
const finishOnly = estFinish(layer(CIRC, 8), tool, st, []);

describe("bogus island fields: filled branch", () => {
  test("honest record priced as today", () => {
    expect(filled(ISL)).toBeCloseTo(122.337, 3);
  });
  test("start far outside island bbox: contours dropped", () => {
    expect(filled({ ...ISL, start_mm: [1020, 14] })).toBeCloseTo(filledOnly, 9);
  });
  test("start slightly outside sampled bbox stands (honest form)", () => {
    expect(filled({ ...ISL, start_mm: [21, 14] })).toBeCloseTo(122.375, 3);
  });
  test("perim below 2*max(bbox span) dropped; at bound stands", () => {
    expect(filled({ ...ISL, perim_mm: 1 })).toBeCloseTo(filledOnly, 9);
    expect(filled({ ...ISL, perim_mm: 23.9 })).toBeCloseTo(filledOnly, 9);
    expect(filled({ ...ISL, perim_mm: 24 })).toBeCloseTo(120.512, 3);
  });
  test("non-finite start/perim dropped, total stays finite", () => {
    expect(filled({ ...ISL, start_mm: [Number.NaN, 14] })).toBeCloseTo(filledOnly, 9);
    expect(filled({ ...ISL, perim_mm: Number.POSITIVE_INFINITY })).toBeCloseTo(filledOnly, 9);
  });
  test("bogus bbox dropped; slit bbox (one span zero) stands", () => {
    expect(filled({ ...ISL, bbox_mm: [Number.NaN, 8, 20, 20] })).toBeCloseTo(filledOnly, 9);
    expect(filled({
      perim_mm: 24.1, bbox_mm: [14, 8, 14, 20], start_mm: [14, 20], outward_mm: [0, 1],
    })).toBeCloseTo(117.489, 3);
  });
  test("non-unit outward already guarded (census pin)", () => {
    expect(filled({ ...ISL, outward_mm: [2, 0] })).toBeCloseTo(filledOnly, 9);
  });
  test("huge perim unrefutable, priced as today (decision pin)", () => {
    expect(filled({ ...ISL, perim_mm: 10000 })).toBeGreaterThan(1000);
  });
});

describe("bogus island fields: island branch", () => {
  test("honest record priced as today", () => {
    expect(annulus(A)).toBeCloseTo(29.909, 3); // contour at wallOff (v428estimatorisland; was 30.216 at toolR+allowance)
  });
  test("start far outside bbox / tiny perim: MRR fallback", () => {
    // v426fallthroughentries composition: the generic
    // fallthrough contour-entry term now takes the same
    // guard, so the refused record no longer re-prices its
    // entry there (was 26.767 = 25.937 + 0.830 entry at
    // depth 1.5); both forms land on the no-records price.
    expect(annulus({ ...A, start_mm: [1067.32, 49.35] })).toBeCloseTo(25.937, 3);
    expect(annulus({ ...A, perim_mm: 1 })).toBeCloseTo(25.937, 3);
  });
  test("non-unit outward already guarded (census pin)", () => {
    expect(annulus({ ...A, outward_mm: [2, 0] })).toBeCloseTo(25.937, 3);
  });
});

describe("bogus island fields: finish", () => {
  test("honest record priced as today", () => {
    expect(finish(F)).toBeCloseTo(18.694, 3);
  });
  test("perim below bbox bound: island contour dropped", () => {
    expect(finish({ ...F, perim_mm: 1 })).toBeCloseTo(finishOnly, 9);
  });
  test("bogus/absent bbox: perim unrefuted, priced as today (decision pin)", () => {
    // Prior finish-clip pin: hand-written nonsense must not
    // zero a flown finish — no usable bbox refutes nothing.
    expect(finish({ ...F, bbox_mm: [Number.NaN, 40, 60, 60] })).toBeCloseTo(18.694, 3);
    expect(finish({ perim_mm: 62.832, start_mm: [60, 50], outward_mm: [1, 0] }))
      .toBeCloseTo(18.694, 3);
  });
  test("start/outward unread here: bogus values change nothing (census pin)", () => {
    expect(finish({ ...F, start_mm: [1060, 50] })).toBeCloseTo(18.694, 3);
    expect(finish({ ...F, outward_mm: [2, 0] })).toBeCloseTo(18.694, 3);
  });
  test("huge perim unrefutable, priced as today (decision pin)", () => {
    expect(finish({ ...F, perim_mm: 10000 })).toBeGreaterThan(600);
  });
});
