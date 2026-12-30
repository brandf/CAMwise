// server/page_tools_e2e.test.ts — V5.6 page navigation/
// automation tools (v428pagetools) E2E leg.
//
// Verify-first on base 505f3f26 (= v4 HEAD, probe in
// tmp-scratch): tools/list is the ten library stage tools;
// pageState/pageNavigate/pageSetField/pageTrigger are unknown
// tool. The agent can call library stages and talk in the
// panel but cannot drive the page Brandon is looking at
// (navigate tabs, set a field, trigger plan), so page state
// and agent state diverge.
//
// Contract this leg pins (M2 implements it):
//   - MCP page tools over stable anchors/data-role controls:
//     pageState + pageNavigate (auto), pageSetField +
//     pageTrigger (confirm/Ask — confirm:true blocks for
//     panel approval, the card naming the exact proposal;
//     deny refuses confirmation_denied, page unchanged).
//     Never-tier page actions (serve/init/build-view3d)
//     refuse tool_never_allowed, never offered for approval.
//   - Unknown tab/control/action refuse by name
//     (page_tab_unknown / page_control_unknown /
//     page_action_unknown) and hostile values refuse
//     page_value_invalid — before any approval prompt, field
//     unchanged, never injected as markup/script.
//   - Agent navigates tabs, sets step_path + material,
//     triggers plan on a bench-container copy; rendered page
//     state and the resulting job dir match the manual
//     equivalent (same fields set by hand, Run clicked):
//     same parts/layers/tool-plan/layout/material/flags and
//     file list. A setField on a tab where the control is
//     not rendered refuses page_control_not_rendered by name.
//   - v429pagecontrol: that refusal lands BEFORE any approval
//     card (no approval wasted), with the true remedy — on
//     Job prep viewing a completed job (Setup form behind
//     Edit options) it names Edit options, never "navigate
//     to job-prep" while already there; on another tab it
//     names navigating to the control's tab.
//
// E2E LEG (Brandon Dec 23): real server + headless Chromium +
// external MCP client (probe --script, stdio), bench
// container copied read-only (excl sim); absent fixture =
// named skip, never a silent pass. Scratch under TMPDIR or
// ~/workspace/tmp-scratch — /tmp never. Chrome missing fails
// by name.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test server/page_tools_e2e.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  launchChromeE2e, resolveChromePath, type ChromeE2e,
} from "./chrome-e2e";
import {
  cpSync, existsSync, mkdirSync, readFileSync, readdirSync,
  rmSync, statSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";

const REPO = join(import.meta.dir, "..");
const SCRATCH_ROOT =
  process.env.TMPDIR ?? join(REPO, "..", "tmp-scratch");
const SCRATCH = join(SCRATCH_ROOT, `v428pagetools-e2e-${process.pid}`);
const HOME = join(SCRATCH, "home");
const TMP = join(SCRATCH, "tmp");
const JOBS = join(HOME, "jobs");
const PORT = 23000 + ((process.pid + 7000) % 8000);
const BASE = `http://127.0.0.1:${PORT}`;
const BENCH_JOB =
  process.env.CAMWISE_PAGETOOLS_JOB_DIR ??
  join(REPO, "docs-v4", "bench", "runs", "jobs", "container");
const HAVE_BENCH =
  existsSync(join(BENCH_JOB, "job.json")) &&
  existsSync(join(BENCH_JOB, "inputs", "input.step"));
const SKIP = HAVE_BENCH
  ? ""
  : " (bench container fixture absent — copy it in read-only)";
const MATERIAL = "300x170x12";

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

async function waitFor(expression: string, what: string, timeoutMs = 20000): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  let last: any;
  while (Date.now() < deadline) {
    last = await evalJs(expression).catch((e) => `eval-error: ${e.message}`);
    if (last) return last;
    await sleep(200);
  }
  throw new Error(`timed out waiting for ${what} (last: ${JSON.stringify(last)})`);
}

