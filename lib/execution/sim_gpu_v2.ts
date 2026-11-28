// execution/sim_gpu_v2.ts — the v2 sweep kernel (V4.20 Slice 3, spec §4).
//
// One workgroup per TILE (16×16 columns, 256 threads), not one per
// segment: each thread owns one column, the workgroup loops over
// the tile's binned segments (§4.3), and the min is a plain
// read-modify-write in shared memory — NO atomics (ownership
// removes them: one thread per column, one workgroup per tile, so
// no two threads ever touch the same column). The per-column math
// is the v1 kernel's `segmentCut` copied VERBATIM (same
// expressions, same order) so flat Tier 0 is bit-identical to the
// v1 kernel (§12.3); profiled tools read the §4.5 profile table
// instead of the analytic heightAt, so a profiled column differs
// from v1 by at most the table error (0.1 mm, PROFILE_TABLE_MAX_
// ERROR_MM — the spec §4.5 < 1e-4 mm claim is unachievable with a
// uniform r² table; see sim_tables.ts).
//
// Tier mapping (§4.7): Tier 0 — the top cut lowers hi0 (plane 0).
// Tier 1 — the same kernel twice in effect: top-side segments min
// hi0 (plane 1), bottom-side segments max lo0 (plane 0) via the
// flipped cut (z' = topMm − z, newLo = min(topMm, topMm −
// flippedCut), applied only when newLo > lo — the Slice 1 oracle's
// applyBottomCut). The segment's side is word 14 of the packed
// struct; the branch is uniform per segment. A Tier 0 chunk has
// no bottom segments in its bins (the seed is the max tierNeed),
// so the branch is uniform there too.
//
// Depth ≤ 4 lives in workgroup memory (`var<workgroup> tile:
// array<f32, 2048>` = 8 KB of the 16 KB budget, planes × 256
// columns); depth 5–8 stays in global memory (plain coalesced
// reads/writes, no atomics — the same per-segment update, just
// without the shared tile). Slice 3's engine refuses Tier 2+
// slices, so the global path is unreachable here; it exists so
// Slice 5's interval kernel does not have to re-derive it.
//
// Buffers (per manager run, created once, reused across slices):
// planes (all allocated chunks' planes concatenated chunk-major),
// segments (the pre-pass's packed buffer), binOffsets + binIndices
// (the per-tile segment lists), tableOffsets + tables (the §4.5
// profile tables, deduped by profile), chunkMeta (one vec2<u32>
// per chunk: tier, plane offset in floats), dispatchTiles (the
// slice's non-empty tiles as (chunkIdx, tileInChunk) pairs,
// rewritten per slice), params (the grid dims + the tileBase of
// the current dispatch chunk), bailFlags (one u32 per dispatched
// tile — the §5.2 bail flag, Slice 4; Slice 6 folds it into the
// staging region's header word, §6.2).
//
// Dispatch (§5.2): one dispatchWorkgroups call per slice launches
// all its workgroups (chunked at GPU_MAX_DISPATCH 65535 — the
// container's ~9,500 non-empty tiles fit in one call per slice; a
// 4×8 sheet's tiles need several). Only NON-EMPTY tiles are
// dispatched (a tile with no segments in its bin is not
// intersected work). Each dispatch chunk gets its own submit
// with tileBase rewritten in the params uniform (the v1 pattern:
// queue order guarantees a dispatch sees its own chunk's data).
//
// The GPU engine cannot count changed columns until the staging
// buffer lands in Slice 6, so its SliceOutcome reports changed 0
// / entries 0 — a placeholder, not a measurement (the manager's
// recorder is empty for the GPU engine, so finishSlice gathers
// nothing). The delta-log bytes are 0 until Slice 6.

import { prepareSim } from "./sim.ts";
import type { PreparedSim } from "./sim.ts";
import {
  GPU_MAX_DISPATCH, GPU_PROFILE_FLAT, GPU_PROFILE_TSLOT,
  adapterLabel, gpuProfileKind, gpuProfileParam, requestGpuDevice,
} from "./sim_gpu.ts";
import type { GpuSimResult } from "./sim_gpu.ts";
import {
  CHUNK_COLUMNS, gridToHeights, promoteChunk, tierPlanes,
} from "./sim_grid.ts";
import type { ChunkTier, SimGrid } from "./sim_grid.ts";
import { runPrepass, TILES_PER_CHUNK_SIDE } from "./sim_prepass.ts";
import type { PrepassResult, PrepassSlice } from "./sim_prepass.ts";
import { buildProfileTable, PROFILE_TABLE_SIZE } from "./sim_tables.ts";
import { createSliceManager, sliceRunResult, stepSliceAsync } from "./sim_slices.ts";
import type { SliceBail, SliceEngine, SliceManager, SliceOutcome } from "./sim_slices.ts";
import { isReentrant } from "../model/index.ts";

/** The v2 sweep kernel handles Tier 0/1 only (Slice 3). A chunk
 * seeded at Tier 2+ needs the interval kernel (Slice 5) — the
 * engine refuses the job with a named error, never a wrong sim. */
export const V2_MAX_SEED_TIER = 1;
/** Tiles per chunk (16×16 = 256). */
const TILES_PER_CHUNK = TILES_PER_CHUNK_SIDE * TILES_PER_CHUNK_SIDE;
/** Workgroup-memory tile: depth ≤ 4 → at most 8 planes × 256
 * columns = 2048 floats (8 KB of the 16 KB budget). */
const SHARED_TILE_FLOATS = 2048;
/** The deepest tier the shared-memory tile covers (depth ≤ 4). */
const SHARED_MAX_TIER = 4;
/** Defensive bound on bail-and-redo rounds for one chunk (§5.2:
 * at most once per tier climbed; tiers cap at 8, so 8 is
 * unreachable in practice — each round strictly raises the
 * chunk's tier). */
const MAX_BAIL_ROUNDS = 8;
/** Flag word packing (§5.2 step 3): (requiredTier << 24) |
 * moveIndex. moveIndex < 2^24 (jobs have far fewer moves —
 * Kookabus has 71,175). */
const BAIL_MOVE_MASK = 0xffffff;

