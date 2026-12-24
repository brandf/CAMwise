// v426filledfirstsegphase: filled forward-flat first-segment
// over-price. estPocketFilled prices a forward-flat run as
// flat len + full chord |end-start|, but the generator's
// forward flat (contourMoves(run) from the ramp's end) feeds
// end -> second vertex first, then the remaining vertices:
// flown flat = |end-v2| + (len - firstSeg), where firstSeg is
// the run's first segment (clip crossing -> first 2 mm-lattice
// sample, clipRing). Excess = firstSeg + |end-start| -
// |end-v2|, in [0, 2*firstSeg] (triangle inequality): ~2*
// firstSeg on a straight fragment, ~firstSeg on a
// corner-wrapping run (first seg perpendicular to the chord).
// Backward-flat and closed runs price exact (no chord term).
//
// Census Dec 11, 2026 (buildPocket moves, generator
// primitives; probe in battery log): phase sweep 56 divider
// forms, 1089 forward chains/level: firstSeg in [0.017,
// 1.983], mean 0.992 (uniform on (0, spacing], spacing =
// edgeLen/ceil(edgeLen/2) in (1,2]); excess mean 1.103 mm =
// 0.037 s/chain at feed 30 (the brief's ~0.06 assumed every
// chain straight; 967/1089 chains wrap a corner, ratio ~1,
// 122 straight fragments ratio ~2). Production divider
// (133x99.5, depth 18.8, rect-divider outline) est vs flown
// and total first-seg excess: EM6.35 3119.654/3116.131
// excess 7.466 (other terms -3.94: correction overshoots
// into a -0.13% gap, bounded below); EM9.53 1978.503/
// 1970.293 excess 6.353; EM12.70 1410.021/1390.968 excess
// 2.204 (not the filed ~6 s: 77 forward of 98 chains, mean
// excess 0.859 mm; the rest of the 19.05 gap is the
// sampler-missed fragment, filledsamplerfrag's); EM19.05
// 805.289/796.346 excess 2.818. Divider 60x40 gap6 EM6.35:
// 141.707/138.763 excess 1.069. Top-edge slot: 0 forward
// chains (backward/closed), est exact-form 118.102 — must
// stay byte-identical. Rounded-corner divider (r15): excess
// 9.119 mm/level vs sharp-rect 9.446 — rect-lattice phase
// prediction errs ~0.3 mm/level there, bounded by spacing.
// Circle-slot: all backward, excess 0.
//
// The lattice is reconstructable from the estimator's own
// rect ring: clipRing samples each ring segment at spacing
// len/ceil(len/2) anchored at the segment start; on a rect
// ring the segments are the rect edges, so v2 is the next
// lattice point after the interval start along the ring.
// Verified exact on the production form (predicted v2 =
// generator v2 to 0.01 on every EM12.70 chain). No
// calibration constant: phase from geometry, correction
// firstSeg*scale + (|end-start| - |end-v2|) per forward run.
//
// Run: bun test lib/pipeline/filled_first_seg_phase.test.ts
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

function layer(est: PlanInputLayer["est"], depth = 6): PlanInputLayer {
  return { layer: "X", part: "P", operation: "pocket", start_depth: 0, cut_depth: depth, est };
}

const PROD: PlanInputLayer["est"] = {
  area_mm2: 13032.435, perimeter_mm: 705.283, min_width_mm: 99.5,
  depth_mm: 18.8, bbox_mm: [0, 0, 133, 99.5], shrink: 8, loop_count: 1,
  notches: [
    { width_mm: 1.6, mouth_mm: 1.6, orig_mm: 122.6, bbox_mm: [72.5, 64, 133, 65.6] },
    { width_mm: 1.6, mouth_mm: 1.6, orig_mm: 122.6, bbox_mm: [0, 64, 60.5, 65.6] },
  ],
};
const DIV60: PlanInputLayer["est"] = {
  area_mm2: 2313.6, perimeter_mm: 308, min_width_mm: 40, depth_mm: 6,
  bbox_mm: [0, 0, 60, 40], shrink: 8, loop_count: 1,
  notches: [
    { width_mm: 1.6, mouth_mm: 1.6, orig_mm: 55.6, bbox_mm: [0, 18.2, 27, 19.8] },
    { width_mm: 1.6, mouth_mm: 1.6, orig_mm: 55.6, bbox_mm: [33, 18.2, 60, 19.8] },
  ],
};
const TOPSLOT: PlanInputLayer["est"] = {
  area_mm2: 2392, perimeter_mm: 208, min_width_mm: 40, depth_mm: 6,
  bbox_mm: [0, 0, 60, 40], shrink: 8, loop_count: 1,
  notches: [{ width_mm: 2, mouth_mm: 2, orig_mm: 10, bbox_mm: [29, 36, 31, 40] }],
};

