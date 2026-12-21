// execution/sim_slices.ts — V4.20 §9.4: the slice manager (host).
//
// One manager per sim owns: the grid (pre-allocated at the seeded
// tiers by the pre-pass, §5.1), the slice list, the per-chunk
// tiers (seeded by the pre-pass, upgraded by bails §5.2), the
// segment bins (§4.3), the staging buffer (Slice 6), and the
// delta-log builder (Slice 6 — the per-slice entries are
// accumulated here from the recorder, §6.2/§6.3). It drives the
// slice loop (dispatch the slice's chunks → read staging → bail?
// upgrade+redo the bailed chunks : append log → next slice) and
// yields between slices (the steppable structure of buildSeekData
// — createSeekBuilder / stepSeekBuilder — is kept, with the step
// now a slice dispatch instead of a CPU simulateRange).
//
// The slice ENGINE is pluggable: the CPU interval oracle (§10)
// is the first engine (it never bails — lazy promotion — so the
// bail path is unreachable through it and the manager asserts
// that; Slice 4 wires the bail-and-redo loop and the GPU engine).
// The GPU engine (Slice 3) runs the same slice list through the
// v2 kernel; the manager, the tiers, and the delta log do not
// change between engines.

import { beginIntervalSlice, createIntervalRecorder, simulateRangeIntervals } from "./sim.ts";
import type { PreparedSim, IntervalRecorder } from "./sim.ts";
import { gridEndpointValue, tierSummary } from "./sim_grid.ts";
import type { PrepassResult, PrepassSlice } from "./sim_prepass.ts";
import { isReentrant, tierRequirement } from "../model/index.ts";
import type { ToolProfile } from "../model/index.ts";
import { buildProfileTable } from "./sim_tables.ts";

/** One delta-log entry (v2, §6.3): the endpoint's value before
 * the slice (old) and after it (new). The entry is 16 B on disk
 * (u32 col, u32 endpoint, f32 old, f32 new). */
export interface DeltaEntry {
  col: number;
  endpoint: number;
  old: number;
  new: number;
}

/** One slice's delta entries in packed SoA form (16 B/entry —
 * the v2 log entry, §6.3): four parallel typed arrays, no
 * per-entry objects. The in-memory log for Kookabus is 27.7M
 * entries — as JS objects ~6 GB, packed 443 MB. A slice's
 * entries are one PackedDeltaEntries (its four arrays are
 * allocated per slice, sized exactly — no doubling waste, no
 * retention beyond the slice's own entries). */
export interface PackedDeltaEntries {
  cols: Uint32Array;
  endpoints: Uint32Array;
  olds: Float32Array;
  news: Float32Array;
}

/** Entry count of a packed slice. */
export function packedEntriesLength(e: PackedDeltaEntries): number {
  return e.cols.length;
}

/** One entry as a (transient) DeltaEntry — for single-entry
 * access in tests and diagnostics, never for iterating a whole
 * log (that allocates one object per entry). */
export function packedEntryAt(e: PackedDeltaEntries, k: number): DeltaEntry {
  return { col: e.cols[k], endpoint: e.endpoints[k], old: e.olds[k], new: e.news[k] };
}

/** The empty packed slice (a slice with no entries). */
export function emptyPackedEntries(): PackedDeltaEntries {
  return {
    cols: new Uint32Array(0),
    endpoints: new Uint32Array(0),
    olds: new Float32Array(0),
    news: new Float32Array(0),
  };
}

/** Concatenate packed slices into one (the wave-split slice's
 * entries are the concatenation of its waves' entries, in wave
 * order — the order within a slice is not significant, §6). */
export function concatPackedEntries(parts: PackedDeltaEntries[]): PackedDeltaEntries {
  // One part: return it as-is (the caller hands over ownership
  // of the parts) instead of copying the whole slice while the
  // part is still retained — the common single-wave case.
  if (parts.length === 1) return parts[0];
  let n = 0;
  for (const p of parts) n += p.cols.length;
  const cols = new Uint32Array(n);
  const endpoints = new Uint32Array(n);
  const olds = new Float32Array(n);
  const news = new Float32Array(n);
  let off = 0;
  for (const p of parts) {
    cols.set(p.cols, off);
    endpoints.set(p.endpoints, off);
    olds.set(p.olds, off);
    news.set(p.news, off);
    off += p.cols.length;
  }
  return { cols, endpoints, olds, news };
}

