// app/commands.ts — the 17 CLI command handlers (V4.7).
//
// The handlers are thin: they validate the job dir / load the
// libraries, call a stage (plan.ts) or an execution envelope
// (lib/execution/), merge the result into the job, and return
// the envelope payload + the human text. The CLI (cli.ts)
// owns the argument parsing, the envelope, and the exit code.
//
// The execution engines run in-process (V4.10 slices B2–C):
// toolpaths, gcode, sim, geometry, validate-job, and guides
// all call the library directly. The only remaining spawns
// are the view3d bundler (build-view3d — Slice E owns it) and
// the server itself (serve spawns `bun run server.ts`).

import { spawn, type ChildProcess } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { createKernel } from "../kernel/index.ts";
import {
  assertRealTTrack,
  CamwiseError,
  checkClampMountable,
  configErrorName,
  initHome,
  jobDirFromPath,
  loadClamps,
  loadMachine,
  loadPreferences,
  loadRunConfigFile,
  loadTools,
  loadToolCrib,
  cribFromSnapshotTools,
  resolveToolDefaults,
  resolveConfig,
  resolveHome,
  type ConfigSnapshot,
  type ClampsFile,
  type Job,
  type Machine,
  type ResolvedConfig,
  type RunConfig,
} from "../model/index.ts";
import { CAMWISE_VERSION, guides, pyStrFloat } from "../pipeline/index.ts";
import {
  gcodeEnvelope,
  geometryEnvelope,
  simGate,
  simSeekEnvelope,
  simVerifyEnvelope,
  toolpathsEnvelope,
  toolpathsSha256,
  validateJobEnvelope,
} from "../execution/index.ts";
import {
  canonicalJsonBytes,
  nowIso,
  publishJobValidated,
  refreshToolpathsMotion,
  sha256File,
  writeCanonicalJsonFile,
  updateManifestSkips,
  updateReportToolpaths,
} from "./assemble.ts";
import {
  formatCheckHuman,
  formatJobHuman,
  formatWorkholdingHuman,
  pyInt,
  pyRaw,
  summarizePlanHuman,
} from "./format.ts";
import { countSolids, runCheck, runPlan, type PlanArgs, type PlanMode } from "./plan.ts";
import { editDesignProgram } from "./design_edit.ts";
import { sendDesignToJobPrep } from "./design_handoff.ts";
import { emitSetupSheets } from "./setup_sheet.ts";
import { progress, runWithProgressSink } from "../model/index.ts";
export { progress, runWithProgressSink } from "../model/index.ts";
import { assessServePreflight, probeServeHealth } from "./serve_probe.ts";
import { ensureView3dBundle, type View3dBuildResult } from "./view_build.ts";
import {
  bunExecutable,
  repoRoot,
} from "./subprocess.ts";

// ---------------------------------------------------------------- context

/** What every handler receives: whether --json was asked for,
 * the --config path as given (null when none), and the
 * resolved home. The --config file is NOT parsed here —
 * mldxf.py's require_config_file checks existence only, and
 * only plan/check (the pipeline) parse it (planConfig,
 * below); a bad --config must not fail `camwise job`. */
export interface CmdCtx {
  json: boolean;
  configPath: string | null;
  home: string;
  /** Cancellation for the server's in-process runs (V4.10
   * slice C): the run's AbortSignal, threaded into the
   * pipeline stages (via PlanArgs) and the execution
   * envelopes. Absent on the CLI — a CLI run is never
   * cancelled. */
  signal?: AbortSignal | null;
}

/** What a handler returns: the envelope payload (merged into
 * {"ok": true, ...payload}) and the human text (printed when
 * not --json). `exitCode` overrides the 0 on success (serve
 * returns the server's exit code); `noEnvelope` skips the
 * envelope entirely (serve prints nothing to stdout). */
export interface HandlerResult {
  payload: Record<string, unknown>;
  human: string;
  exitCode?: number;
  noEnvelope?: boolean;
}

export interface ContextInput {
  json: boolean;
  configPath: string | null;
}

/** Build the command context (cli.ts calls this once per
 * invocation, after parsing). A --config naming a missing
 * file is a hard error here, never silent defaults — the
 * file is NOT parsed (see CmdCtx). */
export function buildCommandContext(input: ContextInput): CmdCtx {
  const home = resolveHome();
  if (input.configPath !== null && !existsSync(input.configPath)) {
    throw new CamwiseError("config_file_not_found", `config file not found: ${input.configPath}`, 1);
  }
  return { json: input.json, configPath: input.configPath, home };
}

/** Parse + resolve the --config file for the pipeline
 * commands (plan/check): the file, the home preferences
 * (for the z_zero fallback), and the command's CLI flags
 * (material / min-tool / only — they win over the file).
 * A missing file is a hard error; an invalid one fails
 * here, before the run spends minutes in the pipeline. */
export function planConfig(
  ctx: CmdCtx,
  args: Record<string, unknown>,
): { config: ResolvedConfig; configFile: RunConfig | null } {
  let configFile: RunConfig | null = null;
  if (ctx.configPath !== null) {
    configFile = loadRunConfigFile(ctx.configPath).config;
  }
  const preferences = loadPreferences(ctx.home);
  // Tool crib (v428toolcrib): the home tools.json crib the
  // planner reads per-tool defaults from. Loaded here, before
  // the run, so an invalid crib refuses tool_crib_invalid
  // before any output is written; missing/empty = default
  // crib. Config overrides win over it downstream.
  const toolCrib = loadToolCrib(ctx.home);
  const config = resolveConfig({
    configFile,
    preferences,
    toolCrib,
    cli: {
      material: asOptStr(args["material"]),
      minTool: asNum(args["min-tool"], 0),
      only: typeof args["only"] === "string" ? args["only"] : null,
    },
  });
  // Fail fast on an override naming an unknown tool
  // (tool_crib_unknown_tool) before the pipeline spends
  // minutes or writes anything.
  resolveToolDefaults(toolCrib, config.toolplan);
  return { config, configFile };
}

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function asStr(v: unknown, name: string): string {
  if (typeof v !== "string") throw new CamwiseError("usage_error", `missing argument: ${name}`, 1);
  return v;
}

function asOptStr(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

function asNum(v: unknown, fallback: number): number {
  return typeof v === "number" ? v : fallback;
}

function asBool(v: unknown): boolean {
  return v === true;
}

/** A Python list repr for a footprint ([120.0, 80.0] — floats
 * keep their .0, one space after the comma). */
/** A Python list repr (the clamps footprint): numbers print
 * Python-style, ints without ".0" and floats with it —
 * `intPaths` (from jsonIntPaths on the source file) tells
 * which elements were integer literals. */
function pyList(v: unknown, intPaths?: Set<string>, path = ""): string {
  if (!Array.isArray(v)) return String(v ?? "?");
  return `[${v
    .map((x, i) =>
      typeof x === "number"
        ? intPaths?.has(`${path}[${i}]`)
          ? pyInt(x)
          : pyStrFloat(x)
        : String(x),
    )
    .join(", ")}]`;
}

/** The paths (dot-joined, arrays as [i]) whose JSON literal
 * was an integer — no decimal point, no exponent. Python's
 * json keeps int vs float (20 vs 20.0), and its repr prints
 * them differently ("20" vs "20.0"); JSON.parse collapses
 * both to `number`, so the display needs the literal form
 * back. Used by the library show/list commands, whose human
 * lines print values Python-style. */
function jsonIntPaths(text: string): Set<string> {
  const out = new Set<string>();
  let i = 0;
  const n = text.length;
  const skipWs = (): void => {
    while (i < n && /\s/.test(text[i]!)) i++;
  };
  const parseValue = (path: string): void => {
    skipWs();
    if (i >= n) return;
    const ch = text[i]!;
    if (ch === "{") {
      i++;
      skipWs();
      if (text[i] === "}") {
        i++;
        return;
      }
      for (;;) {
        skipWs();
        const key = parseString();
        skipWs();
        if (text[i] === ":") i++;
        parseValue(path ? `${path}.${key}` : key);
        skipWs();
        if (text[i] === ",") {
          i++;
          continue;
        }
        if (text[i] === "}") i++;
        return;
      }
    }
    if (ch === "[") {
      i++;
      let idx = 0;
      skipWs();
      if (text[i] === "]") {
        i++;
        return;
      }
      for (;;) {
        parseValue(`${path}[${idx++}]`);
        skipWs();
        if (text[i] === ",") {
          i++;
          continue;
        }
        if (text[i] === "]") i++;
        return;
      }
    }
    if (ch === '"') {
      parseString();
      return;
    }
    // A literal: number, true, false, null.
    let j = i;
    while (j < n && !/[,\]}]/.test(text[j]!) && !/\s/.test(text[j]!)) j++;
    const lit = text.slice(i, j);
    if (/^-?\d+$/.test(lit)) out.add(path);
    i = j;
  };
  const parseString = (): string => {
    // text[i] === '"'; returns the decoded string.
    let out = "";
    i++;
    while (i < n && text[i] !== '"') {
      if (text[i] === "\\") {
        const esc = text[i + 1]!;
        if (esc === "u") {
          out += String.fromCharCode(parseInt(text.slice(i + 2, i + 6), 16));
          i += 6;
        } else {
          out += { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" }[esc] ?? esc;
          i += 2;
        }
      } else {
        out += text[i];
        i++;
      }
    }
    i++;
    return out;
  };
  parseValue("");
  return out;
}

/** A Python repr for a preferences value (the `preferences
 * show` human lines print f"{value}"): strings bare at the
 * top level, single-quoted inside a dict, True/False/None,
 * floats with their .0, ints without. `intPaths` (from
 * jsonIntPaths on the source file) tells which numbers were
 * integer literals; without it every number is a float. */
function pyRepr(v: unknown, nested = false, intPaths?: Set<string>, path = ""): string {
  if (typeof v === "string") return nested ? `'${v}'` : v;
  if (typeof v === "number") return intPaths?.has(path) ? pyInt(v) : pyStrFloat(v);
  if (typeof v === "boolean") return v ? "True" : "False";
  if (v === null || v === undefined) return "None";
  if (Array.isArray(v)) {
    return `[${v.map((x, i) => pyRepr(x, true, intPaths, `${path}[${i}]`)).join(", ")}]`;
  }
  if (isObj(v)) {
    return `{${Object.entries(v)
      .map(([k, x]) => `'${k}': ${pyRepr(x, true, intPaths, path ? `${path}.${k}` : k)}`)
      .join(", ")}}`;
  }
  return String(v);
}

// ---------------------------------------------------------------- job loading

function requireJobDir(jobDir: string): void {
  if (!existsSync(jobDir) || !statSync(jobDir).isDirectory()) {
    throw new CamwiseError("job_not_found", `job dir not found: ${jobDir}`, 1);
  }
}

/** Read a job dir's model: job.json (the V2.2 model). A dir
 * without job.json is not a job dir — v1 jobs (manifest.json
 * only) are not read: the V4.14 cutover deleted the v1 compat
 * paths, so there is nothing to fall back to. */
export function loadJobFile(jobDir: string): { job: Obj; filename: string } {
  const path = join(jobDir, "job.json");
  if (existsSync(path)) {
    try {
      return { job: JSON.parse(readFileSync(path, "utf-8")) as Obj, filename: "job.json" };
    } catch (e) {
      throw new CamwiseError(
        "job_invalid",
        `${path} is not valid JSON: ${e instanceof Error ? e.message : String(e)}`,
        1,
      );
    }
  }
  throw new CamwiseError(
    "job_invalid",
    `no job.json in ${jobDir} — not a job dir`,
    1,
  );
}

// ---------------------------------------------------------------- delegated runners

