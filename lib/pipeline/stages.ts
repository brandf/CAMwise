// pipeline/stages.ts — the five pipeline stages, as typed
// functions (V4_SCOPE.md §3.3).
//
// The pipeline is classify() → orient() → layout() → plan()
// → guides(). Each stage takes what the previous stage left in
// the job dir, plus the kernel / config it needs, and persists
// its output back to the job dir before returning — the job dir
// stays the source of truth at stage boundaries (V2 rule,
// unchanged). A stage that fails throws a named CamwiseError
// (model/errors.ts); it never returns a partial job.
//
// The stages drive the ported modules directly (classify.ts,
// orient.ts, layout.ts, toolplan.ts); runMultiPart
// (multipart.ts) is the standalone assembly that calls the
// same functions, and the two paths must agree on every
// fixture. The stages re-derive what they need from the STEP
// + the Job — there is no manifest on the stages path (the
// Job↔manifest conversion is V4.7's). Where a stage mirrors a
// runMultiPart block, the comment names the block.
//
// V4.4 wired classify(); V4.5 wired the multi-part assembly;
// V4.6 wires orient() / layout() / plan() here and re-derives
// the calibration. guides() lands in V4.8.

import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import type { BoundingBox, Kernel, ShapeHandle } from "../kernel/index.ts";
import { decodeDxfBytes, pyFormatFixed, pyRound, solidBoundingBox } from "../geometry/index.ts";
import {
  CamwiseError,
  COMMONLINE_MIN_SHARED_MM,
  validateCommonLineRecord,
  type CommonLineRecord,
  compareRelPaths,
  progress,
  throwIfCancelled,
  yieldToEventLoop,
  writeJob,
  type ClampsFile,
  type ExcludedPart,
  type Job,
  type JobDir,
  type JobLayer,
  type LayoutPlacement,
  type Machine,
  type MaterialSpec,
  type NestingMotion,
  type OutlineSegRecord,
  type PartInfo,
  type ResolvedConfig,
  type RunConfig,
  type SheetLayout,
} from "../model/index.ts";
import { CAMWISE_VERSION, classifyStep, type PartManifest } from "./classify.ts";
import {
  transformChildOuters,
  transformIslands,
  transformLoopRings,
  transformNotches,
  transformOutlineRecords,
  translateChildOuters,
  translateIslands,
  translateLoopRings,
  translateNotches,
  type PlacementTransform,
} from "./nested_bbox.ts";
import {
  classifySolidPart,
  compareSortKey,
  solidSortKey,
  type PartEntry,
  type PartsConfig,
} from "./multipart.ts";
import {
  parseMaterial,
  rotateAboutCentre,
  searchOrientations,
  toOrientationSearchResult,
  translationMatrix,
  type OrientationSearch,
  type SearchOracle,
} from "./orient.ts";
import {
  checkFitsUsable,
  checkMarginWeb,
  grainConstraintFlag,
  grainConstraintRecord,
  carriedGrainByPart,
  resolvePartGrain,
  adjudicateNesting,
  clampMarginMm,
  DEFAULT_PIN_DIAMETER_MM,
  DEFAULT_PIN_KEEP_OUT_MM,
  layoutYield,
  nestingLine,
  NEST_ROTATIONS,
  outlineSegsToPolygon,
  packNested,
  packNestedSheets,
  packShelf,
  packSheets,
  pairGap,
  polygonArea,
  pinClearanceMm,
  pinPositions,
  requiredUsableExtents,
  suggestMaterial,
  thicknessOptions,
  TOL_MM,
  usableArea,
  verifyEdgeInsets,
  verifyNestedSpacing,
  verifySpacing,
  webMinMm,
  PackError,
  type NestPlacement,
  type NestRect,
  type PackPlacement,
  type PackRect,
  type SheetPacking,
} from "./layout.ts";
import {
  applyRequiredHolderStickout,
  choosePlan,
  facingStockTopMm,
  fixFacingLayers,
  holderStickoutFlags,
  planJobLayers,
  planProfileTools,
  planTools,
  profileToolDiameter,
  toolplanSettings,
} from "./toolplan.ts";
import { addGuideLayer, computeGuides, guidesReportSection, replaceGuidesSection } from "./guides.ts";
import { applyFlipRegistration, buildFlipRegistration } from "./flip_registration.ts";
import { synthesizeSideB } from "./side_b.ts";
import { transformBboxMm, translateBboxMm } from "./descriptors.ts";
import { sanitizeVCarveStatsInPlace } from "./vcarve_stats_sanitize.ts";

/** What every stage receives: the kernel (classify and orient
 * — orient re-imports the STEP for the search), the resolved
 * config, and the job dir the stage reads and writes. The
 * home's machine + clamp libraries ride along when the caller
 * has them (V4.7's CLI loads them from the live home); only
 * guides() reads them, and it throws guides_inputs_missing
 * when they are absent. The cancellation signal rides along
 * when the caller has one (the server's in-process runs, V4.10
 * slice C): classify() checks it per solid via classifyStep,
 * orient() per part and per orientation via searchOrientations.
 * Absent on the CLI. */
export interface StageContext {
  kernel: Kernel;
  config: ResolvedConfig;
  dir: JobDir;
  machine?: Machine;
  clamps?: ClampsFile;
  signal?: AbortSignal | null;
}

/** The CLI-level options the stages need that a
 * ResolvedConfig cannot express: the --auto flag and the
 * parts.json entries (the search and the entry transforms),
 * the raw --config file (only its pin_diameter_mm /
 * two_sided matter — the two fields whose precedence puts
 * the config file above parts.json), the CLI --material
 * (which wins over the config's material), and the run mode /
 * only / min-tool / plan selectors. Defaults mirror
 * runMultiPart's MultiPartOptions. */
export interface PipelineOptions {
  auto?: boolean;
  partsCfg?: PartsConfig | null;
  cfgFile?: RunConfig | null;
  material?: string | MaterialSpec | null;
  mode?: "full" | "check" | "dxf" | "manifest";
  only?: string | null;
  minTool?: number;
  plan?: string;
  /** Internal (v428nestmotion): counterfactual layout run
   * for motion adjudication — layout() writes no job file
   * and prices no motion of its own (no recursion). Only
   * layout()'s nesting block sets this, on a cloned job. */
  nestingCounterfactual?: boolean;
  /** Internal (v428nestmotion): forced nested sheets for a
   * counterfactual run — the nesting block adopts them as
   * chosen without re-packing or re-adjudicating, so the
   * candidate priced is exactly the candidate computed. */
  nestingForcedSheets?: NestPlacement[][] | null;
  /** Internal (v428nestpricecost): the outer layout's
   * pre-plan profile dias, shared into a counterfactual
   * layout run. The CF clone carries the identical layers/
   * settings/plan id the outer pre-plan priced (facing
   * fix-up already applied), so its own pre-plan would
   * recompute the identical dias — sharing skips a full
   * planTools call per candidate with identical values.
   * Only layout()'s nesting block sets this. */
  nestingSharedProfileDias?: {
    dias: Record<string, number | null>;
    source: string | null;
  };
  /** Internal (v428kookabustoolpathscost): the caller orients
   * immediately after classify(), so classify() emits only
   * the skeleton orient() consumes (part names/labels/scene
   * stock bboxes + job fields) instead of classifying every
   * solid — orient() re-imports the STEP, matches parts by
   * stock, and replaces parts/layers/flags and every per-part
   * artifact with its bottom-aligned re-classification, so
   * the pre-pass classification was discarded work (fresh
   * kookabus: classify 53.8 s of a 188.7 s phase probe, one
   * of three full classifications). Only runPlan/runCheck
   * multi-part and runPipeline set this; standalone classify()
   * stays the full as-is classification. A job from the light
   * path must not be published without orient() — it carries
   * no layers. */
  classifyPrepass?: boolean;
}

/** Classify pre-pass counters (v428kookabustoolpathscost):
 * how many classify() calls took the light skeleton path vs
 * the full classification. Observable so the sharing legs are
 * deterministic assertions, not timing guesses (the
 * nestingPriceStats precedent). */
export const classifyPrepassStats = {
  light: 0,
  full: 0,
};

/** Nesting adjudication cost counters (v428nestpricecost):
 * how many counterfactual layouts shared the outer
 * pre-plan instead of re-running planTools, and how many
 * plan() calls reused the chosen candidate's priced plan
 * under fingerprint equality. Observable so the sharing
 * legs are deterministic assertions, not timing guesses. */
export const nestingPriceStats = {
  counterfactualPrePlanShared: 0,
  chosenPlanReused: 0,
};

/** The chosen candidate's priced plan, stashed by layout()
 * for the immediately following plan() on the same job
 * object (v428nestpricecost). Reuse is fingerprint-gated:
 * the fingerprint covers every planJobLayers input
 * (layers, part footprints/z-tops, layout entries,
 * material thickness, toolplan settings, plan id), so a
 * config/material/tool/layer change between layout() and
 * plan() misses and re-plans — stale reuse cannot happen
 * silently. Consumed (deleted) on first plan() either way;
 * a job reloaded from disk has no stash and re-plans. */
const pricedPlanStash = new WeakMap<
  Job,
  { fingerprint: string; toolPlan: ReturnType<typeof planJobLayers> }
