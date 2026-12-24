// v426filledreclipphase (filledfirstsegphase §4.2):
// re-clipped runs (0.25 mm ledge re-clip) and island-clipped
// filled runs (1 mm island clip before the 2 mm ledge clip)
// carry a finer lattice than the rect first-seg model
// predicts; over-correction bounded ~1.75 mm/chain, no
// census form hit the re-clip path.
//
// Census Dec 11, 2026 on base fbc6db86 (generator primitives,
// probe in battery log; the rect phase model itself is
// v426filledfirstsegphase, DONE awaiting cohort, not in this
// tree — this slice prices only the island-lattice excess
// that is unpriced on THIS base, and names the composition):
// divider 60x40 gap6 EM6.35 forward chains: no island
// 12 chains/level, firstSeg mean 1.158 (2 mm lattice),
// excess mean 1.337 mm, rect-model prediction exact
// (over = 0.000). With an island (8 centres/radii swept):
// 13-18 forward chains/level, 12-18 island-clipped,
// firstSeg mean 0.49-0.57 max 0.980 (1 mm lattice:
// spacing edgeLen/ceil(edgeLen/1)), excess mean
// 0.62-0.86 mm/chain, sum 8.7-13.7 mm/level
// (0.58-0.91 s over 2 levels at feed 30). The rect (2 mm)
// model would subtract excess + over, over mean
// 0.62-1.07 mm/chain, max 2.679 — the filed ~1.75 bound
// is refuted on straight chains (rect excess up to
// 2*spacing ~3.92, actual ~1.2). Topslot+island: over
// mean 0.09-0.49, max 1.040.
// Re-clip reachability: 0 ledge re-clip runs across the
// divider/island/topslot/diagonal sweeps (43 forms);
// island 0.25 mm re-clip signature (all interior segments
// <0.3 mm) on at most 2/241 island runs in a 40-centre
// fine sweep, both short runs. On rect outlines a sampled
// segment's exact ledge gap is attained at an endpoint or
// plateau, so the ledge re-clip cannot fire there; it
// needs a non-rect segment chord grazing a ledge corner,
// where the rect lattice is already approximate
// (firstseg §4.1). Decision: no re-clip phase term; bound
// if it ever fires: firstSeg <= 0.25, actual excess
// <= 0.5 mm/chain, rect-model over-correction <= ~3.4
// mm/chain on that rare chain, recorded in battery §4.
// Island phase is the reachable term and is modelled:
// a ring the estimator's island obstacles clip was
// island-clipped by the generator (pocketRings 1 mm
// clipRing), so its runs' vertices are the 1 mm lattice
// (the later 2 mm ledge clip preserves them: segment
// length <= ~1, one sample per segment), and the forward
// flat's excess firstSeg*scale + chord - |end-v2| prices
// with v2 the next 1 mm-lattice point after the interval
// start. Non-island-clipped rings are untouched on this
// base (their 2 mm excess is firstsegphase's, awaiting
// cohort; at stack its lattice step must yield to 1 mm
// on island-clipped rings — same hunk, battery §4).
//
// Est vs flown (buildPocket moves, rapid 50 / plunge 10 /
// feed 30, depth 6, EM6.35), base fbc6db86:
// div60+isl c(14,10) r6 est 144.079 flown 142.972 gap 1.107
// div60+isl c(45,30) r6 est 144.032 flown 142.110 gap 1.921
// div60+isl c(30,30) r6 est 146.006 flown 143.657 gap 2.349
// topslot+isl c(14,14) r6 est 128.166 flown 127.442 gap 0.724
// Controls: div60 141.707 (gap 2.944, firstseg's excess),
// topslot 118.102 — byte-identical after this slice.
//
// Run: bun test lib/pipeline/filled_reclip_phase.test.ts
// Suite-debt re-pin (2026-12-20): filled nominal APPROACH rapid 10mm/50=0.200 (d1880clip 2fe1ecca, decision 0194b6c5 E3-netted); pins predate it, fresh-measured.
import { describe, test, expect } from "bun:test";
import {
  estPocket,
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
const tool = makeEndmill(6.35, st);

const DIV: PlanInputLayer["est"] = {
  area_mm2: 2313.6, perimeter_mm: 308, min_width_mm: 40, depth_mm: 6,
  bbox_mm: [0, 0, 60, 40], shrink: 8, loop_count: 1,
  notches: [
    { width_mm: 1.6, mouth_mm: 1.6, orig_mm: 55.6, bbox_mm: [0, 18.2, 27, 19.8] },
    { width_mm: 1.6, mouth_mm: 1.6, orig_mm: 55.6, bbox_mm: [33, 18.2, 60, 19.8] },
  ],
};
const TOP: PlanInputLayer["est"] = {
  area_mm2: 2392, perimeter_mm: 208, min_width_mm: 40, depth_mm: 6,
  bbox_mm: [0, 0, 60, 40], shrink: 8, loop_count: 1,
  notches: [{ width_mm: 2, mouth_mm: 2, orig_mm: 10, bbox_mm: [29, 36, 31, 40] }],
};
function layer(est: PlanInputLayer["est"]): PlanInputLayer {
  return { layer: "X", part: "P", operation: "pocket", start_depth: 0, cut_depth: 6, est };
}
function withIsland(base: PlanInputLayer["est"], cx: number, cy: number, r: number) {
  return layer({
    ...base, island_count: 1,
    islands: [{
      perim_mm: 2 * Math.PI * r,
      bbox_mm: [cx - r, cy - r, cx + r, cy + r] as [number, number, number, number],
      start_mm: [cx + r, cy] as [number, number], outward_mm: [1, 0] as [number, number],
    }],
  });
}

describe("island-clipped filled runs carry the 1mm lattice (v426filledreclipphase)", () => {
  // RED on base: gaps 1.107 / 1.921 / 2.349; island excess
  // sums 12.612 / 13.742 / 13.685 mm/level = 0.84 / 0.92 /
  // 0.91 s over 2 levels. Bounds leave the other terms
  // (non-island chains, contour form) in place.
  test("divider+island c(14,10) r6: gap under 0.7 (base 1.107)", () => {
    const got = estPocket(withIsland(DIV, 14, 10, 6), tool, st);
    expect(got - 142.972).toBeLessThan(0.7);
    expect(got).toBeGreaterThan(142.972 - 1.0);
  });
  test("divider+island c(45,30) r6: gap under 1.45 (base 1.921)", () => {
    const got = estPocket(withIsland(DIV, 45, 30, 6), tool, st);
    expect(got - 142.110).toBeLessThan(1.45);
    expect(got).toBeGreaterThan(142.110 - 1.0);
  });
  test("divider+island c(30,30) r6: gap under 1.9 (base 2.349)", () => {
    const got = estPocket(withIsland(DIV, 30, 30, 6), tool, st);
    expect(got - 143.657).toBeLessThan(1.9);
    expect(got).toBeGreaterThan(143.657 - 1.0);
  });
  // Topslot+island: excess sum 3.960 mm/level = 0.26 s;
  // bound is a guard both ways (base gap 0.724 already
  // inside it — a 2mm-lattice subtraction would take
  // another 0.17 s and still pass, so the divider bounds
  // above are the discriminating pins).
  test("topslot+island c(14,14) r6: gap bounded (base 0.724)", () => {
    const got = estPocket(withIsland(TOP, 14, 14, 6), tool, st);
    expect(Math.abs(got - 127.442)).toBeLessThan(0.75);
  });
  // No island: the 2mm excess is firstseg's (composed
  // stack value, samplerfrag included).
  test("divider no island: composed 137.880", () => {
    expect(estPocket(layer(DIV), tool, st)).toBeCloseTo(137.880179, 6);
  });
  test("topslot no island: byte-identical 118.302", () => {
    expect(estPocket(layer(TOP), tool, st))
      .toBeCloseTo(118.30218748615303, 9);
  });
  test("no-notch record: byte-identical (never enters filled model)", () => {
    expect(estPocket(layer({ ...TOP, notches: [] }), tool, st))
      .toBeCloseTo(66.05444282452605, 9);
  });
  // Hostile island/notch records: finite, no invented phase.
  test("hostile island and notch records price finite", () => {
    for (const isl of [
      { perim_mm: NaN, bbox_mm: [8, 4, 20, 16], start_mm: [20, 10], outward_mm: [1, 0] },
      { perim_mm: 1e9, bbox_mm: [0, 0, 1e9, 1e9], start_mm: [1e9, 10], outward_mm: [1, 0] },
      { perim_mm: 37.7, bbox_mm: [20, 16, 8, 4], start_mm: [20, 10], outward_mm: [1, 0] },
      { perim_mm: -5, bbox_mm: [-50, -50, -10, -10], start_mm: [-10, -30], outward_mm: [1, 0] },
    ] as const) {
      const got = estPocket(layer({
        ...DIV, island_count: 1,
        islands: [{ ...isl, bbox_mm: [...isl.bbox_mm] as [number, number, number, number], start_mm: [...isl.start_mm] as [number, number], outward_mm: [...isl.outward_mm] as [number, number] }],
      }), tool, st);
      expect(Number.isFinite(got)).toBe(true);
      expect(got).toBeGreaterThan(0);
    }
    for (const bb of [[NaN, 0, 10, 10], [0, 0, 1e9, 1e9], [31, 40, 29, 36]] as const) {
      const got = estPocket(layer({
        ...TOP,
        notches: [{ width_mm: 2, mouth_mm: 2, orig_mm: 10, bbox_mm: [...bb] as [number, number, number, number] }],
      }), tool, st);
      expect(Number.isFinite(got)).toBe(true);
      expect(got).toBeGreaterThan(0);
    }
  });
  // Island centre phase sweep: correction per chain is at
  // most 2*1mm spacing, so no centre position may price
  // wildly off the swept family (base est range across the
  // census centres 144.0-147.2; sweep stays in [138, 150]).
  test("island centre sweep bounded both signs", () => {
    for (let i = 0; i < 24; i++) {
      const cx = 10 + i * 1.7, cy = 8 + (i % 5) * 5.3;
      const got = estPocket(withIsland(DIV, cx, cy, 6), tool, st);
      expect(Number.isFinite(got)).toBe(true);
      // Composed sweep floor measured 137.42 (firstseg on
      // non-island rings + samplerfrag).
      expect(got).toBeGreaterThan(137);
      expect(got).toBeLessThan(150);
    }
  });
  // Cross-shift: pricing is stateless — same record priced
  // after other forms returns the identical value.
  test("cross-shift: repeat pricing byte-identical, no carried phase state", () => {
    const a = estPocket(withIsland(DIV, 14, 10, 6), tool, st);
    estPocket(layer(DIV), tool, st);
    estPocket(withIsland(TOP, 30, 20, 10), tool, st);
    const b = estPocket(withIsland(DIV, 14, 10, 6), tool, st);
    expect(b).toBe(a);
  });
});
