// execution/sim_verify_kernel.test.ts — V4.20 Slice 7: the verifier kernel (§7).
//
// The verifier checks a FINISHED sim against the job without
// re-running the whole sweep. These tests run both halves:
//   - the host-only integrity checks (no GPU): a flipped height
//     in the grid or the log, a wrong tier, a mismatched backend,
//     a stale digest, a broken checkpoint list — each fails with
//     its named error;
//   - the GPU compare + probe kernels: good sims pass (the r3
//     container, the Slice 5 T-slot cases, a two-sided Tier 1
//     job), a tampered sim fails with sim_mismatch and the right
//     reason.
// The F-maps the tests build come from the JOB's moves, never
// from the sim's own values (an F read off the sim would make
// the checks trivially true — §7.1). Two builders:
//   - moveBasedF: the top floor / bottom ceiling from the flat
//     cuts (rasteriseCapsule + sampleMove, the same rasterizer
//     sim_verify.ts uses for its layer F). Used for the container
//     and the two-sided job (flat tools only).
//   - tslotF: the tiered slot maps for the T-slot jobs, from the
//     union of the cuts per column (order-independent: the stock
//     minus the union of the removed intervals). The T-slot
//     head band is [z+1, z+3] for a level move; for a vertical
//     (plunge) move the band is the SWEPT union [zMin+1, zMax+3]
//     over the move (defect (a) fixed, oracle + kernel +
//     builder together). Rapids are included — the sim
//     simulates them like any other move, so a plunge that
//     crosses stock cuts; a segment whose removed interval is
//     entirely above the stock (lo >= topMm) is skipped.
// Requires a computing Dawn adapter (lavapipe via
// mesa-vulkan-drivers on this VM). Each GPU test acquires a
// device and disposes it in a finally, or the test process hangs
// (dawn.test.ts).

import { describe, test, expect } from "bun:test";
import { existsSync, readFileSync, rmSync, cpSync } from "node:fs";
import { join } from "node:path";
import { prepareSim, prepareSimGrid, simulateAllIntervals, arcStepDeg } from "./sim.ts";
import type { PreparedSim } from "./sim.ts";
import {
  cloneSimGrid, createSimGrid, gridColumnInterval, gridToHeights, tierSummary,
} from "./sim_grid.ts";
import type { SimGrid } from "./sim_grid.ts";
import { runPrepass } from "./sim_prepass.ts";
import type { PrepassResult } from "./sim_prepass.ts";
import {
  buildSeekData, buildSeekDataFromManager, createSeekState,
  gridsEqual, seekTo, tierDigestFor,
} from "./sim_seek.ts";
import type { SeekData } from "./sim_seek.ts";
import { createSliceManager, runAllSlicesAsync } from "./sim_slices.ts";
import { clonePackedEntries } from "./sim_slices.ts";
import {
  VERIFY_SHADER_WGSL, VERIFY_MISMATCH_HI_FLOOR,
  VERIFY_MISMATCH_LIMIT, VERIFY_PROBE_MISMATCH_LIMIT,
  buildTieredF, buildSimSection, verifySimIntegrity, verifySim, verifyOutWords,
  fPlaneCountForTier,
} from "./sim_verify_kernel.ts";
import type { VerifyProbe } from "./sim_verify_kernel.ts";
import { simVerifyEnvelope, rasteriseCapsule } from "./sim_verify.ts";
import { toolpathsSha256 } from "./toolpaths_hash.ts";
import { sampleMove } from "./moves.ts";
import { createGpuSliceEngine } from "./sim_gpu_v2.ts";
import { compareGrids, compareGridsBanded, simulateGpuV1 } from "./sim_gpu.ts";
import { acquireDawn } from "./dawn.ts";
import { backendLabelForAdapter } from "./compute.ts";
import { adapterLabel } from "./sim_gpu.ts";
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

const TSLOT_TOOLS = [
  { id: "EM3.00", kind: "endmill", dia_mm: 3 },
  { id: "TSLOT", kind: "t-slot", dia_mm: 6, neck_dia_mm: 3, head_dia_mm: 6, head_height_mm: 2, head_bottom_mm: 1 },
];

/** The tiered F from the flat cuts (move-based, §7.1): the top
 * floor is the min z of the top-side moves at each column (the
 * capsule radius is the tool's radius); the bottom ceiling is
 * the max z of the bottom-side moves (the tool tip is the top
 * of a bottom cut). Rapids are included — the sim simulates
 * them like any other move (sim.ts), so a sweep-fidelity F
 * must too; a rapid that crosses stock is a JOB defect, and
 * catching it belongs to V4.12's layer-based F (which is built
 * from the intended layers, not the moves), not to this
 * sweep check. Arcs are sampled at arcStepDeg — the SAME rule
 * the sim uses (sim.ts: "the SIM and the VERIFIER both use
 * this rule, so the verifier's capsule rasterisation samples
 * exactly the chords the sim swept"). A finer step (1°) is
 * WRONG here, not just wasteful: the finer chords follow the
 * arc more closely, so they sit up to a sagitta OUTSIDE the
 * sim's chords — and the sim's chords cut a thin band on the
 * INNER side the finer chords miss (measured: 1,359
 * container columns, up to 0.013 mm outside the 1° capsules,
 * exactly the 3.5° sagitta for the Ø46 mm outline). Flat
 * tools only — a T-slot move's head band is not a top cut
 * (tslotF handles it). */
function moveBasedF(prep: PreparedSim): { topFloor: Float32Array; bottomCeil: Float32Array } {
  const n = prep.grid.nx * prep.grid.ny;
  const topFloor = new Float32Array(n).fill(prep.grid.topMm);
  const bottomCeil = new Float32Array(n).fill(prep.grid.topMm);
  for (const move of prep.flat.moves) {
    const op = prep.flat.operations[move.opIndex];
    // The capsule radius is the tool PROFILE's radius (the
    // resolved ToolProfile the sim sweeps with) — NOT
    // op.toolDiaMm/2: the job rounds the diameter to 2
    // decimals (EM3.17's op.toolDiaMm is 3.17 but its profile
    // radius is 1.5875, dia 3.175 = 1/8 in), and the 0.0025 mm
    // difference misses edge columns (measured: all 213
    // remaining container mismatches were EM3.17 arc edges,
    // excess ≤ 0.0025 mm).
    const R = prep.tools.get(op.toolId)?.radiusMm ?? (op.toolDiaMm ?? 0) / 2;
    if (R <= 0) continue;
    // Arcs: the sim's own step (arcStepDeg) — the chords must
    // coincide with the sim's, not approximate the arc better.
    // Straight moves (feed or rapid): exact, no widening.
    // A move that cannot cut is skipped: a top move entirely
    // above the stock (min z >= topMm) and a bottom move
    // entirely below it (max z <= 0) — rasterising the latter
    // would drag the bottom ceiling below 0 and fail every
    // column it covers (the sim skips it outright).
    const pts = move.t === "arc" && move.radius != null
      ? sampleMove(move, arcStepDeg(move.radius, prep.grid.pitchMm))
      : sampleMove(move);
    // A ramping TOP move (dz != 0) must be subdivided: the
    // sim's cut at a column is the tip z where the tool covers
    // that column (envelopeMin), not the move's endpoint z —
    // using the whole move's min z for the entire capsule
    // assigns the plunge depth to columns the tool only grazed
    // at clearance (measured: the container's op8 ramp 10.5→7
    // left the F at 7 where the sim holds 10, failing a probe
    // by 3 mm). Each piece's z change is ≤ 0.05 mm (half the
    // 0.1 mm tol), so the per-piece endpoint z is the sim's
    // envelopeMin to within tol. Level moves (dz = 0) take one
    // piece. A BOTTOM move is NOT subdivided: its ceiling is
    // the move's max z (the top of the plunge), and taking the
    // per-piece max with mode "min" would drag the ceiling
    // down to the plunge's bottom (measured: the two-sided
    // test's vertical bottom plunge dragged bottomCeil to
    // ~0 and failed 22,076 columns). Over-stating a bottom
    // ceiling (the whole move's max z) is safe for the compare
    // (lo ≤ ceil + tol passes); under-stating it is a false
    // failure.
    const grid = prep.grid;
    if (op.side === "bottom") {
      const z = Math.max(move.start.z, move.end.z);
      if (z <= 0) continue;
      rasteriseCapsule(grid, bottomCeil, pts, R, z, null, "min");
    } else {
      for (let k = 0; k + 1 < pts.length; k++) {
        const a = pts[k], b = pts[k + 1];
        const pieces = Math.max(1, Math.ceil(Math.abs(b.z - a.z) / 0.05));
        for (let p = 0; p < pieces; p++) {
          const t0 = p / pieces, t1 = (p + 1) / pieces;
          const seg = [
            { x: a.x + (b.x - a.x) * t0, y: a.y + (b.y - a.y) * t0, z: a.z + (b.z - a.z) * t0 },
            { x: a.x + (b.x - a.x) * t1, y: a.y + (b.y - a.y) * t1, z: a.z + (b.z - a.z) * t1 },
          ];
          const z = Math.min(seg[0].z, seg[1].z);
          if (z >= grid.topMm) continue;
          rasteriseCapsule(grid, topFloor, seg, R, z, null, "min");
        }
      }
    }
  }
  return { topFloor, bottomCeil };
}

