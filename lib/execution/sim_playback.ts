// execution/sim_playback.ts — V4.22 progressive sim playback.
//
// The viewer plays while the sim computes: the session renders up
// to the computed slice and plays from slice 0 while later slices
// compute; the playhead cannot pass the computed frontier (a seek
// ahead is held at the frontier, never silently wrong); a slice
// completing extends the frontier live.
//
// The session wraps the steppable seek builder (createSeekBuilder
// / stepSeekBuilder) and seeks its own grid through seekTo on an
// honest partial SeekData view — the computed slices only, with
// moves = the frontier move, never the total. The seek grid is
// built at the manager's tier table, which is stable for the CPU
// engine from step 0: the pre-pass seeds each chunk at the max
// tier over ALL moves (sim_prepass.ts) and the CPU engine never
// bails, so seed tiers == final tiers and a chunk's entries
// always land at the tier the seek grid was built with.
//
// The CPU slice engine only (createSeekBuilder hardcodes it).
// The GPU engine upgrades chunk tiers on bails mid-run, so a
// seek grid built at the manager's mid-run tier table would go
// stale — GPU progressive playback is a follow-up, not this
// slice.

import { createSimGrid, type SimGrid } from "./sim_grid.ts";
import type { PreparedSim } from "./sim.ts";
import { SLICE_CUT_SECONDS } from "./sim_prepass.ts";
import {
  createSeekBuilder,
  createSeekState,
  seekTo,
  serializedSize,
  stepSeekBuilder,
  tierDigestFor,
  type SeekBuilder,
  type SeekData,
  type SeekReport,
  type SeekState,
} from "./sim_seek.ts";

/** One progressive playback session: a sim computing slice by
 * slice, a playhead moving through the computed prefix, and the
 * frontier between them. */
export type ProgressivePlayback = {
  prep: PreparedSim;
  /** The seek builder driving the compute (CPU slice engine). */
  builder: SeekBuilder;
  /** The viewer grid: the stock at the playhead move. */
  grid: SimGrid;
  /** The playhead: moves [0, state.move) are applied to grid. */
  state: SeekState;
  /** Total moves of the job (the build's end, not the frontier). */
  totalMoves: number;
  /** Total slices of the job. */
  totalSlices: number;
};

/** The playback status: where the playhead is, where the
 * computed frontier is, and whether the sim is done. */
export type PlaybackStatus = {
  playheadMove: number;
  frontierMove: number;
  frontierSlice: number;
  totalMoves: number;
  totalSlices: number;
  complete: boolean;
};

/** A seek report with the playback decision attached:
 * `requestedMove` is what the caller asked for, `targetMove`
 * (from SeekReport) is where the playhead actually went, and
 * `held` is true when the request was past the frontier and the
 * playhead was held there instead. */
export type PlaybackSeekReport = SeekReport & {
  requestedMove: number;
  held: boolean;
};

/** A play advance, with whether the play ran out of computed
 * sim at the frontier. */
export type PlaybackAdvanceReport = PlaybackSeekReport & {
  hitFrontier: boolean;
};

/** Create a playback session for a prepared sim. Nothing is
 * computed yet: the frontier is at move 0 and the grid is the
 * initial stock. */
export function createProgressivePlayback(
  prep: PreparedSim,
  opts: { checkpointCutSeconds?: number; snapshotSliceInterval?: number } = {},
): ProgressivePlayback {
  const builder = createSeekBuilder(prep, opts);
  const g = builder.manager.grid;
  const grid = createSimGrid(prep.stock, g.pitchMm, g.nx, g.ny);
  grid.tiers.set(g.tiers);
  return {
    prep,
    builder,
    grid,
    state: createSeekState(),
    totalMoves: prep.flat.moves.length,
    totalSlices: builder.prepass.slices.length,
  };
}

/** Read the playback status (playhead, frontier, completion). */
export function playbackStatus(p: ProgressivePlayback): PlaybackStatus {
  return {
    playheadMove: p.state.move,
    frontierMove: p.builder.move,
    frontierSlice: p.builder.manager.nextSlice,
    totalMoves: p.totalMoves,
    totalSlices: p.totalSlices,
    complete: p.builder.move >= p.totalMoves,
  };
}

/** The honest partial SeekData view of the session: the computed
 * slices only, with moves = the frontier move and totalSeconds =
 * the frontier time. It never claims the total — a consumer
 * reading this view can only address computed state. The slices /
 * checkpoints / snapshots arrays are the builder's live arrays
 * (they grow as slices complete); the scalar header fields are
 * the frontier at call time. */
export function partialSeekData(p: ProgressivePlayback): SeekData {
  const { builder } = p;
  const g = builder.manager.grid;
  const last = builder.slices[builder.slices.length - 1];
  const data: SeekData = {
    format: 2,
    nx: g.nx,
    ny: g.ny,
    pitchMm: g.pitchMm,
    topMm: g.topMm,
    x0: g.x0,
    y0: g.y0,
    sliceCutSeconds: SLICE_CUT_SECONDS,
    checkpointCutSeconds: builder.checkpointCutSeconds,
    moves: builder.move,
    totalSeconds: last ? last.endTimeS : 0,
    slices: builder.slices,
    checkpoints: builder.checkpoints,
    tierDigest: tierDigestFor(p.prep),
    tierTable: new Uint8Array(g.tiers),
    bytes: 0,
    snapshots: builder.snapshots,
  };
  data.bytes = serializedSize(data);
  return data;
}

/** Compute the next slice, extending the frontier live.
 * Returns true when the sim is finished (all slices computed).
 * The caller yields between steps (the browser view awaits a
 * macrotask; the CLI / test loop just calls again). */
export function stepPlayback(p: ProgressivePlayback): boolean {
  return stepSeekBuilder(p.builder);
}

/** Seek the playhead to `targetMove`, held at the computed
 * frontier: a request past the frontier moves the playhead to
 * the frontier and reports held=true — the grid is exactly the
 * frontier state, never a re-simulation past computed work.
 * A request within the frontier seeks exactly (seekTo on the
 * partial view: whole computed slices applied, at most one
 * slice re-simulated). */
export function seekPlayback(p: ProgressivePlayback, targetMove: number): PlaybackSeekReport {
  const frontier = p.builder.move;
  const requested = Math.max(0, Math.floor(targetMove));
  const clamped = Math.min(requested, frontier);
  const rep = seekTo(partialSeekData(p), p.prep, p.grid, p.state, clamped);
  return { ...rep, requestedMove: requested, held: requested > frontier };
}

/** Play: advance the playhead by up to `moves` moves, stopping
 * at the frontier when the sim has not computed that far yet
 * (hitFrontier=true). Playing never refuses — it just runs out
 * of computed sim for now, and the next slice extends it. */
export function advancePlayback(p: ProgressivePlayback, moves: number): PlaybackAdvanceReport {
  const frontier = p.builder.move;
  const requested = p.state.move + Math.max(0, Math.floor(moves));
  const clamped = Math.min(requested, frontier);
  const rep = seekTo(partialSeekData(p), p.prep, p.grid, p.state, clamped);
  return { ...rep, requestedMove: requested, held: false, hitFrontier: requested > frontier };
}
