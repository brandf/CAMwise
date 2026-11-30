// execution/sim_equiv.test.ts — V4.20 Slice 10 (§12.1): the equivalence
// suite. GPU vs the CPU oracle, banded 0/0 at tol 0.1 mm, on the five
// acceptance jobs. Container + synthetic + T-slot are covered by
// sim_gpu_v2.test.ts / sim_tslot.test.ts; this file covers the
// remaining three (machined, eight_parts, real_container_auto) live
// on the GPU, and Kookabus from the on-disk artifacts — the fixed
// GPU-built log replayed to grid.f32 (no fresh 19-min GPU run; the
// sim path hasn't changed since e57867f).
//
// The Kookabus GPU-built log's integrity replay FAILS (the filed
// double-single follow-up — f32 disc flips, ~130k entries). This
// suite does NOT assert it; it asserts the heights equivalence
// (banded 0/0), which is what the log's grid carries. The integrity
// replay on the Kookabus GPU log is the double-single follow-up's
// proof, not this suite's.
//
// Requires a computing Dawn adapter (lavapipe via
// mesa-vulkan-drivers on this VM). Each GPU test acquires a device
// and disposes it in a finally, or the test process hangs
// (dawn.test.ts).

import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { prepareSim } from "./sim.ts";
import { gridToHeights } from "./sim_grid.ts";
import { runPrepass } from "./sim_prepass.ts";
import { createSliceManager, createCpuSliceEngine, stepSlice } from "./sim_slices.ts";
import { simulateGpu } from "./sim_gpu_v2.ts";
import { compareGrids, compareGridsBanded } from "./sim_gpu.ts";
import { acquireDawn } from "./dawn.ts";

const JOBS_DIR = "docs-v4/bench/runs/jobs";
const KOOKABUS_SIM_DIR = "docs-v4/bench/runs/staging_proof_kookabus/sim";

/** GPU vs the CPU interval oracle, banded 0/0 at tol 0.1 mm (§12.1).
 * Both sides run on the PREPASS grid: the stock grid can be coarser
 * than the prepass grid (eight_parts: stock 0.1 mm, prepass 0.05 mm;
 * Kookabus: stock 0.1 mm, prepass 0.05 mm), and comparing a
 * prepass-grid GPU sim against a stock-grid CPU sim is a size
 * mismatch, not an equivalence failure. The CPU side is the slice
 * manager on the CPU engine (the same interval application as the
 * fresh sim, per slice). Raw diffs are reported alongside the
 * banded verdict, as §12.1 requires — but the raw max-abs-diff is
 * NOT asserted here: on these jobs whole runs of columns sit
 * exactly on an axis-aligned tool edge (the disc-flip mechanism),
 * so f32 vs f64 decides the column differently and the raw max
 * reaches the stock height (eight_parts: 30 mm = topMm; Kookabus:
 * 22 mm = topMm). The band test is the §12.1 verdict for exactly
 * this: every such column's height is present in the other grid's
 * 3x3 neighbourhood, so a real missed feature would survive the
 * band test and cluster — and none does (banded 0/0, max cluster
 * 0). The container's raw < 0.001 tripwire stays in its own test
 * (it holds there); it does not hold where moves run axis-aligned
 * to the grid. */
