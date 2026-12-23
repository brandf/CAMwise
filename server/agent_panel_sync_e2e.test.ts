// server/agent_panel_sync_e2e.test.ts — V5.3b panel sync
// (v428panelsync) E2E leg.
//
// Verify-first on base a0f8a737: the dock shell (v428paneldock)
// renders session summaries on mount + manual refresh only —
// agent work appended to <jobDir>/activity.jsonl after mount
// never appears without a click/reload, and individual calls
// render as one summary line, not conversation / tool-result
// fact cards. Brandon cannot watch agent work land where the
// job lives.
//
// Contract this leg pins (M2 implements it):
//   - GET /api/agent/activity stays read-only and each job gains
//     `recent`: normalized entries (cap 50, chronological,
//     `recent_truncated` named when capped) plus
//     `corrupt_line_numbers` (cap 20). Normalized entry:
//     {seq, ts, session_id, client{name,version},
//     kind:"tool_result"|"prose", tool, tier, outcome, error,
//     duration_ms, message, argument_keys} — hostile strings
//     sanitized (control chars stripped, lengths capped),
//     missing client/session named "unknown", raw `arguments`
//     never shipped (keys only, capped). A log entry whose tool
//     is "message"/"prose" (or empty with a message) is prose;
//     every other entry is a tool-result fact. Corrupt lines
//     stay named activity_log_corrupt, never a crash.
//   - Panel polls the endpoint ~every 2s (in-flight guard,
//     paused while the document is hidden, immediate re-sync on
//     becoming visible): a card appears with NO reload and NO
//     refresh click. Reload re-syncs from job-dir truth to a
//     byte-identical panel text (deterministic re-render;
//     unchanged payload does not churn the DOM).
//   - Prose cards and tool-result fact cards are distinct
//     (class + data-kind + data-seq), rendered textContent-only:
//     hostile markup in the log is literal text, never elements.
//   - A job that vanishes after being seen renders named
//     agent_job_gone (not a silent disappearance); a failed poll
//     after a successful sync keeps the last render and names
//     agent_activity_unavailable as stale, never wipes to empty.
//   - Zero panel job writes: the jobs tree is byte-unchanged
//     except activity.jsonl, which only the MCP call itself
//     (and this test's hostile appends) wrote.
//
// E2E LEG (Brandon Dec 23): real server + real headless
// Chromium; bench container job copied read-only (excl sim)
// into the scratch home; an external MCP client (probe --script,
// stdio) calls readJob on it; the panel card updates without
// reload; reload re-syncs identical. Bench fixture read-only:
// CAMWISE_PANEL_SYNC_JOB_DIR when set, else the in-tree bench
// container; absent fixture = named skip, never a silent pass.
// Scratch under TMPDIR env or ~/workspace/tmp-scratch — /tmp
// never. Chrome missing fails by name, never a silent skip.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test server/agent_panel_sync_e2e.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  cpSync, existsSync, mkdirSync, readFileSync, readdirSync,
  rmSync, statSync, appendFileSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const REPO = join(import.meta.dir, "..");
const SCRATCH_ROOT =
  process.env.TMPDIR ?? join(REPO, "..", "tmp-scratch");
const SCRATCH = join(SCRATCH_ROOT, `v428panelsync-e2e-${process.pid}`);
const HOME = join(SCRATCH, "home");
const TMP = join(SCRATCH, "tmp");
const JOBS = join(HOME, "jobs");
const PORT = 21000 + ((process.pid + 4000) % 9000);
const DEBUG_PORT = PORT + 10000;
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME =
  process.env.CHROME ??
  join(homedir(), ".cache/ms-playwright/chromium-1255/chrome-linux64/chrome");
const BENCH_JOB =
  process.env.CAMWISE_PANEL_SYNC_JOB_DIR ??
  join(REPO, "docs-v4", "bench", "runs", "jobs", "container");
const HAVE_BENCH =
  existsSync(join(BENCH_JOB, "job.json")) &&
  existsSync(join(BENCH_JOB, "inputs", "input.step"));
const SKIP = HAVE_BENCH
  ? ""
  : " (bench container fixture absent — copy it in read-only)";
