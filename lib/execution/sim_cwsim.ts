// execution/sim_cwsim.ts — V4.20 Slice 9 (§15.5): the native
// `.cwsim` interval file.
//
// Intended uses: reload without re-simming (the raycaster
// reads it directly), the validator's input, chunk-by-chunk
// diff, archive/share. The file is written streaming, per
// chunk — the writer never holds the whole file — and read
// back into a SimGrid the raycaster (and the mesh builder)
// consume as if it had just been simulated. None of those
// production paths exists yet (v426firstcaller decision
// record, cwsimcaller §4.1): the validator sims fresh and
// writes delta.bin + snapshots, the raycaster's only callers
// are benches on a fresh grid, stored-sim reload is
// delta.bin, and the sole writer is the slice9 bench export
// — so no job dir holds a .cwsim and there is no production
// reader caller to wire. The trigger and the contract the
// first caller must meet are recorded on readCwsimForJob
// below; a census pin in sim_cwsim.test.ts goes RED when a
// production/bench file first references the reader.
//
// Layout (all integers little-endian):
//   header, 145 bytes:
//     0..4    magic "CWSIM" (5 bytes)
//     5..6    version u16 = 1
//     7..14   toolpaths hash (8 bytes — the tierDigestFor
//             16-hex-digit string, parsed as bytes)
//     15..18  nx u32
//     19..22  ny u32
//     23..26  chunksX u32
//     27..30  chunksY u32
//     31..38  pitchMm f64 — f64, not f32: the grid's geometry
//             must round-trip bit-identically (an f32 pitch of
//             0.1 reads back as 0.10000000149011612, and the
//             raycast from the file would then differ from the
//             grid's by a rounding error, not be identical).
//             A caller comparing its job pitch against this
//             field compares EXACTLY, no tolerance
//             (v426pitcharith, cwsimpitch §4.2, measured): every
//             canonical derivation is bit-identical — choosePitch
//             returns only 0.05 doubled k times, and the decimal
//             literal, BASE_PITCH_MM * (1 << k), and the recorded
//             sim.pitch_mm JSON round-trip land on the same f64.
//             The derivations that differ are not pitch: sheet/nx
//             is the ceil-quantized extent quotient (worst 0.80%
//             off at pitch 0.1 over swept sheets), extent/nx and
//             an inch round-trip sit 1 ulp off, an f32 snapshot
//             pitch (sim_seek headers) 1.49e-8 relative off. So
//             state an expected pitch from its f64 source (prep
//             pitch_mm / recorded sim.pitch_mm), never recompute
//             it from sheet, extent, or an f32 header — exact
//             comparison refuses those loud instead of silently
//             accepting a non-pitch as the resolution.
//     39..46  topMm f64
//     47..54  x0 f64
//     55..62  y0 f64
//     63..66  sliceIndex u32 — the slice count (the sim's
//             slice list length; the final slice is index
//             sliceIndex − 1)
//     67..70  moves u32 — the move count
//     71..106 tier counts, 9 × u32 (tiers 0..8; unallocated
//             chunks count as tier 0, the tierSummaryFromTable
//             convention)
//     107..114 fmap offset u64 (0 = no F-map)
//     115..122 fmap length u64 (the compressed length; 0 = no F-map)
//     123..130 chunk-index offset u64
//     131..134 chunk-index entries u32
//     135..138 sheetXMm f32 — the exact sheet size the grid was
//              ceil-quantized from (0 = not recorded, legacy
//              files only: the writer requires the sheet in its
//              meta, v426sheetwriter). f32, not f64: the
//              reserved tail is 10 bytes, and f32 rounding
//              (≤ ~3e-5 mm on a 600 mm sheet) is still three
//              orders under the pitch window it closes
//              (v426sheetceil, cwsimorigin 4.2)
//     139..142 sheetYMm f32 (0 = not recorded)
//     143..144 reserved (2 bytes, zero)
//   chunk payloads (in chunk-index order, cy-major): one
//   zstd-compressed blob per allocated chunk; unallocated
//   chunks have no payload (the index carries the sentinel).
//   The uncompressed payload is the §3.1 SoA layout:
//     Tier 0: 65536 f32 hi0.
//     Tier 1: 2×65536 f32 lo0, hi0.
//     Tier 2+: u8 interval count per column (65536 bytes,
//       non-empty intervals only) + the flat f32 endpoints in
//       column order (2 per interval, lo then hi, in slot
//       order — slot order is preserved, so the round-trip is
//       bit-identical even for out-of-Z-order slots).
//   chunk index: 13 bytes per entry — u8 tier (0xFF =
//   unallocated), u64 payload offset, u32 payload length
//   (the compressed length).
//   F-map section (optional, one zstd blob): the TieredF
//   layout — for each chunk in index order, if allocated,
//   fPlaneCountForTier(tier) × 65536 f32 (Tier 0 [floor];
//   Tier 1 [floor, ceil]; Tier 2+ floors-then-ceilings);
//   unallocated chunks contribute nothing. The chunk index
//   carries the tiers, so the reader knows how many planes
//   each chunk's F-map holds.
//
// The reader refuses with named errors: cwsim_bad_magic,
// cwsim_version, cwsim_truncated, cwsim_toolpaths_mismatch,
// cwsim_stock_mismatch, cwsim_pitch_mismatch, cwsim_bad_chunk.
// The toolpaths hash is
// checked on open — a file written for one job's toolpaths never
// silently loads against another's. The header origin/top/extent
// are self-describing, so a caller loading against a job also
// passes that job's stock (expectedStock): identical moves on a
// shifted-origin stock pass the hash, and only the caller's stock
// comparison refuses the copy (v426cwsimorigin, seekfresh 4.5).
// The header also records the exact sheet size (f32 tail) —
// required in the writer meta (v426sheetwriter) — so a sub-pitch
// sheet change at the same origin/top refuses too
// (v426sheetceil, cwsimorigin 4.2); legacy files without it keep
// the ceil-window extent check.
//
// Compression is Bun's zstd (Bun.zstdCompressSync /
// Bun.zstdDecompressSync) — the library runs in Bun, like the
// Dawn path.

