#!/usr/bin/env bun
// execution/sim_seek_cli.ts — re-homed from ts/sim_seek_cli.ts in V4.10, no logic change.
// V3.5 headless seek — `camwise sim --seek <job-dir> --move N | --time T`
// (no browser). Loads the job's delta log (sim/delta.bin, built by
// `camwise sim --verify`) when it is present and fresh for the current
// toolpaths, otherwise rebuilds the seek data in memory from the
// toolpaths (same build, same bytes — the log is a rebuildable
// cache, never source of truth). Seeks the stock to the requested
// move (or cut time) and reports the stock state there.
//
// Output: exactly one JSON object on stdout (progress on stderr),
// exit 0 on a seek, 1 on a named load error, 2 on an internal
// error. Read-only: it never writes job.json (a rebuild in memory
// does not publish a delta log — `camwise sim --verify` does that).
import { loadJobGeometry } from "./geometry.ts";
import { CamwiseError, throwIfCancelled } from "../model/index.ts";
import { prepareSim } from "./sim.ts";
import { createSimGrid } from "./sim_grid.ts";
import {
  buildSeekData, seekTo, createSeekState, stockStats, moveAtTime,
  loadSeekDataFromFile, loadNearestSnapshot, DELTA_FILE,
} from "./sim_seek.ts";
import type { CheckpointIndex } from "./sim_seek.ts";
import type { PreparedSim } from "./sim.ts";

class NamedError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}
function fail(code: string, message: string): never {
  throw new NamedError(code, message);
}

function parseArgs(argv: string[]): { jobDir: string; move: number | null; timeS: number | null } {
  const jobDir = argv.find((a) => !a.startsWith("-"));
  if (!jobDir) fail("usage_error", "usage: bun ts/sim_seek_cli.ts <job-dir> --move N | --time T");
  const mi = argv.indexOf("--move");
  const ti = argv.indexOf("--time");
  if ((mi < 0) === (ti < 0)) {
    fail("usage_error", "give exactly one of --move N (move index) or --time T (cut seconds)");
  }
  let move: number | null = null;
  let timeS: number | null = null;
  if (mi >= 0) {
    move = Number(argv[mi + 1]);
    if (!Number.isFinite(move) || move < 0 || Math.floor(move) !== move) {
      fail("usage_error", `--move needs a non-negative integer (got ${JSON.stringify(argv[mi + 1])})`);
    }
  } else {
    timeS = Number(argv[ti + 1]);
    if (!Number.isFinite(timeS) || timeS < 0) {
      fail("usage_error", `--time needs a non-negative number of seconds (got ${JSON.stringify(argv[ti + 1])})`);
    }
  }
  return { jobDir, move, timeS };
}

/** Seek the sim to a move (or a cut time), in-process.
 * Returns the CLI envelope: {ok:true, job_id, move, time_s,
 * total_moves, total_seconds, delta_log, stock, seek} on
 * success, the {ok:false, error, message} envelope on a named
 * failure or an internal error. main() prints it; the CLI
 * calls it directly. */
