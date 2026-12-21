// estPocketIsland fine-pitch multiple sliver rings
// (islandsliverring §4.2, v426islandfinepitch).
//
// Pitch < 0.025 puts several k in the rect sliver window
// (minHalf, minHalf + 0.025] where offsetLoop still forms
// a ring past a rectangle's collapse. Pitch that fine
// only via bull floorR = toolR - rc in (0, 0.025] (or a
// tiny endmill toolR; stepover clamps >= 0.1), and the
// k caps (estimator k <= 200, generator pocketRings
// pushes k = 201 before its k > 200 break) make the
// window reachable only when half - wallOff <= ~201*pitch.
//
// Census (battery_v426islandfinepitch_2026-12-11.log §0,
// probe ~/workspace/tmp-scratch/v426islandfinepitch/;
// BR9.53 rc = R - pitch, feed 30 plunge 10 stepdown 3,
// depth 3 one level, gap 5, wallOff 4.765, rings at
// d = 4.765 + k*pitch; generator toolpathsEnvelope,
// flown nominal feed/30 + plunge/10 + rapid/50; est
// carries the nominal 10 mm first approach, +0.200):
//   rect60x12.54 islC1 pitch0.01: half 6.27, window
//     k151-153 (d 6.275/6.285/6.295 = half+0.025 edge)
//     fly as 2 runs each; est 1060.562 flown 1080.105
//     (0.982, three window rings unpriced)
//   rect60x12.53 islC1 pitch0.01: d150 = half exact —
//     offsetLoop null breaks pocketRings (firstFailedD
//     -6.265), window k151/152 never fly; est prices
//     the exact-half ring anyway (float rectB +9e-16):
//     est 1060.334 flown 1053.547 (+6.788 phantom);
//     depth6 +13.840 (phantom per level)
//   rect60x12.53 pitch0.025: d60 exact, same phantom
//     est 430.307 flown 423.523; rect60x12.54 pitch
//     0.025 one window ring est 430.399 flown 436.779;
//     pitch0.024 est 444.613 flown 450.993
//   rect60x9.52 islC1 pitch0.01 first-ring window
//     k0-2 fly (6 runs + contour, entries 7):
//     est 0 flown 24.031
//   child60x12.53 collapse absent pitch0.01: bbox
//     half-width bound prices phantom rings k150-200
//     past the window: est 3413.403 flown 3268.415
//     (+144.987); child60x12.54 absent +132.362
//   child12.53x60 collapse absent/6.291/6.28: exact-
//     half phantom closed ring + outer k-cap ring
//     unpriced: est 3258.171 flown 3268.040
//   child60x12.54 collapse6.296: collapse cap already
//     bounds the window rings; only the outer set's
//     k=201 ring unpriced: est 3268.128 flown 3281.175
//   rect60x40 islC5 pitch0.01 k-cap: generator flies
//     k0..201, estimator k0..200: est 1042.811 flown
//     1047.471 (extra ring 145.8/30 = 4.86, less the
//     +0.200 approach)
// Controls exact on base: clip-empty window (30x12.53
// islC5, diff +0.223), square both-axes (2.53 islC0.1
// BR2 pitch0.01, est = flown = 0 skipped), pitch0.026
// single window ring (islandsliverring's, diff -6.381
// bound pin), EM9.53 normal pitch (33.123 bound pin),
// circle R12.53 (k201 tangent ring drops in the
// generator's chord-sampled gap test but classify
// prices it closed here, +1.206 — tangent-band bound
// pin, filed residual),
// hostile rc NaN / >= R / 0 / negative invents no
// pitch (est 10.712 all).
//
// Fix (M2, gated pitch <= 0.025 so normal-pitch single
// sliver stays v426islandsliverring's): proven-rect
// sets break at exact-half k, traverse every window k
// through the existing entry machinery, break past
// the window / both-axes-dead; loop cap k <= 201.
//
// Run: bun test lib/pipeline/island_fine_pitch.test.ts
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
// BR9.53 rc = R - pitch: floorR = pitch, wallOff 4.765.
const bull = (pitch: number) => ({
  ...makeBullNosePlanTool(9.53, 4.765 - pitch, st),
  feed_mm_s: 30,
  plunge_mm_s: 10,
  stepdown_mm: 3,
  stepover_mm: 3.812,
});
const em = { ...makeEndmill(9.53, st), feed_mm_s: 30, plunge_mm_s: 10, stepdown_mm: 3 };

