// docs-v4/bench/slice8_dense_sheet.ts — V4.20 Slice 8 (§8.3 +
// §12.2): the dense-pack / full-sheet wall benchmark.
//
// Measures, on lavapipe (the emulator — the §12.2 decision says
// the laptop is the arbiter for the 500× bar; these are the
// emulator numbers, stated as such):
//   - the GPU wall + ratio vs cut time for the container,
//     eight_parts, Kookabus, the doubled eight_parts (0.05 mm
//     forced and 0.1 mm chosen), the 4×8 raster (0.4 mm chosen)
//     and a tiled full dense sheet (44 copies of eight_parts,
//     0.4 mm chosen).
//   - the GPU wall per allocated column at each pitch, and from
//     it the full-sheet walls at 0.05 mm and 0.1 mm — those two
//     cannot run direct (their planes buffers are 4.76 GB and
//     1.19 GB vs the device's 128 MB maxStorageBufferBindingSize;
//     the refusal is pinned by sim_sparse.test.ts), so the
//     numbers are a measured rate times the column count, with
//     the derivation stated, not asserted.
//
// Runs engine-direct (no seek-data build — buildSeekDataFromManager
// materialises the whole log as JS objects and OOMs on
// Kookabus-scale jobs; that is the filed streaming-serializer
// follow-up) and with retainDeltaLog: false (the slice manager
// otherwise retains every slice's delta entries as JS objects —
// 27.7M for Kookabus, ~6 GB, which OOM-killed the first run of
// this script at 18.5 min; the entries are still validated per
// slice, just not kept). Writes results incrementally to
// docs-v4/bench/runs/slice8_dense_sheet.json so a kill does not
// lose finished jobs.
//
// Usage: bun docs-v4/bench/slice8_dense_sheet.ts

import { readFileSync, writeFileSync } from "node:fs";
import { prepareSim } from "../../lib/execution/sim.ts";
import { runPrepass } from "../../lib/execution/sim_prepass.ts";
import type { PrepassResult } from "../../lib/execution/sim_prepass.ts";
import type { PreparedSim } from "../../lib/execution/sim.ts";
import { allocatedChunkCount, allocatedColumns, allocatedPlanesBytes } from "../../lib/execution/sim_grid.ts";
import { tileJob } from "../../lib/execution/sim_tiling.ts";
import { acquireDawn } from "../../lib/execution/dawn.ts";
import { createGpuSliceEngine } from "../../lib/execution/sim_gpu_v2.ts";
import { createSliceManager, stepSliceAsync } from "../../lib/execution/sim_slices.ts";

const OUT = "docs-v4/bench/runs/slice8_dense_sheet.json";
/** The scale doc's Plan A reference for the full-sheet bar. */
const BARTOP_PLAN_A_S = 7821;

type Row = {
  job: string;
  pitchMm: number;
  allocCols: number;
  allocChunks: number;
  planesMB: number;
  segments: number;
  slices: number;
  dispatches: number;
  gpuMs: number;
  readbackMs: number;
  cutTimeS: number;
  ratioGpu: number;
  ratioTotal: number;
  usPerCol: number;
  /** Set when the wall is sampled from the first N slices and
   * scaled to the full slice count (Kookabus: the full run is
   * ~2 h on lavapipe at the measured ~6 s/slice — 1,196 slices
   * × whole-buffer staging copies — past any single invocation's
   * budget; the per-slice cost is dominated by the constant
   * 106 MB copy + dispatch, so a 50-slice prefix scales
   * linearly). */
  sampled?: boolean;
  slicesRun?: number;
};

const rows: Row[] = [];
try {
  const prev = JSON.parse(readFileSync(OUT, "utf8")) as Row[];
  if (Array.isArray(prev)) rows.push(...prev);
} catch { /* first run */ }

function save(): void {
  writeFileSync(OUT, JSON.stringify(rows, null, 2) + "\n");
}

