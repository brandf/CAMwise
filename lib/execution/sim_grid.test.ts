// execution/sim_grid.test.ts — V4.20 §3: the sparse chunk grid of
// multi-interval dexels.

import { describe, test, expect } from "bun:test";
import {
  CHUNK_COLS, CHUNK_COLUMNS, MAX_INTERVALS,
  allocateChunk, chunkIndex, chunkOfColumn, cloneSimGrid, cloneSimGridForSnapshot, createSimGrid, isSolidChunk,
  downsampleHeights,
  gridColumnInterval, gridColumnTop, gridEndpointValue, gridHeightAt, gridToHeights,
  promoteChunk, readChunkIntervals, setGridEndpointValue, tierSummary,
  SimIntervalsExceededError,
} from "./sim_grid.ts";
import type { StockSpec } from "./sim.ts";

function stock(topMm = 10): StockSpec {
  return { x_min: 0, y_min: 0, x_mm: 20, y_mm: 20, top_mm: topMm, suggested_thickness_mm: null };
}

describe("chunk grid layout", () => {
  test("chunk is 256x256 columns; grid dims follow the pitch", () => {
    expect(CHUNK_COLUMNS).toBe(65_536);
    // 20 mm at 0.05 mm = 400 columns -> 2x2 chunks.
    const g = createSimGrid(stock(), 0.05, 400, 400);
    expect(g.chunksX).toBe(2);
    expect(g.chunksY).toBe(2);
    expect(g.chunks.length).toBe(4);
    expect(g.chunks.every((c) => c === null)).toBe(true);
    expect(g.tiers.every((t) => t === 0)).toBe(true);
  });

  test("chunkOfColumn maps global columns to chunk + local column", () => {
    const g = createSimGrid(stock(), 0.05, 400, 400);
    expect(chunkOfColumn(g, 0, 0)).toEqual({ cx: 0, cy: 0, localCol: 0 });
    expect(chunkOfColumn(g, 255, 255)).toEqual({ cx: 0, cy: 0, localCol: 255 * 256 + 255 });
    expect(chunkOfColumn(g, 256, 0)).toEqual({ cx: 1, cy: 0, localCol: 0 });
    expect(chunkOfColumn(g, 300, 300)).toEqual({ cx: 1, cy: 1, localCol: 44 * 256 + 44 });
    expect(chunkIndex(g, 1, 1)).toBe(3);
  });
});

describe("unallocated chunks read as solid stock", () => {
  test("gridColumnInterval / gridColumnTop / gridHeightAt on an unallocated grid", () => {
    const g = createSimGrid(stock(), 0.05, 400, 400);
    expect(gridColumnInterval(g, 0, 0)).toEqual([0, 10]);
    expect(gridColumnInterval(g, 12345, 0)).toEqual([0, 10]);
    expect(gridColumnInterval(g, 12345, 1)).toEqual([10, 0]); // empty slot
    expect(gridColumnTop(g, 12345)).toBe(10);
    expect(gridHeightAt(g, 10, 10)).toBe(10);
    const iv = readChunkIntervals(g, 1, 1);
    expect(iv.allocated).toBe(false);
    expect(iv.tier).toBe(0);
    expect(iv.planes[0][0]).toBe(10);
  });

  test("gridToHeights materialises an unallocated grid as the stock top", () => {
    const g = createSimGrid(stock(), 0.05, 400, 400);
    const h = gridToHeights(g);
    expect(h.length).toBe(160_000);
    expect(h.every((v) => v === 10)).toBe(true);
  });
});

