// v426copyarrayguard: sibling descriptor copy sites assume
// array records (facingvnotchcopy battery §4.2). The V-notch
// facing copy guards hostile non-array stored values; its
// siblings did not: fixFacingLayers spread/map copies throw
// on a number/object stored value and spread a string into
// invented char entries, and mergeLayerEstimate's older
// concat cases (contour_arcs / round_joins / kink_joins /
// outer_notches / outer_v_notches / outer_channels /
// kink_joins_out / notches / loop_rings) do the same on
// either side, while the newer concat cases
// (corner_angles_deg, edge_ys_mm, loops, ...) already guard
// with Array.isArray. Guard shape mirrors the V-notch copy:
// a non-array record drops (prices as absent), non-array
// entries drop with legit siblings standing, values copy
// raw (consumers guard degenerate forms), legit records
// byte-identical. The duplicated contour_outer_notches
// facing copy (deep map overwritten by a shallow spread,
// aliasing entries) collapses to the deep copy.
//
// Run: bun test lib/pipeline/copy_array_guard.test.ts
import { describe, test, expect } from "bun:test";
import { mergeLayerEstimate } from "./classify.ts";
import { fixFacingLayers } from "./toolplan.ts";
import type { LayerEstimate } from "../model/index.ts";

const HOSTILE: unknown[] = [42, "ab", { 0: 1, length: 1 }, true];

function appendedFacing(extra: Record<string, unknown>) {
  const est = {
    area_mm2: 1587,
    min_width_mm: 46,
    perimeter_mm: 144.513,
    bbox_mm: [0, 0, 46, 46],
    ...extra,
  } as unknown as LayerEstimate;
  const layers = [
    {
      layer: "P__PROFILE_THRU",
      part: "P",
      operation: "profile",
      start_depth: 0,
      cut_depth: 8,
      floor_z: 0,
      depth_total: 8,
      segment_count: 1,
      est,
    },
  ];
  const out = fixFacingLayers(layers as never, [{ name: "P", z_top: 8 }], 10);
  expect(out.added).toEqual(["P__FACING"]);
  return (layers[1] as unknown as { est: Record<string, unknown> }).est;
}

const TUPLE_FIELDS = [
  "contour_arcs",
  "contour_round_joins",
  "contour_kink_joins",
  "contour_outer_notches",
  "contour_outer_channels",
  "contour_kink_joins_out",
] as const;

