// server/agent_confirm_undo_e2e.test.ts — V5.11b confirmation
// ladder UI+enforcement + undo (v428confirmundo) E2E leg.
//
// Verify-first on base afd20bb4 (probe, TMPDIR=tmp-scratch):
// an external MCP client calling guides with confirm:true on a
// bench-container copy completed in ~2s with NO panel involved,
// rewriting container.dxf/job.json/manifest.json/report.md;
// there is no approval surface, no approval record, and no
// undo. Ask-tier (confirm) is agent-self-confirmed today.
//
// Contract this leg pins (M2 implements it):
//   - A confirm-tier MCP call with confirm:true BLOCKS until a
//     human approves/denies in the agent panel. The MCP process
//     and the web server are separate processes; the rendezvous
//     is file-based under the shared home:
//     <MLDXF_HOME>/agent-approvals/<id>.request.json written by
//     the MCP side, <id>.decision.json written by the web
//     server on panel decision (CAMWISE_AGENT_STATE_DIR may
//     relocate the agent-state root for both sides).
//   - GET /api/agent/activity gains pending_approvals
//     [{id, tool, tier:"confirm", session_id, client, job_dir,
//     argument_keys, binding, requested_at, expires_at}] and
//     undoable [{id, tool, job_dir, session_id, created_at}].
//     Never-tier requests are never offered in the payload/panel.
//   - POST /api/agent/approvals/:id {decision, binding}:
//     approve lets the blocked call complete, deny refuses it
//     by name (confirmation_denied) with the job dir unchanged
//     (activity.jsonl excepted — the refusal is recorded).
//     Unknown id approval_not_found, wrong binding (forged /
//     different action / different session)
//     approval_binding_mismatch, already decided
//     approval_already_decided, expired approval_expired,
//     never-tier approval_tool_never_allowed. A decision file
//     whose binding does not match the request is refused by
//     the MCP side by name (confirmation_forged), fail-closed.
//     No decision within CAMWISE_CONFIRM_TIMEOUT_MS (default
//     180000) refuses by name (confirmation_timeout).
//   - Approval is recorded in activity.jsonl: the call entry
//     carries approval {request_id, decision, decided_by} and
//     undo_id. Before an approved confirm action runs, the job
//     dir is snapshotted under <MLDXF_HOME>/agent-undo/<id>/
//     (activity.jsonl excluded — append-only flight recorder).
//   - Panel Undo (POST /api/agent/undo/:id) restores the job
//     dir byte-equal to pre-action state (activity.jsonl
//     excepted; the undo itself is logged there). An
//     intervening manual edit refuses by name
//     (undo_intervening_edit, files named), never clobbered.
//     Unknown undo_not_found, repeat undo_already_undone.
//   - Never-tier: absent from tools/list and the panel, call
//     refused tool_never_allowed (existing ladder), forged
//     approval request refused approval_tool_never_allowed.
//
// E2E LEG (Brandon Dec 23): real server + headless Chromium +
// external MCP client (probe --script, stdio); Ask-tier call
// blocks, panel approve completes, deny refuses by name with
// job dir unchanged, undo restores byte-equal, Never-tier
// absent/refused. Bench container copied read-only (excl sim)
// per job; absent fixture = named skip, never a silent pass.
// Scratch under TMPDIR or ~/workspace/tmp-scratch — /tmp never.
// Chrome missing fails by name.
//
// Timeout budgets (v428confirmundoflake): named and coherent
// — WAIT_APPROVAL_MS < CONFIRM_WAIT_MS < PROBE_TIMEOUT_MS <
// TEST_TIMEOUT_MS. The flake this fixes: waitApproval matched
// the first guides card in the DOM, which after the timeout
// leg is that leg's expired card lingering until the next
// panel poll; the approve click hit the stale card, the real
// request was never decided, and with confirm wait (180s
// product default) > probe timeout > per-test timeout bun
// killed the test and its dangling server, cascading
// ECONNREFUSED into the next leg. Cards are now matched by
// this leg's job dir, budgets nest, and a beforeEach
// health-check restarts a dead server/panel by name
// (agent_confirm_undo_e2e_server_restarted) so one leg's
// death cannot cascade. Pins:
// server/agent_confirm_undo_e2e_budget.test.ts.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test server/agent_confirm_undo_e2e.test.ts
import {
  afterAll, beforeAll, beforeEach, describe, expect, test,
} from "bun:test";
import {
  launchChromeE2e, resolveChromePath, type ChromeE2e,
} from "./chrome-e2e";
import { createHash } from "node:crypto";
import {
  cpSync, existsSync, mkdirSync, readFileSync, readdirSync,
  rmSync, statSync, appendFileSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";

const REPO = join(import.meta.dir, "..");
const SCRATCH_ROOT =
  process.env.TMPDIR ?? join(REPO, "..", "tmp-scratch");
const SCRATCH = join(SCRATCH_ROOT, `v428confirmundo-e2e-${process.pid}`);
const HOME = join(SCRATCH, "home");
const TMP = join(SCRATCH, "tmp");
const JOBS = join(HOME, "jobs");
const APPROVALS = join(HOME, "agent-approvals");
const PORT = 23000 + ((process.pid + 6000) % 8000);
const BASE = `http://127.0.0.1:${PORT}`;
const BENCH_JOB =
  process.env.CAMWISE_CONFIRMUNDO_JOB_DIR ??
  join(REPO, "docs-v4", "bench", "runs", "jobs", "container");
const HAVE_BENCH =
  existsSync(join(BENCH_JOB, "job.json")) &&
  existsSync(join(BENCH_JOB, "inputs", "input.step"));
const SKIP = HAVE_BENCH
  ? ""
  : " (bench container fixture absent — copy it in read-only)";

// Coherent timeout budgets (v428confirmundoflake), nested so
// a failure surfaces by name at the innermost layer instead
// of bun killing the test and its dangling server:
//   panel card wait 60s (poll is ~2s; load margin)
//   < confirm decision wait 90s (probe env override of the
//     180s product default; card found+clicked before expiry)
//   < MCP probe request 180s (decision wait + guides handler,
//     ~0.5s unloaded on the bench container)
//   < bun per-test 240s (probe + fixture copy + assertions).
const WAIT_APPROVAL_MS = 60_000;
const CONFIRM_WAIT_MS = 90_000;
const PROBE_TIMEOUT_MS = 180_000;
const TEST_TIMEOUT_MS = 240_000;
const SETUP_TIMEOUT_MS = 180_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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

async function waitFor(expression: string, what: string, timeoutMs = WAIT_APPROVAL_MS): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  let last: any;
  while (Date.now() < deadline) {
    last = await evalJs(expression).catch((e) => `eval-error: ${e.message}`);
    if (last) return last;
    await sleep(200);
  }
  throw new Error(`timed out waiting for ${what} (last: ${JSON.stringify(last)})`);
}

