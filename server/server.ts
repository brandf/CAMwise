/**
 * mldxf-server — Bun local server + JSON API (V2.5).
 *
 * A thin shell over the `camwise` library (V4.10 slice C): every
 * endpoint maps 1:1 to a CLI command, and the server calls the
 * CLI in-process (lib/app/cli.ts `invokeCli`) instead of
 * spawning a child process — no Python, no subprocess, no
 * process group. The server holds no pipeline state and
 * computes nothing about a job: job summaries are fields read
 * off the CLI's own `camwise job --json` output, and the 2D
 * preview / UI tabs are V2.6–V2.8 work, not this server.
 *
 * Localhost only, single user, no auth in V2 (scope §5.1: it binds
 * localhost on the operator's own machine; any decision to expose
 * it beyond localhost re-opens auth).
 *
 * Runs are async: POST /api/jobs returns a job id immediately, the
 * run's progress lines stream over SSE
 * (GET /api/jobs/:id/events) and are also available polled
 * (GET /api/jobs/:id/status). No timeout shorter than the run
 * (idleTimeout 0 + SSE heartbeats). Cancel aborts the run's
 * AbortSignal (library-level cancellation — the pipeline
 * checks it per part / orientation / layer / 1024 sim moves)
 * and marks the job interrupted (scope §8 Q6); the run's
 * late completion sees the cancel and does not overwrite the
 * verdict.
 *
 * Jobs live under <MLDXF_HOME>/jobs/, one dir per job id. On
 * startup the server re-scans: a dir with job.json lists at
 * its derived stage status (planned / toolpaths /
 * sim-verified / G-code unverified / complete only with
 * verified G-code — lib/app/job_status.ts); a dir with NEITHER is
 * interrupted and re-runnable from its inputs (scope §8 Q2). The
 * server never writes into a job dir except by invoking the CLI,
 * and never edits job.json (§8 Q5). Run state lives in memory plus
 * a state file under the OS temp dir (retained uploads, so an
 * interrupted job can be re-run after a restart); it is not job
 * state and never lives in a job dir.
 *
 * Library edits are validate-then-save: the candidate is written
 * to a temp home, validated by the real CLI
 * (`camwise <lib> validate --json` with the home overridden to
 * the temp home), and only then moved into place, bumping the file's
 * `version` integer. An invalid save is refused with the CLI's
 * named error and the file on disk is unchanged. Exception:
 * preferences has no `version` key in its model (adding one would
 * fail validation as an unknown key), so preferences is validated
 * by the CLI's own `preferences validate` command against the
 * temp home, and saved without a version bump. That missing
 * subcommand is a CLI gap to file, not something this server
 * works around by re-implementing validation.
 *
 * Usage: `camwise serve [--port N]` (spawns `bun run server.ts`),
 * or directly: `bun run server.ts [--port N]` (PORT env also works).
 * Dependency-free — Bun's built-in server, no npm packages.
 *
 * V3.3: GET /api/jobs/:id/geometry serves the job's layer geometry
 * (1:1 with `camwise geometry --json`) for the three.js 3D view, and
 * the server ensures the view bundle (server/public/vendor/
 * view3d.js, built by lib/app/view_build.ts) exists and is fresh at
 * startup — a failed build never blocks the server; the view falls
 * back to the toolpath list. The server still computes nothing
 * about a job itself.
 */

import { homedir, tmpdir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import { existsSync, statSync } from "node:fs";
// V3.8: the native post registry is the authority for the known
// post ids (the Preferences -> machine.json mirror only ever
// writes one of these). The posts live in the library now
// (lib/execution/), so the server imports them from there.
import { listPosts } from "../lib/execution/index.ts";
import { zZeroOf } from "../lib/model/index.ts";
// The CLI, called in-process (V4.10 slice C): every endpoint
// below is one invokeCli call with the endpoint's argv, never
// a spawned process.
import { invokeCli } from "../lib/app/cli.ts";
// Agent activity truth (V5.3a): the dock panel reads the MCP
// activity log summaries from the job dirs, read-only.
import {
  activitySummary, appendActivityEntry, normalizeActivityEntry,
  readActivityLog, RECENT_ACTIVITY_CAP,
} from "../lib/app/activity_log.ts";
// Confirmation ladder UI+enforcement, undo (V5.11b): pending
// panel approvals + undoable agent actions ride the activity
// payload; decisions/undo POST back here and rendezvous with
// the MCP process through the shared home (confirm_undo.ts).
import {
  decideApproval, listApprovalOutcomes, listPendingApprovals,
  listUndoable, performUndo,
} from "../lib/app/confirm_undo.ts";
// Anchor model + threads (V5.4a): discussion anchored to a
// pocket/part/control, stored append-only in the job dir's
// threads.json; anchors re-derive from job.json per read and
// orphan by name when their feature vanished.
import {
  appendThreadMessage, createThread, readJobAnchors, readThreads,
  setThreadResolved,
} from "../lib/app/anchor_threads.ts";
// Highlight intents (V5.5): the agent points at an anchored
// control/row/preview feature (show/problem/changed/suggest),
// stored append-only in highlights.json; Brandon dismisses
// from the panel. Highlighting writes no other job file.
import {
  createHighlight, dismissHighlight, readHighlights,
} from "../lib/app/highlight_intents.ts";
// Page navigation/automation tools (V5.6): the page polls for
// bound agent commands, answers through here, and heartbeats
// its state; rendezvous files live under the shared
// agent-state root (page_tools.ts). This server validates
// bindings and sanitizes state — it never executes page
// commands itself.
import {
  answerPageCommand, listPendingPageCommands, readPageState,
  recordPageState,
} from "../lib/app/page_tools.ts";
// Design tab (V5.8a): load a .brep.ts program / STEP, list
// parts under stable part/<name> anchors, selection fact
// under the agent-state root — viewing/selecting writes no
// job file (design_tab.ts).
import {
  loadDesign, readDesignSelection, selectDesignPart,
} from "../lib/app/design_tab.ts";
// Agent design edit loop (V5.8b): verify-then-commit program
// edit — brep valid + cuttable, last-good preserved on any
// named refusal (design_edit.ts).
import { editDesignProgram } from "../lib/app/design_edit.ts";
// Design -> Job Prep handoff (V5.9): send a verified design
// to Job Prep with provenance; query a job's revision state
// (design_handoff.ts).
import {
  designHandoffStatus, sendDesignToJobPrep,
} from "../lib/app/design_handoff.ts";
import { CamwiseError } from "../lib/model/index.ts";
// Truthful job stage status (v429jobstatus): derived from
// job.json stage stamps, never "complete" for a planned job.
import { deriveJobStatus } from "../lib/app/job_status.ts";
// The 3D view bundle build, in-process (V4.10 slice E): the
// server ensures the bundle at startup without spawning.
import { ensureView3dBundle } from "../lib/app/view_build.ts";

// ---------------------------------------------------------------- paths

const SERVER_DIR = import.meta.dir;
const REPO_ROOT = resolve(SERVER_DIR, "..");
const PUBLIC_DIR = join(SERVER_DIR, "public");
const VERSION_FILE = join(REPO_ROOT, "VERSION");

function resolveHome(): string {
  // Mirrors mldxf_config.resolve_home (V2_SCOPE.md §4.1): MLDXF_HOME
  // wins, else %APPDATA%\multi_layer_dxf on Windows, else
  // ~/.config/multi_layer_dxf. Never the current working directory.
  const override = process.env.MLDXF_HOME;
  if (override && override.trim()) return override;
  if (process.platform === "win32") {
    const appdata = process.env.APPDATA;
    if (appdata && appdata.trim())
      return join(appdata, "multi_layer_dxf");
  }
  return join(homedir(), ".config", "multi_layer_dxf");
}
const HOME = resolveHome();
const JOBS_ROOT = join(HOME, "jobs");

// Server-owned scratch (NOT a job dir, NOT the library home):
// retained STEP uploads + the run-state index.
const STATE_DIR = join(tmpdir(), "mldxf-server");
const UPLOADS_DIR = join(STATE_DIR, "uploads");
const STATE_FILE = join(STATE_DIR, "server-state.json");

const CLI_VERSION = await Bun.file(VERSION_FILE)
  .text()
  .then((t) => t.trim())
  .catch(() => "unknown");

// ---------------------------------------------------------------- errors

function httpStatusForCliError(name: string): number {
  return name === "internal_error" ? 500 : 400;
}

// ---------------------------------------------------------------- CLI, in-process (V4.10 slice C)

/** Run a CLI command to completion, in-process, and return its
 * exit code + JSON envelope body. The argv are the command's
 * argv (never a shell string — paths with spaces work, scope
 * §8 Q8); the home is pinned to the home the server resolved
 * (or the caller's temp home for validate-then-save), so the
 * CLI and the server can never disagree about where libraries
 * and jobs live. A null body (a non---json invocation — the
 * server never makes one) is an internal error. A traceback
 * on stderr is logged, not returned: the envelope carries the
 * named failure. */
async function runCommand(
  args: string[],
  opts?: { home?: string },
): Promise<{ code: number; body: any }> {
  const { code, body, stderr } = await invokeCli(args, {
    home: opts?.home ?? HOME,
  });
  if (stderr) log(`camwise ${args[0]} stderr: ${stderr.split("\n").slice(-2).join(" | ")}`);
  if (body !== null) return { code, body };
  return {
    code,
    body: {
      ok: false,
      error: "internal_error",
      message: `camwise ${args[0]} produced no JSON envelope (exit ${code})`,
    },
  };
}

// ---------------------------------------------------------------- zip (stored, no compression)

// The download endpoint serves a zip of the job dir. No npm
// dependency and no assumption that `zip` exists on the machine
// (notably Windows), so this is a minimal stored-entries ZIP
// writer (CRC-32 + local headers + central directory). Verified
// against Python's zipfile in server/verify_v25.py.

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++)
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** Incremental CRC-32: feed chunks, read the final value.
 * Streaming matters — a verified job dir carries sim/
 * artifacts of hundreds of MB, and the old writer pushed
 * every archive byte into a JS number[] (~14-18x payload
 * RSS), OOM-killing the server when the Jobs view fetched
 * the zip just to label its size (v428scenariooom). */
function crc32Update(c: number, data: Uint8Array): number {
  for (let i = 0; i < data.length; i++)
    c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return c;
}

interface ZipEntry {
  name: string;
  path: string;
  size: number;
}

/** Job-dir zip entries (names + sizes only — no file bytes
 * are loaded to list them, so HEAD can answer the exact
 * content-length without building the archive). */
async function zipJobEntries(dir: string): Promise<ZipEntry[]> {
  const entries: ZipEntry[] = [];
  async function walk(d: string, prefix: string): Promise<void> {
    const names = [...(await readdirSafe(d))].sort();
    for (const name of names) {
      const path = join(d, name);
      if (await isDirectory(path)) {
        await walk(path, prefix + name + "/");
      } else {
        entries.push({
          name: prefix + name, path, size: Bun.file(path).size,
        });
      }
    }
  }
  await walk(dir, "");
  return entries;
}

/** Exact stored-zip byte length for these entries. */
function zipContentLength(entries: ZipEntry[]): number {
  const enc = new TextEncoder();
  let total = 22; // end of central directory
  for (const e of entries) {
    const nameLen = enc.encode(e.name).length;
    total += 30 + nameLen + e.size + 46 + nameLen;
  }
  return total;
}

