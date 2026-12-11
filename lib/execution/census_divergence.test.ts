// Census counted records vs current validator counted
// (nearedgemm residual 4, v426censusdiv). Characterization
// pins only — no production change, no pin moved.
//
// Adjudication (battery_v426censusdiv_2026-12-10.log §0,
// fresh home-config jobs, census invocations/pitches,
// validateStock variants + cross-era archive trees):
// census counted 2789.07 was never validator counted —
// it is the hole-slug subset (census rule). Census-era
// validator counted (extra_kerf_void) was 4750.24,
// current 3943.66, delta -806.58 = excuseasym +42.39
// + kookgouge +2535.04 - kerfextra 474.44 (merged-tree
// value; branch-measured -848.98 was pre-kookgouge)
// - kookgougefix 2909.573 (landed stack21 d6c3b45;
// Dec 10, 2026 re-qualification, kerfrecord §5.1;
// pre-fix current was 6853.23, delta +2102.99).
// No other merged slice moved counted (machined
// toolpaths identical census-base -> HEAD, kookabus
// identical kerfextra-merge -> HEAD, eight old-blanket
// tab rule reproduces census validator values exact;
// finishtabs/roughfinish cannot reach these jobs —
// every plan layer allowance 0).
//
// - machined 481.89 did not move: census-base code on
//   the census-base job already reads 481.89 = hole
//   slug 92.82 (census) + EM12.70 pocket corner wedges
//   389.07 (D3 90.33 + D5 178.30 + D9 120.44). The
//   census "counted == validator extra" claim was
//   wrong for machined; excuseasym moved it by 0.
// - eight P01 +23.399, P06 +4.97, kookabus P02 +4.905,
//   P03 +9.12: excuseasym band-bounded tab excuse
//   (intended; old-blanket replication = census exact
//   on every one). Wedge parts unmoved.
// - kookabus P01 1491.099 -> 4026.14 at kookgouge
//   (filled open runs flatten backward; the removed
//   chord was clearing D18.80 filled-slot divider
//   strips inside the pocket void, not only gouging
//   the D0.60 ledge — clearing loss unmeasured at
//   merge, defect candidate named in the holeAt
//   record) -> 3551.696 after kerfextra (D13.80 strip
//   gone, fix stands) -> 642.123 after kookgougefix
//   (ledge-safe chord restored, stack21; re-measured
//   fresh Dec 10, 2026). All of it POCKET_D18.80 void,
//   full-depth divider strips + EM9.53 corner wedges;
//   pocket class, not hole slug.
//
// §4.1 shape: current hole-slug counted 2829.05,
// hybrid (per-loop) captures 2467.90 = 87.2% vs census
// 87.6% — moved ~0.3 points, under the 5-point
// re-price trigger; clear-all 719.54 s / hybrid
// 19.78 s prices stand (slug areas unchanged).
//
// Record qualification (v426censusdivpinqualify, kookgougefix §4.3, Dec 10, 2026):
// the pins above stand as dated records, unchanged in
// meaning — 3551.696 was current at censusdiv, and the
// "current" column/total
// 6853.23 are that era's figures, not today's. Since
// then kookgougefix merged (stack21, base 919b377): the
// ledge-safe filled chord flattens forward again, clearing
// the D18.80 divider strips, so kookabus P01 counted is
// now 642.123 (3551.696 - 2909.573, where 2909.573 =
// kookgouge 2535.041 restored + kerfextra interaction
// 374.532; 642.123 is the kerfextra-era figure restored)
// and the corpus current total is now 3943.66
// (6853.23 - 2909.573; full chain census -> now:
// 4750.24 + 42.394 + 2535.041 - 474.444 - 2909.573).
// Fresh-measured on base 919b377 (kookabus home-config
// job copy, toolpaths regenerated with current code,
// census probe pitch 0.1): P01 extra_kerf_void 642.123
// oopsie 0, P02 33.346 / P03 327.81 unchanged — no other
// row moved. The divider-strip decomposition above
// (3009.50 strips + 542.20 remainder) is likewise the
// censusdiv-era record. A future counted move re-dates
// this block; it does not silently rewrite the pins.
//
// Run: bun test lib/execution/census_divergence.test.ts
import { describe, test, expect } from "bun:test";

