// execution/sim_prepass.ts — V4.20 §5.1 + §4.3: the CPU pre-pass.
//
// Runs once per job, before any slice is dispatched:
//   1. Fine-grid intersection: inflate each tool by its maximum
//      diameter, sweep it along the toolpath, find the chunks it
//      intersects (on the finest-pitch chunk grid, 0.05 mm pitch,
//      12.8 mm chunks).
//   2. Seed tiers: per intersected chunk, the starting tier from
//      the moves that touch it (bottom-side cuts → Tier 1,
//      re-entrant tool moves → Tier 2, else Tier 0), with the seed
//      reason recorded per chunk. The seed is a LOWER BOUND —
//      bail-and-redo (§5.2) is the exactness backstop.
//   3. Pitch choice: the finest pitch (0.05 mm, coarsening only
//      by exact doubling) keeping ALLOCATED columns ≤ MAX_COLUMNS
//      (25M). An intersected fine chunk's parent coarse chunk is
//      intersected too, and a fine chunk's seeded tier carries up
//      to its parent (max over children).
//   4. Segment bins (§4.3): per-tile lists of segment indices
//      (u32), built once at the chosen pitch, in cut order. The
//      segment data lives once, in the packed segment buffer
//      (84 B/segment, v2 fields + DS lo words — V4.12); the bins store indices.
//   5. Slice list: move ranges of ~30 s (the v1 seek chunk rule —
//      at least one move, accumulate until the elapsed move time
//      reaches the target), each with its dispatch set (the chunks
//      that slice's inflated toolpath intersects).
//
// The pre-pass enumerates the segments twice: once at the fine
// pitch (for the seeds + the pitch choice — it only needs chunk
// ranges) and once at the chosen pitch (for the bins + the packed
// buffer — the per-tile work). Both passes use the same segment
// enumerator, so the bins and the packed buffer always agree on
// the segment order and the skip rules (the sweep's guards:
// above the stock skips in either frame; below the stock skips
// for a bottom cut).

import { arcStepDeg, BASE_PITCH_MM, MAX_COLUMNS, splitF32 } from "./sim.ts";
import type { PreparedSim } from "./sim.ts";
import {
  CHUNK_COLS, CHUNK_COLUMNS, allocateChunk, chunkIndex, createSimGrid,
} from "./sim_grid.ts";
import type { SimGrid } from "./sim_grid.ts";
import { sampleMove } from "./moves.ts";
import type { FlatMove, FlatToolpaths } from "./moves.ts";
import { isReentrant, tierRequirement } from "../model/index.ts";
import type { ToolProfile } from "../model/index.ts";
import { GPU_PROFILE_TSLOT, GPU_PROFILE_DOVETAIL, gpuProfileKind, gpuProfileParam } from "./sim_gpu.ts";
import type { PackedSegments } from "./sim_gpu.ts";

/** One slice (~30 s of cut time) = one dispatchWorkgroups call. */
export const SLICE_CUT_SECONDS = 30;
/** Tiles per chunk side (16×16 columns per tile, §3.2). */
export const TILES_PER_CHUNK_SIDE = 16;
/** The seed reason per chunk (§5.1, the diagnostic §6.4 names). */
export type SeedReason = "top" | "bottom" | "reentrant";

/** One slice plan: the move range + the dispatch set (the chunks
 * that slice's inflated toolpath intersects). */
export interface PrepassSlice {
  index: number;
  startMove: number;
  endMove: number;
  startTimeS: number;
  endTimeS: number;
  /** Chunk indices (chosen-pitch grid), sorted ascending. */
  dispatchChunks: number[];
}

/** The pre-pass's output — the slice manager's input (§9.4). */
export interface PrepassResult {
  /** The chosen pitch (finest keeping allocated columns ≤ cap). */
  pitchMm: number;
  /** True when the pitch was forced (forcePitchMm), not chosen. */
  pitchForced: boolean;
  /** The live grid: pre-allocated at the seeded tiers (§5.1). */
  grid: SimGrid;
  /** Seeded tier per chunk (chosen-pitch grid). */
  seedTiers: Uint8Array;
  /** Seed reason per chunk (parallel to seedTiers). */
  seedReasons: SeedReason[];
  /** Segment bins: key = chunkIdx * 256 + tileIdx → the segment
   * indices (u32) whose inflated bbox intersects that tile, in
   * cut order. */
  bins: Map<number, Uint32Array>;
  /** Total (tile, segment) pairs across all bins (§4.3). */
  binPairCount: number;
  /** The slice list (move ranges + dispatch sets). */
  slices: PrepassSlice[];
  /** The packed segment buffer (84 B/segment — v2 fields +
   * DS lo words, V4.12, see packSegmentsV2). The bins' indices
   * refer to this buffer's order. */
  segments: PackedSegments;
  /** The tool profile per packed segment (parallel to
   * segments.count, in the same order) — the v2 kernel's profile
   * table builder reads it (sim_gpu_v2.ts buildProfileTables);
   * the packed buffer itself carries only the profile kind/param,
   * not the profile. */
  segmentTools: ToolProfile[];
  /** The fine pitch the intersection ran at (always 0.05 mm). */
  finePitchMm: number;
  /** Intersected fine chunks (the §8.3 dense-pack diagnostic). */
  fineChunksIntersected: number;
}

