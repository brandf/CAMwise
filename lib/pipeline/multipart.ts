// pipeline/multipart.ts — the multi-part assembly (V4.5).
//
// Faithful port of multi_part.py (739 lines): load a STEP with
// N solids, match each to a parts.json entry, run the
// orientation search up front for the parts that need it
// (BRA-17), apply each part's transform about its own bbox
// centre, bottom-align, shelf-pack side by side (BRA-16, with
// the BRA-20 plan-aware profile tools), classify each part
// through the verified classifier, and merge the per-part
// manifests / DXFs / tool plan into one job.
//
// The assembly is indivisible — search → pre-pass → pack →
// final classify → plan interleave, and the merged plan needs
// the per-part layers — so it lives here as one function,
// runMultiPart, rather than split across the V4.3 stage
// boundaries (stages.ts orient()/layout()/plan() stay stubs
// until the V4.7 CLI owns the Job assembly; the stage seam is
// a V4.6/V4.7 concern, not a V4.5 one). The classifier is the
// black-box oracle throughout: the search calls classifyStep
// in mode manifest, the pre-pass and the final classify call
// it directly — no classification logic is duplicated here.
//
// Output shape: the Python manifest.json (source_step,
// material, layout, spacing, parts, layers, flags, tool_plan),
// manifest.txt (+ manifest_plan_<id>.txt for the fallbacks),
// <stem>.dxf, report.md, and parts/<prefix>/ per-part
// artifacts (the STEP, manifest.json, manifest.txt,
// <prefix>.dxf, report.md). Mode check classifies only and
// returns a null manifest (the per-part STEPs are still
// exported). Nothing is written before the fit-or-error
// checks pass — a failed run leaves no outputs.
//
// Errors are the named CamwiseErrors: fit_error for the
// search prune, the height / footprint / pack / spacing
// failures; usage_error for a bad material spec and for the
// margin-vs-web violation. Python's multi_part.py returns 2
// for a bad material spec (its own script convention); the
// library throws usage_error (exit 1) and the V4.7 CLI maps
// it — noted in docs-v4/orient-port.md.
//
// The library never prints: the Python prints (material,
// layout, search lines, "wrote ...") are CLI UX, and the
// V4.7 CLI re-adds them from the returned manifest.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { Kernel, ShapeHandle } from "../kernel/index.ts";
import {
  pyFormatFixed,
  pyRound,
  solidBoundingBox,
  writeDxf,
  type DxfEntity,
} from "../geometry/index.ts";
import {
  CamwiseError,
  jobDirFromPath,
  type ExcludedPart,
  type LayoutPlacement,
  type MaterialSpec,
  type OrientationSearchResult,
  type PartInfo,
  type Plan,
  type ResolvedConfig,
  type RunConfig,
  type GrainConstraintRecord,
  type SheetLayout,
  type Spacing,
  type NestingMotion,
  type NestingRecord,
  type ThicknessOptions,
} from "../model/index.ts";
import {
  classifySolids,
  classifyStep,
  segmentsToDxfEntities,
  type ClassifyOptions,
  type PartManifest,
  type PartManifestLayer,
} from "./classify.ts";
import type { ClassSeg } from "../geometry/index.ts";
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
  adjudicateNesting,
  checkFitsUsable,
  checkMarginWeb,
  grainConstraintFlag,
  grainConstraintLines,
  grainConstraintRecord,
  resolvePartGrain,
  clampMarginMm,
  DEFAULT_PIN_DIAMETER_MM,
  DEFAULT_PIN_KEEP_OUT_MM,
  layoutYield,
  NEST_ROTATIONS,
  outlineSegsToPolygon,
  packNested,
  packShelf,
  packedBounds,
  pinClearanceMm,
  pinPositions,
  polygonArea,
  requiredUsableExtents,
  suggestMaterial,
  suggestedMaterialWarning,
  nestingLine,
  thicknessOptionLines,
  TOL_MM,
  usableArea,
  verifyEdgeInsets,
  verifyNestedSpacing,
  verifySpacing,
  webMinMm,
  PackError,
  type BedDims,
  type LayoutTuning,
  type NestPlacement,
  type NestRect,
  type PackPlacement,
  type PinPosition,
} from "./layout.ts";
import {
  choosePlan,
  formatToolPlanReport,
  manifestTxt,
  planJobLayers,
  planProfileTools,
  planTools,
  profileToolDiameter,
  pyStrFloat,
  stepOvercutManifestLines,
  toolplanSettings,
  zeroDepthFacingSkips,
  type PlanInputLayer,
  type ToolplanSettings,
} from "./toolplan.ts";
import { sanitizeVCarveStatsInPlace } from "./vcarve_stats_sanitize.ts";

/** One entry in parts.json's "parts" array (multi_part.py
 * parts.example.json). An entry that names any of flip_x /
 * flip_y / rotate_z_deg, or sets auto: false, is explicit and
 * skips the orientation search for that part. */
export interface PartEntry {
  label?: string;
  flip_x?: boolean;
  flip_y?: boolean;
  rotate_z_deg?: number;
  auto?: boolean;
}

/** The parsed parts.json (multi_part.py's parts_cfg). */
export interface PartsConfig extends LayoutTuning {
  align_z?: "bottom" | "scene";
  layout?: "side_by_side" | "scene";
  gap_mm?: number;
  parts?: PartEntry[];
  auto?: boolean;
  two_sided?: boolean;
  pin_diameter_mm?: number;
}

/** Options for runMultiPart. config is the resolved run
 * config (tol, toolplan, orientation penalties, and the
 * config-file material); cfgFile is the raw --config file
 * (only its pin_diameter_mm / two_sided matter here — the
 * two fields whose precedence puts the config file above
 * parts.json, which a ResolvedConfig cannot express because
 * it has the defaults baked in). material is the CLI
 * --material (string "WxDxT" or parsed); it wins over the
 * config's material for pruning and the fit checks, while the
 * search's oracle classifies against the config material —
 * Python's shape, preserved (the oracle runs
 * step_to_vcarve.py --config, never --material). */
export interface MultiPartOptions {
  config: ResolvedConfig;
  partsCfg?: PartsConfig | null;
  cfgFile?: RunConfig | null;
  material?: string | MaterialSpec | null;
  auto?: boolean;
  /** B14 (V4.25): the machine's bed, for the absurd-suggestion
   * warning on the report's Material line. Null / absent =
   * bed unknown — the bed leg is skipped, the thickness leg
   * still runs. */
  bed?: BedDims | null;
  mode?: "full" | "check" | "dxf" | "manifest";
  only?: string | null;
  minTool?: number;
  /** --plan: which plan id to write as manifest.txt
   * ("" = the fastest, A). */
  plan?: string;
  outDir: string;
  /** Internal (v428legacynesting): a counterfactual pricing
   * run for the nesting adjudication — no re-adjudication,
   * placements forced to nestingForcedPlacements (null =
   * the shelf layout), so its Plan A total is the motion
   * price of that candidate. Never set by callers. */
  nestingCounterfactual?: boolean;
  nestingForcedPlacements?: NestPlacement[] | null;
}

/** The merged job manifest (multi_part.py's manifest dict).
 * tool_plan carries "chosen" only when plans exist — the
 * Python dict gains the key after planning, and the parity
 * differ compares key sets. */
export interface MultiPartManifest {
  source_step: string;
  units: "mm";
  material: MaterialSpec | null;
  clamp_margin_mm: number;
  usable_area_mm: { x: number; y: number } | null;
  layout: LayoutPlacement[] | null;
  /** Grain constraint yield record (v428grainconstraint),
   * present only when a part is constrained. */
  grain_constraint?: GrainConstraintRecord;
  /** True-shape nesting adjudication (v428legacynesting,
   * same record as Job.nesting): present on explicit
   * opt-in (incl. shelf-stands) and when the default
   * adjudication chose nested; absent on explicit false,
   * single-part default, and default no-win — those jobs
   * stay byte-identical shelf. */
  nesting?: NestingRecord;
  spacing: Spacing;
  suggested_material: MaterialSpec | null;
  registration_pins: PinPosition[] | null;
  parts: PartInfo[];
  layers: (PartManifestLayer & { part: string })[];
  flags: string[];
  cut_order: ["drill", "pocket", "profile"];
  tool_plan: { plans: Plan[]; error: string | null; chosen?: string };
}

