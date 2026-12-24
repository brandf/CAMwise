// server/agent_panel_lib_e2e.test.ts — V5.13 standalone
// agent-panel library (v428panellib) E2E leg.
//
// Verify-first coupling inventory on base eb4913b1 (= v4
// HEAD): the panel is ONE 1,424-line script
// (server/public/agent-panel.ts) whose only import is
// type-only (./ui-types.ts, stripped by the server
// transpiler — no runtime app-global imports), but it is
// locked to the CAMwise app by page assumptions, not by
// imports:
//   - auto-mounts on script load; mount() silently no-ops
//     unless #tab-main exists, inserts the aside after it;
//   - every fetch is a relative /api/... path (endpoint =
//     implicit page origin, unnamed in any contract);
//   - job context discovered only from
//     '#tab-main [data-anchor-host="job"][data-job-id]';
//   - highlight decoration scoped to #tab-main;
//   - page-tools executor assumes #tab-nav + run-form DOM;
//   - author "Brandon" hardcoded in thread/highlight POSTs;
//   - all panel CSS lives in the app style.css and reads
//     app theme vars (--muted/--accent/...) with no
//     fallbacks, so a bare page renders unstyled;
//   - window.MldxfAgentPanel = { mount: () => void } is the
//     whole API: no host, no contract, no unmount, missing
//     host pieces fail silently (no panel, no name).
//
// Contract this leg pins (M2 implements it):
//   - Library entry server/public/agent-panel-lib.ts (served
//     /public/agent-panel-lib.js) + agent-panel.css: own
//     module/bundle boundary, NO auto-mount, NO #tab-main
//     assumption. window.CamwiseAgentPanel.mount(host,
//     contract) -> handle { element, refresh, unmount }.
//   - Host contract, every field explicit: endpoint (agent
//     API base URL the panel fetches <endpoint>/api/...),
//     author, theme ({ vars } applied to the panel; {} =
//     inherit host vars), jobContext ({ jobId } fixed or
//     { discover: true } from the anchor host on screen),
//     anchorRoot (element anchored elements live under),
//     pageTools (boolean: host provides the tab/run-form
//     registry the page executor drives). Missing/invalid
//     fields refuse BY NAME
//     (agent_panel_host_contract_missing: <fields> /
//     agent_panel_host_<field>_invalid) before any DOM or
//     timer exists — never a silent half-mount. A second
//     mount on a different host refuses
//     agent_panel_already_mounted; same host is idempotent.
//   - CAMwise app is one host: server/public/agent-panel.ts
//     becomes the thin adapter (endpoint = page origin,
//     author Brandon, theme {}, jobContext discover,
//     anchorRoot #tab-main, pageTools true, placement
//     after-host) and behavior is byte-identical — the
//     existing panel/sync/thread/highlight/page-tools/
//     confirm-undo e2e suites stay green unchanged.
//   - Bare host page server/public/agent-panel-bare.html:
//     no app scripts, no app stylesheet, no tabs — links
//     only the library + its CSS, mounts with an explicit
//     contract (?job=&anchor=), renders its own anchored
//     element. E2E: panel mounts there, external MCP client
//     session talks to the real server (readJob), a thread
//     created from the bare page's anchor renders, an agent
//     highlight renders card + decoration on the bare
//     anchor, Ask-tier approval card approve (guides +
//     panel undo) and deny (confirmation_denied) both work
//     outside the CAMwise app. Bench fixture byte-identical,
//     no page exceptions.
//
// Real server + headless Chromium via CDP (highlight_e2e /
// agent-scenarios pattern: server/chrome logs to scratch
// files, anti-throttling flags) + external MCP client
// process (scripts/mcp-client-probe.ts --script stdio).
// Bench container copied read-only excl. sim; absent
// fixture = named skip; no Chromium = named failure.
// Scratch under TMPDIR env or ~/workspace/tmp-scratch.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test server/agent_panel_lib_e2e.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  chmodSync, cpSync, existsSync, mkdirSync, openSync,
  readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const REPO = join(import.meta.dir, "..");
const SCRATCH_ROOT =
  process.env.TMPDIR ?? join(REPO, "..", "tmp-scratch");
const SCRATCH = join(SCRATCH_ROOT, `v428panellib-e2e-${process.pid}`);
const HOME = join(SCRATCH, "home");
const TMP = join(SCRATCH, "tmp");
const JOBS = join(HOME, "jobs");
const PORT = 21000 + (process.pid % 9000);
const DEBUG_PORT = PORT + 10000;
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME =
  process.env.CHROME ??
  join(homedir(), ".cache/ms-playwright/chromium-1255/chrome-linux64/chrome");
