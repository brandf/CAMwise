// server/run_launchers.test.ts — manual run-* probe launchers
// onto the shared chrome launcher (v428runlaunchers, Round 8
// residual of v428chromee2eenv).
//
// Census on base v4 29905b48: four manual run-* scripts still
// own a Chrome launcher — run-job-prep-e2e.ts (debug 9224),
// run-screenshots.ts (9225), run-view3d-probe.ts (9223),
// run-webgpu-sim-probe.ts (9224) — each with its own CHROME
// path const, a fixed --remote-debugging-port, stdout/stderr
// on unread pipes, Chrome inheriting the operator TMPDIR,
// and a blind 30x1s /json/list poll ending in the bare
// "chrome did not expose a page target". (agent-scenarios and
// the server *_e2e tests already use launchChromeE2e.)
//
// Reproduced on base: TMPDIR=~/workspace/tmp-scratch/
// fullpass-29905b48-20261225/tmp (64 chars; singleton socket
// 109 > 108 sun_path) `bun server/run-job-prep-e2e.ts --mode
// dom` burned the full 30s blind poll and died with the bare
// message, rc=1, 31.7s wall. Short-TMPDIR control, same
// probe: harness ran, 82 pass / 4 fail, rc=4 in 10.7s — the
// 4 fails are pre-existing v1-canned-job UI assertions on
// base, unrelated to launching; the launch leg is judged
// deep-vs-control identical, not rc=0.
//
// M2 shape this leg pins:
//   - Every run-* script launches via launchChromeE2e from
//     ./chrome-e2e (short TMPDIR or named refusal, ephemeral
//     port, death raced + one retry, named exits with log
//     tail); no own-launcher pattern remains in any of them
//     (census grep 0).
//   - Flag fidelity: the SwiftShader probes (view3d, webgpu,
//     screenshots) keep --enable-unsafe-webgpu +
//     --use-angle=swiftshader and must NOT get the launcher's
//     default --disable-gpu (measured: --disable-gpu alone =
//     no WebGL2; --use-angle=swiftshader after it restores
//     SwiftShader WebGL2 on this VM, but on a real-GPU machine
//     --disable-gpu can still kill the WebGPU adapter the
//     webgpu probe exists to measure — flag fidelity, not
//     luck), so the launcher grows a
//     disableGpu opt-out (default true, existing e2e callers
//     unchanged) plus url/windowSize opts so probes keep
//     their initial page and viewport. run-job-prep-e2e
//     keeps --disable-gpu: its harness asserts the no-WebGL
//     fallback.
//   - Hostile: when no Chrome TMPDIR candidate fits sun_path
//     (deep scratch AND deep home), pickChromeTmp refuses by
//     name (<name>_chrome_tmpdir_too_long) before spawning;
//     deep scratch with a normal home falls back to a short
//     dir that fits. Boundary: sun_path is 108 bytes INCLUDING
//     the NUL, so a 108-char socket path still FATALs —
//     measured on base: chromeTmpFits allowed a 63-char TMPDIR
//     (63+45=108) and Chrome died "Socket path too long" on
//     both launcher attempts. Fits means <=107.
//   - The swiftshader launcher shape actually yields WebGL2
//     in a real page (flag plumbing proven, not just grepped).
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test server/run_launchers.test.ts
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const SCRATCH_ROOT =
  process.env.TMPDIR ?? join(import.meta.dir, "..", "..", "tmp-scratch");
const SCRATCH = join(SCRATCH_ROOT, `v428runlaunchers-${process.pid}`);
const CHROME =
  process.env.CHROME ??
  join(homedir(), ".cache/ms-playwright/chromium-1255/chrome-linux64/chrome");

const RUN_SCRIPTS = [
  "run-job-prep-e2e.ts",
  "run-screenshots.ts",
  "run-view3d-probe.ts",
  "run-webgpu-sim-probe.ts",
] as const;
const SWIFTSHADER_SCRIPTS = [
  "run-screenshots.ts",
  "run-view3d-probe.ts",
  "run-webgpu-sim-probe.ts",
] as const;

