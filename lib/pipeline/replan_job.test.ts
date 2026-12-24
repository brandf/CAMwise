// v424storedplan M1 RED: the five-job re-plan harness has no shared
// entry point. Every slice hand-mirrors stages.plan() (prefs toolplan
// settings + part min-dims/z-tops + layout profile caps + facing
// fix-up) in a throwaway probe, and the resulting numbers match
// neither the stored Nov-27 bench plans nor a naive planTools call —
// so each slice re-derives (and re-litigates) the recipe.
//
// The fix (M2): export replanJob(job, toolplanCfg) from toolplan.ts —
// the one canonical re-plan of a stored/fresh job's layers, mirroring
// stages.plan() exactly, non-mutating. It must reproduce a fresh CLI
// job's Plan A exactly (proven in the battery log §3 on all five
// home-series jobs) and pin the stored-bench drift below as measured
// provenance (Nov-27 Python-era plans vs the current estimator), not
// a missing pipeline step.
import { describe, test, expect } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import * as toolplan from "./toolplan.ts";

const replanJob = (toolplan as Record<string, unknown>)["replanJob"] as
  | ((job: unknown, cfg: unknown) => { plans: any[]; error: string | null })
  | undefined;

const BENCH = join(import.meta.dir, "..", "..", "docs-v4", "bench", "runs", "jobs");
function benchJob(name: string): any {
  return JSON.parse(readFileSync(join(BENCH, name, "job.json"), "utf8"));
}
function prefsCfg(job: any): any {
  return job.config_snapshot.libraries.preferences.contents.toolplan;
}

// Stored Plan A (Nov 27, cli 2.0.0) vs full-args re-plan on the same
// stored layers with today's planner (measured §0, battery log).
// kookabus re-pinned 5353.7 -> 5133.9 (v426kookpin, measured fresh
// on 6ffc79e): f6fe3db (kookgouge M2) removed the filled-pocket
// chord from generator + estimator (D18.80 est -219.8, motion
// -207.7); that slice re-pinned T24 but missed this pin. Battery
// log §0 has the bisect + adjudication (legitimate, not regression).
// v426ramphoriz + v426helical3d stacked re-pins (combined
// measured on the stacked tree, Dec 10 2026): pocket/bore ramp
// terms + later-level profile contours at true 3D length —
// container 238.0 -> 238.8, machined 208.3 -> 208.9, eight
// 671.8 -> 672.7, kookabus 5133.9 -> 5135.6 (ramphoriz alone
// 5135.5, helical alone 5134), naive container 223 -> 223.8;
// real 165.8 unchanged inside rounding. Bore helix is the main
// mover (kookabus also +0.9 filled-run ramps); no ranking flip.
// v426tabbedbottom re-pin (measured fresh): bottom tabbed
// lift/drop verticals at plunge rate — container 238.8 ->
// 240.6, real 165.8 -> 167.2, machined 208.9 -> 210.3,
// eight 672.7 -> 680.7, kookabus 5135.6 -> 5143.2, naive
// container 223.8 -> 229.2 (tabs thickness 3 defaults:
// 2 layers x 9 verticals x 3 mm / plunge 10 = 5.4).
// v426kookgougefix re-pin: ledge-safe chord restored,
// kookabus 5143.2 -> 5363.0 stacked combined (standalone
// 5133.9 -> 5353.7; measured fresh on the stacked tree).
// v426filledbandchord re-pin: filled-only interval ring
// model, kookabus 5363.0 -> 5364.5 (D18.80 EM9.53 +1.44;
// other four jobs identical, measured fresh branch vs base).
// v426filledfirstsegphase re-pin: forward-flat first-segment
// phase excess removed, kookabus 5364.5 -> 5358.1 (only
// D18.80 EM9.53 moved, 1979.1 -> 1972.8; other four jobs
// and every other kookabus layer identical, measured fresh
// branch vs base archive).
// v426slotovercut re-pin: slot-branch rings at genWallOff,
// kookabus 5364.5 -> 5366.7 (three 1.5 mm slot layers on
// EM1.59 overcut 0.044: D12.20 +0.9, D9.70 +0.7, D4.20 +0.6;
// other four jobs identical, measured fresh branch vs base).
// Cohort G stacked re-pin (measured fresh on the composed
// tree): kookabus 5358.1 -> 5360.3 (slotovercut +2.2 exact,
// filledreclipphase net 0 on EM9.53 plan A); other four
// jobs identical.
// v426d1880clip re-pin: rectangle ring intercept in the
// filled clip model, kookabus 5360.3 -> 5368.8 (only
// D18.80 EM9.53 moved, 1972.8 -> 1981.3, +8.5; other four
// jobs and every other kookabus layer identical, measured
// fresh branch vs base archive).
// v426capramp3d re-pin (rebased onto b822481a, composed over
// the capped lead-in total): entry ramp at true 3D length —
// container 240.6 and real 167.2 unmoved at 0.1 rounding,
// machined 210.3 -> 210.4, eight 680.7 -> 680.9 (P04/P07/P08
// profile layers +0.1 each rounded), kookabus 5368.8 ->
// 5368.9 (P03 profile +0.1 rounded); measured fresh rebased
// tree vs HEAD, profile/through layers only.
// v428adaptivedefault re-pin (ADb): adaptive clearing default
// ON at stepover engagement (bench adjudication in
// lib/app/adaptive_default.test.ts) — pocket layers priced
// morph where eligible: container 240.6 -> 247.9 (+7.3),
// real 167.2 -> 172.5 (+5.3), machined 210.4 -> 215.7
// (+5.3), eight 680.9 -> 687.3 (+6.4), kookabus 5368.9 ->
// 5387.8 (+18.9, POCKET_D11.30 only); naive container
// 229.2 -> 236.4 (+7.2). Explicit adaptive_clearing:false
// reproduces the pre-flip pins exact.
const PINS: Record<string, { stored: [number, number]; replan: [number, number] }> = {
  container: { stored: [243.5, 120], replan: [246.2, 120] }, // ADc feed-up (ADb 247.9)
  real_container_auto: { stored: [215.6, 240], replan: [171.3, 240] }, // ADc feed-up (ADb 172.5)
  machined: { stored: [228.7, 120], replan: [214.5, 120] }, // ADc feed-up (ADb 215.7)
  eight_parts: { stored: [674.0, 120], replan: [685.9, 120] }, // ADc feed-up (ADb 687.3)
  kookabus: { stored: [15296.3, 480], replan: [5383.6, 360] }, // ADc feed-up (ADb 5387.8)
};

