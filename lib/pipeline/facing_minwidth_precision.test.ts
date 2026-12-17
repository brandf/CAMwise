// V4.26 facingminwidth3dp (facinganchor3dp §4.1
// residual): facing anchors/bbox/outlines are exact, but
// min_width_mm / area_mm2 / perimeter_mm remain 3 dp at
// emission (profile + facing ests), at the merge fold
// (area/perim sum, min_width min-fold, all re-rounded),
// and at fixFacingLayers (appended facing min_width
// re-rounded from the profile record).
//
// Consumers (census Dec 16, 2026, base dab3910a; battery
// log §0): min_width is read FIRST by the facing tool-fit
// gate (fits(dia, mw): dia <= mw - min(0.5, dia/2), hard
// rule, largest fitting tool wins) and by estFacing's
// sharp-side vanish gate (2*toolR >= minSide, min_width
// preferred over the exact bbox). perimeter prices the
// contour length linearly (perim - toolR*sharp + ...);
// area+perimeter price the anchor-only inset/meanRun
// raster fallback (area unused when flown outlines price
// the raster). fixFacingLayers copies profile
// area/perimeter and re-rounds min_width; merge folds
// sum/min with a 3 dp re-round; layout does not touch
// the three (translation-invariant).
//
// Census (deterministic synthetic wires x standard dias,
// exact fields vs 3 dp fields, all else identical):
// continuous price is immaterial — general rect outlines
// max est delta 2.5e-4 s, anchor-only 4.3e-4 s, circle
// anchor-only 4.4e-4 s; isolated area <= 5.4e-5 s (0 with
// outlines), perimeter <= 6.0e-5 s, min_width 0 off-gate.
// The gates are material: fits flips on 49-50 of 201
// swept widths within +-0.001 mm of the threshold for
// dias 12.7/9.525/6.35/3.175 (threshold a 3 dp multiple:
// 3 dp rounds a just-too-narrow width UP to the threshold
// and admits the tool; 4.7625/1.5875 thresholds are
// half-thousandths, no flip). Exemplar mw 6.8496
// (r3 6.85): EM6.35 refused exact, admitted 3 dp —
// estFacing 13.354 s at EM6.35 vs 42.272 s at the exact
// largest fitting EM4.7625. Vanish flips likewise
// (mw 6.3504, r3 6.35: contour survives exact, vanishes
// 3 dp; est 11.170 -> 4.791 s with outlines, 8.710 ->
// 1.320 s anchor-only; that dia fails fits, so the
// vanish flip prices direct/stored estFacing calls, the
// fits flip is the plan-reachable one). Profile
// perimeter also feeds the tab-count tiers (80/150 mm,
// same 50/201 flip class).
// Fix (M2): exact area/min_width/perimeter on the
// profile + facing ests (the profile record is the
// fix-up source, the facinganchor3dp bbox pattern),
// unrounded merge sum/min-fold (3 dp records sum/min
// unchanged up to fp dust), exact fix-up min_width.
// Pocket/through-cut/island descriptors stay 3 dp. Old
// estimates carrying 3 dp fields price exactly as
// before — the fields are the record; only emission /
// fold / copy change.
//
// Run: bun test lib/pipeline/facing_minwidth_precision.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFacing,
  fits,
  fixFacingLayers,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { facingOutlinesMm, mergeLayerEstimate } from "./classify.ts";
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
const SETTINGS = toolplanSettings(CFG);
const r3 = (v: number) => Math.round(v * 1000) / 1000;

// Rect exemplar: length L, width = min_width under test.
const L = 80.123456789;
function rectEst(mw: number, exact: boolean, outlines: boolean, sharp: boolean) {
  const f = exact ? (v: number) => v : r3;
  const x0 = 0.123456789;
  const y0 = 0.234567891;
  const pts: Pt[] = [
    { x: x0, y: y0 },
    { x: x0 + L, y: y0 },
    { x: x0 + L, y: y0 + mw },
    { x: x0, y: y0 + mw },
  ];
  const segs: ClassSeg[] = pts.map((p, i) => ({
    kind: "line",
    p1: p,
    p2: pts[(i + 1) % 4]!,
  }));
  const est: Record<string, unknown> = {
    area_mm2: f(L * mw),
    perimeter_mm: f(2 * (L + mw)),
    min_width_mm: f(mw),
    depth_mm: 3,
    bbox_mm: [x0, y0, x0 + L, y0 + mw],
    loop_count: 1,
    start_mm: [x0, y0],
    outward_mm: [-1, 0],
    offset_mm: [-1, Math.SQRT2 - 1],
    edge_ys_mm: [y0, y0 + mw],
  };
  if (sharp) {
    est.contour_sharp = 8;
    est.contour_round_joins = [
      [Math.PI / 2, 100],
      [Math.PI / 2, 100],
      [Math.PI / 2, 100],
      [Math.PI / 2, 100],
    ];
  }
  if (outlines) est.facing_outlines_mm = facingOutlinesMm(segs, pts);
  return est;
}
function facingLayer(est: Record<string, unknown>): PlanInputLayer {
  return { layer: "L", operation: "facing", start_depth: 0, cut_depth: 3, est } as PlanInputLayer;
}

