// execution/sim_cwsim.test.ts — V4.20 Slice 9 (§15.5): the
// `.cwsim` native export round-trips bit-identically on Tiers
// 0/1/2, refuses with named errors (bad magic, unknown version,
// truncated, toolpaths mismatch, bad chunk), carries the F-map,
// and raycasts identically from the file.

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import {
  allocateChunk, createSimGrid,
} from "./sim_grid.ts";
import type { SimGrid } from "./sim_grid.ts";
import type { StockSpec } from "./sim.ts";
import { BASE_PITCH_MM, choosePitch, prepareSim, simulateAllIntervals } from "./sim.ts";
import { buildTieredF } from "./sim_verify_kernel.ts";
import {
  CwsimError, createMemoryCwsimSink, parseToolpathsHash,
  readCwsim, readCwsimForJob, writeCwsim,
} from "./sim_cwsim.ts";
import type { CwsimJobExpectation, CwsimWriteMetadata } from "./sim_cwsim.ts";
import { acquireDawn } from "./dawn.ts";
import {
  compareFrames, createRaycaster, orbitCamera, raycastFrameCpu, uploadSimGrid,
} from "./sim_raycast.ts";

const BENCH_CONTAINER_JOB = "docs-v4/bench/runs/jobs/container/job.json";
const HASH = "0123456789abcdef";
// Writer meta (sheet required, v426sheetwriter): the stock256
// extent sheet; roundTrip re-derives it for other pitches.
const META: CwsimWriteMetadata = {
  toolpathsHash: HASH, sliceIndex: 7, moves: 1234, sheetXMm: 25.6, sheetYMm: 25.6,
};

/** A 256×256-column stock (one chunk), pitch 0.1 mm, top 10 mm. */
function stock256(topMm = 10, pitchMm = 0.1): SimGrid {
  const stock: StockSpec = {
    x_min: 0, y_min: 0, x_mm: 256 * pitchMm, y_mm: 256 * pitchMm,
    top_mm: topMm, suggested_thickness_mm: null,
  };
  return createSimGrid(stock, pitchMm, 256, 256);
}

/** Bit-identical grid comparison (tier + planes per chunk;
 * unallocated chunks stay unallocated). */
function expectGridsIdentical(a: SimGrid, b: SimGrid): void {
  expect(b.nx).toBe(a.nx);
  expect(b.ny).toBe(a.ny);
  expect(b.pitchMm).toBe(a.pitchMm);
  expect(b.topMm).toBe(a.topMm);
  expect(b.x0).toBe(a.x0);
  expect(b.y0).toBe(a.y0);
  expect(b.chunks.length).toBe(a.chunks.length);
  for (let idx = 0; idx < a.chunks.length; idx++) {
    const ca = a.chunks[idx];
    const cb = b.chunks[idx];
    if (!ca) {
      expect(cb).toBeNull();
      continue;
    }
    expect(cb).not.toBeNull();
    expect(cb!.tier).toBe(ca.tier);
    expect(cb!.depth).toBe(ca.depth);
    expect(cb!.planes.length).toBe(ca.planes.length);
    for (let p = 0; p < ca.planes.length; p++) {
      expect(cb!.planes[p].length).toBe(ca.planes[p].length);
      for (let i = 0; i < ca.planes[p].length; i++) {
        expect(cb!.planes[p][i]).toBe(ca.planes[p][i]);
      }
    }
  }
}

function roundTrip(grid: SimGrid, meta?: CwsimWriteMetadata, fmap: Parameters<typeof writeCwsim>[2] = null): SimGrid {
  // Default sheet = the grid extent (a sheet that ceil-quantizes
  // to exactly this grid at any pitch).
  const m: CwsimWriteMetadata = meta ?? {
    ...META, sheetXMm: grid.nx * grid.pitchMm, sheetYMm: grid.ny * grid.pitchMm,
  };
  const { sink, bytes } = createMemoryCwsimSink();
  const written = writeCwsim(grid, m, fmap, sink);
  expect(written.bytes).toBe(bytes().length);
  const read = readCwsim(bytes(), m.toolpathsHash);
  // Meta round-trips; the sheet comes back as the f32 header
  // value, within f32 rounding of the written f64.
  expect({ ...read.meta, sheetXMm: m.sheetXMm, sheetYMm: m.sheetYMm }).toEqual(m);
  expect(Math.abs(read.meta.sheetXMm! - m.sheetXMm)).toBeLessThan(1e-3);
  expect(Math.abs(read.meta.sheetYMm! - m.sheetYMm)).toBeLessThan(1e-3);
  return read.grid;
}

