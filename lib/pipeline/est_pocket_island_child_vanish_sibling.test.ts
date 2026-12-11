// estPocketIsland rough child collapse cap has no sibling
// guard (v426pocketvanishsibling §4.4, v426islandchildvanish).
//
// A child pocket nested inside an island is priced by the
// island branch as a second ring set, capped at the child's
// collapse_mm (v426islandcollapse): a vanishing child (circle
// r3, rect 20x6 collapse 3.026 <= wallOff 3.175, EM6.35)
// prices 0. But the generator flies the child outline in the
// PARENT layer (classify adds it there) with deeperFor(parent)
// step-overcut regions, so a deeper sibling sharing the
// child's boundary rescues the k=0 ring: measured §0
// (probe ~/workspace/tmp-scratch/v426islandchildvanish/
// probe.ts, pocketRings wallOff 3.175 stepover 2.54):
//   circle r3 alone 0 rings; + deeper annulus (island = the
//     child circle, width 10) 1 ring at offset 0, length
//     18.850 = perimeter; annulus width 0.5: 1 ring 2.042;
//     allowance wallOff 3.675 + annulus: 18.850 again.
//   circle r3 + own deeper layer (region = itself): 0 rings
//     (outward march exits at once — own-deeper cannot rescue).
//   rect 20x6 + frame / south / south+north deeper: 0 rings
//     (line-shared forms never rescue — a perim bound there
//     is a phantom cap, records cannot see arc share).
//   rect 20x8 (ring 0 forms, inner vanishes) + frame: the
//     same 1 ring 30.600, no overcut — rescue is k=0 only.
// Base est incr for circ3 / rect20x6 child: 0 either way
// (estPocket takes no siblings at all on base fbc6db86;
// pocketvanishsibling's vanishStepRescuePossible is READY,
// not in this tree — composition is a stack residual).
//
// Guarded price = one bound entry at the offset-0 perimeter
// (ring length at most perim: exact for the full-extent
// circle, phantom cap for rect/polygon), priced as the child
// set's first ring (ramp + bottom flat, plunge/retract/horiz
// per level) in set order. Rescue priced only on positive
// sibling evidence: siblings undefined (hand/stored calls)
// and every far/shallow/other-part/own-deeper/outline
// control stay byte-identical (pocketvanishsibling's
// derivation, leadInTotalMm precedent); production sites
// thread the layer set. Stored five-job census: 61 layers,
// 0 child_outers / 0 islands — no stored exposure; fresh-
// classified island+child forms are the exposure.
//
// Run: bun test lib/pipeline/est_pocket_island_child_vanish_sibling.test.ts
import { describe, test, expect } from "bun:test";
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
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};

const st = toolplanSettings(CFG);
st._part_z_top = {};
// EM6.35: feed 30, plunge 10, stepover 2.54, stepdown 3.
const tool = makeEndmill(6.35, st);

// estPocket with the siblings argument this slice adds; the
// cast keeps tsc green on the base signature (M1 RED form).
const estSib = estPocket as (
  layer: PlanInputLayer,
  t: typeof tool,
  s: typeof st,
  area: number | null,
  allowance: number,
  overcut: number,
  siblings?: PlanInputLayer[],
) => number;

type Child = {
  bbox_mm: [number, number, number, number];
  perimeter_mm: number;
  shrink: number;
  start_mm: [number, number];
  collapse_mm?: number;
};

const rect = (w: number, h: number, collapse?: number): Child => ({
  bbox_mm: [50 - w / 2, 50 - h / 2, 50 + w / 2, 50 + h / 2],
  perimeter_mm: 2 * (w + h),
  shrink: 8,
  start_mm: [50 + w / 2, 50],
  ...(collapse !== undefined ? { collapse_mm: collapse } : {}),
});

const circ = (r: number, collapse?: number): Child => ({
  bbox_mm: [50 - r, 50 - r, 50 + r, 50 + r],
  perimeter_mm: Math.round(2 * Math.PI * r * 1000) / 1000,
  shrink: 6.283,
  start_mm: [50 + r, 50],
  ...(collapse !== undefined ? { collapse_mm: collapse } : {}),
});

