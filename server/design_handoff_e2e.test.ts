// server/design_handoff_e2e.test.ts — V5.9 Design -> Job
// Prep handoff (v428handoff) E2E leg (Brandon Dec 23).
//
// Verify-first on base e431d213 (= v4 HEAD): a verified
// design (V5.8b edit loop) cannot move to Job Prep as a job
// with provenance — no sendDesignToJobPrep MCP tool, no
// /api/design/handoff, no Design tab send action (grep
// clean); STEP export + job creation is manual/untracked.
//
// Contract this leg pins (M2 implements it), real server +
// headless Chromium + external MCP client process + bench
// container job copy (fixture read-only, copied in excl. sim;
// absent fixture = named skip; no Chromium = named failure):
//   - MCP sendDesignToJobPrep (confirm-tier: unconfirmed
//     refuses confirmation_required, creates nothing;
//     confirmed blocks for panel approval — approver watcher
//     plays the human) sends the bench container program to
//     a Job Prep job under home/jobs: job exists, plan layers
//     present, toolpaths generate via MCP, sim-verify clean,
//     job.json design_handoff provenance matches program
//     revision (sha256 of program bytes) + STEP hash, and
//     readJob names the record + current status.
//   - Corrupt and uncuttable designs refuse by name
//     (design_program_invalid / design_not_cuttable) via MCP
//     with no partial job dir.
//   - Editing the design after handoff leaves the job
//     byte-identical and readJob + GET /api/design/handoff
//     name design_newer_revision_available.
//   - Design tab surface: loading the program and clicking
//     data-role="design-send-job-prep" sends it; the result
//     (data-role="design-handoff-result") names the new Job
//     Prep job, which /api/jobs lists.
//   - The bench job dir hash tree is byte-identical after
//     the whole leg; no page exceptions.
//
// Scratch under TMPDIR env or ~/workspace/tmp-scratch.
// Run: TMPDIR=~/workspace/tmp-scratch bun test server/design_handoff_e2e.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  chmodSync, cpSync, existsSync, mkdirSync, readFileSync,
  readdirSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { simVerifyEnvelope } from "../lib/execution/sim_verify.ts";

const REPO = join(import.meta.dir, "..");
const SCRATCH_ROOT = process.env.TMPDIR ?? join(REPO, "..", "tmp-scratch");
const SCRATCH = join(SCRATCH_ROOT, `v428handoff-e2e-${process.pid}`);
const HOME = join(SCRATCH, "home");
const TMP = join(SCRATCH, "tmp");
const STATE = join(SCRATCH, "agent-state");
const JOBS = join(HOME, "jobs");
const PORT = 23000 + (process.pid % 7000);
const DEBUG_PORT = PORT + 10000;
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME =
  process.env.CHROME ??
  join(homedir(), ".cache/ms-playwright/chromium-1255/chrome-linux64/chrome");
const BENCH_JOB = join(REPO, "docs-v4", "bench", "runs", "jobs", "container");
const HAVE_BENCH = existsSync(join(BENCH_JOB, "job.json"));
const SKIP = HAVE_BENCH ? "" : " (bench container fixture absent — copy it in read-only)";
const JOB_DIR = join(JOBS, "20261223-200000-handoff-fixture");
const BOTTOM_PROGRAM = join(
  REPO, "lib", "design", "programs", "container-bottom.brep.ts");
const ORIGINAL = readFileSync(BOTTOM_PROGRAM, "utf-8");
const THICKER = ORIGINAL.replace(
  "const THICKNESS_MM = 12;", "const THICKNESS_MM = 14;");
const BOTTOM_POCKET = ORIGINAL.replace(
  "at: [0, 0, THICKNESS_MM - POCKET_DEPTH_MM]", "at: [0, 0, 0]");
