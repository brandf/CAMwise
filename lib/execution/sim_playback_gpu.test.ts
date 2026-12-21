// execution/sim_playback_gpu.test.ts — V4.22 GPU-engine progressive sim playback.
//
// The viewer plays while the GPU sim computes: the session renders
// up to the computed slice and plays from slice 0 while later
// slices compute; the playhead cannot pass the computed frontier
// (a seek ahead is held at the frontier, never silently wrong);
// a slice completing extends the frontier live. The GPU engine
// upgrades chunk tiers on bails mid-run, so the session promotes
// its seek grid to the live tiers as slices complete (see
// sim_playback_gpu.ts) — a stale-tier grid cannot apply the new
// slice's entries.
//
// M1 RED: the session does not exist yet — the tests below pin the
// behaviour the current code cannot do (no playable view before GPU
// completion, no frontier in the GPU seek path — see the battery
// log §0). The container job is the real job for the proof: 293
// moves, 243.0 s cut, 8 slices (slice 0 ends at move 107, same as
// the CPU session).
//
// Correctness anchors — the GPU engine's two bars, exactly as
// sim_gpu_v2.test.ts "GPU seek: slice boundary + mid-slice"
// states them (the f32-vs-f64 ULP noise makes bit-identity
// unachievable mid-slice, so the banded bar is the honest one
// there, as the existing GPU seek test already accepts):
//   - slice-boundary playheads: bit-identical (gridsEqual) to the
//     GPU engine's own boundary grid (readbackGrid + clone of
//     the manager grid after the slice);
//   - mid-slice playheads: banded 0/0 (compareGridsBanded, 0.1 mm)
//     vs a fresh CPU sim of [0, playhead).
// The promotion proof is the synthetic T-slot job from
// sim_bail.test.ts (seedTierCap 0 — 1 slice, exactly 1 bail,
// chunk 0 Tier 0→2): the session must promote chunk 0 during
// that single step and the frontier grid must be bit-identical
// to the engine's boundary grid.
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { prepareSim, simulateRangeIntervals, type PreparedSim } from "./sim.ts";
import { createSimGrid, cloneSimGrid, gridToHeights, allocatedChunkCount, type SimGrid } from "./sim_grid.ts";
import { compareGridsBanded } from "./sim_gpu.ts";
import { runPrepass, type PrepassResult } from "./sim_prepass.ts";
import { acquireDawn } from "./dawn.ts";
import {
  buildGridSnapshots, createSeekState, gridsEqual, seekTo, snapshotBytes,
} from "./sim_seek.ts";
import type { ToolpathsIn } from "./moves.ts";
import {
  createGpuProgressivePlayback,
  stepPlaybackGpu,
  seekPlaybackGpu,
  advancePlaybackGpu,
  playbackStatusGpu,
  partialSeekDataGpu,
  finishGpuPlayback,
  disposeGpuPlayback,
  type GpuProgressivePlayback,
} from "./sim_playback_gpu.ts";

const CONTAINER_JOB = "docs-v4/bench/runs/jobs/container/job.json";

/** The GPU engine's own grid at the current frontier: sync the
 * manager grid from the device's planes buffer, then clone it.
 * The session never resims on the device, so the device holds
 * the post-frontier state. */
async function boundaryGrid(p: GpuProgressivePlayback): Promise<SimGrid> {
  await p.handle.readbackGrid();
  return cloneSimGrid(p.manager.grid);
}

/** Fresh CPU simulation of moves [0, n) on the session's prepass
 * grid (same dims + tiers as the manager grid). */
function freshCpuGridTo(p: GpuProgressivePlayback, n: number): SimGrid {
  const g = p.manager.grid;
  const grid = createSimGrid(p.prep.stock, g.pitchMm, g.nx, g.ny);
  grid.tiers.set(g.tiers);
  simulateRangeIntervals(grid, p.prep.flat, p.prep.tools, 0, n);
  return grid;
}

/** Banded 0/0 vs a fresh CPU sim of [0, n) — the mid-slice bar. */
function expectBandedVsFreshCpu(p: GpuProgressivePlayback, n: number): void {
  const fresh = freshCpuGridTo(p, n);
  const banded = compareGridsBanded(
    gridToHeights(p.grid), gridToHeights(fresh), p.grid.nx, p.grid.ny, 0.1,
  );
  expect(banded.mismatched).toBe(0);
  expect(banded.clusters).toBe(0);
  expect(banded.maxCluster).toBe(0);
}

function containerPrep(): PreparedSim {
  const job = JSON.parse(readFileSync(CONTAINER_JOB, "utf8")) as Record<string, unknown>;
  return prepareSim(job);
}

/** Create a GPU session on a fresh Dawn device. The caller owns
 * both — dispose the session first, then the device. */
async function gpuSession(
  prep: PreparedSim,
  prepass?: PrepassResult,
  opts: { snapshotSliceInterval?: number } = {},
) {
  const dawn = await acquireDawn();
  const p = createGpuProgressivePlayback(prep, dawn.device, { ...(prepass ? { prepass } : {}), ...opts });
  return { dawn, p };
}

