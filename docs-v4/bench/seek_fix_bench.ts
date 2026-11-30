// docs-v4/bench/seek_fix_bench.ts — V4.12 seek fix: reproduce the Slice 10
// seek baseline (latency + RSS) on the Kookabus log, then measure the
// fix candidates. Usage:
//   bun docs-v4/bench/seek_fix_bench.ts baseline   — current loader + apply
//   bun docs-v4/bench/seek_fix_bench.ts order      — entry order per slice
//   bun docs-v4/bench/seek_fix_bench.ts apply      — apply variants head to head
// All modes use the on-disk GPU-built log
// docs-v4/bench/runs/staging_proof_kookabus/sim/delta.bin (73,368,707 entries).

import { readFileSync } from "node:fs";
import { prepareSim, prepareSimGrid, simulateRangeIntervals } from "../../lib/execution/sim.ts";
import { allocatedColumns, allocatedPlanesBytes, createSimGrid } from "../../lib/execution/sim_grid.ts";
import { parseSeekData, parseSeekDataFromFile, seekTo, createSeekState, applySliceForward, gridsEqual, buildSeekData } from "../../lib/execution/sim_seek.ts";
import type { SeekData } from "../../lib/execution/sim_seek.ts";

const mode = process.argv[2] ?? "baseline";
const job = JSON.parse(readFileSync("docs-v4/bench/runs/jobs/kookabus/job.json", "utf8")) as Record<string, unknown>;
const LOG = "docs-v4/bench/runs/staging_proof_kookabus/sim/delta.bin";

function rssMB(): number {
  return process.memoryUsage().rss / 1048576;
}
function peakMB(): number {
  return process.resourceUsage().maxRSS / 1024;
}
function gc(): void {
  // Bun.gc is available under Bun; force a full collection so the
  // RSS checkpoints measure live data, not unreclaimed garbage.
  (globalThis as unknown as { Bun?: { gc: (force: boolean) => void } }).Bun?.gc(true);
}
function stamp(label: string): void {
  console.log(`${label}: rss ${rssMB().toFixed(0)} MB (peak ${peakMB().toFixed(0)} MB)`);
}

function loadCurrent(): SeekData {
  const t0 = performance.now();
  const bytes = new Uint8Array(readFileSync(LOG));
  const readMs = performance.now() - t0;
  stamp(`after readFileSync+copy (${(bytes.byteLength / 1e6).toFixed(1)} MB)`);
  const p0 = performance.now();
  const data = parseSeekData(bytes);
  const parseMs = performance.now() - p0;
  stamp("after parseSeekData");
  console.log(`load: read ${readMs.toFixed(0)} ms, parse ${parseMs.toFixed(0)} ms, ${data.slices.length} slices, ${data.moves} moves`);
  return data;
}

