// docs-v4/bench/slice10_memory_audit.ts — V4.20 Slice 10 (§12.7):
// the steady-state memory audit. Run under /usr/bin/time -v so the
// peak RSS is recorded by the OS (the script prints the wall time
// and the grid size; /usr/bin/time -v prints Maximum resident set
// size). Two modes:
//   bun docs-v4/bench/slice10_memory_audit.ts sim   — full Kookabus
//     GPU sim (retainDeltaLog: false — the sim's steady state, not
//     the log build; the streaming build peak ~1,007 MB is a
//     separate, already-measured number).
//   bun docs-v4/bench/slice10_memory_audit.ts seek  — load the
//     on-disk delta.bin and seek to several targets (the seek
//     path's steady state).
// The peak RSS is read from the process itself
// (process.resourceUsage().maxRSS — the same "Maximum resident
// set size" /usr/bin/time -v reports; that binary is not installed
// on this VM, and installing it would fight the OS-intent replay
// for the dpkg lock).
//
// Usage: bun docs-v4/bench/slice10_memory_audit.ts sim
//        bun docs-v4/bench/slice10_memory_audit.ts seek

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { prepareSim } from "../../lib/execution/sim.ts";
import { runPrepass } from "../../lib/execution/sim_prepass.ts";
import { allocatedChunkCount, allocatedColumns, allocatedPlanesBytes, createSimGrid } from "../../lib/execution/sim_grid.ts";
import { acquireDawn } from "../../lib/execution/dawn.ts";
import { createGpuSliceEngine } from "../../lib/execution/sim_gpu_v2.ts";
import { createSliceManager, stepSliceAsync } from "../../lib/execution/sim_slices.ts";
import { parseSeekData, seekTo, createSeekState } from "../../lib/execution/sim_seek.ts";

const mode = process.argv[2] ?? "sim";
const job = JSON.parse(readFileSync("docs-v4/bench/runs/jobs/kookabus/job.json", "utf8")) as Record<string, unknown>;

function reportPeakRss(label: string): void {
  const maxRssMB = process.resourceUsage().maxRSS / 1024;
  const rssMB = process.memoryUsage().rss / 1048576;
  console.log(`${label}: peak RSS ${maxRssMB.toFixed(0)} MB (current RSS ${rssMB.toFixed(0)} MB)`);
}

/** Record this mode's numbers in docs-v4/bench/runs/slice10/memory_audit.json. */
function recordAudit(mode: string, record: Record<string, unknown>): void {
  const dir = "docs-v4/bench/runs/slice10";
  mkdirSync(dir, { recursive: true });
  const path = `${dir}/memory_audit.json`;
  let prev: Record<string, unknown> = {};
  try {
    prev = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch { /* first run */ }
  prev[mode] = { ...record, peakRssMB: Math.round(process.resourceUsage().maxRSS / 1024), at: new Date().toISOString() };
  writeFileSync(path, JSON.stringify(prev, null, 2));
  console.log(`recorded ${path}`);
}

if (mode === "sim") {
  const prep = prepareSim(job);
  const pp = runPrepass(prep);
  console.log(`kookabus prepass: pitch ${pp.pitchMm} mm, alloc ${allocatedColumns(pp.grid).toLocaleString()} cols, ${allocatedChunkCount(pp.grid).toLocaleString()} chunks, planes ${(allocatedPlanesBytes(pp.grid) / 1e6).toFixed(1)} MB, ${pp.slices.length} slices`);
  const dawn = await acquireDawn();
  const handle = createGpuSliceEngine(pp, dawn.device);
  try {
    const manager = createSliceManager(prep, pp, handle.engine, { retainDeltaLog: false });
    const t0 = performance.now();
    let slices = 0;
    while ((await stepSliceAsync(manager)) !== null) slices++;
    await dawn.device.queue.onSubmittedWorkDone();
    const wallMs = performance.now() - t0;
    console.log(`kookabus GPU sim: ${slices} slices, ${handle.dispatches()} dispatches, wall ${(wallMs / 1000).toFixed(1)} s`);
    reportPeakRss("kookabus GPU sim");
    recordAudit("sim", { slices, dispatches: handle.dispatches(), wallS: wallMs / 1000, allocCols: allocatedColumns(pp.grid), allocChunks: allocatedChunkCount(pp.grid), planesMB: allocatedPlanesBytes(pp.grid) / 1e6, device: "lavapipe (extracted mesa fallback — this run's wall 1,393 s vs the 1,135 s system-install wall, 1.23x; the RSS is the deliverable, not the wall)" });
  } finally {
    handle.dispose();
    dawn.dispose();
  }
} else if (mode === "seek") {
  const prep = prepareSim(job);
  // Parse in a scoped block and release the raw bytes: parseSeekData
  // COPIES the entries into fresh typed arrays (~1.17 GB for the
  // Kookabus log), so holding the 1.17 GB raw buffer alongside the
  // parsed data would double-count it in the peak — the seek path's
  // own steady state is the parsed SeekData + the grid, not the
  // raw file bytes (a real seek path parses and releases them).
  const { data, logMB } = (() => {
    const bytes = new Uint8Array(readFileSync("docs-v4/bench/runs/staging_proof_kookabus/sim/delta.bin"));
    const d = parseSeekData(bytes);
    return { data: d, logMB: bytes.byteLength / 1e6 };
  })();
  console.log(`loaded delta.bin: ${data.slices.length} slices, ${data.moves} moves, ${logMB.toFixed(1)} MB on disk`);
  const grid = createSimGrid(prep.stock, data.pitchMm, data.nx, data.ny);
  grid.tiers.set(data.tierTable);
  const state = createSeekState();
  const targets = [0, Math.floor(data.moves * 0.25), Math.floor(data.moves * 0.5), Math.floor(data.moves * 0.75), data.moves, 0, data.moves];
  for (const t of targets) {
    const rep = seekTo(data, prep, grid, state, t);
    console.log(`seek to move ${t}: ${rep.seekMs.toFixed(0)} ms (from ${rep.fromMove}, applied ${rep.appliedSlices} slices, reverted ${rep.revertedSlices}, resimulated ${rep.resimulatedMoves} moves)`);
  }
  console.log(`seek grid: alloc ${allocatedColumns(grid).toLocaleString()} cols, planes ${(allocatedPlanesBytes(grid) / 1e6).toFixed(1)} MB`);
  reportPeakRss("kookabus seek");
  recordAudit("seek", { logMB, slices: data.slices.length, moves: data.moves, targets, allocCols: allocatedColumns(grid), planesMB: allocatedPlanesBytes(grid) / 1e6 });
} else {
  console.error(`unknown mode: ${mode} (sim | seek)`);
  process.exit(2);
}
