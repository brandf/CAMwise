// v426perimtoolarge (bogusislandfields §4.1): island perim
// too LARGE vs its bbox, trusted by every consumer.
//
// Census (base ce75833, probe in battery log §0): the only
// perim bound any consumer applies above the refutable floor
// (perim >= 2*max(bbox span), v426bogusislandfields) is the
// absolute plausibleRecordPerim cap 0 < perim <= 1e6 — wired
// in filled (main), island branch, and finish (main +
// attributed), but NOT in the filled vanishing-runs
// (covered) branch, which checks finite > 0 alone: perim
// 1e9 prices 66,666,669.706 s there, perim 1 (below the
// 2*max floor) prices 3.107, and a second island's start
// 1000 mm outside its bbox prices +39.523 s of phantom
// horizontal. That branch is the refutable hole; M2 wires
// the same guards there.
//
// No bbox-derived cap can do better (decision pin): a comb
// island in a 12x12 bbox — base strip 1 mm, n teeth of width
// 6/n mm separated by 6/n mm gaps, teeth reaching the bbox
// top — has exact perimeter 26 + 22n (measured from the
// explicit polygon below: n=1 48, n=6 158 with 1 mm teeth,
// n=12 290 with 0.5 mm teeth, n=417 9200, n=1000 22026).
// For any proposed cap C, n > (C-26)/22 is a legit island
// in the same bbox refuting it; teeth/gap width is the only
// thing that shrinks, and no stored field bounds it (the
// classifier emits segsPerimeter of the actual wire; a
// gear/knurl/comb/text island is ordinary geometry). An
// empirical cap from the corpus is likewise unsafe: the
// five stored bench jobs carry ZERO island records (their
// est predates the field), so corpus ratios say nothing
// about fresh-classified or hand-written legit records.
// The absolute 1e6 cap (1 km contour, descriptor-fields
// guard) is therefore the only upper bound, and a perim
// under it prices as today however large vs the bbox:
// filled 1441.335 / finish 681.159 / annulus 689.355 at
// perim 10000 (fresh on ce75833; the bogusislandfields-era
// filled figure 1477.817 predates the filled interval
// ring model — finish is unchanged to the digit).
//
// Run: bun test lib/pipeline/perim_too_large.test.ts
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
const tool127 = makeEndmill(12.7, st);

function layer(est: PlanInputLayer["est"], cut = 6): PlanInputLayer {
  return { layer: "X", part: "P", operation: "pocket", start_depth: 0, cut_depth: cut, est };
}

/** Exact perimeter of the comb polygon in a 12x12 bbox:
 * base strip y in [0,1], n teeth width 6/n, gap 6/n,
 * reaching y=12. Closed form 26 + 22n. */
function combPerim(n: number): number {
  const w = 12, h = 12, pitch = w / n, tw = pitch / 2;
  const pts: [number, number][] = [[0, 0], [w, 0], [w, 1]];
  for (let i = n - 1; i >= 0; i--) {
    const x = i * pitch;
    pts.push([x + tw, 1], [x + tw, h], [x, h], [x, 1]);
  }
  pts.push([0, 0]);
  let p = 0;
  for (let i = 1; i < pts.length; i++) {
    p += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
  }
  return p;
}

// Filled 60x40 + dia-12 island bbox (bogus_island_fields synth).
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

// Island-branch annulus (bogus_island_fields synth).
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

// Finish circle (bogus_island_fields synth).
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

// Filled vanishing-runs / covered comb (filled_vanish_entry
// synth): ledges cover the bbox, island contours alone fly.
const NOTCHES = [
  [6, 0, 18, 24], [30, 0, 42, 24], [30, 24, 42, 48], [6, 24, 18, 48],
].map((b) => ({
  width_mm: 12, mouth_mm: 12, orig_mm: 60,
  bbox_mm: b as [number, number, number, number],
}));
const COMB: PlanInputLayer["est"] = {
  area_mm2: 1152, perimeter_mm: 384, min_width_mm: 6, depth_mm: 6,
  bbox_mm: [0, 0, 48, 48], shrink: 8, loop_count: 1, notches: NOTCHES,
  island_count: 1,
};
const C_ISL = {
  perim_mm: 8 * Math.PI,
  bbox_mm: [20, 20, 28, 28] as [number, number, number, number],
  start_mm: [28, 24] as [number, number],
  outward_mm: [1, 0] as [number, number],
  wall_gap_mm: 2,
};
const covered = (isl: unknown) =>
  estPocket(layer({ ...COMB, islands: [isl] as never }), tool127, st);