describe("round-trip, bit-identical", () => {
  test("Tier 0 pocket", () => {
    const grid = stock256();
    const chunk = allocateChunk(grid, 0, 0, 0);
    for (let j = 0; j < 256; j++) {
      for (let i = 0; i < 256; i++) {
        chunk.planes[0][j * 256 + i] = i >= 100 && i < 156 && j >= 100 && j < 156 ? 5 : 10;
      }
    }
    expectGridsIdentical(grid, roundTrip(grid));
  });

  test("Tier 1 bottom-side cut", () => {
    const grid = stock256();
    const chunk = allocateChunk(grid, 0, 0, 1);
    for (let j = 0; j < 256; j++) {
      for (let i = 0; i < 256; i++) {
        const c = j * 256 + i;
        if (i >= 100 && i < 156 && j >= 100 && j < 156) {
          chunk.planes[0][c] = 2; // lo0 — a pocket from below
          chunk.planes[1][c] = 10; // hi0
        } else {
          chunk.planes[0][c] = 0;
          chunk.planes[1][c] = 10;
        }
      }
    }
    expectGridsIdentical(grid, roundTrip(grid));
  });

  test("Tier 2 T-slot (slot order preserved)", () => {
    const grid = stock256();
    const chunk = allocateChunk(grid, 0, 0, 2);
    for (let j = 0; j < 256; j++) {
      for (let i = 0; i < 256; i++) {
        const c = j * 256 + i;
        if (i >= 100 && i < 156 && j >= 100 && j < 156) {
          chunk.planes[0][c] = 0;
          chunk.planes[1][c] = 5;
          chunk.planes[2][c] = 8;
          chunk.planes[3][c] = 10;
        } else {
          chunk.planes[0][c] = 0;
          chunk.planes[1][c] = 10;
          chunk.planes[2][c] = 10; // empty slot (§3.3)
          chunk.planes[3][c] = 0;
        }
      }
    }
    expectGridsIdentical(grid, roundTrip(grid));
  });

  test("unallocated chunks stay unallocated", () => {
    const grid = stock256();
    // No chunk allocated: the whole stock is solid, and the
    // file carries no payloads (only the index sentinel).
    const { sink, bytes } = createMemoryCwsimSink();
    const written = writeCwsim(grid, META, null, sink);
    // Header (145) + index (13) + no payloads + no F-map.
    expect(written.bytes).toBe(145 + 13);
    expect(written.payloadBytes).toBe(0);
    const read = readCwsim(bytes(), META.toolpathsHash);
    expect(read.grid.chunks[0]).toBeNull();
    expectGridsIdentical(grid, read.grid);
  });
});

