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
// v426kookgougefix was verifier-READY but UNMERGED at
// that writing (tip a475337, not an ancestor of base)
// and measured P01 back at 642.123, so the qualification
// was conditional: 3551.696 current until that merge,
// 642.123 current again if/when it lands, dated
// re-qualification owed then. Fix round (Dec 10, 2026,
// verifier §5 NOT READY — condition triggered):
// kookgougefix landed in stack21 (d6c3b45, stack tip
// 919b377 on v4); branch rebased onto 919b377 and
// re-measured fresh (toolpaths regenerated with
// current code on the census-recipe job, pitch 0.1):
// P01 642.123, P02 33.346, P03 327.81, oopsie 0.
// 642.123 is current again; 3551.696 superseded;
// kerfAt/holeAt records + census_divergence pins
// re-qualified dated, prior records verbatim.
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

  test("kerfAt record qualifies 642.123 as branch history, 3551.696 was current pre-fix", () => {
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

  test("re-qualification: kookgougefix landed stack21, 642.123 current again", () => {
    // Prior conditional record stands verbatim above the
    // dated re-qualification that supersedes it.
    expect(simValidate).toContain(
      "v426kookgougefix (READY, unmerged at this writing; not assumed here)",
    );
    expect(simValidate).toContain(
      "Re-qualification (v426kerfrecord fix round, Dec 10, 2026",
    );
    expect(simValidate).toContain(
      "v426kookgougefix landed in the stack21 cohort (d6c3b45, stack tip 919b377 on v4), so 642.123 is current again",
    );
    expect(simValidate).toContain(
      "3551.696 is the superseded pre-fix merged-tree figure",
    );
    // holeAt carries the same dated re-qualification.
    expect(simValidate).toContain(
      "kookabus P01 counted is 642.123 current again",
    );
    expect(simValidate).toContain(
      "Current validator extra_kerf_void is therefore 3943.66, not 6853.23",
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
