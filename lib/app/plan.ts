// app/plan.ts — the plan / check / rerun orchestration
// (V4.7).
//
// The in-library pipeline driver: it replaces
// plan_child_argv + the v1 scripts (step_to_vcarve.py /
// multi_part.py) with the stages — classify → orient →
// layout → plan → the manifest conversion — driven end to
// end, instead of runMultiPart being the only entry point.
// The delegated commands (toolpaths, gcode, sim, ...) still
// shell out (commands.ts); this module owns only the
// pipeline itself.
//
// Flow (mldxf.py cmd_plan, same order): fail fast on a bad
// STEP (missing file, unreadable, no solids); count the
// solids with the kernel (the count decides the pipeline
// path and must agree with what the classifier sees — the
// Python probe cost one build123d import, ~15 s; the kernel
// import is the same call, in-process); run the stages into
// a temporary sibling dir; in check mode return the counts
// and write nothing; in dxf mode swap the files and return
// the counts; otherwise snapshot the config, fix up the
// temp paths, assemble the job, assert no temp path remains,
// and swap the finished job into place. A crashed run never
// leaves a half-written job dir (the temp dir is removed by
// the finally; the pre-existing job dir is untouched).
//
// The single-part path (one solid) never packs: classify
// (as-is, with --auto-orient when --auto) → plan → the flat
// assembly. The multi-part path runs the full stages.
// Check classifies only (the search + pack still run, so the
// counts are the final orientation's — as in the Python
// --mode check) and writes nothing.

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import {
  CamwiseError,
  jobDirFromPath,
  loadMachine,
  throwIfCancelled,
  type ConfigSnapshot,
  type Machine,
  type ResolvedConfig,
  type RunConfig,
} from "../model/index.ts";
import {
  assembleJob,
  assembleSinglePart,
  assertNoPath,
  buildConfigSnapshot,
  fixupOutdirPaths,
  makeTempSibling,
  sha256File,
  swapIntoPlace,
  type AssembleInput,
  type CliFlags,
} from "./assemble.ts";
import {
  classify,
  classifyStep,
  convertJobToManifest,
  layout,
  orient,
  plan,
  toolplanSettings,
  type PartsConfig,
} from "../pipeline/index.ts";
import type { CheckJob } from "./format.ts";
import { splitInlayPlugJob, type InlaySplitResult } from "./inlay_plug_job.ts";
import { progress } from "../model/index.ts";

export type PlanMode = "full" | "check" | "dxf" | "manifest";

export interface PlanArgs {
  step: string;
  out: string | null;
  parts: string | null;
  mode: PlanMode;
  only: string;
  minTool: number;
  material: string | null;
  plan: string;
  auto: boolean;
  /** B15: the recorded answer to an AUTO-ORIENT AMBIGUOUS
   * question (--orient-choice), null when none was given. */
  orientChoice: string | null;
  noEmbed: boolean;
  /** The --config path as given (null when none). */
  configPath: string | null;
  /** The parsed --config file (null when none). */
  configFile: RunConfig | null;
  /** The resolved run config (defaults + file + CLI). */
  config: ResolvedConfig;
  /** The resolved library home (for the default outdir). */
  home: string;
  /** Cancellation for the server's in-process runs (V4.10
   * slice C): the run's AbortSignal, threaded into the stage
   * context and checked between stages. Absent on the CLI. */
  signal?: AbortSignal | null;
  /** A rerun replay (cmd_rerun): the recorded snapshot is
   * authoritative, so the assembly reuses it (and the
   * original job id + machine profile) instead of building a
   * fresh snapshot; the pipeline reads a scratch copy of the
   * embedded STEP under the original stem; and onAssembled
   * runs inside the temp dir before the swap (the guides
   * replay + the v3 toolpaths regeneration). A replay in
   * check/dxf mode produces no manifest, so it fails
   * job_invalid — a job with no manifest cannot be
   * reproduced. */
  replay?: {
    snapshot: ConfigSnapshot;
    jobId: string;
    machineProfile: Machine | null;
    sourceStepRecorded: string;
    onAssembled?: (
      tmpdir: string,
      job: Record<string, unknown>,
    ) => Promise<Record<string, unknown>> | Record<string, unknown>;
  } | null;
}

