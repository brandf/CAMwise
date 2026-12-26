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
// without the shared tile). The interval kernel (Slice 5) uses
// both paths: tier 2–4 through the tile, tier 5–8 global.
//
// Buffers (per manager run, created once, reused across slices):
// planes (all allocated chunks' planes concatenated chunk-major),
// segments (the pre-pass's packed buffer), binOffsets + binIndices
// (the per-tile segment lists), tableOffsets + tables (the §4.5
// profile tables, deduped by profile), xsOffsets + xsData (the
// §3.5 cross-section table, deduped by T-slot dimensions — Slice
// 5), chunkMeta (one vec2<u32> per chunk: tier, plane offset in
// floats), dispatchTiles (the slice's non-empty tiles as
// (chunkIdx, tileInChunk) pairs, rewritten per slice), params (the
// grid dims + the tileBase of the current dispatch chunk),
// bailFlags (one u32 per dispatched tile — the §5.2 bail flag,
// Slice 4; Slice 6 folds it into the staging region's header
// word, §6.2).
//
// Dispatch (§5.2, §6.2): one dispatchWorkgroups call per WAVE
// launches its workgroups (chunked at GPU_MAX_DISPATCH 65535 —
// the r3 container's 8 slices split into 21 waves at the
// depth-8 wave limit of 2,047 tiles; its largest slice holds
// ~9,500 non-empty tiles, so 5 waves). A slice splits into
// ceil(tiles / waveTileLimit) waves so its staging fits the
// binding limit. Only NON-EMPTY tiles are dispatched (a tile
// with no segments in its bin is not intersected work). Each
// dispatch chunk gets its own submit with tileBase rewritten in
// the params uniform (the v1 pattern: queue order guarantees a
// dispatch sees its own chunk's data).
//
// The GPU engine cannot count changed columns until the staging
// buffer lands in Slice 6, so its SliceOutcome reports changed 0
// / entries 0 — a placeholder, not a measurement (the manager's
// recorder is empty for the GPU engine, so finishSlice gathers
// nothing). The delta-log bytes are 0 until Slice 6.

import { prepareSim, splitF32 } from "./sim.ts";
import type { PreparedSim } from "./sim.ts";
import {
  GPU_MAX_DISPATCH, GPU_PROFILE_FLAT, GPU_PROFILE_TSLOT,
  adapterLabel, gpuProfileKind, gpuProfileParam, requestGpuDevice,
} from "./sim_gpu.ts";
import type { GpuSimResult } from "./sim_gpu.ts";
import {
  CHUNK_COLUMNS, MAX_INTERVALS, SimIntervalsExceededError, allocateChunk, gridToHeights, promoteChunk, tierDepth, tierPlanes,
} from "./sim_grid.ts";
import type { ChunkTier, SimGrid } from "./sim_grid.ts";
import { runPrepass, TILES_PER_CHUNK_SIDE } from "./sim_prepass.ts";
import type { PrepassResult, PrepassSlice } from "./sim_prepass.ts";
import { buildProfileTable, PROFILE_TABLE_SIZE } from "./sim_tables.ts";
import { createSliceManager, sliceRunResult, stepSliceAsync, concatPackedEntries, countDistinct } from "./sim_slices.ts";
import type { PackedDeltaEntries, SliceBail, SliceEngine, SliceManager, SliceOutcome } from "./sim_slices.ts";
import { buildSeekDataFromManager } from "./sim_seek.ts";
import { isReentrant } from "../model/index.ts";

/** The v2 sweep kernel handles Tier 0–8 (Slice 5: the interval
 * kernel, §4.6). A chunk that needs a 9th interval refuses with
 * the named `sim_intervals_exceeded` error — never a wrong sim.
 * Tiles per chunk (16×16 = 256). */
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
 * `dispatchTiles` the slice's non-empty tiles (a flat u32
 * array, three words (chunkIdx, tileInChunk, stagingPos) per
 * workgroup — flat, not vec3: a vec3 strides 16 bytes while
 * the host writes 12); `params` the grid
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
  // V4.12 DS lo words: the low halves of the (hi, lo) f32 pairs
  // for p0x/p0y/p1x/p1y/radius (hi is the f32 above). 84 B total.
  // No z lo words: z never decides membership (cut heights stay
  // f32). No head-radius lo: the head radius rides in the
  // cross-section table as one f32, and the oracle uses that same
  // f32 value (sim.ts tslotBand).
  p0xLo: f32, p0yLo: f32, p1xLo: f32, p1yLo: f32, radiusLo: f32,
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
  // Slice 6 (§6.2): the staging region stride (u32 words per
  // region) and the entry capacity per region — both uniform for
  // the run (a bail upgrade that raises the max tier rebuilds
  // the staging buffer with new values). The gather kernel
  // reuses tileBase as the region count for its dispatch.
  stagingStride: u32,
  stagingCapacity: u32,
  // The gather kernel's flat-thread base (the gather dispatch is
  // chunked at GPU_MAX_DISPATCH like the sweep; the sweep
  // ignores this field).
  gatherBase: u32,
  // The re-simulation move window (§6.5, Slice 6): the kernel
  // applies (and tier-checks) only segments with
  // resimMin <= moveIndex < resimMax. Every dispatch sets it —
  // the slice's [startMove, endMove) for a slice dispatch, the
  // seek's sub-range for a re-simulation — because the bins are
  // tile-granular across the whole job (an unrestricted dispatch
  // would sweep every slice's moves at once).
  resimMin: u32,
  resimMax: u32,
  // V4.12 DS lo words for the grid geometry: the low halves of
  // the (hi, lo) f32 pairs for pitch/x0/y0 (hi is the f32 above).
  // Appended, so every earlier field keeps its offset — the
  // gather's Params still matches the first 52 bytes.
  pitchLo: f32,
  x0Lo: f32,
  y0Lo: f32,
};

@group(0) @binding(0) var<storage, read_write> planes: array<f32>;
@group(0) @binding(1) var<storage, read> segments: array<Segment>;
@group(0) @binding(2) var<storage, read> chunkMeta: array<vec2<u32>>;
@group(0) @binding(3) var<storage, read> binOffsets: array<u32>;
@group(0) @binding(4) var<storage, read> binIndices: array<u32>;
@group(0) @binding(5) var<storage, read> tableOffsets: array<u32>;
@group(0) @binding(6) var<storage, read> tables: array<f32>;
@group(0) @binding(7) var<storage, read> dispatchTiles: array<u32>;
@group(0) @binding(8) var<uniform> params: Params;
// The §3.5 cross-section table (Slice 5): xsOffsets is the
// per-segment base into xsData, which holds one vec4<f32>
// (neckR, headR, headBottom, headTop) per distinct re-entrant
// tool (entry 0 is the zero cross-section — non-T-slot segments
// read offset 0 and never use it). The interval kernel reads the
// cross-section for kind-4 segments (§4.6); no other kind reads
// these bindings.
@group(0) @binding(10) var<storage, read> xsOffsets: array<u32>;
@group(0) @binding(11) var<storage, read> xsData: array<f32>;
// The staging buffer (§6.2, Slice 6): one region per dispatched
// tile, indexed by the tile's STAGING position (dispatchTiles'
// third word — the position in the slice's dispatch list, so a
// redo's tiles land in their original regions). Region layout
// (u32 words, stride params.stagingStride): word 0 = the
// entry counter (atomic — one atomic add per first-write), word
// 1 = the tile's bail flag (the §5.2 flag, folded into the
// header — no separate flag readback), then capacity entries of
// 4 words (u32 col, u32 endpoint, f32 old, f32 new) — the v2
// log entry (§6.3, 16 B). The sweep writes the first three
// (the recordWrite appends col/endpoint/old); the gather
// kernel fills the fourth word with the post-slice new height.
// Four words, not three: the gather must not overwrite the
// old to make room for the new (a 3-word layout loses the
// pre-slice value). All staging words are atomic<u32> so the
// counter, the flag, and the entries share one buffer (the host
// reads raw u32s — an atomic array is plain words on the host
// side).
@group(0) @binding(12) var<storage, read_write> staging: array<atomic<u32>>;

var<workgroup> tile: array<f32, 2048>;
// Slot-exhaustion needs (§5.2, Slice 5): one word per thread —
// a thread that needs a new interval slot writes its packed
// ((tier+1) << 24) | moveIndex here; the tail reduces them
// (one barrier, every thread reads the same flags, so the bail
// decision is uniform). No atomics: each thread writes only its
// own slot, and the reduction is a plain read. 1 KB of the 16 KB
// workgroup budget (tile is 8 KB).
var<workgroup> needFlags: array<u32, 256>;
// The slice marks (§6.2): 1 B per (column, endpoint) in the
// tile — 256 columns × 16 endpoints (depth 8) = 4096 marks,
// packed 4 per u32 word (1024 words = 4 KB). Thread li owns
// words li*4..li*4+3 (its column's 16 endpoints), so no two
// threads share a word and the mark test/set is a plain
// shared-memory read/write, no atomics. The marks are per
// (column, endpoint), not per slot (§6.3: a top-side cut and a
// bottom-side cut can write different endpoints of the same
// interval in one slice). Budget: tile 8 KB + needFlags 1 KB +
// marks 4 KB = 13 KB of the 16 KB workgroup budget (depth ≤ 4);
// depth 5–8 keeps the tile in global memory, so marks + needFlags
// are 5 KB there.
var<workgroup> marks: array<u32, 1024>;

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
// returns 0.0 — unreachable, the interval path computes the
// T-slot band directly (tslotBand, below) and never calls
// heightAt for kind 4.
fn heightAt(kind: u32, param: f32, radius: f32, r: f32, tableBase: u32) -> f32 {
  if (kind == 0u) { return 0.0; } // flat
  if (kind == 4u) { return 0.0; } // T-slot — the band path, not heightAt
  return tableHeightAt(tableBase, r, radius);
}

// ----------------------------------------------------------------
// Double-single (DS) arithmetic — V4.12.
//
// A DS value is a vec2<f32> (hi, lo) with |lo| <= ulp(hi)/2,
// representing hi+lo to ~48 bits (~1e-14 relative). The f32 noise
// floor on edge-exact columns (disc ≈ 0) flips CPU↔GPU entry
// decisions — the EM0.50's sloped profile moves run axis-aligned
// to the grid, so whole runs of columns sit exactly on the tool
// edge. The kernel runs f32 first and recomputes in DS only when
// the f32 value is near a decision boundary (the trigger bounds
// below, measured on Kookabus: ~0.9% of pairs) — always-DS would
// make the general path ~5–10× slower.
//
// The error-free transformations assume round-to-nearest (the
// WGSL default) and no contraction/fusion: twoProd uses Dekker's
// split (splitter 4097 = 2^12+1) because WGSL has no fma. If a
// future Tint/Dawn ever fused a*b+c, twoSum/twoProd would break
// silently — the DS shader test (sim_gpu_v2.test.ts) checks the
// helpers against f64 on the known failing segments, and the
// Kookabus proof is the arbiter.
//
// Trigger bounds (measured maxima over 37.9M sampled
// (column, segment) pairs, each with ≥10× margin):
//   B_disc(dd,R) = 3e-2 + 1.2e-3·dd·R — the f32 w-form disc error
//     is ≤1.7e-1 (dd<1000, R=4.76, input-rounding dominated) and
//     ≤6.6e-3 (dd≥1000); the direct form's error reaches 2.0 on
//     long segments, which is why the f32 path uses the w-form
//     too (see segmentCut).
//   B_t = 3e-3 — raw ta/tb within this of 0/1 (the
//     decision-relevant ta error is ≤~3e-4; the small-disc regime
//     is covered by the disc trigger).
//   B_q(R) = 1e-3·R + 1e-4 — the f32 q²/d² error is ≤2.8e-4.
// Touch tolerances, shared with the oracle (sim.ts DS_EPS_T /
// DS_EPS_Q): ε_t = 1e-9 on ta/tb/t, ε_q = 1e-9 mm² on q²/d²−R².
// ~2 nm in distance; the machined through-cut regression margin
// is 0.305 mm.
const DS_SPLITTER: f32 = 4097.0;
const DS_B_DISC_FLOOR: f32 = 3e-2;
const DS_B_DISC_COEF: f32 = 1.2e-3;
const DS_B_T: f32 = 3e-3;
const DS_B_Q_COEF: f32 = 1e-3;
const DS_B_Q_FLOOR: f32 = 1e-4;
const DS_EPS_Q: f32 = 1e-9;
// 1 + ε_t and −ε_t as DS values (f32 cannot represent 1+1e-9 —
// its ulp at 1.0 is 1.2e-7 — so the clamp comparisons below must
// be DS comparisons, never f32 ones).
const DS_ONE_PLUS_EPS_T: vec2<f32> = vec2<f32>(1.0, 1e-9);
const DS_NEG_EPS_T: vec2<f32> = vec2<f32>(-1e-9, 0.0);
const DS_ZERO: vec2<f32> = vec2<f32>(0.0, 0.0);
const DS_ONE: vec2<f32> = vec2<f32>(1.0, 0.0);
const DS_NEG_DISC_TOL: vec2<f32> = vec2<f32>(-1e-9, 0.0);