describe("named refusals", () => {
  function goodBytes(): Uint8Array {
    const grid = stock256();
    allocateChunk(grid, 0, 0, 0);
    const { sink, bytes } = createMemoryCwsimSink();
    writeCwsim(grid, META, null, sink);
    // Legacy shape: zero the recorded sheet tail (135..142) —
    // byte-identical to a pre-sheetceil file, which is what the
    // refusal tests below were written against (the writer can
    // no longer omit the sheet, v426sheetwriter).
    const legacy = bytes().slice();
    legacy.fill(0, 135, 143);
    return legacy;
  }

  test("bad magic", () => {
    const bytes = goodBytes();
    bytes[0] = "X".charCodeAt(0);
    expect(() => readCwsim(bytes)).toThrow(CwsimError);
    try {
      readCwsim(bytes);
    } catch (err) {
      expect((err as CwsimError).code).toBe("cwsim_bad_magic");
    }
  });

  test("unknown version", () => {
    const bytes = goodBytes();
    new DataView(bytes.buffer).setUint16(5, 2, true);
    try {
      readCwsim(bytes);
      expect.unreachable();
    } catch (err) {
      expect((err as CwsimError).code).toBe("cwsim_version");
    }
  });

  test("truncated (short header, cut payload, cut index)", () => {
    const bytes = goodBytes();
    for (const cut of [10, 145, bytes.length - 5]) {
      try {
        readCwsim(bytes.subarray(0, cut));
        expect.unreachable();
      } catch (err) {
        expect((err as CwsimError).code).toBe("cwsim_truncated");
      }
    }
  });

  test("toolpaths mismatch", () => {
    const bytes = goodBytes();
    try {
      readCwsim(bytes, "fedcba9876543210");
      expect.unreachable();
    } catch (err) {
      expect((err as CwsimError).code).toBe("cwsim_toolpaths_mismatch");
    }
    // No expected hash = no check (the caller that does not
    // know the job's hash still reads the file).
    expect(() => readCwsim(bytes)).not.toThrow();
  });

  test("stock mismatch: shifted-origin copy refused at the caller seam (v426cwsimorigin)", () => {
    // seekfresh section 4.5: identical moves => identical toolpaths hash,
    // so the hash check passes on a .cwsim copied to a shifted-origin
    // job; the caller-supplied job stock is the only thing that can
    // refuse it. goodBytes: origin (0,0), top 10, 256 cols @ 0.1.
    const bytes = goodBytes();
    const stock: StockSpec = {
      x_min: 0, y_min: 0, x_mm: 25.6, y_mm: 25.6,
      top_mm: 10, suggested_thickness_mm: null,
    };
    // Identical-origin path unchanged, and a sheet size the grid
    // ceil-quantizes to the recorded extent (25.55 -> 256 @ 0.1)
    // is the same stock as far as the header can state.
    expect(readCwsim(bytes, HASH, stock).grid.x0).toBe(0);
    expect(readCwsim(bytes, HASH, { ...stock, x_mm: 25.55, y_mm: 25.55 }).grid.y0).toBe(0);
    // No expected stock = the self-describing archive read, unchanged.
    expect(readCwsim(bytes, HASH).grid.x0).toBe(0);
    for (const shifted of [
      { ...stock, x_min: 5 },
      { ...stock, y_min: 3 },
      { ...stock, top_mm: 12 },
      { ...stock, x_mm: 30 },
      { ...stock, x_mm: 20 },
      { ...stock, y_mm: 30 },
    ]) {
      try {
        readCwsim(bytes, HASH, shifted);
        expect.unreachable();
      } catch (err) {
        expect((err as CwsimError).code).toBe("cwsim_stock_mismatch");
      }
    }
  });

  test("sheet size: sub-pitch sheet change refused when the header records it (v426sheetceil)", () => {
    // cwsimorigin section 4.2 residual: the header recorded only
    // nx/ny + pitch, so the extent check accepts any sheet size in
    // (extent-pitch, extent] — a sub-pitch sheet change at the same
    // origin/top loads against the wrong sheet. The writer now
    // records the exact sheet size (meta sheetXMm/sheetYMm, header
    // reserved bytes as f32) and the reader compares it exactly
    // (within f32 rounding) when expectedStock is given. A legacy
    // file with no recorded sheet keeps the ceil-window check.
    const grid = stock256(); // 256 cols @ 0.1, origin (0,0), top 10
    allocateChunk(grid, 0, 0, 0);
    const meta: CwsimWriteMetadata = { ...META, sheetXMm: 25.55, sheetYMm: 25.52 };
    const { sink, bytes } = createMemoryCwsimSink();
    writeCwsim(grid, meta, null, sink);
    const recorded = bytes();
    const stock: StockSpec = {
      x_min: 0, y_min: 0, x_mm: 25.55, y_mm: 25.52,
      top_mm: 10, suggested_thickness_mm: null,
    };
    // The writing sheet loads, and the recorded size round-trips
    // in meta (f32: within 1e-4 mm of the written f64).
    const read = readCwsim(recorded, HASH, stock);
    expect(read.grid.x0).toBe(0);
    expect(Math.abs(read.meta.sheetXMm! - 25.55)).toBeLessThan(1e-4);
    expect(Math.abs(read.meta.sheetYMm! - 25.52)).toBeLessThan(1e-4);
    // Archive read (no expected stock) unchanged.
    expect(readCwsim(recorded, HASH).grid.x0).toBe(0);
    // Sub-pitch changes inside the old ceil window now refuse.
    for (const changed of [
      { ...stock, x_mm: 25.51 },
      { ...stock, x_mm: 25.59 },
      { ...stock, y_mm: 25.51 },
      { ...stock, y_mm: 25.6 },
    ]) {
      try {
        readCwsim(recorded, HASH, changed);
        expect.unreachable();
      } catch (err) {
        expect((err as CwsimError).code).toBe("cwsim_stock_mismatch");
      }
    }
    // Legacy file (no recorded sheet): the ceil window is all the
    // header can state, so a sub-pitch size still loads — pinned
    // as the documented fallback, not silently widened.
    const legacy = goodBytes();
    expect(readCwsim(legacy, HASH, { ...stock, x_mm: 25.51 }).grid.x0).toBe(0);
    expect(readCwsim(legacy, HASH).meta.sheetXMm).toBeUndefined();
  });

  test("sheet size: writer refuses a missing sheet, legacy zero-tail still loads (v426sheetwriter)", () => {
    // sheetceil section 4.1 residual: sheetXMm/sheetYMm were
    // optional in the writer meta, so a caller omitting them
    // silently produced a legacy-window file and sub-pitch sheet
    // changes loaded against it. The writer meta now requires
    // the sheet (compile error to omit; runtime refusal for
    // untyped callers, before any byte reaches the sink), so
    // every new file records it. Legacy files (zero tail) keep
    // the ceil-window fallback on read.
    const grid = stock256(); // 256 cols @ 0.1, origin (0,0), top 10
    allocateChunk(grid, 0, 0, 0);
    type WriteMeta = Parameters<typeof writeCwsim>[1];

    // Type pin (never called — checked by tsc, not run): the
    // sheet is required in the writer meta.
    const typePin = (): void => {
      const { sink } = createMemoryCwsimSink();
      // @ts-expect-error sheetXMm/sheetYMm are required to write
      writeCwsim(grid, { toolpathsHash: HASH, sliceIndex: 7, moves: 1234 }, null, sink);
    };
    void typePin;

    // Runtime refusal: missing both, missing either, NaN, zero,
    // and out-of-window sheets never reach the sink.
    for (const bad of [
      { toolpathsHash: HASH, sliceIndex: 7, moves: 1234 },
      { toolpathsHash: HASH, sliceIndex: 7, moves: 1234, sheetXMm: 25.55 },
      { toolpathsHash: HASH, sliceIndex: 7, moves: 1234, sheetYMm: 25.52 },
      { ...META, sheetXMm: Number.NaN, sheetYMm: 25.52 },
      { ...META, sheetXMm: 0, sheetYMm: 0 },
      { ...META, sheetXMm: 30, sheetYMm: 25.52 },
    ]) {
      const { sink, bytes } = createMemoryCwsimSink();
      expect(() => writeCwsim(grid, bad as unknown as WriteMeta, null, sink))
        .toThrow(/sheetXMm\/sheetYMm/);
      expect(bytes().length).toBe(0);
    }

    // A new file always records the sheet: own size loads,
    // sub-pitch change refuses, meta carries the recorded pair.
    const meta: WriteMeta = { ...META, sheetXMm: 25.55, sheetYMm: 25.52 };
    const written = createMemoryCwsimSink();
    writeCwsim(grid, meta, null, written.sink);
    const stock = { x_min: 0, y_min: 0, x_mm: 25.55, y_mm: 25.52, top_mm: 10 };
    expect(readCwsim(written.bytes(), HASH, stock).meta.sheetXMm).toBeDefined();
    expect(() => readCwsim(written.bytes(), HASH, { ...stock, x_mm: 25.51 }))
      .toThrow(CwsimError);

    // Legacy zero-tail file (byte-identical to a pre-sheetceil
    // write: recorded tail zeroed) still loads, ceil-window
    // fallback intact, meta sheet undefined.
    const legacy = written.bytes().slice();
    legacy.fill(0, 135, 143);
    expect(readCwsim(legacy, HASH, stock).grid.x0).toBe(0);
    expect(readCwsim(legacy, HASH, { ...stock, x_mm: 25.51 }).grid.x0).toBe(0);
    expect(readCwsim(legacy, HASH).meta.sheetXMm).toBeUndefined();
    expect(readCwsim(legacy, HASH).meta.sheetYMm).toBeUndefined();
  });

  test("bad chunk (a corrupted payload)", () => {
    const bytes = goodBytes();
    // Corrupt the first payload byte (the zstd stream) — the
    // decompress fails and the reader names the chunk.
    const payloadOffset = 145;
    bytes[payloadOffset] ^= 0xff;
    try {
      readCwsim(bytes);
      expect.unreachable();
    } catch (err) {
      expect((err as CwsimError).code).toBe("cwsim_bad_chunk");
    }
  });

  test("parseToolpathsHash rejects a malformed hash", () => {
    expect(() => parseToolpathsHash("not-a-hash")).toThrow();
    expect(() => parseToolpathsHash("0123456789abcde")).toThrow(); // 15 digits
    expect(parseToolpathsHash("0123456789abcdef").length).toBe(8);
  });
});