const JOB_ID = "20261223-150000-panelsync-container";
const CAP_JOB_ID = "20261223-151000-panelsync-cap";
const HOSTILE = `<img src=x onerror="window.__pwned=1">`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let serverProc: ReturnType<typeof Bun.spawn> | null = null;
let chromeProc: ReturnType<typeof Bun.spawn> | null = null;
let ws: WebSocket | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>();
const pageExceptions: string[] = [];
let hashesBeforeMcp = new Map<string, string>();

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

async function waitFor(expression: string, what: string, timeoutMs = 12000): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  let last: any;
  while (Date.now() < deadline) {
    last = await evalJs(expression).catch((e) => `eval-error: ${e.message}`);
    if (last) return last;
    await sleep(200);
  }
  throw new Error(`timed out waiting for ${what} (last: ${JSON.stringify(last)})`);
}

function hashTree(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string, rel: string) => {
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name);
      const r = rel ? `${rel}/${name}` : name;
      if (statSync(p).isDirectory()) walk(p, r);
      else out.set(r, createHash("sha256").update(readFileSync(p)).digest("hex"));
    }
  };
  if (existsSync(root)) walk(root, "");
  return out;
}

async function getJson(path: string): Promise<{ status: number; body: any }> {
  const res = await fetch(BASE + path);
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

const panelText = () =>
  evalJs(`document.getElementById('agent-panel-body').textContent`);

beforeAll(async () => {
  if (!HAVE_BENCH) return;
  if (!existsSync(CHROME)) {
    throw new Error(`agent_panel_sync_e2e_chrome_missing: no Chromium at ${CHROME} (set CHROME)`);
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
  // Bench container copied read-only (excl sim) into the home.
  cpSync(BENCH_JOB, join(JOBS, JOB_ID), {
    recursive: true,
    filter: (src) => !src.startsWith(join(BENCH_JOB, "sim")),
  });
  rmSync(join(JOBS, JOB_ID, "activity.jsonl"), { force: true });
  hashesBeforeMcp = hashTree(JOBS);

  serverProc = Bun.spawn(["bun", "run", "server/server.ts", "--port", String(PORT)], {
    cwd: REPO, env, stdout: "pipe", stderr: "pipe",
  });
  const deadline = Date.now() + 30000;
  for (;;) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) break;
    } catch { /* not up yet */ }
    if (Date.now() > deadline) throw new Error("server did not become healthy");
    await sleep(250);
  }

  chromeProc = Bun.spawn([
    CHROME, "--headless=new", `--remote-debugging-port=${DEBUG_PORT}`,
    "--no-sandbox", "--disable-gpu", `--user-data-dir=${join(SCRATCH, "profile")}`,
    "--window-size=1280,900", "about:blank",
  ], { stdout: "pipe", stderr: "pipe" });
  let wsUrl = "";
  for (let i = 0; i < 30 && !wsUrl; i++) {
    await sleep(500);
    try {
      const list = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json();
      const page = (list as any[]).find((t: any) => t.type === "page");
      if (page) wsUrl = page.webSocketDebuggerUrl;
    } catch { /* chrome not up yet */ }
  }
  if (!wsUrl) throw new Error("chrome did not expose a page target");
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
  await waitFor(
    `document.getElementById('agent-panel').textContent.includes('No agent activity yet')`,
    "panel empty state",
  );
}, 90000);

afterAll(async () => {
  try { ws?.close(); } catch { /* already closed */ }
  chromeProc?.kill();
  serverProc?.kill();
  await Promise.allSettled([chromeProc?.exited, serverProc?.exited]);
  rmSync(SCRATCH, { recursive: true, force: true });
});

