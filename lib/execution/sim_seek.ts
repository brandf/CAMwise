#!/usr/bin/env bun
// execution/sim_seek.ts — V4.20 Slice 6: the v2 delta log + seek
// (V4_SIM_SPEC.md §6). Rewritten from the v1 seek (V3.5): the
// format is v2 (16 B/entry with the endpoint index), the unit is
// the SLICE (~30 s of cut, §5.2 — the pre-pass's slices, not the
// v1 move-chunks), and the grid is the interval SimGrid (§3.1),
// not the DexelGrid heightfield.
//
// The sim records, per slice, the (column, endpoint) pairs it
// lowered and their heights BEFORE and AFTER the slice — an undo
// AND a redo log in one file. A (column, endpoint) lowered twice
// in one slice is recorded once, with its pre-slice value, so
// reverting the slice restores the grid to its pre-slice state
// exactly, however many times the column was lowered inside the
// slice. Heights are stored as exact Float32 values (no
// quantisation): a seeked grid is bit-identical to a fresh sim to
// the same move, which the tests assert. The entries are a SET
// per slice: the GPU records them tile-major, the CPU in sweep
// order — the order within a slice is not significant, and the
// tests compare sorted.
//
// Seeking (seekTo):
//   forward  = re-simulate to the end of the current slice, then
//              apply whole slices' NEW values, then re-simulate
//              within the target slice — at most ONE slice of
//              re-simulation, the rest is memory writes;
//   backward = revert whole slices' OLD values back to the slice
//              containing the target, then re-simulate forward
//              within that slice — again at most one slice.
// A slice is ~30 s of cut time, so the re-simulation bound is a
// fraction of a second on the CPU backend. Checkpoints are sparse
// (every 5 minutes of cut time): a checkpoint is a MOVE INDEX +
// its slice, not a stored grid — the grid at a checkpoint is
// materialised by applying the delta log from the initial stock,
// and materialised grids are cached with a bounded count (LRU)
// by the caller, never all at once. Full checkpoints alone were
// evaluated and rejected: a checkpoint every 30 s of a 215-minute
// job at 21.6 MB/grid is ~9.3 GB. Grid SNAPSHOTS (§6.5) are the
// middle ground that landed: one stored grid every 50 slices
// (~10 for Kookabus, ~200 MB on disk next to the 1,121 MB log)
// plus one at the final slice, so a far seek loads the nearest
// snapshot and applies at most 50 slices instead of the whole
// log. A snapshot is derived data — a missing, corrupt, or stale
// snapshot file falls back to the apply-from-0 path, which is
// always correct, just slower. The view holds snapshots through
// a bounded lazy cache (SnapshotCache — the nearest snapshot per
// seek, evicted LRU past maxSnapshots), never all at once:
// loading all 10 Kookabus snapshots up front costs 294.5 MB
// retained and peaked the fresh process at 1806 MB against the
// 1.5 GB bar. The restore copies the snapshot's values into the
// grid's existing planes instead of cloning them, so a repeat
// restore allocates nothing.
//
// The binary format (sim/delta.bin, see serializeSeekData): a
// header (magic + grid dims + pitch + slice/checkpoint intervals
// + counts + the tier digest + the per-chunk tier table), then one
// record per slice (move range, time range, entry count, then
// entries of u32 column + u32 endpoint + f32 old + f32 new),
// then the checkpoint list. The job.json `sim` section carries
// the checkpoint index (checkpointIndex): the file, the format,
// the intervals, the counts, the byte size, the move count and
// the tier digest (a staleness check — a log built for different
// toolpaths is refused, never silently applied), and the
// checkpoints themselves. The interval grid itself is derived
// data — recomputed from the toolpaths, never stored as source
// of truth; the delta log + checkpoints live under the job dir
// as sim/ cache and are rebuildable (`camwise sim --verify`
// rebuilds them).
//
// The v1 loader is DELETED (Slice 6): v1 logs are not carried
// forward — the format changed, and the v1 reader is dead code
// once v2 lands. A v1 file is refused with a clear "not
// supported — rebuild the log" error.
//
// No I/O, no DOM, no Node/Bun APIs in this module except the
// optional file helpers at the bottom (used by the CLI entry, not
// by the browser view — the view builds seek data in memory
// during Simulate and never reads the file).

import type { FileHandle } from "node:fs/promises";
import { prepareSim, simulateRangeIntervals } from "./sim.ts";
import type { PreparedSim } from "./sim.ts";
import {
  CHUNK_COLUMNS, CHUNK_COLS, MAX_INTERVALS, allocateChunk, allocatedChunkCount, allocatedPlanesBytes,
  cloneSimGrid, cloneSimGridForSnapshot, createSimGrid, initChunkPlanes, isSolidChunk, readChunkIntervals, tierDepth, tierPlanes, tierSummary,
} from "./sim_grid.ts";
import type { ChunkPlanes, ChunkTier, SimGrid } from "./sim_grid.ts";
import { runPrepass, SLICE_CUT_SECONDS } from "./sim_prepass.ts";
import type { PrepassResult } from "./sim_prepass.ts";
import {
  createCpuSliceEngine, createSliceManager, stepSlice,
  emptyPackedEntries,
} from "./sim_slices.ts";
import type { PackedDeltaEntries, SliceManager } from "./sim_slices.ts";
import { isReentrant, throwIfCancelled } from "../model/index.ts";

/** Sparse checkpoint interval (seconds of cut time). */
export const CHECKPOINT_CUT_SECONDS = 300;
/** The delta-log format version (job.json + the binary header). */
export const DELTA_FORMAT_VERSION = 2;
/** 8-byte magic at the start of sim/delta.bin. */
export const DELTA_MAGIC = "MLDXFDL2";
/** Job-relative path of the delta log under a job dir. */
export const DELTA_FILE = "sim/delta.bin";

/** One slice's delta entries (§6.3): the (column, endpoint)
 * pairs the slice lowered, with their pre- and post-slice
 * values. Endpoint = 2×interval + (0 lo, 1 hi); Tier 0 entries
 * carry endpoint 1 (hi0 — lo0 is pinned at 0). Packed SoA
 * (16 B/entry) — the retained log for Kookabus is 27.7M
 * entries: packed 443 MB, as JS objects ~6 GB. */
export type SeekSlice = {
  /** First move of the slice (inclusive, index into flat.moves). */
  startMove: number;
  /** Last move of the slice (exclusive). */
  endMove: number;
  /** Cut time at the slice start (seconds, from timeAtMoveStart). */
  startTimeS: number;
  /** Cut time at the slice end (seconds). */
  endTimeS: number;
  /** The slice's delta entries (a set — order within the slice
   * is not significant). */
  entries: PackedDeltaEntries;
};

export type CheckpointEntry = {
  /** Move index the checkpoint sits at (moves [0, move) applied). */
  move: number;
  /** Cut time at the checkpoint (seconds). */
  time_s: number;
  /** Index of the slice ENDING at this move (-1 for move 0: no
   * slice applied yet — the grid is the initial stock). */
  slice: number;
};

/** Grid snapshots (§6.5): a stored grid at a slice boundary, so
 * a far seek loads the nearest snapshot and applies at most
 * SNAPSHOT_SLICE_INTERVAL slices instead of the whole log. The
 * grid is a clone at snapshot-time tiers; restoring it promotes
 * each chunk to the log's FINAL tier table (promoteChunk —
 * value-preserving, extra slots start empty) and copies the
 * snapshot planes in. Unallocated chunks stay unallocated (solid
 * stock), and solid-stock chunks are pruned at capture
 * (cloneSimGridForSnapshot, v426snapprune — a chunk no cut has
 * reached yet retains no planes). A snapshot is derived data,
 * not serialised into delta.bin — it lives in its own file
 * (sim/snap-<slice>.bin)
 * and is listed in the checkpoint index, or held in memory in
 * SeekData.snapshots for the view's in-memory build. */
export const SNAPSHOT_SLICE_INTERVAL = 50;
/** Snapshot file name inside the job dir's `sim/` directory. */
export const SNAPSHOT_FILE_PREFIX = "snap-";
export const SNAPSHOT_MAGIC = "MLDXFSN1";
/** Current snapshot format (v2, v424snapparse): chunk headers are
 * 8 bytes (u32 chunkIndex + u8 tier + 3 zero pad bytes) so every
 * plane starts 4-aligned and the parser can view the planes
 * directly out of the file buffer instead of copying them. v1
 * files (5-byte chunk headers, planes mostly misaligned) are
 * still READ by parseGridSnapshot via the copy path — the writer
 * only ever writes v2. */
export const SNAPSHOT_FORMAT_VERSION = 2;
/** Bytes per chunk header in the v2 format (v1 used 5). */
export const SNAPSHOT_CHUNK_HEADER_BYTES = 8;

export type GridSnapshot = {
  /** Slice index the snapshot sits after (the grid holds slices
   * [0, slice]). */
  slice: number;
  /** Moves applied (slices[slice].endMove). */
  move: number;
  /** Cut time at the snapshot (seconds). */
  time_s: number;
  /** The grid at that boundary, at snapshot-time tiers. */
  grid: SimGrid;
};

/** One snapshot's entry in the checkpoint index (job.json
 * `sim.checkpoints.snapshots`): which snapshot files exist, so
 * a loader knows what to load without scanning the directory. */
export type SnapshotIndexEntry = {
  slice: number;
  move: number;
  file: string;
  bytes: number;
};

export function snapshotFileName(slice: number): string {
  return `${SNAPSHOT_FILE_PREFIX}${slice}.bin`;
}

/** Serialised size of a snapshot's grid (the header + the
 * allocated chunks' planes) — the accounting for the index and
 * for the §6.5 size claim. */
export function snapshotBytes(grid: SimGrid): number {
  return 64 + allocatedChunkCount(grid) * SNAPSHOT_CHUNK_HEADER_BYTES + allocatedPlanesBytes(grid);
}

export type SeekData = {
  format: 2;
  nx: number;
  ny: number;
  pitchMm: number;
  topMm: number;
  x0: number;
  y0: number;
  sliceCutSeconds: number;
  checkpointCutSeconds: number;
  /** Total moves the log covers. */
  moves: number;
  /** Total cut time (seconds). */
  totalSeconds: number;
  slices: SeekSlice[];
  checkpoints: CheckpointEntry[];
  /** The log's identity (§6.4): FNV-1a 64-bit over the tool
   * table + the operations + every move's content
   * (tierDigestFor). A log whose digest differs from the job's
   * was built for different toolpaths — including a same-count
   * hand edit or a cache copied from another job. */
  tierDigest: string;
  /** The final tier per chunk (§6.4), row-major chunk order
   * (cy * chunksX + cx) — the seek grid is built at these tiers,
   * so a chunk is always allocated at its final tier and extra
   * slots start empty, value-preserving. */
  tierTable: Uint8Array;
  /** Serialized size in bytes (serializeSeekData length). */
  bytes: number;
  /** Grid snapshots (§6.5), in slice order — held in memory for
   * the view's in-memory build (and for the streaming build
   * until each snapshot is written out). NOT serialised into
   * delta.bin: snapshots live in their own files and are listed
   * in the checkpoint index. Empty for a log loaded from a file
   * until the caller loads the snapshot files (loadGridSnapshotFile)
   * or rebuilds them offline (buildGridSnapshots). The view loads
   * them through the bounded lazy cache (SnapshotCache) instead
   * of all at once — see ensureSnapshotFor. */
  snapshots: GridSnapshot[];
};

/** The job.json `sim.checkpoints` object for a built log: the
 * index into the delta log (V3_SCOPE.md §5.5). `moves` and
 * `tier_digest` are the staleness checks — a log whose move
 * count or digest differs from the job's current toolpaths was
 * built for different toolpaths and is refused, never applied. */
export type CheckpointIndex = {
  file: string;
  format: number;
  slice_cut_seconds: number;
  checkpoint_cut_seconds: number;
  slices: number;
  bytes: number;
  moves: number;
  tier_digest: string;
  final_tiers: Record<string, number>;
  checkpoints: CheckpointEntry[];
  /** Grid snapshots (§6.5) written next to the log — empty only
   * when the build captured none (e.g. a log loaded from a file
   * before its snapshots were written); both builders capture
   * them (the CPU build in-build, the GPU build in-build on the
   * progressive path or via the offline rebuild in
   * buildSeekDataFromManager). */
  snapshots: SnapshotIndexEntry[];
};

// ---------------------------------------------------------------- digest

/** The log's identity (§6.4): FNV-1a 64-bit over everything the
 * sim's result depends on in the toolpaths — the tool table
 * (tools sorted by id; each contributes its id + kind + diameter
 * + angle + corner radius + neck/head radii + head bottom/top +
 * radius + the re-entrant flag), the clearance height, each
 * operation (tool, side, feed, move range), and every move's
 * content (type, operation, end point, arc centre + direction,
 * duration — a move's start is the previous move's end, and its
 * length/sweep/radius derive from those, so they need no
 * separate term; the plunge feed enters through duration).
 * Move content is the v426seekfresh term: without it a delta log
 * staled off the regen path — hand-edited toolpaths, a copied
 * job dir, toolpaths replaced at the same move count — loaded
 * silently and applied checkpoints built for different moves
 * (measured on machined: one feed move shifted 3 mm at the same
 * 433 moves reported the old stock, 258.5 mm3 off, ok:true).
 * The digest is stamped into the cache at build time (delta
 * header, snapshot headers, checkpoint index, .cwsim header) and
 * recomputed from the current toolpaths at load, so a cache
 * copied from another job is refused even when the job's own
 * sim stamp matches its toolpaths. A pre-fix cache carries the
 * old digest and mismatches — refused and rebuilt, which is the
 * missing-fingerprint shape: no format change, absence/oldness
 * is never applied. Deterministic: same job + same config
 * snapshot -> same digest. Returned as a 16-hex-digit string.
 * Memoized per PreparedSim (a prep is immutable by construction
 * — prepareSim builds it once): playback asks per seek
 * (partialSeekData), and the move walk is O(moves). */
const tierDigestCache = new WeakMap<PreparedSim, string>();

export function tierDigestFor(prep: PreparedSim): string {
  const cached = tierDigestCache.get(prep);
  if (cached !== undefined) return cached;
  let h = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  const mix = (s: string): void => {
    for (let i = 0; i < s.length; i++) {
      h = ((h ^ BigInt(s.charCodeAt(i))) * prime) & mask;
    }
  };
  // Word-wise FNV-1a for the numeric move content: one step per
  // value (a float mixes as its whole 64-bit pattern) instead of
  // eight byte steps. Kookabus is 70,767 moves — the walk
  // measures ~0.15 s once per prep, memoized after that.
  const mixWord = (w: number): void => {
    h = ((h ^ BigInt(w >>> 0)) * prime) & mask;
  };
  const f64 = new DataView(new ArrayBuffer(8));
  const mixFloat = (v: number): void => {
    f64.setFloat64(0, v, true);
    h = ((h ^ f64.getBigUint64(0, true)) * prime) & mask;
  };
  const ids = [...prep.tools.keys()].sort();
  for (const id of ids) {
    const t = prep.tools.get(id)!;
    mix(
      `tool|${id}|${t.kind}|${t.diameterMm}|${t.angleDeg ?? ""}|${t.cornerRadiusMm ?? ""}|` +
      `${t.neckRadiusMm ?? ""}|${t.headRadiusMm ?? ""}|${t.headBottomMm ?? ""}|${t.headTopMm ?? ""}|` +
      `${t.radiusMm}|${isReentrant(t) ? 1 : 0}\n`,
    );
  }
  const twoSided = prep.flat.operations.some((op) => op.side === "bottom");
  mix(`two-sided|${twoSided ? 1 : 0}\n`);
  mix(`moves|${prep.flat.moves.length}\n`);
  mixFloat(prep.flat.clearanceZ);
  for (const op of prep.flat.operations) {
    mix(`op|${op.toolId}|${op.side}\n`);
    mixFloat(op.feedMmS);
    mixWord(op.startMove);
    mixWord(op.endMove);
  }
  for (const m of prep.flat.moves) {
    mixWord(m.t === "rapid" ? 0 : m.t === "feed" ? 1 : 2);
    mixWord(m.opIndex);
    mixFloat(m.end.x);
    mixFloat(m.end.y);
    mixFloat(m.end.z);
    if (m.center) {
      mixFloat(m.center.x);
      mixFloat(m.center.y);
      mixWord(m.cw ? 1 : 0);
    } else {
      // Sentinels in place of the centre + direction words, so a
      // line and an arc to the same end point never share a
      // digest stream (the move-type word already separates
      // them; this keeps the stream shape explicit).
      mixWord(0xffffffff);
      mixWord(0xffffffff);
      mixWord(2);
    }
    mixFloat(m.durationS);
  }
  const digest = h.toString(16).padStart(16, "0");
  tierDigestCache.set(prep, digest);
  return digest;
}

/** The per-chunk tier summary (§7.4) from a tier table:
 * `{ "0": 130, "1": 10, "2": 4 }` — unallocated chunks count as
 * tier 0 (they read as solid stock). */
export function tierSummaryFromTable(table: Uint8Array): Record<string, number> {
  const out: Record<string, number> = {};
  for (let k = 0; k < table.length; k++) {
    const t = String(table[k]);
    out[t] = (out[t] ?? 0) + 1;
  }
  return out;
}

// ---------------------------------------------------------------- build

export type BuildSeekStats = {
  movesSimulated: number;
  loweredWrites: number;
  slices: number;
  entries: number;
  checkpoints: number;
  bytes: number;
  buildMs: number;
};

/** Sparse checkpoints from a slice list (shared by the CPU
 * builder and the GPU path — buildSeekDataFromManager): the
 * first slice end at or past each multiple of the checkpoint
 * interval (the slice end is the checkpoint — a checkpoint
 * always sits on a slice boundary, so the grid there is exactly
 * the applied slices). One checkpoint per slice end: a slice
 * spanning two interval multiples still checkpoints once (the
 * grid there is the same for both multiples), so the interval
 * clock advances past every multiple this slice end covers —
 * otherwise two checkpoints would sit at the same move and the
 * index's strictly-increasing move order would break. The list
 * always starts at move 0 / slice -1 (the initial stock) and
 * ends at the final move. */