describe("GPU progressive playback on the real container job", () => {
  test("play starts before the GPU sim completes", async () => {
    const { dawn, p } = await gpuSession(containerPrep());
    try {
      const st0 = playbackStatusGpu(p);
      expect(st0.totalMoves).toBe(293);
      expect(st0.totalSlices).toBe(8);
      expect(st0.playheadMove).toBe(0);
      expect(st0.frontierMove).toBe(0);
      expect(st0.complete).toBe(false);

      // One GPU slice computed — 7 still to go — and the viewer
      // can already play up to the computed frontier.
      expect(await stepPlaybackGpu(p)).toBe(false);
      const st1 = playbackStatusGpu(p);
      expect(st1.frontierSlice).toBe(1);
      expect(st1.frontierMove).toBe(107);
      expect(st1.complete).toBe(false);
      const played = advancePlaybackGpu(p, 200);
      expect(played.hitFrontier).toBe(true);
      expect(played.held).toBe(false);
      expect(playbackStatusGpu(p).playheadMove).toBe(107);
      expect(gridsEqual(p.grid, await boundaryGrid(p))).toBe(true);
    } finally {
      disposeGpuPlayback(p);
      dawn.dispose();
    }
  }, 600_000);

  test("the frontier advances live as slices complete", async () => {
    const { dawn, p } = await gpuSession(containerPrep());
    try {
      await stepPlaybackGpu(p);
      advancePlaybackGpu(p, 200);
      expect(playbackStatusGpu(p).playheadMove).toBe(107);
      expect(gridsEqual(p.grid, await boundaryGrid(p))).toBe(true);
      await stepPlaybackGpu(p);
      const st = playbackStatusGpu(p);
      expect(st.frontierSlice).toBe(2);
      expect(st.frontierMove).toBeGreaterThan(107);
      expect(st.complete).toBe(false);
      advancePlaybackGpu(p, 200);
      expect(playbackStatusGpu(p).playheadMove).toBe(st.frontierMove);
      expect(gridsEqual(p.grid, await boundaryGrid(p))).toBe(true);
    } finally {
      disposeGpuPlayback(p);
      dawn.dispose();
    }
  }, 600_000);

  test("pause halts the playhead while the GPU sim keeps computing", async () => {
    const { dawn, p } = await gpuSession(containerPrep());
    try {
      await stepPlaybackGpu(p);
      advancePlaybackGpu(p, 200);
      expect(playbackStatusGpu(p).playheadMove).toBe(107);
      // The sim computes a slice while the playhead stays put:
      // stepping never moves the playhead, only the frontier.
      await stepPlaybackGpu(p);
      const st = playbackStatusGpu(p);
      expect(st.frontierSlice).toBe(2);
      expect(st.frontierMove).toBeGreaterThan(107);
      expect(playbackStatusGpu(p).playheadMove).toBe(107);
      // Play resumes from the parked playhead to the new frontier.
      advancePlaybackGpu(p, 200);
      expect(playbackStatusGpu(p).playheadMove).toBe(st.frontierMove);
      expect(gridsEqual(p.grid, await boundaryGrid(p))).toBe(true);
    } finally {
      disposeGpuPlayback(p);
      dawn.dispose();
    }
  }, 600_000);

  test("a seek ahead of the frontier is held at the frontier", async () => {
    const { dawn, p } = await gpuSession(containerPrep());
    try {
      await stepPlaybackGpu(p);
      await stepPlaybackGpu(p);
      const frontier = playbackStatusGpu(p).frontierMove;
      advancePlaybackGpu(p, 200);
      expect(playbackStatusGpu(p).playheadMove).toBe(frontier);
      const before = cloneSimGrid(p.grid);
      const rep = seekPlaybackGpu(p, frontier + 50);
      expect(rep.held).toBe(true);
      expect(rep.requestedMove).toBe(frontier + 50);
      expect(rep.targetMove).toBe(frontier);
      expect(playbackStatusGpu(p).playheadMove).toBe(frontier);
      // Held, never silently wrong: the grid is exactly the
      // frontier state, unchanged by the refused seek.
      expect(gridsEqual(p.grid, before)).toBe(true);
      expect(gridsEqual(p.grid, await boundaryGrid(p))).toBe(true);
    } finally {
      disposeGpuPlayback(p);
      dawn.dispose();
    }
  }, 600_000);

  test("seeking back within the frontier works, then forward again", async () => {
    const { dawn, p } = await gpuSession(containerPrep());
    try {
      await stepPlaybackGpu(p);
      await stepPlaybackGpu(p);
      const frontier = playbackStatusGpu(p).frontierMove;
      advancePlaybackGpu(p, 200);
      // Back to move 50 (inside slice 0): the revert + CPU
      // resim path is a pure CPU sim from empty stock, so the
      // grid is bit-identical to a fresh CPU sim.
      const back = seekPlaybackGpu(p, 50);
      expect(back.held).toBe(false);
      expect(back.targetMove).toBe(50);
      expect(gridsEqual(p.grid, freshCpuGridTo(p, 50))).toBe(true);
      // Forward to the middle of slice 1: GPU entries for slice
      // 0 + a CPU resim of slice 1's prefix — banded 0/0 vs a
      // fresh CPU sim (the f32/f64 ULP noise lives in the
      // GPU-applied region).
      const mid1 = 107 + ((frontier - 107) >> 1);
      const fwdMid = seekPlaybackGpu(p, mid1);
      expect(fwdMid.held).toBe(false);
      expect(fwdMid.targetMove).toBe(mid1);
      expectBandedVsFreshCpu(p, mid1);
      // Forward to the frontier: the round trip (back to 50,
      // forward through mid-slice 1) re-simulated the slices'
      // prefixes on the CPU, so the grid now holds CPU values
      // for those ranges — it IS a pure CPU sim of [0, frontier)
      // (the reverts restored empty stock exactly), bit-identical
      // to a fresh CPU sim. Against the GPU engine it is banded
      // 0/0 (the f32/f64 ULP noise lives in the resimmed ranges).
      // Bit-identity against the engine holds only for grids
      // reached by whole-slice application, as the earlier legs
      // pin — a resimmed range is CPU-valued by construction.
      const fwd = seekPlaybackGpu(p, frontier);
      expect(fwd.held).toBe(false);
      expect(fwd.targetMove).toBe(frontier);
      expect(gridsEqual(p.grid, freshCpuGridTo(p, frontier))).toBe(true);
      const bg = await boundaryGrid(p);
      const banded = compareGridsBanded(
        gridToHeights(p.grid), gridToHeights(bg), p.grid.nx, p.grid.ny, 0.1,
      );
      expect(banded.mismatched).toBe(0);
      expect(banded.clusters).toBe(0);
      expect(banded.maxCluster).toBe(0);
    } finally {
      disposeGpuPlayback(p);
      dawn.dispose();
    }
  }, 600_000);

  test("completion: the playhead reaches the end and the final grid matches the full GPU sim", async () => {
    const { dawn, p } = await gpuSession(containerPrep());
    try {
      while (!(await stepPlaybackGpu(p))) {
        // The loop is the work; the frontier extends per slice.
      }
      const st = playbackStatusGpu(p);
      expect(st.complete).toBe(true);
      expect(st.frontierMove).toBe(293);
      const rep = seekPlaybackGpu(p, 293);
      expect(rep.held).toBe(false);
      expect(rep.targetMove).toBe(293);
      expect(playbackStatusGpu(p).playheadMove).toBe(293);
      expect(gridsEqual(p.grid, await boundaryGrid(p))).toBe(true);
      // The finished log: the full move count, all 8 slices,
      // the final tier table.
      const { data } = finishGpuPlayback(p);
      expect(data.moves).toBe(293);
      expect(data.slices.length).toBe(8);
      expect([...data.tierTable]).toEqual([...p.manager.tiers]);
      // Play restarts from slice 0 after the end.
      expect(seekPlaybackGpu(p, 0).targetMove).toBe(0);
      const played = advancePlaybackGpu(p, 200);
      expect(played.hitFrontier).toBe(false);
      expect(played.held).toBe(false);
      expect(playbackStatusGpu(p).playheadMove).toBe(200);
      expectBandedVsFreshCpu(p, 200);
    } finally {
      disposeGpuPlayback(p);
      dawn.dispose();
    }
  }, 600_000);

  test("partialSeekData never claims the total", async () => {
    const { dawn, p } = await gpuSession(containerPrep());
    try {
      await stepPlaybackGpu(p);
      const data = partialSeekDataGpu(p);
      expect(data.slices.length).toBe(1);
      expect(data.moves).toBe(107);
      expect(data.totalSeconds).toBeCloseTo(data.slices[0].endTimeS, 9);
      expect(data.checkpoints[0]).toEqual({ move: 0, time_s: 0, slice: -1 });
      // The tier table is the live tiers — a first touch after
      // an upgrade allocates at the new tier.
      expect([...data.tierTable]).toEqual([...p.manager.tiers]);
    } finally {
      disposeGpuPlayback(p);
      dawn.dispose();
    }
  }, 600_000);

  // v426gpucapture M1 (RED): snapshot capture during the GPU run.
  // The finished GPU log carries snapshots (v424gpusnap, offline
  // rebuild in buildSeekDataFromManager), but the progressive
  // session's partial view hardcodes snapshots: [] — a seek
  // within the frontier during the build applies/reverts every
  // computed slice instead of restoring the nearest snapshot, as
  // the CPU session's partial view does (builder.snapshots,
  // captured at the SNAPSHOT_SLICE_INTERVAL cadence + the final
  // slice). Container: 8 slices, default interval 50 — the final
  // slice's snapshot is the one capture owed by completion.
  test("the partial view carries snapshots captured during the GPU run", async () => {
    const { dawn, p } = await gpuSession(containerPrep());
    try {
      while (!(await stepPlaybackGpu(p))) {}
      // Complete but not finished: the partial view is what the
      // viewer seeks on until finishGpuPlayback replaces it.
      const data = partialSeekDataGpu(p);
      expect(data.snapshots.map((s) => s.slice)).toEqual([7]);
      expect(data.snapshots[0].move).toBe(293);
      // v426snapprune: capture prunes the 15 solid-stock chunks —
      // 181 allocated / 47,449,576 B (rebuilt shape), not the
      // prepass-seeded 196 / 51,381,856 B.
      expect(allocatedChunkCount(data.snapshots[0].grid)).toBe(181);
      expect(snapshotBytes(data.snapshots[0].grid)).toBe(47449576);
      // A full jump restores the snapshot: nothing applies, and
      // the grid is bit-identical to the engine's boundary grid.
      const rep = seekPlaybackGpu(p, 293);
      expect(rep.snapshotSlice).toBe(7);
      expect(rep.appliedSlices).toBe(0);
      expect(gridsEqual(p.grid, await boundaryGrid(p))).toBe(true);
    } finally {
      disposeGpuPlayback(p);
      dawn.dispose();
    }
  }, 600_000);

  // v426gpucapture M2: capture at the CPU builder's cadence
  // mid-build — interval 2 over the first 4 slices captures
  // slices [1, 3], and seeks within the frontier restore them
  // instead of applying/reverting every computed slice.
  test("mid-build seeks restore snapshots captured at the interval cadence", async () => {
    const { dawn, p } = await gpuSession(containerPrep(), undefined, { snapshotSliceInterval: 2 });
    try {
      for (let i = 0; i < 4; i++) expect(await stepPlaybackGpu(p)).toBe(false);
      const data = partialSeekDataGpu(p);
      expect(data.snapshots.map((s) => s.slice)).toEqual([1, 3]);
      expect(data.snapshots[1].move).toBe(data.moves);
      // Forward to the frontier: pure snapshot restore, exact grid.
      const fwd = seekPlaybackGpu(p, data.moves);
      expect(fwd.snapshotSlice).toBe(3);
      expect(fwd.appliedSlices).toBe(0);
      expect(gridsEqual(p.grid, await boundaryGrid(p))).toBe(true);
      // Back to slice 1's end: restores that snapshot, no reverts.
      const back = seekPlaybackGpu(p, data.slices[1].endMove);
      expect(back.snapshotSlice).toBe(1);
      expect(back.appliedSlices).toBe(0);
      expect(back.revertedSlices).toBe(0);
      expectBandedVsFreshCpu(p, data.slices[1].endMove);
      // Capture does not disturb the build: the remaining slices
      // complete and the final snapshot lands at slice 7.
      while (!(await stepPlaybackGpu(p))) {}
      expect(partialSeekDataGpu(p).snapshots.map((s) => s.slice)).toEqual([1, 3, 5, 7]);
      const end = seekPlaybackGpu(p, 293);
      expect(end.snapshotSlice).toBe(7);
      expect(end.appliedSlices).toBe(0);
      expect(gridsEqual(p.grid, await boundaryGrid(p))).toBe(true);
    } finally {
      disposeGpuPlayback(p);
      dawn.dispose();
    }
  }, 600_000);

  // v426finishreuse M1 (RED): finish reuses the captured snapshots.
  // The session captures at the default cadence during the run
  // (v426gpucapture), but finishGpuPlayback rebuilds the same set
  // offline (buildGridSnapshots in buildSeekDataFromManager), so
  // finish briefly holds captured + rebuilt sets and pays the
  // rebuild. The finished snapshots must BE the captured objects
  // (identity — no second set), and the capture-vs-rebuild
  // equality that licenses reuse is pinned here: same slice /
  // move / time_s and gridsEqual vs the offline rebuild on the
  // same finished log. Serialised snapshot bytes are NOT
  // identical in shape only pre-snapprune: capture now prunes
  // solid chunks (d735ad0d), so serialised bytes equal the
  // rebuild's entry-touched bytes exact. The
  // delta log itself (data.bytes) is unchanged either way.
  test("finish reuses the snapshots captured during the run", async () => {
    const { dawn, p } = await gpuSession(containerPrep());
    try {
      while (!(await stepPlaybackGpu(p))) {}
      const captured = [...p.snapshots];
      expect(captured.map((s) => s.slice)).toEqual([7]);
      const { data } = finishGpuPlayback(p);
      expect(data.snapshots.map((s) => s.slice)).toEqual([7]);
      // Identity: the finished set is the captured set, not a
      // rebuilt copy held alongside it.
      expect(data.snapshots[0]).toBe(captured[0]);
      expect(data.snapshots[0].move).toBe(293);
      expect(gridsEqual(data.snapshots[0].grid, await boundaryGrid(p))).toBe(true);
      // A seek on the finished log restores the reused snapshot.
      const grid = createSimGrid(p.prep.stock, data.pitchMm, data.nx, data.ny);
      grid.tiers.set(data.tierTable);
      const rep = seekTo(data, p.prep, grid, createSeekState(), data.moves);
      expect(rep.snapshotSlice).toBe(7);
      expect(rep.appliedSlices).toBe(0);
      expect(gridsEqual(grid, await boundaryGrid(p))).toBe(true);
      // Equality proof: the offline rebuild of the same log
      // (buildGridSnapshots replaces data.snapshots) produces the
      // same snapshot semantically — slice, move, time_s, grid —
      // at the same serialised size: snapprune d735ad0d prunes
      // solid chunks at capture, so captured bytes now equal
      // the rebuild's entry-touched bytes exact (suite-debt).
      const rebuilt = buildGridSnapshots(data, p.prep);
      expect(rebuilt.map((s) => s.slice)).toEqual([7]);
      expect(rebuilt[0].move).toBe(captured[0].move);
      expect(rebuilt[0].time_s).toBe(captured[0].time_s);
      expect(gridsEqual(rebuilt[0].grid, captured[0].grid)).toBe(true);
      expect(snapshotBytes(captured[0].grid)).toBe(snapshotBytes(rebuilt[0].grid));
    } finally {
      disposeGpuPlayback(p);
      dawn.dispose();
    }
  }, 600_000);

  // v426finishreuse M1 (RED): a non-default session interval
  // captures denser than the finished log's cadence (interval 3
  // over 8 slices: [2, 5, 7] vs finished [7]). Finish reuses the
  // captured subset covering the finished cadence — the slice-7
  // object itself — and the finished set stays the canonical
  // default-cadence set, semantically the rebuild path's set; the
  // extra mid-build captures do not leak into the finished log
  // (retained memory stays the one canonical set).
  test("finish reuses the cadence subset of a denser capture", async () => {
    const { dawn, p } = await gpuSession(containerPrep(), undefined, { snapshotSliceInterval: 3 });
    try {
      while (!(await stepPlaybackGpu(p))) {}
      const captured = [...p.snapshots];
      expect(captured.map((s) => s.slice)).toEqual([2, 5, 7]);
      const { data } = finishGpuPlayback(p);
      expect(data.snapshots.map((s) => s.slice)).toEqual([7]);
      expect(data.snapshots[0]).toBe(captured[2]);
      expect(data.snapshots[0].move).toBe(293);
      // Equality at the session cadence too: the offline rebuild
      // at interval 3 reproduces every captured snapshot.
      const rebuilt3 = buildGridSnapshots(data, p.prep, 3);
      expect(rebuilt3.map((s) => s.slice)).toEqual([2, 5, 7]);
      for (let i = 0; i < captured.length; i++) {
        expect(rebuilt3[i].move).toBe(captured[i].move);
        expect(rebuilt3[i].time_s).toBe(captured[i].time_s);
        expect(gridsEqual(rebuilt3[i].grid, captured[i].grid)).toBe(true);
        expect(snapshotBytes(captured[i].grid)).toBe(snapshotBytes(rebuilt3[i].grid));
      }
    } finally {
      disposeGpuPlayback(p);
      dawn.dispose();
    }
  }, 600_000);

  // v426finishreuse M1 guard pin: reuse never guesses. A captured
  // set that does not cleanly cover the finished cadence — here a
  // duplicate slice-7 capture (the trailing-empty-slice shape:
  // two captures claiming the cadence slice) — falls back to the
  // offline rebuild: the finished set is the single canonical
  // snapshot, exact against the engine boundary grid, and is
  // neither captured object.
  test("finish falls back to the rebuild when captures do not cover the cadence cleanly", async () => {
    const { dawn, p } = await gpuSession(containerPrep());
    try {
      while (!(await stepPlaybackGpu(p))) {}
      const captured = [...p.snapshots];
      expect(captured.map((s) => s.slice)).toEqual([7]);
      p.snapshots.push({ ...captured[0], grid: cloneSimGrid(captured[0].grid) });
      const { data } = finishGpuPlayback(p);
      expect(data.snapshots.map((s) => s.slice)).toEqual([7]);
      expect(data.snapshots[0]).not.toBe(captured[0]);
      expect(data.snapshots[0]).not.toBe(p.snapshots[1]);
      expect(data.snapshots[0].move).toBe(293);
      expect(gridsEqual(data.snapshots[0].grid, await boundaryGrid(p))).toBe(true);
    } finally {
      disposeGpuPlayback(p);
      dawn.dispose();
    }
  }, 600_000);
});


