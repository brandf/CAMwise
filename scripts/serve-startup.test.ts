// scripts/serve-startup.test.ts — verify-v25 test 1 fail-fast
// pins (v426v25reusefail; hung-occupant probe outcomes
// v426v25hungoccupant).
//
// If a stale foreign server holds test port 31171 at test 1,
// cmdServe health-reuse-exits ({reused:true}, lib/app/commands.ts),
// serveChildPids stays empty, and — when the stale server's home
// is the harness's fixed HOME path — test 1's health/service/home
// assertions all pass against the foreign server. The broken
// precondition then surfaces late and misleadingly at test 9's
// waitForHealthGone. These pins lock the test-side guard table:
// preflight-occupied and wrapper-exited-before-a-live-child fail
// fast with a named precondition error; the normal spawn path
// and the wrapper-died-after-capture path (v426v25esrch) stay
// ready; preflight probe timeout (hung) / reset (error) fail
// fast named instead of reading as a free port, while a spawned
// timeout alone still waits (our own child may be slow); the
// foreign server is never adopted and never killed (the
// assessor is pure — it only returns a verdict).

import { describe, expect, test } from "bun:test";
import {
  assessServeStartup,
  type ServeStartupObservation,
} from "./serve-startup.ts";

const HOME = "/home/hatch/workspace/v413-v25-home";
const FOREIGN_HOME = "/home/hatch/workspace/someone-elses-home";

function obs(
  over: Partial<ServeStartupObservation> = {},
): ServeStartupObservation {
  return {
    phase: "spawned",
    port: 31171,
    expectedHome: HOME,
    healthAnswered: false,
    healthProbe: "refused",
    healthProbeError: null,
    healthService: null,
    healthHome: null,
    wrapperExited: false,
    exitCode: null,
    exitSignal: null,
    liveChildPids: [],
    childGraceExpired: false,
    deadlineExpired: false,
    ...over,
  };
}

function healthOk(home: string = HOME): Partial<ServeStartupObservation> {
  return {
    healthAnswered: true,
    healthProbe: "answered",
    healthService: "mldxf-server",
    healthHome: home,
  };
}

describe("assessServeStartup preflight", () => {
  test("port free (probe refused) is ready to spawn", () => {
    expect(assessServeStartup(obs({ phase: "preflight" })).status).toBe("ready");
  });

  test("stale server already answering fails fast, named, even same-home", () => {
    const v = assessServeStartup(obs({ phase: "preflight", ...healthOk(HOME) }));
    expect(v.status).toBe("precondition-failed");
    if (v.status !== "precondition-failed") throw new Error("unreachable");
    expect(v.message).toContain("serve_startup_precondition");
    expect(v.message).toContain("31171");
    expect(v.message).toContain("already answering");
    expect(v.message).toContain("refusing to adopt");
    expect(v.message).toContain("not killing");
  });

  test("foreign-home server already answering names both homes", () => {
    const v = assessServeStartup(
      obs({ phase: "preflight", ...healthOk(FOREIGN_HOME) }),
    );
    expect(v.status).toBe("precondition-failed");
    if (v.status !== "precondition-failed") throw new Error("unreachable");
    expect(v.message).toContain(FOREIGN_HOME);
    expect(v.message).toContain(HOME);
  });

  test("non-camwise HTTP occupant is a precondition failure too", () => {
    const v = assessServeStartup(
      obs({
        phase: "preflight",
        healthAnswered: true,
        healthProbe: "answered",
        healthService: "something-else",
        healthHome: null,
      }),
    );
    expect(v.status).toBe("precondition-failed");
  });

  test("hung occupant (probe timeout) fails fast, named, never spawns into it", () => {
    // The §0 shape: TCP accepts, /api/health never answers, the
    // 2 s probe times out. Binary answered=false read this as a
    // free port and spawned; time-to-named was 16.8 s generic.
    const v = assessServeStartup(
      obs({ phase: "preflight", healthProbe: "timeout" }),
    );
    expect(v.status).toBe("precondition-failed");
    if (v.status !== "precondition-failed") throw new Error("unreachable");
    expect(v.message).toContain("serve_startup_precondition");
    expect(v.message).toContain("31171");
    expect(v.message).toContain("hung occupant");
    expect(v.message).toContain("timed out");
    expect(v.message).toContain("refusing to adopt");
    expect(v.message).toContain("not killing");
  });

  test("resetting occupant (probe error) is occupied, not free", () => {
    const v = assessServeStartup(
      obs({
        phase: "preflight",
        healthProbe: "error",
        healthProbeError: "ECONNRESET",
      }),
    );
    expect(v.status).toBe("precondition-failed");
    if (v.status !== "precondition-failed") throw new Error("unreachable");
    expect(v.message).toContain("serve_startup_precondition");
    expect(v.message).toContain("ECONNRESET");
    expect(v.message).toContain("refusing to adopt");
    expect(v.message).toContain("not killing");
  });
});

