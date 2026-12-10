// v426guideswording: guides force formula/note wording says
// "effective stepdown" (guidesbullforce §4.5 residual). The
// force model's axial term is the effective stepdown —
// max(stepdown, corner radius) for a bull-nose pocket/profile,
// otherwise the recorded stepdown — so the user-facing formula
// and FORCE_MODEL_NOTE must say so, with no numeric change.
// Wording-only slice: worst/per-layer forces on the fixture
// stay byte-identical (2.58 N, [0.29,1.03,1.03,1.03,2.58,2.58]).
//
// Run: bun test lib/pipeline/guides_wording.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Job } from "../model/job.ts";
import type { ClampsFile, Machine } from "../model/config.ts";
import { computeGuides, FORCE_MODEL_NOTE } from "./guides.ts";

const FIXTURE = new URL("./testdata/guides-fixture/", import.meta.url).pathname;
const load = <T>(n: string): T => JSON.parse(readFileSync(join(FIXTURE, n), "utf-8")) as T;

export const EXPECTED_FORMULA =
  "F = Kc x MRR / v_c; MRR = feed x effective stepdown x radial engagement " +
  "(tool diameter for a profile slot, stepover for a pocket; effective stepdown is " +
  "max(stepdown, corner radius) for a bull-nose pocket/profile, otherwise the recorded " +
  "stepdown); v_c = pi x tool diameter x spindle rpm / 60";

describe("guides force wording: effective stepdown (v426guideswording)", () => {
  test("FORCE_MODEL_NOTE names the effective stepdown", () => {
    expect(FORCE_MODEL_NOTE).toContain("feed / effective stepdown / stepover");
    expect(FORCE_MODEL_NOTE).toContain(
      "effective stepdown is max(stepdown, corner radius) for a bull-nose pocket/profile, " +
        "otherwise the recorded stepdown",
    );
    expect(FORCE_MODEL_NOTE).not.toContain("feed / stepdown / stepover");
  });

  test("fixture formula wording + numerics unchanged", () => {
    const job = load<Job>("job.json");
    const wh = computeGuides(
      job,
      readFileSync(join(FIXTURE, "real_container.dxf"), "utf-8"),
      load<Machine>("machine.json"),
      load<ClampsFile>("clamps.json"),
    );
    expect(wh.force_model.formula).toBe(EXPECTED_FORMULA);
    expect(wh.force_model.note).toBe(FORCE_MODEL_NOTE);
    // No numeric change from a wording slice.
    expect(wh.force_model.worst_force_n).toBe(2.58);
    expect(wh.force_model.per_layer.map((p) => p.force_n)).toEqual([
      0.29, 1.03, 1.03, 1.03, 2.58, 2.58,
    ]);
  });

  test("hostile: stored old wording in job.workholding does not leak into recompute", () => {
    const job = load<Job>("job.json");
    // Fixture stored workholding carries the pre-slice wording;
    // a recompute must emit the new wording regardless.
    expect(job.workholding!.force_model.formula).toContain("feed x stepdown x");
    const wh = computeGuides(
      job,
      readFileSync(join(FIXTURE, "real_container.dxf"), "utf-8"),
      load<Machine>("machine.json"),
      load<ClampsFile>("clamps.json"),
    );
    expect(wh.force_model.formula).not.toContain("feed x stepdown x");
    expect(wh.force_model.note).not.toContain("feed / stepdown / stepover");
  });
});
