// execution/sim_oracle.test.ts — V4.20 §10: the CPU interval oracle.
//
// The oracle is the reference the GPU kernel is verified against:
// same sweep math as the heightfield oracle, applied to
// per-column interval lists. These tests pin the oracle's own
// semantics (Tier 0 agreement with the heightfield oracle,
// two-sided Tier 1, the T-slot band + split, the
// sim_intervals_exceeded refusal).

import { describe, test, expect } from "bun:test";
import {
  prepareSim, simulateAll,
} from "./sim.ts";
import {
  prepareSimGrid, simulateAllIntervals, simulateRangeIntervals,
  createIntervalRecorder, beginIntervalSlice,
} from "./sim.ts";
import { gridColumnInterval, gridColumnTop, gridToHeights, tierSummary, createSimGrid } from "./sim_grid.ts";
import type { SimGrid } from "./sim_grid.ts";
import { SimIntervalsExceededError } from "./sim_grid.ts";
import {
  makeFlatEndmill, makeBallNose, makeTSlot, toolCrossSection, isReentrant, tierRequirement,
} from "../model/index.ts";
import type { ToolpathsIn, FlatMove, FlatToolpaths } from "./moves.ts";

/** A synthetic job JSON (20×20×10 stock, one plan, flat tools +
 * a T-slot) — enough for prepareSim, which needs the toolpaths
 * section, the chosen plan's tools, and the stock. */
function syntheticJob(operations: ToolpathsIn["operations"]): Record<string, unknown> {
  const moves = operations.reduce((n, op) => n + op.moves.length, 0);
  return {
    parts: [{ z_top: 10 }],
    material: { thickness: 10 },
    suggested_material: { x: 20, y: 20, thickness: 10 },
    tool_plan: {
      chosen: "A",
      plans: [{
        id: "A",
        tools: [
          { id: "EM3.00", kind: "endmill", dia_mm: 3 },
          { id: "EM6.35", kind: "endmill", dia_mm: 6.35 },
          { id: "TSLOT", kind: "t-slot", dia_mm: 6, neck_dia_mm: 3, head_dia_mm: 6, head_height_mm: 2, head_bottom_mm: 1 },
          { id: "TSLOT-SMALL", kind: "t-slot", dia_mm: 6, neck_dia_mm: 3, head_dia_mm: 6, head_height_mm: 0.5, head_bottom_mm: 0.5 },
        ],
      }],
    },
    toolpaths: {
      version: 1, plan: "A", clearance_z_mm: 15,
      operations,
      skipped: [],
      stats: { operations: operations.length, moves, rapid: 0, feed: moves, arc: 0 },
    },
  };
}

/** A level rectangular loop op (rapid down, feed around, rapid up).
 * A bottom-side op transits UNDER the stock (rapid Z = −5); a
 * top-side op transits above it (rapid Z = 15). */
function loopOp(
  toolId: string, z: number, rect: [number, number, number, number],
  side: "top" | "bottom" = "top",
): ToolpathsIn["operations"][number] {
  const [x0, y0, x1, y1] = rect;
  const transitZ = side === "top" ? 15 : -5;
  return {
    operation: "pocket", layer: "L1", tool_id: toolId,
    feed_mm_s: 10, plunge_mm_s: 5, spindle_rpm: 20000,
    pass: { kind: "rough", stepdown_index: null },
    side,
    moves: [
      { t: "rapid", x: x0, y: y0, z: transitZ },
      { t: "feed", x: x0, y: y0, z },
      { t: "feed", x: x1, y: y0, z },
      { t: "feed", x: x1, y: y1, z },
      { t: "feed", x: x0, y: y1, z },
      { t: "feed", x: x0, y: y0, z },
      { t: "rapid", x: x0, y: y0, z: transitZ },
    ],
  };
}

/** A level straight-line op (rapid down, feed across, rapid up). */
function lineOp(
  toolId: string, z: number, from: [number, number], to: [number, number],
  side: "top" | "bottom" = "top",
): ToolpathsIn["operations"][number] {
  const transitZ = side === "top" ? 15 : -5;
  return {
    operation: "pocket", layer: "L1", tool_id: toolId,
    feed_mm_s: 10, plunge_mm_s: 5, spindle_rpm: 20000,
    pass: { kind: "rough", stepdown_index: null },
    side,
    moves: [
      { t: "rapid", x: from[0], y: from[1], z: transitZ },
      { t: "feed", x: from[0], y: from[1], z },
      { t: "feed", x: to[0], y: to[1], z },
      { t: "rapid", x: to[0], y: to[1], z: transitZ },
    ],
  };
}

