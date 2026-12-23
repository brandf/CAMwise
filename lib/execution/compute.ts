// execution/compute.ts — the compute backend interface
// (V4_SCOPE.md §6, V4_SIM_SPEC.md §9).
//
// The sim and the toolpath generator run on a compute backend.
// There are three kinds in the union, but only two are runtime
// backends: browser WebGPU (the website, where navigator.gpu
// exists) and Dawn-in-Bun (the CLI, via the npm `webgpu` package
// — one WGSL path shared with the browser). The third kind, "cpu",
// is a TEST ORACLE ONLY: detectBackend() never returns it at
// runtime, and createComputeBackend("cpu") throws (V4_SIM_SPEC.md
// §9.1–§9.2, Nov 27, 2026 decision — no CPU runtime fallback; the
// virtual GPU is the fallback). The CPU sweep itself lives in
// lib/execution/sim.ts (simulateAll) and stays as the oracle the
// equivalence checks compare against.
//
// Selection rule (spec §9.2), in order:
//   1. navigator.gpu exists and yields an adapter → "browser-webgpu".
//      (Under Bun, navigator.gpu is only ever the Dawn GPU this
//      library installed — acquireDawn — so the Bun check below
//      runs first and "browser-webgpu" means a real browser.)
//   2. Else, under Bun, the Dawn addon (webgpu@0.6.2, exact pin)
//      resolves → "dawn". The adapter must be a COMPUTING adapter:
//      acquisition runs the trivial-dispatch check (write 42, read
//      back 42) and a non-computing adapter (the null backend) is
//      treated as no adapter — a named error, never a fake device.
//   3. Else, the virtual GPU → "lavapipe" (Bun CLI, bundled ICD)
//      or "swiftshader" (browser) — those kinds are not here;
//      the bundling proof (spec §9.3) is
//      docs-v4/spike-compute/SPIKE.md §§11–12 (bundled ICD +
//      loader PASS; 12.4 MB bundle + documented mesa install).
//   4. Else, a NAMED ERROR (never a silent CPU fallback): the error
//      names the missing piece and the install step.
//
// The backend actually used is recorded in the job (like the sim
// pitch) and surfaced in the UI status line — never silent (scope
// §6.2). V4.12 owns the sim port (the job's `sim.backend`,
// spec §7.4); this interface is the backend boundary, not the
// sim's API.
//
// V4.20 interface (spec §9.1): ComputeJob/ComputeResult carry the
// full shape now (slice list, grid desc, seed tiers, tool table +
// profile tables, segment buffer, bins; per-slice outcomes, final
// tier table, delta-log bytes, GPU/readback split, backend label).
// The values are produced by the pre-pass (§5.1) + slice manager
// (§9.4). run() takes the V4.11 bridge (`prepared`) and runs the
// v2 GPU path from it (Slice 3 — the pre-pass + slice manager run
// inside simulateGpu); a job with the full shape but no `prepared`
// throws a clear error (no caller constructs one yet).

import type { Move } from "../model/index.ts";
import type { PreparedSim } from "./sim.ts";
import { requestGpuDevice } from "./sim_gpu.ts";
import { simulateGpu } from "./sim_gpu_v2.ts";
import type { PackedSegments } from "./sim_gpu.ts";
import type { DawnHandle } from "./dawn.ts";
import { acquireDawn } from "./dawn.ts";
import type { PrepassSlice, SeedReason } from "./sim_prepass.ts";
import type { SliceOutcome } from "./sim_slices.ts";

/** The compute backend kinds. "cpu" remains in the union for the
 * test tree only — detectBackend() never returns it at runtime and
 * createComputeBackend("cpu") throws. */
export type ComputeBackendKind = "browser-webgpu" | "dawn" | "cpu";

/** The backend label recorded in the job (`sim.backend`, §7.4):
 * "lavapipe" when the adapter is the llvmpipe software driver,
 * else the backend kind. Derived from the adapter description —
 * the kind alone cannot tell Dawn-on-llvmpipe from Dawn-on-a-real-GPU. */
export type ComputeBackendLabel = "browser-webgpu" | "dawn" | "lavapipe";

/** Derive the §7.4 backend label from an adapter description. */
export function backendLabelForAdapter(adapter: string, kind: ComputeBackendKind): ComputeBackendLabel {
  if (/llvmpipe/i.test(adapter)) return "lavapipe";
  return kind === "cpu" ? "dawn" : kind;
}

/** The sim grid's shape (§9.1 — dims, pitch, origin, topMm,
 * chunk size, chunk index). The live planes are NOT in the job —
 * the slice manager owns them; the job carries the shape + the
 * seed tiers. */
