// scripts/verify-v25.test.ts — server API + CLI parity (V2.5),
// the server/verify_v25.py port.
//
// Starts the server via `camwise serve` (testing cmd_serve too)
// against a throwaway MLDXF_HOME and checks, in order:
//   1. library CRUD round-trips through the API and is readable
//      by the CLI; an invalid T-track slot is refused by the PUT
//      with the CLI's named error and the file on disk is unchanged.
//   2. API/CLI parity on the real container STEP: a job created via
//      POST /api/jobs and the same job via `bun camwise.ts plan`
//      on the same STEP+config produce job dirs that agree —
//      both sides are the library now (same function, two shells,
//      §10), so the compare is exact modulo run-specific fields
//      (created_at, job_id, source_step, the sha256 of
//      nondeterministic outputs); DXF by the independent canonical
//      signature (scripts/dxf-check.ts); exported STEPs modulo
//      their FILE_NAME timestamp.
//   3. GET /api/jobs/:id equals `camwise job --json` for the same job.
//   4. Downloads serve the job's outputs (DXF, manifest.txt,
//      report.md, zip — validated structurally + CRC/inflate).
//   5. Interrupted-job marking: a job dir with no job.json lists
//      as interrupted; killing the server (and
//      the in-process run with it, as a reboot would) mid-Kookabus-run
//      leaves the job interrupted after restart, re-runnable from its
//      inputs. The list is scoped to this home: a retained entry
//      recorded under a foreign home never appears in it.
//   6. Cancel: a Kookabus run is cancelled via the API; the run is
//      interrupted (in-process runs have no pid and no subprocess
//      to kill — the status verdict is the proof) and the job is
//      interrupted.
//   7. Rerun: POST /api/jobs/:id/rerun on a dir without job.json
//      passes the CLI's job_invalid error through faithfully (API
//      + CLI agree), and on the v2
//      parity job it reproduces the job (same DXF geometry after
//      the rerun as before).
//   8. V3.2 toolpaths: POST /api/jobs/:id/toolpaths on the API job
//      (202 async, SSE machinery shared with plan runs) upgrades it
//      to v3 — stats agree with the operations, manifest.txt and the
//      DXF are unchanged, manifest.json stays byte-identical to
//      job.json, GET .../validate agrees, the list summary carries
//      the toolpaths; a rerun of the v3 job reproduces the toolpaths
//      byte-for-byte; `camwise gcode` posts through Masso-mm
//      (verified round-trip, entry recorded, .nc sha matches);
//      `camwise sim --verify` passes and writes the `sim` section
//      (V3.4), keeping manifest.json byte-identical to job.json.
//
// V4 differences from the Python original (same assertions, same
// throwaway homes): the CLI is `bun camwise.ts` (not mldxf.py);
// the home is `camwise init`; the DXF signature comes from the TS
// independent checker; the §12 Python-vs-TS tolerances are gone
// (both sides are the library — the compare is exact); the sim
// numbers are the V4 numbers for this job (24 ops / 2465 moves
// since v428fullpasspinsweep; sim leg 16 green since
// v428v25test16sim — the island-contour overcut fix, see that
// test), 12 slices, 46,599,340 bytes, 363.11004235487354 s —
// the V4.20
// delta log is format 2, not the V3.5 format 1 the Python
// harness pinned). The v1-job checks are kept: the V4 server
// still reads a v1 manifest.json-only dir (T4 deletes that with
// the compat path in V4.14).
//
// The server runs on test port 31171 under a throwaway home in
// ~/workspace (not /tmp — a VM replacement wipes /tmp mid-run).
// One test per step, in order; later steps reuse earlier state.

import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { inflateRawSync } from "node:zlib";
import { dxfSignature } from "./dxf-check.ts";
import { killProcessGroup, killServeTree } from "./process-group.ts";
import {
  assessServeStartup,
  type HealthProbeOutcome,
} from "./serve-startup.ts";

const REPO = join(import.meta.dir, "..");
const WORKSPACE = join(REPO, "..");
const STEP = join(REPO, "test", "real_container.step");
const KOOKABUS_STEP = join(REPO, "test", "external", "kookabus-03-enclosure.step");
const PORT = 31171;
const BASE = `http://127.0.0.1:${PORT}`;
const TIMEOUT = 600_000;

const HOME = join(WORKSPACE, "v413-v25-home");
const CLI_JOB_DIR = join(WORKSPACE, "v413-v25-cli-job");
const SERVER_LOG = join(WORKSPACE, "v413-v25-server.log");
const STATE_FILE = join(tmpdir(), "mldxf-server", "server-state.json");
const ENV = { ...process.env, MLDXF_HOME: HOME };

let serveProc: ChildProcess | null = null;
// Server child pids captured while the serve wrapper is alive
// (test 1). If the wrapper dies before test 9 (cmdServe
// health-reuse exit, or killed under load), its detached Bun
// child is reparented and a fresh childPids(servePid) snapshot
// finds nothing — the captured pids are how test 9 still reaps
// the server instead of orphaning it on the port.
let serveChildPids: number[] = [];
let serverProc: ReturnType<typeof Bun.spawn> | null = null;
let apiJobId = "";
let apiDir = "";
let cliDir = CLI_JOB_DIR;
let dxfName = "";
let kookId = "";
let rerunId = "";

function runBun(args: string[]): { code: number; out: string; err: string } {
  const res = Bun.spawnSync(["bun", ...args], { cwd: REPO, env: ENV, stdout: "pipe", stderr: "pipe" });
  return { code: res.exitCode ?? 1, out: res.stdout.toString(), err: res.stderr.toString() };
}

