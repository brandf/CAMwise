// Vanishing pocket/profile/child forms beside a deeper
// sibling (vanishstepedge §4.2/§4.3, v426pocketvanishsibling).
//
// The F13 step overcut rescues a whole-arc vanishing loop
// surrounded by a deeper annulus: generator pocketRings
// (EM6.35, toolR 3.175) circle r3 flies 0 rings alone and
// 1 ring (offset 0, length = perim) with an annulus sibling,
// at wallOff 3.175 and at the rough-allowance wallOff 3.675;
// a rect 20x6 with a deeper south/both-walls sibling flies
// 0 (line-shared forms never rescue). But estPocket's
// no-ring/inradius guards returned 0 with no siblings
// parameter, estFinish's child-outer collapse drop ignored
// siblings, and estProfile priced a phantom entry bundle
// for a vanishing through-cut (buildProfile takes no deeper
// regions, so no sibling can rescue it — it flies 0).
//
// Planner reachability: single-pass circle vanish is
// unreachable (fits r >= toolR+0.25, overcut wallOff = r-0.01
// forms the ring) and finishVariant's min-width gate keeps
// its rough ring formed, but the bull-nose rough allowance
// has no min-width gate — a fitting circle r in
// [toolR+0.25, toolR+0.5) vanishes at wallOff toolR+0.5 and
// an annulus sibling rescues it live. Stored five-job
// census: 61 layers, 0 loop_rings/child_outers/islands/
// inradius — exposure is fresh-classified/hand ests plus
// that bull-nose form; production call sites thread layers.
//
// Model: rescue priced only on positive sibling evidence
// (siblings undefined = not threaded, byte-identical hand
// calls; the leadInTotalMm precedent). A qualifying sibling
// (same part, profile or strictly deeper pocket — the
// generator's deeperFor) whose bbox touches/overlaps/
// contains the loop bbox (invalid bbox guards; own-deeper
// identity and outline profile exempt) blocks the vanish
// drop and prices the offset-0 bound: ring length at most
// perim, exact for the full-extent circle, phantom cap for
// rect/polygon forms records cannot distinguish.
// estProfile: all-loops-proven-vanishing through-cut
// prices 0 (no generator rescue exists to thread).
//
// Run: bun test lib/pipeline/est_pocket_vanish_sibling.test.ts
import { describe, test, expect } from "bun:test";
import { pocketRings } from "../execution/toolpaths.ts";
import {
  estPocket,
  estProfile,
  estFinish,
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
const tool = makeEndmill(6.35, st); // feed 30, plunge 10, toolR 3.175

type B = [number, number, number, number];
function layer(
  name: string,
  operation: PlanInputLayer["operation"],
  est: PlanInputLayer["est"],
  depth = 8,
  extra: Partial<PlanInputLayer> = {},
): PlanInputLayer {
  return {
    layer: name,
    operation,
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    floor_z: 10 - depth,
    est: { depth_mm: depth, ...est },
    ...extra,
  };
}
// Vanishing circle r3: perim 18.850, collapse/inradius 3.0.
const circEst = {
  perimeter_mm: 18.85,
  area_mm2: 28.274,
  loop_count: 1,
  shrink: 6.283,
  inradius_mm: 3,
  min_width_mm: 6,
  bbox_mm: [-3, -3, 3, 3] as B,
  loop_rings: [
    { perim_mm: 18.85, shrink: 6.283, notches: [], collapse_mm: 3.0, bbox_mm: [-3, -3, 3, 3] as B },
  ],
};
const circPocket = () => layer("POCKET", "pocket", structuredClone(circEst));
// Deeper annulus sibling surrounding the circle.
const annulus = (depth = 12, bbox: B = [-8, -8, 8, 8], extra: Partial<PlanInputLayer> = {}) =>
  layer("DEEP", "pocket", { perimeter_mm: 100, loop_count: 1, shrink: 6.283, bbox_mm: bbox }, depth, extra);
// Rough bound: per level ramp hypot(bound, drop) at feed +
// plunge (gap 5 + li*stepdown) + rapids (gap+levelDepth+10),
// plus the bottom flat bound/feed. Depth 8, stepdown 3.
function roughBound(bound: number): number {
  let total = bound / 30;
  for (let li = 0; li < 3; li++) {
    const levelDepth = Math.min((li + 1) * 3, 8);
    const drop = levelDepth - Math.min(li * 3, 8);
    total += Math.hypot(bound, drop) / 30;
    total += (5 + li * 3) / 10;
    total += (5 + levelDepth + 10) / 50;
  }
  return total;
}

describe("generator: whole-arc vanish rescue (census pins)", () => {
  const circlePts = (r: number) =>
    Array.from({ length: 120 }, (_, i) => {
      const a = (2 * Math.PI * i) / 120;
      return { x: r * Math.cos(a), y: r * Math.sin(a) };
    });
  const geom = {
    loop: { layer: "L", closed: true, segs: [{ kind: "arc", c: { x: 0, y: 0 }, r: 3, a0: 0, a1: 2 * Math.PI, ccw: true }] },
    pts: circlePts(3),
    islands: [],
  } as never;
  const ann = [{ name: "deep", pts: circlePts(8), islands: [circlePts(3)] }] as never;
  test("circle r3: 0 rings alone, 1 ring with annulus, both wallOffs", () => {
    for (const wallOff of [3.175, 3.675]) {
      expect(pocketRings(geom, wallOff, 2.54, 3.175).rings.length).toBe(0);
      expect(pocketRings(geom, wallOff, 2.54, 3.175, 3.175, ann).rings.length).toBe(1);
    }
  });
  test("rect 20x6 deeper south/both: 0 rings (no line rescue)", () => {
    const rect = {
      loop: {
        layer: "L", closed: true,
        segs: [
          { kind: "line", p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 } },
          { kind: "line", p1: { x: 20, y: 0 }, p2: { x: 20, y: 6 } },
          { kind: "line", p1: { x: 20, y: 6 }, p2: { x: 0, y: 6 } },
          { kind: "line", p1: { x: 0, y: 6 }, p2: { x: 0, y: 0 } },
        ],
      },
      pts: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 6 }, { x: 0, y: 6 }],
      islands: [],
    } as never;
    const south = [{ name: "d", pts: [{ x: 0, y: -10 }, { x: 20, y: -10 }, { x: 20, y: 0 }, { x: 0, y: 0 }] }] as never;
    expect(pocketRings(rect, 3.175, 2.54, 3.175, 3.175, south).rings.length).toBe(0);
  });
});

