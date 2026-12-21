// execution/sim_grid.ts — the V4.20 sim stock: a sparse chunk grid
// of multi-interval dexels (V4_SIM_SPEC.md §3).
//
// One grid per job: a 2D map of chunks, each chunk 256×256 columns
// (65,536 columns). A chunk is the allocation unit, the tier unit,
// and the seed unit. A chunk with no cuts is UNALLOCATED — a null
// in the chunk index, solid stock by definition, near-zero memory;
// planes are allocated only when a cut touches the chunk (§3.1–
// §3.2). Planes are structure-of-arrays within a chunk: one
// Float32Array per interval endpoint, all the same length (the
// chunk's column count).
//
// Tier cascade (§3.4), encoded:
//   tier 0: 1 plane (hi0; lo0 is pinned at 0 — the stock bottom)
//   tier 1: 2 planes (lo0, hi0) — one interval [bottom, top]
//   tier 2+: 2×depth planes (lo0, hi0, lo1, hi1, …) — one pair
//     per interval slot, in Z order (slot 0 is the lowest).
// Depth (intervals per column) = max(tier, 1); tier 0 is the
// degenerate one-plane case. The sanity limit is 8 intervals:
// a chunk that needs a 9th interval is a named refusal
// (`sim_intervals_exceeded`), never a silent truncation.
//
// Empty slot (§3.3): lo = topMm, hi = 0.0 (both in-range values —
// no infinities in the buffers, so no comparison surprises). A
// slot becomes filled only by a cut splitting an interval; slots
// are never re-compacted mid-slice (compaction would move
// intervals between slots and invalidate the delta log's endpoint
// indices); a chunk's slot assignment is stable for the chunk's
// lifetime.
//
// This module is host-side (plain Float32Arrays). The GPU buffers
// mirror this layout exactly (sim_kernel.ts): chunk planes
// concatenated in chunk-index order, one chunk table entry per
// chunk. The F10 interface (§11) reads intervals through
// readChunkIntervals — it does not derive intervals from a height.

import type { StockSpec } from "./sim.ts";

/** Columns per chunk side — a chunk is 256×256 columns (§3.2). */
export const CHUNK_COLS = 256;
/** Columns per chunk. */
export const CHUNK_COLUMNS = CHUNK_COLS * CHUNK_COLS;
/** Sanity limit on intervals per column (§3.4, §0.1). */
export const MAX_INTERVALS = 8;

/** Chunk tier (0–8). The tier is a property of the chunk,
 * recorded in the delta-log header's per-chunk tier table (§6.4)
 * and summarised in the job's `sim` section (§7.4). Promotion is
 * one-way — a chunk never demotes. */
export type ChunkTier = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

/** Intervals per column at a tier (tier 0 is the degenerate
 * one-interval, one-plane case). */
export function tierDepth(tier: ChunkTier): number {
  return tier === 0 ? 1 : tier;
}

/** Planes per chunk at a tier (tier 0 stores hi0 only). */
export function tierPlanes(tier: ChunkTier): number {
  return tier === 0 ? 1 : 2 * tier;
}

/** Named refusal (§0.1, §3.4): a chunk needs more intervals than
 * the sanity limit allows. The sim refuses with this code — it
 * never silently truncates a column's interval list. */
export class SimIntervalsExceededError extends Error {
  readonly code = "sim_intervals_exceeded";
  readonly chunk: number;
  readonly needed: number;
  constructor(chunk: number, needed: number) {
    super(
      `sim_intervals_exceeded: chunk ${chunk} needs ${needed} intervals, over the limit of ${MAX_INTERVALS} — ` +
        `a column there holds more re-entrant cuts than the sim represents`,
    );
    this.name = "SimIntervalsExceededError";
    this.chunk = chunk;
    this.needed = needed;
  }
}

/** One chunk's SoA planes. planes[0] is hi0 at tier 0; at tier ≥ 1
 * planes[2*s] is lo_s and planes[2*s+1] is hi_s (slot s, Z order).
 * Each plane is CHUNK_COLUMNS floats, chunk-local column order
 * (localCol = jLocal * 256 + iLocal). */
