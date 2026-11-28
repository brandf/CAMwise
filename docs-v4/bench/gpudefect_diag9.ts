// gpudefect_diag9.ts — diagnose the post-slice-50 entry loss
// (the full Kookabus proof found 129,905 set mismatches and an
// integrity failure at chunk 106 col 44900 ep 1: the GPU grid
// holds 0 but the GPU log replays to 22). Runs the CPU + GPU for
// the first N slices (streamed, retainDeltaLog: false — the
// whole-log load OOMs this VM) and compares per-slice entry sets
// with sorted Uint32Array merge (no JS Sets — a Set of 1.9M keys
// is ~200 MB). Dumps the mismatch detail for the worst slices
// (tool/side/endpoint/chunk breakdown + a sample with the
// covering segments) and traces the integrity-failure column.
//
// Usage: bun docs-v4/bench/gpudefect_diag9.ts [N=110]
import { readFileSync } from "node:fs";
import { prepareSim } from "../../lib/execution/sim.ts";
import { runPrepass, enumerateSegments } from "../../lib/execution/sim_prepass.ts";
import { createSliceManager, createCpuSliceEngine, stepSlice, stepSliceAsync, emptyPackedEntries } from "../../lib/execution/sim_slices.ts";
import type { PackedDeltaEntries } from "../../lib/execution/sim_slices.ts";
import { acquireDawn } from "../../lib/execution/dawn.ts";
import { createGpuSliceEngine } from "../../lib/execution/sim_gpu_v2.ts";
import { gridEndpointValue } from "../../lib/execution/sim_grid.ts";

const JOB = "docs-v4/bench/runs/jobs/kookabus/job.json";
const N = Number(process.argv[2] ?? "110");
const FAIL_COL = 44900;

function sortedKeys(e: PackedDeltaEntries): Uint32Array {
  const out = new Uint32Array(e.cols.length);
  for (let k = 0; k < e.cols.length; k++) out[k] = e.cols[k] * 16 + e.endpoints[k];
  out.sort();
  return out;
}
// Merge-compare two sorted key arrays; returns [cpuOnly, gpuOnly] key arrays.
function diffSorted(a: Uint32Array, b: Uint32Array): [Uint32Array, Uint32Array] {
  const ao: number[] = [];
  const bo: number[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; }
    else if (a[i] < b[j]) { ao.push(a[i]); i++; }
    else { bo.push(b[j]); j++; }
  }
  while (i < a.length) { ao.push(a[i]); i++; }
  while (j < b.length) { bo.push(b[j]); j++; }
  return [new Uint32Array(ao), new Uint32Array(bo)];
}

const job = JSON.parse(readFileSync(JOB, "utf8")) as Record<string, unknown>;
const prepC = prepareSim(job);
const ppC = runPrepass(prepC);
const cpuMan = createSliceManager(prepC, ppC, createCpuSliceEngine());
// The CPU engine's outcome carries no entries — finishSlice
// gathers them from the recorder into manager.deltaEntries, but
// ONLY when retainDeltaLog is true (the default). So retain them
// and drop each slice's entries right after comparing (below).
// Store only the SORTED KEYS per CPU slice (4 B/entry, not the
// full 16 B packed entries — 110 slices is ~45M entries and the
// full arrays OOM this VM). The failure-column trace runs here,
// while the full entries are still in hand.
const cpuKeys: Uint32Array[] = [];
for (let s = 0; s < N; s++) {
  const out = stepSlice(cpuMan);
  if (!out) break;
  const e = cpuMan.deltaEntries[s];
  for (let k = 0; k < e.cols.length; k++) {
    if (e.cols[k] === FAIL_COL) {
      console.log(`CPU slice ${s}: col ${FAIL_COL} ep ${e.endpoints[k]} old ${e.olds[k]} new ${e.news[k]}`);
    }
  }
  cpuKeys.push(sortedKeys(e));
}
console.log(`cpu: ${cpuKeys.length} slices`);

