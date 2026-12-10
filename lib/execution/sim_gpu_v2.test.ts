// execution/sim_gpu_v2.test.ts — V4.20 Slice 3: the v2 sweep kernel.
//
// §12.3 (flat Tier 0 agrees with the v1 kernel to the height
// bar — V4.12 retired bit-identity: the v2 kernel's w-form
// disc + banded DS + exact-touch clamps intentionally diverge
// from v1's direct-form f32 decisions; the oracle is the
// reference) + §12.1 (CPU↔GPU equivalence banded 0/0) on the r3 container, Tier 1
// two-sided + profiled equivalence on synthetic jobs, and the
// Tier 2 refusal (the interval kernel is Slice 5).
//
// Requires a computing Dawn adapter (lavapipe via
// mesa-vulkan-drivers on this VM). Each GPU test acquires a
// device and disposes it in a finally, or the test process hangs
// (dawn.test.ts).
//
// §12.2 NOTE (measured, not waived): the container v2 wall on
// lavapipe is ~7 s vs the v1's ~2 s — it REGRESSES vs the
// 1,928.74 ms anchor. The cause is the tile-major mapping's
// per-(thread, segment) segment reload, which is a broadcast on
// real GPU hardware but a per-lane gather on the llvmpipe CPU
// emulator (measured: the segmentCut math is ~0 s of the gap —
// variant A, stubbed cut, 7.5 s vs the full kernel 7–8 s; the
// loop + loads are 4.2 s, the shared RMW 3.3 s, both removed or
// reduced by the register accumulation + the bbox pre-check).
// The real-GPU measurement (Brandon's laptop) is the arbiter
// for the 500× bar; the lavapipe number is recorded here as an
// open measured outcome. The timing assertion below is a
// tripwire (v2 < 4× v1 in the same run), NOT the §12.2 bar.

import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { prepareSim, prepareSimGrid, simulateAll, simulateAllIntervals, simulateRangeIntervals } from "./sim.ts";
import { gridToHeights, cloneSimGrid } from "./sim_grid.ts";
import type { SimGrid } from "./sim_grid.ts";
import { runPrepass } from "./sim_prepass.ts";
import {
  buildSeekData, buildSeekDataFromManager, createSeekCache,
  gridsEqual, seekToAsync, seekToFromCheckpointAsync, sliceForMove,
} from "./sim_seek.ts";
import { createSliceManager, runAllSlicesAsync, stepSliceAsync } from "./sim_slices.ts";
import type { DeltaEntry, PackedDeltaEntries } from "./sim_slices.ts";
import { packedEntryAt } from "./sim_slices.ts";
import {
  GPU_SHADER_WGSL_V2, buildProfileTables, createGpuSliceEngine,
  simulateGpu,
} from "./sim_gpu_v2.ts";
import {
  simulateGpuV1, compareGrids, compareGridsBanded, GPU_MAX_CLUSTER,
} from "./sim_gpu.ts";
import { acquireDawn } from "./dawn.ts";
import { makeBallNose } from "../model/index.ts";
import type { ToolpathsIn } from "./moves.ts";

/** The r3 evidence job (SmallContainer). Read-only. */
const R3_JOB = "/home/hatch/workspace/v310r3-home/jobs/20261127-141856-real-container/job.json";

/** A synthetic job JSON (20×20×10 stock) — enough for
 * prepareSim. The tools are listed per test. */