import { openSync, writeSync, closeSync } from "node:fs";
import {
  CHUNK_COLUMNS, allocateChunk, createSimGrid, tierDepth,
} from "./sim_grid.ts";
import type { ChunkTier, SimGrid } from "./sim_grid.ts";
import { fPlaneCountForTier } from "./sim_verify_kernel.ts";
import type { TieredF } from "./sim_verify_kernel.ts";

export const CWSIM_MAGIC = "CWSIM";
export const CWSIM_VERSION = 1;
export const CWSIM_HEADER_BYTES = 145;
export const CWSIM_UNALLOCATED = 0xff;
export const CWSIM_INDEX_ENTRY_BYTES = 13;
export const CWSIM_MAX_TIER = 8;

export type CwsimErrorCode =
  | "cwsim_bad_magic"
  | "cwsim_version"
  | "cwsim_truncated"
  | "cwsim_toolpaths_mismatch"
  | "cwsim_stock_mismatch"
  | "cwsim_pitch_mismatch"
  | "cwsim_bad_chunk";

/** A named refusal (the reader's error shape — the code is the
 * contract, the message is the detail). */
export class CwsimError extends Error {
  readonly code: CwsimErrorCode;
  constructor(code: CwsimErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = "CwsimError";
    this.code = code;
  }
}

/** The file's metadata as read back (the header, minus the
 * magic/version). */
export type CwsimMetadata = {
  /** 16 hex digits (the tierDigestFor string). */
  toolpathsHash: string;
  /** The slice count (the sim's slice list length). */
  sliceIndex: number;
  /** The move count. */
  moves: number;
  /** The exact sheet size the grid was ceil-quantized from
   * (the writing stock's x_mm / y_mm). The grid itself keeps
   * only nx/ny + pitch, so without this the header extent
   * cannot distinguish sheet sizes inside one pitch window
   * (v426sheetceil). Present only when the file recorded them
   * (the f32 header values); a legacy zero-tail file reads
   * back with both undefined and keeps the reader's
   * ceil-window fallback. Writing requires them — see
   * CwsimWriteMetadata. */
  sheetXMm?: number;
  sheetYMm?: number;
};

/** The metadata a writer must state — CwsimMetadata with the
 * sheet size required (v426sheetwriter, sheetceil 4.1): omitting
 * sheetXMm/sheetYMm is a compile error, and writeCwsim refuses
 * a missing sheet at runtime for untyped callers, so a new file
 * never silently becomes a legacy-window file. The read shape
 * stays optional because legacy files recorded no sheet. */
export type CwsimWriteMetadata = CwsimMetadata & {
  sheetXMm: number;
  sheetYMm: number;
};

/** The job stock a caller expects a `.cwsim` to describe — the
 * StockSpec shape (lib/execution/sim.ts), structural so this
 * module does not import the sim. suggested_thickness_mm is not
 * part of it: purchase metadata, not grid geometry. */
export type CwsimExpectedStock = {
  x_min: number;
  y_min: number;
  x_mm: number;
  y_mm: number;
  top_mm: number;
};

/** Everything a caller loading a `.cwsim` against a job must
 * state — all three fields required, none optional
 * (v426cwsimcaller, cwsimpitch §4.1). pitchMm is the job pitch
 * from its f64 source (prep pitch_mm / grid.pitchMm), not a
 * recomputed quotient: the header pitch is a bit-identical f64
 * copy and compares exactly. */
export type CwsimJobExpectation = {
  toolpathsHash: string;
  stock: CwsimExpectedStock;
  pitchMm: number;
};

/** A sink for the streaming writer: append + seek-back patch
 * (the header's offsets and the index are filled in after the
 * payloads are written). */
export type CwsimSink = {
  write(data: Uint8Array): void;
  patch(offset: number, data: Uint8Array): void;
  tell(): number;
};

