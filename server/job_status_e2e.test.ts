// server/job_status_e2e.test.ts — v429jobstatus: job status
// truthful (hill-climb R1 major 4).
//
// R1 measured (shots 13/30/38): the Jobs list/detail badge
// read "Complete" before toolpaths/G-code/sim existed, after
// undoing G-code, and on a design-handoff job with no layout
// or toolpaths. Root: scanJobs called every dir with a
// readable job.json "complete" (or the last in-memory run's
// "complete", which a finished PLAN run also earns).
//
// Contract this leg pins (M2 implements it), real server +
// headless Chromium, synthetic stage jobs under a scratch
// home (no bench fixture needed — the derivation reads
// job.json stage sections only):
//   - status derives from actual stage state: no_plan /
//     planned (layout named when missing) / toolpaths /
//     sim_verified / gcode_unverified / complete / failed,
//     each with a plain status_label the Jobs badge renders.
//   - "complete" ONLY with G-code present and every entry
//     verified, and no failing verification verdict.
//   - Hostile: validation fail under verified G-code reads
//     failed; mixed verified/unverified G-code reads
//     gcode_unverified; empty job.json never reads complete;
//     tool_plan.error reads failed.
//   - Cross-shift (undo): reverting job.json to its
//     pre-G-code state (what panel undo restores) moves the
//     status back to sim_verified on the next read — no
//     sticky Complete.
//   - The Jobs tab badges render the plain labels, and no
//     incomplete job's badge says Complete.
//
// Scratch under TMPDIR env or ~/workspace/tmp-scratch.
// Run: TMPDIR=~/workspace/tmp-scratch bun test server/job_status_e2e.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  launchChromeE2e, resolveChromePath, type ChromeE2e,
} from "./chrome-e2e";
import {
  existsSync, mkdirSync, openSync, rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";

const REPO = join(import.meta.dir, "..");
const SCRATCH_ROOT =
  process.env.TMPDIR ?? join(REPO, "..", "tmp-scratch");
const SCRATCH = join(SCRATCH_ROOT, `v429jobstatus-e2e-${process.pid}`);
const HOME = join(SCRATCH, "home");
const TMP = join(SCRATCH, "tmp");
const STATE = join(SCRATCH, "agent-state");
const JOBS = join(HOME, "jobs");
const PORT = 23000 + (process.pid % 7000);
const BASE = `http://127.0.0.1:${PORT}`;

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
    }, 60000);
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

async function waitFor(expression: string, what: string, timeoutMs = 60000): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  let last: any;
  while (Date.now() < deadline) {
    last = await evalJs(expression).catch((e) => `eval-error: ${e.message}`);
    if (last) return last;
    await sleep(250);
  }
  throw new Error(`timed out waiting for ${what} (last: ${JSON.stringify(last)})`);
}

// One synthetic job per stage. Only the fields the status
// derivation + list summary read; the list endpoint never
// validates the full schema.
function baseJob(id: string): any {
  return {
    job_id: id,
    job_version: 2,
    created_at: "2026-12-29T00:00:00.000Z",
    source_step: "input.step",
    z_zero: "top",
    parts: [{ name: "P01" }],
    layers: [{ layer: "PROFILE_THRU" }],
    flags: [],
    layout: [{ part: "P01", x_mm: 20, y_mm: 20 }],
    tool_plan: {
      chosen: "A",
      error: null,
      plans: [{ id: "A", tools: [{ name: "D6" }], tool_changes: 0, total_seconds: 468 }],
    },
  };
}
const TOOLPATHS = {
  version: 1, plan: "A",
  operations: [{ id: "op1" }],
  stats: { operations: 1, moves: 10, rapid: 2, feed: 8, arc: 0 },
  skipped: [],
};
const SIM_PASS = {
  sim: { pitch_mm: 0.1, toolpaths_sha256: "abc" },
  validation: { verdict: "pass", parts: [] },
};
const GCODE_VERIFIED = [{
  post_id: "masso-mm", file: "gcode/x-masso-mm.nc",
  sha256: "def", verified: true, generated_at: "2026-12-29T01:00:00.000Z",
}];