/** The compute shader. `planes` is the chunk planes buffer (§3.1
 * SoA, chunk-major); `segments` the packed segments (v2 fields);
 * `chunkMeta` one vec2<u32> per chunk (tier, plane offset in
 * floats); `binOffsets`/`binIndices` the per-tile segment lists
 * (§4.3); `tableOffsets`/`tables` the §4.5 profile tables;
 * `dispatchTiles` the slice's non-empty tiles (one vec2<u32>
 * (chunkIdx, tileInChunk) per workgroup); `params` the grid
 * dims + the tileBase of the current dispatch chunk. */
export const GPU_SHADER_WGSL_V2 = /* wgsl */ `
struct Segment {
  p0x: f32, p0y: f32, p0z: f32,
  p1x: f32, p1y: f32, p1z: f32,
  radius: f32,
  profileKind: u32,
  profileParam: f32,
  i0: u32, i1: u32, j0: u32, j1: u32,
  tierReq: u32, side: u32, moveIndex: u32,
};

struct Params {
  nx: u32,
  ny: u32,
  pitch: f32,
  x0: f32,
  y0: f32,
  topMm: f32,
  chunksX: u32,
  tileBase: u32,
};

@group(0) @binding(0) var<storage, read_write> planes: array<f32>;
@group(0) @binding(1) var<storage, read> segments: array<Segment>;
@group(0) @binding(2) var<storage, read> chunkMeta: array<vec2<u32>>;
@group(0) @binding(3) var<storage, read> binOffsets: array<u32>;
@group(0) @binding(4) var<storage, read> binIndices: array<u32>;
@group(0) @binding(5) var<storage, read> tableOffsets: array<u32>;
@group(0) @binding(6) var<storage, read> tables: array<f32>;
@group(0) @binding(7) var<storage, read> dispatchTiles: array<vec2<u32>>;
@group(0) @binding(8) var<uniform> params: Params;
// Bail-and-redo (§5.2, Slice 4): one flag word per dispatched
// tile in the current dispatch call, indexed by the dispatch
// position (params.tileBase + workgroup_id). The flag packs
// (requiredTier << 24) | moveIndex (§6.2: the tile's bail flag
// lives in its staging region's header word — Slice 6 folds
// this buffer into the staging header; until then it is a
// dedicated buffer). Only thread 0 of a bailing workgroup
// writes (the condition is uniform); a plain store, no atomic.
@group(0) @binding(9) var<storage, read_write> bailFlags: array<u32>;

var<workgroup> tile: array<f32, 2048>;

const INF: f32 = 3.4028234663852886e+38;

// The §4.5 profile table: entry k = heightAt(R·√(k/(N−1))).
// Indexed by u = r²/R², lerped — the host's tableHeightAt in
// sim_tables.ts, in f32. The flat kind never reads the table.
fn tableHeightAt(tableBase: u32, r: f32, R: f32) -> f32 {
  let u = clamp((r * r) / (R * R), 0.0, 1.0);
  let f = u * 255.0;
  let k = min(u32(floor(f)), 254u);
  let frac = f - f32(k);
  let a = tables[tableBase + k];
  let b = tables[tableBase + k + 1u];
  return a + frac * (b - a);
}

// Envelope height h(r) above the tip at radius r — the v1
// heightAt, with the analytic profiled branches replaced by the
// §4.5 table lookup (the table already encodes the profile, so
// the param is unused here). Flat returns 0.0; T-slot (kind 4)
// returns 0.0 — unreachable, main() skips kind-4 segments (the
// band is the Slice 5 interval kernel's work).
fn heightAt(kind: u32, param: f32, radius: f32, r: f32, tableBase: u32) -> f32 {
  if (kind == 0u) { return 0.0; } // flat
  if (kind == 4u) { return 0.0; } // T-slot — skipped by main()
  return tableHeightAt(tableBase, r, radius);
}

// The cut height for one column under one segment, or INF when the
// column is outside the tool. The v1 kernel's segmentCut copied
// VERBATIM (same expressions, same order) so flat Tier 0 is
// bit-identical to v1 (§12.3): the vertical-disc branch, the flat
// level fast path, and the general tool-interval + envelope-min
// path (flat: exact endpoint minimum; profiled: 16-iteration
// ternary search on the convex envelope — the table's lerp of a
// convex profile is convex, so the search still converges).
fn segmentCut(seg: Segment, tableBase: u32, cx: f32, cy: f32) -> f32 {
  let dx = seg.p1x - seg.p0x;
  let dy = seg.p1y - seg.p0y;
  let dz = seg.p1z - seg.p0z;
  let dd = dx * dx + dy * dy;
  let R = seg.radius;
  let rSq = R * R;
  let ux = cx - seg.p0x;
  let uy = cy - seg.p0y;
  if (dd < 1e-18) {
    // Vertical (or stationary) move: one disc at the XY.
    let d2 = ux * ux + uy * uy;
    if (d2 > rSq) { return INF; }
    let zMin = min(seg.p0z, seg.p1z);
    if (seg.profileKind == 0u) { return zMin; }
    return zMin + heightAt(seg.profileKind, seg.profileParam, R, sqrt(d2), tableBase);
  }
  if (seg.profileKind == 0u && dz == 0.0) {
    // Fast path: flat level segment — membership only, the cut is p0.z.
    var t = (ux * dx + uy * dy) / dd;
    t = clamp(t, 0.0, 1.0);
    let qx = ux - dx * t;
    let qy = uy - dy * t;
    if (qx * qx + qy * qy > rSq) { return INF; }
    return seg.p0z;
  }
  // General path: the t-interval where the column is under the tool.
  let s = ux * dx + uy * dy;
  let disc = s * s - dd * (ux * ux + uy * uy - rSq);
  var ta: f32;
  var tb: f32;
  if (disc < 0.0) {
    if (disc < -1e-9) { return INF; }
    let t = s / dd;
    if (t < 0.0 || t > 1.0) { return INF; }
    ta = t;
    tb = t;
  } else {
    let root = sqrt(max(0.0, disc));
    ta = max(0.0, (s - root) / dd);
    tb = min(1.0, (s + root) / dd);
    if (tb < ta) { return INF; }
  }
  if (seg.profileKind == 0u) {
    // Flat: the minimum is at one end of the interval.
    return min(seg.p0z + dz * ta, seg.p0z + dz * tb);
  }
  // Profiled: ternary search on the convex envelope (16 iterations).
  var lo = ta;
  var hi = tb;
  for (var k = 0; k < 16; k++) {
    let m1 = lo + (hi - lo) / 3.0;
    let m2 = hi - (hi - lo) / 3.0;
    let px1 = seg.p0x + dx * m1;
    let py1 = seg.p0y + dy * m1;
    let r1 = sqrt((cx - px1) * (cx - px1) + (cy - py1) * (cy - py1));
    let f1 = seg.p0z + dz * m1 + heightAt(seg.profileKind, seg.profileParam, R, r1, tableBase);
    let px2 = seg.p0x + dx * m2;
    let py2 = seg.p0y + dy * m2;
    let r2 = sqrt((cx - px2) * (cx - px2) + (cy - py2) * (cy - py2));
    let f2 = seg.p0z + dz * m2 + heightAt(seg.profileKind, seg.profileParam, R, r2, tableBase);
    if (f1 < f2) { hi = m2; } else { lo = m1; }
  }
  let tm = (lo + hi) / 2.0;
  let px = seg.p0x + dx * tm;
  let py = seg.p0y + dy * tm;
  let r = sqrt((cx - px) * (cx - px) + (cy - py) * (cy - py));
  return seg.p0z + dz * tm + heightAt(seg.profileKind, seg.profileParam, R, r, tableBase);
}

@compute @workgroup_size(256)
fn main(
  @builtin(workgroup_id) wg: vec3<u32>,
  @builtin(local_invocation_index) li: u32,
) {
  let globalTile = params.tileBase + wg.x;
  // The dispatch list is the slice's non-empty tiles only (§4.2:
  // an empty tile is not intersected work — dispatching it would
  // load and store a tile for zero segments). dispatchTiles
  // carries (chunkIdx, tileInChunk) per workgroup.
  let dt = dispatchTiles[globalTile];
  let chunkIdx = dt.x;
  let tileInChunk = dt.y;
  let cmeta = chunkMeta[chunkIdx];
  let tier = cmeta.x;
  // Tier 2+ needs the interval kernel (Slice 5) — the engine
  // refuses those slices, so this is unreachable defense.
  if (tier >= 2u) { return; }
  let planeOff = cmeta.y;
  let planesPerChunk = select(1u, 2u * max(1u, tier), tier > 0u);
  // Tier 0: plane 0 is hi0. Tier 1: plane 1 is hi0, plane 0 is lo0.
  let hiPlane = select(0u, 1u, tier > 0u);
  let useShared = tier <= 4u;
  let ccx = chunkIdx % params.chunksX;
  let ccy = chunkIdx / params.chunksX;
  let tx = tileInChunk % 16u;
  let ty = tileInChunk / 16u;
  let liCol = li & 15u;
  let liRow = li >> 4u;
  let i = ccx * 256u + tx * 16u + liCol;
  let j = ccy * 256u + ty * 16u + liRow;
  let cx = params.x0 + (f32(i) + 0.5) * params.pitch;
  let cy = params.y0 + (f32(j) + 0.5) * params.pitch;
  // The chunk-local column index (the plane arrays are
  // chunk-local, row-major 256×256).
  let localCol = (ty * 16u + liRow) * 256u + (tx * 16u + liCol);
  // The dispatch position (tileBase + wg.x) is NOT the global
  // tile: each 256 consecutive workgroups belong to one chunk,
  // and the bin offsets are indexed by the GLOBAL tile
  // (chunkIdx * 256 + tileInChunk).
  let tileIdx = chunkIdx * 256u + tileInChunk;
  // Load the tile into workgroup memory (depth ≤ 4 only).
  if (useShared) {
    for (var p = 0u; p < planesPerChunk; p++) {
      tile[p * 256u + li] = planes[planeOff + p * 65536u + localCol];
    }
  }
  // The running hi/lo live in REGISTERS, not in the tile: each
  // thread owns exactly one column, and no other thread ever
  // touches it (one thread per column, one workgroup per tile),
  // so the running min/max can accumulate in locals and be
  // written back once at the end. A shared-memory RMW per segment
  // costs ~130 ns on llvmpipe (measured: variant E, no RMW, 4.2 s
  // vs variant A, with RMW, 7.5 s) — the compiler cannot keep the
  // value in a register across iterations because it cannot prove
  // the shared slots are disjoint. The tile load/store still
  // coalesces the per-slice global traffic (one global read + one
  // global write per column per slice); the per-segment updates
  // are pure register ops. min/max are order-independent, so the
  // accumulation is exact.
  var curHi: f32;
  var curLo: f32;
  if (useShared) {
    curHi = tile[hiPlane * 256u + li];
    curLo = tile[li];
  } else {
    curHi = planes[planeOff + hiPlane * 65536u + localCol];
    curLo = planes[planeOff + localCol];
  }
  let binStart = binOffsets[tileIdx];
  let binEnd = binOffsets[tileIdx + 1u];
  for (var s = binStart; s < binEnd; s++) {
    let segIdx = binIndices[s];
    let seg = segments[segIdx];
    // Bail-and-redo (§5.2): the kernel detects a residual tier
    // need itself, from the move's tool/side metadata — one
    // comparison per move, before the column loop. The check is
    // FIRST in the loop body (before the T-slot skip: a T-slot
    // segment's tierReq is 2 and must bail in a Tier 0/1 chunk
    // rather than being skipped). The flag packs (requiredTier
    // << 24) | moveIndex into the tile's word; the return
    // discards the registers, so the tile never stores back
    // (§5.2 step 3 — the chunk's global planes still hold the
    // pre-slice state for the redo). Other tiles are unaffected
    // and store back normally.
    if (seg.tierReq > tier) {
      if (li == 0u) {
        bailFlags[globalTile] = (seg.tierReq << 24u) | seg.moveIndex;
      }
      return;
    }
    // T-slot: the Slice 5 interval kernel's band — skipped here.
    if (seg.profileKind == 4u) { continue; }
    // The bin is tile-granular: most of the tile's columns are
    // outside this segment's inflated bbox. The bbox pre-check
    // (4 integer compares on words already in the segment) skips
    // the segmentCut for those columns — without it the kernel
    // pays a full segmentCut per (thread, segment) pair, which
    // is ~3× the v1 kernel's work on lavapipe (measured).
    if (i < seg.i0 || i > seg.i1 || j < seg.j0 || j > seg.j1) { continue; }
    // The profile table is only read for profiled kinds — flat
    // segments skip the load.
    var tableBase = 0u;
    if (seg.profileKind != 0u) { tableBase = tableOffsets[segIdx]; }
    if (seg.side == 0u) {
      // Top side: lower hi0 (every live slot's hi in the oracle's
      // applyTopCut — for Tier 0/1 there is one slot, so one
      // plane; Slice 5's interval kernel loops the slots). A
      // register op — the tile/global write happens once below.
      let cut = segmentCut(seg, tableBase, cx, cy);
      if (cut < INF) {
        curHi = min(curHi, cut);
      }
    } else {
      // Bottom side: the flipped cut raises lo0 (the bottommost
      // live interval's lo in the oracle's applyBottomCut — for
      // Tier 1 there is one slot, so plane 0). A register op.
      var fseg = seg;
      fseg.p0z = params.topMm - seg.p0z;
      fseg.p1z = params.topMm - seg.p1z;
      let fcut = segmentCut(fseg, tableBase, cx, cy);
      if (fcut < INF) {
        let newLo = min(params.topMm, params.topMm - fcut);
        curLo = max(curLo, newLo);
      }
    }
  }
  // Write the running values back once (depth ≤ 4: through the
  // tile, which the store loop below then writes to global; the
  // global path writes straight to the planes buffer). Tier 0
  // has no lo0 — curLo is never used there (no bottom segments
  // in a Tier 0 chunk's bins), so only hi0 is written back.
  if (useShared) {
    tile[hiPlane * 256u + li] = curHi;
    if (tier > 0u) { tile[li] = curLo; }
  } else {
    planes[planeOff + hiPlane * 65536u + localCol] = curHi;
    if (tier > 0u) { planes[planeOff + localCol] = curLo; }
  }
  // Store the tile back (depth ≤ 4 only).
  if (useShared) {
    for (var p = 0u; p < planesPerChunk; p++) {
      planes[planeOff + p * 65536u + localCol] = tile[p * 256u + li];
    }
  }
}
`;