export type ChunkPlanes = {
  tier: ChunkTier;
  /** Intervals per column (= tierDepth(tier)). */
  depth: number;
  planes: Float32Array[];
};

/** The sparse chunk grid: one per job, one pitch, one origin. */
export type SimGrid = {
  nx: number;
  ny: number;
  pitchMm: number;
  x0: number;
  y0: number;
  topMm: number;
  /** Chunks across / down. */
  chunksX: number;
  chunksY: number;
  /** Per-chunk planes, or null for unallocated (sentinel = solid
   * stock, §3.2). Index = cy * chunksX + cx. */
  chunks: (ChunkPlanes | null)[];
  /** Final tier per chunk (0 for unallocated). The per-chunk tier
   * table (§6.4) is this array, serialised. */
  tiers: Uint8Array;
  /** Spare chunk planes for the seek restores (§6.5): chunks a
   * restore displaced (or emptied) are stashed here instead of
   * freed, and the next restore reuses a spare chunk of matching
   * shape instead of allocating — a full Kookabus restore
   * allocates ~60 MB fresh otherwise, and the garbage accumulates
   * to +240 MB over 4 full jumps under GC lag. The spare holds
   * at most one grid's worth of chunks, only at final-tier shape
   * (a mid-seek chunk is dropped, never stashed), and a chunk
   * leaves the spare when it enters the grid — it is never
   * aliased to a live grid. Null when empty (a fresh grid, or a
   * clone). Not serialised, not compared by gridsEqual. */
  spare: (ChunkPlanes | null)[] | null;
};

/** Chunk index from chunk coordinates. */
export function chunkIndex(grid: SimGrid, cx: number, cy: number): number {
  return cy * grid.chunksX + cx;
}

/** Chunk coordinates of a global column. */
export function chunkOfColumn(grid: SimGrid, i: number, j: number): { cx: number; cy: number; localCol: number } {
  const cx = (i / CHUNK_COLS) | 0;
  const cy = (j / CHUNK_COLS) | 0;
  const localCol = (j - cy * CHUNK_COLS) * CHUNK_COLS + (i - cx * CHUNK_COLS);
  return { cx, cy, localCol };
}

/** Create an empty sparse grid: every chunk unallocated. The
 * pitch is the job's single pitch (chosen after the pre-pass,
 * §8.3) — this constructor does not choose it. */
export function createSimGrid(stock: StockSpec, pitchMm: number, nx: number, ny: number): SimGrid {
  const chunksX = Math.max(1, Math.ceil(nx / CHUNK_COLS));
  const chunksY = Math.max(1, Math.ceil(ny / CHUNK_COLS));
  const n = chunksX * chunksY;
  return {
    nx, ny, pitchMm,
    x0: stock.x_min, y0: stock.y_min, topMm: stock.top_mm,
    chunksX, chunksY,
    chunks: new Array<ChunkPlanes | null>(n).fill(null),
    tiers: new Uint8Array(n),
    spare: null,
  };
}

/** Initialise one chunk's planes at a tier (§3.3). Tier 0: hi0 =
 * topMm. Tier 1: lo0 = 0, hi0 = topMm. Tier 2+: slot 0 carries
 * the given interval (the pre-promotion interval — the caller
 * passes the chunk's current slot-0 interval when promoting, or
 * [0, topMm] when allocating fresh); the new slots start empty
 * (lo = topMm, hi = 0). */
export function initChunkPlanes(
  tier: ChunkTier,
  topMm: number,
  slot0: [number, number] = [0, topMm],
): ChunkPlanes {
  const depth = tierDepth(tier);
  const planes: Float32Array[] = [];
  if (tier === 0) {
    const hi0 = new Float32Array(CHUNK_COLUMNS);
    hi0.fill(slot0[1]);
    planes.push(hi0);
  } else {
    for (let s = 0; s < depth; s++) {
      const lo = new Float32Array(CHUNK_COLUMNS);
      const hi = new Float32Array(CHUNK_COLUMNS);
      if (s === 0) {
        lo.fill(slot0[0]);
        hi.fill(slot0[1]);
      } else {
        lo.fill(topMm);
        hi.fill(0);
      }
      planes.push(lo, hi);
    }
  }
  return { tier, depth, planes };
}

