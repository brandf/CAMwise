// v426descriptorproducerstats: producer-side vcarve stats.
//
// The centerline/flat stats (feed/runs/plunges/depths/across/
// entry + the flat_endmill_dia_mm rate selector) are summed
// over a layer's loops by the layer builder (lib/model/job.ts).
// The consumer guard (v426descriptorvcarvestats, DONE awaiting
// merge) prices implausible stats at the absent-field fallback
// in estVCarve, but the producer seams still propagate them:
// census on base 19d97c2 (probe
// ~/workspace/tmp-scratch/v426descriptorproducerstats/probe.ts):
// - mergeLayerEstimate has no stat fold case at all: legit
//   incoming stats are silently DROPPED (merged feed stays
//   95.431, not 135.431; runs 7, not 10; flat 4409.88, not
//   5409.88; entry 50, not 75), while hostile e0 stats are
//   retained verbatim (NaN feed, 1e9 runs, -100 flat feed,
//   2.5 plunges, Infinity entry, NaN dia -> estVCarve NaN on
//   this base, where the consumer guard is not yet merged).
//   Hostile incoming stats drop only by the same accident
//   that drops legit ones. A one-sided legit group stands
//   partial: an incomplete union priced as measured.
// - layout() spreads est verbatim (only bbox/edgeYs/etc.
//   translate): hostile stats pass through unchanged
//   (probe-layout.ts: NaN/1e9/-100/Infinity all survive,
//   bbox shifts [0,0,30,20] -> [15,15,45,35]).
// - fixFacingLayers copies an explicit field list: no stat
//   keys reach the appended facing (decision pin below).
// Caps mirror the consumer guard exactly: summed length
// 0..1e6, count integer 1..10000, summed first/last depth
// 0..1000 per run, flat dia 0<dia<=10000. Implausible or
// one-sided (incomplete union) groups drop to the absent
// fallback; an implausible subordinate term drops alone;
// plausible-but-wrong values at the caps stand (bounded).
// vbit_angle_deg/vbit_dia_mm are design fields: untouched.
//
// Run: bun test lib/pipeline/vcarve_stats_sanitize.test.ts
import { describe, test, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mergeLayerEstimate } from "./classify.ts";
import { layout } from "./stages.ts";
import { fixFacingLayers } from "./toolplan.ts";
import type { LayerEstimate } from "../model/index.ts";

const STAT_KEYS = [
  "centerline_feed_mm",
  "centerline_runs",
  "centerline_first_depth_mm",
  "centerline_last_depth_mm",
  "centerline_across_mm",
  "flat_feed_mm",
  "flat_plunges",
  "flat_across_mm",
  "flat_boundary_feed_mm",
  "flat_boundary_plunges",
  "flat_strip_feed_mm",
  "flat_strip_plunges",
  "flat_strip_across_mm",
  "vcarve_entry_mm",
  "flat_endmill_dia_mm",
] as const;

function expectNoStats(est: LayerEstimate, keys: readonly string[] = STAT_KEYS): void {
  for (const k of keys) expect(k in est).toBe(false);
}