describe("facing min_width/area/perimeter exact (v426facingminwidth3dp)", () => {
  test("fits gate: exact min_width refuses EM6.35, 3 dp admits it", () => {
    const mw = 6.8496; // threshold 6.85, r3 rounds up to it
    expect(r3(mw)).toBe(6.85);
    expect(fits(6.35, mw)).toBe(false);
    expect(fits(6.35, r3(mw))).toBe(true);
    expect(fits(4.7625, mw)).toBe(true);
    // The admitted tool prices far under the exact largest
    // fitting tool — the gate flip is the material delta.
    const exact = rectEst(mw, true, true, false);
    expect(estFacing(facingLayer(exact), makeEndmill(6.35, SETTINGS), SETTINGS))
      .toBeCloseTo(13.353556590923493, 9);
    expect(estFacing(facingLayer(exact), makeEndmill(4.7625, SETTINGS), SETTINGS))
      .toBeCloseTo(42.27248452696184, 9);
    // Old 3 dp estimate prices exactly as before.
    const rounded = rectEst(mw, false, true, false);
    expect(estFacing(facingLayer(rounded), makeEndmill(6.35, SETTINGS), SETTINGS))
      .toBeCloseTo(13.353552804990162, 9);
  });

  test("vanish gate: exact min_width keeps the contour, 3 dp vanishes it", () => {
    const mw = 6.3504; // dia 6.35 < mw exact, == r3(mw)
    expect(r3(mw)).toBe(6.35);
    const exact = rectEst(mw, true, true, true);
    const rounded = rectEst(mw, false, true, true);
    expect(estFacing(facingLayer(exact), makeEndmill(6.35, SETTINGS), SETTINGS))
      .toBeCloseTo(11.169667855943171, 9);
    // Old 3 dp estimate prices exactly as before.
    expect(estFacing(facingLayer(rounded), makeEndmill(6.35, SETTINGS), SETTINGS))
      .toBeCloseTo(4.790565625000001, 9);
    const exactAo = rectEst(mw, true, false, true);
    const roundedAo = rectEst(mw, false, false, true);
    expect(estFacing(facingLayer(exactAo), makeEndmill(6.35, SETTINGS), SETTINGS))
      .toBeCloseTo(8.709902230943172, 9);
    expect(estFacing(facingLayer(roundedAo), makeEndmill(6.35, SETTINGS), SETTINGS))
      .toBeCloseTo(1.32, 9);
  });

  test("merge fold: exact area/perimeter sum, exact min_width min-fold", () => {
    const e0: Record<string, unknown> = {
      area_mm2: 100.123456789,
      perimeter_mm: 40.123456789,
      min_width_mm: 6.8496,
      bbox_mm: [0.123456789, 0.234567891, 80.123456789, 7.084167891],
    };
    mergeLayerEstimate(e0 as never, {
      area_mm2: 50.987654321,
      perimeter_mm: 30.987654321,
      min_width_mm: 7.123456789,
      bbox_mm: [0.123456789, 0.234567891, 80.123456789, 7.35802468],
    } as never);
    expect(e0.area_mm2).toBe(100.123456789 + 50.987654321);
    expect(e0.perimeter_mm).toBe(40.123456789 + 30.987654321);
    expect(e0.min_width_mm).toBe(6.8496);
    // 3 dp records fold unchanged.
    const old: Record<string, unknown> = {
      area_mm2: 100.125,
      perimeter_mm: 40.375,
      min_width_mm: 6.85,
    };
    mergeLayerEstimate(old as never, {
      area_mm2: 50.375,
      perimeter_mm: 30.625,
      min_width_mm: 7.125,
    } as never);
    expect(old.area_mm2).toBe(150.5);
    expect(old.perimeter_mm).toBe(71);
    expect(old.min_width_mm).toBe(6.85);
  });

  test("fix-up copies exact area/perimeter/min_width to appended facing", () => {
    const layers = [
      {
        layer: "P01__PROFILE_THRU", part: "P01", operation: "profile",
        start_depth: 0, cut_depth: 10, segment_count: 4,
        est: {
          area_mm2: 548.123456789,
          perimeter_mm: 173.946913578,
          min_width_mm: 6.8496,
          bbox_mm: [0.123456789, 0.234567891, 80.247246578, 7.084167891],
        },
      },
    ] as never[];
    const parts = [{ name: "P01", z_top: 10, thickness: 10 }] as never[];
    fixFacingLayers(layers as never, parts as never, 13);
    const facing = (layers as unknown as { operation: string; est: Record<string, unknown> }[])
      .find((l) => l.operation === "facing")!;
    expect(facing.est.area_mm2).toBe(548.123456789);
    expect(facing.est.perimeter_mm).toBe(173.946913578);
    expect(facing.est.min_width_mm).toBe(6.8496);
    // The copied width refuses EM6.35 at the fits gate.
    expect(fits(6.35, facing.est.min_width_mm as number)).toBe(false);
  });
});