function bunExecutableWithDevFallback(errorName: "bun_missing" | "bun_not_found"): string {
  try {
    return bunExecutable();
  } catch (e) {
    if (e instanceof CamwiseError && e.errorName === "bun_missing") {
      // Dev-VM fallback, same as mldxf.py _run_view3d_build /
      // cmd_serve: Bun lives outside PATH here.
      const cand = "/opt/hatch-image/bin/bun";
      if (existsSync(cand)) return cand;
      throw new CamwiseError(
        errorName,
        errorName === "bun_not_found"
          ? "Bun is not installed or not on PATH — the V2.5 server needs Bun (https://bun.sh). Set CAMWISE_BUN to the bun binary if it lives somewhere unusual."
          : "Bun is not installed or not on PATH — the V3.3 view bundler needs it (https://bun.sh, or set CAMWISE_BUN to the Bun executable)",
        1,
      );
    }
    throw e;
  }
}

// ---------------------------------------------------------------- in-process execution
//
// The execution engines run in-process now (V4.10): the CLI calls
// the envelope functions in lib/execution/ directly instead of
// spawning `bun ts/*.ts` children, and the guides command calls
// the library stage in lib/pipeline/ instead of spawning
// mldxf_guides.py. The envelope object a core returns is exactly
// what its script used to print on stdout, so the callers below
// are unchanged apart from dropping the spawn. (The view3d build
// still spawns Bun — Slice E owns it.)

/** Throw the CamwiseError a failing envelope names — the mapping
 * the subprocess JSON runner applied to the same envelope
 * (exit 1, except internal_error at 2). */
function throwIfNotOk(body: Record<string, unknown>): void {
  if (body["ok"] === true) return;
  const name = typeof body["error"] === "string" ? body["error"] : "internal_error";
  const message =
    typeof body["message"] === "string" ? body["message"] : "execution failed";
  throw new CamwiseError(
    name as CamwiseError["errorName"],
    message,
    name === "internal_error" ? 2 : 1,
  );
}

/** The G-code envelope, returned or failed: the gcode_unverified
 * body is RETURNED, not failed, so the caller can record the
 * unverified entry first and fail only after publishing it
 * (the V3.6 rule); the re-verification driver additionally
 * returns gcode_sha_mismatch so the caller can sync the
 * recorded stamp first. */
function gcodeBodyOrThrow(
  body: Record<string, unknown>,
  what: string,
  allowedErrors: string[],
): Record<string, unknown> {
  if (body["ok"] === true) return body;
  const name = typeof body["error"] === "string" ? body["error"] : "gcode_failed";
  if (allowedErrors.includes(name)) return body;
  throw new CamwiseError(
    name as CamwiseError["errorName"],
    typeof body["message"] === "string" ? body["message"] : `${what} failed`,
    name === "internal_error" ? 2 : 1,
  );
}

/** The V3.3 view bundler (lib/app/view_build.ts, in-process since
 * V4.10 slice E — the old spawn of `bun ts/view3d/build.ts`
 * is gone). Returns [exit code, body] — body is null when it
 * produced no JSON. A failed build is a CliError (the caller
 * decides whether that is fatal). An unexpected build failure
 * maps to internal_error (exit 2), as the old script's exit 2
 * did — so `serve` keeps treating it as a warning, not a
 * fatal error. */
export async function runView3dBuild(
  force: boolean,
): Promise<[number, Record<string, unknown> | null]> {
  let result: View3dBuildResult;
  try {
    result = await ensureView3dBundle({ force });
  } catch (e) {
    const err = e as Error;
    throw new CamwiseError(
      "internal_error",
      `${err?.name ?? "Error"}: ${err?.message ?? String(e)}`,
      2,
    );
  }
  const body: Record<string, unknown> = {
    ok: result.ok,
    built: result.built,
    bundle: result.bundle,
    ...(result.reason !== undefined ? { reason: result.reason } : {}),
    ...(result.error !== undefined ? { error: result.error } : {}),
    ...(result.message !== undefined ? { message: result.message } : {}),
  };
  if (!result.ok) {
    const name = result.error ?? "view3d_build_failed";
    throw new CamwiseError(
      name as CamwiseError["errorName"],
      result.message ?? "view3d build failed",
      result.error === "internal_error" ? 2 : 1,
    );
  }
  return [0, body];
}

/** Post selection (mldxf.py _resolve_post_id, V3.6 hardened
 * V3.8): --post > the job's machine_profile.post_processor
 * > the home machine.json post_processor > "masso-mm". A
 * missing or unreadable machine.json falls through to the
 * default — but a machine.json that EXISTS and fails
 * validation is a LOUD failure, never a silent fall-through.
 * Only home_not_initialized falls through. */
async function resolvePostId(
  job: Obj,
  postArg: string | null,
  home: string,
): Promise<string> {
  if (postArg !== null && postArg !== "") return postArg;
  const profile = job["machine_profile"];
  if (isObj(profile)) {
    const pp = profile["post_processor"];
    if (typeof pp === "string" && pp !== "") return pp;
  }
  let machine: Machine | null = null;
  try {
    machine = loadMachine(home);
  } catch (e) {
    if (e instanceof CamwiseError && e.errorName === "home_not_initialized") {
      machine = null;
    } else if (e instanceof CamwiseError) {
      throw e;
    } else {
      machine = null;
    }
  }
  if (machine !== null) {
    const pp = (machine as unknown as Obj)["post_processor"];
    if (typeof pp === "string" && pp !== "") return pp;
  }
  return "masso-mm";
}

// ---------------------------------------------------------------- plan / check

function planArgsFrom(ctx: CmdCtx, args: Record<string, unknown>, mode: PlanMode): PlanArgs {
  const { config, configFile } = planConfig(ctx, args);
  return {
    step: asStr(args["step"], "step"),
    out: asOptStr(args["out"]),
    parts: asOptStr(args["parts"]),
    mode,
    only: typeof args["only"] === "string" ? args["only"] : "",
    minTool: asNum(args["min-tool"], 0),
    material: asOptStr(args["material"]),
    plan: typeof args["plan"] === "string" ? args["plan"] : "",
    auto: asBool(args["auto"]),
    orientChoice: asOptStr(args["orient-choice"]),
    noEmbed: asBool(args["no-embed"]),
    configPath: ctx.configPath,
    configFile,
    config,
    home: ctx.home,
    signal: ctx.signal,
  };
}

export async function cmdPlan(ctx: CmdCtx, args: Record<string, unknown>): Promise<HandlerResult> {
  const mode = (typeof args["mode"] === "string" ? args["mode"] : "full") as PlanMode;
  const outcome = await runPlan(planArgsFrom(ctx, args, mode));
  if (outcome.kind === "check") {
    return { payload: { job: outcome.check }, human: formatCheckHuman(outcome.check) };
  }
  if (outcome.kind === "dxf") {
    const j = outcome.job;
    return {
      payload: { job: j },
      human:
        `wrote ${j.job_dir}\n` +
        `${j.layers} layers, ${j.holes} holes, ${j.pockets} pockets, ${j.flags} flags`,
    };
  }
  return {
    payload: { job: outcome.job },
    human: summarizePlanHuman(outcome.job, String(outcome.job["job_dir"] ?? "")),
  };
}

export async function cmdCheck(ctx: CmdCtx, args: Record<string, unknown>): Promise<HandlerResult> {
  const check = await runCheck(planArgsFrom(ctx, args, "check"));
  return { payload: { job: check }, human: formatCheckHuman(check) };
}

/** Agent design edit (V5.8b): propose a whole .brep.ts
 * program, verify brep validity + cuttability (classify
 * under the run config, so home/crib/config-file material
 * applies), commit only on both — last-good preserved
 * byte-for-byte on any named refusal (design_edit.ts). */
export async function cmdEditDesignProgram(
  ctx: CmdCtx, args: Record<string, unknown>,
): Promise<HandlerResult> {
  const { config } = planConfig(ctx, args);
  const designEdit = await editDesignProgram(
    asStr(args["source"], "source"),
    asStr(args["program"], "program"),
    { author: "agent", material: asOptStr(args["material"]), config },
  );
  return {
    payload: { design_edit: designEdit },
    human:
      `verified ${designEdit.anchor_id} (${designEdit.volume_mm3.toFixed(1)} mm3, ` +
      `layers ${designEdit.cuttability.layers.join(", ")}) — committed ` +
      `${designEdit.source}, STEP ${designEdit.step_path}`,
  };
}

/** Design -> Job Prep handoff (V5.9): send a verified
 * design (.brep.ts program or unedited STEP) to Job Prep —
 * verify brep validity + cuttability under the run config,
 * export the verified STEP, plan the job from that export,
 * record provenance (program id + revision + STEP hash) in
 * job.json. Any named refusal leaves no partial job
 * (design_handoff.ts). */
export async function cmdSendDesignToJobPrep(
  ctx: CmdCtx, args: Record<string, unknown>,
): Promise<HandlerResult> {
  const { config, configFile } = planConfig(ctx, args);
  const designHandoff = await sendDesignToJobPrep(
    asStr(args["source"], "source"),
    {
      out: asOptStr(args["out"]),
      author: "agent",
      material: asOptStr(args["material"]),
      config,
      configFile,
      configPath: ctx.configPath,
      home: ctx.home,
      signal: ctx.signal,
    },
  );
  return {
    payload: { design_handoff: designHandoff },
    human:
      `sent ${designHandoff.anchor_id ?? designHandoff.program_id} ` +
      `(revision ${designHandoff.program_revision.slice(0, 12)}…, ` +
      `STEP ${designHandoff.step_sha256.slice(0, 12)}…) to Job Prep job ` +
      `${designHandoff.job_dir}`,
  };
}

// ---------------------------------------------------------------- job

export async function cmdJob(ctx: CmdCtx, args: Record<string, unknown>): Promise<HandlerResult> {
  const jobDir = asStr(args["job_dir"], "job_dir");
  requireJobDir(jobDir);
  const { job: manifest, filename } = loadJobFile(jobDir);
  const job: Obj = { ...manifest };
  job["job_dir"] = resolve(jobDir);
  // job.json implies the V2.2 model; a missing version field
  // reads as 2 (the base model), never 1 — v1 jobs are not
  // loadable at all since the V4.14 cutover.
  job["job_version"] = typeof manifest["job_version"] === "number" ? manifest["job_version"] : 2;
  job["manifest_file"] = filename;
  return { payload: { job }, human: formatJobHuman(manifest, jobDir) };
}

// ---------------------------------------------------------------- rerun

