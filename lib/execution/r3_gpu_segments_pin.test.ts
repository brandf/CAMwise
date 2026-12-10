// execution/r3_gpu_segments_pin.test.ts — r3 GPU segment pin
// provenance (v426r3gpupins, v414pins §4.1).
//
// dawn.test.ts and sim_gpu_v2.test.ts pinned 3637 segments for
// the r3 container job. That pin predates the B7 stock-top
// rule (6dddc6e, Dec 8: stock top from the tallest CUT part,
// never the suggestion): it was measured at the old
// board-thickness top (10 mm), which packs the rapids and
// helical-arc heads above the part top. Under B7 the stock
// top is the tallest cut part's z_top (9.5 mm; the suggested
// thickness 10 is ignored) and the measured count is 3521 —
// the same count the original spike probe packed at topMm
// 9.5, as dawn.test.ts's header documents. Measured §0 on
// base a6bf958 (2026-12-09, lavapipe): dawn received 3521 vs
// the 3637 pin; CPU prepass and the v1 packer agree at 3521
// (stock top_mm 9.5). The pins must describe the B7 rule, so
// a deliberate stock-top change has to move this record and
// both segment pins together, all re-measured.
//
// Run: bun test lib/execution/r3_gpu_segments_pin.test.ts
import { describe, test, expect } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { prepareSim, stockSpecFromJob } from "./sim.ts";
import { runPrepass } from "./sim_prepass.ts";
import { packSegments } from "./sim_gpu.ts";

const REPO = new URL("../../", import.meta.url).pathname;
const R3_JOB =
  "/home/hatch/workspace/v310r3-home/jobs/20261127-141856-real-container/job.json";

describe("r3 GPU segment pins describe the B7 stock top", () => {
  test("r3 job is the Nov-27 generation and packs a measured 3521 at top 9.5", () => {
    if (!existsSync(R3_JOB)) {
      console.log("r3 container job not present — skipping the fixture provenance test");
      return;
    }
    const job = JSON.parse(readFileSync(R3_JOB, "utf8")) as Record<string, unknown> & {
      created_at: string;
      cli_version: string;
      toolpaths: { stats: { moves: number } };
    };
    expect(job.created_at.startsWith("2026-11-27")).toBe(true);
    expect(job.cli_version).toBe("2.0.0");
    expect(job.toolpaths.stats.moves).toBe(220);
    // B7: stock top is the tallest cut part (9.5), never the
    // suggested thickness (10).
    expect(stockSpecFromJob(job).top_mm).toBe(9.5);
    const prep = prepareSim(job);
    expect(runPrepass(prep).segments.count).toBe(3521);
    expect(packSegments(prep, 0, prep.flat.moves.length).count).toBe(3521);
  });

  test("dawn + sim_gpu_v2 segment pins are the measured 3521, no pre-B7 figures", () => {
    const dawn = readFileSync(join(REPO, "lib/execution/dawn.test.ts"), "utf8");
    const gpuV2 = readFileSync(join(REPO, "lib/execution/sim_gpu_v2.test.ts"), "utf8");
    // Boolean asserts: a string assert dumps the whole source
    // file into the failure log.
    expect(dawn.includes("expect(res.segments).toBe(3521)")).toBe(true);
    expect(gpuV2.includes("expect(v2.segments).toBe(3521)")).toBe(true);
    expect(dawn.includes("3637")).toBe(false);
    expect(dawn.includes("3,637")).toBe(false);
    expect(gpuV2.includes("3637")).toBe(false);
    expect(gpuV2.includes("3,637")).toBe(false);
    // The delta-log byte pin behind the segment pin was the
    // same pre-B7 figure (masked until the segment pin moved):
    // measured 45,982,960 B = 2,873,935 entries × 16 B.
    expect(gpuV2.includes("expect(v2.deltaLogBytes).toBe(45982960)")).toBe(true);
    expect(gpuV2.includes("46267728")).toBe(false);
  });
});
