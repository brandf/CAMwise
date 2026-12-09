// Doc-refresh pin (v426commentfix): two estimator comments
// carried stale figures. kept_cap's D33.00 decomposition
// must price cut min(276.83, 193.93) = 193.93 — mrrT is
// 42*33.483/(8*0.635) = 276.83 and the post-ramp full ring
// sum is 193.928158864 (admission_gap decomposition), not
// the pre-ramp 193.83 that summed to the superseded pin.
// toolplan's D1.50 tail comment must say ring 0 is longer
// by shrink x 0.67: the wall offset moves by the 0.66
// overcut plus the 0.01 centreline nudge (genWallOff
// 3.175-0.66-0.01 = 2.505; tail delta 6.431*0.67/30, the
// island_branch decomposition). The 0.66 mm/side overcut
// itself (and its test name) is correct and stays.
//
// Run: bun test lib/pipeline/estimator_comment_figures.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const REPO = new URL("../../", import.meta.url).pathname;
// Whitespace-normalize and strip comment markers, so a phrase
// wrapped across comment lines asserts whole instead of
// passing vacuously (profile_doc_refresh pattern).
const read = (rel: string): string =>
  readFileSync(join(REPO, rel), "utf8")
    .replace(/\s+/g, " ")
    .replace(/ (?:\/\/|\*) /g, " ");

describe("estimator comment figures: no stale mrrT / shrink delta", () => {
  test("kept_cap D33.00 decomposition prices the current cut", () => {
    const kept = read("lib/pipeline/kept_cap.test.ts");
    expect(kept).not.toContain("min(273.94, 193.83)");
    expect(kept).toContain("min(276.83, 193.93) = 193.93");
  });

  test("toolplan D1.50 tail delta includes the centreline nudge", () => {
    const toolplan = read("lib/pipeline/toolplan.test.ts");
    expect(toolplan).not.toContain("longer by shrink x 0.66");
    expect(toolplan).toContain(
      "longer by shrink x 0.67 (the 0.66 overcut + 0.01 centreline nudge)",
    );
    // The overcut itself is 0.66 mm/side — not stale.
    expect(toolplan).toContain(
      "step pocket overcuts with the 1/4 in tool (0.66 mm/side)",
    );
  });
});
