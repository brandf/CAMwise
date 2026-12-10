// scripts/process-group.test.ts — ESRCH-tolerant process-group
// kill pins (v426v25esrch).
//
// verify-v25 test 9 kills the `camwise serve` wrapper group and
// its detached Bun-server child group mid-run. Under fleet load
// the wrapper can already be gone (health-reuse exit in cmdServe,
// or the wrapper killed while its child lives on), and the
// unguarded process.kill(-servePid, "SIGKILL") threw ESRCH —
// a 16/17 harness flake unrelated to the diff under merge.
//
// Pins: an already-dead group is not a failure; a live group
// still gets killed; children are reaped even when the serve
// group is already gone (no orphan holding the port); and a
// real kill failure (non-ESRCH, e.g. EPERM) is never swallowed.

import { describe, expect, test } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { killProcessGroup, killServeTree } from "./process-group.ts";

function spawnDetachedSleeper(): ChildProcess {
  // Own process group (pgid = pid), like the serve wrapper and
  // the Bun server child in verify-v25.
  return spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitDead(pid: number, timeoutMs = 5000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!alive(pid)) return true;
    await Bun.sleep(50);
  }
  return !alive(pid);
}

describe("killProcessGroup", () => {
  test("live group is killed and reports true", async () => {
    const proc = spawnDetachedSleeper();
    const pid = proc.pid!;
    expect(alive(pid)).toBe(true);
    expect(killProcessGroup(pid)).toBe(true);
    expect(await waitDead(pid)).toBe(true);
  });

  test("already-dead group reports false, does not throw (ESRCH)", async () => {
    const proc = spawnDetachedSleeper();
    const pid = proc.pid!;
    process.kill(-pid, "SIGKILL");
    await new Promise((r) => proc.on("exit", r));
    expect(await waitDead(pid)).toBe(true);
    // The verify-v25 test-9 flake: this threw ESRCH on base.
    expect(killProcessGroup(pid)).toBe(false);
  });

  test("non-ESRCH kill failure is rethrown, never swallowed", () => {
    const eperm = Object.assign(new Error("kill EPERM"), { code: "EPERM" });
    expect(() =>
      killProcessGroup(424242, "SIGKILL", () => {
        throw eperm;
      }),
    ).toThrow("kill EPERM");
  });
});

describe("killServeTree", () => {
  test("dead serve group + live child: child still reaped, no orphan", async () => {
    const serve = spawnDetachedSleeper();
    const child = spawnDetachedSleeper();
    const servePid = serve.pid!;
    const childPid = child.pid!;
    // Wrapper dies alone first (reuse-exit / load kill); the
    // detached child lives on, reparented — test 9 must still
    // kill it from the pid captured while serve was alive.
    process.kill(-servePid, "SIGKILL");
    await new Promise((r) => serve.on("exit", r));
    expect(alive(childPid)).toBe(true);
    const res = killServeTree(servePid, [childPid]);
    expect(res.serveKilled).toBe(false);
    expect(res.childrenKilled).toEqual([true]);
    expect(await waitDead(childPid)).toBe(true);
  });

  test("live serve + live child: both killed", async () => {
    const serve = spawnDetachedSleeper();
    const child = spawnDetachedSleeper();
    const res = killServeTree(serve.pid!, [child.pid!]);
    expect(res.serveKilled).toBe(true);
    expect(res.childrenKilled).toEqual([true]);
    expect(await waitDead(serve.pid!)).toBe(true);
    expect(await waitDead(child.pid!)).toBe(true);
  });

  test("already-dead child in the list is tolerated (ESRCH)", async () => {
    const serve = spawnDetachedSleeper();
    const child = spawnDetachedSleeper();
    process.kill(-child.pid!, "SIGKILL");
    await new Promise((r) => child.on("exit", r));
    const res = killServeTree(serve.pid!, [child.pid!]);
    expect(res.serveKilled).toBe(true);
    expect(res.childrenKilled).toEqual([false]);
    expect(await waitDead(serve.pid!)).toBe(true);
  });

  test("hostile: serve kill EPERM still attempts children, then rethrows", async () => {
    const child = spawnDetachedSleeper();
    const childPid = child.pid!;
    const servePid = 424243;
    const kill = (pid: number, signal: string) => {
      if (pid === -servePid) {
        throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
      }
      process.kill(pid, signal as NodeJS.Signals);
    };
    expect(() => killServeTree(servePid, [childPid], kill)).toThrow("kill EPERM");
    // The child was attempted despite the serve failure.
    expect(await waitDead(childPid)).toBe(true);
  });
});
