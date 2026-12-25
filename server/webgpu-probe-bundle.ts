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
// the dynamic specifier, and without a boundary it pulls
// webgpu/index.js (createRequire from Node's `module` builtin)
// into the browser build and Bun refuses: "Browser build
// cannot import Node.js builtin: module" (measured base
// f8284bb9, driver dead pre-Chrome rc=1). lib/app/view_build.ts
// keeps `webgpu` external for the identical reach via the
// execution barrel; this is the same boundary for the probe.
// With it, Bun tree-shakes the unreachable Dawn import out of
// the bundle entirely (leg asserts no createRequire /
// dawn.node / acquireDawn / node: / bare import("webgpu")
// residue) and the page runs the real CPU + navigator.gpu
// backends.
import { join } from "node:path";

const REPO = join(import.meta.dir, "..");

/** Build the probe bundle into `outdir` (driver: the served
 * vendor dir; leg: scratch). `entrypoint` is a test seam for
 * the hostile leg (a Node-builtin entry must refuse by name).
 * Throws `webgpu_probe_bundle_build_failed: <detail>` on any
 * build failure — never a bare AggregateError. */
export async function buildWebgpuProbeBundle(
  outdir: string,
  entrypoint: string = join(REPO, "server", "webgpu-sim-probe-entry.ts"),
) {
  let built;
  try {
    built = await Bun.build({
      entrypoints: [entrypoint],
      outdir,
      naming: "webgpu-sim-probe.js",
      target: "browser",
      // Dawn stays out of the browser bundle (see header):
      // acquireDawn is Bun-only, the browser path is
      // navigator.gpu, so the specifier is never evaluated
      // in the page.
      external: ["webgpu"],
    });
  } catch (e) {
    const detail =
      e instanceof AggregateError
        ? e.errors.map((x) => String((x as Error)?.message ?? x)).join("; ")
        : String((e as Error)?.message ?? e);
    throw new Error(`webgpu_probe_bundle_build_failed: ${detail}`);
  }
  if (!built.success) {
    throw new Error(
      "webgpu_probe_bundle_build_failed: " +
        built.logs.map((l) => l.message).join("; "),
    );
  }
  return built;
}