export async function cmdRerun(ctx: CmdCtx, args: Record<string, unknown>): Promise<HandlerResult> {
  const jobDir = asStr(args["job_dir"], "job_dir");
  requireJobDir(jobDir);
  const { job: manifest } = loadJobFile(jobDir);
  // VCc inlay plug split: a plug job is derived from the
  // female job's plan (its snapshot carries the pair config
  // against the female STEP) — rerunning it alone would
  // re-plan the pair into the plug dir. Refuse by name;
  // rerunning the female job regenerates and re-splits both.
  const inlayPairJob = manifest["inlay_pair_job"];
  if (isObj(inlayPairJob) && inlayPairJob["role"] === "plug") {
    throw new CamwiseError(
      "inlay_plug_job_rerun_unsupported",
      `inlay_plug_job_rerun_unsupported: ${jobDir} is the inlay plug job for female job ` +
        `${String(inlayPairJob["female_job_id"] ?? "?")} — rerun the female job ` +
        `(${String(inlayPairJob["female_job_dir"] ?? "the sibling dir")}) to regenerate ` +
        `the pair; the plug job does not rerun alone`,
      1,
    );
  }
  const snapshot = manifest["config_snapshot"];
  if (!isObj(snapshot) || !isObj(snapshot["cli_flags"])) {
    throw new CamwiseError(
      "job_invalid",
      `${jobDir} job.json has no usable config snapshot — rerun cannot reproduce it`,
      1,
    );
  }
  // A job carrying toolpaths but not marked v3 is corrupt
  // (presence of toolpaths IS the v3 marker) — refuse before
  // touching the job dir.
  if (
    manifest["toolpaths"] !== null &&
    manifest["toolpaths"] !== undefined &&
    manifest["job_version"] !== 3
  ) {
    throw new CamwiseError(
      "job_invalid",
      `${jobDir} carries a toolpaths section but job_version is ${manifest["job_version"]} — the section is corrupt (toolpaths present ⟺ job_version 3). Repair the version or regenerate with \`camwise toolpaths\``,
      1,
    );
  }
  // Rerun + guides: a rerun REPRODUCES the guides from the
  // recorded provenance. A job whose workholding has no usable
  // provenance cannot be replayed — fail here, before
  // touching the job dir, rather than silently producing a
  // job that lost its guides.
  const oldWorkholding = manifest["workholding"];
  let replayInputs: { machine: unknown; clamps: { version: unknown; clamps: unknown } } | null = null;
  if (isObj(oldWorkholding)) {
    const prov = oldWorkholding["provenance"];
    if (!isObj(prov) || !isObj(prov["machine"]) || !Array.isArray(prov["clamps"])) {
      throw new CamwiseError(
        "rerun_guides_unreplayable",
        `${jobDir} has workholding guides but job.json records no usable guides provenance (machine + clamp inputs) to replay them from — rerun refuses to silently drop the guides. Re-run \`camwise guides\` on the rerun job instead, or restore a job.json with provenance`,
        1,
      );
    }
    replayInputs = {
      machine: prov["machine"],
      clamps: { version: prov["clamps_version"], clamps: prov["clamps"] },
    };
  }
  if (
    typeof manifest["cli_version"] === "string" &&
    manifest["cli_version"] !== "" &&
    manifest["cli_version"] !== CAMWISE_VERSION
  ) {
    progress(
      `warning: job was written by camwise ${manifest["cli_version"]}, this CLI is ${CAMWISE_VERSION} — rerunning with the current CLI; the new cli_version is recorded in job.json`,
    );
  }
  const jobId = typeof manifest["job_id"] === "string" ? manifest["job_id"] : basename(jobDir);
  const sourceStepRecorded = manifest["source_step"];
  if (typeof sourceStepRecorded !== "string" || sourceStepRecorded === "") {
    throw new CamwiseError(
      "job_invalid",
      `${jobDir}: job.json has no source_step — rerun cannot reproduce it`,
      1,
    );
  }
  const inputsEmbedded = manifest["inputs_embedded"] !== false;
  const recordedSha =
    typeof manifest["source_step_sha256"] === "string" ? manifest["source_step_sha256"] : "";
  let stepSource: string;
  if (inputsEmbedded) {
    stepSource = join(jobDir, "inputs", "input.step");
    if (!existsSync(stepSource)) {
      throw new CamwiseError(
        "rerun_inputs_missing",
        `${jobDir} records inputs_embedded=true but inputs/input.step is missing — the embedded input is gone, so rerun cannot reproduce the job`,
        1,
      );
    }
  } else {
    stepSource = sourceStepRecorded;
    if (!existsSync(stepSource)) {
      throw new CamwiseError(
        "rerun_source_missing",
        `${jobDir} was planned with --no-embed and the original STEP no longer exists at ${sourceStepRecorded} — rerun needs that file`,
        1,
      );
    }
  }
  const actualSha = sha256File(stepSource);
  if (recordedSha !== "" && actualSha !== recordedSha) {
    throw new CamwiseError(
      "rerun_inputs_changed",
      `the STEP rerun would use does not match the sha256 recorded in job.json (${recordedSha.slice(0, 12)}... vs ${actualSha.slice(0, 12)}...) — the input changed since the job was planned; rerun refuses to reproduce a different job`,
      1,
    );
  }
  const cliFlags = snapshot["cli_flags"] as Obj;
  let pathKind = typeof cliFlags["path"] === "string" ? cliFlags["path"] : "";
  if (pathKind !== "single" && pathKind !== "multi") {
    // Jobs written before the path was recorded: re-probe
    // the STEP's solid count.
    const kernel = await createKernel();
    try {
      const n = countSolids(kernel, stepSource);
      pathKind = n === 1 ? "single" : "multi";
    } finally {
      kernel[Symbol.dispose]();
    }
  }
  const script = pathKind === "single" ? "lib/pipeline/classify.ts" : "lib/pipeline/multipart.ts";
  progress(`rerun ${jobDir} — ${pathKind}-part path (${script})`);
  const partsSource = existsSync(join(jobDir, "inputs", "parts.json"))
    ? join(jobDir, "inputs", "parts.json")
    : null;
  // The recorded config file, validated the same way the
  // Python child would load scratch/config.json: write the
  // recorded contents out canonically and load them.
  let replayConfigFile: RunConfig | null = null;
  const cfgFileRec = snapshot["config_file"];
  if (isObj(cfgFileRec) && cfgFileRec["contents"] !== null && cfgFileRec["contents"] !== undefined) {
    const tmpCfg = join(tmpdir(), `camwise_rerun_config_${process.pid}_${Date.now()}.json`);
    writeFileSync(tmpCfg, canonicalJsonBytes(cfgFileRec["contents"]));
    try {
      replayConfigFile = loadRunConfigFile(tmpCfg).config;
    } finally {
      rmSync(tmpCfg, { force: true });
    }
  }
  const mode = typeof cliFlags["mode"] === "string" ? cliFlags["mode"] : "full";
  const only = typeof cliFlags["only"] === "string" ? cliFlags["only"] : "";
  const minTool = typeof cliFlags["min_tool"] === "number" ? cliFlags["min_tool"] : 0;
  const material = typeof cliFlags["material"] === "string" ? cliFlags["material"] : null;
  const planId = typeof cliFlags["plan"] === "string" ? cliFlags["plan"] : "";
  const auto = cliFlags["auto"] === true;
  // B15: the recorded orientation choice rides the snapshot's
  // cli_flags, so a rerun re-applies it instead of silently
  // re-planning the as-is guess.
  const orientChoice =
    typeof cliFlags["orient_choice"] === "string" ? cliFlags["orient_choice"] : null;
  // Rerun crib (v428toolcrib): the snapshotted tools.json is
  // authoritative, never the live home — the rerun reproduces
  // the recorded plan even after the live crib changes.
  const snapshotLibraries = isObj(snapshot["libraries"]) ? snapshot["libraries"] : {};
  const snapshotTools = isObj(snapshotLibraries["tools"]) ? snapshotLibraries["tools"] : {};
  const replayConfig = resolveConfig({
    configFile: replayConfigFile,
    preferences: loadPreferences(ctx.home),
    toolCrib: cribFromSnapshotTools(snapshotTools["contents"]),
    cli: { material, minTool, only },
  });
  const oldToolpaths = manifest["toolpaths"] ?? null;
  const replayArgs: PlanArgs = {
    step: stepSource,
    out: jobDir,
    parts: partsSource,
    mode: mode as PlanMode,
    only,
    minTool,
    material,
    plan: planId,
    auto,
    orientChoice,
    noEmbed: !inputsEmbedded,
    configPath: null,
    configFile: replayConfigFile,
    config: replayConfig,
    home: ctx.home,
    signal: ctx.signal,
    replay: {
      snapshot: snapshot as unknown as ConfigSnapshot,
      jobId,
      machineProfile: (manifest["machine_profile"] ?? null) as Machine | null,
      sourceStepRecorded,
      onAssembled: async (tmp, job) => {
        let current = job;
        if (replayInputs !== null) {
          // Replay the guides inside the temp dir, BEFORE the
          // swap: if the replay fails, the old job dir is
          // untouched. The replay uses the recorded provenance
          // inputs (not the live home) — the library stage
          // (V4.8), on the replayed job. The recorded inputs
          // are the serialized live libraries, so the casts
          // are the round-trip, not a reinterpretation.
          guides(
            {
              machine: replayInputs.machine as unknown as Machine,
              clamps: replayInputs.clamps as unknown as ClampsFile,
              dir: jobDirFromPath(tmp),
            },
            current as unknown as Job,
          );
          current = JSON.parse(readFileSync(join(tmp, "job.json"), "utf-8")) as Obj;
        }
        if (oldToolpaths !== null) {
          // A v3 job round-trips its toolpaths: regenerate
          // them from the replayed job and require the
          // regenerated section to be identical to the old one
          // on the moves (the comparison ignores the derived
          // motion fields).
          const tpBody = toolpathsEnvelope(tmp, ctx.signal);
          throwIfNotOk(tpBody);
          const newToolpaths = (tpBody["toolpaths"] ?? {}) as Obj;
          if (
            toolpathsSha256(newToolpaths) !==
            toolpathsSha256(oldToolpaths as Obj)
          ) {
            throw new CamwiseError(
              "rerun_toolpaths_mismatch",
              `rerun of ${jobDir} regenerated different toolpaths than the job carried — the generator is deterministic, so the replayed job differs from the original (plan, DXF, or config snapshot changed). Refusing to publish; the old job dir is untouched`,
              1,
            );
          }
          current = JSON.parse(readFileSync(join(tmp, "job.json"), "utf-8")) as Obj;
          current["toolpaths"] = newToolpaths;
          current["job_version"] = 3;
          updateManifestSkips(tmp, current);
          updateReportToolpaths(tmp, current);
          writeCanonicalJsonFile(join(tmp, "job.json"), current);
          copyFileSync(join(tmp, "job.json"), join(tmp, "manifest.json"));
          const vbody = validateJobEnvelope(join(tmp, "job.json"));
          if (vbody["ok"] !== true) {
            const name =
              typeof vbody["error"] === "string" ? vbody["error"] : "toolpaths_invalid";
            const message =
              typeof vbody["message"] === "string" ? vbody["message"] : "no detail";
            throw new CamwiseError(
              name as CamwiseError["errorName"],
              `rerun's merged v3 job failed job-model validation: ${message}`,
              2,
            );
          }
          current = JSON.parse(readFileSync(join(tmp, "job.json"), "utf-8")) as Obj;
        }
        // Design handoff provenance (V5.9) survives a rerun:
        // the replay reproduces the same job from its
        // embedded STEP, so the recorded design revision is
        // still the revision this job came from — dropping it
        // would silently un-record provenance.
        const oldHandoff = manifest["design_handoff"];
        if (isObj(oldHandoff)) {
          current = JSON.parse(readFileSync(join(tmp, "job.json"), "utf-8")) as Obj;
          current["design_handoff"] = oldHandoff;
          writeCanonicalJsonFile(join(tmp, "job.json"), current);
          copyFileSync(join(tmp, "job.json"), join(tmp, "manifest.json"));
          const vbody = validateJobEnvelope(join(tmp, "job.json"));
          if (vbody["ok"] !== true) {
            const name =
              typeof vbody["error"] === "string" ? vbody["error"] : "job_invalid";
            const message =
              typeof vbody["message"] === "string" ? vbody["message"] : "no detail";
            throw new CamwiseError(
              name as CamwiseError["errorName"],
              `rerun's job with design handoff provenance failed job-model validation: ${message}`,
              2,
            );
          }
          current = JSON.parse(readFileSync(join(tmp, "job.json"), "utf-8")) as Obj;
        }
        return current;
      },
    },
  };
  const outcome = await runPlan(replayArgs);
  if (outcome.kind !== "job") {
    // runPlan throws job_invalid for a replay in check/dxf
    // mode before it can return here.
    throw new CamwiseError("internal_error", `rerun of ${jobDir} produced no job`, 2);
  }
  return {
    payload: { job: outcome.job },
    human: summarizePlanHuman(outcome.job, jobDir),
  };
}

// ---------------------------------------------------------------- guides