describe("assessServeStartup spawned", () => {
  test("normal path: health home match + live child + wrapper alive is ready", () => {
    expect(
      assessServeStartup(obs({ ...healthOk(), liveChildPids: [4242] })).status,
    ).toBe("ready");
  });

  test("wrapper died after capture, child still live: ready (v25esrch path)", () => {
    expect(
      assessServeStartup(
        obs({
          ...healthOk(),
          liveChildPids: [4242],
          wrapperExited: true,
          exitSignal: "SIGKILL",
        }),
      ).status,
    ).toBe("ready");
  });

  test("reuse exit same-home: wrapper code 0, no child, health ok — fail fast", () => {
    // The §0 probe B shape: current test 1 passes this; the
    // guard must not.
    const v = assessServeStartup(
      obs({ ...healthOk(HOME), wrapperExited: true, exitCode: 0 }),
    );
    expect(v.status).toBe("precondition-failed");
    if (v.status !== "precondition-failed") throw new Error("unreachable");
    expect(v.message).toContain("serve_startup_precondition");
    expect(v.message).toContain("health-reuse");
    expect(v.message).toContain("code=0");
    expect(v.message).toContain("refusing to adopt");
    expect(v.message).toContain("not killing");
  });

  test("wrapper exited before health and before any child: fail fast with code", () => {
    const v = assessServeStartup(obs({ wrapperExited: true, exitCode: 1 }));
    expect(v.status).toBe("precondition-failed");
    if (v.status !== "precondition-failed") throw new Error("unreachable");
    expect(v.message).toContain("code=1");
    expect(v.message).toContain("before a live server child was captured");
  });

  test("wrapper killed by signal before capture names the signal", () => {
    const v = assessServeStartup(
      obs({ wrapperExited: true, exitSignal: "SIGTERM" }),
    );
    expect(v.status).toBe("precondition-failed");
    if (v.status !== "precondition-failed") throw new Error("unreachable");
    expect(v.message).toContain("signal=SIGTERM");
  });

  test("health home foreign after spawn fails even with a live child", () => {
    const v = assessServeStartup(
      obs({ ...healthOk(FOREIGN_HOME), liveChildPids: [4242] }),
    );
    expect(v.status).toBe("precondition-failed");
    if (v.status !== "precondition-failed") throw new Error("unreachable");
    expect(v.message).toContain(FOREIGN_HOME);
  });

  test("health ok home match, wrapper alive, no child yet: wait within grace", () => {
    expect(assessServeStartup(obs({ ...healthOk() })).status).toBe("wait");
  });

  test("health ok home match, no live child after grace: fail (test 9 could not reap)", () => {
    const v = assessServeStartup(
      obs({ ...healthOk(), childGraceExpired: true }),
    );
    expect(v.status).toBe("precondition-failed");
    if (v.status !== "precondition-failed") throw new Error("unreachable");
    expect(v.message).toContain("no live server child");
  });

  test("still starting (no health, wrapper alive): wait", () => {
    expect(assessServeStartup(obs({ liveChildPids: [4242] })).status).toBe("wait");
    expect(assessServeStartup(obs()).status).toBe("wait");
  });

  test("wrapper exited, live child, health not yet up: wait (child may answer)", () => {
    expect(
      assessServeStartup(
        obs({ wrapperExited: true, exitSignal: "SIGKILL", liveChildPids: [4242] }),
      ).status,
    ).toBe("wait");
  });

  test("spawned probe timeout alone waits (own child may be slow)", () => {
    expect(
      assessServeStartup(obs({ healthProbe: "timeout", liveChildPids: [4242] }))
        .status,
    ).toBe("wait");
    expect(assessServeStartup(obs({ healthProbe: "timeout" })).status).toBe(
      "wait",
    );
    expect(
      assessServeStartup(
        obs({ healthProbe: "error", healthProbeError: "ECONNRESET" }),
      ).status,
    ).toBe("wait");
  });

  test("hung occupant racing in after preflight: wrapper exit names it", () => {
    // Preflight refused, then a hung occupant took the port:
    // cmdServe healthOk times out, its child dies EADDRINUSE,
    // wrapper exits code 1 with no live child and the probe
    // still times out — name the hung occupant, not just the
    // wrapper exit.
    const v = assessServeStartup(
      obs({ healthProbe: "timeout", wrapperExited: true, exitCode: 1 }),
    );
    expect(v.status).toBe("precondition-failed");
    if (v.status !== "precondition-failed") throw new Error("unreachable");
    expect(v.message).toContain("serve_startup_precondition");
    expect(v.message).toContain("hung occupant");
    expect(v.message).toContain("code=1");
    expect(v.message).toContain("refusing to adopt");
    expect(v.message).toContain("not killing");
  });

  test("resetting occupant racing in: wrapper exit names the probe error", () => {
    const v = assessServeStartup(
      obs({
        healthProbe: "error",
        healthProbeError: "ECONNRESET",
        wrapperExited: true,
        exitCode: 1,
      }),
    );
    expect(v.status).toBe("precondition-failed");
    if (v.status !== "precondition-failed") throw new Error("unreachable");
    expect(v.message).toContain("ECONNRESET");
    expect(v.message).toContain("code=1");
  });

  test("wrapper exited, live child, probe timeout: wait (child may answer)", () => {
    expect(
      assessServeStartup(
        obs({
          healthProbe: "timeout",
          wrapperExited: true,
          exitSignal: "SIGKILL",
          liveChildPids: [4242],
        }),
      ).status,
    ).toBe("wait");
  });

  test("deadline expired without ready: named timeout failure", () => {
    const v = assessServeStartup(
      obs({ liveChildPids: [4242], deadlineExpired: true }),
    );
    expect(v.status).toBe("precondition-failed");
    if (v.status !== "precondition-failed") throw new Error("unreachable");
    expect(v.message).toContain("serve_startup_precondition");
    expect(v.message).toContain("did not become ready");
    expect(v.message).toContain("healthProbe=refused");
  });

  test("deadline with probe timeout names the hung probe outcome", () => {
    const v = assessServeStartup(
      obs({
        healthProbe: "timeout",
        liveChildPids: [4242],
        deadlineExpired: true,
      }),
    );
    expect(v.status).toBe("precondition-failed");
    if (v.status !== "precondition-failed") throw new Error("unreachable");
    expect(v.message).toContain("healthProbe=timeout");
  });

  test("ready beats deadline: health+child at the deadline is ready", () => {
    expect(
      assessServeStartup(
        obs({ ...healthOk(), liveChildPids: [4242], deadlineExpired: true }),
      ).status,
    ).toBe("ready");
  });
});
