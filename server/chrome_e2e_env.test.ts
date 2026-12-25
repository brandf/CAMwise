// server/chrome_e2e_env.test.ts — headless-Chrome e2e launcher
// environment leg (v428chromee2eenv, Round 6 / full-pass fix G).
//
// Verify-first measurement on base v4 c19455f7 (Dec 24 daily
// full pass, per-file log de096a58): all 11 server/*_e2e files
// that spawn Chromium failed solo with the bare, undiagnosed
// "chrome did not expose a page target" after their full
// 15-20s poll, at load as low as 0.54; agent_scenarios (60s
// poll, log file) failed too. Solo with TMPDIR=~/workspace/
// tmp-scratch the same files are green (agent_panel 7/7 in
// 6.6s; chrome 159.0.8154.6 exposes a page target in ~0.5s).
//
// Root cause, reproduced exactly: the full-pass runner set
// TMPDIR=~/workspace/tmp-scratch/fullpass-<head>-20261224/tmp/
// and every e2e launcher spawns Chrome inheriting that TMPDIR.
// Chrome creates its process-singleton socket at
// $TMPDIR/org.chromium.Chromium.XXXXXX/SingletonSocket; that
// path was 109 chars, over the 108-char sun_path limit, so
// Chrome aborts instantly:
//   FATAL:chrome/browser/process_singleton_posix.cc:315
//   Socket path too long: .../org.chromium.Chromium.nW4NeP/
//   SingletonSocket.
// The launchers never read Chrome's stderr (unread pipe), never
// check whether the process already exited, and poll a fixed
// pid-derived debug port for the full budget before throwing
// the bare message — so an instant, named environmental death
// reads as a 15s mystery hang in every file at once. A deep
// TMPDIR is a legitimate operator choice (full-pass trees,
// CI scratch); the agent's own verification surface must
// self-diagnose and recover, not depend on TMPDIR staying
// short by luck.
//
// Contract this leg pins (M2 implements server/chrome-e2e.ts
// and migrates every server e2e launcher + agent-scenarios):
//   - launchChromeE2e({name, scratch}) gives Chrome a TMPDIR
//     whose singleton socket path fits sun_path (derived from
//     scratch when short enough, else a short workspace
//     scratch dir), an ephemeral debug port (port 0 +
//     DevToolsActivePort, never a pid-derived collision), and
//     stdout/stderr to a scratch log file, never an unread
//     pipe. A deep operator TMPDIR still yields a page target.
//   - Chrome absent / crashing on launch / never exposing a
//     page fail fast BY NAME (<name>_chrome_missing /
//     <name>_chrome_exited / <name>_chrome_no_page) with the
//     exit code and the log tail in the message — never a
//     bare hang. One retry with fresh profile/tmp recovers a
//     transient first-attempt death.
//   - Cross-shift: a second launch after kill (same scratch)
//     works; two concurrent launches get distinct ports.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test server/chrome_e2e_env.test.ts
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const REPO = join(import.meta.dir, "..");
const SCRATCH_ROOT =
  process.env.TMPDIR ?? join(REPO, "..", "tmp-scratch");
const SCRATCH = join(SCRATCH_ROOT, `v428chromee2eenv-${process.pid}`);
const CHROME =
  process.env.CHROME ??
  join(homedir(), ".cache/ms-playwright/chromium-1255/chrome-linux64/chrome");
/** Full-pass-shaped deep TMPDIR: socket path over sun_path. */
const DEEP_TMPDIR = join(
  homedir(), "workspace", "tmp-scratch",
  "fullpass-de096a58-20261224", "tmp",
);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The pre-fix launcher pattern, verbatim in shape: inherit
 *  TMPDIR, fixed debug port, unread pipes, blind poll. */
async function launchOldPattern(
  tmpdir: string, debugPort: number, profile: string,
): Promise<{ wsUrl: string; stderr: string; exited: boolean }> {
  const proc = Bun.spawn([
    CHROME, "--headless=new", `--remote-debugging-port=${debugPort}`,
    "--no-sandbox", "--disable-gpu", `--user-data-dir=${profile}`,
    "--window-size=1280,900", "about:blank",
  ], {
    stdout: "pipe", stderr: "pipe",
    env: { ...process.env, TMPDIR: tmpdir },
  });
  let wsUrl = "";
  for (let i = 0; i < 20 && !wsUrl; i++) {
    await sleep(500);
    try {
      const list = await (await fetch(
        `http://127.0.0.1:${debugPort}/json/list`)).json();
      const page = (list as any[]).find((t: any) => t.type === "page");
      if (page) wsUrl = page.webSocketDebuggerUrl;
    } catch { /* chrome not up yet */ }
  }
  // Bun exitCode stays null until exited is awaited; race the
  // promise (the helper does the same, so death is fail-fast).
  const exited = await Promise.race([
    proc.exited.then(() => true),
    sleep(250).then(() => false),
  ]);
  if (!exited) proc.kill();
  const stderr = await new Response(proc.stderr).text().catch(() => "");
  await proc.exited.catch(() => {});
  return { wsUrl, stderr, exited };
}