export type PlanOutcome =
  | { kind: "check"; check: CheckJob }
  | {
      kind: "dxf";
      job: {
        command: "plan";
        source_step: string;
        path: string;
        mode: string;
        job_dir: string;
        layers: number;
        holes: number;
        pockets: number;
        flags: number;
        dxf: string;
      };
    }
  | { kind: "job"; job: Record<string, unknown> };

/** Count the STEP's solids with the kernel (the same call
 * the classifier uses). An unreadable STEP is a user error;
 * no solids is no_solids. */
export function countSolids(kernel: Kernel, stepPath: string): number {
  let shape;
  try {
    const data = readFileSync(stepPath);
    const bytes = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
    shape = kernel.importStep(bytes);
  } catch (e) {
    throw new CamwiseError(
      "step_unreadable",
      `cannot read STEP ${stepPath}: ${e instanceof Error ? e.message : String(e)}`,
      1,
    );
  }
  return kernel.getSubShapes(shape, "solid").length;
}

/** The default job id (mldxf.py cmd_plan): the local
 * timestamp + the step stem slug (lowercased, non-alnum →
 * "-", max 40 chars). */
export function defaultJobId(stepPath: string): string {
  const d = new Date();
  const pad = (n: number): string => String(n).padStart(2, "0");
  const stamp =
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
    `-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const slug = basename(stepPath)
    .replace(/\.step$/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return slug === "" ? stamp : `${stamp}-${slug}`;
}

/** Load and minimally validate a parts.json file (the
 * multi-part entries). A missing or malformed file is a
 * usage error — the CLI input is wrong, not the pipeline. */
export function loadPartsConfig(partsPath: string): PartsConfig {
  let text: string;
  try {
    text = readFileSync(partsPath, "utf-8");
  } catch {
    throw new CamwiseError("usage_error", `parts file not found: ${partsPath}`, 1);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new CamwiseError(
      "usage_error",
      `parts file ${partsPath} is not valid JSON: ${e instanceof Error ? e.message : String(e)}`,
      1,
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new CamwiseError("usage_error", `parts file ${partsPath} must be a JSON object`, 1);
  }
  const cfg = parsed as Record<string, unknown>;
  if ("parts" in cfg && !Array.isArray(cfg["parts"])) {
    throw new CamwiseError("usage_error", `parts file ${partsPath}: 'parts' must be a list`, 1);
  }
  return parsed as PartsConfig;
}

/** Resolve the outdir for a plan run: -o wins, else
 * <home>/jobs/<job-id>. The home must exist first — jobs
 * live under it by default, so the default outdir is
 * refused until the home is initialized. */
export function resolveOutdir(args: PlanArgs): string {
  if (args.out !== null && args.out !== "") return resolve(args.out);
  if (!existsSync(args.home)) {
    throw new CamwiseError(
      "home_not_initialized",
      `library home ${args.home} does not exist — run \`camwise init\` to create it (jobs live under <MLDXF_HOME>/jobs/ by default, so the home must exist first)`,
      1,
    );
  }
  return join(args.home, "jobs", defaultJobId(args.step));
}

function checkJobFromCounts(
  stepPath: string,
  pathKind: string,
  parts: CheckJob["parts"],
): CheckJob {
  const totals = {
    layers: parts.reduce((a, p) => a + p.layers, 0),
    holes: parts.reduce((a, p) => a + p.holes, 0),
    pockets: parts.reduce((a, p) => a + p.pockets, 0),
    flags: parts.reduce((a, p) => a + p.flags, 0),
  };
  return { command: "check", source_step: stepPath, path: pathKind, parts, totals };
}

/** The CLI flags for the config snapshot (the flags the
 * run was given, in the shape buildConfigSnapshot takes). */
