// execution/eight_parts_envelope_pin.test.ts — envelope probe
// pin provenance (v426envelopepin, seekfresh §4.2).
//
// The eight_parts envelope test pinned 15688 probes, a figure
// measured on a V4.14 facing-era regenerated job (4712 moves,
// 93774e5). That regenerated job never became the bench
// fixture: the canonical fixture copied read-only into every
// worktree is the Nov-27 generation (all five bench jobs
// created 2026-11-27, cli 2.0.0, no FACING layers), and later
// pins measure that fixture (v424gpueight's 138,053 bin pairs,
// 2026-12-07). Measured §0 on base fb06de6 (2026-12-09, solo
// `bun test lib/execution/sim_verify_kernel.test.ts -t
// "simVerifyEnvelope passes eight_parts"`): envelope ok,
// backend cpu, tiers {"0": 414}, probes 3316 received vs the
// 15688 pin — the only failing assert. The pin must describe
// the fixture in the tree, so a deliberate fixture
// regeneration has to move this record and the probe pin
// together, both re-measured.
//
// Run: bun test lib/execution/eight_parts_envelope_pin.test.ts
import { describe, test, expect } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const REPO = new URL("../../", import.meta.url).pathname;
const FIXTURE = join(REPO, "docs-v4/bench/runs/jobs/eight_parts/job.json");

describe("eight_parts envelope pin describes the bench fixture in the tree", () => {
  test("fixture is the Nov-27 generation: 1161 moves, no FACING layers", () => {
    if (!existsSync(FIXTURE)) {
      console.log("bench eight_parts job not present — skipping the fixture provenance test");
      return;
    }
    const job = JSON.parse(readFileSync(FIXTURE, "utf8")) as {
      created_at: string;
      cli_version: string;
      layers: { layer: string }[];
      toolpaths: { stats: { moves: number } };
      sim: { checkpoints: { moves: number } };
    };
    expect(job.created_at.startsWith("2026-11-27")).toBe(true);
    expect(job.cli_version).toBe("2.0.0");
    expect(job.toolpaths.stats.moves).toBe(1161);
    expect(job.sim.checkpoints.moves).toBe(1161);
    expect(job.layers.filter((l) => l.layer.includes("FACING"))).toEqual([]);
  });

  test("envelope probe pin is the measured 3316, with no facing-era figures", () => {
    const src = readFileSync(join(REPO, "lib/execution/sim_verify_kernel.test.ts"), "utf8");
    // Boolean asserts: a string assert dumps the whole source
    // file into the failure log.
    expect(src.includes("expect(counts.probes).toBe(3316)")).toBe(true);
    expect(src.includes("15688")).toBe(false);
    expect(src.includes("4712")).toBe(false);
  });
});