describe("estPocket: vanishing rough beside deeper sibling", () => {
  test("circle + annulus: offset-0 bound, not 0", () => {
    expect(estPocket(circPocket(), tool, st, null, 0, 0, [annulus()])).toBeCloseTo(roughBound(18.85), 9);
  });
  test("circle + annulus at rough allowance 0.5: same bound", () => {
    expect(estPocket(circPocket(), tool, st, null, 0.5, 0, [annulus()])).toBeCloseTo(roughBound(18.85), 9);
  });
  test("all-vanishing, known no sibling: still 0", () => {
    expect(estPocket(circPocket(), tool, st, null, 0, 0, [])).toBe(0);
  });
  test("siblings not threaded (undefined): byte-identical 0", () => {
    expect(estPocket(circPocket(), tool, st)).toBe(0);
  });
  test("far / shallow / same-floor / other-part / NaN-floor: 0", () => {
    expect(estPocket(circPocket(), tool, st, null, 0, 0, [annulus(12, [100, 100, 116, 116])])).toBe(0);
    expect(estPocket(circPocket(), tool, st, null, 0, 0, [annulus(4)])).toBe(0);
    expect(estPocket(circPocket(), tool, st, null, 0, 0, [annulus(8)])).toBe(0);
    expect(estPocket(circPocket(), tool, st, null, 0, 0, [annulus(12, [-8, -8, 8, 8], { part: "P02" })])).toBe(0);
    expect(estPocket(circPocket(), tool, st, null, 0, 0, [annulus(12, [-8, -8, 8, 8], { floor_z: NaN })])).toBe(0);
  });
  test("profile sibling sharing the outline bbox: bound; outline profile: 0", () => {
    const shared = layer("THROUGH_CUT", "profile", { perimeter_mm: 18.85, loop_count: 1, shrink: 6.283, bbox_mm: [-3, -3, 3, 3] as B }, 12);
    expect(estPocket(circPocket(), tool, st, null, 0, 0, [shared])).toBeCloseTo(roughBound(18.85), 9);
    const outline = layer("PROFILE_THRU", "profile", { perimeter_mm: 400, loop_count: 1, shrink: 6.283, bbox_mm: [-50, -50, 50, 50] as B }, 12);
    expect(estPocket(circPocket(), tool, st, null, 0, 0, [outline])).toBe(0);
  });
  test("own deeper layer identity: 0 (march exits, generator flies 0)", () => {
    const own = layer("DEEPER", "pocket", structuredClone(circEst), 12);
    expect(estPocket(circPocket(), tool, st, null, 0, 0, [own])).toBe(0);
  });
  test("invalid sibling bbox guards; huge sibling bbox prices only the bound", () => {
    const noBox = layer("DEEP", "pocket", { perimeter_mm: 100, loop_count: 1, shrink: 6.283 }, 12);
    expect(estPocket(circPocket(), tool, st, null, 0, 0, [noBox])).toBeCloseTo(roughBound(18.85), 9);
    expect(estPocket(circPocket(), tool, st, null, 0, 0, [annulus(12, [-1e5, -1e5, 1e5, 1e5])])).toBeCloseTo(roughBound(18.85), 9);
  });
  test("rect vanishing beside touching sibling: bound cap (generator 0)", () => {
    const rect = layer("POCKET", "pocket", {
      perimeter_mm: 52, area_mm2: 120, loop_count: 1, shrink: 8,
      inradius_mm: 3, min_width_mm: 6, bbox_mm: [0, 0, 20, 6] as B,
      loop_rings: [{ perim_mm: 52, shrink: 8, notches: [], collapse_mm: 3.0, bbox_mm: [0, 0, 20, 6] as B }],
    });
    const south = layer("DEEP", "pocket", { perimeter_mm: 60, loop_count: 1, shrink: 8, bbox_mm: [0, -10, 20, 0] as B }, 12);
    expect(estPocket(rect, tool, st, null, 0, 0, [south])).toBeCloseTo(roughBound(52), 9);
    expect(estPocket(rect, tool, st, null, 0, 0, [])).toBe(0);
  });
  test("old stored record (no loop_rings/inradius) + annulus: bound; cross-shift reuse unmutated", () => {
    const old = layer("POCKET", "pocket", {
      perimeter_mm: 18.85, area_mm2: 28.274, loop_count: 1, shrink: 6.283,
      min_width_mm: 6, bbox_mm: [-3, -3, 3, 3] as B,
    });
    const before = JSON.stringify(old);
    expect(estPocket(old, tool, st, null, 0, 0, [annulus()])).toBeCloseTo(roughBound(18.85), 9);
    // Cross-shift: the same record carried into a run whose
    // sibling set has no rescue prices 0 again, unmutated.
    expect(estPocket(old, tool, st, null, 0, 0, [])).toBe(0);
    expect(JSON.stringify(old)).toBe(before);
  });
  test("hostile perim/depth never invents a bound", () => {
    const nanPerim = layer("POCKET", "pocket", { ...structuredClone(circEst), perimeter_mm: NaN });
    // Descriptor guard sanitizes NaN perim to the bbox rect
    // perim (24); the bound prices that, never NaN/explosion.
    expect(estPocket(nanPerim, tool, st, null, 0, 0, [annulus()])).toBeCloseTo(roughBound(24), 9);
    const zeroDepth = layer("POCKET", "pocket", structuredClone(circEst), 0);
    expect(estPocket(zeroDepth, tool, st, null, 0, 0, [annulus()])).toBe(0);
  });
  test("non-vanishing pocket beside annulus: byte-identical", () => {
    const big = layer("POCKET", "pocket", {
      perimeter_mm: 240, area_mm2: 2000, loop_count: 1, shrink: 8,
      inradius_mm: 10, min_width_mm: 20, bbox_mm: [0, 0, 100, 20] as B,
    });
    expect(estPocket(big, tool, st, null, 0, 0, [annulus()])).toBe(estPocket(big, tool, st));
  });
});

