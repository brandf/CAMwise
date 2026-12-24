// v426multipartplan M1 RED: multipart's final plan hand-derives
// (pre-classify profileDias caps + unrounded bbox min-dims +
// fixFacingLayers + planTools) because planJobLayers cannot take
// caller-measured inputs: with no layout it derives caps from a
// pre-plan on the FINAL layers, and its min-dims come from the
// parts' rounded footprint_mm. Multipart's caps legitimately
// differ — side_by_side caps are measured on pre-classify layers
// before packing (they size the packed gaps), and scene layout
// passes NO caps ({}) at all. Adopting planJobLayers as-is would
// change behaviour: on stored kookabus layers the derived caps
// {P01_P01 12.7, P02_P02 12.7, P03_P03 1.5875} price Plan A at
// 5333.3/360, the packed caps {9.525 x3} at 5353.7/360, and
// scene-style {} caps also at 5333.3/360 (battery log §0).
//
// The fix (M2): planJobLayers gains caller-measured overrides
// (opts.profileCaps / opts.partMinDims) used verbatim — an empty
// profileCaps {} means "no caps", never "derive" — and multipart
// adopts the shared core with its pre-classify caps + bbox
// min-dims. Pure refactor: five-job CLI totals must not move.
// (Kookabus totals above are that slice's §0; since moved to
// 5133.9/360 by f6fe3db — v426kookpin adjudication pin below.)
import { describe, test, expect } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import * as toolplan from "./toolplan.ts";

const planJobLayers = toolplan.planJobLayers as unknown as (
  layers: unknown,
  parts: unknown,
  layout: unknown,
  materialThicknessMm: number | null,
  settings: unknown,
  planId?: string,
  opts?: {
    profileCaps?: Record<string, number | null>;
    partMinDims?: Record<string, number>;
  },
) => {
  plans: {
    cutting_seconds: number;
    change_seconds: number;
    tools: { id: string }[];
  }[];
  error: string | null;
  profileCaps: Record<string, number | null>;
};

const BENCH = join(import.meta.dir, "..", "..", "docs-v4", "bench", "runs", "jobs");
function benchJob(name: string): any {
  return JSON.parse(readFileSync(join(BENCH, name, "job.json"), "utf8"));
}
function settings(job: any): unknown {
  return toolplan.toolplanSettings(
    job.config_snapshot.libraries.preferences.contents.toolplan,
  );
}
function totals(r: { plans: { cutting_seconds: number; change_seconds: number }[] }) {
  return [r.plans[0]!.cutting_seconds, r.plans[0]!.change_seconds];
}

