// app/view_build.ts — the 3D view bundle build, in-process (V4.10 slice E).
//
// Bundles the 3D view entry (lib/view/entry.ts, three.js included)
// into server/public/vendor/view3d.js. The bundle is a BUILD
// ARTIFACT, not checked in (see .gitignore).
//
// This used to run as a spawned script (ts/view3d/build.ts,
// invoked by the server at startup and by the CLI's build-view3d
// / serve). The spawn is gone: the server and the CLI call
// ensureView3dBundle() in-process, and the build script was
// deleted at the V4.14 cutover. A failed build never blocks the
// server; the view falls back to the toolpath list.
//
// Home is app/, not view/: the build is an app-level operation
// (the CLI and the server call it), and the import lint forbids
// app/ importing view/ — view/ is a side consumer nobody above
// it may import. The view's own contract (ViewJobData) stays in
// lib/view/index.ts; this file is only the bundle build.
//
// Stale = the bundle is missing, or any input (entry, model,
// three's package.json, or one of the engine modules the entry
// imports) is newer than the bundle. The build is deterministic
// for a pinned three version (bun.lock), so a rebuild of
// unchanged inputs is a no-op for the page.

import { existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

/** The result of one ensure call — the same shape the old
 * script's --json output carried, so the server log lines and
 * the CLI's build-view3d envelope are unchanged. */
export interface View3dBuildResult {
  ok: boolean;
  built: boolean;
  bundle: string;
  reason?: string;
  error?: string;
  message?: string;
}

export interface EnsureView3dBundleOptions {
  /** Rebuild even when up to date. */
  force?: boolean;
  /** Repo root (defaults to the root above lib/). The server and
   * the CLI pass nothing; tests point it at a fixture tree. */
  root?: string;
}

/** Bundle inputs, relative to the repo root — the entry plus
 * every module it imports (V3.4/V3.5: the sim engine + tool
 * profiles, the seek engine + GPU backend; V3.15: the clamp
 * check) and three's package.json. A change to any of them must
 * rebuild the bundle.
 *
 * The entry imports the engine modules from the library
 * directly (lib/view/entry.ts imports lib/execution/index.ts
 * and lib/model/index.ts), and lib/execution/sim.ts imports
 * the model barrel, which re-exports the whole model dir —
 * so the bundle's content depends on those lib/ files too.
 * They are listed explicitly here: the slice C battery never
 * rebuilt the bundle after lib/model/progress.ts landed
 * (only the shims were watched), so the served bundle stayed
 * pre-progress.ts and the DOM harness passed against a stale
 * bundle while the fresh build threw in the browser (a
 * top-level `new AsyncLocalStorage()` — node:async_hooks is
 * an empty stub for the browser target). progress.ts now
 * constructs its store lazily, and this list closes the
 * staleness gap that hid the break. */
const INPUTS = [
  "lib/view/entry.ts",
  "lib/execution/moves.ts",
  "lib/execution/sim.ts",
  "lib/model/tools.ts",
  "lib/execution/sim_seek.ts",
  "lib/execution/sim_playback.ts",
  "lib/execution/sim_playback_gpu.ts",
  "lib/view/progplay.ts",
  "lib/execution/sim_gpu.ts",
  "lib/execution/sim_gpu_v2.ts",
  "lib/execution/sim_grid.ts",
  "lib/execution/clamp_check.ts",
  "lib/execution/compute.ts",
  "lib/execution/dawn.ts",
  "lib/model/index.ts",
  "lib/model/errors.ts",
  "lib/model/progress.ts",
  "lib/model/config.ts",
  "lib/model/config-validate.ts",
  "lib/model/z_zero.ts",
  "lib/model/job.ts",
  "lib/model/job-store.ts",
  "node_modules/three/package.json",
];

function mtime(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

/** Ensure the view bundle exists and is fresh; build it when it
 * is missing or stale. Returns the result (never throws for a
 * known failure — three missing, build failed); an unexpected
 * failure (Bun.build itself throwing) propagates as an
 * exception, and the caller reports it as internal_error. */
export async function ensureView3dBundle(
  opts: EnsureView3dBundleOptions = {},
): Promise<View3dBuildResult> {
  const root = opts.root ?? resolve(import.meta.dir, "..", "..");
  const bundle = join(root, "server", "public", "vendor", "view3d.js");
  const newestInput = Math.max(...INPUTS.map((rel) => mtime(join(root, rel))));
  const bundleMtime = existsSync(bundle) ? mtime(bundle) : 0;
  if (!opts.force && bundleMtime > 0 && newestInput <= bundleMtime) {
    return { ok: true, built: false, bundle, reason: "up to date" };
  }
  if (!existsSync(join(root, "node_modules", "three", "package.json"))) {
    return {
      ok: false,
      built: false,
      bundle,
      error: "three_missing",
      message: "three is not installed — run `bun install three` in the repo root first",
    };
  }
  const reason = !existsSync(bundle)
    ? "bundle missing"
    : opts.force
      ? "forced rebuild"
      : "inputs newer than bundle";
  const result = await Bun.build({
    entrypoints: [join(root, "lib", "view", "entry.ts")],
    outdir: join(root, "server", "public", "vendor"),
    // Bun names the output after the entry file (entry.js) unless
    // told otherwise — the served name is view3d.js.
    naming: { entry: "view3d.js" },
    target: "browser",
    // Classic script, not ESM: the app loads the bundle with a
    // plain <script> tag, and an `export{...}` footer would be a
    // SyntaxError there. The entry assigns window.MldxfView3d
    // itself, so no module exports are needed.
    format: "iife",
    minify: true,
    // The `webgpu` npm package stays OUT of the browser bundle
    // (V4.20 slice 4 regression, found by the V4.18 walkthrough):
    // lib/execution/dawn.ts dynamically imports it, and the
    // bundle reaches dawn.ts via the execution barrel
    // (sim_gpu.ts / compute.ts), so a plain browser build tries
    // to bundle webgpu/index.js — which imports the Node
    // builtins `module`, `node:path`, `node:url` — and Bun
    // refuses ("Browser build cannot import Node.js builtin").
    // The browser never calls acquireDawn (detectBackend
    // returns "browser-webgpu" when Bun is undefined; the Dawn
    // path is Bun-only), so the specifier is never evaluated
    // there — and Bun tree-shakes the unreachable import out of
    // the bundle entirely. Without this the build fails, the
    // server serves no view, and the 3D view falls back to the
    // toolpath list on every fresh checkout (the Nov 27 bundle
    // predates slice 4, which is why older trees still worked).
    external: ["webgpu"],
  });
  if (!result.success) {
    const detail = result.logs.map((l) => l.message).join("; ");
    return {
      ok: false,
      built: false,
      bundle,
      error: "build_failed",
      message: detail || "bun build failed",
    };
  }
  return { ok: true, built: true, bundle, reason };
}
