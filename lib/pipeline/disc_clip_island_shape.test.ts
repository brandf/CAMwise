// v426discclipislandshape — disc-clip model error on
// non-disc islands in circular outers (islandchordprice
// §4.1). Census on base fbc6db86 (probe in
// ~/workspace/tmp-scratch/v426discclipislandshape/probe.ts,
// flown = buildPocket primitives, feed 30 plunge 10 rapid
// 50, depth 3, circle outer R50 c(50,50)):
//   slit 40x16 island: EM6.35 flown 129.081 est 85.561
//     (-43.520); EM9.525 flown 89.430 est 55.848 (-33.582)
//   L 40x30 island: EM6.35 flown 132.192 est 97.871
//   ellipse 40x16: EM6.35 flown 127.153 est 93.837
//   disc R20 island: EM6.35 flown 95.687 est 96.061 (exact)
//   slit sweep R40/R50 x offset 0/10/20 EM6.35: gaps
//     -44.627..-7.460, disc clip always under-prices.
// The record carried no shape: classify() modelled the
// island as a disc of radius bbox-width/2. Fix: classifier
// emits clip_outline (OutlineSegRecord stream) for islands
// proving neither circle nor rectangle; estPocketIsland
// clips circular rings against the outline keep zone.
// Absent/malformed outline = disc model byte-identical
// (stored records, proven shapes).
//
// Run: bun test lib/pipeline/disc_clip_island_shape.test.ts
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
  standard_endmills_in: [0.5, 0.375, 0.25],
  standard_endmills_mm: [1],
  stepdown_mm: 3,
  stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);
st._part_z_top = {};

const slitPts: [number, number][] = [
  [30, 42], [70, 42], [70, 48], [45, 48],
  [45, 52], [70, 52], [70, 58], [30, 58],
];
const lPts: [number, number][] = [
  [30, 35], [70, 35], [70, 50], [50, 50], [50, 65], [30, 65],
];
const outline = (pts: [number, number][]) =>
  pts.map(([a, b], i) => {
    const [c, d] = pts[(i + 1) % pts.length]!;
    return ["L", a, b, c, d] as const;
  });

function layer(isl: Record<string, unknown>): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 3,
    est: {
      area_mm2: Math.PI * 2500 - 540,
      perimeter_mm: 2 * Math.PI * 50,
      min_width_mm: 100,
      depth_mm: 3,
      corner_angles_deg: [],
      bbox_mm: [0, 0, 100, 100],
      shrink: 2 * Math.PI,
      loop_count: 1,
      notches: [],
      island_count: 1,
      islands: [isl],
      start_mm: [100, 50],
      winding_ccw: true,
    },
  } as unknown as PlanInputLayer;
}
const slitRec = (extra: Record<string, unknown> = {}) => ({
  perim_mm: 162,
  bbox_mm: [30, 42, 70, 58],
  start_mm: [30, 42],
  outward_mm: [-0.707, -0.707],
  contour_max_mm: 2.0,
  ...extra,
});
const est = (isl: Record<string, unknown>, dia = 6.35) =>
  estPocket(layer(isl), makeEndmill(dia, st), st, null, 0);

describe("disc-clip island shape", () => {
  test("absent outline: disc model pins (stored record)", () => {
    expect(est(slitRec())).toBeCloseTo(85.56063, 5);
    expect(est(slitRec(), 9.525)).toBeCloseTo(55.847699, 5);
  });

  test("slit outline prices kept arcs, near flown 129.081", () => {
    const e = est(slitRec({ clip_outline: outline(slitPts) }));
    expect(e).toBeGreaterThan(85.56063 + 30);
    expect(Math.abs(e - 129.081)).toBeLessThan(2.5);
    const e9 = est(slitRec({ clip_outline: outline(slitPts) }), 9.525);
    expect(Math.abs(e9 - 89.43)).toBeLessThan(2.5);
  });

  test("L outline prices kept arcs, near flown 132.192", () => {
    const rec = {
      perim_mm: 140,
      bbox_mm: [30, 35, 70, 65],
      start_mm: [30, 35],
      outward_mm: [-0.707, -0.707],
      clip_outline: outline(lPts),
    };
    const e = est(rec);
    expect(e).toBeGreaterThan(97.871294 + 20);
    expect(Math.abs(e - 132.192)).toBeLessThan(2.5);
  });

  test("disc island absent outline byte-identical pin", () => {
    const rec = {
      perim_mm: 2 * Math.PI * 20,
      bbox_mm: [30, 30, 70, 70],
      start_mm: [70, 50],
      outward_mm: [1, 0],
    };
    expect(est(rec)).toBeCloseTo(95.944981, 5);
  });

  test("hostile outlines fall back to disc byte-identical", () => {
    const base = est(slitRec());
    const hostile: unknown[] = [
      "nope",
      42,
      [],
      [["L", 30, 42, 70, 42]],
      [["L", Number.NaN, 42, 70, 42], ...outline(slitPts).slice(1)],
      [["L", 30, 42, 1e9, 42], ...outline(slitPts).slice(1)],
      // perim disagreement: tiny square inside the bbox
      outline([[40, 45], [60, 45], [60, 55], [40, 55]]),
      // bbox disagreement: slit shifted outside recorded bbox
      outline(slitPts.map(([x, y]) => [x, y + 30] as [number, number])),
      [["X", 1, 2, 3, 4], ...outline(slitPts).slice(1)],
      Array.from({ length: 500 }, () => ["L", 30, 42, 70, 42]),
      // Oversized P tuple (500k pts): must be rejected by the
      // length bound before any spread of the tuple, not throw
      // RangeError from fin(...vs) ahead of the pts>512 cap.
      [["P"].concat(new Array(1_000_000).fill(30))],
    ];
    for (const h of hostile) {
      const e = est(slitRec({ clip_outline: h }));
      expect(Number.isFinite(e)).toBe(true);
      expect(e).toBe(base);
    }
  });

  test("cross-shift: repeat + interleaved pricing byte-identical", () => {
    const withOutline = slitRec({ clip_outline: outline(slitPts) });
    const first = est(withOutline);
    // A pre-fix stored record priced between repeats (state
    // carried across runs must not leak into the outline form).
    expect(est(slitRec())).toBeCloseTo(85.56063, 5);
    expect(est(withOutline)).toBe(first);
    expect(est(slitRec({ clip_outline: outline(slitPts) }))).toBe(first);
  });
});
