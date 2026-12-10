// scripts/serve-startup.ts — verify-v25 test 1 fail-fast guard
// on health-reuse exit (v426v25reusefail) and hung occupant
// (v426v25hungoccupant).
//
// If a stale foreign server holds test port 31171 at test 1,
// cmdServe health-reuse-exits ({reused:true}, lib/app/commands.ts
// — legitimate for real users, unchanged), serveChildPids stays
// empty, and when the stale server's home is the harness's fixed
// HOME path test 1's health/service/home assertions all pass
// against the foreign server. The broken precondition then
// surfaces late and misleadingly at test 9's waitForHealthGone.
//
// A hung occupant on the test port (accepts TCP, never answers
// /api/health) was the adjacent gap: the binary probe read its
// 2 s timeout as not-answered = free port, test 1 spawned into
// it, cmdServe's child died EADDRINUSE, and the named failure
// arrived ~16.8 s later as a generic wrapper exit. A resetting
// occupant (ECONNRESET) misread the same way. Only
// ECONNREFUSED proves the port free.
//
// assessServeStartup is the pure decision table test 1 wires:
//   preflight — /api/health already answering before spawn, a
//     probe timeout (hung occupant), or a probe error (e.g.
//     ECONNRESET occupant) is a named precondition failure
//     (never spawn, never adopt, never kill the foreign
//     server); only a refused probe is ready to spawn;
//   spawned — ready only when health service/home match AND a
//     live captured server child exists (wrapper alive, or
//     wrapper exited after capture with the child still live —
//     the v426v25esrch path test 9 reaps from captured pids);
//     wrapper exited before a live child was captured (reuse
//     exit, server_failed, signal — with the hung/reset
//     occupant named when the probe timed out/errored, for an
//     occupant racing in after preflight), foreign health home,
//     health-ok with no live child after the capture grace, and
//     the startup deadline are named precondition failures.
// The assessor has no side effects: it returns a verdict, the
// harness decides what to clean up (its own tree only).

/** Classified /api/health probe outcome. Only "refused"
 * (ECONNREFUSED) proves the port free / server not up yet;
 * "timeout" is a hung occupant (accepts, never answers within
 * the probe budget) and "error" (e.g. ECONNRESET) an occupant
 * that does not answer HTTP — neither is a free port. */
export type HealthProbeOutcome = "answered" | "refused" | "timeout" | "error";

export interface ServeStartupObservation {
  phase: "preflight" | "spawned";
  port: number;
  expectedHome: string;
  healthProbe: HealthProbeOutcome;
  /** Probe error code/name when healthProbe is "error". */
  healthProbeError: string | null;
  healthService: string | null;
  healthHome: string | null;
  wrapperExited: boolean;
  exitCode: number | null;
  exitSignal: string | null;
  /** Captured direct children of the wrapper still live and
   * still `bun run server.ts` (cmdline-checked by the caller). */
  liveChildPids: number[];
  /** Health has answered home-match for the capture grace with
   * no live child captured. */
  childGraceExpired: boolean;
  deadlineExpired: boolean;
}

export type ServeStartupVerdict =
  | { status: "ready" }
  | { status: "wait" }
  | { status: "precondition-failed"; message: string };

function fail(detail: string): ServeStartupVerdict {
  return {
    status: "precondition-failed",
    message: `verify-v25 precondition failed (serve_startup_precondition): ${detail}`,
  };
}

function exitDesc(obs: ServeStartupObservation): string {
  const parts: string[] = [];
  if (obs.exitCode !== null) parts.push(`code=${obs.exitCode}`);
  if (obs.exitSignal !== null) parts.push(`signal=${obs.exitSignal}`);
  return parts.length > 0 ? parts.join(" ") : "code=null signal=null";
}

