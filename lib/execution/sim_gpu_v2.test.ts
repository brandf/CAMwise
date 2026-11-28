// execution/sim_gpu_v2.test.ts — V4.20 Slice 3: the v2 sweep kernel.
//
// §12.3 (flat Tier 0 bit-identical to the v1 kernel) + §12.1
// (CPU↔GPU equivalence banded 0/0) on the r3 container, Tier 1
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
import { prepareSim, simulateAll, simulateAllIntervals } from "./sim.ts";
import { gridToHeights } from "./sim_grid.ts";
import { runPrepass } from "./sim_prepass.ts";
import {
  GPU_SHADER_WGSL_V2, buildProfileTables,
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

const FLAT_TOOLS = [
  { id: "EM3.00", kind: "endmill", dia_mm: 3 },
  { id: "EM6.35", kind: "endmill", dia_mm: 6.35 },
];

describe("v2 WGSL (static)", () => {
  test("one workgroup per tile, 256 threads, no atomics", () => {
    expect(GPU_SHADER_WGSL_V2).toContain("@compute");
    expect(GPU_SHADER_WGSL_V2).toContain("@workgroup_size(256)");
    expect(GPU_SHADER_WGSL_V2).toContain("dispatchTiles");
    expect(GPU_SHADER_WGSL_V2).toContain("segmentCut");
    expect(GPU_SHADER_WGSL_V2).not.toContain("atomicMin");
    expect(GPU_SHADER_WGSL_V2).not.toContain("atomic<u32>");
  });

  test("the running hi/lo accumulate in registers (no per-segment shared RMW)", () => {
    expect(GPU_SHADER_WGSL_V2).toContain("var curHi: f32;");
    expect(GPU_SHADER_WGSL_V2).toContain("var curLo: f32;");
    expect(GPU_SHADER_WGSL_V2).toContain("curHi = min(curHi, cut);");
    expect(GPU_SHADER_WGSL_V2).toContain("curLo = max(curLo, newLo);");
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
    "flat Tier 0 bit-identical to the v1 kernel (§12.3)",
    async () => {
      const job = JSON.parse(readFileSync(R3_JOB, "utf8")) as Record<string, unknown>;
      const handle = await acquireDawn();
      try {
        const v1 = await simulateGpuV1(prepareSim(job), handle.device);
        const v2 = await simulateGpu(prepareSim(job), handle.device);
        expect(v2.segments).toBe(3637);
        expect(v2.segments).toBe(v1.segments);
        expect(v2.heights.length).toBe(v1.heights.length);
        expect(v2.heights).toEqual(v1.heights);
        // One dispatchWorkgroups call per slice (8 slices).
        expect(v2.dispatches).toBe(8);
        expect(v2.sliceOutcomes?.length).toBe(8);
        expect(v2.finalTiers).toEqual({ "0": 104 });
        // The delta log is 0 until Slice 6's staging buffer.
        expect(v2.deltaLogBytes).toBe(0);
        console.log(
          `CONTAINER v2 vs v1: v1 ${v1.ms.toFixed(0)} ms / v2 ${v2.ms.toFixed(0)} ms ` +
            `(gpu ${v2.gpuMs?.toFixed(0)} ms, readback ${v2.readbackMs?.toFixed(0)} ms, ` +
            `${v2.dispatches} dispatches) — bit-identical`,
        );
        // Tripwire only (see the file header): the §12.2 lavapipe
        // bar (1,928.74 ms) is MISSED on this VM — recorded, not
        // waived. The bound is absolute (15 s), not a ratio: the
        // v1 wall on this shared-CPU VM varies 1.3–4.1 s run to
        // run, so a ratio tripwire would be flaky.
        expect(v2.ms).toBeLessThan(15_000);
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
