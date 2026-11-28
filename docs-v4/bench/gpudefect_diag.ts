// gpudefect_diag.ts — scratch diagnostic for the GPU delta-log
// entry-recording defect (V4.20, filed Nov 28, 2026).
//
// Runs the first N slices of a job on the CPU oracle and on the
// v2 GPU kernel (same pre-pass, same slice partition) and compares
// the per-slice (col, endpoint) entry sets. On the first mismatch
// it dumps the missing pairs with their (i, j, chunk, tile), the
// slice's moves, and whether each missing pair shows up in a
// later GPU slice or in the GPU grid's values after the run.
//
// Usage: bun docs-v4/bench/gpudefect_diag.ts [job.json] [slices]
//   default: the Kookabus job, 12 slices.
import { readFileSync } from "node:fs";
import { prepareSim } from "../../lib/execution/sim.ts";
import { runPrepass } from "../../lib/execution/sim_prepass.ts";
import {
  createCpuSliceEngine,
  createSliceManager,
  stepSlice,
  stepSliceAsync,
} from "../../lib/execution/sim_slices.ts";
import type { PackedDeltaEntries } from "../../lib/execution/sim_slices.ts";
import { createGpuSliceEngine } from "../../lib/execution/sim_gpu_v2.ts";
import { acquireDawn } from "../../lib/execution/dawn.ts";
import { gridEndpointValue } from "../../lib/execution/sim_grid.ts";

const JOB = process.argv[2] ?? "docs-v4/bench/runs/jobs/kookabus/job.json";
const N = Number(process.argv[3] ?? "12");

function keySet(e: PackedDeltaEntries): Set<number> {
  const s = new Set<number>();
  for (let k = 0; k < e.cols.length; k++) s.add(e.cols[k] * 16 + e.endpoints[k]);
  return s;
}

const job = JSON.parse(readFileSync(JOB, "utf8")) as Record<string, unknown>;

// CPU: first N slices, entries retained.
const prepC = prepareSim(job);
const ppC = runPrepass(prepC);
const cpuMan = createSliceManager(prepC, ppC, createCpuSliceEngine());
for (let s = 0; s < N; s++) {
  if (!stepSlice(cpuMan)) break;
}
console.log(`cpu: ${cpuMan.nextSlice} slices, ${cpuMan.totalEntries} entries`);

