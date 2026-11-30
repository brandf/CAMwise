// execution/sim_tslot.test.ts — V4.20 Slice 5: the interval kernel
// Tier 2+ (§4.6) + T-slot acceptance (§12.1).
//
// Proof cases:
//   - a single T-slot cut (seeded Tier 2): one pass, banded 0/0
//     vs the CPU interval oracle, with the known channel + roof
//     in the chunk's intervals (§12.1's T-slot case);
//   - two T-slots at different Z in one chunk (lower first):
//     climbs to Tier 3 on one slot-exhaustion bail, banded 0/0,
//     three intervals in Z order;
//   - two T-slots, upper first: the same Tier 3 climb, and the
//     slots land in Z order (the upper piece takes the slot
//     immediately above the split slot — applyBand shifts the
//     higher intervals up when the next empty slot is further
//     up, §3.1; defect (b) fixed). The GPU reproduces the
//     oracle's layout exactly, banded 0/0, and gridColumnTop
//     reads the true top (10), not 6;
//   - a pure T-slot plunge (vertical feed, no level move): the
//     head's swept union [zMin+1, zMax+3] over the plunge
//     (defect (a) fixed) — the plunge column is [0, 3] with
//     top 3, not [0, 3] + [5, 10] with top 10.
//   - a T-slot seed miss (cap 0): one bail Tier 0→2, two
//     dispatches, banded 0/0 (the Slice 4 refusal case, now
//     sweeping);
//   - the public simulateGpu path on a T-slot job (no refusal).
//
// The T-slot tool used here: neck Ø3, head Ø6, head height 2,
// head bottom 1 above the tip — so the head top is 3 above the
// tip and a level segment at z cuts the band [z+1, z+3].
// (headTop = headBottom + headHeight — NOT the head height.)
// The feeds run x 2→9 (inside chunk 0, whose far edge is 12.8)
// so the mid-path column (5.5, 2) is outside the plunges'
// 3 mm reach and shows the level-feed geometry, while the
// plunge columns (3, 2) and (8, 2) show the swept plunge
// (defect (a)): the roof is gone there, down to [zMin+1].
//
// Requires a computing Dawn adapter (lavapipe via
// mesa-vulkan-drivers on this VM). Each GPU test acquires a
// device and disposes it in a finally, or the test process hangs
// (dawn.test.ts).

import { describe, test, expect } from "bun:test";
import { prepareSim, simulateAllIntervals } from "./sim.ts";
import type { PreparedSim } from "./sim.ts";
import { gridColumnInterval, gridColumnTop, gridToHeights } from "./sim_grid.ts";
import type { SimGrid } from "./sim_grid.ts";
import { runPrepass } from "./sim_prepass.ts";
import type { PrepassResult } from "./sim_prepass.ts";
import {
  buildCrossSections, createGpuSliceEngine, GPU_SHADER_WGSL_V2, simulateGpu,
} from "./sim_gpu_v2.ts";
import { compareGridsBanded } from "./sim_gpu.ts";
import {
  createSliceManager, runAllSlicesAsync,
} from "./sim_slices.ts";
import type { SliceManager, SliceRunResult } from "./sim_slices.ts";
import { acquireDawn } from "./dawn.ts";
import type { ToolpathsIn } from "./moves.ts";

/** A synthetic job JSON (20×20×10 stock) — enough for
 * prepareSim. The tools are listed per test. */
