// view/progplay.test.ts — V4.22 follow-up: browser play-button wiring
// for progressive playback.
//
// M1 RED: the viewer/play path today cannot drive the
// ProgressivePlayback session — first-hand, the view never imports
// it (no reference to sim_playback / ProgressivePlayback anywhere
// under lib/view/, server/ or lib/app/), the Play button drives
// only the toolpath marker (createPlayback in lib/view/entry.ts),
// and the stock follows only after the whole sim is built
// (runCpuSim's buildSeekDataAsync finishes, then seekReady —
// seekStockTo is a no-op before that). There is no play control
// that starts playback from slice 0 while later slices compute,
// no frontier in the view, and no held-seek in the scrub path.
//
// The driver below is the seam the view needs: a DOM-free state
// machine the view owns the clock for (requestAnimationFrame),
// wrapping the session + the time-based playhead, with the rule
// that the playhead never passes the computed frontier. The
// container job is the real job for the proof: 293 moves, 243.0 s
// cut, 8 slices (slice 0 ends at move 107).
//
// Correctness anchor throughout: the driver grid at any playhead
// is bit-identical (gridsEqual) to a fresh simulation of
// [0, playhead) on the same prepass grid.
// (two clocks, one playhead: tick(dt) advances the tool marker cheaply
// and clamps the index at the frontier; the stock grid follows through
// syncStock(), throttled in the view — a slice re-simulation is ~0.3 s
// worst case, so seeking the grid on every animation frame would jank
// playback. Scrub / jump seek the grid immediately.)
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { createPlayback } from "../execution/moves.ts";
import { prepareSim, simulateRangeIntervals, type PreparedSim } from "../execution/sim.ts";
import { createSimGrid, cloneSimGrid, type SimGrid } from "../execution/sim_grid.ts";
import { gridsEqual } from "../execution/sim_seek.ts";
import { createProgplayDriver, type ProgplayDriver } from "./progplay.ts";

const CONTAINER_JOB = "docs-v4/bench/runs/jobs/container/job.json";

/** Fresh simulation of moves [0, n) on the driver's prepass grid. */
function freshGridTo(d: ProgplayDriver, n: number): SimGrid {
  const g = d.session.builder.manager.grid;
  const grid = createSimGrid(d.prep.stock, g.pitchMm, g.nx, g.ny);
  grid.tiers.set(g.tiers);
  simulateRangeIntervals(grid, d.prep.flat, d.prep.tools, 0, n);
  return grid;
}

function containerDriver(): ProgplayDriver {
  const job = JSON.parse(readFileSync(CONTAINER_JOB, "utf8")) as Record<string, unknown>;
  const prep = prepareSim(job);
  // The driver wraps the view's own playback instance (one playhead):
  // the view passes its createPlayback(flat) in; the test builds the
  // same shape here.
  return createProgplayDriver(prep, createPlayback(prep.flat));
}

