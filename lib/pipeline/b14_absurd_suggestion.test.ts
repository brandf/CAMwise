// B14 (V4.25 corpus-b14): the suggested material is printed as a
// straight suggestion even when absurd. Bartop report.md line 3:
// `Material: none given — suggested 6520 x 520 x 277 mm` (fresh V4
// plan, §0; stored V3 report says 6510 x 520 x 277) — 6520 mm
// against a 1222.4 mm bed, 277 mm thick, with no warning anywhere.
// Acceptance: when the suggestion exceeds the bed or a sane
// thickness, the report says so and points at the multi-sheet split.
//
// The warning (pinned here, implemented in M2): one line appended
// immediately after the Material line, naming each violation and
// ending with the split pointer (B9's remedy tail):
//   WARNING: the suggested material is not a sheet you can buy —
//   {reasons}; split the job across multiple sheets, or plan with
//   a fitting --material.
// Reasons: `{x} x {y} mm exceeds the bed {bedW} x {bedD} mm` and/or
// `{t} mm is thicker than sane sheet stock (50 mm)`.
//
// M1 uses existing APIs only (buildReport + classifyStep, no bed
// parameter yet), so it loads and REDs on the base tree: the
// thickness leg fires with bed unknown, the bed leg is added in M2
// with its own tests. The sane cases are guards — they pass on base
// and must keep passing (the report line stays byte-identical
// when the suggestion is sane).
//
// Run: bun test lib/pipeline/b14_absurd_suggestion.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { readFileSync, rmSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ResolvedConfig } from "../model/config.ts";
import { buildReport } from "./multipart.ts";
import { classifyStep } from "./classify.ts";

const REPO = new URL("../../", import.meta.url).pathname;
const TMP = "/tmp/b14-absurd-suggestion-test";
const BARTOP_P07 = "/home/hatch/workspace/camwise-corpus/jobs/b2six-bartop/parts/P07_P07.step";

// The parity runner's default config (classify.test.ts): no
// material, tol 0.01, no min-tool, no --only. No bed rides in it
// (ResolvedConfig carries none), so these tests exercise the
// thickness leg only; the bed leg is covered in M2.
const CONFIG: ResolvedConfig = {
  clamp_margin_mm: 15,
  material: null,
  grain_direction: null,
  cut_direction: null,
  min_tool_mm: 0,
  only: null,
  orientation_penalties: {
    flip: 0,
    hole_not_from_top: 0,
    no_plan: 0,
    pocket_not_from_top: 0,
    post_cnc_3d: 0,
    post_decision_needed: 0,
    post_drill_press: 0,
    post_hand_router: 0,
    post_router_table: 0,
  },
  orientation_tie_minutes: 0,
  pin_clearance_mm: 3,
  pin_diameter_mm: 6,
  tol_mm: 0.01,
  toolplan: {
    feed_mm_s: null,
    finish_allowance_mm: 0,
    finish_corners: false,
    max_corner_radius_mm: null,
    max_plans: 3,
    plunge_mm_s: null,
    spindle_rpm: 18000,
    standard_endmills_in: [],
    standard_endmills_mm: [],
  },
  web_min_mm: 5,
  z_zero: "top",
  z_zero_source: "default",
  max_drill_mm: 20.0,
  post_method_overrides: {},
};

let kernel: Kernel;

beforeAll(async () => {
  kernel = await createKernel();
}, 180000);

afterAll(() => {
  kernel[Symbol.dispose]();
});

/** Minimal buildReport args: no material, no placements, no parts,
 * no tool plan — only the Material line and the warning under test. */
function bartopReport(suggested: { x: number; y: number; thickness: number }): string {
  return buildReport({
    stem: "input",
    material: null,
    usable: null,
    margin: 15,
    suggestedMaterial: suggested,
    placements: null,
    gap: 10,
    webMin: 5,
    profileToolSource: null,
    profileDias: {},
    prepared: [],
    spacingCheck: null,
    twoSided: false,
    regPins: [],
    pinNote: null,
    partsOut: [],
    toolPlan: { plans: [], error: null },
    combinedFlags: [],
  });
}

describe("B14 absurd suggested material", () => {
  test("multi-part report: Bartop suggestion names the absurd thickness + the split", () => {
    const report = bartopReport({ x: 6520, y: 520, thickness: 277 });
    // The suggestion itself is still printed, unchanged.
    expect(report).toContain("Material: none given — suggested 6520 x 520 x 277 mm");
    // ...but it no longer passes as a straight suggestion.
    expect(report).toContain("WARNING: the suggested material is not a sheet you can buy");
    expect(report).toContain("277 mm is thicker than sane sheet stock (50 mm)");
    expect(report).toContain("split the job across multiple sheets");
  });

  test("multi-part report: a sane suggestion carries no warning", () => {
    const report = bartopReport({ x: 520, y: 430, thickness: 20 });
    expect(report).toContain("Material: none given — suggested 520 x 430 x 20 mm");
    expect(report).not.toContain("WARNING");
  });

  test(
    "single-part report: Bartop P07 (277 mm tall) names the absurd thickness + the split",
    async () => {
      const dir = join(TMP, "p07");
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      await classifyStep(kernel, BARTOP_P07, CONFIG, jobDirFromPath(dir));
      const report = readFileSync(join(dir, "parts", "P07_P07", "report.md"), "utf8");
      expect(report).toContain("Material: none given — suggested");
      expect(report).toContain("277 mm");
      expect(report).toContain("WARNING: the suggested material is not a sheet you can buy");
      expect(report).toContain("277 mm is thicker than sane sheet stock (50 mm)");
      expect(report).toContain("split the job across multiple sheets");
    },
    180000,
  );

  test(
    "single-part report: machined (120 x 80 x 15) carries no warning",
    async () => {
      const dir = join(TMP, "machined");
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      await classifyStep(kernel, join(REPO, "test/machined.step"), CONFIG, jobDirFromPath(dir));
      const report = readFileSync(join(dir, "parts", "machined", "report.md"), "utf8");
      expect(report).toContain("Material: none given — suggested 120 x 80 x 15 mm");
      expect(report).not.toContain("WARNING");
    },
    180000,
  );
});
