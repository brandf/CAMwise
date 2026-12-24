// pipeline/drill_multiplier_pin.test.ts — worst-case
// enumeration multipliers pin (v426drillmultiplier,
// drillcliff §4 residual 3).
//
// planTools cost is a product of three axes (base a0f3ee6,
// measured Dec 10, 2026, loadavg 6-24 on 4 cores — fleet
// sibling load, so counts are exact and ms are ratios):
//
//   slots/call = emSets(N) x drillModes(choiceDias)
//   emSets(N)  = C(N,1)+C(N,2)+C(N,3)   (N standard sizes)
//   modes      = 2^choiceDias up to 4 choice dias (16 max),
//                2 extremes above (drillcliff cap)
//   per slot   = O(L) assignment + up to 2 variants, each
//                orderEntries + travel over L entries
//
// Corpus census (bench jobs, default N=9, emSets=129):
//   container   L=5  choice=1 modes=2  slots/replan=258
//   real        L=8  choice=1 modes=2  slots/replan=258
//   machined    L=9  choice=4 modes=16 slots/replan=4128
//                (no layout: planTools twice) slot-layers
//                37152 — corpus worst by construction
//   eight_parts L=21 choice=5 modes=2  slots/replan=258
//   kookabus    L=18 choice=3 modes=8  slots/replan=1032
// No axis is capped by validation: validatePreferences
// accepts N=100 standard sizes (positive numbers only), and
// nothing caps layer count. Synthetic worst case (pocket+
// profile+4 choice drill dias, planTools once):
//   N=9/12/15/20 at L=9: slots 2064/4768/9200/21600,
//     671/1538/7314/30412 ms in one probe run
//   L=9/25/50/100 at N=9 (2064 slots): slot-layers
//     18576/51600/103200/206400, 3003/3717/5787/25288 ms
//   N=40: emSets=10700, 171200 slots/call at 16 modes;
//     N=20 x L=100 = 21600 slots, 2.16M slot-layers/call.
//
// The L axis is worse than linear per slot: orderEntries
// rescans the pool and re-derives tool keys on every pick,
// so it is O(L^2) with a large constant, paid per live
// variant per slot. Deterministic witness (toolKey call
// count, no wall clock): L=25/50/100/200 entries, 3 tools
// -> 553/1860/6878/26405 calls (22-132 per entry); the
// classifier's distinct-layer keys at L=100 -> 223514
// calls. That is the exact-preserving prune M2 makes:
// orderEntries with each entry's tool/rank derived once
// and incremental avail/group state, output byte-identical
// (characterization cases below + differential fuzz in the
// battery log), toolKey called once per entry.
//
// What M2 does NOT do, decision record in toolplan.ts at
// the enumeration site: cap N in config validation or
// impose a slot budget (both change which plans exist /
// ranking semantics — Brandon's call, with the bound
// formula above as the budget's terms), and prune
// never-picked sizes (a size unused in the top plans was
// still evaluated and lost; removing live duplicate
// candidates can move exact-tie dedupe order, and the
// duplicate-work memo is v426machinedperf's, unmerged in
// the stacked cohort — not duplicated here).
//
// Run: bun test lib/pipeline/drill_multiplier_pin.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  combinations,
  orderEntries,
  planTools,
  standardEndmillSizesMm,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { validatePreferences } from "../model/config-validate.ts";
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

const emSets = (n: number) =>
  [1, 2, 3].reduce(
    (s, r) => s + combinations(Array.from({ length: n }, (_, i) => i), r).length,
    0,
  );
const modes = (choiceDias: number) => (choiceDias > 4 ? 2 : 2 ** choiceDias);

