// estPocketIsland rect sliver ring (armsliverring §4.1,
// v426islandsliverring).
//
// The generator's offsetLoop forms a ring in the window
// (minHalf, minHalf + 0.025] past a rectangle's collapse
// (elsesliverring census: rect d4 = 20.025 flown, 20.026
// not; exact half not). The island branch breaks its ring
// loop at the half exactly — rect outer rectA/rectB <= 0,
// rect child at the bbox half-width (narrow-width child)
// or the collapse_mm cap — so a rect set with an island
// flies the sliver ring (clipped against the island keep
// zone into runs, or closed) unpriced. A rect child whose
// narrow axis is its height already prices it through the
// collapse cap (collapse_mm = half + 0.026); a collapse-
// absent / NaN / 9999 rect child instead prices phantom
// rings past the window, bounded only by bbox half-width.
//
// Census (battery_v426islandsliverring_2026-12-11.log §0,
// probe ~/workspace/tmp-scratch/v426islandsliverring/
// probe.ts; EM9.53 feed 30 plunge 10 stepover 3.812
// stepdown 3, depth 3 one level, gap 5; rings at
// d = 4.765 + k*3.812, d4 = 20.013 in the window;
// generator toolpathsEnvelope, flown nominal
// feed/30 + plunge/10 + rapid/50; est carries the
// nominal 10 mm first approach, +0.200 over flown):
//   rect 60x40 islC5: est 33.123 flown 35.258 (0.9394,
//     sliver clips into 2 runs, entries 8 vs exact 6)
//   rect 40x60 islC5: 33.179 / 34.950 (0.9493)
//   rect 60x40 islR10x6: 33.015 / 34.819 (0.9482)
//   rect 60x40 islC5 offset (25,50): 35.553 / 36.890
//   rect 60x40 islC5 depth6: 63.573 / 68.764 (0.9245)
//   d4 = 20.025: 33.111 / 35.247; exact 20: 33.135 /
//     32.935; past 20.026: 33.110 / 32.910
//   rect 60x40 islC12: 33.022 / 32.822 — sliver clips
//     empty against the keep zone, no entry, exact today
//   square40 islC5: 22.130 / 21.930 — both axes invert,
//     no sliver entry flies, exact today
//   rect 60x9.5 islC1 first-ring sliver (wallOff in
//     window): est 0 flown 9.674; exact-half 60x9.53:
//     est 9.872 (rectB float +1e-15) flown 0 skipped
//   child rect 60x40 collapse 20.026: 92.223 / 92.026
//     exact today; child 40x60 collapse 20.026:
//     90.569 / 91.882 (bbox half-width break eats it);
//     child 60x40 collapse absent/NaN/9999: 92.896 /
//     92.026 (phantom rings past the window)
//   circle R20 islC5: 14.549 / 14.349 exact; EM6.35
//     rect60x40 islC5: 46.108 / 45.908 exact (no ring
//     in window — cross-shift control)
//
// Fix (M2): a proven-rect set (rect outer / rectCorner
// child) traverses the one ring with dK in
// (minHalf, minHalf + 0.025] through the existing entry
// machinery (ringLen perim - shrink*dK, classifyRect
// island clip, connector, entry kinds); both-axes-
// inverted (square) keeps the break; the collapse cap
// still breaks first where it binds; a rect child is
// bounded by minHalf + 0.025 even with collapse absent,
// so phantom rings past the window stop. Every other
// set/edge byte-identical.
//
// Run: bun test lib/pipeline/island_sliver_ring.test.ts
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
// EM9.53: feed 30, plunge 10, stepover 3.812, stepdown 3.
const tool = { ...makeEndmill(9.53, st), feed_mm_s: 30, plunge_mm_s: 10, stepdown_mm: 3 };
const toolSo = (so: number) => ({ ...tool, stepover_mm: so });

type Isl =
  | { kind: "circle"; r: number; cx?: number }
  | { kind: "rect"; w: number; h: number };

function rectLayer(W: number, H: number, isl: Isl, depth = 3): PlanInputLayer {
  const islArea = isl.kind === "circle" ? Math.PI * isl.r ** 2 : isl.w * isl.h;
  const islPerim = isl.kind === "circle" ? 2 * Math.PI * isl.r : 2 * (isl.w + isl.h);
  const iw = isl.kind === "circle" ? 2 * isl.r : isl.w;
  const ih = isl.kind === "circle" ? 2 * isl.r : isl.h;
  const icx = isl.kind === "circle" ? (isl.cx ?? 50) : 50;
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: {
      area_mm2: W * H - islArea,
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
          perim_mm: Math.round(islPerim * 1000) / 1000,
          bbox_mm: [icx - iw / 2, 50 - ih / 2, icx + iw / 2, 50 + ih / 2],
          start_mm: [icx + iw / 2, 50],
          outward_mm: [1, 0],
        },
      ],
      start_mm: [50 - W / 2, 50 - H / 2],
      winding_ccw: true,
    },
  } as PlanInputLayer;
}

// Outer circle R70, island circle R55, rect child inside
// the island (stored/hand form; the classifier cannot
// emit a child_outer under a single island).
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

const C5: Isl = { kind: "circle", r: 5 };