describe("agent panel sync (V5.3b)", () => {
  test.skipIf(!HAVE_BENCH)(
    `MCP readJob card appears via polling, no reload, no refresh click${SKIP}`,
    async () => {
      const jobDir = join(JOBS, JOB_ID);
      const scriptPath = join(SCRATCH, "mcp-script.json");
      writeFileSync(scriptPath, JSON.stringify([
        { name: "readJob", arguments: { jobDir } },
      ]));
      const proc = Bun.spawn(
        [process.execPath, join(REPO, "scripts", "mcp-client-probe.ts"),
          "--transport", "stdio", "--script", scriptPath, "--timeout-ms", "120000"],
        {
          cwd: REPO, stdout: "pipe", stderr: "pipe",
          env: { ...process.env, TMPDIR: TMP, MLDXF_HOME: HOME },
        },
      );
      const stdout = await new Response(proc.stdout).text();
      expect(await proc.exited).toBe(0);
      const lines = stdout.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
      const call = lines.find((l: any) => l.tool === "readJob");
      expect(call?.ok).toBe(true);
      expect(existsSync(join(jobDir, "activity.jsonl"))).toBe(true);

      // No reload, no refresh click: polling must surface it.
      const card = await waitFor(
        `(() => { const c = document.querySelector(
            '.agent-panel-card[data-kind="tool_result"]');
          return c ? { seq: c.dataset.seq, text: c.textContent,
            cls: c.className } : null; })()`,
        "readJob tool-result card via polling",
      );
      expect(card.seq).toBe("1");
      expect(card.text).toContain("readJob");
      expect(card.text).toContain("ok");

      const { status, body } = await getJson("/api/agent/activity");
      expect(status).toBe(200);
      const job = body.jobs.find((j: any) => j.id === JOB_ID);
      expect(job).toBeTruthy();
      expect(job.recent).toHaveLength(1);
      expect(job.recent[0].kind).toBe("tool_result");
      expect(job.recent[0].tool).toBe("readJob");
      expect(job.recent[0].outcome).toBe("ok");
      expect(job.recent[0].argument_keys).toContain("jobDir");
      expect("arguments" in job.recent[0]).toBe(false);
      expect(job.recent_truncated).toBe(false);
      expect(job.corrupt_line_numbers).toEqual([]);
    },
    60000,
  );

  test.skipIf(!HAVE_BENCH)("reload re-syncs to identical panel text", async () => {
    const before: string = await panelText();
    expect(before).toContain("readJob");
    await send("Page.reload");
    await waitFor(
      `!!document.querySelector('.agent-panel-card[data-kind="tool_result"]')`,
      "card after reload",
    );
    await sleep(300);
    expect(await panelText()).toBe(before);
  }, 60000);

  test.skipIf(!HAVE_BENCH)(
    "hostile log: prose literal, corrupt named, fields sanitized",
    async () => {
      const jobDir = join(JOBS, JOB_ID);
      const lines = [
        "{corrupt line",
        JSON.stringify({
          v: 1, seq: 3, ts: "2026-12-23T15:03:00.000Z",
          session_id: "sess-hostile",
          client: { name: HOSTILE, version: "1" },
          tool: "message", tier: null, outcome: "ok", error: null,
          duration_ms: 0, arguments: {},
          message: `plan looks good ${HOSTILE}`,
        }),
        // Missing client/session, huge tool, control chars,
        // hostile argument values that must never ship raw.
        JSON.stringify({
          v: 1, seq: 4, ts: "2026-12-23T15:04:00.000Z",
          tool: `evil\u0000tool${"x".repeat(500)}`,
          tier: "bogus", outcome: "error", error: HOSTILE,
          duration_ms: -5,
          arguments: { payload: HOSTILE.repeat(50) },
        }),
      ];
      appendFileSync(join(jobDir, "activity.jsonl"), lines.join("\n") + "\n");

      const prose = await waitFor(
        `(() => { const c = document.querySelector(
            '.agent-panel-card[data-kind="prose"]');
          return c ? { text: c.textContent, seq: c.dataset.seq } : null; })()`,
        "prose card via polling",
      );
      expect(prose.seq).toBe("3");
      expect(prose.text).toContain("plan looks good");
      expect(prose.text).toContain(HOSTILE); // literal text
      const injected = await evalJs(`(() => ({
        imgs: document.querySelectorAll('#agent-panel img').length,
        scripts: document.querySelectorAll('#agent-panel script').length,
        pwned: typeof window.__pwned,
        text: document.getElementById('agent-panel').textContent,
      }))()`);
      expect(injected.imgs).toBe(0);
      expect(injected.scripts).toBe(0);
      expect(injected.pwned).toBe("undefined");
      expect(injected.text).toContain("activity_log_corrupt");

      const { body } = await getJson("/api/agent/activity");
      const job = body.jobs.find((j: any) => j.id === JOB_ID);
      expect(job.activity.error).toBe("activity_log_corrupt");
      expect(job.corrupt_line_numbers).toEqual([2]);
      const evil = job.recent.find((e: any) => e.seq === 4);
      expect(evil.session_id).toBe("unknown");
      expect(evil.client).toEqual({ name: "unknown", version: "" });
      expect(evil.tier).toBeNull();
      expect(evil.duration_ms).toBe(0);
      expect(evil.tool.length).toBeLessThanOrEqual(128);
      expect(evil.tool).not.toContain("\u0000");
      expect(evil.argument_keys).toEqual(["payload"]);
      expect(JSON.stringify(job.recent)).not.toContain("onerror=\\\"window.__pwned=1\\\">" + HOSTILE);
      const proseEntry = job.recent.find((e: any) => e.seq === 3);
      expect(proseEntry.kind).toBe("prose");
      expect(proseEntry.tool).toBeNull();
      expect(proseEntry.message).toContain("plan looks good");
    },
    60000,
  );

  test.skipIf(!HAVE_BENCH)(
    "recent capped at 50 with truncation named; deleted job named agent_job_gone",
    async () => {
      const dir = join(JOBS, CAP_JOB_ID);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "job.json"), JSON.stringify({ job_version: 2 }) + "\n");
      const entries = Array.from({ length: 60 }, (_, i) => JSON.stringify({
        v: 1, seq: i + 1, ts: `2026-12-23T15:${String(i).padStart(2, "0")}:00.000Z`,
        session_id: "sess-cap", client: { name: "cap", version: "1" },
        tool: "readJob", tier: "auto", outcome: "ok", error: null,
        duration_ms: 1, arguments: {},
      }));
      writeFileSync(join(dir, "activity.jsonl"), entries.join("\n") + "\n");

      await waitFor(
        `document.getElementById('agent-panel').textContent.includes(${JSON.stringify(CAP_JOB_ID)})`,
        "cap job in panel via polling",
      );
      const { body } = await getJson("/api/agent/activity");
      const job = body.jobs.find((j: any) => j.id === CAP_JOB_ID);
      expect(job.recent).toHaveLength(50);
      expect(job.recent[0].seq).toBe(11);
      expect(job.recent[49].seq).toBe(60);
      expect(job.recent_truncated).toBe(true);
      const text: string = await panelText();
      expect(text).toContain("latest 50 of 60");

      rmSync(dir, { recursive: true, force: true });
      await waitFor(
        `(() => { const t = document.getElementById('agent-panel').textContent;
          return t.includes('agent_job_gone') && t.includes(${JSON.stringify(CAP_JOB_ID)})
            ? t : ''; })()`,
        "agent_job_gone after deletion",
      );
      const after = await getJson("/api/agent/activity");
      expect(after.body.jobs.find((j: any) => j.id === CAP_JOB_ID)).toBeUndefined();
    },
    60000,
  );

  test.skipIf(!HAVE_BENCH)(
    "jobs byte-unchanged except activity.jsonl; no page exceptions",
    async () => {
      const now = hashTree(JOBS);
      for (const [rel, hash] of hashesBeforeMcp) {
        expect(now.get(rel)).toBe(hash);
      }
      const added = [...now.keys()].filter((k) => !hashesBeforeMcp.has(k));
      expect(added).toEqual([`${JOB_ID}/activity.jsonl`]);
      expect([...now.keys()].some((k) => k.startsWith(`${CAP_JOB_ID}/`))).toBe(false);
      expect(pageExceptions).toEqual([]);
    },
    60000,
  );

  test.skipIf(!HAVE_BENCH)(
    "stale poll failure keeps last render, named agent_activity_unavailable",
    async () => {
      serverProc?.kill();
      await serverProc?.exited;
      const text = await waitFor(
        `(() => { const t = document.getElementById('agent-panel').textContent;
          return t.includes('agent_activity_unavailable') ? t : ''; })()`,
        "stale banner after server death",
        15000,
      );
      expect(text).toContain("readJob"); // last good render kept
      expect(text).not.toContain("No agent activity yet");
    },
    60000,
  );
});