/** Deep copy of a packed slice (the tamper tests' clone). */
export function clonePackedEntries(e: PackedDeltaEntries): PackedDeltaEntries {
  return {
    cols: e.cols.slice(),
    endpoints: e.endpoints.slice(),
    olds: e.olds.slice(),
    news: e.news.slice(),
  };
}

/** A chunk the kernel bailed on (§5.2): the tier it needs and the
 * move that triggered the bail. */
export interface SliceBail {
  chunkIdx: number;
  requiredTier: number;
  moveIndex: number;
}

/** One slice's outcome (the ComputeResult's per-slice outcome,
 * §9.1). */
export interface SliceOutcome {
  sliceIndex: number;
  moves: number;
  /** Distinct columns whose intervals changed in the slice
   * (computed from the entries — the same definition for both
   * engines; the CPU engine's loweredWrites counts per-segment
   * writes, which is a different number and stays in the oracle
   * stats, not here). */
  changed: number;
  /** Delta-log entries recorded for the slice. */
  entries: number;
  /** The entries themselves, when the engine gathered them
   * (the GPU engine, Slice 6 — its `new` heights come from the
   * gather kernel, because the host grid is stale for GPU runs;
   * the CPU engine leaves this absent and finishSlice gathers
   * from the recorder against the live host grid). Packed SoA —
   * one slice's entries as four typed arrays, never objects
   * (the retained log for Kookabus is 27.7M entries). */
  deltaEntries?: PackedDeltaEntries;
  /** Bails resolved during the slice (empty for the CPU engine,
   * which never bails — §5.4). Each entry is one chunk's
   * upgrade: the tier it needed and the move that triggered it. */
  bails: SliceBail[];
}

/** A slice engine: runs one slice's dispatch set on a grid. The
 * manager owns the loop; the engine owns the per-slice work.
 * Contract (§5.2): runSlice returns only after the slice is
 * fully applied — a bailing engine (the GPU engine, Slice 4)
 * upgrades and re-dispatches inside runSlice, so the outcome's
 * `bails` is the RECORD of bails resolved during the slice, not
 * a pending failure. The CPU engine never bails (lazy promotion,
 * §5.4) and returns `bails: []`. */
export interface SliceEngine {
  runSlice(manager: SliceManager, slice: PrepassSlice): Promise<SliceOutcome> | SliceOutcome;
}

/** One sim's slice manager (§9.4). */
export interface SliceManager {
  prep: PreparedSim;
  prepass: PrepassResult;
  /** The live grid (the pre-pass's grid, mutated in place). */
  grid: PrepassResult["grid"];
  /** The live per-chunk tiers (a copy of the seed tiers —
   * upgraded by bails, §5.2). */
  tiers: Uint8Array;
  /** The next slice to run. */
  nextSlice: number;
  /** The per-slice delta entries, in slice order — packed SoA
   * (§6.3, 16 B/entry), one PackedDeltaEntries per slice. The
   * retained log for Kookabis is 27.7M entries: packed 443 MB,
   * as JS objects ~6 GB (the Slice 6 buildSeekData OOM). */
  deltaEntries: PackedDeltaEntries[];
  /** Per-slice outcomes, in slice order. */
  sliceOutcomes: SliceOutcome[];
  /** The interval recorder (one per manager; reset per slice). */
  recorder: IntervalRecorder;
  engine: SliceEngine;
  /** Whether the per-slice delta entries and outcomes are
   * retained (default true — the seek log's source). A wall-only
   * run (Slice 8 benchmark) sets this false: Kookabus records
   * 27.7M entries, which as JS objects is ~6 GB and OOMs this
   * VM — the entries are validated per slice either way, just
   * not kept. */
  retainDeltaLog: boolean;
  /** Running totals, kept in both modes so sliceRunResult stays
   * honest when retention is off (the retained arrays are empty
   * then). */
  totalMoves: number;
  totalChanged: number;
  totalEntries: number;
}

/** Create a slice manager for a prepared sim + its pre-pass. */
export function createSliceManager(
  prep: PreparedSim,
  prepass: PrepassResult,
  engine: SliceEngine = createCpuSliceEngine(),
  opts: { retainDeltaLog?: boolean } = {},
): SliceManager {
  const recorder = createIntervalRecorder();
  recorder.recordValues = opts.retainDeltaLog ?? true;
  return {
    prep,
    prepass,
    grid: prepass.grid,
    tiers: new Uint8Array(prepass.seedTiers),
    nextSlice: 0,
    deltaEntries: [],
    sliceOutcomes: [],
    recorder,
    engine,
    retainDeltaLog: opts.retainDeltaLog ?? true,
    totalMoves: 0,
    totalChanged: 0,
    totalEntries: 0,
  };
}