function zipHeader(
  kind: "local" | "central",
  nameBytes: Uint8Array, crc: number, size: number, offset: number,
): Uint8Array {
  const out = new Uint8Array((kind === "local" ? 30 : 46) + nameBytes.length);
  const view = new DataView(out.buffer);
  let o = 0;
  const u16 = (v: number) => { view.setUint16(o, v, true); o += 2; };
  const u32 = (v: number) => { view.setUint32(o, v >>> 0, true); o += 4; };
  if (kind === "local") {
    u32(0x04034b50); // local file header
    u16(20); // version needed
    u16(0x0800); // flags: UTF-8 filenames
    u16(0); // method: stored
    u16(0); // mod time
    u16(0x21); // mod date: 1980-01-01 (deterministic)
    u32(crc);
    u32(size);
    u32(size);
    u16(nameBytes.length);
    u16(0);
  } else {
    u32(0x02014b50); // central file header
    u16(20); // version made by
    u16(20); // version needed
    u16(0x0800);
    u16(0);
    u16(0);
    u16(0x21);
    u32(crc);
    u32(size);
    u32(size);
    u16(nameBytes.length);
    u16(0);
    u16(0);
    u16(0);
    u16(0);
    u32(0);
    u32(offset);
  }
  out.set(nameBytes, o);
  return out;
}

/** Stream the stored zip: per entry, a CRC pass over the
 * file in chunks, then header + file chunks. Peak memory
 * is O(chunk), independent of job size; bytes are identical
 * to the old in-memory writer. A file that changes size
 * mid-stream aborts the response rather than emitting a
 * corrupt archive under a wrong content-length. */
function zipJobStream(entries: ZipEntry[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  async function* chunks(): AsyncGenerator<Uint8Array> {
    const central: {
      nameBytes: Uint8Array; crc: number; size: number; offset: number;
    }[] = [];
    let offset = 0;
    for (const entry of entries) {
      let c = 0xffffffff;
      let seen = 0;
      for await (const chunk of Bun.file(entry.path).stream()) {
        c = crc32Update(c, chunk);
        seen += chunk.length;
      }
      if (seen !== entry.size) {
        throw new Error(
          `zip entry ${entry.name} changed size (${entry.size} -> ${seen})`);
      }
      const crc = (c ^ 0xffffffff) >>> 0;
      const nameBytes = enc.encode(entry.name);
      const header = zipHeader("local", nameBytes, crc, entry.size, offset);
      central.push({ nameBytes, crc, size: entry.size, offset });
      offset += header.length + entry.size;
      yield header;
      seen = 0;
      for await (const chunk of Bun.file(entry.path).stream()) {
        seen += chunk.length;
        yield chunk;
      }
      if (seen !== entry.size) {
        throw new Error(
          `zip entry ${entry.name} changed size (${entry.size} -> ${seen})`);
      }
    }
    const centralStart = offset;
    for (const e of central) {
      const header = zipHeader("central", e.nameBytes, e.crc, e.size, e.offset);
      offset += header.length;
      yield header;
    }
    const eocd = new Uint8Array(22);
    const view = new DataView(eocd.buffer);
    view.setUint32(0, 0x06054b50, true);
    view.setUint16(8, central.length, true);
    view.setUint16(10, central.length, true);
    view.setUint32(12, offset - centralStart, true);
    view.setUint32(16, centralStart, true);
    yield eocd;
  }
  const iterator = chunks();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await iterator.next();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    async cancel() {
      await iterator.return(undefined);
    },
  });
}

async function readdirSafe(dir: string): Promise<string[]> {
  const { readdir } = await import("node:fs/promises");
  try {
    return await readdir(dir);
  } catch {
    return [];
  }
}

