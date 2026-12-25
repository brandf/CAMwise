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
// Second failure measured once the bundle built (deep TMPDIR,
// socket ~125): page reached, navigator.gpu present
// (SwiftShader), CPU sim 2.9 s, then invalid v2 pipeline —
// 11 storage buffers vs device limit 10 — because
// GPU_V2_MIN_STORAGE_BUFFERS still said 9 (pre-xs/staging);
// sim hung, driver died on CDP timeout. M2 also pins the
// minimum to the WGSL census + named insufficient-adapter
// refusal (entry reports UNAVAILABLE, driver poll tolerates
// busy page to its bound and names webgpu_probe_timeout).
//
// M2 shape this leg pins:
//   - The driver's own build (buildWebgpuProbeBundle, shared —
//     no duplicated options) succeeds for target "browser".
//   - Hostile: the emitted bundle carries no Node/Dawn residue
//     (no createRequire, no dawn.node, no acquireDawn, no
//     node: specifier left for the browser to resolve, no bare
//     import("webgpu")) and does carry the probe verdict
//     machinery (WEBGPU DONE / VERDICT) — browser-clean, not
//     just buildable. (Bun's node:path polyfill rides along
//     via the model barrel — a `// node:path` section header,
//     same as the view bundle; the e2e page run is the proof
//     it loads.)
//   - Census: the driver builds via the shared function, no
//     own Bun.build left to drift.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test server/webgpu_probe_bundle.test.ts
import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildWebgpuProbeBundle } from "./webgpu-probe-bundle";
import {
  GPU_V2_MIN_STORAGE_BUFFERS,
  requestSimDevice,
} from "../lib/execution/dawn.ts";
import { GPU_SHADER_WGSL_V2 } from "../lib/execution/sim_gpu_v2.ts";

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
        'from "node:',
        'require("node:',
        'import("node:',
        'import("webgpu")',
        "import('webgpu')",
      ]) {
        expect(bundle, `no ${residue} in bundle`).not.toContain(residue);
      }
    } finally {
      rmSync(SCRATCH, { recursive: true, force: true });
    }
  }, 60000);

  test("hostile: Node-builtin entry refuses by name, never bare AggregateError", async () => {
    mkdirSync(SCRATCH, { recursive: true });
    try {
      const badEntry = join(SCRATCH, "bad-entry.ts");
      writeFileSync(
        badEntry,
        'import { createRequire } from "module";\nconsole.log(createRequire);\n',
      );
      await expect(
        buildWebgpuProbeBundle(join(SCRATCH, "out"), badEntry),
      ).rejects.toThrow("webgpu_probe_bundle_build_failed:");
    } finally {
      rmSync(SCRATCH, { recursive: true, force: true });
    }
  }, 60000);

  // Second measured failure once the bundle built: the page
  // reached navigator.gpu (SwiftShader, maxStorageBuffers 10),
  // CPU sim ran 2.9 s, then the v2 pipeline was invalid —
  // 11 storage buffers vs limit 10 — because
  // GPU_V2_MIN_STORAGE_BUFFERS still said 9 from before the
  // xs/staging bindings landed. The sim hung on the invalid
  // pipeline (driver CDP timeout, OOM) instead of refusing.
  test("storage-buffer minimum censuses the v2 WGSL, insufficient adapter refuses by name", async () => {
    const storageBindings = GPU_SHADER_WGSL_V2.match(
      /@binding\(\d+\) var<storage/g,
    )?.length;
    expect(storageBindings).toBe(GPU_V2_MIN_STORAGE_BUFFERS);
    const fakeAdapter = (max: number) =>
      ({
        limits: { maxStorageBuffersPerShaderStage: max },
        requestDevice: async (desc: unknown) => ({ desc }),
      }) as unknown as GPUAdapter;
    // SwiftShader-shaped adapter: named refusal, no device.
    await expect(
      requestSimDevice(fakeAdapter(GPU_V2_MIN_STORAGE_BUFFERS - 1)),
    ).rejects.toThrow("gpu_adapter_storage_buffers_below_min:");
    // Sufficient adapter: device requested at the clamped limit.
    const dev = (await requestSimDevice(
      fakeAdapter(GPU_V2_MIN_STORAGE_BUFFERS),
    )) as unknown as { desc: { requiredLimits: Record<string, number> } };
    expect(
      dev.desc.requiredLimits.maxStorageBuffersPerShaderStage,
    ).toBe(GPU_V2_MIN_STORAGE_BUFFERS);
  });

  test("census: driver builds via the shared function only", () => {
    const src = readFileSync(
      join(import.meta.dir, "run-webgpu-sim-probe.ts"), "utf-8");
    expect(src).toContain("buildWebgpuProbeBundle");
    expect(src).toContain('from "./webgpu-probe-bundle"');
    expect(src).not.toContain("Bun.build");
  });
});
