// V4.25 corpus-b3 (B3 port): the tool plan is all-or-nothing no more.
//
// In V3, a part with layers no available tool could cut (features
// narrower than the smallest tool) failed the WHOLE job with
// `no_plan` — the cuttable layers never got planned, and sim/G-code
// were blocked for the entire job. V3's fix (toolplan.py, finding-6
// (a) follow-up) plans the cuttable layers and records the rest as
// skipped with a named reason. V4's planner never got that half:
// planTools discards any candidate in which any layer gets no tool,
// so one uncuttable pocket kills every candidate.
//
// The V3 corpus cases do NOT reproduce on V4 base (measured §0 of
// the battery log): the Case's 2x 0.40 mm pockets cut via the B24
// overcut (EM0.50, 0.05 mm/side, inside the 0.10 limit), and the
// collet's 0.28 mm pocket is not what V4's classifier measures
// (min_width 13.99 mm — the sliver loop V3 measured at 0.276 mm is
// not emitted). So the regression pins the SHAPE, in the V3 corpus
// case's numbers: a 0.28 mm pocket (the collet shape — below the
// 1/3 mm overcut floor for the 0.50 mm tool) alongside cuttable
// layers, plus a 0.40 mm pocket control (the Case shape — it still
// cuts, via overcut, on both trees).
//
// On base these tests fail: planTools returns plans [] with the
// "no standard tool fits" error, so there is no plan to read the
// skip from. On the branch they pass: Plan A covers the cuttable
// layers, the 0.28 mm pocket is flagged skipped by name in the plan,
// the manifest and the report, and the no-plan error never blames
// a skipped pocket.
//
// Run: bun test lib/pipeline/b3_partial_plan.test.ts
import { describe, test, expect } from "bun:test";
import {
  planTools,
  toolplanSettings,
  manifestTxt,
  formatToolPlanReport,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  feed_mm_s: null,
  finish_allowance_mm: 0.5,
  finish_corners: true,
  max_corner_radius_mm: null,
  max_plans: 3,
  plunge_mm_s: null,
  spindle_rpm: 20000,
  standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625],
  standard_endmills_mm: [1, 0.8, 0.5],
  stepdown_mm: 3,
  stepover_pct: 40,
  tool_change_seconds: 300,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const SETTINGS = toolplanSettings(CFG);

// The part is 60 mm on its smallest side, so the tool-size cap
// (max(60/6, 6.35) = 10 mm) never binds — the only thing that can
// refuse a layer here is the geometry (no standard tool fits).
const PART_MIN_DIM = 60;

function layer(
  name: string,
  operation: PlanInputLayer["operation"],
  cut: number,
  minWidth: number,
  area: number,
  perim: number,
): PlanInputLayer {
  return {
    layer: name,
    operation,
    part: "P01",
    start_depth: 0,
    cut_depth: cut,
    floor_z: 5 - cut,
    est: { perimeter_mm: perim, area_mm2: area, depth_mm: cut, min_width_mm: minWidth },
  };
}

// The V3 corpus shapes: a cuttable pocket, the Case's 0.40 mm pocket
// (cuts via B24 overcut — the control), the collet's 0.28 mm pocket
// (no standard tool fits: EM0.50 needs (0.50-0.28)/2 = 0.11 mm/side
// overcut against a 0.25*0.28 = 0.07 mm/side limit), and the outer
// profile.
const LAYERS: PlanInputLayer[] = [
  layer("POCKET_D2.00", "pocket", 2, 10, 200, 60),
  layer("POCKET_D0.40", "pocket", 1.5, 0.4, 8, 40.8),
  layer("POCKET_D0.28", "pocket", 1.5, 0.28, 5.6, 40.56),
  layer("PROFILE_THRU", "profile", 5, 40, 2400, 200),
];

