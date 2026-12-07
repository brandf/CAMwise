// execution/sim_verify_kernel.ts — the §7 verifier kernel (V4.20 Slice 7).
//
// The verifier checks a FINISHED sim against the job WITHOUT
// re-running the whole sweep. It reads the sim's own records —
// the v2 delta log (slices, checkpoints, tier table, tier
// digest), the per-chunk tier table, and the grid itself — plus
// the tiered F-map the host builds (§7.1). Two halves:
//
//   1. INTEGRITY (host, no GPU — verifySimIntegrity): the sim's
//      records must agree with each other and with the job.
//      The tier digest must match the job's (a log built for
//      different toolpaths is stale); the tier table must match
//      the grid's tiers and plane counts; the checkpoints must
//      sit on slice boundaries; the delta log must REPLAY onto
//      the initial stock to exactly the grid (each entry's `old`
//      must chain to the running value, and the final grid must
//      equal the replay — a flipped height anywhere, in the grid
//      or in the log, breaks the replay); the claimed backend
//      must be the backend that actually produced the sim.
//      Any failure is a NAMED error (verify_*), never a silent
//      pass — a sim whose records disagree with themselves is
//      not checkable, and the verifier says so instead of
//      trusting it.
//   2. GEOMETRY (GPU — the compare + probe kernels, §7.2): the
//      tiered F-map compare, one workgroup per tile (the sweep's
//      tile mapping, §4.2), one thread per column; plus a separate
//      tiny probe dispatch (§7.2). The result is one small struct
//      + two bounded lists, read back with ONE mapAsync (§7.2).
//      The verdict logic (the JSON output, the per-layer results,
//      exit codes) stays on the host, reading the kernel's small
//      result — unchanged in shape from §1.4.
//
// The §7.3 check rules, as implemented (a spec-reading — see the
// report for the amendment candidates):
//   - Every slot's hi is bounded below by the floor of the cut
//     above it: hi_s >= floor[s] - tol. This is the §1.4
//     no-gouge direction, generalised per slot: a cut from above
//     that goes too deep lowers hi below the intended floor,
//     wherever in the interval stack it happens. (The spec's
//     "topmost interval" rule is the s = topmost case.)
//   - Every slot's lo is bounded above by the ceiling of the cut
//     below it: lo_s <= ceil[s] + tol. This is the Tier 1 bottom
//     rule, generalised per slot: a cut from below that goes too
//     deep raises lo above the intended ceiling.
//   - Slots above the bottom pin their lo to the ceiling from
//     below as well: lo_s >= ceil[s] - tol (the roof pin — the
//     band below reached its full height). The bottom slot is
//     one-sided (§1.4): a too-shallow bottom cut is the probes'
//     job, not a gouge. The roof pin subsumes §7.3's middle rule
//     (lo >= F_lo - tol, where F_lo is the band floor — the band
//     top is the stronger bound).
//   - NOT implemented as a global check: §7.3's middle-rule
//     second half (hi <= F_hi + tol). A global upper bound on hi
//     false-positives on unreachable material (a pocket corner
//     the tool cannot reach sits above its floor by design, and
//     §1.4's one-sided check allows it) and on channel-end
//     tapers; missed cuts are the probes' job. Recorded as a
//     spec-amendment candidate (see the Slice 7 report).
//
// The F layout (an extension of §7.3, recorded as a candidate):
// one floor AND one ceiling per interval slot — Tier 0: [floor];
// Tier 1: [floor, ceil]; Tier 2+: [floor_0..floor_{d-1},
// ceil_0..ceil_{d-1}] (d = the chunk's depth). The ceiling planes
// are what the roof/ceiling checks read; §7.3's "one floor per
// interval slot" does not name them, but the Tier 1 layout
// already has the (floor, ceil) shape and the roof check needs
// ceil[s]. The exact rasterization for Tier 2+ (which features
// constrain which slots) is V4.12's work (§7.3) — this module
// takes the tiered F as an input (TieredF), it does not build it
// from layers; the Slice 7 tests build it from the job's moves.
//
// The empty-slot rule (the kernel checks every slot
// unconditionally): the F builder marks slots that should be
// empty with floor = 0, ceil = topMm, so an empty slot
// (lo = topMm, hi = 0, §3.3) passes trivially — and an empty
// slot that SHOULD hold material fails the hi check (hi = 0 <
// floor - tol), because its floor is the real floor. The
// distinction lives in the F, not in the kernel.
//
// The verifier uploads the grid's planes (a future optimisation
// reuses the sweep engine's buffers per §8.1 — the grid stays on
// the GPU across dispatches; Slice 7 uploads from the host grid,
// which is correct and ~10 ms on the container).
//
// The `sim` section (§7.4): buildSimSection builds the job.json
// `sim` section with the `backend` + `tiers` fields — the backend
// actually used, and the per-chunk tier table's summary. Written
// on PASS only, as today; a failed verification writes nothing.

import { GPU_MAX_DISPATCH } from "./sim_gpu.ts";
import type { PreparedSim } from "./sim.ts";
import {
  CHUNK_COLUMNS, createSimGrid, gridEndpointValue,
  tierDepth, tierPlanes, tierSummary,
} from "./sim_grid.ts";
import type { ChunkTier, SimGrid } from "./sim_grid.ts";
import {
  applySliceForward, checkpointIndex, gridsEqual, tierDigestFor,
  tierSummaryFromTable,
} from "./sim_seek.ts";
import type { SeekData } from "./sim_seek.ts";

/** The backend label recorded in the job (`sim.backend`, §7.4):
 * the §7.4 enum ("browser-webgpu" | "dawn" | "lavapipe" |
 * "swiftshader") plus "cpu" — the CPU oracle's provenance when
 * the log was built by the CPU sweep (the verifier's
 * simVerifyEnvelope path). The §7.4 enum lists the runtime GPU
 * backends; a CPU-built log records "cpu" so the provenance is
 * honest rather than a lie. */
export type VerifyBackendLabel =
  | "browser-webgpu"
  | "dawn"
  | "lavapipe"
  | "swiftshader"
  | "cpu";

/** Named verification failures. `sim_mismatch` is the geometry
 * failure (the §1.4 verdict — the simmed stock does not match
 * the intended geometry); the `verify_*` codes are integrity
 * failures (the sim's own records disagree — the sim is not
 * checkable, and the verifier refuses to trust it). */
