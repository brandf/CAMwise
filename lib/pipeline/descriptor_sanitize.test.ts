// v426descriptorsanitize: producer-side hostile descriptor
// sanitize (swingdmaxnan §4 residual 1). The consumer guard
// (v426swingdmaxnan, unmerged at this base) bounds hostile
// perimeter_mm / area_mm2 / bbox_mm at the estimators; the
// producer seams still propagated them into stored records:
// mergeLayerEstimate summed/unioned raw, layout translated a
// raw bbox, fixFacingLayers copied raw and derived min_width
// from a raw bbox (inverted bbox -> min_width -46). Caps and
// fallbacks mirror the consumer guard: bbox ordered, sides
// <= 10000, |coords| <= 1e6; perim 0..1e6; area 0..1e8 (and
// <= bbox area only for a known single outline — a merged
// record's area is a per-loop sum that can exceed its union
// bbox area, so merge/fixFacing skip that cross-check);
// present-but-implausible perim/area fall back
// to the bbox rect / bbox area, implausible bbox drops, absent
// stays absent. Legit records are byte-identical.
//
// Run: bun test lib/pipeline/descriptor_sanitize.test.ts
import { describe, test, expect } from "bun:test";
import { mergeLayerEstimate } from "./classify.ts";
import { fixFacingLayers } from "./toolplan.ts";
import { sanitizeDescriptors, translateBboxMm } from "./descriptors.ts";
import type { LayerEstimate } from "../model/index.ts";

describe("sanitizeDescriptors", () => {
  test("legit record unchanged, bbox copied not aliased", () => {
    const est: LayerEstimate = { perimeter_mm: 100, area_mm2: 500, bbox_mm: [0, 0, 30, 20] };
    const out = sanitizeDescriptors(est);
    expect(out).toEqual({ perimeter_mm: 100, area_mm2: 500, bbox_mm: [0, 0, 30, 20] });
    expect(out.bbox_mm).not.toBe(est.bbox_mm);
  });

  test("absent stays absent, explicit null bbox stays null", () => {
    expect(sanitizeDescriptors({})).toEqual({});
    expect(sanitizeDescriptors({ bbox_mm: null })).toEqual({ bbox_mm: null });
  });

  test("hostile perim/area fall back to bbox rect / bbox area", () => {
    for (const bad of [NaN, Infinity, -Infinity, -100, 1e12]) {
      const out = sanitizeDescriptors({ perimeter_mm: bad, area_mm2: bad, bbox_mm: [0, 0, 30, 20] });
      expect(out.perimeter_mm).toBe(100);
      expect(out.area_mm2).toBe(600);
    }
    // Area above the bbox area is geometrically impossible
    // for one outline...
    expect(sanitizeDescriptors({ area_mm2: 601, bbox_mm: [0, 0, 30, 20] }).area_mm2).toBe(600);
    // ...but legit for a merged record (per-loop sum over a
    // union bbox): areaIsLoopSum keeps it, cap still applies.
    expect(
      sanitizeDescriptors({ area_mm2: 1200, bbox_mm: [0, 0, 30, 20] }, { areaIsLoopSum: true }).area_mm2,
    ).toBe(1200);
    expect(
      sanitizeDescriptors({ area_mm2: 1e12, bbox_mm: [0, 0, 30, 20] }, { areaIsLoopSum: true }).area_mm2,
    ).toBe(600);
  });

  test("hostile perim/area without a plausible bbox drop", () => {
    const out = sanitizeDescriptors({ perimeter_mm: NaN, area_mm2: Infinity, bbox_mm: [30, 20, 0, 0] });
    expect(out).toEqual({});
  });

  test("implausible bbox drops; plausible perim/area stand", () => {
    for (const bbox of [
      [30, 20, 0, 0],
      [0, 0, NaN, 20],
      [0, 0, 30, Infinity],
      [0, 0, 10001, 20],
      [2e6, 0, 2e6 + 30, 20],
    ] as [number, number, number, number][]) {
      const out = sanitizeDescriptors({ perimeter_mm: 100, area_mm2: 500, bbox_mm: bbox });
      expect(out).toEqual({ perimeter_mm: 100, area_mm2: 500 });
    }
  });

  test("degenerate zero-size bbox and zero perim/area are legit", () => {
    expect(sanitizeDescriptors({ perimeter_mm: 0, area_mm2: 0, bbox_mm: [5, 5, 5, 5] })).toEqual({
      perimeter_mm: 0,
      area_mm2: 0,
      bbox_mm: [5, 5, 5, 5],
    });
  });
});