/** An in-memory sink (tests + small exports). */
export function createMemoryCwsimSink(): { sink: CwsimSink; bytes: () => Uint8Array } {
  let buf = new Uint8Array(1 << 20);
  let len = 0;
  const grow = (need: number): void => {
    if (need <= buf.length) return;
    let n = buf.length;
    while (n < need) n *= 2;
    const next = new Uint8Array(n);
    next.set(buf.subarray(0, len));
    buf = next;
  };
  return {
    sink: {
      write(data: Uint8Array): void {
        grow(len + data.length);
        buf.set(data, len);
        len += data.length;
      },
      patch(offset: number, data: Uint8Array): void {
        if (offset + data.length > len) {
          throw new Error(`createMemoryCwsimSink: patch at ${offset} past the end (${len})`);
        }
        buf.set(data, offset);
      },
      tell: (): number => len,
    },
    bytes: (): Uint8Array => buf.slice(0, len),
  };
}

/** A node:fs file sink (the bench + real exports). */
export function createFileCwsimSink(path: string): { sink: CwsimSink; close: () => void; bytesWritten: () => number } {
  const fd = openSync(path, "w");
  let pos = 0;
  return {
    sink: {
      write(data: Uint8Array): void {
        let off = 0;
        while (off < data.length) {
          off += writeSync(fd, data, off, data.length - off);
        }
        pos += data.length;
      },
      patch(offset: number, data: Uint8Array): void {
        let off = 0;
        while (off < data.length) {
          off += writeSync(fd, data, off, data.length - off, offset + off);
        }
      },
      tell: (): number => pos,
    },
    close: (): void => {
      closeSync(fd);
    },
    bytesWritten: (): number => pos,
  };
}

// ---------------------------------------------------------------- header

const OFF_VERSION = 5;
const OFF_HASH = 7;
const OFF_NX = 15;
const OFF_NY = 19;
const OFF_CHUNKS_X = 23;
const OFF_CHUNKS_Y = 27;
const OFF_PITCH = 31;
const OFF_TOP = 39;
const OFF_X0 = 47;
const OFF_Y0 = 55;
const OFF_SLICES = 63;
const OFF_MOVES = 67;
const OFF_TIER_COUNTS = 71;
const OFF_FMAP_OFFSET = 107;
const OFF_FMAP_LENGTH = 115;
const OFF_INDEX_OFFSET = 123;
const OFF_INDEX_ENTRIES = 131;
const OFF_SHEET_X = 135;
const OFF_SHEET_Y = 139;

/** Parse a 16-hex-digit toolpaths hash into 8 bytes. */
export function parseToolpathsHash(hash: string): Uint8Array {
  if (!/^[0-9a-f]{16}$/.test(hash)) {
    throw new Error(`parseToolpathsHash: expected 16 hex digits, got ${JSON.stringify(hash)}`);
  }
  const out = new Uint8Array(8);
  for (let i = 0; i < 8; i++) out[i] = Number.parseInt(hash.slice(2 * i, 2 * i + 2), 16);
  return out;
}