/** Allocate a chunk at a tier (fresh — no cuts yet). Returns the
 * chunk's planes. Throws when the tier exceeds the limit. */
export function allocateChunk(grid: SimGrid, cx: number, cy: number, tier: ChunkTier): ChunkPlanes {
  if (tier > MAX_INTERVALS) {
    throw new SimIntervalsExceededError(chunkIndex(grid, cx, cy), tier);
  }
  const idx = chunkIndex(grid, cx, cy);
  const planes = initChunkPlanes(tier, grid.topMm);
  grid.chunks[idx] = planes;
  grid.tiers[idx] = tier;
  return planes;
}

/** Promote a chunk to a higher tier, keeping its slot-0 interval
 * (§3.3, §5.2 step 4): the new planes carry the current interval
 * in slot 0 and start the new slots empty. One-way — promoting to
 * a lower tier throws. Returns the chunk's planes. */
export function promoteChunk(grid: SimGrid, cx: number, cy: number, newTier: ChunkTier): ChunkPlanes {
  const idx = chunkIndex(grid, cx, cy);
  const cur = grid.chunks[idx];
  if (!cur) return allocateChunk(grid, cx, cy, newTier);
  if (newTier <= cur.tier) {
    throw new Error(`promoteChunk: chunk ${idx} is already tier ${cur.tier}, cannot promote to ${newTier}`);
  }
  if (newTier > MAX_INTERVALS) {
    throw new SimIntervalsExceededError(idx, newTier);
  }
  // The promotion copies the current intervals per column into
  // slot 0 of the new planes (slot 0 is uniform only at
  // allocation; after cuts it varies per column).
  const next = initChunkPlanes(newTier, grid.topMm);
  if (cur.tier === 0) {
    // Tier 0 -> tier N: slot 0's hi is per-column; lo is 0.
    next.planes[0].fill(0);
    next.planes[1].set(cur.planes[0]);
  } else {
    for (let s = 0; s < cur.depth; s++) {
      next.planes[2 * s].set(cur.planes[2 * s]);
      next.planes[2 * s + 1].set(cur.planes[2 * s + 1]);
    }
  }
  grid.chunks[idx] = next;
  grid.tiers[idx] = newTier;
  return next;
}

/** The chunk's planes, or null when unallocated. */
export function chunkPlanesAt(grid: SimGrid, cx: number, cy: number): ChunkPlanes | null {
  return grid.chunks[chunkIndex(grid, cx, cy)];
}

/** Count of allocated chunks. */
export function allocatedChunkCount(grid: SimGrid): number {
  let n = 0;
  for (const c of grid.chunks) if (c) n++;
  return n;
}

/** Accounted host bytes of the allocated planes (§8.3): the sum
 * over allocated chunks of planes × 65,536 columns × 4 B. An
 * unallocated chunk contributes nothing here — its cost is only
 * its index entry (gridIndexBytes). */
export function allocatedPlanesBytes(grid: SimGrid): number {
  let bytes = 0;
  for (const c of grid.chunks) {
    if (!c) continue;
    bytes += c.planes.length * CHUNK_COLUMNS * 4;
  }
  return bytes;
}

/** Accounted host bytes of the chunk index (§8.3): the chunks
 * array (one pointer per chunk in this implementation, 8 B) +
 * the tier table (1 B per chunk). The spec's "~18 KB for a 4×8
 * sheet" counts the tier table only; the pointer array is the
 * implementation's extra ~8 B per chunk (measured in the Slice 8
 * tests — still negligible next to the planes). */
export function gridIndexBytes(grid: SimGrid): number {
  return grid.chunks.length * 8 + grid.tiers.byteLength;
}

/** Accounted host bytes of the whole sparse grid (§8.3): allocated
 * planes + the chunk index. */
export function gridMemoryBytes(grid: SimGrid): number {
  return allocatedPlanesBytes(grid) + gridIndexBytes(grid);
}

