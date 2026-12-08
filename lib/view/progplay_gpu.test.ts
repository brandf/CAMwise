// view/progplay_gpu.test.ts — V4.22 follow-up: browser play-button
// wiring for GPU progressive playback.
//
// M1 RED: the GPU path has no browser wiring — first-hand, entry.ts
// runGpuSim still runs simulateGpu (whole) then a background CPU
// buildSeekDataAsync for scrubbing, the Play button drives only
// the tool marker on the GPU path, and there is no GPU driver in
// lib/view/progplay.ts (the CPU driver is the only factory there).
// The tests below pin the behaviour the current code cannot do:
// a driver wrapping the GpuProgressivePlayback session + the
// view's own createPlayback instance (one playhead), with an
// async stepCompute (the GPU session's step is async — GPU
// dispatches + readbacks), enforcing the playhead never passes
// the computed frontier.
//
// The container job is the real job for the proof: 293 moves,
// 243.0 s cut, 8 slices (slice 0 ends at move 107, same as the
// CPU session).
//
// Correctness anchors — the GPU engine's two bars, exactly as
// sim_gpu_v2.test.ts "GPU seek: slice boundary + mid-slice"
// states them (the f32-vs-f64 ULP noise makes bit-identity
// unachievable mid-slice, so the banded bar is the honest one
// there, as the existing GPU seek test already accepts):
//   - slice-boundary playheads: bit-identical (gridsEqual) to the
//     GPU engine's own boundary grid (readbackGrid + clone of
//     the manager grid after the slice);
//   - mid-slice playheads: bit-identical to a fresh CPU sim of
//     [0, playhead) (a grid reached by a CPU resim holds CPU
//     values in the resimmed range) and banded 0/0 vs that fresh
//     CPU sim — never banded vs the engine boundary, which sits
//     at the frontier, past a mid-slice playhead (see
//     sim_playback_gpu.test.ts §2: bit-identity against the
//     engine holds only for grids reached by whole-slice
//     application).
// (two clocks, one playhead: tick(dt) advances the tool marker
// cheaply and clamps the index at the frontier; the stock grid
// follows through syncStock(), throttled in the view. Scrub /
// jump seek the grid immediately.)
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { createPlayback } from "../execution/moves.ts";
import { prepareSim, simulateRangeIntervals, type PreparedSim } from "../execution/sim.ts";
import { cloneSimGrid, createSimGrid, gridToHeights, type SimGrid } from "../execution/sim_grid.ts";
import { compareGridsBanded } from "../execution/sim_gpu.ts";
import { gridsEqual } from "../execution/sim_seek.ts";
import { acquireDawn, type DawnHandle } from "../execution/dawn.ts";
import { disposeGpuPlayback } from "../execution/sim_playback_gpu.ts";
import { createGpuProgplayDriver } from "./progplay.ts";

const CONTAINER_JOB = "docs-v4/bench/runs/jobs/container/job.json";

type GpuDriver = ReturnType<typeof createGpuProgplayDriver>;

/** The GPU engine's own grid at the current frontier: sync the
 * manager grid from the device's planes buffer, then clone it.
 * The session never resims on the device, so the device holds
 * the post-frontier state. */
async function boundaryGrid(d: GpuDriver): Promise<SimGrid> {
  await d.session.handle.readbackGrid();
  return cloneSimGrid(d.session.manager.grid);
}

/** Fresh CPU simulation of moves [0, n) on the session's prepass
 * grid (same dims + tiers as the manager grid). */
function freshCpuGridTo(d: GpuDriver, n: number): SimGrid {
  const g = d.session.manager.grid;
  const grid = createSimGrid(d.prep.stock, g.pitchMm, g.nx, g.ny);
  grid.tiers.set(g.tiers);
  simulateRangeIntervals(grid, d.prep.flat, d.prep.tools, 0, n);
  return grid;
}

/** Banded 0/0 vs a fresh CPU sim of [0, n) — the mid-slice bar. */
function expectBandedVsFreshCpu(d: GpuDriver, n: number): void {
  const fresh = freshCpuGridTo(d, n);
  const banded = compareGridsBanded(
    gridToHeights(d.session.grid), gridToHeights(fresh), d.session.grid.nx, d.session.grid.ny, 0.1,
  );
  expect(banded.mismatched).toBe(0);
  expect(banded.clusters).toBe(0);
  expect(banded.maxCluster).toBe(0);
}

/** Banded 0/0 vs the engine boundary grid — only comparable when
 * the session grid sits AT the frontier (both grids are the same
 * move then). At a mid-slice playhead the boundary sits past the
 * playhead, so this bar does not apply there. */
