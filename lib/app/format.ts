// app/format.ts — the human formatters (V4.7).
//
// A port of mldxf.py's format_job_human, format_check_human,
// summarize_plan_human, plan_summary, post_process_steps and
// _format_workholding_human. The --json envelope carries the
// same data as objects; these are the words a human reads.
// All of them read the job.json as a plain object, so
// every access is guarded the way the Python .get()s are.

import { pyFormatFixed } from "../geometry/index.ts";
import { CamwiseError, zZeroOf } from "../model/index.ts";
import { grainConstraintLines, nestingLine, pyStrFloat, thicknessOptionLines } from "../pipeline/index.ts";
import type { GrainConstraintRecord, NestingRecord, ThicknessOptions } from "../model/index.ts";
import {
  displayTools,
  inventoryState,
  flipProbeFlag,
  stockProbeFlag,
  toolpathsMotionLines,
} from "./assemble.ts";

type Obj = Record<string, unknown>;

function asObj(v: unknown): Obj {
  return typeof v === "object" && v !== null ? (v as Obj) : {};
}

function asArr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function num(v: unknown, fallback = 0): number {
  return typeof v === "number" ? v : fallback;
}

/** Python's str() of a value inside an f-string: a number
 * prints Python-style (14.0, not 14 — JSON.stringify writes
 * 14 where Python's json writes 14.0, so a bare
 * interpolation of a JSON number drops the ".0"); a missing
 * value prints "?" (the callers' `?? "?"` fallback). Strings
 * pass through unchanged. Exported for the library commands. */
export function pyRaw(v: unknown): string {
  if (v === null || v === undefined) return "?";
  if (typeof v === "number") return pyStrFloat(v);
  return String(v);
}

/** Python's str() of an INT field (rotate_z_deg in the layout
 * is 0/90/180/270 — an int, so str() gives "0", not "0.0").
 * A non-integral value falls back to pyRaw. Exported for the
 * library commands, whose int/float literals need the same
 * distinction. */
export function pyInt(v: unknown): string {
  if (typeof v === "number" && Number.isInteger(v)) return String(v);
  return pyRaw(v);
}

/** Post-processing steps for `camwise job` (mldxf.py
 * post_process_steps): the structured post_process list on
 * a single-part manifest, or the POST-PROCESS flag lines on
 * a multi-part manifest (which carries none structured —
 * the flags are the record there). */
export function postProcessSteps(manifest: Obj): string[] {
  const steps: string[] = [];
  for (const entry of asArr(manifest["post_process"])) {
    const e = asObj(entry);
    steps.push(
      `[${e["method"] ?? "?"}] ${e["feature"] ?? ""} ${e["params"] ?? ""} — ${e["step"] ?? ""}`,
    );
  }
  for (const flag of asArr(manifest["flags"])) {
    if (typeof flag === "string" && flag.includes("POST-PROCESS")) {
      steps.push(flag.includes("] ") ? flag.split("] ", 2)[1]! : flag);
    }
  }
  return steps;
}

/** 'Plan A: End Mill 1/8in + Drill 2.25 mm + End Mill 1/4in
 * — 3 tools, 2 changes, 7.0 min' — from the job's
 * ranked tool plan (mldxf.py plan_summary). When an
 * inventory was recorded, the tools are shown owned-first
 * and not-owned tools are marked explicitly; with no owned
 * info or no inventory recorded, the string is the plain
 * tool list, with no ownership marks. */
export function planSummary(manifest: Obj): string {
  const toolPlan = asObj(manifest["tool_plan"]);
  const plans = asArr(toolPlan["plans"]);
  if (plans.length === 0) {
    if (toolPlan["error"]) return `tool plan: no plan — ${toolPlan["error"]}`;
    return "";
  }
  const p = asObj(plans[0]);
  let tools: string;
  if (inventoryState(manifest) === "recorded") {
    tools = displayTools(p).text;
  } else {
    tools = asArr(p["tools"])
      .map((t) => (asObj(t)["name"] as string) ?? (asObj(t)["id"] as string) ?? "?")
      .join(" + ");
  }
  const minutes = num(p["total_seconds"]) / 60.0;
  return (
    `Plan ${p["id"] ?? "A"}: ${tools} — ${asArr(p["tools"]).length} tools, ` +
    `${p["tool_changes"] ?? 0} changes, ${pyFormatFixed(minutes, 1)} min`
  );
}

