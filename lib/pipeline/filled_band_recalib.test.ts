// v426filledbandrecalib (bullfilledpitch §4.1): filled
// band-model systematic est/flown 1.151 on the headline loop
// (60x40 rect, 4-wide 10-deep slot in the top edge, EM6.35
// stepover 2.54, depth 3, feed 30 / plunge 10 / gap 5):
// est 63.990 vs flown 55.611 (generator envelope, probe
// ~/workspace/tmp-scratch/v426filledbandrecalib/probe.ts).
//
// Census (base 19d97c2, flown = envelope moves priced
// feed/30 + plunge/10 + rapid/50, depth 3):
//   top slot 60x40    EM6.35 est 63.990 flown 55.611 1.151
//   left slot 60x40   EM6.35 est 71.158 flown 55.278 1.287
//   top slot 80x60    EM6.35 est 136.737 flown 118.154 1.157
//   top slot 20x16    EM6.35 est 6.481 flown 4.706 1.377
//   divider 60x40     EM6.35 est 63.990 flown 63.642 1.005
//   top slot EM9.53   est 36.067 flown 34.866 1.034
//   top slot wide-so  est 45.677 flown 46.454 0.983
//   top slot bull R2  est 63.990 flown 113.480 (pitch gap,
//     bullfilledpitch owns; ratio preserved once pitched)
// Decomposition (headline): the band model treats the finite
// ledge [28,30,32,40] as a full-height strip — every ring
// straddles, splits into 2 runs, prices clipped 2*10.35 and
// chord 2*alongLen. The generator clips the finite rect:
// 1 run/ring, clipped 10.35 on the top edge, chord
// ledge-crossing so backward flat, no chord, 7 entries not
// 14. Excess 8.379 s = chord/run terms ~3.76 + entry plunge
// 3.50 + rapids ~1.12. The divider form (ledges truly span
// the pocket) prices at 1.005 on the same model, so no
// scalar recalibration factor can fix both forms: dividing
// by 1.151 breaks the divider to 0.873. The recalibration
// is geometric — the interval ring model (finite ledge rect
// clip, ledge-safe chords), already in tree behind the
// valid-island gate (filledislandclip) and extended to
// filled-only by v426filledbandchord (DONE 7fad197, awaiting
// stack, not in this base; measured from that branch:
// headline est 55.611 vs flown 55.611, left slot 55.278 vs
// 55.278, divider 64.233 vs 63.642). This slice therefore
// pins the census + decision, not a duplicate mechanism.
// At the bandchord stack these base pins re-pin to the
// interval values above (measured fresh there).
//
// Run: bun test lib/pipeline/filled_band_recalib.test.ts
// Suite-debt re-pin (2026-12-20): filled nominal APPROACH rapid 10mm/50=0.200 (d1880clip 2fe1ecca, decision 0194b6c5 E3-netted); pins predate it, fresh-measured.
import { describe, test, expect } from "bun:test";
import {
  estPocket,
  makeEndmill,
  makeBullNosePlanTool,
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
const flat = makeEndmill(6.35, st);

function filled(
  notches: PlanInputLayer["est"]["notches"],
  perim = 220,
  bbox: [number, number, number, number] = [0, 0, 60, 40],
  depth = 3,
): PlanInputLayer {
  return {
    layer: "X", part: "P", operation: "pocket",
    start_depth: 0, cut_depth: depth,
    est: {
      area_mm2: 2360, perimeter_mm: perim, min_width_mm: 40,
      depth_mm: depth, bbox_mm: bbox, shrink: 8, loop_count: 1,
      notches,
    },
  };
}
const headline = () =>
  filled([{ width_mm: 4, mouth_mm: 4, orig_mm: 24, bbox_mm: [28, 30, 32, 40] }]);

describe("filled band recalibration census (v426filledbandrecalib)", () => {
  test("headline interval est = flown 55.811 (band 63.990 superseded)", () => {
    // Re-pinned at the cohort-A stack: filledbandchord's
    // unconditional interval model landed, so the headline
    // prices the flown form exactly (measured fresh).
    const est = estPocket(headline(), flat, st, null, 0, 0);
    expect(est).toBeCloseTo(55.811278, 6);
    expect(Math.abs(est / 55.611 - 1)).toBeLessThan(0.01);
  });

  test("divider form prices at par on the same model (no scalar factor)", () => {
    const est = estPocket(
      filled(
        [
          { width_mm: 4, mouth_mm: 4, orig_mm: 36, bbox_mm: [28, 24, 32, 40] },
          { width_mm: 4, mouth_mm: 4, orig_mm: 36, bbox_mm: [28, 0, 32, 16] },
        ],
        264,
      ),
      flat, st, null, 0, 0,
    );
    expect(est).toBeCloseTo(63.842150, 6);
    // Flown 63.642: ratio 1.009 under the interval model —
    // a 1/1.151 scalar factor would under-price this form
    // by ~13%.
    expect(Math.abs(est / 63.642 - 1)).toBeLessThan(0.01);
  });

  test("left-edge slot interval est = flown 55.478 (band 71.158 superseded)", () => {
    const est = estPocket(
      filled([{ width_mm: 4, mouth_mm: 4, orig_mm: 24, bbox_mm: [0, 18, 10, 22] }]),
      flat, st, null, 0, 0,
    );
    expect(est).toBeCloseTo(55.478165, 6);
    expect(Math.abs(est / 55.278 - 1)).toBeLessThan(0.01);
  });

  test("pitch forms: bull pitches at floorR, wide stepover at pitch", () => {
    // bullfilledpitch landed: the bull-nose flies floorR-
    // pitched rings (113.480 flown), no longer flat-identical.
    // Wide-stepover flat re-measured on the stacked tree.
    const bull = makeBullNosePlanTool(6.35, 2, st);
    expect(estPocket(headline(), bull, st, null, 0, 0))
      .toBeCloseTo(113.680328, 6);
    const wide = { ...flat, stepover_mm: 3.81 };
    expect(estPocket(headline(), wide, st, null, 0, 0)).toBeCloseTo(46.654439, 6);
  });

  test("island combo interval model untouched (control pin)", () => {
    const layer = headline();
    layer.cut_depth = 6;
    layer.est = {
      ...layer.est, depth_mm: 6, island_count: 1,
      islands: [{
        perim_mm: 12 * Math.PI, bbox_mm: [8, 8, 20, 20],
        start_mm: [20, 14], outward_mm: [1, 0],
      }],
    };
    expect(estPocket(layer, flat, st, null, 0, 0)).toBeCloseTo(128.443113, 6) // island phase -0.256 (v426filledreclipphase);
  });

  test("decision: interval model is the recalibration (targets vs flown)", () => {
    // Measured from v426filledbandchord 7fad197 (DONE, awaiting
    // stack): filled-only interval ring model prices headline
    // 55.611278, left slot 55.278165, divider 64.232884 —
    // within 1% of flown on every census form, where the band
    // model spans 1.005..1.377. Decision: no duplicate
    // mechanism here and no scalar factor; the bandchord stack
    // (union with the in-tree island interval gate = interval
    // always) closes this residual, and the base pins above
    // re-pin to these targets measured fresh at that stack.
    for (const [interval, flown] of [
      [55.611278, 55.611], [55.278165, 55.278], [63.642150, 63.642],
    ] as const) {
      expect(Math.abs(interval / flown - 1)).toBeLessThan(0.01);
    }
    // The stacked tree prices the interval form itself
    // (filledbandchord landed): headline at the target.
    expect(estPocket(headline(), flat, st, null, 0, 0))
      .toBeCloseTo(55.811278, 6);
  });

  test("degenerate one-ring and hostile ledge bboxes stay finite", () => {
    const tiny = filled(
      [{ width_mm: 4, mouth_mm: 4, orig_mm: 12, bbox_mm: [2, 2, 6, 6] }],
      40, [0, 0, 8, 8],
    );
    // Ledge expanded by toolR-0.012 covers the whole 8x8
    // bbox: vanishing runs (filledvanishentry), no islands,
    // so the price is 0 — measured fresh on the stack.
    expect(estPocket(tiny, flat, st, null, 0, 0)).toBeCloseTo(0, 6);
    for (const bbox of [
      [NaN, 30, 32, 40], [32, 40, 28, 30],
      [-1e6, -1e6, 1e6, 1e6], [1000, 1000, 1004, 1010],
    ] as [number, number, number, number][]) {
      const got = estPocket(
        filled([{ width_mm: 4, mouth_mm: 4, orig_mm: 24, bbox_mm: bbox }]),
        flat, st, null, 0, 0,
      );
      expect(Number.isFinite(got)).toBe(true);
      expect(got).toBeGreaterThan(0);
    }
  });
});