describe("mergeLayerEstimate vcarve stats fold", () => {
  test("legit stats on both sides sum per group; incoming unmutated", () => {
    const e0: LayerEstimate = {
      perimeter_mm: 100,
      area_mm2: 500,
      centerline_feed_mm: 95.431,
      centerline_runs: 7,
      centerline_first_depth_mm: 19.848,
      centerline_last_depth_mm: 10.16,
      centerline_across_mm: 173.434,
      flat_feed_mm: 4409.88,
      flat_plunges: 77,
      flat_across_mm: 9.448,
      flat_boundary_feed_mm: 114.597,
      flat_boundary_plunges: 1,
      flat_strip_feed_mm: 200,
      flat_strip_plunges: 4,
      flat_strip_across_mm: 3,
      vcarve_entry_mm: 50,
      flat_endmill_dia_mm: 3.175,
      vbit_angle_deg: 90,
      vbit_dia_mm: 12,
    };
    const incoming: LayerEstimate = {
      perimeter_mm: 80,
      area_mm2: 400,
      centerline_feed_mm: 40,
      centerline_runs: 3,
      centerline_first_depth_mm: 5,
      centerline_last_depth_mm: 4,
      centerline_across_mm: 10,
      flat_feed_mm: 1000,
      flat_plunges: 20,
      flat_across_mm: 1,
      flat_boundary_feed_mm: 30,
      flat_boundary_plunges: 2,
      flat_strip_feed_mm: 50,
      flat_strip_plunges: 1,
      flat_strip_across_mm: 0.5,
      vcarve_entry_mm: 25,
      flat_endmill_dia_mm: 3.175,
    };
    const incomingBefore = { ...incoming };
    mergeLayerEstimate(e0, incoming);
    expect(e0.perimeter_mm).toBe(180);
    expect(e0.area_mm2).toBe(900);
    expect(e0.centerline_feed_mm).toBe(135.431);
    expect(e0.centerline_runs).toBe(10);
    expect(e0.centerline_first_depth_mm).toBe(24.848);
    expect(e0.centerline_last_depth_mm).toBe(14.16);
    expect(e0.centerline_across_mm).toBe(183.434);
    expect(e0.flat_feed_mm).toBe(5409.88);
    expect(e0.flat_plunges).toBe(97);
    expect(e0.flat_across_mm).toBe(10.448);
    expect(e0.flat_boundary_feed_mm).toBe(144.597);
    expect(e0.flat_boundary_plunges).toBe(3);
    expect(e0.flat_strip_feed_mm).toBe(250);
    expect(e0.flat_strip_plunges).toBe(5);
    expect(e0.flat_strip_across_mm).toBe(3.5);
    expect(e0.vcarve_entry_mm).toBe(75);
    expect(e0.flat_endmill_dia_mm).toBe(3.175);
    expect(e0.vbit_angle_deg).toBe(90);
    expect(e0.vbit_dia_mm).toBe(12);
    expect(incoming).toEqual(incomingBefore);
  });

  test("hostile e0 stats drop to absent; design fields untouched", () => {
    const e0 = {
      perimeter_mm: 100,
      centerline_feed_mm: NaN,
      centerline_runs: 1e9,
      centerline_first_depth_mm: Infinity,
      flat_feed_mm: -100,
      flat_plunges: 2.5,
      flat_boundary_feed_mm: "5",
      flat_boundary_plunges: 1,
      flat_strip_feed_mm: 1e9,
      flat_strip_plunges: 0,
      vcarve_entry_mm: Infinity,
      flat_endmill_dia_mm: NaN,
      vbit_angle_deg: 90,
      vbit_dia_mm: 12,
    } as unknown as LayerEstimate;
    mergeLayerEstimate(e0, { perimeter_mm: 10 });
    expect(e0.perimeter_mm).toBe(110);
    expectNoStats(e0);
    expect(e0.vbit_angle_deg).toBe(90);
    expect(e0.vbit_dia_mm).toBe(12);
  });

  test("hostile incoming drops its group, not the legit partial", () => {
    const e0: LayerEstimate = {
      perimeter_mm: 100,
      centerline_feed_mm: 95.431,
      centerline_runs: 7,
      flat_feed_mm: 4409.88,
      flat_plunges: 77,
      vcarve_entry_mm: 50,
    };
    const incoming = {
      perimeter_mm: 10,
      centerline_feed_mm: "40",
      centerline_runs: 3,
      flat_feed_mm: 1000,
      flat_plunges: 20,
      vcarve_entry_mm: -1,
    } as unknown as LayerEstimate;
    mergeLayerEstimate(e0, incoming);
    // Centerline + entry poisoned by incoming: absent fallback.
    expectNoStats(e0, [
      "centerline_feed_mm",
      "centerline_runs",
      "vcarve_entry_mm",
    ]);
    // Flat legit on both sides still sums.
    expect(e0.flat_feed_mm).toBe(5409.88);
    expect(e0.flat_plunges).toBe(97);
  });

  test("one-sided legit group is an incomplete union: drops", () => {
    const e0Only: LayerEstimate = {
      perimeter_mm: 100,
      flat_feed_mm: 1000,
      flat_plunges: 20,
      vcarve_entry_mm: 50,
    };
    mergeLayerEstimate(e0Only, { perimeter_mm: 10 });
    expectNoStats(e0Only, ["flat_feed_mm", "flat_plunges", "vcarve_entry_mm"]);

    const incomingOnly: LayerEstimate = { perimeter_mm: 100 };
    mergeLayerEstimate(incomingOnly, {
      perimeter_mm: 10,
      centerline_feed_mm: 40,
      centerline_runs: 3,
    });
    expectNoStats(incomingOnly, ["centerline_feed_mm", "centerline_runs"]);
  });

  test("implausible subordinate drops alone; group sums stand", () => {
    const e0 = {
      centerline_feed_mm: 95.431,
      centerline_runs: 7,
      centerline_first_depth_mm: NaN,
      centerline_last_depth_mm: 10.16,
      centerline_across_mm: 1e9,
      flat_strip_feed_mm: 200,
      flat_strip_plunges: 4,
      flat_strip_across_mm: -3,
    } as unknown as LayerEstimate;
    mergeLayerEstimate(e0, {
      centerline_feed_mm: 40,
      centerline_runs: 3,
      centerline_first_depth_mm: 5,
      centerline_last_depth_mm: 4,
      centerline_across_mm: 10,
      flat_strip_feed_mm: 50,
      flat_strip_plunges: 1,
      flat_strip_across_mm: 0.5,
    });
    expect(e0.centerline_feed_mm).toBe(135.431);
    expect(e0.centerline_runs).toBe(10);
    expectNoStats(e0, [
      "centerline_first_depth_mm",
      "centerline_across_mm",
      "flat_strip_across_mm",
    ]);
    expect(e0.centerline_last_depth_mm).toBe(14.16);
    expect(e0.flat_strip_feed_mm).toBe(250);
  });

  test("depth cap scales with runs: 900+900 stands, 1500/1run drops", () => {
    const legit: LayerEstimate = {
      centerline_feed_mm: 10,
      centerline_runs: 1,
      centerline_first_depth_mm: 900,
    };
    mergeLayerEstimate(legit, {
      centerline_feed_mm: 10,
      centerline_runs: 1,
      centerline_first_depth_mm: 900,
    });
    // 1800 <= 1000 * 2 merged runs: the summed depth stands.
    expect(legit.centerline_feed_mm).toBe(20);
    expect(legit.centerline_runs).toBe(2);
    expect(legit.centerline_first_depth_mm).toBe(1800);

    const hostile: LayerEstimate = {
      centerline_feed_mm: 10,
      centerline_runs: 1,
      centerline_first_depth_mm: 1500,
    };
    mergeLayerEstimate(hostile, {
      centerline_feed_mm: 10,
      centerline_runs: 1,
      centerline_first_depth_mm: 5,
    });
    // 1500 > 1000 * its own 1 run: subordinate drops alone.
    expect(hostile.centerline_feed_mm).toBe(20);
    expect(hostile.centerline_runs).toBe(2);
    expectNoStats(hostile, ["centerline_first_depth_mm"]);
  });

  test("merged sums past caps drop the group; at caps they stand", () => {
    const over: LayerEstimate = { flat_feed_mm: 6e5, flat_plunges: 6000 };
    mergeLayerEstimate(over, { flat_feed_mm: 6e5, flat_plunges: 6000 });
    expectNoStats(over, ["flat_feed_mm", "flat_plunges"]);

    const atCap: LayerEstimate = { flat_feed_mm: 6e5, flat_plunges: 6000 };
    mergeLayerEstimate(atCap, { flat_feed_mm: 4e5, flat_plunges: 4000 });
    // Plausible-but-wrong bounded values stand (consumer tradeoff).
    expect(atCap.flat_feed_mm).toBe(1e6);
    expect(atCap.flat_plunges).toBe(10000);
  });

  test("zero-feed dot groups sum and stand", () => {
    const e0: LayerEstimate = { centerline_feed_mm: 0, centerline_runs: 1 };
    mergeLayerEstimate(e0, { centerline_feed_mm: 0, centerline_runs: 1 });
    expect(e0.centerline_feed_mm).toBe(0);
    expect(e0.centerline_runs).toBe(2);
  });

  test("flat dia: one-sided legit adopted, conflict/hostile drops", () => {
    const adopt: LayerEstimate = { flat_feed_mm: 10, flat_plunges: 1 };
    mergeLayerEstimate(adopt, {
      flat_feed_mm: 10,
      flat_plunges: 1,
      flat_endmill_dia_mm: 3.175,
    });
    expect(adopt.flat_endmill_dia_mm).toBe(3.175);

    const conflict: LayerEstimate = {
      flat_feed_mm: 10,
      flat_plunges: 1,
      flat_endmill_dia_mm: 3.175,
    };
    mergeLayerEstimate(conflict, {
      flat_feed_mm: 10,
      flat_plunges: 1,
      flat_endmill_dia_mm: 6.35,
    });
    expectNoStats(conflict, ["flat_endmill_dia_mm"]);
    expect(conflict.flat_feed_mm).toBe(20);

    const hostile = {
      flat_feed_mm: 10,
      flat_plunges: 1,
      flat_endmill_dia_mm: 3.175,
    } as LayerEstimate;
    mergeLayerEstimate(hostile, {
      flat_feed_mm: 10,
      flat_plunges: 1,
      flat_endmill_dia_mm: -5,
    });
    expectNoStats(hostile, ["flat_endmill_dia_mm"]);
  });

  test("absent stats on both sides stay absent", () => {
    const e0: LayerEstimate = { perimeter_mm: 100, area_mm2: 500 };
    mergeLayerEstimate(e0, { perimeter_mm: 10, area_mm2: 50 });
    expectNoStats(e0);
    expect(e0.perimeter_mm).toBe(110);
  });
});