function cliFlagsFor(args: PlanArgs, pathKind: string): CliFlags {
  return {
    mode: args.mode,
    only: args.only,
    minTool: args.minTool,
    material: args.material,
    plan: args.plan,
    auto: args.auto,
    orientChoice: args.orientChoice,
    parts: args.parts,
    pathKind,
  };
}

function assembleInputFor(
  args: PlanArgs,
  tmpdirPath: string,
  outdir: string,
  snapshot: { snapshot: ConfigSnapshot; machineProfile: Machine | null },
): AssembleInput {
  const replay = args.replay ?? null;
  return {
    config: args.config,
    tmpdir: tmpdirPath,
    jobId: replay !== null ? replay.jobId : basename(outdir),
    sourceStep: replay !== null ? replay.sourceStepRecorded : args.step,
    sourceStepSha256: sha256File(args.step),
    inputsEmbedded: !args.noEmbed,
    configSnapshot: replay !== null ? replay.snapshot : snapshot.snapshot,
    machineProfile: replay !== null ? replay.machineProfile : snapshot.machineProfile,
    stepSource: args.noEmbed ? null : args.step,
    partsSource: args.parts,
  };
}

/** In dxf mode the stages leave a top-level job.json +
 * manifest.json pair behind (layout()/plan() write the job
 * as they go); dxf mode publishes no job model, so both go
 * before the swap. */
function stripJobModel(tmpdirPath: string): void {
  rmSync(join(tmpdirPath, "job.json"), { force: true });
  rmSync(join(tmpdirPath, "manifest.json"), { force: true });
}

function dxfOutcome(
  args: PlanArgs,
  pathKind: string,
  outdir: string,
  counts: { layers: number; holes: number; pockets: number; flags: number },
): PlanOutcome {
  const stem = basename(args.step).replace(/\.step$/i, "");
  return {
    kind: "dxf",
    job: {
      command: "plan",
      source_step: args.step,
      path: pathKind,
      mode: args.mode,
      job_dir: resolve(outdir),
      layers: counts.layers,
      holes: counts.holes,
      pockets: counts.pockets,
      flags: counts.flags,
      dxf: join(resolve(outdir), `${stem}.dxf`),
    },
  };
}

/** Run a plan (mldxf.py cmd_plan's pipeline half). Returns
 * the outcome; the caller (commands.ts) renders the
 * envelope or the human summary. */