/** The distance from a point to a segment (for the union
 * builder's per-column cut test — the column center is cut when
 * it is within the tool radius of the segment). */
function distToSegment(px: number, py: number, x0: number, y0: number, x1: number, y1: number): number {
  const dx = x1 - x0, dy = y1 - y0;
  const dd = dx * dx + dy * dy;
  let t = dd < 1e-18 ? 0 : ((px - x0) * dx + (py - y0) * dy) / dd;
  t = Math.max(0, Math.min(1, t));
  const qx = x0 + dx * t, qy = y0 + dy * t;
  return Math.hypot(px - qx, py - qy);
}

/** The tiered F for a T-slot job, from the union of the cuts per
 * column (order-independent). The cuts are: the flat top cuts
 * (the EM slot, [z, topMm] within the tool radius of the path)
 * and the T-slot head bands ([z+1, z+3] within the head radius
 * of the path; for a vertical plunge the swept union
 * [zMin+1, zMax+3] over the move — defect (a) fixed).
 * Rapids are included (the sim simulates them like any other
 * move); a segment whose removed interval is entirely above
 * the stock (lo >= topMm) cuts nothing and is skipped.
 * The remaining pieces (stock minus the union, in Z order) are
 * the slots; floor[s] is the bottom of the removed interval
 * directly above piece s (topMm when the piece reaches the
 * stock top) and ceil[s] is the top of the removed interval
 * directly below piece s (topMm when nothing was removed
 * below). Empty slots carry floor 0 / ceil topMm (the
 * empty-slot rule). Returns the TieredF inputs: the top floor,
 * the bottom ceiling, and the per-chunk slot maps. */
function tslotF(prep: PreparedSim): {
  topFloor: Float32Array;
  bottomCeil: Float32Array;
  tier2: Map<number, { floors: Float32Array[]; ceils: Float32Array[] }>;
} {
  const { nx, ny, pitchMm: pitch, x0, y0, topMm } = prep.grid;
  const n = nx * ny;
  const topFloor = new Float32Array(n).fill(topMm);
  const bottomCeil = new Float32Array(n).fill(topMm);
  // Per column: the removed intervals (the union of the cuts).
  const removed: [number, number][][] = Array.from({ length: n }, () => []);
  for (const move of prep.flat.moves) {
    if (move.t !== "feed" && move.t !== "arc" && move.t !== "rapid") continue;
    const op = prep.flat.operations[move.opIndex];
    const tool = prep.tools.get(op.toolId);
    const isTslot = tool?.kind === "t-slot";
    const pts = sampleMove(move);
    for (let k = 0; k + 1 < pts.length; k++) {
      const p0 = pts[k], p1 = pts[k + 1];
      // The cut's XY footprint radius + removed Z interval.
      // A level or a vertical (plunge) segment alike: the band
      // is the head's swept union over the move — [min(z)+hb,
      // max(z)+ht] — which is [z+hb, z+ht] for a level move.
      let R: number;
      let lo: number, hi: number;
      if (isTslot) {
        R = (tool!.headRadiusMm ?? 3);
        lo = Math.min(p0.z, p1.z) + (tool!.headBottomMm ?? 1);
        hi = Math.max(p0.z, p1.z) + (tool!.headTopMm ?? 3);
      } else {
        R = (op.toolDiaMm ?? 0) / 2;
        if (R <= 0) continue;
        if (op.side === "bottom") continue; // the T-slot jobs are top-side only
        lo = Math.min(p0.z, p1.z);
        hi = topMm;
      }
      // Entirely above the stock: the sim's sweep returns early
      // there, so the segment removes nothing.
      if (lo >= topMm) continue;
      // The columns in the segment's bbox.
      const xLo = Math.min(p0.x, p1.x) - R, xHi = Math.max(p0.x, p1.x) + R;
      const yLo = Math.min(p0.y, p1.y) - R, yHi = Math.max(p0.y, p1.y) + R;
      const i0 = Math.max(0, Math.floor((xLo - x0) / pitch - 0.5));
      const i1 = Math.min(nx - 1, Math.floor((xHi - x0) / pitch - 0.5));
      const j0 = Math.max(0, Math.floor((yLo - y0) / pitch - 0.5));
      const j1 = Math.min(ny - 1, Math.floor((yHi - y0) / pitch - 0.5));
      for (let j = j0; j <= j1; j++) {
        const cy = y0 + (j + 0.5) * pitch;
        for (let i = i0; i <= i1; i++) {
          const cx = x0 + (i + 0.5) * pitch;
          if (distToSegment(cx, cy, p0.x, p0.y, p1.x, p1.y) > R) continue;
          removed[j * nx + i].push([lo, hi]);
        }
      }
    }
  }
  // The pieces per column (stock minus the union, in Z order) +
  // the per-slot floor/ceiling maps (grid-wide, per slot index).
  // The chunk depth is the max piece count over its columns.
  const pieces: [number, number][][] = new Array(n);
  for (let c = 0; c < n; c++) {
    const ivs = removed[c].slice().sort((a, b) => a[0] - b[0]);
    const merged: [number, number][] = [];
    for (const [lo, hi] of ivs) {
      const last = merged[merged.length - 1];
      if (last && lo <= last[1]) {
        if (hi > last[1]) last[1] = hi;
      } else {
        merged.push([lo, hi]);
      }
    }
    const ps: [number, number][] = [];
    let at = 0;
    for (const [lo, hi] of merged) {
      if (lo > at) ps.push([at, lo]);
      at = Math.max(at, hi);
    }
    if (at < topMm) ps.push([at, topMm]);
    pieces[c] = ps;
    if (ps.length) topFloor[c] = ps[ps.length - 1][1];
    // The bottom ceiling stays topMm: the T-slot jobs have no
    // bottom-side cut, so nothing was removed below the bottom
    // piece (the bottom piece always starts at 0 here).
  }
  // The per-chunk slot maps: floors[s] / ceils[s] grid-wide,
  // keyed by chunk index; depth = the chunk's max piece count.
  const tier2 = new Map<number, { floors: Float32Array[]; ceils: Float32Array[] }>();
  const chunksX = Math.ceil(nx / 256), chunksY = Math.ceil(ny / 256);
  for (let cy = 0; cy < chunksY; cy++) {
    for (let cx = 0; cx < chunksX; cx++) {
      const idx = cy * chunksX + cx;
      let depth = 0;
      for (let lj = 0; lj < 256; lj++) {
        const j = cy * 256 + lj;
        if (j >= ny) break;
        for (let li = 0; li < 256; li++) {
          const i = cx * 256 + li;
          if (i >= nx) break;
          depth = Math.max(depth, pieces[j * nx + i].length);
        }
      }
      if (depth < 2) continue;
      const floors: Float32Array[] = [];
      const ceils: Float32Array[] = [];
      for (let s = 0; s < depth; s++) {
        floors.push(new Float32Array(n).fill(0));
        ceils.push(new Float32Array(n).fill(topMm));
      }
      for (let lj = 0; lj < 256; lj++) {
        const j = cy * 256 + lj;
        if (j >= ny) break;
        for (let li = 0; li < 256; li++) {
          const i = cx * 256 + li;
          if (i >= nx) break;
          const c = j * nx + i;
          const ps = pieces[c];
          // The removed intervals, merged, for the floor/ceiling
          // lookup: floor[s] is the bottom of the removed
          // interval directly above piece s; ceil[s] is the top
          // of the removed interval directly below piece s.
          const ivs = removed[c].slice().sort((a, b) => a[0] - b[0]);
          const merged: [number, number][] = [];
          for (const [lo, hi] of ivs) {
            const last = merged[merged.length - 1];
            if (last && lo <= last[1]) {
              if (hi > last[1]) last[1] = hi;
            } else {
              merged.push([lo, hi]);
            }
          }
          for (let s = 0; s < depth; s++) {
            if (s >= ps.length) continue; // empty slot: floor 0 / ceil topMm
            const [plo, phi] = ps[s];
            // The removed interval directly above the piece:
            // the first merged interval whose bottom is >= phi.
            let floor = topMm;
            for (const [lo, hi] of merged) {
              if (lo >= phi - 1e-9) { floor = lo; break; }
            }
            // The removed interval directly below the piece:
            // the last merged interval whose top is <= plo.
            let ceil = topMm;
            for (const [lo, hi] of merged) {
              if (hi <= plo + 1e-9) ceil = hi;
            }
            floors[s][c] = floor;
            ceils[s][c] = ceil;
          }
        }
      }
      tier2.set(idx, { floors, ceils });
    }
  }
  return { topFloor, bottomCeil, tier2 };
}

