// estPocketIsland CW winding: the run-order model prices a
// CW outer loop traversing CW, but the generator never flies
// CW — offsetLoopRawDetailed normalises every loop to CCW
// (segs reversed + segReverse, start point preserved), so
// pocketRings/clipRing always traverse CCW from the loop's
// start vertex. islandouterrect §4.6 filed the unmeasured
// pin (CW est 85.157 vs CCW 84.865); measured first-hand
// v426cwccwrunorder (probe ~/workspace/tmp-scratch/
// v426cwccwrunorder/probe.ts, EM6.35 feed 30 plunge 10
// stepover 2.54 stepdown 3, depth 3, gap 5; generator
// toolpathsEnvelope, flown feed/30 + plunge/10 + rapid/50):
//   rect 80x60 / isl C15, outer vertices CW from SW:
//     flown 84.664849, move-for-move identical to CCW
//     (839 moves, feed 2146.765, rapid 405.301); est CW
//     85.157028 vs CCW 84.864907 (= flown + 0.200, the
//     nominal first approach) — +0.292 phantom rapids.
//   Same identity at every start corner (NE flown
//     84.149863, SE 84.441984, NW 84.956970, CW == CCW),
//     depth 8 (249.168606), rect island 30x20 (72.296995,
//     island winding CW also identical), offset island
//     (96.590494), diagonal island (103.604981), kept-run
//     sliver sweep cx 62..70, child R10 (90.559068), and
//     multi-island (112.565775, branch refuses either way).
//   Circular outer, island offset diagonally (40,40):
//     flown 65.032437; est CCW 65.239389, CW 65.276386 —
//     classify()'s arc-start theta flip is the same phantom
//     (+0.037). A lone CIRCLE outer records winding true
//     (densified poly), but a CW arc-seg loop records false
//     and still flies CCW.
// Census: winding_ccw's only estimator consumers are the two
// traversal sites in estPocketIsland (classify theta,
// classifyRect corner order); the five stored bench jobs
// carry no winding_ccw / island_count records at all, so
// the five-job delta is zero. The presence guard stands
// (absent/null winding keeps today's fallback byte-
// identical — stored/hand records unmoved); only the
// value's effect on traversal goes.
//
// Run: bun test lib/pipeline/est_pocket_island_cw_winding.test.ts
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
const tool = makeEndmill(6.35, st);

// Rect 80x60 centred (50,50), island circle R15 centred,
// SW corner start — the islandouterrect construction.
function layer(): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 3,
    est: {
      area_mm2: 80 * 60 - Math.PI * 225,
      perimeter_mm: 280,
      min_width_mm: 60,
      depth_mm: 3,
      corner_angles_deg: [90, 90, 90, 90],
      bbox_mm: [10, 20, 90, 80],
      shrink: 8,
      loop_count: 1,
      notches: [],
      island_count: 1,
      islands: [
        {
          perim_mm: 94.248,
          bbox_mm: [35, 35, 65, 65],
          start_mm: [65, 50],
          outward_mm: [1, 0],
        },
      ],
      start_mm: [10, 20],
      winding_ccw: true,
    },
  } as PlanInputLayer;
}

function cw(l: PlanInputLayer): PlanInputLayer {
  l.est.winding_ccw = false;
  return l;
}