/** Grid column index of the column nearest (x, y). */
function colAt(grid: SimGrid, x: number, y: number): number {
  const i = Math.min(grid.nx - 1, Math.max(0, Math.floor((x - grid.x0) / grid.pitchMm - 0.5)));
  const j = Math.min(grid.ny - 1, Math.max(0, Math.floor((y - grid.y0) / grid.pitchMm - 0.5)));
  return j * grid.nx + i;
}

describe("V4.20 defect 1 — no phantom entries on a level re-pass", () => {
  test("a level pass re-cut at the same z records 0 entries (the f32-rounding rule)", () => {
    // The CPU phantom defect: a level pass re-cutting a column
    // already at that z compared the f64 cut (e.g. 5.3) against
    // the f32 plane (5.3000002) — strictly less, so it recorded
    // an entry whose old == new. The GPU (f32 throughout) never
    // records those, so the CPU log carried 37.8M phantoms on
    // Kookabus (slices 10–11 alone: 867,148 + 1,686,611). The fix
    // rounds the cut to f32 before comparing (applyTopCut /
    // applyBottomCut — the Slice 5 precedent). A re-pass at a z
    // that is not exactly representable in f32 (5.3: f64 5.3 <
    // f32 5.3) must record 0 entries and leave the heights
    // unchanged; a real lowering still records.
    const job = syntheticJob([lineOp("EM6.35", 5.3, [6, 10], [14, 10])]);
    const prep = prepareSim(job);
    const grid = prepareSimGrid(prep);
    const rec = createIntervalRecorder();
    // First pass: cuts the slot to 5.3 — records entries.
    beginIntervalSlice(rec, 0);
    simulateRangeIntervals(grid, prep.flat, prep.tools, 0, prep.flat.moves.length, rec);
    expect(rec.cols.length).toBeGreaterThan(0);
    const firstEntries = rec.cols.length;
    const heightsAfterFirst = gridToHeights(grid);
    expect(gridColumnTop(grid, colAt(grid, 10, 10))).toBeCloseTo(5.3, 5);
    // Second pass, same moves, same z: the columns are already
    // at 5.3 — a re-pass must record nothing (and change nothing).
    beginIntervalSlice(rec, 1);
    simulateRangeIntervals(grid, prep.flat, prep.tools, 0, prep.flat.moves.length, rec);
    expect(rec.cols.length).toBe(0);
    expect(gridToHeights(grid)).toEqual(heightsAfterFirst);
    // A real lowering still records: the same path at a lower z.
    const job2 = syntheticJob([lineOp("EM6.35", 4.7, [6, 10], [14, 10])]);
    const prep2 = prepareSim(job2);
    beginIntervalSlice(rec, 2);
    simulateRangeIntervals(grid, prep2.flat, prep2.tools, 0, prep2.flat.moves.length, rec);
    expect(rec.cols.length).toBe(firstEntries);
    expect(gridColumnTop(grid, colAt(grid, 10, 10))).toBeCloseTo(4.7, 5);
  });
});

describe("Tier 0 agreement with the heightfield oracle", () => {
  test("flat top-side job: interval oracle == heightfield oracle, bit-exact", () => {
    const job = syntheticJob([
      // A horizontal slot (the pocket) + a perimeter loop (the profile).
      lineOp("EM6.35", 5, [6, 10], [14, 10]),
      loopOp("EM6.35", 0, [5, 5, 15, 15]),
    ]);
    // The heightfield oracle (its own grid) and the interval oracle
    // (its own grid) run the same job independently.
    const prepH = prepareSim(job);
    simulateAll(prepH);
    const prepI = prepareSim(job);
    const { grid } = simulateAllIntervals(prepI);
    const heights = gridToHeights(grid);
    expect(heights.length).toBe(prepH.grid.heights.length);
    // Bit-exact: the same per-column arithmetic, the same min.
    expect(heights).toEqual(prepH.grid.heights);
    // No chunk needed Tier 1 (no bottom cuts, no re-entrant tools).
    expect(tierSummary(grid)).toEqual({ "0": 4 });
    // The slot floor reads 5, the profile reads 0, untouched reads 10.
    expect(gridColumnTop(grid, colAt(grid, 10, 10))).toBe(5);
    expect(gridColumnTop(grid, colAt(grid, 3, 3))).toBe(0);
    expect(gridColumnTop(grid, colAt(grid, 19, 19))).toBe(10);
  });
});