/** The recorder's dedupe marks bytes (§6.2): the per-chunk
 * endpoint bitmask arrays (128 KB per chunk that recorded in
 * this run), bounded by the allocated chunks — not by the
 * entries recorded (the old mark Map grew one entry per
 * distinct (column, endpoint) ever recorded — 27.7M keys ≈
 * 2–3 GB for Kookabus). The arrays are allocated lazily per
 * chunk and reused across slices (cleared per slice via the
 * markKeys clear list), so the total does not grow with the
 * slice count. */
export function recorderMarksBytes(manager: SliceManager): number {
  let n = 0;
  for (const arr of manager.recorder.marks.values()) n += arr.byteLength;
  return n;
}

/** Distinct values in a column/key list, by sort + run count:
 * the Set form allocated ~50 B/entry of hash table per slice
 * (millions of entries on the big jobs) where this is 4 B/entry
 * of typed array. Exact same count. */
export function countDistinct(values: ArrayLike<number>): number {
  if (values.length === 0) return 0;
  const sorted = new Uint32Array(values.length);
  for (let k = 0; k < values.length; k++) sorted[k] = values[k];
  sorted.sort();
  let distinct = 1;
  for (let k = 1; k < sorted.length; k++) {
    if (sorted[k] !== sorted[k - 1]) distinct++;
  }
  return distinct;
}

/** The CPU slice engine (§10 oracle): runs the slice's moves
 * through simulateRangeIntervals on the manager's grid. It never
 * bails — the oracle promotes lazily (§5.4) — and it records the
 * slice's writes into the manager's recorder (beginIntervalSlice
 * first, so the marks are per-slice). */
export function createCpuSliceEngine(): SliceEngine {
  return {
    runSlice(manager: SliceManager, slice: PrepassSlice): SliceOutcome {
      const { grid, prep, recorder } = manager;
      beginIntervalSlice(recorder, slice.index);
      simulateRangeIntervals(
        grid, prep.flat, prep.tools, slice.startMove, slice.endMove, recorder,
      );
      // changed = distinct columns with an entry (the same
      // definition the GPU engine uses — Slice 6; the oracle's
      // loweredWrites counts per-segment writes and stays in the
      // oracle stats, not here).
      return {
        sliceIndex: slice.index,
        moves: slice.endMove - slice.startMove,
        // Distinct markKeys == distinct columns (the key is
        // chunkIdx * 65536 + localCol, one per entry).
        changed: countDistinct(recorder.markKeys),
        entries: recorder.endpoints.length,
        bails: [],
      };
    },
  };
}

/** Run the next slice (or null when all slices are done). After
 * the engine returns, the per-slice delta entries are gathered:
 * for each recorded (col, endpoint, old), the new value is read
 * from the grid — the entry is (col, endpoint, old, new). A bail
 * is an error until Slice 4 wires bail-and-redo (§5.2): the CPU
 * engine never bails, so a bail here means an engine bug. */
export function stepSlice(manager: SliceManager): SliceOutcome | null {
  const slice = manager.prepass.slices[manager.nextSlice];
  if (!slice) return null;
  const outcome = manager.engine.runSlice(manager, slice);
  if (outcome instanceof Promise) {
    throw new Error("stepSlice is synchronous — use stepSliceAsync for an async engine");
  }
  return finishSlice(manager, outcome);
}

/** Run the next slice with an async engine (the GPU engine,
 * Slice 3). Same gathering as stepSlice. */
export async function stepSliceAsync(manager: SliceManager): Promise<SliceOutcome | null> {
  const slice = manager.prepass.slices[manager.nextSlice];
  if (!slice) return null;
  const outcome = await manager.engine.runSlice(manager, slice);
  return finishSlice(manager, outcome);
}

/** Shared post-slice work: delta-entry gathering. A GPU outcome
 * carries its entries (gathered on the device, §6.2 — the host
 * grid is stale for GPU runs, so the `new` heights must come
 * from the gather kernel, not from a host grid read); a CPU
 * outcome is gathered here from the recorder against the live
 * host grid. Bails in the outcome are the engine's resolved
 * record (§5.2 — the GPU engine upgrades and re-dispatches
 * inside runSlice, so the slice is fully applied by the time
 * the outcome returns; a bail here is not a failure).
 * Checkpoints are written only after a successful sweep, so a
 * bail never leaves a stale checkpoint. */
