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

// Facing z_bottom (v426b17gate): the generator's invariant is
// z_bottom_mm = part top (buildFacing: facing cuts the stock down TO
// the part top). The validator used to expect stockTop - est.depth_mm,
// but est.depth_mm is a plan-time estimate: after the B7 stock-top
// rule change (suggested material no longer sets the board) a pre-B7
// job's recorded est.depth stales, and the rebuilt job then fails
// publish in cmdSim/cmdToolpaths with an internal-error framing even
// though the generator output is correct. The part top is the
// invariant; on a fresh job stock - est.depth == part top, so the
// expectation only changes for stale-est jobs.
describe("validateJob facing z_bottom (part-top invariant)", () => {
  function facingJob(estDepth: number): Record<string, unknown> {
    return {
      job_version: 3,
      parts: [{ name: "P01", z_top: 9.5 }],
      // Explicit 10 mm board over a 9.5 mm part: stock top 10.
      material: { thickness: 10 },
      layers: [
        { layer: "P01__FACING", part: "P01", est: { depth_mm: estDepth } },
      ],
      cut_order: ["P01__FACING"],
      tool_plan: {
        chosen: "A",
        plans: [
          {
            id: "A",
            tools: [{ id: "EM6.35" }],
            layers: [
              { layer: "P01__FACING", operation: "facing", tool_id: "EM6.35" },
            ],
          },
        ],
      },
      config_snapshot: {},
      toolpaths: {
        version: 1,
        generator: "ts/toolpaths.ts",
        plan: "A",
        clearance_z_mm: 15,
        cut_order: ["P01__FACING"],
        z_model: "Z=0 at bottom of stock",
        operations: [
          {
            layer: "P01__FACING",
            operation: "facing",
            tool_id: "EM6.35",
            feed_mm_s: 10,
            plunge_mm_s: 5,
            spindle_rpm: 10000,
            pass: { kind: "rough", stepdown_index: 0 },
            z_mm: 9.5,
            z_top_mm: 10,
            z_bottom_mm: 9.5,
            tabs: null,
            moves: [
              { t: "rapid", x: 0, y: 0, z: 15 },
              { t: "feed", x: 10, y: 0, z: 9.5 },
            ],
            skipped: [],
            notes: [],
          },
        ],
        skipped: [],
        stats: { operations: 1, moves: 2, rapid: 1, feed: 1, arc: 0 },
      },
    };
  }

  test("facing to the part top validates with a fresh est.depth", () => {
    const { checks } = validateJob(facingJob(0.5));
    expect(checks.filter((c) => !c.ok)).toEqual([]);
  });

  test("facing to the part top validates with a stale est.depth (pre-B7 job rebuilt)", () => {
    // est.depth 1.0 was recorded when the board was planned at
    // 10.5; the generator still faces to the part top (9.5).
    const { checks } = validateJob(facingJob(1.0));
    expect(checks.filter((c) => !c.ok)).toEqual([]);
  });

  test("facing below the part top still fails z_bottom", () => {
    const job = facingJob(0.5);
    const tp = job["toolpaths"] as Record<string, unknown>;
    const ops = tp["operations"] as Record<string, unknown>[];
    ops[0]!["z_bottom_mm"] = 9.0;
    ops[0]!["z_mm"] = 9.0;
    const { checks } = validateJob(job);
    const failed = checks.filter((c) => !c.ok);
    expect(failed.map((c) => c.name)).toContain("operations[0].z_bottom");
  });
});