describe("two-sided Tier 1", () => {
  test("top pocket + bottom pocket: one interval [bottom, top] per column", () => {
    // A cross: the top slot runs horizontally (y=10), the bottom
    // slot vertically (x=10) — (10,10) is in both, (4,10) top-only,
    // (10,4) bottom-only, (4,4) neither. The FlatToolpaths is
    // hand-built (not via prepareSim): flattenToolpaths anchors
    // the first move at clearanceZ ABOVE the stock, so a
    // bottom-side op chained through it would transit through the
    // stock and be simulated as the gouge it is — the F2 generator
    // must anchor bottom ops below the stock (a separate setup
    // after the part flip); the fixture anchors them there
    // directly.
    const em = makeFlatEndmill(6.35);
    const tools = new Map([["EM6.35", em]]);
    const flat: FlatToolpaths = {
      clearanceZ: 15, totalSeconds: 0,
      timeAtMoveStart: [0, 0, 0, 0, 0, 0, 0, 0],
      operations: [
        { index: 0, operation: "pocket", layer: "L1", toolId: "EM6.35", toolDiaMm: 6.35, feedMmS: 10, startMove: 0, endMove: 3, color: "#000", side: "top" },
        { index: 1, operation: "pocket", layer: "L1", toolId: "EM6.35", toolDiaMm: 6.35, feedMmS: 10, startMove: 3, endMove: 7, color: "#000", side: "bottom" },
      ],
      moves: [
        move(0, 0, "rapid", [6, 10, 15], [6, 10, 5]),
        move(1, 0, "feed", [6, 10, 5], [14, 10, 5]),
        move(2, 0, "rapid", [14, 10, 5], [14, 10, 15]),
        move(3, 1, "rapid", [10, 2, -5], [10, 2, -5]),
        move(4, 1, "feed", [10, 2, -5], [10, 2, 2]),
        move(5, 1, "feed", [10, 2, 2], [10, 18, 2]),
        move(6, 1, "rapid", [10, 18, 2], [10, 18, -5]),
      ],
    };
    const grid = createSimGrid(
      { x_min: 0, y_min: 0, x_mm: 20, y_mm: 20, top_mm: 10, suggested_thickness_mm: null },
      0.05, 400, 400,
    );
    simulateRangeIntervals(grid, flat, tools, 0, flat.moves.length);
    // The bottom cut promotes the touched chunk to Tier 1.
    const summary = tierSummary(grid);
    expect(summary["1"]).toBeGreaterThan(0);
    expect(summary["2"]).toBeUndefined();
    // A column in both slots: [2, 5].
    expect(gridColumnInterval(grid, colAt(grid, 10, 10), 0)).toEqual([2, 5]);
    // Top slot only: [0, 5].
    expect(gridColumnInterval(grid, colAt(grid, 4, 10), 0)).toEqual([0, 5]);
    // Bottom slot only: [2, 10].
    expect(gridColumnInterval(grid, colAt(grid, 10, 4), 0)).toEqual([2, 10]);
    // Untouched: [0, 10].
    expect(gridColumnInterval(grid, colAt(grid, 4, 4), 0)).toEqual([0, 10]);
    // The top read is unaffected by the bottom cut.
    expect(gridColumnTop(grid, colAt(grid, 10, 10))).toBe(5);
    expect(gridColumnTop(grid, colAt(grid, 4, 10))).toBe(5);
    expect(gridColumnTop(grid, colAt(grid, 4, 4))).toBe(10);
  });
});

/** One FlatMove with explicit start/end (no chaining). */
function move(
  index: number, opIndex: number, t: "rapid" | "feed",
  start: [number, number, number], end: [number, number, number],
): FlatMove {
  return {
    index, opIndex, t,
    start: { x: start[0], y: start[1], z: start[2] },
    end: { x: end[0], y: end[1], z: end[2] },
    center: null, radius: null, cw: null, sweep: null,
    lengthMm: Math.hypot(end[0] - start[0], end[1] - start[1], end[2] - start[2]),
    durationS: 0, helical: false,
  };
}

