// app/serve_probe.ts — classified /api/health probe for
// cmdServe (v426servehungport).
//
// The binary healthOk this replaces read every non-answer as
// "no server, spawn": a hung occupant (accepts TCP, never
// answers /api/health) timed the 2 s probe out, cmdServe
// spawned the Bun child into it, the child died EADDRINUSE,
// and the user got a generic server_failed ~11 s later with
// the occupant never named (resetting and foreign-service
// occupants misread the same way, ~6–7 s; an answering
// foreign-home camwise server was silently adopted, because
// healthOk checked the service name but never the home).
// verify-v25 test 1 got the classified guard in
// v426v25hungoccupant (scripts/serve-startup.ts); this is the
// same classification for real users in cmdServe.
//
// Only ECONNREFUSED proves the port free. A timeout is a hung
// occupant, any other probe error (e.g. ECONNRESET) an
// occupant that does not answer HTTP, and an answering
// server is reused only when it is a camwise server for this
// home — anything else fails fast with the occupant named,
// never spawned into, never adopted, never killed (killing a
// foreign process by port remains deliberately absent).
//
// v426serveracedhome: the preflight / child-exit probe budget
// is 5 s (was 2 s) so a same-home server answering health
// slowly (busy planning, waking laptop) reuses instead of
// reading hung; a truly hung occupant still fails named in
// 5 s with one probe connection, and the hung message names
// the slow-server rerun remedy. An answering camwise server
// reporting no home is named unverifiable, not different-
// home. A proven same-home server racing in after preflight
// reuses (cmdServe child-exit / post-start paths) exactly
// like preflight reuse.

/** Classified /api/health probe outcome. */
export interface ServeHealthProbe {
  outcome: "answered" | "refused" | "timeout" | "error";
  /** Probe error code when outcome is "error" (e.g. ECONNRESET). */
  errorCode: string | null;
  /** HTTP status when outcome is "answered". */
  status: number | null;
  /** health body service when answered with JSON, else null. */
  service: string | null;
  /** health body home when answered with JSON, else null. */
  home: string | null;
  /** Probe budget the outcome was measured against. */
  timeoutMs: number;
}

/** One classified /api/health probe. Default budget 5 s for
 * the preflight / child-exit decisions: health is a trivial
 * JSON reply, but a same-home server under load can take
 * seconds, and at the old 2 s budget it read hung and failed
 * named. Only a timeout outcome pays the longer budget —
 * refused / reset / answered return at once — and a truly
 * hung occupant still fails named in 5 s, one connection.
 * The spawned-phase loop passes 2 s explicitly: it retries
 * until the child answers or exits, so a shorter per-probe
 * budget keeps exit detection responsive. */
export async function probeServeHealth(
  url: string,
  timeoutMs = 5000,
): Promise<ServeHealthProbe> {
  const base = { errorCode: null, status: null, service: null, home: null, timeoutMs };
  try {
    const resp = await fetch(`${url}/api/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    let body: unknown = null;
    try {
      body = await resp.json();
    } catch {
      // Non-JSON occupant — answered, but not our service.
    }
    const rec =
      body !== null && typeof body === "object"
        ? (body as Record<string, unknown>)
        : null;
    return {
      ...base,
      outcome: "answered",
      status: resp.status,
      // Empty strings carry no identity: normalize to null so
      // a blank home reads missing/unverifiable, not a
      // different home named "".
      service:
        typeof rec?.["service"] === "string" && rec["service"] !== ""
          ? rec["service"]
          : null,
      home:
        typeof rec?.["home"] === "string" && rec["home"] !== ""
          ? rec["home"]
          : null,
    };
  } catch (e) {
    const err = e as { name?: unknown; code?: unknown; cause?: { code?: unknown } };
    if (err?.name === "TimeoutError") {
      return { ...base, outcome: "timeout" };
    }
    const code =
      typeof err?.code === "string"
        ? err.code
        : typeof err?.cause?.code === "string"
          ? err.cause.code
          : null;
    if (code === "ECONNREFUSED") {
      return { ...base, outcome: "refused" };
    }
    return {
      ...base,
      outcome: "error",
      errorCode: code ?? (typeof err?.name === "string" ? err.name : "unknown"),
    };
  }
}

export type ServePreflightVerdict =
  | { action: "spawn" }
  | { action: "reuse" }
  | { action: "fail"; message: string };

function occupantFail(port: number, detail: string): ServePreflightVerdict {
  return {
    action: "fail",
    message:
      `${detail} — refusing to spawn into it, refusing to adopt it ` +
      `and not killing it. Stop the process holding port ${port} or ` +
      `choose another port (camwise serve --port N).`,
  };
}

/** Preflight decision before cmdServe spawns: refused spawns,
 * answering same-home camwise reuses (the legitimate
 * health-reuse, unchanged), every other outcome fails fast
 * with the occupant named. Pure — no side effects. */
export function assessServePreflight(
  probe: ServeHealthProbe,
  port: number,
  expectedHome: string,
): ServePreflightVerdict {
  if (probe.outcome === "refused") return { action: "spawn" };
  if (probe.outcome === "timeout") {
    return occupantFail(
      port,
      `port ${port} is held by a hung occupant: it accepts connections ` +
        `but did not answer /api/health within ${probe.timeoutMs / 1000} s ` +
        `(probe timed out). If it is your camwise server answering ` +
        `slowly, wait for it to settle and rerun \`camwise serve\` to ` +
        `reuse it`,
    );
  }
  if (probe.outcome === "error") {
    return occupantFail(
      port,
      `port ${port} is held by an occupant that does not answer HTTP: ` +
        `the /api/health probe failed with ${probe.errorCode ?? "an unknown error"} ` +
        `(a resetting occupant)`,
    );
  }
  // Answered.
  if (probe.status === 200 && probe.service === "mldxf-server") {
    if (probe.home === expectedHome) return { action: "reuse" };
    if (probe.home === null) {
      return occupantFail(
        port,
        `port ${port} already answers /api/health as a camwise server ` +
          `but reports no home, so it cannot be verified as this ` +
          `home's server (expected ${expectedHome}) — a current ` +
          `camwise server reports its home in /api/health, so this ` +
          `may be an older version`,
      );
    }
    return occupantFail(
      port,
      `port ${port} already answers /api/health as a camwise server for ` +
        `a different home (${probe.home}, expected ${expectedHome})`,
    );
  }
  return occupantFail(
    port,
    `port ${port} already answers HTTP but is not a camwise server ` +
      `(service=${probe.service ?? "unknown"}, status=${probe.status ?? "unknown"}) ` +
      `— a foreign occupant holds it`,
  );
}