>();

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
    .join(",")}}`;
}

function planInputFingerprint(
  job: Job,
  settings: ReturnType<typeof toolplanSettings>,
  planId: string,
): string {
  return createHash("sha256")
    .update(
      stableStringify({
        layers: job.layers,
        parts: job.parts.map((p) => ({
          name: p.name,
          footprint_mm: p.footprint_mm,
          z_top: p.z_top,
        })),
        layout: job.layout,
        materialThicknessMm:
          job.material !== null ? job.material.thickness : null,
        settings,
        planId,
      }),
    )
    .digest("hex");
}

/** classify: read the STEP, find the solids, and emit parts +
 * layers into the job. The kernel is the only stage input that
 * touches the STEP file. (V4.4: the classifier port — see
 * classify.ts. The per-part artifacts and job.json are written
 * by classifyStep; this function is the stage entry point.)
 * The mode comes from opts (check writes nothing); the other
 * selectors (min-tool, only, material) already live in
 * ctx.config, resolved by the CLI. The material fit check is
 * deferred (B8): this is a pre-pass — orient() decides fit per
 * part in the searched orientation, and the as-is check would
 * kill parts the search lays flat (Bartop P01/P02). */
export async function classify(ctx: StageContext, stepPath: string, opts: PipelineOptions = {}): Promise<Job> {
  if (opts.classifyPrepass) return classifyPrepass(ctx, stepPath, opts);
  classifyPrepassStats.full++;
  return (
    await classifyStep(ctx.kernel, stepPath, ctx.config, ctx.dir, {
      mode: opts.mode,
      signal: ctx.signal,
      deferMaterialFit: true,
      // B14: the per-part reports carry the absurd-suggestion
      // warning too — the bed rides in the stage context's
      // machine when the caller loaded it (null = bed unknown,
      // thickness leg still runs).
      bed: ctx.machine?.bed ?? null,
    })
  ).job;
}

/** The light classify pre-pass (v428kookabustoolpathscost):
 * import the STEP, name the solids, and emit the job skeleton
 * orient() consumes — part name/label/scene stock (the
 * matchPartsByStock key, rounded 3 dp like the classifier's
 * stock; the kernel bbox's ~1e-7 tolerance gap sits far
 * inside the match's 1e-3 tolerance) plus the job fields
 * classifySolids seeds. No solid is classified and no per-part
 * artifact is written: orient() replaces parts/layers/flags
 * and writes the artifacts from its own bottom-aligned
 * classification. The named failures classifyStep raises
 * before classifying are preserved verbatim (dead kernel,
 * step_file_not_found, step_unreadable, no_solids, bad config
 * material usage_error); a classification-internal failure
 * now surfaces in orient()'s classification of the same solid
 * instead of here. writeJob follows classifySolids' mode rule
 * (full/manifest persist, dxf/check do not). */
async function classifyPrepass(
  ctx: StageContext,
  stepPath: string,
  opts: PipelineOptions,
): Promise<Job> {
  const kernel = ctx.kernel;
  const config = ctx.config;
  if (!kernel.isAlive()) {
    throw new CamwiseError(
      "internal_error",
      `OCCT kernel deleted before classifying ${stepPath} — kernel object collected/disposed; create a fresh kernel and re-import`,
      2,
    );
  }
  let data: Buffer;
  try {
    data = readFileSync(stepPath);
  } catch {
    throw new CamwiseError("step_file_not_found", `STEP file not found: ${stepPath}`, 1);
  }
  const bytes = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
  let shape: ShapeHandle;
  try {
    shape = kernel.importStep(bytes);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new CamwiseError("step_unreadable", `STEP import failed: ${msg}`, 1);
  }
  const solids = kernel.getSubShapes(shape, "solid");
  if (!solids.length) {
    throw new CamwiseError("no_solids", `no solids in STEP: ${stepPath}`, 1);
  }
  // classifySolids parses the config material before
  // classifying; the light path keeps that refusal (and its
  // position: after the STEP reads, before any output).
  let material: MaterialSpec | null;
  try {
    material = config.material === null ? null : parseMaterial(config.material);
  } catch (e) {
    throw new CamwiseError("usage_error", e instanceof Error ? e.message : String(e), 1);
  }
  if (solids.length !== 1) {
    progress(`WARNING: ${solids.length} solids in STEP, using first / all faces merged`);
  }
  throwIfCancelled(ctx.signal);
  const stem = basename(stepPath).replace(/\.step$/i, "");
  const parts: PartInfo[] = solids.map((solid, i) => {
    const name = solids.length === 1
      ? stem
      : `P${String(i + 1).padStart(2, "0")}_P${String(i + 1).padStart(2, "0")}`;
    const bb = solidBoundingBox(kernel, solid);
    const stock = {
      x_min: pyRound(bb.xmin, 3),
      y_min: pyRound(bb.ymin, 3),
      x_max: pyRound(bb.xmax, 3),
      y_max: pyRound(bb.ymax, 3),
      z_min: pyRound(bb.zmin, 3),
      z_max: pyRound(bb.zmax, 3),
      thickness: pyRound(bb.zmax - bb.zmin, 3),
    };
    return {
      name,
      label: name.replace(/^P\d{2}_/, ""),
      flip_x: false,
      flip_y: false,
      footprint_mm: [
        pyRound(stock.x_max - stock.x_min, 3),
        pyRound(stock.y_max - stock.y_min, 3),
      ],
      height_mm: stock.thickness,
      holes: [],
      layers: [],
      pocket_count: 0,
      profile_tool_dia_mm: 0,
      rotate_z_deg: 0,
      pack_rotate_z_deg: 0,
      stock,
      x_mm: stock.x_min,
      y_mm: stock.y_min,
      z_top: stock.z_max,
    };
  });
  const job: Job = {
    job_version: 2,
    job_id: ctx.dir.jobId,
    cli_version: CAMWISE_VERSION,
    created_at: new Date().toISOString(),
    source_step: stepPath,
    source_step_sha256: sha256File(stepPath),
    units: "mm",
    clamp_margin_mm: config.clamp_margin_mm,
    config_snapshot: null,
    z_zero: config.z_zero,
    ...(config.grain_direction !== null
      ? { grain_direction: config.grain_direction }
      : {}),
    material,
    parts,
    layers: [],
    layout: [],
    spacing: null,
    suggested_material: null,
    tool_plan: { chosen: "", error: null, plans: [] },
    toolpaths: null,
    workholding: null,
    gcode: [],
    sim: null,
    validation: null,
    flags: [],
    cut_order: ["drill", "pocket", "profile"],
    inputs_embedded: false,
    registration_pins: null,
    usable_area_mm: null,
    machine_profile: null,
    outputs: [],
  };
  const mode = opts.mode ?? "full";
  if (mode === "full" || mode === "manifest") {
    // classifySolids' per-part mkdir creates the job dir; the
    // light path writes no artifacts, so it creates it here.
    mkdirSync(ctx.dir.root, { recursive: true });
    writeJob(ctx.dir, job);
  }
  classifyPrepassStats.light++;
  return job;
}

/** sha256 of a file's bytes (classify.ts has its own copy;
 * this one is the stages' — the helper is module-private
 * there). */
function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** The per-part fit checks from runMultiPart's prepare loop:
 * the part's height against the material thickness, and its
 * footprint against the usable area. Both are fit_errors. */
function checkPartFits(
  name: string,
  w: number,
  d: number,
  height: number,
  material: MaterialSpec | null,
  usable: [number, number] | null,
): void {
  if (material !== null && height > material.thickness + TOL_MM) {
    throw new CamwiseError(
      "fit_error",
      `part ${name} height ${pyFormatFixed(height, 2)} mm > material thickness ` +
        `${pyFormatFixed(material.thickness, 2)} mm ` +
        `(overshoot ${pyFormatFixed(height - material.thickness, 2)} mm) — ` +
        `no orientation / fit for this material`,
      1,
    );
  }
  if (usable !== null) {
    try {
      checkFitsUsable(name, w, d, usable[0], usable[1]);
    } catch (e) {
      if (e instanceof PackError) throw new CamwiseError("fit_error", e.message, 1);
      throw e;
    }
  }
}

/** Match each sorted solid to the job part classify() wrote
 * for it, by the as-is stock bbox — which must be unique
 * among the job's parts (it is, on all five fixtures).
 * The match is by bbox value, not by position: classify()
 * orders parts by import order, the search by bbox-min.
 * The tolerance is 1e-3, not 1e-6: the stock is rounded to
 * 3 dp, so a part whose true bbox is not 3 dp-clean sits up
 * to 5e-4 from its rounded stock on a coordinate (Bartop,
 * measured first-hand: max 5.0e-4 over all 18 solids — the
 * failing solid's kernel ymin -427.68711234 vs stock
 * -427.687) — a 1e-6 tolerance refuses the match and
 * orient() fails with internal_error before the search runs
 * (B8: the Bartop plan never reached orient() on the base
 * tree for exactly this). The five fixtures' bboxes are
 * exact, so nothing moves there. Exported for the B8
 * regression test. */
export function matchPartsByStock(
  kernel: Kernel,
  solids: ShapeHandle[],
  parts: PartInfo[],
  stepPath: string,
): PartInfo[] {
  const used = new Set<number>();
  return solids.map((s) => {
    const bb = solidBoundingBox(kernel, s);
    for (let i = 0; i < parts.length; i++) {
      if (used.has(i)) continue;
      const st = parts[i]!.stock;
      if (
        Math.abs(st.x_min - bb.xmin) <= 1e-3 &&
        Math.abs(st.y_min - bb.ymin) <= 1e-3 &&
        Math.abs(st.z_min - bb.zmin) <= 1e-3 &&
        Math.abs(st.x_max - bb.xmax) <= 1e-3 &&
        Math.abs(st.y_max - bb.ymax) <= 1e-3 &&
        Math.abs(st.z_max - bb.zmax) <= 1e-3
      ) {
        used.add(i);
        return parts[i]!;
      }
    }
    throw new CamwiseError(
      "internal_error",
      `orientation search: solid at bbox min (${bb.xmin}, ${bb.ymin}, ${bb.zmin}) ` +
        `has no matching job part — the job was not classified from ${stepPath}`,
      2,
    );
  });
}

/** Rename a job part (a footprint re-sort or a parts.json
 * label changed its P<nn>_<label> name): move its per-part
 * artifact dir, fix the job's layers + outputs, and drop the
 * stale DXF (the re-classification rewrites it under the new
 * name). The renames map is applied in one pass, so a swap
 * (P01↔P02) cannot corrupt the layers; the dir moves go via
 * temp names for the same reason. The caller reorders
 * job.parts itself. */
function renameParts(
  job: Job,
  dir: JobDir,
  renames: Map<string, string>,
): void {
  if (renames.size === 0) return;
  for (const [oldName, newName] of renames) {
    const oldDir = join(dir.root, "parts", oldName);
    if (existsSync(oldDir)) {
      renameSync(oldDir, join(dir.root, "parts", `${oldName}.camwise-rename-tmp`));
    }
  }
  for (const [oldName, newName] of renames) {
    const tmpDir = join(dir.root, "parts", `${oldName}.camwise-rename-tmp`);
    if (existsSync(tmpDir)) {
      renameSync(tmpDir, join(dir.root, "parts", newName));
      // The DXF inside still carries the old name; the
      // re-classification rewrites it under the new name.
      rmSync(join(dir.root, "parts", newName, `${oldName}.dxf`), { force: true });
    }
  }
  for (const L of job.layers) {
    const newPart = renames.get(L.part);
    if (newPart !== undefined) {
      L.layer = `${newPart}__${L.layer.slice(L.part.length + 2)}`;
      if (L.depends_on !== undefined && L.depends_on.startsWith(`${L.part}__`)) {
        L.depends_on = `${newPart}__${L.depends_on.slice(L.part.length + 2)}`;
      }
      L.part = newPart;
    }
  }
  for (const o of job.outputs) {
    const m = /^parts\/([^/]+)\//.exec(o.file);
    if (m !== null) {
      const newPart = renames.get(m[1]!);
      if (newPart !== undefined) {
        o.file = `parts/${newPart}/${o.file.slice(`parts/${m[1]!}/`.length)}`;
      }
    }
  }
}

/** Refresh job.outputs after orient() rewrote per-part
 * artifacts: recompute the hash of every per-part artifact
 * the job lists (the content changed), add the part STEPs
 * orient() wrote, and drop entries for files that no longer
 * exist (a renamed part's old paths). Entries for files
 * orient() did not touch (inputs/, the top-level manifest)
 * are carried over untouched. The list stays sorted by
 * relative path, like classifyStep's. Exported for the V4.7
 * manifest conversion (manifest.ts), which rewrites the
 * per-part artifacts the same way. */
export function refreshOutputs(job: Job, dir: JobDir): void {
  const byFile = new Map(job.outputs.map((o) => [o.file, o.sha256]));
  for (const p of job.parts) {
    for (const f of [
      `parts/${p.name}/manifest.json`,
      `parts/${p.name}/manifest.txt`,
      `parts/${p.name}/report.md`,
      `parts/${p.name}/${p.name}.dxf`,
      `parts/${p.name}.step`,
    ]) {
      const abs = join(dir.root, f);
      if (existsSync(abs)) byFile.set(f, sha256File(abs));
      else byFile.delete(f);
    }
  }
  const names = new Set(job.parts.map((p) => p.name));
  for (const f of [...byFile.keys()]) {
    const m = /^parts\/([^/]+)\//.exec(f);
    if (m !== null && !names.has(m[1]!)) byFile.delete(f);
  }
  job.outputs = [...byFile.entries()]
    .map(([file, sha256]) => ({ file, sha256 }))
    .sort((a, b) => compareRelPaths(a.file, b.file));
}

/** Build the Job's PartInfo for a re-classified part, the way
 * classifyStep builds it from a PartManifest (same field
 * order, same rounding) — plus the orientation search result
 * when one ran, and the entry's flip / rotation. The part's
 * stock here is the searched + bottom-aligned solid's stock
 * (the part's local frame); layout() translates it into
 * sheet frame. */
function partInfoFromManifest(
  man: PartManifest,
  name: string,
  label: string,
  flipX: boolean,
  flipY: boolean,
  rotZ: number,
  searchResult: PartInfo["orientation_search"],
  rawBb: BoundingBox,
  grainAxis?: PartInfo["grain_axis"],
): PartInfo {
  const st = man.stock;
  return {
    name,
    label,
    flip_x: flipX,
    flip_y: flipY,
    footprint_mm: [pyRound(st.x_max - st.x_min, 3), pyRound(st.y_max - st.y_min, 3)],
    height_mm: st.thickness,
    // The searched solid's bbox, unrounded: the classifier
    // rounds stock to 3 dp, which loses the ~1e-7 OCCT noise
    // that decides ceil boundaries and tie-breaks downstream
    // (suggestMaterial, the merged-DXF centres). layout()
    // and the DXF builder translate from this, not from stock.
    raw_bbox_mm: {
      x_min: rawBb.xmin,
      y_min: rawBb.ymin,
      z_min: rawBb.zmin,
      x_max: rawBb.xmax,
      y_max: rawBb.ymax,
      z_max: rawBb.zmax,
    },
    holes: man.holes,
    layers: man.layers.map((L) => L.layer),
    ...(searchResult !== undefined ? { orientation_search: searchResult } : {}),
    ...(grainAxis !== undefined ? { grain_axis: grainAxis } : {}),
    pocket_count: man.pocket_count,
    // Second-side census (v428bottomcensus), conditional.
    ...(man.bottom_features ? { bottom_features: man.bottom_features } : {}),
    // profile_tool_dia_mm: 0 until layout() (V4.6) fills it
    // from the pre-pass plan / fit-rule maxima.
    profile_tool_dia_mm: 0,
    rotate_z_deg: rotZ,
    pack_rotate_z_deg: 0,
    stock: {
      x_min: st.x_min,
      y_min: st.y_min,
      x_max: st.x_max,
      y_max: st.y_max,
      z_min: st.z_min,
      z_max: st.z_max,
      thickness: st.thickness,
    },
    // Scene position until layout() (V4.6) places the part
    // (for scene layout this IS the position: the searched
    // solid never left its scene XY).
    x_mm: st.x_min,
    y_mm: st.y_min,
    z_top: man.z_top,
  };
}

/** orient: search the six axis-aligned orientations per part,
 * score each by actual outcome, and record the best — then
 * apply the part's own transform, bottom-align, and
 * re-classify, so the job's parts + layers are the searched
 * orientation's, not the as-is classification's.
 *
 * The search runs only when auto is on (opts.auto or
 * parts.json auto); without it the parts keep their as-is
 * orientation and no orientation_search keys appear — but the
 * entry transforms, the fit checks, the bottom-align, and
 * the re-classification still run, exactly as runMultiPart's
 * prepare + final phases do for a non-auto job. The part
 * STEPs orient() writes (parts/<prefix>.step) are in the
 * part's local frame — searched + bottom-aligned, NOT sheet
 * frame; sheet placement is layout()'s job. */
export async function orient(ctx: StageContext, job: Job, opts: PipelineOptions = {}): Promise<Job> {
  const config = ctx.config;
  const partsCfg = opts.partsCfg ?? null;
  const partEntries = partsCfg?.parts ?? [];
  const alignZ = partsCfg?.align_z ?? "bottom";
  const autoMode = Boolean(opts.auto || partsCfg?.auto);
  const mode = opts.mode ?? "full";
  const only = opts.only ?? config.only ?? "";
  const minTool = opts.minTool ?? config.min_tool_mm;

  // Material (BRA-17 prune, BRA-16 fit-or-error): the CLI
  // wins, else the config's material. Validated up front so
  // a bad spec fails before any classification runs.
  const materialRaw = opts.material ?? config.material ?? null;
  let material: MaterialSpec | null = null;
  if (materialRaw !== null) {
    try {
      material = typeof materialRaw === "string" ? parseMaterial(materialRaw) : materialRaw;
    } catch (e) {
      throw new CamwiseError("usage_error", e instanceof Error ? e.message : String(e), 1);
    }
  }
  const margin = clampMarginMm(config.clamp_margin_mm, partsCfg);
  const usable = usableArea(material, margin);

  // Load the STEP and sort the solids deterministically
  // (runMultiPart: bbox-min sort).
  let data: Buffer;
  try {
    data = readFileSync(job.source_step);
  } catch {
    throw new CamwiseError("step_file_not_found", `STEP file not found: ${job.source_step}`, 1);
  }
  const bytes = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
  let shape: ShapeHandle;
  try {
    shape = ctx.kernel.importStep(bytes);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new CamwiseError("step_unreadable", `STEP import failed: ${msg}`, 1);
  }
  const solids = ctx.kernel.getSubShapes(shape, "solid");
  if (solids.length === 0) {
    throw new CamwiseError("no_solids", `no solids in STEP: ${job.source_step}`, 1);
  }
  if (solids.length !== job.parts.length) {
    throw new CamwiseError(
      "internal_error",
      `orientation search: STEP has ${solids.length} solids but the job has ${job.parts.length} parts`,
      2,
    );
  }
  const sortedSolids = [...solids].sort((a, b) =>
    compareSortKey(solidSortKey(ctx.kernel, a), solidSortKey(ctx.kernel, b)),
  );
  const matched = matchPartsByStock(ctx.kernel, sortedSolids, job.parts, job.source_step);

  // The search's oracle (runMultiPart): classifyStep in mode
  // manifest, with the run's min-tool / only and max-drill
  // 20.0 baked in (orient_search.py passes --max-drill 20.0
  // explicitly — the search's default, never the config's).
  // The oracle classifies against the config material
  // (config.material inside the resolved config), not the
  // search material — Python runs the classifier with
  // --config, never --material.
  const oracle: SearchOracle = async (oracleStepPath, dir) => {
    const res = await classifyStep(ctx.kernel, oracleStepPath, config, dir, {
      mode: "manifest",
      minTool,
      maxDrill: 20.0,
      only,
    });
    return res.parts[0]!;
  };

  // Orientation search up front (BRA-17), before any layout:
  // a material prune failure excludes the part (B8) instead
  // of failing the whole run — the search runs before any
  // part is classified, and the footprint sort below uses the
  // CHOSEN orientation's footprint (an excluded part has no
  // chosen orientation, so its as-is footprint sorts it).
  // Explicit parts.json entries skip the search for that part.
  const items = sortedSolids.map((solid, idx) => ({
    solid,
    part: matched[idx]!,
    search: null as OrientationSearch | null,
    prefix: "",
    label: "",
    entry: {} as PartEntry,
    /** B8: the search's "no orientation fits" reason, or
     * null when the part was not excluded at search time. */
    excludedReason: null as string | null,
    /** The resolved part_grain axis (v428grainorient), or
     * null when unconstrained / no auto search. */
    grainAxis: null as "x" | "y" | null,
  }));
  if (autoMode && config.part_grain !== undefined) {
    // Grain constraint in the search (v428grainorient):
    // resolve patterns against the PRE-search identity —
    // classify name/label, entry label when given — because
    // final part numbers are footprint-area order after the
    // search and do not exist yet (and the constraint
    // itself can move them). The axis rides the item
    // through the renumber onto PartInfo.grain_axis, and
    // layout packs that same part grain-held. Unmatched /
    // mixed-axis / sheet-conflict patterns refuse here by
    // the same names layout used. Explicit-entry parts are
    // resolved too (their axis carries; only their search
    // is skipped, as before).
    const identities = items.map((it, idx) => {
      const entry = partEntries[idx] ?? {};
      return entry.label !== undefined
        ? {
            name: `P${String(idx + 1).padStart(2, "0")}_${entry.label}`,
            label: entry.label,
          }
        : { name: it.part.name, label: it.part.label };
    });
    let grainByIdentity: Map<string, "x" | "y">;
    try {
      grainByIdentity = resolvePartGrain(
        config.part_grain, identities, config.grain_direction,
      );
    } catch (e) {
      if (e instanceof PackError) {
        throw new CamwiseError("fit_error", e.message, 1);
      }
      throw e;
    }
    items.forEach((it, idx) => {
      it.grainAxis = grainByIdentity.get(identities[idx]!.name) ?? null;
    });
  }
  if (autoMode) {
    for (let idx = 0; idx < items.length; idx++) {
      // Cancellation lands per part (V4.10 slice C) — the
      // search itself checks per orientation.
      throwIfCancelled(ctx.signal);
      await yieldToEventLoop();
      const entry = partEntries[idx] ?? {};
      const explicit =
        "flip_x" in entry || "flip_y" in entry || "rotate_z_deg" in entry || entry.auto === false;
      if (explicit) continue;
      const res = await searchOrientations(ctx.kernel, items[idx]!.solid, { config, material, oracle, signal: ctx.signal, partGrain: items[idx]!.grainAxis });
      if (res.error !== null) {
        // B8: no orientation fits this material — exclude
        // the part (named, with the reason) and keep the
        // rest; the prepare loop below records it under its
        // final prefix. (Pre-B8 this threw fit_error here
        // and killed the whole assembly.)
        items[idx]!.excludedReason = res.error;
        continue;
      }
      items[idx]!.search = res;
    }
    // Sort by footprint area AFTER the search (largest first)
    // so the side-by-side row packs tidily. Only when there
    // are no explicit part entries — re-sorting would
    // mismatch entries to parts.
    if (partEntries.length === 0) {
      const footprintArea = (it: (typeof items)[number]): number => {
        const s = it.search?.bestSolid ?? it.solid;
        const bb = solidBoundingBox(ctx.kernel, s);
        return (bb.xmax - bb.xmin) * (bb.ymax - bb.ymin);
      };
      items.sort((a, b) => footprintArea(b) - footprintArea(a));
    }
  }

  // Names for the final order (runMultiPart's prepare loop):
  // P<nn>_<label>, label from the entry or the position. A
  // footprint re-sort or a label entry renames the part —
  // move its artifact dir and fix the job's layers + outputs
  // first, so the re-classification below writes under the
  // new name. (On the five fixtures no rename fires: the
  // auto fixtures have equal footprints, the rest are
  // non-auto with no entries.)
  const renames = new Map<string, string>();
  items.forEach((it, i) => {
    const entry = partEntries[i] ?? {};
    const label = entry.label ?? `P${String(i + 1).padStart(2, "0")}`;
    const prefix = `P${String(i + 1).padStart(2, "0")}_${label}`;
    it.prefix = prefix;
    it.label = label;
    it.entry = entry;
    if (prefix !== it.part.name) renames.set(it.part.name, prefix);
  });
  if (renames.size > 0) renameParts(job, ctx.dir, renames);

  // Prepare phase (BRA-16): apply the orientation search
  // result + the part's own transform, then measure the
  // footprint and height, check the fit, bottom-align, and
  // re-classify. A per-part fit failure excludes the part
  // (B8) instead of failing the run — the part's output is
  // dropped (below) before the job is written, so a failed
  // part leaves no trace in the finished job.
  const partsDir = join(ctx.dir.root, "parts");
  mkdirSync(partsDir, { recursive: true });
  const newParts: PartInfo[] = [];
  const newLayers: JobLayer[] = [];
  const newFlags: string[] = [];
  const excludedParts: ExcludedPart[] = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!;
    const entry = it.entry;
    // B8: excluded at search time — record under the final
    // prefix and skip (its stale artifacts are removed after
    // the loop, with the other exclusions).
    if (it.excludedReason !== null) {
      excludedParts.push({ part: it.prefix, reason: it.excludedReason });
      continue;
    }
    const flipX = entry.flip_x ?? false;
    const flipY = entry.flip_y ?? false;
    const rotZ = entry.rotate_z_deg ?? 0;
    let solid = it.search !== null ? it.search.bestSolid! : it.solid;
    if (flipX) solid = rotateAboutCentre(ctx.kernel, solid, { x: 1, y: 0, z: 0 }, 180);
    if (flipY) solid = rotateAboutCentre(ctx.kernel, solid, { x: 0, y: 1, z: 0 }, 180);
    if (rotZ) solid = rotateAboutCentre(ctx.kernel, solid, { x: 0, y: 0, z: 1 }, rotZ);
    const bb = solidBoundingBox(ctx.kernel, solid);
    const fw = bb.xmax - bb.xmin;
    const fd = bb.ymax - bb.ymin;
    const height = bb.zmax - bb.zmin;
    // B8: the fit check + re-classification are the per-part
    // fit gate for non-search parts (explicit entries) and the
    // safety net for searched ones. A fit_error here excludes
    // the part instead of failing the run; anything else
    // propagates.
    let man: PartManifest;
    try {
      checkPartFits(it.prefix, fw, fd, height, material, usable);
      // Bottom-align (align_z=bottom) + export the part STEP.
      // The placement origin is the part's own frame here —
      // the sheet translation is layout()'s job.
      let placed = solid;
      if (alignZ === "bottom" && bb.zmin !== 0) {
        placed = ctx.kernel.located(placed, translationMatrix(0, 0, -bb.zmin));
      }
      const partStep = join(partsDir, `${it.prefix}.step`);
      writeFileSync(partStep, ctx.kernel.exportStep(placed));
      const partOutDir = join(partsDir, it.prefix);
      // Classify the in-memory placed solid, not the STEP just
      // written: the export/import round-trip flips 1-ULP
      // sampled-area picks (pre-fuse profile-face pick, now
      // fallback-only — see classifySolids).
      ({ manifest: man } = await classifySolidPart(ctx.kernel, placed, partStep, config, partOutDir, {
        mode,
        minTool,
        only,
      }));
    } catch (e) {
      if (!(e instanceof CamwiseError) || e.errorName !== "fit_error") throw e;
      excludedParts.push({ part: it.prefix, reason: e.message });
      continue;
    }
    const searchResult =
      it.search !== null ? toOrientationSearchResult(it.search) : undefined;
    newParts.push(
      partInfoFromManifest(man, it.prefix, it.label, flipX, flipY, rotZ, searchResult, bb, it.grainAxis ?? undefined),
    );
    for (const L of man.layers) {
      // Orient seam (v426producerstatsseams): rest spread shares
      // the est with the manifest layer — sanitize in place
      // before the copy (see classify assemble seam).
      sanitizeVCarveStatsInPlace(L.est);
      const { layer, ...rest } = L;
      // depends_on names a layer in the same part: it takes
      // the prefix too (prefixLayers in multipart.ts, and
      // multi_part.py:343/542) — without it the drill never
      // sees its pocket in the plan's layer set and plunges
      // from the top instead of rapiding down (eight_parts
      // P08 DRILL_D8.00_D6.00_START5.00: 3.5 s, not 1.7 s).
      newLayers.push({
        layer: `${it.prefix}__${layer}`,
        part: it.prefix,
        ...rest,
        ...(L.depends_on ? { depends_on: `${it.prefix}__${L.depends_on}` } : {}),
      });
    }
    // runMultiPart prefixes each part's flags with its name
    // (combinedFlags): "[P01_P01] <flag>". The TOOL PLAN and
    // REGISTRATION PINS flags are added by plan()/layout()
    // later and stay unprefixed, as in runMultiPart.
    newFlags.push(...man.flags.map((f) => `[${it.prefix}] ${f}`));
  }
  // B8: drop the excluded parts' stale artifacts — the
  // classify-time per-part dir (renamed to the final prefix
  // above when a rename fired) and the part STEP the prepare
  // loop wrote before a fit failure — so the finished job
  // carries no orphan part dirs. refreshOutputs below drops
  // their job.outputs entries (the names are gone from
  // job.parts).
  for (const ex of excludedParts) {
    rmSync(join(partsDir, ex.part), { recursive: true, force: true });
    rmSync(join(partsDir, `${ex.part}.step`), { force: true });
  }
  if (newParts.length === 0) {
    // Every part was excluded: there is no job to produce.
    // Still a hard fit_error (the temp dir is removed and
    // no dir is swapped into place), naming every part with
    // its reason — the per-part reasons keep the old pins'
    // substrings (e.g. "height 8.00 mm > material thickness
    // 5.00 mm" inside the search's pruned list).
    const mat =
      material !== null
        ? `${pyFormatFixed(material.x, 1)} x ${pyFormatFixed(material.y, 1)} x ${pyFormatFixed(material.thickness, 1)} mm`
        : "no material given";
    throw new CamwiseError(
      "fit_error",
      `no part fits material ${mat} — all ${excludedParts.length} part(s) excluded:\n` +
        excludedParts.map((e) => `${e.part}: ${e.reason}`).join("\n"),
      1,
    );
  }
  if (excludedParts.length > 0) {
    job.excluded_parts = excludedParts;
  }
  job.parts = newParts;
  job.layers = newLayers;
  job.flags = newFlags;
  refreshOutputs(job, ctx.dir);
  writeJob(ctx.dir, job);
  return job;
}

/** Translate per-contour profile anchors by a layout
 * placement (v426outlinemultiloopcap): the anchor points
 * move into sheet frame unrounded (V4.26
 * profilepocketislandanchor3dp: the exact anchor record
 * shifted, like the facing anchor; a 3 dp record shifts
 * by the same exact dx); the outward units do not move
 * under translation (a pack rotation rotates them —
 * transformProfileAnchors, v428pack90fix). */
export function translateProfileAnchors(
  anchors: [number, number, number, number][],
  dx: number,
  dy: number,
): [number, number, number, number][] {
  return anchors.map(([x, y, ux, uy]) => [x + dx, y + dy, ux, uy]);
}

/** Translate est outline records by a layout placement
 * (v426outlinethread): coordinates move into sheet frame
 * unrounded (v426outline3dpexact: the exact record shifted,
 * like the facing outlines and profile anchors; a stored
 * 3 dp record shifts by the same exact dx/dy); radii and
 * arc angles do not move under translation (a pack
 * rotation rotates both — transformOutlineSegs,
 * v428pack90fix). */
export function translateOutlineSegs(
  loops: OutlineSegRecord[][],
  dx: number,
  dy: number,
): OutlineSegRecord[][] {
  return loops.map((loop) =>
    loop.map((s): OutlineSegRecord => {
      switch (s[0]) {
        case "L":
          return ["L", s[1] + dx, s[2] + dy, s[3] + dx, s[4] + dy];
        case "A":
          return ["A", s[1] + dx, s[2] + dy, s[3], s[4], s[5]];
        case "C":
          return ["C", s[1] + dx, s[2] + dy, s[3]];
        case "P":
          return [
            "P",
            ...(s.slice(1) as number[]).map((v, i) => v + (i % 2 === 0 ? dx : dy)),
          ];
      }
    }),
  );
}

/** Pack-rotation form of translateProfileAnchors
 * (v428pack90fix): anchor points rotate into sheet frame
 * and the outward units rotate with them. */
export function transformProfileAnchors(
  anchors: [number, number, number, number][],
  T: PlacementTransform,
): [number, number, number, number][] {
  return anchors.map(([x, y, ux, uy]) => [
    ...T.point(x, y),
    ...T.direction(ux, uy),
  ] as [number, number, number, number]);
}

/** Pack-rotation form of translateOutlineSegs
 * (v428pack90fix): coordinates rotate into sheet frame,
 * arc angles gain the rotation, radii stand. A malformed
 * stored record stands verbatim (the translate path's
 * contract — consumers guard it), never a guessed outline. */
export function transformOutlineSegs(
  loops: OutlineSegRecord[][],
  T: PlacementTransform,
): OutlineSegRecord[][] {
  return loops.map((loop) => transformOutlineRecords(loop, T) ?? loop);
}


// ---- common-line shared-edge cutting (v428commonline)
//
// Opt-in only (config commonline.fly): an eligible
// adjacent pair packs at a one-kerf gap (or, in scene
// layout, already stands at one kerf) so both profile
// offset centrelines coincide; layout measures the
// shared segment from the placed outlines, emits one
// COMMONLINE layer flown before the trimmed profiles,
// and marks both profile layers commonline_trim_mm so
// pricing/generator never re-fly the segment. Default
// off: no candidate scan, no flag, byte-identical.
interface CommonlineCandidate {
  a: string;
  b: string;
  dia: number;
  shared: number;
  thickness: number;
  toolSource: string;
  tabCount: number;
  tabLength: number;
  tabThickness: number;
}

/** Rectangular single-loop straight profile outline
 * matching the part footprint, or null (curved /
 * multi-loop / through-cut outlines are controls,
 * never common-line candidates). */
function commonlineRectProfile(
  job: Job, partName: string,
): JobLayer | null {
  const part = job.parts.find((p) => p.name === partName);
  if (!part) return null;
  const profiles = job.layers.filter(
    (L) => L.part === partName && L.operation === "profile" &&
      !/THROUGH_CUT/.test(L.layer),
  );
  if (profiles.length !== 1) return null;
  const L = profiles[0]!;
  const loops = L.est.outline_segs;
  if (!Array.isArray(loops) || loops.length !== 1) return null;
  const segs = loops[0]!;
  if (segs.length !== 4 || segs.some((s) => s[0] !== "L")) return null;
  const xs = segs.flatMap((s) => [s[1] as number, s[3] as number]);
  const ys = segs.flatMap((s) => [s[2] as number, s[4] as number]);
  const w = Math.max(...xs) - Math.min(...xs);
  const d = Math.max(...ys) - Math.min(...ys);
  // Footprint in either spin (scene parts may stand
  // rotated); the placed stock decides the facing edge.
  const [fw, fd] = part.footprint_mm;
  const match = (Math.abs(w - fw) < 0.1 && Math.abs(d - fd) < 0.1) ||
    (Math.abs(w - fd) < 0.1 && Math.abs(d - fw) < 0.1);
  if (!match) return null;
  return L;
}

/** Eligibility of one ordered pair (a left of b, equal
 * placed depth) for a shared vertical edge. Returns
 * the candidate, a named refusal reason for a
 * near-miss, or null for a silent control. */
function commonlinePairCheck(
  job: Job,
  aName: string,
  bName: string,
  diaA: number | null | undefined,
  diaB: number | null | undefined,
  config: ResolvedConfig,
  settings: ReturnType<typeof toolplanSettings>,
  twoSided: boolean,
): { candidate: CommonlineCandidate } | { refusal: string } | null {
  const a = job.parts.find((p) => p.name === aName)!;
  const b = job.parts.find((p) => p.name === bName)!;
  const profA = commonlineRectProfile(job, aName);
  const profB = commonlineRectProfile(job, bName);
  if (!profA || !profB) return null; // curved/complex control
  const shared = a.footprint_mm[1];
  const remedy = "remedy: remodel the pair to a full shared straight edge, " +
    "record matching tooling, or hand-cut / fly separate profiles " +
    "(drop commonline.fly)";
  if (twoSided) {
    return { refusal: `commonline_not_flown: ${aName}/${bName} two-sided flip job — ` +
      `the shared edge would sever the side-B tab retention; ${remedy}` };
  }
  if (Math.abs(a.footprint_mm[1] - b.footprint_mm[1]) > 0.05) {
    return { refusal: `commonline_not_flown: ${aName}/${bName} facing edge lengths ` +
      `${pyFormatFixed(a.footprint_mm[1], 2)} vs ${pyFormatFixed(b.footprint_mm[1], 2)} mm ` +
      `partial-overlap — only a full shared straight edge flies once; ${remedy}` };
  }
  if (shared < COMMONLINE_MIN_SHARED_MM) return null;
  const thickA = profA.cut_depth;
  const thickB = profB.cut_depth;
  if (Math.abs(thickA - thickB) > 0.05 ||
      Math.abs(a.z_top - b.z_top) > 0.05) {
    return { refusal: `commonline_not_flown: ${aName}/${bName} thickness/z-top mismatch ` +
      `(${pyFormatFixed(thickA, 2)}/${pyFormatFixed(a.z_top, 2)} vs ` +
      `${pyFormatFixed(thickB, 2)}/${pyFormatFixed(b.z_top, 2)} mm) — one centreline ` +
      `cannot form both edges at one depth; ${remedy}` };
  }
  if (diaA == null || diaB == null || Math.abs(diaA - diaB) > 0.05) {
    return { refusal: `commonline_not_flown: ${aName}/${bName} kerf mismatch — profile ` +
      `tools ${diaA ?? "none"} vs ${diaB ?? "none"} mm have no shared centreline; ${remedy}` };
  }
  const dia = diaA;
  const cfgDia = config.commonline_fly?.dia_mm;
  let toolSource: string;
  if (cfgDia !== undefined) {
    if (Math.abs(cfgDia - dia) > 0.05) {
      return { refusal: `commonline_not_flown: ${aName}/${bName} kerf mismatch — recorded ` +
        `commonline dia_mm ${cfgDia} mm != profile tool dia ${dia} mm; ${remedy}` };
    }
    toolSource = "config dia_mm";
  } else if (config.tool_crib !== undefined) {
    const inCrib = config.tool_crib.tools.some(
      (t) => t.kind === "endmill" && Math.abs(t.dia_mm - dia) < 0.05,
    );
    if (!inCrib) {
      return { refusal: `commonline_not_flown: ${aName}/${bName} no recorded crib endmill ` +
        `at the ${dia} mm kerf dia (ball-nose/other dia never substituted); ${remedy}` };
    }
    toolSource = "tool crib";
  } else {
    toolSource = "profile plan tool";
  }
  // Tab bridges on the shared segment (retention never
  // severed): recorded tab settings, capped like
  // profile tabs; a bridge too long for the segment is
  // a tab conflict, refused by name.
  let tabCount = 0;
  let tabLength = 0;
  let tabThickness = 0;
  if (settings.tabs.enabled) {
    const perim = 2 * (a.footprint_mm[0] + a.footprint_mm[1]);
    tabLength = Math.min(
      settings.tabs.length_mm ?? 5, Math.max(2, perim / 10),
    );
    tabThickness = Math.min(
      settings.tabs.thickness_mm ?? 3, thickA / 2,
    );
    tabCount = shared >= 40 ? 2 : 1;
    if (tabLength > shared / 4 || tabThickness <= 0 ||
        tabThickness >= thickA) {
      return { refusal: `commonline_not_flown: ${aName}/${bName} tab conflict — tab ` +
        `bridge length ${pyFormatFixed(tabLength, 2)} mm / thickness ` +
        `${pyFormatFixed(tabThickness, 2)} mm cannot retain the ` +
        `${pyFormatFixed(shared, 2)} mm shared segment; ${remedy}` };
    }
  }
  return {
    candidate: {
      a: aName, b: bName, dia, shared, thickness: thickA,
      toolSource, tabCount, tabLength, tabThickness,
    },
  };
}

/** Emit the COMMONLINE layer + flag from the placed
 * outlines (sheet/scene frame stocks), marking both
 * profile layers trimmed. Returns false (named flag
 * pushed) when the placed geometry does not measure
 * as the candidate promised. */
function commonlineEmit(
  job: Job,
  cand: CommonlineCandidate,
  axis: "x" | "y",
  gapBefore: number,
): boolean {
  const a = job.parts.find((p) => p.name === cand.a)!;
  const b = job.parts.find((p) => p.name === cand.b)!;
  let start: [number, number];
  let end: [number, number];
  let gapAfter: number;
  let overlap: number;
  if (axis === "y") {
    gapAfter = b.stock.x_min - a.stock.x_max;
    const y0 = Math.max(a.stock.y_min, b.stock.y_min);
    const y1 = Math.min(a.stock.y_max, b.stock.y_max);
    overlap = y1 - y0;
    const midX = (a.stock.x_max + b.stock.x_min) / 2;
    start = [pyRound(midX, 3), pyRound(y0, 3)];
    end = [pyRound(midX, 3), pyRound(y1, 3)];
  } else {
    gapAfter = b.stock.y_min - a.stock.y_max;
    const x0 = Math.max(a.stock.x_min, b.stock.x_min);
    const x1 = Math.min(a.stock.x_max, b.stock.x_max);
    overlap = x1 - x0;
    const midY = (a.stock.y_max + b.stock.y_min) / 2;
    start = [pyRound(x0, 3), pyRound(midY, 3)];
    end = [pyRound(x1, 3), pyRound(midY, 3)];
  }
  if (Math.abs(gapAfter - cand.dia) > 0.05 ||
      Math.abs(overlap - cand.shared) > 0.05) {
    job.flags.push(
      `commonline_not_flown: ${cand.a}/${cand.b} placed outlines measure gap ` +
      `${pyFormatFixed(gapAfter, 2)} mm / overlap ${pyFormatFixed(overlap, 2)} mm, ` +
      `not one kerf (${cand.dia} mm) over the full ${pyFormatFixed(cand.shared, 2)} mm ` +
      `edge — separate profiles stand; remedy: re-nest the pair adjacent at one kerf ` +
      `or hand-cut`,
    );
    return false;
  }
  const widthSaving = gapBefore - cand.dia;
  const rec: CommonLineRecord = {
    parts: [cand.a, cand.b],
    axis,
    start_mm: start,
    end_mm: end,
    shared_length_mm: pyRound(cand.shared, 3),
    flown_length_mm: pyRound(cand.shared + cand.dia, 3),
    tool_dia_mm: cand.dia,
    tool_source: cand.toolSource,
    thickness_mm: pyRound(cand.thickness, 3),
    gap_before_mm: pyRound(gapBefore, 3),
    gap_after_mm: pyRound(cand.dia, 3),
    width_saving_mm: pyRound(widthSaving, 3),
    area_saving_mm2: pyRound(widthSaving * cand.shared, 3),
    tab_count: cand.tabCount,
    tab_length_mm: pyRound(cand.tabLength, 3),
    tab_thickness_mm: pyRound(cand.tabThickness, 3),
  };
  const checked = validateCommonLineRecord(rec);
  if (!checked.ok) {
    job.flags.push(
      `commonline_not_flown: ${cand.a}/${cand.b} measured record refused ` +
      `(${checked.error}) — separate profiles stand; remedy: re-plan from the STEP`,
    );
    return false;
  }
  const layer: JobLayer = {
    layer: `${cand.a}__COMMONLINE`,
    part: cand.a,
    operation: "commonline",
    start_depth: 0,
    cut_depth: cand.thickness,
    segment_count: 1,
    centres: [[
      pyRound((start[0] + end[0]) / 2, 3),
      pyRound((start[1] + end[1]) / 2, 3),
    ]],
    diameter: cand.dia,
    est: {
      commonline: rec,
      depth_mm: cand.thickness,
      perimeter_mm: rec.flown_length_mm,
      bbox_mm: [
        Math.min(start[0], end[0]) - cand.dia / 2,
        Math.min(start[1], end[1]) - cand.dia / 2,
        Math.max(start[0], end[0]) + cand.dia / 2,
        Math.max(start[1], end[1]) + cand.dia / 2,
      ],
      outline_segs: [[["L", start[0], start[1], end[0], end[1]]]],
    },
  };
  job.layers.push(layer);
  for (const name of [cand.a, cand.b]) {
    const prof = commonlineRectProfile(job, name);
    if (prof) prof.est = { ...prof.est, commonline_trim_mm: rec.flown_length_mm };
  }
  job.flags.push(
    `commonline_detected: ${cand.a}/${cand.b} shared straight edge ` +
    `${pyFormatFixed(cand.shared, 2)} mm flown once at one-kerf gap ` +
    `${pyFormatFixed(cand.dia, 2)} mm (${cand.toolSource} tool) instead of ` +
    `${pyFormatFixed(gapBefore, 2)} mm tool-spacing gap — width saving ` +
    `${pyFormatFixed(widthSaving, 2)} mm, area saving ` +
    `${pyFormatFixed(rec.area_saving_mm2, 1)} mm2, one ` +
    `${pyFormatFixed(rec.flown_length_mm, 2)} mm centreline traversal set saved; ` +
    `${cand.tabCount} tab bridge(s) on the shared segment retain both parts; ` +
    `remaining profiles trimmed, never double-flown`,
  );
  return true;
}

/** layout: place the parts on the sheet inside the clamp
 * margin, enforcing the spacing rules (kerf + web + kerf
 * between parts, kerf only to the usable-area boundary).
 *
 * The profile tools come from a pre-pass plan over the
 * job's layers (BRA-20) — or, when no merged plan exists,
 * from the per-part fit-rule maxima — exactly as
 * runMultiPart derives them before packing. The spacing
 * re-check against the CHOSEN plan is plan()'s job; layout()
 * records check: null. */
export function layout(ctx: StageContext, job: Job, opts: PipelineOptions = {}): Job {
  // A re-layout invalidates any priced-plan stash from a
  // previous layout of this job object (v428nestpricecost);
  // the nesting block below re-stashes only on a fresh
  // priced adjudication.
  pricedPlanStash.delete(job);
  // Common-line (v428commonline): a re-layout drops any
  // stale COMMONLINE layer / trim marks / flags from a
  // previous layout of this job object; the scan below
  // re-derives them from the placed outlines. Absent on
  // every first layout / flag-off job (byte-identical).
  if (job.layers.some((L) => L.operation === "commonline")) {
    job.layers = job.layers.filter((L) => L.operation !== "commonline");
    for (const L of job.layers) {
      if (L.est.commonline_trim_mm !== undefined) {
        const { commonline_trim_mm: _drop, ...rest } = L.est;
        L.est = rest;
      }
    }
    job.flags = job.flags.filter((f) => !f.includes("commonline_"));
  }
  // v426descriptorproducerstats: hostile vcarve stats on a
  // stored/hand record drop to the absent fallback before
  // the facing fix-up and pre-plan price them; the est
  // spreads below would otherwise carry them verbatim into
  // sheet frame. Legit stats are translation-invariant
  // lengths/counts and stand byte-identical.
  for (const L of job.layers) sanitizeVCarveStatsInPlace(L.est);
  const config = ctx.config;
  const partsCfg = opts.partsCfg ?? null;
  const cfgFile = opts.cfgFile ?? null;
  const layoutMode = partsCfg?.layout ?? "side_by_side";
  const gap = partsCfg?.gap_mm ?? 10;
  const planId = opts.plan ?? "";

  // Layout scalars (BRA-16): parts.json wins, then the
  // resolved config, then the defaults (layout.py).
  const margin = clampMarginMm(config.clamp_margin_mm, partsCfg);
  let material: MaterialSpec | null = null;
  const materialRaw = opts.material ?? config.material ?? null;
  if (materialRaw !== null) {
    try {
      material = typeof materialRaw === "string" ? parseMaterial(materialRaw) : materialRaw;
    } catch (e) {
      throw new CamwiseError("usage_error", e instanceof Error ? e.message : String(e), 1);
    }
  }
  const usable = usableArea(material, margin);
  const webMin = webMinMm(config.web_min_mm, partsCfg);
  const webViolation = checkMarginWeb(margin, webMin);
  if (webViolation) {
    throw new CamwiseError("usage_error", webViolation, 1);
  }
  const pinClearance = pinClearanceMm(config.pin_clearance_mm, partsCfg);
  const twoSided = partsCfg?.two_sided ?? cfgFile?.two_sided ?? false;
  const pinDia =
    cfgFile?.pin_diameter_mm ?? partsCfg?.pin_diameter_mm ?? DEFAULT_PIN_DIAMETER_MM;

  const settings = toolplanSettings(config.toolplan, config.cut_direction, config.grain_direction, config.tool_crib, config.dogbone_relief);
  const partMinDims: Record<string, number> = Object.fromEntries(
    job.parts.map((p) => [p.name, Math.min(p.footprint_mm[0], p.footprint_mm[1])]),
  );
  const partZTops: Record<string, number> = Object.fromEntries(
    job.parts.map((p) => [p.name, p.z_top]),
  );

  // ---- facing fix-up BEFORE the pre-plan (B16,
  // multi_part.py): the pre-plan picks the profile tools the
  // layout is packed from, and a facing layer drives the tool
  // choice up (it wants the largest endmill that fits). If
  // the fix-up ran only in plan(), the pre-plan would pack
  // for the per-part facing (or none) and the re-check would
  // fail on the re-plan's bigger tools (223514: packed gap
  // 24.05 mm against plan A's 12.7+12.7+5 = 30.40 mm). The
  // stock is the B7 stockTop (M3) — the explicit material's
  // thickness, else the tallest part with >= 1 layer — never
  // the suggested thickness (B1), so this fix-up and the one
  // in plan() agree (the second is a no-op). Python fixes the
  // facing up before planning at all, so its pre-plan sees
  // final layers.
  fixFacingLayers(
    job.layers,
    job.parts,
    facingStockTopMm(material !== null ? material.thickness : null, job.layers, job.parts),
  );

  // ---- profile tools first (BRA-16 spacing, BRA-20
  // pre-pass): the layout is packed from the chosen plan's
  // profile tools, or the fit-rule maxima when no merged
  // plan exists.
  const profileDias: Record<string, number | null> = {};
  let profileToolSource: string | null = null;
  if (layoutMode === "side_by_side" && opts.nestingSharedProfileDias !== undefined) {
    // Counterfactual run sharing the outer pre-plan
    // (v428nestpricecost): identical layers/settings/plan
    // id, so the dias are the values this run's own
    // pre-plan would recompute — copy, never alias.
    Object.assign(profileDias, opts.nestingSharedProfileDias.dias);
    profileToolSource = opts.nestingSharedProfileDias.source;
    nestingPriceStats.counterfactualPrePlanShared += 1;
  } else if (layoutMode === "side_by_side") {
    const prePlan =
      job.layers.length > 0
        ? // Pre-layout pre-plan: layers are unplaced, so the
          // outline cap stays gated off (placed: false is the
          // default; named here — v426outlinethread).
          planTools(job.layers, settings, partMinDims, partZTops, null, { placed: false })
        : { plans: [], error: "no layers" };
    if (prePlan.plans.length > 0) {
      const chosenPre = choosePlan(prePlan.plans, planId)!;
      Object.assign(profileDias, planProfileTools(chosenPre));
      for (const p of job.parts) {
        if (!(p.name in profileDias)) profileDias[p.name] = null;
      }
      profileToolSource = `plan ${chosenPre.id}`;
    } else {
      for (const p of job.parts) {
        profileDias[p.name] = profileToolDiameter(
          job.layers.filter((L) => L.part === p.name),
          settings,
          Math.min(p.footprint_mm[0], p.footprint_mm[1]),
        );
      }
      profileToolSource = "fit-rule maxima (no merged plan)";
    }
  }

  // Grain constraint (v428grainconstraint): resolve the
  // config part_grain patterns against the parts before
  // packing. Unmatched/conflicting patterns refuse by name
  // here, before any placement is written; an empty map is
  // the unconstrained layout, byte-identical. When orient
  // carried resolved axes on the parts (v428grainorient,
  // auto search: patterns resolved against the pre-search
  // identity), the carried set is the constrained set —
  // re-resolving against final names would constrain a
  // second, renumbered part.
  let grainByPart: Map<string, "x" | "y">;
  try {
    grainByPart =
      carriedGrainByPart(job.parts, config.grain_direction) ??
      resolvePartGrain(
        config.part_grain,
        job.parts.map((p) => ({ name: p.name, label: p.label })),
        config.grain_direction,
      );
  } catch (e) {
    if (e instanceof PackError) throw new CamwiseError("fit_error", e.message, 1);
    throw e;
  }
  if (layoutMode !== "side_by_side") {
    // Scene layout keeps scene XY (pack rotation 0), so a
    // constrained part is honored as placed — unless its
    // oriented frame already rotated it off-axis.
    for (const p of job.parts) {
      if (!grainByPart.has(p.name)) continue;
      const rot = ((p.rotate_z_deg % 180) + 180) % 180;
      if (rot > 1e-9 && Math.abs(rot - 180) > 1e-9) {
        throw new CamwiseError(
          "fit_error",
          `grain_constraint_conflict: ${p.name} grain ${grainByPart.get(p.name)} but scene layout ` +
            `places it at rotate_z ${p.rotate_z_deg} degrees, off the grain axis — ` +
            `align the part or drop the constraint`,
          1,
        );
      }
    }
  }

  // Common-line candidate (v428commonline): opt-in only.
  // Side-by-side: scan consecutive pairs for the first
  // eligible shared-edge pair (near-miss refusals named
  // only when no pair flies). Scene: measured after
  // placement below from the scene stocks.
  let commonlineCand: CommonlineCandidate | null = null;
  let commonlineRefusal: string | null = null;
  if (config.commonline_fly !== undefined &&
      layoutMode === "side_by_side" && job.parts.length >= 2) {
    for (let i = 0; i + 1 < job.parts.length; i++) {
      const a = job.parts[i]!;
      const b = job.parts[i + 1]!;
      const res = commonlinePairCheck(
        job, a.name, b.name,
        profileDias[a.name], profileDias[b.name],
        config, settings, twoSided,
      );
      if (res === null) continue;
      if ("candidate" in res) {
        commonlineCand = res.candidate;
        break;
      }
      commonlineRefusal ??= res.refusal;
    }
    if (commonlineCand !== null) commonlineRefusal = null;
  }
  const commonlinePair: readonly [string, string, number] | null =
    commonlineCand !== null
      ? [commonlineCand.a, commonlineCand.b, commonlineCand.dia]
      : null;

  // ---- pack phase (BRA-16): shelf packing inside the usable
  // area (material minus clamp margin). Unbounded when no
  // material is given: a single row, exactly the old
  // behaviour, so the regressions do not move.
  //
  // F1 slice (a): a job that does not fit one sheet splits
  // across sheets instead of dead-ending — bounded by the
  // given material when there is one (today's fit_error), or
  // by the configured bed (ctx.machine) when no material was
  // given and the suggested sheet exceeds the bed (today's
  // B14 warning over a 6450 mm suggestion). Each sheet packs
  // within the usable area with its own layout; placements
  // stay aligned with job.parts, in per-sheet coordinates.
  // A single part larger than the usable area still refuses
  // (material given) or keeps the warning path (no material —
  // the part itself exceeds the bed, no split fixes it).
  // Per-sheet guides/G-code is slice (b): guides clamp each
  // sheet separately and G-code posts one file per sheet —
  // never the overlapped sheets as one.
  let placements: PackPlacement[] | null = null;
  // Grain counterfactual retained so the record can be
  // recomputed if nesting (below) replaces the shelf layout.
  let grainUnconstrainedSheets: PackPlacement[][] | null = null;
  let sheetPackings: SheetPacking[] | null = null;
  let sheetUsable: [number, number] | null = null;
  // The pack decision as a function of the rects, so the
  // grain yield counterfactual re-runs the exact same
  // single/multi-sheet logic unconstrained
  // (v428grainconstraint) instead of a second copy drifting.
  const packDecision = (
    rects: PackRect[],
  ): {
    placements: PackPlacement[];
    sheetPackings: SheetPacking[] | null;
    sheetUsable: [number, number] | null;
  } => {
    const flattenSheets = (sheets: SheetPacking[]): PackPlacement[] => {
      const byName = new Map<string, PackPlacement>();
      for (const sh of sheets) for (const pl of sh.placements) byName.set(pl.name, pl);
      return rects.map((r) => byName.get(r.name)!);
    };
    if (usable !== null) {
      try {
        return {
          placements: packShelf(rects, gap, usable[0], usable[1], webMin, commonlinePair),
          sheetPackings: null,
          sheetUsable: null,
        };
      } catch (e) {
        if (!(e instanceof PackError)) throw e;
        const sheets = packSheets(rects, gap, usable[0], usable[1], webMin);
        if (sheets.length <= 1) throw e;
        return {
          placements: flattenSheets(sheets),
          sheetPackings: sheets,
          sheetUsable: usable,
        };
      }
    }
    const single = packShelf(rects, gap, null, null, webMin, commonlinePair);
    const bed = ctx.machine?.bed;
    if (
      bed !== undefined &&
      Number.isFinite(bed.width_mm) &&
      bed.width_mm > 0 &&
      Number.isFinite(bed.depth_mm) &&
      bed.depth_mm > 0
    ) {
      const [reqW, reqD] = requiredUsableExtents(single, profileDias, webMin);
      const maxH = Math.max(
        0,
        ...job.parts.map((p) =>
          p.raw_bbox_mm !== undefined ? p.raw_bbox_mm.z_max - p.raw_bbox_mm.z_min : p.height_mm,
        ),
      );
      const sug = suggestMaterial(reqW, reqD, maxH, margin);
      if (sug.x > bed.width_mm || sug.y > bed.depth_mm) {
        const bedUsable: [number, number] = [
          bed.width_mm - 2 * margin,
          bed.depth_mm - 2 * margin,
        ];
        try {
          const sheets = packSheets(rects, gap, bedUsable[0], bedUsable[1], webMin);
          if (sheets.length > 1) {
            return {
              placements: flattenSheets(sheets),
              sheetPackings: sheets,
              sheetUsable: bedUsable,
            };
          }
        } catch (e) {
          if (!(e instanceof PackError)) throw e;
          // A part larger than the bed usable area: no split
          // fixes it — keep the unbounded layout + B14
          // warning, exactly as before.
        }
      }
    }
    return { placements: single, sheetPackings: null, sheetUsable: null };
  };
  if (layoutMode === "side_by_side") {
    const rects: PackRect[] = job.parts.map((p) => ({
      name: p.name,
      w: p.footprint_mm[0],
      d: p.footprint_mm[1],
      tool_dia: profileDias[p.name] ?? null,
      grain: grainByPart.get(p.name) ?? null,
    }));
    try {
      const decided = packDecision(rects);
      placements = decided.placements;
      sheetPackings = decided.sheetPackings;
      sheetUsable = decided.sheetUsable;
    } catch (e) {
      if (e instanceof PackError) throw new CamwiseError("fit_error", e.message, 1);
      throw e;
    }
    // Grain yield record: the same decision unconstrained.
    // A counterfactual that does not fit records null,
    // never a faked delta.
    if (grainByPart.size > 0) {
      let unconstrainedSheets: PackPlacement[][] | null = null;
      try {
        const free = packDecision(rects.map((r) => ({ ...r, grain: null })));
        unconstrainedSheets =
          free.sheetPackings !== null
            ? free.sheetPackings.map((sh) => sh.placements)
            : [free.placements];
        grainUnconstrainedSheets = unconstrainedSheets;
      } catch (e) {
        if (!(e instanceof PackError)) throw e;
      }
      const constrainedSheets =
        sheetPackings !== null
          ? sheetPackings.map((sh) => sh.placements)
          : [placements];
      job.grain_constraint = grainConstraintRecord(
        grainByPart,
        constrainedSheets,
        unconstrainedSheets,
        profileDias,
        webMin,
      );
      job.flags = job.flags.filter((f) => !f.startsWith("GRAIN CONSTRAINT"));
      job.flags.push(grainConstraintFlag(job.grain_constraint));
    } else {
      delete job.grain_constraint;
    }
  } else {
    // layout == "scene": keep scene XY; check the union fits.
    // The parts' stocks after orient() ARE the scene stocks
    // (the search rotates about the centre, the bottom-align
    // moves Z only), so the union comes from the Job.
    if (usable !== null) {
      const uw =
        Math.max(...job.parts.map((p) => p.stock.x_max)) -
        Math.min(...job.parts.map((p) => p.stock.x_min));
      const ud =
        Math.max(...job.parts.map((p) => p.stock.y_max)) -
        Math.min(...job.parts.map((p) => p.stock.y_min));
      if (uw > usable[0] + TOL_MM || ud > usable[1] + TOL_MM) {
        throw new CamwiseError(
          "fit_error",
          `scene layout ${pyFormatFixed(uw, 2)} x ${pyFormatFixed(ud, 2)} mm does not fit ` +
            `usable area ${pyFormatFixed(usable[0], 2)} x ${pyFormatFixed(usable[1], 2)} mm ` +
            `(overshoot ${pyFormatFixed(Math.max(0, uw - usable[0]), 2)} x ` +
            `${pyFormatFixed(Math.max(0, ud - usable[1]), 2)} mm)`,
          1,
        );
      }
    }
    if (grainByPart.size > 0) {
      // Scene placement is the constraint honored as-is:
      // same union either way, yield delta zero by
      // construction (recorded, not hidden).
      const uw =
        Math.max(...job.parts.map((p) => p.stock.x_max)) -
        Math.min(...job.parts.map((p) => p.stock.x_min));
      const ud =
        Math.max(...job.parts.map((p) => p.stock.y_max)) -
        Math.min(...job.parts.map((p) => p.stock.y_min));
      const area = pyRound(uw * ud, 3);
      job.grain_constraint = {
        axis: [...grainByPart.values()][0]!,
        parts: [...grainByPart.entries()].map(([name, grain]) => ({ name, grain })),
        constrained: { sheets: 1, required_area_mm2: area },
        unconstrained: { sheets: 1, required_area_mm2: area },
        delta_area_mm2: 0,
        delta_pct: 0,
      };
      job.flags = job.flags.filter((f) => !f.startsWith("GRAIN CONSTRAINT"));
      job.flags.push(grainConstraintFlag(job.grain_constraint));
    } else {
      delete job.grain_constraint;
    }
  }

  // True-shape nesting (v428trueshapenest, NEb; default
  // adjudication v428nestdefault, NEc; motion-aware
  // adjudication v428nestmotion, NEd): tri-state config
  // true_shape_nesting — explicit false = the shelf layout
  // above, byte-identical, no record; explicit true =
  // adjudicate with the record always carried; absent =
  // adjudicate by default on multi-part jobs, record+flag
  // only when nesting is chosen (defaulted mark), so
  // single-part and no-win jobs stay byte-identical to
  // explicit false. The shelf result stands as the
  // adjudication baseline: both candidate layouts are
  // priced counterfactually (clone + forced layout +
  // planJobLayers, the core plan() uses) and nesting is
  // chosen on the combined area x Plan A motion criterion
  // (adjudicateNesting: fewer sheets dominates, same
  // sheets area_ratio * plan_a_ratio < 1, more sheets
  // never; motion unpriceable = named area-only fallback)
  // — never silently worse than shelf, forgone area or
  // motion named in the reason. Bounds: the given
  // material's usable area, else the bed usable area a
  // split was bounded by, else shelf's own required
  // extents (nesting must fit inside shelf's envelope to
  // win an unbounded job). Part polygons come from the
  // profile layers' outline_segs (local frame, largest
  // loop); a part with no usable outline nests by its bbox
  // rect and is named in the record.
  const nestingDefaulted = config.true_shape_nesting === undefined;
  // The chosen candidate's priced plan, pending the final
  // layout fingerprint check at the end of layout()
  // (v428nestpricecost — see pricedPlanStash).
  let pendingPricedPlan: {
    fingerprint: string;
    toolPlan: ReturnType<typeof planJobLayers>;
  } | null = null;
  let pricedCandidates: {
    shelf: { fingerprint: string; toolPlan: ReturnType<typeof planJobLayers> };
    nested: { fingerprint: string; toolPlan: ReturnType<typeof planJobLayers> };
  } | null = null;
  if (
    config.true_shape_nesting !== false &&
    commonlineCand === null &&
    layoutMode === "side_by_side" &&
    placements !== null &&
    (!nestingDefaulted || job.parts.length >= 2)
  ) {
    const bboxFallback: string[] = [];
    const nestRects: NestRect[] = job.parts.map((p) => {
      const base = {
        name: p.name,
        w: p.footprint_mm[0],
        d: p.footprint_mm[1],
        tool_dia: profileDias[p.name] ?? null,
        // NEa x NEb composition: nesting honors the grain
        // constraint (0/180 only) instead of rotating a
        // constrained part cross-grain for yield.
        grain: grainByPart.get(p.name) ?? null,
      };
      const layer = job.layers.find(
        (L) => L.part === p.name && L.operation === "profile" &&
          Array.isArray(L.est.outline_segs) && L.est.outline_segs.length > 0,
      );
      if (layer === undefined) {
        bboxFallback.push(p.name);
        return base;
      }
      let bestPoly: [number, number][] | null = null;
      for (const loop of layer.est.outline_segs!) {
        const poly = outlineSegsToPolygon(loop);
        if (poly !== null &&
            (bestPoly === null || polygonArea(poly) > polygonArea(bestPoly))) {
          bestPoly = poly;
        }
      }
      if (bestPoly === null) {
        bboxFallback.push(p.name);
        return base;
      }
      const ox = p.raw_bbox_mm !== undefined ? p.raw_bbox_mm.x_min : p.stock.x_min;
      const oy = p.raw_bbox_mm !== undefined ? p.raw_bbox_mm.y_min : p.stock.y_min;
      const poly = bestPoly.map(
        ([x, y]) => [x - ox, y - oy] as [number, number],
      );
      const xs = poly.map(([x]) => x);
      const ys = poly.map(([, y]) => y);
      const tol = 0.5;
      if (
        Math.min(...xs) < -tol || Math.min(...ys) < -tol ||
        Math.max(...xs) > base.w + tol || Math.max(...ys) > base.d + tol
      ) {
        bboxFallback.push(p.name);
        return base;
      }
      return { ...base, polygon: poly };
    });
    const shelfSheets: PackPlacement[][] =
      sheetPackings !== null
        ? sheetPackings.map((s) => s.placements)
        : [placements];
    const shelfYield = layoutYield(shelfSheets, nestRects, profileDias, webMin);
    const reqArea = (sheets: PackPlacement[][]) =>
      sheets.reduce((sum, pl) => {
        const [w, d] = requiredUsableExtents(pl, profileDias, webMin);
        return sum + w * d;
      }, 0);
    const shelfReqArea = reqArea(shelfSheets);
    const bound: [number, number] =
      usable ?? sheetUsable ?? requiredUsableExtents(placements, profileDias, webMin);
    let nestedSheets: NestPlacement[][] | null = null;
    let nestError: string | null = null;
    const forcedSheets = opts.nestingForcedSheets ?? null;
    if (forcedSheets !== null) {
      // Counterfactual run (v428nestmotion): adopt the
      // candidate sheets exactly as computed by the outer
      // adjudication — no re-pack, no re-adjudication.
      nestedSheets = forcedSheets;
    } else {
      try {
        nestedSheets = [packNested(nestRects, gap, bound[0], bound[1], webMin)];
      } catch (e) {
        if (!(e instanceof PackError)) throw e;
        nestError = e.message;
        if (usable !== null || sheetUsable !== null) {
          try {
            nestedSheets = packNestedSheets(
              nestRects, gap, bound[0], bound[1], webMin,
            ).map((s) => s.placements);
            nestError = null;
          } catch (e2) {
            if (!(e2 instanceof PackError)) throw e2;
            nestError = e2.message;
          }
        }
      }
    }
    const nestedYield =
      nestedSheets !== null
        ? layoutYield(nestedSheets, nestRects, profileDias, webMin)
        : null;
    const nestedReqArea = nestedSheets !== null ? reqArea(nestedSheets) : null;
    // Motion pricing (v428nestmotion): counterfactual Plan A
    // for both candidates — clone the pre-layout job, lay it
    // out shelf (explicit false) and forced-nested, re-plan
    // each with planJobLayers (the core plan() uses, same
    // settings/thickness/plan id), so the seconds recorded
    // are the totals the flown job carries. Any failure
    // (no layers, no plan, hostile record) names
    // motion_unavailable and adjudication falls back to the
    // NEc area criterion — never an invented motion number,
    // and a counterfactual failure never fails the layout.
    let motion: NestingMotion | null = null;
    let motionUnavailable: string | null = null;
    let verdict: ReturnType<typeof adjudicateNesting> | null = null;
    if (nestedSheets !== null && nestedYield !== null && nestedReqArea !== null) {
      if (opts.nestingCounterfactual === true) {
        motionUnavailable = "counterfactual layout run";
      } else if (job.layers.length === 0) {
        motionUnavailable = "no layers to price";
      } else {
        const priceCandidate = (
          forced: NestPlacement[][] | null,
        ): {
          seconds: number;
          toolPlan: ReturnType<typeof planJobLayers>;
          fingerprint: string;
        } | null => {
          const clone = structuredClone(job);
          const laid = layout(
            {
              ...ctx,
              config: {
                ...config,
                true_shape_nesting: forced !== null,
              },
            },
            clone,
            {
              ...opts,
              nestingCounterfactual: true,
              nestingForcedSheets: forced,
              // Share this layout's pre-plan: the clone's
              // layers/settings/plan id are identical, so
              // the CF pre-plan would recompute these dias
              // (v428nestpricecost).
              nestingSharedProfileDias: {
                dias: profileDias,
                source: profileToolSource,
              },
            },
          );
          const toolPlan = planJobLayers(
            laid.layers,
            laid.parts,
            laid.layout,
            laid.material !== null ? laid.material.thickness : null,
            settings,
            planId,
          );
          if (toolPlan.plans.length === 0) return null;
          const chosenPlan = choosePlan(toolPlan.plans, planId);
          return chosenPlan === null
            ? null
            : {
                seconds:
                  chosenPlan.cutting_seconds + chosenPlan.change_seconds,
                toolPlan,
                fingerprint: planInputFingerprint(laid, settings, planId),
              };
        };
        try {
          const shelfPriced = priceCandidate(null);
          const nestedPriced =
            shelfPriced === null ? null : priceCandidate(nestedSheets);
          const shelfSeconds = shelfPriced?.seconds ?? null;
          const nestedSeconds = nestedPriced?.seconds ?? null;
          if (shelfPriced !== null && nestedPriced !== null) {
            // Both candidates priced: whichever the verdict
            // chooses, its plan is already computed — stash
            // it for plan() under fingerprint equality
            // (v428nestpricecost), resolved against
            // chooseNested below.
            pricedCandidates = { shelf: shelfPriced, nested: nestedPriced };
          }
          if (shelfSeconds === null || nestedSeconds === null) {
            motionUnavailable = "no Plan A for a candidate layout";
          } else {
            verdict = adjudicateNesting({
              shelfSheets: shelfYield.sheets,
              nestedSheets: nestedYield.sheets,
              shelfAreaMm2: shelfReqArea,
              nestedAreaMm2: nestedReqArea,
              shelfPlanASeconds: shelfSeconds,
              nestedPlanASeconds: nestedSeconds,
            });
            motion = {
              shelf_plan_a_seconds: pyRound(shelfSeconds, 1),
              nested_plan_a_seconds: pyRound(nestedSeconds, 1),
              delta_seconds: pyRound(nestedSeconds - shelfSeconds, 1),
              delta_pct: pyRound(verdict.motionDeltaPct ?? 0, 2),
              area_delta_pct: pyRound(verdict.areaDeltaPct, 2),
              combined_ratio: pyRound(verdict.combinedRatio ?? 1, 4),
              criterion:
                "fewer sheets dominates; same sheets nested iff " +
                "(nested area / shelf area) * (nested Plan A / shelf Plan A) < 1 " +
                "(equal log weighting); more sheets never wins on motion alone",
              method:
                "counterfactual Plan A re-plan of both candidate layouts " +
                "(clone + forced shelf/nested layout + planJobLayers)",
            };
          }
        } catch (e) {
          motionUnavailable =
            `counterfactual pricing failed (${e instanceof Error ? e.message : String(e)})`;
          motion = null;
          verdict = null;
          pricedCandidates = null;
        }
      }
      if (verdict === null) {
        verdict = adjudicateNesting({
          shelfSheets: shelfYield.sheets,
          nestedSheets: nestedYield.sheets,
          shelfAreaMm2: shelfReqArea,
          nestedAreaMm2: nestedReqArea,
          shelfPlanASeconds: null,
          nestedPlanASeconds: null,
        });
      }
    }
    const chooseNested =
      forcedSheets !== null
        ? nestedSheets !== null
        : verdict !== null && verdict.chooseNested;
    if (pricedCandidates !== null && opts.nestingCounterfactual !== true) {
      pendingPricedPlan = chooseNested
        ? pricedCandidates.nested
        : pricedCandidates.shelf;
    }
    const pct = (v: number) =>
      `${v >= 0 ? "+" : ""}${pyFormatFixed(v, 2)}%`;
    const reason = chooseNested
      ? nestedYield!.sheets < shelfYield.sheets
        ? `nesting fits ${nestedYield!.sheets} sheet(s) where shelf needs ${shelfYield.sheets}` +
          (motion !== null && motion.delta_seconds > 0
            ? `; forgone motion ${pct(motion.delta_pct)} Plan A named, sheet win dominates`
            : "")
        : motion !== null
          ? `nesting wins combined area x Plan A motion (area ${pct(motion.area_delta_pct)}, ` +
            `Plan A motion ${pct(motion.delta_pct)}, combined ratio ` +
            `${pyFormatFixed(motion.combined_ratio, 3)} < 1) on the same sheet count` +
            (motion.area_delta_pct > 0
              ? `; forgone sheet area ${pct(motion.area_delta_pct)} named`
              : motion.delta_seconds > 0
                ? `; forgone motion +${pyFormatFixed(motion.delta_seconds, 1)}s Plan A named`
                : "")
          : `nesting required area ${pyFormatFixed(nestedReqArea!, 0)} mm2 beats shelf ${pyFormatFixed(shelfReqArea, 0)} mm2 on the same sheet count (Plan A motion unpriceable: ${motionUnavailable}; area criterion only)`
      : nestedSheets === null
        ? `nesting infeasible (${nestError}); shelf stands`
        : motion !== null
          ? `nesting does not beat shelf on combined area x Plan A motion ` +
            `(sheets ${nestedYield!.sheets} vs ${shelfYield.sheets}, area ${pct(motion.area_delta_pct)}, ` +
            `Plan A motion ${pct(motion.delta_pct)}, combined ratio ` +
            `${pyFormatFixed(motion.combined_ratio, 3)}); shelf stands` +
            (motion.area_delta_pct < 0
              ? `; forgone sheet area ${pct(motion.area_delta_pct)} named`
              : motion.delta_pct < 0
                ? `; forgone motion ${pct(motion.delta_pct)} Plan A named`
                : "")
          : `nesting does not beat shelf (sheets ${nestedYield!.sheets} vs ${shelfYield.sheets}, required area ${pyFormatFixed(nestedReqArea!, 0)} vs ${pyFormatFixed(shelfReqArea, 0)} mm2; Plan A motion unpriceable: ${motionUnavailable}; area criterion only); shelf stands`;
    if (nestingDefaulted && !chooseNested) {
      // Default no-win: the shelf layout stands exactly as
      // explicit false wrote it — no record, no flag, so
      // the job stays byte-identical (NEc). An explicit
      // opt-in still carries the shelf-stands record below.
      delete job.nesting;
    } else {
      job.nesting = {
        chosen: chooseNested ? "true_shape" : "shelf",
        rotations_deg: [...NEST_ROTATIONS],
        shelf: shelfYield,
        nested: nestedYield,
        reason,
        motion,
        ...(motion === null && motionUnavailable !== null
          ? { motion_unavailable: motionUnavailable }
          : {}),
        ...(bboxFallback.length > 0 ? { bbox_fallback_parts: bboxFallback } : {}),
        ...(nestingDefaulted ? { defaulted: true as const } : {}),
      };
    }
    if (chooseNested && nestedSheets !== null) {
      const byName = new Map<string, NestPlacement>();
      for (const sheet of nestedSheets) {
        for (const pl of sheet) byName.set(pl.name, pl);
      }
      placements = nestRects.map((r) => byName.get(r.name)!);
      if (nestedSheets.length > 1) {
        sheetPackings = nestedSheets.map((pl, index) => ({
          index,
          placements: pl,
        }));
        sheetUsable = bound;
      } else {
        sheetPackings = null;
        if (usable === null) sheetUsable = null;
      }
      job.nesting!.polygons = Object.fromEntries(
        [...byName.values()].map((pl) => [pl.name, pl.polygon]),
      );
      // NEa x NEb: the grain record was computed on the
      // shelf layout nesting just replaced — recompute it
      // on the final nested sheets so the reported yield
      // cost is the layout actually emitted (rotations were
      // held 0/180 for constrained parts above).
      if (grainByPart.size > 0) {
        job.grain_constraint = grainConstraintRecord(
          grainByPart,
          nestedSheets,
          grainUnconstrainedSheets,
          profileDias,
          webMin,
        );
        job.flags = job.flags.filter((f) => !f.startsWith("GRAIN CONSTRAINT"));
        job.flags.push(grainConstraintFlag(job.grain_constraint));
      }
    }
    if (job.nesting !== undefined) {
      job.flags.push(nestingLine(job.nesting));
    }
  } else if (layoutMode === "side_by_side") {
    // A re-layout with nesting off (explicit false, or a
    // single-part default) drops a stale record.
    delete job.nesting;
  }

  // Suggested size when none was given (BRA-16): required
  // usable extents (parts + kerf) + clamp margin, rounded up
  // to the next 10 mm. The thickness input is the RAW part
  // height (orient()'s raw bbox): the classifier rounds the
  // stock to 3 dp, which loses the ~1e-7 OCCT noise that
  // decides the ceil — machined's raw height is 14.0000001,
  // so the sheet is 15 mm, not 14 (runMultiPart passes the
  // raw bbox height to suggestMaterial the same way).
  let suggestedMaterial: MaterialSpec | null = null;
  if (material === null && placements !== null) {
    const [reqW, reqD] = requiredUsableExtents(placements, profileDias, webMin);
    const maxH = Math.max(
      0,
      ...job.parts.map((p) =>
        p.raw_bbox_mm !== undefined ? p.raw_bbox_mm.z_max - p.raw_bbox_mm.z_min : p.height_mm,
      ),
    );
    suggestedMaterial = suggestMaterial(reqW, reqD, maxH, margin);
  }

  // F1 slice (a): the sheet record. Per-sheet material is the
  // given material, or that sheet's own suggestion (its parts'
  // required extents + margin, its tallest part). The
  // top-level suggestion becomes the largest per-sheet
  // suggestion — the sheet size to buy, one per sheet — so it
  // fits the bed the split was bounded by.
  let sheetLayouts: SheetLayout[] | null = null;
  if (sheetPackings !== null) {
    const heightOf = new Map(
      job.parts.map((p) => [
        p.name,
        p.raw_bbox_mm !== undefined ? p.raw_bbox_mm.z_max - p.raw_bbox_mm.z_min : p.height_mm,
      ]),
    );
    sheetLayouts = sheetPackings.map((s) => {
      let sheetMaterial: MaterialSpec;
      if (material !== null) {
        sheetMaterial = { x: material.x, y: material.y, thickness: material.thickness };
      } else {
        const [reqW, reqD] = requiredUsableExtents(s.placements, profileDias, webMin);
        const maxH = Math.max(0, ...s.placements.map((pl) => heightOf.get(pl.name) ?? 0));
        sheetMaterial = suggestMaterial(reqW, reqD, maxH, margin);
      }
      return {
        index: s.index,
        parts: s.placements.map((pl) => pl.name),
        material: sheetMaterial,
      };
    });
    if (material === null) {
      suggestedMaterial = {
        x: Math.max(...sheetLayouts.map((s) => s.material.x)),
        y: Math.max(...sheetLayouts.map((s) => s.material.y)),
        thickness: Math.max(...sheetLayouts.map((s) => s.material.thickness)),
      };
    }
    job.flags.push(
      `MULTI-SHEET: job split across ${sheetLayouts.length} sheets ` +
        `(${sheetLayouts.map((s) => `sheet ${s.index + 1}: ${s.parts.join(", ")}`).join("; ")}) — ` +
        `each sheet has its own layout in job.sheets / layout[].sheet; ` +
        `guides clamp each sheet separately and G-code posts one file per sheet (F1 slice b), ` +
        `do not cut this as one sheet`,
    );
  }

  // F3 thickness options (DroneAll): parts spanning two or
  // more thicknesses with no material given were forced into
  // the one suggested board, thinner parts silently faced
  // down. Present BOTH priced options (one board + facing vs
  // per-thickness boards) on the job + a loud flag, choice
  // null — no silent default (picking one is Brandon's call).
  // The as-laid-out layout stays the one-board option, labeled
  // as such. Explicit material = stock already chosen;
  // multi-sheet = per-sheet stock already assigned; both stay
  // byte-identical (no record, no flag).
  if (material === null && placements !== null && sheetPackings === null && suggestedMaterial !== null) {
    const bed = ctx.machine?.bed;
    const bedUsable: [number, number] | null =
      bed !== undefined &&
      Number.isFinite(bed.width_mm) &&
      bed.width_mm > 2 * margin &&
      Number.isFinite(bed.depth_mm) &&
      bed.depth_mm > 2 * margin
        ? [bed.width_mm - 2 * margin, bed.depth_mm - 2 * margin]
        : null;
    const opts = thicknessOptions(
      job.parts.map((p) => ({
        name: p.name,
        w: p.footprint_mm[0],
        d: p.footprint_mm[1],
        height:
          p.raw_bbox_mm !== undefined ? p.raw_bbox_mm.z_max - p.raw_bbox_mm.z_min : p.height_mm,
        tool_dia: profileDias[p.name] ?? null,
        grain: grainByPart.get(p.name) ?? null,
      })),
      suggestedMaterial,
      gap,
      margin,
      webMin,
      bedUsable,
    );
    if (opts !== null) {
      job.thickness_options = opts;
      const [one, per] = opts.options as [typeof opts.options[0], typeof opts.options[0]];
      job.flags.push(
        `THICKNESS OPTIONS: parts span ${opts.part_thicknesses_mm.map((t) => pyFormatFixed(t, 1)).join(" / ")} mm — ` +
          `one board + facing (${one.board_count} board, ${one.setups} setup, ` +
          `${pyFormatFixed(one.stock_volume_mm3 / 1e6, 3)} L stock, facing ${one.facing_parts.join(", ")}) vs ` +
          `per-thickness boards (${per.board_count} boards, ${per.setups} setups, ` +
          `${pyFormatFixed(per.stock_volume_mm3 / 1e6, 3)} L stock, no facing); ` +
          `no default chosen — the layout as written is the one-board option, ` +
          `pick before buying stock (job.thickness_options, report.md)`,
      );
    }
  }

  // Registration pins (BRA-16 interface for BRA-13):
  // two-sided jobs only; positions are a reservation recorded
  // in the job, not a cut feature yet.
  let regPins: ReturnType<typeof pinPositions>["pins"] = [];
  let pinNote: string | null = null;
  if (twoSided) {
    if (sheetPackings !== null) {
      pinNote = "multi-sheet job: pin positions are per-sheet (F1 slice b)";
    } else if (placements !== null) {
      const res = pinPositions(
        material,
        margin,
        placements,
        pinDia,
        DEFAULT_PIN_KEEP_OUT_MM,
        profileDias,
        pinClearance,
      );
      regPins = res.pins;
      pinNote = res.error;
    } else {
      pinNote = "scene layout: pin positions not computed (BRA-13)";
    }
  }
  if (pinNote !== null) {
    job.flags.push(`REGISTRATION PINS: ${pinNote}`);
  }

  // ---- write the layout into the job: placements, per-part
  // sheet positions, and the spacing record (check: null —
  // the re-check against the chosen plan is plan()'s job).
  if (placements !== null) {
    const sheetOf = new Map<string, number>();
    if (sheetPackings !== null) {
      for (const s of sheetPackings) for (const pl of s.placements) sheetOf.set(pl.name, s.index);
    }
    job.layout = job.parts.map((p, idx) => {
      const pl = placements![idx]!;
      const entry: LayoutPlacement = {
        name: p.name,
        x_mm: pyRound(margin + pl.x, 3),
        y_mm: pyRound(margin + pl.y, 3),
        w_mm: pl.w,
        d_mm: pl.d,
        rotate_z_deg: pl.rotate_z,
        profile_tool_dia_mm: profileDias[p.name] ?? null,
      };
      // F1 slice (a): the sheet index rides only on a
      // multi-sheet job (single-sheet layout byte-identical).
      if (sheetPackings !== null) entry.sheet = sheetOf.get(p.name)!;
      // Grain constraint rides only on constrained parts.
      const grain = grainByPart.get(p.name);
      if (grain !== undefined) entry.grain = grain;
      return entry;
    });
    // The per-part sheet translation, from the RAW local
    // bbox (orient()): the classifier rounds the stock to
    // 3 dp, which loses the ~1e-7 OCCT noise — runMultiPart's
    // final classify measures the moved solid, so its
    // sheet-frame geometry carries the raw values (the real
    // container's profile centre is 44.3500001, not 44.35;
    // that 1e-7 flips the generator's profile entry point).
    // Every translated field is re-rounded to the precision
    // the final classify would write it at: holes and drill
    // centres are the classifier's 2 dp group keys, bboxes
    // 3 dp — translating a rounded value without re-rounding
    // leaves a 3rd decimal the reference never has (kookabus
    // holes 50.025, not 50.02).
    const partDxDy = new Map<
      string,
      { dx: number; dy: number; T: PlacementTransform | null }
    >();
    for (let i = 0; i < job.parts.length; i++) {
      const p = job.parts[i]!;
      const pl = placements[i]!;
      // Translate the part stock into sheet frame (the
      // placed stock runMultiPart's final classify records).
      const raw = p.raw_bbox_mm;
      const dx = margin + pl.x - (raw !== undefined ? raw.x_min : p.stock.x_min);
      const dy = margin + pl.y - (raw !== undefined ? raw.y_min : p.stock.y_min);
      // Pack rotation (v428pack90fix): a quadrant-rotated
      // placement rotates every absolute-XY record about
      // the part frame — the same rigid motion the
      // manifest conversion applies to the solid
      // (rotateAboutCentre CCW, then the rotated bbox min
      // to the placement origin). Frame = raw local bbox
      // (stock when raw is absent, the dx/dy convention).
      // Rotation 0 keeps the translation path below
      // byte-identical (T null, pt/dir degenerate to it).
      const rot = ((pl.rotate_z % 360) + 360) % 360;
      if (rot !== 0 && rot !== 90 && rot !== 180 && rot !== 270) {
        throw new CamwiseError(
          "fit_error",
          `pack rotation ${pl.rotate_z} deg for ${p.name} is not a quadrant ` +
            `(0/90/180/270) — layout geometry cannot rotate by it`,
          1,
        );
      }
      const fx0 = raw !== undefined ? raw.x_min : p.stock.x_min;
      const fy0 = raw !== undefined ? raw.y_min : p.stock.y_min;
      const fw = (raw !== undefined ? raw.x_max : p.stock.x_max) - fx0;
      const fd = (raw !== undefined ? raw.y_max : p.stock.y_max) - fy0;
      const px = margin + pl.x;
      const py = margin + pl.y;
      const T: PlacementTransform | null = rot === 0 ? null : {
        rot,
        point: (x, y) => {
          const u = x - fx0;
          const v = y - fy0;
          switch (rot) {
            case 90: return [px + (fd - v), py + u];
            case 180: return [px + (fw - u), py + (fd - v)];
            default: return [px + v, py + (fw - u)];
          }
        },
        direction: (x, y) => {
          const z = (v: number) => (v === 0 ? 0 : v);
          switch (rot) {
            case 90: return [z(-y), z(x)];
            case 180: return [z(-x), z(-y)];
            default: return [z(y), z(-x)];
          }
        },
        bbox: (b) => {
          const c1 = T!.point(b[0], b[1]);
          const c2 = T!.point(b[2], b[3]);
          return [
            Math.min(c1[0], c2[0]), Math.min(c1[1], c2[1]),
            Math.max(c1[0], c2[0]), Math.max(c1[1], c2[1]),
          ];
        },
        angleDeg: (a) => a + rot,
      };
      const pt = (x: number, y: number): [number, number] =>
        T !== null ? T.point(x, y) : [x + dx, y + dy];
      partDxDy.set(p.name, { dx, dy, T });
      if (T !== null && (rot === 90 || rot === 270)) {
        p.footprint_mm = [p.footprint_mm[1], p.footprint_mm[0]];
      }
      const stockBox = T !== null
        ? T.bbox([p.stock.x_min, p.stock.y_min, p.stock.x_max, p.stock.y_max])
        : null;
      p.stock = {
        x_min: pyRound(stockBox !== null ? stockBox[0] : p.stock.x_min + dx, 3),
        y_min: pyRound(stockBox !== null ? stockBox[1] : p.stock.y_min + dy, 3),
        x_max: pyRound(stockBox !== null ? stockBox[2] : p.stock.x_max + dx, 3),
        y_max: pyRound(stockBox !== null ? stockBox[3] : p.stock.y_max + dy, 3),
        z_min: p.stock.z_min,
        z_max: p.stock.z_max,
        thickness: p.stock.thickness,
      };
      // The holes, the drill centres, and the pocket bboxes
      // are absolute XY too: they move with the part, or the
      // generator drills at the part's local coordinates (the
      // machined job's motion came out 239.8 s, not 237.1 s,
      // until this landed). The per-part artifacts stay
      // local-frame — they describe the part STEPs, which
      // orient() wrote unplaced; only the Job is sheet-frame.
      for (const h of p.holes) {
        const [hx, hy] = pt(h.cx, h.cy);
        h.cx = pyRound(hx, 2);
        h.cy = pyRound(hy, 2);
      }
      // The bottom census is absolute XY too (v428flipreg):
      // F2a left footprint/centre in the part-local frame
      // while stock/holes/flags moved to sheet frame, so a
      // flip transform on the stored census mirrored the
      // wrong coordinates. Translate at the classifier's
      // 3 dp record precision, like the stock bbox.
      if (p.bottom_features !== undefined) {
        for (const f of p.bottom_features) {
          const fb = T !== null
            ? T.bbox(f.footprint_mm)
            : [
                f.footprint_mm[0] + dx, f.footprint_mm[1] + dy,
                f.footprint_mm[2] + dx, f.footprint_mm[3] + dy,
              ];
          f.footprint_mm = [
            pyRound(fb[0]!, 3), pyRound(fb[1]!, 3),
            pyRound(fb[2]!, 3), pyRound(fb[3]!, 3),
          ];
          if (f.centre_mm !== undefined) {
            const [cx, cy] = pt(f.centre_mm[0], f.centre_mm[1]);
            f.centre_mm = [pyRound(cx, 3), pyRound(cy, 3)];
          }
          if (f.peckdrill !== undefined) {
            // Measured peck record centres (v428peckdrill)
            // move with the census centre.
            f.peckdrill = {
              ...f.peckdrill,
              centres_mm: f.peckdrill.centres_mm.map(([x, y]) => {
                const [mx, my] = pt(x, y);
                return [pyRound(mx, 3), pyRound(my, 3)] as [number, number];
              }),
            };
          }
          if (f.spotdrill !== undefined) {
            // Spot drill record centres (v428spotdrill)
            // move with the census centre.
            f.spotdrill = {
              ...f.spotdrill,
              centres_mm: f.spotdrill.centres_mm.map(([x, y]) => {
                const [mx, my] = pt(x, y);
                return [pyRound(mx, 3), pyRound(my, 3)] as [number, number];
              }),
            };
          }
          if (f.reamerfinish !== undefined) {
            // Reamer finish record centres
            // (v428reamerfinish) move with the census.
            f.reamerfinish = {
              ...f.reamerfinish,
              centres_mm: f.reamerfinish.centres_mm.map(([x, y]) => {
                const [mx, my] = pt(x, y);
                return [pyRound(mx, 3), pyRound(my, 3)] as [number, number];
              }),
            };
          }
          if (f.rigidtapping !== undefined) {
            // Rigid tapping record centres
            // (v428rigidtapping) move with the census.
            f.rigidtapping = {
              ...f.rigidtapping,
              centres_mm: f.rigidtapping.centres_mm.map(([x, y]) => {
                const [mx, my] = pt(x, y);
                return [pyRound(mx, 3), pyRound(my, 3)] as [number, number];
              }),
            };
          }
          if (f.helicalbore !== undefined) {
            // Helical bore record centres
            // (v428helicalbore) move with the census.
            f.helicalbore = {
              ...f.helicalbore,
              centres_mm: f.helicalbore.centres_mm.map(([x, y]) => {
                const [mx, my] = pt(x, y);
                return [pyRound(mx, 3), pyRound(my, 3)] as [number, number];
              }),
            };
          }
          if (f.trochoidalslot !== undefined) {
            // Trochoidal slot rects (v428trochoidalslot)
            // move with the census footprint.
            f.trochoidalslot = {
              ...f.trochoidalslot,
              slots_mm: f.trochoidalslot.slots_mm.map(([x0, y0, x1, y1]) => {
                const [ax, ay] = pt(x0, y0);
                const [bx, by] = pt(x1, y1);
                return [
                  pyRound(Math.min(ax, bx), 3), pyRound(Math.min(ay, by), 3),
                  pyRound(Math.max(ax, bx), 3), pyRound(Math.max(ay, by), 3),
                ] as [number, number, number, number];
              }),
            };
          }
          if (f.rampentry !== undefined) {
            // Ramp entry pocket rects (v428rampentry)
            // move with the census footprint.
            f.rampentry = {
              ...f.rampentry,
              pockets_mm: f.rampentry.pockets_mm.map(([x0, y0, x1, y1]) => {
                const [ax, ay] = pt(x0, y0);
                const [bx, by] = pt(x1, y1);
                return [
                  pyRound(Math.min(ax, bx), 3), pyRound(Math.min(ay, by), 3),
                  pyRound(Math.max(ax, bx), 3), pyRound(Math.max(ay, by), 3),
                ] as [number, number, number, number];
              }),
            };
          }
          if (f.plungeroughing !== undefined) {
            // Plunge roughing pocket rects
            // (v428plungeroughing) move with the census
            // footprint.
            f.plungeroughing = {
              ...f.plungeroughing,
              pockets_mm: f.plungeroughing.pockets_mm.map(([x0, y0, x1, y1]) => {
                const [ax, ay] = pt(x0, y0);
                const [bx, by] = pt(x1, y1);
                return [
                  pyRound(Math.min(ax, bx), 3), pyRound(Math.min(ay, by), 3),
                  pyRound(Math.max(ax, bx), 3), pyRound(Math.max(ay, by), 3),
                ] as [number, number, number, number];
              }),
            };
          }
          if (f.spiralfinish !== undefined) {
            // Spiral finish disc centres (v428spiralfinish)
            // move with the census footprint.
            f.spiralfinish = {
              ...f.spiralfinish,
              centres_mm: f.spiralfinish.centres_mm.map(([x, y]) => {
                const [mx, my] = pt(x, y);
                return [pyRound(mx, 3), pyRound(my, 3)] as [number, number];
              }),
            };
          }
          if (f.flatlandfinish !== undefined) {
            // Flatland finish flat rects
            // (v428flatlandfinish) move with the
            // census footprint.
            f.flatlandfinish = {
              ...f.flatlandfinish,
              flats_mm: f.flatlandfinish.flats_mm.map(([x0, y0, x1, y1]) => {
                const [ax, ay] = pt(x0, y0);
                const [bx, by] = pt(x1, y1);
                return [
                  pyRound(Math.min(ax, bx), 3), pyRound(Math.min(ay, by), 3),
                  pyRound(Math.max(ax, bx), 3), pyRound(Math.max(ay, by), 3),
                ] as [number, number, number, number];
              }),
            };
          }
          if (f.outline_mm !== undefined) {
            const move = (poly: [number, number][]): [number, number][] =>
              poly.map(([x, y]) => {
                const [mx, my] = pt(x, y);
                return [pyRound(mx, 3), pyRound(my, 3)] as [number, number];
              });
            f.outline_mm = {
              outer: move(f.outline_mm.outer),
              inners: f.outline_mm.inners.map(move),
            };
          }
        }
      }
      for (const L of job.layers) {
        if (L.part !== p.name) continue;
        const localBbox = L.est.bbox_mm;
        if (L.centres !== undefined) {
          L.centres = L.centres.map(([x, y]) => {
            const [cx, cy] = pt(x, y);
            return [pyRound(cx, 2), pyRound(cy, 2)] as [number, number];
          });
        }
        // The chamfer record's absolute XY (ring centre,
        // partial span endpoints) moves with the part
        // (v428bottompartialchamfer; the top partial span
        // carried the same latent seam): the generator
        // validates span endpoints against the sheet-frame
        // contour and the sim design surface keys on the
        // span, so an untranslated record refuses / probes
        // the wrong place on any placed part. The span
        // normal is a direction (rotates, never
        // translates); arc endpoint angles rotate by the
        // pack rotation. Finite-pair only, like start_mm:
        // a hostile stored record stands verbatim for the
        // generator/sim to refuse by name. Re-rounded to
        // the classifier's record precision (centre /
        // endpoints / angles 3 dp, normal 6 dp), so a
        // zero placement is byte-identical.
        if (L.est.chamfer_edge !== undefined) {
          const ch = L.est.chamfer_edge as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          const next: Record<string, unknown> = { ...ch };
          if (finitePair(ch.centre_mm)) {
            const [cx, cy] = pt(ch.centre_mm[0], ch.centre_mm[1]);
            next.centre_mm = [pyRound(cx, 3) + 0, pyRound(cy, 3) + 0];
          }
          const partial = ch.partial as Record<string, unknown> | undefined;
          if (partial && typeof partial === "object") {
            const np: Record<string, unknown> = { ...partial };
            if (
              Array.isArray(partial.endpoints_mm) &&
              partial.endpoints_mm.length === 2 &&
              partial.endpoints_mm.every(finitePair)
            ) {
              np.endpoints_mm = (partial.endpoints_mm as [number, number][]).map(
                ([x, y]) => {
                  const [mx, my] = pt(x, y);
                  return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
                },
              );
            }
            if (finitePair(partial.normal_mm) && T !== null) {
              const [nx, ny] = T.direction(partial.normal_mm[0], partial.normal_mm[1]);
              np.normal_mm = [pyRound(nx, 6) + 0, pyRound(ny, 6) + 0];
            }
            if (rot !== 0) {
              for (const key of ["start_angle_deg", "end_angle_deg"] as const) {
                const v = partial[key];
                if (typeof v === "number" && Number.isFinite(v)) {
                  np[key] = pyRound(((v + rot) % 360 + 360) % 360, 3) + 0;
                }
              }
            }
            next.partial = np;
          }
          L.est = { ...L.est, chamfer_edge: next as never };
        }
        // The partial roundover span's absolute XY
        // (endpoints, arc centre) moves with the part
        // (v428partialinternalroundover), like the
        // chamfer partial above: generator/sim validate
        // the span against the sheet-frame opening.
        if (L.est.roundover?.partial !== undefined) {
          const ro = L.est.roundover as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          const partial = ro.partial as Record<string, unknown>;
          if (partial && typeof partial === "object") {
            const np: Record<string, unknown> = { ...partial };
            if (
              Array.isArray(partial.endpoints_mm) &&
              partial.endpoints_mm.length === 2 &&
              partial.endpoints_mm.every(finitePair)
            ) {
              np.endpoints_mm = (partial.endpoints_mm as [number, number][]).map(
                ([x, y]) => {
                  const [mx, my] = pt(x, y);
                  return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
                },
              );
            }
            if (finitePair(partial.centre_mm)) {
              const [cx, cy] = pt(partial.centre_mm[0], partial.centre_mm[1]);
              np.centre_mm = [pyRound(cx, 3) + 0, pyRound(cy, 3) + 0];
            }
            if (finitePair(partial.normal_mm) && T !== null) {
              const [nx, ny] = T.direction(partial.normal_mm[0], partial.normal_mm[1]);
              np.normal_mm = [pyRound(nx, 6) + 0, pyRound(ny, 6) + 0];
            }
            if (rot !== 0) {
              for (const key of ["start_angle_deg", "end_angle_deg"] as const) {
                const v = partial[key];
                if (typeof v === "number" && Number.isFinite(v)) {
                  np[key] = pyRound(((v + rot) % 360 + 360) % 360, 3) + 0;
                }
              }
            }
            L.est = {
              ...L.est,
              roundover: { ...ro, partial: np } as never,
            };
          }
        }
        // The dogbone census absolute XY (corner, neighbour
        // segments/circles) moves with the part
        // (v428dogbonerelief), like the partial spans
        // above: planner/generator/sim validate the relief
        // disc against the sheet-frame contour, so an
        // untranslated census refuses / cuts the wrong
        // place on any placed part. Wall directions rotate,
        // never translate. Finite records only; a hostile
        // stored census stands verbatim for the
        // planner/generator/sim to refuse by name.
        if (L.est.dogbone !== undefined) {
          const db = L.est.dogbone as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          if (Array.isArray(db.corners) && Array.isArray(db.excluded)) {
            const moveCorner = (c: Record<string, unknown>) => {
              const next: Record<string, unknown> = { ...c };
              if (finitePair(c.corner_mm)) {
                const [mx, my] = pt(c.corner_mm[0], c.corner_mm[1]);
                next.corner_mm = [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
              }
              if (Array.isArray(c.wall_dirs_mm) && T !== null) {
                next.wall_dirs_mm = (c.wall_dirs_mm as unknown[]).map((d) => {
                  if (!finitePair(d)) return d;
                  const [nx, ny] = T.direction(d[0], d[1]);
                  return [pyRound(nx, 6) + 0, pyRound(ny, 6) + 0];
                });
              }
              if (Array.isArray(c.neighbours_mm)) {
                next.neighbours_mm = (c.neighbours_mm as unknown[]).map((sg) => {
                  if (!Array.isArray(sg) || sg.length !== 4 ||
                      !sg.every((v) => Number.isFinite(v))) return sg;
                  const [ax, ay] = pt(sg[0] as number, sg[1] as number);
                  const [bx, by] = pt(sg[2] as number, sg[3] as number);
                  return [
                    pyRound(ax, 3) + 0, pyRound(ay, 3) + 0,
                    pyRound(bx, 3) + 0, pyRound(by, 3) + 0,
                  ];
                });
              }
              if (Array.isArray(c.neighbour_circles_mm)) {
                next.neighbour_circles_mm =
                  (c.neighbour_circles_mm as unknown[]).map((cc) => {
                    if (!Array.isArray(cc) || cc.length !== 3 ||
                        !cc.every((v) => Number.isFinite(v))) return cc;
                    const [mx, my] = pt(cc[0] as number, cc[1] as number);
                    return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0, cc[2]];
                  });
              }
              return next;
            };
            L.est = {
              ...L.est,
              dogbone: {
                corners: (db.corners as Record<string, unknown>[]).map(moveCorner),
                excluded: (db.excluded as Record<string, unknown>[]).map(moveCorner),
              } as never,
            };
          }
        }
        // The engraving stroke centrelines (absolute XY)
        // move with the part (v428engraving), like the
        // dogbone census above: generator/sim validate
        // the strokes against the sheet-frame centreline
        // contour. Finite records only; a hostile stored
        // record stands verbatim to refuse by name.
        if (L.est.engraving !== undefined) {
          const eng = L.est.engraving as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          if (Array.isArray(eng.strokes)) {
            L.est = {
              ...L.est,
              engraving: {
                ...eng,
                strokes: (eng.strokes as Record<string, unknown>[]).map((stroke) => {
                  if (!stroke || typeof stroke !== "object" ||
                      !Array.isArray(stroke.points_mm) ||
                      !stroke.points_mm.every(finitePair)) return stroke;
                  const moved: Record<string, unknown> = {
                    ...stroke,
                    points_mm: (stroke.points_mm as [number, number][]).map(
                      ([x, y]) => {
                        const [mx, my] = pt(x, y);
                        return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
                      },
                    ),
                  };
                  // Arc centreline (v428arcengraving): the
                  // centre moves with the part and the
                  // start/end angles rotate by the pack
                  // rotation (sweep/radius unchanged).
                  const arc = stroke.arc as
                    Record<string, unknown> | undefined;
                  if (arc && typeof arc === "object" &&
                      finitePair(arc.centre_mm) &&
                      Number.isFinite(arc.start_deg) &&
                      Number.isFinite(arc.end_deg)) {
                    const [mx, my] = pt(
                      arc.centre_mm[0], arc.centre_mm[1]);
                    const norm = (d: number) =>
                      pyRound(((d % 360) + 360) % 360, 3) + 0;
                    moved.arc = {
                      ...arc,
                      centre_mm: [pyRound(mx, 3) + 0, pyRound(my, 3) + 0],
                      start_deg: norm(
                        T !== null
                          ? T.angleDeg(arc.start_deg as number)
                          : (arc.start_deg as number)),
                      end_deg: norm(
                        T !== null
                          ? T.angleDeg(arc.end_deg as number)
                          : (arc.end_deg as number)),
                    };
                  }
                  return moved;
                }),
              } as never,
            };
          }
        }
        // The keyhole record's absolute XY (entry/end
        // centres) moves with the part (v428keyholeslot),
        // like the engraving strokes above: generator/sim
        // validate the centreline against the sheet-frame
        // capsule. Finite records only; a hostile stored
        // record stands verbatim to refuse by name.
        if (L.est.tslot !== undefined) {
          const ts = L.est.tslot as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          if (finitePair(ts.entry_centre_mm) && finitePair(ts.groove_end_mm)) {
            const movePt = ([x, y]: [number, number]): [number, number] => {
              const [mx, my] = pt(x, y);
              return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
            };
            L.est = {
              ...L.est,
              tslot: {
                ...ts,
                entry_centre_mm: movePt(ts.entry_centre_mm),
                groove_end_mm: movePt(ts.groove_end_mm),
              } as never,
            };
          }
        }
        if (L.est.dovetail !== undefined) {
          const dv = L.est.dovetail as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          if (finitePair(dv.entry_centre_mm) && finitePair(dv.groove_end_mm)) {
            const movePt = ([x, y]: [number, number]): [number, number] => {
              const [mx, my] = pt(x, y);
              return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
            };
            L.est = {
              ...L.est,
              dovetail: {
                ...dv,
                entry_centre_mm: movePt(dv.entry_centre_mm),
                groove_end_mm: movePt(dv.groove_end_mm),
              } as never,
            };
          }
        }
        if (L.est.fluting !== undefined) {
          const fl = L.est.fluting as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          if (finitePair(fl.start_centre_mm) && finitePair(fl.end_centre_mm)) {
            const movePt = ([x, y]: [number, number]): [number, number] => {
              const [mx, my] = pt(x, y);
              return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
            };
            L.est = {
              ...L.est,
              fluting: {
                ...fl,
                start_centre_mm: movePt(fl.start_centre_mm),
                end_centre_mm: movePt(fl.end_centre_mm),
              } as never,
            };
          }
        }
        if (L.est.foldvgroove !== undefined) {
          const fv = L.est.foldvgroove as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          if (finitePair(fv.start_mm) && finitePair(fv.end_mm)) {
            const movePt = ([x, y]: [number, number]): [number, number] => {
              const [mx, my] = pt(x, y);
              return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
            };
            L.est = {
              ...L.est,
              foldvgroove: {
                ...fv,
                start_mm: movePt(fv.start_mm),
                end_mm: movePt(fv.end_mm),
              } as never,
            };
          }
        }
        if (L.est.dado !== undefined) {
          const dd = L.est.dado as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          if (finitePair(dd.start_mm) && finitePair(dd.end_mm)) {
            const movePt = ([x, y]: [number, number]): [number, number] => {
              const [mx, my] = pt(x, y);
              return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
            };
            L.est = {
              ...L.est,
              dado: {
                ...dd,
                start_mm: movePt(dd.start_mm),
                end_mm: movePt(dd.end_mm),
              } as never,
            };
          }
        }
        if (L.est.mortise !== undefined) {
          const mt = L.est.mortise as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          if (finitePair(mt.start_mm) && finitePair(mt.end_mm)) {
            const movePt = ([x, y]: [number, number]): [number, number] => {
              const [mx, my] = pt(x, y);
              return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
            };
            L.est = {
              ...L.est,
              mortise: {
                ...mt,
                start_mm: movePt(mt.start_mm),
                end_mm: movePt(mt.end_mm),
              } as never,
            };
          }
        }
        if (L.est.tenon !== undefined) {
          const tn = L.est.tenon as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          if (finitePair(tn.shoulder_mm) && finitePair(tn.tip_mm)) {
            const movePt = ([x, y]: [number, number]): [number, number] => {
              const [mx, my] = pt(x, y);
              return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
            };
            L.est = {
              ...L.est,
              tenon: {
                ...tn,
                shoulder_mm: movePt(tn.shoulder_mm),
                tip_mm: movePt(tn.tip_mm),
              } as never,
            };
          }
        }
        if (L.est.biscuit !== undefined) {
          const bs = L.est.biscuit as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          if (finitePair(bs.start_mm) && finitePair(bs.end_mm)) {
            const movePt = ([x, y]: [number, number]): [number, number] => {
              const [mx, my] = pt(x, y);
              return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
            };
            L.est = {
              ...L.est,
              biscuit: {
                ...bs,
                start_mm: movePt(bs.start_mm),
                end_mm: movePt(bs.end_mm),
              } as never,
            };
          }
        }
        if (L.est.pocketscrew !== undefined) {
          const ps = L.est.pocketscrew as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          if (finitePair(ps.entry_mm) && finitePair(ps.seat_mm) &&
              finitePair(ps.exit_mm)) {
            const movePt = ([x, y]: [number, number]): [number, number] => {
              const [mx, my] = pt(x, y);
              return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
            };
            L.est = {
              ...L.est,
              pocketscrew: {
                ...ps,
                entry_mm: movePt(ps.entry_mm),
                seat_mm: movePt(ps.seat_mm),
                exit_mm: movePt(ps.exit_mm),
              } as never,
            };
          }
        }
        if (L.est.hingecup !== undefined) {
          const hc = L.est.hingecup as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          const pilots = hc.pilot_centres_mm;
          if (finitePair(hc.centre_mm) && Array.isArray(pilots) &&
              pilots.length === 2 && pilots.every(finitePair)) {
            const movePt = ([x, y]: [number, number]): [number, number] => {
              const [mx, my] = pt(x, y);
              return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
            };
            L.est = {
              ...L.est,
              hingecup: {
                ...hc,
                centre_mm: movePt(hc.centre_mm),
                pilot_centres_mm: pilots.map(movePt),
              } as never,
            };
          }
        }
        if (L.est.camlock !== undefined) {
          const hc = L.est.camlock as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          const bolt = hc.bolt_centre_mm;
          if (finitePair(hc.centre_mm) && finitePair(bolt)) {
            const movePt = ([x, y]: [number, number]): [number, number] => {
              const [mx, my] = pt(x, y);
              return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
            };
            L.est = {
              ...L.est,
              camlock: {
                ...hc,
                centre_mm: movePt(hc.centre_mm),
                bolt_centre_mm: movePt(bolt),
              } as never,
            };
          }
        }
        if (L.est.shelfpin !== undefined) {
          const sp = L.est.shelfpin as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          const centres = sp.centres_mm;
          if (Array.isArray(centres) && centres.length >= 4 &&
              centres.every(finitePair)) {
            const movePt = ([x, y]: [number, number]): [number, number] => {
              const [mx, my] = pt(x, y);
              return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
            };
            L.est = {
              ...L.est,
              shelfpin: {
                ...sp,
                centres_mm: centres.map(movePt),
              } as never,
            };
          }
        }
        if (L.est.ventslot !== undefined) {
          const vs = L.est.ventslot as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          const centres = vs.centres_mm;
          if (Array.isArray(centres) && centres.length >= 3 &&
              centres.every(finitePair)) {
            const movePt = ([x, y]: [number, number]): [number, number] => {
              const [mx, my] = pt(x, y);
              return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
            };
            const moved = centres.map(movePt);
            // A 90-degree layout rotation swaps the slot
            // long axis: derive it from the moved pitch
            // direction (centres spread along the pitch,
            // slots run perpendicular to it).
            const spreadX = Math.max(...moved.map(([x]) => x)) -
              Math.min(...moved.map(([x]) => x));
            const spreadY = Math.max(...moved.map(([, y]) => y)) -
              Math.min(...moved.map(([, y]) => y));
            L.est = {
              ...L.est,
              ventslot: {
                ...vs,
                centres_mm: moved,
                orientation: spreadX >= spreadY ? "y" : "x",
              } as never,
            };
          }
        }
        if (L.est.orringgroove !== undefined) {
          const og = L.est.orringgroove as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          if (finitePair(og.centre_mm)) {
            const movePt = ([x, y]: [number, number]): [number, number] => {
              const [mx, my] = pt(x, y);
              return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
            };
            L.est = {
              ...L.est,
              orringgroove: {
                ...og,
                centre_mm: movePt(og.centre_mm),
              } as never,
            };
          }
        }
        if (L.est.kerfbend !== undefined) {
          const kb = L.est.kerfbend as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          const centres = kb.centres_mm;
          if (Array.isArray(centres) && centres.length >= 5 &&
              centres.every(finitePair)) {
            const movePt = ([x, y]: [number, number]): [number, number] => {
              const [mx, my] = pt(x, y);
              return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
            };
            const moved = centres.map(movePt);
            // A 90-degree layout rotation swaps the slot
            // long axis: derive it from the moved pitch
            // direction (centres spread along the pitch,
            // slots run perpendicular to it).
            const spreadX = Math.max(...moved.map(([x]) => x)) -
              Math.min(...moved.map(([x]) => x));
            const spreadY = Math.max(...moved.map(([, y]) => y)) -
              Math.min(...moved.map(([, y]) => y));
            L.est = {
              ...L.est,
              kerfbend: {
                ...kb,
                centres_mm: moved,
                orientation: spreadX >= spreadY ? "y" : "x",
              } as never,
            };
          }
        }
        if (L.est.penciltrace !== undefined) {
          const prec = L.est.penciltrace as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          if (finitePair(prec.start_mm) && finitePair(prec.end_mm)) {
            const movePt = ([x, y]: [number, number]): [number, number] => {
              const [mx, my] = pt(x, y);
              return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
            };
            const moved = [movePt(prec.start_mm), movePt(prec.end_mm)]
              .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
            L.est = {
              ...L.est,
              penciltrace: {
                ...prec,
                start_mm: moved[0],
                end_mm: moved[1],
              } as never,
            };
          }
        }
        if (L.est.waterline !== undefined) {
          const wrec = L.est.waterline as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          if (finitePair(wrec.centre_mm)) {
            const [mx, my] = pt(wrec.centre_mm[0], wrec.centre_mm[1]);
            L.est = {
              ...L.est,
              waterline: {
                ...wrec,
                centre_mm: [pyRound(mx, 3) + 0, pyRound(my, 3) + 0],
              } as never,
            };
          }
        }
        if (L.est.flowline !== undefined) {
          const frec = L.est.flowline as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          if (finitePair(frec.start_mm) && finitePair(frec.end_mm)) {
            const movePt = ([x, y]: [number, number]): [number, number] => {
              const [mx, my] = pt(x, y);
              return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
            };
            const moved = [movePt(frec.start_mm), movePt(frec.end_mm)]
              .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
            L.est = {
              ...L.est,
              flowline: {
                ...frec,
                start_mm: moved[0],
                end_mm: moved[1],
              } as never,
            };
          }
        }
        if (L.est.peckdrill !== undefined) {
          const pk = L.est.peckdrill as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          const centres = pk.centres_mm;
          if (Array.isArray(centres) && centres.length >= 1 &&
              centres.every(finitePair)) {
            L.est = {
              ...L.est,
              peckdrill: {
                ...pk,
                centres_mm: centres.map(([x, y]: [number, number]) => {
                  const [mx, my] = pt(x, y);
                  return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
                }),
              } as never,
            };
          }
        }
        if (L.est.spotdrill !== undefined) {
          const sd = L.est.spotdrill as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          const centres = sd.centres_mm;
          if (Array.isArray(centres) && centres.length >= 1 &&
              centres.every(finitePair)) {
            L.est = {
              ...L.est,
              spotdrill: {
                ...sd,
                centres_mm: centres.map(([x, y]: [number, number]) => {
                  const [mx, my] = pt(x, y);
                  return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
                }),
              } as never,
            };
          }
        }
        if (L.est.reamerfinish !== undefined) {
          const rf = L.est.reamerfinish as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          const centres = rf.centres_mm;
          if (Array.isArray(centres) && centres.length >= 1 &&
              centres.every(finitePair)) {
            L.est = {
              ...L.est,
              reamerfinish: {
                ...rf,
                centres_mm: centres.map(([x, y]: [number, number]) => {
                  const [mx, my] = pt(x, y);
                  return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
                }),
              } as never,
            };
          }
        }
        if (L.est.rigidtapping !== undefined) {
          const rt = L.est.rigidtapping as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          const centres = rt.centres_mm;
          if (Array.isArray(centres) && centres.length >= 1 &&
              centres.every(finitePair)) {
            L.est = {
              ...L.est,
              rigidtapping: {
                ...rt,
                centres_mm: centres.map(([x, y]: [number, number]) => {
                  const [mx, my] = pt(x, y);
                  return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
                }),
              } as never,
            };
          }
        }
        if (L.est.helicalbore !== undefined) {
          const hb = L.est.helicalbore as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          const centres = hb.centres_mm;
          if (Array.isArray(centres) && centres.length >= 1 &&
              centres.every(finitePair)) {
            L.est = {
              ...L.est,
              helicalbore: {
                ...hb,
                centres_mm: centres.map(([x, y]: [number, number]) => {
                  const [mx, my] = pt(x, y);
                  return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
                }),
              } as never,
            };
          }
        }
        if (L.est.trochoidalslot !== undefined) {
          const tr = L.est.trochoidalslot as unknown as Record<string, unknown>;
          const slots = tr.slots_mm;
          const finiteRect = (v: unknown): v is [number, number, number, number] =>
            Array.isArray(v) && v.length === 4 &&
            v.every((n) => Number.isFinite(n));
          if (Array.isArray(slots) && slots.length >= 1 &&
              slots.every(finiteRect)) {
            L.est = {
              ...L.est,
              trochoidalslot: {
                ...tr,
                slots_mm: slots.map(([x0, y0, x1, y1]: [number, number, number, number]) => {
                  const [ax, ay] = pt(x0, y0);
                  const [bx, by] = pt(x1, y1);
                  return [
                    pyRound(Math.min(ax, bx), 3) + 0,
                    pyRound(Math.min(ay, by), 3) + 0,
                    pyRound(Math.max(ax, bx), 3) + 0,
                    pyRound(Math.max(ay, by), 3) + 0,
                  ];
                }),
              } as never,
            };
          }
        }
        if (L.est.rampentry !== undefined) {
          const rr = L.est.rampentry as unknown as Record<string, unknown>;
          const pockets = rr.pockets_mm;
          const finiteRect = (v: unknown): v is [number, number, number, number] =>
            Array.isArray(v) && v.length === 4 &&
            v.every((n) => Number.isFinite(n));
          if (Array.isArray(pockets) && pockets.length >= 1 &&
              pockets.every(finiteRect)) {
            L.est = {
              ...L.est,
              rampentry: {
                ...rr,
                pockets_mm: pockets.map(([x0, y0, x1, y1]: [number, number, number, number]) => {
                  const [ax, ay] = pt(x0, y0);
                  const [bx, by] = pt(x1, y1);
                  return [
                    pyRound(Math.min(ax, bx), 3) + 0,
                    pyRound(Math.min(ay, by), 3) + 0,
                    pyRound(Math.max(ax, bx), 3) + 0,
                    pyRound(Math.max(ay, by), 3) + 0,
                  ];
                }),
              } as never,
            };
          }
        }
        if (L.est.plungeroughing !== undefined) {
          const pr = L.est.plungeroughing as unknown as Record<string, unknown>;
          const pockets = pr.pockets_mm;
          const finiteRect = (v: unknown): v is [number, number, number, number] =>
            Array.isArray(v) && v.length === 4 &&
            v.every((n) => Number.isFinite(n));
          if (Array.isArray(pockets) && pockets.length >= 1 &&
              pockets.every(finiteRect)) {
            L.est = {
              ...L.est,
              plungeroughing: {
                ...pr,
                pockets_mm: pockets.map(([x0, y0, x1, y1]: [number, number, number, number]) => {
                  const [ax, ay] = pt(x0, y0);
                  const [bx, by] = pt(x1, y1);
                  return [
                    pyRound(Math.min(ax, bx), 3) + 0,
                    pyRound(Math.min(ay, by), 3) + 0,
                    pyRound(Math.max(ax, bx), 3) + 0,
                    pyRound(Math.max(ay, by), 3) + 0,
                  ];
                }),
              } as never,
            };
          }
        }
        if (L.est.spiralfinish !== undefined) {
          const sr = L.est.spiralfinish as unknown as Record<string, unknown>;
          const centres = sr.centres_mm;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            v.every((n) => Number.isFinite(n));
          if (Array.isArray(centres) && centres.length >= 1 &&
              centres.every(finitePair)) {
            L.est = {
              ...L.est,
              spiralfinish: {
                ...sr,
                centres_mm: centres.map(([x, y]: [number, number]) => {
                  const [mx, my] = pt(x, y);
                  return [
                    pyRound(mx, 3) + 0,
                    pyRound(my, 3) + 0,
                  ];
                }),
              } as never,
            };
          }
        }
        if (L.est.flatlandfinish !== undefined) {
          const fr = L.est.flatlandfinish as unknown as Record<string, unknown>;
          const flats = fr.flats_mm;
          const finiteRect = (v: unknown): v is [number, number, number, number] =>
            Array.isArray(v) && v.length === 4 &&
            v.every((n) => Number.isFinite(n));
          if (Array.isArray(flats) && flats.length >= 1 &&
              flats.every(finiteRect)) {
            L.est = {
              ...L.est,
              flatlandfinish: {
                ...fr,
                flats_mm: flats.map(([x0, y0, x1, y1]: [number, number, number, number]) => {
                  const [ax, ay] = pt(x0, y0);
                  const [bx, by] = pt(x1, y1);
                  return [
                    pyRound(Math.min(ax, bx), 3) + 0,
                    pyRound(Math.min(ay, by), 3) + 0,
                    pyRound(Math.max(ax, bx), 3) + 0,
                    pyRound(Math.max(ay, by), 3) + 0,
                  ];
                }),
              } as never,
            };
          }
        }
        if (L.est.leadinout !== undefined) {
          // Profile lead-in/out (v428leadinout): start
          // point + bbox move with the part; tangent /
          // outward / generic-outward are directions
          // (rotate, never translate). Finite-only, so a
          // hostile stored record stands verbatim for
          // the generator/sim to refuse by name.
          const li = L.est.leadinout as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          const finiteRect = (v: unknown): v is [number, number, number, number] =>
            Array.isArray(v) && v.length === 4 &&
            v.every((n) => Number.isFinite(n));
          if (finitePair(li.start_mm) && finiteRect(li.bbox_mm)) {
            const [sx, sy] = pt(li.start_mm[0], li.start_mm[1]);
            const [ax, ay] = pt(li.bbox_mm[0], li.bbox_mm[1]);
            const [bx, by] = pt(li.bbox_mm[2], li.bbox_mm[3]);
            const dir = (v: unknown): unknown => {
              if (!finitePair(v) || T === null) return v;
              const [nx, ny] = T.direction(v[0], v[1]);
              return [pyRound(nx, 6) + 0, pyRound(ny, 6) + 0];
            };
            L.est = {
              ...L.est,
              leadinout: {
                ...li,
                start_mm: [pyRound(sx, 3) + 0, pyRound(sy, 3) + 0],
                bbox_mm: [
                  pyRound(Math.min(ax, bx), 3) + 0,
                  pyRound(Math.min(ay, by), 3) + 0,
                  pyRound(Math.max(ax, bx), 3) + 0,
                  pyRound(Math.max(ay, by), 3) + 0,
                ],
                tangent_mm: dir(li.tangent_mm),
                outward_mm: dir(li.outward_mm),
                generic_outward_mm: dir(li.generic_outward_mm),
              } as never,
            };
          }
        }
        if (L.est.onionskin !== undefined) {
          // Onion-skin holding (v428onionskin): bbox
          // moves with the part; perimeter/skin/sever
          // are scalars. Finite-only, so a hostile
          // stored record stands verbatim for the
          // generator/sim to refuse by name.
          const os = L.est.onionskin as unknown as Record<string, unknown>;
          const finiteRect = (v: unknown): v is [number, number, number, number] =>
            Array.isArray(v) && v.length === 4 &&
            v.every((n) => Number.isFinite(n));
          if (finiteRect(os.bbox_mm)) {
            const [ax, ay] = pt(os.bbox_mm[0], os.bbox_mm[1]);
            const [bx, by] = pt(os.bbox_mm[2], os.bbox_mm[3]);
            L.est = {
              ...L.est,
              onionskin: {
                ...os,
                bbox_mm: [
                  pyRound(Math.min(ax, bx), 3) + 0,
                  pyRound(Math.min(ay, by), 3) + 0,
                  pyRound(Math.max(ax, bx), 3) + 0,
                  pyRound(Math.max(ay, by), 3) + 0,
                ],
              } as never,
            };
          }
        }
        if (L.est.ogee !== undefined) {
          const og = L.est.ogee as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          if (finitePair(og.start_mm) && finitePair(og.end_mm) &&
              finitePair(og.normal_mm)) {
            const movePt = ([x, y]: [number, number]): [number, number] => {
              const [mx, my] = pt(x, y);
              return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
            };
            const startMoved = movePt(og.start_mm);
            const tipMoved = movePt([
              og.start_mm[0] + og.normal_mm[0],
              og.start_mm[1] + og.normal_mm[1],
            ]);
            // Miter corners ride the same layout
            // transform (v428ogeemitercorner): corner,
            // seam end and partner span as points,
            // partner normal as a vector.
            const miters = Array.isArray(og.miters)
              ? (og.miters as Record<string, unknown>[]).map((m) => {
                  if (!finitePair(m.corner_mm) ||
                      !finitePair(m.seam_end_mm) ||
                      !finitePair(m.partner_start_mm) ||
                      !finitePair(m.partner_end_mm) ||
                      !finitePair(m.partner_normal_mm)) return m;
                  const pStartMoved = movePt(m.partner_start_mm);
                  const pTipMoved = movePt([
                    m.partner_start_mm[0] + m.partner_normal_mm[0],
                    m.partner_start_mm[1] + m.partner_normal_mm[1],
                  ]);
                  return {
                    ...m,
                    corner_mm: movePt(m.corner_mm),
                    seam_end_mm: movePt(m.seam_end_mm),
                    partner_start_mm: pStartMoved,
                    partner_end_mm: movePt(m.partner_end_mm),
                    partner_normal_mm: [
                      pyRound(pTipMoved[0] - pStartMoved[0], 3) + 0,
                      pyRound(pTipMoved[1] - pStartMoved[1], 3) + 0,
                    ],
                  };
                })
              : undefined;
            L.est = {
              ...L.est,
              ogee: {
                ...og,
                start_mm: startMoved,
                end_mm: movePt(og.end_mm),
                normal_mm: [
                  pyRound(tipMoved[0] - startMoved[0], 3) + 0,
                  pyRound(tipMoved[1] - startMoved[1], 3) + 0,
                ],
                ...(miters ? { miters } : {}),
              } as never,
            };
          }
        }
        if (L.est.cove !== undefined) {
          const cv = L.est.cove as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          if (finitePair(cv.start_mm) && finitePair(cv.end_mm) &&
              finitePair(cv.normal_mm)) {
            const movePt = ([x, y]: [number, number]): [number, number] => {
              const [mx, my] = pt(x, y);
              return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
            };
            const startMoved = movePt(cv.start_mm);
            const tipMoved = movePt([
              cv.start_mm[0] + cv.normal_mm[0],
              cv.start_mm[1] + cv.normal_mm[1],
            ]);
            // Miter corners ride the same layout
            // transform (v428covemitercorner): corner,
            // seam end and partner span as points,
            // partner normal as a vector.
            const miters = Array.isArray(cv.miters)
              ? (cv.miters as Record<string, unknown>[]).map((m) => {
                  if (!finitePair(m.corner_mm) ||
                      !finitePair(m.seam_end_mm) ||
                      !finitePair(m.partner_start_mm) ||
                      !finitePair(m.partner_end_mm) ||
                      !finitePair(m.partner_normal_mm)) return m;
                  const pStartMoved = movePt(m.partner_start_mm);
                  const pTipMoved = movePt([
                    m.partner_start_mm[0] + m.partner_normal_mm[0],
                    m.partner_start_mm[1] + m.partner_normal_mm[1],
                  ]);
                  return {
                    ...m,
                    corner_mm: movePt(m.corner_mm),
                    seam_end_mm: movePt(m.seam_end_mm),
                    partner_start_mm: pStartMoved,
                    partner_end_mm: movePt(m.partner_end_mm),
                    partner_normal_mm: [
                      pyRound(pTipMoved[0] - pStartMoved[0], 3) + 0,
                      pyRound(pTipMoved[1] - pStartMoved[1], 3) + 0,
                    ],
                  };
                })
              : undefined;
            L.est = {
              ...L.est,
              cove: {
                ...cv,
                start_mm: startMoved,
                end_mm: movePt(cv.end_mm),
                normal_mm: [
                  pyRound(tipMoved[0] - startMoved[0], 3) + 0,
                  pyRound(tipMoved[1] - startMoved[1], 3) + 0,
                ],
                ...(miters ? { miters } : {}),
              } as never,
            };
          }
        }
        if (L.est.bead !== undefined) {
          const bd = L.est.bead as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          if (finitePair(bd.start_mm) && finitePair(bd.end_mm) &&
              finitePair(bd.normal_mm)) {
            const movePt = ([x, y]: [number, number]): [number, number] => {
              const [mx, my] = pt(x, y);
              return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
            };
            const startMoved = movePt(bd.start_mm);
            const tipMoved = movePt([
              bd.start_mm[0] + bd.normal_mm[0],
              bd.start_mm[1] + bd.normal_mm[1],
            ]);
            // Miter corners ride the same layout
            // transform (v428beadmitercorner): corner,
            // seam end and partner span as points,
            // partner normal as a vector.
            const miters = Array.isArray(bd.miters)
              ? (bd.miters as Record<string, unknown>[]).map((m) => {
                  if (!finitePair(m.corner_mm) ||
                      !finitePair(m.seam_end_mm) ||
                      !finitePair(m.partner_start_mm) ||
                      !finitePair(m.partner_end_mm) ||
                      !finitePair(m.partner_normal_mm)) return m;
                  const pStartMoved = movePt(m.partner_start_mm);
                  const pTipMoved = movePt([
                    m.partner_start_mm[0] + m.partner_normal_mm[0],
                    m.partner_start_mm[1] + m.partner_normal_mm[1],
                  ]);
                  return {
                    ...m,
                    corner_mm: movePt(m.corner_mm),
                    seam_end_mm: movePt(m.seam_end_mm),
                    partner_start_mm: pStartMoved,
                    partner_end_mm: movePt(m.partner_end_mm),
                    partner_normal_mm: [
                      pyRound(pTipMoved[0] - pStartMoved[0], 3) + 0,
                      pyRound(pTipMoved[1] - pStartMoved[1], 3) + 0,
                    ],
                  };
                })
              : undefined;
            L.est = {
              ...L.est,
              bead: {
                ...bd,
                start_mm: startMoved,
                end_mm: movePt(bd.end_mm),
                normal_mm: [
                  pyRound(tipMoved[0] - startMoved[0], 3) + 0,
                  pyRound(tipMoved[1] - startMoved[1], 3) + 0,
                ],
                ...(miters ? { miters } : {}),
              } as never,
            };
          }
        }
        if (L.est.thumbnail !== undefined) {
          const th = L.est.thumbnail as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          if (finitePair(th.start_mm) && finitePair(th.end_mm) &&
              finitePair(th.normal_mm)) {
            const movePt = ([x, y]: [number, number]): [number, number] => {
              const [mx, my] = pt(x, y);
              return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
            };
            const startMoved = movePt(th.start_mm);
            const tipMoved = movePt([
              th.start_mm[0] + th.normal_mm[0],
              th.start_mm[1] + th.normal_mm[1],
            ]);
            // Miter corners ride the same layout
            // transform (v428thumbnailmitercorner):
            // corner, seam end and partner span as
            // points, partner normal as a vector.
            const miters = Array.isArray(th.miters)
              ? (th.miters as Record<string, unknown>[]).map((m) => {
                  if (!finitePair(m.corner_mm) ||
                      !finitePair(m.seam_end_mm) ||
                      !finitePair(m.partner_start_mm) ||
                      !finitePair(m.partner_end_mm) ||
                      !finitePair(m.partner_normal_mm)) return m;
                  const pStartMoved = movePt(m.partner_start_mm);
                  const pTipMoved = movePt([
                    m.partner_start_mm[0] + m.partner_normal_mm[0],
                    m.partner_start_mm[1] + m.partner_normal_mm[1],
                  ]);
                  return {
                    ...m,
                    corner_mm: movePt(m.corner_mm),
                    seam_end_mm: movePt(m.seam_end_mm),
                    partner_start_mm: pStartMoved,
                    partner_end_mm: movePt(m.partner_end_mm),
                    partner_normal_mm: [
                      pyRound(pTipMoved[0] - pStartMoved[0], 3) + 0,
                      pyRound(pTipMoved[1] - pStartMoved[1], 3) + 0,
                    ],
                  };
                })
              : undefined;
            L.est = {
              ...L.est,
              thumbnail: {
                ...th,
                start_mm: startMoved,
                end_mm: movePt(th.end_mm),
                normal_mm: [
                  pyRound(tipMoved[0] - startMoved[0], 3) + 0,
                  pyRound(tipMoved[1] - startMoved[1], 3) + 0,
                ],
                ...(miters ? { miters } : {}),
              } as never,
            };
          }
        }
        if (L.est.astragal !== undefined) {
          const th = L.est.astragal as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          if (finitePair(th.start_mm) && finitePair(th.end_mm) &&
              finitePair(th.normal_mm)) {
            const movePt = ([x, y]: [number, number]): [number, number] => {
              const [mx, my] = pt(x, y);
              return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
            };
            const startMoved = movePt(th.start_mm);
            const tipMoved = movePt([
              th.start_mm[0] + th.normal_mm[0],
              th.start_mm[1] + th.normal_mm[1],
            ]);
            // Miter corners ride the same layout
            // transform (v428astragalmitercorner):
            // corner, seam end and partner span as
            // points, partner normal as a vector.
            const miters = Array.isArray(th.miters)
              ? (th.miters as Record<string, unknown>[]).map((m) => {
                  if (!finitePair(m.corner_mm) ||
                      !finitePair(m.seam_end_mm) ||
                      !finitePair(m.partner_start_mm) ||
                      !finitePair(m.partner_end_mm) ||
                      !finitePair(m.partner_normal_mm)) return m;
                  const pStartMoved = movePt(m.partner_start_mm);
                  const pTipMoved = movePt([
                    m.partner_start_mm[0] + m.partner_normal_mm[0],
                    m.partner_start_mm[1] + m.partner_normal_mm[1],
                  ]);
                  return {
                    ...m,
                    corner_mm: movePt(m.corner_mm),
                    seam_end_mm: movePt(m.seam_end_mm),
                    partner_start_mm: pStartMoved,
                    partner_end_mm: movePt(m.partner_end_mm),
                    partner_normal_mm: [
                      pyRound(pTipMoved[0] - pStartMoved[0], 3) + 0,
                      pyRound(pTipMoved[1] - pStartMoved[1], 3) + 0,
                    ],
                  };
                })
              : undefined;
            L.est = {
              ...L.est,
              astragal: {
                ...th,
                start_mm: startMoved,
                end_mm: movePt(th.end_mm),
                normal_mm: [
                  pyRound(tipMoved[0] - startMoved[0], 3) + 0,
                  pyRound(tipMoved[1] - startMoved[1], 3) + 0,
                ],
                ...(miters ? { miters } : {}),
              } as never,
            };
          }
        }
        if (L.est.ovolo !== undefined) {
          const th = L.est.ovolo as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          if (finitePair(th.start_mm) && finitePair(th.end_mm) &&
              finitePair(th.normal_mm)) {
            const movePt = ([x, y]: [number, number]): [number, number] => {
              const [mx, my] = pt(x, y);
              return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
            };
            const startMoved = movePt(th.start_mm);
            const tipMoved = movePt([
              th.start_mm[0] + th.normal_mm[0],
              th.start_mm[1] + th.normal_mm[1],
            ]);
            // Miter corners ride the same layout
            // transform (v428ovolomitercorner):
            // corner, seam end and partner span as
            // points, partner normal as a vector.
            const miters = Array.isArray(th.miters)
              ? (th.miters as Record<string, unknown>[]).map((m) => {
                  if (!finitePair(m.corner_mm) ||
                      !finitePair(m.seam_end_mm) ||
                      !finitePair(m.partner_start_mm) ||
                      !finitePair(m.partner_end_mm) ||
                      !finitePair(m.partner_normal_mm)) return m;
                  const pStartMoved = movePt(m.partner_start_mm);
                  const pTipMoved = movePt([
                    m.partner_start_mm[0] + m.partner_normal_mm[0],
                    m.partner_start_mm[1] + m.partner_normal_mm[1],
                  ]);
                  return {
                    ...m,
                    corner_mm: movePt(m.corner_mm),
                    seam_end_mm: movePt(m.seam_end_mm),
                    partner_start_mm: pStartMoved,
                    partner_end_mm: movePt(m.partner_end_mm),
                    partner_normal_mm: [
                      pyRound(pTipMoved[0] - pStartMoved[0], 3) + 0,
                      pyRound(pTipMoved[1] - pStartMoved[1], 3) + 0,
                    ],
                  };
                })
              : undefined;
            L.est = {
              ...L.est,
              ovolo: {
                ...th,
                start_mm: startMoved,
                end_mm: movePt(th.end_mm),
                normal_mm: [
                  pyRound(tipMoved[0] - startMoved[0], 3) + 0,
                  pyRound(tipMoved[1] - startMoved[1], 3) + 0,
                ],
                ...(miters ? { miters } : {}),
              } as never,
            };
          }
        }
        if (L.est.scotia !== undefined) {
          const th = L.est.scotia as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          if (finitePair(th.start_mm) && finitePair(th.end_mm) &&
              finitePair(th.normal_mm)) {
            const movePt = ([x, y]: [number, number]): [number, number] => {
              const [mx, my] = pt(x, y);
              return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
            };
            const startMoved = movePt(th.start_mm);
            const tipMoved = movePt([
              th.start_mm[0] + th.normal_mm[0],
              th.start_mm[1] + th.normal_mm[1],
            ]);
            // Miter corners ride the same layout
            // transform (v428scotiamitercorner): corner,
            // seam end and partner span as points,
            // partner normal as a vector.
            const miters = Array.isArray(th.miters)
              ? (th.miters as Record<string, unknown>[]).map((m) => {
                  if (!finitePair(m.corner_mm) ||
                      !finitePair(m.seam_end_mm) ||
                      !finitePair(m.partner_start_mm) ||
                      !finitePair(m.partner_end_mm) ||
                      !finitePair(m.partner_normal_mm)) return m;
                  const pStartMoved = movePt(m.partner_start_mm);
                  const pTipMoved = movePt([
                    m.partner_start_mm[0] + m.partner_normal_mm[0],
                    m.partner_start_mm[1] + m.partner_normal_mm[1],
                  ]);
                  return {
                    ...m,
                    corner_mm: movePt(m.corner_mm),
                    seam_end_mm: movePt(m.seam_end_mm),
                    partner_start_mm: pStartMoved,
                    partner_end_mm: movePt(m.partner_end_mm),
                    partner_normal_mm: [
                      pyRound(pTipMoved[0] - pStartMoved[0], 3) + 0,
                      pyRound(pTipMoved[1] - pStartMoved[1], 3) + 0,
                    ],
                  };
                })
              : undefined;
            L.est = {
              ...L.est,
              scotia: {
                ...th,
                start_mm: startMoved,
                end_mm: movePt(th.end_mm),
                normal_mm: [
                  pyRound(tipMoved[0] - startMoved[0], 3) + 0,
                  pyRound(tipMoved[1] - startMoved[1], 3) + 0,
                ],
                ...(miters ? { miters } : {}),
              } as never,
            };
          }
        }
        if (L.est.cavetto !== undefined) {
          const th = L.est.cavetto as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          if (finitePair(th.start_mm) && finitePair(th.end_mm) &&
              finitePair(th.normal_mm)) {
            const movePt = ([x, y]: [number, number]): [number, number] => {
              const [mx, my] = pt(x, y);
              return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
            };
            const startMoved = movePt(th.start_mm);
            const tipMoved = movePt([
              th.start_mm[0] + th.normal_mm[0],
              th.start_mm[1] + th.normal_mm[1],
            ]);
            // Miter corners ride the same layout
            // transform (v428cavettomitercorner): corner,
            // seam end and partner span as points,
            // partner normal as a vector.
            const miters = Array.isArray(th.miters)
              ? (th.miters as Record<string, unknown>[]).map((m) => {
                  if (!finitePair(m.corner_mm) ||
                      !finitePair(m.seam_end_mm) ||
                      !finitePair(m.partner_start_mm) ||
                      !finitePair(m.partner_end_mm) ||
                      !finitePair(m.partner_normal_mm)) return m;
                  const pStartMoved = movePt(m.partner_start_mm);
                  const pTipMoved = movePt([
                    m.partner_start_mm[0] + m.partner_normal_mm[0],
                    m.partner_start_mm[1] + m.partner_normal_mm[1],
                  ]);
                  return {
                    ...m,
                    corner_mm: movePt(m.corner_mm),
                    seam_end_mm: movePt(m.seam_end_mm),
                    partner_start_mm: pStartMoved,
                    partner_end_mm: movePt(m.partner_end_mm),
                    partner_normal_mm: [
                      pyRound(pTipMoved[0] - pStartMoved[0], 3) + 0,
                      pyRound(pTipMoved[1] - pStartMoved[1], 3) + 0,
                    ],
                  };
                })
              : undefined;
            L.est = {
              ...L.est,
              cavetto: {
                ...th,
                start_mm: startMoved,
                end_mm: movePt(th.end_mm),
                normal_mm: [
                  pyRound(tipMoved[0] - startMoved[0], 3) + 0,
                  pyRound(tipMoved[1] - startMoved[1], 3) + 0,
                ],
                ...(miters ? { miters } : {}),
              } as never,
            };
          }
        }
        if (L.est.tonguegroove !== undefined) {
          const th = L.est.tonguegroove as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          if (finitePair(th.start_mm) && finitePair(th.end_mm) &&
              finitePair(th.normal_mm)) {
            const movePt = ([x, y]: [number, number]): [number, number] => {
              const [mx, my] = pt(x, y);
              return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
            };
            const startMoved = movePt(th.start_mm);
            const tipMoved = movePt([
              th.start_mm[0] + th.normal_mm[0],
              th.start_mm[1] + th.normal_mm[1],
            ]);
            // Corner records ride the same layout
            // transform (v428tonguegroovecorner):
            // corner, seam end and partner span as
            // points, partner normal as a vector.
            const corners = Array.isArray(th.corners)
              ? (th.corners as Record<string, unknown>[]).map((c) => {
                  if (!finitePair(c.corner_mm) ||
                      !finitePair(c.seam_end_mm) ||
                      !finitePair(c.partner_start_mm) ||
                      !finitePair(c.partner_end_mm) ||
                      !finitePair(c.partner_normal_mm)) return c;
                  const pStartMoved = movePt(c.partner_start_mm);
                  const pTipMoved = movePt([
                    c.partner_start_mm[0] + c.partner_normal_mm[0],
                    c.partner_start_mm[1] + c.partner_normal_mm[1],
                  ]);
                  return {
                    ...c,
                    corner_mm: movePt(c.corner_mm),
                    seam_end_mm: movePt(c.seam_end_mm),
                    partner_start_mm: pStartMoved,
                    partner_end_mm: movePt(c.partner_end_mm),
                    partner_normal_mm: [
                      pyRound(pTipMoved[0] - pStartMoved[0], 3) + 0,
                      pyRound(pTipMoved[1] - pStartMoved[1], 3) + 0,
                    ],
                  };
                })
              : undefined;
            L.est = {
              ...L.est,
              tonguegroove: {
                ...th,
                start_mm: startMoved,
                end_mm: movePt(th.end_mm),
                normal_mm: [
                  pyRound(tipMoved[0] - startMoved[0], 3) + 0,
                  pyRound(tipMoved[1] - startMoved[1], 3) + 0,
                ],
                ...(corners ? { corners } : {}),
              } as never,
            };
          }
        }
        if (L.est.fingerjoint !== undefined) {
          const th = L.est.fingerjoint as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          if (finitePair(th.start_mm) && finitePair(th.end_mm) &&
              finitePair(th.normal_mm)) {
            const movePt = ([x, y]: [number, number]): [number, number] => {
              const [mx, my] = pt(x, y);
              return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
            };
            const startMoved = movePt(th.start_mm);
            const tipMoved = movePt([
              th.start_mm[0] + th.normal_mm[0],
              th.start_mm[1] + th.normal_mm[1],
            ]);
            // Corner records ride the same layout
            // transform (v428fingerjointcorner).
            const corners = Array.isArray(th.corners)
              ? (th.corners as Record<string, unknown>[]).map((c) => {
                  if (!finitePair(c.corner_mm) ||
                      !finitePair(c.seam_end_mm) ||
                      !finitePair(c.partner_start_mm) ||
                      !finitePair(c.partner_end_mm) ||
                      !finitePair(c.partner_normal_mm)) return c;
                  const pStartMoved = movePt(c.partner_start_mm);
                  const pTipMoved = movePt([
                    c.partner_start_mm[0] + c.partner_normal_mm[0],
                    c.partner_start_mm[1] + c.partner_normal_mm[1],
                  ]);
                  return {
                    ...c,
                    corner_mm: movePt(c.corner_mm),
                    seam_end_mm: movePt(c.seam_end_mm),
                    partner_start_mm: pStartMoved,
                    partner_end_mm: movePt(c.partner_end_mm),
                    partner_normal_mm: [
                      pyRound(pTipMoved[0] - pStartMoved[0], 3) + 0,
                      pyRound(pTipMoved[1] - pStartMoved[1], 3) + 0,
                    ],
                  };
                })
              : undefined;
            L.est = {
              ...L.est,
              fingerjoint: {
                ...th,
                start_mm: startMoved,
                end_mm: movePt(th.end_mm),
                normal_mm: [
                  pyRound(tipMoved[0] - startMoved[0], 3) + 0,
                  pyRound(tipMoved[1] - startMoved[1], 3) + 0,
                ],
                ...(corners ? { corners } : {}),
              } as never,
            };
          }
        }
        if (L.est.halflap !== undefined) {
          const th = L.est.halflap as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          if (finitePair(th.start_mm) && finitePair(th.end_mm) &&
              finitePair(th.normal_mm)) {
            const movePt = ([x, y]: [number, number]): [number, number] => {
              const [mx, my] = pt(x, y);
              return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
            };
            const startMoved = movePt(th.start_mm);
            const tipMoved = movePt([
              th.start_mm[0] + th.normal_mm[0],
              th.start_mm[1] + th.normal_mm[1],
            ]);
            // Corner records ride the same layout
            // transform (v428halflapcorner): corner,
            // seam end and partner span as points,
            // partner normal as a vector.
            const corners = Array.isArray(th.corners)
              ? (th.corners as Record<string, unknown>[]).map((c) => {
                  if (!finitePair(c.corner_mm) ||
                      !finitePair(c.seam_end_mm) ||
                      !finitePair(c.partner_start_mm) ||
                      !finitePair(c.partner_end_mm) ||
                      !finitePair(c.partner_normal_mm)) return c;
                  const pStartMoved = movePt(c.partner_start_mm);
                  const pTipMoved = movePt([
                    c.partner_start_mm[0] + c.partner_normal_mm[0],
                    c.partner_start_mm[1] + c.partner_normal_mm[1],
                  ]);
                  return {
                    ...c,
                    corner_mm: movePt(c.corner_mm),
                    seam_end_mm: movePt(c.seam_end_mm),
                    partner_start_mm: pStartMoved,
                    partner_end_mm: movePt(c.partner_end_mm),
                    partner_normal_mm: [
                      pyRound(pTipMoved[0] - pStartMoved[0], 3) + 0,
                      pyRound(pTipMoved[1] - pStartMoved[1], 3) + 0,
                    ],
                  };
                })
              : undefined;
            L.est = {
              ...L.est,
              halflap: {
                ...th,
                start_mm: startMoved,
                end_mm: movePt(th.end_mm),
                normal_mm: [
                  pyRound(tipMoved[0] - startMoved[0], 3) + 0,
                  pyRound(tipMoved[1] - startMoved[1], 3) + 0,
                ],
                ...(corners ? { corners } : {}),
              } as never,
            };
          }
        }
        if (L.est.rabbet !== undefined) {
          const th = L.est.rabbet as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          if (finitePair(th.start_mm) && finitePair(th.end_mm) &&
              finitePair(th.normal_mm)) {
            const movePt = ([x, y]: [number, number]): [number, number] => {
              const [mx, my] = pt(x, y);
              return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
            };
            const startMoved = movePt(th.start_mm);
            const tipMoved = movePt([
              th.start_mm[0] + th.normal_mm[0],
              th.start_mm[1] + th.normal_mm[1],
            ]);
            // Corner records ride the same layout
            // transform (v428rabbetcorner): corner,
            // seam end and partner span as points,
            // partner normal as a vector.
            const corners = Array.isArray(th.corners)
              ? (th.corners as Record<string, unknown>[]).map((c) => {
                  const pStart = c.partner_start_mm as [number, number];
                  const pNormal = c.partner_normal_mm as [number, number];
                  const pStartMoved = movePt(pStart);
                  const pTipMoved = movePt([
                    pStart[0] + pNormal[0],
                    pStart[1] + pNormal[1],
                  ]);
                  return {
                    ...c,
                    corner_mm: movePt(c.corner_mm as [number, number]),
                    seam_end_mm: movePt(c.seam_end_mm as [number, number]),
                    partner_start_mm: pStartMoved,
                    partner_end_mm: movePt(
                      c.partner_end_mm as [number, number]),
                    partner_normal_mm: [
                      pyRound(pTipMoved[0] - pStartMoved[0], 3) + 0,
                      pyRound(pTipMoved[1] - pStartMoved[1], 3) + 0,
                    ],
                  };
                })
              : undefined;
            L.est = {
              ...L.est,
              rabbet: {
                ...th,
                start_mm: startMoved,
                end_mm: movePt(th.end_mm),
                normal_mm: [
                  pyRound(tipMoved[0] - startMoved[0], 3) + 0,
                  pyRound(tipMoved[1] - startMoved[1], 3) + 0,
                ],
                ...(corners ? { corners } : {}),
              } as never,
            };
          }
        }
        if (L.est.bridle !== undefined) {
          const th = L.est.bridle as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          if (finitePair(th.start_mm) && finitePair(th.end_mm) &&
              finitePair(th.normal_mm)) {
            const movePt = ([x, y]: [number, number]): [number, number] => {
              const [mx, my] = pt(x, y);
              return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
            };
            const startMoved = movePt(th.start_mm);
            const tipMoved = movePt([
              th.start_mm[0] + th.normal_mm[0],
              th.start_mm[1] + th.normal_mm[1],
            ]);
            // Corner records ride the same layout
            // transform (v428bridlecorner): corner,
            // seam end and partner span as points,
            // partner normal as a vector.
            const corners = Array.isArray(th.corners)
              ? (th.corners as Record<string, unknown>[]).map((c) => {
                  if (!finitePair(c.corner_mm) ||
                      !finitePair(c.seam_end_mm) ||
                      !finitePair(c.partner_start_mm) ||
                      !finitePair(c.partner_end_mm) ||
                      !finitePair(c.partner_normal_mm)) return c;
                  const pStartMoved = movePt(c.partner_start_mm);
                  const pTipMoved = movePt([
                    c.partner_start_mm[0] + c.partner_normal_mm[0],
                    c.partner_start_mm[1] + c.partner_normal_mm[1],
                  ]);
                  return {
                    ...c,
                    corner_mm: movePt(c.corner_mm),
                    seam_end_mm: movePt(c.seam_end_mm),
                    partner_start_mm: pStartMoved,
                    partner_end_mm: movePt(c.partner_end_mm),
                    partner_normal_mm: [
                      pyRound(pTipMoved[0] - pStartMoved[0], 3) + 0,
                      pyRound(pTipMoved[1] - pStartMoved[1], 3) + 0,
                    ],
                  };
                })
              : undefined;
            L.est = {
              ...L.est,
              bridle: {
                ...th,
                start_mm: startMoved,
                end_mm: movePt(th.end_mm),
                normal_mm: [
                  pyRound(tipMoved[0] - startMoved[0], 3) + 0,
                  pyRound(tipMoved[1] - startMoved[1], 3) + 0,
                ],
                ...(corners ? { corners } : {}),
              } as never,
            };
          }
        }
        if (L.est.keyhole !== undefined) {
          const kh = L.est.keyhole as unknown as Record<string, unknown>;
          const finitePair = (v: unknown): v is [number, number] =>
            Array.isArray(v) && v.length === 2 &&
            Number.isFinite(v[0]) && Number.isFinite(v[1]);
          if (finitePair(kh.entry_centre_mm) && finitePair(kh.slot_end_mm)) {
            const movePt = ([x, y]: [number, number]): [number, number] => {
              const [mx, my] = pt(x, y);
              return [pyRound(mx, 3) + 0, pyRound(my, 3) + 0];
            };
            L.est = {
              ...L.est,
              keyhole: {
                ...kh,
                entry_centre_mm: movePt(kh.entry_centre_mm),
                slot_end_mm: movePt(kh.slot_end_mm),
              } as never,
            };
          }
        }
        if (L.est.bbox_mm !== undefined && L.est.bbox_mm !== null) {
          // v426descriptorsanitize: a hostile stored bbox (or
          // shift) drops instead of translating raw into the
          // sheet frame; a legit shift is byte-identical.
          const exactBox =
            L.operation === "facing" || L.operation === "profile" ||
              L.operation === "pocket" || L.operation === "finish" ||
              L.operation === "chamfer" || L.operation === "countersink" ||
              L.operation === "roundover" || L.operation === "engraving" || L.operation === "thread_milling" || L.operation === "keyhole" || L.operation === "tslot" || L.operation === "dovetail" || L.operation === "fluting" || L.operation === "ogee" || L.operation === "cove" || L.operation === "bead" || L.operation === "thumbnail" || L.operation === "astragal" || L.operation === "ovolo" || L.operation === "scotia" || L.operation === "cavetto" || L.operation === "tonguegroove" || L.operation === "fingerjoint" || L.operation === "halflap" || L.operation === "rabbet" || L.operation === "bridle";
              L.operation === "roundover" || L.operation === "engraving" || L.operation === "thread_milling" || L.operation === "keyhole" || L.operation === "tslot" || L.operation === "dovetail" || L.operation === "fluting" || L.operation === "dado" || L.operation === "mortise" || L.operation === "tenon" || L.operation === "biscuit" || L.operation === "pocketscrew" || L.operation === "hingecup" || L.operation === "camlock" || L.operation === "shelfpin" || L.operation === "ventslot" || L.operation === "orringgroove" || L.operation === "kerfbend" || L.operation === "penciltrace" || L.operation === "waterline" || L.operation === "flowline" || L.operation === "foldvgroove" || L.operation === "ogee" || L.operation === "cove" || L.operation === "bead" || L.operation === "thumbnail" || L.operation === "astragal" || L.operation === "ovolo" || L.operation === "scotia" || L.operation === "cavetto" || L.operation === "tonguegroove" || L.operation === "fingerjoint" || L.operation === "halflap" || L.operation === "bridle";
          const moved = T !== null
            ? transformBboxMm(L.est.bbox_mm, T, exactBox)
            : translateBboxMm(
            L.est.bbox_mm, dx, dy,
            // Exact shift for pocket too (V4.26
            // descriptorbbox3dp): its bbox record is exact.
            // Finish too (V4.26 finishsculptedexact): the
            // est bbox is the surface record's exact box.
            exactBox,
          );
          if (moved !== undefined) {
            L.est = { ...L.est, bbox_mm: moved };
          } else {
            const { bbox_mm: _dropped, ...rest } = L.est;
            L.est = rest;
          }
        }
        if (T !== null) {
          // Axis-bound records rotate by recomputation, not
          // translation (v428pack90fix): loop_long_axis
          // swaps on 90/270; bay_outer_mm's side rotates
          // and its centre offset is re-measured from the
          // rotated bbox min (dropped when the local bbox
          // cannot prove it — the estimator's MRR fallback
          // stands, never a guessed bay); entry/exit points
          // and direction records rotate as points/vectors.
          if (
            (rot === 90 || rot === 270) &&
            L.est.loop_long_axis !== undefined
          ) {
            L.est = {
              ...L.est,
              loop_long_axis: L.est.loop_long_axis === "x" ? "y" : "x",
            };
          }
          if (L.est.bay_outer_mm !== undefined) {
            const bay = L.est.bay_outer_mm;
            const lb = localBbox;
            const bayOk =
              Array.isArray(bay) && bay.length === 3 &&
              Number.isInteger(bay[0]) && bay[0]! >= 0 && bay[0]! <= 3 &&
              Number.isFinite(bay[1]) && Number.isFinite(bay[2]) &&
              Array.isArray(lb) && lb.length === 4 &&
              lb.every((v) => Number.isFinite(v)) &&
              lb[2]! >= lb[0]! && lb[3]! >= lb[1]!;
            if (bayOk) {
              const [side, offset, radius] = bay as [number, number, number];
              const centre: [number, number] =
                side === 0 ? [lb![0]! + offset, lb![3]!]
                : side === 1 ? [lb![2]!, lb![1]! + offset]
                : side === 2 ? [lb![0]! + offset, lb![1]!]
                : [lb![0]!, lb![1]! + offset];
              const [ncx, ncy] = T.point(centre[0], centre[1]);
              const nb = T.bbox(lb as [number, number, number, number]);
              const newSide = (side - rot / 90 + 4) % 4;
              const newOffset = newSide === 0 || newSide === 2
                ? ncx - nb[0]
                : ncy - nb[1];
              L.est = {
                ...L.est,
                bay_outer_mm: [newSide, newOffset, radius],
              };
            } else {
              const { bay_outer_mm: _bayDropped, ...rest } = L.est;
              L.est = rest;
            }
          }
          for (const key of ["entry_mm", "exit_mm"] as const) {
            const v = L.est[key];
            if (
              Array.isArray(v) && v.length === 2 &&
              Number.isFinite(v[0]) && Number.isFinite(v[1])
            ) {
              L.est = { ...L.est, [key]: T.point(v[0], v[1]) };
            }
          }
          for (const key of [
            "outward_mm", "offset_mm",
            "facing_offset_mm", "facing_outward_mm",
          ] as const) {
            const v = L.est[key];
            if (
              Array.isArray(v) && v.length === 2 &&
              Number.isFinite(v[0]) && Number.isFinite(v[1])
            ) {
              L.est = { ...L.est, [key]: T.direction(v[0], v[1]) };
            }
          }
        }
        // The facing edgeYs are absolute Y too (V4.16
        // facing-edgeYs): the estimator gates the ey ± toolR
        // insets against the (placed) bbox, so untranslated
        // edgeYs corrupt the gate by the placement offset
        // (kookabus P02: dy +6.35 mm — its insets would land
        // 6.35 mm off and the count would be wrong).
        if (L.est.edge_ys_mm !== undefined) {
          if (T !== null) {
            // Rotated edgeYs (v428pack90fix): the sheet's
            // horizontal edges are the local vertical edges
            // (90/270) or the local horizontals flipped
            // (180) — recompute from the local outline
            // records still in hand; with no outline source
            // the record drops (absent = grid+boundary
            // price) rather than naming wrong inset lines.
            const lines: [number, number, number, number][] = [];
            for (const outline of L.est.facing_outlines_mm ?? []) {
              for (const seg of outline) {
                if (seg[0] === 0) lines.push([seg[1], seg[2], seg[3], seg[4]]);
              }
            }
            for (const loop of L.est.outline_segs ?? []) {
              for (const seg of loop) {
                if (seg[0] === "L") lines.push([seg[1], seg[2], seg[3], seg[4]]);
              }
            }
            const ys: number[] = [];
            for (const [x1, y1, x2, y2] of lines) {
              const horizontalAfter = rot === 180
                ? Math.abs(y1 - y2) < 1e-9
                : Math.abs(x1 - x2) < 1e-9;
              if (!horizontalAfter) continue;
              const ey = T.point(x1, y1)[1];
              if (!ys.some((v) => Math.abs(v - ey) < 1e-9)) ys.push(ey);
            }
            ys.sort((a, b) => a - b);
            if (ys.length > 0) {
              L.est = { ...L.est, edge_ys_mm: ys };
            } else {
              const { edge_ys_mm: _edgeDropped, ...rest } = L.est;
              L.est = rest;
            }
          } else {
            L.est = {
              ...L.est,
              // Unrounded on facing/profile (V4.26
              // facinganchor3dp): the 6 dp emission record
              // shifted, not re-rounded to 3 dp.
              edge_ys_mm: L.est.edge_ys_mm.map((y) =>
                L.operation === "facing" || L.operation === "profile"
                  ? y + dy
                  : pyRound(y + dy, 3),
              ),
            };
          }
        }
        // The pocket notch bboxes are absolute XY too — and
        // the pocket estimator (estPocketFilled) reads their
        // positions against the pocket bbox, so untranslated
        // notches corrupt the plan (kookabus POCKET_D18.80:
        // 2008.7 s, not 1976.8 s).
        // v426nestedbboxsanitize: nested bboxes translate
        // through the sanitize helpers — a hostile stored/hand
        // bbox drops its record (or, for optional keys, the
        // key) instead of shifting raw into sheet frame.
        if (L.est.notches !== undefined) {
          L.est = {
            ...L.est,
            notches: T !== null
              ? transformNotches(L.est.notches, T)
              : translateNotches(L.est.notches, dx, dy),
          };
        }
        // The island-branch inputs are absolute XY too
        // (V4.24 slice 8): the island records' bboxes and
        // starts, the outer loop's start, and the child
        // outers' bboxes and starts all move with the part,
        // or the estimator prices the rings from local-frame
        // starts against a sheet-frame bbox (the real-
        // container annulus priced 25.8, not 30.2, until
        // this landed). The outward normals do not move under
        // translation; a pack rotation rotates them with
        // the island (transformIslands, v428pack90fix) —
        // same reasoning as the NURBS poles below. Anchors
        // shift unrounded (V4.26
        // profilepocketislandanchor3dp). winding_ccw is a
        // boolean and does not move.
        // wall_gap_face_mm is absolute XY too and shifts with
        // the island (it never did before nestedbboxsanitize —
        // the finish step-edge guard read it in local frame
        // against sheet-frame sibling bboxes).
        // Array-only: a null tombstone (v426windingtombstone)
        // stands untranslated, never resurrects as [].
        if (Array.isArray(L.est.islands)) {
          L.est = {
            ...L.est,
            islands: T !== null
              ? transformIslands(L.est.islands, T)
              : translateIslands(L.est.islands, dx, dy),
          };
        }
        // Finite-pair only: a null tombstone
        // (v426startmmresurrect) or hostile stored start
        // stands untranslated verbatim (consumers refuse
        // it as absent/hostile today) — shifting it threw
        // on null and corrupted "x" into ["x15", null].
        if (
          Array.isArray(L.est.start_mm) &&
          L.est.start_mm.length === 2 &&
          Number.isFinite(L.est.start_mm[0]) &&
          Number.isFinite(L.est.start_mm[1])
        ) {
          // Anchor start exact/unrounded on every op
          // (V4.26 facinganchor3dp facing;
          // profilepocketislandanchor3dp profile farthest
          // + pocket outer start): the exact record
          // shifted, never re-rounded to 3 dp.
          L.est = {
            ...L.est,
            start_mm: pt(L.est.start_mm[0], L.est.start_mm[1]),
          };
        }
        // The profile est's facing anchor start is absolute XY
        // too (V4.26 exitanchor): fixFacingLayers copies it
        // onto an appended facing, and E3 reads it in sheet
        // frame. The offset/outward directions rotate
        // with a pack rotation (above), never translate.
        // Finite-pair only, like start_mm above: a hostile
        // stored facing anchor stands verbatim (the fix-up
        // copy finitePair-guards it to absent) instead of
        // throwing/corrupting in translation.
        if (
          Array.isArray(L.est.facing_start_mm) &&
          L.est.facing_start_mm.length === 2 &&
          Number.isFinite(L.est.facing_start_mm[0]) &&
          Number.isFinite(L.est.facing_start_mm[1])
        ) {
          L.est = {
            ...L.est,
            // Exact/unrounded (V4.26 facinganchor3dp).
            facing_start_mm: pt(
              L.est.facing_start_mm[0], L.est.facing_start_mm[1],
            ),
          };
        }
        // The facing outline tuples are absolute XY too
        // (V4.26 facingexitchord): E3 replicates facingRaster
        // over them in sheet frame — line endpoints and arc
        // centres move with the part; arc angles gain the
        // pack rotation (radians), radius/ccw stand. Added
        // unrounded (V4.26 facingexactcoord:
        // any re-round here would reintroduce the coord
        // perturbation the exact emission removed, on
        // every placed plan).
        if (L.est.facing_outlines_mm !== undefined) {
          L.est = {
            ...L.est,
            facing_outlines_mm: L.est.facing_outlines_mm.map((outline) =>
              outline.map((s) => {
                if (s[0] === 0) {
                  const a = pt(s[1], s[2]);
                  const b = pt(s[3], s[4]);
                  return [0, a[0], a[1], b[0], b[1]] as typeof s;
                }
                const c = pt(s[1], s[2]);
                const dRot = (rot * Math.PI) / 180;
                return [
                  1, c[0], c[1], s[3], s[4] + dRot, s[5] + dRot, s[6],
                ] as typeof s;
              }),
            ),
          };
        }
        // The outer outline is absolute XY too
        // (v426outlinethread): the planner builds neighbour
        // keep-outs from outline_segs in sheet frame —
        // untranslated outlines would cap (or fail to cap)
        // against local-frame phantom neighbours.
        if (L.est.outline_segs !== undefined) {
          L.est = {
            ...L.est,
            outline_segs: T !== null
              ? transformOutlineSegs(L.est.outline_segs, T)
              : translateOutlineSegs(L.est.outline_segs, dx, dy),
          };
        }
        // Pinched through-cut wire outlines are absolute XY
        // too (v426tabbedlobesplit) — the estimator offsets
        // them for lobe perimeters (translation-invariant,
        // but the record stays in sheet frame like every
        // other outline record).
        if (L.est.loop_outlines !== undefined) {
          L.est = {
            ...L.est,
            loop_outlines: L.est.loop_outlines.map((o) =>
              o === null
                ? null
                : T !== null
                  ? transformOutlineSegs([o], T)[0]!
                  : translateOutlineSegs([o], dx, dy)[0]!,
            ),
          };
        }
        // The per-contour profile anchors are absolute XY too
        // (v426outlinemultiloopcap): the planner caps each
        // contour's lead-in from its anchor in sheet frame —
        // untranslated anchors would cap against local-frame
        // phantom positions. Outward units rotate with a
        // pack rotation, never translate.
        if (L.est.profile_anchors !== undefined) {
          L.est = {
            ...L.est,
            profile_anchors: T !== null
              ? transformProfileAnchors(L.est.profile_anchors, T)
              : translateProfileAnchors(
                  L.est.profile_anchors,
                  dx,
                  dy,
                ),
          };
        }
        // The through-cut wires' starts are absolute XY too
        // (V4.24 E3 entry/exit redesign): the classifier emits
        // loops[].start_mm in the local frame, and E3 reads the
        // first/last wire's placed starts — untranslated starts
        // price the travel from the wrong frame (the kookabus
        // through-cut would price from local starts 205 mm off).
        // The F6 path/ret pricing is translation-invariant
        // (relative distances), so the translation does not
        // change it.
        if (L.est.loops !== undefined) {
          L.est = {
            ...L.est,
            loops: L.est.loops.map((r) => ({
              ...r,
              // Unrounded shift (V4.26
              // profilepocketislandanchor3dp), like the
              // other anchor surfaces; the offset direction
              // rotates with a pack rotation.
              start_mm: pt(r.start_mm[0], r.start_mm[1]),
              ...(T !== null && r.offset_mm !== undefined
                ? { offset_mm: T.direction(r.offset_mm[0], r.offset_mm[1]) }
                : {}),
            })),
          };
        }
        // The pocket rings' starts are absolute XY too (V4.24
        // E3 entry/exit redesign): E3 reads rings[0]/rings[last]
        // for the pocket's entry/exit. The outward normals
        // rotate with a pack rotation (transformLoopRings).
        // The island loop's own bbox (v426loopislandattr) and
        // each ring's notch bboxes are absolute XY too — the
        // ring notches never shifted before
        // nestedbboxsanitize (local frame beside the shifted
        // est-level notches).
        if (L.est.loop_rings !== undefined) {
          L.est = {
            ...L.est,
            loop_rings: T !== null
              ? transformLoopRings(L.est.loop_rings, T)
              : translateLoopRings(L.est.loop_rings, dx, dy),
          };
        }
        if (Array.isArray(L.est.child_outers)) {
          L.est = {
            ...L.est,
            child_outers: T !== null
              ? transformChildOuters(L.est.child_outers, T)
              : translateChildOuters(L.est.child_outers, dx, dy),
          };
        }
        // The finish layer's NURBS poles are absolute XY too
        // (V4.15): translate them by the same (dx, dy)
        // exact, like the surface bbox with them (V4.26
        // finishsculptedexact bbox; v426surfacepolesexact
        // poles: classify emits the kernel poles exact,
        // and the 3 dp copy perturbed the raster metric
        // enough to drop a pass at a stepover ceil and
        // flip the raster direction near-square, while
        // the edge passes sat off the exact bbox). The
        // poles' z and the UV bounds do not move; a pack
        // rotation rotates the poles and the surface
        // normal with the part (v428pack90fix). Old 3 dp
        // records price as recorded.
        if (L.surface !== undefined) {
          const s = L.surface;
          // v426surfacebboxnan: the surface bbox translates
          // through the same sanitize as the est bbox above
          // (exact shift, hostile box/shift drops) instead of
          // shifting raw — a NaN box propagated into the
          // sheet frame and admitted through the fit gate.
          // A dropped box drops the surface record with it
          // (the footprint is unproven), so the finish layer
          // refuses at the gate / stored read; a legit shift
          // is byte-identical to the raw translation.
          const moved = T !== null
            ? transformBboxMm(s.bbox, T, true)
            : translateBboxMm(s.bbox, dx, dy, true);
          if (moved === undefined) {
            delete L.surface;
          } else {
            L.surface = {
              ...s,
              ...(T !== null
                ? {
                    normal: (() => {
                      const [nx, ny] = T.direction(s.normal.x, s.normal.y);
                      return { x: nx, y: ny, z: s.normal.z };
                    })(),
                  }
                : {}),
              nurbs: {
                ...s.nurbs,
                poles: s.nurbs.poles.map((row) =>
                  row.map((pole) => {
                    const [x, y] = pt(pole.x, pole.y);
                    return { x, y, z: pole.z };
                  }),
                ),
              },
              bbox: moved,
            };
          }
        }
      }
      p.x_mm = pyRound(margin + pl.x, 3);
      p.y_mm = pyRound(margin + pl.y, 3);
      p.profile_tool_dia_mm = profileDias[p.name] ?? null;
      p.pack_rotate_z_deg = pl.rotate_z;
      p.rotate_z_deg = p.rotate_z_deg + pl.rotate_z;
    }
    // Move the coordinate pairs inside the flags by the
    // same placement (translation, or pack rotation —
    // v428pack90fix): runMultiPart's combined flags carry
    // sheet-frame coordinates (the final classify's), while
    // the classifier wrote local-frame ones. Only the
    // parenthesised (x.xx, y.yy) pairs move — other
    // parenthesised text (top/bottom areas, BRA-13 notes)
    // has no plain number pair and the regex leaves it
    // alone. Each coordinate keeps the decimals it was
    // written with (most are 2 dp; the POST-PROCESS
    // decision_needed face centre is 1 dp). Unprefixed
    // flags (REGISTRATION PINS, added above) have no part
    // to translate by and are skipped. One 1 dp pair stays
    // 0.1 mm off: the classifier rounds the local face
    // centre to 1 dp, losing the sub-0.05 raw value that
    // decides the sheet 1 dp boundary (eight_parts P07:
    // (473.6,31.4), not (473.6,31.3)) — a location note,
    // not a cut coordinate.
    const coordRe = /\(\s*(-?\d+\.(\d+))\s*,\s*(-?\d+\.(\d+))\s*\)/g;
    job.flags = job.flags.map((f) => {
      const m = /^\[([^\]]+)\] /.exec(f);
      if (m === null) return f;
      const d = partDxDy.get(m[1]!);
      if (d === undefined) return f;
      return f.replace(coordRe, (_whole, xs: string, xd: string, ys: string, yd: string) => {
        const [fx, fy] = d.T !== null
          ? d.T.point(Number(xs), Number(ys))
          : [Number(xs) + d.dx, Number(ys) + d.dy];
        return `(${pyFormatFixed(fx, xd.length)},${pyFormatFixed(fy, yd.length)})`;
      });
    });
  } else {
    job.layout = [];
    for (const p of job.parts) {
      p.x_mm = null;
      p.y_mm = null;
      p.profile_tool_dia_mm = null;
      p.pack_rotate_z_deg = 0;
    }
  }
  job.spacing = {
    rule: "max(gap_mm, D_A + D_B + web_min_mm)",
    edge_inset:
      "each part outline sits its own profile tool dia (the kerf) inside the usable-area boundary (the kerf runs up to the usable boundary; the margin band is the web on the outside; clamp margin carries no tool diameter)",
    gap_mm: gap,
    web_min_mm: webMin,
    pin_clearance_mm: pinClearance,
    profile_tools_from: profileToolSource,
    check: null,
  };
  job.suggested_material =
    suggestedMaterial !== null
      ? { x: suggestedMaterial.x, y: suggestedMaterial.y, thickness: suggestedMaterial.thickness }
      : null;
  // F1 slice (a): the usable area a multi-sheet split was
  // bounded by (the material's, or the bed's when no material
  // was given); the sheets record rides only when split, and
  // a re-layout that fits one sheet drops a stale record.
  const effectiveUsable = usable ?? sheetUsable;
  job.usable_area_mm =
    effectiveUsable !== null
      ? { x: pyRound(effectiveUsable[0], 3), y: pyRound(effectiveUsable[1], 3) }
      : null;
  if (sheetLayouts !== null) {
    job.sheets = sheetLayouts;
  } else {
    delete job.sheets;
  }
  job.registration_pins = twoSided ? regPins : null;
  // Flip registration (v428flipreg, F2b): a census-carrying
  // job gets its dowel-pair + fence datum + mirrored frame at
  // layout time, against the parts (clamps unknown until
  // guides finalises it). One-sided: no key, byte-identical.
  applyFlipRegistration(
    job,
    buildFlipRegistration(job, {
      pinDiameterMm: pinDia,
      pinClearanceMm: pinClearance,
      clamps: null,
      sheetMaterial: material ?? suggestedMaterial,
    }),
  );
  // Chosen-plan reuse stash (v428nestpricecost): only when
  // the final laid-out job's plan inputs fingerprint-equal
  // the priced candidate's — any divergence (placement,
  // layer transform, material, settings) drops the stash
  // and plan() recomputes exactly as before.
  if (
    pendingPricedPlan !== null &&
    opts.nestingCounterfactual !== true &&
    planInputFingerprint(job, settings, planId) ===
      pendingPricedPlan.fingerprint
  ) {
    pricedPlanStash.set(job, pendingPricedPlan);
  }
  // Common-line emit (v428commonline): measure the
  // placed outlines and emit the COMMONLINE layer, or
  // name the refusal. Scene layout scans placed pairs
  // for a one-kerf adjacency (gapped/curved controls
  // silent, partial overlap named).
  if (config.commonline_fly !== undefined) {
    if (layoutMode === "side_by_side") {
      if (commonlineCand !== null) {
        if (sheetPackings !== null) {
          job.flags.push(
            `commonline_not_flown: ${commonlineCand.a}/${commonlineCand.b} multi-sheet ` +
            `split — the shared edge cannot span sheets; separate profiles stand; ` +
            `remedy: use a larger sheet or hand-cut`,
          );
        } else {
          commonlineEmit(
            job, commonlineCand, "y",
            pairGap(commonlineCand.dia, commonlineCand.dia, gap, webMin),
          );
        }
      } else if (commonlineRefusal !== null) {
        job.flags.push(commonlineRefusal);
      }
    } else if (job.parts.length >= 2) {
      // Scene profile tools from the same pre-plan the
      // side-by-side spacing uses (BRA-20), never the
      // fit-rule maxima.
      const scenePrePlan = job.layers.length > 0
        ? planTools(job.layers, settings, partMinDims, partZTops, null, { placed: false })
        : { plans: [], error: "no layers" };
      const sceneDias: Record<string, number | null> =
        scenePrePlan.plans.length > 0
          ? planProfileTools(choosePlan(scenePrePlan.plans, planId)!)
          : {};
      let emitted = false;
      let sceneRefusal: string | null = null;
      for (let i = 0; i < job.parts.length && !emitted; i++) {
        for (let j = 0; j < job.parts.length && !emitted; j++) {
          if (i === j) continue;
          const a = job.parts[i]!;
          const b = job.parts[j]!;
          // Facing pair candidates: b right of a (axis y)
          // or b above a (axis x), gap near one kerf.
          for (const axis of ["y", "x"] as const) {
            const gapAB = axis === "y"
              ? b.stock.x_min - a.stock.x_max
              : b.stock.y_min - a.stock.y_max;
            if (gapAB < -0.05 || gapAB > 25.4) continue;
            const diaA = sceneDias[a.name] ?? profileToolDiameter(
              job.layers.filter((L) => L.part === a.name), settings,
              Math.min(a.footprint_mm[0], a.footprint_mm[1]),
            );
            const diaB = sceneDias[b.name] ?? profileToolDiameter(
              job.layers.filter((L) => L.part === b.name), settings,
              Math.min(b.footprint_mm[0], b.footprint_mm[1]),
            );
            if (diaA == null || Math.abs(gapAB - diaA) > 0.05) {
              // Near-kerf but not one kerf: named only
              // when the edges actually face/overlap.
              const overlap = axis === "y"
                ? Math.min(a.stock.y_max, b.stock.y_max) -
                  Math.max(a.stock.y_min, b.stock.y_min)
                : Math.min(a.stock.x_max, b.stock.x_max) -
                  Math.max(a.stock.x_min, b.stock.x_min);
              if (diaA != null && overlap > COMMONLINE_MIN_SHARED_MM &&
                  gapAB < diaA - 0.05 && gapAB >= 0 &&
                  commonlineRectProfile(job, a.name) &&
                  commonlineRectProfile(job, b.name)) {
                sceneRefusal ??=
                  `commonline_not_flown: ${a.name}/${b.name} kerf mismatch — placed ` +
                  `gap ${pyFormatFixed(gapAB, 2)} mm is not one kerf (${diaA} mm), ` +
                  `the profile centrelines do not coincide; remedy: place the pair ` +
                  `exactly one kerf apart or hand-cut separate profiles`;
              }
              continue;
            }
            // Shared length along the facing axis from
            // placed stocks; eligibility reuses the pair
            // check with the placed depth as footprint.
            const overlap = axis === "y"
              ? Math.min(a.stock.y_max, b.stock.y_max) -
                Math.max(a.stock.y_min, b.stock.y_min)
              : Math.min(a.stock.x_max, b.stock.x_max) -
                Math.max(a.stock.x_min, b.stock.x_min);
            const edgeA = axis === "y"
              ? a.stock.y_max - a.stock.y_min : a.stock.x_max - a.stock.x_min;
            const edgeB = axis === "y"
              ? b.stock.y_max - b.stock.y_min : b.stock.x_max - b.stock.x_min;
            if (!commonlineRectProfile(job, a.name) ||
                !commonlineRectProfile(job, b.name)) continue;
            if (overlap < Math.min(edgeA, edgeB) - 0.05 ||
                Math.abs(edgeA - edgeB) > 0.05) {
              sceneRefusal ??=
                `commonline_not_flown: ${a.name}/${b.name} facing edges ` +
                `${pyFormatFixed(edgeA, 2)} vs ${pyFormatFixed(edgeB, 2)} mm overlap ` +
                `${pyFormatFixed(overlap, 2)} mm partial-overlap at one kerf — only a ` +
                `full shared straight edge flies once; remedy: align the pair to a ` +
                `full shared edge or hand-cut separate profiles`;
              continue;
            }
            const res = commonlinePairCheck(
              job, a.name, b.name, diaA, diaB, config, settings, twoSided,
            );
            if (res === null) continue;
            if ("refusal" in res) {
              sceneRefusal ??= res.refusal;
              continue;
            }
            const cand = { ...res.candidate, shared: overlap };
            emitted = commonlineEmit(
              job, cand, axis, pairGap(cand.dia, cand.dia, gap, webMin),
            );
          }
        }
      }
      if (!emitted && sceneRefusal !== null) job.flags.push(sceneRefusal);
    }
  }
  // Counterfactual motion-pricing runs (v428nestmotion)
  // lay out a clone only to price it — never write it over
  // the real job file.
  if (opts.nestingCounterfactual !== true) writeJob(ctx.dir, job);
  return job;
}

/** plan: choose the tools and the cut order (ranked plans,
 * Plan A chosen), recording the planner's estimate — then
 * re-check the packed spacing against the chosen plan's
 * actual profile tools (BRA-16 item 6). */
export function plan(ctx: StageContext, job: Job, opts: PipelineOptions = {}): Job {
  const config = ctx.config;
  // Stored-job seam (v426producerstatsseams): plan() can run on
  // a stored/hand job that never passed layout() (the layout
  // sanitize in descriptorproducerstats), so drop hostile
  // vcarve stats here before pricing — legit/absent records
  // are byte-identical. The consumer guard in estVCarve is
  // not duplicated; this is the producer half.
  for (const L of job.layers) sanitizeVCarveStatsInPlace(L.est);
  const planId = opts.plan ?? "";
  const settings = toolplanSettings(config.toolplan, config.cut_direction, config.grain_direction, config.tool_crib, config.dogbone_relief);
  // The argument derivation (part min-dims/z-tops, B24 profile
  // caps from the packed layout or the pre-plan, B16 facing
  // fix-up against the B7 stockTop, then planTools) lives in
  // toolplan.planJobLayers — the same core replanJob() exposes
  // for stored/fresh job re-plans, so the harness recipe cannot
  // drift from the pipeline again (v424storedplan). It mutates
  // job.layers (facing fix-up), as this stage always has.
  // Chosen-plan reuse (v428nestpricecost): layout()'s
  // nesting adjudication already priced the chosen layout
  // with this same core. Reuse that result only when every
  // plan input still fingerprint-matches the priced
  // candidate (layers after the sanitize above, parts,
  // layout, material thickness, settings, plan id) — a
  // config/material/tool/layer change since layout()
  // misses and re-plans below, never stale. The stash is
  // consumed either way, so a second plan() re-plans.
  const stash = pricedPlanStash.get(job);
  pricedPlanStash.delete(job);
  const toolPlan =
    stash !== undefined &&
    planInputFingerprint(job, settings, planId) === stash.fingerprint
      ? (nestingPriceStats.chosenPlanReused += 1, stash.toolPlan)
      : planJobLayers(
          job.layers,
          job.parts,
          job.layout,
          job.material !== null ? job.material.thickness : null,
          settings,
          planId,
        );
  // Side-B program (v428sidebtoolpaths, F2c): append the
  // second setup to every candidate plan before choosing —
  // registration on side A, bottom features on side B,
  // profile last on side B with tabs. One-sided jobs are
  // untouched (byte-identical plans).
  synthesizeSideB(job, toolPlan.plans);
  // Required holder stickout (v428holder410regen), again
  // after side-B synthesis so its added tools/layers are
  // covered too (idempotent over planJobLayers' pass);
  // the chosen plan's notes flag by name below.
  const holderStickout = applyRequiredHolderStickout(
    toolPlan.plans,
    job.layers,
    job.parts,
    facingStockTopMm(
      job.material !== null ? job.material.thickness : null,
      job.layers,
      job.parts,
    ),
  );
  let chosen: ReturnType<typeof choosePlan> = null;
  if (toolPlan.plans.length > 0) {
    const chosenPlan = choosePlan(toolPlan.plans, planId)!;
    chosen = chosenPlan;
    for (const flag of holderStickoutFlags(holderStickout, chosenPlan.id)) {
      if (!job.flags.includes(flag)) job.flags.push(flag);
    }
    const order = new Map(chosenPlan.layers.map((e, idx) => [e.layer, idx]));
    job.layers.sort((a, b) => (order.get(a.layer) ?? 99) - (order.get(b.layer) ?? 99));
    job.tool_plan = { plans: toolPlan.plans, error: toolPlan.error, chosen: chosenPlan.id };
  } else {
    job.tool_plan = { plans: [], error: toolPlan.error, chosen: "" };
    job.flags.push(
      `TOOL PLAN: ${toolPlan.error} — no tool recommendations; gadget falls back to its TOOLS table`,
    );
  }

  // ---- spacing re-check (BRA-16 item 6): the layout was
  // packed from the chosen plan's profile tools (BRA-20) or
  // the fit-rule maxima — but the chosen plan is what
  // actually cuts, so verify its real profile tools against
  // the packed gaps before writing anything.
  if (job.layout.length > 0 && toolPlan.plans.length > 0 && chosen !== null) {
    const margin = job.clamp_margin_mm;
    const placements: PackPlacement[] = job.layout.map((pl) => ({
      name: pl.name,
      x: pl.x_mm - margin,
      y: pl.y_mm - margin,
      w: pl.w_mm,
      d: pl.d_mm,
      rotate_z: pl.rotate_z_deg,
    }));
    const actualDias = planProfileTools(chosen);
    const gap = job.spacing?.gap_mm ?? 10;
    const webMin = job.spacing?.web_min_mm ?? config.web_min_mm;
    // F1 slice (a): spacing/edge-inset checks are per sheet —
    // placements on different sheets share per-sheet
    // coordinates and must not be checked against each other.
    // A single-sheet job (no sheet index anywhere) is one
    // group, exactly as before.
    const bySheet = new Map<number, PackPlacement[]>();
    job.layout.forEach((pl, idx) => {
      const key = pl.sheet ?? 0;
      const group = bySheet.get(key) ?? [];
      group.push(placements[idx]!);
      bySheet.set(key, group);
    });
    const violations: string[] = [];
    const materialRaw = opts.material ?? config.material ?? null;
    const material =
      materialRaw !== null
        ? typeof materialRaw === "string"
          ? parseMaterial(materialRaw)
          : materialRaw
        : null;
    const usable = usableArea(material, margin);
    // True-shape nesting (v428trueshapenest): interlocked
    // bboxes overlap, so the bbox row check would false-fire
    // — a nested job verifies polygon separation + kerf
    // insets from the stored placed polygons instead, with
    // the chosen plan's actual tools. A hostile stored
    // polygon refuses as a fit_error, never a crash.
    if (job.nesting?.chosen === "true_shape" && job.nesting.polygons) {
      const polygons = job.nesting.polygons;
      try {
        for (const group of bySheet.values()) {
          const nestGroup: NestPlacement[] = group.map((pl) => ({
            ...pl,
            polygon: polygons[pl.name] ?? [],
          }));
          violations.push(
            ...verifyNestedSpacing(
              nestGroup, actualDias, gap, webMin,
              material !== null ? usable : null,
            ),
          );
        }
      } catch (e) {
        if (!(e instanceof PackError)) throw e;
        violations.push(e.message);
      }
    } else {
      // Common-line pair (v428commonline): the one-kerf
      // gap is by design; verifySpacing exempts exactly
      // that pair (gap must still equal the kerf).
      const clLayer = job.layers.find((L) => L.operation === "commonline");
      const clRec = clLayer?.est.commonline;
      const clPair: readonly [string, string, number] | null =
        clRec !== undefined && clRec.axis === "y"
          ? [clRec.parts[0], clRec.parts[1], clRec.tool_dia_mm]
          : null;
      for (const group of bySheet.values()) {
        violations.push(...verifySpacing(group, actualDias, gap, webMin, clPair));
      }
      if (material !== null && usable !== null) {
        for (const group of bySheet.values()) {
          violations.push(...verifyEdgeInsets(group, actualDias, usable[0], usable[1], webMin));
        }
      }
    }
    if (violations.length > 0) {
      throw new CamwiseError(
        "fit_error",
        `spacing re-check failed against plan ${chosen.id} — the packed layout does not fit ` +
          `the chosen plan's profile tools:\n${violations.join("\n")}`,
        1,
      );
    }
    if (job.spacing !== null) {
      job.spacing.check =
        `verified against plan ${chosen.id} (profile tools ` +
        Object.entries(actualDias)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([k, v]) => `${k} ${pyFormatFixed(v, 2)} mm`)
          .join(", ") +
        `)`;
    }
  }

  writeJob(ctx.dir, job);
  return job;
}

