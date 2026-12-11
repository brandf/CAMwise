// pipeline/kernel_teardown.ts — leg-timeout-safe kernel
// teardown for test suites (v426disposelegtimeout,
// hooktimeoutcensus §4.3).
//
// The masking failure: a heavy leg (classifyStep / runStages)
// times out, bun abandons the async leg but still runs
// afterAll, and a bare kernel[Symbol.dispose]() deletes the
// OCCT kernel under the still-running leg. The leg's next
// kernel call throws an unhandled OcctError ("Cannot pass
// deleted object as a pointer of type OcctKernel*") between
// tests, masking the real timeout failure.
//
// The fix is tracking, not a longer timeout and not a grace
// delay: heavy legs register their promise with track(), and
// dispose(kernel) — called from afterAll — disposes
// synchronously when no tracked leg is in flight (normal
// teardown, no kernel leak across suites), no-ops when the
// kernel is unassigned (beforeAll hook failed/timed out; the
// hooktimeoutcensus guard, preserved), and otherwise defers
// the raw dispose until every tracked leg settles. The
// timed-out leg then finishes (or fails) against a live
// kernel and its timeout reports as itself. A genuinely
// failing leg settles before afterAll, so dispose is the
// normal synchronous path and the failure is never swallowed
// — track() returns the leg's own promise unchanged.
//
// A leg that never settles keeps its kernel until process
// exit; that is bounded (one kernel, one suite) and strictly
// better than deleting it mid-flight. Generic over any
// Disposable so this stays test-infra with no kernel-layer
// import; production callers keep owning their kernel
// directly (try/finally or `using`).

/** Anything with a Symbol.dispose — the Kernel shape. */
export interface Disposable {
  [Symbol.dispose](): void;
}

export type TeardownOutcome =
  /** Raw dispose ran synchronously (no leg in flight). */
  | "disposed"
  /** A leg is still in flight; raw dispose runs when it settles. */
  | "deferred"
  /** Kernel unassigned (hook failed); nothing to dispose. */
  | "unassigned"
  /** Dispose already ran or is already deferred; no-op. */
  | "already";

export interface KernelTeardown {
  /** Register a heavy leg's promise; returns it unchanged. */
  track<T>(leg: Promise<T>): Promise<T>;
  /** afterAll entry point. See TeardownOutcome. */
  dispose(kernel: Disposable | undefined | null): TeardownOutcome;
  /** Tracked legs not yet settled. */
  readonly inFlight: number;
}

export function createKernelTeardown(): KernelTeardown {
  let inFlight = 0;
  let pending: Disposable | null = null;
  let done = false;

  const drain = (): void => {
    if (pending === null || inFlight > 0) return;
    const kernel = pending;
    pending = null;
    done = true;
    try {
      kernel[Symbol.dispose]();
    } catch (err) {
      // Deferred path runs from a settle handler: throwing
      // here would be the same unhandled-error masking this
      // helper exists to remove. Name it instead.
      console.error(
        "kernel_teardown: deferred dispose failed after leg settled:",
        err,
      );
    }
  };

  return {
    track<T>(leg: Promise<T>): Promise<T> {
      inFlight++;
      const settle = (): void => {
        inFlight--;
        drain();
      };
      // Both branches handled: the derived promise never
      // rejects, so tracking adds no unhandled rejection;
      // the caller still awaits the original leg.
      leg.then(settle, settle);
      return leg;
    },
    dispose(kernel: Disposable | undefined | null): TeardownOutcome {
      if (done || pending !== null) return "already";
      if (kernel === undefined || kernel === null) return "unassigned";
      if (inFlight > 0) {
        pending = kernel;
        return "deferred";
      }
      done = true;
      kernel[Symbol.dispose]();
      return "disposed";
    },
    get inFlight(): number {
      return inFlight;
    },
  };
}
