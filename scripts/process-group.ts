// scripts/process-group.ts — ESRCH-tolerant process-group kill
// for the verify harnesses (v426v25esrch).
//
// verify-v25 test 9 kills the `camwise serve` wrapper group and
// its detached Bun-server child group mid-run. The wrapper can
// already be gone by then — cmdServe exits immediately when a
// server already answers on the port (health-reuse), and under
// fleet load the wrapper can be killed while its detached child
// lives on — so an unguarded process.kill(-servePid, "SIGKILL")
// threw ESRCH and failed the harness on an environmental flake.
//
// Semantics: an already-dead group (ESRCH) is not a failure and
// reports false; a live group is signalled and reports true;
// any other kill error (EPERM, EINVAL, ...) is a real failure
// and is rethrown, never swallowed. killServeTree attempts every
// child group even when the serve kill fails, then rethrows the
// first real error — a dead wrapper must not orphan its server
// child holding the port.

/** Injectable for tests; matches process.kill's call shape. */
export type KillFn = (pid: number, signal: string) => void;

const defaultKill: KillFn = (pid, signal) => {
  process.kill(pid, signal as NodeJS.Signals);
};

/** Signal a whole process group (-pid). Returns true if the
 * group was signalled, false if it was already gone (ESRCH).
 * Non-ESRCH errors are rethrown. */
export function killProcessGroup(
  pid: number,
  signal: string = "SIGKILL",
  kill: KillFn = defaultKill,
): boolean {
  try {
    kill(-pid, signal);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ESRCH") return false;
    throw e;
  }
}

export interface KillServeTreeResult {
  serveKilled: boolean;
  childrenKilled: boolean[];
}

/** Kill the serve wrapper group and every child group. Children
 * are attempted even if the serve kill throws a real (non-ESRCH)
 * error; the first such error is rethrown after all groups have
 * been attempted, so no child is orphaned by an early failure. */
export function killServeTree(
  servePid: number,
  childPids: number[],
  kill: KillFn = defaultKill,
): KillServeTreeResult {
  let firstError: unknown = null;
  let serveKilled = false;
  try {
    serveKilled = killProcessGroup(servePid, "SIGKILL", kill);
  } catch (e) {
    firstError = e;
  }
  const childrenKilled: boolean[] = [];
  for (const cpid of childPids) {
    try {
      childrenKilled.push(killProcessGroup(cpid, "SIGKILL", kill));
    } catch (e) {
      childrenKilled.push(false);
      if (firstError === null) firstError = e;
    }
  }
  if (firstError !== null) throw firstError;
  return { serveKilled, childrenKilled };
}
