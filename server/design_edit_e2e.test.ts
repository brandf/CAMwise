// server/design_edit_e2e.test.ts — V5.8b agent design edit
// loop (v428designloop) E2E leg (Brandon Dec 23).
//
// Verify-first on base 94a38883 (= v4 HEAD): Design tab
// views/selects only; no editDesignProgram MCP tool, no
// /api/design/edit, no program editor in the tab (grep clean).
//
// Contract this leg pins (M2 implements it), real server +
// headless Chromium + external MCP client process + bench
// container job copy (fixture read-only, copied in excl. sim;
// absent fixture = named skip; no Chromium = named failure):
//   - Scripted agent edit of the bench container program
//     (copy in an in-repo scratch dir so brepjs resolves):
//     thickness 12 -> 14 via MCP editDesignProgram
//     (confirm-tier: unconfirmed refuses
//     confirmation_required; confirmed blocks for panel
//     approval — approver watcher plays the human, the real
//     panel leg is agent_confirm_undo_e2e). Result carries
//     the verified anchor/volume/cuttability layers and the
//     exported STEP path; program bytes are exactly the
//     candidate.
//   - Corrupt candidate refuses design_program_invalid and an
//     uncuttable bottom-pocket candidate design_not_cuttable,
//     both via MCP, last-good program + STEP byte-identical.
//   - The edited STEP plans + toolpaths via MCP and
//     sim-verifies clean (simVerifyEnvelope ok + verified).
//   - Design tab surface: loading the program shows its text
//     in data-role="design-program"; applying a corrupt edit
//     names design_program_invalid in the tab, part + file
//     unchanged; applying the original text verifies
//     (data-role="design-edit-result" names part/Bottom) and
//     the part volume returns to the bench value.
//   - The bench job dir hash tree is byte-identical after
//     the whole leg; no page exceptions.
//
// Scratch under TMPDIR env or ~/workspace/tmp-scratch.
// Run: TMPDIR=~/workspace/tmp-scratch bun test server/design_edit_e2e.test.ts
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
const SCRATCH = join(SCRATCH_ROOT, `v428designloop-e2e-${process.pid}`);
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
const JOB_DIR = join(JOBS, "20261223-200000-designedit-fixture");
const BOTTOM_PROGRAM = join(
  REPO, "lib", "design", "programs", "container-bottom.brep.ts");
const ORIGINAL = readFileSync(BOTTOM_PROGRAM, "utf-8");
const THICKER = ORIGINAL.replace(
  "const THICKNESS_MM = 12;", "const THICKNESS_MM = 14;");
const BOTTOM_POCKET = ORIGINAL.replace(
  "at: [0, 0, THICKNESS_MM - POCKET_DEPTH_MM]", "at: [0, 0, 0]");
// In-repo so the program's bare "brepjs" import resolves.
const WORK = join(REPO, `.design-edit-e2e-${process.pid}`);
const SOURCE = join(WORK, "container-bottom.brep.ts");
const STEP = join(WORK, "container-bottom.step");
const PLANNED = join(SCRATCH, "planned-job");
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
    throw new Error(`design_edit_e2e_chrome_missing: no Chromium at ${CHROME} (set CHROME)`);
  }
  rmSync(SCRATCH, { recursive: true, force: true });
  rmSync(WORK, { recursive: true, force: true });
  mkdirSync(HOME, { recursive: true });
  mkdirSync(TMP, { recursive: true });
  mkdirSync(STATE, { recursive: true });
  mkdirSync(JOBS, { recursive: true });
  mkdirSync(WORK, { recursive: true });
  writeFileSync(SOURCE, ORIGINAL);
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