function formatToolpathsHash(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------------------------------------------------------------- payloads

/** The uncompressed payload for one allocated chunk (the §3.1
 * SoA layout, compact variable-length for Tier 2+). */
function encodeChunkPayload(grid: SimGrid, cx: number, cy: number): Uint8Array {
  const chunk = grid.chunks[cy * grid.chunksX + cx]!;
  const tier = chunk.tier;
  if (tier === 0) {
    const out = new Uint8Array(CHUNK_COLUMNS * 4);
    new Float32Array(out.buffer).set(chunk.planes[0]);
    return out;
  }
  if (tier === 1) {
    const out = new Uint8Array(2 * CHUNK_COLUMNS * 4);
    const f = new Float32Array(out.buffer);
    f.set(chunk.planes[0], 0);
    f.set(chunk.planes[1], CHUNK_COLUMNS);
    return out;
  }
  // Tier 2+: counts + the flat endpoints (non-empty intervals
  // only, in slot order).
  const counts = new Uint8Array(CHUNK_COLUMNS);
  const endpoints: number[] = [];
  for (let c = 0; c < CHUNK_COLUMNS; c++) {
    let n = 0;
    for (let s = 0; s < chunk.depth; s++) {
      const lo = chunk.planes[2 * s][c];
      const hi = chunk.planes[2 * s + 1][c];
      if (lo < hi) {
        endpoints.push(lo, hi);
        n++;
      }
    }
    counts[c] = n;
  }
  const out = new Uint8Array(CHUNK_COLUMNS + endpoints.length * 4);
  out.set(counts, 0);
  new Float32Array(out.buffer, CHUNK_COLUMNS, endpoints.length).set(endpoints);
  return out;
}

/** Decode a payload into a freshly allocated chunk (the reader
 * — the tier comes from the index). Throws CwsimError
 * (cwsim_bad_chunk) on a length mismatch. */
function decodeChunkPayload(
  grid: SimGrid, cx: number, cy: number, tier: ChunkTier, payload: Uint8Array,
): void {
  const chunk = allocateChunk(grid, cx, cy, tier);
  const topMm = grid.topMm;
  if (tier === 0) {
    if (payload.length !== CHUNK_COLUMNS * 4) {
      throw new CwsimError("cwsim_bad_chunk", `chunk (${cx}, ${cy}) Tier 0 payload is ${payload.length} bytes, expected ${CHUNK_COLUMNS * 4}`);
    }
    chunk.planes[0].set(new Float32Array(payload.buffer, payload.byteOffset, CHUNK_COLUMNS));
    return;
  }
  if (tier === 1) {
    if (payload.length !== 2 * CHUNK_COLUMNS * 4) {
      throw new CwsimError("cwsim_bad_chunk", `chunk (${cx}, ${cy}) Tier 1 payload is ${payload.length} bytes, expected ${2 * CHUNK_COLUMNS * 4}`);
    }
    const f = new Float32Array(payload.buffer, payload.byteOffset, 2 * CHUNK_COLUMNS);
    chunk.planes[0].set(f.subarray(0, CHUNK_COLUMNS));
    chunk.planes[1].set(f.subarray(CHUNK_COLUMNS, 2 * CHUNK_COLUMNS));
    return;
  }
  // Tier 2+: counts + the flat endpoints.
  if (payload.length < CHUNK_COLUMNS) {
    throw new CwsimError("cwsim_bad_chunk", `chunk (${cx}, ${cy}) Tier ${tier} payload is ${payload.length} bytes, shorter than the ${CHUNK_COLUMNS}-byte count table`);
  }
  const counts = payload.subarray(0, CHUNK_COLUMNS);
  let total = 0;
  for (let c = 0; c < CHUNK_COLUMNS; c++) total += counts[c];
  if (payload.length !== CHUNK_COLUMNS + total * 2 * 4) {
    throw new CwsimError("cwsim_bad_chunk", `chunk (${cx}, ${cy}) Tier ${tier} payload is ${payload.length} bytes, expected ${CHUNK_COLUMNS + total * 8} for ${total} intervals`);
  }
  const endpoints = new Float32Array(payload.buffer, payload.byteOffset + CHUNK_COLUMNS, total * 2);
  // Fill the slots in order; the remaining slots stay empty
  // (§3.3: lo topMm, hi 0 — allocateChunk already fills them).
  let ep = 0;
  for (let c = 0; c < CHUNK_COLUMNS; c++) {
    const n = counts[c];
    for (let s = 0; s < n; s++) {
      chunk.planes[2 * s][c] = endpoints[ep++];
      chunk.planes[2 * s + 1][c] = endpoints[ep++];
    }
    void topMm;
  }
}

// ---------------------------------------------------------------- F-map

/** Encode the F-map section (one blob): for each chunk in
 * index order, if allocated, its F planes (Tier 0 [floor];
 * Tier 1 [floor, ceil]; Tier 2+ floors-then-ceilings). */
function encodeFmap(grid: SimGrid, fmap: TieredF): Uint8Array {
  if (fmap.chunksX !== grid.chunksX || fmap.chunksY !== grid.chunksY) {
    throw new Error(`encodeFmap: the F-map is ${fmap.chunksX}×${fmap.chunksY} chunks, the grid is ${grid.chunksX}×${grid.chunksY}`);
  }
  const parts: Float32Array[] = [];
  let floats = 0;
  for (let idx = 0; idx < grid.chunks.length; idx++) {
    const chunk = grid.chunks[idx];
    if (!chunk) continue;
    const planes = fmap.chunks[idx];
    if (!planes) {
      throw new Error(`encodeFmap: chunk ${idx} is allocated but has no F-map planes`);
    }
    const want = fPlaneCountForTier(chunk.tier);
    if (planes.length !== want) {
      throw new Error(`encodeFmap: chunk ${idx} (Tier ${chunk.tier}) has ${planes.length} F planes, expected ${want}`);
    }
    for (const p of planes) {
      if (p.length !== CHUNK_COLUMNS) {
        throw new Error(`encodeFmap: chunk ${idx} F plane has ${p.length} columns, expected ${CHUNK_COLUMNS}`);
      }
      parts.push(p);
      floats += CHUNK_COLUMNS;
    }
  }
  const out = new Uint8Array(floats * 4);
  const f = new Float32Array(out.buffer);
  let off = 0;
  for (const p of parts) {
    f.set(p, off);
    off += CHUNK_COLUMNS;
  }
  return out;
}

/** Decode the F-map blob into a TieredF (the chunk tiers come
 * from the index). */
function decodeFmap(grid: SimGrid, blob: Uint8Array): TieredF {
  const chunks: (Float32Array[] | null)[] = [];
  let off = 0;
  for (let idx = 0; idx < grid.chunks.length; idx++) {
    const chunk = grid.chunks[idx];
    if (!chunk) {
      chunks.push(null);
      continue;
    }
    const want = fPlaneCountForTier(chunk.tier);
    const bytes = want * CHUNK_COLUMNS * 4;
    if (off + bytes > blob.length) {
      throw new CwsimError("cwsim_bad_chunk", `the F-map section is ${blob.length} bytes, but chunk ${idx} (Tier ${chunk.tier}) needs ${bytes} more at offset ${off}`);
    }
    const planes: Float32Array[] = [];
    for (let p = 0; p < want; p++) {
      planes.push(new Float32Array(blob.buffer, blob.byteOffset + off + p * CHUNK_COLUMNS * 4, CHUNK_COLUMNS).slice());
    }
    off += bytes;
    chunks.push(planes);
  }
  if (off !== blob.length) {
    throw new CwsimError("cwsim_bad_chunk", `the F-map section is ${blob.length} bytes, but the chunks consume ${off}`);
  }
  return { chunksX: grid.chunksX, chunksY: grid.chunksY, chunks };
}

// ---------------------------------------------------------------- writer

/** Write the grid as a `.cwsim` file, streaming per chunk. The
 * F-map is optional (null = no F-map section — the bench's
 * container export has none, because it is not a verified sim).
 * The sheet size is not optional (CwsimWriteMetadata): a missing
 * or out-of-window sheet refuses before any byte reaches the
 * sink. Returns the bytes written + the chunk/payload counts. */
export function writeCwsim(
  grid: SimGrid, meta: CwsimWriteMetadata, fmap: TieredF | null, sink: CwsimSink,
): { bytes: number; chunks: number; payloadBytes: number; indexBytes: number } {
  const hash = parseToolpathsHash(meta.toolpathsHash);
  // The recorded sheet size must be the size this grid was
  // ceil-quantized from — a sheet outside the extent's pitch
  // window would make the file refuse its own job on read, and
  // a missing sheet (untyped caller) would silently produce a
  // legacy-window file (v426sheetwriter).
  const sheetOk = (size: number | undefined, extent: number): boolean =>
    size !== undefined && Number.isFinite(size) && size > 0
    && extent - size >= -1e-6 && extent - size < grid.pitchMm - 1e-9;
  if (!sheetOk(meta.sheetXMm, grid.nx * grid.pitchMm)
    || !sheetOk(meta.sheetYMm, grid.ny * grid.pitchMm)) {
    throw new Error(
      `writeCwsim: sheet ${meta.sheetXMm}x${meta.sheetYMm} is not the size this grid `
      + `(${grid.nx}x${grid.ny} @ ${grid.pitchMm}) was ceil-quantized from — `
      + `sheetXMm/sheetYMm are required, inside the extent pitch window`,
    );
  }
  // 1. The header placeholder.
  sink.write(new Uint8Array(CWSIM_HEADER_BYTES));
  // 2. The chunk payloads (in index order, cy-major).
  type IndexEntry = { tier: number; offset: number; length: number };
  const entries: IndexEntry[] = [];
  const tierCounts = new Array<number>(9).fill(0);
  let payloadBytes = 0;
  for (let cy = 0; cy < grid.chunksY; cy++) {
    for (let cx = 0; cx < grid.chunksX; cx++) {
      const idx = cy * grid.chunksX + cx;
      const chunk = grid.chunks[idx];
      if (!chunk) {
        tierCounts[0]++;
        entries.push({ tier: CWSIM_UNALLOCATED, offset: 0, length: 0 });
        continue;
      }
      tierCounts[chunk.tier]++;
      const raw = encodeChunkPayload(grid, cx, cy);
      const compressed = Bun.zstdCompressSync(raw);
      const offset = sink.tell();
      sink.write(compressed);
      payloadBytes += compressed.length;
      entries.push({ tier: chunk.tier, offset, length: compressed.length });
    }
  }
  // 3. The chunk index.
  const indexOffset = sink.tell();
  const index = new Uint8Array(entries.length * CWSIM_INDEX_ENTRY_BYTES);
  const iview = new DataView(index.buffer);
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const o = i * CWSIM_INDEX_ENTRY_BYTES;
    index[o] = e.tier;
    iview.setBigUint64(o + 1, BigInt(e.offset), true);
    iview.setUint32(o + 9, e.length, true);
  }
  sink.write(index);
  // 4. The F-map section (one zstd blob).
  let fmapOffset = 0;
  let fmapLength = 0;
  if (fmap) {
    const raw = encodeFmap(grid, fmap);
    const compressed = Bun.zstdCompressSync(raw);
    fmapOffset = sink.tell();
    fmapLength = compressed.length;
    sink.write(compressed);
  }
  // 5. Patch the header.
  const header = new Uint8Array(CWSIM_HEADER_BYTES);
  const hview = new DataView(header.buffer);
  header.set(new TextEncoder().encode(CWSIM_MAGIC), 0);
  hview.setUint16(OFF_VERSION, CWSIM_VERSION, true);
  header.set(hash, OFF_HASH);
  hview.setUint32(OFF_NX, grid.nx, true);
  hview.setUint32(OFF_NY, grid.ny, true);
  hview.setUint32(OFF_CHUNKS_X, grid.chunksX, true);
  hview.setUint32(OFF_CHUNKS_Y, grid.chunksY, true);
  hview.setFloat64(OFF_PITCH, grid.pitchMm, true);
  hview.setFloat64(OFF_TOP, grid.topMm, true);
  hview.setFloat64(OFF_X0, grid.x0, true);
  hview.setFloat64(OFF_Y0, grid.y0, true);
  hview.setUint32(OFF_SLICES, meta.sliceIndex, true);
  hview.setUint32(OFF_MOVES, meta.moves, true);
  for (let t = 0; t < 9; t++) hview.setUint32(OFF_TIER_COUNTS + 4 * t, tierCounts[t], true);
  hview.setBigUint64(OFF_FMAP_OFFSET, BigInt(fmapOffset), true);
  hview.setBigUint64(OFF_FMAP_LENGTH, BigInt(fmapLength), true);
  hview.setBigUint64(OFF_INDEX_OFFSET, BigInt(indexOffset), true);
  hview.setUint32(OFF_INDEX_ENTRIES, entries.length, true);
  hview.setFloat32(OFF_SHEET_X, meta.sheetXMm, true);
  hview.setFloat32(OFF_SHEET_Y, meta.sheetYMm, true);
  sink.patch(0, header);
  return {
    bytes: sink.tell(),
    chunks: entries.length,
    payloadBytes,
    indexBytes: index.length,
  };
}

