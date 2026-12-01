// execution/sim_raycast.test.ts — V4.20 Slice 9 (§15.2): the GPU
// ray-caster over the interval lists.
//
// What this pins:
//   - the CPU reference march: top-face, side-face, bottom-face
//     and void-underside hits; unallocated chunks read as solid
//     stock; a thin wall is not tunnelled through at a grazing
//     angle; the shadow march darkens a floor in a wall's shadow
//     and leaves it lit from the other side.
//   - the GPU shader agrees with the CPU reference on the same
//     grid (the §12 visual test): depth + color within tolerance
//     on a synthetic grid AND on the bench container.
//   - the zero-copy path: the ray-caster reads the GPU engine's
//     own planes + chunkMeta buffers (simBuffers()) — no upload,
//     no copy — and agrees with the CPU frame of the readback
//     grid.
//   - the depth encoding: window-space [0, 1] from the same
//     perspective divide three.js applies (a miss writes 1.0).
//
// Requires a computing Dawn adapter (lavapipe via
// mesa-vulkan-drivers on this VM) for the GPU tests. Each GPU
// test acquires a device and disposes it in a finally, or the
// test process hangs (dawn.test.ts).

import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import {
  createSimGrid, allocateChunk, CHUNK_COLUMNS,
} from "./sim_grid.ts";
import type { SimGrid } from "./sim_grid.ts";
import type { StockSpec } from "./sim.ts";
import { prepareSim, simulateAllIntervals } from "./sim.ts";
import { runPrepass } from "./sim_prepass.ts";
import { createSliceManager, runAllSlicesAsync } from "./sim_slices.ts";
import { createGpuSliceEngine } from "./sim_gpu_v2.ts";
import { acquireDawn } from "./dawn.ts";
import {
  orbitCamera, raycastFrameCpu, traceRayCpu, shadeHitCpu,
  compareFrames, createRaycaster, uploadSimGrid, chunkAllocArray,
  windowDepth,
} from "./sim_raycast.ts";
import type { RaycastCamera } from "./sim_raycast.ts";

const BENCH_CONTAINER_JOB = "docs-v4/bench/runs/jobs/container/job.json";

/** A 256×256-column stock (one chunk), pitch 0.1 mm, top 10 mm. */
function stock256(topMm = 10, pitchMm = 0.1): SimGrid {
  const stock: StockSpec = {
    x_min: 0, y_min: 0, x_mm: 256 * pitchMm, y_mm: 256 * pitchMm,
    top_mm: topMm, suggested_thickness_mm: null,
  };
  return createSimGrid(stock, pitchMm, 256, 256);
}

/** Fill a Tier 0 chunk's hi0 plane from a per-column function. */
function fillTier0(grid: SimGrid, fn: (i: number, j: number) => number): void {
  const chunk = allocateChunk(grid, 0, 0, 0);
  for (let j = 0; j < 256; j++) {
    for (let i = 0; i < 256; i++) {
      chunk.planes[0][j * 256 + i] = fn(i, j);
    }
  }
}

/** A camera above the stock, looking down at 45° elevation from
 * the +X side, at a distance that frames the whole stock. */
function topCamera(grid: SimGrid, width: number, height: number): RaycastCamera {
  return orbitCamera(grid, 0, 45, 60, 50, width, height);
}

