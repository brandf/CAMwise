// server/design_tab_e2e.test.ts — V5.8a Design tab (v428designtab)
// E2E leg (Brandon Dec 23).
//
// Verify-first on base ad0d4ea4 (= v4 HEAD): no Design tab in
// the shell, no /api/design endpoints; STEP loading lives in
// Job Prep and design programs have no surface to select on.
//
// Contract this leg pins (M2 implements it), real server +
// headless Chromium + bench container job copy (fixture
// read-only, copied in excl. sim; absent fixture = named skip;
// no Chromium = named failure, never silent):
//   - A Design tab loads a STEP (bench container input: parts
//     P01_P01/P02_P02, classify naming) and the bench container
//     .brep.ts program (part Bottom) through
//     POST /api/design/load, lists parts as data-role="part"
//     buttons carrying data-anchor-id part/<name>, and mounts
//     the reused 3D view (data-role="design-view3d").
//   - Selecting Bottom posts the selection fact
//     (POST /api/design/selection); the readout and
//     GET /api/design/selection name part/Bottom; after a page
//     reload the Design tab re-derives the same anchor and
//     shows it selected — identical, not an index.
//   - Corrupt program and unknown source refuse by name in the
//     tab (design_program_invalid / design_source_unknown),
//     selection unchanged; unknown anchor via API refuses
//     anchor_unknown.
//   - Viewing/selecting mutates no job output: the bench job
//     dir hash tree is byte-identical after the whole leg.
//
// Scratch under TMPDIR env or ~/workspace/tmp-scratch.
// Run: TMPDIR=~/workspace/tmp-scratch bun test server/design_tab_e2e.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  launchChromeE2e, resolveChromePath, type ChromeE2e,
} from "./chrome-e2e";
import { createHash } from "node:crypto";
import {
  chmodSync, cpSync, existsSync, mkdirSync, readFileSync,
  readdirSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";

const REPO = join(import.meta.dir, "..");
const SCRATCH_ROOT =
  process.env.TMPDIR ?? join(REPO, "..", "tmp-scratch");
const SCRATCH = join(SCRATCH_ROOT, `v428designtab-e2e-${process.pid}`);
const HOME = join(SCRATCH, "home");
const TMP = join(SCRATCH, "tmp");
const JOBS = join(HOME, "jobs");
const PORT = 21000 + (process.pid % 9000);
const BASE = `http://127.0.0.1:${PORT}`;
const BENCH_JOB = join(REPO, "docs-v4", "bench", "runs", "jobs", "container");
const HAVE_BENCH = existsSync(join(BENCH_JOB, "job.json"));
const SKIP = HAVE_BENCH ? "" : " (bench container fixture absent — copy it in read-only)";
const JOB_ID = "20261223-190000-designtab-fixture";
const JOB_DIR = join(JOBS, JOB_ID);
const BOTTOM_PROGRAM = join(
  REPO, "lib", "design", "programs", "container-bottom.brep.ts");
let hashBefore: Map<string, string>;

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

async function waitFor(expression: string, what: string, timeoutMs = 30000): Promise<any> {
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

async function openDesignTab(): Promise<void> {
  await waitFor(`!!document.getElementById('tab-design')`, "design tab");
  await evalJs(`document.getElementById('tab-design').click()`);
  await waitFor(
    `!!document.querySelector('[data-role="design-source"]')`,
    "design source input");
}

async function loadSource(path: string): Promise<void> {
  await evalJs(`(() => {
    const input = document.querySelector('[data-role="design-source"]');
    input.value = ${JSON.stringify(path)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('[data-role="design-load"]').click();
  })()`);
}

function partAnchors(): Promise<string[]> {
  return evalJs(`[...document.querySelectorAll(
    '#tab-main [data-role="part"][data-anchor-id]')]
    .map((n) => n.getAttribute('data-anchor-id'))`);
}

function selectionText(): Promise<string> {
  return evalJs(`(() => {
    const n = document.querySelector('[data-role="design-selection"]');
    return n ? n.textContent.replace(/\\s+/g, ' ').trim() : '';
  })()`);
}

beforeAll(async () => {
  if (!HAVE_BENCH) return;
  if (!existsSync(resolveChromePath())) {
    throw new Error(`design_tab_e2e_chrome_missing: no Chromium at ${resolveChromePath()} (set CHROME)`);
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
  hashBefore = hashTree(JOB_DIR);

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

  chrome = await launchChromeE2e({
    name: "design_tab_e2e", scratch: SCRATCH,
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
  await waitFor(`document.querySelectorAll('#tab-nav [role="tab"]').length >= 5`, "tab nav");
}, 90000);

afterAll(async () => {
  try { ws?.close(); } catch { /* already closed */ }
  serverProc?.kill();
  await Promise.allSettled([chrome?.kill(), serverProc?.exited]);
  rmSync(SCRATCH, { recursive: true, force: true });
});

describe(`design tab (V5.8a)${SKIP}`, () => {
  // v429designtabcopy M1: Dec 29 screenshots 11/16/17 — brand
  // reads "mldxf", Tools/Preferences carry stale V1/V2 copy,
  // and the Design tab first screen is a bare path input with
  // no guidance, example, status, editor, or preview.
  test.skipIf(!HAVE_BENCH)("brand is CAMwise; Design empty state guides + example loads verified solid with editor", async () => {
    expect(await evalJs(`document.title`)).toContain("CAMwise");
    expect(await evalJs(
      `document.querySelector('header h1').textContent`)).toBe("CAMwise");
    await openDesignTab();
    const empty = await evalJs(`(() => {
      const n = document.querySelector('[data-role="design-empty"]');
      return n ? n.textContent.replace(/\\s+/g, ' ') : '';
    })()`);
    expect(empty).toContain(".brep.ts");
    expect(empty).toContain("STEP");
    expect(empty.toLowerCase()).toContain("verified");
    await evalJs(
      `document.querySelector('[data-role="design-example"]').click()`);
    await waitFor(
      `!!document.querySelector('#tab-main [data-anchor-id="part/Bottom"]')`,
      "bundled example Bottom listed", 60000);
    const status = await evalJs(`(() => {
      const n = document.querySelector('[data-role="design-status"]');
      return n ? n.textContent.replace(/\\s+/g, ' ') : '';
    })()`);
    expect(status.toLowerCase()).toContain("verified");
    expect(status).toContain("mm³");
    expect(status).toContain("faces");
    // Preview sits above the editor; editor holds program text.
    expect(await evalJs(`(() => {
      const view = document.querySelector('[data-role="design-view3d"]');
      const ed = document.querySelector('[data-role="design-program"]');
      return !!view && !!ed &&
        !!(view.compareDocumentPosition(ed) &
          Node.DOCUMENT_POSITION_FOLLOWING) &&
        ed.value.includes('partName');
    })()`)).toBe(true);
    // Dirty draft is named and revert restores last-good text.
    await evalJs(`(() => {
      const ed = document.querySelector('[data-role="design-program"]');
      ed.value = ed.value + '\\n// draft tweak\\n';
      ed.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitFor(
      `(() => { const n = document.querySelector('[data-role="design-dirty"]');
        return n && n.textContent.toLowerCase().includes('unsaved'); })()`,
      "unsaved draft named");
    await evalJs(
      `document.querySelector('[data-role="design-revert"]').click()`);
    await waitFor(
      `!document.querySelector('[data-role="design-program"]')
        .value.includes('draft tweak')`,
      "revert restores last-good program");
  }, 120000);

  test.skipIf(!HAVE_BENCH)("no stale V1/V2 copy on Tools, Clamps & machine, Preferences", async () => {
    for (const tab of ["tools", "clamps-machine", "preferences"]) {
      await evalJs(`document.getElementById('tab-${tab}').click()`);
      await waitFor(
        `document.getElementById('tab-main').textContent.trim().length > 100`,
        `${tab} tab rendered`);
      await sleep(500);
      const text = await evalJs(
        `document.getElementById('tab-main').textContent`);
      for (const stale of [
        "advisory in V2", "V1 default", "(fixed in V2)",
        "informational in V2", "no drawing editor in V2", "Off in V2",
      ]) {
        expect(text).not.toContain(stale);
      }
    }
    await openDesignTab();
  }, 120000);

  test.skipIf(!HAVE_BENCH)("STEP load lists bench container parts; program load lists Bottom", async () => {
    await openDesignTab();
    await loadSource(join(JOB_DIR, "inputs", "input.step"));
    await waitFor(
      `document.querySelectorAll('#tab-main [data-role="part"][data-anchor-id]').length === 2`,
      "two STEP parts listed");
    expect(await partAnchors()).toEqual(["part/P01_P01", "part/P02_P02"]);
    expect(await evalJs(
      `!!document.querySelector('[data-role="design-view3d"]')`)).toBe(true);

    await loadSource(BOTTOM_PROGRAM);
    await waitFor(
      `!!document.querySelector('#tab-main [data-anchor-id="part/Bottom"]')`,
      "Bottom part listed");
    expect(await partAnchors()).toEqual(["part/Bottom"]);
    const label = await evalJs(
      `document.querySelector('#tab-main [data-anchor-id="part/Bottom"]').textContent`);
    expect(label).toContain("Bottom");
  }, 120000);

  test.skipIf(!HAVE_BENCH)("select Bottom: anchor fact identical in tab, API, and after reload", async () => {
    await evalJs(
      `document.querySelector('#tab-main [data-anchor-id="part/Bottom"]').click()`);
    await waitFor(
      `(() => { const n = document.querySelector('[data-role="design-selection"]');
        return n && n.textContent.includes('part/Bottom'); })()`,
      "selection readout names part/Bottom");
    expect(await evalJs(
      `document.querySelector('#tab-main [data-anchor-id="part/Bottom"]')
        .getAttribute('aria-pressed')`)).toBe("true");

    const viaApi = await api("GET", "/api/design/selection");
    expect(viaApi.status).toBe(200);
    expect(viaApi.body.selection.anchor_id).toBe("part/Bottom");
    expect(viaApi.body.selection.source).toBe(BOTTOM_PROGRAM);

    const bad = await api("POST", "/api/design/selection", {
      source: BOTTOM_PROGRAM, anchor_id: "part/Nope", author: "agent",
    });
    expect(bad.status).toBe(404);
    expect(bad.body.error).toBe("anchor_unknown");

    await send("Page.reload");
    await waitFor(
      `document.querySelectorAll('#tab-nav [role="tab"]').length >= 5`,
      "tab nav after reload");
    await openDesignTab();
    await waitFor(
      `!!document.querySelector('#tab-main [data-anchor-id="part/Bottom"]')`,
      "Bottom re-derived after reload", 60000);
    await waitFor(
      `(() => { const n = document.querySelector('[data-role="design-selection"]');
        return n && n.textContent.includes('part/Bottom'); })()`,
      "selection anchor identical after reload");
    expect(await evalJs(
      `document.querySelector('#tab-main [data-anchor-id="part/Bottom"]')
        .getAttribute('aria-pressed')`)).toBe("true");
    expect(await selectionText()).toContain("part/Bottom");
  }, 180000);

  test.skipIf(!HAVE_BENCH)("corrupt/unknown refused by name, selection + job bytes unchanged", async () => {
    const corrupt = join(SCRATCH, "corrupt.brep.ts");
    writeFileSync(corrupt, "export default function build( {\n");
    await loadSource(corrupt);
    await waitFor(
      `(() => { const n = document.querySelector('[data-role="design-error"]');
        return n && n.textContent.includes('design_program_invalid'); })()`,
      "corrupt program named in tab");
    expect(await selectionText()).toContain("part/Bottom");

    await loadSource(join(SCRATCH, "notes.txt"));
    await waitFor(
      `(() => { const n = document.querySelector('[data-role="design-error"]');
        return n && n.textContent.includes('design_source_unknown'); })()`,
      "unknown source named in tab");
    expect(await selectionText()).toContain("part/Bottom");

    const viaApi = await api("GET", "/api/design/selection");
    expect(viaApi.body.selection.anchor_id).toBe("part/Bottom");

    const after = hashTree(JOB_DIR);
    expect([...after.keys()].sort()).toEqual([...hashBefore.keys()].sort());
    for (const [rel, hash] of hashBefore) {
      expect(after.get(rel)).toBe(hash);
    }
    expect(pageExceptions).toEqual([]);
  }, 120000);
});