describe(`agent design edit loop (V5.8b)${SKIP}`, () => {
  test.skipIf(!HAVE_BENCH)(
    "MCP scripted edit verifies + commits; corrupt/uncuttable named, last-good preserved; plan+toolpaths+sim clean",
    async () => {
      const session = await runMcpScript([
        // Confirm-tier without confirmation: refused, no writes.
        { name: "editDesignProgram", arguments: { source: SOURCE, program: THICKER } },
        { name: "editDesignProgram", arguments: { source: SOURCE, program: THICKER, confirm: true } },
        { name: "editDesignProgram", arguments: { source: SOURCE, program: "export default function build( {\n", confirm: true } },
        { name: "editDesignProgram", arguments: { source: SOURCE, program: BOTTOM_POCKET, confirm: true } },
        { name: "plan", arguments: { step: STEP, out: PLANNED, material: "150x150x14", confirm: true } },
        { name: "toolpaths", arguments: { jobDir: PLANNED, confirm: true } },
      ]);
      expect(session.code).toBe(0);
      const tool = session.tools.find((t) => t.name === "editDesignProgram");
      expect(tool).toBeDefined();
      expect(tool.confirmationTier).toBe("confirm");
      expect(session.lines.length).toBe(6);

      const [unconfirmed, edited, corrupt, uncuttable, planned, toolpaths] =
        session.lines;
      expect(unconfirmed.isError).toBe(true);
      expect(unconfirmed.structured.error).toBe("confirmation_required");

      expect(edited.isError).toBe(false);
      const designEdit = edited.structured.design_edit;
      expect(designEdit.anchor_id).toBe("part/Bottom");
      expect(designEdit.step_path).toBe(STEP);
      expect(designEdit.bbox_mm.zmax - designEdit.bbox_mm.zmin).toBeCloseTo(14, 6);
      expect(designEdit.cuttability.layers).toEqual(
        ["DRILL_D5.00_THRU", "POCKET_D6.00", "PROFILE_THRU"]);
      expect(designEdit.cuttability.flags).toEqual([]);
      expect(readFileSync(SOURCE, "utf-8")).toBe(THICKER);
      expect(designEdit.sha256).toBe(sha(SOURCE));

      expect(corrupt.isError).toBe(true);
      expect(corrupt.structured.error).toBe("design_program_invalid");
      expect(uncuttable.isError).toBe(true);
      expect(uncuttable.structured.error).toBe("design_not_cuttable");
      // Last-good preserved byte-for-byte through both refusals.
      expect(readFileSync(SOURCE, "utf-8")).toBe(THICKER);
      expect(sha(STEP)).toBe(designEdit.step_sha256);

      expect(planned.isError).toBe(false);
      expect(toolpaths.isError).toBe(false);
      const sim = simVerifyEnvelope(PLANNED) as any;
      // Sim-verify clean: check A ok, no named error, check B
      // not failed (the `verified` key only rides the envelope
      // when clamp/holder/side-B sections exist).
      expect(sim.ok).toBe(true);
      expect(sim.error).toBeNull();
      expect(sim.validation?.verdict).not.toBe("fail");
    }, 600000);

  test.skipIf(!HAVE_BENCH)(
    "Design tab editor: corrupt apply named + unchanged, good apply verifies",
    async () => {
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
        `(() => { const t = document.querySelector('[data-role="design-program"]');
          return t && t.value.includes('THICKNESS_MM = 14'); })()`,
        "editor shows last-good program text");

      const beforeSha = sha(SOURCE);
      await evalJs(`(() => {
        const t = document.querySelector('[data-role="design-program"]');
        t.value = 'export default function build( {\\n';
        t.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('[data-role="design-edit-apply"]').click();
      })()`);
      await waitFor(
        `(() => { const n = document.querySelector('[data-role="design-error"]');
          return n && n.textContent.includes('design_program_invalid'); })()`,
        "corrupt edit named in tab", 120000);
      expect(sha(SOURCE)).toBe(beforeSha);
      expect(await evalJs(
        `!!document.querySelector('#tab-main [data-anchor-id="part/Bottom"]')`))
        .toBe(true);

      await evalJs(`(() => {
        const t = document.querySelector('[data-role="design-program"]');
        t.value = ${JSON.stringify(ORIGINAL)};
        t.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('[data-role="design-edit-apply"]').click();
      })()`);
      await waitFor(
        `(() => { const n = document.querySelector('[data-role="design-edit-result"]');
          return n && n.textContent.includes('part/Bottom'); })()`,
        "verified edit result in tab", 180000);
      expect(readFileSync(SOURCE, "utf-8")).toBe(ORIGINAL);
      const label = await evalJs(
        `document.querySelector('#tab-main [data-anchor-id="part/Bottom"]').textContent`);
      expect(label).toContain("75398.2");

      const after = hashTree(JOB_DIR);
      expect([...after.keys()].sort()).toEqual([...hashBefore.keys()].sort());
      for (const [rel, hash] of hashBefore) {
        expect(after.get(rel)).toBe(hash);
      }
      expect(pageExceptions).toEqual([]);
    }, 600000);
});