/** The grid-like a segment enumeration needs: pitch, origin,
 * dims, stock top. */
export interface PackGrid {
  pitchMm: number;
  x0: number;
  y0: number;
  nx: number;
  ny: number;
  topMm: number;
}

/** One enumerated segment: the packed segment's fields, before
 * byte packing. The column range is the INFLATED bbox (the
 * segment's swept capsule including the tool radius) at the
 * enumeration pitch. */
export interface SegmentRecord {
  moveIndex: number;
  p0: { x: number; y: number; z: number };
  p1: { x: number; y: number; z: number };
  tool: ToolProfile;
  side: "top" | "bottom";
  /** The tier this segment needs in any chunk it touches. */
  tierNeed: number;
  i0: number;
  i1: number;
  j0: number;
  j1: number;
}

/** Enumerate the segments of a move range at one pitch: each flat
 * move is sampled (arcs at arcStepDeg) and each sample-segment is
 * emitted with its inflated column bbox, in cut order. The sweep's
 * skip rules apply (above the stock skips in either frame; below
 * the stock skips for a bottom cut) — a segment that cannot cut
 * anything is not a segment. */
export function enumerateSegments(
  flat: FlatToolpaths,
  tools: Map<string, ToolProfile>,
  grid: PackGrid,
  startMove: number,
  endMove: number,
): SegmentRecord[] {
  const { pitchMm: pitch, x0, y0, nx, ny, topMm } = grid;
  const colOf = (v: number, origin: number) => Math.floor((v - origin) / pitch - 0.5);
  const out: SegmentRecord[] = [];
  const end = Math.max(startMove, Math.min(endMove, flat.moves.length));
  for (let mi = Math.max(0, startMove); mi < end; mi++) {
    const m: FlatMove = flat.moves[mi];
    const op = flat.operations[m.opIndex];
    const tool = tools.get(op.toolId);
    if (!tool) {
      throw new Error(`tool ${op.toolId} is used by the toolpaths but has no resolved profile`);
    }
    const side = op.side === "bottom" ? "bottom" as const : "top" as const;
    const stepDeg = m.t === "arc" && m.radius != null && m.radius > 0
      ? arcStepDeg(m.radius, pitch)
      : 2;
    const pts = sampleMove(m, stepDeg);
    const R = tool.radiusMm;
    const tierNeed = Math.max(isReentrant(tool) ? tierRequirement(tool) : 0, side === "bottom" ? 1 : 0);
    for (let k = 0; k + 1 < pts.length; k++) {
      const p0 = pts[k];
      const p1 = pts[k + 1];
      // The sweep's guards (§5.1, sim.ts): above the stock cuts
      // nothing in either frame; below the stock cuts nothing for
      // a bottom cut.
      if (Math.min(p0.z, p1.z) >= topMm) continue;
      if (side === "bottom" && Math.max(p0.z, p1.z) <= 0) continue;
      let i0 = colOf(Math.min(p0.x, p1.x) - R, x0);
      let i1 = colOf(Math.max(p0.x, p1.x) + R, x0);
      let j0 = colOf(Math.min(p0.y, p1.y) - R, y0);
      let j1 = colOf(Math.max(p0.y, p1.y) + R, y0);
      if (i1 < 0 || i0 >= nx || j1 < 0 || j0 >= ny) continue;
      i0 = Math.max(0, i0);
      i1 = Math.min(nx - 1, i1);
      j0 = Math.max(0, j0);
      j1 = Math.min(ny - 1, j1);
      out.push({ moveIndex: mi, p0, p1, tool, side, tierNeed, i0, i1, j0, j1 });
    }
  }
  return out;
}

