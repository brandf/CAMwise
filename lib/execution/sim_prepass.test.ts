// execution/sim_prepass.test.ts — V4.20 §5.1 + §4.3: the pre-pass
// (seeding, pitch choice, segment bins, slice list).

import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { prepareSim } from "./sim.ts";
import {
  runPrepass, enumerateSegments, packSegmentsV2, buildSliceList,
  GPU_SEGMENT_BYTES_V2, SLICE_CUT_SECONDS, TILES_PER_CHUNK_SIDE,
} from "./sim_prepass.ts";
import { packSegments } from "./sim_gpu.ts";
import {
  allocatedChunkCount, allocatedColumns, tierSummary,
} from "./sim_grid.ts";
import { CHUNK_COLS } from "./sim_grid.ts";
import type { ToolpathsIn } from "./moves.ts";

/** The r3 evidence job (SmallContainer) — the same input the
 * spike probe + dawn.test.ts measured. Read-only. */
const R3_JOB = "/home/hatch/workspace/v310r3-home/jobs/20261127-141856-real-container/job.json";
/** The bench container job (test/container.step), in-repo. */
const BENCH_CONTAINER_JOB = "docs-v4/bench/runs/jobs/container/job.json";

/** A synthetic job JSON (20×20×10 stock, one plan, flat tools +
 * a T-slot) — enough for prepareSim. */
function syntheticJob(operations: ToolpathsIn["operations"]): Record<string, unknown> {
  const moves = operations.reduce((n, op) => n + op.moves.length, 0);
  return {
    parts: [{ z_top: 10 }],
    material: { thickness: 10 },
    suggested_material: { x: 20, y: 20, thickness: 10 },
    tool_plan: {
      chosen: "A",
      plans: [{
        id: "A",
        tools: [
          { id: "EM3.00", kind: "endmill", dia_mm: 3 },
          { id: "EM6.35", kind: "endmill", dia_mm: 6.35 },
          { id: "TSLOT", kind: "t-slot", dia_mm: 6, neck_dia_mm: 3, head_dia_mm: 6, head_height_mm: 2, head_bottom_mm: 1 },
        ],
      }],
    },
    toolpaths: {
      version: 1, plan: "A", clearance_z_mm: 15,
      operations,
      skipped: [],
      stats: { operations: operations.length, moves, rapid: 0, feed: moves, arc: 0 },
    },
  };
}

function lineOp(
  toolId: string, z: number, from: [number, number], to: [number, number],
  side: "top" | "bottom" = "top",
): ToolpathsIn["operations"][number] {
  const transitZ = side === "top" ? 15 : -5;
  return {
    operation: "pocket", layer: "L1", tool_id: toolId,
    feed_mm_s: 10, plunge_mm_s: 5, spindle_rpm: 20000,
    pass: { kind: "rough", stepdown_index: null },
    side,
    moves: [
      { t: "rapid", x: from[0], y: from[1], z: transitZ },
      { t: "feed", x: from[0], y: from[1], z },
      { t: "feed", x: to[0], y: to[1], z },
      { t: "rapid", x: to[0], y: to[1], z: transitZ },
    ],
  };
}

