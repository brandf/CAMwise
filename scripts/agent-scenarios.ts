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

// ----------------------------------------------------------------
// The composed suite (M2): real server + headless Chromium +
// external MCP client process, bench container job copied
// read-only (excl. sim). Confirm-tier calls are approved by
// clicking the real panel card in Chromium — the human
// surface is part of the composition under test, so no
// file-approver stand-in here. Cards are matched by tool +
// a unique marker (job dir / out path / source / value) so
// a previous scenario's lingering card can never be clicked
// by mistake (confirmundoflake).
// ----------------------------------------------------------------

import { createHash } from "node:crypto";
import {
  chmodSync, cpSync, existsSync, mkdirSync, openSync, readFileSync,
  readdirSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { simVerifyEnvelope } from "../lib/execution/sim_verify.ts";

type Obj = Record<string, any>;

const REPO = join(import.meta.dir, "..");
const BREAKABLE = ["design-edit-verify-commit"] as const;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const shaFile = (p: string) =>
  createHash("sha256").update(readFileSync(p)).digest("hex");

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

function hashTree(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string, rel: string) => {
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name);
      const r = rel ? `${rel}/${name}` : name;
      if (statSync(p).isDirectory()) walk(p, r);
      else out.set(r, shaFile(p));
    }
  };
  if (existsSync(root)) walk(root, "");
  return out;
}

/** Job-dir hashes, activity.jsonl excepted (append-only
 * flight recorder; approvals/undo are recorded there). */
function hashJob(root: string): Map<string, string> {
  const out = hashTree(root);
  out.delete("activity.jsonl");
  return out;
}

function assertHashesEqual(
  a: Map<string, string>, b: Map<string, string>, what: string,
): void {
  const aKeys = [...a.keys()].sort();
  const bKeys = [...b.keys()].sort();
  assert(
    JSON.stringify(aKeys) === JSON.stringify(bKeys),
    `${what}: file list changed (${aKeys.join(",")} -> ${bKeys.join(",")})`,
  );
  for (const k of aKeys) {
    assert(a.get(k) === b.get(k), `${what}: ${k} bytes changed`);
  }
}

interface SuiteOptions {
  benchJob: string;
  benchHome: string;
  breakScenario: string | null;
}

interface Ctx {
  opts: SuiteOptions;
  scratch: string;
  home: string;
  tmp: string;
  jobs: string;
  base: string;
  benchCopy: string;
  benchHashBefore: Map<string, string>;
  work: string;
  source: string;
  stepPath: string;
  originalProgram: string;
  thickerProgram: string;
  plannedJobDir: string;
  plannedJobId: string;
  pocketAnchor: string;
  pageExceptions: string[];
  evalJs: (expression: string) => Promise<any>;
  waitFor: (expression: string, what: string, timeoutMs?: number) => Promise<any>;
  api: (method: string, path: string, body?: unknown) =>
    Promise<{ status: number; body: Obj }>;
  /** One external MCP client session, one tool call.
   * Confirm-tier calls pass approveMarker: the panel card
   * naming tool + marker is clicked Approve in Chromium. */
  mcpCall: (
    name: string, args: Obj, approveMarker?: string,
  ) => Promise<{ tools: Obj[]; toolsLine: Obj; line: Obj }>;
}

function assertCallOk(line: Obj, tool: string): Obj {
  assert(
    line && line.ok === true && line.isError !== true,
    `${tool} refused by name: ${line?.structured?.error ?? line?.rpcError ?? "unknown"}` +
    (line?.structured?.message ? ` — ${line.structured.message}` : ""),
  );
  return line.structured as Obj;
}