describe("perim too large: no bbox cap separates comb from hostile (decision pin)", () => {
  test("comb in 12x12 bbox: perim 26+22n, unbounded as teeth thin", () => {
    for (const n of [1, 2, 3, 6, 12, 24, 60, 417, 1000]) {
      expect(combPerim(n)).toBeCloseTo(26 + 22 * n, 6);
    }
    // 1 mm teeth/gaps already read 3.29x the bbox perimeter;
    // 0.5 mm teeth 6.04x. Any cap at or below those ratios
    // refutes ordinary machinable geometry.
    expect(combPerim(6) / 48).toBeCloseTo(3.292, 3);
    expect(combPerim(12) / 48).toBeCloseTo(6.042, 3);
  });

  test("serpentine legit island unmoved: comb perims price as today", () => {
    expect(filled({ ...ISL, perim_mm: combPerim(6) })).toBeCloseTo(134.089, 3);
    expect(filled({ ...ISL, perim_mm: combPerim(12) })).toBeCloseTo(151.688, 3);
    expect(finish({ ...F, perim_mm: 158 })).toBeCloseTo(25.032, 3);
    expect(covered({ ...C_ISL, perim_mm: 158 })).toBeCloseTo(
      covered(C_ISL) + 2 * (158 - 8 * Math.PI) / 30, 6);
  });

  test("perim 10000 priced as today everywhere (decision pin, fresh pins)", () => {
    expect(filled({ ...ISL, perim_mm: 10000 })).toBeCloseTo(1446.354, 3);
    expect(annulus({ ...A, perim_mm: 10000 })).toBeCloseTo(689.048, 3);
    expect(finish({ ...F, perim_mm: 10000 })).toBeCloseTo(681.159, 3);
    expect(covered({ ...C_ISL, perim_mm: 10000 })).toBeCloseTo(669.707, 3);
  });

  test("absolute cap boundary: 1e6 priced, above dropped (filled/island/finish)", () => {
    expect(filled({ ...ISL, perim_mm: 1e6 })).toBeGreaterThan(100000);
    expect(filled({ ...ISL, perim_mm: 1e6 + 1 })).toBeCloseTo(filledOnly, 9);
    expect(annulus({ ...A, perim_mm: 1e6 })).toBeGreaterThan(60000);
    // Cohort F re-pin: fallthroughentries entry guard
    // re-prices the dropped annulus 26.767 -> 25.937.
    expect(annulus({ ...A, perim_mm: 1e6 + 1 })).toBeCloseTo(25.937, 3);
    expect(finish({ ...F, perim_mm: 1e6 })).toBeGreaterThan(60000);
    expect(finish({ ...F, perim_mm: 1e6 + 1 })).toBeCloseTo(finishOnly, 9);
  });

  test("NaN / Infinity perim bounded everywhere", () => {
    for (const p of [Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(filled({ ...ISL, perim_mm: p })).toBeCloseTo(filledOnly, 9);
      expect(finish({ ...F, perim_mm: p })).toBeCloseTo(finishOnly, 9);
      expect(covered({ ...C_ISL, perim_mm: p })).toBe(0);
    }
  });
});

describe("perim too large: covered vanishing-runs branch guard hole (RED)", () => {
  test("honest covered record unmoved", () => {
    expect(covered(C_ISL)).toBeCloseTo(4.715, 3);
    // Cohort F re-pin: slit bbox (one span zero) now
    // drops under the composed island entry guard
    // (fallthroughentries/islandEntryConsistent) — 0,
    // never a phantom covered term.
    expect(covered({
      perim_mm: 24.1, bbox_mm: [24, 18, 24, 30], start_mm: [24, 30], outward_mm: [0, 1],
    })).toBe(0);
  });

  test("huge perim above the absolute cap drops, as everywhere else", () => {
    expect(covered({ ...C_ISL, perim_mm: 1e6 })).toBeGreaterThan(60000);
    expect(covered({ ...C_ISL, perim_mm: 1e6 + 1 })).toBe(0);
    expect(covered({ ...C_ISL, perim_mm: 1e9 })).toBe(0);
  });

  test("perim below the 2*max-span floor drops, as everywhere else", () => {
    expect(covered({ ...C_ISL, perim_mm: 1 })).toBe(0);
    expect(covered({ ...C_ISL, perim_mm: 15.9 })).toBe(0);
    expect(covered({ ...C_ISL, perim_mm: 16 })).toBeGreaterThan(0);
  });

  test("second island start far outside its bbox drops (phantom horizontal)", () => {
    const two = (s2: [number, number]) => estPocket(layer({
      ...COMB, island_count: 2,
      islands: [
        { perim_mm: 6 * Math.PI, bbox_mm: [21, 15, 27, 21], start_mm: [27, 18], outward_mm: [1, 0] },
        { perim_mm: 6 * Math.PI, bbox_mm: [21, 27, 27, 33], start_mm: s2, outward_mm: [1, 0] },
      ] as never,
    }), tool127, st);
    expect(two([27, 30])).toBeCloseTo(14.295, 3);
    expect(two([1027, 30])).toBe(0);
  });
});

describe("perim too large: cross-shift (state carried across runs)", () => {
  test("hostile call leaves no state: honest record prices identically after", () => {
    const before = filled(ISL);
    filled({ ...ISL, perim_mm: 1e9 });
    covered({ ...C_ISL, perim_mm: 1e9 });
    finish({ ...F, perim_mm: 1e9 });
    expect(filled(ISL)).toBe(before);
    expect(covered(C_ISL)).toBeCloseTo(4.715, 3);
    // Same stored layer re-priced (next run / next shift):
    // byte-identical, no record mutation by the estimator.
    const rec = { ...ISL, perim_mm: 10000 };
    const snapshot = JSON.stringify(rec);
    expect(filled(rec)).toBe(filled(rec));
    expect(JSON.stringify(rec)).toBe(snapshot);
  });
});
