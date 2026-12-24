// app/design_handoff.ts — Design -> Job Prep handoff
// (V5.9, v428handoff).
//
// Agentic-first send-to-CAM: the good pro-CAD idea is the
// explicit send with a revision record; the legacy baggage
// dropped is file-picker re-import. A verified design — a
// .brep.ts program (V5.8b edit loop) or an unedited loaded
// STEP — is sent to Job Prep as a planned job whose STEP
// source is the verified export, and the job records where
// it came from:
//
//   1. verify: a program runs the V5.2 runProgram loop
//      (brep valid) exporting to a hidden candidate STEP
//      beside it, then classifyStep check-mode proves the
//      export cuttable (layers present, no no-toolpath /
//      suppressed / not-flown / do-not-cut flag — the V5.8b
//      gate); a STEP source classifies the same way. Only
//      then is the candidate STEP atomically renamed to
//      <stem>.step beside the program — a refused send never
//      replaces the last verified STEP and never creates a
//      job. Corrupt/unverified refuse by name
//      (design_program_invalid / design_solid_invalid /
//      design_not_cuttable / design_source_unknown /
//      step_file_not_found); a source that changes mid-verify
//      refuses design_revision_changed, so the recorded
//      revision is always the revision that was verified.
//   2. plan: runPlan plans a job from the exported STEP
//      into a staging sibling dir; plan-level blocking flags
//      or excluded parts refuse design_not_cuttable with the
//      staging discarded. The design_handoff record
//      (program id + program revision — sha256 of the
//      program bytes, or the STEP hash for an unedited
//      loaded STEP — + STEP path/hash + anchor + author +
//      sent_at) is injected into job.json, validated, and
//      the staging dir swaps into place as the Job Prep job.
//      No partial job: the out dir only ever appears whole,
//      and a pre-existing job dir is only replaced by a
//      complete new one (an existing non-job dir refuses
//      design_handoff_unwritable — a send never deletes a
//      directory that is not a job).
//   3. afterwards: design edits never change the job
//      silently. designHandoffStatus(jobDir) re-hashes the
//      recorded source and names current /
//      design_newer_revision_available /
//      design_source_missing / no_design_handoff /
//      design_handoff_corrupt — queryable via readJob and
//      GET /api/design/handoff. Sending again is the
//      explicit way to move a job to a newer revision.
//
// Sends serialize on a queue, like design edits: two sends
// never race an export rename or a job swap.

