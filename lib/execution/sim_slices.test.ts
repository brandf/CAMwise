// execution/sim_slices.test.ts — V4.20 §9.4: the slice manager
// (slice loop, steppable execution, delta-entry gathering) + §9.1
// (tool table, backend label).

import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { prepareSim, simulateAllIntervals } from "./sim.ts";
import { gridToHeights, tierSummary } from "./sim_grid.ts";
import { runPrepass } from "./sim_prepass.ts";
import {
  createSliceManager, runAllSlices, stepSlice, toolTableForCompute,
  recorderMarksBytes,
} from "./sim_slices.ts";
import { backendLabelForAdapter } from "./compute.ts";
import { makeBallNose, makeFlatEndmill, makeTSlot } from "../model/index.ts";
import type { ToolpathsIn } from "./moves.ts";

/** The r3 evidence job (SmallContainer). Read-only. */
const R3_JOB = "/home/hatch/workspace/v310r3-home/jobs/20261127-141856-real-container/job.json";

/** A synthetic job JSON (20×20×10 stock, one plan, flat tools +
 * a T-slot) — enough for prepareSim. The manager mechanics tests
 * run on this (milliseconds); only the bit-exact test runs the
 * r3 job (the CPU oracle takes ~12 s on it, the manager ~20 s
 * with the recorder — both need the long timeout). */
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

/** The synthetic T-slot job (neck slot + T-slot + a bottom slot),
 * run with a tiny slice target so it splits into many slices.
 * NOTE: the bottom op is chained through flattenToolpaths, so
 * its transit from the previous op's end (above the stock) to
 * below the stock gouges the columns it crosses (the sim simulates
 * the gouge — see sim.ts) — the mechanics tests below do not
 * assert on those columns, so the fixture stands. */
function syntheticPrepass() {
  const prep = prepareSim(syntheticJob([
    lineOp("EM3.00", 5, [2, 10], [18, 10]),
    lineOp("TSLOT", 5, [2, 10], [18, 10]),
    lineOp("EM6.35", 2, [10, 2], [10, 18], "bottom"),
  ]));
  return { prep, pp: runPrepass(prep, { sliceCutSeconds: 0.05 }) };
}

