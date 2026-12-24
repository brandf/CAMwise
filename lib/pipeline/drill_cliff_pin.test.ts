// Stacked re-pin (v426ramphoriz M3): ramphoriz/helical3d 3D
// pricing moves these totals +0.1..+1.3 s; combined measured.
// pipeline/drill_cliff_pin.test.ts — drill-mode cliff decision
// pin (v426drillcliff, machinedperf §4 residual 2).
//
// planTools enumerates endmill subsets (9 standard sizes,
// subsets of 1..3 when anything cuts = 129 sets) crossed with
// drill/bore modes per distinct hole diameter: every subset
// for <= 4 diameters (16 modes at 4, the uncapped maximum),
// only the all-drill / all-bore extremes above 4 (2 modes).
// Candidate slots per planTools call: 2064 at 4 diameters,
// 258 at 5 — adding a fifth hole diameter makes planning 8x
// cheaper in slots, and machined (4 diameters, no layout, so
// planTools runs twice) pays 4128 slots per replanJob, the
// worst case by construction. Measured on base 98bb04d
// (battery log §0, loadavg 3-28, ratios not absolutes):
// synthetic pocket+profile+shallow-drill family, median of 3
// rotated planTools runs: 3 dias 820 ms, 4 dias 2886 ms,
// 5 dias 779 ms, 8 dias 367 ms; machined layers 11399 ms,
// machined + a 5th diameter 2268 ms, machined - D12 (3 dias)
// 6228 ms. The cliff is a multiplier on unbounded axes (layer
// count; standard-endmill count, which config validation does
// not cap: 12 sizes = 298 sets, 15 = 575, 20 = 1350).
//
// The other side of the cliff loses plans. A diameter no
// standard endmill can bore (smallest size 0.5 mm > 0.8*dia,
// e.g. D0.60; or cap-blocked on a layer of that diameter) has
// no real choice: every mode boring it dies at that layer in
// every endmill set. At <= 4 diameters the exact enumeration
// still finds the mixed optimum (infeas4 below, Plan A
// 328.8); at 5 the extremes-only cap cannot represent
// "drill the infeasible one, bore the rest" and Plan A pays
// for drilling everything (infeas5 base 694.4, infeas8 base
// 1057.8 — full enumeration 358.1 / 367.5). Force-drilling
// bore-infeasible diameters and enumerating only the choice
// diameters removes provably dead modes: no surviving
// candidate changes, <= 4-diameter output is identical, the
// > 4 candidate set only grows, and the worst case stays
// 16 modes / 2064 slots per call. That is the M2 fix pinned
// below (RED on base: infeas5/infeas8 totals + marker).
//
// Not implemented, decision record in toolplan.ts at the
// drillModes site: smoothing the remaining choice-diameter
// cliff (extremes + singleton + co-singleton modes above 4,
// a superset of today's extremes so Plan A can only improve;
// measured eight_parts Plan C 1014.2 -> 910.8, the full-
// enumeration value) and lowering the cap to 3 (machined
// plans identical, but infeas4 Plan A 328.8 -> 573.1: the
// exactness loss is real and unbounded in hole count).
//
// Run: bun test lib/pipeline/drill_cliff_pin.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  combinations,
  planTools,
  replanJob,
  standardEndmillSizesMm,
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
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 1 },
  tool_change_seconds: 120,
};

function drill(dia: number, count = 1, depth = 3): PlanInputLayer {
  return {
    layer: `DRILL_D${dia}`,
    operation: "drill",
    start_depth: 0,
    cut_depth: depth,
    diameter: dia,
    est: { hole_dia_mm: dia, hole_count: count, depth_mm: depth },
  };
}
const POCKET: PlanInputLayer = {
  layer: "POCKET",
  operation: "pocket",
  start_depth: 0,
  cut_depth: 5,
  est: { area_mm2: 2000, min_width_mm: 20, depth_mm: 5, perimeter_mm: 200, corner_radius_mm: 10 },
};
const PROFILE: PlanInputLayer = {
  layer: "PROFILE_THRU",
  operation: "profile",
  start_depth: 0,
  cut_depth: 10,
  est: { perimeter_mm: 400, depth_mm: 10, min_width_mm: 50 },
};
// D0.60 is bore-infeasible (no standard endmill <= 0.8*0.6 =
// 0.48 mm); the rest bore cheaply with pocket/profile tools.
const INFEAS4 = [POCKET, PROFILE, drill(0.6), drill(12), drill(8), drill(6)];
const INFEAS5 = [...INFEAS4, drill(5)];
const INFEAS8 = [...INFEAS5, drill(10), drill(7), drill(4)];

