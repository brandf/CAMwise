// docs-v4/bench/slice9_render.ts — V4.20 Slice 9 (§15.2/§15.3/
// §15.5): the GPU ray-caster + solid mesh export + .cwsim, on
// the container (CPU oracle sim) and the dense pack (doubled
// eight_parts, GPU sim). The Kookabus render check is SKIPPED
// in this slice: the staging-proof output on disk is only
// docs-v4/bench/runs/staging_proof_kookabus/sim/delta.bin (the
// GPU-built delta log), with no grid saved alongside it, and
// the delta log cannot materialize a grid — it carries the
// filed entry-recording defect (37.8M entries missing), so a
// seek from it would be wrong. The fallback (first 50 slices
// of the GPU sim — the facing phase, a partial sim, not the
// 2,359 s full run) is in the script behind RUN_KOOKABUS,
// off by default, pending the parent's call.
//
// The §12 agreement (GPU vs CPU) is measured at 160×120 (the
// test's viewport); the PPM frames are rendered at 320×240 for
// the visual check (GPU only — no CPU frame at that size). The
// per-seek-step re-render time is reported as measured on
// lavapipe; the 16 ms bar is judged on the laptop (a real GPU),
// not on the emulator — the same pattern as the 500× bar.
//
// Writes docs-v4/bench/runs/slice9/slice9.json + PPM frames
// (<job>_color.ppm, <job>_depth.ppm) + container.stl +
// container.cwsim + dense_pack.cwsim + kookabus_partial.cwsim.
//
// Usage: bun docs-v4/bench/slice9_render.ts

import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { prepareSim, simulateAllIntervals } from "../../lib/execution/sim.ts";
import type { PreparedSim } from "../../lib/execution/sim.ts";
import { runPrepass } from "../../lib/execution/sim_prepass.ts";
import type { PrepassResult } from "../../lib/execution/sim_prepass.ts";
import { tierDigestFor } from "../../lib/execution/sim_seek.ts";
import { tileJob } from "../../lib/execution/sim_tiling.ts";
import { acquireDawn } from "../../lib/execution/dawn.ts";
import { createGpuSliceEngine } from "../../lib/execution/sim_gpu_v2.ts";
import { createSliceManager, stepSliceAsync } from "../../lib/execution/sim_slices.ts";
import type { SimGrid } from "../../lib/execution/sim_grid.ts";
import {
  compareFrames, createRaycaster, orbitCamera, raycastFrameCpu, uploadSimGrid,
} from "../../lib/execution/sim_raycast.ts";
import type { RaycastFrame } from "../../lib/execution/sim_raycast.ts";
import {
  checkSolidMesh, collectingMeshSink, forEachMeshChunk, meshVolume, writeBinaryStlTriangles,
} from "../../lib/execution/sim_mesh.ts";
import { createFileCwsimSink, writeCwsim } from "../../lib/execution/sim_cwsim.ts";
import type { CwsimWriteMetadata } from "../../lib/execution/sim_cwsim.ts";

const OUT_DIR = "docs-v4/bench/runs/slice9";
const OUT_JSON = `${OUT_DIR}/slice9.json`;
mkdirSync(OUT_DIR, { recursive: true });

const VIEW_W = 320;
const VIEW_H = 240;
const AGREE_W = 160;
const AGREE_H = 120;

type Row = {
  job: string;
  note: string;
  pitchMm: number;
  chunks: string;
  columns: number;
  slices: number;
  moves: number;
  raycastGpuMs: number;
  agreeDepthOverTol: number;
  agreeMaxDepthDiff: number;
  agreeColorOverTol: number;
  agreeMaxColorDiff: number;
  meshTriangles?: number;
  meshWatertight?: boolean;
  meshManifold?: boolean;
  meshBadEdges?: number;
  meshVolumeMm3?: number;
  meshAnalyticMm3?: number;
  stlBytes?: number;
  cwsimBytes: number;
  cwsimChunks: number;
};

const rows: Row[] = [];
try {
  const prev = JSON.parse(readFileSync(OUT_JSON, "utf8")) as Row[];
  if (Array.isArray(prev)) rows.push(...prev);
} catch { /* first run */ }

function save(): void {
  writeFileSync(OUT_JSON, JSON.stringify(rows, null, 2) + "\n");
}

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

