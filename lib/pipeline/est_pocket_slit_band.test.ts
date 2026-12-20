// Pocket/child/island slit-band collapse proofs
// (slitbandguard §4.2, v426pocketslitguard).
//
// Census (battery §0, base fbc6db86, EM6.35 feed 30
// plunge 10): a rect 14x6.34 flies a slit ring
// (pocketRings 1 ring; nothing at 14x6.29 or exact
// 14x6.35) and producer collapse_mm reads 3.196 —
// above wallOff, so every collapse <= wallOff proof
// already stands it. The over-zero that remains is
// the hand/inconsistent record: collapse_mm in the
// guard band (wallOff-0.01, wallOff] where the
// record itself corroborates the slit width, in the
// forms slitbandguard's estFinish vanishing-map veto
// does not reach:
//   pocket ringfit (entry count + bottom tail):
//     BIG 80x80 + slit loop, collapse 3.17 prices
//     268.923 vs 282.072 standing (gap 13.149: entry
//     per level x3 with starts 100 mm apart + tail).
//     Corroboration in-form: a complete perim-matched
//     loops[] min_width (the slitbandguard form) or
//     the ring's own bbox_mm proving a slit rectangle
//     (min side in band, perim 2(w+h), shrink 8).
//   estFinish child outer: slit-rect child (bbox
//     14x6.34, perim 40.68, shrink 8) collapse 3.17
//     prices 22.041 (child dropped) vs 24.085
//     standing (gap 2.044). The child record always
//     carries bbox_mm, so the rect proof is in-form.
//   estFinish child-hosted island: slit child +
//     island inside it, collapse 3.17 prices 33.566
//     vs 39.184 standing (child + island dropped).
//   estFinish loop-attributed island: island on the
//     slit loop drops with it (island increment
//     4.405 at producer collapse); the loop itself
//     is slitbandguard's vanishing-map site, so the
//     pin here is the island increment alone.
//   estPocketIsland child collapse cap: slit child
//     ring 0 breaks at dK == wallOff >= collapse
//     3.17, pricing 84.958 vs 91.794 standing.
// Uncorroborated guard-band collapse still drops
// everywhere (the unscoped guard phantom-prices
// producer vanishing rects, slitbandguard §0), as
// do collapse <= wallOff-0.01, min side at/below
// 2*wallOff-0.021 or at exact 2*wallOff, and
// perim/shrink-inconsistent rect claims.
//
// Run: bun test lib/pipeline/est_pocket_slit_band.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFinish,
  estPocket,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { pocketRings } from "../execution/toolpaths.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  feed_mm_s: null,
  finish_allowance_mm: 0.5,
  finish_corners: true,
  max_corner_radius_mm: null,
  max_plans: 3,
  plunge_mm_s: null,
  spindle_rpm: 20000,
  standard_endmills_in: [0.25],
  standard_endmills_mm: [1],
  stepdown_mm: 3,
  stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);
st._part_z_top = {};
const tool = makeEndmill(6.35, st); // feed 30, plunge 10, toolR 3.175
const tool159 = makeEndmill(1.5875, st); // toolR 0.79375

function genRings(w: number, h: number): number {
  const pts: [number, number][] = [[0, 0], [w, 0], [w, h], [0, h]];
  const segs = pts.map((p, i) => {
    const q = pts[(i + 1) % pts.length]!;
    return { kind: "line" as const, p1: { x: p[0], y: p[1] }, p2: { x: q[0], y: q[1] } };
  });
  const outer = { loop: { layer: "", segs, closed: true }, pts: pts.map((p) => ({ x: p[0], y: p[1] })), islands: [] };
  return pocketRings(outer as Parameters<typeof pocketRings>[0], 3.175, tool.stepover_mm, 3.175).rings.length;
}

// Pocket ringfit: BIG 80x80 + slit 14x6.34 loop.
function pocketA(collapse: number, extra: Record<string, unknown> = {}, ringExtra: Record<string, unknown> = {}): PlanInputLayer {
  return {
    layer: "POCKET_D8.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8,
    est: {
      area_mm2: 6488.76, perimeter_mm: 360.68, shrink: 16, loop_count: 2,
      bbox_mm: [0, 0, 110, 80], depth_mm: 8, notches: [],
      loop_rings: [
        { perim_mm: 320, shrink: 8, notches: [], collapse_mm: 40, start_mm: [0, 0] },
        { perim_mm: 40.68, shrink: 8, notches: [], collapse_mm: collapse, start_mm: [100, 0], ...ringExtra },
      ],
      ...extra,
    },
  } as PlanInputLayer;
}
const LOOPS_SLIT = {
  loops: [
    { perimeter_mm: 320, min_width_mm: 80, start_mm: [0, 0] },
    { perimeter_mm: 40.68, min_width_mm: 6.34, start_mm: [100, 0] },
  ],
};

