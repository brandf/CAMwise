// Wall-gap companion records precision (v426wallgapcompanions,
// notchwallgapexact residual): islands[].wall_gap_arc_mm,
// reach_witness_mm, curved_reach_witness_mm, shared_step_mm.
//
// Census on base 5a289046 (probe
// ~/workspace/tmp-scratch/v426wallgapcompanions/census.ts):
// - Emission rounded every companion to 3 dp (arc centre/r/
//   angles, witness P + face/element, shared-step endpoints;
//   extent/other_gap floored 3 dp). The reach/curved
//   witnesses additionally required reach >= 0.0115 — a
//   3 dp-rounding margin over the consumer's 0.01 — so a
//   region reach in [0.01, 0.0115) emitted nothing: strip
//   reach 0.0105 priced 20.610 guarded (exact witness 0),
//   tiny-disc curved reach 0.0105 priced 14.546 (exact
//   witness 0).
// - Layout translation (translateIslands) shifted island
//   bbox/start/wall_gap faces exact but spread all four
//   companions raw in LOCAL frame beside sheet-frame
//   siblings: arc proof 0 -> 18.694, reach witness
//   0 -> 23.269, curved witness 0 -> 18.694, shared-step
//   EM6.35 admission refused — already at a 0.01 mm shift.
// - Merge fold concatenates islands raw; no descriptor
//   sanitize reads the companions; consumers validate
//   hostile records and price them as absent.
// Fix: emit/copy exact (reach/curved threshold back to the
// consumer's 0.01; shared extent keeps its -0.1 sampling
// slack, other_gap exact), translate the absolute-XY
// fields exact at layout (radius/angles/extent/other_gap
// stand), drop hostile companion keys/pairs at layout
// like wall_gap_face_mm. Old 3 dp records are the record:
// consumers unchanged, price exactly as before, including
// pre-fix local-frame records beside sheet-frame bboxes.
//
// Run: bun test lib/pipeline/wall_gap_companions_precision.test.ts
import { describe, test, expect } from "bun:test";
import {
  islandWallGapArcMm, islandReachWitnessMm,
  islandCurvedReachWitnessMm, islandSharedStepMm,
  islandWallGapFaceOtherMm, mergeLayerEstimate,
} from "./classify.ts";
import { islandStepPairsMm } from "./shared_step_regions.ts";
import { translateIslands } from "./nested_bbox.ts";
import {
  estFinish, makeEndmill, planTools, toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ClassSeg } from "../geometry/index.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  feed_mm_s: null, finish_allowance_mm: 0.5, finish_corners: true,
  max_corner_radius_mm: null, max_plans: 10, plunge_mm_s: null,
  spindle_rpm: 20000,
  standard_endmills_in: [0.375, 0.25, 0.1875],
  standard_endmills_mm: [], stepdown_mm: 3, stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6, max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);
st._part_z_top = {};
const tool = makeEndmill(6.35, st);

const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg =>
  ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
const rectSegs = (x0: number, y0: number, x1: number, y1: number): ClassSeg[] =>
  [line(x0, y0, x1, y0), line(x1, y0, x1, y1), line(x1, y1, x0, y1), line(x0, y1, x0, y0)];
const polyOf = (pts: [number, number][]) => pts.map(([x, y]) => ({ x, y }));

type Bbox = [number, number, number, number];
const pocket = (est: PlanInputLayer["est"], layer = "POCKET_D8.00", floor_z = 2): PlanInputLayer =>
  ({ layer, operation: "pocket", part: "P01", start_depth: 0, cut_depth: 8, floor_z, est });
const sib = (bbox: Bbox): PlanInputLayer =>
  pocket({ bbox_mm: bbox }, "POCKET_D12.00", 0);