/** Own-launcher patterns that must not survive migration. */
const OWN_LAUNCHER_PATTERNS: [string, RegExp][] = [
  ["fixed debug port flag", /--remote-debugging-port=/],
  ["blind /json/list poll", /\/json\/list/],
  ["bare no-page error", /chrome did not expose a page target/],
  ["own CHROME path const", /const CHROME\s*=/],
  ["own DEBUG_PORT const", /DEBUG_PORT/],
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("run-* probe launchers (v428runlaunchers)", () => {
  test("census: every run-* script uses the shared launcher, no own launcher left", () => {
    for (const file of RUN_SCRIPTS) {
      const src = readFileSync(join(import.meta.dir, file), "utf-8");
      expect(src, `${file} imports launchChromeE2e`).toContain(
        "launchChromeE2e");
      expect(src, `${file} imports from ./chrome-e2e`).toMatch(
        /from\s+"\.\/chrome-e2e"/);
      for (const [label, pattern] of OWN_LAUNCHER_PATTERNS) {
        expect(pattern.test(src), `${file}: no ${label}`).toBe(false);
      }
    }
    // Flag fidelity for the SwiftShader probes.
    for (const file of SWIFTSHADER_SCRIPTS) {
      const src = readFileSync(join(import.meta.dir, file), "utf-8");
      expect(src, `${file} opts out of --disable-gpu`).toContain(
        "disableGpu: false");
      expect(src, `${file} keeps unsafe-webgpu`).toContain(
        "--enable-unsafe-webgpu");
      expect(src, `${file} keeps swiftshader angle`).toContain(
        "--use-angle=swiftshader");
    }
    // Job-prep harness asserts the no-WebGL fallback: it must
    // keep the launcher's default --disable-gpu.
    const jobPrep = readFileSync(
      join(import.meta.dir, "run-job-prep-e2e.ts"), "utf-8");
    expect(jobPrep).not.toContain("disableGpu: false");
  });

  test("hostile: over-long socket path refuses by name; deep scratch falls back short", async () => {
    const mod = await import("./chrome-e2e");
    // sun_path boundary: TMPDIR length 62 -> socket 107 fits;
    // 63 -> socket 108 does NOT (NUL terminator).
    expect(mod.chromeTmpFits("/" + "a".repeat(61))).toBe(true);
    expect(mod.chromeTmpFits("/" + "a".repeat(62))).toBe(false);
    expect(typeof (mod as any).pickChromeTmp).toBe("function");
    const pickChromeTmp = (mod as any).pickChromeTmp as (
      name: string, scratch: string, home?: string) => string;
    const deepScratch = join(
      homedir(), "workspace", "tmp-scratch",
      "fullpass-29905b48-20261225", "tmp", "run-probe-scratch");
    const deepHome = join(
      homedir(), "workspace", "tmp-scratch",
      "fullpass-29905b48-20261225", "a-very-deep-home-directory");
    // No candidate fits sun_path: named refusal, no spawn.
    expect(() => pickChromeTmp("run_launchers", deepScratch, deepHome))
      .toThrow("run_launchers_chrome_tmpdir_too_long");
    // Deep scratch, normal home: falls back to a dir that fits.
    const picked = pickChromeTmp("run_launchers", deepScratch);
    try {
      expect(mod.chromeTmpFits(picked)).toBe(true);
      expect(existsSync(picked)).toBe(true);
    } finally {
      rmSync(picked, { recursive: true, force: true });
    }
  });

  test("swiftshader launcher shape yields real WebGL2 in page", async () => {
    if (!existsSync(CHROME)) {
      throw new Error(
        `run_launchers_chrome_missing: no Chromium at ${CHROME} (set CHROME)`);
    }
    const { launchChromeE2e } = await import("./chrome-e2e");
    mkdirSync(SCRATCH, { recursive: true });
    const chrome = await launchChromeE2e({
      name: "run_launchers",
      scratch: join(SCRATCH, "swiftshader"),
      // The exact shape the view3d/webgpu/screenshots probes
      // migrate to (opts beyond name/scratch land in M2).
      ...({
        disableGpu: false,
        url: "about:blank",
        windowSize: null,
        extraFlags: ["--enable-unsafe-webgpu", "--use-angle=swiftshader"],
      } as any),
    });
    try {
      expect(chrome.debugPort).toBeGreaterThan(0);
      const ws = new WebSocket(chrome.wsUrl);
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve();
        ws.onerror = (e) => reject(new Error("ws error: " + JSON.stringify(e)));
      });
      let nextId = 1;
      const pending = new Map<number, (v: any) => void>();
      ws.onmessage = (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (msg.id && pending.has(msg.id)) {
          pending.get(msg.id)!(msg.result);
          pending.delete(msg.id);
        }
      };
      const evalJs = (expression: string) =>
        new Promise<any>((resolve, reject) => {
          const id = nextId++;
          pending.set(id, resolve);
          ws.send(JSON.stringify({
            id, method: "Runtime.evaluate",
            params: { expression, returnByValue: true },
          }));
          setTimeout(() => reject(new Error("CDP eval timeout")), 15000);
        });
      await sleep(250);
      const r = await evalJs(
        `(() => { const c = document.createElement('canvas');` +
        ` const gl = c.getContext('webgl2');` +
        ` if (!gl) return 'no-webgl2';` +
        ` const ext = gl.getExtension('WEBGL_debug_renderer_info');` +
        ` return ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL))` +
        ` : 'webgl2-masked'; })()`);
      ws.close();
      // --disable-gpu (the launcher default the probes must
      // opt out of) returns no-webgl2 on this Chromium.
      expect(r.result?.value).not.toBe("no-webgl2");
      expect(typeof r.result?.value).toBe("string");
    } finally {
      await chrome.kill();
      rmSync(SCRATCH, { recursive: true, force: true });
    }
  }, 60000);
});