export type VerifyErrorCode =
  | "verify_tampered_height"
  | "verify_tier_mismatch"
  | "verify_backend_mismatch"
  | "verify_digest_mismatch"
  | "verify_checkpoint_mismatch"
  | "sim_mismatch";

/** Mismatch-list bound (§7.2: K = 1,000 — the verifier's
 * message needs the worst few, not all of them). */
export const VERIFY_MISMATCH_LIMIT = 1000;
/** Probe-failure list bound (the same idea, smaller — probes
 * number in the hundreds). */
export const VERIFY_PROBE_MISMATCH_LIMIT = 100;

/** Mismatch kinds (the `kind` word of a mismatch-list entry). */
export const VERIFY_MISMATCH_HI_FLOOR = 0; // hi below its floor (no-gouge from above)
export const VERIFY_MISMATCH_LO_CEIL = 1; // lo above its ceiling (too-deep cut from below)
export const VERIFY_MISMATCH_LO_ROOF = 2; // lo below its ceiling (roof pin, slots above the bottom)

/** One entry of the bounded mismatch list (§7.2): the violating
 * column, the simmed value, and the F value it violated. */
export type VerifyMismatch = {
  col: number;
  sim: number;
  f: number;
  kind: number;
};

/** One probe failure (§7.2): the probe's column, the bound it
 * was checked against, and the simmed value. */
export type VerifyProbeFailure = {
  col: number;
  expected: number;
  actual: number;
};

/** One probe (§7.2, §7.3): a column, the interval slot it reads,
 * and the bound. kind "top" fails when the slot's hi is above
 * bound + tol (material that should have been removed but was
 * not); kind "bottom" fails when the slot's lo is below bound -
 * tol (the bottom cut did not reach its ceiling). */
export type VerifyProbe = {
  col: number;
  slot: number;
  kind: "top" | "bottom";
  bound: number;
};

/** The tiered F-map (§7.1, §7.3): per chunk, the F planes in
 * chunk-index order, or null for unallocated chunks (they read
 * as solid stock by the §3.2 rule, and F reads as stock top
 * there — the compare is trivially satisfied, so they are never
 * dispatched). Plane layout per tier: Tier 0: [floor]; Tier 1:
 * [floor, ceil]; Tier 2+: [floor_0..floor_{d-1},
 * ceil_0..ceil_{d-1}] (d = the chunk's depth). floor[s] is the
 * intended floor of the cut above slot s (for the topmost slot,
 * the column's top floor); ceil[s] is the intended ceiling of
 * the cut below slot s (for slot 0, the bottom ceiling — topMm
 * when no bottom-side cut touches the column). */
export type TieredF = {
  chunksX: number;
  chunksY: number;
  chunks: (Float32Array[] | null)[];
};

/** F planes per chunk at a tier (the kernel's plane count). */
export function fPlaneCountForTier(tier: number): number {
  if (tier === 0) return 1;
  return 2 * tierDepth(tier as ChunkTier);
}

/** Build the tiered F from grid-wide maps. `topFloor` is the
 * top floor per column (stock top where uncut); `bottomCeil`
 * is the bottom ceiling per column (topMm where no bottom-side
 * cut touches the column). Tier 2+ chunks take their per-slot
 * floors/ceilings from `tier2` (grid-wide maps per slot, keyed
 * by chunk index) — REQUIRED for every Tier 2+ chunk: the
 * general rasterization is V4.12's work (§7.3), and a Tier 2+
 * chunk without slot maps has no defined per-slot bounds, so
 * the builder throws rather than silently checking the top
 * floor only. Slots that should be empty at a column carry
 * floor = 0, ceil = topMm in the maps (the empty-slot rule —
 * see the module header). */
export function buildTieredF(
  grid: SimGrid,
  topFloor: Float32Array,
  bottomCeil: Float32Array,
  tier2?: Map<number, { floors: Float32Array[]; ceils: Float32Array[] }>,
): TieredF {
  const n = grid.nx * grid.ny;
  if (topFloor.length !== n || bottomCeil.length !== n) {
    throw new Error(
      `buildTieredF: topFloor (${topFloor.length}) / bottomCeil (${bottomCeil.length}) ` +
        `do not match the grid (${n} columns)`,
    );
  }
  const chunks: (Float32Array[] | null)[] = [];
  for (let idx = 0; idx < grid.chunks.length; idx++) {
    const chunk = grid.chunks[idx];
    if (!chunk) {
      chunks.push(null);
      continue;
    }
    const tier = chunk.tier;
    const cx = idx % grid.chunksX;
    const cy = (idx / grid.chunksX) | 0;
    const planes: Float32Array[] = [];
    if (tier === 0) {
      const floor = new Float32Array(CHUNK_COLUMNS);
      for (let lj = 0; lj < 256; lj++) {
        const j = cy * 256 + lj;
        if (j >= grid.ny) break;
        for (let li = 0; li < 256; li++) {
          const i = cx * 256 + li;
          if (i >= grid.nx) break;
          floor[lj * 256 + li] = topFloor[j * grid.nx + i];
        }
      }
      planes.push(floor);
    } else if (tier === 1) {
      const floor = new Float32Array(CHUNK_COLUMNS);
      const ceil = new Float32Array(CHUNK_COLUMNS);
      for (let lj = 0; lj < 256; lj++) {
        const j = cy * 256 + lj;
        if (j >= grid.ny) break;
        for (let li = 0; li < 256; li++) {
          const i = cx * 256 + li;
          if (i >= grid.nx) break;
          const g = j * grid.nx + i;
          const lc = lj * 256 + li;
          floor[lc] = topFloor[g];
          ceil[lc] = bottomCeil[g];
        }
      }
      planes.push(floor, ceil);
    } else {
      const maps = tier2?.get(idx);
      if (!maps) {
        throw new Error(
          `buildTieredF: chunk ${idx} is Tier ${tier} but no per-slot F maps were supplied ` +
            "(the Tier 2+ rasterization is V4.12's work — §7.3)",
        );
      }
      const depth = tierDepth(tier);
      if (maps.floors.length !== depth || maps.ceils.length !== depth) {
        throw new Error(
          `buildTieredF: chunk ${idx} (Tier ${tier}, depth ${depth}) has ` +
            `${maps.floors.length} floor maps / ${maps.ceils.length} ceiling maps`,
        );
      }
      for (let s = 0; s < depth; s++) {
        if (maps.floors[s].length !== n || maps.ceils[s].length !== n) {
          throw new Error(
            `buildTieredF: chunk ${idx} slot ${s} maps do not match the grid (${n} columns)`,
          );
        }
      }
      for (let s = 0; s < depth; s++) {
        const floor = new Float32Array(CHUNK_COLUMNS);
        const ceil = new Float32Array(CHUNK_COLUMNS);
        for (let lj = 0; lj < 256; lj++) {
          const j = cy * 256 + lj;
          if (j >= grid.ny) break;
          for (let li = 0; li < 256; li++) {
            const i = cx * 256 + li;
            if (i >= grid.nx) break;
            const g = j * grid.nx + i;
            const lc = lj * 256 + li;
            floor[lc] = maps.floors[s][g];
            ceil[lc] = maps.ceils[s][g];
          }
        }
        planes.push(floor, ceil);
      }
      // The planes are [floor_0..floor_{d-1}, ceil_0..ceil_{d-1}]:
      // the loop above pushed (floor, ceil) pairs per slot, so
      // reorder into floors-first.
      const ordered: Float32Array[] = [];
      for (let s = 0; s < depth; s++) ordered.push(planes[2 * s]);
      for (let s = 0; s < depth; s++) ordered.push(planes[2 * s + 1]);
      chunks.push(ordered);
      continue;
    }
    chunks.push(planes);
  }
  return { chunksX: grid.chunksX, chunksY: grid.chunksY, chunks };
}

