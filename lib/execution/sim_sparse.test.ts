// execution/sim_sparse.test.ts — V4.20 Slice 8 (§8.3): the sparse
// chunk grid + single pitch, and the dense-pack measurement's
// unit-test half (the wall benchmark lives in
// docs-v4/bench/slice8_dense_sheet.ts).
//
// What this pins:
//   - sparse allocation is real memory: unallocated chunks cost
//     only their index entry; the accounted bytes are measured,
//     not asserted from the spec's table.
//   - pitch selection on the real jobs (container, eight_parts,
//     Kookabus all stay 0.05 mm) and the forcing case (a 4×8
//     raster forces exactly 0.4 mm by exact doubling — a slot's
//     chunk strip is one chunk tall, so the parent count halves,
//     not quarters, per doubling).
//   - detail loss: a doubled eight_parts (forces 0.1 mm) run on
//     the GPU at 0.05 mm (forced) vs 0.1 mm (chosen) — the
//     heights agree outside the one-column edge halo at the
//     0.1 mm band, so the only loss is edge position ≤ pitch/2.
//   - the binding limit: a forced-0.05 mm job whose planes exceed
//     the device's maxStorageBufferBindingSize (128 MB on
//     lavapipe) refuses at engine creation with the named size
//     error — the full sheet at 0.05/0.1 mm cannot run direct,
//     which is why the benchmark extrapolates those walls from a
//     measured rate instead of asserting them.

import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { prepareSim, MAX_COLUMNS } from "./sim.ts";
import {
  runPrepass,
} from "./sim_prepass.ts";
import type { PrepassResult } from "./sim_prepass.ts";
import {
  allocatedChunkCount, allocatedColumns, allocatedPlanesBytes,
  denseGridBytes, gridIndexBytes, gridMemoryBytes, gridToHeights, CHUNK_COLUMNS,
} from "./sim_grid.ts";
import { tileJob } from "./sim_tiling.ts";
import { acquireDawn } from "./dawn.ts";
import {
  createGpuSliceEngine,
} from "./sim_gpu_v2.ts";
import { createSliceManager, stepSliceAsync } from "./sim_slices.ts";
import type { ToolpathsIn } from "./moves.ts";

const BENCH_CONTAINER_JOB = "docs-v4/bench/runs/jobs/container/job.json";
const EIGHT_PARTS_JOB = "docs-v4/bench/runs/jobs/eight_parts/job.json";
const KOOKABUS_JOB = "docs-v4/bench/runs/jobs/kookabus/job.json";

function syntheticJob(
  operations: ToolpathsIn["operations"],
  material: { x: number; y: number; thickness: number },
): Record<string, unknown> {
  const moves = operations.reduce((n, op) => n + op.moves.length, 0);
  return {
    parts: [{ z_top: 10 }],
    material: { thickness: 10 },
    suggested_material: material,
    tool_plan: {
      chosen: "A",
      plans: [{ id: "A", tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35 }] }],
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
): ToolpathsIn["operations"][number] {
  return {
    operation: "pocket", layer: "L1", tool_id: toolId,
    feed_mm_s: 10, plunge_mm_s: 5, spindle_rpm: 20000,
    pass: { kind: "rough", stepdown_index: null },
    side: "top",
    moves: [
      { t: "rapid", x: from[0], y: from[1], z: 15 },
      { t: "feed", x: from[0], y: from[1], z },
      { t: "feed", x: to[0], y: to[1], z },
      { t: "rapid", x: to[0], y: to[1], z: 15 },
    ],
  };
}

/** Run the GPU engine directly (no seek-data build — the
 * benchmark/detail path skips buildSeekDataFromManager, which
 * materialises the whole log as JS objects). Returns the
 * heights + the wall split. */
async function runEngineDirect(
  prep: ReturnType<typeof prepareSim>,
  pp: ReturnType<typeof runPrepass>,
  device: GPUDevice,
  opts: { retainDeltaLog?: boolean } = {},
): Promise<{ heights: Float32Array; gpuMs: number; readbackMs: number; dispatches: number; retainedSlices: number; totalEntries: number }> {
  const handle = createGpuSliceEngine(pp, device);
  try {
    const manager = createSliceManager(prep, pp, handle.engine, { retainDeltaLog: opts.retainDeltaLog });
    const t0 = performance.now();
    let outcome;
    while ((outcome = await stepSliceAsync(manager)) !== null) { /* driven to completion */ }
    await device.queue.onSubmittedWorkDone();
    const gpuMs = performance.now() - t0;
    const readbackMs = await handle.readbackGrid();
    return {
      heights: gridToHeights(pp.grid),
      gpuMs, readbackMs, dispatches: handle.dispatches(),
      retainedSlices: manager.deltaEntries.length,
      totalEntries: manager.totalEntries,
    };
  } finally {
    handle.dispose();
  }
}