export interface MultiPartResult {
  /** Null in check mode (classification only, nothing
   * merged or written beyond the per-part STEPs). */
  manifest: MultiPartManifest | null;
  outDir: string;
}

/** Python's str(True/False) — the report's flip_x line. */
function pyBool(b: boolean): string {
  return b ? "True" : "False";
}

/** The deterministic solid order (multi_part.py): bbox min
 * X, Y, Z, rounded to 0.1 mm. Bbox mins are exact; centre
 * X/Y carry ~1e-12 noise that swapped the container
 * Top/Bottom when the sort keyed on centre. */
export function solidSortKey(kernel: Kernel, solid: ShapeHandle): [number, number, number] {
  const bb = solidBoundingBox(kernel, solid);
  return [pyRound(bb.xmin, 1), pyRound(bb.ymin, 1), pyRound(bb.zmin, 1)];
}

export function compareSortKey(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i++) {
    if (a[i]! !== b[i]!) return a[i]! - b[i]!;
  }
  return 0;
}

/** Prefix a part's manifest layers the way the merge does:
 * P<nn>_<label>__<layer>, part set, cut-order dependencies
 * prefixed too (they name a layer in the same part). */
function prefixLayers(
  layers: PartManifestLayer[],
  prefix: string,
): (PartManifestLayer & { part: string })[] {
  // Prefix seam (v426producerstatsseams): the spread shares
  // the est with the manifest layer — sanitize in place
  // before the copy (see classify assemble seam).
  for (const L of layers) sanitizeVCarveStatsInPlace(L.est);
  return layers.map((L) => ({
    ...L,
    layer: `${prefix}__${L.layer}`,
    part: prefix,
    ...(L.depends_on ? { depends_on: `${prefix}__${L.depends_on}` } : {}),
  }));
}

/** One prepared part (multi_part.py's prepared[] entry). */
interface PreparedPart {
  entry: PartEntry;
  label: string;
  prefix: string;
  flipX: boolean;
  flipY: boolean;
  rotZ: number;
  solid: ShapeHandle;
  search: OrientationSearch | null;
  autoSearch: OrientationSearchResult | null;
  /** The resolved part_grain axis (v428grainorient), or
   * null when unconstrained / no auto search. */
  grainAxis: "x" | "y" | null;
  footprint: [number, number];
  /** Oriented-frame bbox min — the footprint frame origin
   * the nesting polygon is measured from. */
  bboxMin: [number, number];
  height: number;
  /** Outer-outline polygon in footprint frame from the
   * profile-tool pre-pass (v428legacynesting), null when
   * no usable outline was recorded (bbox fallback, named
   * in the nesting record). */
  nestPolygon: [number, number][] | null;
  /** The pre-pass profile tool (side_by_side only); null
   * when the part has no profile layer, or scene layout
   * (no pre-pass ran). */
  profileToolDiaMm: number | null;
  placement: PackPlacement | null;
  packRotZ: number;
  /** The pre-pass manifest layers (unprefixed) — kept for
   * the fit-rule fallback only, dropped after the pre-plan. */
  preLayers: PartManifestLayer[] | null;
}

/** Classify one part STEP through the classifier in a fresh
 * temp dir, then copy the per-part artifacts it wrote into
 * the destination part dir (mirroring the per-part
 * step_to_vcarve.py subprocess, whose out dir IS the part
 * dir). The manifest comes from the return value, so it is
 * available in every mode — including dxf, which writes no
 * manifest.json. In check mode nothing is written and
 * nothing is copied. */
