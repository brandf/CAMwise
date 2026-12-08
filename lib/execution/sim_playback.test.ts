// execution/sim_playback.test.ts — V4.22 progressive sim playback.
//
// The viewer plays while the sim computes: the session renders up
// to the computed slice and plays from slice 0 while later slices
// compute; the playhead cannot pass the computed frontier (a seek
// ahead is held at the frontier, never silently wrong); a slice
// completing extends the frontier live.
//
// M1 RED: the session does not exist yet — the tests below pin the
// behaviour the current code cannot do (no playable view before
// completion, no frontier in the seek path — see the battery log
// §0 for the first-hand probe). The container job is the real job
// for the proof: 293 moves, 243.0 s cut, 8 slices (slice 0 ends
// at move 107).
//
// Correctness anchor throughout: the session grid at any playhead
// is bit-identical (gridsEqual) to a fresh simulation of
// [0, playhead) on the same prepass grid.
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { prepareSim, simulateRangeIntervals, type PreparedSim } from "./sim.ts";
import { createSimGrid, cloneSimGrid, type SimGrid } from "./sim_grid.ts";
import { gridsEqual, finishSeekBuilder, createSeekState, seekTo } from "./sim_seek.ts";
import {
  createProgressivePlayback,
  stepPlayback,
  seekPlayback,
  advancePlayback,
  playbackStatus,
  partialSeekData,
  type ProgressivePlayback,
} from "./sim_playback.ts";

const CONTAINER_JOB = "docs-v4/bench/runs/jobs/container/job.json";

/** Fresh simulation of moves [0, n) on the session's prepass grid. */
function freshGridTo(p: ProgressivePlayback, n: number): SimGrid {
  const g = p.builder.manager.grid;
  const grid = createSimGrid(p.prep.stock, g.pitchMm, g.nx, g.ny);
  grid.tiers.set(g.tiers);
  simulateRangeIntervals(grid, p.prep.flat, p.prep.tools, 0, n);
  return grid;
}

function containerPrep(): PreparedSim {
  const job = JSON.parse(readFileSync(CONTAINER_JOB, "utf8")) as Record<string, unknown>;
  return prepareSim(job);
}

