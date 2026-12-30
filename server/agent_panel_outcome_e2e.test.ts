// server/agent_panel_outcome_e2e.test.ts — v429paneloutcome
// hill-climb R1 majors 2+3: outcome visibility + activity
// humanized.
//
// R1 live session (2026-12-29, screenshots 03/05/07/09):
// approve plan -> unchanged empty Job-prep form, no outcome
// surface; deny -> card vanishes, no record; simVerify/guides
// failure -> no error surface; design edit success -> Design
// tab unchanged. Activity cards still raw session UUID x2,
// ISO-Z timestamps, arg-name lists, undo UUID.
//
// Contract this leg pins (M2 implements it):
//   - Every confirm-tier outcome produces a visible banner
//     (#agent-panel-outcome, pinned under the approvals) with
//     a plain result: approved+done / denied (nothing
//     written) / failed with the NAMED error in plain
//     language, the tool + job name, a link/button to the
//     affected job/tab, and Dismiss. It persists across panel
//     polls until dismissed or replaced by the next outcome;
//     a dismissed outcome stays dismissed across reload.
//     Approving shows a running state immediately, replaced
//     by the done/failed outcome when the call finishes —
//     including design/page tools that write no activity log.
//   - Activity cards humanized like approval/undo cards:
//     agent (client) name, local time, argument VALUES
//     (key = value), plain approval wording; no session
//     UUID, no ISO-UTC, no arg-name list, no undo UUID in
//     the primary view (job section, session list, cards).
//   - Design tab reflects an approved agent edit without a
//     manual reload: verified status + program text update
//     in place while the tab is open.
//
// Real server + headless Chromium + external MCP probe
// (agent_confirm_undo_e2e pattern). Bench container copied
// read-only excl. sim; absent fixture = named skip; Chrome
// missing = named failure. Scratch under TMPDIR or
// ~/workspace/tmp-scratch — never /tmp. Set
// CAMWISE_PANEL_OUTCOME_SHOTS=<dir> to also capture the
// approve/deny/fail/activity/design screenshots there.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test server/agent_panel_outcome_e2e.test.ts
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
const SCRATCH = join(SCRATCH_ROOT, `v429paneloutcome-e2e-${process.pid}`);
const HOME = join(SCRATCH, "home");
const TMP = join(SCRATCH, "tmp");
const JOBS = join(HOME, "jobs");
const PORT = 24000 + ((process.pid + 3000) % 7000);
const BASE = `http://127.0.0.1:${PORT}`;
const BENCH_JOB = join(REPO, "docs-v4", "bench", "runs", "jobs", "container");
const HAVE_BENCH =
  existsSync(join(BENCH_JOB, "job.json")) &&
  existsSync(join(BENCH_JOB, "inputs", "input.step"));
const SKIP = HAVE_BENCH
  ? ""
  : " (bench container fixture absent — copy it in read-only)";
const SHOTS = process.env.CAMWISE_PANEL_OUTCOME_SHOTS ?? "";
const BOTTOM_PROGRAM = join(
  REPO, "lib", "design", "programs", "container-bottom.brep.ts");
const WORK = join(REPO, `.panel-outcome-e2e-${process.pid}`);
const SOURCE = join(WORK, "container-bottom.brep.ts");

const WAIT_MS = 60_000;
const TEST_TIMEOUT_MS = 240_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const UUID_RE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
const ISO_RE = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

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
  return dir;
}

