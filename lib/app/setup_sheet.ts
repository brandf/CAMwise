// app/setup_sheet.ts — SSa operator setup-sheet packet
// (v428setupsheet).
//
// Agentic-first form: the primary artifact is a machine-
// readable packet (JSON, schema "camwise.setup-sheet" v1) the
// agent itself consumes and checks at cut time; the Markdown
// rendering is secondary and is rendered FROM the packet, so
// both carry the same sourced facts. Pro CAM's setup-sheet
// discipline (stock, sheet map, tools in order with feeds,
// clamps, zeroing, runtime, warnings) without the printed
// packet for a human operator as the primary artifact.
//
// No recomputation drift: every number is read from the
// existing plan/job state — plan tools/layers verbatim,
// material/suggested_material/sheets stock, layout placements,
// workholding clamps, z_zero, plan cutting/change seconds
// (total is planTotalSeconds, the model's own derivation),
// toolpaths motion_time_s labelled apart from the plan
// estimate. The packet never re-derives feeds, runtime, or
// geometry its own way; the only aggregations are ordering
// (tools by first use in the chosen plan's layer order) and
// grouping (layers/parts/clamps by sheet).
//
// Hostile shape: warnings/flags are surfaced verbatim, never
// dropped; a multi-sheet job's sheets[] are per-sheet correct
// (own stock/parts/clamps/tools/layers/G-code); a missing or
// unplanned stage (guides, toolpaths, G-code, plan, sim
// validation, stock) is NAMED in missing_stages instead of
// silently omitted or invented. source_job_sha256 fingerprints
// the exact job.json bytes the packet was sourced from, so a
// consumer can detect a stale packet after any later stage
// rewrites the job (re-post G-code to refresh).
//
// Emission (commands.ts cmdGcode): beside each posted .nc as
// <stem>.setup.json + <stem>.setup.md. Additive only — G-code,
// guides, report, and job.json bytes are untouched by the
// packet write.

import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  DEFAULT_HOLDER_LENGTH_MM,
  planTotalSeconds,
  zZeroOf,
  type FlipRegistration,
  type InlayPairJobRecord,
  type Job,
  type Plan,
  type PlacedClamp,
  type FeedsDerivation,
  type ToolDefaultsSource,
  type ToolHolder,
  type Workholding,
} from "../model/index.ts";
import { buildFlipRegistration } from "../pipeline/index.ts";
import {
  buildStockProbeProgram, sharedStockTopMm, StockProbeError,
  buildFlipProbeProgram, FlipProbeError,
  type StockProbeTouch, type FlipProbeTouch,
} from "../execution/index.ts";
import { activitySummary, type ActivitySummary } from "./activity_log.ts";

export const SETUP_SHEET_SCHEMA = "camwise.setup-sheet";
export const SETUP_SHEET_VERSION = 1;

export interface SetupStock {
  x_mm: number;
  y_mm: number;
  thickness_mm: number;
  source: "material" | "suggested_material" | "sheet_material";
}

export interface SetupPart {
  name: string;
  label: string;
  footprint_mm: [number, number];
  height_mm: number;
  placement: {
    x_mm: number;
    y_mm: number;
    w_mm: number;
    d_mm: number;
    rotate_z_deg: number;
  } | null;
  /** Second-side census (bottom features) when present —
   * work this setup cannot cut from the top. Null when the
   * part is one-sided. */
  bottom_features: unknown[] | null;
}

export interface SetupTool {
  sequence: number;
  tool_id: string;
  tool_number: number;
  name: string;
  kind: string;
  dia_mm: number;
  feed_mm_s: number;
  plunge_mm_s: number;
  spindle_rpm: number;
  stepdown_mm: number;
  stepover_mm: number;
  layers: string[];
  /** Provenance (v428toolcrib): present only when a crib
   * entry, global config, or per-tool config override
   * supplied a value — absent = planner defaults. */
  defaults_source?: Partial<
    Record<"feed_mm_s" | "plunge_mm_s" | "spindle_rpm" | "stepdown_mm" | "stepover_mm", ToolDefaultsSource>
  >;
  /** Feeds/speeds derivation (v428feedsspeeds): present only
   * when the material-class chipload derivation supplied the
   * feed and/or spindle — class, chipload, provenance
   * (labelled unproven default vs recorded), named clamps. */
  feeds_derivation?: FeedsDerivation;
  /** Holder/shank dims (v428holdercollision): dia + exposed
   * length with per-field sources, verbatim from the plan
   * tool. Absent on pre-slice plans. */
  holder?: ToolHolder;
}

export interface SetupLayer {
  sequence: number;
  layer: string;
  part: string | null;
  sheet: number | null;
  operation: string;
  kind: string;
  tool_id: string;
  seconds: number;
  tabs: { count: number; length_mm: number; thickness_mm: number } | null;
  note: string;
  /** Setup (v428sidebtoolpaths): present only on a
   * two-sided job's layers. */
  side?: "A" | "B";
}

export interface SetupSheetSection {
  index: number;
  stock: SetupStock | null;
  parts: SetupPart[];
  clamps: PlacedClamp[];
  workholding: {
    balance_verdict: string;
    recommendation: string;
    sheet_origin_on_bed_mm: [number, number];
    notes: string[];
  } | null;
  tools_in_order: string[];
  layers: string[];
  gcode: { file: string; post_id: string; sha256: string; verified: boolean; side?: "A" | "B" }[];
}

