// app/design_edit.ts — agent design edit loop
// (V5.8b, v428designloop).
//
// Agentic-first: the agent proposes a whole .brep.ts program
// (parametric edit, not modal sketch/feature-tree clicking),
// the machine verifies, the human approves the outcome
// (confirm-tier panel approval on the MCP tool; the Design
// tab Apply button is the same call by hand). The edit is
// verify-then-commit, never edit-in-place:
//
//   1. the candidate text is written beside the target as a
//      hidden sibling (same directory, so its relative
//      imports resolve exactly like the real program's; its
//      bare "brepjs" import aliases to the repo pinned copy
//      wherever the target lives, v429designresolve);
//   2. runProgram (V5.2) builds it and verifies one valid
//      solid + STEP round-trip — brep valid;
//   3. classifyStep (check mode, writes nothing) classifies
//      the exported STEP — cuttable proof: layers present and
//      no flag saying a feature gets no toolpath
//      (no-toolpath / suppressed / not-flown / do-not-cut).
//      A classify refusal (fit_error et al.) or such a flag
//      is design_not_cuttable by name, cause named;
//   4. only then are the candidate program and its verified
//      STEP (<stem>.step beside the program, the artifact the
//      agent plans next) atomically renamed into place, and
//      the previous program bytes snapshotted under the
//      agent-state root (agent-design/last-good/) as the
//      recovery path.
//
// A failed edit refuses by name (design_program_invalid /
// design_solid_invalid from the verify loop,
// design_not_cuttable, design_source_unknown for a
// non-.brep.ts target, design_edit_unwritable when the
// commit itself cannot land) and the last-good program, its
// STEP and the snapshot stay byte-for-byte — candidate
// litter is removed, a failed create leaves no file. Edits
// serialize on a queue: two proposals for one program never
// race the rename.

import { createHash, randomUUID } from "node:crypto";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { runProgram } from "../design/index.ts";
import { createKernel } from "../kernel/index.ts";
import {
  CamwiseError, jobDirFromPath, resolveConfig, type ResolvedConfig,
} from "../model/index.ts";
import { classifyStep } from "../pipeline/index.ts";
import { agentStateRoot } from "./agent_state.ts";

/** Candidate size cap: a design program is source text, not
 * a data blob — hostile oversize refuses before any write. */
export const DESIGN_PROGRAM_MAX_CHARS = 262_144;

/** Flags that mean a classified feature will not be cut in
 * this setup — the cuttability refusal triggers. Warning
 * flags (suggestions, notes) do not refuse. */
const NOT_CUTTABLE_FLAG =
  /no toolpath emitted|SUPPRESSED.*no toolpath|NOT FLOWN|do not cut/i;

export interface DesignEditCuttability {
  layers: string[];
  holes: number;
  pockets: number;
  flags: string[];
}

export interface DesignEditResult {
  source: string;
  /** Verified STEP written beside the program (<stem>.step). */
  step_path: string;
  part_name: string;
  anchor_id: string;
  volume_mm3: number;
  bbox_mm: {
    xmin: number; ymin: number; zmin: number;
    xmax: number; ymax: number; zmax: number;
  };
  face_count: number;
  cuttability: DesignEditCuttability;
  /** sha256 of the committed program bytes. */
  sha256: string;
  step_sha256: string;
  /** sha256 of the bytes replaced, null on create. */
  previous_sha256: string | null;
  /** Snapshot of the replaced bytes under the agent-state
   * root, null on create. */
  last_good_path: string | null;
  author: string;
  updated_at: string;
}

export interface DesignEditOptions {
  author?: unknown;
  /** Stock the cuttability classify must fit (WxDxT mm);
   * absent = the config's material (usually none). */
  material?: string | null;
  /** Resolved run config for the classify (home/crib/config
   * file, via commands.planConfig); absent = code defaults. */
  config?: ResolvedConfig;
}

