// v426ringclipbboxcircle — estPocketIsland ring clip treats
// the island as its bbox circle (islandrectcontour §4.4).
//
// The circular-ring classify() in estPocketIsland blocks a
// ring where it comes within t = bboxWidth/2 + wallOff -
// 0.01 of the island bbox centre — a disc of radius
// bboxWidth/2 — whatever the island's shape. The generator
// (pocketRings islandKeep) keeps a ring point iff it is
// outside the island loop and >= wallOff - 0.01 from its
// outline. For a rectangular island the disc over-blocks
// the short-axis sides (whole rings dropped concentric)
// and under-blocks the corners (rings priced closed that
// fly as re-entered runs). The rectangular-outer branch
// (v426islandouterrect) already clips shape-true; the
// filled branch's interval model already obstacles the
// island as a rounded rect. Only the circular-ring clip
// (circular outer, circular/rect child host) is disc-model.
//
// Census (probe ~/workspace/tmp-scratch/
// v426ringclipbboxcircle/probe.ts, EM6.35 feed 30 plunge 10
// stepover 2.54 stepdown 3, depth 3 one level, gap 5;
// flown = generator pocketRings run lengths; expected
// totals derived independently in probe2.py/probe3.py —
// candidate-angle kept arcs + the entry pricing model,
// validated against the base disc pins 34.692564 /
// 34.309160 / 39.975857 before switching the clip):
//   circle R30 / rect island 30x20 centred: est 34.693,
//     true 50.932 — k3 priced closed 120.669, flown 4 runs
//     [31.317, 12.681, 31.317, 12.681]; k4/k5 priced empty
//     (concentric disc), flown 2 runs each [21.995],
//     [10.464]. Arc lengths 31.324/12.698/21.999/10.475
//     (flown chorded by clipRing).
//   rect 30x20 offset cx35: est 46.761, true 61.539.
//   square 20x20: est 39.976, true 50.897 (corner-blocked
//     runs k4/k5 priced closed/empty).
//   tall 20x30 (disc radius = width/2 = 10): est 41.309,
//     true 50.707. Thin 40x10: est 25.948, true 65.926
//     (runs k2..k7 all priced empty).
//   circle island R15 / R10: est 34.309 / 38.832 exact —
//     circular islands must stay byte-identical.
//   rect outer 80x60 / rect island: 72.865 already
//     shape-true, must not move.
//   rect child 40x30 host / rect island 30x10: est
//     77.253, true 92.406 — the child ring itself is also
//     circle-modelled in classify (rK = bboxWidth/2 - dK)
//     though its length/start are shape-true
//     (v426islandchildshape); flown child runs
//     [42.13, 42.13] / [30.81, 30.81], estimator prices
//     the set empty (concentric disc t = 18.165 > rK).
//   circular child R25 host / rect island 30x20: est
//     92.608, true 109.060 (ringLen perim/shrink
//     rounding moves the derived 109.059851 by +0.000064).
//   concave L island (bbox 30x20, perim 100 = rect perim,
//     contour_factor 5.9 < 2pi): the record proves
//     concavity, not rectangle — circle fallback stands,
//     est 34.611 byte-identical. A perim that does not
//     read 2(w+h) (bogus 90) likewise keeps the disc.
//   Census: zero island_count/islands records in all five
//     stored bench jobs — five-job delta zero either way;
//     the gap is classifier-emitted geometry (rect island
//     in a circular pocket) the stored jobs do not carry.
//
// Mechanism (M2): shape-aware clip where the record proves
// the class — exact-rectangle island (perim == 2(w+h)
// within the rect-outer slice's tolerance, no proven
// concavity: contour_factor absent or at the 2pi cap)
// clips circular rings against the rect keep zone
// (outside + dist >= wallOff - 0.01, kept arcs from the
// offset-line/corner-circle candidate angles, clipRing
// traversal order, wrap run last) and rect-child host
// rings as inset rectangles (the classifyRect form);
// everything else keeps the disc byte-identical.
//
// Run: bun test lib/pipeline/est_pocket_island_ring_clip_rect.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFacing,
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
const tool = makeEndmill(6.35, st);

