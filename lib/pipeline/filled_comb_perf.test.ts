// v426combfilledperf (recordcountexplosion §4.2): a legit
// comb (10000 tiny notches, sum orig <= perimeter) prices
// geometry-exact but slow — estPocketFilled's intervalRing
// runs an 80-step ternary + 60-step bisect sdf search for
// EVERY obstacle x edge x ring, and the chord ledge-safe
// test scans every ledge rect per surviving run. Census on
// base 22204d8 (battery log §0): comb n=100/1000 single
// calls ~0.4/1.9 s under fleet load, sparse comb n=500
// ~4.2 s (runs x ledges), tall comb (38 rings) n=200
// ~4.9 s; CPU profile: roundedRectSdf/hypot ~53% self.
// Corpus exposure: stored bench max 6 notches/layer, so
// this is a legit-geometry constant-factor fix, price-
// identical, no count cap. Perf budgets below are min-of-
// batch with >10x margin both ways (base seconds, fixed
// milliseconds) so fleet load does not flake them; price
// pins are base-measured, 3dp.
//
// Run: bun test lib/pipeline/filled_comb_perf.test.ts (pure).
// Suite-debt re-pin (2026-12-20): filled nominal APPROACH rapid 10mm/50=0.200 (d1880clip 2fe1ecca, decision 0194b6c5 E3-netted); pins predate it, fresh-measured.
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

function mk(
  W: number, H: number, perim: number,
  notches: unknown[], extra: Record<string, unknown> = {},
): PlanInputLayer {
  return {
    layer: "X", part: "P", operation: "pocket",
    start_depth: 0, cut_depth: 6,
    est: {
      area_mm2: (W * H) / 2, perimeter_mm: perim, min_width_mm: H,
      depth_mm: 6, bbox_mm: [0, 0, W, H], shrink: 8, loop_count: 1,
      notches, ...extra,
    },
  } as PlanInputLayer;
}

const combN = (n: number, step = 1) =>
  Array.from({ length: n }, (_, i) => ({
    width_mm: 0.4, mouth_mm: 0.4, orig_mm: 1.0,
    bbox_mm: [i * step, 0, i * step + 0.4, 0.5],
  }));

const comb10000 = () => mk(10000, 20, 20000, combN(10000));
const tall1000 = () => mk(10000, 200, 20400, combN(1000));
const sparse500 = () => mk(5000, 20, 10000, combN(500, 10));

function minMs(layer: PlanInputLayer, reps: number): [number, number] {
  let v = estPocket(layer, tool, st);
  let best = Infinity;
  for (let i = 0; i < reps; i++) {
    const t0 = performance.now();
    v = estPocket(layer, tool, st);
    best = Math.min(best, performance.now() - t0);
  }
  return [v, best];
}

describe("filled comb perf (v426combfilledperf)", () => {
  test("comb prices bit-identical at 3dp (base pins)", () => {
    expect(estPocket(mk(10000, 20, 20000, combN(1000)), tool, st))
      .toBeCloseTo(7677.904, 3);
    // Suite-debt: d1880clip 2fe1ecca sole mover probe
    // (parent sparse pin exact, mover = HEAD 4906.101).
    expect(estPocket(sparse500(), tool, st)).toBeCloseTo(4906.101, 3);
    expect(estPocket(mk(10000, 200, 20400, combN(200)), tool, st))
      .toBeCloseTo(103371.658, 3); // +0.200 APPROACH exact
    expect(estPocket(mk(10000, 20, 20000, combN(200), {
      island_count: 1,
      islands: [{
        perim_mm: 62.832, bbox_mm: [5000, 8, 5020, 12],
        start_mm: [5020, 10], outward_mm: [1, 0],
      }],
    }), tool, st)).toBeCloseTo(8210.236, 3); // composed +0.063, = filled_comb_decision pin
  }, 120_000);

  test("10000-notch comb prices fast, price unmoved", () => {
    const [v, ms] = minMs(comb10000(), 3);
    expect(v).toBeCloseTo(5256.052, 3);
    expect(ms).toBeLessThan(400);
  }, 120_000);

  test("tall comb (many rings x ledges) prices fast", () => {
    const [v, ms] = minMs(tall1000(), 3);
    expect(v).toBeCloseTo(100820.086, 3);
    expect(ms).toBeLessThan(400);
  }, 120_000);

  test("sparse comb (runs x ledges chord scan) prices fast", () => {
    const [, ms] = minMs(sparse500(), 3);
    expect(ms).toBeLessThan(250);
  }, 120_000);

  test("hostile forms: NaN notch + duplicate ledges price as base", () => {
    expect(estPocket(mk(60, 40, 208, [{
      width_mm: 2, mouth_mm: 2, orig_mm: 10,
      bbox_mm: [NaN, 36, 31, 40],
    }]), tool, st)).toBeCloseTo(40.784, 3);
    const dup = mk(10000, 20, 20000, Array.from({ length: 500 }, () => ({
      width_mm: 0.4, mouth_mm: 0.4, orig_mm: 1, bbox_mm: [100, 0, 100.4, 0.5],
    })));
    const [v, ms] = minMs(dup, 3);
    expect(v).toBeCloseTo(7872.336, 3);
    expect(ms).toBeLessThan(250);
  }, 120_000);

  test("cross-shift: repeat pricing after other layers is identical", () => {
    const comb = mk(10000, 20, 20000, combN(100));
    const first = estPocket(comb, tool, st);
    estPocket(mk(60, 40, 308, [
      { width_mm: 1.6, mouth_mm: 1.6, orig_mm: 55.6, bbox_mm: [0, 18.2, 27, 19.8] },
      { width_mm: 1.6, mouth_mm: 1.6, orig_mm: 55.6, bbox_mm: [33, 18.2, 60, 19.8] },
    ]), tool, st);
    expect(estPocket(comb, tool, st)).toBe(first);
    expect(first).toBeCloseTo(7955.716, 3);
  }, 120_000);
});
