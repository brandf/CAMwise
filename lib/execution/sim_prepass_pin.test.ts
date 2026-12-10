// execution/sim_prepass_pin.test.ts — sim_prepass segment pin
// provenance (v426v414pins, envelopepin §4.3).
//
// The bench-container test pinned 5799 segments, a figure
// measured on a V4.14 facing-era regenerated job (364 moves,
// 93774e5; before it 5608 on a 284-move regeneration,
// 3727d6e). Neither regenerated job became the bench fixture:
// the canonical fixture copied read-only into every worktree
// is the Nov-27 generation (293 moves, cli 2.0.0, no FACING
// layers), whose measured segment count is 5613 — the pin
// before both regenerations, re-measured §0 on base 113410b
// (2026-12-09, solo `bun test lib/execution/sim_prepass.test.ts`:
// 8 pass / 2 fail; bench received 5613 vs the 5799 pin, bin
// pairs 1,073,957 exact vs the comment). Same-file sibling:
// the r3 container pin 3637 predates the B7 stock-top rule
// (6dddc6e, stock top = tallest CUT part's z_top, never the
// suggestion); with topMm 9.5 (suggested 10 ignored) the
// measured count is 3521, v1 and v2 packers agreeing. The
// pins must describe the fixtures in the tree, so a deliberate
// fixture regeneration has to move this record and the
// segment pins together, both re-measured.
//
// Run: bun test lib/execution/sim_prepass_pin.test.ts
import { describe, test, expect } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const REPO = new URL("../../", import.meta.url).pathname;
const FIXTURE = join(REPO, "docs-v4/bench/runs/jobs/container/job.json");

describe("sim_prepass segment pins describe the fixtures in the tree", () => {
  test("bench container fixture is the Nov-27 generation: 293 moves, no FACING layers", () => {
    if (!existsSync(FIXTURE)) {
      console.log("bench container job not present — skipping the fixture provenance test");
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
    expect(job.toolpaths.stats.moves).toBe(293);
    expect(job.sim.checkpoints.moves).toBe(293);
    expect(job.layers.filter((l) => l.layer.includes("FACING"))).toEqual([]);
  });

  test("segment pins are the measured 5613 / 3521, with no regenerated-era figures", () => {
    const src = readFileSync(join(REPO, "lib/execution/sim_prepass.test.ts"), "utf8");
    // Boolean asserts: a string assert dumps the whole source
    // file into the failure log.
    expect(src.includes("expect(pp.segments.count).toBe(5613)")).toBe(true);
    expect(src.includes("expect(pp.segments.count).toBe(3521)")).toBe(true);
    expect(src.includes("5799")).toBe(false);
    expect(src.includes("5608")).toBe(false);
    expect(src.includes("3637")).toBe(false);
    expect(src.includes("3,637")).toBe(false);
  });
});