export function buildCheckpoints(
  slices: { endMove: number; endTimeS: number }[],
  checkpointCutSeconds: number,
  totalSeconds: number,
  moves: number,
): CheckpointEntry[] {
  const checkpoints: CheckpointEntry[] = [{ move: 0, time_s: 0, slice: -1 }];
  let nextCheckpointAt = checkpointCutSeconds;
  for (let i = 0; i < slices.length; i++) {
    const s = slices[i];
    if (s.endTimeS >= nextCheckpointAt - 1e-9 && nextCheckpointAt < totalSeconds) {
      checkpoints.push({ move: s.endMove, time_s: s.endTimeS, slice: i });
      do {
        nextCheckpointAt += checkpointCutSeconds;
      } while (nextCheckpointAt <= s.endTimeS + 1e-9);
    }
  }
  const last = checkpoints[checkpoints.length - 1];
  if (last.move !== moves) {
    checkpoints.push({
      move: moves, time_s: totalSeconds, slice: slices.length - 1,
    });
  }
  return checkpoints;
}

/** Build the delta log for a prepared sim: run the sim slice by
 * slice through the CPU slice engine (§10 oracle), collecting
 * each slice's delta entries from the manager. The returned grid
 * IS the pre-pass grid (fully simmed); the slices describe how
 * to reach any earlier state from it (or any later state from
 * the initial grid). Deterministic: same job + same config
 * snapshot -> same slices, same bytes.
 * `checkpointCutSeconds` is overridable for tests; the default
 * is the module constant. The slice duration is the pre-pass's
 * (SLICE_CUT_SECONDS, 30 s) — not overridable: the slices ARE
 * the pre-pass's slices.
 *
 * The build is a steppable state machine (createSeekBuilder /
 * stepSeekBuilder) so the browser view can yield between slices
 * and keep the page responsive on big jobs; buildSeekData is the
 * synchronous driver, buildSeekDataAsync the yielding one. */
export type SeekBuilder = {
  prep: PreparedSim;
  prepass: PrepassResult;
  manager: SliceManager;
  slices: SeekSlice[];
  checkpoints: CheckpointEntry[];
  /** Grid snapshots (§6.5) captured during the build, in slice
   * order — every snapshotSliceInterval slices plus the final
   * slice. The streaming build writes each one out and drops it
   * (buildSeekDataToFile); the in-memory build keeps them in the
   * returned SeekData. */
  snapshots: GridSnapshot[];
  /** When set, each captured snapshot is handed to the callback
   * instead of being retained (the envelope streams them to
   * temp files and renames on a pass — retaining all snapshots
   * cost 294 MB on Kookabus through the whole verify). */
  onSnapshot?: (snap: GridSnapshot) => void;
  snapshotSliceInterval: number;
  nextCheckpointAt: number;
  move: number;
  loweredWrites: number;
  entries: number;
  t0: number;
  checkpointCutSeconds: number;
  /** Cancellation for the server's in-process runs (V4.10 slice
   * C): checked by stepSeekBuilder between slices. Absent on the
   * CLI / browser paths. */
  signal?: AbortSignal | null;
};

export function createSeekBuilder(
  prep: PreparedSim,
  opts: { checkpointCutSeconds?: number; signal?: AbortSignal | null; snapshotSliceInterval?: number; onSnapshot?: (snap: GridSnapshot) => void } = {},
): SeekBuilder {
  const checkpointCutSeconds = opts.checkpointCutSeconds ?? CHECKPOINT_CUT_SECONDS;
  if (!(checkpointCutSeconds > 0)) {
    throw new Error("checkpoint interval must be positive seconds");
  }
  const snapshotSliceInterval = opts.snapshotSliceInterval ?? SNAPSHOT_SLICE_INTERVAL;
  if (!(snapshotSliceInterval >= 1) || !Number.isInteger(snapshotSliceInterval)) {
    throw new Error("snapshot slice interval must be a positive integer");
  }
  // CPU engine only: the GPU segment bins/buffer are never read
  // on this path, so the prepass does not build or retain them.
  const prepass = runPrepass(prep, { segmentBins: false });
  const manager = createSliceManager(prep, prepass, createCpuSliceEngine());
  return {
    prep,
    prepass,
    manager,
    slices: [],
    checkpoints: [{ move: 0, time_s: 0, slice: -1 }],
    snapshots: [],
    onSnapshot: opts.onSnapshot,
    snapshotSliceInterval,
    nextCheckpointAt: checkpointCutSeconds,
    move: 0,
    loweredWrites: 0,
    entries: 0,
    t0: performance.now(),
    checkpointCutSeconds,
    signal: opts.signal ?? null,
  };
}

/** Build one slice. Returns true when the build is finished (all
 * slices simmed) — the caller then reads the result with
 * finishSeekBuilder. */
export function stepSeekBuilder(b: SeekBuilder): boolean {
  throwIfCancelled(b.signal);
  const { prepass, manager } = b;
  const totalMoves = b.prep.flat.moves.length;
  const totalSeconds = b.prep.flat.totalSeconds;
  if (manager.nextSlice >= prepass.slices.length) return true;
  const slice = prepass.slices[manager.nextSlice];
  const outcome = stepSlice(manager);
  if (!outcome) return true;
  const entries = manager.deltaEntries[slice.index] ?? emptyPackedEntries();
  // loweredWrites counts the distinct (column, endpoint) writes
  // (the entries) in v2 — the per-segment write count is an
  // oracle-internal stat the slice engine does not surface.
  b.loweredWrites += entries.cols.length;
  b.entries += entries.cols.length;
  b.slices.push({
    startMove: slice.startMove, endMove: slice.endMove,
    startTimeS: slice.startTimeS, endTimeS: slice.endTimeS,
    entries,
  });
  // Sparse checkpoints: the first slice end at or past each
  // multiple of the checkpoint interval (see buildCheckpoints
  // for the one-per-slice-end rule).
  if (slice.endTimeS >= b.nextCheckpointAt - 1e-9 && b.nextCheckpointAt < totalSeconds) {
    b.checkpoints.push({ move: slice.endMove, time_s: slice.endTimeS, slice: slice.index });
    do {
      b.nextCheckpointAt += b.checkpointCutSeconds;
    } while (b.nextCheckpointAt <= slice.endTimeS + 1e-9);
  }
  b.move = slice.endMove;
  // Grid snapshots (§6.5): capture the manager's grid at every
  // snapshotSliceInterval-th slice boundary, plus the final slice
  // (a full jump to `moves` is then a pure load). The clone is
  // the whole grid at snapshot-time tiers, solid-stock chunks
  // pruned (cloneSimGridForSnapshot — the prepass seeds chunks no
  // cut has reached yet) — so the streaming build writes each
  // one out and drops it (buildSeekDataToFile) rather than
  // retaining it.
  if ((slice.index + 1) % b.snapshotSliceInterval === 0 || b.move >= totalMoves) {
    const snap = {
      slice: slice.index, move: b.move, time_s: slice.endTimeS,
      grid: cloneSimGridForSnapshot(manager.grid),
    };
    if (b.onSnapshot) b.onSnapshot(snap);
    else b.snapshots.push(snap);
  }
  if (b.move >= totalMoves) {
    const last = b.checkpoints[b.checkpoints.length - 1];
    if (last.move !== totalMoves) {
      b.checkpoints.push({
        move: totalMoves, time_s: totalSeconds, slice: prepass.slices.length - 1,
      });
    }
    return true;
  }
  return false;
}

/** Read the finished result out of a builder (after
 * stepSeekBuilder returns true). */
export function finishSeekBuilder(b: SeekBuilder): { data: SeekData; stats: BuildSeekStats } {
  const { prep, manager } = b;
  // The header describes the grid the sim ran on — the manager's
  // (prepass) grid, not prep.grid (the stock grid): the prepass
  // grid can be bigger (Kookabus: prepass 4800×6400 vs stock
  // 4800×1600), the entries reference its columns, and the tier
  // table is its tiers — headerBytes(nx, ny) must equal
  // tierTable.length or the log is unreadable (a parser reads
  // the tier table by tierTableBytes and misaligns the slices).
  const g = manager.grid;
  const data: SeekData = {
    format: 2,
    nx: g.nx, ny: g.ny, pitchMm: g.pitchMm, topMm: g.topMm,
    x0: g.x0, y0: g.y0,
    sliceCutSeconds: SLICE_CUT_SECONDS,
    checkpointCutSeconds: b.checkpointCutSeconds,
    moves: prep.flat.moves.length,
    totalSeconds: prep.flat.totalSeconds,
    slices: b.slices,
    checkpoints: b.checkpoints,
    tierDigest: tierDigestFor(prep),
    tierTable: new Uint8Array(manager.grid.tiers),
    bytes: 0,
    snapshots: b.snapshots,
  };
  data.bytes = serializedSize(data);
  const stats: BuildSeekStats = {
    movesSimulated: data.moves,
    loweredWrites: b.loweredWrites,
    slices: b.slices.length,
    entries: b.entries,
    checkpoints: b.checkpoints.length,
    bytes: data.bytes,
    buildMs: performance.now() - b.t0,
  };
  return { data, stats };
}

export function buildSeekData(
  prep: PreparedSim,
  opts: { checkpointCutSeconds?: number; signal?: AbortSignal | null; snapshotSliceInterval?: number; onSnapshot?: (snap: GridSnapshot) => void } = {},
): { data: SeekData; stats: BuildSeekStats } {
  const b = createSeekBuilder(prep, opts);
  while (!stepSeekBuilder(b)) {
    // Synchronous: the whole build runs in one call (the CLI path).
  }
  return finishSeekBuilder(b);
}

/** The yielding build (the browser view): one slice per macrotask,
 * so the page stays responsive on big jobs. `onChunk(done, total)`
 * is called after each slice for progress. */
export async function buildSeekDataAsync(
  prep: PreparedSim,
  opts: { checkpointCutSeconds?: number; signal?: AbortSignal | null; snapshotSliceInterval?: number } = {},
  onChunk?: (doneMoves: number, totalMoves: number) => void,
): Promise<{ data: SeekData; stats: BuildSeekStats }> {
  const b = createSeekBuilder(prep, opts);
  for (;;) {
    const finished = stepSeekBuilder(b);
    if (onChunk) onChunk(b.move, b.prep.flat.moves.length);
    if (finished) break;
    await new Promise((r) => setTimeout(r, 0));
  }
  return finishSeekBuilder(b);
}

/** The captured snapshots covering the finished log's snapshot
 * cadence (every SNAPSHOT_SLICE_INTERVAL-th slice boundary plus
 * the final slice — buildGridSnapshots' set), or null when the
 * captures do not cover it cleanly. The progressive GPU session
 * captures during the run at its own interval (v426gpucapture);
 * a denser capture's extra snapshots are dropped here so the
 * finished set stays the canonical cadence set, and a capture
 * that misses a cadence slice, duplicates one (the
 * trailing-empty-slice shape), or disagrees with the log on
 * slice move/time, grid header, or chunk tiers is refused —
 * the caller rebuilds offline instead of guessing. Captured
 * grids allocate every prepass-seeded chunk where the rebuild
 * allocates only entry-touched ones (the CPU builder's snapshot
 * shape): same endpoints (gridsEqual, pinned in
 * sim_playback_gpu.test.ts), larger serialised snapshot. */
function capturedSnapshotsForCadence(
  data: SeekData,
  captured: GridSnapshot[],
): GridSnapshot[] | null {
  const bySlice = new Map<number, GridSnapshot>();
  for (const snap of captured) {
    if (bySlice.has(snap.slice)) {
      // A duplicate capture of a cadence slice is ambiguous;
      // a duplicate elsewhere is dropped with the extras.
      const i = snap.slice;
      if ((i + 1) % SNAPSHOT_SLICE_INTERVAL === 0 || i === data.slices.length - 1) {
        return null;
      }
      continue;
    }
    bySlice.set(snap.slice, snap);
  }
  const reused: GridSnapshot[] = [];
  for (let i = 0; i < data.slices.length; i++) {
    if ((i + 1) % SNAPSHOT_SLICE_INTERVAL !== 0 && i !== data.slices.length - 1) continue;
    const snap = bySlice.get(i);
    if (!snap) return null;
    if (snap.move !== data.slices[i].endMove || snap.time_s !== data.slices[i].endTimeS) {
      return null;
    }
    const g = snap.grid;
    if (g.nx !== data.nx || g.ny !== data.ny
      || !headerScalarClose(g.pitchMm, data.pitchMm) || !headerScalarClose(g.topMm, data.topMm)
      || !headerScalarClose(g.x0, data.x0) || !headerScalarClose(g.y0, data.y0)
      || g.chunks.length !== data.tierTable.length
      || g.tiers.length !== data.tierTable.length) {
      return null;
    }
    for (let idx = 0; idx < g.chunks.length; idx++) {
      const chunk = g.chunks[idx];
      if (!chunk) continue;
      // Restore promotes a snapshot chunk to the final tier and
      // refuses one above it — reuse only what restore accepts.
      if (chunk.tier > data.tierTable[idx]
        || chunk.planes.length !== tierPlanes(chunk.tier)) {
        return null;
      }
    }
    reused.push(snap);
  }
  return reused;
}

/** Build seek data from a FINISHED slice manager (the GPU path —
 * simulateGpu): the slices come from the pre-pass + the
 * manager's per-slice delta entries (gathered on the device,
 * §6.2), the checkpoints from buildCheckpoints, the tier table
 * from the manager's grid (the final tiers after bail upgrades).
 * Snapshots (§6.5): when the caller captured them during the run
 * (opts.snapshots — the progressive session, v426gpucapture) and
 * they cover the finished cadence cleanly
 * (capturedSnapshotsForCadence), the captured objects are reused
 * as-is — finish holds one snapshot set, not captured + rebuilt.
 * Otherwise the manager is already finished, so no intermediate
 * grids exist to snapshot — the snapshots are built offline from
 * the log instead (buildGridSnapshots, the §6.5 follow-up #3: the
 * log's own entries are the GPU's post-slice values, so applying
 * them reproduces the GPU grid exactly at every slice boundary).
 * That rebuild costs one apply-from-0 pass over the log
 * (measured: 210 ms on the container job vs a 20.6 s GPU sim,
 * ~1%) and runs here, inside the builder, so every GPU-built
 * log carries snapshots by construction — a seek against it
 * takes the fast snapshot path. Throws when the manager has not
 * finished all slices. */
export function buildSeekDataFromManager(
  prep: PreparedSim,
  prepass: PrepassResult,
  manager: SliceManager,
  opts: { checkpointCutSeconds?: number; snapshots?: GridSnapshot[] } = {},
): SeekData {
  if (manager.nextSlice < prepass.slices.length) {
    throw new Error(
      `buildSeekDataFromManager: the manager has run ${manager.nextSlice} of ${prepass.slices.length} slices — finish the run first`,
    );
  }
  const checkpointCutSeconds = opts.checkpointCutSeconds ?? CHECKPOINT_CUT_SECONDS;
  const slices: SeekSlice[] = prepass.slices.map((s, i) => ({
    startMove: s.startMove, endMove: s.endMove,
    startTimeS: s.startTimeS, endTimeS: s.endTimeS,
    entries: manager.deltaEntries[i] ?? emptyPackedEntries(),
  }));
  // The header describes the manager's (prepass) grid — see
  // finishSeekBuilder (the entries reference its columns and
  // the tier table is its tiers).
  const g = manager.grid;
  const data: SeekData = {
    format: 2,
    nx: g.nx, ny: g.ny, pitchMm: g.pitchMm, topMm: g.topMm,
    x0: g.x0, y0: g.y0,
    sliceCutSeconds: SLICE_CUT_SECONDS,
    checkpointCutSeconds,
    moves: prep.flat.moves.length,
    totalSeconds: prep.flat.totalSeconds,
    slices,
    checkpoints: buildCheckpoints(slices, checkpointCutSeconds, prep.flat.totalSeconds, prep.flat.moves.length),
    tierDigest: tierDigestFor(prep),
    tierTable: new Uint8Array(manager.grid.tiers),
    bytes: 0,
    snapshots: [],
  };
  data.bytes = serializedSize(data);
  // Snapshots (§6.5): reuse the caller's in-run captures when
  // they cover the finished cadence cleanly; otherwise rebuild
  // offline from the log's own entries (buildGridSnapshots).
  const reused = opts.snapshots
    ? capturedSnapshotsForCadence(data, opts.snapshots)
    : null;
  if (reused) {
    data.snapshots = reused;
  } else {
    buildGridSnapshots(data, prep);
  }
  return data;
}

/** The checkpoint index for job.json's `sim.checkpoints`. */
export function checkpointIndex(data: SeekData): CheckpointIndex {
  return {
    file: DELTA_FILE,
    format: DELTA_FORMAT_VERSION,
    slice_cut_seconds: data.sliceCutSeconds,
    checkpoint_cut_seconds: data.checkpointCutSeconds,
    slices: data.slices.length,
    bytes: data.bytes,
    moves: data.moves,
    tier_digest: data.tierDigest,
    final_tiers: tierSummaryFromTable(data.tierTable),
    checkpoints: data.checkpoints.map((c) => ({ ...c })),
    snapshots: data.snapshots.map((s) => ({
      slice: s.slice, move: s.move, file: snapshotFileName(s.slice), bytes: snapshotBytes(s.grid),
    })),
  };
}

// ---------------------------------------------------------------- grid snapshots (§6.5)
//
// The snapshot file (sim/snap-<slice>.bin, little-endian):
//   0   8  magic "MLDXFSN1"
//   8   4  u32 format (= 1)
//   12  4  u32 slice
//   16  4  u32 move
//   20  4  f32 time_s
//   24  4  u32 nx
//   28  4  u32 ny
//   32  4  f32 pitchMm
//   36  4  f32 topMm
//   40  4  f32 x0
//   44  4  f32 y0
//   48  8  u64 tierDigest
//   56  4  u32 chunkCount
//   60  per allocated chunk: u32 chunkIndex, u8 tier, 3 zero pad
//       bytes, then the chunk's planes as raw f32 (tier 0: 1 plane;
//       tier N ≥ 1: 2 × tierDepth(N) planes, 65,536 columns each).
//       The 8-byte chunk header (v2, v424snapparse) keeps every
//       plane 4-aligned, so parseGridSnapshot views the planes
//       directly out of the file buffer. v1 files used a 5-byte
//       chunk header (u32 + u8, no padding) — most planes were
//       misaligned, so the parser had to copy each plane (§7
//       ruling, re-checked first-hand in v424snapparse: 69 of 92
//       planes in snap-49.bin are misaligned and a Float32Array
//       view at each throws). v1 files are still READ via the
//       copy path; only v2 is written.
// A snapshot is derived data: the loader validates it against
// the log (dims, pitch, digest, slice, move) and returns null
// on ANY failure — a missing, corrupt, or stale snapshot falls
// back to the apply-from-0 path, which is always correct.