describe("fixFacingLayers sibling copy array guard", () => {
  test("hostile non-array tuple records drop, append still happens", () => {
    for (const f of TUPLE_FIELDS) {
      for (const bad of HOSTILE) {
        const est = appendedFacing({ [f]: bad });
        expect(est[f]).toBeUndefined();
      }
    }
  });

  test("hostile edge_ys_mm drops; non-finite entries drop, legit stand", () => {
    for (const bad of HOSTILE) {
      expect(appendedFacing({ edge_ys_mm: bad }).edge_ys_mm).toBeUndefined();
    }
    expect(
      appendedFacing({ edge_ys_mm: [10, "x", NaN, Infinity, 20, null] }).edge_ys_mm,
    ).toEqual([10, 20]);
  });

  test("non-array entries drop, legit tuple siblings stand deep-copied", () => {
    for (const f of TUPLE_FIELDS) {
      const rec = [[4, 20, -1, -1, 0], 5, "ab", null, [6, 20]];
      const est = appendedFacing({ [f]: rec });
      expect(est[f]).toEqual([
        [4, 20, -1, -1, 0],
        [6, 20],
      ]);
      const copied = est[f] as number[][];
      expect(copied[0]).not.toBe(rec[0]);
    }
  });

  test("empty / all-hostile tuple record stays absent", () => {
    for (const f of TUPLE_FIELDS) {
      expect(appendedFacing({ [f]: [] })[f]).toBeUndefined();
      expect(appendedFacing({ [f]: [5, null] })[f]).toBeUndefined();
    }
    expect(appendedFacing({ edge_ys_mm: [] }).edge_ys_mm).toBeUndefined();
  });

  test("legit records byte-identical, entries not aliased", () => {
    const est = appendedFacing({
      edge_ys_mm: [10, 20],
      contour_arcs: [[1.5, 3]],
      contour_outer_notches: [[4, 20, -1, -1, 0]],
      contour_outer_channels: [[4, 30, 0.5, 2]],
      contour_kink_joins_out: [[0.5, 3, 1]],
    });
    expect(est.edge_ys_mm).toEqual([10, 20]);
    expect(est.contour_arcs).toEqual([[1.5, 3]]);
    expect(est.contour_outer_notches).toEqual([[4, 20, -1, -1, 0]]);
    expect(est.contour_outer_channels).toEqual([[4, 30, 0.5, 2]]);
    expect(est.contour_kink_joins_out).toEqual([[0.5, 3, 1]]);
  });

  test("hostile facing anchor trio drops per finitePair, legit stands", () => {
    for (const bad of [...HOSTILE, [5], [1, 2, 3], [NaN, 2], [1, Infinity]]) {
      const est = appendedFacing({ facing_start_mm: bad });
      expect(est.start_mm).toBeUndefined();
    }
    const est = appendedFacing({
      facing_start_mm: [1, 2],
      facing_outward_mm: 42,
      facing_offset_mm: "ab",
    });
    expect(est.start_mm).toEqual([1, 2]);
    expect(est.outward_mm).toBeUndefined();
    expect(est.offset_mm).toBeUndefined();
    const legit = appendedFacing({
      facing_start_mm: [1, 2],
      facing_outward_mm: [0, 1],
      facing_offset_mm: [3, 4],
    });
    expect(legit.start_mm).toEqual([1, 2]);
    expect(legit.outward_mm).toEqual([0, 1]);
    expect(legit.offset_mm).toEqual([3, 4]);
  });

  test("facing_outlines_mm: hostile drops whole field, legit deep-copied", () => {
    for (const bad of [...HOSTILE, [5], [[1, 2], 5], [[[1, 2]], [5]], []]) {
      expect(
        appendedFacing({ facing_outlines_mm: bad }).facing_outlines_mm,
      ).toBeUndefined();
    }
    const outlines = [
      [
        [0, 0, 10, 0],
        [10, 0, 10, 10],
      ],
    ];
    const est = appendedFacing({ facing_outlines_mm: outlines });
    expect(est.facing_outlines_mm).toEqual(outlines);
    const copied = est.facing_outlines_mm as number[][][];
    expect(copied[0]).not.toBe(outlines[0]);
    expect(copied[0]![0]).not.toBe(outlines[0]![0]);
  });

  test("absent records: appended est shape unchanged", () => {
    const est = appendedFacing({});
    for (const f of [...TUPLE_FIELDS, "edge_ys_mm", "facing_outlines_mm"]) {
      expect(f in est).toBe(false);
    }
  });

  test("cross-shift: stored hostile record round-trips, repeat append identical", () => {
    // A record written pre-fix (hostile values persisted in a
    // stored job) read post-fix: JSON round-trip, then the
    // fix-up prices it as absent and a second fix-up on the
    // result is byte-identical (idempotent).
    const stored = JSON.parse(
      JSON.stringify({
        contour_outer_notches: 42,
        contour_arcs: "ab",
        edge_ys_mm: [10, 20],
        facing_start_mm: [1, 2],
      }),
    ) as Record<string, unknown>;
    const first = appendedFacing(stored);
    expect(first.contour_outer_notches).toBeUndefined();
    expect(first.contour_arcs).toBeUndefined();
    expect(first.edge_ys_mm).toEqual([10, 20]);
    expect(first.start_mm).toEqual([1, 2]);
    const second = appendedFacing({
      edge_ys_mm: first.edge_ys_mm,
      contour_outer_notches: first.contour_outer_notches,
    });
    expect(second.edge_ys_mm).toEqual([10, 20]);
    expect(second.contour_outer_notches).toBeUndefined();
  });
});

