// execution/compute.ts — the compute backend interface
// (V4_SCOPE.md §6).
//
// The sim and the toolpath generator run on a compute backend.
// There are three: browser WebGPU (the website, where
// navigator.gpu exists), Dawn-in-Bun (the CLI, via the npm
// `webgpu` package — one WGSL path shared with the browser),
// and CPU (the fallback, always available). Bun has no
// built-in WebGPU — navigator.gpu does not exist in Bun — so
// the CLI never gets "browser-webgpu"; it gets Dawn or CPU.
//
// The interface is one WGSL path: a backend compiles the same
// WGSL shaders and runs the same dexel passes, so a sim result
// is backend-independent (the parity tests in V4.14 assert
// that). The backend only decides where the work runs.
//
// detectBackend is real code (it reads the environment it is
// running in), not a stub: in a browser it returns
// "browser-webgpu" when navigator.gpu exists, otherwise "cpu";
// in Bun it returns "cpu" until Dawn lands (V4.11) — it never
// returns "dawn" before then, so no caller can accidentally
// depend on a backend that does not exist yet.

import type { Move } from "../model/index.ts";

/** The three compute backends. */
export type ComputeBackendKind = "browser-webgpu" | "dawn" | "cpu";

/** One compute job: the dexel sim's input. The sim runs the
 * same passes on every backend; the backend only changes where
 * they execute. (The full sim input shape — stock, moves,
 * pitch — is defined by the sim port, V4.12; this is the
 * backend boundary, not the sim's API.) */
export interface ComputeJob {
  /** The moves to simulate, in cut order. */
  moves: Move[];
  /** The dexel pitch in mm (0.05 base, adaptive). */
  pitchMm: number;
  /** The stock bounds the dexels cover. */
  stock: { xMin: number; yMin: number; xMm: number; yMm: number; topMm: number };
}

/** The result of a compute job: per-move stock deltas (the
 * delta log the seek index reads). The shape is deliberately
 * minimal here — V4.12 defines the sim's full result. */
export interface ComputeResult {
  /** Bytes of delta-log data produced. */
  bytes: number;
  /** Moves simulated. */
  moves: number;
}

/** A compute backend: compile the WGSL once, run jobs. */
export interface ComputeBackend {
  readonly kind: ComputeBackendKind;
  /** Run one compute job on this backend. */
  run(job: ComputeJob): Promise<ComputeResult>;
  /** Release the backend's GPU/device resources. */
  dispose(): void;
}

/** Detect the best backend available in this environment.
 * Browser: "browser-webgpu" when navigator.gpu exists, else
 * "cpu". Bun/Node: "cpu" — Dawn lands in V4.11 and this
 * function is the only place that learns about it. */
export function detectBackend(): ComputeBackendKind {
  const maybeGpu = (globalThis as { navigator?: { gpu?: unknown } }).navigator?.gpu;
  if (typeof maybeGpu !== "undefined") return "browser-webgpu";
  return "cpu";
}

/** Create a backend of the requested kind. "dawn" throws until
 * V4.11 lands it — the kind is constructible only when the
 * backend exists. The CPU backend's run() throws until V4.11
 * as well: the CPU sim port is V4.11/V4.12 work, and a backend
 * that silently returned zeros would be worse than one that
 * refuses. */
export function createComputeBackend(kind: ComputeBackendKind): ComputeBackend {
  if (kind === "dawn") {
    throw new Error("Dawn backend lands in V4.11 (compute backends)");
  }
  if (kind === "browser-webgpu") {
    throw new Error("browser-webgpu backend lands in V4.11 (compute backends)");
  }
  return {
    kind: "cpu",
    run: async () => {
      throw new Error("CPU compute backend lands in V4.11 (compute backends)");
    },
    dispose: () => {},
  };
}