describe("F-map section", () => {
  test("a Tier 0 + Tier 1 F-map round-trips", () => {
    const grid = stock256();
    const chunk = allocateChunk(grid, 0, 0, 1);
    const n = 256 * 256;
    const topFloor = new Float32Array(n);
    const bottomCeil = new Float32Array(n);
    for (let j = 0; j < 256; j++) {
      for (let i = 0; i < 256; i++) {
        const c = j * 256 + i;
        const g = j * 256 + i;
        if (i >= 100 && i < 156 && j >= 100 && j < 156) {
          chunk.planes[0][c] = 2;
          chunk.planes[1][c] = 5;
          topFloor[g] = 5;
          bottomCeil[g] = 2;
        } else {
          chunk.planes[0][c] = 0;
          chunk.planes[1][c] = 10;
          topFloor[g] = 10;
          bottomCeil[g] = 10;
        }
      }
    }
    const fmap = buildTieredF(grid, topFloor, bottomCeil);
    const { sink, bytes } = createMemoryCwsimSink();
    writeCwsim(grid, META, fmap, sink);
    const read = readCwsim(bytes(), META.toolpathsHash);
    expect(read.fmap).not.toBeNull();
    expect(read.fmap!.chunks.length).toBe(1);
    const planes = read.fmap!.chunks[0]!;
    expect(planes.length).toBe(2);
    for (let p = 0; p < 2; p++) {
      for (let i = 0; i < n; i++) {
        expect(planes[p][i]).toBe(fmap.chunks[0]![p][i]);
      }
    }
    expectGridsIdentical(grid, read.grid);
  });

  test("no F-map = null on read", () => {
    const grid = stock256();
    allocateChunk(grid, 0, 0, 0);
    const { sink, bytes } = createMemoryCwsimSink();
    writeCwsim(grid, META, null, sink);
    expect(readCwsim(bytes(), META.toolpathsHash).fmap).toBeNull();
  });
});

