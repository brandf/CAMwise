// execution/sim_gpu_snap.test.ts — V4.20 seek gap, follow-up #3:
// GPU-path snapshot capture. A GPU-built seek log must carry
// grid snapshots (the offline builder wired into the GPU path),
// so a seek against a GPU-built log takes the fast snapshot
// path instead of falling back to apply-from-0.
//
// Requires a computing Dawn adapter (lavapipe via
// mesa-vulkan-drivers on this VM), like sim_gpu_v2.test.ts.
// Timeout 600 s: the full container GPU sim under lavapipe
// (measured ~21 s quiet, slower under load).

import { describe, test, expect } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareSim, prepareSimGrid } from "./sim.ts";
import {
  checkpointIndex, createSeekState, gridsEqual,
  loadGridSnapshotFile, seekTo, snapshotFileName,
  writeGridSnapshotFile,
} from "./sim_seek.ts";
import { simulateGpu } from "./sim_gpu_v2.ts";
import { acquireDawn } from "./dawn.ts";

/** The r3 evidence job (SmallContainer). Read-only. */
const R3_JOB = "/home/hatch/workspace/v310r3-home/jobs/20261127-141856-real-container/job.json";

describe("GPU-path snapshot capture (V4.20 seek gap follow-up #3)", () => {
  test("a GPU-built seek log carries snapshots and a full jump restores one", async () => {
    const job = JSON.parse(readFileSync(R3_JOB, "utf8")) as Record<string, unknown>;
    const handle = await acquireDawn();
    try {
      const prep = prepareSim(job);
      const res = await simulateGpu(prep, handle.device);
      // The v2 path always sets seekData (the v1 path does not —
      // its type is optional); assert it is present, then use it.
      expect(res.seekData).toBeDefined();
      const data = res.seekData!;
      // The gap (battery §4(3)): buildSeekDataFromManager left
      // snapshots empty — a GPU-built log had no fast path.
      expect(data.snapshots.length).toBeGreaterThan(0);
      // Container: 8 slices, interval 50 — only the final
      // snapshot (slice 7, at the final move).
      expect(data.snapshots.map((s) => s.slice)).toEqual([data.slices.length - 1]);
      const last = data.snapshots[data.snapshots.length - 1];
      expect(last.move).toBe(data.moves);
      // The checkpoint index lists the snapshot files, so a
      // writer (or the CLI) knows they exist.
      const index = checkpointIndex(data);
      expect(index.snapshots.length).toBe(data.snapshots.length);
      expect(index.snapshots[0].slice).toBe(last.slice);
      expect(index.snapshots[0].file).toBe(snapshotFileName(last.slice));
      // A full jump restores the snapshot: nothing applies, and
      // the grid is the snapshot's grid (at the log's final tiers).
      const grid = prepareSimGrid(prep);
      grid.tiers.set(data.tierTable);
      const state = createSeekState();
      const t0 = performance.now();
      const rep = seekTo(data, prep, grid, state, data.moves);
      const seekMs = performance.now() - t0;
      expect(state.move).toBe(data.moves);
      expect(rep.snapshotSlice).toBe(last.slice);
      expect(rep.appliedSlices).toBe(0);
      expect(gridsEqual(grid, last.grid)).toBe(true);
      // The snapshots round-trip through their files, so a
      // GPU-verified job's on-disk snapshots load for the CLI.
      const dir = mkdtempSync(join(tmpdir(), "gpu-snap-"));
      try {
        for (const snap of data.snapshots) {
          await writeGridSnapshotFile(dir, snap, data.tierDigest);
        }
        const loaded = await loadGridSnapshotFile(dir, data, last.slice);
        expect(loaded).not.toBeNull();
        expect(gridsEqual(loaded!.grid, last.grid)).toBe(true);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      console.log(
        `GPU-built log (container): ${data.slices.length} slices, ` +
          `${data.snapshots.length} snapshot(s) at slice(s) [${data.snapshots.map((s) => s.slice).join(", ")}], ` +
          `full jump applied ${rep.appliedSlices} slices in ${seekMs.toFixed(1)} ms`,
      );
    } finally {
      handle.dispose();
    }
  }, 600_000);
});