interface ProbeRun {
  proc: ReturnType<typeof Bun.spawn>;
  done: Promise<{ exit: number; lines: any[] }>;
  exited: () => boolean;
}

/** External MCP client process (probe --script, stdio). Not
 * awaited by the caller when the call must block on panel. */
function spawnProbe(label: string, script: any[]): ProbeRun {
  const scriptPath = join(SCRATCH, `mcp-${label}.json`);
  writeFileSync(scriptPath, JSON.stringify(script));
  const proc = Bun.spawn(
    [process.execPath, join(REPO, "scripts", "mcp-client-probe.ts"),
      "--transport", "stdio", "--script", scriptPath,
      "--timeout-ms", "180000"],
    {
      cwd: REPO, stdout: "pipe", stderr: "pipe",
      env: { ...process.env, TMPDIR: TMP, MLDXF_HOME: HOME },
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
    `panel approval card for ${tool}`,
  );
}

async function approveCard(id: string): Promise<void> {
  await evalJs(
    `document.querySelector('.agent-panel-approval[data-approval-id="${id}"] [data-action="approve"]').click()`,
  );
}

/** Await a probe that must refuse WITHOUT an approval card:
 * if a card appears, deny it (cleanup) and return it so the
 * caller can assert none was offered. */
async function probeNoApproval(run: ProbeRun): Promise<{ card: any; lines: any[] }> {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const card = await evalJs(
      `(() => { const c = document.querySelector('.agent-panel-approval');
        return c ? { id: c.dataset.approvalId, text: c.textContent } : null; })()`,
    ).catch(() => null);
    if (card) {
      await evalJs(
        `document.querySelector('.agent-panel-approval[data-approval-id="${card.id}"] [data-action="deny"]').click()`,
      ).catch(() => null);
      const { lines } = await run.done;
      return { card, lines };
    }
    if (run.exited()) {
      const { lines } = await run.done;
      return { card: null, lines };
    }
    await sleep(200);
  }
  throw new Error("probe neither finished nor offered an approval card");
}

const fieldValue = (name: string) =>
  evalJs(`(() => { const n = document.querySelector('[data-role="run-form"] [name="${name}"]');
    return n ? n.value : null; })()`);

const currentTab = () =>
  evalJs(`document.querySelector('#tab-nav [role="tab"][aria-selected="true"]')?.id ?? null`);

/** Wait until the page reports a completed run for a job id
 * other than `notId`; returns the new job id from the hash. */
async function waitRunComplete(notId: string | null, timeoutMs = 240000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < deadline) {
    const seen = await evalJs(`(() => {
      const m = /#job=([^&]+)/.exec(location.hash);
      const st = document.querySelector('[data-role="status-line"]');
      return { job: m ? decodeURIComponent(m[1]) : null,
               status: st ? st.textContent : null };
    })()`).catch((e) => ({ job: null, status: `eval-error: ${e.message}` }));
    last = JSON.stringify(seen);
    if (seen.job && seen.job !== notId &&
        // v429jobstatus: a finished PLAN run reads its stage
        // ("Planned — no toolpaths yet"), never bare Complete.
        // Planned only: "Run complete" is the pre-loadJob
        // transient and must not satisfy the wait.
        /planned/i.test(seen.status ?? "") &&
        existsSync(join(JOBS, seen.job, "job.json"))) {
      return seen.job;
    }
    if (/failed|error/i.test(seen.status ?? "") && seen.job !== notId) {
      throw new Error(`run failed on page: ${last}`);
    }
    await sleep(1000);
  }
  throw new Error(`timed out waiting for run complete (last: ${last})`);
}

