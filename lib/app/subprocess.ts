// app/subprocess.ts — the child-process runner (V4.7).
//
// The CLI still delegates the stages that are not yet ported
// into the library to child processes, exactly the way the
// Python CLI delegates to child processes (mldxf.py run_child
// / run_json_child): the guides script (mldxf_guides.py, venv
// python — Python, not TS) and the view3d bundler
// (ts/view3d/build.ts, Bun). The TS execution engines
// (toolpaths, gcode, sim, geometry, validate-job, cuttime)
// stopped spawning in V4.10 — the CLI calls their envelope
// functions in lib/execution/ directly (commands.ts).
//
// Rules, mirroring the Python CLI:
// - The child's stdout/stderr stream to the parent's stderr
//   live (progress stays visible), so --json stdout stays
//   exactly one JSON object.
// - runJsonChild parses the child's stdout as the JSON
//   envelope: {"ok": true, ...} returns the object;
//   {"ok": false, "error": "<named>", ...} re-throws as the
//   named CamwiseError (same name, same message, same exit
//   code class); unparseable output is an internal_error
//   carrying the tail of stderr.
// - A child that exits non-zero without a JSON envelope is
//   an internal_error naming the command.
// - A child that cannot be spawned at all (missing bun,
//   missing venv python) is the named environment error
//   (bun_missing / python_env_missing), not a crash.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { CamwiseError } from "../model/index.ts";

/** The repo root (the CLI's own tree): lib/app is two levels
 * down from it. */
export function repoRoot(): string {
  return join(import.meta.dir, "..", "..");
}

/** The bun executable the CLI delegates through (bun on
 * PATH; the CLI itself runs under Bun, so this is the same
 * runtime). */
export function bunExecutable(): string {
  return process.env["CAMWISE_BUN"] ?? "bun";
}

/** The venv python the CLI delegates the guides script to
 * (the worktree's .venv). Throws python_env_missing when it
 * is not there — the guides delegation cannot run without
 * it, and the CLI must say so plainly. */
export function venvPython(root?: string): string {
  const base = root ?? repoRoot();
  const candidates =
    process.platform === "win32"
      ? [join(base, ".venv", "Scripts", "python.exe"), join(base, ".venv", "Scripts", "python")]
      : [join(base, ".venv", "bin", "python"), join(base, ".venv", "bin", "python3")];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  throw new CamwiseError(
    "python_env_missing",
    `no Python venv at ${join(base, ".venv")} — the guides delegation needs the worktree's .venv (run 'bun run setup' or create it with 'python3 -m venv .venv')`,
    1,
  );
}

export interface ChildResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface RunChildOptions {
  /** Working directory for the child (the repo root by
   * default — the ts/* scripts resolve their imports
   * relative to it). */
  cwd?: string;
  /** Extra environment (merged over process.env). */
  env?: Record<string, string>;
}

/** Run a child process, streaming its output to this
 * process's stderr live (progress stays visible; --json
 * stdout stays clean), and return the exit code with the
 * captured output. */
export async function runChild(
  argv: string[],
  opts: RunChildOptions = {},
): Promise<ChildResult> {
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn(argv, {
      cwd: opts.cwd ?? repoRoot(),
      env: { ...process.env, ...(opts.env ?? {}) },
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch (e) {
    throw new CamwiseError(
      "internal_error",
      `cannot spawn ${argv[0]}: ${e instanceof Error ? e.message : String(e)}`,
      2,
    );
  }
  // Stream both pipes to stderr as they arrive (Bun's
  // Response-style readers), while buffering for the return.
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  const pump = async (
    stream: ReadableStream<Uint8Array> | null,
    chunks: string[],
  ): Promise<void> => {
    if (stream === null) return;
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const text = decoder.decode(value, { stream: true });
      chunks.push(text);
      process.stderr.write(text);
    }
    const rest = decoder.decode();
    if (rest !== "") {
      chunks.push(rest);
      process.stderr.write(rest);
    }
  };
  const [code] = await Promise.all([
    proc.exited,
    pump(proc.stdout instanceof ReadableStream ? proc.stdout : null, stdoutChunks),
    pump(proc.stderr instanceof ReadableStream ? proc.stderr : null, stderrChunks),
  ]);
  return { code, stdout: stdoutChunks.join(""), stderr: stderrChunks.join("") };
}

/** Run a child that speaks the JSON envelope
 * ({"ok": true, ...} / {"ok": false, "error": "<named>"}),
 * and return the parsed object. A failing envelope re-throws
 * as the named CamwiseError; unparseable output, or a
 * non-zero exit without an envelope, is an internal_error
 * carrying the tail of stderr. */
export async function runJsonChild(
  argv: string[],
  opts: RunChildOptions = {},
): Promise<Record<string, unknown>> {
  const res = await runChild(argv, opts);
  const text = res.stdout.trim();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
    const env = parsed as Record<string, unknown>;
    if (env["ok"] === true) return env;
    if (env["ok"] === false) {
      const name = typeof env["error"] === "string" ? env["error"] : "internal_error";
      const message =
        typeof env["message"] === "string" ? env["message"] : `child ${argv[0]} failed`;
      throw new CamwiseError(
        name as CamwiseError["errorName"],
        message,
        name === "internal_error" ? 2 : 1,
      );
    }
  }
  if (res.code !== 0) {
    const tail = res.stderr.trim().split("\n").slice(-5).join("\n");
    throw new CamwiseError(
      "internal_error",
      `child ${argv.join(" ")} exited ${res.code} without a JSON envelope` +
        (tail !== "" ? `:\n${tail}` : ""),
      2,
    );
  }
  throw new CamwiseError(
    "internal_error",
    `child ${argv.join(" ")} printed no JSON envelope on stdout (got ${JSON.stringify(text.slice(0, 200))})`,
    2,
  );
}
