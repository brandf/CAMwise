// execution/dawn.ts — Dawn-in-Bun device acquisition (V4.11).
//
// The Bun CLI has no built-in WebGPU (navigator.gpu does not exist
// in Bun), so the CLI's GPU backend is Google's Dawn via the npm
// `webgpu` package — exact pin `webgpu@0.6.2`, a prebuilt N-API
// addon (dawn.node) exposing `create()` (V4_SCOPE.md §6;
// docs-v4/spike-compute/SPIKE.md — §§11–12 in v4, §§1–10 incl.
// the §1–§2 route evidence on the v4-compute branch only). One
// WGSL path: the device acquired here runs the same GPU_SHADER_WGSL
// as the browser backend (lib/execution/sim_gpu.ts).
//
// Acquisition, step by step (mirrors the spike probe's
// `acquireDawn` in docs-v4/spike-compute/probe-062.ts — that
// probe exists only on the v4-compute branch, not in v4):
//   1. Dynamically import the `webgpu` package. Dynamic, not
//      static: a static import would load the native addon at
//      module load time. (Browser bundles DO reach this module
//      — sim_gpu.ts imports requestSimDevice from here — so
//      every browser build keeps `webgpu` external:
//      lib/app/view_build.ts for the view bundle,
//      server/webgpu-probe-bundle.ts for the sim probe. The
//      browser never calls acquireDawn.) The addon loads only
//      when a Dawn device is actually
//      acquired. The blocked postinstall (node
//      build/postinstall.js) is NOT run — the prebuilt
//      dist/linux-x64/dawn.node ships in the package and index.js
//      requires it directly.
//   2. Install the package's globals (GPUBufferUsage / GPUMapMode /
//      GPUDevice, ...) onto globalThis — sim_gpu.ts declares those
//      names as type-only and reads them at runtime.
//   3. Install the GPU object as navigator.gpu, so
//      requestGpuDevice() (sim_gpu.ts) works unchanged under Bun.
//   4. requestAdapter(); a null adapter is a named error, never a
//      fake device. requestAdapterInfo() is tolerated when absent
//      (the null backend's stub adapter has none — recorded as
//      infoQuirk, not a failure).
//   5. The computing check (V4_SIM_SPEC.md §9.2 rule 2): a
//      trivial dispatch writes 42 and reads it back. An adapter
//      without a computing backend (the null backend) accepts the
//      calls and computes nothing — its readback is garbage, so it
//      must never be accepted. A failed check destroys the device
//      and throws a named error.
//   6. Lifetime: dispose() destroys the device and removes the
//      navigator.gpu reference this module installed — else the
//      process hangs (spike-compute SPIKE.md §2, v4-compute
//      branch only). Dispose is idempotent.
//
// What this module does NOT do: pick the backend (compute.ts
// detectBackend), choose the Vulkan driver (the system Vulkan
// loader finds lavapipe via /usr/share/vulkan/icd.d/; the bundled
// ICD/loader proof is docs-v4/spike-compute/SPIKE.md §§11–12,
// V4_SIM_SPEC.md §9.3), or
// run a sim (simulateGpu in sim_gpu.ts takes the device).

/** The info requestAdapterInfo() returns (empty when the adapter
 * is a stub without it — see infoQuirk). */
export type DawnAdapterInfo = {
  vendor: string;
  architecture: string;
  device: string;
  description: string;
};

/** A live Dawn device, with its lifetime owned by the caller. */
export type DawnHandle = {
  /** The GPU object from create() (also installed as navigator.gpu). */
  gpu: unknown;
  adapter: GPUAdapter;
  device: GPUDevice;
  /** Adapter info (empty strings when the adapter is a stub). */
  info: DawnAdapterInfo;
  /** Non-null when the adapter lacks requestAdapterInfo — the
   * acquisition quirk, recorded, not a failure. */
  infoQuirk: string | null;
  /** Destroy the device and remove the navigator.gpu reference
   * installed by acquireDawn. Idempotent. */
  dispose(): void;
};