// ---------------------------------------------------------------- reader

export type CwsimRead = {
  grid: SimGrid;
  meta: CwsimMetadata;
  /** The F-map, when the file carries one (null otherwise). */
  fmap: TieredF | null;
};

/** Read a `.cwsim` file back into a SimGrid (the raycaster
 * reads it directly — no re-sim). When `expectedToolpathsHash`
 * is given, the file's hash must match it or the read refuses
 * (cwsim_toolpaths_mismatch). When `expectedStock` is given —
 * the caller loading against a job, passing its stock — the
 * recorded origin/top must equal it and the recorded extent
 * must be its ceil-quantization, or the read refuses
 * (cwsim_stock_mismatch) before any chunk is decoded; when the
 * header records the exact sheet size it must equal the job's
 * within f32 rounding, else the extent ceil-window check stands.
 * Omitting
 * either expectation is the self-describing archive read: the
 * file loads with its recorded hash/stock, unchecked. */
export function readCwsim(
  bytes: Uint8Array, expectedToolpathsHash?: string, expectedStock?: CwsimExpectedStock,
): CwsimRead {
  if (bytes.length < CWSIM_HEADER_BYTES) {
    throw new CwsimError("cwsim_truncated", `the file is ${bytes.length} bytes, shorter than the ${CWSIM_HEADER_BYTES}-byte header`);
  }
  const magic = new TextDecoder().decode(bytes.subarray(0, 5));
  if (magic !== CWSIM_MAGIC) {
    throw new CwsimError("cwsim_bad_magic", `expected ${JSON.stringify(CWSIM_MAGIC)}, got ${JSON.stringify(magic)}`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint16(OFF_VERSION, true);
  if (version !== CWSIM_VERSION) {
    throw new CwsimError("cwsim_version", `version ${version} is not ${CWSIM_VERSION} — the reader refuses unknown versions`);
  }
  const hash = formatToolpathsHash(bytes.subarray(OFF_HASH, OFF_HASH + 8));
  if (expectedToolpathsHash !== undefined && hash !== expectedToolpathsHash.toLowerCase()) {
    throw new CwsimError("cwsim_toolpaths_mismatch", `the file's toolpaths hash ${hash} does not match the expected ${expectedToolpathsHash}`);
  }
  const nx = view.getUint32(OFF_NX, true);
  const ny = view.getUint32(OFF_NY, true);
  const chunksX = view.getUint32(OFF_CHUNKS_X, true);
  const chunksY = view.getUint32(OFF_CHUNKS_Y, true);
  const pitchMm = view.getFloat64(OFF_PITCH, true);
  const topMm = view.getFloat64(OFF_TOP, true);
  const x0 = view.getFloat64(OFF_X0, true);
  const y0 = view.getFloat64(OFF_Y0, true);
  const sliceIndex = view.getUint32(OFF_SLICES, true);
  const moves = view.getUint32(OFF_MOVES, true);
  const fmapOffset = Number(view.getBigUint64(OFF_FMAP_OFFSET, true));
  const fmapLength = Number(view.getBigUint64(OFF_FMAP_LENGTH, true));
  const indexOffset = Number(view.getBigUint64(OFF_INDEX_OFFSET, true));
  const indexEntries = view.getUint32(OFF_INDEX_ENTRIES, true);
  // The recorded exact sheet size (f32 header tail); both zero
  // is a legacy file that recorded none.
  const recordedSheetX = view.getFloat32(OFF_SHEET_X, true);
  const recordedSheetY = view.getFloat32(OFF_SHEET_Y, true);
  const sheetRecorded = Number.isFinite(recordedSheetX) && recordedSheetX > 0
    && Number.isFinite(recordedSheetY) && recordedSheetY > 0;
  const sheetAbsent = recordedSheetX === 0 && recordedSheetY === 0;
  if (expectedStock !== undefined) {
    // Origin/top are exact f64 copies of the writing stock
    // (createSimGrid), so they compare exactly — no f32 tolerance
    // is owed. Sheet size: when the header records it (f32), it
    // must equal the job's within f32 rounding — a sub-pitch
    // sheet change inside the extent's ceil window refuses
    // (v426sheetceil). A legacy file records none, and there the
    // extent nx*pitchMm is the ceil-quantization (choosePitch),
    // in [size, size+pitch) for a legit file; a size inside that
    // window is the same stock as far as that header can state.
    // A malformed recorded pair (one side zero/NaN/negative)
    // cannot verify the sheet, so it refuses too.
    const extentX = nx * pitchMm;
    const extentY = ny * pitchMm;
    const extentOk = (extent: number, size: number): boolean =>
      size > 0 && pitchMm > 0
      && extent - size >= -1e-6 && extent - size < pitchMm - 1e-9;
    const sheetOk = (extent: number, size: number, recorded: number): boolean => {
      if (sheetAbsent) return extentOk(extent, size);
      if (!sheetRecorded || !(size > 0) || !(pitchMm > 0)) return false;
      // The recorded size must itself sit in the extent window
      // (f32 slack) and equal the job's within f32 rounding
      // (half-ulp is size*2^-24; 2^-22 leaves margin, still
      // ~1e-4 mm on a 600 mm sheet, far under one pitch).
      const slack = Math.max(1e-6, recorded * 2 ** -22);
      return extent - recorded >= -slack && extent - recorded < pitchMm + slack
        && Math.abs(recorded - size) <= Math.max(1e-6, size * 2 ** -22);
    };
    if (
      x0 !== expectedStock.x_min || y0 !== expectedStock.y_min
      || topMm !== expectedStock.top_mm
      || !sheetOk(extentX, expectedStock.x_mm, recordedSheetX)
      || !sheetOk(extentY, expectedStock.y_mm, recordedSheetY)
    ) {
      throw new CwsimError(
        "cwsim_stock_mismatch",
        `the file's stock (origin ${x0},${y0}, extent ${extentX}x${extentY}, `
        + `sheet ${sheetRecorded ? `${recordedSheetX}x${recordedSheetY}` : "not recorded"}, top ${topMm}) `
        + `does not match the job stock (origin ${expectedStock.x_min},${expectedStock.y_min}, `
        + `sheet ${expectedStock.x_mm}x${expectedStock.y_mm}, top ${expectedStock.top_mm})`,
      );
    }
  }
  if (indexEntries !== chunksX * chunksY) {
    throw new CwsimError("cwsim_bad_chunk", `the index has ${indexEntries} entries for a ${chunksX}×${chunksY} grid (${chunksX * chunksY})`);
  }
  if (indexOffset + indexEntries * CWSIM_INDEX_ENTRY_BYTES > bytes.length) {
    throw new CwsimError("cwsim_truncated", `the chunk index at ${indexOffset} runs past the end (${bytes.length} bytes)`);
  }
  if (fmapLength > 0 && fmapOffset + fmapLength > bytes.length) {
    throw new CwsimError("cwsim_truncated", `the F-map section at ${fmapOffset} runs past the end (${bytes.length} bytes)`);
  }
  const grid = createSimGrid(
    { x_min: x0, y_min: y0, x_mm: nx * pitchMm, y_mm: ny * pitchMm, top_mm: topMm, suggested_thickness_mm: null },
    pitchMm, nx, ny,
  );
  // The chunk payloads.
  for (let idx = 0; idx < indexEntries; idx++) {
    const o = indexOffset + idx * CWSIM_INDEX_ENTRY_BYTES;
    const tier = bytes[o];
    const offset = Number(view.getBigUint64(o + 1, true));
    const length = view.getUint32(o + 9, true);
    if (tier === CWSIM_UNALLOCATED) {
      if (length !== 0) {
        throw new CwsimError("cwsim_bad_chunk", `chunk ${idx} is unallocated but carries a ${length}-byte payload`);
      }
      continue;
    }
    if (tier > CWSIM_MAX_TIER) {
      throw new CwsimError("cwsim_bad_chunk", `chunk ${idx} has tier ${tier}, over the limit of ${CWSIM_MAX_TIER}`);
    }
    if (offset + length > bytes.length) {
      throw new CwsimError("cwsim_truncated", `chunk ${idx}'s payload at ${offset} runs past the end (${bytes.length} bytes)`);
    }
    let payload: Uint8Array;
    try {
      payload = Bun.zstdDecompressSync(bytes.subarray(offset, offset + length));
    } catch (err) {
      throw new CwsimError("cwsim_bad_chunk", `chunk ${idx}'s payload does not decompress: ${err instanceof Error ? err.message : String(err)}`);
    }
    const cx = idx % chunksX;
    const cy = (idx / chunksX) | 0;
    decodeChunkPayload(grid, cx, cy, tier as ChunkTier, payload);
  }
  // The F-map section.
  let fmap: TieredF | null = null;
  if (fmapLength > 0) {
    let blob: Uint8Array;
    try {
      blob = Bun.zstdDecompressSync(bytes.subarray(fmapOffset, fmapOffset + fmapLength));
    } catch (err) {
      throw new CwsimError("cwsim_bad_chunk", `the F-map section does not decompress: ${err instanceof Error ? err.message : String(err)}`);
    }
    fmap = decodeFmap(grid, blob);
  }
  void tierDepth;
  return {
    grid,
    meta: {
      toolpathsHash: hash, sliceIndex, moves,
      ...(sheetRecorded ? { sheetXMm: recordedSheetX, sheetYMm: recordedSheetY } : {}),
    },
    fmap,
  };
}

/** Read a `.cwsim` against a job — the entry point the first
 * production caller (raycaster/validator) must use. Unlike
 * readCwsim, whose expectations are optional because it is the
 * self-describing archive read, every expectation here is
 * required by type: omitting the hash, the stock, or the pitch
 * is a compile error, and an untyped caller omitting one gets
 * a TypeError rather than a silent archive read. A file for
 * other toolpaths, a shifted-origin stock, or a different
 * resolution refuses loud (cwsim_toolpaths_mismatch /
 * cwsim_stock_mismatch / cwsim_pitch_mismatch) before any chunk
 * is decoded. The pitch comparison is exact f64, like
 * origin/top: the header pitch is a bit-identical copy of the
 * writing grid's pitchMm, so no tolerance is owed.
 *
 * Decision record (v426firstcaller, cwsimcaller §4.1): no
 * production caller exists yet, by adjudication, not
 * oversight — the validator sims fresh in-run (writing
 * delta.bin + snapshots, never a .cwsim), the raycaster runs
 * bench-only on fresh grids, and stored-sim reload is
 * delta.bin, so no path legitimately needs a stored .cwsim
 * today and none was invented. Trigger: the first path that
 * loads a stored .cwsim against a job (production
 * raycast/render reload, validator-from-archive, view load,
 * archive import) reads through here, stating all three
 * expectations from their exact sources — toolpathsHash =
 * tierDigestFor(prep) (the 16-hex header digest, not the sim
 * section's toolpaths_sha256), stock = prep.stock, pitchMm =
 * prep.pitch.pitch_mm (f64 source, never sheet/nx or an f32
 * header) — and lands the production writer + job-dir
 * contract (file location, write/invalidate/cleanup, F-map
 * presence) in the same slice; a reader alone has nothing to
 * read. Never readCwsim with partial expectations against a
 * job. If that caller cannot state all three, re-adjudicate
 * then; do not widen CwsimJobExpectation silently. */
export function readCwsimForJob(bytes: Uint8Array, expected: CwsimJobExpectation): CwsimRead {
  if (
    !expected
    || typeof expected.toolpathsHash !== "string"
    || !expected.stock || typeof expected.stock !== "object"
    || typeof expected.pitchMm !== "number"
  ) {
    throw new TypeError(
      "readCwsimForJob: expected { toolpathsHash, stock, pitchMm } — "
      + "all three are required for a job read (readCwsim is the archive read)",
    );
  }
  // Pitch refusal pre-decode, gated on a readable header whose
  // hash already matches so a truncated / bad-magic / bad-version
  // / wrong-toolpaths file keeps its canonical refusal from
  // readCwsim below.
  if (bytes.length >= CWSIM_HEADER_BYTES) {
    const magic = new TextDecoder().decode(bytes.subarray(0, 5));
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const hash = formatToolpathsHash(bytes.subarray(OFF_HASH, OFF_HASH + 8));
    if (
      magic === CWSIM_MAGIC
      && view.getUint16(OFF_VERSION, true) === CWSIM_VERSION
      && hash === expected.toolpathsHash.toLowerCase()
    ) {
      const pitchMm = view.getFloat64(OFF_PITCH, true);
      // A non-finite or non-positive expectation can never be a
      // job pitch, so it refuses rather than matching a corrupt
      // header value.
      if (!(expected.pitchMm > 0) || !Number.isFinite(expected.pitchMm) || pitchMm !== expected.pitchMm) {
        throw new CwsimError(
          "cwsim_pitch_mismatch",
          `the file's pitch ${pitchMm} mm does not match the expected pitch ${expected.pitchMm} mm`,
        );
      }
    }
  }
  return readCwsim(bytes, expected.toolpathsHash, expected.stock);
}
