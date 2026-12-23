// server/thread_ui_e2e.test.ts — V5.4b thread UI
// (v428threadui) E2E leg.
//
// Verify-first on base ed3d720d: the anchor model + threads
// API landed in V5.4a (GET/POST /api/jobs/:id/threads,
// threads.json in the job dir, data-anchor-id on part/clamp
// SVG hooks), but no thread surface exists in server/public/
// (grep: only the two V5.4a anchor-id comments) — Brandon
// cannot start or see a thread from the page, feature layers
// (pocket/drill/profile) have no anchored DOM element at all,
// and the agent panel renders activity/approvals/undo only.
//
// Contract this leg pins (M2 implements it):
//   - Anchored elements in the job view: feature layers render
//     as focusable elements carrying data-anchor-id
//     "<operation>/<layer>" (pocket/P01_P01__POCKET_D6.00 on
//     the bench container) inside a container stamped with
//     the job's directory id (data-job-id — job.json's own
//     job_id is "container", not the API id); part/clamp SVG
//     hooks keep their V5.4a anchor ids and are focusable.
//   - Right-click (contextmenu) on an anchored element opens
//     a thread composer in the agent panel
//     ([data-role="thread-composer"], bound via its
//     data-anchor-id), never a modal detached from the
//     feature; keyboard equivalent: focus the anchored
//     element + Enter opens the same composer. Creating
//     POSTs /api/jobs/:id/threads as Brandon and writes no
//     job file except threads.json.
//   - Thread list renders in the panel (#agent-panel-threads)
//     from GET /api/jobs/:id/threads: anchor id, open/resolved
//     status, messages; reply / resolve / reopen from the
//     panel; an agent reply posted via the API renders
//     in-thread without reload (panel poll). The agent never
//     self-closes: resolve is Brandon's panel action.
//   - Hostile thread text is textContent-only: markup in a
//     message renders as literal text, creates no element,
//     runs no handler.
//   - Reload + reopen the job: the thread list is identical
//     (re-derived from threads.json via the API).
//   - Orphaned threads are shown named (anchor_orphaned, the
//     original anchor snapshot), never re-pointed at the
//     renamed/similar feature.
//
// Real server + headless Chromium via CDP (the
// agent_panel_e2e pattern) + bench container job copy
// (fixture read-only, copied in excl. sim; absent fixture =
// named skip; no Chromium = named failure, never silent).
// Scratch under TMPDIR env or ~/workspace/tmp-scratch.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test server/thread_ui_e2e.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  chmodSync, cpSync, existsSync, mkdirSync, readFileSync,
  readdirSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const REPO = join(import.meta.dir, "..");
const SCRATCH_ROOT =
  process.env.TMPDIR ?? join(REPO, "..", "tmp-scratch");
const SCRATCH = join(SCRATCH_ROOT, `v428threadui-e2e-${process.pid}`);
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
const HAVE_BENCH = existsSync(join(BENCH_JOB, "job.json"));
const SKIP = HAVE_BENCH ? "" : " (bench container fixture absent — copy it in read-only)";
const JOB_ID = "20261223-170000-threadui-fixture";
const JOB_DIR = join(JOBS, JOB_ID);
const POCKET_ANCHOR = "pocket/P01_P01__POCKET_D6.00";
const HOSTILE = `<img src=x onerror="window.__threadXss=1"> pocket floor?`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let serverProc: ReturnType<typeof Bun.spawn> | null = null;
let chromeProc: ReturnType<typeof Bun.spawn> | null = null;
let ws: WebSocket | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>();
const pageExceptions: string[] = [];
let threadId = "";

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