function finishSlice(manager: SliceManager, outcome: SliceOutcome): SliceOutcome {
  const { recorder, grid } = manager;
  if (outcome.deltaEntries) {
    if (outcome.deltaEntries.cols.length !== outcome.entries) {
      throw new Error(
        `slice ${outcome.sliceIndex}: the engine reported ${outcome.entries} entries but returned ${outcome.deltaEntries.cols.length}`,
      );
    }
    // Retained only when the log is wanted — the count is
    // validated either way, the arrays are dropped otherwise.
    if (manager.retainDeltaLog) manager.deltaEntries.push(outcome.deltaEntries);
  } else {
    if (manager.retainDeltaLog) {
      // The CPU path gathers from the recorder into packed
      // arrays (no per-entry objects — the recorder's
      // cols/endpoints/olds are parallel number arrays, and the
      // `new` heights come from the live host grid).
      const n = recorder.cols.length;
      const cols = new Uint32Array(n);
      const endpoints = new Uint32Array(n);
      const olds = new Float32Array(n);
      const news = new Float32Array(n);
      for (let k = 0; k < n; k++) {
        cols[k] = recorder.cols[k];
        endpoints[k] = recorder.endpoints[k];
        olds[k] = recorder.olds[k];
        news[k] = gridEndpointValue(grid, recorder.cols[k], recorder.endpoints[k]);
      }
      manager.deltaEntries.push({ cols, endpoints, olds, news });
    }
  }
  if (manager.retainDeltaLog) manager.sliceOutcomes.push(outcome);
  manager.totalMoves += outcome.moves;
  manager.totalChanged += outcome.changed;
  manager.totalEntries += outcome.entries;
  manager.nextSlice++;
  return outcome;
}

/** The full slice run (§9.1 ComputeResult fields). */
export interface SliceRunResult {
  sliceOutcomes: SliceOutcome[];
  /** Per-chunk final tier table (§6.4). */
  finalTiers: Record<string, number>;
  /** Delta-log bytes (entries × 16 B, §6.3). */
  deltaLogBytes: number;
  totalMoves: number;
  totalChanged: number;
  totalEntries: number;
}

/** Run all slices to completion (synchronous engine). */
export function runAllSlices(manager: SliceManager): SliceRunResult {
  let outcome: SliceOutcome | null;
  while ((outcome = stepSlice(manager)) !== null) {
    // The loop is the work; outcomes accumulate on the manager.
  }
  return sliceRunResult(manager);
}

/** Run all slices to completion (async engine). */
export async function runAllSlicesAsync(manager: SliceManager): Promise<SliceRunResult> {
  let outcome: SliceOutcome | null;
  while ((outcome = await stepSliceAsync(manager)) !== null) {
    // The loop is the work; outcomes accumulate on the manager.
  }
  return sliceRunResult(manager);
}

/** The full slice run (§9.1 ComputeResult fields). Exported for
 * engines that drive the slice loop themselves (the v2 GPU
 * engine reports progress per slice — sim_gpu_v2.ts). The totals
 * come from the manager's counters, so they are right even when
 * retention is off (then sliceOutcomes is empty — the retained
 * per-slice detail is what the flag drops). */
export function sliceRunResult(manager: SliceManager): SliceRunResult {
  return {
    sliceOutcomes: manager.sliceOutcomes,
    finalTiers: tierSummary(manager.grid),
    deltaLogBytes: manager.totalEntries * 16,
    totalMoves: manager.totalMoves,
    totalChanged: manager.totalChanged,
    totalEntries: manager.totalEntries,
  };
}

/** Build the §9.1 tool table from a prepared sim's tools: the
 * re-entrant flag + tier requirement per tool, with the §4.5
 * profile table attached (absent for flat + re-entrant tools —
 * flat needs no table, re-entrant tools use the cross-section). */
export function toolTableForCompute(
  tools: Map<string, ToolProfile>,
): { toolId: string; kind: string; radiusMm: number; reentrant: boolean; tierRequirement: number; profileTable?: Float32Array }[] {
  return [...tools.entries()].map(([toolId, tool]) => {
    const entry: {
      toolId: string; kind: string; radiusMm: number; reentrant: boolean;
      tierRequirement: number; profileTable?: Float32Array;
    } = {
      toolId,
      kind: tool.kind,
      radiusMm: tool.radiusMm,
      reentrant: isReentrant(tool),
      tierRequirement: tierRequirement(tool),
    };
    if (!isReentrant(tool) && tool.kind !== "flat") {
      entry.profileTable = buildProfileTable(tool);
    }
    return entry;
  });
}