describe("T-slot Tier 2+", () => {
  test("neck slot + T-slot: channel + roof, two intervals in the head annulus", () => {
    const job = syntheticJob([
      // The neck slot first (flat 3 mm endmill at tip Z=5).
      lineOp("EM3.00", 5, [2, 10], [18, 10]),
      // The T-slot head (neck 3, head 6, headBottom 1, headHeight 2)
      // at tip Z=5: band [6, 8] wherever the head reaches.
      lineOp("TSLOT", 5, [2, 10], [18, 10]),
    ]);
    const prep = prepareSim(job);
    const { grid } = simulateAllIntervals(prep);
    expect(tierSummary(grid)["2"]).toBeGreaterThan(0);
    // Centreline (r=0): the flat slot cut [5,10] -> [0,5]; the band
    // [6,8] does not intersect it.
    expect(gridColumnInterval(grid, colAt(grid, 10, 10), 0)).toEqual([0, 5]);
    expect(gridColumnInterval(grid, colAt(grid, 10, 10), 1)).toEqual([10, 0]);
    // Head annulus (r=2, inside the 3 mm head, outside the 1.5 mm
    // neck): the band [6,8] splits [0,10] into [0,6] + [8,10] —
    // the channel + the roof.
    expect(gridColumnInterval(grid, colAt(grid, 10, 12), 0)).toEqual([0, 6]);
    expect(gridColumnInterval(grid, colAt(grid, 10, 12), 1)).toEqual([8, 10]);
    expect(gridColumnTop(grid, colAt(grid, 10, 12))).toBe(10);
    // Outside the head (r=4): untouched.
    expect(gridColumnInterval(grid, colAt(grid, 10, 14), 0)).toEqual([0, 10]);
  });

  test("nine intervals in one column refuses with sim_intervals_exceeded", () => {
    // Eight narrow bands (headHeight 0.5) at successive tip Z, each
    // splitting a distinct live interval — the 8th needs a 9th slot.
    const ops = [];
    for (let k = 0; k < 8; k++) {
      ops.push(lineOp("TSLOT-SMALL", k, [2, 10], [18, 10]));
    }
    const job = syntheticJob(ops);
    const prep = prepareSim(job);
    const grid = prepareSimGrid(prep);
    expect(() => simulateAllIntervals(prep, grid)).toThrow(SimIntervalsExceededError);
    try {
      simulateAllIntervals(prep, prepareSimGrid(prep));
      expect.unreachable();
    } catch (e) {
      expect((e as SimIntervalsExceededError).code).toBe("sim_intervals_exceeded");
      expect((e as SimIntervalsExceededError).needed).toBe(9);
    }
  });
});

describe("tool cross-section + tier requirement", () => {
  test("T-slot polygon is the neck + head outline", () => {
    const t = makeTSlot(3, 6, 2, 1);
    expect(isReentrant(t)).toBe(true);
    expect(tierRequirement(t)).toBe(2);
    expect(toolCrossSection(t)).toEqual([
      { r: 0, z: 0 },
      { r: 1.5, z: 0 },
      { r: 1.5, z: 1 },
      { r: 3, z: 1 },
      { r: 3, z: 3 },
      { r: 0, z: 3 },
    ]);
    expect(t.radiusAt(0.5)).toBe(1.5);
    expect(t.radiusAt(2)).toBe(3);
    expect(t.radiusAt(5)).toBe(1.5); // the shank above the head
    expect(() => t.heightAt(1)).toThrow(/not a function of radius/);
  });

  test("flat tools need Tier 0; the analytic kinds' cross-section lower boundary is heightAt", () => {
    const flat = makeFlatEndmill(6.35);
    expect(isReentrant(flat)).toBe(false);
    expect(tierRequirement(flat)).toBe(0);
    const nose = makeBallNose(6.35);
    const cs = toolCrossSection(nose);
    // The lower boundary (the sampled envelope) matches heightAt.
    for (const pt of cs) {
      if (pt.z === 0 || pt.r === 0) continue;
      // Only the envelope samples (not the closing top edge) sit on
      // the curve: a point with z < max height and r > 0.
      if (pt.z < nose.radiusMm) {
        expect(Math.abs(pt.z - nose.heightAt(pt.r))).toBeLessThan(1e-9);
      }
    }
  });
});
