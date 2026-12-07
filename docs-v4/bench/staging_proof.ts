// docs-v4/bench/staging_proof.ts — V4.20 staging fix (§6.2 + §9.4) proof.
//
// Three phases (one argv, or all):
//   container     — bench container GPU at 30 s slices: creates (the old
//                   staging, 154.0 MB, refused), runs to completion,
//                   heights banded 0/0 vs the CPU oracle, total entries
//                   equal to the CPU log's, readback bytes
//                   (region-scoped), wall, wave dispatches, bails.
//   kookabus-cpu  — Kookabus CPU log build, peak RSS sampled per slice:
//                   (a) the in-memory buildSeekData (packed log,
//                   measured 1,121.3 MB / 73,483,092 entries — the
//                   111,159,665 / 1,696 MB figure counted 37.7M CPU
//                   phantom entries (level re-passes recording
//                   old==new), and the Slice 6 "443 MB / 27.7M"
//                   figure was a fresh-recorder-per-slice count,
//                   not the per-slice sum the log holds). The
//                   in-memory
//                   peak is the log itself + grid + marks; the old
//                   object build OOMed at ~6 GB.
//   kookabus-cpu-stream — the streaming buildSeekDataToFile
//                   (grid + one slice). Target ≤ ~1 GB. RUN IT
//                   STANDALONE (fresh process): RSS is a
//                   high-water mark, so a peak sampled after the
//                   in-memory build in the same process is
//                   contaminated by it (the row records the
//                   baseline RSS so a contaminated read is visible).
//   kookabus-gpu  — Kookabus GPU at 30 s slices, the full run (the long
//                   pole, ~30 min on lavapipe): per-slice entry sets vs
//                   the CPU log + final heights banded 0/0 (the
//                   wave-split equivalence proof), readback bytes (the
//                   new number vs the 127 GB whole-buffer volume),
//                   dispatches, bails, wall. Progress is written
//                   incrementally so a kill does not lose it.
//
// Usage:
//   bun docs-v4/bench/staging_proof.ts [container|kookabus-cpu|kookabus-cpu-stream|kookabus-gpu|all]
// Writes docs-v4/bench/runs/staging_proof.json incrementally.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { prepareSim, simulateAllIntervals } from "../../lib/execution/sim.ts";
import type { PreparedSim } from "../../lib/execution/sim.ts";
import { runPrepass } from "../../lib/execution/sim_prepass.ts";
import type { PrepassResult } from "../../lib/execution/sim_prepass.ts";
import { gridToHeights } from "../../lib/execution/sim_grid.ts";
import { compareGridsBanded } from "../../lib/execution/sim_gpu.ts";
import { acquireDawn } from "../../lib/execution/dawn.ts";
import { createGpuSliceEngine } from "../../lib/execution/sim_gpu_v2.ts";
import {
  createSliceManager, stepSliceAsync, stepSlice, createCpuSliceEngine, emptyPackedEntries,
} from "../../lib/execution/sim_slices.ts";
import {
  buildSeekData, buildSeekDataToFile, createSeekBuilder, stepSeekBuilder,
  finishSeekBuilder,
} from "../../lib/execution/sim_seek.ts";
import type { PackedDeltaEntries } from "../../lib/execution/sim_slices.ts";

const OUT = "docs-v4/bench/runs/staging_proof.json";
const CONTAINER_JOB = "docs-v4/bench/runs/jobs/container/job.json";
const KOOKABUS_JOB = "docs-v4/bench/runs/jobs/kookabus/job.json";
/** The filed whole-buffer readback volume (10 s slices, Slice 8). */
const OLD_READBACK_GB_10S = 127;

type Row = Record<string, unknown>;

const rows: Row[] = [];
try {
  const prev = JSON.parse(readFileSync(OUT, "utf8")) as Row[];
  if (Array.isArray(prev)) rows.push(...prev);
} catch { /* first run */ }

function save(): void {
  writeFileSync(OUT, JSON.stringify(rows, null, 2) + "\n");
}

function upsert(row: Row): void {
  const i = rows.findIndex((r) => r.phase === row.phase);
  if (i >= 0) rows[i] = row; else rows.push(row);
  save();
}

function rssMB(): number {
  return process.memoryUsage().rss / 1048576;
}

/** The largest slice's dispatched tile count (§6.2 — the old
 * staging buffer was sized from this). */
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

/** The (col, endpoint) set of a slice's packed entries, as numeric
 * keys (col * 16 + endpoint — col < 2^25, endpoint < 16). */