function syntheticJob(
  operations: ToolpathsIn["operations"],
  tools: { id: string; kind: string; dia_mm: number; neck_dia_mm?: number; head_dia_mm?: number; head_height_mm?: number; head_bottom_mm?: number }[],
): Record<string, unknown> {
  const moves = operations.reduce((n, op) => n + op.moves.length, 0);
  return {
    parts: [{ z_top: 10 }],
    material: { thickness: 10 },
    suggested_material: { x: 20, y: 20, thickness: 10 },
    tool_plan: {
      chosen: "A",
      plans: [{ id: "A", tools }],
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

/** A sloped (dz ≠ 0) straight feed — the general path. */
function slopeOp(
  toolId: string, from: [number, number, number], to: [number, number, number],
): ToolpathsIn["operations"][number] {
  return {
    operation: "pocket", layer: "L1", tool_id: toolId,
    feed_mm_s: 10, plunge_mm_s: 5, spindle_rpm: 20000,
    pass: { kind: "rough", stepdown_index: null },
    side: "top",
    moves: [
      { t: "rapid", x: from[0], y: from[1], z: 15 },
      { t: "feed", x: from[0], y: from[1], z: from[2] },
      { t: "feed", x: to[0], y: to[1], z: to[2] },
      { t: "rapid", x: to[0], y: to[1], z: 15 },
    ],
  };
}

const FLAT_TOOLS = [
  { id: "EM3.00", kind: "endmill", dia_mm: 3 },
  { id: "EM6.35", kind: "endmill", dia_mm: 6.35 },
];

describe("v2 WGSL (static)", () => {
  test("one workgroup per tile, 256 threads, atomics confined to the staging buffer (§6.2)", () => {
    expect(GPU_SHADER_WGSL_V2).toContain("@compute");
    expect(GPU_SHADER_WGSL_V2).toContain("@workgroup_size(256)");
    expect(GPU_SHADER_WGSL_V2).toContain("dispatchTiles");
    expect(GPU_SHADER_WGSL_V2).toContain("segmentCut");
    // Slice 6 (§6.2): the staging buffer is the sweep's only
    // atomic — one atomic add per first-write (the entry
    // counter) + the bail-flag store. The per-segment cut loop
    // still has no atomics (no atomicMin, no shared RMW) — the
    // running hi/lo accumulate in registers.
    expect(GPU_SHADER_WGSL_V2).toContain("array<atomic<u32>>");
    expect(GPU_SHADER_WGSL_V2).toContain("atomicAdd(&staging[stagingBase]");
    expect(GPU_SHADER_WGSL_V2).toContain("atomicStore(&staging[stagingBase + 1u]");
    expect(GPU_SHADER_WGSL_V2).not.toContain("atomicMin");
  });

  test("the running hi/lo accumulate in registers (no per-segment shared RMW)", () => {
    expect(GPU_SHADER_WGSL_V2).toContain("var curHi: f32;");
    expect(GPU_SHADER_WGSL_V2).toContain("var curLo: f32;");
    // Slice 6 (§6.2): the accumulation is guarded, so the first
    // write of (column, endpoint) is recorded with its pre-slice
    // value — a no-op segment records nothing.
    expect(GPU_SHADER_WGSL_V2).toContain("} else if (cut < curHi) {");
    expect(GPU_SHADER_WGSL_V2).toContain("recordWrite(li, stagingBase, globalCol, 1u, curHi);");
    expect(GPU_SHADER_WGSL_V2).toContain("curHi = cut;");
    expect(GPU_SHADER_WGSL_V2).toContain("} else if (newLo > curLo) {");
    expect(GPU_SHADER_WGSL_V2).toContain("recordWrite(li, stagingBase, globalCol, 0u, curLo);");
    expect(GPU_SHADER_WGSL_V2).toContain("curLo = newLo;");
  });

  test("the interval kernel handles Tier 2+ (Slice 5, §4.6)", () => {
    // The T-slot band, the per-thread slot-need flags, and the
    // cross-section bindings are present; the Tier 2 early
    // return (Slice 3's refusal) is gone — a Tier 2+ chunk now
    // sweeps instead of refusing.
    expect(GPU_SHADER_WGSL_V2).toContain("tslotBand");
    expect(GPU_SHADER_WGSL_V2).toContain("needFlags");
    expect(GPU_SHADER_WGSL_V2).toContain("xsOffsets");
    expect(GPU_SHADER_WGSL_V2).toContain("xsData");
    expect(GPU_SHADER_WGSL_V2).not.toContain("if (tier >= 2u) { return; }");
  });
});

describe("profile tables (buildProfileTables)", () => {
  test("flat-only pre-pass: no tables, all offsets 0", () => {
    const prep = prepareSim(syntheticJob(
      [lineOp("EM3.00", 5, [2, 10], [18, 10])],
      FLAT_TOOLS,
    ));
    const pp = runPrepass(prep);
    const { tableOffsets, tables } = buildProfileTables(pp);
    expect(tables.length).toBe(0);
    expect(tableOffsets.length).toBe(pp.segments.count);
    expect([...tableOffsets].every((o) => o === 0)).toBe(true);
  });

  test("one ball-nose tool: one 256-entry table; same-R tools dedupe", () => {
    const ballTools = [
      { id: "BN6", kind: "ball-nose", dia_mm: 6 },
      { id: "BN6B", kind: "ball-nose", dia_mm: 6 },
    ];
    const prep = prepareSim(syntheticJob(
      [lineOp("BN6", 5, [2, 10], [18, 10]), lineOp("BN6B", 5, [10, 2], [10, 18])],
      ballTools,
    ));
    const pp = runPrepass(prep);
    const { tableOffsets, tables } = buildProfileTables(pp);
    expect(tables.length).toBe(256);
    // Both tools share the one table (same kind/param/R).
    expect(new Set([...tableOffsets])).toEqual(new Set([0]));
    // The table matches the analytic profile (entry 255 = the rim).
    const ball = makeBallNose(6);
    expect(tables[255]).toBeCloseTo(ball.heightAt(3), 6);
    expect(tables[0]).toBeCloseTo(0, 9);
  });

  test("different radii: separate tables", () => {
    const prep = prepareSim(syntheticJob(
      [
        lineOp("BN6", 5, [2, 10], [18, 10]),
        lineOp("BN12", 5, [10, 2], [10, 18]),
      ],
      [
        { id: "BN6", kind: "ball-nose", dia_mm: 6 },
        { id: "BN12", kind: "ball-nose", dia_mm: 12 },
      ],
    ));
    const pp = runPrepass(prep);
    const { tables } = buildProfileTables(pp);
    expect(tables.length).toBe(512);
  });
});

describe("container v2 vs v1 + oracle (§12.1, §12.3)", () => {
  test(
    "flat Tier 0 agrees with the v1 kernel to the height bar (§12.3, V4.12)",
    async () => {
      const job = JSON.parse(readFileSync(R3_JOB, "utf8")) as Record<string, unknown>;
      const handle = await acquireDawn();
      try {
        const v1 = await simulateGpuV1(prepareSim(job), handle.device);
        const v2 = await simulateGpu(prepareSim(job), handle.device);
        // Measured 3521 on lavapipe (v426r3gpupins §0): under the
        // B7 stock-top rule (6dddc6e) the stock top is the tallest
        // CUT part's z_top (9.5 mm), never the suggested thickness
        // (10 mm) the pre-B7 pin was measured at. Provenance record:
        // r3_gpu_segments_pin.test.ts.
        expect(v2.segments).toBe(3521);
        expect(v2.segments).toBe(v1.segments);
        expect(v2.heights.length).toBe(v1.heights.length);
        // V4.12: v2 is NO LONGER bit-identical to v1, by design.
        // The v2 kernel now uses the w-formulation discriminant
        // (the direct form's f32 error reaches 2.0 on long
        // segments), banded double-single membership decisions,
        // and the shared 1e-9 exact-touch clamps — while v1
        // keeps the direct-form f32 decisions. v1 is not the
        // reference (the oracle is — §12.1, which still holds);
        // the v2-vs-v1 bar is the height bar instead: banded
        // 0/0 at 0.1 mm and max abs diff under the 0.001 mm
        // delta-log bar. Measured on the container (B7 stock
        // top, v426r3gpupins): 9,337 columns differ, max
        // 1.04e-4 mm, none over 0.001 mm —
        // height noise in the last bits, no membership flips.
        const v1Prep = prepareSim(job);
        const raw12 = compareGrids(v2.heights, v1.heights);
        const banded12 = compareGridsBanded(
          v2.heights, v1.heights,
          v1Prep.grid.nx, v1Prep.grid.ny, 0.1,
        );
        expect(raw12.maxAbsDiffMm).toBeLessThan(0.001);
        expect(banded12.mismatched).toBe(0);
        expect(banded12.clusters).toBe(0);
        expect(banded12.maxCluster).toBe(0);
        // One dispatchWorkgroups call per WAVE, not per slice
        // (the staging fix wave-splits a slice so its staging
        // fits the binding limit: ceil(tiles / waveTileLimit)
        // waves per slice — 8 slices → N wave dispatches).
        // Equality with the no-bail wave count is also the
        // no-bails bar: a bail + redo would add dispatches.
        const ppWave = runPrepass(prepareSim(job));
        const probeHandle = createGpuSliceEngine(ppWave, handle.device);
        let expectedWaves = 0;
        for (const s of ppWave.slices) {
          let n = 0;
          for (const chunkIdx of s.dispatchChunks) {
            for (let t = 0; t < 256; t++) if (ppWave.bins.has(chunkIdx * 256 + t)) n++;
          }
          expectedWaves += Math.ceil(n / probeHandle.waveTileLimit);
        }
        probeHandle.dispose();
        expect(expectedWaves).toBeGreaterThan(8);
        expect(v2.dispatches).toBe(expectedWaves);
        expect(v2.sliceOutcomes?.length).toBe(8);
        expect(v2.finalTiers).toEqual({ "0": 104 });
        // The delta log (Slice 6): 2,873,935 entries × 16 B
        // (measured on lavapipe under the B7 stock top,
        // v426r3gpupins — the pre-B7 pin was masked behind the
        // segment pin above; the CPU log's count for this job).
        expect(v2.deltaLogBytes).toBe(45982960);
        console.log(
          `CONTAINER v2 vs v1: v1 ${v1.ms.toFixed(0)} ms / v2 ${v2.ms.toFixed(0)} ms ` +
            `(gpu ${v2.gpuMs?.toFixed(0)} ms, readback ${v2.readbackMs?.toFixed(0)} ms, ` +
            `${v2.dispatches} dispatches) — ${raw12.mismatches} columns differ, ` +
            `max ${raw12.maxAbsDiffMm.toExponential(2)} mm, banded 0/0`,
        );
        // Tripwire only (see the file header): the §12.2 lavapipe
        // bar (1,928.74 ms) is MISSED on this VM — recorded, not
        // waived. The bound is absolute (60 s), not a ratio: the
        // v1 wall on this shared-CPU VM varies 1.3–4.1 s run to
        // run, so a ratio tripwire would be flaky. The bound
        // rose from 15 s with the staging fix: the wave-split
        // pays 21 dispatches + a gather + a readback per wave
        // (vs 8 dispatches), and the extracted lavapipe under
        // shared-VM load runs ~37 s — the tripwire still
        // catches a real explosion, not a 2× drift.
        expect(v2.ms).toBeLessThan(60_000);
      } finally {
        handle.dispose();
      }
    },
    120_000,
  );

  test(
    "v2 vs the CPU oracle: banded 0/0 at tol 0.1 mm (§12.1)",
    async () => {
      const job = JSON.parse(readFileSync(R3_JOB, "utf8")) as Record<string, unknown>;
      const cpuPrep = prepareSim(job);
      simulateAll(cpuPrep);
      const handle = await acquireDawn();
      try {
        const v2 = await simulateGpu(prepareSim(job), handle.device);
        const raw = compareGrids(v2.heights, cpuPrep.grid.heights);
        const banded = compareGridsBanded(
          v2.heights, cpuPrep.grid.heights,
          cpuPrep.grid.nx, cpuPrep.grid.ny, 0.1,
        );
        console.log(
          `CONTAINER v2 vs CPU oracle: raw ${raw.mismatches} mismatches, ` +
            `max abs diff ${raw.maxAbsDiffMm} mm; banded survivors ${banded.mismatched} ` +
            `in ${banded.clusters} clusters, max cluster ${banded.maxCluster}`,
        );
        expect(raw.maxAbsDiffMm).toBeLessThan(0.001);
        expect(banded.mismatched).toBe(0);
        expect(banded.clusters).toBe(0);
        expect(banded.maxCluster).toBe(0);
      } finally {
        handle.dispose();
      }
    },
    120_000,
  );
});

describe("synthetic equivalence (Tier 1 + profiled)", () => {
  test(
    "two-sided Tier 1: v2 vs the interval oracle, banded 0/0",
    async () => {
      // A top slot + a bottom slot (cross). The bottom op's transit
      // gouges the columns it crosses — the oracle simulates the
      // same gouge, so the comparison still holds (sim_slices.test.ts).
      const job = syntheticJob(
        [
          lineOp("EM3.00", 5, [2, 10], [18, 10]),
          lineOp("EM6.35", 2, [10, 2], [10, 18], "bottom"),
        ],
        FLAT_TOOLS,
      );
      const oraclePrep = prepareSim(job);
      const { grid: oracleGrid } = simulateAllIntervals(oraclePrep);
      const oracleHeights = gridToHeights(oracleGrid);
      const handle = await acquireDawn();
      try {
        const v2 = await simulateGpu(prepareSim(job), handle.device);
        expect(v2.finalTiers).toEqual({ "1": 4 });
        const banded = compareGridsBanded(
          v2.heights, oracleHeights,
          oraclePrep.grid.nx, oraclePrep.grid.ny, 0.1,
        );
        expect(banded.mismatched).toBe(0);
        expect(banded.clusters).toBe(0);
        expect(banded.maxCluster).toBe(0);
        // The bottom slot actually cut: the column at the crossing
        // is raised from the bottom (lo0 > 0) — visible in the
        // heights only via the top... the oracle agrees, so the
        // banded check above is the assertion; the tier table
        // pins that Tier 1 was used.
      } finally {
        handle.dispose();
      }
    },
    60_000,
  );

  test(
    "ball-nose: v2 vs the interval oracle, banded 0/0 within the table error",
    async () => {
      const job = syntheticJob(
        [lineOp("BN6", 5, [2, 10], [18, 10])],
        [{ id: "BN6", kind: "ball-nose", dia_mm: 6 }],
      );
      const oraclePrep = prepareSim(job);
      const { grid: oracleGrid } = simulateAllIntervals(oraclePrep);
      const oracleHeights = gridToHeights(oracleGrid);
      const handle = await acquireDawn();
      try {
        const v2 = await simulateGpu(prepareSim(job), handle.device);
        const raw = compareGrids(v2.heights, oracleHeights);
        const banded = compareGridsBanded(
          v2.heights, oracleHeights,
          oraclePrep.grid.nx, oraclePrep.grid.ny, 0.1,
        );
        // The v2 profiled cut differs from the analytic oracle by
        // at most the §4.5 table error (0.1 mm).
        expect(raw.maxAbsDiffMm).toBeLessThanOrEqual(0.1);
        expect(banded.mismatched).toBe(0);
        expect(banded.clusters).toBe(0);
        expect(banded.maxCluster).toBe(0);
      } finally {
        handle.dispose();
      }
    },
    60_000,
  );

  test(
    "T-slot job sweeps through the interval kernel (Slice 5)",
    async () => {
      // Slice 4: this job refused with the named Tier 2 error
      // (the interval kernel did not exist yet). Slice 5: the
      // kernel sweeps it — the public simulateGpu path runs a
      // T-slot job to completion and matches the CPU interval
      // oracle banded 0/0.
      const job = syntheticJob(
        [
          lineOp("EM3.00", 5, [2, 10], [18, 10]),
          lineOp("TSLOT", 5, [2, 10], [18, 10]),
        ],
        [
          { id: "EM3.00", kind: "endmill", dia_mm: 3 },
          { id: "TSLOT", kind: "t-slot", dia_mm: 6, neck_dia_mm: 3, head_dia_mm: 6, head_height_mm: 2, head_bottom_mm: 1 },
        ],
      );
      const oraclePrep = prepareSim(job);
      const { grid: oracleGrid } = simulateAllIntervals(oraclePrep);
      const oracleHeights = gridToHeights(oracleGrid);
      const handle = await acquireDawn();
      try {
        const v2 = await simulateGpu(prepareSim(job), handle.device);
        const banded = compareGridsBanded(
          v2.heights, oracleHeights,
          oraclePrep.grid.nx, oraclePrep.grid.ny, 0.1,
        );
        expect(banded.mismatched).toBe(0);
        expect(banded.clusters).toBe(0);
        expect(banded.maxCluster).toBe(0);
        console.log(
          `TSLOT public path: simulateGpu sweeps the T-slot job, banded 0/0 vs the oracle`,
        );
      } finally {
        handle.dispose();
      }
    },
    60_000,
  );
});

describe("v2 delta log (§6.2, Slice 6)", () => {
  // Timeout 600 s (was 180 s): the full container GPU sim + oracle
  // comparison takes 229 s on lavapipe 24.0.5 (noble — the version
  // this VM's archive carries; 25.2.8 was a different generation),
  // over the 180 s the test was tuned for. The engine is correct;
  // the environment is slower. Measured Dec 1 2026.
  test("GPU staging entries match the CPU oracle's entries as sets (container)", async () => {
    const job = JSON.parse(readFileSync(R3_JOB, "utf8")) as Record<string, unknown>;
    const handle = await acquireDawn();
    try {
      const v2 = await simulateGpu(prepareSim(job), handle.device);
      const { data: cpuData } = buildSeekData(prepareSim(job));
      // The GPU log and the CPU log describe the same cutting:
      // per slice, the same (col, endpoint) SETS (the GPU
      // records tile-major, the CPU in sweep order — the order
      // within a slice is not significant), and the same old/new
      // heights within the float noise. The old/new are NOT
      // bit-identical: the GPU's segmentCut runs in f32 and the
      // CPU oracle's in f64, so they differ by 1 f32 ULP (~1e-6
      // mm at these heights — the same noise the banded
      // equivalence test tolerates at 0.1 mm). The bar is the
      // (col, endpoint) sets exactly equal and the heights
      // within 0.001 mm (1000× the observed ULP noise, 100×
      // inside the band).
      expect(v2.seekData).toBeDefined();
      const gpuData = v2.seekData!;
      expect(gpuData.slices.length).toBe(cpuData.slices.length);
      expect(gpuData.moves).toBe(cpuData.moves);
      expect(gpuData.tierDigest).toBe(cpuData.tierDigest);
      expect([...gpuData.tierTable]).toEqual([...cpuData.tierTable]);
      const packedByCol = (e: PackedDeltaEntries): Map<string, DeltaEntry> => {
        const m = new Map<string, DeltaEntry>();
        for (let k = 0; k < e.cols.length; k++) m.set(`${e.cols[k]}:${e.endpoints[k]}`, packedEntryAt(e, k));
        return m;
      };
      let totalGpu = 0, totalCpu = 0, maxOldDiff = 0, maxNewDiff = 0;
      for (let i = 0; i < gpuData.slices.length; i++) {
        const g = gpuData.slices[i];
        const c = cpuData.slices[i];
        totalGpu += g.entries.cols.length;
        totalCpu += c.entries.cols.length;
        const gByCol = packedByCol(g.entries);
        const cByCol = packedByCol(c.entries);
        expect([...gByCol.keys()].sort()).toEqual([...cByCol.keys()].sort());
        for (const [k, ge] of gByCol) {
          const ce = cByCol.get(k)!;
          maxOldDiff = Math.max(maxOldDiff, Math.abs(ge.old - ce.old));
          maxNewDiff = Math.max(maxNewDiff, Math.abs(ge.new - ce.new));
          expect(Math.abs(ge.old - ce.old)).toBeLessThanOrEqual(0.001);
          expect(Math.abs(ge.new - ce.new)).toBeLessThanOrEqual(0.001);
        }
      }
      expect(totalGpu).toBe(totalCpu);
      const logBytes = v2.deltaLogBytes;
      expect(logBytes).toBeDefined();
      expect(logBytes).toBe(totalGpu * 16);
      console.log(
        `GPU staging (container): ${totalGpu} entries, ${logBytes} bytes ` +
          `(${((logBytes ?? 0) / 1048576).toFixed(2)} MB) — (col, endpoint) sets match the CPU oracle, ` +
          `max old diff ${maxOldDiff.toExponential(2)} mm, max new diff ${maxNewDiff.toExponential(2)} mm`,
      );
    } finally {
      handle.dispose();
    }
  }, 600_000);

  // Timeout 600 s (was 180 s): same lavapipe-24.0.5 slowness as the
  // staging-entries test above (229 s measured for the full container
  // GPU sim). The seek test does the full sim plus forward/backward
  // seeks. Measured Dec 1 2026.
  test("GPU seek: slice boundary + mid-slice", async () => {
    // The GPU resimulator (handle.resimSlice) re-sims the
    // seek's at-most-one slice on the device; the whole-slice
    // applies/reverts come from the log. Two bars, because the
    // GPU and the CPU oracle differ by 1 f32 ULP (~1e-6 mm —
    // the same noise the banded equivalence test tolerates):
    // a slice-boundary seek is BIT-IDENTICAL to the GPU
    // engine's own grid at that boundary (GPU↔GPU — the log's
    // entries are the GPU's own post-slice values, so applying
    // them reproduces the engine's grid exactly); a mid-slice
    // seek is BANDED 0/0 vs the CPU oracle's fresh sim at the
    // same move (GPU↔CPU — the resimulator lands on the right
    // heights within the band).
    const job = JSON.parse(readFileSync(R3_JOB, "utf8")) as Record<string, unknown>;
    const handle = await acquireDawn();
    try {
      const prep = prepareSim(job, null);
      const pp = runPrepass(prep);
      const gpuHandle = createGpuSliceEngine(pp, handle.device);
      try {
        const manager = createSliceManager(prep, pp, gpuHandle.engine);
        // Drive the engine slice by slice, snapshotting the
        // GPU's grid at each slice boundary (the boundary
        // reference for the bit-identical bar).
        const boundaryGrids: SimGrid[] = [cloneSimGrid(manager.grid)];
        let outcome;
        while ((outcome = await stepSliceAsync(manager)) !== null) {
          await gpuHandle.readbackGrid();
          boundaryGrids.push(cloneSimGrid(manager.grid));
        }
        expect(manager.sliceOutcomes.length).toBe(pp.slices.length);
        const data = buildSeekDataFromManager(prep, pp, manager);
        const cache = createSeekCache(4);
        const resim = async (grid: SimGrid, startMove: number, endMove: number): Promise<void> => {
          await gpuHandle.resimSlice(grid, sliceForMove(data, startMove), startMove, endMove);
        };
        const total = data.moves;
        const { nx, ny } = prep.grid;
        // Slice boundaries (the ends of slices 3 and 6, plus 0
        // and the end) — bit-identical to the engine's snapshots.
        for (const si of [0, 3, 6, pp.slices.length]) {
          const target = si === 0 ? 0 : si === pp.slices.length ? total : data.slices[si - 1].endMove;
          const { grid, state, report } = await seekToFromCheckpointAsync(data, prep, cache, target, resim);
          expect(state.move).toBe(target);
          expect(report.targetMove).toBe(target);
          expect(gridsEqual(grid, boundaryGrids[si])).toBe(true);
          console.log(
            `GPU seek to boundary ${target} (slice ${si}): ${report.resimulatedMoves} moves re-simulated, ` +
              `${report.appliedSlices} applied, ${report.revertedSlices} reverted — bit-identical to the engine`,
          );
        }
        // Mid-slice (the middle of slice 5) — banded 0/0 vs
        // the CPU oracle's fresh sim at the same move, in both
        // directions: forward from the nearest checkpoint
        // (applies whole slices, then re-sims the target
        // slice's prefix on the GPU) and backward from the end
        // (reverts whole slices, then re-sims the prefix).
        const mid = Math.floor((data.slices[5].startMove + data.slices[5].endMove) / 2);
        const freshMid = prepareSimGrid(prep);
        simulateRangeIntervals(freshMid, prep.flat, prep.tools, 0, mid);
        const freshMidHeights = gridToHeights(freshMid);
        const checkMid = (grid: SimGrid, label: string, report: { resimulatedMoves: number; appliedSlices: number; revertedSlices: number }) => {
          const banded = compareGridsBanded(gridToHeights(grid), freshMidHeights, nx, ny, 0.1);
          expect(banded.mismatched).toBe(0);
          expect(banded.clusters).toBe(0);
          console.log(
            `GPU seek to mid-slice ${mid} (${label}): ${report.resimulatedMoves} moves re-simulated, ` +
              `${report.appliedSlices} applied, ${report.revertedSlices} reverted — banded 0/0 vs the oracle`,
          );
        };
        const fwd = await seekToFromCheckpointAsync(data, prep, cache, mid, resim);
        expect(fwd.state.move).toBe(mid);
        checkMid(fwd.grid, "forward from checkpoint", fwd.report);
        // Backward: seek to the end first (the grid + state at
        // the end), then seekToAsync back to mid-slice.
        const atEnd = await seekToFromCheckpointAsync(data, prep, cache, total, resim);
        expect(atEnd.state.move).toBe(total);
        // seekToAsync mutates the grid + state in place and
        // returns only the report.
        const backReport = await seekToAsync(data, prep, atEnd.grid, atEnd.state, mid, resim);
        expect(atEnd.state.move).toBe(mid);
        expect(backReport.revertedSlices).toBeGreaterThan(0);
        checkMid(atEnd.grid, "backward from the end", backReport);
      } finally {
        gpuHandle.dispose();
      }
    } finally {
      handle.dispose();
    }
  }, 600_000);
});

describe("double-single edge agreement (V4.12)", () => {
  test("edge-exact EM0.50 columns agree exactly GPU vs CPU (fast + general + endpoint tangent)", async () => {
    // The Kookabus failing geometry, shrunk to a 20×20 stock at
    // (380, 30): the EM0.50's sloped profile moves run
    // axis-aligned to the grid, so whole runs of columns sit
    // exactly on the tool edge (disc ≈ 0 / q² = R² / ta = 1).
    // The 12 endpoint-tangent columns below are 3-4-5 triangles
    // off the segment ends (|q| = 0.25 exactly in f64, with the
    // along-segment offset −0.2 — not a multiple of the f32 ulp
    // at x ~ 389, so the f32 q²/disc/ta carry ±5e-6 noise and the
    // OLD kernel flips 6 of the 12 to uncut: op1 (389.025, ±)
    // q²−R² = +5.34e-6, op3 (398.225, ±) +5.34e-6/+4.19e-6,
    // op2 p1-end ta32 = 1.00000429, op2 p0-end tb32 = −3.87e-6).
    // The DS kernel must cut all 12, and the per-slice entry
    // sets must match the CPU oracle exactly — the Kookabus
    // proof target, on a small job.
    const tools = [{ id: "EM0.50", kind: "endmill", dia_mm: 0.5 }];
    const job = syntheticJob([
      // Fast path, vertical run (the Kookabus move 70133 shape).
      lineOp("EM0.50", 5, [389.225, 39.125], [389.225, 34.525]),
      // General path, sloped vertical run.
      slopeOp("EM0.50", [382.225, 44.125, 8], [382.225, 39.525, 6]),
      // Fast path, horizontal run.
      lineOp("EM0.50", 7, [382.025, 32.275], [398.025, 32.275]),
    ], tools);
    const bounds = { x_min: 380, x_max: 400, y_min: 30, y_max: 50 };
    const prep = prepareSim(job, bounds);
    // The tangent columns must be column centres on a 0.05 grid.
    expect(prep.grid.x0).toBe(380);
    expect(prep.grid.y0).toBe(30);
    expect(prep.pitch.pitch_mm).toBe(0.05);
    expect(prep.grid.nx).toBe(400);
    expect(prep.grid.ny).toBe(400);
    const handle = await acquireDawn();
    try {
      const v2 = await simulateGpu(prep, handle.device);
      const oraclePrep = prepareSim(job, bounds);
      const { grid: oracleGrid } = simulateAllIntervals(oraclePrep);
      const oracleHeights = gridToHeights(oracleGrid);
      const nx = prep.grid.nx;
      // Column-centre lookup: (x−x0)/pitch − 0.5 is an integer
      // for a centre, up to float dust — round, never floor (a
      // floor flips at exact .5 boundaries, e.g. y=44.275 maps
      // to row 284 instead of 285).
      const hAt = (h: Float32Array, x: number, y: number) => {
        const i = Math.round((x - prep.grid.x0) / prep.pitch.pitch_mm - 0.5);
        const j = Math.round((y - prep.grid.y0) / prep.pitch.pitch_mm - 0.5);
        return h[j * nx + i];
      };
      // The 12 tangent columns, with the height their segment
      // cuts them to (op1 z=5; op2 p1-end z=6, p0-end z=8;
      // op3 z=7). Both sides must cut all 12 — a single flip
      // is a 5 mm height error on that column, not band noise.
      const tangent: [number, number, number][] = [
        [389.025, 34.375, 5], [389.025, 39.275, 5],
        [389.425, 34.375, 5], [389.425, 39.275, 5],
        [382.025, 39.375, 6], [382.425, 39.375, 6],
        [382.025, 44.275, 8], [382.425, 44.275, 8],
        [381.825, 32.125, 7], [381.825, 32.425, 7],
        [398.225, 32.125, 7], [398.225, 32.425, 7],
      ];
      for (const [x, y, z] of tangent) {
        expect(hAt(v2.heights, x, y)).toBeCloseTo(z, 6);
        expect(hAt(oracleHeights, x, y)).toBeCloseTo(z, 6);
      }
      // The cut sets are exactly equal, and the heights agree to
      // 1e-4 mm. The height residual is the PRE-EXISTING f32
      // cut-height noise, not DS error: on the sloped general
      // path the kernel computes z(ta) in f32 from f32-rounded
      // inputs (at x ~ 382 the centre/endpoint rounding is
      // ~2e-5 mm, so ta carries ~5e-6 and z ~1.2e-5 — measured
      // max 1.24e-5 on this job, all on op2's sloped segment).
      // The DS paths decide MEMBERSHIP only; the heights stay
      // f32 by design. 1e-4 is 1000× inside the 0.1 mm banded
      // bar and 10× inside the 0.001 mm delta-log old/new bar.
      let cutGpu = 0, cutCpu = 0, setDiff = 0, maxHDiff = 0;
      for (let k = 0; k < v2.heights.length; k++) {
        const gCut = v2.heights[k] < 10;
        const cCut = oracleHeights[k] < 10;
        if (gCut) cutGpu++;
        if (cCut) cutCpu++;
        if (gCut !== cCut) setDiff++;
        maxHDiff = Math.max(maxHDiff, Math.abs(v2.heights[k] - oracleHeights[k]));
      }
      expect(setDiff).toBe(0);
      expect(cutGpu).toBe(cutCpu);
      expect(maxHDiff).toBeLessThanOrEqual(1e-4);
      // The per-slice entry sets match exactly (the container
      // delta-log test's bar, on this job).
      const { data: cpuData } = buildSeekData(prepareSim(job, bounds));
      expect(v2.seekData).toBeDefined();
      const gpuData = v2.seekData!;
      expect(gpuData.slices.length).toBe(cpuData.slices.length);
      let totalGpu = 0, totalCpu = 0;
      for (let i = 0; i < gpuData.slices.length; i++) {
        const g = gpuData.slices[i];
        const c = cpuData.slices[i];
        totalGpu += g.entries.cols.length;
        totalCpu += c.entries.cols.length;
        const keys = (e: PackedDeltaEntries) => {
          const s = new Set<string>();
          for (let k = 0; k < e.cols.length; k++) s.add(`${e.cols[k]}:${e.endpoints[k]}`);
          return s;
        };
        expect([...keys(g.entries)].sort()).toEqual([...keys(c.entries)].sort());
      }
      expect(totalGpu).toBe(totalCpu);
      console.log(
        `DS edge agreement: ${tangent.length} tangent columns cut on both sides, ` +
          `cut sets ${cutGpu}/${cutCpu} identical, max height diff ${maxHDiff.toExponential(2)} mm, ` +
          `${totalGpu} log entries identical as sets`,
      );
    } finally {
      handle.dispose();
    }
  }, 180_000);
});