if (mode === "baseline") {
  const prep = prepareSim(job);
  stamp("after prepareSim");
  const data = loadCurrent();
  gc();
  stamp("after parse + gc");
  const grid = createSimGrid(prep.stock, data.pitchMm, data.nx, data.ny);
  grid.tiers.set(data.tierTable);
  stamp("after grid build");
  const state = createSeekState();
  const targets = [0, Math.floor(data.moves * 0.25), Math.floor(data.moves * 0.5), Math.floor(data.moves * 0.75), data.moves, 0, data.moves];
  let totalEntries = 0;
  for (const t of targets) {
    const rep = seekTo(data, prep, grid, state, t);
    const entries = data.slices.reduce((n, s, i) => n, 0);
    void entries;
    console.log(`seek to move ${t}: ${rep.seekMs.toFixed(0)} ms (from ${rep.fromMove}, applied ${rep.appliedSlices} slices, reverted ${rep.revertedSlices}, resimulated ${rep.resimulatedMoves} moves)`);
    stamp(`  after seek to ${t}`);
  }
  totalEntries = data.slices.reduce((n, s) => n + s.entries.cols.length, 0);
  console.log(`total entries: ${totalEntries.toLocaleString()}; seek grid: alloc ${allocatedColumns(grid).toLocaleString()} cols, planes ${(allocatedPlanesBytes(grid) / 1e6).toFixed(1)} MB`);
  gc();
  stamp("end + gc");
} else if (mode === "order") {
  const data = loadCurrent();
  // Entry order + distribution per slice: is cols ascending? How many
  // chunk transitions? (The fast apply depends on the order.)
  const nx = data.nx;
  const probe = [0, 1, 2, 10, 11, 50, 100, 200, 400, 468];
  for (const si of probe) {
    const s = data.slices[si];
    if (!s) continue;
    const cols = s.entries.cols;
    let ascending = true;
    let chunkTransitions = 0;
    let prevChunk = -1;
    for (let k = 0; k < cols.length; k++) {
      if (k > 0 && cols[k] < cols[k - 1]) ascending = false;
      const chunk = ((cols[k] / nx) | 0) >> 8;
      // chunk id = (cy * chunksX + cx); approximate with col / (256*nx)
      const cid = Math.floor(cols[k] / (256 * nx)) * 1000 + Math.floor((cols[k] % nx) / 256);
      void chunk;
      if (cid !== prevChunk) {
        chunkTransitions++;
        prevChunk = cid;
      }
      if (k > 200000 && !ascending) break;
    }
    console.log(`slice ${si}: ${cols.length.toLocaleString()} entries, ascending=${ascending}, chunk transitions~${chunkTransitions}`);
  }
  // Entry count distribution across slices.
  let max = 0;
  let maxSi = 0;
  let first50 = 0;
  for (let i = 0; i < data.slices.length; i++) {
    const n = data.slices[i].entries.cols.length;
    if (n > max) { max = n; maxSi = i; }
    if (i < 50) first50 += n;
  }
  const total = data.slices.reduce((n, s) => n + s.entries.cols.length, 0);
  console.log(`total ${total.toLocaleString()} entries; max slice ${maxSi} with ${max.toLocaleString()}; first 50 slices hold ${first50.toLocaleString()} (${(100 * first50 / total).toFixed(1)}%)`);
} else if (mode === "apply") {
  const data = loadCurrent();
  const prep = prepareSim(job);
  const grid = createSimGrid(prep.stock, data.pitchMm, data.nx, data.ny);
  grid.tiers.set(data.tierTable);
  // Time the current apply over a fixed range (slices 0..59, the
  // entry-heavy head) on a fresh grid, then again (warm chunks).
  const range = data.slices.slice(0, 60);
  const entries = range.reduce((n, s) => n + s.entries.cols.length, 0);
  const t0 = performance.now();
  for (const s of range) applySliceForward(grid, s);
  const coldMs = performance.now() - t0;
  console.log(`current apply, slices 0..59 (${entries.toLocaleString()} entries): ${coldMs.toFixed(0)} ms cold = ${(entries / (coldMs / 1000) / 1e6).toFixed(1)}M entries/s`);
  const t1 = performance.now();
  for (const s of range) applySliceForward(grid, s);
  const warmMs = performance.now() - t1;
  console.log(`current apply, slices 0..59 again: ${warmMs.toFixed(0)} ms warm = ${(entries / (warmMs / 1000) / 1e6).toFixed(1)}M entries/s`);
  // Full forward jump 0 -> moves on a fresh grid (the Slice 10 target).
  const grid2 = createSimGrid(prep.stock, data.pitchMm, data.nx, data.ny);
  grid2.tiers.set(data.tierTable);
  const state = createSeekState();
  const rep = seekTo(data, prep, grid2, state, data.moves);
  console.log(`seekTo 0 -> ${data.moves}: ${rep.seekMs.toFixed(0)} ms (applied ${rep.appliedSlices}, resimulated ${rep.resimulatedMoves})`);
  const rep2 = seekTo(data, prep, grid2, state, 0);
  console.log(`seekTo ${data.moves} -> 0: ${rep2.seekMs.toFixed(0)} ms (reverted ${rep2.revertedSlices}, resimulated ${rep2.resimulatedMoves})`);
} else if (mode === "probe") {
  // Isolate the seek's ~1.2 GB transient: apply-only vs resim-only,
  // and the dedupe potential (unique (col,endpoint) pairs), and
  // sortedness within chunk runs (for the incremental fast apply).
  const data = loadCurrent();
  const prep = prepareSim(job);
  gc();
  stamp("before apply-only");
  const gridA = createSimGrid(prep.stock, data.pitchMm, data.nx, data.ny);
  gridA.tiers.set(data.tierTable);
  const t0 = performance.now();
  for (const s of data.slices) applySliceForward(gridA, s);
  console.log(`apply-only, all 469 slices: ${(performance.now() - t0).toFixed(0)} ms`);
  stamp("after apply-only");
  gc();
  stamp("after apply-only + gc");
  // Resim-only: fresh grid, resimulate the first slice's moves (the
  // 0 -> 17691 seek resimulated 407 moves).
  const gridB = createSimGrid(prep.stock, data.pitchMm, data.nx, data.ny);
  gridB.tiers.set(data.tierTable);
  const { simulateRangeIntervals } = await import("../../lib/execution/sim.ts");
  const r0 = performance.now();
  simulateRangeIntervals(gridB, prep.flat, prep.tools, 0, 407);
  console.log(`resim-only, moves 0..407: ${(performance.now() - r0).toFixed(0)} ms`);
  stamp("after resim-only");
  gc();
  stamp("after resim-only + gc");
  // Unique (col,endpoint) pairs across the whole log (dedupe potential).
  const nx = data.nx;
  const ny = data.ny;
  const seen = new Uint16Array(nx * ny); // 16-bit mask per column (endpoints 0..15)
  let unique = 0;
  let total = 0;
  const u0 = performance.now();
  for (const s of data.slices) {
    const e = s.entries;
    for (let k = 0; k < e.cols.length; k++) {
      total++;
      const mask = 1 << e.endpoints[k];
      if ((seen[e.cols[k]] & mask) === 0) {
        seen[e.cols[k]] |= mask;
        unique++;
      }
    }
  }
  console.log(`unique (col,endpoint) pairs: ${unique.toLocaleString()} of ${total.toLocaleString()} entries (${(100 * unique / total).toFixed(1)}%) in ${(performance.now() - u0).toFixed(0)} ms`);
  // Sortedness within chunk runs: for slice 1, split into chunk runs
  // and check whether cols ascend inside each run.
  const s1 = data.slices[1];
  const cols1 = s1.entries.cols;
  let runs = 0;
  let sortedRuns = 0;
  let runLen = 0;
  let runSorted = true;
  let prevCol = -1;
  let prevChunk = -1;
  for (let k = 0; k < cols1.length; k++) {
    const c = cols1[k];
    const chunk = ((c / nx) | 0) >> 8;
    const cx = (c % nx) >> 8;
    const cid = chunk * 100 + cx;
    if (cid !== prevChunk) {
      if (runLen > 0) { runs++; if (runSorted) sortedRuns++; }
      runLen = 0; runSorted = true; prevChunk = cid;
    }
    if (runLen > 0 && c < prevCol) runSorted = false;
    runLen++;
    prevCol = c;
  }
  if (runLen > 0) { runs++; if (runSorted) sortedRuns++; }
  console.log(`slice 1: ${runs} chunk runs, ${sortedRuns} sorted within the run`);
} else if (mode === "stream") {
  // Streaming loader vs the current loader, same process: load time,
  // peak RSS, parsed-data equality, then the Slice 10 seek sequence
  // on the streamed data.
  const prep = prepareSim(job);
  stamp("after prepareSim");
  const t0 = performance.now();
  const streamed = await parseSeekDataFromFile(LOG);
  const streamMs = performance.now() - t0;
  stamp("after streaming load");
  console.log(`streaming load: ${streamMs.toFixed(0)} ms, ${streamed.slices.length} slices, ${streamed.moves} moves`);
  gc();
  stamp("after streaming load + gc");
  const t1 = performance.now();
  const current = loadCurrent();
  const currentMs = performance.now() - t1;
  gc();
  stamp("after current load + gc");
  console.log(`current load total: ${currentMs.toFixed(0)} ms (read+parse, this process)`);
  // Equality: same slices, same entry counts, same values (checksum
  // per slice over cols + news — the order is identical, so a sum
  // is a valid checksum here).
  let equal = streamed.slices.length === current.slices.length && streamed.moves === current.moves;
  for (let i = 0; i < streamed.slices.length && equal; i++) {
    const a = streamed.slices[i].entries;
    const b = current.slices[i].entries;
    if (a.cols.length !== b.cols.length) { equal = false; break; }
    let sa = 0, sb = 0, na = 0, nb = 0;
    for (let k = 0; k < a.cols.length; k++) { sa += a.cols[k]; sb += b.cols[k]; na += a.news[k]; nb += b.news[k]; }
    if (sa !== sb || na !== nb) { equal = false; break; }
  }
  console.log(`streamed parse identical to current parse: ${equal}`);
  // The Slice 10 seek sequence on the streamed data.
  const grid = createSimGrid(prep.stock, streamed.pitchMm, streamed.nx, streamed.ny);
  grid.tiers.set(streamed.tierTable);
  const state = createSeekState();
  const targets = [0, Math.floor(streamed.moves * 0.25), Math.floor(streamed.moves * 0.5), Math.floor(streamed.moves * 0.75), streamed.moves, 0, streamed.moves];
  for (const t of targets) {
    const rep = seekTo(streamed, prep, grid, state, t);
    console.log(`seek to move ${t}: ${rep.seekMs.toFixed(0)} ms (from ${rep.fromMove}, applied ${rep.appliedSlices} slices, reverted ${rep.revertedSlices}, resimulated ${rep.resimulatedMoves} moves)`);
    stamp(`  after seek to ${t}`);
  }
  gc();
  stamp("end + gc");
  console.log(`peak RSS this process: ${peakMB().toFixed(0)} MB`);
} else if (mode === "clean") {
  // Clean measurement: streamed loader ONLY, GC before the seeks,
  // then the Slice 10 seek sequence + repeated full jumps (variance).
  const prep = prepareSim(job);
  stamp("after prepareSim");
  const t0 = performance.now();
  const data = await parseSeekDataFromFile(LOG);
  console.log(`streaming load: ${(performance.now() - t0).toFixed(0)} ms, ${data.slices.length} slices, ${data.moves} moves`);
  stamp("after streaming load");
  gc();
  stamp("after streaming load + gc");
  const grid = createSimGrid(prep.stock, data.pitchMm, data.nx, data.ny);
  grid.tiers.set(data.tierTable);
  const state = createSeekState();
  const targets = [0, Math.floor(data.moves * 0.25), Math.floor(data.moves * 0.5), Math.floor(data.moves * 0.75), data.moves, 0, data.moves];
  for (const t of targets) {
    const rep = seekTo(data, prep, grid, state, t);
    console.log(`seek to move ${t}: ${rep.seekMs.toFixed(0)} ms (from ${rep.fromMove}, applied ${rep.appliedSlices} slices, reverted ${rep.revertedSlices}, resimulated ${rep.resimulatedMoves} moves)`);
    stamp(`  after seek to ${t}`);
  }
  // Repeated full jumps (variance — the VM is shared, so one run lies).
  for (let r = 0; r < 3; r++) {
    const fwd = seekTo(data, prep, grid, state, data.moves);
    const back = seekTo(data, prep, grid, state, 0);
    console.log(`full jump repeat ${r}: forward ${fwd.seekMs.toFixed(0)} ms (applied ${fwd.appliedSlices}, resim ${fwd.resimulatedMoves}), back ${back.seekMs.toFixed(0)} ms (reverted ${back.revertedSlices}, resim ${back.resimulatedMoves})`);
  }
  gc();
  stamp("end + gc");
  console.log(`peak RSS this process: ${peakMB().toFixed(0)} MB`);
} else if (mode === "resim") {
  // Attribute the garbage of the 0→17,691 seek: apply slices 0..58
  // (no resim), GC, stamp; then resim the 266 moves of slice 59,
  // GC, stamp. Also count chunk promotions during the resim (a
  // promotion discards the old planes — up to 4 MB each).
  const prep = prepareSim(job);
  const data = await parseSeekDataFromFile(LOG);
  const grid = createSimGrid(prep.stock, data.pitchMm, data.nx, data.ny);
  grid.tiers.set(data.tierTable);
  stamp("after load");
  gc();
  stamp("after load + gc");
  for (let s = 0; s < 59; s++) applySliceForward(grid, data.slices[s]);
  stamp("after applying slices 0..58");
  gc();
  stamp("after applying slices 0..58 + gc");
  const tiersBefore = new Uint8Array(grid.tiers);
  const slice59 = data.slices[59];
  const t0 = performance.now();
  const stats = simulateRangeIntervals(grid, prep.flat, prep.tools, slice59.startMove, Math.floor(data.moves * 0.25));
  const resimMs = performance.now() - t0;
  let promotions = 0;
  for (let c = 0; c < grid.tiers.length; c++) if (grid.tiers[c] > tiersBefore[c]) promotions++;
  console.log(`resim ${stats.movesSimulated} moves in slice 59: ${resimMs.toFixed(0)} ms, ${stats.loweredWrites} lowered writes, ${promotions} chunk promotions`);
  stamp("after resim");
  gc();
  stamp("after resim + gc");
  console.log(`peak RSS this process: ${peakMB().toFixed(0)} MB`);
} else if (mode === "full") {
  // Full jumps only (no mid-slice target, so no resim): the clean
  // latency + peak for the target the task names. Repeated, so the
  // VM-load variance is visible.
  const prep = prepareSim(job);
  const data = await parseSeekDataFromFile(LOG);
  gc();
  stamp("after streaming load + gc");
  const grid = createSimGrid(prep.stock, data.pitchMm, data.nx, data.ny);
  grid.tiers.set(data.tierTable);
  const state = createSeekState();
  for (let r = 0; r < 4; r++) {
    const fwd = seekTo(data, prep, grid, state, data.moves);
    const back = seekTo(data, prep, grid, state, 0);
    console.log(`full jump ${r}: forward ${fwd.seekMs.toFixed(0)} ms (applied ${fwd.appliedSlices}, resim ${fwd.resimulatedMoves}), back ${back.seekMs.toFixed(0)} ms (reverted ${back.revertedSlices}, resim ${back.resimulatedMoves})`);
    stamp(`  after full jump ${r}`);
  }
  gc();
  stamp("end + gc");
  console.log(`peak RSS this process: ${peakMB().toFixed(0)} MB`);
} else if (mode === "jobs") {
  // The five smaller jobs (Slice 10's acceptance set): streamed load
  // + full seek + a mid-slice seek + back to 0, each compared
  // bit-identical (gridsEqual, all planes) against a fresh sim.
  // The bar is 0.5 s per seek.
  const names = ["machined", "eight_parts", "real_container_auto", "container", "kookabus"];
  for (const name of names) {
    const jobDir = `docs-v4/bench/runs/${name}`;
    const j = JSON.parse(readFileSync(`${jobDir}/job.json`, "utf8")) as Record<string, unknown>;
    const p = prepareSim(j);
    const t0 = performance.now();
    const d = await parseSeekDataFromFile(`${jobDir}/sim/delta.bin`);
    const loadMs = performance.now() - t0;
    const g = createSimGrid(p.stock, d.pitchMm, d.nx, d.ny);
    g.tiers.set(d.tierTable);
    const st = createSeekState();
    const freshTo = (n: number) => {
      const fg = createSimGrid(p.stock, d.pitchMm, d.nx, d.ny);
      fg.tiers.set(d.tierTable);
      simulateRangeIntervals(fg, p.flat, p.tools, 0, n);
      return fg;
    };
    const fwd = seekTo(d, p, g, st, d.moves);
    const fullEq = gridsEqual(g, freshTo(d.moves));
    const mid = Math.floor(d.moves / 2);
    const midRep = seekTo(d, p, g, st, mid);
    const midEq = gridsEqual(g, freshTo(mid));
    const back = seekTo(d, p, g, st, 0);
    const backEq = gridsEqual(g, freshTo(0));
    console.log(`${name}: load ${loadMs.toFixed(0)} ms, ${d.slices.length} slices, ${d.moves} moves | full ${fwd.seekMs.toFixed(0)} ms eq=${fullEq} | mid ${midRep.seekMs.toFixed(0)} ms (resim ${midRep.resimulatedMoves}) eq=${midEq} | back ${back.seekMs.toFixed(0)} ms eq=${backEq}`);
  }
  console.log(`peak RSS this process: ${peakMB().toFixed(0)} MB`);
} else if (mode === "jobs-mem") {
  // The five smaller jobs, in-memory (their on-disk logs are v1 —
  // only the staging Kookabus has a v2 log): build the seek data
  // with the oracle, then full + mid-slice + back seeks, each
  // bit-identical (gridsEqual, all planes) against a fresh sim.
  // The bar is 0.5 s per seek. The fresh reference runs on the
  // LOG's grid (the prepass grid) — not prepareSimGrid's stock
  // grid, which is coarser for eight_parts/Kookabus (§9.4) and
  // would make the comparison meaningless. Optional argv[3]
  // restricts the run to one job (the five in one process OOM
  // on this VM — the Kookabus build alone peaks past the cap
  // when the earlier jobs' garbage is still uncollected).
  const only = process.argv[3] as string | undefined;
  const names = ["machined", "eight_parts", "real_container_auto", "container", "kookabus"]
    .filter((n) => !only || n === only);
  for (const name of names) {
    const jobDir = `docs-v4/bench/runs/${name}`;
    const j = JSON.parse(readFileSync(`${jobDir}/job.json`, "utf8")) as Record<string, unknown>;
    const p = prepareSim(j);
    const t0 = performance.now();
    const { data: d } = buildSeekData(p, {});
    const buildMs = performance.now() - t0;
    const g = createSimGrid(p.stock, d.pitchMm, d.nx, d.ny);
    g.tiers.set(d.tierTable);
    const st = createSeekState();
    const freshTo = (n: number) => {
      const fg = createSimGrid(p.stock, d.pitchMm, d.nx, d.ny);
      fg.tiers.set(d.tierTable);
      simulateRangeIntervals(fg, p.flat, p.tools, 0, n);
      return fg;
    };
    const fwd = seekTo(d, p, g, st, d.moves);
    const fullEq = gridsEqual(g, freshTo(d.moves));
    const mid = Math.floor(d.moves / 2);
    const midRep = seekTo(d, p, g, st, mid);
    const midEq = gridsEqual(g, freshTo(mid));
    const back = seekTo(d, p, g, st, 0);
    const backEq = gridsEqual(g, freshTo(0));
    console.log(`${name}: build ${buildMs.toFixed(0)} ms, ${d.slices.length} slices, ${d.moves} moves, ${d.slices.reduce((n, s) => n + s.entries.cols.length, 0)} entries, log grid ${d.nx}x${d.ny}@${d.pitchMm} vs stock ${p.grid.nx}x${p.grid.ny}@${p.grid.pitchMm} | full ${fwd.seekMs.toFixed(0)} ms eq=${fullEq} | mid ${midRep.seekMs.toFixed(0)} ms (resim ${midRep.resimulatedMoves}) eq=${midEq} | back ${back.seekMs.toFixed(0)} ms eq=${backEq}`);
  }
  console.log(`peak RSS this process: ${peakMB().toFixed(0)} MB`);
} else {
  console.error(`unknown mode: ${mode} (baseline | order | apply | probe | stream | clean | resim | full | jobs | jobs-mem [name])`);
  process.exit(2);
}