async function expectBandedVsBoundary(d: GpuDriver): Promise<void> {
  const boundary = await boundaryGrid(d);
  const banded = compareGridsBanded(
    gridToHeights(d.session.grid), gridToHeights(boundary), d.session.grid.nx, d.session.grid.ny, 0.1,
  );
  expect(banded.mismatched).toBe(0);
  expect(banded.clusters).toBe(0);
  expect(banded.maxCluster).toBe(0);
}

/** Create a GPU driver on a fresh Dawn device. The caller owns
 * both — dispose the session first, then the device. */
async function gpuDriver(): Promise<{ dawn: DawnHandle; d: GpuDriver }> {
  const job = JSON.parse(readFileSync(CONTAINER_JOB, "utf8")) as Record<string, unknown>;
  const prep = prepareSim(job);
  const dawn = await acquireDawn();
  // The driver wraps the view's own playback instance (one
  // playhead): the view passes its createPlayback(flat) in; the
  // test builds the same shape here.
  const d = createGpuProgplayDriver(prep, createPlayback(prep.flat), dawn.device);
  return { dawn, d };
}

describe("GPU progressive playback driver on the real container job", () => {
  test("play starts before the GPU sim completes, capped at the frontier", async () => {
    const { dawn, d } = await gpuDriver();
    try {
      const st0 = d.status();
      expect(st0.totalMoves).toBe(293);
      expect(st0.totalSlices).toBe(8);
      expect(st0.playheadMove).toBe(0);
      expect(st0.frontierMove).toBe(0);
      expect(st0.complete).toBe(false);
      expect(st0.playing).toBe(false);

      // One GPU slice computed — 7 still to go — and the viewer
      // can already play up to the computed frontier.
      expect(await d.stepCompute()).toBe(false);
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
      expect(gridsEqual(d.session.grid, await boundaryGrid(d))).toBe(true);
    } finally {
      disposeGpuPlayback(d.session);
      dawn.dispose();
    }
  }, 600_000);

  test("the frontier advances live as slices complete", async () => {
    const { dawn, d } = await gpuDriver();
    try {
      await d.stepCompute();
      d.play();
      d.tick(1000);
      expect(d.status().playheadMove).toBe(107);
      await d.stepCompute();
      const st = d.status();
      expect(st.frontierSlice).toBe(2);
      expect(st.frontierMove).toBeGreaterThan(107);
      expect(st.waitingAtFrontier).toBe(false);
      d.tick(1000);
      expect(d.status().playheadMove).toBe(st.frontierMove);
      d.syncStock();
      expect(gridsEqual(d.session.grid, await boundaryGrid(d))).toBe(true);
    } finally {
      disposeGpuPlayback(d.session);
      dawn.dispose();
    }
  }, 600_000);

  test("pause halts the playhead", async () => {
    const { dawn, d } = await gpuDriver();
    try {
      await d.stepCompute();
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
      await d.stepCompute();
      expect(d.status().frontierMove).toBeGreaterThan(107);
      expect(d.status().playheadMove).toBe(at);
      d.syncStock();
      // Mid-slice playhead: the grid is a CPU resim of [0, at) —
      // exact vs a fresh CPU sim. (Banded vs the engine boundary
      // is the wrong bar here: the boundary sits at the frontier,
      // past this playhead.)
      expect(gridsEqual(d.session.grid, freshCpuGridTo(d, at))).toBe(true);
    } finally {
      disposeGpuPlayback(d.session);
      dawn.dispose();
    }
  }, 600_000);

  test("a seek ahead of the frontier is held at the frontier", async () => {
    const { dawn, d } = await gpuDriver();
    try {
      await d.stepCompute();
      await d.stepCompute();
      const frontier = d.status().frontierMove;
      d.play();
      d.tick(1000);
      expect(d.status().playheadMove).toBe(frontier);
      // Bring the grid to the playhead first (the tick moves the
      // tool index; the grid follows through syncStock): the held
      // seek below must leave the grid exactly at the frontier.
      d.syncStock();
      expect(gridsEqual(d.session.grid, await boundaryGrid(d))).toBe(true);
      const before = cloneSimGrid(d.session.grid);
      const rep = d.seek(frontier + 50);
      expect(rep.held).toBe(true);
      expect(rep.requestedMove).toBe(frontier + 50);
      expect(rep.targetMove).toBe(frontier);
      expect(d.status().playheadMove).toBe(frontier);
      // Held, never silently wrong: the grid is exactly the
      // frontier state, unchanged by the refused seek.
      expect(gridsEqual(d.session.grid, before)).toBe(true);
      expect(gridsEqual(d.session.grid, await boundaryGrid(d))).toBe(true);
    } finally {
      disposeGpuPlayback(d.session);
      dawn.dispose();
    }
  }, 600_000);

  test("seeking back within the frontier works, then forward again", async () => {
    const { dawn, d } = await gpuDriver();
    try {
      await d.stepCompute();
      await d.stepCompute();
      const frontier = d.status().frontierMove;
      d.play();
      d.tick(1000);
      // Back to move 50 (inside slice 0): the revert + CPU
      // resim path is a pure CPU sim from empty stock, so the
      // grid is bit-identical to a fresh CPU sim.
      const back = d.seek(50);
      expect(back.held).toBe(false);
      expect(back.targetMove).toBe(50);
      expect(gridsEqual(d.session.grid, freshCpuGridTo(d, 50))).toBe(true);
      // Forward to the middle of slice 1: GPU entries for slice
      // 0 + a CPU resim of slice 1's prefix — banded 0/0 vs a
      // fresh CPU sim (the f32/f64 ULP noise lives in the
      // GPU-applied region).
      const mid1 = 107 + ((frontier - 107) >> 1);
      const fwdMid = d.seek(mid1);
      expect(fwdMid.held).toBe(false);
      expect(fwdMid.targetMove).toBe(mid1);
      expectBandedVsFreshCpu(d, mid1);
      const fwd = d.seek(frontier);
      expect(fwd.held).toBe(false);
      expect(fwd.targetMove).toBe(frontier);
      // Reached by a CPU resim of the slices' prefixes: exact
      // vs a fresh CPU sim, banded 0/0 vs the engine boundary
      // (bit-identity against the engine holds only for grids
      // reached by whole-slice application).
      expect(gridsEqual(d.session.grid, freshCpuGridTo(d, frontier))).toBe(true);
      await expectBandedVsBoundary(d);
    } finally {
      disposeGpuPlayback(d.session);
      dawn.dispose();
    }
  }, 600_000);

  test("completion: the playhead reaches the end and the final grid matches the full sim", async () => {
    const { dawn, d } = await gpuDriver();
    try {
      while (!(await d.stepCompute())) {
        // The loop is the work; the frontier extends per slice.
      }
      expect(d.status().complete).toBe(true);
      expect(d.status().frontierMove).toBe(293);
      d.play();
      d.tick(1000);
      expect(d.status().playheadMove).toBe(293);
      expect(d.status().playing).toBe(false);
      d.syncStock();
      expect(gridsEqual(d.session.grid, await boundaryGrid(d))).toBe(true);
    } finally {
      disposeGpuPlayback(d.session);
      dawn.dispose();
    }
  }, 600_000);

  test("play restarts from slice 0 after the end", async () => {
    const { dawn, d } = await gpuDriver();
    try {
      while (!(await d.stepCompute())) {
        // Finish the sim first.
      }
      d.play();
      d.tick(1000);
      expect(d.status().playheadMove).toBe(293);
      d.play();
      expect(d.status().playheadMove).toBe(0);
      expect(d.status().playing).toBe(true);
      d.syncStock();
      expect(gridsEqual(d.session.grid, freshCpuGridTo(d, 0))).toBe(true);
    } finally {
      disposeGpuPlayback(d.session);
      dawn.dispose();
    }
  }, 600_000);

  test("seek to end on completion only when the user never moved the playhead", async () => {
    const untouched = await gpuDriver();
    try {
      while (!(await untouched.d.stepCompute())) {
        // Finish the sim without ever playing or seeking.
      }
      const rep = untouched.d.seekToEndIfUnplayed();
      expect(rep).not.toBeNull();
      expect(rep!.targetMove).toBe(293);
      expect(untouched.d.status().playheadMove).toBe(293);
    } finally {
      disposeGpuPlayback(untouched.d.session);
      untouched.dawn.dispose();
    }

    const played = await gpuDriver();
    try {
      while (!(await played.d.stepCompute())) {
        // Finish the sim the same way, but the user played first.
      }
      played.d.play();
      played.d.tick(1);
      const at = played.d.status().playheadMove;
      expect(played.d.seekToEndIfUnplayed()).toBeNull();
      expect(played.d.status().playheadMove).toBe(at);
    } finally {
      disposeGpuPlayback(played.d.session);
      played.dawn.dispose();
    }
  }, 600_000);
});