function entryKeySet(e: PackedDeltaEntries): Set<number> {
  const s = new Set<number>();
  for (let k = 0; k < e.cols.length; k++) s.add(e.cols[k] * 16 + e.endpoints[k]);
  return s;
}

async function phaseContainer(): Promise<void> {
  const job = JSON.parse(readFileSync(CONTAINER_JOB, "utf8")) as Record<string, unknown>;
  const prep: PreparedSim = prepareSim(job);
  const pp = runPrepass(prep);
  const oldStagingMB = (maxDispatchTiles(pp) * 8200) / 1e6; // Tier 0 stride
  const dawn = await acquireDawn();
  try {
    // The CPU oracle (heights) + the CPU log (entry total).
    const { grid: oracleGrid } = simulateAllIntervals(prepareSim(job));
    const { stats: cpuStats } = buildSeekData(prepareSim(job));
    const handle = createGpuSliceEngine(pp, dawn.device);
    try {
      const manager = createSliceManager(prep, pp, handle.engine);
      const t0 = performance.now();
      let outcome;
      while ((outcome = await stepSliceAsync(manager)) !== null) {
        // The loop is the work.
      }
      await dawn.device.queue.onSubmittedWorkDone();
      const gpuMs = performance.now() - t0;
      const readbackMs = await handle.readbackGrid();
      const cmp = compareGridsBanded(
        gridToHeights(manager.grid), gridToHeights(oracleGrid),
        prep.grid.nx, prep.grid.ny, 0.1,
      );
      const row: Row = {
        phase: "container",
        job: "bench container",
        slices: pp.slices.length,
        oldStagingMB: +oldStagingMB.toFixed(1),
        dispatches: handle.dispatches(),
        waveTileLimit: handle.waveTileLimit,
        bails: handle.bails(),
        gpuMs: Math.round(gpuMs),
        readbackMs: Math.round(readbackMs),
        heightsBandedMismatched: cmp.mismatched,
        heightsBandedRawMismatched: cmp.rawMismatched,
        gpuEntries: manager.totalEntries,
        cpuEntries: cpuStats.entries,
        entriesEqual: manager.totalEntries === cpuStats.entries,
        stagingReadBytes: handle.stagingReadBytes(),
        stagingReadMB: +(handle.stagingReadBytes() / 1e6).toFixed(1),
        oldWholeBufferReadMB: +(pp.slices.length * oldStagingMB).toFixed(1),
      };
      upsert(row);
      console.log(
        `container: ${pp.slices.length} slices, old staging ${oldStagingMB.toFixed(1)} MB (refused) → ` +
        `${handle.dispatches()} wave dispatches, ${handle.bails()} bails, ` +
        `heights banded ${cmp.mismatched} mismatched, entries GPU ${manager.totalEntries.toLocaleString()} ` +
        `vs CPU ${cpuStats.entries.toLocaleString()} (${row.entriesEqual ? "equal" : "DIFFER"}), ` +
        `readback ${(handle.stagingReadBytes() / 1e6).toFixed(1)} MB (was ${(pp.slices.length * oldStagingMB).toFixed(1)} MB), ` +
        `gpu ${gpuMs.toFixed(0)} ms`,
      );
    } finally {
      handle.dispose();
    }
  } finally {
    dawn.dispose();
  }
}

async function phaseKookabusCpu(): Promise<void> {
  const job = JSON.parse(readFileSync(KOOKABUS_JOB, "utf8")) as Record<string, unknown>;
  // (a) The in-memory build (packed log) — driven stepwise so
  // peak RSS is sampled per slice.
  {
    const prep: PreparedSim = prepareSim(job);
    const b = createSeekBuilder(prep);
    let peakRssMB = rssMB();
    const t0 = performance.now();
    let done = false;
    while (!done) {
      done = stepSeekBuilder(b);
      const rss = rssMB();
      if (rss > peakRssMB) peakRssMB = rss;
    }
    const { data, stats } = finishSeekBuilder(b);
    const row: Row = {
      phase: "kookabus-cpu-in-memory",
      slices: stats.slices,
      entries: stats.entries,
      logBytes: stats.bytes,
      logMB: +(stats.bytes / 1048576).toFixed(2),
      peakRssMB: +peakRssMB.toFixed(1),
      buildMs: Math.round(performance.now() - t0),
      tierDigest: data.tierDigest,
    };
    upsert(row);
    console.log(
      `kookabus CPU in-memory: ${stats.slices} slices, ${stats.entries.toLocaleString()} entries, ` +
      `log ${(stats.bytes / 1048576).toFixed(2)} MB, peak RSS ${peakRssMB.toFixed(1)} MB`,
    );
  }
}

