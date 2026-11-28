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
// the current dispatch chunk).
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
  CHUNK_COLUMNS, gridToHeights, tierPlanes,
} from "./sim_grid.ts";
import type { ChunkTier } from "./sim_grid.ts";
import { runPrepass, TILES_PER_CHUNK_SIDE } from "./sim_prepass.ts";
import type { PrepassResult } from "./sim_prepass.ts";
import { buildProfileTable, PROFILE_TABLE_SIZE } from "./sim_tables.ts";
import { createSliceManager, sliceRunResult, stepSliceAsync } from "./sim_slices.ts";
import type { SliceEngine, SliceManager, SliceOutcome } from "./sim_slices.ts";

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

  // Chunk planes, concatenated chunk-major (chunk-index order),
  // with the per-chunk float offsets for the readback.
  const chunkOffsets = new Uint32Array(grid.chunks.length).fill(0xffffffff);
  const chunkMetaData = new Uint32Array(grid.chunks.length * 2);
  let planesFloats = 0;
  const planesPerChunkCount = new Uint8Array(grid.chunks.length);
  for (let c = 0; c < grid.chunks.length; c++) {
    const chunk = grid.chunks[c];
    if (!chunk) continue;
    const tier = prepass.seedTiers[c] as ChunkTier;
    const nPlanes = tierPlanes(tier);
    chunkOffsets[c] = planesFloats;
    chunkMetaData[c * 2] = tier;
    chunkMetaData[c * 2 + 1] = planesFloats;
    planesPerChunkCount[c] = nPlanes;
    planesFloats += nPlanes * CHUNK_COLUMNS;
  }
  const planesBytes = planesFloats * 4;
  checkSize("planes", planesBytes);
  const planesInit = new Float32Array(planesFloats);
  for (let c = 0; c < grid.chunks.length; c++) {
    const chunk = grid.chunks[c];
    if (!chunk) continue;
    const off = chunkOffsets[c];
    for (let p = 0; p < planesPerChunkCount[c]; p++) {
      planesInit.set(chunk.planes[p], off + p * CHUNK_COLUMNS);
    }
  }

  // Per-tile segment lists: binOffsets has one entry per global
  // tile + a sentinel; binIndices concatenates the bins in tile
  // order (empty tiles get an empty range).
  const totalTiles = grid.chunks.length * TILES_PER_CHUNK;
  const binOffsetsData = new Uint32Array(totalTiles + 1);
  const binIndicesData: number[] = [];
  for (let t = 0; t < totalTiles; t++) {
    binOffsetsData[t] = binIndicesData.length;
    const list = bins.get(t);
    if (list) for (let k = 0; k < list.length; k++) binIndicesData.push(list[k]);
  }
  binOffsetsData[totalTiles] = binIndicesData.length;
  const binIndicesBytes = binIndicesData.length * 4;
  checkSize("bin indices", binIndicesBytes);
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
  const planesBuf = dev.createBuffer({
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
    size: chunkMetaData.byteLength,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  dev.queue.writeBuffer(chunkMetaBuf, 0, chunkMetaData);
  const binOffsetsBuf = dev.createBuffer({
    size: binOffsetsData.byteLength,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  dev.queue.writeBuffer(binOffsetsBuf, 0, binOffsetsData);
  const binIndicesBuf = dev.createBuffer({
    size: Math.max(4, binIndicesBytes),
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  dev.queue.writeBuffer(binIndicesBuf, 0, new Uint32Array(binIndicesData));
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
  const bindGroup = dev.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: planesBuf } },
      { binding: 1, resource: { buffer: segmentsBuf } },
      { binding: 2, resource: { buffer: chunkMetaBuf } },
      { binding: 3, resource: { buffer: binOffsetsBuf } },
      { binding: 4, resource: { buffer: binIndicesBuf } },
      { binding: 5, resource: { buffer: tableOffsetsBuf } },
      { binding: 6, resource: { buffer: tablesBuf } },
      { binding: 7, resource: { buffer: dispatchTilesBuf } },
      { binding: 8, resource: { buffer: paramsBuf } },
    ],
  });

  let dispatchCount = 0;
  let disposed = false;
  const engine: SliceEngine = {
    runSlice(_manager: SliceManager, slice): SliceOutcome {
      if (disposed) throw new Error("GPU slice engine is disposed");
      const tiles = sliceTiles[slice.index];
      dev.queue.writeBuffer(dispatchTilesBuf, 0, tiles);
      const totalTilesInSlice = tiles.length / 2;
      for (let base = 0; base < totalTilesInSlice; base += GPU_MAX_DISPATCH) {
        paramsView.setUint32(28, base, true);
        dev.queue.writeBuffer(paramsBuf, 0, paramsView.buffer);
        const count = Math.min(GPU_MAX_DISPATCH, totalTilesInSlice - base);
        const encoder = dev.createCommandEncoder();
        const pass = encoder.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, bindGroup);
        pass.dispatchWorkgroups(count);
        pass.end();
        dev.queue.submit([encoder.finish()]);
        dispatchCount++;
      }
      // changed/entries are 0 until the Slice 6 staging buffer
      // lands — the GPU cannot count changed columns yet (a
      // placeholder, not a measurement).
      return {
        sliceIndex: slice.index,
        moves: slice.endMove - slice.startMove,
        changed: 0,
        entries: 0,
        bails: [],
      };
    },
  };

  async function readbackGrid(): Promise<number> {
    if (planesBytes === 0) return 0; // no chunks allocated — the grid is solid stock
    const t0 = performance.now();
    const readBuf = dev.createBuffer({
      size: planesBytes,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    const encoder = dev.createCommandEncoder();
    encoder.copyBufferToBuffer(planesBuf, 0, readBuf, 0, planesBytes);
    dev.queue.submit([encoder.finish()]);
    await readBuf.mapAsync(GPUMapMode.READ);
    const flat = new Float32Array(readBuf.getMappedRange().slice(0));
    readBuf.unmap();
    readBuf.destroy();
    for (let c = 0; c < grid.chunks.length; c++) {
      const off = chunkOffsets[c];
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
    ]) {
      buf.destroy();
    }
  }

  return {
    engine,
    dispatches: () => dispatchCount,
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