/** The §7.4 `sim` section for job.json: the §1.4 shape plus the
 * `backend` actually used and the per-chunk tier table's summary
 * (`tiers`). Built from the prepared sim + the v2 delta log +
 * the backend label. `toolpathsSha256` is the B17 fingerprint of
 * the toolpaths this sim verified (sha256 of the toolpaths
 * identity bytes); recorded when the caller passes it — the
 * caller (simVerifyEnvelope) computes it from the job's
 * toolpaths. The caller writes it on PASS only, as today; a
 * failed verification writes nothing. */
export function buildSimSection(
  prep: PreparedSim,
  seekData: SeekData,
  backend: VerifyBackendLabel,
  toolpathsSha256?: string | null,
): Record<string, unknown> {
  return {
    stock: {
      x_min: prep.stock.x_min,
      y_min: prep.stock.y_min,
      x_mm: prep.stock.x_mm,
      y_mm: prep.stock.y_mm,
      top_mm: prep.stock.top_mm,
      suggested_thickness_mm: prep.stock.suggested_thickness_mm,
    },
    pitch_mm: prep.pitch.pitch_mm,
    pitch_coarse: prep.pitch.coarse,
    coarse_reason: prep.pitch.coarse_reason,
    checkpoints: checkpointIndex(seekData),
    backend,
    tiers: tierSummaryFromTable(seekData.tierTable),
    // B17 verified-gate: the fingerprint of the toolpaths this
    // sim verified. Absent when the caller passes none (a
    // pre-gate caller) — never a placeholder value.
    ...(typeof toolpathsSha256 === "string" && toolpathsSha256 !== ""
      ? { toolpaths_sha256: toolpathsSha256 }
      : {}),
  };
}

// ---------------------------------------------------------------- WGSL
//
// One module, two entry points: `compare` (the §7.2 F-map
// compare — one workgroup per tile, one thread per column) and
// `probes` (the separate tiny probe dispatch, one thread per
// probe). The output buffer holds one small struct (5 words) +
// the bounded mismatch list (K entries × 4 words) + the bounded
// probe-failure list (Kp entries × 3 words), read back with one
// mapAsync per verify (§7.2).

