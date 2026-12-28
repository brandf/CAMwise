// pipeline/manifest.ts — the stages → manifest conversion
// (V4.7; re-scoped from V4.5).
//
// runPipeline's stages (classify → orient → layout → plan)
// produce a Job whose fields are sheet-frame, but whose
// per-part artifacts are LOCAL-frame: orient() writes the part
// STEPs searched + bottom-aligned, NOT placed, and layout()
// translates only the Job (stocks, holes, centres, bboxes,
// flags) — "The per-part artifacts stay local-frame — they
// describe the part STEPs, which orient() wrote unplaced; only
// the Job is sheet-frame" (stages.ts). runMultiPart's refs,
// and the Python CLI's job dirs, have the per-part artifacts
// SHEET-frame: the final classify runs on the moved solid.
//
// This module closes that seam. Given the post-plan Job, it
// re-imports each part STEP, applies the pack rotation +
// translation (the same math as runMultiPart's final loop:
// dx = margin + placement.x − bbox.xmin after rotation,
// dz = −bbox.zmin when align_z=bottom), exports the moved
// STEP back, and re-classifies the moved solid IN MEMORY
// through classifySolidPart — overwriting the per-part
// artifacts sheet-frame. (In memory, not the STEP just
// written: the export/import round-trip flips 1-ULP
// sampled-area picks (pre-fuse profile-face pick, now
// fallback-only — see classifySolids.) Then it
// cross-checks the final classify against the Job's
// translated fields (stock, layers, holes, z_top,
// pocket_count) and fails internal_error on any disagreement,
// never silently publishing a Job whose artifacts say
// something else. Finally it builds the merged top-level
// artifacts runMultiPart writes: <stem>.dxf (the prefixed
// merge, from the final segment maps), manifest.txt (+ the
// manifest_plan_<id>.txt fallbacks), and report.md (via
// buildReport).
//
// The merged artifacts are MULTI-shaped, exactly like
// runMultiPart's: one part still gets a P<nn> prefix in the
// merged DXF / manifest.txt / report. The flat single-part
// presentation (unprefixed layers, no parts/ dir) is the
// CLI assembly's job (lib/app/assemble.ts), not this
// module's — one place owns the single-part shape.
//
// Modes mirror runMultiPart: full writes everything;
// manifest writes the manifests + report, no DXF; dxf writes
// the DXFs + report, no manifests; check never reaches here
// (the plan orchestrator returns before the conversion).
// In dxf/manifest mode the per-part dir is normalized to a
// fresh runMultiPart dir first (the files the mode would not
// write are removed before the final classify), so the
// published dir matches the Python CLI's file set.
//
// This module does NOT write job.json / manifest.json: the
// stages already wrote job.json (classifyStep, layout, plan),
// and the top-level manifest.json is the assembly's
// byte-identical copy of the published job.json (assemble.ts
// rewrites both at publish). It DOES refresh job.outputs for
// the per-part files it rewrote (stages.ts refreshOutputs),
// so every intermediate job.json stays self-consistent; the
// merged top-level files join outputs at assembly time
// (assemble.ts collects the final list).

import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  writeJob,
  type Job,
  type JobDir,
  type MaterialSpec,
  type ResolvedConfig,
  type RunConfig,
} from "../model/index.ts";
import { segmentsToDxfEntities } from "./classify.ts";
import {
  buildReport,
  classifySolidPart,
  syncFacingDxf,
  type PartsConfig,
} from "./multipart.ts";
import { rotateAboutCentre, translationMatrix } from "./orient.ts";
import { refreshOutputs } from "./stages.ts";
import { type BedDims, type PinPosition } from "./layout.ts";
import {
  facingStockTopMm,
  manifestTxt,
  stepOvercutManifestLines,
  toolplanSettings,
  zeroDepthFacingSkips,
  type PlanInputLayer,
} from "./toolplan.ts";