fn dsTwoSum(a: f32, b: f32) -> vec2<f32> {
  // Order so |x| >= |y|: the error computation is exact then.
  // With |a| < |b| the toolchain's reassociation zeroes the
  // error term (ds_probe_add.ts: twoSum(1.847, 8.234) returned
  // err 0, twoSum(8.234, 1.847) returned the correct 3.58e-7 —
  // same values, different order). The sum and error are
  // symmetric in the operands, so sorting is free.
  var x = a;
  var y = b;
  if (abs(x) < abs(y)) {
    let t = x;
    x = y;
    y = t;
  }
  let s = x + y;
  // NOTE (reassociation hazard, measured on lavapipe/Dawn): the
  // textbook "bb = s - x" is miscompiled — the toolchain
  // simplifies (x+y)-x to y, so bb comes back as y and the error
  // term is 0 (ds_probe_runtime.ts: bb read 9.024999619 = b,
  // err 0, with buffer-loaded inputs). The negated form
  // "bb = -(x - s)" is mathematically identical (negation is
  // exact in FP, and round-to-nearest is symmetric under sign
  // flip) and the simplifier does not fire through it
  // (ds_probe_barrier.ts E4: bb and err both correct). Every
  // (sum - summand) in these helpers is written in negated
  // form for the same reason; the DS edge test
  // (sim_gpu_v2.test.ts) fails loudly if a future toolchain
  // simplifies differently, instead of silently corrupting the
  // error terms.
  let bb = -(x - s);
  let err = (x - (s - bb)) + (y - bb);
  return vec2<f32>(s, err);
}

// Requires |a| >= |b| — true at every call site (the error term
// is always the small one). The error is written in negated
// form (see dsTwoSum's note): "b - (s - a)" is simplified to 0
// by the same reassociation.
fn dsQuickTwoSum(a: f32, b: f32) -> vec2<f32> {
  let s = a + b;
  let err = b - (-(a - s));
  return vec2<f32>(s, err);
}

fn dsTwoProd(a: f32, b: f32) -> vec2<f32> {
  let p = a * b;
  let aBig = DS_SPLITTER * a;
  let aHi = aBig - (aBig - a);
  let aLo = a - aHi;
  let bBig = DS_SPLITTER * b;
  let bHi = bBig - (bBig - b);
  let bLo = b - bHi;
  let err = ((aHi * bHi - p) + aHi * bLo + aLo * bHi) + aLo * bLo;
  return vec2<f32>(p, err);
}

fn dsAdd(a: vec2<f32>, b: vec2<f32>) -> vec2<f32> {
  let s = dsTwoSum(a.x, b.x);
  let e = s.y + (a.y + b.y);
  return dsQuickTwoSum(s.x, e);
}

fn dsNeg(a: vec2<f32>) -> vec2<f32> { return vec2<f32>(-a.x, -a.y); }

fn dsSub(a: vec2<f32>, b: vec2<f32>) -> vec2<f32> { return dsAdd(a, dsNeg(b)); }

fn dsMul(a: vec2<f32>, b: vec2<f32>) -> vec2<f32> {
  let p = dsTwoProd(a.x, b.x);
  let e = p.y + (a.x * b.y + a.y * b.x);
  return dsQuickTwoSum(p.x, e);
}

fn dsDiv(a: vec2<f32>, b: vec2<f32>) -> vec2<f32> {
  let q0 = a.x / b.x;
  let r = dsSub(a, dsMul(vec2<f32>(q0, 0.0), b));
  let q1 = r.x / b.x;
  return dsQuickTwoSum(q0, q1);
}

// Classic Newton from the f32 sqrt: y1 = (y0 + a/y0)/2. One
// iteration squares the f32 sqrt's ~6e-8 relative error to
// ~2e-15, plus DS rounding — good to ~1e-13 relative, far inside
// what ta/tb need. (The (3 - a*y0^2)/2 form is NOT used: its
// "3 - u" puts a compile-time constant first in dsSub, which the
// toolchain miscompiles — ds_probe_sqrt.ts measured relErr up
// to -5e3. The divisor (2,0) here is safe: it only enters dsDiv
// as a divisor/multiplier, never as an addend in twoSum.)
fn dsSqrt(a: vec2<f32>) -> vec2<f32> {
  let y0 = sqrt(a.x);
  if (y0 == 0.0) { return DS_ZERO; }
  let y0ds = vec2<f32>(y0, 0.0);
  let quot = dsDiv(a, y0ds);
  let sum = dsAdd(y0ds, quot);
  return dsDiv(sum, vec2<f32>(2.0, 0.0));
}

// Compare DS a vs DS b: −1, 0, +1. Exact for normalised DS
// values (every constructor above returns a normalised pair, and
// the packed lo words are normalised splits by construction).
fn dsCmp(a: vec2<f32>, b: vec2<f32>) -> i32 {
  if (a.x < b.x) { return -1; }
  if (a.x > b.x) { return 1; }
  if (a.y < b.y) { return -1; }
  if (a.y > b.y) { return 1; }
  return 0;
}

fn dsToF32(a: vec2<f32>) -> f32 { return a.x + a.y; }

// The DS geometry of one (segment, column) pair: the segment's
// split endpoints/radius and the column's split centre, as DS
// values. rSq is the DS square of the DS radius — the oracle's
// (hi+lo)² in f64.
struct DSGeom {
  ux: vec2<f32>,
  uy: vec2<f32>,
  dx: vec2<f32>,
  dy: vec2<f32>,
  dd: vec2<f32>,
  rSq: vec2<f32>,
};

fn dsGeom(seg: Segment, cxDS: vec2<f32>, cyDS: vec2<f32>) -> DSGeom {
  let p0x = vec2<f32>(seg.p0x, seg.p0xLo);
  let p0y = vec2<f32>(seg.p0y, seg.p0yLo);
  let p1x = vec2<f32>(seg.p1x, seg.p1xLo);
  let p1y = vec2<f32>(seg.p1y, seg.p1yLo);
  let r = vec2<f32>(seg.radius, seg.radiusLo);
  let dx = dsSub(p1x, p0x);
  let dy = dsSub(p1y, p0y);
  let dd = dsAdd(dsMul(dx, dx), dsMul(dy, dy));
  return DSGeom(dsSub(cxDS, p0x), dsSub(cyDS, p0y), dx, dy, dd, dsMul(r, r));
}

struct DSInterval {
  ok: bool,
  ta: f32,
  tb: f32,
};

// The DS tool interval at one column: the [ta, tb] the column is
// under the tool, from DS geometry. Mirrors the oracle's
// toolInterval (sim.ts) — the w-formulation discriminant, the
// −1e-9 tangent tolerance, the 1e-9 endpoint clamps — so the two
// agree to DS-arithmetic error (~1e-13 on Kookabus geometry).
// The [0,1] clamping and the tb<ta check happen in DS, BEFORE
// the f32 conversion: f32 cannot represent 1+2e-9, so converting
// first would round a genuinely-past endpoint onto the segment
// end and invent a cut.
fn dsToolInterval(g: DSGeom) -> DSInterval {
  let s = dsAdd(dsMul(g.ux, g.dx), dsMul(g.uy, g.dy));
  let wx = dsSub(dsMul(g.ux, g.dd), dsMul(g.dx, s));
  let wy = dsSub(dsMul(g.uy, g.dd), dsMul(g.dy, s));
  let w2 = dsAdd(dsMul(wx, wx), dsMul(wy, wy));
  let ddSq = dsMul(g.dd, g.dd);
  let discPrime = dsSub(dsMul(ddSq, g.rSq), w2);
  let disc = dsDiv(discPrime, g.dd);
  if (dsCmp(disc, DS_NEG_DISC_TOL) < 0) { return DSInterval(false, 0.0, 0.0); }
  if (dsCmp(disc, DS_ZERO) < 0) {
    var t = dsDiv(s, g.dd);
    if (dsCmp(t, DS_ONE_PLUS_EPS_T) > 0) { return DSInterval(false, 0.0, 0.0); }
    if (dsCmp(t, DS_NEG_EPS_T) < 0) { return DSInterval(false, 0.0, 0.0); }
    if (dsCmp(t, DS_ONE) > 0) { t = DS_ONE; }
    if (dsCmp(t, DS_ZERO) < 0) { t = DS_ZERO; }
    let tf = dsToF32(t);
    return DSInterval(true, tf, tf);
  }
  let root = dsSqrt(disc);
  var ta = dsDiv(dsSub(s, root), g.dd);
  var tb = dsDiv(dsAdd(s, root), g.dd);
  if (dsCmp(ta, DS_ONE) > 0 && dsCmp(ta, DS_ONE_PLUS_EPS_T) <= 0) { ta = DS_ONE; }
  if (dsCmp(tb, DS_ZERO) < 0 && dsCmp(tb, DS_NEG_EPS_T) >= 0) { tb = DS_ZERO; }
  if (dsCmp(ta, DS_ZERO) < 0) { ta = DS_ZERO; }
  if (dsCmp(tb, DS_ONE) > 0) { tb = DS_ONE; }
  if (dsCmp(tb, ta) < 0) { return DSInterval(false, 0.0, 0.0); }
  return DSInterval(true, dsToF32(ta), dsToF32(tb));
}

// The T-slot band at one column under one segment (§4.6): the
// [cLo, cHi] the tool's HEAD occupies there. The band is the head
// only — between the neck and the head top — because the neck is
// a smooth shank passing through the pre-cut slot: it removes
// nothing (the generator must cut the neck slot first with a
// straight tool; the verifier flags it when it is missing).
// Exact (no sampling): the head t-range is the tool interval at
// the head radius; z(t) is linear, so the band bounds are at the
// range endpoints. Mirrors the CPU oracle's tslotBand (sim.ts)
// verbatim — including the vertical branch's swept union
// [zMin+hb, zMax+ht] over the plunge (defect (a), fixed in the
// oracle and here together: the old [zMin+hb, zMin+ht] cut the
// head only at the lowest tip and under-cut plunges by the
// plunge depth).
struct Band {
  ok: bool,
  lo: f32,
  hi: f32,
  // Dovetail band height h(d) (bottom shift); 0 for tslot.
  h: f32,
};