export const VERIFY_SHADER_WGSL = /* wgsl */ `
struct Params {
  nx: u32,
  ny: u32,
  pitch: f32,
  x0: f32,
  y0: f32,
  topMm: f32,
  chunksX: u32,
  tol: f32,
  tileBase: u32,
  mismatchLimit: u32,
  probeCount: u32,
  probeMismatchLimit: u32,
};

@group(0) @binding(0) var<storage, read> planes: array<f32>;
@group(0) @binding(1) var<storage, read> chunkMeta: array<vec2<u32>>;
@group(0) @binding(2) var<storage, read> fPlanes: array<f32>;
@group(0) @binding(3) var<storage, read> fMeta: array<vec2<u32>>;
@group(0) @binding(4) var<storage, read> dispatchTiles: array<u32>;
@group(0) @binding(5) var<uniform> params: Params;
@group(0) @binding(6) var<storage, read_write> outWords: array<atomic<u32>>;
@group(0) @binding(7) var<storage, read> probeList: array<u32>;

// Out words: [0] gougeCount (distinct violating columns),
// [1] worstGougeBits (bitcast f32, non-negative — atomicMax on
// the bits is a max on the floats), [2] mismatchCount (entries
// written, <= K), [3] probeFailures, [4] probeMismatchCount
// (entries written, <= Kp), [5..7] reserved. The mismatch list
// starts at word 8 (K entries x 4 words: col, sim bits, f bits,
// kind); the probe list starts at word 8 + 4*K (Kp entries x 3
// words: col, expected bits, actual bits).

fn recordMismatch(col: u32, sim: f32, f: f32, kind: u32) {
  let idx = atomicAdd(&outWords[2], 1u);
  if (idx < params.mismatchLimit) {
    let base = 8u + idx * 4u;
    atomicStore(&outWords[base], col);
    atomicStore(&outWords[base + 1u], bitcast<u32>(sim));
    atomicStore(&outWords[base + 2u], bitcast<u32>(f));
    atomicStore(&outWords[base + 3u], kind);
  }
}

var<workgroup> red: array<f32, 256>;

@compute @workgroup_size(256)
fn compare(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_id) li: vec3<u32>) {
  let t = li.x;
  let tileIdx = params.tileBase + wg.x;
  let chunkIdx = dispatchTiles[tileIdx * 2u];
  let tileInChunk = dispatchTiles[tileIdx * 2u + 1u];
  let cmeta = chunkMeta[chunkIdx];
  let tier = cmeta.x;
  let planeOff = cmeta.y;
  let fOff = fMeta[chunkIdx].y;
  let ti = t & 15u;
  let tj = t >> 4u;
  let tileRow = tileInChunk / 16u;
  let tileCol = tileInChunk % 16u;
  let iLocal = tileCol * 16u + ti;
  let jLocal = tileRow * 16u + tj;
  let ci = (chunkIdx % params.chunksX) * 256u + iLocal;
  let cj = (chunkIdx / params.chunksX) * 256u + jLocal;
  var worst: f32 = 0.0;
  var violations: u32 = 0u;
  if (ci < params.nx && cj < params.ny) {
    let col = cj * params.nx + ci;
    let lc = jLocal * 256u + iLocal;
    let depth = select(tier, 1u, tier == 0u);
    for (var s: u32 = 0u; s < depth; s = s + 1u) {
      var lo: f32;
      var hi: f32;
      if (tier == 0u) {
        lo = 0.0;
        hi = planes[planeOff + lc];
      } else {
        lo = planes[planeOff + (2u * s) * 65536u + lc];
        hi = planes[planeOff + (2u * s + 1u) * 65536u + lc];
      }
      let floor = fPlanes[fOff + s * 65536u + lc];
      var ceil: f32 = params.topMm;
      if (tier > 0u) {
        ceil = fPlanes[fOff + (depth + s) * 65536u + lc];
      }
      // kind 0: hi below its floor (no-gouge from above).
      if (hi < floor - params.tol) {
        let g = floor - hi;
        if (g > worst) { worst = g; }
        recordMismatch(col, hi, floor, 0u);
        violations = violations + 1u;
      }
      // kind 1: lo above its ceiling (too-deep cut from below).
      if (lo > ceil + params.tol) {
        let g = lo - ceil;
        if (g > worst) { worst = g; }
        recordMismatch(col, lo, ceil, 1u);
        violations = violations + 1u;
      }
      // kind 2: lo below its ceiling (roof pin, slots above the
      // bottom — the band below reached its full height). The
      // bottom slot is one-sided (§1.4): a too-shallow bottom
      // cut is the probes' job, not a gouge.
      if (s > 0u && lo < ceil - params.tol) {
        let g = ceil - lo;
        if (g > worst) { worst = g; }
        recordMismatch(col, lo, ceil, 2u);
        violations = violations + 1u;
      }
    }
    if (violations > 0u) {
      atomicAdd(&outWords[0], 1u);
    }
  }
  // Workgroup reduction (§7.2): shared memory first, one
  // atomicMax per workgroup at most.
  red[t] = worst;
  workgroupBarrier();
  for (var stride: u32 = 128u; stride > 0u; stride = stride >> 1u) {
    if (t < stride) {
      let other = red[t + stride];
      if (other > red[t]) { red[t] = other; }
    }
    workgroupBarrier();
  }
  if (t == 0u && red[0] > 0.0) {
    atomicMax(&outWords[1], bitcast<u32>(red[0]));
  }
}

@compute @workgroup_size(256)
fn probes(@builtin(global_invocation_id) gid: vec3<u32>) {
  let p = gid.x;
  if (p >= params.probeCount) { return; }
  let col = probeList[p * 4u];
  let slot = probeList[p * 4u + 1u];
  let kind = probeList[p * 4u + 2u];
  let bound = bitcast<f32>(probeList[p * 4u + 3u]);
  let i = col % params.nx;
  let j = col / params.nx;
  let cx = i / 256u;
  let cy = j / 256u;
  let chunkIdx = cy * params.chunksX + cx;
  let cmeta = chunkMeta[chunkIdx];
  let tier = cmeta.x;
  let planeOff = cmeta.y;
  let lc = (j % 256u) * 256u + (i % 256u);
  let isTop = kind == 0u;
  var value: f32;
  if (planeOff == 0xffffffffu) {
    // Unallocated chunk — solid stock (top = topMm, bottom lo = 0).
    value = select(0.0, params.topMm, isTop);
  } else if (tier == 0u) {
    value = select(0.0, planes[planeOff + lc], isTop);
  } else {
    let depth = tier;
    if (slot >= depth) {
      // Past-depth slot: the empty convention (lo topMm, hi 0).
      value = select(params.topMm, 0.0, isTop);
    } else {
      let lo = planes[planeOff + (2u * slot) * 65536u + lc];
      let hi = planes[planeOff + (2u * slot + 1u) * 65536u + lc];
      value = select(lo, hi, isTop);
    }
  }
  var fail = false;
  if (isTop) {
    fail = value > bound + params.tol;
  } else {
    fail = value < bound - params.tol;
  }
  if (fail) {
    atomicAdd(&outWords[3], 1u);
    let idx = atomicAdd(&outWords[4], 1u);
    if (idx < params.probeMismatchLimit) {
      let base = 8u + params.mismatchLimit * 4u + idx * 3u;
      atomicStore(&outWords[base], col);
      atomicStore(&outWords[base + 1u], bitcast<u32>(bound));
      atomicStore(&outWords[base + 2u], bitcast<u32>(value));
    }
  }
}
`;

/** Out-buffer words: 8 header words + the mismatch list (K x 4)
 * + the probe list (Kp x 3). */
export function verifyOutWords(): number {
  return 8 + VERIFY_MISMATCH_LIMIT * 4 + VERIFY_PROBE_MISMATCH_LIMIT * 3;
}

// ---------------------------------------------------------------- integrity
//
// The host-only half: the sim's records must agree with each
// other and with the job. No re-sweep — the checks read the
// delta log, the tier table, the checkpoints, and the grid.

export type IntegrityResult =
  | { ok: true }
  | { ok: false; error: VerifyErrorCode; message: string };

function integrityFail(error: VerifyErrorCode, message: string): IntegrityResult {
  return { ok: false, error, message };
}

/** The integrity half of the verifier (no GPU, no re-sweep):
 * the claimed backend must be the backend that produced the
 * sim; the tier digest must match the job; the tier table must
 * match the grid's tiers and plane counts; the checkpoints must
 * sit on slice boundaries; and the delta log must replay onto
 * the initial stock to exactly the grid (the old-chain + the
 * final comparison — a flipped height anywhere, in the grid or
 * in the log, breaks it). Returns null-ish `{ ok: true }` when
 * every check passes. */