async function isDirectory(path: string): Promise<boolean> {
  const { stat } = await import("node:fs/promises");
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- runs

type RunStatus = "running" | "complete" | "failed" | "interrupted";

interface RetainedInputs {
  /** Absolute path of the retained STEP upload (under STATE_DIR). */
  stepPath: string;
  /** The plan options the run was started with. */
  options: PlanOptions;
  /** ISO timestamp the run was accepted (listed as `created`). */
  startedAt?: string;
  /** The library home the run belonged to (the HOME this server
   * was started with). The retained-inputs index lives in a
   * shared OS temp dir, so without this the jobs list would show
   * interrupted runs retained by other homes' servers. Entries
   * written before this field existed carry no home and are
   * treated as foreign — the list only shows this home's jobs. */
  home?: string;
}

interface PlanOptions {
  material?: string;
  plan?: string;
  auto?: boolean;
  mode?: string;
  minTool?: number;
  only?: string;
}

interface JobRun {
  id: string;
  dir: string;
  status: RunStatus;
  /** True when the run ended because the user cancelled it. */
  cancelled: boolean;
  startedAt: string;
  finishedAt?: string;
  error?: { error: string; message: string };
  /** The CLI's stdout JSON object once the run finishes. */
  job?: any;
  /** stderr progress lines, in order (replayed to new SSE clients). */
  progress: string[];
  /** Inputs retained under STATE_DIR, so an interrupted job can be
   * re-run after a restart. Null for jobs the server did not start
   * (e.g. CLI-created jobs found by the startup scan). */
  retained: RetainedInputs | null;
  /** Cancellation for the in-process run (V4.10 slice C): the
   * CLI invocation reads this signal, and the pipeline checks
   * it per part / orientation / layer / 1024 sim moves. */
  abort: AbortController;
  /** The run's promise, so cancel can wait briefly for the
   * aborted run to unwind before forcing the verdict. */
  done?: Promise<void>;
  sse: Set<(line: string) => void>;
}

const runs = new Map<string, JobRun>();

// Retained-inputs index, persisted under STATE_DIR (never in a job
// dir): job id -> { stepPath, options }. Loaded at startup so an
// interrupted job stays re-runnable across a server restart.
let retainedIndex: Record<string, RetainedInputs> = {};
try {
  const raw = await Bun.file(STATE_FILE).text();
  retainedIndex = JSON.parse(raw) as Record<string, RetainedInputs>;
} catch {
  retainedIndex = {};
}

async function saveRetainedIndex(): Promise<void> {
  await Bun.write(STATE_FILE, JSON.stringify(retainedIndex, null, 2));
}

function jobIdFor(stepStem: string): string {
  const slug = stepStem
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  // Local time, not UTC: match the CLI's job-id format
  // (YYYYMMDD-HHMMSS-<slug>, local time).
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const local =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return slug ? `${local}-${slug}` : local;
}

async function uniqueJobDir(id: string): Promise<{ id: string; dir: string }> {
  let candidate = id;
  let n = 2;
  while (existsSync(join(JOBS_ROOT, candidate))) {
    candidate = `${id}-${n}`;
    n++;
  }
  return { id: candidate, dir: join(JOBS_ROOT, candidate) };
}

function planArgv(
  stepPath: string,
  dir: string,
  options: PlanOptions,
): string[] {
  const argv = ["plan", stepPath, "-o", dir, "--json"];
  if (options.mode) argv.push("--mode", options.mode);
  if (options.minTool) argv.push("--min-tool", String(options.minTool));
  if (options.material) argv.push("--material", options.material);
  if (options.plan) argv.push("--plan", options.plan);
  if (options.only) argv.push("--only", options.only);
  if (options.auto) argv.push("--auto");
  return argv;
}

/** Start a `camwise plan` run in the background and register it.
 * Returns the JobRun immediately — the caller must NOT await the
 * run itself. Completion is delivered via the run's progress/SSE
 * and the status endpoint. */
function startPlanRun(
  id: string,
  dir: string,
  stepPath: string,
  options: PlanOptions,
  retained: RetainedInputs | null,
): JobRun {
  const run: JobRun = {
    id,
    dir,
    status: "running",
    cancelled: false,
    startedAt: new Date().toISOString(),
    progress: [],
    retained,
    abort: new AbortController(),
    sse: new Set(),
  };
  runs.set(id, run);
  if (retained) {
    retainedIndex[id] = { ...retained, startedAt: run.startedAt, home: HOME };
    void saveRetainedIndex();
  }
  log(`run ${id} started: camwise ${planArgv(stepPath, dir, options).join(" ")}`);
  run.done = runLibraryJob(
    run,
    planArgv(stepPath, dir, options),
    "plan",
    "plan_failed",
  );
  return run;
}

/** Start a `camwise toolpaths` run in the background and register it
 * (V3.2): same machinery as a plan run — the caller gets the JobRun
 * immediately (202), progress streams over the same SSE endpoint
 * (`GET /api/jobs/:id/events`), completion lands in the same status
 * endpoint. No retained inputs: the job dir itself is the input.
 * Toolpaths run in seconds on small jobs but the Kookabus job is
 * 57k moves, so it is async like plan, never synchronous like
 * guides. */
function startToolpathsRun(id: string, dir: string): JobRun {
  const run: JobRun = {
    id,
    dir,
    status: "running",
    cancelled: false,
    startedAt: new Date().toISOString(),
    progress: [],
    retained: null,
    abort: new AbortController(),
    sse: new Set(),
  };
  runs.set(id, run);
  log(`run ${id} started: camwise toolpaths ${dir} --json`);
  run.done = runLibraryJob(run, ["toolpaths", dir, "--json"], "toolpaths", "toolpaths_failed");
  return run;
}

/** The background half of startPlanRun / startToolpathsRun /
 * startGcodeRun: call the CLI in-process (invokeCli) with the
 * run's AbortSignal and a progress sink, and record the outcome
 * when it returns. `label` is the command name for
 * logs/messages; `defaultError` is the error name when the CLI
 * fails with no JSON envelope. A cancelled run is interrupted
 * even when its computation finished first — the result is
 * discarded, never published over the cancel. */
async function runLibraryJob(
  run: JobRun,
  cliArgs: string[],
  label: string,
  defaultError: string,
): Promise<void> {
  const { id } = run;
  const pushLine = (line: string) => {
    if (!line.trim()) return;
    run.progress.push(line);
    for (const fn of run.sse) fn(line);
  };
  let code = 1;
  let body: any = null;
  try {
    const res = await invokeCli(cliArgs, {
      home: HOME,
      signal: run.abort.signal,
      onProgress: pushLine,
    });
    code = res.code;
    body = res.body;
    // A cancelled run's stderr is the AbortError's stack, rooted
    // at the cancel handler — not a run failure. Log stderr only
    // for runs that were not cancelled.
    if (res.stderr && !run.cancelled) log(`run ${id} stderr: ${res.stderr.split("\n").slice(-2).join(" | ")}`);
  } catch (e: any) {
    // invokeCli throws only on a parse-level failure (its own
    // bug, not a command failure) — the run failed.
    body = null;
    log(`run ${id} threw: ${e?.message ?? e}`);
  }
  run.finishedAt = new Date().toISOString();
  if (run.cancelled) {
    run.status = "interrupted";
    run.error = {
      error: "cancelled",
      message: "run cancelled by the user",
    };
    log(`run ${id} cancelled (exit ${code})`);
  } else if (code === 0 && body && body.ok) {
    run.status = "complete";
    run.job = body.job ?? null;
    log(`run ${id} complete (exit 0)`);
  } else {
    run.status = "failed";
    run.error = {
      error: body?.error ?? defaultError,
      message:
        body?.message ??
        `camwise ${label} failed (exit ${code}) with no JSON envelope`,
    };
    run.job = body?.job ?? null;
    log(`run ${id} failed: ${run.error.error}: ${run.error.message}`);
  }
  for (const fn of run.sse) fn("\u0000DONE");
}

/** Cancel a running job: abort its signal (the pipeline
 * unwinds at its next cancellation checkpoint) and mark the
 * job interrupted (scope §8 Q6). The abort is waited on
 * briefly — a run that unwinds fast lands interrupted by its
 * own completion; a run still inside a long stage is forced
 * interrupted, and its late completion sees run.cancelled
 * and does not overwrite the verdict. */
async function cancelRun(run: JobRun): Promise<void> {
  if (run.status !== "running") return;
  run.cancelled = true;
  run.abort.abort();
  if (run.done) {
    await Promise.race([
      run.done,
      new Promise((r) => setTimeout(r, 2000)),
    ]);
  }
  if (run.status === "running") {
    run.status = "interrupted";
    run.finishedAt = new Date().toISOString();
    run.error = {
      error: "cancelled",
      message: "run cancelled by the user",
    };
  }
}

// ---------------------------------------------------------------- job scan

function planSummaryFromJob(job: any): any {
  // Fields read off the CLI's own job object — counts and the first
  // plan's tools/time, formatted the same way mldxf.py's
  // plan_summary does. No pipeline computation here.
  const toolPlan = job?.tool_plan ?? {};
  const plans = toolPlan?.plans ?? [];
  const first = plans[0];
  return {
    parts: Array.isArray(job?.parts) ? job.parts.length : 0,
    layers: Array.isArray(job?.layers) ? job.layers.length : 0,
    flags: Array.isArray(job?.flags) ? job.flags.length : 0,
    // V4.26: the job's Z-zero ("top" default / "bottom" = bed
    // zero), shown explicitly — missing reads as "top", like
    // everywhere else. Through zZeroOf: a corrupt z_zero
    // throws rather than listing as "top" (scanJobs lists a
    // corrupt disk job invalid instead of failing the list).
    z_zero: zZeroOf(job ?? {}),
    plan: first
      ? {
          id: first.id ?? "A",
          tools: (first.tools ?? []).map(
            (t: any) => t.name ?? t.id ?? "?",
          ),
          tool_changes: first.tool_changes ?? 0,
          total_seconds: first.total_seconds ?? 0,
          minutes: Math.round(((first.total_seconds ?? 0) / 60) * 10) / 10,
        }
      : null,
    toolpaths: toolpathsSummaryFromJob(job),
    gcode: gcodeSummaryFromJob(job),
  };
}

/** The G-code summary for a job (V3.6, docs-v3/job_model_v3.md
 * §6.1): null for a job never posted, one line per post run for a
 * posted job — the post, the file, the verified stamp, and the
 * run time. Read off the job object only; no computation. */
function gcodeSummaryFromJob(job: any): any {
  const gc = job?.gcode;
  if (!Array.isArray(gc) || gc.length === 0) return null;
  return gc.map((e: any) => ({
    post_id: e?.post_id ?? null,
    file: e?.file ?? null,
    sha256: e?.sha256 ?? null,
    verified: e?.verified ?? false,
    generated_at: e?.generated_at ?? null,
  }));
}

/** The toolpaths summary for a job (V3.2, docs-v3/job_model_v3.md
 * §11): null for a v2 job (no toolpaths yet), the section's stats
 * + skipped loops for a v3 job. Skipped loops are listed, never
 * hidden — a job that skips material says so in the list. Read off
 * the job object only; no computation. */
function toolpathsSummaryFromJob(job: any): any {
  const tp = job?.toolpaths;
  if (!tp) return null;
  const stats = tp.stats ?? {};
  const ops = tp.operations ?? [];
  return {
    version: tp.version ?? null,
    plan: tp.plan ?? null,
    operations: stats.operations ?? ops.length,
    moves: stats.moves ?? 0,
    rapid: stats.rapid ?? 0,
    feed: stats.feed ?? 0,
    arc: stats.arc ?? 0,
    skipped: (tp.skipped ?? []).map((s: any) => ({
      layer: s.layer ?? null,
      loop: s.loop ?? null,
      reason: s.reason ?? null,
      // B7 (M3 follow-up): the detail rides along — the listing
      // summary mirrors the job's skipped entries (v25 test 14
      // asserts equality), and a skip without its reason sentence
      // is a bare label. The summary previously dropped it, which
      // was invisible while no listed job carried a skip.
      detail: s.detail ?? null,
    })),
  };
}

async function readJobFile(dir: string): Promise<{
  data: any;
  filename: string;
} | null> {
  // job.json only: the V4.14 cutover deleted the v1 compat
  // paths, so a manifest.json-only dir is not a job at all
  // (the scan marks it interrupted).
  const path = join(dir, "job.json");
  if (!existsSync(path)) return null;
  try {
    return { data: await Bun.file(path).json(), filename: "job.json" };
  } catch {
    return { data: null, filename: "job.json" };
  }
}

/** Disk scan of the jobs root (scope §5.1 / §8 Q2). A dir with
 * job.json lists at its derived stage status
 * (headlineJobStatus); a dir with NEITHER is
 * interrupted. In-memory runs (started by this server process)
 * override the disk rule while they are live. A run the server
 * accepted but whose dir does not exist yet — killed during the
 * CLI's solid-count probe, before the pipeline creates the outdir
 * — is merged in from the retained-inputs index as interrupted:
 * the server never writes into a job dir, so it cannot conjure
 * the dir itself, but the retained inputs are the record that
 * the run existed and can be re-run.
 *
 * The list is scoped to THIS home: the retained-inputs index is
 * shared (OS temp dir) across homes, so a retained entry counts
 * only when its recorded home is this server's HOME. Job dirs
 * are under this home's jobs root by construction, so they need
 * no extra check. */
function retainedIsOurs(retained: RetainedInputs | undefined): boolean {
  return !!retained && retained.home === HOME;
}

/** Headline status for a readable job (v429jobstatus): the
 * stage derivation from job.json, so undo (restoring an
 * earlier job.json) moves it back and a finished PLAN run
 * never reads Complete. A failed/interrupted last run
 * headlines only while the disk stage has not reached a
 * terminal truth (complete / G-code unverified / failed
 * verification) — after that the disk stamps are the truth
 * and a stale run record must not stick. */
function headlineJobStatus(job: any, inMemory?: JobRun): {
  status: string; status_label: string;
  stage_status: string; stage_label: string;
} {
  const stage = deriveJobStatus(job);
  const terminal =
    stage.status === "complete" ||
    stage.status === "gcode_unverified" ||
    stage.status === "failed";
  if (!terminal && inMemory &&
      (inMemory.status === "failed" || inMemory.status === "interrupted")) {
    return {
      status: inMemory.status,
      status_label: inMemory.status === "failed"
        ? "Failed — last run failed"
        : "Interrupted" + (inMemory.cancelled ? " (cancelled)" : ""),
      stage_status: stage.status,
      stage_label: stage.label,
    };
  }
  return {
    status: stage.status,
    status_label: stage.label,
    stage_status: stage.status,
    stage_label: stage.label,
  };
}

/** Headline for a run with no readable job behind it: a
 * finished run that left no job object/file is interrupted,
 * never "complete". */
function runHeadline(run: JobRun): { status: string; status_label: string } {
  if (run.status === "complete") {
    return run.job
      ? headlineJobStatus(run.job, undefined)
      : { status: "interrupted", status_label: "Interrupted — no job file" };
  }
  return {
    status: run.status,
    status_label: RUN_STATUS_LABELS[run.status] ?? run.status,
  };
}

const RUN_STATUS_LABELS: Record<string, string> = {
  running: "Running…",
  failed: "Failed",
  interrupted: "Interrupted",
  invalid: "Invalid (job file unreadable)",
};

async function scanJobs(): Promise<any[]> {
  const names = (await readdirSafe(JOBS_ROOT)).sort().reverse();
  const out: any[] = [];
  const seen = new Set<string>();
  for (const name of names) {
    const dir = join(JOBS_ROOT, name);
    if (!(await isDirectory(dir))) continue;
    seen.add(name);
    const inMemory = runs.get(name);
    if (inMemory && inMemory.status === "running") {
      out.push({
        id: name,
        created: inMemory.startedAt,
        status: "running",
        status_label: RUN_STATUS_LABELS.running,
        summary: inMemory.job ? planSummaryFromJob(inMemory.job) : null,
      });
      continue;
    }
    const found = await readJobFile(dir);
    if (found && found.data) {
      const job = found.data;
      let summary: any;
      try {
        summary = planSummaryFromJob(job);
      } catch {
        // A corrupt z_zero (zZeroOf throws): list this job
        // invalid, like an unreadable job.json below — one
        // hand-corrupted job must not fail the whole list,
        // and must never list as the "top" frame nobody chose.
        out.push({
          id: name,
          created: job.created_at ?? (await dirMtime(dir)),
          status: "invalid",
          status_label: RUN_STATUS_LABELS.invalid,
          error: "job_invalid",
          summary: null,
        });
        continue;
      }
      out.push({
        id: name,
        created:
          job.created_at ??
          (await dirMtime(dir)),
        ...headlineJobStatus(job, inMemory),
        cancelled: inMemory?.cancelled ?? false,
        job_version: job.job_version ?? 2,
        summary,
      });
    } else if (found && found.data === null) {
      out.push({
        id: name,
        created: await dirMtime(dir),
        status: "invalid",
        status_label: RUN_STATUS_LABELS.invalid,
        error: "job_invalid",
        summary: null,
      });
    } else {
      out.push({
        id: name,
        created: await dirMtime(dir),
        ...(inMemory
          ? runHeadline(inMemory)
          : {
              status: "interrupted",
              status_label: RUN_STATUS_LABELS.interrupted,
            }),
        cancelled: inMemory?.cancelled ?? false,
        can_rerun_from_inputs: retainedIsOurs(retainedIndex[name]),
        summary: null,
      });
    }
  }
  // Retained runs with no dir on disk (killed before the CLI
  // created the outdir): interrupted, re-runnable from inputs —
  // but only this home's own; another home's retained runs never
  // appear in this list.
  for (const [id, retained] of Object.entries(retainedIndex)) {
    if (seen.has(id) || runs.has(id)) continue;
    if (!retainedIsOurs(retained)) continue;
    if (!existsSync(retained.stepPath)) continue;
    out.push({
      id,
      created: retained.startedAt ?? new Date(0).toISOString(),
      status: "interrupted",
      status_label: RUN_STATUS_LABELS.interrupted,
      cancelled: false,
      can_rerun_from_inputs: true,
      summary: null,
    });
  }
  // In-memory runs with no dir on disk yet: with V2.2's atomic
  // job-dir write (temp sibling + rename), the final dir appears
  // only when the run finishes, so a running job has no dir for
  // its whole lifetime — the disk scan alone would hide every
  // in-flight run from the list. (Also covers runs whose dir the
  // CLI removed, e.g. --mode check or a failed run.)
  for (const run of runs.values()) {
    if (seen.has(run.id)) continue;
    // A finished run with no dir (e.g. --mode check): the
    // job it produced still lists at its stage status, not
    // the run's "complete".
    const headline = runHeadline(run);
    out.push({
      id: run.id,
      created: run.startedAt,
      ...headline,
      cancelled: run.cancelled,
      can_rerun_from_inputs: retainedIsOurs(retainedIndex[run.id]),
      summary: run.job ? planSummaryFromJob(run.job) : null,
    });
  }
  out.sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  return out;
}

async function dirMtime(dir: string): Promise<string> {
  const { stat } = await import("node:fs/promises");
  try {
    return (await stat(dir)).mtime.toISOString();
  } catch {
    return new Date(0).toISOString();
  }
}

function log(message: string): void {
  console.log(`[${new Date().toISOString()}] ${message}`);
}

/** Agent activity for the dock panel (V5.3a shell, V5.3b
 * sync): GET /api/agent/activity. Read-only over job-dir truth
 * — for each job dir under this home's jobs root (newest first,
 * the scanJobs order), the activity_log summary, per-session
 * rollups, and the normalized recent entries (cap
 * RECENT_ACTIVITY_CAP, chronological, recent_truncated named
 * when capped; hostile fields sanitized in activity_log.ts,
 * argument keys + human values, never raw arguments) from
 * <jobDir>/activity.jsonl. Jobs with no activity are omitted
 * (the panel's empty state is the honest answer, not a list of
 * quiet jobs); corrupt log lines surface by name in the summary
 * (activity_log_corrupt) with corrupt_line_numbers (cap 20),
 * never a crash. A job deleted mid-scan simply omits. This
 * handler writes nothing: no job files, no state file. Capped
 * at the 20 most recent jobs with activity, with the total
 * named so truncation is never silent. */
async function handleAgentActivity(): Promise<Response> {
  const names = (await readdirSafe(JOBS_ROOT)).sort().reverse();
  const jobs: any[] = [];
  let withActivity = 0;
  for (const name of names) {
    const dir = join(JOBS_ROOT, name);
    if (!(await isDirectory(dir))) continue;
    const activity = activitySummary(dir);
    if (!activity) continue;
    withActivity++;
    if (jobs.length >= 20) continue;
    const { entries, corruptLines } = readActivityLog(dir);
    const sessions = new Map<string, any>();
    for (const raw of entries) {
      const entry = normalizeActivityEntry(raw);
      const s = sessions.get(entry.session_id) ?? {
        session_id: entry.session_id,
        client: entry.client,
        entries: 0,
        last_tool: null,
        last_outcome: null,
        last_ts: null,
      };
      s.entries++;
      s.last_tool = entry.tool;
      s.last_outcome = entry.outcome;
      s.last_ts = entry.ts;
      sessions.set(entry.session_id, s);
    }
    jobs.push({
      id: name,
      activity,
      sessions: [...sessions.values()],
      recent: entries.slice(-RECENT_ACTIVITY_CAP).map(normalizeActivityEntry),
      recent_truncated: entries.length > RECENT_ACTIVITY_CAP,
      corrupt_line_numbers: corruptLines.slice(0, 20),
    });
  }
  return jsonResponse({
    ok: true,
    jobs,
    jobs_with_activity: withActivity,
    truncated: withActivity > jobs.length,
    // V5.11b: confirm-tier calls blocked on panel approval
    // (never-tier never offered) and undoable agent actions.
    // Request fields are length-capped: a forged request file
    // cannot bloat the panel; the panel renders textContent.
    pending_approvals: listPendingApprovals().map((a) => ({
      id: a.id,
      tool: a.tool.slice(0, 128),
      tier: a.tier,
      session_id: a.session_id.slice(0, 128),
      client: {
        name: a.client.name.slice(0, 128),
        version: a.client.version.slice(0, 64),
      },
      job_dir: a.job_dir?.slice(0, 512) ?? null,
      // Human card fields (v429approvalcards): job name +
      // argument values; the panel never renders the raw
      // session UUID / full path in its primary view.
      job_name: a.job_dir
        ? a.job_dir.split(/[\\/]/).filter(Boolean).pop() ?? null
        : null,
      argument_keys: a.argument_keys,
      argument_values: a.argument_values,
      summary: a.summary?.slice(0, 512) ?? null,
      binding: a.binding,
      requested_at: a.requested_at,
      expires_at: a.expires_at,
    })),
    // Finished confirm-tier outcomes (v429paneloutcome),
    // newest first: the panel banner shows the latest until
    // dismissed or replaced. Fields already sanitized/capped
    // in confirm_undo.ts; human values only.
    outcomes: listApprovalOutcomes(5),
    undoable: listUndoable().slice(0, 20).map((u) => ({
      id: u.id,
      tool: u.tool.slice(0, 128),
      job_dir: u.job_dir.slice(0, 512),
      job_name: u.job_dir.split(/[\\/]/).filter(Boolean).pop() ?? null,
      session_id: u.session_id.slice(0, 128),
      created_at: u.created_at,
    })),
  });
}

const AGENT_ERROR_STATUS: Record<string, number> = {
  approval_not_found: 404,
  approval_binding_mismatch: 403,
  approval_tool_never_allowed: 403,
  approval_already_decided: 409,
  approval_expired: 410,
  undo_not_found: 404,
  undo_already_undone: 409,
  undo_intervening_edit: 409,
  page_command_not_found: 404,
  page_binding_mismatch: 403,
  page_command_already_answered: 409,
  page_state_invalid: 400,
  usage_error: 400,
};

function agentErrorResponse(e: unknown): Response {
  if (e instanceof CamwiseError) {
    return errorResponse(
      e.errorName, e.message, AGENT_ERROR_STATUS[e.errorName] ?? 400,
    );
  }
  throw e;
}

/** Panel decision on a blocked confirm-tier call (V5.11b):
 * POST /api/agent/approvals/:id {decision, binding}. The
 * binding must match the pending request exactly — a decision
 * for a different action/session refuses by name and the call
 * stays blocked. */
async function handleAgentApproval(id: string, req: Request): Promise<Response> {
  const body = await req.json().catch(() => null) as
    { decision?: unknown; binding?: unknown } | null;
  try {
    const record = decideApproval(id, body?.decision, body?.binding);
    return jsonResponse({ ok: true, approval: record });
  } catch (e) {
    return agentErrorResponse(e);
  }
}

/** Panel undo of an agent action (V5.11b):
 * POST /api/agent/undo/:id. Restores the job dir byte-equal
 * to pre-action state (activity.jsonl excepted; the undo is
 * logged there). Intervening manual edits refuse by name. */
async function handleAgentUndo(id: string): Promise<Response> {
  try {
    const manifest = performUndo(id);
    if (manifest.existed && existsSync(join(manifest.job_dir, "job.json"))) {
      await appendActivityEntry(manifest.job_dir, {
        sessionId: "panel",
        client: { name: "agent-panel", version: "" },
        tool: "undo",
        tier: "confirm",
        error: null,
        durationMs: 0,
        arguments: { undo_id: manifest.id, tool: manifest.tool },
        undoId: manifest.id,
      }).catch((e) => console.error(`activity_log_unwritable: undo ${id}: ${e}`));
    }
    return jsonResponse({
      ok: true,
      undo: {
        id: manifest.id,
        tool: manifest.tool,
        job_dir: manifest.job_dir,
        undone_at: manifest.undone_at,
      },
    });
  } catch (e) {
    return agentErrorResponse(e);
  }
}


// ---------------------------------------------------------------- page tools

/** Pending bound page commands for the page poll (V5.6):
 * GET /api/agent/page/commands. Expired/malformed/answered
 * commands are never offered (page_tools.ts). The page
 * executes each command against stable anchors/data-role
 * controls and answers below; argument values ride as data,
 * rendered/assigned textContent/.value only. */
function handlePageCommands(): Response {
  return jsonResponse({
    ok: true,
    commands: listPendingPageCommands().map((c) => ({
      id: c.id,
      tool: c.tool,
      session_id: c.session_id.slice(0, 128),
      client: {
        name: c.client.name.slice(0, 128),
        version: c.client.version.slice(0, 64),
      },
      arguments: c.arguments,
      binding: c.binding,
      requested_at: c.requested_at,
      expires_at: c.expires_at,
    })),
  });
}

/** Page answer to a bound command (V5.6): POST
 * /api/agent/page/commands/:id/result {binding, ok, error,
 * message, state}. Binding must match exactly — an answer
 * for a different command/session refuses by name. */
async function handlePageCommandResult(
  id: string, req: Request,
): Promise<Response> {
  const body = await req.json().catch(() => null) as
    { binding?: unknown; ok?: unknown; error?: unknown;
      message?: unknown; state?: unknown } | null;
  try {
    const record = answerPageCommand(id, {
      binding: body?.binding, ok: body?.ok, error: body?.error,
      message: body?.message, state: body?.state,
    });
    return jsonResponse({ ok: true, command: record });
  } catch (e) {
    return agentErrorResponse(e);
  }
}

/** Page state heartbeat (V5.6): POST /api/agent/page/state
 * {state}. Sanitized server-side (known tabs/fields only)
 * before it lands as the facts pageState serves; an unknown
 * tab refuses page_state_invalid. GET returns the fresh
 * state or page_unavailable by name. */
async function handlePageState(req: Request): Promise<Response> {
  if (req.method === "GET") {
    const fresh = readPageState();
    if (!fresh) {
      return errorResponse(
        "page_unavailable",
        "no fresh page heartbeat — the CAMwise page is not open (or is hidden)",
        404,
      );
    }
    return jsonResponse({ ok: true, ...fresh });
  }
  const body = await req.json().catch(() => null) as
    { state?: unknown } | null;
  try {
    const state = recordPageState(body?.state);
    return jsonResponse({ ok: true, state });
  } catch (e) {
    return agentErrorResponse(e);
  }
}

// ---------------------------------------------------------------- anchors/threads

const THREAD_ERROR_STATUS: Record<string, number> = {
  anchor_unknown: 404,
  thread_not_found: 404,
  job_not_found: 404,
  job_invalid: 400,
  thread_body_required: 400,
  thread_already_resolved: 409,
  thread_not_resolved: 409,
  highlight_not_found: 404,
  highlight_intent_unknown: 400,
  highlight_not_active: 409,
  design_source_unknown: 404,
  step_file_not_found: 404,
};

function threadErrorResponse(e: unknown): Response {
  if (e instanceof CamwiseError) {
    return errorResponse(
      e.errorName, e.message, THREAD_ERROR_STATUS[e.errorName] ?? 400,
    );
  }
  throw e;
}

/** Anchors for a job (V5.4a): GET /api/jobs/:id/anchors.
 * Read-only; ids are <data-role>/<feature identity>, derived
 * from job.json + the panel control registry per request, so
 * the list always names the job as it currently stands. */
async function handleAnchors(id: string): Promise<Response> {
  const dir = jobDirFor(id);
  if (!dir) return errorResponse("job_not_found", `no such job: ${id}`, 404);
  try {
    return jsonResponse({ ok: true, anchors: readJobAnchors(dir) });
  } catch (e) {
    return threadErrorResponse(e);
  }
}

/** Threads for a job (V5.4a): GET /api/jobs/:id/threads.
 * Read-only; each thread carries anchor_status anchored|
 * orphaned (anchor_orphaned by name, snapshot unmoved) and
 * corrupt threads.json lines surface as threads_corrupt with
 * line numbers (cap 20), never a crash. */
async function handleThreads(id: string): Promise<Response> {
  const dir = jobDirFor(id);
  if (!dir) return errorResponse("job_not_found", `no such job: ${id}`, 404);
  try {
    const { threads, corruptLines } = readThreads(dir);
    return jsonResponse({
      ok: true,
      threads,
      corrupt_lines: corruptLines.length,
      ...(corruptLines.length > 0
        ? {
            error: "threads_corrupt",
            corrupt_line_numbers: corruptLines.slice(0, 20),
          }
        : {}),
    });
  } catch (e) {
    return threadErrorResponse(e);
  }
}

/** Create a thread (V5.4a): POST /api/jobs/:id/threads
 * {anchor_id, author, body}. Unknown anchor refuses
 * anchor_unknown naming the id; the only job file written is
 * threads.json (append-only). */
async function handleCreateThread(id: string, req: Request): Promise<Response> {
  const dir = jobDirFor(id);
  if (!dir) return errorResponse("job_not_found", `no such job: ${id}`, 404);
  const body = await req.json().catch(() => null) as
    { anchor_id?: unknown; author?: unknown; body?: unknown } | null;
  if (!body) return errorResponse("invalid_json", "POST body must be valid JSON");
  try {
    const thread = await createThread(dir, {
      anchorId: body.anchor_id, author: body.author, body: body.body,
    });
    return jsonResponse({ ok: true, thread }, 201);
  } catch (e) {
    return threadErrorResponse(e);
  }
}

/** Reply / resolve / reopen (V5.4a): POST
 * /api/jobs/:id/threads/:threadId/messages|resolve|reopen.
 * State contradictions refuse by name (409). */
async function handleThreadAction(
  id: string, threadId: string, action: string, req: Request,
): Promise<Response> {
  const dir = jobDirFor(id);
  if (!dir) return errorResponse("job_not_found", `no such job: ${id}`, 404);
  const body = await req.json().catch(() => ({})) as
    { author?: unknown; body?: unknown } | null;
  try {
    if (action === "messages") {
      const thread = await appendThreadMessage(dir, threadId, {
        author: body?.author, body: body?.body,
      });
      return jsonResponse({ ok: true, thread }, 201);
    }
    const thread = await setThreadResolved(
      dir, threadId, action === "resolve", { author: body?.author },
    );
    return jsonResponse({ ok: true, thread });
  } catch (e) {
    return threadErrorResponse(e);
  }
}

/** Highlights for a job (V5.5): GET /api/jobs/:id/highlights.
 * Read-only; all statuses (panel renders active), each with
 * anchor_status anchored|orphaned (anchor_orphaned by name,
 * snapshot unmoved), supersede named both ways, corrupt
 * highlights.json lines as highlights_corrupt + numbers. */
async function handleHighlights(id: string): Promise<Response> {
  const dir = jobDirFor(id);
  if (!dir) return errorResponse("job_not_found", `no such job: ${id}`, 404);
  try {
    const { highlights, corruptLines } = readHighlights(dir);
    return jsonResponse({
      ok: true,
      highlights,
      corrupt_lines: corruptLines.length,
      ...(corruptLines.length > 0
        ? {
            error: "highlights_corrupt",
            corrupt_line_numbers: corruptLines.slice(0, 20),
          }
        : {}),
    });
  } catch (e) {
    return threadErrorResponse(e);
  }
}

/** Emit a highlight intent (V5.5): POST /api/jobs/:id/highlights
 * {anchor_id, intent, message, author}. Supersedes the
 * anchor's active highlight (named in the response);
 * anchor_unknown / highlight_intent_unknown refuse by name;
 * the only job file written is highlights.json. */
async function handleCreateHighlight(id: string, req: Request): Promise<Response> {
  const dir = jobDirFor(id);
  if (!dir) return errorResponse("job_not_found", `no such job: ${id}`, 404);
  const body = await req.json().catch(() => null) as
    { anchor_id?: unknown; intent?: unknown; message?: unknown;
      author?: unknown } | null;
  if (!body) return errorResponse("invalid_json", "POST body must be valid JSON");
  try {
    const highlight = await createHighlight(dir, {
      anchorId: body.anchor_id, intent: body.intent,
      message: body.message, author: body.author,
    });
    return jsonResponse({ ok: true, highlight }, 201);
  } catch (e) {
    return threadErrorResponse(e);
  }
}

/** Dismiss a highlight (V5.5): POST
 * /api/jobs/:id/highlights/:highlightId/dismiss {author}.
 * Non-active refuses highlight_not_active (409). */
async function handleDismissHighlight(
  id: string, highlightId: string, req: Request,
): Promise<Response> {
  const dir = jobDirFor(id);
  if (!dir) return errorResponse("job_not_found", `no such job: ${id}`, 404);
  const body = await req.json().catch(() => ({})) as
    { author?: unknown } | null;
  try {
    const highlight = await dismissHighlight(
      dir, highlightId, { author: body?.author });
    return jsonResponse({ ok: true, highlight });
  } catch (e) {
    return threadErrorResponse(e);
  }
}

/** Load a design source (V5.8a): POST /api/design/load
 * {source}. A .brep.ts program verifies through the V5.2
 * loop, a STEP imports through the kernel; parts list under
 * stable part/<name> anchors with mesh for the 3D view.
 * Unknown/corrupt refuse by name; read-only, no job touched. */
async function handleDesignLoad(req: Request): Promise<Response> {
  const body = await req.json().catch(() => null) as
    { source?: unknown } | null;
  if (!body) return errorResponse("invalid_json", "POST body must be valid JSON");
  try {
    const design = await loadDesign(body.source);
    return jsonResponse({ ok: true, design });
  } catch (e) {
    return threadErrorResponse(e);
  }
}

/** Design selection fact (V5.8a): GET /api/design/selection
 * reads it, POST {source, anchor_id, author} validates the
 * anchor against a fresh load and stores it under the
 * agent-state root — never in a job dir. */
async function handleDesignSelection(req: Request): Promise<Response> {
  if (req.method === "GET") {
    const read = readDesignSelection();
    return jsonResponse({
      ok: true,
      selection: read.selection,
      ...(read.selection_error
        ? { selection_error: read.selection_error } : {}),
    });
  }
  const body = await req.json().catch(() => null) as
    { source?: unknown; anchor_id?: unknown; author?: unknown } | null;
  if (!body) return errorResponse("invalid_json", "POST body must be valid JSON");
  try {
    const selection = await selectDesignPart(
      body.source, body.anchor_id, body.author);
    return jsonResponse({ ok: true, selection });
  } catch (e) {
    return threadErrorResponse(e);
  }
}

/** Agent design edit (V5.8b): POST /api/design/edit
 * {source, program, author?, material?}. Verify-then-commit:
 * brep valid (V5.2) + cuttable (classify) or a named refusal
 * with the last-good program + STEP byte-identical. */
async function handleDesignEdit(req: Request): Promise<Response> {
  const body = await req.json().catch(() => null) as
    { source?: unknown; program?: unknown; author?: unknown;
      material?: unknown } | null;
  if (!body) return errorResponse("invalid_json", "POST body must be valid JSON");
  try {
    const designEdit = await editDesignProgram(body.source, body.program, {
      author: body.author ?? "Brandon",
      material: typeof body.material === "string" ? body.material : null,
    });
    return jsonResponse({ ok: true, design_edit: designEdit });
  } catch (e) {
    return threadErrorResponse(e);
  }
}

/** Design -> Job Prep handoff (V5.9): POST
 * /api/design/handoff {source, out?, author?, material?}
 * sends a verified design to Job Prep (verify + export +
 * plan + provenance record; corrupt/unverified refuse by
 * name, no partial job). GET /api/design/handoff?jobDir=
 * names a job's revision state (current /
 * design_newer_revision_available / ...). */
async function handleDesignHandoff(req: Request): Promise<Response> {
  if (req.method === "GET") {
    const jobDir = new URL(req.url).searchParams.get("jobDir");
    try {
      const status = designHandoffStatus(jobDir);
      return jsonResponse({ ok: true, design_handoff_status: status });
    } catch (e) {
      return threadErrorResponse(e);
    }
  }
  const body = await req.json().catch(() => null) as
    { source?: unknown; out?: unknown; author?: unknown;
      material?: unknown } | null;
  if (!body) return errorResponse("invalid_json", "POST body must be valid JSON");
  try {
    const designHandoff = await sendDesignToJobPrep(body.source, {
      out: typeof body.out === "string" ? body.out : null,
      author: body.author ?? "Brandon",
      material: typeof body.material === "string" ? body.material : null,
      home: resolveHome(),
    });
    return jsonResponse({ ok: true, design_handoff: designHandoff });
  } catch (e) {
    return threadErrorResponse(e);
  }
}

// ---------------------------------------------------------------- HTTP helpers

function jsonResponse(body: any, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function errorResponse(
  name: string,
  message: string,
  status = 400,
): Response {
  return jsonResponse({ ok: false, error: name, message }, status);
}

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_.\-]*$/;
const SAFE_FILE = /^[A-Za-z0-9][A-Za-z0-9_.\-]*$/;

function jobDirFor(id: string): string | null {
  if (!SAFE_ID.test(id) || id === "." || id === "..") return null;
  const dir = resolve(JOBS_ROOT, id);
  if (dir !== JOBS_ROOT && !dir.startsWith(JOBS_ROOT + sep)) return null;
  return dir;
}

// ---------------------------------------------------------------- libraries

const LIBRARIES: Record<
  string,
  { filename: string; key: string; cli: string[] | null }
> = {
  // key = the envelope key the CLI returns ({"ok": true, "tools": {...}}).
  // cli = the CLI validate command; null for preferences (no CLI
  // subcommand — validated via the CLI's validator module instead).
  tools: { filename: "tools.json", key: "tools", cli: ["tools", "validate"] },
  clamps: { filename: "clamps.json", key: "clamps", cli: ["clamps", "validate"] },
  machine: { filename: "machine.json", key: "machine", cli: ["machine", "validate"] },
  preferences: { filename: "preferences.json", key: "preferences", cli: null },
};

async function libraryGet(kind: string): Promise<Response> {
  const lib = LIBRARIES[kind];
  if (kind === "preferences") {
    const { body } = await runCommand(["preferences", "show", "--json"]);
    if (!body.ok)
      return errorResponse(
        body.error ?? "config_error",
        body.message ?? "preferences could not be read",
        httpStatusForCliError(body.error ?? "config_error"),
      );
    return jsonResponse(body);
  }
  const listCmd =
    kind === "machine" ? ["machine", "show"] : [kind, "list"];
  const { body } = await runCommand([...listCmd, "--json"]);
  if (!body.ok)
    return errorResponse(
      body.error ?? "config_error",
      body.message ?? `${kind} could not be read`,
      httpStatusForCliError(body.error ?? "config_error"),
    );
  return jsonResponse(body);
}

/** Normalize a PUT body into the canonical file shape for the
 * library. Tools/clamps accept a bare list, a {version, tools}
 * object, or the CLI envelope {tools: {...}}; machine and
 * preferences accept the object itself (or the CLI envelope). */
function normalizeLibraryBody(kind: string, body: any): any {
  const lib = LIBRARIES[kind];
  let inner = body;
  if (inner && typeof inner === "object" && lib.key in inner &&
      (kind === "machine" || kind === "preferences" ||
       (inner[lib.key] && typeof inner[lib.key] === "object"))) {
    // CLI envelope, e.g. {"tools": {"version": 1, "tools": [...]}}.
    // A bare list for tools/clamps has no such key, so it is not
    // unwrapped here.
    if (kind === "tools" || kind === "clamps") {
      if (inner[lib.key] && typeof inner[lib.key] === "object" &&
          !Array.isArray(inner[lib.key]))
        inner = inner[lib.key];
    } else {
      inner = inner[lib.key];
    }
  }
  if (kind === "tools" || kind === "clamps") {
    const entries = entryList(kind, inner);
    return { version: 0, [lib.key]: entries }; // version set by caller
  }
  if (!inner || typeof inner !== "object" || Array.isArray(inner))
    throw new Error(`${kind} body must be a JSON object`);
  return inner;
}

function entryList(kind: string, inner: any): any[] {
  const key = LIBRARIES[kind].key;
  if (Array.isArray(inner)) return inner;
  if (inner && typeof inner === "object") {
    const list = inner[key];
    if (Array.isArray(list)) return list;
    if (list && typeof list === "object") {
      // Keyed form: {"EM6.35": {...}} — id defaults to the key.
      return Object.entries(list).map(([id, entry]: [string, any]) => ({
        ...(entry as any),
        id: (entry as any)?.id ?? id,
      }));
    }
  }
  throw new Error(`${kind} body must be a list of entries or an object with a '${key}' list`);
}

async function libraryPut(kind: string, req: Request): Promise<Response> {
  const lib = LIBRARIES[kind];
  let body: any;
  try {
    body = await req.json();
  } catch {
    return errorResponse("invalid_json", "PUT body must be valid JSON");
  }
  let candidate: any;
  try {
    candidate = normalizeLibraryBody(kind, body);
  } catch (e: any) {
    return errorResponse("invalid_json", e.message ?? String(e));
  }

  // Current version: the bump is always current + 1, whatever the
  // client submitted (the file's version names the library version
  // a job snapshot records — the server, not the client, owns it).
  // Preferences has no version key in its model, so no bump there.
  const currentPath = join(HOME, lib.filename);
  let currentVersion = 1;
  if (existsSync(currentPath)) {
    try {
      const current = await Bun.file(currentPath).json();
      if (current && typeof current.version === "number")
        currentVersion = current.version;
    } catch {
      return errorResponse(
        "config_error",
        `${lib.filename} on disk is not valid JSON — refusing to overwrite it; fix or remove it by hand`,
      );
    }
  } else {
    return errorResponse(
      "home_not_initialized",
      `${lib.filename} not found in ${HOME} — run 'camwise init' to create it from the shipped examples`,
    );
  }
  if (kind !== "preferences") candidate.version = currentVersion + 1;

  // Validate-then-save: copy the whole home into a temp home,
  // write the candidate there, and run the CLI's own validation
  // against the temp home (MLDXF_HOME pointed at it). The real
  // file is touched only after the CLI accepts the candidate.
  const { mkdtemp, cp, rm, rename, writeFile } = await import("node:fs/promises");
  const tmp = await mkdtemp(join(tmpdir(), "mldxf-validate-"));
  try {
    for (const name of ["machine.json", "tools.json", "clamps.json", "preferences.json"]) {
      const src = join(HOME, name);
      if (existsSync(src)) await cp(src, join(tmp, name));
    }
    await writeFile(
      join(tmp, lib.filename),
      JSON.stringify(candidate, null, 2) + "\n",
      "utf-8",
    );
    let result: { code: number; body: any };
    if (lib.cli) {
      result = await runCommand([...lib.cli, "--json"], { home: tmp });
    } else {
      result = await runCommand(["preferences", "validate", "--json"], { home: tmp });
    }
    if (!result.body?.ok) {
      // Refused: the CLI's named error, file on disk unchanged.
      return errorResponse(
        result.body?.error ?? "config_error",
        result.body?.message ?? `${kind} validation failed`,
        httpStatusForCliError(result.body?.error ?? "config_error"),
      );
    }
    // Accepted: move into place atomically (temp sibling + rename).
    const staging = join(HOME, `.${lib.filename}.tmp-${process.pid}`);
    await writeFile(staging, JSON.stringify(candidate, null, 2) + "\n", "utf-8");
    await rename(staging, currentPath);
    log(`${kind} saved: version ${candidate.version ?? "(no version field)"} (was ${currentVersion})`);
    // V3.8: a chosen native post in Preferences also sets the
    // machine profile's post processor — see mirrorPostToMachine.
    if (kind === "preferences") {
      await mirrorPostToMachine(candidate);
    }
    return jsonResponse({ ok: true, [lib.key]: candidate });
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

/** V3.8 — mirror a chosen native post from Preferences into the
 * machine profile (machine.json), where the selection lives: the
 * CLI's post resolution honors machine.json (`camwise gcode`
 * without --post), and the machine tab edits the same field, so
 * the two UIs agree. Only a value naming a known native post
 * mirrors; anything else (a legacy VCarve post name, the old
 * CHANGE_ME sentinel, blank) leaves machine.json untouched.
 * Best-effort by design: a machine file that cannot be read or
 * validated keeps its old value, and the preferences save still
 * stands — the mirror is a convenience, never a reason to refuse
 * the operator's save. The mirrored file is validated with the
 * CLI's own `camwise machine validate` in a temp home before it is
 * moved into place (the libraryPut validate-then-save pattern),
 * and its version is bumped like any machine save. */
async function mirrorPostToMachine(prefs: any): Promise<void> {
  const pp = prefs?.vcarve?.post_processor;
  if (typeof pp !== "string") return;
  const known = new Set(listPosts().map((p) => p.id));
  if (!known.has(pp)) return;
  const machinePath = join(HOME, "machine.json");
  let machine: any;
  try {
    machine = await Bun.file(machinePath).json();
  } catch {
    log(`post mirror skipped: machine.json could not be read`);
    return;
  }
  if (!machine || typeof machine !== "object" || Array.isArray(machine)) return;
  if (machine.post_processor === pp) return;
  const next = { ...machine, post_processor: pp };
  if (typeof next.version === "number") next.version = next.version + 1;
  const { mkdtemp, cp, rm, rename, writeFile } = await import("node:fs/promises");
  const tmp = await mkdtemp(join(tmpdir(), "mldxf-post-mirror-"));
  try {
    for (const name of ["machine.json", "tools.json", "clamps.json", "preferences.json"]) {
      const src = join(HOME, name);
      if (existsSync(src)) await cp(src, join(tmp, name));
    }
    await writeFile(
      join(tmp, "machine.json"),
      JSON.stringify(next, null, 2) + "\n",
      "utf-8",
    );
    const result = await runCommand(["machine", "validate", "--json"], { home: tmp });
    if (!result.body?.ok) {
      log(`post mirror skipped: machine.json with post ${pp} failed validation: ${result.body?.message ?? "unknown"}`);
      return;
    }
    const staging = join(HOME, `.machine.json.tmp-${process.pid}`);
    await writeFile(staging, JSON.stringify(next, null, 2) + "\n", "utf-8");
    await rename(staging, machinePath);
    log(`post mirror: machine.json post_processor set to ${pp} (version ${next.version ?? "?"})`);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- jobs

async function handleCreateJob(req: Request): Promise<Response> {
  const contentType = req.headers.get("content-type") ?? "";
  let stepPath: string | null = null;
  let uploaded = false;
  const options: PlanOptions = {};
  let stepStem = "job";

  if (contentType.includes("multipart/form-data")) {
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      return errorResponse("invalid_upload", "multipart body could not be read");
    }
    const file = form.get("step") ?? form.get("file");
    if (!file || typeof file === "string" || !("arrayBuffer" in file))
      return errorResponse("step_file_not_found", "multipart upload needs a STEP file in the 'step' field");
    // Keep the upload's ORIGINAL filename (and hence its stem):
    // the DXF name, the report title and manifest.txt's "# dxf:"
    // line all come from the STEP's stem, so renaming the upload
    // to <job-id>.step would make the API job's outputs differ
    // from a CLI run on the same file. The upload lives under
    // uploads/<job-id>/, so the id is in the path either way.
    const rawName = basename((file as File).name || "upload.step");
    stepStem = rawName.replace(/\.step$/i, "") || "job";
    const { id, dir } = await uniqueJobDir(jobIdFor(stepStem));
    const safeName = SAFE_FILE.test(rawName) ? rawName : `${id}-upload.step`;
    const { mkdir } = await import("node:fs/promises");
    const uploadDir = join(UPLOADS_DIR, id);
    await mkdir(uploadDir, { recursive: true });
    await Bun.write(join(uploadDir, safeName), file as File);
    stepPath = join(uploadDir, safeName);
    uploaded = true;
    const opt = (name: string) => {
      const v = form.get(name);
      return typeof v === "string" ? v : undefined;
    };
    if (opt("material")) options.material = opt("material");
    if (opt("plan")) options.plan = opt("plan");
    if (opt("mode")) options.mode = opt("mode");
    if (opt("only")) options.only = opt("only");
    if (opt("min_tool")) options.minTool = Number(opt("min_tool"));
    if (opt("auto") === "true" || opt("auto") === "1") options.auto = true;
    const run = startPlanRun(id, dir, stepPath, options, {
      stepPath,
      options,
    });
    return jsonResponse(
      { ok: true, job: { job_id: run.id, job_dir: run.dir, status: "running" } },
      202,
    );
  }

  // JSON body: pick a STEP already on disk (V2.7 also allows this).
  let body: any;
  try {
    body = await req.json();
  } catch {
    return errorResponse("invalid_json", "POST /api/jobs needs multipart STEP upload or a JSON body with step_path");
  }
  if (!body || typeof body.step_path !== "string" || !body.step_path)
    return errorResponse("step_file_not_found", "JSON body needs 'step_path' (absolute path to a STEP file)");
  stepPath = body.step_path;
  // stepPath is a non-empty string here by the guard above; this
  // makes the invariant visible to the typechecker (string | null
  // otherwise, and the uses below would not typecheck).
  if (!stepPath)
    return errorResponse("step_file_not_found", "no STEP file for this job");
  if (!existsSync(stepPath))
    return errorResponse("step_file_not_found", `STEP file not found: ${stepPath}`);
  stepStem = basename(stepPath).replace(/\.step$/i, "");
  if (typeof body.material === "string") options.material = body.material;
  if (typeof body.plan === "string") options.plan = body.plan;
  if (typeof body.mode === "string") options.mode = body.mode;
  if (typeof body.only === "string") options.only = body.only;
  if (typeof body.min_tool === "number") options.minTool = body.min_tool;
  if (body.auto === true) options.auto = true;
  const { id, dir } = await uniqueJobDir(jobIdFor(stepStem));
  // The CLI reads the STEP from its path; no upload to retain, but
  // the on-disk path is the input, so an interrupted JSON-started
  // job is re-runnable from that same path.
  const run = startPlanRun(id, dir, stepPath, options, {
    stepPath,
    options,
  });
  void uploaded;
  return jsonResponse(
    { ok: true, job: { job_id: run.id, job_dir: run.dir, status: "running" } },
    202,
  );
}

async function handleGetJob(id: string): Promise<Response> {
  const dir = jobDirFor(id);
  if (!dir) return errorResponse("job_not_found", `no such job: ${id}`, 404);
  const run = runs.get(id);
  if (!existsSync(dir)) {
    // A run whose dir is gone (e.g. --mode check, or a failed run
    // the CLI cleaned up): answer from the in-memory record. A
    // retained run with no dir at all (killed before the CLI
    // created the outdir): interrupted, re-runnable from inputs.
    if (run) {
      const headline = runHeadline(run);
      return jsonResponse({
        ok: true,
        job: run.job ?? null,
        ...headline,
        cancelled: run.cancelled,
        error: run.error ?? null,
      });
    }
    if (retainedIndex[id])
      return jsonResponse({
        ok: true,
        job: null,
        status: "interrupted",
        status_label: RUN_STATUS_LABELS.interrupted,
        cancelled: false,
        can_rerun_from_inputs: true,
      });
    return errorResponse("job_not_found", `job dir not found: ${dir}`, 404);
  }
  const { body } = await runCommand(["job", dir, "--json"]);
  if (!body.ok)
    return errorResponse(
      body.error ?? "job_invalid",
      body.message ?? `job ${id} could not be read`,
      body.error === "job_not_found" ? 404 : 400,
    );
  const scanned = (await scanJobs()).find((j) => j.id === id);
  const headline = scanned
    ? {
        status: scanned.status,
        status_label: scanned.status_label,
        stage_status: scanned.stage_status,
        stage_label: scanned.stage_label,
      }
    : headlineJobStatus(body.job, run);
  return jsonResponse({
    ok: true,
    job: body.job,
    ...headline,
    cancelled: run?.cancelled ?? false,
    can_rerun_from_inputs:
      scanned?.status === "interrupted" && Boolean(retainedIndex[id]),
  });
}

async function handleRerun(id: string): Promise<Response> {
  const dir = jobDirFor(id);
  if (!dir) return errorResponse("job_not_found", `no such job: ${id}`, 404);
  const retained = retainedIndex[id];
  // No dir on disk but inputs retained (killed before the CLI
  // created the outdir): re-plan from the retained inputs into a
  // NEW job dir — there is nothing to `camwise rerun` from.
  if (!existsSync(dir)) {
    if (!retained)
      return errorResponse("job_not_found", `job dir not found: ${dir}`, 404);
    return await rerunFromInputs(id, retained);
  }
  const { body } = await runCommand(["rerun", dir, "--json"]);
  if (body.ok) return jsonResponse(body);
  // Faithful passthrough for the normal case (a non-job dir:
  // job_invalid; a job dir: the CLI replays the job in
  // place). The one exception is an interrupted job whose inputs
  // the server retained: there is no job.json to rerun from, so
  // re-running means re-planning from the retained inputs into a
  // NEW job dir (a new job id — the old dir is never written into
  // except by the CLI, and a fresh run gets a fresh id per scope
  // §8 Q9).
  const interrupted =
    (await scanJobs()).find((j) => j.id === id)?.status === "interrupted";
  if (
    interrupted && retained &&
    (body.error === "job_invalid" ||
      body.error === "rerun_not_implemented")
  ) {
    return await rerunFromInputs(id, retained);
  }
  return errorResponse(
    body.error ?? "rerun_failed",
    body.message ?? `rerun of ${id} failed`,
    httpStatusForCliError(body.error ?? "rerun_failed"),
  );
}

/** Workholding guides (V2.9): POST /api/jobs/:id/guides, 1:1 with
 * `camwise guides` — the server calls the CLI in-process and
 * returns its JSON, computing nothing about the job itself. A refusal
 * (placeholder T-track, no clamps) passes through with
 * the CLI's named error, so the UI shows it honestly instead of
 * an empty result. Synchronous: guides run in seconds, unlike a
 * plan run, so no background run is registered. */
async function handleGuides(id: string): Promise<Response> {
  const dir = jobDirFor(id);
  if (!dir) return errorResponse("job_not_found", `no such job: ${id}`, 404);
  if (!existsSync(dir))
    return errorResponse("job_not_found", `job dir not found: ${dir}`, 404);
  const { body } = await runCommand(["guides", dir, "--json"]);
  if (body.ok) return jsonResponse(body);
  return errorResponse(
    body.error ?? "guides_failed",
    body.message ?? `guides for ${id} failed`,
    httpStatusForCliError(body.error ?? "guides_failed"),
  );
}

/** Re-plan an interrupted job from its retained inputs into a NEW
 * job dir (new id). The old dir is never written into except by
 * the CLI, and a fresh run gets a fresh id per scope §8 Q9. *//** Toolpaths (V3.2): POST /api/jobs/:id/toolpaths, 1:1 with
 * `camwise toolpaths` — async like a plan run (startToolpathsRun
 * registers a JobRun; progress over the same SSE endpoint, outcome
 * over the same status endpoint), because the Kookabus job is
 * 57k moves and must not block the page. A dir without a readable
 * job.json is refused synchronously with job_invalid; a job with a
 * run already in progress is refused with job_already_running
 * (409) rather than starting a second generator on the same dir.
 * On completion GET /api/jobs/:id returns the full job with its
 * `toolpaths` section (docs-v3/job_model_v3.md §11). */
async function handleToolpaths(id: string): Promise<Response> {
  const dir = jobDirFor(id);
  if (!dir) return errorResponse("job_not_found", `no such job: ${id}`, 404);
  if (!existsSync(dir))
    return errorResponse("job_not_found", `job dir not found: ${dir}`, 404);
  const existing = runs.get(id);
  if (existing && existing.status === "running")
    return errorResponse(
      "job_already_running",
      `job ${id} already has a run in progress (status: running)`,
      409,
    );
  const found = await readJobFile(dir);
  if (!found || !found.data)
    return errorResponse(
      "job_invalid",
      `job ${id} could not be read`,
      400,
    );
  const run = startToolpathsRun(id, dir);
  return jsonResponse(
    { ok: true, job: { job_id: run.id, job_dir: run.dir, status: "running" } },
    202,
  );
}

/** Start a `camwise gcode` run in the background and register it
 * (V3.6): same machinery as a toolpaths run — the caller gets the
 * JobRun immediately (202), progress over the same SSE endpoint,
 * outcome over the same status endpoint. A Kookabus post
 * re-simulates 76k moves, so it is async like toolpaths, never
 * synchronous like guides. `post` is the requested post id, or
 * null for the CLI's default selection (job profile > machine.json
 * > masso-mm). */
function startGcodeRun(id: string, dir: string, post: string | null): JobRun {
  const run: JobRun = {
    id,
    dir,
    status: "running",
    cancelled: false,
    startedAt: new Date().toISOString(),
    progress: [],
    retained: null,
    abort: new AbortController(),
    sse: new Set(),
  };
  runs.set(id, run);
  const argv = ["gcode", dir, "--json"];
  if (post) argv.push("--post", post);
  log(`run ${id} started: camwise ${argv.join(" ")}`);
  run.done = runLibraryJob(run, argv, "gcode", "gcode_failed");
  return run;
}

/** G-code (V3.6): POST /api/jobs/:id/gcode, 1:1 with
 * `camwise gcode` — async like a toolpaths run (startGcodeRun
 * registers a JobRun; progress over the same SSE endpoint,
 * outcome over the same status endpoint). Optional JSON body
 * `{"post": "<post-id>"}` selects the post; an absent body, an
 * empty body, or a body without a string `post` takes the CLI's
 * default selection. A dir without a readable job.json is refused
 * synchronously with job_invalid, as is a v2/v3 job with no
 * toolpaths yet (G-code is posted from the toolpaths); a job
 * with a run already in progress is refused with
 * job_already_running (409). On completion GET /api/jobs/:id
 * returns the full job with its `gcode` section; an unverified
 * round-trip fails the run with `gcode_unverified` (the entry
 * is still recorded, verified: false — GET shows it). */
async function handleGcode(id: string, req: Request): Promise<Response> {
  const dir = jobDirFor(id);
  if (!dir) return errorResponse("job_not_found", `no such job: ${id}`, 404);
  if (!existsSync(dir))
    return errorResponse("job_not_found", `job dir not found: ${dir}`, 404);
  const existing = runs.get(id);
  if (existing && existing.status === "running")
    return errorResponse(
      "job_already_running",
      `job ${id} already has a run in progress (status: running)`,
      409,
    );
  const found = await readJobFile(dir);
  if (!found || !found.data)
    return errorResponse(
      "job_invalid",
      `job ${id} could not be read`,
      400,
    );
  if (!found.data.toolpaths)
    return errorResponse(
      "toolpaths_unavailable",
      `job ${id} has no toolpaths — G-code is posted from the ` +
        "toolpaths. Run `camwise toolpaths` first",
      400,
    );
  let post: string | null = null;
  try {
    const body = await req.json();
    if (body && typeof body.post === "string" && body.post) post = body.post;
  } catch {
    // No body, or an unparseable one: the default post selection.
  }
  const run = startGcodeRun(id, dir, post);
  return jsonResponse(
    { ok: true, job: { job_id: run.id, job_dir: run.dir, status: "running" } },
    202,
  );
}

/** Job-model validation (V3.2): GET /api/jobs/:id/validate, 1:1
 * with `camwise validate-job --json` — the server calls the CLI
 * in-process and returns the validator's JSON, computing nothing itself. */
async function handleValidate(id: string): Promise<Response> {
  const dir = jobDirFor(id);
  if (!dir) return errorResponse("job_not_found", `no such job: ${id}`, 404);
  if (!existsSync(dir))
    return errorResponse("job_not_found", `job dir not found: ${dir}`, 404);
  const { body } = await runCommand(["validate-job", dir, "--json"]);
  if (body.ok) return jsonResponse(body);
  return errorResponse(
    body.error ?? "job_invalid",
    body.message ?? `job ${id} failed validation`,
    httpStatusForCliError(body.error ?? "job_invalid"),
  );
}

/** Layer geometry (V3.3): GET /api/jobs/:id/geometry, 1:1 with
 * `camwise geometry --json` — the server calls the CLI in-process
 * and returns the extractor's JSON (one entry per job layer: DXF loops as
 * sampled points + the layer's Z depths), computing nothing
 * itself. The 3D view fetches this; the toolpaths themselves come
 * from GET /api/jobs/:id. A dir without job.json is refused with the CLI's
 * job_not_found (400); an unknown id is 404. */
async function handleGeometry(id: string): Promise<Response> {
  const dir = jobDirFor(id);
  if (!dir) return errorResponse("job_not_found", `no such job: ${id}`, 404);
  if (!existsSync(dir))
    return errorResponse("job_not_found", `job dir not found: ${dir}`, 404);
  const { body } = await runCommand(["geometry", dir, "--json"]);
  if (body.ok) return jsonResponse(body);
  return errorResponse(
    body.error ?? "geometry_failed",
    body.message ?? `job ${id} has no layer geometry`,
    httpStatusForCliError(body.error ?? "geometry_failed"),
  );
}

async function rerunFromInputs(
  id: string,
  retained: RetainedInputs,
): Promise<Response> {
  const stepStem = basename(retained.stepPath).replace(/\.step$/i, "");
  const { id: newId, dir: newDir } = await uniqueJobDir(jobIdFor(stepStem));
  const run = startPlanRun(newId, newDir, retained.stepPath, retained.options, {
    stepPath: retained.stepPath,
    options: retained.options,
  });
  return jsonResponse(
    {
      ok: true,
      rerun_from_inputs: true,
      rerun_of: id,
      job: { job_id: run.id, job_dir: run.dir, status: "running" },
    },
    202,
  );
}

async function handleCancel(id: string): Promise<Response> {
  const run = runs.get(id);
  if (!run || run.status !== "running")
    return errorResponse(
      "job_not_running",
      `job ${id} is not running (status: ${run?.status ?? "unknown"})`,
      409,
    );
  await cancelRun(run);
  return jsonResponse({
    ok: true,
    id,
    status: run.status,
    cancelled: run.cancelled,
  });
}

async function handleStatus(id: string): Promise<Response> {
  const run = runs.get(id);
  if (!run) {
    const scanned = (await scanJobs()).find((j) => j.id === id);
    if (!scanned)
      return errorResponse("job_not_found", `no such job: ${id}`, 404);
    return jsonResponse({
      ok: true,
      id,
      status: scanned.status,
      status_label: scanned.status_label ?? scanned.status,
      stage_status: scanned.stage_status ?? scanned.status,
      stage_label: scanned.stage_label ?? scanned.status_label ?? scanned.status,
      cancelled: scanned.cancelled ?? false,
      can_rerun_from_inputs: scanned.can_rerun_from_inputs ?? false,
      progress: [],
      job: null,
      error: scanned.error ? { error: scanned.error, message: "" } : null,
    });
  }
  return jsonResponse({
    ok: true,
    id: run.id,
    status: run.status,
    cancelled: run.cancelled,
    pid: null, // runs are in-process (V4.10 slice C) — no pid
    progress: run.progress,
    job: run.job ?? null,
    error: run.error ?? null,
  });
}

function handleEvents(id: string): Response {
  const run = runs.get(id);
  if (!run)
    return errorResponse("job_not_found", `no such job: ${id}`, 404);
  let send: (line: string) => void = () => {};
  const stream = new ReadableStream({
    start(controller) {
      const enc = new TextEncoder();
      // The run's current status first, so a client connecting
      // mid-run (or before the CLI's first progress line — the
      // solid-count probe takes ~15 s of silence) knows immediately
      // what it connected to; then the replayed progress lines,
      // then live lines.
      controller.enqueue(
        enc.encode(
          `event: status\ndata: ${JSON.stringify({ id: run.id, status: run.status })}\n\n`,
        ),
      );
      // Replay buffered progress, then stream new lines live.
      for (const line of run.progress)
        controller.enqueue(enc.encode(`data: ${line}\n\n`));
      send = (line: string) => {
        try {
          if (line === "\u0000DONE") {
            controller.enqueue(
              enc.encode(
                `event: done\ndata: ${JSON.stringify({ status: run.status })}\n\n`,
              ),
            );
            controller.close();
          } else if (line.startsWith(":")) {
            // SSE comment (heartbeat) — sent raw, not as a data line.
            controller.enqueue(enc.encode(`${line}\n\n`));
          } else {
            controller.enqueue(enc.encode(`data: ${line}\n\n`));
          }
        } catch {
          /* client gone */
        }
      };
      run.sse.add(send);
      if (run.status !== "running") {
        // Connected after the run finished: replay is done, so send
        // the done event now instead of leaving the stream open.
        send("\u0000DONE");
      }
    },
    cancel() {
      run.sse.delete(send);
    },
  });
  // Heartbeat keeps the stream alive past any idle timeout, and
  // lets the UI tell a live stream from a stalled one.
  const heartbeat = setInterval(() => {
    if (run.status !== "running") {
      clearInterval(heartbeat);
      return;
    }
    try {
      send(": ping");
    } catch {
      clearInterval(heartbeat);
    }
  }, 15000);
  void heartbeat;
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    },
  });
}

const DOWNLOAD_TYPES: Record<string, string> = {
  ".dxf": "application/dxf",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".json": "application/json",
  ".step": "application/octet-stream",
};

async function handleDownload(
  id: string, file: string, method: string,
): Promise<Response> {
  const dir = jobDirFor(id);
  if (!dir || !existsSync(dir))
    return errorResponse("job_not_found", `no such job: ${id}`, 404);
  // Multi-segment paths (e.g. gcode/<job>-<post>.nc): every
  // segment must be a safe file name, and no ".." anywhere — the
  // download endpoint is not a file browser.
  if (!file.split("/").every((seg) => SAFE_FILE.test(seg)) || file.includes(".."))
    return errorResponse("invalid_download", `not a downloadable file: ${file}`);
  if (file === "zip") {
    // HEAD answers the exact length from entry sizes alone —
    // the UI labels the download size on open and must never
    // trigger an archive build (v428scenariooom OOM). GET
    // streams the archive in chunks, O(chunk) memory.
    const entries = await zipJobEntries(dir);
    const headers = {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${id}.zip"`,
      "content-length": String(zipContentLength(entries)),
    };
    if (method === "HEAD") return new Response(null, { headers });
    return new Response(zipJobStream(entries), { headers });
  }
  // Serve exactly the job's outputs: the names in job.json's
  // `outputs`. A job without an outputs list is not downloadable
  // — the download endpoint is not a file browser.
  const found = await readJobFile(dir);
  let allowed: Set<string> | null = null;
  if (found?.data && Array.isArray(found.data.outputs)) {
    allowed = new Set(
      found.data.outputs.map((o: any) =>
        typeof o === "string" ? o : o?.file ?? o?.name,
      ).filter(Boolean),
    );
  }
  const path = join(dir, file);
  if (!existsSync(path) || (await isDirectory(path)))
    return errorResponse("invalid_download", `no such output in job ${id}: ${file}`, 404);
  if (!allowed)
    return errorResponse("invalid_download", `job ${id} has no outputs list`, 403);
  if (!allowed.has(file))
    return errorResponse("invalid_download", `${file} is not in job ${id}'s outputs`, 403);
  const ext = file.slice(file.lastIndexOf("."));
  const blob = Bun.file(path);
  const headers = {
    "content-type": DOWNLOAD_TYPES[ext] ?? "application/octet-stream",
    "content-disposition": `attachment; filename="${file}"`,
    "content-length": String(blob.size),
  };
  if (method === "HEAD") return new Response(null, { headers });
  return new Response(blob, { headers });
}

// ---------------------------------------------------------------- static UI

const STATIC_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".txt": "text/plain; charset=utf-8",
};