describe("bench container", () => {
  test("round-trip + raycast from the file, identical to the grid", async () => {
    const job = JSON.parse(readFileSync(BENCH_CONTAINER_JOB, "utf8")) as Record<string, unknown>;
    const prep = prepareSim(job);
    const { grid } = simulateAllIntervals(prep);
    const { sink, bytes } = createMemoryCwsimSink();
    const written = writeCwsim(grid, {
      toolpathsHash: HASH, sliceIndex: 3, moves: 320,
      sheetXMm: prep.stock.x_mm, sheetYMm: prep.stock.y_mm,
    }, null, sink);
    console.log(`container .cwsim: ${(written.bytes / 1e6).toFixed(2)} MB (${written.chunks} chunks, ${(written.payloadBytes / 1e6).toFixed(2)} MB payloads)`);
    const read = readCwsim(bytes(), HASH);
    expectGridsIdentical(grid, read.grid);
    // The raycaster reads the file's grid directly: the GPU
    // frame from the file agrees with the CPU frame from the
    // original grid (§12 bars).
    const handle = await acquireDawn();
    try {
      const buffers = uploadSimGrid(handle.device, read.grid);
      const cam = orbitCamera(read.grid, 30, 40, 260, 50, 160, 120);
      const ray = createRaycaster(handle.device, buffers, cam, 160, 120);
      try {
        const gpu = await ray.render();
        const cpu = raycastFrameCpu(grid, cam, 160, 120);
        const cmp = compareFrames(gpu, cpu, 160, 120);
        expect(cmp.depthOverTol).toBeLessThanOrEqual(20);
        expect(cmp.maxDepthDiff).toBeLessThan(0.05);
        expect(cmp.colorOverTol).toBeLessThanOrEqual(20);
        expect(cmp.maxColorDiff).toBeLessThan(0.7);
      } finally {
        ray.dispose();
        buffers.planes.destroy();
        buffers.chunkMeta.destroy();
        buffers.chunkAlloc.destroy();
      }
    } finally {
      handle.dispose();
    }
  }, 300000);
});