export async function runPlan(args: PlanArgs): Promise<PlanOutcome> {
  if (!existsSync(args.step)) {
    throw new CamwiseError("step_file_not_found", `STEP file not found: ${args.step}`, 1);
  }
  // The kernel is caller-owned (kernel.ts): dispose it on
  // every path. Undisposed kernels leaked their WASM heap
  // per plan/check leg until a finalizer ran — leg-over-leg
  // RSS growth in long-lived processes (v428heavysuitemem:
  // heavy suites OOM-killed solo in later e2e legs).
  const kernel = await createKernel();
  let nSolids: number;
  try {
    nSolids = countSolids(kernel, args.step);
    if (nSolids === 0) {
      throw new CamwiseError("no_solids", `no solids in STEP ${args.step}`, 1);
    }
  } catch (e) {
    kernel[Symbol.dispose]();
    throw e;
  }
  const pathKind = nSolids === 1 ? "single" : "multi";
  const script = pathKind === "single" ? "lib/pipeline/classify.ts" : "lib/pipeline/multipart.ts";
  // Progress goes to stderr (mldxf.py progress), so the
  // stdout envelope stays exactly one JSON object.
  progress(`${nSolids} solid(s) in STEP — ${pathKind}-part path (${script})`);
  if (pathKind === "single" && args.parts !== null) {
    progress("note: --parts is a multi-part option; ignored for a single-solid STEP");
  }
  const outdir = resolveOutdir(args);
  // The check outcome's job_dir is the outdir as given (the
  // dir does not exist in check mode, so it is not resolved —
  // mldxf.py cmd_plan's `str(outdir.resolve()) if
  // outdir.exists() else str(outdir)`).
  const outdirGiven =
    args.out !== null && args.out !== ""
      ? args.out
      : join(args.home, "jobs", defaultJobId(args.step));
  const tmp = makeTempSibling(outdir);
  // VCc inlay plug split (v428inlayplugjob): an assembled
  // pair job splits in the temp dir before the swap (female
  // rewritten in tmp, plug built in its own temp sibling);
  // the plug swaps in right after the female. A refused
  // split throws before any swap — prior job untouched, no
  // partial plug. No pair layers: null, byte-identical.
  const plugSplitRef: { current: InlaySplitResult | null } = { current: null };
  const maybeSplitInlay = (
    assembledJob: Record<string, unknown>,
  ): Record<string, unknown> => {
    plugSplitRef.current = splitInlayPlugJob({
      tmpDir: tmp, outdir, job: assembledJob,
      // The plug profile cut re-plans under the run's
      // toolplan settings (v428plugprofilecut).
      settings: toolplanSettings(
        args.config.toolplan, args.config.cut_direction,
        args.config.grain_direction, args.config.tool_crib, args.config.dogbone_relief,
      ),
    });
    return plugSplitRef.current ? plugSplitRef.current.femaleJob : assembledJob;
  };
  const swapPlugIntoPlace = (): void => {
    const plugSplit = plugSplitRef.current;
    if (!plugSplit) return;
    try {
      swapIntoPlace(plugSplit.plugTmpDir, plugSplit.plugOutdir);
    } catch (e) {
      throw new CamwiseError(
        "inlay_plug_job_unwritable",
        `inlay_plug_job_unwritable: the female job landed at ${outdir} but the plug job ` +
          `could not swap into ${plugSplit.plugOutdir} ` +
          `(${e instanceof Error ? e.message : String(e)}) — no partial plug job; ` +
          `rerun the female job to regenerate the pair`,
        1,
      );
    }
    plugSplitRef.current = null;
  };
  try {
    const partsCfg =
      pathKind === "multi" && args.parts !== null ? loadPartsConfig(args.parts) : null;
    // B14: the machine for the absurd-suggestion warning — the
    // bed rides in the stage context (stages.classify threads
    // it into the per-part reports) and into the manifest
    // conversion (the top-level report). A replay is
    // authoritative, so it uses the recorded machine profile,
    // not the live home; otherwise the load is best-effort —
    // a missing/unreadable machine.json means bed unknown
    // (the warning's bed leg is skipped, the thickness leg
    // still runs; a missing home never fails a plan —
    // snapshotLibraries' rule).
    let machine: Machine | null = null;
    if (args.replay) {
      machine = args.replay.machineProfile;
    } else {
      try {
        machine = loadMachine(args.home);
      } catch {
        machine = null;
      }
    }
    const ctx = {
      kernel,
      config: args.config,
      dir: jobDirFromPath(tmp),
      signal: args.signal,
      machine: machine ?? undefined,
    };
    const mode = args.mode;
    const material = args.material ?? args.config.material;

    // A replay reads a scratch copy of the embedded STEP under
    // the original stem (mldxf.py cmd_rerun): the DXF name, the
    // report title and manifest.txt's "# dxf:" line all come
    // from the original stem, and the embedded copy is
    // inputs/input.step. The scratch dir is deleted before the
    // fixup, as in Python (the per-part manifests record the
    // scratch path; the fixup rewrites it the same way).
    let pipelineStep = args.step;
    let scratchDir: string | null = null;
    if (args.replay) {
      scratchDir = join(tmp, ".mldxf_scratch");
      mkdirSync(scratchDir, { recursive: true });
      const stem = basename(args.replay.sourceStepRecorded).replace(/\.step$/i, "");
      pipelineStep = join(scratchDir, `${stem}.step`);
      copyFileSync(args.step, pipelineStep);
    }

    if (pathKind === "single") {
      const res = await classifyStep(kernel, pipelineStep, args.config, ctx.dir, {
        mode,
        minTool: args.minTool,
        only: args.only,
        material,
        autoOrient: args.auto,
        autoOrientChoice: args.orientChoice,
        // B4 (V4.25): the single-part path has no orient step, so
        // the classifier bottom-aligns the solid itself (z_min=0)
        // — otherwise the job publishes the STEP's raw Z frame.
        normalizeZ: true,
        // B14: the bed for the absurd-suggestion warning.
        bed: machine?.bed ?? null,
        signal: args.signal,
      });
      const man = res.parts[0]!;
      if (mode === "check") {
        if (args.replay) {
          throw new CamwiseError(
            "job_invalid",
            `rerun of ${args.out ?? outdir} produced no manifest.json — the recorded mode was 'check'; a job with no manifest cannot be reproduced`,
            1,
          );
        }
        const check = checkJobFromCounts(args.step, pathKind, [
          {
            label: null,
            layers: man.layers.length,
            holes: man.holes.length,
            pockets: man.pocket_count,
            flags: man.flags.length,
            flag_text: [...man.flags],
          },
        ]);
        check.job_dir = outdirGiven;
        return { kind: "check", check };
      }
      let job = res.job;
      // Single-part: no layout() runs, so the job's suggested
      // material is the part's own (the classifier's). plan()'s
      // facing fix-up and the generator's stock top both read
      // job.suggested_material — without this the fix-up sees
      // max z_top as the stock (excess 0) and DROPS the facing
      // the classifier emitted (machined: suggested 15 mm,
      // part 14 mm, facing 1.0 mm — the regen lost it until
      // this line landed), and the generator would face to a
      // zero-depth stock top. The multi path gets its suggested
      // material from layout() instead.
      if (job.suggested_material === null && man.suggested_material !== null) {
        job.suggested_material = man.suggested_material;
      }
      // Cancellation lands between stages (V4.10 slice C).
      throwIfCancelled(args.signal);
      job = plan(ctx, job, { plan: args.plan });
      if (mode === "dxf" && args.replay) {
        // A replay in dxf mode produces no manifest: the child
        // ran, but there is no job to reproduce.
        throw new CamwiseError(
          "job_invalid",
          `rerun of ${args.out ?? outdir} produced no manifest.json — the recorded mode was 'dxf'; a job with no manifest cannot be reproduced`,
          1,
        );
      }
      // The flat assembly owns the top-level artifacts for a
      // single part (no packing, no merge): it copies the
      // per-part report + DXF up, regenerates manifest.txt
      // unprefixed in full/manifest mode, and drops parts/.
      if (scratchDir !== null) rmSync(scratchDir, { recursive: true, force: true });
      fixupOutdirPaths(tmp, tmp, outdir);
      let flat = assembleSinglePart(
        job,
        man,
        assembleInputFor(
          args,
          tmp,
          outdir,
          buildConfigSnapshot(cliFlagsFor(args, pathKind), args.configPath, args.configFile, args.home),
        ),
        mode,
      );
      if (mode !== "dxf") flat = maybeSplitInlay(flat);
      if (args.replay?.onAssembled) {
        flat = await args.replay.onAssembled(tmp, flat);
      }
      assertNoPath(tmp, tmp);
      if (mode === "dxf") {
        stripJobModel(tmp);
        swapIntoPlace(tmp, outdir);
        return dxfOutcome(args, pathKind, outdir, {
          layers: job.layers.length,
          holes: job.parts[0]!.holes.length,
          pockets: job.parts[0]!.pocket_count,
          flags: job.flags.length,
        });
      }
      swapIntoPlace(tmp, outdir);
      if (plugSplitRef.current) flat["inlay_plug_job_dir"] = plugSplitRef.current.plugOutdir;
      swapPlugIntoPlace();
      flat["job_dir"] = resolve(outdir);
      flat["path"] = pathKind;
      return { kind: "job", job: flat };
    }

    // Multi-part: the full stages, then the conversion.
    // Cancellation lands between stages (V4.10 slice C) — the
    // stages themselves check per part / per orientation.
    // orient() follows immediately, so classify() takes the
    // light pre-pass skeleton (v428kookabustoolpathscost):
    // its full classification was discarded by orient()'s
    // bottom-aligned re-classification.
    let job = await classify(ctx, pipelineStep, { mode, classifyPrepass: true });
    throwIfCancelled(args.signal);
    job = await orient(ctx, job, {
      auto: args.auto,
      partsCfg,
      cfgFile: args.configFile,
      material,
      mode,
      only: args.only,
      minTool: args.minTool,
      plan: args.plan,
    });
    throwIfCancelled(args.signal);
    job = layout(ctx, job, { partsCfg, cfgFile: args.configFile, material, plan: args.plan });
    if (mode === "check") {
      if (args.replay) {
        throw new CamwiseError(
          "job_invalid",
          `rerun of ${args.out ?? outdir} produced no manifest.json — the recorded mode was 'check'; a job with no manifest cannot be reproduced`,
          1,
        );
      }
      const parts: CheckJob["parts"] = job.parts.map((p) => {
        const flagText = job.flags
          .filter((f) => f.startsWith(`[${p.name}] `))
          .map((f) => f.slice(`[${p.name}] `.length));
        return {
          // The label is the part's PREFIX (its name): Python's
          // parse_check_output takes it from multi_part.py's
          // "--- {prefix} (flip_x=..." header, not the stripped
          // label (P01_P01, not P01).
          label: p.name,
          layers: p.layers.length,
          holes: p.holes.length,
          pockets: p.pocket_count,
          flags: flagText.length,
          flag_text: flagText,
        };
      });
      const check = checkJobFromCounts(args.step, pathKind, parts);
      check.job_dir = outdirGiven;
      if (job.excluded_parts !== undefined) check.excluded_parts = job.excluded_parts;
      return { kind: "check", check };
    }
    job = plan(ctx, job, { plan: args.plan, material });
    throwIfCancelled(args.signal);
    await convertJobToManifest(kernel, pipelineStep, job, ctx.dir, {
      config: args.config,
      mode,
      minTool: args.minTool,
      only: args.only,
      plan: args.plan,
      partsCfg,
      cfgFile: args.configFile,
      // B14: the bed for the absurd-suggestion warning.
      bed: machine?.bed ?? null,
    });
    if (mode === "dxf" && args.replay) {
      // A replay in dxf mode produces no manifest: the child
      // ran, but there is no job to reproduce.
      throw new CamwiseError(
        "job_invalid",
        `rerun of ${args.out ?? outdir} produced no manifest.json — the recorded mode was 'dxf'; a job with no manifest cannot be reproduced`,
        1,
      );
    }
    if (scratchDir !== null) rmSync(scratchDir, { recursive: true, force: true });
    fixupOutdirPaths(tmp, tmp, outdir);
    if (mode === "dxf") {
      // No job model in dxf mode: the merged DXF + report.md
      // (and the per-part files) are already in place.
      stripJobModel(tmp);
      assertNoPath(tmp, tmp);
      swapIntoPlace(tmp, outdir);
      return dxfOutcome(args, pathKind, outdir, {
        layers: job.layers.length,
        holes: job.parts.reduce((a, p) => a + p.holes.length, 0),
        pockets: job.parts.reduce((a, p) => a + p.pocket_count, 0),
        flags: job.flags.length,
      });
    }
    let assembled = assembleJob(
      job,
      assembleInputFor(
        args,
        tmp,
        outdir,
        buildConfigSnapshot(cliFlagsFor(args, pathKind), args.configPath, args.configFile, args.home),
      ),
    );
    assembled = maybeSplitInlay(assembled);
    if (args.replay?.onAssembled) {
      assembled = await args.replay.onAssembled(tmp, assembled);
    }
    assertNoPath(tmp, tmp);
    swapIntoPlace(tmp, outdir);
    if (plugSplitRef.current) assembled["inlay_plug_job_dir"] = plugSplitRef.current.plugOutdir;
    swapPlugIntoPlace();
    assembled["job_dir"] = resolve(outdir);
    assembled["path"] = pathKind;
    return { kind: "job", job: assembled };
  } finally {
    // After a successful swap tmp no longer exists; after
    // any failure this removes the half-written temp dir. The
    // finished job dir (or the pre-existing one, on failure)
    // is untouched.
    rmSync(tmp, { recursive: true, force: true });
    if (plugSplitRef.current) rmSync(plugSplitRef.current.plugTmpDir, { recursive: true, force: true });
    kernel[Symbol.dispose]();
  }
}