// The T-slot bail job (sim_bail.test.ts shape): one T-slot op on a
// 20×20×10 stock, seeds capped at Tier 0, so the kernel bails once
// (chunk 0 Tier 0→2) on the single slice. The session must promote
// its seek grid during that step and the frontier grid must be
// bit-identical to the engine's boundary grid.
function syntheticTslotJob(): Record<string, unknown> {
  const op: ToolpathsIn["operations"][number] = {
    operation: "pocket", layer: "L1", tool_id: "TSLOT",
    feed_mm_s: 10, plunge_mm_s: 5, spindle_rpm: 20000,
    pass: { kind: "rough", stepdown_index: null },
    side: "top",
    moves: [
      { t: "rapid", x: 2, y: 2, z: 15 },
      { t: "feed", x: 2, y: 2, z: 5 },
      { t: "feed", x: 4, y: 2, z: 5 },
      { t: "rapid", x: 4, y: 2, z: 15 },
    ],
  };
  return {
    parts: [{ z_top: 10 }],
    material: { thickness: 10 },
    suggested_material: { x: 20, y: 20, thickness: 10 },
    tool_plan: {
      chosen: "A",
      plans: [{
        id: "A",
        tools: [
          { id: "EM3.00", kind: "endmill", dia_mm: 3 },
          {
            id: "TSLOT", kind: "t-slot", dia_mm: 6,
            neck_dia_mm: 3, head_dia_mm: 6, head_height_mm: 2, head_bottom_mm: 1,
          },
        ],
      }],
    },
    toolpaths: {
      version: 1, plan: "A", clearance_z_mm: 15,
      operations: [op],
      skipped: [],
      stats: { operations: 1, moves: 4, rapid: 0, feed: 4, arc: 0 },
    },
  };
}