describe("chrome e2e launcher environment (v428chromee2eenv)", () => {
  test("measurement: deep TMPDIR kills old-pattern Chrome by name in its stderr", async () => {
    if (!existsSync(CHROME)) {
      throw new Error(
        `chrome_e2e_env_chrome_missing: no Chromium at ${CHROME} (set CHROME)`);
    }
    // The socket path Chrome builds under DEEP_TMPDIR exceeds
    // the 108-char sun_path limit — the full-pass condition.
    const socketPath = join(
      DEEP_TMPDIR, "org.chromium.Chromium.XXXXXX", "SingletonSocket");
    expect(socketPath.length).toBeGreaterThan(108);
    mkdirSync(DEEP_TMPDIR, { recursive: true });
    mkdirSync(SCRATCH, { recursive: true });
    const deep = await launchOldPattern(
      DEEP_TMPDIR, 31000 + (process.pid % 9000),
      join(SCRATCH, "old-deep-profile"));
    expect(deep.wsUrl).toBe("");
    expect(deep.exited).toBe(true); // died instantly, poll was blind
    expect(deep.stderr).toContain("Socket path too long");
    // Control: the identical launch under a short TMPDIR works.
    const shortTmp = join(homedir(), "workspace", "tmp-scratch");
    mkdirSync(shortTmp, { recursive: true });
    const ok = await launchOldPattern(
      shortTmp, 32000 + (process.pid % 8000),
      join(SCRATCH, "old-short-profile"));
    expect(ok.wsUrl).toContain("ws://127.0.0.1:");
  }, 60000);

  test("helper: deep operator TMPDIR still yields a real page target", async () => {
    const { launchChromeE2e } = await import("./chrome-e2e");
    const prev = process.env.TMPDIR;
    process.env.TMPDIR = DEEP_TMPDIR;
    try {
      const chrome = await launchChromeE2e({
        name: "chrome_e2e_env", scratch: join(SCRATCH, "helper-deep"),
      });
      try {
        expect(chrome.wsUrl).toContain("ws://127.0.0.1:");
        expect(chrome.debugPort).toBeGreaterThan(0);
        // The TMPDIR Chrome actually got keeps its singleton
        // socket inside sun_path.
        const socketPath = join(
          chrome.chromeTmp, "org.chromium.Chromium.XXXXXX",
          "SingletonSocket");
        expect(socketPath.length).toBeLessThanOrEqual(108);
        const list = await (await fetch(
          `http://127.0.0.1:${chrome.debugPort}/json/list`)).json();
        expect((list as any[]).some((t: any) => t.type === "page"))
          .toBe(true);
      } finally {
        await chrome.kill();
      }
    } finally {
      if (prev === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = prev;
    }
  }, 60000);

  test("hostile: absent and crashing Chrome fail fast by name, never hang", async () => {
    const { launchChromeE2e } = await import("./chrome-e2e");
    const t0 = Date.now();
    await expect(launchChromeE2e({
      name: "chrome_e2e_env", scratch: join(SCRATCH, "helper-absent"),
      chromePath: join(SCRATCH, "no-such-chrome"),
    })).rejects.toThrow("chrome_e2e_env_chrome_missing");
    // A "chrome" that exits immediately with a named FATAL.
    const fake = join(SCRATCH, "fake-chrome.sh");
    mkdirSync(SCRATCH, { recursive: true });
    await Bun.write(fake,
      "#!/bin/sh\necho 'FATAL: fake chrome death' >&2\nexit 3\n");
    const { chmodSync } = await import("node:fs");
    chmodSync(fake, 0o755);
    await expect(launchChromeE2e({
      name: "chrome_e2e_env", scratch: join(SCRATCH, "helper-crash"),
      chromePath: fake, timeoutMs: 20000,
    })).rejects.toThrow(/chrome_e2e_env_chrome_exited.*fake chrome death/s);
    // Fail-fast: two named deaths, nowhere near 2x20s of blind poll.
    expect(Date.now() - t0).toBeLessThan(20000);
  }, 60000);

  test("cross-shift: relaunch after kill and concurrent launches get distinct ports", async () => {
    const { launchChromeE2e } = await import("./chrome-e2e");
    const scratch = join(SCRATCH, "helper-cross");
    const first = await launchChromeE2e({
      name: "chrome_e2e_env", scratch,
    });
    const firstPort = first.debugPort;
    await first.kill();
    const [a, b] = await Promise.all([
      launchChromeE2e({ name: "chrome_e2e_env", scratch }),
      launchChromeE2e({
        name: "chrome_e2e_env", scratch: join(SCRATCH, "helper-cross-b"),
      }),
    ]);
    try {
      expect(a.debugPort).not.toBe(b.debugPort);
      expect(a.wsUrl).toContain("ws://127.0.0.1:");
      expect(b.wsUrl).toContain("ws://127.0.0.1:");
      expect(firstPort).toBeGreaterThan(0);
    } finally {
      await a.kill();
      await b.kill();
    }
    rmSync(SCRATCH, { recursive: true, force: true });
  }, 90000);
});