/** Serve a file from server/public/ (V2.6). GET / serves
 * public/index.html; GET /public/* serves the file under it. The
 * resolved path must stay inside PUBLIC_DIR — no traversal. The
 * UI is plain HTML + TypeScript + one CSS file, no build step, no
 * external resources (localhost, offline-safe). The .ts sources
 * are transpiled to JS on request (V4.10 slice D) so the browser
 * keeps loading the same /public/*.js URLs as before — the
 * transpiler strips the type-only imports, so the served script
 * is the same IIFE the .js files used to carry. */
const UI_TRANSPILER = new Bun.Transpiler({ loader: "ts" });
const UI_TRANSPILE_CACHE = new Map<string, { mtimeMs: number; code: string }>();

async function serveStatic(pathname: string): Promise<Response | null> {
  const rel =
    pathname === "/" ? "index.html" : pathname.replace(/^\/public\//, "");
  if (rel.includes("..")) return null;
  const path = resolve(PUBLIC_DIR, rel);
  if (path !== PUBLIC_DIR && !path.startsWith(PUBLIC_DIR + sep)) return null;
  if (!existsSync(path)) {
    // A /public/*.js URL whose .js file is gone is served from its
    // .ts source, transpiled on request (cached by mtime).
    if (!rel.endsWith(".js")) return null;
    const tsPath = path.slice(0, -".js".length) + ".ts";
    if (!existsSync(tsPath)) return null;
    const mtimeMs = statSync(tsPath).mtimeMs;
    const cached = UI_TRANSPILE_CACHE.get(tsPath);
    const code = cached && cached.mtimeMs === mtimeMs
      ? cached.code
      : UI_TRANSPILER.transformSync(await Bun.file(tsPath).text());
    if (!cached || cached.mtimeMs !== mtimeMs) {
      UI_TRANSPILE_CACHE.set(tsPath, { mtimeMs, code });
    }
    return new Response(code, {
      headers: { "content-type": "text/javascript; charset=utf-8" },
    });
  }
  const ext = path.slice(path.lastIndexOf("."));
  const type = STATIC_TYPES[ext] ?? "application/octet-stream";
  return new Response(await Bun.file(path).arrayBuffer(), {
    headers: { "content-type": type },
  });
}

// ---------------------------------------------------------------- routing

async function handleRequest(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const parts = url.pathname.split("/").filter(Boolean);
  try {
    if (req.method === "GET" &&
        (url.pathname === "/" || url.pathname.startsWith("/public/"))) {
      const file = await serveStatic(url.pathname);
      if (file) return file;
      return errorResponse(
        "not_found",
        `no such file: ${req.method} ${url.pathname}`,
        404,
      );
    }
    if (req.method === "GET" && url.pathname === "/api/health")
      return jsonResponse({
        ok: true,
        service: "mldxf-server",
        cli_version: CLI_VERSION,
        home: HOME,
        jobs_root: JOBS_ROOT,
      });
    if (req.method === "GET" && url.pathname === "/api/agent/activity")
      return await handleAgentActivity();
    if (req.method === "POST" && parts[0] === "api" &&
        parts[1] === "agent" && parts[2] === "approvals" && parts[3])
      return await handleAgentApproval(decodeURIComponent(parts[3]), req);
    if (req.method === "POST" && parts[0] === "api" &&
        parts[1] === "agent" && parts[2] === "undo" && parts[3])
      return await handleAgentUndo(decodeURIComponent(parts[3]));
    if (req.method === "GET" && url.pathname === "/api/agent/page/commands")
      return handlePageCommands();
    if (req.method === "POST" && parts[0] === "api" &&
        parts[1] === "agent" && parts[2] === "page" &&
        parts[3] === "commands" && parts[4] && parts[5] === "result")
      return await handlePageCommandResult(
        decodeURIComponent(parts[4]), req);
    if ((req.method === "GET" || req.method === "POST") &&
        url.pathname === "/api/agent/page/state")
      return await handlePageState(req);
    if (req.method === "POST" && url.pathname === "/api/design/load")
      return await handleDesignLoad(req);
    if ((req.method === "GET" || req.method === "POST") &&
        url.pathname === "/api/design/selection")
      return await handleDesignSelection(req);
    if (req.method === "POST" && url.pathname === "/api/design/edit")
      return await handleDesignEdit(req);
    if ((req.method === "GET" || req.method === "POST") &&
        url.pathname === "/api/design/handoff")
      return await handleDesignHandoff(req);
    if (parts[0] === "api" && parts[1] === "jobs") {
      if (parts.length === 2 && req.method === "POST")
        return await handleCreateJob(req);
      if (parts.length === 2 && req.method === "GET")
        return jsonResponse({ ok: true, jobs: await scanJobs() });
      const id = parts[2];
      if (!id) return errorResponse("job_not_found", "job id required", 404);
      if (parts.length === 3 && req.method === "GET")
        return await handleGetJob(id);
      if (parts.length === 4 && parts[3] === "anchors" && req.method === "GET")
        return await handleAnchors(id);
      if (parts.length === 4 && parts[3] === "threads" && req.method === "GET")
        return await handleThreads(id);
      if (parts.length === 4 && parts[3] === "threads" && req.method === "POST")
        return await handleCreateThread(id, req);
      if (parts.length === 6 && parts[3] === "threads" && req.method === "POST" &&
          (parts[5] === "messages" || parts[5] === "resolve" || parts[5] === "reopen"))
        return await handleThreadAction(
          id, decodeURIComponent(parts[4]!), parts[5], req,
        );
      if (parts.length === 4 && parts[3] === "highlights" && req.method === "GET")
        return await handleHighlights(id);
      if (parts.length === 4 && parts[3] === "highlights" && req.method === "POST")
        return await handleCreateHighlight(id, req);
      if (parts.length === 6 && parts[3] === "highlights" &&
          req.method === "POST" && parts[5] === "dismiss")
        return await handleDismissHighlight(
          id, decodeURIComponent(parts[4]!), req,
        );
      if (parts.length === 4 && parts[3] === "rerun" && req.method === "POST")
        return await handleRerun(id);
      if (parts.length === 4 && parts[3] === "guides" && req.method === "POST")
        return await handleGuides(id);
      if (parts.length === 4 && parts[3] === "toolpaths" && req.method === "POST")
        return await handleToolpaths(id);
      if (parts.length === 4 && parts[3] === "gcode" && req.method === "POST")
        return await handleGcode(id, req);
      if (parts.length === 4 && parts[3] === "validate" && req.method === "GET")
        return await handleValidate(id);
      if (parts.length === 4 && parts[3] === "geometry" && req.method === "GET")
        return await handleGeometry(id);
      if (parts.length === 4 && parts[3] === "cancel" && req.method === "POST")
        return await handleCancel(id);
      if (parts.length === 4 && parts[3] === "status" && req.method === "GET")
        return await handleStatus(id);
      if (parts.length === 4 && parts[3] === "events" && req.method === "GET")
        return handleEvents(id);
      if (parts.length >= 5 && parts[3] === "download" &&
          (req.method === "GET" || req.method === "HEAD"))
        return await handleDownload(id, parts.slice(4).join("/"), req.method);
      return errorResponse("not_found", `no such endpoint: ${req.method} ${url.pathname}`, 404);
    }
    if (parts[0] === "api" && parts.length === 2 &&
        parts[1] in LIBRARIES) {
      if (req.method === "GET") return await libraryGet(parts[1]);
      if (req.method === "PUT") return await libraryPut(parts[1], req);
      return errorResponse("not_found", `method ${req.method} not allowed here`, 405);
    }
    return errorResponse("not_found", `no such endpoint: ${req.method} ${url.pathname}`, 404);
  } catch (e: any) {
    console.error(e);
    return errorResponse("internal_error", `${e?.name ?? "Error"}: ${e?.message ?? e}`, 500);
  }
}

// ---------------------------------------------------------------- startup

function parsePort(): number {
  const argv = process.argv.slice(2);
  const idx = argv.indexOf("--port");
  if (idx >= 0 && argv[idx + 1]) {
    const n = Number(argv[idx + 1]);
    if (Number.isInteger(n) && n > 0) return n;
  }
  const env = Number(process.env.PORT);
  if (Number.isInteger(env) && env > 0) return env;
  return 3000;
}

const PORT = parsePort();

await Bun.write(
  join(STATE_DIR, ".keep"),
  "",
).catch(() => {});
await import("node:fs/promises").then((fs) =>
  fs.mkdir(UPLOADS_DIR, { recursive: true }).catch(() => {}),
);

// Prune retained inputs whose upload is gone (tmpdir was wiped).
for (const [id, retained] of Object.entries(retainedIndex)) {
  if (!existsSync(retained.stepPath)) delete retainedIndex[id];
}
await saveRetainedIndex();

const scanned = await scanJobs();
const interrupted = scanned.filter((j) => j.status === "interrupted").length;

// The 3D view bundle (V3.3) is a build artifact, not checked in:
// ensure it exists and is fresh before serving, so every launch
// path — `camwise serve`, `start.bat`, and a direct `bun run
// server.ts` (the path the test drivers use) — serves a working
// view. Best-effort and synchronous at startup: a failed build
// never blocks the server (the view falls back to the toolpath
// list), and an up-to-date bundle is a no-op. In-process since
// V4.10 slice E (lib/app/view_build.ts) — no spawned build.
try {
  const result = await ensureView3dBundle();
  if (result.ok) {
    log(`3D view bundle: ${result.built ? "built" : "up to date"} (${result.bundle})`);
  } else {
    log(`3D view bundle: build did not run cleanly (${result.error ?? "unknown error"}) — the view will fall back to the toolpath list`);
  }
} catch (e: any) {
  log(`3D view bundle: ensure-build failed (${e?.message ?? e}) — the view will fall back to the toolpath list`);
}

log(
  `mldxf-server starting: home=${HOME} jobs=${JOBS_ROOT} ` +
    `(${scanned.length} job dir(s) scanned, ${interrupted} interrupted)`,
);

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: PORT,
  // No timeout shorter than a run: SSE streams and long polls must
  // survive a ~6-minute Kookabus orientation search.
  idleTimeout: 0,
  fetch: handleRequest,
});

log(`mldxf-server listening on http://127.0.0.1:${server.port}`);
log(`CLI: camwise ${CLI_VERSION} (in-process, no subprocess)`);
