// execution/sim_seek_snapshot_cache.test.ts — V4.20 seek fix round:
// the view's lazy/on-demand snapshot cache (§6.5). The verifier's
// §5 NOT READY blocks the merge on the view-path memory peak
// (1806 MB vs the 1.5 GB bar): the view loads all 10 Kookabus
// snapshots up front (294.5 MB retained) and every restore clones
// the grid's planes (~60 MB per restore of GC headroom). The fix
// is a bounded cache — load the nearest snapshot per seek, evict
// like the LRU — plus a restore that copies values into the
// grid's existing planes instead of cloning them. These tests pin
// the cache contract on the same synthetic long job as
// sim_seek.test.ts (4 slices at 30 s, snapshots at every slice
// with interval 1).
import { describe, test, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  prepareSim, simulateRangeIntervals, prepareSimGrid,
  type PreparedSim,
} from "./sim.ts";
import type { SimGrid } from "./sim_grid.ts";
import {
  buildSeekData, createSeekState, checkpointIndex, gridsEqual,
  writeGridSnapshotFile, loadGridSnapshots,
  createSnapshotCache, ensureSnapshotFor, seekToWithSnapshots,
  type SeekData,
} from "./sim_seek.ts";

/** Minimal v3 job builder (same shape as sim_seek.test.ts's
 * fakeJob): 20x20x10 stock, one plan "A". */
