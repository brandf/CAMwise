// v426islandrectcontour — DECISION PIN, premise refuted.
// Source residual (battery_v426islandouterrect_2026-12-10.log
// §4.2): "rectangular island contour still prices Steiner
// perim + 2pi*(toolR + allowance); true rect offset is
// perim + 8*(toolR + allowance) (+0.363 on the 30x20 case)".
// That is the MITER offset (sharp corners). The generator does
// not fly it: every island contour is offsetLoop(island, +d)
// (toolpaths.ts rough / filled / finish / facing), and an
// outward offset takes ROUND joins at convex corners by
// default (offset.ts: dPrev > 0 && dCur > 0) — the tool centre
// swings around each rect corner on a quarter arc of radius d.
// Flown length is therefore perim + 2pi*d exactly (Steiner),
// for a rectangle as for any convex outline: the four quarter
// arcs sum to one circle, the straights sum to the perim.
// Measured from the generator primitive (probe in
// ~/workspace/tmp-scratch/v426islandrectcontour/probe.ts):
//   rect 30x20 d=3.175: flown 119.949113 = 100 + 2pi*3.175,
//     miter 125.400 (segs arc,line x4); d=3.675 (allowance
//     0.5): flown 123.090706 = Steiner, miter 129.400.
//   20x20 / 80x6 / 6x6 / 1x1 / CW 30x20: flown - Steiner = 0
//     in every case.
// Porting perim + 8d would OVER-price by (8 - 2pi)*d per
// traversal — 5.451 mm at EM6.35, 0.363 s/level ramp+flat on
// the 30x20 case (the residual's +0.363 read the sign of a
// non-existent gap; cf. islandouterrect §5 verifier correction
// and islandsteinerconcave rect20x20 flown 99.949). The 8d
// form belongs to INWARD rect offsets (shrink 8, mitered
// pocket rings / child contours), never to the outward island
// contour. No production change, no new record field: the
// estimator's Steiner term is already exact for rect islands
// at all four sites (estPocketFilled, estPocketIsland,
// estFinish attributed + main). Census: zero island records
// in the five stored bench jobs, so no five-job delta either
// way. These pins keep a future "rect fix" from re-introducing
// the miter form; concave-island factor/vanish is the separate
// islandsteinerconcave form (F capped at 2pi — a rect reads
// F = 2pi there too).
//
// Run: bun test lib/pipeline/est_pocket_island_rect_contour.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFinish,
  estPocket,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { offsetLoop } from "../geometry/offset.ts";
import type { Loop, Pt, Seg } from "../geometry/loops.ts";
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
const tool = makeEndmill(6.35, st); // feed 30, plunge 10, stepover 2.54

function poly(pts: Pt[]): Loop {
  return {
    layer: "",
    closed: true,
    segs: pts.map((p, i) => ({
      kind: "line" as const,
      p1: p,
      p2: pts[(i + 1) % pts.length]!,
    })),
  };
}
function segLen(s: Seg): number {
  if (s.kind === "line") return Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y);
  let span = s.ccw ? s.a1 - s.a0 : s.a0 - s.a1;
  span = ((span % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI;
  return s.r * span;
}
const rectLoop = (w: number, h: number) =>
  poly([
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h },
  ]);

