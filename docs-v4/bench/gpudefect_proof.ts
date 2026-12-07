// gpudefect_proof.ts — the V4.20 GPU delta-log defect proof
// (Kookabus, full 469-slice job). The defect's proof, run once
// with the fixed code:
//
//  1. CPU reference log (in-memory, buildSeekData) — the
//     per-slice entry sets + the entry total (post-phantom-fix:
//     73,483,092 entries, not the brief's 111,159,665 — the
//     brief's figure counted 37.7M CPU phantom entries;
//     re-measured Dec 7, 2026, fresh Kookabus CPU build).
//  2. GPU run, streaming each slice's entries into
//     docs-v4/bench/runs/staging_proof_kookabus/sim/delta.bin
//     (StreamingDeltaWriter — the GPU-built log, rebuilt with
//     the fixed code) + the incremental per-slice set comparison
//     vs the CPU log (streamed, retainDeltaLog: false — the
//     1.1 GB log is not held in memory twice).
//  3. Heights banded (0.1 mm) vs a fresh CPU oracle grid.
//  4. The written delta.bin is loaded back and the verifier's
//     integrity replay (verifySimIntegrity) runs on (GPU grid,
//     loaded log) — the log must replay onto the grid.
//  5. The loaded log is replayed onto a fresh grid
//     (applySliceForward) and the replayed heights are saved to
//     sim/grid.f32 + sim/grid.json alongside delta.bin — the
//     grid Slice 10's render check needs (there is none today).
//
// Usage: bun docs-v4/bench/gpudefect_proof.ts
// (GPU, ~40 min on lavapipe; the CPU reference build runs first.)
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { prepareSim } from "../../lib/execution/sim.ts";
import type { PreparedSim } from "../../lib/execution/sim.ts";
import { runPrepass, SLICE_CUT_SECONDS } from "../../lib/execution/sim_prepass.ts";
import {
  createSliceManager, createCpuSliceEngine, stepSlice, stepSliceAsync,
  emptyPackedEntries,
} from "../../lib/execution/sim_slices.ts";
import type { PackedDeltaEntries } from "../../lib/execution/sim_slices.ts";
import {
  buildSeekData, buildCheckpoints, tierDigestFor, readDeltaLog,
  parseSeekData, applySliceForward, StreamingDeltaWriter,
  CHECKPOINT_CUT_SECONDS, gridsEqual,
} from "../../lib/execution/sim_seek.ts";
import { createSimGrid, gridToHeights } from "../../lib/execution/sim_grid.ts";
import { compareGridsBanded } from "../../lib/execution/sim_gpu.ts";
import { acquireDawn } from "../../lib/execution/dawn.ts";
import { createGpuSliceEngine } from "../../lib/execution/sim_gpu_v2.ts";
import { verifySimIntegrity } from "../../lib/execution/sim_verify_kernel.ts";
import { backendLabelForAdapter } from "../../lib/execution/compute.ts";
import { adapterLabel } from "../../lib/execution/sim_gpu.ts";

const JOB = "docs-v4/bench/runs/jobs/kookabus/job.json";
const OUT_DIR = "docs-v4/bench/runs/staging_proof_kookabus";
const DELTA_PATH = join(OUT_DIR, "sim", "delta.bin");
const GRID_PATH = join(OUT_DIR, "sim", "grid.f32");
const GRID_META_PATH = join(OUT_DIR, "sim", "grid.json");
const SUMMARY_PATH = join(OUT_DIR, "gpudefect_proof.json");

function entryKeySet(e: PackedDeltaEntries): Set<number> {
  const s = new Set<number>();
  for (let k = 0; k < e.cols.length; k++) s.add(e.cols[k] * 16 + e.endpoints[k]);
  return s;
}

const job = JSON.parse(readFileSync(JOB, "utf8")) as Record<string, unknown>;
console.log("building the CPU reference log (in-memory) ...");
const tCpu0 = performance.now();
const { data: cpuData, stats: cpuStats } = buildSeekData(prepareSim(job));
console.log(
  `CPU reference: ${cpuStats.slices} slices, ${cpuStats.entries.toLocaleString()} entries, ` +
    `${((performance.now() - tCpu0) / 1000).toFixed(0)} s`,
);