describe("mergeLayerEstimate descriptor sanitize", () => {
  test("legit merge unchanged", () => {
    const e0: LayerEstimate = { perimeter_mm: 100, area_mm2: 500, bbox_mm: [0, 0, 30, 20] };
    mergeLayerEstimate(e0, { perimeter_mm: 100, area_mm2: 600, bbox_mm: [40, 0, 70, 20] });
    expect(e0).toEqual({ perimeter_mm: 200, area_mm2: 1100, bbox_mm: [0, 0, 70, 20] });
  });

  test("hostile incoming perim/area fall back before the fold", () => {
    const e0: LayerEstimate = { perimeter_mm: 100, area_mm2: 500, bbox_mm: [0, 0, 30, 20] };
    mergeLayerEstimate(e0, { perimeter_mm: NaN, area_mm2: Infinity, bbox_mm: [40, 0, 70, 20] });
    expect(e0).toEqual({ perimeter_mm: 200, area_mm2: 1100, bbox_mm: [0, 0, 70, 20] });
  });

  test("hostile accumulated side is sanitized too", () => {
    const e0: LayerEstimate = { perimeter_mm: NaN, area_mm2: -5, bbox_mm: [30, 20, 0, 0] };
    mergeLayerEstimate(e0, { perimeter_mm: 100, area_mm2: 600, bbox_mm: [40, 0, 70, 20] });
    expect(e0).toEqual({ perimeter_mm: 100, area_mm2: 600, bbox_mm: [40, 0, 70, 20] });
  });

  test("inverted incoming bbox does not shrink the union", () => {
    const e0: LayerEstimate = { perimeter_mm: 100, area_mm2: 500, bbox_mm: [0, 0, 30, 20] };
    mergeLayerEstimate(e0, { perimeter_mm: 100, area_mm2: 600, bbox_mm: [70, 20, 40, 0] });
    expect(e0.bbox_mm).toEqual([0, 0, 30, 20]);
    expect(e0.perimeter_mm).toBe(200);
    expect(e0.area_mm2).toBe(1100);
  });

  test("sums past the caps fall back to the union rect / area", () => {
    const e0: LayerEstimate = { perimeter_mm: 600000, area_mm2: 6e7, bbox_mm: [0, 0, 30, 20] };
    mergeLayerEstimate(e0, { perimeter_mm: 600000, area_mm2: 6e7, bbox_mm: [40, 0, 70, 20] });
    expect(e0.perimeter_mm).toBe(180);
    // Neither side's area pre-falls-back (a side may be a
    // merged loop sum, so no area <= bbox-area check); the
    // summed 1.2e8 exceeds the area cap and falls back to
    // the union bbox area.
    expect(e0.area_mm2).toBe(1400);
    expect(e0.bbox_mm).toEqual([0, 0, 70, 20]);
  });

  test("triple merge of identical overlapping outlines keeps the area sum", () => {
    // addLayer folds sequentially: after two merges the est
    // is a merged record (area 1200 over a 600 union bbox);
    // the third fold's pre-sanitize must not clobber it back
    // to the bbox area before adding.
    const one = (): LayerEstimate => ({ perimeter_mm: 100, area_mm2: 600, bbox_mm: [0, 0, 30, 20] });
    const e0 = one();
    mergeLayerEstimate(e0, one());
    expect(e0).toEqual({ perimeter_mm: 200, area_mm2: 1200, bbox_mm: [0, 0, 30, 20] });
    mergeLayerEstimate(e0, one());
    expect(e0).toEqual({ perimeter_mm: 300, area_mm2: 1800, bbox_mm: [0, 0, 30, 20] });
  });
});

