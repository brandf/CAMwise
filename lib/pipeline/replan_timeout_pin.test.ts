// pipeline/replan_timeout_pin.test.ts — replan_job leg timeout
// decision record (v426machinedtimeout, envelopepin §4.2).
//
// The five replan_job pin legs carried no explicit timeout, so
// they ran under bun's 5 s default (no bunfig.toml in the tree).
// That default is not an intentional performance gate: nothing
// in replan_job.test.ts states one, and sibling heavy pipeline
// legs carry explicit measured timeouts (classify.test.ts
// 20_000, stages.test.ts 120_000, b14/b15 120_000-180_000).
//
// Measured §0 on base 113410b (2026-12-09, loadavg ~11 on 4
// cores, representative fleet sibling load): the machined leg
// timed out 3/3 solo filtered runs (5.70-7.67 s wall, "timed
// out after 5000ms", no assert failure — 4 expect() calls ran).
// Direct replanJob probe, same load, 3 runs each: machined
// 2920/3779/5984 ms — intrinsically the slowest leg despite 9
// layers (container 293-399, real_container_auto 110-317,
// eight_parts 1104-1489, kookabus 715-2085 ms). Envelopepin
// §4.2 observed 6313/6581 ms and its verifier 10490 ms, all
// no-assert-failure. Decision: explicit 30_000 ms on the five
// pin legs (~3x the worst observed 10.49 s, still far below
// sibling 120 s legs, still catches a genuine hang). If the
// estimator gets materially slower, re-measure and move this
// record and the timeout together.
//
// §4.2 residual adjudication (v426machinedslow, 2026-12-10):
// why machined replanJob is intrinsically slowest was taken
// by v426machinedperf, not left open — profiled cause is
// enumeration (129 endmill sets x 16 drill modes at exactly
// 4 hole diameters, the uncapped maximum, x2 planTools calls
// for the no-layout pre-plan = 4128 candidate slots vs
// eight_parts 258; ~45% of built variants were duplicates),
// fixed exact-preserving there (variant/assignment dedupe +
// estimator memo per planTools call, five-job plan hashes
// byte-identical, machined ~1.5x faster same-harness),
// verifier READY conditional on the stacked harness. That
// fix rides the stacked cohort awaiting merge and is not in
// base 98bb04d, so on that base machined still measures
// slowest (median 11298 ms rotated x3 under fleet load vs
// eight_parts 1290 ms; witness + numbers in
// replan_machinedslow_pin.test.ts). Decision: no duplicate
// fix in v426machinedslow — a second toolplan.ts dedupe
// would collide with the stack and re-prove the same hashes;
// the stack merge is the delivery vehicle, and if it drops
// machinedperf this residual reopens. Post-fix residuals
// (enumeration size itself, the 4-diameter drill-mode cliff)
// are machinedperf §4, owned by v426drillcliff. The 30_000
// timeout above stays as the guard either way.
//
// Run: bun test lib/pipeline/replan_timeout_pin.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const REPO = new URL("../../", import.meta.url).pathname;

describe("replan_job pin legs carry the measured timeout, not the 5 s default", () => {
  test("replan_job.test.ts sets 30_000 on the pin legs with the measurement cited", () => {
    const src = readFileSync(join(REPO, "lib/pipeline/replan_job.test.ts"), "utf8");
    // Boolean asserts: a string assert dumps the whole source
    // file into the failure log.
    expect(src.includes("30_000")).toBe(true);
    expect(src.includes("v426machinedtimeout")).toBe(true);
  });
});
