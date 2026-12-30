// server/agent_panel_reflect_e2e.test.ts — v429panelreflect
// hill-climb R2 majors: panel reflects agent work.
//
// R2 live session (2026-12-29, shots 03/04/07/11/18):
//   - 03/04: approving plan showed the outcome banner, but
//     clicking "Open job" was a no-op in-session (hash only,
//     byte-identical screenshot; #job= consumed only on first
//     render, no hashchange) — Job prep stayed on the empty
//     Setup form instead of loading the planned job.
//   - 18: the open Jobs detail stayed "Toolpaths ready"
//     after the agent's approved gcode landed (API Complete)
//     — nothing refreshed the open detail.
//   - 07: the deny banner named the SOURCE job ("container")
//     not the denied out job, and offered "Open job" for a
//     job that was never written.
//   - 11: the simVerify failure banner mangled its text:
//     "17 colliding moveclamp overlap(s)" (path-strip ate
//     "move/") and a hard truncation with no ellipsis
//     ("...see job.json \"validatio").
//   - Undo activity entries showed the raw undo_id UUID as
//     an argument value; anchorId values lost their prefix
//     (pocket/<layer> read as just <layer>).
//
// Contract this leg pins (M2 implements it):
//   - "Open job" navigates in-session: Job prep loads that
//     job (hashchange handled too — setting #job= in-session
//     loads the named job without a reload).
//   - An open Jobs detail (and list) refreshes status/stages
//     when an agent outcome for that job lands; undoing the
//     agent action moves it back, same session, no manual
//     refresh.
//   - The deny banner names the denied out job and offers
//     no Open-job button for an unwritten job.
//   - The undo activity entry is human (no undo_id UUID);
//     anchorId keeps its pocket/ prefix.
//   - Failure banner text is not mangled: move/clamp keeps
//     its slash, real paths read as basenames, truncation
//     ends with an ellipsis.
//
// Real server + headless Chromium + external MCP probe
// (agent_panel_outcome_e2e pattern). Bench container copied
// read-only excl. sim; absent fixture = named skip; Chrome
// missing = named failure. Scratch under TMPDIR or
// ~/workspace/tmp-scratch — never /tmp. Set
// CAMWISE_PANEL_REFLECT_SHOTS=<dir> to capture screenshots.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test server/agent_panel_reflect_e2e.test.ts
import {
  afterAll, beforeAll, describe, expect, test,
} from "bun:test";
import {
  launchChromeE2e, resolveChromePath, type ChromeE2e,
} from "./chrome-e2e";
import {
  cpSync, existsSync, mkdirSync, readFileSync, rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const REPO = join(import.meta.dir, "..");
const SCRATCH_ROOT =
  process.env.TMPDIR ?? join(REPO, "..", "tmp-scratch");
const SCRATCH = join(SCRATCH_ROOT, `v429panelreflect-e2e-${process.pid}`);
const HOME = join(SCRATCH, "home");
const TMP = join(SCRATCH, "tmp");
const JOBS = join(HOME, "jobs");
const PORT = 24000 + ((process.pid + 4000) % 7000);
const BASE = `http://127.0.0.1:${PORT}`;
const BENCH_JOB = join(REPO, "docs-v4", "bench", "runs", "jobs", "container");
const HAVE_BENCH =
  existsSync(join(BENCH_JOB, "job.json")) &&
  existsSync(join(BENCH_JOB, "inputs", "input.step"));
const SKIP = HAVE_BENCH
  ? ""
  : " (bench container fixture absent — copy it in read-only)";
const SHOTS = process.env.CAMWISE_PANEL_REFLECT_SHOTS ?? "";

const WAIT_MS = 90_000;
const TEST_TIMEOUT_MS = 300_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const UUID_RE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;

let serverProc: ReturnType<typeof Bun.spawn> | null = null;
let chrome: ChromeE2e | null = null;
let ws: WebSocket | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>();
const pageExceptions: string[] = [];

function send(method: string, params: any = {}): Promise<any> {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws!.send(JSON.stringify({ id, method, params }));
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }
    }, 30000);
  });
}

