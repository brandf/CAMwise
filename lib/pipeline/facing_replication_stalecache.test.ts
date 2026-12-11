// V4.26 replicationstalecache (facingreplicationceil §4.1):
// the three facing caches in toolplan.ts (facingEndsCache
// replication, facingContourCountCache, facingContourCache
// contour start) are WeakMaps keyed by est-object identity +
// tool/stepover only. Mutating an est's facing_outlines_mm
// after a call — field replacement, push, or tuple edit —
// served the stale replication (probe Dec 11, base fbc6db86:
// 20x20 rect 7 lines, field-replace with 20x60 still 7 vs
// fresh 23; push second outer still 7/1 contour vs fresh
// 14/2; tuple edit to 20x60 still 7; contour start after
// replace with rect at (50,50) still [3.175,3.175] vs fresh
// [53.175,53.175]; mutate to NaN tuple still 7 lines).
// Production writers today copy/replace before pricing
// (classify merge concatenates into a new list, fixFacingLayers
// deep-copies, stages layout translation builds a new est with
// mapped tuples), so no production mutation-after-pricing form
// was found — but the cache key must include the outlines so
// a future producer cannot silently price stale geometry.
// Cross-shift case: state carried across calls on the same
// est object. Hostile: absent/empty unchanged, bogus after
// valid never serves stale, mutate-back restores, per-tool
// keys independent.
//
// Run: bun test lib/pipeline/facing_replication_stalecache.test.ts
import { describe, test, expect } from "bun:test";
import {
  facingContourStart,
  facingFlownEntries,
  facingFlownLineCount,
  facingFlownRasterLength,
  facingRasterEnds,
  type PlanInputLayer,
} from "./toolplan.ts";

type Est = PlanInputLayer["est"];
const rect = (x0: number, y0: number, x1: number, y1: number): number[][] => [
  [0, x0, y0, x1, y0],
  [0, x1, y0, x1, y1],
  [0, x1, y1, x0, y1],
  [0, x0, y1, x0, y0],
];
const mk = (o: number[][][] | undefined): Est =>
  ({ bbox_mm: [0, 0, 100, 100], facing_outlines_mm: o }) as unknown as Est;
const R = 3.175;
const SO = 2.54;

describe("facing caches vs in-place est mutation", () => {
  test("field replacement reprices replication + entries + ends + length", () => {
    const est = mk([rect(0, 0, 20, 20)]);
    expect(facingFlownLineCount(est, R, SO)).toBe(7);
    est.facing_outlines_mm = [rect(0, 0, 20, 60)] as Est["facing_outlines_mm"];
    const fresh = mk([rect(0, 0, 20, 60)]);
    expect(facingFlownLineCount(est, R, SO)).toBe(23);
    expect(facingFlownLineCount(est, R, SO)).toBe(facingFlownLineCount(fresh, R, SO));
    expect(facingRasterEnds(est, R, SO)).toEqual(facingRasterEnds(fresh, R, SO));
    expect(facingFlownEntries(est, R, SO)).toEqual({ lines: 23, runs: 23, contours: 1 });
    expect(facingFlownRasterLength(est, R, SO)).toBe(facingFlownRasterLength(fresh, R, SO));
  });

  test("push of a second outer reprices lines and contour count", () => {
    const est = mk([rect(0, 0, 20, 20)]);
    expect(facingFlownEntries(est, R, SO)).toEqual({ lines: 7, runs: 7, contours: 1 });
    (est.facing_outlines_mm as unknown as number[][][]).push(rect(40, 0, 60, 20));
    expect(facingFlownEntries(est, R, SO)).toEqual({ lines: 14, runs: 14, contours: 2 });
    // splice back out restores the original price
    (est.facing_outlines_mm as unknown as number[][][]).pop();
    expect(facingFlownEntries(est, R, SO)).toEqual({ lines: 7, runs: 7, contours: 1 });
  });

  test("tuple edit in place reprices", () => {
    const est = mk([rect(0, 0, 20, 20)]);
    expect(facingFlownLineCount(est, R, SO)).toBe(7);
    const o = est.facing_outlines_mm as unknown as number[][][];
    o[0]![1]![4] = 60;
    o[0]![2]![2] = 60;
    o[0]![2]![4] = 60;
    o[0]![3]![2] = 60;
    expect(facingFlownLineCount(est, R, SO)).toBe(23);
  });

  test("contour start follows field replacement", () => {
    const est = mk([rect(0, 0, 20, 20)]);
    expect(facingContourStart(est, R)![0]).toBeCloseTo(3.175, 9);
    est.facing_outlines_mm = [rect(50, 50, 70, 70)] as Est["facing_outlines_mm"];
    const start = facingContourStart(est, R)!;
    expect(start[0]).toBeCloseTo(53.175, 9);
    expect(start[1]).toBeCloseTo(53.175, 9);
  });

  test("mutate to bogus after valid never serves stale; mutate back restores", () => {
    const est = mk([rect(0, 0, 20, 20)]);
    expect(facingFlownLineCount(est, R, SO)).toBe(7);
    expect(facingFlownEntries(est, R, SO)).not.toBeNull();
    est.facing_outlines_mm = [[[0, 0, 0, Number.NaN, 0]]] as Est["facing_outlines_mm"];
    expect(facingFlownLineCount(est, R, SO)).toBeNull();
    expect(facingFlownEntries(est, R, SO)).toBeNull();
    expect(facingRasterEnds(est, R, SO)).toBeNull();
    est.facing_outlines_mm = [rect(0, 0, 20, 20)] as Est["facing_outlines_mm"];
    expect(facingFlownLineCount(est, R, SO)).toBe(7);
  });

  test("absent/empty unchanged; per-tool keys independent under mutation", () => {
    const est = mk(undefined);
    expect(facingFlownLineCount(est, R, SO)).toBeNull();
    expect(facingContourStart(est, R)).toBeUndefined();
    est.facing_outlines_mm = [] as Est["facing_outlines_mm"];
    expect(facingFlownLineCount(est, R, SO)).toBeNull();
    expect(facingContourStart(est, R)).toBeUndefined();
    est.facing_outlines_mm = [rect(0, 0, 20, 20)] as Est["facing_outlines_mm"];
    const smallR = facingFlownLineCount(est, 1.5875, SO);
    expect(facingFlownLineCount(est, R, SO)).toBe(7);
    est.facing_outlines_mm = [rect(0, 0, 20, 60)] as Est["facing_outlines_mm"];
    expect(facingFlownLineCount(est, 1.5875, SO)).not.toBe(smallR);
    expect(facingFlownLineCount(est, 1.5875, SO)).toBe(
      facingFlownLineCount(mk([rect(0, 0, 20, 60)]), 1.5875, SO),
    );
    expect(facingFlownLineCount(est, R, SO)).toBe(23);
  });

  test("unmutated repeat calls are stable (cache still hits)", () => {
    const est = mk([rect(0, 0, 20, 20)]);
    const a = facingRasterEnds(est, R, SO);
    expect(facingRasterEnds(est, R, SO)).toEqual(a);
    expect(facingFlownLineCount(est, R, SO)).toBe(7);
    expect(facingFlownLineCount(est, R, SO)).toBe(7);
  });
});