describe("allocation + promotion", () => {
  test("Tier 0 allocates one plane at the stock top", () => {
    const g = createSimGrid(stock(), 0.05, 400, 400);
    const c = allocateChunk(g, 0, 0, 0);
    expect(c.tier).toBe(0);
    expect(c.depth).toBe(1);
    expect(c.planes.length).toBe(1);
    expect(c.planes[0][0]).toBe(10);
    expect(g.tiers[0]).toBe(0);
  });

  test("Tier 1 allocates lo0 = 0, hi0 = topMm", () => {
    const g = createSimGrid(stock(), 0.05, 400, 400);
    const c = allocateChunk(g, 0, 0, 1);
    expect(c.planes.length).toBe(2);
    expect(c.planes[0][0]).toBe(0);
    expect(c.planes[1][0]).toBe(10);
  });

  test("Tier 2 allocates slot 0 live and slot 1 empty (lo=topMm, hi=0)", () => {
    const g = createSimGrid(stock(), 0.05, 400, 400);
    const c = allocateChunk(g, 0, 0, 2);
    expect(c.planes.length).toBe(4);
    expect(c.planes[0][0]).toBe(0);
    expect(c.planes[1][0]).toBe(10);
    expect(c.planes[2][0]).toBe(10);
    expect(c.planes[3][0]).toBe(0);
  });

  test("promotion copies the current intervals per column and starts new slots empty", () => {
    const g = createSimGrid(stock(), 0.05, 400, 400);
    const c0 = allocateChunk(g, 0, 0, 0);
    c0.planes[0][0] = 4;
    c0.planes[0][100] = 7;
    const c1 = promoteChunk(g, 0, 0, 1);
    expect(c1.tier).toBe(1);
    expect(c1.planes[0][0]).toBe(0);
    expect(c1.planes[1][0]).toBe(4);
    expect(c1.planes[1][100]).toBe(7);
    const c2 = promoteChunk(g, 0, 0, 2);
    expect(c2.planes[0][0]).toBe(0);
    expect(c2.planes[1][0]).toBe(4);
    expect(c2.planes[2][0]).toBe(10);
    expect(c2.planes[3][0]).toBe(0);
    expect(g.tiers[0]).toBe(2);
  });

  test("promotion to a lower tier throws; over the limit refuses with sim_intervals_exceeded", () => {
    const g = createSimGrid(stock(), 0.05, 400, 400);
    allocateChunk(g, 0, 0, 2);
    expect(() => promoteChunk(g, 0, 0, 1)).toThrow(/already tier 2/);
    expect(() => allocateChunk(g, 1, 0, 9 as never)).toThrow(SimIntervalsExceededError);
    try {
      allocateChunk(g, 1, 0, 9 as never);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(SimIntervalsExceededError);
      expect((e as SimIntervalsExceededError).code).toBe("sim_intervals_exceeded");
      expect((e as SimIntervalsExceededError).needed).toBe(9);
    }
    expect(MAX_INTERVALS).toBe(8);
  });

  test("tierSummary counts unallocated chunks as tier 0", () => {
    const g = createSimGrid(stock(), 0.05, 400, 400);
    allocateChunk(g, 0, 0, 1);
    allocateChunk(g, 1, 1, 2);
    expect(tierSummary(g)).toEqual({ "0": 2, "1": 1, "2": 1 });
  });
});

describe("reading intervals", () => {
  test("gridColumnTop returns the topmost live slot's hi", () => {
    const g = createSimGrid(stock(), 0.05, 400, 400);
    const c = allocateChunk(g, 0, 0, 2);
    // Slot 0 [0,5], slot 1 [8,10]: top is 10.
    c.planes[0][0] = 0;
    c.planes[1][0] = 5;
    c.planes[2][0] = 8;
    c.planes[3][0] = 10;
    expect(gridColumnTop(g, 0)).toBe(10);
    // Slot 1 emptied: top is slot 0's hi.
    c.planes[2][0] = 10;
    c.planes[3][0] = 0;
    expect(gridColumnTop(g, 0)).toBe(5);
    // Both emptied: no material, top is 0.
    c.planes[0][0] = 10;
    c.planes[1][0] = 0;
    expect(gridColumnTop(g, 0)).toBe(0);
  });

  test("readChunkIntervals returns the live planes (F10 interface)", () => {
    const g = createSimGrid(stock(), 0.05, 400, 400);
    const c = allocateChunk(g, 0, 0, 2);
    c.planes[1][7] = 4;
    const iv = readChunkIntervals(g, 0, 0);
    expect(iv.allocated).toBe(true);
    expect(iv.tier).toBe(2);
    expect(iv.depth).toBe(2);
    expect(iv.planes[1][7]).toBe(4);
  });
});