export async function cmdGuides(ctx: CmdCtx, args: Record<string, unknown>): Promise<HandlerResult> {
  const jobDir = asStr(args["job_dir"], "job_dir");
  requireJobDir(jobDir);
  let { job: manifest } = loadJobFile(jobDir);
  const machine = loadMachine(ctx.home);
  const clamps = loadClamps(ctx.home);
  // Fast, named refusal before running: placeholder slots
  // and unmountable clamps fail here; the guides engine
  // re-checks the same conditions on the inputs it is handed,
  // so a replay with recorded inputs gets the same refusal.
  try {
    assertRealTTrack(machine);
    checkClampMountable(clamps, machine);
  } catch (e) {
    if (e instanceof CamwiseError) {
      if (e.message.includes("placeholder")) {
        throw new CamwiseError("t_track_placeholder", e.message, 1);
      }
      throw new CamwiseError("clamp_no_slot", e.message, 1);
    }
    throw e;
  }
  // The library stage (V4.8) computes the placement + balance,
  // writes the GUIDE_CLAMP layer into the job's DXF, the guides
  // section into report.md, and the workholding section into
  // job.json. job.json is the stage's input: it is the
  // serialized Job the pipeline assembles, so the cast is the
  // round-trip, not a reinterpretation.
  guides(
    { machine, clamps, dir: jobDirFromPath(jobDir) },
    manifest as unknown as Job,
  );
  // The stage writes job.json only (the pipeline's assembly
  // owns manifest.json); the standalone command keeps the
  // byte-identical copy the Python script wrote.
  copyFileSync(join(jobDir, "job.json"), join(jobDir, "manifest.json"));
  const manifestVersion = manifest["job_version"];
  // Release the pre-guides job before reloading: on a job
  // that already carries toolpaths it is a second full copy.
  manifest = null as unknown as Obj;
  const { job } = loadJobFile(jobDir);
  job["job_dir"] = resolve(jobDir);
  job["job_version"] = typeof manifestVersion === "number" ? manifestVersion : 2;
  const wh = isObj(job["workholding"]) ? (job["workholding"] as Obj) : {};
  return {
    payload: { job },
    human: [`guides for ${jobDir}`, ...formatWorkholdingHuman(wh)].join("\n"),
  };
}

// ---------------------------------------------------------------- toolpaths

/** Drop the sim-derived stamps a toolpaths regen just staled
 * (v426simckpt, B17 §4 residual 1): the sim section (checkpoint
 * index + toolpaths fingerprint), the Check B validation verdict,
 * and the gcode verified stamps all describe the toolpaths the
 * sim ran against. Carrying them over a regen that changed the
 * toolpaths either blocks publish outright (the validator
 * cross-checks checkpoints.moves against the new stats.moves —
 * the pre-B7 job whose regen is the remedy for its invalid
 * stored toolpaths) or, when the move count happens to match,
 * leaves a fingerprint / validation pass / verified=true stamps
 * describing toolpaths that no longer exist. So: when the
 * regenerated identity differs from the stored toolpaths, or the
 * recorded checkpoints/fingerprint do not describe the new
 * toolpaths (a job already stale against its own toolpaths),
 * drop sim + validation to the plan-time null shape, flip
 * verified entries to unverified (sim_stale — the gate reason
 * for toolpaths changed since the sim ran), and remove the
 * delta log + grid snapshots (seek freshness does not cover move
 * content, so a same-count stale log would still load). Regen
 * alone never stamps verified: the gate stays closed
 * (sim_missing) until `camwise sim --verify` re-stamps fresh.
 * A no-change regen whose stamps describe the toolpaths carries
 * everything over exactly as before. Returns whether any stamp
 * was dropped, for the human summary. */
function dropStaleSimStamps(
  jobDir: string,
  job: Obj,
  oldToolpaths: Obj | null,
): boolean {
  const newToolpaths = isObj(job["toolpaths"]) ? (job["toolpaths"] as Obj) : null;
  const sim = isObj(job["sim"]) ? (job["sim"] as Obj) : null;
  // Identity compared by streamed fingerprint
  // (v428kookabusgcodeoom): the identity bytes of a 1.5M-move
  // section are a 169 MB string plus a sortDeep copy, twice.
  const identityChanged =
    oldToolpaths === null ||
    newToolpaths === null ||
    toolpathsSha256(oldToolpaths) !== toolpathsSha256(newToolpaths);
  const cp = sim !== null && isObj(sim["checkpoints"]) ? (sim["checkpoints"] as Obj) : null;
  const stats = newToolpaths !== null && isObj(newToolpaths["stats"])
    ? (newToolpaths["stats"] as Obj)
    : null;
  const checkpointsStale =
    cp !== null && typeof stats?.["moves"] === "number" && cp["moves"] !== stats["moves"];
  const fingerprint = sim?.["toolpaths_sha256"];
  const fingerprintStale =
    typeof fingerprint === "string" &&
    fingerprint !== "" &&
    fingerprint !== toolpathsSha256(newToolpaths);
  if (!identityChanged && !checkpointsStale && !fingerprintStale) return false;
  let dropped = false;
  if (job["sim"] != null) {
    job["sim"] = null;
    dropped = true;
  }
  if (job["validation"] != null) {
    job["validation"] = null;
    dropped = true;
  }
  // The clamp-collision verdict describes the old toolpaths
  // against the placed clamps — it goes with the sim stamps.
  if (job["clamp_collision"] != null) {
    delete job["clamp_collision"];
    dropped = true;
  }
  if (job["holder_collision"] != null) {
    delete job["holder_collision"];
    dropped = true;
  }
  const entries = Array.isArray(job["gcode"]) ? (job["gcode"] as Obj[]) : [];
  for (const e of entries) {
    if (isObj(e) && e["verified"] === true) {
      e["verified"] = false;
      e["verified_reason"] = "sim_stale";
      dropped = true;
    }
  }
  // The checkpoint cache files go with the section, before the
  // outputs refresh hashes the tree — a stale delta log left on
  // disk is a checkpoint seek would silently apply.
  const simDir = join(jobDir, "sim");
  if (existsSync(simDir)) {
    for (const name of readdirSync(simDir)) {
      if (name === "delta.bin" || (name.startsWith("snap-") && name.endsWith(".bin"))) {
        rmSync(join(simDir, name), { force: true });
      }
    }
  }
  return dropped;
}

export async function cmdToolpaths(
  ctx: CmdCtx,
  args: Record<string, unknown>,
): Promise<HandlerResult> {
  const jobDir = asStr(args["job_dir"], "job_dir");
  requireJobDir(jobDir);
  // Existence only (v428kookabusgcodeoom): parsing a 188 MB
  // job.json just to discard it, before the envelope parses
  // it again, was pure peak. Same named refusal as
  // loadJobFile for a dir without job.json.
  if (!existsSync(join(jobDir, "job.json"))) {
    throw new CamwiseError(
      "job_invalid",
      `no job.json in ${jobDir} — not a job dir`,
      1,
    );
  }
  const body = toolpathsEnvelope(jobDir, ctx.signal);
  throwIfNotOk(body);
  const { job } = loadJobFile(jobDir);
  const oldToolpaths = isObj(job["toolpaths"]) ? (job["toolpaths"] as Obj) : null;
  job["toolpaths"] = body["toolpaths"];
  job["job_version"] = 3;
  // Regen is the remedy for a stored job whose toolpaths no
  // longer validate, so it must not publish against — or carry
  // over — the sim stamps that described the old toolpaths.
  const droppedStaleStamps = dropStaleSimStamps(jobDir, job, oldToolpaths);
  // Generator skips surface in manifest.txt (V4.24 slice 12g) —
  // before updateReportToolpaths, so the refreshed outputs hashes
  // cover the rewritten manifest.
  updateManifestSkips(jobDir, job);
  // The report carries the estimate-vs-motion lines, and the
  // outputs hashes refresh for the rewritten report.md —
  // before validation, so the validated bytes are the
  // published ones.
  updateReportToolpaths(jobDir, job);
  await publishJobValidated(jobDir, job, "toolpaths_invalid");
  // The published bytes are this job canonicalised; reloading
  // them is a second 188 MB parse beside the first.
  const finalJob = job;
  finalJob["job_dir"] = resolve(jobDir);
  const tp = isObj(finalJob["toolpaths"]) ? (finalJob["toolpaths"] as Obj) : {};
  const stats = isObj(tp["stats"]) ? (tp["stats"] as Obj) : {};
  const lines = [
    `toolpaths for ${jobDir} (job_version 3, plan ${tp["plan"] ?? "?"})`,
    `  ${stats["operations"] ?? "?"} operations, ${stats["moves"] ?? "?"} moves ` +
      `(${stats["rapid"] ?? "?"} rapid, ${stats["feed"] ?? "?"} feed, ${stats["arc"] ?? "?"} arc)`,
  ];
  if (droppedStaleStamps) {
    lines.push(
      "  stale sim/validation stamps dropped (they described the previous toolpaths) " +
        `and G-code entries marked unverified — run \`camwise sim --verify ${jobDir}\` before posting G-code`,
    );
  }
  const skipped = Array.isArray(tp["skipped"]) ? (tp["skipped"] as Obj[]) : [];
  if (skipped.length > 0) {
    lines.push(`  ${skipped.length} skipped loop(s):`);
    for (const s of skipped) {
      lines.push(`    - ${s["layer"]}: ${s["reason"]}: ${s["detail"] ?? ""}`);
    }
  }
  // Tear-out risk (V4.21e): a warning, never a refusal — the
  // flagged loops, de-duplicated (every level + the finish pass of
  // one loop carry the same record). Silent when nothing flags.
  const riskLines: string[] = [];
  const seenRisk = new Set<string>();
  if (Array.isArray(tp["operations"])) {
    for (const e of tp["operations"] as Obj[]) {
      if (!isObj(e) || !Array.isArray(e["tear_out_risks"])) continue;
      for (const r of e["tear_out_risks"] as Obj[]) {
        if (!isObj(r)) continue;
        const line = `    - ${e["layer"]}: loop ${r["loop"]}: long edges along ${String(r["long_axis"]).toUpperCase()}, ${r["long_edge_length_mm"]} mm, vs grain ${String(r["grain"]).toUpperCase()} — cross-grain (cross ${r["cross_angle_deg"]}°, risk ${Number(r["risk"]).toFixed(2)})`;
        if (!seenRisk.has(line)) { seenRisk.add(line); riskLines.push(line); }
      }
    }
  }
  if (riskLines.length > 0) {
    lines.push(`  WARNING: tear-out risk on ${riskLines.length} high-risk exit edge(s) (cross-grain long edges; the toolpaths entries carry the numbers):`);
    lines.push(...riskLines);
  }
  return { payload: { job: finalJob }, human: lines.join("\n") };
}

// ---------------------------------------------------------------- validate-job

export async function cmdValidateJob(
  ctx: CmdCtx,
  args: Record<string, unknown>,
): Promise<HandlerResult> {
  const jobDir = asStr(args["job_dir"], "job_dir");
  requireJobDir(jobDir);
  const body = validateJobEnvelope(join(jobDir, "job.json"));
  if (body["ok"] !== true) {
    const name = typeof body["error"] === "string" ? body["error"] : "job_invalid";
    const message =
      typeof body["message"] === "string" ? body["message"] : `${jobDir} failed validation`;
    throw new CamwiseError(
      name as CamwiseError["errorName"],
      message,
      name === "internal_error" ? 2 : 1,
    );
  }
  const checks = Array.isArray(body["checks"]) ? (body["checks"] as unknown[]) : [];
  const payload = {
    job_version: body["job_version"],
    has_toolpaths: body["has_toolpaths"],
    checks: body["checks"],
  };
  const human =
    `${jobDir} is a valid v${body["job_version"]} job (${checks.length} checks passed` +
    `${body["has_toolpaths"] ? ", has toolpaths" : ", no toolpaths"})`;
  return { payload, human };
}

// ---------------------------------------------------------------- geometry

