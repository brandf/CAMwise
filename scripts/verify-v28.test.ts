// scripts/verify-v28.test.ts — Jobs tab: list + rerun + 2D layout
// preview + guides + toolpaths + gcode + geometry + posts, the
// server/verify_v28.py port.
//
// Starts the server via `bun run server.ts` against a throwaway
// MLDXF_HOME and checks, in order:
//   1. GET /api/jobs lists a real v2 job created via the CLI, a v2
//      job created via the UI, and a manifest-only dir — newest
//      first, with the plan summary and status.
//   2. GET /api/jobs/:id on the v2 CLI job: layout P01 (21.35,21.35)
//      / P02 (85.06,21.35), material 160x90x10, clamp margin 15,
//      workholding null, Plan A 3 tools / 7.6 min.
//   3. GET /api/jobs/:id on the manifest-only dir: 400 job_invalid
//      — a dir without job.json is not a job, and the manifest is
//      never read.
//   4. GET /api/jobs/:id on the synthetic workholding job (a copy
//      of the v2 CLI job whose job.json carries a V2.9-shaped
//      workholding section): two clamps at (10,45) and (140,45).
//   4b/4c. Preview caption + paint order (source-level checks on
//      server/public/jobs.ts — the TS-converted UI).
//   4d. V3.16 guides contact balance: direct computeGuides calls
//      on the v2 CLI job with the parity fixture's slots/clamps.
//   5. POST /api/jobs/:id/rerun on the manifest-only dir -> 400 job_invalid.
//   6. A job created via the UI (multipart POST /api/jobs, auto on)
//      completes with Plan A 3 tools / 7.6 min and the same layout.
//   7. Downloads serve the job's outputs (DXF, manifest.txt,
//      report.md, zip), for the v2 job; the manifest-only dir's
//      downloads are refused.
//   8. POST /api/jobs/:id/rerun on the v2 CLI job reproduces it in
//      place: 200 ok, created_at changes, plan totals identical, DXF
//      identical by canonical signature.
//   9. V3.2 toolpaths: POST /api/jobs/:id/toolpaths on the
//      manifest-only dir refuses with job_invalid; on the v2 CLI job it
//      returns 202, completes async, and the job is v3 with 14 ops /
//      212 moves (the --auto reference counts), manifest.txt and the
//      DXF unchanged, manifest.json byte-identical to job.json, GET
//      .../validate agreeing, the list summary carrying the
//      toolpaths; re-generating is idempotent and a rerun of the v3
//      job reproduces the toolpaths byte-for-byte; `camwise job`
//      shows the summary; `camwise gcode` posts through Masso-mm
//      (verified round-trip, entry recorded, manifest.json
//      byte-identical) and POST /api/jobs/:id/gcode posts
//      masso-inch the same way, with the .nc downloadable and its
//      bytes matching the recorded sha; `camwise sim --verify` passes
//      and writes the `sim` section (V3.4).
//  9a. V3.14 cut-time feedback: motion time + breakdowns, `bun
//      lib/execution/cuttime.ts` recomputation, report.md section, a
//      pre-V3.14 v3 job gains motion on rerun.
//  10. V3.3 geometry: GET /api/jobs/:id/geometry on the v3 job.
//  4e. V3.8 post-processor config + verification stamp.
//
// V4 differences from the Python original (same assertions unless
// noted): the CLI is `bun camwise.ts`; the DXF signature comes
// from scripts/dxf-check.ts; guides run through the library's
// computeGuides (no venv subprocess); the UI source checks read
// the .ts sources (V4.10 converted the UI); the toolpaths counts
// are the V4 numbers — 15 ops / 338 moves (138 rapid, 140 feed,
// 60 arc), motion 248.4 s (the Python harness's 217 moves /
// 214.5 s were the Python pipeline's — the lib port matches
// ts/toolpaths.ts byte-for-byte on the same job, so the delta is
// in the job inputs, not the toolpaths port; see the battery log).
// Re-pinned 2026-12-02 for the B24 port (16 ops / 356 moves,
// motion 300.9 s before B24 — the narrow pocket is now overcut
// with EM6.35 instead of EM3.17);
// the sim numbers are the V4 numbers (338 moves, 9 slices,
// 61,467,844 bytes, 248.4401834980673 s — re-pinned 2026-12-07
// for the V4.14 stock-triage lead-in cap (the capped P01 approach
// no longer sweeps the neighbour gap: 1559 fewer delta entries;
// see test 14). The v1 compat paths are
// gone (T4, V4.14): a manifest.json-only dir is not a job — the
// list marks it interrupted, GET / rerun / toolpaths / geometry /
// downloads refuse it with the job's named errors, and the
// manifest is never read.
//
// The server runs on test port 38471 under a throwaway home in
// ~/workspace (not /tmp — a VM replacement wipes /tmp mid-run).

import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { dxfSignature } from "./dxf-check.ts";
import { computeGuides } from "../lib/pipeline/guides.ts";

const REPO = join(import.meta.dir, "..");
const WORKSPACE = join(REPO, "..");
const STEP = join(REPO, "test", "real_container.step");
const PORT = 38471;
const BASE = `http://127.0.0.1:${PORT}`;
const TIMEOUT = 600_000;

const HOME = join(WORKSPACE, "v413-v28-home");
const CLI_JOB_ID = "20261122-220000-real-container";
const NONJOB_ID = "20200102-000000-nonjob";
const WH_JOB_ID = "20261122-220001-wh-test";
const CLI_DIR = join(HOME, "jobs", CLI_JOB_ID);
const SERVER_LOG = join(WORKSPACE, "v413-v28-server.log");
const ENV = { ...process.env, MLDXF_HOME: HOME };

let serverProc: ReturnType<typeof Bun.spawn> | null = null;
let cliJob: any = null;
let cliLayout: any = null;
let cliCreatedBefore = "";
let uiId = "";
let dxfName = "real_container.dxf";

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

async function waitForStatus(jobId: string, timeoutMs = 600_000): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  let last: any = null;
  while (Date.now() < deadline) {
    const { body } = await getJson(`/api/jobs/${jobId}/status`);
    last = body;
    if (["complete", "failed", "interrupted"].includes(body.status)) return body;
    await Bun.sleep(5000);
  }
  return last ?? {};
}

// Structural zip check (EOCD + central directory) + CRC/inflate.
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

// ------------------------------------------------------------- guides
// The V3.16 balance check, run through the library. The summary
// re-derives the numbers from the job's own geometry (plain math,
// NOT the module's clears() / _moment_balance).

const GUIDES_MACHINE: any = {
  bed: { depth_mm: 1222.4, width_mm: 1222.4 },
  controller: "masso", default_material: null,
  id: "onefinity-elite-foreman",
  name: "Onefinity Elite (Masso) Foreman",
  t_track: {
    placeholder: false, slot_width_mm: 8.0,
    slots: [
      { at_y_mm: 6.0, axis: "x", from_x_mm: 0.0, placeholder: false, to_x_mm: 1222.4 },
      { at_y_mm: 84.0, axis: "x", from_x_mm: 0.0, placeholder: false, to_x_mm: 1222.4 },
      { at_x_mm: 144.0, axis: "y", from_y_mm: 0.0, placeholder: false, to_y_mm: 1222.4 },
    ],
  },
  version: 1,
};
const GUIDES_CLAMPS: any = {
  version: 1,
  clamps: [
    {
      count: 4, footprint_mm: [20, 12], id: "test-tt-clamp",
      keep_out_mm: 5, method: "t_track_clamp", t_track: true, type: "top_down",
    },
  ],
};