/** The verify leg's pre-pass (v424gpueight M2): the prepass the GPU
 * sim verify leg runs on. `coarse` runs it at the job's own stock
 * pitch (prep.pitch.pitch_mm — the pitch the stored CPU sim record
 * already uses, sim.pitch_mm) instead of the finest prepass pitch,
 * so a wide sheet like eight_parts (580x110 mm) verifies at the
 * pitch it was planned at: 5800x1100 @ 0.1 mm, 138,053 bin pairs
 * (vs 11600x2200 @ 0.05 mm, 475,670) — measured 3.1x faster
 * end-to-end (diag 150 s -> 49 s). The stock pitch is an exact
 * doubling of the fine pitch (0.05 -> 0.1 for eight_parts), which
 * runPrepass's forcePitchMm hook requires. Only the eight_parts
 * leg opts in; every other job keeps the fine prepass, so their
 * tier pins do not move. */
function verifyLegPrepass(prep: PreparedSim, coarse: boolean): PrepassResult {
  if (!coarse) return runPrepass(prep);
  return runPrepass(prep, { forcePitchMm: prep.pitch.pitch_mm });
}

/** Drive the v2 GPU engine directly (the simulateGpu path, but
 * keeping the grid + the log instead of just the heights).
 * Read-only on the job object. */
async function runGpuDirect(job: Record<string, unknown>, device: GPUDevice, opts: { coarseVerifyPitch?: boolean } = {}): Promise<{
  prep: PreparedSim;
  grid: SimGrid;
  seekData: SeekData;
  dispatches: number;
  bails: number;
  /** The expected wave count (§6.2 — one dispatch per wave,
   * ceil(tiles / waveTileLimit) per slice; an empty slice pays
   * zero waves, not one). */
  expectedWaves: number;
}> {
  const prep = prepareSim(job);
  const pp = verifyLegPrepass(prep, opts.coarseVerifyPitch ?? false);
  const handle = createGpuSliceEngine(pp, device);
  try {
    const manager = createSliceManager(prep, pp, handle.engine);
    await runAllSlicesAsync(manager);
    await device.queue.onSubmittedWorkDone();
    await handle.readbackGrid();
    const data = buildSeekDataFromManager(prep, pp, manager);
    let expectedWaves = 0;
    for (const s of pp.slices) {
      let n = 0;
      for (const chunkIdx of s.dispatchChunks) {
        for (let t = 0; t < 256; t++) if (pp.bins.has(chunkIdx * 256 + t)) n++;
      }
      expectedWaves += Math.ceil(n / handle.waveTileLimit);
    }
    return { prep, grid: manager.grid, seekData: data, dispatches: handle.dispatches(), bails: handle.bails(), expectedWaves };
  } finally {
    handle.dispose();
  }
}

/** The backend label for a Dawn device on this VM (llvmpipe ->
 * "lavapipe", else "dawn"). */
function backendFor(device: GPUDevice): "lavapipe" | "dawn" | "browser-webgpu" {
  return backendLabelForAdapter(adapterLabel(device), "dawn");
}

/** The CPU oracle pair (module scope — shared by the §7.4
 * describe and the verifySim (GPU) describe): the CPU oracle
 * sim + the delta log built from it, sought to the end, and
 * asserted equal to a fresh oracle sim. The CPU path has no
 * bail/re-run, so the log reproduces the grid exactly. */
function cpuSim(job: Record<string, unknown>): { prep: PreparedSim; grid: SimGrid; seekData: SeekData } {
  const prep = prepareSim(job);
  const { data } = buildSeekData(prep);
  const grid = prepareSimGrid(prep);
  grid.tiers.set(data.tierTable);
  const state = createSeekState();
  seekTo(data, prep, grid, state, data.moves);
  expect(state.move).toBe(data.moves);
  const { grid: fresh } = simulateAllIntervals(prep);
  expect(gridsEqual(grid, fresh)).toBe(true);
  return { prep, grid, seekData: data };
}

describe("verifier WGSL (static)", () => {
  test("one module, two entry points: compare (one workgroup per tile) + probes (one thread per probe)", () => {
    expect(VERIFY_SHADER_WGSL).toContain("@compute");
    expect(VERIFY_SHADER_WGSL).toContain("@workgroup_size(256)");
    expect(VERIFY_SHADER_WGSL).toContain("fn compare(");
    expect(VERIFY_SHADER_WGSL).toContain("fn probes(");
    expect(VERIFY_SHADER_WGSL).toContain("dispatchTiles");
    expect(VERIFY_SHADER_WGSL).toContain("workgroupBarrier()");
    // The mismatch list is bounded (K entries) and the result is
    // one small struct + two bounded lists, read back with one
    // mapAsync — the kernel never writes past its bound.
    expect(VERIFY_SHADER_WGSL).toContain("mismatchLimit");
    expect(VERIFY_SHADER_WGSL).toContain("probeMismatchLimit");
    expect(VERIFY_SHADER_WGSL).toContain("atomicMax(&outWords[1]");
    // The three check rules: hi below floor (kind 0), lo above
    // ceiling (kind 1), lo below ceiling / roof pin (kind 2).
    expect(VERIFY_SHADER_WGSL).toContain("recordMismatch(col, hi, floor, 0u)");
    expect(VERIFY_SHADER_WGSL).toContain("recordMismatch(col, lo, ceil, 1u)");
    expect(VERIFY_SHADER_WGSL).toContain("recordMismatch(col, lo, ceil, 2u)");
  });

  test("the out buffer holds the header + both bounded lists", () => {
    expect(verifyOutWords()).toBe(8 + VERIFY_MISMATCH_LIMIT * 4 + VERIFY_PROBE_MISMATCH_LIMIT * 3);
    expect(verifyOutWords() * 4).toBe(17232);
  });
});

describe("buildTieredF", () => {
  test("Tier 0: one floor plane; Tier 1: floor + ceiling; Tier 2+: floors then ceilings per slot", () => {
    const job = syntheticJob(
      [lineOp("EM3.00", 5, [2, 10], [18, 10])],
      FLAT_TOOLS,
    );
    const prep = prepareSim(job);
    const { grid } = simulateAllIntervals(prep);
    expect(tierSummary(grid)).toEqual({ "0": 4 });
    const { topFloor, bottomCeil } = moveBasedF(prep);
    const f = buildTieredF(grid, topFloor, bottomCeil);
    expect(f.chunks.length).toBe(grid.chunks.length);
    for (let c = 0; c < grid.chunks.length; c++) {
      // The slot (y 8.5–11.5) touches only the two lower chunks;
      // the upper two are unallocated (null in both the grid and
      // the F — they read as solid stock).
      if (!grid.chunks[c]) {
        expect(f.chunks[c]).toBeNull();
      } else {
        expect(f.chunks[c]?.length).toBe(1);
      }
    }
    expect(fPlaneCountForTier(1)).toBe(2);
    expect(fPlaneCountForTier(2)).toBe(4);
    expect(fPlaneCountForTier(3)).toBe(6);
  });

  test("Tier 2+ without slot maps throws (the rasterization is V4.12's work)", () => {
    const job = syntheticJob(
      [
        lineOp("EM3.00", 5, [2, 10], [18, 10]),
        lineOp("TSLOT", 5, [2, 10], [18, 10]),
      ],
      TSLOT_TOOLS,
    );
    const prep = prepareSim(job);
    const { grid } = simulateAllIntervals(prep);
    expect(tierSummary(grid)).toEqual({ "2": 4 });
    const { topFloor, bottomCeil } = moveBasedF(prep);
    expect(() => buildTieredF(grid, topFloor, bottomCeil)).toThrow(/no per-slot F maps/);
  });

  test("the T-slot slot maps carry the known channel + roof intervals", () => {
    const job = syntheticJob(
      [
        lineOp("EM3.00", 5, [2, 10], [18, 10]),
        lineOp("TSLOT", 5, [2, 10], [18, 10]),
      ],
      TSLOT_TOOLS,
    );
    const prep = prepareSim(job);
    const { grid } = simulateAllIntervals(prep);
    const { topFloor, bottomCeil, tier2 } = tslotF(prep);
    const f = buildTieredF(grid, topFloor, bottomCeil, tier2);
    // The neck-slot column at the path centre (10, 10) — the
    // centreline column (i=200, j=200, centre 10.025, 10.025)
    // is inside the neck radius: one piece [0,5].
    const col = (j: number, i: number) => j * grid.nx + i;
    expect(gridColumnInterval(grid, col(200, 200), 0)).toEqual([0, 5]);
    expect(gridColumnInterval(grid, col(200, 200), 1)).toEqual([10, 0]);
    // The annulus column 2 mm off the centreline (i=200,
    // j=240 — centre 10.025, 12.025, 2.025 mm from the path):
    // outside the neck radius, inside the head radius — the
    // oracle holds [0,6] + [8,10] (the head band [6,8]
    // removed, the top piece's floor 8, the bottom piece's
    // floor 6).
    const annulus = col(240, 200);
    expect(gridColumnInterval(grid, annulus, 0)).toEqual([0, 6]);
    expect(gridColumnInterval(grid, annulus, 1)).toEqual([8, 10]);
    // The F's slot maps at that column: slot 0 (the bottom
    // piece) has floor 6 (the band's bottom) and ceiling topMm;
    // slot 1 (the top piece) has floor topMm and ceiling 8 (the
    // band's top — the roof pin).
    const chunkIdx = 0; // (10.025, 12.025) is in chunk (0,0): x < 12.8, y < 12.8
    const maps = tier2.get(chunkIdx)!;
    expect(maps.floors[0][annulus]).toBe(6);
    expect(maps.ceils[0][annulus]).toBe(10);
    expect(maps.floors[1][annulus]).toBe(10);
    expect(maps.ceils[1][annulus]).toBe(8);
    expect(f.chunks[chunkIdx]?.length).toBe(4);
  });
});