// Flown-anchored: est = flown + 0.200 (nominal approach)
// within the branch's standing rapid residuals.
const nearFlown = (got: number, flown: number) =>
  expect(Math.abs(got - flown - 0.2)).toBeLessThan(0.35);

describe("estPocketIsland rect sliver ring (v426islandsliverring)", () => {
  const sliver: [string, PlanInputLayer, number][] = [
    ["rect60x40 islC5", rectLayer(60, 40, C5), 35.258],
    ["rect40x60 islC5", rectLayer(40, 60, C5), 34.95],
    ["rect60x40 islR10x6", rectLayer(60, 40, { kind: "rect", w: 10, h: 6 }), 34.819],
    ["rect60x40 islC5 offset25", rectLayer(60, 40, { kind: "circle", r: 5, cx: 25 }), 36.89],
    ["rect60x40 islC5 depth6", rectLayer(60, 40, C5, 6), 68.764],
    ["child40x60 collapse20.026", childLayer(40, 60, 20.026), 91.882],
    ["child40x60 collapse absent", childLayer(40, 60), 91.882],
    ["child60x40 collapse absent", childLayer(60, 40), 92.026],
    ["child60x40 collapse NaN", childLayer(60, 40, NaN), 92.026],
    ["child60x40 collapse 9999", childLayer(60, 40, 9999), 92.026],
  ];
  for (const [name, l, flown] of sliver) {
    test(`${name}: sliver priced (flown ${flown})`, () => {
      nearFlown(estPocket(l, tool, st, null, 0, 0), flown);
    });
  }

  test("window edge d4=20.025 flies and prices (flown 35.247)", () => {
    nearFlown(estPocket(rectLayer(60, 40, C5), toolSo((20.025 - 4.765) / 4), st, null, 0, 0), 35.247);
  });

  test("first-ring sliver rect60x9.5 islC1 offset25 (flown 9.674)", () => {
    nearFlown(estPocket(rectLayer(60, 9.5, { kind: "circle", r: 1, cx: 25 }), tool, st, null, 0, 0), 9.674);
  });

  test("exact-half first ring rect60x9.53: generator skips, est 0", () => {
    expect(estPocket(rectLayer(60, 9.53, { kind: "circle", r: 1, cx: 25 }), tool, st, null, 0, 0)).toBe(0);
  });

  test("child60x40 exact-half d4=20: no phantom ring (flown 90.518)", () => {
    nearFlown(estPocket(childLayer(60, 40, 20.026), toolSo((20 - 4.765) / 4), st, null, 0, 0), 90.518);
  });

  // Controls: exact base pins, byte-identical after M2,
  // except the square child: the sliver jog connector
  // (+0.180, ringLen clamps 0) now prices in both collapse
  // forms, landing est at flown 83.834 + 0.200 approach
  // (base 83.850 was exact only by cancelling errors).
  const controls: [string, () => number, number][] = [
    ["islC12 sliver clips empty", () => estPocket(rectLayer(60, 40, { kind: "circle", r: 12 }), tool, st, null, 0, 0), 33.021948],
    ["square40 both axes invert", () => estPocket(rectLayer(40, 40, C5), tool, st, null, 0, 0), 22.129804],
    ["exact-half d4=20", () => estPocket(rectLayer(60, 40, C5), toolSo((20 - 4.765) / 4), st, null, 0, 0), 33.135078],
    ["past-window d4=20.026", () => estPocket(rectLayer(60, 40, C5), toolSo((20.026 - 4.765) / 4), st, null, 0, 0), 33.110198],
    ["EM6.35 no ring in window", () => estPocket(rectLayer(60, 40, C5), { ...makeEndmill(6.35, st), feed_mm_s: 30, plunge_mm_s: 10, stepdown_mm: 3 }, st, null, 0, 0), 46.107958],
    ["child60x40 collapse20.026 already priced", () => estPocket(childLayer(60, 40, 20.026), tool, st, null, 0, 0), 92.222856],
    ["child40x40 collapse20.026 square jog", () => estPocket(childLayer(40, 40, 20.026), tool, st, null, 0, 0), 84.030171],
    ["child40x40 collapse absent square jog", () => estPocket(childLayer(40, 40), tool, st, null, 0, 0), 84.030171],
    ["child60x40 collapse -5 hostile = absent (chunk50 gate)", () => estPocket(childLayer(60, 40, -5), tool, st, null, 0, 0), 92.222856],
    ["allowance 0.24 d4 past window", () => estPocket(rectLayer(60, 40, C5), tool, st, null, 0.24, 0), 32.558592],
  ];
  for (const [name, fn, pin] of controls) {
    test(`control ${name}: ${pin}`, () => {
      expect(fn()).toBeCloseTo(pin, 6);
    });
  }

  test("control circleR20 islC5: 14.548786", () => {
    const l = rectLayer(40, 40, C5);
    l.est.corner_angles_deg = [];
    l.est.perimeter_mm = 125.664;
    l.est.shrink = 6.283;
    l.est.area_mm2 = Math.PI * (400 - 25);
    l.est.start_mm = [70, 50];
    expect(estPocket(l, tool, st, null, 0, 0)).toBeCloseTo(14.548786, 6);
  });
});