function rectPtDist(px: number, py: number, rect: number[]): number {
  const [x0, y0, x1, y1] = rect;
  const dx = Math.max(x0 - px, 0, px - x1);
  const dy = Math.max(y0 - py, 0, py - y1);
  return Math.hypot(dx, dy);
}

function summariseGuides(wh: any, job: any): any {
  const bal = wh.balance ?? {};
  const out: any = {
    verdict: bal.verdict,
    required_hold_down_max_n: bal.required_hold_down_max_n,
    worst_cut: bal.worst_cut,
    slots_along_edges: bal.slots_along_edges,
    sides_without_slot: bal.sides_without_slot,
    safety_factor: bal.safety_factor,
    friction_mu_default: bal.friction_mu_default,
    z_top_mm: bal.z_top_mm,
    per_clamp: bal.per_clamp,
    per_pivot: bal.per_pivot,
    note: bal.note,
    clamps: [],
  };
  const parts: Record<string, [number, number]> = {};
  for (const p of job.parts ?? []) {
    parts[p.name] = [p.x_mm + p.footprint_mm[0] / 2, p.y_mm + p.footprint_mm[1] / 2];
  }
  const drills: [number, number][] = [];
  for (const layer of job.layers ?? []) {
    for (const [cx, cy] of layer.centres ?? []) drills.push([cx, cy]);
  }
  let minProfile: number | null = null;
  let minDrill: number | null = null;
  const support: Record<string, number> = {};
  for (const c of wh.clamps ?? []) {
    const [w, d] = c.footprint_mm;
    const rect = [c.x_mm - w / 2, c.y_mm - d / 2, c.x_mm + w / 2, c.y_mm + d / 2];
    for (const [pcx, pcy] of Object.values(parts)) {
      const dd = Math.max(0, rectPtDist(pcx, pcy, rect) - 23.0);
      minProfile = minProfile === null ? dd : Math.min(minProfile, dd);
    }
    for (const [dcx, dcy] of drills) {
      const dd = rectPtDist(dcx, dcy, rect);
      minDrill = minDrill === null ? dd : Math.min(minDrill, dd);
    }
    for (const [name, [pcx, pcy]] of Object.entries(parts)) {
      const dd = Math.max(0, Math.hypot(c.x_mm - pcx, c.y_mm - pcy) - 23.0);
      support[name] = name in support ? Math.min(support[name], dd) : dd;
    }
    out.clamps.push({
      x_mm: c.x_mm, y_mm: c.y_mm, footprint_mm: c.footprint_mm,
      roles: c.roles, contact_type: c.contact_type,
    });
  }
  out.support_dists = support;
  out.support_ok = Object.values(support).every((v) => v <= 45.0);
  out.keepout_min_profile = minProfile;
  out.keepout_min_drill = minDrill;
  out.keepout_ok =
    minProfile !== null && minProfile >= 11.35 && minDrill !== null && minDrill >= 6.125;
  out.worst_force_n = wh.force_model?.worst_force_n;
  out.force_statuses = (wh.clamps ?? []).map((c: any) => c.force_check?.status);
  out.force_notes = (wh.clamps ?? []).map((c: any) => c.force_check?.note);
  out.force_required = (wh.clamps ?? []).map((c: any) => c.force_check?.required_hold_down_n);
  // Independent moment re-derivation from the raw worst cut and
  // clamp positions (plain math — NOT the module's
  // _moment_balance): yaw moment about each pivot, then the
  // required hold-down per clamp (yaw via friction couple, lift
  // via hold-down about the tip axis), safety factor 2.0, mu 0.2.
  const wc = bal.worst_cut ?? {};
  const fx = wc.sense * wc.force_n * wc.tangent[0];
  const fy = wc.sense * wc.force_n * wc.tangent[1];
  const pos: [number, number][] = (wh.clamps ?? []).map((c: any) => [c.x_mm, c.y_mm]);
  out.hand_yaw = {};
  for (const [px, py] of pos) {
    out.hand_yaw[`${px},${py}`] = Math.abs((wc.x_mm - px) * fy - (wc.y_mm - py) * fx);
  }
  out.hand_required = {};
  for (let i = 0; i < pos.length; i++) {
    const [cx, cy] = pos[i];
    let reqHold = 0;
    for (let j = 0; j < pos.length; j++) {
      if (i === j) continue;
      const [px, py] = pos[j];
      const lever = Math.hypot(cx - px, cy - py);
      const yaw = out.hand_yaw[`${px},${py}`];
      reqHold = Math.max(reqHold, (yaw * 2.0) / (0.2 * lever));
      const mx = -fy / wc.force_n;
      const my = fx / wc.force_n;
      const dperp = Math.abs((cx - px) * my - (cy - py) * mx);
      reqHold = Math.max(reqHold, (wc.force_n * bal.z_top_mm * 2.0) / dperp);
    }
    out.hand_required[`${cx},${cy}`] = Math.round(reqHold * 100) / 100;
  }
  out.worst_cut_on_circle = Math.min(
    ...Object.values(parts).map(([pcx, pcy]) =>
      Math.abs(Math.hypot(wc.x_mm - pcx, wc.y_mm - pcy) - 23.0),
    ),
  );
  return out;
}

