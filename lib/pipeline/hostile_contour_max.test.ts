// Hostile contour_max_mm on a rect-admitted island drops the
// contour term while the generator flies the contour
// (islandchordprice §4.3, v426hostilecontourmax).
//
// Census (probe/probe2, scratch v426hostilecontourmax, base
// fbc6db86; EM9.53 feed 30 plunge 10, depth 3 one level,
// allowance 0 unless stated):
//   rect 100x60 / island rect 40x16 (perim 112, rect proof):
//     absent/9999 66.541454; contour_max 2.001 (or 0.001, or
//     exactly toolR 4.765) 57.125535 — the whole contour +
//     entry (-11.122) dropped on a bogus field. With the
//     honest factor grafted too (6.283 + max 2.001) still
//     57.125535 vs factor-only 66.541395. Circle island R20
//     (perim 125.664, circle proof): 85.958893 -> 73.941829.
//     NaN/-5/0/1e9/Infinity and max 4.766 (> d) already price
//     as absent — only a finite positive max <= d drops.
//   Same helper, other sites: circular outer R50 / rect
//     island 96.600825 -> 55.838581; estFinish EM6.35
//     21.967468 -> 12.202784. One guard in islandContourLen
//     covers filled/island/finish sites alike.
//   Honest vanish always carries a concave witness: U notch4
//     factor 5.425 max 2.001; poly U notch4 5.925/2.001,
//     notch20 6.073/3.586 (densification); chamfer+slit
//     60x40 whose perim 200 coincides with the rect proof
//     5.425/2.001 — perim/bbox alone would restore its
//     legitimately vanished contour (+17.435 phantom), the
//     factor witness is what separates it. L/staircase/plus
//     rect-perim forms never vanish outward (max 9999,
//     factor 5.854/4.996/4.566): a hostile max grafted on an
//     L record (factor 5.854) is field-indistinguishable
//     from the chamfer+slit honest form — pinned dropped
//     below as the bounded residual, not restored.
//   Rect/circle honest emission is factor 6.283 capped +
//     max 9999; a capped factor is kink-ambiguous in general
//     (islandContourLen note), so the guard needs BOTH
//     witnesses: perim/bbox rect proof (the islandouterrect
//     admission tolerance) AND no concave factor (absent —
//     stored pre-field record — or capped). Circle-proof
//     excluded: max-only circle-proof is the poly-era legit
//     vanish form (annulus pins), trusted as today.
//     The remaining legit counterexample needs a triple
//     coincidence (perim proof + kink excess offsetting a
//     bay deficit up to the cap + finite max); bounded by
//     one contour term, filed in the battery log §4.
//
// Run: bun test lib/pipeline/hostile_contour_max.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFinish,
  estPocket,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { islandContourFields } from "./classify.ts";
import type { ClassSeg, Pt } from "../geometry/index.ts";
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
const em953 = makeEndmill(9.53, st); // feed 30, plunge 10, R 4.765
const em635 = makeEndmill(6.35, st);

// Rect outer 100x60, island rect 40x16 centred (50,30).
function rectLayer(extra: Record<string, unknown> = {}, isl: Record<string, unknown> = {}): PlanInputLayer {
  return {
    layer: "POCKET_D3.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 3,
    est: {
      area_mm2: 100 * 60 - 40 * 16, perimeter_mm: 320, min_width_mm: 60,
      depth_mm: 3, corner_angles_deg: [90, 90, 90, 90],
      bbox_mm: [0, 0, 100, 60], shrink: 8, loop_count: 1, notches: [],
      island_count: 1,
      islands: [{
        perim_mm: 112, bbox_mm: [30, 22, 70, 38],
        start_mm: [70, 30], outward_mm: [1, 0], ...extra, ...isl,
      }],
      start_mm: [0, 0], winding_ccw: true,
    },
  } as PlanInputLayer;
}
const price = (l: PlanInputLayer) => estPocket(l, em953, st, null, 0, 0);