describe("CPU reference march", () => {
  test("a pocket floor and the flat top hit with +Z normals", () => {
    const grid = stock256();
    // A rectangular pocket (columns 100..155 × 100..155) cut to 5.
    fillTier0(grid, (i, j) => (i >= 100 && i < 156 && j >= 100 && j < 156 ? 5 : 10));
    const cam = topCamera(grid, 160, 120);
    const frame = raycastFrameCpu(grid, cam, 160, 120);
    // The centre pixel looks at the pocket centre (12.8, 12.8).
    // Every pixel that lands on the pocket must be deeper (further
    // from the camera) than a flat-top pixel at the same screen
    // row — and the pocket's centre pixel must hit z = 5.
    const dir = [0, 0, -1] as [number, number, number];
    // Straight down through the pocket centre (column 128, 128).
    const hitPocket = traceRayCpu(grid, [12.8, 12.8, 20], dir, 100);
    expect(hitPocket.hit).toBe(true);
    expect(Math.abs(hitPocket.t - 15)).toBeLessThan(1e-6);
    expect(hitPocket.normal).toEqual([0, 0, 1]);
    // Straight down through the flat (column 10, 10).
    const hitFlat = traceRayCpu(grid, [1, 1, 20], dir, 100);
    expect(hitFlat.hit).toBe(true);
    expect(Math.abs(hitFlat.t - 10)).toBeLessThan(1e-6);
    expect(hitFlat.normal).toEqual([0, 0, 1]);
    // The frame has both depths present (a near flat band and a
    // farther pocket band) — the pocket is visible, not skipped.
    let minD = Infinity;
    let maxD = -Infinity;
    for (let k = 0; k < frame.depth.length; k++) {
      if (frame.depth[k] < 1) {
        if (frame.depth[k] < minD) minD = frame.depth[k];
        if (frame.depth[k] > maxD) maxD = frame.depth[k];
      }
    }
    expect(maxD).toBeGreaterThan(minD);
    expect(frame.depth.every((d) => d <= 1)).toBe(true);
  });

  test("an unallocated chunk reads as solid stock", () => {
    const grid = stock256(); // no chunk allocated at all
    const hit = traceRayCpu(grid, [12.8, 12.8, 20], [0, 0, -1], 100);
    expect(hit.hit).toBe(true);
    expect(Math.abs(hit.t - 10)).toBeLessThan(1e-6);
    expect(hit.normal).toEqual([0, 0, 1]);
    // A ray from the side hits the stock's side face.
    const side = traceRayCpu(grid, [-10, 12.8, 5], [1, 0, 0], 100);
    expect(side.hit).toBe(true);
    expect(Math.abs(side.t - 10)).toBeLessThan(1e-6);
    expect(side.normal).toEqual([-1, 0, 0]);
    // A ray from below hits the bottom face.
    const below = traceRayCpu(grid, [12.8, 12.8, -10], [0, 0, 1], 100);
    expect(below.hit).toBe(true);
    expect(Math.abs(below.t - 10)).toBeLessThan(1e-6);
    expect(below.normal).toEqual([0, 0, -1]);
    // A ray that misses the box entirely misses.
    const miss = traceRayCpu(grid, [12.8, 12.8, 20], [0, 0, 1], 100);
    expect(miss.hit).toBe(false);
  });

  test("a one-column wall is not tunnelled through at a grazing angle", () => {
    const grid = stock256();
    // Pockets (hi 0) everywhere except column i = 128 (a wall at
    // hi 10, one column wide) — a grazing ray crossing it must hit.
    fillTier0(grid, (i) => (i === 128 ? 10 : 0));
    // A shallow ray from the -X side, just above the pockets,
    // crossing the wall column: it must hit the wall's side or top,
    // never pass through to the far pocket.
    const hit = traceRayCpu(grid, [-5, 12.8, 1], [1, 0, 0.05], 100);
    expect(hit.hit).toBe(true);
    // The hit is on the wall column (x ≈ 12.8 mm, the wall's
    // column spans 12.8..12.9 mm).
    const hitX = -5 + hit.t * 1;
    expect(hitX).toBeGreaterThanOrEqual(12.8 - 1e-6);
    expect(hitX).toBeLessThan(12.9 + 1e-6);
  });

  test("a T-slot roof renders its top and its underside", () => {
    const grid = stock256();
    // Tier 2 chunk: every column is [0, 3] + [7, 10] — a channel
    // void (3, 7) under a roof. (A real T-slot's channel is local;
    // the march's interval test is the same for a full-width one.)
    const chunk = allocateChunk(grid, 0, 0, 2);
    for (let c = 0; c < CHUNK_COLUMNS; c++) {
      chunk.planes[0][c] = 0; // lo0
      chunk.planes[1][c] = 3; // hi0
      chunk.planes[2][c] = 7; // lo1
      chunk.planes[3][c] = 10; // hi1
    }
    // From above: the roof top (z = 10, +Z).
    const above = traceRayCpu(grid, [12.8, 12.8, 20], [0, 0, -1], 100);
    expect(above.hit).toBe(true);
    expect(Math.abs(above.t - 10)).toBeLessThan(1e-6);
    expect(above.normal).toEqual([0, 0, 1]);
    // From below, through the channel void: the roof's underside
    // (z = 7, −Z). The ray enters the box through the bottom face
    // at a column whose bottom interval is [0, 3] — so it hits
    // the bottom face first at z = 0... instead aim the ray
    // through the void: start it INSIDE the void (the march's
    // entry is the box bottom, so use a column with no bottom
    // interval). Rebuild: slot 0 is the roof only.
    const grid2 = stock256();
    const chunk2 = allocateChunk(grid2, 0, 0, 2);
    for (let c = 0; c < CHUNK_COLUMNS; c++) {
      chunk2.planes[0][c] = 7; // lo0
      chunk2.planes[1][c] = 10; // hi0
      chunk2.planes[2][c] = 10; // lo1 (empty slot)
      chunk2.planes[3][c] = 0; // hi1 (empty slot)
    }
    const below = traceRayCpu(grid2, [12.8, 12.8, -10], [0, 0, 1], 100);
    expect(below.hit).toBe(true);
    expect(Math.abs(below.t - 17)).toBeLessThan(1e-6);
    expect(below.normal).toEqual([0, 0, -1]);
  });

  test("the shadow march darkens a floor in a wall's shadow", () => {
    const grid = stock256();
    // Left half a wall (hi 10), right half a floor (hi 5).
    fillTier0(grid, (i) => (i < 128 ? 10 : 5));
    // Light from the left and above: the floor just right of the
    // wall is in the wall's shadow; the same floor lit from the
    // right is not. The wall rises 5 mm above the floor and the
    // light is at 45°, so the shadow extends 5 mm right of the
    // wall edge (x = 12.8) — the hit at x = 14 is inside it.
    const hit = traceRayCpu(grid, [14, 12.8, 20], [0, 0, -1], 100);
    expect(hit.hit).toBe(true);
    const shadowed = shadeHitCpu(grid, hit, [14, 12.8, 20], [0, 0, -1], {
      lightDir: [-0.7, 0, 0.7], ambient: 0.35, shadowBias: 0.02, shadowMaxDist: 50, maxSteps: 100000,
    });
    const lit = shadeHitCpu(grid, hit, [14, 12.8, 20], [0, 0, -1], {
      lightDir: [0.7, 0, 0.7], ambient: 0.35, shadowBias: 0.02, shadowMaxDist: 50, maxSteps: 100000,
    });
    // Same hit, same diffuse geometry — the shadowed shade is
    // strictly darker (the shadow factor is 0.25 on the diffuse).
    expect(shadowed[0]).toBeLessThan(lit[0]);
    expect(shadowed[0]).toBeGreaterThan(0);
  });

  test("window depth matches the perspective divide", () => {
    // A hit 100 mm in front of the camera (viewZ = -100) at
    // near 1 / far 10000: window depth ≈ 0.99 (near the far end).
    const d = windowDepth(-100, 1, 10000);
    expect(d).toBeGreaterThan(0.9);
    expect(d).toBeLessThan(1);
    expect(windowDepth(-1, 1, 10000)).toBeCloseTo(0, 6);
    expect(windowDepth(-10000, 1, 10000)).toBeCloseTo(1, 6);
  });
});

