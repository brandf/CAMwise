// v426filledisland (ramphoriz §4.5): the filled branch prices
// no island contours. estPocket dispatches filled (ledges)
// BEFORE the island branch, and estPocketFilled never reads
// e.islands — but the generator's filled path (buildPocket,
// toolpaths.ts) still flies every island contour after the
// runs, per level: re-entered from clearance, ramp
// hypot(contourLen, min(stepdown, depth)) + flat contourLen,
// contourLen = island perim + 2*pi*(toolR + allowance)
// (Steiner, the island branch's form), entry plunge to
// entryZ, retract, horizontal rapid run-end -> contour start
// (and contour -> next level's first run). A filled+island
// combo therefore under-prices by the whole contour term.
//
// Synth: the ramp_horiz filled 60x40 (centred ledge, 12 runs,
// depth 6, EM6.35: feed 30, plunge 10, stepdown 3, gap 5)
// plus island records. Filled-only total decomposes as in
// ramp_horiz_3d.test.ts; each test pins the combo delta
// term by term. Last ring end [18.415, 18.415], first run
// start [56.825, 25.175] (allowance 0; v426kookgougefix
// forward flat ends runs at their end, chord priced).
//
// Run: bun test lib/pipeline/filled_island_contour.test.ts (pure).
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
  standard_endmills_in: [0.5, 0.375, 0.25,  0.1875, 0.125, 0.0625],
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

const FILLED: PlanInputLayer["est"] = {
  area_mm2: 2400, perimeter_mm: 200, min_width_mm: 40, depth_mm: 6,
  bbox_mm: [0, 0, 60, 40], shrink: 8, loop_count: 1,
  notches: [{ width_mm: 4, mouth_mm: 4, orig_mm: 12, bbox_mm: [25, 18, 35, 22] }],
};
// Dia-12 island at [8,8]-[20,20]; contour start = start_mm +
// (toolR + allowance) * outward = [23.175, 14] at allowance 0.
const ISL1 = {
  perim_mm: 12 * Math.PI, bbox_mm: [8, 8, 20, 20] as [number, number, number, number],
  start_mm: [20, 14] as [number, number], outward_mm: [1, 0] as [number, number],
};
// Dia-8 island at [44,26]-[52,34]; contour start [55.175, 30].
const ISL2 = {
  perim_mm: 8 * Math.PI, bbox_mm: [44, 26, 52, 34] as [number, number, number, number],
  start_mm: [52, 30] as [number, number], outward_mm: [1, 0] as [number, number],
};

function layer(est: PlanInputLayer["est"]): PlanInputLayer {
  return { layer: "X", part: "P", operation: "pocket", start_depth: 0, cut_depth: 6, est };
}

// Per-island price over both levels, allowance 0: cut ramp+flat
// per level, entry plunges (5+0)/10 + (5+3)/10, retracts
// (8+11)/50. Horizontals are pinned per test (sequence terms).
function contourTerm(perim: number): number {
  const len = perim + 2 * Math.PI * 3.175;
  return (2 * (Math.hypot(len, 3) + len)) / 30 + 1.3 + 0.38;
}

describe("filled branch prices island contours (v426filledisland)", () => {
  test("control: filled-only total unchanged (ramp_horiz decomposition)", () => {
    const runLens = [72.95, 72.95, 62.79, 62.79, 52.63, 52.63, 42.47, 42.47, 32.31, 32.31, 65.0, 44.68];
    const chord = 2 * (53.65 + 48.57 + 43.49 + 38.41 + 33.33);
    const horiz =
      5 * 10.35 + 4 * Math.hypot(2.54, 10.35) +
      Math.hypot(30.79, 1.05) + Math.hypot(2.54, 2.54);
    const expected =
      (2 * (runLens.reduce((s, len) => s + Math.hypot(len, 3) + len, 0) + chord)) / 30 +
      12 * 1.3 + 12 * 0.38 +
      (2 * horiz) / 50 +
      Math.hypot(38.41, 6.76) / 50;
    expect(estPocket(layer(FILLED), tool, st)).toBeCloseTo(expected, 6);
  });

  test("filled + 1 island: contour priced per level after the runs", () => {
    const filledOnly = estPocket(layer(FILLED), tool, st);
    const got = estPocket(
      layer({ ...FILLED, island_count: 1, islands: [ISL1] }), tool, st,
    );
    // Horizontals: per level last-run-end -> contour start;
    // inter-level contour start -> first run start replaces
    // last-run-end -> first run start.
    const horiz =
      (2 * Math.hypot(23.175 - 18.415, 18.415 - 14)) / 50 +
      (Math.hypot(56.825 - 23.175, 25.175 - 14) - Math.hypot(38.41, 6.76)) / 50;
    expect(got).toBeCloseTo(filledOnly + contourTerm(ISL1.perim_mm) + horiz, 6);
  });

  test("filled + 2 islands: both contours, chained horizontals", () => {
    const filledOnly = estPocket(layer(FILLED), tool, st);
    const got = estPocket(
      layer({ ...FILLED, island_count: 2, islands: [ISL1, ISL2] }), tool, st,
    );
    const horiz =
      (2 * (Math.hypot(23.175 - 18.415, 18.415 - 14) + Math.hypot(55.175 - 23.175, 30 - 14))) / 50 +
      (Math.hypot(56.825 - 55.175, 25.175 - 30) - Math.hypot(38.41, 6.76)) / 50;
    expect(got).toBeCloseTo(
      filledOnly + contourTerm(ISL1.perim_mm) + contourTerm(ISL2.perim_mm) + horiz, 6,
    );
  });

  test("allowance widens the contour (toolR + allowance offset)", () => {
    // wallOff 3.675: last ring end [18.915, 18.915], first run
    // start [56.325, 25.175], contour start [23.675, 14],
    // contourLen = perim + 2*pi*3.675.
    const filledOnly = estPocket(layer(FILLED), tool, st, null, 0.5);
    const got = estPocket(
      layer({ ...FILLED, island_count: 1, islands: [ISL1] }), tool, st, null, 0.5,
    );
    const len = ISL1.perim_mm + 2 * Math.PI * 3.675;
    const term = (2 * (Math.hypot(len, 3) + len)) / 30 + 1.3 + 0.38;
    const horiz =
      (2 * Math.hypot(23.675 - 18.915, 18.915 - 14)) / 50 +
      (Math.hypot(56.325 - 23.675, 25.175 - 14) - Math.hypot(56.325 - 18.915, 25.175 - 18.915)) / 50;
    expect(got).toBeCloseTo(filledOnly + term + horiz, 6);
  });

  test("control: island_count without matching records prices as today", () => {
    const filledOnly = estPocket(layer(FILLED), tool, st);
    // Count but no records (stored layer predating the field):
    // never invented.
    expect(estPocket(layer({ ...FILLED, island_count: 1 }), tool, st))
      .toBeCloseTo(filledOnly, 9);
    // Records short of the count: fail safe to today, the
    // island branch's guard form.
    expect(estPocket(layer({ ...FILLED, island_count: 2, islands: [ISL1] }), tool, st))
      .toBeCloseTo(filledOnly, 9);
  });
});