/** The §4.5 profile tables for a pre-pass: one 256-entry table
 * per distinct profiled tool (deduped by (kind, param, radius)),
 * concatenated; `tableOffsets` is the per-segment base (flat and
 * T-slot segments get 0 — flat reads no table, T-slot is Slice
 * 5). */
export function buildProfileTables(prepass: PrepassResult): {
  tableOffsets: Uint32Array;
  tables: Float32Array;
} {
  const { segments, segmentTools } = prepass;
  const tableOffsets = new Uint32Array(segments.count);
  const tables: number[] = [];
  const byKey = new Map<string, number>();
  for (let s = 0; s < segments.count; s++) {
    const tool = segmentTools[s];
    // Re-entrant tools use the cross-section (§4.6), not a
    // profile table — and gpuProfileKind throws on them (it has
    // no t-slot case). Skip them before the kind lookup (Slice 4:
    // a capped seed lets a T-slot segment reach the table
    // builder — Slice 3's seed refusal threw before this point,
    // so the latent throw never fired there).
    if (isReentrant(tool)) {
      tableOffsets[s] = 0;
      continue;
    }
    const kind = gpuProfileKind(tool);
    if (kind === GPU_PROFILE_FLAT || kind === GPU_PROFILE_TSLOT) {
      tableOffsets[s] = 0;
      continue;
    }
    const param = gpuProfileParam(tool);
    const key = `${kind}|${param}|${tool.radiusMm}`;
    let base = byKey.get(key);
    if (base === undefined) {
      base = tables.length;
      byKey.set(key, base);
      const table = buildProfileTable(tool);
      for (let k = 0; k < PROFILE_TABLE_SIZE; k++) tables.push(table[k]);
    }
    tableOffsets[s] = base;
  }
  return { tableOffsets, tables: new Float32Array(tables) };
}