/** The job's Z-zero setting (docs-v3/z_zero.md): "top" by
 * default, "bottom" = bed zero. Missing reads as "top"
 * everywhere (lib/model/z_zero.ts), so an old job without
 * the key prints the default — shown explicitly, since an
 * absent line is what left the frame ambiguous. Read through
 * zZeroOf: a corrupt z_zero throws (as the named job_invalid,
 * the gcode.ts precedent) rather than printing "top" for a
 * frame nobody chose. The setting only — never a derived
 * part placement (Nov 27: Z-zero is independent of part
 * alignment). */
function zZeroLine(manifest: Obj): string {
  let zZero: ReturnType<typeof zZeroOf>;
  try {
    zZero = zZeroOf(manifest);
  } catch (e) {
    throw new CamwiseError("job_invalid", e instanceof Error ? e.message : String(e), 1);
  }
  return zZero === "bottom" ? "z-zero: bottom (bed zero)" : "z-zero: top";
}

/** One-paragraph human summary of a finished plan
 * (mldxf.py summarize_plan_human). */
export function summarizePlanHuman(manifest: Obj, jobDir: string): string {
  const parts = asArr(manifest["parts"]);
  const nParts = parts.length > 0 ? parts.length : 1;
  const nLayers = asArr(manifest["layers"]).length;
  const nFlags = asArr(manifest["flags"]).length;
  const lines = [`wrote ${jobDir}`, `${nParts} part(s), ${nLayers} layers, ${nFlags} flags`];
  lines.push(zZeroLine(manifest));
  const excluded = asArr(manifest["excluded_parts"]);
  if (excluded.length > 0) {
    // B8: the named list of the parts that do not fit — the
    // job is the fitting parts only (reasons: job.json
    // excluded_parts, report.md).
    lines.push(
      `excluded ${excluded.length} part(s) — do not fit the given material: ` +
        excluded.map((e) => asObj(e)["part"] ?? "?").join(", "),
    );
  }
  const plan = planSummary(manifest);
  if (plan !== "") lines.push(plan);
  const inlayPairJob = asObj(manifest["inlay_pair_job"]);
  if (inlayPairJob["role"] === "female") {
    lines.push(
      `inlay plug job: ${String(manifest["inlay_plug_job_dir"] ?? inlayPairJob["plug_job_dir"] ?? "?")} ` +
        `(male plug on ${String(asObj(inlayPairJob["parameters"])["plug_stock_mm"] ?? "?")} mm plug stock — ` +
        `run toolpaths/gcode/sim on both jobs)`,
    );
  }
  return lines.join("\n");
}

/** Human-readable workholding lines (mldxf.py
 * _format_workholding_human): the recommendation, one line
 * per clamp, alternatives, and the force-model note. Shared
 * by `camwise job` and `camwise guides` so both print the
 * same words as report.md carries. */
export function formatWorkholdingHuman(workholding: Obj, indent = ""): string[] {
  const lines: string[] = [`${indent}workholding:`];
  const rec = workholding["recommendation"];
  if (rec) lines.push(`${indent}  ${rec}`);
  const r = asObj(workholding["balance"]);
  if (Object.keys(r).length > 0) {
    lines.push(`${indent}  ${r["note"] ?? ""}`);
    const wc = asObj(r["worst_cut"]);
    if (Object.keys(wc).length > 0) {
      lines.push(
        `${indent}    worst cut: ${pyRaw(wc["force_n"])} N at (${pyRaw(wc["x_mm"])}, ${pyRaw(wc["y_mm"])}) on ${wc["layer"]}`,
      );
    }
  } else {
    const ro = asObj(workholding["restraint"]);
    if (Object.keys(ro).length > 0) {
      lines.push(
        `${indent}  restraint (old edge model — superseded; re-run guides for the contact balance): ${ro["verdict"]}`,
      );
    }
  }
  for (const c of asArr(workholding["clamps"])) {
    const cl = asObj(c);
    lines.push(
      `${indent}  - ${cl["clamp_id"]} (${cl["method"]}) at (${pyRaw(cl["x_mm"])}, ${pyRaw(cl["y_mm"])}) on ${cl["slot"]} — ${cl["reason"] ?? ""}`,
    );
    const fc = asObj(cl["force_check"]);
    if (fc["note"]) lines.push(`${indent}    force check: ${fc["note"]}`);
  }
  for (const a of asArr(workholding["alternatives"])) {
    const al = asObj(a);
    lines.push(`${indent}  - alternative ${al["method"]}: ${al["note"] ?? ""}`);
  }
  const fm = asObj(workholding["force_model"]);
  if (fm["note"]) lines.push(`${indent}  force model: ${fm["note"]}`);
  return lines;
}