async function waitFor(expression: string, what: string, timeoutMs = 10000): Promise<any> {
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

/** Open the bench job in the Jobs tab detail view. */
async function openBenchJob(): Promise<void> {
  await waitFor(`!!document.getElementById('tab-jobs')`, "jobs tab");
  await evalJs(`document.getElementById('tab-jobs').click()`);
  await waitFor(
    `!!document.querySelector('[data-role="open-job"][data-job-id=${JSON.stringify(JOB_ID)}]')`,
    "open-job button for bench job",
  );
  await evalJs(
    `document.querySelector('[data-role="open-job"][data-job-id=${JSON.stringify(JOB_ID)}]').click()`,
  );
  await waitFor(
    `!!document.querySelector('[data-anchor-id=${JSON.stringify(POCKET_ANCHOR)}]')`,
    "pocket anchored element",
  );
}

function threadCardText(): Promise<string> {
  return evalJs(`(() => {
    const card = document.querySelector(
      '#agent-panel-threads [data-thread-id=${JSON.stringify(threadId)}]');
    return card ? card.textContent.replace(/\\s+/g, ' ').trim() : '';
  })()`);
}

beforeAll(async () => {
  if (!HAVE_BENCH) return;
  if (!existsSync(CHROME)) {
    throw new Error(`thread_ui_e2e_chrome_missing: no Chromium at ${CHROME} (set CHROME)`);
  }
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
  cpSync(BENCH_JOB, JOB_DIR, {
    recursive: true,
    filter: (src) => !src.startsWith(join(BENCH_JOB, "sim")),
  });
  const unreadonly = (dir: string) => {
    chmodSync(dir, 0o755);
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) unreadonly(p);
      else chmodSync(p, 0o644);
    }
  };
  unreadonly(JOB_DIR);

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

describe(`thread UI (V5.4b)${SKIP}`, () => {
  test.skipIf(!HAVE_BENCH)("right-click pocket anchor opens panel composer; create writes only threads.json", async () => {
    await openBenchJob();
    // Anchored elements: pocket feature + part, job context stamped.
    const anchors = await evalJs(`(() => {
      const pocket = document.querySelector('[data-anchor-id=${JSON.stringify(POCKET_ANCHOR)}]');
      const part = document.querySelector('[data-anchor-id="part/P01_P01"]');
      const host = pocket && pocket.closest('[data-job-id]');
      return {
        pocket: !!pocket, part: !!part,
        jobId: host ? host.getAttribute('data-job-id') : null,
        pocketTab: pocket ? pocket.tabIndex : null,
      };
    })()`);
    expect(anchors.pocket).toBe(true);
    expect(anchors.part).toBe(true);
    expect(anchors.jobId).toBe(JOB_ID);
    expect(anchors.pocketTab).toBeGreaterThanOrEqual(0);

    const before = hashTree(JOB_DIR);
    const prevented = await evalJs(`(() => {
      const pocket = document.querySelector('[data-anchor-id=${JSON.stringify(POCKET_ANCHOR)}]');
      const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      pocket.dispatchEvent(ev);
      return ev.defaultPrevented;
    })()`);
    expect(prevented).toBe(true); // composer replaces the browser menu here
    await waitFor(
      `(() => { const c = document.querySelector('#agent-panel [data-role="thread-composer"]');
        return c && c.getAttribute('data-anchor-id') === ${JSON.stringify(POCKET_ANCHOR)}; })()`,
      "thread composer bound to pocket anchor",
    );
    await evalJs(`(() => {
      const ta = document.querySelector('[data-role="thread-composer-body"]');
      ta.focus();
      ta.value = ${JSON.stringify(HOSTILE)};
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-action="create-thread"]').click();
    })()`);
    const cardText = await waitFor(
      `(() => { const t = document.getElementById('agent-panel-threads');
        return t && t.textContent.includes('pocket floor?') ? t.textContent : ''; })()`,
      "created thread card in panel",
    );
    expect(cardText).toContain(POCKET_ANCHOR);
    expect(cardText).toContain("open");
    // Hostile text is literal: no element created, no handler ran.
    const hostile = await evalJs(`(() => ({
      imgs: document.querySelectorAll('#agent-panel-threads img').length,
      xss: window.__threadXss || 0,
      literal: document.getElementById('agent-panel-threads').textContent
        .includes(${JSON.stringify(HOSTILE)}),
    }))()`);
    expect(hostile.imgs).toBe(0);
    expect(hostile.xss).toBe(0);
    expect(hostile.literal).toBe(true);

    const { body } = await api("GET", `/api/jobs/${JOB_ID}/threads`);
    expect(body.threads).toHaveLength(1);
    threadId = body.threads[0].id;
    expect(body.threads[0].anchor.id).toBe(POCKET_ANCHOR);
    expect(body.threads[0].status).toBe("open");
    expect(body.threads[0].messages[0].body).toBe(HOSTILE);

    const after = hashTree(JOB_DIR);
    const added = [...after.keys()].filter((k) => !before.has(k));
    const changed = [...before.keys()].filter((k) => after.get(k) !== before.get(k));
    expect(added).toEqual(["threads.json"]);
    expect(changed).toEqual([]);
  }, 60000);

  test.skipIf(!HAVE_BENCH)("agent reply via API renders in-thread without reload (poll)", async () => {
    const reply = await api(
      "POST", `/api/jobs/${JOB_ID}/threads/${threadId}/messages`,
      { author: "agent", body: "Floor is the classifier D6.00 depth — intentional." },
    );
    expect(reply.status).toBe(201);
    const text = await waitFor(
      `(() => { const t = document.getElementById('agent-panel-threads');
        return t && t.textContent.includes('classifier D6.00 depth') ? t.textContent : ''; })()`,
      "agent reply rendered by poll",
      12000,
    );
    expect(text).toContain("agent");
    // Agent reply never self-closes the thread.
    expect(await threadCardText()).toContain("open");
  }, 60000);

  test.skipIf(!HAVE_BENCH)("Brandon resolves from panel, then reopens; panel reply posts", async () => {
    await evalJs(
      `document.querySelector('#agent-panel-threads [data-thread-id=${JSON.stringify(threadId)}] [data-action="resolve-thread"]').click()`,
    );
    await waitFor(
      `(() => { const c = document.querySelector('#agent-panel-threads [data-thread-id=${JSON.stringify(threadId)}]');
        return c && c.textContent.includes('resolved') &&
          !!c.querySelector('[data-action="reopen-thread"]'); })()`,
      "resolved status + reopen action",
    );
    let { body } = await api("GET", `/api/jobs/${JOB_ID}/threads`);
    expect(body.threads[0].status).toBe("resolved");

    await evalJs(
      `document.querySelector('#agent-panel-threads [data-thread-id=${JSON.stringify(threadId)}] [data-action="reopen-thread"]').click()`,
    );
    await waitFor(
      `(() => { const c = document.querySelector('#agent-panel-threads [data-thread-id=${JSON.stringify(threadId)}]');
        return c && !!c.querySelector('[data-action="resolve-thread"]'); })()`,
      "reopened status + resolve action",
    );
    ({ body } = await api("GET", `/api/jobs/${JOB_ID}/threads`));
    expect(body.threads[0].status).toBe("open");

    await evalJs(`(() => {
      const card = document.querySelector('#agent-panel-threads [data-thread-id=${JSON.stringify(threadId)}]');
      const ta = card.querySelector('[data-role="thread-reply-body"]');
      ta.focus();
      ta.value = 'Thanks — keep the depth, note it in the packet.';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      card.querySelector('[data-action="reply-thread"]').click();
    })()`);
    await waitFor(
      `document.getElementById('agent-panel-threads').textContent.includes('keep the depth')`,
      "panel reply rendered",
    );
    ({ body } = await api("GET", `/api/jobs/${JOB_ID}/threads`));
    const last = body.threads[0].messages[body.threads[0].messages.length - 1];
    expect(last.body).toContain("keep the depth");
    expect(last.author).toBe("Brandon");
  }, 60000);

  test.skipIf(!HAVE_BENCH)("keyboard: focus part anchor + Enter opens composer; cancel closes it", async () => {
    await evalJs(
      `document.querySelector('[data-anchor-id="part/P01_P01"]').focus()`,
    );
    const focused = await evalJs(
      `document.activeElement.getAttribute('data-anchor-id')`,
    );
    expect(focused).toBe("part/P01_P01");
    await send("Input.dispatchKeyEvent", {
      type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13,
    });
    await send("Input.dispatchKeyEvent", {
      type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13,
    });
    await waitFor(
      `(() => { const c = document.querySelector('#agent-panel [data-role="thread-composer"]');
        return c && c.getAttribute('data-anchor-id') === 'part/P01_P01'; })()`,
      "composer bound to part anchor via keyboard",
    );
    await evalJs(`document.querySelector('[data-action="cancel-thread"]').click()`);
    await waitFor(
      `!document.querySelector('#agent-panel [data-role="thread-composer"]')`,
      "composer cancelled",
    );
    const { body } = await api("GET", `/api/jobs/${JOB_ID}/threads`);
    expect(body.threads).toHaveLength(1); // cancel created nothing
  }, 60000);

  test.skipIf(!HAVE_BENCH)("reload + reopen job: thread list identical", async () => {
    const beforeText = await threadCardText();
    expect(beforeText).toContain(POCKET_ANCHOR);
    await send("Page.reload");
    await waitFor(`document.querySelectorAll('#tab-nav [role="tab"]').length >= 5`, "tab nav after reload");
    await openBenchJob();
    await waitFor(
      `!!document.querySelector('#agent-panel-threads [data-thread-id=${JSON.stringify(threadId)}]')`,
      "thread card after reload",
      12000,
    );
    expect(await threadCardText()).toBe(beforeText);
  }, 60000);

  test.skipIf(!HAVE_BENCH)("orphaned thread shown named, never re-pointed; no page exceptions", async () => {
    for (const file of ["job.json", "manifest.json"]) {
      const p = join(JOB_DIR, file);
      writeFileSync(
        p,
        readFileSync(p, "utf-8").replaceAll(
          "P01_P01__POCKET_D6.00", "P01_P01__POCKET_D6.50",
        ),
      );
    }
    const text = await waitFor(
      `(() => { const c = document.querySelector('#agent-panel-threads [data-thread-id=${JSON.stringify(threadId)}]');
        return c && c.textContent.includes('anchor_orphaned') ? c.textContent : ''; })()`,
      "orphaned thread named in panel",
      12000,
    );
    expect(text).toContain(POCKET_ANCHOR); // original snapshot
    expect(text).not.toContain("pocket/P01_P01__POCKET_D6.50");
    expect(pageExceptions).toEqual([]);
  }, 60000);
});
