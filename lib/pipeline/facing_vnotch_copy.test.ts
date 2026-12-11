// V4.26 facingvnotchcopy (shallowbottomtrim §4.6 /
// unequalvtrim §4.5): fixFacingLayers' appended facing copies
// contour_outer_notches and contour_kink_joins_out from the
// profile est but not contour_outer_v_notches — the one
// facing-relevant contour record it drops. The classifier's
// native FACING est carries the V-notch record
// (classify.ts facing est, beside contour_outer_notches), so
// an appended facing (merged stock thicker than the per-part
// stock) is record-incomplete against its native twin.
//
// Census Dec 11, 2026 (base 5f4baaf; battery log §0): profile
// est keys vs appended facing keys — every facing-relevant
// field copies (edge_ys, sharp/round/arcs/round_joins/
// kink_joins, outer_notches, kink_joins_out, facing anchor
// trio -> start/outward/offset, facing_outlines) except
// contour_outer_v_notches. The other drops are profile-only
// by design (profile_anchors, outline_segs, the profile
// start/outward anchor — their docstrings say the facing est
// does not carry them). The record's only consumer is
// outerContourPerim via estProfile (outer profile) and
// estFinish's outer branch; facing dispatches to estFacing,
// which prices the INWARD contour and never reads the outer
// records — appended facing price with the record, without
// it, and with hostile records is one number (probe:
// 8.672147287477358 s at EM6.35). So no price is lost today;
// this is record completeness / native parity, and the copy
// must stay price-neutral. On the profile layer the same
// record moves estProfile 25.461 -> 27.481 s, so the record
// is live where an outer consumer reads it.
//
// Run: bun test lib/pipeline/facing_vnotch_copy.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFacing,
  fixFacingLayers,
  makeEndmill,
  toolplanSettings,
  type FacingFixupLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  feed_mm_s: null,
  finish_allowance_mm: 0.5,
  finish_corners: true,
  max_corner_radius_mm: null,
  max_plans: 3,
  plunge_mm_s: null,
  spindle_rpm: 20000,
  standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625],
  standard_endmills_mm: [1, 0.8, 0.5],
  stepdown_mm: 3,
  stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const SETTINGS = toolplanSettings(CFG);
const TOOL = makeEndmill(6.35, SETTINGS);

function profileLayer(est: FacingFixupLayer["est"]): FacingFixupLayer {
  return {
    layer: "P__PROFILE_THRU",
    operation: "profile",
    part: "P",
    start_depth: 0,
    cut_depth: 8,
    segment_count: 9,
    est,
  };
}

function baseEst(extra: Partial<FacingFixupLayer["est"]> = {}): FacingFixupLayer["est"] {
  return {
    area_mm2: 1587,
    min_width_mm: 46,
    depth_mm: 8,
    perimeter_mm: 220.275,
    bbox_mm: [0, 0, 46, 46],
    loop_count: 1,
    contour_sharp: 8,
    contour_round: 14.283,
    contour_outer_notches: [[4, 20, -1, -1, 0]],
    contour_kink_joins_out: [[0.2, 1, 5]],
    ...extra,
  };
}

function appendedFacing(est: FacingFixupLayer["est"]): FacingFixupLayer {
  const layers = [profileLayer(est)];
  const out = fixFacingLayers(layers, [{ name: "P", z_top: 8 }], 10);
  expect(out.added).toEqual(["P__FACING"]);
  return layers.find((L) => L.layer === "P__FACING")!;
}