describe("seed tiers (§5.1)", () => {
  test("top-only job seeds every touched chunk Tier 0", () => {
    const prep = prepareSim(syntheticJob([lineOp("EM6.35", 5, [2, 10], [18, 10])]));
    const pp = runPrepass(prep);
    expect(pp.pitchMm).toBe(0.05);
    expect(tierSummary(pp.grid)).toEqual({ "0": 4 });
    expect(pp.seedReasons.every((r) => r === "top")).toBe(true);
    expect(allocatedChunkCount(pp.grid)).toBeGreaterThan(0);
    expect(allocatedChunkCount(pp.grid)).toBeLessThanOrEqual(4);
  });

  test("bottom-side cuts seed the touched chunks Tier 1", () => {
    const prep = prepareSim(syntheticJob([
      lineOp("EM6.35", 5, [2, 10], [18, 10], "top"),
      lineOp("EM6.35", 2, [10, 2], [10, 18], "bottom"),
    ]));
    const pp = runPrepass(prep);
    // The bottom slot runs down the middle (x=10): the chunks it
    // touches seed Tier 1 with reason "bottom".
    expect(pp.seedTiers.some((t) => t === 1)).toBe(true);
    expect(pp.seedReasons.some((r) => r === "bottom")).toBe(true);
    // The seed is a lower bound: no chunk seeds above Tier 1 here.
    expect(Math.max(...pp.seedTiers)).toBe(1);
    // The touched chunks are allocated at their seeded tier.
    for (let c = 0; c < pp.grid.chunks.length; c++) {
      const chunk = pp.grid.chunks[c];
      if (chunk) expect(chunk.tier === pp.seedTiers[c]).toBe(true);
    }
  });

  test("re-entrant tool moves seed the touched chunks Tier 2", () => {
    const prep = prepareSim(syntheticJob([
      lineOp("EM3.00", 5, [2, 10], [18, 10]),
      lineOp("TSLOT", 5, [2, 10], [18, 10]),
    ]));
    const pp = runPrepass(prep);
    expect(pp.seedTiers.some((t) => t === 2)).toBe(true);
    expect(pp.seedReasons.some((r) => r === "reentrant")).toBe(true);
    expect(Math.max(...pp.seedTiers)).toBe(2);
  });
});

describe("pitch choice (§5.1 + §8.3)", () => {
  test("a dense pack coarsens by exact doubling and stays under the cap", () => {
    // A raster of 20 horizontal slots across a 4×8 sheet
    // (2438×1219 mm): at 0.05 mm the intersected fine chunks are
    // ~3,800 — over the 381-chunk cap (25M columns) — so the pitch
    // must double at least once, by exact doubling only.
    const ops: ToolpathsIn["operations"] = [];
    for (let k = 0; k < 20; k++) {
      const y = 60 + k * 60;
      ops.push(lineOp("EM6.35", 5, [10, y], [2428, y]));
    }
    const job: Record<string, unknown> = {
      parts: [{ z_top: 10 }],
      material: { thickness: 10 },
      suggested_material: { x: 2438, y: 1219, thickness: 10 },
      tool_plan: {
        chosen: "A",
        plans: [{ id: "A", tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35 }] }],
      },
      toolpaths: {
        version: 1, plan: "A", clearance_z_mm: 15,
        operations: ops,
        skipped: [],
        stats: { operations: ops.length, moves: ops.length * 4, rapid: 0, feed: ops.length * 4, arc: 0 },
      },
    };
    const prep = prepareSim(job);
    const pp = runPrepass(prep);
    expect(pp.finePitchMm).toBe(0.05);
    expect(pp.pitchMm).toBeGreaterThan(0.05);
    // Exact doubling only.
    expect(Math.log2(pp.pitchMm / 0.05) % 1).toBe(0);
    // Allocated columns under the cap.
    expect(allocatedColumns(pp.grid)).toBeLessThanOrEqual(25_000_000);
    // The fine pass saw far more chunks than the cap allows.
    expect(pp.fineChunksIntersected * 65_536).toBeGreaterThan(25_000_000);
  });
});