const prepG = prepareSim(job);
const ppG = runPrepass(prepG);
const dawn = await acquireDawn();
try {
  const handle = createGpuSliceEngine(ppG, dawn.device);
  try {
    const gpuMan = createSliceManager(prepG, ppG, handle.engine, { retainDeltaLog: false });
    const grid = { pitchMm: ppC.pitchMm, x0: prepC.stock.x_min, y0: prepC.stock.y_min, nx: ppC.grid.nx, ny: ppC.grid.ny, topMm: prepC.stock.top_mm };
    const nx = ppC.grid.nx;
    const chunksX = ppC.grid.chunksX;
    let worst: { slice: number; cpuOnly: Uint32Array; gpuOnly: Uint32Array } | null = null;
    for (let s = 0; s < N; s++) {
      const out = await stepSliceAsync(gpuMan);
      if (!out) break;
      const gpuE = out.deltaEntries;
      // Trace the failure column in the GPU log.
      for (let k = 0; k < gpuE.cols.length; k++) {
        if (gpuE.cols[k] === FAIL_COL) {
          console.log(`GPU slice ${s}: col ${FAIL_COL} ep ${gpuE.endpoints[k]} old ${gpuE.olds[k]} new ${gpuE.news[k]}`);
        }
      }
      const [cpuOnly, gpuOnly] = diffSorted(cpuKeys[s], sortedKeys(gpuE));
      const cpuCount = cpuKeys[s].length;
      if (cpuOnly.length > 0 || gpuOnly.length > 0) {
        console.log(`slice ${s}: cpu ${cpuCount} gpu ${gpuE.cols.length} cpu-only ${cpuOnly.length} gpu-only ${gpuOnly.length}`);
        if (!worst || cpuOnly.length > worst.cpuOnly.length) {
          worst = { slice: s, cpuOnly, gpuOnly };
        }
      }
      // Drop the CPU slice's keys AND its retained entries after
      // comparing (frees memory).
      cpuKeys[s] = new Uint32Array(0);
      cpuMan.deltaEntries[s] = emptyPackedEntries();
    }
    console.log(`gpu: ${N} slices, ${handle.bails()} bails`);
    if (worst) {
      const s = worst.slice;
      console.log(`worst slice: ${s} cpu-only ${worst.cpuOnly.length} gpu-only ${worst.gpuOnly.length}`);
      const endpoints = new Map<number, number>();
      const chunks = new Map<number, number>();
      for (let k = 0; k < worst.cpuOnly.length; k++) {
        const key = worst.cpuOnly[k];
        const col = Math.floor(key / 16);
        const ep = key % 16;
        const i = col % nx;
        const j = Math.floor(col / nx);
        const chunkIdx = Math.floor(j / 256) * chunksX + Math.floor(i / 256);
        endpoints.set(ep, (endpoints.get(ep) ?? 0) + 1);
        chunks.set(chunkIdx, (chunks.get(chunkIdx) ?? 0) + 1);
      }
      console.log(`slice ${s} cpu-only by endpoint: ${[...endpoints.entries()].map(([e, v]) => `ep${e}x${v}`).join(", ")}`);
      console.log(`slice ${s} cpu-only by chunk (top 10): ${[...chunks.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([ch, v]) => `chunk ${ch}x${v}`).join(", ")} (of ${chunks.size} chunks)`);
      const slice = ppC.slices[s];
      const tools = new Map<string, number>();
      for (let mi = slice.startMove; mi < slice.endMove; mi++) {
        const m = prepC.flat.moves[mi];
        const op = prepC.flat.operations[m.opIndex];
        const key = `${op.toolId}/${op.side}`;
        tools.set(key, (tools.get(key) ?? 0) + 1);
      }
      console.log(`slice ${s} moves by tool/side: ${[...tools.entries()].map(([t, v]) => `${t}x${v}`).join(", ")}`);
      const recs = enumerateSegments(prepC.flat, prepC.tools, grid, slice.startMove, slice.endMove);
      console.log(`slice ${s} sample cpu-only (col, ep, i, j, chunk, covering moves):`);
      for (let k = 0; k < Math.min(8, worst.cpuOnly.length); k++) {
        const key = worst.cpuOnly[k];
        const col = Math.floor(key / 16);
        const ep = key % 16;
        const i = col % nx;
        const j = Math.floor(col / nx);
        const chunkIdx = Math.floor(j / 256) * chunksX + Math.floor(i / 256);
        const covering = recs.filter((r) => i >= r.i0 && i <= r.i1 && j >= r.j0 && j <= r.j1);
        const moves = covering.slice(0, 4).map((r) => `${r.moveIndex}:${r.tool.kind}/r${r.tool.radiusMm}`).join(" ");
        console.log(`  col ${col} ep ${ep} i ${i} j ${j} chunk ${chunkIdx} covering[${covering.length}]: ${moves}`);
      }
    }
    await handle.readbackGrid();
    console.log(`GPU grid endpoint-1 for col ${FAIL_COL} after ${N} slices: ${gridEndpointValue(gpuMan.grid, FAIL_COL, 1)}`);
    console.log(`CPU grid endpoint-1 for col ${FAIL_COL} after ${N} slices: ${gridEndpointValue(cpuMan.grid, FAIL_COL, 1)}`);
  } finally {
    handle.dispose();
  }
} finally {
  dawn.dispose();
}
