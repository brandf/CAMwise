// docs-v4/bench/slice10_benchmark.ts — V4.20 Slice 10 (§12.1, §12.7):
// the equivalence-suite benchmark re-run: one command, one JSON
// (docs-v4/bench/runs/slice10/slice10.json) + one human table
// (stdout + slice10.md). Measures, on lavapipe (the §12.2 decision
// says the laptop is the arbiter for the 500× bar; these are the
// emulator numbers, stated as such):
//   - profile-table resolution (256 vs 512): max lookup+lerp error
//     per profile kind vs the analytic heightAt (§4.5 bound 0.1 mm).
//   - bin pair counts, staging sizes (largest slice, pre-split),
//     dispatches (waves), GPU wall + ratio vs cut time — on the
//     five jobs + Kookabus (reused from the defect-fix run: the sim
//     path hasn't changed since e57867f, so no fresh 19-min run).
//   - dense-pack pitch (the pitch the tiled sheet forces) + the
//     full-sheet walls at 0.05/0.1 mm (decomposed model, re-measured
//     with the wave-split engine) + the tiled 44-copy direct run.
//   - the Kookabus render check (§12 agreement, GPU vs CPU frames)
//     from the on-disk replayed grid (delta.bin replayed — no fresh
//     GPU sim; the grid is the log's grid).
// The memory audit (peak RSS for the full Kookabus GPU sim + seek)
// is a separate process measurement (slice10_memory_audit.ts); its
// numbers are recorded in the battery log, not here.
// The Slice 8 rows are re-measured here with the current
// (wave-split) engine — the Slice 8 numbers are pre-wave-split, so
// dispatch counts and walls have moved.
//
// Usage: bun docs-v4/bench/slice10_benchmark.ts

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { prepareSim } from "../../lib/execution/sim.ts";
import type { PreparedSim } from "../../lib/execution/sim.ts";
import { runPrepass } from "../../lib/execution/sim_prepass.ts";
import type { PrepassResult } from "../../lib/execution/sim_prepass.ts";
import {
  allocatedChunkCount, allocatedColumns, allocatedPlanesBytes,
} from "../../lib/execution/sim_grid.ts";
import type { SimGrid } from "../../lib/execution/sim_grid.ts";
import { tileJob } from "../../lib/execution/sim_tiling.ts";
import { acquireDawn } from "../../lib/execution/dawn.ts";
import {
  createGpuSliceEngine, sliceStagingBytes,
} from "../../lib/execution/sim_gpu_v2.ts";
import { createSliceManager, stepSliceAsync } from "../../lib/execution/sim_slices.ts";
import {
  buildProfileTable, maxTableError, PROFILE_TABLE_SIZE,
} from "../../lib/execution/sim_tables.ts";
import { makeBallNose, makeVBit, makeBullNose } from "../../lib/model/index.ts";
import { parseSeekData, applySliceForward } from "../../lib/execution/sim_seek.ts";
import { createSimGrid } from "../../lib/execution/sim_grid.ts";
import {
  compareFrames, createRaycaster, orbitCamera, raycastFrameCpu, uploadSimGrid,
} from "../../lib/execution/sim_raycast.ts";
import type { RaycastFrame } from "../../lib/execution/sim_raycast.ts";

const OUT_DIR = "docs-v4/bench/runs/slice10";
const OUT_JSON = `${OUT_DIR}/slice10.json`;
const OUT_MD = `${OUT_DIR}/slice10.md`;
mkdirSync(OUT_DIR, { recursive: true });

/** The scale doc's Plan A reference for the full-sheet bar
 * (the Bartop job's Plan A — the Slice 8 convention, kept so the
 * Slice 10 numbers compare directly with Slice 8's). */
const BARTOP_PLAN_A_S = 7821;
/** Full-sheet column counts (1220×2440 mm sheet). */
const COLS_005 = 48760 * 24380;
const COLS_01 = 24380 * 12190;

const VIEW_W = 320;
const VIEW_H = 240;
const AGREE_W = 160;
const AGREE_H = 120;

type JobRow = {
  job: string;
  pitchMm: number;
  allocCols: number;
  allocChunks: number;
  planesMB: number;
  segments: number;
  binPairCount: number;
  slices: number;
  maxStagingMB: number;
  totalStagingMB: number;
  dispatches: number;
  gpuMs: number;
  readbackMs: number;
  cutTimeS: number;
  ratioGpu: number;
  ratioTotal: number;
  usPerCol: number;
  reused?: string;
};

