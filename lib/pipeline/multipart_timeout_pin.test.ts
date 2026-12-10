// pipeline/multipart_timeout_pin.test.ts — multipart_plan leg
// timeout decision record (v426multiparttimeout, drillcliff
// §4.4).
//
// The five multipart_plan.test.ts legs carried no explicit
// timeout, so they ran under bun's 5 s default (no bunfig.toml
// in the tree). That default is not an intentional performance
// gate: nothing in multipart_plan.test.ts states one, and
// sibling heavy pipeline legs carry explicit measured timeouts
// (replan_job.test.ts 30_000 v426machinedtimeout,
// drill_cliff_pin.test.ts 30_000, stages.test.ts 120_000).
//
// Measured: drillcliff §3 (2026-12-10, loadavg ~20-27) saw
// 2 pass / 3 fail at the 5 s default — kookabus legs timed out
// at 6.5-11.2 s, no assert failure — and 5 pass / 0 fail rerun
// with --timeout 60000. Fresh §0 on base a0f3ee6 (2026-12-10
// ~17:34 PST, loadavg ~19-20): three --timeout 60000 runs,
// kookabus legs 1.24-4.46 s, container leg 0.28-0.52 s, all
// 5 pass / 0 fail, 19 expect() calls; a default-timeout run
// also passed (max leg 3.89 s) — the flake is load-dependent,
// not deterministic, which is exactly the 5 s-default class.
// Decision: explicit 30_000 ms on all five legs (~2.7x the
// worst observed 11.2 s, uniform like machinedtimeout — the
// container leg runs the same planJobLayers path and is the
// next candidate under heavier load; still far below sibling
// 120 s legs, still catches a genuine hang). If the estimator
// gets materially slower, re-measure and move this record and
// the timeout together.
//
// Run: bun test lib/pipeline/multipart_timeout_pin.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const REPO = new URL("../../", import.meta.url).pathname;

describe("multipart_plan legs carry the measured timeout, not the 5 s default", () => {
  test("multipart_plan.test.ts sets 30_000 on all five legs with the measurement cited", () => {
    const src = readFileSync(
      join(REPO, "lib/pipeline/multipart_plan.test.ts"),
      "utf8",
    );
    // Boolean/count asserts: a string assert dumps the whole
    // source file into the failure log.
    expect(src.split("}, 30_000);").length - 1 >= 5).toBe(true);
    expect(src.includes("v426multiparttimeout")).toBe(true);
  });
});