const FIXTURES: Record<string, (j: any) => any> = {
  "20261229-000001-planned": (j) => j,
  "20261229-000002-design-no-layout": (j) => ({ ...j, layout: [], design_handoff: { program: "bottom.brep.ts" } }),
  "20261229-000003-toolpaths": (j) => ({ ...j, job_version: 3, toolpaths: TOOLPATHS }),
  "20261229-000004-sim-verified": (j) => ({ ...j, job_version: 3, toolpaths: TOOLPATHS, ...SIM_PASS }),
  "20261229-000005-gcode-unverified": (j) => ({
    ...j, job_version: 3, toolpaths: TOOLPATHS, ...SIM_PASS,
    gcode: [{ ...GCODE_VERIFIED[0], verified: false, verified_reason: "roundtrip_mismatch" }],
  }),
  "20261229-000006-complete": (j) => ({
    ...j, job_version: 3, toolpaths: TOOLPATHS, ...SIM_PASS, gcode: GCODE_VERIFIED,
  }),
  "20261229-000007-validation-failed": (j) => ({
    ...j, job_version: 3, toolpaths: TOOLPATHS,
    sim: SIM_PASS.sim, validation: { verdict: "fail", parts: [] },
    gcode: GCODE_VERIFIED,
  }),
  "20261229-000008-empty": () => ({
    job_id: "20261229-000008-empty", created_at: "2026-12-29T00:00:00.000Z", z_zero: "top",
  }),
  "20261229-000009-plan-failed": (j) => ({
    ...j, layout: [],
    tool_plan: { chosen: "", error: "no tool fits", plans: [] },
  }),
  "20261229-000010-mixed-gcode": (j) => ({
    ...j, job_version: 3, toolpaths: TOOLPATHS, ...SIM_PASS,
    gcode: [...GCODE_VERIFIED, { ...GCODE_VERIFIED[0], file: "gcode/y.nc", verified: false }],
  }),
};

const EXPECTED: Record<string, { status: string; label: string }> = {
  "20261229-000001-planned": { status: "planned", label: "Planned — no toolpaths yet" },
  "20261229-000002-design-no-layout": { status: "planned", label: "Planned — no layout or toolpaths yet" },
  "20261229-000003-toolpaths": { status: "toolpaths", label: "Toolpaths ready — not sim-verified" },
  "20261229-000004-sim-verified": { status: "sim_verified", label: "Sim-verified — no G-code yet" },
  "20261229-000005-gcode-unverified": { status: "gcode_unverified", label: "G-code posted — unverified, do not run" },
  "20261229-000006-complete": { status: "complete", label: "Complete — G-code verified" },
  "20261229-000007-validation-failed": { status: "failed", label: "Failed verification — do not cut" },
  "20261229-000008-empty": { status: "no_plan", label: "No plan yet — nothing to cut" },
  "20261229-000009-plan-failed": { status: "failed", label: "Plan failed — no usable tool plan" },
  "20261229-000010-mixed-gcode": { status: "gcode_unverified", label: "G-code posted — unverified, do not run" },
};

function writeJob(id: string, job: any): void {
  const dir = join(JOBS, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "job.json"), JSON.stringify(job, null, 2));
}

async function listJobs(): Promise<Map<string, any>> {
  const r = await fetch(`${BASE}/api/jobs`);
  expect(r.ok).toBe(true);
  const body: any = await r.json();
  return new Map(body.jobs.map((j: any) => [j.id, j]));
}

