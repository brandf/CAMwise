#!/usr/bin/env bun
// scripts/agent-scenarios.ts — V5.12a agent test harness
// (v428agentharness, V5 fine-grained backlog item 16).
//
// Waves 1-4 each landed with their own e2e leg (MCP
// hello/sessions/library tools, panel dock/sync, threads,
// highlights, page tools, design tab/edit loop, handoff,
// confirmation/undo/activity), but nothing proves the
// COMPOSED agent workflow end to end — a composition
// regression (e.g. the Dec 23 confirm_undo flake) surfaces
// only by accident. This harness is the acceptance scenario
// suite: scripted agent scenarios run as one CI-style leg
// against the real server + an external MCP client process
// (+ headless Chromium where the panel surface is the
// point), each scenario named, each step named. A failure
// reports scenario name + step, never a bare timeout; the
// remaining scenarios still run and report, so one red
// scenario never masks the rest.
//
// Scenario sequence (composed, state carries across):
//   connect-session            MCP initialize/session/tools
//   bench-job-pipeline         classify/plan/toolpaths/verify
//   thread-highlight-anchor    thread + highlight on anchor
//   page-navigate-set-field    page navigate + Ask-tier set
//   design-edit-verify-commit  design edit verify-then-commit
//   design-handoff-job-prep    handoff with provenance
//   confirm-undo               Ask-tier approve + undo
//   bench-fixture-unchanged    bench job byte-identical
//
// Hostile leg: --break design-edit-verify-commit corrupts
// the design edit program; that scenario must FAIL by name
// at step edit-verify-commit (design_program_invalid) while
// every other scenario passes (the last-good program is
// preserved, so the handoff scenario still sends it).
//
// Deterministic budgets, nested and coherent (the
// confirmundoflake lesson — an inner wait must expire by
// name before any outer budget can kill the leg):
//   panel card wait < confirm decision wait < MCP probe
//   request < step < scenario < suite (bun per-test).
//
// Run: TMPDIR=~/workspace/tmp-scratch bun scripts/agent-scenarios.ts
//      [--bench-job DIR] [--bench-home DIR]
//      [--break design-edit-verify-commit]
// Exit 0 = every scenario passed, 1 = a scenario or setup
// failed by name. Bench fixture is read-only input: copied
// (excl. sim), never written in place; absent fixture or
// Chromium fails by name, never a silent pass. Scratch
// under TMPDIR or ~/workspace/tmp-scratch — /tmp never.

export const SCENARIO_NAMES = [
  "connect-session",
  "bench-job-pipeline",
  "thread-highlight-anchor",
  "page-navigate-set-field",
  "design-edit-verify-commit",
  "design-handoff-job-prep",
  "confirm-undo",
  "bench-fixture-unchanged",
] as const;

export type ScenarioName = (typeof SCENARIO_NAMES)[number];

/** Nested timeout budgets (ms), innermost first. Each layer
 * expires by name before the next can kill the leg. */
export const BUDGETS = {
  /** Panel approval card appears (poll ~2s; load margin). */
  waitCardMs: 60_000,
  /** Confirm-tier decision wait (probe env override of the
   * 180s product default; card found+clicked before expiry). */
  confirmWaitMs: 90_000,
  /** One external MCP client request, handler included. */
  probeTimeoutMs: 300_000,
  /** One named scenario step. */
  stepMs: 360_000,
  /** One whole scenario. */
  scenarioMs: 600_000,
  /** The suite as run by the e2e test leg (bun per-test). */
  suiteMs: 900_000,
} as const;

export interface ScenarioResult {
  name: string;
  ok: boolean;
  /** Failing step name; null when the scenario passed. */
  step: string | null;
  /** Failure message naming scenario + step; null on pass. */
  error: string | null;
  ms: number;
}

export type StepFn = <T>(
  name: string,
  fn: () => Promise<T> | T,
  budgetMs?: number,
) => Promise<T>;

export interface Scenario<Ctx> {
  name: string;
  budgetMs?: number;
  run: (ctx: Ctx, step: StepFn) => Promise<void>;
}

/** A step failure, carrying the scenario + step names so the
 * report can never degrade to a bare error or timeout. */
export class ScenarioStepError extends Error {
  readonly scenario: string;
  readonly step: string;
  constructor(scenario: string, step: string, message: string) {
    super(`scenario ${scenario} step ${step}: ${message}`);
    this.name = "ScenarioStepError";
    this.scenario = scenario;
    this.step = step;
  }
}

function withBudget<T>(
  scenario: string,
  step: string,
  budgetMs: number,
  fn: () => Promise<T> | T,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new ScenarioStepError(
        scenario, step,
        `timed out after ${budgetMs}ms (step budget)`,
      ));
    }, budgetMs);
  });
  return Promise.race([Promise.resolve().then(fn), timeout])
    .finally(() => clearTimeout(timer));
}

/** Run scenarios sequentially (state composes across them).
 * A failing scenario is recorded by name + step and the
 * remaining scenarios still run — one red scenario never
 * masks the rest, and a timeout always names its step. */
export async function runScenarios<Ctx>(
  scenarios: Scenario<Ctx>[],
  ctx: Ctx,
  opts: { onResult?: (result: ScenarioResult) => void } = {},
): Promise<ScenarioResult[]> {
  const results: ScenarioResult[] = [];
  for (const scenario of scenarios) {
    const started = Date.now();
    const step: StepFn = (name, fn, budgetMs = BUDGETS.stepMs) =>
      withBudget(scenario.name, name, budgetMs, fn).catch((e) => {
        if (e instanceof ScenarioStepError) throw e;
        throw new ScenarioStepError(
          scenario.name, name,
          e instanceof Error ? e.message : String(e),
        );
      });
    let result: ScenarioResult;
    try {
      await withBudget(
        scenario.name, "(scenario)",
        scenario.budgetMs ?? BUDGETS.scenarioMs,
        () => scenario.run(ctx, step),
      );
      result = {
        name: scenario.name, ok: true, step: null, error: null,
        ms: Date.now() - started,
      };
    } catch (e) {
      const err = e instanceof ScenarioStepError
        ? e
        : new ScenarioStepError(
            scenario.name, "(unstepped)",
            e instanceof Error ? e.message : String(e),
          );
      result = {
        name: scenario.name, ok: false, step: err.step,
        error: err.message, ms: Date.now() - started,
      };
    }
    results.push(result);
    opts.onResult?.(result);
  }
  return results;
}

/** One line per scenario plus the summary line. Failures
 * always carry scenario name + step. */
export function formatScenarioResults(results: ScenarioResult[]): string {
  const lines = results.map((r) => r.ok
    ? `scenario ${r.name}: PASS (${r.ms}ms)`
    : `scenario ${r.name}: FAIL step=${r.step} (${r.ms}ms): ${r.error}`);
  const passed = results.filter((r) => r.ok).length;
  lines.push(`agent-scenarios: ${passed}/${results.length} passed`);
  return lines.join("\n");
}

export function scenarioExitCode(results: ScenarioResult[]): number {
  return results.every((r) => r.ok) ? 0 : 1;
}

if (import.meta.main) {
  // M1 skeleton: the runner + contract above are real; the
  // composed scenario suite against the real server/MCP
  // client/Chromium lands in M2. Until then the CLI fails
  // by name — never a silent pass.
  console.log(
    "agent-scenarios: SETUP FAIL agent_scenarios_not_implemented: " +
    "scenario suite lands in M2 (v428agentharness)",
  );
  process.exit(1);
}
