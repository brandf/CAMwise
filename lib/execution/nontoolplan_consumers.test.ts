// Non-toolplan descriptor consumers (v426nontoolplanconsumers):
// descriptorfields2 guarded the estimator/selection reads in
// toolplan.ts; three consumers outside it kept their own reads —
// validate_job's est.depth_mm, moves.ts layerPlanes loop_count,
// commands.ts geometry display. Census on base 19d97c2:
//  - validate_job: depth finite-checked at collection, but an
//    absent/non-finite depth SKIPS the z_bottom check entirely
//    (any z_bottom validates), and a huge finite depth widens
//    the vcarve range / pocket expectation below the stock
//    bottom (z_bottom -50 validates at depth 1e9; -400 at 500).
//    Stored bench: depth present on all 61 layers, 0.4..30;
//    z_bottom >= 0 on all 444 operations.
//  - moves layerPlanes: loop_count trusted verbatim (NaN/-5/1e9/
//    "7"/{} all pass through to the view label) although the
//    producer (geometry.ts) always sets it to loops.length and
//    the loops array itself is right there. Display-only.
//  - commands cmdGeometry: prints the payload loop_count; the
//    payload is geometryEnvelope's own (loop_count =
//    loops.length by construction), so legit output is already
//    correct — the fix derives the count from the loops array
//    the same way, byte-identical on legit payloads.
// Run: bun test lib/execution/nontoolplan_consumers.test.ts
import { describe, test, expect } from "bun:test";
import { validateJob } from "./validate_job.ts";
import { layerPlanes } from "./moves.ts";

function job(op: string, estDepth: unknown, zBottom: number): Record<string, unknown> {
  return {
    job_version: 3,
    parts: [{ name: "P01", z_top: 10 }],
    material: { thickness: 10 },
    layers: [{ layer: "P01__L", part: "P01", est: { depth_mm: estDepth } }],
    cut_order: ["P01__L"],
    tool_plan: {
      chosen: "A",
      plans: [{
        id: "A", tools: [{ id: "EM6.35" }],
        layers: [{ layer: "P01__L", operation: op, tool_id: "EM6.35" }],
      }],
    },
    config_snapshot: {},
    toolpaths: {
      version: 1, generator: "ts/toolpaths.ts", plan: "A", clearance_z_mm: 15,
      cut_order: ["P01__L"], z_model: "Z=0 at bottom of stock",
      operations: [{
        layer: "P01__L", operation: op, tool_id: "EM6.35",
        feed_mm_s: 10, plunge_mm_s: 5, spindle_rpm: 10000,
        pass: { kind: "finish", stepdown_index: null },
        z_mm: null, z_top_mm: 10, z_bottom_mm: zBottom, tabs: null,
        moves: [
          { t: "rapid", x: 0, y: 0, z: 15 },
          { t: "feed", x: 10, y: 0, z: zBottom },
        ],
        skipped: [], notes: [],
      }],
      skipped: [], stats: { operations: 1, moves: 2, rapid: 1, feed: 1, arc: 0 },
    },
  };
}

const failed = (j: Record<string, unknown>) =>
  validateJob(j).checks.filter((c) => !c.ok).map((c) => c.name);

describe("validate_job est.depth_mm (non-toolplan consumer)", () => {
  test("legit vcarve/pocket depths validate (control)", () => {
    expect(failed(job("vcarve", 2, 8))).toEqual([]);
    expect(failed(job("pocket", 2, 8))).toEqual([]);
    // Through-cut: depth == part thickness, floor at stock bottom.
    expect(failed(job("pocket", 10, 0))).toEqual([]);
    expect(failed(job("vcarve", 10, 0))).toEqual([]);
  });

  test("hostile depth never widens/skips the z_bottom check", () => {
    // Huge finite depth widened the vcarve range below the bed.
    expect(failed(job("vcarve", 1e9, -50))).toContain("operations[0].z_bottom");
    // Within the estimator's 1000 cap but deeper than the stock:
    // the implied floor is below the stock bottom either way.
    expect(failed(job("vcarve", 500, -400))).toContain("operations[0].z_bottom");
    expect(failed(job("pocket", 500, -490))).toContain("operations[0].z_bottom");
    // Absent/non-finite/wrong-type depth skipped the check.
    for (const d of [undefined, NaN, Infinity, "2", null, -5]) {
      expect(failed(job("vcarve", d, -50))).toContain("operations[0].z_bottom");
      expect(failed(job("pocket", d, -50))).toContain("operations[0].z_bottom");
    }
  });

  test("facing z_bottom is the part-top invariant, depth or not", () => {
    // Facing does not consume est.depth (part top is the
    // invariant): a correct facing validates with absent/hostile
    // depth, and a below-part-top facing fails even then.
    const facing = (depth: unknown, zBottom: number) => {
      const j = job("facing", depth, zBottom);
      const tp = j["toolpaths"] as Record<string, unknown>;
      const op = (tp["operations"] as Record<string, unknown>[])[0]!;
      op["pass"] = { kind: "rough", stepdown_index: 0 };
      op["z_mm"] = zBottom;
      return j;
    };
    // Part top == stock top == 10 here, so facing bottom is 10.
    expect(failed(facing(undefined, 10))).toEqual([]);
    expect(failed(facing(1e9, 10))).toEqual([]);
    expect(failed(facing(undefined, 9))).toContain("operations[0].z_bottom");
  });
});

describe("moves layerPlanes loop_count (display consumer)", () => {
  const payload = (loopCount: unknown) => ({
    layers: [{
      layer: "L", operation: "pocket", part: "P01",
      z_top_mm: 10, z_bottom_mm: 8,
      loops: [{ points: [[0, 0], [1, 0]] }, { points: [[2, 2], [3, 2]] }],
      ...(loopCount === undefined ? {} : { loop_count: loopCount }),
    }],
  });

  test("legit loop_count stands (control)", () => {
    expect(layerPlanes(payload(2))[0]!.loopCount).toBe(2);
    expect(layerPlanes(payload(undefined))[0]!.loopCount).toBe(2);
  });

  test("hostile loop_count reads as the actual loop array", () => {
    for (const lc of [1, 0, -5, 1e9, 2.5, NaN, Infinity, "7", null, {}, []]) {
      expect(layerPlanes(payload(lc))[0]!.loopCount).toBe(2);
    }
  });
});
