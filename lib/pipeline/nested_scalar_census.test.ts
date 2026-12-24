// v426nestedscalarcensus (nestedconsumerguard §4.3): census of
// the nested non-bbox scalar fields beyond that slice — island
// contour_factor/contour_max_mm/wall_gap_mm (capped/guarded,
// pinned below), hairpin factor/dmin (capped in
// childContourLength), wall_gap_face/clip (geometrically
// guarded) — plus the descriptor arrays beside them:
// corner_angles_deg, edge_ys_mm, facing_outlines_mm and the
// contour tuple lists. Census on base ce75833 (probe
// ~/workspace/tmp-scratch/v426nestedscalarcensus/probe.ts):
// - ringFeedFactor: corner_angles_deg non-array (number/bool/
//   object) THROWS (for..of); a NaN last angle prices NaN
//   (total NaN passes the |total-shrink|>0.05 gate, first NaN
//   passes both range gates) and poisons estPocket to NaN.
//   Legit rect factor sqrt(2), pocket 9.016 vs absent 8.946.
// - estPocketIsland: angles string/object of length 4 THROWS
//   (angles.every); NaN/null entries already fail safe to the
//   MRR (63.922 vs rect-island 84.792).
// - facingLineYs: edge_ys_mm number/object THROWS; entries
//   already finite-filtered.
// - facing_outlines_mm: null THROWS (outlines.length),
//   number THROWS in facingOutlinesWellFormed/facingContourStart,
//   null outline THROWS in facingContourStart (no well-formed
//   check there), NaN seg returns [NaN,NaN] contour start, a
//   1e9-span outline hangs facingRasterReplication's runsAt
//   scan (x step 0.5 over the span; probe timed out at 60 s)
//   and a single huge-coord seg under-prices facing
//   13.960 -> 5.427. Well-formed checks finiteness only — no
//   sheet/span caps (descriptorsanitize caps: |coord|<=1e6,
//   sides <=10000).
// - estFacing contour tuples: contour_arcs/round_joins/
//   kink_joins non-array or null entry THROW.
// - outerContourPerim: contour_round_joins non-array/null
//   entry THROWS (arcs/kink_out/notches behind it likewise
//   once joins are present).
// Already safe (census pins, pass on base): contour_factor
// huge/negative/NaN and contour_max_mm NaN/negative price the
// absent form; wall_gap_mm huge/NaN likewise. Plausible-but-
// wrong stands (contour_factor tiny, contour_max tiny,
// outline inside sheet caps but outside the est bbox).
// Island kink_joins_out null-entry throw is
// nestedconsumerguard's already-fixed line (415545e, awaiting
// cohort merge, not in this tree) — not duplicated here.
// Fix rule: a present-but-implausible nested scalar/list
// prices its absent-field fallback; legit records unchanged.
//
// Run: bun test lib/pipeline/nested_scalar_census.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFacing,
  estPocket,
  estProfile,
  facingContourStart,
  facingRasterEnds,
  makeEndmill,
  ringFeedFactor,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  adaptive_clearing: false, // v428fullpasspinsweep: conventional-model pins; adaptive default-ON reprices morph pockets x1.1/chip-factor (fullpass_pin_sweep.test.ts)
  feed_mm_s: null,
  finish_allowance_mm: 0.5,
  finish_corners: true,
  max_corner_radius_mm: null,
  max_plans: 3,
  plunge_mm_s: null,
  spindle_rpm: 20000,
  standard_endmills_in: [0.25],
  standard_endmills_mm: [],
  stepdown_mm: 3,
  stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);
st._part_z_top = {};
const tool = makeEndmill(6.35, st);

function layer(op: PlanInputLayer["operation"], est: any): PlanInputLayer {
  return { layer: `X__${op.toUpperCase()}`, part: "X", operation: op, start_depth: 0, cut_depth: 3, est };
}