export interface SetupSheetPacket {
  schema: typeof SETUP_SHEET_SCHEMA;
  version: typeof SETUP_SHEET_VERSION;
  job_id: string;
  source_job_sha256: string | null;
  plan_id: string | null;
  zeroing: {
    z_zero: "top" | "bottom";
    xy: string;
    z: string;
  };
  sheets: SetupSheetSection[];
  tools_in_order: SetupTool[];
  layers_in_order: SetupLayer[];
  runtime: {
    plan: {
      cutting_seconds: number;
      change_seconds: number;
      total_seconds: number;
      tool_changes: number;
    } | null;
    toolpaths_motion_seconds: number | null;
  };
  gcode: { file: string; post_id: string; sha256: string; verified: boolean; sheet?: number; side?: "A" | "B" }[];
  warnings: {
    flags: string[];
    dependency_warnings: string[];
    overcuts: unknown[];
    planner_skipped_layers: unknown[];
    toolpath_skipped: unknown[];
    excluded_parts: unknown[];
    thickness_choice_unmade: boolean;
    orientation_choice_unanswered: boolean;
  };
  /** Flip registration (v428flipreg, F2b): present only on a
   * two-sided job (bottom-features census); absent one-sided. */
  flip_registration?: FlipRegistration;
  /** Stock-zero probe (v428stockprobe): present only when
   * the job configures stock_probe — touch points, expected
   * stock corner/top, compensation, recovery, and the posted
   * program per sheet, matching the program bytes. Absent
   * probe-off (packet byte-identical). Status refused names
   * the post-time refusal instead of inventing touches. */
  stock_probe?: {
    status: "posted" | "not_posted" | "unverified" | "refused";
    kind: string;
    axes: string[];
    corner: string;
    z_zero: "top" | "bottom";
    offset_update: string;
    feed_mm_min: number;
    /** First sheet's program/touches (the single-sheet
     * shape); sheets[] carries every sheet. */
    program: { file: string; post_id: string; sha256: string; verified: boolean } | null;
    touches: StockProbeTouch[];
    sheets: {
      sheet: number;
      stock: SetupStock | null;
      program: { file: string; post_id: string; sha256: string; verified: boolean } | null;
      touches: StockProbeTouch[];
      warnings: string[];
    }[];
    warnings: string[];
    recovery: string;
    refusal?: string;
  };
  /** MCP activity log summary/pointer (V5.11a): present only
   * when the job dir carries an activity.jsonl; absent for a
   * job no agent session has touched, so packets for
   * untouched jobs stay byte-identical. */
  /** Flip re-register probe (v428flipprobe): present only
   * when the job configures flip_probe — expected readings
   * +/- tolerance, fence/frame, holes, recovery, posted
   * program per sheet, matching the program bytes. Absent
   * probe-off. */
  flip_probe?: {
    status: "posted" | "not_posted" | "unverified" | "refused";
    tolerance_mm: number;
    fence: { edge: string; line: string } | null;
    frame: { axis: string; formula: string | null } | null;
    registration_holes: { x_mm: number; y_mm: number; diameter_mm: number }[];
    program: { file: string; post_id: string; sha256: string; verified: boolean } | null;
    touches: FlipProbeTouch[];
    sheets: {
      sheet: number;
      program: { file: string; post_id: string; sha256: string; verified: boolean } | null;
      touches: FlipProbeTouch[];
      warnings: string[];
    }[];
    warnings: string[];
    recovery: string;
    refusal?: string;
  };
  activity_log?: ActivitySummary;
  /** Inlay pair split provenance (v428inlayplugjob, VCc):
   * present only on a split female/plug job, verbatim from
   * job.inlay_pair_job — the packet names the sibling setup
   * and the pair parameters. Absent unpaired (packet
   * byte-identical). */
  inlay_pair_job?: InlayPairJobRecord;
  missing_stages: { stage: string; detail: string }[];
  preflight: {
    gcode_verified: boolean | null;
    workholding_present: boolean;
    balance_verdict: string | null;
    validation_verdict: string | null;
    flag_count: number;
    missing_stages: string[];
  };
}

function chosenPlan(job: Job): Plan | null {
  const tp = job.tool_plan;
  if (!tp || tp.error || !Array.isArray(tp.plans)) return null;
  return tp.plans.find((p) => p.id === tp.chosen) ?? null;
}

/** Sheet index for a part name: layout placement's sheet on a
 * multi-sheet job, else 0. Null when the part has no layout
 * placement (scene layout) — named, never guessed. */
function sheetOfPart(job: Job, part: string | null): number | null {
  if (!part) return null;
  const placement = (job.layout ?? []).find((l) => l.name === part);
  if (!placement) return job.sheets && job.sheets.length > 1 ? null : 0;
  return placement.sheet ?? 0;
}

function partOfLayer(job: Job, layer: string): string | null {
  const recorded = (job.layers ?? []).find((l) => l.layer === layer);
  if (recorded) return recorded.part;
  // Synthesized plan layers (finish variants) may not be in
  // job.layers; the <part>__<layer> naming is the fallback,
  // matched against known part names only.
  const prefix = layer.split("__")[0];
  return (job.parts ?? []).some((p) => p.name === prefix) ? prefix : null;
}

function workholdingSummary(wh: Workholding | null | undefined) {
  if (!wh) return null;
  return {
    balance_verdict: wh.balance?.verdict ?? "unproven",
    recommendation: wh.recommendation ?? "",
    sheet_origin_on_bed_mm: wh.sheet_origin_on_bed_mm ?? [0, 0],
    notes: wh.notes ?? [],
  };
}

/** Build the setup packet from job state alone. Pure: no I/O,
 * no recomputation of feeds/runtime/geometry. `sourceJobSha256`
 * fingerprints the job.json bytes this state was read from
 * (null when built from an in-memory job with no file).
 * `activityLog` is the job dir's MCP activity summary when
 * the emitter read one (V5.11a); null/absent omits the key. */
