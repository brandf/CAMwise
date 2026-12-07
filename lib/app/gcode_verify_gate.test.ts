// app/gcode_verify_gate.test.ts — B17 verified-gate: `camwise gcode
// --verify` (cmdGcodeVerify) refuses toolpaths whose hash does not
// match the verified sim's toolpaths.
//
// Runs on a COPY of the r3 evidence job (SmallContainer,
// 20261127-141856-real-container: 14 ops / 220 moves, posted
// masso-mm .nc on disk, pre-gate sim section with no fingerprint),
// never on the read-only evidence job itself. The fingerprint is
// hand-stamped from toolpathsSha256 (fast) rather than re-running
// the sim — the stamping itself is proven by the sim-section test
// in sim_verify_kernel.test.ts.

import { describe, test, expect } from "bun:test";
import { existsSync, readFileSync, rmSync, cpSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cmdGcode } from "./commands.ts";
import type { CmdCtx } from "./commands.ts";
import { CamwiseError } from "../model/errors.ts";
import { toolpathsSha256, toolpathsIdentityBytes } from "../execution/toolpaths_hash.ts";
import { toolpathsIdentityBytes as appIdentityBytes, canonicalJsonBytes } from "./assemble.ts";

/** The r3 evidence job (SmallContainer). Read-only. */
const R3_JOB = "/home/hatch/workspace/v310r3-home/jobs/20261127-141856-real-container/job.json";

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
  cpSync(join(R3_JOB, ".."), dir, { recursive: true });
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

/** Stamp the sim section with the fingerprint of the toolpaths as
 * they sit now (what `camwise sim --verify` writes on a PASS). */
function stampSim(dir: string): void {
  const job = readJob(dir);
  const sim = job.sim as Record<string, unknown>;
  sim.toolpaths_sha256 = toolpathsSha256(job.toolpaths);
  writeJob(dir, job);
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

describe("B17 gate in cmdGcodeVerify", () => {
  test("matching toolpaths pass verification", async () => {
    if (!existsSync(R3_JOB)) {
      console.log("r3 evidence job not present — skipping the gate test");
      return;
    }
    const dir = freshCopy();
    const home = mkdtempSync(join(tmpdir(), "b17-gate-home-"));
    try {
      stampSim(dir);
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
    if (!existsSync(R3_JOB)) {
      console.log("r3 evidence job not present — skipping the gate test");
      return;
    }
    const dir = freshCopy();
    const home = mkdtempSync(join(tmpdir(), "b17-gate-home-"));
    try {
      stampSim(dir);
      tamperOneMove(dir);
      await expectGateRefusal(dir, home, "sim_stale");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  }, 300_000);

  test("a pre-gate sim (no fingerprint) can never gate a post open", async () => {
    if (!existsSync(R3_JOB)) {
      console.log("r3 evidence job not present — skipping the gate test");
      return;
    }
    const dir = freshCopy();
    const home = mkdtempSync(join(tmpdir(), "b17-gate-home-"));
    try {
      // No stamp: the copy's sim section predates the fingerprint.
      expect((readJob(dir).sim as Record<string, unknown>).toolpaths_sha256).toBeUndefined();
      await expectGateRefusal(dir, home, "sim_stale");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  }, 300_000);

  test("no sim at all refuses as sim_missing", async () => {
    if (!existsSync(R3_JOB)) {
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