// Per part, mm3 at census pitch (0.05 container/
// machined/real, 0.1 eight/kookabus): census slug
// counted, census-era validator extra_kerf_void,
// current validator extra_kerf_void, excuseasym share
// of the delta (old-blanket replication measured).
const ROWS: { part: string; slug: number; censusVal: number; current: number; excuse: number }[] = [
  { part: "container P01/P02", slug: 0, censusVal: 0, current: 0, excuse: 0 },
  { part: "real P01/P02", slug: 0, censusVal: 0, current: 0, excuse: 0 },
  { part: "machined __single__", slug: 92.82, censusVal: 481.89, current: 481.89, excuse: 0 },
  { part: "eight P01", slug: 2312.40, censusVal: 2312.998, current: 2336.397, excuse: 23.399 },
  { part: "eight P02", slug: 0, censusVal: 19.55, current: 19.55, excuse: 0 },
  { part: "eight P03", slug: 0, censusVal: 21.2, current: 21.2, excuse: 0 },
  { part: "eight P04", slug: 0, censusVal: 18.45, current: 18.45, excuse: 0 },
  { part: "eight P05/P07", slug: 0, censusVal: 0, current: 0, excuse: 0 },
  { part: "eight P06", slug: 36.72, censusVal: 36.72, current: 41.69, excuse: 4.97 },
  { part: "eight P08", slug: 0, censusVal: 21.2, current: 21.2, excuse: 0 },
  { part: "kookabus P01", slug: 0, censusVal: 1491.099, current: 642.123, excuse: 0 },
  { part: "kookabus P02", slug: 28.441, censusVal: 28.441, current: 33.346, excuse: 4.905 },
  { part: "kookabus P03", slug: 318.69, censusVal: 318.69, current: 327.81, excuse: 9.12 },
];

describe("census divergence characterization (nearedgemm residual 4)", () => {
  test("corpus totals: slug subset vs validator counted, then and now", () => {
    const sum = (k: "slug" | "censusVal" | "current" | "excuse") =>
      ROWS.reduce((a, r) => a + r[k], 0);
    expect(sum("slug")).toBeCloseTo(2789.07, 2);
    expect(sum("censusVal")).toBeCloseTo(4750.24, 2);
    expect(sum("current")).toBeCloseTo(3943.66, 2);
    expect(sum("excuse")).toBeCloseTo(42.39, 2);
    // Delta decomposes exactly: excuseasym + kookgouge
    // - kerfextra - kookgougefix (merged-tree values).
    expect(sum("current") - sum("censusVal")).toBeCloseTo(-806.58, 2);
    expect(42.394 + 2535.041 - 474.444 - 2909.573).toBeCloseTo(-806.582, 2);
  });

  test("machined did not move: slug + pocket wedges, census claim corrected", () => {
    const m = ROWS.find((r) => r.part.startsWith("machined"))!;
    expect(m.current).toBe(m.censusVal);
    // Hole slug 92.82 + EM12.70 pocket wedges 389.07.
    expect(90.33 + 178.30 + 120.44).toBeCloseTo(389.07, 2);
    expect(m.slug + 389.07).toBeCloseTo(m.current, 2);
  });

  test("kookabus P01 chain: census -> kookgouge -> kerfextra -> kookgougefix current", () => {
    expect(1491.099 + 2535.041).toBeCloseTo(4026.14, 2); // kookgouge
    expect(4026.14 - 474.444).toBeCloseTo(3551.696, 2); // kerfextra merged-tree
    expect(3551.696 - 2909.573).toBeCloseTo(642.123, 2); // kookgougefix, current
    // Pre-fix D18.80 decomposition: 4 divider strips +
    // corner wedges/small remainder, all full-depth;
    // the fix clears the strips, leaving 642.123.
    const strips = 774.56 + 774.37 + 730.57 + 730.00;
    expect(strips).toBeCloseTo(3009.50, 2);
    expect(3551.696 - strips).toBeCloseTo(542.20, 1);
  });

  test("excuseasym is the whole delta outside kookabus P01", () => {
    for (const r of ROWS) {
      if (r.part === "kookabus P01") continue;
      expect(r.current - r.censusVal, r.part).toBeCloseTo(r.excuse, 2);
    }
  });

  test("windowweb §4.1 hybrid shape survives on current slug volumes", () => {
    // Current hole-slug counted: machined 92.82 + eight
    // P01 2336.397 + P06 hole share 38.68 (41.69 - 3.01
    // kerf) + kook P02 33.346 + P03 327.81.
    const holeNow = 92.82 + 2336.397 + 38.68 + 33.346 + 327.81;
    expect(holeNow).toBeCloseTo(2829.05, 2);
    const hybridNow = 92.82 + 2336.397 + 38.68; // EM6.35 jobs
    const captureNow = hybridNow / holeNow;
    expect(captureNow).toBeGreaterThan(0.87);
    expect(captureNow).toBeLessThan(0.875);
    // Census per-loop capture 2441.96/2789.07; moved
    // well under the 5-point re-price trigger.
    expect(Math.abs(captureNow - 2441.96 / 2789.07)).toBeLessThan(0.05);
    // Prices stand: hybrid 19.78 s is ~2-3% of
    // clear-all 719.54 s (zeroresidue integrated).
    expect(19.78 / 719.54).toBeGreaterThan(0.02);
    expect(19.78 / 719.54).toBeLessThan(0.03);
  });
});