// Outer R40 / island R25; the child sits inside the island.
// Depth 3 = one level, floor_z 10 (siblings deeper = lower).
function layer(children: Child[] = [], depth = 3): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    floor_z: 10,
    est: {
      area_mm2: 3063.053,
      perimeter_mm: 251.327,
      min_width_mm: 15,
      depth_mm: depth,
      corner_angles_deg: [],
      bbox_mm: [10, 10, 90, 90],
      shrink: 6.283,
      loop_count: 1,
      notches: [],
      island_count: 1,
      islands: [
        {
          perim_mm: 157.08,
          bbox_mm: [25, 25, 75, 75],
          start_mm: [75, 50],
          outward_mm: [1, 0],
        },
      ],
      start_mm: [90, 50],
      winding_ccw: true,
      ...(children.length ? { child_outers: children } : {}),
    },
  } as PlanInputLayer;
}

const sibling = (
  over: Partial<PlanInputLayer> & { est?: Record<string, unknown> } = {},
): PlanInputLayer =>
  ({
    layer: "POCKET_D8.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 8,
    floor_z: 5,
    est: { bbox_mm: [37, 37, 63, 63], perimeter_mm: 163.363, shrink: 6.283, loop_count: 1 },
    ...over,
  }) as PlanInputLayer;

// Deeper annulus around the child (its island is the child
// outline): bbox contains the child bbox.
const annulus = sibling();
// Deeper frame around a rect child.
const frame = sibling({
  est: { bbox_mm: [30, 37, 70, 63], perimeter_mm: 212, shrink: 8, loop_count: 1 },
});

const incr = (
  children: Child[],
  siblings?: PlanInputLayer[],
  allowance = 0,
  depth = 3,
) =>
  estSib(layer(children, depth), tool, st, null, allowance, 0, siblings) -
  estSib(layer([], depth), tool, st, null, allowance, 0, siblings);

// Bound entry, depth 3: feed (hypot(perim,3)+perim)/30 +
// plunge 5/10 + retract 8/50 + horiz from the island
// contour start (78.175,50) to the child start, /50.
// circ3 perim 18.85 start (53,50): 2.428. rect20x6 perim
// 52 start (60,50): 4.493.
describe("estPocketIsland: vanishing child beside a deeper sibling", () => {
  test("circle r3 + annulus sibling prices the offset-0 bound", () => {
    // Generator flies the 18.850 ring; base est incr 0.
    expect(incr([circ(3, 3.001)], [annulus])).toBeCloseTo(2.428, 3);
  });

  test("rect 20x6 + frame sibling prices the phantom cap", () => {
    // Generator flies 0 (line-shared); the bound caps the
    // unseeable arc-share form. Base est incr 0.
    expect(incr([rect(20, 6, 3.026)], [frame])).toBeCloseTo(4.493, 3);
  });

  test("absent collapse: bbox-vanishing circle still bounds", () => {
    // Stored child record without collapse_mm: r3 <= wallOff
    // is the vanish proof; beside a sibling the bound prices.
    expect(incr([circ(3)], [annulus])).toBeCloseTo(2.428, 3);
  });

  test("profile sibling overlapping the child bounds", () => {
    const prof = sibling({ layer: "THROUGH_CUT", operation: "profile", floor_z: undefined });
    expect(incr([circ(3, 3.001)], [prof])).toBeCloseTo(2.428, 3);
  });

  test("invalid-bbox qualifying sibling guards (cannot prove far)", () => {
    const noBox = sibling({ est: { perimeter_mm: 100, shrink: 6.283, loop_count: 1 } });
    const nanBox = sibling({
      est: { bbox_mm: [Number.NaN, 0, 10, 10], perimeter_mm: 100, shrink: 6.283, loop_count: 1 },
    });
    expect(incr([circ(3, 3.001)], [noBox])).toBeCloseTo(2.428, 3);
    expect(incr([circ(3, 3.001)], [nanBox])).toBeCloseTo(2.428, 3);
  });

  test("allowance vanish bounds (wallOff past collapse)", () => {
    // Rect 20x8 collapse 4.026, allowance 1.0: wallOff
    // 4.175, ring 0 vanishes; bound perim 56, horiz from
    // island contour start (79.175,50): 4.780.
    expect(incr([rect(20, 8, 4.026)], [frame], 1.0)).toBeCloseTo(4.780, 3);
    // Circle r3 at allowance 0.5 (wallOff 3.675): 2.438.
    expect(incr([circ(3, 3.001)], [annulus], 0.5)).toBeCloseTo(2.438, 3);
  });

  test("depth 8: bound entry at every level", () => {
    // 3 levels, first-ring drops 3/3/2, bottom flat last,
    // plunge prevDepth 0/3/6, retract 3/6/8: bound entries
    // 7.083, plus each level boundary's outer-entry horiz
    // now starts from the child start (53,50) instead of
    // the island contour (78.175,50): +25.175/50 x2 = 8.090.
    expect(incr([circ(3, 3.001)], [annulus], 0, 8)).toBeCloseTo(8.090, 3);
  });

  test("two vanishing children each bound", () => {
    // Second child start (53,50) again (same centre): its
    // horiz is from the first bound entry's start (0), so
    // incr = 2.428 + (2.428 - 25.175/50) = 4.353.
    expect(incr([circ(3, 3.001), circ(3, 3.001)], [annulus])).toBeCloseTo(4.353, 3);
  });
});

