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
//      or "swiftshader" (browser) — those kinds land with the
//      bundling spike (spec §9.3), not here.
//   4. Else, a NAMED ERROR (never a silent CPU fallback): the error
//      names the missing piece and the install step.
//
// The backend actually used is recorded in the job (like the sim
// pitch) and surfaced in the UI status line — never silent (scope
// §6.2). V4.12 owns the sim port (the job's `sim.backend`,
// spec §7.4); this interface is the backend boundary, not the
// sim's API.
//
// V4.11 bridge: the full ComputeJob/ComputeResult shape (slice
// list, grid, seed tiers, tool table — spec §9.1) is V4.20's
// interface, not this one. Until V4.12 defines the sim port,
// run() takes a prepared sim (`job.prepared`, from
// lib/execution/sim.ts prepareSim) and returns its heights —
// that is how the container proof runs through this interface
// without inventing the V4.20 shape early. run() without a
// prepared sim throws a clear error, never zeros.

import type { Move } from "../model/index.ts";
import type { PreparedSim } from "./sim.ts";
import { requestGpuDevice, simulateGpu } from "./sim_gpu.ts";
import type { DawnHandle } from "./dawn.ts";
import { acquireDawn } from "./dawn.ts";

/** The compute backend kinds. "cpu" remains in the union for the
 * test tree only — detectBackend() never returns it at runtime and
 * createComputeBackend("cpu") throws. */
export type ComputeBackendKind = "browser-webgpu" | "dawn" | "cpu";

/** One compute job: the dexel sim's input. The sim runs the same
 * passes on every backend; the backend only changes where they
 * execute. (The full sim input shape — stock, moves, pitch — is
 * defined by the sim port, V4.12; this is the backend boundary,
 * not the sim's API.) */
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
   * throws without it. V4.12 replaces this with the full job
   * shape (spec §9.1); V4.20's interface carries the slice list,
   * grid, seed tiers, and tool table. */
  prepared?: PreparedSim;
}

/** The result of a compute job. The shape is deliberately minimal
 * here — V4.12 defines the sim's full result. The optional fields
 * are the V4.11 bridge: run() returns the simmed heights and the
 * run stats alongside the minimal bytes/moves. */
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
          "ComputeJob has no prepared sim — pass `prepared` (prepareSim). V4.12 will define the full job shape (V4_SIM_SPEC.md §9.1).",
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