export async function cmdGeometry(
  ctx: CmdCtx,
  args: Record<string, unknown>,
): Promise<HandlerResult> {
  const jobDir = asStr(args["job_dir"], "job_dir");
  requireJobDir(jobDir);
  const body = geometryEnvelope(jobDir);
  throwIfNotOk(body);
  const layers = Array.isArray(body["layers"]) ? (body["layers"] as Obj[]) : [];
  const lines = [`geometry for ${jobDir} (${body["dxf"]}, ${layers.length} layers)`];
  for (const layer of layers) {
    lines.push(
      `  ${layer["layer"]} — Z ${layer["z_top_mm"]} -> ${layer["z_bottom_mm"]} mm, ` +
        // Derive from the loops array (geometryEnvelope sets
        // loop_count = loops.length; legit output identical).
        `${Array.isArray(layer["loops"]) ? (layer["loops"] as unknown[]).length : layer["loop_count"]} loop(s)`,
    );
  }
  return {
    payload: { job_id: body["job_id"], dxf: body["dxf"], layers: body["layers"], bounds: body["bounds"] },
    human: lines.join("\n"),
  };
}

// ---------------------------------------------------------------- gcode

function gcodeHumanLines(
  jobDir: string,
  entry: Obj,
  roundtrip: Obj,
  posted: Obj,
  verified: boolean,
): string[] {
  const stamp = verified ? "verified" : "UNVERIFIED — do not run";
  const sha = typeof entry["sha256"] === "string" ? entry["sha256"] : "";
  return [
    `gcode for ${jobDir} (post ${entry["post_id"]}, ${stamp})`,
    `  ${entry["file"]} — ${posted["lines"] ?? "?"} lines, ` +
      `${roundtrip["movesParsed"] ?? "?"} moves parsed (sha ${sha.slice(0, 12)}…) — entry written to job.json + manifest.json`,
    `  round-trip: ${roundtrip["mismatched"] ?? "?"} mismatched / ${roundtrip["columns"] ?? "?"} columns ` +
      `after the band test (largest cluster ${roundtrip["maxCluster"] ?? "?"}, max diff ${roundtrip["maxDiffMm"] ?? "?"} mm, tolerance ${roundtrip["toleranceMm"] ?? "?"} mm)`,
  ];
}

/** Stored-invalid refusal (v426stampsync, B17 §4 residual 2): a job
 * whose stored toolpaths no longer validate under the current
 * model (e.g. planned before a stock-rule change) must not keep
 * its old verified stamps. Without this check the refusal left
 * sim.toolpaths_sha256 + gcode verified=true on disk (the stamp
 * flip's publish refuses the invalid job), and with a matching
 * fingerprint gcode --verify returned "verified" outright — the
 * envelope and simGate never validate the job model. So: validate
 * the stored job first; on a failing toolpaths.* check, sync the
 * stamps to unverified and throw the named refusal with the
 * remedy. toolpaths.motion is excluded — it is the derived motion
 * record the gcode/sim paths refresh before publish, so a
 * motion-only-stale job is not an invalid-toolpaths job. Other
 * invalid families keep their existing paths. The sync writes
 * job.json + manifest.json directly (canonical bytes, stamp fields
 * only): publishJobValidated cannot carry it, because the job is
 * invalid — that is the point of the sync. */
function refuseStoredInvalidToolpaths(jobDir: string): void {
  const body = validateJobEnvelope(join(jobDir, "job.json"));
  if (body["ok"] === true) return;
  const checks = Array.isArray(body["checks"]) ? (body["checks"] as Obj[]) : [];
  const failing = checks.filter(
    (c) =>
      isObj(c) &&
      c["ok"] !== true &&
      typeof c["name"] === "string" &&
      (c["name"] as string).startsWith("toolpaths.") &&
      c["name"] !== "toolpaths.motion",
  );
  if (failing.length === 0) return;
  const { job } = loadJobFile(jobDir);
  let changed = false;
  const sim = job["sim"];
  if (isObj(sim) && "toolpaths_sha256" in sim) {
    delete sim["toolpaths_sha256"];
    changed = true;
  }
  const entries = Array.isArray(job["gcode"]) ? (job["gcode"] as Obj[]) : [];
  for (const e of entries) {
    if (isObj(e) && e["verified"] === true) {
      e["verified"] = false;
      e["verified_reason"] = "toolpaths_invalid";
      changed = true;
    }
  }
  if (changed) {
    writeCanonicalJsonFile(join(jobDir, "job.json"), job);
    copyFileSync(join(jobDir, "job.json"), join(jobDir, "manifest.json"));
  }
  const detail = failing
    .slice(0, 3)
    .map((c) => `${c["name"]}: ${typeof c["detail"] === "string" ? c["detail"] : "failed"}`)
    .join("; ");
  throw new CamwiseError(
    "toolpaths_invalid" as CamwiseError["errorName"],
    `stored toolpaths in ${jobDir} no longer validate (${detail}) — ` +
      "the verified stamps are synced to unverified in job.json + manifest.json; " +
      `regenerate toolpaths with \`camwise toolpaths ${jobDir}\`, then re-run ` +
      `\`camwise sim --verify ${jobDir}\` before posting G-code`,
    1,
  );
}

async function cmdGcodeVerify(
  ctx: CmdCtx,
  jobDir: string,
  postId: string,
): Promise<HandlerResult> {
  const body = gcodeBodyOrThrow(
    gcodeEnvelope(jobDir, postId, true, ctx.signal),
    "gcode verify",
    ["gcode_unverified", "gcode_sha_mismatch"],
  );
  // F1 slice (b): one entry per sheet on a multi-sheet job;
  // single-sheet is the one-element list, unchanged.
  const sheetEntries: Obj[] = Array.isArray(body["gcodes"])
    ? (body["gcodes"] as Obj[]).filter(isObj).map((e) => ({ ...e }))
    : isObj(body["gcode"])
      ? [{ ...(body["gcode"] as Obj) }]
      : [];
  const entry = sheetEntries[0] ?? {};
  const roundtrip = isObj(body["roundtrip"]) ? (body["roundtrip"] as Obj) : {};
  // B17 verified-gate: the round-trip passing is necessary, not
  // sufficient — the stamp also needs a passing sim for the
  // CURRENT toolpaths. The round-trip still runs (its numbers are
  // still recorded); the gate only decides what `verified` means.
  // The gate catches what the round-trip cannot: a +0.001 mm move
  // replays identically, but its fingerprint differs.
  const roundtripOk =
    body["ok"] === true &&
    sheetEntries.length > 0 &&
    sheetEntries.every((e) => e["verified"] === true);
  const { job } = loadJobFile(jobDir);
  const gate = simGate(job);
  const observed = roundtripOk && gate.open;
  // When the round-trip passed but the gate closed, the failure
  // message is the gate's (it names the fingerprint); when the
  // round-trip itself failed, the envelope's message stands.
  const gateFailMessage =
    roundtripOk && !gate.open
      ? `recorded G-code through ${postId} round-trips, but it is NOT verified: ${gate.message} — the entry is ` +
        `recorded unverified in job.json + manifest.json; the file is for inspection only, never ready to run`
      : null;
  const entries = Array.isArray(job["gcode"]) ? (job["gcode"] as Obj[]) : [];
  // Sync every recorded entry for this post (per sheet): a
  // sheet whose file verified keeps its stamp only while the
  // sim gate is open; a sheet that failed round-trip (or has
  // no envelope result) is stamped unverified.
  let changed = false;
  for (const recorded of entries.filter((e) => isObj(e) && e["post_id"] === postId)) {
    const result = sheetEntries.find((e) => e["sheet"] === recorded["sheet"] && e["side"] === recorded["side"]);
    const sheetObserved = observed && result?.["verified"] === true;
    if (Boolean(recorded["verified"]) !== sheetObserved) {
      recorded["verified"] = sheetObserved;
      changed = true;
    }
    // The reason rides with the stamp: set it when the gate
    // (not the round-trip) closed the stamp; clear it when the
    // stamp is true, and when the round-trip itself failed (the
    // round-trip failure is the reason there, carried in the
    // error message as before — no new code for it).
    if (sheetObserved || !roundtripOk) {
      if ("verified_reason" in recorded) {
        delete recorded["verified_reason"];
        changed = true;
      }
    } else if (recorded["verified_reason"] !== gate.reason) {
      recorded["verified_reason"] = gate.reason;
      changed = true;
    }
    const actualSha = result?.["sha256"];
    if (typeof actualSha === "string" && actualSha !== "" && recorded["sha256"] !== actualSha) {
      recorded["sha256"] = actualSha;
      changed = true;
      const outputs = job["outputs"];
      if (Array.isArray(outputs)) {
        for (const o of outputs as Obj[]) {
          if (isObj(o) && o["file"] === recorded["file"]) o["sha256"] = actualSha;
        }
      }
    }
  }
  if (changed) {
    // Refresh the derived motion record from the toolpaths
    // as they sit now before the validating publish — a hand
    // edit to the moves stales the recorded motion, and the
    // stale record must not block the stamp sync.
    await refreshToolpathsMotion(jobDir, job);
    await publishJobValidated(jobDir, job, "gcode_invalid");
  }
  const finalJob = job;
  finalJob["job_dir"] = resolve(jobDir);
  if (observed) {
    const lines = [
      `gcode for ${jobDir} (post ${postId}, verified)`,
      ...sheetEntries.map((e) => {
        const sha = typeof e["sha256"] === "string" ? e["sha256"] : "";
        const sheet = (typeof e["sheet"] === "number" ? `sheet ${e["sheet"] + 1} ` : "") + (typeof e["side"] === "string" ? `side ${e["side"]}: ` : "");
        return `  ${sheet}${e["file"]} — sha ${sha.slice(0, 12)}… matches the recorded entry`;
      }),
      `  round-trip: ${roundtrip["mismatched"] ?? "?"} mismatched / ${roundtrip["columns"] ?? "?"} columns after the ` +
        `band test (largest cluster ${roundtrip["maxCluster"] ?? "?"}, max diff ${roundtrip["maxDiffMm"] ?? "?"} mm)`,
    ];
    return {
      payload: { job: finalJob, gcode: entry, gcodes: sheetEntries, roundtrip },
      human: lines.join("\n"),
    };
  }
  // Refusal: in --json mode print nothing here — the error is
  // the only stdout object; the synced entry is on disk.
  if (!ctx.json) {
    console.log(
      [
        `gcode for ${jobDir} (post ${postId}, UNVERIFIED — do not run)`,
        ...sheetEntries.map(
          (e) =>
            `  ${typeof e["sheet"] === "number" ? `sheet ${e["sheet"] + 1}: ` : ""}${e["file"]} — the recorded stamp is now unverified in job.json + manifest.json; the file is for inspection only`,
        ),
      ].join("\n"),
    );
  }
  const name = typeof body["error"] === "string" ? body["error"] : "gcode_unverified";
  throw new CamwiseError(
    name as CamwiseError["errorName"],
    gateFailMessage ??
      (typeof body["message"] === "string"
        ? body["message"]
        : `recorded G-code through ${postId} does NOT verify — the entry is recorded unverified in job.json + manifest.json; the file is for inspection only, never ready to run`),
    1,
  );
}