describe("estProfile: vanishing through-cut prices 0 (no rescue exists)", () => {
  test("circle r3 through-cut: 0, not the phantom bundle", () => {
    expect(estProfile(layer("THROUGH_CUT", "profile", structuredClone(circEst)), tool, st)).toBe(0);
  });
  test("rect 20x6 through-cut (collapse-proven): 0", () => {
    const rect = layer("THROUGH_CUT", "profile", {
      perimeter_mm: 52, loop_count: 1, shrink: 8, inradius_mm: 3,
      min_width_mm: 6, bbox_mm: [0, 0, 20, 6] as B,
      loop_rings: [{ perim_mm: 52, shrink: 8, notches: [], collapse_mm: 3.0, bbox_mm: [0, 0, 20, 6] as B }],
    });
    expect(estProfile(rect, tool, st)).toBe(0);
  });
  test("multi-loop all-vanishing (consistent records): 0", () => {
    const multi = layer("THROUGH_CUT", "profile", {
      perimeter_mm: 104, loop_count: 2, shrink: 16,
      loop_rings: [
        { perim_mm: 52, shrink: 8, notches: [], collapse_mm: 3.0, bbox_mm: [0, 0, 20, 6] as B },
        { perim_mm: 52, shrink: 8, notches: [], collapse_mm: 3.0, bbox_mm: [30, 0, 50, 6] as B },
      ],
    });
    expect(estProfile(multi, tool, st)).toBe(0);
  });
  test("forming through-cut unchanged; outer profile unchanged", () => {
    const slot = layer("THROUGH_CUT", "profile", { perimeter_mm: 96, loop_count: 1, shrink: 8 });
    expect(estProfile(slot, tool, st)).toBeGreaterThan(0);
    const outer = layer("PROFILE_THRU", "profile", structuredClone(circEst));
    expect(estProfile(outer, tool, st)).toBeGreaterThan(0);
  });
  test("body+tab pinch collapse without bbox bound: lobe flies, prices as today", () => {
    // collapse 5.023 <= wallOff 6.35 (EM12.7) is the tab
    // pinch; the 60x40 body lobe flies (true contour
    // 150.71) — collapse alone must not zero estProfile.
    const tab = layer("THROUGH_CUT", "profile", {
      perimeter_mm: 240, loop_count: 1, shrink: 8, min_width_mm: 60,
      loop_rings: [{ perim_mm: 240, shrink: 8, notches: [], collapse_mm: 5.023 }],
    }, 6);
    expect(estProfile(tab, makeEndmill(12.7, st), st)).toBeGreaterThan(0);
  });
  test("bogus collapse record proves nothing: prices as today", () => {
    const bogus = layer("THROUGH_CUT", "profile", {
      perimeter_mm: 96, loop_count: 1, shrink: 8,
      loop_rings: [{ perim_mm: 96, shrink: 8, notches: [], collapse_mm: NaN }],
    });
    const plain = layer("THROUGH_CUT", "profile", { perimeter_mm: 96, loop_count: 1, shrink: 8 });
    expect(estProfile(bogus, tool, st)).toBe(estProfile(plain, tool, st));
  });
});