async function evalJs(expression: string): Promise<any> {
  const r = await send("Runtime.evaluate", {
    expression, awaitPromise: true, returnByValue: true,
  });
  if (r.exceptionDetails) {
    throw new Error(
      "page JS threw: " +
        (r.exceptionDetails.exception?.description ?? r.exceptionDetails.text),
    );
  }
  return r.result?.value;
}

async function waitFor(
  expression: string, what: string, timeoutMs = WAIT_MS,
): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  let last: any;
  while (Date.now() < deadline) {
    last = await evalJs(expression).catch((e) => `eval-error: ${e.message}`);
    if (last) return last;
    await sleep(200);
  }
  throw new Error(
    `timed out waiting for ${what} (last: ${JSON.stringify(last)})`);
}

async function shot(name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  const r = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(SHOTS, name), Buffer.from(r.data, "base64"));
}

function freshJob(id: string): string {
  const dir = join(JOBS, id);
  cpSync(BENCH_JOB, dir, {
    recursive: true,
    filter: (src) => !src.startsWith(join(BENCH_JOB, "sim")),
  });
  rmSync(join(dir, "activity.jsonl"), { force: true });
  rmSync(join(dir, "threads.json"), { force: true });
  return dir;
}

function spawnProbe(label: string, script: any[]) {
  const scriptPath = join(SCRATCH, `mcp-${label}.json`);
  writeFileSync(scriptPath, JSON.stringify(script));
  const proc = Bun.spawn(
    [process.execPath, join(REPO, "scripts", "mcp-client-probe.ts"),
      "--transport", "stdio", "--script", scriptPath,
      "--timeout-ms", "240000"],
    {
      cwd: REPO, stdout: "pipe", stderr: "pipe",
      env: {
        ...process.env, TMPDIR: TMP, MLDXF_HOME: HOME,
        CAMWISE_CONFIRM_TIMEOUT_MS: "120000",
      },
    },
  );
  const done = (async () => {
    const stdout = await new Response(proc.stdout).text();
    const exit = await proc.exited;
    const lines = stdout.trim().split("\n").filter(Boolean)
      .map((l) => JSON.parse(l));
    return { exit, lines };
  })();
  return { proc, done };
}

async function waitApproval(tool: string, marker: string): Promise<any> {
  return waitFor(
    `(() => { const tool = ${JSON.stringify(tool)};
      const marker = ${JSON.stringify(marker)};
      for (const c of document.querySelectorAll('.agent-panel-approval')) {
        if (c.textContent.includes(tool) && c.textContent.includes(marker)) {
          return { id: c.dataset.approvalId, text: c.textContent };
        }
      }
      return null; })()`,
    `panel approval card for ${tool} (${marker})`,
  );
}

async function decide(cardId: string, decision: string): Promise<void> {
  await evalJs(
    `document.querySelector('.agent-panel-approval[data-approval-id="${cardId}"] [data-action="${decision}"]').click()`,
  );
}

async function waitOutcome(state: string, marker: string): Promise<any> {
  return waitFor(
    `(() => { const o = document.getElementById('agent-panel-outcome');
      if (!o) return null;
      const text = o.textContent;
      return o.dataset.outcomeState === ${JSON.stringify(state)} &&
        text.includes(${JSON.stringify(marker)})
        ? { id: o.dataset.outcomeId, state: o.dataset.outcomeState,
            text,
            hasDismiss: !!o.querySelector('[data-action="dismiss-outcome"]'),
            target: o.querySelector('[data-action="open-outcome-target"]')
              ?.textContent ?? null }
        : null; })()`,
    `outcome banner state=${state} containing ${marker}`,
  );
}

/** The job Job prep currently holds, once loaded. */
async function waitJobPrepJob(jobId: string): Promise<any> {
  return waitFor(
    `(() => { const s = window.MldxfJobPrep?._state;
      return s && s.jobId === ${JSON.stringify(jobId)} && s.job
        ? { jobId: s.jobId, statusLabel: s.jobStatusLabel,
            hash: window.location.hash,
            tab: document.querySelector('#tab-nav [aria-selected="true"]')?.id }
        : null; })()`,
    `Job prep loading ${jobId} in-session`,
    30_000,
  );
}