/** Job-dir hashes, activity.jsonl excepted (append-only
 * flight recorder; approvals/undo are recorded there). */
function hashJob(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string, rel: string) => {
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name);
      const r = rel ? `${rel}/${name}` : name;
      if (statSync(p).isDirectory()) walk(p, r);
      else if (r !== "activity.jsonl") {
        out.set(r, createHash("sha256").update(readFileSync(p)).digest("hex"));
      }
    }
  };
  if (existsSync(root)) walk(root, "");
  return out;
}

function expectHashesEqual(a: Map<string, string>, b: Map<string, string>): void {
  expect([...a.keys()].sort()).toEqual([...b.keys()].sort());
  for (const [k, v] of a) expect(b.get(k)).toBe(v);
}

async function api(
  path: string, init?: RequestInit,
): Promise<{ status: number; body: any }> {
  const res = await fetch(BASE + path, init);
  return { status: res.status, body: await res.json().catch(() => ({})) };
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

interface ProbeRun {
  proc: ReturnType<typeof Bun.spawn>;
  done: Promise<{ exit: number; lines: any[] }>;
  exited: () => boolean;
}

/** External MCP client process (probe --script, stdio). Not
 * awaited by the caller when the call must block on panel. */
function spawnProbe(
  label: string, script: any[], env: Record<string, string> = {},
): ProbeRun {
  const scriptPath = join(SCRATCH, `mcp-${label}.json`);
  writeFileSync(scriptPath, JSON.stringify(script));
  const proc = Bun.spawn(
    [process.execPath, join(REPO, "scripts", "mcp-client-probe.ts"),
      "--transport", "stdio", "--script", scriptPath,
      "--timeout-ms", String(PROBE_TIMEOUT_MS)],
    {
      cwd: REPO, stdout: "pipe", stderr: "pipe",
      env: {
        ...process.env, TMPDIR: TMP, MLDXF_HOME: HOME,
        CAMWISE_CONFIRM_TIMEOUT_MS: String(CONFIRM_WAIT_MS),
        ...env,
      },
    },
  );
  let isExited = false;
  const done = (async () => {
    const stdout = await new Response(proc.stdout).text();
    const exit = await proc.exited;
    isExited = true;
    const lines = stdout.trim().split("\n").filter(Boolean)
      .map((l) => JSON.parse(l));
    return { exit, lines };
  })();
  return { proc, done, exited: () => isExited };
}

const approvalCard = () =>
  evalJs(`(() => { const c = document.querySelector('.agent-panel-approval');
    return c ? { id: c.dataset.approvalId, text: c.textContent } : null; })()`);

async function waitApproval(tool: string, jobDir: string): Promise<any> {
  // Match THIS leg's card by job NAME (v429approvalcards:
  // cards show the job name + argument values, never the full
  // path): a previous leg's expired/decided card can linger
  // in the DOM until the next panel poll, and clicking it
  // approves nothing (v428confirmundoflake).
  const jobName = jobDir.split("/").pop()!;
  return waitFor(
    `(() => { const tool = ${JSON.stringify(tool)};
      const jobName = ${JSON.stringify(jobName)};
      for (const c of document.querySelectorAll('.agent-panel-approval')) {
        if (c.textContent.includes(tool) && c.textContent.includes(jobName)) {
          return { id: c.dataset.approvalId, text: c.textContent };
        }
      }
      return null; })()`,
    `panel approval card for ${tool} on ${jobDir}`,
  );
}

function activityEntries(jobDir: string): any[] {
  const p = join(jobDir, "activity.jsonl");
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf-8").trim().split("\n").filter(Boolean)
    .map((l) => JSON.parse(l));
}

const serverEnv = () => ({ ...process.env, MLDXF_HOME: HOME, TMPDIR: TMP });

let startCount = 0;
async function startServerAndPanel(): Promise<void> {
  startCount += 1;
  serverProc = Bun.spawn(
    ["bun", "run", "server/server.ts", "--port", String(PORT)],
    { cwd: REPO, env: serverEnv(), stdout: "pipe", stderr: "pipe" },
  );
  const deadline = Date.now() + CONFIRM_WAIT_MS;
  for (;;) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) break;
    } catch { /* not up yet */ }
    if (Date.now() > deadline) {
      throw new Error("agent_confirm_undo_e2e_server_unhealthy: /api/health never ok");
    }
    await sleep(250);
  }

  chrome = await launchChromeE2e({
    name: "agent_confirm_undo_e2e", scratch: SCRATCH,
    profileDir: join(SCRATCH, `profile-${startCount}`),
  });
  const wsUrl = chrome.wsUrl;
  ws = new WebSocket(wsUrl);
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
  await send("Page.navigate", { url: `${BASE}/` });
  await waitFor(`!!document.getElementById('agent-panel')`, "agent panel");
}