/** The trivial dispatch: one workgroup writes 42 into out[0]; the
 * value is read back through a MAP_READ buffer. Proves the shader
 * compiles, a dispatch executes, and a readback returns. Precondition:
 * the `webgpu` globals are installed (acquireDawn does this) — the
 * function reads GPUBufferUsage / GPUMapMode off globalThis.
 * Exported: the computing check in acquireDawn uses it, and tests
 * use it as the negative control for a non-computing backend. */
/** The v2 sweep pipeline's storage-buffer count (11 bindings:
 * planes, segments, chunkMeta, binOffsets, binIndices,
 * tableOffsets, tables, dispatchTiles, xsOffsets, xsData,
 * staging — params is uniform, not counted; the leg in
 * server/webgpu_probe_bundle.test.ts censuses
 * GPU_SHADER_WGSL_V2 against this constant so it cannot drift
 * stale again). The WebGPU default
 * maxStorageBuffersPerShaderStage is 8, so a device created
 * without this limit cannot create the pipeline — and the
 * failure surfaces as a cryptic pipeline-validation error,
 * not a named one. Measured v428webgpuprobebundle: this
 * constant still said 9 (pre-xs/staging) while the shader
 * grew to 11, so headless Chromium's SwiftShader adapter
 * (max 10) passed the gate, created an invalid pipeline, and
 * the sim hung instead of refusing by name. */
export const GPU_V2_MIN_STORAGE_BUFFERS = 11;
export const GPU_V2_WANT_STORAGE_BUFFERS = 16;

/** Request a device with the storage-buffer limit the sim
 * pipelines need, clamped to what the adapter supports.
 * Throws a named error when the adapter cannot support the
 * minimum (the v2 pipeline cannot run on it at all — no
 * fallback, the CPU path is the oracle only). */
export async function requestSimDevice(adapter: GPUAdapter): Promise<GPUDevice> {
  const max = adapter.limits.maxStorageBuffersPerShaderStage;
  if (max < GPU_V2_MIN_STORAGE_BUFFERS) {
    throw new Error(
      `gpu_adapter_storage_buffers_below_min: GPU adapter supports ` +
        `maxStorageBuffersPerShaderStage ${max}, below the ` +
        `${GPU_V2_MIN_STORAGE_BUFFERS} the v2 sweep pipeline needs ` +
        `(${GPU_V2_MIN_STORAGE_BUFFERS} storage buffers: planes, segments, ` +
        `chunkMeta, binOffsets, binIndices, tableOffsets, tables, ` +
        `dispatchTiles, xsOffsets, xsData, staging) — the CPU backend ` +
        `is the fallback`,
    );
  }
  return adapter.requestDevice({
    requiredLimits: {
      maxStorageBuffersPerShaderStage: Math.min(GPU_V2_WANT_STORAGE_BUFFERS, max),
    },
  });
}

export async function trivialDispatch(device: GPUDevice): Promise<{ value: number; ms: number }> {
  const t0 = performance.now();
  const wgsl = /* wgsl */ `
    @group(0) @binding(0) var<storage, read_write> out: array<u32>;
    @compute @workgroup_size(1) fn main() { out[0] = 42u; }
  `;
  const G = globalThis as unknown as {
    GPUBufferUsage: { STORAGE: number; COPY_SRC: number; COPY_DST: number; MAP_READ: number };
    GPUMapMode: { READ: number };
  };
  if (!G.GPUBufferUsage || !G.GPUMapMode) {
    throw new Error("Dawn: webgpu globals are not installed — call acquireDawn() first (it installs them)");
  }
  const outBuf = device.createBuffer({
    size: 4,
    usage: G.GPUBufferUsage.STORAGE | G.GPUBufferUsage.COPY_SRC | G.GPUBufferUsage.COPY_DST,
  });
  const readBuf = device.createBuffer({
    size: 4,
    usage: G.GPUBufferUsage.MAP_READ | G.GPUBufferUsage.COPY_DST,
  });
  const module = device.createShaderModule({ code: wgsl });
  const pipeline = device.createComputePipeline({
    layout: "auto",
    compute: { module, entryPoint: "main" },
  });
  const bindGroup = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: outBuf } }],
  });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bindGroup);
  pass.dispatchWorkgroups(1);
  pass.end();
  device.queue.submit([encoder.finish()]);
  const copyEncoder = device.createCommandEncoder();
  copyEncoder.copyBufferToBuffer(outBuf, 0, readBuf, 0, 4);
  device.queue.submit([copyEncoder.finish()]);
  await readBuf.mapAsync(G.GPUMapMode.READ);
  const value = new Uint32Array(readBuf.getMappedRange().slice(0))[0];
  readBuf.unmap();
  outBuf.destroy();
  readBuf.destroy();
  return { value, ms: performance.now() - t0 };
}

