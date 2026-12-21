// v426combnotchperf — DECISION PIN, duplicate-closed.
//
// Premise (recordcountexplosion §4.2): legit comb with 10000
// tiny notches ~0.28 s/call in the filled model. Census on
// base ce75833 (battery log §0, probe in
// ~/workspace/tmp-scratch/v426combnotchperf/probe.ts, fleet
// load ~12-19): comb100 7955.516 ~128-138 ms min-of-3,
// comb1000 7677.704 ~0.95-1.09 s — premise TRUE on this base
// because the closing slice is not merged into it yet.
//
// The mechanism already exists and is verifier-READY:
// v426combfilledperf (base 22204d8, tip beba09b, READY
// conditional stacked-cohort, battery §5) — closed-form
// forbidden intervals on axis-aligned ring edges + lazy grid
// ledge-safe index, perf budgets in filled_comb_perf.test.ts.
// First-hand on that tip, same probe: comb1000 7677.704 in
// 9.9-31.6 ms, comb10000 5255.852 in 52.7 ms, prices
// bit-identical to base. Building a second mechanism here
// would duplicate it, so this slice is a decision pin only:
// price-exactness forms that must survive the stack
// composition (recordcountexplosion + filledperf +
// combfilledperf filled hunks), with NO perf budget — the
// budget is owned by filled_comb_perf.test.ts and a second
// timing assert here would only add load flake. If the stack
// drops the analytic interval, that test goes red; if the
// stack moves a price, these pins go red. No count cap:
// notches are geometry (sum orig <= perimeter for legit
// combs), stored bench max 6 notches/layer.
//
// Run: bun test lib/pipeline/filled_comb_decision.test.ts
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

describe("filled comb decision pin (v426combnotchperf)", () => {
  test("legit comb prices exact (base-measured, must survive stack)", () => {
    expect(estPocket(mk(10000, 20, 20000, combN(100)), tool, st))
      .toBeCloseTo(7955.716, 3);
    expect(estPocket(mk(10000, 20, 20000, combN(1000)), tool, st))
      .toBeCloseTo(7677.904, 3);
  }, 120_000);

  test("comb + island prices exact", () => {
    expect(estPocket(mk(10000, 20, 20000, combN(200), {
      island_count: 1,
      islands: [{
        perim_mm: 62.832, bbox_mm: [5000, 8, 5020, 12],
        start_mm: [5020, 10], outward_mm: [1, 0],
      }],
    }), tool, st)).toBeCloseTo(8210.236, 3); // composed +0.063
  }, 120_000);

  test("hostile notch records never invent geometry or prices", () => {
    // NaN / negative / huge notch records all price as the
    // same absent-geometry form (40.784, base-measured and
    // identical on the combfilledperf tip) — the stack must
    // keep hostile records on the exact fallback path.
    const forms = [
      { width_mm: 2, mouth_mm: 2, orig_mm: 10, bbox_mm: [NaN, 36, 31, 40] },
      { width_mm: -2, mouth_mm: -2, orig_mm: -10, bbox_mm: [29, 36, 31, 40] },
      { width_mm: 1e9, mouth_mm: 1e9, orig_mm: 1e9, bbox_mm: [0, 0, 1e9, 1e9] },
    ];
    for (const notch of forms) {
      const v = estPocket(mk(60, 40, 208, [notch]), tool, st);
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeCloseTo(40.784, 3);
    }
  }, 120_000);

  test("distinct near-duplicate ledges price exact (no dedupe collapse)", () => {
    // 200 ledges offset by 0.001 each: distinct records the
    // grid/dedupe forms must not collapse into one. Price
    // base-measured, identical on combfilledperf tip.
    const nearDup = mk(10000, 20, 20000,
      Array.from({ length: 200 }, (_, i) => ({
        width_mm: 0.4, mouth_mm: 0.4, orig_mm: 1,
        bbox_mm: [100 + i * 0.001, 0, 100.4 + i * 0.001, 0.5],
      })));
    expect(estPocket(nearDup, tool, st)).toBeCloseTo(7944.317, 3);
    const dup = mk(10000, 20, 20000,
      Array.from({ length: 500 }, () => ({
        width_mm: 0.4, mouth_mm: 0.4, orig_mm: 1,
        bbox_mm: [100, 0, 100.4, 0.5],
      })));
    expect(estPocket(dup, tool, st)).toBeCloseTo(7872.336, 3);
  }, 120_000);

  test("cross-shift: repeat pricing after other layers is identical", () => {
    const comb = mk(10000, 20, 20000, combN(100));
    const first = estPocket(comb, tool, st);
    estPocket(mk(60, 40, 208, [{
      width_mm: 2, mouth_mm: 2, orig_mm: 10, bbox_mm: [NaN, 36, 31, 40],
    }]), tool, st);
    expect(estPocket(comb, tool, st)).toBe(first);
    expect(first).toBeCloseTo(7955.716, 3);
  }, 120_000);
});