describe("fixFacingLayers contour_outer_v_notches copy (v426facingvnotchcopy)", () => {
  test("an appended facing carries the profile est's V-notch record, deep-copied", () => {
    const pest = baseEst({ contour_outer_v_notches: [[4, 20], [6, 20]] });
    const f = appendedFacing(pest);
    expect(f.est.contour_outer_v_notches).toEqual([[4, 20], [6, 20]]);
    // Copied, not aliased — the ests are mutated elsewhere
    // (layout translation, merge), like contour_outer_notches.
    expect(f.est.contour_outer_v_notches).not.toBe(pest.contour_outer_v_notches);
    expect(f.est.contour_outer_v_notches![0]).not.toBe(pest.contour_outer_v_notches![0]);
    pest.contour_outer_v_notches![0]![0] = 99;
    expect(f.est.contour_outer_v_notches![0]![0]).toBe(4);
  });

  test("a record with extra elements copies verbatim (unequal-form tolerance)", () => {
    // The unequal-V record extension (unequalvtrim cohort)
    // widens the tuple; the copy is shape-agnostic so the
    // appended facing stays complete under either form.
    const pest = baseEst({
      contour_outer_v_notches: [[4, 20, 1.5]] as never,
    });
    const f = appendedFacing(pest);
    expect(f.est.contour_outer_v_notches).toEqual([[4, 20, 1.5]] as never);
  });

  test("absent record: appended facing gains no key (byte-identical shape)", () => {
    const f = appendedFacing(baseEst());
    expect("contour_outer_v_notches" in f.est).toBe(false);
  });

  test("empty record: no key, matching native conditional emission", () => {
    // The classifier emits the field only when non-empty, on
    // both the profile and the native facing est.
    const f = appendedFacing(baseEst({ contour_outer_v_notches: [] }));
    expect("contour_outer_v_notches" in f.est).toBe(false);
  });

  test("price-neutral: facing prices inward, record present or absent", () => {
    const withRec = appendedFacing(baseEst({ contour_outer_v_notches: [[4, 20], [6, 20]] }));
    const without = appendedFacing(baseEst());
    expect(estFacing(withRec, TOOL, SETTINGS)).toBe(estFacing(without, TOOL, SETTINGS));
    expect(Number.isFinite(estFacing(withRec, TOOL, SETTINGS))).toBe(true);
  });

  test("hostile records never invent a facing price", () => {
    const absent = estFacing(appendedFacing(baseEst()), TOOL, SETTINGS);
    for (const hostile of [
      [[Number.NaN, 20]],
      [[-4, -20]],
      [[1e9, 1e9]],
      [[0.001, 1e9]],
      [[Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY]],
    ] as [number, number][][]) {
      const f = appendedFacing(baseEst({ contour_outer_v_notches: hostile }));
      expect(estFacing(f, TOOL, SETTINGS)).toBe(absent);
    }
  });

  test("hostile non-array record: no throw, no key, absent price", () => {
    const absent = estFacing(appendedFacing(baseEst()), TOOL, SETTINGS);
    for (const hostile of ["x", 42, { 0: [4, 20] }, null] as never[]) {
      const f = appendedFacing(baseEst({ contour_outer_v_notches: hostile }));
      expect("contour_outer_v_notches" in f.est).toBe(false);
      expect(estFacing(f, TOOL, SETTINGS)).toBe(absent);
    }
    // Non-array entries inside an array record drop; array
    // entries survive.
    const f = appendedFacing(
      baseEst({ contour_outer_v_notches: [[4, 20], "x", null] as never }),
    );
    expect(f.est.contour_outer_v_notches).toEqual([[4, 20]]);
  });

  test("cross-shift: stored job round-trip re-plans stable", () => {
    // Shift 1: append from a fresh profile est, store the job.
    const layers1 = [profileLayer(baseEst({ contour_outer_v_notches: [[4, 20]] }))];
    fixFacingLayers(layers1, [{ name: "P", z_top: 8 }], 10);
    const stored = JSON.parse(JSON.stringify(layers1)) as FacingFixupLayer[];
    const price1 = estFacing(stored.find((L) => L.layer === "P__FACING")!, TOOL, SETTINGS);
    // Shift 2: re-plan the stored job at a thicker merged
    // stock — the facing exists, so the corrected path runs;
    // the record survives and the price is the depth-corrected
    // facing price, record still price-neutral.
    const out2 = fixFacingLayers(stored, [{ name: "P", z_top: 8 }], 12);
    expect(out2.added).toEqual([]);
    expect(out2.corrected).toEqual(["P__FACING"]);
    const f2 = stored.find((L) => L.layer === "P__FACING")!;
    expect(f2.est.contour_outer_v_notches).toEqual([[4, 20]]);
    expect(f2.cut_depth).toBe(4);
    expect(Number.isFinite(estFacing(f2, TOOL, SETTINGS))).toBe(true);
    expect(price1).toBe(estFacing(appendedFacing(baseEst()), TOOL, SETTINGS));
    // Shift 2b: a stored profile-only job (facing dropped by
    // an earlier thinner-stock plan) re-appends with the
    // record intact after the JSON round-trip.
    const storedProfileOnly = JSON.parse(
      JSON.stringify([profileLayer(baseEst({ contour_outer_v_notches: [[6, 20]] }))]),
    ) as FacingFixupLayer[];
    const out3 = fixFacingLayers(storedProfileOnly, [{ name: "P", z_top: 8 }], 10);
    expect(out3.added).toEqual(["P__FACING"]);
    expect(
      storedProfileOnly.find((L) => L.layer === "P__FACING")!.est.contour_outer_v_notches,
    ).toEqual([[6, 20]]);
  });

  test("idempotent: a second fix-up at the same stock changes nothing", () => {
    const layers = [profileLayer(baseEst({ contour_outer_v_notches: [[4, 20]] }))];
    fixFacingLayers(layers, [{ name: "P", z_top: 8 }], 10);
    const snapshot = JSON.stringify(layers);
    const out = fixFacingLayers(layers, [{ name: "P", z_top: 8 }], 10);
    expect(out).toEqual({ corrected: [], added: [], dropped: [] });
    expect(JSON.stringify(layers)).toBe(snapshot);
  });
});
