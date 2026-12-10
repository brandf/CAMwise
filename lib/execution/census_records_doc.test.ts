// Census-era records carry their qualification in-file
// (censusdiv §4.2, v426censusrecords).
//
// censusdiv qualified the holeAt doc in sim_validate.ts:
// census counted 2789.07 is the hole-slug subset, never
// validator counted (census-era validator extra_kerf_void
// 4750.24, current 6853.23 at census pitches; current
// hole-slug counted 2829.05). But the census-era record
// files themselves still read unqualified on base a0f3ee6:
// slug_census.test.ts claims every counted slug mm3
// surfaces as validator extra and pins machined counted
// 92.82 == extra 92.82 (validator extra was 481.89
// already at census: slug 92.82 + pocket wedges 389.07);
// slug_clearprice.test.ts prices capture as 2443.27 of
// 2789.07 (87.6%) with no subset/current denominator;
// slug_zeroresidue.test.ts names the census rule and the
// excuseasym move but not the subset-vs-validator totals.
// A reader of any one file must not need holeAt to know
// which counted its figures are. This pin requires the
// dated qualification in each file, with the census pins
// themselves unchanged (qualify, do not re-pin).
//
// Run: bun test lib/execution/census_records_doc.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (name: string) =>
  readFileSync(join(import.meta.dir, name), "utf8");

const MARKER =
  "Record qualification (v426censusrecords, censusdiv §4.2, Dec 10, 2026)";

describe("census-era records qualified as hole-slug subset", () => {
  test("each record file carries the dated qualification", () => {
    for (const name of [
      "slug_census.test.ts",
      "slug_clearprice.test.ts",
      "slug_zeroresidue.test.ts",
    ]) {
      const src = read(name);
      // Boolean asserts: a string assert dumps the source.
      expect(src.includes(MARKER), name).toBe(true);
      expect(src.includes("hole-slug subset, never validator"), name)
        .toBe(true);
      expect(src.includes("4750.24"), name).toBe(true);
      expect(src.includes("6853.23"), name).toBe(true);
      expect(src.includes("2829.05"), name).toBe(true);
    }
  });

  test("slug_census supersedes the machined identity row", () => {
    const src = read("slug_census.test.ts");
    expect(src.includes("481.89")).toBe(true);
    expect(src.includes("machined row never held")).toBe(true);
    // Census pin itself unchanged.
    expect(src.includes("toBeCloseTo(2789.07, 2)")).toBe(true);
  });

  test("clearprice capture denominator qualified, current named", () => {
    const src = read("slug_clearprice.test.ts");
    expect(src.includes("per-component census")).toBe(true);
    expect(src.includes("87.2%")).toBe(true);
    expect(src.includes("toBeCloseTo(2443.27, 2)")).toBe(true);
  });

  test("zeroresidue zero classes stay census-rule, totals named", () => {
    const src = read("slug_zeroresidue.test.ts");
    expect(src.includes("372.47")).toBe(true);
    expect(src.includes("toBeCloseTo(2789.071, 2)")).toBe(true);
  });
});