/** Acquire a Dawn device with the given create() options (default:
 * whatever Dawn picks — Vulkan, then the system default). Throws a
 * named error when there is no adapter, and when the adapter does
 * not compute (the trivial-dispatch check). The caller owns the
 * handle and must dispose() it (device.destroy + navigator.gpu
 * removal), or the process hangs. */
export async function acquireDawn(options: string[] = []): Promise<DawnHandle> {
  const pkg = (await import("webgpu")) as unknown as {
    create: (options: string[]) => {
      requestAdapter: () => Promise<GPUAdapter | null>;
    };
    globals: Record<string, unknown>;
  };
  Object.assign(globalThis, pkg.globals);
  const gpu = pkg.create(options);
  const g = globalThis as unknown as { navigator?: { gpu?: unknown } };
  const hadNavigator = typeof g.navigator !== "undefined";
  if (g.navigator) {
    g.navigator.gpu = gpu;
  } else {
    g.navigator = { gpu };
  }
  let device: GPUDevice | null = null;
  const dispose = () => {
    if (device) {
      try {
        device.destroy();
      } catch {
        // Already destroyed — dispose is idempotent.
      }
      device = null;
    }
    const nav = (globalThis as unknown as { navigator?: { gpu?: unknown } }).navigator;
    if (nav && "gpu" in nav) delete nav.gpu;
    if (!hadNavigator) delete (globalThis as unknown as { navigator?: unknown }).navigator;
  };
  try {
    const adapter = await gpu.requestAdapter();
    if (!adapter) {
      throw new Error(
        "Dawn: requestAdapter() returned null — no Dawn adapter on this machine " +
          "(on Linux install mesa-vulkan-drivers for the lavapipe software Vulkan driver, or run on a machine with a GPU)",
      );
    }
    // The null backend's adapter is a minimal stub: it has no
    // requestAdapterInfo at all (measured Nov 27, 2026). Tolerate
    // that and record empty info rather than failing acquisition —
    // the trivial dispatch below is the control that proves
    // whether this adapter computes anything.
    let raw: {
      vendor?: string;
      architecture?: string;
      device?: string;
      description?: string;
    } = {};
    let infoQuirk: string | null = null;
    try {
      // requestAdapterInfo is newer than this TS lib's GPUAdapter
      // type — the adapter may or may not provide it at runtime.
      const withInfo = adapter as GPUAdapter & {
        requestAdapterInfo?: () => Promise<typeof raw>;
      };
      if (typeof withInfo.requestAdapterInfo !== "function") {
        throw new Error("adapter.requestAdapterInfo is not a function");
      }
      raw = await withInfo.requestAdapterInfo();
    } catch (e) {
      infoQuirk = (e as Error).message;
    }
    const info: DawnAdapterInfo = {
      vendor: raw.vendor ?? "",
      architecture: raw.architecture ?? "",
      device: raw.device ?? "",
      description: raw.description ?? "",
    };
    device = await requestSimDevice(adapter);
    const check = await trivialDispatch(device);
    if (check.value !== 42) {
      throw new Error(
        `Dawn: adapter does not compute — the trivial dispatch read back ${check.value} instead of 42 ` +
          "(the null backend accepts the calls and computes nothing; it must never be accepted as a backend)",
      );
    }
    return { gpu, adapter, device, info, infoQuirk, dispose };
  } catch (e) {
    dispose();
    throw e;
  }
}
