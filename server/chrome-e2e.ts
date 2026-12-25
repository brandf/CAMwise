// server/chrome-e2e.ts — shared headless-Chromium launcher
// for the server e2e legs + agent-scenarios
// (v428chromee2eenv) and the manual run-* probe scripts
// (v428runlaunchers: run-job-prep-e2e, run-screenshots,
// run-view3d-probe, run-webgpu-sim-probe).
//
// Why this exists: every e2e file used to spawn Chrome
// inheriting the operator TMPDIR, with stdout/stderr on
// unread pipes, a fixed pid-derived debug port, and a blind
// poll that threw the bare "chrome did not expose a page
// target". In the Dec 24 daily full pass the runner's deep
// TMPDIR (~/workspace/tmp-scratch/fullpass-<head>-20261224/
// tmp/) made Chrome's process-singleton socket path
// $TMPDIR/org.chromium.Chromium.XXXXXX/SingletonSocket 109
// chars — over the 108-char sun_path limit — so Chrome
// aborted instantly (FATAL process_singleton_posix.cc:315
// "Socket path too long") and all 11 chrome e2e files failed
// solo with that undiagnosed message. A deep TMPDIR is a
// legitimate operator choice; the launcher must not depend
// on it staying short by luck.
//
// Contract:
//   - Chrome gets its own TMPDIR whose singleton socket path
//     fits sun_path: under the caller's scratch when short
//     enough, else a short workspace-scratch dir. If no
//     candidate fits, fail by name before spawning.
//   - Ephemeral debug port (--remote-debugging-port=0 +
//     DevToolsActivePort in the profile): concurrent legs
//     and pid-formula collisions cannot cross-wire.
//   - stdout/stderr to a scratch log file, never an unread
//     pipe (a filled pipe wedges the writer).
//   - Process death is raced against the page-target poll
//     (Bun exitCode stays null until exited is awaited), so
//     an instant environmental death fails fast BY NAME with
//     exit code + log tail, after one retry with fresh
//     profile/tmp. A live-but-pageless Chrome fails by name
//     at the timeout with port + log tail. Never a bare hang,
//     never a silent skip.
import {
  closeSync, existsSync, mkdirSync, openSync, readFileSync,
  rmSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** sun_path is 108 bytes including the NUL terminator. */
const SUN_PATH_MAX = 108;
/** "/org.chromium.Chromium.XXXXXX/SingletonSocket" — the
 *  socket path Chrome builds under its TMPDIR. */
const SINGLETON_SUFFIX_LEN = 45;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let launchCounter = 0;

/** CHROME env, else the playwright-cache Chromium. */
export function resolveChromePath(): string {
  return process.env.CHROME ??
    join(homedir(), ".cache/ms-playwright/chromium-1255/chrome-linux64/chrome");
}

/** True when Chrome's singleton socket under `tmpdir` fits
 *  sun_path. sun_path is 108 bytes INCLUDING the NUL, so the
 *  socket path itself must be <=107 chars — exactly 108
 *  still FATALs "Socket path too long" (v428runlaunchers
 *  boundary measurement: 63-char TMPDIR, both attempts). */
export function chromeTmpFits(tmpdir: string): boolean {
  const clean = tmpdir.replace(/\/+$/, "");
  return clean.length + SINGLETON_SUFFIX_LEN < SUN_PATH_MAX;
}

export interface ChromeE2e {
  proc: ReturnType<typeof Bun.spawn>;
  wsUrl: string;
  debugPort: number;
  chromeTmp: string;
  logPath: string;
  profileDir: string;
  kill: () => Promise<void>;
}

export interface LaunchChromeE2eOpts {
  /** Error-name prefix, e.g. "agent_panel_e2e" ->
   *  agent_panel_e2e_chrome_missing / _chrome_exited /
   *  _chrome_no_page. */
  name: string;
  /** Scratch dir for the chrome log (+ tmp/profile defaults). */
  scratch: string;
  profileDir?: string;
  chromePath?: string;
  extraFlags?: string[];
  /** Default true. Set false for the SwiftShader WebGL/WebGPU
   *  probes (run-view3d-probe, run-webgpu-sim-probe,
   *  run-screenshots): they pass --enable-unsafe-webgpu +
   *  --use-angle=swiftshader via extraFlags and must not get
   *  --disable-gpu, which can kill the WebGPU adapter on a
   *  real-GPU machine even though SwiftShader WebGL survives
   *  it on this VM. */
  disableGpu?: boolean;
  /** Initial page URL (default "about:blank"). The run-*
   *  probes load their harness page directly, as before. */
  url?: string;
  /** --window-size value (default "1280,900"); null omits the
   *  flag (the run-* probes ran with Chrome's default size). */
  windowSize?: string | null;
  /** Per-attempt page-target budget (default 30000). */
  timeoutMs?: number;
  /** Attempts on process death (default 2: one retry). */
  attempts?: number;
}

function logTail(logPath: string, maxChars = 2000): string {
  try {
    const text = readFileSync(logPath, "utf-8");
    return text.slice(-maxChars).trim() || "(empty chrome log)";
  } catch {
    return "(chrome log unreadable)";
  }
}

/** Pick (and create) a TMPDIR for Chrome whose singleton
 *  socket fits sun_path. Unique per launch. Exported for the
 *  run_launchers hostile leg (deep scratch + deep home must
 *  refuse by name); `home` defaults to the real homedir. */
export function pickChromeTmp(
  name: string, scratch: string, home: string = homedir(),
): string {
  launchCounter += 1;
  const tag = `ce-${process.pid}-${launchCounter}`;
  const candidates = [
    join(scratch, `chrome-tmp-${launchCounter}`),
    join(home, "workspace", "tmp-scratch", tag),
    join(home, `.camwise-${tag}`),
  ];
  for (const dir of candidates) {
    if (!chromeTmpFits(dir)) continue;
    mkdirSync(dir, { recursive: true });
    return dir;
  }
  throw new Error(
    `${name}_chrome_tmpdir_too_long: no Chrome TMPDIR candidate ` +
    `keeps $TMPDIR/org.chromium.Chromium.XXXXXX/SingletonSocket ` +
    `within ${SUN_PATH_MAX - 1} chars (tried: ${candidates.join(", ")}); ` +
    `use a shorter scratch/TMPDIR path`);
}

export async function launchChromeE2e(
  opts: LaunchChromeE2eOpts,
): Promise<ChromeE2e> {
  const chromePath = opts.chromePath ?? resolveChromePath();
  if (!existsSync(chromePath)) {
    throw new Error(
      `${opts.name}_chrome_missing: no Chromium at ${chromePath} (set CHROME)`);
  }
  const timeoutMs = opts.timeoutMs ?? 30000;
  const attempts = opts.attempts ?? 2;
  mkdirSync(opts.scratch, { recursive: true });
  const logPath = join(opts.scratch, "chrome.log");

  let lastExit: { code: number; attempt: number } | null = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const profileDir = (opts.profileDir ?? join(opts.scratch, "profile")) +
      (attempt > 1 ? `-retry${attempt}` : "");
    mkdirSync(profileDir, { recursive: true });
    // A stale DevToolsActivePort from a previous launch on
    // this profile names a dead (or worse, reused) port.
    rmSync(join(profileDir, "DevToolsActivePort"), { force: true });
    const chromeTmp = pickChromeTmp(opts.name, opts.scratch);
    const logFd = openSync(logPath, "a");
    const proc = Bun.spawn([
      chromePath, "--headless=new", "--remote-debugging-port=0",
      "--no-sandbox",
      ...(opts.disableGpu === false ? [] : ["--disable-gpu"]),
      // /dev/shm is small on this VM generation; parallel
      // Chromes must not die on shared-memory exhaustion.
      "--disable-dev-shm-usage", "--no-first-run",
      // Panel poll + page heartbeat are timer-driven; headless
      // background throttling would starve them mid-suite.
      "--disable-background-timer-throttling",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      ...(opts.extraFlags ?? []),
      `--user-data-dir=${profileDir}`,
      ...(opts.windowSize === null
        ? []
        : [`--window-size=${opts.windowSize ?? "1280,900"}`]),
      opts.url ?? "about:blank",
    ], {
      stdout: logFd, stderr: logFd,
      env: { ...process.env, TMPDIR: chromeTmp },
    });
    let exitCode: number | null = null;
    void proc.exited.then((code) => { exitCode = code; });

    const deadline = Date.now() + timeoutMs;
    let debugPort = 0;
    let wsUrl = "";
    while (!wsUrl && exitCode === null && Date.now() < deadline) {
      await sleep(250);
      if (!debugPort) {
        try {
          const first = readFileSync(
            join(profileDir, "DevToolsActivePort"), "utf-8")
            .split("\n")[0];
          debugPort = Number(first) || 0;
        } catch { /* chrome not up yet */ }
      }
      if (debugPort) {
        try {
          const list = await (await fetch(
            `http://127.0.0.1:${debugPort}/json/list`)).json();
          const page = (list as any[]).find((t: any) => t.type === "page");
          if (page) wsUrl = page.webSocketDebuggerUrl;
        } catch { /* devtools endpoint not up yet */ }
      }
    }

    if (wsUrl) {
      let killed = false;
      return {
        proc, wsUrl, debugPort, chromeTmp, logPath, profileDir,
        kill: async () => {
          if (killed) return;
          killed = true;
          try { proc.kill(); } catch { /* already dead */ }
          await Promise.race([proc.exited, sleep(5000)])
            .catch(() => {});
          try { closeSync(logFd); } catch { /* already closed */ }
          rmSync(chromeTmp, { recursive: true, force: true });
        },
      };
    }

    // No page target: reap this attempt before deciding.
    const died = exitCode !== null;
    if (!died) {
      try { proc.kill(); } catch { /* already dead */ }
      await Promise.race([proc.exited, sleep(5000)]).catch(() => {});
    }
    try { closeSync(logFd); } catch { /* already closed */ }
    rmSync(chromeTmp, { recursive: true, force: true });

    if (!died) {
      throw new Error(
        `${opts.name}_chrome_no_page: no CDP page target within ` +
        `${timeoutMs}ms (debugPort=${debugPort || "unknown"}, ` +
        `profile=${profileDir}, chromeTmp=${chromeTmp}); ` +
        `chrome log tail (${logPath}):\n${logTail(logPath)}`);
    }
    lastExit = { code: exitCode!, attempt };
    // Death may be transient (profile/tmp/port state): one
    // retry with fresh profile + tmp before naming it.
  }
  throw new Error(
    `${opts.name}_chrome_exited: chrome exited code=${lastExit!.code} ` +
    `on attempt ${lastExit!.attempt}/${attempts} before exposing ` +
    `a page target; chrome log tail (${logPath}):\n${logTail(logPath)}`);
}