export function buildSetupSheet(
  job: Job,
  sourceJobSha256: string | null = null,
  activityLog: ActivitySummary | null = null,
): SetupSheetPacket {
  const plan = chosenPlan(job);
  const missing: { stage: string; detail: string }[] = [];

  if (!plan) {
    missing.push({
      stage: "plan",
      detail: job.tool_plan?.error
        ? `tool planning failed: ${job.tool_plan.error}`
        : "no chosen tool plan on the job — tools/feeds/runtime are not planned",
    });
  }
  if (!job.toolpaths) {
    missing.push({
      stage: "toolpaths",
      detail: "toolpaths not generated — run `camwise toolpaths` before posting G-code",
    });
  }
  if (!job.gcode || job.gcode.length === 0) {
    missing.push({
      stage: "gcode",
      detail: "no G-code posted yet — run `camwise gcode`",
    });
  }
  if (!job.workholding) {
    missing.push({
      stage: "guides",
      detail: "workholding guides not run — no clamp positions; run `camwise guides`",
    });
  }
  if (!job.validation) {
    missing.push({
      stage: "validation",
      detail: "stock validation (sim --verify check B) not recorded on the job",
    });
  }

  // Layers in chosen-plan order, mapped to part/sheet.
  const layersInOrder: SetupLayer[] = (plan?.layers ?? []).map((l, i) => {
    const part = partOfLayer(job, l.layer);
    return {
      sequence: i + 1,
      layer: l.layer,
      part,
      sheet: sheetOfPart(job, part),
      operation: l.operation,
      kind: l.kind,
      tool_id: l.tool_id,
      seconds: l.seconds,
      tabs: l.tabs ?? null,
      note: l.note ?? "",
      ...(l.side ? { side: l.side } : {}),
    };
  });

  // Tools in first-use order in the plan's layer order; a plan
  // tool no layer uses keeps its plan order at the end (named
  // in the packet, never dropped).
  const toolsInOrder: SetupTool[] = [];
  const seenTools = new Set<string>();
  const pushTool = (toolId: string) => {
    if (seenTools.has(toolId)) return;
    const src = (plan?.tools ?? []).find((t) => t.id === toolId);
    if (!src) return;
    seenTools.add(toolId);
    toolsInOrder.push({
      sequence: toolsInOrder.length + 1,
      tool_id: src.id,
      tool_number: src.tool_number,
      name: src.name,
      kind: src.kind,
      dia_mm: src.dia_mm,
      feed_mm_s: src.feed_mm_s,
      plunge_mm_s: src.plunge_mm_s,
      spindle_rpm: src.spindle_rpm,
      stepdown_mm: src.stepdown_mm,
      stepover_mm: src.stepover_mm,
      layers: layersInOrder.filter((l) => l.tool_id === src.id).map((l) => l.layer),
      ...(src.defaults_source ? { defaults_source: { ...src.defaults_source } } : {}),
      ...(src.feeds_derivation
        ? { feeds_derivation: { ...src.feeds_derivation, clamps: src.feeds_derivation.clamps.map((c) => ({ ...c })) } }
        : {}),
      ...(src.holder
        ? { holder: { ...src.holder, sources: { ...src.holder.sources } } }
        : {}),
    });
  };
  for (const l of layersInOrder) pushTool(l.tool_id);
  for (const t of plan?.tools ?? []) pushTool(t.id);

  // Sheets: the multi-sheet assignment when present, else the
  // single sheet from material/suggested_material.
  const sheetDefs =
    job.sheets && job.sheets.length > 0
      ? job.sheets.map((s) => ({
          index: s.index,
          partNames: s.parts,
          stock: {
            x_mm: s.material.x,
            y_mm: s.material.y,
            thickness_mm: s.material.thickness,
            source: "sheet_material" as const,
          },
        }))
      : [
          {
            index: 0,
            partNames: (job.layout ?? []).map((l) => l.name),
            stock: job.material
              ? {
                  x_mm: job.material.x,
                  y_mm: job.material.y,
                  thickness_mm: job.material.thickness,
                  source: "material" as const,
                }
              : job.suggested_material
                ? {
                    x_mm: job.suggested_material.x,
                    y_mm: job.suggested_material.y,
                    thickness_mm: job.suggested_material.thickness,
                    source: "suggested_material" as const,
                  }
                : null,
          },
        ];
  if (sheetDefs.some((s) => s.stock === null)) {
    missing.push({
      stage: "stock",
      detail: "no material given and no suggested material recorded — stock size is unplanned",
    });
  }

  const wh = job.workholding ?? null;
  const sheets: SetupSheetSection[] = sheetDefs.map((def) => {
    const sheetWh =
      wh?.sheets && wh.sheets.length > 0
        ? (wh.sheets.find((s) => s.index === def.index)?.workholding ?? null)
        : wh;
    const clamps = !wh
      ? []
      : wh.sheets && wh.sheets.length > 0
        ? (sheetWh?.clamps ?? [])
        : (wh.clamps ?? []).filter((c) => (c.sheet ?? 0) === def.index);
    const sheetLayers = layersInOrder.filter((l) => l.sheet === def.index);
    const sheetTools: string[] = [];
    for (const l of sheetLayers) if (!sheetTools.includes(l.tool_id)) sheetTools.push(l.tool_id);
    return {
      index: def.index,
      stock: def.stock,
      parts: def.partNames.map((name) => {
        const part = (job.parts ?? []).find((p) => p.name === name);
        const placement = (job.layout ?? []).find((l) => l.name === name);
        return {
          name,
          label: part?.label ?? name,
          footprint_mm: part?.footprint_mm ?? [placement?.w_mm ?? 0, placement?.d_mm ?? 0],
          height_mm: part?.height_mm ?? 0,
          placement: placement
            ? {
                x_mm: placement.x_mm,
                y_mm: placement.y_mm,
                w_mm: placement.w_mm,
                d_mm: placement.d_mm,
                rotate_z_deg: placement.rotate_z_deg,
              }
            : null,
          bottom_features: part?.bottom_features ? [...part.bottom_features] : null,
        };
      }),
      clamps,
      workholding: workholdingSummary(sheetWh),
      tools_in_order: sheetTools,
      layers: sheetLayers.map((l) => l.layer),
      gcode: (job.gcode ?? [])
        .filter((g) => (g.sheet ?? 0) === def.index)
        .map((g) => ({
          file: g.file,
          post_id: g.post_id,
          sha256: g.sha256,
          verified: g.verified,
          ...(g.side ? { side: g.side } : {}),
        })),
    };
  });

  const zZero = zZeroOf(job as unknown as Record<string, unknown>);
  // Flip registration beside the G-code (v428flipreg): the
  // recorded plan when guides finalised it, else derived from
  // job state (census + layout + workholding clamps) so a
  // pre-F2b two-sided job still posts its datum. Null (absent
  // key) on a one-sided job.
  const flipRegistration = job.flip_registration ?? buildFlipRegistration(job);
  const balanceVerdict = wh?.balance?.verdict ?? null;

  // Stock-zero probe section (v428stockprobe): rebuilt from
  // the same plan the post used, so packet touches match the
  // program; a plan refusal is named, never papered over.
  const stockProbeSection = ((): SetupSheetPacket["stock_probe"] => {
    const cfg = job.stock_probe;
    if (!cfg) return undefined;
    const twoSided =
      (job.toolpaths?.operations ?? []).some(
        (o) => (o as { side?: string }).side === "B",
      ) || (job.gcode ?? []).some((g) => g.side === "B");
    const recovery =
      "Record the old G54 offsets before running. If a touch misses or a later " +
      "touch fails after an earlier axis updated, do not cut: restore the " +
      "recorded G54 values (F4 offset table) or fix the cause and re-run the " +
      "whole probe cycle from the start.";
    const sheetSections: NonNullable<SetupSheetPacket["stock_probe"]>["sheets"] = [];
    let refusal: string | undefined;
    for (const sheet of sheets) {
      const program = (job.stock_probe_programs ?? []).find(
        (p) => (p.sheet ?? 0) === sheet.index,
      ) ?? null;
      const stockTop = sheetDefs.length > 1
        ? (sheet.stock?.thickness_mm ?? null)
        : sharedStockTopMm(job as unknown as Record<string, unknown>) ??
          sheet.stock?.thickness_mm ?? null;
      try {
        if (stockTop === null) {
          throw new StockProbeError(
            "stock_probe_stock_unplanned",
            "job records no stock top — touch points cannot be placed",
          );
        }
        const plan = buildStockProbeProgram({
          jobId: job.job_id,
          sheetIndex: sheetDefs.length > 1 ? sheet.index : null,
          postId: program?.post_id ?? "masso-mm",
          config: cfg,
          stock: sheet.stock
            ? {
                x_mm: sheet.stock.x_mm,
                y_mm: sheet.stock.y_mm,
                thickness_mm: sheet.stock.thickness_mm,
                source: sheet.stock.source,
              }
            : null,
          stockTopMm: stockTop,
          zZero,
          clamps: wh ? sheet.clamps : null,
          twoSided: twoSided && !job.flip_probe,
        });
        sheetSections.push({
          sheet: sheet.index,
          stock: sheet.stock,
          program: program
            ? {
                file: program.file, post_id: program.post_id,
                sha256: program.sha256, verified: program.verified,
              }
            : null,
          touches: plan.touches,
          warnings: plan.warnings,
        });
      } catch (e) {
        refusal = e instanceof StockProbeError
          ? `${e.code}: ${e.message}`
          : e instanceof Error ? e.message : String(e);
        sheetSections.push({
          sheet: sheet.index, stock: sheet.stock,
          program: program
            ? {
                file: program.file, post_id: program.post_id,
                sha256: program.sha256, verified: program.verified,
              }
            : null,
          touches: [], warnings: [],
        });
      }
    }
    const first = sheetSections[0];
    const status = refusal
      ? "refused" as const
      : sheetSections.every((s) => s.program?.verified)
        ? "posted" as const
        : sheetSections.some((s) => s.program)
          ? "unverified" as const
          : "not_posted" as const;
    return {
      status,
      kind: cfg.kind,
      axes: [...cfg.axes],
      corner: cfg.corner,
      z_zero: cfg.z_zero,
      offset_update: cfg.offset_update,
      feed_mm_min: cfg.feed_mm_min,
      program: first?.program ?? null,
      touches: first?.touches ?? [],
      sheets: sheetSections,
      warnings: [...new Set(sheetSections.flatMap((s) => s.warnings))],
      recovery,
      ...(refusal ? { refusal } : {}),
    };
  })();

  // Flip re-register probe section (v428flipprobe): rebuilt
  // from the same plan the post used; refusal named.
  const flipProbeSection = ((): SetupSheetPacket["flip_probe"] => {
    const cfg = job.flip_probe;
    if (!cfg) return undefined;
    const twoSided =
      (job.toolpaths?.operations ?? []).some(
        (o) => (o as { side?: string }).side === "B",
      ) || (job.gcode ?? []).some((g) => g.side === "B");
    const recovery =
      "Record the old G54 offsets before running. flip_probe_out_of_tolerance " +
      "or flip_probe_missed_touch at any gate: press Feed Hold/ESC, do NOT " +
      "cycle start, do not cut side B — re-seat the sheet on the dowel pins " +
      "against the fence, re-clamp, and re-run the whole re-register cycle. " +
      "If an earlier axis already updated, restore the recorded G54 first.";
    const sheetSections: NonNullable<SetupSheetPacket["flip_probe"]>["sheets"] = [];
    let refusal: string | undefined;
    let firstPlan: ReturnType<typeof buildFlipProbeProgram> | null = null;
    for (const sheet of sheets) {
      const program = (job.flip_probe_programs ?? []).find(
        (pr) => (pr.sheet ?? 0) === sheet.index,
      ) ?? null;
      const flipSheet = flipRegistration?.sheets.find(
        (s) => s.sheet === sheet.index,
      ) ?? null;
      const stockTop = sheetDefs.length > 1
        ? (sheet.stock?.thickness_mm ?? null)
        : sharedStockTopMm(job as unknown as Record<string, unknown>) ??
          sheet.stock?.thickness_mm ?? null;
      try {
        if (stockTop === null) {
          throw new FlipProbeError(
            "flip_probe_stock_top_mismatch",
            "job records no stock top — touch height cannot be placed",
          );
        }
        let clamps = wh ? sheet.clamps.map((c) => ({
          clamp_id: c.clamp_id, x_mm: c.x_mm, y_mm: c.y_mm,
          footprint_mm: c.footprint_mm,
        })) : null;
        if (clamps !== null && flipSheet?.sheet_mm) {
          const [sw, sh] = flipSheet.sheet_mm;
          clamps = clamps.map((c) => flipSheet.frame.axis === "horizontal"
            ? { ...c, y_mm: sh - c.y_mm }
            : { ...c, x_mm: sw - c.x_mm });
        }
        const plan = buildFlipProbeProgram({
          jobId: job.job_id,
          sheetIndex: sheetDefs.length > 1 ? sheet.index : null,
          postId: program?.post_id ?? "masso-mm",
          config: cfg,
          probe: job.stock_probe ?? null,
          flip: flipSheet,
          stockTopMm: stockTop,
          zZero,
          clamps,
          twoSided,
        });
        if (!firstPlan) firstPlan = plan;
        sheetSections.push({
          sheet: sheet.index,
          program: program
            ? {
                file: program.file, post_id: program.post_id,
                sha256: program.sha256, verified: program.verified,
              }
            : null,
          touches: plan.touches,
          warnings: plan.warnings,
        });
      } catch (e) {
        refusal = e instanceof FlipProbeError
          ? e.message
          : e instanceof Error ? e.message : String(e);
        sheetSections.push({
          sheet: sheet.index,
          program: program
            ? {
                file: program.file, post_id: program.post_id,
                sha256: program.sha256, verified: program.verified,
              }
            : null,
          touches: [], warnings: [],
        });
      }
    }
    const first = sheetSections[0];
    const status = refusal
      ? "refused" as const
      : sheetSections.every((s) => s.program?.verified)
        ? "posted" as const
        : sheetSections.some((s) => s.program)
          ? "unverified" as const
          : "not_posted" as const;
    return {
      status,
      tolerance_mm: cfg.tolerance_mm,
      fence: firstPlan?.fence ?? null,
      frame: firstPlan?.frame ?? null,
      registration_holes: firstPlan?.registration_holes ?? [],
      program: first?.program ?? null,
      touches: first?.touches ?? [],
      sheets: sheetSections,
      warnings: [...new Set(sheetSections.flatMap((s) => s.warnings))],
      recovery,
      ...(refusal ? { refusal } : {}),
    };
  })();

  return {
    schema: SETUP_SHEET_SCHEMA,
    version: SETUP_SHEET_VERSION,
    job_id: job.job_id,
    source_job_sha256: sourceJobSha256,
    plan_id: plan?.id ?? null,
    zeroing: {
      z_zero: zZero,
      xy: "zero X/Y on the sheet corner (lower-left, sheet origin at bed (0, 0) unless workholding records another sheet_origin_on_bed_mm)",
      z:
        zZero === "top"
          ? "probe Z on top of the stock (Z=0 at the stock top face)"
          : "Z=0 at the stock bottom (bed/spoilboard face)",
    },
    sheets,
    tools_in_order: toolsInOrder,
    layers_in_order: layersInOrder,
    runtime: {
      plan: plan
        ? {
            cutting_seconds: plan.cutting_seconds,
            change_seconds: plan.change_seconds,
            total_seconds: planTotalSeconds(plan),
            tool_changes: plan.tool_changes,
          }
        : null,
      toolpaths_motion_seconds: job.toolpaths?.motion_time_s ?? null,
    },
    gcode: (job.gcode ?? []).map((g) => ({
      file: g.file,
      post_id: g.post_id,
      sha256: g.sha256,
      verified: g.verified,
      ...(g.sheet !== undefined ? { sheet: g.sheet } : {}),
      ...(g.side ? { side: g.side } : {}),
    })),
    warnings: {
      flags: [...(job.flags ?? [])],
      dependency_warnings: [...(plan?.dependency_warnings ?? [])],
      overcuts: [...(plan?.overcuts ?? [])],
      planner_skipped_layers: [...(plan?.skipped ?? [])],
      toolpath_skipped: [...(job.toolpaths?.skipped ?? [])],
      excluded_parts: [...(job.excluded_parts ?? [])],
      thickness_choice_unmade: job.thickness_options ? job.thickness_options.choice === null : false,
      orientation_choice_unanswered: job.orientation_choice
        ? job.orientation_choice.choice === null
        : false,
    },
    ...(flipRegistration ? { flip_registration: flipRegistration } : {}),
    ...(stockProbeSection ? { stock_probe: stockProbeSection } : {}),
    ...(flipProbeSection ? { flip_probe: flipProbeSection } : {}),
    ...(activityLog ? { activity_log: activityLog } : {}),
    ...(job.inlay_pair_job ? { inlay_pair_job: job.inlay_pair_job } : {}),
    missing_stages: missing,
    preflight: {
      gcode_verified:
        job.gcode && job.gcode.length > 0 ? job.gcode.every((g) => g.verified) : null,
      workholding_present: wh !== null,
      balance_verdict: balanceVerdict,
      validation_verdict: job.validation?.verdict ?? null,
      flag_count: (job.flags ?? []).length,
      missing_stages: missing.map((m) => m.stage),
    },
  };
}