const rect = (): any => ({
  area_mm2: 600, perimeter_mm: 100, min_width_mm: 20, depth_mm: 3,
  bbox_mm: [0, 0, 30, 20], loop_count: 1, shrink: 8,
});
const islPocket = (angles: any): any => ({
  area_mm2: 4800 - Math.PI * 225, perimeter_mm: 280, min_width_mm: 20,
  depth_mm: 3, bbox_mm: [0, 0, 80, 60], loop_count: 1, shrink: 8,
  island_count: 1, start_mm: [0, 0], winding_ccw: true,
  corner_angles_deg: angles,
  islands: [{
    perim_mm: 2 * Math.PI * 15, bbox_mm: [25, 15, 55, 45],
    start_mm: [40, 15], outward_mm: [0, -1],
  }],
  child_outers: [],
});
const facing = (): any => ({
  area_mm2: 440, perimeter_mm: 102, min_width_mm: 11, depth_mm: 3,
  bbox_mm: [0, 0, 40, 11], loop_count: 1, edge_ys_mm: [0, 11],
  contour_sharp: 8, contour_round: 14.283,
});
const outline = [[[0, 0, 0, 40, 0], [0, 40, 0, 40, 11], [0, 40, 11, 0, 11], [0, 0, 11, 0, 0]]];

describe("corner_angles_deg hostile (ringFeedFactor + island pocket)", () => {
  test("legit rect factor sqrt(2); absent factor 1", () => {
    expect(ringFeedFactor(layer("pocket", { ...rect(), corner_angles_deg: [90, 90, 90, 90] })))
      .toBeCloseTo(Math.SQRT2, 6);
    expect(ringFeedFactor(layer("pocket", rect()))).toBe(1);
  });
  test("non-array / NaN / string-entry angles price factor 1, never throw/NaN", () => {
    for (const v of [90, true, { length: 4 }, "9090", [90, 90, 90, NaN], [NaN, 90, 90, 90], [90, 90, 90, "90"], [90, 90, 90, null], [90, 90, 90, Infinity], [0, 90, 90, 90], [360, 90, 90, 90]]) {
      expect(ringFeedFactor(layer("pocket", { ...rect(), corner_angles_deg: v }))).toBe(1);
    }
  });
  test("hostile angles price the absent-angles pocket; legit stands", () => {
    const absent = estPocket(layer("pocket", rect()), tool, st);
    expect(absent).toBeCloseTo(8.946, 2);
    expect(estPocket(layer("pocket", { ...rect(), corner_angles_deg: [90, 90, 90, 90] }), tool, st))
      .toBeCloseTo(9.016, 2);
    for (const v of [90, [90, 90, 90, NaN], "9090"]) {
      expect(estPocket(layer("pocket", { ...rect(), corner_angles_deg: v }), tool, st)).toBe(absent);
    }
    // Stored-job form: JSON round-trip (NaN -> null) likewise.
    const stored = JSON.parse(JSON.stringify({ ...rect(), corner_angles_deg: [90, 90, 90, NaN] }));
    expect(estPocket(layer("pocket", stored), tool, st)).toBe(absent);
    // Merge/unknown keys are ignored.
    expect(estPocket(layer("pocket", { ...rect(), _merge: { corner_angles_deg: 90 } }), tool, st)).toBe(absent);
  });
  test("island pocket: hostile angles fail safe to the MRR, legit rect stands", () => {
    const legit = estPocket(layer("pocket", islPocket([90, 90, 90, 90])), tool, st);
    expect(legit).toBeCloseTo(84.792, 2);
    const mrr = estPocket(layer("pocket", islPocket([90, 90, 90, NaN])), tool, st);
    expect(mrr).toBeCloseTo(63.922, 2);
    for (const v of ["9999", { length: 4 }, 90, [90, 90, 90, null]]) {
      expect(estPocket(layer("pocket", islPocket(v)), tool, st)).toBe(mrr);
    }
  });
});