/** What the same stock would cost as one dense Tier 0 grid (no
 * sparsity): one float per column. The §8.3 comparison basis —
 * sparse wins exactly when most chunks are unallocated, and
 * loses a little to chunk quantisation when they are not (an
 * allocated chunk is always a whole 256×256 columns). */
export function denseGridBytes(grid: SimGrid): number {
  return grid.nx * grid.ny * 4;
}

/** Allocated columns (the §8.3 cap counts these, not grid columns). */
export function allocatedColumns(grid: SimGrid): number {
  return allocatedChunkCount(grid) * CHUNK_COLUMNS;
}

/** Per-tier chunk counts, for the job's `sim.tiers` summary (§7.4):
 * `{ "0": 130, "1": 10, "2": 4 }` — unallocated chunks count as
 * tier 0 (they read as solid stock). */
export function tierSummary(grid: SimGrid): Record<string, number> {
  const out: Record<string, number> = {};
  for (let k = 0; k < grid.tiers.length; k++) {
    const t = String(grid.tiers[k]);
    out[t] = (out[t] ?? 0) + 1;
  }
  return out;
}

// ---------------------------------------------------------------- reading

/** One interval [lo, hi] of one grid column. An unallocated chunk
 * reads as solid stock: slot 0 is [0, f32(topMm)], higher slots
 * are empty (§3.2 — a rule in the reader, not data). The top is
 * the f32 value the planes hold (initChunkPlanes fills f32), not
 * the f64 topMm: at a top that is not f32-exact (Kookabus 21.8)
 * the two differ by 7.6e-7 mm, and allocated-solid must read
 * identically to unallocated (v426snapprune — snapshot pruning
 * drops solid chunks; stockStats already compares against
 * Math.fround(topMm) for the same reason). */
export function gridColumnInterval(
  grid: SimGrid, col: number, slot: number,
): [number, number] {
  const i = col % grid.nx;
  const j = (col / grid.nx) | 0;
  const { cx, cy, localCol } = chunkOfColumn(grid, i, j);
  const chunk = grid.chunks[chunkIndex(grid, cx, cy)];
  const top = Math.fround(grid.topMm);
  if (!chunk) {
    return slot === 0 ? [0, top] : [top, 0];
  }
  if (slot >= chunk.depth) return [top, 0];
  if (chunk.tier === 0) {
    return slot === 0 ? [0, chunk.planes[0][localCol]] : [top, 0];
  }
  return [chunk.planes[2 * slot][localCol], chunk.planes[2 * slot + 1][localCol]];
}

/** Read one plane value at a global column: endpoint is the §6.3
 * endpoint (2×interval + (0 lo, 1 hi)), NOT the plane index.
 * Tier 0 stores only hi0 (plane 0) — its §6.3 endpoint is 1, and
 * lo0 is pinned at 0 (the stock bottom); at tier ≥ 1 the endpoint
 * IS the plane index. An unallocated chunk reads as solid stock
 * (endpoint 0 → 0, endpoint 1 → f32(topMm); any higher endpoint →
 * the empty-slot convention, lo f32(topMm) / hi 0 — the f32 top
 * the planes hold, see gridColumnInterval). A plane past the
 * chunk's depth reads the same empty convention. (Slice 6: the
 * first draft treated the endpoint as a plane index, so a Tier 0
 * entry's `new` read as 0 — the delta log's Tier 0 values were
 * wrong and nothing consumed them yet.) */
export function gridEndpointValue(grid: SimGrid, gridCol: number, endpoint: number): number {
  const i = gridCol % grid.nx;
  const j = (gridCol / grid.nx) | 0;
  const { cx, cy, localCol } = chunkOfColumn(grid, i, j);
  const chunk = grid.chunks[chunkIndex(grid, cx, cy)];
  const top = Math.fround(grid.topMm);
  if (!chunk) {
    if (endpoint === 0) return 0;
    if (endpoint === 1) return top;
    return endpoint % 2 === 0 ? top : 0;
  }
  if (chunk.tier === 0) {
    if (endpoint === 0) return 0;
    if (endpoint === 1) return chunk.planes[0][localCol];
    return endpoint % 2 === 0 ? top : 0;
  }
  const plane = chunk.planes[endpoint];
  if (!plane) return endpoint % 2 === 0 ? top : 0;
  return plane[localCol];
}