describe("estPocketIsland CW winding flies CCW (v426cwccwrunorder)", () => {
  // Flown-anchored: CW est == CCW est exactly (the flown
  // moves are identical), each CCW pin flown + 0.200.
  test("rect outer SW: CW == CCW 84.864907 (flown 84.664849 both)", () => {
    expect(estPocket(layer(), tool, st, null, 0, 0)).toBeCloseTo(84.864907, 6);
    expect(estPocket(cw(layer()), tool, st, null, 0, 0)).toBeCloseTo(84.864907, 6);
  });

  test("every start corner: CW == CCW (NE/SE/NW flown-anchored)", () => {
    const corners: [[number, number], number][] = [
      [[90, 80], 84.349923], // NE, flown 84.149863
      [[90, 20], 84.642043], // SE, flown 84.441984
      [[10, 80], 85.157028], // NW, flown 84.956970
    ];
    for (const [start, pin] of corners) {
      const a = layer();
      a.est.start_mm = start;
      expect(estPocket(a, tool, st, null, 0, 0)).toBeCloseTo(pin, 6);
      const b = cw(layer());
      b.est.start_mm = start;
      expect(estPocket(b, tool, st, null, 0, 0)).toBeCloseTo(pin, 6);
    }
  });

  test("depth 8 (3 levels, cross-level state): CW == CCW 249.368781", () => {
    const a = layer();
    a.cut_depth = 8;
    a.est.depth_mm = 8;
    expect(estPocket(a, tool, st, null, 0, 0)).toBeCloseTo(249.368781, 6);
    const b = cw(layer());
    b.cut_depth = 8;
    b.est.depth_mm = 8;
    expect(estPocket(b, tool, st, null, 0, 0)).toBeCloseTo(249.368781, 6);
  });

  test("rect island 30x20: CW outer == CCW 72.865162 (flown 72.296995)", () => {
    const mk = () => {
      const l = layer();
      l.est.area_mm2 = 80 * 60 - 600;
      l.est.islands = [
        { perim_mm: 100, bbox_mm: [35, 40, 65, 60], start_mm: [65, 50], outward_mm: [1, 0] },
      ];
      return l;
    };
    expect(estPocket(mk(), tool, st, null, 0, 0)).toBeCloseTo(72.865162, 6);
    expect(estPocket(cw(mk()), tool, st, null, 0, 0)).toBeCloseTo(72.865162, 6);
  });

  test("offset / diagonal island: CW == CCW (96.790580 / 103.805148)", () => {
    const off = () => {
      const l = layer();
      l.est.islands![0]!.bbox_mm = [20, 35, 50, 65];
      l.est.islands![0]!.start_mm = [50, 50];
      return l;
    };
    expect(estPocket(off(), tool, st, null, 0, 0)).toBeCloseTo(96.79058, 6);
    expect(estPocket(cw(off()), tool, st, null, 0, 0)).toBeCloseTo(96.79058, 6);
    const diag = () => {
      const l = layer();
      l.est.islands![0]!.bbox_mm = [20, 20, 50, 50];
      l.est.islands![0]!.start_mm = [50, 35];
      return l;
    };
    expect(estPocket(diag(), tool, st, null, 0, 0)).toBeCloseTo(103.805148, 6);
    expect(estPocket(cw(diag()), tool, st, null, 0, 0)).toBeCloseTo(103.805148, 6);
  });

  test("kept-run sliver (island cx 66): CW == CCW 98.324166 (flown 98.124088)", () => {
    const mk = () => {
      const l = layer();
      l.est.islands![0]!.bbox_mm = [51, 35, 81, 65];
      l.est.islands![0]!.start_mm = [81, 50];
      return l;
    };
    expect(estPocket(mk(), tool, st, null, 0, 0)).toBeCloseTo(98.324166, 6);
    expect(estPocket(cw(mk()), tool, st, null, 0, 0)).toBeCloseTo(98.324166, 6);
  });

  test("child R10 inside island: CW == CCW 90.116789 (flown 90.559068)", () => {
    const mk = () => {
      const l = layer();
      l.est.child_outers = [
        { bbox_mm: [40, 40, 60, 60], perimeter_mm: 62.832, shrink: 6.283, start_mm: [60, 50], collapse_mm: 10.001 },
      ];
      return l;
    };
    expect(estPocket(mk(), tool, st, null, 0, 0)).toBeCloseTo(90.116789, 6);
    expect(estPocket(cw(mk()), tool, st, null, 0, 0)).toBeCloseTo(90.116789, 6);
  });

  test("circular outer, diagonal island: CW == CCW 65.239389 (flown 65.032437)", () => {
    const mk = () => {
      const l = layer();
      l.est.area_mm2 = Math.PI * 800;
      l.est.perimeter_mm = 188.496;
      l.est.min_width_mm = 60;
      l.est.corner_angles_deg = [];
      l.est.bbox_mm = [20, 20, 80, 80];
      l.est.shrink = 6.283;
      l.est.islands = [
        { perim_mm: 62.832, bbox_mm: [30, 30, 50, 50], start_mm: [50, 40], outward_mm: [1, 0] },
      ];
      l.est.start_mm = [80, 50];
      return l;
    };
    expect(estPocket(mk(), tool, st, null, 0, 0)).toBeCloseTo(65.239389, 6);
    expect(estPocket(cw(mk()), tool, st, null, 0, 0)).toBeCloseTo(65.239389, 6);
  });

  // Hostile / stored records: the presence guard stands —
  // absent/null winding keeps today's fallback, multi-island
  // keeps refusing, either winding. Green on base.
  test("hostile absent/null winding: fallback 63.922436 unchanged", () => {
    const a = layer();
    delete a.est.winding_ccw;
    expect(estPocket(a, tool, st, null, 0, 0)).toBeCloseTo(63.922436, 6);
    const b = layer();
    (b.est as { winding_ccw: unknown }).winding_ccw = null;
    expect(estPocket(b, tool, st, null, 0, 0)).toBeCloseTo(63.922436, 6);
  });

  test("hostile multi-island rect outer: refusal 63.922436 either winding", () => {
    // Cohort F re-pin: duplicate islands overlap-refuse
    // under multiislandrectouter; MRR fallback 63.922436.
    const mk = () => {
      const l = layer();
      l.est.island_count = 2;
      l.est.islands!.push({ ...l.est.islands![0]! });
      return l;
    };
    expect(estPocket(mk(), tool, st, null, 0, 0)).toBeCloseTo(63.922436, 6);
    expect(estPocket(cw(mk()), tool, st, null, 0, 0)).toBeCloseTo(63.922436, 6);
  });

  test("hostile non-boolean winding values refuse to fallback, never invent", () => {
    // Cohort F re-pin: presence guard requires boolean
    // winding (nestedscalar census); non-boolean forms
    // price the absent-winding fallback 63.922436, same
    // as absent/null above.
    for (const w of [0, Number.NaN, "false", 1]) {
      const l = layer();
      (l.est as { winding_ccw: unknown }).winding_ccw = w;
      expect(estPocket(l, tool, st, null, 0, 0)).toBeCloseTo(63.922436, 6);
    }
  });

  // Cross-shift: alternating CW/CCW records across calls —
  // no state carries, each prices its own flown traversal.
  test("cross-shift alternating records are stable", () => {
    for (let i = 0; i < 3; i++) {
      expect(estPocket(cw(layer()), tool, st, null, 0, 0)).toBeCloseTo(84.864907, 6);
      expect(estPocket(layer(), tool, st, null, 0, 0)).toBeCloseTo(84.864907, 6);
    }
  });
});