describe("sim section (§7.4)", () => {
  test("buildSimSection carries backend + tiers (§7.4)", () => {
    const job = syntheticJob(
      [lineOp("EM3.00", 5, [2, 10], [18, 10])],
      FLAT_TOOLS,
    );
    const { prep, grid, seekData } = cpuSim(job);
    const section = buildSimSection(prep, seekData, "cpu", toolpathsSha256(job.toolpaths));
    expect(section.backend).toBe("cpu");
    expect(section.tiers).toEqual({ "0": 4 });
    expect(section.tiers).toEqual(tierSummary(grid));
    expect(section.pitch_mm).toBe(prep.pitch.pitch_mm);
    // B17 verified-gate: the section carries the fingerprint of the
    // toolpaths it verified; a caller that passes none records none.
    expect(section.toolpaths_sha256).toBe(toolpathsSha256(job.toolpaths));
    expect(buildSimSection(prep, seekData, "cpu").toolpaths_sha256).toBeUndefined();
    const cps = section.checkpoints as {
      moves: number; slices: number; tier_digest: string;
      final_tiers: Record<string, number>;
      checkpoints: { move: number; time_s: number; slice: number }[];
    };
    expect(cps.moves).toBe(seekData.moves);
    expect(cps.slices).toBe(seekData.slices.length);
    expect(cps.tier_digest).toBe(seekData.tierDigest);
    expect(cps.final_tiers).toEqual({ "0": 4 });
    expect(cps.checkpoints.map((c) => c.move)).toEqual(seekData.checkpoints.map((c) => c.move));
  });

  test("simVerifyEnvelope writes backend + tiers on the real container (copy, not the evidence job)", async () => {
    // The envelope runs the CPU sim + the layer verification and
    // writes the sim section + the delta log into the job dir —
    // so it runs on a COPY under docs-v4/bench/runs (gitignored,
    // big disk — /tmp is a 512 MB tmpfs measured 100% full,
    // delta.bin ENOSPC, hang adjudication Dec 20), never on
    // the read-only evidence job.
    if (!existsSync(R3_JOB)) {
      console.log("r3 evidence job not present — skipping the envelope test");
      return;
    }
    const copyDir = join("docs-v4", "bench", "runs", `tmp-slice7-r3-${process.pid}`);
    rmSync(copyDir, { recursive: true, force: true });
    cpSync(join(R3_JOB, ".."), copyDir, { recursive: true });
    try {
      const body = simVerifyEnvelope(copyDir);
      expect(body.ok).toBe(true);
      const sim = body.sim as { backend?: unknown; tiers?: unknown; checkpoints?: unknown; toolpaths_sha256?: unknown };
      expect(sim.backend).toBe("cpu");
      expect(sim.tiers).toEqual({ "0": 104 });
      expect(sim.checkpoints).not.toBeNull();
      // B17 verified-gate: the envelope stamps the fingerprint of
      // the toolpaths it verified (recomputed from the copy's
      // toolpaths as they sit now).
      const copyJob = JSON.parse(readFileSync(join(copyDir, "job.json"), "utf-8")) as Record<string, unknown>;
      expect(sim.toolpaths_sha256).toBe(toolpathsSha256(copyJob.toolpaths));
      expect(existsSync(join(copyDir, "sim", "delta.bin"))).toBe(true);
      console.log(
        `envelope on the r3 copy: ok, backend ${String(sim.backend)}, tiers ${JSON.stringify(sim.tiers)}`,
      );
    } finally {
      rmSync(copyDir, { recursive: true, force: true });
    }
  }, 600_000);

  test("simVerifyEnvelope passes eight_parts (coarsened pitch — the replay-grid defect)", async () => {
    // The replay-grid defect: the seek log is built on the
    // prepass grid at the fine pitch (11600x2200 @ 0.05) while the
    // stock grid is coarsened (5800x1100 @ 0.1), so building the
    // replay grid on the stock grid overflowed the tier table
    // (RangeError at tiers.set: 414 entries into 115 slots).
    // The envelope must build the replay from the log's own
    // header and map heights back to the stock grid. Runs on a
    // COPY under docs-v4/bench/runs (gitignored, on the big
    // disk), never on the bench job itself. Expected values
    // measured on the bench fixture in the tree (Nov-27
    // generation, 1161 moves, no FACING layers): 3316 probes,
    // 0 failed, 0 gouge (v426envelopepin §0, 2026-12-09).
    const jobPath = "docs-v4/bench/runs/jobs/eight_parts/job.json";
    if (!existsSync(jobPath)) {
      console.log("bench eight_parts job not present — skipping the envelope test");
      return;
    }
    const copyDir = join("docs-v4", "bench", "runs", `tmp-replay-eight-${process.pid}`);
    rmSync(copyDir, { recursive: true, force: true });
    cpSync(join(jobPath, ".."), copyDir, { recursive: true });
    try {
      const body = simVerifyEnvelope(copyDir);
      expect(body.ok).toBe(true);
      const sim = body.sim as { backend?: unknown; tiers?: unknown; checkpoints?: unknown };
      expect(sim.backend).toBe("cpu");
      expect(sim.tiers).toEqual({ "0": 414 });
      expect(sim.checkpoints).not.toBeNull();
      const counts = body.counts as { probes?: unknown; failed_probes?: unknown };
      // 3316, measured 2026-12-09 on the Nov-27 bench fixture
      // (1161 moves). The facing-era pin described a V4.14
      // regenerated job that never became the bench fixture
      // (seekfresh §4.2); the probes are sampled per move/slice
      // on the coarsened replay grid, so the pin moves with
      // the fixture generation — re-measure both together
      // (eight_parts_envelope_pin.test.ts guards the pairing).
      expect(counts.probes).toBe(3316);
      expect(counts.failed_probes).toBe(0);
      const global = body.global as { gouge_columns?: unknown };
      expect(global.gouge_columns).toBe(0);
      expect(existsSync(join(copyDir, "sim", "delta.bin"))).toBe(true);
      console.log(`envelope on eight_parts: ok, probes ${String(counts.probes)}, gouge 0`);
    } finally {
      rmSync(copyDir, { recursive: true, force: true });
    }
  }, 600_000);
});

