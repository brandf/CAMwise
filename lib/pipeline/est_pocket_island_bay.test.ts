// estPocketIsland bay outer (v426bayclipmirror,
// clipringgapchord §4.3): the estimator island-clip mirror
// admits circular and exact-rectangular outers only; a bay
// pocket (rect outline with a semicircular bay on one edge)
// with an island falls to the MRR area sweep, which is
// island-independent, while the generator flies bay rings
// (join arcs at the mouth vertices, a gap chord once the
// offset reaches the bay radius — clipRing keep-tests that
// chord since v426clipringgapchord) clipped against the
// island into re-entered runs.
//
// Census (battery_v426bayclipmirror_2026-12-10.log §0; bay
// 80x80, north bay r5 c(40,80), depth 3 one level, gap 5;
// generator toolpathsEnvelope, flown nominal feed/30 +
// plunge/10 + rapid/50; est is the classifier-emitted layer
// — perim 325.708, shrink 7.176, five 90deg angles, bbox
// [0,0,80,85]):
//   EM6.35 island C15 centre: est 96.322 (MRR), flown
//     169.194. Island R0.5 at (39.8,72.4) near the chord:
//     est 96.322 (same — island-independent), flown 166.766.
//   EM10 (wallOff 5 = r, chord regime) C15: est 65.041,
//     flown 119.312. EM12.7 C5 at (40,65): est 53.310,
//     flown 118.396. EM3.175 C15: est 664.099, flown
//     325.216 (MRR over-prices the small tool).
//   Five stored bench jobs carry no island_count records
//   and no bay record: production delta zero either way.
//
// Bay construction (M2): classifier emits bay_outer_mm
// [side, centreOffset, radius] for the exact form only
// (rect + one semicircular bay, mouth lands > 0); absent
// record (stored/old layers) prices the MRR byte-identical.
// Rings are the generator's offset primitives per regime
// (d <= r/2 merged arc; r/2 < d < r two 270deg mouth join
// arcs + bay arc; d >= r one join arc + gap chord, the
// chord keep-tested like clipRing), clipped against the
// island keep zone into runs in generator order.
//
// Run: bun test lib/pipeline/est_pocket_island_bay.test.ts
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

type Isl =
  | { kind: "circle"; r: number; cx: number; cy: number }
  | { kind: "rect"; w: number; h: number; cx: number; cy: number };

// Bay outer 80x80 + north bay r5, as the classifier emits it
// (plus the M2 bay_outer_mm record). Depth 3 = one level.
function layer(isl: Isl, depth = 3): PlanInputLayer {
  const islPerim =
    isl.kind === "circle" ? 2 * Math.PI * isl.r : 2 * (isl.w + isl.h);
  const iw = isl.kind === "circle" ? 2 * isl.r : isl.w;
  const ih = isl.kind === "circle" ? 2 * isl.r : isl.h;
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: {
      area_mm2: 6439.262,
      perimeter_mm: 325.708,
      min_width_mm: 80,
      depth_mm: depth,
      corner_angles_deg: [90, 90, 90, 90, 90],
      bbox_mm: [0, 0, 80, 85],
      shrink: 7.176,
      loop_count: 1,
      notches: [],
      bay_outer_mm: [0, 40, 5],
      island_count: 1,
      islands: [
        {
          perim_mm: Math.round(islPerim * 1000) / 1000,
          bbox_mm: [isl.cx - iw / 2, isl.cy - ih / 2, isl.cx + iw / 2, isl.cy + ih / 2],
          start_mm: [isl.cx + iw / 2, isl.cy],
          outward_mm: [1, 0],
        },
      ],
      start_mm: [0, 0],
      winding_ccw: true,
    },
  } as PlanInputLayer;
}

const C15: Isl = { kind: "circle", r: 15, cx: 40, cy: 40 };
const R05NEAR: Isl = { kind: "rect", w: 0.5, h: 0.5, cx: 39.8, cy: 72.4 };
const C5NEAR: Isl = { kind: "circle", r: 5, cx: 40, cy: 65 };

