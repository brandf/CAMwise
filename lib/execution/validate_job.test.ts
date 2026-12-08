// validate_job's cut_direction check (F11 config/planner surface).
//
// The planner emits PlanLayer.cut_direction from the resolved config;
// a job carrying a layer cut_direction outside climb/conventional must
// fail validation — a tampered or hand-written job must never be
// published as if it named a cut direction. Absent reads as climb
// everywhere (the builders' `?? "climb"`), so only a present-but-wrong
// value fails, exactly like job.grain_direction.
//
// Run: bun test lib/execution/validate_job.test.ts
import { describe, test, expect } from "bun:test";
import { validateJob } from "./validate_job.ts";

function baseJob(): Record<string, unknown> {
  return {
    job_version: 2,
    layers: [],
    tool_plan: {
      chosen: "A",
      plans: [
        {
          id: "A",
          tools: [],
          layers: [
            {
              layer: "PROFILE",
              operation: "profile",
              kind: "endmill",
              tool_id: "EM6.35",
              seconds: 1,
              allowance_mm: 0,
              overcut_mm_per_side: 0,
              tabs: null,
              note: "",
            },
          ],
        },
      ],
    },
    config_snapshot: {},
  };
}

function planLayer(job: Record<string, unknown>): Record<string, unknown> {
  const tp = job["tool_plan"] as Record<string, unknown>;
  const plans = tp["plans"] as Record<string, unknown>[];
  const layers = plans[0]!["layers"] as Record<string, unknown>[];
  return layers[0]!;
}

describe("validateJob cut_direction (F11)", () => {
  test("a layer cut_direction of climb/conventional passes", () => {
    for (const dir of ["climb", "conventional"]) {
      const job = baseJob();
      planLayer(job)["cut_direction"] = dir;
      const { checks } = validateJob(job);
      expect(checks.filter((c) => !c.ok)).toEqual([]);
    }
  });

  test("a layer without cut_direction passes (absent = climb)", () => {
    const { checks } = validateJob(baseJob());
    expect(checks.filter((c) => !c.ok)).toEqual([]);
    expect(checks.some((c) => c.name === "job.tool_plan.cut_direction" && c.ok)).toBe(true);
  });

  test("a tampered layer cut_direction fails with a named check", () => {
    const job = baseJob();
    planLayer(job)["cut_direction"] = "diagonal";
    const { checks } = validateJob(job);
    const failed = checks.filter((c) => !c.ok);
    expect(failed.map((c) => c.name)).toContain("job.tool_plan.cut_direction");
    expect(failed.find((c) => c.name === "job.tool_plan.cut_direction")!.detail).toContain(
      '"climb" or "conventional"',
    );
  });

  test("a top-level job cut_direction outside climb/conventional fails", () => {
    const job = baseJob();
    job["cut_direction"] = "diagonal";
    const { checks } = validateJob(job);
    const failed = checks.filter((c) => !c.ok);
    expect(failed.map((c) => c.name)).toContain("job.cut_direction");
  });

  test("a top-level job cut_direction of conventional passes", () => {
    const job = baseJob();
    job["cut_direction"] = "conventional";
    const { checks } = validateJob(job);
    expect(checks.filter((c) => !c.ok)).toEqual([]);
  });
});
