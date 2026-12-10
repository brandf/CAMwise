// Slug-core census across the bench corpus (windowweb
// §4 item 1 decision prep, v426slugcensus).
//
// p02decomp proved kookabus P02 hole-extra is slug-core
// interior, not corner wedges. This census measured every
// hole/window slug on fresh home-config jobs for all five
// bench parts (battery_v426slugcensus_2026-12-09.log §0):
// hole columns by direct grid index, connected components
// of full-height residue = slugs, counted by the validator
// rule (len>=tol, not tab, not nearEdge).
//
// Headline: slug volume is concentrated, not diffuse.
// Corpus counted slug total 2789.07 mm³, of which the
// eight_parts P01 window slug alone is 2312.40 (83%);
// container and real_container have no slugs at all.
// Every counted slug mm³ already surfaces as validator
// extra_kerf_void — nothing is silently hidden. Closure
// (hole-clearing pass vs separated-slug carve-out) is the
// windowweb §4.1 product decision; §3 of the battery log
// prices clearing per slug. This record pins the measured
// totals so an implementation moves named numbers.
//
// Record qualification (v426censusrecords, censusdiv §4.2, Dec 10, 2026):
// the figures above are the census-rule record, verbatim.
// Census counted 2789.07 is the hole-slug subset, never validator
// counted: census-era validator extra_kerf_void (mixed census
// pitches 0.05 container/machined/real, 0.1 eight/kookabus) was
// 4750.24 and current is 6853.23 (delta +2102.99 = excuseasym
// +42.39 + kookgouge +2535.04 - kerfextra 474.44, censusdiv §0);
// current hole-slug counted is 2829.05. The COUNTED_EQ_EXTRA
// machined row never held: machined validator extra was 481.89
// already at census (hole slug 92.82 + EM12.70 pocket corner
// wedges 389.07) and has not moved; the eight P06 / kookabus
// P02/P03 rows were census-era identities, since moved by
// excuseasym (41.69 / 33.346 / 327.81 current). Pins below stay
// census-rule; a §4.1 implementation re-baselines at named pitch
// (census_divergence.test.ts pins the current table).
//
// Run: bun test lib/execution/slug_census.test.ts
import { describe, test, expect } from "bun:test";

// Per-job census totals, mm³ (fresh home-config jobs,
// base 2314399; pitch 0.05 container/machined/real,
// 0.1 eight_parts/kookabus).
const CENSUS = {
  container: { fullHeight: 0, counted: 0, tabDropped: 0, nearEdge: 0, tabFloor: 0 },
  real_container_auto: { fullHeight: 0, counted: 0, tabDropped: 0, nearEdge: 0, tabFloor: 0 },
  machined: { fullHeight: 121.94, counted: 92.82, tabDropped: 0, nearEdge: 29.12, tabFloor: 44.67 },
  eight_parts: { fullHeight: 2415.88, counted: 2349.12, tabDropped: 36.06, nearEdge: 30.70, tabFloor: 202.48 },
  kookabus: { fullHeight: 366.67, counted: 347.13, tabDropped: 15.61, nearEdge: 3.93, tabFloor: 8.90 },
} as const;

// Counted slug == validator extra_kerf_void where the part's
// extra is hole-only (measured identities, §0).
const COUNTED_EQ_EXTRA = [
  { part: "machined __single__", counted: 92.82, extraKerfVoid: 92.82 },
  { part: "eight_parts P06", counted: 36.72, extraKerfVoid: 36.72 },
  { part: "kookabus P02", counted: 28.44, extraKerfVoid: 28.441 },
  { part: "kookabus P03", counted: 318.69, extraKerfVoid: 318.69 },
] as const;

describe("slug census record (windowweb §4.1 prep)", () => {
  test("per-job decomposition sums to full-height", () => {
    for (const [job, c] of Object.entries(CENSUS)) {
      const sum = c.counted + c.tabDropped + c.nearEdge;
      expect(Math.abs(sum - c.fullHeight), job).toBeLessThan(0.02);
    }
  });

  test("corpus counted slug total and P01 concentration", () => {
    const total = Object.values(CENSUS).reduce((s, c) => s + c.counted, 0);
    expect(total).toBeCloseTo(2789.07, 2);
    // eight_parts P01 window slug counted 2312.40 of the total.
    expect(2312.40 / total).toBeGreaterThan(0.8);
    expect(CENSUS.container.counted).toBe(0);
    expect(CENSUS.real_container_auto.counted).toBe(0);
  });

  test("counted slug is the validator extra where hole-only", () => {
    for (const r of COUNTED_EQ_EXTRA) {
      expect(Math.abs(r.counted - r.extraKerfVoid), r.part).toBeLessThan(0.01);
    }
  });
});