/** Run a check (mldxf.py cmd_check): classify only, write
 * nothing for VCarve, into a scratch dir that is deleted
 * afterwards. */
export async function runCheck(args: PlanArgs): Promise<CheckJob> {
  if (!existsSync(args.step)) {
    throw new CamwiseError("step_file_not_found", `STEP file not found: ${args.step}`, 1);
  }
  // The kernel is caller-owned (kernel.ts): dispose it on
  // every path. Undisposed kernels leaked their WASM heap
  // per plan/check leg until a finalizer ran — leg-over-leg
  // RSS growth in long-lived processes (v428heavysuitemem:
  // heavy suites OOM-killed solo in later e2e legs).
  const kernel = await createKernel();
  let nSolids: number;
  try {
    nSolids = countSolids(kernel, args.step);
    if (nSolids === 0) {
      throw new CamwiseError("no_solids", `no solids in STEP ${args.step}`, 1);
    }
  } catch (e) {
    kernel[Symbol.dispose]();
    throw e;
  }
  const pathKind = nSolids === 1 ? "single" : "multi";
  const script = pathKind === "single" ? "lib/pipeline/classify.ts" : "lib/pipeline/multipart.ts";
  progress(`${nSolids} solid(s) in STEP — ${pathKind}-part path (${script}), classify only`);
  const scratch = mkdtempSync(join(tmpdir(), "camwise_check_"));
  try {
    const partsCfg =
      pathKind === "multi" && args.parts !== null ? loadPartsConfig(args.parts) : null;
    const ctx = { kernel, config: args.config, dir: jobDirFromPath(scratch) };
    const material = args.material ?? args.config.material;
    if (pathKind === "single") {
      const res = await classifyStep(kernel, args.step, args.config, ctx.dir, {
        mode: "check",
        minTool: args.minTool,
        only: args.only,
        material,
        autoOrient: args.auto,
        autoOrientChoice: args.orientChoice,
        // B4 (V4.25): same normalization as the plan path, so
        // `check` and `plan` report the same (normalized) Z.
        normalizeZ: true,
      });
      const man = res.parts[0]!;
      return checkJobFromCounts(args.step, pathKind, [
        {
          label: null,
          layers: man.layers.length,
          holes: man.holes.length,
          pockets: man.pocket_count,
          flags: man.flags.length,
          flag_text: [...man.flags],
        },
      ]);
    }
    let job = await classify(ctx, args.step, { mode: "check", classifyPrepass: true });
    job = await orient(ctx, job, {
      auto: args.auto,
      partsCfg,
      cfgFile: args.configFile,
      material,
      mode: "check",
      only: args.only,
      minTool: args.minTool,
      plan: args.plan,
    });
    job = layout(ctx, job, { partsCfg, cfgFile: args.configFile, material, plan: args.plan });
    const parts: CheckJob["parts"] = job.parts.map((p) => {
      const flagText = job.flags
        .filter((f) => f.startsWith(`[${p.name}] `))
        .map((f) => f.slice(`[${p.name}] `.length));
      return {
        // The label is the part's PREFIX (its name): Python's
        // parse_check_output takes it from multi_part.py's
        // "--- {prefix} (flip_x=..." header, not the stripped
        // label (P01_P01, not P01).
        label: p.name,
        layers: p.layers.length,
        holes: p.holes.length,
        pockets: p.pocket_count,
        flags: flagText.length,
        flag_text: flagText,
      };
    });
    const check = checkJobFromCounts(args.step, pathKind, parts);
    if (job.excluded_parts !== undefined) check.excluded_parts = job.excluded_parts;
    return check;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
    kernel[Symbol.dispose]();
  }
}