export function assessServeStartup(
  obs: ServeStartupObservation,
): ServeStartupVerdict {
  const answered = obs.healthProbe === "answered";
  const healthMatch =
    answered &&
    obs.healthService === "mldxf-server" &&
    obs.healthHome === obs.expectedHome;

  if (obs.phase === "preflight") {
    if (obs.healthProbe === "timeout") {
      return fail(
        `port ${obs.port} did not answer /api/health within the preflight probe ` +
          `(probe timed out) — a hung occupant holds the test port (accepts ` +
          `connections but never answers); refusing to spawn into it, refusing ` +
          `to adopt it and not killing it. Free port ${obs.port} ` +
          `(stop the hung process) and rerun.`,
      );
    }
    if (obs.healthProbe === "error") {
      return fail(
        `port ${obs.port} /api/health probe failed with ` +
          `${obs.healthProbeError ?? "an unknown error"} before camwise serve ` +
          `was spawned — an occupant holds the test port but does not answer ` +
          `HTTP; refusing to spawn into it, refusing to adopt it and not ` +
          `killing it. Free port ${obs.port} and rerun.`,
      );
    }
    if (!answered) return { status: "ready" };
    return fail(
      `port ${obs.port} is already answering /api/health before camwise serve was spawned ` +
        `(service=${obs.healthService ?? "unknown"}, home=${obs.healthHome ?? "unknown"}, ` +
        `expected home ${obs.expectedHome}) — a stale/foreign server holds the test port; ` +
        `refusing to adopt it and not killing it. Free port ${obs.port} ` +
        `(stop the stale server) and rerun.`,
    );
  }

  if (answered && obs.healthService !== "mldxf-server") {
    return fail(
      `port ${obs.port} /api/health answered with service=${obs.healthService ?? "unknown"} ` +
        `(expected mldxf-server, home ${obs.expectedHome}) — a foreign process holds the ` +
        `test port; refusing to adopt it and not killing it. Free port ${obs.port} and rerun.`,
    );
  }
  if (answered && obs.healthHome !== obs.expectedHome) {
    return fail(
      `port ${obs.port} /api/health reports home=${obs.healthHome ?? "unknown"}, ` +
        `expected home ${obs.expectedHome} — the answering server is not this run's; ` +
        `refusing to adopt it and not killing it. Free port ${obs.port} and rerun.`,
    );
  }

  if (healthMatch && obs.liveChildPids.length > 0) {
    // Normal spawn, or wrapper died after capture with the
    // server child still live (test 9 reaps it from the
    // captured pid — v426v25esrch).
    return { status: "ready" };
  }

  if (obs.wrapperExited && obs.liveChildPids.length === 0) {
    const reuse = healthMatch
      ? ` via health-reuse (a stale server with home ${obs.expectedHome} already ` +
        `holds port ${obs.port}; refusing to adopt it and not killing it — ` +
        `free port ${obs.port} and rerun)`
      : obs.healthProbe === "timeout"
        ? ` — a hung occupant holds port ${obs.port} (the /api/health probe ` +
          `timed out: accepts connections but never answers); refusing to ` +
          `adopt it and not killing it — free port ${obs.port} and rerun`
        : obs.healthProbe === "error"
          ? ` — the /api/health probe failed with ` +
            `${obs.healthProbeError ?? "an unknown error"}: an occupant holds ` +
            `port ${obs.port} but does not answer HTTP; refusing to adopt it ` +
            `and not killing it — free port ${obs.port} and rerun`
          : "";
    return fail(
      `camwise serve wrapper exited (${exitDesc(obs)}) before a live server child ` +
        `was captured on port ${obs.port}${reuse}.`,
    );
  }

  if (healthMatch && obs.childGraceExpired) {
    return fail(
      `port ${obs.port} /api/health answers home=${obs.expectedHome} but no live server child ` +
        `of the camwise serve wrapper was captured within the grace period — ` +
        `test 9 would have nothing to reap and the answering server cannot be ` +
        `proven to be this run's; refusing to adopt it and not killing it.`,
    );
  }

  if (obs.deadlineExpired) {
    return fail(
      `camwise serve on port ${obs.port} did not become ready before the startup deadline ` +
        `(wrapperExited=${obs.wrapperExited} ${exitDesc(obs)}, ` +
        `liveChildPids=${JSON.stringify(obs.liveChildPids)}, ` +
        `healthProbe=${obs.healthProbe}` +
        `${obs.healthProbeError ? `(${obs.healthProbeError})` : ""}, ` +
        `healthHome=${obs.healthHome ?? "unknown"}, ` +
        `expected home ${obs.expectedHome}).`,
    );
  }

  return { status: "wait" };
}