/** Write one endpoint value at a global column (the seek's
 * apply/revert, §6.5): the §6.3 endpoint, tier-aware as in
 * gridEndpointValue. An unallocated chunk is allocated first at
 * the grid's tier for it (the seek grid's tiers ARE the log's
 * final tier table, §6.4 — so a chunk is always built at its
 * final tier, and extra slots start empty, value-preserving).
 * Writing lo0 on a Tier 0 chunk is a no-op when the value is 0
 * (the pinned bottom); any other value, or an endpoint past the
 * chunk's planes, throws — the entry is inconsistent with the
 * tier table. */
export function setGridEndpointValue(grid: SimGrid, gridCol: number, endpoint: number, value: number): void {
  const i = gridCol % grid.nx;
  const j = (gridCol / grid.nx) | 0;
  const { cx, cy, localCol } = chunkOfColumn(grid, i, j);
  const idx = chunkIndex(grid, cx, cy);
  let chunk = grid.chunks[idx];
  if (!chunk) {
    chunk = allocateChunk(grid, cx, cy, grid.tiers[idx] as ChunkTier);
  }
  if (chunk.tier === 0) {
    if (endpoint === 0) {
      if (value !== 0) {
        throw new Error(`setGridEndpointValue: Tier 0 chunk ${idx} lo0 is pinned at 0, cannot set ${value}`);
      }
      return;
    }
    if (endpoint === 1) {
      chunk.planes[0][localCol] = value;
      return;
    }
    throw new Error(`setGridEndpointValue: Tier 0 chunk ${idx} has no endpoint ${endpoint}`);
  }
  const plane = chunk.planes[endpoint];
  if (!plane) {
    throw new Error(`setGridEndpointValue: chunk ${idx} (tier ${chunk.tier}) has no endpoint ${endpoint}`);
  }
  plane[localCol] = value;
}

/** Deep copy of a grid (planes + tiers) — the seek LRU's
 * snapshots (§6.5): a materialised grid is cloned out of the
 * cache, so the caller can mutate it while the snapshot stays. */
export function cloneSimGrid(grid: SimGrid): SimGrid {
  return {
    ...grid,
    chunks: grid.chunks.map((c) =>
      c ? { tier: c.tier, depth: c.depth, planes: c.planes.map((p) => p.slice()) } : null,
    ),
    tiers: new Uint8Array(grid.tiers),
    // A clone is a fresh grid: it does not share the source's
    // spare (a spare chunk is a reusable buffer, and sharing it
    // would let two grids fight over one chunk).
    spare: null,
  };
}

/** Is this chunk still solid stock — its planes exactly the
 * initChunkPlanes(tier, topMm) pattern (tier 0: hi0 all
 * f32(topMm); tier ≥ 1: lo0 all 0, hi0 all f32(topMm), higher
 * slots empty lo f32(topMm) / hi 0)? Whole-chunk exact equality,
 * every plane, every column: a single cut column (an undercut
 * lo0 under an untouched hi0, one filled higher slot, one hi0 a
 * hair below top, a NaN — NaN fails equality) makes it not
 * solid. A solid chunk represents exactly the unallocated
 * reading (§3.2) at any tier, so it can be dropped wherever an
 * unallocated chunk is accepted (snapshot capture,
 * cloneSimGridForSnapshot) and restore / first-touch allocation
 * (allocateChunk at grid.tiers[idx] = initChunkPlanes) reproduces
 * its planes value-for-value. */
