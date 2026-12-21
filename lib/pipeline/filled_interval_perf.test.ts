// v426filledperf (filledbandchord §4.4): estPocketFilled
// interval ring model cost. Census Dec 10, 2026 on base
// 19d97c2: the filed "~3 ms/call on D18.80 (band 0.5 ms)"
// was measured on the filledbandchord branch, where the
// interval model prices filled-only layers; on this base
// D18.80 (no islands) still prices by the band model and
// the interval model runs only with valid island records
// (filledislandclip) — but it is the same intervalRing the
// stack union makes unconditional (filledbandchord §4.2),
// and first-hand it is far slower than 3 ms: synth
// filled+island EM6.35 median 6.2 ms/call (min batch
// 3.7 ms), D18.80 geometry + island EM9.53 median
// 25.3 ms/call (min 15.8 ms) under fleet load, vs band
// medians 0.13-0.17 ms. Hot path: per ring x edge x
// obstacle (D18.80+island EM9.53: 12 rings x 4 edges x 3
// obstacles = 144 pairs, ~70% far / ~4% whole / ~26%
// partial) an 80-step ternary search plus two 60-step
// bisections over roundedRectSdf — up to ~282 sdf evals
// per pair, ~40k per est call, to find where an
// axis-aligned segment crosses a rounded rect's offset
// boundary, which is analytic.
//
// Perf budgets use the minimum batch, not the median:
// under fleet load (loadavg 20-30 on 4 cores while this
// was measured) the median wall batch measures the
// scheduler, not the code; the quietest batch is the
// closest to true cost and was still >7x over budget at
// base. Perf only: prices must not move. The value pins below
// are the base doubles; a faster interval computation
// must reproduce them to 1e-9 s (pin precision — the
// analytic root and the bisection root differ only at
// float-rounding scale, measured in the battery log).
// Invalid island records keep pricing filled-only
// byte-identical, hostile records stay finite/same.
//
// Run: bun test lib/pipeline/filled_interval_perf.test.ts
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

const FILLED: PlanInputLayer["est"] = {
  area_mm2: 2392, perimeter_mm: 208, min_width_mm: 40, depth_mm: 6,
  bbox_mm: [0, 0, 60, 40], shrink: 8, loop_count: 1,
  notches: [{ width_mm: 2, mouth_mm: 2, orig_mm: 10, bbox_mm: [29, 36, 31, 40] }],
};
const ISL = {
  perim_mm: 20 * Math.PI, bbox_mm: [20, 10, 40, 30] as [number, number, number, number],
  start_mm: [40, 20] as [number, number], outward_mm: [1, 0] as [number, number],
};
// Stored kookabus D18.80 est (bench job.json, read-only
// fixture; copied here so the pin is self-contained).
const D1880: PlanInputLayer = {
  layer: "P01_P01__POCKET_D18.80", part: "P01_P01", operation: "pocket",
  start_depth: 0, cut_depth: 18.8,
  est: {
    area_mm2: 13032.435, bbox_mm: [27.525, 27.525, 160.525, 127.025],
    depth_mm: 18.8, loop_count: 1, min_width_mm: 99.5,
    notches: [
      { bbox_mm: [100.025, 91.525, 160.525, 93.125], mouth_mm: 1.6, orig_mm: 122.6, width_mm: 1.6 },
      { bbox_mm: [27.525, 91.525, 88.025, 93.125], mouth_mm: 1.6, orig_mm: 122.6, width_mm: 1.6 },
    ],
    perimeter_mm: 705.283, shrink: 8.0,
  },
};
const D1880_ISL: PlanInputLayer = {
  ...D1880,
  est: {
    ...D1880.est, island_count: 1,
    islands: [{
      perim_mm: 40 * Math.PI, bbox_mm: [74, 47, 114, 87],
      start_mm: [114, 67], outward_mm: [1, 0],
    }],
  },
};

function layer(est: PlanInputLayer["est"]): PlanInputLayer {
  return { layer: "X", part: "P", operation: "pocket", start_depth: 0, cut_depth: 6, est };
}
const synthIsl = () => layer({ ...FILLED, island_count: 1, islands: [ISL] });

/** Min per-call ms over batches (see header: median
 * wall time under fleet load measures the scheduler). */