export async function simSeekEnvelope(jobDir: string, move: number | null, timeS: number | null, signal?: AbortSignal | null): Promise<Record<string, unknown>> {
  try {

    const loaded = loadJobGeometry(jobDir);
    const job = loaded.job;
    const tp = job.toolpaths as { stats?: { moves?: unknown } } | undefined;
    if (!tp || typeof tp !== "object") {
      fail("toolpaths_unavailable", `${jobDir} has no toolpaths — the sim simulates the toolpaths. Run \`camwise toolpaths\` first`);
    }
    const prep: PreparedSim = prepareSim(job, loaded.bounds);
    const state = createSeekState();
    // The delta log, when present and fresh; otherwise rebuild in
    // memory (same build the verifier runs — the log is a cache).
    // The load streams straight from the file (loadSeekDataFromFile,
    // v424cliseek): the whole-file readFile + parseSeekData path
    // peaked past ~3.8 GB on the 1.17 GB Kookabus log and OOMed
    // under sibling load — the raw bytes stayed referenced while
    // the parsed copy sat uncollected and the rebuild allocated.
    // The streaming parse peaks at the parsed data (~1.2 GB) +
    // one slice's raw bytes, and returns null on a missing,
    // corrupt, or stale log (same contract as before).
    const { join } = await import("node:path");
    let data = await loadSeekDataFromFile(prep, join(jobDir, DELTA_FILE));
    let deltaLog: "loaded" | "rebuilt";
    if (data) {
      deltaLog = "loaded";
      // Grid snapshots (§6.5) are loaded after the target is
      // known (below): the one nearest at-or-before it, from
      // the job's sim section. A rebuilt log already carries
      // its snapshots in memory.
    } else {
      // Cancellation lands before the rebuild (V4.10 slice C) —
      // the rebuild itself checks between slices.
      throwIfCancelled(signal);
      data = buildSeekData(prep, { signal }).data;
      deltaLog = "rebuilt";
    }
    // The seek grid: an empty interval grid built at the log's
    // final tier table (§6.4) — setGridEndpointValue allocates
    // each chunk at its final tier, so the seek's writes land
    // exactly where the sim's did. Built from the log's own
    // header (§6.4), NOT the stock grid: on coarsened jobs
    // (eight_parts, kookabus) the log's grid is finer than the
    // stock grid and the tier table overflows it (RangeError at
    // tiers.set — the same defect the verifier had). The
    // envelope's stock.pitch_mm/columns now report the sim's
    // (fine) grid, not the stock grid.
    const grid = createSimGrid(prep.stock, data.pitchMm, data.nx, data.ny);
    grid.tiers.set(data.tierTable);
    const target = move !== null ? move : moveAtTime(data, prep, timeS!);
    // Grid snapshots (§6.5): when the log was loaded (not
    // rebuilt — a rebuild already captured snapshots in memory),
    // load the one snapshot nearest at-or-before the target, so
    // the seek restores it instead of applying the whole log.
    if (deltaLog === "loaded") {
      const index = (job as { sim?: { checkpoints?: CheckpointIndex } }).sim?.checkpoints;
      if (index) await loadNearestSnapshot(jobDir, data, index, target);
    }
    const rep = seekTo(data, prep, grid, state, target);
    const st = stockStats(grid);
    const r3 = (n: number) => Math.round(n * 1000) / 1000;
    return {
      ok: true,
      job_id: loaded.job_id,
      move: rep.targetMove,
      time_s: r3(prep.flat.timeAtMoveStart[rep.targetMove]),
      total_moves: data.moves,
      total_seconds: r3(prep.flat.totalSeconds),
      delta_log: deltaLog,
      delta_file: deltaLog === "loaded" ? DELTA_FILE : null,
      stock: {
        pitch_mm: grid.pitchMm,
        columns: grid.nx * grid.ny,
        columns_lowered: st.columnsLowered,
        min_height_mm: r3(st.minHeightMm),
        max_height_mm: r3(st.maxHeightMm),
        volume_removed_mm3: r3(st.volumeRemovedMm3),
        volume_fraction: r3(st.volumeFraction),
      },
      seek: {
        from_move: rep.fromMove,
        resimulated_moves: rep.resimulatedMoves,
        // FROZEN envelope names (mldxf.py's human output reads
        // applied_chunks / reverted_chunks): the v2 values are
        // the slice counts.
        applied_chunks: rep.appliedSlices,
        reverted_chunks: rep.revertedSlices,
        // §6.5: the slice index of the grid snapshot the seek
        // restored (-1 when none was used).
        snapshot_slice: rep.snapshotSlice,
        seek_ms: r3(rep.seekMs),
      },
    };
  } catch (e) {
    if (e instanceof NamedError) {
      return { ok: false, error: e.code, message: e.message };
    }
    if (e instanceof CamwiseError) {
      return { ok: false, error: e.errorName, message: e.message };
    }
    const err = e as Error;
    return { ok: false, error: "internal_error", message: `${err?.name ?? "Error"}: ${err?.message ?? String(e)}` };
  }
}


export async function main(): Promise<void> {
  const { jobDir, move, timeS } = parseArgs(process.argv.slice(2));
  const body = await simSeekEnvelope(jobDir, move, timeS);
  console.log(JSON.stringify(body));
  process.exit(body.ok === true ? 0 : body.error === "internal_error" ? 2 : 1);
}

if (import.meta.main) void main();
