// v426filledislandclip (filledisland §4.1): filled rings'
// own island clipping unmodelled. pocketRings clips every
// ring against islands (dist >= wallOff - 0.01; runs
// shorten/split, extra entries), then the filled branch
// clips the surviving runs against ledges. estPocketFilled
// clips only against ledges (band model) and prices island
// contours (v426filledisland) — so a filled+island layer
// over-prices the ring length the island removes, partly
// offset by the extra run entries/chords it also misses.
//
// Census Dec 10, 2026: no filled+island layer in the five
// bench stored jobs (kookabus 2 notch layers, 0 island
// layers; stored manifests 39 est layers with notch/island
// fields, 4 filled, 0 island, 0 both) — zero production
// delta today; the synth below is the instance.
//
// Synth (generator primitives, probe in battery log): 60x40
// pocket, 2x4 slot in the top edge (filled ledge
// [29,36,31,40]), depth 6, EM6.35 (feed 30, plunge 10,
// stepdown 3, stepover 2.54, gap 5, allowance 0). Flown
// totals price buildPocket moves (rapid 50, vertical feed
// at plunge, other feed 3D at feed): filled-only 117.705 s;
// + dia-12 island c(14,14) 127.468; + dia-20 c(30,20)
// 121.565; + rect island [20,12,40,28] 118.181; + dia-14
// c(10,10) 127.292. Base est: 136.069 / 146.058 / 149.648 /
// 150.870 / 147.153 — the island delta over-states flown
// by +0.23 / +9.72 / +14.33 / +1.50 s (centre islands clip
// most of every ring; the contour term alone cannot see
// it). The combo est must land near flown, not merely
// delta-correct against the band model's filled-only total
// (which itself over-prices this slot's backward-flat chord
// — the interval model prices that chord from its actual
// endpoints, ledge-safe or not, as the generator decides).
//
// Run: bun test lib/pipeline/filled_island_clip.test.ts (pure).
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

const FILLED: PlanInputLayer["est"] = {
  area_mm2: 2392, perimeter_mm: 208, min_width_mm: 40, depth_mm: 6,
  bbox_mm: [0, 0, 60, 40], shrink: 8, loop_count: 1,
  notches: [{ width_mm: 2, mouth_mm: 2, orig_mm: 10, bbox_mm: [29, 36, 31, 40] }],
};

function layer(est: PlanInputLayer["est"]): PlanInputLayer {
  return { layer: "X", part: "P", operation: "pocket", start_depth: 0, cut_depth: 6, est };
}
function withIsland(perim: number, bbox: [number, number, number, number],
  start: [number, number]) {
  return layer({
    ...FILLED, island_count: 1,
    islands: [{ perim_mm: perim, bbox_mm: bbox, start_mm: start, outward_mm: [1, 0] }],
  });
}

describe("filled rings clip against islands (v426filledislandclip)", () => {
  test("dia-12 island c(14,14): est near flown 127.468", () => {
    const got = estPocket(withIsland(12 * Math.PI, [8, 8, 20, 20], [20, 14]), tool, st);
    expect(Math.abs(got - 127.468)).toBeLessThan(2.0);
  });
  test("dia-20 centre island: est near flown 121.565 (rings mostly clipped)", () => {
    const got = estPocket(withIsland(20 * Math.PI, [20, 10, 40, 30], [40, 20]), tool, st);
    expect(Math.abs(got - 121.565)).toBeLessThan(2.0);
  });
  test("rect centre island: est near flown 118.181", () => {
    const got = estPocket(withIsland(72, [20, 12, 40, 28], [40, 20]), tool, st);
    expect(Math.abs(got - 118.181)).toBeLessThan(2.0);
  });
  test("dia-14 island c(10,10): est near flown 127.292", () => {
    const got = estPocket(withIsland(14 * Math.PI, [3, 3, 17, 17], [17, 10]), tool, st);
    expect(Math.abs(got - 127.292)).toBeLessThan(2.0);
  });
  test("control: invalid island records price filled-only, byte-identical", () => {
    const filledOnly = estPocket(layer(FILLED), tool, st);
    // Count without records / records short of count / bogus
    // outward: never invented (the contour guard form).
    expect(estPocket(layer({ ...FILLED, island_count: 1 }), tool, st))
      .toBe(filledOnly);
    expect(estPocket(layer({
      ...FILLED, island_count: 2,
      islands: [{ perim_mm: 12 * Math.PI, bbox_mm: [8, 8, 20, 20], start_mm: [20, 14], outward_mm: [1, 0] }],
    }), tool, st)).toBe(filledOnly);
    expect(estPocket(layer({
      ...FILLED, island_count: 1,
      islands: [{ perim_mm: 12 * Math.PI, bbox_mm: [8, 8, 20, 20], start_mm: [20, 14], outward_mm: [0, 0] }],
    }), tool, st)).toBe(filledOnly);
    // Degenerate bbox cannot clip or contour: fail safe.
    expect(estPocket(withIsland(10, [10, 10, 10, 20], [10, 15]), tool, st))
      .toBe(filledOnly);
  });
  test("hostile: island covering the pocket / inconsistent perim stay finite", () => {
    // Every ring clips away: only the contour prices.
    const covered = estPocket(withIsland(200, [0, 0, 60, 40], [60, 20]), tool, st);
    expect(Number.isFinite(covered)).toBe(true);
    expect(covered).toBeGreaterThan(0);
    expect(covered).toBeLessThan(estPocket(layer(FILLED), tool, st));
    // Perim inconsistent with bbox: corner radius clamps to
    // [0, min(W,H)/2]; no NaN either way.
    for (const perim of [0.001, 10000]) {
      const got = estPocket(withIsland(perim, [8, 8, 20, 20], [20, 14]), tool, st);
      expect(Number.isFinite(got)).toBe(true);
      expect(got).toBeGreaterThan(0);
    }
  });
});
