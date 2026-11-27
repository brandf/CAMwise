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

const store = new AsyncLocalStorage<{ sink: ((line: string) => void) | null }>();

export function progress(message: string): void {
  const current = store.getStore();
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
  return store.run({ sink }, fn);
}