describe("progressive playback driver on the real container job", () => {
  test("play starts before the sim completes, capped at the frontier", () => {
    const d = containerDriver();
    const st0 = d.status();
    expect(st0.totalMoves).toBe(293);
    expect(st0.totalSlices).toBe(8);
    expect(st0.playheadMove).toBe(0);
    expect(st0.frontierMove).toBe(0);
    expect(st0.complete).toBe(false);
    expect(st0.playing).toBe(false);

    // One slice computed — 7 still to go — and the viewer can
    // already play up to the computed frontier.
    expect(d.stepCompute()).toBe(false);
    expect(d.status().frontierMove).toBe(107);
    expect(d.status().frontierSlice).toBe(1);
    d.play();
    expect(d.status().playing).toBe(true);
    const ticked = d.tick(1000);
    expect(ticked.hitFrontier).toBe(true);
    expect(d.status().playheadMove).toBe(107);
    expect(d.status().waitingAtFrontier).toBe(true);
    expect(d.status().complete).toBe(false);
    // Playing on at the frontier advances nothing until the next
    // slice lands (the grid follows through syncStock — the
    // throttled stock-follow, not the per-frame tick).
    d.tick(1000);
    expect(d.status().playheadMove).toBe(107);
    d.syncStock();
    expect(gridsEqual(d.session.grid, freshGridTo(d, 107))).toBe(true);
  }, 300_000);

  test("the frontier advances live as slices complete", () => {
    const d = containerDriver();
    d.stepCompute();
    d.play();
    d.tick(1000);
    expect(d.status().playheadMove).toBe(107);
    d.stepCompute();
    const st = d.status();
    expect(st.frontierSlice).toBe(2);
    expect(st.frontierMove).toBeGreaterThan(107);
    expect(st.waitingAtFrontier).toBe(false);
    d.tick(1000);
    expect(d.status().playheadMove).toBe(st.frontierMove);
    d.syncStock();
    expect(gridsEqual(d.session.grid, freshGridTo(d, st.frontierMove))).toBe(true);
  }, 300_000);

  test("pause halts the playhead", () => {
    const d = containerDriver();
    d.stepCompute();
    d.play();
    d.tick(1);
    const at = d.status().playheadMove;
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThanOrEqual(107);
    d.pause();
    expect(d.status().playing).toBe(false);
    d.tick(1000);
    expect(d.status().playheadMove).toBe(at);
    // The sim keeps computing while paused: the frontier moves,
    // the playhead does not.
    d.stepCompute();
    expect(d.status().frontierMove).toBeGreaterThan(107);
    expect(d.status().playheadMove).toBe(at);
    d.syncStock();
    expect(gridsEqual(d.session.grid, freshGridTo(d, at))).toBe(true);
  }, 300_000);

  test("a seek ahead of the frontier is held at the frontier", () => {
    const d = containerDriver();
    d.stepCompute();
    d.stepCompute();
    const frontier = d.status().frontierMove;
    d.play();
    d.tick(1000);
    expect(d.status().playheadMove).toBe(frontier);
    // Bring the grid to the playhead first (the tick moves the tool
    // index; the grid follows through syncStock): the held seek
    // below must leave the grid exactly at the frontier.
    d.syncStock();
    expect(gridsEqual(d.session.grid, freshGridTo(d, frontier))).toBe(true);
    const before = cloneSimGrid(d.session.grid);
    const rep = d.seek(frontier + 50);
    expect(rep.held).toBe(true);
    expect(rep.requestedMove).toBe(frontier + 50);
    expect(rep.targetMove).toBe(frontier);
    expect(d.status().playheadMove).toBe(frontier);
    // Held, never silently wrong: the grid is exactly the
    // frontier state, unchanged by the refused seek.
    expect(gridsEqual(d.session.grid, before)).toBe(true);
    expect(gridsEqual(d.session.grid, freshGridTo(d, frontier))).toBe(true);
  }, 300_000);

  test("seeking back within the frontier works, then forward again", () => {
    const d = containerDriver();
    d.stepCompute();
    d.stepCompute();
    const frontier = d.status().frontierMove;
    d.play();
    d.tick(1000);
    const back = d.seek(50);
    expect(back.held).toBe(false);
    expect(back.targetMove).toBe(50);
    expect(gridsEqual(d.session.grid, freshGridTo(d, 50))).toBe(true);
    const fwd = d.seek(frontier);
    expect(fwd.held).toBe(false);
    expect(fwd.targetMove).toBe(frontier);
    expect(gridsEqual(d.session.grid, freshGridTo(d, frontier))).toBe(true);
  }, 300_000);

  test("completion: the playhead reaches the end and the final grid matches the full sim", () => {
    const d = containerDriver();
    while (!d.stepCompute()) {
      // The loop is the work; the frontier extends per slice.
    }
    expect(d.status().complete).toBe(true);
    expect(d.status().frontierMove).toBe(293);
    d.play();
    d.tick(1000);
    expect(d.status().playheadMove).toBe(293);
    expect(d.status().playing).toBe(false);
    d.syncStock();
    expect(gridsEqual(d.session.grid, d.session.builder.manager.grid)).toBe(true);
  }, 300_000);

  test("play restarts from slice 0 after the end", () => {
    const d = containerDriver();
    while (!d.stepCompute()) {
      // Finish the sim first.
    }
    d.play();
    d.tick(1000);
    expect(d.status().playheadMove).toBe(293);
    d.play();
    expect(d.status().playheadMove).toBe(0);
    expect(d.status().playing).toBe(true);
    d.syncStock();
    expect(gridsEqual(d.session.grid, freshGridTo(d, 0))).toBe(true);
  }, 300_000);

  test("seek to end on completion only when the user never moved the playhead", () => {
    const untouched = containerDriver();
    while (!untouched.stepCompute()) {
      // Finish the sim without ever playing or seeking.
    }
    const rep = untouched.seekToEndIfUnplayed();
    expect(rep).not.toBeNull();
    expect(rep!.targetMove).toBe(293);
    expect(untouched.status().playheadMove).toBe(293);

    const played = containerDriver();
    while (!played.stepCompute()) {
      // Finish the sim the same way, but the user played first.
    }
    played.play();
    played.tick(1);
    const at = played.status().playheadMove;
    expect(played.seekToEndIfUnplayed()).toBeNull();
    expect(played.status().playheadMove).toBe(at);
  }, 300_000);
});