/** Raycast a grid: the GPU frame at the visual viewport (timed,
 * PPMs written) + the §12 agreement at the test viewport. */
async function raycastJob(
  name: string, grid: SimGrid, device: GPUDevice,
): Promise<{ gpuMs: number; agree: { depthOverTol: number; maxDepthDiff: number; colorOverTol: number; maxColorDiff: number } }> {
  const buffers = uploadSimGrid(device, grid);
  try {
    // The visual frame (320×240, GPU only).
    const camVisual = orbitCamera(grid, 30, 40, 260, 50, VIEW_W, VIEW_H);
    const rayVisual = createRaycaster(device, buffers, camVisual, VIEW_W, VIEW_H);
    const t0 = performance.now();
    const visual = await rayVisual.render();
    const gpuMs = performance.now() - t0;
    rayVisual.dispose();
    writePpms(name, visual, VIEW_W, VIEW_H);
    // The §12 agreement (160×120, GPU vs CPU).
    const cam = orbitCamera(grid, 30, 40, 260, 50, AGREE_W, AGREE_H);
    const ray = createRaycaster(device, buffers, cam, AGREE_W, AGREE_H);
    try {
      const gpu = await ray.render();
      const cpu = raycastFrameCpu(grid, cam, AGREE_W, AGREE_H);
      const cmp = compareFrames(gpu, cpu, AGREE_W, AGREE_H);
      return { gpuMs, agree: cmp };
    } finally {
      ray.dispose();
    }
  } finally {
    buffers.planes.destroy();
    buffers.chunkMeta.destroy();
    buffers.chunkAlloc.destroy();
  }
}

/** The mesh export for a grid: the triangle count, the
 * watertight/manifold/volume check, and the binary STL (written
 * to disk for the container; derived from the count otherwise).
 * The check is skipped when the mesh is over 2M triangles (the
 * in-memory edge map is a container-scale instrument, not a
 * sheet-scale one — stated, not silently skipped). */
function meshJob(name: string, grid: SimGrid, writeStl: boolean): Row["meshTriangles"] extends number ? Pick<Row, "meshTriangles" | "meshWatertight" | "meshManifold" | "meshBadEdges" | "meshVolumeMm3" | "meshAnalyticMm3" | "stlBytes"> : never {
  const { sink, triangles } = collectingMeshSink();
  const t0 = performance.now();
  const { triangles: counted } = forEachMeshChunk(grid, sink);
  const buildMs = performance.now() - t0;
  console.log(`${name}: mesh build ${counted.toLocaleString()} triangles in ${(buildMs / 1000).toFixed(1)} s`);
  const tris = triangles();
  let out: Pick<Row, "meshTriangles" | "meshWatertight" | "meshManifold" | "meshBadEdges" | "meshVolumeMm3" | "meshAnalyticMm3" | "stlBytes"> = {
    meshTriangles: counted,
    stlBytes: 84 + 50 * counted,
  };
  if (counted <= 2_000_000) {
    const check = checkSolidMesh(tris);
    const analytic = meshVolume(grid);
    out = {
      ...out,
      meshWatertight: check.watertight,
      meshManifold: check.manifold,
      meshBadEdges: check.badEdges,
      meshVolumeMm3: check.volume,
      meshAnalyticMm3: analytic,
    };
    console.log(`${name}: mesh watertight=${check.watertight} manifold=${check.manifold} badEdges=${check.badEdges} volume=${(check.volume / 1000).toFixed(1)} cm³ (analytic ${(analytic / 1000).toFixed(1)})`);
  } else {
    console.log(`${name}: mesh check skipped — ${counted.toLocaleString()} triangles is over the 2M in-memory check limit`);
  }
  if (writeStl) {
    // Written from the collected triangles (one build — the
    // streaming writeBinaryStl re-builds, and is verified by
    // the unit test on the pocket).
    const fd = openSync(`${OUT_DIR}/${name}.stl`, "w");
    try {
      const written = writeBinaryStlTriangles(tris, {
        write(data: Uint8Array): void {
          let off = 0;
          while (off < data.length) off += writeSync(fd, data, off, data.length - off);
        },
      });
      out.stlBytes = written.bytes;
      console.log(`${name}: STL written, ${(written.bytes / 1e6).toFixed(2)} MB`);
    } finally {
      closeSync(fd);
    }
  }
  return out;
}

