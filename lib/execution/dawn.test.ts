// execution/dawn.test.ts — V4.11: Dawn-in-Bun through the library.
//
// The container proof: the SmallContainer job (the r3 evidence job,
// the same input the spike probe measured) runs its GPU sim through
// the library — createComputeBackend("dawn").run() — and the result
// is compared against the CPU oracle (simulateAll) with the banded
// comparison at tol 0.1 mm, as the probe measured (banded 0/0;
// raw output results-062.json, v4-compute branch only). The raw
// numbers now match the probe's too: under the B7 stock-top rule
// (6dddc6e — topMm = tallest CUT part's z_top
// 9.5 mm, never the suggested board thickness 10 mm) the library
// packs the same 3,521 segments the probe packed at topMm 9.5
// (re-measured v426r3gpupins; the pre-B7 pin counted the above-top
// rapids/arc heads at the board-thickness top).
//
// Requires the webgpu package + a computing Dawn adapter (lavapipe
// via mesa-vulkan-drivers on this VM). When the backend is absent
// the tests FAIL with the named install error — never skip
// silently: a missing GPU backend is a missing backend, not a
// passing test. Each test that acquires a device disposes it in a
// finally (device.destroy + navigator.gpu removal), or the test
// process hangs (docs-v4/spike-compute/SPIKE.md §2, v4-compute
// branch only; §§11–12 are in v4).

import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { prepareSim, simulateAll } from "./sim.ts";
import { runPrepass } from "./sim_prepass.ts";
import { compareGrids, compareGridsBanded, GPU_MAX_CLUSTER } from "./sim_gpu.ts";
import { createGpuSliceEngine } from "./sim_gpu_v2.ts";
import { acquireDawn, trivialDispatch } from "./dawn.ts";
import { createComputeBackend, detectBackend } from "./compute.ts";

/** The r3 evidence job (SmallContainer) — the same input the spike
 * probe measured. Read-only. */
const CONTAINER_JOB =
  "/home/hatch/workspace/v310r3-home/jobs/20261127-141856-real-container/job.json";

describe("Dawn backend detection + oracle rule", () => {
  test("detectBackend returns dawn under Bun with the webgpu package installed", () => {
    expect(detectBackend()).toBe("dawn");
  });

  test("createComputeBackend(cpu) throws — the CPU backend is a test oracle, not a runtime backend", () => {
    expect(() => createComputeBackend("cpu")).toThrow(/test oracle, not a runtime backend/);
  });
});

describe("Dawn device acquisition", () => {
  test("trivial dispatch writes back 42", async () => {
    const handle = await acquireDawn();
    try {
      const t = await trivialDispatch(handle.device);
      expect(t.value).toBe(42);
    } finally {
      handle.dispose();
    }
  });
});

describe("container GPU sim through the library", () => {
  test(
    "CPU oracle vs Dawn-via-compute-backend: banded 0/0 at tol 0.1 mm",
    async () => {
      const job = JSON.parse(readFileSync(CONTAINER_JOB, "utf8")) as Record<string, unknown>;
      const cpuPrep = prepareSim(job);
      const cpuT0 = performance.now();
      const cpuStats = simulateAll(cpuPrep);
      const cpuMs = performance.now() - cpuT0;

      const gpuPrep = prepareSim(job);
      const backend = createComputeBackend("dawn");
      try {
        const res = await backend.run({ prepared: gpuPrep });
        expect(res.heights).toBeDefined();
        const heights = res.heights!;
        expect(heights.length).toBe(5_760_000);
        // The library's packer produces 3,521 segments on this job —
        // the probe's count. Under the B7 stock-top rule (6dddc6e)
        // stockSpecFromJob sets topMm to the tallest CUT part's
        // z_top (9.5 mm), never the suggested board thickness
        // (10 mm) — the same top the probe's v4-compute ts/sim.ts
        // used. With topMm 9.5 the packer skips the rapids ending
        // at 9.5 and the first third of the helical arcs starting
        // at z=10 (116 segments the pre-B7 board-thickness top
        // packed). Measured on lavapipe, v426r3gpupins §0; the
        // provenance record is r3_gpu_segments_pin.test.ts. The
        // verdict criterion is the banded comparison, not the
        // segment count — the count is asserted here only to pin
        // the library's own packing.
        expect(res.segments).toBe(3521);
        // V4.20 Slice 3: the v2 kernel dispatches one
        // dispatchWorkgroups call per slice (8 slices on this
        // job), not one call for the whole job (the v1 kernel's
        // 1). The per-slice dispatch is §5.2. The staging fix
        // wave-splits a slice (§6.2): one dispatch per WAVE —
        // ceil(tiles / waveTileLimit) per slice — so the count
        // is the wave count (21 on this job), not 8. Equality
        // is also the no-bails bar (a bail + redo would add
        // dispatches).
        const ppWave = runPrepass(prepareSim(job));
        const dawnHandle = await acquireDawn();
        let expectedWaves = 0;
        try {
          const probeHandle = createGpuSliceEngine(ppWave, dawnHandle.device);
          try {
            for (const s of ppWave.slices) {
              let n = 0;
              for (const chunkIdx of s.dispatchChunks) {
                for (let t = 0; t < 256; t++) if (ppWave.bins.has(chunkIdx * 256 + t)) n++;
              }
              expectedWaves += Math.ceil(n / probeHandle.waveTileLimit);
            }
          } finally {
            probeHandle.dispose();
          }
        } finally {
          dawnHandle.dispose();
        }
        expect(expectedWaves).toBeGreaterThan(8);
        expect(res.dispatches).toBe(expectedWaves);

        const raw = compareGrids(heights, cpuPrep.grid.heights);
        const tol = 0.1;
        const banded = compareGridsBanded(
          heights,
          cpuPrep.grid.heights,
          cpuPrep.grid.nx,
          cpuPrep.grid.ny,
          tol,
        );
        const totalSeconds = gpuPrep.flat.totalSeconds;
        const gpuMs = res.ms ?? 0;
        console.log(
          `CONTAINER (library): ${cpuPrep.grid.nx * cpuPrep.grid.ny} cols, ${cpuPrep.flat.moves.length} moves, ` +
            `cpu ${cpuMs.toFixed(0)} ms (${cpuStats.loweredWrites} lowered writes) / ` +
            `gpu ${gpuMs.toFixed(0)} ms (${res.segments} segments, ${res.dispatches} dispatches, ` +
            `ratio vs motion ${(totalSeconds / (gpuMs / 1000)).toFixed(1)}x, adapter "${res.adapter}")`,
        );
        console.log(
          `CONTAINER equiv raw: ${raw.mismatches} mismatches, max abs diff ${raw.maxAbsDiffMm} mm; ` +
            `banded (tol ${tol} mm): survivors ${banded.mismatched} in ${banded.clusters} clusters, ` +
            `max cluster ${banded.maxCluster} (bar ${GPU_MAX_CLUSTER})`,
        );
        expect(banded.mismatched).toBe(0);
        expect(banded.clusters).toBe(0);
        expect(banded.maxCluster).toBe(0);
      } finally {
        backend.dispose();
      }
    },
    // The GPU run is slow on lavapipe under shared-VM load
    // (minutes on the extracted lavapipe, where the wave-split's
    // 21 dispatches each pay a dispatch + gather + readback) —
    // the 60 s bound it used to carry no longer fits.
    600_000,
  );
});
