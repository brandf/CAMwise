// model/progress.ts — progress lines (V4.7) + the in-process
// progress sink (V4.10 slice C).
//
// Progress lines go to stderr (mldxf.py progress), so the
// stdout envelope stays exactly one JSON object. The CLI
// prints them there; the server's in-process runs capture
// them instead: runWithProgressSink wraps a run so every
// progress() call inside it — including the synchronous
// stretches of the pipeline — is delivered to the sink
// (the run's progress buffer + SSE) and NOT to stderr,
// matching the old server, which consumed the child CLI's
// stderr into the run. AsyncLocalStorage scopes the sink per
// run, so two concurrent jobs' lines never interleave (the
// old design got that separation from per-process stderr).
// With no sink installed, progress() is exactly console.error.
//
// It lives in the model layer (not app) so every layer that
// emits run output — pipeline, execution, app — can route
// through it without an import-direction violation; it is
// the same kind of cross-cutting run plumbing as
// throwIfCancelled in errors.ts.

import { AsyncLocalStorage } from "node:async_hooks";

/** Created lazily on first use, never at module load: the
 * view3d browser bundle includes this module (via the model
 * barrel — lib/execution/sim.ts imports throwIfCancelled from
 * it), and a top-level `new AsyncLocalStorage()` throws there —
 * Bun stubs node:async_hooks as an empty object for the
 * browser target, so the bundle fails to evaluate and the 3D
 * view never mounts (DOM harness v3.3, 79/3). Nothing in the
 * browser ever calls progress() or runWithProgressSink(), so
 * the constructor never runs there. In Bun/Node the first
 * call creates the single store, exactly as before. */
let store: AsyncLocalStorage<{ sink: ((line: string) => void) | null }> | null = null;

function getStore(): AsyncLocalStorage<{ sink: ((line: string) => void) | null }> {
  if (!store) store = new AsyncLocalStorage<{ sink: ((line: string) => void) | null }>();
  return store;
}

export function progress(message: string): void {
  const current = getStore().getStore();
  if (current?.sink) {
    current.sink(message);
    return;
  }
  console.error(message);
}

/** Run `fn` with a progress sink installed for its (async)
 * duration. The sink receives every progress() line emitted
 * inside the call, including from synchronous code called
 * within it. */
export function runWithProgressSink<T>(
  sink: (line: string) => void,
  fn: () => T,
): T {
  return getStore().run({ sink }, fn);
}