const BENCH_JOB = join(REPO, "docs-v4", "bench", "runs", "jobs", "container");
const BENCH_HOME = join(REPO, "docs-v4", "bench", "home");
const HAVE_BENCH = existsSync(join(BENCH_JOB, "job.json"));
const SKIP = HAVE_BENCH ? "" : " (bench container fixture absent — copy it in read-only)";
const JOB_ID = "20261223-210000-panellib-fixture";
const JOB_DIR = join(JOBS, JOB_ID);
const POCKET_ANCHOR = "pocket/P01_P01__POCKET_D6.00";
const TEST_TIMEOUT_MS = 240_000;
const WAIT_MS = 60_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let serverProc: ReturnType<typeof Bun.spawn> | null = null;
let chromeProc: ReturnType<typeof Bun.spawn> | null = null;
let ws: WebSocket | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>();
const pageExceptions: string[] = [];
let benchHashBefore: Map<string, string>;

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

async function waitFor(expression: string, what: string, timeoutMs = WAIT_MS): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  let last: any;
  while (Date.now() < deadline) {
    last = await evalJs(expression).catch((e) => `eval-error: ${e.message}`);
    if (last) return last;
    await sleep(250);
  }
  throw new Error(`timed out waiting for ${what} (last: ${JSON.stringify(last)})`);
}

function hashTree(root: string, exclude = new Set<string>()): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string, rel: string) => {
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name);
      const r = rel ? `${rel}/${name}` : name;
      if (exclude.has(r)) continue;
      if (statSync(p).isDirectory()) walk(p, r);
      else out.set(r, createHash("sha256").update(readFileSync(p)).digest("hex"));
    }
  };
  if (existsSync(root)) walk(root, "");
  return out;
}

async function api(
  method: string, path: string, body?: unknown,
): Promise<{ status: number; body: any }> {
  const res = await fetch(BASE + path, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

function unreadonly(dir: string): void {
  chmodSync(dir, 0o755);
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) unreadonly(p);
    else chmodSync(p, 0o644);
  }
}

/** Fresh bench-copy job in the scratch home (confirm legs). */
function freshJob(id: string): string {
  const dir = join(JOBS, id);
  cpSync(JOB_DIR, dir, { recursive: true });
  unreadonly(dir);
  rmSync(join(dir, "activity.jsonl"), { force: true });
  rmSync(join(dir, "threads.json"), { force: true });
  rmSync(join(dir, "highlights.json"), { force: true });
  return dir;
}

let probeSeq = 0;
/** One external MCP client session, one tool call. Confirm-tier
 * calls pass decision: the bare-page panel card naming tool +
 * marker is clicked approve/deny in Chromium. */
async function mcpCall(
  name: string, args: Record<string, unknown>,
  decision?: { marker: string; action: "approve" | "deny" },
): Promise<{ toolsLine: any; line: any }> {
  probeSeq += 1;
  const scriptPath = join(SCRATCH, `mcp-${probeSeq}-${name}.json`);
  writeFileSync(scriptPath, JSON.stringify([{ name, arguments: args }]));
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
    const code = await proc.exited;
    const stderr = await new Response(proc.stderr).text();
    const parsed = stdout.trim().split("\n").filter(Boolean)
      .map((l) => JSON.parse(l));
    return { code, stderr, parsed };
  })();
  if (decision) {
    let card: any;
    try {
      card = await waitFor(
        `(() => { const tool = ${JSON.stringify(name)};
          const marker = ${JSON.stringify(decision.marker)};
          for (const c of document.querySelectorAll('.agent-panel-approval')) {
            if (c.textContent.includes(tool) &&
                c.textContent.includes(marker)) {
              return { id: c.dataset.approvalId, text: c.textContent };
            }
          }
          return null; })()`,
        `bare panel approval card for ${name} (${decision.marker})`);
    } catch (e) {
      const diag = await evalJs(`(() => ({
        hidden: document.hidden,
        cards: [...document.querySelectorAll('.agent-panel-approval')]
          .map((c) => c.textContent.replace(/\\s+/g, ' ').slice(0, 200)),
        panel: document.getElementById('agent-panel')
          ?.textContent.replace(/\\s+/g, ' ').slice(0, 300) ?? null,
      }))()`).catch((err) => `diag-error: ${err.message}`);
      proc.kill();
      throw new Error(`${(e as Error).message}; panel diag ${JSON.stringify(diag)}`);
    }
    expect(card.text).toContain("confirm-tier");
    await evalJs(
      `document.querySelector('.agent-panel-approval[data-approval-id="${card.id}"] [data-action="${decision.action}"]').click()`);
  }
  const { code, stderr, parsed } = await done;
  expect(code, `MCP probe ${name} stderr: ${stderr}`).toBe(0);
  return {
    toolsLine: parsed.find((l: any) => l.event === "tools") ?? {},
    line: parsed.find((l: any) => l.tool === name) ?? {},
  };
}