describe("verifySimIntegrity (host-only, no GPU)", () => {
  const job = syntheticJob(
    [lineOp("EM3.00", 5, [2, 10], [18, 10])],
    FLAT_TOOLS,
  );

  /** Find the first log entry with the given endpoint and shift
   * one of its heights (the tamper tests' mutation — the packed
   * arrays are indexed, not mapped over). */
  function tamperEntry(data: SeekData, endpoint: number, field: "olds" | "news", delta: number): void {
    for (const s of data.slices) {
      for (let k = 0; k < s.entries.cols.length; k++) {
        if (s.entries.endpoints[k] === endpoint) {
          s.entries[field][k] += delta;
          return;
        }
      }
    }
    throw new Error(`no entry with endpoint ${endpoint} in the log`);
  }

  function goodPair(): { prep: PreparedSim; grid: SimGrid; seekData: SeekData } {
    const prep = prepareSim(job);
    const { data } = buildSeekData(prep);
    const grid = prepareSimGrid(prep);
    grid.tiers.set(data.tierTable);
    const state = createSeekState();
    seekTo(data, prep, grid, state, data.moves);
    return { prep, grid, seekData: data };
  }

  test("a consistent CPU pair passes integrity", () => {
    const { prep, grid, seekData } = goodPair();
    expect(verifySimIntegrity(grid, seekData, prep, "cpu", "cpu")).toEqual({ ok: true });
  });

  test("a flipped height in the GRID fails with verify_tampered_height (replay mismatch)", () => {
    const { prep, grid, seekData } = goodPair();
    const tampered = cloneSimGrid(grid);
    // Lower one cut column's hi by 1 mm (the column under the
    // slot centre, i=200, j=200 — chunk 0, local column
    // 200*256+200 = 51400; the sim cut it to 5).
    const chunk = tampered.chunks[0]!;
    const localCol = 200 * 256 + 200;
    chunk.planes[0][localCol] = chunk.planes[0][localCol] - 1;
    const r = verifySimIntegrity(tampered, seekData, prep, "cpu", "cpu");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toBe("verify_tampered_height");
      expect(r.message).toContain("chunk 0");
      expect(r.message).toContain("column 51400");
    }
  });

  test("a flipped height in the LOG's new-value fails with verify_tampered_height", () => {
    const { prep, grid, seekData } = goodPair();
    // Find a log entry and raise its `new` by 1 mm (the grid
    // still holds the true value, so the replay disagrees).
    const tampered: SeekData = {
      ...seekData,
      slices: seekData.slices.map((s) => ({
        ...s,
        entries: clonePackedEntries(s.entries),
      })),
    };
    tamperEntry(tampered, 1, "news", 1);
    const r = verifySimIntegrity(grid, tampered, prep, "cpu", "cpu");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("verify_tampered_height");
  });

  test("a flipped height in the LOG's old-value fails with verify_tampered_height (broken chain)", () => {
    const { prep, grid, seekData } = goodPair();
    const tampered: SeekData = {
      ...seekData,
      slices: seekData.slices.map((s) => ({
        ...s,
        entries: clonePackedEntries(s.entries),
      })),
    };
    tamperEntry(tampered, 1, "olds", 1);
    const r = verifySimIntegrity(grid, tampered, prep, "cpu", "cpu");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toBe("verify_tampered_height");
      expect(r.message).toContain("chain");
    }
  });

  test("a wrong tier in the table fails with verify_tier_mismatch", () => {
    const { prep, grid, seekData } = goodPair();
    const tampered: SeekData = { ...seekData, tierTable: new Uint8Array(seekData.tierTable) };
    tampered.tierTable[0] = 1; // chunk 0 is Tier 0 in the grid
    const r = verifySimIntegrity(grid, tampered, prep, "cpu", "cpu");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toBe("verify_tier_mismatch");
      expect(r.message).toContain("chunk 0");
    }
  });

  test("a mismatched backend fails with verify_backend_mismatch", () => {
    const { prep, grid, seekData } = goodPair();
    const r = verifySimIntegrity(grid, seekData, prep, "lavapipe", "cpu");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toBe("verify_backend_mismatch");
      expect(r.message).toContain("lavapipe");
      expect(r.message).toContain("cpu");
    }
  });

  test("a stale digest fails with verify_digest_mismatch", () => {
    const { prep, grid, seekData } = goodPair();
    // A log built for a different job: re-prepare with a
    // two-sided job (the digest mixes the tool table, the
    // two-sided flag, and the move count — all different here)
    // and take its digest.
    const otherJob = syntheticJob(
      [
        lineOp("EM3.00", 5, [2, 10], [18, 10]),
        lineOp("EM6.35", 2, [10, 2], [10, 18], "bottom"),
      ],
      FLAT_TOOLS,
    );
    const otherPrep = prepareSim(otherJob);
    const tampered: SeekData = { ...seekData, tierDigest: tierDigestFor(otherPrep) };
    const r = verifySimIntegrity(grid, tampered, prep, "cpu", "cpu");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("verify_digest_mismatch");
  });

  test("a checkpoint off a slice boundary fails with verify_checkpoint_mismatch", () => {
    const { prep, grid, seekData } = goodPair();
    const tampered: SeekData = {
      ...seekData,
      checkpoints: seekData.checkpoints.map((c) => ({ ...c })),
    };
    // Move the last checkpoint one move early (off the slice end).
    const last = tampered.checkpoints[tampered.checkpoints.length - 1];
    last.move = last.move - 1;
    const r = verifySimIntegrity(grid, tampered, prep, "cpu", "cpu");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("verify_checkpoint_mismatch");
  });
});