describe("GPU progressive playback across a tier upgrade", () => {
  test("a bail mid-run promotes the session grid and the frontier stays exact", async () => {
    const prep = prepareSim(syntheticTslotJob());
    const pp = runPrepass(prep, { seedTierCap: 0 });
    expect([...pp.seedTiers]).toEqual([0, 0, 0, 0]);
    const { dawn, p } = await gpuSession(prep, pp);
    try {
      expect(playbackStatusGpu(p).totalMoves).toBe(4);
      expect(playbackStatusGpu(p).totalSlices).toBe(1);
      // The single slice bails (chunk 0 → Tier 2) and the redo
      // completes it — one step finishes the run.
      expect(await stepPlaybackGpu(p)).toBe(true);
      const st = playbackStatusGpu(p);
      expect(st.complete).toBe(true);
      expect(st.frontierMove).toBe(4);
      expect(st.bailsResolved).toBe(1);
      expect(p.manager.sliceOutcomes[0].bails).toHaveLength(1);
      expect(p.manager.sliceOutcomes[0].bails[0].chunkIdx).toBe(0);
      expect(p.manager.sliceOutcomes[0].bails[0].requiredTier).toBe(2);
      // The session grid was promoted with the live tiers —
      // without the promotion the slice's Tier 2 entries could
      // not have applied at all.
      expect(p.manager.tiers[0]).toBe(2);
      expect(p.grid.tiers[0]).toBe(2);
      // Play to the frontier: bit-identical to the engine. The
      // advance asks for 200 moves against a 4-move frontier,
      // so it parks at the frontier (hitFrontier).
      const played = advancePlaybackGpu(p, 200);
      expect(played.hitFrontier).toBe(true);
      expect(playbackStatusGpu(p).playheadMove).toBe(4);
      expect(gridsEqual(p.grid, await boundaryGrid(p))).toBe(true);
      // The finished log carries the final tier table.
      const { data } = finishGpuPlayback(p);
      expect(data.tierTable[0]).toBe(2);
      expect(data.moves).toBe(4);
    } finally {
      disposeGpuPlayback(p);
      dawn.dispose();
    }
  }, 600_000);
});