export async function cmdGcode(ctx: CmdCtx, args: Record<string, unknown>): Promise<HandlerResult> {
  const jobDir = asStr(args["job_dir"], "job_dir");
  requireJobDir(jobDir);
  // Only the toolpaths presence + machine profile are read
  // from this load; the job itself is released before the
  // validate + envelope parses (v428kookabusgcodeoom: a
  // retained manifest job was ~490 MB beside the envelope's
  // own copy on fresh kookabus).
  const postId = await (async (): Promise<string> => {
    const { job: manifest } = loadJobFile(jobDir);
    if (!manifest["toolpaths"]) {
      throw new CamwiseError(
        "toolpaths_unavailable",
        `${jobDir} has no toolpaths — G-code is posted from the toolpaths. Run \`camwise toolpaths\` first`,
        1,
      );
    }
    return resolvePostId(manifest, asOptStr(args["post"]), ctx.home);
  })();
  // A stored job whose toolpaths no longer validate refuses here
  // (post and --verify alike) with its stamps synced unverified —
  // never a verified stamp, or a fresh post, off invalid toolpaths.
  refuseStoredInvalidToolpaths(jobDir);
  if (asBool(args["verify"])) return cmdGcodeVerify(ctx, jobDir, postId);
  const body = gcodeBodyOrThrow(gcodeEnvelope(jobDir, postId, false, ctx.signal), "gcode", ["gcode_unverified", "stock_probe_unverified", "flip_probe_unverified"]);
  // F1 slice (b): one entry per sheet on a multi-sheet job;
  // single-sheet is the one-element list, unchanged. A fresh
  // post replaces every entry for the post (including a stale
  // pre-slice-b merged entry with no sheet).
  const sheetEntries: Obj[] = (
    Array.isArray(body["gcodes"])
      ? (body["gcodes"] as Obj[]).filter(isObj)
      : isObj(body["gcode"])
        ? [body["gcode"] as Obj]
        : []
  ).map((e) => ({ ...e, generated_at: nowIso() }));
  const entry: Obj = sheetEntries[0] ?? {};
  const roundtrip = isObj(body["roundtrip"]) ? (body["roundtrip"] as Obj) : {};
  const posted = isObj(body["posted"]) ? (body["posted"] as Obj) : {};
  const { job } = loadJobFile(jobDir);
  let entries = Array.isArray(job["gcode"]) ? (job["gcode"] as Obj[]) : [];
  const replacedFiles = new Set(
    entries
      .filter((e) => isObj(e) && e["post_id"] === entry["post_id"])
      .map((e) => e["file"])
      .filter((f): f is string => typeof f === "string"),
  );
  entries = entries.filter((e) => !(isObj(e) && e["post_id"] === entry["post_id"]));
  entries.push(...sheetEntries);
  job["gcode"] = entries;
  let outputs = Array.isArray(job["outputs"]) ? (job["outputs"] as Obj[]) : [];
  const newFiles = new Set(sheetEntries.map((e) => e["file"]));
  outputs = outputs.filter(
    (o) => !(isObj(o) && (newFiles.has(o["file"]) || replacedFiles.has(o["file"] as string))),
  );
  for (const e of sheetEntries) outputs.push({ file: e["file"], sha256: e["sha256"] });
  // Stock-zero probe programs (v428stockprobe): recorded
  // beside the cutting entries, replaced per post like them;
  // a re-post with the probe config removed clears the stale
  // record instead of leaving a verified stamp for a cycle
  // the job no longer configures.
  const probeEntries: Obj[] = (
    Array.isArray(body["stock_probe_programs"])
      ? (body["stock_probe_programs"] as Obj[]).filter(isObj)
      : []
  ).map((e) => ({ ...e, generated_at: nowIso() }));
  const replacedProbeFiles = new Set(
    (Array.isArray(job["stock_probe_programs"]) ? (job["stock_probe_programs"] as Obj[]) : [])
      .filter((e) => isObj(e) && e["post_id"] === entry["post_id"])
      .map((e) => e["file"])
      .filter((f): f is string => typeof f === "string"),
  );
  let probePrograms = (
    Array.isArray(job["stock_probe_programs"]) ? (job["stock_probe_programs"] as Obj[]) : []
  ).filter((e) => !(isObj(e) && e["post_id"] === entry["post_id"]));
  probePrograms.push(...probeEntries);
  if (probePrograms.length > 0) job["stock_probe_programs"] = probePrograms;
  else delete job["stock_probe_programs"];
  const probeFiles = new Set(probeEntries.map((e) => e["file"]));
  outputs = outputs.filter(
    (o) => !(isObj(o) && (probeFiles.has(o["file"]) || replacedProbeFiles.has(o["file"] as string))),
  );
  for (const e of probeEntries) outputs.push({ file: e["file"], sha256: e["sha256"] });
  // Flip re-register programs (v428flipprobe): same merge.
  const flipEntries: Obj[] = (
    Array.isArray(body["flip_probe_programs"])
      ? (body["flip_probe_programs"] as Obj[]).filter(isObj)
      : []
  ).map((e) => ({ ...e, generated_at: nowIso() }));
  const replacedFlipFiles = new Set(
    (Array.isArray(job["flip_probe_programs"]) ? (job["flip_probe_programs"] as Obj[]) : [])
      .filter((e) => isObj(e) && e["post_id"] === entry["post_id"])
      .map((e) => e["file"])
      .filter((f): f is string => typeof f === "string"),
  );
  let flipPrograms = (
    Array.isArray(job["flip_probe_programs"]) ? (job["flip_probe_programs"] as Obj[]) : []
  ).filter((e) => !(isObj(e) && e["post_id"] === entry["post_id"]));
  flipPrograms.push(...flipEntries);
  if (flipPrograms.length > 0) job["flip_probe_programs"] = flipPrograms;
  else delete job["flip_probe_programs"];
  const flipFiles = new Set(flipEntries.map((e) => e["file"]));
  outputs = outputs.filter(
    (o) => !(isObj(o) && (flipFiles.has(o["file"]) || replacedFlipFiles.has(o["file"] as string))),
  );
  for (const e of flipEntries) outputs.push({ file: e["file"], sha256: e["sha256"] });
  job["outputs"] = outputs;
  const profile = job["machine_profile"];
  if (isObj(profile)) profile["post_processor"] = entry["post_id"];
  // Refresh the derived motion record first (V3.14): a hand
  // edit to the moves stales the recorded motion, and the
  // stale record must not block recording a fresh post.
  await refreshToolpathsMotion(jobDir, job);
  await publishJobValidated(jobDir, job, "gcode_invalid");
  // SSa setup-sheet packet (v428setupsheet): emitted beside
  // each posted .nc, built from the job as just published
  // (fingerprinted by its job.json bytes). Additive only —
  // the packet write touches no existing output. Emitted on
  // the unverified path too: the packet's preflight then
  // records gcode_verified=false, never a silent ready.
  const setupSheets = emitSetupSheets(
    jobDir,
    sheetEntries.map((e) => e["file"] as string),
    job,
  );
  const finalJob = job;
  finalJob["job_dir"] = resolve(jobDir);
  const verified =
    sheetEntries.length > 0 && sheetEntries.every((e) => e["verified"] === true) &&
    probeEntries.every((e) => e["verified"] === true) &&
    flipEntries.every((e) => e["verified"] === true);
  const lines = gcodeHumanLines(jobDir, entry, roundtrip, posted, verified);
  for (const e of probeEntries) {
    lines.push(
      `  stock probe: ${e["file"]} — ${e["verified"] === true ? "verified (parse + offset math; UNPROVEN on machine — dry-run first)" : "UNVERIFIED — do not run"}`,
    );
  }
  for (const e of flipEntries) {
    lines.push(
      `  flip probe: ${e["file"]} — ${e["verified"] === true ? "verified (parse + expected-reading math; UNPROVEN on machine — dry-run first)" : "UNVERIFIED — do not run"}`,
    );
  }
  for (const s of setupSheets) {
    lines.push(`  setup sheet: ${s.file} + ${s.markdown_file}`);
  }
  if (sheetEntries.length > 1) {
    lines.splice(
      1,
      1,
      ...sheetEntries.map(
        (e) =>
          `  sheet ${(e["sheet"] as number) + 1}: ${e["file"]} — ${e["verified"] === true ? "verified" : "UNVERIFIED — do not run"} (sha ${String(e["sha256"] ?? "").slice(0, 12)}…)`,
      ),
      `  ${posted["lines"] ?? "?"} lines total, ${roundtrip["movesParsed"] ?? "?"} moves parsed — entries written to job.json + manifest.json`,
    );
  }
  if (verified) {
    return {
      payload: {
        job: finalJob,
        gcode: entry,
        gcodes: sheetEntries,
        roundtrip,
        posted,
        setup_sheets: setupSheets,
        ...(probeEntries.length > 0 ? { stock_probe_programs: probeEntries } : {}),
        ...(flipEntries.length > 0 ? { flip_probe_programs: flipEntries } : {}),
      },
      human: lines.join("\n"),
    };
  }
  // Unverified: the entry IS published (above), but the
  // command fails. In --json mode print nothing here — the
  // error below is the only stdout object.
  if (!ctx.json) console.log(lines.join("\n"));
  throw new CamwiseError(
    (typeof body["error"] === "string" ? body["error"] : "gcode_unverified") as CamwiseError["errorName"],
    typeof body["message"] === "string"
      ? body["message"]
      : `posted G-code through ${entry["post_id"]} does NOT round-trip — the entry is recorded unverified in job.json + manifest.json; the file is for inspection only, never ready to run`,
    1,
  );
}

// ---------------------------------------------------------------- sim