type Isl = {
  perim_mm: number;
  bbox_mm: [number, number, number, number];
  start_mm: [number, number];
  outward_mm: [number, number];
  contour_factor?: number;
};
const rectIsl = (cx: number, cy: number, w: number, h: number, extra: Partial<Isl> = {}): Isl => ({
  perim_mm: 2 * (w + h),
  bbox_mm: [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2],
  start_mm: [cx + w / 2, cy],
  outward_mm: [1, 0],
  ...extra,
});
const circIsl = (cx: number, cy: number, r: number): Isl => ({
  perim_mm: Math.round(2 * Math.PI * r * 1000) / 1000,
  bbox_mm: [cx - r, cy - r, cx + r, cy + r],
  start_mm: [cx + r, cy],
  outward_mm: [1, 0],
});

// Circular outer R30 centred (40,40), depth 3 = one level.
function layer(isl: Isl, extra: object = {}): PlanInputLayer {
  return {
    layer: "X",
    part: "P",
    operation: "pocket",
    start_depth: 0,
    cut_depth: 3,
    est: {
      area_mm2: Math.PI * 900,
      perimeter_mm: 2 * Math.PI * 30,
      min_width_mm: 60,
      depth_mm: 3,
      corner_angles_deg: [],
      bbox_mm: [10, 10, 70, 70],
      shrink: 2 * Math.PI,
      loop_count: 1,
      notches: [],
      island_count: 1,
      islands: [isl],
      start_mm: [70, 40],
      winding_ccw: true,
      ...extra,
    },
  } as PlanInputLayer;
}