beforeAll(async () => {
  if (!HAVE_BENCH) return;
  if (!existsSync(resolveChromePath())) {
    throw new Error(
      `agent_panel_reflect_e2e_chrome_missing: no Chromium at ${resolveChromePath()} (set CHROME)`);
  }
  rmSync(SCRATCH, { recursive: true, force: true });
  mkdirSync(HOME, { recursive: true });
  mkdirSync(TMP, { recursive: true });
  const env = { ...process.env, MLDXF_HOME: HOME, TMPDIR: TMP };
  const init = Bun.spawnSync(["bun", "camwise.ts", "init"], {
    cwd: REPO, env, stdout: "pipe", stderr: "pipe",
  });
  if (init.exitCode !== 0) {
    throw new Error(`camwise init failed:\n${init.stdout}\n${init.stderr}`);
  }
  mkdirSync(JOBS, { recursive: true });
  const benchHome = join(REPO, "docs-v4", "bench", "home");
  for (const f of ["machine.json", "clamps.json", "tools.json", "preferences.json"]) {
    if (existsSync(join(benchHome, f))) cpSync(join(benchHome, f), join(HOME, f));
  }
  serverProc = Bun.spawn(
    ["bun", "run", "server/server.ts", "--port", String(PORT)],
    { cwd: REPO, env, stdout: "pipe", stderr: "pipe" },
  );
  const deadline = Date.now() + 30000;
  for (;;) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) break;
    } catch { /* not up yet */ }
    if (Date.now() > deadline) throw new Error("server did not become healthy");
    await sleep(250);
  }
  chrome = await launchChromeE2e({
    name: "agent_panel_reflect_e2e", scratch: SCRATCH,
  });
  ws = new WebSocket(chrome.wsUrl);
  await new Promise<void>((resolve, reject) => {
    ws!.onopen = () => resolve();
    ws!.onerror = (e) => reject(new Error("ws error: " + JSON.stringify(e)));
  });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)!;
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    }
    if (msg.method === "Runtime.exceptionThrown") {
      const d = msg.params?.exceptionDetails;
      pageExceptions.push(`${d?.exception?.description ?? d?.text ?? "exception"}`);
    }
  };
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1440, height: 900, deviceScaleFactor: 1, mobile: false,
  });
  await send("Page.navigate", { url: `${BASE}/` });
  await waitFor(`!!document.getElementById('agent-panel')`, "agent panel");
}, 180000);

afterAll(async () => {
  try { ws?.close(); } catch { /* already closed */ }
  serverProc?.kill();
  await Promise.allSettled([chrome?.kill(), serverProc?.exited]);
  rmSync(SCRATCH, { recursive: true, force: true });
});

