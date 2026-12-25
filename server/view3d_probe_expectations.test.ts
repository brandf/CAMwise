// server/view3d_probe_expectations.test.ts — view3d probe page
// expectations derived from the job (v428view3dpagerefresh,
// Round 11 residual of v428view3dparity).
//
// Measured on base v4 d348b462 (deep TMPDIR, --keep-home):
// run-view3d-probe reaches Chrome, verdict 28 pass / 11 fail
// rc=11. Every fail decomposed against the job it planned
// (1919 moves / 15 ops / 10 layers, parts P01 z_top 9.5 +
// P02 z_top 8, suggested material 160x90x10, material null,
// chosen plan A total 811 s = 13:31.0 incl. 2 tool changes,
// min cutting-move z 0):
//   1. moves pin 217            -> stale (job 1919)
//   2. layers pin 8             -> stale (job 10, planes 10)
//   3. scrub Move 101/217       -> stale denominator (101/1919)
//   4. clamp z1 pin 10          -> stale: boxes z1 9.5 = B7 stock
//      top (tallest CUT part; suggested 10 never sets the board,
//      lib/execution/stock_top.ts); x/y/w/d match job exactly
//   5. timeline plan total pin 7:35.6 -> stale (13:31.0, above)
//   6. seek-0 stock top pin 10  -> stale, same B7 adjudication
//      (uncut min height 9.5)
//   7. seek-217 final pin 0.5   -> stale index + height (217 is
//      mid-job, min height 5; final is move 1919, min z 0)
//   8. backend pin gpu          -> stale environment pin: the
//      SwiftShader adapter is below GPU_V2_MIN_STORAGE_BUFFERS
//      (lib/execution/dawn.ts), so the honest labelled CPU
//      fallback ran; expecting gpu here fails a correct label
//   9. sim.chunks field         -> stale field (simInfo now
//      slices/entries/bytes; measured slices 8, entries
//      3494899, bytes 55918736 ~16 B/entry)
//  10. progressive waitingAtFrontier never observed -> probe
//      observation race (250 ms poll vs ~0.4 s blocking CPU
//      slices at 32x); the driver state itself is unit-proven
//      (lib/view/progplay.test.ts) and the held-seek state is
//      synchronously parked, so the page must record it there
//  11. gpu-fallback final stock -> same stale 217/0.5 as 7
// No real rendering/product defect in the 11: every observed
// value matches the job's own truth. The fix derives each
// expectation from the job (and, for backend, the adapter
// limit) at probe time — never a blind re-pin, never a weaker
// check.
//
// M2 shape this leg pins:
//   - server/view3d-probe-expectations.js derives moves (stats
//     cross-checked against the operations sum), layers, B7
//     stock top, plan-total label, final/mid seek heights, and
//     the expected backend from job + adapter limit; the probe
//     page loads it (via the test proxy) and uses it.
//   - Hostile: a mutated expectation / mutated job still
//     mismatches BY NAME (derivation is not tautological).
//   - Census: no stale pin (217 moves, 8 layers, stock-top 10,
//     7:35.6, sim.chunks) survives in the probe page; the GPU
//     storage-buffer minimum in the expectations module matches
//     dawn.ts, and the pitch pin matches BASE_PITCH_MM.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test server/view3d_probe_expectations.test.ts
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SERVER = import.meta.dir;
const REPO = join(SERVER, "..");

type Expectations = {
  moves: number;
  statsMoves: number | null;
  operations: number;
  layers: number;
  stockTopMm: number;
  planTotalLabel: string | null;
  finalMove: number;
  finalMinHeightMm: number;
  midMove: number;
  scrubIndex: number;
  expectedBackend: "cpu" | "gpu";
  gpuMinStorageBuffers: number;
};
type Module = {
  deriveView3dProbeExpectations: (
    job: Record<string, unknown>,
    adapterMaxStorageBuffers: number | null,
  ) => Expectations;
  expectationMismatches: (
    exp: Expectations,
    observed: Partial<Expectations>,
  ) => string[];
  GPU_V2_MIN_STORAGE_BUFFERS: number;
};

async function loadModule(): Promise<Module> {
  const mod = await import("./view3d-probe-expectations.js");
  return (mod.default ?? mod) as Module;
}

/** A synthetic job with the container job's shape but small,
 * hand-checkable numbers (never the container's own pins). */
function syntheticJob(): Record<string, unknown> {
  return {
    parts: [
      { name: "P01_P01", z_top: 9.5 },
      { name: "P02_P02", z_top: 8 },
      { name: "P03_P03", z_top: 40 }, // uncut: no layer in plan
    ],
    layers: [
      { layer: "P01_P01__POCKET", part: "P01_P01", operation: "pocket" },
      { layer: "P02_P02__PROFILE", part: "P02_P02", operation: "profile" },
    ],
    material: null,
    suggested_material: { x: 160, y: 90, thickness: 10 },
    tool_plan: {
      chosen: "A",
      plans: [
        {
          id: "A",
          total_seconds: 811,
          cutting_seconds: 211,
          change_seconds: 600,
          tool_changes: 2,
          layers: [
            { layer: "P01_P01__POCKET" },
            { layer: "P02_P02__PROFILE" },
          ],
        },
      ],
    },
    toolpaths: {
      stats: { moves: 5, operations: 2 },
      operations: [
        {
          operation: "pocket",
          moves: [
            { t: "rapid", x: 0, y: 0, z: 14.5 },
            { t: "feed", x: 1, y: 1, z: 5 },
            { t: "feed", x: 2, y: 1, z: 5 },
          ],
        },
        {
          operation: "profile",
          moves: [
            { t: "feed", x: 3, y: 1, z: 0 },
            { t: "rapid", x: 3, y: 1, z: 14.5 },
          ],
        },
      ],
    },
  };
}