describe("job caller contract (v426cwsimcaller)", () => {
  // cwsimpitch §4.1: no production reader caller exists yet, and
  // readCwsim's hash/stock/pitch expectations are all optional —
  // a first raycaster/validator caller that omits one silently
  // gets the self-describing archive read. The job entry point
  // makes all three expectations required by type (the
  // ts-expect-error pins below fail `bun run check` if any
  // field becomes optional) and refuses a missing field at
  // runtime for untyped callers. readCwsim stays the archive
  // read, unchanged.
  test("readCwsimForJob requires hash + stock + pitch, refuses each mismatch loud", () => {
    const grid = stock256(); // origin (0,0), 25.6x25.6, top 10, pitch 0.1
    allocateChunk(grid, 0, 0, 0);
    const { sink, bytes } = createMemoryCwsimSink();
    writeCwsim(grid, META, null, sink);
    const file = bytes();
    const stock = { x_min: 0, y_min: 0, x_mm: 25.6, y_mm: 25.6, top_mm: 10 };
    const job: CwsimJobExpectation = { toolpathsHash: HASH, stock, pitchMm: 0.1 };

    // Type pins (never called — checked by tsc, not run).
    const typePins = (): void => {
      // @ts-expect-error toolpathsHash is required for a job read
      readCwsimForJob(file, { stock, pitchMm: 0.1 });
      // @ts-expect-error stock is required for a job read
      readCwsimForJob(file, { toolpathsHash: HASH, pitchMm: 0.1 });
      // @ts-expect-error pitchMm is required for a job read
      readCwsimForJob(file, { toolpathsHash: HASH, stock });
    };
    void typePins;

    // The matching job loads, identical to the archive read.
    const read = readCwsimForJob(file, job);
    // Meta round-trips (sheet as its f32 header value).
    expect({ ...read.meta, sheetXMm: META.sheetXMm, sheetYMm: META.sheetYMm }).toEqual(META);
    expect(Math.abs(read.meta.sheetXMm! - META.sheetXMm)).toBeLessThan(1e-4);
    expect(read.grid.pitchMm).toBe(0.1);
    expectGridsIdentical(grid, read.grid);

    const codeOf = (fn: () => unknown): string => {
      try {
        fn();
      } catch (err) {
        return (err as CwsimError).code;
      }
      return "loaded";
    };
    expect(codeOf(() => readCwsimForJob(file, { ...job, toolpathsHash: "fedcba9876543210" })))
      .toBe("cwsim_toolpaths_mismatch");
    expect(codeOf(() => readCwsimForJob(file, { ...job, stock: { ...stock, x_min: 5 } })))
      .toBe("cwsim_stock_mismatch");
    for (const pitchMm of [0.05, 0.2, Number.NaN, 0, -0.1, Number.POSITIVE_INFINITY]) {
      expect(codeOf(() => readCwsimForJob(file, { ...job, pitchMm })))
        .toBe("cwsim_pitch_mismatch");
    }
    // Pitch refusal is pre-decode: a header-only file with the
    // wrong pitch names the pitch, not the missing index.
    expect(codeOf(() => readCwsimForJob(file.subarray(0, 145), { ...job, pitchMm: 0.05 })))
      .toBe("cwsim_pitch_mismatch");
    expect(codeOf(() => readCwsimForJob(file.subarray(0, 145), job)))
      .not.toBe("cwsim_pitch_mismatch");

    // Untyped callers omitting a field refuse, never archive-read.
    for (const bad of [
      { stock, pitchMm: 0.1 },
      { toolpathsHash: HASH, pitchMm: 0.1 },
      { toolpathsHash: HASH, stock },
      null,
      undefined,
    ]) {
      expect(() => readCwsimForJob(file, bad as unknown as CwsimJobExpectation))
        .toThrow(TypeError);
    }

    // The archive read is unchanged: omitting expectations on
    // readCwsim still loads the self-describing file.
    expect(readCwsim(file).grid.pitchMm).toBe(0.1);
    expect(readCwsim(file, HASH).grid.pitchMm).toBe(0.1);
  });
});