/** The check result object (mldxf.py check_job_object):
 * per-part counts parsed from the child's stdout, plus
 * totals. */
export interface CheckJob {
  command: "check";
  source_step: string;
  path: string;
  parts: {
    label: string | null;
    layers: number;
    holes: number;
    pockets: number;
    flags: number;
    flag_text: string[];
  }[];
  totals: { layers: number; holes: number; pockets: number; flags: number };
  job_dir?: string;
  /** Parts excluded for not fitting the given material (B8):
   * the named list of the rest, with the reason each does
   * not fit. Absent when nothing was excluded. */
  excluded_parts?: { part: string; reason: string }[];
}

/** Human-readable `camwise check` output (mldxf.py
 * format_check_human). */
export function formatCheckHuman(job: CheckJob): string {
  const lines = [`${job.source_step}: ${job.path}-part classification`];
  for (const p of job.parts) {
    const label = p.label ?? "part";
    lines.push(
      `  ${label}: ${p.layers} layers, ${p.holes} holes, ${p.pockets} pockets, ${p.flags} flags`,
    );
    for (const f of p.flag_text) lines.push(`    FLAG: ${f}`);
  }
  const t = job.totals;
  lines.push(`total: ${t.layers} layers, ${t.holes} holes, ${t.pockets} pockets, ${t.flags} flags`);
  if (job.excluded_parts !== undefined && job.excluded_parts.length > 0) {
    lines.push(`excluded ${job.excluded_parts.length} part(s) — do not fit the given material:`);
    for (const ex of job.excluded_parts) lines.push(`  ${ex.part}: ${ex.reason}`);
  }
  return lines.join("\n");
}

/** Human-readable `camwise job` output (mldxf.py
 * format_job_human): plan, flags, post-processing steps,
 * layout — from job.json. */