export interface ComputeGridDesc {
  nx: number;
  ny: number;
  pitchMm: number;
  x0: number;
  y0: number;
  topMm: number;
  chunksX: number;
  chunksY: number;
}

/** One tool-table entry (§9.1): the re-entrant flag + tier
 * requirement per tool, with the §4.5 profile table attached
 * (absent for flat + re-entrant tools). */
export interface ComputeToolEntry {
  toolId: string;
  kind: string;
  radiusMm: number;
  reentrant: boolean;
  tierRequirement: number;
  /** The §4.5 profile table (256 f32). */
  profileTable?: Float32Array;
}

/** One compute job: the dexel sim's input. The sim runs the same
 * passes on every backend; the backend only changes where they
 * execute. The V4.11 bridge (`prepared`) still works — run()
 * takes it until Slice 3 wires the v2 GPU path for the full
 * shape below (slices + gridDesc + seedTiers + tools + segments
 * + bins, all produced by the pre-pass, §5.1). */
export interface ComputeJob {
  /** The moves to simulate, in cut order. (V4.11: unused — run()
   * uses `prepared`; kept for the V4.12 shape.) */
  moves?: Move[];
  /** The dexel pitch in mm (0.05 base, adaptive). (V4.11: unused
   * — run() uses `prepared`.) */
  pitchMm?: number;
  /** The stock bounds the dexels cover. (V4.11: unused — run()
   * uses `prepared`.) */
  stock?: { xMin: number; yMin: number; xMm: number; yMm: number; topMm: number };
  /** V4.11 bridge: the prepared sim to run (prepareSim). run()
   * throws without it. Slice 3 runs the v2 GPU path from the
   * prepared sim (the pre-pass + slice manager run inside
   * simulateGpu); a job with the full §9.1 shape but no `prepared`
   * is not yet wired — no caller constructs one yet. */
  prepared?: PreparedSim;
  /** The slice list (per slice: move range, dispatch set) — the
   * pre-pass's output (§5.1, §9.4). */
  slices?: PrepassSlice[];
  /** The grid shape (dims, pitch, origin, topMm, chunk size). */
  gridDesc?: ComputeGridDesc;
  /** The per-chunk seed tiers + seed reasons (§5.1). */
  seedTiers?: { tiers: Uint8Array; reasons: SeedReason[] };
  /** The tool table (re-entrant flags + tier requirements +
   * profile tables, §4.5/§9.1). */
  tools?: ComputeToolEntry[];
  /** The packed segment buffer (64 B/segment, v2 fields filled —
   * tier requirement, side, move index). The bins' indices refer
   * to this buffer's order. */
  segments?: PackedSegments;
  /** The segment bins (§4.3): key = chunkIdx * 256 + tileIdx →
   * the segment indices whose inflated bbox intersects that
   * tile, in cut order. */
  bins?: Map<number, Uint32Array>;
}

/** The result of a compute job. The shape is deliberately minimal
 * here — V4.12 defines the sim's full result. The optional fields
 * are the V4.11 bridge: run() returns the simmed heights and the
 * run stats alongside the minimal bytes/moves. The §9.1 fields
 * (sliceOutcomes, finalTiers, deltaLogBytes, gpuMs, readbackMs,
 * backendLabel) are filled by the v2 path (Slice 3). */
export interface ComputeResult {
  /** Bytes of result data produced (V4.11: the heights buffer;
   * the delta-log accounting lands with the V4.12 sim port). */
  bytes: number;
  /** Moves simulated. */
  moves: number;
  /** Simmed heights (a copy — the caller owns it). */
  heights?: Float32Array;
  /** Wall time incl. upload + dispatches + readback (ms). */
  ms?: number;
  /** Segments dispatched (after the CPU's skip rules). */
  segments?: number;
  /** Compute dispatches issued (segments chunked at 65535). */
  dispatches?: number;
  /** Adapter description for the report. */
  adapter?: string;
  /** The §7.4 backend label ("lavapipe" on llvmpipe, else the kind). */
  backendLabel?: ComputeBackendLabel;
  /** Per-slice outcomes (bails, entries — §9.1). */
  sliceOutcomes?: SliceOutcome[];
  /** Per-chunk final tier table (§6.4). */
  finalTiers?: Record<string, number>;
  /** Delta-log bytes (entries × 16 B, §6.3). */
  deltaLogBytes?: number;
  /** GPU dispatch wall time (ms), excluding readback (§8.2). */
  gpuMs?: number;
  /** Readback wall time (ms), excluding dispatches (§8.2). */
  readbackMs?: number;
}

/** A compute backend: compile the WGSL once, run jobs. The device
 * is acquired lazily on the first run() and reused across runs;
 * dispose() releases it. */
