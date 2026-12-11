// Island outward short segments (v426islandshortseg,
// shortsegmentrecord §4.4): islandContourFields carried no
// short-segment record, so an island outline with a mixed
// right-angle segment R < d under-priced the flown contour.
//
// Measured §0 (battery_v426islandshortseg_2026-12-10.log,
// probe ~/workspace/tmp-scratch/v426islandshortseg/probe.ts,
// offsetLoop(island, +d) flown vs perim + contour_factor*d,
// d = 3.175 unless noted): L-step riser R 0.01..3.12 flown
// excess plain (2-pi/2)*d = 1.363 constant, mirror/CW
// identical, d sweep 2..6.35 plain exact, R <= d-0.05..d
// band excess 2*(d-R) (R3.14: 0.070), R >= d exact. Shallow
// notch20x1 sides and tab h1 sides: 2*plain exact. Filled
// notch elsewhere: offsetLoop null (contour_max_mm prices
// no contour) — the island never flies the trimming
// offsetter, so no E1 form exists here; plain is the form.
// Notch mouth land1 adds nothing (excluded from the scan);
// tab land1 adds plain (kept). Stair tread g < d is itself
// mixed and over-prices by plain (composition residual,
// shortsegmentrecord §4.1 bound). Slant riser: no record.
//
// The fix mirrors shortsegmentrecord's field form on the
// island record: short_segments (mixed segment lengths),
// islandContourLen adds plain/band per R < d, only with
// contour_factor present (without F the Steiner price
// already carries the concave deficit the plain cancels).
// Absent/hostile records price as today.
//
// Run: bun test lib/pipeline/island_short_segment.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFinish,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { islandContourFields } from "./classify.ts";
import { contourFactors, type ClassSeg, type Pt } from "../geometry/index.ts";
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
const tool = makeEndmill(6.35, st); // R 3.175

const loop = (pts: [number, number][]): ClassSeg[] =>
  pts.map((p, i) => ({
    kind: "line" as const,
    p1: { x: p[0], y: p[1] },
    p2: { x: pts[(i + 1) % pts.length]![0], y: pts[(i + 1) % pts.length]![1] },
  }));
const poly = (pts: [number, number][]): Pt[] => pts.map(([x, y]) => ({ x, y }));
const scan = (pts: [number, number][]) => contourFactors(loop(pts)).islandShortSegments;

const L1: [number, number][] = [[0, 0], [60, 0], [60, 20], [20, 20], [20, 21], [0, 21]];

describe("contourFactors islandShortSegments scan", () => {
  test("L-step riser R1 records [40, 1]; mirror [1, 40]; CW same set", () => {
    expect(scan(L1)).toEqual([40, 1]);
    expect(scan([[0, 0], [60, 0], [60, 21], [40, 21], [40, 20], [0, 20]]))
      .toEqual([1, 40]);
    const cw = [...loop(L1)].reverse().map((s) =>
      s.kind === "line" ? { kind: "line" as const, p1: s.p2, p2: s.p1 } : s,
    );
    expect([...contourFactors(cw).islandShortSegments].sort((a, b) => a - b))
      .toEqual([1, 40]);
  });

  test("rect / slant riser carry no record", () => {
    expect(scan([[0, 0], [60, 0], [60, 40], [0, 40]])).toEqual([]);
    expect(scan([[0, 0], [60, 0], [60, 20], [20, 20], [21, 21], [0, 21]]))
      .toEqual([]);
  });

  test("shallow notch sides record, mouth lands excluded (land1 too)", () => {
    expect(scan([[0, 0], [60, 0], [60, 40], [40, 40], [40, 39], [20, 39], [20, 40], [0, 40]]))
      .toEqual([1, 1]);
    expect(scan([[0, 0], [60, 0], [60, 40], [59, 40], [59, 39], [39, 39], [39, 40], [0, 40]]))
      .toEqual([1, 1]);
  });

  test("tab sides and lands record; convex-convex top does not", () => {
    expect(scan([[0, 0], [60, 0], [60, 20], [40, 20], [40, 21], [20, 21], [20, 20], [0, 20]]))
      .toEqual([20, 1, 1, 20]);
    expect(scan([[0, 0], [60, 0], [60, 20], [30.5, 20], [30.5, 30], [29.5, 30], [29.5, 20], [0, 20]]))
      .toEqual([29.5, 10, 10, 29.5]);
  });

  test("stair tread is itself mixed (composition residual pin)", () => {
    expect(scan([[0, 0], [60, 0], [60, 20], [40, 20], [40, 21], [39, 21], [39, 22], [0, 22]]))
      .toEqual([20, 1, 1, 1]);
  });
});