export async function cmdSim(ctx: CmdCtx, args: Record<string, unknown>): Promise<HandlerResult> {
  if (asBool(args["seek"])) {
    if (asBool(args["verify"])) {
      throw new CamwiseError(
        "usage_error",
        "`camwise sim` takes exactly one of --verify / --seek",
        1,
      );
    }
    const move = typeof args["move"] === "number" ? args["move"] : null;
    const timeS = typeof args["time"] === "number" ? args["time"] : null;
    if ((move === null) === (timeS === null)) {
      throw new CamwiseError(
        "usage_error",
        "`camwise sim --seek` needs exactly one of --move N (move index) or --time T (cut seconds)",
        1,
      );
    }
    if (move !== null && move < 0) {
      throw new CamwiseError("usage_error", "--move needs a non-negative integer", 1);
    }
    if (timeS !== null && timeS < 0) {
      throw new CamwiseError("usage_error", "--time needs a non-negative number of seconds", 1);
    }
    const jobDir = asStr(args["job_dir"], "job_dir");
    requireJobDir(jobDir);
    const body = await simSeekEnvelope(jobDir, move, timeS, ctx.signal);
    throwIfNotOk(body);
    const stock = isObj(body["stock"]) ? (body["stock"] as Obj) : {};
    const seek = isObj(body["seek"]) ? (body["seek"] as Obj) : {};
    const lines = [
      `sim seek for ${jobDir}: move ${body["move"]} of ${body["total_moves"]} ` +
        `(${body["time_s"]} s of ${body["total_seconds"]} s cut time)`,
      `  delta log: ${body["delta_log"]} ` +
        `(${body["delta_file"] ?? "rebuilt in memory — run `camwise sim --verify` to write it"})`,
      `  stock: ${stock["columns_lowered"] ?? "?"} columns lowered, ` +
        `min height ${stock["min_height_mm"] ?? "?"} mm, ` +
        `volume removed ${stock["volume_removed_mm3"] ?? "?"} mm3 ` +
        `(${stock["volume_fraction"] ?? "?"} of the stock)`,
      `  seek took ${seek["seek_ms"] ?? "?"} ms (${seek["resimulated_moves"] ?? "?"} moves re-simulated, ` +
        `+${seek["applied_chunks"] ?? "?"} chunks, -${seek["reverted_chunks"] ?? "?"} chunks)`,
    ];
    return { payload: body, human: lines.join("\n") };
  }
  if (!asBool(args["verify"])) {
    throw new CamwiseError(
      "usage_error",
      "`camwise sim` only runs as `camwise sim --verify <job-dir>` (headless verification, V3.4) or `camwise sim --seek <job-dir> --move N | --time T` (headless seek, V3.5)",
      1,
    );
  }
  const jobDir = asStr(args["job_dir"], "job_dir");
  requireJobDir(jobDir);
  // Presence check only; released before validate + sim
  // parse the job again (v428kookabusgcodeoom).
  {
    const { job: manifest } = loadJobFile(jobDir);
    if (!manifest["toolpaths"]) {
      throw new CamwiseError(
        "toolpaths_unavailable",
        `${jobDir} has no toolpaths — the sim simulates the toolpaths. Run \`camwise toolpaths\` first`,
        1,
      );
    }
  }
  // Same stored-invalid refusal as cmdGcode, before the sim runs:
  // the publish after a full sim would refuse anyway, leaving the
  // old fingerprint + verified stamps on disk.
  refuseStoredInvalidToolpaths(jobDir);
  const body = simVerifyEnvelope(jobDir, ctx.signal);
  throwIfNotOk(body);
  const { job } = loadJobFile(jobDir);
  // B17 gate (fix M3): the fingerprint means "a FULLY passing sim
  // ran for exactly these toolpaths" (Check A AND Check B). A
  // Check B failure still publishes the `validation` section (for
  // diagnosis, as F10 intends) and the sim section's diagnostics —
  // but WITHOUT the fingerprint, so the failed sim can never gate
  // a post open. Assigning the stripped section also replaces any
  // fingerprint a previous passing sim left, so a re-run that now
  // fails cannot ride on the old stamp. Only "fail" strips it:
  // "pass" and "expected_extra" are passing verdicts.
  const validationFailed =
    isObj(body["validation"]) && (body["validation"] as Obj)["verdict"] === "fail";
  // Clamp collision (v428clampcollision, COa): same gate rule
  // as check B — a tool cylinder overlapping a placed clamp
  // means the job would crash on the machine, so the sim is
  // not fully passing and stamps no fingerprint, whatever the
  // stock checks say.
  const clampSection = isObj(body["clamp_collision"])
    ? (body["clamp_collision"] as Obj) : null;
  const clampFailed = clampSection !== null && clampSection["verdict"] === "fail";
  // Holder collision (v428holdercollision, COb): same gate
  // rule — a holder/shank cylinder overlapping a clamp or
  // the stock top crashes on the machine even when the
  // cutter clears, so no fingerprint stamps.
  const holderSection = isObj(body["holder_collision"])
    ? (body["holder_collision"] as Obj) : null;
  const holderFailed = holderSection !== null && holderSection["verdict"] === "fail";
  const simSection = isObj(body["sim"]) ? { ...(body["sim"] as Obj) } : {};
  if (validationFailed || clampFailed || holderFailed) delete simSection["toolpaths_sha256"];
  job["sim"] = simSection;
  // Check B (F10): the validation section lands beside `sim`
  // once check A passes — a failed check A is never diagnosed
  // by B, so the section is null then.
  if (body["validation"] != null) job["validation"] = body["validation"];
  // The clamp-collision section lands beside them when the job
  // carries placed clamps; a job whose clamps are gone drops
  // any stale verdict rather than keeping a pass/fail for
  // clamps that no longer exist.
  if (clampSection !== null) job["clamp_collision"] = clampSection;
  else delete job["clamp_collision"];
  if (holderSection !== null) job["holder_collision"] = holderSection;
  else delete job["holder_collision"];
  // Refresh the derived motion record first (the cmdGcode pattern):
  // a motion-only-stale stored job sims and stamps fresh, instead
  // of refusing at publish with the old stamps left on disk.
  await refreshToolpathsMotion(jobDir, job);
  await publishJobValidated(jobDir, job, "sim_invalid");
  const finalJob = job;
  finalJob["job_dir"] = resolve(jobDir);
  const sim = isObj(body["sim"]) ? (body["sim"] as Obj) : {};
  const counts = isObj(body["counts"]) ? (body["counts"] as Obj) : {};
  const timing = isObj(body["timing"]) ? (body["timing"] as Obj) : {};
  const glob = isObj(body["global"]) ? (body["global"] as Obj) : {};
  const lines = [
    `sim verified for ${jobDir} (pitch ${sim["pitch_mm"] ?? "?"} mm` +
      `${sim["pitch_coarse"] ? ", coarse" : ""}, ${counts["probes"] ?? "?"} probes, ` +
      `${counts["failed_probes"] ?? "?"} failed, ${glob["gouge_columns"] ?? "?"} gouge columns)`,
    `  sim ran in ${timing["sim_ms"] ?? "?"} ms (${timing["ratio_vs_plan"] ?? "?"}x real time); ` +
      "`sim` section written to job.json + manifest.json",
  ];
  const seek = isObj(body["seek"]) ? (body["seek"] as Obj) : null;
  if (seek !== null) {
    lines.push(
      `  delta log: ${seek["file"] ?? "?"} — ${seek["slices"] ?? "?"} slices, ` +
        `${seek["entries"] ?? "?"} entries, ${seek["checkpoints"] ?? "?"} checkpoints, ` +
        `${seek["bytes"] ?? "?"} bytes`,
    );
  }
  // Check B (F10): report the per-part verdicts. A FAIL verdict
  // fails the command (after publishing — the validation section
  // lands in job.json, and the sim section lands WITHOUT its
  // fingerprint, so the failed sim can never gate a post open)
  // so the job never proceeds to G-code posting.
  const validation = isObj(body["validation"]) ? (body["validation"] as Obj) : null;
  if (validation !== null) {
    const parts = Array.isArray(validation["parts"]) ? (validation["parts"] as Obj[]) : [];
    const summary = parts.map((p) => `${p["part"]}: ${p["verdict"]}`).join(", ");
    lines.push(`  stock validation: ${validation["verdict"] ?? "?"} (${summary})`);
    for (const p of parts) {
      if (typeof p["note"] === "string" && p["note"] !== "") lines.push(`    ${p["part"]}: ${p["note"]}`);
    }
  }
  // Clamp collision (COa): report the verdict, and fail the
  // command by name after publishing (the section lands in
  // job.json, the fingerprint does not) so the job never
  // proceeds to G-code posting with a clamp in the toolpath.
  // Named before a check B failure when both fire: the crash
  // is the more urgent diagnosis, and the message says check B
  // failed too.
  if (clampSection !== null) {
    lines.push(
      `  clamp collision: ${clampSection["verdict"] ?? "?"} ` +
        `(${clampSection["clamps_checked"] ?? "?"} clamps, ` +
        `${clampSection["collision_count"] ?? "?"} collisions, ` +
        `min clearance ${clampSection["min_clearance_mm"] ?? "?"} mm)`,
    );
  }
  if (holderSection !== null) {
    lines.push(
      `  holder collision: ${holderSection["verdict"] ?? "?"} ` +
        `(${holderSection["clamps_checked"] ?? "?"} clamps, ` +
        `${holderSection["collision_count"] ?? "?"} collisions, ` +
        `min clearance ${holderSection["min_clearance_mm"] ?? "?"} mm)`,
    );
  }
  if (clampFailed) {
    if (!ctx.json) console.log(lines.join("\n"));
    throw new CamwiseError(
      "clamp_collision",
      `clamp collision for ${jobDir}: ${typeof body["message"] === "string" ? body["message"] : "tool cylinder overlaps a placed clamp"}` +
        (validationFailed ? "; stock validation also failed — see job.json \"validation\"" : "") +
        `; see job.json "clamp_collision"`,
      1,
    );
  }
  if (holderFailed) {
    if (!ctx.json) console.log(lines.join("\n"));
    throw new CamwiseError(
      "holder_collision",
      `holder collision for ${jobDir}: ${typeof body["message"] === "string" ? body["message"] : "holder cylinder overlaps a placed clamp or the stock top"}` +
        (validationFailed ? "; stock validation also failed — see job.json \"validation\"" : "") +
        `; see job.json "holder_collision"`,
      1,
    );
  }
  if (validation !== null) {
    const parts = Array.isArray(validation["parts"]) ? (validation["parts"] as Obj[]) : [];
    if (validation["verdict"] === "fail") {
      const firstFail = parts.find((p) => p["verdict"] === "fail");
      const code = typeof firstFail?.["error"] === "string" ? (firstFail["error"] as string) : "stock_invalid";
      const detail = typeof firstFail?.["note"] === "string" ? (firstFail["note"] as string) : "";
      if (!ctx.json) console.log(lines.join("\n"));
      throw new CamwiseError(
        code as CamwiseError["errorName"],
        `stock validation failed for ${jobDir} (${code}): ${detail} — the finished stock is not the part; see job.json "validation"`,
        1,
      );
    }
  }
  return { payload: { job: finalJob }, human: lines.join("\n") };
}

// ---------------------------------------------------------------- library commands

export async function cmdMachine(ctx: CmdCtx, args: Record<string, unknown>): Promise<HandlerResult> {
  const data = loadMachine(ctx.home) as unknown as Obj;
  if (asStr(args["action"], "action") === "show") {
    const bed = isObj(data["bed"]) ? (data["bed"] as Obj) : {};
    const tTrack = isObj(data["t_track"]) ? (data["t_track"] as Obj) : {};
    const slots = Array.isArray(tTrack["slots"]) ? (tTrack["slots"] as unknown[]) : [];
    const lines = [
      `machine: ${data["id"]} — ${data["name"]}`,
      // Bed and slot widths are floats in machine.json
      // (1222.4, 8.0) — pyRaw keeps the ".0" that a bare
      // interpolation of the JSON number drops.
      `bed: ${pyRaw(bed["width_mm"])} x ${pyRaw(bed["depth_mm"])} mm`,
      `controller: ${data["controller"]} (informational in V2)`,
      `post processor: ${data["post_processor"] ?? "not set (camwise gcode defaults to masso-mm)"}`,
      `T-track: ${slots.length} slot(s), width ${pyRaw(tTrack["slot_width_mm"])} mm` +
        (tTrack["placeholder"] ? " — PLACEHOLDER, measure your bed before V2.9 guides" : ""),
      `version: ${data["version"]}`,
    ];
    if (data["default_material"] !== null && data["default_material"] !== undefined) {
      lines.push(`default material: ${data["default_material"]}`);
    }
    return { payload: { machine: data }, human: lines.join("\n") };
  }
  // validate
  const bed = isObj(data["bed"]) ? (data["bed"] as Obj) : {};
  const tTrack = isObj(data["t_track"]) ? (data["t_track"] as Obj) : {};
  const slots = Array.isArray(tTrack["slots"]) ? (tTrack["slots"] as unknown[]) : [];
  return {
    payload: {
      valid: true,
      machine: { id: data["id"], name: data["name"], version: data["version"] },
    },
    human:
      `machine profile OK: ${data["id"]} (${data["name"]}) — bed ` +
      `${pyRaw(bed["width_mm"])} x ${pyRaw(bed["depth_mm"])} mm, ${slots.length} T-track slot(s)`,
  };
}

export async function cmdTools(ctx: CmdCtx, args: Record<string, unknown>): Promise<HandlerResult> {
  const data = loadTools(ctx.home) as unknown as Obj;
  const tools = Array.isArray(data["tools"]) ? (data["tools"] as Obj[]) : [];
  if (asStr(args["action"], "action") === "list") {
    const lines: string[] = [];
    if (tools.length === 0) {
      lines.push(
        "no tools recorded yet — the planner behaves exactly as in V1 (every tool shows unowned)",
      );
    }
    for (const t of tools) {
      const feeds = t["feeds"];
      lines.push(
        `  ${t["id"]}: ${t["kind"]} ${t["dia_mm"]} mm (${t["native_label"]})` +
          (feeds ? " — feeds overridden" : ""),
      );
      if (t["notes"]) lines.push(`    ${t["notes"]}`);
    }
    return { payload: { tools: data }, human: lines.join("\n") };
  }
  return {
    payload: { valid: true, tools: { version: data["version"], count: tools.length } },
    human: `tool inventory OK: ${tools.length} tool(s), version ${data["version"]}`,
  };
}