/** The job's DXF, the way mldxf_guides.main() finds it: the
 * first job.outputs entry ending in .dxf with no "/" in the
 * name, else the first *.dxf at the top of the job dir
 * (sorted). */
function findJobDxf(dir: JobDir, job: Job): string {
  for (const o of job.outputs ?? []) {
    if (o.file.endsWith(".dxf") && !o.file.includes("/")) return o.file;
  }
  const top = readdirSync(dir.root)
    .filter((f) => f.endsWith(".dxf"))
    .sort();
  if (top.length > 0) return top[0]!;
  throw new CamwiseError("guides_no_dxf", `no DXF file found in ${dir.root} — guides need the job's DXF to add the GUIDE_CLAMP layer`);
}

/** Refresh one job.outputs entry after a stage rewrote the
 * file: recompute its sha256 when the entry is recorded
 * (Python's _write_outputs rebuilds the whole list; the TS
 * stages refresh only the files they touch). */
function refreshOutputHash(job: Job, dir: JobDir, rel: string): void {
  const entry = (job.outputs ?? []).find((o) => o.file === rel);
  if (entry !== undefined && existsSync(join(dir.root, rel))) {
    entry.sha256 = sha256File(join(dir.root, rel));
  }
}

/** guides: place the clamps and prove the contact balance
 * (V3.16), recording the verdict with the numbers. The
 * machine + clamp libraries come from the stage context
 * (V4.7's CLI loads them from the home); the job DXF gains
 * the GUIDE_CLAMP layer, report.md gains the guides section,
 * and job.json gains the workholding section. manifest.json
 * is a byte-identical copy of job.json in the Python build;
 * the TS pipeline's manifest handling is V4.7's (the
 * Job↔manifest conversion), so this stage does not write it.
 * The context is deliberately the narrow slice the stage reads
 * (machine + clamps + dir) rather than the full StageContext:
 * the standalone `guides` command calls this stage on an
 * existing job dir with no kernel and no pipeline run, and the
 * pipeline passes its full StageContext (structurally
 * compatible). */