describe("facing edge_ys / outlines hostile", () => {
  test("non-array edge_ys prices the no-edge-ys form", () => {
    const noEdge = estFacing(layer("facing", { ...facing(), edge_ys_mm: [] }), tool, st);
    for (const v of [5, { length: 2 }, null]) {
      expect(estFacing(layer("facing", { ...facing(), edge_ys_mm: v }), tool, st)).toBe(noEdge);
    }
  });
  test("hostile outlines price the absent-outlines form; legit stands", () => {
    const absent = estFacing(layer("facing", facing()), tool, st);
    expect(absent).toBeCloseTo(13.709, 2);
    expect(estFacing(layer("facing", { ...facing(), facing_outlines_mm: outline }), tool, st))
      .toBeCloseTo(13.960, 2);
    const hugeSpan = [[[0, 0, 0, 1e9, 0], [0, 1e9, 0, 1e9, 11], [0, 1e9, 11, 0, 11], [0, 0, 11, 0, 0]]];
    for (const v of [null, 5, [null], [[[0, 0, 0, 1e9, 0]]], hugeSpan, [[[1, 20, 5.5, 1e9, 0, 6.283, 1]]]]) {
      expect(estFacing(layer("facing", { ...facing(), facing_outlines_mm: v }), tool, st)).toBe(absent);
    }
  });
  test("contour start / raster ends: hostile outlines are absent, legit stands", () => {
    const start = facingContourStart({ ...facing(), facing_outlines_mm: outline }, 3.175)!;
    expect(start[0]).toBeCloseTo(3.175, 6);
    expect(start[1]).toBeCloseTo(3.175, 6);
    for (const v of [null, 5, [null], [[[0, 0, 0, NaN, 0]]]]) {
      expect(facingContourStart({ ...facing(), facing_outlines_mm: v }, 3.175)).toBeUndefined();
      expect(facingRasterEnds({ ...facing(), facing_outlines_mm: v }, 3.175, 2.54)).toBeNull();
    }
  });
  test("cross-shift: hostile outlines do not poison the cache for a later legit est state", () => {
    const est: any = { ...facing(), facing_outlines_mm: 5 };
    const absent = estFacing(layer("facing", facing()), tool, st);
    expect(estFacing(layer("facing", est), tool, st)).toBe(absent);
    est.facing_outlines_mm = outline;
    expect(estFacing(layer("facing", est), tool, st)).toBeCloseTo(13.960, 2);
    const start = facingContourStart(est, 3.175)!;
    expect(start[0]).toBeCloseTo(3.175, 6);
    expect(start[1]).toBeCloseTo(3.175, 6);
  });
});

describe("contour tuple lists hostile", () => {
  test("estFacing: bogus arcs/joins/kink price the degenerate contour fallback", () => {
    for (const patch of [
      { contour_arcs: 5 }, { contour_arcs: [null] },
      { contour_round_joins: 5 }, { contour_round_joins: [null] },
      { contour_kink_joins: 5 }, { contour_kink_joins: [null] },
    ]) {
      const hostile = estFacing(layer("facing", { ...facing(), ...patch }), tool, st);
      const fallback = estFacing(
        layer("facing", { ...facing(), ...patch, contour_sharp: undefined }), tool, st);
      expect(hostile).toBe(fallback);
    }
  });
  test("outerContourPerim via estProfile: bogus joins/arcs price Steiner", () => {
    const prof = (): any => ({ ...rect(), contour_sharp: 8, contour_round: 14.283 });
    for (const patch of [
      { contour_round_joins: 5 }, { contour_round_joins: [null] },
      { contour_round_joins: [[1.571, 9999]], contour_arcs: 5 },
      { contour_round_joins: [[1.571, 9999]], contour_kink_joins_out: 5 },
      { contour_round_joins: [[1.571, 9999]], contour_outer_notches: [null] },
      { contour_round_joins: [[1.571, 9999]], contour_outer_v_notches: 5 },
    ]) {
      const hostile = estProfile(layer("profile", { ...prof(), ...patch }), tool, st);
      const steiner = estProfile(
        layer("profile", { ...prof(), ...patch, contour_sharp: undefined }), tool, st);
      expect(hostile).toBe(steiner);
    }
  });
});

describe("census pins: already-guarded nested scalars", () => {
  test("contour_factor / contour_max_mm / wall_gap_mm hostile price the absent form", () => {
    const absent = estPocket(layer("pocket", islPocket([90, 90, 90, 90])), tool, st);
    for (const patch of [
      { contour_factor: 1e9 }, { contour_factor: -5 }, { contour_factor: NaN },
      { contour_max_mm: NaN }, { contour_max_mm: -1 },
      { wall_gap_mm: 1e9 }, { wall_gap_mm: NaN }, { loop_index: 1e9 },
    ]) {
      const e = islPocket([90, 90, 90, 90]);
      Object.assign(e.islands[0], patch);
      expect(estPocket(layer("pocket", e), tool, st)).toBe(absent);
    }
  });
});