function jobSummary(jobId: string): any {
  const dir = join(JOBS, jobId);
  const job = JSON.parse(readFileSync(join(dir, "job.json"), "utf-8"));
  const files: string[] = [];
  const walk = (d: string, rel: string) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const r = rel ? `${rel}/${name}` : name;
      if (statSync(p).isDirectory()) walk(p, r);
      else if (r !== "activity.jsonl") files.push(r);
    }
  };
  walk(dir, "");
  return {
    files,
    material: job.material ?? null,
    suggested_material: job.suggested_material ?? null,
    parts: (job.parts ?? []).map((p: any) => ({
      name: p.name, footprint_mm: p.footprint_mm,
      height_mm: p.height_mm, x_mm: p.x_mm, y_mm: p.y_mm,
    })),
    layers: (job.layers ?? []).map((l: any) => ({
      layer: l.layer, operation: l.operation, part: l.part ?? null,
    })),
    layout: job.layout ?? null,
    chosen: job.tool_plan?.chosen ?? null,
    plans: (job.tool_plan?.plans ?? []).map((p: any) => ({
      id: p.id, total_seconds: p.total_seconds,
      cutting_seconds: p.cutting_seconds,
      change_seconds: p.change_seconds,
    })),
    flags: job.flags ?? [],
    cut_order: job.cut_order ?? [],
  };
}

beforeAll(async () => {
  if (!HAVE_BENCH) return;
  if (!existsSync(resolveChromePath())) {
    throw new Error(`page_tools_e2e_chrome_missing: no Chromium at ${resolveChromePath()} (set CHROME)`);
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
    if (existsSync(join(benchHome, f))) {
      cpSync(join(benchHome, f), join(HOME, f));
    }
  }
  // Bench container copy (read-only source, excl sim): its
  // embedded STEP is the plan input both runs use.
  const benchCopy = join(JOBS, "20261223-170000-pagetools-bench");
  cpSync(BENCH_JOB, benchCopy, {
    recursive: true,
    filter: (src) => !src.startsWith(join(BENCH_JOB, "sim")),
  });
  rmSync(join(benchCopy, "activity.jsonl"), { force: true });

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
    name: "page_tools_e2e", scratch: SCRATCH,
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
  await waitFor(`!!document.querySelector('[data-role="run-form"]')`, "run form");
}, 90000);

afterAll(async () => {
  try { ws?.close(); } catch { /* already closed */ }
  serverProc?.kill();
  await Promise.allSettled([chrome?.kill(), serverProc?.exited]);
  rmSync(SCRATCH, { recursive: true, force: true });
});

