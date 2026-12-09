// execution/sim_playback_gpu.ts — V4.22 GPU-engine progressive sim playback.
//
// The viewer plays while the GPU sim computes: the session renders
// up to the computed slice and plays from slice 0 while later
// slices compute; the playhead cannot pass the computed frontier
// (a seek ahead is held at the frontier, never silently wrong); a
// slice completing extends the frontier live. The CPU session
// (sim_playback.ts) is the template — this is the same contract
// driven by the GPU slice engine instead of the CPU slice engine.
//
// The GPU difference is the tiers. The CPU engine never bails, so
// its seed tiers are its final tiers from step 0 and the session
// grid built at them stays valid. The GPU engine upgrades chunk
// tiers on bails mid-run (upgradeChunk, sim_gpu_v2.ts), so a seek
// grid built at the manager's mid-run tier table goes stale: a
// slice's entries recorded after an upgrade reference endpoints
// the old-tier grid has no planes for, and applyEntriesFast throws
// ("has no endpoint N"). The session therefore syncs its seek grid
// to the LIVE tiers after every slice (stepPlaybackGpu): each chunk
// whose tier rose is promoted in the session grid (promoteChunk
// preserves the chunk's intervals per column — the represented
// heights are unchanged, so the playhead state stays exact), and
// an unallocated chunk's tiers entry is synced so its first
// allocation lands at the new tier. The partial view's tierTable is
// the live manager tiers for the same reason. Promotion is one-way,
// never demotes — the session grid only ever climbs.
//
// The second GPU difference is the re-simulator. The session seeks
// on the CPU (seekTo / resimCpu) while building, never on the
// device: resimSlice uploads the seek grid's planes into the
// device's planes buffer and dispatches, which MUTATES the
// engine's device state — a mid-build GPU resim would corrupt the
// next slice's dispatch (its recorded `old` values would be
// playhead-state, not post-frontier state). The GPU resim stays a
// finished-log operation (seekToAsync + resimSlice, as the GPU
// seek test uses it — engine to completion first, then seek).
// The session touches the device only through runSlice, so the
// engine's device state stays pristine for the whole build.
//
// Correctness anchors (the GPU engine's two bars, exactly as
// sim_gpu_v2.test.ts "GPU seek: slice boundary + mid-slice"
// states them): a slice-boundary playhead is bit-identical
// (gridsEqual) to the GPU engine's own boundary grid; a mid-slice
// playhead is banded 0/0 vs a fresh CPU sim of [0, playhead) —
// the f32-vs-f64 ULP noise makes bit-identity unachievable
// mid-slice, as the existing GPU seek test already accepts.
//
// The session owns the GPU engine handle (created from the
// caller's device): disposeGpuPlayback destroys the device buffers.
// The caller owns the device itself (acquireDawn / requestGpuDevice)
// and disposes it after the session.

import { cloneSimGridForSnapshot, createSimGrid, promoteChunk, type ChunkTier, type SimGrid } from "./sim_grid.ts";
import type { PreparedSim } from "./sim.ts";
import { runPrepass, SLICE_CUT_SECONDS, type PrepassResult } from "./sim_prepass.ts";
import { createGpuSliceEngine, type GpuSliceEngineHandle } from "./sim_gpu_v2.ts";
import {
  createSliceManager,
  emptyPackedEntries,
  sliceRunResult,
  stepSliceAsync,
  type SliceManager,
  type SliceRunResult,
} from "./sim_slices.ts";
import {
  buildCheckpoints,
  buildSeekDataFromManager,
  CHECKPOINT_CUT_SECONDS,
  createSeekState,
  seekTo,
  serializedSize,
  SNAPSHOT_SLICE_INTERVAL,
  tierDigestFor,
  type GridSnapshot,
  type SeekData,
  type SeekReport,
  type SeekSlice,
  type SeekState,
} from "./sim_seek.ts";
import type {
  PlaybackAdvanceReport,
  PlaybackSeekReport,
  PlaybackStatus,
} from "./sim_playback.ts";