describe("estPocketIsland bay outer (v426bayclipmirror)", () => {
  // Flown-anchored bands: the bay construction must land
  // within 4% of flown (the rect/circle branch models land
  // within ~1%; clipRing's sampled crossings vs exact
  // intervals and the rapid model are the residuals).
  const cases: [string, number, Isl, number][] = [
    ["EM6.35 islC15", 6.35, C15, 169.194279],
    ["EM6.35 islR05near-chord", 6.35, R05NEAR, 166.765821],
    ["EM10 islC15 chord-regime", 10, C15, 119.312024],
    ["EM12.7 islC5near", 12.7, C5NEAR, 118.39611],
    ["EM3.175 islC15 merged-arc", 3.175, C15, 325.215567],
  ];
  for (const [name, dia, isl, flown] of cases) {
    test(`${name}: prices bay rings, not MRR (flown ${flown})`, () => {
      const got = estPocket(layer(isl), makeEndmill(dia, st), st, null, 0, 0);
      expect(Math.abs(got - flown) / flown).toBeLessThan(0.04);
    });
  }

  test("island position moves the price (MRR was island-independent)", () => {
    const tool = makeEndmill(6.35, st);
    const a = estPocket(layer(C15), tool, st, null, 0, 0);
    const b = estPocket(layer(R05NEAR), tool, st, null, 0, 0);
    expect(Math.abs(a - b)).toBeGreaterThan(0.5);
  });

  // Hostile / absent-record forms keep the MRR fallback
  // byte-identical (base pins measured §0): never invented
  // geometry from a bogus bay record.
  const MRR = 96.322224;
  const hostile: [string, (l: PlanInputLayer) => void][] = [
    ["absent record (stored layer)", (l) => delete l.est.bay_outer_mm],
    ["side bogus", (l) => (l.est.bay_outer_mm = [4, 40, 5])],
    ["radius NaN", (l) => (l.est.bay_outer_mm = [0, 40, NaN])],
    ["radius huge", (l) => (l.est.bay_outer_mm = [0, 40, 500])],
    ["radius negative", (l) => (l.est.bay_outer_mm = [0, 40, -5])],
    ["mouth land zero", (l) => (l.est.bay_outer_mm = [0, 5, 5])],
    ["centre off edge", (l) => (l.est.bay_outer_mm = [0, 90, 5])],
    ["angles four (rect form)", (l) => (l.est.corner_angles_deg = [90, 90, 90, 90])],
    ["island shape neither", (l) => (l.est.islands![0]!.perim_mm = 85)],
    [
      "child outer present",
      (l) =>
        (l.est.child_outers = [
          {
            bbox_mm: [35, 35, 45, 45],
            perimeter_mm: 31.416,
            shrink: 6.283,
            start_mm: [45, 40],
            collapse_mm: 5.001,
          },
        ]),
    ],
    ["start edge-midpoint", (l) => (l.est.start_mm = [40, 0])],
  ];
  for (const [name, mut] of hostile) {
    test(`hostile: ${name} stays MRR`, () => {
      const l = layer(C15);
      mut(l);
      expect(estPocket(l, makeEndmill(6.35, st), st, null, 0, 0)).toBeCloseTo(MRR, 6);
    });
  }

  test("hostile: perimeter bogus stays MRR (its own pin)", () => {
    const l = layer(C15);
    l.est.perimeter_mm = 345.708;
    expect(estPocket(l, makeEndmill(6.35, st), st, null, 0, 0)).toBeCloseTo(96.988891, 6);
  });

  // Cross-shift: pricing is pure — the same layer priced
  // again after other layers/tools prices identically, and
  // a second call does not mutate the record.
  test("cross-shift: repeat pricing identical, record unmutated", () => {
    const l = layer(C15);
    const tool = makeEndmill(6.35, st);
    const first = estPocket(l, tool, st, null, 0, 0);
    estPocket(layer(R05NEAR), makeEndmill(10, st), st, null, 0, 0);
    const second = estPocket(l, tool, st, null, 0, 0);
    expect(second).toBe(first);
    expect(l.est.bay_outer_mm).toEqual([0, 40, 5]);
  });
});
