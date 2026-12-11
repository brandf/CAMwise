// census_divergence pins carry their dated qualification
// in-file (kookgougefix §4.3, v426censusdivpinqualify).
//
// census_divergence.test.ts characterization pins stand as
// dated records: kookabus P01 current 3551.696 and corpus
// current total 6853.23 were current at censusdiv, before
// kookgougefix merged (stack21, in base 919b377). The
// ledge-safe filled chord restored the divider-strip
// clearing, so current P01 counted is now 642.123
// (3551.696 - 2909.573; 2909.573 = kookgouge 2535.041 +
// kerfextra interaction 374.532) and the corpus current
// total is now 3943.66. The file itself still reads
// 3551.696/6853.23 as unqualified "current" on base —
// a reader must not need the kookgougefix battery log to
// know which era its "current" column is. This pin
// requires the dated qualification chain in-file, with
// the characterization pins themselves unchanged in
// meaning (qualify, do not silently rewrite).
//
// Run: bun test lib/execution/census_divpin_doc.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = readFileSync(
  join(import.meta.dir, "census_divergence.test.ts"),
  "utf8",
);

describe("census_divergence pins qualified post-kookgougefix", () => {
  test("dated qualification chain present in-file", () => {
    // Boolean asserts: a string assert dumps the source.
    expect(
      src.includes(
        "Record qualification (v426censusdivpinqualify, " +
          "kookgougefix §4.3, Dec 10, 2026)",
      ),
    ).toBe(true);
    expect(src.includes("3551.696 was current at censusdiv")).toBe(true);
    expect(src.includes("642.123")).toBe(true);
    expect(src.includes("2909.573")).toBe(true);
    expect(src.includes("374.532")).toBe(true);
    expect(src.includes("3943.66")).toBe(true);
  });

  test("characterization pins unchanged in meaning", () => {
    expect(src.includes('part: "kookabus P01"')).toBe(true);
    expect(src.includes("current: 642.123")).toBe(true); // kerfrecord re-qualified pins
    expect(src.includes("toBeCloseTo(3943.66, 2)")).toBe(true);
    expect(src.includes("toBeCloseTo(4750.24, 2)")).toBe(true);
    expect(src.includes("toBeCloseTo(2789.07, 2)")).toBe(true);
  });

  test("post-kookgougefix chain arithmetic pinned", () => {
    // P01: censusdiv-era current minus kookgougefix delta.
    expect(3551.696 - 2909.573).toBeCloseTo(642.123, 3);
    // Delta decomposes: kookgouge loss restored + kerfextra
    // interaction (kookgougefix battery §2).
    expect(2535.041 + 374.532).toBeCloseTo(2909.573, 3);
    // Corpus current total moves by the same P01 delta;
    // no other row moved (P02/P03 re-measured unchanged).
    expect(6853.23 - 2909.573).toBeCloseTo(3943.66, 2);
    // Full chain census -> now decomposes exactly.
    expect(42.394 + 2535.041 - 474.444 - 2909.573)
      .toBeCloseTo(3943.657 - 4750.24, 2);
  });
});
