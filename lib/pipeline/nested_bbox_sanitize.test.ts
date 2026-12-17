// v426nestedbboxsanitize — nested-record bboxes (notches /
// islands / child_outers / loop_rings, incl. loop_rings[].notches
// and islands[].wall_gap_face_mm) must not translate/copy raw.
// Census (base 919b377): layout shifted notches/islands/
// loop_rings/child_outers bboxes raw (NaN/inverted/huge stored
// or hand records shifted verbatim into sheet frame), never
// shifted loop_rings[].notches[].bbox_mm or
// islands[].wall_gap_face_mm at all (local frame beside
// sheet-frame siblings), and mergeLayerEstimate concatenated
// notches/loop_rings raw and aliased. Caps mirror the
// descriptorsanitize producer guard: ordered, sides <= 10000,
// |coords| <= 1e6; degenerate zero-side boxes stand. A hostile
// required bbox drops its record (island_count then mismatches
// and the estimator guards fall back, never invented); a
// hostile optional loop_rings bbox / wall_gap_face drops only
// the key (loop_rings is positional against loop_count).
import { describe, test, expect } from "bun:test";
import {
  plausibleNestedBbox,
  translateNestedBbox,
  sanitizeNotches,
  sanitizeLoopRings,
  translateNotches,
  translateIslands,
  translateChildOuters,
  translateLoopRings,
} from "./nested_bbox.ts";
import { mergeLayerEstimate } from "./classify.ts";

const notch = (bbox: unknown) =>
  ({ width_mm: 2, mouth_mm: 2, orig_mm: 10, bbox_mm: bbox }) as never;
const ring = (bbox: unknown, notches: unknown[] = []) =>
  ({ perim_mm: 100, shrink: 6, notches, collapse_mm: 10, bbox_mm: bbox }) as never;
const island = (bbox: unknown, extra: object = {}) =>
  ({
    perim_mm: 40,
    bbox_mm: bbox,
    start_mm: [10, 10],
    outward_mm: [1, 0],
    ...extra,
  }) as never;
const child = (bbox: unknown) =>
  ({ bbox_mm: bbox, perimeter_mm: 60, shrink: 6, start_mm: [5, 5] }) as never;

describe("plausibleNestedBbox / translateNestedBbox", () => {
  test("legit + degenerate zero-side stand; hostile refuse", () => {
    expect(plausibleNestedBbox([0, 0, 30, 20])).toBe(true);
    expect(plausibleNestedBbox([5, 5, 5, 5])).toBe(true);
    expect(plausibleNestedBbox([0, 0, 10000, 10000])).toBe(true);
    for (const bad of [
      [NaN, 0, 10, 5],
      [0, 0, Infinity, 5],
      [10, 5, 0, 0], // inverted
      [0, 0, 10001, 5], // side past cap
      [0, 0, 1e9, 20],
      [-1000001, 0, -999990, 5], // coord past cap, small side
      [0, 0, 10], // bogus arity
      "bogus",
      null,
      undefined,
      [0, 0, "10", 5],
    ]) {
      expect(plausibleNestedBbox(bad)).toBe(false);
    }
  });
  test("translate: legit shifts unrounded; hostile/shift refuse", () => {
    // Exact shift (v426descriptorbbox3dp): the exact
    // nested bbox record carries through layout.
    expect(translateNestedBbox([0, 0, 30, 20], 100.1234, 50)).toEqual([
      100.1234, 50, 130.1234, 70,
    ]);
    expect(translateNestedBbox([NaN, 0, 10, 5], 100, 50)).toBeNull();
    expect(translateNestedBbox([10, 5, 0, 0], 100, 50)).toBeNull();
    expect(translateNestedBbox([0, 0, 30, 20], NaN, 50)).toBeNull();
    expect(translateNestedBbox([0, 0, 30, 20], 2e6, 0)).toBeNull();
  });
});

