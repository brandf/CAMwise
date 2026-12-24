// server/agent_scenarios_e2e.test.ts — V5.12a agent test
// harness (v428agentharness) E2E leg (Brandon Dec 23).
//
// Verify-first on base c6dac22d (= v4 HEAD): waves 1-4 each
// have their own e2e leg (mcp/panel/threads/highlight/
// page_tools/design_edit/handoff/confirm_undo), but no
// single scripted agent scenario suite proves the composed
// workflow end to end — grep clean for agent-scenarios /
// runScenarios over lib+server+scripts. A composition
// regression (confirm_undo flake, Dec 23) surfaces only by
// accident.
//
// Contract this leg pins (M2 implements the suite in
// scripts/agent-scenarios.ts), real server + headless
// Chromium + external MCP client + bench container job copy
// (fixture read-only, copied in excl. sim; absent fixture =
// named skip; no Chromium = named failure):
//   - Runner semantics: named scenarios, named steps; a
//     failing step reports scenario + step, the remaining
//     scenarios still run; a step timeout names scenario +
//     step + budget, never a bare timeout; budgets nest
//     (card wait < confirm wait < probe < step < scenario
//     < suite).
//   - Full run green: connect/session -> classify/plan/
//     toolpaths/verify bench job -> thread+highlight on
//     anchor -> page navigate/set-field Ask-tier approve ->
//     design edit verify-then-commit -> handoff to Job Prep
//     with provenance -> confirm/undo -> bench fixture
//     byte-identical. One PASS line per scenario, summary
//     8/8, exit 0.
//   - Hostile leg: --break design-edit-verify-commit
//     corrupts the design edit; that scenario FAILs by name
//     at step edit-verify-commit with design_program_invalid,
//     every other scenario PASSes, summary 7/8, exit 1.
//   - The bench fixture hash tree is byte-identical after
//     both runs (checked here independently of the suite's
//     own bench-fixture-unchanged scenario).
//
// Scratch under TMPDIR env or ~/workspace/tmp-scratch.
// Run: TMPDIR=~/workspace/tmp-scratch bun test server/agent_scenarios_e2e.test.ts
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync, mkdirSync, readFileSync, readdirSync, statSync,
} from "node:fs";
import { join } from "node:path";
import {
  BUDGETS, SCENARIO_NAMES, formatScenarioResults, runScenarios,
  scenarioExitCode,
} from "../scripts/agent-scenarios.ts";

const REPO = join(import.meta.dir, "..");
const SCRATCH_ROOT = process.env.TMPDIR ?? join(REPO, "..", "tmp-scratch");
const BENCH_JOB = join(REPO, "docs-v4", "bench", "runs", "jobs", "container");
const HAVE_BENCH =
  existsSync(join(BENCH_JOB, "job.json")) &&
  existsSync(join(BENCH_JOB, "inputs", "input.step"));
const SKIP = HAVE_BENCH ? "" : " (bench container fixture absent — copy it in read-only)";

function hashTree(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string, rel: string) => {
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name);
      const r = rel ? `${rel}/${name}` : name;
      if (statSync(p).isDirectory()) walk(p, r);
      else {
        out.set(r, createHash("sha256").update(readFileSync(p)).digest("hex"));
      }
    }
  };
  if (existsSync(root)) walk(root, "");
  return out;
}

async function runSuite(args: string[]): Promise<{
  code: number; stdout: string; stderr: string;
}> {
  mkdirSync(SCRATCH_ROOT, { recursive: true });
  const proc = Bun.spawn(
    [process.execPath, join(REPO, "scripts", "agent-scenarios.ts"), ...args],
    {
      cwd: REPO, stdout: "pipe", stderr: "pipe",
      env: { ...process.env, TMPDIR: SCRATCH_ROOT },
    },
  );
  const stdout = await new Response(proc.stdout).text();
  const code = await proc.exited;
  const stderr = await new Response(proc.stderr).text();
  return { code, stdout, stderr };
}