describe("view3d probe expectations derived from the job (v428view3dpagerefresh)", () => {
  test("derives moves/layers/stock-top/plan/seek from the job itself", async () => {
    const m = await loadModule();
    const exp = m.deriveView3dProbeExpectations(syntheticJob(), 10);
    expect(exp.moves).toBe(5);
    expect(exp.operations).toBe(2);
    expect(exp.layers).toBe(2);
    // B7: tallest CUT part 9.5; suggested 10 and uncut 40 ignored.
    expect(exp.stockTopMm).toBe(9.5);
    expect(exp.planTotalLabel).toBe("plan total 13:31.0 incl. 2 tool changes");
    expect(exp.finalMove).toBe(5);
    expect(exp.finalMinHeightMm).toBe(0);
    // Mid seek: a move count whose prefix cutting min is strictly
    // between final and stock top (here after move 2, min z 5).
    expect(exp.midMove).toBeGreaterThan(0);
    expect(exp.midMove).toBeLessThan(exp.finalMove);
    expect(exp.scrubIndex).toBeLessThan(exp.moves);
    // Adapter below the v2 minimum -> honest CPU fallback expected.
    expect(exp.expectedBackend).toBe("cpu");
    const gpuExp = m.deriveView3dProbeExpectations(
      syntheticJob(),
      m.GPU_V2_MIN_STORAGE_BUFFERS,
    );
    expect(gpuExp.expectedBackend).toBe("gpu");
    const noAdapter = m.deriveView3dProbeExpectations(syntheticJob(), null);
    expect(noAdapter.expectedBackend).toBe("cpu");
  });

  test("explicit material thicker than the tallest cut part sets the stock top", async () => {
    const m = await loadModule();
    const job = syntheticJob();
    job.material = { x: 160, y: 90, thickness: 12 };
    expect(m.deriveView3dProbeExpectations(job, null).stockTopMm).toBe(12);
  });

  test("hostile: a mutated expectation mismatches by name", async () => {
    const m = await loadModule();
    const exp = m.deriveView3dProbeExpectations(syntheticJob(), 10);
    const observed = { ...exp };
    expect(m.expectationMismatches(exp, observed)).toEqual([]);
    const mutated = { ...exp, moves: exp.moves + 1, stockTopMm: 10 };
    const names = m.expectationMismatches(mutated, observed);
    expect(names).toContain("moves");
    expect(names).toContain("stockTopMm");
    // Mutating the JOB changes the derivation, so the original
    // observation no longer matches it — not tautological.
    const job2 = syntheticJob();
    (job2.toolpaths as any).operations[0].moves.push({
      t: "feed", x: 9, y: 9, z: 1,
    });
    (job2.toolpaths as any).stats.moves = 6;
    const exp2 = m.deriveView3dProbeExpectations(job2, 10);
    expect(exp2.moves).toBe(6);
    expect(m.expectationMismatches(exp2, observed)).toContain("moves");
  });

  test("census: probe page carries no stale pin and uses the derivation", () => {
    const page = readFileSync(join(SERVER, "view3d-probe.html"), "utf8");
    const code = page.replace(/<!--[\s\S]*?-->/g, "");
    expect(code).not.toContain("217");
    expect(code).not.toContain("7:35.6");
    expect(code).not.toContain("sim.chunks");
    expect(code).not.toContain("layerObjects === 8");
    expect(code).toContain("view3d-probe-expectations.js");
    expect(code).toContain("deriveView3dProbeExpectations");
    const proxy = readFileSync(join(SERVER, "test-e2e-proxy.ts"), "utf8");
    expect(proxy).toContain("view3d-probe-expectations.js");
  });

  test("census: GPU minimum and pitch pin match their sources", async () => {
    const m = await loadModule();
    const dawn = readFileSync(join(REPO, "lib/execution/dawn.ts"), "utf8");
    const dawnMin = /GPU_V2_MIN_STORAGE_BUFFERS = (\d+)/.exec(dawn);
    expect(dawnMin).not.toBeNull();
    expect(m.GPU_V2_MIN_STORAGE_BUFFERS).toBe(Number(dawnMin![1]));
    const sim = readFileSync(join(REPO, "lib/execution/sim.ts"), "utf8");
    const basePitch = /BASE_PITCH_MM = ([\d.]+)/.exec(sim);
    expect(basePitch).not.toBeNull();
    const page = readFileSync(join(SERVER, "view3d-probe.html"), "utf8");
    expect(page).toContain(`pitchMm === ${basePitch![1]}`);
  });
});