// v426bailpin (finishreuse §4 residual 2): bail AFTER a cadence
// capture. The container job bails=0 and the T-slot job above is
// single-slice (bails before its only capture), so a capture taken
// at a chunk tier BELOW the final tier table — restored/promoted
// after a later bail, and reused by finish once finishreuse lands —
// was proven only by construction. This synthetic is the smallest
// shape that reaches it: 50 slow endmill feeds = slices 0–49 (the
// canonical cadence capture lands at slice 49, chunk 0 Tier 0), then
// a T-slot op in slices 50–51 bails chunk 0 Tier 0→2 in slice 50.
// Seams are the established test hooks (seedTierCap 0, as above;
// sliceCutSeconds 1.5, as sim_slices.test.ts) with the production
// snapshot interval (50) — 57 moves, 52 slices, captures [49, 51].
function syntheticBailAfterCaptureJob(): Record<string, unknown> {
  const emMoves: ToolpathsIn["operations"][number]["moves"] = [
    { t: "rapid", x: 2, y: 2, z: 15 },
    { t: "feed", x: 2, y: 2, z: 8 },
  ];
  for (let i = 0; i < 50; i++) {
    emMoves.push({ t: "feed", x: i % 2 === 0 ? 4 : 2, y: 2, z: 8 });
  }
  emMoves.push({ t: "rapid", x: 2, y: 2, z: 15 });
  const em: ToolpathsIn["operations"][number] = {
    operation: "pocket", layer: "L1", tool_id: "EM3.00",
    feed_mm_s: 1, plunge_mm_s: 5, spindle_rpm: 20000,
    pass: { kind: "rough", stepdown_index: null },
    side: "top",
    moves: emMoves,
  };
  const tslot: ToolpathsIn["operations"][number] = {
    operation: "pocket", layer: "L1", tool_id: "TSLOT",
    feed_mm_s: 10, plunge_mm_s: 5, spindle_rpm: 20000,
    pass: { kind: "rough", stepdown_index: null },
    side: "top",
    moves: [
      { t: "rapid", x: 2, y: 2, z: 15 },
      { t: "feed", x: 2, y: 2, z: 5 },
      { t: "feed", x: 4, y: 2, z: 5 },
      { t: "rapid", x: 4, y: 2, z: 15 },
    ],
  };
  return {
    parts: [{ z_top: 10 }],
    material: { thickness: 10 },
    suggested_material: { x: 20, y: 20, thickness: 10 },
    tool_plan: {
      chosen: "A",
      plans: [{
        id: "A",
        tools: [
          { id: "EM3.00", kind: "endmill", dia_mm: 3 },
          {
            id: "TSLOT", kind: "t-slot", dia_mm: 6,
            neck_dia_mm: 3, head_dia_mm: 6, head_height_mm: 2, head_bottom_mm: 1,
          },
        ],
      }],
    },
    toolpaths: {
      version: 1, plan: "A", clearance_z_mm: 15,
      operations: [em, tslot],
      skipped: [],
      stats: { operations: 2, moves: emMoves.length + 4, rapid: 0, feed: 0, arc: 0 },
    },
  };
}