describe("sparse grid memory (§8.3)", () => {
  test("accounted bytes: planes are allocated chunks only, index is ~9 B/chunk", () => {
    for (const [name, path] of [
      ["container", BENCH_CONTAINER_JOB],
      ["eight_parts", EIGHT_PARTS_JOB],
      ["kookabus", KOOKABUS_JOB],
    ] as const) {
      const job = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
      const prep = prepareSim(job);
      const pp = runPrepass(prep);
      const g = pp.grid;
      // Every allocated chunk is Tier 0 here: one plane of 256 KB.
      expect(allocatedPlanesBytes(g)).toBe(allocatedChunkCount(g) * CHUNK_COLUMNS * 4);
      // The index: one pointer (8 B) + one tier byte per chunk.
      expect(gridIndexBytes(g)).toBe(g.chunks.length * 9);
      expect(gridMemoryBytes(g)).toBe(allocatedPlanesBytes(g) + gridIndexBytes(g));
      // Unallocated chunks cost nothing in planes.
      expect(g.chunks.length - allocatedChunkCount(g)).toBeGreaterThanOrEqual(0);
      console.log(
        `${name}: pitch ${pp.pitchMm} mm, chunks ${allocatedChunkCount(g)}/${g.chunks.length}, ` +
        `planes ${(allocatedPlanesBytes(g) / 1e6).toFixed(1)} MB, index ${(gridIndexBytes(g) / 1024).toFixed(1)} KB, ` +
        `dense would be ${(denseGridBytes(g) / 1e6).toFixed(1)} MB`,
      );
    }
  });

  test("a sparse job on a 4×8 sheet allocates a handful of chunks", () => {
    // Two slots across a 2438×1219 sheet. Measured, not assumed:
    // the second slot straddles a chunk-row boundary, so the fine
    // pass sees 474 intersected chunks (31.1M columns, over the
    // cap) and the pitch forces to 0.1 mm — 158 of 4,608 chunks
    // allocated, the rest unallocated sentinels.
    const ops = [lineOp("EM6.35", 5, [10, 60], [2010, 60]), lineOp("EM6.35", 5, [10, 600], [2010, 600])];
    const job = syntheticJob(ops, { x: 2438, y: 1219, thickness: 10 });
    const prep = prepareSim(job);
    const pp = runPrepass(prep);
    const g = pp.grid;
    expect(pp.pitchMm).toBe(0.1);
    expect(g.chunks.length).toBe(96 * 48);
    expect(allocatedChunkCount(g)).toBeLessThan(400);
    expect(allocatedColumns(g)).toBeLessThanOrEqual(MAX_COLUMNS);
    // The index for the whole sheet is ~41 KB of pointers + 4.6 KB
    // of tier table — the spec's "~18 KB" counts the tier table
    // only; the pointer array is the implementation's extra ~8 B
    // per chunk (still negligible next to the planes).
    expect(gridIndexBytes(g)).toBeLessThan(200 * 1024);
    // Sparse beats dense by an order of magnitude here.
    expect(gridMemoryBytes(g)).toBeLessThan(denseGridBytes(g) / 10);
    console.log(
      `sparse 4×8: chunks ${allocatedChunkCount(g)}/${g.chunks.length}, ` +
      `memory ${(gridMemoryBytes(g) / 1e6).toFixed(1)} MB vs dense ${(denseGridBytes(g) / 1e6).toFixed(0)} MB`,
    );
  });

  test("chunk quantisation: a fully-covered sheet costs MORE than dense", () => {
    // A pocket covering a whole 20×20 stock: all 4 chunks
    // allocated, each a whole 256×256 columns — 1 MB of planes
    // for a 640 KB dense grid. Sparse wins only when most chunks
    // are unallocated; the overhead is bounded (one chunk).
    const ops = [
      lineOp("EM6.35", 5, [1, 1], [19, 1]),
      lineOp("EM6.35", 5, [1, 10], [19, 10]),
      lineOp("EM6.35", 5, [1, 19], [19, 19]),
    ];
    const job = syntheticJob(ops, { x: 20, y: 20, thickness: 10 });
    const prep = prepareSim(job);
    const pp = runPrepass(prep);
    const g = pp.grid;
    expect(allocatedChunkCount(g)).toBe(g.chunks.length);
    expect(allocatedPlanesBytes(g)).toBeGreaterThan(denseGridBytes(g));
    expect(allocatedPlanesBytes(g)).toBeLessThan(denseGridBytes(g) * 2);
  });
});

