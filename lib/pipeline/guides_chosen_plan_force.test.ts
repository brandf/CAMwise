// v426forcechosenplan: estimateForces must price the CHOSEN
// plan, not plans[0] (Plan A). guidesbullforce §4.4 filed it
// unmeasured; census on this base: 37 stored jobs under
// docs-v4 + test, all multi-plan, chosen == plans[0] on every
// one (choosePlan defaults to plans[0]; only an explicit
// --plan X or a stored/hand-edited job makes chosen != A).
// Reachable magnitude, measured with estimateForces itself on
// plan-swapped bench jobs: eight_parts A 2.58 N vs B 1.62 /
// D 0.72; real_container_auto A 2.58 vs B 1.62 / C 0.72 — a
// --plan D run would report Plan A's 2.58 N (and the required
// hold-down derived from it) for a 0.72 N cut. The reverse
// (chosen stronger than A, stored/hand plans) under-reads,
// which is the unsafe direction for a holding-force check.
//
// Equivalence pins, no arithmetic: chosen=X must read exactly
// as the same job carrying only plan X. Fallbacks stay
// byte-identical to the old Plan-A read: absent / empty /
// bogus / case-mismatched chosen reads plans[0] (the
// assemble.ts find(...) ?? plans[0] stance; guides is a
// total function for force, unlike sim/gcode which refuse).
//
// Run: bun test lib/pipeline/guides_chosen_plan_force.test.ts
import { describe, test, expect } from "bun:test";
import { estimateForces } from "./guides.ts";
import type { Job } from "../model/job.ts";

function tool(id: string, dia: number, feed: number, stepdown: number) {
  return {
    id,
    kind: "endmill",
    dia_mm: dia,
    feed_mm_s: feed,
    stepdown_mm: stepdown,
    stepover_mm: dia / 2,
    spindle_rpm: 18000,
  };
}

function plan(id: string, t: ReturnType<typeof tool>) {
  return {
    id,
    variant: "single",
    change_seconds: 0,
    cutting_seconds: 60,
    dependency_warnings: [],
    finish_pockets: 0,
    tool_changes: 0,
    tool_change_seconds: 0,
    overcuts: [],
    tools: [t],
    layers: [
      { layer: "PROFILE_THRU", operation: "profile", tool_id: t.id },
      { layer: "POCKET_FLOOR", operation: "pocket", tool_id: t.id },
    ],
  };
}

// Plan A: big/fast. Plan B: small/slow (weaker). Plan C:
// bigger/faster than A (stronger — the under-read direction).
const planA = plan("A", tool("EM12", 12.7, 40, 6));
const planB = plan("B", tool("EM3", 3.175, 10, 1.5));
const planC = plan("C", tool("EM19", 19.05, 60, 9));

function jobWith(chosen: unknown, plans: unknown[]): Job {
  return { tool_plan: { chosen, error: null, plans } } as unknown as Job;
}

const onlyA = estimateForces(jobWith("A", [planA]));
const onlyB = estimateForces(jobWith("B", [planB]));
const onlyC = estimateForces(jobWith("C", [planC]));

describe("estimateForces prices the chosen plan", () => {
  test("fixture plans actually differ (pin is not vacuous)", () => {
    expect(onlyB.worstForceN).not.toBe(onlyA.worstForceN);
    expect(onlyC.worstForceN).not.toBe(onlyA.worstForceN);
    expect(onlyB.worstForceN!).toBeLessThan(onlyA.worstForceN!);
    expect(onlyC.worstForceN!).toBeGreaterThan(onlyA.worstForceN!);
  });

  test("chosen=B reads exactly as plan B alone", () => {
    expect(estimateForces(jobWith("B", [planA, planB, planC]))).toEqual(onlyB);
  });

  test("chosen=C (stronger than A) reads exactly as plan C alone — no under-read", () => {
    expect(estimateForces(jobWith("C", [planA, planB, planC]))).toEqual(onlyC);
  });

  test("chosen=A reads exactly as plan A alone (unchanged in kind)", () => {
    expect(estimateForces(jobWith("A", [planA, planB, planC]))).toEqual(onlyA);
  });

  test("absent chosen falls back to plans[0], byte-identical to the old read", () => {
    expect(estimateForces(jobWith(undefined, [planA, planB]))).toEqual(onlyA);
    expect(estimateForces(jobWith(null, [planA, planB]))).toEqual(onlyA);
    expect(estimateForces(jobWith("", [planA, planB]))).toEqual(onlyA);
  });

  test("bogus / case-mismatched chosen falls back to plans[0], never throws", () => {
    expect(estimateForces(jobWith("Z", [planA, planB]))).toEqual(onlyA);
    expect(estimateForces(jobWith("b", [planA, planB]))).toEqual(onlyA);
    expect(estimateForces(jobWith(2, [planA, planB]))).toEqual(onlyA);
  });

  test("no plans still yields nulls with the no-plan skip", () => {
    const f = estimateForces(jobWith("B", []));
    expect(f.worstForceN).toBeNull();
    expect(f.skipped).toEqual(["no tool plan in job.json"]);
  });

  test("chosen plan with no endmill layers names the chosen plan, not Plan A", () => {
    const drillOnly = {
      ...plan("B", tool("DR6", 6, 5, 6)),
      layers: [{ layer: "DRILL_6", operation: "drill", tool_id: "DR6" }],
    };
    const f = estimateForces(jobWith("B", [planA, drillOnly]));
    expect(f.worstForceN).toBeNull();
    expect(f.perLayer).toEqual([]);
    expect(f.skipped.join(" ")).toContain("DRILL_6");
    expect(f.skipped.join(" ")).not.toContain("Plan A");
  });
});