describe("pitch derivation arithmetic (v426pitcharith, cwsimpitch §4.2)", () => {
  // Decision pin: the header pitch compares EXACTLY (the
  // expectedPitchMm seam, v426cwsimpitch), no tolerance. That is
  // safe only if every canonical way a caller states its job
  // pitch is bit-identical to the writing grid's pitchMm — and
  // measured (Dec 10, 2026) it is: choosePitch only ever returns
  // BASE_PITCH_MM doubled k times, and the decimal literal, the
  // recorded sim.pitch_mm JSON round-trip, and BASE_PITCH_MM *
  // (1 << k) all land on the same f64. The paths that do NOT
  // are not pitch derivations: sheet/nx is the ceil-quantized
  // extent quotient (exact for 2 of 5379 swept sheets at pitch
  // 0.1, worst 0.80% off), extent/nx and an inch round-trip sit
  // 1 ulp off, and an f32 snapshot pitch (sim_seek headers) is
  // 1.49e-8 relative off. A tolerance wide enough for the f32
  // path would silently accept those non-pitches; exact
  // comparison refuses them loud, naming both pitches. The
  // contract: state the expected pitch from its f64 source
  // (prep pitch_mm / recorded sim.pitch_mm), never recompute it
  // from sheet, extent, or an f32 header.
  const ulpDiff = (a: number, b: number): bigint => {
    const bits = (x: number): bigint => {
      const v = new DataView(new ArrayBuffer(8));
      v.setFloat64(0, x);
      return v.getBigUint64(0);
    };
    const d = bits(a) - bits(b);
    return d < 0n ? -d : d;
  };

  test("canonical pitch paths are bit-identical; non-pitch paths are measured off", () => {
    const decimals = [0.05, 0.1, 0.2, 0.4, 0.8, 1.6, 3.2, 6.4];
    let pitch = BASE_PITCH_MM;
    for (let k = 0; k < decimals.length; k++) {
      // choosePitch's own arithmetic: repeated doubling.
      expect(pitch).toBe(decimals[k]);
      expect(BASE_PITCH_MM * (1 << k)).toBe(pitch);
      // The recorded sim.pitch_mm path: JSON round-trips f64.
      expect(JSON.parse(JSON.stringify(pitch)) as number).toBe(pitch);
      // The header round-trip at this pitch is bit-identical.
      expect(roundTrip(stock256(10, pitch)).pitchMm).toBe(pitch);
      // Distinct ladder resolutions are a factor of two apart —
      // no near-miss resolution exists for a tolerance to hide.
      if (k > 0) expect(pitch / decimals[k - 1]).toBe(2);
      pitch *= 2;
    }
    // choosePitch itself lands on the ladder exactly.
    const big: StockSpec = {
      x_min: 0, y_min: 0, x_mm: 2000, y_mm: 2000,
      top_mm: 10, suggested_thickness_mm: null,
    };
    expect(choosePitch(big, 1).pitch_mm).toBe(0.4);
    expect(choosePitch(big, 1).pitch_mm).toBe(BASE_PITCH_MM * 8);

    // Non-pitch paths, measured: extent/nx is 1 ulp off for
    // 2003 of nx 1..20000 at every ladder pitch (max 1 ulp).
    let extentDiff = 0;
    for (let nx = 1; nx <= 20000; nx++) {
      const q = (nx * 0.05) / nx;
      if (q !== 0.05) {
        extentDiff++;
        expect(ulpDiff(q, 0.05)).toBe(1n);
      }
    }
    expect(extentDiff).toBe(2003);
    expect(ulpDiff((0.1 / 25.4) * 25.4, 0.1)).toBe(1n);
    // sheet/nx: the ceil-quantized quotient, not the pitch.
    expect(914.4 / Math.ceil(914.4 / 0.2)).not.toBe(0.2);
    expect(ulpDiff(914.4 / 4572, 0.2)).toBe(1n);
    const sheetQ = 100.03 / Math.ceil(100.03 / 0.1);
    expect(Math.abs(sheetQ - 0.1) / 0.1).toBeGreaterThan(6e-4);
    // f32 snapshot pitch: lossy by 1.49e-8 relative.
    expect(Math.fround(0.1)).not.toBe(0.1);
    const f32Rel = Math.abs(Math.fround(0.1) - 0.1) / 0.1;
    expect(f32Rel).toBeGreaterThan(1e-8);
    expect(f32Rel).toBeLessThan(2e-8);
  });
});