describe("sanitize (merge seam)", () => {
  test("notches: hostile records drop, legit copied not aliased", () => {
    const good = notch([0, 0, 4, 4]);
    const out = sanitizeNotches([good, notch([NaN, 0, 10, 5]), notch([10, 5, 0, 0])]);
    expect(out).toEqual([good]);
    expect(out[0]).not.toBe(good);
    expect((out[0] as { bbox_mm: unknown }).bbox_mm).not.toBe(
      (good as { bbox_mm: unknown }).bbox_mm,
    );
  });
  test("loop_rings: positional record stands, hostile bbox key + hostile inner notches drop", () => {
    const out = sanitizeLoopRings([
      ring([0, 0, 1e9, 20], [notch([10, 5, 0, 0]), notch([1, 1, 3, 3])]),
      ring([0, 0, 20, 20]),
    ]) as { bbox_mm?: unknown; notches: unknown[] }[];
    expect(out.length).toBe(2);
    expect(out[0]!.bbox_mm).toBeUndefined();
    expect(out[0]!.notches).toEqual([notch([1, 1, 3, 3])]);
    expect(out[1]!.bbox_mm).toEqual([0, 0, 20, 20]);
  });
  test("mergeLayerEstimate: both sides sanitized, no aliasing, legit identical", () => {
    const incomingNotch = notch([NaN, 0, 10, 5]);
    const incomingRing = ring([0, 0, 1e9, 20], [notch([10, 5, 0, 0])]);
    const e0 = {
      notches: [notch([0, 0, 4, 4]), notch([9, 9, 0, 0])],
      loop_rings: [ring([0, 0, 20, 20])],
    } as never;
    mergeLayerEstimate(e0, {
      notches: [incomingNotch, notch([20, 0, 24, 4])],
      loop_rings: [incomingRing],
    } as never);
    const e = e0 as { notches: unknown[]; loop_rings: { bbox_mm?: unknown; notches: unknown[] }[] };
    expect(e.notches).toEqual([notch([0, 0, 4, 4]), notch([20, 0, 24, 4])]);
    expect(e.loop_rings.length).toBe(2);
    expect(e.loop_rings[1]!.bbox_mm).toBeUndefined();
    expect(e.loop_rings[1]!.notches).toEqual([]);
    expect(e.loop_rings[1]).not.toBe(incomingRing);
  });
});

describe("translate (layout seam)", () => {
  test("notches/islands/child_outers: legit shift, hostile record drops", () => {
    expect(translateNotches([notch([0, 0, 4, 4]), notch([NaN, 0, 1, 1])], 100, 50)).toEqual([
      notch([100, 50, 104, 54]),
    ]);
    const isl = translateIslands(
      [island([10, 10, 20, 20]), island([20, 20, 10, 10])],
      100,
      50,
    ) as { bbox_mm: unknown; start_mm: unknown }[];
    expect(isl.length).toBe(1);
    expect(isl[0]!.bbox_mm).toEqual([110, 60, 120, 70]);
    expect(isl[0]!.start_mm).toEqual([110, 60]);
    const ch = translateChildOuters([child([0, 0, 10, 10]), child([0, 0, 1e9, 10])], 100, 50) as {
      bbox_mm: unknown;
      start_mm: unknown;
    }[];
    expect(ch.length).toBe(1);
    expect(ch[0]!.bbox_mm).toEqual([100, 50, 110, 60]);
    expect(ch[0]!.start_mm).toEqual([105, 55]);
  });
  test("islands wall_gap_face_mm shifts with the part; hostile face drops key only", () => {
    const out = translateIslands(
      [
        island([10, 10, 20, 20], { wall_gap_face_mm: [8, 10, 8, 20] }),
        island([10, 10, 20, 20], { wall_gap_face_mm: [NaN, 10, 8, 20] }),
      ],
      100,
      50,
    ) as { wall_gap_face_mm?: unknown }[];
    expect(out.length).toBe(2);
    expect(out[0]!.wall_gap_face_mm).toEqual([108, 60, 108, 70]);
    expect(out[1]!.wall_gap_face_mm).toBeUndefined();
  });
  test("loop_rings: bbox + inner notch bboxes shift; hostile bbox key drops, record stands", () => {
    const out = translateLoopRings(
      [
        ring([0, 0, 30, 20], [notch([1, 1, 3, 3])]),
        ring([30, 20, 0, 0], [notch([NaN, 0, 1, 1])]),
      ],
      100,
      50,
    ) as { bbox_mm?: unknown; notches: { bbox_mm: unknown }[] }[];
    expect(out.length).toBe(2);
    expect(out[0]!.bbox_mm).toEqual([100, 50, 130, 70]);
    expect(out[0]!.notches[0]!.bbox_mm).toEqual([101, 51, 103, 53]);
    expect(out[1]!.bbox_mm).toBeUndefined();
    expect(out[1]!.notches).toEqual([]);
  });
  test("absent/bogus lists stay absent-shaped (empty in, empty out)", () => {
    expect(translateNotches([], 100, 50)).toEqual([]);
    expect(sanitizeLoopRings([])).toEqual([]);
  });
});
