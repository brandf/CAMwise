// execution/sim_seek.test.ts — V4.20 Slice 6: the v2 delta log + seek (§6).
// Rewritten from the v1 test: the unit is the SLICE (~30 s of cut,
// the pre-pass's slices), the grid is the interval SimGrid, the
// entries are (column, endpoint, old, new) at 16 B, and the header
// carries the tier digest + the per-chunk tier table.
//
// The seek engine's contract: a grid sought to move N must be
// bit-identical to a fresh simulation of moves [0, N), for every N
// — forward, backward, and after arbitrary seek sequences. These
// tests run that contract on synthetic jobs (in-repo) and on the
// real container job when its fixture exists (skipped otherwise —
// the reference jobs live outside the repo).
import { describe, test, expect } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  prepareSim, simulateRangeIntervals, prepareSimGrid,
  type PreparedSim,
} from "./sim.ts";
import { createSimGrid, gridHeightAt, allocateChunk, allocatedChunkCount, allocatedPlanesBytes, isSolidChunk, cloneSimGrid, cloneSimGridForSnapshot, CHUNK_COLUMNS } from "./sim_grid.ts";
import type { SimGrid } from "./sim_grid.ts";
import { SLICE_CUT_SECONDS, runPrepass } from "./sim_prepass.ts";
import { createSliceManager, createCpuSliceEngine } from "./sim_slices.ts";
import { loadJobGeometry } from "./geometry.ts";
import {
  buildSeekData, buildSeekDataToFile, createSeekBuilder, createSeekState, seekTo, seekToAsync, sliceForMove,
  moveAtTime, stockStats, gridsEqual, serializeSeekData, parseSeekData, parseSeekDataFromFile,
  loadSeekDataFromFile, stepSeekBuilder, finishSeekBuilder,
  checkpointIndex, loadSeekDataIfFresh, tierDigestFor, createSeekCache,
  materializeGrid, seekToFromCheckpoint, checkpointAtOrBefore,
  writeDeltaLogStreaming,
  buildGridSnapshots, serializeGridSnapshot, parseGridSnapshot,
  writeGridSnapshotFile, loadGridSnapshotFile, loadGridSnapshots, loadNearestSnapshot, snapshotFileName,
  restoreSnapshotGrid, restoreEmptyGrid, snapshotBytes,
  SNAPSHOT_SLICE_INTERVAL, CHECKPOINT_CUT_SECONDS, DELTA_FORMAT_VERSION, DELTA_MAGIC, DELTA_FILE,
  SNAPSHOT_MAGIC, SNAPSHOT_HEADER_BYTES, SNAPSHOT_FORMAT_VERSION,
  type SeekData, type CheckpointIndex, type SeekBuilder,
} from "./sim_seek.ts";

// ---------------------------------------------------------------- synthetic job

/** A minimal v3 job for prepareSim: 20x20x10 stock, one plan "A"
 * (or the given stock — a big stock makes prepareSim pick a
 * coarser stock-grid pitch than the prepass's fine pitch). */
function fakeJob(ops: {
  tool_id: string; moves: { t: string; x: number; y: number; z: number; i?: number; j?: number; cw?: boolean }[];
}[], planTools: { id: string; kind: string; dia_mm: number; angle_deg?: number; corner_radius_mm?: number }[],
  stock: { x: number; y: number; thickness: number } = { x: 20, y: 20, thickness: 10 }) {
  return {
    parts: [{ z_top: stock.thickness }],
    suggested_material: { x: stock.x, y: stock.y, thickness: stock.thickness },
    tool_plan: { chosen: "A", plans: [{ id: "A", tools: planTools }] },
    toolpaths: {
      version: 1, plan: "A", clearance_z_mm: 15,
      operations: ops.map((o, i) => ({
        operation: "pocket", layer: `L${i}`, tool_id: o.tool_id,
        feed_mm_s: 10, plunge_mm_s: 5, spindle_rpm: 10000,
        pass: { kind: "rough", stepdown_index: null },
        z_mm: 5, z_top_mm: 10, z_bottom_mm: 5,
        tabs: null, moves: o.moves, skipped: [], notes: [],
      })),
      skipped: [],
      stats: { operations: ops.length, moves: ops.reduce((n, o) => n + o.moves.length, 0), rapid: 0, feed: 0, arc: 0 },
    },
  };
}

/** A job with enough cut time to span several 1-second chunks:
 * two pocket passes at z=5 and z=2, a ball-nose pass, and an arc. */
function multiChunkJob(): ReturnType<typeof fakeJob> {
  const straight: { t: string; x: number; y: number; z: number }[] = [
    { t: "rapid", x: 2, y: 10, z: 15 },
    { t: "feed", x: 2, y: 10, z: 5 },
  ];
  for (let x = 2; x <= 18; x += 2) {
    straight.push({ t: "feed", x, y: 10, z: 5 });
    straight.push({ t: "feed", x, y: 12, z: 5 });
  }
  const deep: { t: string; x: number; y: number; z: number }[] = [
    { t: "rapid", x: 2, y: 5, z: 15 },
    { t: "feed", x: 2, y: 5, z: 2 },
    { t: "feed", x: 18, y: 5, z: 2 },
    { t: "feed", x: 18, y: 7, z: 2 },
    { t: "feed", x: 2, y: 7, z: 2 },
  ];
  const arc: { t: string; x: number; y: number; z: number; i?: number; j?: number; cw?: boolean }[] = [
    { t: "rapid", x: 5, y: 5, z: 15 },
    { t: "feed", x: 5, y: 5, z: 8 },
    { t: "arc", x: 15, y: 5, z: 8, i: 5, j: 0, cw: true },
  ];
  return fakeJob(
    [
      { tool_id: "EM6.00", moves: straight },
      { tool_id: "EM6.00", moves: deep },
      { tool_id: "BN6.00", moves: arc },
    ],
    [
      { id: "EM6.00", kind: "endmill", dia_mm: 6 },
      { id: "BN6.00", kind: "ball-nose", dia_mm: 6 },
    ],
  );
}

/** A serpentine pocket pass (one rung per `step` mm of y): the
 * long job for the multi-slice tests. */
function serpentineMoves(z: number, step: number): { t: string; x: number; y: number; z: number }[] {
  const moves: { t: string; x: number; y: number; z: number }[] = [
    { t: "rapid", x: 2, y: 2, z: 15 },
    { t: "feed", x: 2, y: 2, z },
  ];
  let x = 2;
  for (let y = 2; y < 18; y += step) {
    const nx = x === 2 ? 18 : 2;
    moves.push({ t: "feed", x: nx, y, z });
    moves.push({ t: "feed", x: nx, y: y + step, z });
    x = nx;
  }
  return moves;
}

/** A long job (~110 s of cut, 4 slices at 30 s): two serpentine
 * passes (z=5, z=2) plus the ball-nose arc. */
function longJob(): ReturnType<typeof fakeJob> {
  return fakeJob(
    [
      { tool_id: "EM6.00", moves: serpentineMoves(5, 0.5) },
      { tool_id: "EM6.00", moves: serpentineMoves(2, 0.5) },
      { tool_id: "BN6.00", moves: [
        { t: "rapid", x: 5, y: 5, z: 15 },
        { t: "feed", x: 5, y: 5, z: 8 },
        { t: "arc", x: 15, y: 5, z: 8, i: 5, j: 0, cw: true },
      ] },
    ],
    [
      { id: "EM6.00", kind: "endmill", dia_mm: 6 },
      { id: "BN6.00", kind: "ball-nose", dia_mm: 6 },
    ],
  );
}

/** Fresh-sim reference: simulate moves [0, n) into a new interval grid. */
function freshTo(prep: PreparedSim, n: number): SimGrid {
  const grid = prepareSimGrid(prep);
  simulateRangeIntervals(grid, prep.flat, prep.tools, 0, n);
  return grid;
}

/** A seek grid for a log: an empty interval grid at the log's
 * final tier table (§6.4). */
function seekGridFor(prep: PreparedSim, data: SeekData): SimGrid {
  const grid = prepareSimGrid(prep);
  grid.tiers.set(data.tierTable);
  return grid;
}

/** A 0.1 mm-pitch seek build (the stock-grid build): prepareSim on a
 * 260×260 stock picks 0.1 mm, and the seek builder runs with a forced
 * 0.1 mm prepass — the same assembly the Kookabus stock-grid log
 * regeneration uses (see the "stock-grid log loads fresh" test). */
function buildStockGridSeekData(): { prep: PreparedSim; data: SeekData } {
  const job = fakeJob(
    [{ tool_id: "EM6.00", moves: serpentineMoves(5, 4) }],
    [{ id: "EM6.00", kind: "endmill", dia_mm: 6 }],
    { x: 260, y: 260, thickness: 10 },
  );
  const prep = prepareSim(job);
  expect(prep.grid.pitchMm).toBe(0.1);
  const prepass = runPrepass(prep, { forcePitchMm: 0.1 });
  expect(prepass.grid.pitchMm).toBe(0.1);
  expect(prepass.grid.nx).toBe(prep.grid.nx);
  expect(prepass.grid.ny).toBe(prep.grid.ny);
  const b: SeekBuilder = {
    prep, prepass,
    manager: createSliceManager(prep, prepass, createCpuSliceEngine()),
    slices: [],
    checkpoints: [{ move: 0, time_s: 0, slice: -1 }],
    snapshots: [],
    snapshotSliceInterval: SNAPSHOT_SLICE_INTERVAL,
    nextCheckpointAt: CHECKPOINT_CUT_SECONDS,
    move: 0, loweredWrites: 0, entries: 0,
    t0: performance.now(),
    checkpointCutSeconds: CHECKPOINT_CUT_SECONDS,
    signal: null,
  };
  while (!stepSeekBuilder(b)) { /* synchronous: the whole build runs in one call */ }
  const { data } = finishSeekBuilder(b);
  expect(data.pitchMm).toBe(0.1);
  return { prep, data };
}