describe("estPocketIsland ring clip: rect island is not its bbox circle (v426ringclipbboxcircle)", () => {
  test("rect 30x20 centred prices kept arcs, not disc-closed/empty rings", () => {
    // Base (disc) 34.692564; flown runs k3 [31.317, 12.681]
    // x2, k4 [21.995] x2, k5 [10.464] x2.
    expect(estPocket(layer(rectIsl(40, 40, 30, 20)), tool, st, null, 0, 0)).toBeCloseTo(50.932398, 6);
  });

  test("rect 30x20 offset / square / tall / thin aspect forms", () => {
    expect(estPocket(layer(rectIsl(35, 40, 30, 20)), tool, st, null, 0, 0)).toBeCloseTo(61.538982, 6);
    expect(estPocket(layer(rectIsl(40, 40, 20, 20)), tool, st, null, 0, 0)).toBeCloseTo(50.89726, 6);
    expect(estPocket(layer(rectIsl(40, 40, 20, 30)), tool, st, null, 0, 0)).toBeCloseTo(50.706843, 6);
    expect(estPocket(layer(rectIsl(40, 40, 40, 10)), tool, st, null, 0, 0)).toBeCloseTo(65.926306, 6);
  });

  test("allowance 0.5 / overcut 0.5 move the keep zone (wallOff)", () => {
    expect(estPocket(layer(rectIsl(40, 40, 30, 20)), tool, st, null, 0.5, 0)).toBeCloseTo(52.921149, 6);
    expect(estPocket(layer(rectIsl(40, 40, 30, 20)), tool, st, null, 0, 0.5)).toBeCloseTo(53.541546, 6);
  });

  test("fresh record contour_factor at the 2pi cap still reads rect", () => {
    const got = estPocket(layer(rectIsl(40, 40, 30, 20, { contour_factor: 6.283 })), tool, st, null, 0, 0);
    expect(got).toBeCloseTo(50.93236, 4);
  });

  test("rect child host: rings are inset rectangles, island rect keep zone", () => {
    // Outer R40 c(50,50); rect child 40x30 hosts rect island
    // 30x10. Base 77.253198 (child set priced empty).
    const l = layer(rectIsl(50, 50, 30, 10), {
      area_mm2: Math.PI * 1600,
      perimeter_mm: 2 * Math.PI * 40,
      min_width_mm: 80,
      bbox_mm: [10, 10, 90, 90],
      start_mm: [90, 50],
      child_outers: [
        { bbox_mm: [30, 35, 70, 65], perimeter_mm: 140, shrink: 8, start_mm: [30, 35], collapse_mm: 15.026 },
      ],
    });
    expect(estPocket(l, tool, st, null, 0, 0)).toBeCloseTo(92.406365, 6);
  });

  test("circular child host: child rings clip against the rect island", () => {
    // Outer R40; circular child R25 hosts rect island 30x20.
    // Base 92.608429.
    const l = layer(rectIsl(50, 50, 30, 20), {
      area_mm2: Math.PI * 1600,
      perimeter_mm: 2 * Math.PI * 40,
      min_width_mm: 80,
      bbox_mm: [10, 10, 90, 90],
      start_mm: [90, 50],
      child_outers: [
        { bbox_mm: [25, 25, 75, 75], perimeter_mm: 157.08, shrink: 6.283, start_mm: [75, 50], collapse_mm: 25.001 },
      ],
    });
    expect(estPocket(l, tool, st, null, 0, 0)).toBeCloseTo(109.059915, 6);
  });

  // --- Byte-identical guards (green on base) ---
  test("circular islands keep the disc model byte-identical", () => {
    expect(estPocket(layer(circIsl(40, 40, 15)), tool, st, null, 0, 0)).toBeCloseTo(34.30916, 6);
    expect(estPocket(layer(circIsl(40, 40, 10)), tool, st, null, 0, 0)).toBeCloseTo(38.831634, 6);
  });

  test("rect outer + rect island already shape-true, unmoved", () => {
    const l = layer(rectIsl(50, 50, 30, 20), {
      area_mm2: 4200,
      perimeter_mm: 280,
      corner_angles_deg: [90, 90, 90, 90],
      bbox_mm: [10, 20, 90, 80],
      shrink: 8,
      start_mm: [10, 20],
    });
    expect(estPocket(l, tool, st, null, 0, 0)).toBeCloseTo(72.865162, 6);
  });

  test("hostile: concave-proven / unproven perim keeps the disc fallback", () => {
    // L island: perim reads rect, contour_factor proves
    // concavity — no rect clip invented.
    expect(
      estPocket(layer(rectIsl(40, 40, 30, 20, { contour_factor: 5.9 })), tool, st, null, 0, 0),
    ).toBeCloseTo(34.611469, 6);
    // Perim 90 on a 30x20 bbox proves no class.
    expect(
      estPocket(layer({ ...rectIsl(40, 40, 30, 20), perim_mm: 90 }), tool, st, null, 0, 0),
    ).toBeCloseTo(34.026011, 6);
  });

  test("hostile: NaN / huge perim keep the branch fallback, finite", () => {
    const fallback = estPocket(layer({ ...rectIsl(40, 40, 30, 20), perim_mm: Number.NaN }), tool, st, null, 0, 0);
    expect(fallback).toBeCloseTo(43.58364, 6);
    const huge = estPocket(layer({ ...rectIsl(40, 40, 30, 20), perim_mm: 1e9 }), tool, st, null, 0, 0);
    expect(Number.isFinite(huge)).toBe(true);
    // Cohort F stack re-pin: huge-perim fallback now reads
    // the NaN fallback 43.58364 (multi-island rect outer
    // admission in tree; the 0.860 outer-rect hostile drift
    // §5 noted is gone on the composed tree).
    expect(huge).toBeCloseTo(43.58364, 6);
  });

  test("facing island contours carry no term here (residual stands)", () => {
    const facing = (isl: Isl | null): PlanInputLayer =>
      ({
        layer: "FACING",
        part: "P",
        operation: "facing",
        start_depth: 0,
        cut_depth: 3,
        est: {
          area_mm2: 4800,
          perimeter_mm: 280,
          depth_mm: 3,
          bbox_mm: [10, 20, 90, 80],
          loop_count: 1,
          ...(isl ? { island_count: 1, islands: [isl] } : {}),
        },
      }) as PlanInputLayer;
    expect(estFacing(facing(rectIsl(50, 50, 30, 20)), tool, st)).toBe(estFacing(facing(null), tool, st));
  });

  test("cross-shift: interleaved pricing carries no state", () => {
    const rect = () => estPocket(layer(rectIsl(40, 40, 30, 20)), tool, st, null, 0, 0);
    const first = rect();
    estPocket(layer(circIsl(40, 40, 15)), tool, st, null, 0.5, 0);
    estPocket(layer(rectIsl(35, 40, 30, 20)), tool, st, null, 0, 0.5);
    expect(rect()).toBe(first);
    expect(first).toBeCloseTo(50.932398, 6);
  });
});