describe("page navigation/automation tools (V5.6)", () => {
  test.skipIf(!HAVE_BENCH)(
    `tools listed with tiers; pageState facts; navigate tabs${SKIP}`,
    async () => {
      const run = spawnProbe("state-nav", [
        { name: "pageState", arguments: {} },
        { name: "pageNavigate", arguments: { tab: "jobs" } },
        { name: "pageState", arguments: {} },
        { name: "pageNavigate", arguments: { tab: "job-prep" } },
      ]);
      const { exit, lines } = await run.done;
      expect(exit).toBe(0);
      const tools = (lines.find((l: any) => l.event === "tools")?.tools ?? []) as any[];
      const byName = new Map(tools.map((t) => [t.name, t]));
      expect(byName.get("pageState")?.confirmationTier).toBe("auto");
      expect(byName.get("pageNavigate")?.confirmationTier).toBe("auto");
      expect(byName.get("pageSetField")?.confirmationTier).toBe("confirm");
      expect(byName.get("pageTrigger")?.confirmationTier).toBe("confirm");
      for (const never of ["serve", "init", "build-view3d"]) {
        expect(byName.has(never)).toBe(false);
      }
      const calls = lines.filter((l: any) => l.tool);
      expect(calls.map((c: any) => c.ok)).toEqual([true, true, true, true]);
      expect(calls[0].structured.state.tab).toBe("job-prep");
      expect(calls[0].structured.state.fields).toHaveProperty("material");
      expect(calls[1].structured.state.tab).toBe("jobs");
      expect(calls[2].structured.state.tab).toBe("jobs");
      expect(calls[3].structured.state.tab).toBe("job-prep");
      expect(await currentTab()).toBe("tab-job-prep");
      await waitFor(`!!document.querySelector('[data-role="run-form"]')`,
        "run form after navigate back");
    },
    90000,
  );

  test.skipIf(!HAVE_BENCH)(
    "unknown tab/control/action + hostile values refused by name, page unchanged, no approval prompt",
    async () => {
      const before = await fieldValue("material");
      const run = spawnProbe("hostile", [
        { name: "pageNavigate", arguments: { tab: "no-such-tab" } },
        { name: "pageSetField", arguments: { control: "nope", value: "x", confirm: true } },
        { name: "pageSetField", arguments: { control: "material", value: "<img src=x onerror=alert(1)>", confirm: true } },
        { name: "pageSetField", arguments: { control: "plan", value: "A<script>alert(1)</script>", confirm: true } },
        { name: "pageSetField", arguments: { control: "step_path", value: 'x.step";alert(1)', confirm: true } },
        { name: "pageSetField", arguments: { control: "min_tool", value: -1, confirm: true } },
        { name: "pageTrigger", arguments: { action: "explode", confirm: true } },
        { name: "pageTrigger", arguments: { action: "serve", confirm: true } },
        { name: "pageTrigger", arguments: { action: "init", confirm: true } },
        { name: "pageSetField", arguments: { control: "material", value: MATERIAL } },
      ]);
      const { exit, lines } = await run.done;
      expect(exit).toBe(0);
      const calls = lines.filter((l: any) => l.tool);
      expect(calls.map((c: any) => c.structured?.error)).toEqual([
        "page_tab_unknown",
        "page_control_unknown",
        "page_value_invalid",
        "page_value_invalid",
        "page_value_invalid",
        "page_value_invalid",
        "page_action_unknown",
        "tool_never_allowed",
        "tool_never_allowed",
        "confirmation_required",
      ]);
      expect(await fieldValue("material")).toBe(before);
      expect(await currentTab()).toBe("tab-job-prep");
      // Nothing injected, no approval was ever offered.
      expect(await evalJs(
        `document.querySelectorAll('#tab-main img, #tab-main script').length`,
      )).toBe(0);
      expect(await evalJs(
        `!!document.querySelector('.agent-panel-approval')`,
      )).toBe(false);
    },
    90000,
  );

  test.skipIf(!HAVE_BENCH)(
    "Ask-tier setField blocks, card names proposal, deny refuses, approve sets field",
    async () => {
      const stepPath = join(JOBS, "20261223-170000-pagetools-bench",
        "inputs", "input.step");
      const denied = spawnProbe("set-deny", [
        { name: "pageSetField", arguments: { control: "step_path", value: stepPath, confirm: true } },
      ]);
      const card = await waitApproval("pageSetField");
      expect(card.text).toContain("step_path");
      expect(card.text).toContain("input.step");
      await sleep(600);
      expect(denied.exited()).toBe(false);
      expect(await fieldValue("step_path")).not.toBe(stepPath);
      await evalJs(
        `document.querySelector('.agent-panel-approval[data-approval-id="${card.id}"] [data-action="deny"]').click()`,
      );
      const deniedResult = await denied.done;
      const deniedCall = deniedResult.lines.find((l: any) => l.tool === "pageSetField");
      expect(deniedCall?.ok).toBe(false);
      expect(deniedCall?.structured?.error).toBe("confirmation_denied");
      expect(await fieldValue("step_path")).not.toBe(stepPath);

      for (const [control, value] of [
        ["step_path", stepPath],
        ["material", MATERIAL],
      ] as const) {
        const run = spawnProbe(`set-${control}`, [
          { name: "pageSetField", arguments: { control, value, confirm: true } },
        ]);
        const approve = await waitApproval("pageSetField");
        expect(approve.text).toContain(control);
        await approveCard(approve.id);
        const { lines } = await run.done;
        const call = lines.find((l: any) => l.tool === "pageSetField");
        expect(call?.ok).toBe(true);
        expect(call?.structured?.state?.fields?.[control]).toBe(value);
        expect(await fieldValue(control)).toBe(value);
      }
    },
    120000,
  );

  test.skipIf(!HAVE_BENCH)(
    "setField where control not rendered refuses before approval, navigate remedy",
    async () => {
      const nav = await probeCall("nav-jobs2",
        { name: "pageNavigate", arguments: { tab: "jobs" } });
      expect(nav.ok).toBe(true);
      // Let a heartbeat report the Jobs tab before proposing.
      await sleep(2500);
      const run = spawnProbe("set-wrong-tab", [
        { name: "pageSetField", arguments: { control: "material", value: MATERIAL, confirm: true } },
      ]);
      const { card, lines } = await probeNoApproval(run);
      expect(card).toBeNull();
      const call = lines.find((l: any) => l.tool === "pageSetField");
      expect(call?.ok).toBe(false);
      expect(call?.structured?.error).toBe("page_control_not_rendered");
      expect(call?.structured?.message).toContain("navigate to job-prep");
      const back = await probeCall("nav-back2",
        { name: "pageNavigate", arguments: { tab: "job-prep" } });
      expect(back.ok).toBe(true);
      await waitFor(`!!document.querySelector('[data-role="run-form"]')`,
        "run form after navigate back");
      // Fields survive the tab round-trip (form re-renders from
      // retained options only after a run; re-set for plan leg
      // is the next test's job if cleared).
    },
    120000,
  );

  test.skipIf(!HAVE_BENCH)(
    "setField on Job prep Result (Setup behind Edit options) refuses before approval, Edit-options remedy",
    async () => {
      // Open the completed bench job: Result view, run form
      // collapsed to the summary bar (material not rendered).
      await evalJs(`document.getElementById('tab-job-prep')?.click()`);
      await evalJs(`location.hash = '#job=20261223-170000-pagetools-bench'`);
      {
        const deadline = Date.now() + 20000;
        let diag: any = null;
        for (;;) {
          diag = await evalJs(`({ hash: location.hash,
            edit: !!document.querySelector('[data-role="edit-options"]'),
            material: !!document.querySelector('[name="material"]'),
            status: document.querySelector('[data-role="status-line"]')?.textContent ?? null,
            body: document.querySelector('#tab-main')?.textContent?.slice(0, 300) ?? null })`);
          if (diag.edit && !diag.material) break;
          if (Date.now() > deadline) {
            throw new Error(`collapsed Setup summary bar never rendered: ${JSON.stringify(diag)}`);
          }
          await sleep(250);
        }
      }
      expect(await currentTab()).toBe("tab-job-prep");
      const summaryBefore = await evalJs(
        `document.querySelector('[data-role="form-summary"]')?.textContent ?? null`);
      // Let a heartbeat report the collapsed form.
      await sleep(2500);
      const run = spawnProbe("set-collapsed", [
        { name: "pageSetField", arguments: { control: "material", value: "111x222x9", confirm: true } },
      ]);
      const { card, lines } = await probeNoApproval(run);
      expect(card).toBeNull();
      const call = lines.find((l: any) => l.tool === "pageSetField");
      expect(call?.ok).toBe(false);
      expect(call?.structured?.error).toBe("page_control_not_rendered");
      expect(call?.structured?.message).toContain("Edit options");
      expect(call?.structured?.message).not.toContain("navigate to job-prep");
      // Nothing written: still collapsed, summary unchanged.
      expect(await evalJs(`!!document.querySelector('[name="material"]')`))
        .toBe(false);
      expect(await evalJs(
        `document.querySelector('[data-role="form-summary"]')?.textContent ?? null`))
        .toBe(summaryBefore);
      // Rendered-control path unchanged: expand, then the
      // approval card is offered and approve applies.
      await evalJs(
        `document.querySelector('[data-role="edit-options"]').click()`);
      await waitFor(`!!document.querySelector('[name="material"]')`,
        "expanded run form");
      await sleep(2500);
      const rendered = spawnProbe("set-expanded", [
        { name: "pageSetField", arguments: { control: "material", value: MATERIAL, confirm: true } },
      ]);
      const approve = await waitApproval("pageSetField");
      await approveCard(approve.id);
      const done = await rendered.done;
      expect(done.lines.find((l: any) => l.tool === "pageSetField")?.ok)
        .toBe(true);
      expect(await fieldValue("material")).toBe(MATERIAL);
    },
    120000,
  );

  test.skipIf(!HAVE_BENCH)(
    "agent triggers plan; page state + job dir match manual equivalent",
    async () => {
      const stepPath = join(JOBS, "20261223-170000-pagetools-bench",
        "inputs", "input.step");
      // Ensure fields (tab round-trip may have cleared them).
      for (const [control, value] of [
        ["step_path", stepPath],
        ["material", MATERIAL],
      ] as const) {
        if ((await fieldValue(control)) === value) continue;
        const run = spawnProbe(`plan-set-${control}`, [
          { name: "pageSetField", arguments: { control, value, confirm: true } },
        ]);
        const card = await waitApproval("pageSetField");
        await approveCard(card.id);
        const { lines } = await run.done;
        expect(lines.find((l: any) => l.tool === "pageSetField")?.ok).toBe(true);
      }
      const agentFields = {
        step_path: await fieldValue("step_path"),
        material: await fieldValue("material"),
      };
      expect(agentFields).toEqual({ step_path: stepPath, material: MATERIAL });

      const trigger = spawnProbe("trigger-plan", [
        { name: "pageTrigger", arguments: { action: "plan", confirm: true } },
      ]);
      const card = await waitApproval("pageTrigger");
      expect(card.text).toContain("plan");
      expect(card.text).toContain("input.step");
      expect(card.text).toContain(MATERIAL);
      await approveCard(card.id);
      const { lines } = await trigger.done;
      const call = lines.find((l: any) => l.tool === "pageTrigger");
      expect(call?.ok).toBe(true);
      const agentJobId = await waitRunComplete(null);
      const agentSummary = jobSummary(agentJobId);

      // Page state as facts after the agent-driven plan.
      // The heartbeat harvests the status line on its poll,
      // so it can lag the DOM label by one poll — retry the
      // probe until it carries the stage label.
      let state: any = null;
      for (let i = 0; i < 20; i++) {
        state = await probeCall(`state-after-plan-${i}`,
          { name: "pageState", arguments: {} });
        if (/planned/i.test(state.structured?.state?.status ?? "")) break;
        await sleep(500);
      }
      expect(state.ok).toBe(true);
      expect(state.structured.state.tab).toBe("job-prep");
      expect(state.structured.state.job_id).toBe(agentJobId);
      expect(state.structured.state.status).toMatch(/planned/i);

      // Manual equivalent: expand the form, set the same
      // fields by hand, click Run.
      await evalJs(`(() => {
        const edit = document.querySelector('[data-role="edit-options"]');
        if (edit) edit.click();
      })()`);
      await waitFor(`!!document.querySelector('[data-role="run-form"] [name="material"]')`,
        "manual run form");
      await evalJs(`(() => {
        const set = (name, value) => {
          const n = document.querySelector('[data-role="run-form"] [name="' + name + '"]');
          n.value = value;
          n.dispatchEvent(new Event('input', { bubbles: true }));
          n.dispatchEvent(new Event('change', { bubbles: true }));
        };
        set('step_path', ${JSON.stringify(stepPath)});
        set('material', ${JSON.stringify(MATERIAL)});
      })()`);
      expect({
        step_path: await fieldValue("step_path"),
        material: await fieldValue("material"),
      }).toEqual(agentFields);
      await evalJs(
        `document.querySelector('[data-role="run-form"] .jp-run').click()`,
      );
      const manualJobId = await waitRunComplete(agentJobId);
      expect(manualJobId).not.toBe(agentJobId);
      expect(jobSummary(manualJobId)).toEqual(agentSummary);
      expect(pageExceptions).toEqual([]);
    },
    600000,
  );
});