describe("replanJob — canonical stored-job re-plan (v424storedplan)", () => {
  test("replanJob is exported from toolplan.ts", () => {
    expect(typeof replanJob).toBe("function");
  });

  for (const [name, pin] of Object.entries(PINS)) {
    // Explicit 30_000 (v426machinedtimeout): bun's 5 s default
    // is not a performance gate — machined replanJob measured
    // 2920-5984 ms under fleet load (slowest of the five legs,
    // siblings <= 2085 ms) and the leg timed out at 5.70-10.49 s
    // with no assert failure. 30 s is ~3x the worst observed;
    // decision record in replan_timeout_pin.test.ts.
    test(`${name}: full-args re-plan pins ${pin.replan[0]}/${pin.replan[1]}, stored ${pin.stored[0]}/${pin.stored[1]}`, () => {
      const job = benchJob(name);
      const stored = job.tool_plan.plans[0];
      expect([stored.cutting_seconds, stored.change_seconds]).toEqual(pin.stored);
      const before = JSON.stringify(job.layers);
      const r = replanJob!(job, prefsCfg(job));
      expect(r.error).toBeNull();
      const a = r.plans[0];
      expect([a.cutting_seconds, a.change_seconds]).toEqual(pin.replan);
      // Non-mutating: the stored layers are read-only input.
      expect(JSON.stringify(job.layers)).toBe(before);
    }, 30_000);
  }

  test("container: naive planTools defaults are a different (wrong) recipe", () => {
    const job = benchJob("container");
    const naive = toolplan.planTools(
      structuredClone(job.layers),
      toolplan.toolplanSettings({} as never),
    );
    // Defaults: tool_change 300 (not prefs 120), tabs 3.0 (not 1.0),
    // no min-dims/z-tops/caps.
    expect([naive.plans[0]!.cutting_seconds, naive.plans[0]!.change_seconds]).toEqual([234.8, 300]) // ADc feed-up (ADb 236.4);
    const full = replanJob!(job, prefsCfg(job));
    expect(full.plans[0].cutting_seconds).not.toBe(naive.plans[0]!.cutting_seconds);
  });
});