describe("classifier: companion emission is exact", () => {
  test("wall_gap_arc_mm centre/radius/angles exact", () => {
    expect(islandWallGapArcMm(
      [{ kind: "circle", c: { x: 35.123456, y: 35.654321 }, r: 30.123456 }],
      [{ kind: "circle", c: { x: 81.246912, y: 35.654321 }, r: 10 }],
    )).toEqual([35.123456, 35.654321, 30.123456, 0, 360]);
    expect(islandWallGapArcMm(
      [{ kind: "arc", c: { x: 35.123456, y: 35.654321 }, r: 30.123456, a0: -90.123456, a1: 89.876544 },
       line(35, 65, 5, 65), line(5, 65, 5, 5), line(5, 5, 35, 5)],
      [{ kind: "circle", c: { x: 81.246912, y: 35.654321 }, r: 10 }],
    )).toEqual([35.123456, 35.654321, 30.123456, 360 - 90.123456, 180]);
  });

  test("reach_witness_mm P + face exact", () => {
    const w = islandReachWitnessMm(
      rectSegs(20.123456, 20.654321, 80.123456, 80.654321),
      rectSegs(60.123456, 40.654321, 80.123456, 60.654321),
      polyOf([[60.123456, 40.654321], [80.123456, 40.654321],
              [80.123456, 60.654321], [60.123456, 60.654321]]),
    );
    expect(w).not.toBeNull();
    expect(w![0]).toBe(60.123456);
    expect(w!.slice(2)).toEqual([80.123456, 20.654321, 80.123456, 80.654321]);
  });

  test("curved_reach_witness_mm arc + poly forms exact", () => {
    const arc = islandCurvedReachWitnessMm(
      [{ kind: "circle", c: { x: 35.123456, y: 35.654321 }, r: 30.123456 }],
      [{ kind: "circle", c: { x: 55.242912, y: 35.654321 }, r: 10 }],
      Array.from({ length: 72 }, (_, i) => {
        const a = (i / 72) * 2 * Math.PI;
        return { x: 55.242912 + 10 * Math.cos(a), y: 35.654321 + 10 * Math.sin(a) };
      }),
    );
    expect(arc).not.toBeNull();
    expect(arc!.slice(2)).toEqual([35.123456, 35.654321, 30.123456]);
    const poly = islandCurvedReachWitnessMm(
      [{ kind: "poly", pts: polyOf([[30.123456, 0.654321], [0.123456, 30.654321],
                                    [-29.876544, 0.654321], [0.123456, -29.345679]]) }],
      rectSegs(20.119456, -4.345679, 25.119456, 5.654321),
      polyOf([[20.119456, -4.345679], [25.119456, -4.345679],
              [25.119456, 5.654321], [20.119456, 5.654321]]),
    );
    expect(poly).not.toBeNull();
    expect(poly!.slice(2)).toEqual(
      [30.123456, 0.654321, 0.123456, 30.654321]);
  });

  test("shared_step_mm endpoints/extent/other_gap exact (both producers)", () => {
    const region = [{
      poly: polyOf([[80.123456, 20.654321], [140.123456, 20.654321],
                    [140.123456, 80.654321], [80.123456, 80.654321]]),
      innerPolys: [],
    }];
    // North gap 6.3405: floored to 6.34 on base.
    const pairs = islandSharedStepMm(
      rectSegs(20.123456, 20.654321, 80.123456, 80.654321),
      rectSegs(55.123456, 40.654321, 75.123456, 74.313821),
      region,
    );
    expect(pairs).not.toBeNull();
    expect(pairs![0]![0]).toBe(80.123456);
    expect(pairs![0]![2]).toBe(80.123456);
    expect(pairs![0]![4]).toBeCloseTo(19.9, 9); // cap 20 - 0.1 slack stands
    expect(pairs![0]![5]).toBeCloseTo(6.3405, 9);
    expect(islandWallGapFaceOtherMm(
      rectSegs(20.123456, 20.654321, 80.123456, 80.654321),
      rectSegs(55.123456, 40.654321, 75.123456, 74.313821),
    )!.otherGapMm).toBeCloseTo(6.3405, 9);
    const prof = islandStepPairsMm(
      [80.123456, 80.654321, 80.123456, 20.654321], 6.3405,
      { x: 65, y: 50 }, region,
    );
    expect(prof).not.toBeNull();
    expect(prof![0]![0]).toBe(80.123456);
    expect(prof![0]![5]).toBeCloseTo(6.3405, 9);
    // Extent: region extent 1.4405, emitted min - 0.1 exact
    // (1.3405), not floored to 1.34.
    const shallow = islandSharedStepMm(
      rectSegs(20, 20, 80, 80), rectSegs(55, 40, 75, 60),
      [{ poly: polyOf([[80, 20], [81.4405, 20], [81.4405, 80], [80, 80]]),
         innerPolys: [] }],
    );
    expect(shallow).not.toBeNull();
    expect(Math.max(...shallow!.map((p) => p[4]))).toBeCloseTo(1.3405, 9);
  });
});

