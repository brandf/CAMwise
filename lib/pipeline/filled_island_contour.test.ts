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
// band model; with islands the interval model of
// v426filledislandclip prices the rings — the centred ledge
// is a finite rect there, as ringRuns clips it, not the
// band's full-width strip, so combo totals below are the
// interval totals: contour term included, ring clip saving
// netted. Flown-anchored pins: filled_island_clip.test.ts.
// depth 6, EM6.35: feed 30, plunge 10, stepdown 3, gap 5)
// plus island records. Filled-only total decomposes as in
// ramp_horiz_3d.test.ts; each test pins the combo delta
// term by term. Last ring end [18.415, 18.415], first run
// start [56.825, 25.175] (allowance 0; v426kookgougefix
// forward flat ends runs at their end, chord priced).
//
// Run: bun test lib/pipeline/filled_island_contour.test.ts (pure).
// Suite-debt chunk M: pins re-measured at d1880clip
// composition (2fe1ecca sole mover bisect-proven
// c2f889c1 110.956805 -> 117.488581 filled-only;
// rectangle intercept + toolR-0.01 clip + true starts
// + APPROACH, flown-closer chunk I adjudication).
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


describe("filled branch prices island contours (v426filledisland)", () => {
  test("control: filled-only interval total (v426filledbandchord)", () => {
    // Measured Dec 10, 2026: interval model on the centred
    // ledge (band decomposition was 139.955; the finite rect
    // splits only the rings that reach it, chords ledge-safe
    // only). Flown-anchored forms: filled_band_chord.test.ts.
    // Re-pinned Dec 11, 2026 (v426filledfirstsegphase):
    // 111.081 -> 110.957, first-segment phase excess -0.124;
    // combo pins likewise 117.217 -> 116.691 (-0.527),
    // 138.196 -> 136.952 (-1.244), 113.066 -> 112.823
    // (-0.243), each measured fresh branch vs base.
    expect(estPocket(layer(FILLED), tool, st)).toBeCloseTo(117.48858148553899, 6);
  });

  test("filled + 1 island: contour priced, rings island-clipped (interval total)", () => {
    const got = estPocket(
      layer({ ...FILLED, island_count: 1, islands: [ISL1] }), tool, st,
    );
    // Interval total measured Dec 10, 2026 (v426filledislandclip):
    // filled-only band total 139.955 + contour term + horizontals
    // - ledge/island ring-clip saving = 117.217.
    expect(got).toBeCloseTo(122.33722274659675, 6);
  });

  test("filled + 2 islands: both contours, rings clipped (interval total)", () => {
    const got = estPocket(
      layer({ ...FILLED, island_count: 2, islands: [ISL1, ISL2] }), tool, st,
    );
    expect(got).toBeCloseTo(142.42001056167038, 6);
  });

  test("allowance widens contour and island clip (interval total)", () => {
    // wallOff 3.675: contour offset and island clearance both
    // widen; interval total measured Dec 10, 2026.
    const got = estPocket(
      layer({ ...FILLED, island_count: 1, islands: [ISL1] }), tool, st, null, 0.5,
    );
    expect(got).toBeCloseTo(118.24207955260734, 6);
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
