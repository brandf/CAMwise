// app/gcode_verify_gate.test.ts — B17 verified-gate: `camwise gcode
// --verify` (cmdGcodeVerify) refuses toolpaths whose hash does not
// match the verified sim's toolpaths.
//
// Fixture: a copy of the r3 evidence job (SmallContainer,
// 20261127-141856-real-container), rebuilt with the CURRENT pipeline
// and hand-stamped — the evidence job as it stands does NOT validate
// under the current validator (its operations carry pre-B16
// z_top_mm/z_bottom_mm, part top 10 vs the B16 model's 9.5/8), so a
// refusal's stamp-flip publish would fail job_invalid and mask the
// gate error. The rebuild (once per file): regenerate the toolpaths
// with the current generator, re-post masso-mm, and hand-build the
// sim section from prepareSim's stock/pitch with checkpoints null and
// the fingerprint stamped from toolpathsSha256. The hand stamp stands
// in for `camwise sim --verify` here — the real stamping is proven
// by the envelope test in sim_verify_kernel.test.ts; this file proves
// the enforcement. The prepared dir is copied per test, never
// mutated in place.

import { describe, test, expect } from "bun:test";
import { existsSync, readFileSync, rmSync, cpSync, writeFileSync, mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import { cmdGcode, cmdSim, cmdToolpaths } from "./commands.ts";
import type { CmdCtx } from "./commands.ts";
import { CamwiseError } from "../model/errors.ts";
import {
  toolpathsEnvelope,
  gcodeEnvelope,
  validateJobEnvelope,
  prepareSim,
} from "../execution/index.ts";
import { toolpathsSha256, toolpathsIdentityBytes } from "../execution/toolpaths_hash.ts";
import { toolpathsIdentityBytes as appIdentityBytes, canonicalJsonBytes } from "./assemble.ts";

/** The r3 evidence job (SmallContainer). Read-only. */
const R3_JOB = "/home/hatch/workspace/v310r3-home/jobs/20261127-141856-real-container/job.json";

/** The bench job whose sim genuinely fails Check B through the real
 * cmdSim path (machined: stock_oopsie on the stored toolpaths).
 * Read-only; copied per test, sim/ delta log excluded.
 *
 * History (v426b17gate): this test used to run on the r4 evidence
 * job (P02 stock_extra_above, extra 131.2 mm³). B7 (stock top from
 * the tallest CUT part, never the suggestion) invalidated that
 * job's stored toolpaths (clearance 15 vs the model's 14.5, facing
 * z_top 10 vs 9.5), so cmdSim's publish threw toolpaths_invalid
 * before the named Check B error; rebuilt under B7 the job's
 * Check B passes outright — the failure was an artifact of the
 * suggested-stock board, not a gate regression. The contract is
 * re-pinned here on a job that validates and still fails Check B. */
const MACHINED_JOB = "docs-v4/bench/runs/jobs/machined";

/** The rebuilt fixture dir (prepared once per file run). */
let PREPARED = "";

function readJob(dir: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Record<string, unknown>;
}

function writeJob(dir: string, job: Record<string, unknown>): void {
  // Both copies, byte-identical — the published form (publishJobValidated
  // writes job.json + manifest.json from the same bytes).
  const blob = canonicalJsonBytes(job);
  writeFileSync(join(dir, "job.json"), blob, "utf-8");
  writeFileSync(join(dir, "manifest.json"), blob, "utf-8");
}

function freshCopy(): string {
  const dir = mkdtempSync(join(tmpdir(), "b17-gate-"));
  cpSync(PREPARED, dir, { recursive: true });
  return dir;
}

function ctx(home: string): CmdCtx {
  return { json: true, configPath: null, home, signal: null };
}

/** The recorded masso-mm entry on a job copy. */
function gcodeEntry(job: Record<string, unknown>): Record<string, unknown> {
  const entries = job.gcode as Record<string, unknown>[];
  const e = entries.find((x) => x.post_id === "masso-mm");
  if (!e) throw new Error("no masso-mm entry on the job copy");
  return e;
}

/** Move one feed move +0.001 mm — the tamper the round-trip cannot
 * catch (main probe c2: round-trip still passes 0 mismatched). */
function tamperOneMove(dir: string): void {
  const job = readJob(dir);
  const tp = job.toolpaths as Record<string, unknown>;
  const ops = tp.operations as Record<string, unknown>[];
  for (const op of ops) {
    const moves = op.moves as Record<string, unknown>[];
    const feed = moves.find((m) => m.t === "feed" && typeof m.x === "number");
    if (feed) {
      (feed as Record<string, unknown>).x = (feed.x as number) + 0.001;
      writeJob(dir, job);
      return;
    }
  }
  throw new Error("no feed move to tamper on the job copy");
}

async function expectGateRefusal(
  dir: string,
  home: string,
  reason: string,
): Promise<void> {
  let thrown: unknown = null;
  try {
    await cmdGcode(ctx(home), { job_dir: dir, post: "masso-mm", verify: true });
  } catch (e) {
    thrown = e;
  }
  expect(thrown).toBeInstanceOf(CamwiseError);
  const err = thrown as CamwiseError;
  expect(err.errorName).toBe("gcode_unverified");
  expect(err.message).toContain("fingerprint");
  const entry = gcodeEntry(readJob(dir));
  expect(entry.verified).toBe(false);
  expect(entry.verified_reason).toBe(reason);
}

/** Build the prepared fixture once (lazily, inside the first
 * test's timeout — the rebuild takes ~10 s, past Bun's 5 s hook
 * timeout, so it cannot live in beforeAll). Rebuild: regenerate
 * the toolpaths with the current generator (the evidence job's
 * are pre-B16), re-post, and hand-build the sim section with
 * the fingerprint stamped. */
function ensurePrepared(): void {
  if (PREPARED || !existsSync(R3_JOB)) return;
  const dir = mkdtempSync(join(tmpdir(), "b17-gate-prepared-"));
  cpSync(join(R3_JOB, ".."), dir, { recursive: true });
  rmSync(join(dir, "gcode"), { recursive: true, force: true });
  rmSync(join(dir, "sim"), { recursive: true, force: true });
  const tp = toolpathsEnvelope(dir);
  if (!tp.ok) throw new Error(`fixture toolpaths regen failed: ${tp.message}`);
  let job = readJob(dir);
  job.toolpaths = tp.toolpaths;
  job.gcode = [];
  delete job.sim;
  writeJob(dir, job);
  const post = gcodeEnvelope(dir, "masso-mm", false);
  if (!post.ok) throw new Error(`fixture gcode post failed: ${post.message}`);
  job = readJob(dir);
  const entry = { ...((post as Record<string, unknown>).gcode as Record<string, unknown>), generated_at: new Date().toISOString() };
  job.gcode = [entry];
  const prep = prepareSim(job);
  job.sim = {
    stock: {
      x_min: prep.stock.x_min,
      y_min: prep.stock.y_min,
      x_mm: prep.stock.x_mm,
      y_mm: prep.stock.y_mm,
      top_mm: prep.stock.top_mm,
      suggested_thickness_mm: prep.stock.suggested_thickness_mm,
    },
    pitch_mm: prep.pitch.pitch_mm,
    pitch_coarse: prep.pitch.coarse,
    coarse_reason: prep.pitch.coarse_reason,
    checkpoints: null,
    toolpaths_sha256: toolpathsSha256(job.toolpaths),
  };
  writeJob(dir, job);
  const v = validateJobEnvelope(join(dir, "job.json"));
  if (v.ok !== true) throw new Error(`fixture job does not validate: ${v.message}`);
  PREPARED = dir;
}

describe("B17 gate in cmdGcodeVerify", () => {
  test("matching toolpaths pass verification", async () => {
    ensurePrepared();
    if (!PREPARED) {
      console.log("r3 evidence job not present — skipping the gate test");
      return;
    }
    const dir = freshCopy();
    const home = mkdtempSync(join(tmpdir(), "b17-gate-home-"));
    try {
      const res = await cmdGcode(ctx(home), { job_dir: dir, post: "masso-mm", verify: true });
      const entry = gcodeEntry(readJob(dir));
      expect(entry.verified).toBe(true);
      expect(entry.verified_reason).toBeUndefined();
      expect((res.payload as Record<string, unknown>).gcode).toBeDefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  }, 300_000);

  test("tampered toolpaths fail with the named error (the round-trip cannot catch +0.001 mm)", async () => {
    ensurePrepared();
    if (!PREPARED) {
      console.log("r3 evidence job not present — skipping the gate test");
      return;
    }
    const dir = freshCopy();
    const home = mkdtempSync(join(tmpdir(), "b17-gate-home-"));
    try {
      tamperOneMove(dir);
      await expectGateRefusal(dir, home, "sim_stale");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  }, 300_000);

  test("a pre-gate sim (no fingerprint) can never gate a post open", async () => {
    ensurePrepared();
    if (!PREPARED) {
      console.log("r3 evidence job not present — skipping the gate test");
      return;
    }
    const dir = freshCopy();
    const home = mkdtempSync(join(tmpdir(), "b17-gate-home-"));
    try {
      // Drop the fingerprint: the sim now predates it.
      const job = readJob(dir);
      delete (job.sim as Record<string, unknown>).toolpaths_sha256;
      writeJob(dir, job);
      await expectGateRefusal(dir, home, "sim_stale");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  }, 300_000);

  test("no sim at all refuses as sim_missing", async () => {
    ensurePrepared();
    if (!PREPARED) {
      console.log("r3 evidence job not present — skipping the gate test");
      return;
    }
    const dir = freshCopy();
    const home = mkdtempSync(join(tmpdir(), "b17-gate-home-"));
    try {
      const job = readJob(dir);
      delete job.sim;
      writeJob(dir, job);
      await expectGateRefusal(dir, home, "sim_missing");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  }, 300_000);

  test("a failing validation section closes the gate even with a matching fingerprint (pre-fix published jobs)", async () => {
    ensurePrepared();
    if (!PREPARED) {
      console.log("r3 evidence job not present — skipping the gate test");
      return;
    }
    const dir = freshCopy();
    const home = mkdtempSync(join(tmpdir(), "b17-gate-home-"));
    try {
      // The pre-fix state (the verifier's jobB): a fingerprint
      // stamped by a sim whose Check B failed. The fingerprint
      // matches, but the validation verdict is fail — the gate
      // must refuse with sim_failed, not open on the fingerprint.
      const job = readJob(dir);
      job.validation = {
        ok: false,
        verdict: "fail",
        tolerance_mm: 0.05,
        parts: [
          {
            part: "P02",
            verdict: "fail",
            error: "stock_extra_above",
            note: "extra 131.2 mm³ above the part top after facing (max 2.00 mm)",
          },
        ],
      };
      writeJob(dir, job);
      await expectGateRefusal(dir, home, "sim_failed");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  }, 300_000);

  test("a sim that FAILS Check B leaves no gate-opening fingerprint, and gcode --verify refuses (real cmdSim path)", async () => {
    if (!existsSync(join(MACHINED_JOB, "job.json"))) {
      console.log("machined bench job not present — skipping the Check B regression test");
      return;
    }
    const dir = mkdtempSync(join(tmpdir(), "b17-checkb-"));
    const home = mkdtempSync(join(tmpdir(), "b17-checkb-home-"));
    try {
      // Exclude the sim/ delta log: cmdSim rewrites it, and the
      // stored one is tens of MB of dead weight in a shared /tmp.
      cpSync(MACHINED_JOB, dir, {
        recursive: true,
        filter: (src) => basename(src) !== "sim" && basename(src) !== "delta.bin",
      });
      // The real `camwise sim --verify`: Check A passes, Check B
      // fails (stock_oopsie on the stored toolpaths — measured
      // 2845.3 mm³ over 94519 columns, v426b17gate probe).
      let thrown: unknown = null;
      try {
        await cmdSim(ctx(home), { job_dir: dir, verify: true });
      } catch (e) {
        thrown = e;
      }
      expect(thrown).toBeInstanceOf(CamwiseError);
      const err = thrown as CamwiseError;
      // stock_oopsie is thrown by cmdSim via a cast (it is a
      // Check B code, not a CamwiseErrorName union member), so
      // compare as a string.
      expect(err.errorName as string).toBe("stock_oopsie");
      const after = readJob(dir);
      const validation = after.validation as Record<string, unknown>;
      expect(validation.verdict).toBe("fail");
      // The thrown name is the first failing part's Check B code.
      const parts = validation.parts as Record<string, unknown>[];
      expect(parts.find((p) => p.verdict === "fail")!.error).toBe("stock_oopsie");
      // The gate-opening fingerprint is gone: the sim section
      // keeps its diagnostics, but carries no fingerprint.
      const sim = after.sim as Record<string, unknown>;
      expect(sim.toolpaths_sha256).toBeUndefined();
      expect(sim.pitch_mm).toBeDefined();
      // And the follow-up gcode --verify refuses with the named error.
      await expectGateRefusal(dir, home, "sim_failed");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  }, 300_000);
});

/** A stored job whose toolpaths no longer validate (the pre-B7
 * shape, v426stampsync): bench machined copy with clearance_z_mm
 * recorded 0.5 mm above the current stock model, gcode entries
 * verified=true as stored, and optionally the sim fingerprint
 * stamped to match the invalid toolpaths (as a sim under the old
 * rules would have stamped it). Read-only bench; copy per test,
 * sim/ delta log excluded. */
function storedInvalidCopy(stampFingerprint: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), "b17-stale-stamp-"));
  cpSync(MACHINED_JOB, dir, {
    recursive: true,
    filter: (src) => basename(src) !== "sim" && basename(src) !== "delta.bin",
  });
  const job = readJob(dir);
  const tp = job.toolpaths as Record<string, unknown>;
  tp.clearance_z_mm = (tp.clearance_z_mm as number) + 0.5;
  if (stampFingerprint) {
    (job.sim as Record<string, unknown>).toolpaths_sha256 = toolpathsSha256(tp);
  }
  writeJob(dir, job);
  const v = validateJobEnvelope(join(dir, "job.json"));
  if (v.ok === true || v.error !== "toolpaths_invalid") {
    throw new Error(`stored-invalid fixture does not fail as toolpaths_invalid: ${v.error} ${v.message}`);
  }
  return dir;
}

/** The stale-stamp refusal contract: named toolpaths_invalid, the
 * error names the remedy (regenerate toolpaths), and the on-disk
 * stamps are synced to unverified — no fingerprint, every gcode
 * entry verified=false with the reason recorded. */
function expectStampsSynced(dir: string, thrown: unknown): void {
  expect(thrown).toBeInstanceOf(CamwiseError);
  const err = thrown as CamwiseError;
  expect(err.errorName as string).toBe("toolpaths_invalid");
  expect(err.message).toContain("regenerate toolpaths");
  const after = readJob(dir);
  const sim = after.sim as Record<string, unknown> | undefined;
  expect(sim?.toolpaths_sha256).toBeUndefined();
  const entries = after.gcode as Record<string, unknown>[];
  expect(entries.length).toBeGreaterThan(0);
  for (const e of entries) {
    expect(e.verified).toBe(false);
    expect(e.verified_reason).toBe("toolpaths_invalid");
  }
  // manifest.json carries the same synced stamps (byte-identical).
  expect(readFileSync(join(dir, "manifest.json"), "utf-8"))
    .toBe(readFileSync(join(dir, "job.json"), "utf-8"));
}

describe("stale verified stamp on a stored invalid job (v426stampsync)", () => {
  test("gcode --verify refuses a fingerprint-stamped invalid job and syncs the stamps", async () => {
    if (!existsSync(join(MACHINED_JOB, "job.json"))) {
      console.log("machined bench job not present — skipping the stale-stamp test");
      return;
    }
    const dir = storedInvalidCopy(true);
    const home = mkdtempSync(join(tmpdir(), "b17-stale-stamp-home-"));
    try {
      let thrown: unknown = null;
      try {
        await cmdGcode(ctx(home), { job_dir: dir, post: "masso-mm", verify: true });
      } catch (e) {
        thrown = e;
      }
      expectStampsSynced(dir, thrown);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  }, 300_000);

  test("gcode --verify on a pre-gate invalid job (no fingerprint) syncs verified=true stamps", async () => {
    if (!existsSync(join(MACHINED_JOB, "job.json"))) {
      console.log("machined bench job not present — skipping the stale-stamp test");
      return;
    }
    const dir = storedInvalidCopy(false);
    const home = mkdtempSync(join(tmpdir(), "b17-stale-stamp-home-"));
    try {
      let thrown: unknown = null;
      try {
        await cmdGcode(ctx(home), { job_dir: dir, post: "masso-mm", verify: true });
      } catch (e) {
        thrown = e;
      }
      expectStampsSynced(dir, thrown);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  }, 300_000);

  test("cmdSim refuses a stored invalid job and syncs the stamps", async () => {
    if (!existsSync(join(MACHINED_JOB, "job.json"))) {
      console.log("machined bench job not present — skipping the stale-stamp test");
      return;
    }
    const dir = storedInvalidCopy(true);
    const home = mkdtempSync(join(tmpdir(), "b17-stale-stamp-home-"));
    try {
      let thrown: unknown = null;
      try {
        await cmdSim(ctx(home), { job_dir: dir, verify: true });
      } catch (e) {
        thrown = e;
      }
      expectStampsSynced(dir, thrown);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  }, 300_000);
});

/** A pre-B7 job carrying a sim section (v426simckpt, B17 §4
 * residual 1): bench machined copy with clearance_z_mm recorded
 * 0.5 mm above the current stock model, the sim fingerprint
 * stamped to the stored (invalid) toolpaths, a passing validation
 * section, gcode entries verified=true as stored, and a stale
 * delta log + snapshot planted under sim/. With `trimMoves` the
 * stored toolpaths are the old generator's — 4 fewer moves than
 * regen produces, checkpoints matching the stored count (the r4
 * 280-vs-284 shape: regen publish fails on the stale checkpoint
 * index). Without it the move count is unchanged by regen and
 * only the stamps go stale. Read-only bench; copy per test. */
function preB7SimCopy(trimMoves: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), "b17-simckpt-"));
  cpSync(MACHINED_JOB, dir, {
    recursive: true,
    filter: (src) => basename(src) !== "sim" && basename(src) !== "delta.bin",
  });
  const job = readJob(dir);
  const tp = job.toolpaths as Record<string, unknown>;
  tp.clearance_z_mm = (tp.clearance_z_mm as number) + 0.5;
  if (trimMoves) {
    const ops = tp.operations as Record<string, unknown>[];
    const last = ops[ops.length - 1];
    const moves = last.moves as Record<string, unknown>[];
    const removed = moves.splice(moves.length - 4, 4);
    const stats = tp.stats as Record<string, number>;
    for (const m of removed) {
      stats.moves--;
      stats[m.t as string]--;
    }
    delete tp.motion_time_s;
    delete tp.motion_by_tool;
    delete tp.motion_by_operation;
    const cp = (job.sim as Record<string, unknown>).checkpoints as Record<string, unknown>;
    cp.moves = stats.moves;
    const cps = cp.checkpoints as Record<string, unknown>[];
    cps[cps.length - 1].move = stats.moves;
  }
  (job.sim as Record<string, unknown>).toolpaths_sha256 = toolpathsSha256(tp);
  job.validation = {
    ok: true,
    verdict: "pass",
    tolerance_mm: 0.05,
    parts: [{ part: "P01", verdict: "pass" }],
  };
  mkdirSync(join(dir, "sim"), { recursive: true });
  writeFileSync(join(dir, "sim", "delta.bin"), "stale-delta");
  writeFileSync(join(dir, "sim", "snap-0.bin"), "stale-snap");
  writeJob(dir, job);
  const v = validateJobEnvelope(join(dir, "job.json"));
  if (v.ok === true || v.error !== "toolpaths_invalid") {
    throw new Error(`pre-B7 fixture does not fail as toolpaths_invalid: ${v.error} ${v.message}`);
  }
  return dir;
}

/** The regen contract: fresh toolpaths publish, the job validates,
 * and no stamp describing the old toolpaths survives — sim and
 * validation sections dropped, every gcode entry unverified with
 * the reason recorded, the stale delta log + snapshots gone, and
 * manifest.json byte-identical to job.json. */
function expectRegenDroppedStaleStamps(dir: string): void {
  const after = readJob(dir);
  const tp = after.toolpaths as Record<string, unknown>;
  expect(tp.clearance_z_mm).toBe(19);
  expect(after.sim ?? null).toBeNull();
  expect(after.validation ?? null).toBeNull();
  const entries = after.gcode as Record<string, unknown>[];
  expect(entries.length).toBeGreaterThan(0);
  for (const e of entries) {
    expect(e.verified).toBe(false);
    expect(e.verified_reason).toBe("sim_stale");
  }
  expect(existsSync(join(dir, "sim", "delta.bin"))).toBe(false);
  expect(existsSync(join(dir, "sim", "snap-0.bin"))).toBe(false);
  expect(readFileSync(join(dir, "manifest.json"), "utf-8"))
    .toBe(readFileSync(join(dir, "job.json"), "utf-8"));
  const v = validateJobEnvelope(join(dir, "job.json"));
  expect(v.ok).toBe(true);
}

// v427stalepinbatch re-pin (v4 1df2a315, adjudication §1):
// the no-change test hand-builds the checkpoint index
// consistent with the regenerated toolpaths (stats.moves
// 442 since tangentialmarch 04017416, +9 feed moves over
// the bench section's stored 433) instead of inheriting
// the bench job's stale index, which dropStaleSimStamps
// correctly dropped. The two stale-drop tests above the
// no-change test stay untouched.
describe("toolpaths regen on a pre-B7 job with a sim section (v426simckpt)", () => {
  test("regen publishes past stale sim checkpoints and drops the stale stamps", async () => {
    if (!existsSync(join(MACHINED_JOB, "job.json"))) {
      console.log("machined bench job not present — skipping the simckpt regen test");
      return;
    }
    const dir = preB7SimCopy(true);
    const home = mkdtempSync(join(tmpdir(), "b17-simckpt-home-"));
    try {
      // The remedy path the stampsync refusal names must work on
      // the jobs that need it: regen succeeds (no sim_invalid
      // publish refusal on the 429-vs-433 checkpoint index).
      await cmdToolpaths(ctx(home), { job_dir: dir });
      expectRegenDroppedStaleStamps(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  }, 300_000);

  test("same-count regen still drops fingerprint/validation/verified stamps", async () => {
    if (!existsSync(join(MACHINED_JOB, "job.json"))) {
      console.log("machined bench job not present — skipping the simckpt regen test");
      return;
    }
    const dir = preB7SimCopy(false);
    const home = mkdtempSync(join(tmpdir(), "b17-simckpt-home-"));
    try {
      // Move count unchanged by regen, so publish never blocked —
      // but the fingerprint, validation pass, verified stamps,
      // and delta log all describe the old toolpaths and must go.
      await cmdToolpaths(ctx(home), { job_dir: dir });
      expectRegenDroppedStaleStamps(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  }, 300_000);

  test("a no-change regen keeps the sim section and verified stamps", async () => {
    if (!existsSync(join(MACHINED_JOB, "job.json"))) {
      console.log("machined bench job not present — skipping the simckpt regen test");
      return;
    }
    const dir = mkdtempSync(join(tmpdir(), "b17-simckpt-fresh-"));
    const home = mkdtempSync(join(tmpdir(), "b17-simckpt-home-"));
    try {
      cpSync(MACHINED_JOB, dir, {
        recursive: true,
        filter: (src) => basename(src) !== "sim" && basename(src) !== "delta.bin",
      });
      // Fresh toolpaths first, then hand-build the sim section
      // the way a passing sim --verify would: the stored
      // section's stock/pitch, a checkpoint index consistent
      // with the regenerated toolpaths (moves + last
      // checkpoint move = regenerated stats.moves, 442 since
      // tangentialmarch 04017416 — the bench section's stored
      // 433 index describes the old toolpaths and regen
      // correctly drops it as stale), the fingerprint stamped
      // to the current toolpaths, validation pass, delta log
      // planted.
      await cmdToolpaths(ctx(home), { job_dir: dir });
      const job = readJob(dir);
      const benchSim = readJob(MACHINED_JOB).sim as Record<string, unknown>;
      const benchCp = benchSim.checkpoints as Record<string, unknown>;
      const regenMoves = (
        (job.toolpaths as Record<string, unknown>).stats as Record<string, unknown>
      ).moves as number;
      expect(regenMoves).toBe(442);
      const cps = (benchCp.checkpoints as Record<string, unknown>[]).map(
        (c) => ({ ...c }),
      );
      cps[cps.length - 1]!.move = regenMoves;
      job.sim = {
        ...benchSim,
        checkpoints: { ...benchCp, moves: regenMoves, checkpoints: cps },
        toolpaths_sha256: toolpathsSha256(job.toolpaths),
      };
      job.validation = {
        ok: true,
        verdict: "pass",
        tolerance_mm: 0.05,
        parts: [{ part: "P01", verdict: "pass" }],
      };
      for (const e of job.gcode as Record<string, unknown>[]) {
        e.verified = true;
        delete e.verified_reason;
      }
      mkdirSync(join(dir, "sim"), { recursive: true });
      writeFileSync(join(dir, "sim", "delta.bin"), "fresh-delta");
      writeJob(dir, job);
      // Regen again: identity unchanged, so nothing is stale and
      // the verified state carries over exactly as today.
      await cmdToolpaths(ctx(home), { job_dir: dir });
      const after = readJob(dir);
      const sim = after.sim as Record<string, unknown>;
      expect(sim.toolpaths_sha256).toBe(toolpathsSha256(after.toolpaths));
      expect((sim.checkpoints as Record<string, unknown>).moves)
        .toBe(((after.toolpaths as Record<string, unknown>).stats as Record<string, unknown>).moves);
      expect((after.validation as Record<string, unknown>).verdict).toBe("pass");
      for (const e of after.gcode as Record<string, unknown>[]) {
        expect(e.verified).toBe(true);
        expect(e.verified_reason).toBeUndefined();
      }
      expect(existsSync(join(dir, "sim", "delta.bin"))).toBe(true);
      const v = validateJobEnvelope(join(dir, "job.json"));
      expect(v.ok).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  }, 300_000);
});

describe("identity bytes agree across layers", () => {
  test("execution helper == app helper on the same section (one fingerprint, two spellings)", () => {
    const tp = {
      version: 1, plan: "A", clearance_z_mm: 15,
      operations: [{ operation: "pocket", moves: [{ t: "feed", x: 1, y: 2, z: 3 }] }],
      skipped: [],
      stats: { operations: 1, moves: 1, rapid: 0, feed: 1, arc: 0 },
      motion_time_s: 9.9, motion_by_tool: { EM3: 9.9 }, motion_by_operation: { pocket: 9.9 },
    };
    expect(toolpathsIdentityBytes(tp)).toBe(appIdentityBytes(tp));
  });
});