/** The v2 segment stride in bytes (84): the 64 B v1 layout plus
 * 5 lo f32s for the DS-split geometry (V4.12) — p0x/p0y/p1x/p1y
 * and the radius. The v1 stride (GPU_SEGMENT_BYTES, 64 B) is
 * untouched: the v1 kernel's struct is 64 B and its packer still
 * uses it. The z lo words are NOT packed: z never decides
 * membership (cut heights stay f32), so the kernel needs no DS
 * z. The head radius lo is not packed either: the head radius
 * rides in the cross-section table as one f32, and the oracle
 * uses that same f32 value (see tslotBand). */
export const GPU_SEGMENT_BYTES_V2 = 84;

/** Pack enumerated segments into the v2 segment buffer (84 B per
 * segment, §1.2 layout + §5.2 fields + V4.12 DS lo words): bytes
 * 0–23 p0/p1 (f32), 24 R, 28 profile kind, 32 profile param,
 * 36–51 i0/i1/j0/j1 (u32), 52 tier requirement (u32), 56 side
 * (u32: 0 top, 1 bottom), 60 move index (u32), 64 p0x lo, 68
 * p0y lo, 72 p1x lo, 76 p1y lo, 80 R lo (f32 — the low halves of
 * the DS-split geometry; hi is the f32 at 0/4/12/16/24). The
 * profile kind/param are the v1 gpuProfileKind/gpuProfileParam
 * values (flat 0, ball 1, v-bit 2, bull 3 — see sim_gpu.ts);
 * re-entrant tools pack kind 4 with the head diameter as the
 * param (the kernel reads the cross-section, §4.6). */
export function packSegmentsV2(records: SegmentRecord[]): PackedSegments {
  const out = new Uint8Array(records.length * GPU_SEGMENT_BYTES_V2);
  const dv = new DataView(out.buffer);
  records.forEach((rec, idx) => {
    const o = idx * GPU_SEGMENT_BYTES_V2;
    dv.setFloat32(o + 0, rec.p0.x, true);
    dv.setFloat32(o + 4, rec.p0.y, true);
    dv.setFloat32(o + 8, rec.p0.z, true);
    dv.setFloat32(o + 12, rec.p1.x, true);
    dv.setFloat32(o + 16, rec.p1.y, true);
    dv.setFloat32(o + 20, rec.p1.z, true);
    dv.setFloat32(o + 24, rec.tool.radiusMm, true);
    // The profile kind/param are the v1 values (flat 0, ball 1,
    // V-bit 2, bull 3); re-entrant tools pack kind 4 with the head
    // diameter as the param (the kernel reads the cross-section,
    // §4.6).
    const kind = rec.tool.kind === "t-slot" ? GPU_PROFILE_TSLOT : rec.tool.kind === "dovetail" ? GPU_PROFILE_DOVETAIL : gpuProfileKind(rec.tool);
    dv.setUint32(o + 28, kind, true);
    const param = rec.tool.kind === "t-slot" || rec.tool.kind === "dovetail"
      ? (rec.tool.headRadiusMm ?? rec.tool.radiusMm) * 2
      : gpuProfileParam(rec.tool);
    dv.setFloat32(o + 32, param, true);
    dv.setUint32(o + 36, rec.i0, true);
    dv.setUint32(o + 40, rec.i1, true);
    dv.setUint32(o + 44, rec.j0, true);
    dv.setUint32(o + 48, rec.j1, true);
    dv.setUint32(o + 52, rec.tierNeed, true);
    dv.setUint32(o + 56, rec.side === "bottom" ? 1 : 0, true);
    dv.setUint32(o + 60, rec.moveIndex, true);
    // DS lo words (V4.12): the low halves of the split geometry.
    // splitF32's hi IS the f32 already written above (setFloat32
    // rounds the same way), so the pair (hi, lo) represents the
    // f64 endpoint/radius to ~1e-13.
    dv.setFloat32(o + 64, splitF32(rec.p0.x)[1], true);
    dv.setFloat32(o + 68, splitF32(rec.p0.y)[1], true);
    dv.setFloat32(o + 72, splitF32(rec.p1.x)[1], true);
    dv.setFloat32(o + 76, splitF32(rec.p1.y)[1], true);
    dv.setFloat32(o + 80, splitF32(rec.tool.radiusMm)[1], true);
  });
  return { bytes: out, count: records.length };
}

/** Build the slice list from the move times (the v1 seek chunk
 * rule): a slice is at least one move; moves accumulate until the
 * elapsed move time reaches sliceCutSeconds. */
