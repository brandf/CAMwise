// server/jobprep_dom_legacy.test.ts — job-prep dom harness
// legacy-job expectations (v428jobprepdom, Round 10 residual
// of v428runlaunchers).
//
// Measured on base v4 770f32af: `bun server/run-job-prep-e2e.ts
// --mode dom` = 82 pass / 4 fail, all four on the canned "v1"
// job (no job_version, no config_snapshot, no outputs, tools
// without `owned`):
//   1. v1 job marked read-only
//   2. v1 toolpaths honest — v1 job, no Generate button
//   3. v1 gcode honest — v1 job, no Generate G-code button
//   4. openJob loads and shows a v1 job
//
// Decomposition (per fail, product bug vs stale expectation):
// all four are stale canned expectations, not product defects.
// V4.14 (6a89f60d) deliberately deleted the v1 compat paths:
// job.json-only loading (a manifest-only v1 dir is job_invalid,
// "not a job dir"), a missing job_version reads as 2 (the base
// model, never 1 — cmdJob + the UI's openJob normalisation),
// and the UI v1 branches are gone (toolpaths/gcode/guides
// sections unconditional; the only rerun gate left is a missing
// config_snapshot, which answers job_invalid). The harness was
// never re-pinned, so it still asserts the pre-cutover
// read-only v1 UI that no longer exists for any loadable job.
// Current UI for the canned shape, measured in the dom run:
// "This job has no config snapshot, so it cannot be re-run
// from here", toolpaths/guides offered (same as the canned v2
// job, which also has no config_snapshot and passes those
// checks), G-code gated on toolpaths existing (no run-gcode
// button until then — that gate is real and stays pinned).
//
// M2 re-pins the harness to the post-cutover semantics at equal
// or greater strength (exact note text, no stale read-only
// claim, Generate toolpaths + Run guides offered, G-code still
// buttonless without toolpaths, openJob normalises the missing
// version to 2). This leg pins that shape plus the backend
// semantics it rests on, so the harness cannot drift stale
// again without a red leg here.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test server/jobprep_dom_legacy.test.ts
import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cmdJob, loadJobFile } from "../lib/app/commands";

const HARNESS = readFileSync(join(import.meta.dir, "test-job-prep.html"), "utf-8");
const UI = readFileSync(join(import.meta.dir, "public", "job-prep.ts"), "utf-8");

describe("jobprep dom legacy-job pins", () => {
  test("harness carries no stale pre-cutover v1 expectation", () => {
    for (const stale of [
      "v1 job — read-only",
      "it is a v1 job",
      "CANNED_V1",
      "v1-container",
    ]) {
      expect(HARNESS).not.toContain(stale);
    }
    // The UI the harness asserts against has no v1 branch left.
    expect(UI).not.toContain("v1 job");
  });

  test("harness pins the post-cutover no-snapshot semantics", () => {
    for (const pin of [
      "This job has no config snapshot, so it cannot be re-run from here",
      "No toolpaths yet for this job",
      "No G-code yet for this job",
      "Generate toolpaths first",
      "job_version === 2",
    ]) {
      expect(HARNESS).toContain(pin);
    }
    // Generate toolpaths is offered; G-code stays gated on
    // toolpaths existing (no run-gcode button without them).
    expect(HARNESS).toContain("querySelector('[data-role=\"run-toolpaths\"]')");
    expect(HARNESS).toContain("!document.querySelector('[data-role=\"run-gcode\"]')");
  });

  test("backend: manifest-only dir is job_invalid, missing version reads as 2", async () => {
    const scratch = join(
      process.env.TMPDIR ?? join(import.meta.dir, "..", "..", "tmp-scratch"),
      `jobprep-dom-legacy-${process.pid}`,
    );
    rmSync(scratch, { recursive: true, force: true });
    try {
      // Hostile: a true v1 dir (manifest.json only) is not a
      // job dir at all since the V4.14 cutover — named refusal,
      // never a read-only view.
      const v1Dir = join(scratch, "v1-only");
      mkdirSync(v1Dir, { recursive: true });
      writeFileSync(join(v1Dir, "manifest.json"), "{}");
      expect(() => loadJobFile(v1Dir)).toThrow(/no job\.json/);

      // A job.json without job_version/config_snapshot (the
      // canned harness shape) loads as the v2 base model.
      const legacyDir = join(scratch, "legacy");
      mkdirSync(legacyDir, { recursive: true });
      writeFileSync(
        join(legacyDir, "job.json"),
        JSON.stringify({
          source_step: "test/container.step",
          parts: [{ name: "P01", footprint_mm: [46.0, 46.0], height_mm: 9.5 }],
          layers: [{ layer: "POCKET_D1.50" }],
          tool_plan: {
            chosen: "A",
            plans: [
              {
                id: "A",
                tool_changes: 1,
                total_seconds: 321.5,
                tools: [
                  { id: "D5.00", name: "Drill 5.00 mm", kind: "drill", dia_mm: 5.0, tool_number: 1 },
                ],
              },
            ],
          },
          flags: [],
          post_process: null,
        }),
      );
      const { payload } = await cmdJob(
        { json: true, configPath: null, home: scratch },
        { job_dir: legacyDir },
      );
      const job = payload["job"] as Record<string, unknown>;
      expect(job["job_version"]).toBe(2);
      expect(job["config_snapshot"]).toBeUndefined();
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