describe("GPU vs CPU visual test (§12)", () => {
  test("synthetic pocket + T-slot grid: GPU agrees with CPU", async () => {
    const grid = stock256();
    const chunk = allocateChunk(grid, 0, 0, 2);
    for (let j = 0; j < 256; j++) {
      for (let i = 0; i < 256; i++) {
        const c = j * 256 + i;
        const pocket = i >= 100 && i < 156 && j >= 100 && j < 156;
        const roof = i >= 180 && i < 220 && j >= 60 && j < 100;
        if (roof) {
          chunk.planes[0][c] = 0;
          chunk.planes[1][c] = 3;
          chunk.planes[2][c] = 7;
          chunk.planes[3][c] = 10;
        } else {
          chunk.planes[0][c] = 0;
          chunk.planes[1][c] = pocket ? 5 : 10;
          chunk.planes[2][c] = 10;
          chunk.planes[3][c] = 0;
        }
      }
    }
    const handle = await acquireDawn();
    try {
      const buffers = uploadSimGrid(handle.device, grid);
      const cam = topCamera(grid, 160, 120);
      const ray = createRaycaster(handle.device, buffers, cam, 160, 120);
      try {
        const gpu = await ray.render();
        const cpu = raycastFrameCpu(grid, cam, 160, 120);
        const cmp = compareFrames(gpu, cpu, 160, 120);
        // The count bars (≤ 0.1% of pixels) are the bar; the max
        // color diff is bounded by a hit-vs-miss flip
        // (|stock − background| ≈ 0.66) on silhouette-edge rays.
        expect(cmp.depthOverTol).toBeLessThanOrEqual(20);
        expect(cmp.maxDepthDiff).toBeLessThan(0.05);
        expect(cmp.colorOverTol).toBeLessThanOrEqual(20);
        expect(cmp.maxColorDiff).toBeLessThan(0.7);
      } finally {
        ray.dispose();
        buffers.planes.destroy();
        buffers.chunkMeta.destroy();
        buffers.chunkAlloc.destroy();
      }
    } finally {
      handle.dispose();
    }
  }, 120000);

  test("bench container: GPU agrees with CPU", async () => {
    const job = JSON.parse(readFileSync(BENCH_CONTAINER_JOB, "utf8")) as Record<string, unknown>;
    const { grid } = simulateAllIntervals(prepareSim(job));
    const handle = await acquireDawn();
    try {
      const buffers = uploadSimGrid(handle.device, grid);
      const cam = orbitCamera(grid, 30, 40, 260, 50, 160, 120);
      const ray = createRaycaster(handle.device, buffers, cam, 160, 120);
      try {
        const gpu = await ray.render();
        const cpu = raycastFrameCpu(grid, cam, 160, 120);
        const cmp = compareFrames(gpu, cpu, 160, 120);
        expect(cmp.depthOverTol).toBeLessThanOrEqual(20);
        expect(cmp.maxDepthDiff).toBeLessThan(0.05);
        expect(cmp.colorOverTol).toBeLessThanOrEqual(20);
        expect(cmp.maxColorDiff).toBeLessThan(0.7);
      } finally {
        ray.dispose();
        buffers.planes.destroy();
        buffers.chunkMeta.destroy();
        buffers.chunkAlloc.destroy();
      }
    } finally {
      handle.dispose();
    }
  }, 300000);

  // Timeout 600 s (was 300 s): the ray-cast render of the full
  // container GPU sim exceeds 300 s on lavapipe 24.0.5 (see the
  // staging-entries note in sim_gpu_v2.test.ts — the environment is
  // slower, the engine is correct). Measured Dec 1 2026.
  test("zero-copy: the ray-caster reads the GPU engine's own buffers", async () => {
    const job = JSON.parse(readFileSync(BENCH_CONTAINER_JOB, "utf8")) as Record<string, unknown>;
    const prep = prepareSim(job);
    const pp = runPrepass(prep);
    const handle = await acquireDawn();
    try {
      const gpuHandle = createGpuSliceEngine(pp, handle.device);
      try {
        const manager = createSliceManager(prep, pp, gpuHandle.engine);
        await runAllSlicesAsync(manager);
        await handle.device.queue.onSubmittedWorkDone();
        await gpuHandle.readbackGrid();
        // The engine's live buffers (zero-copy) + the allocation
        // signal built from the manager's grid.
        const live = gpuHandle.simBuffers();
        const alloc = chunkAllocArray(manager.grid);
        const allocBuf = handle.device.createBuffer({
          size: alloc.byteLength,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        });
        handle.device.queue.writeBuffer(allocBuf, 0, alloc);
        const cam = orbitCamera(manager.grid, 30, 40, 260, 50, 160, 120);
        const ray = createRaycaster(handle.device, {
          planes: live.planes, chunkMeta: live.chunkMeta, chunkAlloc: allocBuf,
          chunksX: live.chunksX, chunksY: live.chunksY, nx: live.nx, ny: live.ny,
          pitchMm: live.pitchMm, x0: live.x0, y0: live.y0, topMm: live.topMm,
        }, cam, 160, 120);
        try {
          const gpu = await ray.render();
          const cpu = raycastFrameCpu(manager.grid, cam, 160, 120);
          const cmp = compareFrames(gpu, cpu, 160, 120);
          expect(cmp.depthOverTol).toBeLessThanOrEqual(20);
          expect(cmp.maxDepthDiff).toBeLessThan(0.05);
          expect(cmp.colorOverTol).toBeLessThanOrEqual(20);
          expect(cmp.maxColorDiff).toBeLessThan(0.7);
        } finally {
          ray.dispose();
          allocBuf.destroy();
        }
      } finally {
        gpuHandle.dispose();
      }
    } finally {
      handle.dispose();
    }
  }, 600000);
});
