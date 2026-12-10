// Kerfextra record figure 642.123 qualification
// (censusdiv §4.3, v426kerfrecord). Doc-pin + chain
// arithmetic only — no production change, no pin moved.
//
// Adjudication (battery_v426kerfrecord_2026-12-10.log
// §0, base a0f3ee6): the kerfAt decision record in
// sim_validate.ts still presents "post-fix P01 extra
// 642.123" unqualified. That figure is the kerfextra
// BRANCH measurement, pre-kookgouge (kerfextra base
// 0126a8d, Plan A 159.1 min); kerfextra merged onto a
// tree already carrying kookgouge (f6fe3db), so the
// merged-tree current (census recipe, pitch 0.1) is
// 3551.696 — re-measured fresh with a0f3ee6 code on
// the census-recipe job (Plan A 155.5 min, P01
// 3551.696, P02 33.346, P03 327.81, oopsie 0;
// toolpaths/sim_validate unchanged c15522e..a0f3ee6).
// The holeAt record below it was qualified
// by v426censusdiv; the kerfAt copy was not (whole-tree
// grep: 642.123 occurs only in those two records).
//
// v426kookgougefix is verifier-READY but UNMERGED at
// this writing (tip a475337, not an ancestor of base;
// inflight gate = stacked cohort harness) and measures
// P01 back at 642.123. The qualification must therefore
// be conditional, not a flat "superseded": 3551.696 is
// current until that merge, 642.123 becomes current
// again if/when it lands, and the 3551.696-current
// figures then need a dated re-qualification. This
// slice does not assume the merge and does not
// duplicate the kookgougefix line.
//
// Run: bun test lib/execution/kerf_record.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const REPO = new URL("../../", import.meta.url).pathname;
// Whitespace-normalize so figures wrapped across doc
// lines assert whole (stages_doc_replan_pin pattern).
const simValidate = readFileSync(
  join(REPO, "lib/execution/sim_validate.ts"),
  "utf8",
)
  .replace(/^\s*\*\s?/gm, " ")
  .replace(/\s+/g, " ");

describe("kerfAt 642.123 record qualification (censusdiv §4.3)", () => {
  test("prior kerfextra record stands verbatim", () => {
    expect(simValidate).toContain(
      "post-fix P01 extra 642.123, all D18.80",
    );
  });

  test("kerfAt record qualifies 642.123 as branch history, 3551.696 current", () => {
    expect(simValidate).toContain(
      "Record qualification (v426kerfrecord, censusdiv §4.3",
    );
    expect(simValidate).toContain(
      "642.123 above is the kerfextra BRANCH figure",
    );
    expect(simValidate).toContain("never the merged-tree current");
    expect(simValidate).toContain("3551.696, not 642.123");
    expect(simValidate).toContain("branch-measured -848.976");
  });

  test("qualification is conditional on the unmerged kookgougefix", () => {
    expect(simValidate).toContain(
      "v426kookgougefix (READY, unmerged at this writing; not assumed here)",
    );
    expect(simValidate).toContain("642.123 becomes current again");
    expect(simValidate).toContain(
      "until then 3551.696 is current and 642.123 is branch history",
    );
  });

  test("P01 chain arithmetic: census -> kookgouge -> kerfextra merged -> fix", () => {
    // Census-era counted, pitch 0.1 (census_divergence).
    expect(1491.099 + 2535.041).toBeCloseTo(4026.14, 2); // kookgouge
    expect(4026.14 - 474.444).toBeCloseTo(3551.696, 2); // kerfextra merged
    // Branch-measured kerfextra delta, pre-kookgouge.
    expect(1491.099 - 642.123).toBeCloseTo(848.976, 2);
    // Kookgougefix restoration (its battery §2): the
    // kookgouge loss plus the kerfextra interaction.
    expect(3551.696 - 642.123).toBeCloseTo(2909.573, 2);
    expect(2535.041 + 374.532).toBeCloseTo(2909.573, 2);
  });
});