/** One GPU progressive playback session: a GPU sim computing
 * slice by slice, a playhead moving through the computed prefix,
 * and the frontier between them. */
export type GpuProgressivePlayback = {
  prep: PreparedSim;
  prepass: PrepassResult;
  /** The GPU engine handle (owns the device buffers). */
  handle: GpuSliceEngineHandle;
  /** The slice manager driving the GPU engine. */
  manager: SliceManager;
  /** The viewer grid: the stock at the playhead move. Its chunks
   * are promoted to the live tiers as bails land (see the header). */
  grid: SimGrid;
  /** The playhead: moves [0, state.move) are applied to grid. */
  state: SeekState;
  /** Total moves of the job (the build's end, not the frontier). */
  totalMoves: number;
  /** Total slices of the job. */
  totalSlices: number;
  /** Bails resolved so far (chunk tier upgrades during computed
   * slices). */
  bailsResolved: number;
  checkpointCutSeconds: number;
  /** Grid snapshots (§6.5) captured during the run, in slice
   * order — the partial view carries them so a seek within the
   * frontier restores the nearest snapshot instead of applying
   * every computed slice (the CPU session's builder.snapshots). */
  snapshots: GridSnapshot[];
  snapshotSliceInterval: number;
  disposed: boolean;
};

/** The playback status: where the playhead is, where the computed
 * frontier is, whether the sim is done, and how many bails the
 * run has resolved (chunk tier upgrades so far). */
export type GpuPlaybackStatus = PlaybackStatus & {
  bailsResolved: number;
};

/** Create a GPU playback session for a prepared sim + a WebGPU
 * device (acquired by the caller — acquireDawn in tests, the
 * view's requestGpuDevice in the browser). Nothing is computed
 * yet: the frontier is at move 0 and the grid is the initial
 * stock. `opts.prepass` takes a caller-built pre-pass (the bail
 * tests' seedTierCap hook); otherwise the pre-pass runs here. */
export function createGpuProgressivePlayback(
  prep: PreparedSim,
  device: GPUDevice,
  opts: { checkpointCutSeconds?: number; prepass?: PrepassResult; snapshotSliceInterval?: number } = {},
): GpuProgressivePlayback {
  const checkpointCutSeconds = opts.checkpointCutSeconds ?? CHECKPOINT_CUT_SECONDS;
  if (!(checkpointCutSeconds > 0)) {
    throw new Error("checkpoint interval must be positive seconds");
  }
  const snapshotSliceInterval = opts.snapshotSliceInterval ?? SNAPSHOT_SLICE_INTERVAL;
  if (!(snapshotSliceInterval >= 1) || !Number.isInteger(snapshotSliceInterval)) {
    throw new Error("snapshot slice interval must be a positive integer");
  }
  const prepass = opts.prepass ?? runPrepass(prep);
  const handle = createGpuSliceEngine(prepass, device);
  const manager = createSliceManager(prep, prepass, handle.engine);
  const g = manager.grid;
  const grid = createSimGrid(prep.stock, g.pitchMm, g.nx, g.ny);
  grid.tiers.set(g.tiers);
  return {
    prep,
    prepass,
    handle,
    manager,
    grid,
    state: createSeekState(),
    totalMoves: prep.flat.moves.length,
    totalSlices: prepass.slices.length,
    bailsResolved: 0,
    checkpointCutSeconds,
    snapshots: [],
    snapshotSliceInterval,
    disposed: false,
  };
}

/** The computed frontier, in moves (the end of the last computed
 * slice, 0 before the first slice). */
function frontierMove(p: GpuProgressivePlayback): number {
  const i = p.manager.nextSlice;
  return i === 0 ? 0 : p.prepass.slices[i - 1].endMove;
}

/** The computed frontier, in cut seconds. */
function frontierTimeS(p: GpuProgressivePlayback): number {
  const i = p.manager.nextSlice;
  return i === 0 ? 0 : p.prepass.slices[i - 1].endTimeS;
}

