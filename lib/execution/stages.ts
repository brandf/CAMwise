// execution/stages.ts — the execution stages, as typed
// functions (V4_SCOPE.md §3.3).
//
// Execution runs after the pipeline, on a finished job:
// generate the toolpaths, run the sim, post the G-code, verify
// it, and check the clamps. Each stage takes the job (and, for
// the sim, a compute backend) and persists its output to the
// job dir before returning.
//
// This file is the signatures only — the logic lands in V4.9
// (DXF reader + signature, the toolpaths' input side), V4.10
// (unify the TS stages), V4.11 (compute backends), V4.12 (sim
// quality), V4.13 (test infra), V4.14 (parity + cutover). The
// signatures are written so the ports can fill them in without
// changing a caller.

import type { ComputeBackend } from "./compute.ts";
import type { Job, JobDir } from "../model/index.ts";

/** What every execution stage receives: the job dir it reads
 * and writes, and (for the sim) the compute backend. */
export interface ExecutionContext {
  dir: JobDir;
  /** The compute backend for the sim. Absent until V4.11 —
   * runSim refuses without one. */
  backend?: ComputeBackend;
}

/** generateToolpaths: offset the loops, order the moves
 * (profile-last), and record the mechanistic motion time.
 * The plan estimate and the motion time are quoted side by
 * side, never conflated. */
export function generateToolpaths(ctx: ExecutionContext, job: Job): Job {
  void ctx;
  void job;
  throw new Error("generateToolpaths lands in V4.10 (unify TS stages)");
}

/** runSim: simulate the toolpaths on the compute backend at
 * adaptive pitch (0.05 mm base), writing the delta log +
 * sparse checkpoints. Always high quality — the pitch adapts
 * to the job, the quality does not degrade to fit a budget. */
export function runSim(ctx: ExecutionContext, job: Job): Job {
  void ctx;
  void job;
  throw new Error("runSim lands in V4.11 (compute backends) / V4.12 (sim quality)");
}

/** postGcode: post the toolpaths through a post-processor
 * (masso-mm / masso-inch / grbl) into G-code files, and stamp
 * each with its hash. The post subset interpreter (V3.7) is
 * the .pp files' problem — it lands when the .pp files do. */
export function postGcode(ctx: ExecutionContext, job: Job): Job {
  void ctx;
  void job;
  throw new Error("postGcode lands in V4.10 (unify TS stages)");
}

/** verifyGcode: replay each posted G-code file against the
 * toolpaths and set verified:true on the stamp. A file that
 * no longer replays is gcode_unverified — the CLI refuses it. */
export function verifyGcode(ctx: ExecutionContext, job: Job): Job {
  void ctx;
  void job;
  throw new Error("verifyGcode lands in V4.10 (unify TS stages)");
}

/** checkClamps: re-check the placed clamps against the
 * generated toolpaths (the toolpath-vs-clamp collision check,
 * 5.0 mm threshold, report not refusal). */
export function checkClamps(ctx: ExecutionContext, job: Job): Job {
  void ctx;
  void job;
  throw new Error("checkClamps lands in V4.10 (unify TS stages)");
}

/** The execution stages in order. */
export const EXECUTION_ORDER = ["generateToolpaths", "runSim", "postGcode", "verifyGcode", "checkClamps"] as const;
export type ExecutionStageName = (typeof EXECUTION_ORDER)[number];

export function runExecution(ctx: ExecutionContext, job: Job): Job {
  let out = generateToolpaths(ctx, job);
  out = runSim(ctx, out);
  out = postGcode(ctx, out);
  out = verifyGcode(ctx, out);
  out = checkClamps(ctx, out);
  return out;
}
