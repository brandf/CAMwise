// v426descriptorvcarvestats: hostile stored centerline/flat
// vcarve stats must price the absent-field fallback, never
// NaN/Infinity/negative/huge. The stats (centerline_*,
// flat_*, flat_boundary_*, flat_strip_*, vcarve_entry_mm) are
// layer-builder measurements carried on the est; a stored or
// hand-written job can carry anything in them, and estVCarve
// charged every term raw: NaN/Inf in any field poisoned the
// price, negative feed under-priced, 1e9 feed priced 3.3e7 s,
// 1e9 plunges 1.3e9 s, and a string first-depth concatenated
// ((7*5 + "5") / 10). flat_endmill_dia_mm NaN likewise
// poisoned the flat rate. Expectations are the absent-field
// prices measured on the base tree with these fixtures
// (legit full 278.829; absent centerline 273.638, flat
// 30.004, boundary 273.689, strip 268.003, entry 277.829;
// wide absent-flat+boundary area fallback 544.323), derived
// in-test by deleting the group/term — never from the fix.
//
// Run: bun test lib/pipeline/vcarve_stats_guard.test.ts
import { describe, test, expect } from "bun:test";
import {
  estVCarve,
  makeVBitPlanTool,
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

function price(layer: PlanInputLayer): number {
  const st = toolplanSettings(CFG);
  st._part_z_top = { P01_P01: 12 };
  return estVCarve(layer, makeVBitPlanTool(90, 12, st), st);
}

// The F6/F7/F10/F12 fixture layer (vcarve_centerline.test.ts)
// plus strip + entry stats, so every charged stat is present.
function taperLayer(): PlanInputLayer {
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
    },
  };
}

type Est = Record<string, unknown>;
const est = (l: PlanInputLayer): Est => l.est as Est;

function without(keys: string[]): PlanInputLayer {
  const l = taperLayer();
  for (const k of keys) delete est(l)[k];
  return l;
}

const GROUPS: Record<string, string[]> = {
  centerline: [
    "centerline_feed_mm", "centerline_runs",
    "centerline_first_depth_mm", "centerline_last_depth_mm",
    "centerline_across_mm",
  ],
  flat: ["flat_feed_mm", "flat_plunges", "flat_across_mm"],
  boundary: ["flat_boundary_feed_mm", "flat_boundary_plunges"],
  strip: ["flat_strip_feed_mm", "flat_strip_plunges", "flat_strip_across_mm"],
};

describe("vcarve stats guard (v426descriptorvcarvestats)", () => {
  test("legit controls: full stats, large flat, dot, flat endmill", () => {
    expect(price(taperLayer())).toBeCloseTo(278.829, 3);
    const large = taperLayer();
    large.est.flat_feed_mm = 18904;
    large.est.flat_plunges = 139;
    expect(price(large)).toBeCloseTo(843.807, 3);
    const em = taperLayer();
    em.est.flat_endmill_dia_mm = 3.175;
    expect(price(em)).toBeCloseTo(484.947, 3);
    // A zero-feed single run (the dot) is legit measured
    // geometry: priced, not dropped to the perim fallback.
    const dot = without([
      ...GROUPS.flat!, ...GROUPS.boundary!, ...GROUPS.strip!,
      "vcarve_entry_mm",
    ]);
    Object.assign(dot.est, {
      centerline_feed_mm: 0, centerline_runs: 1,
      centerline_first_depth_mm: 0.5,
      centerline_last_depth_mm: 0.5, centerline_across_mm: 0,
    });
    expect(price(dot)).toBeCloseTo(0.66, 3);
  });

  // Group-defining fields (feed / count): implausible drops
  // the whole group to its absent-field fallback (perim term
  // for centerline, area/zero for flat, zero for
  // boundary/strip) — the rest of the layer still prices.
  const groupFields: [string, string][] = [
    ["centerline", "centerline_feed_mm"],
    ["centerline", "centerline_runs"],
    ["flat", "flat_feed_mm"],
    ["flat", "flat_plunges"],
    ["boundary", "flat_boundary_feed_mm"],
    ["boundary", "flat_boundary_plunges"],
    ["strip", "flat_strip_feed_mm"],
    ["strip", "flat_strip_plunges"],
  ];
  for (const [group, field] of groupFields) {
    test(`hostile ${field} prices absent-${group}`, () => {
      const absent = price(without(GROUPS[group]!));
      for (const v of [NaN, Infinity, -100, 1e9, "5", 2.5]) {
        // 2.5 is a legit feed length; only counts refuse it.
        if (v === 2.5 && field.endsWith("_feed_mm")) continue;
        const l = taperLayer();
        est(l)[field] = v;
        expect(price(l)).toBeCloseTo(absent, 9);
      }
    });
  }

  // Subordinate terms (depths / across / entry): implausible
  // zeroes that term only — absent prices 0 for it while the
  // group's legit measured terms stand.
  const terms = [
    "centerline_first_depth_mm", "centerline_last_depth_mm",
    "centerline_across_mm", "flat_across_mm",
    "flat_strip_across_mm", "vcarve_entry_mm",
  ];
  for (const field of terms) {
    test(`hostile ${field} prices absent-term`, () => {
      const absent = price(without([field]));
      for (const v of [NaN, Infinity, -100, 1e9, "5"]) {
        const l = taperLayer();
        est(l)[field] = v;
        expect(price(l)).toBeCloseTo(absent, 9);
      }
    });
  }

  test("hostile flat_endmill_dia_mm prices absent (V-bit rates)", () => {
    const absent = price(taperLayer());
    for (const v of [NaN, Infinity, -5, 0, 1e9, "6"]) {
      const l = taperLayer();
      est(l)["flat_endmill_dia_mm"] = v;
      expect(price(l)).toBeCloseTo(absent, 9);
    }
  });

  test("wide layer: hostile flat/boundary reach the area fallback", () => {
    // min_width >= dia, no boundary: absent flat prices the
    // area term (544.323 measured on base). A hostile flat
    // feed must land there too, and a hostile boundary count
    // must not suppress it (the gate reads the guarded count).
    const wideAbsent = without([...GROUPS.flat!, ...GROUPS.boundary!]);
    wideAbsent.est.min_width_mm = 20;
    expect(price(wideAbsent)).toBeCloseTo(544.323, 3);
    const hostileFeed = without(GROUPS.boundary!);
    hostileFeed.est.min_width_mm = 20;
    hostileFeed.est.flat_feed_mm = NaN;
    expect(price(hostileFeed)).toBeCloseTo(544.323, 3);
    const hostileBoundary = without(GROUPS.flat!);
    hostileBoundary.est.min_width_mm = 20;
    hostileBoundary.est.flat_boundary_plunges = Infinity;
    expect(price(hostileBoundary)).toBeCloseTo(544.323, 3);
  });
});