function rectLayer(W: number, H: number, islR: number, depth = 3): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: {
      area_mm2: W * H - Math.PI * islR ** 2,
      perimeter_mm: 2 * (W + H),
      min_width_mm: Math.min(W, H),
      depth_mm: depth,
      corner_angles_deg: [90, 90, 90, 90],
      bbox_mm: [50 - W / 2, 50 - H / 2, 50 + W / 2, 50 + H / 2],
      shrink: 8,
      loop_count: 1,
      notches: [],
      island_count: 1,
      islands: [
        {
          perim_mm: Math.round(2 * Math.PI * islR * 1000) / 1000,
          bbox_mm: [50 - islR, 50 - islR, 50 + islR, 50 + islR],
          start_mm: [50 + islR, 50],
          outward_mm: [1, 0],
        },
      ],
      start_mm: [50 - W / 2, 50 - H / 2],
      winding_ccw: true,
    },
  } as PlanInputLayer;
}

// Outer circle R70, island circle R55, rect child inside
// the island (stored/hand form).
function childLayer(cw: number, ch: number, collapse?: number): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 3,
    est: {
      area_mm2: Math.PI * 70 ** 2 - Math.PI * 55 ** 2 + cw * ch,
      perimeter_mm: 439.823,
      min_width_mm: 140,
      depth_mm: 3,
      corner_angles_deg: [],
      bbox_mm: [-20, -20, 120, 120],
      shrink: 6.283,
      loop_count: 1,
      notches: [],
      island_count: 1,
      islands: [
        { perim_mm: 345.575, bbox_mm: [-5, -5, 105, 105], start_mm: [105, 50], outward_mm: [1, 0] },
      ],
      start_mm: [120, 50],
      winding_ccw: true,
      child_outers: [
        {
          bbox_mm: [50 - cw / 2, 50 - ch / 2, 50 + cw / 2, 50 + ch / 2],
          perimeter_mm: 2 * (cw + ch),
          shrink: 8,
          start_mm: [50 - cw / 2, 50 - ch / 2],
          ...(collapse !== undefined ? { collapse_mm: collapse } : {}),
        },
      ],
    },
  } as PlanInputLayer;
}

// Flown-anchored: est = flown + 0.200 (nominal approach)
// within the branch's standing rapid residuals.
const nearFlown = (got: number, flown: number, tol = 0.35) =>
  expect(Math.abs(got - flown - 0.2)).toBeLessThan(tol);

