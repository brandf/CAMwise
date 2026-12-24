// scripts/verify-v23-joint.test.ts — joint end-to-end verification
// (V2.4 + V2.6 + V2.7), the verify_v23_joint.py port.
//
// Drives the live server the way a user would, then runs the same
// STEP through `bun camwise.ts` and compares the two job dirs:
//   1. GET / serves the shell (with the job-prep script wired in).
//   2. Edit a library value through the API exactly as the Tools tab
//      does (PUT /api/tools) — add EM3.17 + D2.25 as owned — and
//      confirm the CLI sees them.
//   3. Run the real container STEP through the UI flow (multipart
//      upload + auto=true, as job-prep.js sends it), follow status to
//      completion.
//   4. Confirm the plan (Plan A 2 tools / 13.5 min), owned flags, and
//      the workholding note in the fetched job.
//   5. Download DXF + manifest.txt + report.md + zip; check the zip.
//   6. Run the same STEP through the CLI and compare the two job
//      dirs: job.json identical except created_at/job_id, the outputs
//      hashes of nondeterministic files, and source_step (upload copy
//      vs repo path); manifest.txt byte-identical; DXF by the
//      independent canonical signature (scripts/dxf-check.ts).
//
// Differences from the Python original (V4 adaptations, same
// assertions): the CLI is `bun camwise.ts` (not mldxf.py); the
// home is `camwise init`; the DXF signature comes from the TS
// independent checker, not mldxf_dxf.py; workholding is null
// because the throwaway home's T-track slots are placeholders
// (guides refuse — V2.9, not invented). The v1-job checks are
// gone with T4: both sides are V4 jobs here.
//
// The server runs on a test port (39141) under a throwaway home in
// /tmp; the whole flow takes ~1 min. One test per step, in order;
// later steps reuse the earlier ones' state.

import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dxfSignature } from "./dxf-check.ts";

const REPO = join(import.meta.dir, "..");
const STEP = join(REPO, "test", "real_container.step");
const PORT = 39141;
const BASE = `http://127.0.0.1:${PORT}`;
const TIMEOUT = 600_000;

const HOME = mkdtempSync(join(tmpdir(), "v23-joint-home-"));
const ENV = { ...process.env, MLDXF_HOME: HOME };
const SERVER_LOG = join(tmpdir(), "v23-joint-server.log");

let serverProc: ReturnType<typeof Bun.spawn> | null = null;
let jobId = "";
let uiJobDir = "";
let dxfName = "";

function runBun(args: string[]): { code: number; out: string; err: string } {
  const res = Bun.spawnSync(["bun", ...args], { cwd: REPO, env: ENV, stdout: "pipe", stderr: "pipe" });
  return {
    code: res.exitCode ?? 1,
    out: res.stdout.toString(),
    err: res.stderr.toString(),
  };
}

async function http(
  method: string,
  path: string,
  body?: BodyInit,
  headers?: Record<string, string>,
): Promise<{ status: number; raw: Buffer }> {
  const res = await fetch(BASE + path, { method, body, headers });
  return { status: res.status, raw: Buffer.from(await res.arrayBuffer()) };
}

async function getJson(path: string): Promise<{ status: number; body: any }> {
  const { status, raw } = await http("GET", path);
  return { status, body: JSON.parse(raw.toString("utf-8")) };
}

async function waitForHealth(timeoutMs = 30_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    // Subprocess.exited is a Promise (never null); exitCode is null
    // while the process is still running.
    if (serverProc && serverProc.exitCode !== null) return false;
    try {
      const { status } = await http("GET", "/api/health");
      if (status === 200) return true;
    } catch {
      // Not up yet.
    }
    await Bun.sleep(500);
  }
  return false;
}

/** Structural zip check: EOCD record present, central directory
 *  parses, and the named entries are listed. (Full inflate of a
 *  produced zip is covered by scripts/build-vgadget.test.ts.) */