describe("hostile contour_max on a proven rect/circle island", () => {
  test("rect island: finite max <= d prices as absent (base: -11.122 dropped)", () => {
    expect(price(rectLayer())).toBeCloseTo(66.541454, 6);
    for (const m of [2.001, 0.001, 4.765]) {
      expect(price(rectLayer({ contour_max_mm: m }))).toBeCloseTo(66.541454, 6);
    }
  });
  test("honest capped factor + hostile max: factor price stands", () => {
    expect(price(rectLayer({ contour_factor: 6.283 }))).toBeCloseTo(66.541395, 6);
    expect(price(rectLayer({ contour_factor: 6.283, contour_max_mm: 2.001 })))
      .toBeCloseTo(66.541395, 6);
  });
  test("circle island R20: max-only stays trusted (poly-era form, residual)", () => {
    // Circle-proof excluded from the guard: a max-only
    // circle-proof record is the poly-era legit vanish form
    // pinned by islandconcavepolyvanish (annulus); a hostile
    // graft there is field-indistinguishable, bounded by one
    // contour term, filed §4.
    const isl = { perim_mm: 125.664, bbox_mm: [30, 10, 70, 50], start_mm: [70, 30] };
    expect(price(rectLayer({}, isl))).toBeCloseTo(85.958893, 6);
    expect(price(rectLayer({ contour_max_mm: 2.001 }, isl))).toBeCloseTo(73.941829, 6);
  });
  test("allowance moves d: max at d = toolR + allowance still restored", () => {
    expect(estPocket(rectLayer(), em953, st, null, 0.5, 0)).toBeCloseTo(65.305982, 6);
    expect(estPocket(rectLayer({ contour_max_mm: 5.265 }), em953, st, null, 0.5, 0))
      .toBeCloseTo(65.305982, 6);
  });
  test("circular outer + finish sites share the guard", () => {
    const circ = (extra: Record<string, unknown> = {}): PlanInputLayer => ({
      layer: "POCKET_D3.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 3,
      est: {
        area_mm2: Math.PI * 2500 - 640, perimeter_mm: 314.159, min_width_mm: 100,
        depth_mm: 3, corner_angles_deg: [], bbox_mm: [0, 0, 100, 100],
        shrink: 6.283, loop_count: 1, notches: [], island_count: 1,
        islands: [{
          perim_mm: 112, bbox_mm: [30, 42, 70, 58],
          start_mm: [70, 50], outward_mm: [1, 0], ...extra,
        }],
        start_mm: [100, 50], winding_ccw: true,
      },
    } as PlanInputLayer);
    expect(price(circ())).toBeCloseTo(96.600825, 6);
    expect(price(circ({ contour_max_mm: 2.001 }))).toBeCloseTo(96.600825, 6);
    const fin = (extra: Record<string, unknown> = {}): PlanInputLayer => ({
      layer: "POCKET_D8.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 8,
      est: {
        perimeter_mm: 188.496, depth_mm: 8, loop_count: 1, island_count: 1,
        islands: [{
          perim_mm: 112, bbox_mm: [30, 42, 70, 58],
          start_mm: [70, 50], outward_mm: [1, 0], ...extra,
        }],
      },
    } as PlanInputLayer);
    expect(estFinish(fin(), em635, st)).toBeCloseTo(21.967468, 6);
    expect(estFinish(fin({ contour_max_mm: 2.001 }), em635, st)).toBeCloseTo(21.967468, 6);
  });
});

