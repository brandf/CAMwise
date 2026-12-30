// server/highlight_e2e.test.ts — V5.5 highlight intents
// (v428highlight) E2E leg.
//
// Verify-first on base 114dda45 (= v4 HEAD): anchors + thread
// UI landed, but the agent cannot point at a control/row/
// preview feature — no highlight API, no panel/page rendering
// (grep clean in lib/app, server.ts, agent-panel.ts).
//
// Contract this leg pins (M2 implements it):
//   - POST /api/jobs/:id/highlights {anchor_id, intent,
//     message, author} for intents show/problem/changed/
//     suggest; unknown anchor anchor_unknown (404), unknown
//     intent highlight_intent_unknown (400), by name.
//   - Each active highlight renders in the agent panel
//     (#agent-panel-highlights card: intent, anchor id,
//     message textContent-only) AND decorates its anchored
//     element in place (data-agent-highlight=<intent> on the
//     part/clamp SVG hook, feature chip, layout-preview
//     control). An anchor with no rendered element on this
//     page (control/view3d on the Jobs tab — 3D objects carry
//     no anchor yet) is named highlight_target_unsupported on
//     its card, never re-pointed at something else.
//   - Supersede: new highlight on same anchor replaces the
//     active one, named on the card (supersedes <id>), old
//     reads superseded via API, decoration updates.
//   - Dismiss from the panel clears card + decoration;
//     re-dismiss refuses highlight_not_active (409).
//   - Job dir unchanged except highlights.json (hash tree).
//   - Reload + reopen: active cards + decorations identical
//     (re-derived from highlights.json via API — honest state).
//   - Orphaned anchor shown named anchor_orphaned on the
//     original snapshot; the renamed feature is NOT decorated.
//
// Real server + headless Chromium via CDP (thread_ui pattern)
// + bench container job copy (fixture read-only, copied in
// excl. sim; absent fixture = named skip; no Chromium =
// named failure, never silent). Scratch under TMPDIR env or
// ~/workspace/tmp-scratch.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test server/highlight_e2e.test.ts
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
const SCRATCH = join(SCRATCH_ROOT, `v428highlight-e2e-${process.pid}`);
const HOME = join(SCRATCH, "home");
const TMP = join(SCRATCH, "tmp");
const JOBS = join(HOME, "jobs");
const PORT = 21000 + (process.pid % 9000);
const BASE = `http://127.0.0.1:${PORT}`;
const BENCH_JOB = join(REPO, "docs-v4", "bench", "runs", "jobs", "container");
const HAVE_BENCH = existsSync(join(BENCH_JOB, "job.json"));
const SKIP = HAVE_BENCH ? "" : " (bench container fixture absent — copy it in read-only)";
const JOB_ID = "20261223-180000-highlight-fixture";
const JOB_DIR = join(JOBS, JOB_ID);
const POCKET_ANCHOR = "pocket/P01_P01__POCKET_D6.00";
const HOSTILE = `<img src=x onerror="window.__highlightXss=1"> pocket floor too deep`;
const ids: Record<string, string> = {};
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


