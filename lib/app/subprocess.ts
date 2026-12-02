// app/subprocess.ts — the small process helpers the CLI still needs.
//
// V4.14 cutover: the child-process runner is gone. The CLI used to
// delegate stages not yet ported into the library to child processes
// — the guides script (mldxf_guides.py, venv python) and the view3d
// bundler (ts/view3d/build.ts, Bun) — exactly the way the Python CLI
// delegated to child processes. Both are in-process now (the guides
// live in lib/pipeline/guides.ts, the bundle build in
// lib/app/view_build.ts), and the venv python is deleted with T2, so
// runChild / runJsonChild / venvPython have no callers and no
// purpose. What remains is the repo-root + bun-executable resolution
// the `serve` command uses to spawn the server.

import { join } from "node:path";

/** The repo root (the CLI's own tree): lib/app is two levels
 * down from it. */
export function repoRoot(): string {
  return join(import.meta.dir, "..", "..");
}

/** The bun executable the CLI delegates through (bun on
 * PATH; the CLI itself runs under Bun, so this is the same
 * runtime). */
export function bunExecutable(): string {
  return process.env["CAMWISE_BUN"] ?? "bun";
}
