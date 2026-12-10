// v426forcechosenmultipart: multipart force pricing census pins.
//
// Census (Dec 10, 2026, base 919b377): no per-part chosen-plan
// form exists in the record. PartInfo and the per-part
// PartManifest carry no tool_plan; multipart.ts plans the
// MERGED job once (planJobLayers on the prefixed combined
// layers — "tool changes are minimised across both parts, not
// per part") and records one job tool_plan whose layers are
// part-prefixed. Stored corpus: 110 job/manifest records with
// a tool_plan under docs-v4 + test, 77 multipart, exactly one
// tool_plan key per record, 0 parts[].tool_plan, 0 per-part
// manifests with tool_plan. So estimateForces reading the job
// tool_plan already prices every part — the only unpriced
// selection is chosen-vs-plans[0], owned by the adjacent
// v426forcechosenplan slice. These pins lock the multipart
// coverage so a future per-part plan producer fails here and
// forces the pricing question to be reopened deliberately,
// instead of silently under-reading a holding-force check.
//
// Run: bun test lib/pipeline/guides_multipart_force.test.ts
import { describe, test, expect } from "bun:test";
import type { Job } from "../model/job.ts";
import { estimateForces } from "./guides.ts";

function tool(id: string, feed: number) {
  return {
    id,
    kind: "endmill",
    dia_mm: 6,
    feed_mm_s: feed,
    stepdown_mm: 2,
    stepover_mm: 3,
    spindle_rpm: 10000,
  };
}
function layer(name: string, toolId: string, operation = "profile") {
  return { layer: name, operation, tool_id: toolId };
}
/** Two parts, P02 cutting twice as hard as P01 (feed 20 vs 10,
 * same tool geometry): profile force 2.29 N vs 1.15 N. */
function multipartJob(extra: Record<string, unknown> = {}): Job {
  return {
    parts: [{ name: "P01_P01" }, { name: "P02_P02" }],
    tool_plan: {
      chosen: "A",
      error: null,
      plans: [
        {
          id: "A",
          tools: [tool("T1", 10), tool("T2", 20)],
          layers: [
            layer("P01_P01__PROFILE_THRU", "T1"),
            layer("P02_P02__PROFILE_THRU", "T2"),
          ],
        },
      ],
    },
    ...extra,
  } as unknown as Job;
}

describe("estimateForces: multipart merged-plan pricing", () => {
  test("every part's prefixed layers are priced; worst is the strongest part", () => {
    const est = estimateForces(multipartJob());
    expect(est.perLayer.map((e) => [e.layer, e.force_n])).toEqual([
      ["P01_P01__PROFILE_THRU", 1.15],
      ["P02_P02__PROFILE_THRU", 2.29],
    ]);
    expect(est.worstForceN).toBe(2.29);
    expect(est.worstLayer).toBe("P02_P02__PROFILE_THRU");
    expect(est.skipped).toEqual([]);
  });

  test("multipart worst equals the max of the parts priced alone", () => {
    const whole = estimateForces(multipartJob());
    const alone = ["P01_P01", "P02_P02"].map((part) => {
      const job = multipartJob() as unknown as Record<string, any>;
      job.tool_plan.plans[0].layers = job.tool_plan.plans[0].layers.filter(
        (l: any) => l.layer.startsWith(`${part}__`),
      );
      return estimateForces(job as Job);
    });
    expect(alone.map((e) => e.worstForceN)).toEqual([1.15, 2.29]);
    expect(whole.worstForceN).toBe(Math.max(...alone.map((e) => e.worstForceN!)));
    expect(whole.perLayer).toEqual(alone.flatMap((e) => e.perLayer));
  });

  test("hostile: an invented parts[].tool_plan is not priced (decision pin)", () => {
    // No producer emits a per-part tool_plan; a hand record
    // carrying a much stronger per-part chosen plan must not
    // move the estimate until a producer exists and the
    // decision in guides.ts is revisited. Byte-identical to
    // the same job without the invented field.
    const base = estimateForces(multipartJob());
    const hostile = multipartJob({
      parts: [
        { name: "P01_P01" },
        {
          name: "P02_P02",
          tool_plan: {
            chosen: "Z",
            plans: [
              {
                id: "Z",
                tools: [tool("T9", 200)],
                layers: [layer("P02_P02__PROFILE_THRU", "T9")],
              },
            ],
          },
        },
      ],
    });
    expect(estimateForces(hostile)).toEqual(base);
  });

  test("hostile: absent/bogus parts never move or break the estimate", () => {
    // The priced record form is the prefixed plan layers, not
    // parts[] — old/hand records with parts missing, empty, or
    // malformed price identically.
    const base = estimateForces(multipartJob());
    for (const parts of [undefined, null, [], "P01_P01", [null, 42, {}]]) {
      expect(estimateForces(multipartJob({ parts }))).toEqual(base);
    }
  });

  test("a drill-only part is skipped by name; the other part still prices", () => {
    const job = multipartJob() as unknown as Record<string, any>;
    job.tool_plan.plans[0].layers[1] = layer("P02_P02__DRILL_D3", "T2", "drill");
    const est = estimateForces(job as Job);
    expect(est.worstForceN).toBe(1.15);
    expect(est.perLayer.map((e) => e.layer)).toEqual(["P01_P01__PROFILE_THRU"]);
    expect(est.skipped).toEqual([
      "P02_P02__DRILL_D3: drill — axial thrust, not a lateral cutting force",
    ]);
  });

  test("degenerate: duplicate unprefixed layer names both price, worst is max", () => {
    // A hand record that drops the part prefixes collides in
    // sampleCuts' layer-keyed force map (the DXF layers
    // collide the same way), but estimateForces itself must
    // still report both layers and the true worst.
    const job = multipartJob() as unknown as Record<string, any>;
    for (const l of job.tool_plan.plans[0].layers) l.layer = "PROFILE_THRU";
    const est = estimateForces(job as Job);
    expect(est.perLayer.map((e) => e.force_n)).toEqual([1.15, 2.29]);
    expect(est.worstForceN).toBe(2.29);
  });
});