/** Shape validation for a parsed packet (the e2e leg validates
 * the emitted JSON against this). Returns named problems;
 * empty = valid v1 packet. */
export function validateSetupSheet(packet: unknown): string[] {
  const problems: string[] = [];
  const p = packet as Partial<SetupSheetPacket> | null;
  if (!p || typeof p !== "object") return ["packet is not an object"];
  if (p.schema !== SETUP_SHEET_SCHEMA) problems.push(`schema is ${JSON.stringify(p.schema)}`);
  if (p.version !== SETUP_SHEET_VERSION) problems.push(`version is ${JSON.stringify(p.version)}`);
  if (typeof p.job_id !== "string" || !p.job_id) problems.push("job_id missing");
  if (!Array.isArray(p.sheets) || p.sheets.length === 0) problems.push("sheets missing/empty");
  if (!Array.isArray(p.tools_in_order)) problems.push("tools_in_order missing");
  if (!Array.isArray(p.layers_in_order)) problems.push("layers_in_order missing");
  if (!Array.isArray(p.missing_stages)) problems.push("missing_stages missing");
  if (!p.warnings || !Array.isArray(p.warnings.flags)) problems.push("warnings.flags missing");
  if (!p.zeroing || (p.zeroing.z_zero !== "top" && p.zeroing.z_zero !== "bottom")) {
    problems.push("zeroing.z_zero missing/invalid");
  }
  if (!p.runtime || !("plan" in p.runtime)) problems.push("runtime.plan missing");
  if (
    p.flip_registration !== undefined &&
    (p.flip_registration === null ||
      (p.flip_registration.status !== "ready" && p.flip_registration.status !== "refused") ||
      !Array.isArray(p.flip_registration.sheets))
  ) {
    problems.push("flip_registration malformed");
  }
  if (
    p.stock_probe !== undefined &&
    (p.stock_probe === null ||
      !["posted", "not_posted", "unverified", "refused"].includes(p.stock_probe.status) ||
      !Array.isArray(p.stock_probe.touches) ||
      !Array.isArray(p.stock_probe.sheets) ||
      typeof p.stock_probe.recovery !== "string")
  ) {
    problems.push("stock_probe malformed");
  }
  if (
    p.flip_probe !== undefined &&
    (p.flip_probe === null ||
      !["posted", "not_posted", "unverified", "refused"].includes(p.flip_probe.status) ||
      typeof p.flip_probe.tolerance_mm !== "number" ||
      !Array.isArray(p.flip_probe.touches) ||
      !Array.isArray(p.flip_probe.sheets) ||
      typeof p.flip_probe.recovery !== "string")
  ) {
    problems.push("flip_probe malformed");
  }
  if (
    p.activity_log !== undefined &&
    (p.activity_log === null ||
      typeof p.activity_log.file !== "string" ||
      typeof p.activity_log.entries !== "number" ||
      typeof p.activity_log.corrupt_lines !== "number")
  ) {
    problems.push("activity_log malformed");
  }
  if (Array.isArray(p.tools_in_order)) {
    for (const t of p.tools_in_order) {
      if (
        t.defaults_source !== undefined &&
        (t.defaults_source === null ||
          typeof t.defaults_source !== "object" ||
          !Object.values(t.defaults_source).every(
            (v) => v === "crib" || v === "config" || v === "config-override" || v === "material-derived",
          ))
      ) {
        problems.push(`tools_in_order ${t.tool_id} defaults_source malformed`);
      }
      if (
        t.holder !== undefined &&
        (t.holder === null || typeof t.holder !== "object" ||
          !(typeof t.holder.dia_mm === "number" && t.holder.dia_mm > 0) ||
          !(typeof t.holder.length_mm === "number" && t.holder.length_mm > 0) ||
          !t.holder.sources ||
          ![t.holder.sources.dia_mm, t.holder.sources.length_mm].every(
            (v) => v === "crib" || v === "config" || v === "config-override" || v === "default-unproven",
          ))
      ) {
        problems.push(`tools_in_order ${t.tool_id} holder malformed`);
      }
    }
  }
  if (!p.preflight || !Array.isArray(p.preflight.missing_stages)) {
    problems.push("preflight.missing_stages missing");
  }
  return problems;
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000);
}