function sha256(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

function stemOf(path: string): string {
  return basename(path).replace(/\.brep\.ts$/i, "");
}

async function editInner(
  sourceInput: unknown,
  programInput: unknown,
  options: DesignEditOptions,
): Promise<DesignEditResult> {
  const sourceRaw = typeof sourceInput === "string" && sourceInput.trim()
    ? resolve(sourceInput.trim())
    : "";
  if (!/\.brep\.ts$/i.test(sourceRaw)) {
    throw new CamwiseError(
      "design_source_unknown",
      `unknown design source: ${JSON.stringify(sourceInput ?? null)} — ` +
        "an agent design edit targets a .brep.ts program",
      1,
    );
  }
  if (
    typeof programInput !== "string" || programInput.trim().length === 0 ||
    programInput.length > DESIGN_PROGRAM_MAX_CHARS
  ) {
    throw new CamwiseError(
      "design_program_invalid",
      `design program ${sourceRaw}: candidate program text must be ` +
        `non-empty and at most ${DESIGN_PROGRAM_MAX_CHARS} chars ` +
        `(got ${typeof programInput === "string" ? programInput.length : typeof programInput})`,
      1,
    );
  }
  const programText = programInput;
  const author = typeof options.author === "string" && options.author.trim()
    ? options.author.trim().slice(0, 80)
    : "agent";

  // Commit to the real file, never replace a symlink itself.
  const source = existsSync(sourceRaw) ? realpathSync(sourceRaw) : sourceRaw;
  const dir = dirname(source);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    throw new CamwiseError(
      "design_edit_unwritable",
      `design program ${source}: parent directory ${dir} does not exist`,
      1,
    );
  }
  const previous = existsSync(source) ? readFileSync(source) : null;
  const stepPath = join(dir, `${stemOf(source)}.step`);
  const tag = `${process.pid}-${randomUUID().slice(0, 8)}`;
  const candidate = join(dir, `.${stemOf(source)}.candidate-${tag}.brep.ts`);
  const candidateStep = join(dir, `.${stemOf(source)}.candidate-${tag}.step`);

  try {
    try {
      writeFileSync(candidate, programText, { flag: "wx" });
    } catch (e) {
      throw new CamwiseError(
        "design_edit_unwritable",
        `design program ${source}: cannot stage candidate beside it: ` +
          `${e instanceof Error ? e.message : String(e)}`,
        1,
      );
    }

    // Verify 1: brep valid (V5.2 loop; named refusals pass
    // through — design_program_invalid/design_solid_invalid).
    const verified = await runProgram(candidate, { stepPath: candidateStep });
    const partName = verified.part_name ?? stemOf(source);

    // Verify 2: cuttable (classify the exported STEP, check
    // mode writes nothing; scratch under TMPDIR).
    const config = options.config ?? resolveConfig();
    const material = options.material ?? config.material;
    let cuttability: DesignEditCuttability;
    const kernel = await createKernel();
    const scratch = mkdtempSync(join(tmpdir(), "camwise-design-edit-"));
    try {
      const classified = await classifyStep(
        kernel, candidateStep, config, jobDirFromPath(scratch),
        { mode: "check", normalizeZ: true, material },
      );
      const man = classified.parts[0]!;
      cuttability = {
        layers: man.layers.map((l) => l.layer),
        holes: man.holes.length,
        pockets: man.pocket_count,
        flags: [...man.flags],
      };
    } catch (e) {
      if (e instanceof CamwiseError) {
        throw new CamwiseError(
          "design_not_cuttable",
          `design program ${source}: verified solid is not cuttable — ` +
            `${e.errorName}: ${e.message}`,
          1,
        );
      }
      throw e;
    } finally {
      kernel[Symbol.dispose]();
      rmSync(scratch, { recursive: true, force: true });
    }
    const blocking = cuttability.flags.filter((f) => NOT_CUTTABLE_FLAG.test(f));
    if (cuttability.layers.length === 0 || blocking.length > 0) {
      throw new CamwiseError(
        "design_not_cuttable",
        `design program ${source}: verified solid is not cuttable — ` +
          (cuttability.layers.length === 0
            ? "classify produced no layers"
            : blocking.join("; ")),
        1,
      );
    }

    // Commit: snapshot the replaced bytes first (recovery
    // path), then atomic renames. A rename failure rolls the
    // program back from the bytes in hand and refuses by
    // name — never a half-committed pair left silent.
    let lastGoodPath: string | null = null;
    if (previous !== null) {
      const snapshotDir = join(agentStateRoot(), "agent-design", "last-good");
      mkdirSync(snapshotDir, { recursive: true });
      lastGoodPath = join(snapshotDir, `${sha256(source)}.brep.ts`);
      const tmp = `${lastGoodPath}.${tag}.tmp`;
      writeFileSync(tmp, previous);
      renameSync(tmp, lastGoodPath);
    }
    try {
      renameSync(candidate, source);
      renameSync(candidateStep, stepPath);
    } catch (e) {
      try {
        if (previous !== null) writeFileSync(source, previous);
        else rmSync(source, { force: true });
      } catch { /* rollback best-effort; refusal below names it */ }
      throw new CamwiseError(
        "design_edit_unwritable",
        `design program ${source}: verified candidate could not be ` +
          `committed (${e instanceof Error ? e.message : String(e)}); ` +
          "last-good program restored",
        1,
      );
    }

    return {
      source,
      step_path: stepPath,
      part_name: partName,
      anchor_id: `part/${partName}`,
      volume_mm3: verified.volume_mm3,
      bbox_mm: verified.bbox_mm,
      face_count: verified.face_count,
      cuttability,
      sha256: sha256(programText),
      step_sha256: sha256(readFileSync(stepPath)),
      previous_sha256: previous !== null ? sha256(previous) : null,
      last_good_path: lastGoodPath,
      author,
      updated_at: new Date().toISOString(),
    };
  } finally {
    // Candidate litter never survives, success or refusal
    // (after a commit both paths were renamed away).
    rmSync(candidate, { force: true });
    rmSync(candidateStep, { force: true });
  }
}

/** Serialize edits: proposals never race a rename. */
let queue: Promise<unknown> = Promise.resolve();

/** Propose a .brep.ts program edit (or create): verify brep
 * validity AND cuttability, commit only on both, preserve
 * the last-good program + STEP byte-for-byte on any named
 * refusal. See the file header for the contract. */
export function editDesignProgram(
  sourceInput: unknown,
  programInput: unknown,
  options: DesignEditOptions = {},
): Promise<DesignEditResult> {
  const run = queue.then(() => editInner(sourceInput, programInput, options));
  queue = run.catch(() => undefined);
  return run;
}