// GPU: first N slices, entries captured per outcome.
const prepG = prepareSim(job);
const ppG = runPrepass(prepG);
const dawn = await acquireDawn();
try {
  const handle = createGpuSliceEngine(ppG, dawn.device);
  try {
    const gpuMan = createSliceManager(prepG, ppG, handle.engine, { retainDeltaLog: false });
    const gpuSets: Set<number>[] = [];
    const gpuEntries: PackedDeltaEntries[] = [];
    for (let s = 0; s < N; s++) {
      const out = await stepSliceAsync(gpuMan);
      if (!out) break;
      gpuSets.push(keySet(out.deltaEntries!));
      gpuEntries.push(out.deltaEntries!);
    }
    console.log(`gpu: ${gpuMan.nextSlice} slices, ${gpuMan.totalEntries} entries, ${handle.bails()} bails, ${handle.dispatches()} dispatches`);
    const nx = ppC.grid.nx;
    const chunksX = ppC.grid.chunksX;
    let firstDumped = false;
    for (let s = 0; s < Math.min(cpuMan.nextSlice, gpuSets.length); s++) {
      const c = keySet(cpuMan.deltaEntries[s]);
      const g = gpuSets[s];
      const cpuOnly = [...c].filter((k) => !g.has(k));
      const gpuOnly = [...g].filter((k) => !c.has(k));
      console.log(`slice ${s}: cpu ${c.size} gpu ${g.size} cpu-only ${cpuOnly.length} gpu-only ${gpuOnly.length}`);
      if (cpuOnly.length > 0 && !firstDumped) {
        firstDumped = true;
        const slice = ppC.slices[s];
        console.log(`--- first mismatch: slice ${s} moves [${slice.startMove}, ${slice.endMove}) (${slice.endMove - slice.startMove} moves), dispatch chunks ${slice.dispatchChunks.length}`);
        // The slice's moves: distinct tools + sides.
        const tools = new Map<string, number>();
        for (let mi = slice.startMove; mi < slice.endMove; mi++) {
          const m = prepC.flat.moves[mi];
          const op = prepC.flat.operations[m.opIndex];
          const key = `${op.toolId}/${op.side}`;
          tools.set(key, (tools.get(key) ?? 0) + 1);
        }
        console.log(`  moves by tool/side: ${[...tools.entries()].map(([k, v]) => `${k}×${v}`).join(", ")}`);
        // The missing pairs: (col, endpoint) -> i, j, chunk, tile.
        const cpuPacked = cpuMan.deltaEntries[s];
        const byKey = new Map<number, { old: number; nw: number }>();
        for (let k = 0; k < cpuPacked.cols.length; k++) {
          byKey.set(cpuPacked.cols[k] * 16 + cpuPacked.endpoints[k], { old: cpuPacked.olds[k], nw: cpuPacked.news[k] });
        }
        const chunks = new Map<number, number>();
        const endpoints = new Map<number, number>();
        for (const k of cpuOnly) {
          const col = Math.floor(k / 16);
          const ep = k % 16;
          const i = col % nx;
          const j = Math.floor(col / nx);
          const chunkIdx = Math.floor(j / 256) * chunksX + Math.floor(i / 256);
          chunks.set(chunkIdx, (chunks.get(chunkIdx) ?? 0) + 1);
          endpoints.set(ep, (endpoints.get(ep) ?? 0) + 1);
        }
        console.log(`  missing by endpoint: ${[...endpoints.entries()].map(([e, v]) => `ep${e}×${v}`).join(", ")}`);
        console.log(`  missing by chunk: ${[...chunks.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([c, v]) => `chunk ${c}×${v}`).join(", ")} (of ${chunks.size} chunks)`);
        // Sample the first 15 missing pairs in detail.
        console.log(`  sample (col, ep, i, j, chunk, cpu old -> new):`);
        for (const k of cpuOnly.slice(0, 15)) {
          const col = Math.floor(k / 16);
          const ep = k % 16;
          const i = col % nx;
          const j = Math.floor(col / nx);
          const chunkIdx = Math.floor(j / 256) * chunksX + Math.floor(i / 256);
          const v = byKey.get(k)!;
          console.log(`    col ${col} ep ${ep} i ${i} j ${j} chunk ${chunkIdx} old ${v.old} -> new ${v.nw}`);
        }
        // Do the missing pairs appear in a LATER gpu slice?
        let later = 0;
        for (const k of cpuOnly) {
          for (let t = s + 1; t < gpuSets.length; t++) {
            if (gpuSets[t].has(k)) { later++; break; }
          }
        }
        console.log(`  missing pairs that appear in a later GPU slice (within ${gpuSets.length}): ${later} of ${cpuOnly.length}`);
      }
    }
    // Sync the GPU grid and check the first mismatch slice's
    // missing pairs against the GPU's endpoint values: did the
    // GPU lower them at all (by the end of the run)?
    if (firstDumped) {
      await handle.readbackGrid();
      const s = gpuSets.findIndex((_, i) => {
        const c = keySet(cpuMan.deltaEntries[i]);
        return [...c].some((k) => !gpuSets[i].has(k));
      });
      const c = keySet(cpuMan.deltaEntries[s]);
      const missing = [...c].filter((k) => !gpuSets[s].has(k));
      const cpuPacked = cpuMan.deltaEntries[s];
      const byKey = new Map<number, { old: number; nw: number }>();
      for (let k = 0; k < cpuPacked.cols.length; k++) {
        byKey.set(cpuPacked.cols[k] * 16 + cpuPacked.endpoints[k], { old: cpuPacked.olds[k], nw: cpuPacked.news[k] });
      }
      let lowered = 0;
      let notLowered = 0;
      let loweredLater = 0;
      for (const k of missing) {
        const col = Math.floor(k / 16);
        const ep = k % 16;
        const v = byKey.get(k)!;
        const gv = gridEndpointValue(gpuMan.grid, col, ep);
        if (gv === v.nw) lowered++;
        else if (gv === v.old) notLowered++;
        else loweredLater++;
      }
      console.log(`after ${gpuSets.length} slices, GPU grid for slice ${s}'s missing pairs: at CPU new ${lowered}, still at CPU old ${notLowered}, at some other value ${loweredLater}`);
    }
  } finally {
    handle.dispose();
  }
} finally {
  dawn.dispose();
}