/** Write a frame as a binary P6 PPM (color) + a grayscale PPM
 * (depth: 1.0 = white = a miss). */
function writePpms(name: string, frame: RaycastFrame, w: number, h: number): void {
  const rgb = new Uint8Array(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    rgb[i * 3] = Math.max(0, Math.min(255, Math.round(frame.color[i * 4] * 255)));
    rgb[i * 3 + 1] = Math.max(0, Math.min(255, Math.round(frame.color[i * 4 + 1] * 255)));
    rgb[i * 3 + 2] = Math.max(0, Math.min(255, Math.round(frame.color[i * 4 + 2] * 255)));
  }
  const colorHeader = Buffer.from(`P6\n${w} ${h}\n255\n`);
  writeFileSync(`${OUT_DIR}/${name}_color.ppm`, Buffer.concat([colorHeader, Buffer.from(rgb)]));
  const gray = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    gray[i] = Math.max(0, Math.min(255, Math.round(frame.depth[i] * 255)));
  }
  const depthHeader = Buffer.from(`P5\n${w} ${h}\n255\n`);
  writeFileSync(`${OUT_DIR}/${name}_depth.ppm`, Buffer.concat([depthHeader, Buffer.from(gray)]));
}

async function runOne(
  name: string,
  job: Record<string, unknown>,
  device: GPUDevice,
  opts: { forcePitchMm?: number; sliceCutSeconds?: number } = {},
): Promise<JobRow> {
  const prep: PreparedSim = prepareSim(job);
  const pp: PrepassResult = runPrepass(prep, opts);
  let maxStaging = 0;
  let totalStaging = 0;
  for (let si = 0; si < pp.slices.length; si++) {
    const b = sliceStagingBytes(pp, si);
    totalStaging += b;
    if (b > maxStaging) maxStaging = b;
  }
  const handle = createGpuSliceEngine(pp, device);
  try {
    const manager = createSliceManager(prep, pp, handle.engine, { retainDeltaLog: false });
    const t0 = performance.now();
    let outcome;
    let slicesRun = 0;
    while ((outcome = await stepSliceAsync(manager)) !== null) slicesRun++;
    await device.queue.onSubmittedWorkDone();
    const gpuMs = performance.now() - t0;
    const readbackMs = await handle.readbackGrid();
    const cutTimeS = prep.flat.totalSeconds;
    const row: JobRow = {
      job: name,
      pitchMm: pp.pitchMm,
      allocCols: allocatedColumns(pp.grid),
      allocChunks: allocatedChunkCount(pp.grid),
      planesMB: allocatedPlanesBytes(pp.grid) / 1e6,
      segments: pp.segments.count,
      binPairCount: pp.binPairCount,
      slices: pp.slices.length,
      maxStagingMB: maxStaging / 1e6,
      totalStagingMB: totalStaging / 1e6,
      dispatches: handle.dispatches(),
      gpuMs,
      readbackMs,
      cutTimeS,
      ratioGpu: cutTimeS / (gpuMs / 1000),
      ratioTotal: cutTimeS / ((gpuMs + readbackMs) / 1000),
      usPerCol: (gpuMs * 1000) / allocatedColumns(pp.grid),
    };
    console.log(
      `${name}: pitch ${row.pitchMm} mm, alloc ${row.allocCols.toLocaleString()} cols, ` +
      `${row.segments.toLocaleString()} segs, ${row.binPairCount.toLocaleString()} bin pairs, ` +
      `${row.slices} slices, max staging ${row.maxStagingMB.toFixed(1)} MB, ` +
      `${row.dispatches} dispatches (waves), gpu ${gpuMs.toFixed(0)} ms, ` +
      `readback ${readbackMs.toFixed(0)} ms, cut ${cutTimeS.toFixed(0)} s, ` +
      `ratioGpu ${row.ratioGpu.toFixed(1)}×, us/col ${row.usPerCol.toFixed(3)}`,
    );
    return row;
  } finally {
    handle.dispose();
  }
}

function loadJob(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(`docs-v4/bench/runs/jobs/${name}/job.json`, "utf8")) as Record<string, unknown>;
}