describe("first production caller decision (v426firstcaller, cwsimcaller §4.1)", () => {
  // Decision pin: there is NO legitimate production
  // readCwsimForJob caller to wire yet, and none is invented
  // here. Measured on base f9d3b6e (battery
  // v426firstcaller §0): the validator (validateStockJob via
  // simVerifyEnvelope) runs on a grid simmed fresh in the
  // same run and writes delta.bin + snapshots on PASS, never
  // a .cwsim; the raycaster's only callers are benches
  // raycasting a fresh grid and writing the .cwsim after as
  // an export; stored-sim reload is already delta.bin
  // (sim --seek, view seekTo); no CLI/server/view path loads
  // a stored .cwsim, and no job dir holds one. A same-run
  // write+read round-trip would state its expectations from
  // the prep that wrote the file and prove nothing.
  //
  // Trigger: the first path that loads a stored .cwsim
  // against a job (production raycast/render reload,
  // validator-from-archive, view load, archive import) must
  // read through readCwsimForJob with all three expectations
  // from their exact sources — toolpathsHash =
  // tierDigestFor(prep) (the 16-hex header digest, not the
  // sim section's toolpaths_sha256), stock = prep.stock,
  // pitchMm = prep.pitch.pitch_mm (f64 source, never
  // sheet/nx or an f32 header) — and land the production
  // writer + job-dir contract in the same slice. Never
  // readCwsim with partial expectations against a job. If
  // that caller cannot state all three, re-adjudicate then;
  // do not widen CwsimJobExpectation silently. This census
  // goes RED the moment a production/bench file references
  // the reader, forcing that adjudication.
  const NAMES = ["readCwsimForJob", "readCwsim", "writeCwsim"] as const;
  const refsIn = (src: string): string[] =>
    NAMES.filter((n) => new RegExp(`\\b${n}\\b`).test(src));

  function census(): Map<string, string[]> {
    const root = join(import.meta.dir, "..", "..");
    const walk = (dir: string, recursive: boolean): string[] => {
      const out: string[] = [];
      for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory() && recursive) out.push(...walk(rel, true));
        else if (e.isFile() && e.name.endsWith(".ts") && !e.name.endsWith(".test.ts")) out.push(rel);
      }
      return out;
    };
    const files = [
      ...walk("lib", true), ...walk("server", true),
      ...walk("scripts", true), ...walk("docs-v4/bench", false),
    ].filter((f) => f !== "lib/execution/sim_cwsim.ts");
    const hits = new Map<string, string[]>(NAMES.map((n) => [n, []]));
    for (const f of files) {
      for (const n of refsIn(readFileSync(join(root, f), "utf8"))) hits.get(n)!.push(f);
    }
    return hits;
  }

  test("no production/bench reader caller; sole writer is the slice9 bench export", () => {
    const hits = census();
    // The decision boundary: a first caller flips these RED
    // and owes the trigger adjudication above, not a silent
    // pin update.
    expect(hits.get("readCwsimForJob")).toEqual([]);
    expect(hits.get("readCwsim")).toEqual([]);
    expect(hits.get("writeCwsim")).toEqual(["docs-v4/bench/slice9_render.ts"]);
  });

  test("hostile: the census discriminates — it flags a caller when one exists", () => {
    // Synthetic first-caller shapes, incl. the partial
    // archive read the trigger forbids against a job.
    expect(refsIn("const r = readCwsimForJob(bytes, job);")).toEqual(["readCwsimForJob"]);
    expect(refsIn("const r = readCwsim(bytes, hash);")).toEqual(["readCwsim"]);
    expect(refsIn("writeCwsim(grid, meta, null, sink);")).toEqual(["writeCwsim"]);
    // And on a real file that does call the reader: this test.
    const self = readFileSync(join(import.meta.dir, "sim_cwsim.test.ts"), "utf8");
    expect(refsIn(self)).toEqual(["readCwsimForJob", "readCwsim", "writeCwsim"]);
    // Word-boundary: a longer identifier is not a caller.
    expect(refsIn("readCwsimForJobLater(); myreadCwsim();")).toEqual([]);
  });
});
