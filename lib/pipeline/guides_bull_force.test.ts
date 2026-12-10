// v426guidesbullforce (bullstepdown §4.2): the guides force
// model's MRR must read the EFFECTIVE stepdown for a bull-nose
// pocket/profile layer. The generator flies
// toolEffectiveStepdownMm (max(stepdown, rc) for a true
// bull-nose, 0 < rc < R) in buildPocket/buildProfile, and a
// pocket finish removes the rc-high fillet band the rough left
// (floor_stock_mm = rc) — so the axial engagement is at least
// rc in every pocket/profile case, while the raw stepdown
// under-reads the force by rc/stepdown when stepdown < rc.
// Facing flies raw stepdown levels (buildFacing) and the
// finish/vcarve passes have no stepdown levels at all, so
// those keep the raw reading.
//
// Equivalence pins: bull (dia 6.35, rc 2, stepdown 0.5) must
// read exactly as a flat tool at stepdown 2 on pocket/profile
// (any plan kind) and exactly as flat stepdown 0.5 elsewhere.
// Measured on base a0f3ee6: profile bull 0.32 == flat-raw,
// flat-effective 1.27; pocket bull 0.13 == flat-raw,
// flat-effective 0.51 (feed 20, stepover 2.54, 18000 rpm).
//
// Run: bun test lib/pipeline/guides_bull_force.test.ts
import { describe, test, expect } from "bun:test";
import type { Job } from "../model/job.ts";
import { estimateForces } from "./guides.ts";

const BASE = {
  dia_mm: 6.35,
  feed_mm_s: 20,
  plunge_mm_s: 7,
  spindle_rpm: 18000,
  stepover_mm: 2.54,
  tool_number: 1,
  name: "t",
};
const BULL = { ...BASE, id: "BR6.35R2.00", kind: "bull-nose", corner_radius_mm: 2, stepdown_mm: 0.5 };
const FLAT_RAW = { ...BASE, id: "EM6.35", kind: "endmill", stepdown_mm: 0.5 };
const FLAT_EFF = { ...BASE, id: "EM6.35", kind: "endmill", stepdown_mm: 2 };

function jobWith(layers: { tool: object; operation: string; kind?: string; layer?: string }[]): Job {
  const tools = [...new Map(layers.map((l) => [(l.tool as { id: string }).id, l.tool])).values()];
  return {
    tool_plan: {
      chosen: "A",
      error: null,
      plans: [
        {
          id: "A",
          variant: "single",
          change_seconds: 0,
          cutting_seconds: 0,
          dependency_warnings: [],
          finish_pockets: 0,
          tool_changes: 0,
          tool_change_seconds: 0,
          overcuts: [],
          tools,
          layers: layers.map((l, i) => ({
            layer: l.layer ?? `L${i}`,
            operation: l.operation,
            kind: l.kind ?? "endmill",
            tool_id: (l.tool as { id: string }).id,
            seconds: 0,
            allowance_mm: 0,
            overcut_mm_per_side: 0,
            tabs: null,
            note: "",
          })),
        },
      ],
    },
  } as unknown as Job;
}

function force(tool: object, operation: string, kind = "endmill"): number {
  const r = estimateForces(jobWith([{ tool, operation, kind }]));
  expect(r.perLayer.length).toBe(1);
  return r.perLayer[0]!.force_n;
}

describe("estimateForces: bull-nose effective stepdown (v426guidesbullforce)", () => {
  test("profile bull reads flat-effective, not flat-raw", () => {
    expect(force(BULL, "profile")).toBe(force(FLAT_EFF, "profile"));
    expect(force(BULL, "profile")).toBe(1.27);
    expect(force(FLAT_RAW, "profile")).toBe(0.32);
  });

  test("pocket bull reads flat-effective (rough and single-pass kinds)", () => {
    for (const kind of ["endmill", "rough"]) {
      expect(force(BULL, "pocket", kind)).toBe(force(FLAT_EFF, "pocket", kind));
      expect(force(BULL, "pocket", kind)).toBe(0.51);
    }
    expect(force(FLAT_RAW, "pocket")).toBe(0.13);
  });

  test("pocket finish bull reads flat-effective (rc-high fillet band)", () => {
    expect(force(BULL, "pocket", "finish")).toBe(force(FLAT_EFF, "pocket", "finish"));
  });

  test("profile finish bull reads flat-effective (levels fly effective)", () => {
    expect(force(BULL, "profile", "finish")).toBe(force(FLAT_EFF, "profile", "finish"));
  });

  test("worst layer is the clamped bull pocket over a raw flat profile", () => {
    const r = estimateForces(
      jobWith([
        { tool: FLAT_RAW, operation: "profile", layer: "PROF" },
        { tool: BULL, operation: "pocket", kind: "finish", layer: "POCK" },
      ]),
    );
    expect(r.worstLayer).toBe("POCK");
    expect(r.worstForceN).toBe(0.51);
  });

  // ---- controls: raw stepdown is the flown step here ----
  test("facing bull reads flat-raw (buildFacing levels are raw)", () => {
    expect(force(BULL, "facing")).toBe(force(FLAT_RAW, "facing"));
  });

  test("finish-operation and vcarve bull read flat-raw (no stepdown levels)", () => {
    expect(force(BULL, "finish", "finish")).toBe(force(FLAT_RAW, "finish", "finish"));
    expect(force(BULL, "vcarve")).toBe(force(FLAT_RAW, "vcarve"));
  });

  test("rc <= stepdown: no clamp", () => {
    expect(force({ ...BULL, corner_radius_mm: 0.25 }, "profile")).toBe(force(FLAT_RAW, "profile"));
    expect(force({ ...BULL, corner_radius_mm: 0.5 }, "profile")).toBe(force(FLAT_RAW, "profile"));
  });

  test("hostile rc == R (ball-normalised) and rc == 0 (flat-normalised): no clamp", () => {
    // A naive max(stepdown, rc) fails the rc == R case: the
    // generator normalises it to a ball-nose, unclamped.
    expect(force({ ...BULL, corner_radius_mm: 3.175 }, "profile")).toBe(force(FLAT_RAW, "profile"));
    expect(force({ ...BULL, corner_radius_mm: 0 }, "profile")).toBe(force(FLAT_RAW, "profile"));
  });

  test("hostile missing/invalid rc: raw reading, never a throw", () => {
    // The generator refuses these tools; the force model stays
    // total and reads raw rather than crashing the guides.
    for (const rc of [undefined, null, Number.NaN, 4, -1]) {
      expect(force({ ...BULL, corner_radius_mm: rc }, "profile")).toBe(force(FLAT_RAW, "profile"));
    }
  });

  test("hostile bull pocket with missing stepdown: skipped, not NaN force", () => {
    const r = estimateForces(
      jobWith([{ tool: { ...BULL, stepdown_mm: undefined }, operation: "pocket", kind: "finish" }]),
    );
    expect(r.perLayer.length).toBe(0);
    expect(r.worstForceN).toBeNull();
    expect(r.skipped.length).toBe(1);
  });

  test("endmill carrying a stray corner_radius_mm: no clamp", () => {
    expect(force({ ...FLAT_RAW, corner_radius_mm: 2 }, "profile")).toBe(force(FLAT_RAW, "profile"));
  });
});