describe("fixFacingLayers descriptor sanitize", () => {
  const profile = (est: LayerEstimate) => [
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

  test("legit appended facing unchanged, bbox copied", () => {
    const est: LayerEstimate = { area_mm2: 1587, min_width_mm: 46, perimeter_mm: 144.513, bbox_mm: [0, 0, 46, 46] };
    const layers = profile(est);
    const out = fixFacingLayers(layers as never, [{ name: "P", z_top: 8 }], 10);
    expect(out.added).toEqual(["P__FACING"]);
    const f = layers[1] as unknown as { est: LayerEstimate };
    expect(f.est.area_mm2).toBe(1587);
    expect(f.est.perimeter_mm).toBe(144.513);
    expect(f.est.bbox_mm).toEqual([0, 0, 46, 46]);
    expect(f.est.bbox_mm).not.toBe(est.bbox_mm);
  });

  test("merged profile area sum above bbox area copied unchanged", () => {
    // Two identical 30x20 profiles merged into one layer:
    // area 1200 over a 600 union bbox is legit, not hostile.
    const layers = profile({ area_mm2: 1200, perimeter_mm: 200, bbox_mm: [0, 0, 30, 20] });
    const out = fixFacingLayers(layers as never, [{ name: "P", z_top: 8 }], 10);
    expect(out.added).toEqual(["P__FACING"]);
    const f = layers[1] as unknown as { est: LayerEstimate };
    expect(f.est.area_mm2).toBe(1200);
    expect(f.est.perimeter_mm).toBe(200);
    expect(f.est.bbox_mm).toEqual([0, 0, 30, 20]);
    expect(f.est.min_width_mm).toBe(20);
  });

  test("hostile perim/area copied as bbox fallbacks", () => {
    const layers = profile({ area_mm2: 1e12, perimeter_mm: NaN, bbox_mm: [0, 0, 46, 46] });
    fixFacingLayers(layers as never, [{ name: "P", z_top: 8 }], 10);
    const f = layers[1] as unknown as { est: LayerEstimate };
    expect(f.est.perimeter_mm).toBe(184);
    expect(f.est.area_mm2).toBe(2116);
    expect(f.est.min_width_mm).toBe(46);
  });

  test("inverted/huge bbox with no min_width skips the append", () => {
    for (const bbox of [[46, 46, 0, 0], [0, 0, 1e9, 46], [0, 0, NaN, 46]] as [number, number, number, number][]) {
      const layers = profile({ area_mm2: 100, perimeter_mm: 40, bbox_mm: bbox });
      const out = fixFacingLayers(layers as never, [{ name: "P", z_top: 8 }], 10);
      expect(out.added).toEqual([]);
      expect(layers.length).toBe(1);
    }
  });

  test("hostile bbox with a legit min_width appends without the bbox", () => {
    const layers = profile({ area_mm2: 100, min_width_mm: 10, perimeter_mm: 40, bbox_mm: [46, 46, 0, 0] });
    const out = fixFacingLayers(layers as never, [{ name: "P", z_top: 8 }], 10);
    expect(out.added).toEqual(["P__FACING"]);
    const f = layers[1] as unknown as { est: LayerEstimate };
    expect(f.est.bbox_mm).toBeUndefined();
    expect(f.est.perimeter_mm).toBe(40);
    expect(f.est.area_mm2).toBe(100);
  });
});

describe("translateBboxMm (layout)", () => {
  test("legit translation re-rounded to 3 dp, identical to raw shift", () => {
    expect(translateBboxMm([0.1234, 1, 30, 20], 10.00049, 5)).toEqual([10.124, 6, 40.0, 25]);
  });

  test("hostile bbox or hostile shift drops instead of shifting raw", () => {
    expect(translateBboxMm([30, 20, 0, 0], 10, 5)).toBeUndefined();
    expect(translateBboxMm([0, 0, NaN, 20], 10, 5)).toBeUndefined();
    expect(translateBboxMm([0, 0, 30, Infinity], 10, 5)).toBeUndefined();
    expect(translateBboxMm([0, 0, 30, 20], NaN, 5)).toBeUndefined();
    expect(translateBboxMm([0, 0, 30, 20], 2e6, 5)).toBeUndefined();
  });
});
