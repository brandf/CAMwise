// The job dir as persistence (V4_SCOPE.md §3.1).
//
// The job dir stays the source of truth (V2 rule, unchanged):
// stages pass typed values in-process and persist to the job dir
// at stage boundaries. A JobDir is just a path + the job id
// (the dir basename); readJob/writeJob are the only functions
// that touch job.json. They check the version — a v1/v2 job, or
// a file that is not a job at all, fails with job_invalid
// (mldxf.py's rule) — and nothing else: full validation of the
// job's contents is the validators' job (V4.7 ports them), not
// the store's.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CamwiseError } from "./errors.ts";
import type { Job } from "./job.ts";

/** A job directory: its path on disk and the job id (the dir
 * basename, e.g. 20261126-175634-real-container). */
export interface JobDir {
  root: string;
  jobId: string;
}

/** Build a JobDir from a path. The job id is the basename. */
export function jobDirFromPath(root: string): JobDir {
  const parts = root.replace(/\/$/, "").split("/");
  return { root, jobId: parts[parts.length - 1] ?? root };
}

/** Compare two relative posix paths the way Python's
 * sorted(Path...) does: component-wise, not
 * character-wise. A plain string sort puts
 * 'parts/P01_P01.step' before 'parts/P01_P01/...' ('.'
 * < '/'), but pathlib compares the parts tuples, so the
 * directory's files come first ('P01_P01' <
 * 'P01_P01.step' at the second component). The outputs
 * list order in job.json must match Python's. */
export function compareRelPaths(a: string, b: string): number {
  const pa = a.split("/");
  const pb = b.split("/");
  const len = Math.min(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    if (pa[i]! < pb[i]!) return -1;
    if (pa[i]! > pb[i]!) return 1;
  }
  return pa.length - pb.length;
}

/** The job.json path inside a job dir. */
export function jobJsonPath(dir: JobDir): string {
  return join(dir.root, "job.json");
}

/** Read and parse a job dir's job.json. Throws job_not_found
 * when the file is missing and job_invalid when it is not a
 * readable v2/v3 job (v1 is not readable). */
export function readJob(dir: JobDir): Job {
  let text: string;
  try {
    text = readFileSync(jobJsonPath(dir), "utf-8");
  } catch {
    throw new CamwiseError("job_not_found", `no job.json in ${dir.root}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new CamwiseError("job_invalid", `job.json in ${dir.root} is not valid JSON: ${(e as Error).message}`);
  }
  const v = (parsed as { job_version?: unknown } | null)?.job_version;
  if (typeof parsed !== "object" || parsed === null || (v !== 2 && v !== 3)) {
    throw new CamwiseError(
      "job_invalid",
      `${dir.root} is not a v2/v3 job (job_version ${JSON.stringify(v ?? null)})`,
    );
  }
  return parsed as Job;
}

/** Write a job back to its dir (2-space JSON, like the Python
 * writer). Callers write at stage boundaries only — never
 * mid-stage, so a crashed stage leaves the last good job on
 * disk. */
export function writeJob(dir: JobDir, job: Job): void {
  writeFileSync(jobJsonPath(dir), JSON.stringify(job, null, 2) + "\n", "utf-8");
}