function syntheticJob(
  operations: ToolpathsIn["operations"],
  tools: { id: string; kind: string; dia_mm: number; neck_dia_mm?: number; head_dia_mm?: number; head_height_mm?: number; head_bottom_mm?: number }[],
): Record<string, unknown> {
  const moves = operations.reduce((n, op) => n + op.moves.length, 0);
  return {
    parts: [{ z_top: 10 }],
    material: { thickness: 10 },
    suggested_material: { x: 20, y: 20, thickness: 10 },
    tool_plan: {
      chosen: "A",
      plans: [{ id: "A", tools }],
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

const FLAT_TOOLS = [
  { id: "EM3.00", kind: "endmill", dia_mm: 3 },
  { id: "EM6.35", kind: "endmill", dia_mm: 6.35 },
];

/** A single vertical feed move (a plunge): rapid to clearance
 * above (x, y), feed straight down to z, rapid back up. No
 * level move — the only cut is the plunge itself. */
function plungeOp(
  toolId: string, x: number, y: number, z: number,
): ToolpathsIn["operations"][number] {
  return {
    operation: "pocket", layer: "L1", tool_id: toolId,
    feed_mm_s: 10, plunge_mm_s: 5, spindle_rpm: 20000,
    pass: { kind: "rough", stepdown_index: null },
    side: "top",
    moves: [
      { t: "rapid", x, y, z: 15 },
      { t: "feed", x, y, z },
      { t: "rapid", x, y, z: 15 },
    ],
  };
}

const TSLOT_TOOL = {
  id: "TSLOT", kind: "t-slot", dia_mm: 6,
  neck_dia_mm: 3, head_dia_mm: 6, head_height_mm: 2, head_bottom_mm: 1,
};

/** Drive the GPU engine directly (bypassing simulateGpu, so the
 * test controls the pre-pass — the seedTierCap hook — and reads
 * the handle's counters). The readback lands the GPU planes in
 * the host grid before the heights are materialised. */
async function runGpuDirect(
  prep: PreparedSim,
  pp: PrepassResult,
  device: GPUDevice,
): Promise<{
  manager: SliceManager;
  run: SliceRunResult;
  heights: Float32Array;
  dispatches: number;
  bails: number;
}> {
  const handle = createGpuSliceEngine(pp, device);
  try {
    const manager = createSliceManager(prep, pp, handle.engine);
    const run = await runAllSlicesAsync(manager);
    await handle.readbackGrid();
    return {
      manager,
      run,
      heights: gridToHeights(manager.grid),
      dispatches: handle.dispatches(),
      bails: handle.bails(),
    };
  } finally {
    handle.dispose();
  }
}

/** The CPU interval oracle's heights for a job (the banded
 * comparison's reference). */
function oracleHeights(job: Record<string, unknown>): { heights: Float32Array; nx: number; ny: number } {
  const oraclePrep = prepareSim(job);
  const { grid: oracleGrid } = simulateAllIntervals(oraclePrep);
  return {
    heights: gridToHeights(oracleGrid),
    nx: oraclePrep.grid.nx,
    ny: oraclePrep.grid.ny,
  };
}

/** The grid column of a point (x, y) — the column-centre rule
 * (the pre-pass's colOf). */
function colOfPoint(grid: SimGrid, x: number, y: number): number {
  const i = Math.floor((x - grid.x0) / grid.pitchMm - 0.5);
  const j = Math.floor((y - grid.y0) / grid.pitchMm - 0.5);
  return j * grid.nx + i;
}

/** One column's intervals, slot by slot, as [lo, hi] pairs. */
function columnIntervals(grid: SimGrid, x: number, y: number, slots: number): [number, number][] {
  const col = colOfPoint(grid, x, y);
  const out: [number, number][] = [];
  for (let s = 0; s < slots; s++) out.push(gridColumnInterval(grid, col, s));
  return out;
}

describe("interval kernel WGSL (static)", () => {
  test("the T-slot band + the slot-need reduction are present, no Tier 2 early return", () => {
    expect(GPU_SHADER_WGSL_V2).toContain("tslotBand");
    expect(GPU_SHADER_WGSL_V2).toContain("needFlags");
    expect(GPU_SHADER_WGSL_V2).toContain("xsOffsets");
    expect(GPU_SHADER_WGSL_V2).toContain("xsData");
    // The Slice 3 refusal is gone — a Tier 2+ chunk sweeps.
    expect(GPU_SHADER_WGSL_V2).not.toContain("if (tier >= 2u) { return; }");
    // The slot-need reduction is plain reads, not atomics — but
    // the SWEEP is not atomic-free anymore: Slice 6 (§6.2) confines
    // the atomics to the staging buffer (the entry counter, the
    // bail flag, the entries) — one atomic add per first-write,
    // no atomicMin, no shared-memory RMW on the tile itself.
    expect(GPU_SHADER_WGSL_V2).not.toContain("atomicMin");
    expect(GPU_SHADER_WGSL_V2).toContain("array<atomic<u32>>");
    expect(GPU_SHADER_WGSL_V2).toContain("atomicAdd(&staging[stagingBase]");
    expect(GPU_SHADER_WGSL_V2).toContain("atomicStore(&staging[stagingBase + 1u]");
  });
});

describe("cross-section table (buildCrossSections)", () => {
  test("flat-only pre-pass: just the zero entry, all offsets 0", () => {
    const prep = prepareSim(syntheticJob(
      [lineOp("EM3.00", 5, [2, 10], [18, 10])],
      FLAT_TOOLS,
    ));
    const pp = runPrepass(prep);
    const { xsOffsets, xsData } = buildCrossSections(pp);
    expect([...xsData]).toEqual([0, 0, 0, 0]);
    expect(xsOffsets.length).toBe(pp.segments.count);
    expect([...xsOffsets].every((o) => o === 0)).toBe(true);
  });

  test("one T-slot tool: one vec4 (neckR, headR, headBottom, headTop); flat segments stay 0", () => {
    const prep = prepareSim(syntheticJob(
      [lineOp("EM3.00", 5, [2, 10], [18, 10]), lineOp("TSLOT", 5, [2, 2], [4, 2])],
      [FLAT_TOOLS[0], TSLOT_TOOL],
    ));
    const pp = runPrepass(prep);
    const { xsOffsets, xsData } = buildCrossSections(pp);
    // Entry 0 is the zero cross-section; entry 1 is the T-slot:
    // neckR 1.5, headR 3, headBottom 1, headTop 3 (= 1 + 2).
    expect([...xsData]).toEqual([0, 0, 0, 0, 1.5, 3, 1, 3]);
    const tslotSegs = pp.segmentTools
      .map((t, s) => (t.kind === "t-slot" ? s : -1))
      .filter((s) => s >= 0);
    expect(tslotSegs.length).toBeGreaterThan(0);
    for (const s of tslotSegs) expect(xsOffsets[s]).toBe(4);
    const flatSegs = pp.segmentTools
      .map((t, s) => (t.kind !== "t-slot" ? s : -1))
      .filter((s) => s >= 0);
    for (const s of flatSegs) expect(xsOffsets[s]).toBe(0);
  });

  test("two identical T-slot tools dedupe; a different head gets its own entry", () => {
    const tools = [
      TSLOT_TOOL,
      { ...TSLOT_TOOL, id: "TSLOT2" },
      { ...TSLOT_TOOL, id: "TSLOT3", head_dia_mm: 8 },
    ];
    const prep = prepareSim(syntheticJob(
      [
        lineOp("TSLOT", 5, [2, 2], [4, 2]),
        lineOp("TSLOT2", 5, [2, 6], [4, 6]),
        lineOp("TSLOT3", 5, [2, 10], [4, 10]),
      ],
      tools,
    ));
    const pp = runPrepass(prep);
    const { xsData } = buildCrossSections(pp);
    // Zero entry + (1.5, 3, 1, 3) + (1.5, 4, 1, 3).
    expect([...xsData]).toEqual([0, 0, 0, 0, 1.5, 3, 1, 3, 1.5, 4, 1, 3]);
  });
});

describe("T-slot acceptance (Slice 5, §12.1)", () => {
  test(
    "single T-slot cut: one pass, banded 0/0, known channel + roof",
    async () => {
      // One T-slot slot along y = 2, x 2→9, at z = 5 — the band
      // is [6, 8] (head bottom 1, head top 3 above the tip).
      // The stock is [0, 10], so the channel is [6, 8] with the
      // roof [8, 10] intact above it — at the mid-path column
      // (5.5, 2), outside the plunges' reach. At the plunge
      // columns (3, 2) and (8, 2) the swept plunge (defect (a)
      // fixed) removes [6, 10], so the roof is gone there and
      // the column is [0, 6] with top 6.
      const job = syntheticJob(
        [lineOp("TSLOT", 5, [2, 2], [9, 2])],
        [FLAT_TOOLS[0], TSLOT_TOOL],
      );
      const { heights: oracle, nx, ny } = oracleHeights(job);
      const handle = await acquireDawn();
      try {
        const prep = prepareSim(job);
        const pp = runPrepass(prep);
        expect([...pp.seedTiers]).toEqual([2, 0, 0, 0]);
        const { manager, run, heights, dispatches, bails } = await runGpuDirect(prep, pp, handle.device);
        // Seeded Tier 2: one pass, no bail.
        expect(bails).toBe(0);
        expect(dispatches).toBe(1);
        expect(run.finalTiers).toEqual({ "2": 1, "0": 3 });
        // Banded 0/0 vs the oracle.
        const banded = compareGridsBanded(heights, oracle, nx, ny, 0.1);
        expect(banded.mismatched).toBe(0);
        expect(banded.clusters).toBe(0);
        expect(banded.maxCluster).toBe(0);
        // The channel + roof, at the mid-path column (5.5, 2):
        // slot 0 [0, 6], slot 1 [8, 10]; the top height is the roof.
        const ivs = columnIntervals(manager.grid, 5.5, 2, 2);
        expect(ivs[0][0]).toBeCloseTo(0, 6);
        expect(ivs[0][1]).toBeCloseTo(6, 6);
        expect(ivs[1][0]).toBeCloseTo(8, 6);
        expect(ivs[1][1]).toBeCloseTo(10, 6);
        expect(heights[colOfPoint(manager.grid, 5.5, 2)]).toBeCloseTo(10, 6);
        // The plunge column (3, 2): the swept plunge removed
        // [6, 10], so there is no roof — one interval [0, 6],
        // top 6. (With defect (a)'s lowest-tip band the plunge
        // removed only [6, 8] and the roof [8, 10] survived.)
        const plunge = columnIntervals(manager.grid, 3, 2, 2);
        expect(plunge[0][0]).toBeCloseTo(0, 6);
        expect(plunge[0][1]).toBeCloseTo(6, 6);
        expect(plunge[1][0]).toBeCloseTo(10, 6); // empty slot
        expect(plunge[1][1]).toBeCloseTo(0, 6);
        expect(heights[colOfPoint(manager.grid, 3, 2)]).toBeCloseTo(6, 6);
        expect(gridColumnTop(manager.grid, colOfPoint(manager.grid, 3, 2))).toBeCloseTo(6, 6);
        console.log(
          `TSLOT single: 1 pass, 0 bails, banded 0/0 vs the oracle, ` +
            `channel [6, 8] with roof [8, 10] at mid-path, plunge column [0, 6]`,
        );
      } finally {
        handle.dispose();
      }
    },
    60_000,
  );

  test(
    "two T-slots at different Z, lower first: one bail to Tier 3, banded 0/0, three intervals in Z order",
    async () => {
      // Lower slot first (z = 2, band [3, 5]), then the upper
      // slot (z = 5, band [6, 8]) — same XY, same chunk. The
      // pre-pass seeds Tier 2 (one re-entrant tool); the second
      // band's split needs a third slot, so the kernel bails
      // once to Tier 3 and the redo sweeps.
      const job = syntheticJob(
        [
          lineOp("TSLOT", 2, [2, 2], [9, 2]),
          lineOp("TSLOT", 5, [2, 2], [9, 2]),
        ],
        [FLAT_TOOLS[0], TSLOT_TOOL],
      );
      const { heights: oracle, nx, ny } = oracleHeights(job);
      const handle = await acquireDawn();
      try {
        const prep = prepareSim(job);
        const pp = runPrepass(prep);
        expect([...pp.seedTiers]).toEqual([2, 0, 0, 0]);
        const { manager, run, heights, dispatches, bails } = await runGpuDirect(prep, pp, handle.device);
        expect(bails).toBe(1);
        expect(run.sliceOutcomes[0].bails).toHaveLength(1);
        expect(run.sliceOutcomes[0].bails[0].requiredTier).toBe(3);
        expect(run.finalTiers).toEqual({ "3": 1, "0": 3 });
        // The seed miss pays two passes for the slice.
        expect(dispatches).toBe(2);
        // Banded 0/0 vs the oracle.
        const banded = compareGridsBanded(heights, oracle, nx, ny, 0.1);
        expect(banded.mismatched).toBe(0);
        expect(banded.clusters).toBe(0);
        expect(banded.maxCluster).toBe(0);
        // Three intervals, in Z order, at the mid-path column
        // (5.5, 2): [0, 3] + [5, 6] + [8, 10].
        const ivs = columnIntervals(manager.grid, 5.5, 2, 3);
        expect(ivs[0][0]).toBeCloseTo(0, 6);
        expect(ivs[0][1]).toBeCloseTo(3, 6);
        expect(ivs[1][0]).toBeCloseTo(5, 6);
        expect(ivs[1][1]).toBeCloseTo(6, 6);
        expect(ivs[2][0]).toBeCloseTo(8, 6);
        expect(ivs[2][1]).toBeCloseTo(10, 6);
        console.log(
          `TSLOT two at different Z: 1 bail (chunk 0 → Tier 3), ${dispatches} dispatches, ` +
            `banded 0/0 vs the oracle`,
        );
      } finally {
        handle.dispose();
      }
    },
    60_000,
  );

  test(
    "two T-slots, upper first: same Tier 3 climb, slots in Z order, top reads 10",
    async () => {
      // Upper slot first (z = 5, band [6, 8]), then the lower
      // slot (z = 2, band [3, 5]). The lower band splits slot 0
      // [0, 6]: its upper piece [5, 6] takes the slot
      // immediately above it — slot 1 — and the roof [8, 10]
      // shifts up to slot 2 (applyBand's order-on-insert,
      // defect (b) fixed). The slots end in Z order
      // ([0, 3], [5, 6], [8, 10]) and gridColumnTop reads the
      // true top, 10. (Before the fix the piece took the first
      // empty slot above the split slot — slot 2, because slot
      // 1 already held the roof — so the slots were ([0, 3],
      // [8, 10], [5, 6]) and gridColumnTop read 6.)
      const job = syntheticJob(
        [
          lineOp("TSLOT", 5, [2, 2], [9, 2]),
          lineOp("TSLOT", 2, [2, 2], [9, 2]),
        ],
        [FLAT_TOOLS[0], TSLOT_TOOL],
      );
      const { heights: oracle, nx, ny } = oracleHeights(job);
      const handle = await acquireDawn();
      try {
        const prep = prepareSim(job);
        const pp = runPrepass(prep);
        expect([...pp.seedTiers]).toEqual([2, 0, 0, 0]);
        const { manager, run, heights, dispatches, bails } = await runGpuDirect(prep, pp, handle.device);
        expect(bails).toBe(1);
        expect(run.sliceOutcomes[0].bails[0].requiredTier).toBe(3);
        expect(run.finalTiers).toEqual({ "3": 1, "0": 3 });
        expect(dispatches).toBe(2);
        const banded = compareGridsBanded(heights, oracle, nx, ny, 0.1);
        expect(banded.mismatched).toBe(0);
        expect(banded.clusters).toBe(0);
        expect(banded.maxCluster).toBe(0);
        // The slot layout, in Z order, at the mid-path column
        // (5.5, 2): slot 0 [0, 3], slot 1 [5, 6], slot 2 [8, 10].
        const ivs = columnIntervals(manager.grid, 5.5, 2, 3);
        expect(ivs[0][0]).toBeCloseTo(0, 6);
        expect(ivs[0][1]).toBeCloseTo(3, 6);
        expect(ivs[1][0]).toBeCloseTo(5, 6);
        expect(ivs[1][1]).toBeCloseTo(6, 6);
        expect(ivs[2][0]).toBeCloseTo(8, 6);
        expect(ivs[2][1]).toBeCloseTo(10, 6);
        // The top reads the true top (10), not the middle
        // piece's top (6).
        expect(heights[colOfPoint(manager.grid, 5.5, 2)]).toBeCloseTo(10, 6);
        expect(gridColumnTop(manager.grid, colOfPoint(manager.grid, 5.5, 2))).toBeCloseTo(10, 6);
      } finally {
        handle.dispose();
      }
    },
    60_000,
  );

  test(
    "pure T-slot plunge: the swept union, one interval [0, 3], top 3",
    async () => {
      // A single vertical feed move — no level move at all.
      // The head (bottom 1, top 3 above the tip) plunges from
      // z = 15 to z = 2, so the swept union is [2+1, 15+3] =
      // [3, 18], removing [3, 10] from the stock: the plunge
      // column is one interval [0, 3] with top 3. (With defect
      // (a)'s lowest-tip band [3, 5] the column kept a second
      // interval [5, 10] and the top read 10 — the plunge
      // under-cut by the 13 mm plunge depth.) The banded
      // comparison alone cannot catch this — the GPU
      // reproduces the oracle either way — so the test asserts
      // the ABSOLUTE intervals and top.
      const job = syntheticJob(
        [plungeOp("TSLOT", 10, 10, 2)],
        [FLAT_TOOLS[0], TSLOT_TOOL],
      );
      const { heights: oracle, nx, ny } = oracleHeights(job);
      const handle = await acquireDawn();
      try {
        const prep = prepareSim(job);
        const pp = runPrepass(prep);
        const { manager, run, heights, dispatches, bails } = await runGpuDirect(prep, pp, handle.device);
        expect(bails).toBe(0);
        expect(dispatches).toBe(1);
        const banded = compareGridsBanded(heights, oracle, nx, ny, 0.1);
        expect(banded.mismatched).toBe(0);
        expect(banded.clusters).toBe(0);
        expect(banded.maxCluster).toBe(0);
        // The plunge column (10, 10): one interval [0, 3].
        const ivs = columnIntervals(manager.grid, 10, 10, 2);
        expect(ivs[0][0]).toBeCloseTo(0, 6);
        expect(ivs[0][1]).toBeCloseTo(3, 6);
        expect(ivs[1][0]).toBeCloseTo(10, 6); // empty slot
        expect(ivs[1][1]).toBeCloseTo(0, 6);
        expect(heights[colOfPoint(manager.grid, 10, 10)]).toBeCloseTo(3, 6);
        expect(gridColumnTop(manager.grid, colOfPoint(manager.grid, 10, 10))).toBeCloseTo(3, 6);
        console.log(
          `TSLOT pure plunge: swept union [3, 18] removes [3, 10], column [0, 3], top 3`,
        );
      } finally {
        handle.dispose();
      }
    },
    60_000,
  );

  test(
    "T-slot seed miss (cap 0): one bail Tier 0→2, two dispatches, banded 0/0",
    async () => {
      // The streaming case — no seed. The kernel bails on the
      // first T-slot segment and the interval kernel sweeps the
      // redo at Tier 2 (Slice 4's outcome was the named Tier 2
      // refusal; Slice 5 sweeps it).
      const job = syntheticJob(
        [lineOp("TSLOT", 5, [2, 2], [9, 2])],
        [FLAT_TOOLS[0], TSLOT_TOOL],
      );
      const { heights: oracle, nx, ny } = oracleHeights(job);
      const handle = await acquireDawn();
      try {
        const prep = prepareSim(job);
        const pp = runPrepass(prep, { seedTierCap: 0 });
        expect([...pp.seedTiers]).toEqual([0, 0, 0, 0]);
        const { run, heights, dispatches, bails } = await runGpuDirect(prep, pp, handle.device);
        expect(bails).toBe(1);
        expect(run.sliceOutcomes[0].bails[0].requiredTier).toBe(2);
        expect(run.finalTiers).toEqual({ "2": 1, "0": 3 });
        expect(dispatches).toBe(2);
        const banded = compareGridsBanded(heights, oracle, nx, ny, 0.1);
        expect(banded.mismatched).toBe(0);
        expect(banded.clusters).toBe(0);
        expect(banded.maxCluster).toBe(0);
      } finally {
        handle.dispose();
      }
    },
    60_000,
  );

  test(
    "the public simulateGpu path runs a T-slot job (no refusal)",
    async () => {
      const job = syntheticJob(
        [lineOp("TSLOT", 5, [2, 2], [9, 2])],
        [FLAT_TOOLS[0], TSLOT_TOOL],
      );
      const { heights: oracle, nx, ny } = oracleHeights(job);
      const handle = await acquireDawn();
      try {
        const v2 = await simulateGpu(prepareSim(job), handle.device);
        expect(v2.finalTiers).toEqual({ "2": 1, "0": 3 });
        const banded = compareGridsBanded(v2.heights, oracle, nx, ny, 0.1);
        expect(banded.mismatched).toBe(0);
        expect(banded.clusters).toBe(0);
        expect(banded.maxCluster).toBe(0);
      } finally {
        handle.dispose();
      }
    },
    60_000,
  );
});