function minMsPerCall(lay: PlanInputLayer, dia: number, n: number): number {
  const tool = makeEndmill(dia, st);
  let v = estPocket(lay, tool, st);
  for (let i = 0; i < 50; i++) v = estPocket(lay, tool, st);
  const ts: number[] = [];
  for (let b = 0; b < 21; b++) {
    const t0 = performance.now();
    let s = 0;
    for (let i = 0; i < n; i++) s += estPocket(lay, tool, st);
    ts.push((performance.now() - t0) / n);
    if (s === 12345) console.log(v);
  }
  ts.sort((a, b) => a - b);
  return ts[0]!;
}

describe("filled interval model perf (v426filledperf)", () => {
  test("interval pins reproduce stacked tree to 1e-9 (+0.200 APPROACH chunk10; D1880 d1880clip chunk O)", () => {
    const em635 = makeEndmill(6.35, st);
    const em953 = makeEndmill(9.53, st);
    expect(Math.abs(estPocket(layer(FILLED), em635, st) - 118.30218748615303)).toBeLessThan(1e-9);
    expect(Math.abs(estPocket(synthIsl(), em635, st) - 122.23930662047817)).toBeLessThan(1e-9);
    expect(Math.abs(estPocket(synthIsl(), em953, st) - 72.57525882194533)).toBeLessThan(1e-9);
    // Suite-debt chunk O: d1880clip 2fe1ecca sole mover
    // (probe parent = old pins exact, HEAD = mover exact;
    // +8.497/+6.047/+10.192 intercept/clip composition,
    // PROD est 1980.682 both censuses, chunk I resolution).
    expect(Math.abs(estPocket(D1880, em953, st) - 1980.6820463932784)).toBeLessThan(1e-9);
    expect(Math.abs(estPocket(D1880_ISL, em953, st) - 1969.9995089539618)).toBeLessThan(1e-9);
    expect(Math.abs(estPocket(D1880_ISL, em635, st) - 3131.6136074801193)).toBeLessThan(1e-9);
  });

  test("hostile/invalid records: same refusal/fallback, finite", () => {
    const tool = makeEndmill(6.35, st);
    const filledOnly = estPocket(layer(FILLED), tool, st);
    // Invalid island records price filled-only byte-identical.
    expect(estPocket(layer({ ...FILLED, island_count: 1 }), tool, st)).toBe(filledOnly);
    expect(estPocket(layer({
      ...FILLED, island_count: 1,
      islands: [{ ...ISL, bbox_mm: [20, 10, 20, 30] }],
    }), tool, st)).toBe(filledOnly);
    // Island covering the pocket: finite, base value.
    const cover = estPocket(layer({
      ...FILLED, island_count: 1,
      islands: [{ perim_mm: 200, bbox_mm: [0, 0, 60, 40], start_mm: [60, 20], outward_mm: [1, 0] }],
    }), tool, st);
    expect(Number.isFinite(cover)).toBe(true);
    expect(Math.abs(cover - 15.043274223353013)).toBeLessThan(1e-9); // covering island: locus-vanish composition, B+C stack measured fresh
    // NaN/inverted/huge ledge bboxes: guarded upstream,
    // same finite price as each other (base 73.0288188976378).
    for (const bbox of [
      [NaN, 36, 31, 40], [31, 40, 29, 36], [-1e6, -1e6, 1e6, 1e6],
    ] as [number, number, number, number][]) {
      const v = estPocket(layer({
        ...FILLED, island_count: 1, islands: [ISL],
        notches: [{ width_mm: 2, mouth_mm: 2, orig_mm: 10, bbox_mm: bbox }],
      }), tool, st);
      expect(Number.isFinite(v)).toBe(true);
      expect(Math.abs(v - 73.0288188976378)).toBeLessThan(1e-9);
    }
  });

  test("interval est call under 0.5 ms (synth EM6.35, min batch)", () => {
    // Base median 6.2 ms/call (min batch 3.7 ms) — RED by
    // >7x even on the quietest batch; analytic form is
    // ~100x under the budget, so fleet load cannot flake it.
    expect(minMsPerCall(synthIsl(), 6.35, 20)).toBeLessThan(0.5);
  }, 60_000);

  test("interval est call under 1 ms (D18.80+island EM9.53, min batch)", () => {
    // Base median 25.3 ms/call (min batch 15.8 ms).
    expect(minMsPerCall(D1880_ISL, 9.53, 20)).toBeLessThan(1.0);
  }, 60_000);
});