export function verifySimIntegrity(
  grid: SimGrid,
  seekData: SeekData,
  prep: PreparedSim,
  backend: VerifyBackendLabel,
  actualBackend: VerifyBackendLabel,
): IntegrityResult {
  // 1. Backend: the claimed backend is the one that ran the sim.
  if (backend !== actualBackend) {
    return integrityFail(
      "verify_backend_mismatch",
      `verify_backend_mismatch: the sim claims backend ${JSON.stringify(backend)} ` +
        `but it was produced on ${JSON.stringify(actualBackend)} — the sim section does not describe this sim`,
    );
  }
  // 2. Digest: the log was built for this job's toolpaths.
  const digest = tierDigestFor(prep);
  if (seekData.tierDigest !== digest) {
    return integrityFail(
      "verify_digest_mismatch",
      `verify_digest_mismatch: the delta log's tier digest ${seekData.tierDigest} ` +
        `does not match the job's ${digest} — the log was built for different toolpaths`,
    );
  }
  // 3. Tier table: the log's per-chunk tiers must match the
  // grid's tiers, plane counts, and depths; unallocated chunks
  // are tier 0.
  if (seekData.tierTable.length !== grid.tiers.length) {
    return integrityFail(
      "verify_tier_mismatch",
      `verify_tier_mismatch: the delta log's tier table has ${seekData.tierTable.length} entries ` +
        `for a ${grid.tiers.length}-chunk grid`,
    );
  }
  for (let idx = 0; idx < grid.chunks.length; idx++) {
    const tableTier = seekData.tierTable[idx];
    if (tableTier > 8) {
      return integrityFail(
        "verify_tier_mismatch",
        `verify_tier_mismatch: the delta log's tier table gives chunk ${idx} tier ${tableTier} (max 8)`,
      );
    }
    if (tableTier !== grid.tiers[idx]) {
      return integrityFail(
        "verify_tier_mismatch",
        `verify_tier_mismatch: chunk ${idx} is tier ${grid.tiers[idx]} in the grid ` +
          `but tier ${tableTier} in the delta log's tier table`,
      );
    }
    const chunk = grid.chunks[idx];
    if (!chunk) {
      if (tableTier !== 0) {
        return integrityFail(
          "verify_tier_mismatch",
          `verify_tier_mismatch: chunk ${idx} is unallocated in the grid ` +
            `but tier ${tableTier} in the tier table`,
        );
      }
      continue;
    }
    if (chunk.tier !== tableTier) {
      return integrityFail(
        "verify_tier_mismatch",
        `verify_tier_mismatch: chunk ${idx} stores tier ${chunk.tier} ` +
          `but the tier table says ${tableTier}`,
      );
    }
    if (chunk.planes.length !== tierPlanes(chunk.tier) || chunk.depth !== tierDepth(chunk.tier)) {
      return integrityFail(
        "verify_tier_mismatch",
        `verify_tier_mismatch: chunk ${idx} (tier ${chunk.tier}) stores ` +
          `${chunk.planes.length} planes / depth ${chunk.depth} — expected ` +
          `${tierPlanes(chunk.tier)} planes / depth ${tierDepth(chunk.tier)}`,
      );
    }
  }
  // 4. Checkpoints: the list starts at move 0 / slice -1, ends
  // at the final move, is strictly increasing, and every
  // checkpoint sits on a slice boundary (its slice is the slice
  // ending at that move).
  const cps = seekData.checkpoints;
  if (!cps.length || cps[0].move !== 0 || cps[0].slice !== -1) {
    return integrityFail(
      "verify_checkpoint_mismatch",
      "verify_checkpoint_mismatch: the checkpoint list does not start at move 0 / slice -1 (the initial stock)",
    );
  }
  if (cps[cps.length - 1].move !== seekData.moves) {
    return integrityFail(
      "verify_checkpoint_mismatch",
      `verify_checkpoint_mismatch: the last checkpoint is at move ${cps[cps.length - 1].move}, ` +
        `but the log covers ${seekData.moves} moves`,
    );
  }
  const endMoveToSlice = new Map<number, number>();
  for (let i = 0; i < seekData.slices.length; i++) {
    endMoveToSlice.set(seekData.slices[i].endMove, i);
  }
  for (let i = 1; i < cps.length; i++) {
    if (cps[i].move <= cps[i - 1].move) {
      return integrityFail(
        "verify_checkpoint_mismatch",
        `verify_checkpoint_mismatch: checkpoint ${i} is at move ${cps[i].move}, ` +
          `not after checkpoint ${i - 1} at move ${cps[i - 1].move}`,
      );
    }
    if (endMoveToSlice.get(cps[i].move) !== cps[i].slice) {
      return integrityFail(
        "verify_checkpoint_mismatch",
        `verify_checkpoint_mismatch: checkpoint ${i} at move ${cps[i].move} names slice ${cps[i].slice}, ` +
          `but the slice ending at that move is ${endMoveToSlice.get(cps[i].move) ?? "none"}`,
      );
    }
  }
  // 5. Log replay: the slices, applied in order from the initial
  // stock, must reproduce the grid exactly. Each entry's `old`
  // must chain to the running value before its slice (a flipped
  // `old` breaks the chain); the final grid must equal the
  // replay (a flipped height in the grid, or a flipped `new` in
  // the log, breaks the comparison). Same-run values are
  // bit-identical (the log's `new` IS the sim's post-slice
  // value, from the gather kernel or the host grid) — an exact
  // comparison, not a band: a ULP difference means the records
  // disagree, which is itself the failure.
  if (
    seekData.nx !== grid.nx || seekData.ny !== grid.ny ||
    Math.abs(seekData.pitchMm - grid.pitchMm) > 1e-9 ||
    Math.abs(seekData.topMm - grid.topMm) > 1e-9
  ) {
    return integrityFail(
      "verify_tampered_height",
      `verify_tampered_height: the delta log's grid (${seekData.nx}x${seekData.ny} @ ${seekData.pitchMm} mm, top ${seekData.topMm}) ` +
        `does not match the sim grid (${grid.nx}x${grid.ny} @ ${grid.pitchMm} mm, top ${grid.topMm})`,
    );
  }
  try {
    const replay = createSimGrid(prep.stock, seekData.pitchMm, seekData.nx, seekData.ny);
    replay.tiers.set(seekData.tierTable);
    for (let si = 0; si < seekData.slices.length; si++) {
      const slice = seekData.slices[si];
      const e = slice.entries;
      for (let k = 0; k < e.cols.length; k++) {
        const cur = gridEndpointValue(replay, e.cols[k], e.endpoints[k]);
        if (cur !== e.olds[k]) {
          return integrityFail(
            "verify_tampered_height",
            `verify_tampered_height: slice ${si} entry (col ${e.cols[k]}, endpoint ${e.endpoints[k]}) ` +
              `records old ${e.olds[k]} but the replayed value before the slice is ${cur} — ` +
              "the log's old-values do not chain (a flipped height in the log)",
          );
        }
      }
      applySliceForward(replay, slice);
    }
    if (!gridsEqual(replay, grid)) {
      // Find the first differing endpoint for the message (the
      // comparison above is exact — a single column is enough
      // to name the failure; the full list is the geometry
      // check's job, not the integrity check's). Columns are
      // row-major (col = j * nx + i); the local column inside a
      // chunk is (j % 256) * 256 + (i % 256).
      for (let idx = 0; idx < grid.chunks.length; idx++) {
        const a = replay.chunks[idx];
        const b = grid.chunks[idx];
        if (!a && !b) continue;
        const maxEp = Math.max(
          a ? Math.max(2, a.planes.length) : 2,
          b ? Math.max(2, b.planes.length) : 2,
        );
        const cx = idx % grid.chunksX;
        const cy = (idx / grid.chunksX) | 0;
        for (let e = 0; e < maxEp; e++) {
          for (let lc = 0; lc < CHUNK_COLUMNS; lc++) {
            const i = cx * 256 + (lc % 256);
            const j = cy * 256 + ((lc / 256) | 0);
            if (i >= grid.nx || j >= grid.ny) continue;
            const col = j * grid.nx + i;
            const va = gridEndpointValue(replay, col, e);
            const vb = gridEndpointValue(grid, col, e);
            if (va !== vb) {
              return integrityFail(
                "verify_tampered_height",
                `verify_tampered_height: the grid disagrees with its own delta log at ` +
                  `chunk ${idx} column ${lc} endpoint ${e} (log replays to ${va}, grid holds ${vb}) — ` +
                  "a flipped height in the grid or in the log's new-values",
              );
            }
          }
        }
      }
      return integrityFail(
        "verify_tampered_height",
        "verify_tampered_height: the grid disagrees with its own delta log (replay mismatch, no single column isolated)",
      );
    }
  } catch (e) {
    const err = e as Error;
    return integrityFail(
      "verify_tampered_height",
      `verify_tampered_height: the delta log does not replay — ${err?.message ?? String(e)}`,
    );
  }
  return { ok: true };
}