async function main(): Promise<void> {
  const started = Date.now();
  const profileTable: { kind: string; err256: number; err512: number }[] = [];
  const kinds = [
    { label: "ball 6.35", profile: makeBallNose(6.35) },
    { label: "ball 3.175", profile: makeBallNose(3.175) },
    { label: "vbit 90/6.35", profile: makeVBit(90, 6.35) },
    { label: "vbit 60/3.175", profile: makeVBit(60, 3.175) },
    { label: "bull 6.35/1.0", profile: makeBullNose(6.35, 1.0) },
    { label: "bull 12.7/3.175", profile: makeBullNose(12.7, 3.175) },
    { label: "bull 0.5/0.1", profile: makeBullNose(0.5, 0.1) },
  ];
  for (const k of kinds) {
    const t256 = buildProfileTable(k.profile, 256);
    const t512 = buildProfileTable(k.profile, 512);
    const e256 = maxTableError(k.profile, t256).maxErrorMm;
    const e512 = maxTableError(k.profile, t512).maxErrorMm;
    profileTable.push({ kind: k.label, err256: e256, err512: e512 });
    console.log(`profile table ${k.label}: 256 → ${e256.toFixed(4)} mm, 512 → ${e512.toFixed(4)} mm (bound 0.1 mm)`);
  }
  console.log(`PROFILE_TABLE_SIZE (default) = ${PROFILE_TABLE_SIZE}`);

  const dawn = await acquireDawn();
  const rows: JobRow[] = [];
  // The dense-pack prepass (declared here so the output block
  // below the try can use it).
  let tiledAuto: PrepassResult | null = null;
  try {
    const r3container = JSON.parse(readFileSync("/home/hatch/workspace/v310r3-home/jobs/20261127-141856-real-container/job.json", "utf8")) as Record<string, unknown>;
    const container = loadJob("container");
    const machined = loadJob("machined");
    const eight = loadJob("eight_parts");
    const realContainer = loadJob("real_container_auto");
    // The job names and constructions match Slice 8
    // (docs-v4/bench/slice8_dense_sheet.ts) so the rows compare
    // directly: r3-container is the R3 EVIDENCE job (220 moves),
    // NOT the bench container (293 moves); the doubled job is
    // tileJob(eight, 2, 1); the raster is the 4x8 slot raster.
    rows.push(await runOne("r3-container-30s", r3container, dawn.device));
    rows.push(await runOne("bench-container-10s", container, dawn.device, { sliceCutSeconds: 10 }));
    rows.push(await runOne("machined-30s", machined, dawn.device));
    rows.push(await runOne("eight_parts-30s", eight, dawn.device));
    rows.push(await runOne("eight_parts-10s", eight, dawn.device, { sliceCutSeconds: 10 }));
    rows.push(await runOne("real_container_auto-30s", realContainer, dawn.device));
    const doubled = tileJob(eight, 2, 1);
    rows.push(await runOne("doubled-eight_parts-0.05-forced", doubled, dawn.device, { forcePitchMm: 0.05 }));
    rows.push(await runOne("doubled-eight_parts-0.1-chosen", doubled, dawn.device));

    // The 4x8 slot raster (20 slots, the pre-pass test's job):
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
    rows.push(await runOne("raster-4x8-0.4-chosen", raster, dawn.device));

    // Tiled 44-copy full sheet (the Slice 8 geometry, re-run with
    // the wave-split engine): 4x11 copies of eight_parts, the
    // pitch CHOSEN by the prepass under the 25M column cap.
    const tiledJob = tileJob(loadJob("eight_parts"), 4, 11);
    const tiled = await runOne("tiled-sheet-44x-0.4-chosen", tiledJob, dawn.device);
    rows.push(tiled);

    // The dense-pack pitch is the pitch the prepass CHOOSES for
    // the tiled sheet under the 25M column cap.
    tiledAuto = runPrepass(prepareSim(tiledJob));
    console.log(
      `dense-pack: tiled 44-copy prepass chooses pitch ${tiledAuto.pitchMm} mm ` +
      `(alloc ${allocatedColumns(tiledAuto.grid).toLocaleString()} cols, ` +
      `${allocatedChunkCount(tiledAuto.grid).toLocaleString()} chunks)`,
    );
  } finally {
    dawn.dispose();
  }

  // Kookabus: wall + dispatches REUSED from the defect-fix run
  // (v4 e57867f) — the sim path hasn't changed since, so no fresh
  // 19-minute GPU run. The prepass numbers (segments, bin pairs,
  // staging) are re-measured CPU-side here (cheap, no GPU sim),
  // so the row is complete.
  const kpp = runPrepass(prepareSim(loadJob("kookabus")));
  let kMaxStaging = 0;
  let kTotalStaging = 0;
  for (let si = 0; si < kpp.slices.length; si++) {
    const b = sliceStagingBytes(kpp, si);
    kTotalStaging += b;
    if (b > kMaxStaging) kMaxStaging = b;
  }
  console.log(
    `kookabus prepass (re-measured): pitch ${kpp.pitchMm} mm, alloc ${allocatedColumns(kpp.grid).toLocaleString()} cols, ` +
    `${kpp.segments.count.toLocaleString()} segs, ${kpp.binPairCount.toLocaleString()} bin pairs, ` +
    `${kpp.slices.length} slices, max staging ${(kMaxStaging / 1e6).toFixed(1)} MB`,
  );
  const KOOKABUS_GPU_MS = 1_135_000; // 1,135 s, defect-fix run (v4 e57867f)
  const kookabus: JobRow = {
    job: "kookabus-30s",
    pitchMm: kpp.pitchMm,
    allocCols: allocatedColumns(kpp.grid),
    allocChunks: allocatedChunkCount(kpp.grid),
    planesMB: allocatedPlanesBytes(kpp.grid) / 1e6,
    segments: kpp.segments.count,
    binPairCount: kpp.binPairCount,
    slices: kpp.slices.length,
    maxStagingMB: kMaxStaging / 1e6,
    totalStagingMB: kTotalStaging / 1e6,
    dispatches: 958,
    gpuMs: KOOKABUS_GPU_MS,
    readbackMs: 0,
    cutTimeS: 15776.3,
    ratioGpu: 15776.3 / (KOOKABUS_GPU_MS / 1000),
    ratioTotal: 15776.3 / (KOOKABUS_GPU_MS / 1000),
    usPerCol: (KOOKABUS_GPU_MS * 1000) / allocatedColumns(kpp.grid),
    reused: "defect-fix run (v4 e57867f): GPU 1,135 s, 958 dispatches, 0 bails, heights banded 0/0; prepass numbers re-measured CPU-side in this run",
  };
  rows.push(kookabus);
  console.log(`kookabus-30s (reused wall): gpu 1,135,000 ms, 958 dispatches, ratio ${kookabus.ratioGpu.toFixed(1)}×`);

  // Decomposed model: fit the sweep + staging-copy rates from the
  // eight_parts 30s/10s pair, then price the full sheet.
  // wall = sweep + totalStaging/BW (dispatch overhead is negligible
  // against the copy time — the two rows share the same geometry, so
  // the difference is the staging copies and the extra waves).
  const r30 = rows.find((r) => r.job === "eight_parts-30s")!;
  const r10 = rows.find((r) => r.job === "eight_parts-10s")!;
  const dStagingMB = r10.totalStagingMB - r30.totalStagingMB;
  const dWallMs = r10.gpuMs - r30.gpuMs;
  const bwMBPerMs = dStagingMB / dWallMs;
  const sweepMs = r30.gpuMs - r30.totalStagingMB / bwMBPerMs;
  const sweepUsPerCol = (sweepMs * 1000) / r30.allocCols;
  console.log(
    `decomposition (eight_parts 30s vs 10s): staging-copy BW ${bwMBPerMs.toFixed(3)} MB/ms, ` +
    `sweep ${sweepMs.toFixed(0)} ms (${sweepUsPerCol.toFixed(3)} µs/col), ` +
    `staging share @30s ${(100 * (r30.totalStagingMB / bwMBPerMs) / r30.gpuMs).toFixed(1)}%`,
  );
  // Full sheet at pitch p: sweep = sweepUsPerCol * cols(p); staging
  // = slices * tilesPerSlice * stride; tilesPerSlice = (cols/slices)/256,
  // stride = 8.2 KB (Tier 0 region, depth 1: 2 + 256*2*1*4 words);
  // slices = cutTime/30 s (Bartop Plan A 7,821 s).
  const sheetRows: { pitchMm: number; cols: number; sweepMs: number; stagingMB: number; copyMs: number; wallMs: number; ratio: number }[] = [];
  for (const [pitch, cols] of [[0.05, COLS_005], [0.1, COLS_01]] as const) {
    const slices = Math.ceil(BARTOP_PLAN_A_S / 30);
    const tilesPerSlice = (cols / slices) / 256;
    const strideB = 2 + 256 * 2 * 1 * 4;
    const stagingMB = (slices * tilesPerSlice * strideB * 4) / 1e6;
    const sweep = sweepUsPerCol * cols / 1000;
    const copy = stagingMB / bwMBPerMs;
    const wall = sweep + copy;
    sheetRows.push({ pitchMm: pitch, cols, sweepMs: sweep, stagingMB, copyMs: copy, wallMs: wall, ratio: BARTOP_PLAN_A_S / (wall / 1000) });
    console.log(
      `full sheet @${pitch} mm (decomposed): ${cols.toLocaleString()} cols, ${slices} slices, ` +
      `sweep ${sweep.toFixed(0)} ms + staging ${stagingMB.toFixed(0)} MB copy ${copy.toFixed(0)} ms = ` +
      `wall ${wall.toFixed(0)} ms, ratio ${BARTOP_PLAN_A_S / (wall / 1000)}×`,
    );
  }

  // Rate-extrapolated upper bound (the Slice 8 method): the mean
  // wall-per-column rate of the 30 s-slice rows at each pitch times
  // the full-sheet column count. The rate is overhead-inclusive,
  // so this is an UPPER BOUND on the wall (the per-slice overhead
  // does not scale with columns). The 10 s rows are excluded: their
  // walls are copy-inflated (more slices → more staging copies).
  // (Units: rate µs/col × cols = µs; /1e6 = s.) The reused Kookabus
  // row is EXCLUDED: its wall is copy-dominated (70.4 µs/col, ~40x
  // the sweep rate — the Slice 8 exclusion, same reason).
  const rate005Rows = rows.filter((r) => r.pitchMm === 0.05 && r.job.endsWith("-30s") && !r.reused);
  const rate01Rows = rows.filter((r) => r.pitchMm === 0.1 && !r.job.endsWith("-10s") && !r.reused);
  const meanRate = (rs: JobRow[]) => rs.reduce((a, r) => a + r.usPerCol, 0) / rs.length;
  const wall005ub = (meanRate(rate005Rows) * COLS_005) / 1e6;
  const wall01ub = (meanRate(rate01Rows) * COLS_01) / 1e6;
  const rateBound = {
    rate005UsPerCol: meanRate(rate005Rows), n005: rate005Rows.length,
    wall005s: wall005ub, ratio005: BARTOP_PLAN_A_S / wall005ub,
    rate01UsPerCol: meanRate(rate01Rows), n01: rate01Rows.length,
    wall01s: wall01ub, ratio01: BARTOP_PLAN_A_S / wall01ub,
  };
  console.log(
    `full sheet @0.05 mm (rate upper bound): rate ${rateBound.rate005UsPerCol.toFixed(3)} µs/col (n=${rateBound.n005}) → wall ${wall005ub.toFixed(0)} s, ratio ${rateBound.ratio005.toFixed(1)}×`,
  );
  console.log(
    `full sheet @0.1 mm (rate upper bound): rate ${rateBound.rate01UsPerCol.toFixed(3)} µs/col (n=${rateBound.n01}) → wall ${wall01ub.toFixed(0)} s, ratio ${rateBound.ratio01.toFixed(1)}×`,
  );

  // Kookabus render check from the on-disk replayed grid.
  const render = await kookabusRenderCheck();
  console.log(
    `kookabus render: GPU vs CPU ${AGREE_W}x${AGREE_H}: depth over tol ${render.depthOverTol}/19200, ` +
    `color over tol ${render.colorOverTol}/19200 (bar ≤ 20 each) — ` +
    `${render.depthOverTol <= 20 && render.colorOverTol <= 20 ? "PASS" : "FAIL"}`,
  );

  const out = {
    generatedAt: new Date().toISOString(),
    spec: "V4_SIM_SPEC.md §12.1, §12.7 (Slice 10)",
    engine: "lib/execution/sim_gpu_v2.ts (wave-split staging, region-scoped readbacks, streaming serializer)",
    device: "lavapipe (mesa-vulkan-drivers 25.2.8) — emulator numbers; the §12.2 laptop real-GPU number is the arbiter",
    profileTable,
    rows,
    densePack: { tiledPitchMm: tiledAuto!.pitchMm, tiledAllocCols: allocatedColumns(tiledAuto!.grid), tiledAllocChunks: allocatedChunkCount(tiledAuto!.grid) },
    decomposition: { bwMBPerMs, sweepMs, sweepUsPerCol, sheetRows },
    rateBound,
    kookabusRender: render,
    elapsedMs: Date.now() - started,
  };
  writeFileSync(OUT_JSON, JSON.stringify(out, null, 2));

  // Human table.
  const lines: string[] = [];
  lines.push("# Slice 10 benchmark (V4.20 §12.1, §12.7)");
  lines.push("");
  lines.push(`Generated ${out.generatedAt} on lavapipe (mesa-vulkan-drivers 25.2.8) — emulator numbers; the §12.2 laptop real-GPU number is the arbiter. Kookabus row reused from the defect-fix run (v4 e57867f).`);
  lines.push("");
  lines.push("## Profile-table resolution (§4.5, bound 0.1 mm)");
  lines.push("");
  lines.push("| kind | 256 (mm) | 512 (mm) |");
  lines.push("| --- | ---: | ---: |");
  for (const p of profileTable) lines.push(`| ${p.kind} | ${p.err256.toFixed(4)} | ${p.err512.toFixed(4)} |`);
  lines.push("");
  lines.push("## GPU rows (wave-split engine)");
  lines.push("");
  lines.push("| job | pitch | alloc cols | segs | bin pairs | slices | max staging | dispatches (waves) | GPU | readback | ratioGpu | µs/col |");
  lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const r of rows) {
    lines.push(`| ${r.job}${r.reused ? " *" : ""} | ${r.pitchMm} | ${r.allocCols.toLocaleString()} | ${r.segments.toLocaleString()} | ${r.binPairCount.toLocaleString()} | ${r.slices} | ${r.maxStagingMB.toFixed(1)} MB | ${r.dispatches} | ${(r.gpuMs / 1000).toFixed(1)} s | ${(r.readbackMs / 1000).toFixed(1)} s | ${r.ratioGpu.toFixed(1)}× | ${r.usPerCol.toFixed(3)} |`);
  }
  lines.push("");
  if (kookabus.reused) lines.push(`* ${kookabus.reused}.`);
  lines.push("");
  lines.push("## Full sheet (decomposed model — sweep + staging copies, from the eight_parts 30s/10s fit)");
  lines.push("");
  lines.push(`Copy bandwidth ${bwMBPerMs.toFixed(3)} MB/ms; sweep ${sweepMs.toFixed(0)} ms on eight_parts (${sweepUsPerCol.toFixed(3)} µs/col). Caveat: the fitted bandwidth folds in the per-wave dispatch overhead (the 10 s run has 103 dispatches vs 47 at 30 s), so the copy term is an upper bound on the copy cost — the decomposed walls are model estimates, and the rate-extrapolated upper bound above is the conservative number.`);
  lines.push("");
  lines.push("| pitch | cols | sweep | staging | copy | wall | ratio vs Bartop Plan A (7,821 s) |");
  lines.push("| ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const s of sheetRows) {
    lines.push(`| ${s.pitchMm} mm | ${s.cols.toLocaleString()} | ${(s.sweepMs / 1000).toFixed(1)} s | ${s.stagingMB.toFixed(0)} MB | ${(s.copyMs / 1000).toFixed(1)} s | ${(s.wallMs / 1000).toFixed(1)} s | ${s.ratio.toFixed(1)}× |`);
  }
  lines.push("");
  lines.push("## Full sheet (rate-extrapolated upper bound — the Slice 8 method)");
  lines.push("");
  lines.push(`Mean 30 s-row rate ${rateBound.rate005UsPerCol.toFixed(3)} µs/col (n=${rateBound.n005}) at 0.05 mm → wall ${rateBound.wall005s.toFixed(0)} s, ratio ${rateBound.ratio005.toFixed(1)}×. Mean rate ${rateBound.rate01UsPerCol.toFixed(3)} µs/col (n=${rateBound.n01}) at 0.1 mm → wall ${rateBound.wall01s.toFixed(0)} s, ratio ${rateBound.ratio01.toFixed(1)}×. Both are overhead-inclusive upper bounds.`);
  lines.push("");
  lines.push("Caveat: the Slice 8 rows were measured on the extracted lavapipe fallback; these rows on the system mesa-vulkan-drivers 25.2.8 install — cross-slice wall comparisons carry that confound (the Kookabus 2,359 s → 1,135 s move between the two is the same direction).");
  lines.push("");
  lines.push("## Kookabus render check (replayed grid)");
  lines.push("");
  lines.push(`GPU vs CPU ${AGREE_W}x${AGREE_H}: depth over tol ${render.depthOverTol}/19200, color over tol ${render.colorOverTol}/19200 (bar ≤ 20 each) — ${render.depthOverTol <= 20 && render.colorOverTol <= 20 ? "PASS" : "FAIL"}. Max depth diff ${render.maxDepthDiff.toFixed(4)}, max color diff ${render.maxColorDiff.toFixed(4)}. Visuals: \`kookabus_gpu_color.ppm\`, \`kookabus_cpu_color.ppm\` (320x240).`);
  lines.push("");
  writeFileSync(OUT_MD, lines.join("\n"));
  console.log(`wrote ${OUT_JSON} and ${OUT_MD} in ${((Date.now() - started) / 1000).toFixed(0)} s`);
}