/** Run a job on the GPU slice engine (full or the first N
 * slices) and return the read-back grid + the prepass. */
async function gpuSim(
  name: string, job: Record<string, unknown>, device: GPUDevice,
  opts: { sliceCutSeconds?: number; maxSlices?: number } = {},
): Promise<{ grid: SimGrid; prep: PreparedSim; pp: PrepassResult }> {
  const prep: PreparedSim = prepareSim(job);
  const pp: PrepassResult = runPrepass(prep, opts);
  const handle = createGpuSliceEngine(pp, device);
  try {
    const manager = createSliceManager(prep, pp, handle.engine, { retainDeltaLog: false });
    let slicesRun = 0;
    let outcome;
    while ((outcome = await stepSliceAsync(manager)) !== null) {
      slicesRun++;
      if (opts.maxSlices !== undefined && slicesRun >= opts.maxSlices) break;
    }
    await device.queue.onSubmittedWorkDone();
    await handle.readbackGrid();
    console.log(`${name}: GPU sim ${slicesRun}/${pp.slices.length} slices`);
    return { grid: pp.grid, prep, pp };
  } finally {
    handle.dispose();
  }
}

const dawn = await acquireDawn();
try {
  const containerJob = JSON.parse(readFileSync("docs-v4/bench/runs/jobs/container/job.json", "utf8")) as Record<string, unknown>;
  const eightJob = JSON.parse(readFileSync("docs-v4/bench/runs/jobs/eight_parts/job.json", "utf8")) as Record<string, unknown>;
  const kookabusJob = JSON.parse(readFileSync("docs-v4/bench/runs/jobs/kookabus/job.json", "utf8")) as Record<string, unknown>;

  // --- container (CPU oracle sim) ---
  if (!rows.find((r) => r.job === "container")) {
    const prep = prepareSim(containerJob);
    const { grid } = simulateAllIntervals(prep);
    const pp = runPrepass(prep, { sliceCutSeconds: 10 });
    const meta: CwsimWriteMetadata = { toolpathsHash: tierDigestFor(prep), sliceIndex: pp.slices.length, moves: prep.flat.moves.length, sheetXMm: prep.stock.x_mm, sheetYMm: prep.stock.y_mm };
    const ray = await raycastJob("container", grid, dawn.device);
    const mesh = meshJob("container", grid, true);
    const cwsimSink = createFileCwsimSink(`${OUT_DIR}/container.cwsim`);
    const cwsim = writeCwsim(grid, meta, null, cwsimSink.sink);
    cwsimSink.close();
    rows.push({
      job: "container",
      note: "CPU oracle sim; no F-map (not a verified sim)",
      pitchMm: grid.pitchMm,
      chunks: `${grid.chunksX}×${grid.chunksY}`,
      columns: grid.nx * grid.ny,
      slices: pp.slices.length,
      moves: prep.flat.moves.length,
      raycastGpuMs: ray.gpuMs,
      agreeDepthOverTol: ray.agree.depthOverTol,
      agreeMaxDepthDiff: ray.agree.maxDepthDiff,
      agreeColorOverTol: ray.agree.colorOverTol,
      agreeMaxColorDiff: ray.agree.maxColorDiff,
      ...mesh,
      cwsimBytes: cwsim.bytes,
      cwsimChunks: cwsim.chunks,
    });
    save();
    console.log(`container: raycast ${ray.gpuMs.toFixed(0)} ms, agree depth ${ray.agree.depthOverTol}/${AGREE_W * AGREE_H} color ${ray.agree.colorOverTol}/${AGREE_W * AGREE_H}, .cwsim ${(cwsim.bytes / 1e6).toFixed(2)} MB`);
  } else {
    console.log("(skip container — already measured)");
  }

  // --- dense pack (doubled eight_parts, GPU sim) ---
  if (!rows.find((r) => r.job === "dense_pack")) {
    const doubled = tileJob(eightJob, 2, 1);
    const { grid, prep, pp } = await gpuSim("dense_pack", doubled, dawn.device, { sliceCutSeconds: 10 });
    const meta: CwsimWriteMetadata = { toolpathsHash: tierDigestFor(prep), sliceIndex: pp.slices.length, moves: prep.flat.moves.length, sheetXMm: prep.stock.x_mm, sheetYMm: prep.stock.y_mm };
    const ray = await raycastJob("dense_pack", grid, dawn.device);
    const mesh = meshJob("dense_pack", grid, false);
    const cwsimSink = createFileCwsimSink(`${OUT_DIR}/dense_pack.cwsim`);
    const cwsim = writeCwsim(grid, meta, null, cwsimSink.sink);
    cwsimSink.close();
    rows.push({
      job: "dense_pack",
      note: "doubled eight_parts (tileJob 2×1), GPU sim; no F-map",
      pitchMm: grid.pitchMm,
      chunks: `${grid.chunksX}×${grid.chunksY}`,
      columns: grid.nx * grid.ny,
      slices: pp.slices.length,
      moves: prep.flat.moves.length,
      raycastGpuMs: ray.gpuMs,
      agreeDepthOverTol: ray.agree.depthOverTol,
      agreeMaxDepthDiff: ray.agree.maxDepthDiff,
      agreeColorOverTol: ray.agree.colorOverTol,
      agreeMaxColorDiff: ray.agree.maxColorDiff,
      ...mesh,
      cwsimBytes: cwsim.bytes,
      cwsimChunks: cwsim.chunks,
    });
    save();
    console.log(`dense_pack: raycast ${ray.gpuMs.toFixed(0)} ms, agree depth ${ray.agree.depthOverTol}/${AGREE_W * AGREE_H} color ${ray.agree.colorOverTol}/${AGREE_W * AGREE_H}, .cwsim ${(cwsim.bytes / 1e6).toFixed(2)} MB`);
  } else {
    console.log("(skip dense_pack — already measured)");
  }

  // --- Kookabus (GPU sim, first 50 slices — the facing phase) ---
  // Skipped by default (RUN_KOOKABUS = false): see the header.
  // The first-50-slices GPU sim is a partial sim, not the
  // 2,359 s full run; the partial grid is the densest part of
  // the job, and the render is stated as partial, not full.
  const RUN_KOOKABUS = false;
  if (RUN_KOOKABUS && !rows.find((r) => r.job === "kookabus_partial")) {
    const { grid, prep, pp } = await gpuSim("kookabus_partial", kookabusJob, dawn.device, { sliceCutSeconds: 10, maxSlices: 50 });
    const meta: CwsimWriteMetadata = { toolpathsHash: tierDigestFor(prep), sliceIndex: pp.slices.length, moves: prep.flat.moves.length, sheetXMm: prep.stock.x_mm, sheetYMm: prep.stock.y_mm };
    const ray = await raycastJob("kookabus_partial", grid, dawn.device);
    const cwsimSink = createFileCwsimSink(`${OUT_DIR}/kookabus_partial.cwsim`);
    const cwsim = writeCwsim(grid, meta, null, cwsimSink.sink);
    cwsimSink.close();
    rows.push({
      job: "kookabus_partial",
      note: "GPU sim, first 50/469 slices (facing phase); no mesh (not required), no F-map",
      pitchMm: grid.pitchMm,
      chunks: `${grid.chunksX}×${grid.chunksY}`,
      columns: grid.nx * grid.ny,
      slices: 50,
      moves: prep.flat.moves.length,
      raycastGpuMs: ray.gpuMs,
      agreeDepthOverTol: ray.agree.depthOverTol,
      agreeMaxDepthDiff: ray.agree.maxDepthDiff,
      agreeColorOverTol: ray.agree.colorOverTol,
      agreeMaxColorDiff: ray.agree.maxColorDiff,
      cwsimBytes: cwsim.bytes,
      cwsimChunks: cwsim.chunks,
    });
    save();
    console.log(`kookabus_partial: raycast ${ray.gpuMs.toFixed(0)} ms, agree depth ${ray.agree.depthOverTol}/${AGREE_W * AGREE_H} color ${ray.agree.colorOverTol}/${AGREE_W * AGREE_H}, .cwsim ${(cwsim.bytes / 1e6).toFixed(2)} MB`);
  } else if (!RUN_KOOKABUS) {
    console.log("(skip kookabus_partial — RUN_KOOKABUS is false; see the header)");
  } else {
    console.log("(skip kookabus_partial — already measured)");
  }

  console.log(`\nwrote ${OUT_JSON}`);
} finally {
  dawn.dispose();
}