describe("legit / already-safe forms stay byte-identical", () => {
  test("bogus max values already price as absent", () => {
    for (const m of [NaN, -5, 0, 1e9, Infinity, 9999, 4.766]) {
      expect(price(rectLayer({ contour_max_mm: m }))).toBeCloseTo(66.541454, 6);
    }
  });
  test("concave witness: chamfer+slit rect-proof coincidence keeps its vanish", () => {
    // Island perim 200 = 2(60+40) rect proof, but factor
    // 5.425 + max 2.001 is the honest chamfer+slit emission
    // (census) — contour legitimately vanished, stays dropped.
    const cs = (extra: Record<string, unknown> = {}): PlanInputLayer => ({
      layer: "POCKET_D3.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 3,
      est: {
        area_mm2: 8000 - 2200, perimeter_mm: 360, min_width_mm: 80,
        depth_mm: 3, corner_angles_deg: [90, 90, 90, 90],
        bbox_mm: [0, 0, 100, 80], shrink: 8, loop_count: 1, notches: [],
        island_count: 1,
        islands: [{
          perim_mm: 200, bbox_mm: [20, 20, 80, 60],
          start_mm: [80, 40], outward_mm: [1, 0], ...extra,
        }],
        start_mm: [0, 0], winding_ccw: true,
      },
    } as PlanInputLayer);
    expect(price(cs())).toBeCloseTo(66.496986, 6);
    expect(price(cs({ contour_factor: 5.425, contour_max_mm: 2.001 })))
      .toBeCloseTo(62.306367, 6);
  });
  test("concave witness: L-form factor 5.854 + hostile max stays dropped (residual)", () => {
    // Field-indistinguishable from the honest bay form above;
    // bounded by one contour term, filed §4 — not restored.
    expect(price(rectLayer({ contour_factor: 5.854, contour_max_mm: 2.001 })))
      .toBeCloseTo(57.125535, 6);
  });
  test("legit U island (no rect proof) keeps vanish + forming prices", () => {
    const u = (extra: Record<string, unknown> = {}): PlanInputLayer => ({
      layer: "POCKET_D3.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 3,
      est: {
        area_mm2: Math.PI * 3600 - 1600, perimeter_mm: 376.991, min_width_mm: 120,
        depth_mm: 3, corner_angles_deg: [], bbox_mm: [0, 0, 120, 120],
        shrink: 6.283, loop_count: 1, notches: [], island_count: 1,
        islands: [{
          perim_mm: 240, bbox_mm: [30, 40, 90, 80],
          start_mm: [90, 60], outward_mm: [1, 0], ...extra,
        }],
        start_mm: [120, 60], winding_ccw: true,
      },
    } as PlanInputLayer);
    expect(price(u())).toBeCloseTo(89.184, 6);
    expect(price(u({ contour_factor: 5.425, contour_max_mm: 2.001 })))
      .toBeCloseTo(70.499285, 6);
    expect(price(u({ contour_factor: 5.425, contour_max_mm: 10.001 })))
      .toBeCloseTo(88.911391, 6);
    // Max-only stored poly-era form (no factor, no rect
    // proof): trusted as today.
    expect(price(u({ contour_max_mm: 2.001 }))).toBeCloseTo(70.499285, 6);
  });
  test("cross-shift: repeat plan byte-identical, stored absent == 9999", () => {
    const l = rectLayer({ contour_max_mm: 2.001 });
    expect(price(l)).toBe(price(l));
    expect(price(rectLayer())).toBe(price(rectLayer({ contour_max_mm: 9999 })));
  });
  test("classifier census pins: rect capped/9999, bay forms concave", () => {
    const loop = (pts: [number, number][]): ClassSeg[] =>
      pts.map((p, i) => ({
        kind: "line" as const,
        p1: { x: p[0], y: p[1] },
        p2: { x: pts[(i + 1) % pts.length]![0], y: pts[(i + 1) % pts.length]![1] },
      }));
    const poly = (pts: [number, number][]): Pt[] => pts.map(([x, y]) => ({ x, y }));
    const fields = (pts: [number, number][]) => islandContourFields(loop(pts), poly(pts));
    expect(fields([[0, 0], [40, 0], [40, 16], [0, 16]]))
      .toEqual({ contour_factor: 6.283, contour_max_mm: 9999 });
    expect(fields([[0, 0], [40, 0], [40, 8], [8, 8], [8, 16], [0, 16]]))
      .toEqual({ contour_factor: 5.854, contour_max_mm: 9999, short_segments: [32, 8] }); // cohort H: islandshortseg field
    // Chamfer+slit: perim 200 rect proof, honest vanish.
    expect(fields([[12, 0], [48, 0], [60, 12], [60, 28], [48, 40], [32, 40],
      [32, 25.941], [28, 25.941], [28, 40], [12, 40], [0, 28], [0, 12]]))
      .toEqual({ contour_factor: 5.425, contour_max_mm: 2.001, short_segments: [14.059, 14.059] }); // islandshortseg
  });
});