describe("pitch selection on the real jobs (§8.3)", () => {
  test("container, eight_parts and Kookabus all stay at 0.05 mm", () => {
    for (const [name, path, maxCols] of [
      ["container", BENCH_CONTAINER_JOB, 13_000_000],
      ["eight_parts", EIGHT_PARTS_JOB, 15_000_000],
      ["kookabus", KOOKABUS_JOB, 17_000_000],
    ] as const) {
      const job = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
      const prep = prepareSim(job);
      const pp = runPrepass(prep);
      expect(pp.pitchMm).toBe(0.05);
      expect(pp.pitchForced).toBe(false);
      expect(allocatedColumns(pp.grid)).toBeLessThanOrEqual(MAX_COLUMNS);
      expect(allocatedColumns(pp.grid)).toBeLessThan(maxCols);
      console.log(`${name}: pitch ${pp.pitchMm} mm, allocated columns ${allocatedColumns(pp.grid).toLocaleString()}`);
    }
  });

  test("a 4×8 raster forces exactly 0.4 mm by exact doubling", () => {
    // The pre-pass test's raster (20 slots across a 4×8 sheet):
    // ~3,800 fine chunks intersected. A horizontal slot's chunk
    // strip is one chunk tall, so the parent count halves (not
    // quarters) per doubling: 0.05 mm → 249M columns, 0.1 mm →
    // 124M, 0.2 mm → 63M, 0.4 mm → ~19M (under the cap).
    const ops: ToolpathsIn["operations"] = [];
    for (let k = 0; k < 20; k++) {
      const y = 60 + k * 60;
      ops.push(lineOp("EM6.35", 5, [10, y], [2428, y]));
    }
    const job = syntheticJob(ops, { x: 2438, y: 1219, thickness: 10 });
    const prep = prepareSim(job);
    const pp = runPrepass(prep);
    expect(pp.pitchMm).toBe(0.4);
    expect(pp.pitchForced).toBe(false);
    expect(Math.log2(pp.pitchMm / 0.05) % 1).toBe(0);
    expect(allocatedColumns(pp.grid)).toBeLessThanOrEqual(MAX_COLUMNS);
    expect(pp.fineChunksIntersected).toBeGreaterThan(3000);
    console.log(
      `4×8 raster: pitch ${pp.pitchMm} mm, fine chunks ${pp.fineChunksIntersected}, ` +
      `allocated chunks ${allocatedChunkCount(pp.grid)}, allocated columns ${allocatedColumns(pp.grid).toLocaleString()}`,
    );
  });
});

describe("retainDeltaLog (§9.4)", () => {
  test("a wall-only run drops the log but keeps the heights and the totals", async () => {
    const dawn = await acquireDawn();
    try {
      const job = JSON.parse(readFileSync("/home/hatch/workspace/v310r3-home/jobs/20261127-141856-real-container/job.json", "utf8")) as Record<string, unknown>;
      const prep = prepareSim(job);
      const pp = runPrepass(prep);
      const kept = await runEngineDirect(prep, pp, dawn.device);
      // A second run needs a fresh pre-pass (the first run mutated
      // the grid in place).
      const prep2 = prepareSim(job);
      const pp2 = runPrepass(prep2);
      const dropped = await runEngineDirect(prep2, pp2, dawn.device, { retainDeltaLog: false });
      // Same heights, bit for bit.
      expect(dropped.heights.length).toBe(kept.heights.length);
      let maxDiff = 0;
      for (let i = 0; i < kept.heights.length; i++) {
        maxDiff = Math.max(maxDiff, Math.abs(dropped.heights[i] - kept.heights[i]));
      }
      expect(maxDiff).toBe(0);
      expect(dropped.dispatches).toBe(kept.dispatches);
      // The dropped run retains nothing; the kept run retains one
      // entry array per slice — and the totals agree either way.
      expect(dropped.retainedSlices).toBe(0);
      expect(kept.retainedSlices).toBe(pp.slices.length);
      expect(dropped.totalEntries).toBe(kept.totalEntries);
      expect(dropped.totalEntries).toBeGreaterThan(0);
      console.log(
        `retainDeltaLog: ${pp.slices.length} slices, ${kept.totalEntries.toLocaleString()} entries, ` +
        `kept ${kept.retainedSlices} slice arrays vs dropped ${dropped.retainedSlices} — heights identical`,
      );
    } finally {
      dawn.dispose();
    }
  }, 120000);
});