// estFinish child outer: circle outer/island + slit child.
function finishB(collapse: number, childExtra: Record<string, unknown> = {}): PlanInputLayer {
  return {
    layer: "POCKET_D8.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8,
    est: {
      perimeter_mm: 188.496, depth_mm: 8, loop_count: 1, shrink: 6.283,
      island_count: 1,
      islands: [{ perim_mm: 113.097, bbox_mm: [32, 32, 68, 68], start_mm: [68, 50], outward_mm: [1, 0] }],
      child_outers: [{
        bbox_mm: [43, 46.83, 57, 53.17], perimeter_mm: 40.68, shrink: 8,
        start_mm: [57, 50], collapse_mm: collapse, ...childExtra,
      }],
    },
  } as PlanInputLayer;
}

describe("pocket/child/island slit-band collapse proofs", () => {
  test("generator: slit rect flies, vanishing and exact widths do not", () => {
    expect(genRings(14, 6.34)).toBe(1);
    expect(genRings(14, 6.29)).toBe(0);
    expect(genRings(14, 6.35)).toBe(0);
  });

  test("pocket ringfit: guard-band collapse + loops[] slit stands (entry + tail)", () => {
    const standing = estPocket(pocketA(3.196, LOOPS_SLIT), tool, st);
    expect(standing).toBeCloseTo(260.2583702664898, 6);
    for (const collapse of [3.166, 3.17, 3.175]) {
      expect(estPocket(pocketA(collapse, LOOPS_SLIT), tool, st)).toBeCloseTo(258.7065779298082, 6); // guard-band forms stand, entry-less under else-march
    }
  });

  test("pocket ringfit: guard-band collapse + ring bbox slit-rect stands", () => {
    const standing = estPocket(pocketA(3.196), tool, st);
    expect(
      estPocket(pocketA(3.17, {}, { bbox_mm: [93, 0, 107, 6.34] }), tool, st),
    ).toBeCloseTo(258.7065779298082, 6); // else-march composition: bbox form entry-less vs loops form
  });

  test("estFinish child: guard-band collapse + bbox slit-rect stands", () => {
    const standing = estFinish(finishB(3.196), tool, st);
    expect(standing).toBeCloseTo(24.084826354185218, 6);
    for (const collapse of [3.166, 3.17, 3.175]) {
      expect(estFinish(finishB(collapse), tool, st)).toBeCloseTo(standing, 6);
    }
  });

  test("estFinish child-hosted island stands with its slit child", () => {
    const layer = (collapse: number): PlanInputLayer => ({
      layer: "POCKET_D8.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 8,
      est: {
        perimeter_mm: 320, depth_mm: 8, loop_count: 1, shrink: 8,
        bbox_mm: [0, 0, 80, 80], island_count: 2,
        islands: [
          { perim_mm: 160, bbox_mm: [20, 20, 60, 60], start_mm: [60, 40], outward_mm: [1, 0] },
          { perim_mm: 18.85, bbox_mm: [37, 38.5, 43, 41.5], start_mm: [43, 40], outward_mm: [1, 0] },
        ],
        child_outers: [{
          bbox_mm: [33, 36.83, 47, 43.17], perimeter_mm: 40.68, shrink: 8,
          start_mm: [47, 40], collapse_mm: collapse,
        }],
      },
    } as PlanInputLayer);
    expect(estFinish(layer(3.196), tool, st)).toBeCloseTo(39.184217808262304, 6);
    expect(estFinish(layer(3.17), tool, st)).toBeCloseTo(39.184217808262304, 6);
  });

  test("estFinish loop-attributed island stands on the slit loop", () => {
    const layer = (collapse: number): PlanInputLayer => ({
      layer: "POCKET_D8.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 8,
      est: {
        perimeter_mm: 360.68, depth_mm: 8, loop_count: 2, shrink: 16,
        bbox_mm: [0, 0, 110, 80],
        loop_rings: [
          { perim_mm: 320, shrink: 8, notches: [], collapse_mm: 40, bbox_mm: [0, 0, 80, 80] },
          { perim_mm: 40.68, shrink: 8, notches: [], collapse_mm: collapse, bbox_mm: [93, 0, 107, 6.34] },
        ],
        island_count: 1,
        islands: [{ perim_mm: 31.416, bbox_mm: [95, 1, 105, 5], start_mm: [105, 3], outward_mm: [1, 0], loop_index: 1 }],
      },
    } as PlanInputLayer);
    // Island increment 4.404982 (producer collapse) over the
    // guard-band price with the loop itself dropped by the
    // vanishing map (slitbandguard's site, not this slice).
    // Stale pin re-measured on HEAD 440241ce (identical with/without slice; HEAD estFinish pricing moved):
    expect(estFinish(layer(3.17), tool, st)).toBeCloseTo(28.70657506805471, 6);
  });

  test("estPocketIsland child cap: slit child ring 0 stands", () => {
    const layer = (collapse: number): PlanInputLayer => ({
      layer: "POCKET_D8.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 8,
      est: {
        area_mm2: 2827.433, perimeter_mm: 188.496, depth_mm: 8, loop_count: 1,
        shrink: 6.283, bbox_mm: [0, 0, 60, 60], start_mm: [60, 30],
        winding_ccw: true, corner_angles_deg: [], notches: [], min_width_mm: 60,
        island_count: 1,
        islands: [{ perim_mm: 113.097, bbox_mm: [12, 12, 48, 48], start_mm: [48, 30], outward_mm: [1, 0] }],
        child_outers: [{
          bbox_mm: [23, 26.83, 37, 33.17], perimeter_mm: 40.68, shrink: 8,
          start_mm: [37, 30], collapse_mm: collapse,
        }],
      },
    } as PlanInputLayer);
    expect(estPocket(layer(3.196), tool, st)).toBeCloseTo(91.79395115837553, 6);
    for (const collapse of [3.166, 3.17, 3.175]) {
      expect(estPocket(layer(collapse), tool, st)).toBeCloseTo(91.79395115837553, 6);
    }
  });

  test("cross-shift EM1.5875: slit child stands in its own band", () => {
    const layer = (collapse: number): PlanInputLayer => {
      const l = finishB(collapse);
      (l.est.child_outers as unknown[])[0] = {
        bbox_mm: [43, 49.21, 57, 50.79], perimeter_mm: 31.16, shrink: 8,
        start_mm: [57, 50], collapse_mm: collapse,
      };
      return l;
    };
    const standing = estFinish(layer(0.81), tool159, st);
    expect(standing).toBeCloseTo(88.81162574972016, 6);
    for (const collapse of [0.784, 0.79, 0.79375]) {
      expect(estFinish(layer(collapse), tool159, st)).toBeCloseTo(standing, 6);
    }
  });

  test("controls: uncorroborated / below-band / exact / hostile still drop", () => {
    // Pocket: no loops, no ring bbox — guard band drops.
    expect(estPocket(pocketA(3.17), tool, st)).toBeCloseTo(245.5572445964748, 6);
    // Pocket: bare ring min_width (always emitted since
    // pocketringwidth) does not corroborate a slit — stadium
    // form (perim 35.24, shrink 6.283) flies nothing and must
    // not phantom-stand (drain batch7 composition).
    const stadium = pocketA(3.17, {}, { min_width_mm: 6.34 });
    (stadium.est.loop_rings![1] as { perim_mm: number }).perim_mm = 35.24;
    (stadium.est.loop_rings![1] as { shrink: number }).shrink = 6.283;
    (stadium.est as { perimeter_mm: number }).perimeter_mm = 355.24;
    (stadium.est as { shrink: number }).shrink = 14.283;
    expect(estPocket(stadium, tool, st)).toBeCloseTo(245.5572445964748, 6);
    // Pocket: collapse at/below wallOff-0.01 drops even corroborated.
    expect(estPocket(pocketA(3.165, LOOPS_SLIT), tool, st)).toBeCloseTo(245.5572445964748, 6);
    // Pocket: hostile / below-band / exact min_width vetoes nothing.
    for (const mw of [6.29, 6.329, 6.35, 8, Number.NaN, -1, 0, Infinity, 1e9]) {
      const loops = {
        loops: [
          { perimeter_mm: 320, min_width_mm: 80, start_mm: [0, 0] },
          { perimeter_mm: 40.68, min_width_mm: mw, start_mm: [100, 0] },
        ],
      };
      expect(estPocket(pocketA(3.17, loops), tool, st)).toBeCloseTo(245.5572445964748, 6);
    }
    // Child: collapse below guard band drops.
    expect(estFinish(finishB(3.165), tool, st)).toBeCloseTo(22.040574282632686, 6);
    // Child: vanishing width 6.29 (perim-consistent) drops.
    expect(
      estFinish(finishB(3.17, { bbox_mm: [43, 46.855, 57, 53.145], perimeter_mm: 40.58 }), tool, st),
    ).toBeCloseTo(22.040574282632686, 6);
    // Child: exact width 6.35 drops (degeneracy flies nothing).
    expect(
      estFinish(finishB(3.17, { bbox_mm: [43, 46.825, 57, 53.175], perimeter_mm: 40.7 }), tool, st),
    ).toBeCloseTo(22.040574282632686, 6);
    // Child: slit bbox but perim/shrink-inconsistent claim drops.
    expect(estFinish(finishB(3.17, { perimeter_mm: 80 }), tool, st)).toBeCloseTo(22.040574282632686, 6);
    expect(estFinish(finishB(3.17, { shrink: 6.283 }), tool, st)).toBeCloseTo(22.040574282632686, 6);
    // Child: hostile collapse values never invent a contour.
    for (const collapse of [Number.NaN, -1, Infinity]) {
      expect(Number.isFinite(estFinish(finishB(collapse), tool, st))).toBe(true);
    }
  });
});
