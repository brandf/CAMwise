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
  plans: { cutting_seconds: number; change_seconds: number }[];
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

describe("planJobLayers caller-measured overrides (v426multipartplan)", () => {
  test("kookabus: profileCaps override is used verbatim, not derived", () => {
    const job = benchJob("kookabus");
    const packedCaps = { P01_P01: 9.525, P02_P02: 9.525, P03_P03: 9.525 };
    // No layout: without an override the helper derives caps from
    // a pre-plan ({12.7, 12.7, 1.5875} -> 5333.3/360). Multipart's
    // pre-classify caps must win verbatim (-> 5353.7/360, the
    // hand-derived final-plan output pinned in battery §0).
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
    expect(totals(r)).toEqual([5353.7, 360]);
  });

  test("kookabus: empty profileCaps {} means scene no-caps, never derive", () => {
    const job = benchJob("kookabus");
    // Layout present (packed caps 9.525) but the caller measured
    // scene-style no caps: {} must reach planTools as-is
    // (-> 5333.3/360), not fall back to layout or derivation.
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
    expect(totals(r)).toEqual([5333.3, 360]);
  });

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
    expect(totals(r)).toEqual([305.3, 120]);
  });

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
    expect(totals(r)).toEqual([5353.7, 360]);
  });
});