export const SNAPSHOT_HEADER_BYTES = 64;

/** Serialise a snapshot (the grid's planes as raw f32). The
 * tier digest comes from the log — the snapshot file carries it
 * so the loader can refuse a snapshot from different toolpaths. */
export function serializeGridSnapshot(snap: GridSnapshot, tierDigest: string): Uint8Array {
  const g = snap.grid;
  const out = new Uint8Array(snapshotBytes(g));
  const dv = new DataView(out.buffer);
  const enc = new TextEncoder();
  out.set(enc.encode(SNAPSHOT_MAGIC), 0);
  dv.setUint32(8, SNAPSHOT_FORMAT_VERSION, true);
  dv.setUint32(12, snap.slice, true);
  dv.setUint32(16, snap.move, true);
  dv.setFloat32(20, snap.time_s, true);
  dv.setUint32(24, g.nx, true);
  dv.setUint32(28, g.ny, true);
  dv.setFloat32(32, g.pitchMm, true);
  dv.setFloat32(36, g.topMm, true);
  dv.setFloat32(40, g.x0, true);
  dv.setFloat32(44, g.y0, true);
  dv.setBigUint64(48, BigInt(`0x${tierDigest}`), true);
  const chunks: { idx: number; planes: Float32Array[]; tier: number }[] = [];
  for (let idx = 0; idx < g.chunks.length; idx++) {
    const c = g.chunks[idx];
    if (c) chunks.push({ idx, planes: c.planes, tier: c.tier });
  }
  dv.setUint32(56, chunks.length, true);
  let off = SNAPSHOT_HEADER_BYTES;
  for (const c of chunks) {
    dv.setUint32(off, c.idx, true);
    out[off + 4] = c.tier;
    out[off + 5] = 0;
    out[off + 6] = 0;
    out[off + 7] = 0;
    off += SNAPSHOT_CHUNK_HEADER_BYTES;
    for (const p of c.planes) {
      out.set(new Uint8Array(p.buffer, p.byteOffset, p.byteLength), off);
      off += p.byteLength;
    }
  }
  if (off !== out.length) {
    throw new Error(`serializeGridSnapshot: wrote ${off} bytes, expected ${out.length}`);
  }
  return out;
}

/** Serialize a snapshot incrementally to a sink — the same
 * bytes as serializeGridSnapshot, without a whole-snapshot
 * copy of the planes. */
export function serializeGridSnapshotTo(
  write: (buf: Uint8Array) => void,
  snap: GridSnapshot,
  tierDigest: string,
): void {
  const g = snap.grid;
  const chunks: { idx: number; planes: Float32Array[]; tier: number }[] = [];
  for (let idx = 0; idx < g.chunks.length; idx++) {
    const c = g.chunks[idx];
    if (c) chunks.push({ idx, planes: c.planes, tier: c.tier });
  }
  const head = new Uint8Array(SNAPSHOT_HEADER_BYTES);
  const dv = new DataView(head.buffer);
  head.set(new TextEncoder().encode(SNAPSHOT_MAGIC), 0);
  dv.setUint32(8, SNAPSHOT_FORMAT_VERSION, true);
  dv.setUint32(12, snap.slice, true);
  dv.setUint32(16, snap.move, true);
  dv.setFloat32(20, snap.time_s, true);
  dv.setUint32(24, g.nx, true);
  dv.setUint32(28, g.ny, true);
  dv.setFloat32(32, g.pitchMm, true);
  dv.setFloat32(36, g.topMm, true);
  dv.setFloat32(40, g.x0, true);
  dv.setFloat32(44, g.y0, true);
  dv.setBigUint64(48, BigInt(`0x${tierDigest}`), true);
  dv.setUint32(56, chunks.length, true);
  write(head);
  const chunkHead = new Uint8Array(SNAPSHOT_CHUNK_HEADER_BYTES);
  const chDv = new DataView(chunkHead.buffer);
  for (const c of chunks) {
    chDv.setUint32(0, c.idx, true);
    chunkHead[4] = c.tier;
    chunkHead[5] = 0;
    chunkHead[6] = 0;
    chunkHead[7] = 0;
    write(chunkHead);
    for (const plane of c.planes) {
      write(new Uint8Array(plane.buffer, plane.byteOffset, plane.byteLength));
    }
  }
}

/** Parse a snapshot file. Throws on a bad magic, an unknown
 * format, a truncated file, an out-of-range tier, a duplicate or
 * out-of-range chunk, or trailing bytes — a corrupt snapshot is
 * refused, never applied (loadGridSnapshotFile turns the throw
 * into null, so the seek falls back to apply-from-0).
 *
 * v2 files (the writer's format since v424snapparse) are parsed
 * ZERO-COPY: the planes are Float32Array views directly into the
 * file buffer — the 8-byte chunk headers keep every plane
 * 4-aligned. The views alias the file buffer, so the caller must
 * keep the buffer alive as long as the snapshot lives (a view
 * holds its ArrayBuffer alive automatically) and must never write
 * through the planes (restores only read them). v1 files keep the
 * copy path: their 5-byte headers leave most planes misaligned,
 * so each plane is copied via bytes.slice (§7 ruling).
 *
 * Old pre-prune files (snapprune §4.2, adjudicated
 * v426snapoldload): a v1 file's planes are per-plane copies, so
 * solid-stock chunks (isSolidChunk — the exact unallocated
 * reading, f32 top) are dropped after the copy and their buffers
 * actually freed (container slice-2 shape: retained 51,380,224 ->
 * 18,612,224 B); the scan tax is confined to definitionally-old
 * files, which already pay the copy. Tier entries are kept (null
 * chunk + snapshot-time tier, the capture-prune shape). v2 files
 * are NOT pruned on load, by decision: the planes are views into
 * one buffer, so dropping views frees nothing while any view
 * lives, and buffer compaction would scan (and, when solid chunks
 * exist, copy) on every load forever — including already-pruned
 * files, which are indistinguishable in the header — break the
 * pinned zero-copy aliasing, and peak at old + compacted buffers,
 * all for a retained win confined to the pre-prune v2 window
 * (those files rewrite pruned on the next plan/write cycle, and
 * prod retention is bounded by the lazy cache / load-nearest).
 * Revisit only if a long-lived pre-prune staging log's retained
 * set is measured hot. Values are identical either way: solid
 * reads f32(topMm) allocated or not.
 *
 * The input is normalized once up front, and the normalization is
 * format-aware — a blind copy would cost ~500 ms on the Kookabus
 * load-all (probe_parse4: parse-from-Buffer 504 ms, views not
 * aliasing). For v2, views need only a 4-aligned byteOffset, so
 * a readFile Buffer (dedicated allocation, byteOffset 0) is used
 * as-is with no copy. For v1, the copy path needs plain-
 * Uint8Array slice semantics (Buffer.slice returns a view, so
 * .buffer is the shared pool and the Float32Array constructor
 * throws), so any Buffer or non-covering view is copied once.
 * readFile returns a dedicated buffer for files this size, so
 * the common path copies nothing in either format. */