function sha256(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

/** Canonical JSON stringify with sorted keys (the Python
 * harness's json.dumps(..., sort_keys=True)) — a rerun that
 * writes the same values in a different key order is still
 * byte-identical content. */
function sortedJson(v: any): string {
  if (Array.isArray(v)) return `[${v.map(sortedJson).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${sortedJson(v[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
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

async function postJson(path: string, body: any): Promise<{ status: number; body: any }> {
  const { status, raw } = await http("POST", path, JSON.stringify(body), {
    "Content-Type": "application/json",
  });
  return { status, body: JSON.parse(raw.toString("utf-8")) };
}

async function waitForHealth(timeoutMs = 60_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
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

async function waitForHealthGone(timeoutMs = 30_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await http("GET", "/api/health");
    } catch {
      return true;
    }
    await Bun.sleep(500);
  }
  return false;
}

/** One /api/health probe for the test-1 startup guard,
 * classified (v426v25hungoccupant): "answered" = any HTTP
 * response (a foreign occupant at preflight); "refused" =
 * ECONNREFUSED (port free / server not up yet — the only
 * outcome that proves it); "timeout" = the 2 s probe timed
 * out (a hung occupant: accepts connections, never answers —
 * the binary probe read this as a free port and spawned into
 * it, failing ~16.8 s later as a generic wrapper exit);
 * "error" = any other fetch failure (e.g. ECONNRESET from a
 * resetting occupant), code carried for the named failure. */
async function probeHealth(): Promise<{
  outcome: HealthProbeOutcome;
  errorCode: string | null;
  service: string | null;
  home: string | null;
}> {
  try {
    const res = await fetch(`${BASE}/api/health`, {
      signal: AbortSignal.timeout(2000),
    });
    let body: any = null;
    try {
      body = await res.json();
    } catch {
      // Non-JSON occupant — answered, but not our service.
    }
    return {
      outcome: "answered",
      errorCode: null,
      service: typeof body?.service === "string" ? body.service : null,
      home: typeof body?.home === "string" ? body.home : null,
    };
  } catch (e: any) {
    const code =
      typeof e?.code === "string"
        ? e.code
        : typeof e?.cause?.code === "string"
          ? e.cause.code
          : null;
    if (e?.name === "TimeoutError") {
      return { outcome: "timeout", errorCode: null, service: null, home: null };
    }
    if (code === "ECONNREFUSED") {
      return { outcome: "refused", errorCode: null, service: null, home: null };
    }
    return {
      outcome: "error",
      errorCode: code ?? (typeof e?.name === "string" ? e.name : "unknown"),
      service: null,
      home: null,
    };
  }
}

async function waitForStatus(
  jobId: string,
  want: string[],
  timeoutMs = 600_000,
): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  let last: any = null;
  while (Date.now() < deadline) {
    const { body } = await getJson(`/api/jobs/${jobId}/status`);
    last = body;
    if (want.includes(body.status)) return body;
    await Bun.sleep(2000);
  }
  return last;
}

/** Direct children of a pid, via /proc (the serve CLI spawns the
 * Bun server in its own process group — killing the serve group
 * alone leaves Bun holding the port). */
function childPids(pid: number): number[] {
  const out: number[] = [];
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = readFileSync(join("/proc", name, "stat"), "utf-8");
      const m = stat.match(/\)\s+\S+\s+(\d+)/);
      if (m && Number(m[1]) === pid) out.push(Number(name));
    } catch {
      // Vanished mid-scan.
    }
  }
  return out;
}

/** True if pid is still the `bun run server.ts` child captured
 * in test 1 — guards the captured-pid kill in test 9 against
 * pid reuse if the server child died and the pid was recycled
 * by an unrelated process in the meantime. */
function isServerChildPid(pid: number): boolean {
  try {
    return readFileSync(join("/proc", String(pid), "cmdline"), "utf-8").includes("server.ts");
  } catch {
    return false;
  }
}

function pgrep(pattern: string): string[] {
  const res = Bun.spawnSync(["pgrep", "-f", pattern], { stdout: "pipe", stderr: "pipe" });
  return res.stdout.toString().split("\n").filter((l) => l.trim());
}

// ---------------------------------------------------------------- zip
// Structural zip check (EOCD + central directory) plus a testzip
// equivalent: inflate every entry and compare its CRC32.

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zipCheck(buf: Buffer): { names: string[]; badCrc: string | null } {
  const eocd = buf.length - 22;
  if (buf.readUInt32LE(eocd) !== 0x06054b50) throw new Error("no EOCD record");
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const names: string[] = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error("bad central header");
    const method = buf.readUInt16LE(off + 10);
    const crc = buf.readUInt32LE(off + 16);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.subarray(off + 46, off + 46 + nameLen).toString("utf-8");
    names.push(name);
    // Inflate the local entry and check its CRC (testzip).
    if (buf.readUInt32LE(localOff) !== 0x04034b50) throw new Error(`bad local header for ${name}`);
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataOff = localOff + 30 + lNameLen + lExtraLen;
    const comp = buf.subarray(dataOff, dataOff + compSize);
    const raw = method === 0 ? comp : inflateRawSync(comp);
    if (crc32(raw) !== crc) return { names, badCrc: name };
    off += 46 + nameLen + extraLen + commentLen;
  }
  return { names, badCrc: null };
}

// ------------------------------------------------------- job-dir compare
// Both sides are the library now, so the compare is exact modulo
// run-specific fields — no §12 Python-vs-TS tolerances.

function listFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string, rel: string) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(d, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(p, r);
      else out.push(r);
    }
  };
  walk(dir, "");
  return out;
}

function normalizeJob(obj: any, jobDir: string, stepPath: string): any {
  if (Array.isArray(obj)) return obj.map((v) => normalizeJob(v, jobDir, stepPath));
  if (obj && typeof obj === "object") {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (k === "created_at" || k === "job_id" || k === "source_step" || k === "job_dir") continue;
      if (k === "sha256" && typeof v === "string") {
        out[k] = "<nondeterministic>";
        continue;
      }
      out[k] = normalizeJob(v, jobDir, stepPath);
    }
    // Blank embedded run paths inside strings.
    return out;
  }
  if (typeof obj === "string") {
    return obj.split(jobDir).join("<job-dir>").split(stepPath).join("<step>");
  }
  return obj;
}

function normalizedStepBytes(path: string): Buffer {
  // Exported STEPs carry a FILE_NAME timestamp — blank that line.
  const lines = readFileSync(path, "utf-8").split("\n");
  return Buffer.from(
    lines.filter((ln) => !ln.trim().startsWith("FILE_NAME(")).join("\n"),
    "utf-8",
  );
}

function compareJobDirs(apiDir: string, cliDir: string, apiStep: string, cliStep: string): void {
  const apiFiles = listFiles(apiDir);
  const cliFiles = listFiles(cliDir);
  expect(apiFiles).toEqual(cliFiles);
  for (const rel of apiFiles) {
    const ap = join(apiDir, rel);
    const cp = join(cliDir, rel);
    if (rel.endsWith(".dxf")) {
      expect(dxfSignature(ap)).toBe(dxfSignature(cp));
    } else if (rel.endsWith(".json")) {
      const a = normalizeJob(JSON.parse(readFileSync(ap, "utf-8")), apiDir, apiStep);
      const b = normalizeJob(JSON.parse(readFileSync(cp, "utf-8")), cliDir, cliStep);
      expect(a).toEqual(b);
    } else if (rel.endsWith(".step")) {
      expect(normalizedStepBytes(ap).equals(normalizedStepBytes(cp))).toBe(true);
    } else {
      expect(readFileSync(ap).equals(readFileSync(cp))).toBe(true);
    }
  }
}

describe("verify_v25 — server API + CLI parity", () => {
  test(
    "0. camwise init creates the home from examples",
    () => {
      rmSync(HOME, { recursive: true, force: true });
      rmSync(CLI_JOB_DIR, { recursive: true, force: true });
      const r = runBun(["camwise.ts", "init"]);
      expect(r.code).toBe(0);
      expect(existsSync(join(HOME, "machine.json"))).toBe(true);
    },
    TIMEOUT,
  );

  test(
    "1. server starts via camwise serve and answers /api/health",
    async () => {
      // Fail fast on a broken precondition (v426v25reusefail,
      // hung occupant v426v25hungoccupant): if a stale foreign
      // server already holds the test port,
      // cmdServe health-reuse-exits ({reused:true}) with no
      // child of ours, and a same-home stale server passes the
      // health/service/home assertions below — the failure then
      // surfaces late at test 9's waitForHealthGone; a hung
      // occupant (accepts TCP, never answers) read as a free
      // port and failed ~16.8 s later as a generic wrapper
      // exit. The guard (scripts/serve-startup.ts) refuses to
      // adopt the foreign server/occupant and never kills it.
      // cmdServe now also fails fast named on hung/reset/
      // foreign occupants (v426servehungport), but same-home
      // health-reuse stays legitimate for real users, so this
      // guard still owns the stale same-home precondition.
      const baseObs = {
        port: PORT,
        expectedHome: HOME,
        wrapperExited: false,
        exitCode: null,
        exitSignal: null,
        liveChildPids: [] as number[],
        childGraceExpired: false,
        deadlineExpired: false,
      };
      const pre = await probeHealth();
      const preVerdict = assessServeStartup({
        ...baseObs,
        phase: "preflight",
        healthProbe: pre.outcome,
        healthProbeError: pre.errorCode,
        healthService: pre.service,
        healthHome: pre.home,
      });
      if (preVerdict.status === "precondition-failed") {
        throw new Error(preVerdict.message);
      }
      const logFd = openSync(SERVER_LOG, "w");
      serveProc = spawn("bun", ["camwise.ts", "serve", "--port", String(PORT)], {
        cwd: REPO,
        env: ENV,
        detached: true,
        stdio: ["ignore", logFd, logFd],
      });
      const servePid = serveProc.pid!;
      let exitCode: number | null = null;
      let exitSignal: string | null = null;
      let wrapperExited = false;
      serveProc.on("exit", (code, signal) => {
        wrapperExited = true;
        exitCode = code;
        exitSignal = signal;
      });
      // Startup loop: ready only when health service/home match
      // AND a live server child was captured while the wrapper
      // was alive (for test 9's kill — see serveChildPids).
      // Wrapper exit before capture (reuse / server_failed /
      // signal), foreign health home, health-ok with no live
      // child after a 5 s grace, and the 60 s deadline all fail
      // fast here with the named precondition error instead of
      // waitForHealth timing out or test 9 failing late.
      const deadline = Date.now() + 60_000;
      let healthOkSince: number | null = null;
      for (;;) {
        if (!wrapperExited) {
          for (const pid of childPids(servePid)) {
            if (!serveChildPids.includes(pid)) serveChildPids.push(pid);
          }
        }
        const liveChildPids = serveChildPids.filter(isServerChildPid);
        const health = await probeHealth();
        const healthMatch =
          health.outcome === "answered" &&
          health.service === "mldxf-server" &&
          health.home === HOME;
        if (healthMatch && healthOkSince === null) healthOkSince = Date.now();
        const verdict = assessServeStartup({
          phase: "spawned",
          port: PORT,
          expectedHome: HOME,
          healthProbe: health.outcome,
          healthProbeError: health.errorCode,
          healthService: health.service,
          healthHome: health.home,
          wrapperExited,
          exitCode,
          exitSignal,
          liveChildPids,
          childGraceExpired:
            healthOkSince !== null &&
            Date.now() - healthOkSince > 5_000 &&
            liveChildPids.length === 0,
          deadlineExpired: Date.now() >= deadline,
        });
        if (verdict.status === "ready") break;
        if (verdict.status === "precondition-failed") {
          // Clean up only OUR tree so a failed start leaves no
          // orphan holding the port: wrapper alive => SIGTERM
          // its group (cmdServe stops its child, then exits);
          // wrapper dead with captured live children => kill
          // those child groups (direct children, cmdline-
          // checked); wrapper dead with no child (health-reuse)
          // => touch nothing, the foreign server is not ours.
          // Cleanup errors are appended, never mask the
          // precondition failure.
          let cleanupNote = "";
          try {
            if (!wrapperExited) {
              killProcessGroup(servePid, "SIGTERM");
              const giveUp = Date.now() + 5_000;
              while (!wrapperExited && Date.now() < giveUp) {
                await Bun.sleep(100);
              }
              if (!wrapperExited) killServeTree(servePid, liveChildPids);
            } else if (liveChildPids.length > 0) {
              killServeTree(servePid, liveChildPids);
            }
          } catch (e) {
            cleanupNote = `\n(cleanup of own serve tree also failed: ${e instanceof Error ? e.message : String(e)})`;
          }
          let logTail = "";
          try {
            logTail = readFileSync(SERVER_LOG, "utf-8").slice(-2000);
          } catch {
            // Log unreadable — the verdict message stands alone.
          }
          throw new Error(
            `${verdict.message}${cleanupNote}` +
              (logTail ? `\nserve log tail:\n${logTail}` : ""),
          );
        }
        await Bun.sleep(500);
      }
      const { status, body } = await getJson("/api/health");
      expect(status).toBe(200);
      expect(body.service).toBe("mldxf-server");
      expect(body.home).toBe(HOME);
    },
    TIMEOUT,
  );

  test(
    "2. libraries: tools round-trip, bad machine refused, preferences + clamps save",
    async () => {
      const { status, body: tools } = await getJson("/api/tools");
      expect(status).toBe(200);
      expect(tools.ok).toBe(true);
      expect(tools.tools.tools.length).toBe(5);
      const toolsBody = tools.tools;
      toolsBody.tools.push({
        id: "EM12.70", kind: "endmill", dia_mm: 12.7,
        native_label: "1/2in", notes: "verify tool",
      });
      const putRes = await http("PUT", "/api/tools", JSON.stringify(toolsBody), {
        "Content-Type": "application/json",
      });
      const putStatus = putRes.status;
      const saved = JSON.parse(putRes.raw.toString("utf-8"));
      expect(putStatus).toBe(200);
      expect(saved.ok).toBe(true);
      expect(saved.tools.version).toBe(2);
      expect(saved.tools.tools.length).toBe(6);
      const r = runBun(["camwise.ts", "tools", "list", "--json"]);
      expect(r.code).toBe(0);
      const cliTools = JSON.parse(r.out).tools;
      expect(cliTools.version).toBe(2);
      expect(cliTools.tools.some((t: any) => t.id === "EM12.70")).toBe(true);

      const { body: machine } = await getJson("/api/machine");
      const before = sha256(readFileSync(join(HOME, "machine.json")));
      const bad = JSON.parse(JSON.stringify(machine.machine));
      bad.t_track.slots[0].at_y_mm = 99999.0;
      const badRes = await http("PUT", "/api/machine", JSON.stringify(bad), {
        "Content-Type": "application/json",
      });
      const refused = JSON.parse(badRes.raw.toString("utf-8"));
      expect(badRes.status).toBe(400);
      expect(refused.error).toBe("config_error");
      expect(refused.message).toContain("outside the bed");
      expect(sha256(readFileSync(join(HOME, "machine.json")))).toBe(before);

      const { body: prefs } = await getJson("/api/preferences");
      expect(prefs.ok).toBe(true);
      expect(prefs.preferences.clamp_margin_mm).toBe(20);
      const prefsBody = prefs.preferences;
      prefsBody.clamp_margin_mm = 25;
      const savedPrefsRes = await http("PUT", "/api/preferences", JSON.stringify(prefsBody), {
        "Content-Type": "application/json",
      });
      const savedPrefs = JSON.parse(savedPrefsRes.raw.toString("utf-8"));
      expect(savedPrefsRes.status).toBe(200);
      expect(savedPrefs.ok).toBe(true);
      expect(savedPrefs.preferences.clamp_margin_mm).toBe(25);
      const { body: prefs2 } = await getJson("/api/preferences");
      expect(prefs2.preferences.clamp_margin_mm).toBe(25);
      prefsBody.clamp_margin_mm = 20;
      await http("PUT", "/api/preferences", JSON.stringify(prefsBody), {
        "Content-Type": "application/json",
      });

      const { status: clampsStatus, body: clamps } = await getJson("/api/clamps");
      expect(clampsStatus).toBe(200);
      expect(clamps.ok).toBe(true);
      const savedClampsRes = await http(
        "PUT", "/api/clamps",
        JSON.stringify(clamps.clamps.clamps),
        { "Content-Type": "application/json" },
      );
      const savedClamps = JSON.parse(savedClampsRes.raw.toString("utf-8"));
      expect(savedClampsRes.status).toBe(200);
      expect(savedClamps.ok).toBe(true);
      expect(savedClamps.clamps.version).toBe(2);
    },
    TIMEOUT,
  );

  test(
    "3. POST /api/jobs (multipart) returns 202 running; listed running; SSE answers",
    async () => {
      const form = new FormData();
      form.append("step", new Blob([readFileSync(STEP)], { type: "application/octet-stream" }), "real_container.step");
      const { status, raw } = await http("POST", "/api/jobs", form);
      const created = JSON.parse(raw.toString("utf-8"));
      expect(status).toBe(202);
      expect(created.ok).toBe(true);
      expect(created.job.status).toBe("running");
      apiJobId = created.job.job_id;
      expect(apiJobId).not.toBe("");
      apiDir = join(HOME, "jobs", apiJobId);

      const deadline = Date.now() + 30_000;
      let listed: any = null;
      while (Date.now() < deadline) {
        const { body } = await getJson("/api/jobs");
        listed = (body.jobs ?? []).find((j: any) => j.id === apiJobId);
        if (listed && listed.status === "running") break;
        await Bun.sleep(1000);
      }
      expect(listed).not.toBeNull();
      expect(listed.status).toBe("running");

      // SSE progress stream while the run is in flight.
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8000);
      let sseText = "";
      try {
        const res = await fetch(`${BASE}/api/jobs/${apiJobId}/events`, { signal: ctrl.signal });
        const reader = res.body!.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          sseText += Buffer.from(value).toString("utf-8");
          if (sseText.includes("event: status")) break;
        }
      } catch {
        // Aborted after the timeout — the accumulated text is the check.
      } finally {
        clearTimeout(timer);
      }
      expect(sseText).toContain("data:");
      expect(sseText).toContain("event: status");
    },
    TIMEOUT,
  );

  test(
    "4. API container job completes",
    async () => {
      const final = await waitForStatus(apiJobId, ["complete", "failed"], 900_000);
      expect(final.status).toBe("complete");
      expect(existsSync(join(apiDir, "manifest.json"))).toBe(true);
    },
    TIMEOUT,
  );

  test(
    "5. CLI parity: same STEP, same defaults — job dirs agree",
    () => {
      const r = runBun(["camwise.ts", "plan", STEP, "-o", cliDir, "--json"]);
      expect(r.code).toBe(0);
      const apiStep = join(tmpdir(), "mldxf-server", "uploads", apiJobId, "real_container.step");
      compareJobDirs(apiDir, cliDir, apiStep, STEP);
      const outputs = JSON.parse(readFileSync(join(apiDir, "job.json"), "utf-8")).outputs as any[];
      dxfName = (outputs.find((o) => typeof o === "object" && o.file?.endsWith(".dxf") && !o.file.includes("/")) ?? {}).file;
      expect(dxfName).toBeTruthy();
    },
    TIMEOUT,
  );

  test(
    "6. GET /api/jobs/:id equals camwise job --json (within run fields)",
    async () => {
      const { status, body: apiJob } = await getJson(`/api/jobs/${apiJobId}`);
      expect(status).toBe(200);
      const r = runBun(["camwise.ts", "job", apiDir, "--json"]);
      expect(r.code).toBe(0);
      const cliJob = JSON.parse(r.out).job;
      const apiStep = join(tmpdir(), "mldxf-server", "uploads", apiJobId, "real_container.step");
      expect(normalizeJob(apiJob.job, apiDir, apiStep)).toEqual(
        normalizeJob(cliJob, cliDir, STEP),
      );
    },
    TIMEOUT,
  );

  test(
    "7. downloads serve the job outputs; traversal refused",
    async () => {
      for (const name of ["manifest.txt", "report.md"]) {
        const { status, raw } = await http("GET", `/api/jobs/${apiJobId}/download/${name}`);
        expect(status).toBe(200);
        expect(raw.equals(readFileSync(join(apiDir, name)))).toBe(true);
      }
      const { status: dxfStatus, raw: dxfRaw } = await http("GET", `/api/jobs/${apiJobId}/download/${dxfName}`);
      expect(dxfStatus).toBe(200);
      expect(dxfRaw.length).toBeGreaterThan(0);
      const { status: zipStatus, raw: zipRaw } = await http("GET", `/api/jobs/${apiJobId}/download/zip`);
      expect(zipStatus).toBe(200);
      const { names, badCrc } = zipCheck(zipRaw);
      const expected = listFiles(apiDir).sort();
      expect(names.sort()).toEqual(expected);
      expect(badCrc).toBeNull();
      const { status: travStatus } = await http("GET", `/api/jobs/${apiJobId}/download/../mldxf.py`);
      expect([400, 404]).toContain(travStatus);
      const { status: nonOutStatus } = await http("GET", `/api/jobs/${apiJobId}/download/inputs`);
      expect([400, 403, 404]).toContain(nonOutStatus);
    },
    TIMEOUT,
  );

  test(
    "8. job dir with no manifest lists as interrupted",
    async () => {
      const fake = join(HOME, "jobs", "20200101-000000-fake");
      mkdirSync(fake, { recursive: true });
      const { body: listing } = await getJson("/api/jobs");
      const fakeEntry = (listing.jobs ?? []).find((j: any) => j.id === "20200101-000000-fake");
      expect(fakeEntry).toBeDefined();
      expect(fakeEntry.status).toBe("interrupted");
    },
    TIMEOUT,
  );

  test(
    "9. kill server mid-Kookabus-run; after restart the run is interrupted, foreign home hidden",
    async () => {
      const { status, body: created2 } = await postJson("/api/jobs", { step_path: KOOKABUS_STEP });
      expect(status).toBe(202);
      expect(created2.ok).toBe(true);
      kookId = created2.job.job_id;
      const running = await waitForStatus(kookId, ["running"], 120_000);
      expect(running.status).toBe("running");
      await Bun.sleep(10_000); // let the classifier get properly underway
      // Machine-reboot simulation: kill the serve process group AND
      // every child process group (the Bun server is the serve
      // process's direct child, in its own group since the serve fix).
      // The wrapper may already be gone — cmdServe exits at once
      // on health-reuse, and under fleet load it can be killed
      // while its detached child lives on — so the kill is
      // ESRCH-tolerant (an already-dead group is not a failure;
      // the unguarded kill threw ESRCH as a harness flake) and
      // the child list unions a fresh snapshot with the pids
      // captured in test 1 (a dead wrapper's child is reparented
      // and invisible to a fresh snapshot; killing only the
      // wrapper group would orphan the server on the port).
      // Captured-only pids are cmdline-checked against pid reuse.
      // Non-ESRCH kill failures still throw — never swallowed.
      const servePid = serveProc!.pid!;
      const fresh = childPids(servePid);
      const captured = serveChildPids.filter(
        (p) => !fresh.includes(p) && isServerChildPid(p),
      );
      killServeTree(servePid, [...fresh, ...captured]);
      await Bun.sleep(2000);
      expect(() => process.kill(servePid, 0)).toThrow();
      expect(await waitForHealthGone()).toBe(true);
      // Home scoping: plant a retained entry for a FOREIGN home in
      // the shared index while the server is down. It must NOT
      // appear in this home's list after the restart.
      const foreignId = "19000101-000000-foreign-home-job";
      const state = existsSync(STATE_FILE)
        ? JSON.parse(readFileSync(STATE_FILE, "utf-8"))
        : {};
      state[foreignId] = {
        stepPath: KOOKABUS_STEP,
        options: { auto: true },
        startedAt: "2026-01-01T00:00:00.000Z",
        home: "/tmp/mldxf-foreign-verify-home",
      };
      writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
      // Restart the server (direct bun this time — the serve path
      // was already proven above) and re-scan.
      const logFd = openSync(SERVER_LOG, "w");
      serverProc = Bun.spawn(["bun", "run", "server.ts", "--port", String(PORT)], {
        cwd: join(REPO, "server"),
        env: ENV,
        stdout: logFd,
        stderr: logFd,
      });
      expect(await waitForHealth()).toBe(true);
      const { body: listing } = await getJson("/api/jobs");
      const kookEntry = (listing.jobs ?? []).find((j: any) => j.id === kookId);
      expect(kookEntry).toBeDefined();
      expect(kookEntry.status).toBe("interrupted");
      expect(kookEntry.can_rerun_from_inputs).toBe(true);
      expect((listing.jobs ?? []).find((j: any) => j.id === foreignId)).toBeUndefined();
    },
    TIMEOUT,
  );

  test(
    "10. rerun of the interrupted job re-plans; cancel marks it interrupted, no orphan",
    async () => {
      const { status, body: rerun } = await postJson(`/api/jobs/${kookId}/rerun`, {});
      expect(status).toBe(202);
      expect(rerun.rerun_from_inputs).toBe(true);
      rerunId = rerun.job.job_id;
      await waitForStatus(rerunId, ["running"], 120_000);
      const { status: cancelStatus, body: cancelled } = await postJson(`/api/jobs/${rerunId}/cancel`, {});
      expect(cancelStatus).toBe(200);
      expect(cancelled.status).toBe("interrupted");
      expect(cancelled.cancelled).toBe(true);
      const done = await waitForStatus(rerunId, ["interrupted"], 60_000);
      expect(done.status).toBe("interrupted");
      expect(pgrep(rerunId)).toEqual([]);
    },
    TIMEOUT,
  );

  test(
    "11. cancel of a fresh Kookabus run returns interrupted+cancelled, no orphan",
    async () => {
      const { status, body: created3 } = await postJson("/api/jobs", { step_path: KOOKABUS_STEP });
      expect(status).toBe(202);
      const kook2Id = created3.job.job_id;
      await waitForStatus(kook2Id, ["running"], 120_000);
      await Bun.sleep(5000);
      const { status: cancelStatus, body: cancelled2 } = await postJson(`/api/jobs/${kook2Id}/cancel`, {});
      expect(cancelStatus).toBe(200);
      expect(cancelled2.status).toBe("interrupted");
      expect(cancelled2.cancelled).toBe(true);
      expect(pgrep(kook2Id)).toEqual([]);
    },
    TIMEOUT,
  );

  test(
    "12. rerun of a dir without job.json passes job_invalid through (API + CLI agree)",
    async () => {
      // A manifest.json-only dir: the old v1 job file, proving the
      // cutover — the manifest is never read, and the dir is not
      // a job (T4, V4.14).
      const nonjobCopy = join(HOME, "jobs", "20200102-000000-nonjob");
      rmSync(nonjobCopy, { recursive: true, force: true });
      mkdirSync(nonjobCopy, { recursive: true });
      writeFileSync(
        join(nonjobCopy, "manifest.json"),
        JSON.stringify({ job_version: 1, source_step: "real_container.step" }, null, 2),
      );
      const { status, body: rerunNj } = await postJson(
        "/api/jobs/20200102-000000-nonjob/rerun",
        {},
      );
      expect(status).toBe(400);
      expect(rerunNj.error).toBe("job_invalid");
      const r = runBun(["camwise.ts", "rerun", nonjobCopy, "--json"]);
      const cliRerun = r.out.trim() ? JSON.parse(r.out) : {};
      expect(cliRerun.error).toBe("job_invalid");
      expect(rerunNj.error).toBe(cliRerun.error);
    },
    TIMEOUT,
  );

  test(
    "13. rerun of the v2 API job reproduces the same DXF geometry",
    async () => {
      const sigBefore = dxfSignature(join(apiDir, dxfName));
      const { status, body: rerunV2 } = await postJson(`/api/jobs/${apiJobId}/rerun`, {});
      expect(status).toBe(200);
      expect(rerunV2.ok).toBe(true);
      expect(dxfSignature(join(apiDir, dxfName))).toBe(sigBefore);
      const r = runBun(["camwise.ts", "job", apiDir, "--json"]);
      expect(r.code).toBe(0);
      expect(JSON.parse(r.out).job.job_version).toBe(2);
    },
    TIMEOUT,
  );

  test(
    "14. toolpaths via the API upgrade the job to v3; rerun reproduces them byte-for-byte",
    async () => {
      const { body: listing } = await getJson("/api/jobs");
      const entry = (listing.jobs ?? []).find((j: any) => j.id === apiJobId);
      expect((entry?.summary ?? {}).toolpaths).toBeNull();
      const { status: valStatus, body: val } = await getJson(`/api/jobs/${apiJobId}/validate`);
      expect(valStatus).toBe(200);
      expect(val.ok).toBe(true);
      expect(val.job_version).toBe(2);
      expect(val.has_toolpaths).toBe(false);
      const manifestBefore = readFileSync(join(apiDir, "manifest.txt"));
      const sigBefore = dxfSignature(join(apiDir, dxfName));
      const { status, body: tp } = await postJson(`/api/jobs/${apiJobId}/toolpaths`, {});
      expect(status).toBe(202);
      expect(tp.ok).toBe(true);
      expect(tp.job.status).toBe("running");
      const tpFinal = await waitForStatus(apiJobId, ["complete", "failed"], 300_000);
      expect(tpFinal.status).toBe("complete");
      const { body: apiJob2 } = await getJson(`/api/jobs/${apiJobId}`);
      const job2 = apiJob2.job ?? {};
      const tp2 = job2.toolpaths ?? {};
      const stats2 = tp2.stats ?? {};
      // The API-defaults job (no --auto, no --material): 24 ops /
      // 2465 moves. History: 11 ops / 202 moves after the B24
      // port + corpus-b7 facing-stock fix (2026-12-02/08).
      // v428fullpasspinsweep re-pin (measured fresh, CLI parity
      // job identical): the two-sided side-B program now flies
      // by default (+13 ops: flip registration, 2+2 side-B
      // pocket ops, 8 side-B drills; 1668 moves) and adaptive
      // clearing morph spirals segment the pocket moves
      // (side-A ops 202 -> 797 moves) — intended slices
      // (side-B F2, v428adaptivedefault), not a regression.
      expect(job2.job_version).toBe(3);
      expect(stats2.operations).toBe(24);
      expect(stats2.moves).toBe(2465);
      expect(stats2.operations).toBe((tp2.operations ?? []).length);
      expect(stats2.moves).toBe(
        (tp2.operations ?? []).reduce((n: number, o: any) => n + (o.moves ?? []).length, 0),
      );
      expect(readFileSync(join(apiDir, "manifest.txt")).equals(manifestBefore)).toBe(true);
      expect(dxfSignature(join(apiDir, dxfName))).toBe(sigBefore);
      expect(readFileSync(join(apiDir, "manifest.json")).equals(readFileSync(join(apiDir, "job.json")))).toBe(true);
      const { body: val3 } = await getJson(`/api/jobs/${apiJobId}/validate`);
      expect(val3.ok).toBe(true);
      expect(val3.job_version).toBe(3);
      expect(val3.has_toolpaths).toBe(true);
      const { body: listing2 } = await getJson("/api/jobs");
      const entry2 = (listing2.jobs ?? []).find((j: any) => j.id === apiJobId);
      const tps = (entry2?.summary ?? {}).toolpaths ?? {};
      expect(tps.operations).toBe(stats2.operations);
      expect(tps.moves).toBe(stats2.moves);
      expect(tps.skipped).toEqual(tp2.skipped ?? []);
      const tpBytesBefore = sortedJson(tp2);
      const { status: rerunStatus, body: rerunV3 } = await postJson(`/api/jobs/${apiJobId}/rerun`, {});
      expect(rerunStatus).toBe(200);
      expect(rerunV3.ok).toBe(true);
      const { body: apiJob3 } = await getJson(`/api/jobs/${apiJobId}`);
      const job3 = apiJob3.job ?? {};
      expect(sortedJson(job3.toolpaths ?? {})).toBe(tpBytesBefore);
      expect(job3.job_version).toBe(3);
    },
    TIMEOUT,
  );

  test(
    "15. camwise gcode posts Masso-mm, verified, entry recorded, .nc sha matches",
    () => {
      const r = runBun(["camwise.ts", "gcode", apiDir, "--json"]);
      expect(r.code).toBe(0);
      const gcBody = JSON.parse(r.out);
      const gcJob = gcBody.job ?? {};
      const gcEntries = gcJob.gcode ?? [];
      const gcMm = gcEntries.find((e: any) => e.post_id === "masso-mm");
      expect(gcBody.ok).toBe(true);
      expect(gcMm).toBeDefined();
      expect(gcMm.verified).toBe(true);
      expect(gcMm.file.endsWith("-masso-mm.nc")).toBe(true);
      expect((gcBody.roundtrip ?? {}).verified).toBe(true);
      expect((gcBody.roundtrip ?? {}).mismatched).toBe(0);
      const gcMmFile = join(apiDir, gcMm.file);
      expect(existsSync(gcMmFile)).toBe(true);
      expect(sha256(readFileSync(gcMmFile))).toBe(gcMm.sha256);
    },
    TIMEOUT,
  );

  test(
    "16. camwise sim --verify passes and writes the sim section (V4 numbers)",
    () => {
      // v428v25test16sim: adjudicated — the 37,572-column
      // global gouge (worst 1.5 mm, frame A h=8 vs F=9.5,
      // side-B flip check clean) was a real flown defect, not
      // frame superposition: P01's 5.03 mm annulus pocket
      // (declared B24 overcut 0.66 mm/side) flew its island
      // contour at island + full toolR, pushing the disc a
      // second 0.66 mm past the outer wall beyond the
      // declared overcut (r24.32 vs F r23.66); the same-frame
      // profile kerf masked it before the profile deferred
      // to side B. Island contours in an overcut pocket now
      // offset by the wall ring's wallOff. Pins below are the
      // two-sided default numbers measured fresh (CLI parity
      // job identical): moves 202 -> 2465 (side-B program +
      // adaptive morph segmentation, as test 14), slices
      // 5 -> 12, bytes 42,003,556 -> 46,599,340, total
      // 149.2349542851873 -> 363.11004235487354 s; the island
      // contour fix itself changes no move count (centre
      // r21.145 -> r20.475, path -4.2 mm). History: 202 moves
      // / 5 slices / 42,003,556 bytes / 149.2349542851873 s
      // (V4.20 format 2, B24 port 2f02bc2; the sim passes
      // only because the F10 validator excuses the deliberate
      // B24 overcut, sim_validate.ts buildStockOverlay).
      const r = runBun(["camwise.ts", "sim", "--verify", apiDir, "--json"]);
      expect(r.code).toBe(0);
      const simBody = JSON.parse(r.out);
      const sim = (simBody.job ?? {}).sim ?? {};
      const cps = sim.checkpoints ?? {};
      expect(simBody.ok).toBe(true);
      expect(sim.pitch_mm).toBe(0.05);
      expect(sim.pitch_coarse).toBe(false);
      expect(cps.file).toBe("sim/delta.bin");
      expect(cps.format).toBe(2);
      expect(cps.moves).toBe(2465);
      expect(cps.slices).toBe(12);
      // v428fullpassh2pins re-pin (bisect measured, moves
      // 2465 / slices 12 / checkpoint indices unchanged):
      // bytes 46599340 -> 46525692 and final time
      // 363.11004235487354 -> 362.75004235487353 =
      // v428kookabussidebgouge deferred-B Z shift (time
      // -0.22056474354414, bytes unchanged) +
      // v428kookabuschecka mirror plunge shift (bytes
      // -73648, time -0.13943525645587);
      // holder410regen tree measured identical to
      // sidebgouge, checka tree identical to HEAD.
      expect(cps.bytes).toBe(46525692);
      expect(cps.checkpoints).toEqual([
        { move: 0, slice: -1, time_s: 0 },
        { move: 2402, slice: 9, time_s: 303.3305811255294 },
        { move: 2465, slice: 11, time_s: 362.75004235487353 },
      ]);
      expect(existsSync(join(apiDir, "sim", "delta.bin"))).toBe(true);
      expect(statSync(join(apiDir, "sim", "delta.bin")).size).toBe(cps.bytes);
      expect(readFileSync(join(apiDir, "job.json")).equals(readFileSync(join(apiDir, "manifest.json")))).toBe(true);
    },
    TIMEOUT,
  );
});

afterAll(async () => {
  if (serverProc) {
    try {
      serverProc.kill();
      await Promise.race([serverProc.exited, Bun.sleep(5000)]);
      if (serverProc.exitCode === null) serverProc.kill(9);
    } catch {
      // Already dead.
    }
    serverProc = null;
  }
  if (serveProc) {
    // ESRCH-tolerant (already dead is fine); real kill failures
    // surface instead of being swallowed by a catch-all.
    killProcessGroup(serveProc.pid!);
    serveProc = null;
  }
  rmSync(HOME, { recursive: true, force: true });
  rmSync(CLI_JOB_DIR, { recursive: true, force: true });
});