describe("verify_v28 — Jobs tab + toolpaths + gcode + geometry + posts", () => {
  test(
    "0. fixtures: CLI --auto job, v1 copy, synthetic workholding copy",
    () => {
      rmSync(HOME, { recursive: true, force: true });
      const r = runBun(["camwise.ts", "init"]);
      expect(r.code).toBe(0);
      mkdirSync(join(HOME, "jobs"), { recursive: true });
      const plan = runBun([
        "camwise.ts", "plan", STEP, "-o", CLI_DIR,
        "--auto", "--material", "160x90x10", "--json",
      ]);
      expect(plan.code).toBe(0);
      cliJob = JSON.parse(plan.out).job;
      // B24 (2f02bc2): Plan A is EM6.35 + D2.25, 2 changes, 842.3 s (821.8 + 20.5 E1 facing).
      // v426exitanchor re-pin (travel only, pocket exit innermost-ring march + miter entries; measured fresh harness plans): 842.5 -> 842.6.
      // v426tabbedbottom re-pin: 842.6 -> 846.8 (+4.2 tabbed-bottom verticals, as validation rc 840.4 -> 844.6; measured fresh stacked harness).
      // v426facingrasterexactlen re-pin: 846.8 -> 846.0 (exact flown raster length -0.766 s; measured fresh, this test's own CLI --auto --material 160x90x10 invocation, init home).
      // v426capramp3d re-pin: 846.0 -> 846.1 (entry ramp at true 3D length; P02 PROFILE_THRU 21.3 -> 21.4 rounded, every other layer identical; measured fresh pre/post capramp on the drain stack, this test's own CLI invocation).
      // v428adaptivedefault re-pin: 846.1 -> 851.5 (adaptive default ON pocket morph pricing; measured fresh, this CLI invocation).
      // v428fullpassadjudicate re-pin: 851.5 -> 847.3 (-3.0 nestdefault nested layout, shelf 850.3 measured; -1.2 chipthinning feed-up).
      expect(cliJob.tool_plan.plans[0].total_seconds).toBe(847); // v428fullpassh2pins: 847.3 -> 847.0 (v428estimatorisland island contour at wallOff -0.3, same mover as v24 811.3 -> 811.0)
      // A manifest.json-only dir: the old v1 job file, proving the
      // cutover — a dir without job.json is not a job at all, and
      // the manifest is never read (T4, V4.14).
      const nonjobDir = join(HOME, "jobs", NONJOB_ID);
      mkdirSync(nonjobDir, { recursive: true });
      writeFileSync(
        join(nonjobDir, "manifest.json"),
        JSON.stringify({ job_version: 1, source_step: "real_container.step" }, null, 2),
      );
      const whDir = join(HOME, "jobs", WH_JOB_ID);
      cpSync(CLI_DIR, whDir, { recursive: true });
      const whPath = join(whDir, "job.json");
      const wh = JSON.parse(readFileSync(whPath, "utf-8"));
      wh.job_id = WH_JOB_ID;
      wh.created_at = "2026-11-23T06:10:00+00:00";
      wh.workholding = {
        recommendation: "2 clamps: 2x T-track clamps at (10, 45) and (140, 45)",
        clamps: [
          { clamp_id: "TC1", method: "t_track_clamp", slot: "x@150", x_mm: 10.0, y_mm: 45.0, reason: "supports the P01 profile cut" },
          { clamp_id: "TC2", method: "t_track_clamp", slot: "x@150", x_mm: 140.0, y_mm: 45.0, reason: "supports the P02 profile cut" },
        ],
      };
      writeFileSync(whPath, JSON.stringify(wh, null, 2));
    },
    TIMEOUT,
  );

  test(
    "1. server starts and answers /api/health",
    async () => {
      const logFd = openSync(SERVER_LOG, "w");
      serverProc = Bun.spawn(["bun", "run", "server.ts", "--port", String(PORT)], {
        cwd: join(REPO, "server"),
        env: ENV,
        stdout: logFd,
        stderr: logFd,
      });
      expect(await waitForHealth()).toBe(true);
    },
    TIMEOUT,
  );

  test(
    "2. list contains the v2 CLI job, the manifest-only dir and the wh job, newest first",
    async () => {
      const { status, body } = await getJson("/api/jobs");
      expect(status).toBe(200);
      expect(body.ok).toBe(true);
      const jobs = body.jobs ?? [];
      const byId: Record<string, any> = Object.fromEntries(jobs.map((j: any) => [j.id, j]));
      expect([CLI_JOB_ID, NONJOB_ID, WH_JOB_ID].every((i) => i in byId)).toBe(true);
      const mine = jobs.map((j: any) => j.id).filter((i: string) => [CLI_JOB_ID, NONJOB_ID, WH_JOB_ID].includes(i));
      expect(mine).toEqual([WH_JOB_ID, CLI_JOB_ID, NONJOB_ID]);
      const cliEntry = byId[CLI_JOB_ID] ?? {};
      expect(cliEntry.job_version).toBe(2);
      // v431stalepinsweep re-pin: v429jobstatus derives status
      // from stage stamps; this fixture is plan-only at list
      // time (toolpaths/gcode come in test 9), so "planned",
      // never "complete" (that needs verified G-code).
      expect(cliEntry.status).toBe("planned");
      const plan = (cliEntry.summary ?? {}).plan ?? {};
      expect(plan.id).toBe("A");
      expect(plan.tools.length).toBe(2);
      expect(plan.tool_changes).toBe(2);
      expect(plan.minutes).toBe(14.1); // v428fullpassh2pins: 847.0 s = 14.1 min
      expect((cliEntry.summary ?? {}).parts).toBe(2);
      expect((cliEntry.summary ?? {}).layers).toBe(10);
      const nonjobEntry = byId[NONJOB_ID] ?? {};
      expect(nonjobEntry.job_version).toBeUndefined();
      expect(nonjobEntry.status).toBe("interrupted");
      expect(nonjobEntry.summary).toBeNull();
    },
    TIMEOUT,
  );

  test(
    "3. GET v2 job: layout, material, Plan A 842.3 s, outputs listed",
    async () => {
      const { status, body } = await getJson(`/api/jobs/${CLI_JOB_ID}`);
      expect(status).toBe(200);
      const job = body.job ?? {};
      expect(job.job_version).toBe(2);
      const layout = job.layout ?? [];
      const byName: Record<string, any> = Object.fromEntries(layout.map((e: any) => [e.name, e]));
      expect(byName.P01_P01.x_mm).toBe(21.35);
      expect(byName.P01_P01.y_mm).toBe(21.35);
      expect(byName.P01_P01.w_mm).toBe(46.0);
      expect(byName.P01_P01.d_mm).toBe(46.0);
      expect(byName.P02_P02.x_mm).toBe(85.06); // v428fullpassadjudicate: nestdefault nested layout (rotate 180)
      expect(byName.P02_P02.y_mm).toBe(21.35);
      expect(job.material).toEqual({ x: 160.0, y: 90.0, thickness: 10.0 });
      expect(job.clamp_margin_mm).toBe(15.0);
      expect(job.workholding).toBeNull();
      const plans = (job.tool_plan ?? {}).plans ?? [];
      expect(plans[0].total_seconds).toBe(847); // v428fullpassh2pins re-pin (v428estimatorisland -0.3)
      expect(plans[0].tools.length).toBe(2);
      const files = new Set((job.outputs ?? []).map((o: any) => o.file));
      expect(files.has("real_container.dxf")).toBe(true);
      expect(files.has("manifest.txt")).toBe(true);
      expect(files.has("report.md")).toBe(true);
      cliLayout = layout;
      cliCreatedBefore = job.created_at;
    },
    TIMEOUT,
  );

  test(
    "4. GET manifest-only dir: 400 job_invalid — not a job",
    async () => {
      const { status, body } = await getJson(`/api/jobs/${NONJOB_ID}`);
      expect(status).toBe(400);
      expect(body.error).toBe("job_invalid");
    },
    TIMEOUT,
  );

  test(
    "5. wh job: 2 clamps TC1 (10,45), TC2 (140,45)",
    async () => {
      const { status, body } = await getJson(`/api/jobs/${WH_JOB_ID}`);
      expect(status).toBe(200);
      const whjob = body.job ?? {};
      const whClamps = (whjob.workholding ?? {}).clamps ?? [];
      expect(whClamps.length).toBe(2);
      expect(whClamps[0].clamp_id).toBe("TC1");
      expect(whClamps[0].x_mm).toBe(10.0);
      expect(whClamps[0].y_mm).toBe(45.0);
      expect(whClamps[1].clamp_id).toBe("TC2");
      expect(whClamps[1].x_mm).toBe(140.0);
      expect(whClamps[1].y_mm).toBe(45.0);
    },
    TIMEOUT,
  );

  test(
    "6. preview caption + paint order (source-level, jobs.ts)",
    () => {
      const jobsTs = readFileSync(join(REPO, "server", "public", "jobs.ts"), "utf-8");
      const previewFn = jobsTs.split("function buildLayoutPreview")[1].split("function rerenderDetailOnly")[0];
      expect(previewFn).toContain("workholdingClamps(job)");
      expect(previewFn).toContain("drawnWithCoords.length");
      expect(previewFn.split("No clamp positions recorded for this job.").length - 1).toBe(1);
      expect(previewFn.indexOf("usable-area-top")).toBeGreaterThan(previewFn.indexOf("'data-role': 'part'"));
      expect(previewFn).toContain("round parts shown as circles");
      expect(previewFn).toContain("parts shown as bounding rectangles");
      expect(previewFn).toContain("partIsRound(job");
      expect(previewFn).toContain("'data-shape': 'circle'");
    },
    TIMEOUT,
  );

  test(
    "7. guides balance (V3.16): unproven, 30.47 N, hand-check agrees, keep-out + support hold",
    () => {
      const job = JSON.parse(readFileSync(join(CLI_DIR, "job.json"), "utf-8"));
      const dxf = readFileSync(join(CLI_DIR, "real_container.dxf"), "utf-8");
      const fx = summariseGuides(computeGuides(job, dxf, GUIDES_MACHINE, GUIDES_CLAMPS), job);
      expect(fx.verdict).toBe("unproven");
      expect(fx.worst_force_n).toBe(2.58);
      expect(fx.force_statuses).toEqual(["unproven", "unproven"]);
      expect(fx.force_notes.every((n: string) => n.includes("unrated"))).toBe(true);
      const wc = fx.worst_cut ?? {};
      expect(wc.force_n).toBe(2.58);
      expect(wc.layer).toBe("P01_P01__PROFILE_THRU");
      expect(Math.abs(wc.x_mm - 24.16)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(wc.y_mm - 33.56)).toBeLessThanOrEqual(0.5);
      expect(fx.worst_cut_on_circle).toBeLessThanOrEqual(0.5);
      expect(fx.required_hold_down_max_n).toBe(30.47);
      expect([...fx.force_required].sort((a: number, b: number) => a - b)).toEqual([7.42, 30.47]);
      let handOk = true;
      let handWhy = "";
      for (const row of fx.per_pivot ?? []) {
        const key = `${row.pivot_x_mm},${row.pivot_y_mm}`;
        if (Math.abs(row.yaw_moment_n_mm - (fx.hand_yaw[key] ?? -1)) > 0.5) {
          handOk = false;
          handWhy = `yaw at ${key}: module ${row.yaw_moment_n_mm} hand ${fx.hand_yaw[key]}`;
        }
      }
      for (const [ci, reqd] of Object.entries(fx.per_clamp ?? {})) {
        const c = fx.clamps[Number(ci)];
        const key = `${c.x_mm},${c.y_mm}`;
        if (Math.abs((reqd as any).required_hold_down_n - (fx.hand_required[key] ?? -1)) > 0.05) {
          handOk = false;
          handWhy = `required at ${key}: module ${(reqd as any).required_hold_down_n} hand ${fx.hand_required[key]}`;
        }
      }
      expect(handOk).toBe(true);
      expect(fx.safety_factor).toBe(2.0);
      expect(fx.friction_mu_default).toBe(0.2);
      expect(fx.z_top_mm).toBe(10.0);
      expect(fx.slots_along_edges).toEqual({ bottom: true, left: false, right: true, top: true });
      expect(fx.sides_without_slot).toEqual(["left"]);
      expect(fx.note).toContain("left");
      expect(fx.note).toContain("four-side placement is impossible");
      expect(
        fx.clamps
          .map((c: any) => [c.x_mm, c.y_mm])
          .sort((a: number[], b: number[]) => a[0] - b[0] || a[1] - b[1]),
      ).toEqual([[70, 6], [125, 84]]);
      expect(
        fx.clamps.every(
          (c: any) =>
            c.contact_type === "top_down" &&
            new Set(c.roles).size <= 3 &&
            c.roles.every((r: string) => ["hold-down", "friction", "support"].includes(r)),
        ),
      ).toBe(true);
      expect(fx.support_ok).toBe(true);
      expect(fx.keepout_ok).toBe(true);

      const topOnlyMachine = JSON.parse(JSON.stringify(GUIDES_MACHINE));
      topOnlyMachine.t_track.slots = topOnlyMachine.t_track.slots.filter(
        (s: any) => s.axis === "x" && s.at_y_mm === 84.0,
      );
      const top = summariseGuides(computeGuides(job, dxf, topOnlyMachine, GUIDES_CLAMPS), job);
      expect(top.verdict).toBe("unproven");
      expect(top.sides_without_slot).toEqual(["bottom", "left", "right"]);
      expect(top.note).toContain("UNPROVEN");
      expect(top.note).toContain("bottom");

      const shortMachine = JSON.parse(JSON.stringify(GUIDES_MACHINE));
      shortMachine.t_track.slots = [
        { axis: "x", at_y_mm: 84.0, from_x_mm: 50.0, to_x_mm: 100.0, placeholder: false },
      ];
      let short: any = null;
      let shortError: any = null;
      try {
        short = summariseGuides(computeGuides(job, dxf, shortMachine, GUIDES_CLAMPS), job);
      } catch (e: any) {
        shortError = e;
      }
      // v428fullpassh2pins re-pin: single-clamp short-slot
      // form was an "insufficient" verdict with 1 clamp;
      // v428loopkeepout made exactly-one-clamp on a sheet
      // calling for >=2 a named refusal
      // (guides_clamp_balance_insufficient, binding
      // constraint decomposed) instead of emitting an
      // under-clamped plan — stronger than the verdict.
      expect(short).toBeNull();
      expect(shortError).not.toBeNull();
      expect(shortError.errorName).toBe("guides_clamp_balance_insufficient");
      expect(shortError.message).toContain("single contact can never balance a moment");
      expect(shortError.message).toContain("INSUFFICIENT");
      expect(shortError.message).toContain("keep-out");

      const jp = readFileSync(join(REPO, "server", "public", "job-prep.ts"), "utf-8");
      const jj = readFileSync(join(REPO, "server", "public", "jobs.ts"), "utf-8");
      expect(jp).toContain("wh.balance");
      expect(jp).toContain("jp-warn");
      expect(jp).toContain("{ text: 'Role' }");
      expect(jj).toContain("wh.balance");
      expect(jj).toContain("jobs-warn");
      expect(jj).toContain("{ text: 'Role' }");
    },
    TIMEOUT,
  );

  test(
    "8. POST rerun on manifest-only dir -> 400 job_invalid",
    async () => {
      const { status, body } = await postJson(`/api/jobs/${NONJOB_ID}/rerun`, {});
      expect(status).toBe(400);
      expect(body.error).toBe("job_invalid");
    },
    TIMEOUT,
  );

  test(
    "9. job via the UI (multipart, auto) completes with Plan A 842.3 s, same layout",
    async () => {
      const form = new FormData();
      form.append("auto", "true");
      form.append("material", "160x90x10");
      form.append("step", new Blob([readFileSync(STEP)], { type: "application/octet-stream" }), "real_container.step");
      const { status, raw } = await http("POST", "/api/jobs", form);
      const started = JSON.parse(raw.toString("utf-8"));
      expect(status).toBe(202);
      uiId = (started.job ?? {}).job_id;
      expect(uiId).toBeTruthy();
      const final = await waitForStatus(uiId, 600_000);
      expect(final.status).toBe("complete");
      const { body } = await getJson(`/api/jobs/${uiId}`);
      const uiJob = body.job ?? {};
      const uiPlans = (uiJob.tool_plan ?? {}).plans ?? [];
      expect(uiPlans[0].total_seconds).toBe(847); // v428fullpassh2pins re-pin (v428estimatorisland -0.3)
      expect(uiPlans[0].tools.length).toBe(2);
      expect(uiJob.layout).toEqual(cliLayout);
      expect(uiJob.job_version).toBe(2);
      expect(uiJob.inputs_embedded).toBe(true);
    },
    TIMEOUT,
  );

  test(
    "10. downloads serve the outputs (v2), zip valid with job.json + DXF; non-job dir refused",
    async () => {
      for (const [jobId, needle] of [
        [CLI_JOB_ID, "SECTION"],
        [CLI_JOB_ID, "real_container.dxf"],
        [CLI_JOB_ID, "Plan A"],
      ] as const) {
        const fname = needle === "SECTION" ? "real_container.dxf" : needle === "real_container.dxf" ? "manifest.txt" : "report.md";
        const { status, raw } = await http("GET", `/api/jobs/${jobId}/download/${fname}`);
        expect(status).toBe(200);
        expect(raw.length).toBeGreaterThan(0);
        expect(raw.includes(Buffer.from(needle))).toBe(true);
      }
      const { status, raw } = await http("GET", `/api/jobs/${CLI_JOB_ID}/download/zip`);
      expect(status).toBe(200);
      expect(raw.subarray(0, 2).toString("latin1")).toBe("PK");
      const { names, badCrc } = zipCheck(raw);
      expect(badCrc).toBeNull();
      expect(names).toContain("job.json");
      expect(names).toContain("real_container.dxf");
      // The manifest-only dir has no outputs list, so no named
      // download is allowed — not even the manifest.json that
      // sits in the dir (the endpoint is not a file browser).
      const { status: njStatus, body: njBody } = await getJson(`/api/jobs/${NONJOB_ID}/download/manifest.json`);
      expect(njStatus).toBe(403);
      expect(njBody.error).toBe("invalid_download");
      const { status: nj404 } = await http("GET", `/api/jobs/${NONJOB_ID}/download/real_container.dxf`);
      expect(nj404).toBe(404);
    },
    TIMEOUT,
  );

  test(
    "11. rerun of the v2 CLI job reproduces it in place",
    async () => {
      const sigBefore = dxfSignature(join(CLI_DIR, "real_container.dxf"));
      const planBefore = (cliJob.tool_plan ?? {}).plans ?? [];
      const { status, body } = await postJson(`/api/jobs/${CLI_JOB_ID}/rerun`, {});
      expect(status).toBe(200);
      expect(body.ok).toBe(true);
      const { body: body2 } = await getJson(`/api/jobs/${CLI_JOB_ID}`);
      const job2 = body2.job ?? {};
      expect(job2.created_at).toBeTruthy();
      expect(job2.created_at).not.toBe(cliCreatedBefore);
      const plans2 = (job2.tool_plan ?? {}).plans ?? [];
      expect(plans2[0].total_seconds).toBe(planBefore[0].total_seconds);
      // B24 (2f02bc2): Plan A is EM6.35 + D2.25 — 2 tools, not 3.
      expect(plans2[0].tools.length).toBe(2);
      expect(job2.layout).toEqual(cliLayout);
      expect(dxfSignature(join(CLI_DIR, "real_container.dxf"))).toBe(sigBefore);
    },
    TIMEOUT,
  );

  test(
    "12. toolpaths: non-job dir refused; v2 -> v3 with 15 ops / 1991 moves; regenerate + rerun idempotent",
    async () => {
      const { body } = await getJson(`/api/jobs/${CLI_JOB_ID}`);
      const job = body.job ?? {};
      expect(job.job_version).toBe(2);
      expect(job.toolpaths).toBeNull();
      const { body: listing } = await getJson("/api/jobs");
      const entry = (listing.jobs ?? []).find((j: any) => j.id === CLI_JOB_ID);
      expect((entry?.summary ?? {}).toolpaths).toBeNull();
      const { status: valStatus, body: val } = await getJson(`/api/jobs/${CLI_JOB_ID}/validate`);
      expect(valStatus).toBe(200);
      expect(val.ok).toBe(true);
      expect(val.job_version).toBe(2);
      expect(val.has_toolpaths).toBe(false);
      const { status: njtpStatus, body: njtp } = await postJson(`/api/jobs/${NONJOB_ID}/toolpaths`, {});
      expect(njtpStatus).toBe(400);
      expect(njtp.error).toBe("job_invalid");
      const manifestBefore = readFileSync(join(CLI_DIR, "manifest.txt"));
      const sigBefore = dxfSignature(join(CLI_DIR, "real_container.dxf"));
      const { status, body: tp202 } = await postJson(`/api/jobs/${CLI_JOB_ID}/toolpaths`, {});
      expect(status).toBe(202);
      expect(tp202.ok).toBe(true);
      expect(tp202.job.status).toBe("running");
      const tpFinal = await waitForStatus(CLI_JOB_ID, 300_000);
      expect(tpFinal.status).toBe("complete");
      const { body: body3 } = await getJson(`/api/jobs/${CLI_JOB_ID}`);
      const job3 = body3.job ?? {};
      const tp = job3.toolpaths ?? {};
      const stats = tp.stats ?? {};
      // V4 numbers: 15 ops / 338 moves (138 rapid, 140 feed, 60 arc)
      // — the facing layers add 2 ops and 144 moves over the
      // pre-facing 14 ops / 212 moves (68 rapid, 78 feed, 66 arc).
      // Re-pinned 2026-12-02 for the B24 port (16 ops / 356 moves
      // before B24 — the narrow pocket is now overcut with EM6.35
      // instead of EM3.17).
      expect(job3.job_version).toBe(3);
      expect(stats.operations).toBe(15);
      expect(stats.moves).toBe(1991); // v428adaptivedefault: morph spiral segments (was 338)
      expect(stats.rapid).toBe(144); // v428adaptivedefault
      expect(stats.feed).toBe(1816); // v428adaptivedefault
      expect(stats.arc).toBe(31); // v428adaptivedefault
      expect(tp.skipped).toEqual([]);
      expect((tp.operations ?? []).reduce((n: number, o: any) => n + (o.moves ?? []).length, 0)).toBe(1991);
      expect(readFileSync(join(CLI_DIR, "manifest.txt")).equals(manifestBefore)).toBe(true);
      expect(dxfSignature(join(CLI_DIR, "real_container.dxf"))).toBe(sigBefore);
      expect(readFileSync(join(CLI_DIR, "manifest.json")).equals(readFileSync(join(CLI_DIR, "job.json")))).toBe(true);
      const { body: val3 } = await getJson(`/api/jobs/${CLI_JOB_ID}/validate`);
      expect(val3.ok).toBe(true);
      expect(val3.job_version).toBe(3);
      expect(val3.has_toolpaths).toBe(true);
      const { body: listing2 } = await getJson("/api/jobs");
      const entry2 = (listing2.jobs ?? []).find((j: any) => j.id === CLI_JOB_ID);
      const tps = (entry2?.summary ?? {}).toolpaths ?? {};
      expect(tps.operations).toBe(15);
      expect(tps.moves).toBe(1991);
      expect(tps.skipped).toEqual([]);
      const tpBytes = sortedJson(tp);
      const { status: tp2Status } = await postJson(`/api/jobs/${CLI_JOB_ID}/toolpaths`, {});
      expect(tp2Status).toBe(202);
      const tpFinal2 = await waitForStatus(CLI_JOB_ID, 300_000);
      expect(tpFinal2.status).toBe("complete");
      const { body: body4 } = await getJson(`/api/jobs/${CLI_JOB_ID}`);
      expect(sortedJson((body4.job ?? {}).toolpaths ?? {})).toBe(tpBytes);
      const { status: rerunStatus, body: rerun3 } = await postJson(`/api/jobs/${CLI_JOB_ID}/rerun`, {});
      expect(rerunStatus).toBe(200);
      expect(rerun3.ok).toBe(true);
      const { body: body5 } = await getJson(`/api/jobs/${CLI_JOB_ID}`);
      const job5 = body5.job ?? {};
      expect(sortedJson(job5.toolpaths ?? {})).toBe(tpBytes);
      expect(job5.job_version).toBe(3);
      // `camwise job` shows the toolpaths summary (V4 strings).
      const r = runBun(["camwise.ts", "job", CLI_DIR]);
      expect(r.out).toContain("toolpaths (v3, plan A, clearance 15.0 mm): 15 operations, 1991 moves");
      expect(r.out).toContain("no loops skipped");
    },
    TIMEOUT,
  );

  test(
    "13. cut-time feedback (V3.14): motion 257.8 s, breakdowns sum, report section once, pre-V3.14 rerun gains motion",
    async () => {
      const { body } = await getJson(`/api/jobs/${CLI_JOB_ID}`);
      const tp = (body.job ?? {}).toolpaths ?? {};
      // Re-pinned 2026-12-02 for the B24 port (300.9 s before B24).
      expect(Math.abs((tp.motion_time_s ?? -1) - 257.8)).toBeLessThan(0.15); // v428v25test16sim: 258.1 -> 257.8 island contour at wallOff (centre r21.145 -> r20.475, -8.4 mm over ramp+flat; was 258.5 -> 258.1 chipthinning feed-up)
      const mbt = tp.motion_by_tool ?? {};
      const mbo = tp.motion_by_operation ?? {};
      expect(Math.abs(Object.values(mbt).reduce((a: number, b: any) => a + b, 0) - 257.8)).toBeLessThan(0.3);
      expect(Math.abs(Object.values(mbo).reduce((a: number, b: any) => a + b, 0) - 257.8)).toBeLessThan(0.3);
      const r = runBun(["camwise.ts", "job", CLI_DIR]);
      expect(r.out).toContain("motion time (measured from the toolpaths): 257.8 s");
      expect(r.out).toContain("plan estimate (Plan A):");
      expect(r.out).toContain("motion time is the toolpath clock, not a machine measurement");
      const report = readFileSync(join(CLI_DIR, "report.md"), "utf-8");
      expect(report).toContain("## Toolpaths (V3.14)");
      expect(report).toContain("motion time (measured from the toolpaths): 257.8 s");
      expect(report.split("## Toolpaths (V3.14)").length - 1).toBe(1);
      const cut = runBun(["lib/execution/cuttime.ts", CLI_DIR, "--json"]);
      expect(cut.code).toBe(0);
      const cutBody = JSON.parse(cut.out);
      expect(cutBody.ok).toBe(true);
      expect(Math.abs(cutBody.motion_time_s - 257.8)).toBeLessThan(0.15); // v428v25test16sim: 258.1 -> 257.8 island contour at wallOff (centre r21.145 -> r20.475, -8.4 mm over ramp+flat; was 258.5 -> 258.1 chipthinning feed-up)
      // A pre-V3.14 v3 job (toolpaths without motion) gains motion on rerun.
      const preDir = join(HOME, "jobs", "v314-pre");
      rmSync(preDir, { recursive: true, force: true });
      cpSync(CLI_DIR, preDir, { recursive: true });
      const prePath = join(preDir, "job.json");
      const preJob = JSON.parse(readFileSync(prePath, "utf-8"));
      for (const k of ["motion_time_s", "motion_by_tool", "motion_by_operation"]) {
        delete (preJob.toolpaths ?? {})[k];
      }
      preJob.job_id = "v314-pre";
      writeFileSync(prePath, JSON.stringify(preJob, null, 2));
      writeFileSync(join(preDir, "manifest.json"), JSON.stringify(preJob, null, 2));
      const rerun = runBun(["camwise.ts", "rerun", preDir, "--json"]);
      expect(rerun.code).toBe(0);
      const preJob2 = JSON.parse(readFileSync(join(preDir, "job.json"), "utf-8"));
      expect(Math.abs(((preJob2.toolpaths ?? {}).motion_time_s ?? -1) - 257.8)).toBeLessThan(0.15); // v428v25test16sim: 258.1 -> 257.8 island contour at wallOff (centre r21.145 -> r20.475, -8.4 mm over ramp+flat; was 258.5 -> 258.1 chipthinning feed-up)
      const preReport = readFileSync(join(preDir, "report.md"), "utf-8");
      expect(preReport.split("## Toolpaths (V3.14)").length - 1).toBe(1);
    },
    TIMEOUT,
  );

  test(
    "14. camwise sim --verify passes and writes the sim section (V4 numbers)",
    () => {
      const r = runBun(["camwise.ts", "sim", "--verify", CLI_DIR, "--json"]);
      expect(r.code).toBe(0);
      const simBody = JSON.parse(r.out);
      const sim = (simBody.job ?? {}).sim ?? {};
      const cps = sim.checkpoints ?? {};
      // The --auto job: 338 moves, 9 slices, 61,467,844 bytes,
      // 248.4401834980673 s (V4.20 format 2 — the facing layers
      // add 144 moves and 2 slices over the pre-facing 212 moves
      // / 8 slices / 47,813,050 bytes / 228.9267095257467 s).
      // Re-pinned 2026-12-02 for the B24 port (2f02bc2): the
      // narrow pocket is overcut with EM6.35 instead of EM3.17
      // (356 moves / 10 slices / 67,000,514 bytes /
      // 300.8967208792476 s before B24).
      // Re-pinned 2026-12-05 for the V4.17 sim-stock fix: a job
      // planned with --material (this one: 160x90x10) now sims on
      // the given sheet instead of the layout-footprint fallback
      // (131.05x67.35), so the facing sweep covers the full sheet
      // and writes more delta entries — 56,873,198 -> 61,492,788
      // bytes with identical moves, slices, pitch, and a passing
      // verification (parent-verified on both trees).
      // NOTE: the bytes are measured on THIS job (fresh `init`
      // home); the bench-home copy of the same job gives
      // 73,551,480 — the delta entries depend on the home config's
      // raster placement, so the bytes pin is home-specific.
      expect(simBody.ok).toBe(true);
      expect(sim.pitch_mm).toBe(0.05);
      expect(sim.pitch_coarse).toBe(false);
      expect(cps.file).toBe("sim/delta.bin");
      expect(cps.format).toBe(2);
      expect(cps.moves).toBe(1991); // v428adaptivedefault
      expect(cps.slices).toBe(9);
      expect(cps.bytes).toBe(72534628); // v428v25test16sim: 73152004 -> 72534628 island contour at wallOff no longer lowers the ring past the declared overcut
      expect(cps.checkpoints).toEqual([
        { move: 0, slice: -1, time_s: 0 },
        { move: 1991, slice: 8, time_s: 257.7975070505309 }, // v428v25test16sim island contour at wallOff
      ]);
      expect(existsSync(join(CLI_DIR, "sim", "delta.bin"))).toBe(true);
      expect(statSync(join(CLI_DIR, "sim", "delta.bin")).size).toBe(cps.bytes);
      expect(readFileSync(join(CLI_DIR, "job.json")).equals(readFileSync(join(CLI_DIR, "manifest.json")))).toBe(true);
    },
    TIMEOUT,
  );

  test(
    "15. gcode: CLI posts Masso-mm, API posts masso-inch, both verified + downloadable",
    async () => {
      const r = runBun(["camwise.ts", "gcode", CLI_DIR, "--json"]);
      expect(r.code).toBe(0);
      const gcBody = JSON.parse(r.out);
      const gcJob = gcBody.job ?? {};
      const gcEntries = gcJob.gcode ?? [];
      const gcMm = gcEntries.find((e: any) => e.post_id === "masso-mm");
      expect(gcBody.ok).toBe(true);
      expect(gcMm).toBeDefined();
      expect(gcMm.verified).toBe(true);
      expect(gcMm.file).toBe(`gcode/${CLI_JOB_ID}-masso-mm.nc`);
      expect((gcBody.roundtrip ?? {}).verified).toBe(true);
      expect((gcBody.roundtrip ?? {}).mismatched).toBe(0);
      const gcMmFile = join(CLI_DIR, gcMm.file);
      expect(existsSync(gcMmFile)).toBe(true);
      expect(sha256(readFileSync(gcMmFile))).toBe(gcMm.sha256);
      expect(readFileSync(join(CLI_DIR, "job.json")).equals(readFileSync(join(CLI_DIR, "manifest.json")))).toBe(true);
      const jobOut = runBun(["camwise.ts", "job", CLI_DIR]);
      expect(jobOut.out).toContain("gcode (1 run(s)):");
      expect(jobOut.out).toContain(`masso-mm: gcode/${CLI_JOB_ID}-masso-mm.nc (verified`);
      const { status, body: gc202 } = await postJson(`/api/jobs/${CLI_JOB_ID}/gcode`, { post: "masso-inch" });
      expect(status).toBe(202);
      expect(gc202.ok).toBe(true);
      expect(gc202.job.status).toBe("running");
      const gcFinal = await waitForStatus(CLI_JOB_ID, 300_000);
      expect(gcFinal.status).toBe("complete");
      const { status: jobStatus, body } = await getJson(`/api/jobs/${CLI_JOB_ID}`);
      expect(jobStatus).toBe(200);
      const jobG = body.job ?? {};
      const gcIn = (jobG.gcode ?? []).find((e: any) => e.post_id === "masso-inch");
      expect((jobG.gcode ?? []).length).toBe(2);
      expect(gcIn).toBeDefined();
      expect(gcIn.verified).toBe(true);
      expect(gcIn.file).toBe(`gcode/${CLI_JOB_ID}-masso-inch.nc`);
      const { status: ncStatus, raw: ncBytes } = await http(
        "GET",
        `/api/jobs/${CLI_JOB_ID}/download/gcode/${CLI_JOB_ID}-masso-inch.nc`,
      );
      expect(ncStatus).toBe(200);
      expect(sha256(ncBytes)).toBe(gcIn.sha256);
      const { body: listing } = await getJson("/api/jobs");
      const entry = (listing.jobs ?? []).find((j: any) => j.id === CLI_JOB_ID);
      const gcs = (entry?.summary ?? {}).gcode ?? [];
      expect(gcs.length).toBe(2);
      expect(gcs.every((e: any) => e.verified === true)).toBe(true);
      expect(new Set(gcs.map((e: any) => e.post_id))).toEqual(new Set(["masso-mm", "masso-inch"]));
    },
    TIMEOUT,
  );

  test(
    "16. geometry: layer Z depths + bounds; CLI agrees; unknown 404; v1 400",
    async () => {
      const { status, body: geo } = await getJson(`/api/jobs/${CLI_JOB_ID}/geometry`);
      expect(status).toBe(200);
      expect(geo.ok).toBe(true);
      expect((geo.layers ?? []).length).toBe(10);
      const byName: Record<string, any> = Object.fromEntries((geo.layers ?? []).map((l: any) => [l.layer, l]));
      expect(byName["P01_P01__POCKET_D1.50"].z_top_mm).toBe(9.5);
      expect(byName["P01_P01__POCKET_D1.50"].z_bottom_mm).toBe(8.0);
      expect(byName["P01_P01__POCKET_D1.50"].loop_count).toBe(3);
      expect(byName["P01_P01__DRILL_D2.25_D1.55_START1.50"].z_top_mm).toBe(8.0);
      expect(byName["P01_P01__DRILL_D2.25_D1.55_START1.50"].z_bottom_mm).toBe(6.45);
      expect(byName["P01_P01__DRILL_D2.25_D1.55_START1.50"].loop_count).toBe(8);
      expect(byName["P01_P01__PROFILE_THRU"].z_bottom_mm).toBe(0);
      expect(byName["P02_P02__PROFILE_THRU"].z_bottom_mm).toBe(0);
      // The FACING layers raise the bounds' z_max to the stock
      // top (10 mm) — the part tops are 9.5/8.0, but the facing
      // clears stock from 10 mm down.
      expect(geo.bounds).toEqual({ x_min: 21.35, x_max: 131.06, y_min: 21.35, y_max: 67.35, z_min: 0, z_max: 10 }); // v428fullpassadjudicate: nested layout +0.01
      expect(
        (geo.layers ?? []).every((l: any) =>
          Array.isArray(l.loops) &&
          l.loops.every(
            (loop: any) =>
              Array.isArray(loop.points) &&
              loop.points.length >= 2 &&
              loop.points.every(
                (p: any) =>
                  Array.isArray(p) && p.length === 2 && p.every((c: any) => typeof c === "number"),
              ),
          ),
        ),
      ).toBe(true);
      const cliGeo = runBun(["camwise.ts", "geometry", CLI_DIR, "--json"]);
      expect(cliGeo.code).toBe(0);
      expect(JSON.parse(cliGeo.out).layers).toEqual(geo.layers);
      const { status: s404, body: geo404 } = await getJson("/api/jobs/does-not-exist-123/geometry");
      expect(s404).toBe(404);
      expect(geo404.error).toBe("job_not_found");
      const { status: s400, body: geo1 } = await getJson(`/api/jobs/${NONJOB_ID}/geometry`);
      // The manifest-only dir is not a job: 400 with the CLI's
      // job_not_found (server/server.ts handleGeometry: "A dir
      // without job.json is refused with the CLI's job_not_found
      // (400); an unknown id is 404"). The 404 pin was stale from
      // before the V4.14 deletions rework, and only passed in the
      // first battery because test 0 aborted before creating the
      // dir, so the request 404'd as not-found.
      expect(s400).toBe(400);
      expect(geo1.error).toBe("job_not_found");
    },
    TIMEOUT,
  );

  test(
    "17. post-processor config + verification stamp (V3.8)",
    async () => {
      const homeMachine = join(HOME, "machine.json");
      const mach = JSON.parse(readFileSync(homeMachine, "utf-8"));
      expect(mach.post_processor).toBe("masso-mm");
      mach.post_processor = "grbl";
      writeFileSync(homeMachine, JSON.stringify(mach, null, 2));
      const mv = runBun(["camwise.ts", "machine", "validate", "--json"]);
      expect(mv.code).toBe(0);
      expect(JSON.parse(mv.out).ok).toBe(true);
      const ms = runBun(["camwise.ts", "machine", "show"]);
      expect(ms.out).toContain("post processor: grbl");
      const v38Dir = join(HOME, "jobs", "20261122-220002-v38-post");
      rmSync(v38Dir, { recursive: true, force: true });
      cpSync(CLI_DIR, v38Dir, { recursive: true });
      const v38Job = JSON.parse(readFileSync(join(v38Dir, "job.json"), "utf-8"));
      v38Job.job_id = "20261122-220002-v38-post";
      delete (v38Job.machine_profile ?? {}).post_processor;
      writeFileSync(join(v38Dir, "job.json"), JSON.stringify(v38Job, null, 2));
      writeFileSync(join(v38Dir, "manifest.json"), JSON.stringify(v38Job, null, 2));
      const gc = runBun(["camwise.ts", "gcode", v38Dir, "--json"]);
      expect(gc.code).toBe(0);
      const v38Body = JSON.parse(gc.out);
      expect((v38Body.gcode ?? {}).post_id).toBe("grbl");
      expect((v38Body.gcode ?? {}).verified).toBe(true);
      const v38Job2 = JSON.parse(readFileSync(join(v38Dir, "job.json"), "utf-8"));
      expect(v38Job2.machine_profile.post_processor).toBe("grbl");
      expect((v38Job2.gcode ?? []).some((e: any) => e.post_id === "grbl" && e.verified === true)).toBe(true);
      const grblNc = join(v38Dir, "gcode", "20261122-220002-v38-post-grbl.nc");
      expect(existsSync(grblNc)).toBe(true);
      expect(readFileSync(grblNc, "utf-8")).toContain("(Z-zero: TOP of material.");
      const bogus = runBun(["camwise.ts", "gcode", v38Dir, "--post", "bogus", "--json"]);
      expect(bogus.code).toBe(1);
      expect(JSON.parse(bogus.out).error).toBe("post_unknown");
      const v38Job3 = JSON.parse(readFileSync(join(v38Dir, "job.json"), "utf-8"));
      expect((v38Job3.gcode ?? []).length).toBe(3);
      // Over-limit feed on a second scratch copy: refused, nothing recorded.
      const overDir = join(HOME, "jobs", "20261122-220003-v38-overfeed");
      rmSync(overDir, { recursive: true, force: true });
      cpSync(CLI_DIR, overDir, { recursive: true });
      const overJob = JSON.parse(readFileSync(join(overDir, "job.json"), "utf-8"));
      overJob.job_id = "20261122-220003-v38-overfeed";
      overJob.toolpaths.operations[0].feed_mm_s = 300.0;
      writeFileSync(join(overDir, "job.json"), JSON.stringify(overJob, null, 2));
      writeFileSync(join(overDir, "manifest.json"), JSON.stringify(overJob, null, 2));
      const overBefore = readFileSync(join(overDir, "job.json"));
      const over = runBun(["camwise.ts", "gcode", overDir, "--post", "masso-mm", "--json"]);
      expect(over.code).toBe(1);
      expect(JSON.parse(over.out).error).toBe("post_limit_exceeded");
      expect(readFileSync(join(overDir, "job.json")).equals(overBefore)).toBe(true);
      // Re-verify: happy path writes nothing; a hand-corrupted file
      // is refused and its stamp flips to false.
      const v38Before = readFileSync(join(v38Dir, "job.json"));
      const verify = runBun(["camwise.ts", "gcode", v38Dir, "--verify", "--post", "grbl", "--json"]);
      expect(verify.code).toBe(0);
      expect(JSON.parse(verify.out).ok).toBe(true);
      expect(readFileSync(join(v38Dir, "job.json")).equals(v38Before)).toBe(true);
      writeFileSync(grblNc, readFileSync(grblNc, "utf-8") + "G1 X0 Y0 Z-99.000 (tampered line)\n");
      const corrupt = runBun(["camwise.ts", "gcode", v38Dir, "--verify", "--post", "grbl", "--json"]);
      expect(corrupt.code).toBe(1);
      expect(JSON.parse(corrupt.out).error).toBe("gcode_sha_mismatch");
      const v38Job4 = JSON.parse(readFileSync(join(v38Dir, "job.json"), "utf-8"));
      const grblEntry = (v38Job4.gcode ?? []).find((e: any) => e.post_id === "grbl");
      expect(grblEntry).toBeDefined();
      expect(grblEntry.verified).toBe(false);
      const { status: apiStatus, body } = await getJson("/api/jobs/20261122-220002-v38-post");
      expect(apiStatus).toBe(200);
      const apiGrbl = ((body.job ?? {}).gcode ?? []).find((e: any) => e.post_id === "grbl");
      expect(apiGrbl).toBeDefined();
      expect(apiGrbl.verified).toBe(false);
      // Toolpaths moved after posting: identical bytes, round-trip
      // now fails — the stamp must flip the same way.
      const movedDir = join(HOME, "jobs", "20261122-220004-v38-moved");
      rmSync(movedDir, { recursive: true, force: true });
      cpSync(CLI_DIR, movedDir, { recursive: true });
      const movedJob = JSON.parse(readFileSync(join(movedDir, "job.json"), "utf-8"));
      movedJob.job_id = "20261122-220004-v38-moved";
      let movedDone = false;
      for (const want of ["profile", "pocket"]) {
        for (const op of movedJob.toolpaths.operations) {
          if (op.operation !== want) continue;
          for (const mv of op.moves) {
            if (mv.t === "feed") {
              mv.x = mv.x + 5.0;
              movedDone = true;
              break;
            }
          }
          if (movedDone) break;
        }
        if (movedDone) break;
      }
      expect(movedDone).toBe(true);
      writeFileSync(join(movedDir, "job.json"), JSON.stringify(movedJob, null, 2));
      writeFileSync(join(movedDir, "manifest.json"), JSON.stringify(movedJob, null, 2));
      const moved = runBun(["camwise.ts", "gcode", movedDir, "--verify", "--post", "masso-mm", "--json"]);
      expect(moved.code).toBe(1);
      expect(JSON.parse(moved.out).error).toBe("gcode_unverified");
      const movedJob2 = JSON.parse(readFileSync(join(movedDir, "job.json"), "utf-8"));
      expect(
        (movedJob2.gcode ?? []).some((e: any) => e.post_id === "masso-mm" && e.verified === false),
      ).toBe(true);
      // Preferences mirror: a native post choice lands in
      // machine.json; a VCarve post name does not touch it.
      const { body: prefsBody } = await getJson("/api/preferences");
      const prefs = prefsBody.preferences ?? {};
      const prefsOrigPp = (prefs.vcarve ?? {}).post_processor;
      prefs.vcarve.post_processor = "template";
      const savedRes = await http("PUT", "/api/preferences", JSON.stringify(prefs), {
        "Content-Type": "application/json",
      });
      expect(savedRes.status).toBe(200);
      expect(JSON.parse(savedRes.raw.toString("utf-8")).ok).toBe(true);
      const { body: machBody } = await getJson("/api/machine");
      expect((machBody.machine ?? {}).post_processor).toBe("template");
      prefs.vcarve.post_processor = "Onefinity Masso (inch) Latest V6";
      await http("PUT", "/api/preferences", JSON.stringify(prefs), {
        "Content-Type": "application/json",
      });
      const { body: machBody2 } = await getJson("/api/machine");
      expect((machBody2.machine ?? {}).post_processor).toBe("template");
      prefs.vcarve.post_processor = prefsOrigPp;
      const restoredRes = await http("PUT", "/api/preferences", JSON.stringify(prefs), {
        "Content-Type": "application/json",
      });
      expect(restoredRes.status).toBe(200);
      expect(JSON.parse(restoredRes.raw.toString("utf-8")).ok).toBe(true);
      // The served UI carries the real dropdowns.
      const { status: appStatus, raw: appJsRaw } = await http("GET", "/public/app.js");
      const appJs = appJsRaw.toString("utf-8");
      expect(appStatus).toBe(200);
      for (const pid of ["masso-mm", "masso-inch", "grbl", "template"]) {
        expect(appJs).toContain(`"${pid}"`);
      }
      expect(appJs).toContain("data-role");
      expect(appJs).toContain("machine-post");
      expect(appJs).toContain("Not set — pick a post");
    },
    TIMEOUT,
  );

  test(
    "18. list still contains every fixture + the UI job",
    async () => {
      const { body } = await getJson("/api/jobs");
      const ids = new Set((body.jobs ?? []).map((j: any) => j.id));
      const expectIds = new Set([CLI_JOB_ID, NONJOB_ID, WH_JOB_ID, uiId]);
      for (const id of expectIds) expect(ids.has(id)).toBe(true);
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
  rmSync(HOME, { recursive: true, force: true });
});