describe("estPocketIsland fine-pitch sliver rings (v426islandfinepitch)", () => {
  const forms: [string, () => number, number][] = [
    ["rect60x12.54 islC1 pitch0.01 three window rings", () => estPocket(rectLayer(60, 12.54, 1), bull(0.01), st, null, 0, 0), 1080.105],
    ["rect60x12.53 islC1 pitch0.01 exact-half phantom", () => estPocket(rectLayer(60, 12.53, 1), bull(0.01), st, null, 0, 0), 1053.547],
    ["rect60x12.53 islC1 pitch0.025 exact-half phantom", () => estPocket(rectLayer(60, 12.53, 1), bull(0.025), st, null, 0, 0), 423.523],
    ["rect60x12.54 islC1 pitch0.025 window ring", () => estPocket(rectLayer(60, 12.54, 1), bull(0.025), st, null, 0, 0), 436.779],
    ["rect60x12.54 islC1 pitch0.024 window ring", () => estPocket(rectLayer(60, 12.54, 1), bull(0.024), st, null, 0, 0), 450.993],
    ["rect60x9.52 islC1 pitch0.01 first-ring window", () => estPocket(rectLayer(60, 9.52, 1), bull(0.01), st, null, 0, 0), 24.031],
    ["rect60x40 islC5 pitch0.01 k-cap ring", () => estPocket(rectLayer(60, 40, 5), bull(0.01), st, null, 0, 0), 1047.471],
    ["child60x12.53 collapse absent phantom rings", () => estPocket(childLayer(60, 12.53), bull(0.01), st, null, 0, 0), 3268.415],
    ["child60x12.54 collapse absent phantom rings", () => estPocket(childLayer(60, 12.54), bull(0.01), st, null, 0, 0), 3281.175],
    ["child12.53x60 collapse absent exact-half + k-cap", () => estPocket(childLayer(12.53, 60), bull(0.01), st, null, 0, 0), 3268.04],
    ["child12.53x60 collapse6.291 exact-half + k-cap", () => estPocket(childLayer(12.53, 60, 6.291), bull(0.01), st, null, 0, 0), 3268.04],
    ["child60x12.54 collapse6.296 k-cap only", () => estPocket(childLayer(60, 12.54, 6.296), bull(0.01), st, null, 0, 0), 3281.175],
    ["child12.53x12.53 collapse absent square + k-cap", () => estPocket(childLayer(12.53, 12.53), bull(0.01), st, null, 0, 0), 2790.087],
  ];
  for (const [name, fn, flown] of forms) {
    test(`${name} (flown ${flown})`, () => {
      nearFlown(fn(), flown);
    });
  }

  test("rect60x12.53 islC1 pitch0.01 depth6 cross-shift (flown 2176.705)", () => {
    nearFlown(estPocket(rectLayer(60, 12.53, 1, 6), bull(0.01), st, null, 0, 0), 2176.705, 0.75);
  });

  // Controls: exact base pins, byte-identical after M2.
  const controls: [string, () => number, number][] = [
    ["clip-empty window 30x12.53 islC5 pitch0.01", () => estPocket(rectLayer(30, 12.53, 5), bull(0.01), st, null, 0, 0), 148.260721],
    ["pitch0.026 single window bound pin", () => estPocket(rectLayer(60, 12.53, 1), bull(0.026), st, null, 0, 0), 416.175162], // drain stack3: islandsliverring sliver ring composed (+6.579)
    ["EM9.53 normal pitch bound pin", () => estPocket(rectLayer(60, 40, 5), em, st, null, 0, 0), 35.454337], // drain stack3: islandsliverring composed (+2.332)
    ["hostile rc NaN invents no pitch", () => estPocket(rectLayer(60, 12.53, 1), { ...bull(0.01), corner_radius_mm: NaN }, st, null, 0, 0), 10.712345],
    ["hostile rc = R invents no pitch", () => estPocket(rectLayer(60, 12.53, 1), { ...bull(0.01), corner_radius_mm: 4.765 }, st, null, 0, 0), 10.712345],
    ["hostile rc 0 invents no pitch", () => estPocket(rectLayer(60, 12.53, 1), { ...bull(0.01), corner_radius_mm: 0 }, st, null, 0, 0), 10.712345],
    ["hostile rc negative invents no pitch", () => estPocket(rectLayer(60, 12.53, 1), { ...bull(0.01), corner_radius_mm: -1 }, st, null, 0, 0), 10.712345],
  ];
  for (const [name, fn, pin] of controls) {
    test(`control ${name}: ${pin}`, () => {
      expect(fn()).toBeCloseTo(pin, 6);
    });
  }

  test("control square2.53 islC0.1 BR2 pitch0.01 both axes invert: est 0", () => {
    const br2 = {
      ...makeBullNosePlanTool(2, 0.99, st),
      feed_mm_s: 30,
      plunge_mm_s: 10,
      stepdown_mm: 3,
      stepover_mm: 0.8,
    };
    expect(estPocket(rectLayer(2.53, 2.53, 0.1), br2, st, null, 0, 0)).toBe(0);
  });

  test("bound circleR12.53 islC1 pitch0.01 tangent k201 phantom: 291.634487", () => {
    const l = rectLayer(25.06, 25.06, 1);
    // Suite-debt chunk O: circle-consistent area (rectLayer
    // area is the square's; perim/shrink/angles say circle,
    // area witness refused to MRR phantom 2086.220).
    l.est.area_mm2 = Math.PI * 12.53 ** 2 - Math.PI;
    l.est.corner_angles_deg = [];
    l.est.perimeter_mm = Math.round(2 * Math.PI * 12.53 * 1000) / 1000;
    l.est.shrink = 6.283;
    l.est.start_mm = [62.53, 50];
    expect(estPocket(l, bull(0.01), st, null, 0, 0)).toBeCloseTo(291.634487, 6);
  });
});
