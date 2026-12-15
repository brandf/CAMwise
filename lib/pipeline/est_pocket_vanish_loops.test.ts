// Multi-loop / island / child-carrying vanishing pockets
// beside a rescue sibling (pocketvanishsibling §4.2,
// v426pocketvanishloops).
//
// Census (EM6.35, toolR 3.175, feed 30, plunge 10, depth 8):
// generator pocketRings circle r3 flies 0 rings alone, 1
// offset-0 ring (r3 arc, length = perim) with a deeper
// annulus, at wallOff 3.175 and 3.675 — per loop, so a
// two-loop layer rescues loop-by-loop (annulus at loop A
// only: A flies, B 0). A child deeper disc inside the
// parent does not rescue the parent ring, but an outside
// annulus does (child-carrying form rescues). An island
// inside the vanishing outer kills the rescue ring whole
// (island r0.5/r1/r2 + annulus: 0 rings both wallOffs) —
// the single-loop island form flies 0 beside any sibling
// and stays priced 0 (decision pin; records distinguish
// it, unlike the rect phantom cap). Rect multi-loop
// vanishing prices phantom MRR today (12.627), not 0 —
// outside this slice's zero-price forms, filed residual.
// Base estPocket: multi-circle / old-record multi /
// island / child forms all price 0 (no siblings param).
// Single-loop island/child-free is pocketvanishsibling's
// READY form, not in this tree: priced 0 here, byte-
// identical, composition at stack (disjoint forms, same
// siblings signature + rescue-evidence semantics).
//
// Model: per-loop offset-0 bound (ring length at most the
// loop perim) for each vanishing loop with positive
// rescue evidence (qualifying deeper/profile sibling bbox
// touch; undefined siblings = not threaded, byte-
// identical). Consistent loop_rings price per loop; old
// records price the merged perim split evenly across
// contours (cap, exact for equal rescued circles).
//
// Run: bun test lib/pipeline/est_pocket_vanish_loops.test.ts
import { describe, test, expect } from "bun:test";
import { pocketRings } from "../execution/toolpaths.ts";
import {
  estPocket,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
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
  tabs: { count: 4, enabled: false, length_mm: 5, thickness_mm: 1 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);
st._part_z_top = {};
const tool = makeEndmill(6.35, st);

type B = [number, number, number, number];
function layer(
  name: string,
  operation: PlanInputLayer["operation"],
  est: PlanInputLayer["est"],
  depth = 8,
  extra: Partial<PlanInputLayer> = {},
): PlanInputLayer {
  return {
    layer: name, operation, part: "P01", start_depth: 0,
    cut_depth: depth, floor_z: 10 - depth,
    est: { depth_mm: depth, ...est }, ...extra,
  };
}
const circRing = (cx: number) => ({
  perim_mm: 18.85, shrink: 6.283, notches: [], collapse_mm: 3.0,
  bbox_mm: [cx - 3, -3, cx + 3, 3] as B,
});
const multi = () => layer("POCKET", "pocket", {
  perimeter_mm: 37.7, area_mm2: 56.548, loop_count: 2, shrink: 12.566,
  inradius_mm: 3, min_width_mm: 6, bbox_mm: [-13, -3, 13, 3] as B,
  loop_rings: [circRing(-10), circRing(10)],
});
const annulus = (cx: number, depth = 12, extra: Partial<PlanInputLayer> = {}) =>
  layer("DEEP", "pocket", {
    perimeter_mm: 100, loop_count: 1, shrink: 6.283,
    bbox_mm: [cx - 8, -8, cx + 8, 8] as B,
  }, depth, extra);
// Per rescued loop: bottom flat bound/feed + per level ramp
// hypot(bound, drop)/feed + plunge (gap 5 + li*stepdown) +
// rapids (gap+levelDepth+10). Depth 8, stepdown 3.
function boundPrice(bounds: number[]): number {
  let total = 0;
  for (const bound of bounds) {
    total += bound / 30;
    for (let li = 0; li < 3; li++) {
      const levelDepth = Math.min((li + 1) * 3, 8);
      const drop = levelDepth - Math.min(li * 3, 8);
      total += Math.hypot(bound, drop) / 30;
      total += (5 + li * 3) / 10;
      total += (5 + levelDepth + 10) / 50;
    }
  }
  return total;
}
const ep = (l: PlanInputLayer, siblings?: PlanInputLayer[], allowance = 0) =>
  (estPocket as (...a: unknown[]) => number)(l, tool, st, null, allowance, 0, siblings);

describe("generator census pins", () => {
  const pts = (cx: number, r: number) =>
    Array.from({ length: 120 }, (_, i) => {
      const a = (2 * Math.PI * i) / 120;
      return { x: cx + r * Math.cos(a), y: r * Math.sin(a) };
    });
  const geom = (cx: number, islands: unknown[] = []) => ({
    loop: { layer: "L", closed: true, segs: [{ kind: "arc", c: { x: cx, y: 0 }, r: 3, a0: 0, a1: 2 * Math.PI, ccw: true }] },
    pts: pts(cx, 3), islands,
  }) as never;
  const ann = (cx: number) => [{ name: "deep", pts: pts(cx, 8), islands: [pts(cx, 3)] }] as never;
  test("per-loop rescue: annulus at A rescues A only, both wallOffs", () => {
    for (const wallOff of [3.175, 3.675]) {
      expect(pocketRings(geom(-10), wallOff, 2.54, 3.175).rings.length).toBe(0);
      expect(pocketRings(geom(-10), wallOff, 2.54, 3.175, 3.175, ann(-10)).rings.length).toBe(1);
      expect(pocketRings(geom(10), wallOff, 2.54, 3.175, 3.175, ann(-10)).rings.length).toBe(0);
    }
  });
  test("island inside vanishing outer: rescue ring clipped whole (0)", () => {
    for (const r of [0.5, 1, 2]) {
      const isl = [{ loop: { layer: "I", closed: true, segs: [{ kind: "arc", c: { x: 0, y: 0 }, r, a0: 0, a1: 2 * Math.PI, ccw: true }] }, pts: pts(0, r) }];
      expect(pocketRings(geom(0, isl), 3.175, 2.54, 3.175, 3.175, ann(0)).rings.length).toBe(0);
    }
  });
  test("child deeper disc alone no rescue; outside annulus rescues", () => {
    const child = [{ name: "child", pts: pts(0, 2), islands: [] }] as never;
    expect(pocketRings(geom(0), 3.175, 2.54, 3.175, 3.175, child).rings.length).toBe(0);
    const both = [...(ann(0) as never[]), ...(child as never[])] as never;
    expect(pocketRings(geom(0), 3.175, 2.54, 3.175, 3.175, both).rings.length).toBe(1);
  });
});

describe("estPocket multi-loop vanish beside rescue sibling", () => {
  test("both loops rescued: sum of per-loop bounds", () => {
    expect(ep(multi(), [annulus(-10), annulus(10)])).toBeCloseTo(boundPrice([18.85, 18.85]), 9);
  });
  test("one loop rescued: that loop's bound only", () => {
    expect(ep(multi(), [annulus(-10)])).toBeCloseTo(boundPrice([18.85]), 9);
  });
  test("rough allowance 0.5: same bound", () => {
    expect(ep(multi(), [annulus(-10), annulus(10)], 0.5)).toBeCloseTo(boundPrice([18.85, 18.85]), 9);
  });
  test("no sibling / not threaded / far / shallow / other-part: 0", () => {
    expect(ep(multi(), [])).toBe(0);
    expect(ep(multi(), undefined)).toBe(0);
    expect(ep(multi(), [annulus(100)])).toBe(0);
    expect(ep(multi(), [annulus(-10, 4), annulus(10, 4)])).toBe(0);
    expect(ep(multi(), [annulus(-10, 12, { part: "P02" })])).toBe(0);
  });
  test("old record (no loop_rings): merged bound split across contours; cross-shift unmutated", () => {
    const old = layer("POCKET", "pocket", {
      perimeter_mm: 37.7, area_mm2: 56.548, loop_count: 2, shrink: 12.566,
      min_width_mm: 6, bbox_mm: [-13, -3, 13, 3] as B,
    });
    const before = JSON.stringify(old);
    expect(ep(old, [annulus(-10)])).toBeCloseTo(boundPrice([18.85, 18.85]), 9);
    expect(ep(old, [])).toBe(0);
    expect(ep(old, [annulus(-10)])).toBeCloseTo(boundPrice([18.85, 18.85]), 9);
    expect(JSON.stringify(old)).toBe(before);
  });
  test("bogus loop_rings (sum mismatch / NaN perim): merged cap, finite", () => {
    const bad = multi();
    (bad.est.loop_rings as { perim_mm: number }[])[0]!.perim_mm = 999;
    expect(ep(bad, [annulus(-10)])).toBeCloseTo(boundPrice([18.85, 18.85]), 9);
    const nan = multi();
    (nan.est.loop_rings as { perim_mm: number }[])[0]!.perim_mm = NaN;
    const got = ep(nan, [annulus(-10)]);
    expect(Number.isFinite(got)).toBe(true);
    expect(got).toBeCloseTo(boundPrice([18.85, 18.85]), 9);
  });
});

describe("child-carrying and island forms", () => {
  const child = () => layer("POCKET", "pocket", {
    perimeter_mm: 18.85, area_mm2: 28.274, loop_count: 1, shrink: 6.283,
    inradius_mm: 3, min_width_mm: 6, bbox_mm: [-3, -3, 3, 3] as B,
    child_outers: [{ perimeter_mm: 12.566, shrink: 6.283, collapse_mm: 2, bbox_mm: [-2, -2, 2, 2] as B, start_mm: [2, 0] }],
    loop_rings: [circRing(0)],
  } as PlanInputLayer["est"]);
  const island = () => layer("POCKET", "pocket", {
    perimeter_mm: 18.85, area_mm2: 25.133, loop_count: 1, shrink: 6.283,
    inradius_mm: 3, min_width_mm: 6, bbox_mm: [-3, -3, 3, 3] as B,
    island_count: 1,
    islands: [{ perim_mm: 6.283, bbox_mm: [-1, -1, 1, 1] as B, start_mm: [1, 0], outward_mm: [1, 0] }],
    loop_rings: [circRing(0)],
  } as PlanInputLayer["est"]);
  test("child-carrying + annulus: perim bound; without: 0", () => {
    expect(ep(child(), [annulus(0)])).toBeCloseTo(boundPrice([18.85]), 9);
    expect(ep(child(), [])).toBe(0);
    expect(ep(child(), undefined)).toBe(0);
  });
  test("island-carrying + annulus: 0 (decision pin, generator flies 0)", () => {
    expect(ep(island(), [annulus(0)])).toBe(0);
    expect(ep(island(), [])).toBe(0);
  });
  test("single-loop island/child-free: sibling bound prices (cohort H union)", () => {
    const single = layer("POCKET", "pocket", {
      perimeter_mm: 18.85, area_mm2: 28.274, loop_count: 1, shrink: 6.283,
      inradius_mm: 3, min_width_mm: 6, bbox_mm: [-3, -3, 3, 3] as B,
      loop_rings: [circRing(0)],
    });
    expect(ep(single, [annulus(0)])).toBeCloseTo(6.172676, 6); // pocketvanishsibling bound, unioned
  });
});

describe("hostile", () => {
  test("NaN/huge perim, NaN depth, non-array siblings: finite, no invented bound", () => {
    const nanP = multi(); nanP.est.perimeter_mm = NaN;
    expect(Number.isFinite(ep(nanP, [annulus(-10)]))).toBe(true);
    const huge = multi(); huge.est.perimeter_mm = 1e12;
    expect(Number.isFinite(ep(huge, [annulus(-10)]))).toBe(true);
    const nanD = multi(); nanD.est.depth_mm = NaN; nanD.cut_depth = NaN;
    expect(ep(nanD, [annulus(-10)])).toBe(0);
    expect(ep(multi(), "nope" as never)).toBe(0);
    expect(ep(multi(), [null, 42, {}] as never)).toBe(0);
  });
  test("non-vanishing multi-loop unchanged by siblings", () => {
    const big = layer("POCKET", "pocket", {
      perimeter_mm: 251.327, area_mm2: 2513.27, loop_count: 2, shrink: 12.566,
      inradius_mm: 20, min_width_mm: 40, bbox_mm: [-30, -20, 30, 20] as B,
      loop_rings: [
        { perim_mm: 125.664, shrink: 6.283, notches: [], collapse_mm: 20, bbox_mm: [-30, -20, 0, 20] as B },
        { perim_mm: 125.664, shrink: 6.283, notches: [], collapse_mm: 20, bbox_mm: [0, -20, 30, 20] as B },
      ],
    });
    expect(ep(big, [annulus(-10)])).toBe(ep(big, undefined));
    expect(ep(big, undefined)).toBeGreaterThan(0);
  });
});