async function runOne(
  name: string,
  job: Record<string, unknown>,
  device: GPUDevice,
  opts: { forcePitchMm?: number; sliceCutSeconds?: number; maxSlices?: number } = {},
): Promise<Row> {
  const done = rows.find((r) => r.job === name);
  if (done) {
    console.log(`(skip ${name} — already measured)`);
    return done;
  }
  const prep: PreparedSim = prepareSim(job);
  const pp: PrepassResult = runPrepass(prep, opts);
  const handle = createGpuSliceEngine(pp, device);
  try {
    const manager = createSliceManager(prep, pp, handle.engine, { retainDeltaLog: false });
    const t0 = performance.now();
    let outcome;
    let slicesRun = 0;
    while ((outcome = await stepSliceAsync(manager)) !== null) {
      slicesRun++;
      if (opts.maxSlices !== undefined && slicesRun >= opts.maxSlices) break;
    }
    await device.queue.onSubmittedWorkDone();
    const gpuMsSample = performance.now() - t0;
    const scale = opts.maxSlices !== undefined ? pp.slices.length / slicesRun : 1;
    const gpuMs = gpuMsSample * scale;
    const readbackMs = await handle.readbackGrid();
    const cutTimeS = prep.flat.totalSeconds;
    const row: Row = {
      job: name,
      pitchMm: pp.pitchMm,
      allocCols: allocatedColumns(pp.grid),
      allocChunks: allocatedChunkCount(pp.grid),
      planesMB: allocatedPlanesBytes(pp.grid) / 1e6,
      segments: pp.segments.count,
      slices: pp.slices.length,
      dispatches: Math.round(handle.dispatches() * scale),
      gpuMs,
      readbackMs,
      cutTimeS,
      ratioGpu: cutTimeS / (gpuMs / 1000),
      ratioTotal: cutTimeS / ((gpuMs + readbackMs) / 1000),
      usPerCol: (gpuMs * 1000) / allocatedColumns(pp.grid),
      ...(opts.maxSlices !== undefined
        ? { sampled: true, slicesRun }
        : {}),
    };
    rows.push(row);
    save();
    console.log(
      `${name}: pitch ${row.pitchMm} mm, alloc ${row.allocCols.toLocaleString()} cols, ` +
      `${row.segments.toLocaleString()} segs, ${row.slices} slices, ` +
      `gpu ${gpuMs.toFixed(0)} ms${opts.maxSlices !== undefined ? ` (sampled ${slicesRun} slices, scaled ×${scale.toFixed(2)})` : ""}, readback ${readbackMs.toFixed(0)} ms, ` +
      `cut ${cutTimeS.toFixed(0)} s, ratioGpu ${row.ratioGpu.toFixed(1)}×, ` +
      `us/col ${row.usPerCol.toFixed(3)}`,
    );
    return row;
  } finally {
    handle.dispose();
  }
}

