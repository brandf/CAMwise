// estPocketIsland outer ring set: rectangular construction
// unported (islandcollapse §4.5, v426islandouterrect).
//
// The island branch admits circular outers only
// (corner_angles_deg == []); a rectangular outer pocket with
// an island falls to the MRR area sweep, which prices every
// ring once and charges the island area, while the generator
// re-enters from clearance for every island-clipped run
// (ramp + backward flat), doubles ring 0 on the bottom level
// and flies the island contour ramp + flat. The outer set is
// also bbox-radius bounded with no collapse read — exact for
// the admitted circle (radius ~= collapse), meaningless for
// a rectangle (half-width overstates the ring-forming offset
// of a wide-but-thin outer).
//
// Census (battery_v426islandouterrect_2026-12-10.log §0): the
// five stored bench jobs carry no island_count records at all
// (stored layers predate the island fields; the one live
// island layer, real-container P01 annulus, is circular), so
// the five-job production delta is zero either way. The
// synthetic gap is not small. Measured §0 (probe
// ~/workspace/tmp-scratch/v426islandouterrect/probe.ts,
// EM6.35 feed 30 plunge 10 stepover 2.54 stepdown 3, depth 3
// one level, gap 5; generator toolpathsEnvelope, flown
// nominal feed/30 + plunge/10 + rapid/50):
//   rect 80x60 / island circle R15: est 63.062 (MRR),
//     flown 84.665 (-25.5%). Depth 8 (3 levels): est
//     173.274, flown 249.169.
//   rect 80x60 / island rect 30x20: est 64.465, flown 72.297.
//   rect 40x40 / island R10: est 22.221, flown 27.564.
//   rect 80x20 / island R5: est 22.348, flown 35.688.
//   rect 20x12 / island R3: est 4.925, flown 6.204.
//   rect 80x60 / island R25: est 46.571, flown 79.086.
//   rect 80x60 / island R15 offset to (35,50): est 63.062,
//     flown 96.590.
//   circle R30 / island R15 (admitted today): est 34.309,
//     flown 34.109 — the branch model itself is sound; only
//     the rectangular admission + ring/clip construction is
//     missing.
//
// Rectangular construction (M2): rings are rectangles inset
// dK = wallOff + k*stepover, length perim - 8*dK, forming
// iff dK < min(W,H)/2 (the rectangle's collapse); each ring
// clips against the island keep zone (distance to the island
// outline >= wallOff - 0.01, the generator's islandKeep)
// into runs, each run re-entered ramp + backward flat like
// the circular branch's clipped arc. Admission is exact-
// shape only: four 90-degree corners, perim == 2(W+H),
// shrink == 8, corner start, island circle or rectangle by
// perim/bbox — anything else keeps the MRR fallback, never
// invented.
//
// Run: bun test lib/pipeline/est_pocket_island_outer_rect.test.ts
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
// EM6.35: feed 30, plunge 10, stepover 2.54, stepdown 3.
const tool = makeEndmill(6.35, st);

type Isl = { kind: "circle"; r: number } | { kind: "rect"; w: number; h: number };

// Rectangular outer W x H centred (50,50), island centred
// (50,50), as the classifier emits them. Depth 3 = one level.
function layer(W: number, H: number, isl: Isl, depth = 3): PlanInputLayer {
  const islArea = isl.kind === "circle" ? Math.PI * isl.r ** 2 : isl.w * isl.h;
  const islPerim = isl.kind === "circle" ? 2 * Math.PI * isl.r : 2 * (isl.w + isl.h);
  const iw = isl.kind === "circle" ? 2 * isl.r : isl.w;
  const ih = isl.kind === "circle" ? 2 * isl.r : isl.h;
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
          bbox_mm: [50 - iw / 2, 50 - ih / 2, 50 + iw / 2, 50 + ih / 2],
          start_mm: [50 + iw / 2, 50],
          outward_mm: [1, 0],
        },
      ],
      start_mm: [50 - W / 2, 50 - H / 2],
      winding_ccw: true,
    },
  } as PlanInputLayer;
}

const C15: Isl = { kind: "circle", r: 15 };

describe("estPocketIsland rectangular outer (v426islandouterrect)", () => {
  // Flown-anchored bands: the branch model prices the
  // circular control within 0.6% of flown; the rectangular
  // construction must land within 4% (island-contour Steiner
  // term and rapid model residuals stand, §4).
  const cases: [string, PlanInputLayer, number][] = [
    ["rect80x60 islC15", layer(80, 60, C15), 84.665],
    ["rect80x60 islC15 depth8", layer(80, 60, C15, 8), 249.169],
    ["rect80x60 islR30x20", layer(80, 60, { kind: "rect", w: 30, h: 20 }), 72.297],
    ["rect40x40 islC10", layer(40, 40, { kind: "circle", r: 10 }), 27.564],
    ["rect80x20 islC5", layer(80, 20, { kind: "circle", r: 5 }), 35.688],
    ["rect20x12 islC3", layer(20, 12, { kind: "circle", r: 3 }), 6.204],
    ["rect80x60 islC25", layer(80, 60, { kind: "circle", r: 25 }), 79.086],
  ];
  for (const [name, l, flown] of cases) {
    test(`${name}: prices entries, not MRR (flown ${flown})`, () => {
      const got = estPocket(l, tool, st, null, 0, 0);
      expect(Math.abs(got - flown) / flown).toBeLessThan(0.04);
    });
  }

  test("offset island R15 at (35,50): flown 96.590", () => {
    const l = layer(80, 60, C15);
    l.est.islands![0]!.bbox_mm = [20, 35, 50, 65];
    l.est.islands![0]!.start_mm = [50, 50];
    const got = estPocket(l, tool, st, null, 0, 0);
    expect(Math.abs(got - 96.59) / 96.59).toBeLessThan(0.04);
  });

  // Hostile / stored-hand records: exact-shape admission
  // fails safe to today's MRR fallback, byte-identical.
  const fallback = 63.062436;
  const hostile: [string, (l: PlanInputLayer) => void, number][] = [
    ["angles absent", (l) => delete l.est.corner_angles_deg, fallback],
    ["three corners", (l) => (l.est.corner_angles_deg = [90, 90, 90]), fallback],
    ["parallelogram angles", (l) => (l.est.corner_angles_deg = [80, 100, 80, 100]), fallback],
    ["perim bogus +20", (l) => (l.est.perimeter_mm! += 20), 63.729103],
    ["shrink circular 6.283", (l) => (l.est.shrink = 6.283), 63.244152],
    ["start edge-midpoint", (l) => (l.est.start_mm = [50, 20]), fallback],
    ["island shape neither circle nor rect", (l) => (l.est.islands![0]!.perim_mm = 85), fallback],
  ];
  for (const [name, mut, pin] of hostile) {
    test(`hostile ${name}: MRR fallback ${pin}`, () => {
      const l = layer(80, 60, C15);
      mut(l);
      expect(estPocket(l, tool, st, null, 0, 0)).toBeCloseTo(pin, 6);
    });
  }

  test("circular outer unchanged (island branch, est 34.309)", () => {
    const l = layer(60, 60, C15);
    l.est.corner_angles_deg = [];
    l.est.perimeter_mm = 188.496;
    l.est.shrink = 6.283;
    l.est.area_mm2 = Math.PI * (900 - 225);
    l.est.start_mm = [80, 50];
    expect(estPocket(l, tool, st, null, 0, 0)).toBeCloseTo(34.309426, 6);
  });
});