/** Human rendering, from the packet alone (same sourced facts
 * as the JSON — never a second read of the job). Markdown
 * because report.md is the job's existing human surface. */
export function renderSetupSheetMarkdown(packet: SetupSheetPacket): string {
  const lines: string[] = [];
  lines.push(`# Setup sheet — ${packet.job_id} (plan ${packet.plan_id ?? "none"})`);
  lines.push("");
  lines.push(
    "Machine-readable packet: the sibling `.setup.json` (schema camwise.setup-sheet v1). " +
      "Every number below is sourced from job.json/plan; if job.json changed since this " +
      "packet was emitted (source_job_sha256 mismatch), re-post G-code to refresh it.",
  );
  lines.push("");
  lines.push("## Zeroing");
  lines.push(`- Z-zero: ${packet.zeroing.z_zero} — ${packet.zeroing.z}`);
  lines.push(`- XY: ${packet.zeroing.xy}`);
  lines.push("");
  for (const sheet of packet.sheets) {
    lines.push(`## Sheet ${sheet.index + 1}`);
    lines.push(
      sheet.stock
        ? `- Stock: ${fmt(sheet.stock.x_mm)} x ${fmt(sheet.stock.y_mm)} x ${fmt(sheet.stock.thickness_mm)} mm (${sheet.stock.source})`
        : "- Stock: UNPLANNED — no material/suggested material recorded",
    );
    for (const part of sheet.parts) {
      const at = part.placement
        ? ` at (${fmt(part.placement.x_mm)}, ${fmt(part.placement.y_mm)})`
        : " (no layout placement)";
      lines.push(
        `- Part ${part.name}: ${fmt(part.footprint_mm[0])} x ${fmt(part.footprint_mm[1])} x ${fmt(part.height_mm)} mm${at}`,
      );
      if (part.bottom_features && part.bottom_features.length > 0) {
        lines.push(
          `  - SECOND-SIDE work: ${part.bottom_features.length} bottom feature(s) cut on side B after the flip (see Side-B program)`,
        );
      }
    }
    if (sheet.workholding) {
      lines.push(
        `- Workholding: balance ${sheet.workholding.balance_verdict} — ${sheet.workholding.recommendation}`,
      );
      for (const c of sheet.clamps) {
        lines.push(`  - Clamp ${c.clamp_id} at (${fmt(c.x_mm)}, ${fmt(c.y_mm)}) mm on ${c.slot}`);
      }
    } else {
      lines.push("- Workholding: guides not run — no clamp positions (see missing stages)");
    }
    for (const g of sheet.gcode) {
      lines.push(`- G-code: ${g.file} (${g.post_id}${g.side ? `, side ${g.side}` : ""}, ${g.verified ? "verified" : "UNVERIFIED — do not run"})`);
    }
    lines.push("");
  }
  if (packet.flip_registration) {
    lines.push("## Flip registration (second side)");
    for (const sheet of packet.flip_registration.sheets) {
      if (packet.flip_registration.sheets.length > 1) {
        lines.push(`- Sheet ${sheet.sheet + 1}:`);
      }
      if (sheet.status === "refused") {
        lines.push(`- REFUSED: ${sheet.reason}`);
      } else {
        for (const hole of sheet.registration_holes) {
          lines.push(
            `- Registration hole D${fmt(hole.diameter_mm)} at (${fmt(hole.x_mm)}, ${fmt(hole.y_mm)}) mm, through the ${fmt(hole.depth_mm)} mm stock into the spoilboard (dowel pin)`,
          );
        }
        lines.push(
          `- Fence datum: ${sheet.fence_datum.edge} edge (${sheet.fence_datum.line})`,
          `- Side-B frame: ${sheet.frame.formula}`,
        );
        if (sheet.relocated && sheet.relocation_reason) {
          lines.push(`- Relocated: ${sheet.relocation_reason}`);
        }
        for (const f of sheet.bottom_features) {
          lines.push(
            `- ${f.part} bottom ${f.type}: centre (${fmt(f.side_a_centre_mm[0])}, ${fmt(f.side_a_centre_mm[1])}) -> side B (${fmt(f.side_b_centre_mm[0])}, ${fmt(f.side_b_centre_mm[1])}), depth ${fmt(f.depth_mm)} mm` +
              (f.side_b_outline_mm
                ? `, non-rectangular floor cleared on its mirrored outline (${f.side_b_outline_mm.outer.length} outer vertices)`
                : ""),
          );
        }
      }
      if (sheet.status === "ready") {
        lines.push(
          "- Side-B program: registration holes drill on side A; after the flip " +
            "the bottom features fly in the mirrored frame, then the outer profile " +
            "last on side B with its tabs (profile-last across both setups). " +
            "G-code posts one file per setup (side-a / side-b); re-clamp at the " +
            "mirrored clamp positions for side B.",
        );
      }
      lines.push(`- Flip instruction: ${sheet.flip_instruction}`);
    }
    lines.push("");
  }
  if (packet.stock_probe) {
    const probe = packet.stock_probe;
    lines.push("## Stock probe (zeroing)");
    lines.push(
      `- ${probe.kind} ${probe.axes.join("/")} at ${probe.corner.replace("_", "-")} corner, ` +
        `z-zero ${probe.z_zero}, feed ${fmt(probe.feed_mm_min)} mm/min, offset update ${probe.offset_update}` +
        (probe.offset_update === "g10_l20_1"
          ? " (UNPROVEN on this machine — dry-run first)"
          : " (operator sets DRO at each M0 gate)"),
    );
    lines.push(`- Status: ${probe.status}${probe.refusal ? ` — ${probe.refusal}` : ""}`);
    for (const sheet of probe.sheets) {
      if (probe.sheets.length > 1) lines.push(`- Sheet ${sheet.sheet + 1}:`);
      if (sheet.stock) {
        lines.push(
          `  - Expected stock: ${fmt(sheet.stock.x_mm)} x ${fmt(sheet.stock.y_mm)} x ${fmt(sheet.stock.thickness_mm)} mm (${sheet.stock.source})`,
        );
      }
      lines.push(
        sheet.program
          ? `  - Probe program: ${sheet.program.file} (${sheet.program.post_id}, ${sheet.program.verified ? "verified parse + offset math" : "UNVERIFIED — do not run"})`
          : "  - Probe program: NOT POSTED — run `camwise gcode` first",
      );
      for (const t of sheet.touches) {
        lines.push(
          `  - ${t.axis.toUpperCase()} touch: surface ${fmt(t.surface_mm)} mm, approach centre (${fmt(t.approach_centre_mm[0])}, ${fmt(t.approach_centre_mm[1])}), ` +
            `trip centre (${fmt(t.trip_centre_mm[0])}, ${fmt(t.trip_centre_mm[1])}), compensation ${fmt(t.compensation_mm)} mm, DRO at trip ${fmt(t.dro_value_mm)} mm`,
        );
      }
      for (const w of sheet.warnings) lines.push(`  - WARNING: ${w}`);
    }
    lines.push(`- Recovery: ${probe.recovery}`);
    lines.push("");
  }
  if (packet.flip_probe) {
    const probe = packet.flip_probe;
    lines.push("## Flip probe (side-B re-register)");
    lines.push(
      `- Tolerance ${fmt(probe.tolerance_mm)} mm` +
        (probe.fence ? `, fence ${probe.fence.edge} edge (${probe.fence.line})` : "") +
        (probe.frame?.formula ? `, side-B frame ${probe.frame.formula}` : ""),
    );
    lines.push(`- Status: ${probe.status}${probe.refusal ? ` — ${probe.refusal}` : ""}`);
    for (const hole of probe.registration_holes) {
      lines.push(
        `- Registration hole D${fmt(hole.diameter_mm)} at (${fmt(hole.x_mm)}, ${fmt(hole.y_mm)}) mm (dowel pin)`,
      );
    }
    for (const sheet of probe.sheets) {
      if (probe.sheets.length > 1) lines.push(`- Sheet ${sheet.sheet + 1}:`);
      lines.push(
        sheet.program
          ? `  - Re-register program: ${sheet.program.file} (${sheet.program.post_id}, ${sheet.program.verified ? "verified parse + expected-reading math" : "UNVERIFIED — do not run"})`
          : "  - Re-register program: NOT POSTED — run `camwise gcode` first",
      );
      for (const t of sheet.touches) {
        lines.push(
          `  - ${t.datum} touch: ${t.axis.toUpperCase()} edge ${fmt(t.surface_mm)} mm, expected DRO ${t.axis.toUpperCase()} ${fmt(t.expected_dro_mm)} mm +/- ${fmt(t.tolerance_mm)} mm ` +
            `(acceptable ${fmt(t.acceptable_dro_mm[0])} to ${fmt(t.acceptable_dro_mm[1])} mm), trip centre (${fmt(t.trip_centre_mm[0])}, ${fmt(t.trip_centre_mm[1])}), ` +
            `${t.offset_update ? "offset updates after in-tolerance gate" : "verify-only, no offset update"}`,
        );
      }
      for (const w of sheet.warnings) lines.push(`  - WARNING: ${w}`);
    }
    lines.push(`- Recovery: ${probe.recovery}`);
    lines.push("");
  }
  lines.push("## Tools in order");
  if (packet.tools_in_order.length === 0) lines.push("- none planned");
  for (const t of packet.tools_in_order) {
    const provenance = t.defaults_source
      ? `; defaults from ${Object.entries(t.defaults_source).map(([k, v]) => `${k}=${v}`).join(", ")}`
      : "";
    const derivation = t.feeds_derivation
      ? `; derived for ${t.feeds_derivation.material_class}: chipload ${fmt(t.feeds_derivation.chipload_mm)} mm/tooth ` +
        `(${t.feeds_derivation.chipload_source}, ${t.feeds_derivation.flutes_assumed} flutes assumed, ` +
        `surface speed ${fmt(t.feeds_derivation.surface_speed_m_min)} m/min; ${t.feeds_derivation.provenance})` +
        (t.feeds_derivation.clamps.length > 0
          ? `; CLAMPED ${t.feeds_derivation.clamps.map((c) => `${c.limit}: ${c.field} ${fmt(c.derived)} -> ${fmt(c.clamped_to)}`).join(", ")}`
          : "")
      : "";
    const holder = t.holder
      ? `; holder dia ${fmt(t.holder.dia_mm)} mm, stickout ${fmt(t.holder.length_mm)} mm ` +
        `(dia=${t.holder.sources.dia_mm}, length=${t.holder.sources.length_mm})` +
        // Required stickout (v428holder410regen): a
        // default-unproven length above the labelled default
        // is the setup instruction the deepest cut requires,
        // not an assumption — say so where the operator sets it.
        (t.holder.sources.length_mm === "default-unproven" &&
          t.holder.length_mm > DEFAULT_HOLDER_LENGTH_MM
          ? " — REQUIRED stickout for this job's deepest cut, set it at setup"
          : "")
      : "";
    lines.push(
      `${t.sequence}. T${t.tool_number} ${t.tool_id} ${t.name} (${t.kind}, dia ${fmt(t.dia_mm)} mm) — ` +
        `feed ${fmt(t.feed_mm_s)} mm/s, plunge ${fmt(t.plunge_mm_s)} mm/s, ${fmt(t.spindle_rpm)} rpm, ` +
        `stepdown ${fmt(t.stepdown_mm)} mm, stepover ${fmt(t.stepover_mm)} mm; layers: ${t.layers.join(", ") || "none"}${provenance}${derivation}${holder}`,
    );
  }
  lines.push("");
  lines.push("## Layers in order");
  if (packet.layers_in_order.length === 0) lines.push("- none planned");
  for (const l of packet.layers_in_order) {
    const tabs = l.tabs ? `, tabs x${l.tabs.count}` : "";
    lines.push(
      `${l.sequence}. ${l.layer} (${l.operation}/${l.kind}, ${l.tool_id}, est ${fmt(l.seconds)} s${tabs}${l.side ? `, side ${l.side}` : ""})${l.note ? ` — ${l.note}` : ""}`,
    );
  }
  lines.push("");
  lines.push("## Runtime");
  if (packet.runtime.plan) {
    const r = packet.runtime.plan;
    lines.push(
      `- Plan estimate: ${fmt(r.total_seconds)} s total (cutting ${fmt(r.cutting_seconds)} s + ` +
        `${r.tool_changes} tool change(s) ${fmt(r.change_seconds)} s)`,
    );
  } else {
    lines.push("- Plan estimate: none (no chosen plan)");
  }
  lines.push(
    packet.runtime.toolpaths_motion_seconds !== null
      ? `- Toolpath motion time: ${fmt(packet.runtime.toolpaths_motion_seconds)} s (measured from moves, apart from the plan estimate)`
      : "- Toolpath motion time: none (toolpaths not generated)",
  );
  lines.push("");
  lines.push("## Warnings — read before cutting");
  const w = packet.warnings;
  if (w.flags.length === 0 && w.dependency_warnings.length === 0) lines.push("- none recorded");
  for (const f of w.flags) lines.push(`- FLAG: ${f}`);
  for (const d of w.dependency_warnings) lines.push(`- Dependency: ${d}`);
  if (w.overcuts.length > 0) lines.push(`- Deliberate overcuts: ${w.overcuts.length} (see JSON)`);
  if (w.planner_skipped_layers.length > 0) {
    lines.push(`- Planner-skipped layers (left uncut by design): ${w.planner_skipped_layers.length} (see JSON)`);
  }
  if (w.toolpath_skipped.length > 0) lines.push(`- Toolpath-skipped loops: ${w.toolpath_skipped.length} (see JSON)`);
  if (w.excluded_parts.length > 0) lines.push(`- Excluded parts (did not fit): ${w.excluded_parts.length} (see JSON)`);
  if (w.thickness_choice_unmade) lines.push("- Thickness option NOT chosen yet — stock choice is still open");
  if (w.orientation_choice_unanswered) lines.push("- Orientation question unanswered — as-is classification is a guess");
  lines.push("");
  lines.push("## Missing stages");
  if (packet.missing_stages.length === 0) lines.push("- none");
  for (const m of packet.missing_stages) lines.push(`- ${m.stage}: ${m.detail}`);
  if (packet.inlay_pair_job) {
    const r = packet.inlay_pair_job;
    lines.push("");
    lines.push("## Inlay pair");
    lines.push(
      `- Role: ${r.role} — sibling job ${r.role === "plug" ? r.female_job_dir : r.plug_job_dir} ` +
        `(pair ${r.pair_id}, glue gap ${r.parameters.glue_gap_mm} mm, ` +
        `start depth ${r.parameters.start_depth_mm} mm, ` +
        `plug stock ${r.parameters.plug_stock_mm} mm)`,
    );
  }
  if (packet.activity_log) {
    const a = packet.activity_log;
    lines.push("");
    lines.push("## Agent activity");
    lines.push(
      `- Activity log: ${a.file} in the job dir (${a.entries} entr${a.entries === 1 ? "y" : "ies"}` +
        (a.last_tool ? `, last ${a.last_tool} ${a.last_outcome} seq ${a.last_seq}` : "") +
        (a.corrupt_lines > 0
          ? `, ${a.corrupt_lines} corrupt line(s) — activity_log_corrupt`
          : "") +
        ")",
    );
  }
  lines.push("");
  return lines.join("\n");
}