// ---------------------------------------------------------------- GPU verify

export type VerifyResult = {
  ok: boolean;
  error: VerifyErrorCode | null;
  message: string;
  /** The backend that actually produced the sim (§7.4). */
  backend: VerifyBackendLabel;
  /** The per-chunk tier table's summary (§7.4). */
  tiers: Record<string, number>;
  /** Distinct columns with at least one violated slot-check. */
  gougeColumns: number;
  worstGougeMm: number;
  probeFailures: number;
  mismatches: VerifyMismatch[];
  probeMismatches: VerifyProbeFailure[];
  verifyMs: number;
};

export type VerifySimInput = {
  grid: SimGrid;
  seekData: SeekData;
  prep: PreparedSim;
  /** The backend claimed for the sim (the job's `sim.backend`). */
  backend: VerifyBackendLabel;
  /** The backend that actually produced the sim (the engine's label). */
  actualBackend: VerifyBackendLabel;
  /** The tiered F-map, host-built (§7.1). */
  f: TieredF;
  /** The probes, host-built (§7.2, §7.3). */
  probes: VerifyProbe[];
  /** The device for the compare + probe kernels (caller-owned). */
  device: GPUDevice;
};

/** Flatten a grid's planes into the chunk-major layout the
 * kernels read: one Float32Array (chunk-index order, plane-major
 * within a chunk) + the chunkMeta (tier, plane offset) with
 * 0xffffffff for unallocated chunks. */
function flattenGridPlanes(grid: SimGrid): { planes: Float32Array; meta: Uint32Array } {
  const offsets = new Uint32Array(grid.chunks.length).fill(0xffffffff);
  const meta = new Uint32Array(grid.chunks.length * 2);
  let floats = 0;
  for (let c = 0; c < grid.chunks.length; c++) {
    const chunk = grid.chunks[c];
    if (!chunk) continue;
    offsets[c] = floats;
    meta[c * 2] = chunk.tier;
    meta[c * 2 + 1] = floats;
    floats += chunk.planes.length * CHUNK_COLUMNS;
  }
  const planes = new Float32Array(floats);
  for (let c = 0; c < grid.chunks.length; c++) {
    const chunk = grid.chunks[c];
    if (!chunk) continue;
    const off = offsets[c];
    for (let p = 0; p < chunk.planes.length; p++) {
      planes.set(chunk.planes[p], off + p * CHUNK_COLUMNS);
    }
  }
  return { planes, meta };
}

/** Flatten a TieredF the same way: the F planes chunk-major +
 * the fMeta (plane count, offset), 0xffffffff for unallocated
 * chunks. */
function flattenTieredF(grid: SimGrid, f: TieredF): { fPlanes: Float32Array; fMeta: Uint32Array } {
  if (f.chunks.length !== grid.chunks.length || f.chunksX !== grid.chunksX || f.chunksY !== grid.chunksY) {
    throw new Error(
      `flattenTieredF: the F-map covers ${f.chunksX}x${f.chunksY} chunks (${f.chunks.length} entries) ` +
        `but the grid is ${grid.chunksX}x${grid.chunksY} (${grid.chunks.length} chunks)`,
    );
  }
  const offsets = new Uint32Array(grid.chunks.length).fill(0xffffffff);
  const fMeta = new Uint32Array(grid.chunks.length * 2);
  let floats = 0;
  for (let c = 0; c < grid.chunks.length; c++) {
    const planes = f.chunks[c];
    if (!planes) continue;
    const expect = fPlaneCountForTier(grid.tiers[c]);
    if (planes.length !== expect) {
      throw new Error(
        `flattenTieredF: chunk ${c} (tier ${grid.tiers[c]}) has ${planes.length} F planes, expected ${expect}`,
      );
    }
    offsets[c] = floats;
    fMeta[c * 2] = planes.length;
    fMeta[c * 2 + 1] = floats;
    floats += planes.length * CHUNK_COLUMNS;
  }
  const fPlanes = new Float32Array(floats);
  for (let c = 0; c < grid.chunks.length; c++) {
    const planes = f.chunks[c];
    if (!planes) continue;
    const off = offsets[c];
    for (let p = 0; p < planes.length; p++) {
      fPlanes.set(planes[p], off + p * CHUNK_COLUMNS);
    }
  }
  return { fPlanes, fMeta };
}