export interface ConvertOptions {
  config: ResolvedConfig;
  /** The run's mode: full | dxf | manifest (never check). */
  mode: "full" | "dxf" | "manifest";
  minTool?: number;
  only?: string | null;
  /** --plan: which plan id manifest.txt carries
   * ("" = the fastest, A). */
  plan?: string;
  partsCfg?: PartsConfig | null;
  cfgFile?: RunConfig | null;
  /** B14 (V4.25): the machine's bed, for the absurd-suggestion
   * warning on the report's Material line. Null / absent =
   * bed unknown — the bed leg is skipped, the thickness leg
   * still runs. */
  bed?: BedDims | null;
}

export interface ConvertResult {
  stem: string;
  dxfPath: string | null;
  manifestTxtPath: string | null;
  reportPath: string;
  parts: string[];
}

/** The REGISTRATION PINS note, recovered from the Job's flags
 * (layout() records it there as `REGISTRATION PINS: <note>`
 * when the pin computation produced a note instead of pins).
 * buildReport prints it only when two-sided and no pins were
 * placed. */
function pinNoteFromFlags(flags: string[]): string | null {
  for (const f of flags) {
    if (f.startsWith("REGISTRATION PINS: ")) {
      return f.slice("REGISTRATION PINS: ".length);
    }
  }
  return null;
}

/** Cross-check one final per-part manifest against the Job's
 * translated fields for that part. The Job's values were
 * translated from the local classify with re-rounding
 * (layout()); the final classify measures the moved solid —
 * the two must agree to the rounding the classifier writes
 * at (stocks 3 dp, holes 2 dp, z_top 3 dp). A disagreement
 * means the Job and its artifacts describe different parts,
 * and the conversion fails internal_error rather than
 * publishing it. */
export function crossCheckPart(
  jobPartName: string,
  man: {
    stock: { x_min: number; y_min: number; z_min: number; x_max: number; y_max: number; z_max: number; thickness: number };
    layers: { layer: string }[];
    holes: { cx: number; cy: number; dia: number }[];
    z_top: number;
    pocket_count: number;
  },
  jobPart: Job["parts"][number],
): void {
  const problems: string[] = [];
  const st = man.stock;
  const js = jobPart.stock;
  for (const [key, a, b] of [
    ["x_min", st.x_min, js.x_min],
    ["y_min", st.y_min, js.y_min],
    ["z_min", st.z_min, js.z_min],
    ["x_max", st.x_max, js.x_max],
    ["y_max", st.y_max, js.y_max],
    ["z_max", st.z_max, js.z_max],
    ["thickness", st.thickness, js.thickness],
  ] as const) {
    if (Math.abs(a - b) > 0.002) {
      problems.push(`stock.${key}: final classify ${a}, job ${b}`);
    }
  }
  const manLayers = man.layers.map((L) => L.layer);
  if (
    manLayers.length !== jobPart.layers.length ||
    manLayers.some((l, i) => l !== jobPart.layers[i])
  ) {
    problems.push(
      `layers: final classify [${manLayers.join(", ")}], job [${jobPart.layers.join(", ")}]`,
    );
  }
  if (man.holes.length !== jobPart.holes.length) {
    problems.push(`holes: final classify ${man.holes.length}, job ${jobPart.holes.length}`);
  } else {
    // Holes are a set, not a sequence (v428pack90fix): the
    // final classify groups cylinders in face order, which
    // a pack rotation may permute against the local
    // classify's order. Match each final hole to the
    // nearest unmatched job hole of the same diameter; an
    // unmatched hole is still a named mismatch.
    const unmatched = [...jobPart.holes];
    for (let i = 0; i < man.holes.length; i++) {
      const mh = man.holes[i]!;
      let best = -1;
      let bestDist = Infinity;
      for (let j = 0; j < unmatched.length; j++) {
        const jh = unmatched[j]!;
        if (Math.abs(mh.dia - jh.dia) > 0.001) continue;
        const d = Math.hypot(mh.cx - jh.cx, mh.cy - jh.cy);
        if (d < bestDist) {
          bestDist = d;
          best = j;
        }
      }
      const jh = best >= 0 ? unmatched[best]! : null;
      if (
        jh === null ||
        Math.abs(mh.cx - jh.cx) > 0.015 ||
        Math.abs(mh.cy - jh.cy) > 0.015
      ) {
        problems.push(
          `hole ${i}: final classify (${pyFormatFixed(mh.cx, 2)}, ${pyFormatFixed(mh.cy, 2)}) D${pyFormatFixed(mh.dia, 2)}, ` +
            (jh === null
              ? "job has no unmatched hole of that diameter"
              : `job (${pyFormatFixed(jh.cx, 2)}, ${pyFormatFixed(jh.cy, 2)}) D${pyFormatFixed(jh.dia, 2)}`),
        );
      } else {
        unmatched.splice(best, 1);
      }
    }
  }
  if (Math.abs(man.z_top - jobPart.z_top) > 0.002) {
    problems.push(`z_top: final classify ${man.z_top}, job ${jobPart.z_top}`);
  }
  if (man.pocket_count !== jobPart.pocket_count) {
    problems.push(`pocket_count: final classify ${man.pocket_count}, job ${jobPart.pocket_count}`);
  }
  if (problems.length > 0) {
    throw new CamwiseError(
      "internal_error",
      `job↔manifest cross-check failed for part ${jobPartName} — the final sheet-frame classify ` +
        `disagrees with the Job's translated fields:\n${problems.map((p) => `  ${p}`).join("\n")}`,
      2,
    );
  }
}

