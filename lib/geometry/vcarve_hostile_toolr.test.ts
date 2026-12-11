// v426vcarvehostiletoolr: hostile toolR/step at the vcarve stats
// seam. A non-positive or non-finite tool radius (or raster inset
// / step) is not a tool: the stats must price the absent-field
// zero, never invent feed/plunges/lines from an outward offset
// (base: rect 40x60 at toolR -6 invents feed 37020.267 / 60
// plunges / 259 lines; toolR 0 invents 23908.001 / 1 / 199; a
// negative rasterInsetMm invents a 600-line raster). Reachability
// census (battery §0): buildVCarve is guarded upstream by
// makeVBit's checkDiameter throw and the only production
// vcarveFlatStats caller passes a literal radius, so this is a
// seam guard — the descriptorvcarvestats absent-field price,
// applied where the stats are produced.
//
// Run: bun test lib/geometry/vcarve_hostile_toolr.test.ts
import { describe, test, expect } from "bun:test";
import { vcarveFallbackContours, vcarveFlatStats, vcarveStripContours } from "./offset.ts";
import type { Loop, Pt } from "./loops.ts";

const poly = (arr: [number, number][]): Loop => {
  const pts: Pt[] = arr.map(([x, y]) => ({ x, y }));
  return {
    layer: "", closed: true,
    segs: pts.map((p, i) => ({ kind: "line" as const, p1: p, p2: pts[(i + 1) % pts.length]! })),
  };
};
const rect = poly([[0, 0], [40, 0], [40, 60], [0, 60]]);
const ZERO = {
  feedMm: 0, plunges: 0, acrossMm: 0, lines: 0,
  boundaryFeedMm: 0, boundaryPlunges: 0, boundarySections: [],
};

describe("vcarve stats hostile toolR (v426vcarvehostiletoolr)", () => {
  test("negative toolR prices zero, invents nothing", () => {
    expect(vcarveFlatStats(rect, -6, 0.1)).toEqual(ZERO);
  }, 60_000);

  test("zero toolR prices zero, invents nothing", () => {
    expect(vcarveFlatStats(rect, 0, 0.1)).toEqual(ZERO);
  }, 60_000);

  test("NaN toolR prices zero (already true on base)", () => {
    expect(vcarveFlatStats(rect, NaN, 0.1)).toEqual(ZERO);
  }, 60_000);

  test("negative rasterInsetMm prices zero, invents no raster", () => {
    expect(vcarveFlatStats(rect, 6, 0.1, { rasterInsetMm: -6 })).toEqual(ZERO);
  }, 60_000);

  test("negative toolR strip mode prices zero", () => {
    expect(
      vcarveFlatStats(rect, -6, 0.1, { rasterInsetMm: 6, maxInsetMm: 10.7625, boundaryLobes: true }),
    ).toEqual(ZERO);
  }, 60_000);

  test("fallback family is empty for negative toolR", () => {
    const fam = vcarveFallbackContours(rect, -6, 0.1);
    expect(fam.boundary).toEqual([]);
    expect(fam.contours).toEqual([]);
    expect(fam.supplement.lines).toEqual([]);
    expect(fam.supplement.feedMm).toBe(0);
    expect(fam.supplement.plunges).toBe(0);
  }, 60_000);

  test("strip contours are empty for negative toolR", () => {
    expect(vcarveStripContours(rect, -6, 10.7625, 0.1)).toEqual([]);
  }, 60_000);

  test("non-finite toolR/step/inset price zero and return", () => {
    // Base: toolR Infinity and step Infinity never returned
    // (60 s probe timeouts); maxInsetMm 1e9 OOM-killed the strip.
    expect(vcarveFlatStats(rect, Infinity, 0.1)).toEqual(ZERO);
    expect(vcarveFlatStats(rect, -Infinity, 0.1)).toEqual(ZERO);
    expect(vcarveFlatStats(rect, 6, Infinity)).toEqual(ZERO);
    expect(vcarveFlatStats(rect, 6, 0)).toEqual(ZERO);
    expect(vcarveFlatStats(rect, 6, -0.1)).toEqual(ZERO);
    expect(vcarveFlatStats(rect, 6, NaN)).toEqual(ZERO);
    expect(vcarveFlatStats(rect, 6, 0, { rasterInsetMm: 6 })).toEqual(ZERO);
    expect(vcarveFlatStats(rect, 6, 0.1, { rasterInsetMm: Infinity })).toEqual(ZERO);
    expect(vcarveFlatStats(rect, 6, 0.1, { rasterInsetMm: 6, maxInsetMm: Infinity })).toEqual(ZERO);
    expect(vcarveFlatStats(rect, 6, 0.1, { rasterInsetMm: 6, maxInsetMm: NaN })).toEqual(ZERO);
    expect(vcarveStripContours(rect, Infinity, 10.7625, 0.1)).toEqual([]);
    expect(vcarveFallbackContours(rect, Infinity, 0.1).contours).toEqual([]);
  }, 60_000);

  test("huge finite maxInsetMm is bounded by the loop, not the value", () => {
    // The band walk caps at the inradius bound: 139 contours
    // (insets to clearance 21 on the 40-wide rect), measured.
    expect(vcarveStripContours(rect, 6, 1e9, 0.1).length).toBe(139);
    expect(vcarveStripContours(rect, 6, 1e12, 0.1).length).toBe(139);
  }, 60_000);

  test("legit forms unmoved, hostile call leaves no state (cross-shift)", () => {
    const before = vcarveStripContours(rect, 6, 10.7625, 0.1);
    expect(before.length).toBe(48);
    expect(vcarveFlatStats(rect, -6, 0.1)).toEqual(ZERO);
    const after = vcarveStripContours(rect, 6, 10.7625, 0.1);
    expect(after).toEqual(before);
  }, 60_000);
});
