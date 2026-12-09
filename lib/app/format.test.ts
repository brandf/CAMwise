// Z-zero in the job summary (V4.26 polish, v426zzerosummary).
//
// §0 census at base 83c594f: the CLI summaries
// (summarizePlanHuman / formatJobHuman, lib/app/format.ts) and
// the server summary payload (planSummaryFromJob,
// server/server.ts) already surface z_zero — ef1999b — but both
// read it as `=== "bottom" ? "bottom" : "top"`, so a corrupt
// z_zero is silently shown as "top" instead of throwing via
// zZeroOf (lib/model/z_zero.ts). The web job summaries do not
// surface it at all: job-prep buildSummary and jobs
// buildSummary stat strips carry Parts/Layers/Material/Cut
// order only, and the jobs list facts line (listPlanSummary)
// drops the summary payload's z_zero (the JobListSummary wire
// type does not even declare it). Job-prep's G-code note states
// the frame but likewise reads corrupt as TOP.
//
// These tests pin every §0 site: top default shown explicitly,
// explicit bottom shown, corrupt never shown as top. The CLI
// formatters are exercised behaviorally; the server/UI sites
// are source-scoped pins (the verify-v28 pattern — those
// modules are self-contained browser/server code with no unit
// harness). In the browser a corrupt value renders as an
// explicit corrupt label rather than throwing, because a throw
// in render blanks the whole job view (no error boundary
// around buildSummary) and hides the warning itself.
//
// Run: bun test lib/app/format.test.ts
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { formatJobHuman, summarizePlanHuman } from "./format.ts";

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

describe("CLI job summary surfaces z_zero (behavioral)", () => {
  test("explicit bottom: both summaries show bottom (bed zero)", () => {
    const job = { z_zero: "bottom" };
    expect(summarizePlanHuman(job, "out")).toContain("z-zero: bottom (bed zero)");
    expect(formatJobHuman(job, "out")).toContain("z-zero: bottom (bed zero)");
  });

  test("explicit top and missing key: both summaries show the top default", () => {
    for (const job of [{ z_zero: "top" }, {}]) {
      expect(summarizePlanHuman(job, "out")).toContain("z-zero: top");
      expect(formatJobHuman(job, "out")).toContain("z-zero: top");
    }
  });

  test("hostile: corrupt z_zero throws via zZeroOf, never shown as top", () => {
    for (const bad of ["sideways", 0, true]) {
      const job = { z_zero: bad };
      expect(() => summarizePlanHuman(job, "out")).toThrow(/z_zero.*corrupt/);
      expect(() => formatJobHuman(job, "out")).toThrow(/z_zero.*corrupt/);
    }
    // Named job_invalid (the gcode.ts precedent), not an
    // internal_error stack: the CLI envelope and the server's
    // job detail both surface the corrupt-frame message.
    let caught: unknown;
    try {
      formatJobHuman({ z_zero: "sideways" }, "out");
    } catch (e) {
      caught = e;
    }
    expect((caught as { errorName?: string }).errorName).toBe("job_invalid");
  });
});

describe("server summary payload surfaces z_zero (source-scoped)", () => {
  const server = readRepo("server", "server.ts");

  test("planSummaryFromJob reads zZeroOf(job), no corrupt-to-top coercion", () => {
    const body = segment(server, "function planSummaryFromJob", "function gcodeSummaryFromJob");
    expect(body).toContain("z_zero: zZeroOf(");
    expect(body).not.toContain('=== "bottom" ? "bottom" : "top"');
  });

  test("hostile cross-job: a corrupt disk job lists invalid, the scan does not throw", () => {
    // One hand-corrupted job.json must not starve the whole
    // /api/jobs list: scanJobs catches the summary throw per
    // disk entry and lists that entry invalid (the unreadable
    // job.json precedent), summary null.
    const body = segment(server, "async function scanJobs", "async function dirMtime");
    expect(body).toContain("catch");
    expect(body).toContain('status: "invalid"');
  });
});

describe("web job summaries surface z_zero (source-scoped)", () => {
  const jobPrep = readRepo("server", "public", "job-prep.ts");
  const jobs = readRepo("server", "public", "jobs.ts");

  test("job-prep buildSummary carries a Z-zero stat from the job", () => {
    const body = segment(jobPrep, "function buildSummary", "function planToolSequence");
    expect(body).toContain("stat('Z-zero', zZeroLabel(job.z_zero))");
  });

  test("jobs buildSummary carries a Z-zero stat from the job", () => {
    const body = segment(jobs, "function buildSummary", "function planToolSequence");
    expect(body).toContain("stat('Z-zero', zZeroLabel(job.z_zero))");
  });

  test("jobs list facts line carries the payload z_zero, wire type declares it", () => {
    const iface = segment(jobs, "interface JobListSummary {", "interface JobListEntry");
    expect(iface).toContain("z_zero");
    const body = segment(jobs, "function listPlanSummary", "// ---------------------------------------------------------------- state");
    expect(body).toContain("' · z-zero: ' + zZeroLabel(s.z_zero)");
  });

  test("browser corrupt value renders explicit, never as top (both tabs)", () => {
    for (const src of [jobPrep, jobs]) {
      const helper = segment(src, "function zZeroLabel", "function buildSummary");
      expect(helper).toContain("'bottom (bed zero)'");
      expect(helper).toContain("'top'");
      expect(helper).toContain("corrupt");
    }
  });

  test("job-prep G-code note: corrupt z_zero is named, not read as TOP", () => {
    const body = segment(jobPrep, "function buildGcode", "function buildDownloads");
    expect(body).toContain("CORRUPT");
    // The TOP sentence is gated on top/missing explicitly, so
    // a corrupt value cannot fall through to it.
    expect(body).toContain("job.z_zero === 'top'");
  });

  test("stat strip grid fits the fifth stat", () => {
    const css = readRepo("server", "public", "style.css");
    expect(css).toContain("grid-template-columns: repeat(5, minmax(0, 1fr))");
  });
});