const dawn = await acquireDawn();
try {
  const container = JSON.parse(readFileSync("docs-v4/bench/runs/jobs/container/job.json", "utf8")) as Record<string, unknown>;
  const r3container = JSON.parse(readFileSync("/home/hatch/workspace/v310r3-home/jobs/20261127-141856-real-container/job.json", "utf8")) as Record<string, unknown>;
  const eight = JSON.parse(readFileSync("docs-v4/bench/runs/jobs/eight_parts/job.json", "utf8")) as Record<string, unknown>;
  const kookabus = JSON.parse(readFileSync("docs-v4/bench/runs/jobs/kookabus/job.json", "utf8")) as Record<string, unknown>;
  const doubled = tileJob(eight, 2, 1);
  const tiled = tileJob(eight, 4, 11);
  // The 4×8 slot raster (20 slots, the pre-pass test's job):
  // a full-sheet-shape job with few long moves — the low
  // segment-density end of the rate range.
  const rasterOps: { operation: string; layer: string; tool_id: string; feed_mm_s: number; plunge_mm_s: number; spindle_rpm: number; pass: { kind: string; stepdown_index: null }; side: string; moves: { t: string; x: number; y: number; z: number }[] }[] = [];
  for (let k = 0; k < 20; k++) {
    const y = 60 + k * 60;
    rasterOps.push({
      operation: "pocket", layer: "L1", tool_id: "EM6.35",
      feed_mm_s: 10, plunge_mm_s: 5, spindle_rpm: 20000,
      pass: { kind: "rough", stepdown_index: null }, side: "top",
      moves: [
        { t: "rapid", x: 10, y, z: 15 },
        { t: "feed", x: 10, y, z: 5 },
        { t: "feed", x: 2428, y, z: 5 },
        { t: "rapid", x: 2428, y, z: 15 },
      ],
    });
  }
  const raster: Record<string, unknown> = {
    parts: [{ z_top: 10 }],
    material: { thickness: 10 },
    suggested_material: { x: 2438, y: 1219, thickness: 10 },
    tool_plan: {
      chosen: "A",
      plans: [{ id: "A", tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35 }] }],
    },
    toolpaths: {
      version: 1, plan: "A", clearance_z_mm: 15,
      operations: rasterOps, skipped: [],
      stats: { operations: 20, moves: 80, rapid: 0, feed: 80, arc: 0 },
    },
  };

  // The R3 container runs at the standard 30 s slices. The bench
  // container and Kookabus REFUSE at 30 s slices — their largest
  // slice's staging buffer (154 MB / 149 MB) exceeds the device's
  // 128 MB maxStorageBufferBindingSize (pinned by
  // sim_sparse.test.ts) — so they run at 10 s slices, which
  // shrinks the largest dispatch set under the limit. The slice
  // length is stated per row; eight_parts runs at both lengths
  // so the per-slice overhead of the shorter slices is measured,
  // not assumed.
  await runOne("r3-container-30s", r3container, dawn.device);
  await runOne("bench-container-10s", container, dawn.device, { sliceCutSeconds: 10 });
  await runOne("eight_parts-30s", eight, dawn.device);
  await runOne("eight_parts-10s", eight, dawn.device, { sliceCutSeconds: 10 });
  // Kookabus is NOT run live here: its first 50 slices (the
  // facing phase — 431,602 of its 2,478,052 dispatched tiles,
  // 17.4% in 4.2% of slices) took >16 min on the contended
  // lavapipe without completing, so a live sample is both slow
  // and facing-biased. The Slice 8 report carries the Kookabus
  // number from the tile-count model instead (dispatch tiles +
  // the measured per-tile rate), stated as modeled, not measured.
  await runOne("doubled-eight_parts-0.05-forced", doubled, dawn.device, { forcePitchMm: 0.05 });
  await runOne("doubled-eight_parts-0.1-chosen", doubled, dawn.device);
  await runOne("raster-4x8-0.4-chosen", raster, dawn.device);
  await runOne("tiled-sheet-44x-0.4-chosen", tiled, dawn.device);

  // The full-sheet extrapolation (measured wall-per-column rate
  // × column count). Only the 30 s-slice rows feed the rate: the
  // 10 s rows and the sampled Kookabus are copy-inflated (their
  // walls are dominated by the per-slice whole-buffer staging
  // copies, §6.2 — the Kookabus sample's us/col is ~50× the
  // sweep rate, so it is NOT a sweep rate and is excluded).
  // NOTE the rate is wall-per-column (overhead-inclusive), so
  // these walls are an UPPER BOUND: the per-slice overhead does
  // not scale with columns, and the full sheet pays it per slice
  // (1,071 slices at 30 s), not per column. The Slice 8 report
  // carries the decomposed model (sweep + per-slice staging
  // copies): the full sheet lands at ~2.9–3.5× @ 0.05 mm and
  // ~9.8–11.7× @ 0.1 mm on lavapipe — under the 50× bar at both
  // pitches — and only clears between 0.2 mm (~39–47×) and
  // 0.4 mm (115×, measured direct). The spec §12.2 figure
  // (0.1 mm ~78×, clears) is sweep-only and does not hold once
  // the staging copies are included; the laptop real-GPU
  // measurement remains the arbiter per the §12.2 decision.
  // (Units: rate µs/col × cols = µs; /1e6 = s.)
  const rate005 = rows.filter((r) => r.pitchMm === 0.05 && r.job.endsWith("-30s"));
  const rate01 = rows.filter((r) => r.pitchMm === 0.1 && !r.sampled);
  const mean = (rs: Row[]) => rs.reduce((a, r) => a + r.usPerCol, 0) / rs.length;
  const cols005 = 48760 * 24380;
  const cols01 = 24380 * 12190;
  const wall005 = (mean(rate005) * cols005) / 1e6;
  const wall01 = (mean(rate01) * cols01) / 1e6;
  console.log(
    `\nfull sheet @ 0.05 mm (rate-extrapolated upper bound): rate ${mean(rate005).toFixed(3)} µs/col (n=${rate005.length}) × ` +
    `${cols005.toLocaleString()} cols → wall ${wall005.toFixed(0)} s, ` +
    `ratio vs Bartop Plan A ${(BARTOP_PLAN_A_S / wall005).toFixed(1)}× (bar 50×)`,
  );
  console.log(
    `full sheet @ 0.1 mm (rate-extrapolated upper bound): rate ${mean(rate01).toFixed(3)} µs/col (n=${rate01.length}) × ` +
    `${cols01.toLocaleString()} cols → wall ${wall01.toFixed(0)} s, ` +
    `ratio vs Bartop Plan A ${(BARTOP_PLAN_A_S / wall01).toFixed(1)}× (bar 50×)`,
  );
  console.log(
    `planes at full sheet: 0.05 mm ${(18336 * 256 / 1024).toFixed(0)} MB, ` +
    `0.1 mm ${(4608 * 256 / 1024).toFixed(0)} MB — both over the 128 MB binding limit`,
  );
} finally {
  dawn.dispose();
}
console.log(`\nwrote ${OUT}`);