export function buildSliceList(
  flat: FlatToolpaths,
  sliceCutSeconds: number = SLICE_CUT_SECONDS,
): { startMove: number; endMove: number; startTimeS: number; endTimeS: number }[] {
  const totalMoves = flat.moves.length;
  const slices: { startMove: number; endMove: number; startTimeS: number; endTimeS: number }[] = [];
  let startMove = 0;
  while (startMove < totalMoves) {
    const startTime = flat.timeAtMoveStart[startMove];
    let endMove = startMove + 1;
    while (
      endMove < totalMoves &&
      flat.timeAtMoveStart[endMove] - startTime < sliceCutSeconds
    ) {
      endMove++;
    }
    slices.push({
      startMove,
      endMove,
      startTimeS: startTime,
      endTimeS: flat.timeAtMoveStart[endMove],
    });
    startMove = endMove;
  }
  return slices;
}

/** Run the pre-pass (§5.1 + §4.3) on a prepared sim.
 *
 * `seedTierCap` (test hook — Slice 4): cap the seeded tiers at
 * this value, simulating a seed miss (or the streaming case,
 * where no seed exists and every chunk starts at Tier 0).
 * Production never passes it — the seed is the max tierNeed
 * over the moves that touch each chunk. The seed reasons stay
 * as computed (what the pre-pass saw); only the tier is capped,
 * so the kernel's bail (§5.2) fires on the capped chunk. */