/** The streaming build (grid + one slice) — same job, the log
 * written per slice and dropped. The file is kept as the proof
 * artifact. Run standalone for a clean peak RSS (see the header
 * comment): the row records the baseline RSS at entry so a
 * contaminated read (a prior phase in this process) is visible. */
async function phaseKookabusCpuStream(): Promise<void> {
  const job = JSON.parse(readFileSync(KOOKABUS_JOB, "utf8")) as Record<string, unknown>;
  {
    const prep: PreparedSim = prepareSim(job);
    const outDir = "docs-v4/bench/runs/staging_proof_kookabus";
    mkdirSync(outDir, { recursive: true });
    const baselineRssMB = rssMB();
    let peakRssMB = baselineRssMB;
    const t0 = performance.now();
    const built = await buildSeekDataToFile(prep, outDir, {
      onSlice: () => {
        const rss = rssMB();
        if (rss > peakRssMB) peakRssMB = rss;
      },
    });
    const row: Row = {
      phase: "kookabus-cpu-streaming",
      slices: built.stats.slices,
      entries: built.stats.entries,
      logBytes: built.stats.bytes,
      logMB: +(built.stats.bytes / 1048576).toFixed(2),
      peakRssMB: +peakRssMB.toFixed(1),
      baselineRssMB: +baselineRssMB.toFixed(1),
      buildMs: Math.round(performance.now() - t0),
      tierDigest: built.index.tier_digest,
      file: join(outDir, "sim", "delta.bin"),
    };
    upsert(row);
    console.log(
      `kookabus CPU streaming: ${built.stats.slices} slices, ${built.stats.entries.toLocaleString()} entries, ` +
      `log ${(built.stats.bytes / 1048576).toFixed(2)} MB, peak RSS ${peakRssMB.toFixed(1)} MB (baseline ${baselineRssMB.toFixed(1)} MB)`,
    );
  }
}