describe("endpoint read/write (§6.3 — the endpoint is not the plane index)", () => {
  test("Tier 0: endpoint 1 is hi0, endpoint 0 is the pinned bottom", () => {
    const grid = createSimGrid(stock(10), 0.05, 20, 20);
    allocateChunk(grid, 0, 0, 0);
    // Global column 7 (local col 7, chunk 0,0).
    expect(gridEndpointValue(grid, 7, 1)).toBe(10);
    expect(gridEndpointValue(grid, 7, 0)).toBe(0);
    // Past the tier's endpoints: the empty-slot convention.
    expect(gridEndpointValue(grid, 7, 2)).toBe(10);
    expect(gridEndpointValue(grid, 7, 3)).toBe(0);
    setGridEndpointValue(grid, 7, 1, 4);
    expect(gridEndpointValue(grid, 7, 1)).toBe(4);
    // lo0 on Tier 0 is a no-op at 0, a throw anywhere else.
    setGridEndpointValue(grid, 7, 0, 0);
    expect(() => setGridEndpointValue(grid, 7, 0, 1)).toThrow(/pinned at 0/);
    expect(() => setGridEndpointValue(grid, 7, 3, 1)).toThrow(/no endpoint 3/);
  });

  test("Tier 1/2: the endpoint IS the plane index", () => {
    const grid = createSimGrid(stock(10), 0.05, 20, 20);
    allocateChunk(grid, 0, 0, 1);
    setGridEndpointValue(grid, 7, 0, 2);
    setGridEndpointValue(grid, 7, 1, 6);
    expect(gridEndpointValue(grid, 7, 0)).toBe(2);
    expect(gridEndpointValue(grid, 7, 1)).toBe(6);
    expect(gridEndpointValue(grid, 7, 2)).toBe(10); // past depth: empty
    const grid2 = createSimGrid(stock(10), 0.05, 20, 20);
    allocateChunk(grid2, 0, 0, 2);
    setGridEndpointValue(grid2, 7, 2, 3);
    setGridEndpointValue(grid2, 7, 3, 5);
    expect(gridEndpointValue(grid2, 7, 2)).toBe(3);
    expect(gridEndpointValue(grid2, 7, 3)).toBe(5);
    expect(() => setGridEndpointValue(grid2, 7, 4, 1)).toThrow(/no endpoint 4/);
  });

  test("unallocated chunks read as solid stock; a write allocates at the grid tier", () => {
    const grid = createSimGrid(stock(10), 0.05, 20, 20);
    expect(gridEndpointValue(grid, 7, 0)).toBe(0);
    expect(gridEndpointValue(grid, 7, 1)).toBe(10);
    expect(gridEndpointValue(grid, 7, 2)).toBe(10);
    expect(gridEndpointValue(grid, 7, 3)).toBe(0);
    // The grid tier says Tier 2 for this chunk (the seek grid's
    // tier table) — the write allocates at Tier 2.
    grid.tiers[0] = 2;
    setGridEndpointValue(grid, 7, 3, 5);
    expect(grid.chunks[0]?.tier).toBe(2);
    expect(gridEndpointValue(grid, 7, 3)).toBe(5);
    expect(gridEndpointValue(grid, 7, 1)).toBe(10); // slot 0 untouched
  });

  test("cloneSimGrid is a deep copy (planes + tiers)", () => {
    const grid = createSimGrid(stock(10), 0.05, 20, 20);
    allocateChunk(grid, 0, 0, 1);
    setGridEndpointValue(grid, 7, 1, 4);
    const copy = cloneSimGrid(grid);
    expect(copy.tiers[0]).toBe(1);
    expect(gridEndpointValue(copy, 7, 1)).toBe(4);
    setGridEndpointValue(copy, 7, 1, 2);
    expect(gridEndpointValue(grid, 7, 1)).toBe(4); // the original is untouched
    copy.tiers[0] = 0;
    expect(grid.tiers[0]).toBe(1);
  });
});

// v426snapprune M1 (RED): allocated-solid == unallocated, exactly,
// at a top that is not f32-exact (Kookabus top 21.8). The planes
// hold f32(topMm); the scalar readers return f64 topMm for an
// unallocated chunk / empty slot, so the two representations of
// untouched stock differ by 7.6e-7 mm and gridsEqual calls them
// different grids. Snapshot pruning (dropping solid chunks at
// capture) needs the identity exact at every tier — the
// represented endpoint value is f32(topMm) (stockStats already
// compares against Math.fround(topMm) for the same reason).
describe("solid stock reads identically allocated or not (v426snapprune)", () => {
  test("tier 0 and tier 2 solid chunks read as unallocated at top 21.8", () => {
    const top = Math.fround(21.8);
    expect(top).not.toBe(21.8); // the crux: 21.8 is not f32-exact
    const g = createSimGrid(stock(21.8), 0.05, 400, 400);
    allocateChunk(g, 0, 0, 0);
    allocateChunk(g, 1, 0, 2);
    // Columns: chunk (0,0) tier 0, chunk (1,0) tier 2, chunk (1,1)
    // unallocated. Same local column in each.
    const colT0 = 10 * 400 + 10;
    const colT2 = 10 * 400 + 266;
    const colUn = 266 * 400 + 266;
    for (const col of [colT0, colT2, colUn]) {
      expect(gridEndpointValue(g, col, 0)).toBe(0);
      expect(gridEndpointValue(g, col, 1)).toBe(top);
      expect(gridEndpointValue(g, col, 2)).toBe(top); // empty slot lo
      expect(gridEndpointValue(g, col, 3)).toBe(0); // empty slot hi
      expect(gridColumnInterval(g, col, 0)).toEqual([0, top]);
      expect(gridColumnInterval(g, col, 1)).toEqual([top, 0]);
      expect(gridColumnTop(g, col)).toBe(top);
    }
  });
});