// Explicit 30_000 on every leg (v426multiparttimeout,
// drillcliff §4.4): bun's 5 s default flaked the kookabus legs
// at 6.5-11.2 s under fleet load (no assert failure); fresh
// base legs measured 1.24-4.46 s at loadavg ~19-20. Decision
// record + measurements: multipart_timeout_pin.test.ts.
describe("planJobLayers caller-measured overrides (v426multipartplan)", () => {
  test("kookabus: profileCaps override is used verbatim, not derived", () => {
    const job = benchJob("kookabus");
    const packedCaps = { P01_P01: 9.525, P02_P02: 9.525, P03_P03: 9.525 };
    // No layout: without an override the helper derives caps from
    // a pre-plan ({12.7, 12.7, 1.5875}). Multipart's pre-classify
    // caps must win verbatim. Totals re-pinned 5133.9 -> 5363.0
    // stacked (v426kookgougefix + v426tabbedbottom), then
    // 5363.0 -> 5364.5 (v426filledbandchord interval rings:
    // D18.80 EM9.53 +1.44, measured fresh), then 5364.5 ->
    // 5358.1 (v426filledfirstsegphase: D18.80 EM9.53 -6.3
    // first-segment phase excess; EM12.70 variant 5334.0 ->
    // 5331.9, -2.1; measured fresh branch vs base), then
    // 5358.1 -> 5360.3 (cohort G stacked: slotovercut +2.2),
    // then 5360.3 -> 5368.8 (v426d1880clip rectangle ring
    // intercept: only D18.80 EM9.53 moved, 1972.8 -> 1981.3,
    // +8.5; other four jobs identical, measured fresh
    // branch vs base archive).
    const r = planJobLayers(
      structuredClone(job.layers),
      job.parts,
      null,
      null,
      settings(job),
      "",
      { profileCaps: packedCaps },
    );
    expect(r.error).toBeNull();
    expect(r.profileCaps).toEqual(packedCaps);
    expect(totals(r)).toEqual([5383.6, 360]); // v428adaptivedefault +18.9; v428fullpasspinsweep: v428chipthinning feed-up -4.2
  }, 30_000);

  test("kookabus: empty profileCaps {} means scene no-caps, never derive", () => {
    const job = benchJob("kookabus");
    // Layout present (packed caps 9.525) but the caller measured
    // scene-style no caps: {} must reach planTools as-is, not fall
    // back to layout or derivation. Total re-pinned 5133.9 ->
    // 5345.0 stacked, then 5345.0 -> 5334.0
    // (v426filledbandchord: D18.80 EM12.70 -10.97), then
    // 5334.0 -> 5336.2 (v426slotovercut: same three 1.5 mm
    // slot layers +0.9/+0.7/+0.6, measured fresh vs base).
    const r = planJobLayers(
      structuredClone(job.layers),
      job.parts,
      job.layout,
      null,
      settings(job),
      "",
      { profileCaps: {} },
    );
    expect(r.error).toBeNull();
    expect(r.profileCaps).toEqual({});
    expect(totals(r)).toEqual([5342.3, 360]); // v428adaptivedefault +18.9; v428fullpasspinsweep chipthinning -4.2
  }, 30_000);

  test("container: partMinDims override is used verbatim", () => {
    const job = benchJob("container");
    // Multipart's min-dims are unrounded bbox minima, not the
    // rounded footprint_mm the helper derives (100/100 ->
    // 238.0/120). A caller-measured 5 mm min-dim caps the tool
    // set (EM12.70 out, EM6.35 in -> 305.3/120, battery §0).
    const r = planJobLayers(
      structuredClone(job.layers),
      job.parts,
      job.layout,
      null,
      settings(job),
      "",
      { partMinDims: { P01_P01: 5, P02_P02: 100 } },
    );
    expect(r.error).toBeNull();
    expect(totals(r)).toEqual([319.3, 120]); // v428adaptivedefault EM6.35 morph +14.6; v428fullpasspinsweep chipthinning -3.2
  }, 30_000);

  test("no overrides: derivation unchanged (stages.plan path)", () => {
    const job = benchJob("kookabus");
    const r = planJobLayers(
      structuredClone(job.layers),
      job.parts,
      job.layout,
      null,
      settings(job),
      "",
    );
    expect(r.error).toBeNull();
    expect(r.profileCaps).toEqual({
      P01_P01: 9.525,
      P02_P02: 9.525,
      P03_P03: 9.525,
    });
    expect(totals(r)).toEqual([5383.6, 360]); // v428adaptivedefault +18.9; v428fullpasspinsweep: v428chipthinning feed-up -4.2
    expect(totals(r)).toEqual([5383.6, 360]); // v428adaptivedefault +18.9; v428fullpasspinsweep: v428chipthinning feed-up -4.2
  }, 30_000);

  // v426kookpin adjudication (battery log §0): f6fe3db
  // (kookgouge M2) flattened filled open runs backward and
  // dropped the estimator chord term — D18.80 est -219.8,
  // motion -207.7 — so the EM9.53 variant fell 5353.7 ->
  // 5133.9 and the EM12.70 variant 5333.3 -> 5180.2, flipping
  // the ranking. v426kookgougefix restored the ledge-safe
  // chord (the backward flat had also removed the divider
  // clearing pass, +2535.04 mm3 counted residue), so both
  // variants return to their pre-f6fe3db totals and the
  // ranking flips back: EM12.70 wins scene no-caps again.
  // Pin the variant identity so it cannot be misread as a
  // caps regression.
  test("kookabus: caps still differentiate variants (ranking flip, not caps-ignored)", () => {
    const job = benchJob("kookabus");
    const packedCaps = { P01_P01: 9.525, P02_P02: 9.525, P03_P03: 9.525 };
    const packed = planJobLayers(
      structuredClone(job.layers),
      job.parts,
      null,
      null,
      settings(job),
      "",
      { profileCaps: packedCaps },
    );
    // Packed caps exclude EM12.70 from every variant.
    for (const p of packed.plans) {
      expect(p.tools.map((t) => t.id)).not.toContain("EM12.70");
    }
    expect(packed.plans[0]!.tools[0]!.id).toBe("EM9.53");
    const nocaps = planJobLayers(
      structuredClone(job.layers),
      job.parts,
      job.layout,
      null,
      settings(job),
      "",
      { profileCaps: {} },
    );
    // Scene no-caps: EM12.70 variant wins A at 5327.5
    // (cohort G stacked 5321.1: filledreclipphase -10.8;
    // then v426d1880clip rectangle ring intercept +6.4),
    // EM9.53 variant is B at 5368.8/360 (v426filledbandchord
    // interval rings: D18.80 -10.97 on EM12.70, +1.44 on
    // EM9.53; was 5345.0 / 5363.0; then v426filledfirstsegphase
    // phase excess -2.1 / -6.4). Measured fresh.
    expect(nocaps.plans[0]!.tools[0]!.id).toBe("EM12.70");
    expect(nocaps.plans[1]!.tools[0]!.id).toBe("EM9.53");
    expect([nocaps.plans[1]!.cutting_seconds, nocaps.plans[1]!.change_seconds]).toEqual([
      5383.6, 360, // v428adaptivedefault +18.9; v428fullpasspinsweep chipthinning -4.2
    ]);
  }, 30_000);
});