describe("enumeration multipliers (v426drillmultiplier)", () => {
  test("bound formula: emSets cubic in N, modes capped at 16", () => {
    expect([9, 12, 15, 20, 25, 30, 40].map(emSets)).toEqual([
      129, 298, 575, 1350, 2625, 4525, 10700,
    ]);
    expect([0, 1, 2, 3, 4, 5, 8].map(modes)).toEqual([1, 2, 4, 8, 16, 2, 2]);
    // Synthetic worst cases from the header census.
    expect(emSets(20) * modes(4)).toBe(21600);
    expect(emSets(20) * modes(4) * 100).toBe(2_160_000); // slot-layers at L=100
    expect(emSets(40) * modes(4)).toBe(171200);
  });

  test("corpus census: machined is the worst bench job at 4128 slots/replan", () => {
    const bench = join(import.meta.dir, "..", "..", "docs-v4", "bench", "runs", "jobs");
    const census = (name: string) => {
      const job = JSON.parse(readFileSync(join(bench, name, "job.json"), "utf8"));
      const cfg = job.config_snapshot.libraries.preferences.contents.toolplan;
      const sizes = standardEndmillSizesMm(toolplanSettings(cfg));
      const holeDias = [
        ...new Set<number>(
          job.layers
            .filter((L: any) => L.operation === "drill" && L.est.hole_dia_mm)
            .map((L: any) => Math.round(L.est.hole_dia_mm * 1000) / 1000),
        ),
      ].sort((a, b) => a - b);
      const forced = holeDias.filter((d) => !sizes.some((s) => s <= 0.8 * d));
      const choice = holeDias.length - forced.length;
      const calls = job.layout ? 1 : 2;
      return {
        layers: job.layers.length,
        sizes: sizes.length,
        choice,
        slots: emSets(sizes.length) * modes(choice) * calls,
      };
    };
    expect(census("container")).toEqual({ layers: 5, sizes: 9, choice: 1, slots: 258 });
    expect(census("real_container_auto")).toEqual({ layers: 8, sizes: 9, choice: 1, slots: 258 });
    expect(census("machined")).toEqual({ layers: 9, sizes: 9, choice: 4, slots: 4128 });
    expect(census("eight_parts")).toEqual({ layers: 21, sizes: 9, choice: 5, slots: 258 });
    expect(census("kookabus")).toEqual({ layers: 18, sizes: 9, choice: 3, slots: 1032 });
  });

  test("no validation cap: 40 standard sizes accepted, 10700 endmill sets", () => {
    const mm = Array.from({ length: 40 }, (_, i) => 0.5 + i * 0.31);
    const out = validatePreferences(
      { toolplan: { standard_endmills_mm: mm, standard_endmills_in: [] } },
      "drill_multiplier_pin",
    );
    const sizes = standardEndmillSizesMm(
      toolplanSettings((out as Record<string, unknown>).toolplan as ToolplanConfig),
    );
    expect(sizes.length).toBe(40);
    expect(emSets(sizes.length)).toBe(10700);
  });

  // Explicit 30_000: 16-mode planTools under fleet load runs
  // seconds (machinedtimeout lesson — not a perf gate).
  test("synthetic Plan A must not move: 320.4 [EM3.17+EM9.53] at N=9, L=9, 4 choice dias", () => {
    const drill = (dia: number): PlanInputLayer => ({
      layer: `DRILL_D${dia}`,
      operation: "drill",
      start_depth: 0,
      cut_depth: 3,
      diameter: dia,
      est: { hole_dia_mm: dia, hole_count: 1, depth_mm: 3 },
    });
    const layers: PlanInputLayer[] = [
      { layer: "PROFILE_THRU", operation: "profile", start_depth: 0, cut_depth: 10, est: { perimeter_mm: 400, depth_mm: 10, min_width_mm: 50 } },
      ...Array.from({ length: 4 }, (_, i) => ({
        layer: `POCKET_${i}`,
        operation: "pocket" as const,
        start_depth: 0,
        cut_depth: 5,
        est: { area_mm2: 2000, min_width_mm: 20, depth_mm: 5, perimeter_mm: 200, corner_radius_mm: 10 },
      })),
      drill(5), drill(6), drill(8), drill(12),
    ];
    const r = planTools(layers, toolplanSettings(CFG));
    expect(r.error).toBeNull();
    const a = r.plans[0]!;
    expect(Math.round((a.cutting_seconds + a.change_seconds) * 10) / 10).toBe(320.4) // v428adaptivedefault re-pin: 311.4 -> 323.0; v428fullpasspinsweep: -> 320.4 (v428chipthinning morph feed-up; tools unmoved);
    expect(a.tools.map((t) => t.id)).toEqual(["EM3.17", "EM9.53"]);
  }, 30_000);
});

