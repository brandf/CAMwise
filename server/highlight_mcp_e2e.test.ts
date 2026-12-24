// server/highlight_mcp_e2e.test.ts — highlight MCP tool +
// Design-tab pageSetField coverage (v428highlightmcp) E2E leg.
//
// Census on base v4 9fa86908: tools/list has no highlight tool
// (V5.5 highlights HTTP/panel only); PAGE_FIELDS is run-form
// only, Design fields design_source/design_program unreachable
// via pageSetField. Contract: agent creates/supersedes/
// dismisses/lists highlights via external MCP client, panel
// renders bound to anchor, hostile text textContent-only, job
// outputs byte-unchanged (only highlights.json +
// activity.jsonl written), activity log records calls;
// pageSetField on Design fields is Ask-tier (deny leaves value
// unchanged, approve applies via .value only), design buttons
// refuse tool_never_allowed by name.
//
// E2E LEG (Brandon Dec 23): real server + external MCP client
// (probe --script, stdio) + headless Chromium, bench container
// copied read-only (excl sim); absent fixture = named skip.
// Scratch under TMPDIR or ~/workspace/tmp-scratch — /tmp never.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test server/highlight_mcp_e2e.test.ts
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
const SCRATCH = join(SCRATCH_ROOT, `v428highlightmcp-e2e-${process.pid}`);
const HOME = join(SCRATCH, "home");
const TMP = join(SCRATCH, "tmp");
const JOBS = join(HOME, "jobs");
const PORT = 25000 + (process.pid % 9000);
const DEBUG_PORT = PORT + 10000;
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME =
  process.env.CHROME ??
  join(homedir(), ".cache/ms-playwright/chromium-1255/chrome-linux64/chrome");
const BENCH_JOB = join(REPO, "docs-v4", "bench", "runs", "jobs", "container");
const HAVE_BENCH = existsSync(join(BENCH_JOB, "job.json"));
const SKIP = HAVE_BENCH ? "" : " (bench container fixture absent — copy it in read-only)";
const JOB_ID = "20261224-020000-highlightmcp-fixture";
const JOB_DIR = join(JOBS, JOB_ID);
const POCKET_ANCHOR = "pocket/P01_P01__POCKET_D6.00";
const HOSTILE = `<img src=x onerror="window.__highlightXss=1"> pocket floor too deep`;
const ids: Record<string, string> = {};
let hashBefore: Map<string, string>;