export function isSolidChunk(chunk: ChunkPlanes, topMm: number): boolean {
  const top = Math.fround(topMm);
  if (chunk.tier === 0) {
    if (chunk.planes.length !== 1) return false;
    const hi0 = chunk.planes[0];
    if (hi0.length !== CHUNK_COLUMNS) return false;
    for (let i = 0; i < hi0.length; i++) if (hi0[i] !== top) return false;
    return true;
  }
  if (chunk.planes.length !== 2 * chunk.tier) return false;
  for (let s = 0; s < chunk.tier; s++) {
    const loWant = s === 0 ? 0 : top;
    const hiWant = s === 0 ? top : 0;
    const lo = chunk.planes[2 * s];
    const hi = chunk.planes[2 * s + 1];
    if (lo.length !== CHUNK_COLUMNS || hi.length !== CHUNK_COLUMNS) return false;
    for (let i = 0; i < lo.length; i++) if (lo[i] !== loWant) return false;
    for (let i = 0; i < hi.length; i++) if (hi[i] !== hiWant) return false;
  }
  return true;
}

/** Clone a grid for a retained snapshot (§6.5), pruning
 * solid-stock chunks (isSolidChunk): the prepass seeds every
 * chunk any cut may touch, so a capture otherwise retains — and
 * serialises — planes for chunks no cut has reached yet
 * (container slice 2: 125 of 196 chunks, 32.8 MB of 51.4 MB).
 * A pruned chunk is unallocated in the clone; its tiers entry is
 * KEPT (null chunk + tier > 0 is the seek-grid shape —
 * restoreEmptyGrid), so restore promotes/allocates it at the
 * right tier and a direct apply to the clone allocates at the
 * snapshot-time tier. gridsEqual(clone, grid) holds exactly, at
 * every tier and top (the readers return f32(topMm) for solid
 * stock). Solid planes are never copied, so capture does not
 * transiently allocate the reclaimable bytes either. */
export function cloneSimGridForSnapshot(grid: SimGrid): SimGrid {
  return {
    ...grid,
    chunks: grid.chunks.map((c) =>
      c && !isSolidChunk(c, grid.topMm)
        ? { tier: c.tier, depth: c.depth, planes: c.planes.map((p) => p.slice()) }
        : null,
    ),
    tiers: new Uint8Array(grid.tiers),
    spare: null,
  };
}

/** The topmost live interval's hi at a grid column — the column's
 * current top height (unallocated: f32(topMm), the plane value). */
export function gridColumnTop(grid: SimGrid, col: number): number {
  const i = col % grid.nx;
  const j = (col / grid.nx) | 0;
  const { cx, cy, localCol } = chunkOfColumn(grid, i, j);
  const chunk = grid.chunks[chunkIndex(grid, cx, cy)];
  if (!chunk) return Math.fround(grid.topMm);
  if (chunk.tier === 0) return chunk.planes[0][localCol];
  // The topmost live slot: the highest slot whose interval is
  // non-empty (slots are in Z order, §3.1).
  for (let s = chunk.depth - 1; s >= 0; s--) {
    const lo = chunk.planes[2 * s][localCol];
    const hi = chunk.planes[2 * s + 1][localCol];
    if (lo <= hi) return hi;
  }
  return 0;
}

/** Height of the column nearest (x, y) — the verifier's probe read
 * on the interval grid (the DexelGrid heightAt analogue). */
export function gridHeightAt(grid: SimGrid, x: number, y: number): number {
  const i = Math.min(grid.nx - 1, Math.max(0, Math.floor((x - grid.x0) / grid.pitchMm - 0.5)));
  const j = Math.min(grid.ny - 1, Math.max(0, Math.floor((y - grid.y0) / grid.pitchMm - 0.5)));
  return gridColumnTop(grid, j * grid.nx + i);
}

/** The F10 interface (§11, input 1): a chunk's intervals. F10
 * reads the live slots (skipping empty slots, §3.3) — and reads an
 * unallocated chunk as solid stock (§3.2) — it does not derive
 * intervals from a height. The returned planes are VIEWS into the
 * grid's buffers (the caller must not mutate them); for an
 * unallocated chunk the planes are a fresh solid-stock Tier 0. */
export type ChunkIntervals = {
  tier: ChunkTier;
  depth: number;
  allocated: boolean;
  /** SoA planes (views): tier 0 → [hi0]; tier ≥ 1 → [lo0, hi0, …]. */
  planes: Float32Array[];
};