async function gpuVsOracleBanded(
  jobName: string,
  jobPath: string,
): Promise<{ rawMismatches: number; rawMaxAbsDiffMm: number; bandedMismatched: number; gpuMs: number }> {
  const job = JSON.parse(readFileSync(jobPath, "utf8")) as Record<string, unknown>;
  const cpuPrep = prepareSim(job);
  const cpuPp = runPrepass(cpuPrep);
  const cpuMan = createSliceManager(cpuPrep, cpuPp, createCpuSliceEngine(), { retainDeltaLog: false });
  while (stepSlice(cpuMan) !== null) {}
  const cpuHeights = gridToHeights(cpuMan.grid);
  const handle = await acquireDawn();
  try {
    const gpu = await simulateGpu(prepareSim(job), handle.device);
    const raw = compareGrids(gpu.heights, cpuHeights);
    const banded = compareGridsBanded(
      gpu.heights, cpuHeights,
      cpuMan.grid.nx, cpuMan.grid.ny, 0.1,
    );
    console.log(
      `${jobName} GPU vs CPU oracle: raw ${raw.mismatches} mismatches, ` +
        `max abs diff ${raw.maxAbsDiffMm} mm; banded survivors ${banded.mismatched} ` +
        `in ${banded.clusters} clusters, max cluster ${banded.maxCluster}; ` +
        `gpu ${gpu.ms.toFixed(0)} ms, ${gpu.dispatches} dispatches`,
    );
    expect(banded.mismatched).toBe(0);
    expect(banded.clusters).toBe(0);
    expect(banded.maxCluster).toBe(0);
    return {
      rawMismatches: raw.mismatches,
      rawMaxAbsDiffMm: raw.maxAbsDiffMm,
      bandedMismatched: banded.mismatched,
      gpuMs: gpu.ms,
    };
  } finally {
    handle.dispose();
  }
}

describe("equivalence suite (§12.1) — the five acceptance jobs", () => {
  test(
    "machined: GPU vs the CPU oracle, banded 0/0",
    async () => {
      await gpuVsOracleBanded("machined", `${JOBS_DIR}/machined/job.json`);
    },
    300_000,
  );

  test(
    "eight_parts: GPU vs the CPU oracle, banded 0/0",
    async () => {
      await gpuVsOracleBanded("eight_parts", `${JOBS_DIR}/eight_parts/job.json`);
    },
    300_000,
  );

  test(
    "real_container_auto: GPU vs the CPU oracle, banded 0/0",
    async () => {
      await gpuVsOracleBanded("real_container_auto", `${JOBS_DIR}/real_container_auto/job.json`);
    },
    300_000,
  );

  test(
    "kookabus (artifact): the replayed GPU-log grid vs the CPU oracle, banded 0/0",
    () => {
      // No GPU run here: the grid is the replay of the fixed
      // GPU-built delta.bin (gpudefect_replay_grid.ts), on disk
      // as grid.f32 + grid.json. The CPU oracle runs fresh.
      const meta = JSON.parse(
        readFileSync(`${KOOKABUS_SIM_DIR}/grid.json`, "utf8"),
      ) as { nx: number; ny: number; pitchMm: number; columns: number };
      const buf = readFileSync(`${KOOKABUS_SIM_DIR}/grid.f32`);
      const heights = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
      expect(heights.length).toBe(meta.columns);
      expect(heights.length).toBe(meta.nx * meta.ny);
      const job = JSON.parse(
        readFileSync(`${JOBS_DIR}/kookabus/job.json`, "utf8"),
      ) as Record<string, unknown>;
      const cpuPrep = prepareSim(job);
      // The CPU oracle runs on the PREPASS grid (see the helper
      // above): the stock grid is 4800×1600 @ 0.1 mm, the log's
      // grid is 9600×3200 @ 0.05 mm.
      const cpuPp = runPrepass(cpuPrep);
      const cpuMan = createSliceManager(cpuPrep, cpuPp, createCpuSliceEngine(), { retainDeltaLog: false });
      while (stepSlice(cpuMan) !== null) {}
      const cpuGrid = cpuMan.grid;
      expect(cpuGrid.nx).toBe(meta.nx);
      expect(cpuGrid.ny).toBe(meta.ny);
      const cpuHeights = gridToHeights(cpuGrid);
      const raw = compareGrids(heights, cpuHeights);
      const banded = compareGridsBanded(
        heights, cpuHeights,
        meta.nx, meta.ny, 0.1,
      );
      console.log(
        `kookabus (artifact) GPU-log grid vs CPU oracle: raw ${raw.mismatches} mismatches, ` +
          `max abs diff ${raw.maxAbsDiffMm} mm; banded survivors ${banded.mismatched} ` +
          `in ${banded.clusters} clusters, max cluster ${banded.maxCluster}`,
      );
      expect(banded.mismatched).toBe(0);
      expect(banded.clusters).toBe(0);
      expect(banded.maxCluster).toBe(0);
    },
    600_000,
  );
});