// v426snapprune M2: the solid predicate + snapshot clone.
// Whole-chunk exact init pattern at any tier; any single cut
// column keeps the chunk.
describe("isSolidChunk / cloneSimGridForSnapshot (v426snapprune)", () => {
  test("fresh chunks are solid at every tier, at f32-exact and inexact tops", () => {
    for (const topMm of [10, 21.8]) {
      for (const tier of [0, 1, 2, 3, 8] as const) {
        const g = createSimGrid(stock(topMm), 0.05, 400, 400);
        const c = allocateChunk(g, 0, 0, tier);
        expect(isSolidChunk(c, topMm)).toBe(true);
      }
    }
  });

  test("hostiles: one cut column anywhere keeps the chunk", () => {
    const topMm = 21.8;
    const mk = (tier: 0 | 1 | 2) => {
      const g = createSimGrid(stock(topMm), 0.05, 400, 400);
      return allocateChunk(g, 0, 0, tier);
    };
    const undercut = mk(2); // hi0 = top everywhere, one lo0 raised
    undercut.planes[0][12345] = 0.5;
    expect(isSolidChunk(undercut, topMm)).toBe(false);
    const slot1 = mk(2); // one filled higher slot
    slot1.planes[2][999] = 3;
    slot1.planes[3][999] = 5;
    expect(isSolidChunk(slot1, topMm)).toBe(false);
    const hairBelow = mk(1); // one hi0 a hair below top
    hairBelow.planes[1][42] = Math.fround(topMm) - 1e-4;
    expect(isSolidChunk(hairBelow, topMm)).toBe(false);
    const nan = mk(2);
    nan.planes[3][7] = NaN;
    expect(isSolidChunk(nan, topMm)).toBe(false);
    const tier0Cut = mk(0);
    tier0Cut.planes[0][CHUNK_COLUMNS - 1] = 9; // last column
    expect(isSolidChunk(tier0Cut, topMm)).toBe(false);
  });

  test("clone prunes solid chunks, keeps tiers, deep-copies cut chunks, source untouched", () => {
    const g = createSimGrid(stock(21.8), 0.05, 400, 400);
    allocateChunk(g, 0, 0, 2); // solid tier 2 -> pruned, tier kept
    const cut = allocateChunk(g, 1, 0, 1);
    cut.planes[1][100] = 5;
    allocateChunk(g, 0, 1, 0); // solid tier 0 -> pruned
    // chunk (1,1) unallocated stays unallocated
    const snap = cloneSimGridForSnapshot(g);
    expect(snap.chunks.map((c) => c !== null)).toEqual([false, true, false, false]);
    expect([...snap.tiers]).toEqual([2, 1, 0, 0]);
    expect(snap.chunks[1]!.planes[1][100]).toBe(5);
    // Deep copy: mutating the clone does not touch the source.
    snap.chunks[1]!.planes[1][100] = 1;
    expect(g.chunks[1]!.planes[1][100]).toBe(5);
    // Source still holds its solid chunks (capture is read-only).
    expect(g.chunks.map((c) => c !== null)).toEqual([true, true, true, false]);
    expect(snap.spare).toBeNull();
  });
});

describe("downsampleHeights (verifier: fine prepass grid -> stock grid)", () => {
  test("each stock column takes the max of its fine block", () => {
    // Fine 4x4 (row-major), stock 2x2, ratio 2: the max of each 2x2 block.
    const fine = new Float32Array([
      10, 9, 8, 7,
      6, 5, 4, 3,
      2, 1, 0, 10,
      9, 8, 7, 6,
    ]);
    const out = downsampleHeights(fine, 4, 4, 2, 2);
    expect(Array.from(out)).toEqual([10, 8, 9, 10]);
  });

  test("a ragged edge clamps the last block at the fine edge", () => {
    // Fine 5x5 -> stock 2x2: rx = round(5/2) = 3, so stock col 0
    // covers fine 0..2 and col 1 covers fine 3..4 (clamped).
    const fine = new Float32Array(25).fill(0);
    fine[2] = 5; // top of block (0,0)
    fine[4] = 7; // top of block (1,0)
    fine[22] = 3; // top of block (0,1)
    fine[24] = 9; // top of block (1,1)
    const out = downsampleHeights(fine, 5, 5, 2, 2);
    expect(Array.from(out)).toEqual([5, 7, 3, 9]);
  });

  test("identity when the grids agree (container: chosen pitch is the fine pitch)", () => {
    const fine = new Float32Array([10, 9, 8, 7]);
    expect(Array.from(downsampleHeights(fine, 2, 2, 2, 2))).toEqual([10, 9, 8, 7]);
  });
});