describe("orderEntries characterization (must stay byte-identical)", () => {
  const E = (layer: string, operation: string, tool: string, extra: object = {}) => ({
    layer, operation, tool, ...extra,
  });
  const order = (entries: ReturnType<typeof E>[]) => {
    const [ordered, warnings] = orderEntries(entries, (e) => e.tool);
    return { layers: ordered.map((e) => e.layer), warnings };
  };

  test("tool grouping: smallest finishable group first, then same-tool continuation", () => {
    const entries = [
      E("A1", "pocket", "EM6.35"), E("B1", "pocket", "EM3.17"),
      E("A2", "pocket", "EM6.35"), E("A3", "drill", "EM6.35"),
      E("P1", "profile", "EM6.35"),
    ];
    expect(order(entries).layers).toEqual(["B1", "A3", "A1", "A2", "P1"]);
  });

  test("dependency blocks finishable: most-work group first; missing dep warns", () => {
    const entries = [
      E("A1", "pocket", "EM6.35"),
      E("A2", "pocket", "EM6.35", { depends_on: "MISSING" }),
      E("B1", "pocket", "EM3.17", { depends_on_entry: 0 }),
      E("B2", "pocket", "EM3.17"),
    ];
    const r = order(entries);
    expect(r.layers).toEqual(["A1", "A2", "B1", "B2"]);
    expect(r.warnings).toEqual([
      "A2 depends on MISSING, which is not in this plan (facing cut missing — run without --only?)",
    ]);
  });

  test("cycle falls back to key order with warning; profiles still last", () => {
    const entries = [
      E("B1", "pocket", "EM3.17", { depends_on: "A1" }),
      E("A1", "pocket", "EM6.35", { depends_on: "B1" }),
      E("P1", "profile", "EM3.17"),
      E("C1", "drill", "D5.00"),
    ];
    const r = order(entries);
    expect(r.layers).toEqual(["C1", "B1", "A1", "P1"]);
    expect(r.warnings).toEqual(["dependency cycle in cut order — fell back to key order"]);
  });

  test("profile-last partition overrides dependency order", () => {
    const entries = [
      E("P1", "profile", "EM6.35"),
      E("A1", "pocket", "EM6.35", { depends_on: "P1" }),
    ];
    expect(order(entries).layers).toEqual(["A1", "P1"]);
  });
});

describe("orderEntries complexity pin (RED on base)", () => {
  test("toolKey derived once per entry: L=100, 3 tools (base: 6878 calls)", () => {
    const tools = ["EM3.17", "EM6.35", "D5.00"];
    const entries = Array.from({ length: 100 }, (_, i) => ({
      layer: `P${i}`,
      operation: i % 7 === 6 ? "profile" : "pocket",
    }));
    let calls = 0;
    const [ordered] = orderEntries(entries, (e) => {
      calls++;
      return tools[Number(e.layer.slice(1)) % 3]!;
    });
    expect(ordered.length).toBe(100);
    expect(calls).toBeLessThanOrEqual(100);
  });

  test("toolKey derived once per entry: L=50, distinct layer keys (base: 29403 calls)", () => {
    const entries = Array.from({ length: 50 }, (_, i) => ({
      layer: `P${String(i).padStart(3, "0")}`,
      operation: i % 7 === 6 ? "profile" : "pocket",
    }));
    let calls = 0;
    orderEntries(entries, (e) => {
      calls++;
      return e.layer;
    });
    expect(calls).toBeLessThanOrEqual(50);
  });

  test("toolplan.ts carries the multiplier bound + decision record", () => {
    const src = readFileSync(join(import.meta.dir, "toolplan.ts"), "utf8");
    // Boolean assert: a string assert dumps the whole source
    // file into the failure log.
    expect(src.includes("v426drillmultiplier")).toBe(true);
  });
});