describe("staging binding limit (§8.3)", () => {
  /** The largest slice's dispatched tile count — the same quantity
   * createGpuSliceEngine sizes the staging buffer from (§6.2). */
  function maxDispatchTiles(pp: PrepassResult): number {
    let max = 0;
    for (const s of pp.slices) {
      let n = 0;
      for (const chunkIdx of s.dispatchChunks) {
        for (let t = 0; t < 256; t++) if (pp.bins.has(chunkIdx * 256 + t)) n++;
      }
      if (n > max) max = n;
    }
    return max;
  }

  test("bench container + Kookabus refuse at 30 s slices: staging over the 128 MB binding limit", async () => {
    const dawn = await acquireDawn();
    try {
      for (const [name, file] of [
        ["bench container", "docs-v4/bench/runs/jobs/container/job.json"],
        ["kookabus", "docs-v4/bench/runs/jobs/kookabus/job.json"],
      ] as const) {
        const job = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
        const prep = prepareSim(job);
        const pp = runPrepass(prep);
        const stagingBytes = maxDispatchTiles(pp) * 8200; // Tier 0 stride
        expect(stagingBytes).toBeGreaterThan(dawn.device.limits.maxStorageBufferBindingSize);
        expect(() => createGpuSliceEngine(pp, dawn.device)).toThrow(/staging buffer.*over the device's max storage buffer/);
        console.log(
          `${name}: 30 s slices, largest dispatch ${maxDispatchTiles(pp).toLocaleString()} tiles, ` +
          `staging ${(stagingBytes / 1e6).toFixed(1)} MB > 128 MB limit — refuses`,
        );
      }
    } finally {
      dawn.dispose();
    }
  });

  test("the same jobs fit at 10 s slices (shorter slices shrink the largest dispatch set)", async () => {
    const dawn = await acquireDawn();
    try {
      for (const [name, file] of [
        ["bench container", "docs-v4/bench/runs/jobs/container/job.json"],
        ["kookabus", "docs-v4/bench/runs/jobs/kookabus/job.json"],
      ] as const) {
        const job = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
        const prep = prepareSim(job);
        const pp = runPrepass(prep, { sliceCutSeconds: 10 });
        const stagingBytes = maxDispatchTiles(pp) * 8200;
        expect(stagingBytes).toBeLessThanOrEqual(dawn.device.limits.maxStorageBufferBindingSize);
        const handle = createGpuSliceEngine(pp, dawn.device);
        handle.dispose();
        console.log(
          `${name}: 10 s slices, ${pp.slices.length} slices, largest dispatch ${maxDispatchTiles(pp).toLocaleString()} tiles, ` +
          `staging ${(stagingBytes / 1e6).toFixed(1)} MB — engine creates`,
        );
      }
    } finally {
      dawn.dispose();
    }
  });
});

describe("dense-pack detail loss (§8.3 + §12.2)", () => {
  test("doubled eight_parts: 0.1 mm vs 0.05 mm agree outside the edge halo", async () => {
    // Two copies of eight_parts side by side (1160×110 stock):
    // 440 fine chunks → 28.8M columns at 0.05 mm, over the cap,
    // so the pitch forces to 0.1 mm (7.2M columns). The same job
    // at forced 0.05 mm is the detail reference.
    const job = JSON.parse(readFileSync(EIGHT_PARTS_JOB, "utf8")) as Record<string, unknown>;
    const doubled = tileJob(job, 2, 1);
    const handle = await acquireDawn();
    try {
      const prep = prepareSim(doubled);
      const ppCoarse = runPrepass(prep);
      expect(ppCoarse.pitchMm).toBe(0.1);
      const coarse = await runEngineDirect(prep, ppCoarse, handle.device);
      const ppFine = runPrepass(prep, { forcePitchMm: 0.05 });
      expect(ppFine.pitchMm).toBe(0.05);
      expect(ppFine.pitchForced).toBe(true);
      const fine = await runEngineDirect(prep, ppFine, handle.device);
      console.log(
        `doubled eight_parts: coarse 0.1 mm gpu ${coarse.gpuMs.toFixed(0)} ms / ` +
        `fine 0.05 mm gpu ${fine.gpuMs.toFixed(0)} ms, dispatches ${coarse.dispatches}/${fine.dispatches}`,
      );

      // Compare: each coarse column covers exactly 2×2 fine
      // columns. A coarse column is in the edge halo when its
      // four fine children disagree by > 0.1 mm (the cut edge
      // passes through it) — there the pitch moves the edge by
      // up to half a pitch, which is expected, not a loss.
      const nxC = ppCoarse.grid.nx;
      const nyC = ppCoarse.grid.ny;
      const nxF = ppFine.grid.nx;
      const topMm = ppCoarse.grid.topMm;
      expect(nxF).toBe(nxC * 2);
      expect(ppFine.grid.ny).toBe(nyC * 2);
      let halo = 0;
      let cut = 0;
      let maxOutside = 0;
      let bandedOutside = 0;
      let maxInHalo = 0;
      for (let j = 0; j < nyC; j++) {
        for (let i = 0; i < nxC; i++) {
          const f00 = fine.heights[(2 * j) * nxF + 2 * i];
          const f10 = fine.heights[(2 * j) * nxF + 2 * i + 1];
          const f01 = fine.heights[(2 * j + 1) * nxF + 2 * i];
          const f11 = fine.heights[(2 * j + 1) * nxF + 2 * i + 1];
          const lo = Math.min(f00, f10, f01, f11);
          const hi = Math.max(f00, f10, f01, f11);
          const c = coarse.heights[j * nxC + i];
          if (hi - lo > 0.1) {
            halo++;
            maxInHalo = Math.max(maxInHalo, Math.abs(c - lo), Math.abs(c - hi));
            continue;
          }
          if (lo < topMm - 0.1) cut++;
          const d = Math.abs(c - f00);
          maxOutside = Math.max(maxOutside, d);
          if (d > 0.1) bandedOutside++;
        }
      }
      const total = nxC * nyC;
      console.log(
        `detail: halo ${(100 * halo / total).toFixed(2)}% of columns, cut columns ${cut}, ` +
        `max outside-halo diff ${maxOutside.toFixed(6)} mm, max in-halo diff ${maxInHalo.toFixed(2)} mm`,
      );
      // Outside the halo the two pitches agree at the band: the
      // only loss is edge position, ≤ half the coarse pitch.
      expect(bandedOutside).toBe(0);
      expect(maxOutside).toBeLessThanOrEqual(0.1);
    } finally {
      handle.dispose();
    }
  }, 300000);

  test("a forced-0.05 mm job over the binding limit refuses at engine creation", async () => {
    // Six slots across a 1200×1200 sheet at forced 0.05 mm:
    // ~564 chunks allocated → ~148 MB of Tier 0 planes, over
    // lavapipe's 128 MB maxStorageBufferBindingSize. The engine
    // refuses with the named size error before allocating the
    // GPU buffers (checkSize runs before planesInit) — this is
    // why a full sheet at 0.05/0.1 mm cannot run direct, and the
    // benchmark extrapolates those walls from a measured rate.
    const ops: ToolpathsIn["operations"] = [];
    for (let k = 0; k < 6; k++) {
      const y = 60 + k * 180;
      ops.push(lineOp("EM6.35", 5, [10, y], [1190, y]));
    }
    const job = syntheticJob(ops, { x: 1200, y: 1200, thickness: 10 });
    const prep = prepareSim(job);
    const pp = runPrepass(prep, { forcePitchMm: 0.05 });
    expect(pp.pitchMm).toBe(0.05);
    expect(allocatedPlanesBytes(pp.grid)).toBeGreaterThan(128 * 1024 * 1024);
    const handle = await acquireDawn();
    try {
      expect(() => createGpuSliceEngine(pp, handle.device)).toThrow(/max storage buffer/);
    } finally {
      handle.dispose();
    }
  }, 120000);
});
