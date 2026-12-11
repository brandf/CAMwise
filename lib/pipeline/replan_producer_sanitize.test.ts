// v426replanproducersanitize: planJobLayers / replanJob direct
// entry prices stored vcarve stats with only the consumer guard
// (v426descriptorvcarvestats, in estVCarve) as defense — the
// hostile stats themselves survive verbatim in the layers
// planJobLayers mutates, so stages.plan() writes them back to
// job.json and multipart's combined layers carry them into the
// manifest. Producer sanitize belongs at the planJobLayers
// seam: it is the one core stages.plan(), replanJob() (over a
// clone), multipart's final plan, and the no-layout profile
// pre-plan all share. Caps/semantics mirror the consumer guard
// and the awaiting-merge producer slices
// (descriptorproducerstats / producerstatsseams, same sanitize
// module): summed length 0..1e6, count int 1..10000, summed
// depth 0..1000/run, flat dia 0<dia<=10000; an implausible or
// partial group drops whole to the absent fallback, an
// implausible subordinate term drops alone, design fields
// (vbit angle/dia) untouched, legit/absent byte-identical,
// zero-feed dot plausible, plausible-but-wrong at the caps
// stands bounded. Sanitizing must not move any price: the
// consumer guard already prices hostile at the absent
// fallback, so producer-cleaned == consumer-guarded, and a
// second pass (cross-shift: state carried across runs) is a
// no-op.
//
// Run: bun test lib/pipeline/replan_producer_sanitize.test.ts
import { describe, test, expect } from "bun:test";
import {
  planJobLayers,
  replanJob,
  toolplanSettings,
  type PlanInputLayer,
  type PlanJobLayersOptions,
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

const PARTS = [{ name: "P01_P01", footprint_mm: [83, 50] as [number, number], z_top: 12 }];

const LEGIT: Record<string, unknown> = {
  flat_feed_mm: 4409.88,
  flat_plunges: 77,
  flat_across_mm: 9.448,
  flat_boundary_feed_mm: 114.597,
  flat_boundary_plunges: 1,
  flat_strip_feed_mm: 200,
  flat_strip_plunges: 3,
  flat_strip_across_mm: 10,
  centerline_feed_mm: 95.431,
  centerline_runs: 7,
  centerline_first_depth_mm: 19.848,
  centerline_last_depth_mm: 10.16,
  centerline_across_mm: 173.434,
  vcarve_entry_mm: 50,
};

const HOSTILE: Record<string, unknown> = {
  centerline_feed_mm: NaN,
  centerline_runs: 1e9,
  centerline_first_depth_mm: -5,
  flat_feed_mm: -100,
  flat_plunges: 2.5,
  flat_boundary_feed_mm: 1e12,
  flat_boundary_plunges: 0,
  flat_strip_feed_mm: Infinity,
  flat_strip_plunges: 3,
  vcarve_entry_mm: Infinity,
  flat_endmill_dia_mm: NaN,
};

const STAT_KEYS = [
  ...Object.keys(LEGIT),
  "flat_endmill_dia_mm",
];

function layer(stats: Record<string, unknown>): PlanInputLayer {
  return {
    layer: "P01_P01__VCARVE_D6",
    part: "P01_P01",
    operation: "vcarve",
    start_depth: 0,
    cut_depth: 6,
    est: {
      area_mm2: 1558.377,
      bbox_mm: [32, 45, 115, 95],
      loop_count: 2,
      min_width_mm: 8,
      depth_mm: 6,
      perimeter_mm: 235.389,
      vbit_angle_deg: 90,
      vbit_dia_mm: 12,
      ...stats,
    },
  } as PlanInputLayer;
}

type Est = Record<string, unknown>;
const est = (l: PlanInputLayer): Est => l.est as Est;

/** Plan A seconds for one layer through the planJobLayers core;
 * the layer itself is mutated in place, as stages.plan relies. */
function planA(l: PlanInputLayer, opts: PlanJobLayersOptions = {}): number {
  const r = planJobLayers(
    [l] as never,
    PARTS,
    null,
    12,
    toolplanSettings(CFG),
    "",
    opts,
  );
  expect(r.error).toBeNull();
  return r.plans[0]!.layers[0]!.seconds;
}

describe("planJobLayers producer sanitize (v426replanproducersanitize)", () => {
  test("hostile stored stats drop whole; price == absent fallback; design fields stand", () => {
    const absentPrice = planA(layer({}));
    const l = layer({ ...HOSTILE });
    expect(planA(l)).toBe(absentPrice);
    for (const k of STAT_KEYS) expect(est(l)[k]).toBeUndefined();
    expect(est(l).vbit_angle_deg).toBe(90);
    expect(est(l).vbit_dia_mm).toBe(12);
    expect(est(l).perimeter_mm).toBe(235.389);
  });

  test("multipart final-plan call shape (caller caps/min-dims) is covered too", () => {
    const l = layer({ ...HOSTILE });
    planA(l, { profileCaps: {}, partMinDims: { P01_P01: 50 } });
    for (const k of STAT_KEYS) expect(est(l)[k]).toBeUndefined();
  });

  test("implausible subordinate terms drop alone; the group stands", () => {
    const clean = { ...LEGIT };
    delete clean.centerline_first_depth_mm;
    delete clean.centerline_across_mm;
    delete clean.flat_across_mm;
    const cleanPrice = planA(layer(clean));
    const l = layer({
      ...LEGIT,
      centerline_first_depth_mm: -5,
      centerline_across_mm: NaN,
      flat_across_mm: 1e12,
    });
    expect(planA(l)).toBe(cleanPrice);
    expect(est(l).centerline_feed_mm).toBe(LEGIT.centerline_feed_mm);
    expect(est(l).centerline_runs).toBe(LEGIT.centerline_runs);
    expect(est(l).centerline_first_depth_mm).toBeUndefined();
    expect(est(l).centerline_across_mm).toBeUndefined();
    expect(est(l).flat_across_mm).toBeUndefined();
    expect(est(l).flat_feed_mm).toBe(LEGIT.flat_feed_mm);
  });

  test("partial group and hostile flat dia drop; legit groups stand", () => {
    const l = layer({
      flat_feed_mm: 4409.88, // no flat_plunges: partial union
      flat_endmill_dia_mm: -3,
      centerline_feed_mm: LEGIT.centerline_feed_mm,
      centerline_runs: LEGIT.centerline_runs,
    });
    planA(l);
    expect(est(l).flat_feed_mm).toBeUndefined();
    expect(est(l).flat_endmill_dia_mm).toBeUndefined();
    expect(est(l).centerline_feed_mm).toBe(LEGIT.centerline_feed_mm);
    expect(est(l).centerline_runs).toBe(LEGIT.centerline_runs);
  });

  test("legit and absent records byte-identical, prices unmoved", () => {
    for (const stats of [LEGIT, {}]) {
      const l = layer({ ...stats });
      const before = JSON.stringify(l.est);
      const price = planA(l);
      expect(JSON.stringify(l.est)).toBe(before);
      expect(price).toBe(planA(layer({ ...stats })));
    }
  });

  test("zero-feed dot and plausible-but-wrong at the caps stand bounded", () => {
    const dot = layer({ centerline_feed_mm: 0, centerline_runs: 1 });
    const dotPrice = planA(dot);
    expect(est(dot).centerline_feed_mm).toBe(0);
    expect(est(dot).centerline_runs).toBe(1);
    expect(Number.isFinite(dotPrice)).toBe(true);

    const cap = layer({ centerline_feed_mm: 1e6, centerline_runs: 10000 });
    const capPrice = planA(cap);
    expect(est(cap).centerline_feed_mm).toBe(1e6);
    expect(est(cap).centerline_runs).toBe(10000);
    expect(Number.isFinite(capPrice)).toBe(true);
  });

  test("cross-shift: second pass over carried layers is a no-op, price stable", () => {
    const l = layer({ ...HOSTILE });
    const first = planA(l);
    const afterFirst = JSON.stringify(l.est);
    const second = planA(l);
    expect(second).toBe(first);
    expect(JSON.stringify(l.est)).toBe(afterFirst);
    for (const k of STAT_KEYS) expect(est(l)[k]).toBeUndefined();
  });

  test("replanJob: hostile prices the absent fallback, caller job unmutated", () => {
    const absent = replanJob(
      { layers: [layer({})] as never, parts: PARTS, layout: null, material: { thickness: 12 } },
      CFG,
    );
    const job = {
      layers: [layer({ ...HOSTILE })] as never,
      parts: PARTS,
      layout: null,
      material: { thickness: 12 },
    };
    const r = replanJob(job, CFG);
    expect(r.error).toBeNull();
    expect(r.plans[0]!.layers[0]!.seconds).toBe(
      absent.plans[0]!.layers[0]!.seconds,
    );
    // replanJob clones first: the caller's stored record is
    // never rewritten by a re-plan, hostile or not.
    expect(est((job.layers as PlanInputLayer[])[0]!).centerline_runs).toBe(1e9);
  });
});