/** The GPU slice engine's handle: the engine itself, the
 * dispatch count, the readback, and the buffer disposal. */
export interface GpuSliceEngineHandle {
  engine: SliceEngine;
  /** Total dispatchWorkgroups calls issued so far. */
  dispatches: () => number;
  /** Total chunk-bail events detected so far (§5.2 — one per
   * chunk whose tiles flagged a bail; a seeded chunk pays 0, a
   * seed miss pays 1 per tier climbed). A detection that
   * requires Tier 2+ is counted before the named refusal is
   * thrown. */
  bails: () => number;
  /** Copy the planes buffer back into the pre-pass grid (§8.2
   * readback). Returns the readback wall time in ms. */
  readbackGrid: () => Promise<number>;
  /** Destroy the engine's GPU buffers (not the device). */
  dispose: () => void;
}

/** Create the GPU slice engine for a pre-pass: build the buffers
 * once (planes, segments, bins, tables, chunk meta, dispatch
 * chunks, params) and the v2 pipeline. Throws a named error when
 * the job needs Tier 2+ (re-entrant tools — the Slice 5 interval
 * kernel) or when a buffer exceeds the device's storage limit. */
export function createGpuSliceEngine(
  prepass: PrepassResult,
  device: GPUDevice,
): GpuSliceEngineHandle {
  const { grid, segments, bins, slices } = prepass;
  const maxSeedTier = Math.max(0, ...prepass.seedTiers);
  if (maxSeedTier > V2_MAX_SEED_TIER) {
    throw new Error(
      `sim needs Tier ${maxSeedTier} chunks (re-entrant tools / T-slot) — ` +
        "the v2 sweep kernel handles Tier 0/1 only; the interval kernel (Slice 5) " +
        "lands the Tier 2+ path (V4_SIM_SPEC.md §4.6)",
    );
  }
  const maxStorage = device.limits.maxStorageBufferBindingSize;
  const checkSize = (name: string, bytes: number) => {
    if (bytes > maxStorage) {
      throw new Error(
        `${name} buffer is ${bytes} B — over the device's max storage buffer ` +
          `${maxStorage} B (a full Tier 2 sheet at the 25M column cap is 200 MB ` +
          "vs the 128 MB guaranteed minimum; the pitch cap keeps Tier 0 at 100 MB)",
      );
    }
  };

  // Chunk planes, concatenated chunk-major (chunk-index order).
  // The layout is derived from the grid's LIVE tiers — not the
  // seed tiers: a bail upgrades a chunk's tier (§5.2) and the
  // layout is recomputed on every upgrade. At creation the live
  // tiers are the seeds (the pre-pass allocated at them).
  interface PlanesLayout {
    /** Per-chunk float offset into the planes buffer
     * (0xffffffff when unallocated). */
    offsets: Uint32Array;
    /** Per-chunk (tier, offset) pairs — the chunkMeta buffer's
     * contents. */
    meta: Uint32Array;
    /** Planes per chunk. */
    planesPerChunk: Uint8Array;
    /** Total floats in the planes buffer. */
    floats: number;
  }
  function computeLayout(): PlanesLayout {
    const offsets = new Uint32Array(grid.chunks.length).fill(0xffffffff);
    const meta = new Uint32Array(grid.chunks.length * 2);
    const planesPerChunk = new Uint8Array(grid.chunks.length);
    let floats = 0;
    for (let c = 0; c < grid.chunks.length; c++) {
      const chunk = grid.chunks[c];
      if (!chunk) continue;
      const tier = grid.tiers[c] as ChunkTier;
      const nPlanes = tierPlanes(tier);
      offsets[c] = floats;
      meta[c * 2] = tier;
      meta[c * 2 + 1] = floats;
      planesPerChunk[c] = nPlanes;
      floats += nPlanes * CHUNK_COLUMNS;
    }
    return { offsets, meta, planesPerChunk, floats };
  }
  let layout = computeLayout();
  let planesBytes = layout.floats * 4;
  checkSize("planes", planesBytes);
  const planesInit = new Float32Array(layout.floats);
  for (let c = 0; c < grid.chunks.length; c++) {
    const chunk = grid.chunks[c];
    if (!chunk) continue;
    const off = layout.offsets[c];
    for (let p = 0; p < layout.planesPerChunk[c]; p++) {
      planesInit.set(chunk.planes[p], off + p * CHUNK_COLUMNS);
    }
  }

  // Per-tile segment lists: binOffsets has one entry per global
  // tile + a sentinel; binIndices concatenates the bins in tile
  // order (empty tiles get an empty range).
  const totalTiles = grid.chunks.length * TILES_PER_CHUNK;
  const binOffsetsData = new Uint32Array(totalTiles + 1);
  // The engine's WORKING copy of the per-tile bin lists (§5.3:
  // a bail re-sorts the bailed chunk's lists — a re-sort, not a
  // rebuild — so the lists are mutable here; the pre-pass's bins
  // map is never mutated). binOffsets never change (a re-sort
  // preserves each list's length).
  const binLists = new Map<number, number[]>();
  let binIndicesLength = 0;
  for (let t = 0; t < totalTiles; t++) {
    binOffsetsData[t] = binIndicesLength;
    const list = bins.get(t);
    if (list) {
      binLists.set(t, [...list]);
      binIndicesLength += list.length;
    }
  }
  binOffsetsData[totalTiles] = binIndicesLength;
  const binIndicesBytes = binIndicesLength * 4;
  checkSize("bin indices", binIndicesBytes);
  let binIndicesData = new Uint32Array(binIndicesLength);
  function refreshBinIndicesData(): void {
    let k = 0;
    for (let t = 0; t < totalTiles; t++) {
      const list = binLists.get(t);
      if (!list) continue;
      binIndicesData.set(list, k);
      k += list.length;
    }
  }
  refreshBinIndicesData();
  checkSize("segments", segments.bytes.length);

  const { tableOffsets, tables } = buildProfileTables(prepass);
  checkSize("profile tables", tables.byteLength);

  // Per-slice dispatch lists: the slice's NON-EMPTY tiles only
  // (a tile with no segments in its bin is not intersected work
  // — dispatching it would load and store a tile for zero
  // segments). Built once from the slice dispatch sets + the bins
  // map; each entry is (chunkIdx, tileInChunk), interleaved.
  const sliceTiles: Uint32Array[] = slices.map((s) => {
    const list: number[] = [];
    for (const chunkIdx of s.dispatchChunks) {
      for (let t = 0; t < TILES_PER_CHUNK; t++) {
        if (bins.has(chunkIdx * TILES_PER_CHUNK + t)) {
          list.push(chunkIdx, t);
        }
      }
    }
    return new Uint32Array(list);
  });
  const maxDispatchTiles = Math.max(1, ...sliceTiles.map((t) => t.length / 2));
  const dispatchTilesBytes = maxDispatchTiles * 2 * 4;

  const dev = device;
  // planesBuf is recreated on a bail upgrade (§5.2: the chunk's
  // plane count grows, so the chunk-major layout shifts) — the
  // bind group is rebuilt with it (makeBindGroup below). Every
  // other buffer is created once.
  let planesBuf = dev.createBuffer({
    // A job with no cutting moves allocates no chunks — a 0-byte
    // buffer is invalid, so the minimum is 4 B (the readback
    // skips the copy when planesBytes is 0; the grid is already
    // solid stock).
    size: Math.max(4, planesBytes),
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
  });
  dev.queue.writeBuffer(planesBuf, 0, planesInit);
  const segmentsBuf = dev.createBuffer({
    size: Math.max(4, segments.bytes.length),
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  dev.queue.writeBuffer(segmentsBuf, 0, segments.bytes);
  const chunkMetaBuf = dev.createBuffer({
    size: layout.meta.byteLength,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  dev.queue.writeBuffer(chunkMetaBuf, 0, layout.meta);
  const binOffsetsBuf = dev.createBuffer({
    size: binOffsetsData.byteLength,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  dev.queue.writeBuffer(binOffsetsBuf, 0, binOffsetsData);
  const binIndicesBuf = dev.createBuffer({
    size: Math.max(4, binIndicesBytes),
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  dev.queue.writeBuffer(binIndicesBuf, 0, binIndicesData);
  const tableOffsetsBuf = dev.createBuffer({
    size: Math.max(4, tableOffsets.byteLength),
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  dev.queue.writeBuffer(tableOffsetsBuf, 0, tableOffsets);
  const tablesBuf = dev.createBuffer({
    size: Math.max(4, tables.byteLength),
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  dev.queue.writeBuffer(tablesBuf, 0, tables);
  const dispatchTilesBuf = dev.createBuffer({
    size: dispatchTilesBytes,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  // Bail flags (§5.2 step 3): one u32 per dispatched tile in the
  // current dispatch call, indexed by dispatch position. The
  // kernel writes only on bail; the host clears the buffer
  // before each dispatch call and reads it back after. The
  // readback buffer is a separate MAP_READ buffer (a storage
  // buffer cannot be mapped).
  const bailFlagsBuf = dev.createBuffer({
    size: Math.max(4, maxDispatchTiles * 4),
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
  });
  const bailReadBuf = dev.createBuffer({
    size: Math.max(4, maxDispatchTiles * 4),
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const zeroFlags = new Uint32Array(maxDispatchTiles);
  const paramsBuf = dev.createBuffer({
    size: 32,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const paramsView = new DataView(new ArrayBuffer(32));
  paramsView.setUint32(0, grid.nx, true);
  paramsView.setUint32(4, grid.ny, true);
  paramsView.setFloat32(8, grid.pitchMm, true);
  paramsView.setFloat32(12, grid.x0, true);
  paramsView.setFloat32(16, grid.y0, true);
  paramsView.setFloat32(20, grid.topMm, true);
  paramsView.setUint32(24, grid.chunksX, true);

  const module = dev.createShaderModule({ code: GPU_SHADER_WGSL_V2 });
  const pipeline = dev.createComputePipeline({
    layout: "auto",
    compute: { module, entryPoint: "main" },
  });
  // The bind group is rebuilt whenever the planes buffer is
  // recreated (a bail upgrade, §5.2) — the group holds the
  // buffer object, not just its contents. Every other buffer
  // is bound once.
  function makeBindGroup(planes: GPUBuffer): GPUBindGroup {
    return dev.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: planes } },
        { binding: 1, resource: { buffer: segmentsBuf } },
        { binding: 2, resource: { buffer: chunkMetaBuf } },
        { binding: 3, resource: { buffer: binOffsetsBuf } },
        { binding: 4, resource: { buffer: binIndicesBuf } },
        { binding: 5, resource: { buffer: tableOffsetsBuf } },
        { binding: 6, resource: { buffer: tablesBuf } },
        { binding: 7, resource: { buffer: dispatchTilesBuf } },
        { binding: 8, resource: { buffer: paramsBuf } },
        { binding: 9, resource: { buffer: bailFlagsBuf } },
      ],
    });
  }
  let bindGroup = makeBindGroup(planesBuf);

  let dispatchCount = 0;
  let bailCount = 0;
  let disposed = false;

  /** Copy the live planes buffer back to the host (a flat
   * Float32Array in the CURRENT layout). The single source of
   * truth for a bail upgrade (§5.2 step 4): the host grid is
   * stale after slice 0 (it holds the engine-creation state),
   * while this readback holds post-slice state for done chunks
   * and pre-slice state for a bailed chunk (its tiles never
   * stored back). */
  async function readPlanes(): Promise<Float32Array> {
    if (planesBytes === 0) return new Float32Array(0);
    const readBuf = dev.createBuffer({
      size: planesBytes,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    const encoder = dev.createCommandEncoder();
    encoder.copyBufferToBuffer(planesBuf, 0, readBuf, 0, planesBytes);
    dev.queue.submit([encoder.finish()]);
    await readBuf.mapAsync(GPUMapMode.READ);
    const out = new Float32Array(readBuf.getMappedRange().slice(0));
    readBuf.unmap();
    readBuf.destroy();
    return out;
  }

  /** Dispatch one tile list (one dispatchWorkgroups call per
   * 65,535 workgroups, §5.2) and count the calls. `tiles` is
   * the (chunkIdx, tileInChunk) pairs for this dispatch. The
   * bail flags are cleared first (the kernel writes only on
   * bail — stale flags from a previous call would be
   * misread); the clear is queued before the compute submits,
   * so it lands first. */
  function dispatchTilesList(tiles: Uint32Array): void {
    const total = tiles.length / 2;
    if (total === 0) return;
    dev.queue.writeBuffer(bailFlagsBuf, 0, zeroFlags);
    dev.queue.writeBuffer(dispatchTilesBuf, 0, tiles);
    for (let base = 0; base < total; base += GPU_MAX_DISPATCH) {
      paramsView.setUint32(28, base, true);
      dev.queue.writeBuffer(paramsBuf, 0, paramsView.buffer);
      const count = Math.min(GPU_MAX_DISPATCH, total - base);
      const encoder = dev.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.dispatchWorkgroups(count);
      pass.end();
      dev.queue.submit([encoder.finish()]);
      dispatchCount++;
    }
  }

  /** Read the bail flags for a dispatch (tileCount positions).
   * The copy is enqueued after the dispatch's submits, so it
   * sees the flags; mapAsync waits for the dispatch to finish
   * — the per-slice host sync the spec's staging readback
   * (§6.2) also has. Returns the flag words (0 = no bail). */
  async function readBailFlags(tileCount: number): Promise<Uint32Array> {
    if (tileCount === 0) return new Uint32Array(0);
    const encoder = dev.createCommandEncoder();
    encoder.copyBufferToBuffer(bailFlagsBuf, 0, bailReadBuf, 0, tileCount * 4);
    dev.queue.submit([encoder.finish()]);
    await bailReadBuf.mapAsync(GPUMapMode.READ);
    const out = new Uint32Array(bailReadBuf.getMappedRange().slice(0));
    bailReadBuf.unmap();
    return out;
  }

  /** Aggregate one dispatch's bail flags into per-chunk bail
   * info: the max required tier across the chunk's flagged
   * tiles and the earliest triggering move index (the first
   * trigger in cut order — the §5.3 reorder puts that tool's
   * moves first). `tiles` is the dispatched tile list, so
   * position p maps to chunk tiles[p * 2]. */
  function aggregateBailFlags(
    flags: Uint32Array,
    tiles: Uint32Array,
  ): Map<number, { requiredTier: number; moveIndex: number }> {
    const out = new Map<number, { requiredTier: number; moveIndex: number }>();
    for (let p = 0; p < flags.length; p++) {
      const flag = flags[p];
      if (flag === 0) continue;
      const chunkIdx = tiles[p * 2];
      const requiredTier = flag >>> 24;
      const moveIndex = flag & BAIL_MOVE_MASK;
      const cur = out.get(chunkIdx);
      if (!cur) {
        out.set(chunkIdx, { requiredTier, moveIndex });
      } else {
        if (requiredTier > cur.requiredTier) cur.requiredTier = requiredTier;
        if (moveIndex < cur.moveIndex) cur.moveIndex = moveIndex;
      }
    }
    return out;
  }

  /** Upgrade one chunk's tier after a bail (§5.2 step 4): the
   * chunk's global planes still hold the pre-slice state (its
   * tiles never stored back), so the new planes carry the
   * pre-slice intervals in slot 0 and start the new slots
   * empty (§3.3). The planes buffer is rebuilt from the GPU
   * readback (post-slice state for done chunks — the host grid
   * is stale, so the readback, not the host grid, is the
   * source); the host grid's chunk is synced from the readback
   * first, then promoted (the tested promoteChunk), so host
   * and GPU agree. The chunk-major layout shifts, so the
   * planes buffer + bind group are recreated and chunkMeta is
   * rewritten. One full readback + one full upload per bail —
   * bails are rare (≤ 3–4 per chunk, typically 0–1), so the
   * cost is bounded (measured in the Slice 4 report). */
  async function upgradeChunk(
    manager: SliceManager,
    chunkIdx: number,
    newTier: ChunkTier,
  ): Promise<void> {
    const { grid } = manager;
    const cx = chunkIdx % grid.chunksX;
    const cy = Math.floor(chunkIdx / grid.chunksX);
    const oldLayout = layout;
    const readback = await readPlanes();
    // Sync the host chunk from the readback (its pre-slice
    // planes — the tiles never stored back), then promote it.
    const hostChunk = grid.chunks[chunkIdx];
    if (hostChunk) {
      const oldOff = oldLayout.offsets[chunkIdx];
      for (let p = 0; p < hostChunk.planes.length; p++) {
        hostChunk.planes[p].set(
          readback.subarray(oldOff + p * CHUNK_COLUMNS, oldOff + (p + 1) * CHUNK_COLUMNS),
        );
      }
    }
    promoteChunk(grid, cx, cy, newTier);
    manager.tiers[chunkIdx] = newTier;
    // Rebuild the layout + the planes buffer from the readback
    // (done chunks keep their post-slice values; the upgraded
    // chunk takes the host grid's promoted planes).
    layout = computeLayout();
    planesBytes = layout.floats * 4;
    checkSize("planes", planesBytes);
    const planesInit = new Float32Array(layout.floats);
    for (let c = 0; c < grid.chunks.length; c++) {
      const chunk = grid.chunks[c];
      if (!chunk) continue;
      const newOff = layout.offsets[c];
      if (c === chunkIdx) {
        for (let p = 0; p < chunk.planes.length; p++) {
          planesInit.set(chunk.planes[p], newOff + p * CHUNK_COLUMNS);
        }
      } else {
        const oldOff = oldLayout.offsets[c];
        for (let p = 0; p < oldLayout.planesPerChunk[c]; p++) {
          planesInit.set(
            readback.subarray(oldOff + p * CHUNK_COLUMNS, oldOff + (p + 1) * CHUNK_COLUMNS),
            newOff + p * CHUNK_COLUMNS,
          );
        }
      }
    }
    planesBuf.destroy();
    planesBuf = dev.createBuffer({
      size: Math.max(4, planesBytes),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    dev.queue.writeBuffer(planesBuf, 0, planesInit);
    dev.queue.writeBuffer(chunkMetaBuf, 0, layout.meta);
    bindGroup = makeBindGroup(planesBuf);
  }

  /** Re-sort a bailed chunk's bin lists (§5.3): the triggering
   * tool's moves come first in each tile's list (a stable
   * partition — a re-sort, not a rebuild). The bins are
   * order-independent for the min (§4.3), so the reorder
   * changes nothing about the result — it makes the bail
   * happen on the first segment (if it happens at all) on the
   * redo, so the redo costs one full chunk-sweep. */
  function resortChunkBins(manager: SliceManager, chunkIdx: number, moveIndex: number): void {
    const { flat } = manager.prep;
    const move = flat.moves[moveIndex];
    const triggerTool = move
      ? manager.prep.tools.get(flat.operations[move.opIndex].toolId)
      : undefined;
    if (!triggerTool) return;
    let changed = false;
    for (let t = 0; t < TILES_PER_CHUNK; t++) {
      const key = chunkIdx * TILES_PER_CHUNK + t;
      const list = binLists.get(key);
      if (!list || list.length < 2) continue;
      const first: number[] = [];
      const rest: number[] = [];
      for (const segIdx of list) {
        (prepass.segmentTools[segIdx] === triggerTool ? first : rest).push(segIdx);
      }
      if (first.length === 0 || rest.length === 0) continue;
      binLists.set(key, [...first, ...rest]);
      changed = true;
    }
    if (!changed) return;
    refreshBinIndicesData();
    dev.queue.writeBuffer(binIndicesBuf, 0, binIndicesData);
  }

  /** The re-dispatch tile list for one bailed chunk (§5.2 step
   * 4: that chunk only — the slice's non-empty tiles belonging
   * to it, in the slice's order). */
  function redoTilesFor(slice: PrepassSlice, chunkIdx: number): Uint32Array {
    const list: number[] = [];
    const tiles = sliceTiles[slice.index];
    for (let k = 0; k < tiles.length; k += 2) {
      if (tiles[k] === chunkIdx) list.push(tiles[k], tiles[k + 1]);
    }
    return new Uint32Array(list);
  }

  const engine: SliceEngine = {
    async runSlice(manager: SliceManager, slice: PrepassSlice): Promise<SliceOutcome> {
      if (disposed) throw new Error("GPU slice engine is disposed");
      const bails: SliceBail[] = [];
      // The initial dispatch: the slice's non-empty tiles.
      const tiles = sliceTiles[slice.index];
      dispatchTilesList(tiles);
      const flags = await readBailFlags(tiles.length / 2);
      const pending = aggregateBailFlags(flags, tiles);
      bailCount += pending.size;
      // Bail-and-redo (§5.2): chunks bail one at a time — each
      // bailed chunk is upgraded, re-sorted, and re-dispatched
      // on its own; a chunk that bails again (a later segment
      // needs an even higher tier) repeats until clean. Bounded:
      // each round strictly raises the chunk's tier (tiers cap
      // at 8), so the loop terminates. A bail requiring Tier 2+
      // refuses with the named Tier 2 error — the v2 kernel
      // cannot sweep it (the interval kernel is Slice 5).
      for (const chunkIdx of [...pending.keys()].sort((a, b) => a - b)) {
        let info = pending.get(chunkIdx)!;
        let rounds = 0;
        while (true) {
          if (info.requiredTier > V2_MAX_SEED_TIER) {
            throw new Error(
              `sim needs Tier ${info.requiredTier} in chunk ${chunkIdx} (move ${info.moveIndex}) — ` +
                "the v2 sweep kernel handles Tier 0/1 only; the interval kernel (Slice 5) " +
                "lands the Tier 2+ path (V4_SIM_SPEC.md §4.6)",
            );
          }
          if (++rounds > MAX_BAIL_ROUNDS) {
            throw new Error(
              `bail-and-redo exceeded ${MAX_BAIL_ROUNDS} rounds on chunk ${chunkIdx} — ` +
                "a chunk bails at most once per tier climbed (V4_SIM_SPEC.md §5.2)",
            );
          }
          bails.push({ chunkIdx, requiredTier: info.requiredTier, moveIndex: info.moveIndex });
          await upgradeChunk(manager, chunkIdx, info.requiredTier as ChunkTier);
          resortChunkBins(manager, chunkIdx, info.moveIndex);
          const redoTiles = redoTilesFor(slice, chunkIdx);
          dispatchTilesList(redoTiles);
          const redoFlags = await readBailFlags(redoTiles.length / 2);
          const again = aggregateBailFlags(redoFlags, redoTiles);
          bailCount += again.size;
          const next = again.get(chunkIdx);
          if (!next) break;
          info = next;
        }
      }
      // changed/entries are 0 until the Slice 6 staging buffer
      // lands — the GPU cannot count changed columns yet (a
      // placeholder, not a measurement).
      return {
        sliceIndex: slice.index,
        moves: slice.endMove - slice.startMove,
        changed: 0,
        entries: 0,
        bails,
      };
    },
  };

  async function readbackGrid(): Promise<number> {
    if (planesBytes === 0) return 0; // no chunks allocated — the grid is solid stock
    const t0 = performance.now();
    const flat = await readPlanes();
    for (let c = 0; c < grid.chunks.length; c++) {
      const off = layout.offsets[c];
      if (off === 0xffffffff) continue;
      const chunk = grid.chunks[c];
      if (!chunk) continue;
      for (let p = 0; p < chunk.planes.length; p++) {
        chunk.planes[p].set(
          flat.subarray(off + p * CHUNK_COLUMNS, off + (p + 1) * CHUNK_COLUMNS),
        );
      }
    }
    return performance.now() - t0;
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    for (const buf of [
      planesBuf, segmentsBuf, chunkMetaBuf, binOffsetsBuf, binIndicesBuf,
      tableOffsetsBuf, tablesBuf, dispatchTilesBuf, paramsBuf,
      bailFlagsBuf, bailReadBuf,
    ]) {
      buf.destroy();
    }
  }

  return {
    engine,
    dispatches: () => dispatchCount,
    bails: () => bailCount,
    readbackGrid,
    dispose,
  };
}

/** Simulate a prepared job on the v2 GPU kernel: pre-pass → GPU
 * slice engine → readback. The heights are the pre-pass grid's
 * heights after the readback (unallocated chunks read as solid
 * stock). `onProgress(doneSlices, totalSlices)` is called between
 * slices (the caller yields to the page there). The §9.1 fields
 * (sliceOutcomes, finalTiers, deltaLogBytes, gpuMs, readbackMs)
 * are filled; deltaLogBytes is 0 until Slice 6's delta log. */
export async function simulateGpu(
  prep: PreparedSim,
  device?: GPUDevice,
  onProgress?: (done: number, total: number) => void,
): Promise<GpuSimResult> {
  const t0 = performance.now();
  const dev = device ?? (await requestGpuDevice());
  const prepass = runPrepass(prep);
  const gpuT0 = performance.now();
  const handle = createGpuSliceEngine(prepass, dev);
  try {
    const manager = createSliceManager(prep, prepass, handle.engine);
    let outcome: SliceOutcome | null;
    while ((outcome = await stepSliceAsync(manager)) !== null) {
      if (onProgress) onProgress(manager.nextSlice, prepass.slices.length);
    }
    const run = sliceRunResult(manager);
    // The GPU wall is the enqueue + the execution wait
    // (onSubmittedWorkDone) — the dispatches are async, so the
    // enqueue alone is not the GPU time. The readback (the copy
    // + mapAsync in readbackGrid) is measured separately (§8.2).
    await dev.queue.onSubmittedWorkDone();
    const gpuMs = performance.now() - gpuT0;
    const readbackMs = await handle.readbackGrid();
    const heights = gridToHeights(prepass.grid);
    const ms = performance.now() - t0;
    return {
      heights,
      ms,
      ratioVsPlan: ms > 0 ? prep.flat.totalSeconds / (ms / 1000) : 0,
      segments: prepass.segments.count,
      dispatches: handle.dispatches(),
      adapter: adapterLabel(dev),
      gpuMs,
      readbackMs,
      sliceOutcomes: run.sliceOutcomes,
      finalTiers: run.finalTiers,
      deltaLogBytes: run.deltaLogBytes,
    };
  } finally {
    handle.dispose();
  }
}

/** Convenience: prepare a job and simulate it on the v2 GPU
 * kernel. The caller owns the job object; geomBounds places the
 * stock (the DXF geometry bounds, when the caller has them). */
export async function simulateJobGpu(
  job: Record<string, unknown>,
  geomBounds?: { x_min: number; x_max: number; y_min: number; y_max: number } | null,
  device?: GPUDevice,
  onProgress?: (done: number, total: number) => void,
): Promise<GpuSimResult> {
  const prep = prepareSim(job, geomBounds);
  return simulateGpu(prep, device, onProgress);
}