import { createHash, randomUUID } from "node:crypto";
import {
  existsSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, renameSync, rmSync, statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { runProgram } from "../design/index.ts";
import { createKernel } from "../kernel/index.ts";
import {
  CamwiseError, jobDirFromPath, resolveConfig, resolveHome,
  type DesignHandoffRecord, type ResolvedConfig, type RunConfig,
} from "../model/index.ts";

export type { DesignHandoffRecord };
import { classifyStep } from "../pipeline/index.ts";
import {
  assertNoPath, fixupOutdirPaths, makeTempSibling,
  publishJobValidated, swapIntoPlace,
} from "./assemble.ts";
import type { DesignEditCuttability } from "./design_edit.ts";
import { defaultJobId, runPlan } from "./plan.ts";

/** Flags that mean a classified feature will not be cut in
 * this setup — the cuttability refusal triggers (the V5.8b
 * gate, design_edit.ts). Warning flags do not refuse. */
const NOT_CUTTABLE_FLAG =
  /no toolpath emitted|SUPPRESSED.*no toolpath|NOT FLOWN|do not cut/i;

export type DesignHandoffStatusName =
  | "current"
  | "design_newer_revision_available"
  | "design_source_missing"
  | "no_design_handoff"
  | "design_handoff_corrupt";

export interface DesignHandoffStatus {
  job_dir: string;
  status: DesignHandoffStatusName;
  design_handoff: DesignHandoffRecord | null;
  /** sha256 of the recorded source as it stands now (the
   * program bytes, or the STEP bytes for a STEP source);
   * null when the source is missing or there is no record. */
  current_revision: string | null;
}

export interface DesignHandoffResult {
  job_dir: string;
  source: string;
  kind: "program" | "step";
  program_id: string;
  program_revision: string;
  step_path: string;
  step_sha256: string;
  part_name: string | null;
  anchor_id: string | null;
  cuttability: DesignEditCuttability;
  design_handoff: DesignHandoffRecord;
  status: "current";
  author: string;
  sent_at: string;
}

export interface DesignHandoffOptions {
  /** Job dir to create/replace; absent = <home>/jobs/<id>. */
  out?: unknown;
  author?: unknown;
  /** Stock the cuttability classify + plan must fit. */
  material?: string | null;
  /** Resolved run config (home/crib/config file, via
   * commands.planConfig); absent = code defaults. */
  config?: ResolvedConfig;
  configFile?: RunConfig | null;
  configPath?: string | null;
  /** Library home for the default job dir + plan snapshot. */
  home?: string;
  signal?: AbortSignal | null;
}

function sha256(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

function stemOf(path: string): string {
  return basename(path)
    .replace(/\.brep\.ts$/i, "")
    .replace(/\.(step|stp)$/i, "");
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const HEX64 = /^[0-9a-f]{64}$/;

/** A well-formed design_handoff record, or null. The job
 * validator (validate_job.ts) shape-checks the same fields;
 * this reader is defensive for status queries over jobs a
 * hand edit may have touched. */
export function parseDesignHandoffRecord(
  v: unknown,
): DesignHandoffRecord | null {
  if (!isRecord(v)) return null;
  const str = (x: unknown) =>
    typeof x === "string" && x.length > 0 ? x : null;
  const kind = v.kind === "program" || v.kind === "step" ? v.kind : null;
  const programId = str(v.program_id);
  const source = str(v.source);
  const revision = str(v.program_revision);
  const stepPath = str(v.step_path);
  const stepSha = str(v.step_sha256);
  if (!kind || !programId || !source || !revision || !stepPath || !stepSha) {
    return null;
  }
  if (!HEX64.test(revision) || !HEX64.test(stepSha)) return null;
  return {
    kind,
    program_id: programId,
    source,
    program_revision: revision,
    step_path: stepPath,
    step_sha256: stepSha,
    part_name: str(v.part_name),
    anchor_id: str(v.anchor_id),
    author: str(v.author) ?? "unknown",
    sent_at: str(v.sent_at) ?? "",
  };
}

/** The handoff state of a job, by name: is the design it
 * came from still at the sent revision, or has a newer
 * revision appeared (the job itself is never changed by a
 * design edit)? Read-only; hashes the recorded source. */
export function designHandoffStatus(jobDirInput: unknown): DesignHandoffStatus {
  const jobDir = typeof jobDirInput === "string" && jobDirInput.trim()
    ? resolve(jobDirInput.trim())
    : "";
  const jobPath = join(jobDir, "job.json");
  if (!jobDir || !existsSync(jobPath)) {
    throw new CamwiseError(
      "job_not_found", `no job.json in ${jobDir || "(empty)"} — not a job dir`, 1);
  }
  let job: unknown;
  try {
    job = JSON.parse(readFileSync(jobPath, "utf-8"));
  } catch (e) {
    throw new CamwiseError(
      "job_invalid",
      `${jobPath} is not valid JSON: ${e instanceof Error ? e.message : String(e)}`,
      1,
    );
  }
  const raw = isRecord(job) ? job.design_handoff : undefined;
  if (raw === undefined || raw === null) {
    return {
      job_dir: jobDir, status: "no_design_handoff",
      design_handoff: null, current_revision: null,
    };
  }
  const record = parseDesignHandoffRecord(raw);
  if (!record) {
    return {
      job_dir: jobDir, status: "design_handoff_corrupt",
      design_handoff: null, current_revision: null,
    };
  }
  if (!existsSync(record.source)) {
    return {
      job_dir: jobDir, status: "design_source_missing",
      design_handoff: record, current_revision: null,
    };
  }
  const current = sha256(readFileSync(record.source));
  return {
    job_dir: jobDir,
    status: current === record.program_revision
      ? "current"
      : "design_newer_revision_available",
    design_handoff: record,
    current_revision: current,
  };
}

/** Classify-check a STEP for cuttability (the V5.8b gate):
 * layers present, no blocking flag; a classify refusal is
 * design_not_cuttable by name with the cause named. */
async function proveCuttable(
  stepPath: string,
  source: string,
  config: ResolvedConfig,
  material: string | null,
  signal?: AbortSignal | null,
): Promise<DesignEditCuttability> {
  const kernel = await createKernel();
  const scratch = mkdtempSync(join(tmpdir(), "camwise-design-handoff-"));
  try {
    const classified = await classifyStep(
      kernel, stepPath, config, jobDirFromPath(scratch),
      { mode: "check", normalizeZ: true, material, signal: signal ?? null },
    );
    const man = classified.parts[0]!;
    const cuttability: DesignEditCuttability = {
      layers: man.layers.map((l) => l.layer),
      holes: man.holes.length,
      pockets: man.pocket_count,
      flags: [...man.flags],
    };
    const blocking = cuttability.flags.filter(
      (f) => NOT_CUTTABLE_FLAG.test(f));
    if (cuttability.layers.length === 0 || blocking.length > 0) {
      throw new CamwiseError(
        "design_not_cuttable",
        `design ${source}: verified solid is not cuttable — ` +
          (cuttability.layers.length === 0
            ? "classify produced no layers"
            : blocking.join("; ")),
        1,
      );
    }
    return cuttability;
  } catch (e) {
    if (e instanceof CamwiseError && e.errorName !== "design_not_cuttable") {
      throw new CamwiseError(
        "design_not_cuttable",
        `design ${source}: verified solid is not cuttable — ` +
          `${e.errorName}: ${e.message}`,
        1,
      );
    }
    throw e;
  } finally {
    kernel[Symbol.dispose]();
    rmSync(scratch, { recursive: true, force: true });
  }
}

function guardOutDir(out: string, source: string, home: string): void {
  const refuse = (why: string) => {
    throw new CamwiseError(
      "design_handoff_unwritable",
      `design handoff to ${out}: ${why}`, 1);
  };
  if (out === dirname(out)) refuse("refusing to send a job to a filesystem root");
  if (out === resolve(home)) refuse("refusing to replace the library home");
  const sourceDir = dirname(source);
  if (out === sourceDir || source.startsWith(out + sep)) {
    refuse("the job dir would contain/replace the design source itself");
  }
  if (existsSync(out)) {
    if (!statSync(out).isDirectory()) {
      refuse("the output path exists and is not a directory");
    }
    const entries = readdirSync(out);
    if (entries.length > 0 && !existsSync(join(out, "job.json"))) {
      refuse(
        "the output dir exists, is not empty, and is not a job dir " +
        "(no job.json) — a send never deletes a non-job directory");
    }
  }
}

async function sendInner(
  sourceInput: unknown,
  options: DesignHandoffOptions,
): Promise<DesignHandoffResult> {
  const sourceRaw = typeof sourceInput === "string" && sourceInput.trim()
    ? resolve(sourceInput.trim())
    : "";
  const kind = /\.brep\.ts$/i.test(sourceRaw)
    ? "program" as const
    : /\.(step|stp)$/i.test(sourceRaw)
      ? "step" as const
      : null;
  if (!kind) {
    throw new CamwiseError(
      "design_source_unknown",
      `unknown design source: ${JSON.stringify(sourceInput ?? null)} — ` +
        "a design handoff sends a .brep.ts program or a .step/.stp file",
      1,
    );
  }
  if (!existsSync(sourceRaw)) {
    throw new CamwiseError(
      kind === "step" ? "step_file_not_found" : "design_program_invalid",
      kind === "step"
        ? `STEP file not found: ${sourceRaw}`
        : `design program not found: ${sourceRaw}`,
      1,
    );
  }
  // Record the real file, never a symlink alias.
  const source = realpathSync(sourceRaw);
  const author = typeof options.author === "string" && options.author.trim()
    ? options.author.trim().slice(0, 80)
    : "agent";
  const config = options.config ?? resolveConfig();
  const material = options.material ?? config.material;
  const home = options.home ?? resolveHome();
  const programId = stemOf(source);
  const tag = `${process.pid}-${randomUUID().slice(0, 8)}`;

  // --- verify + export (no job exists yet on any refusal)
  const revisionBefore = sha256(readFileSync(source));
  let stepPath: string;
  let partName: string | null = null;
  let cuttability: DesignEditCuttability;
  if (kind === "program") {
    const dir = dirname(source);
    stepPath = join(dir, `${programId}.step`);
    const candidateStep = join(dir, `.${programId}.handoff-${tag}.step`);
    try {
      const verified = await runProgram(source, { stepPath: candidateStep });
      partName = verified.part_name ?? programId;
      cuttability = await proveCuttable(
        candidateStep, source, config, material, options.signal);
      if (sha256(readFileSync(source)) !== revisionBefore) {
        throw new CamwiseError(
          "design_revision_changed",
          `design program ${source} changed while it was being verified ` +
            "— refusing to send an unverified revision; send again",
          1,
        );
      }
      try {
        renameSync(candidateStep, stepPath);
      } catch (e) {
        throw new CamwiseError(
          "design_handoff_unwritable",
          `design program ${source}: verified STEP could not be exported ` +
            `to ${stepPath}: ${e instanceof Error ? e.message : String(e)}`,
          1,
        );
      }
    } finally {
      rmSync(candidateStep, { force: true });
    }
  } else {
    stepPath = source;
    cuttability = await proveCuttable(
      stepPath, source, config, material, options.signal);
    if (sha256(readFileSync(source)) !== revisionBefore) {
      throw new CamwiseError(
        "design_revision_changed",
        `design STEP ${source} changed while it was being verified ` +
          "— refusing to send an unverified revision; send again",
        1,
      );
    }
  }
  const stepSha = sha256(readFileSync(stepPath));
  const programRevision = kind === "program" ? revisionBefore : stepSha;
  const anchorId = partName ? `part/${partName}` : null;

  // --- plan into staging, inject provenance, swap whole
  const out = typeof options.out === "string" && options.out.trim()
    ? resolve(options.out.trim())
    : join(home, "jobs", defaultJobId(stepPath));
  if (typeof options.out !== "string" && !existsSync(home)) {
    throw new CamwiseError(
      "home_not_initialized",
      `library home ${home} does not exist — run \`camwise init\` to create it (jobs live under <MLDXF_HOME>/jobs/ by default, so the home must exist first)`,
      1,
    );
  }
  guardOutDir(out, source, home);

  const record: DesignHandoffRecord = {
    kind,
    program_id: programId,
    source,
    program_revision: programRevision,
    step_path: stepPath,
    step_sha256: stepSha,
    part_name: partName,
    anchor_id: anchorId,
    author,
    sent_at: new Date().toISOString(),
  };

  const staging = makeTempSibling(out);
  try {
    const outcome = await runPlan({
      step: stepPath,
      out: staging,
      parts: null,
      mode: "full",
      only: "",
      minTool: 0,
      material,
      plan: "",
      auto: false,
      orientChoice: null,
      noEmbed: false,
      configPath: options.configPath ?? null,
      configFile: options.configFile ?? null,
      config,
      home,
      signal: options.signal ?? null,
    });
    if (outcome.kind !== "job") {
      throw new CamwiseError(
        "internal_error", `design handoff plan produced no job for ${source}`, 2);
    }
    // Plan-level cuttability: a job whose features get no
    // toolpath, or that silently excludes parts of the
    // design, is not the verified design sent — refuse with
    // the staging discarded, no partial job published.
    const planned = JSON.parse(
      readFileSync(join(staging, "job.json"), "utf-8"),
    ) as Record<string, unknown>;
    const flags = Array.isArray(planned.flags)
      ? planned.flags.filter((f): f is string => typeof f === "string")
      : [];
    const blocking = flags.filter((f) => NOT_CUTTABLE_FLAG.test(f));
    const excluded = Array.isArray(planned.excluded_parts)
      ? planned.excluded_parts : [];
    if (blocking.length > 0 || excluded.length > 0) {
      throw new CamwiseError(
        "design_not_cuttable",
        `design ${source}: planned job is not the verified design cut ` +
          `whole — ${blocking.join("; ")}` +
          (excluded.length > 0
            ? `${blocking.length > 0 ? "; " : ""}${excluded.length} part(s) excluded from the plan`
            : ""),
        1,
      );
    }
    // Rewrite staging paths to the final job dir, record
    // provenance + the real job id, validate, then swap.
    fixupOutdirPaths(staging, staging, out);
    const job = JSON.parse(
      readFileSync(join(staging, "job.json"), "utf-8"),
    ) as Record<string, unknown>;
    job.job_id = basename(out);
    job.design_handoff = record;
    await publishJobValidated(staging, job, "job_invalid");
    assertNoPath(staging, staging);
    swapIntoPlace(staging, out);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }

  return {
    job_dir: out,
    source,
    kind,
    program_id: programId,
    program_revision: programRevision,
    step_path: stepPath,
    step_sha256: stepSha,
    part_name: partName,
    anchor_id: anchorId,
    cuttability,
    design_handoff: record,
    status: "current",
    author,
    sent_at: record.sent_at,
  };
}

/** Serialize sends: exports/swaps never race. */
let queue: Promise<unknown> = Promise.resolve();

/** Send a verified design to Job Prep: verify (brep valid +
 * cuttable), export the verified STEP, plan the job from
 * that export, and record provenance in job.json. Any named
 * refusal leaves no partial job and does not replace the
 * last verified STEP. See the file header for the contract. */
export function sendDesignToJobPrep(
  sourceInput: unknown,
  options: DesignHandoffOptions = {},
): Promise<DesignHandoffResult> {
  const run = queue.then(() => sendInner(sourceInput, options));
  queue = run.catch(() => undefined);
  return run;
}