describe("estPocketIsland child vanish: controls stay byte-identical", () => {
  test("no siblings / empty siblings: vanishing child prices 0", () => {
    expect(incr([circ(3, 3.001)])).toBeCloseTo(0, 9);
    expect(incr([circ(3, 3.001)], [])).toBeCloseTo(0, 9);
    expect(incr([rect(20, 6, 3.026)], [])).toBeCloseTo(0, 9);
  });

  test("far / shallow / same-floor / other-part siblings do not guard", () => {
    const far = sibling({ est: { bbox_mm: [200, 200, 240, 240], perimeter_mm: 125.664, shrink: 6.283, loop_count: 1 } });
    const shallow = sibling({ floor_z: 15 });
    const sameFloor = sibling({ floor_z: 10 });
    const otherPart = sibling({ part: "P02" });
    const nanFloor = sibling({ floor_z: Number.NaN });
    for (const s of [far, shallow, sameFloor, otherPart, nanFloor]) {
      expect(incr([circ(3, 3.001)], [s])).toBeCloseTo(0, 9);
    }
  });

  test("own deeper layer cannot rescue (identity exemption)", () => {
    // The child's own deeper layer: bbox = child bbox,
    // perim/shrink match, loop_count 1. Generator flies 0.
    const own = sibling({
      est: { bbox_mm: [47, 47, 53, 53], perimeter_mm: 18.85, shrink: 6.283, loop_count: 1 },
    });
    expect(incr([circ(3, 3.001)], [own])).toBeCloseTo(0, 9);
  });

  test("outline profile strictly containing the layer does not guard", () => {
    const outline = sibling({
      layer: "PROFILE_THRU",
      operation: "profile",
      floor_z: undefined,
      est: { bbox_mm: [0, 0, 100, 100], perimeter_mm: 400, shrink: 8, loop_count: 1 },
    });
    expect(incr([circ(3, 3.001)], [outline])).toBeCloseTo(0, 9);
  });

  test("forming child beside a sibling prices as today", () => {
    // Circ10 incr 5.382 and inner-vanish rect20x8 3.132
    // (islandcollapse pins): k=0 forms, no bound on top.
    expect(incr([circ(10, 10.001)], [annulus])).toBeCloseTo(5.382, 3);
    expect(incr([rect(20, 8, 4.026)], [frame])).toBeCloseTo(3.132, 3);
  });

  test("absent / non-finite collapse rect keeps bbox pricing, no double bound", () => {
    // Rect 20x6 without a collapse signal prices its
    // bbox-bounded rings (3.245) beside a sibling too.
    expect(incr([rect(20, 6)], [frame])).toBeCloseTo(3.245, 3);
    expect(incr([rect(20, 6, Number.NaN)], [frame])).toBeCloseTo(3.245, 3);
    expect(incr([rect(20, 6, Number.POSITIVE_INFINITY)], [frame])).toBeCloseTo(3.245, 3);
  });

  test("hostile siblings value never invents a bound", () => {
    const bogus = incr([circ(3, 3.001)], "annulus" as unknown as PlanInputLayer[]);
    expect(Number.isFinite(bogus)).toBe(true);
    expect(bogus).toBeCloseTo(0, 9);
    const huge = sibling({
      est: { bbox_mm: [-1e6, -1e6, 1e6, 1e6], perimeter_mm: 100, shrink: 6.283, loop_count: 1 },
    });
    const v = incr([circ(3, 3.001)], [huge]);
    expect(Number.isFinite(v)).toBe(true);
    expect(v).toBeCloseTo(2.428, 3);
  });

  test("cross-shift: repeat estimate byte-identical; old stored record bounds only with siblings", () => {
    const a = estSib(layer([circ(3)]), tool, st, null, 0, 0, [annulus]);
    const b = estSib(layer([circ(3)]), tool, st, null, 0, 0, [annulus]);
    expect(a).toBe(b);
    // Pre-fix stored form (no collapse field) read without
    // threaded siblings: exactly the no-child price.
    expect(incr([circ(3)])).toBeCloseTo(0, 9);
  });
});
