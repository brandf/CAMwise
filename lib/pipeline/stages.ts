// pipeline/stages.ts — the five pipeline stages, as typed
// functions (V4_SCOPE.md §3.3).
//
// The pipeline is classify() → orient() → layout() → plan()
// → guides(). Each stage takes what the previous stage left in
// the job dir, plus the kernel / config it needs, and persists
// its output back to the job dir before returning — the job dir
// stays the source of truth at stage boundaries (V2 rule,
// unchanged). A stage that fails throws a named CamwiseError
// (model/errors.ts); it never returns a partial job.
//
// This file is the signatures only — the logic lands in
// V4.4 (classify — see classify.ts), V4.5 (orient /
// multi-part), V4.6 (layout / plan), V4.8 (guides). The
// signatures are written so the ports can fill them in without
// changing a caller: the stage context, the stage input, and
// the stage output are fixed here.

import type { Kernel } from "../kernel/index.ts";
import type { Job, JobDir, ResolvedConfig } from "../model/index.ts";
import { classifyStep } from "./classify.ts";

/** What every stage receives: the kernel (classify only —
// the later stages work from the job, never from the STEP),
// the resolved config, and the job dir the stage reads and
// writes. */
export interface StageContext {
  kernel: Kernel;
  config: ResolvedConfig;
  dir: JobDir;
}

/** classify: read the STEP, find the solids, and emit parts +
 * layers into the job. The kernel is the only stage input that
 * touches the STEP file. (V4.4: the classifier port — see
 * classify.ts. The per-part artifacts and job.json are written
 * by classifyStep; this function is the stage entry point.) */
export function classify(ctx: StageContext, stepPath: string): Job {
  return classifyStep(ctx.kernel, stepPath, ctx.config, ctx.dir).job;
}

/** orient: search the six axis-aligned orientations per part,
 * score each by actual outcome, and record the best. */
export function orient(ctx: StageContext, job: Job): Job {
  void ctx;
  void job;
  throw new Error("orient lands in V4.5 (orient / multi-part port)");
}

/** layout: place the parts on the sheet inside the clamp
 * margin, enforcing the spacing rules (kerf + web + kerf
 * between parts, kerf only to the usable-area boundary). */
export function layout(ctx: StageContext, job: Job): Job {
  void ctx;
  void job;
  throw new Error("layout lands in V4.6 (layout / toolplan port)");
}

/** plan: choose the tools and the cut order (ranked plans,
 * Plan A chosen), recording the planner's estimate. */
export function plan(ctx: StageContext, job: Job): Job {
  void ctx;
  void job;
  throw new Error("plan lands in V4.6 (layout / toolplan port)");
}

/** guides: place the clamps and prove the contact balance
 * (V3.16), recording the verdict with the numbers. */
export function guides(ctx: StageContext, job: Job): Job {
  void ctx;
  void job;
  throw new Error("guides lands in V4.8 (guides port)");
}

/** The pipeline in order. runPipeline is the one-call form
 * the CLI uses: classify → orient → layout → plan → guides,
 * each stage persisting to the job dir. */
export const PIPELINE_ORDER = ["classify", "orient", "layout", "plan", "guides"] as const;
export type PipelineStageName = (typeof PIPELINE_ORDER)[number];

export function runPipeline(ctx: StageContext, stepPath: string): Job {
  let job = classify(ctx, stepPath);
  job = orient(ctx, job);
  job = layout(ctx, job);
  job = plan(ctx, job);
  job = guides(ctx, job);
  return job;
}