// In-repo so the program's bare "brepjs" import resolves.
const WORK = join(REPO, `.design-handoff-e2e-${process.pid}`);
const SOURCE = join(WORK, "container-bottom.brep.ts");
const STEP = join(WORK, "container-bottom.step");
const HANDOFF_JOB = join(JOBS, "handoff-job");
const CORRUPT = join(WORK, "corrupt.brep.ts");
const UNCUTTABLE = join(WORK, "bottom-pocket.brep.ts");
let hashBefore: Map<string, string>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sha = (p: string) =>
  createHash("sha256").update(readFileSync(p)).digest("hex");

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

function hashTree(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string, rel: string) => {
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name);
      const r = rel ? `${rel}/${name}` : name;
      if (statSync(p).isDirectory()) walk(p, r);
      else out.set(r, sha(p));
    }
  };
  if (existsSync(root)) walk(root, "");
  return out;
}

/** Panel approver stand-in: confirm-tier MCP calls block for
 * panel approval; approve each rendezvous request. */
function startApprover(): () => void {
  const dir = join(STATE, "agent-approvals");
  const timer = setInterval(() => {
    let names: string[] = [];
    try { names = readdirSync(dir); } catch { return; }
    for (const name of names) {
      if (!name.endsWith(".request.json")) continue;
      try {
        const req = JSON.parse(readFileSync(join(dir, name), "utf-8"));
        const decision = join(dir, `${req.id}.decision.json`);
        if (!existsSync(decision)) {
          writeFileSync(decision, JSON.stringify({
            id: req.id, decision: "approve", binding: req.binding,
            tool: req.tool, session_id: req.session_id,
            decided_at: new Date().toISOString(), decided_by: "panel",
          }) + "\n");
        }
      } catch { /* request mid-write; next tick */ }
    }
  }, 100);
  return () => clearInterval(timer);
}

async function runMcpScript(calls: { name: string; arguments?: any }[]) {
  const scriptPath = join(SCRATCH, "mcp-script.json");
  writeFileSync(scriptPath, JSON.stringify(calls));
  const stopApprover = startApprover();
  const proc = Bun.spawn(
    [process.execPath, join(REPO, "scripts", "mcp-client-probe.ts"),
      "--transport", "stdio", "--script", scriptPath,
      "--timeout-ms", "600000"],
    {
      cwd: REPO, stdout: "pipe", stderr: "pipe",
      env: {
        ...process.env, TMPDIR: TMP, MLDXF_HOME: HOME,
        CAMWISE_AGENT_STATE_DIR: STATE,
      },
    },
  );
  const stdout = await new Response(proc.stdout).text();
  const code = await proc.exited;
  stopApprover();
  const stderr = await new Response(proc.stderr).text();
  const parsed = stdout.trim().split("\n").filter(Boolean)
    .map((l) => JSON.parse(l) as any);
  return {
    code, stderr,
    tools: (parsed.find((l) => l.event === "tools")?.tools ?? []) as any[],
    lines: parsed.filter((l) => typeof l.tool === "string") as any[],
  };
}