function planA(layers: PlanInputLayer[]) {
  const r = planTools(structuredClone(layers), toolplanSettings(CFG));
  expect(r.error).toBeNull();
  const a = r.plans[0]!;
  return {
    total: Math.round((a.cutting_seconds + a.change_seconds) * 10) / 10,
    tools: a.tools.map((t) => t.id),
  };
}

describe("drill-mode cliff (v426drillcliff)", () => {
  test("enumeration witness: 129 endmill sets, modes 16 at 4 dias / 2 at 5", () => {
    const sizes = standardEndmillSizesMm(toolplanSettings(CFG));
    expect(sizes.length).toBe(9);
    const emSets = [1, 2, 3].reduce((s, r) => s + combinations(sizes, r).length, 0);
    expect(emSets).toBe(129);
    // Modes as planTools builds them (toolplan.ts drillModes):
    // every subset up to 4 diameters, extremes only above.
    const modes = (n: number) =>
      n > 4 ? 2 : [0, 1, 2, 3, 4].slice(0, n + 1).reduce((s, r) => s + combinations(sizes.slice(0, n), r).length, 0);
    expect([0, 1, 2, 3, 4, 5, 8].map(modes)).toEqual([1, 2, 4, 8, 16, 2, 2]);
    expect(emSets * modes(4)).toBe(2064);
    expect(emSets * modes(5)).toBe(258);
  });

  // Explicit 30_000: 16-mode planTools under fleet load runs
  // seconds (machinedtimeout lesson — not a perf gate).
  test("infeas4: exact enumeration finds the mixed optimum 337.5 (tools unmoved, chunk12)", () => {
    // v428adaptivedefault re-pin: 330 -> 339.6 (adaptive default ON pocket morph pricing; tools unmoved);
    // v428fullpasspinsweep: 339.6 -> 337.5 (v428chipthinning morph feed-up, missed by its sweep).
    expect(planA(INFEAS4)).toEqual({ total: 337.5, tools: ["D0.60", "EM4.76"] });
  }, 30_000);

  test("infeas5: bore-infeasible dia is force-drilled, Plan A 362.3 not extremes-only 694.4", () => {
    // v428adaptivedefault re-pin: 359.1 -> 363.3; v428fullpasspinsweep: -> 362.3 (chipthinning feed-up).
    expect(planA(INFEAS5)).toEqual({ total: 362.3, tools: ["D0.60", "EM3.17", "EM6.35"] });
  }, 30_000);

  test("infeas8: Plan A 371.8 not extremes-only 1057.8", () => {
    // v428adaptivedefault re-pin: 368.6 -> 372.7; v428fullpasspinsweep: -> 371.8 (chipthinning feed-up).
    expect(planA(INFEAS8)).toEqual({ total: 371.8, tools: ["D0.60", "EM3.17", "EM6.35"] });
  }, 30_000);

  test("eight_parts residual: extremes-only Plan C 1034.6 (smoothing unimplemented, chunk12 totals)", () => {
    const bench = join(import.meta.dir, "..", "..", "docs-v4", "bench", "runs", "jobs", "eight_parts", "job.json");
    const job = JSON.parse(readFileSync(bench, "utf8"));
    const r = replanJob(job, job.config_snapshot.libraries.preferences.contents.toolplan);
    expect(r.error).toBeNull();
    const totals = r.plans.map((p) => Math.round((p.cutting_seconds + p.change_seconds) * 10) / 10);
    // v428adaptivedefault re-pin (adaptive default ON);
    // v428fullpasspinsweep: chipthinning feed-up -1.4/-1.4/-1.1/-1.4, ranking unmoved.
    expect(totals).toEqual([805.9, 871.3, 1034.6, 1038.3]);
  }, 30_000);

  test("toolplan.ts carries the forced-drill enumeration + decision record", () => {
    const src = readFileSync(join(import.meta.dir, "toolplan.ts"), "utf8");
    // Boolean asserts: a string assert dumps the whole source
    // file into the failure log.
    expect(src.includes("forcedDrillDias")).toBe(true);
    expect(src.includes("v426drillcliff")).toBe(true);
  });
});