function spawnProbe(label: string, script: any[]) {
  const scriptPath = join(SCRATCH, `mcp-${label}.json`);
  writeFileSync(scriptPath, JSON.stringify(script));
  const proc = Bun.spawn(
    [process.execPath, join(REPO, "scripts", "mcp-client-probe.ts"),
      "--transport", "stdio", "--script", scriptPath,
      "--timeout-ms", "180000"],
    {
      cwd: REPO, stdout: "pipe", stderr: "pipe",
      env: {
        ...process.env, TMPDIR: TMP, MLDXF_HOME: HOME,
        CAMWISE_CONFIRM_TIMEOUT_MS: "90000",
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

/** The outcome banner, or null. state: running|done|denied|failed. */
async function outcome(): Promise<any> {
  return evalJs(`(() => {
    const o = document.getElementById('agent-panel-outcome');
    if (!o || !o.textContent.trim()) return null;
    return {
      id: o.dataset.outcomeId || null,
      state: o.dataset.outcomeState || null,
      text: o.textContent,
      hasDismiss: !!o.querySelector('[data-action="dismiss-outcome"]'),
      target: o.querySelector('[data-action="open-outcome-target"]')
        ?.textContent ?? null,
    };
  })()`);
}

async function waitOutcome(
  state: string, marker: string,
): Promise<any> {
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

beforeAll(async () => {
  if (!HAVE_BENCH) return;
  if (!existsSync(resolveChromePath())) {
    throw new Error(
      `agent_panel_outcome_e2e_chrome_missing: no Chromium at ${resolveChromePath()} (set CHROME)`);
  }
  rmSync(SCRATCH, { recursive: true, force: true });
  rmSync(WORK, { recursive: true, force: true });
  mkdirSync(HOME, { recursive: true });
  mkdirSync(TMP, { recursive: true });
  mkdirSync(WORK, { recursive: true });
  writeFileSync(SOURCE, readFileSync(BOTTOM_PROGRAM, "utf-8"));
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
    name: "agent_panel_outcome_e2e", scratch: SCRATCH,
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
  rmSync(WORK, { recursive: true, force: true });
});

describe("panel outcome visibility + activity humanized (v429paneloutcome)", () => {
  test.skipIf(!HAVE_BENCH)(
    `approve -> running then done banner with job link; activity humanized${SKIP}`,
    async () => {
      const jobDir = freshJob("20261230-010000-paneloutcome-approve");
      const jobName = jobDir.split("/").pop()!;
      const run = spawnProbe("approve", [
        { name: "guides", arguments: { jobDir, confirm: true } },
      ]);
      const card = await waitApproval("guides", jobName);
      await decide(card.id, "approve");
      // Immediate feedback: the click itself is acknowledged.
      const running = await waitOutcome("running", "guides");
      expect(running.text).toMatch(/approved/i);
      const { lines } = await run.done;
      expect(lines.find((l: any) => l.tool === "guides")?.ok).toBe(true);
      const done = await waitOutcome("done", jobName);
      expect(done.text).toMatch(/approved/i);
      expect(done.text).toContain("guides");
      expect(done.text).toMatch(/done|finished|completed/i);
      expect(done.hasDismiss).toBe(true);
      expect(done.target).toBeTruthy();
      expect(done.text).not.toMatch(UUID_RE);
      expect(done.text).not.toMatch(ISO_RE);
      await shot("01-approve-done-outcome.png");
      // Persists across polls (not a transient toast).
      await sleep(4500);
      expect((await outcome())?.state).toBe("done");
      // Activity for this job: human values, no raw ids/dates.
      const section = await waitFor(
        `(() => { for (const s of document.querySelectorAll('.agent-panel-job')) {
            if (s.textContent.includes(${JSON.stringify(jobName)})) {
              return s.textContent;
            }
          } return null; })()`,
        "activity section for approved job",
      );
      expect(section).toContain(`jobDir = ${jobName}`);
      expect(section).toContain("camwise-mcp-client-probe");
      expect(section).toMatch(/\d{1,2}:\d{2}/); // local time
      expect(section).not.toMatch(UUID_RE);
      expect(section).not.toMatch(ISO_RE);
      expect(section).not.toContain("args:");
      expect(section).not.toContain(jobDir);
      await evalJs(
        `document.getElementById('agent-panel').scrollTop = 100000`);
      await sleep(200);
      await shot("02-activity-humanized.png");
    },
    TEST_TIMEOUT_MS,
  );

  test.skipIf(!HAVE_BENCH)(
    "deny -> denied banner replaces previous, dismiss persists across reload",
    async () => {
      const jobDir = freshJob("20261230-010100-paneloutcome-deny");
      const jobName = jobDir.split("/").pop()!;
      const run = spawnProbe("deny", [
        { name: "guides", arguments: { jobDir, confirm: true } },
      ]);
      const card = await waitApproval("guides", jobName);
      await decide(card.id, "deny");
      const { lines } = await run.done;
      expect(lines.find((l: any) => l.tool === "guides")?.ok).toBe(false);
      const denied = await waitOutcome("denied", jobName);
      expect(denied.text).toMatch(/denied/i);
      expect(denied.text).toMatch(/nothing was written/i);
      expect(denied.hasDismiss).toBe(true);
      await shot("03-deny-outcome.png");
      await evalJs(
        `document.querySelector('#agent-panel-outcome [data-action="dismiss-outcome"]').click()`,
      );
      await sleep(300);
      expect(await outcome()).toBeNull();
      await send("Page.reload");
      await waitFor(`!!document.getElementById('agent-panel')`, "panel after reload");
      await sleep(3000); // a poll or two: dismissed stays dismissed
      expect(await outcome()).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  test.skipIf(!HAVE_BENCH)(
    "approved but failed -> failed banner names the error in plain language",
    async () => {
      const jobDir = freshJob("20261230-010200-paneloutcome-fail");
      const jobName = jobDir.split("/").pop()!;
      const run = spawnProbe("fail", [
        {
          name: "plan",
          arguments: {
            step: join(SCRATCH, "no-such-part.step"),
            out: jobDir, confirm: true,
          },
        },
      ]);
      const card = await waitApproval("plan", jobName);
      await decide(card.id, "approve");
      const { lines } = await run.done;
      const call = lines.find((l: any) => l.tool === "plan");
      expect(call?.ok).toBe(false);
      const errorName = call?.structured?.error;
      expect(errorName).toBeTruthy();
      const failed = await waitOutcome("failed", jobName);
      expect(failed.text).toMatch(/failed/i);
      expect(failed.text).toContain(errorName);
      expect(failed.hasDismiss).toBe(true);
      expect(failed.target).toBeTruthy();
      await shot("04-fail-outcome.png");
    },
    TEST_TIMEOUT_MS,
  );

  test.skipIf(!HAVE_BENCH)(
    "approved agent design edit -> banner + Design tab reflects it in place",
    async () => {
      await evalJs(`document.getElementById('tab-design').click()`);
      await waitFor(
        `!!document.querySelector('[data-role="design-source"]')`,
        "design source input",
      );
      await evalJs(`(() => {
        const input = document.querySelector('[data-role="design-source"]');
        input.value = ${JSON.stringify(SOURCE)};
        document.querySelector('[data-role="design-load"]').click();
      })()`);
      const before = await waitFor(
        `(() => { const s = document.querySelector('[data-role="design-status"]');
          return s && s.textContent.includes('Verified solid')
            ? s.textContent : null; })()`,
        "design verified status",
        120000,
      );
      const original = readFileSync(SOURCE, "utf-8");
      const thicker = original.replace(
        "const THICKNESS_MM = 12;", "const THICKNESS_MM = 14;");
      expect(thicker).not.toBe(original);
      const run = spawnProbe("design-edit", [
        {
          name: "editDesignProgram",
          arguments: { source: SOURCE, program: thicker, confirm: true },
        },
      ]);
      const card = await waitApproval("editDesignProgram", "container-bottom");
      await decide(card.id, "approve");
      const { lines } = await run.done;
      expect(
        lines.find((l: any) => l.tool === "editDesignProgram")?.ok,
      ).toBe(true);
      const done = await waitOutcome("done", "editDesignProgram");
      expect(done.target).toBeTruthy();
      // No manual reload / tab switch: status + editor update.
      const after = await waitFor(
        `(() => { const s = document.querySelector('[data-role="design-status"]');
          const ed = document.querySelector('[data-role="design-program"]');
          return s && ed && s.textContent !== ${JSON.stringify(before)} &&
            ed.value.includes('THICKNESS_MM = 14')
            ? s.textContent : null; })()`,
        "design tab reflecting agent edit",
        120000,
      );
      expect(after).toContain("Verified solid");
      await shot("05-design-edit-reflected.png");
      expect(pageExceptions).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );
});