describe("classifier: reach band [0.01, 0.0115) now emits", () => {
  test("reach strip 0.0105 emits; 0.0095 hairline emits nothing", () => {
    const outer = rectSegs(20, 20, 80, 80);
    const strip = (x0: number) => rectSegs(x0, 40, 79.996, 60);
    const poly = (x0: number) =>
      polyOf([[x0, 40], [79.996, 40], [79.996, 60], [x0, 60]]);
    const w = islandReachWitnessMm(outer, strip(79.9895), poly(79.9895));
    expect(w).not.toBeNull();
    expect(w![0]).toBe(79.9895);
    expect(islandReachWitnessMm(outer, strip(79.9905), poly(79.9905)))
      .toBeNull();
  });

  test("curved tiny disc reach 0.0105 emits; 0.0095 emits nothing", () => {
    const disc = (r: number) => {
      const c = { x: 64.996 - r, y: 35 };
      return islandCurvedReachWitnessMm(
        [{ kind: "circle", c: { x: 35, y: 35 }, r: 30 }],
        [{ kind: "circle", c, r }],
        Array.from({ length: 36 }, (_, i) => {
          const a = (i / 36) * 2 * Math.PI;
          return { x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) };
        }),
      );
    };
    const w = disc(0.00325); // max reach 0.004 + 0.0065
    expect(w).not.toBeNull();
    expect(Math.abs(Math.hypot(w![0]! - 35, w![1]! - 35) - 30))
      .toBeGreaterThanOrEqual(0.01);
    expect(disc(0.00275)).toBeNull(); // max reach 0.0095
  });

  test("band witnesses price the clip (exact record, consumer unchanged)", () => {
    const band = (w: unknown) => pocket({
      perimeter_mm: 240, depth_mm: 8, loop_count: 1,
      bbox_mm: [20, 20, 80, 80], island_count: 1, min_width_mm: 60,
      corner_radius_mm: 0, area_mm2: 3600,
      islands: [{
        perim_mm: 40.013, bbox_mm: [79.9895, 40, 79.996, 60] as Bbox,
        start_mm: [79.996, 50], outward_mm: [1, 0], wall_gap_mm: 0.004,
        wall_reach_mm: 0.01,
        ...(w !== null ? { reach_witness_mm: w } : {}),
      } as never],
    });
    expect(estFinish(band([79.9895, 50, 80, 20, 80, 80]), tool, st,
      [sib([80, 20, 120, 80])])).toBe(0);
    expect(estFinish(band(null), tool, st, [sib([80, 20, 120, 80])]))
      .toBeCloseTo(20.610, 3);
    const tiny = (w: unknown) => pocket({
      perimeter_mm: 188.496, depth_mm: 8, loop_count: 1,
      bbox_mm: [5, 5, 65, 65], island_count: 1,
      islands: [{
        perim_mm: 0.0204, bbox_mm: [64.9895, 34.99675, 64.996, 35.00325] as Bbox,
        start_mm: [64.996, 35], outward_mm: [1, 0], wall_gap_mm: 0.004,
        wall_gap_face_mm: [65, 34, 65, 36] as Bbox,
        ...(w !== null ? { curved_reach_witness_mm: w } : {}),
      } as never],
    });
    expect(estFinish(tiny([64.9895, 35, 35, 35, 30]), tool, st, [])).toBe(0);
    expect(estFinish(tiny(null), tool, st, [])).toBeCloseTo(14.546, 3);
  });
});