describe("classifier islandContourFields short_segments emission", () => {
  test("L R1 emits short_segments [40, 1] beside factor/max", () => {
    expect(islandContourFields(loop(L1), poly(L1))).toEqual({
      contour_factor: 5.854,
      contour_max_mm: 9999,
      short_segments: [40, 1],
    });
  });

  test("rect emits no short_segments (unmoved)", () => {
    const rect: [number, number][] = [[0, 0], [20, 0], [20, 20], [0, 20]];
    expect(islandContourFields(loop(rect), poly(rect))).toEqual({
      contour_factor: 6.283,
      contour_max_mm: 9999,
    });
  });
});

function pocket(est: PlanInputLayer["est"]): PlanInputLayer {
  return {
    layer: "POCKET_D8.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 8,
    est,
  };
}
const BASE = { perimeter_mm: 240, depth_mm: 8, loop_count: 1 };
const incr = (L: number) => (L + Math.hypot(L, 8)) / 30 + 0.5 + 0.46;
function finishIncr(perim: number, extra: Record<string, unknown>): number {
  const isl = {
    perim_mm: perim,
    bbox_mm: [0, 0, 60, 40] as [number, number, number, number],
    start_mm: [60, 20] as [number, number],
    outward_mm: [1, 0] as [number, number],
    ...extra,
  };
  const withIsl = pocket({ ...BASE, island_count: 1, islands: [isl] });
  return estFinish(withIsl, tool, st) - estFinish(pocket({ ...BASE }), tool, st);
}

describe("estFinish island contour: short-segment plain/band", () => {
  test("L R1 factor + [40, 1]: flown contour 181.949, not factor 180.587", () => {
    expect(finishIncr(162, { contour_factor: 5.854, short_segments: [40, 1] }))
      .toBeCloseTo(incr(181.949), 3);
  });

  test("shallow notch sides [1, 1]: flown 221.949 (2*plain)", () => {
    expect(finishIncr(202, { contour_factor: 5.425, short_segments: [1, 1] }))
      .toBeCloseTo(incr(221.949), 3);
  });

  test("band R3.14 reads 2*(d-R) = 0.070 over factor", () => {
    expect(finishIncr(162, { contour_factor: 5.854, short_segments: [3.14] }))
      .toBeCloseTo(incr(180.587 + 0.07), 3);
  });

  test("guards: absent field / R = d / absent factor price as today", () => {
    expect(finishIncr(162, { contour_factor: 5.854 }))
      .toBeCloseTo(incr(180.587), 3);
    expect(finishIncr(162, { contour_factor: 5.854, short_segments: [3.175] }))
      .toBeCloseTo(incr(180.587), 3);
    // No contour_factor: Steiner already carries the deficit
    // the plain cancels (181.949 flown = Steiner here).
    expect(finishIncr(162, { short_segments: [1] }))
      .toBeCloseTo(incr(162 + 2 * Math.PI * 3.175), 3);
  });

  test("hostile records price nothing beyond the factor form", () => {
    const hostile = [Number.NaN, -1, 0, 1e9, "x", null, Infinity];
    expect(finishIncr(162, { contour_factor: 5.854, short_segments: hostile }))
      .toBeCloseTo(incr(180.587), 3);
    expect(finishIncr(162, { contour_factor: 5.854, short_segments: "x" }))
      .toBeCloseTo(incr(180.587), 3);
    expect(finishIncr(162, { contour_factor: 5.854, short_segments: [1, 1, 1] }))
      .toBeCloseTo(incr(180.587 + 3 * (2 - Math.PI / 2) * 3.175), 3);
  });
});