function merged(e0Extra: Record<string, unknown>, incExtra: Record<string, unknown>) {
  const e0 = {
    perimeter_mm: 100,
    area_mm2: 600,
    bbox_mm: [0, 0, 30, 20],
    loop_count: 1,
    ...e0Extra,
  } as unknown as LayerEstimate;
  const inc = {
    perimeter_mm: 100,
    area_mm2: 600,
    bbox_mm: [0, 0, 30, 20],
    loop_count: 1,
    ...incExtra,
  } as unknown as LayerEstimate;
  mergeLayerEstimate(e0, inc);
  return e0 as unknown as Record<string, unknown>;
}

const MERGE_FIELDS = [
  "contour_arcs",
  "contour_round_joins",
  "contour_kink_joins",
  "contour_outer_v_notches",
  "contour_outer_channels",
  "contour_kink_joins_out",
] as const;

describe("mergeLayerEstimate concat array guard", () => {
  test("hostile incoming drops, legit e0 stands; hostile e0 drops, legit incoming stands", () => {
    for (const f of MERGE_FIELDS) {
      for (const bad of HOSTILE) {
        expect(merged({ [f]: [[1, 2]] }, { [f]: bad })[f]).toEqual([[1, 2]]);
        expect(merged({ [f]: bad }, { [f]: [[3, 4]] })[f]).toEqual([[3, 4]]);
        expect(merged({}, { [f]: bad })[f]).toEqual([]);
      }
    }
  });

  test("non-array entries drop on both sides, legit concat byte-identical", () => {
    for (const f of MERGE_FIELDS) {
      expect(
        merged({ [f]: [[1, 2], 5] }, { [f]: ["ab", [3, 4], null] })[f],
      ).toEqual([
        [1, 2],
        [3, 4],
      ]);
    }
  });

  test("outer_notches: hostile either side, bad entries never invent [undefined,undefined]", () => {
    for (const bad of HOSTILE) {
      expect(
        merged({ contour_outer_notches: [[4, 20]] }, { contour_outer_notches: bad })
          .contour_outer_notches,
      ).toEqual([[4, 20]]);
      expect(
        merged({ contour_outer_notches: bad }, { contour_outer_notches: [[4, 20]] })
          .contour_outer_notches,
      ).toEqual([[4, 20]]);
    }
    expect(
      merged(
        { contour_outer_notches: [[4, 20], 5] },
        { contour_outer_notches: [[6, 20], "ab"] },
      ).contour_outer_notches,
    ).toEqual([
      [4, 20],
      [6, 20],
    ]);
  });

  test("notches / loop_rings: hostile non-array either side prices as absent", () => {
    for (const bad of HOSTILE) {
      expect(merged({}, { notches: bad }).notches).toEqual([]);
      expect(merged({ notches: bad }, { notches: [] }).notches).toEqual([]);
      expect(merged({}, { loop_rings: bad }).loop_rings).toEqual([]);
      expect(merged({ loop_rings: bad }, { loop_rings: [] }).loop_rings).toEqual([]);
    }
    // Non-object ring entries drop instead of inventing records.
    expect(merged({}, { loop_rings: [null, 5, "ab"] }).loop_rings).toEqual([]);
  });

  test("cross-shift: merge of stored hostile + fresh legit, repeat merge stable", () => {
    const stored = JSON.parse(
      JSON.stringify({ contour_arcs: 42, contour_outer_notches: "ab" }),
    ) as Record<string, unknown>;
    const once = merged(stored, {
      contour_arcs: [[1, 2]],
      contour_outer_notches: [[4, 20]],
    });
    expect(once.contour_arcs).toEqual([[1, 2]]);
    expect(once.contour_outer_notches).toEqual([[4, 20]]);
    const twice = merged(
      { contour_arcs: once.contour_arcs },
      { contour_arcs: [[3, 4]] },
    );
    expect(twice.contour_arcs).toEqual([
      [1, 2],
      [3, 4],
    ]);
  });
});