describe("B3: a pocket no tool fits must not kill the whole plan", () => {
  test("the 0.28 mm pocket is skipped, the cuttable layers are planned", () => {
    const { plans, error } = planTools(LAYERS, SETTINGS, PART_MIN_DIM);
    expect(error).toBeNull();
    expect(plans.length).toBeGreaterThan(0);
    const a = plans[0]!;
    // Plan A covers exactly the cuttable layers.
    expect(a.layers.map((l) => l.layer).sort()).toEqual(
      ["POCKET_D0.40", "POCKET_D2.00", "PROFILE_THRU"].sort(),
    );
    // The 0.40 mm pocket is planned, not skipped: the only tool that
    // fits it is EM0.50, at 0.05 mm/side overcut (the Case rescue).
    const d040 = a.layers.find((l) => l.layer === "POCKET_D0.40")!;
    expect(d040.tool_id).toBe("EM0.50");
    expect(d040.overcut_mm_per_side).toBeCloseTo(0.05, 9);
    // The skip is flagged by name, with the numbers, in the manifest
    // — the record the user and the gadget read.
    const txt = manifestTxt(a, LAYERS, "b3.dxf", SETTINGS);
    expect(txt).toContain("; skipped: POCKET_D0.28 — no_tool_fits:");
    expect(txt).toContain("# skipped: POCKET_D0.28|no_tool_fits|");
    expect(txt).toContain("0.28 mm wide");
    expect(txt).toContain("0.110 mm/side overcut");
    expect(txt).toContain("0.070 mm/side limit");
    expect(txt).toContain("EM0.50");
    // The skipped layer gets no pipe line (the gadget cannot cut
    // it); the planned 0.40 mm pocket is not flagged skipped.
    expect(txt).not.toMatch(/^POCKET_D0\.28\|/m);
    expect(txt).not.toContain("# skipped: POCKET_D0.40");
    // Every plan carries the same skip (it is a property of the
    // layers, not the candidate — V3's rule).
    for (const p of plans) {
      expect(manifestTxt(p, LAYERS, "b3.dxf", SETTINGS)).toContain(
        "# skipped: POCKET_D0.28|no_tool_fits|",
      );
    }
    // The report names the skip too.
    const report = formatToolPlanReport({ plans, error }).join("\n");
    expect(report).toContain("POCKET_D0.28");
    expect(report).toContain("skipped");
  });

  test("control: the same layers minus the 0.28 pocket plan on both trees", () => {
    const cuttable = LAYERS.filter((l) => l.layer !== "POCKET_D0.28");
    const { plans, error } = planTools(cuttable, SETTINGS, PART_MIN_DIM);
    expect(error).toBeNull();
    expect(plans.length).toBeGreaterThan(0);
    const txt = manifestTxt(plans[0]!, cuttable, "b3.dxf", SETTINGS);
    expect(txt).not.toContain("# skipped:");
    expect(txt).not.toContain("; skipped:");
  });

  test("nothing cuttable still refuses loudly (no vacuous plan)", () => {
    // A job with no cuttable layer at all has no plan to cover — it
    // fails with the skipped layer named as the cause, exactly as
    // an all-uncuttable job fails today. The fix is partial plans,
    // not empty ones.
    const { plans, error } = planTools(
      LAYERS.filter((l) => l.layer === "POCKET_D0.28"),
      SETTINGS,
      PART_MIN_DIM,
    );
    expect(plans).toEqual([]);
    expect(error).not.toBeNull();
    expect(error!).toContain("POCKET_D0.28");
  });

  test("the no-plan error never blames a skipped pocket", () => {
    // A through-cut slot no tool fits (profiles are never skipped)
    // plus the skipped 0.28 mm pocket: the failure is the slot's,
    // and the error must say so — a skipped pocket is never the
    // cause of a still-empty candidate list (V3's rule).
    const layers: PlanInputLayer[] = [
      layer("POCKET_D0.28", "pocket", 1.5, 0.28, 5.6, 40.56),
      layer("P01__THROUGH_CUT", "profile", 5, 0.2, 4, 40.4),
    ];
    const { plans, error } = planTools(layers, SETTINGS, PART_MIN_DIM);
    expect(plans).toEqual([]);
    expect(error).not.toBeNull();
    expect(error!).toContain("THROUGH_CUT");
    expect(error!).not.toContain("POCKET_D0.28");
  });
});