describe("agent scenario harness runner (V5.12a)", () => {
  test("scenario names are the composed waves 1-4 sequence", () => {
    expect([...SCENARIO_NAMES]).toEqual([
      "connect-session",
      "bench-job-pipeline",
      "thread-highlight-anchor",
      "page-navigate-set-field",
      "design-edit-verify-commit",
      "design-handoff-job-prep",
      "confirm-undo",
      "bench-fixture-unchanged",
    ]);
  });

  test("budgets nest: card < confirm < probe < step < scenario < suite", () => {
    const ordered = [
      BUDGETS.waitCardMs, BUDGETS.confirmWaitMs, BUDGETS.probeTimeoutMs,
      BUDGETS.stepMs, BUDGETS.scenarioMs, BUDGETS.suiteMs,
    ];
    for (let i = 1; i < ordered.length; i++) {
      expect(ordered[i]!).toBeGreaterThan(ordered[i - 1]!);
    }
  });

  test("failing step reports scenario + step; other scenarios still run", async () => {
    const results = await runScenarios([
      { name: "alpha", run: async (_ctx, step) => { await step("one", () => 1); } },
      {
        name: "bravo",
        run: async (_ctx, step) => {
          await step("explode", () => { throw new Error("design_program_invalid"); });
        },
      },
      { name: "charlie", run: async (_ctx, step) => { await step("two", () => 2); } },
    ], null);
    expect(results.map((r) => [r.name, r.ok])).toEqual([
      ["alpha", true], ["bravo", false], ["charlie", true],
    ]);
    expect(results[1]!.step).toBe("explode");
    expect(results[1]!.error).toContain("scenario bravo step explode");
    expect(results[1]!.error).toContain("design_program_invalid");
    const text = formatScenarioResults(results);
    expect(text).toContain("scenario alpha: PASS");
    expect(text).toContain("scenario bravo: FAIL step=explode");
    expect(text).toContain("scenario charlie: PASS");
    expect(text).toContain("agent-scenarios: 2/3 passed");
    expect(scenarioExitCode(results)).toBe(1);
    expect(scenarioExitCode([results[0]!])).toBe(0);
  });

  test("step timeout names scenario + step + budget, never bare", async () => {
    const results = await runScenarios([
      {
        name: "slow",
        run: async (_ctx, step) => {
          await step("hang", () => new Promise(() => {}), 50);
        },
      },
      { name: "after", run: async (_ctx, step) => { await step("ok", () => 1); } },
    ], null);
    expect(results[0]!.ok).toBe(false);
    expect(results[0]!.step).toBe("hang");
    expect(results[0]!.error).toContain("scenario slow step hang");
    expect(results[0]!.error).toContain("timed out after 50ms");
    expect(results[1]!.ok).toBe(true);
  });
});

describe(`agent scenario suite e2e (V5.12a)${SKIP}`, () => {
  test.skipIf(!HAVE_BENCH)(
    "full composed run green: every scenario PASS by name, bench byte-identical",
    async () => {
      const before = hashTree(BENCH_JOB);
      const { code, stdout, stderr } = await runSuite([]);
      expect(stderr).not.toContain("agent_scenarios_not_implemented");
      expect(code).toBe(0);
      for (const name of SCENARIO_NAMES) {
        expect(stdout).toContain(`scenario ${name}: PASS`);
      }
      expect(stdout).not.toContain(": FAIL");
      expect(stdout).toContain(
        `agent-scenarios: ${SCENARIO_NAMES.length}/${SCENARIO_NAMES.length} passed`);
      const after = hashTree(BENCH_JOB);
      expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
      for (const [rel, hash] of before) expect(after.get(rel)).toBe(hash);
    },
    BUDGETS.suiteMs,
  );

  test.skipIf(!HAVE_BENCH)(
    "hostile: corrupt design edit fails that scenario by name, others pass",
    async () => {
      const before = hashTree(BENCH_JOB);
      const { code, stdout } = await runSuite(
        ["--break", "design-edit-verify-commit"]);
      expect(code).toBe(1);
      expect(stdout).toContain(
        "scenario design-edit-verify-commit: FAIL step=edit-verify-commit");
      expect(stdout).toContain("design_program_invalid");
      for (const name of SCENARIO_NAMES) {
        if (name === "design-edit-verify-commit") continue;
        expect(stdout).toContain(`scenario ${name}: PASS`);
      }
      expect(stdout).toContain(
        `agent-scenarios: ${SCENARIO_NAMES.length - 1}/${SCENARIO_NAMES.length} passed`);
      const after = hashTree(BENCH_JOB);
      expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
      for (const [rel, hash] of before) expect(after.get(rel)).toBe(hash);
    },
    BUDGETS.suiteMs,
  );
});
