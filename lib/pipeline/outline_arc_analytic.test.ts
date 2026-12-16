// v426outlinearcanalytic — clip_outline arc records price
// the sampled polygon (arcs chorded to <=0.005 mm sagitta),
// and a concave arc (its CCW record direction opposes the
// loop traversal, e.g. a semicircular bite in the top edge)
// makes the sampled point sequence jump across the bite
// mouth twice: the sampled perimeter then disagrees with
// the island record and the whole outline is rejected, so
// the island prices as a disc (bayoutlineintervals §4.4).
//
// Census (base 5327669e, circ outer R50 c(50,50), EM6.35
// feed30/plunge10/stepover2.54/stepdown3, depth3, flown
// buildPocket nominal feed/30+plunge/10+rapid/50):
//   bite island (rect 30..70 x 35..65, r10 semicircular
//     bite in top edge): est outline 98.632 == est absent
//     (outline rejected), flown 114.542.
//   bulge island (rect + r20 semicircular top): est
//     outline 131.151, absent 127.397, flown 121.449.
//   half-disc island r30: est outline 123.879, absent
//     122.632, flown 114.168.
// Fix: arc-bearing outlines price analytic prims (exact
// arc keep zone: ring/offset-circle candidates, exact
// point-to-arc distance, exact inside test), chaining
// prims by endpoints so a reversed concave arc stands.
// Line/poly-only outlines keep the sampled-polygon path
// byte-identical; hostile arc records fall back to disc.
//
// Run: bun test lib/pipeline/outline_arc_analytic.test.ts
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

function layer(isl: Record<string, unknown>): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 3,
    est: {
      area_mm2: Math.PI * 2500 - 1000,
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
const est = (isl: Record<string, unknown>) =>
  estPocket(layer(isl), makeEndmill(6.35, st), st, null, 0);

const bite = (extra: Record<string, unknown> = {}) => ({
  perim_mm: 120 + Math.PI * 10,
  bbox_mm: [30, 35, 70, 65],
  start_mm: [30, 35],
  outward_mm: [-0.707, -0.707],
  clip_outline: [
    ["L", 30, 35, 70, 35],
    ["L", 70, 35, 70, 65],
    ["L", 70, 65, 60, 65],
    ["A", 50, 65, 10, 180, 360],
    ["L", 40, 65, 30, 65],
    ["L", 30, 65, 30, 35],
  ],
  ...extra,
});
const bulge = () => ({
  perim_mm: 100 + Math.PI * 20,
  bbox_mm: [30, 35, 70, 85],
  start_mm: [30, 35],
  outward_mm: [-0.707, -0.707],
  clip_outline: [
    ["L", 30, 35, 70, 35],
    ["L", 70, 35, 70, 65],
    ["A", 50, 65, 20, 0, 180],
    ["L", 30, 65, 30, 35],
  ],
});
const half = () => ({
  perim_mm: 60 + Math.PI * 30,
  bbox_mm: [20, 50, 80, 80],
  start_mm: [20, 50],
  outward_mm: [-1, 0],
  clip_outline: [
    ["L", 20, 50, 80, 50],
    ["A", 50, 50, 30, 0, 180],
  ],
});
const absent = (rec: Record<string, unknown>) => {
  const r = { ...rec };
  delete r.clip_outline;
  return r;
};

describe("clip_outline analytic arcs", () => {
  test("concave bite arc: outline stands, exact analytic pin", () => {
    // Flown 114.542 is a lower bound, not the target: the
    // generator drops its k=12..15 runs whole
    // (island_clip_unresolved after 0.25 mm re-clip), so
    // the exact-zone price 130.934 sits above flown; the
    // disc fallback 98.632 sits below it. Residual filed
    // in the battery §4.
    const e = est(bite());
    expect(e).toBeGreaterThan(est(absent(bite())) + 8);
    expect(e).toBeGreaterThan(114.542425);
    expect(e).toBeCloseTo(130.934056, 6);
  });

  test("bulge arc: outline stands (not disc)", () => {
    const e = est(bulge());
    expect(Math.abs(e - est(absent(bulge())))).toBeGreaterThan(1);
    // Analytic zone vs sampled polygon: 131.151471 -> pin.
    expect(e).toBeCloseTo(131.146614, 6);
  });

  test("half-disc arc: outline stands (not disc)", () => {
    const e = est(half());
    expect(Math.abs(e - est(absent(half())))).toBeGreaterThan(0.5);
    expect(e).toBeCloseTo(123.878557, 6);
  });

  test("hostile arc records fall back to disc byte-identical", () => {
    const base = est(absent(bite()));
    const hostile: unknown[] = [
      // negative / zero radius
      [["L", 30, 35, 70, 35], ["A", 50, 65, -10, 180, 360]],
      [["L", 30, 35, 70, 35], ["A", 50, 65, 0, 180, 360]],
      // NaN centre
      [["L", 30, 35, 70, 35], ["A", Number.NaN, 65, 10, 180, 360]],
      // discontinuous: arc shifted off the loop
      [
        ["L", 30, 35, 70, 35], ["L", 70, 35, 70, 65],
        ["L", 70, 65, 60, 65], ["A", 50, 75, 10, 180, 360],
        ["L", 40, 65, 30, 65], ["L", 30, 65, 30, 35],
      ],
      // perim disagreement: bite arc radius doubled in record
      [
        ["L", 30, 35, 70, 35], ["L", 70, 35, 70, 65],
        ["L", 70, 65, 60, 65], ["A", 50, 65, 20, 180, 360],
        ["L", 40, 65, 30, 65], ["L", 30, 65, 30, 35],
      ],
      // bbox disagreement: whole outline shifted
      [
        ["L", 30, 45, 70, 45], ["L", 70, 45, 70, 75],
        ["L", 70, 75, 60, 75], ["A", 50, 75, 10, 180, 360],
        ["L", 40, 75, 30, 75], ["L", 30, 75, 30, 45],
      ],
    ];
    for (const h of hostile) {
      const e = est(bite({ clip_outline: h }));
      expect(Number.isFinite(e)).toBe(true);
      expect(e).toBe(base);
    }
  });

  test("cross-shift: repeat + interleaved pricing byte-identical", () => {
    const first = est(bite());
    expect(est(absent(bite()))).toBeCloseTo(98.632293, 6);
    expect(est(bite())).toBe(first);
    expect(est(bulge())).toBe(est(bulge()));
    expect(est(bite())).toBe(first);
  });
});