export function guides(ctx: Pick<StageContext, "machine" | "clamps" | "dir">, job: Job): Job {
  if (!ctx.machine || !ctx.clamps) {
    throw new CamwiseError(
      "guides_inputs_missing",
      "guides needs the home's machine + clamp libraries — the caller loads them (live home, or the recorded provenance on a rerun replay) and passes them in the stage context",
    );
  }
  const dxfName = findJobDxf(ctx.dir, job);
  const dxfPath = join(ctx.dir.root, dxfName);
  const dxfText = decodeDxfBytes(readFileSync(dxfPath));
  const workholding = computeGuides(job, dxfText, ctx.machine, ctx.clamps);
  job.workholding = workholding;
  // Flip registration finalised against the placed clamps
  // (v428flipreg): the layout-time pair relocates or refuses
  // by name when a clamp sits on it. One-sided: null, and the
  // DXF/report surfaces stay byte-identical.
  const flip = buildFlipRegistration(job, { clamps: workholding.clamps });
  applyFlipRegistration(job, flip);
  // Side-B registration layers (F2c) were synthesised at
  // plan time against the layout-time datum; guides may
  // have relocated the pair against the clamps — refresh
  // the layer centres so the record never names a stale
  // datum (the generator reads the final flip holes).
  if (flip !== null) {
    for (const sheet of flip.sheets) {
      if (sheet.status !== "ready") continue;
      for (const layer of job.layers) {
        if (layer.layer.startsWith("FLIP_REGISTRATION")) {
          layer.centres = sheet.registration_holes.map(
            (h) => [h.x_mm, h.y_mm] as [number, number],
          );
        }
      }
    }
  }
  writeFileSync(dxfPath, addGuideLayer(dxfText, workholding.clamps, flip), "utf-8");
  const reportPath = join(ctx.dir.root, "report.md");
  const section = guidesReportSection(workholding, flip);
  if (existsSync(reportPath)) {
    let report = replaceGuidesSection(readFileSync(reportPath, "utf-8"), section);
    if (flip !== null) {
      // The plan-time "Registration pins" line carries the
      // layout-time pair; guides may have relocated/refused it
      // against the clamps — refresh that line so the report
      // never names two different datums (v428flipreg).
      const pinLine =
        flip.status === "refused"
          ? "Registration pins: none — flip registration refused (see Flip registration below)"
          : "Registration pins (two-sided flip, mirror about the flip axis): " +
            flip.sheets
              .map(
                (s) =>
                  (flip.sheets.length > 1 ? `sheet ${s.sheet + 1} ` : "") +
                  s.registration_holes
                    .map(
                      (h) =>
                        `(${pyFormatFixed(h.x_mm, 1)}, ${pyFormatFixed(h.y_mm, 1)}) D${pyFormatFixed(h.diameter_mm, 0)}`,
                    )
                    .join(", "),
              )
              .join("; ");
      report = /^Registration pins.*$/m.test(report)
        ? report.replace(/^Registration pins.*$/m, pinLine)
        : report.replace(/\n/, `\n${pinLine}\n`);
    }
    writeFileSync(reportPath, report, "utf-8");
  } else {
    writeFileSync(reportPath, "# Workholding guides (V2.9)\n" + section, "utf-8");
  }
  refreshOutputHash(job, ctx.dir, dxfName);
  refreshOutputHash(job, ctx.dir, "report.md");
  writeJob(ctx.dir, job);
  return job;
}

/** The pipeline in order. runPipeline is the one-call form
 * the CLI uses: classify → orient → layout → plan → guides,
 * each stage persisting to the job dir. */
export const PIPELINE_ORDER = ["classify", "orient", "layout", "plan", "guides"] as const;
export type PipelineStageName = (typeof PIPELINE_ORDER)[number];

export async function runPipeline(
  ctx: StageContext,
  stepPath: string,
  opts: PipelineOptions = {},
): Promise<Job> {
  // orient() follows immediately: the light pre-pass skeleton
  // is all classify() needs to emit (v428kookabustoolpathscost).
  let job = await classify(ctx, stepPath, { ...opts, classifyPrepass: true });
  job = await orient(ctx, job, opts);
  job = layout(ctx, job, opts);
  job = plan(ctx, job, opts);
  job = guides(ctx, job);
  return job;
}