const LAYOUT_CONFIG = {
  clamp_margin_mm: 15,
  material: null,
  grain_direction: null,
  cut_direction: null,
  min_tool_mm: 0,
  only: null,
  orientation_penalties: {
    flip: 25,
    hole_not_from_top: 0.5,
    no_plan: 60,
    pocket_not_from_top: 5,
    post_cnc_3d: 30,
    post_decision_needed: 5,
    post_drill_press: 3,
    post_hand_router: 3,
    post_router_table: 2,
  },
  orientation_tie_minutes: 0.5,
  pin_clearance_mm: 3,
  pin_diameter_mm: 6,
  tol_mm: 0.01,
  toolplan: {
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
    tool_change_seconds: 300,
    tabs: { enabled: true, count: 4, length_mm: 5, thickness_mm: 3 },
    max_endmill_ratio: 1 / 6,
    max_endmill_floor_mm: 6.35,
  },
  web_min_mm: 5,
  z_zero: "top",
  z_zero_source: "default",
  max_drill_mm: 20,
  post_method_overrides: {},
};

function layoutJob(est: Record<string, unknown>): Record<string, unknown> {
  const dir = mkdtempSync(join(tmpdir(), "camwise-vcarve-stats-layout-"));
  try {
    const job = {
      parts: [
        {
          name: "P01",
          footprint_mm: [30, 20],
          z_top: 12,
          stock: {
            x_min: 0,
            y_min: 0,
            x_max: 30,
            y_max: 20,
            z_min: 0,
            z_max: 12,
            thickness: 12,
          },
          holes: [],
        },
      ],
      layers: [
        {
          layer: "P01__VCARVE_D6",
          part: "P01",
          operation: "vcarve",
          start_depth: 0,
          cut_depth: 6,
          segment_count: 4,
          est,
        },
      ],
      flags: [],
    };
    const out = layout(
      { config: LAYOUT_CONFIG, dir: { root: dir, jobId: "layout" } } as never,
      job as never,
      {},
    ) as unknown as { layers: { est: LayerEstimate }[] };
    return out.layers[0]!.est as Record<string, unknown>;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("layout vcarve stats sanitize", () => {
  test("hostile stats drop; legit group and design fields stand", () => {
    const est = layoutJob({
      area_mm2: 600,
      perimeter_mm: 100,
      min_width_mm: 20,
      bbox_mm: [0, 0, 30, 20],
      vbit_angle_deg: 90,
      vbit_dia_mm: 12,
      centerline_feed_mm: NaN,
      centerline_runs: 1e9,
      flat_feed_mm: 4409.88,
      flat_plunges: 77,
      flat_across_mm: Infinity,
      vcarve_entry_mm: Infinity,
      flat_endmill_dia_mm: -5,
    });
    expect(est.bbox_mm).toEqual([15, 15, 45, 35]);
    expect(est.vbit_angle_deg).toBe(90);
    expect(est.vbit_dia_mm).toBe(12);
    expect(est.flat_feed_mm).toBe(4409.88);
    expect(est.flat_plunges).toBe(77);
    expectNoStats(est as LayerEstimate, [
      "centerline_feed_mm",
      "centerline_runs",
      "flat_across_mm",
      "vcarve_entry_mm",
      "flat_endmill_dia_mm",
    ]);
  });

  test("legit stats byte-identical through layout; absent stays absent", () => {
    const est = layoutJob({
      area_mm2: 600,
      perimeter_mm: 100,
      min_width_mm: 20,
      bbox_mm: [0, 0, 30, 20],
      vbit_angle_deg: 90,
      vbit_dia_mm: 12,
      centerline_feed_mm: 95.431,
      centerline_runs: 7,
      centerline_first_depth_mm: 19.848,
      flat_feed_mm: 4409.88,
      flat_plunges: 77,
      vcarve_entry_mm: 50,
      flat_endmill_dia_mm: 3.175,
    });
    expect(est.centerline_feed_mm).toBe(95.431);
    expect(est.centerline_runs).toBe(7);
    expect(est.centerline_first_depth_mm).toBe(19.848);
    expect(est.flat_feed_mm).toBe(4409.88);
    expect(est.flat_plunges).toBe(77);
    expect(est.vcarve_entry_mm).toBe(50);
    expect(est.flat_endmill_dia_mm).toBe(3.175);
    expectNoStats(est as LayerEstimate, [
      "flat_boundary_feed_mm",
      "flat_strip_feed_mm",
    ]);
  });
});

describe("fixFacingLayers vcarve stats (decision pin)", () => {
  test("appended facing carries no stat keys from the profile est", () => {
    const layers = [
      {
        layer: "P01__PROFILE_THRU",
        part: "P01",
        operation: "profile",
        start_depth: 0,
        cut_depth: 12,
        segment_count: 4,
        est: {
          area_mm2: 600,
          perimeter_mm: 100,
          min_width_mm: 20,
          bbox_mm: [0, 0, 30, 20],
          centerline_feed_mm: NaN,
          flat_feed_mm: 1e9,
          flat_plunges: 77,
          vcarve_entry_mm: Infinity,
          flat_endmill_dia_mm: 3.175,
        },
      },
    ] as never[];
    const res = fixFacingLayers(layers, [{ name: "P01", z_top: 10 }], 12);
    expect(res.added).toEqual(["P01__FACING"]);
    const facing = (layers as { est: LayerEstimate }[])[1]!;
    expectNoStats(facing.est);
  });
});