function zipEntries(buf: Buffer): string[] {
  const eocd = buf.length - 22;
  if (buf.readUInt32LE(eocd) !== 0x06054b50) throw new Error("no EOCD record");
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const names: string[] = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error("bad central header");
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    names.push(buf.subarray(off + 46, off + 46 + nameLen).toString("utf-8"));
    off += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

function compareJobs(uiDir: string, cliDir: string): void {
  const ui = JSON.parse(readFileSync(join(uiDir, "job.json"), "utf-8")) as Record<string, any>;
  const cli = JSON.parse(readFileSync(join(cliDir, "job.json"), "utf-8")) as Record<string, any>;
  for (const key of ["created_at", "job_id"]) {
    delete ui[key];
    delete cli[key];
  }
  for (const job of [ui, cli]) {
    job.outputs = (job.outputs ?? [])
      .map((o: any) => (typeof o === "object" ? (o.file ?? o.path ?? o.name ?? o) : o))
      .sort();
  }
  // source_step differs (upload copy vs the repo path) — the sha256
  // is the identity check.
  delete ui.source_step;
  delete cli.source_step;
  expect(ui).toEqual(cli);
  expect(readFileSync(join(uiDir, "manifest.txt"), "utf-8")).toBe(
    readFileSync(join(cliDir, "manifest.txt"), "utf-8"),
  );
  expect(dxfSignature(join(uiDir, dxfName))).toBe(dxfSignature(join(cliDir, dxfName)));
}

describe("verify_v23_joint — UI + CLI parity", () => {
  test(
    "0. camwise init creates the home from examples",
    () => {
      const r = runBun(["camwise.ts", "init"]);
      expect(r.code).toBe(0);
      expect(existsSync(join(HOME, "machine.json"))).toBe(true);
    },
    TIMEOUT,
  );

  test(
    "server starts and answers /api/health",
    async () => {
      const logFd = openSync(SERVER_LOG, "w");
      serverProc = Bun.spawn(["bun", "server/server.ts", "--port", String(PORT)], {
        cwd: REPO,
        env: ENV,
        stdout: logFd,
        stderr: logFd,
      });
      expect(await waitForHealth()).toBe(true);
    },
    TIMEOUT,
  );

  test(
    "1. GET / serves the shell with job-prep wired in",
    async () => {
      const { status, raw } = await http("GET", "/");
      const shell = raw.toString("utf-8");
      expect(status).toBe(200);
      expect(shell).toContain("tab-nav");
      expect(shell).toContain('rel="icon"');
      expect(shell.indexOf("job-prep.js")).toBeLessThan(shell.indexOf("app.js"));
      const js = await http("GET", "/public/job-prep.js");
      expect(js.status).toBe(200);
    },
    TIMEOUT,
  );

  test(
    "2. PUT /api/tools saves (validate-then-save) and the CLI sees it",
    async () => {
      const { status, body } = await getJson("/api/tools");
      expect(status).toBe(200);
      expect(body.ok).toBe(true);
      const entries = body.tools.tools as any[];
      const vBefore = body.tools.version as number;
      const byId = Object.fromEntries(entries.map((t) => [t.id, t]));
      for (const [toolId, label] of [
        ["EM3.17", "1/8in"],
        ["D2.25", "2.25 mm"],
      ] as const) {
        if (!(toolId in byId)) {
          const base = { ...byId["EM6.35"] };
          base.id = toolId;
          base.dia_mm = toolId === "EM3.17" ? 3.17 : 2.25;
          base.kind = toolId.startsWith("EM") ? "endmill" : "drill";
          base.native_label = label;
          base.notes = "added by joint verification";
          entries.push(base);
        }
      }
      const res = await fetch(BASE + "/api/tools", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tools: entries }),
      });
      const saved = await res.json();
      expect(res.status).toBe(200);
      expect(saved.ok).toBe(true);
      expect(saved.tools.version).toBe(vBefore + 1);
      const r = runBun(["camwise.ts", "tools", "list", "--json"]);
      expect(r.code).toBe(0);
      const cliTools = JSON.parse(r.out);
      const ids = new Set((cliTools.tools.tools as any[]).map((t) => t.id));
      expect(ids.has("EM3.17")).toBe(true);
      expect(ids.has("D2.25")).toBe(true);
    },
    TIMEOUT,
  );

  test(
    "3. POST /api/jobs (multipart + auto) runs to completion",
    async () => {
      const form = new FormData();
      form.append("auto", "true");
      form.append("step", new Blob([readFileSync(STEP)], { type: "application/octet-stream" }), "real_container.step");
      const { status, raw } = await http("POST", "/api/jobs", form);
      const created = JSON.parse(raw.toString("utf-8"));
      expect(status).toBe(202);
      jobId = created.job_id ?? created.job?.job_id ?? "";
      expect(jobId).not.toBe("");
      const deadline = Date.now() + 600_000;
      let jobStatus = "";
      while (Date.now() < deadline) {
        const { body } = await getJson(`/api/jobs/${jobId}/status`);
        jobStatus = body.status;
        if (["complete", "failed", "interrupted", "cancelled"].includes(jobStatus)) break;
        await Bun.sleep(2000);
      }
      expect(jobStatus).toBe("complete");
    },
    TIMEOUT,
  );

  test(
    "4. the fetched job: Plan A 2 tools / 13.5 min, all owned, workholding null",
    async () => {
      const { status, body } = await getJson(`/api/jobs/${jobId}`);
      expect(status).toBe(200);
      expect(body.ok).toBe(true);
      const manifest = body.job as Record<string, any>;
      const plans = manifest.tool_plan?.plans ?? [];
      const planA = plans[0] ?? {};
      const minutes = (planA.total_seconds ?? 0) / 60;
      // Suite-debt re-pin: Plan A total 809.3 s == stages
      // real-container pin and fresh regen naive total;
      // EM3.17 no longer picked, EM6.35 + D2.25 owned.
      expect((planA.tools ?? []).length).toBe(2);
      expect(Math.abs(minutes - 13.522)).toBeLessThan(0.05); // v428fullpassadjudicate: 814.7 -> 811.3 s (-2.2 nestdefault, -1.2 chipthinning)
      expect(Object.fromEntries((planA.tools ?? []).map((t: any) => [t.id, t.owned]))).toEqual({
        "D2.25": true,
        "EM6.35": true,
      });
      expect(manifest.workholding).toBeNull();
      uiJobDir = join(HOME, "jobs", jobId);
      const outputs = manifest.outputs ?? [];
      dxfName = (outputs.find((o: any) => typeof o === "object" && o.file?.endsWith(".dxf") && !o.file.includes("/")) ?? {})
        .file as string;
      expect(dxfName).toBeTruthy();
      expect(readFileSync(join(uiJobDir, "report.md"), "utf-8")).toContain("## Tool inventory (advisory");
    },
    TIMEOUT,
  );

  test(
    "5. downloads: DXF + manifest + report + a valid zip",
    async () => {
      for (const name of [dxfName, "manifest.txt", "report.md"]) {
        const { status, raw } = await http("GET", `/api/jobs/${jobId}/download/${name}`);
        expect(status).toBe(200);
        expect(raw.length).toBeGreaterThan(0);
      }
      const { status, raw } = await http("GET", `/api/jobs/${jobId}/download/zip`);
      expect(status).toBe(200);
      const names = zipEntries(raw);
      expect(names).toContain("manifest.txt");
      expect(names).toContain("report.md");
      expect(names).toContain(dxfName);
    },
    TIMEOUT,
  );

  test(
    "6. CLI parity: same STEP, same home, same --auto — job dirs agree",
    () => {
      const cliOut = join(HOME, "jobs", "cli-parity");
      const r = runBun(["camwise.ts", "plan", STEP, "-o", cliOut, "--auto", "--json"]);
      expect(r.code).toBe(0);
      compareJobs(uiJobDir, cliOut);
    },
    TIMEOUT,
  );
});

afterAll(() => {
  if (serverProc) {
    serverProc.kill();
    serverProc = null;
  }
  rmSync(HOME, { recursive: true, force: true });
});
