// server/agent_panel_e2e.test.ts — V5.3a agent panel dock shell
// (v428paneldock) E2E leg.
//
// Verify-first on base 6ee5cd27: no agent panel, no /api/agent
// endpoint, no chrome storage anywhere in server/ or lib/ (grep
// empty); the five tabs (Job Prep/Jobs/Tools/Clamps & machine/
// Preferences) render into #tab-main with no agent surface, while
// MCP session/activity truth already lands in <jobDir>/
// activity.jsonl (v428activitylog). Brandon cannot see or steer
// agent work where the job lives.
//
// Contract this leg pins (M2 implements it):
//   - GET /api/agent/activity (read-only): {ok:true, jobs:[{id,
//     activity:<ActivitySummary>, sessions:[{session_id, client,
//     entries, last_tool, last_outcome, last_ts}]}]} for jobs
//     WITH activity only; empty jobs:[] when none. Corrupt log
//     lines surface by name (activity_log_corrupt), never crash.
//   - Shell-level right dock aside#agent-panel (aria-label "Agent
//     activity") outside #tab-main: same node on every tab,
//     heading + refresh + session/activity summary from the
//     endpoint, honest "No agent activity yet" empty state.
//   - Chrome state only in localStorage key
//     mldxf:agentPanelChrome {collapsed:boolean, width:number},
//     width clamped 240..560 (default 320, expanded). Toggle
//     button#agent-panel-toggle (aria-expanded); resize handle
//     #agent-panel-resize (role=separator, ArrowLeft widens /
//     ArrowRight narrows by 16px, pointer drag too). Collapse
//     and width persist across reload. Corrupt chrome JSON is
//     tolerated by name: defaults apply and the aside carries
//     data-chrome-error="agent_panel_chrome_corrupt".
//   - Narrow viewport (420px): panel stacks full-width, tab bar
//     and tab switching still work (no overlay breaking layout).
//   - The panel/endpoint never write job files: the jobs tree is
//     byte-identical (sha256 per file) before/after the whole
//     browser flow. Chrome state is localStorage-only.
//
// Real server + real headless Chromium via CDP (the
// run-job-prep-e2e.ts pattern; CHROME env or the playwright
// cache). If no Chromium exists the leg fails by name
// (agent_panel_e2e_chrome_missing) — never a silent skip.
// Scratch (home, TMPDIR, chrome profile) under TMPDIR env or
// ~/workspace/tmp-scratch — never /tmp.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test server/agent_panel_e2e.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync, mkdirSync, readFileSync, readdirSync, rmSync,
  statSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const REPO = join(import.meta.dir, "..");
const SCRATCH_ROOT =
  process.env.TMPDIR ?? join(REPO, "..", "tmp-scratch");
const SCRATCH = join(SCRATCH_ROOT, `v428paneldock-e2e-${process.pid}`);
const HOME = join(SCRATCH, "home");
const TMP = join(SCRATCH, "tmp");
const JOBS = join(HOME, "jobs");
const PORT = 21000 + (process.pid % 9000);
const DEBUG_PORT = PORT + 10000;
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME =
  process.env.CHROME ??
  join(homedir(), ".cache/ms-playwright/chromium-1255/chrome-linux64/chrome");
const JOB_ID = "20261223-140000-paneldock-fixture";
const CHROME_KEY = "mldxf:agentPanelChrome";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let serverProc: ReturnType<typeof Bun.spawn> | null = null;
let chromeProc: ReturnType<typeof Bun.spawn> | null = null;
let ws: WebSocket | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>();
const pageExceptions: string[] = [];
let jobsHashAfterSeed = "";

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

/** Poll a page expression until truthy; return its value. */
async function waitFor(expression: string, what: string, timeoutMs = 8000): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  let last: any;
  while (Date.now() < deadline) {
    last = await evalJs(expression).catch((e) => `eval-error: ${e.message}`);
    if (last) return last;
    await sleep(200);
  }
  throw new Error(`timed out waiting for ${what} (last: ${JSON.stringify(last)})`);
}

function hashTree(root: string): string {
  const lines: string[] = [];
  const walk = (dir: string, rel: string) => {
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name);
      const r = rel ? `${rel}/${name}` : name;
      if (statSync(p).isDirectory()) walk(p, r);
      else lines.push(`${r} ${createHash("sha256").update(readFileSync(p)).digest("hex")}`);
    }
  };
  if (existsSync(root)) walk(root, "");
  return lines.join("\n");
}