// --- layout translation fixtures (census forms) ---
const arcHost = (dx = 0, dy = 0, translate = false, arc: unknown = [35, 35, 30, 0, 360]) => {
  const isl = {
    perim_mm: 62.832, bbox_mm: [39, 25, 59, 45] as Bbox,
    start_mm: [59, 35] as [number, number], outward_mm: [1, 0] as [number, number],
    wall_gap_mm: 6, wall_gap_face_mm: [65, 34, 65, 36] as Bbox,
    ...(arc !== null ? { wall_gap_arc_mm: arc } : {}),
  };
  return pocket({
    perimeter_mm: 188.496, depth_mm: 8, loop_count: 1,
    bbox_mm: [5 + dx, 5 + dy, 65 + dx, 65 + dy], island_count: 1,
    islands: (translate ? translateIslands([isl as never], dx, dy) : [isl]) as never,
  });
};
const reachHost = (dx = 0, dy = 0, translate = false, w: unknown = [60, 50, 80, 20, 80, 80]) => {
  const isl = {
    perim_mm: 80, bbox_mm: [60, 40, 80, 60] as Bbox,
    start_mm: [80, 50] as [number, number], outward_mm: [1, 0] as [number, number],
    wall_gap_mm: 0, wall_reach_mm: 20,
    ...(w !== null ? { reach_witness_mm: w } : {}),
  };
  return pocket({
    perimeter_mm: 240, depth_mm: 8, loop_count: 1,
    bbox_mm: [20 + dx, 20 + dy, 80 + dx, 80 + dy], island_count: 1,
    min_width_mm: 60, corner_radius_mm: 0, area_mm2: 3600,
    islands: (translate ? translateIslands([isl as never], dx, dy) : [isl]) as never,
  });
};
const circHost = (dx = 0, dy = 0, translate = false, w: unknown = [64.988, 35, 35, 35, 30]) => {
  const isl = {
    perim_mm: 62.832, bbox_mm: [44.996, 25, 64.996, 45] as Bbox,
    start_mm: [64.996, 35] as [number, number], outward_mm: [1, 0] as [number, number],
    wall_gap_mm: 0.004, wall_gap_face_mm: [65, 34, 65, 36] as Bbox,
    ...(w !== null ? { curved_reach_witness_mm: w } : {}),
  };
  return pocket({
    perimeter_mm: 188.496, depth_mm: 8, loop_count: 1,
    bbox_mm: [5 + dx, 5 + dy, 65 + dx, 65 + dy], island_count: 1,
    islands: (translate ? translateIslands([isl as never], dx, dy) : [isl]) as never,
  });
};
const sharedHost = (dx = 0, dy = 0, translate = false, pairs: unknown =
  [[80, 21, 80, 79, 1.9, 20], [80, 26, 80, 74, 11.9, 20]]) => {
  const isl = {
    perim_mm: 80, bbox_mm: [55, 40, 75, 60] as Bbox,
    start_mm: [75, 50] as [number, number], outward_mm: [1, 0] as [number, number],
    wall_gap_mm: 5, wall_gap_face_mm: [80, 80, 80, 20] as Bbox,
    wall_gap_clip_mm: [20, 40, 1, 1] as [number, number, number, number],
    ...(pairs !== null ? { shared_step_mm: pairs } : {}),
    loop_index: 0,
  };
  return {
    layer: "POCKET_D4.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 4, floor_z: 4,
    est: {
      depth_mm: 4, area_mm2: 3600, min_width_mm: 60, perimeter_mm: 240,
      corner_radius_mm: 0, floor_fillet_radius_mm: null, shrink: 8,
      loop_count: 1, bbox_mm: [20 + dx, 20 + dy, 80 + dx, 80 + dy] as Bbox,
      loop_rings: [{ perim_mm: 240, shrink: 8, collapse_mm: 30, notches: [],
                     bbox_mm: [20 + dx, 20 + dy, 80 + dx, 80 + dy] as Bbox }],
      island_count: 1,
      islands: (translate ? translateIslands([isl as never], dx, dy) : [isl]) as never,
    },
  } as PlanInputLayer;
};
const triSib = (dx = 0, dy = 0): PlanInputLayer => ({
  layer: "POCKET_D8.00", operation: "pocket", part: "P01",
  start_depth: 0, cut_depth: 8, floor_z: 0,
  est: {
    bbox_mm: [80 + dx, 20 + dy, 140 + dx, 80 + dy], loop_count: 1,
    depth_mm: 8, area_mm2: 1800, perimeter_mm: 240, min_width_mm: 60,
    corner_radius_mm: 0, shrink: 8,
    loop_rings: [{ perim_mm: 240, shrink: 8, collapse_mm: 30, notches: [] }],
  },
} as PlanInputLayer);
const finishTools = (layers: PlanInputLayer[]) => {
  const { plans, error } = planTools(layers, st, 200, { P01: 8 });
  expect(error).toBeNull();
  return plans.flatMap((p) => p.layers
    .filter((l) => l.kind === "finish" && l.layer === "POCKET_D4.00")
    .map((l) => l.tool_id));
};