describe("panel reflects agent work (v429panelreflect)", () => {
  test.skipIf(!HAVE_BENCH)(
    `Open job after approved plan loads the job in-session; #job= hashchange loads another${SKIP}`,
    async () => {
      const outId = "20261230-020000-panelreflect-plan";
      const outDir = join(JOBS, outId);
      const run = spawnProbe("plan", [
        {
          name: "plan",
          arguments: {
            step: join(BENCH_JOB, "inputs", "input.step"),
            out: outDir, auto: true, confirm: true,
          },
        },
      ]);
      const card = await waitApproval("plan", outId);
      await decide(card.id, "approve");
      const { lines } = await run.done;
      expect(lines.find((l: any) => l.tool === "plan")?.ok).toBe(true);
      const done = await waitOutcome("done", outId);
      expect(done.target).toContain("Open job");
      await shot("01-plan-done-banner.png");
      // R2 03/04: this click changed only the hash.
      await evalJs(
        `document.querySelector('#agent-panel-outcome [data-action="open-outcome-target"]').click()`,
      );
      const loaded = await waitJobPrepJob(outId);
      expect(loaded.hash).toContain(`#job=${outId}`);
      expect(loaded.tab).toBe("tab-job-prep");
      expect(loaded.statusLabel).toMatch(/Planned/);
      const mainText = await evalJs(
        `document.getElementById('tab-main').textContent`);
      expect(mainText).not.toContain("No file chosen yet.");
      await shot("02-open-job-loaded.png");
      // Hashchange in-session (pasted link / back-forward):
      // naming another job in #job= loads it, no reload.
      const other = freshJob("20261230-020100-panelreflect-other");
      const otherId = other.split("/").pop()!;
      // The copied bench job.json names itself "container";
      // the server keys jobs by directory id.
      await evalJs(
        `window.location.hash = '#job=' + ${JSON.stringify(otherId)}`);
      const loadedOther = await waitJobPrepJob(otherId);
      expect(loadedOther.hash).toContain(`#job=${otherId}`);
      await shot("03-hashchange-loaded.png");
    },
    TEST_TIMEOUT_MS,
  );

  test.skipIf(!HAVE_BENCH)(
    "open Jobs detail refreshes on agent gcode, undo moves it back, activity human",
    async () => {
      const id = "20261230-020200-panelreflect-detail";
      const jobDir = freshJob(id);
      // Toolpaths-ready, no G-code/sim verdict yet (R2 18).
      const job = JSON.parse(readFileSync(join(jobDir, "job.json"), "utf-8"));
      job.job_id = id;
      delete job.gcode;
      delete job.sim;
      delete job.validation;
      delete job.clamp_collision;
      delete job.holder_collision;
      writeFileSync(join(jobDir, "job.json"), JSON.stringify(job, null, 2));
      await evalJs(`document.getElementById('tab-jobs').click()`);
      await waitFor(
        `!!document.querySelector('[data-role="open-job"][data-job-id="${id}"]')`,
        "jobs list row for detail job",
      );
      await evalJs(
        `document.querySelector('[data-role="open-job"][data-job-id="${id}"]').click()`,
      );
      const before = await waitFor(
        `(() => { const b = document.querySelector('#tab-main .status-badge');
          return b && b.textContent.includes('Toolpaths ready')
            ? b.textContent.trim() : null; })()`,
        "detail badge Toolpaths ready",
      );
      expect(before).toContain("not sim-verified");
      await shot("04-detail-toolpaths.png");
      const run = spawnProbe("gcode", [
        { name: "gcode", arguments: { jobDir, confirm: true } },
      ]);
      const card = await waitApproval("gcode", id);
      await decide(card.id, "approve");
      const { lines } = await run.done;
      expect(lines.find((l: any) => l.tool === "gcode")?.ok).toBe(true);
      await waitOutcome("done", id);
      // No manual refresh / reopen: the open detail follows.
      const after = await waitFor(
        `(() => { const b = document.querySelector('#tab-main .status-badge');
          return b && b.textContent.includes('Complete')
            ? b.textContent.trim() : null; })()`,
        "detail badge Complete after agent gcode",
        30_000,
      );
      expect(after).toContain("G-code verified");
      await shot("05-detail-complete.png");
      // Undo from the panel: detail moves back, and the undo
      // activity entry is human (no undo_id UUID).
      await waitFor(
        `[...document.querySelectorAll('.agent-panel-undo')]
          .some((r) => r.textContent.includes('Undo gcode'))`,
        "panel undo row for gcode",
      );
      await evalJs(
        `[...document.querySelectorAll('.agent-panel-undo')]
          .find((r) => r.textContent.includes('Undo gcode') &&
            r.textContent.includes(${JSON.stringify(id)}))
          .querySelector('[data-action="undo"]').click()`,
      );
      const reverted = await waitFor(
        `(() => { const b = document.querySelector('#tab-main .status-badge');
          return b && b.textContent.includes('Toolpaths ready')
            ? b.textContent.trim() : null; })()`,
        "detail badge back to Toolpaths after undo",
        30_000,
      );
      expect(reverted).toContain("not sim-verified");
      const undoCard = await waitFor(
        `(() => { for (const c of document.querySelectorAll('.agent-panel-card')) {
            if (/undo — done/.test(c.textContent)) return c.textContent;
          } return null; })()`,
        "undo activity card",
      );
      expect(undoCard).toContain("tool = gcode");
      expect(undoCard).not.toContain("undo_id");
      expect(undoCard).not.toMatch(UUID_RE);
      await shot("06-detail-after-undo.png");
      // Anchor activity keeps its prefix: pocket/<layer>,
      // not just <layer>.
      const thread = spawnProbe("thread", [
        {
          name: "createThread",
          arguments: {
            jobDir, anchorId: "pocket/P01_P01__POCKET_D6.00",
            body: "reflect check",
          },
        },
      ]);
      const threadLines = (await thread.done).lines;
      expect(threadLines.find((l: any) => l.tool === "createThread")?.ok)
        .toBe(true);
      const threadCard = await waitFor(
        `(() => { for (const c of document.querySelectorAll('.agent-panel-card')) {
            if (c.textContent.includes('createThread')) return c.textContent;
          } return null; })()`,
        "createThread activity card",
      );
      expect(threadCard).toContain(
        "anchorId = pocket/P01_P01__POCKET_D6.00");
    },
    TEST_TIMEOUT_MS,
  );

  test.skipIf(!HAVE_BENCH)(
    "deny banner names the denied out job, no Open job for unwritten job",
    async () => {
      const outId = "20261230-020300-panelreflect-denied";
      const outDir = join(JOBS, outId);
      const run = spawnProbe("deny-plan", [
        {
          name: "plan",
          arguments: {
            // Source step inside an existing job (R2 07 shape):
            // the banner must name the OUT job, not the source.
            step: join(JOBS, "20261230-020100-panelreflect-other",
              "inputs", "input.step"),
            out: outDir, auto: true, confirm: true,
          },
        },
      ]);
      const card = await waitApproval("plan", outId);
      await decide(card.id, "deny");
      const { lines } = await run.done;
      expect(lines.find((l: any) => l.tool === "plan")?.ok).toBe(false);
      expect(existsSync(join(outDir, "job.json"))).toBe(false);
      const denied = await waitOutcome("denied", outId);
      expect(denied.text).toContain(`Job: ${outId}`);
      expect(denied.text).not.toContain(
        "Job: 20261230-020100-panelreflect-other");
      expect(denied.target).toBeNull();
      // The server outcome record replaces the local banner;
      // it must agree (not resurrect Open job / source name).
      await sleep(5000);
      const settled = await waitOutcome("denied", outId);
      expect(settled.text).toContain(`Job: ${outId}`);
      expect(settled.target).toBeNull();
      await shot("07-deny-banner.png");
    },
    TEST_TIMEOUT_MS,
  );

  test.skipIf(!HAVE_BENCH)(
    "simVerify failure banner text unmangled, truncation ellipsized",
    async () => {
      // Seed a finished outcome record exactly as the MCP
      // side writes it (agent-approvals/<id>.outcome.json),
      // with the R2 11 message shape: move/clamp wording, a
      // real filesystem path, and length past the banner cap.
      const id = "20261230-020400-panelreflect-sim";
      const jobDir = freshJob(id);
      const message =
        `clamp collision for ${id}: simmed stock matches the ` +
        "intended geometry (4130 probes, 0 failed); " +
        "clamp_collision: tool cylinder overlaps clamp " +
        "test-tt-clamp (clamp 2 at 70, 84) at move 170 (arc, " +
        "pocket P01_P01__POCKET_D6.00, EM12.70, clearance " +
        "-4.263 mm); 17 colliding move/clamp overlap(s) — " +
        "move the clamp or re-run guides; stock validation " +
        `also failed — see ${jobDir}/job.json "validation" ` +
        "for the full verdict, and ".repeat(12) +
        "the remaining detail continues past the banner cap";
      expect(message.length).toBeGreaterThan(512);
      const approvals = join(HOME, "agent-approvals");
      mkdirSync(approvals, { recursive: true });
      const outcomeId = crypto.randomUUID();
      writeFileSync(
        join(approvals, `${outcomeId}.outcome.json`),
        JSON.stringify({
          id: outcomeId,
          tool: "simVerify",
          decision: "approved",
          outcome: "error",
          error: "clamp_collision",
          message,
          job_dir: jobDir,
          job_name: id,
          client: { name: "meroki-live-agent", version: "" },
          argument_values: [{ key: "jobDir", value: id }],
          summary: null,
          finished_at: new Date().toISOString(),
        }, null, 2),
      );
      const failed = await waitOutcome("failed", "clamp_collision");
      expect(failed.text).toContain("17 colliding move/clamp overlap(s)");
      expect(failed.text).not.toContain("moveclamp");
      expect(failed.text).toContain('see job.json "validation"');
      expect(failed.text).not.toContain(jobDir);
      expect(failed.text).toContain("…");
      expect(failed.target).toContain("Open job");
      await shot("08-simverify-fail-banner.png");
      expect(pageExceptions).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );
});