export async function cmdClamps(ctx: CmdCtx, args: Record<string, unknown>): Promise<HandlerResult> {
  const data = loadClamps(ctx.home) as unknown as Obj;
  const clamps = Array.isArray(data["clamps"]) ? (data["clamps"] as Obj[]) : [];
  // The footprint ints/floats come from the raw file's
  // literals (Python's json keeps them; JSON.parse does not).
  let intPaths: Set<string> | undefined;
  try {
    intPaths = jsonIntPaths(readFileSync(join(ctx.home, "clamps.json"), "utf-8"));
  } catch {
    intPaths = undefined;
  }
  if (asStr(args["action"], "action") === "list") {
    const lines: string[] = [];
    if (clamps.length === 0) lines.push("no clamps recorded yet");
    for (let ci = 0; ci < clamps.length; ci++) {
      const c = clamps[ci]!;
      // keep-out is an int in the shipped file (10, 5) — an
      // integral float would print "10.0", so it goes through
      // the int-paths check like the footprint.
      const keepOut =
        typeof c["keep_out_mm"] === "number" && intPaths?.has(`clamps[${ci}].keep_out_mm`)
          ? pyInt(c["keep_out_mm"])
          : pyRaw(c["keep_out_mm"]);
      lines.push(
        `  ${c["id"]}: ${c["method"]}, footprint ${pyList(c["footprint_mm"], intPaths, `clamps[${ci}].footprint_mm`)} mm, ` +
          `keep-out ${keepOut} mm, ${c["t_track"] ? "T-track" : "off-track"}, count ${c["count"]}`,
      );
      if (c["notes"]) lines.push(`    ${c["notes"]}`);
    }
    return { payload: { clamps: data }, human: lines.join("\n") };
  }
  return {
    payload: { valid: true, clamps: { version: data["version"], count: clamps.length } },
    human: `clamp inventory OK: ${clamps.length} method(s), version ${data["version"]}`,
  };
}

export async function cmdPreferences(
  ctx: CmdCtx,
  args: Record<string, unknown>,
): Promise<HandlerResult> {
  const data = loadPreferences(ctx.home) as unknown as Obj;
  if (asStr(args["action"], "action") === "show") {
    // Ints vs floats come from the raw file's literals
    // (Python's json keeps them; JSON.parse does not).
    let intPaths: Set<string> | undefined;
    try {
      intPaths = jsonIntPaths(readFileSync(join(ctx.home, "preferences.json"), "utf-8"));
    } catch {
      intPaths = undefined;
    }
    const lines = ["preferences:"];
    for (const key of Object.keys(data).sort()) {
      lines.push(`  ${key}: ${pyRepr(data[key], false, intPaths, key)}`);
    }
    return { payload: { preferences: data }, human: lines.join("\n") };
  }
  return {
    payload: { valid: true, preferences: { count: Object.keys(data).length } },
    human: `preferences OK: ${Object.keys(data).length} setting(s)`,
  };
}

// ---------------------------------------------------------------- build-view3d / serve / init

export async function cmdBuildView3d(
  ctx: CmdCtx,
  args: Record<string, unknown>,
): Promise<HandlerResult> {
  const [_code, body] = await runView3dBuild(asBool(args["force"]));
  const built = body !== null && body["built"] === true;
  const payload = {
    built,
    bundle: body !== null ? (body["bundle"] ?? null) : null,
    reason: body !== null ? (body["reason"] ?? null) : null,
  };
  const human = built
    ? `view3d bundle built: ${body!["bundle"]} (${body!["reason"]})`
    : `view3d bundle up to date: ${(body !== null && body["bundle"]) || "server/public/vendor/view3d.js"}`;
  return { payload, human };
}

function openBrowser(url: string): void {
  // Best-effort — a machine with no browser is fine; the URL
  // is printed either way, and a failure here is never fatal.
  try {
    const child = spawn("xdg-open", [url], { stdio: "ignore", detached: true });
    child.on("error", () => progress(`no browser opened automatically — open ${url} by hand`));
    child.unref();
  } catch {
    progress(`no browser opened automatically — open ${url} by hand`);
  }
}

async function stopServerProc(
  proc: ChildProcess,
  exited: Promise<number | null>,
): Promise<number | null> {
  try {
    if (proc.pid !== undefined) process.kill(-proc.pid, "SIGTERM");
  } catch {
    // Already gone.
  }
  const code = await Promise.race([
    exited,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
  ]);
  if (code === null) {
    try {
      if (proc.pid !== undefined) process.kill(-proc.pid, "SIGKILL");
    } catch {
      // Already gone.
    }
    return exited;
  }
  return code;
}

export async function cmdServe(ctx: CmdCtx, args: Record<string, unknown>): Promise<HandlerResult> {
  const port = asNum(args["port"], 3000);
  const serverDir = join(repoRoot(), "server");
  const serverTs = join(serverDir, "server.ts");
  if (!existsSync(serverTs)) {
    throw new CamwiseError(
      "server_not_built",
      `the Bun web server (V2.5) is not built — server.ts does not exist under ${serverDir}, so \`camwise serve\` (port ${port}) cannot start it.`,
      1,
    );
  }
  const bun = bunExecutableWithDevFallback("bun_not_found");
  // The 3D view bundle is a build artifact: build it when it
  // is missing or stale, before the server starts serving it.
  // Best-effort — a failed build never blocks the server.
  try {
    await runView3dBuild(false);
  } catch (e) {
    if (e instanceof CamwiseError) {
      progress(
        `warning: 3D view bundle not built (${e.errorName}: ${e.message}) — the view will fall back to the toolpath list`,
      );
    } else {
      throw e;
    }
  }
  const url = `http://127.0.0.1:${port}`;
  // Classified preflight (v426servehungport): only a refused
  // probe proves the port free and spawns; an answering
  // same-home camwise server is reused instead of failing to
  // bind (unchanged); a hung / resetting / foreign occupant
  // fails fast with the occupant named — never spawned into,
  // never adopted, never killed.
  const preflight = assessServePreflight(await probeServeHealth(url), port, ctx.home);
  if (preflight.action === "fail") {
    throw new CamwiseError("server_failed", preflight.message, 1);
  }
  if (preflight.action === "reuse") {
    progress(`camwise server already running at ${url}`);
    openBrowser(url);
    return { payload: { server: url, reused: true }, human: "", noEnvelope: true };
  }
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  env["PORT"] = String(port);
  let proc: ChildProcess;
  try {
    proc = spawn(bun, ["run", "server.ts", "--port", String(port)], {
      cwd: serverDir,
      env,
      // Own process group on POSIX, so stopping the CLI can
      // take the `bun run` wrapper AND the server it spawns
      // (see stopServerProc).
      detached: process.platform !== "win32",
      stdio: "inherit",
    });
  } catch (e) {
    throw new CamwiseError(
      "server_failed",
      `could not start bun: ${e instanceof Error ? e.message : String(e)}`,
      1,
    );
  }
  // The exit promise (resolved once, by either exit or error).
  const exited = new Promise<number | null>((resolve) => {
    proc.on("exit", (code) => resolve(code));
    proc.on("error", () => resolve(null));
  });
  // SIGTERM (e.g. a supervisor killing the CLI) must stop the
  // server too — the default handling kills this process
  // outright and orphans the Bun child. The handler only kills
  // the process group, then exits; the SIGINT handler stops
  // the server and lets the wait below return 0 (the Python
  // KeyboardInterrupt path).
  let stopping = false;
  let interrupted = false;
  const onSigterm = (): void => {
    if (stopping) return;
    stopping = true;
    try {
      if (proc.pid !== undefined) process.kill(-proc.pid, "SIGTERM");
    } catch {
      // Already gone.
    }
    process.exit(128 + 15);
  };
  const onSigint = (): void => {
    if (stopping) return;
    stopping = true;
    interrupted = true;
    progress("stopping the camwise server...");
    void stopServerProc(proc, exited);
  };
  process.on("SIGTERM", onSigterm);
  process.on("SIGINT", onSigint);
  try {
    const deadline = Date.now() + 30_000;
    for (;;) {
      const outcome = await Promise.race([
        exited.then((c) => ({ exited: true as const, code: c })),
        new Promise<{ exited: false }>((resolve) => setTimeout(() => resolve({ exited: false }), 500)),
      ]);
      if (outcome.exited) {
        // An occupant racing in after preflight kills the
        // child EADDRINUSE; probe once (5 s budget, as at
        // preflight) so the outcome names it instead of
        // staying generic. A proven same-home server that
        // raced in reuses exactly like preflight reuse — our
        // child is already dead and the answering server is
        // proven same-home by the same probe. Refused keeps
        // the generic child-error message.
        const verdict = assessServePreflight(await probeServeHealth(url), port, ctx.home);
        if (verdict.action === "reuse") {
          progress(`camwise server already running at ${url}`);
          openBrowser(url);
          return { payload: { server: url, reused: true }, human: "", noEnvelope: true };
        }
        throw new CamwiseError(
          "server_failed",
          verdict.action === "fail"
            ? `bun exited (code ${outcome.code}) before the server answered on port ${port}: ${verdict.message}`
            : `bun exited (code ${outcome.code}) before the server answered on port ${port} — run \`bun run server.ts\` in the server dir to see the error`,
          1,
        );
      }
      // Spawned-phase probe at 2 s: the loop retries, so a
      // shorter budget keeps child-exit detection responsive
      // while our own child may still be coming up slowly.
      const probe = await probeServeHealth(url, 2000);
      if (probe.outcome === "answered") {
        const verdict = assessServePreflight(probe, port, ctx.home);
        if (verdict.action === "reuse") break;
        if (verdict.action === "fail") {
          // A foreign occupant raced in and is answering;
          // never adopt it (the finally stops our own child).
          throw new CamwiseError("server_failed", verdict.message, 1);
        }
      }
      // Refused / timeout / error while our child starts:
      // wait — the child may still be coming up slowly.
      if (Date.now() >= deadline) {
        await stopServerProc(proc, exited);
        throw new CamwiseError(
          "server_failed",
          `the server did not answer ${url}/api/health within 30 s (last probe: ${probe.outcome}${probe.errorCode ? ` ${probe.errorCode}` : ""}) — run \`bun run server.ts\` in the server dir to see the error`,
          1,
        );
      }
    }
    progress(`camwise server running at ${url} (Ctrl-C to stop; stopping the CLI stops the server)`);
    openBrowser(url);
    const code = await exited;
    if (!interrupted && code !== 0) {
      // The answering server may not have been our child: a
      // same-home server racing in can answer the loop probe
      // while our child dies EADDRINUSE, and a supervisor may
      // have restarted a crashed server. Re-probe once: proven
      // same-home still answering reuses, a named occupant
      // fails named, refused means our child simply died and
      // its exit code stands.
      const verdict = assessServePreflight(await probeServeHealth(url), port, ctx.home);
      if (verdict.action === "reuse") {
        progress(`camwise server already running at ${url}`);
        return { payload: { server: url, reused: true }, human: "", noEnvelope: true };
      }
      if (verdict.action === "fail") {
        throw new CamwiseError("server_failed", verdict.message, 1);
      }
    }
    return {
      payload: { server: url },
      human: "",
      exitCode: interrupted ? 0 : (code ?? 0),
      noEnvelope: true,
    };
  } finally {
    process.off("SIGTERM", onSigterm);
    process.off("SIGINT", onSigint);
    // If the server is still running (an exception escaped
    // before the wait completed), stop it; after a normal
    // exit this is a no-op (the group is already gone).
    await stopServerProc(proc, exited);
  }
}

export async function cmdInit(ctx: CmdCtx, _args: Record<string, unknown>): Promise<HandlerResult> {
  let home: string;
  try {
    home = resolveHome();
  } catch (e) {
    if (e instanceof CamwiseError) throw new CamwiseError(configErrorName(e.message), e.message, 1);
    throw e;
  }
  try {
    initHome(home, repoRoot());
  } catch (e) {
    if (e instanceof CamwiseError) {
      if (e.errorName === "home_already_initialized") throw e;
      if (e.errorName === "config_error" && e.message.includes("shipped example")) {
        throw new CamwiseError("internal_error", e.message, 2);
      }
      throw new CamwiseError(configErrorName(e.message), e.message, 1);
    }
    throw e;
  }
  const files: Obj = {};
  for (const name of ["machine.json", "tools.json", "clamps.json", "preferences.json"]) {
    files[name] = join(home, name);
  }
  const lines = [`library home: ${home}`];
  for (const [name, path] of Object.entries(files)) lines.push(`  ${name}: ${path}`);
  lines.push(
    "Edit these files to match your machine, tools, and clamps — they live outside the repo, so a git pull never clobbers them.",
  );
  return { payload: { home: { path: home, files } }, human: lines.join("\n") };
}