export async function classifyPart(
  kernel: Kernel,
  stepPath: string,
  config: ResolvedConfig,
  destPartDir: string,
  opts: ClassifyOptions,
): Promise<{ manifest: PartManifest; dxfs: Map<string, ClassSeg[]> }> {
  const tmp = mkdtempSync(join(tmpdir(), "camwise_part_"));
  try {
    const res = await classifyStep(kernel, stepPath, config, jobDirFromPath(tmp), opts);
    const manifest = res.parts[0]!;
    const dxfs = res.dxfs[0] ?? new Map<string, ClassSeg[]>();
    const stem = basename(stepPath).replace(/\.step$/i, "");
    const srcDir = join(tmp, "parts", stem);
    if (existsSync(srcDir)) {
      mkdirSync(destPartDir, { recursive: true });
      for (const f of readdirSync(srcDir)) {
        copyFileSync(join(srcDir, f), join(destPartDir, f));
      }
    }
    return { manifest, dxfs };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Classify an already-imported solid (classifyPart's twin,
 * without the STEP round-trip). The callers that just moved
 * the solid and wrote its STEP pass the in-memory solid:
 * re-importing the written STEP would flip 1-ULP sampled-area
 * picks (pre-fuse, the profile-face pick; that pick is the
 * fuse-failure fallback now, other sampled quantities keep
 * the sensitivity — see classifySolids). `stepPath`
 * is the on-disk STEP the solid was written to — it names
 * the part and supplies source_step / its sha256. */
export async function classifySolidPart(
  kernel: Kernel,
  solid: ShapeHandle,
  stepPath: string,
  config: ResolvedConfig,
  destPartDir: string,
  opts: ClassifyOptions,
): Promise<{ manifest: PartManifest; dxfs: Map<string, ClassSeg[]> }> {
  const tmp = mkdtempSync(join(tmpdir(), "camwise_part_"));
  try {
    const res = await classifySolids(kernel, [solid], stepPath, config, jobDirFromPath(tmp), opts);
    const manifest = res.parts[0]!;
    const dxfs = res.dxfs[0] ?? new Map<string, ClassSeg[]>();
    const stem = basename(stepPath).replace(/\.step$/i, "");
    const srcDir = join(tmp, "parts", stem);
    if (existsSync(srcDir)) {
      mkdirSync(destPartDir, { recursive: true });
      for (const f of readdirSync(srcDir)) {
        copyFileSync(join(srcDir, f), join(destPartDir, f));
      }
    }
    return { manifest, dxfs };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Sync the merged DXF's facing layers with the job layers
 * after the facing fix-up (multi_part.py: the DXF outline is
 * the same — only the depths change). For each facing layer
 * the job now has but the DXF lacks (the fix-up ADDED it —
 * the per-part stock was no thicker than the part), copy the
 * part's PROFILE_THRU entities under the facing name; for
 * each facing layer the DXF has but the job dropped (the
 * fix-up removed it — no excess in the merged stock), delete
 * its entities. The common case needs neither: the per-part
 * classifier already emitted the facing outline. Mutates the
 * entity list and layer-name list in place. */
export function syncFacingDxf(
  ents: DxfEntity[],
  layerNames: string[],
  wantedFacingLayers: string[],
): void {
  const wanted = new Set(wantedFacingLayers);
  for (let i = ents.length - 1; i >= 0; i--) {
    const e = ents[i]!;
    if (e.layer.endsWith("__FACING") && !wanted.has(e.layer)) ents.splice(i, 1);
  }
  for (let i = layerNames.length - 1; i >= 0; i--) {
    if (layerNames[i]!.endsWith("__FACING") && !wanted.has(layerNames[i]!)) layerNames.splice(i, 1);
  }
  for (const fl of wantedFacingLayers) {
    if (layerNames.includes(fl)) continue;
    const profName = `${fl.slice(0, -"__FACING".length)}__PROFILE_THRU`;
    const copies = ents.filter((e) => e.layer === profName);
    if (!copies.length) continue;
    for (const e of copies) ents.push({ ...e, layer: fl });
    layerNames.push(fl);
  }
}

/** The multi-part assembly (multi_part.py main(), minus the
 * CLI: the caller owns the kernel, the config resolution,
 * and the parts.json parsing). Returns the merged manifest
 * (null in check mode) and the out dir. */
export async function runMultiPart(
  kernel: Kernel,
  stepPath: string,
  opts: MultiPartOptions,
): Promise<MultiPartResult> {
  const config = opts.config;
  const partsCfg = opts.partsCfg ?? null;
  const cfgFile = opts.cfgFile ?? null;
  const partEntries = partsCfg?.parts ?? [];
  const alignZ = partsCfg?.align_z ?? "bottom";
  const layout = partsCfg?.layout ?? "side_by_side";
  const gap = partsCfg?.gap_mm ?? 10;
  const autoMode = Boolean(opts.auto || partsCfg?.auto);
  const mode = opts.mode ?? "full";
  const only = opts.only ?? config.only ?? "";
  const minTool = opts.minTool ?? config.min_tool_mm;
  const planId = opts.plan ?? "";
  const outDir = opts.outDir;
  // True-shape nesting flag (v428legacynesting): the legacy
  // assembly reads the same tri-state the stages do — a
  // malformed value refuses by name (config-validate's
  // wording; a direct library caller bypasses the file
  // validator), never truthiness-coerced into a layout.
  if (
    config.true_shape_nesting !== undefined &&
    typeof config.true_shape_nesting !== "boolean"
  ) {
    throw new CamwiseError(
      "usage_error",
      `true_shape_nesting_invalid: 'true_shape_nesting' must be true/false, ` +
        `got ${JSON.stringify(config.true_shape_nesting)}`,
      1,
    );
  }
  // Scene layout keeps scene XY by definition — there is
  // no pack to nest. An explicit opt-in there refuses by
  // name instead of silently keeping scene placement; the
  // default (absent key) stays byte-identical scene.
  if (config.true_shape_nesting === true && layout !== "side_by_side") {
    throw new CamwiseError(
      "fit_error",
      `true_shape_nesting_scene_unsupported: true_shape_nesting is set but ` +
        `layout is "${layout}" (scene XY is kept as placed, nothing packs) — ` +
        `drop the flag or use side_by_side layout`,
      1,
    );
  }
  const stem = basename(stepPath).replace(/\.step$/i, "");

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

  // Layout scalars (BRA-16): parts.json wins, then the
  // resolved config, then the defaults (layout.py).
  const margin = clampMarginMm(config.clamp_margin_mm, partsCfg);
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

  // The search's oracle: classifyStep in mode manifest, with
  // the run's min-tool / only and max-drill 20.0 baked in
  // (orient_search.py passes --max-drill 20.0 explicitly —
  // the search's default, never the config's). The oracle
  // classifies against the config material (config.material
  // inside the resolved config), not the search material —
  // Python runs the classifier with --config, never
  // --material.
  const oracle: SearchOracle = async (oracleStepPath, dir) => {
    const res = await classifyStep(kernel, oracleStepPath, config, dir, {
      mode: "manifest",
      minTool,
      maxDrill: 20.0,
      only,
    });
    return res.parts[0]!;
  };

  // Load the STEP and sort the solids deterministically.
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
  const sortedSolids = [...solids].sort((a, b) =>
    compareSortKey(solidSortKey(kernel, a), solidSortKey(kernel, b)),
  );

  // Orientation search up front (BRA-17), before any layout:
  // a material prune failure fails the whole run before any
  // part is classified, and the footprint sort below uses the
  // CHOSEN orientation's footprint. Explicit parts.json
  // entries skip the search for that part.
  const items: {
    solid: ShapeHandle;
    search: OrientationSearch | null;
    grainAxis: "x" | "y" | null;
  }[] = sortedSolids.map((s) => ({ solid: s, search: null, grainAxis: null }));
  if (autoMode && config.part_grain !== undefined) {
    // Grain constraint in the search (v428grainorient):
    // resolve patterns against the PRE-search identity
    // (bbox-min order position, entry label when given) —
    // final numbers are footprint-area order after the
    // search. The axis rides the item through the renumber
    // so the part oriented grain-legal is the part packed
    // grain-held; unmatched/conflicting patterns refuse
    // here by the same names layout used.
    const identities = items.map((_, idx) => {
      const label =
        partEntries[idx]?.label ?? `P${String(idx + 1).padStart(2, "0")}`;
      return { name: `P${String(idx + 1).padStart(2, "0")}_${label}`, label };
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
      const entry = partEntries[idx] ?? {};
      const explicit =
        "flip_x" in entry || "flip_y" in entry || "rotate_z_deg" in entry || entry.auto === false;
      if (explicit) continue;
      const res = await searchOrientations(kernel, items[idx]!.solid, { config, material, oracle, partGrain: items[idx]!.grainAxis });
      if (res.error !== null) {
        throw new CamwiseError("fit_error", `[part ${idx + 1}] orientation search: ${res.error}`, 1);
      }
      items[idx] = { solid: items[idx]!.solid, search: res, grainAxis: items[idx]!.grainAxis };
    }
  }
  if (autoMode && partEntries.length === 0) {
    // Sort by footprint area AFTER the search (largest first)
    // so the side-by-side row packs tidily. Only when there
    // are no explicit part entries — re-sorting would
    // mismatch entries to parts.
    const footprintArea = (item: { solid: ShapeHandle; search: OrientationSearch | null }): number => {
      const s = item.search?.bestSolid ?? item.solid;
      const bb = solidBoundingBox(kernel, s);
      return (bb.xmax - bb.xmin) * (bb.ymax - bb.ymin);
    };
    items.sort((a, b) => footprintArea(b) - footprintArea(a));
  }

  // ---- prepare phase (BRA-16): apply the orientation
  // search result + the part's own transform, then measure
  // the footprint and height. NOTHING is classified or
  // written yet, so a fit-or-error failure here fails the run
  // before any output exists.
  const prepared: PreparedPart[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    const entry = partEntries[i] ?? {};
    const label = entry.label ?? `P${String(i + 1).padStart(2, "0")}`;
    const prefix = `P${String(i + 1).padStart(2, "0")}_${label}`;
    const flipX = entry.flip_x ?? false;
    const flipY = entry.flip_y ?? false;
    const rotZ = entry.rotate_z_deg ?? 0;

    let solid = item.solid;
    let autoSearch: OrientationSearchResult | null = null;
    if (item.search !== null) {
      autoSearch = toOrientationSearchResult(item.search);
      solid = item.search.bestSolid!;
    }
    if (flipX) solid = rotateAboutCentre(kernel, solid, { x: 1, y: 0, z: 0 }, 180);
    if (flipY) solid = rotateAboutCentre(kernel, solid, { x: 0, y: 1, z: 0 }, 180);
    if (rotZ) solid = rotateAboutCentre(kernel, solid, { x: 0, y: 0, z: 1 }, rotZ);
    const bb = solidBoundingBox(kernel, solid);
    const fw = bb.xmax - bb.xmin;
    const fd = bb.ymax - bb.ymin;
    const height = bb.zmax - bb.zmin;
    if (material !== null && height > material.thickness + TOL_MM) {
      throw new CamwiseError(
        "fit_error",
        `part ${prefix} height ${pyFormatFixed(height, 2)} mm > material thickness ` +
          `${pyFormatFixed(material.thickness, 2)} mm ` +
          `(overshoot ${pyFormatFixed(height - material.thickness, 2)} mm) — ` +
          `no orientation / fit for this material`,
        1,
      );
    }
    if (usable !== null) {
      try {
        checkFitsUsable(prefix, fw, fd, usable[0], usable[1]);
      } catch (e) {
        if (e instanceof PackError) throw new CamwiseError("fit_error", e.message, 1);
        throw e;
      }
    }
    prepared.push({
      entry,
      label,
      prefix,
      flipX,
      flipY,
      rotZ,
      solid,
      search: item.search,
      autoSearch,
      grainAxis: item.grainAxis,
      footprint: [fw, fd],
      bboxMin: [bb.xmin, bb.ymin],
      height,
      nestPolygon: null,
      profileToolDiaMm: null,
      placement: null,
      packRotZ: 0,
      preLayers: null,
    });
  }

  const settings: ToolplanSettings = toolplanSettings(config.toolplan, config.cut_direction, config.grain_direction, config.tool_crib, config.dogbone_relief);
  const partMinDims: Record<string, number> = Object.fromEntries(
    prepared.map((p) => [p.prefix, Math.min(...p.footprint)]),
  );

  // ---- profile tools first (BRA-16 spacing, BRA-20
  // plan-aware): classify each part once at the origin
  // (manifest only) so the packer knows the profile endmill
  // diameter before placing anything. Only needed for
  // side-by-side packing; scene layout keeps scene XY and
  // needs no gaps.
  let profileToolSource: string | null = null;
  let profileDias: Record<string, number | null> = {};
  if (layout === "side_by_side") {
    const preTmp = mkdtempSync(join(tmpdir(), "camwise_profile_tools_"));
    try {
      const preLayers: (PartManifestLayer & { part: string })[] = [];
      const preZTops: Record<string, number> = {};
      for (const p of prepared) {
        const stepPathTmp = join(preTmp, `${p.prefix}.step`);
        writeFileSync(stepPathTmp, kernel.exportStep(p.solid));
        const preOut = join(preTmp, `${p.prefix}_out`);
        mkdirSync(preOut, { recursive: true });
        let preMan: PartManifest;
        try {
          preMan = (await classifyStep(kernel, stepPathTmp, config, jobDirFromPath(preOut), {
            mode: "manifest",
            minTool,
            only,
          })).parts[0]!;
        } catch (e) {
          // The pre-pass failure names the part (Python
          // returns the subprocess's exit code with its
          // output); the library throws the classifier's
          // named error with the part attached.
          if (e instanceof CamwiseError) {
            throw new CamwiseError(
              e.errorName,
              `profile-tool pre-pass failed for ${p.prefix}: ${e.message}`,
              e.exitCode,
            );
          }
          throw e;
        }
        preZTops[p.prefix] = preMan.z_top;
        preLayers.push(...prefixLayers(preMan.layers, p.prefix));
        p.preLayers = preMan.layers;
        // Nesting polygon (v428legacynesting): the profile
        // layer's largest outline loop, footprint frame —
        // the same derivation stages.layout runs on the
        // job layers. No usable outline / out-of-footprint
        // outline = bbox fallback, named in the record.
        const profLayer = preMan.layers.find(
          (L) => L.operation === "profile" &&
            Array.isArray(L.est.outline_segs) && L.est.outline_segs.length > 0,
        );
        if (profLayer !== undefined) {
          let bestPoly: [number, number][] | null = null;
          for (const loop of profLayer.est.outline_segs!) {
            const poly = outlineSegsToPolygon(loop);
            if (poly !== null &&
                (bestPoly === null || polygonArea(poly) > polygonArea(bestPoly))) {
              bestPoly = poly;
            }
          }
          if (bestPoly !== null) {
            const poly = bestPoly.map(
              ([x, y]) => [x - p.bboxMin[0], y - p.bboxMin[1]] as [number, number],
            );
            const xs = poly.map(([x]) => x);
            const ys = poly.map(([, y]) => y);
            const tol = 0.5;
            if (
              Math.min(...xs) >= -tol && Math.min(...ys) >= -tol &&
              Math.max(...xs) <= p.footprint[0] + tol &&
              Math.max(...ys) <= p.footprint[1] + tol
            ) {
              p.nestPolygon = poly;
            }
          }
        }
      }
      const prePlan =
        preLayers.length > 0
          ? // Pre-layout pre-plan (parts classified at the
          // origin): outline cap gated off (v426outlinethread).
          planTools(preLayers, settings, partMinDims, preZTops, null, { placed: false })
          : { plans: [], error: "no layers" };
      if (prePlan.plans.length > 0) {
        const chosenPre = choosePlan(prePlan.plans, planId)!;
        profileDias = planProfileTools(chosenPre);
        for (const p of prepared) {
          if (!(p.prefix in profileDias)) profileDias[p.prefix] = null;
        }
        profileToolSource = `plan ${chosenPre.id}`;
      } else {
        for (const p of prepared) {
          profileDias[p.prefix] = profileToolDiameter(p.preLayers ?? [], settings, Math.min(...p.footprint));
        }
        profileToolSource = "fit-rule maxima (no merged plan)";
      }
    } finally {
      rmSync(preTmp, { recursive: true, force: true });
    }
    for (const p of prepared) {
      p.profileToolDiaMm = profileDias[p.prefix] ?? null;
      p.preLayers = null;
    }
  }

  // ---- pack phase (BRA-16): shelf packing inside the usable
  // area (material minus clamp margin). Unbounded when no
  // material is given: a single row, exactly the old
  // behaviour, so the regressions do not move.
  // Grain constraint (v428grainconstraint): resolve patterns
  // against the prepared parts; refusals named, empty map =
  // unconstrained byte-identical. When the auto search
  // carried resolved axes (v428grainorient), the carried
  // set is the constrained set — re-resolving against final
  // names would constrain a second, renumbered part.
  let grainByPart: Map<string, "x" | "y">;
  const carried = prepared.filter((p) => p.grainAxis !== null);
  if (carried.length > 0) {
    grainByPart = new Map(carried.map((p) => [p.prefix, p.grainAxis!]));
  } else {
    try {
      grainByPart = resolvePartGrain(
        config.part_grain,
        prepared.map((p) => ({ name: p.prefix, label: p.label })),
        config.grain_direction,
      );
    } catch (e) {
      if (e instanceof PackError) throw new CamwiseError("fit_error", e.message, 1);
      throw e;
    }
  }
  let grainRecord: GrainConstraintRecord | null = null;
  let nestingRecord: NestingRecord | null = null;
  let placements: PackPlacement[] | null = null;
  if (layout === "side_by_side") {
    const rects = prepared.map((p) => ({
      name: p.prefix,
      w: p.footprint[0],
      d: p.footprint[1],
      tool_dia: profileDias[p.prefix] ?? null,
      grain: grainByPart.get(p.prefix) ?? null,
    }));
    try {
      placements = packShelf(
        rects,
        gap,
        usable !== null ? usable[0] : null,
        usable !== null ? usable[1] : null,
        webMin,
      );
    } catch (e) {
      if (e instanceof PackError) throw new CamwiseError("fit_error", e.message, 1);
      throw e;
    }
    const shelfPlacements = placements;
    // Grain counterfactual retained so the record can be
    // recomputed if nesting replaces the shelf layout.
    let grainUnconstrainedSheets: PackPlacement[][] | null = null;
    if (grainByPart.size > 0) {
      try {
        grainUnconstrainedSheets = [
          packShelf(
            rects.map((r) => ({ ...r, grain: null })),
            gap,
            usable !== null ? usable[0] : null,
            usable !== null ? usable[1] : null,
            webMin,
          ),
        ];
      } catch (e) {
        if (!(e instanceof PackError)) throw e;
      }
      grainRecord = grainConstraintRecord(
        grainByPart, [placements], grainUnconstrainedSheets, profileDias, webMin,
      );
    }
    if (opts.nestingCounterfactual === true) {
      // Pricing run: adopt the forced candidate exactly
      // (null = shelf, already placed above).
      if (opts.nestingForcedPlacements) {
        placements = opts.nestingForcedPlacements;
        if (grainByPart.size > 0) {
          grainRecord = grainConstraintRecord(
            grainByPart, [placements], grainUnconstrainedSheets, profileDias, webMin,
          );
        }
      }
    } else if (
      config.true_shape_nesting !== false &&
      (config.true_shape_nesting === true || prepared.length >= 2)
    ) {
      // True-shape nesting adjudication (v428legacynesting):
      // the same NEb/NEc/NEd semantics stages.layout runs —
      // explicit false never reaches here (shelf above,
      // byte-identical, no record); explicit true records
      // always; absent adjudicates by default on multi-part
      // jobs with record+flag only when nested is chosen.
      // Reuses packNested + adjudicateNesting, no second
      // nester; grain-constrained parts nest 0/180 only
      // (packNested holds it). The legacy assembly has no
      // multi-sheet split, so both candidates are one
      // sheet bounded by the usable area, else shelf's own
      // required extents.
      const nestingDefaulted = config.true_shape_nesting === undefined;
      const bboxFallback: string[] = [];
      const nestRects: NestRect[] = prepared.map((p) => {
        const base: NestRect = {
          name: p.prefix,
          w: p.footprint[0],
          d: p.footprint[1],
          tool_dia: profileDias[p.prefix] ?? null,
          grain: grainByPart.get(p.prefix) ?? null,
        };
        if (p.nestPolygon === null) {
          bboxFallback.push(p.prefix);
          return base;
        }
        return { ...base, polygon: p.nestPolygon };
      });
      const shelfYield = layoutYield([shelfPlacements], nestRects, profileDias, webMin);
      const reqArea = (pl: PackPlacement[]) => {
        const [w, d] = requiredUsableExtents(pl, profileDias, webMin);
        return w * d;
      };
      const shelfReqArea = reqArea(shelfPlacements);
      const bound: [number, number] =
        usable ?? requiredUsableExtents(shelfPlacements, profileDias, webMin);
      let nestedPlacements: NestPlacement[] | null = null;
      let nestError: string | null = null;
      try {
        nestedPlacements = packNested(nestRects, gap, bound[0], bound[1], webMin);
      } catch (e) {
        if (!(e instanceof PackError)) throw e;
        nestError = e.message;
      }
      const nestedYield =
        nestedPlacements !== null
          ? layoutYield([nestedPlacements], nestRects, profileDias, webMin)
          : null;
      const nestedReqArea =
        nestedPlacements !== null ? reqArea(nestedPlacements) : null;
      // Motion pricing (NEd): both candidates priced
      // counterfactually through this same assembly forced
      // shelf / forced nested into scratch dirs, so the
      // Plan A seconds are the totals the flown legacy job
      // carries. Any failure names motion_unavailable and
      // adjudication falls back to the area criterion —
      // never an invented motion number.
      let motion: NestingMotion | null = null;
      let motionUnavailable: string | null = null;
      let verdict: ReturnType<typeof adjudicateNesting> | null = null;
      if (nestedPlacements !== null && nestedYield !== null && nestedReqArea !== null) {
        const priceCandidate = async (
          forced: NestPlacement[] | null,
        ): Promise<number | null> => {
          const tmp = mkdtempSync(join(tmpdir(), "camwise_nest_cf_"));
          try {
            const res = await runMultiPart(kernel, stepPath, {
              ...opts,
              config: { ...config, true_shape_nesting: forced !== null },
              mode: "manifest",
              outDir: tmp,
              nestingCounterfactual: true,
              nestingForcedPlacements: forced,
            });
            const tp = res.manifest?.tool_plan;
            if (!tp || tp.plans.length === 0) return null;
            const chosenPlan = choosePlan(tp.plans, planId);
            return chosenPlan === null
              ? null
              : chosenPlan.cutting_seconds + chosenPlan.change_seconds;
          } finally {
            rmSync(tmp, { recursive: true, force: true });
          }
        };
        try {
          const shelfSeconds = await priceCandidate(null);
          const nestedSeconds =
            shelfSeconds === null ? null : await priceCandidate(nestedPlacements);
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
                "(forced shelf/nested legacy assembly into scratch)",
            };
          }
        } catch (e) {
          motionUnavailable =
            `counterfactual pricing failed (${e instanceof Error ? e.message : String(e)})`;
          motion = null;
          verdict = null;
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
      const chooseNested = verdict !== null && verdict.chooseNested;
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
        : nestedPlacements === null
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
      if (!(nestingDefaulted && !chooseNested)) {
        nestingRecord = {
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
      if (chooseNested && nestedPlacements !== null) {
        const byName = new Map(nestedPlacements.map((pl) => [pl.name, pl]));
        placements = prepared.map((p) => byName.get(p.prefix)!);
        nestingRecord!.polygons = Object.fromEntries(
          nestedPlacements.map((pl) => [pl.name, pl.polygon]),
        );
        if (grainByPart.size > 0) {
          grainRecord = grainConstraintRecord(
            grainByPart, [placements], grainUnconstrainedSheets, profileDias, webMin,
          );
        }
      }
    }
    for (let i = 0; i < prepared.length; i++) {
      prepared[i]!.placement = placements[i]!;
      prepared[i]!.packRotZ = placements[i]!.rotate_z;
    }
  } else {
    // layout == "scene": keep scene XY; check the union fits.
    for (const p of prepared) {
      p.placement = null;
      p.packRotZ = 0;
    }
    // Grain constraint in scene (mirrors stages.layout): a
    // constrained part placed off the grain axis refuses by
    // name; honored as placed, the yield delta is zero by
    // construction and recorded, not hidden.
    if (grainByPart.size > 0) {
      for (const p of prepared) {
        if (!grainByPart.has(p.prefix)) continue;
        const rot = ((p.rotZ % 180) + 180) % 180;
        if (rot > 1e-9 && Math.abs(rot - 180) > 1e-9) {
          throw new CamwiseError(
            "fit_error",
            `grain_constraint_conflict: ${p.prefix} grain ${grainByPart.get(p.prefix)} but scene layout ` +
              `places it at rotate_z ${p.rotZ} degrees, off the grain axis — ` +
              `align the part or drop the constraint`,
            1,
          );
        }
      }
    }
    const bbs = prepared.map((p) => solidBoundingBox(kernel, p.solid));
    const uw = Math.max(...bbs.map((b) => b.xmax)) - Math.min(...bbs.map((b) => b.xmin));
    const ud = Math.max(...bbs.map((b) => b.ymax)) - Math.min(...bbs.map((b) => b.ymin));
    if (usable !== null) {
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
      const area = pyRound(uw * ud, 3);
      grainRecord = {
        axis: [...grainByPart.values()][0]!,
        parts: [...grainByPart.entries()].map(([name, grain]) => ({ name, grain })),
        constrained: { sheets: 1, required_area_mm2: area },
        unconstrained: { sheets: 1, required_area_mm2: area },
        delta_area_mm2: 0,
        delta_pct: 0,
      };
    }
  }

  // Suggested size when none was given (BRA-16): required
  // usable extents (parts + kerf) + clamp margin, rounded up
  // to the next 10 mm.
  let suggestedMaterial: MaterialSpec | null = null;
  if (material === null && placements !== null) {
    const [reqW, reqD] = requiredUsableExtents(placements, profileDias, webMin);
    const maxH = Math.max(0, ...prepared.map((p) => p.height));
    suggestedMaterial = suggestMaterial(reqW, reqD, maxH, margin);
  }

  // Registration pins (BRA-16 interface for BRA-13):
  // two-sided jobs only; positions are a reservation recorded
  // in the manifest, not a cut feature yet.
  let regPins: PinPosition[] = [];
  let pinNote: string | null = null;
  if (twoSided) {
    if (placements !== null) {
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

  const outdir = outDir;
  mkdirSync(outdir, { recursive: true });
  const partsDir = join(outdir, "parts");
  mkdirSync(partsDir, { recursive: true });

  const combinedLayers: (PartManifestLayer & { part: string })[] = [];
  const combinedFlags: string[] = [];
  const partsOut: PartInfo[] = [];
  const mergedEnts: DxfEntity[] = [];
  const mergedLayerNames: string[] = [];

  for (let i = 0; i < prepared.length; i++) {
    const p = prepared[i]!;
    const packRotZ = p.packRotZ;
    const placement = p.placement;

    // Packing rotation (90 deg in Z to fit the row) is applied
    // to the solid before classification; it changes only the
    // footprint orientation, not the cutting. The total Z
    // rotation is recorded in the manifest.
    let s = p.solid;
    if (packRotZ) s = rotateAboutCentre(kernel, s, { x: 0, y: 0, z: 1 }, packRotZ);
    const totalRotZ = p.rotZ + packRotZ;

    // bottom-align + layout placement. The placement origin is
    // the usable area's lower-left corner (clamp margin in
    // from the sheet edge) — always, even when no material was
    // given: the DXF is written in sheet coordinates for the
    // suggested material, so the margin offset must be there
    // or the parts sit at (0,0) against the sheet edge (VCarve
    // V12.5 live test, Nov 21).
    const bb = solidBoundingBox(kernel, s);
    let dx = 0;
    let dy = 0;
    let dz = 0;
    if (alignZ === "bottom") dz = -bb.zmin;
    if (layout === "side_by_side" && placement !== null) {
      dx = margin + placement.x - bb.xmin;
      dy = margin + placement.y - bb.ymin;
    }
    if (dx !== 0 || dy !== 0 || dz !== 0) {
      // A location move (Python's moved), not a copy-transform:
      // the copy rebuild reverses the outer wire (see
      // rotateAboutCentre), and the DXF signature records it.
      s = kernel.located(s, translationMatrix(dx, dy, dz));
    }

    const partStep = join(partsDir, `${p.prefix}.step`);
    writeFileSync(partStep, kernel.exportStep(s));

    const partOutDir = join(partsDir, p.prefix);
    // Classify the in-memory moved solid, not the STEP just
    // written: the export/import round-trip flips 1-ULP
    // sampled-area picks (pre-fuse profile-face pick, now
    // fallback-only — see classifySolids).
    const { manifest: man, dxfs } = await classifySolidPart(kernel, s, partStep, config, partOutDir, {
      mode,
      minTool,
      only,
    });
    if (mode === "check") continue;

    combinedLayers.push(...prefixLayers(man.layers, p.prefix));
    combinedFlags.push(...man.flags.map((f) => `[${p.prefix}] ${f}`));
    // Sheet coordinates: placement is inside the usable area,
    // which starts one clamp margin in from the sheet edge —
    // always (see the offset above); the manifest records
    // sheet coordinates for the suggested material.
    // Quadrant pack rotation: only 90/270 swap the
    // footprint (nesting also places 180, shelf only 90).
    const fp: [number, number] =
      packRotZ === 90 || packRotZ === 270
        ? [p.footprint[1], p.footprint[0]]
        : [p.footprint[0], p.footprint[1]];
    const pOut: PartInfo = {
      name: p.prefix,
      label: p.label,
      flip_x: p.flipX,
      flip_y: p.flipY,
      rotate_z_deg: totalRotZ,
      pack_rotate_z_deg: packRotZ,
      profile_tool_dia_mm: p.profileToolDiaMm,
      x_mm: placement !== null ? pyRound(margin + placement.x, 3) : null,
      y_mm: placement !== null ? pyRound(margin + placement.y, 3) : null,
      footprint_mm: [pyRound(fp[0], 3), pyRound(fp[1], 3)],
      height_mm: pyRound(p.height, 3),
      stock: man.stock,
      z_top: man.z_top,
      layers: man.layers.map((L) => L.layer),
      holes: man.holes,
      pocket_count: man.pocket_count,
      // Second-side census (v428bottomcensus), conditional.
      ...(man.bottom_features ? { bottom_features: man.bottom_features } : {}),
      ...(p.autoSearch !== null ? { orientation_search: p.autoSearch } : {}),
      ...(p.grainAxis !== null ? { grain_axis: p.grainAxis } : {}),
    };
    partsOut.push(pOut);
    // Merge the DXF entities, renaming layers (the ezdxf
    // merge in multi_part.py, rebuilt from the classifier's
    // segment maps — no DXF reader; the converter is the
    // classifier's own, so the signature matches).
    // Entities are collected in every mode: manifest mode writes
    // no DXF, but the F13 # overcut: lines are recomputed from
    // the outlines, so the geometry must be in hand regardless.
    {
      const { ents, layerNames } = segmentsToDxfEntities(dxfs);
      for (const name of layerNames) mergedLayerNames.push(`${p.prefix}__${name}`);
      for (const e of ents) mergedEnts.push({ ...e, layer: `${p.prefix}__${e.layer}` });
    }
  }

  if (mode === "check") {
    return { manifest: null, outDir };
  }

  // ---- facing fix-up + tool planning (B16/BRA-12) on the
  // MERGED job, so tool changes are minimised across both
  // parts, not per part. The argument derivation is the shared
  // toolplan.planJobLayers core (v426multipartplan): B16 facing
  // fix-up against the B7 stockTop (the given material's
  // thickness, else the tallest part with >= 1 layer — never
  // the suggested thickness, B1, or the validator refuses the
  // job), then planTools. Multipart's caller-measured inputs
  // replace the derivations verbatim: profileCaps are the
  // pre-classify profileDias that sized the packed gaps (scene
  // layout: {} — no caps, never derived from the final layers),
  // and partMinDims are the unrounded bbox minima, not the
  // rounded footprint_mm. Per-part runs used no toolplan; their
  // layers carry the "est" inputs.
  const toolPlan = planJobLayers(
    combinedLayers,
    partsOut,
    null,
    material !== null ? material.thickness : null,
    settings,
    planId,
    { profileCaps: profileDias, partMinDims },
  );
  // The DXF follows the facing fix-up (syncFacingDxf copies a
  // new facing layer's outline from its PROFILE_THRU entities).
  // planTools never touches DXF ents or layer names, so syncing
  // here — before the chosen-plan sort below — is identical to
  // the old sync between fix-up and planning.
  const facingFix = toolPlan.facingFix;
  const mergedStockMm = toolPlan.mergedStockMm;
  if (facingFix.corrected.length || facingFix.added.length || facingFix.dropped.length) {
    syncFacingDxf(
      mergedEnts,
      mergedLayerNames,
      combinedLayers.filter((L) => L.operation === "facing").map((L) => L.layer),
    );
  }
  let chosen: Plan | null = null;
  if (toolPlan.plans.length > 0) {
    chosen = choosePlan(toolPlan.plans, planId)!;
    const order = new Map(chosen.layers.map((e, idx) => [e.layer, idx]));
    combinedLayers.sort(
      (a, b) => (order.get(a.layer) ?? 99) - (order.get(b.layer) ?? 99),
    );
  } else {
    combinedFlags.push(
      `TOOL PLAN: ${toolPlan.error} — no tool recommendations; gadget falls back to its TOOLS table`,
    );
  }

  // ---- spacing re-check (BRA-16 item 6): the layout was
  // packed from the chosen plan's profile tools (BRA-20) or
  // the fit-rule maxima — but the chosen plan is what
  // actually cuts, so verify its real profile tools against
  // the packed gaps before writing anything. Switching plans
  // changes the spacing, so this re-check runs against the
  // chosen plan.
  let spacingCheck: string | null = null;
  if (placements !== null && toolPlan.plans.length > 0 && chosen !== null) {
    const toolById = new Map(chosen.tools.map((t) => [t.id, t]));
    const actualDias: Record<string, number> = {};
    for (const e of chosen.layers) {
      if (e.operation !== "profile") continue;
      const part = e.layer.split("__", 1)[0]!;
      const d = toolById.get(e.tool_id)!.dia_mm;
      actualDias[part] = Math.max(actualDias[part] ?? 0.0, d);
    }
    // Nested layout (v428legacynesting): interlocked
    // bboxes overlap, so verify polygon separation + kerf
    // insets from the placed polygons (stages.plan's
    // re-check), not the bbox row check.
    let violations: string[];
    if (nestingRecord?.chosen === "true_shape" && nestingRecord.polygons) {
      const polygons = nestingRecord.polygons;
      try {
        violations = verifyNestedSpacing(
          placements.map((pl) => ({ ...pl, polygon: polygons[pl.name] ?? [] })),
          actualDias, gap, webMin,
          material !== null ? usable : null,
        );
      } catch (e) {
        if (!(e instanceof PackError)) throw e;
        violations = [e.message];
      }
    } else if (
      opts.nestingCounterfactual === true && opts.nestingForcedPlacements
    ) {
      // Forced-nested pricing run: same polygon re-check
      // from the forced placements themselves.
      try {
        violations = verifyNestedSpacing(
          opts.nestingForcedPlacements, actualDias, gap, webMin,
          material !== null ? usable : null,
        );
      } catch (e) {
        if (!(e instanceof PackError)) throw e;
        violations = [e.message];
      }
    } else {
      violations = verifySpacing(placements, actualDias, gap, webMin);
      if (material !== null && usable !== null) {
        violations.push(...verifyEdgeInsets(placements, actualDias, usable[0], usable[1], webMin));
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
    spacingCheck =
      `verified against plan ${chosen.id} (profile tools ` +
      Object.entries(actualDias)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => `${k} ${pyFormatFixed(v, 2)} mm`)
        .join(", ") +
      `)`;
  }

  if (pinNote !== null) {
    combinedFlags.push(`REGISTRATION PINS: ${pinNote}`);
  }

  if (grainRecord !== null) combinedFlags.push(grainConstraintFlag(grainRecord));
  if (nestingRecord !== null) combinedFlags.push(nestingLine(nestingRecord));
  const layoutOut: LayoutPlacement[] | null =
    placements !== null
      ? prepared.map((p, idx) => {
          const pl = placements![idx]!;
          const grain = grainByPart.get(p.prefix);
          return {
            name: p.prefix,
            x_mm: pyRound(margin + pl.x, 3),
            y_mm: pyRound(margin + pl.y, 3),
            w_mm: pl.w,
            d_mm: pl.d,
            rotate_z_deg: pl.rotate_z,
            profile_tool_dia_mm: profileDias[p.prefix] ?? null,
            ...(grain !== undefined ? { grain } : {}),
          };
        })
      : null;

  const spacing: Spacing = {
    rule: "max(gap_mm, D_A + D_B + web_min_mm)",
    edge_inset:
      "each part outline sits its own profile tool dia (the kerf) inside the usable-area boundary (the kerf runs up to the usable boundary; the margin band is the web on the outside; clamp margin carries no tool diameter)",
    gap_mm: gap,
    web_min_mm: webMin,
    pin_clearance_mm: pinClearance,
    profile_tools_from: profileToolSource,
    check: spacingCheck,
  };

  const toolPlanOut: MultiPartManifest["tool_plan"] = {
    plans: toolPlan.plans,
    error: toolPlan.error,
    ...(chosen !== null ? { chosen: chosen.id } : {}),
  };

  const manifest: MultiPartManifest = {
    source_step: stepPath,
    units: "mm",
    material,
    clamp_margin_mm: margin,
    usable_area_mm:
      usable !== null ? { x: pyRound(usable[0], 3), y: pyRound(usable[1], 3) } : null,
    layout: layoutOut,
    ...(grainRecord !== null ? { grain_constraint: grainRecord } : {}),
    ...(nestingRecord !== null ? { nesting: nestingRecord } : {}),
    spacing,
    suggested_material: suggestedMaterial,
    registration_pins: twoSided ? regPins : null,
    parts: partsOut,
    layers: combinedLayers,
    flags: combinedFlags,
    cut_order: ["drill", "pocket", "profile"],
    tool_plan: toolPlanOut,
  };

  if (mode === "full" || mode === "manifest") {
    writeFileSync(join(outdir, "manifest.json"), JSON.stringify(manifest, null, 2));
    if (toolPlan.plans.length > 0 && chosen !== null) {
      // B7 (M3 follow-up): a zero-depth facing is known at plan
      // time — carry its generator skip in the plan-time manifest
      // (manifestTxt's 6th parameter), or the toolpaths-time
      // rewrite adds it and the manifest changes after the plan
      // (v25 test 14 byte-identity). The detail matches the
      // generator's exactly, so the merge dedupes it.
      const genSkipped = zeroDepthFacingSkips(
        combinedLayers as PlanInputLayer[],
        mergedStockMm,
        partsOut,
      );
      writeFileSync(
        join(outdir, "manifest.txt"),
        manifestTxt(chosen, combinedLayers as PlanInputLayer[], `${stem}.dxf`, settings, combinedFlags, genSkipped, stepOvercutManifestLines(chosen, combinedLayers as PlanInputLayer[], mergedEnts)),
      );
      for (const p of toolPlan.plans) {
        if (p.id !== chosen.id) {
          writeFileSync(
            join(outdir, `manifest_plan_${p.id}.txt`),
            manifestTxt(p, combinedLayers as PlanInputLayer[], `${stem}.dxf`, settings, combinedFlags, genSkipped, stepOvercutManifestLines(p, combinedLayers as PlanInputLayer[], mergedEnts)),
          );
        }
      }
    } else {
      writeFileSync(
        join(outdir, "manifest.txt"),
        `# dxf: ${stem}.dxf\n` +
          combinedLayers
            .map(
              (L) =>
                `${L.layer}|${L.operation}|${pyFormatFixed(L.start_depth, 3)}|${pyFormatFixed(L.cut_depth, 3)}|${L.part ?? ""}`,
            )
            .join("\n") +
          "\n",
      );
    }
  }
  if (mode === "full" || mode === "dxf") {
    writeFileSync(join(outdir, `${stem}.dxf`), writeDxf(mergedEnts, mergedLayerNames));
  }
  writeFileSync(
    join(outdir, "report.md"),
    buildReport({
      stem,
      material,
      usable,
      margin,
      suggestedMaterial,
      placements,
      gap,
      webMin,
      profileToolSource,
      profileDias,
      prepared,
      spacingCheck,
      twoSided,
      regPins,
      pinNote,
      partsOut,
      toolPlan: toolPlanOut,
      combinedFlags,
      bed: opts.bed ?? null,
      grainConstraint: grainRecord,
      nesting: nestingRecord,
    }),
  );

  return { manifest, outDir };
}

/** The merged report.md (multi_part.py's report list, joined
 * with "\n" + a trailing "\n"). The first element carries its
 * own trailing newline, so the title is followed by a blank
 * line — exactly as the Python join produces it. Exported for
 * the V4.7 manifest conversion (manifest.ts), which builds
 * the merged report from the Job instead of runMultiPart's
 * internals. `prepared` is narrowed to what the report
 * reads — each part's prefix — and `toolPlan` to what
 * formatToolPlanReport reads (plans + error); callers pass
 * their wider shapes. */
export function buildReport(args: {
  stem: string;
  material: MaterialSpec | null;
  usable: [number, number] | null;
  margin: number;
  suggestedMaterial: MaterialSpec | null;
  placements: PackPlacement[] | null;
  gap: number;
  webMin: number;
  profileToolSource: string | null;
  profileDias: Record<string, number | null>;
  prepared: { prefix: string }[];
  spacingCheck: string | null;
  twoSided: boolean;
  regPins: PinPosition[];
  pinNote: string | null;
  partsOut: PartInfo[];
  toolPlan: { plans: Plan[]; error: string | null };
  combinedFlags: string[];
  /** Parts excluded for not fitting the material (B8) — the
   * named list of the rest. Absent / empty on jobs without
   * exclusions. */
  excludedParts?: ExcludedPart[];
  /** B14: the machine's bed, for the absurd-suggestion warning
   * on the Material line. Absent / null = bed unknown — the
   * bed leg is skipped, the thickness leg still runs. */
  bed?: BedDims | null;
  /** F1 slice (a): the sheet assignment on a multi-sheet job.
   * Absent / empty on a single-sheet job — the report stays
   * byte-identical. */
  sheets?: SheetLayout[];
  /** F3: both priced thickness options on a multi-thickness
   * job. Absent / null otherwise — the report stays
   * byte-identical. */
  thicknessOptions?: ThicknessOptions | null;
  /** Grain constraint (v428grainconstraint): constrained
   * parts + yield cost. Absent/null otherwise — the report
   * stays byte-identical. */
  grainConstraint?: GrainConstraintRecord | null;
  /** True-shape nesting adjudication (v428trueshapenest /
   * v428nestdefault). Absent / null on explicit-false,
   * single-part, and default no-win jobs — the report
   * stays byte-identical. */
  nesting?: NestingRecord | null;
}): string {
  const {
    stem,
    material,
    usable,
    margin,
    suggestedMaterial,
    placements,
    gap,
    webMin,
    profileToolSource,
    profileDias,
    prepared,
    spacingCheck,
    twoSided,
    regPins,
    pinNote,
    partsOut,
    toolPlan,
    combinedFlags,
    excludedParts = [],
    bed = null,
    sheets = [],
    thicknessOptions = null,
    grainConstraint = null,
    nesting = null,
  } = args;
  const report: string[] = [`# ${stem} — multi-part VCarve report\n`];
  if (material !== null && usable !== null) {
    report.push(
      `Material: ${pyFormatFixed(material.x, 1)} x ${pyFormatFixed(material.y, 1)} x ` +
        `${pyFormatFixed(material.thickness, 1)} mm; clamp margin ${pyFormatFixed(margin, 1)} mm, ` +
        `usable area ${pyFormatFixed(usable[0], 1)} x ${pyFormatFixed(usable[1], 1)} mm ` +
        `(parts sit inside the usable area, each outline its own ` +
        `profile tool (the kerf) inside the usable boundary — the kerf ` +
        `runs up to the usable boundary and the margin band is the web ` +
        `on the outside).`,
    );
  } else if (suggestedMaterial !== null) {
    report.push(
      `Material: none given — suggested ` +
        `${pyFormatFixed(suggestedMaterial.x, 0)} x ${pyFormatFixed(suggestedMaterial.y, 0)} x ` +
        `${pyFormatFixed(suggestedMaterial.thickness, 0)} mm ` +
        `(required usable — parts + kerf — + ${pyFormatFixed(margin, 0)} mm clamp margin, rounded up to 10 mm).`,
    );
    // B14: an absurd suggestion does not pass as a straight
    // suggestion — the warning names the violation and points
    // at the multi-sheet split. Null when sane, so the report
    // stays byte-identical for sane suggestions.
    const absurdWarning = suggestedMaterialWarning(suggestedMaterial, bed, sheets.length);
    if (absurdWarning !== null) report.push(absurdWarning);
  }
  if (sheets.length > 1) {
    // F1 slice (a): the split, sheet by sheet. Per-sheet
    // guides/G-code (slice b) — say so here, where the
    // operator reads before cutting.
    report.push(
      `Multi-sheet job: split across ${sheets.length} sheets, each packed within the ` +
        `usable area with its own layout (guides and G-code are per sheet — ` +
        `do not cut as one sheet):`,
    );
    for (const s of sheets) {
      report.push(
        `- Sheet ${s.index + 1}: ${pyFormatFixed(s.material.x, 0)} x ` +
          `${pyFormatFixed(s.material.y, 0)} x ${pyFormatFixed(s.material.thickness, 0)} mm — ` +
          s.parts.join(", "),
      );
    }
  }
  if (grainConstraint !== null) {
    report.push(...grainConstraintLines(grainConstraint));
  }
  if (thicknessOptions !== null) {
    // F3: both priced options where the operator reads
    // before buying stock — no silent default.
    report.push(...thicknessOptionLines(thicknessOptions));
  }
  if (nesting !== null) {
    // NEb: nested vs shelf yield + sheet count where the
    // operator approves the layout — never silently worse.
    report.push(nestingLine(nesting));
  }
  if (placements !== null) {
    const toolsTxt = prepared
      .map((p) => {
        const d = profileDias[p.prefix] ?? null;
        return d !== null ? `${p.prefix} ${pyFormatFixed(d, 2)} mm` : `${p.prefix} no profile tool`;
      })
      .join(", ");
    report.push(
      `Spacing (BRA-16 tool rule, BRA-20 plan-aware): gaps are ` +
        `max(${pyFormatFixed(gap, 1)} mm, D_A + D_B + ${pyFormatFixed(webMin, 1)} mm web); ` +
        `each part outline sits its own profile tool (the kerf) inside ` +
        `the usable boundary (the margin band is the web on the outside); ` +
        `profile tools from ${profileToolSource}: ${toolsTxt}.` +
        (spacingCheck !== null ? ` ${spacingCheck}.` : ""),
    );
  }
  if (twoSided) {
    if (regPins.length > 0) {
      report.push(
        `Registration pins (two-sided flip, mirror about the flip axis): ` +
          regPins
            .map((p) => `(${pyFormatFixed(p.x, 1)}, ${pyFormatFixed(p.y, 1)}) D${pyFormatFixed(p.diameter_mm, 0)}`)
            .join(", "),
      );
    } else if (pinNote !== null) {
      report.push(`Registration pins: none — ${pinNote}`);
    }
  }
  for (const p of partsOut) {
    const st = p.stock;
    let line =
      `- ${p.name}: stock ${pyFormatFixed(st.x_max - st.x_min, 1)} x ` +
      `${pyFormatFixed(st.y_max - st.y_min, 1)} x ${pyFormatFixed(st.thickness, 1)} mm, ` +
      `flip_x=${pyBool(p.flip_x)} rot_z=${pyStrFloat(p.rotate_z_deg)}, layers ${p.layers.length}`;
    if (p.x_mm !== null && p.y_mm !== null) {
      line += `, at (${pyFormatFixed(p.x_mm, 1)}, ${pyFormatFixed(p.y_mm, 1)})`;
    }
    if (p.orientation_search) {
      const a = p.orientation_search;
      const ranked = a.ranked.map((e) => `${e.orientation} ${pyFormatFixed(e.score, 1)}`).join("; ");
      line += ` [search: best ${a.best} (${ranked})`;
      if (a.pruned.length > 0) {
        line += `; pruned ${a.pruned.map((x) => `${x.orientation} (${x.reason})`).join("; ")}`;
      }
      line += `]`;
    }
    report.push(line);
  }
  if (excludedParts.length > 0) {
    // B8: the named list of the parts that do not fit — the
    // job above is the fitting parts only. The reason is the
    // fit failure that excluded the part.
    report.push(
      `\nExcluded parts — do not fit material ` +
        (material !== null
          ? `${pyFormatFixed(material.x, 1)} x ${pyFormatFixed(material.y, 1)} x ${pyFormatFixed(material.thickness, 1)} mm`
          : `given`) +
        ` (${excludedParts.length} part(s), not in this job — cut separately or from thicker stock):`,
    );
    for (const ex of excludedParts) {
      report.push(`- ${ex.part}: ${ex.reason}`);
    }
  }
  report.push("\nTool plan (recommendations from standard sizes — review against your VCarve library):");
  report.push(...formatToolPlanReport(toolPlan));
  report.push("\nFlags — read before cutting:");
  report.push(
    combinedFlags.length > 0 ? combinedFlags.map((f) => `- ${f}`).join("\n") : "- none",
  );
  return report.join("\n") + "\n";
}