const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let serverProc: ReturnType<typeof Bun.spawn> | null = null;
let chromeProc: ReturnType<typeof Bun.spawn> | null = null;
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
  if (!existsSync(CHROME)) {
    throw new Error(`highlight_e2e_chrome_missing: no Chromium at ${CHROME} (set CHROME)`);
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



const BOTTOM_PROGRAM = join(
  REPO, "lib", "design", "programs", "container-bottom.brep.ts");

interface ProbeRun {
  proc: ReturnType<typeof Bun.spawn>;
  done: Promise<{ exit: number; lines: any[] }>;
  exited: () => boolean;
}
function spawnProbe(label: string, script: any[]): ProbeRun {
  const scriptPath = join(SCRATCH, `mcp-${label}.json`);
  writeFileSync(scriptPath, JSON.stringify(script));
  const proc = Bun.spawn(
    [process.execPath, join(REPO, "scripts", "mcp-client-probe.ts"),
      "--transport", "stdio", "--script", scriptPath,
      "--timeout-ms", "180000"],
    { cwd: REPO, stdout: "pipe", stderr: "pipe",
      env: { ...process.env, TMPDIR: TMP, MLDXF_HOME: HOME } },
  );
  let isExited = false;
  const done = (async () => {
    const stdout = await new Response(proc.stdout).text();
    const exit = await proc.exited;
    isExited = true;
    return { exit, lines: stdout.trim().split("\n").filter(Boolean)
      .map((l) => JSON.parse(l)) };
  })();
  return { proc, done, exited: () => isExited };
}
async function probeCall(label: string, call: any): Promise<any> {
  const { exit, lines } = await spawnProbe(label, [call]).done;
  expect(exit).toBe(0);
  return lines.find((l: any) => l.tool === call.name);
}
async function waitApproval(tool: string): Promise<any> {
  return waitFor(
    `(() => { const c = document.querySelector('.agent-panel-approval');
      return c && c.textContent.includes(${JSON.stringify(tool)})
        ? { id: c.dataset.approvalId, text: c.textContent } : null; })()`,
    `panel approval card for ${tool}`, 20000);
}
const designField = (name: string) => evalJs(
  `(() => { const n = document.querySelector('[name="${name}"]');
    return n ? n.value : null; })()`);

describe(`highlight MCP + design pageSetField${SKIP}`, () => {
  test.skipIf(!HAVE_BENCH)(
    "agent highlight via MCP renders bound to anchor; supersede/dismiss/list; outputs unchanged",
    async () => {
      await openBenchJob();
      const before = hashTree(JOB_DIR);
      // Listed with auto tier.
      const listRun = spawnProbe("hl-list-tools", [
        { name: "highlight", arguments: { jobDir: JOB_DIR, action: "list" } },
      ]);
      const listDone = await listRun.done;
      const tools = (listDone.lines.find((l: any) => l.event === "tools")
        ?.tools ?? []) as any[];
      expect(tools.find((t) => t.name === "highlight")?.confirmationTier)
        .toBe("auto");
      expect(listDone.lines.find((l: any) => l.tool === "highlight")?.ok)
        .toBe(true);

      const created = await probeCall("hl-create", {
        name: "highlight",
        arguments: {
          jobDir: JOB_DIR, action: "create", anchorId: POCKET_ANCHOR,
          intent: "problem", message: HOSTILE,
        },
      });
      expect(created.ok).toBe(true);
      const firstId = created.structured.highlight.id;
      expect(created.structured.highlight.anchor.id).toBe(POCKET_ANCHOR);
      await waitFor(
        `document.querySelector('#agent-panel-highlights [data-highlight-id=${JSON.stringify(firstId)}]')` +
        `?.textContent.includes('pocket floor too deep')`,
        "highlight card in panel", 15000);
      await waitFor(
        `document.querySelector('#tab-main [data-anchor-id=${JSON.stringify(POCKET_ANCHOR)}]')` +
        `?.getAttribute('data-agent-highlight') === 'problem'`,
        "highlight decoration on anchor", 15000);
      // Hostile text is literal, never markup.
      expect(await evalJs(
        `document.querySelectorAll('#agent-panel-highlights img').length`,
      )).toBe(0);
      expect(await evalJs(`window.__highlightXss || 0`)).toBe(0);

      const superseding = await probeCall("hl-supersede", {
        name: "highlight",
        arguments: {
          jobDir: JOB_DIR, action: "create", anchorId: POCKET_ANCHOR,
          intent: "suggest", message: "try EM3.17 here",
        },
      });
      expect(superseding.ok).toBe(true);
      expect(superseding.structured.highlight.supersedes).toBe(firstId);
      const secondId = superseding.structured.highlight.id;
      await waitFor(
        `!document.querySelector('#agent-panel-highlights [data-highlight-id=${JSON.stringify(firstId)}]')` +
        ` && !!document.querySelector('#agent-panel-highlights [data-highlight-id=${JSON.stringify(secondId)}]')`,
        "superseded card replaced", 15000);
      await waitFor(
        `document.querySelector('#tab-main [data-anchor-id=${JSON.stringify(POCKET_ANCHOR)}]')` +
        `?.getAttribute('data-agent-highlight') === 'suggest'`,
        "suggest decoration", 15000);

      // Refusals by name.
      const refusals = spawnProbe("hl-refusals", [
        { name: "highlight", arguments: { jobDir: JOB_DIR, action: "explode" } },
        { name: "highlight", arguments: { jobDir: JOB_DIR, action: "create", anchorId: POCKET_ANCHOR, intent: "shout" } },
        { name: "highlight", arguments: { jobDir: JOB_DIR, action: "create", anchorId: "pocket/nope", intent: "show" } },
        { name: "highlight", arguments: { jobDir: JOB_DIR, action: "dismiss", highlightId: "highlight-999" } },
      ]);
      const refusalDone = await refusals.done;
      expect(refusalDone.lines.filter((l: any) => l.tool)
        .map((l: any) => l.structured?.error)).toEqual([
        "highlight_action_unknown", "highlight_intent_unknown",
        "anchor_unknown", "highlight_not_found",
      ]);

      const dismissed = await probeCall("hl-dismiss", {
        name: "highlight",
        arguments: { jobDir: JOB_DIR, action: "dismiss", highlightId: secondId },
      });
      expect(dismissed.ok).toBe(true);
      expect(dismissed.structured.highlight.status).toBe("dismissed");
      await waitFor(
        `!document.querySelector('#agent-panel-highlights [data-highlight-id=${JSON.stringify(secondId)}]')`,
        "dismissed card gone", 15000);
      await waitFor(
        `(() => { const n = document.querySelector('#tab-main [data-anchor-id=${JSON.stringify(POCKET_ANCHOR)}]');
          return n && !n.hasAttribute('data-agent-highlight'); })()`,
        "decoration cleared", 15000);

      // Activity log records the highlight calls.
      const activity = readFileSync(join(JOB_DIR, "activity.jsonl"), "utf-8")
        .trim().split("\n").map((l) => JSON.parse(l))
        .filter((e: any) => e.tool === "highlight");
      expect(activity.length).toBeGreaterThanOrEqual(7);
      expect(activity.filter((e: any) => e.error === null).length)
        .toBeGreaterThanOrEqual(4);
      expect(activity.every((e: any) => e.tier === "auto")).toBe(true);

      // Job outputs byte-unchanged: only highlights/activity added.
      const after = hashTree(JOB_DIR);
      const changed = [...after.keys()]
        .filter((k) => before.get(k) !== after.get(k)).sort();
      expect(changed).toEqual(["activity.jsonl", "highlights.json"]);
      expect([...before.keys()].filter((k) => !after.has(k))).toEqual([]);
      expect(pageExceptions).toEqual([]);
    }, 180000);

  test.skipIf(!HAVE_BENCH)(
    "pageSetField on Design fields: deny unchanged, approve applies, never actions refused",
    async () => {
      const nav = await probeCall("design-nav",
        { name: "pageNavigate", arguments: { tab: "design" } });
      expect(nav.ok).toBe(true);
      await waitFor(`!!document.querySelector('[name="design_source"]')`,
        "design source field", 15000);
      expect(await designField("design_source")).toBe("");

      // Deny leaves the value unchanged.
      const denied = spawnProbe("design-deny", [
        { name: "pageSetField", arguments: {
          control: "design_source", value: "/nope/x.brep.ts", confirm: true } },
      ]);
      const denyCard = await waitApproval("pageSetField");
      expect(denyCard.text).toContain("design_source");
      await sleep(600);
      expect(denied.exited()).toBe(false);
      expect(await designField("design_source")).toBe("");
      await evalJs(
        `document.querySelector('.agent-panel-approval[data-approval-id="${denyCard.id}"] [data-action="deny"]').click()`);
      const deniedDone = await denied.done;
      expect(deniedDone.lines.find((l: any) => l.tool === "pageSetField")
        ?.structured?.error).toBe("confirmation_denied");
      expect(await designField("design_source")).toBe("");

      // Hostile design_source refused before any approval prompt.
      const hostile = await probeCall("design-hostile", {
        name: "pageSetField",
        arguments: { control: "design_source",
          value: "<script>alert(1)</script>", confirm: true },
      });
      expect(hostile.structured?.error).toBe("page_value_invalid");
      expect(await evalJs(
        `!!document.querySelector('.agent-panel-approval')`)).toBe(false);

      // Approve applies.
      const approved = spawnProbe("design-approve", [
        { name: "pageSetField", arguments: {
          control: "design_source", value: BOTTOM_PROGRAM, confirm: true } },
      ]);
      const approveCard = await waitApproval("pageSetField");
      expect(approveCard.text).toContain("container-bottom.brep.ts");
      await evalJs(
        `document.querySelector('.agent-panel-approval[data-approval-id="${approveCard.id}"] [data-action="approve"]').click()`);
      const approvedDone = await approved.done;
      const approvedCall = approvedDone.lines
        .find((l: any) => l.tool === "pageSetField");
      expect(approvedCall?.ok).toBe(true);
      expect(approvedCall?.structured?.state?.fields?.design_source)
        .toBe(BOTTOM_PROGRAM);
      expect(await designField("design_source")).toBe(BOTTOM_PROGRAM);

      // Brandon loads it (design-load is never an agent action).
      await evalJs(
        `document.querySelector('[data-role="design-load"]').click()`);
      await waitFor(`!!document.querySelector('[name="design_program"]')`,
        "design program editor", 60000);
      const programBefore = await designField("design_program");
      expect(programBefore).toContain("partName");

      // Agent proposes a program draft (hostile comment text is
      // program text: .value only, never markup). Card names
      // size, not the program body. Never Apply in this leg.
      const draft = `// agent draft <img src=x onerror="window.__designXss=1">\n`
        + programBefore;
      const draftRun = spawnProbe("design-program", [
        { name: "pageSetField", arguments: {
          control: "design_program", value: draft, confirm: true } },
      ]);
      const draftCard = await waitApproval("pageSetField");
      expect(draftCard.text).toContain("design_program");
      expect(draftCard.text).toContain(`${draft.length} chars`);
      expect(draftCard.text).not.toContain("partName");
      await evalJs(
        `document.querySelector('.agent-panel-approval[data-approval-id="${draftCard.id}"] [data-action="approve"]').click()`);
      const draftDone = await draftRun.done;
      expect(draftDone.lines.find((l: any) => l.tool === "pageSetField")?.ok)
        .toBe(true);
      expect(await designField("design_program")).toBe(draft);
      expect(await evalJs(`window.__designXss || 0`)).toBe(0);
      expect(await evalJs(
        `document.querySelectorAll('#tab-main img').length`)).toBe(0);

      // pageState carries design fields as facts.
      const state = await probeCall("design-state",
        { name: "pageState", arguments: {} });
      expect(state.ok).toBe(true);
      expect(state.structured.state.tab).toBe("design");
      expect(state.structured.state.fields.design_source)
        .toBe(BOTTOM_PROGRAM);

      // Design buttons are never-tier page actions, by name,
      // never offered for approval.
      const never = spawnProbe("design-never", [
        { name: "pageTrigger", arguments: { action: "design-load", confirm: true } },
        { name: "pageTrigger", arguments: { action: "design-edit-apply", confirm: true } },
        { name: "pageTrigger", arguments: { action: "design-send-job-prep", confirm: true } },
      ]);
      const neverDone = await never.done;
      expect(neverDone.lines.filter((l: any) => l.tool)
        .map((l: any) => l.structured?.error)).toEqual([
        "tool_never_allowed", "tool_never_allowed", "tool_never_allowed",
      ]);
      expect(await evalJs(
        `!!document.querySelector('.agent-panel-approval')`)).toBe(false);
      expect(pageExceptions).toEqual([]);
    }, 240000);
});