describe("estFinish: vanishing child beside deeper sibling", () => {
  const parentEst = (child: NonNullable<PlanInputLayer["est"]["child_outers"]>[number]) => ({
    perimeter_mm: 240, loop_count: 1, shrink: 8, bbox_mm: [-50, -50, 50, 50] as B,
    child_outers: [child],
  });
  const vanishChild = {
    perimeter_mm: 18.85, shrink: 6.283, collapse_mm: 3.0,
    bbox_mm: [-3, -3, 3, 3] as B, start_mm: [3, 0] as [number, number],
  };
  // Bound flat+helical at feed + one extra entry bundle 0.960.
  const childBound = (18.85 + Math.hypot(18.85, 8)) / 30 + 0.96;
  const noChild = () =>
    estFinish(layer("POCKET", "pocket", { perimeter_mm: 240, loop_count: 1, shrink: 8, bbox_mm: [-50, -50, 50, 50] as B }), tool, st, []);
  test("child + annulus: bound increment, not dropped", () => {
    const got = estFinish(layer("POCKET", "pocket", parentEst(vanishChild)), tool, st, [annulus()]);
    expect(got - noChild()).toBeCloseTo(childBound, 9);
  });
  test("child, known no sibling / far / shallow: dropped as today", () => {
    for (const sibs of [[], [annulus(12, [100, 100, 116, 116])], [annulus(4)]]) {
      const got = estFinish(layer("POCKET", "pocket", parentEst(vanishChild)), tool, st, sibs);
      expect(got).toBeCloseTo(noChild(), 9);
    }
  });
  test("child, siblings not threaded: byte-identical drop", () => {
    const got = estFinish(layer("POCKET", "pocket", parentEst(vanishChild)), tool, st);
    expect(got).toBeCloseTo(noChild(), 9);
  });
  test("child contour <= 0 without collapse record + annulus: bound", () => {
    const { collapse_mm: _drop, ...noCollapse } = vanishChild;
    const got = estFinish(layer("POCKET", "pocket", parentEst(noCollapse)), tool, st, [annulus()]);
    expect(got - noChild()).toBeCloseTo(childBound, 9);
    const dropped = estFinish(layer("POCKET", "pocket", parentEst(noCollapse)), tool, st, []);
    expect(dropped).toBeCloseTo(noChild(), 9);
  });
  test("attributed clip path: vanishing child beside annulus prices bound", () => {
    // Loop 0 clipped by its island (gap 5 < dia), loop 1
    // clean, vanishing child at origin + annulus sibling.
    const est = {
      perimeter_mm: 640, loop_count: 2, shrink: 16,
      bbox_mm: [-50, -50, 250, 250] as B,
      island_count: 1,
      islands: [{
        perim_mm: 280, bbox_mm: [105, 105, 195, 195] as B,
        start_mm: [195, 150] as [number, number], outward_mm: [1, 0] as [number, number],
        loop_index: 0,
      }],
      loop_rings: [
        { perim_mm: 400, shrink: 8, notches: [], collapse_mm: 9999, bbox_mm: [100, 100, 200, 200] as B },
        { perim_mm: 240, shrink: 8, notches: [], collapse_mm: 9999, bbox_mm: [-40, -40, 60, -20] as B },
      ],
      child_outers: [vanishChild],
    };
    const got = estFinish(layer("POCKET", "pocket", est), tool, st, [annulus()]);
    // Clean loop contour 214.6 flat+helical, child bound
    // flat+helical, two entered bundles (gap/plunge +
    // approach + inter-contour + retract = 0.96 each extra).
    const clean = (214.6 + Math.hypot(214.6, 8)) / 30;
    const child = (18.85 + Math.hypot(18.85, 8)) / 30;
    expect(got).toBeCloseTo(clean + child + 2 * 0.96, 9);
  });
});
