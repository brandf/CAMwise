// v426filledapproach (d1880clip §0 residual): the filled
// branch charges the nominal APPROACH_MM=10 mm once
// (0.200 s) and E3 nets it against the true inter-op jump —
// but E3's entry anchor for a filled pocket is the ring-0
// start (fresh loop_rings form) or the bbox centroid
// (stored form), not the first clipped run the generator
// rapids to. Census Dec 16, 2026 on ee78b4c0 (probe
// ~/workspace/tmp-scratch/v426filledapproach/):
// - Five stored bench jobs re-planned (replanJob, prefs
//   cfg): only two notch layers exist — kookabus D18.80
//   (single-loop, the estPocketFilled dispatch form,
//   EM9.53, 1981.3 s) and D0.60 (11 loops, never reaches
//   estPocketFilled). No other filled layer in the corpus.
// - D18.80 flown (buildPocket, rect-divider outline,
//   EM9.53): first rapid to (155.763, 97.878), last feed
//   ends (74.198, 74.198), duration excl. approach
//   1981.109 s vs est 1980.682 (nominal 0.200 inside).
//   True approach from the previous op 281.587 mm
//   (d1880clip §0) vs nominal 10 mm: the 5.432 s residual
//   is E3's to price, and E3 prices it from the anchor.
// - Anchor error today: fresh form entry/exit both the BL
//   inset corner (32.29, 32.29) — entry error 141.619 mm,
//   exit error 59.262 mm. Stored form (no loop_rings)
//   centroid (94.025, 77.275) — entry error 65.086 mm,
//   exit error 20.064 mm; the stored form carries no
//   outline start, so its run order is unprovable and it
//   keeps the centroid (filed residual).
// - The interval model's run sequence already flies in
//   generator order (wrap run last, seqrotation for
//   non-BL corners): seq[0].first_start is the flown
//   entry and the last ring's last_end (or last island
//   contour start) the flown exit, when the outline
//   start corner is known. M2 prices those points in
//   entryExit; unprovable forms (absent/non-corner/CW
//   start, multi-loop, hostile records) keep today's
//   anchor and the nominal approach accounting.
//
// Run: bun test lib/pipeline/filled_approach_entry.test.ts
import { describe, test, expect } from "bun:test";
import {
  entryExit,
  makeEndmill,
  pricedTravelSeconds,
  toolplanSettings,
  type AssignedEntry,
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
const tool = makeEndmill(9.525, st); // EM9.53

const NOTCHES = [
  { bbox_mm: [100.025, 91.525, 160.525, 93.125], mouth_mm: 1.6, orig_mm: 122.6, width_mm: 1.6 },
  { bbox_mm: [27.525, 91.525, 88.025, 93.125], mouth_mm: 1.6, orig_mm: 122.6, width_mm: 1.6 },
];
const BBOX: [number, number, number, number] = [27.525, 27.525, 160.525, 127.025];

function filledEntry(est: Record<string, unknown>): AssignedEntry {
  return {
    layer: "P01_P01__POCKET_D18.80",
    operation: "pocket",
    kind: "endmill",
    tool,
    tool_id: tool.id,
    seconds: 1981.3,
    allowance_mm: 0,
    overcut_mm_per_side: 0,
    depends_on_entry: null,
    _L: {
      layer: "P01_P01__POCKET_D18.80",
      part: "P01_P01",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 18.8,
      est: est as PlanInputLayer["est"],
    },
  } as AssignedEntry;
}

function freshEst(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    area_mm2: 13032.435,
    bbox_mm: BBOX,
    depth_mm: 18.8,
    loop_count: 1,
    min_width_mm: 99.5,
    notches: NOTCHES,
    perimeter_mm: 705.283,
    shrink: 8,
    winding_ccw: true,
    loop_rings: [{
      perim_mm: 705.283,
      shrink: 8,
      notches: NOTCHES,
      collapse_mm: 49.75,
      bbox_mm: BBOX,
      start_mm: [27.525, 27.525],
      offset_mm: [-1, -1],
    }],
    ...extra,
  };
}

