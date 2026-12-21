// End-to-end acceptance test for V4.16-C: the fixture job's
// V-carve paths sim-verify clean. Runs the same envelopes the CLI
// runs (toolpaths -> validate -> sim --verify) on a TEMP copy of the
// fixture, so the committed fixture stays clean (job_version 2, no
// toolpaths/sim sections) and the sim's delta.bin never lands in it.
// The envelopes are pure computations — the test mirrors the CLI's
// write steps (set the section, publishJobValidated) exactly.
//
// This test runs the real sim (~3.5 min on the fixture) — it is the
// acceptance proof, not a quick unit test. Run it explicitly:
//   bun test lib/execution/vcarve_fixture.test.ts
import { describe, test, expect } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { toolpathsEnvelope } from "./toolpaths.ts";
import { validateJob } from "./validate_job.ts";
import { simVerifyEnvelope } from "./sim_verify.ts";
import { publishJobValidated } from "../app/assemble.ts";

const FIXTURE = "test/fixtures/vcarve-job";

const readJob = (dir: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(dir, "job.json"), "utf8")) as Record<string, unknown>;

describe("vcarve fixture end-to-end (V4.16-C acceptance)", () => {
  test("fixture sim-verifies clean (check A + check B)", async () => {
    // Temp copy on the big disk, not os.tmpdir(): /tmp here is a
    // 512 MB tmpfs shared with every other tenant — measured
    // 100% full, sim delta.bin write ENOSPC (hang adjudication
    // Dec 20; the 300 s "hang" was load + this failure masked).
    // docs-v4/bench/runs is gitignored (eight_parts envelope
    // test copies there for the same reason).
    const dir = mkdtempSync(join("docs-v4", "bench", "runs", "tmp-vcarve-fixture-"));
    try {
      cpSync(join(FIXTURE, "job.json"), join(dir, "job.json"));
      cpSync(join(FIXTURE, "vcarve-job.dxf"), join(dir, "vcarve-job.dxf"));

      const tp = toolpathsEnvelope(dir) as { ok: boolean; toolpaths?: unknown };
      expect(tp.ok).toBe(true);
      const job = readJob(dir);
      job["toolpaths"] = tp.toolpaths;
      job["job_version"] = 3;
      await publishJobValidated(dir, job, "toolpaths_invalid");

      const { checks } = validateJob(readJob(dir));
      const failed = checks.filter((c) => !c.ok);
      expect(failed).toEqual([]);

      const sim = simVerifyEnvelope(dir) as {
        ok: boolean;
        sim?: unknown;
        validation?: unknown;
        counts?: { probes: number; failed_probes: number };
        global?: { gouge_columns: number };
        layers?: { layer: string; operation: string; probes: number; failed: number }[];
      };
      expect(sim.ok).toBe(true);
      expect(sim.counts?.failed_probes).toBe(0);
      expect(sim.global?.gouge_columns).toBe(0);
      const vcarveLayer = sim.layers?.find((l) => l.operation === "vcarve");
      expect(vcarveLayer).toBeDefined();
      expect(vcarveLayer!.failed).toBe(0);
      const job2 = readJob(dir);
      job2["sim"] = sim.sim;
      if (sim.validation != null) job2["validation"] = sim.validation;
      await publishJobValidated(dir, job2, "sim_invalid");

      // Check B's verdict is written to job.json by the publish.
      const after = readJob(dir) as {
        validation: { ok: boolean; verdict: string };
      };
      expect(after.validation.ok).toBe(true);
      expect(after.validation.verdict).toBe("pass");
      // The sim wrote its delta log into the temp dir, not the fixture.
      expect(existsSync(join(dir, "sim", "delta.bin"))).toBe(true);
      expect(existsSync(join(FIXTURE, "sim"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 600_000);
});
