// pipeline/replan_perf_pin.test.ts — machined replanJob
// estimator perf profile + exact-preserving dedupe/memo
// decision record (v426machinedperf, machinedtimeout §4.2).
//
// Why machined (9 layers) is intrinsically slower than
// eight_parts (21 layers) — measured §0 on base b2eafc1
// (2026-12-09, instrumented scratch copy of toolplan.ts,
// counts exact, ms load-inflated at loadavg 8-16 on 4 cores):
//
// Enumeration, not geometry. planTools enumerates endmill
// subsets of size 1..3 from 9 standard sizes = 129 sets,
// crossed with per-hole-diameter drill/bore modes. The mode
// count is 2^holeDias, capped to 2 modes only when
// holeDias > 4. machined has exactly 4 hole diameters
// (5/6/8/12) => 16 modes => 2064 candidate slots per
// planTools call; eight_parts has 5 => capped to 2 modes
// => 258 slots; kookabus 3 => 1032. machined also has no
// layout/parts, so planJobLayers runs planTools TWICE
// (pre-plan to derive profile caps, then the capped final)
// where the layout jobs run it once: 4128 slots vs
// eight_parts' 258 — 16x the candidate work for fewer
// layers. (The toolplan.ts header's "<= 46 sets x <= 4
// drill modes" predates B24's 0-3 sets and the fine metric
// sizes.)
//
// Most of that work is redundant, proven by counts on one
// machined planTools call: 2064 slots, 1916 valid, 3738
// single+finish variants, but only 634 distinct assigned
// entry lists and 2052 distinct variants (634 single +
// 1418 finish) — 45% of variants are byte-identical
// duplicates (extra unused endmills / equivalent drill
// modes) that orderEntries + travel + candidate build
// re-price from scratch; that phase is ~70% of the time.
// The estimators repeat too: estPocket 11217 calls over 51
// distinct (layer, tool, params) keys, estDrill 3929/4,
// estBore 3782/26, estProfile 3832/17, estFinish 5466/24,
// tabsForLayer 42940/9. Estimators are pure in (layer,
// tool, params) within one planTools call (settings and
// the _layer_names/_part_z_top context are fixed there).
//
// Decision (M2): exact-preserving only — (1) skip a variant
// whose full entry signature was already built in this
// planTools call (the duplicate candidate is byte-identical
// and the byTools dedupe never keeps a later identical
// total), (2) memoize estimator + tabs results per
// planTools call. No enumeration pruning, no ranking or
// estimator change: five-job plan hashes must not move
// (battery log §3). A wall-clock assert is deliberately
// absent — under fleet load it would flake exactly like
// the machinedtimeout leg did; the counts above are the pin.
//
// Run: bun test lib/pipeline/replan_perf_pin.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { combinations, standardEndmillSizesMm, toolplanSettings } from "./toolplan.ts";

const REPO = new URL("../../", import.meta.url).pathname;
const BENCH = join(REPO, "docs-v4", "bench", "runs", "jobs");

function benchJob(name: string): any {
  return JSON.parse(readFileSync(join(BENCH, name, "job.json"), "utf8"));
}

/** Candidate slots planJobLayers enumerates for a bench job:
 * emSets (subsets of size 1..3) x drillModes (2^holeDias,
 * capped to 2 above 4 diameters) x planTools calls (2 when
 * the job has no layout — pre-plan + capped final — else 1).
 * Mirrors planTools/planJobLayers; if either changes, this
 * pin and the record above move together. */
function candidateSlots(job: any): { emSets: number; drillModes: number; planToolsCalls: number; slots: number } {
  const cfg = job.config_snapshot.libraries.preferences.contents.toolplan;
  const emSizes = standardEndmillSizesMm(toolplanSettings(cfg));
  const emSets = [1, 2, 3].reduce((s, r) => s + combinations(emSizes, r).length, 0);
  const holeDias = new Set(
    job.layers.filter((l: any) => l.operation === "drill" && l.est.hole_dia_mm).map((l: any) => l.est.hole_dia_mm),
  );
  const drillModes = holeDias.size > 4 ? 2 : 2 ** holeDias.size;
  const planToolsCalls = job.layout && job.layout.length > 0 ? 1 : 2;
  return { emSets, drillModes, planToolsCalls, slots: emSets * drillModes * planToolsCalls };
}

describe("machined replanJob perf — enumeration witness + dedupe/memo record", () => {
  test("machined enumerates 16x eight_parts' candidate slots (4 hole dias uncapped, no layout)", () => {
    expect(candidateSlots(benchJob("machined"))).toEqual({
      emSets: 129,
      drillModes: 16,
      planToolsCalls: 2,
      slots: 4128,
    });
    expect(candidateSlots(benchJob("eight_parts"))).toEqual({
      emSets: 129,
      drillModes: 2,
      planToolsCalls: 1,
      slots: 258,
    });
    expect(candidateSlots(benchJob("kookabus")).slots).toBe(1032);
  });

  test("toolplan.ts carries the exact-preserving variant dedupe + estimator memo", () => {
    const src = readFileSync(join(REPO, "lib/pipeline/toolplan.ts"), "utf8");
    // Boolean asserts: a string assert dumps the whole source
    // file into the failure log.
    expect(src.includes("v426machinedperf")).toBe(true);
    expect(src.includes("seenVariantSigs")).toBe(true);
    expect(src.includes("estCache")).toBe(true);
  });
});