beforeAll(async () => {
  if (!HAVE_BENCH) return;
  if (!existsSync(CHROME)) {
    throw new Error(`design_handoff_e2e_chrome_missing: no Chromium at ${CHROME} (set CHROME)`);
  }
  rmSync(SCRATCH, { recursive: true, force: true });
  rmSync(WORK, { recursive: true, force: true });
  mkdirSync(HOME, { recursive: true });
  mkdirSync(TMP, { recursive: true });
  mkdirSync(STATE, { recursive: true });
  mkdirSync(JOBS, { recursive: true });
  mkdirSync(WORK, { recursive: true });
  writeFileSync(SOURCE, ORIGINAL);
  writeFileSync(CORRUPT, "export default function build( {\n");
  writeFileSync(UNCUTTABLE, BOTTOM_POCKET);
  const env = {
    ...process.env, MLDXF_HOME: HOME, TMPDIR: TMP,
    CAMWISE_AGENT_STATE_DIR: STATE,
  };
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
  const deadline = Date.now() + 60000;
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
  for (let i = 0; i < 40 && !wsUrl; i++) {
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
}, 180000);

afterAll(async () => {
  try { ws?.close(); } catch { /* already closed */ }
  chromeProc?.kill();
  serverProc?.kill();
  await Promise.allSettled([chromeProc?.exited, serverProc?.exited]);
  rmSync(SCRATCH, { recursive: true, force: true });
  rmSync(WORK, { recursive: true, force: true });
});

describe(`Design -> Job Prep handoff (V5.9)${SKIP}`, () => {
  test.skipIf(!HAVE_BENCH)(
    "MCP send creates Job Prep job with provenance; corrupt/uncuttable named, no partial job; toolpaths+sim clean",
    async () => {
      const session = await runMcpScript([
        { name: "sendDesignToJobPrep", arguments: { source: SOURCE, out: HANDOFF_JOB, material: "150x150x12" } },
        { name: "sendDesignToJobPrep", arguments: { source: SOURCE, out: HANDOFF_JOB, material: "150x150x12", confirm: true } },
        { name: "readJob", arguments: { jobDir: HANDOFF_JOB } },
        { name: "toolpaths", arguments: { jobDir: HANDOFF_JOB, confirm: true } },
        { name: "sendDesignToJobPrep", arguments: { source: CORRUPT, out: join(SCRATCH, "corrupt-job"), confirm: true } },
        { name: "sendDesignToJobPrep", arguments: { source: UNCUTTABLE, out: join(SCRATCH, "uncuttable-job"), confirm: true } },
      ]);
      expect(session.code).toBe(0);
      const tool = session.tools.find((t) => t.name === "sendDesignToJobPrep");
      expect(tool).toBeDefined();
      expect(tool.confirmationTier).toBe("confirm");
      expect(session.lines.length).toBe(6);
      const [unconfirmed, sent, read, toolpaths, corrupt, uncuttable] =
        session.lines;
      expect(unconfirmed.isError).toBe(true);
      expect(unconfirmed.structured.error).toBe("confirmation_required");

      expect(sent.isError).toBe(false);
      const handoff = sent.structured.design_handoff;
      expect(handoff.job_dir).toBe(HANDOFF_JOB);
      expect(handoff.program_id).toBe("container-bottom");
      expect(handoff.program_revision).toBe(sha(SOURCE));
      expect(handoff.step_path).toBe(STEP);
      expect(handoff.step_sha256).toBe(sha(STEP));
      expect(handoff.anchor_id).toBe("part/Bottom");
      expect(handoff.status).toBe("current");
      expect(handoff.cuttability.layers).toEqual(
        ["DRILL_D5.00_THRU", "POCKET_D6.00", "PROFILE_THRU"]);

      const job = JSON.parse(readFileSync(join(HANDOFF_JOB, "job.json"), "utf-8"));
      expect(job.source_step).toBe(STEP);
      expect(job.source_step_sha256).toBe(handoff.step_sha256);
      expect(job.design_handoff.program_revision).toBe(sha(SOURCE));
      expect(job.design_handoff.step_sha256).toBe(sha(STEP));

      expect(read.isError).toBe(false);
      expect(read.structured.design_handoff.program_revision).toBe(sha(SOURCE));
      expect(read.structured.design_handoff_status).toBe("current");
      expect(read.structured.layers.names).toContain("PROFILE_THRU");

      expect(toolpaths.isError).toBe(false);
      const sim = simVerifyEnvelope(HANDOFF_JOB) as any;
      expect(sim.ok).toBe(true);
      expect(sim.error).toBeNull();
      expect(sim.validation?.verdict).not.toBe("fail");

      expect(corrupt.isError).toBe(true);
      expect(corrupt.structured.error).toBe("design_program_invalid");
      expect(existsSync(join(SCRATCH, "corrupt-job"))).toBe(false);
      expect(uncuttable.isError).toBe(true);
      expect(uncuttable.structured.error).toBe("design_not_cuttable");
      expect(existsSync(join(SCRATCH, "uncuttable-job"))).toBe(false);

      // Job Prep lists the handoff job (home/jobs scan).
      const jobs = await (await fetch(`${BASE}/api/jobs`)).json() as any;
      expect(jobs.ok).toBe(true);
      expect(jobs.jobs.map((j: any) => j.id ?? j.job_id)).toContain("handoff-job");
    }, 600000);

  test.skipIf(!HAVE_BENCH)(
    "edit after handoff: job byte-identical, newer revision named; Design tab send creates listed job",
    async () => {
      const jobShaBefore = sha(join(HANDOFF_JOB, "job.json"));
      const session = await runMcpScript([
        { name: "editDesignProgram", arguments: { source: SOURCE, program: THICKER, confirm: true } },
        { name: "readJob", arguments: { jobDir: HANDOFF_JOB } },
      ]);
      expect(session.code).toBe(0);
      const [edited, read] = session.lines;
      expect(edited.isError).toBe(false);
      expect(readFileSync(SOURCE, "utf-8")).toBe(THICKER);
      // The job never changes silently.
      expect(sha(join(HANDOFF_JOB, "job.json"))).toBe(jobShaBefore);
      expect(read.structured.design_handoff_status)
        .toBe("design_newer_revision_available");
      expect(read.structured.design_handoff.program_revision)
        .not.toBe(sha(SOURCE));

      const statusRes = await (await fetch(
        `${BASE}/api/design/handoff?jobDir=${encodeURIComponent(HANDOFF_JOB)}`,
      )).json() as any;
      expect(statusRes.ok).toBe(true);
      expect(statusRes.design_handoff_status.status)
        .toBe("design_newer_revision_available");
      expect(statusRes.design_handoff_status.current_revision).toBe(sha(SOURCE));

      // Design tab send surface.
      await waitFor(`!!document.getElementById('tab-design')`, "design tab");
      await evalJs(`document.getElementById('tab-design').click()`);
      await waitFor(
        `!!document.querySelector('[data-role="design-source"]')`,
        "design source input");
      await evalJs(`(() => {
        const input = document.querySelector('[data-role="design-source"]');
        input.value = ${JSON.stringify(SOURCE)};
        input.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('[data-role="design-load"]').click();
      })()`);
      await waitFor(
        `!!document.querySelector('#tab-main [data-anchor-id="part/Bottom"]')`,
        "Bottom part listed", 120000);
      await waitFor(
        `!!document.querySelector('[data-role="design-send-job-prep"]')`,
        "send to Job Prep button");
      await evalJs(
        `document.querySelector('[data-role="design-send-job-prep"]').click()`);
      const resultText = await waitFor(
        `(() => { const n = document.querySelector('[data-role="design-handoff-result"]');
          return n && n.textContent.includes('Job Prep') ? n.textContent : null; })()`,
        "handoff result in tab", 180000);
      expect(resultText).toContain("part/Bottom");
      const match = String(resultText).match(/\/[^\s]+\/jobs\/[^\s]+/);
      expect(match).not.toBeNull();
      const tabJobDir = match![0].replace(/[.,)]$/, "");
      expect(existsSync(join(tabJobDir, "job.json"))).toBe(true);
      const tabJob = JSON.parse(
        readFileSync(join(tabJobDir, "job.json"), "utf-8"));
      expect(tabJob.design_handoff.program_revision).toBe(sha(SOURCE));
      expect(tabJob.design_handoff.step_sha256).toBe(sha(STEP));

      const jobs = await (await fetch(`${BASE}/api/jobs`)).json() as any;
      const ids = jobs.jobs.map((j: any) => j.id ?? j.job_id);
      expect(ids).toContain(tabJobDir.split("/").pop());

      const after = hashTree(JOB_DIR);
      expect([...after.keys()].sort()).toEqual([...hashBefore.keys()].sort());
      for (const [rel, hash] of hashBefore) {
        expect(after.get(rel)).toBe(hash);
      }
      expect(pageExceptions).toEqual([]);
    }, 600000);
});