export function formatJobHuman(manifest: Obj, jobDir: string): string {
  const lines: string[] = [
    `job: ${jobDir}`,
    `source: ${manifest["source_step"] ?? "?"} (job_version ${manifest["job_version"] ?? 2})`,
  ];
  const parts = asArr(manifest["parts"]);
  if (parts.length > 0) {
    lines.push(`parts (${parts.length}):`);
    for (const p of parts) {
      const part = asObj(p);
      let pos = "";
      if (part["x_mm"] !== null && part["x_mm"] !== undefined) {
        pos = ` at (${pyFormatFixed(num(part["x_mm"]), 1)}, ${pyFormatFixed(num(part["y_mm"]), 1)})`;
      }
      const footprint = asArr(part["footprint_mm"]);
      const footprintTxt =
        footprint.length === 2
          ? `[${pyStrFloat(num(footprint[0]))}, ${pyStrFloat(num(footprint[1]))}]`
          : "?";
      lines.push(
        `  - ${part["name"] ?? "?"}: ${footprintTxt} mm, ` +
          `${pyRaw(part["height_mm"])} mm tall${pos}, ${asArr(part["layers"]).length} layers`,
      );
    }
  } else {
    const stock = asObj(manifest["stock"]);
    if (Object.keys(stock).length > 0) {
      lines.push(
        `stock: ${pyFormatFixed(num(stock["x_max"]) - num(stock["x_min"]), 1)} x ` +
          `${pyFormatFixed(num(stock["y_max"]) - num(stock["y_min"]), 1)} x ` +
          // Python prints the thickness raw (str of the float:
          // 14.0, not 14) — pyStrFloat, not a bare interpolation
          // (JSON.stringify writes 14 where Python writes 14.0).
          `${stock["thickness"] == null ? "?" : pyStrFloat(num(stock["thickness"]))} mm`,
      );
    }
  }
  lines.push(`layers: ${asArr(manifest["layers"]).length}`);
  const layout = asArr(manifest["layout"]);
  if (layout.length > 0) {
    lines.push("layout:");
    for (const entry of layout) {
      const e = asObj(entry);
      lines.push(
        // rotate_z_deg is an INT in Python's layout (0/90/180/
        // 270 — str() gives "0", not "0.0"); the x/y/w/d are
        // floats (pyRaw). The parts' rotate_z_deg is a float,
        // but the layout's is the int.
        `  - ${e["name"] ?? "?"}: (${pyRaw(e["x_mm"])}, ${pyRaw(e["y_mm"])}) ${pyRaw(e["w_mm"])} x ${pyRaw(e["d_mm"])} mm, rotate_z ${pyInt(e["rotate_z_deg"])}`,
      );
    }
  }
  if (manifest["material"]) {
    const mat = asObj(manifest["material"]);
    lines.push(
      `material: ${pyFormatFixed(num(mat["x"]), 1)} x ${pyFormatFixed(num(mat["y"]), 1)} x ${pyFormatFixed(num(mat["thickness"]), 1)} mm`,
    );
  } else if (manifest["suggested_material"]) {
    const sug = asObj(manifest["suggested_material"]);
    lines.push(
      `suggested material: ${pyFormatFixed(num(sug["x"]), 0)} x ${pyFormatFixed(num(sug["y"]), 0)} x ${pyFormatFixed(num(sug["thickness"]), 0)} mm`,
    );
  }
  // F3: both priced thickness options, same words as
  // report.md — shown only when the record exists, so other
  // jobs print exactly as before. No silent default.
  if (manifest["thickness_options"]) {
    const optLines = thicknessOptionLines(manifest["thickness_options"] as ThicknessOptions);
    optLines[0] = optLines[0]!.replace("Thickness options", "thickness options:");
    lines.push(...optLines);
  }
  // NEb: true-shape nesting adjudication, same words as
  // report.md — shown only when the run opted in.
  if (manifest["nesting"]) {
    lines.push(nestingLine(manifest["nesting"] as NestingRecord));
  }
  // V4.21a: the sheet's grain direction, where the job's stock
  // is described — shown only when the sheet's grain was
  // recorded, so jobs without grain print exactly as before.
  if (manifest["grain_direction"] === "x" || manifest["grain_direction"] === "y") {
    lines.push(`grain direction: along ${manifest["grain_direction"] === "x" ? "X" : "Y"}`);
  }
  // Grain constraint (v428grainconstraint): constrained
  // parts + yield cost, same words as report.md — shown
  // only when the record exists.
  if (manifest["grain_constraint"]) {
    lines.push(
      ...grainConstraintLines(manifest["grain_constraint"] as GrainConstraintRecord),
    );
  }
  // Stock-zero probe (v428stockprobe): the configured cycle,
  // same words as the flag/report — shown only when opted in.
  if (manifest["stock_probe"]) {
    lines.push(
      stockProbeFlag(manifest["stock_probe"] as Parameters<typeof stockProbeFlag>[0]),
    );
    for (const p of asArr(manifest["stock_probe_programs"])) {
      const prog = asObj(p);
      lines.push(
        `stock probe program: ${prog["file"]} (${prog["post_id"]}, ${prog["verified"] === true ? "verified" : "UNVERIFIED — do not run"})`,
      );
    }
  }
  if (manifest["flip_probe"]) {
    lines.push(
      flipProbeFlag(manifest["flip_probe"] as Parameters<typeof flipProbeFlag>[0]),
    );
    for (const p of asArr(manifest["flip_probe_programs"])) {
      const prog = asObj(p);
      lines.push(
        `flip probe program: ${prog["file"]} (${prog["post_id"]}, ${prog["verified"] === true ? "verified" : "UNVERIFIED — do not run"})`,
      );
    }
  }
  // F11: the per-layer cut direction, in the same place — shown
  // only when the run configured one, so jobs without a
  // configured direction print exactly as before.
  if (manifest["cut_direction"] === "climb" || manifest["cut_direction"] === "conventional") {
    lines.push(`cut direction: ${manifest["cut_direction"]}`);
  }
  // V4.26: the job's Z-zero, in the same place — always
  // printed (missing reads as "top"), so the summary states
  // the setting the job was planned under.
  lines.push(zZeroLine(manifest));
  if (manifest["registration_pins"]) {
    const pins = asArr(manifest["registration_pins"]);
    lines.push(
      "registration pins: " +
        pins
          .map((p) => {
            const pin = asObj(p);
            return `(${pyFormatFixed(num(pin["x"]), 1)}, ${pyFormatFixed(num(pin["y"]), 1)}) D${pyFormatFixed(num(pin["diameter_mm"]), 0)}`;
          })
          .join(", "),
    );
  }
  const toolPlan = asObj(manifest["tool_plan"]);
  const state = inventoryState(manifest);
  if (state === "empty") {
    lines.push("tool inventory: none recorded — ownership unknown; plan shown without ownership marks");
  }
  for (const p of asArr(toolPlan["plans"])) {
    const plan = asObj(p);
    let tools: string;
    let nUnowned = 0;
    if (state === "recorded") {
      const d = displayTools(plan);
      tools = d.text;
      nUnowned = d.nUnowned;
    } else {
      tools = asArr(plan["tools"])
        .map((t) => (asObj(t)["name"] as string) ?? (asObj(t)["id"] as string) ?? "?")
        .join(", ");
    }
    lines.push(
      `  Plan ${plan["id"]}: ${tools} — ${pyFormatFixed(num(plan["total_seconds"]) / 60.0, 1)} min`,
    );
    if (nUnowned > 0) {
      lines.push(`    -> ${nUnowned} tool(s) not in your inventory — check before you cut (flagged, not dropped)`);
    }
  }
  const steps = postProcessSteps(manifest);
  const tp = manifest["toolpaths"];
  if (tp !== null && tp !== undefined) {
    const t = asObj(tp);
    const stats = asObj(t["stats"]);
    lines.push(
      `toolpaths (v3, plan ${t["plan"] ?? "?"}, clearance ${pyRaw(t["clearance_z_mm"])} mm): ` +
        `${stats["operations"] ?? "?"} operations, ${stats["moves"] ?? "?"} moves ` +
        `(${stats["rapid"] ?? "?"} rapid, ${stats["feed"] ?? "?"} feed, ${stats["arc"] ?? "?"} arc)`,
    );
    for (const op of asArr(t["operations"])) {
      const o = asObj(op);
      const moves = asArr(o["moves"]);
      const nRapid = moves.filter((m) => asObj(m)["t"] === "rapid").length;
      const nFeed = moves.filter((m) => asObj(m)["t"] === "feed").length;
      const nArc = moves.filter((m) => asObj(m)["t"] === "arc").length;
      const pass = asObj(o["pass"]);
      const stepIdx = pass["stepdown_index"];
      lines.push(
        `  - ${o["operation"] ?? "?"} ${o["layer"] ?? "?"} (${o["tool_id"] ?? "?"}, ${pass["kind"] ?? "?"}` +
          `${stepIdx !== null && stepIdx !== undefined ? ` #${stepIdx}` : ""}): ` +
          `${moves.length} moves (${nRapid} rapid, ${nFeed} feed, ${nArc} arc)`,
      );
    }
    for (const s of asArr(t["skipped"])) {
      const sk = asObj(s);
      lines.push(`  - SKIPPED ${sk["layer"] ?? "?"} loop ${sk["loop"] ?? "?"}: ${sk["reason"] ?? "?"}: ${sk["detail"] ?? ""}`);
    }
    if (asArr(t["skipped"]).length === 0) lines.push("  - no loops skipped");
    for (const line of toolpathsMotionLines(manifest, "  ")) lines.push(line);
  }
  const gc = manifest["gcode"];
  if (Array.isArray(gc) && gc.length > 0) {
    lines.push(`gcode (${gc.length} run(s)):`);
    for (const e of gc) {
      const entry = asObj(e);
      const stamp = entry["verified"] ? "verified" : "UNVERIFIED — do not run";
      lines.push(
        `  - ${entry["post_id"] ?? "?"}: ${entry["file"] ?? "?"} (${stamp}, sha ${String(entry["sha256"] ?? "").slice(0, 8)}…, ${entry["generated_at"] ?? "?"})`,
      );
    }
  }
  lines.push(`post-processing (${steps.length} steps):`);
  if (steps.length > 0) {
    for (const s of steps) lines.push(`  - ${s}`);
  } else {
    lines.push("  - none — part is fully prismatic");
  }
  const wh = manifest["workholding"];
  if (wh === null || wh === undefined) {
    lines.push(`workholding: no guides yet — run \`camwise guides ${jobDir}\``);
  } else if (typeof wh === "object") {
    lines.push(...formatWorkholdingHuman(asObj(wh), "  "));
  }
  const flags = asArr(manifest["flags"]);
  lines.push(`flags (${flags.length}):`);
  if (flags.length > 0) {
    for (const f of flags) lines.push(`  - ${f}`);
  } else {
    lines.push("  - none");
  }
  return lines.join("\n");
}