describe("progressive playback on the real container job", () => {
  test("play starts before the sim completes", () => {
    const p = createProgressivePlayback(containerPrep());
    const st0 = playbackStatus(p);
    expect(st0.totalMoves).toBe(293);
    expect(st0.totalSlices).toBe(8);
    expect(st0.playheadMove).toBe(0);
    expect(st0.frontierMove).toBe(0);
    expect(st0.complete).toBe(false);

    // One slice computed — 7 still to go — and the viewer can
    // already play up to the computed frontier.
    expect(stepPlayback(p)).toBe(false);
    const st1 = playbackStatus(p);
    expect(st1.frontierSlice).toBe(1);
    expect(st1.frontierMove).toBe(107);
    expect(st1.complete).toBe(false);
    const played = advancePlayback(p, 200);
    expect(played.hitFrontier).toBe(true);
    expect(played.held).toBe(false);
    expect(playbackStatus(p).playheadMove).toBe(107);
    expect(gridsEqual(p.grid, freshGridTo(p, 107))).toBe(true);
  }, 300_000);

  test("the frontier advances live as slices complete", () => {
    const p = createProgressivePlayback(containerPrep());
    stepPlayback(p);
    advancePlayback(p, 200);
    expect(playbackStatus(p).playheadMove).toBe(107);
    stepPlayback(p);
    const st = playbackStatus(p);
    expect(st.frontierSlice).toBe(2);
    expect(st.frontierMove).toBeGreaterThan(107);
    expect(st.complete).toBe(false);
    advancePlayback(p, 200);
    expect(playbackStatus(p).playheadMove).toBe(st.frontierMove);
    expect(gridsEqual(p.grid, freshGridTo(p, st.frontierMove))).toBe(true);
  }, 300_000);

  test("a seek ahead of the frontier is held at the frontier", () => {
    const p = createProgressivePlayback(containerPrep());
    stepPlayback(p);
    stepPlayback(p);
    const frontier = playbackStatus(p).frontierMove;
    advancePlayback(p, 200);
    expect(playbackStatus(p).playheadMove).toBe(frontier);
    const before = cloneSimGrid(p.grid);
    const rep = seekPlayback(p, frontier + 50);
    expect(rep.held).toBe(true);
    expect(rep.requestedMove).toBe(frontier + 50);
    expect(rep.targetMove).toBe(frontier);
    expect(playbackStatus(p).playheadMove).toBe(frontier);
    // Held, never silently wrong: the grid is exactly the
    // frontier state, unchanged by the refused seek.
    expect(gridsEqual(p.grid, before)).toBe(true);
    expect(gridsEqual(p.grid, freshGridTo(p, frontier))).toBe(true);
  }, 300_000);

  test("seeking back within the frontier works, then forward again", () => {
    const p = createProgressivePlayback(containerPrep());
    stepPlayback(p);
    stepPlayback(p);
    const frontier = playbackStatus(p).frontierMove;
    advancePlayback(p, 200);
    const back = seekPlayback(p, 50);
    expect(back.held).toBe(false);
    expect(back.targetMove).toBe(50);
    expect(gridsEqual(p.grid, freshGridTo(p, 50))).toBe(true);
    const fwd = seekPlayback(p, frontier);
    expect(fwd.held).toBe(false);
    expect(fwd.targetMove).toBe(frontier);
    expect(gridsEqual(p.grid, freshGridTo(p, frontier))).toBe(true);
  }, 300_000);

  test("completion: the playhead reaches the end and the final grid matches the full sim", () => {
    const p = createProgressivePlayback(containerPrep());
    while (!stepPlayback(p)) {
      // The loop is the work; the frontier extends per slice.
    }
    const st = playbackStatus(p);
    expect(st.complete).toBe(true);
    expect(st.frontierMove).toBe(293);
    const rep = seekPlayback(p, 293);
    expect(rep.held).toBe(false);
    expect(rep.targetMove).toBe(293);
    expect(playbackStatus(p).playheadMove).toBe(293);
    expect(gridsEqual(p.grid, p.builder.manager.grid)).toBe(true);
  }, 300_000);

  test("partialSeekData never claims the total", () => {
    const p = createProgressivePlayback(containerPrep());
    stepPlayback(p);
    const data = partialSeekData(p);
    expect(data.slices.length).toBe(1);
    expect(data.moves).toBe(107);
    expect(data.totalSeconds).toBeCloseTo(data.slices[0].endTimeS, 9);
    expect(data.checkpoints[0]).toEqual({ move: 0, time_s: 0, slice: -1 });
  }, 300_000);
});

describe("seekTo guard on partial logs (V4.22)", () => {
  test("seeking past the last slice of a mid-build log terminates at the frontier", () => {
    // The lying header: finishSeekBuilder mid-build claims the
    // total moves while only one slice is computed. Before the
    // V4.22 guard this seek HUNG (the forward loop re-applied
    // slice 0 forever — the §0 probe spun 4+ minutes). The guard
    // guarantees termination; the honest header is the session's
    // job (partialSeekData), not seekTo's — so this test asserts
    // termination + the grid at the frontier, and documents that
    // the report still claims the requested target.
    const p = createProgressivePlayback(containerPrep());
    stepPlayback(p);
    const data = finishSeekBuilder(p.builder).data;
    expect(data.moves).toBe(293);
    expect(data.slices.length).toBe(1);
    const grid = createSimGrid(p.prep.stock, data.pitchMm, data.nx, data.ny);
    grid.tiers.set(data.tierTable);
    const state = createSeekState();
    const rep = seekTo(data, p.prep, grid, state, 200);
    expect(state.move).toBe(107);
    expect(rep.targetMove).toBe(200);
    expect(rep.appliedSlices).toBe(1);
    expect(gridsEqual(grid, freshGridTo(p, 107))).toBe(true);
  }, 60_000);
});
