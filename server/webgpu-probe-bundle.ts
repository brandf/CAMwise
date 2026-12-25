// server/webgpu-probe-bundle.ts — the WebGPU sim probe bundle
// build (test-only), shared by the driver
// (server/run-webgpu-sim-probe.ts) and its regression leg
// (server/webgpu_probe_bundle.test.ts) so the leg builds
// exactly what the driver builds — no duplicated build options
// drifting apart.
//
// The entry (server/webgpu-sim-probe-entry.ts) imports the sim
// backends directly: lib/execution/sim.ts (CPU),
// sim_gpu.ts (compare + device request) and sim_gpu_v2.ts
// (simulateGpu). sim_gpu.ts imports requestSimDevice from
// lib/execution/dawn.ts, and dawn.ts dynamically imports the
// npm `webgpu` package (the Dawn N-API addon, Bun/Node-only)
// inside acquireDawn. That makes dawn.ts part of the browser
// bundle graph even though the browser never calls acquireDawn
// (it uses navigator.gpu) — the bundler still has to resolve
// the dynamic specifier. lib/app/view_build.ts documents the
// same reach for the view bundle.
import { join } from "node:path";

const REPO = join(import.meta.dir, "..");

/** Build the probe bundle into `outdir` (driver: the served
 * vendor dir; leg: scratch). Returns the Bun.build result;
 * a resolution failure throws out of Bun.build itself. */
export async function buildWebgpuProbeBundle(outdir: string) {
  return Bun.build({
    entrypoints: [join(REPO, "server", "webgpu-sim-probe-entry.ts")],
    outdir,
    naming: "webgpu-sim-probe.js",
    target: "browser",
  });
}
