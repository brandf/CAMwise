// Tests for view/ (V4.10 slice E): the viewJobData derivation.
//
// viewJobData is exercised on a minimal inline job (only the
// fields the derivation reads).

import { describe, expect, test } from "bun:test";
import { viewJobData } from "./index.ts";
import type { Job } from "../model/index.ts";

// ---------------------------------------------------------------- viewJobData

/** A minimal job carrying only what the derivation reads. */
function makeJob(overrides: Record<string, unknown> = {}): Job {
  const base: Record<string, unknown> = {
    job_id: "test-job",
    tool_plan: {
      chosen: "A",
      error: null,
      plans: [{
        id: "A", variant: "single", change_seconds: 10, cutting_seconds: 90,
        dependency_warnings: [], finish_pockets: 0, layers: [], tool_changes: 1, tools: [],
      }],
    },
    toolpaths: null,
    workholding: null,
    layers: [{ layer: "L1", part: "P01", operation: "pocket", start_depth: 0, cut_depth: 2, segment_count: 4, est: {} }],
    layout: [{ part: "P01", x_mm: 21.35, y_mm: 21.35, w_mm: 46, d_mm: 46 }],
    parts: [{ z_top: 9.5 }],
    material: null,
    suggested_material: { x: 160, y: 90, thickness: 10 },
    sim: null,
  };
  return { ...base, ...overrides } as unknown as Job;
}

describe("viewJobData", () => {
  test("derives layers, layout, plan, and the stock sheet", () => {
    const v = viewJobData(makeJob());
    expect(v.job.job_id).toBe("test-job");
    expect(v.view3d.layers).toHaveLength(1);
    expect(v.view3d.layout).toHaveLength(1);
    expect(v.plan?.id).toBe("A");
    expect(v.toolpaths).toBeNull();
    expect(v.workholding).toBeNull();
    // Stock: the suggested sheet (160x90) for XY; top is the B7
    // rule — the tallest CUT part (9.5). The plan here carries no
    // layers, so the fallback (tallest part overall) applies; the
    // suggested thickness 10 never sets the board (B1 rule retired).
    expect(v.view3d.stock).toEqual({ xMm: 160, yMm: 90, topMm: 9.5 });
    expect(v.sim).toBeNull();
  });

  test("plan is null when planning failed", () => {
    const v = viewJobData(makeJob({ tool_plan: { chosen: "A", error: "plan_failed", plans: [] } }));
    expect(v.plan).toBeNull();
  });

  test("stock top is max-guarded with the tallest part", () => {
    const v = viewJobData(makeJob({ parts: [{ z_top: 12 }] }));
    expect(v.view3d.stock.topMm).toBe(12);
  });

  test("falls back to the named material when no sheet was suggested", () => {
    const v = viewJobData(makeJob({ suggested_material: null, material: { x: 200, y: 100, thickness: 15 } }));
    expect(v.view3d.stock).toEqual({ xMm: 200, yMm: 100, topMm: 15 });
  });

  test("throws when the job has no material at all", () => {
    expect(() => viewJobData(makeJob({ suggested_material: null, material: null }))).toThrow(
      "run layout first",
    );
  });

  test("derives sim playback from toolpaths + the sim section, in cut order", () => {
    const job = makeJob({
      toolpaths: {
        version: 1,
        operations: [
          { operation: "pocket", layer: "L1", tool_id: "EM3.17", moves: [{ t: "feed", x: 1, y: 2, z: 3 }] },
          { operation: "profile", layer: "L2", tool_id: "EM6.35", moves: [{ t: "rapid", x: 4, y: 5, z: 6 }, { t: "feed", x: 7, y: 8, z: 9 }] },
        ],
      },
      sim: {
        pitch_mm: 0.5,
        pitch_coarse: false,
        coarse_reason: null,
        stock: { x_min: 0, y_min: 0, x_mm: 160, y_mm: 90, top_mm: 10, suggested_thickness_mm: 10 },
        checkpoints: { bytes: 0, checkpoint_cut_seconds: 0, checkpoints: [], chunk_cut_seconds: 0, chunks: 0, file: "sim/delta.bin", format: 1, moves: 3 },
      },
    });
    const v = viewJobData(job);
    expect(v.sim).not.toBeNull();
    expect(v.sim!.pitchMm).toBe(0.5);
    expect(v.sim!.moves).toHaveLength(3);
    expect(v.sim!.moves[0]).toEqual({ t: "feed", x: 1, y: 2, z: 3 });
    expect(v.sim!.moves[2]).toEqual({ t: "feed", x: 7, y: 8, z: 9 });
    expect(v.sim!.checkpoints.file).toBe("sim/delta.bin");
  });

  test("sim is null without a sim section, even with toolpaths", () => {
    const job = makeJob({
      toolpaths: { version: 1, operations: [{ operation: "pocket", layer: "L1", tool_id: "EM3.17", moves: [] }] },
    });
    expect(viewJobData(job).sim).toBeNull();
  });
});