fn tslotBand(seg: Segment, neckR: f32, headR: f32, hb: f32, ht: f32, cx: f32, cy: f32, cxDS: vec2<f32>, cyDS: vec2<f32>) -> Band {
  let dx = seg.p1x - seg.p0x;
  let dy = seg.p1y - seg.p0y;
  let dz = seg.p1z - seg.p0z;
  let dd = dx * dx + dy * dy;
  let ux = cx - seg.p0x;
  let uy = cy - seg.p0y;
  if (dd < 1e-18) {
    // Vertical (or stationary) move: one disc at the XY. The
    // band is the head's swept union over the move: the head
    // occupies [z+hb, z+ht] at every z the tip passes through.
    let zMin = min(seg.p0z, seg.p1z);
    let zMax = max(seg.p0z, seg.p1z);
    let d2 = ux * ux + uy * uy;
    let headRsq = headR * headR;
    // Banded DS (V4.12): the f32 d2 is within B_q of the head
    // edge, so the membership decision is DS. The head radius is
    // f32 (one table value, no lo word) — its DS form is
    // (headR, 0), matching the oracle's f32 head radius exactly.
    if (abs(d2 - headRsq) <= DS_B_Q_COEF * headR + DS_B_Q_FLOOR) {
      let uxDS = dsSub(cxDS, vec2<f32>(seg.p0x, seg.p0xLo));
      let uyDS = dsSub(cyDS, vec2<f32>(seg.p0y, seg.p0yLo));
      let d2DS = dsAdd(dsMul(uxDS, uxDS), dsMul(uyDS, uyDS));
      let headRsqDS = dsMul(vec2<f32>(headR, 0.0), vec2<f32>(headR, 0.0));
      if (dsCmp(dsSub(d2DS, headRsqDS), vec2<f32>(DS_EPS_Q, 0.0)) > 0) { return Band(false, 0.0, 0.0, 0.0); }
    } else if (d2 > headRsq) { return Band(false, 0.0, 0.0, 0.0); }
    return Band(true, zMin + hb, zMax + ht, 0.0);
  }
  // The head t-range (the same discriminant as segmentCut's
  // general path, at the head radius) — w-formulation in f32,
  // DS iff near a boundary. The head radius's DS form is
  // (headR, 0); dsGeom's rSq is replaced with it below.
  let s = ux * dx + uy * dy;
  let wx = ux * dd - dx * s;
  let wy = uy * dd - dy * s;
  let headRsq = headR * headR;
  let discP = dd * dd * headRsq - (wx * wx + wy * wy);
  let disc = discP / dd;
  let bDisc = DS_B_DISC_FLOOR + DS_B_DISC_COEF * dd * headR;
  var ta: f32;
  var tb: f32;
  if (disc < 0.0) {
    if (disc < -bDisc) { return Band(false, 0.0, 0.0, 0.0); }
    var g = dsGeom(seg, cxDS, cyDS);
    g.rSq = dsMul(vec2<f32>(headR, 0.0), vec2<f32>(headR, 0.0));
    let iv = dsToolInterval(g);
    if (!iv.ok) { return Band(false, 0.0, 0.0, 0.0); }
    ta = iv.ta;
    tb = iv.tb;
  } else {
    let root = sqrt(max(0.0, disc));
    let taRaw = (s - root) / dd;
    let tbRaw = (s + root) / dd;
    let nearT = min(min(abs(taRaw), abs(taRaw - 1.0)), min(abs(tbRaw), abs(tbRaw - 1.0))) <= DS_B_T;
    if (disc <= bDisc || nearT) {
      var g2 = dsGeom(seg, cxDS, cyDS);
      g2.rSq = dsMul(vec2<f32>(headR, 0.0), vec2<f32>(headR, 0.0));
      let iv2 = dsToolInterval(g2);
      if (!iv2.ok) { return Band(false, 0.0, 0.0, 0.0); }
      ta = iv2.ta;
      tb = iv2.tb;
    } else {
      ta = max(0.0, taRaw);
      tb = min(1.0, tbRaw);
      if (tb < ta) { return Band(false, 0.0, 0.0, 0.0); }
    }
  }
  let zLo = min(seg.p0z + dz * ta, seg.p0z + dz * tb);
  let zHi = max(seg.p0z + dz * ta, seg.p0z + dz * tb);
  return Band(true, zLo + hb, zHi + ht, 0.0);
}

// The dovetail band at one column (v428dovetailgroove):
// mirrors the CPU oracle's dovetailBandInto (sim.ts) in
// f32 — closest centreline distance d, trapezoid height
// h(d) = min(cutterH, (headR-d)/tan(angle)) with
// tan(angle) = (headR-neckR)/cutterH from the
// cross-section vec4 (neckR, headR, 0, cutterH). Level/
// ramp: [z(t*), z(t*)+h]; vertical: swept union
// [zMin, zMax+h]. Band.h carries h(d) for the bottom
// shift (the trapezoid hangs below the tip).
fn dovetailBand(seg: Segment, neckR: f32, headR: f32, hb: f32, ht: f32, cx: f32, cy: f32) -> Band {
  let dx = seg.p1x - seg.p0x;
  let dy = seg.p1y - seg.p0y;
  let dz = seg.p1z - seg.p0z;
  let dd = dx * dx + dy * dy;
  let ux = cx - seg.p0x;
  let uy = cy - seg.p0y;
  var t = 0.0;
  if (dd > 0.0) {
    t = clamp((ux * dx + uy * dy) / dd, 0.0, 1.0);
  }
  let qx = ux - t * dx;
  let qy = uy - t * dy;
  let dSq = qx * qx + qy * qy;
  if (dSq > headR * headR + 1e-6) { return Band(false, 0.0, 0.0, 0.0); }
  let d = sqrt(max(0.0, dSq));
  let cutterH = ht - hb;
  let tanA = (headR - neckR) / cutterH;
  let h = min(cutterH, max(0.0, (headR - d) / tanA));
  if (dd < 1e-18) {
    return Band(true, min(seg.p0z, seg.p1z), max(seg.p0z, seg.p1z) + h, h);
  }
  let z = seg.p0z + t * dz;
  return Band(true, z, z + h, h);
}