export function parseGridSnapshot(input: Uint8Array): { snapshot: GridSnapshot; tierDigest: string } {
  if (input.length < SNAPSHOT_HEADER_BYTES) {
    throw new Error(`snapshot is ${input.length} bytes, shorter than the ${SNAPSHOT_HEADER_BYTES}-byte header`);
  }
  // Peek the format before normalizing: the normalization depends
  // on it (DataView reads work on any buffer, including a Buffer).
  const format = new DataView(input.buffer, input.byteOffset, input.byteLength).getUint32(8, true);
  let bytes: Uint8Array;
  if (format === SNAPSHOT_FORMAT_VERSION) {
    bytes = input.byteOffset % 4 === 0 ? input : new Uint8Array(input);
  } else if (format === 1) {
    bytes = (input.constructor === Uint8Array && input.byteOffset === 0 && input.buffer.byteLength === input.byteLength)
      ? input
      : new Uint8Array(input);
  } else {
    // Unknown format — the validation below throws; a copy here is
    // harmless since we never parse the file.
    bytes = input;
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = new TextDecoder().decode(bytes.slice(0, 8));
  if (magic !== SNAPSHOT_MAGIC) {
    throw new Error(`snapshot has bad magic ${JSON.stringify(magic)}, expected ${JSON.stringify(SNAPSHOT_MAGIC)}`);
  }
  if (format !== 1 && format !== SNAPSHOT_FORMAT_VERSION) {
    throw new Error(`snapshot format ${format} is not supported (this build reads 1 and ${SNAPSHOT_FORMAT_VERSION})`);
  }
  // v1 chunk headers are 5 bytes (u32 + u8); v2 headers are 8
  // (u32 + u8 + 3 pad bytes). The header size is the only layout
  // difference — dims, digest, and plane order are identical.
  const headerBytes = format === 1 ? 5 : SNAPSHOT_CHUNK_HEADER_BYTES;
  const slice = dv.getUint32(12, true);
  const move = dv.getUint32(16, true);
  const time_s = dv.getFloat32(20, true);
  const nx = dv.getUint32(24, true);
  const ny = dv.getUint32(28, true);
  const pitchMm = dv.getFloat32(32, true);
  const topMm = dv.getFloat32(36, true);
  const x0 = dv.getFloat32(40, true);
  const y0 = dv.getFloat32(44, true);
  const tierDigest = dv.getBigUint64(48, true).toString(16).padStart(16, "0");
  const chunkCount = dv.getUint32(56, true);
  if (nx <= 0 || ny <= 0 || !(pitchMm > 0) || !(topMm > 0)) {
    throw new Error(`snapshot has impossible grid dims (nx=${nx} ny=${ny} pitch=${pitchMm} top=${topMm})`);
  }
  const chunksX = Math.max(1, Math.ceil(nx / CHUNK_COLS));
  const chunksY = Math.max(1, Math.ceil(ny / CHUNK_COLS));
  const totalChunks = chunksX * chunksY;
  if (chunkCount > totalChunks) {
    throw new Error(`snapshot names ${chunkCount} chunks for a ${totalChunks}-chunk grid`);
  }
  // createSimGrid only reads x_min/y_min/top_mm; the sheet size
  // is recovered from the grid dims (the snapshot stores no stock
  // spec of its own).
  const grid = createSimGrid(
    { x_min: x0, y_min: y0, x_mm: nx * pitchMm, y_mm: ny * pitchMm, top_mm: topMm, suggested_thickness_mm: null },
    pitchMm, nx, ny,
  );
  const seen = new Set<number>();
  let off = SNAPSHOT_HEADER_BYTES;
  for (let k = 0; k < chunkCount; k++) {
    if (off + headerBytes > bytes.length) {
      throw new Error(`snapshot is truncated inside chunk ${k}'s header`);
    }
    const idx = dv.getUint32(off, true);
    const tier = bytes[off + 4];
    off += headerBytes;
    if (idx >= totalChunks) {
      throw new Error(`snapshot chunk ${k} has index ${idx} (grid has ${totalChunks} chunks)`);
    }
    if (tier > MAX_INTERVALS) {
      throw new Error(`snapshot chunk ${idx} has tier ${tier} (max ${MAX_INTERVALS})`);
    }
    if (seen.has(idx)) {
      throw new Error(`snapshot lists chunk ${idx} twice`);
    }
    seen.add(idx);
    const planeCount = tier === 0 ? 1 : 2 * tierDepth(tier as ChunkTier);
    const planeBytes = planeCount * CHUNK_COLUMNS * 4;
    if (off + planeBytes > bytes.length) {
      throw new Error(`snapshot is truncated inside chunk ${idx}'s planes`);
    }
    const planes: Float32Array[] = [];
    if (format === SNAPSHOT_FORMAT_VERSION) {
      // Zero-copy: every v2 plane starts 4-aligned (64-byte header
      // + 8-byte chunk headers + 262144-byte planes), and the input
      // was normalized to byteOffset 0, so the view cannot throw.
      for (let p = 0; p < planeCount; p++) {
        planes.push(new Float32Array(bytes.buffer, bytes.byteOffset + off, CHUNK_COLUMNS));
        off += CHUNK_COLUMNS * 4;
      }
    } else {
      for (let p = 0; p < planeCount; p++) {
        planes.push(new Float32Array(bytes.slice(off, off + CHUNK_COLUMNS * 4).buffer));
        off += CHUNK_COLUMNS * 4;
      }
    }
    const chunk: ChunkPlanes = {
      tier: tier as ChunkTier, depth: tier === 0 ? 1 : tierDepth(tier as ChunkTier), planes,
    };
    // v1 prune-on-load (see the doc comment): the copied planes
    // are per-plane buffers, so a solid chunk dropped here frees
    // them; its tier entry below is kept. v2 views are never
    // dropped — they pin the file buffer either way.
    if (format === 1 && isSolidChunk(chunk, topMm)) {
      grid.chunks[idx] = null;
    } else {
      grid.chunks[idx] = chunk;
    }
    grid.tiers[idx] = tier;
  }
  if (off !== bytes.length) {
    throw new Error(`snapshot has ${bytes.length - off} trailing bytes after its chunks`);
  }
  return { snapshot: { slice, move, time_s, grid }, tierDigest };
}

/** The snapshot with the largest move at or before `move`
 * (binary search — snapshots are in slice order, hence move
 * order), or null when no snapshot is at-or-before it. */
export function snapshotAtOrBefore(data: SeekData, move: number): GridSnapshot | null {
  const snaps = data.snapshots;
  let lo = 0, hi = snaps.length - 1, best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (snaps[mid].move <= move) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best >= 0 ? snaps[best] : null;
}

/** Copy one snapshot chunk's values into a chunk at the FINAL
 * tier (in place — the destination's planes are reused, never
 * re-allocated): the snapshot's slots land in the same slots,
 * and slots above the snapshot's tier start empty (lo = topMm,
 * hi = 0 — the same empty slots initChunkPlanes/promoteChunk
 * produce). Every plane of the destination is either set or
 * filled, so no stale value survives from the grid's previous
 * position. The snapshot's planes are only read, never aliased
 * or written — the cached snapshot stays valid for reuse. */
function copySnapshotChunkInto(dst: ChunkPlanes, src: ChunkPlanes, finalTier: ChunkTier, topMm: number): void {
  dst.tier = finalTier;
  dst.depth = tierDepth(finalTier);
  if (finalTier === 0) {
    // The snapshot tier must be 0 too (final >= snapshot, and
    // tier 0 is the only tier with a single plane).
    dst.planes[0].set(src.planes[0]);
    return;
  }
  if (src.tier === 0) {
    // Tier 0 -> tier N: slot 0's lo is 0, hi is the snapshot's hi0
    // (the promoteChunk tier-0 branch, verbatim).
    dst.planes[0].fill(0);
    dst.planes[1].set(src.planes[0]);
    for (let s = 1; s < dst.depth; s++) {
      dst.planes[2 * s].fill(topMm);
      dst.planes[2 * s + 1].fill(0);
    }
    return;
  }
  for (let s = 0; s < src.depth; s++) {
    dst.planes[2 * s].set(src.planes[2 * s]);
    dst.planes[2 * s + 1].set(src.planes[2 * s + 1]);
  }
  for (let s = src.depth; s < dst.depth; s++) {
    dst.planes[2 * s].fill(topMm);
    dst.planes[2 * s + 1].fill(0);
  }
}

/** Restore a snapshot INTO the caller's grid (in place): the
 * grid becomes the snapshot's grid, with each allocated chunk
 * at the log's FINAL tier (the values are preserved, extra slots
 * start empty — the promoteChunk contract, done in one step).
 * The restore allocates only for chunks the grid does not
 * already hold at the final tier's shape: a chunk the grid
 * already holds is restored by copying the snapshot's values
 * into its existing planes (copySnapshotChunkInto), so a repeat
 * restore allocates nothing — the old code cloned every plane
 * and then promoted (two fresh grids per restore, ~60 MB of
 * garbage per Kookabus restore, accumulating to +240 MB over 4
 * full jumps under GC lag). A chunk the grid does not hold is
 * taken from the grid's spare (stashed by restoreEmptyGrid or a
 * previous restore) when one of matching shape is stashed.
 * Throws when the snapshot's dims do
 * not match the log's, or when a chunk's snapshot tier is above
 * its final tier (tiers only grow during the sim — that would
 * mean the snapshot is not from this log). After the restore
 * the grid holds state at snap.move. */
export function restoreSnapshotGrid(grid: SimGrid, data: SeekData, snap: GridSnapshot): void {
  const src = snap.grid;
  // The header scalars are compared with the f32-aware relative
  // tolerance (headerScalarClose, 1e-6), not exactly: a snapshot
  // loaded from its file carries them as f32 (0.10000000149011612
  // where the sim grid holds f64 0.1 — 1.49e-9 apart, over the old
  // 1e-9 absolute bar) — the same tolerance as gridsEqual's header
  // check and the log-freshness check.
  if (src.nx !== data.nx || src.ny !== data.ny
    || !headerScalarClose(src.pitchMm, data.pitchMm) || !headerScalarClose(src.topMm, data.topMm)
    || !headerScalarClose(src.x0, data.x0) || !headerScalarClose(src.y0, data.y0)) {
    throw new Error(
      `snapshot slice ${snap.slice} has dims ${src.nx}x${src.ny} @ ${src.pitchMm}, expected ${data.nx}x${data.ny} @ ${data.pitchMm}`,
    );
  }
  if (grid.nx !== data.nx || grid.ny !== data.ny) {
    throw new Error(`cannot restore a snapshot into a ${grid.nx}x${grid.ny} grid (log is ${data.nx}x${data.ny})`);
  }
  grid.tiers.set(data.tierTable);
  for (let idx = 0; idx < src.chunks.length; idx++) {
    const sc = src.chunks[idx];
    const finalTier = data.tierTable[idx] as ChunkTier;
    const gc = grid.chunks[idx];
    if (!sc) {
      // No snapshot chunk here: displace the live chunk into the
      // spare when it is at final-tier shape (reusable by the
      // next restore); a mid-seek chunk is dropped instead.
      if (gc && gc.planes.length === tierPlanes(finalTier)) {
        stashSpare(grid, idx, gc);
      }
      grid.chunks[idx] = null;
      continue;
    }
    if (finalTier < sc.tier) {
      throw new Error(`snapshot chunk ${idx} is tier ${sc.tier}, above its final tier ${finalTier} — not from this log`);
    }
    if (gc && gc.planes.length === tierPlanes(finalTier)) {
      // The grid already holds this chunk at the final tier's
      // shape: copy the values in, allocate nothing.
      copySnapshotChunkInto(gc, sc, finalTier, grid.topMm);
      continue;
    }
    // No chunk, or one at a smaller tier's shape (a mid-seek
    // chunk — it is not reusable at the final tier, so it is
    // dropped): take a spare chunk of matching shape when one is
    // stashed, else allocate a fresh chunk at the final tier,
    // values copied in once — no clone-then-promote double
    // allocation.
    const sp = takeSpare(grid, idx, finalTier);
    if (sp) {
      copySnapshotChunkInto(sp, sc, finalTier, grid.topMm);
      grid.chunks[idx] = sp;
    } else {
      const next = initChunkPlanes(finalTier, grid.topMm);
      copySnapshotChunkInto(next, sc, finalTier, grid.topMm);
      grid.chunks[idx] = next;
    }
  }
}

/** Stash a chunk as a spare for the grid's next restore (only
 * final-tier-shaped chunks are reusable — see
 * restoreSnapshotGrid). Keeps any spare already stashed at the
 * index: one spare per index is enough. */
function stashSpare(grid: SimGrid, idx: number, chunk: ChunkPlanes): void {
  if (!grid.spare) grid.spare = new Array<ChunkPlanes | null>(grid.chunks.length).fill(null);
  if (!grid.spare[idx]) grid.spare[idx] = chunk;
}

/** Take a stashed spare chunk of the final tier's shape for a
 * restore (or null when none is stashed). A spare chunk that
 * does not match the shape is dropped — the final tier for an
 * index is fixed for the log, so it can never match later. */
function takeSpare(grid: SimGrid, idx: number, finalTier: ChunkTier): ChunkPlanes | null {
  const sp = grid.spare?.[idx] ?? null;
  if (!sp) return null;
  if (sp.planes.length !== tierPlanes(finalTier)) {
    grid.spare![idx] = null;
    return null;
  }
  grid.spare![idx] = null;
  return sp;
}

/** Restore the implicit move-0 snapshot (the empty grid: no
 * slices applied) into the caller's grid, at the log's final
 * tiers. Used by backward seeks to move 0 when no snapshot
 * file/in-memory snapshot covers the target. */
export function restoreEmptyGrid(grid: SimGrid, data: SeekData): void {
  if (grid.nx !== data.nx || grid.ny !== data.ny) {
    throw new Error(`cannot restore the empty grid into a ${grid.nx}x${grid.ny} grid (log is ${data.nx}x${data.ny})`);
  }
  // Stash the grid's chunks as spares for the next restore
  // instead of freeing them (see restoreSnapshotGrid): a full
  // restore re-allocates ~60 MB otherwise, and the garbage
  // accumulates under GC lag. Only final-tier-shaped chunks are
  // reusable; a mid-seek chunk is dropped. A spare chunk the
  // grid does not replace is kept.
  if (!grid.spare) grid.spare = new Array<ChunkPlanes | null>(grid.chunks.length).fill(null);
  for (let idx = 0; idx < grid.chunks.length; idx++) {
    const c = grid.chunks[idx];
    if (c && !grid.spare[idx] && c.planes.length === tierPlanes(data.tierTable[idx] as ChunkTier)) {
      grid.spare[idx] = c;
    }
  }
  grid.chunks.fill(null);
  grid.tiers.set(data.tierTable);
}

/** Build snapshots offline from an existing log, by applying
 * slices forward from the initial stock (no re-sim — the log
 * already holds every entry). Retrofits logs built before
 * snapshots existed (e.g. the staging Kookabus log) and is the
 * GPU path's fallback capture: buildSeekDataFromManager calls
 * this when no in-run captures cover the finished cadence (the
 * simulateGpu path, or a progressive session whose captures do
 * not cover it). Sets data.snapshots (in slice order) and
 * returns them. */
export function buildGridSnapshots(
  data: SeekData,
  prep: PreparedSim,
  interval: number = SNAPSHOT_SLICE_INTERVAL,
): GridSnapshot[] {
  if (!(interval >= 1) || !Number.isInteger(interval)) {
    throw new Error("snapshot slice interval must be a positive integer");
  }
  const grid = createSimGrid(prep.stock, data.pitchMm, data.nx, data.ny);
  grid.tiers.set(data.tierTable);
  const snaps: GridSnapshot[] = [];
  for (let i = 0; i < data.slices.length; i++) {
    applySliceForward(grid, data.slices[i]);
    if ((i + 1) % interval === 0 || i === data.slices.length - 1) {
      snaps.push({
        slice: i, move: data.slices[i].endMove, time_s: data.slices[i].endTimeS,
        grid: cloneSimGridForSnapshot(grid),
      });
    }
  }
  data.snapshots = snaps;
  return snaps;
}

/** Write one snapshot file (sim/snap-<slice>.bin) into a job
 * dir. Returns the file name (for the checkpoint index). */
export async function writeGridSnapshotFile(
  jobDir: string,
  snap: GridSnapshot,
  tierDigest: string,
): Promise<string> {
  const { mkdir, writeFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const file = snapshotFileName(snap.slice);
  await mkdir(join(jobDir, "sim"), { recursive: true });
  await writeFile(join(jobDir, "sim", file), serializeGridSnapshot(snap, tierDigest));
  return file;
}

/** Load one snapshot file for a log, or null when it is absent,
 * corrupt, or stale (any failure falls back to apply-from-0 —
 * snapshots are derived data, so the fallback is always
 * correct, just slower). Validates the snapshot against the log:
 * dims, pitch, origin, top, tier digest, slice, and move. */
export async function loadGridSnapshotFile(
  jobDir: string,
  data: SeekData,
  slice: number,
): Promise<GridSnapshot | null> {
  const { readFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  let bytes: Uint8Array;
  try {
    // No wrap copy: parseGridSnapshot normalizes the buffer itself
    // (a readFile Buffer is passed straight through; the parser
    // copies once only when the buffer is pooled or misaligned).
    bytes = await readFile(join(jobDir, "sim", snapshotFileName(slice)));
  } catch {
    return null;
  }
  let parsed: { snapshot: GridSnapshot; tierDigest: string };
  try {
    parsed = parseGridSnapshot(bytes);
  } catch {
    return null;
  }
  const { snapshot, tierDigest } = parsed;
  if (tierDigest !== data.tierDigest) return null;
  if (snapshot.slice !== slice || snapshot.slice >= data.slices.length) return null;
  if (snapshot.move !== data.slices[snapshot.slice].endMove) return null;
  const g = snapshot.grid;
  // Header scalars with the f32-aware relative tolerance
  // (headerScalarClose, 1e-6 — see restoreSnapshotGrid): a
  // file-loaded snapshot carries them as f32, the log holds f64.
  if (g.nx !== data.nx || g.ny !== data.ny
    || !headerScalarClose(g.pitchMm, data.pitchMm) || !headerScalarClose(g.topMm, data.topMm)
    || !headerScalarClose(g.x0, data.x0) || !headerScalarClose(g.y0, data.y0)) {
    return null;
  }
  return snapshot;
}

/** Load every snapshot the checkpoint index lists for a log
 * (skipping the ones that fail validation) and attach them to
 * data.snapshots, in slice order. Returns the loaded count.
 * Offline/test path only (v426seekrep0 census: no production
 * caller — the view's snapshots are in memory from the sim, the
 * CLI loads the nearest, a disk-backed view should use the
 * bounded SnapshotCache below); the retained set is its peak
 * (~1764 MB fresh-process at Kookabus scale, seek §8 residual 2,
 * pinned intentional: container-scale probe retained exactly the
 * listed bytes, RSS delta == retained; buildGridSnapshots'
 * rebuild retains the same cadence set by design for the
 * scrubber/write-out, at entry-touched-chunk size). A one-seek caller
 * (the CLI) should use loadNearestSnapshot instead — loading
 * all of Kookabus's snapshots up front costs ~0.2 s fresh
 * (v424snapparse M1: min-of-5 174 ms), more than the one seek
 * it saves, and retains the 294 MB of planes.
 *
 * The files are read in parallel (v424snapparse): sequential
 * reads of the 10 Kookabus files cost ~500-1100 ms, parallel
 * reads ~200-400 ms on this machine (probe_parse3). Each file's
 * parse is independent, so the per-file results are collected
 * and sorted by slice after. Peak memory is unchanged — the
 * retained planes total the same 294.5 MB either way (v2 views
 * alias the file buffers instead of copying them). */
export async function loadGridSnapshots(
  jobDir: string,
  data: SeekData,
  index: CheckpointIndex,
): Promise<number> {
  const loaded = await Promise.all(
    (index.snapshots ?? []).map((entry) => loadGridSnapshotFile(jobDir, data, entry.slice)),
  );
  const snaps = loaded.filter((snap): snap is GridSnapshot => snap !== null);
  snaps.sort((a, b) => a.slice - b.slice);
  data.snapshots = snaps;
  return snaps.length;
}

/** Load the single snapshot nearest at-or-before a target move
 * (chosen from the checkpoint index — no file is read to choose
 * it), attach it to data.snapshots, and return it (or null when
 * no snapshot is at-or-before the target or the file fails
 * validation). For a caller that does one seek per load (the
 * CLI): the seek restores that snapshot and applies at most
 * SNAPSHOT_SLICE_INTERVAL slices, without paying to load the
 * snapshots it will never use. */
export async function loadNearestSnapshot(
  jobDir: string,
  data: SeekData,
  index: CheckpointIndex,
  targetMove: number,
): Promise<GridSnapshot | null> {
  const entries = (index.snapshots ?? []).filter((e) => e.move <= targetMove);
  if (!entries.length) return null;
  const best = entries.reduce((a, b) => (b.move > a.move ? b : a));
  const snap = await loadGridSnapshotFile(jobDir, data, best.slice);
  if (!snap) return null;
  data.snapshots = [...data.snapshots, snap].sort((a, b) => a.slice - b.slice);
  return snap;
}

// ---------------------------------------------------------------- lazy snapshot cache (§6.5 fix round)
//
// The view used to load every snapshot up front (loadGridSnapshots:
// all 10 Kookabus snapshots, 294.5 MB retained) and every restore
// cloned the grid's planes — the fresh-process peak was 1806 MB
// against the 1.5 GB bar. The view now holds a bounded cache
// instead: the snapshot nearest the seek at hand is loaded on
// demand, and snapshots past maxSnapshots are evicted
// least-recently-used. A far seek still restores the nearest
// snapshot and applies at most SNAPSHOT_SLICE_INTERVAL slices;
// a snapshot that fails validation simply is not cached, and the
// seek falls back to apply-from-0 — same as a missing snapshot.
// The cache owns data.snapshots' eviction in a process that uses
// it: do not mix it with loadGridSnapshots in one process (that
// loader fills data.snapshots without recency, so the cache
// evicts those snapshots first).
//
// Cold-load decision (v426seekrep0, seek §8 residual 1, measured):
// no production path loads snapshots from disk at job-open today
// (view = in-memory from the sim; CLI = loadNearestSnapshot before
// its one seek), so there is no job-open to preload at yet. When a
// disk-backed view lands, ensureSnapshotFor(cache, data, target)
// called at job-open IS the preload — the nearest snapshot is
// resident before the first seek, which then pays no file load
// (pinned in sim_seek_snapshot_cache.test.ts by deleting the
// files after preload). Container-scale split of the cold first
// seek: file read ~90 ms per 49 MiB snapshot, parse ~1 ms
// (zero-copy), rep-0 restore alloc+copy the rest; warm cache-hit
// seeks 4-5 ms. Preload moves the read, not the restore.

/** A bounded, on-demand snapshot cache for the view: which job
 * dir and checkpoint index the snapshots come from, how many
 * snapshots stay in memory at once, and the last-use counter
 * per loaded slice (LRU order). maxSnapshots 2 is the working
 * set for scrubbing — the snapshot bracketing the playhead from
 * each side — at ~120 MB worst case for Kookabus. */
export type SnapshotCache = {
  jobDir: string;
  index: CheckpointIndex;
  maxSnapshots: number;
  /** slice -> monotonically increasing use counter. */
  lastUsed: Map<number, number>;
  uses: number;
};

/** Create a lazy snapshot cache for a job dir (no file is read
 * until the first seek needs one). */
export function createSnapshotCache(
  jobDir: string,
  index: CheckpointIndex,
  maxSnapshots = 2,
): SnapshotCache {
  if (!(maxSnapshots >= 1) || !Number.isInteger(maxSnapshots)) {
    throw new Error("snapshot cache must hold at least 1 snapshot");
  }
  return { jobDir, index, maxSnapshots, lastUsed: new Map(), uses: 0 };
}

/** Ensure the snapshot nearest at-or-before `targetMove` is in
 * data.snapshots (chosen from the checkpoint index — no file is
 * read to choose it), loading it from its file when it is not
 * already cached, and evicting the least-recently-used snapshots
 * past maxSnapshots. Returns the snapshot, or null when no
 * snapshot is at-or-before the target or the file fails
 * validation (the seek then falls back to apply-from-0 — the
 * cache is left exactly as it was, nothing evicted on a failed
 * load). A cache hit returns the in-memory snapshot and refreshes
 * its recency — no file is read. */
export async function ensureSnapshotFor(
  cache: SnapshotCache,
  data: SeekData,
  targetMove: number,
): Promise<GridSnapshot | null> {
  const entries = (cache.index.snapshots ?? []).filter((e) => e.move <= targetMove);
  if (!entries.length) return null;
  const best = entries.reduce((a, b) => (b.move > a.move ? b : a));
  const hit = data.snapshots.find((s) => s.slice === best.slice);
  cache.uses++;
  if (hit) {
    cache.lastUsed.set(best.slice, cache.uses);
    return hit;
  }
  const snap = await loadGridSnapshotFile(cache.jobDir, data, best.slice);
  if (!snap) return null;
  cache.lastUsed.set(best.slice, cache.uses);
  data.snapshots = [...data.snapshots, snap].sort((a, b) => a.slice - b.slice);
  // Evict the least-recently-used snapshots past the bound. A
  // snapshot the cache never loaded (no recency entry — e.g. one
  // loadGridSnapshots filled in) counts as oldest and is evicted
  // first; the snapshot just loaded is the most recent and is
  // never the eviction victim.
  while (data.snapshots.length > cache.maxSnapshots) {
    let victim = -1;
    let victimUse = Infinity;
    for (let i = 0; i < data.snapshots.length; i++) {
      const use = cache.lastUsed.get(data.snapshots[i].slice) ?? -1;
      if (use < victimUse) {
        victimUse = use;
        victim = i;
      }
    }
    if (victim < 0) break;
    cache.lastUsed.delete(data.snapshots[victim].slice);
    data.snapshots.splice(victim, 1);
  }
  return snap;
}

/** Seek the grid asynchronously through the lazy snapshot cache:
 * ensure the snapshot for the target is cached, then step with
 * seekToAsync (same path, same re-simulation bound). The seek
 * report's snapshotSlice names the snapshot the seek restored
 * (-1 when it applied the log from the initial stock). A seek
 * to the current position loads nothing. */
export async function seekToWithSnapshots(
  cache: SnapshotCache,
  data: SeekData,
  prep: PreparedSim,
  grid: SimGrid,
  state: SeekState,
  targetMove: number,
  resim?: (grid: SimGrid, startMove: number, endMove: number) => Promise<void>,
): Promise<SeekReport> {
  const target = Math.max(0, Math.min(data.moves, Math.floor(targetMove)));
  if (target !== state.move) {
    await ensureSnapshotFor(cache, data, target);
  }
  return seekToAsync(data, prep, grid, state, target, resim);
}

// ---------------------------------------------------------------- binary format
//
// Layout (little-endian throughout):
//   0   8  magic "MLDXFDL2"
//   8   4  u32 format (= 2)
//   12  4  u32 nx
//   16  4  u32 ny
//   20  4  f32 pitchMm
//   24  4  f32 topMm
//   28  4  f32 x0
//   32  4  f32 y0
//   36  4  f32 sliceCutSeconds
//   40  4  f32 checkpointCutSeconds
//   44  4  u32 moves
//   48  4  u32 sliceCount
//   52  4  u32 checkpointCount
//   56  8  u64 tierDigest (FNV-1a 64-bit, §6.4)
//   64  tier table: 1 byte per chunk (chunksX * chunksY bytes,
//       row-major chunk order, the final tiers §6.4)
//   then per slice: u32 startMove, u32 endMove, f32 startTimeS,
//       f32 endTimeS, u32 entryCount, then entryCount x
//       (u32 col, u32 endpoint, f32 old, f32 new) — 16 bytes each
//   then per checkpoint: u32 move, f32 time_s, i32 slice

const FIXED_HEADER_BYTES = 64;
const SLICE_HEADER_BYTES = 20;
const ENTRY_BYTES = 16;
const CHECKPOINT_BYTES = 12;

/** Tier-table bytes for a grid (1 byte per chunk). */
export function tierTableBytes(nx: number, ny: number): number {
  return Math.ceil(nx / CHUNK_COLS) * Math.ceil(ny / CHUNK_COLS);
}

/** The header bytes (fixed header + tier digest + tier table). */
export function headerBytes(nx: number, ny: number): number {
  return FIXED_HEADER_BYTES + tierTableBytes(nx, ny);
}

/** Serialized byte size of a seek data set (no allocation). */
export function serializedSize(data: SeekData): number {
  let n = headerBytes(data.nx, data.ny) + data.checkpoints.length * CHECKPOINT_BYTES;
  for (const s of data.slices) {
    n += SLICE_HEADER_BYTES + s.entries.cols.length * ENTRY_BYTES;
  }
  return n;
}

/** Write the 64-byte fixed header into a Uint8Array (the §6
 * binary format's first 64 bytes). Shared by serializeSeekData
 * and the streaming writer, so the format lives in one place. */
function writeFixedHeader(
  out: Uint8Array,
  fields: {
    nx: number; ny: number; pitchMm: number; topMm: number; x0: number; y0: number;
    sliceCutSeconds: number; checkpointCutSeconds: number; moves: number;
    sliceCount: number; checkpointCount: number; tierDigest: string;
  },
): void {
  const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
  const enc = new TextEncoder();
  out.set(enc.encode(DELTA_MAGIC), 0);
  dv.setUint32(8, DELTA_FORMAT_VERSION, true);
  dv.setUint32(12, fields.nx, true);
  dv.setUint32(16, fields.ny, true);
  dv.setFloat32(20, fields.pitchMm, true);
  dv.setFloat32(24, fields.topMm, true);
  dv.setFloat32(28, fields.x0, true);
  dv.setFloat32(32, fields.y0, true);
  dv.setFloat32(36, fields.sliceCutSeconds, true);
  dv.setFloat32(40, fields.checkpointCutSeconds, true);
  dv.setUint32(44, fields.moves, true);
  dv.setUint32(48, fields.sliceCount, true);
  dv.setUint32(52, fields.checkpointCount, true);
  dv.setBigUint64(56, BigInt(`0x${fields.tierDigest}`), true);
}

/** Serialize seek data to the binary format. Deterministic. */
export function serializeSeekData(data: SeekData): Uint8Array {
  const out = new Uint8Array(data.bytes);
  writeFixedHeader(out, {
    nx: data.nx, ny: data.ny, pitchMm: data.pitchMm, topMm: data.topMm,
    x0: data.x0, y0: data.y0, sliceCutSeconds: data.sliceCutSeconds,
    checkpointCutSeconds: data.checkpointCutSeconds, moves: data.moves,
    sliceCount: data.slices.length, checkpointCount: data.checkpoints.length,
    tierDigest: data.tierDigest,
  });
  out.set(data.tierTable, FIXED_HEADER_BYTES);
  const dv = new DataView(out.buffer);
  let off = headerBytes(data.nx, data.ny);
  for (const s of data.slices) {
    dv.setUint32(off, s.startMove, true);
    dv.setUint32(off + 4, s.endMove, true);
    dv.setFloat32(off + 8, s.startTimeS, true);
    dv.setFloat32(off + 12, s.endTimeS, true);
    dv.setUint32(off + 16, s.entries.cols.length, true);
    off += SLICE_HEADER_BYTES;
    for (let k = 0; k < s.entries.cols.length; k++) {
      dv.setUint32(off, s.entries.cols[k], true);
      dv.setUint32(off + 4, s.entries.endpoints[k], true);
      dv.setFloat32(off + 8, s.entries.olds[k], true);
      dv.setFloat32(off + 12, s.entries.news[k], true);
      off += ENTRY_BYTES;
    }
  }
  for (const cp of data.checkpoints) {
    dv.setUint32(off, cp.move, true);
    dv.setFloat32(off + 4, cp.time_s, true);
    dv.setInt32(off + 8, cp.slice, true);
    off += CHECKPOINT_BYTES;
  }
  if (off !== out.length) {
    throw new Error(`serializeSeekData: wrote ${off} bytes, expected ${out.length}`);
  }
  return out;
}

/** Serialize seek data incrementally to a sink — the same bytes
 * as serializeSeekData, without the whole-log buffer (the
 * verifier's pass write: log + serialize copy peaked at 2x the
 * log, ~886 MB for Kookabus, before validation even started).
 * Peak extra is one slice record. */
export function serializeSeekDataTo(write: (buf: Uint8Array) => void, data: SeekData): void {
  const head = new Uint8Array(FIXED_HEADER_BYTES);
  writeFixedHeader(head, {
    nx: data.nx, ny: data.ny, pitchMm: data.pitchMm, topMm: data.topMm,
    x0: data.x0, y0: data.y0, sliceCutSeconds: data.sliceCutSeconds,
    checkpointCutSeconds: data.checkpointCutSeconds, moves: data.moves,
    sliceCount: data.slices.length, checkpointCount: data.checkpoints.length,
    tierDigest: data.tierDigest,
  });
  write(head);
  write(data.tierTable);
  for (const s of data.slices) write(serializeSliceRecord(s, s.entries));
  const cpBuf = new Uint8Array(data.checkpoints.length * CHECKPOINT_BYTES);
  const cpDv = new DataView(cpBuf.buffer);
  data.checkpoints.forEach((cp, i) => {
    const off = i * CHECKPOINT_BYTES;
    cpDv.setUint32(off, cp.move, true);
    cpDv.setFloat32(off + 4, cp.time_s, true);
    cpDv.setInt32(off + 8, cp.slice, true);
  });
  write(cpBuf);
}

/** Parse the binary format. Throws on a bad magic, an unknown
 * format, a truncated file, a bad tier table, or slices whose
 * moves do not tile [0, moves) in order — a corrupt log is
 * refused, never applied. A v1 log (magic MLDXFDL1) is refused
 * with a clear "not supported — rebuild the log" error: v1 logs
 * are not carried forward (Slice 6). */
export function parseSeekData(bytes: Uint8Array): SeekData {
  if (bytes.length < FIXED_HEADER_BYTES) {
    throw new Error(`delta log is ${bytes.length} bytes, shorter than the ${FIXED_HEADER_BYTES}-byte fixed header`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = new TextDecoder().decode(bytes.slice(0, 8));
  if (magic === "MLDXFDL1") {
    throw new Error(
      "delta log is format v1 (magic MLDXFDL1) — v1 logs are not supported, rebuild the log (`camwise sim --verify`)",
    );
  }
  if (magic !== DELTA_MAGIC) {
    throw new Error(`delta log has bad magic ${JSON.stringify(magic)}, expected ${JSON.stringify(DELTA_MAGIC)}`);
  }
  const format = dv.getUint32(8, true);
  if (format !== DELTA_FORMAT_VERSION) {
    throw new Error(`delta log format ${format} is not supported (this build reads ${DELTA_FORMAT_VERSION})`);
  }
  const nx = dv.getUint32(12, true);
  const ny = dv.getUint32(16, true);
  const pitchMm = dv.getFloat32(20, true);
  const topMm = dv.getFloat32(24, true);
  const x0 = dv.getFloat32(28, true);
  const y0 = dv.getFloat32(32, true);
  const sliceCutSeconds = dv.getFloat32(36, true);
  const checkpointCutSeconds = dv.getFloat32(40, true);
  const moves = dv.getUint32(44, true);
  const sliceCount = dv.getUint32(48, true);
  const checkpointCount = dv.getUint32(52, true);
  const tierDigest = dv.getBigUint64(56, true).toString(16).padStart(16, "0");
  if (nx <= 0 || ny <= 0 || !(pitchMm > 0) || !(topMm > 0)) {
    throw new Error(`delta log has impossible grid dims (nx=${nx} ny=${ny} pitch=${pitchMm} top=${topMm})`);
  }
  const tableBytes = tierTableBytes(nx, ny);
  if (FIXED_HEADER_BYTES + tableBytes > bytes.length) {
    throw new Error("delta log is truncated inside its tier table");
  }
  const tierTable = new Uint8Array(bytes.slice(FIXED_HEADER_BYTES, FIXED_HEADER_BYTES + tableBytes));
  for (let k = 0; k < tierTable.length; k++) {
    if (tierTable[k] > 8) {
      throw new Error(`delta log tier table chunk ${k} has tier ${tierTable[k]} (max 8)`);
    }
  }
  let off = headerBytes(nx, ny);
  const slices: SeekSlice[] = [];
  let expectMove = 0;
  for (let si = 0; si < sliceCount; si++) {
    if (off + SLICE_HEADER_BYTES > bytes.length) {
      throw new Error(`delta log is truncated inside slice ${si}'s header`);
    }
    const startMove = dv.getUint32(off, true);
    const endMove = dv.getUint32(off + 4, true);
    const startTimeS = dv.getFloat32(off + 8, true);
    const endTimeS = dv.getFloat32(off + 12, true);
    const entryCount = dv.getUint32(off + 16, true);
    off += SLICE_HEADER_BYTES;
    if (startMove !== expectMove || endMove <= startMove || endMove > moves) {
      throw new Error(`delta log slice ${si} has moves [${startMove}, ${endMove}) — expected a slice starting at ${expectMove}`);
    }
    if (off + entryCount * ENTRY_BYTES > bytes.length) {
      throw new Error(`delta log is truncated inside slice ${si}'s entries`);
    }
    const entries: PackedDeltaEntries = {
      cols: new Uint32Array(entryCount),
      endpoints: new Uint32Array(entryCount),
      olds: new Float32Array(entryCount),
      news: new Float32Array(entryCount),
    };
    for (let k = 0; k < entryCount; k++) {
      const col = dv.getUint32(off, true);
      const endpoint = dv.getUint32(off + 4, true);
      const old = dv.getFloat32(off + 8, true);
      const nw = dv.getFloat32(off + 12, true);
      if (col >= nx * ny) {
        throw new Error(`delta log slice ${si} entry ${k} names column ${col} outside the ${nx * ny}-column grid`);
      }
      if (endpoint > 15) {
        throw new Error(`delta log slice ${si} entry ${k} has endpoint ${endpoint} (max 15)`);
      }
      entries.cols[k] = col;
      entries.endpoints[k] = endpoint;
      entries.olds[k] = old;
      entries.news[k] = nw;
      off += ENTRY_BYTES;
    }
    slices.push({ startMove, endMove, startTimeS, endTimeS, entries });
    expectMove = endMove;
  }
  if (expectMove !== moves) {
    throw new Error(`delta log slices end at move ${expectMove}, expected ${moves}`);
  }
  if (off + checkpointCount * CHECKPOINT_BYTES > bytes.length) {
    throw new Error("delta log is truncated inside its checkpoint list");
  }
  const checkpoints: CheckpointEntry[] = [];
  for (let i = 0; i < checkpointCount; i++) {
    checkpoints.push({
      move: dv.getUint32(off, true),
      time_s: dv.getFloat32(off + 4, true),
      slice: dv.getInt32(off + 8, true),
    });
    off += CHECKPOINT_BYTES;
  }
  if (off !== bytes.length) {
    throw new Error(`delta log has ${bytes.length - off} trailing bytes after its checkpoint list`);
  }
  const totalSeconds = checkpoints.length ? checkpoints[checkpoints.length - 1].time_s : 0;
  return {
    format: 2, nx, ny, pitchMm, topMm, x0, y0,
    sliceCutSeconds, checkpointCutSeconds,
    moves, totalSeconds, slices, checkpoints,
    tierDigest, tierTable,
    bytes: bytes.length,
    // A parsed log carries no snapshots (they live in their own
    // files) — the caller loads them (loadGridSnapshotFile) or
    // rebuilds them offline (buildGridSnapshots).
    snapshots: [],
  };
}

// ---------------------------------------------------------------- seek engine

export type SeekState = {
  /** Moves [0, move) are applied to the grid. */
  move: number;
};

export function createSeekState(): SeekState {
  return { move: 0 };
}

export type SeekReport = {
  /** The move the grid actually reached — the honest view, never
   * the header's claim: on a view whose header lies past the
   * computed slices (a mid-build finishSeekBuilder view), a seek
   * past the last slice stops at the frontier and this is the
   * frontier. On a complete log it is the requested target. */
  targetMove: number;
  fromMove: number;
  /** Moves re-simulated (at most one slice's worth, both ways). */
  resimulatedMoves: number;
  /** Whole slices applied forward (new values). */
  appliedSlices: number;
  /** Whole slices reverted backward (old values). */
  revertedSlices: number;
  /** Slice index of the grid snapshot the seek restored (-1
   * when no snapshot was used — the seek applied/reverted the
   * log from the caller's grid, or restored the implicit empty
   * grid on a backward jump to move 0). */
  snapshotSlice: number;
  seekMs: number;
};

/** The slice containing move `m`: the slice with
 * startMove <= m < endMove. move == moves returns slices.length
 * (past the last slice); move == 0 returns 0 when slices exist. */
export function sliceForMove(data: SeekData, m: number): number {
  const slices = data.slices;
  if (!slices.length) return 0;
  if (m >= data.moves) return slices.length;
  let lo = 0, hi = slices.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = slices[mid];
    if (m < s.startMove) hi = mid - 1;
    else if (m >= s.endMove) lo = mid + 1;
    else return mid;
  }
  return Math.max(0, Math.min(slices.length - 1, lo));
}

/** Apply one slice's entries with a value array (news for forward,
 * olds for revert): the fast path (§6.5, V4.12 seek fix). Entries
 * within a slice arrive grouped by chunk (the recorder emits them
 * tile-major — 2–62 chunk runs per Kookabus slice, ~30k entries
 * per run), and 93.6% of consecutive columns differ by ≤256, so
 * the (column → row, col) resolution is tracked incrementally
 * instead of divided per entry: the previous column's (i, j) is
 * advanced by the delta, with a division only on the first entry
 * or a delta of ≥ nx (a tile jump — 0.4% of steps). The chunk's
 * planes are resolved once per chunk run. Semantics are identical
 * to the setGridEndpointValue loop (same stores, same throws) —
 * the seek-equivalence tests pin that, and the fast path is correct
 * for ANY entry order (a large delta just takes the division
 * fallback); the grouping only sets the speed. */
function applyEntriesFast(grid: SimGrid, e: PackedDeltaEntries, values: Float32Array): void {
  const cols = e.cols;
  const endpoints = e.endpoints;
  const n = cols.length;
  const nx = grid.nx;
  const chunks = grid.chunks;
  const chunksX = grid.chunksX;
  const tiers = grid.tiers;
  let cx = -1;
  let cy = -1;
  let chunkTier = 0;
  let planes: Float32Array[] = [];
  let prevCol = -1;
  let i = 0;
  let j = 0;
  for (let k = 0; k < n; k++) {
    const col = cols[k];
    const d = col - prevCol;
    if (prevCol < 0 || d >= nx || d <= -nx) {
      i = col % nx;
      j = (col / nx) | 0;
    } else {
      i += d;
      if (i >= nx) {
        i -= nx;
        j += 1;
      } else if (i < 0) {
        i += nx;
        j -= 1;
      }
    }
    prevCol = col;
    const ccx = i >> 8;
    const ccy = j >> 8;
    if (ccx !== cx || ccy !== cy) {
      cx = ccx;
      cy = ccy;
      const idx = cy * chunksX + cx;
      let chunk = chunks[idx];
      if (!chunk) {
        chunk = allocateChunk(grid, cx, cy, tiers[idx] as ChunkTier);
      }
      chunkTier = chunk.tier;
      planes = chunk.planes;
    }
    const endpoint = endpoints[k];
    const value = values[k];
    const localCol = ((j - (cy << 8)) << 8) + (i - (cx << 8));
    if (chunkTier === 0) {
      if (endpoint === 0) {
        if (value !== 0) {
          throw new Error(`setGridEndpointValue: Tier 0 chunk ${cy * chunksX + cx} lo0 is pinned at 0, cannot set ${value}`);
        }
        continue;
      }
      if (endpoint === 1) {
        planes[0][localCol] = value;
        continue;
      }
      throw new Error(`setGridEndpointValue: Tier 0 chunk ${cy * chunksX + cx} has no endpoint ${endpoint}`);
    }
    const plane = planes[endpoint];
    if (!plane) {
      throw new Error(`setGridEndpointValue: chunk ${cy * chunksX + cx} (tier ${chunkTier}) has no endpoint ${endpoint}`);
    }
    plane[localCol] = value;
  }
}

/** Apply one slice forward: every recorded (column, endpoint)
 * takes its post-slice value. Exact — the values are the Float32
 * values the sim wrote. The grid's tiers ARE the log's final
 * tier table (§6.4), so setGridEndpointValue allocates an
 * unallocated chunk at its final tier. */
export function applySliceForward(grid: SimGrid, slice: SeekSlice): void {
  applyEntriesFast(grid, slice.entries, slice.entries.news);
}

/** Revert one slice: every recorded (column, endpoint) takes its
 * pre-slice value. Exact, for the same reason. */
export function revertSlice(grid: SimGrid, slice: SeekSlice): void {
  applyEntriesFast(grid, slice.entries, slice.entries.olds);
}

/** The CPU re-simulator for seekTo: the interval oracle's range
 * driver, in cut order. */
function resimCpu(grid: SimGrid, prep: PreparedSim, startMove: number, endMove: number): void {
  simulateRangeIntervals(grid, prep.flat, prep.tools, startMove, endMove);
}

/** Seek the grid (mutated in place) from `state.move` to
 * `targetMove`. The grid must currently hold the stock after
 * `state.move` moves — the caller owns that invariant (a fresh
 * grid starts at move 0, the initial stock; a materialised grid
 * starts at its checkpoint's move). Returns what the seek did,
 * for diagnostics and latency measurement. At most one slice is
 * ever re-simulated; every other move crossed is a memory write
 * through the delta log. */
export function seekTo(
  data: SeekData,
  prep: PreparedSim,
  grid: SimGrid,
  state: SeekState,
  targetMove: number,
): SeekReport {
  const t0 = performance.now();
  const target = Math.max(0, Math.min(data.moves, Math.floor(targetMove)));
  const from = state.move;
  const rep: SeekReport = {
    targetMove: target, fromMove: from,
    resimulatedMoves: 0, appliedSlices: 0, revertedSlices: 0, snapshotSlice: -1, seekMs: 0,
  };
  if (target === from) {
    rep.seekMs = performance.now() - t0;
    return rep;
  }
  let cur = from;
  if (target > from) {
    // Forward: a snapshot ahead of `from` and at-or-before the
    // target jumps the grid straight there (§6.5) instead of
    // applying the whole log from `from` — restore it and step
    // forward from its move (at most SNAPSHOT_SLICE_INTERVAL
    // slices + one slice of re-simulation).
    const snap = snapshotAtOrBefore(data, target);
    if (snap && snap.move > from) {
      restoreSnapshotGrid(grid, data, snap);
      rep.snapshotSlice = snap.slice;
      cur = snap.move;
    }
  } else {
    // Backward: a snapshot at-or-before the target can be
    // cheaper than reverting every slice back — restore it and
    // step forward when it applies fewer whole slices than the
    // reverts would (the implicit empty grid at move 0 always
    // exists, so a jump back to 0 restores it and reverts
    // nothing). Otherwise revert as before.
    const snap = snapshotAtOrBefore(data, target);
    const snapSlice = snap ? snap.slice : -1;
    const applies = Math.max(0, sliceForMove(data, target) - snapSlice - 1);
    const reverts = sliceForMove(data, cur - 1) - sliceForMove(data, target) + 1;
    if (applies < reverts) {
      if (snap) {
        restoreSnapshotGrid(grid, data, snap);
        rep.snapshotSlice = snap.slice;
        cur = snap.move;
      } else {
        restoreEmptyGrid(grid, data);
        cur = 0;
      }
    }
  }
  if (cur < target) {
    // Forward: re-simulate to the end of the current slice, then
    // apply whole slices, then re-simulate within the target slice.
    // When `cur` sits exactly on a slice boundary and the whole
    // current slice is crossed, apply the slice's log entries
    // instead of re-simulating it — exact, and it avoids the
    // re-simulator's allocation + wall (V4.12 seek fix: the full
    // jump from move 0 used to re-simulate slice 0's 141 moves).
    const curSlice = sliceForMove(data, cur);
    if (curSlice < data.slices.length) {
      const s = data.slices[curSlice];
      const end = Math.min(s.endMove, target);
      if (end > cur) {
        if (cur === s.startMove && end === s.endMove) {
          applySliceForward(grid, s);
          rep.appliedSlices++;
        } else {
          rep.resimulatedMoves += end - cur;
          resimCpu(grid, prep, cur, end);
        }
        cur = end;
      }
    }
    while (cur < target) {
      const next = sliceForMove(data, cur);
      if (next >= data.slices.length) break;
      const s = data.slices[next];
      // A slice that does not advance cur (a target past the
      // last slice of a PARTIAL log — sliceForMove clamps a move
      // past the last slice's end back to that slice, V4.22):
      // stop instead of re-applying the same slice forever.
      // Unreachable on a complete log, where every slice crossed
      // advances cur to its endMove.
      if (s.endMove <= cur) break;
      if (s.endMove <= target) {
        applySliceForward(grid, s);
        rep.appliedSlices++;
        cur = s.endMove;
      } else {
        rep.resimulatedMoves += target - cur;
        resimCpu(grid, prep, cur, target);
        cur = target;
      }
    }
  } else if (cur > target) {
    // Backward: revert whole slices until the slice containing
    // the target, then re-simulate forward within that slice.
    while (cur > target) {
      const k = sliceForMove(data, cur - 1);
      const s = data.slices[k];
      revertSlice(grid, s);
      rep.revertedSlices++;
      cur = s.startMove;
    }
    if (cur < target) {
      rep.resimulatedMoves += target - cur;
      resimCpu(grid, prep, cur, target);
      cur = target;
    }
  }
  // The report says where the grid actually is (cur), never the
  // header's claim: on a view whose header lies past the computed
  // slices (a mid-build finishSeekBuilder view — moves claims the
  // total, the slices cover only the prefix), the forward loop
  // stops at the frontier and cur is the frontier, while target
  // still holds the header's claim. On a complete log cur ==
  // target always, so this changes nothing there.
  rep.targetMove = cur;
  state.move = cur;
  rep.seekMs = performance.now() - t0;
  return rep;
}

/** Seek the grid asynchronously, with a caller-provided
 * re-simulator for the at-most-one-slice re-simulation
 * (the GPU path: an engine method that uploads the slice's
 * chunks' planes, dispatches the slice's tiles, and reads back
 * — the layouts agree since both grids are at the final tiers,
 * and no bail is expected since the chunk is already at its
 * final tier). Without a resimulator, the CPU oracle re-sims
 * (the same path as seekTo). */
export async function seekToAsync(
  data: SeekData,
  prep: PreparedSim,
  grid: SimGrid,
  state: SeekState,
  targetMove: number,
  resim?: (grid: SimGrid, startMove: number, endMove: number) => Promise<void>,
): Promise<SeekReport> {
  const t0 = performance.now();
  const target = Math.max(0, Math.min(data.moves, Math.floor(targetMove)));
  const from = state.move;
  const rep: SeekReport = {
    targetMove: target, fromMove: from,
    resimulatedMoves: 0, appliedSlices: 0, revertedSlices: 0, snapshotSlice: -1, seekMs: 0,
  };
  const resimulate = async (start: number, end: number): Promise<void> => {
    if (resim) {
      await resim(grid, start, end);
    } else {
      resimCpu(grid, prep, start, end);
    }
  };
  if (target === from) {
    rep.seekMs = performance.now() - t0;
    return rep;
  }
  let cur = from;
  if (target > from) {
    // Forward: a snapshot ahead of `from` jumps the grid straight
    // there (§6.5) — same rule as seekTo.
    const snap = snapshotAtOrBefore(data, target);
    if (snap && snap.move > from) {
      restoreSnapshotGrid(grid, data, snap);
      rep.snapshotSlice = snap.slice;
      cur = snap.move;
    }
  } else {
    // Backward: a snapshot at-or-before the target can be cheaper
    // than reverting — same rule as seekTo (the implicit empty
    // grid at move 0 always exists).
    const snap = snapshotAtOrBefore(data, target);
    const snapSlice = snap ? snap.slice : -1;
    const applies = Math.max(0, sliceForMove(data, target) - snapSlice - 1);
    const reverts = sliceForMove(data, cur - 1) - sliceForMove(data, target) + 1;
    if (applies < reverts) {
      if (snap) {
        restoreSnapshotGrid(grid, data, snap);
        rep.snapshotSlice = snap.slice;
        cur = snap.move;
      } else {
        restoreEmptyGrid(grid, data);
        cur = 0;
      }
    }
  }
  if (cur < target) {
    const curSlice = sliceForMove(data, cur);
    if (curSlice < data.slices.length) {
      const s = data.slices[curSlice];
      const end = Math.min(s.endMove, target);
      if (end > cur) {
        if (cur === s.startMove && end === s.endMove) {
          // Slice boundary + whole slice crossed: apply the log
          // instead of re-simulating (same rule as seekTo).
          applySliceForward(grid, s);
          rep.appliedSlices++;
        } else {
          rep.resimulatedMoves += end - cur;
          await resimulate(cur, end);
        }
        cur = end;
      }
    }
    while (cur < target) {
      const next = sliceForMove(data, cur);
      if (next >= data.slices.length) break;
      const s = data.slices[next];
      // A slice that does not advance cur (a target past the
      // last slice of a PARTIAL log — sliceForMove clamps a move
      // past the last slice's end back to that slice, V4.22):
      // stop instead of re-applying the same slice forever.
      // Unreachable on a complete log, where every slice crossed
      // advances cur to its endMove.
      if (s.endMove <= cur) break;
      if (s.endMove <= target) {
        applySliceForward(grid, s);
        rep.appliedSlices++;
        cur = s.endMove;
      } else {
        rep.resimulatedMoves += target - cur;
        await resimulate(cur, target);
        cur = target;
      }
    }
  } else if (cur > target) {
    while (cur > target) {
      const k = sliceForMove(data, cur - 1);
      const s = data.slices[k];
      revertSlice(grid, s);
      rep.revertedSlices++;
      cur = s.startMove;
    }
    if (cur < target) {
      rep.resimulatedMoves += target - cur;
      await resimulate(cur, target);
      cur = target;
    }
  }
  // The report says where the grid actually is (cur), never the
  // header's claim — same rule as seekTo (a lying header past
  // the computed slices stops the forward loop at the frontier).
  rep.targetMove = cur;
  state.move = cur;
  rep.seekMs = performance.now() - t0;
  return rep;
}

/** Seek to a cut time (seconds): the first move whose start time
 * is at or past the time. Clamped to [0, frontier], where the
 * frontier is where the slices stop tiling contiguously from
 * move 0, capped at the header's moves claim. On an honest view
 * (a complete log, or partialSeekData's computed prefix) the
 * slices tile [0, moves) and the frontier IS moves, so nothing
 * changes there. On a lying view (a mid-build finishSeekBuilder
 * view — moves claims the total, the slices cover only the
 * prefix) a time past the prefix returns the frontier, never
 * the header's claim: the same honest-frontier rule seekTo's
 * report follows (v424seekhdr). Clamp, not refusal — seekTo
 * already accepts such a view and stops at the frontier, so a
 * time-based seek composed from moveAtTime + seekTo must not
 * throw where the move-based seek succeeds; corrupt logs are
 * refused at the parse boundary, where slices must tile
 * [0, moves) exactly. */
export function moveAtTime(data: SeekData, prep: PreparedSim, timeS: number): number {
  const t = Math.max(0, timeS);
  const times = prep.flat.timeAtMoveStart;
  let frontier = 0;
  for (const s of data.slices) {
    if (s.startMove !== frontier || s.endMove <= frontier) break;
    frontier = s.endMove;
  }
  const cap = Math.max(0, Math.min(data.moves, frontier));
  if (t >= prep.flat.totalSeconds) return cap;
  let lo = 0, hi = cap;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// ---------------------------------------------------------------- LRU cache

/** A bounded LRU of materialised grids, keyed by checkpoint move
 * (§6.5): the grid at a checkpoint is expensive to rebuild
 * (apply the log from the initial stock), so the caller caches
 * a few and reuses them. The cache holds the snapshots; the
 * caller mutates only CLONES (materializeGrid clones on return),
 * so a snapshot never goes stale.
 *
 * The cached clones are deliberately NOT pruned of solid-stock
 * chunks (cloneSimGrid, not cloneSimGridForSnapshot —
 * v426matgridprune decision): materializeGrid builds sparse
 * (restore + allocate-on-entry-touch, never prepass-seeded), so
 * a cached grid holds zero solid chunks — measured 0 solid B at
 * every container slice boundary, snapshots kept or stripped
 * (final grid 181 chunks / 47,448,064 B, solid 0) — and this
 * cache has no production caller today (the view/playback seek
 * their own grid via seekTo). Pruning would add an
 * O(allocated-planes) isSolidChunk scan to every store and hit
 * (container final grid, verifier warmup min-of-15: clone min
 * ~2.9–3.5 ms vs pruned-clone min ~4.4–7.8 ms, ~1.5–2.2×) for
 * exactly 0 B. Re-measure before pruning if a live
 * caller appears or legacy pre-snapprune snapshot files (the
 * one path that can carry solid chunks into a materialisation)
 * become a real source; the census pins in sim_seek.test.ts
 * ("materializeGrid cache solid census") flip RED then. */
export type SeekCache = {
  maxGrids: number;
  grids: Map<number, SimGrid>;
};

export function createSeekCache(maxGrids = 4): SeekCache {
  if (!(maxGrids >= 1)) {
    throw new Error("seek cache must hold at least 1 grid");
  }
  return { maxGrids, grids: new Map() };
}

/** The nearest checkpoint at or before a move (binary search —
 * the checkpoint list is sorted by move; the first checkpoint is
 * always move 0, so there is always one). */
export function checkpointAtOrBefore(data: SeekData, move: number): CheckpointEntry {
  const cps = data.checkpoints;
  let lo = 0, hi = cps.length - 1, best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cps[mid].move <= move) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return cps[best];
}

/** Materialise the grid at a checkpoint move (the checkpoint's
 * slice is applied from the initial stock — slices [0, slice]
 * inclusive — or from the nearest grid snapshot at or before it
 * (§6.5), so the materialisation applies at most
 * SNAPSHOT_SLICE_INTERVAL slices). Returns a grid the caller may
 * mutate; the cache keeps its own snapshot. A cache hit returns a
 * clone of the snapshot; a miss builds the grid, stores a clone in
 * the cache (evicting the least-recently-used snapshot past
 * maxGrids), and returns the built grid itself. */
export function materializeGrid(
  data: SeekData,
  prep: PreparedSim,
  cache: SeekCache,
  checkpointMove: number,
): SimGrid {
  const hit = cache.grids.get(checkpointMove);
  if (hit) {
    // Refresh the LRU order (a hit counts as use).
    cache.grids.delete(checkpointMove);
    cache.grids.set(checkpointMove, hit);
    return cloneSimGrid(hit);
  }
  const cp = data.checkpoints.find((c) => c.move === checkpointMove);
  if (!cp) {
    throw new Error(`materializeGrid: move ${checkpointMove} is not a checkpoint (checkpoints: ${data.checkpoints.map((c) => c.move).join(", ")})`);
  }
  const grid = createSimGrid(prep.stock, data.pitchMm, data.nx, data.ny);
  grid.tiers.set(data.tierTable);
  const snap = snapshotAtOrBefore(data, cp.move);
  let startSlice = 0;
  if (snap && snap.slice <= cp.slice) {
    restoreSnapshotGrid(grid, data, snap);
    startSlice = snap.slice + 1;
  }
  for (let i = startSlice; i <= cp.slice; i++) {
    applySliceForward(grid, data.slices[i]);
  }
  cache.grids.set(checkpointMove, cloneSimGrid(grid));
  while (cache.grids.size > cache.maxGrids) {
    const oldest = cache.grids.keys().next().value;
    if (oldest === undefined) break;
    cache.grids.delete(oldest);
  }
  return grid;
}

/** Seek to a target move from the nearest checkpoint at or
 * before it (§6.5): materialise the checkpoint grid (from the
 * LRU cache), then step with seekTo. Returns the grid (a fresh
 * clone — the caller owns it), the seek state at the target, and
 * the report. The re-simulation bound is still one slice: the
 * checkpoint sits on a slice boundary, so the step from the
 * checkpoint re-sims only within the target slice. `snapshotSlice`
 * is the slice index of the grid snapshot the materialisation
 * restored (-1 when it applied the log from the initial stock). */
export function seekToFromCheckpoint(
  data: SeekData,
  prep: PreparedSim,
  cache: SeekCache,
  targetMove: number,
): { grid: SimGrid; state: SeekState; report: SeekReport; snapshotSlice: number } {
  const cp = checkpointAtOrBefore(data, targetMove);
  const grid = materializeGrid(data, prep, cache, cp.move);
  const state: SeekState = { move: cp.move };
  const report = seekTo(data, prep, grid, state, targetMove);
  const snap = snapshotAtOrBefore(data, cp.move);
  return { grid, state, report, snapshotSlice: snap && snap.slice <= cp.slice ? snap.slice : -1 };
}

/** The async version of seekToFromCheckpoint (the GPU path):
 * the step's re-simulation uses the caller's resimulator. */
export async function seekToFromCheckpointAsync(
  data: SeekData,
  prep: PreparedSim,
  cache: SeekCache,
  targetMove: number,
  resim?: (grid: SimGrid, startMove: number, endMove: number) => Promise<void>,
): Promise<{ grid: SimGrid; state: SeekState; report: SeekReport; snapshotSlice: number }> {
  const cp = checkpointAtOrBefore(data, targetMove);
  const grid = materializeGrid(data, prep, cache, cp.move);
  const state: SeekState = { move: cp.move };
  const report = await seekToAsync(data, prep, grid, state, targetMove, resim);
  const snap = snapshotAtOrBefore(data, cp.move);
  return { grid, state, report, snapshotSlice: snap && snap.slice <= cp.slice ? snap.slice : -1 };
}

// ---------------------------------------------------------------- stock stats

export type StockStats = {
  /** Columns lowered below the stock top at least once. */
  columnsLowered: number;
  minHeightMm: number;
  maxHeightMm: number;
  /** Material removed, mm^3 (sum of (top - live material) * pitch^2). */
  volumeRemovedMm3: number;
  /** Fraction of the stock volume removed. */
  volumeFraction: number;
};

/** Stock state at the current seek position: a full-grid scan,
 * per chunk (the interval grid's live material per column is the
 * sum of its live interval lengths — a Tier 0 column holds
 * [0, hi0], a Tier 1 column [0, hi0] ∪ [lo1, topMm], a Tier 2+
 * column its slots' intervals; an unallocated chunk is solid
 * stock). The top per column is the highest live interval's hi.
 * (The scan is O(columns) — ~50-200 ms on the reference jobs —
 * so the CLI reports it once per seek, and the view does not call
 * it per frame.) */
export function stockStats(grid: SimGrid): StockStats {
  // Compare against the f32-rounded top: the grid stores
  // Float32(topMm), and a column reverted to its pre-slice value
  // reads Float32(topMm) — which is a hair BELOW the f64 topMm
  // (21.8 as f32 is 21.79999924), so a bare `h < topMm` counts
  // every untouched column as lowered. The sim writes f32 values,
  // so f32(topMm) is the exact "untouched" height.
  const top = Math.fround(grid.topMm);
  let lowered = 0;
  let min = Infinity, max = -Infinity;
  let removed = 0;
  for (let cy = 0; cy < grid.chunksY; cy++) {
    for (let cx = 0; cx < grid.chunksX; cx++) {
      const iv = readChunkIntervals(grid, cx, cy);
      const { planes, depth, tier } = iv;
      for (let lj = 0; lj < CHUNK_COLS; lj++) {
        const j = cy * CHUNK_COLS + lj;
        if (j >= grid.ny) break;
        for (let li = 0; li < CHUNK_COLS; li++) {
          const i = cx * CHUNK_COLS + li;
          if (i >= grid.nx) break;
          const lc = lj * CHUNK_COLS + li;
          let colTop: number;
          let present: number;
          if (!iv.allocated) {
            colTop = top;
            present = top;
          } else if (tier === 0) {
            colTop = planes[0][lc];
            present = colTop;
          } else {
            // The top is the highest live slot's hi; the live
            // material is the sum of the live intervals' lengths
            // (empty slots — lo > hi — contribute nothing).
            colTop = 0;
            present = 0;
            let foundTop = false;
            for (let s = depth - 1; s >= 0; s--) {
              const lo = planes[2 * s][lc];
              const hi = planes[2 * s + 1][lc];
              if (lo <= hi) {
                if (!foundTop) {
                  colTop = hi;
                  foundTop = true;
                }
                present += hi - lo;
              }
            }
          }
          if (colTop < top) lowered++;
          if (colTop < min) min = colTop;
          if (colTop > max) max = colTop;
          removed += top - present;
        }
      }
    }
  }
  const cellArea = grid.pitchMm * grid.pitchMm;
  const volumeRemoved = removed * cellArea;
  const stockVolume = grid.nx * grid.ny * cellArea * top;
  return {
    columnsLowered: lowered,
    minHeightMm: min,
    maxHeightMm: max,
    volumeRemovedMm3: volumeRemoved,
    volumeFraction: stockVolume > 0 ? volumeRemoved / stockVolume : 0,
  };
}

/** One endpoint value at a chunk's local column, with the
 * solid-stock / empty-slot reading for endpoints the chunk does
 * not store (an unallocated chunk reads as solid stock: slot 0
 * is [0, f32(topMm)], higher slots empty; an endpoint past an
 * allocated chunk's planes reads the empty convention) — the
 * same rule as gridEndpointValue (f32 top, v426snapprune),
 * inlined per chunk so the comparison does not redo the chunk
 * lookup per endpoint. */
function chunkEndpointValue(
  grid: SimGrid, chunk: ChunkPlanes | null, endpoint: number, localCol: number,
): number {
  const top = Math.fround(grid.topMm);
  if (!chunk) {
    if (endpoint === 0) return 0;
    if (endpoint === 1) return top;
    return endpoint % 2 === 0 ? top : 0;
  }
  if (chunk.tier === 0) {
    if (endpoint === 0) return 0;
    if (endpoint === 1) return chunk.planes[0][localCol];
    return endpoint % 2 === 0 ? top : 0;
  }
  const p = chunk.planes[endpoint];
  if (p) return p[localCol];
  return endpoint % 2 === 0 ? top : 0;
}

/** Exact grid equality (Float32 values element-wise): a seeked
 * grid must equal a fresh sim to the same move bit-for-bit. The
 * TIERS are not compared: a seek grid allocates at the log's
 * final tier table while a fresh sim allocates lazily, so a
 * chunk can sit at different tiers in the two grids and still
 * hold the same values (the extra planes are empty). What must
 * match is every ENDPOINT value — compared with the solid-stock
 * / empty-slot reading for endpoints a chunk does not store.
 * Endpoints past both chunks' stored planes read the empty
 * convention in both, so the comparison stops at the max stored
 * endpoint count.
 *
 * The HEADER SCALARS (pitchMm, topMm, x0, y0) are compared with
 * the f32-aware relative tolerance (headerScalarClose, 1e-6), not
 * exactly: the §6 log header stores them as f32, so a grid built
 * from a log carries 0.10000000149011612 where the sim grid holds
 * f64 0.1 — 1.49e-9 apart, over the old 1e-9 absolute bar — and a
 * strict comparison fails with no endpoint differing (the Kookabus
 * integrity replay failed exactly this way once the DS fix removed
 * the genuine endpoint difference). Same bar as the log-freshness
 * check. The endpoint values stay an EXACT comparison — a ULP
 * difference there is a real disagreement. */
export function gridsEqual(a: SimGrid, b: SimGrid): boolean {
  if (
    a.nx !== b.nx || a.ny !== b.ny ||
    !headerScalarClose(a.pitchMm, b.pitchMm) ||
    !headerScalarClose(a.topMm, b.topMm) ||
    !headerScalarClose(a.x0, b.x0) ||
    !headerScalarClose(a.y0, b.y0)
  ) return false;
  if (a.chunks.length !== b.chunks.length) return false;
  for (let idx = 0; idx < a.chunks.length; idx++) {
    const ca = a.chunks[idx];
    const cb = b.chunks[idx];
    if (!ca && !cb) continue;
    // The endpoint count: an allocated chunk stores
    // max(2, planes) endpoints (Tier 0 stores only hi0 but
    // endpoint 0 is the pinned bottom); an unallocated chunk
    // stores none, but its endpoints 0/1 are the solid-stock
    // values the other side must match.
    const epA = ca ? Math.max(2, ca.planes.length) : 2;
    const epB = cb ? Math.max(2, cb.planes.length) : 2;
    const maxEp = Math.max(epA, epB);
    for (let e = 0; e < maxEp; e++) {
      for (let lc = 0; lc < CHUNK_COLUMNS; lc++) {
        if (chunkEndpointValue(a, ca, e, lc) !== chunkEndpointValue(b, cb, e, lc)) return false;
      }
    }
  }
  return true;
}

// ---------------------------------------------------------------- file helpers (CLI only)

export async function writeDeltaLog(jobDir: string, data: SeekData): Promise<string> {
  const { mkdir, writeFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const dir = join(jobDir, "sim");
  await mkdir(dir, { recursive: true });
  const bytes = serializeSeekData(data);
  await writeFile(join(dir, "delta.bin"), bytes);
  return join(dir, "delta.bin");
}

/** The header fields the streaming writer needs up front (the
 * checkpoint count + the final tier table are known only at
 * finish, so they are patched then). */
export type DeltaLogHeader = {
  nx: number; ny: number; pitchMm: number; topMm: number; x0: number; y0: number;
  sliceCutSeconds: number; checkpointCutSeconds: number; moves: number;
  sliceCount: number; tierDigest: string;
};

/** A streaming delta-log writer: slices are written to disk as
 * they complete (per-slice flush), so a build never holds the
 * packed log + the serialized bytes at once. The header + tier
 * table are patched at finish (the final tiers + the checkpoint
 * count are known only then). The file layout is the §6 binary
 * format: fixed header (64 B) + tier table + per-slice records
 * + checkpoints — byte-identical to serializeSeekData's output. */
export class StreamingDeltaWriter {
  private offset: number;
  private constructor(
    private fh: FileHandle,
    private header: DeltaLogHeader,
    private tableBytes: number,
  ) {
    this.offset = FIXED_HEADER_BYTES + tableBytes;
  }

  /** Open the file and reserve the header + tier table (zeros —
   * patched at finish). Creates the parent dir. */
  static async open(filePath: string, header: DeltaLogHeader): Promise<StreamingDeltaWriter> {
    const { open, mkdir } = await import("node:fs/promises");
    const { dirname } = await import("node:path");
    await mkdir(dirname(filePath), { recursive: true });
    const fh = await open(filePath, "w");
    const tableBytes = tierTableBytes(header.nx, header.ny);
    const reserved = new Uint8Array(FIXED_HEADER_BYTES + tableBytes);
    await fh.write(reserved, 0, reserved.length, 0);
    return new StreamingDeltaWriter(fh, header, tableBytes);
  }

  /** Write one slice's record (20 B header + entries × 16 B) at
   * the current offset. */
  async writeSlice(
    slice: { startMove: number; endMove: number; startTimeS: number; endTimeS: number },
    entries: PackedDeltaEntries,
  ): Promise<void> {
    const buf = serializeSliceRecord(slice, entries);
    await this.fh.write(buf, 0, buf.length, this.offset);
    this.offset += buf.length;
  }

  /** Patch the header + tier table and append the checkpoints,
   * then close. Returns the total bytes written. */
  async finish(tierTable: Uint8Array, checkpoints: CheckpointEntry[]): Promise<number> {
    if (tierTable.length !== this.tableBytes) {
      throw new Error(
        `StreamingDeltaWriter: tier table is ${tierTable.length} bytes, expected ${this.tableBytes}`,
      );
    }
    const headerBuf = new Uint8Array(FIXED_HEADER_BYTES);
    writeFixedHeader(headerBuf, { ...this.header, checkpointCount: checkpoints.length });
    await this.fh.write(headerBuf, 0, headerBuf.length, 0);
    await this.fh.write(tierTable, 0, tierTable.length, FIXED_HEADER_BYTES);
    const cpBuf = new Uint8Array(checkpoints.length * CHECKPOINT_BYTES);
    const cpDv = new DataView(cpBuf.buffer);
    for (let i = 0; i < checkpoints.length; i++) {
      const off = i * CHECKPOINT_BYTES;
      cpDv.setUint32(off, checkpoints[i].move, true);
      cpDv.setFloat32(off + 4, checkpoints[i].time_s, true);
      cpDv.setInt32(off + 8, checkpoints[i].slice, true);
    }
    await this.fh.write(cpBuf, 0, cpBuf.length, this.offset);
    this.offset += cpBuf.length;
    const total = this.offset;
    await this.fh.close();
    return total;
  }
}

/** Serialize one slice's record (20 B header + entries × 16 B)
 * into its own buffer — the per-slice unit the streaming writer
 * writes. The same bytes serializeSeekData writes inline. */
export function serializeSliceRecord(
  slice: { startMove: number; endMove: number; startTimeS: number; endTimeS: number },
  entries: PackedDeltaEntries,
): Uint8Array {
  const n = entries.cols.length;
  const buf = new Uint8Array(SLICE_HEADER_BYTES + n * ENTRY_BYTES);
  const dv = new DataView(buf.buffer);
  dv.setUint32(0, slice.startMove, true);
  dv.setUint32(4, slice.endMove, true);
  dv.setFloat32(8, slice.startTimeS, true);
  dv.setFloat32(12, slice.endTimeS, true);
  dv.setUint32(16, n, true);
  for (let k = 0; k < n; k++) {
    const off = SLICE_HEADER_BYTES + k * ENTRY_BYTES;
    dv.setUint32(off, entries.cols[k], true);
    dv.setUint32(off + 4, entries.endpoints[k], true);
    dv.setFloat32(off + 8, entries.olds[k], true);
    dv.setFloat32(off + 12, entries.news[k], true);
  }
  return buf;
}

/** Write an in-memory SeekData to disk incrementally (one
 * positioned write per slice) — the same bytes as
 * serializeSeekData, without the whole-log allocation. The
 * verifier uses it: the packed log (443 MB for Kookabus) + a
 * 443 MB serialize buffer would peak at ~1 GB; the streaming
 * write peaks at the log + one slice. */
export async function writeDeltaLogStreaming(jobDir: string, data: SeekData): Promise<string> {
  const { join } = await import("node:path");
  const filePath = join(jobDir, DELTA_FILE);
  const writer = await StreamingDeltaWriter.open(filePath, {
    nx: data.nx, ny: data.ny, pitchMm: data.pitchMm, topMm: data.topMm,
    x0: data.x0, y0: data.y0, sliceCutSeconds: data.sliceCutSeconds,
    checkpointCutSeconds: data.checkpointCutSeconds, moves: data.moves,
    sliceCount: data.slices.length, tierDigest: data.tierDigest,
  });
  for (const s of data.slices) {
    await writer.writeSlice(s, s.entries);
  }
  await writer.finish(data.tierTable, data.checkpoints);
  return filePath;
}

/** Build the delta log straight to disk (the streaming build):
 * the slices are written per slice as they complete and dropped
 * from memory — the retained log is never held. Returns the build
 * stats + the checkpoint index for job.json (the file, format,
 * counts, tier digest, final tiers, checkpoints). The peak is
 * the grid + the recorder marks + one slice (the CPU build's
 * packed log is 443 MB for Kookabus; the streaming build holds
 * none of it). The returned stats' `bytes` is the file size. */
export async function buildSeekDataToFile(
  prep: PreparedSim,
  jobDir: string,
  opts: {
    checkpointCutSeconds?: number;
    signal?: AbortSignal | null;
    snapshotSliceInterval?: number;
    /** Called after each slice is written (sliceIndex, sliceCount)
     * — a progress hook (the bench samples peak RSS per slice). */
    onSlice?: (sliceIndex: number, sliceCount: number) => void;
  } = {},
): Promise<{ stats: BuildSeekStats; index: CheckpointIndex; bytes: number }> {
  const { join } = await import("node:path");
  const b = createSeekBuilder(prep, opts);
  const filePath = join(jobDir, DELTA_FILE);
  const digest = tierDigestFor(prep);
  // The header describes the manager's (prepass) grid — see
  // finishSeekBuilder. prep.grid is the stock grid, which can be
  // smaller than the grid the sim ran on (Kookabus).
  const g = b.manager.grid;
  const writer = await StreamingDeltaWriter.open(filePath, {
    nx: g.nx, ny: g.ny, pitchMm: g.pitchMm, topMm: g.topMm,
    x0: g.x0, y0: g.y0, sliceCutSeconds: SLICE_CUT_SECONDS,
    checkpointCutSeconds: b.checkpointCutSeconds, moves: prep.flat.moves.length,
    sliceCount: b.prepass.slices.length, tierDigest: digest,
  });
  // The slice headers (for the checkpoints) — the only per-slice
  // data retained (20 B per slice, not the entries). The snapshot
  // index entries (§6.5) are collected the same way.
  const sliceHeaders: { endMove: number; endTimeS: number }[] = [];
  const snapshotIndex: SnapshotIndexEntry[] = [];
  let sliceIndex = 0;
  for (;;) {
    const finished = stepSeekBuilder(b);
    // stepSeekBuilder pushed exactly one slice (or none, if the
    // build was already done) — write it, then drop it from
    // both the builder and the manager (the packed arrays are
    // freed for GC; the builder's counters already recorded the
    // counts).
    if (b.slices.length > 0) {
      const s = b.slices[b.slices.length - 1];
      await writer.writeSlice(s, s.entries);
      sliceHeaders.push({ endMove: s.endMove, endTimeS: s.endTimeS });
      b.manager.deltaEntries[sliceIndex] = emptyPackedEntries();
      sliceIndex++;
      b.slices.length = 0;
      if (opts.onSlice) opts.onSlice(sliceIndex, b.prepass.slices.length);
    }
    // Grid snapshots (§6.5): stepSeekBuilder captured one at this
    // slice boundary (every snapshotSliceInterval slices + the
    // final slice) — write it out and drop it, so the streaming
    // build never retains more than one snapshot grid (~20 MB for
    // Kookabus) in memory.
    if (b.snapshots.length > 0) {
      for (const snap of b.snapshots) {
        await writeGridSnapshotFile(jobDir, snap, digest);
        snapshotIndex.push({
          slice: snap.slice, move: snap.move,
          file: snapshotFileName(snap.slice), bytes: snapshotBytes(snap.grid),
        });
      }
      b.snapshots.length = 0;
    }
    if (finished) break;
  }
  const tierTable = new Uint8Array(b.manager.grid.tiers);
  const checkpoints = buildCheckpoints(
    sliceHeaders, b.checkpointCutSeconds, prep.flat.totalSeconds, prep.flat.moves.length,
  );
  const bytes = await writer.finish(tierTable, checkpoints);
  const stats: BuildSeekStats = {
    movesSimulated: prep.flat.moves.length,
    loweredWrites: b.loweredWrites,
    slices: sliceIndex,
    entries: b.entries,
    checkpoints: checkpoints.length,
    bytes,
    buildMs: performance.now() - b.t0,
  };
  const index: CheckpointIndex = {
    file: DELTA_FILE,
    format: DELTA_FORMAT_VERSION,
    slice_cut_seconds: SLICE_CUT_SECONDS,
    checkpoint_cut_seconds: b.checkpointCutSeconds,
    slices: sliceIndex,
    bytes,
    moves: prep.flat.moves.length,
    tier_digest: digest,
    final_tiers: tierSummaryFromTable(tierTable),
    checkpoints: checkpoints.map((c) => ({ ...c })),
    snapshots: snapshotIndex,
  };
  return { stats, index, bytes };
}

/** Synchronous streaming build to a seekable sink (the
 * verifier's path): slices are written as they complete and
 * dropped, snapshots go to the caller's onSnapshot, and the
 * retained log is never held — Kookabus's log is 73.5M entries
 * (1.18 GB packed), which OOM'd the in-memory envelope build
 * solo. The sink receives the reserved header space first
 * (write), then one record per slice (write), then the
 * checkpoints (write), and finally the header + tier table
 * patched in at offset 0 (writeAt) — the same bytes
 * serializeSeekData/buildSeekDataToFile produce. Returns the
 * stats, the checkpoint list, the tier table and the log
 * grid's dims (the replay grid's frame). */
export function buildSeekDataToSink(
  prep: PreparedSim,
  opts: {
    checkpointCutSeconds?: number;
    signal?: AbortSignal | null;
    snapshotSliceInterval?: number;
    onSnapshot?: (snap: GridSnapshot) => void;
  },
  sink: { write: (buf: Uint8Array) => void; writeAt: (buf: Uint8Array, pos: number) => void },
): {
  stats: BuildSeekStats;
  checkpoints: CheckpointEntry[];
  tierTable: Uint8Array;
  tierDigest: string;
  grid: { nx: number; ny: number; pitchMm: number; topMm: number; x0: number; y0: number };
  bytes: number;
} {
  const b = createSeekBuilder(prep, opts);
  const digest = tierDigestFor(prep);
  const g = b.manager.grid;
  const headerLen = headerBytes(g.nx, g.ny);
  sink.write(new Uint8Array(headerLen));
  let bytes = headerLen;
  const sliceHeaders: { endMove: number; endTimeS: number }[] = [];
  let sliceIndex = 0;
  for (;;) {
    const finished = stepSeekBuilder(b);
    if (b.slices.length > 0) {
      const slice = b.slices[b.slices.length - 1]!;
      const record = serializeSliceRecord(slice, slice.entries);
      sink.write(record);
      bytes += record.length;
      sliceHeaders.push({ endMove: slice.endMove, endTimeS: slice.endTimeS });
      b.manager.deltaEntries[sliceIndex] = emptyPackedEntries();
      sliceIndex++;
      b.slices.length = 0;
    }
    if (finished) break;
  }
  const tierTable = new Uint8Array(b.manager.grid.tiers);
  const checkpoints = buildCheckpoints(
    sliceHeaders, b.checkpointCutSeconds, prep.flat.totalSeconds, prep.flat.moves.length,
  );
  const cpBuf = new Uint8Array(checkpoints.length * CHECKPOINT_BYTES);
  const cpDv = new DataView(cpBuf.buffer);
  checkpoints.forEach((cp, i) => {
    const off = i * CHECKPOINT_BYTES;
    cpDv.setUint32(off, cp.move, true);
    cpDv.setFloat32(off + 4, cp.time_s, true);
    cpDv.setInt32(off + 8, cp.slice, true);
  });
  sink.write(cpBuf);
  bytes += cpBuf.length;
  const head = new Uint8Array(headerLen);
  writeFixedHeader(head, {
    nx: g.nx, ny: g.ny, pitchMm: g.pitchMm, topMm: g.topMm,
    x0: g.x0, y0: g.y0, sliceCutSeconds: SLICE_CUT_SECONDS,
    checkpointCutSeconds: b.checkpointCutSeconds, moves: prep.flat.moves.length,
    sliceCount: sliceIndex, checkpointCount: checkpoints.length,
    tierDigest: digest,
  });
  head.set(tierTable, FIXED_HEADER_BYTES);
  sink.writeAt(head, 0);
  return {
    stats: {
      movesSimulated: prep.flat.moves.length,
      loweredWrites: b.loweredWrites,
      slices: sliceIndex,
      entries: b.entries,
      checkpoints: checkpoints.length,
      bytes,
      buildMs: performance.now() - b.t0,
    },
    checkpoints,
    tierTable,
    tierDigest: digest,
    grid: { nx: g.nx, ny: g.ny, pitchMm: g.pitchMm, topMm: g.topMm, x0: g.x0, y0: g.y0 },
    bytes,
  };
}

/** Replay a delta log from a random-access reader into a grid
 * (the verifier's materialisation): slice records are read in
 * chunks and their NEW values applied, never retaining the
 * log. The grid must be the log header's frame with its tier
 * table set. Same validation as the file parser (magic,
 * format, dims, slice tiling, entry bounds, trailing bytes) —
 * a corrupt log is refused, never applied. */
export function replayDeltaLog(
  readAt: (buf: Uint8Array, pos: number) => void,
  size: number,
  grid: SimGrid,
): void {
  if (size < FIXED_HEADER_BYTES) {
    throw new Error(`delta log is ${size} bytes, shorter than the ${FIXED_HEADER_BYTES}-byte fixed header`);
  }
  const head = new Uint8Array(FIXED_HEADER_BYTES);
  readAt(head, 0);
  const dv = new DataView(head.buffer);
  const magic = new TextDecoder().decode(head.slice(0, 8));
  if (magic !== DELTA_MAGIC) {
    throw new Error(`delta log has bad magic ${JSON.stringify(magic)}, expected ${JSON.stringify(DELTA_MAGIC)}`);
  }
  const format = dv.getUint32(8, true);
  if (format !== DELTA_FORMAT_VERSION) {
    throw new Error(`delta log format ${format} is not supported (this build reads ${DELTA_FORMAT_VERSION})`);
  }
  const nx = dv.getUint32(12, true);
  const ny = dv.getUint32(16, true);
  if (nx !== grid.nx || ny !== grid.ny) {
    throw new Error(`delta log grid ${nx}x${ny} does not match the replay grid ${grid.nx}x${grid.ny}`);
  }
  const moves = dv.getUint32(44, true);
  const sliceCount = dv.getUint32(48, true);
  const checkpointCount = dv.getUint32(52, true);
  let pos = headerBytes(nx, ny);
  if (pos > size) throw new Error("delta log is truncated inside its tier table");
  const scratch = new Uint8Array(1 << 22);
  const sliceHead = new Uint8Array(SLICE_HEADER_BYTES);
  const sliceDv = new DataView(sliceHead.buffer);
  const maxCol = nx * ny;
  let expectMove = 0;
  for (let si = 0; si < sliceCount; si++) {
    if (pos + SLICE_HEADER_BYTES > size) {
      throw new Error(`delta log is truncated inside slice ${si}'s header`);
    }
    readAt(sliceHead, pos);
    const startMove = sliceDv.getUint32(0, true);
    const endMove = sliceDv.getUint32(4, true);
    const entryCount = sliceDv.getUint32(16, true);
    pos += SLICE_HEADER_BYTES;
    if (startMove !== expectMove || endMove <= startMove || endMove > moves) {
      throw new Error(`delta log slice ${si} has moves [${startMove}, ${endMove}) — expected a slice starting at ${expectMove}`);
    }
    const entryBytes = entryCount * ENTRY_BYTES;
    if (pos + entryBytes > size) {
      throw new Error(`delta log is truncated inside slice ${si}'s entries`);
    }
    const chunkEntries = scratch.length / ENTRY_BYTES;
    for (let base = 0; base < entryCount; base += chunkEntries) {
      const count = Math.min(chunkEntries, entryCount - base);
      const raw = scratch.subarray(0, count * ENTRY_BYTES);
      readAt(raw, pos + base * ENTRY_BYTES);
      const u32 = new Uint32Array(raw.buffer, raw.byteOffset, count * 4);
      const f32 = new Float32Array(raw.buffer, raw.byteOffset, count * 4);
      const cols = new Uint32Array(count);
      const endpoints = new Uint32Array(count);
      const news = new Float32Array(count);
      for (let k = 0; k < count; k++) {
        const col = u32[k * 4];
        const endpoint = u32[k * 4 + 1];
        if (col >= maxCol) {
          throw new Error(`delta log slice ${si} entry ${base + k} names column ${col} outside the ${maxCol}-column grid`);
        }
        if (endpoint > 15) {
          throw new Error(`delta log slice ${si} entry ${base + k} has endpoint ${endpoint} (max 15)`);
        }
        cols[k] = col;
        endpoints[k] = endpoint;
        news[k] = f32[k * 4 + 3];
      }
      applyEntriesFast(grid, { cols, endpoints, olds: news, news }, news);
    }
    expectMove = endMove;
    pos += entryBytes;
  }
  if (expectMove !== moves) {
    throw new Error(`delta log slices end at move ${expectMove}, expected ${moves}`);
  }
  pos += checkpointCount * CHECKPOINT_BYTES;
  if (pos !== size) {
    throw new Error(`delta log has ${size - pos} trailing bytes after its checkpoint list`);
  }
}

export async function readDeltaLog(jobDir: string): Promise<Uint8Array | null> {
  const { readFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  try {
    const buf = await readFile(join(jobDir, DELTA_FILE));
    return new Uint8Array(buf);
  } catch {
    return null;
  }
}

/** Parse a delta log straight from its file, without ever holding
 * the whole raw file in memory (V4.12 seek fix): the file is read
 * slice by slice into one reusable scratch buffer, and each slice's
 * entries are transposed into their SoA arrays with typed-array
 * views (no DataView calls, no Buffer copy). The peak during the
 * load is the parsed data (~1.17 GB for Kookabus) plus the largest
 * slice's raw bytes (~40 MB), not the raw file twice over — the
 * readFileSync + new Uint8Array path peaks at ~2.3 GB. Same format
 * and same validation as parseSeekData (magic, format, dims, tier
 * range, slice tiling, entry bounds, endpoint range, trailing
 * bytes) — a corrupt log is refused, never applied. Throws on a
 * missing file (ENOENT) or a corrupt one; loadSeekDataFromFile
 * turns both into null (the CLI rebuilds). */
export async function parseSeekDataFromFile(filePath: string): Promise<SeekData> {
  const { open } = await import("node:fs/promises");
  const fh = await open(filePath, "r");
  try {
    const size = (await fh.stat()).size;
    const readAt = async (buf: Uint8Array, pos: number): Promise<void> => {
      let off = 0;
      while (off < buf.length) {
        const { bytesRead } = await fh.read(buf, off, buf.length - off, pos + off);
        if (bytesRead === 0) throw new Error(`delta log is truncated at byte ${pos + off} (file is ${size} bytes)`);
        off += bytesRead;
      }
    };
    if (size < FIXED_HEADER_BYTES) {
      throw new Error(`delta log is ${size} bytes, shorter than the ${FIXED_HEADER_BYTES}-byte fixed header`);
    }
    const head = new Uint8Array(FIXED_HEADER_BYTES);
    await readAt(head, 0);
    const dv = new DataView(head.buffer);
    const magic = new TextDecoder().decode(head.slice(0, 8));
    if (magic === "MLDXFDL1") {
      throw new Error(
        "delta log is format v1 (magic MLDXFDL1) — v1 logs are not supported, rebuild the log (`camwise sim --verify`)",
      );
    }
    if (magic !== DELTA_MAGIC) {
      throw new Error(`delta log has bad magic ${JSON.stringify(magic)}, expected ${JSON.stringify(DELTA_MAGIC)}`);
    }
    const format = dv.getUint32(8, true);
    if (format !== DELTA_FORMAT_VERSION) {
      throw new Error(`delta log format ${format} is not supported (this build reads ${DELTA_FORMAT_VERSION})`);
    }
    const nx = dv.getUint32(12, true);
    const ny = dv.getUint32(16, true);
    const pitchMm = dv.getFloat32(20, true);
    const topMm = dv.getFloat32(24, true);
    const x0 = dv.getFloat32(28, true);
    const y0 = dv.getFloat32(32, true);
    const sliceCutSeconds = dv.getFloat32(36, true);
    const checkpointCutSeconds = dv.getFloat32(40, true);
    const moves = dv.getUint32(44, true);
    const sliceCount = dv.getUint32(48, true);
    const checkpointCount = dv.getUint32(52, true);
    const tierDigest = dv.getBigUint64(56, true).toString(16).padStart(16, "0");
    if (nx <= 0 || ny <= 0 || !(pitchMm > 0) || !(topMm > 0)) {
      throw new Error(`delta log has impossible grid dims (nx=${nx} ny=${ny} pitch=${pitchMm} top=${topMm})`);
    }
    const tableBytes = tierTableBytes(nx, ny);
    if (FIXED_HEADER_BYTES + tableBytes > size) {
      throw new Error("delta log is truncated inside its tier table");
    }
    const tierTable = new Uint8Array(tableBytes);
    await readAt(tierTable, FIXED_HEADER_BYTES);
    for (let k = 0; k < tierTable.length; k++) {
      if (tierTable[k] > 8) {
        throw new Error(`delta log tier table chunk ${k} has tier ${tierTable[k]} (max 8)`);
      }
    }
    let pos = headerBytes(nx, ny);
    const slices: SeekSlice[] = [];
    let expectMove = 0;
    // One fixed scratch buffer for raw entries, transposed in
    // chunks: growing it to the largest slice (Kookabus ~2.47M
    // entries, capacity doubled to 64 MB) pinned that capacity
    // for the whole parse, on top of the parsed SoA. The
    // transpose reads through Uint32/Float32 views — the
    // on-disk entry is [u32 col, u32 endpoint, f32 old, f32
    // new], four words, so the SoA arrays are the even/odd
    // words of the two views. Validation order (first bad
    // entry) is unchanged.
    const scratch = new Uint8Array(1 << 22);
    const sliceHead = new Uint8Array(SLICE_HEADER_BYTES);
    const sliceDv = new DataView(sliceHead.buffer);
    for (let si = 0; si < sliceCount; si++) {
      if (pos + SLICE_HEADER_BYTES > size) {
        throw new Error(`delta log is truncated inside slice ${si}'s header`);
      }
      await readAt(sliceHead, pos);
      const startMove = sliceDv.getUint32(0, true);
      const endMove = sliceDv.getUint32(4, true);
      const startTimeS = sliceDv.getFloat32(8, true);
      const endTimeS = sliceDv.getFloat32(12, true);
      const entryCount = sliceDv.getUint32(16, true);
      pos += SLICE_HEADER_BYTES;
      if (startMove !== expectMove || endMove <= startMove || endMove > moves) {
        throw new Error(`delta log slice ${si} has moves [${startMove}, ${endMove}) — expected a slice starting at ${expectMove}`);
      }
      const entryBytes = entryCount * ENTRY_BYTES;
      if (pos + entryBytes > size) {
        throw new Error(`delta log is truncated inside slice ${si}'s entries`);
      }
      const cols = new Uint32Array(entryCount);
      const endpoints = new Uint32Array(entryCount);
      const olds = new Float32Array(entryCount);
      const news = new Float32Array(entryCount);
      const maxCol = nx * ny;
      const chunkEntries = scratch.length / ENTRY_BYTES;
      for (let base = 0; base < entryCount; base += chunkEntries) {
        const count = Math.min(chunkEntries, entryCount - base);
        const raw = scratch.subarray(0, count * ENTRY_BYTES);
        await readAt(raw, pos + base * ENTRY_BYTES);
        const u32 = new Uint32Array(raw.buffer, raw.byteOffset, count * 4);
        const f32 = new Float32Array(raw.buffer, raw.byteOffset, count * 4);
        for (let k = 0; k < count; k++) {
          const col = u32[k * 4];
          const endpoint = u32[k * 4 + 1];
          if (col >= maxCol) {
            throw new Error(`delta log slice ${si} entry ${base + k} names column ${col} outside the ${maxCol}-column grid`);
          }
          if (endpoint > 15) {
            throw new Error(`delta log slice ${si} entry ${base + k} has endpoint ${endpoint} (max 15)`);
          }
          cols[base + k] = col;
          endpoints[base + k] = endpoint;
          olds[base + k] = f32[k * 4 + 2];
          news[base + k] = f32[k * 4 + 3];
        }
      }
      slices.push({ startMove, endMove, startTimeS, endTimeS, entries: { cols, endpoints, olds, news } });
      expectMove = endMove;
      pos += entryBytes;
    }
    if (expectMove !== moves) {
      throw new Error(`delta log slices end at move ${expectMove}, expected ${moves}`);
    }
    if (pos + checkpointCount * CHECKPOINT_BYTES > size) {
      throw new Error("delta log is truncated inside its checkpoint list");
    }
    const checkpoints: CheckpointEntry[] = [];
    const cpBuf = new Uint8Array(checkpointCount * CHECKPOINT_BYTES);
    await readAt(cpBuf, pos);
    const cpDv = new DataView(cpBuf.buffer);
    for (let i = 0; i < checkpointCount; i++) {
      checkpoints.push({
        move: cpDv.getUint32(i * CHECKPOINT_BYTES, true),
        time_s: cpDv.getFloat32(i * CHECKPOINT_BYTES + 4, true),
        slice: cpDv.getInt32(i * CHECKPOINT_BYTES + 8, true),
      });
    }
    pos += checkpointCount * CHECKPOINT_BYTES;
    if (pos !== size) {
      throw new Error(`delta log has ${size - pos} trailing bytes after its checkpoint list`);
    }
    const totalSeconds = checkpoints.length ? checkpoints[checkpoints.length - 1].time_s : 0;
    return {
      format: 2, nx, ny, pitchMm, topMm, x0, y0,
      sliceCutSeconds, checkpointCutSeconds,
      moves, totalSeconds, slices, checkpoints,
      tierDigest, tierTable,
      bytes: size,
      snapshots: [],
    };
  } finally {
    await fh.close();
  }
}

/** f32-storage-aware scalar comparison for log headers: the header
 * stores pitch/top as f32, so a stored value differs from the f64
 * sim value by the f32 rounding — 1.5e-9 at 0.1 mm pitch, over
 * the old 1e-9 absolute bar, which rejected every 0.1 mm-pitch
 * log as stale (the Kookabus stock-grid log: prep 0.1 vs stored
 * f32(0.1)). A relative 1e-6 bar covers the f32 error (~6e-8
 * relative) with 10x margin at any pitch the doubler produces,
 * and still rejects a genuinely different pitch (the doubler
 * steps by 2x, six orders above the bar). */
function headerScalarClose(stored: number, sim: number): boolean {
  return Math.abs(stored - sim) <= 1e-6 * Math.max(1, Math.abs(sim));
}

/** The freshness rule both loaders share: dims / pitch / top /
 * stock origin / move count / tier digest must match the prepared
 * sim. The digest covers move content (tierDigestFor), so a
 * same-count edit stales the log; the origin terms cover the same
 * moves on a shifted stock (the log's columns would land offset —
 * the origin is stock-derived identically for the stock grid and
 * the prepass grid the log was built on, so a legit log matches). */
function seekDataFreshFor(prep: PreparedSim, data: SeekData): boolean {
  const g = prep.grid;
  return (
    data.nx === g.nx && data.ny === g.ny &&
    headerScalarClose(data.pitchMm, g.pitchMm) &&
    headerScalarClose(data.topMm, g.topMm) &&
    headerScalarClose(data.x0, g.x0) &&
    headerScalarClose(data.y0, g.y0) &&
    data.moves === prep.flat.moves.length &&
    data.tierDigest === tierDigestFor(prep)
  );
}

/** Load a delta log from its file for a prepared sim, or null when
 * it is absent, corrupt, or stale (seekDataFreshFor). The
 * streaming parse keeps the load peak at the parsed data plus one
 * slice's raw bytes. */
export async function loadSeekDataFromFile(prep: PreparedSim, filePath: string): Promise<SeekData | null> {
  let data: SeekData;
  try {
    data = await parseSeekDataFromFile(filePath);
  } catch {
    return null;
  }
  return seekDataFreshFor(prep, data) ? data : null;
}

/** Load a delta log for a prepared sim, or null when it is absent
 * or stale (seekDataFreshFor — a log built for different
 * toolpaths is refused, never silently applied). */
export function loadSeekDataIfFresh(prep: PreparedSim, bytes: Uint8Array | null): SeekData | null {
  if (!bytes) return null;
  let data: SeekData;
  try {
    data = parseSeekData(bytes);
  } catch {
    return null;
  }
  return seekDataFreshFor(prep, data) ? data : null;
}

/** Build seek data for a job object (the CLI path): prepare the
 * sim from the job + geometry bounds, then build. The caller owns
 * the geometry bounds (the verifier's loadJobGeometry). */
export function buildSeekDataForJob(
  job: Record<string, unknown>,
  geomBounds?: { x_min: number; x_max: number; y_min: number; y_max: number } | null,
): { data: SeekData; stats: BuildSeekStats; prep: PreparedSim } {
  const prep = prepareSim(job, geomBounds);
  const { data, stats } = buildSeekData(prep);
  return { data, stats, prep };
}