async function ensureServerAlive(): Promise<void> {
  if (!HAVE_BENCH) return;
  let serverOk = false;
  try {
    const r = await fetch(`${BASE}/api/health`, {
      signal: AbortSignal.timeout(5000),
    });
    serverOk = r.ok;
  } catch { /* dead */ }
  let panelOk = false;
  if (serverOk) {
    try {
      panelOk = await evalJs(`!!document.getElementById('agent-panel')`);
    } catch { /* dead */ }
  }
  if (serverOk && panelOk) return;
  console.log(
    `agent_confirm_undo_e2e_server_restarted: serverOk=${serverOk} ` +
    `panelOk=${panelOk} — restarting server+panel before leg`,
  );
  try { ws?.close(); } catch { /* already closed */ }
  serverProc?.kill();
  await Promise.allSettled([chrome?.kill(), serverProc?.exited]);
  pending.clear();
  await startServerAndPanel();
}

beforeAll(async () => {
  if (!HAVE_BENCH) return;
  if (!existsSync(resolveChromePath())) {
    throw new Error(`agent_confirm_undo_e2e_chrome_missing: no Chromium at ${resolveChromePath()} (set CHROME)`);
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
  // Bench-home libraries (real t-track/clamps fixture): a fresh
  // init home refuses guides by name (t_track_placeholder),
  // which is not the leg under test.
  const benchHome = join(REPO, "docs-v4", "bench", "home");
  for (const f of ["machine.json", "clamps.json", "tools.json", "preferences.json"]) {
    if (existsSync(join(benchHome, f))) {
      cpSync(join(benchHome, f), join(HOME, f));
    }
  }

  await startServerAndPanel();
}, SETUP_TIMEOUT_MS);

// Cascade guard (v428confirmundoflake): one leg's death must
// not fail the next leg with ECONNREFUSED. Before each leg,
// health-check the server and panel; if either is dead,
// restart both by name and reopen the panel.
beforeEach(async () => {
  await ensureServerAlive();
}, SETUP_TIMEOUT_MS);

afterAll(async () => {
  try { ws?.close(); } catch { /* already closed */ }
  serverProc?.kill();
  await Promise.allSettled([chrome?.kill(), serverProc?.exited]);
  rmSync(SCRATCH, { recursive: true, force: true });
});

describe("confirmation ladder UI+enforcement, undo (V5.11b)", () => {
  test.skipIf(!HAVE_BENCH)(
    `Ask-tier blocks, panel approve completes, approval logged, undo byte-equal${SKIP}`,
    async () => {
      const jobDir = freshJob("20261223-160000-confirmundo-approve");
      const before = hashJob(jobDir);
      const run = spawnProbe("approve", [
        { name: "guides", arguments: { jobDir, confirm: true } },
      ]);
      const card = await waitApproval("guides", jobDir);
      expect(card.id).toBeTruthy();
      expect(card.text).toContain("confirm");
      // Human card (v429approvalcards): job name + argument
      // values + local-time expiry; no session UUID, no full
      // path, no arg-names-only list, no ISO-UTC expiry.
      const jobName = jobDir.split("/").pop()!;
      expect(card.text).toContain(jobName);
      expect(card.text).toContain(`jobDir = ${jobName}`);
      expect(card.text).not.toContain(jobDir);
      expect(card.text).not.toMatch(
        /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
      expect(card.text).not.toContain("args:");
      expect(card.text).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
      expect(card.text).toMatch(/expires \d{1,2}:\d{2}/);
      // Pinned at the top of the panel, above highlights/
      // threads/undo/activity, in view (v429approvalcards).
      const placement = await evalJs(`(() => {
        const c = document.querySelector(
          '.agent-panel-approval[data-approval-id="${card.id}"]');
        const sec = document.getElementById('agent-panel-approvals');
        const hi = document.getElementById('agent-panel-highlights');
        if (!c || !sec || !hi) return null;
        const r = c.getBoundingClientRect();
        return {
          inApprovals: sec.contains(c),
          beforeHighlights: !!(sec.compareDocumentPosition(hi) &
            Node.DOCUMENT_POSITION_FOLLOWING),
          top: r.top, bottom: r.bottom, vh: window.innerHeight,
        };
      })()`);
      expect(placement?.inApprovals).toBe(true);
      expect(placement?.beforeHighlights).toBe(true);
      expect(placement?.top).toBeGreaterThanOrEqual(0);
      expect(placement?.bottom).toBeLessThanOrEqual(placement?.vh);
      // Blocked: client still running, job untouched.
      await sleep(600);
      expect(run.exited()).toBe(false);
      expectHashesEqual(hashJob(jobDir), before);
      const { body } = await api("/api/agent/activity");
      const pendingApproval = (body.pending_approvals ?? [])
        .find((a: any) => a.id === card.id);
      expect(pendingApproval?.tool).toBe("guides");
      expect(pendingApproval?.tier).toBe("confirm");
      expect(pendingApproval?.binding).toBeTruthy();
      expect(pendingApproval?.session_id).toBeTruthy();
      expect(pendingApproval?.job_name).toBe(jobName);
      expect(pendingApproval?.argument_values).toContainEqual(
        { key: "jobDir", value: jobName });

      await evalJs(
        `document.querySelector('.agent-panel-approval[data-approval-id="${card.id}"] [data-action="approve"]').click()`,
      );
      const { exit, lines } = await run.done;
      expect(exit).toBe(0);
      const call = lines.find((l: any) => l.tool === "guides");
      expect(call?.ok).toBe(true);
      const after = hashJob(jobDir);
      expect(after.get("job.json")).not.toBe(before.get("job.json"));

      const entries = activityEntries(jobDir);
      const entry = entries.find((e: any) => e.tool === "guides");
      expect(entry?.outcome).toBe("ok");
      expect(entry?.approval?.decision).toBe("approved");
      expect(entry?.approval?.request_id).toBe(card.id);
      expect(entry?.undo_id).toBeTruthy();

      // Undo from the panel restores byte-equal (excl log).
      await waitFor(
        `!!document.querySelector('.agent-panel-undo[data-undo-id="${entry.undo_id}"]')`,
        "panel undo button",
      );
      // Undo row is human too: job name + local time, no
      // full path / ISO-UTC (v429approvalcards).
      const undoText = await evalJs(
        `document.querySelector('.agent-panel-undo[data-undo-id="${entry.undo_id}"]').textContent`);
      expect(undoText).toContain(jobName);
      expect(undoText).not.toContain(jobDir);
      expect(undoText).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
      await evalJs(
        `document.querySelector('.agent-panel-undo[data-undo-id="${entry.undo_id}"] [data-action="undo"]').click()`,
      );
      const undoDeadline = Date.now() + WAIT_APPROVAL_MS;
      for (;;) {
        try {
          expectHashesEqual(hashJob(jobDir), before);
          break;
        } catch (e) {
          if (Date.now() > undoDeadline) throw e;
          await sleep(250);
        }
      }
      const undoEntry = activityEntries(jobDir)
        .find((e: any) => e.tool === "undo");
      expect(undoEntry?.outcome).toBe("ok");
      // Repeat undo refused by name.
      const repeat = await api(`/api/agent/undo/${entry.undo_id}`, {
        method: "POST",
      });
      expect(repeat.status).toBe(409);
      expect(repeat.body.error).toBe("undo_already_undone");
    },
    TEST_TIMEOUT_MS,
  );

  test.skipIf(!HAVE_BENCH)(
    "panel deny refuses by name, job dir unchanged, refusal logged",
    async () => {
      const jobDir = freshJob("20261223-160100-confirmundo-deny");
      const before = hashJob(jobDir);
      const run = spawnProbe("deny", [
        { name: "guides", arguments: { jobDir, confirm: true } },
      ]);
      const card = await waitApproval("guides", jobDir);
      await evalJs(
        `document.querySelector('.agent-panel-approval[data-approval-id="${card.id}"] [data-action="deny"]').click()`,
      );
      const { exit, lines } = await run.done;
      expect(exit).toBe(0);
      const call = lines.find((l: any) => l.tool === "guides");
      expect(call?.ok).toBe(false);
      expect(call?.structured?.error).toBe("confirmation_denied");
      expectHashesEqual(hashJob(jobDir), before);
      const entry = activityEntries(jobDir)
        .find((e: any) => e.tool === "guides");
      expect(entry?.outcome).toBe("refused");
      expect(entry?.error).toBe("confirmation_denied");
      expect(entry?.approval?.decision).toBe("denied");
    },
    TEST_TIMEOUT_MS,
  );

  test.skipIf(!HAVE_BENCH)(
    "hostile: forged binding refused, unknown id refused, forged decision file fail-closed",
    async () => {
      const jobDir = freshJob("20261223-160200-confirmundo-forged");
      const before = hashJob(jobDir);
      const run = spawnProbe("forged", [
        { name: "guides", arguments: { jobDir, confirm: true } },
      ]);
      const card = await waitApproval("guides", jobDir);
      const unknown = await api("/api/agent/approvals/no-such-id", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decision: "approve", binding: "x" }),
      });
      expect(unknown.status).toBe(404);
      expect(unknown.body.error).toBe("approval_not_found");
      // Binding for a different action/session does not approve.
      const forged = await api(`/api/agent/approvals/${card.id}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          decision: "approve", binding: "forged-binding-other-action",
        }),
      });
      expect(forged.status).toBe(403);
      expect(forged.body.error).toBe("approval_binding_mismatch");
      await sleep(400);
      expect(run.exited()).toBe(false);
      expectHashesEqual(hashJob(jobDir), before);
      // A decision file planted directly (bypassing the panel
      // endpoint) with a mismatched binding is refused by the
      // MCP side by name, never executed.
      mkdirSync(APPROVALS, { recursive: true });
      writeFileSync(
        join(APPROVALS, `${card.id}.decision.json`),
        JSON.stringify({
          id: card.id, decision: "approve",
          binding: "forged-binding-other-session",
          tool: "gcode", session_id: "someone-else",
        }) + "\n",
      );
      const { lines } = await run.done;
      const call = lines.find((l: any) => l.tool === "guides");
      expect(call?.ok).toBe(false);
      expect(call?.structured?.error).toBe("confirmation_forged");
      expectHashesEqual(hashJob(jobDir), before);
    },
    TEST_TIMEOUT_MS,
  );

  test.skipIf(!HAVE_BENCH)(
    "timeout refuses by name, job dir unchanged",
    async () => {
      const jobDir = freshJob("20261223-160300-confirmundo-timeout");
      const before = hashJob(jobDir);
      const run = spawnProbe("timeout", [
        { name: "guides", arguments: { jobDir, confirm: true } },
      ], { CAMWISE_CONFIRM_TIMEOUT_MS: "1500" });
      const { lines } = await run.done;
      const call = lines.find((l: any) => l.tool === "guides");
      expect(call?.ok).toBe(false);
      expect(call?.structured?.error).toBe("confirmation_timeout");
      expectHashesEqual(hashJob(jobDir), before);
      const entry = activityEntries(jobDir)
        .find((e: any) => e.tool === "guides");
      expect(entry?.error).toBe("confirmation_timeout");
    },
    TEST_TIMEOUT_MS,
  );

  test.skipIf(!HAVE_BENCH)(
    "undo with intervening manual edit named, not clobbered",
    async () => {
      const jobDir = freshJob("20261223-160400-confirmundo-intervening");
      const run = spawnProbe("intervening", [
        { name: "guides", arguments: { jobDir, confirm: true } },
      ]);
      const card = await waitApproval("guides", jobDir);
      await evalJs(
        `document.querySelector('.agent-panel-approval[data-approval-id="${card.id}"] [data-action="approve"]').click()`,
      );
      const { lines } = await run.done;
      expect(lines.find((l: any) => l.tool === "guides")?.ok).toBe(true);
      const entry = activityEntries(jobDir)
        .find((e: any) => e.tool === "guides");
      expect(entry?.undo_id).toBeTruthy();
      const postJobJson = readFileSync(join(jobDir, "job.json"), "utf-8");
      appendFileSync(join(jobDir, "report.md"), "\nmanual edit\n");
      const res = await api(`/api/agent/undo/${entry.undo_id}`, {
        method: "POST",
      });
      expect(res.status).toBe(409);
      expect(res.body.error).toBe("undo_intervening_edit");
      expect(JSON.stringify(res.body)).toContain("report.md");
      // Nothing clobbered: manual edit and post-action state stay.
      expect(readFileSync(join(jobDir, "report.md"), "utf-8"))
        .toContain("manual edit");
      expect(readFileSync(join(jobDir, "job.json"), "utf-8")).toBe(postJobJson);
      const unknown = await api("/api/agent/undo/no-such-undo", {
        method: "POST",
      });
      expect(unknown.status).toBe(404);
      expect(unknown.body.error).toBe("undo_not_found");
    },
    TEST_TIMEOUT_MS,
  );

  test.skipIf(!HAVE_BENCH)(
    "Never-tier absent from tools/list and panel, refused via MCP and forged approval",
    async () => {
      const jobDir = freshJob("20261223-160500-confirmundo-never");
      const run = spawnProbe("never", [
        { name: "serve", arguments: { confirm: true } },
        { name: "readJob", arguments: { jobDir } },
      ]);
      const { lines } = await run.done;
      const toolsLine = lines.find((l: any) => l.event === "tools");
      const names = (toolsLine?.tools ?? []).map((t: any) => t.name);
      for (const never of ["serve", "init", "build-view3d"]) {
        expect(names).not.toContain(never);
      }
      const serve = lines.find((l: any) => l.tool === "serve");
      expect(serve?.ok).toBe(false);
      expect(serve?.structured?.error).toBe("tool_never_allowed");
      // Forged approval request for a never-tier tool: never
      // offered in payload/panel, decision refused by name.
      mkdirSync(APPROVALS, { recursive: true });
      writeFileSync(
        join(APPROVALS, "forged-never.request.json"),
        JSON.stringify({
          id: "forged-never", tool: "serve", tier: "never",
          session_id: "forged-session",
          client: { name: "forged", version: "0" },
          job_dir: jobDir, argument_keys: ["confirm"],
          binding: "forged-binding",
          requested_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + 60000).toISOString(),
        }) + "\n",
      );
      const { body } = await api("/api/agent/activity");
      expect((body.pending_approvals ?? [])
        .some((a: any) => a.id === "forged-never")).toBe(false);
      const res = await api("/api/agent/approvals/forged-never", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decision: "approve", binding: "forged-binding" }),
      });
      expect(res.status).toBe(403);
      expect(res.body.error).toBe("approval_tool_never_allowed");
      rmSync(join(APPROVALS, "forged-never.request.json"), { force: true });
      await sleep(2500); // one panel poll
      const panel = await evalJs(
        `document.getElementById('agent-panel').textContent`,
      );
      expect(panel).not.toContain("forged-never");
      expect(await approvalCard()).toBeNull();
      expect(pageExceptions).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );
});
