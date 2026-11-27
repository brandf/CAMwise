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
import { JOB_VERSION, type Job } from "./job.ts";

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

/** The job.json path inside a job dir. */
export function jobJsonPath(dir: JobDir): string {
  return join(dir.root, "job.json");
}

/** Read and parse a job dir's job.json. Throws job_not_found
 * when the file is missing and job_invalid when it is not a
 * readable v3 job. */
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
  if (typeof parsed !== "object" || parsed === null || (parsed as { job_version?: unknown }).job_version !== JOB_VERSION) {
    throw new CamwiseError(
      "job_invalid",
      `${dir.root} is not a v${JOB_VERSION} job (job_version ${JSON.stringify((parsed as { job_version?: unknown } | null)?.job_version ?? null)})`,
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