beforeAll(async () => {
  if (!HAVE_BENCH) return;
  if (!existsSync(CHROME)) {
    throw new Error(`agent_panel_lib_e2e_chrome_missing: no Chromium at ${CHROME} (set CHROME)`);
  }
  benchHashBefore = hashTree(BENCH_JOB);
  rmSync(SCRATCH, { recursive: true, force: true });
  mkdirSync(HOME, { recursive: true });
  mkdirSync(TMP, { recursive: true });
  mkdirSync(JOBS, { recursive: true });
  const env = { ...process.env, MLDXF_HOME: HOME, TMPDIR: TMP };
  const init = Bun.spawnSync(["bun", "camwise.ts", "init"], {
    cwd: REPO, env, stdout: "pipe", stderr: "pipe",
  });
  if (init.exitCode !== 0) {
    throw new Error(`camwise init failed:\n${init.stdout}\n${init.stderr}`);
  }
  for (const f of ["machine.json", "clamps.json", "tools.json", "preferences.json"]) {
    const p = join(BENCH_HOME, f);
    if (existsSync(p)) cpSync(p, join(HOME, f));
  }
  cpSync(BENCH_JOB, JOB_DIR, {
    recursive: true,
    filter: (src) => !src.startsWith(join(BENCH_JOB, "sim")),
  });
  unreadonly(JOB_DIR);
  rmSync(join(JOB_DIR, "activity.jsonl"), { force: true });
  rmSync(join(JOB_DIR, "threads.json"), { force: true });
  rmSync(join(JOB_DIR, "highlights.json"), { force: true });

  // Logs to scratch files, never unread pipes (agent-scenarios
  // lesson: a full pipe wedges the server mid-suite).
  serverProc = Bun.spawn(
    ["bun", "run", "server/server.ts", "--port", String(PORT)],
    {
      cwd: REPO, env,
      stdout: openSync(join(SCRATCH, "server.log"), "a"),
      stderr: openSync(join(SCRATCH, "server.log"), "a"),
    },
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

  chromeProc = Bun.spawn([
    CHROME, "--headless=new", `--remote-debugging-port=${DEBUG_PORT}`,
    "--no-sandbox", "--disable-gpu",
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    `--user-data-dir=${join(SCRATCH, "profile")}`,
    "--window-size=1280,900", "about:blank",
  ], {
    stdout: openSync(join(SCRATCH, "chrome.log"), "a"),
    stderr: openSync(join(SCRATCH, "chrome.log"), "a"),
  });
  let wsUrl = "";
  for (let i = 0; i < 60 && !wsUrl; i++) {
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
  await send("Page.bringToFront").catch(() => {});
  await send("Page.navigate", {
    url: `${BASE}/public/agent-panel-bare.html` +
      `?job=${encodeURIComponent(JOB_ID)}` +
      `&anchor=${encodeURIComponent(POCKET_ANCHOR)}`,
  });
}, 90000);

afterAll(async () => {
  try { ws?.close(); } catch { /* already closed */ }
  chromeProc?.kill();
  serverProc?.kill();
  await Promise.allSettled([chromeProc?.exited, serverProc?.exited]);
  rmSync(SCRATCH, { recursive: true, force: true });
});

describe(`standalone agent-panel library${SKIP}`, () => {
  test("library boundary: own entry + CSS, thin app adapter, bare host page", () => {
    const libPath = join(REPO, "server", "public", "agent-panel-lib.ts");
    const cssPath = join(REPO, "server", "public", "agent-panel.css");
    const barePath = join(REPO, "server", "public", "agent-panel-bare.html");
    expect(existsSync(libPath), "agent-panel-lib.ts library entry").toBe(true);
    expect(existsSync(cssPath), "agent-panel.css library stylesheet").toBe(true);
    expect(existsSync(barePath), "agent-panel-bare.html bare host").toBe(true);
    if (!existsSync(libPath) || !existsSync(cssPath) || !existsSync(barePath)) return;
    const lib = readFileSync(libPath, "utf-8");
    // No app-page assumptions in the library: the host hands
    // it a mount element + anchor root; nothing auto-mounts.
    expect(lib).not.toContain('getElementById("tab-main")');
    expect(lib).not.toContain("AgentPanelDock.mount()");
    expect(lib).toContain("CamwiseAgentPanel");
    expect(lib).toContain("agent_panel_host_contract_missing");
    const css = readFileSync(cssPath, "utf-8");
    expect(css).toContain("aside.agent-panel");
    // Panel CSS moved out of the app stylesheet.
    const appCss = readFileSync(join(REPO, "server", "public", "style.css"), "utf-8");
    expect(appCss).not.toContain(".agent-panel");
    expect(appCss).not.toContain("aside.agent-panel");
    // The CAMwise app consumes the library through a thin
    // host adapter with the explicit contract.
    const adapter = readFileSync(
      join(REPO, "server", "public", "agent-panel.ts"), "utf-8");
    expect(adapter.split("\n").length).toBeLessThan(160);
    expect(adapter).toContain("CamwiseAgentPanel.mount");
    expect(adapter).toContain("endpoint:");
    expect(adapter).toContain("pageTools: true");
    const index = readFileSync(
      join(REPO, "server", "public", "index.html"), "utf-8");
    expect(index).toContain("/public/agent-panel.css");
    expect(index.indexOf("agent-panel-lib.js"))
      .toBeLessThan(index.indexOf('src="/public/agent-panel.js"'));
    expect(index.indexOf("agent-panel-lib.js")).toBeGreaterThan(-1);
    // Bare host: library only, none of the app.
    const bare = readFileSync(barePath, "utf-8");
    expect(bare).toContain("agent-panel-lib.js");
    expect(bare).toContain("agent-panel.css");
    expect(bare).not.toContain("app.js");
    expect(bare).not.toContain("job-prep.js");
    expect(bare).not.toContain("style.css");
    expect(bare).not.toContain("tab-main");
  });

  test.skipIf(!HAVE_BENCH)(
    "bare page mounts via library API, MCP session connects, thread + highlight render outside the app",
    async () => {
      await waitFor(`!!document.getElementById('agent-panel')`, "bare panel mount");
      const shape = await evalJs(`(() => ({
        tabMain: !!document.getElementById('tab-main'),
        tabNav: !!document.getElementById('tab-nav'),
        scripts: [...document.scripts].map((s) => s.getAttribute('src')).filter(Boolean),
        styles: [...document.querySelectorAll('link[rel="stylesheet"]')]
          .map((l) => l.getAttribute('href')),
        anchor: document.querySelector('[data-anchor-id]')?.getAttribute('data-anchor-id'),
        mutedVar: getComputedStyle(document.getElementById('agent-panel'))
          .getPropertyValue('--muted').trim(),
        panelWidth: Math.round(
          document.getElementById('agent-panel').getBoundingClientRect().width),
      }))()`);
      expect(shape.tabMain).toBe(false);
      expect(shape.tabNav).toBe(false);
      expect(shape.scripts).toEqual(["/public/agent-panel-lib.js"]);
      expect(shape.styles).toEqual(["/public/agent-panel.css"]);
      expect(shape.anchor).toBe(POCKET_ANCHOR);
      // Theme contract applied (bare host's explicit vars).
      expect(shape.mutedVar).toBe("#5b6b7a");
      expect(shape.panelWidth).toBeGreaterThanOrEqual(240);
      // Job context bound from the contract, not discovery.
      await waitFor(
        `document.getElementById('agent-panel-threads').textContent` +
        `.includes(${JSON.stringify(JOB_ID)})`,
        "threads section bound to contract job");

      // External MCP client session against the real server.
      const { toolsLine, line } = await mcpCall("readJob", { jobDir: JOB_DIR });
      expect(typeof toolsLine.sessionId).toBe("string");
      expect(toolsLine.sessionId.length).toBeGreaterThanOrEqual(32);
      expect(line.ok).toBe(true);
      expect(line.structured.layers.names).toContain("P01_P01__PROFILE_THRU");
      // Session/activity syncs into the bare panel.
      await waitFor(
        `document.getElementById('agent-panel').textContent.includes('readJob')`,
        "readJob activity card in bare panel");

      // Thread created from the bare page's anchored element:
      // click opens the composer, create renders in-thread.
      await evalJs(
        `document.querySelector('[data-anchor-id=${JSON.stringify(POCKET_ANCHOR)}]').click()`);
      await waitFor(
        `!!document.querySelector('[data-role="thread-composer"]')`,
        "thread composer on bare anchor");
      await evalJs(`(() => {
        const ta = document.querySelector('[data-role="thread-composer-body"]');
        ta.value = 'Bare-host thread: pocket floor checked?';
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('[data-action="create-thread"]').click();
      })()`);
      await waitFor(
        `document.getElementById('agent-panel-threads').textContent` +
        `.includes('Bare-host thread: pocket floor checked?')`,
        "thread rendered in bare panel");
      const threads = await api("GET", `/api/jobs/${JOB_ID}/threads`);
      expect(threads.status).toBe(200);
      const created = threads.body.threads.find(
        (t: any) => t.messages?.some(
          (m: any) => m.body.includes("Bare-host thread")));
      expect(created?.anchor?.id).toBe(POCKET_ANCHOR);
      expect(created?.anchor_status).toBe("anchored");
      expect(created?.messages[0]?.author).toBe("Brandon");

      // Agent highlight: card + in-place decoration on the
      // bare page's anchored element.
      const hl = await api("POST", `/api/jobs/${JOB_ID}/highlights`, {
        anchor_id: POCKET_ANCHOR, intent: "show",
        message: "Bare-host highlight: this pocket", author: "agent",
      });
      expect(hl.status).toBe(201);
      await waitFor(
        `document.querySelector('[data-anchor-id=${JSON.stringify(POCKET_ANCHOR)}]')` +
        `?.getAttribute('data-agent-highlight') === 'show'`,
        "highlight decoration on bare anchor");
      await waitFor(
        `document.getElementById('agent-panel-highlights').textContent` +
        `.includes('Bare-host highlight: this pocket')`,
        "highlight card in bare panel");
    },
    TEST_TIMEOUT_MS,
  );

  test.skipIf(!HAVE_BENCH)(
    "Ask-tier approval card approve + undo, and deny, work on the bare page",
    async () => {
      const approveDir = freshJob("20261223-210100-panellib-approve");
      const before = hashTree(approveDir, new Set(["activity.jsonl"]));
      const approved = await mcpCall(
        "guides", { jobDir: approveDir, confirm: true },
        { marker: approveDir, action: "approve" });
      expect(approved.line.ok).toBe(true);
      expect(hashTree(approveDir).get("job.json"))
        .not.toBe(before.get("job.json"));
      const entries = readFileSync(join(approveDir, "activity.jsonl"), "utf-8")
        .trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
      const entry = entries.find((e: any) => e.tool === "guides");
      expect(entry?.approval?.decision).toBe("approved");
      expect(entry?.undo_id).toBeTruthy();
      // Panel undo from the bare page restores byte-equal.
      await waitFor(
        `!!document.querySelector('.agent-panel-undo[data-undo-id="${entry.undo_id}"]')`,
        "undo row in bare panel");
      await evalJs(
        `document.querySelector('.agent-panel-undo[data-undo-id="${entry.undo_id}"] [data-action="undo"]').click()`);
      const deadline = Date.now() + WAIT_MS;
      for (;;) {
        // Undo swaps files back; a hash mid-swap can see a
        // momentarily missing file — retry, don't fail.
        let now: Map<string, string> | null = null;
        try {
          now = hashTree(approveDir, new Set(["activity.jsonl"]));
        } catch { /* mid-swap */ }
        if (now && JSON.stringify([...now]) ===
            JSON.stringify([...before])) break;
        if (Date.now() > deadline) {
          throw new Error("bare panel undo did not restore job byte-equal");
        }
        await sleep(250);
      }

      const denyDir = freshJob("20261223-210200-panellib-deny");
      const denyBefore = hashTree(denyDir, new Set(["activity.jsonl"]));
      const denied = await mcpCall(
        "guides", { jobDir: denyDir, confirm: true },
        { marker: denyDir, action: "deny" });
      expect(denied.line.ok).toBe(false);
      expect(denied.line.structured?.error).toBe("confirmation_denied");
      expect(JSON.stringify([...hashTree(denyDir, new Set(["activity.jsonl"]))]))
        .toBe(JSON.stringify([...denyBefore]));
    },
    TEST_TIMEOUT_MS,
  );

  test.skipIf(!HAVE_BENCH)(
    "hostile: missing/invalid host contract refused by name, never half-mounts; unmount + remount clean",
    async () => {
      const result = await evalJs(`(() => {
        const lib = window.CamwiseAgentPanel;
        const host = document.getElementById('panel-host');
        const anchorRoot = document.getElementById('anchor-root');
        const valid = {
          endpoint: window.location.origin,
          author: 'Brandon',
          theme: { vars: { '--muted': '#5b6b7a' } },
          jobContext: { jobId: ${JSON.stringify(JOB_ID)} },
          anchorRoot,
          pageTools: false,
        };
        const attempts = [];
        const attempt = (label, h, contract) => {
          try {
            lib.mount(h, contract);
            attempts.push([label, 'mounted']);
          } catch (e) {
            attempts.push([label, e.message]);
          }
          attempts.push([label + ':panel-in-dom',
            !!document.getElementById('agent-panel')]);
        };
        // Idempotent same-host remount returns the live panel.
        const again = lib.mount(host, valid);
        attempts.push(['same-host-idempotent',
          again.element === document.getElementById('agent-panel')]);
        // Different host while mounted refuses by name.
        const other = document.createElement('div');
        document.body.appendChild(other);
        attempt('second-host', other, valid);
        other.remove();
        // Unmount removes panel + stops the instance.
        window.__barePanel.unmount();
        attempts.push(['after-unmount',
          !!document.getElementById('agent-panel')]);
        for (const field of ['endpoint', 'author', 'theme',
            'jobContext', 'anchorRoot', 'pageTools']) {
          const contract = { ...valid };
          delete contract[field];
          attempt('missing-' + field, host, contract);
        }
        attempt('missing-host', null, valid);
        attempt('missing-contract', host, null);
        attempt('invalid-endpoint', host,
          { ...valid, endpoint: 'not a url ::' });
        attempt('empty-author', host, { ...valid, author: '  ' });
        attempt('jobcontext-empty', host,
          { ...valid, jobContext: {} });
        attempt('anchorroot-not-element', host,
          { ...valid, anchorRoot: '#anchor-root' });
        // A valid remount after every refusal still works.
        window.__barePanel = lib.mount(host, valid);
        attempts.push(['remounted',
          !!document.getElementById('agent-panel')]);
        return attempts;
      })()`);
      const byLabel = new Map(result as [string, unknown][]);
      expect(byLabel.get("same-host-idempotent")).toBe(true);
      expect(String(byLabel.get("second-host")))
        .toContain("agent_panel_already_mounted");
      expect(byLabel.get("second-host:panel-in-dom")).toBe(true);
      expect(byLabel.get("after-unmount")).toBe(false);
      for (const field of ["endpoint", "author", "theme",
          "jobContext", "anchorRoot", "pageTools"]) {
        expect(String(byLabel.get(`missing-${field}`)), field)
          .toContain("agent_panel_host_contract_missing");
        expect(String(byLabel.get(`missing-${field}`)), field)
          .toContain(field);
        expect(byLabel.get(`missing-${field}:panel-in-dom`), field)
          .toBe(false);
      }
      expect(String(byLabel.get("missing-host")))
        .toContain("agent_panel_host_contract_missing");
      expect(String(byLabel.get("missing-host"))).toContain("host");
      expect(String(byLabel.get("missing-contract")))
        .toContain("agent_panel_host_contract_missing");
      expect(String(byLabel.get("invalid-endpoint")))
        .toContain("agent_panel_host_endpoint_invalid");
      expect(byLabel.get("invalid-endpoint:panel-in-dom")).toBe(false);
      expect(String(byLabel.get("empty-author")))
        .toContain("agent_panel_host_author_invalid");
      expect(String(byLabel.get("jobcontext-empty")))
        .toContain("agent_panel_host_jobContext_invalid");
      expect(String(byLabel.get("anchorroot-not-element")))
        .toContain("agent_panel_host_anchorRoot_invalid");
      expect(byLabel.get("remounted")).toBe(true);
      // Remounted panel re-syncs thread + highlight truth.
      await waitFor(
        `document.getElementById('agent-panel-threads').textContent` +
        `.includes('Bare-host thread: pocket floor checked?')`,
        "thread re-rendered after remount");
      await waitFor(
        `document.querySelector('[data-anchor-id=${JSON.stringify(POCKET_ANCHOR)}]')` +
        `?.getAttribute('data-agent-highlight') === 'show'`,
        "highlight re-decorated after remount");
      expect(pageExceptions).toEqual([]);
      expect(JSON.stringify([...hashTree(BENCH_JOB)]))
        .toBe(JSON.stringify([...benchHashBefore]));
    },
    TEST_TIMEOUT_MS,
  );
});