/** Convert a post-plan Job into the merged job-dir artifacts
 * (see the module header). The job dir must already hold the
 * stages' outputs (job.json + the local-frame per-part
 * artifacts); the conversion rewrites the per-part artifacts
 * sheet-frame and adds the merged top-level files. Returns
 * the paths it wrote. */
export async function convertJobToManifest(
  kernel: Kernel,
  stepPath: string,
  job: Job,
  dir: JobDir,
  opts: ConvertOptions,
): Promise<ConvertResult> {
  const config = opts.config;
  const mode = opts.mode;
  const stem = basename(stepPath).replace(/\.step$/i, "");
  const partsCfg = opts.partsCfg ?? null;
  const alignZ = partsCfg?.align_z ?? "bottom";
  const layoutMode = partsCfg?.layout ?? "side_by_side";
  const margin = job.clamp_margin_mm;
  const settings = toolplanSettings(config.toolplan, config.cut_direction, config.grain_direction, config.tool_crib, config.dogbone_relief);

  const mergedEnts: DxfEntity[] = [];
  const mergedLayerNames: string[] = [];
  const combinedFlags: string[] = [...job.flags];

  for (const p of job.parts) {
    const placement =
      layoutMode === "side_by_side"
        ? (job.layout.find((l) => l.name === p.name) ?? null)
        : null;
    const partStepPath = join(dir.root, "parts", `${p.name}.step`);
    if (!existsSync(partStepPath)) {
      throw new CamwiseError(
        "internal_error",
        `job↔manifest conversion: part STEP missing for ${p.name} (expected ${partStepPath}) — the stages did not write it`,
        2,
      );
    }
    const data = readFileSync(partStepPath);
    const bytes = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
    let solid: ShapeHandle;
    try {
      solid = kernel.importStep(bytes);
    } catch (e) {
      throw new CamwiseError(
        "internal_error",
        `job↔manifest conversion: re-import of ${partStepPath} failed: ${e instanceof Error ? e.message : String(e)}`,
        2,
      );
    }
    // Pack rotation first (it changes only the footprint
    // orientation, not the cutting), then the placement
    // translation — the same order as runMultiPart's final
    // loop. The rotation is the pack's (job's
    // pack_rotate_z_deg); the part's own rotation already
    // lives in the local STEP (orient() applied it).
    if (p.pack_rotate_z_deg) {
      solid = rotateAboutCentre(kernel, solid, { x: 0, y: 0, z: 1 }, p.pack_rotate_z_deg);
    }
    const bb = solidBoundingBox(kernel, solid);
    let dx = 0;
    let dy = 0;
    let dz = 0;
    if (alignZ === "bottom") dz = -bb.zmin;
    if (placement !== null) {
      dx = placement.x_mm - bb.xmin;
      dy = placement.y_mm - bb.ymin;
    }
    if (dx !== 0 || dy !== 0 || dz !== 0) {
      solid = kernel.located(solid, translationMatrix(dx, dy, dz));
    }
    writeFileSync(partStepPath, kernel.exportStep(solid));

    // Normalize the per-part dir to a fresh runMultiPart dir
    // for this mode: the files the mode would not write are
    // removed before the final classify, so the published
    // dir's file set matches the Python CLI's.
    const partOutDir = join(dir.root, "parts", p.name);
    if (mode === "dxf") {
      rmSync(join(partOutDir, "manifest.json"), { force: true });
      rmSync(join(partOutDir, "manifest.txt"), { force: true });
    } else if (mode === "manifest") {
      rmSync(join(partOutDir, `${p.name}.dxf`), { force: true });
    }

    // Classify the in-memory moved solid, not the STEP just
    // written: the export/import round-trip flips 1-ULP
    // sampled-area picks (pre-fuse profile-face pick, now
    // fallback-only — see classifySolids).
    const { manifest: man, dxfs } = await classifySolidPart(kernel, solid, partStepPath, config, partOutDir, {
      mode,
      minTool: opts.minTool,
      only: opts.only ?? undefined,
    });
    crossCheckPart(p.name, man, p);

    // Entities are collected in every mode: manifest mode writes
    // no DXF, but the F13 # overcut: lines are recomputed from
    // the outlines, so the geometry must be in hand regardless.
    {
      const { ents, layerNames } = segmentsToDxfEntities(dxfs);
      for (const name of layerNames) mergedLayerNames.push(`${p.name}__${name}`);
      for (const e of ents) mergedEnts.push({ ...e, layer: `${p.name}__${e.layer}` });
    }
  }

  // The merged tool plan is the Job's (plan() chose it and
  // sorted job.layers into its cut order). The facing fix-up
  // may have added a facing layer the per-part re-classification
  // did not emit (exactly-integral part height vs a taller
  // merged stock) — sync the DXF so the facing outline exists
  // wherever the job lists the layer.
  syncFacingDxf(
    mergedEnts,
    mergedLayerNames,
    job.layers.filter((L) => L.operation === "facing").map((L) => L.layer),
  );
  // Common-line segment (v428commonline): layout's
  // synthetic COMMONLINE layer has no per-part classify
  // DXF; emit its centreline segment so the merged DXF
  // carries the layer the generator/sim read.
  for (const L of job.layers) {
    if (L.operation !== "commonline" || L.est.commonline === undefined) continue;
    const rec = L.est.commonline;
    mergedLayerNames.push(L.layer);
    mergedEnts.push({
      layer: L.layer, type: "LINE",
      x1: rec.start_mm[0], y1: rec.start_mm[1],
      x2: rec.end_mm[0], y2: rec.end_mm[1],
    });
  }
  const toolPlan = job.tool_plan;
  const chosen = toolPlan.plans.find((pl) => pl.id === toolPlan.chosen) ?? null;

  let manifestTxtPath: string | null = null;
  if (mode === "full" || mode === "manifest") {
    const layers = job.layers as PlanInputLayer[];
    if (toolPlan.plans.length > 0 && chosen !== null) {
      // B7 (M3 follow-up): a zero-depth facing is known at plan
      // time — carry its generator skip in the plan-time manifest
      // (manifestTxt's 6th parameter), or the toolpaths-time
      // rewrite adds it and the manifest changes after the plan
      // (v25 test 14 byte-identity). The detail matches the
      // generator's exactly, so the merge dedupes it.
      const genSkipped = zeroDepthFacingSkips(
        layers,
        facingStockTopMm(job.material?.thickness ?? null, job.layers, job.parts),
        job.parts,
        job.parts.length === 1 ? (job.parts[0]?.z_top ?? null) : null,
      );
      manifestTxtPath = join(dir.root, "manifest.txt");
      writeFileSync(
        manifestTxtPath,
        manifestTxt(chosen, layers, `${stem}.dxf`, settings, combinedFlags, genSkipped, stepOvercutManifestLines(chosen, layers, mergedEnts)),
      );
      for (const pl of toolPlan.plans) {
        if (pl.id !== chosen.id) {
          writeFileSync(
            join(dir.root, `manifest_plan_${pl.id}.txt`),
            manifestTxt(pl, layers, `${stem}.dxf`, settings, combinedFlags, genSkipped, stepOvercutManifestLines(pl, layers, mergedEnts)),
          );
        }
      }
    } else {
      manifestTxtPath = join(dir.root, "manifest.txt");
      writeFileSync(
        manifestTxtPath,
        `# dxf: ${stem}.dxf\n` +
          layers
            .map(
              (L) =>
                `${L.layer}|${L.operation}|${pyFormatFixed(L.start_depth, 3)}|${pyFormatFixed(L.cut_depth, 3)}|${L.part ?? ""}`,
            )
            .join("\n") +
          "\n",
      );
    }
  }

  let dxfPath: string | null = null;
  if (mode === "full" || mode === "dxf") {
    dxfPath = join(dir.root, `${stem}.dxf`);
    writeFileSync(dxfPath, writeDxf(mergedEnts, mergedLayerNames));
  }

  const placements =
    job.layout.length > 0
      ? job.layout.map((pl) => ({
          name: pl.name,
          x: pyRound(pl.x_mm - margin, 3),
          y: pyRound(pl.y_mm - margin, 3),
          w: pl.w_mm,
          d: pl.d_mm,
          rotate_z: pl.rotate_z_deg,
        }))
      : null;
  const profileDias: Record<string, number | null> = Object.fromEntries(
    job.parts.map((p) => [p.name, p.profile_tool_dia_mm]),
  );
  const regPins = (job.registration_pins ?? []) as PinPosition[];
  const reportPath = join(dir.root, "report.md");
  writeFileSync(
    reportPath,
    buildReport({
      stem,
      material: job.material,
      usable:
        job.usable_area_mm !== null && typeof job.usable_area_mm === "object"
          ? [
              (job.usable_area_mm as { x: number; y: number }).x,
              (job.usable_area_mm as { x: number; y: number }).y,
            ]
          : null,
      margin,
      suggestedMaterial: job.suggested_material as MaterialSpec | null,
      placements,
      gap: job.spacing?.gap_mm ?? 10,
      webMin: job.spacing?.web_min_mm ?? config.web_min_mm,
      profileToolSource: job.spacing?.profile_tools_from ?? null,
      profileDias,
      prepared: job.parts.map((p) => ({ prefix: p.name })),
      spacingCheck: job.spacing?.check ?? null,
      twoSided: job.registration_pins !== null,
      regPins,
      pinNote: pinNoteFromFlags(job.flags),
      partsOut: job.parts,
      toolPlan: { plans: toolPlan.plans, error: toolPlan.error },
      combinedFlags,
      excludedParts: job.excluded_parts ?? [],
      bed: opts.bed ?? null,
      sheets: job.sheets ?? [],
      thicknessOptions: job.thickness_options ?? null,
      grainConstraint: job.grain_constraint ?? null,
      nesting: job.nesting ?? null,
    }),
  );

  refreshOutputs(job, dir);
  writeJob(dir, job);
  return {
    stem,
    dxfPath,
    manifestTxtPath,
    reportPath,
    parts: job.parts.map((p) => p.name),
  };
}