describe("layout: companions shift with the island, exact", () => {
  test("arc centre shifts, r/angles stand; proof survives placement", () => {
    expect(estFinish(arcHost(), tool, st, [sib([60, 25, 70, 45])])).toBe(0);
    const moved = arcHost(100.123456, 50.654321, true);
    expect(moved.est.islands![0]!.wall_gap_arc_mm)
      .toEqual([35 + 100.123456, 35 + 50.654321, 30, 0, 360]);
    expect(estFinish(moved, tool, st,
      [sib([160.123456, 75.654321, 170.123456, 95.654321])])).toBe(0);
    // Even a 0.01 shift lost the proof on base.
    expect(estFinish(arcHost(0.01, 0, true), tool, st,
      [sib([60.01, 25, 70.01, 45])])).toBe(0);
  });

  test("reach witness shifts; proof survives placement", () => {
    const east: Bbox = [80, 20, 120, 80];
    expect(estFinish(reachHost(), tool, st, [sib(east)])).toBe(0);
    const moved = reachHost(100.123456, 50.654321, true);
    expect(moved.est.islands![0]!.reach_witness_mm).toEqual(
      [60 + 100.123456, 50 + 50.654321, 80 + 100.123456, 20 + 50.654321,
       80 + 100.123456, 80 + 50.654321]);
    expect(estFinish(moved, tool, st,
      [sib([180.123456, 70.654321, 220.123456, 130.654321])])).toBe(0);
    expect(estFinish(reachHost(0.01, 0, true), tool, st,
      [sib([80.01, 20, 120.01, 80])])).toBe(0);
  });

  test("curved witness shifts (arc + poly forms); proof survives", () => {
    expect(estFinish(circHost(), tool, st, [])).toBe(0);
    const moved = circHost(100.123456, 50.654321, true);
    expect(moved.est.islands![0]!.curved_reach_witness_mm).toEqual(
      [64.988 + 100.123456, 35 + 50.654321, 35 + 100.123456, 35 + 50.654321, 30]);
    expect(estFinish(moved, tool, st, [])).toBe(0);
    const polyMoved = translateIslands([{
      perim_mm: 30, bbox_mm: [19.996, -5, 24.996, 5],
      start_mm: [24.996, 0], outward_mm: [1, 0],
      curved_reach_witness_mm: [24.99, 4.994, 30, 0, 0, 30],
    } as never], 100.123456, 50.654321);
    expect(polyMoved[0]!.curved_reach_witness_mm).toEqual(
      [24.99 + 100.123456, 4.994 + 50.654321, 30 + 100.123456, 0 + 50.654321,
       0 + 100.123456, 30 + 50.654321]);
  });

  test("shared-step endpoints shift, extent/other_gap stand; admission survives", () => {
    expect(finishTools([sharedHost(), triSib()])).toContain("EM6.35");
    const moved = sharedHost(100.123456, 50.654321, true);
    expect(moved.est.islands![0]!.shared_step_mm).toEqual([
      [80 + 100.123456, 21 + 50.654321, 80 + 100.123456, 79 + 50.654321, 1.9, 20],
      [80 + 100.123456, 26 + 50.654321, 80 + 100.123456, 74 + 50.654321, 11.9, 20],
    ]);
    expect(finishTools([moved, triSib(100.123456, 50.654321)]))
      .toContain("EM6.35");
  });

  test("hostile companions drop at layout, island stands, price as absent", () => {
    const arcBad: unknown[] = [
      [Number.NaN, 35, 30, 0, 360], [35, 35, -30, 0, 360],
      [35, 35, 30, 0, 0], [35, 35, 30, 0, 361], [35, 35, 30, 0],
      [35, 35, 30, 0, 360, 1], "arc", 42, [1e9, 35, 30, 0, 360],
      [35, 35, Number.POSITIVE_INFINITY, 0, 360],
    ];
    for (const bad of arcBad) {
      const moved = arcHost(100, 50, true, bad);
      expect(moved.est.islands).toHaveLength(1);
      expect(moved.est.islands![0]!.wall_gap_arc_mm).toBeUndefined();
      expect(estFinish(moved, tool, st, [sib([160, 75, 170, 95])]))
        .toBeCloseTo(18.694, 3);
    }
    const reachBad: unknown[] = [
      [Number.NaN, 50, 80, 20, 80, 80], [60, 50, 80, 20, 80],
      "witness", [60, 50, 80, 20, 80, 1e9],
    ];
    for (const bad of reachBad) {
      const moved = reachHost(100, 50, true, bad);
      expect(moved.est.islands![0]!.reach_witness_mm).toBeUndefined();
      expect(estFinish(moved, tool, st, [sib([180, 70, 220, 130])]))
        .toBeCloseTo(23.269, 3);
    }
    const curvedBad: unknown[] = [
      [64.988, 35, 35, 35, -30], [64.988, 35, 35, 35],
      [64.988, 35, 35, 35, 30, 1, 2], "witness",
      [64.988, 35, Number.NaN, 35, 30],
    ];
    for (const bad of curvedBad) {
      const moved = circHost(100, 50, true, bad);
      expect(moved.est.islands![0]!.curved_reach_witness_mm).toBeUndefined();
      expect(estFinish(moved, tool, st, [])).toBeCloseTo(18.694, 3);
    }
    // Hostile pairs drop individually; a good pair beside
    // them still admits. All-hostile drops the key.
    const mixed = sharedHost(100, 50, true, [
      [80, 21, 80, 79, Number.NaN, 20],
      [80, 26, 80, 74, 11.9, 20],
      [80, 21, 80, 79, -1, 20],
      "pair",
    ]);
    expect(mixed.est.islands![0]!.shared_step_mm)
      .toEqual([[180, 76, 180, 124, 11.9, 20]]);
    expect(finishTools([mixed, triSib(100, 50)])).toContain("EM6.35");
    const allBad = sharedHost(100, 50, true, [[80, 21, 80, 79, -1, 20]]);
    expect(allBad.est.islands![0]!.shared_step_mm).toBeUndefined();
    expect(finishTools([allBad, triSib(100, 50)])).not.toContain("EM6.35");
  });

  test("old 3 dp records price as recorded; pre-fix local frame stands", () => {
    // Stored 3 dp arc beside sheet bbox (pre-fix layout):
    // record is the record, phantom price stands.
    const stale = arcHost(100, 50, false);
    expect(estFinish(stale, tool, st, [sib([160, 75, 170, 95])]))
      .toBeCloseTo(18.694, 3);
    // The same 3 dp record shifted by the exact layout dx
    // prices the proof — only the copy changes.
    const shifted = arcHost(100.123456, 50.654321, true);
    expect(estFinish(shifted, tool, st,
      [sib([160.123456, 75.654321, 170.123456, 95.654321])])).toBe(0);
    // Zero shift is byte-identical.
    const zero = translateIslands([{
      perim_mm: 62.832, bbox_mm: [39, 25, 59, 45],
      start_mm: [59, 35], outward_mm: [1, 0],
      wall_gap_arc_mm: [35.123, 35.654, 30.123, 269.877, 180],
      reach_witness_mm: [60.123, 50.654, 80.123, 20.654, 80.123, 80.654],
      curved_reach_witness_mm: [64.988, 35, 35, 35, 30],
      shared_step_mm: [[80.123, 21.154, 80.123, 79.154, 1.9, 6.34]],
    } as never], 0, 0);
    expect(zero[0]!.wall_gap_arc_mm).toEqual([35.123, 35.654, 30.123, 269.877, 180]);
    expect(zero[0]!.reach_witness_mm)
      .toEqual([60.123, 50.654, 80.123, 20.654, 80.123, 80.654]);
    expect(zero[0]!.curved_reach_witness_mm).toEqual([64.988, 35, 35, 35, 30]);
    expect(zero[0]!.shared_step_mm).toEqual([[80.123, 21.154, 80.123, 79.154, 1.9, 6.34]]);
  });

  test("merge fold concatenates exact companions byte-identical", () => {
    const isl = {
      perim_mm: 62.832, bbox_mm: [39.123456, 25.654321, 59.123456, 45.654321],
      start_mm: [59.123456, 35.654321], outward_mm: [1, 0],
      wall_gap_arc_mm: [35.123456, 35.654321, 30.123456, 269.876544, 180.123456],
      reach_witness_mm: [60.123456, 50.654321, 80.123456, 20.654321, 80.123456, 80.654321],
      curved_reach_witness_mm: [64.988123, 35.654321, 35.123456, 35.654321, 30.123456],
      shared_step_mm: [[80.123456, 21.154321, 80.123456, 79.154321, 1.3405, 6.3405]],
    };
    const e0 = { islands: [], island_count: 0 } as never;
    mergeLayerEstimate(e0, { islands: [isl], island_count: 1 } as never);
    expect((e0 as { islands: unknown[] }).islands).toEqual([isl]);
  });

  test("shared extent boundary: exact 1.3409 admits EM6.35, floored 1.34 refuses", () => {
    // Gap 5.0004: rescue needs extent >= 6.35-0.01-5.0004+0.001
    // = 1.3406. The 3 dp floor of a 1.3409 extent record
    // (1.34) refuses; the exact record admits.
    const host = (extent: number): PlanInputLayer => {
      const h = sharedHost(0, 0, false, [[80, 21, 80, 79, extent, 20]]);
      h.est.islands![0]!.wall_gap_mm = 5.0004;
      h.est.islands![0]!.bbox_mm = [55, 40, 74.9996, 60];
      return h;
    };
    expect(finishTools([host(1.3409), triSib()])).toContain("EM6.35");
    expect(finishTools([host(1.34), triSib()])).not.toContain("EM6.35");
  });
});