export function runPrepass(
  prep: PreparedSim,
  opts: {
    sliceCutSeconds?: number;
    seedTierCap?: number;
    forcePitchMm?: number;
    /** Build the GPU segment bins + packed segment buffer
     * (default true). The CPU slice engine never reads them —
     * createSeekBuilder passes false so a CPU-only build does
     * not retain bins/segments/segmentTools it will never use
     * (bins empty, segments.bytes empty with the true count,
     * segmentTools empty, binPairCount 0). Grid, seed tiers,
     * slices and dispatch sets are identical either way. */
    segmentBins?: boolean;
  } = {},
): PrepassResult {
  const { stock, flat, tools } = prep;
  const sliceCutSeconds = opts.sliceCutSeconds ?? SLICE_CUT_SECONDS;
  const finePitch = BASE_PITCH_MM;
  const fineNx = Math.max(1, Math.ceil(stock.x_mm / finePitch));
  const fineNy = Math.max(1, Math.ceil(stock.y_mm / finePitch));
  const fineGrid: PackGrid = {
    pitchMm: finePitch, x0: stock.x_min, y0: stock.y_min,
    nx: fineNx, ny: fineNy, topMm: stock.top_mm,
  };

  // 1. Fine-grid intersection + seed tiers (max over the moves
  //    that touch each fine chunk).
  let fineRecords: SegmentRecord[] | null = enumerateSegments(flat, tools, fineGrid, 0, flat.moves.length);
  const fineChunksX = Math.max(1, Math.ceil(fineNx / CHUNK_COLS));
  const fineChunksY = Math.max(1, Math.ceil(fineNy / CHUNK_COLS));
  const fineSeed = new Uint8Array(fineChunksX * fineChunksY);
  const fineTouched = new Set<number>();
  for (const rec of fineRecords) {
    const cx0 = Math.floor(rec.i0 / CHUNK_COLS);
    const cx1 = Math.floor(rec.i1 / CHUNK_COLS);
    const cy0 = Math.floor(rec.j0 / CHUNK_COLS);
    const cy1 = Math.floor(rec.j1 / CHUNK_COLS);
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const idx = cy * fineChunksX + cx;
        fineTouched.add(idx);
        if (rec.tierNeed > fineSeed[idx]) fineSeed[idx] = rec.tierNeed;
      }
    }
  }

  // The fine records are dead after the seed carry-up inputs
  // (fineSeed/fineTouched) are built; holding them through the
  // chosen-pitch enumeration kept two full record sets alive at
  // the prepass peak.
  fineRecords = null;

  // 2. Pitch choice: the finest pitch (exact doubling from the
  //    fine pitch) keeping ALLOCATED columns ≤ MAX_COLUMNS. At
  //    doubling level k, a coarse chunk is the parent of 4^k fine
  //    chunks; the allocated columns are (intersected coarse
  //    chunks) × 65,536. The count is recomputed from the fine set
  //    at each level (never from the previous level's indices).
  //    `forcePitchMm` (Slice 8 test/benchmark hook, like
  //    seedTierCap) pins the pitch instead of choosing it — the
  //    cap is bypassed, so the caller can measure a pitch the cap
  //    would refuse (the dense-pack detail comparison, the
  //    full-sheet wall at 0.05/0.1 mm). Production never passes
  //    it; the forced pitch must be an exact doubling of the fine
  //    pitch, or the seed carry-up below is wrong.
  const countAtLevel = (k: number): number => {
    const step = 1 << k;
    const parents = new Set<number>();
    for (const idx of fineTouched) {
      const cx = idx % fineChunksX;
      const cy = Math.floor(idx / fineChunksX);
      parents.add(Math.floor(cy / step) * Math.ceil(fineChunksX / step) + Math.floor(cx / step));
    }
    return parents.size;
  };
  let level = 0;
  let pitchForced = false;
  if (opts.forcePitchMm !== undefined) {
    const ratio = opts.forcePitchMm / finePitch;
    if (ratio < 1 || Math.log2(ratio) % 1 !== 0) {
      throw new Error(
        `forcePitchMm ${opts.forcePitchMm} must be the fine pitch (${finePitch} mm) doubled by an exact power of two`,
      );
    }
    level = Math.log2(ratio);
    pitchForced = true;
  } else {
    while (countAtLevel(level) * CHUNK_COLUMNS > MAX_COLUMNS) level++;
  }
  const pitchMm = finePitch * (1 << level);

  // 3. Carry the seeds up to the chosen pitch (max over children)
  //    and allocate the chosen grid at the seeded tiers.
  const nx = Math.max(1, Math.ceil(stock.x_mm / pitchMm));
  const ny = Math.max(1, Math.ceil(stock.y_mm / pitchMm));
  const grid = createSimGrid(stock, pitchMm, nx, ny);
  const seedTiers = new Uint8Array(grid.chunks.length);
  const seedReasons: SeedReason[] = new Array(grid.chunks.length).fill("top");
  const step = 1 << level;
  for (const idx of fineTouched) {
    const cx = idx % fineChunksX;
    const cy = Math.floor(idx / fineChunksX);
    const pcx = Math.floor(cx / step);
    const pcy = Math.floor(cy / step);
    const pIdx = chunkIndex(grid, pcx, pcy);
    if (fineSeed[idx] > seedTiers[pIdx]) {
      seedTiers[pIdx] = fineSeed[idx];
      seedReasons[pIdx] = fineSeed[idx] >= 2 ? "reentrant" : fineSeed[idx] === 1 ? "bottom" : "top";
    }
  }
  // Slice 4 test hook: cap the seeded tiers (a seed miss — the
  // kernel's bail fires on the capped chunk). Applied after the
  // carry-up and before allocation, so the chunk is allocated at
  // the capped tier and its bins still carry the higher-tier
  // segments.
  if (opts.seedTierCap !== undefined) {
    const cap = Math.max(0, Math.floor(opts.seedTierCap));
    for (let c = 0; c < seedTiers.length; c++) {
      if (seedTiers[c] > cap) seedTiers[c] = cap;
    }
  }
  for (let c = 0; c < grid.chunks.length; c++) {
    // Allocate every intersected chunk at its seeded tier (Tier 0
    // included — an intersected chunk's planes are allocated now,
    // §5.1; unintersected chunks stay unallocated).
    const cx = c % grid.chunksX;
    const cy = Math.floor(c / grid.chunksX);
    const pcx0 = cx * step;
    const pcy0 = cy * step;
    let touched = false;
    for (let fy = pcy0; fy < Math.min(pcy0 + step, fineChunksY) && !touched; fy++) {
      for (let fx = pcx0; fx < Math.min(pcx0 + step, fineChunksX); fx++) {
        if (fineTouched.has(fy * fineChunksX + fx)) { touched = true; break; }
      }
    }
    if (touched) {
      allocateChunk(grid, cx, cy, seedTiers[c] as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8);
    }
  }

  // 4. Chosen-pitch enumeration: bins + slice dispatch sets +
  //    the packed segment buffer, all from the one enumeration.
  const chosenGrid: PackGrid = {
    pitchMm, x0: stock.x_min, y0: stock.y_min, nx, ny, topMm: stock.top_mm,
  };
  const records = enumerateSegments(flat, tools, chosenGrid, 0, flat.moves.length);
  const sliceList = buildSliceList(flat, sliceCutSeconds);
  const moveSlice = new Int32Array(flat.moves.length).fill(-1);
  sliceList.forEach((s, si) => {
    for (let mi = s.startMove; mi < s.endMove; mi++) moveSlice[mi] = si;
  });
  const sliceChunks: Set<number>[] = sliceList.map(() => new Set<number>());
  const wantBins = opts.segmentBins !== false;
  // Bins by counting sort into one index array: the old form
  // pushed every (segment, tile) pair into a JS number[] list
  // per tile, then copied each list into a Uint32Array — both
  // forms alive at once (~12 B/pair transient). Bin contents
  // and order (ascending segment index) are identical; each
  // bin is a view into the one index array.
  const totalTiles = grid.chunks.length * 256;
  const tileCounts = wantBins ? new Uint32Array(totalTiles) : null;
  let binPairCount = 0;
  const forEachTile = (rec: SegmentRecord, fn: (key: number) => void): void => {
    const cx0 = Math.floor(rec.i0 / CHUNK_COLS);
    const cx1 = Math.floor(rec.i1 / CHUNK_COLS);
    const cy0 = Math.floor(rec.j0 / CHUNK_COLS);
    const cy1 = Math.floor(rec.j1 / CHUNK_COLS);
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const chunkIdx = chunkIndex(grid, cx, cy);
        const tx0 = Math.floor((rec.i0 - cx * CHUNK_COLS) / TILES_PER_CHUNK_SIDE);
        const tx1 = Math.floor((rec.i1 - cx * CHUNK_COLS) / TILES_PER_CHUNK_SIDE);
        const ty0 = Math.floor((rec.j0 - cy * CHUNK_COLS) / TILES_PER_CHUNK_SIDE);
        const ty1 = Math.floor((rec.j1 - cy * CHUNK_COLS) / TILES_PER_CHUNK_SIDE);
        for (let ty = Math.max(0, ty0); ty <= Math.min(TILES_PER_CHUNK_SIDE - 1, ty1); ty++) {
          for (let tx = Math.max(0, tx0); tx <= Math.min(TILES_PER_CHUNK_SIDE - 1, tx1); tx++) {
            fn(chunkIdx * 256 + (ty * TILES_PER_CHUNK_SIDE + tx));
          }
        }
      }
    }
  };
  records.forEach((rec) => {
    const cx0 = Math.floor(rec.i0 / CHUNK_COLS);
    const cx1 = Math.floor(rec.i1 / CHUNK_COLS);
    const cy0 = Math.floor(rec.j0 / CHUNK_COLS);
    const cy1 = Math.floor(rec.j1 / CHUNK_COLS);
    const si = moveSlice[rec.moveIndex];
    if (si >= 0) {
      for (let cy = cy0; cy <= cy1; cy++) {
        for (let cx = cx0; cx <= cx1; cx++) {
          sliceChunks[si].add(chunkIndex(grid, cx, cy));
        }
      }
    }
    if (tileCounts) {
      forEachTile(rec, (key) => {
        tileCounts[key]++;
        binPairCount++;
      });
    }
  });
  const bins = new Map<number, Uint32Array>();
  if (tileCounts) {
    const binIndices = new Uint32Array(binPairCount);
    const cursor = new Uint32Array(totalTiles);
    let offset = 0;
    for (let key = 0; key < totalTiles; key++) {
      cursor[key] = offset;
      offset += tileCounts[key];
    }
    records.forEach((rec, segIdx) => {
      forEachTile(rec, (key) => {
        binIndices[cursor[key]++] = segIdx;
      });
    });
    offset = 0;
    for (let key = 0; key < totalTiles; key++) {
      const count = tileCounts[key];
      if (count > 0) bins.set(key, binIndices.subarray(offset, offset + count));
      offset += count;
    }
  }
  const slices: PrepassSlice[] = sliceList.map((s, si) => ({
    index: si,
    startMove: s.startMove,
    endMove: s.endMove,
    startTimeS: s.startTimeS,
    endTimeS: s.endTimeS,
    dispatchChunks: [...sliceChunks[si]].sort((a, b) => a - b),
  }));
  const segments = wantBins
    ? packSegmentsV2(records)
    : { bytes: new Uint8Array(0), count: records.length };
  const segmentTools = wantBins ? records.map((rec) => rec.tool) : [];
  return {
    pitchMm,
    pitchForced,
    grid,
    seedTiers,
    seedReasons,
    bins,
    binPairCount,
    slices,
    segments,
    segmentTools,
    finePitchMm: finePitch,
    fineChunksIntersected: fineTouched.size,
  };
}
