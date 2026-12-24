// v426elsemrrcap (slotmrrcap battery §4.1 residual): the
// else branch of estPocket prices cutT = min(mrrT, fullT)
// (feedT already outside the min); the filled branch has no
// MRR cap at all (cutT = nPasses*cutLenPerLevel/feed — the
// bull filled pin below prices 113.480 against a 66.950 MRR
// sweep, uncapped on base). Census on base fbc6db86 (probe
// ~/workspace/tmp-scratch/v426elsemrrcap/, EM6.35 feed30
// plunge10 stepdown3 stepover2.54 depth3 unless noted;
// flown = pocketRings ring-length sum / feed):
//
// - Planner-range else forms never bind: consistent rects
//   8x6..100x60, circles R5..R40, hex/triangle, allowance
//   0.5, bull pitch, and overcut up to the planner cap
//   (oc <= min(1.0, minWidth/4), and only for a too-wide
//   tool, so genWallOff ~= minWidth/2) all read
//   fullT/mrrT 0.21..0.96. The MRR sweep charges the wall
//   band the rings do not tile, so a consistent ring sum
//   sits below it until the rings expand past the outline.
// - The cap binds legitimately only when overcut expands
//   the rings well past that: rect40 oc2 fullT 21.217 >
//   mrrT 20.997 (flown 636.48 mm / 30 = 21.216), oc3
//   23.350 > 20.997 (flown 700.48/30 = 23.349); circR40
//   oc2 66.301 > 65.965 (flown 1988.80/30 = 66.293),
//   oc2.5 67.976 > 65.965 (flown 2039.08/30 = 67.969).
//   Reachable via a raised max_overcut_mm_per_side config
//   or a stored/hand plan; the default planner cap (1.0)
//   never reaches it on a consistent else descriptor.
// - The cap's guard purpose is descriptor falsification:
//   perim>>area (area400/perim800 fullT/mrrT 31.7), shrink
//   ~0 (rect40 shrink0 ratio 1.78, shrink0.5 1.72), tiny
//   area (area10/perim160 ratio 130.9) — the linear ring
//   model keeps counting perimeter the offsetting
//   generator fragments/collapses away, so uncapping
//   unconditionally would explode those prices.
//
// Trust bound (per branch): the priced ring sum obeys
//   sum_k max(0, P - s*(w + k*pitch)) <= P^2/(2*s*pitch) + P
// so fullT/mrrT <= P^2/(2*s*area) + pitch*P/area (+ ramp
// drop*pitch/area), with s the priced shrink factor and
// area the MRR area parameter. Consistent else descriptors
// read P^2/(2*s*area) = 1.0 (rect40, circR40, hex, eq
// triangle — the tangential identity), <= ~1.19 over the
// else rect aspect range, 1.05 with allowance area; the
// falsified forms above read 5..131. Uncap only when
// P^2 <= 2.6*s*area (ratio bound 1.3 + discrete terms),
// genWallOff >= 0 (rings inside the outline; oc > toolR
// centreline records stay capped — EM1.59 rect40 oc1
// genWallOff -0.216 stays at its base price), and all
// terms finite/positive. Everything else keeps
// min(mrrT, fullT) byte-identical.
//
// Run: bun test lib/pipeline/est_pocket_else_mrr_cap.test.ts
// Suite-debt re-pin (2026-12-20): filled nominal APPROACH rapid 10mm/50=0.200 (d1880clip 2fe1ecca, decision 0194b6c5 E3-netted); pins predate it, fresh-measured.
import { describe, test, expect } from "bun:test";
import {
  estPocket,
  makeBullNosePlanTool,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  adaptive_clearing: false, // v428fullpasspinsweep: conventional-model pins; adaptive default-ON reprices morph pockets x1.1/chip-factor (fullpass_pin_sweep.test.ts)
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
const EM = makeEndmill(6.35, st);
const EM159 = makeEndmill(1.5875, st);
const bull = makeBullNosePlanTool(6.35, 2, st);

function layer(
  area: number,
  perim: number,
  minW: number,
  bbox: [number, number, number, number],
  shrink: number,
  depth = 3,
): PlanInputLayer {
  return {
    layer: "POCKET",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: {
      area_mm2: area,
      perimeter_mm: perim,
      min_width_mm: minW,
      depth_mm: depth,
      bbox_mm: bbox,
      shrink,
      loop_count: 1,
      notches: [],
    },
  } as PlanInputLayer;
}
const rect40 = () => layer(1600, 160, 40, [0, 0, 40, 40], 8);
const circ40 = () =>
  layer(Math.PI * 1600, 2 * Math.PI * 40, 80, [-40, -40, 40, 40], 2 * Math.PI);

describe("else-branch MRR cap: trust-bound-gated removal", () => {
  test("overcut-expanded rings price the flown ring sum, not the MRR cap", () => {
    // Base (capped) + (fullT - mrrT), analytic deltas in header.
    expect(estPocket(rect40(), EM, st, null, 0, 2)).toBeCloseTo(27.692328721825675, 6);
    expect(estPocket(rect40(), EM, st, null, 0, 3)).toBeCloseTo(30.092278547591903, 6);
    expect(estPocket(circ40(), EM, st, null, 0, 2)).toBeCloseTo(76.56436945347318, 6);
    expect(estPocket(circ40(), EM, st, null, 0, 2.5)).toBeCloseTo(78.34459747728258, 6);
    // Allowance-adjusted area parameter composes (gate 1.053).
    expect(estPocket(rect40(), EM, st, 1520, 0.5, 2)).toBeCloseTo(26.492355860716522, 6);
  });

  test("planner-range controls unmoved (cap never binds)", () => {
    expect(estPocket(rect40(), EM, st, null, 0, 0)).toBeCloseTo(23.03844760804268, 6);
    expect(estPocket(rect40(), EM, st, null, 0, 1)).toBeCloseTo(25.29238452078129, 6);
    expect(estPocket(circ40(), EM, st, null, 0, 1)).toBeCloseTo(72.975, 3);
  });

  test("filled branch already uncapped (census pin)", () => {
    const filled = {
      layer: "POCKET_D3.00",
      operation: "pocket",
      part: "P01",
      start_depth: 0,
      cut_depth: 3,
      est: {
        area_mm2: 2360,
        perimeter_mm: 220,
        min_width_mm: 40,
        depth_mm: 3,
        bbox_mm: [0, 0, 60, 40],
        shrink: 8,
        loop_count: 1,
        notches: [{ width_mm: 4, mouth_mm: 4, orig_mm: 24, bbox_mm: [28, 30, 32, 40] }],
      },
    } as unknown as PlanInputLayer;
    // 113.480 >> MRR sweep 2360/(30*1.175) = 66.950: no cap to remove.
    expect(estPocket(filled, bull, st)).toBeCloseTo(113.680328, 6);
  });

  test("hostile/falsified descriptors stay capped, bounded finite", () => {
    // perim>>area, shrink~0, tiny area: gate fails, base price stands.
    expect(estPocket(layer(400, 800, 40, [0, 0, 40, 40], 8), EM, st)).toBeCloseTo(32.437343832021, 6);
    expect(estPocket(layer(1600, 160, 40, [0, 0, 40, 40], 0), EM, st)).toBeCloseTo(27.69870866141732, 6);
    expect(estPocket(layer(10, 160, 40, [0, 0, 40, 40], 8), EM, st)).toBeCloseTo(5.985900262467191, 6);
    // NaN descriptors price the guarded rect40, never NaN seconds.
    expect(estPocket(layer(NaN, 160, 40, [0, 0, 40, 40], 8), EM, st)).toBeCloseTo(23.03844760804268, 6);
    expect(estPocket(layer(1600, NaN, 40, [0, 0, 40, 40], 8), EM, st)).toBeCloseTo(23.03844760804268, 6);
    const huge = estPocket(layer(1600, 1e6, 40, [0, 0, 40, 40], 8), EM, st);
    expect(Number.isFinite(huge)).toBe(true);
    expect(huge).toBeCloseTo(33354.852041994745, 3); // tail-priced on base too; cut stays capped
    // genWallOff < 0 (oc > toolR centreline record): stays capped.
    expect(estPocket(rect40(), EM159, st, null, 0, 1)).toBeCloseTo(1301.112556052081, 6);
  });

  test("cross-shift: repeat plan byte-identical; old record without shrink unmoved", () => {
    const a = estPocket(rect40(), EM, st, null, 0, 2);
    const b = estPocket(rect40(), EM, st, null, 0, 2);
    expect(a).toBe(b);
    const old = rect40();
    delete (old.est as Record<string, unknown>).shrink;
    // Absent shrink: else ring model does not engage (pure MRR path),
    // pre-fix stored record prices exactly as on base.
    expect(estPocket(old, EM, st, null, 0, 2)).toBeCloseTo(26.946711631988517, 6);
  });
});
