// execution/sim_bail.test.ts — V4.20 Slice 4: bail-and-redo (§5.2–§5.3),
// Slice 5: the interval kernel (the Tier 2+ kernel the Slice 4
// tests refused with the named Tier 2 error now sweeps).
//
// The kernel detects a residual tier need itself (one comparison
// per move, before the column loop), bails, and the host upgrades
// the chunk and re-dispatches it from scratch. Proof cases:
//   - a bottom-side seed miss bails once, upgrades Tier 0→1, and
//     the redo matches the CPU interval oracle banded 0/0;
//   - a T-slot move into a Tier 0 chunk bails once (Tier 0→2)
//     and the redo matches the oracle banded 0/0;
//   - a chunk climbing three tiers step by step (Tier 0→1→2→3)
//     bails at most three times — the third climb is slot
//     exhaustion from the F2 transit gouge stacking on the feed
//     band, which the oracle also needs (chunk 0 ends Tier 3);
//   - a chunk whose tiles disagree reports the maximum required
//     tier (§5.2 step 4) — the tierReq climb 0→2 costs one bail;
//   - a seeded chunk pays one pass, a seed miss pays two
//     (dispatch counts, measured);
//   - a chunk that never needs an upgrade never bails.
//
// The seed miss is forced with runPrepass's `seedTierCap` test
// hook (cap 0 = no seed, the streaming case): the real pre-pass
// seeds Tier 0/1 exactly (max tierNeed over touching moves), so
// only a re-entrant stack or the streaming case can miss —
// the hook makes the miss reproducible.
//
// Requires a computing Dawn adapter (lavapipe via
// mesa-vulkan-drivers on this VM). Each GPU test acquires a
// device and disposes it in a finally, or the test process hangs
// (dawn.test.ts).

import { describe, test, expect } from "bun:test";
import { prepareSim, simulateAllIntervals } from "./sim.ts";
import type { PreparedSim } from "./sim.ts";
import { gridToHeights } from "./sim_grid.ts";
import { runPrepass } from "./sim_prepass.ts";
import type { PrepassResult } from "./sim_prepass.ts";
import {
  createGpuSliceEngine, GPU_SHADER_WGSL_V2,
} from "./sim_gpu_v2.ts";
import type { GpuSliceEngineHandle } from "./sim_gpu_v2.ts";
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

describe("bail-and-redo WGSL (static)", () => {
  test("the kernel checks the tier need before the column loop and flags the bail", () => {
    // Slice 6 (§6.2): the bail flag lives in the tile's staging
    // region header (word 1) — the dedicated bailFlags buffer
    // is gone. Thread 0 stores it (the condition is uniform).
    expect(GPU_SHADER_WGSL_V2).toContain("atomicStore(&staging[stagingBase + 1u]");
    expect(GPU_SHADER_WGSL_V2).toContain("seg.tierReq > tier");
    // The flag packs (requiredTier << 24) | moveIndex into one word.
    expect(GPU_SHADER_WGSL_V2).toContain("(seg.tierReq << 24u) | seg.moveIndex");
    // The staging buffer is the sweep's only atomic (the counter
    // + the flag); the per-segment cut loop has no atomics.
    expect(GPU_SHADER_WGSL_V2).toContain("array<atomic<u32>>");
    expect(GPU_SHADER_WGSL_V2).not.toContain("atomicMin");
  });

  test("the bail check comes before the T-slot skip", () => {
    const bailAt = GPU_SHADER_WGSL_V2.indexOf("seg.tierReq > tier");
    const skipAt = GPU_SHADER_WGSL_V2.indexOf("seg.profileKind == 4u");
    expect(bailAt).toBeGreaterThan(-1);
    expect(skipAt).toBeGreaterThan(-1);
    expect(bailAt).toBeLessThan(skipAt);
  });
});

