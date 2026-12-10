// pipeline/replan_machinedslow_pin.test.ts — machined replanJob
// slowest-leg adjudication pin (v426machinedslow,
// machinedtimeout §4.2 residual).
//
// §0 on base 98bb04d (2026-12-10, loadavg ~15-20 on 4 cores,
// fleet sibling load; probe rotated x3, scratch
// tmp-scratch/v426machinedslow/probe.ts): machined is still the
// slowest replanJob leg on this base — median 11298 ms
// (12800/8541/11298, 9 layers) vs eight_parts 1290 (21 layers),
// kookabus 3904, real_container_auto 672, container 498 ms.
// Plan A pins and full-plan sha256 match the values recorded
// in battery_v426machinedperf_2026-12-09.log §0 exactly
// (machined 208.3/120, sha256 666bb31d...).
//
// Cause (witness below, exact counts, no wall-clock assert —
// the machinedtimeout lesson): enumeration, not geometry.
// planTools enumerates endmill subsets of size 1..3 from 9
// standard sizes = 129 sets, crossed with drill/bore modes
// 2^holeDias, capped to 2 modes only when holeDias > 4.
// machined has 4 hole diameters (5/6/8/12) = 16 modes, the
// uncapped maximum, and no layout, so planJobLayers runs
// planTools twice (pre-plan for profile caps, then capped
// final): 129 x 16 x 2 = 4128 candidate slots vs eight_parts
// 129 x 2 x 1 = 258 (5 hole diameters, capped) — 16x the
// slots for 9 layers vs 21.
//
// Adjudication: this residual was already taken and fixed by
// v426machinedperf (profile + exact-preserving variant/
// assignment dedupe and estimator memo in planTools; five-job
// plan hashes byte-identical; machined ~1.5x faster
// same-harness), verifier READY conditional on the stacked
// harness, riding the stacked cohort awaiting merge — it is
// NOT in base 98bb04d (no replan_perf_pin.test.ts, no
// seenVariantSigs/estCache in toolplan.ts on this base), which
// is why machined still measures slowest here. A second,
// duplicate fix in this slice would collide with that stack
// in toolplan.ts and re-prove the same hashes; the decision
// record lives in replan_timeout_pin.test.ts (marker asserted
// below, RED until M2 lands it). If the stack merge drops
// machinedperf, this residual reopens. The post-fix residuals
// (enumeration size / drill-mode cliff at exactly 4 hole
// diameters) are machinedperf §4, owned by v426drillcliff —
// not re-decided here. Enumeration counts below are invariant
// under the machinedperf fix (it removes duplicate work, not
// slots), so this witness stays green after the stack lands.
//
// Run: bun test lib/pipeline/replan_machinedslow_pin.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  combinations,
  standardEndmillSizesMm,
  toolplanSettings,
} from "./toolplan.ts";

const REPO = new URL("../../", import.meta.url).pathname;
const BENCH = join(REPO, "docs-v4", "bench", "runs", "jobs");

function slotsPerReplan(name: string): {
  layers: number;
  holeDias: number[];
  slots: number;
} {
  const job = JSON.parse(readFileSync(join(BENCH, name, "job.json"), "utf8"));
  const cfg = job.config_snapshot.libraries.preferences.contents.toolplan;
  const emSizes = standardEndmillSizesMm(toolplanSettings(cfg));
  const hasCutting = job.layers.some(
    (L: any) => L.operation === "pocket" || L.operation === "profile",
  );
  let emSets = 0;
  for (const r of [0, 1, 2, 3]) {
    if (r === 0 && hasCutting) continue;
    emSets += combinations([...emSizes].sort((a, b) => b - a), r).length;
  }
  const holeDias = [
    ...new Set<number>(
      job.layers
        .filter((L: any) => L.operation === "drill" && L.est.hole_dia_mm)
        .map((L: any) => Math.round(L.est.hole_dia_mm * 1000) / 1000),
    ),
  ].sort((a, b) => a - b);
  const drillModes = holeDias.length > 4 ? 2 : 2 ** holeDias.length;
  // No layout/parts => planJobLayers pre-plans for profile
  // caps, then runs the capped final: planTools twice.
  const planToolsCalls = job.layout ? 1 : 2;
  return {
    layers: job.layers.length,
    holeDias,
    slots: emSets * drillModes * planToolsCalls,
  };
}

describe("machined replanJob slowest by enumeration (v426machinedslow)", () => {
  test("candidate slots: machined 4128 (129x16x2) vs eight_parts 258, kookabus 1032", () => {
    const machined = slotsPerReplan("machined");
    expect(machined.layers).toBe(9);
    expect(machined.holeDias).toEqual([5, 6, 8, 12]);
    expect(machined.slots).toBe(4128);
    const eight = slotsPerReplan("eight_parts");
    expect(eight.layers).toBe(21);
    expect(eight.holeDias).toEqual([4, 5, 6, 8, 12]);
    expect(eight.slots).toBe(258);
    expect(slotsPerReplan("kookabus").slots).toBe(1032);
    expect(slotsPerReplan("container").slots).toBe(258);
    expect(slotsPerReplan("real_container_auto").slots).toBe(258);
  });

  test("decision record adjudicates the duplicate fix (marker in replan_timeout_pin)", () => {
    const src = readFileSync(
      join(REPO, "lib/pipeline/replan_timeout_pin.test.ts"),
      "utf8",
    );
    // Boolean asserts: a string assert dumps the whole source
    // file into the failure log.
    expect(src.includes("v426machinedslow")).toBe(true);
    expect(src.includes("v426machinedperf")).toBe(true);
  });
});
