// Doc-pin (v426stagesdoc5353, kookpin battery §4 residual 2):
// docs-v4/stages-port.md "Re-plan proof" cites the canonical
// stored-bench re-plan vs stored figures. Its kookabus figure
// was still the pre-kookgouge 5353.7/360 after v426kookpin
// re-pinned replan_job.test.ts to the measured 5133.9/360
// (f6fe3db dropped the filled-pocket chord from generator +
// estimator, D18.80 est -219.8; 5353.7 - 219.8 = 5133.9).
// The doc list is present-tense canonical, not history, so it
// must carry the current pins + that provenance — a future
// estimator move updates replan_job.test.ts and this doc list
// together, or this pin goes RED.
//
// §0 recon 2026-12-10, base 98bb04d: whole-tree grep "5353"
// (bench/parity artifacts excluded) — the only stale doc cite
// is stages-port.md:543; the multipart_plan/replan_job comment
// hits are correct "5353.7 -> 5133.9" provenance. Fresh measure
// on base (replan_job.test.ts own invocation, 7 pass / 0 fail):
// container 238.0/120, real_container_auto 165.8/240, machined
// 208.3/120, eight_parts 671.8/120, kookabus 5133.9/360 — the
// doc's other four figures already match; only kookabus stale.
//
// Run: bun test lib/pipeline/stages_doc_replan_pin.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const REPO = new URL("../../", import.meta.url).pathname;
// Whitespace-normalize so figures wrapped across doc lines
// assert whole (same pattern as profile_doc_refresh.test.ts).
const stages = readFileSync(join(REPO, "docs-v4/stages-port.md"), "utf8")
  .replace(/\s+/g, " ");

describe("stages-port re-plan figures match the replan_job pins", () => {
  test("canonical list carries current pins, kookabus 5383.6 not 5353.7", () => {
    expect(stages).toContain("container 246.2/120 vs 243.5/120");
    expect(stages).toContain("real_container_auto 171.3/240 vs 215.6/240");
    expect(stages).toContain("machined 214.5/120 vs 228.7/120");
    expect(stages).toContain("eight_parts 685.9/120 vs 674.0/120");
    expect(stages).toContain("kookabus 5383.6/360 vs 15296.3/480");
    expect(stages).not.toContain("5353.7/360");
  });

  test("kookabus figure carries its 5133.9 -> 5135.6 -> 5143.2 -> 5363.0 -> 5364.5 -> 5358.1 -> 5360.3 -> 5368.8 -> 5368.9 -> 5387.8 -> 5383.6 provenance", () => {
    expect(stages).toContain("v426kookpin");
    expect(stages).toContain("f6fe3db");
    expect(stages).toContain("219.8");
    expect(stages).toContain("5133.9 → 5135.6");
    expect(stages).toContain("v426ramphoriz");
    expect(stages).toContain("5135.6 → 5143.2");
    expect(stages).toContain("v426tabbedbottom");
    expect(stages).toContain("5143.2 → 5363.0");
    expect(stages).toContain("v426kookgougefix");
    expect(stages).toContain("5363.0 → 5364.5");
    expect(stages).toContain("v426filledbandchord");
    expect(stages).toContain("5364.5 → 5358.1");
    expect(stages).toContain("v426filledfirstsegphase");
    expect(stages).toContain("5358.1 → 5360.3");
    expect(stages).toContain("5360.3 → 5368.8");
    expect(stages).toContain("v426d1880clip");
    expect(stages).toContain("5368.8 → 5368.9");
    expect(stages).toContain("v426capramp3d");
    expect(stages).toContain("5368.9 → 5387.8");
    expect(stages).toContain("v428adaptivedefault");
    expect(stages).toContain("5387.8 → 5383.6");
    expect(stages).toContain("v428chipthinning");
  });
});