async function phaseKookabusGpu(): Promise<void> {
  const job = JSON.parse(readFileSync(KOOKABUS_JOB, "utf8")) as Record<string, unknown>;
  // The CPU log first (the reference for the per-slice entry
  // sets + the entry total).
  const { data: cpuData, stats: cpuStats } = buildSeekData(prepareSim(job));
  const prep: PreparedSim = prepareSim(job);
  const pp = runPrepass(prep);
  const oldStagingMB = (maxDispatchTiles(pp) * 8200) / 1e6;
  const dawn = await acquireDawn();
  try {
    const handle = createGpuSliceEngine(pp, dawn.device);
    try {
      // retainDeltaLog: false — the GPU log is NOT retained:
      // retaining it (1.78 GB packed) on top of the CPU
      // reference (1.78 GB) exhausts this VM's memory and the
      // run is OOM-killed near the end (slice 450/469 on the
      // first attempt). The per-slice entry-set comparison is
      // streamed instead: each slice's GPU entries are compared
      // to the CPU log's slice as they complete, then dropped,
      // and the CPU slice's entries are dropped too — the
      // reference shrinks as the run proceeds.
      const manager = createSliceManager(prep, pp, handle.engine, { retainDeltaLog: false });
      const t0 = performance.now();
      let outcome;
      let slicesRun = 0;
      let setMismatchedSlices = 0;
      let setMismatchedEntries = 0;
      while ((outcome = await stepSliceAsync(manager)) !== null) {
        slicesRun++;
        // The wave-split equivalence proof, per slice: the GPU
        // records tile-major, the CPU in sweep order, so the
        // (col, endpoint) sets, not the order, are compared.
        // The GPU slice's entries come from the outcome (the
        // manager drops them — retainDeltaLog is false); the
        // CPU slice's entries are dropped after comparing so
        // the reference shrinks as the run proceeds.
        const g = entryKeySet(outcome.deltaEntries!);
        const c = entryKeySet(cpuData.slices[outcome.sliceIndex].entries);
        if (g.size !== c.size) setMismatchedSlices++;
        for (const k of g) if (!c.has(k)) setMismatchedEntries++;
        for (const k of c) if (!g.has(k)) setMismatchedEntries++;
        cpuData.slices[outcome.sliceIndex].entries = emptyPackedEntries();
        if (slicesRun % 25 === 0) {
          upsert({
            phase: "kookabus-gpu",
            progress: true,
            slicesRun,
            slicesTotal: pp.slices.length,
            entriesSoFar: manager.totalEntries,
            readbackMBSoFar: +(handle.stagingReadBytes() / 1e6).toFixed(1),
            dispatchesSoFar: handle.dispatches(),
            // Saved incrementally so a later failure (the final
            // comparison, the oracle) does not lose the
            // equivalence proof.
            setMismatchedSlices,
            setMismatchedEntries,
            elapsedMs: Math.round(performance.now() - t0),
          });
          console.log(
            `kookabus GPU: ${slicesRun}/${pp.slices.length} slices, ` +
            `${manager.totalEntries.toLocaleString()} entries, ` +
            `readback ${(handle.stagingReadBytes() / 1e6).toFixed(1)} MB, ` +
            `${handle.dispatches()} dispatches, ${((performance.now() - t0) / 1000).toFixed(0)} s elapsed`,
          );
        }
      }
      await dawn.device.queue.onSubmittedWorkDone();
      const gpuMs = performance.now() - t0;
      const readbackMs = await handle.readbackGrid();
      // The per-slice entry-set comparison ran incrementally in
      // the loop above (setMismatchedSlices / setMismatchedEntries)
      // — the GPU log was not retained, so there is nothing to
      // compare after the run.
      // Final heights banded vs a fresh CPU oracle ON THE SAME
      // GRID: the GPU manager runs on the prepass grid (Kookabus:
      // 9600×3200 @ 0.05 mm) but prepareSim's stock grid is
      // coarser (4800×1600 @ 0.1 mm — choosePitch doubles it when
      // the stock's fine grid exceeds the column budget), so a
      // simulateAllIntervals(prepareSim(job)) oracle is on a
      // different grid and compareGridsBanded refuses it. The
      // oracle is a CPU slice manager on the same prepass — the
      // same engine the CPU log was built with, slice by slice
      // (the seek contract proves slice-wise == fresh).
      const cpuManager = createSliceManager(prep, pp, createCpuSliceEngine(), { retainDeltaLog: false });
      while (stepSlice(cpuManager) !== null) {}
      const cmp = compareGridsBanded(
        gridToHeights(manager.grid), gridToHeights(cpuManager.grid),
        pp.grid.nx, pp.grid.ny, 0.1,
      );
      const row: Row = {
        phase: "kookabus-gpu",
        slices: pp.slices.length,
        oldStagingMB: +oldStagingMB.toFixed(1),
        dispatches: handle.dispatches(),
        waveTileLimit: handle.waveTileLimit,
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
        stagingReadBytes: handle.stagingReadBytes(),
        stagingReadGB: +(handle.stagingReadBytes() / 1e9).toFixed(2),
        oldWholeBufferReadGB30s: +((pp.slices.length * oldStagingMB) / 1000).toFixed(2),
        oldWholeBufferReadGB10s: OLD_READBACK_GB_10S,
      };
      upsert(row);
      console.log(
        `kookabus GPU: ${pp.slices.length} slices, ${handle.dispatches()} wave dispatches, ${handle.bails()} bails, ` +
        `entries GPU ${manager.totalEntries.toLocaleString()} vs CPU ${cpuStats.entries.toLocaleString()} ` +
        `(${row.entriesEqual ? "equal" : "DIFFER"}), set mismatches ${setMismatchedEntries} entries in ${setMismatchedSlices} slices, ` +
        `heights banded ${cmp.mismatched} mismatched, ` +
        `readback ${(handle.stagingReadBytes() / 1e9).toFixed(2)} GB ` +
        `(was ${(pp.slices.length * oldStagingMB / 1000).toFixed(2)} GB at 30 s slices, ${OLD_READBACK_GB_10S} GB at 10 s slices), ` +
        `gpu ${(gpuMs / 1000).toFixed(0)} s`,
      );
    } finally {
      handle.dispose();
    }
  } finally {
    dawn.dispose();
  }
}

const phase = process.argv[2] ?? "all";
if (phase === "container" || phase === "all") await phaseContainer();
if (phase === "kookabus-cpu" || phase === "all") await phaseKookabusCpu();
if (phase === "kookabus-cpu-stream" || phase === "all") await phaseKookabusCpuStream();
if (phase === "kookabus-gpu" || phase === "all") await phaseKookabusGpu();
console.log(`wrote ${OUT}`);