beforeAll(async () => {
  if (!HAVE_BENCH) return;
  if (!existsSync(resolveChromePath())) {
    throw new Error(`highlight_e2e_chrome_missing: no Chromium at ${resolveChromePath()} (set CHROME)`);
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

  chrome = await launchChromeE2e({
    name: "highlight_e2e", scratch: SCRATCH,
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


function cardText(id: string): Promise<string> {
  return evalJs(`(() => {
    const card = document.querySelector(
      '#agent-panel-highlights [data-highlight-id=${JSON.stringify(id)}]');
    return card ? card.textContent.replace(/\\s+/g, ' ').trim() : '';
  })()`);
}
function decoration(anchorId: string): Promise<string | null> {
  return evalJs(`(() => {
    const n = document.querySelector(
      '#tab-main [data-anchor-id=${JSON.stringify(anchorId)}]');
    return n ? n.getAttribute('data-agent-highlight') : 'no-element';
  })()`);
}
async function postHighlight(anchor: string, intent: string, message: string) {
  return api("POST", `/api/jobs/${JOB_ID}/highlights`,
    { anchor_id: anchor, intent, message, author: "agent" });
}

describe(`highlight intents (V5.5)${SKIP}`, () => {
  test.skipIf(!HAVE_BENCH)("each intent renders on its anchor; hostile literal; only highlights.json written", async () => {
    await openBenchJob();
    hashBefore = hashTree(JOB_DIR);

    const badAnchor = await postHighlight("pocket/NOPE", "show", "x");
    expect(badAnchor.status).toBe(404);
    expect(badAnchor.body.error).toBe("anchor_unknown");
    const badIntent = await postHighlight(POCKET_ANCHOR, "explode", "x");
    expect(badIntent.status).toBe(400);
    expect(badIntent.body.error).toBe("highlight_intent_unknown");

    const cases: [string, string, string][] = [
      ["show", "part/P01_P01", "this part first"],
      ["problem", POCKET_ANCHOR, HOSTILE],
      ["changed", "clamp/test-tt-clamp@70,84", "clamp moved here"],
      ["suggest", "control/layout-preview", "check the layout"],
    ];
    for (const [intent, anchor, message] of cases) {
      const r = await postHighlight(anchor, intent, message);
      expect(r.status).toBe(201);
      expect(r.body.highlight.intent).toBe(intent);
      expect(r.body.highlight.status).toBe("active");
      ids[intent] = r.body.highlight.id;
    }
    // Unsupported on this page: view3d control not rendered on Jobs tab.
    const view = await postHighlight("control/view3d", "show", "see 3D");
    expect(view.status).toBe(201);
    ids.view3d = view.body.highlight.id;

    await waitFor(
      `document.querySelectorAll('#agent-panel-highlights [data-highlight-id]').length >= 5`,
      "five highlight cards in panel", 12000);
    for (const [intent, anchor] of cases) {
      const text = await cardText(ids[intent]!);
      expect(text).toContain(intent);
      expect(text).toContain(anchor);
    }
    expect(await cardText(ids.problem!)).toContain(HOSTILE);
    const hostile = await evalJs(`(() => ({
      imgs: document.querySelectorAll('#agent-panel-highlights img').length,
      xss: window.__highlightXss || 0,
    }))()`);
    expect(hostile.imgs).toBe(0);
    expect(hostile.xss).toBe(0);
    // Decorations in place on the anchored elements.
    // Part shape carries the pocket problem highlight too
    // (v429approvalcards) and problem outranks the part's
    // own show intent on the shared shape.
    expect(await decoration("part/P01_P01")).toBe("problem");
    expect(await decoration(POCKET_ANCHOR)).toBe("problem");
    expect(await decoration("clamp/test-tt-clamp@70,84")).toBe("changed");
    const layout = await evalJs(`(() => {
      const n = document.querySelector('#tab-main [data-role="layout-preview"]');
      return n ? n.getAttribute('data-agent-highlight') : 'no-element';
    })()`);
    expect(layout).toBe("suggest");
    // Benign unsupported-on-this-tab: plain-language note,
    // never a red raw-code error, never re-pointed
    // (v429approvalcards).
    const viewText = await cardText(ids.view3d!);
    expect(viewText).not.toContain("highlight_target_unsupported");
    expect(viewText).toContain("Not marked on this tab");
    expect(viewText).toContain("control/view3d");
    const viewNote = await evalJs(`(() => {
      const c = document.querySelector(
        '#agent-panel-highlights [data-highlight-id=${JSON.stringify(ids.view3d)}]');
      return c ? {
        errors: c.querySelectorAll('.agent-panel-error').length,
        notes: c.querySelectorAll('.agent-panel-note').length,
      } : null;
    })()`);
    expect(viewNote).toEqual({ errors: 0, notes: 1 });

    const after = hashTree(JOB_DIR);
    const added = [...after.keys()].filter((k) => !hashBefore.has(k));
    const changed = [...hashBefore.keys()].filter((k) => after.get(k) !== hashBefore.get(k));
    expect(added).toEqual(["highlights.json"]);
    expect(changed).toEqual([]);
  }, 60000);

  test.skipIf(!HAVE_BENCH)("supersede replaces on same anchor, named; decoration updates", async () => {
    const r = await postHighlight(POCKET_ANCHOR, "changed", "depth fixed to D6.00");
    expect(r.status).toBe(201);
    expect(r.body.highlight.supersedes).toBe(ids.problem);
    ids.pocket2 = r.body.highlight.id;
    const text = await waitFor(
      `(() => { const c = document.querySelector(
          '#agent-panel-highlights [data-highlight-id=${JSON.stringify(ids.pocket2)}]');
        return c && c.textContent.includes('depth fixed') ? c.textContent : ''; })()`,
      "superseding card", 12000);
    expect(text).toContain(`supersedes ${ids.problem}`);
    // Old card gone from active rendering; API reads it superseded.
    expect(await cardText(ids.problem!)).toBe("");
    const { body } = await api("GET", `/api/jobs/${JOB_ID}/highlights`);
    const old = body.highlights.find((h: any) => h.id === ids.problem);
    expect(old.status).toBe("superseded");
    expect(old.superseded_by).toBe(ids.pocket2);
    await waitFor(
      `(() => { const n = document.querySelector(
          '#tab-main [data-anchor-id=${JSON.stringify(POCKET_ANCHOR)}]');
        return n && n.getAttribute('data-agent-highlight') === 'changed'; })()`,
      "decoration updated to changed", 12000);
  }, 60000);

  test.skipIf(!HAVE_BENCH)("dismiss from panel clears card + decoration; re-dismiss named", async () => {
    await evalJs(
      `document.querySelector('#agent-panel-highlights [data-highlight-id=${JSON.stringify(ids.show)}] [data-action="dismiss-highlight"]').click()`);
    await waitFor(
      `!document.querySelector('#agent-panel-highlights [data-highlight-id=${JSON.stringify(ids.show)}]')`,
      "show card dismissed", 12000);
    // The pocket highlight still marks its part in the 2D
    // layout (v429approvalcards: feature highlight decorates
    // the part shape, not only the chip below the fold).
    await waitFor(
      `(() => { const n = document.querySelector('#tab-main [data-anchor-id="part/P01_P01"]');
        return n && n.getAttribute('data-agent-highlight') === 'changed'; })()`,
      "part shape marked by pocket highlight", 12000);
    const again = await api("POST",
      `/api/jobs/${JOB_ID}/highlights/${ids.show}/dismiss`, { author: "Brandon" });
    expect(again.status).toBe(409);
    expect(again.body.error).toBe("highlight_not_active");
    const { body } = await api("GET", `/api/jobs/${JOB_ID}/highlights`);
    expect(body.highlights.find((h: any) => h.id === ids.show).status)
      .toBe("dismissed");
    // Dismiss the unsupported view3d highlight via API too.
    const dv = await api("POST",
      `/api/jobs/${JOB_ID}/highlights/${ids.view3d}/dismiss`, { author: "Brandon" });
    expect(dv.status).toBe(200);
  }, 60000);

  test.skipIf(!HAVE_BENCH)("reload + reopen: active cards + decorations identical", async () => {
    const beforeText = await cardText(ids.pocket2!);
    expect(beforeText).toContain(POCKET_ANCHOR);
    await send("Page.reload");
    await waitFor(`document.querySelectorAll('#tab-nav [role="tab"]').length >= 5`, "tab nav after reload");
    await openBenchJob();
    await waitFor(
      `!!document.querySelector('#agent-panel-highlights [data-highlight-id=${JSON.stringify(ids.pocket2)}]')`,
      "highlight card after reload", 12000);
    expect(await cardText(ids.pocket2!)).toBe(beforeText);
    await waitFor(
      `(() => { const n = document.querySelector(
          '#tab-main [data-anchor-id=${JSON.stringify(POCKET_ANCHOR)}]');
        return n && n.getAttribute('data-agent-highlight') === 'changed'; })()`,
      "decoration after reload", 12000);
    // Dismissed/superseded stay gone after reload (honest state).
    expect(await cardText(ids.show!)).toBe("");
    expect(await cardText(ids.problem!)).toBe("");
  }, 60000);

  test.skipIf(!HAVE_BENCH)("orphaned highlight named, renamed feature not decorated; no page exceptions", async () => {
    for (const file of ["job.json", "manifest.json"]) {
      const p = join(JOB_DIR, file);
      writeFileSync(p, readFileSync(p, "utf-8").replaceAll(
        "P01_P01__POCKET_D6.00", "P01_P01__POCKET_D6.50"));
    }
    const text = await waitFor(
      `(() => { const c = document.querySelector(
          '#agent-panel-highlights [data-highlight-id=${JSON.stringify(ids.pocket2)}]');
        return c && c.textContent.includes('anchor_orphaned') ? c.textContent : ''; })()`,
      "orphaned highlight named in panel", 12000);
    expect(text).toContain(POCKET_ANCHOR);
    expect(text).not.toContain("pocket/P01_P01__POCKET_D6.50");
    await waitFor(
      `(() => { const renamed = document.querySelector(
            '#tab-main [data-anchor-id="pocket/P01_P01__POCKET_D6.50"]');
          const stale = document.querySelector(
            '#tab-main [data-anchor-id=${JSON.stringify(POCKET_ANCHOR)}]');
          const part = document.querySelector(
            '#tab-main [data-anchor-id="part/P01_P01"]');
          return (!renamed || !renamed.hasAttribute('data-agent-highlight')) &&
            (!stale || !stale.hasAttribute('data-agent-highlight')) &&
            (!part || !part.hasAttribute('data-agent-highlight')); })()`,
      "renamed/stale pocket + part shape not decorated", 12000);
    expect(pageExceptions).toEqual([]);
  }, 60000);
});