describe("GPU progressive playback across a bail after capture", () => {
  test("a pre-bail cadence capture restores exactly after the bail", async () => {
    const prep = prepareSim(syntheticBailAfterCaptureJob());
    const pp = runPrepass(prep, { seedTierCap: 0, sliceCutSeconds: 1.5 });
    expect([...pp.seedTiers]).toEqual([0, 0, 0, 0]);
    expect(pp.slices).toHaveLength(52);
    const { dawn, p } = await gpuSession(prep, pp);
    try {
      while (!(await stepPlaybackGpu(p))) {}
      const st = playbackStatusGpu(p);
      expect(st.complete).toBe(true);
      expect(st.totalMoves).toBe(57);
      // Exactly one bail, in slice 50 — after the slice-49 capture.
      expect(st.bailsResolved).toBe(1);
      expect(p.manager.sliceOutcomes[50].bails).toHaveLength(1);
      expect(p.manager.sliceOutcomes[50].bails[0].chunkIdx).toBe(0);
      expect(p.manager.sliceOutcomes[50].bails[0].requiredTier).toBe(2);
      expect(p.manager.sliceOutcomes.reduce((a, o) => a + o.bails.length, 0)).toBe(1);
      // Cadence captures: slice 49 at the pre-bail tier (chunk 0
      // Tier 0, below the final table), final slice 51 at Tier 2.
      expect(p.snapshots.map((s) => s.slice)).toEqual([49, 51]);
      const cap49 = p.snapshots[0];
      expect(cap49.move).toBe(52);
      expect(cap49.grid.tiers[0]).toBe(0);
      expect(cap49.grid.chunks[0]?.tier).toBe(0);
      expect(p.snapshots[1].move).toBe(57);
      expect(p.snapshots[1].grid.tiers[0]).toBe(2);
      expect(p.manager.tiers[0]).toBe(2);
      // Seek back to the pre-bail capture, after the bail: pure
      // snapshot restore (nothing applied or reverted), the session
      // grid promoted to the live tier, grid exact vs the capture.
      const back = seekPlaybackGpu(p, cap49.move);
      expect(back.snapshotSlice).toBe(49);
      expect(back.appliedSlices).toBe(0);
      expect(back.revertedSlices).toBe(0);
      expect(back.resimulatedMoves).toBe(0);
      expect(p.grid.tiers[0]).toBe(2);
      expect(gridsEqual(p.grid, cap49.grid)).toBe(true);
      // Forward to the frontier and back again: both pure restores.
      const fwd = seekPlaybackGpu(p, 57);
      expect(fwd.snapshotSlice).toBe(51);
      expect(fwd.appliedSlices).toBe(0);
      const back2 = seekPlaybackGpu(p, cap49.move);
      expect(back2.snapshotSlice).toBe(49);
      expect(back2.appliedSlices).toBe(0);
      expect(back2.revertedSlices).toBe(0);
      expect(gridsEqual(p.grid, cap49.grid)).toBe(true);
      // Discrimination: with the captures dropped the same seek
      // applies 50 slices from the empty grid — the counts above
      // fail if capture/restore is forced off.
      const dropped = { ...partialSeekDataGpu(p), snapshots: [] };
      const grid = createSimGrid(prep.stock, dropped.pitchMm, dropped.nx, dropped.ny);
      grid.tiers.set(dropped.tierTable);
      const rep = seekTo(dropped, prep, grid, createSeekState(), cap49.move);
      expect(rep.snapshotSlice).toBe(-1);
      expect(rep.appliedSlices).toBe(50);
      expect(gridsEqual(grid, cap49.grid)).toBe(true);
    } finally {
      disposeGpuPlayback(p);
      dawn.dispose();
    }
  }, 600_000);

  // The finished log on the same synthetic: its cadence snapshots
  // [49, 51] must equal the in-run captures and the offline rebuild
  // at every cadence slice (slice/move/time_s exact, gridsEqual),
  // even though capture 49 sits at chunk-0 Tier 0 below the final
  // tier table [2,0,0,0] — the shape finish-time snapshot reuse
  // (finishreuse, landed) accepts and restore promotes: the
  // finished snapshot IS the captured object at each cadence
  // slice (identity-under-bail), not a rebuild at final tiers.
  test("finished snapshots equal the pre-bail capture and the rebuild at every cadence slice", async () => {
    const prep = prepareSim(syntheticBailAfterCaptureJob());
    const pp = runPrepass(prep, { seedTierCap: 0, sliceCutSeconds: 1.5 });
    const { dawn, p } = await gpuSession(prep, pp);
    try {
      while (!(await stepPlaybackGpu(p))) {}
      expect(playbackStatusGpu(p).bailsResolved).toBe(1);
      const captured = [...p.snapshots];
      expect(captured.map((s) => s.slice)).toEqual([49, 51]);
      expect(captured[0].grid.tiers[0]).toBe(0);
      const { data, run } = finishGpuPlayback(p);
      expect(data.moves).toBe(57);
      expect(data.slices).toHaveLength(52);
      expect([...data.tierTable]).toEqual([2, 0, 0, 0]);
      expect(run.sliceOutcomes.reduce((a, o) => a + o.bails.length, 0)).toBe(1);
      expect(data.snapshots.map((s) => s.slice)).toEqual([49, 51]);
      // Equality vs capture and vs offline rebuild, every cadence slice.
      const rebuilt = buildGridSnapshots({ ...data, snapshots: [] }, prep);
      expect(rebuilt.map((s) => s.slice)).toEqual([49, 51]);
      for (let i = 0; i < captured.length; i++) {
        expect(data.snapshots[i]).toBe(captured[i]);
        expect(data.snapshots[i].move).toBe(captured[i].move);
        expect(data.snapshots[i].time_s).toBe(captured[i].time_s);
        expect(rebuilt[i].move).toBe(captured[i].move);
        expect(rebuilt[i].time_s).toBe(captured[i].time_s);
        expect(gridsEqual(data.snapshots[i].grid, captured[i].grid)).toBe(true);
        expect(gridsEqual(rebuilt[i].grid, captured[i].grid)).toBe(true);
        expect(gridsEqual(data.snapshots[i].grid, rebuilt[i].grid)).toBe(true);
      }
      // Finished-log seeks restore the pre-bail snapshot exactly:
      // pure restores both ways, grid promoted to the final tier.
      const grid = createSimGrid(prep.stock, data.pitchMm, data.nx, data.ny);
      grid.tiers.set(data.tierTable);
      const state = createSeekState();
      const r1 = seekTo(data, prep, grid, state, captured[0].move);
      expect(r1.snapshotSlice).toBe(49);
      expect(r1.appliedSlices).toBe(0);
      expect(r1.revertedSlices).toBe(0);
      expect(r1.resimulatedMoves).toBe(0);
      expect(grid.tiers[0]).toBe(2);
      expect(gridsEqual(grid, captured[0].grid)).toBe(true);
      const r2 = seekTo(data, prep, grid, state, data.moves);
      expect(r2.snapshotSlice).toBe(51);
      expect(r2.appliedSlices).toBe(0);
      expect(gridsEqual(grid, captured[1].grid)).toBe(true);
      const r3 = seekTo(data, prep, grid, state, captured[0].move);
      expect(r3.snapshotSlice).toBe(49);
      expect(r3.appliedSlices).toBe(0);
      expect(r3.revertedSlices).toBe(0);
      expect(gridsEqual(grid, captured[0].grid)).toBe(true);
      // Discrimination: captures dropped from the finished log, the
      // same seek applies 50 slices instead of restoring slice 49.
      const dropped = { ...data, snapshots: [] };
      const grid2 = createSimGrid(prep.stock, data.pitchMm, data.nx, data.ny);
      grid2.tiers.set(data.tierTable);
      const r4 = seekTo(dropped, prep, grid2, createSeekState(), captured[0].move);
      expect(r4.snapshotSlice).toBe(-1);
      expect(r4.appliedSlices).toBe(50);
    } finally {
      disposeGpuPlayback(p);
      dawn.dispose();
    }
  }, 600_000);
});