describe("filled pocket approach: E3 anchor = flown first/last run (v426filledapproach)", () => {
  test("D18.80 fresh form: entry first clipped run, exit innermost ring end", () => {
    const ee = entryExit(filledEntry(freshEst()));
    expect(ee).not.toBeNull();
    // Flown (buildPocket): entry (155.763, 97.878),
    // exit (74.198, 74.198). Base anchor: both (32.29, 32.29).
    expect(ee!.entry[0]).toBeCloseTo(155.7625, 3);
    expect(ee!.entry[1]).toBeCloseTo(97.8775, 3);
    expect(ee!.exit[0]).toBeCloseTo(74.1975, 3);
    expect(ee!.exit[1]).toBeCloseTo(74.1975, 3);
  });

  test("approach decomposition: nominal + E3 net = true 281.587 mm jump", () => {
    // Previous op ends 281.587 mm west of the flown entry
    // (the d1880clip §0 true approach). Priced travel nets
    // one nominal approach per entry; adding the two
    // in-est nominals back must price the jump exactly.
    const prev = {
      layer: "PREV",
      operation: "pocket",
      kind: "endmill",
      tool,
      tool_id: tool.id,
      seconds: 10,
      allowance_mm: 0,
      overcut_mm_per_side: 0,
      depends_on_entry: null,
      _L: {
        layer: "PREV",
        operation: "pocket",
        start_depth: 0,
        cut_depth: 3,
        est: { bbox_mm: [155.7625 - 281.587 - 10, 87.8775, 155.7625 - 281.587 + 10, 107.8775] },
      },
    } as unknown as AssignedEntry;
    const t = pricedTravelSeconds([prev, filledEntry(freshEst())]);
    expect(t.travelMm).toBeCloseTo(281.587, 3);
    expect(t.firstApproachCount).toBe(2);
    expect(t.travelPricedS + 2 * 0.2).toBeCloseTo(281.587 / 50, 6);
  });

  test("cross-shift: next jump prices from the filled exit, not the anchor", () => {
    const next = {
      layer: "NEXT",
      operation: "pocket",
      kind: "endmill",
      tool,
      tool_id: tool.id,
      seconds: 10,
      allowance_mm: 0,
      overcut_mm_per_side: 0,
      depends_on_entry: null,
      _L: {
        layer: "NEXT",
        operation: "pocket",
        start_depth: 0,
        cut_depth: 3,
        est: { bbox_mm: [164.1975, 64.1975, 184.1975, 84.1975] },
      },
    } as unknown as AssignedEntry;
    // Next centroid (174.1975, 74.1975) is exactly 100 mm
    // east of the flown filled exit (74.1975, 74.1975).
    const t = pricedTravelSeconds([filledEntry(freshEst()), next]);
    expect(t.travelMm).toBeCloseTo(100, 3);
  });

  test("unprovable forms keep today's anchor (nominal residual filed)", () => {
    // Stored form: no loop_rings / start record — centroid.
    const stored = entryExit(filledEntry({
      area_mm2: 13032.435, bbox_mm: BBOX, depth_mm: 18.8,
      loop_count: 1, min_width_mm: 99.5, notches: NOTCHES,
      perimeter_mm: 705.283, shrink: 8,
    }));
    expect(stored!.entry).toEqual([94.025, 77.275]);
    expect(stored!.exit).toEqual([94.025, 77.275]);
    // Non-corner start: run order unprovable — ring anchor.
    const mid = entryExit(filledEntry(freshEst({
      loop_rings: [{
        perim_mm: 705.283, shrink: 8, notches: NOTCHES,
        collapse_mm: 49.75, bbox_mm: BBOX,
        start_mm: [94.025, 27.525], offset_mm: [0, -1],
      }],
    })));
    expect(mid!.entry[0]).toBeCloseTo(94.025, 3);
    expect(mid!.entry[1]).toBeCloseTo(32.29, 2);
    // Clockwise winding: rotation unmodelled — ring anchor.
    const cw = entryExit(filledEntry(freshEst({ winding_ccw: false })));
    expect(cw!.entry[0]).toBeCloseTo(32.29, 2);
    expect(cw!.entry[1]).toBeCloseTo(32.29, 2);
    // Multi-loop filled (D0.60 form): never estPocketFilled.
    const multi = entryExit(filledEntry(freshEst({ loop_count: 11 })));
    expect(multi!.entry[0]).toBeCloseTo(32.29, 2);
    expect(multi!.entry[1]).toBeCloseTo(32.29, 2);
  });

  test("hostile records: finite fallback, never invented entry", () => {
    for (const est of [
      freshEst({ notches: [{ bbox_mm: [NaN, 0, 1, 1], mouth_mm: 1.6, orig_mm: 122.6, width_mm: 1.6 }] }),
      freshEst({ bbox_mm: [0, 0, 1e9, 1e9] }),
      freshEst({ shrink: NaN }),
      freshEst({
        loop_rings: [{
          perim_mm: 705.283, shrink: 8, notches: NOTCHES,
          collapse_mm: 49.75, bbox_mm: BBOX,
          start_mm: [1e9, 1e9], offset_mm: [-1, -1],
        }],
      }),
    ]) {
      const ee = entryExit(filledEntry(est));
      if (ee !== null) {
        expect(Number.isFinite(ee.entry[0])).toBe(true);
        expect(Number.isFinite(ee.entry[1])).toBe(true);
        expect(Number.isFinite(ee.exit[0])).toBe(true);
        expect(Number.isFinite(ee.exit[1])).toBe(true);
        expect(Math.abs(ee.entry[0])).toBeLessThan(1e6);
        expect(Math.abs(ee.exit[0])).toBeLessThan(1e6);
      }
    }
  });
});