describe("verifySim (GPU)", () => {
  /** Top probes at cut columns: the probe passes iff the sim
   * actually cut to (at least) the intended floor (a missed cut
   * leaves hi above the bound + tol). The bound is the F's own
   * top floor — the intended geometry, not the sim's value. */
  function topProbes(prep: PreparedSim, topFloor: Float32Array, max = 20): VerifyProbe[] {
    const n = prep.grid.nx * prep.grid.ny;
    const cutCols: number[] = [];
    for (let c = 0; c < n; c++) {
      if (topFloor[c] < prep.grid.topMm) cutCols.push(c);
    }
    const probes: VerifyProbe[] = [];
    for (let k = 0; k < max && k < cutCols.length; k++) {
      const c = cutCols[Math.floor((k * cutCols.length) / max)];
      probes.push({ col: c, slot: 0, kind: "top", bound: topFloor[c] });
    }
    return probes;
  }

  test("container: a good GPU sim passes (backend lavapipe, tiers {\"0\": 104}, wave dispatches, 0 bails)", async () => {
    if (!existsSync(R3_JOB)) {
      console.log("r3 evidence job not present — skipping the container verify test");
      return;
    }
    const job = JSON.parse(readFileSync(R3_JOB, "utf8")) as Record<string, unknown>;
    const handle = await acquireDawn();
    try {
      const { prep, grid, seekData, dispatches, bails, expectedWaves } = await runGpuDirect(job, handle.device);
      const backend = backendFor(handle.device);
      expect(backend).toBe("lavapipe");
      // One dispatch per WAVE (§6.2 — the staging fix
      // wave-splits a slice), not one per slice: 8 slices →
      // expectedWaves wave dispatches. Equality is also the
      // no-bails bar (a bail + redo would add dispatches).
      expect(expectedWaves).toBeGreaterThan(8);
      expect(dispatches).toBe(expectedWaves);
      expect(bails).toBe(0);
      expect(seekData.slices.length).toBe(8);
      const { topFloor, bottomCeil } = moveBasedF(prep);
      const f = buildTieredF(grid, topFloor, bottomCeil);
      const probes = topProbes(prep, topFloor);
      expect(probes.length).toBeGreaterThan(0);
      const result = await verifySim({
        grid, seekData, prep, backend, actualBackend: backend, f, probes,
        device: handle.device,
      });
      console.log(
        `container verify: ok=${result.ok} backend=${result.backend} tiers=${JSON.stringify(result.tiers)} ` +
          `gougeColumns=${result.gougeColumns} probeFailures=${result.probeFailures}/${probes.length} ` +
          `verifyMs=${result.verifyMs.toFixed(1)}`,
      );
      expect(result.ok).toBe(true);
      expect(result.error).toBeNull();
      expect(result.backend).toBe("lavapipe");
      expect(result.tiers).toEqual({ "0": 104 });
      expect(result.gougeColumns).toBe(0);
      expect(result.probeFailures).toBe(0);
      // The log this sim produced seeks back to the engine's
      // grid exactly (the Slice 6 contract — the entries ARE
      // the GPU's post-slice values, so applying them
      // reproduces the grid bit-for-bit).
      const sought = prepareSimGrid(prep);
      sought.tiers.set(seekData.tierTable);
      const state = createSeekState();
      seekTo(seekData, prep, sought, state, seekData.moves);
      expect(state.move).toBe(seekData.moves);
      expect(gridsEqual(sought, grid)).toBe(true);
      // Regression (§12.3, V4.12): v2 vs the v1 kernel on the
      // container (the Slice 3 bar — the verifier must not have
      // disturbed the sweep). V4.12 retired bit-identity: the v2
      // kernel's w-form disc + banded DS + exact-touch clamps
      // intentionally diverge from v1's direct-form f32
      // decisions (measured: 9,672 columns differ, max 1.04e-4
      // mm, none over 0.001 mm — height noise, no membership
      // flips). The bar is the height bar instead: banded 0/0
      // at 0.1 mm and max abs diff under 0.001 mm.
      const v1 = await simulateGpuV1(prepareSim(job), handle.device);
      const raw = compareGrids(gridToHeights(grid), v1.heights);
      const banded = compareGridsBanded(
        gridToHeights(grid), v1.heights, grid.nx, grid.ny, 0.1,
      );
      expect(raw.maxAbsDiffMm).toBeLessThan(0.001);
      expect(banded.mismatched).toBe(0);
      expect(banded.clusters).toBe(0);
      expect(banded.maxCluster).toBe(0);
      console.log(`container regression: v2 vs v1 ${raw.mismatches} columns differ, max ${raw.maxAbsDiffMm.toExponential(2)} mm, banded 0/0`);
    } finally {
      handle.dispose();
    }
  }, 300_000);

  /** A flat-tool job's GPU sim verifies (Slice 10, §12.1 / §13 item 7:
   * the five jobs verify on the GPU with the same verdicts as the
   * CPU verifier). moveBasedF applies: these jobs use flat endmills
   * + drills only. */
  async function verifyFlatJobPasses(jobName: string, jobPath: string, opts: { coarseVerifyPitch?: boolean } = {}): Promise<void> {
    const job = JSON.parse(readFileSync(jobPath, "utf8")) as Record<string, unknown>;
    const handle = await acquireDawn();
    try {
      const { prep, grid, seekData, dispatches, bails, expectedWaves } = await runGpuDirect(job, handle.device, opts);
      const backend = backendFor(handle.device);
      expect(backend).toBe("lavapipe");
      expect(expectedWaves).toBeGreaterThan(0);
      expect(dispatches).toBe(expectedWaves);
      expect(bails).toBe(0);
      // moveBasedF/topProbes rasterize onto prep.grid (the STOCK
      // grid) — but the GPU sim runs on the PREPASS grid, which is
      // finer when the stock grid is coarser (eight_parts: stock
      // 0.1 mm, prepass 0.05 mm). The F and the probes must be
      // built on the prepass grid, or buildTieredF throws and
      // verifySim's grid-dims check fails (the same stock-vs-
      // prepass class as the equiv suite's fix). The manager's
      // grid IS the prepass grid, so a prep with the grid
      // replaced is the prepass prep (prep.pitch already
      // describes it — prepareSimGrid builds from prep.pitch).
      // PreparedSim.grid is the stock DexelGrid; the manager's
      // grid is the prepass SimGrid (no heights field). The three
      // consumers below only read grid.nx/ny/pitchMm/topMm (plus
      // flat/tools/stock/pitch), which a SimGrid carries — the
      // cast is safe for this use, and tsc otherwise rejects the
      // spread.
      const ppPrep = { ...prep, grid } as unknown as PreparedSim;
      const { topFloor, bottomCeil } = moveBasedF(ppPrep);
      const f = buildTieredF(grid, topFloor, bottomCeil);
      const probes = topProbes(ppPrep, topFloor);
      expect(probes.length).toBeGreaterThan(0);
      const result = await verifySim({
        grid, seekData, prep: ppPrep, backend, actualBackend: backend, f, probes,
        device: handle.device,
      });
      console.log(
        `${jobName} verify: ok=${result.ok} backend=${result.backend} tiers=${JSON.stringify(result.tiers)} ` +
          `gougeColumns=${result.gougeColumns} probeFailures=${result.probeFailures}/${probes.length} ` +
          `verifyMs=${result.verifyMs.toFixed(1)}`,
      );
      expect(result.ok).toBe(true);
      expect(result.error).toBeNull();
      expect(result.backend).toBe("lavapipe");
      expect(result.gougeColumns).toBe(0);
      expect(result.probeFailures).toBe(0);
      // The log this sim produced seeks back to the engine's
      // grid exactly (the Slice 6 contract). The sought grid is
      // built from the SEEK DATA's dims (the prepass grid — the
      // integrity replay's shape), not prepareSimGrid(prep):
      // prepareSimGrid builds from prep.pitch (the STOCK pitch),
      // so on eight_parts it is the 0.1 mm stock grid and the
      // tierTable (414 prepass chunks) overflows its tiers array.
      const sought = createSimGrid(prep.stock, seekData.pitchMm, seekData.nx, seekData.ny);
      sought.tiers.set(seekData.tierTable);
      const state = createSeekState();
      seekTo(seekData, prep, sought, state, seekData.moves);
      expect(state.move).toBe(seekData.moves);
      expect(gridsEqual(sought, grid)).toBe(true);
    } finally {
      handle.dispose();
    }
  }

  test("machined: a good GPU sim passes", async () => {
    await verifyFlatJobPasses("machined", "docs-v4/bench/runs/jobs/machined/job.json");
  }, 300_000);

  /** The eight_parts verify leg's work budget (v424gpueight M1/M2):
   * the leg's cost is the prepass work (bin pairs — one (tile,
   * segment) pair per kernel column-sweep), and at the fine 0.05 mm
   * pitch eight_parts carries 475,670 of them (11600x2200 grid, 414
   * chunks, 66,783 tiles), which measured 574 s quiet / 624 s loaded
   * on 2026-12-02 against the 600 s timeout — and 225 s solo on
   * 2026-12-07, so the cost is load-dependent and a wall-time bound
   * would be flaky; the work budget is the deterministic pin. M2
   * runs the leg at the job's stock pitch (0.1 mm): 138,053 bin
   * pairs, 3.1x faster end-to-end (diag 150 s -> 49 s). The
   * bound (300,000) sits between the fine-pitch 475,670 and the
   * stock-pitch 138,053 measured 2026-12-07. Host-only (prepass,
   * no GPU): ~2 s. Skips when the bench fixture is absent, like
   * the envelope test above. */
  test("eight_parts verify leg stays within its prepass work budget (the 600 s timeout defect)", () => {
    const jobPath = "docs-v4/bench/runs/jobs/eight_parts/job.json";
    if (!existsSync(jobPath)) {
      console.log("bench eight_parts job not present — skipping the work-budget test");
      return;
    }
    const job = JSON.parse(readFileSync(jobPath, "utf8")) as Record<string, unknown>;
    const prep = prepareSim(job);
    const pp = verifyLegPrepass(prep, true);
    console.log(`eight_parts verify prepass: pitch=${pp.pitchMm} grid=${pp.grid.nx}x${pp.grid.ny} binPairs=${pp.binPairCount}`);
    expect(pp.pitchMm).toBe(0.1);
    expect(pp.binPairCount).toBeLessThan(300_000);
  });

  test("eight_parts: a good GPU sim passes", async () => {
    await verifyFlatJobPasses("eight_parts", "docs-v4/bench/runs/jobs/eight_parts/job.json", { coarseVerifyPitch: true });
    // 600 s, not 300 s: v424gpueight runs the leg at the
    // job's stock pitch (0.1 mm, coarseVerifyPitch) instead
    // of the fine 0.05 mm prepass pitch — 138,053 vs 475,670
    // bin pairs, ~3x faster (225 s -> ~75 s solo) — and the
    // 600 s timeout is UNCHANGED (no silent raise: the fix
    // is the speedup, not the timeout; at the fine pitch the
    // leg measured 574-624 s, work-budget test above).
  }, 600_000);

  test("real_container_auto: a good GPU sim passes", async () => {
    await verifyFlatJobPasses("real_container_auto", "docs-v4/bench/runs/jobs/real_container_auto/job.json");
  }, 300_000);

  test("T-slot single: a good GPU sim passes (Tier 2, the known channel + roof intervals)", async () => {
    const job = syntheticJob(
      [
        lineOp("EM3.00", 5, [2, 10], [18, 10]),
        lineOp("TSLOT", 5, [2, 10], [18, 10]),
      ],
      TSLOT_TOOLS,
    );
    const handle = await acquireDawn();
    try {
      const { prep, grid, seekData } = await runGpuDirect(job, handle.device);
      const backend = backendFor(handle.device);
      expect(tierSummary(grid)).toEqual({ "2": 4 });
      // The GPU holds the known intervals at the annulus column
      // (2 mm off the centreline): [0,6] + [8,10].
      expect(gridColumnInterval(grid, 240 * grid.nx + 200, 0)).toEqual([0, 6]);
      expect(gridColumnInterval(grid, 240 * grid.nx + 200, 1)).toEqual([8, 10]);
      const { topFloor, bottomCeil, tier2 } = tslotF(prep);
      const f = buildTieredF(grid, topFloor, bottomCeil, tier2);
      // Probes: the roof (slot 1's lo reached 8 — the band's
      // top) and the bottom piece's top (slot 0's hi is 6, the
      // band's bottom). Both read the slot the F names.
      const annulus = 240 * grid.nx + 200;
      const probes: VerifyProbe[] = [
        { col: annulus, slot: 1, kind: "bottom", bound: 8 },
        { col: annulus, slot: 0, kind: "top", bound: 6 },
        { col: annulus, slot: 1, kind: "top", bound: 10 },
      ];
      const result = await verifySim({
        grid, seekData, prep, backend, actualBackend: backend, f, probes,
        device: handle.device,
      });
      console.log(
        `T-slot single verify: ok=${result.ok} tiers=${JSON.stringify(result.tiers)} ` +
          `gougeColumns=${result.gougeColumns} probeFailures=${result.probeFailures}`,
      );
      expect(result.ok).toBe(true);
      expect(result.error).toBeNull();
      expect(result.tiers).toEqual({ "2": 4 });
      expect(result.gougeColumns).toBe(0);
      expect(result.probeFailures).toBe(0);
    } finally {
      handle.dispose();
    }
  }, 120_000);

  test("two T-slots, lower-first: the verifier PASSES it (the bail-and-redo defect is fixed)", async () => {
    // The bail-and-redo defect (filed in files/V4_BACKLOG.md,
    // V4.20 — fixed in sim_gpu_v2.ts): when a chunk bailed
    // (Tier 2 → Tier 3) and was re-run, the re-run re-dispatched
    // ALL the chunk's tiles (not just the flagged ones), which
    // reset the non-bailed tiles' staging regions and replayed
    // their segments against already-lowered planes — so
    // 16,640 of 22,028 neck-slot columns lost their endpoint-1
    // log entry; and the redo re-sorted the bins (triggering
    // tool first), which ran the T-slot bands before the EM
    // neck-slot cut, so the top cut crushed the split pieces
    // into non-canonical empty slots ([0,1] [4,1] [8,1] vs the
    // oracle's [0,1] [10,0] [10,0]) on 5,388 columns. The
    // heights were bit-identical to the oracle, so Slice 5's
    // height-only check never caught it — the verifier's
    // integrity replay did. The fix: the redo re-dispatches
    // ONLY the flagged tiles (bailedTilesFor) and replays in
    // the original segment order (no re-sort). On this job
    // (bails=4, dispatches=5, 1 slice, 152,960 log entries)
    // the verifier now passes (ok=true, tiers {"3": 4},
    // gougeColumns=0, 4 probes 0 failed).
    const job = syntheticJob(
      [
        lineOp("EM3.00", 1, [2, 10], [18, 10]),
        lineOp("TSLOT", 1, [2, 10], [18, 10]),
        lineOp("TSLOT", 5, [2, 10], [18, 10]),
      ],
      TSLOT_TOOLS,
    );
    const handle = await acquireDawn();
    try {
      const { prep, grid, seekData } = await runGpuDirect(job, handle.device);
      const backend = backendFor(handle.device);
      expect(tierSummary(grid)).toEqual({ "3": 4 });
      // The annulus column holds three pieces: [0,2] + [4,6] +
      // [8,10] (the two head bands [2,4] and [6,8] removed) —
      // the GRID is right; the LOG is what disagrees.
      const annulus = 240 * grid.nx + 200;
      expect(gridColumnInterval(grid, annulus, 0)).toEqual([0, 2]);
      expect(gridColumnInterval(grid, annulus, 1)).toEqual([4, 6]);
      expect(gridColumnInterval(grid, annulus, 2)).toEqual([8, 10]);
      const { topFloor, bottomCeil, tier2 } = tslotF(prep);
      const f = buildTieredF(grid, topFloor, bottomCeil, tier2);
      const probes: VerifyProbe[] = [
        { col: annulus, slot: 1, kind: "bottom", bound: 4 },
        { col: annulus, slot: 2, kind: "bottom", bound: 8 },
        { col: annulus, slot: 0, kind: "top", bound: 2 },
        { col: annulus, slot: 1, kind: "top", bound: 6 },
      ];
      const result = await verifySim({
        grid, seekData, prep, backend, actualBackend: backend, f, probes,
        device: handle.device,
      });
      console.log(
        `two T-slots (lower-first) verify: ok=${result.ok} error=${result.error} ` +
          `tiers=${JSON.stringify(result.tiers)} gougeColumns=${result.gougeColumns} ` +
          `message=${result.message}`,
      );
      expect(result.ok).toBe(true);
      expect(result.error).toBeNull();
      expect(result.tiers).toEqual({ "3": 4 });
      expect(result.gougeColumns).toBe(0);
      expect(result.probeFailures).toBe(0);
    } finally {
      handle.dispose();
    }
  }, 120_000);

  test("two T-slots, upper-first (GPU): the verifier PASSES it (defect (b) fixed — slots in Z order)", async () => {
    // The upper band runs first, then the lower band splits the
    // bottom piece: applyBand puts the upper piece ([4,6]) in
    // the slot immediately above slot 0 — slot 1 — shifting the
    // roof ([8,10]) up to slot 2 (order on insert, §3.1). The
    // final slots are in Z order (slot 0 = [0,2], slot 1 =
    // [4,6], slot 2 = [8,10]) at the annulus, so gridColumnTop
    // reads the true top (10) and the geometry check passes.
    // (Before the fix the piece took the first empty slot above
    // slot 0 — slot 2, above the live slot 1 [8,10] — so the
    // slots were out of order, gridColumnTop read 6, and the
    // verifier failed with sim_mismatch, 25,204 gouge columns,
    // worst 4.000 mm.)
    const job = syntheticJob(
      [
        lineOp("EM3.00", 1, [2, 10], [18, 10]),
        lineOp("TSLOT", 5, [2, 10], [18, 10]),
        lineOp("TSLOT", 1, [2, 10], [18, 10]),
      ],
      TSLOT_TOOLS,
    );
    const handle = await acquireDawn();
    try {
      const { prep, grid, seekData } = await runGpuDirect(job, handle.device);
      const backend = backendFor(handle.device);
      // The oracle's slots at the annulus column are in Z order.
      const annulus = 240 * grid.nx + 200;
      const s0 = gridColumnInterval(grid, annulus, 0);
      const s1 = gridColumnInterval(grid, annulus, 1);
      const s2 = gridColumnInterval(grid, annulus, 2);
      console.log(
        `upper-first oracle slots at the annulus: slot0=${JSON.stringify(s0)} ` +
          `slot1=${JSON.stringify(s1)} slot2=${JSON.stringify(s2)} (in Z order)`,
      );
      expect(s0).toEqual([0, 2]);
      expect(s1).toEqual([4, 6]);
      expect(s2).toEqual([8, 10]);
      const { topFloor, bottomCeil, tier2 } = tslotF(prep);
      const f = buildTieredF(grid, topFloor, bottomCeil, tier2);
      const result = await verifySim({
        grid, seekData, prep, backend, actualBackend: backend, f, probes: [],
        device: handle.device,
      });
      console.log(
        `two T-slots (upper-first, GPU) verify: ok=${result.ok} error=${result.error} ` +
          `gougeColumns=${result.gougeColumns} worstGougeMm=${result.worstGougeMm.toFixed(3)} ` +
          `message=${result.message}`,
      );
      expect(result.ok).toBe(true);
      expect(result.error).toBeNull();
      expect(result.gougeColumns).toBe(0);
      expect(result.probeFailures).toBe(0);
    } finally {
      handle.dispose();
    }
  }, 120_000);

  test("two T-slots, upper-first (CPU pair): the geometry check PASSES it (defect (b) fixed)", async () => {
    // The same job on the CPU path — the oracle's slots are in
    // Z order too (defect (b) is in the oracle, fixed there),
    // so the F's slot maps and the sim's slots agree and the
    // geometry check passes.
    const job = syntheticJob(
      [
        lineOp("EM3.00", 1, [2, 10], [18, 10]),
        lineOp("TSLOT", 5, [2, 10], [18, 10]),
        lineOp("TSLOT", 1, [2, 10], [18, 10]),
      ],
      TSLOT_TOOLS,
    );
    const { prep, grid, seekData } = cpuSim(job);
    // The CPU oracle's slots are in Z order.
    const annulus = 240 * grid.nx + 200;
    const s0 = gridColumnInterval(grid, annulus, 0);
    const s1 = gridColumnInterval(grid, annulus, 1);
    const s2 = gridColumnInterval(grid, annulus, 2);
    console.log(
      `upper-first CPU oracle slots at the annulus: slot0=${JSON.stringify(s0)} ` +
        `slot1=${JSON.stringify(s1)} slot2=${JSON.stringify(s2)}`,
    );
    expect(s0).toEqual([0, 2]);
    expect(s1).toEqual([4, 6]);
    expect(s2).toEqual([8, 10]);
    const { topFloor, bottomCeil, tier2 } = tslotF(prep);
    const f = buildTieredF(grid, topFloor, bottomCeil, tier2);
    const handle = await acquireDawn();
    try {
      // The sim ran on the CPU oracle (backend "cpu"); the Dawn
      // device here is only the compute engine for the compare
      // kernel, not the sim's backend.
      const result = await verifySim({
        grid, seekData, prep, backend: "cpu", actualBackend: "cpu", f, probes: [],
        device: handle.device,
      });
      console.log(
        `two T-slots (upper-first, CPU) verify: ok=${result.ok} error=${result.error} ` +
          `gougeColumns=${result.gougeColumns} worstGougeMm=${result.worstGougeMm.toFixed(3)} ` +
          `mismatches=${JSON.stringify(result.mismatches.slice(0, 3))}`,
      );
      expect(result.ok).toBe(true);
      expect(result.error).toBeNull();
      expect(result.backend).toBe("cpu");
      expect(result.gougeColumns).toBe(0);
      expect(result.probeFailures).toBe(0);
    } finally {
      handle.dispose();
    }
  }, 120_000);

  test("two-sided Tier 1: a good GPU sim passes (tiers {\"1\": 4})", async () => {
    // A GOOD two-sided job: the bottom op's transit must not
    // cross the stock. The sim simulates rapids like any other
    // move (sim.ts: "a rapid that WOULD cross stock is
    // therefore simulated as the gouge it is — the verifier
    // catches it"), and the naive lineOp bottom transit — a
    // straight rapid from the top op's end (18,10,15) to the
    // bottom op's start (10,2,-5) — dives diagonally through
    // the stock and gouges ~7,878 columns (measured: the
    // oracle agrees, lo up to 2.98 where the F says 2 — the
    // job is bad, and the verifier correctly fails it). So the
    // bottom op routes around the stock: the top op retracts
    // vertically to (18,10,15) (its disc is the slot's own
    // end-cap — it cuts nothing new) and exits level to
    // (25,10,15) (above the stock), the bottom op drops
    // vertically OUTSIDE the stock to (25,10,-5), then runs
    // level BELOW the stock to (10,2,-5) before plunging.
    // (A diagonal exit rapid from (18,10,5) to (25,10,15)
    // gouges a ramp of 986 columns near the slot end — the
    // tool rises as it moves, so the cut height ramps 5.00 to
    // 5.65; the verifier correctly flags it, and the F — which
    // skips rapids — says those columns are uncut.)
    const job = syntheticJob(
      [
        {
          operation: "pocket", layer: "L1", tool_id: "EM3.00",
          feed_mm_s: 10, plunge_mm_s: 5, spindle_rpm: 20000,
          pass: { kind: "rough", stepdown_index: null },
          side: "top",
          moves: [
            { t: "rapid", x: 2, y: 10, z: 15 },
            { t: "feed", x: 2, y: 10, z: 5 },
            { t: "feed", x: 18, y: 10, z: 5 },
            { t: "rapid", x: 18, y: 10, z: 15 },
            { t: "rapid", x: 25, y: 10, z: 15 },
          ],
        },
        {
          operation: "pocket", layer: "L1", tool_id: "EM6.35",
          feed_mm_s: 10, plunge_mm_s: 5, spindle_rpm: 20000,
          pass: { kind: "rough", stepdown_index: null },
          side: "bottom",
          moves: [
            { t: "rapid", x: 25, y: 10, z: -5 },
            { t: "rapid", x: 10, y: 2, z: -5 },
            { t: "feed", x: 10, y: 2, z: 2 },
            { t: "feed", x: 10, y: 18, z: 2 },
            { t: "rapid", x: 10, y: 18, z: -5 },
          ],
        },
      ],
      FLAT_TOOLS,
    );
    const handle = await acquireDawn();
    try {
      const { prep, grid, seekData } = await runGpuDirect(job, handle.device);
      const backend = backendFor(handle.device);
      expect(tierSummary(grid)).toEqual({ "1": 4 });
      const { topFloor, bottomCeil } = moveBasedF(prep);
      const f = buildTieredF(grid, topFloor, bottomCeil);
      // The crossing column (10,10): top floor 5, bottom
      // ceiling 2 — one piece [2,5].
      const crossing = 200 * grid.nx + 200;
      expect(gridColumnInterval(grid, crossing, 0)).toEqual([2, 5]);
      const probes: VerifyProbe[] = [
        { col: crossing, slot: 0, kind: "top", bound: 5 },
        { col: crossing, slot: 0, kind: "bottom", bound: 2 },
        ...topProbes(prep, topFloor, 10),
      ];
      const result = await verifySim({
        grid, seekData, prep, backend, actualBackend: backend, f, probes,
        device: handle.device,
      });
      console.log(
        `two-sided verify: ok=${result.ok} tiers=${JSON.stringify(result.tiers)} ` +
          `gougeColumns=${result.gougeColumns} probeFailures=${result.probeFailures}/${probes.length}`,
      );
      expect(result.ok).toBe(true);
      expect(result.error).toBeNull();
      expect(result.tiers).toEqual({ "1": 4 });
      expect(result.gougeColumns).toBe(0);
      expect(result.probeFailures).toBe(0);
    } finally {
      handle.dispose();
    }
  }, 120_000);

  test("geometry failure: a raised F fails with sim_mismatch (gouge ≈ 1 mm, the column named)", async () => {
    const job = syntheticJob(
      [lineOp("EM3.00", 5, [2, 10], [18, 10])],
      FLAT_TOOLS,
    );
    const handle = await acquireDawn();
    try {
      const { prep, grid, seekData } = await runGpuDirect(job, handle.device);
      const backend = backendFor(handle.device);
      const { topFloor, bottomCeil } = moveBasedF(prep);
      // Raise the F by 1 mm at ONE cut column (the slot centre,
      // i=200, j=200): the sim cut it to 5, the F now demands 6.
      const raised = new Float32Array(topFloor);
      const col = 200 * grid.nx + 200;
      raised[col] = topFloor[col] + 1;
      const f = buildTieredF(grid, raised, bottomCeil);
      const result = await verifySim({
        grid, seekData, prep, backend, actualBackend: backend, f, probes: [],
        device: handle.device,
      });
      console.log(
        `raised-F verify: ok=${result.ok} error=${result.error} gougeColumns=${result.gougeColumns} ` +
          `worstGougeMm=${result.worstGougeMm.toFixed(3)} mismatches=${JSON.stringify(result.mismatches.slice(0, 2))}`,
      );
      expect(result.ok).toBe(false);
      expect(result.error).toBe("sim_mismatch");
      expect(result.gougeColumns).toBe(1);
      expect(result.worstGougeMm).toBeCloseTo(1, 2);
      expect(result.mismatches.length).toBeGreaterThanOrEqual(1);
      expect(result.mismatches[0].col).toBe(col);
      expect(result.mismatches[0].kind).toBe(VERIFY_MISMATCH_HI_FLOOR);
      expect(result.mismatches[0].sim).toBeCloseTo(5, 2);
      expect(result.mismatches[0].f).toBeCloseTo(6, 2);
    } finally {
      handle.dispose();
    }
  }, 120_000);

  test("geometry failure: an impossible probe bound fails with sim_mismatch (probeFailures ≥ 1)", async () => {
    const job = syntheticJob(
      [lineOp("EM3.00", 5, [2, 10], [18, 10])],
      FLAT_TOOLS,
    );
    const handle = await acquireDawn();
    try {
      const { prep, grid, seekData } = await runGpuDirect(job, handle.device);
      const backend = backendFor(handle.device);
      const { topFloor, bottomCeil } = moveBasedF(prep);
      const f = buildTieredF(grid, topFloor, bottomCeil);
      // A top probe demanding the slot centre be cut to 4 mm —
      // the sim cut it to 5, so hi (5) > bound (4) + tol.
      const col = 200 * grid.nx + 200;
      const probes: VerifyProbe[] = [{ col, slot: 0, kind: "top", bound: 4 }];
      const result = await verifySim({
        grid, seekData, prep, backend, actualBackend: backend, f, probes,
        device: handle.device,
      });
      console.log(
        `impossible-probe verify: ok=${result.ok} error=${result.error} ` +
          `probeFailures=${result.probeFailures} probeMismatches=${JSON.stringify(result.probeMismatches)}`,
      );
      expect(result.ok).toBe(false);
      expect(result.error).toBe("sim_mismatch");
      expect(result.probeFailures).toBe(1);
      expect(result.probeMismatches.length).toBe(1);
      expect(result.probeMismatches[0].col).toBe(col);
      expect(result.probeMismatches[0].expected).toBeCloseTo(4, 2);
      expect(result.probeMismatches[0].actual).toBeCloseTo(5, 2);
      expect(result.gougeColumns).toBe(0);
    } finally {
      handle.dispose();
    }
  }, 120_000);

  test("a mismatched backend fails integrity before any kernel dispatch", async () => {
    const job = syntheticJob(
      [lineOp("EM3.00", 5, [2, 10], [18, 10])],
      FLAT_TOOLS,
    );
    const handle = await acquireDawn();
    try {
      const { prep, grid, seekData } = await runGpuDirect(job, handle.device);
      const backend = backendFor(handle.device);
      const { topFloor, bottomCeil } = moveBasedF(prep);
      const f = buildTieredF(grid, topFloor, bottomCeil);
      const result = await verifySim({
        grid, seekData, prep, backend: "dawn", actualBackend: backend, f, probes: [],
        device: handle.device,
      });
      expect(result.ok).toBe(false);
      expect(result.error).toBe("verify_backend_mismatch");
      expect(result.gougeColumns).toBe(0);
      expect(result.mismatches).toEqual([]);
    } finally {
      handle.dispose();
    }
  }, 120_000);
});