beforeAll(async () => {
  if (!existsSync(resolveChromePath())) {
    throw new Error(`job_status_e2e_chrome_missing: no Chromium at ${resolveChromePath()} (set CHROME)`);
  }
  rmSync(SCRATCH, { recursive: true, force: true });
  mkdirSync(JOBS, { recursive: true });
  mkdirSync(TMP, { recursive: true });
  mkdirSync(STATE, { recursive: true });
  for (const [id, make] of Object.entries(FIXTURES)) writeJob(id, make(baseJob(id)));
  const env = {
    ...process.env, MLDXF_HOME: HOME, TMPDIR: TMP,
    CAMWISE_AGENT_STATE_DIR: STATE,
  };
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
  chrome = await launchChromeE2e({ name: "job_status_e2e", scratch: SCRATCH });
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
  await send("Page.bringToFront").catch(() => {});
  await send("Page.navigate", { url: `${BASE}/` });
}, 90000);

afterAll(async () => {
  try { ws?.close(); } catch { /* already closed */ }
  serverProc?.kill();
  await Promise.allSettled([chrome?.kill(), serverProc?.exited]);
  rmSync(SCRATCH, { recursive: true, force: true });
});

describe("job status derives from stage state (v429jobstatus)", () => {
  test("list: every stage named, Complete only with verified G-code", async () => {
    const jobs = await listJobs();
    for (const [id, want] of Object.entries(EXPECTED)) {
      const entry = jobs.get(id);
      expect(entry, `list entry ${id}`).toBeTruthy();
      expect(entry.status, `${id} status`).toBe(want.status);
      expect(entry.status_label, `${id} status_label`).toBe(want.label);
    }
  });

  test("status endpoint agrees with the list (detail badge source)", async () => {
    for (const [id, want] of Object.entries(EXPECTED)) {
      const r = await fetch(`${BASE}/api/jobs/${id}/status`);
      const body: any = await r.json();
      expect(body.status, `${id} /status`).toBe(want.status);
      expect(body.status_label, `${id} /status label`).toBe(want.label);
    }
  });

  test("cross-shift: undoing G-code (job.json reverted) drops Complete back to sim-verified", async () => {
    const id = "20261229-000006-complete";
    expect((await listJobs()).get(id).status).toBe("complete");
    // What panel undo restores: the pre-G-code job.json.
    const reverted = { ...baseJob(id), job_version: 3, toolpaths: TOOLPATHS, ...SIM_PASS };
    writeJob(id, reverted);
    const after = (await listJobs()).get(id);
    expect(after.status).toBe("sim_verified");
    expect(after.status_label).toBe("Sim-verified — no G-code yet");
    // Undoing toolpaths too drops it to planned.
    writeJob(id, baseJob(id));
    expect((await listJobs()).get(id).status).toBe("planned");
    // Restore for the DOM leg.
    writeJob(id, FIXTURES[id](baseJob(id)));
    expect((await listJobs()).get(id).status).toBe("complete");
  });

  test("Jobs tab badges render the plain labels; incomplete never says Complete", async () => {
    await waitFor(
      `[...document.querySelectorAll('#tab-nav button, #tab-nav a')]
        .some((b) => b.textContent.trim() === 'Jobs')`,
      "Jobs tab button");
    await evalJs(
      `[...document.querySelectorAll('#tab-nav button, #tab-nav a')]
        .find((b) => b.textContent.trim() === 'Jobs').click()`);
    const badges = await waitFor(
      `(() => { const rows = [...document.querySelectorAll('.status-badge')];
        return rows.length >= ${Object.keys(EXPECTED).length}
          ? rows.map((b) => b.textContent.trim()) : null; })()`,
      "job status badges");
    for (const want of Object.values(EXPECTED)) {
      expect(badges, `badge "${want.label}"`).toContain(want.label);
    }
    const completeBadges = badges.filter((b: string) => b.startsWith("Complete"));
    expect(completeBadges).toEqual(["Complete — G-code verified"]);
    expect(pageExceptions).toEqual([]);
  }, 90000);
});