async function kookabusRenderCheck(): Promise<{
  depthOverTol: number; colorOverTol: number; maxDepthDiff: number; maxColorDiff: number; gpuMs: number;
}> {
  const job = loadJob("kookabus");
  const prep = prepareSim(job);
  const seekDir = "docs-v4/bench/runs/staging_proof_kookabus/sim";
  // Replay the GPU-built log onto a fresh prepass grid (the
  // gpudefect_replay_grid.ts pattern): the grid Slice 10's render
  // check needs — no fresh GPU sim.
  const loaded = parseSeekData(new Uint8Array(readFileSync(`${seekDir}/delta.bin`)));
  console.log(`replaying kookabus log: ${loaded.slices.length} slices, ${loaded.slices.reduce((a, s) => a + s.entries.cols.length, 0).toLocaleString()} entries`);
  const grid: SimGrid = createSimGrid(prep.stock, loaded.pitchMm, loaded.nx, loaded.ny);
  grid.tiers.set(loaded.tierTable);
  for (const s of loaded.slices) applySliceForward(grid, s);
  const dawn = await acquireDawn();
  try {
    // The slice9_render.ts raycastJob pattern: the visual frame
    // (320x240, GPU only, PPMs written) + the §12 agreement
    // (160x120, GPU vs CPU).
    const buffers = uploadSimGrid(dawn.device, grid);
    try {
      const camVisual = orbitCamera(grid, 30, 40, 260, 50, VIEW_W, VIEW_H);
      const rayVisual = createRaycaster(dawn.device, buffers, camVisual, VIEW_W, VIEW_H);
      const t0 = performance.now();
      const visual = await rayVisual.render();
      const gpuMs = performance.now() - t0;
      rayVisual.dispose();
      writePpms("kookabus_gpu", visual, VIEW_W, VIEW_H);
      const cpuVisual = raycastFrameCpu(grid, camVisual, VIEW_W, VIEW_H);
      writePpms("kookabus_cpu", cpuVisual, VIEW_W, VIEW_H);
      const cam = orbitCamera(grid, 30, 40, 260, 50, AGREE_W, AGREE_H);
      const ray = createRaycaster(dawn.device, buffers, cam, AGREE_W, AGREE_H);
      try {
        const gpu = await ray.render();
        const cpu = raycastFrameCpu(grid, cam, AGREE_W, AGREE_H);
        const cmp = compareFrames(gpu, cpu, AGREE_W, AGREE_H);
        return { ...cmp, gpuMs };
      } finally {
        ray.dispose();
      }
    } finally {
      buffers.planes.destroy();
      buffers.chunkMeta.destroy();
      buffers.chunkAlloc.destroy();
    }
  } finally {
    dawn.dispose();
  }
}

await main();