export function readChunkIntervals(grid: SimGrid, cx: number, cy: number): ChunkIntervals {
  const chunk = grid.chunks[chunkIndex(grid, cx, cy)];
  if (!chunk) {
    const hi0 = new Float32Array(CHUNK_COLUMNS);
    hi0.fill(grid.topMm);
    return { tier: 0, depth: 1, allocated: false, planes: [hi0] };
  }
  return { tier: chunk.tier, depth: chunk.depth, allocated: true, planes: chunk.planes };
}

/** Materialise the whole grid as one Tier 0 heights array (the
 * DexelGrid shape) — for the CPU-oracle equivalence test and the
 * view's legacy path. Unallocated chunks read as topMm. */
export function gridToHeights(grid: SimGrid): Float32Array {
  const out = new Float32Array(grid.nx * grid.ny);
  out.fill(grid.topMm);
  for (let cy = 0; cy < grid.chunksY; cy++) {
    for (let cx = 0; cx < grid.chunksX; cx++) {
      const chunk = grid.chunks[chunkIndex(grid, cx, cy)];
      if (!chunk) continue;
      for (let lj = 0; lj < CHUNK_COLS; lj++) {
        const j = cy * CHUNK_COLS + lj;
        if (j >= grid.ny) break;
        const row = j * grid.nx;
        for (let li = 0; li < CHUNK_COLS; li++) {
          const i = cx * CHUNK_COLS + li;
          if (i >= grid.nx) break;
          // gridColumnTop inlined on the chunk's planes: the
          // call form allocated a chunkOfColumn object per
          // column (30M objects on Kookabus, pure GC churn at
          // the equiv/envelope peak). Same rule: the topmost
          // live slot's hi, 0 when no slot is live.
          const lc = lj * CHUNK_COLS + li;
          if (chunk.tier === 0) {
            out[row + i] = chunk.planes[0][lc];
          } else {
            let top = 0;
            for (let sl = chunk.depth - 1; sl >= 0; sl--) {
              const lo = chunk.planes[2 * sl][lc];
              const hi = chunk.planes[2 * sl + 1][lc];
              if (lo <= hi) {
                top = hi;
                break;
              }
            }
            out[row + i] = top;
          }
        }
      }
    }
  }
  return out;
}

/** Downsample a fine-grid heightfield to a coarser stock grid.
 * Pitch coarsens only by exact doubling, so each stock column
 * covers an rx × ry block of fine columns (rx = fineNx /
 * stockNx, ry = fineNy / stockNy, rounded — the grids share an
 * origin, and the last block is clamped at the fine edge).
 * Each stock column takes the MAX of its fine block: the top of
 * the remaining material in the cell. Max (not min) is the
 * conservative read for the verifier's global check — a cell
 * straddling a cut boundary reads its uncut part, never a cut
 * outside the loop — and at probe points (inset deep inside
 * cut regions) every fine column in the block is at the floor,
 * so the max equals the floor. Used by the verifier, which
 * probes on the stock grid while the sim + seek log run on the
 * fine prepass grid (§6.4: the log header describes the
 * sim/prepass grid). */
export function downsampleHeights(
  fine: Float32Array, fineNx: number, fineNy: number,
  stockNx: number, stockNy: number,
): Float32Array {
  const rx = Math.max(1, Math.round(fineNx / stockNx));
  const ry = Math.max(1, Math.round(fineNy / stockNy));
  const out = new Float32Array(stockNx * stockNy);
  for (let j = 0; j < stockNy; j++) {
    const j0 = Math.min(fineNy, j * ry);
    const j1 = Math.min(fineNy, (j + 1) * ry);
    for (let i = 0; i < stockNx; i++) {
      const i0 = Math.min(fineNx, i * rx);
      const i1 = Math.min(fineNx, (i + 1) * rx);
      let top = -Infinity;
      for (let fj = j0; fj < j1; fj++) {
        const row = fj * fineNx;
        for (let fi = i0; fi < i1; fi++) {
          const h = fine[row + fi];
          if (h > top) top = h;
        }
      }
      out[j * stockNx + i] = top === -Infinity ? 0 : top;
    }
  }
  return out;
}
