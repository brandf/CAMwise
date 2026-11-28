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
//   - two T-slots, upper first: the same Tier 3 climb, but the
//     oracle's slot assignment is out of Z order (the upper
//     piece takes the first empty slot above the split slot, and
//     the earlier split already holds the higher slot) — the GPU
//     reproduces the oracle's layout exactly, banded 0/0;
//   - a T-slot seed miss (cap 0): one bail Tier 0→2, two
//     dispatches, banded 0/0 (the Slice 4 refusal case, now
//     sweeping);
//   - the public simulateGpu path on a T-slot job (no refusal).
//
// The T-slot tool used here: neck Ø3, head Ø6, head height 2,
// head bottom 1 above the tip — so the head top is 3 above the
// tip and a level segment at z cuts the band [z+1, z+3].
// (headTop = headBottom + headHeight — NOT the head height.)
//
// Requires a computing Dawn adapter (lavapipe via
// mesa-vulkan-drivers on this VM). Each GPU test acquires a
// device and disposes it in a finally, or the test process hangs
// (dawn.test.ts).

import { describe, test, expect } from "bun:test";
import { prepareSim, simulateAllIntervals } from "./sim.ts";
import type { PreparedSim } from "./sim.ts";
import { gridColumnInterval, gridToHeights } from "./sim_grid.ts";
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
      // One T-slot slot along y = 2, x 2→4, at z = 5 — the band
      // is [6, 8] (head bottom 1, head top 3 above the tip).
      // The stock is [0, 10], so the channel is [6, 8] with the
      // roof [8, 10] intact above it.
      const job = syntheticJob(
        [lineOp("TSLOT", 5, [2, 2], [4, 2])],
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
        // The channel + roof, at the slot centre (3, 2): slot 0
        // [0, 6], slot 1 [8, 10]; the top height is the roof.
        const ivs = columnIntervals(manager.grid, 3, 2, 2);
        expect(ivs[0][0]).toBeCloseTo(0, 6);
        expect(ivs[0][1]).toBeCloseTo(6, 6);
        expect(ivs[1][0]).toBeCloseTo(8, 6);
        expect(ivs[1][1]).toBeCloseTo(10, 6);
        expect(heights[colOfPoint(manager.grid, 3, 2)]).toBeCloseTo(10, 6);
        console.log(
          `TSLOT single: 1 pass, 0 bails, banded 0/0 vs the oracle, ` +
            `channel [6, 8] with roof [8, 10]`,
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
          lineOp("TSLOT", 2, [2, 2], [4, 2]),
          lineOp("TSLOT", 5, [2, 2], [4, 2]),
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
        // Three intervals, in Z order, at the slot centre:
        // [0, 3] + [5, 6] + [8, 10].
        const ivs = columnIntervals(manager.grid, 3, 2, 3);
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
    "two T-slots, upper first: same Tier 3 climb, oracle's out-of-order slot layout reproduced",
    async () => {
      // Upper slot first (z = 5, band [6, 8]), then the lower
      // slot (z = 2, band [3, 5]). The lower band splits slot 0
      // [0, 6]: its upper piece [5, 6] takes the first empty
      // slot above it — slot 2, because slot 1 already holds
      // the roof [8, 10]. The slots end out of Z order
      // ([0, 3], [8, 10], [5, 6]) — that is the oracle's
      // assignment (applyBand takes the first empty slot above
      // the split slot), and the GPU reproduces it exactly.
      // NOTE (spec-amendment candidate, Slice 5 report):
      // gridColumnTop assumes Z-ordered slots, so it reads the
      // top of this column as 6 (the highest INDEX) rather
      // than 10 (the highest Z). The banded comparison still
      // agrees — both sides read the same layout — but the
      // height read is not the true top here.
      const job = syntheticJob(
        [
          lineOp("TSLOT", 5, [2, 2], [4, 2]),
          lineOp("TSLOT", 2, [2, 2], [4, 2]),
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
        // The oracle's slot layout, verbatim: slot 0 [0, 3],
        // slot 1 [8, 10] (the roof), slot 2 [5, 6].
        const ivs = columnIntervals(manager.grid, 3, 2, 3);
        expect(ivs[0][0]).toBeCloseTo(0, 6);
        expect(ivs[0][1]).toBeCloseTo(3, 6);
        expect(ivs[1][0]).toBeCloseTo(8, 6);
        expect(ivs[1][1]).toBeCloseTo(10, 6);
        expect(ivs[2][0]).toBeCloseTo(5, 6);
        expect(ivs[2][1]).toBeCloseTo(6, 6);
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
        [lineOp("TSLOT", 5, [2, 2], [4, 2])],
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
        [lineOp("TSLOT", 5, [2, 2], [4, 2])],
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