/** Read the playback status (playhead, frontier, completion,
 * bails resolved). */
export function playbackStatusGpu(p: GpuProgressivePlayback): GpuPlaybackStatus {
  return {
    playheadMove: p.state.move,
    frontierMove: frontierMove(p),
    frontierSlice: p.manager.nextSlice,
    totalMoves: p.totalMoves,
    totalSlices: p.totalSlices,
    complete: frontierMove(p) >= p.totalMoves,
    bailsResolved: p.bailsResolved,
  };
}

/** The honest partial SeekData view of the session: the computed
 * slices only, with moves = the frontier move and totalSeconds =
 * the frontier time. It never claims the total — a consumer
 * reading this view can only address computed state. The tier
 * table is the LIVE manager tiers (a chunk first touched after
 * an upgrade allocates at the new tier); the slices are the
 * manager's retained delta entries. The snapshots are the ones
 * captured during the run (stepPlaybackGpu, at the CPU builder's
 * cadence) — the live array, growing as slices complete; restore
 * promotes a snapshot's chunks to this view's live tier table,
 * so a bail after capture does not stale it. The checkpoints are the
 * prefix's own set (buildCheckpoints over the computed slices,
 * ending at the frontier). */
export function partialSeekDataGpu(p: GpuProgressivePlayback): SeekData {
  const { manager, prepass } = p;
  const g = manager.grid;
  const computed = prepass.slices.slice(0, manager.nextSlice);
  const slices: SeekSlice[] = computed.map((s, i) => ({
    startMove: s.startMove,
    endMove: s.endMove,
    startTimeS: s.startTimeS,
    endTimeS: s.endTimeS,
    entries: manager.deltaEntries[i] ?? emptyPackedEntries(),
  }));
  const data: SeekData = {
    format: 2,
    nx: g.nx,
    ny: g.ny,
    pitchMm: g.pitchMm,
    topMm: g.topMm,
    x0: g.x0,
    y0: g.y0,
    sliceCutSeconds: SLICE_CUT_SECONDS,
    checkpointCutSeconds: p.checkpointCutSeconds,
    moves: frontierMove(p),
    totalSeconds: frontierTimeS(p),
    slices,
    checkpoints: buildCheckpoints(slices, p.checkpointCutSeconds, frontierTimeS(p), frontierMove(p)),
    tierDigest: tierDigestFor(p.prep),
    tierTable: new Uint8Array(manager.tiers),
    bytes: 0,
    snapshots: p.snapshots,
  };
  data.bytes = serializedSize(data);
  return data;
}

/** Sync the session grid to the manager's live tiers after a
 * slice: every chunk whose tier rose is promoted in the session
 * grid (promoteChunk preserves the chunk's intervals, so the
 * playhead state stays exact), and an unallocated chunk's tiers
 * entry is synced so its first allocation lands at the new tier.
 * Tiers never fall — a live tier at or below the grid's is
 * already in sync. This runs before any seek on the new
 * frontier, so the grid can always apply the new slice's
 * entries (a post-upgrade entry's endpoint exists only at the
 * new tier). */
function syncTiers(p: GpuProgressivePlayback): void {
  const { manager, grid } = p;
  const tiers = manager.tiers;
  for (let c = 0; c < tiers.length; c++) {
    const live = tiers[c];
    if (live <= grid.tiers[c]) continue;
    if (grid.chunks[c]) {
      const cx = c % grid.chunksX;
      const cy = Math.floor(c / grid.chunksX);
      promoteChunk(grid, cx, cy, live as ChunkTier);
    } else {
      grid.tiers[c] = live;
    }
  }
}

/** Compute the next GPU slice, extending the frontier live.
 * Returns true when the sim is finished (all slices computed).
 * Async — a slice is GPU dispatches + readbacks. The caller
 * yields between steps (the browser view awaits a macrotask; the
 * CLI / test loop just calls again).
 *
 * Snapshot capture (§6.5): at the CPU builder's cadence — every
 * snapshotSliceInterval-th slice boundary, plus the final slice —
 * the device planes are read back into the manager grid and
 * cloned into p.snapshots. The host grid is stale during a GPU
 * run (the delta entries come from the device gather), so the
 * readback is what makes the clone the exact post-slice grid;
 * it runs once per interval, not per slice. The readback only
 * syncs host planes from the device — engine state is untouched,
 * so the next slice's dispatch is unaffected. */
