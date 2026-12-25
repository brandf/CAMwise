// server/webgpu_probe_bundle.test.ts — WebGPU sim probe bundle
// builds browser-clean (v428webgpuprobebundle, Round 9 residual
// of v428runlaunchers).
//
// Measured on base v4 f8284bb9: `bun server/run-webgpu-sim-probe.ts`
// dies before Chrome — its Bun.build (target: "browser") throws
//   Browser build cannot import Node.js builtin: "module"
//     at node_modules/webgpu/index.js:3 (createRequire)
// Decomposition: probe entry -> lib/execution/sim_gpu.ts ->
// requestSimDevice from lib/execution/dawn.ts -> dynamic
// import("webgpu") in acquireDawn. The browser never calls
// acquireDawn (navigator.gpu is the browser path), but the
// bundler resolves the dynamic specifier anyway and pulls the
// Node-only Dawn addon package into the browser graph.
// lib/app/view_build.ts hit the identical reach via the
// execution barrel and keeps `webgpu` out of the view bundle;
// the probe driver never got the same boundary, so the agent
// cannot probe the WebGPU sim backend on any machine.
//
// M2 shape this leg pins:
//   - The driver's own build (buildWebgpuProbeBundle, shared —
//     no duplicated options) succeeds for target "browser".
//   - Hostile: the emitted bundle carries no Node/Dawn residue
//     (no createRequire, no dawn.node, no acquireDawn, no
//     node: specifier, no bare import("webgpu") left for the
//     browser to resolve) and does carry the probe verdict
//     machinery (WEBGPU DONE / VERDICT) — browser-clean, not
//     just buildable.
//   - Census: the driver builds via the shared function, no
//     own Bun.build left to drift.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test server/webgpu_probe_bundle.test.ts
import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { buildWebgpuProbeBundle } from "./webgpu-probe-bundle";

const SCRATCH_ROOT =
  process.env.TMPDIR ?? join(import.meta.dir, "..", "..", "tmp-scratch");
const SCRATCH = join(SCRATCH_ROOT, `v428webgpuprobebundle-${process.pid}`);

describe("webgpu sim probe bundle (v428webgpuprobebundle)", () => {
  test("driver build succeeds browser-clean, no Node/Dawn residue", async () => {
    mkdirSync(SCRATCH, { recursive: true });
    try {
      const built = await buildWebgpuProbeBundle(SCRATCH);
      expect(
        built.success,
        built.logs.map((l) => l.message).join("; "),
      ).toBe(true);
      const bundle = readFileSync(
        join(SCRATCH, "webgpu-sim-probe.js"), "utf-8");
      // The probe itself is in there.
      expect(bundle).toContain("WEBGPU DONE:");
      expect(bundle).toContain("VERDICT: ");
      // Hostile: nothing Node-only survived into the browser
      // bundle for the page to trip over at load or call time.
      for (const residue of [
        "createRequire",
        "dawn.node",
        "acquireDawn",
        "node:",
        'import("webgpu")',
        "import('webgpu')",
      ]) {
        expect(bundle, `no ${residue} in bundle`).not.toContain(residue);
      }
    } finally {
      rmSync(SCRATCH, { recursive: true, force: true });
    }
  }, 60000);

  test("census: driver builds via the shared function only", () => {
    const src = readFileSync(
      join(import.meta.dir, "run-webgpu-sim-probe.ts"), "utf-8");
    expect(src).toContain("buildWebgpuProbeBundle");
    expect(src).toContain('from "./webgpu-probe-bundle"');
    expect(src).not.toContain("Bun.build");
  });
});