function fakeJob(ops: {
  tool_id: string; moves: { t: string; x: number; y: number; z: number; i?: number; j?: number; cw?: boolean }[];
}[], planTools: { id: string; kind: string; dia_mm: number; angle_deg?: number; corner_radius_mm?: number }[]) {
  return {
    parts: [{ z_top: 10 }],
    suggested_material: { x: 20, y: 20, thickness: 10 },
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

/** A serpentine pocket pass (one rung per `step` mm of y). */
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

/** Build the long job with a snapshot at every slice, write all
 * snapshot files into a temp dir, and drop them from memory —
 * the file-loaded shape the view starts from. The checkpoint
 * index is built BEFORE the drop (it lists the snapshot files,
 * so it must be taken while data.snapshots still holds them). */
async function fileLoadedData(): Promise<{ prep: PreparedSim; data: SeekData; dir: string; index: ReturnType<typeof checkpointIndex> }> {
  const prep = prepareSim(longJob());
  const { data } = buildSeekData(prep, { checkpointCutSeconds: 30, snapshotSliceInterval: 1 });
  expect(data.snapshots.map((s) => s.slice)).toEqual([0, 1, 2, 3]);
  const dir = mkdtempSync(join(tmpdir(), "seek-cache-"));
  for (const snap of data.snapshots) {
    await writeGridSnapshotFile(dir, snap, data.tierDigest);
  }
  const index = checkpointIndex(data);
  data.snapshots = [];
  return { prep, data, dir, index };
}

describe("snapshot cache for the view (lazy/on-demand)", () => {
  test("ensureSnapshotFor loads only the nearest snapshot and evicts past maxSnapshots", async () => {
    const { data, dir, index } = await fileLoadedData();
    const cache = createSnapshotCache(dir, index, 2);
    try {
      // Target at the end of slice 3: only slice 3 is loaded.
      const s3 = await ensureSnapshotFor(cache, data, data.slices[3].endMove);
      expect(s3?.slice).toBe(3);
      expect(data.snapshots.map((s) => s.slice)).toEqual([3]);
      // Target at the end of slice 1: slice 1 joins it — 2 retained.
      const s1 = await ensureSnapshotFor(cache, data, data.slices[1].endMove);
      expect(s1?.slice).toBe(1);
      expect(data.snapshots.map((s) => s.slice)).toEqual([1, 3]);
      // Re-ensuring slice 1 is a cache hit: no file read, recency refreshed.
      const s1b = await ensureSnapshotFor(cache, data, data.slices[1].endMove);
      expect(s1b?.slice).toBe(1);
      expect(data.snapshots.map((s) => s.slice)).toEqual([1, 3]);
      // Target at the end of slice 0: slice 0 loads and the
      // least-recently-used snapshot (slice 3) is evicted.
      const s0 = await ensureSnapshotFor(cache, data, data.slices[0].endMove);
      expect(s0?.slice).toBe(0);
      expect(data.snapshots.map((s) => s.slice)).toEqual([0, 1]);
      // And loading slice 2 evicts slice 1: slice 1's refreshed
      // use (3) is older than slice 0's use (4).
      const s2 = await ensureSnapshotFor(cache, data, data.slices[2].endMove);
      expect(s2?.slice).toBe(2);
      expect(data.snapshots.map((s) => s.slice)).toEqual([0, 2]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);

  test("ensureSnapshotFor returns null when no snapshot is at-or-before the target", async () => {
    const { data, dir, index } = await fileLoadedData();
    const cache = createSnapshotCache(dir, index, 2);
    try {
      // Mid-slice-0: the first snapshot sits at slice 0's END,
      // ahead of the target, so nothing is at-or-before it.
      const mid0 = Math.floor((data.slices[0].startMove + data.slices[0].endMove) / 2);
      expect(await ensureSnapshotFor(cache, data, mid0)).toBeNull();
      expect(data.snapshots).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);

  test("ensureSnapshotFor returns null for a missing file and keeps the cache intact", async () => {
    const { data, dir, index } = await fileLoadedData();
    const cache = createSnapshotCache(dir, index, 2);
    try {
      // Load slice 3 first so the cache holds something.
      expect((await ensureSnapshotFor(cache, data, data.slices[3].endMove))?.slice).toBe(3);
      // Delete the slice-1 file: its ensure fails validation and
      // returns null, and slice 3 stays cached.
      rmSync(join(dir, "sim", "snap-1.bin"), { force: true });
      expect(await ensureSnapshotFor(cache, data, data.slices[1].endMove)).toBeNull();
      expect(data.snapshots.map((s) => s.slice)).toEqual([3]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);

  test("seekToWithSnapshots seeks exactly while holding at most maxSnapshots", async () => {
    const { prep, data, dir, index } = await fileLoadedData();
    const cache = createSnapshotCache(dir, index, 2);
    try {
      const total = prep.flat.moves.length;
      const grid = seekGridFor(prep, data);
      const state = createSeekState();
      // Full jump: restores slice 3, applies nothing.
      const full = await seekToWithSnapshots(cache, data, prep, grid, state, total);
      expect(full.snapshotSlice).toBe(3);
      expect(full.appliedSlices).toBe(0);
      expect(gridsEqual(grid, freshTo(prep, total))).toBe(true);
      expect(data.snapshots.length).toBeLessThanOrEqual(2);
      // Back to the middle of slice 1: restores slice 0 (the
      // nearest at-or-before the target), applies slice 0, re-sims
      // within slice 1.
      const mid1 = Math.floor((data.slices[1].startMove + data.slices[1].endMove) / 2);
      const back = await seekToWithSnapshots(cache, data, prep, grid, state, mid1);
      expect(back.snapshotSlice).toBe(0);
      expect(gridsEqual(grid, freshTo(prep, mid1))).toBe(true);
      expect(data.snapshots.length).toBeLessThanOrEqual(2);
      // Forward to the end again: slice 3 is still cached, so no
      // file is read and the seek restores it.
      const again = await seekToWithSnapshots(cache, data, prep, grid, state, total);
      expect(again.snapshotSlice).toBe(3);
      expect(gridsEqual(grid, freshTo(prep, total))).toBe(true);
      expect(data.snapshots.length).toBeLessThanOrEqual(2);
      // Back to move 0: no snapshot is at-or-before it — the empty
      // grid wins, and the cache is untouched.
      const zero = await seekToWithSnapshots(cache, data, prep, grid, state, 0);
      expect(zero.snapshotSlice).toBe(-1);
      expect(gridsEqual(grid, freshTo(prep, 0))).toBe(true);
      expect(data.snapshots.length).toBeLessThanOrEqual(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);

  test("seekToWithSnapshots falls back to apply-from-0 when no snapshot file exists", async () => {
    const prep = prepareSim(longJob());
    const { data } = buildSeekData(prep, { checkpointCutSeconds: 30, snapshotSliceInterval: 1 });
    const dir = mkdtempSync(join(tmpdir(), "seek-cache-empty-"));
    try {
      // No snapshot files are written: every ensure returns null
      // and the seek applies the log from the initial stock.
      const index = checkpointIndex(data);
      data.snapshots = [];
      const cache = createSnapshotCache(dir, index, 2);
      const total = prep.flat.moves.length;
      const grid = seekGridFor(prep, data);
      const state = createSeekState();
      const rep = await seekToWithSnapshots(cache, data, prep, grid, state, total);
      expect(rep.snapshotSlice).toBe(-1);
      expect(rep.appliedSlices).toBe(data.slices.length);
      expect(gridsEqual(grid, freshTo(prep, total))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);

  // v426seekrep0 (seek §8 residual 1, cold-load): the preload seam.
  // No production path loads snapshots from disk at job-open today
  // (the view's snapshots are in memory from the sim; the CLI loads
  // the nearest before its one seek) — when a disk-backed view
  // lands, ensureSnapshotFor at job-open IS the preload: the
  // nearest snapshot is resident before the first seek, so the
  // first seek pays no file load. Pinned by deleting every
  // snapshot file after the preload: the first seek still restores
  // the preloaded snapshot exactly, inside the cache bound.
  test("preload at job-open: first seek restores the resident snapshot with no file load", async () => {
    const { prep, data, dir, index } = await fileLoadedData();
    const cache = createSnapshotCache(dir, index, 2);
    try {
      const total = prep.flat.moves.length;
      // Job-open: nothing resident until the preload call.
      expect(data.snapshots).toEqual([]);
      const preloaded = await ensureSnapshotFor(cache, data, total);
      expect(preloaded?.slice).toBe(3);
      expect(data.snapshots.map((s) => s.slice)).toEqual([3]);
      // The disk is gone before the first seek — a first seek that
      // still needed the file would fall back to apply-from-0
      // (snapshotSlice -1) instead of restoring slice 3.
      rmSync(join(dir, "sim"), { recursive: true, force: true });
      const grid = seekGridFor(prep, data);
      const state = createSeekState();
      const rep = await seekToWithSnapshots(cache, data, prep, grid, state, total);
      expect(rep.snapshotSlice).toBe(3);
      expect(rep.appliedSlices).toBe(0);
      expect(gridsEqual(grid, freshTo(prep, total))).toBe(true);
      expect(data.snapshots.length).toBeLessThanOrEqual(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);

  // v426seekrep0 (seek §8 residual 2, load-all peak): the peak is
  // the retained set, not the per-file load. loadGridSnapshots
  // retains every listed snapshot (the offline/test path — no
  // production caller); the bounded cache over the same index
  // retains at most maxSnapshots however many seeks it serves.
  test("load-all retains the whole listed set; the cache over the same index stays bounded", async () => {
    const { data, dir, index } = await fileLoadedData();
    try {
      const n = await loadGridSnapshots(dir, data, index);
      expect(n).toBe(4);
      expect(data.snapshots.map((s) => s.slice)).toEqual([0, 1, 2, 3]);
      // Same files, same index, through the cache: four ensures,
      // never more than the bound retained.
      data.snapshots = [];
      const cache = createSnapshotCache(dir, index, 2);
      for (const entry of index.snapshots ?? []) {
        await ensureSnapshotFor(cache, data, entry.move);
        expect(data.snapshots.length).toBeLessThanOrEqual(2);
      }
      expect(data.snapshots.map((s) => s.slice)).toEqual([2, 3]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);
});