/** Emit the packet beside each posted G-code file:
 * gcode/<stem>.setup.json + gcode/<stem>.setup.md. The packet
 * is built once from the job as published on disk (fingerprinted
 * by the job.json bytes); every sheet's file gets the same
 * packet (sheets[] inside is per-sheet correct). Returns the
 * emitted paths relative to the job dir. */
export function emitSetupSheets(
  jobDir: string,
  gcodeFiles: string[],
  /** The just-published job, when the caller already holds it
   * (cmdGcode): re-reading + re-parsing a 188 MB job.json
   * beside the retained copy was pure peak
   * (v428kookabusgcodeoom). The fingerprint still hashes the
   * exact published bytes, streamed. */
  preloadedJob?: Record<string, unknown>,
): { file: string; markdown_file: string }[] {
  const jobPath = join(jobDir, "job.json");
  const job = (preloadedJob ??
    JSON.parse(readFileSync(jobPath, "utf-8"))) as Job;
  const hash = createHash("sha256");
  const fd = openSync(jobPath, "r");
  try {
    const buf = Buffer.alloc(1 << 20);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      hash.update(buf.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
  const sha = hash.digest("hex");
  const packet = buildSetupSheet(job, sha, activitySummary(jobDir));
  const json = `${JSON.stringify(packet, null, 2)}\n`;
  const md = renderSetupSheetMarkdown(packet);
  const emitted: { file: string; markdown_file: string }[] = [];
  for (const gcodeFile of gcodeFiles) {
    const stem = gcodeFile.replace(/\.[^/.]+$/, "");
    const file = `${stem}.setup.json`;
    const markdownFile = `${stem}.setup.md`;
    mkdirSync(join(jobDir, dirname(file)), { recursive: true });
    writeFileSync(join(jobDir, file), json);
    writeFileSync(join(jobDir, markdownFile), md);
    emitted.push({ file, markdown_file: markdownFile });
  }
  return emitted;
}
