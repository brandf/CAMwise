// Jobs-tab G-code section Z-zero parity (v426gcodezzero,
// zzerosummary §4.1).
//
// §0 census at base fb06de6: job-prep's G-code section
// (server/public/job-prep.ts buildGcode) states the machine
// Z-zero frame + dry-run note; the Jobs tab's G-code section
// (server/public/jobs.ts buildGcode) states neither — the
// operator can download a verified .nc there without the frame
// it was posted in. Reachable on every job detail view:
// buildDetail appends buildGcode(job) unconditionally, entries
// or not. The job summary stat / list / CLI surfaces are
// zzerosummary's scope (parallel branch, not in this base);
// this slice is the G-code section only.
//
// Acceptance: the Jobs G-code section surfaces job.z_zero at
// parity with job-prep's wording — bottom / top (missing reads
// as the top default) / corrupt named loud, never read as top
// (the zzerosummary invariant; corrupt wording matches that
// branch's job-prep three-way note so the two sections read
// identically once both land). The note renders whether or
// not G-code entries exist yet. No other rendering change.
//
// Source-scoped pins (the verify-v28 pattern): jobs.ts is a
// self-contained browser module with no unit harness.
//
// Run: bun test server/public/jobs_gcode_zzero.test.ts
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const REPO_ROOT = join(import.meta.dir, "..", "..");

function readRepo(...parts: string[]): string {
  return readFileSync(join(REPO_ROOT, ...parts), "utf-8");
}

/** The source between two markers (the verify-v28 scoping). */
function segment(src: string, start: string, end: string): string {
  const from = src.indexOf(start);
  expect(from).toBeGreaterThanOrEqual(0);
  const to = src.indexOf(end, from + start.length);
  expect(to).toBeGreaterThan(from);
  return src.slice(from, to);
}

const BOTTOM =
  "Machine Z-zero is the BOTTOM of the material (bed) — zero X/Y at the sheet corner, Z on the bed. ";
const TOP =
  "Machine Z-zero is the TOP of the material — zero X/Y at the sheet corner, Z on the stock top. ";
const DRY_RUN =
  "Dry-run before cutting — see docs-v3/dry_run_foreman.md. Unverified G-code is never ready to run.";

describe("Jobs-tab G-code section surfaces job.z_zero (source-scoped)", () => {
  const jobs = readRepo("server", "public", "jobs.ts");
  const jobPrep = readRepo("server", "public", "job-prep.ts");
  const body = segment(jobs, "function buildGcode", "function buildDownloads");

  test("parity anchor: job-prep's note carries the bottom/top/dry-run wording", () => {
    const prep = segment(jobPrep, "function buildGcode", "function buildDownloads");
    expect(prep).toContain(BOTTOM);
    expect(prep).toContain(TOP);
    expect(prep).toContain(DRY_RUN);
  });

  test("bottom job: the section states the BOTTOM frame, job-prep wording", () => {
    expect(body).toContain("job.z_zero === 'bottom'");
    expect(body).toContain(BOTTOM);
  });

  test("top / missing job: the section states the TOP frame explicitly", () => {
    expect(body).toContain(TOP);
    // The TOP sentence is gated on top/missing explicitly, so a
    // corrupt value cannot fall through to it.
    expect(body).toContain("job.z_zero === 'top'");
    expect(body).toContain("job.z_zero === undefined");
    expect(body).toContain("job.z_zero === null");
  });

  test("hostile: corrupt z_zero is named loud, never read as top", () => {
    expect(body).toContain("Machine Z-zero is CORRUPT (job z_zero is ");
    expect(body).toContain("JSON.stringify(job.z_zero)");
    expect(body).toContain('expected "top" or "bottom"');
    expect(body).toContain("do not cut from this job until the frame is fixed");
  });

  test("dry-run note rides with the frame note, job-prep wording", () => {
    expect(body).toContain(DRY_RUN);
  });

  test("note renders with or without G-code entries (after the entries/empty branch)", () => {
    const emptyIdx = body.indexOf("No G-code posted yet for this job");
    const noteIdx = body.indexOf("Machine Z-zero is");
    expect(emptyIdx).toBeGreaterThanOrEqual(0);
    expect(noteIdx).toBeGreaterThan(emptyIdx);
    // Appended to the section box in the jobs note style, not
    // inside either branch: the append sits after the branch
    // closes and before the return.
    expect(body).toContain("textEl('p', 'jobs-note',");
    expect(body.indexOf("return box;")).toBeGreaterThan(noteIdx);
  });
});
