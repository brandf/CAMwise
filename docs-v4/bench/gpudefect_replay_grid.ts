// gpudefect_replay_grid.ts — materialize the Kookabus grid from
// the GPU-built delta.bin (CPU-only, no GPU needed): replay the
// log onto a fresh grid (applySliceForward per slice) and save
// the replayed heights to sim/grid.f32 + sim/grid.json alongside
// delta.bin — the grid Slice 10's render check needs. Also
// compares the replayed grid to a fresh CPU oracle grid (banded
// 0.1 mm) to quantify how far the log's grid is from the oracle
// (the log is missing ~130k entries — the general-path disc
// flips — so the replayed grid differs from the oracle at those
// columns; the GPU's DIRECT grid, by contrast, banded 0/0 vs
// the oracle in the proof run).
//
// Usage: bun docs-v4/bench/gpudefect_replay_grid.ts
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { prepareSim } from "../../lib/execution/sim.ts";
import { runPrepass } from "../../lib/execution/sim_prepass.ts";
import { createSliceManager, createCpuSliceEngine, stepSlice } from "../../lib/execution/sim_slices.ts";
import { parseSeekData, applySliceForward } from "../../lib/execution/sim_seek.ts";
import { createSimGrid, gridToHeights, gridEndpointValue } from "../../lib/execution/sim_grid.ts";
import { compareGridsBanded } from "../../lib/execution/sim_gpu.ts";

const JOB = "docs-v4/bench/runs/jobs/kookabus/job.json";
const OUT_DIR = "docs-v4/bench/runs/staging_proof_kookabus";
const GRID_PATH = join(OUT_DIR, "sim", "grid.f32");
const GRID_META_PATH = join(OUT_DIR, "sim", "grid.json");
const FAIL_COL = 44900;

const job = JSON.parse(readFileSync(JOB, "utf8")) as Record<string, unknown>;
const prep = prepareSim(job);

// Phase 1 (load + replay), scoped so the 1.1 GB log bytes and
// the parsed SeekData are freed before the CPU oracle run below
// (holding them alongside the CPU grid OOMs this VM).
const heights: Float32Array = (() => {
  const bytes = new Uint8Array(readFileSync(join(OUT_DIR, "sim", "delta.bin")));
  const loaded = parseSeekData(bytes);
  console.log(`loaded delta.bin: ${loaded.slices.length} slices, ${loaded.slices.reduce((a, s) => a + s.entries.cols.length, 0).toLocaleString()} entries`);
  const replay = createSimGrid(prep.stock, loaded.pitchMm, loaded.nx, loaded.ny);
  replay.tiers.set(loaded.tierTable);
  for (const s of loaded.slices) applySliceForward(replay, s);
  console.log(`replayed grid endpoint-1 for col ${FAIL_COL}: ${gridEndpointValue(replay, FAIL_COL, 1)} (integrity failure: log replays to 22, GPU grid holds 0)`);
  const h = gridToHeights(replay);
  // B7: heights above the stock top cannot exist. The log was
  // built at the suggested top (22 mm); the replay grid's top
  // is the tallest CUT part (21.8 mm), and unclamped delta
  // entries reintroduce ramp heights in (21.8, 22] plus the
  // untouched 22 mm columns — 19,900,895 columns, banded
  // 19,898,880 survivors at exactly +0.20 vs the CPU oracle
  // (chunk Q). Clamp to the replay top on write.
  for (let i = 0; i < h.length; i++) {
    if (h[i]! > replay.topMm) h[i] = replay.topMm;
  }
  // Save the replayed heights alongside delta.bin now (the
  // deliverable), before the CPU comparison.
  mkdirSync(join(OUT_DIR, "sim"), { recursive: true });
  writeFileSync(GRID_PATH, Buffer.from(h.buffer, h.byteOffset, h.byteLength));
  writeFileSync(GRID_META_PATH, JSON.stringify({
    format: "f32le-heights", nx: loaded.nx, ny: loaded.ny,
    pitchMm: loaded.pitchMm, x0: replay.x0, y0: replay.y0, topMm: loaded.topMm,
    source: "replay of the GPU-built sim/delta.bin (gpudefect_replay_grid.ts)",
    columns: h.length,
    note: "the GPU-built log is missing ~130k entries (general-path disc flips), so this replayed grid differs from the GPU direct grid and from the CPU oracle at those columns; the GPU direct grid banded 0/0 vs the oracle",
  }, null, 2));
  console.log(`wrote ${GRID_PATH} (${(h.byteLength / 1048576).toFixed(1)} MB, ${h.length.toLocaleString()} columns) + ${GRID_META_PATH}`);
  return h;
})();

// Phase 2: fresh CPU oracle grid (same prepass) for the banded comparison.
const pp = runPrepass(prep);
const cpuMan = createSliceManager(prep, pp, createCpuSliceEngine(), { retainDeltaLog: false });
while (stepSlice(cpuMan) !== null) {}
const cmp = compareGridsBanded(heights, gridToHeights(cpuMan.grid), pp.grid.nx, pp.grid.ny, 0.1);
console.log(`replayed (GPU-log) grid vs CPU oracle grid, banded 0.1 mm: ${cmp.mismatched} mismatched, ${cmp.rawMismatched} raw mismatched, ${cmp.clusters} clusters, max cluster ${cmp.maxCluster}`);