describe("delta log + seek (v2)", () => {
  // The "slices tile" test's configured timeout (Bun per-test
  // option, third arg — the same pattern every other test in this
  // file uses). It used to carry NO explicit timeout, so it ran on
  // Bun's 5000 ms default while its workload takes 3.1–5.7 s (solo
  // 3.09–4.65 s, 5.72 s under load) — the default had no headroom
  // and the test flaked on the timeout under load, never on an
  // assertion (V4.13). 20_000 ms is 3.5× the worst case measured
  // (5719.94 ms under load) and ~4.5× the solo runtime, in line
  // with the file's other tests (60_000 ms for 2–10 s workloads)
  // and sim_slices.test.ts (120_000 ms for a ~30 s workload). The
  // headroom test below pins that it stays ≥ 2× the measured
  // runtime in every run.
  // Fix round (verifier §5 NOT READY): the same constant now also
  // covers the six sibling tests that run the identical
  // prepareSim(longJob()) + buildSeekData workload on Bun's 5 s
  // default — binary round-trip, loadSeekDataIfFresh,
  // checkpointIndex, moveAtTime, stockStats, sliceForMove. Three
  // of them had actually timed out (worst observed 6894.99 ms);
  // the other three sit at 62–80% of the default. 20_000 ms is
  // 2.9× the worst observed case across all six and 3.4× the
  // worst binary round-trip (5890.43 ms), covering the ~4.6×
  // run-to-run swing observed for this workload. One shared
  // constant so a future headroom change moves all seven tests
  // together; 60_000 ms (the file's other tests) would give more
  // headroom but would also mask a genuine 10× slowdown, while
  // 20_000 ms still fails loudly on a real regression.
  const SLICES_TILE_TIMEOUT_MS = 20_000;

  test("slices tile [0, moves) and checkpoints bracket the job", () => {
    const prep = prepareSim(longJob());
    const total = prep.flat.moves.length;
    expect(prep.flat.totalSeconds).toBeGreaterThan(90); // 4 slices at 30 s
    const { data, stats } = buildSeekData(prep, { checkpointCutSeconds: 60 });
    expect(stats.movesSimulated).toBe(total);
    expect(stats.slices).toBeGreaterThan(1);
    expect(data.sliceCutSeconds).toBe(30);
    // Slices tile the move range without gaps or overlaps.
    let at = 0;
    for (const s of data.slices) {
      expect(s.startMove).toBe(at);
      expect(s.endMove).toBeGreaterThan(s.startMove);
      // A slice is ~30 s of cut — one move can overshoot (a 16 mm
      // feed at 10 mm/s is 1.6 s), so the bound is generous.
      expect(s.endTimeS - s.startTimeS).toBeLessThan(35);
      at = s.endMove;
    }
    expect(at).toBe(total);
    // Entries are (column, endpoint, old, new) — one per (column,
    // endpoint) lowered in the slice, counted once per slice.
    expect(stats.entries).toBe(data.slices.reduce((n, s) => n + s.entries.cols.length, 0));
    for (const s of data.slices) {
      const keys = new Set<string>();
      for (let k = 0; k < s.entries.cols.length; k++) {
        keys.add(`${s.entries.cols[k]}:${s.entries.endpoints[k]}`);
        expect(s.entries.endpoints[k]).toBeLessThanOrEqual(15);
      }
      expect(keys.size).toBe(s.entries.cols.length);
    }
    // First checkpoint is the initial stock; last is the final move.
    const cps = data.checkpoints;
    expect(cps[0]).toEqual({ move: 0, time_s: 0, slice: -1 });
    expect(cps[cps.length - 1].move).toBe(total);
    for (let i = 1; i < cps.length; i++) expect(cps[i].move).toBeGreaterThan(cps[i - 1].move);
    // Checkpoint spacing: the first slice end at or past each
    // 60 s multiple (the override), then the final move.
    expect(cps.length).toBeGreaterThanOrEqual(3);
    // The builder's own stats agree with the data.
    expect(stats.checkpoints).toBe(cps.length);
    expect(stats.bytes).toBe(serializeSeekData(data).byteLength);
    // The log size is entries × 16 B + the slice headers +
    // the header (with the tier table) + the checkpoints.
    const headerBytes = 64 + Math.ceil(data.nx / 256) * Math.ceil(data.ny / 256);
    expect(stats.bytes).toBe(
      headerBytes + data.slices.length * 20 + stats.entries * 16 + cps.length * 12,
    );
  }, SLICES_TILE_TIMEOUT_MS);

  test("slices tile timeout has 2x headroom over its measured runtime (V4.13)", () => {
    // RED on base (SLICES_TILE_TIMEOUT_MS = 5000, Bun's default):
    // the workload takes 3.1–5.7 s in this run's conditions, so 2×
    // the runtime exceeds the timeout and this test fails. This test
    // re-runs the same workload (prepareSim + buildSeekData on the
    // longJob — the same calls the slices-tile test makes) and
    // asserts the configured timeout is at least twice the runtime
    // measured in THIS run, so it holds solo and under load alike.
    // It does not weaken any assertion: the slices-tile test keeps
    // its own expects; this one only pins the timeout headroom.
    const t0 = performance.now();
    const prep = prepareSim(longJob());
    buildSeekData(prep, { checkpointCutSeconds: 60 });
    const ms = performance.now() - t0;
    console.log(`slices-tile workload: ${ms.toFixed(0)} ms vs timeout ${SLICES_TILE_TIMEOUT_MS} ms`);
    expect(SLICES_TILE_TIMEOUT_MS).toBeGreaterThanOrEqual(2 * ms);
    // This test runs the same workload as the slices-tile test, so
    // it carries the same timeout — otherwise it would itself flake
    // on Bun's 5 s default under the load that flakes the test it
    // guards (the workload measured 6.27 s for a sibling test in
    // the M2 proof run; see the battery log §4).
  }, SLICES_TILE_TIMEOUT_MS);

  test("seek to every slice boundary equals a fresh sim, exactly", () => {
    const prep = prepareSim(longJob());
    const total = prep.flat.moves.length;
    const { data } = buildSeekData(prep, { checkpointCutSeconds: 60 });
    const grid = seekGridFor(prep, data);
    const state = createSeekState();
    const targets = new Set<number>([0, total]);
    for (const s of data.slices) {
      targets.add(s.startMove);
      targets.add(s.endMove);
    }
    // A mid-slice target and a few pseudo-random ones.
    targets.add(Math.floor(total / 3));
    targets.add(Math.floor(total / 2));
    targets.add(Math.floor((total * 2) / 3));
    for (const t of [...targets].sort((a, b) => a - b)) {
      const rep = seekTo(data, prep, grid, state, t);
      expect(rep.targetMove).toBe(t);
      expect(state.move).toBe(t);
      // At most one slice re-simulated, both ways.
      expect(rep.resimulatedMoves).toBeLessThanOrEqual(
        Math.max(...data.slices.map((s) => s.endMove - s.startMove)),
      );
      expect(gridsEqual(grid, freshTo(prep, t))).toBe(true);
    }
  }, 60000);

  test("backward then forward seeks return to the same grid", () => {
    const prep = prepareSim(longJob());
    const total = prep.flat.moves.length;
    const { data } = buildSeekData(prep, { checkpointCutSeconds: 60 });
    const grid = seekGridFor(prep, data);
    const state = createSeekState();
    const sequence = [total, 0, Math.floor(total / 2), 0, total, 1, total - 1, 0, total];
    for (const t of sequence) {
      seekTo(data, prep, grid, state, t);
      expect(gridsEqual(grid, freshTo(prep, t))).toBe(true);
    }
  }, 60000);

  // V4.20 seek gap — checkpoint grid snapshots (§6.5): a full
  // jump on the base tree applies the whole log (4 slices here,
  // 469 on Kookabus ≈ 0.7–2.3 s under load, over the 0.5 s bar).
  // The build captures a grid snapshot at the final slice (and
  // every 50 slices), so a full jump restores the snapshot and
  // applies nothing — and a jump back to 0 restores the empty
  // grid instead of reverting every slice. RED on base (applied 4,
  // reverted 4); GREEN on the branch (applied 0, reverted 0).
  // The grid must still be bit-identical to a fresh sim.
  test("a full jump restores the nearest snapshot instead of applying the log", () => {
    const prep = prepareSim(longJob());
    const total = prep.flat.moves.length;
    const { data } = buildSeekData(prep, { checkpointCutSeconds: 30 });
    const grid = seekGridFor(prep, data);
    const state = createSeekState();
    const rep = seekTo(data, prep, grid, state, total);
    expect(state.move).toBe(total);
    expect(rep.appliedSlices).toBe(0);
    expect(gridsEqual(grid, freshTo(prep, total))).toBe(true);
    // Back to the start restores the empty grid: nothing reverts.
    const back = seekTo(data, prep, grid, state, 0);
    expect(back.revertedSlices).toBe(0);
    expect(gridsEqual(grid, freshTo(prep, 0))).toBe(true);
  }, 60000);

  test("a mid-target jump applies at most the snapshot interval", () => {
    const prep = prepareSim(longJob());
    const total = prep.flat.moves.length;
    const { data } = buildSeekData(prep, { checkpointCutSeconds: 30, snapshotSliceInterval: 2 });
    // Snapshots at slices 1 and 3 (every 2nd slice + the final).
    expect(data.snapshots.map((s) => s.slice)).toEqual([1, 3]);
    expect(SNAPSHOT_SLICE_INTERVAL).toBe(50);
    const grid = seekGridFor(prep, data);
    const state = createSeekState();
    // Jump to the end of slice 2: the snapshot at slice 1 is
    // nearest, so exactly 1 slice applies.
    const t2 = data.slices[2].endMove;
    const rep = seekTo(data, prep, grid, state, t2);
    expect(rep.snapshotSlice).toBe(1);
    expect(rep.appliedSlices).toBe(1);
    expect(gridsEqual(grid, freshTo(prep, t2))).toBe(true);
    // Back to the middle of slice 1: no snapshot is at-or-before
    // the target (the slice-1 snapshot sits at the slice's END,
    // ahead of it), so the empty grid wins over reverting 2
    // slices — the seek restores it, applies slice 0, and re-sims
    // forward within slice 1. Nothing reverts.
    const mid1 = Math.floor((data.slices[1].startMove + data.slices[1].endMove) / 2);
    const back = seekTo(data, prep, grid, state, mid1);
    expect(back.revertedSlices).toBe(0);
    expect(back.appliedSlices).toBe(1);
    expect(gridsEqual(grid, freshTo(prep, mid1))).toBe(true);
  }, 60000);

  test("buildGridSnapshots rebuilds the same snapshots offline", () => {
    const prep = prepareSim(longJob());
    const total = prep.flat.moves.length;
    const { data } = buildSeekData(prep, { checkpointCutSeconds: 30 });
    // The default build captures only the final snapshot.
    expect(data.snapshots.map((s) => s.slice)).toEqual([3]);
    // Drop the in-build snapshots and rebuild offline from the log.
    data.snapshots = [];
    const rebuilt = buildGridSnapshots(data, prep, 2);
    expect(rebuilt.map((s) => s.slice)).toEqual([1, 3]);
    expect(data.snapshots).toBe(rebuilt);
    // A full jump uses the rebuilt snapshots and stays exact.
    const grid = seekGridFor(prep, data);
    const state = createSeekState();
    const rep = seekTo(data, prep, grid, state, total);
    expect(rep.snapshotSlice).toBe(3);
    expect(rep.appliedSlices).toBe(0);
    expect(gridsEqual(grid, freshTo(prep, total))).toBe(true);
  }, 60000);

  test("snapshot files round-trip exactly; corrupt or stale files are refused", async () => {
    const prep = prepareSim(longJob());
    const { data } = buildSeekData(prep, { checkpointCutSeconds: 30, snapshotSliceInterval: 2 });
    const dir = mkdtempSync(join(tmpdir(), "seek-snap-"));
    const staleDir = mkdtempSync(join(tmpdir(), "seek-snap-stale-"));
    try {
      const snap = data.snapshots[0];
      const file = await writeGridSnapshotFile(dir, snap, data.tierDigest);
      expect(file).toBe(snapshotFileName(snap.slice));
      const loaded = await loadGridSnapshotFile(dir, data, snap.slice);
      expect(loaded).not.toBeNull();
      expect(gridsEqual(loaded!.grid, snap.grid)).toBe(true);
      // The byte round-trip is exact.
      const bytes = serializeGridSnapshot(snap, data.tierDigest);
      const { snapshot: parsed, tierDigest } = parseGridSnapshot(bytes);
      expect(tierDigest).toBe(data.tierDigest);
      expect(parsed.slice).toBe(snap.slice);
      expect(parsed.move).toBe(snap.move);
      expect(gridsEqual(parsed.grid, snap.grid)).toBe(true);
      // Corruptions are refused (parse throws; the loader returns null).
      const badMagic = Buffer.from(bytes);
      badMagic.write("XXXXXXXX", 0, "ascii");
      expect(() => parseGridSnapshot(badMagic)).toThrow(/bad magic/);
      const truncated = bytes.subarray(0, bytes.length - 5);
      expect(() => parseGridSnapshot(truncated)).toThrow(/truncated/);
      const badFormat = Buffer.from(bytes);
      badFormat.writeUInt32LE(99, 8);
      expect(() => parseGridSnapshot(badFormat)).toThrow(/not supported/);
      // A missing file loads as null (the seek falls back).
      expect(await loadGridSnapshotFile(dir, data, snap.slice + 99)).toBeNull();
      // A snapshot written for different toolpaths (wrong digest)
      // is stale and refused.
      await writeGridSnapshotFile(staleDir, snap, "0000000000000000");
      expect(await loadGridSnapshotFile(staleDir, data, snap.slice)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(staleDir, { recursive: true, force: true });
    }
  }, 60000);

  test("v1 snapshot files still parse; the writer emits v2", () => {
    // Back-compat (v424snapparse): v1 files (5-byte chunk headers,
    // planes mostly misaligned) must still read through the copy
    // path, and the writer must emit v2 (8-byte headers). The v1
    // bytes are hand-built — no v1 writer remains to produce them.
    const prep = prepareSim(longJob());
    const { data } = buildSeekData(prep, { checkpointCutSeconds: 30, snapshotSliceInterval: 2 });
    const snap = data.snapshots[0];
    // The writer emits v2.
    const v2bytes = serializeGridSnapshot(snap, data.tierDigest);
    expect(new DataView(v2bytes.buffer).getUint32(8, true)).toBe(SNAPSHOT_FORMAT_VERSION);
    expect(SNAPSHOT_FORMAT_VERSION).toBe(2);
    // A minimal v1 file: 1 chunk (tier 0), 1 plane, known values.
    const pattern = new Float32Array(CHUNK_COLUMNS);
    for (let i = 0; i < CHUNK_COLUMNS; i++) pattern[i] = (i % 11) * 0.25;
    const v1bytes = new Uint8Array(SNAPSHOT_HEADER_BYTES + 5 + CHUNK_COLUMNS * 4);
    const dv = new DataView(v1bytes.buffer);
    new TextEncoder().encodeInto(SNAPSHOT_MAGIC, v1bytes.subarray(0, 8));
    dv.setUint32(8, 1, true);
    dv.setUint32(12, snap.slice, true);
    dv.setUint32(16, snap.move, true);
    dv.setFloat32(20, snap.time_s, true);
    dv.setUint32(24, 256, true);
    dv.setUint32(28, 256, true);
    dv.setFloat32(32, 0.05, true);
    dv.setFloat32(36, 10, true);
    dv.setFloat32(40, 0, true);
    dv.setFloat32(44, 0, true);
    dv.setBigUint64(48, BigInt(`0x${data.tierDigest}`), true);
    dv.setUint32(56, 1, true);
    dv.setUint32(64, 0, true);
    v1bytes[68] = 0;
    // Copy the plane bytes in (no Float32Array view: offset 69 is
    // misaligned by construction — that is what the copy path is for).
    v1bytes.set(new Uint8Array(pattern.buffer, pattern.byteOffset, pattern.byteLength), 69);
    const { snapshot: parsed, tierDigest } = parseGridSnapshot(v1bytes);
    expect(tierDigest).toBe(data.tierDigest);
    expect(parsed.slice).toBe(snap.slice);
    expect(parsed.move).toBe(snap.move);
    const chunk = parsed.grid.chunks[0];
    expect(chunk).not.toBeNull();
    expect(chunk!.tier).toBe(0);
    expect(chunk!.planes[0]!.length).toBe(CHUNK_COLUMNS);
    for (const i of [0, 1, 100, 4095, 65535]) {
      expect(chunk!.planes[0]![i]).toBe(pattern[i]);
    }
    // The v1 file's planes sit at misaligned offsets (69 % 4 = 1)
    // — the copy path, not views, is what reads them.
    expect(69 % 4).toBe(1);
    // Cross-format bit-identity: the same grid encoded as v1 and
    // as v2 parses to identical grids (no silent value drift
    // between the copy path and the view path).
    const grid = snap.grid;
    const realChunks: { idx: number; tier: number; planes: Float32Array[] }[] = [];
    for (let idx = 0; idx < grid.chunks.length; idx++) {
      const c = grid.chunks[idx];
      if (c) realChunks.push({ idx, tier: c.tier, planes: c.planes });
    }
    const planeBytesTotal = realChunks.reduce((n, c) => n + c.planes.length * CHUNK_COLUMNS * 4, 0);
    const cross = new Uint8Array(SNAPSHOT_HEADER_BYTES + realChunks.length * 5 + planeBytesTotal);
    const cdv = new DataView(cross.buffer);
    new TextEncoder().encodeInto(SNAPSHOT_MAGIC, cross.subarray(0, 8));
    cdv.setUint32(8, 1, true);
    cdv.setUint32(12, snap.slice, true);
    cdv.setUint32(16, snap.move, true);
    cdv.setFloat32(20, snap.time_s, true);
    cdv.setUint32(24, grid.nx, true);
    cdv.setUint32(28, grid.ny, true);
    cdv.setFloat32(32, grid.pitchMm, true);
    cdv.setFloat32(36, grid.topMm, true);
    cdv.setFloat32(40, grid.x0, true);
    cdv.setFloat32(44, grid.y0, true);
    cdv.setBigUint64(48, BigInt(`0x${data.tierDigest}`), true);
    cdv.setUint32(56, realChunks.length, true);
    let coff = SNAPSHOT_HEADER_BYTES;
    for (const c of realChunks) {
      cdv.setUint32(coff, c.idx, true);
      cross[coff + 4] = c.tier;
      coff += 5;
      for (const p of c.planes) {
        cross.set(new Uint8Array(p.buffer, p.byteOffset, p.byteLength), coff);
        coff += p.byteLength;
      }
    }
    const { snapshot: fromV1 } = parseGridSnapshot(cross);
    const { snapshot: fromV2 } = parseGridSnapshot(v2bytes);
    expect(gridsEqual(fromV1.grid, fromV2.grid)).toBe(true);
    expect(gridsEqual(fromV1.grid, snap.grid)).toBe(true);
  });

  test("v2 snapshot parse is zero-copy: planes alias the input buffer (v426seekresid)", () => {
    // Seek §4 residual 2 pin: v424snapparse made the v2 parse
    // zero-copy, but nothing asserted it — a copy reintroduction
    // would pass every value test and only the Kookabus load-all
    // timing bar would notice. Pin the aliasing directly: every
    // plane of an aligned v2 parse is a view into the input
    // buffer at a 4-aligned offset; a misaligned v2 input pays
    // the normalization copy (no aliasing, values exact).
    const prep = prepareSim(longJob());
    const { data } = buildSeekData(prep, { checkpointCutSeconds: 30, snapshotSliceInterval: 2 });
    const snap = data.snapshots[0];
    const bytes = serializeGridSnapshot(snap, data.tierDigest);
    const { snapshot: parsed } = parseGridSnapshot(bytes);
    let planes = 0;
    for (const chunk of parsed.grid.chunks) {
      if (!chunk) continue;
      for (const plane of chunk.planes) {
        planes++;
        expect(plane.buffer).toBe(bytes.buffer);
        expect(plane.byteOffset % 4).toBe(0);
        expect(plane.length).toBe(CHUNK_COLUMNS);
      }
    }
    expect(planes).toBeGreaterThan(0);
    expect(gridsEqual(parsed.grid, snap.grid)).toBe(true);
    // Misaligned input (byteOffset 1): normalization copy, so no
    // plane aliases the padded buffer — and the grid is exact.
    const padded = new Uint8Array(bytes.length + 1);
    padded.set(bytes, 1);
    const { snapshot: fromMisaligned } = parseGridSnapshot(padded.subarray(1));
    for (const chunk of fromMisaligned.grid.chunks) {
      if (!chunk) continue;
      for (const plane of chunk.planes) {
        expect(plane.buffer).not.toBe(padded.buffer);
      }
    }
    expect(gridsEqual(fromMisaligned.grid, snap.grid)).toBe(true);
  });

  test("loadNearestSnapshot loads only the snapshot at-or-before the target", async () => {
    const prep = prepareSim(longJob());
    const { data } = buildSeekData(prep, { checkpointCutSeconds: 30, snapshotSliceInterval: 2 });
    const dir = mkdtempSync(join(tmpdir(), "seek-snap-near-"));
    try {
      // Write both snapshots to files, then drop them from memory.
      for (const snap of data.snapshots) {
        await writeGridSnapshotFile(dir, snap, data.tierDigest);
      }
      const index = checkpointIndex(data);
      data.snapshots = [];
      // Target at the end of slice 2: the nearest snapshot is slice 1.
      const target = data.slices[2].endMove;
      const loaded = await loadNearestSnapshot(dir, data, index, target);
      expect(loaded?.slice).toBe(1);
      expect(data.snapshots.map((s) => s.slice)).toEqual([1]);
      // A target before the first snapshot loads nothing.
      data.snapshots = [];
      expect(await loadNearestSnapshot(dir, data, index, data.slices[0].endMove)).toBeNull();
      expect(data.snapshots).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);

  test("restoreSnapshotGrid reuses the grid's planes on a repeat restore (no per-restore allocation)", () => {
    const prep = prepareSim(longJob());
    const { data } = buildSeekData(prep, { checkpointCutSeconds: 30, snapshotSliceInterval: 2 });
    const snap = data.snapshots[0]; // slice 1
    const grid = seekGridFor(prep, data);
    restoreSnapshotGrid(grid, data, snap);
    // Record the plane arrays the first restore installed.
    const first = grid.chunks.map((c) => (c ? c.planes : null));
    expect(first.some((p) => p !== null)).toBe(true);
    // A repeat restore of the same snapshot must copy values into
    // the planes already there, not allocate a fresh set — the
    // view-path peak is one fresh grid per restore otherwise (the
    // verifier's §5: each restore clones ~60 MB of planes on
    // Kookabus, and the garbage accumulates to +240 MB over 4
    // full jumps).
    restoreSnapshotGrid(grid, data, snap);
    for (let idx = 0; idx < grid.chunks.length; idx++) {
      const c = grid.chunks[idx];
      if (!c || !first[idx]) continue;
      expect(c.planes.length).toBe(first[idx]!.length);
      for (let p = 0; p < c.planes.length; p++) {
        expect(c.planes[p]).toBe(first[idx]![p]);
      }
    }
    expect(gridsEqual(grid, freshTo(prep, snap.move))).toBe(true);
  }, 60000);

  test("restoreSnapshotGrid reuses planes stashed by restoreEmptyGrid (no per-cycle allocation)", () => {
    const prep = prepareSim(longJob());
    const { data } = buildSeekData(prep, { checkpointCutSeconds: 30, snapshotSliceInterval: 2 });
    const snap = data.snapshots[0]; // slice 1
    const grid = seekGridFor(prep, data);
    restoreSnapshotGrid(grid, data, snap);
    const first = grid.chunks.map((c) => (c ? c.planes : null));
    expect(first.some((p) => p !== null)).toBe(true);
    // Back to move 0 empties the grid — but the planes must be
    // stashed as spares, not freed: the next restore of the same
    // snapshot reuses them instead of allocating a fresh grid
    // (~60 MB per Kookabus restore, +240 MB over 4 full jumps).
    restoreEmptyGrid(grid, data);
    expect(grid.chunks.every((c) => c === null)).toBe(true);
    restoreSnapshotGrid(grid, data, snap);
    for (let idx = 0; idx < grid.chunks.length; idx++) {
      const c = grid.chunks[idx];
      if (!c || !first[idx]) continue;
      expect(c.planes.length).toBe(first[idx]!.length);
      for (let p = 0; p < c.planes.length; p++) {
        expect(c.planes[p]).toBe(first[idx]![p]);
      }
    }
    expect(gridsEqual(grid, freshTo(prep, snap.move))).toBe(true);
  }, 60000);

  test("seekToFromCheckpoint starts from the nearest snapshot", () => {
    const prep = prepareSim(longJob());
    const total = prep.flat.moves.length;
    const { data } = buildSeekData(prep, { checkpointCutSeconds: 30, snapshotSliceInterval: 2 });
    const cache = createSeekCache(4);
    // The last checkpoint is the final move; the snapshot at slice 3
    // is exactly there, so the materialisation restores it and the
    // step to the target applies nothing.
    const end = seekToFromCheckpoint(data, prep, cache, total);
    expect(end.state.move).toBe(total);
    expect(end.snapshotSlice).toBe(3);
    expect(end.report.appliedSlices).toBe(0);
    expect(gridsEqual(end.grid, freshTo(prep, total))).toBe(true);
    // A mid-job checkpoint (the 60 s one, at slice 1 or 2)
    // materialises from the snapshot at slice 1.
    const cpMid = data.checkpoints.find((c) => c.slice >= 1 && c.move < total);
    expect(cpMid).toBeDefined();
    const mid = seekToFromCheckpoint(data, prep, cache, cpMid!.move);
    expect(mid.state.move).toBe(cpMid!.move);
    expect(mid.snapshotSlice).toBe(1);
    expect(gridsEqual(mid.grid, freshTo(prep, cpMid!.move))).toBe(true);
  }, 60000);

  test("seek clamps out-of-range targets", () => {
    const prep = prepareSim(longJob());
    const total = prep.flat.moves.length;
    const { data } = buildSeekData(prep, { checkpointCutSeconds: 60 });
    const grid = seekGridFor(prep, data);
    const state = createSeekState();
    expect(seekTo(data, prep, grid, state, -5).targetMove).toBe(0);
    expect(seekTo(data, prep, grid, state, total + 99).targetMove).toBe(total);
    expect(gridsEqual(grid, freshTo(prep, total))).toBe(true);
  }, 60000);

  test("binary round-trip is byte-identical; bad files are refused", () => {
    const prep = prepareSim(longJob());
    const { data } = buildSeekData(prep, { checkpointCutSeconds: 60 });
    const bytes = serializeSeekData(data);
    const parsed = parseSeekData(bytes);
    expect(Buffer.from(serializeSeekData(parsed)).equals(Buffer.from(bytes))).toBe(true);
    expect(parsed.slices.length).toBe(data.slices.length);
    expect(parsed.tierDigest).toBe(data.tierDigest);
    expect([...parsed.tierTable]).toEqual([...data.tierTable]);
    // Entries round-trip exactly (f32 old/new, u32 col/endpoint).
    for (let i = 0; i < data.slices.length; i++) {
      expect(parsed.slices[i].entries).toEqual(data.slices[i].entries);
    }
    // Checkpoint times round-trip through f32, so compare them
    // with tolerance; moves and slice indices are exact.
    expect(parsed.checkpoints.length).toBe(data.checkpoints.length);
    for (let i = 0; i < data.checkpoints.length; i++) {
      expect(parsed.checkpoints[i].move).toBe(data.checkpoints[i].move);
      expect(parsed.checkpoints[i].slice).toBe(data.checkpoints[i].slice);
      expect(parsed.checkpoints[i].time_s).toBeCloseTo(data.checkpoints[i].time_s, 5);
    }
    // Corruptions are refused with a throw, never applied.
    const badMagic = Buffer.from(bytes);
    badMagic.write("XXXXXXX1", 0, "ascii");
    expect(() => parseSeekData(badMagic)).toThrow(/bad magic/);
    const v1Magic = Buffer.from(bytes);
    v1Magic.write("MLDXFDL1", 0, "ascii");
    expect(() => parseSeekData(v1Magic)).toThrow(/v1 logs are not supported, rebuild/);
    const badFormat = Buffer.from(bytes);
    badFormat.writeUInt32LE(99, 8);
    expect(() => parseSeekData(badFormat)).toThrow(/not supported/);
    expect(() => parseSeekData(bytes.subarray(0, 20))).toThrow(/shorter than/); // truncated header
    expect(() => parseSeekData(bytes.subarray(0, bytes.length - 5))).toThrow(/truncated/); // truncated body
    expect(() => parseSeekData(Buffer.alloc(0))).toThrow(/shorter than/);
  }, SLICES_TILE_TIMEOUT_MS);

  test("streaming parse reads the same log as the in-memory parse, and refuses corrupt files (V4.12 seek fix)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "seek-stream-"));
    try {
      const prep = prepareSim(longJob());
      const { data } = buildSeekData(prep, { checkpointCutSeconds: 60 });
      const bytes = serializeSeekData(data);
      const filePath = join(dir, "delta.bin");
      writeFileSync(filePath, bytes);
      // The streamed parse reproduces the in-memory parse exactly
      // (same bytes out, same entries per slice).
      const parsed = await parseSeekDataFromFile(filePath);
      expect(Buffer.from(serializeSeekData(parsed)).equals(Buffer.from(bytes))).toBe(true);
      expect(parsed.slices.length).toBe(data.slices.length);
      for (let i = 0; i < data.slices.length; i++) {
        expect(parsed.slices[i].entries).toEqual(data.slices[i].entries);
      }
      // A seek on the streamed data is bit-identical to a fresh sim
      // — the fast apply + the slice-boundary optimization run on
      // this path, so this is their file-loaded proof too.
      const grid = seekGridFor(prep, parsed);
      const state = createSeekState();
      const total = prep.flat.moves.length;
      seekTo(parsed, prep, grid, state, total);
      expect(gridsEqual(grid, freshTo(prep, total))).toBe(true);
      // Corrupt files are refused with a throw, never applied.
      const badMagic = Buffer.from(bytes);
      badMagic.write("XXXXXXX1", 0, "ascii");
      writeFileSync(filePath, badMagic);
      await expect(parseSeekDataFromFile(filePath)).rejects.toThrow(/bad magic/);
      const truncated = bytes.subarray(0, bytes.length - 5);
      writeFileSync(filePath, truncated);
      await expect(parseSeekDataFromFile(filePath)).rejects.toThrow(/truncated/);
      const trailing = Buffer.concat([Buffer.from(bytes), Buffer.from([0, 0, 0])]);
      writeFileSync(filePath, trailing);
      await expect(parseSeekDataFromFile(filePath)).rejects.toThrow(/trailing bytes/);
      await expect(parseSeekDataFromFile(join(dir, "missing.bin"))).rejects.toThrow(/ENOENT/);
      // loadSeekDataFromFile turns absence/corruption into null
      // (the CLI rebuilds) and returns the data when fresh.
      writeFileSync(filePath, bytes);
      expect(await loadSeekDataFromFile(prep, filePath)).not.toBeNull();
      expect(await loadSeekDataFromFile(prep, join(dir, "missing.bin"))).toBeNull();
      writeFileSync(filePath, truncated);
      expect(await loadSeekDataFromFile(prep, filePath)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test("streaming write + streaming build are byte-identical to the in-memory build (§9.4)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cwsim-stream-"));
    try {
      // The in-memory build (the reference).
      const prepA = prepareSim(longJob());
      const { data, stats } = buildSeekData(prepA, { checkpointCutSeconds: 60 });
      const bytes = serializeSeekData(data);
      // The streaming writer (writeDeltaLogStreaming) on the
      // in-memory data — same bytes, no whole-log allocation.
      const streamPath = await writeDeltaLogStreaming(join(dir, "a"), data);
      const streamBytes = readFileSync(streamPath);
      expect(Buffer.from(streamBytes).equals(Buffer.from(bytes))).toBe(true);
      const parsedStream = parseSeekData(streamBytes);
      expect(parsedStream.slices.length).toBe(data.slices.length);
      for (let i = 0; i < data.slices.length; i++) {
        expect(parsedStream.slices[i].entries).toEqual(data.slices[i].entries);
      }
      // The streaming build (buildSeekDataToFile) — slices
      // written per slice and dropped, so the retained log is
      // never held. Same bytes + same stats + same index as
      // the in-memory build.
      const prepB = prepareSim(longJob());
      const built = await buildSeekDataToFile(prepB, join(dir, "b"), { checkpointCutSeconds: 60 });
      expect(built.bytes).toBe(bytes.byteLength);
      expect(built.stats.entries).toBe(stats.entries);
      expect(built.stats.slices).toBe(data.slices.length);
      expect(built.stats.checkpoints).toBe(data.checkpoints.length);
      expect(built.index.slices).toBe(data.slices.length);
      expect(built.index.bytes).toBe(bytes.byteLength);
      expect(built.index.tier_digest).toBe(data.tierDigest);
      expect(built.index.checkpoints.length).toBe(data.checkpoints.length);
      const fileBytes = readFileSync(join(dir, "b", "sim", "delta.bin"));
      expect(Buffer.from(fileBytes).equals(Buffer.from(bytes))).toBe(true);
      expect(parseSeekData(fileBytes).tierDigest).toBe(data.tierDigest);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test("header describes the sim (prepass) grid when the stock grid is coarser (§9.4)", async () => {
    // Kookabus's shape: prepareSim's choosePitch doubles the
    // stock-grid pitch when the stock's fine grid exceeds the
    // 25M-column budget, but the prepass runs at the fine pitch
    // when few chunks are allocated — so the stock grid and the
    // sim (prepass) grid differ. The header's nx/ny + the tier
    // table must describe the grid the sim ran on, or the log is
    // unreadable: a parser reads the tier table by
    // tierTableBytes(nx, ny) and misaligns the slice records
    // (the streaming build threw at finish with a 494-byte
    // table against a 133-byte reservation).
    const dir = mkdtempSync(join(tmpdir(), "cwsim-coarse-stock-"));
    try {
      // A 260×260 mm stock: 5200×5200 = 27M columns at 0.05 mm,
      // over the 25M budget, so prepareSim picks 0.1 mm — but
      // the few pocket moves allocate a handful of chunks, so
      // the prepass stays at 0.05 mm.
      const job = fakeJob(
        [{ tool_id: "EM6.00", moves: serpentineMoves(5, 4) }],
        [{ id: "EM6.00", kind: "endmill", dia_mm: 6 }],
        { x: 260, y: 260, thickness: 10 },
      );
      const prep = prepareSim(job);
      const pp = runPrepass(prep);
      expect(prep.grid.pitchMm).toBe(0.1);
      expect(pp.grid.pitchMm).toBe(0.05);
      expect(pp.grid.nx).toBeGreaterThan(prep.grid.nx);
      // The in-memory build's header + tier table agree, and
      // the serialized size matches the actual bytes.
      const { data, stats } = buildSeekData(prep, { checkpointCutSeconds: 60 });
      expect(data.nx).toBe(pp.grid.nx);
      expect(data.ny).toBe(pp.grid.ny);
      expect(data.pitchMm).toBe(pp.grid.pitchMm);
      expect(data.tierTable.length).toBe(Math.ceil(data.nx / 256) * Math.ceil(data.ny / 256));
      expect(data.bytes).toBe(serializeSeekData(data).byteLength);
      // The streaming build writes the same bytes and parses back.
      const prepB = prepareSim(job);
      const built = await buildSeekDataToFile(prepB, join(dir, "b"), { checkpointCutSeconds: 60 });
      expect(built.bytes).toBe(data.bytes);
      expect(built.stats.entries).toBe(stats.entries);
      const fileBytes = readFileSync(join(dir, "b", "sim", "delta.bin"));
      expect(Buffer.from(fileBytes).equals(Buffer.from(serializeSeekData(data)))).toBe(true);
      const parsed = parseSeekData(fileBytes);
      expect(parsed.nx).toBe(pp.grid.nx);
      expect(parsed.ny).toBe(pp.grid.ny);
      expect(parsed.slices.length).toBe(data.slices.length);
      expect(parsed.tierTable.length).toBe(data.tierTable.length);
      expect(parsed.tierDigest).toBe(data.tierDigest);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test("a stock-grid (0.1 mm pitch) log loads fresh (f32 header tolerance)", async () => {
    // Same 260×260 mm stock as the §9.4 coarse-stock test: prepareSim picks
    // 0.1 mm, but the prepass stays at 0.05 mm. A log built at the stock
    // grid (forced prepass — the Kookabus stock-grid log regeneration)
    // must load fresh: the header stores pitch as f32, and f32(0.1)
    // differs from f64 0.1 by 1.5e-9 — over the old 1e-9 absolute bar,
    // which rejected every 0.1 mm-pitch log as stale. The pitch/top
    // comparison must cover the f32 rounding.
    const dir = mkdtempSync(join(tmpdir(), "cwsim-stock-fresh-"));
    try {
      const job = fakeJob(
        [{ tool_id: "EM6.00", moves: serpentineMoves(5, 4) }],
        [{ id: "EM6.00", kind: "endmill", dia_mm: 6 }],
        { x: 260, y: 260, thickness: 10 },
      );
      const prep = prepareSim(job);
      expect(prep.grid.pitchMm).toBe(0.1);
      // Build at the stock grid: the seek builder with a forced prepass
      // (createSeekBuilder has no injection point for it, so the builder
      // is assembled here in its shape — the same mechanism the Kookabus
      // stock-grid log regeneration uses).
      const prepass = runPrepass(prep, { forcePitchMm: 0.1 });
      expect(prepass.grid.pitchMm).toBe(0.1);
      expect(prepass.grid.nx).toBe(prep.grid.nx);
      expect(prepass.grid.ny).toBe(prep.grid.ny);
      const b: SeekBuilder = {
        prep, prepass,
        manager: createSliceManager(prep, prepass, createCpuSliceEngine()),
        slices: [],
        checkpoints: [{ move: 0, time_s: 0, slice: -1 }],
        snapshots: [],
        snapshotSliceInterval: SNAPSHOT_SLICE_INTERVAL,
        nextCheckpointAt: CHECKPOINT_CUT_SECONDS,
        move: 0, loweredWrites: 0, entries: 0,
        t0: performance.now(),
        checkpointCutSeconds: CHECKPOINT_CUT_SECONDS,
        signal: null,
      };
      while (!stepSeekBuilder(b)) { /* synchronous: the whole build runs in one call */ }
      const { data } = finishSeekBuilder(b);
      expect(data.pitchMm).toBe(0.1);
      expect(data.nx).toBe(prep.grid.nx);
      // The serialized header stores pitch as f32: f32(0.1) is
      // 0.10000000149011612, 1.5e-9 off f64 0.1 — the old 1e-9 bar
      // rejected this log as stale.
      const bytes = serializeSeekData(data);
      expect(loadSeekDataIfFresh(prep, bytes)).not.toBeNull();
      // And via the file loader.
      const filePath = join(dir, "delta.bin");
      writeFileSync(filePath, bytes);
      expect(await loadSeekDataFromFile(prep, filePath)).not.toBeNull();
      // A genuinely stale log is still refused: the prepass-grid build
      // (0.05 mm) must not load against the 0.1 mm stock grid.
      const { data: stale } = buildSeekData(prep, { checkpointCutSeconds: 60 });
      expect(stale.pitchMm).toBe(0.05);
      expect(loadSeekDataIfFresh(prep, serializeSeekData(stale))).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test("gridsEqual tolerates f32 header rounding at 0.1 mm pitch", () => {
    // f32(0.1) is 0.10000000149011612 — 1.49e-9 off f64 0.1, over the
    // old 1e-9 absolute bar, so a grid built from a log (f32 header)
    // compared unequal to the fresh sim grid with no endpoint
    // differing. The header scalars must use the same relative 1e-6
    // bar as the log-freshness check (headerScalarClose).
    const job = fakeJob(
      [{ tool_id: "EM6.00", moves: serpentineMoves(5, 4) }],
      [{ id: "EM6.00", kind: "endmill", dia_mm: 6 }],
      { x: 260, y: 260, thickness: 10 },
    );
    const prep = prepareSim(job);
    expect(prep.grid.pitchMm).toBe(0.1);
    const f32Pitch = new Float32Array([0.1])[0];
    expect(f32Pitch).not.toBe(0.1);
    expect(Math.abs(f32Pitch - 0.1)).toBeGreaterThan(1e-9);
    const a = createSimGrid(prep.stock, 0.1, prep.grid.nx, prep.grid.ny);
    const b = createSimGrid(prep.stock, f32Pitch, prep.grid.nx, prep.grid.ny);
    expect(gridsEqual(a, b)).toBe(true);
    // A genuinely different pitch is still unequal.
    const c = createSimGrid(prep.stock, 0.05, prep.grid.nx, prep.grid.ny);
    expect(gridsEqual(a, c)).toBe(false);
  }, 60_000);

  test("restoreSnapshotGrid accepts a file-round-tripped snapshot at 0.1 mm pitch", () => {
    // The file round-trip stores the header scalars as f32 (the
    // serializer writes them with setFloat32, sim_seek.ts:685-688),
    // so the parsed snapshot carries f32(0.1) where the log holds
    // f64 0.1 — 1.49e-9 apart, over the old 1e-9 bar.
    const { prep, data } = buildStockGridSeekData();
    const snap = data.snapshots[0];
    expect(snap).toBeDefined();
    const { snapshot: parsed } = parseGridSnapshot(serializeGridSnapshot(snap, data.tierDigest));
    expect(parsed.grid.pitchMm).not.toBe(0.1);
    const grid = seekGridFor(prep, data);
    expect(() => restoreSnapshotGrid(grid, data, parsed)).not.toThrow();
    expect(gridsEqual(grid, freshTo(prep, parsed.move))).toBe(true);
  }, 60_000);

  test("loadGridSnapshotFile accepts a 0.1 mm-pitch snapshot file (f32 header)", async () => {
    // Same f32(0.1) header as the restore test, through the file
    // loader's own check (sim_seek.ts:1110): on the old bar the
    // loader returns null and the seek falls back to apply-from-0.
    const { prep, data } = buildStockGridSeekData();
    const snap = data.snapshots[0];
    expect(snap).toBeDefined();
    const dir = mkdtempSync(join(tmpdir(), "seek-snap-f32-"));
    try {
      await writeGridSnapshotFile(dir, snap, data.tierDigest);
      const loaded = await loadGridSnapshotFile(dir, data, snap.slice);
      expect(loaded).not.toBeNull();
      expect(gridsEqual(loaded!.grid, snap.grid)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test("checkpointIndex shape matches the job.json contract", () => {
    const prep = prepareSim(longJob());
    const { data, stats } = buildSeekData(prep, { checkpointCutSeconds: 60 });
    const idx = checkpointIndex(data);
    expect(idx.file).toBe("sim/delta.bin");
    expect(idx.format).toBe(2);
    expect(idx.moves).toBe(stats.movesSimulated);
    expect(idx.slices).toBe(stats.slices);
    expect(idx.bytes).toBe(stats.bytes);
    expect(idx.slice_cut_seconds).toBe(30);
    expect(idx.checkpoint_cut_seconds).toBe(60);
    expect(idx.tier_digest).toBe(tierDigestFor(prep));
    expect(idx.final_tiers).toEqual({ "0": data.tierTable.length });
    expect(idx.checkpoints[0]).toEqual({ move: 0, time_s: 0, slice: -1 });
    expect(idx.checkpoints[idx.checkpoints.length - 1].move).toBe(stats.movesSimulated);
  }, SLICES_TILE_TIMEOUT_MS);

  test("moveAtTime maps cut seconds to the first move at/past that time", () => {
    const prep = prepareSim(longJob());
    const total = prep.flat.moves.length;
    const { data } = buildSeekData(prep, { checkpointCutSeconds: 60 });
    expect(moveAtTime(data, prep, 0)).toBe(0);
    expect(moveAtTime(data, prep, -1)).toBe(0);
    expect(moveAtTime(data, prep, prep.flat.totalSeconds + 100)).toBe(total);
    // Every returned move's start time is >= the query time and the
    // previous move's is < it (the tightest such move).
    for (const t of [0.5, 1.0, 2.5, 5.0, 10.0, 45.0, 90.0]) {
      const m = moveAtTime(data, prep, t);
      expect(m).toBeGreaterThanOrEqual(0);
      expect(m).toBeLessThanOrEqual(total);
      if (m < total) expect(prep.flat.timeAtMoveStart[m]).toBeGreaterThanOrEqual(t - 1e-6);
      if (m > 0) expect(prep.flat.timeAtMoveStart[m - 1]).toBeLessThan(t + 1e-6);
    }
  }, SLICES_TILE_TIMEOUT_MS);

  test("sliceForMove finds the slice containing each move", () => {
    const prep = prepareSim(longJob());
    const { data } = buildSeekData(prep, { checkpointCutSeconds: 60 });
    for (const [i, s] of data.slices.entries()) {
      expect(sliceForMove(data, s.startMove)).toBe(i);
      expect(sliceForMove(data, s.endMove - 1)).toBe(i);
    }
    // Past the last move is past the last slice; before the first
    // move clamps to the first slice.
    expect(sliceForMove(data, data.moves)).toBe(data.slices.length);
    expect(sliceForMove(data, -1)).toBe(0);
  }, SLICES_TILE_TIMEOUT_MS);

  test("stockStats: untouched grid is zero, simmed grid counts lowered columns", () => {
    const prep = prepareSim(multiChunkJob());
    const untouched = prepareSimGrid(prep);
    const s0 = stockStats(untouched);
    expect(s0.columnsLowered).toBe(0);
    expect(s0.volumeRemovedMm3).toBe(0);
    expect(s0.minHeightMm).toBe(10);
    expect(s0.maxHeightMm).toBe(10);
    const full = freshTo(prep, prep.flat.moves.length);
    const s1 = stockStats(full);
    expect(s1.columnsLowered).toBeGreaterThan(0);
    expect(s1.volumeRemovedMm3).toBeGreaterThan(0);
    expect(s1.minHeightMm).toBeCloseTo(2, 2); // deepest pass z=2
    expect(s1.maxHeightMm).toBe(10);
    expect(s1.volumeFraction).toBeGreaterThan(0);
    expect(s1.volumeFraction).toBeLessThan(1);
    // The groove floors are where the sim says they are: the
    // straight pass cuts y=10..12 to z=5 (checked at y=11, clear
    // of the deep pass, whose 6 mm tool reaches y=10 from y=7),
    // and the deep pass cuts y=5..7 to z=2.
    expect(gridHeightAt(full, 10, 11)).toBeCloseTo(5, 2);
    expect(gridHeightAt(full, 10, 5)).toBeCloseTo(2, 2);
  }, SLICES_TILE_TIMEOUT_MS);

  test("loadSeekDataIfFresh refuses a log built for different toolpaths", () => {
    const prep = prepareSim(longJob());
    const { data } = buildSeekData(prep, { checkpointCutSeconds: 60 });
    const bytes = serializeSeekData(data);
    expect(loadSeekDataIfFresh(prep, bytes)).not.toBeNull();
    expect(loadSeekDataIfFresh(prep, null)).toBeNull();
    // Stale: the header's move count differs from the prepared sim.
    const staleMoves = Buffer.from(bytes);
    new DataView(staleMoves.buffer).setUint32(44, data.moves + 1, true);
    expect(loadSeekDataIfFresh(prep, staleMoves)).toBeNull();
    // Wrong pitch.
    const wrongPitch = Buffer.from(bytes);
    new DataView(wrongPitch.buffer).setFloat32(20, data.pitchMm * 2, true);
    expect(loadSeekDataIfFresh(prep, wrongPitch)).toBeNull();
    // Wrong grid width.
    const wrongDims = Buffer.from(bytes);
    new DataView(wrongDims.buffer).setUint32(12, data.nx + 1, true);
    expect(loadSeekDataIfFresh(prep, wrongDims)).toBeNull();
    // Wrong tier digest (the tool table / move count changed).
    const wrongDigest = Buffer.from(bytes);
    new DataView(wrongDigest.buffer).setBigUint64(56, 0x123456789abcdef0n, true);
    expect(loadSeekDataIfFresh(prep, wrongDigest)).toBeNull();
    // Corrupt bytes are refused, not thrown.
    const corrupt = Buffer.from(bytes);
    corrupt.write("XXXXXXX1", 0, "ascii");
    expect(loadSeekDataIfFresh(prep, corrupt)).toBeNull();
  }, SLICES_TILE_TIMEOUT_MS);

  test("tierDigestFor is deterministic and changes with the tool table", () => {
    const prep = prepareSim(longJob());
    expect(tierDigestFor(prep)).toBe(tierDigestFor(prep));
    expect(tierDigestFor(prep)).toMatch(/^[0-9a-f]{16}$/);
    // A different tool diameter changes the digest.
    const other = prepareSim(fakeJob(
      [{ tool_id: "EM6.00", moves: serpentineMoves(5, 0.5) }],
      [{ id: "EM6.00", kind: "endmill", dia_mm: 6.35 }],
    ));
    expect(tierDigestFor(other)).not.toBe(tierDigestFor(prep));
  });

  test("same-count move-content edit stales the delta log + snapshots (v426seekfresh)", async () => {
    // The freshness identity must cover move CONTENT, not just the
    // tool table + two-sided flag + move count: a delta log staled
    // off the regen path (hand-edited toolpaths, a copied job dir,
    // toolpaths replaced at the same move count) must be refused —
    // the CLI then rebuilds — never silently applied. Measured on
    // the machined bench job (scratch copy): one feed move shifted
    // +3 mm at the same 433 moves loaded the kept cache and reported
    // the old stock (23416.926 mm3) instead of the edited toolpaths'
    // (23675.431 mm3), ok:true, no warning.
    const job = multiChunkJob();
    const prep = prepareSim(job);
    const { data } = buildSeekData(prep, { checkpointCutSeconds: 60 });
    const bytes = serializeSeekData(data);
    // Identity pin: a fresh prep of the same job has the same digest
    // and the log still loads (both loaders).
    const prepAgain = prepareSim(structuredClone(job));
    expect(tierDigestFor(prepAgain)).toBe(data.tierDigest);
    expect(loadSeekDataIfFresh(prepAgain, bytes)).not.toBeNull();
    const dir = mkdtempSync(join(tmpdir(), "seek-fresh-"));
    try {
      const filePath = join(dir, "delta.bin");
      writeFileSync(filePath, bytes);
      expect(await loadSeekDataFromFile(prepAgain, filePath)).not.toBeNull();
      // Same-count edits: each changes what the sim computes (or when
      // — slice/checkpoint times) without changing the move count,
      // the tool table, or the two-sided flag.
      const edits: [string, (j: ReturnType<typeof multiChunkJob>) => void][] = [
        ["feed coordinate", (j) => { j.toolpaths.operations[0].moves[2].x += 2; }],
        ["feed z", (j) => { j.toolpaths.operations[1].moves[2].z += 0.5; }],
        ["arc direction", (j) => {
          const arc = j.toolpaths.operations[2].moves[2] as { cw?: boolean };
          arc.cw = !arc.cw;
        }],
        ["feed rate", (j) => { j.toolpaths.operations[0].feed_mm_s *= 2; }],
        ["clearance", (j) => { j.toolpaths.clearance_z_mm += 1; }],
      ];
      for (const [name, edit] of edits) {
        const edited = structuredClone(job);
        edit(edited);
        const prepEdited = prepareSim(edited);
        expect(prepEdited.flat.moves.length, name).toBe(prep.flat.moves.length);
        expect(tierDigestFor(prepEdited), name).not.toBe(data.tierDigest);
        expect(loadSeekDataIfFresh(prepEdited, bytes), name).toBeNull();
        expect(await loadSeekDataFromFile(prepEdited, filePath), name).toBeNull();
      }
      // Snapshot leg: a snapshot written for the original moves must
      // not load against a log built for the edited moves (the
      // snapshot header carries the same digest), and still loads
      // against its own log.
      const snap = data.snapshots[data.snapshots.length - 1];
      await writeGridSnapshotFile(dir, snap, data.tierDigest);
      expect(await loadGridSnapshotFile(dir, data, snap.slice)).not.toBeNull();
      const edited = structuredClone(job);
      edited.toolpaths.operations[0].moves[2].x += 2;
      const { data: dataEdited } = buildSeekData(prepareSim(edited), { checkpointCutSeconds: 60 });
      expect(await loadGridSnapshotFile(dir, dataEdited, snap.slice)).toBeNull();
      // Origin leg: the same moves/dims/pitch/top on a shifted stock
      // origin describe different columns — refused, not applied
      // offset. (Header x0 is the f32 at byte 28.)
      const shifted = Buffer.from(bytes);
      new DataView(shifted.buffer).setFloat32(28, data.x0 + 5, true);
      expect(loadSeekDataIfFresh(prep, shifted)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, SLICES_TILE_TIMEOUT_MS);

  test("defaults: slice is 30 s of cut time, checkpoints every 300 s", () => {
    expect(SLICE_CUT_SECONDS).toBe(30);
    expect(CHECKPOINT_CUT_SECONDS).toBe(300);
    expect(DELTA_FORMAT_VERSION).toBe(2);
    expect(DELTA_MAGIC).toBe("MLDXFDL2");
  });

  test("a zero-move job builds no slices and one checkpoint", () => {
    const prep = prepareSim(fakeJob(
      [{ tool_id: "EM6.00", moves: [] }],
      [{ id: "EM6.00", kind: "endmill", dia_mm: 6 }],
    ));
    const { data, stats } = buildSeekData(prep, { checkpointCutSeconds: 60 });
    expect(stats.movesSimulated).toBe(0);
    expect(stats.slices).toBe(0);
    expect(data.checkpoints).toEqual([{ move: 0, time_s: 0, slice: -1 }]);
    const grid = seekGridFor(prep, data);
    const state = createSeekState();
    seekTo(data, prep, grid, state, 0);
    expect(gridsEqual(grid, freshTo(prep, 0))).toBe(true);
  });

  test("seekToAsync without a resimulator matches seekTo", async () => {
    const prep = prepareSim(longJob());
    const total = prep.flat.moves.length;
    const { data } = buildSeekData(prep, { checkpointCutSeconds: 60 });
    const g1 = seekGridFor(prep, data);
    const s1 = createSeekState();
    const g2 = seekGridFor(prep, data);
    const s2 = createSeekState();
    for (const t of [total, 0, Math.floor(total / 2), total - 1]) {
      const r1 = seekTo(data, prep, g1, s1, t);
      const r2 = await seekToAsync(data, prep, g2, s2, t);
      expect(r2.targetMove).toBe(r1.targetMove);
      expect(r2.resimulatedMoves).toBe(r1.resimulatedMoves);
      expect(r2.appliedSlices).toBe(r1.appliedSlices);
      expect(r2.revertedSlices).toBe(r1.revertedSlices);
      expect(gridsEqual(g1, g2)).toBe(true);
    }
  }, 60000);
});

describe("seek LRU cache (§6.5)", () => {
  test("materializeGrid returns a clone; the cache is bounded and LRU", () => {
    const prep = prepareSim(longJob());
    const { data } = buildSeekData(prep, { checkpointCutSeconds: 30 });
    expect(data.checkpoints.length).toBeGreaterThanOrEqual(4);
    const cache = createSeekCache(2);
    // Materialise the first checkpoint (move 0 — the initial stock).
    const g0 = materializeGrid(data, prep, cache, 0);
    expect(gridsEqual(g0, freshTo(prep, 0))).toBe(true);
    expect(cache.grids.size).toBe(1);
    // Mutating the returned grid does not touch the snapshot.
    const cp1 = data.checkpoints[1];
    const g1 = materializeGrid(data, prep, cache, cp1.move);
    expect(gridsEqual(g1, freshTo(prep, cp1.move))).toBe(true);
    seekTo(data, prep, g1, { move: cp1.move }, data.moves);
    const g1b = materializeGrid(data, prep, cache, cp1.move);
    expect(gridsEqual(g1b, freshTo(prep, cp1.move))).toBe(true);
    expect(gridsEqual(g1b, g1)).toBe(false); // g1 was sought to the end
    expect(cache.grids.size).toBe(2);
    // A third checkpoint evicts the least-recently-used (move 0 —
    // the cache holds 2, and cp1 was refreshed by the hit above).
    const cp2 = data.checkpoints[2];
    materializeGrid(data, prep, cache, cp2.move);
    expect(cache.grids.size).toBe(2);
    expect(cache.grids.has(0)).toBe(false);
    expect(cache.grids.has(cp1.move)).toBe(true);
    expect(cache.grids.has(cp2.move)).toBe(true);
    // A non-checkpoint move is refused.
    expect(() => materializeGrid(data, prep, cache, cp1.move + 1)).toThrow(/not a checkpoint/);
  }, 60000);

  test("seekToFromCheckpoint seeks from the nearest checkpoint", () => {
    const prep = prepareSim(longJob());
    const total = prep.flat.moves.length;
    const { data } = buildSeekData(prep, { checkpointCutSeconds: 30 });
    const cache = createSeekCache(4);
    // A mid-slice target: the checkpoint is the slice boundary
    // before it, so at most one slice is re-simulated.
    const target = Math.floor(total * 0.6);
    const { grid, state, report } = seekToFromCheckpoint(data, prep, cache, target);
    expect(state.move).toBe(target);
    expect(report.targetMove).toBe(target);
    const cp = checkpointAtOrBefore(data, target);
    expect(report.fromMove).toBe(cp.move);
    // At most one slice re-simulated: the target slice's moves.
    const targetSlice = data.slices[sliceForMove(data, target)];
    expect(report.resimulatedMoves).toBeLessThanOrEqual(targetSlice.endMove - targetSlice.startMove);
    expect(gridsEqual(grid, freshTo(prep, target))).toBe(true);
    // A slice-boundary target re-simulates nothing.
    const boundary = data.slices[1].endMove;
    const b = seekToFromCheckpoint(data, prep, cache, boundary);
    expect(b.report.resimulatedMoves).toBe(0);
    expect(gridsEqual(b.grid, freshTo(prep, boundary))).toBe(true);
  }, 60000);
});

// ---------------------------------------------------------------- real job

describe("seek on the real container job", () => {
  // The reference jobs live outside the repo; skip when absent
  // (the synthetic tests above cover the logic in-repo).
  const jobDir = join(import.meta.dir, "..", "..", "..", "v31-verify-home", "jobs", "20261124-160834-real-container");
  const hasJob = existsSync(join(jobDir, "job.json"));

  test("seek to every probed target equals a fresh sim, exactly", () => {
    if (!hasJob) {
      console.warn("skipping real-container seek test: reference job not present");
      return;
    }
    const job = JSON.parse(readFileSync(join(jobDir, "job.json"), "utf8"));
    const { bounds } = loadJobGeometry(jobDir);
    const prep = prepareSim(job, bounds);
    const total = prep.flat.moves.length;
    expect(total).toBe(220);
    const { data, stats } = buildSeekData(prep);
    console.log(
      `CONTAINER seek log: ${data.slices.length} slices, ${stats.entries} entries, ` +
        `${stats.bytes} bytes (${(stats.bytes / 1048576).toFixed(2)} MB), ` +
        `${data.checkpoints.length} checkpoints, digest ${data.tierDigest}`,
    );
    // The v2 log size: entries × 16 B + the slice headers + the
    // header (with the tier table) + the checkpoints.
    const headerBytes = 64 + Math.ceil(data.nx / 256) * Math.ceil(data.ny / 256);
    expect(stats.bytes).toBe(
      headerBytes + data.slices.length * 20 + stats.entries * 16 + data.checkpoints.length * 12,
    );
    // Checkpoint spacing: every 300 s of cut (the default), one
    // per slice end, first at move 0, last at the final move.
    const cps = data.checkpoints;
    expect(cps[0]).toEqual({ move: 0, time_s: 0, slice: -1 });
    expect(cps[cps.length - 1].move).toBe(total);
    for (let i = 1; i < cps.length; i++) {
      expect(cps[i].move).toBeGreaterThan(cps[i - 1].move);
      expect(cps[i].slice).toBeGreaterThan(cps[i - 1].slice);
    }
    const grid = seekGridFor(prep, data);
    const state = createSeekState();
    const targets = [0, total, 1, 65, 100, 150, 219, data.slices[0]?.endMove ?? 0];
    for (const t of targets) {
      seekTo(data, prep, grid, state, t);
      expect(gridsEqual(grid, freshTo(prep, t))).toBe(true);
    }
    // Worst-case seek latency on this job stays under 1 s.
    const t0 = performance.now();
    seekTo(data, prep, grid, state, 0);
    seekTo(data, prep, grid, state, total);
    expect(performance.now() - t0).toBeLessThan(1000);
  }, 120000);
});

describe("heavy-region mid-slice resim (v424sweep)", () => {
  /** A heavy-region resim workload: 12 straight ramps with a flat
   * EM9.53, each descending 0.25 mm (dz != 0), serpentine across a
   * 100x60 stock at 0.05 mm pitch. Every ramp's segment takes the
   * interval oracle's GENERAL path (flat tool, dz != 0 ->
   * toolInterval + envelopeMin per bbox column), the same path the
   * Kookabus heavy slices take (their arcs ramp +-1 mm with the
   * same EM9.53). The resim range is ~4.8M bbox columns. */
  function rampJob(): ReturnType<typeof fakeJob> {
    const moves: { t: string; x: number; y: number; z: number }[] = [
      { t: "rapid", x: 2, y: 2, z: 15 },
      { t: "feed", x: 2, y: 2, z: 9 },
    ];
    let x = 2;
    let z = 9;
    for (let r = 0; r < 12; r++) {
      const nx = x === 2 ? 98 : 2;
      const y = 2 + r * 5;
      moves.push({ t: "feed", x: nx, y, z: z - 0.25 });
      z -= 0.25;
      x = nx;
    }
    return fakeJob(
      [{ tool_id: "EM9.53", moves }],
      [{ id: "EM9.53", kind: "endmill", dia_mm: 9.525 }],
      { x: 100, y: 60, thickness: 10 },
    );
  }

  test("mid-slice resim in a heavy region is bit-identical to a fresh sim", () => {
    // The resim a mid-slice seek performs (resimCpu calls
    // simulateRangeIntervals over the target slice's moves), timed
    // directly, min of 3 reps on a fresh grid each rep. The resim
    // result must stay bit-identical to a fresh sim (gridsEqual).
    //
    // NOTE (v424sweepmath): this test originally asserted the 0.5 s
    // seek bar (min < 500 ms); the v424sweep slice removed the
    // assertion because garbage removal alone left the math floor
    // at ~1000 ms (base min 1118 ms, branch min 1002 ms). The
    // v424sweepmath slice owns the math optimization, so the
    // assertion is restored here: the test is RED until the
    // per-column math is ~2x faster. The time is load-dependent
    // on this VM — the bar is the min of 5 reps (5, not 3: the
    // code now sits near the bar, so min-of-3 is a noisy estimator
    // under contention — a 20-rep probe puts P(rep < 500 ms) at
    // ~0.55 under load 7, so min-of-5 flakes ~1.8% there; the bar
    // itself is unchanged).
    const prep = prepareSim(rampJob());
    const total = prep.flat.moves.length;
    expect(prep.pitch.pitch_mm).toBe(0.05);
    const times: number[] = [];
    let resimGrid: SimGrid | undefined;
    for (let n = 0; n < 5; n++) {
      const grid = prepareSimGrid(prep);
      simulateRangeIntervals(grid, prep.flat, prep.tools, 0, 2); // prefix: rapid + plunge
      const t0 = performance.now();
      simulateRangeIntervals(grid, prep.flat, prep.tools, 2, total);
      times.push(performance.now() - t0);
      resimGrid = grid;
    }
    times.sort((a, b) => a - b);
    const minMs = times[0]!;
    console.log(`heavy-region resim: min/med/max = ${times.map((t) => t.toFixed(0)).join("/")} ms (0.5 s bar, v424sweepmath)`);
    expect(gridsEqual(resimGrid!, freshTo(prep, total))).toBe(true);
    expect(minMs).toBeLessThan(500); // the 0.5 s seek bar (v424sweepmath M1)
  }, 120000);

  test("heavy-region mid-slice resim allocates no per-column garbage", async () => {
    // THE gate for this slice (v424sweep continuation — the
    // original brief offered the RED as the time bar AND/OR the
    // garbage, and the time half needs a different sweep strategy):
    // the real heavy-region resim (Kookabus slice #467, 15 moves,
    // 251 segments, 2,756,285 bbox cols) must not grow the RSS
    // high-water mark. Base (v4 c5e48e5) grows it by +1142 MB on
    // rep0 (+1155 MB re-measured this turn) — ~11M small objects
    // (4 per bbox column: chunkOfColumn + splitF32(R) +
    // toolInterval + envelopeMin's closure), 76 MB/move, which the
    // collector must trace through the ~1.2 GB live heap; the
    // branch grows it by 0 MB (per-column allocations are gone).
    // The threshold (256 MB) sits 4.5x below the base measurement
    // with the branch at 0. process.resourceUsage().maxRSS is a
    // monotonic high-water mark, so the delta is measured around
    // the resim itself (after a forced gc) — the first heavy resim
    // in the process shows the growth; later reps reuse the freed
    // heap, so the MAX across reps is the assertion.
    //
    // The staging log + Kookabus job are gitignored bench fixtures
    // (copied read-only from the v4 tree, never re-planned or
    // re-exported); skip when absent, like the real-container test.
    // import.meta.dir is <repo>/lib/execution — the repo root is two
    // levels up (the real-container test above uses three because its
    // job lives at the workspace root, not in the repo).
    const repoRoot = join(import.meta.dir, "..", "..");
    const logPath = join(repoRoot, "docs-v4", "bench", "runs", "staging_proof_kookabus", "sim", "delta.bin");
    const jobPath = join(repoRoot, "docs-v4", "bench", "runs", "jobs", "kookabus", "job.json");
    if (!existsSync(logPath) || !existsSync(jobPath)) {
      console.warn("skipping heavy-region garbage test: staging log / kookabus job not present");
      return;
    }
    const job = JSON.parse(readFileSync(jobPath, "utf8"));
    const prep = prepareSim(job);
    const data = await parseSeekDataFromFile(logPath);
    // Slice #467 is the heaviest mid-slice resim by bbox columns
    // (probe_resim2). Guard the fixture identity: if the staging
    // log changes, this fails loudly instead of measuring the
    // wrong slice.
    expect(data.slices[467]!.startMove).toBe(70719);
    expect(data.slices[467]!.endMove).toBe(70749);
    // The grid is built at the LOG's pitch (0.05), not prep's pitch
    // (0.1) — the staging log was built by the GPU replay at 0.05,
    // so seekGridFor (prepareSimGrid + the log's tier table) throws
    // a range error (tier table 494 entries vs the prep grid's 133).
    // This mirrors probe_resim2, except the stock spec also comes
    // from the LOG HEADER (top/pitch/origin), not prep.stock
    // (v426snapheavygrid M2, same shape as the 750 ms bar test):
    // the fixture pair has drifted — prep.stock top_mm is 21.8
    // while the staging log header top is 22 (origin 0/0 both).
    // prep itself stays: seekTo resimulates the job's moves.
    const grid = createSimGrid(
      { x_min: data.x0, y_min: data.y0, x_mm: data.nx * data.pitchMm, y_mm: data.ny * data.pitchMm, top_mm: data.topMm, suggested_thickness_mm: null },
      data.pitchMm, data.nx, data.ny,
    );
    // The resim grid must carry the LOG HEADER's scalars — it
    // seeks in this log, so origin/pitch/dims/top come from the
    // header, not the job (v426snapheavygrid M1 pin): the fixture
    // pair has drifted — prep.stock top_mm is 21.8 while the
    // staging log header top is 22 (origin 0/0 both, pitch/dims
    // already log-sourced above). This grid never serialises, so
    // unlike the 750 ms bar test (v426snapfixture) no loader
    // refuses it and the garbage/timing assertions below are
    // unaffected — the pin exists so the grid source cannot
    // silently disagree with the log again.
    expect(grid.topMm).toBe(data.topMm);
    expect(grid.x0).toBe(data.x0);
    expect(grid.y0).toBe(data.y0);
    expect(grid.pitchMm).toBe(data.pitchMm);
    expect(grid.nx).toBe(data.nx);
    expect(grid.ny).toBe(data.ny);
    grid.tiers.set(data.tierTable);
    const state = createSeekState();
    const peakMB = (): number => process.resourceUsage().maxRSS / 1024;
    const gc = (): void => {
      (globalThis as unknown as { Bun?: { gc: (force: boolean) => void } }).Bun?.gc(true);
    };
    const peakDeltas: number[] = [];
    const times: number[] = [];
    for (let n = 0; n < 3; n++) {
      seekTo(data, prep, grid, state, 0);
      seekTo(data, prep, grid, state, 70719); // slice start (applies, untimed)
      gc();
      const peakBefore = peakMB();
      const t0 = performance.now();
      const rep = seekTo(data, prep, grid, state, 70734); // slice mid
      times.push(performance.now() - t0);
      peakDeltas.push(peakMB() - peakBefore);
      expect(rep.resimulatedMoves).toBe(15);
    }
    const maxPeakDelta = Math.max(...peakDeltas);
    console.log(
      `slice #467 mid-resim: times ${times.map((t) => t.toFixed(0)).join("/")} ms, ` +
        `peakDeltas ${peakDeltas.map((t) => t.toFixed(0)).join("/")} MB (garbage bar 256 MB)`,
    );
    expect(maxPeakDelta).toBeLessThan(256);
  }, 300000);
});

describe("snapshot load-all parse speed (v424snapparse)", () => {
  test("loading all 10 Kookabus snapshots is under the 750 ms bar", async () => {
    // THE gate for this slice (§4 follow-up #4 — snapshot parse
    // speed): loading all 10 Kookabus snapshot files must take
    // under 750 ms (min-of-5). Base (v4 46c5c9e) measures min
    // ~990 ms (probe_m1 log, this turn, load avg ~3-6: reps
    // 988/993/1000/1200/1503 ms) — sequential reads + a wrap copy
    // + a per-plane slice copy per file. The M2 win (parallel
    // reads + zero-copy views) should land ~250-450 ms.
    // The bar sits ~25% below the base floor: the components
    // (warm sequential read ~500 ms + wrap ~100 ms + parse
    // ~500 ms) do not go below ~950 ms on this machine, so a
    // base run cannot flake GREEN; min-of-5 takes the best rep
    // so a loaded branch run cannot flake RED either.
    //
    // The fixture is byte-exact with the real snapshots: the real
    // files are ALL tier-0 chunks (verified: every file's byte
    // count equals 64 + 5*chunks + 262144*chunks exactly), with
    // chunk counts [92, 101, 101, 101, 101, 101, 105, 115, 119,
    // 242] = 1178 chunks / 294.5 MB. The test builds the files
    // itself (first N chunks row-major, tier 0, constant fill —
    // parse time depends on bytes, not values or indices) from
    // the staging log's SeekData, so no snapshot fixture file is
    // needed on disk — only the staging log + kookabus job, the
    // same guard as the garbage test above.
    const repoRoot = join(import.meta.dir, "..", "..");
    const logPath = join(repoRoot, "docs-v4", "bench", "runs", "staging_proof_kookabus", "sim", "delta.bin");
    const jobPath = join(repoRoot, "docs-v4", "bench", "runs", "jobs", "kookabus", "job.json");
    if (!existsSync(logPath) || !existsSync(jobPath)) {
      console.warn("skipping snapshot load-all test: staging log / kookabus job not present");
      return;
    }
    // No prepareSim: the grids are built from the log header
    // (below), so the job is only a fixture-presence guard.
    const data = await parseSeekDataFromFile(logPath);
    // Guard the fixture identity: if the staging log changes,
    // this fails loudly instead of measuring the wrong slices.
    expect(data.slices[467]!.startMove).toBe(70719);
    expect(data.slices[467]!.endMove).toBe(70749);
    const SLICES = [49, 99, 149, 199, 249, 299, 349, 399, 449, 468];
    const COUNTS: Record<number, number> = {
      49: 92, 99: 101, 149: 101, 199: 101, 249: 101,
      299: 101, 349: 105, 399: 115, 449: 119, 468: 242,
    };
    // Temp dir at the repo root, NOT os.tmpdir(): /tmp is a 512 MB
    // tmpfs and the fixture is ~300 MB.
    const tmp = mkdtempSync(join(repoRoot, ".tmp-snapparse-m1-"));
    try {
      const chunksX = Math.ceil(data.nx / 256);
      for (const s of SLICES) {
        // Grid from the LOG HEADER (top/pitch/origin), not
        // prep.stock (v426snapfixture M2): the fixture pair has
        // drifted — prep.stock top_mm is 21.8 while the staging
        // log header top is 22 (origin 0/0 both) — and
        // loadGridSnapshotFile validates the snapshot header
        // against the log, so stock-built grids load 0/10 and
        // the timing bar measures nothing. The snapshots this
        // test synthesises stand in for the log's own snapshots,
        // so they carry the log's header scalars (the same
        // stock-spec shape parseGridSnapshot reconstructs).
        const grid = createSimGrid(
          { x_min: data.x0, y_min: data.y0, x_mm: data.nx * data.pitchMm, y_mm: data.ny * data.pitchMm, top_mm: data.topMm, suggested_thickness_mm: null },
          data.pitchMm, data.nx, data.ny,
        );
        grid.tiers.set(data.tierTable);
        for (let idx = 0; idx < COUNTS[s]; idx++) {
          const chunk = allocateChunk(grid, idx % chunksX, Math.floor(idx / chunksX), 0 as never);
          for (const p of chunk.planes) p.fill(1.5);
        }
        const sl = data.slices[s];
        await writeGridSnapshotFile(tmp, { slice: s, move: sl.endMove, time_s: sl.endTimeS, grid }, data.tierDigest);
      }
      // Drop the log entries before timing: ~1.2 GB (73.5M x 16 B
      // SoA) that loadGridSnapshots never reads (tierDigest,
      // slice moves, and dims only). Holding them OOM'd the probe
      // twice at load avg 12-17 (rc=137) — the 6 GB cell is shared
      // with the other agents' processes.
      for (const s of data.slices) {
        s.entries = { cols: new Uint32Array(0), endpoints: new Uint32Array(0), olds: new Float32Array(0), news: new Float32Array(0) };
      }
      (globalThis as unknown as { Bun?: { gc: (force: boolean) => void } }).Bun?.gc(true);
      // The index is built by hand: checkpointIndex reads
      // data.snapshots, which is empty until buildGridSnapshots
      // runs — the test writes the files itself, so it lists them.
      const index: CheckpointIndex = {
        file: DELTA_FILE, format: DELTA_FORMAT_VERSION, slice_cut_seconds: 0,
        checkpoint_cut_seconds: 0, slices: data.slices.length, bytes: data.bytes,
        moves: data.moves, tier_digest: data.tierDigest, final_tiers: {},
        checkpoints: [],
        snapshots: SLICES.map((s) => ({ slice: s, move: data.slices[s].endMove, file: snapshotFileName(s), bytes: 0 })),
      };
      // Count BEFORE timing (v426snapfixture M1 RED pin): the bar
      // is meaningless if the loader refuses the fixture — on the
      // primed base this loads 0/10 (grids built from prep.stock
      // carry top_mm 21.8, the staging log header top is 22, and
      // loadGridSnapshotFile's top check refuses every file), so
      // the old in-loop count assertion failed on rep 0 and the
      // 750 ms timing was never measured. Assert the full 10
      // load untimed first; only then time min-of-5.
      const loaded = await loadGridSnapshots(tmp, data, index);
      expect(loaded).toBe(10);
      data.snapshots = [];
      (globalThis as unknown as { Bun?: { gc: (force: boolean) => void } }).Bun?.gc(true);
      const times: number[] = [];
      for (let r = 0; r < 5; r++) {
        const t0 = performance.now();
        const n = await loadGridSnapshots(tmp, data, index);
        times.push(performance.now() - t0);
        expect(n).toBe(10);
        // Drop the retained planes and force gc between reps:
        // without it each rep adds ~300 MB to the heap until a
        // major GC triggers, and the shared cell OOMs under load.
        data.snapshots = [];
        (globalThis as unknown as { Bun?: { gc: (force: boolean) => void } }).Bun?.gc(true);
      }
      times.sort((a, b) => a - b);
      console.log(
        `snapshot load-all: min ${times[0]!.toFixed(0)} ms, ` +
          `reps ${times.map((t) => t.toFixed(0)).join("/")} ms (bar 750 ms)`,
      );
      expect(times[0]).toBeLessThan(750);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 300000);
});

describe("lying header (v424seekhdr)", () => {
  // The real container job (docs-v4/bench/runs/jobs/container):
  // 293 moves, 243.0 s cut, 8 slices, slice 0 ends at move 107
  // (same job the progressive-playback tests use).
  const CONTAINER_JOB = "docs-v4/bench/runs/jobs/container/job.json";

  /** A mid-build finishSeekBuilder view: the header claims the
   * total, the slices cover only the computed prefix. One slice
   * stepped, so the frontier is the end of slice 0. */
  function lyingView(): { prep: PreparedSim; data: SeekData; frontier: number } {
    const job = JSON.parse(readFileSync(CONTAINER_JOB, "utf8"));
    const prep = prepareSim(job);
    const b = createSeekBuilder(prep);
    expect(stepSeekBuilder(b)).toBe(false);
    const { data } = finishSeekBuilder(b);
    return { prep, data, frontier: b.move };
  }

  test("seekTo past the computed prefix reports the frontier, not the header's claim", () => {
    const { prep, data, frontier } = lyingView();
    // The lie, pinned: the header claims the total while the
    // slices cover only the computed prefix.
    expect(data.moves).toBe(293);
    expect(frontier).toBe(107);
    expect(data.slices[data.slices.length - 1]!.endMove).toBe(frontier);
    const grid = seekGridFor(prep, data);
    const state = createSeekState();
    const rep = seekTo(data, prep, grid, state, 200);
    // The report must match what was actually computed: the grid
    // holds the frontier state, so the report says the frontier.
    expect(rep.targetMove).toBe(frontier);
    expect(state.move).toBe(frontier);
    expect(gridsEqual(grid, freshTo(prep, frontier))).toBe(true);
  }, 120000);

  test("seekToAsync past the computed prefix reports the frontier, not the header's claim", async () => {
    const { prep, data, frontier } = lyingView();
    expect(data.moves).toBe(293);
    expect(frontier).toBe(107);
    expect(data.slices[data.slices.length - 1]!.endMove).toBe(frontier);
    const grid = seekGridFor(prep, data);
    const state = createSeekState();
    const rep = await seekToAsync(data, prep, grid, state, 200);
    expect(rep.targetMove).toBe(frontier);
    expect(state.move).toBe(frontier);
    expect(gridsEqual(grid, freshTo(prep, frontier))).toBe(true);
  }, 120000);
});

describe("moveAtTime lying header (v424moveattime)", () => {
  // Same container job and lying-view construction as the
  // v424seekhdr describe above: 293 moves claimed, slices cover
  // only [0, 107).
  const CONTAINER_JOB = "docs-v4/bench/runs/jobs/container/job.json";

  function lyingView(): { prep: PreparedSim; data: SeekData; frontier: number } {
    const job = JSON.parse(readFileSync(CONTAINER_JOB, "utf8"));
    const prep = prepareSim(job);
    const b = createSeekBuilder(prep);
    expect(stepSeekBuilder(b)).toBe(false);
    const { data } = finishSeekBuilder(b);
    return { prep, data, frontier: b.move };
  }

  test("moveAtTime past the computed prefix returns the frontier, not the header's claim", () => {
    const { prep, data, frontier } = lyingView();
    expect(data.moves).toBe(293);
    expect(frontier).toBe(107);
    expect(data.slices[data.slices.length - 1]!.endMove).toBe(frontier);
    const times = prep.flat.timeAtMoveStart;
    // Within the computed prefix the mapping is exact, as on an
    // honest view.
    expect(moveAtTime(data, prep, times[50]!)).toBe(50);
    expect(moveAtTime(data, prep, times[frontier]!)).toBe(frontier);
    // Past the prefix — an intermediate time, the total, and
    // beyond it — the answer is the frontier the slices tile to,
    // never the header's 293 (the same honest-frontier rule
    // seekTo's report follows, v424seekhdr).
    expect(moveAtTime(data, prep, times[200]!)).toBe(frontier);
    expect(moveAtTime(data, prep, prep.flat.totalSeconds)).toBe(frontier);
    expect(moveAtTime(data, prep, prep.flat.totalSeconds + 100)).toBe(frontier);
  }, 120000);

  test("moveAtTime clamps to the tiled frontier: a gap stops it, an under-claim caps it", () => {
    const { prep, data, frontier } = lyingView();
    const times = prep.flat.timeAtMoveStart;
    // Slices that do not tile from move 0 address nothing: the
    // frontier is 0 however large the header's claim.
    const gapped: SeekData = {
      ...data,
      slices: data.slices.map((s) => ({ ...s, startMove: 50 })),
    };
    expect(moveAtTime(gapped, prep, prep.flat.totalSeconds + 100)).toBe(0);
    expect(moveAtTime(gapped, prep, times[50]!)).toBe(0);
    // A header claiming FEWER moves than the slices tile caps the
    // answer at the claim, as before (clamped to [0, moves]).
    const under: SeekData = { ...data, moves: 50 };
    expect(frontier).toBeGreaterThan(50);
    expect(moveAtTime(under, prep, prep.flat.totalSeconds + 100)).toBe(50);
    expect(moveAtTime(under, prep, times[80]!)).toBe(50);
  }, 120000);
});

// v426snapprune M1 (RED): captured snapshots prune solid-stock
// chunks. Captured snapshots clone the manager grid, which the
// prepass seeded with every chunk any cut may touch — including
// chunks still solid stock at the capture slice (container final:
// 196 chunks / 51,381,856 B captured vs 181 / 47,449,576 B
// rebuilt-shape; slice 2: 51,381,856 vs 18,612,856 B). A solid
// chunk's planes are exactly the unallocated reading, so dropping
// it at capture is value-preserving at any tier; the pruned shape
// must equal the offline-rebuilt shape, restore/seek must stay
// gridsEqual with applied/reverted counts unchanged, and a chunk
// solid at capture but cut later must cut (never resurrect stock,
// never stay stale-solid).
describe("snapshot chunk pruning (v426snapprune)", () => {
  /** Left half cut first, right half later (20x20x10, 0.05 pitch,
   * 2x2 chunks): chunk 1 is solid at slice 0 and cut in slice 1;
   * chunk 3 is solid at slices 0-1 and cut in slice 2. */
  function twoHalfJob(): ReturnType<typeof fakeJob> {
    const serp = (x0: number, x1: number) => {
      const moves: { t: string; x: number; y: number; z: number }[] = [
        { t: "rapid", x: x0, y: 2, z: 15 },
        { t: "feed", x: x0, y: 2, z: 5 },
      ];
      let x = x0;
      for (let y = 2; y < 18; y += 0.25) {
        const nx = x === x0 ? x1 : x0;
        moves.push({ t: "feed", x: nx, y, z: 5 });
        moves.push({ t: "feed", x: nx, y: y + 0.25, z: 5 });
        x = nx;
      }
      return moves;
    };
    return fakeJob(
      [
        { tool_id: "EM6.00", moves: serp(2, 8) },
        { tool_id: "EM6.00", moves: serp(12, 18) },
      ],
      [{ id: "EM6.00", kind: "endmill", dia_mm: 6 }],
    );
  }

  test("captured snapshots drop solid chunks; seek stays exact across the cut-later boundary", () => {
    const prep = prepareSim(twoHalfJob());
    const total = prep.flat.moves.length;
    const { data } = buildSeekData(prep, { snapshotSliceInterval: 1 });
    expect(data.snapshots.map((s) => s.slice)).toEqual([0, 1, 2]);
    // Pruned shape == rebuilt shape (alloc 2/3/4, not 4/4/4).
    expect(data.snapshots.map((s) => allocatedChunkCount(s.grid))).toEqual([2, 3, 4]);
    expect(data.snapshots.map((s) => snapshotBytes(s.grid))).toEqual([524368, 786520, 1048672]);
    const captured = data.snapshots;
    const rebuilt = buildGridSnapshots(data, prep, 1);
    for (let i = 0; i < captured.length; i++) {
      expect(gridsEqual(captured[i].grid, rebuilt[i].grid)).toBe(true);
    }
    data.snapshots = captured;
    // Seek: slice-0 boundary (right chunks solid-pruned), then the
    // end (they are cut), back, and forward again — exact grids,
    // pure snapshot restores, no resurrection either way.
    const grid = seekGridFor(prep, data);
    const state = createSeekState();
    const m0 = data.slices[0].endMove;
    const fwd0 = seekTo(data, prep, grid, state, m0);
    expect(fwd0.snapshotSlice).toBe(0);
    expect(fwd0.appliedSlices).toBe(0);
    expect(gridsEqual(grid, freshTo(prep, m0))).toBe(true);
    const fwdEnd = seekTo(data, prep, grid, state, total);
    expect(fwdEnd.snapshotSlice).toBe(2);
    expect(fwdEnd.appliedSlices).toBe(0);
    expect(gridsEqual(grid, freshTo(prep, total))).toBe(true);
    const back = seekTo(data, prep, grid, state, m0);
    expect(back.snapshotSlice).toBe(0);
    expect(back.appliedSlices).toBe(0);
    expect(back.revertedSlices).toBe(0);
    expect(gridsEqual(grid, freshTo(prep, m0))).toBe(true);
    seekTo(data, prep, grid, state, total);
    expect(gridsEqual(grid, freshTo(prep, total))).toBe(true);
  }, 60000);

  test("gridsEqual: allocated-solid tier>0 equals unallocated at top 21.8", () => {
    // The tier>0 solid-pattern proof at the equality anchor: a
    // fresh tier-2 chunk (Kookabus top, not f32-exact) is the
    // same grid as no chunk at all.
    const stock = { x_min: 0, y_min: 0, x_mm: 20, y_mm: 20, top_mm: 21.8, suggested_thickness_mm: null };
    const allocated = createSimGrid(stock, 0.05, 400, 400);
    allocateChunk(allocated, 0, 0, 2);
    allocateChunk(allocated, 1, 1, 3);
    const empty = createSimGrid(stock, 0.05, 400, 400);
    expect(gridsEqual(allocated, empty)).toBe(true);
    // One cut column breaks it (the hostile direction).
    allocated.chunks[0]!.planes[0][12345] = 0.5;
    expect(gridsEqual(allocated, empty)).toBe(false);
  });

  test("container captured snapshots prune to the rebuilt shape at every cadence slice", () => {
    const CONTAINER_JOB = "docs-v4/bench/runs/jobs/container/job.json";
    if (!existsSync(CONTAINER_JOB)) {
      console.warn("skipping container snapshot-pruning test: fixture not present");
      return;
    }
    const job = JSON.parse(readFileSync(CONTAINER_JOB, "utf8"));
    const prep = prepareSim(job);
    const { data } = buildSeekData(prep, { snapshotSliceInterval: 3 });
    expect(data.snapshots.map((s) => s.slice)).toEqual([2, 5, 7]);
    expect(data.snapshots.map((s) => s.move)).toEqual([196, 262, 293]);
    // 125 / 34 / 15 solid tier-0 chunks pruned (51,381,856 B each
    // unpruned); pruned bytes are the rebuilt-shape bytes.
    expect(data.snapshots.map((s) => allocatedChunkCount(s.grid))).toEqual([71, 162, 181]);
    expect(data.snapshots.map((s) => snapshotBytes(s.grid))).toEqual([18612856, 42468688, 47449576]);
    const captured = data.snapshots;
    const rebuilt = buildGridSnapshots(data, prep, 3);
    for (let i = 0; i < captured.length; i++) {
      expect(gridsEqual(captured[i].grid, rebuilt[i].grid)).toBe(true);
    }
    data.snapshots = captured;
    const grid = seekGridFor(prep, data);
    const state = createSeekState();
    const fwd = seekTo(data, prep, grid, state, 196);
    expect(fwd.snapshotSlice).toBe(2);
    expect(fwd.appliedSlices).toBe(0);
    expect(gridsEqual(grid, freshTo(prep, 196))).toBe(true);
    const end = seekTo(data, prep, grid, state, 293);
    expect(end.snapshotSlice).toBe(7);
    expect(end.appliedSlices).toBe(0);
    expect(gridsEqual(grid, freshTo(prep, 293))).toBe(true);
    const back = seekTo(data, prep, grid, state, 196);
    expect(back.snapshotSlice).toBe(2);
    expect(back.appliedSlices).toBe(0);
    expect(back.revertedSlices).toBe(0);
    expect(gridsEqual(grid, freshTo(prep, 196))).toBe(true);
  }, 240000);
});

// v426snapoldload M1 (RED): old pre-prune snapshot files load with
// solid chunks retained (snapprune §4.2). Adjudication measured in
// battery_v426snapoldload_2026-12-09.log §0: v1 files already pay a
// per-plane copy on parse, so dropping solid chunks there frees
// their buffers outright (container slice-2 shape: retained
// 51,380,224 -> 18,612,224 B) and the scan tax is confined to
// definitionally-old files. v2 files are zero-copy views into one
// buffer — dropping views frees nothing, compaction would tax every
// future (already-pruned) load with a scan, break the pinned
// zero-copy aliasing, and peak at old+new buffers, for a benefit
// confined to the Dec 7-9 pre-prune v2 window (rewritten pruned on
// the next plan/write cycle; prod retained is bounded by the lazy
// cache / load-nearest). So: v1 prunes on load, v2 loads unpruned
// zero-copy — pinned below so flipping either is a conscious act.
describe("old snapshot files on load (v426snapoldload)", () => {
  const DIGEST = "0123456789abcdef";
  /** 4x2 chunks at f32-inexact top 21.8: solid tier0/2/1 (idx
   * 0/2/5), cut tier0 last-column (1), hostile tier2 undercut lo0
   * last-column (3), hostile tier0 hi0 a hair below top (4). */
  function oldShapeGrid(): SimGrid {
    const stock = { x_min: 0, y_min: 0, x_mm: 51.2, y_mm: 25.6, top_mm: 21.8, suggested_thickness_mm: null };
    const grid = createSimGrid(stock, 0.05, 1024, 512);
    allocateChunk(grid, 0, 0, 0);
    const cut = allocateChunk(grid, 1, 0, 0);
    cut.planes[0][CHUNK_COLUMNS - 1] = 5;
    allocateChunk(grid, 2, 0, 2);
    const undercut = allocateChunk(grid, 3, 0, 2);
    undercut.planes[0][CHUNK_COLUMNS - 1] = 0.5;
    const hair = allocateChunk(grid, 0, 1, 0);
    hair.planes[0][12345] = Math.fround(21.8) - 0.001;
    allocateChunk(grid, 1, 1, 1);
    return grid;
  }
  /** Hand-built v1 encoding of a grid (5-byte chunk headers; no v1
   * writer remains — same construction as the v1 back-compat test). */
  function encodeV1(grid: SimGrid): Uint8Array {
    const chunks: { idx: number; tier: number; planes: Float32Array[] }[] = [];
    grid.chunks.forEach((c, idx) => { if (c) chunks.push({ idx, tier: c.tier, planes: c.planes }); });
    const bytes = new Uint8Array(
      SNAPSHOT_HEADER_BYTES + chunks.reduce((n, c) => n + 5 + c.planes.length * CHUNK_COLUMNS * 4, 0),
    );
    const dv = new DataView(bytes.buffer);
    new TextEncoder().encodeInto(SNAPSHOT_MAGIC, bytes.subarray(0, 8));
    dv.setUint32(8, 1, true);
    dv.setUint32(12, 0, true);
    dv.setUint32(16, 0, true);
    dv.setFloat32(20, 0, true);
    dv.setUint32(24, grid.nx, true);
    dv.setUint32(28, grid.ny, true);
    dv.setFloat32(32, grid.pitchMm, true);
    dv.setFloat32(36, grid.topMm, true);
    dv.setFloat32(40, grid.x0, true);
    dv.setFloat32(44, grid.y0, true);
    dv.setBigUint64(48, BigInt(`0x${DIGEST}`), true);
    dv.setUint32(56, chunks.length, true);
    let off = SNAPSHOT_HEADER_BYTES;
    for (const c of chunks) {
      dv.setUint32(off, c.idx, true);
      bytes[off + 4] = c.tier;
      off += 5;
      for (const p of c.planes) {
        bytes.set(new Uint8Array(p.buffer, p.byteOffset, p.byteLength), off);
        off += p.byteLength;
      }
    }
    return bytes;
  }
  /** Bytes actually retained by a parsed grid: distinct plane
   * buffers (v2 views pin the whole file buffer; v1 copies are
   * per-plane). Direct chunk/plane index, no sampling. */
  function retainedBytes(grid: SimGrid): number {
    const bufs = new Set<ArrayBufferLike>();
    let sum = 0;
    for (const c of grid.chunks) {
      if (!c) continue;
      for (const p of c.planes) {
        if (!bufs.has(p.buffer)) { bufs.add(p.buffer); sum += p.buffer.byteLength; }
      }
    }
    return sum;
  }

  test("v1 pre-prune file prunes solid chunks on load, tiers kept, values exact", () => {
    const reference = oldShapeGrid();
    const { snapshot: parsed } = parseGridSnapshot(encodeV1(reference));
    // Solid tier0/2/1 dropped; cut + both hostiles kept.
    expect(allocatedChunkCount(parsed.grid)).toBe(3);
    expect(parsed.grid.chunks[0]).toBeNull();
    expect(parsed.grid.chunks[2]).toBeNull();
    expect(parsed.grid.chunks[5]).toBeNull();
    expect(parsed.grid.chunks[1]).not.toBeNull();
    expect(parsed.grid.chunks[3]).not.toBeNull();
    expect(parsed.grid.chunks[4]).not.toBeNull();
    // Tier entries survive the drop (capture-prune shape: null
    // chunk + snapshot-time tier), unlike a pruned-file load.
    expect([...parsed.grid.tiers]).toEqual([0, 0, 2, 2, 0, 1, 0, 0]);
    // Retained = kept planes only (1 + 4 + 1 planes), the solid
    // buffers are actually freed, not just unlisted.
    expect(retainedBytes(parsed.grid)).toBe(6 * CHUNK_COLUMNS * 4);
    // Semantics identical: solid reads f32 top unallocated.
    expect(gridsEqual(parsed.grid, reference)).toBe(true);
  });

  test("v2 pre-prune file loads unpruned zero-copy (decision pin)", () => {
    const reference = oldShapeGrid();
    const bytes = serializeGridSnapshot(
      { slice: 0, move: 0, time_s: 0, grid: reference }, DIGEST,
    );
    const { snapshot: parsed } = parseGridSnapshot(bytes);
    expect(allocatedChunkCount(parsed.grid)).toBe(6);
    expect(retainedBytes(parsed.grid)).toBe(bytes.length);
    for (const c of parsed.grid.chunks) {
      if (!c) continue;
      for (const p of c.planes) expect(p.buffer).toBe(bytes.buffer);
    }
    expect(gridsEqual(parsed.grid, reference)).toBe(true);
  });
});

// v426matgridprune M1 (measurement pins): materializeGrid's
// checkpoint-cache clones (cloneSimGrid) are NOT pruned of
// solid-stock chunks (snapprune §4 residual 3) — and §0 measured
// there is nothing to prune: a materialised grid is built sparse
// (restoreSnapshotGrid from a pruned snapshot, then
// applySliceForward allocates only entry-touched chunks; the
// prepass seeding that filled captured snapshots with solid
// chunks never touches this path), so cached grids hold ZERO
// solid chunks at every container slice boundary, snapshots kept
// or stripped. SeekCache also has no production caller (tests
// only; the view/playback seek their own grid via seekTo). The
// one entry path for a solid chunk into the cache is a legacy
// (pre-snapprune) snapshot grid that still carries solid chunks —
// pinned below so a future prune decision re-measures against it
// instead of assuming. Pruning the cache clones today would add
// an O(allocated-planes) isSolidChunk scan to every store and
// hit (container final grid, verifier warmup min-of-15: clone
// min ~2.9–3.5 ms vs pruned-clone min ~4.4–7.8 ms, ~1.5–2.2×)
// for exactly 0 B saved.
describe("materializeGrid cache solid census (v426matgridprune)", () => {
  function solidCensus(grid: SimGrid): { solid: number; solidBytes: number } {
    let solid = 0;
    let solidBytes = 0;
    for (const c of grid.chunks) {
      if (c && isSolidChunk(c, grid.topMm)) {
        solid++;
        solidBytes += c.planes.length * CHUNK_COLUMNS * 4;
      }
    }
    return { solid, solidBytes };
  }

  /** Left half cut first, right half later (same shape as the
   * snapprune two-half job): right chunks are unallocated-solid
   * at the slice-0 checkpoint and cut afterwards. */
  function twoHalfJob(): ReturnType<typeof fakeJob> {
    const serp = (x0: number, x1: number) => {
      const moves: { t: string; x: number; y: number; z: number }[] = [
        { t: "rapid", x: x0, y: 2, z: 15 },
        { t: "feed", x: x0, y: 2, z: 5 },
      ];
      let x = x0;
      for (let y = 2; y < 18; y += 0.25) {
        const nx = x === x0 ? x1 : x0;
        moves.push({ t: "feed", x: nx, y, z: 5 });
        moves.push({ t: "feed", x: nx, y: y + 0.25, z: 5 });
        x = nx;
      }
      return moves;
    };
    return fakeJob(
      [
        { tool_id: "EM6.00", moves: serp(2, 8) },
        { tool_id: "EM6.00", moves: serp(12, 18) },
      ],
      [{ id: "EM6.00", kind: "endmill", dia_mm: 6 }],
    );
  }

  test("cached grids hold zero solid chunks; pruned clone saves 0 B; seek into later-cut chunks exact", () => {
    const prep = prepareSim(twoHalfJob());
    const total = prep.flat.moves.length;
    const { data } = buildSeekData(prep, { snapshotSliceInterval: 1, checkpointCutSeconds: 1 });
    expect(data.checkpoints.map((c) => c.move)).toEqual([0, 91, 183, 260]);
    const cache = createSeekCache(4);
    const alloc: number[] = [];
    const bytes: number[] = [];
    for (const cp of data.checkpoints) {
      const returned = materializeGrid(data, prep, cache, cp.move);
      const cached = cache.grids.get(cp.move)!;
      // Miss-return, cached snapshot, and hit-return all carry
      // the same sparse shape: no solid chunk anywhere, so a
      // pruned clone is byte-identical in size to the plain one.
      for (const g of [returned, cached, materializeGrid(data, prep, cache, cp.move)]) {
        expect(solidCensus(g)).toEqual({ solid: 0, solidBytes: 0 });
        expect(allocatedPlanesBytes(cloneSimGridForSnapshot(g))).toBe(allocatedPlanesBytes(g));
        expect(gridsEqual(g, freshTo(prep, cp.move))).toBe(true);
      }
      alloc.push(allocatedChunkCount(cached));
      bytes.push(allocatedPlanesBytes(cached));
    }
    expect(alloc).toEqual([0, 2, 3, 4]);
    expect(bytes).toEqual([0, 524288, 786432, 1048576]);
    // Seek from the slice-0 checkpoint (right chunks still
    // unallocated-solid) to the end: the cut entering those
    // chunks allocates and cuts exactly; the cached snapshot is
    // untouched by the mutation.
    const end = seekToFromCheckpoint(data, prep, cache, total);
    expect(gridsEqual(end.grid, freshTo(prep, total))).toBe(true);
    const again = materializeGrid(data, prep, cache, 91);
    expect(gridsEqual(again, freshTo(prep, 91))).toBe(true);
    expect(solidCensus(cache.grids.get(91)!)).toEqual({ solid: 0, solidBytes: 0 });
  }, 60000);

  test("hostile: a legacy snapshot carrying solid chunks puts them in the cache (the only entry path)", () => {
    const prep = prepareSim(twoHalfJob());
    const total = prep.flat.moves.length;
    const { data } = buildSeekData(prep, { snapshotSliceInterval: 1, checkpointCutSeconds: 1 });
    // A pre-snapprune capture shape: every chunk allocated, the
    // two right chunks still solid at slice 0.
    const legacyGrid = cloneSimGrid(data.snapshots[0].grid);
    for (let idx = 0; idx < legacyGrid.chunks.length; idx++) {
      if (!legacyGrid.chunks[idx]) {
        allocateChunk(legacyGrid, idx % legacyGrid.chunksX, (idx / legacyGrid.chunksX) | 0, legacyGrid.tiers[idx] as never);
      }
    }
    expect(solidCensus(legacyGrid)).toEqual({ solid: 2, solidBytes: 524288 });
    const legacy: SeekData = { ...data, snapshots: [{ ...data.snapshots[0], grid: legacyGrid }] };
    const cache = createSeekCache(4);
    const returned = materializeGrid(legacy, prep, cache, 91);
    // Today the solid chunks ride into the cache and the return
    // value — value-exact either way (gridsEqual vs the pruned
    // shape and vs a fresh sim), and seeking on into the later
    // cut stays exact. If this pin goes RED because the cache
    // started pruning, that change owes the re-measurement the
    // M2 decision record names (a live caller + a legacy
    // snapshot source), not a silent flip.
    expect(solidCensus(cache.grids.get(91)!)).toEqual({ solid: 2, solidBytes: 524288 });
    expect(solidCensus(returned)).toEqual({ solid: 2, solidBytes: 524288 });
    expect(gridsEqual(returned, freshTo(prep, 91))).toBe(true);
    const end = seekToFromCheckpoint(legacy, prep, cache, total);
    expect(gridsEqual(end.grid, freshTo(prep, total))).toBe(true);
  }, 60000);

  test("container checkpoints cache zero solid bytes at default cadence", () => {
    const CONTAINER_JOB = "docs-v4/bench/runs/jobs/container/job.json";
    if (!existsSync(CONTAINER_JOB)) {
      console.warn("skipping container cache-census test: fixture not present");
      return;
    }
    const job = JSON.parse(readFileSync(CONTAINER_JOB, "utf8"));
    const prep = prepareSim(job);
    const { data } = buildSeekData(prep);
    // 243 s of cut at the 300 s checkpoint cadence: move 0 and
    // the final move only — the cache never even fills maxGrids 4
    // on this job.
    expect(data.checkpoints.map((c) => c.move)).toEqual([0, 293]);
    const cache = createSeekCache(4);
    const alloc: number[] = [];
    const bytes: number[] = [];
    for (const cp of data.checkpoints) {
      materializeGrid(data, prep, cache, cp.move);
      const cached = cache.grids.get(cp.move)!;
      expect(solidCensus(cached)).toEqual({ solid: 0, solidBytes: 0 });
      alloc.push(allocatedChunkCount(cached));
      bytes.push(allocatedPlanesBytes(cached));
    }
    expect(alloc).toEqual([0, 181]);
    expect(bytes).toEqual([0, 47448064]);
  }, 240000);
});