async function getJson(path: string): Promise<{ status: number; body: any }> {
  const res = await fetch(BASE + path);
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

beforeAll(async () => {
  if (!existsSync(CHROME)) {
    throw new Error(`agent_panel_e2e_chrome_missing: no Chromium at ${CHROME} (set CHROME)`);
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
  await waitFor(`document.querySelectorAll('#tab-nav [role="tab"]').length >= 5`, "tab nav");
}, 90000);

afterAll(async () => {
  try { ws?.close(); } catch { /* already closed */ }
  chromeProc?.kill();
  serverProc?.kill();
  await Promise.allSettled([chromeProc?.exited, serverProc?.exited]);
  rmSync(SCRATCH, { recursive: true, force: true });
});

describe("agent panel dock shell (V5.3a)", () => {
  test("endpoint: honest empty state before any agent activity", async () => {
    const { status, body } = await getJson("/api/agent/activity");
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.jobs).toEqual([]);
  }, 30000);

  test("panel renders shell-level on every tab with empty state", async () => {
    await waitFor(`!!document.getElementById('agent-panel')`, "agent panel");
    const tabs: string[] = await evalJs(
      `[...document.querySelectorAll('#tab-nav [role="tab"]')].map(b => b.id)`,
    );
    // 6 tabs since V5.8a added Design (v428designtab).
    expect(tabs.length).toBe(6);
    expect(tabs).toContain("tab-design");
    for (const id of tabs) {
      await evalJs(`document.getElementById(${JSON.stringify(id)}).click()`);
      await sleep(150);
      const state = await evalJs(`(() => {
        const p = document.getElementById('agent-panel');
        return {
          present: !!p,
          inMain: !!p && document.getElementById('tab-main').contains(p),
          label: p && p.getAttribute('aria-label'),
          selected: document.querySelector('#tab-nav [aria-selected="true"]').id,
          text: p ? p.textContent : '',
        };
      })()`);
      expect(state.present).toBe(true);
      expect(state.inMain).toBe(false); // shell-level, survives tab renders
      expect(state.label).toBe("Agent activity");
      expect(state.selected).toBe(id);
      expect(state.text).toContain("No agent activity yet");
    }
  }, 30000);

  test("seeded job activity surfaces session summary; corrupt line named", async () => {
    const dir = join(JOBS, JOB_ID);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "job.json"), JSON.stringify({ job_version: 2 }) + "\n");
    const entry = (seq: number, tool: string, outcome: string, error: string | null) =>
      JSON.stringify({
        v: 1, seq, ts: `2026-12-23T14:0${seq}:00.000Z`, session_id: "sess-panel-1",
        client: { name: "paneldock-fixture", version: "1" }, tool,
        tier: "auto", outcome, error, duration_ms: 5, arguments: {},
      });
    writeFileSync(
      join(dir, "activity.jsonl"),
      entry(1, "readJob", "ok", null) + "\n" +
        entry(2, "plan", "refused", "confirmation_required") + "\n" +
        "{corrupt line\n",
    );
    // A second job with no activity must not be listed.
    const quiet = join(JOBS, "20261223-130000-quiet");
    mkdirSync(quiet, { recursive: true });
    writeFileSync(join(quiet, "job.json"), JSON.stringify({ job_version: 2 }) + "\n");
    jobsHashAfterSeed = hashTree(JOBS);

    const { status, body } = await getJson("/api/agent/activity");
    expect(status).toBe(200);
    expect(body.jobs.length).toBe(1);
    expect(body.jobs[0].id).toBe(JOB_ID);
    expect(body.jobs[0].activity.entries).toBe(2);
    expect(body.jobs[0].activity.last_tool).toBe("plan");
    expect(body.jobs[0].activity.last_outcome).toBe("refused");
    expect(body.jobs[0].activity.error).toBe("activity_log_corrupt");
    expect(body.jobs[0].activity.corrupt_lines).toBe(1);
    expect(body.jobs[0].sessions.length).toBe(1);
    expect(body.jobs[0].sessions[0].session_id).toBe("sess-panel-1");
    expect(body.jobs[0].sessions[0].entries).toBe(2);

    await evalJs(`document.getElementById('agent-panel-refresh').click()`);
    const text = await waitFor(
      `(() => { const t = document.getElementById('agent-panel').textContent;
        return t.includes(${JSON.stringify(JOB_ID)}) ? t : ''; })()`,
      "panel activity summary",
    );
    expect(text).toContain("sess-panel-1");
    expect(text).toContain("plan");
    expect(text).toContain("activity_log_corrupt");
    expect(text).not.toContain("No agent activity yet");
  }, 30000);

  test("collapse + keyboard resize persist across reload (localStorage only)", async () => {
    // Resize wider by keyboard: focus handle, ArrowLeft = +16px.
    const before: number = await evalJs(
      `document.getElementById('agent-panel').getBoundingClientRect().width`,
    );
    await evalJs(`document.getElementById('agent-panel-resize').focus()`);
    await send("Input.dispatchKeyEvent", {
      type: "keyDown", key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37,
    });
    await send("Input.dispatchKeyEvent", {
      type: "keyUp", key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37,
    });
    await sleep(150);
    const after: number = await evalJs(
      `document.getElementById('agent-panel').getBoundingClientRect().width`,
    );
    expect(Math.round(after - before)).toBe(16);

    await evalJs(`document.getElementById('agent-panel-toggle').click()`);
    await sleep(150);
    let state = await evalJs(`(() => ({
      expanded: document.getElementById('agent-panel-toggle').getAttribute('aria-expanded'),
      stored: localStorage.getItem(${JSON.stringify(CHROME_KEY)}),
    }))()`);
    expect(state.expanded).toBe("false");
    expect(JSON.parse(state.stored)).toEqual({ collapsed: true, width: Math.round(after) });

    await send("Page.reload");
    await waitFor(`!!document.getElementById('agent-panel')`, "panel after reload");
    await sleep(300);
    state = await evalJs(`(() => ({
      expanded: document.getElementById('agent-panel-toggle').getAttribute('aria-expanded'),
      collapsedClass: document.body.classList.contains('agent-panel-collapsed'),
    }))()`);
    expect(state.expanded).toBe("false");
    expect(state.collapsedClass).toBe(true);

    // Expand again: the resized width, not the default, comes back.
    await evalJs(`document.getElementById('agent-panel-toggle').click()`);
    await sleep(200);
    const restored: number = await evalJs(
      `document.getElementById('agent-panel').getBoundingClientRect().width`,
    );
    expect(Math.round(restored)).toBe(Math.round(after));
  }, 30000);

  test("hostile: corrupt chrome storage tolerated by name, defaults apply", async () => {
    await evalJs(`localStorage.setItem(${JSON.stringify(CHROME_KEY)}, '{not json')`);
    await send("Page.reload");
    await waitFor(`!!document.getElementById('agent-panel')`, "panel after corrupt reload");
    await sleep(300);
    let state = await evalJs(`(() => {
      const p = document.getElementById('agent-panel');
      return {
        chromeError: p.dataset.chromeError || null,
        expanded: document.getElementById('agent-panel-toggle').getAttribute('aria-expanded'),
        width: Math.round(p.getBoundingClientRect().width),
      };
    })()`);
    expect(state.chromeError).toBe("agent_panel_chrome_corrupt");
    expect(state.expanded).toBe("true");
    expect(state.width).toBe(320);

    // Out-of-range width clamps instead of breaking layout.
    await evalJs(
      `localStorage.setItem(${JSON.stringify(CHROME_KEY)}, JSON.stringify({collapsed:false,width:99999}))`,
    );
    await send("Page.reload");
    await waitFor(`!!document.getElementById('agent-panel')`, "panel after clamp reload");
    await sleep(300);
    state = await evalJs(`(() => ({
      width: Math.round(document.getElementById('agent-panel').getBoundingClientRect().width),
    }))()`);
    expect(state.width).toBe(560);
    await evalJs(`localStorage.removeItem(${JSON.stringify(CHROME_KEY)})`);
    await send("Page.reload");
    await waitFor(`!!document.getElementById('agent-panel')`, "panel after reset reload");
  }, 30000);

  test("narrow viewport: panel stacks, tabs still switch", async () => {
    await send("Emulation.setDeviceMetricsOverride", {
      width: 420, height: 800, deviceScaleFactor: 1, mobile: false,
    });
    await sleep(300);
    const state = await evalJs(`(() => {
      const p = document.getElementById('agent-panel').getBoundingClientRect();
      const m = document.getElementById('tab-main').getBoundingClientRect();
      return { panelW: p.width, mainW: m.width, innerW: window.innerWidth };
    })()`);
    expect(state.panelW).toBeLessThanOrEqual(state.innerW);
    expect(state.mainW).toBeGreaterThan(300);
    await evalJs(`document.getElementById('tab-tools').click()`);
    await sleep(200);
    const selected = await evalJs(
      `document.querySelector('#tab-nav [aria-selected="true"]').id`,
    );
    expect(selected).toBe("tab-tools");
    await send("Emulation.clearDeviceMetricsOverride");
  }, 30000);

  test("job files byte-unchanged; no page exceptions", () => {
    expect(jobsHashAfterSeed).not.toBe("");
    expect(hashTree(JOBS)).toBe(jobsHashAfterSeed);
    expect(pageExceptions).toEqual([]);
  }, 30000);
});