/** Verify a finished sim (§7): the integrity checks first (a
 * sim whose records disagree is not checkable — the verifier
 * refuses with the named integrity error, before dispatching
 * anything), then the GPU compare + probe kernels. The grid +
 * log must come from the SAME run (the verifier reads the sim's
 * own records — it does not re-sweep the toolpath). The device
 * is caller-owned and is not destroyed. */
export async function verifySim(input: VerifySimInput): Promise<VerifyResult> {
  const t0 = performance.now();
  const { grid, seekData, prep, backend, actualBackend, f, probes, device } = input;
  const tiers = tierSummary(grid);
  const fail = (
    error: VerifyErrorCode, message: string, extra: Partial<VerifyResult> = {},
  ): VerifyResult => ({
    ok: false, error, message, backend: actualBackend, tiers,
    gougeColumns: 0, worstGougeMm: 0, probeFailures: 0,
    mismatches: [], probeMismatches: [], verifyMs: performance.now() - t0,
    ...extra,
  });

  // Integrity first — no kernel dispatch on a sim whose records
  // disagree (the geometry result would be meaningless).
  const integrity = verifySimIntegrity(grid, seekData, prep, backend, actualBackend);
  if (!integrity.ok) {
    return fail(integrity.error, integrity.message);
  }
  if (grid.nx !== prep.grid.nx || grid.ny !== prep.grid.ny) {
    return fail(
      "verify_tampered_height",
      `verify_tampered_height: the sim grid (${grid.nx}x${grid.ny}) does not match the job's grid (${prep.grid.nx}x${prep.grid.ny})`,
    );
  }
  for (let k = 0; k < probes.length; k++) {
    const p = probes[k];
    if (!(p.col >= 0 && p.col < grid.nx * grid.ny)) {
      throw new Error(`verifySim: probe ${k} names column ${p.col} outside the ${grid.nx * grid.ny}-column grid`);
    }
    if (!(p.slot >= 0 && p.slot <= 8)) {
      throw new Error(`verifySim: probe ${k} names slot ${p.slot} (max 8)`);
    }
  }
  const tol = grid.pitchMm + 0.05;

  // The shader compiles once per verify (before any buffer is
  // allocated, so a compile failure leaks nothing). A shader
  // that fails to compile must be an internal error, never a
  // silent pass: a broken module leaves the out buffer zeroed,
  // which reads as "0 gouge columns, 0 probe failures" — the
  // exact shape of a pass. (Caught in testing: `meta` is a
  // reserved WGSL keyword, and the first version of this module
  // failed to compile while the test still passed.)
  const dev = device;
  const module = dev.createShaderModule({ code: VERIFY_SHADER_WGSL });
  const compInfo = await module.getCompilationInfo();
  const compErrors = compInfo.messages.filter((m) => m.type === "error");
  if (compErrors.length) {
    throw new Error(
      `verifySim: the verifier shader failed to compile:\n` +
        compErrors.map((m) => `  line ${m.lineNum}: ${m.message}`).join("\n"),
    );
  }

  // Upload: the grid's planes + the tiered F planes + the tile
  // list (every tile of every allocated chunk — §7.2) + the
  // probes. The device limit check mirrors the v2 engine's: a
  // full Tier 2 sheet's planes can exceed the guaranteed 128 MB
  // minimum, and the failure must name the buffer, not surface
  // as a cryptic pipeline error.
  const { planes, meta: chunkMeta } = flattenGridPlanes(grid);
  const { fPlanes, fMeta } = flattenTieredF(grid, f);
  const maxStorage = device.limits.maxStorageBufferBindingSize;
  for (const [name, bytes] of [
    ["planes", planes.byteLength],
    ["F planes", fPlanes.byteLength],
  ] as const) {
    if (bytes > maxStorage) {
      throw new Error(
        `${name} buffer is ${bytes} B — over the device's max storage buffer ` +
          `${maxStorage} B (a full Tier 2 sheet at the 25M column cap is 200 MB ` +
          "vs the 128 MB guaranteed minimum; the pitch cap keeps Tier 0 at 100 MB)",
      );
    }
  }
  const tileList: number[] = [];
  for (let c = 0; c < grid.chunks.length; c++) {
    if (!grid.chunks[c]) continue;
    for (let t = 0; t < 256; t++) tileList.push(c, t);
  }
  const dispatchTiles = new Uint32Array(tileList);
  const probeData = new Uint32Array(Math.max(4, probes.length * 4));
  const probeView = new DataView(probeData.buffer);
  for (let k = 0; k < probes.length; k++) {
    probeData[k * 4] = probes[k].col;
    probeData[k * 4 + 1] = probes[k].slot;
    probeData[k * 4 + 2] = probes[k].kind === "top" ? 0 : 1;
    probeView.setFloat32((k * 4 + 3) * 4, probes[k].bound, true);
  }

  const outWords = verifyOutWords();
  const outBytes = outWords * 4;
  const planesBuf = dev.createBuffer({
    size: Math.max(4, planes.byteLength),
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  dev.queue.writeBuffer(planesBuf, 0, planes);
  const chunkMetaBuf = dev.createBuffer({
    size: chunkMeta.byteLength,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  dev.queue.writeBuffer(chunkMetaBuf, 0, chunkMeta);
  const fPlanesBuf = dev.createBuffer({
    size: Math.max(4, fPlanes.byteLength),
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  dev.queue.writeBuffer(fPlanesBuf, 0, fPlanes);
  const fMetaBuf = dev.createBuffer({
    size: fMeta.byteLength,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  dev.queue.writeBuffer(fMetaBuf, 0, fMeta);
  const dispatchTilesBuf = dev.createBuffer({
    size: Math.max(4, dispatchTiles.byteLength),
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  dev.queue.writeBuffer(dispatchTilesBuf, 0, dispatchTiles);
  const probeBuf = dev.createBuffer({
    size: Math.max(4, probeData.byteLength),
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  dev.queue.writeBuffer(probeBuf, 0, probeData);
  const paramsBuf = dev.createBuffer({
    size: 48,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const paramsView = new DataView(new ArrayBuffer(48));
  paramsView.setUint32(0, grid.nx, true);
  paramsView.setUint32(4, grid.ny, true);
  paramsView.setFloat32(8, grid.pitchMm, true);
  paramsView.setFloat32(12, grid.x0, true);
  paramsView.setFloat32(16, grid.y0, true);
  paramsView.setFloat32(20, grid.topMm, true);
  paramsView.setUint32(24, grid.chunksX, true);
  paramsView.setFloat32(28, tol, true);
  paramsView.setUint32(36, VERIFY_MISMATCH_LIMIT, true);
  paramsView.setUint32(40, probes.length, true);
  paramsView.setUint32(44, VERIFY_PROBE_MISMATCH_LIMIT, true);
  const outBuf = dev.createBuffer({
    size: outBytes,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
  });
  dev.queue.writeBuffer(outBuf, 0, new Uint32Array(outWords));
  const readBuf = dev.createBuffer({
    size: outBytes,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });

  const comparePipeline = dev.createComputePipeline({
    layout: "auto",
    compute: { module, entryPoint: "compare" },
  });
  const probePipeline = dev.createComputePipeline({
    layout: "auto",
    compute: { module, entryPoint: "probes" },
  });
  const compareBindGroup = dev.createBindGroup({
    layout: comparePipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: planesBuf } },
      { binding: 1, resource: { buffer: chunkMetaBuf } },
      { binding: 2, resource: { buffer: fPlanesBuf } },
      { binding: 3, resource: { buffer: fMetaBuf } },
      { binding: 4, resource: { buffer: dispatchTilesBuf } },
      { binding: 5, resource: { buffer: paramsBuf } },
      { binding: 6, resource: { buffer: outBuf } },
    ],
  });
  const probeBindGroup = dev.createBindGroup({
    layout: probePipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: planesBuf } },
      { binding: 1, resource: { buffer: chunkMetaBuf } },
      { binding: 5, resource: { buffer: paramsBuf } },
      { binding: 6, resource: { buffer: outBuf } },
      { binding: 7, resource: { buffer: probeBuf } },
    ],
  });

  try {
    // The compare dispatch, chunked at GPU_MAX_DISPATCH (§5.2's
    // pattern — one dispatchWorkgroups call per 65,535
    // workgroups, tileBase advancing per chunk).
    const totalTiles = dispatchTiles.length / 2;
    for (let base = 0; base < totalTiles; base += GPU_MAX_DISPATCH) {
      paramsView.setUint32(32, base, true);
      dev.queue.writeBuffer(paramsBuf, 0, paramsView.buffer);
      const count = Math.min(GPU_MAX_DISPATCH, totalTiles - base);
      const encoder = dev.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(comparePipeline);
      pass.setBindGroup(0, compareBindGroup);
      pass.dispatchWorkgroups(count);
      pass.end();
      dev.queue.submit([encoder.finish()]);
    }
    // The probe dispatch (one thread per probe, §7.2).
    if (probes.length > 0) {
      paramsView.setUint32(32, 0, true);
      dev.queue.writeBuffer(paramsBuf, 0, paramsView.buffer);
      const encoder = dev.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(probePipeline);
      pass.setBindGroup(0, probeBindGroup);
      pass.dispatchWorkgroups(Math.ceil(probes.length / 256));
      pass.end();
      dev.queue.submit([encoder.finish()]);
    }
    // One mapAsync per verify (§7.2): the struct + both lists.
    const encoder = dev.createCommandEncoder();
    encoder.copyBufferToBuffer(outBuf, 0, readBuf, 0, outBytes);
    dev.queue.submit([encoder.finish()]);
    await readBuf.mapAsync(GPUMapMode.READ);
    const words = new Uint32Array(readBuf.getMappedRange().slice(0));
    readBuf.unmap();
    const dv = new DataView(words.buffer);
    const gougeColumns = words[0];
    const worstGougeMm = dv.getFloat32(1 * 4, true);
    const mismatchCount = Math.min(words[2], VERIFY_MISMATCH_LIMIT);
    const probeFailures = words[3];
    const probeMismatchCount = Math.min(words[4], VERIFY_PROBE_MISMATCH_LIMIT);
    const mismatches: VerifyMismatch[] = [];
    for (let k = 0; k < mismatchCount; k++) {
      const base = 8 + k * 4;
      mismatches.push({
        col: words[base],
        sim: dv.getFloat32((base + 1) * 4, true),
        f: dv.getFloat32((base + 2) * 4, true),
        kind: words[base + 3],
      });
    }
    const probeMismatches: VerifyProbeFailure[] = [];
    const probeBase = 8 + VERIFY_MISMATCH_LIMIT * 4;
    for (let k = 0; k < probeMismatchCount; k++) {
      const base = probeBase + k * 3;
      probeMismatches.push({
        col: words[base],
        expected: dv.getFloat32((base + 1) * 4, true),
        actual: dv.getFloat32((base + 2) * 4, true),
      });
    }
    const verifyMs = performance.now() - t0;
    const ok = gougeColumns === 0 && probeFailures === 0;
    return {
      ok,
      error: ok ? null : "sim_mismatch",
      message: ok
        ? `simmed stock matches the intended geometry (${probes.length} probes, 0 failed; ` +
          `0 gouge columns; backend ${actualBackend}; tiers ${JSON.stringify(tiers)})`
        : [
            ...(gougeColumns
              ? [`global: ${gougeColumns} columns below intended floor (worst ${worstGougeMm.toFixed(3)} mm)`]
              : []),
            ...(probeFailures ? [`probes: ${probeFailures}/${probes.length} failed`] : []),
          ].join("; "),
      backend: actualBackend,
      tiers,
      gougeColumns,
      worstGougeMm,
      probeFailures,
      mismatches,
      probeMismatches,
      verifyMs,
    };
  } finally {
    for (const buf of [
      planesBuf, chunkMetaBuf, fPlanesBuf, fMetaBuf, dispatchTilesBuf,
      probeBuf, paramsBuf, outBuf, readBuf,
    ]) {
      buf.destroy();
    }
  }
}
