// v426filledlocusvanish (filledvanishentry §4.2): the
// bbox-coverage vanishing proof is sufficient, not
// necessary. Runs also vanish when the ledges cover only
// the ring locus (bbox corners bare), or when ledge clip
// and island clip cover the locus jointly — the phantom
// runs / first island entry still price.
//
// Ring locus: a ring point sits genWallOff (toolR +
// allowance - overcut) or more inside the outline, and
// the outline sits inside the bbox, so every ring point
// lies in the bbox inset by genWallOff. If every point
// of that inset rect is within toolR - 0.01 of a ledge
// (ringRuns' keep) or wallOff - 0.01 of an island
// (pocketRings' islandKeep), no run survives on any
// ring; the generator flies only the island contours,
// the first per level flat-only (cur-null path).
//
// Synths (generator-measured, probe in battery log):
// 48x48 comb, EM12.70 (toolR 6.35, feed 30, plunge 10,
// stepdown 3, gap 5), depth 6 (2 levels).
// - Locus: slots x[12,18]/[30,36] top+bottom, 24 deep.
//   Ledge distance zones cover the inset rect
//   [6.35,41.65]^2; bbox corners are bare. Flown 0
//   no-island / 4.715 with a dia-8 island; base est
//   50.833 / 10.355 (band phantom / interval-model
//   first-entry phantom).
// - Joint: slots x[9,15]/[33,39] leave a centre strip
//   the ledges do not cover (flown 25.622 without an
//   island); a rect island [21,8,27,40] covers the
//   strip jointly. Flown 8.107 (flat contour + final
//   retract per level); base est 17.136.
// - Controls that fly and must not vanish: left slots
//   narrowed to x[14,18] (flown 9.012, est 54.350
//   stands); locus comb at overcut 2/side (ring locus
//   inset 4.34, flown 21.100); joint form with a
//   non-exact island record (perim 60 for a 76 rect:
//   shape unprovable, est 15.003 stands).
//
// Run: bun test lib/pipeline/filled_locus_vanish.test.ts
// (pure).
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
const tool = makeEndmill(12.7, st);

function combEst(
  a: number, b: number, c: number, d: number,
  extra: Partial<PlanInputLayer["est"]> = {},
): PlanInputLayer["est"] {
  const notches = [
    [a, 0, b, 24], [c, 0, d, 24], [c, 24, d, 48], [a, 24, b, 48],
  ].map(([x0, y0, x1, y1]) => ({
    width_mm: x1! - x0!,
    mouth_mm: x1! - x0!,
    orig_mm: 48 + (x1! - x0!),
    bbox_mm: [x0, y0, x1, y1] as [number, number, number, number],
  }));
  return {
    area_mm2: 2304 - 48 * ((b - a) + (d - c)),
    perimeter_mm: 384, min_width_mm: 6, depth_mm: 6,
    bbox_mm: [0, 0, 48, 48], shrink: 8, loop_count: 1,
    notches, ...extra,
  };
}

const DIA8 = {
  island_count: 1,
  islands: [{
    perim_mm: 8 * Math.PI, bbox_mm: [20, 20, 28, 28] as [number, number, number, number],
    start_mm: [28, 24] as [number, number], outward_mm: [1, 0] as [number, number],
    wall_gap_mm: 2,
  }],
};
const LOCUS = combEst(12, 18, 30, 36);
const LOCUS_ISL = combEst(12, 18, 30, 36, DIA8);
const JOINT = combEst(9, 15, 33, 39, {
  island_count: 1,
  islands: [{
    perim_mm: 76, bbox_mm: [21, 8, 27, 40] as [number, number, number, number],
    start_mm: [27, 24] as [number, number], outward_mm: [1, 0] as [number, number],
  }],
});

function layer(est: PlanInputLayer["est"]): PlanInputLayer {
  return { layer: "P", part: "P", operation: "pocket", start_depth: 0, cut_depth: 6, est };
}
// Flat contour per level + final retracts (5+3)/50 + (5+6)/50.
const flat = (len: number) => 2 * len / 30 + 19 / 50;

