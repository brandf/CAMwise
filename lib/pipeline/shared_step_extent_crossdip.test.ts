// Shared-step extent sampling: the best-of-regions extent
// (max of piecewise-linear region extents) attains its
// segment minimum at a cross-region extent-line crossing
// that neither the 0.25 grid nor region-vertex projections
// sample (v426stepextentsample §4.2, v426extentcrossdip).
//
// islandSharedStepMm takes the minimum extent over each
// inset segment on a <=0.25 mm grid less 0.1 slack. Two
// deeper regions sharing the proving face whose far walls
// slope toward each other cross between grid points; the
// sampled min overstates the true min by slope x phase
// (up to slope x 0.125), beyond the slack for steep walls.
// Census §0 (battery_v426extentcrossdip_2026-12-11.log,
// probe ~/workspace/tmp-scratch/v426extentcrossdip/; host
// rect [20,20,80,80], island [55,40,75,60] right gap 5,
// two regions sharing face x=80, far walls slope +-k
// crossing at extent E, y=yc):
//   k=8 E=4 yc=50.125 (between grid y=50/50.25): pair
//     extent 4.9, true min 4 (3.9 with slack) — BR9.53
//     (need dia-0.01-gap = 4.515) admitted on a proof
//     false at the crossing;
//   k=16: 5.9 vs 3.9; k=4: 4.4; k=2: 4.15; k=1: 4.025
//     (miss slope x 0.125, slack covers only k <= 0.8);
//   on-grid yc=50 / 50.25: 3.9 exact — phase decides;
//   k=8 E=1: 1.9 vs true 0.9 (BR6.35 need 1.34 phantom).
// Controls: rect sibling 19.9, triangle pair list exact,
// either crossing region alone emits nothing (extent
// falls to 0 at one end). Stored five-job census: 0
// shared_step records in stored jobs — production delta
// zero; classifier-emitted form.
//
// Run: bun test lib/pipeline/shared_step_extent_crossdip.test.ts
import { describe, test, expect } from "bun:test";
import { islandSharedStepMm } from "./classify.ts";
import type { ClassSeg } from "../geometry/index.ts";
import {
  planTools,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";

const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg =>
  ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
const rectSegs = (x0: number, y0: number, x1: number, y1: number) => [
  line(x0, y0, x1, y0), line(x1, y0, x1, y1),
  line(x1, y1, x0, y1), line(x0, y1, x0, y0),
];
const pts = (list: [number, number][]) => list.map(([x, y]) => ({ x, y }));
const outer = rectSegs(20, 20, 80, 80);
const island = rectSegs(55, 40, 75, 60);
const sibOuter = pts([[80, 20], [140, 20], [140, 80], [80, 80]]);
// Two regions sharing face x=80; far walls slope +-k in
// extent vs y, crossing at extent E, y=yc.
const crossing = (k: number, e: number, yc: number) => [
  { poly: pts([[80, 20], [80, 80], [140, 80],
      [80 + e + 2 * k, yc + 2], [80 + e, yc], [80, yc - e / k]]),
    innerPolys: [] },
  { poly: pts([[80, 80], [80, 20], [140, 20],
      [80 + e + 2 * k, yc - 2], [80 + e, yc], [80, yc + e / k]]),
    innerPolys: [] },
];
const maxExtent = (regions: Parameters<typeof islandSharedStepMm>[2]) => {
  const pairs = islandSharedStepMm(outer, island, regions);
  return pairs === null ? null : Math.max(...pairs.map((p) => p[4]));
};

describe("classifier: extent min sees cross-region crossing dips", () => {
  test("between-grid crossing: pair extent is the true min less slack", () => {
    expect(maxExtent(crossing(8, 4, 50.125))).toBeCloseTo(3.9, 3);
    expect(maxExtent(crossing(16, 4, 50.125))).toBeCloseTo(3.9, 3);
    expect(maxExtent(crossing(4, 4, 50.125))).toBeCloseTo(3.9, 3);
    expect(maxExtent(crossing(2, 4, 50.125))).toBeCloseTo(3.9, 3);
    expect(maxExtent(crossing(8, 1, 50.125))).toBeCloseTo(0.9, 3);
    expect(maxExtent(crossing(8, 4.4, 50.125))).toBeCloseTo(4.3, 3);
    // Off-centre phase: miss is slope x distance to grid.
    expect(maxExtent(crossing(8, 4, 50.06))).toBeCloseTo(3.9, 3);
  });

  test("controls unmoved: on-grid crossing, rect, triangle, single region", () => {
    expect(maxExtent(crossing(8, 4, 50))).toBeCloseTo(3.9, 3);
    expect(maxExtent(crossing(8, 4, 50.25))).toBeCloseTo(3.9, 3);
    expect(maxExtent([{ poly: sibOuter, innerPolys: [] }]))
      .toBeCloseTo(19.9, 3);
    expect(islandSharedStepMm(outer, island, [
      { poly: pts([[80, 20], [80, 80], [140, 50]]), innerPolys: [] },
    ])).toEqual([
      [80, 20.5, 80, 79.5, 0.9, 20],
      [80, 21, 80, 79, 1.9, 20],
      [80, 22, 80, 78, 3.9, 20],
      [80, 24, 80, 76, 7.9, 20],
      [80, 28, 80, 72, 15.9, 20],
      [80, 36, 80, 64, 19.9, 20],
    ]);
    // Either crossing region alone: extent falls to 0 at
    // one end of every inset segment, nothing emitted.
    expect(islandSharedStepMm(outer, island,
      [crossing(8, 4, 50.125)[0]!])).toBeNull();
    expect(islandSharedStepMm(outer, island,
      [crossing(8, 4, 50.125)[1]!])).toBeNull();
  });

  test("hostile region geometry invents no pair", () => {
    const nan = maxExtent([{
      poly: sibOuter,
      innerPolys: [pts([[Number.NaN, 50], [92, 50], [92, 51]])],
    }, ...crossing(8, 4, 50.125)]);
    expect(nan === null || nan <= 19.9).toBe(true);
    expect(islandSharedStepMm(outer, island, [])).toBeNull();
    expect(maxExtent([{ poly: sibOuter, innerPolys: [[]] },
      { poly: sibOuter, innerPolys: [[]] }])).toBeCloseTo(19.9, 3);
  });

  test("dense multi-region wires stay correct", () => {
    const wire = (cx: number, n: number) => pts(
      Array.from({ length: n }, (_, i) => {
        const a = (i / n) * 2 * Math.PI;
        return [cx + 5 * Math.cos(a), 50 + 5 * Math.sin(a)] as
          [number, number];
      }));
    expect(maxExtent([
      { poly: sibOuter, innerPolys: [wire(95, 500)] },
      { poly: pts([[80, 20], [130, 20], [130, 80], [80, 80]]),
        innerPolys: [wire(105, 500)] },
    ])).toBeCloseTo(19.9, 3);
  });
});

// Planner acceptance: emitted pairs for the k=8 E=4
// crossing (true extent 4 < BR9.53 need 4.515, > BR6.35
// need 1.34) must refuse BR9.53 and admit BR6.35.
const CFG: ToolplanConfig = {
  feed_mm_s: null,
  finish_allowance_mm: 0.5,
  finish_corners: true,
  max_corner_radius_mm: null,
  max_plans: 10,
  plunge_mm_s: null,
  spindle_rpm: 20000,
  standard_endmills_in: [0.375, 0.25, 0.1875],
  standard_endmills_mm: [],
  stepdown_mm: 3,
  stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);
type Pair = [number, number, number, number, number, number];
function hostWith(pairs: Pair[]): PlanInputLayer {
  return {
    layer: "POCKET_D4.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 4, floor_z: 4,
    est: {
      depth_mm: 4, area_mm2: 3600, min_width_mm: 60,
      perimeter_mm: 240, corner_radius_mm: 0,
      floor_fillet_radius_mm: 2,
      shrink: 8, loop_count: 1,
      bbox_mm: [20, 20, 80, 80],
      loop_rings: [{
        perim_mm: 240, shrink: 8, collapse_mm: 30, notches: [],
        bbox_mm: [20, 20, 80, 80] as [number, number, number, number],
      }],
      island_count: 1,
      islands: [{
        perim_mm: 80, bbox_mm: [55, 40, 75, 60] as [number, number, number, number],
        start_mm: [75, 50], outward_mm: [1, 0],
        wall_gap_mm: 5,
        wall_gap_face_mm: [80, 80, 80, 20] as [number, number, number, number],
        wall_gap_clip_mm: [20, 40, 1, 1] as [number, number, number, number],
        shared_step_mm: pairs,
        loop_index: 0,
      }],
    },
  };
}
const siblingLayer: PlanInputLayer = {
  layer: "POCKET_D8.00", operation: "pocket", part: "P01",
  start_depth: 0, cut_depth: 8, floor_z: 0,
  est: {
    bbox_mm: [80, 20, 140, 80], loop_count: 1, depth_mm: 8,
    area_mm2: 3600, perimeter_mm: 240, min_width_mm: 60,
    corner_radius_mm: 0, shrink: 8,
    loop_rings: [{ perim_mm: 240, shrink: 8, collapse_mm: 30, notches: [] }],
    // Island-bearing sibling: rect-fill rescue must not
    // admit past the record proof.
    island_count: 1,
    islands: [{
      perim_mm: 20.36, bbox_mm: [84, 50.06, 94, 50.24] as [number, number, number, number],
      start_mm: [94, 50.15], outward_mm: [1, 0],
    }],
  },
};
function finishTools(pairs: Pair[]) {
  const { plans, error } = planTools(
    [hostWith(pairs), siblingLayer], st, 200, { P01: 8 });
  expect(error).toBeNull();
  return plans.flatMap((p) => p.layers
    .filter((l) => l.kind === "finish" && l.layer === "POCKET_D4.00")
    .map((l) => l.tool_id));
}

describe("planner: exact pair refuses the phantom dia", () => {
  test("crossing emitted pairs: BR6.35 admitted, BR9.53 refused", () => {
    const pairs = islandSharedStepMm(outer, island,
      crossing(8, 4, 50.125))!;
    expect(pairs).not.toBeNull();
    const tools = finishTools(pairs);
    expect(tools).toContain("BR6.35R2.00");
    expect(tools).not.toContain("BR9.53R2.00");
  });

  test("cross-shift: stored JSON round-trip re-plans identical", () => {
    const pairs = islandSharedStepMm(outer, island,
      crossing(8, 4, 50.125))!;
    const roundTripped = JSON.parse(JSON.stringify(pairs)) as Pair[];
    expect(finishTools(roundTripped)).toEqual(finishTools(pairs));
  });
});