export interface ComputeBackend {
  readonly kind: ComputeBackendKind;
  /** Run one compute job on this backend. */
  run(job: ComputeJob): Promise<ComputeResult>;
  /** Release the backend's GPU/device resources. */
  dispose(): void;
}

/** Detect the best backend available in this environment (spec
 * §9.2). Browser: "browser-webgpu" when navigator.gpu exists.
 * Bun: "dawn" when the webgpu package resolves. Otherwise a NAMED
 * ERROR — never "cpu" (the CPU sweep is a test oracle, not a
 * runtime fallback). The computing-adapter proof (trivial dispatch)
 * happens at acquisition time, inside run()'s first device
 * acquisition — a non-computing adapter throws there, treated as
 * no adapter. */
export function detectBackend(): ComputeBackendKind {
  // Bun first: under Bun, navigator.gpu is only ever the Dawn GPU
  // this library installed (acquireDawn), so the Bun path is
  // "dawn" whenever the addon resolves — the browser check below
  // is for real browsers only.
  if (typeof Bun !== "undefined") {
    try {
      Bun.resolveSync("webgpu", import.meta.url);
      return "dawn";
    } catch {
      // Fall through to the named error below.
    }
  } else {
    const maybeGpu = (globalThis as { navigator?: { gpu?: unknown } }).navigator?.gpu;
    if (typeof maybeGpu !== "undefined" && maybeGpu !== null) return "browser-webgpu";
  }
  throw new Error(
    "no GPU compute backend: navigator.gpu is absent and the Dawn addon (webgpu@0.6.2) did not resolve — " +
      "run `bun add webgpu@0.6.2` (and on Linux install mesa-vulkan-drivers for the lavapipe software Vulkan driver). " +
      "The CPU sweep is a test oracle, not a runtime fallback (V4_SIM_SPEC.md §9.2).",
  );
}

/** A GPU backend (dawn or browser-webgpu): the device is acquired
 * lazily on the first run() — for "dawn" via acquireDawn (which
 * runs the trivial-dispatch computing check), for
 * "browser-webgpu" via requestGpuDevice (navigator.gpu) — and
 * reused across runs. dispose() destroys the device (and, for
 * Dawn, removes the navigator.gpu reference acquireDawn
 * installed); it is idempotent. */
function makeGpuBackend(kind: "dawn" | "browser-webgpu"): ComputeBackend {
  let handle: DawnHandle | null = null;
  let device: GPUDevice | null = null;
  let disposed = false;

  async function ensureDevice(): Promise<GPUDevice> {
    if (disposed) throw new Error("compute backend is disposed");
    if (device) return device;
    if (kind === "dawn") {
      handle = await acquireDawn();
      device = handle.device;
    } else {
      device = await requestGpuDevice();
    }
    return device;
  }

  return {
    kind,
    run: async (job: ComputeJob): Promise<ComputeResult> => {
      if (!job.prepared) {
        throw new Error(
          "ComputeJob has no prepared sim — pass `prepared` (prepareSim). " +
            "A job with the full §9.1 shape (slices + gridDesc + seedTiers + tools + segments + bins) " +
            "but no `prepared` is not yet wired (no caller constructs one yet).",
        );
      }
      const dev = await ensureDevice();
      const res = await simulateGpu(job.prepared, dev);
      return {
        bytes: res.heights.byteLength,
        moves: job.prepared.flat.moves.length,
        heights: res.heights,
        ms: res.ms,
        segments: res.segments,
        dispatches: res.dispatches,
        adapter: res.adapter,
        backendLabel: backendLabelForAdapter(res.adapter ?? "", kind),
        sliceOutcomes: res.sliceOutcomes,
        finalTiers: res.finalTiers,
        deltaLogBytes: res.deltaLogBytes,
        gpuMs: res.gpuMs,
        readbackMs: res.readbackMs,
      };
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      if (handle) {
        handle.dispose();
        handle = null;
      } else if (device) {
        try {
          device.destroy();
        } catch {
          // Already destroyed — dispose is idempotent.
        }
        device = null;
      }
    },
  };
}

/** Create a backend of the requested kind. "cpu" throws at runtime
 * — the CPU backend is a test oracle, not a runtime backend; use a
 * virtual GPU (V4_SIM_SPEC.md §9.1). Tests use the CPU sweep
 * directly (lib/execution/sim.ts simulateAll) as the oracle. */
export function createComputeBackend(kind: ComputeBackendKind): ComputeBackend {
  if (kind === "cpu") {
    throw new Error(
      "the CPU backend is a test oracle, not a runtime backend — use a virtual GPU (V4_SIM_SPEC.md §9.1, §10)",
    );
  }
  return makeGpuBackend(kind);
}