describe("rect island contour flown = Steiner, never miter (v426islandrectcontour)", () => {
  test("generator primitive: 30x20 at toolR and toolR+allowance", () => {
    for (const d of [3.175, 3.675]) {
      const off = offsetLoop(rectLoop(30, 20), d)!;
      // Four quarter arcs + four straights: round joins.
      expect(off.filter((s) => s.kind === "arc")).toHaveLength(4);
      expect(off.filter((s) => s.kind === "line")).toHaveLength(4);
      const flown = off.reduce((a, s) => a + segLen(s), 0);
      expect(flown).toBeCloseTo(100 + 2 * Math.PI * d, 9);
      expect(flown).not.toBeCloseTo(100 + 8 * d, 3);
    }
  });

  test("generator primitive: square / thin / tiny / CW all Steiner-exact", () => {
    const cw = poly([
      { x: 0, y: 0 },
      { x: 0, y: 20 },
      { x: 30, y: 20 },
      { x: 30, y: 0 },
    ]);
    const cases: [Loop, number][] = [
      [rectLoop(20, 20), 80],
      [rectLoop(80, 6), 172],
      [rectLoop(6, 6), 24],
      [rectLoop(1, 1), 4],
      [cw, 100],
    ];
    for (const [loop, perim] of cases) {
      const off = offsetLoop(loop, 3.175)!;
      expect(off.reduce((a, s) => a + segLen(s), 0)).toBeCloseTo(
        perim + 2 * Math.PI * 3.175,
        9,
      );
    }
  });

  // Circular outer R30 centred (40,40), rect island 30x20
  // centred (bbox half-width 15 = the ring-clip radius),
  // depth 3 = one level. Closed rings while rK >= 15 +
  // wallOff - 0.01; deeper rings empty (concentric). Absolute
  // hand decomposition, so the contour constant is pinned,
  // not just its perim coefficient.
  type IslandRec = {
    perim_mm: number;
    bbox_mm: [number, number, number, number];
    start_mm: [number, number];
    outward_mm: [number, number];
  };
  function layer(isl: IslandRec | null, extra: object = {}): PlanInputLayer {
    return {
      layer: "X",
      part: "P",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 3,
      est: {
        area_mm2: Math.PI * 900,
        perimeter_mm: 2 * Math.PI * 30,
        min_width_mm: 60,
        depth_mm: 3,
        corner_angles_deg: [],
        bbox_mm: [10, 10, 70, 70],
        shrink: 2 * Math.PI,
        loop_count: 1,
        notches: [],
        island_count: isl ? 1 : 0,
        ...(isl ? { islands: [isl] } : {}),
        start_mm: [70, 40],
        winding_ccw: true,
        ...extra,
      },
    };
  }
  const RECT = {
    perim_mm: 100,
    bbox_mm: [25, 30, 55, 50] as [number, number, number, number],
    start_mm: [55, 40] as [number, number],
    outward_mm: [1, 0] as [number, number],
  };
  function handTotal(allowance: number, contour: number): number {
    const wallOff = 3.175 + allowance;
    const rings: number[] = [];
    let lastStartX = 0;
    for (let k = 0; ; k++) {
      const dK = wallOff + k * 2.54;
      const rK = 30 - dK;
      if (rK <= 0) break;
      if (rK >= 15 + wallOff - 0.01) {
        rings.push(2 * Math.PI * (30 - dK));
        lastStartX = 40 + rK;
      }
    }
    // First ring ramp+flat (bottom level), chained rings flat
    // + stepover feed; plunge gap/plunge, retract, approach.
    let total = (Math.hypot(rings[0]!, 3) + rings[0]!) / 30;
    for (let i = 1; i < rings.length; i++) total += (rings[i]! + 2.54) / 30;
    total += 5 / 10 + (5 + 3) / 50 + 10 / 50;
    // Island contour entry: ramp+flat, plunge, retract,
    // horizontal last ring start -> contour start.
    total += (Math.hypot(contour, 3) + contour) / 30;
    total += 5 / 10 + (5 + 3) / 50;
    total += Math.abs(55 + 3.175 + allowance - lastStartX) / 50;
    return total;
  }

  // v426ringclipbboxcircle re-pin: handTotal is the old
  // bbox-disc clip (closed rings only); the rect keep-zone
  // clip adds the flown runs handTotal dropped — delta
  // +16.239834419 at allowance 0, +18.562759605 at 0.5, derived
  // from generator pocketRings arcs (see
  // est_pocket_island_ring_clip_rect.test.ts). The contour
  // term inside both totals is unchanged Steiner.
  test("rough island branch prices Steiner contour (allowance 0)", () => {
    const got = estPocket(layer(RECT), tool, st, null, 0);
    expect(got).toBeCloseTo(handTotal(0, 100 + 2 * Math.PI * 3.175) + 16.239834419, 6);
    expect(got).toBeCloseTo(50.932398, 6);
    // The miter form would price +0.363 s/level of phantom.
    expect(handTotal(0, 100 + 8 * 3.175) + 16.239834419 - got).toBeCloseTo(0.363338, 6);
  });

  test("rough island branch prices Steiner contour (allowance 0.5)", () => {
    const got = estPocket(layer(RECT), tool, st, null, 0.5);
    expect(got).toBeCloseTo(handTotal(0.5, 100 + 2 * Math.PI * 3.675) + 18.562759605, 6);
    expect(got).toBeCloseTo(52.921149, 6);
    expect(handTotal(0.5, 100 + 8 * 3.675) + 18.562759605 - got).toBeCloseTo(0.42056, 6);
  });

  test("finish site: 30x20 island increment is Steiner helical+flat", () => {
    // estFinish main island loop (d = toolR, no allowance);
    // increment form, invariant under the outer contour's own
    // pricing. Inter-contour rapid 23/50 as in
    // est_finish_island.test.ts (same outer/island geometry
    // class). Miter increment would be 9.328 s.
    const fin = (isl: IslandRec | null): PlanInputLayer => ({
      layer: "POCKET_D8.00",
      operation: "pocket",
      part: "P01",
      start_depth: 0,
      cut_depth: 8,
      est: {
        perimeter_mm: 240,
        depth_mm: 8,
        loop_count: 1,
        ...(isl ? { island_count: 1, islands: [isl] } : {}),
      },
    });
    const contour = 100 + 2 * Math.PI * 3.175;
    const incr = estFinish(fin(RECT), tool, st) - estFinish(fin(null), tool, st);
    expect(incr).toBeCloseTo(
      (contour + Math.hypot(contour, 8)) / 30 + 5 / 10 + 23 / 50,
      9,
    );
    expect(incr).toBeCloseTo(8.96549, 6);
  });

  test("filled site: rect island contour delta is Steiner per level", () => {
    // estPocketFilled island term (filled_island_contour synth:
    // 60x40 centred ledge, depth 6, 2 levels; last ring end
    // [18.415,18.415], first run start [56.825,25.175]).
    // Rect island 30x20, contour start [41.175,18].
    const filled: PlanInputLayer["est"] = {
      area_mm2: 2400,
      perimeter_mm: 200,
      min_width_mm: 40,
      depth_mm: 6,
      bbox_mm: [0, 0, 60, 40],
      shrink: 8,
      loop_count: 1,
      notches: [{ width_mm: 4, mouth_mm: 4, orig_mm: 12, bbox_mm: [25, 18, 35, 22] }],
    };
    const rect = {
      perim_mm: 100,
      bbox_mm: [8, 8, 38, 28] as [number, number, number, number],
      start_mm: [38, 18] as [number, number],
      outward_mm: [1, 0] as [number, number],
    };
    const mk = (est: PlanInputLayer["est"]): PlanInputLayer => ({
      layer: "X",
      part: "P",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 6,
      est,
    });
    const delta =
      estPocket(mk({ ...filled, island_count: 1, islands: [rect] }), tool, st) -
      estPocket(mk(filled), tool, st);
    const contour = 100 + 2 * Math.PI * 3.175;
    const term = (2 * (Math.hypot(contour, 3) + contour)) / 30 + 1.3 + 0.38;
    const horiz =
      (2 * Math.hypot(41.175 - 18.415, 18.415 - 18)) / 50 +
      (Math.hypot(56.825 - 41.175, 25.175 - 18) - Math.hypot(38.41, 6.76)) / 50;
    // Stacked interval composition (filledbandchord gate
    // flip): filled-only is the interval 111.081 and the
    // combo rings island-clip, so delta = contour term +
    // horizontals - ring-clip saving, measured -16.631
    // (combo 94.450); the contour term itself stays the
    // Steiner term above. Suite-debt chunk O: d1880clip
    // 2fe1ecca sole mover (probe parent delta -16.585,
    // combo 97.789 / filled-only 117.489).
    expect(delta).toBeLessThan(term + horiz);
    expect(delta).toBeCloseTo(-19.699108, 6);
  });

  test("hostile: bogus perim prices Steiner on the record, no shape switch", () => {
    // A record whose perim contradicts its 30x20 bbox (63.729)
    // is not proven rectangular — and needs no proof: the
    // contour form never switches on shape, it prices the
    // record's perim + 2pi*d. Rings/horizontals unchanged
    // (bbox/start identical), so the delta is contour-only.
    const got = estPocket(layer({ ...RECT, perim_mm: 63.729 }), tool, st, null, 0);
    expect(got).toBeCloseTo(handTotal(0, 63.729 + 2 * Math.PI * 3.175), 9);
    expect(got).toBeCloseTo(32.275039, 6);
  });

  test("hostile: degenerate/absent records keep the fallback byte-identical", () => {
    // Stored/hand records that fail the island guards price
    // exactly as before this slice (no contour invented, no
    // miter term): perim 0 / NaN, non-unit outward, and an
    // island_count with no matching record all land on the
    // same fallback total.
    const fallback = estPocket(layer({ ...RECT, perim_mm: 0 }), tool, st, null, 0);
    expect(fallback).toBeCloseTo(43.58364, 6);
    for (const bad of [
      layer({ ...RECT, perim_mm: Number.NaN }),
      layer({ ...RECT, outward_mm: [2, 0] as [number, number] }),
      layer(RECT, { island_count: 2 }),
    ]) {
      expect(estPocket(bad, tool, st, null, 0)).toBe(fallback);
    }
  });
});