describe("slice manager (§9.4)", () => {
  test(
    "the manager's final grid matches simulateAllIntervals, bit-exact",
    () => {
      const job = JSON.parse(readFileSync(R3_JOB, "utf8")) as Record<string, unknown>;
      const prep = prepareSim(job);
      const pp = runPrepass(prep);
      const manager = createSliceManager(prep, pp);
      const result = runAllSlices(manager);
      // The one-shot oracle on the same job, for comparison.
      const oraclePrep = prepareSim(job);
      const { grid: oracleGrid } = simulateAllIntervals(oraclePrep);
      expect(gridToHeights(manager.grid)).toEqual(gridToHeights(oracleGrid));
      // The run accounting agrees with the manager.
      expect(result.totalMoves).toBe(prep.flat.moves.length);
      expect(result.sliceOutcomes.length).toBe(pp.slices.length);
      expect(result.finalTiers).toEqual(tierSummary(oracleGrid));
      expect(result.totalEntries).toBeGreaterThan(0);
      expect(result.deltaLogBytes).toBe(result.totalEntries * 16);
      // Every slice's entries are the recorder's per-slice marks.
      for (let s = 0; s < pp.slices.length; s++) {
        expect(manager.deltaEntries[s].cols.length).toBe(manager.sliceOutcomes[s].entries);
      }
    },
    120_000,
  );

  test("steppable: after one slice the grid is partially simmed", () => {
    const { prep, pp } = syntheticPrepass();
    expect(pp.slices.length).toBeGreaterThan(2);
    const manager = createSliceManager(prep, pp);
    const first = stepSlice(manager);
    expect(first).not.toBeNull();
    expect(first!.sliceIndex).toBe(0);
    expect(manager.nextSlice).toBe(1);
    // Snapshot the partial grid, run to the end, and compare: the
    // partial grid differs from the final grid (later slices'
    // moves are not yet simmed).
    const partial = gridToHeights(manager.grid);
    while (stepSlice(manager) !== null) {
      // The loop is the work.
    }
    const final = gridToHeights(manager.grid);
    let diffs = 0;
    for (let i = 0; i < final.length; i++) if (partial[i] !== final[i]) diffs++;
    expect(diffs).toBeGreaterThan(0);
    expect(stepSlice(manager)).toBeNull();
  });

  test("delta entries carry (col, endpoint, old, new) with old != new", () => {
    const { prep, pp } = syntheticPrepass();
    const manager = createSliceManager(prep, pp);
    runAllSlices(manager);
    for (const entries of manager.deltaEntries) {
      for (let k = 0; k < entries.cols.length; k++) {
        expect(entries.olds[k]).not.toBe(entries.news[k]);
        expect(entries.endpoints[k]).toBeGreaterThanOrEqual(0);
        expect(entries.cols[k]).toBeGreaterThanOrEqual(0);
        expect(entries.cols[k]).toBeLessThan(pp.grid.nx * pp.grid.ny);
      }
    }
    // The first slice's entries start from solid stock (old =
    // topMm for a top cut's hi endpoint, 0 for a bottom cut's lo
    // endpoint).
    const firstEntries = manager.deltaEntries[0];
    expect(firstEntries.cols.length).toBeGreaterThan(0);
    expect([...firstEntries.olds].every((old) => old === 10 || old === 0)).toBe(true);
  });

  test("recorder marks are bounded by allocated chunks, not by slice count (§6.2)", () => {
    const { prep, pp } = syntheticPrepass();
    const manager = createSliceManager(prep, pp);
    runAllSlices(manager);
    // The marks are per-chunk endpoint bitmask arrays (128 KB
    // per chunk that recorded), allocated lazily and reused
    // across slices (cleared per slice via the markKeys clear
    // list) — the total is bounded by the dispatched chunks,
    // not by the entries recorded. (The old mark Map grew one
    // entry per distinct (column, endpoint) ever recorded —
    // 27.7M keys ≈ 2–3 GB for Kookabus.)
    const dispatched = new Set<number>();
    for (const s of pp.slices) for (const c of s.dispatchChunks) dispatched.add(c);
    expect(manager.recorder.marks.size).toBeLessThanOrEqual(dispatched.size);
    expect(manager.recorder.marks.size).toBeGreaterThan(0);
    const marksBytes = recorderMarksBytes(manager);
    expect(marksBytes % 131072).toBe(0); // every marks array is exactly 128 KB
    expect(marksBytes).toBe(manager.recorder.marks.size * 131072);
    expect(marksBytes).toBeLessThanOrEqual(dispatched.size * 131072);
    // And the retained log is packed (16 B/entry, no JS
    // objects): the totals agree with the slice outcomes.
    let total = 0;
    for (const s of manager.deltaEntries) total += s.cols.length;
    expect(total).toBe(manager.sliceOutcomes.reduce((n, o) => n + o.entries, 0));
    for (const s of manager.deltaEntries) {
      expect(s.cols).toBeInstanceOf(Uint32Array);
      expect(s.endpoints).toBeInstanceOf(Uint32Array);
      expect(s.olds).toBeInstanceOf(Float32Array);
      expect(s.news).toBeInstanceOf(Float32Array);
    }
  });
});

describe("tool table (§9.1)", () => {
  test("re-entrant flags + tier requirements + profile tables", () => {
    const tools = new Map([
      ["EM6.35", makeFlatEndmill(6.35)],
      ["BALL", makeBallNose(6.35)],
      ["TSLOT", makeTSlot(3, 6, 2, 1)],
    ]);
    const table = toolTableForCompute(tools);
    expect(table.length).toBe(3);
    const flat = table.find((t) => t.toolId === "EM6.35")!;
    expect(flat.reentrant).toBe(false);
    expect(flat.tierRequirement).toBe(0);
    expect(flat.profileTable).toBeUndefined();
    const ball = table.find((t) => t.toolId === "BALL")!;
    expect(ball.reentrant).toBe(false);
    expect(ball.tierRequirement).toBe(0);
    expect(ball.profileTable).toBeDefined();
    expect(ball.profileTable!.length).toBe(256);
    const tslot = table.find((t) => t.toolId === "TSLOT")!;
    expect(tslot.reentrant).toBe(true);
    expect(tslot.tierRequirement).toBe(2);
    expect(tslot.profileTable).toBeUndefined();
  });
});

describe("backend label (§7.4)", () => {
  test("llvmpipe adapter labels lavapipe; anything else labels the kind", () => {
    expect(backendLabelForAdapter("llvmpipe (LLVM 20.1.2, 256 bits)", "dawn")).toBe("lavapipe");
    expect(backendLabelForAdapter("NVIDIA GeForce RTX 4090", "dawn")).toBe("dawn");
    expect(backendLabelForAdapter("SwiftShader", "browser-webgpu")).toBe("browser-webgpu");
  });
});