describe("filled forward-flat first-segment phase (v426filledfirstsegphase)", () => {
  // RED on base: gaps 8.210 / 19.053 / 8.943 / 2.944.
  // Bounds leave the sampler-missed-fragment residual
  // (filledsamplerfrag, not in tree) in place: EM12.70 keeps
  // ~16.8 of gap after this slice, ~3.8 after samplerfrag.
  // Oracle resolution (chunk24): census flown 1970.293
  // vs production-clearance flown 1981.109 excl approach
  // (filled_approach_entry census); est 1980.682 exact in
  // both — intercept+firstseg composition stands, census
  // flown carries the clearance artifact. Gap vs
  // production flown -0.427.
  test("production divider EM9.53: est 1980.682 composed, gap -0.427 vs production flown", () => {
    const got = estPocket(layer(PROD, 18.8), makeEndmill(9.53, st), st);
    expect(got).toBeCloseTo(1980.682, 3);
    expect(Math.abs(got - 1981.109)).toBeLessThan(1.0);
  });
  test("production divider EM12.70: gap under 17.5 (excess 2.204 of 19.053)", () => {
    const got = estPocket(layer(PROD, 18.8), makeEndmill(12.7, st), st);
    expect(got - 1390.968).toBeLessThan(17.5);
    expect(got).toBeGreaterThan(1390.968);
  });
  test("production divider EM19.05: est 806.227 composed (census-flown gap +9.881, oracle artifact)", () => {
    const got = estPocket(layer(PROD, 18.8), makeEndmill(19.05, st), st);
    expect(got).toBeCloseTo(806.227, 3);
  });
  test("divider 60x40 gap6 EM6.35: gap under 2.2 (excess 1.069 of 2.944)", () => {
    const got = estPocket(layer(DIV60), makeEndmill(6.35, st), st);
    expect(got - 138.763).toBeLessThan(2.2);
    // Composed with filledsamplerfrag (cohort D): measured
    // 137.680, gap -1.083.
    expect(got).toBeGreaterThan(138.763 - 1.2);
  });
  // Over-correction guard: EM6.35's other terms run -3.94, so
  // the exact correction lands at -3.94 gap (-0.13%); a phase
  // model that subtracted 2*firstSeg everywhere (the brief's
  // straight-chain form) would land near -11.
  test("production divider EM6.35: est 3126.333 composed (census-flown gap +10.202, oracle artifact)", () => {
    const got = estPocket(layer(PROD, 18.8), makeEndmill(6.35, st), st);
    expect(got).toBeCloseTo(3126.333, 3);
  });
  // No forward chains: byte-identical (aligned/backward form).
  test("top-edge slot (backward/closed only): byte-identical 118.302", () => {
    expect(estPocket(layer(TOPSLOT), makeEndmill(6.35, st), st))
      .toBeCloseTo(118.30218748615303, 9); // +0.200 APPROACH
  });
  test("no-notch record: byte-identical (never enters filled model)", () => {
    expect(estPocket(layer({ ...TOPSLOT, notches: [] }), makeEndmill(6.35, st), st))
      .toBeCloseTo(66.05444282452605, 9);
  });
  // Hostile notch bboxes: finite, no invented phase/chord.
  test("hostile notch bboxes price finite", () => {
    for (const bb of [
      [NaN, 0, 10, 10], [0, 0, 1e9, 1e9], [-50, -50, -10, -10], [31, 40, 29, 36],
    ] as const) {
      const got = estPocket(layer({
        ...TOPSLOT,
        notches: [{ width_mm: 2, mouth_mm: 2, orig_mm: 10, bbox_mm: [...bb] as [number, number, number, number] }],
      }), makeEndmill(6.35, st), st);
      expect(Number.isFinite(got)).toBe(true);
      expect(got).toBeGreaterThan(0);
    }
  });
  // Phase extremes: shifting the divider across 4 mm of phase
  // (40 steps of 0.1) must stay finite and bounded — the
  // correction per chain is at most 2*spacing <= 4 mm, so no
  // phase position may price below the base form minus the
  // chain-count bound (77 fwd chains * 4 mm / feed 30 =
  // 10.27 s under the y=64 base 1410.021, structure changes
  // aside the sweep stays in [1400, 1425]).
  test("phase sweep bounded both signs", () => {
    for (let i = 0; i < 40; i++) {
      const y = 60 + i * 0.1;
      const got = estPocket(layer({
        ...PROD,
        notches: [
          { width_mm: 1.6, mouth_mm: 1.6, orig_mm: 122.6, bbox_mm: [72.5, y, 133, y + 1.6] },
          { width_mm: 1.6, mouth_mm: 1.6, orig_mm: 122.6, bbox_mm: [0, y, 60.5, y + 1.6] },
        ],
      }, 18.8), makeEndmill(12.7, st), st);
      expect(Number.isFinite(got)).toBe(true);
      // Composed sweep floor measured 1393.2 (samplerfrag).
      expect(got).toBeGreaterThan(1390);
      expect(got).toBeLessThan(1425);
    }
  });
  // Cross-shift: pricing is stateless — same record priced
  // after other tools/forms returns the identical value, and
  // a second identical call is byte-identical.
  test("cross-shift: repeat pricing byte-identical, no carried phase state", () => {
    const a = estPocket(layer(PROD, 18.8), makeEndmill(12.7, st), st);
    estPocket(layer(DIV60), makeEndmill(6.35, st), st);
    estPocket(layer(PROD, 18.8), makeEndmill(19.05, st), st);
    const b = estPocket(layer(PROD, 18.8), makeEndmill(12.7, st), st);
    expect(b).toBe(a);
  });
});