export async function stepPlaybackGpu(p: GpuProgressivePlayback): Promise<boolean> {
  if (p.disposed) throw new Error("GPU progressive playback session is disposed");
  const { manager, prepass } = p;
  if (manager.nextSlice >= prepass.slices.length) return true;
  const outcome = await stepSliceAsync(manager);
  if (!outcome) return true;
  p.bailsResolved += outcome.bails.length;
  syncTiers(p);
  const slice = prepass.slices[manager.nextSlice - 1];
  if ((slice.index + 1) % p.snapshotSliceInterval === 0 || frontierMove(p) >= p.totalMoves) {
    await p.handle.readbackGrid();
    p.snapshots.push({
      slice: slice.index, move: frontierMove(p), time_s: slice.endTimeS,
      grid: cloneSimGridForSnapshot(manager.grid),
    });
  }
  return manager.nextSlice >= prepass.slices.length;
}

/** Seek the playhead to `targetMove`, held at the computed
 * frontier: a request past the frontier moves the playhead to
 * the frontier and reports held=true — the grid is exactly the
 * frontier state, never a re-simulation past computed work.
 * A request within the frontier seeks exactly (seekTo on the
 * partial view: whole computed slices applied, at most one
 * slice re-simulated — on the CPU, never on the device, see
 * the header). */
export function seekPlaybackGpu(p: GpuProgressivePlayback, targetMove: number): PlaybackSeekReport {
  const frontier = frontierMove(p);
  const requested = Math.max(0, Math.floor(targetMove));
  const clamped = Math.min(requested, frontier);
  const rep: SeekReport = seekTo(partialSeekDataGpu(p), p.prep, p.grid, p.state, clamped);
  return { ...rep, requestedMove: requested, held: requested > frontier };
}

/** Play: advance the playhead by up to `moves` moves, stopping
 * at the frontier when the sim has not computed that far yet
 * (hitFrontier=true). Playing never refuses — it just runs out
 * of computed sim for now, and the next slice extends it. */
export function advancePlaybackGpu(p: GpuProgressivePlayback, moves: number): PlaybackAdvanceReport {
  const frontier = frontierMove(p);
  const requested = p.state.move + Math.max(0, Math.floor(moves));
  const clamped = Math.min(requested, frontier);
  const rep: SeekReport = seekTo(partialSeekDataGpu(p), p.prep, p.grid, p.state, clamped);
  return { ...rep, requestedMove: requested, held: false, hitFrontier: requested > frontier };
}

/** Read the finished result out of a session (after
 * stepPlaybackGpu returns true): the full SeekData, built from
 * the finished manager, plus the slice run result (per-slice
 * outcomes, final tiers, delta-log bytes). The snapshots
 * captured during the run are handed over for reuse: when they
 * cover the finished log's cadence cleanly the finished set IS
 * the captured subset (one set held at finish, no offline
 * rebuild); otherwise buildSeekDataFromManager rebuilds them
 * from the log's own entries. Throws until the run is finished
 * — buildSeekDataFromManager refuses an unfinished manager. */
export function finishGpuPlayback(p: GpuProgressivePlayback): { data: SeekData; run: SliceRunResult } {
  return {
    data: buildSeekDataFromManager(p.prep, p.prepass, p.manager, { snapshots: p.snapshots }),
    run: sliceRunResult(p.manager),
  };
}

/** Dispose the session's GPU engine handle (destroys the device
 * buffers). Idempotent. The caller still owns the device itself
 * and disposes it after the session. */
export function disposeGpuPlayback(p: GpuProgressivePlayback): void {
  if (p.disposed) return;
  p.disposed = true;
  p.handle.dispose();
}