// The cut height for one column under one segment, or INF when the
// column is outside the tool. The v1 kernel's segmentCut shape
// (vertical disc / flat level fast path / general tool-interval +
// envelope-min, flat endpoint minimum, profiled 16-iteration
// ternary search) is kept, but the membership decisions are
// banded double-single (V4.12): f32 first, DS recompute only when
// the f32 value is near a decision boundary (see the DS block
// above). The f32 discriminant uses the w-formulation — the
// direct form's intermediate rounding reaches 2.0 on 60 mm
// segments. Cut heights stay f32: ta/tb are converted from DS to
// f32 and the envelope runs on f32 (a 1-ulp height difference
// cannot change membership, and the stored heights are f32).
fn segmentCut(seg: Segment, tableBase: u32, cx: f32, cy: f32, cxDS: vec2<f32>, cyDS: vec2<f32>) -> f32 {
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
    if (abs(d2 - rSq) <= DS_B_Q_COEF * R + DS_B_Q_FLOOR) {
      let uxDS = dsSub(cxDS, vec2<f32>(seg.p0x, seg.p0xLo));
      let uyDS = dsSub(cyDS, vec2<f32>(seg.p0y, seg.p0yLo));
      let d2DS = dsAdd(dsMul(uxDS, uxDS), dsMul(uyDS, uyDS));
      let rSqDS = dsMul(vec2<f32>(R, seg.radiusLo), vec2<f32>(R, seg.radiusLo));
      if (dsCmp(dsSub(d2DS, rSqDS), vec2<f32>(DS_EPS_Q, 0.0)) > 0) { return INF; }
    } else if (d2 > rSq) { return INF; }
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
    let q2 = qx * qx + qy * qy;
    if (abs(q2 - rSq) <= DS_B_Q_COEF * R + DS_B_Q_FLOOR) {
      let g = dsGeom(seg, cxDS, cyDS);
      var tDS = dsDiv(dsAdd(dsMul(g.ux, g.dx), dsMul(g.uy, g.dy)), g.dd);
      if (dsCmp(tDS, DS_ZERO) < 0) { tDS = DS_ZERO; }
      if (dsCmp(tDS, DS_ONE) > 0) { tDS = DS_ONE; }
      let qxDS = dsSub(g.ux, dsMul(g.dx, tDS));
      let qyDS = dsSub(g.uy, dsMul(g.dy, tDS));
      let q2DS = dsAdd(dsMul(qxDS, qxDS), dsMul(qyDS, qyDS));
      if (dsCmp(dsSub(q2DS, g.rSq), vec2<f32>(DS_EPS_Q, 0.0)) > 0) { return INF; }
    } else if (q2 > rSq) { return INF; }
    return seg.p0z;
  }
  // General path: the t-interval where the column is under the tool.
  // The discriminant via the w-formulation (w = u·dd − d·s,
  // disc′ = dd²·R² − |w|² = dd·disc) — the direct form cancels two
  // ~1e7 terms on long segments.
  let s = ux * dx + uy * dy;
  let wx = ux * dd - dx * s;
  let wy = uy * dd - dy * s;
  let discP = dd * dd * rSq - (wx * wx + wy * wy);
  let disc = discP / dd;
  let bDisc = DS_B_DISC_FLOOR + DS_B_DISC_COEF * dd * R;
  var ta: f32;
  var tb: f32;
  if (disc < 0.0) {
    // Far outside (beyond the f32 error bound) — no DS needed.
    if (disc < -bDisc) { return INF; }
    let iv = dsToolInterval(dsGeom(seg, cxDS, cyDS));
    if (!iv.ok) { return INF; }
    ta = iv.ta;
    tb = iv.tb;
  } else {
    let root = sqrt(max(0.0, disc));
    let taRaw = (s - root) / dd;
    let tbRaw = (s + root) / dd;
    let nearT = min(min(abs(taRaw), abs(taRaw - 1.0)), min(abs(tbRaw), abs(tbRaw - 1.0))) <= DS_B_T;
    if (disc <= bDisc || nearT) {
      let iv2 = dsToolInterval(dsGeom(seg, cxDS, cyDS));
      if (!iv2.ok) { return INF; }
      ta = iv2.ta;
      tb = iv2.tb;
    } else {
      ta = max(0.0, taRaw);
      tb = min(1.0, tbRaw);
      if (tb < ta) { return INF; }
    }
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

// Record the first write of (column, endpoint) in this slice
// (§6.2): the mark test is a plain shared-memory read/write
// (each thread owns its column's marks — words li*4..li*4+3,
// so no two threads share a word, no atomics); the append is
// ONE atomic add on the tile's staging counter. old is the
// pre-slice value — the register before this write (the register
// starts loaded from the tile, so the first write's old IS the
// pre-slice value). The entry is (u32 col, u32 endpoint, f32 old,
// f32 new) — four words; the sweep writes the first three here
// and the gather kernel fills the fourth word's new later (the
// gather must not overwrite the old). The staging region is
// indexed by the tile's staging position (dispatchTiles' third
// word), not the dispatch position — a redo's tiles land in their
// original regions.
fn recordWrite(li: u32, stagingBase: u32, col: u32, endpoint: u32, old: f32) {
  let word = li * 4u + endpoint / 4u;
  let shift = (endpoint % 4u) * 8u;
  let m = marks[word];
  if (((m >> shift) & 0xffu) == 0u) {
    marks[word] = m | (1u << shift);
    let slot = atomicAdd(&staging[stagingBase], 1u);
    let base = stagingBase + 2u + slot * 4u;
    atomicStore(&staging[base], col);
    atomicStore(&staging[base + 1u], endpoint);
    atomicStore(&staging[base + 2u], bitcast<u32>(old));
  }
}

@compute @workgroup_size(256)
fn main(
  @builtin(workgroup_id) wg: vec3<u32>,
  @builtin(local_invocation_index) li: u32,
) {
  let globalTile = params.tileBase + wg.x;
  // The dispatch list is the slice's non-empty tiles only (§4.2:
  // an empty tile is not intersected work — dispatching it would
  // load and store a tile for zero segments). dispatchTiles is a
  // FLAT u32 array — three words per workgroup (chunkIdx,
  // tileInChunk, stagingPos) — NOT an array<vec3<u32>>: a vec3
  // has 16-byte alignment, so an array<vec3> strides 16 bytes
  // while the host writes 12, and only every fourth workgroup
  // would read a real tile (measured: the container cut only
  // the tiles at host positions ≡ 0 mod 4). A flat array strides
  // 4 bytes, so the host's 3-word entries line up exactly.
  // The staging position is the tile's index in the slice's
  // dispatch list, so a redo's tiles land in their original
  // staging regions (a redo dispatches a subset, so the dispatch
  // position alone would collide with other tiles' regions).
  let dtBase = globalTile * 3u;
  let chunkIdx = dispatchTiles[dtBase];
  let tileInChunk = dispatchTiles[dtBase + 1u];
  let stagingBase = dispatchTiles[dtBase + 2u] * params.stagingStride;
  let cmeta = chunkMeta[chunkIdx];
  let tier = cmeta.x;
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
  // The DS column centre (V4.12): the f64 centre the oracle
  // computes from the split grid origin/pitch. (i+0.5) is exact
  // in f32, so the DS product carries the split pitch faithfully.
  let cxDS = dsAdd(vec2<f32>(params.x0, params.x0Lo), dsMul(vec2<f32>(f32(i) + 0.5, 0.0), vec2<f32>(params.pitch, params.pitchLo)));
  let cyDS = dsAdd(vec2<f32>(params.y0, params.y0Lo), dsMul(vec2<f32>(f32(j) + 0.5, 0.0), vec2<f32>(params.pitch, params.pitchLo)));
  // The chunk-local column index (the plane arrays are
  // chunk-local, row-major 256×256).
  let localCol = (ty * 16u + liRow) * 256u + (tx * 16u + liCol);
  // The dispatch position (tileBase + wg.x) is NOT the global
  // tile: each 256 consecutive workgroups belong to one chunk,
  // and the bin offsets are indexed by the GLOBAL tile
  // (chunkIdx * 256 + tileInChunk).
  let tileIdx = chunkIdx * 256u + tileInChunk;
  // The global column (the staging entries' col, §6.3).
  let globalCol = j * params.nx + i;
  // Reset this tile's staging region (§6.2): the counter and
  // the bail flag start at 0 for the slice. Thread 0 writes
  // both, then ONE barrier — the counter must be 0 before any
  // thread appends, and the barrier is unconditional (uniform
  // control flow). A redo's workgroups reset their regions the
  // same way, discarding the bailed attempt's partial entries
  // (other chunks' regions are untouched). The marks are
  // per-thread private words (no barrier needed for them).
  if (li == 0u) {
    atomicStore(&staging[stagingBase], 0u);
    atomicStore(&staging[stagingBase + 1u], 0u);
  }
  marks[li * 4u] = 0u;
  marks[li * 4u + 1u] = 0u;
  marks[li * 4u + 2u] = 0u;
  marks[li * 4u + 3u] = 0u;
  workgroupBarrier();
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
  // Tier 2+ (§4.6): the column's whole interval list lives in a
  // function-scope array (2×depth floats, depth = tier ≤ 8) —
  // the per-segment interval application below works on it and
  // writes it back once, like curHi/curLo for Tier 0/1. The
  // slot-exhaustion need is thread-local until the tail's
  // reduction (needMove = 0xffffffffu means "no need" — a real
  // move index is < 2^24).
  var iv: array<f32, 16>;
  var needMove = 0xffffffffu;
  if (tier >= 2u) {
    if (useShared) {
      for (var p = 0u; p < planesPerChunk; p++) { iv[p] = tile[p * 256u + li]; }
    } else {
      for (var p = 0u; p < planesPerChunk; p++) { iv[p] = planes[planeOff + p * 65536u + localCol]; }
    }
  }
  let binStart = binOffsets[tileIdx];
  let binEnd = binOffsets[tileIdx + 1u];
  // The loop has NO early exit (no return, no continue): every
  // thread reaches the tail barrier below. A tierReq bail sets
  // the bailed flag (thread 0 writes the tile's bail word) and
  // the rest of the loop is skipped by guard — the workgroup
  // returns in the tail, before any writeback, so the chunk's
  // planes keep their pre-slice state (§5.2 step 3). The
  // uniformity rule is the reason: workgroupBarrier (below)
  // must be in uniform control flow, and Tint cannot prove a
  // storage-guarded return uniform — so the bail is a flag,
  // not a return.
  var bailed = false;
  for (var s = binStart; s < binEnd; s++) {
    let segIdx = binIndices[s];
    let seg = segments[segIdx];
    // Bail-and-redo (§5.2): the kernel detects a residual tier
    // need itself, from the move's tool/side metadata — one
    // comparison per move, before the column loop. The check is
    // FIRST in the loop body (before the T-slot band: a T-slot
    // segment's tierReq is 2 and must bail in a Tier 0/1 chunk
    // rather than being swept). The flag packs (requiredTier
    // << 24) | moveIndex into the tile's word; the workgroup
    // returns in the tail, so the tile never stores back
    // (§5.2 step 3 — the chunk's global planes still hold the
    // pre-slice state for the redo). Other tiles are unaffected
    // and store back normally. The re-simulation window (§6.5)
    // guards both the check and the cut: a segment outside the
    // window is neither applied nor tier-checked.
    let inRange = seg.moveIndex >= params.resimMin && seg.moveIndex < params.resimMax;
    if (!bailed && inRange && seg.tierReq > tier) {
      if (li == 0u) {
        atomicStore(&staging[stagingBase + 1u], (seg.tierReq << 24u) | seg.moveIndex);
      }
      bailed = true;
    }
    // The bin is tile-granular: most of the tile's columns are
    // outside this segment's inflated bbox. The bbox pre-check
    // (4 integer compares on words already in the segment) skips
    // the segmentCut for those columns — without it the kernel
    // pays a full segmentCut per (thread, segment) pair, which
    // is ~3× the v1 kernel's work on lavapipe (measured).
    // The guard (not a continue) keeps the loop exit-free.
    if (!bailed && inRange && i >= seg.i0 && i <= seg.i1 && j >= seg.j0 && j <= seg.j1) {
    if (seg.profileKind == 4u || seg.profileKind == 6u) {
      // T-slot band (§4.6 step 1–2): the head's [cLo, cHi] at
      // this column. A bottom segment's head hangs below
      // the tip: the band shifts down by headBottom+
      // headTop (v428keyholeslot — mirrors the oracle).
      // In a Tier 0/1 chunk
      // this is unreachable (a kind-4 segment's tierReq is 2,
      // so the bail check above sets bailed first) — the tier
      // guard is defense. The cross-section is the per-segment
      // vec4 (neckR, headR, headBottom, headTop).
      if (tier >= 2u) {
      let xsBase = xsOffsets[segIdx];
      let xs = vec4<f32>(xsData[xsBase], xsData[xsBase + 1u], xsData[xsBase + 2u], xsData[xsBase + 3u]);
      var band = tslotBand(seg, xs.x, xs.y, xs.z, xs.w, cx, cy, cxDS, cyDS);
      if (seg.profileKind == 6u) {
        band = dovetailBand(seg, xs.x, xs.y, xs.z, xs.w, cx, cy);
      }
      if (seg.side == 1u && band.ok) {
        var shift = xs.z + xs.w;
        if (seg.profileKind == 6u) { shift = band.h; }
        band.lo -= shift;
        band.hi -= shift;
      }
      if (band.ok) {
        // Intersect the band with each live interval, in Z
        // order — mirrors the oracle's applyBand (sim.ts): the
        // lower piece stays in the slot, the upper piece moves
        // to the slot immediately above it (shifting intervals
        // up when the next empty slot is further up, so the
        // slots stay in Z order — §3.1). A split that finds
        // no empty slot records the need (tier+1) and leaves
        // the interval un-split — the tile bails (§5.2) and the
        // redo replays at the higher tier, so the partial state
        // is discarded either way. (The break mirrors the
        // oracle's abort: applyBand returns false at the first
        // slot that needs one.)
        for (var s = 0u; s < tier; s++) {
          let lo = iv[2u * s];
          let hi = iv[2u * s + 1u];
          if (lo <= hi && band.hi > lo && band.lo < hi) {
          let lowerHi = min(hi, band.lo);
          let upperLo = max(lo, band.hi);
          let lowerKept = lo < lowerHi;
          let upperKept = upperLo < hi;
          if (!lowerKept && !upperKept) {
            // The band swallows the whole interval.
            recordWrite(li, stagingBase, globalCol, 2u * s, lo);
            recordWrite(li, stagingBase, globalCol, 2u * s + 1u, hi);
            iv[2u * s] = params.topMm;
            iv[2u * s + 1u] = 0.0;
          }
          if (upperKept) {
            var emptySlot = 0xffffffffu;
            for (var kk = s + 1u; kk < tier; kk++) {
              if (iv[2u * kk] > iv[2u * kk + 1u]) { emptySlot = kk; break; }
            }
            if (emptySlot == 0xffffffffu) {
              needMove = min(needMove, seg.moveIndex);
              break;
            }
            // Slots are in Z order (§3.1) — the piece belongs
            // immediately above slot s, so when the next empty
            // slot is further up, shift the intervals in
            // s+1..emptySlot-1 up by one (descending, recording
            // each move, exactly as the oracle's applyBand) and
            // place the piece at s+1. (Defect (b): placing the
            // piece at emptySlot put it above occupied slots
            // that sit below it in Z.)
            if (emptySlot > s + 1u) {
              for (var kk = emptySlot; kk > s + 1u; kk--) {
                let m = kk - 1u;
                recordWrite(li, stagingBase, globalCol, 2u * kk, iv[2u * kk]);
                recordWrite(li, stagingBase, globalCol, 2u * kk + 1u, iv[2u * kk + 1u]);
                iv[2u * kk] = iv[2u * m];
                iv[2u * kk + 1u] = iv[2u * m + 1u];
              }
              emptySlot = s + 1u;
            }
            // The empty slot's olds are its current (empty)
            // values — the CPU oracle records the same (applyBand).
            recordWrite(li, stagingBase, globalCol, 2u * emptySlot, iv[2u * emptySlot]);
            recordWrite(li, stagingBase, globalCol, 2u * emptySlot + 1u, iv[2u * emptySlot + 1u]);
            iv[2u * emptySlot] = upperLo;
            iv[2u * emptySlot + 1u] = hi;
          }
          if (lowerKept) {
            if (lowerHi < hi) {
              recordWrite(li, stagingBase, globalCol, 2u * s + 1u, hi);
              iv[2u * s + 1u] = lowerHi;
            }
          } else {
            // No lower piece: the slot becomes empty.
            recordWrite(li, stagingBase, globalCol, 2u * s, lo);
            recordWrite(li, stagingBase, globalCol, 2u * s + 1u, hi);
            iv[2u * s] = params.topMm;
            iv[2u * s + 1u] = 0.0;
          }
          }
        }
      }
      }
    } else {
    // The profile table is only read for profiled kinds — flat
    // segments skip the load.
    var tableBase = 0u;
    if (seg.profileKind != 0u) { tableBase = tableOffsets[segIdx]; }
    if (seg.side == 0u) {
      // Top side: lower hi0 (every live slot's hi in the oracle's
      // applyTopCut — for Tier 0/1 there is one slot, so one
      // plane; for Tier 2+ the interval kernel loops the slots).
      // A register op — the tile/global write happens once below.
      let cut = segmentCut(seg, tableBase, cx, cy, cxDS, cyDS);
      if (cut < INF) {
        if (tier >= 2u) {
          for (var s = 0u; s < tier; s++) {
            if (cut < iv[2u * s + 1u]) {
              recordWrite(li, stagingBase, globalCol, 2u * s + 1u, iv[2u * s + 1u]);
              iv[2u * s + 1u] = cut;
            }
          }
        } else if (cut < curHi) {
          // The hi endpoint (§6.3) is 1 for both Tier 0 (plane
          // 0) and Tier 1 (plane 1) — the plane differs, the
          // endpoint does not.
          recordWrite(li, stagingBase, globalCol, 1u, curHi);
          curHi = cut;
        }
      }
    } else {
      // Bottom side: the flipped cut raises lo0 (the bottommost
      // live interval's lo in the oracle's applyBottomCut — for
      // Tier 1 there is one slot, so plane 0; for Tier 2+ the
      // interval kernel finds the bottommost live slot). A
      // register op.
      var fseg = seg;
      fseg.p0z = params.topMm - seg.p0z;
      fseg.p1z = params.topMm - seg.p1z;
      let fcut = segmentCut(fseg, tableBase, cx, cy, cxDS, cyDS);
      if (fcut < INF) {
        let newLo = min(params.topMm, params.topMm - fcut);
        if (tier >= 2u) {
          for (var s = 0u; s < tier; s++) {
            let lo = iv[2u * s];
            let hi = iv[2u * s + 1u];
            if (lo <= hi) {
              if (newLo > lo) {
                recordWrite(li, stagingBase, globalCol, 2u * s, lo);
                iv[2u * s] = newLo;
              }
              break;
            }
          }
        } else if (newLo > curLo) {
          recordWrite(li, stagingBase, globalCol, 0u, curLo);
          curLo = newLo;
        }
      }
    }
    }
  }
  }
  // Write the running values back once. First the slot-need
  // words: every thread writes its packed need into needFlags
  // (0 when it needs nothing — Tier 0/1 threads always write
  // 0), then ONE unconditional barrier. The barrier is
  // unconditional so it is in uniform control flow: the segment
  // loop above has no early exit, so every thread reaches it.
  // (A barrier inside "if (tier >= 2u)" is rejected — Tint
  // cannot prove a storage-loaded tier uniform, and a barrier
  // after a loop with a storage-guarded return is a deadlock
  // risk in its analysis.)
  needFlags[li] = select(0u, ((tier + 1u) << 24u) | needMove, needMove != 0xffffffffu);
  workgroupBarrier();
  // A tierReq bail discards the tile (no writeback) — the
  // chunk's planes keep their pre-slice state for the redo.
  // (After the barrier, so no deadlock: every thread already
  // passed it.)
  if (bailed) { return; }
  if (tier >= 2u) {
    // Slot-exhaustion bail (§5.2): every thread reduces
    // needFlags and computes the same maxTier, so the bail
    // return is uniform (no second barrier, no atomics). On bail
    // the workgroup returns WITHOUT writing back — the redo
    // replays the slice's moves at the higher tier for that
    // chunk. The reduction runs only for Tier 2+ workgroups, so
    // Tier 0/1 pay nothing but the one barrier above.
    var maxTier = 0u;
    var minMove = 0xffffffffu;
    for (var r = 0u; r < 256u; r++) {
      let f = needFlags[r];
      if (f != 0u) {
        maxTier = max(maxTier, f >> 24u);
        minMove = min(minMove, f & 0xffffffu);
      }
    }
    if (maxTier > 0u) {
      if (li == 0u) { atomicStore(&staging[stagingBase + 1u], (maxTier << 24u) | minMove); }
      return;
    }
    // No bail: write the intervals back (depth ≤ 4: through the
    // tile, which the store loop below then writes to global;
    // the global path writes straight to the planes buffer).
    if (useShared) {
      for (var p = 0u; p < planesPerChunk; p++) { tile[p * 256u + li] = iv[p]; }
    } else {
      for (var p = 0u; p < planesPerChunk; p++) { planes[planeOff + p * 65536u + localCol] = iv[p]; }
    }
  } else {
    // Tier 0/1 (unchanged): depth ≤ 4 through the tile, which
    // the store loop below then writes to global; the global
    // path writes straight to the planes buffer. Tier 0 has no
    // lo0 — curLo is never used there (no bottom segments in a
    // Tier 0 chunk's bins), so only hi0 is written back.
    if (useShared) {
      tile[hiPlane * 256u + li] = curHi;
      if (tier > 0u) { tile[li] = curLo; }
    } else {
      planes[planeOff + hiPlane * 65536u + localCol] = curHi;
      if (tier > 0u) { planes[planeOff + localCol] = curLo; }
    }
  }
  // Store the tile back (depth ≤ 4 only).
  if (useShared) {
    for (var p = 0u; p < planesPerChunk; p++) {
      planes[planeOff + p * 65536u + localCol] = tile[p * 256u + li];
    }
  }
}
`;

/** The gather kernel (§6.2, Slice 6): one thread per staging
 * slot, filling in the `new` heights the sweep could not know
 * (a column may be lowered again later in the slice). The
 * Params struct MUST match the sweep's (same 10 fields, same
 * order — one 64-byte buffer is bound to both pipelines). The
 * host sets tileBase = the region count for the gather dispatch
 * (the sweep reuses it as the dispatch chunk base); threads past
 * regions × capacity return immediately. The entry's (col,
 * endpoint) selects the plane — Tier 0's endpoint 1 reads plane
 * 0, at tier ≥ 1 the endpoint IS the plane index (the same
 * mapping as the host's gridEndpointValue). */
export const GATHER_SHADER_WGSL = /* wgsl */ `
struct Params {
  nx: u32,
  ny: u32,
  pitch: f32,
  x0: f32,
  y0: f32,
  topMm: f32,
  chunksX: u32,
  tileBase: u32,
  stagingStride: u32,
  stagingCapacity: u32,
  gatherBase: u32,
  // The re-simulation move window (§6.5) — the gather ignores
  // it, but the struct must match the sweep's (one shared
  // 64-byte buffer is bound to both pipelines).
  resimMin: u32,
  resimMax: u32,
  // V4.12 DS lo words — the gather ignores them, but the struct
  // must match the sweep's.
  pitchLo: f32,
  x0Lo: f32,
  y0Lo: f32,
};

@group(0) @binding(0) var<storage, read> planes: array<f32>;
@group(0) @binding(2) var<storage, read> chunkMeta: array<vec2<u32>>;
@group(0) @binding(8) var<uniform> params: Params;
@group(0) @binding(12) var<storage, read_write> staging: array<atomic<u32>>;

@compute @workgroup_size(256)
fn gather(@builtin(global_invocation_id) gid: vec3<u32>) {
  // The flat staging-slot index (the dispatch is chunked at
  // GPU_MAX_DISPATCH, so the base advances per chunk).
  let flat = params.gatherBase + gid.x;
  let capacity = params.stagingCapacity;
  let regions = params.tileBase;
  let region = flat / capacity;
  if (region >= regions) { return; }
  let slot = flat % capacity;
  let base = region * params.stagingStride;
  let count = atomicLoad(&staging[base]);
  if (slot >= count) { return; }
  let ebase = base + 2u + slot * 4u;
  let col = atomicLoad(&staging[ebase]);
  let endpoint = atomicLoad(&staging[ebase + 1u]);
  let i = col % params.nx;
  let j = col / params.nx;
  let ccx = i / 256u;
  let ccy = j / 256u;
  let chunkIdx = ccy * params.chunksX + ccx;
  let cmeta = chunkMeta[chunkIdx];
  let tier = cmeta.x;
  let planeOff = cmeta.y;
  var value: f32;
  if (planeOff == 0xffffffffu) {
    // Unallocated chunk — solid stock (unreachable for a recorded
    // entry; defensive). Endpoint 0 -> 0, endpoint 1 -> topMm,
    // higher -> the empty convention (lo topMm / hi 0).
    if (endpoint == 0u) { value = 0.0; }
    else if (endpoint == 1u) { value = params.topMm; }
    else if (endpoint % 2u == 0u) { value = params.topMm; }
    else { value = 0.0; }
  } else {
    let plane = select(endpoint, 0u, tier == 0u);
    let localCol = (j % 256u) * 256u + (i % 256u);
    value = planes[planeOff + plane * 65536u + localCol];
  }
  atomicStore(&staging[ebase + 3u], bitcast<u32>(value));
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

/** The §3.5 cross-section table for a pre-pass: one vec4<f32>
 * (neckR, headR, headBottom, headTop) per distinct re-entrant
 * tool, deduped by dimensions; `xsOffsets` is the per-segment
 * base (non-T-slot segments get 0 — entry 0 is the zero
 * cross-section, which the kernel never reads for those
 * segments). The interval kernel reads the cross-section for
 * kind-4 segments (§4.6). */
export function buildCrossSections(prepass: PrepassResult): {
  xsOffsets: Uint32Array;
  xsData: Float32Array;
} {
  const { segments, segmentTools } = prepass;
  const xsOffsets = new Uint32Array(segments.count);
  const xsData: number[] = [0, 0, 0, 0]; // entry 0: the zero cross-section
  const byKey = new Map<string, number>();
  for (let s = 0; s < segments.count; s++) {
    const tool = segmentTools[s];
    if (!isReentrant(tool)) {
      xsOffsets[s] = 0;
      continue;
    }
    const key = `${tool.neckRadiusMm}|${tool.headRadiusMm}|${tool.headBottomMm}|${tool.headTopMm}`;
    let base = byKey.get(key);
    if (base === undefined) {
      base = xsData.length;
      byKey.set(key, base);
      xsData.push(tool.neckRadiusMm!, tool.headRadiusMm!, tool.headBottomMm!, tool.headTopMm!);
    }
    xsOffsets[s] = base;
  }
  return { xsOffsets, xsData: new Float32Array(xsData) };
}

/** The GPU slice engine's handle: the engine itself, the
 * dispatch count, the readback, and the buffer disposal. */
export interface GpuSliceEngineHandle {
  engine: SliceEngine;
  /** Total dispatchWorkgroups calls issued so far. */
  dispatches: () => number;
  /** Total chunk-bail events detected so far (§5.2 — one per
   * chunk whose tiles flagged a bail; a seeded chunk pays 0, a
   * seed miss pays 1 per tier climbed). */
  bails: () => number;
  /** Total bytes copied from the staging buffer to the host so
   * far (§6.2 — the region-scoped readback volume; the
   * whole-buffer readback was 127 GB for Kookabus). */
  stagingReadBytes: () => number;
  /** The wave size (§6.2 — the fixed per-wave tile cap the
   * staging buffer is sized from; a slice splits into
   * ceil(tiles / waveTileLimit) waves). */
  waveTileLimit: number;
  /** Copy the planes buffer back into the pre-pass grid (§8.2
   * readback). Returns the readback wall time in ms. */
  readbackGrid: () => Promise<number>;
  /** The sim's live GPU buffers for the ray-caster (§15.2 —
   * zero-copy: the ray-caster reads the engine's own planes +
   * chunkMeta buffers, never an upload or a copy). The planes
   * buffer is recreated on a bail upgrade, so this returns the
   * CURRENT buffers at call time — call it after the sim
   * completes (the final state), not mid-sim, and do not destroy
   * the returned buffers (the engine owns them; dispose() does).
   * chunkAlloc is NOT here: the engine never reads an unallocated
   * chunk, so it holds no allocation signal — the caller builds
   * it from the manager's grid (chunkAllocArray, sim_raycast.ts).
   * The grid geometry is the pre-pass grid's. */
  simBuffers: () => {
    planes: GPUBuffer;
    chunkMeta: GPUBuffer;
    chunksX: number;
    chunksY: number;
    nx: number;
    ny: number;
    pitchMm: number;
    x0: number;
    y0: number;
    topMm: number;
  };
  /** Re-simulate one slice on the GPU into a SEEK grid (§6.5 —
   * the GPU resimulator for seekToAsync): upload the seek
   * grid's planes for the slice's chunks, dispatch the slice's
   * tiles over the move window [startMove, endMove) (a sub-range
   * of the slice — the seek's at-most-one-slice re-simulation),
   * and read the planes back into the seek grid. The seek grid
   * must be at the log's final tiers (its tiers array IS the
   * tier table) — the chunks are already at their final tier,
   * so no bail is expected; a bail here throws (the seek grid's
   * tier table disagrees with the device's). The staging entries
   * the dispatch records are ignored. */
  resimSlice: (seekGrid: SimGrid, sliceIndex: number, startMove: number, endMove: number) => Promise<void>;
  /** Destroy the engine's GPU buffers (not the device). */
  dispose: () => void;
}

/** Create the GPU slice engine for a pre-pass: build the buffers
 * once (planes, segments, bins, tables, cross-sections, chunk
 * meta, dispatch chunks, params) and the v2 pipeline. Throws a
 * named error when a buffer exceeds the device's storage limit,
 * or when a chunk needs more intervals than the sanity limit
 * (the bail loop raises `sim_intervals_exceeded`, §3.4). */
/** The §6.2 staging size for one slice of a pre-pass: one region
 * per dispatched tile in the slice's dispatch set, region stride =
 * 2 header words + 256×2×depth entries × 4 words per entry
 * (depth = tierDepth of the job's max tier — the same formula the
 * engine uses to size its staging buffer, factored out so the
 * §12.7 benchmark can measure staging sizes without running the
 * engine). This is the PRE-wave-split staging — the number the
 * wave-split compares against the 128 MB binding limit. */
export function sliceStagingBytes(prepass: PrepassResult, sliceIndex: number): number {
  const { grid, bins, slices } = prepass;
  let stagingMaxTier = 0;
  for (let c = 0; c < grid.chunks.length; c++) {
    stagingMaxTier = Math.max(stagingMaxTier, grid.tiers[c]);
  }
  const capacity = 256 * 2 * tierDepth(Math.max(0, Math.min(MAX_INTERVALS, stagingMaxTier)) as ChunkTier);
  const strideWords = 2 + capacity * 4;
  const slice = slices[sliceIndex];
  let tiles = 0;
  for (const chunkIdx of slice.dispatchChunks) {
    for (let t = 0; t < TILES_PER_CHUNK; t++) {
      if (bins.has(chunkIdx * TILES_PER_CHUNK + t)) tiles++;
    }
  }
  return tiles * strideWords * 4;
}

export function createGpuSliceEngine(
  prepass: PrepassResult,
  device: GPUDevice,
): GpuSliceEngineHandle {
  const { grid, segments, bins, slices } = prepass;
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
  let planesInit: Float32Array | null = new Float32Array(layout.floats);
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
  let binOffsetsData: Uint32Array | null = new Uint32Array(totalTiles + 1);
  // binOffsets/binIndices are built straight from the pre-pass
  // bins (never mutated — the redo replays in the original
  // segment order, §5.2). The old form also kept a JS number[]
  // copy of every bin list in this closure for the engine's
  // whole life, though nothing ever mutated or re-read it after
  // the initial upload.
  let binIndicesLength = 0;
  for (let t = 0; t < totalTiles; t++) {
    binOffsetsData[t] = binIndicesLength;
    const list = bins.get(t);
    if (list) binIndicesLength += list.length;
  }
  binOffsetsData[totalTiles] = binIndicesLength;
  const binIndicesBytes = binIndicesLength * 4;
  checkSize("bin indices", binIndicesBytes);
  let binIndicesData: Uint32Array | null = new Uint32Array(binIndicesLength);
  {
    let k = 0;
    for (let t = 0; t < totalTiles; t++) {
      const list = bins.get(t);
      if (!list) continue;
      binIndicesData.set(list, k);
      k += list.length;
    }
  }
  checkSize("segments", segments.bytes.length);

  let { tableOffsets, tables } = buildProfileTables(prepass);
  checkSize("profile tables", tables.byteLength);
  let { xsOffsets, xsData } = buildCrossSections(prepass);
  checkSize("cross-sections", xsData.byteLength);

  // Per-slice dispatch lists: the slice's NON-EMPTY tiles only
  // (a tile with no segments in its bin is not intersected work
  // — dispatching it would load and store a tile for zero
  // segments). Built once from the slice dispatch sets + the bins
  // map; each entry is (chunkIdx, tileInChunk, stagingPos),
  // interleaved — the staging position is the tile's index in
  // the slice's dispatch list, so a redo's tiles land in their
  // original staging regions (§6.2).
  const sliceTiles: Uint32Array[] = slices.map((s) => {
    const list: number[] = [];
    for (const chunkIdx of s.dispatchChunks) {
      for (let t = 0; t < TILES_PER_CHUNK; t++) {
        if (bins.has(chunkIdx * TILES_PER_CHUNK + t)) {
          list.push(chunkIdx, t, list.length / 3);
        }
      }
    }
    return new Uint32Array(list);
  });
  const maxDispatchTiles = Math.max(1, ...sliceTiles.map((t) => t.length / 3));
  const dispatchTilesBytes = maxDispatchTiles * 3 * 4;

  // The staging buffer (§6.2): one region per dispatched tile
  // in the largest slice's dispatch set. Region capacity =
  // 256 × 2×depth entries (one entry per (column, endpoint);
  // depth = tierDepth(maxTier) — the spec's "6 KB at depth 1"
  // counts both endpoints of the interval, so a Tier 0 tile
  // carries one tier of headroom for a 0→1 climb). Region stride
  // = 2 header words (counter + bail flag) + capacity × 4 words
  // per entry (the v2 log entry is 16 B: col, endpoint, old,
  // new — the gather fills `new` in the fourth word, so the
  // entry is four words, not three). A bail upgrade that raises
  // the max tier rebuilds the buffer with the new capacity
  // (upgradeChunk, below).
  function stagingCapacityFor(maxTier: number): number {
    return 256 * 2 * tierDepth(Math.max(0, Math.min(MAX_INTERVALS, maxTier)) as ChunkTier);
  }
  let stagingMaxTier = 0;
  for (let c = 0; c < grid.chunks.length; c++) {
    stagingMaxTier = Math.max(stagingMaxTier, grid.tiers[c]);
  }
  let stagingCapacity = stagingCapacityFor(stagingMaxTier);
  let stagingStrideWords = 2 + stagingCapacity * 4;
  // Wave-split (§6.2, the staging fix): the staging buffer
  // holds ONE WAVE's regions, not the largest slice's, and a
  // slice's dispatch set is split into waves of at most
  // waveTileLimit tiles. The limit is fixed at the DEPTH-8
  // stride (the largest a region can grow to) — so it never
  // shrinks when a bail upgrade raises the max tier, and a
  // wave's tiles always fit the rebuilt buffer (a shrinking
  // limit would strand a wave's tiles past it). Kookabus's
  // largest 30 s slice (~18k tiles) splits into ~9 waves; the
  // container's (~9.5k) into ~5. The per-slice readback volume
  // is unchanged (region-scoped, below) — only the dispatch
  // count grows (one dispatchWorkgroups call per wave, §5.2).
  const waveTileLimit = Math.max(
    1,
    Math.floor(maxStorage / ((2 + stagingCapacityFor(MAX_INTERVALS) * 4) * 4)),
  );
  let stagingBytes = waveTileLimit * stagingStrideWords * 4;
  checkSize("staging", stagingBytes);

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
  planesInit = null; // upload-only; do not pin it in the closure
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
  binOffsetsData = null;
  const binIndicesBuf = dev.createBuffer({
    size: Math.max(4, binIndicesBytes),
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  dev.queue.writeBuffer(binIndicesBuf, 0, binIndicesData);
  binIndicesData = null;
  const tableOffsetsBuf = dev.createBuffer({
    size: Math.max(4, tableOffsets.byteLength),
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  dev.queue.writeBuffer(tableOffsetsBuf, 0, tableOffsets);
  tableOffsets = null as unknown as Uint32Array;
  const tablesBuf = dev.createBuffer({
    size: Math.max(4, tables.byteLength),
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  dev.queue.writeBuffer(tablesBuf, 0, tables);
  tables = null as unknown as Float32Array;
  const xsOffsetsBuf = dev.createBuffer({
    size: Math.max(4, xsOffsets.byteLength),
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  dev.queue.writeBuffer(xsOffsetsBuf, 0, xsOffsets);
  xsOffsets = null as unknown as Uint32Array;
  const xsDataBuf = dev.createBuffer({
    size: Math.max(4, xsData.byteLength),
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  dev.queue.writeBuffer(xsDataBuf, 0, xsData);
  xsData = null as unknown as Float32Array;
  const dispatchTilesBuf = dev.createBuffer({
    size: dispatchTilesBytes,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  // The staging buffer (§6.2): one region per dispatched tile
  // in the largest slice's dispatch set, reused across slices.
  // Recreated when a bail upgrade raises the max tier (the
  // region capacity grows) — makeStagingBuffers builds the
  // pair (the storage buffer + its MAP_READ readback buffer).
  // A storage buffer cannot be mapped, so the readback goes
  // through the separate buffer.
  let stagingBuf!: GPUBuffer;
  let stagingReadBuf!: GPUBuffer;
  function makeStagingBuffers(): void {
    stagingBuf = dev.createBuffer({
      size: Math.max(4, stagingBytes),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    stagingReadBuf = dev.createBuffer({
      size: Math.max(4, stagingBytes),
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
  }
  makeStagingBuffers();
  const paramsBuf = dev.createBuffer({
    size: 64,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const paramsView = new DataView(new ArrayBuffer(64));
  paramsView.setUint32(0, grid.nx, true);
  paramsView.setUint32(4, grid.ny, true);
  paramsView.setFloat32(8, grid.pitchMm, true);
  paramsView.setFloat32(12, grid.x0, true);
  paramsView.setFloat32(16, grid.y0, true);
  paramsView.setFloat32(20, grid.topMm, true);
  paramsView.setUint32(24, grid.chunksX, true);
  paramsView.setUint32(32, stagingStrideWords, true);
  paramsView.setUint32(36, stagingCapacity, true);
  // The re-simulation move window (§6.5): the dispatch default
  // (unrestricted) — every dispatch sets it before enqueueing,
  // so this is only a placeholder.
  paramsView.setUint32(44, 0, true);
  paramsView.setUint32(48, 0xffffffff, true);
  // V4.12 DS lo words for the grid geometry: the low halves of
  // the split pitch/x0/y0 (hi is the f32 written above).
  paramsView.setFloat32(52, splitF32(grid.pitchMm)[1], true);
  paramsView.setFloat32(56, splitF32(grid.x0)[1], true);
  paramsView.setFloat32(60, splitF32(grid.y0)[1], true);

  const module = dev.createShaderModule({ code: GPU_SHADER_WGSL_V2 });
  const pipeline = dev.createComputePipeline({
    layout: "auto",
    compute: { module, entryPoint: "main" },
  });
  const gatherModule = dev.createShaderModule({ code: GATHER_SHADER_WGSL });
  const gatherPipeline = dev.createComputePipeline({
    layout: "auto",
    compute: { module: gatherModule, entryPoint: "gather" },
  });
  // The bind groups are rebuilt whenever the planes buffer is
  // recreated (a bail upgrade, §5.2) or the staging buffer is
  // recreated (a max-tier-raising upgrade, §6.2) — the groups
  // hold the buffer objects, not just their contents. Every
  // other buffer is bound once.
  function makeBindGroup(planes: GPUBuffer, staging: GPUBuffer): GPUBindGroup {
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
        { binding: 10, resource: { buffer: xsOffsetsBuf } },
        { binding: 11, resource: { buffer: xsDataBuf } },
        { binding: 12, resource: { buffer: staging } },
      ],
    });
  }
  function makeGatherBindGroup(planes: GPUBuffer, staging: GPUBuffer): GPUBindGroup {
    return dev.createBindGroup({
      layout: gatherPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: planes } },
        { binding: 2, resource: { buffer: chunkMetaBuf } },
        { binding: 8, resource: { buffer: paramsBuf } },
        { binding: 12, resource: { buffer: staging } },
      ],
    });
  }
  let bindGroup = makeBindGroup(planesBuf, stagingBuf);
  let gatherBindGroup = makeGatherBindGroup(planesBuf, stagingBuf);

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
  async function withMappedPlanes<T>(fn: (flat: Float32Array) => T): Promise<T> {
    // The callback copies what it needs out of the mapped view;
    // the old form sliced the whole mapped range into a second
    // host copy of every plane (container ~51 MB, Kookabus
    // ~87 MB) on top of the readback buffer itself.
    if (planesBytes === 0) return fn(new Float32Array(0));
    const readBuf = dev.createBuffer({
      size: planesBytes,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    const encoder = dev.createCommandEncoder();
    encoder.copyBufferToBuffer(planesBuf, 0, readBuf, 0, planesBytes);
    dev.queue.submit([encoder.finish()]);
    await readBuf.mapAsync(GPUMapMode.READ);
    try {
      return fn(new Float32Array(readBuf.getMappedRange()));
    } finally {
      readBuf.unmap();
      readBuf.destroy();
    }
  }

  /** Dispatch one tile list (one dispatchWorkgroups call per
   * 65,535 workgroups, §5.2) and count the calls. `tiles` is
   * the (chunkIdx, tileInChunk, stagingPos) triples for this
   * dispatch. The kernel resets each dispatched tile's staging
   * region at the start of main() (§6.2), so no host clear is
   * needed — a redo's tiles reset their own regions, other
   * chunks' regions are untouched. `window` is the move window
   * [min, max) the kernel applies (and tier-checks) — the
   * slice's [startMove, endMove) for a slice dispatch, the
   * seek's sub-range for a re-simulation (§6.5). The window is
   * REQUIRED: the bins are tile-granular across the whole job,
   * so an unrestricted dispatch would sweep every slice's moves
   * at once (slice 0 would apply the whole job — the final
   * heights stay right, the min is order-independent, but the
   * per-slice state and the delta log are wrong; measured in
   * Slice 6: slice 0 recorded 900,756 entries and slice 7
   * recorded 0). */
  function dispatchTilesList(tiles: Uint32Array, window: { min: number; max: number }): void {
    const total = tiles.length / 3;
    if (total === 0) return;
    dev.queue.writeBuffer(dispatchTilesBuf, 0, tiles);
    paramsView.setUint32(44, window.min, true);
    paramsView.setUint32(48, window.max, true);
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

  /** Dispatch the gather kernel over a slice's staging regions
   * (one thread per staging slot, §6.2): the `new` heights for
   * the entries the sweep recorded. `tileCount` is the slice's
   * dispatched tile count (the region count); the dispatch is
   * chunked at GPU_MAX_DISPATCH like the sweep, with the flat
   * thread base advancing per chunk. The gather is enqueued
   * after the sweep's submits, so it sees the sweep's planes;
   * the host's staging readback after it sees the gathered
   * `new` values. The gather is not counted in `dispatches`
   * (that metric is the §5.2 sweep dispatch count). */
  function dispatchGather(tileCount: number): void {
    if (tileCount === 0) return;
    const totalThreads = tileCount * stagingCapacity;
    const totalWorkgroups = Math.ceil(totalThreads / 256);
    for (let base = 0; base < totalWorkgroups; base += GPU_MAX_DISPATCH) {
      paramsView.setUint32(28, tileCount, true); // tileBase = the region count
      paramsView.setUint32(40, base * 256, true); // gatherBase = the flat thread offset
      dev.queue.writeBuffer(paramsBuf, 0, paramsView.buffer);
      const count = Math.min(GPU_MAX_DISPATCH, totalWorkgroups - base);
      const encoder = dev.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(gatherPipeline);
      pass.setBindGroup(0, gatherBindGroup);
      pass.dispatchWorkgroups(count);
      pass.end();
      dev.queue.submit([encoder.finish()]);
    }
  }

  /** Read the staging buffer back — the dispatched regions only
   * (§6.2, region-scoped): the copy covers regionCount regions
   * (the wave's dispatched prefix), not the whole buffer — the
   * whole-buffer copy was 127 GB for Kookabus (1,196 slices ×
   * 106 MB). The copy is enqueued after the dispatch's submits,
   * so it sees the sweep's entries and the gather's `new`
   * values; mapAsync waits for the dispatch to finish — the
   * per-slice host sync. Returns the regions' words (a copy —
   * the readback buffer is reused). An empty dispatch reads
   * nothing (a 0-byte copy is skipped). */
  let stagingReadBytesTotal = 0;
  async function readStaging(regionCount: number): Promise<Uint32Array> {
    if (regionCount === 0) return new Uint32Array(0);
    const bytes = regionCount * stagingStrideWords * 4;
    const encoder = dev.createCommandEncoder();
    encoder.copyBufferToBuffer(stagingBuf, 0, stagingReadBuf, 0, bytes);
    dev.queue.submit([encoder.finish()]);
    await stagingReadBuf.mapAsync(GPUMapMode.READ);
    const out = new Uint32Array(stagingReadBuf.getMappedRange(0, bytes).slice(0));
    stagingReadBuf.unmap();
    stagingReadBytesTotal += bytes;
    return out;
  }

  /** Parse one staging readback for a slice's dispatch list:
   * the bail flags (region header word 1, per dispatched tile)
   * and the delta entries (region counter + (col, endpoint,
   * old, new) triples — `new` is filled by the gather kernel).
   * `tiles` is the slice's (chunkIdx, tileInChunk, stagingPos)
   * triples, so region p's entries belong to the tile at
   * position p. The bail map aggregates per chunk: the max
   * required tier across the chunk's flagged tiles and the
   * earliest triggering move index (§5.3). The entries are
   * packed SoA (no per-entry objects — a slice's entries are
   * the retained log). */
  function parseStaging(
    staging: Uint32Array,
    tiles: Uint32Array,
  ): { bails: Map<number, { requiredTier: number; moveIndex: number }>; entries: PackedDeltaEntries; bailedTiles: Uint32Array } {
    const f32 = new Float32Array(staging.buffer, staging.byteOffset, staging.length);
    const bails = new Map<number, { requiredTier: number; moveIndex: number }>();
    const tileCount = tiles.length / 3;
    // First pass: the bail flags + the total entry count (the
    // packed arrays are sized exactly). The flagged tiles are
    // collected too — the redo re-dispatches ONLY those (below).
    const flagged: number[] = [];
    let total = 0;
    for (let p = 0; p < tileCount; p++) {
      const pos = tiles[p * 3 + 2];
      const base = pos * stagingStrideWords;
      const flag = staging[base + 1];
      if (flag !== 0) {
        const chunkIdx = tiles[p * 3];
        flagged.push(tiles[p * 3], tiles[p * 3 + 1], tiles[p * 3 + 2]);
        const requiredTier = flag >>> 24;
        const moveIndex = flag & BAIL_MOVE_MASK;
        const cur = bails.get(chunkIdx);
        if (!cur) {
          bails.set(chunkIdx, { requiredTier, moveIndex });
        } else {
          if (requiredTier > cur.requiredTier) cur.requiredTier = requiredTier;
          if (moveIndex < cur.moveIndex) cur.moveIndex = moveIndex;
        }
      }
      total += staging[base];
    }
    const cols = new Uint32Array(total);
    const endpoints = new Uint32Array(total);
    const olds = new Float32Array(total);
    const news = new Float32Array(total);
    let k = 0;
    for (let p = 0; p < tileCount; p++) {
      const pos = tiles[p * 3 + 2];
      const base = pos * stagingStrideWords;
      const count = staging[base];
      for (let e = 0; e < count; e++) {
        const eb = base + 2 + e * 4;
        cols[k] = staging[eb];
        endpoints[k] = staging[eb + 1];
        olds[k] = f32[eb + 2];
        news[k] = f32[eb + 3];
        k++;
      }
    }
    return { bails, entries: { cols, endpoints, olds, news }, bailedTiles: new Uint32Array(flagged) };
  }

  /** The bail flags only, for resimSlice (the seek's
   * re-simulation reads the flags and ignores the entries —
   * no entry allocation). */
  function parseStagingFlags(
    staging: Uint32Array,
    tiles: Uint32Array,
  ): Map<number, { requiredTier: number; moveIndex: number }> {
    const bails = new Map<number, { requiredTier: number; moveIndex: number }>();
    const tileCount = tiles.length / 3;
    for (let p = 0; p < tileCount; p++) {
      const pos = tiles[p * 3 + 2];
      const flag = staging[pos * stagingStrideWords + 1];
      if (flag === 0) continue;
      const chunkIdx = tiles[p * 3];
      const requiredTier = flag >>> 24;
      const moveIndex = flag & BAIL_MOVE_MASK;
      const cur = bails.get(chunkIdx);
      if (!cur) {
        bails.set(chunkIdx, { requiredTier, moveIndex });
      } else {
        if (requiredTier > cur.requiredTier) cur.requiredTier = requiredTier;
        if (moveIndex < cur.moveIndex) cur.moveIndex = moveIndex;
      }
    }
    return bails;
  }

  /** Re-lay a staging readback into a new region stride (a
   * max-tier-raising upgrade rebuilt the buffer mid-slice):
   * each dispatched region's header + entries are copied to
   * the new layout, so the slice's entries survive the rebuild
   * and the gather after the redo fills their `new` values.
   * Only the current slice's regions (0..tileCount-1) are
   * carried — other regions hold stale counters from earlier
   * slices and are reset by the kernel when dispatched. */
  function relayStaging(old: Uint32Array, oldStride: number, tileCount: number): Uint32Array {
    const out = new Uint32Array(waveTileLimit * stagingStrideWords);
    for (let p = 0; p < tileCount; p++) {
      const src = p * oldStride;
      const dst = p * stagingStrideWords;
      const count = old[src];
      out[dst] = count;
      out[dst + 1] = old[src + 1];
      for (let k = 0; k < count; k++) {
        const s = src + 2 + k * 4;
        const d = dst + 2 + k * 4;
        out[d] = old[s];
        out[d + 1] = old[s + 1];
        out[d + 2] = old[s + 2];
        out[d + 3] = old[s + 3];
      }
    }
    return out;
  }

  // The last staging readback + its slice's tile count (the
  // upgrade re-lay's source — set by runSlice after each read).
  let currentStaging: Uint32Array | null = null;
  let currentStagingTiles = 0;

  /** Upgrade one chunk's tier after a bail (§5.2 step 4): the
   * chunk's BAILED tiles never stored back, so their global
   * planes still hold the pre-slice state — but the chunk's
   * NON-bailed tiles DID store back (post-slice), so the
   * readback holds MIXED state for the chunk (the old comment
   * claimed pre-slice throughout, which is what made the redo
   * re-dispatch every tile and lose the non-bailed tiles'
   * entries — V4.20). The new planes carry the readback's
   * intervals in slot 0 (pre-slice for bailed tiles,
   * post-slice for the rest) and start the new slots empty
   * (§3.3). The planes buffer is rebuilt from the GPU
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
    const planesInit = await withMappedPlanes((readback) => {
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
      const init = new Float32Array(layout.floats);
      for (let c = 0; c < grid.chunks.length; c++) {
        const chunk = grid.chunks[c];
        if (!chunk) continue;
        const newOff = layout.offsets[c];
        if (c === chunkIdx) {
          for (let p = 0; p < chunk.planes.length; p++) {
            init.set(chunk.planes[p], newOff + p * CHUNK_COLUMNS);
          }
        } else {
          const oldOff = oldLayout.offsets[c];
          for (let p = 0; p < oldLayout.planesPerChunk[c]; p++) {
            init.set(
              readback.subarray(oldOff + p * CHUNK_COLUMNS, oldOff + (p + 1) * CHUNK_COLUMNS),
              newOff + p * CHUNK_COLUMNS,
            );
          }
        }
      }
      return init;
    });
    planesBuf.destroy();
    planesBuf = dev.createBuffer({
      size: Math.max(4, planesBytes),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    dev.queue.writeBuffer(planesBuf, 0, planesInit);
    dev.queue.writeBuffer(chunkMetaBuf, 0, layout.meta);
    // A max-tier-raising upgrade grows the staging regions
    // (§6.2): the capacity is 256 × 2×depth at the max tier,
    // so a chunk climbing above it needs bigger regions. The
    // buffer is recreated and the current slice's entries are
    // re-laid into the new stride (the gather after the redo
    // fills their `new` values); the params carry the new
    // stride/capacity. Upgrades within the max tier reuse the
    // buffer unchanged.
    if (newTier > stagingMaxTier) {
      const oldStride = stagingStrideWords;
      stagingMaxTier = newTier;
      stagingCapacity = stagingCapacityFor(stagingMaxTier);
      stagingStrideWords = 2 + stagingCapacity * 4;
      stagingBytes = waveTileLimit * stagingStrideWords * 4;
      checkSize("staging", stagingBytes);
      const preserved = currentStaging
        ? relayStaging(currentStaging, oldStride, currentStagingTiles)
        : new Uint32Array(waveTileLimit * stagingStrideWords);
      stagingBuf.destroy();
      stagingReadBuf.destroy();
      makeStagingBuffers();
      dev.queue.writeBuffer(stagingBuf, 0, preserved);
      paramsView.setUint32(32, stagingStrideWords, true);
      paramsView.setUint32(36, stagingCapacity, true);
    }
    bindGroup = makeBindGroup(planesBuf, stagingBuf);
    gatherBindGroup = makeGatherBindGroup(planesBuf, stagingBuf);
  }

  /** The re-dispatch tile list for one bailed chunk within a
   * wave (§5.2 step 4): ONLY the tiles that actually flagged a
   * bail in the current parse — not the chunk's other tiles.
   * The chunk's non-bailed tiles already stored back their
   * post-slice planes in the initial dispatch and hold their
   * entries in their staging regions; re-dispatching them
   * would reset their regions (discarding those entries) and
   * replay the segments against already-lowered planes, so
   * nothing re-records — the V4.20 bail-and-redo defect (the
   * two-T-slot job lost 16,640 of 22,028 neck-slot endpoint-1
   * entries and left non-canonical empty slots this way).
   * The flagged tiles never stored back, so their planes are
   * pre-slice and the replay re-records correctly. The entries
   * keep their ORIGINAL wave staging positions (§6.2), so the
   * redo's tiles land in their original staging regions. */
  function bailedTilesFor(bailedTiles: Uint32Array, chunkIdx: number): Uint32Array {
    const list: number[] = [];
    for (let k = 0; k < bailedTiles.length; k += 3) {
      if (bailedTiles[k] === chunkIdx) list.push(bailedTiles[k], bailedTiles[k + 1], bailedTiles[k + 2]);
    }
    return new Uint32Array(list);
  }

  /** The wave's tile list: the slice's tiles [startTile,
   * startTile + count) with staging positions remapped to
   * 0..count-1 (the kernel indexes a tile's staging region by
   * its position in the dispatch list — a wave's regions are
   * 0..count-1, not the slice's positions). */
  function remapWaveTiles(tiles: Uint32Array, startTile: number, count: number): Uint32Array {
    const out = new Uint32Array(count * 3);
    for (let k = 0; k < count; k++) {
      out[k * 3] = tiles[(startTile + k) * 3];
      out[k * 3 + 1] = tiles[(startTile + k) * 3 + 1];
      out[k * 3 + 2] = k;
    }
    return out;
  }

  /** Run one wave of a slice's dispatch list (a contiguous run
   * of ≤ waveTileLimit tiles, remapped to staging positions
   * 0..waveTiles-1): dispatch → gather → region-scoped readback
   * → parse → bail-and-redo within the wave (a bailed chunk is
   * upgraded and its tiles re-dispatched on their original wave
   * positions). Returns the wave's entries + bails; the slice's
   * entries are the concatenation of its waves' entries. */
  async function runWave(
    manager: SliceManager,
    waveTiles: Uint32Array,
    window: { min: number; max: number },
  ): Promise<{ entries: PackedDeltaEntries; bails: SliceBail[] }> {
    const bails: SliceBail[] = [];
    // The initial dispatch: the wave's non-empty tiles, then
    // the gather (the `new` heights), then the staging
    // readback — the per-wave host read (§6.2), carrying both
    // the entries and the bail flags.
    const tileCount = waveTiles.length / 3;
    dispatchTilesList(waveTiles, window);
    dispatchGather(tileCount);
    let staging = await readStaging(tileCount);
    let parsed = parseStaging(staging, waveTiles);
    currentStaging = staging;
    currentStagingTiles = tileCount;
    const pending = parsed.bails;
    // Bail-and-redo (§5.2): chunks bail one at a time — each
    // bailed chunk is upgraded and re-dispatched on its own; a
    // chunk that bails again (a later segment needs an even
    // higher tier, or a band split needs another slot) repeats
    // until clean. The redo replays the bailed tiles in the
    // ORIGINAL segment order (no re-sort — the bins are NOT
    // order-independent for T-slot bands: re-sorting the
    // triggering tool first runs the bands before the neck-slot
    // cut, and the top cut then crushes the split pieces into
    // non-canonical empty slots — the V4.20 bail-and-redo
    // defect's second half). Bounded: each round strictly
    // raises the chunk's tier (tiers cap at 8), so the loop
    // terminates. A bail past the sanity limit refuses with
    // the named `sim_intervals_exceeded` error (§3.4) — never
    // a silent truncation. Each redo is followed by a gather
    // + readback (the redo's entries need their `new` values,
    // and the re-read is the next round's bail check); the
    // final parsed entries are the wave's delta log.
    for (const chunkIdx of [...pending.keys()].sort((a, b) => a - b)) {
      let info = pending.get(chunkIdx)!;
      let rounds = 0;
      while (true) {
        if (info.requiredTier > MAX_INTERVALS) {
          throw new SimIntervalsExceededError(chunkIdx, info.requiredTier);
        }
        if (++rounds > MAX_BAIL_ROUNDS) {
          throw new Error(
            `bail-and-redo exceeded ${MAX_BAIL_ROUNDS} rounds on chunk ${chunkIdx} — ` +
              "a chunk bails at most once per tier climbed (V4_SIM_SPEC.md §5.2)",
          );
        }
        bails.push({ chunkIdx, requiredTier: info.requiredTier, moveIndex: info.moveIndex });
        bailCount++;
        // The redo re-dispatches ONLY the tiles that flagged
        // this round (parsed.bailedTiles, filtered to the
        // chunk) — see bailedTilesFor. The chunk's other tiles
        // keep their initial entries and post-slice planes.
        const redoTiles = bailedTilesFor(parsed.bailedTiles, chunkIdx);
        await upgradeChunk(manager, chunkIdx, info.requiredTier as ChunkTier);
        dispatchTilesList(redoTiles, window);
        dispatchGather(tileCount);
        staging = await readStaging(tileCount);
        parsed = parseStaging(staging, waveTiles);
        currentStaging = staging;
        const next = parsed.bails.get(chunkIdx);
        if (!next) break;
        info = next;
      }
    }
    return { entries: parsed.entries, bails };
  }

  const engine: SliceEngine = {
    async runSlice(manager: SliceManager, slice: PrepassSlice): Promise<SliceOutcome> {
      if (disposed) throw new Error("GPU slice engine is disposed");
      const tiles = sliceTiles[slice.index];
      const window = { min: slice.startMove, max: slice.endMove };
      // Wave-split (§6.2): the slice's dispatch set is split
      // into waves of ≤ waveTileLimit tiles (the staging buffer
      // holds one wave's regions). A slice that fits in one wave
      // pays nothing extra; a big slice splits into several.
      // The slice's entries are the concatenation of its waves'
      // entries (the order within a slice is not significant,
      // §6); the bails are the concatenation of the waves'
      // bails.
      const waveParts: PackedDeltaEntries[] = [];
      const bails: SliceBail[] = [];
      const totalTiles = tiles.length / 3;
      for (let base = 0; base < totalTiles; base += waveTileLimit) {
        const count = Math.min(waveTileLimit, totalTiles - base);
        const wave = await runWave(manager, remapWaveTiles(tiles, base, count), window);
        waveParts.push(wave.entries);
        bails.push(...wave.bails);
      }
      const entries = concatPackedEntries(waveParts);
      // changed/entries are real now (Slice 6): the staging
      // entries are the slice's delta log (first write per
      // (column, endpoint), §6.2), and changed counts the
      // distinct columns among them (the same definition the
      // CPU engine uses).
      return {
        sliceIndex: slice.index,
        moves: slice.endMove - slice.startMove,
        changed: countDistinct(entries.cols),
        entries: entries.cols.length,
        deltaEntries: entries,
        bails,
      };
    },
  };

  async function readbackGrid(): Promise<number> {
    if (planesBytes === 0) return 0; // no chunks allocated — the grid is solid stock
    const t0 = performance.now();
    await withMappedPlanes((flat) => {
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
    });
    return performance.now() - t0;
  }

  /** Re-simulate one slice on the GPU into a seek grid (§6.5).
   * The device's planes buffer holds the layout for the FINAL
   * tiers (bail upgrades re-laid it), and the seek grid is at
   * the same final tiers (its tiers array IS the log's tier
   * table) — so the plane offsets agree, and the upload is
   * per-chunk into the device's offsets: the seek grid's chunk
   * planes, or the solid-stock planes for a chunk the seek
   * grid has not allocated (allocateChunk fills solid stock).
   * The dispatch is the slice's tiles over the move window
   * [startMove, endMove) — a sub-range of the slice (the seek's
   * re-simulation is always within one slice); the kernel's
   * resimMin/resimMax guard applies (and tier-checks) only the
   * window's segments. No bail is expected: the chunks are
   * already at their final tier, and every segment's tierReq is
   * ≤ that tier. A bail here throws — the seek grid's tier
   * table disagrees with the device's layout, and silently
   * sweeping at the wrong tier would be a wrong sim. The
   * staging entries the dispatch records are ignored (the seek
   * reads the planes, not the log). */
  async function resimSlice(seekGrid: SimGrid, sliceIndex: number, startMove: number, endMove: number): Promise<void> {
    if (disposed) throw new Error("GPU slice engine is disposed");
    const slice = slices[sliceIndex];
    if (!slice) {
      throw new Error(`resimSlice: no slice ${sliceIndex} (the pre-pass has ${slices.length})`);
    }
    if (!(startMove >= slice.startMove && endMove <= slice.endMove && startMove <= endMove)) {
      throw new Error(
        `resimSlice: move window [${startMove}, ${endMove}) is outside slice ${sliceIndex}'s [${slice.startMove}, ${slice.endMove})`,
      );
    }
    if (seekGrid.nx !== grid.nx || seekGrid.ny !== grid.ny || seekGrid.pitchMm !== grid.pitchMm) {
      throw new Error("resimSlice: the seek grid's dims/pitch differ from the engine's grid");
    }
    // Upload: the slice's chunks' planes into the device's
    // offsets (one writeBuffer per plane — the planes buffer
    // is large, and only the slice's chunks change).
    for (const chunkIdx of slice.dispatchChunks) {
      const deviceOff = layout.offsets[chunkIdx];
      if (deviceOff === 0xffffffff) {
        throw new Error(`resimSlice: chunk ${chunkIdx} is not in the device's planes layout`);
      }
      const tier = seekGrid.tiers[chunkIdx] as ChunkTier;
      let seekChunk = seekGrid.chunks[chunkIdx];
      if (!seekChunk) {
        const cx = chunkIdx % seekGrid.chunksX;
        const cy = Math.floor(chunkIdx / seekGrid.chunksX);
        seekChunk = allocateChunk(seekGrid, cx, cy, tier);
      }
      const nPlanes = tierPlanes(tier);
      if (seekChunk.planes.length !== nPlanes) {
        throw new Error(
          `resimSlice: chunk ${chunkIdx} is tier ${seekChunk.tier} in the seek grid but tier ${tier} in the tier table`,
        );
      }
      for (let p = 0; p < nPlanes; p++) {
        dev.queue.writeBuffer(
          planesBuf,
          (deviceOff + p * CHUNK_COLUMNS) * 4,
          seekChunk.planes[p],
        );
      }
    }
    // Wave-split (§6.2): the slice's tiles are dispatched in
    // waves of ≤ waveTileLimit tiles (the staging buffer holds
    // one wave's regions). The dispatch's staging entries are
    // ignored — but a bail is not: read the staging flags back
    // per wave and refuse when the slice bailed (the tier table
    // disagrees with the device). No gather is needed: the
    // flags sit in the region headers, and the entries' `new`
    // values are never read here.
    const tiles = sliceTiles[sliceIndex];
    const totalTiles = tiles.length / 3;
    for (let base = 0; base < totalTiles; base += waveTileLimit) {
      const count = Math.min(waveTileLimit, totalTiles - base);
      const waveTiles = remapWaveTiles(tiles, base, count);
      dispatchTilesList(waveTiles, { min: startMove, max: endMove });
      const staging = await readStaging(count);
      const bails = parseStagingFlags(staging, waveTiles);
      if (bails.size > 0) {
        const [chunkIdx, info] = [...bails.entries()][0];
        throw new Error(
          `resimSlice: slice ${sliceIndex} bailed on chunk ${chunkIdx} (needs tier ${info.requiredTier}) — ` +
            "the seek grid's tier table disagrees with the device's layout",
        );
      }
    }
    // Read back: the slice's chunks' planes into the seek grid.
    await withMappedPlanes((flat) => {
    for (const chunkIdx of slice.dispatchChunks) {
      const deviceOff = layout.offsets[chunkIdx];
      const tier = seekGrid.tiers[chunkIdx] as ChunkTier;
      let seekChunk = seekGrid.chunks[chunkIdx];
      if (!seekChunk) {
        const cx = chunkIdx % seekGrid.chunksX;
        const cy = Math.floor(chunkIdx / seekGrid.chunksX);
        seekChunk = allocateChunk(seekGrid, cx, cy, tier);
      }
      for (let p = 0; p < tierPlanes(tier); p++) {
        seekChunk.planes[p].set(
          flat.subarray(deviceOff + p * CHUNK_COLUMNS, deviceOff + (p + 1) * CHUNK_COLUMNS),
        );
      }
    }
    });
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    for (const buf of [
      planesBuf, segmentsBuf, chunkMetaBuf, binOffsetsBuf, binIndicesBuf,
      tableOffsetsBuf, tablesBuf, xsOffsetsBuf, xsDataBuf,
      dispatchTilesBuf, paramsBuf,
      stagingBuf, stagingReadBuf,
    ]) {
      buf.destroy();
    }
  }

  return {
    engine,
    dispatches: () => dispatchCount,
    bails: () => bailCount,
    stagingReadBytes: () => stagingReadBytesTotal,
    waveTileLimit,
    readbackGrid,
    resimSlice,
    simBuffers: () => ({
      planes: planesBuf,
      chunkMeta: chunkMetaBuf,
      chunksX: grid.chunksX,
      chunksY: grid.chunksY,
      nx: grid.nx,
      ny: grid.ny,
      pitchMm: grid.pitchMm,
      x0: grid.x0,
      y0: grid.y0,
      topMm: grid.topMm,
    }),
    dispose,
  };
}

/** Simulate a prepared job on the v2 GPU kernel: pre-pass → GPU
 * slice engine → readback. The heights are the pre-pass grid's
 * heights after the readback (unallocated chunks read as solid
 * stock). `onProgress(doneSlices, totalSlices)` is called between
 * slices (the caller yields to the page there). The §9.1 fields
 * (sliceOutcomes, finalTiers, deltaLogBytes, gpuMs, readbackMs)
 * are filled; deltaLogBytes is the real v2 log size (entries ×
 * 16 B) and seekData is the v2 delta log (§6) for the scrubber. */
export async function simulateGpu(
  prep: PreparedSim,
  device?: GPUDevice,
  onProgress?: (done: number, total: number) => void,
  opts: {
    /** Retain the delta log + seekData (default true — the
     * scrubber's source). A heights-only caller passes false:
     * entries are counted per slice and dropped, seekData is
     * omitted from the result, and sliceOutcomes is empty
     * (totals still exact). */
    retainDeltaLog?: boolean;
  } = {},
): Promise<GpuSimResult> {
  const t0 = performance.now();
  const dev = device ?? (await requestGpuDevice());
  const prepass = runPrepass(prep);
  const gpuT0 = performance.now();
  const handle = createGpuSliceEngine(prepass, dev);
  try {
    const manager = createSliceManager(prep, prepass, handle.engine, {
      retainDeltaLog: opts.retainDeltaLog ?? true,
    });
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
      ...(manager.retainDeltaLog
        ? { seekData: buildSeekDataFromManager(prep, prepass, manager) }
        : {}),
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