function buildScenarios(): Scenario<Ctx>[] {
  return [
    {
      name: "connect-session",
      run: async (ctx, step) => {
        await step("server-health-panel", async () => {
          const health = await ctx.api("GET", "/api/health");
          assert(health.status === 200 && health.body.ok === true,
            `server health not ok: ${health.status} ${JSON.stringify(health.body)}`);
          await ctx.waitFor(
            `!!document.getElementById('agent-panel')`, "agent panel");
          await ctx.waitFor(
            `document.querySelectorAll('#tab-nav [role="tab"]').length >= 5`,
            "tab nav");
        });
        await step("mcp-session-tools", async () => {
          const { tools, toolsLine, line } = await ctx.mcpCall(
            "readJob", { jobDir: ctx.benchCopy });
          assert(typeof toolsLine.sessionId === "string" &&
            toolsLine.sessionId.length >= 32,
            `MCP session id missing/short: ${JSON.stringify(toolsLine.sessionId)}`);
          const byName = new Map(tools.map((t) => [t.name as string, t]));
          for (const [name, tier] of [
            ["readJob", "auto"], ["classify", "auto"], ["verify", "auto"],
            ["plan", "confirm"], ["toolpaths", "confirm"],
            ["pageNavigate", "auto"], ["pageSetField", "confirm"],
            ["editDesignProgram", "confirm"],
            ["sendDesignToJobPrep", "confirm"],
          ] as const) {
            assert(byName.get(name)?.confirmationTier === tier,
              `tool ${name} tier ${byName.get(name)?.confirmationTier} != ${tier}`);
          }
          for (const never of ["serve", "init", "build-view3d"]) {
            assert(!byName.has(never), `never-tier tool ${never} listed`);
          }
          const read = assertCallOk(line, "readJob");
          assert(read.layers?.names?.includes("P01_P01__PROFILE_THRU"),
            `bench copy layers missing P01_P01__PROFILE_THRU: ${JSON.stringify(read.layers)}`);
        });
      },
    },
    {
      name: "bench-job-pipeline",
      run: async (ctx, step) => {
        const stepInput = join(ctx.benchCopy, "inputs", "input.step");
        await step("classify", async () => {
          const { line } = await ctx.mcpCall(
            "classify", { step: stepInput, auto: true });
          const body = assertCallOk(line, "classify");
          assert(body.ok === true, "classify envelope not ok");
        });
        await step("plan-ask-approve", async () => {
          const { line } = await ctx.mcpCall("plan", {
            step: stepInput, out: ctx.plannedJobDir,
            auto: true, confirm: true,
          }, ctx.plannedJobDir);
          assertCallOk(line, "plan");
          assert(existsSync(join(ctx.plannedJobDir, "job.json")),
            "planned job.json missing after approved plan");
        });
        await step("toolpaths-ask-approve", async () => {
          const { line } = await ctx.mcpCall("toolpaths", {
            jobDir: ctx.plannedJobDir, confirm: true,
          }, ctx.plannedJobDir);
          assertCallOk(line, "toolpaths");
        });
        await step("verify-sim", async () => {
          const { line } = await ctx.mcpCall(
            "verify", { jobDir: ctx.plannedJobDir });
          assertCallOk(line, "verify");
          const sim = simVerifyEnvelope(ctx.plannedJobDir) as Obj;
          assert(sim.ok === true && sim.error === null &&
            sim.validation?.verdict !== "fail",
            `sim-verify not clean: ok=${sim.ok} error=${sim.error} ` +
            `verdict=${sim.validation?.verdict}`);
        });
      },
    },
    {
      name: "thread-highlight-anchor",
      run: async (ctx, step) => {
        await step("anchors-discover", async () => {
          const { status, body } = await ctx.api(
            "GET", `/api/jobs/${ctx.plannedJobId}/anchors`);
          assert(status === 200 && body.ok === true,
            `anchors not ok: ${status} ${JSON.stringify(body)}`);
          const pocket = (body.anchors as Obj[])
            .find((a) => a.kind === "feature" &&
              String(a.id).startsWith("pocket/"));
          assert(pocket, `no pocket anchor in ${JSON.stringify(body.anchors)}`);
          ctx.pocketAnchor = pocket.id as string;
        });
        await step("open-job", async () => {
          // Open the planned job in the panel first (the
          // highlight_e2e pattern): the panel binds threads/
          // highlights to the job host rendered on screen.
          await ctx.evalJs(`document.getElementById('tab-jobs').click()`);
          await ctx.waitFor(
            `!!document.querySelector('[data-role="open-job"][data-job-id=${JSON.stringify(ctx.plannedJobId)}]')`,
            "open-job button for planned job");
          await ctx.evalJs(
            `document.querySelector('[data-role="open-job"][data-job-id=${JSON.stringify(ctx.plannedJobId)}]').click()`);
          await ctx.waitFor(
            `!!document.querySelector('#tab-main [data-anchor-id=${JSON.stringify(ctx.pocketAnchor)}]')`,
            "pocket anchored element", BUDGETS.waitCardMs);
        });
        await step("thread-create", async () => {
          const { status, body } = await ctx.api(
            "POST", `/api/jobs/${ctx.plannedJobId}/threads`, {
              anchor_id: ctx.pocketAnchor, author: "agent",
              body: "Scenario thread: pocket floor depth checked?",
            });
          assert(status === 201 && body.ok === true,
            `thread create failed: ${status} ${JSON.stringify(body)}`);
          assert(body.thread?.anchor?.id === ctx.pocketAnchor,
            `thread anchor ${body.thread?.anchor?.id} != ${ctx.pocketAnchor}`);
          assert(body.thread?.anchor_status === "anchored",
            `thread anchor_status ${body.thread?.anchor_status} != anchored`);
        });
        await step("highlight-post", async () => {
          const { status, body } = await ctx.api(
            "POST", `/api/jobs/${ctx.plannedJobId}/highlights`, {
              anchor_id: ctx.pocketAnchor, intent: "show",
              message: "Scenario highlight: this pocket",
              author: "agent",
            });
          assert(status === 201 && body.highlight?.status === "active",
            `highlight failed: ${status} ${JSON.stringify(body)}`);
        });
        await step("panel-render", async () => {
          try {
            await ctx.waitFor(
              `(() => { const n = document.querySelector(
                  '#tab-main [data-anchor-id=${JSON.stringify(ctx.pocketAnchor)}]');
                return n && n.getAttribute('data-agent-highlight') === 'show'; })()`,
              "pocket decoration show", BUDGETS.waitCardMs);
          } catch (e) {
            const diag = await ctx.evalJs(`(() => ({
              hidden: document.hidden,
              visibility: document.visibilityState,
              anchorHost: document.querySelector(
                '#tab-main [data-anchor-host="job"]')
                ?.getAttribute('data-job-id') ?? null,
              pocketAttr: document.querySelector(
                '#tab-main [data-anchor-id=${JSON.stringify(ctx.pocketAnchor)}]')
                ?.getAttribute('data-agent-highlight') ?? null,
              highlights: document.querySelector('#agent-panel-highlights')
                ?.textContent.replace(/\\s+/g, ' ').slice(0, 300) ?? null,
            }))()`).catch((err) => `diag-error: ${(err as Error).message}`);
            throw new Error(
              `${(e as Error).message}; panel diag ${JSON.stringify(diag)}`);
          }
          await ctx.waitFor(
            `(() => { const c = document.querySelector('#agent-panel-highlights');
              return c && c.textContent.includes(${JSON.stringify(ctx.pocketAnchor)}); })()`,
            "highlight card naming pocket anchor", BUDGETS.waitCardMs);
          await ctx.waitFor(
            `document.getElementById('agent-panel').textContent
              .includes('Scenario thread: pocket floor depth checked?')`,
            "thread rendered in panel", BUDGETS.waitCardMs);
        });
      },
    },
    {
      name: "page-navigate-set-field",
      run: async (ctx, step) => {
        await step("navigate", async () => {
          const toJobs = await ctx.mcpCall(
            "pageNavigate", { tab: "jobs" });
          assert(assertCallOk(toJobs.line, "pageNavigate").state?.tab === "jobs",
            "pageNavigate jobs did not land on jobs tab");
          const toPrep = await ctx.mcpCall(
            "pageNavigate", { tab: "job-prep" });
          assert(assertCallOk(toPrep.line, "pageNavigate").state?.tab === "job-prep",
            "pageNavigate job-prep did not land on job-prep tab");
          await ctx.waitFor(
            `!!document.querySelector('[data-role="run-form"]')`,
            "run form after navigate");
        });
        await step("set-field-ask-approve", async () => {
          const material = "300x170x12";
          const { line } = await ctx.mcpCall("pageSetField", {
            control: "material", value: material, confirm: true,
          }, material);
          const body = assertCallOk(line, "pageSetField");
          assert(body.state?.fields?.material === material,
            `pageState material ${body.state?.fields?.material} != ${material}`);
          const field = await ctx.evalJs(
            `document.querySelector('[data-role="run-form"] [name="material"]')?.value ?? null`);
          assert(field === material,
            `rendered material field ${field} != ${material}`);
        });
        await step("page-state", async () => {
          const { line } = await ctx.mcpCall("pageState", {});
          const body = assertCallOk(line, "pageState");
          assert(body.state?.tab === "job-prep",
            `pageState tab ${body.state?.tab} != job-prep`);
          assert(body.state?.fields?.material === "300x170x12",
            `pageState material ${body.state?.fields?.material} != 300x170x12`);
        });
      },
    },
    {
      name: "design-edit-verify-commit",
      run: async (ctx, step) => {
        await step("edit-verify-commit", async () => {
          const hostile = ctx.opts.breakScenario === "design-edit-verify-commit";
          const program = hostile
            ? "export default function build( {\n"
            : ctx.thickerProgram;
          const { line } = await ctx.mcpCall("editDesignProgram", {
            source: ctx.source, program, confirm: true,
          }, ctx.source);
          const body = assertCallOk(line, "editDesignProgram");
          const edit = body.design_edit as Obj;
          assert(edit?.anchor_id === "part/Bottom",
            `design_edit anchor ${edit?.anchor_id} != part/Bottom`);
          assert(edit?.step_path === ctx.stepPath,
            `design_edit step_path ${edit?.step_path} != ${ctx.stepPath}`);
          assert(Math.abs(
            (edit.bbox_mm.zmax - edit.bbox_mm.zmin) - 14) < 1e-6,
            `edited thickness ${edit.bbox_mm.zmax - edit.bbox_mm.zmin} != 14`);
          assert(JSON.stringify(edit.cuttability?.layers) === JSON.stringify(
            ["DRILL_D5.00_THRU", "POCKET_D6.00", "PROFILE_THRU"]),
            `cuttability layers ${JSON.stringify(edit.cuttability?.layers)}`);
          assert(readFileSync(ctx.source, "utf-8") === ctx.thickerProgram,
            "committed program bytes != verified edit");
          assert(edit.sha256 === shaFile(ctx.source),
            "design_edit sha256 != committed program hash");
        });
      },
    },
    {
      name: "design-handoff-job-prep",
      run: async (ctx, step) => {
        const handoffJob = join(ctx.jobs, "scenario-handoff-job");
        await step("send-ask-approve", async () => {
          // Material follows the actual committed thickness:
          // 14 after a good edit, 12 when the hostile leg's
          // corrupt edit was refused and last-good preserved.
          const thickness = readFileSync(ctx.source, "utf-8")
            .includes("const THICKNESS_MM = 14;") ? 14 : 12;
          const { line } = await ctx.mcpCall("sendDesignToJobPrep", {
            source: ctx.source, out: handoffJob,
            material: `150x150x${thickness}`, confirm: true,
          }, handoffJob);
          const body = assertCallOk(line, "sendDesignToJobPrep");
          const handoff = body.design_handoff as Obj;
          assert(handoff?.job_dir === handoffJob,
            `handoff job_dir ${handoff?.job_dir} != ${handoffJob}`);
          assert(handoff?.program_revision === shaFile(ctx.source),
            "handoff program_revision != sha256(program)");
          assert(handoff?.step_sha256 === shaFile(ctx.stepPath),
            "handoff step_sha256 != sha256(exported STEP)");
          assert(handoff?.status === "current",
            `handoff status ${handoff?.status} != current`);
          const job = JSON.parse(
            readFileSync(join(handoffJob, "job.json"), "utf-8")) as Obj;
          assert(job.design_handoff?.program_revision === shaFile(ctx.source),
            "job.json provenance revision mismatch");
        });
        await step("listed-readjob", async () => {
          const jobs = await ctx.api("GET", "/api/jobs");
          const ids = (jobs.body.jobs as Obj[])
            .map((j) => j.id ?? j.job_id);
          assert(ids.includes(basename(handoffJob)),
            `handoff job not listed by /api/jobs: ${ids.join(",")}`);
          const { line } = await ctx.mcpCall(
            "readJob", { jobDir: handoffJob });
          const read = assertCallOk(line, "readJob");
          assert(read.design_handoff_status === "current",
            `readJob handoff status ${read.design_handoff_status} != current`);
          assert(read.design_handoff?.program_revision === shaFile(ctx.source),
            "readJob provenance revision mismatch");
        });
        await step("toolpaths-sim", async () => {
          const { line } = await ctx.mcpCall("toolpaths", {
            jobDir: handoffJob, confirm: true,
          }, handoffJob);
          assertCallOk(line, "toolpaths");
          const sim = simVerifyEnvelope(handoffJob) as Obj;
          assert(sim.ok === true && sim.error === null &&
            sim.validation?.verdict !== "fail",
            `handoff sim-verify not clean: ok=${sim.ok} ` +
            `error=${sim.error} verdict=${sim.validation?.verdict}`);
        });
      },
    },
    {
      name: "confirm-undo",
      run: async (ctx, step) => {
        const jobDir = join(ctx.jobs, "scenario-undo-job");
        let before = new Map<string, string>();
        let undoId = "";
        await step("guides-ask-approve", async () => {
          cpSync(ctx.benchCopy, jobDir, { recursive: true });
          rmSync(join(jobDir, "activity.jsonl"), { force: true });
          before = hashJob(jobDir);
          const { line } = await ctx.mcpCall("guides", {
            jobDir, confirm: true,
          }, jobDir);
          assertCallOk(line, "guides");
          assert(hashJob(jobDir).get("job.json") !== before.get("job.json"),
            "guides did not change job.json (nothing to undo)");
          const entries = readFileSync(join(jobDir, "activity.jsonl"), "utf-8")
            .trim().split("\n").filter(Boolean)
            .map((l) => JSON.parse(l) as Obj);
          const entry = entries.find((e) => e.tool === "guides");
          assert(entry?.approval?.decision === "approved",
            `guides approval not recorded: ${JSON.stringify(entry?.approval)}`);
          assert(typeof entry?.undo_id === "string" && entry.undo_id,
            "guides entry carries no undo_id");
          undoId = entry.undo_id as string;
        });
        await step("undo-restore", async () => {
          await ctx.waitFor(
            `!!document.querySelector('.agent-panel-undo[data-undo-id=${JSON.stringify(undoId)}]')`,
            "panel undo button", BUDGETS.waitCardMs);
          await ctx.evalJs(
            `document.querySelector('.agent-panel-undo[data-undo-id=${JSON.stringify(undoId)}] [data-action="undo"]').click()`);
          const deadline = Date.now() + BUDGETS.waitCardMs;
          for (;;) {
            try {
              assertHashesEqual(hashJob(jobDir), before, "undo restore");
              break;
            } catch (e) {
              if (Date.now() > deadline) throw e;
              await sleep(250);
            }
          }
          const repeat = await ctx.api(
            "POST", `/api/agent/undo/${undoId}`);
          assert(repeat.status === 409 &&
            repeat.body.error === "undo_already_undone",
            `repeat undo not refused by name: ${repeat.status} ` +
            `${JSON.stringify(repeat.body)}`);
        });
      },
    },
    {
      name: "bench-fixture-unchanged",
      run: async (ctx, step) => {
        await step("hash-tree", async () => {
          assertHashesEqual(
            hashTree(ctx.opts.benchJob), ctx.benchHashBefore,
            "bench fixture");
          assert(ctx.pageExceptions.length === 0,
            `page exceptions: ${ctx.pageExceptions.join(" | ")}`);
        });
      },
    },
  ];
}