const prep: PreparedSim = prepareSim(job);
const pp = runPrepass(prep);
const dawn = await acquireDawn();
try {
  const backend = backendLabelForAdapter(adapterLabel(dawn.device), "dawn");
  console.log(`backend: ${backend}`);
  const handle = createGpuSliceEngine(pp, dawn.device);
  try {
    const manager = createSliceManager(prep, pp, handle.engine, { retainDeltaLog: false });
    const g = manager.grid;
    const writer = await StreamingDeltaWriter.open(DELTA_PATH, {
      nx: g.nx, ny: g.ny, pitchMm: g.pitchMm, topMm: g.topMm,
      x0: g.x0, y0: g.y0, sliceCutSeconds: SLICE_CUT_SECONDS,
      checkpointCutSeconds: CHECKPOINT_CUT_SECONDS, moves: prep.flat.moves.length,
      sliceCount: pp.slices.length, tierDigest: tierDigestFor(prep),
    });
    const sliceHeaders: { endMove: number; endTimeS: number }[] = [];
    let slicesRun = 0;
    let setMismatchedSlices = 0;
    let setMismatchedEntries = 0;
    const t0 = performance.now();
    let outcome;
    while ((outcome = await stepSliceAsync(manager)) !== null) {
      slicesRun++;
      const slice = pp.slices[outcome.sliceIndex];
      const entries = outcome.deltaEntries!;
      // Per-slice set comparison vs the CPU reference (streamed).
      const gs = entryKeySet(entries);
      const cs = entryKeySet(cpuData.slices[outcome.sliceIndex].entries);
      if (gs.size !== cs.size) setMismatchedSlices++;
      for (const k of gs) if (!cs.has(k)) setMismatchedEntries++;
      for (const k of cs) if (!gs.has(k)) setMismatchedEntries++;
      cpuData.slices[outcome.sliceIndex].entries = emptyPackedEntries();
      // Stream the slice into the GPU-built log.
      await writer.writeSlice(
        { startMove: slice.startMove, endMove: slice.endMove, startTimeS: slice.startTimeS, endTimeS: slice.endTimeS },
        entries,
      );
      sliceHeaders.push({ endMove: slice.endMove, endTimeS: slice.endTimeS });
      if (slicesRun % 25 === 0) {
        console.log(
          `GPU: ${slicesRun}/${pp.slices.length} slices, ` +
          `${manager.totalEntries.toLocaleString()} entries, ` +
          `${handle.dispatches()} dispatches, ${handle.bails()} bails, ` +
          `set mismatches ${setMismatchedEntries} in ${setMismatchedSlices} slices, ` +
          `${((performance.now() - t0) / 1000).toFixed(0)} s elapsed`,
        );
      }
    }
    await dawn.device.queue.onSubmittedWorkDone();
    const gpuMs = performance.now() - t0;
    const readbackMs = await handle.readbackGrid();
    const tierTable = new Uint8Array(manager.grid.tiers);
    const checkpoints = buildCheckpoints(
      sliceHeaders, CHECKPOINT_CUT_SECONDS, prep.flat.totalSeconds, prep.flat.moves.length,
    );
    const bytes = await writer.finish(tierTable, checkpoints);
    console.log(
      `GPU done: ${pp.slices.length} slices, ${handle.dispatches()} dispatches, ${handle.bails()} bails, ` +
      `entries GPU ${manager.totalEntries.toLocaleString()} vs CPU ${cpuStats.entries.toLocaleString()} ` +
      `(${manager.totalEntries === cpuStats.entries ? "equal" : "DIFFER"}), ` +
      `set mismatches ${setMismatchedEntries} entries in ${setMismatchedSlices} slices, ` +
      `log ${(bytes / 1048576).toFixed(1)} MB, gpu ${(gpuMs / 1000).toFixed(0)} s, readback ${readbackMs.toFixed(0)} ms`,
    );
    // Heights banded vs a fresh CPU oracle grid. The CPU oracle
    // runs on its OWN prepass (V4.12 DS fix): createSliceManager
    // sets grid: prepass.grid by reference, so sharing this run's
    // `pp` would run the CPU oracle INTO the GPU-filled grid
    // (min-operations → element-wise min(GPU, CPU)) — the banded
    // comparison would then compare the grid to itself (0/0,
    // vacuous) and the integrity replay below would fail at the
    // first CPU-only column, which is what the old harness did
    // (chunk 106, col 44900). A fresh runPrepass on a fresh prep
    // is deterministic, so the grids agree in content and differ
    // only as objects.
    const cpuPrep = prepareSim(job);
    const ppCpu = runPrepass(cpuPrep);
    const cpuManager = createSliceManager(cpuPrep, ppCpu, createCpuSliceEngine(), { retainDeltaLog: false });
    while (stepSlice(cpuManager) !== null) {}
    const cmp = compareGridsBanded(
      gridToHeights(manager.grid), gridToHeights(cpuManager.grid),
      pp.grid.nx, pp.grid.ny, 0.1,
    );
    console.log(`heights banded (0.1 mm): ${cmp.mismatched} mismatched, ${cmp.rawMismatched} raw mismatched`);

    // 4. Load the written log back and run the verifier's
    // integrity replay on (GPU grid, loaded log). parseSeekData
    // (not loadSeekDataIfFresh — that one checks the log's dims
    // against prep.grid, the STOCK grid, which is coarser than
    // the prepass grid the log was built on for Kookabus, so it
    // would refuse the log as stale). The freshness check here
    // is against the prepass grid; the integrity replay itself
    // validates the digest, tier table, and checkpoints.
    const bytes2 = await readDeltaLog(OUT_DIR);
    if (!bytes2) throw new Error("readDeltaLog returned null — delta.bin not found after the write");
    const loaded = parseSeekData(bytes2);
    if (
      loaded.nx !== pp.grid.nx || loaded.ny !== pp.grid.ny ||
      Math.abs(loaded.pitchMm - pp.grid.pitchMm) > 1e-9 ||
      Math.abs(loaded.topMm - pp.grid.topMm) > 1e-9 ||
      loaded.moves !== prep.flat.moves.length ||
      loaded.tierDigest !== tierDigestFor(prep)
    ) {
      throw new Error("the written log is stale for this job (dims / pitch / moves / digest differ from the prepass grid)");
    }
    console.log(`loaded delta.bin: ${loaded.slices.length} slices, ${loaded.slices.reduce((a, s) => a + s.entries.cols.length, 0).toLocaleString()} entries`);
    const integrity = verifySimIntegrity(manager.grid, loaded, prep, backend, backend);
    console.log(`integrity replay: ok=${integrity.ok}` + (integrity.ok ? "" : ` error=${integrity.error} message=${integrity.message}`));
    if (!integrity.ok) throw new Error(`integrity replay FAILED: ${integrity.error} — ${integrity.message}`);

    // 5. Replay the loaded log onto a fresh grid and save the
    // replayed heights alongside delta.bin (the grid Slice 10
    // needs). The replay must equal the GPU's direct grid
    // (that is the integrity replay's final check, made explicit
    // so the saved grid is the log's grid, not the sim's).
    const replay = createSimGrid(prep.stock, loaded.pitchMm, loaded.nx, loaded.ny);
    replay.tiers.set(loaded.tierTable);
    for (const s of loaded.slices) applySliceForward(replay, s);
    const replayEqualsGpu = gridsEqual(replay, manager.grid);
    console.log(`replayed grid == GPU direct grid: ${replayEqualsGpu}`);
    if (!replayEqualsGpu) throw new Error("replayed grid differs from the GPU direct grid — the log does not reproduce the sim");
    const heights = gridToHeights(replay);
    mkdirSync(join(OUT_DIR, "sim"), { recursive: true });
    writeFileSync(GRID_PATH, Buffer.from(heights.buffer, heights.byteOffset, heights.byteLength));
    writeFileSync(GRID_META_PATH, JSON.stringify({
      format: "f32le-heights", nx: loaded.nx, ny: loaded.ny,
      pitchMm: loaded.pitchMm, x0: replay.x0, y0: replay.y0, topMm: loaded.topMm,
      source: "replay of the GPU-built sim/delta.bin (gpudefect_proof.ts)",
      columns: heights.length,
    }, null, 2));
    console.log(`wrote ${GRID_PATH} (${(heights.byteLength / 1048576).toFixed(1)} MB, ${heights.length.toLocaleString()} columns) + ${GRID_META_PATH}`);

    const summary = {
      phase: "gpudefect-proof-kookabus",
      slices: pp.slices.length,
      dispatches: handle.dispatches(),
      bails: handle.bails(),
      gpuMs: Math.round(gpuMs),
      readbackMs: Math.round(readbackMs),
      gpuEntries: manager.totalEntries,
      cpuEntries: cpuStats.entries,
      entriesEqual: manager.totalEntries === cpuStats.entries,
      setMismatchedSlices,
      setMismatchedEntries,
      heightsBandedMismatched: cmp.mismatched,
      heightsBandedRawMismatched: cmp.rawMismatched,
      logBytes: bytes,
      logMB: +(bytes / 1048576).toFixed(1),
      integrityOk: integrity.ok,
      integrityError: integrity.ok ? null : integrity.error,
      replayEqualsGpu,
      gridFile: "sim/grid.f32",
      gridMetaFile: "sim/grid.json",
    };
    writeFileSync(SUMMARY_PATH, JSON.stringify(summary, null, 2));
    console.log(`wrote ${SUMMARY_PATH}`);
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    handle.dispose();
  }
} finally {
  dawn.dispose();
}