describe("segment bins (§4.3)", () => {
  test("r3 container: bins cover every segment, in cut order, bbox-tight", () => {
    const job = JSON.parse(readFileSync(R3_JOB, "utf8")) as Record<string, unknown>;
    const prep = prepareSim(job);
    const pp = runPrepass(prep);
    // The v2 packer agrees with the v1 packer on a top-only job.
    // 3521 measured on this job under the B7 stock-top rule
    // (stock top = tallest CUT part's z_top 9.5, never the
    // suggested 10 — 6dddc6e); the pre-B7 pin counted the
    // rapids/helical-arc heads above 9.5 as segments too.
    // dawn.test.ts / sim_gpu_v2.test.ts still carry the pre-B7
    // pin for this job — a separate slice (v426v414pins §4).
    expect(pp.segments.count).toBe(3521);
    expect(packSegments(prep, 0, prep.flat.moves.length).count).toBe(3521);
    // Every segment appears in at least one bin; the bins are in
    // cut order within each tile (checked without per-pair
    // expects — the full set is 273k pairs).
    const seen = new Set<number>();
    let ordered = true;
    for (const list of pp.bins.values()) {
      for (let k = 0; k < list.length; k++) {
        seen.add(list[k]);
        if (k > 0 && list[k] <= list[k - 1]) ordered = false;
      }
    }
    expect(ordered).toBe(true);
    expect(seen.size).toBe(pp.segments.count);
    // The pair count is the measured number (the spec's ~63k is
    // the lowered-writes/256 lower bound, not the bbox pair
    // count — the bbox bins run ~4× that; see the report).
    expect(pp.binPairCount).toBeGreaterThan(63_000);
    expect(pp.binPairCount).toBeLessThan(2_000_000);
    // Every binned (chunk, tile, segment) triple is real: the
    // segment's inflated bbox intersects the tile (checked on a
    // deterministic sample — the full set is 273k triples).
    const dv = new DataView(pp.segments.bytes.buffer);
    let checked = 0;
    let pairNo = 0;
    for (const [key, list] of pp.bins) {
      const chunkIdx = Math.floor(key / 256);
      const tileIdx = key % 256;
      const ccx = chunkIdx % pp.grid.chunksX;
      const ccy = Math.floor(chunkIdx / pp.grid.chunksX);
      const tx = tileIdx % TILES_PER_CHUNK_SIDE;
      const ty = Math.floor(tileIdx / TILES_PER_CHUNK_SIDE);
      const ti0 = ccx * CHUNK_COLS + tx * TILES_PER_CHUNK_SIDE;
      const ti1 = ti0 + TILES_PER_CHUNK_SIDE - 1;
      const tj0 = ccy * CHUNK_COLS + ty * TILES_PER_CHUNK_SIDE;
      const tj1 = tj0 + TILES_PER_CHUNK_SIDE - 1;
      for (const seg of list) {
        pairNo++;
        if (pairNo % 251 !== 0) continue;
        const o = seg * GPU_SEGMENT_BYTES_V2;
        const i0 = dv.getUint32(o + 36, true);
        const i1 = dv.getUint32(o + 40, true);
        const j0 = dv.getUint32(o + 44, true);
        const j1 = dv.getUint32(o + 48, true);
        expect(i0).toBeLessThanOrEqual(ti1);
        expect(i1).toBeGreaterThanOrEqual(ti0);
        expect(j0).toBeLessThanOrEqual(tj1);
        expect(j1).toBeGreaterThanOrEqual(tj0);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  test("bench container: pair count is measured, not the spec estimate", () => {
    const job = JSON.parse(readFileSync(BENCH_CONTAINER_JOB, "utf8")) as Record<string, unknown>;
    const prep = prepareSim(job);
    const pp = runPrepass(prep);
    // 5613 measured on the bench fixture in the tree: the
    // Nov-27 generation (293 moves, cli 2.0.0, no FACING
    // layers). The V4.14-era pins were measured on regenerated
    // jobs (lead-in fix, then facing moves) that never became
    // the bench fixture — docs-v4/bench/runs/ is gitignored and
    // the canonical fixture stayed Nov-27 (envelopepin §4.3;
    // sim_prepass_pin.test.ts guards the provenance record).
    // A deliberate fixture regeneration must re-measure this
    // pin and that record together.
    expect(pp.segments.count).toBe(5613);
    // Measured 1,073,957 pairs (4.3 MB) — the bbox bins run ~17×
    // the spec's lowered-writes/256 lower bound (63k) on this job,
    // whose straight moves are long. The bins are bigger than the
    // segment buffer (471 KB at 84 B/segment) — see the report:
    // capsule-tight binning is a Slice 3 measurement-driven
    // optimization, not a Slice 2 change.
    expect(pp.binPairCount).toBeGreaterThan(500_000);
    expect(pp.binPairCount).toBeLessThan(2_000_000);
  });
});

describe("slice list (§9.4)", () => {
  test("r3 container: slices cover all moves, contiguously, ~30 s each", () => {
    const job = JSON.parse(readFileSync(R3_JOB, "utf8")) as Record<string, unknown>;
    const prep = prepareSim(job);
    const pp = runPrepass(prep);
    expect(pp.slices.length).toBeGreaterThan(1);
    expect(pp.slices[0].startMove).toBe(0);
    expect(pp.slices[pp.slices.length - 1].endMove).toBe(prep.flat.moves.length);
    for (let s = 0; s < pp.slices.length; s++) {
      const slice = pp.slices[s];
      expect(slice.index).toBe(s);
      if (s + 1 < pp.slices.length) {
        expect(pp.slices[s + 1].startMove).toBe(slice.endMove);
        // Every slice but the last spans ≥ 30 s of move time
        // (the last slice is the remainder).
        expect(slice.endTimeS - slice.startTimeS).toBeGreaterThanOrEqual(SLICE_CUT_SECONDS - 1e-9);
      }
      // The dispatch set is non-empty and sorted.
      expect(slice.dispatchChunks.length).toBeGreaterThan(0);
      for (let k = 1; k < slice.dispatchChunks.length; k++) {
        expect(slice.dispatchChunks[k]).toBeGreaterThan(slice.dispatchChunks[k - 1]);
      }
    }
    // The dispatch sets cover every intersected chunk.
    const dispatched = new Set(pp.slices.flatMap((s) => s.dispatchChunks));
    expect(dispatched.size).toBe(allocatedChunkCount(pp.grid));
  });

  test("buildSliceList: a one-move job is one slice", () => {
    const prep = prepareSim(syntheticJob([lineOp("EM6.35", 5, [2, 10], [18, 10])]));
    const slices = buildSliceList(prep.flat);
    expect(slices.length).toBe(1);
    expect(slices[0].startMove).toBe(0);
    expect(slices[0].endMove).toBe(prep.flat.moves.length);
  });
});

describe("v2 segment packing (§5.2)", () => {
  test("tier requirement, side, and move index ride in the reserved words", () => {
    const prep = prepareSim(syntheticJob([
      lineOp("EM6.35", 5, [2, 10], [18, 10], "top"),
      lineOp("TSLOT", 5, [2, 10], [18, 10]),
    ]));
    const pp = runPrepass(prep);
    const dv = new DataView(pp.segments.bytes.buffer);
    // The packed bbox matches the enumeration's bbox (one
    // enumeration, indexed — not one per segment).
    const recs = enumerateSegments(prep.flat, prep.tools, {
      pitchMm: pp.pitchMm, x0: prep.stock.x_min, y0: prep.stock.y_min,
      nx: pp.grid.nx, ny: pp.grid.ny, topMm: prep.stock.top_mm,
    }, 0, prep.flat.moves.length);
    expect(recs.length).toBe(pp.segments.count);
    let sawTier2 = false;
    let sawTop = false;
    for (let s = 0; s < pp.segments.count; s++) {
      const o = s * GPU_SEGMENT_BYTES_V2;
      const tier = dv.getUint32(o + 52, true);
      const side = dv.getUint32(o + 56, true);
      const move = dv.getUint32(o + 60, true);
      expect(tier).toBeLessThanOrEqual(2);
      expect(side).toBeLessThanOrEqual(1);
      expect(move).toBeLessThan(prep.flat.moves.length);
      if (tier === 2) sawTier2 = true;
      if (side === 0) sawTop = true;
      expect(dv.getUint32(o + 36, true)).toBe(recs[s].i0);
      expect(dv.getUint32(o + 40, true)).toBe(recs[s].i1);
    }
    expect(sawTier2).toBe(true);
    expect(sawTop).toBe(true);
  });

  test("packSegmentsV2 of an empty enumeration is empty", () => {
    expect(packSegmentsV2([]).count).toBe(0);
    expect(packSegmentsV2([]).bytes.length).toBe(0);
  });
});