describe("bail-and-redo (Slice 4)", () => {
  test(
    "bottom-side seed miss: bails once, upgrades Tier 0→1, redo matches the oracle banded 0/0",
    async () => {
      // One bottom slot in chunk 0 only (the 20×20 stock is 4
      // chunks; the op's transit + cut stay inside chunk 0's
      // 12.8 mm — the first rapid starts parked at clearance
      // above (2, 2), so no other chunk's bin holds a bottom
      // segment).
      const job = syntheticJob(
        [lineOp("EM6.35", 2, [2, 2], [4, 2], "bottom")],
        FLAT_TOOLS,
      );
      const { heights: oracle, nx, ny } = oracleHeights(job);
      const handle = await acquireDawn();
      try {
        // The seed miss: cap the seeds at Tier 0 (the streaming
        // case — no seed). The pre-pass still bins the bottom
        // segments, so the kernel sees them in a Tier 0 chunk.
        const prep = prepareSim(job);
        const pp = runPrepass(prep, { seedTierCap: 0 });
        expect([...pp.seedTiers]).toEqual([0, 0, 0, 0]);
        const { run, heights, dispatches, bails } = await runGpuDirect(prep, pp, handle.device);
        // One chunk bailed, once, on the bottom move, to Tier 1.
        expect(bails).toBe(1);
        expect(run.sliceOutcomes.length).toBe(1);
        expect(run.sliceOutcomes[0].bails).toHaveLength(1);
        expect(run.sliceOutcomes[0].bails[0].chunkIdx).toBe(0);
        expect(run.sliceOutcomes[0].bails[0].requiredTier).toBe(1);
        // The bail restores the correct tier (the uncapped seed).
        expect(run.finalTiers).toEqual({ "1": 1, "0": 3 });
        // The redo is correct: banded 0/0 vs the oracle.
        const banded = compareGridsBanded(heights, oracle, nx, ny, 0.1);
        expect(banded.mismatched).toBe(0);
        expect(banded.clusters).toBe(0);
        expect(banded.maxCluster).toBe(0);
        // The seed miss pays two passes for the slice (one
        // initial dispatch + one redo of the bailed chunk).
        expect(dispatches).toBe(2);
        console.log(
          `BAIL bottom seed miss: 1 bail (chunk 0 → Tier 1), ${dispatches} dispatches, ` +
            `banded 0/0 vs the oracle`,
        );
      } finally {
        handle.dispose();
      }
    },
    60_000,
  );

  test(
    "seeded two-sided chunk pays one pass (no bail)",
    async () => {
      const job = syntheticJob(
        [lineOp("EM6.35", 2, [2, 2], [4, 2], "bottom")],
        FLAT_TOOLS,
      );
      const handle = await acquireDawn();
      try {
        const prep = prepareSim(job);
        const pp = runPrepass(prep);
        expect([...pp.seedTiers]).toEqual([1, 0, 0, 0]);
        const { run, dispatches, bails } = await runGpuDirect(prep, pp, handle.device);
        expect(bails).toBe(0);
        expect(run.sliceOutcomes[0].bails).toHaveLength(0);
        expect(run.finalTiers).toEqual({ "1": 1, "0": 3 });
        // One pass: the single slice dispatches once.
        expect(dispatches).toBe(1);
      } finally {
        handle.dispose();
      }
    },
    60_000,
  );

  test(
    "a chunk that never needs an upgrade never bails",
    async () => {
      const job = syntheticJob(
        [lineOp("EM3.00", 5, [2, 2], [4, 2])],
        FLAT_TOOLS,
      );
      const handle = await acquireDawn();
      try {
        const prep = prepareSim(job);
        const pp = runPrepass(prep);
        const { run, dispatches, bails } = await runGpuDirect(prep, pp, handle.device);
        expect(bails).toBe(0);
        for (const outcome of run.sliceOutcomes) {
          expect(outcome.bails).toHaveLength(0);
        }
        expect(run.finalTiers).toEqual({ "0": 4 });
        expect(dispatches).toBe(run.sliceOutcomes.length);
      } finally {
        handle.dispose();
      }
    },
    60_000,
  );

  test(
    "T-slot move into a Tier 0 chunk bails once (Tier 0→2) and the redo matches the oracle banded 0/0",
    async () => {
      // The T-slot op is the only op; its segments are in chunk
      // 0's bins, but the seed is capped at Tier 0 — so the
      // kernel bails on the first T-slot segment. Slice 5's
      // interval kernel sweeps the redo at Tier 2 (the Slice 4
      // outcome — the named Tier 2 refusal — is superseded).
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
        // One bail (chunk 0 → Tier 2, on the T-slot move).
        expect(bails).toBe(1);
        expect(run.sliceOutcomes.length).toBe(1);
        expect(run.sliceOutcomes[0].bails).toHaveLength(1);
        expect(run.sliceOutcomes[0].bails[0].chunkIdx).toBe(0);
        expect(run.sliceOutcomes[0].bails[0].requiredTier).toBe(2);
        expect(run.finalTiers).toEqual({ "2": 1, "0": 3 });
        // The redo is correct: banded 0/0 vs the oracle.
        const banded = compareGridsBanded(heights, oracle, nx, ny, 0.1);
        expect(banded.mismatched).toBe(0);
        expect(banded.clusters).toBe(0);
        expect(banded.maxCluster).toBe(0);
        // The seed miss pays two passes for the slice (one
        // initial dispatch + one redo of the bailed chunk).
        expect(dispatches).toBe(2);
        console.log(
          `BAIL T-slot seed miss: 1 bail (chunk 0 → Tier 2), ${dispatches} dispatches, ` +
            `banded 0/0 vs the oracle`,
        );
      } finally {
        handle.dispose();
      }
    },
    60_000,
  );

  test(
    "a chunk climbing three tiers step by step bails at most three times, then sweeps",
    async () => {
      // Bottom slot then a T-slot slot at the SAME place, both
      // in chunk 0, seed capped at Tier 0. Every tile that
      // holds a T-slot segment also holds a bottom segment
      // earlier in cut order, so the first dispatch's flags all
      // report Tier 1 (the minimum visible need): bail 1
      // upgrades to Tier 1, the redo's flags report Tier 2:
      // bail 2. The third bail is slot exhaustion, not a
      // tierReq climb: the F2 transit gouge — the diagonal
      // rapid from the bottom op's end (below the stock) to the
      // T-slot op's start (above it), swept with the T-slot
      // tool — lays a band that stacks on the feed band at the
      // same columns, needing a third slot (§4.6: the upper
      // piece goes to the next empty slot ABOVE, so a column
      // with two stacked bands needs depth 3). The oracle
      // agrees: chunk 0 ends at Tier 3. Three tiers climbed,
      // three bails — the §5.2 bound (at most once per tier
      // climbed). (Slice 5: the Slice 4 version of this test
      // expected two bails and a Tier 2 finish — it did not
      // account for the transit band stacking; the oracle
      // threw sim_intervals_exceeded on the same job before
      // the f32 band-edge fix, which is how the stacking was
      // found.)
      const job = syntheticJob(
        [
          lineOp("EM6.35", 2, [2, 2], [4, 2], "bottom"),
          lineOp("TSLOT", 5, [2, 2], [4, 2]),
        ],
        [FLAT_TOOLS[1], TSLOT_TOOL],
      );
      const { heights: oracle, nx, ny } = oracleHeights(job);
      const handle = await acquireDawn();
      try {
        const prep = prepareSim(job);
        const pp = runPrepass(prep, { seedTierCap: 0 });
        expect([...pp.seedTiers]).toEqual([0, 0, 0, 0]);
        const { run, heights, dispatches, bails } = await runGpuDirect(prep, pp, handle.device);
        expect(bails).toBe(3);
        // The chunk climbed three times (Tier 0→1→2→3) and swept.
        expect(run.finalTiers).toEqual({ "3": 1, "0": 3 });
        expect(run.sliceOutcomes[0].bails).toHaveLength(3);
        expect(run.sliceOutcomes[0].bails[0].requiredTier).toBe(1);
        expect(run.sliceOutcomes[0].bails[1].requiredTier).toBe(2);
        expect(run.sliceOutcomes[0].bails[2].requiredTier).toBe(3);
        // The redo is correct: banded 0/0 vs the oracle.
        const banded = compareGridsBanded(heights, oracle, nx, ny, 0.1);
        expect(banded.mismatched).toBe(0);
        expect(banded.clusters).toBe(0);
        expect(banded.maxCluster).toBe(0);
        // Initial dispatch + three redos of the bailed chunk.
        expect(dispatches).toBe(4);
      } finally {
        handle.dispose();
      }
    },
    60_000,
  );

  test(
    "a chunk whose tiles disagree reports the maximum required tier (§5.2 step 4)",
    async () => {
      // Bottom slot at y = 2, T-slot slot at y = 6, both in
      // chunk 0, seed capped at Tier 0. The tiles past y ≈ 5.6
      // hold only T-slot segments, so the first dispatch's
      // flags already report Tier 2 for the chunk — the host
      // upgrades to the MAXIMUM required tier (§5.2 step 4),
      // so the tierReq climb from Tier 0 to Tier 2 costs ONE
      // bail event, not two. The second bail is slot
      // exhaustion, not a tierReq climb: the F2 transit gouge
      // (the diagonal rapid from the bottom op to the T-slot
      // op, swept with the T-slot tool) lays a band that stacks
      // on the feed band at the same columns, needing a third
      // slot — the oracle agrees (chunk 0 ends at Tier 3).
      // Two bails for three tiers climbed — inside the §5.2
      // bound. (Slice 5: the Slice 4 version of this test
      // expected one bail and a Tier 2 finish — it did not
      // account for the transit band stacking.)
      const job = syntheticJob(
        [
          lineOp("EM6.35", 2, [2, 2], [4, 2], "bottom"),
          lineOp("TSLOT", 5, [2, 6], [4, 6]),
        ],
        [FLAT_TOOLS[1], TSLOT_TOOL],
      );
      const { heights: oracle, nx, ny } = oracleHeights(job);
      const handle = await acquireDawn();
      try {
        const prep = prepareSim(job);
        const pp = runPrepass(prep, { seedTierCap: 0 });
        expect([...pp.seedTiers]).toEqual([0, 0, 0, 0]);
        const { run, heights, dispatches, bails } = await runGpuDirect(prep, pp, handle.device);
        expect(bails).toBe(2);
        expect(run.sliceOutcomes[0].bails).toHaveLength(2);
        expect(run.sliceOutcomes[0].bails[0].requiredTier).toBe(2);
        expect(run.sliceOutcomes[0].bails[1].requiredTier).toBe(3);
        expect(run.finalTiers).toEqual({ "3": 1, "0": 3 });
        // The redo is correct: banded 0/0 vs the oracle.
        const banded = compareGridsBanded(heights, oracle, nx, ny, 0.1);
        expect(banded.mismatched).toBe(0);
        expect(banded.clusters).toBe(0);
        expect(banded.maxCluster).toBe(0);
        expect(dispatches).toBe(3);
      } finally {
        handle.dispose();
      }
    },
    60_000,
  );
});