async function main(argv: string[]): Promise<number> {
  const opts: SuiteOptions = {
    benchJob: join(REPO, "docs-v4", "bench", "runs", "jobs", "container"),
    benchHome: "",
    breakScenario: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--bench-job") opts.benchJob = argv[++i] ?? "";
    else if (arg === "--bench-home") opts.benchHome = argv[++i] ?? "";
    else if (arg === "--break") opts.breakScenario = argv[++i] ?? "";
    else {
      console.log(
        `agent-scenarios: SETUP FAIL agent_scenarios_arg_unknown: ${arg}`);
      return 1;
    }
  }
  if (!opts.benchHome) {
    // Bench layout: runs/jobs/<job> with libraries at
    // bench/home (three levels up); some fixtures keep
    // home two levels up. First existing candidate wins.
    const candidates = [
      join(opts.benchJob, "..", "..", "..", "home"),
      join(opts.benchJob, "..", "..", "home"),
    ];
    opts.benchHome = candidates.find((c) =>
      existsSync(join(c, "machine.json"))) ?? candidates[0]!;
  }
  if (!existsSync(join(opts.benchHome, "machine.json"))) {
    console.log(
      "agent-scenarios: SETUP FAIL agent_scenarios_bench_home_missing: " +
      `no machine.json in bench home ${opts.benchHome} ` +
      "(guides refuses placeholder libraries by name)");
    return 1;
  }
  if (opts.breakScenario !== null &&
      !(BREAKABLE as readonly string[]).includes(opts.breakScenario)) {
    console.log(
      "agent-scenarios: SETUP FAIL agent_scenarios_break_unknown: " +
      `${opts.breakScenario} (breakable: ${BREAKABLE.join(", ")})`);
    return 1;
  }
  if (!existsSync(join(opts.benchJob, "job.json")) ||
      !existsSync(join(opts.benchJob, "inputs", "input.step"))) {
    console.log(
      "agent-scenarios: SETUP FAIL agent_scenarios_bench_missing: " +
      `no bench container job at ${opts.benchJob} (copy it in read-only)`);
    return 1;
  }
  const chrome = process.env.CHROME ?? join(
    homedir(), ".cache/ms-playwright/chromium-1255/chrome-linux64/chrome");
  if (!existsSync(chrome)) {
    console.log(
      "agent-scenarios: SETUP FAIL agent_scenarios_chrome_missing: " +
      `no Chromium at ${chrome} (set CHROME)`);
    return 1;
  }

  const scratchRoot = process.env.TMPDIR ?? join(REPO, "..", "tmp-scratch");
  const scratch = join(scratchRoot, `v428agentharness-${process.pid}`);
  const home = join(scratch, "home");
  const tmp = join(scratch, "tmp");
  const jobs = join(home, "jobs");
  const port = 24000 + (process.pid % 6000);
  const debugPort = port + 10000;
  const base = `http://127.0.0.1:${port}`;
  // In-repo so the design program's bare "brepjs" import resolves.
  const work = join(REPO, `.agent-scenarios-${process.pid}`);
  const source = join(work, "container-bottom.brep.ts");
  const stepPath = join(work, "container-bottom.step");
  const benchCopy = join(jobs, "20261223-210000-scenario-bench");
  const plannedJobDir = join(jobs, "scenario-planned-job");

  let serverProc = null as ReturnType<typeof Bun.spawn> | null;
  let chromeProc: ReturnType<typeof Bun.spawn> | null = null;
  let ws: WebSocket | null = null;
  try {
    rmSync(scratch, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
    mkdirSync(home, { recursive: true });
    mkdirSync(tmp, { recursive: true });
    mkdirSync(jobs, { recursive: true });
    mkdirSync(work, { recursive: true });
    const originalProgram = readFileSync(join(
      REPO, "lib", "design", "programs", "container-bottom.brep.ts"), "utf-8");
    const thickerProgram = originalProgram.replace(
      "const THICKNESS_MM = 12;", "const THICKNESS_MM = 14;");
    assert(thickerProgram !== originalProgram,
      "container-bottom program thickness anchor moved");
    writeFileSync(source, originalProgram);

    const env = { ...process.env, MLDXF_HOME: home, TMPDIR: tmp };
    const init = Bun.spawnSync(["bun", "camwise.ts", "init"], {
      cwd: REPO, env, stdout: "pipe", stderr: "pipe",
    });
    assert(init.exitCode === 0,
      `camwise init failed:\n${init.stdout}\n${init.stderr}`);
    for (const f of ["machine.json", "clamps.json", "tools.json", "preferences.json"]) {
      const p = join(opts.benchHome, f);
      if (existsSync(p)) cpSync(p, join(home, f));
    }
    cpSync(opts.benchJob, benchCopy, {
      recursive: true,
      filter: (src) => !src.startsWith(join(opts.benchJob, "sim")),
    });
    const unreadonly = (dir: string) => {
      chmodSync(dir, 0o755);
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) unreadonly(p);
        else chmodSync(p, 0o644);
      }
    };
    unreadonly(benchCopy);
    rmSync(join(benchCopy, "activity.jsonl"), { force: true });

    // Server/chrome output goes to scratch log files, never
    // an unread pipe: the server logs every request and the
    // panel polls ~4 endpoints/2s, so a pipe buffer fills
    // mid-suite and wedges/kills the server (observed:
    // panel fetch failures + page_unavailable from the
    // thread scenario on, while earlier approvals passed).
    const startServer = async (): Promise<void> => {
      const logFd = openSync(join(scratch, "server.log"), "a");
      serverProc = Bun.spawn(
        ["bun", "run", "server/server.ts", "--port", String(port)],
        { cwd: REPO, env, stdout: logFd, stderr: logFd });
      const healthDeadline = Date.now() + BUDGETS.confirmWaitMs;
      for (;;) {
        try {
          const r = await fetch(`${base}/api/health`);
          if (r.ok) break;
        } catch { /* not up yet */ }
        assert(Date.now() <= healthDeadline,
          "agent_scenarios_server_unhealthy: /api/health never ok");
        await sleep(250);
      }
    };
    await startServer();

    chromeProc = Bun.spawn([
      chrome, "--headless=new", `--remote-debugging-port=${debugPort}`,
      "--no-sandbox", "--disable-gpu",
      // The panel poll + page heartbeat are timer-driven;
      // headless background throttling would starve them
      // mid-suite and manufacture timeouts (deterministic
      // budgets require an unthrottled page).
      "--disable-background-timer-throttling",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      `--user-data-dir=${join(scratch, "profile")}`,
      "--window-size=1280,900", "about:blank",
    ], {
      stdout: openSync(join(scratch, "chrome.log"), "a"),
      stderr: openSync(join(scratch, "chrome.log"), "a"),
    });
    let wsUrl = "";
    for (let i = 0; i < 120 && !wsUrl; i++) {
      await sleep(500);
      try {
        const list = await (await fetch(
          `http://127.0.0.1:${debugPort}/json/list`)).json() as Obj[];
        const page = list.find((t) => t.type === "page");
        if (page) wsUrl = page.webSocketDebuggerUrl as string;
      } catch { /* chrome not up yet */ }
    }
    assert(wsUrl, "agent_scenarios_chrome_no_page: no CDP page target");

    let nextId = 1;
    const pending = new Map<number, {
      resolve: (v: any) => void; reject: (e: any) => void;
    }>();
    const pageExceptions: string[] = [];
    ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws!.onopen = () => resolve();
      ws!.onerror = (e) => reject(new Error("ws error: " + JSON.stringify(e)));
    });
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data)) as Obj;
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id)!;
        pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
      if (msg.method === "Runtime.exceptionThrown") {
        const d = msg.params?.exceptionDetails;
        pageExceptions.push(
          `${d?.exception?.description ?? d?.text ?? "exception"}`);
      }
    };
    const send = (method: string, params: Obj = {}): Promise<any> =>
      new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        ws!.send(JSON.stringify({ id, method, params }));
        setTimeout(() => {
          if (pending.has(id)) {
            pending.delete(id);
            reject(new Error(`CDP timeout: ${method}`));
          }
        }, BUDGETS.waitCardMs);
      });
    const evalJs = async (expression: string): Promise<any> => {
      const r = await send("Runtime.evaluate", {
        expression, awaitPromise: true, returnByValue: true,
      });
      if (r.exceptionDetails) {
        throw new Error("page JS threw: " +
          (r.exceptionDetails.exception?.description ??
            r.exceptionDetails.text));
      }
      return r.result?.value;
    };
    const waitFor = async (
      expression: string, what: string,
      timeoutMs: number = BUDGETS.waitCardMs,
    ): Promise<any> => {
      const deadline = Date.now() + timeoutMs;
      let last: any;
      while (Date.now() < deadline) {
        last = await evalJs(expression)
          .catch((e) => `eval-error: ${(e as Error).message}`);
        if (last) return last;
        await sleep(250);
      }
      throw new Error(
        `timed out waiting for ${what} (last: ${JSON.stringify(last)})`);
    };
    await send("Runtime.enable");
    await send("Page.enable");
    await send("Page.bringToFront").catch(() => {});
    await send("Page.navigate", { url: `${base}/` });
    await waitFor(
      `document.querySelectorAll('#tab-nav [role="tab"]').length >= 5`,
      "tab nav");

    let probeSeq = 0;
    const ctx: Ctx = {
      opts, scratch, home, tmp, jobs, base, benchCopy,
      benchHashBefore: hashTree(opts.benchJob),
      work, source, stepPath, originalProgram, thickerProgram,
      plannedJobDir, plannedJobId: basename(plannedJobDir),
      pocketAnchor: "", pageExceptions, evalJs, waitFor,
      api: async (method, path, body) => {
        const res = await fetch(base + path, {
          method,
          headers: body === undefined
            ? {} : { "content-type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        return {
          status: res.status,
          body: await res.json().catch(() => ({})) as Obj,
        };
      },
      mcpCall: async (name, args, approveMarker) => {
        probeSeq += 1;
        const scriptPath = join(scratch, `mcp-${probeSeq}-${name}.json`);
        writeFileSync(scriptPath, JSON.stringify([{ name, arguments: args }]));
        const proc = Bun.spawn(
          [process.execPath, join(REPO, "scripts", "mcp-client-probe.ts"),
            "--transport", "stdio", "--script", scriptPath,
            "--timeout-ms", String(BUDGETS.probeTimeoutMs)],
          {
            cwd: REPO, stdout: "pipe", stderr: "pipe",
            env: {
              ...process.env, TMPDIR: tmp, MLDXF_HOME: home,
              CAMWISE_CONFIRM_TIMEOUT_MS: String(BUDGETS.confirmWaitMs),
            },
          },
        );
        const done = (async () => {
          const stdout = await new Response(proc.stdout).text();
          const code = await proc.exited;
          const stderr = await new Response(proc.stderr).text();
          const parsed = stdout.trim().split("\n").filter(Boolean)
            .map((l) => JSON.parse(l) as Obj);
          return { code, stderr, parsed };
        })();
        if (approveMarker !== undefined) {
          let card: Obj;
          try {
            card = await waitFor(
            `(() => { const tool = ${JSON.stringify(name)};
              const marker = ${JSON.stringify(approveMarker)};
              for (const c of document.querySelectorAll('.agent-panel-approval')) {
                if (c.textContent.includes(tool) &&
                    c.textContent.includes(marker)) {
                  return { id: c.dataset.approvalId, text: c.textContent };
                }
              }
              return null; })()`,
            `panel approval card for ${name} (${approveMarker})`,
            BUDGETS.waitCardMs);
          } catch (e) {
            const diag = await evalJs(`(() => ({
              hidden: document.hidden,
              visibility: document.visibilityState,
              cards: [...document.querySelectorAll('.agent-panel-approval')]
                .map((c) => c.textContent.replace(/\\s+/g, ' ').slice(0, 200)),
              panel: document.getElementById('agent-panel')
                ?.textContent.replace(/\\s+/g, ' ').slice(0, 300) ?? null,
            }))()`).catch((err) => `diag-error: ${(err as Error).message}`);
            proc.kill();
            throw new Error(
              `${(e as Error).message}; panel diag ${JSON.stringify(diag)}`);
          }
          await evalJs(
            `document.querySelector('.agent-panel-approval[data-approval-id="${card.id}"] [data-action="approve"]').click()`);
        }
        const { code, stderr, parsed } = await done;
        assert(code === 0,
          `MCP probe for ${name} exited ${code}: ${stderr.trim()}`);
        const toolsLine = parsed.find((l) => l.event === "tools") ?? {};
        const line = parsed.find((l) => l.tool === name) ?? {};
        return {
          tools: (toolsLine.tools ?? []) as Obj[], toolsLine, line,
        };
      },
    };

    // Cascade guard (confirmundoflake pattern): one
    // scenario's server/panel death must not fail every
    // later scenario with fetch errors. Before each
    // scenario, health-check server + panel; restart by
    // name and reload the page if either is dead.
    const ensureAlive = async (): Promise<void> => {
      let serverOk = false;
      // Retry before declaring death: under lane load a
      // healthy server can miss a short health deadline,
      // and killing it would manufacture the outage.
      for (let attempt = 0; attempt < 3 && !serverOk; attempt++) {
        try {
          const r = await fetch(`${base}/api/health`, {
            signal: AbortSignal.timeout(10000),
          });
          serverOk = r.ok;
        } catch { /* retry, then dead */ }
        if (!serverOk) await sleep(1000);
      }
      let panelOk = false;
      if (serverOk) {
        try {
          panelOk = await evalJs(
            `!!document.getElementById('agent-panel')`);
        } catch { /* dead */ }
      }
      if (serverOk && panelOk) return;
      console.log(
        `agent_scenarios_server_restarted: serverOk=${serverOk} ` +
        `panelOk=${panelOk} — restarting before scenario`);
      if (!serverOk) {
        try {
          const tail = readFileSync(join(scratch, "server.log"), "utf-8")
            .slice(-500).replace(/\s+/g, " ");
          console.log(`agent_scenarios_server_log_tail: ${tail}`);
        } catch { /* no log yet */ }
        serverProc?.kill();
        await Promise.allSettled([
          (serverProc as ReturnType<typeof Bun.spawn> | null)?.exited,
        ]);
        await startServer();
      }
      await send("Page.navigate", { url: `${base}/` });
      await waitFor(
        `document.querySelectorAll('#tab-nav [role="tab"]').length >= 5`,
        "tab nav after restart");
      await waitFor(`!!document.getElementById('agent-panel')`,
        "agent panel after restart");
    };
    const scenarios = buildScenarios().map((scenario) => ({
      ...scenario,
      run: async (c: Ctx, step: StepFn) => {
        await ensureAlive();
        await scenario.run(c, step);
      },
    }));
    const results = await runScenarios(scenarios, ctx, {
      onResult: (r) => console.log(formatScenarioResults([r])
        .split("\n")[0]),
    });
    const passed = results.filter((r) => r.ok).length;
    console.log(`agent-scenarios: ${passed}/${results.length} passed`);
    return scenarioExitCode(results);
  } catch (e) {
    console.log(
      "agent-scenarios: SETUP FAIL agent_scenarios_setup_failed: " +
      (e instanceof Error ? e.message : String(e)));
    return 1;
  } finally {
    try { ws?.close(); } catch { /* already closed */ }
    chromeProc?.kill();
    serverProc?.kill();
    await Promise.allSettled([
      chromeProc?.exited,
      (serverProc as ReturnType<typeof Bun.spawn> | null)?.exited,
    ]);
    rmSync(scratch, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2)));
}