describe("filled locus/joint vanishing (v426filledlocusvanish)", () => {
  test("locus covered, corners bare, no island: price 0 (flown 0)", () => {
    expect(estPocket(layer(LOCUS), tool, st)).toBe(0);
  });

  test("locus + dia-8 island: flat contour only (flown 4.715)", () => {
    const len = 8 * Math.PI + 2 * Math.PI * 6.35;
    expect(estPocket(layer(LOCUS_ISL), tool, st)).toBeCloseTo(flat(len), 6);
  });

  test("joint ledge+rect-island clip: flat contour only (flown 8.107)", () => {
    const len = 76 + 2 * Math.PI * 6.35;
    expect(estPocket(layer(JOINT), tool, st)).toBeCloseTo(flat(len), 6);
  });

  test("locus two islands: first flat, second re-entered (flown 14.295)", () => {
    const est = combEst(12, 18, 30, 36, {
      island_count: 2,
      islands: [
        { perim_mm: 6 * Math.PI, bbox_mm: [21, 15, 27, 21], start_mm: [27, 18], outward_mm: [1, 0] },
        { perim_mm: 6 * Math.PI, bbox_mm: [21, 27, 27, 33], start_mm: [27, 30], outward_mm: [1, 0] },
      ],
    });
    const len = 6 * Math.PI + 2 * Math.PI * 6.35;
    const expected =
      2 * (2 * len + Math.hypot(len, 3)) / 30 + 38 / 50 + 24 / 50 + 1.3;
    expect(estPocket(layer(est), tool, st)).toBeCloseTo(expected, 6);
  });

  test("allowance: locus inset grows, flat contour widens", () => {
    const len = 8 * Math.PI + 2 * Math.PI * 6.85;
    expect(estPocket(layer(LOCUS_ISL), tool, st, null, 0.5))
      .toBeCloseTo(flat(len), 6);
  });

  test("invalid island records: runs drop, contour never invented", () => {
    expect(estPocket(layer({ ...LOCUS_ISL, islands: undefined }), tool, st)).toBe(0);
  });

  test("bull-nose: same vanish price as flat (floor level unpriced as today)", () => {
    const bull = { ...tool, kind: "bull-nose" as const, corner_radius_mm: 2 };
    const len = 8 * Math.PI + 2 * Math.PI * 6.35;
    expect(estPocket(layer(LOCUS_ISL), bull, st)).toBeCloseTo(flat(len), 6);
    expect(estPocket(layer(LOCUS_ISL), bull, st))
      .toBe(estPocket(layer(LOCUS_ISL), tool, st));
  });

  test("control: coverage gap flies — price stands, never dropped", () => {
    // Left slots x[14,18]: inset strip x[6.35,7.66] bare,
    // ring-0 left edge keeps (flown 9.012).
    const gap = combEst(14, 18, 30, 36);
    expect(estPocket(layer(gap), tool, st)).toBeGreaterThan(9); // stacked interval measured 9.803 (flown 9.012)
    expect(estPocket(layer(combEst(14, 18, 30, 36, DIA8)), tool, st))
      .toBeGreaterThan(20);
    // Joint ledges without the island: centre strip flies
    // (flown 25.622) — the island term is load-bearing.
    expect(estPocket(layer(combEst(9, 15, 33, 39)), tool, st))
      .toBeGreaterThan(20);
  });

  test("control: overcut widens the locus — proof stands down", () => {
    // Overcut 2/side: genWallOff 4.34, locus inset
    // [4.34,43.66] not covered (flown 21.100).
    expect(estPocket(layer(LOCUS), tool, st, null, 0, 2)).toBeGreaterThan(20);
    expect(estPocket(layer(LOCUS_ISL), tool, st, null, 0, 2)).toBeGreaterThan(9);
  });

  test("control: non-exact island shape — joint proof stands down", () => {
    // Perim 60 on a 6x32 bbox is neither rect (76) nor
    // circle; the island's true clip zone is unprovable.
    const est = combEst(9, 15, 33, 39, {
      island_count: 1,
      islands: [{
        perim_mm: 60, bbox_mm: [21, 8, 27, 40] as [number, number, number, number],
        start_mm: [27, 24] as [number, number], outward_mm: [1, 0] as [number, number],
      }],
    });
    expect(estPocket(layer(est), tool, st)).toBeGreaterThan(12);
  });

  test("control: hostile / excess / child records price as today", () => {
    const nanNotches = LOCUS.notches!.map((n, i) =>
      i === 0 ? { ...n, bbox_mm: [NaN, 0, 18, 24] as [number, number, number, number] } : n);
    expect(estPocket(layer({ ...LOCUS_ISL, notches: nanNotches }), tool, st))
      .toBeGreaterThan(9);
    // > 8 ledges: fillNarrowSlots caps at 8 passes (the
    // mergeCollinear-cap comb class) — coverage by
    // unfilled ledges proves nothing; bounded, stands.
    const nine = [...LOCUS.notches!, ...LOCUS.notches!, LOCUS.notches![0]!];
    expect(estPocket(layer({ ...LOCUS_ISL, notches: nine }), tool, st))
      .toBeGreaterThan(9);
    // Child outer: a second ring set can leave cur
    // non-null before the contours.
    const child = {
      ...LOCUS_ISL,
      child_outers: [{
        bbox_mm: [20, 20, 28, 28] as [number, number, number, number],
        perimeter_mm: 25, shrink: 8, start_mm: [28, 24] as [number, number],
      }],
    };
    expect(estPocket(layer(child), tool, st)).toBeGreaterThan(9);
    // Zero depth / hostile overcut: degenerate, stands.
    expect(estPocket(layer({ ...LOCUS_ISL, depth_mm: 0 }), tool, st))
      .toBeGreaterThan(0);
    expect(estPocket(layer(LOCUS_ISL), tool, st, null, 0, NaN))
      .toBe(0); // hostile-tool guard: non-finite overcut prices 0
    expect(estPocket(layer(LOCUS_ISL), tool, st, null, 0, -1))
      .toBeGreaterThan(9);
  });
});
