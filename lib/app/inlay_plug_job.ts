// app/inlay_plug_job.ts — VCc inlay plug separate job/G-code
// split (v428inlayplugjob, Round 2 item 14).
//
// VCb (v428inlaypair) emits female pocket + male plug layers
// in ONE job, the male declared separate plug stock. That is
// not cuttable as two setups: the female G-code carries the
// male ops, and there is no plug job with its own stock /
// setup packet to hand the operator. Aspire's good idea is
// the inlay pair as two jobs; the legacy baggage dropped is
// manual layer export/split. Agentic-first: the agent emits
// female job + plug job with provenance linking the pair,
// the human approves the outcome.
//
// Split point: plan assembly, in the temp sibling dir before
// the swap (plan.ts) — so a refused split leaves the prior
// job dir untouched and no partial plug job, and a rerun's
// guides/toolpaths replay runs on the already-split female
// job. The female job keeps every non-male layer; the plug
// sibling `<out>-inlay-plug` keeps only the male layer(s) on
// plug_stock_mm stock, same XY footprint/origin (the plug
// blank is the female blank's footprint at plug thickness,
// so the glue-gap bbox offset measures directly and the
// operator aligns both blanks to the same origin). Male
// floor_z shifts to plug_stock - depth_total (the plug flat
// sits one pocket-depth below the plug top, backing =
// plug_stock - pocket_depth remains). Each side's tool plans
// are filtered (tools renumbered in planner sequence order,
// flat-clearing endmill spliced after its V-bit as the
// planner counts changes; cutting/change/total recomputed;
// inter-entry travel dropped, never repriced wrong), and
// manifest.txt / manifest_plan_<id>.txt / report.md are
// rewritten per side. The DXF is copied verbatim to both
// (no entity round-trip risk; job + manifest select the
// layers each setup cuts). Both jobs carry inlay_pair_job
// provenance (role, pair hash, both job ids/dirs, layers,
// parameters) and a split flag naming the sibling setup;
// each then runs toolpaths -> gcode (own .nc + setup
// packet) -> sim-verify on its own stock (geometry.ts: a
// plug-role job simulates its male ops, a legacy unsplit
// pair job keeps the VCb separate-stock exclusion).
//
// Scope: single-part (flat) jobs keep the VCc same-
// footprint plug blank. Multi-part jobs (VCd,
// v428inlaymultipart): the female job stays the multi-part
// sheet (parts/layout/suggested unchanged, males removed
// from layers/parts/tool plans/manifests/per-part dirs/
// flags) and the plug sibling is a flat nested sheet —
// only the male layers, DXF entities translated to
// shelf-packed placements (clamp margin + spacing gap,
// sheet area minimized over candidate row widths) on
// plug_stock_mm stock, provenance extended per pair (part,
// glue/start measured per part, female/original-male/
// nested-plug bboxes, plug layout). A plug pack that
// cannot fit the given material refuses
// inlay_plug_job_plug_oversize. A pair with toolpaths
// already generated, or a shape the split cannot prove
// (sheets/flip, degenerate/missing male geometry) refuses
// by name before any swap rather than emitting an
// uncuttable pair. No male/female pair layers: null,
// byte-identical path (inlay off/absent and the
// inlay_pair_unavailable plain classification).

import { createHash } from "node:crypto";
import {
  copyFileSync, existsSync, mkdirSync, readFileSync,
  readdirSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { CamwiseError, type InlayPairJobRecord } from "../model/index.ts";
import {
  extractEntities, writeDxf, type DxfEntity,
} from "../geometry/index.ts";
import { formatToolPlanReport } from "../pipeline/index.ts";
import {
  canonicalJsonBytes, collectOutputs, makeTempSibling,
} from "./assemble.ts";

type Obj = Record<string, any>;

export interface InlaySplitResult {
  femaleJob: Obj;
  plugJob: Obj;
  /** Temp sibling holding the plug job; caller swaps it to
   * plugOutdir after the female swap and removes it on any
   * failure (no partial plug job). */
  plugTmpDir: string;
  plugOutdir: string;
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const round1 = (v: number): number => Math.round(v * 10) / 10;
const round3 = (v: number): number => Math.round(v * 1000) / 1000;
const fmt = (v: number): string => v.toFixed(2);

function fail(name: CamwiseError["errorName"], message: string): never {
  throw new CamwiseError(name, message, 1);
}

interface PairLayer {
  layer: Obj;
  name: string;
  role: "female" | "male";
  base: string;
  pair: Obj;
}

function pairLayers(job: Obj): PairLayer[] {
  const out: PairLayer[] = [];
  for (const layer of (job.layers ?? []) as Obj[]) {
    const pair = layer?.est?.inlay_pair;
    if (!pair || (pair.role !== "female" && pair.role !== "male")) continue;
    const name = String(layer.layer);
    const suffix = pair.role === "female" ? "_FEMALE" : "_MALE";
    out.push({
      layer,
      name,
      role: pair.role,
      base: name.endsWith(suffix) ? name.slice(0, -suffix.length) : name,
      pair,
    });
  }
  return out;
}

/** Filter one tool plan to the kept layers: planner tool
 * sequence (layer tool, then its flat-clearing endmill),
 * tools renumbered in first-use order, changes = sequence
 * transitions (the planner's count), cutting = kept layer
 * seconds, change/total recomputed, travel fields dropped
 * (the filtered order's inter-entry travel was never
 * priced — absent, not wrong). */
function filterPlan(plan: Obj, kept: Set<string>, jobLayers: Map<string, Obj>): Obj {
  const layers = ((plan.layers ?? []) as Obj[]).filter((l) => kept.has(l.layer));
  const toolsById = new Map<string, Obj>(
    ((plan.tools ?? []) as Obj[]).map((t) => [t.id, t]),
  );
  const seq: string[] = [];
  for (const entry of layers) {
    seq.push(entry.tool_id);
    const jobLayer = jobLayers.get(entry.layer);
    const dia = entry.operation === "vcarve"
      ? jobLayer?.est?.flat_endmill_dia_mm
      : undefined;
    const vbit = toolsById.get(entry.tool_id);
    if (
      typeof dia === "number" && Number.isFinite(dia) && dia > 0 &&
      vbit && dia <= vbit.dia_mm + 1e-9
    ) {
      const flat = ((plan.tools ?? []) as Obj[]).find(
        (t) => t.kind === "endmill" && Math.abs(t.dia_mm - dia) < 1e-9,
      );
      if (flat) seq.push(flat.id);
    }
  }
  const tools: Obj[] = [];
  for (const id of seq) {
    if (tools.some((t) => t.id === id)) continue;
    const tool = toolsById.get(id);
    if (tool) tools.push({ ...clone(tool), tool_number: tools.length + 1 });
  }
  let changes = 0;
  let prev: string | null = null;
  for (const id of seq) {
    if (prev !== null && id !== prev) changes += 1;
    prev = id;
  }
  const cutting = round1(layers.reduce((a, l) => a + (l.seconds ?? 0), 0));
  const changeSeconds = round1(changes * (plan.tool_change_seconds ?? 0));
  const {
    travel_mm: _t, travel_priced_seconds: _tp,
    first_entry_approach_seconds: _fe, ...rest
  } = clone(plan);
  void _t; void _tp; void _fe;
  return {
    ...rest,
    layers,
    tools,
    tool_changes: changes,
    cutting_seconds: cutting,
    change_seconds: changeSeconds,
    total_seconds: round1(cutting + changeSeconds),
    overcuts: ((plan.overcuts ?? []) as Obj[]).filter((o) => kept.has(o.layer)),
    skipped: ((plan.skipped ?? []) as Obj[]).filter((s) => kept.has(s.layer)),
    dependency_warnings: ((plan.dependency_warnings ?? []) as string[]).filter(
      (w) =>
        (!w.includes("_MALE") && !w.includes("_FEMALE")) ||
        [...kept].some((k) => w.includes(k)),
    ),
  };
}

function filterToolPlan(job: Obj, kept: Set<string>): Obj {
  const jobLayers = new Map<string, Obj>(
    ((job.layers ?? []) as Obj[]).map((l) => [l.layer, l]),
  );
  const plans = ((job.tool_plan?.plans ?? []) as Obj[]).map((p) =>
    filterPlan(p, kept, jobLayers),
  );
  // Chosen = fastest filtered plan (the planner's ranking
  // rule), ties keep the original order.
  let chosen = plans[0]?.id ?? job.tool_plan?.chosen ?? null;
  let best = Infinity;
  for (const p of plans) {
    if (p.total_seconds < best) {
      best = p.total_seconds;
      chosen = p.id;
    }
  }
  return { chosen, error: job.tool_plan?.error ?? null, plans };
}

/** Filter a manifest.txt to the kept layers/tools of one
 * filtered plan, preserving the exact line formats (tabs /
 * skipped / overcut / post lines ride only for kept layers;
 * the # plan line is rewritten from the filtered totals). */
function filterManifest(text: string, plan: Obj, kept: Set<string>): string {
  const toolNumber = new Map<string, number>(
    (plan.tools as Obj[]).map((t) => [t.id, t.tool_number]),
  );
  const mins = (plan.total_seconds ?? 0) / 60;
  const planLine =
    `# plan: ${plan.id} — ${plan.tools.length} tool(s), ${plan.tool_changes} change(s), ` +
    `est ${mins.toFixed(1)} min (cutting ${(plan.cutting_seconds / 60).toFixed(1)} + ` +
    `changes ${(plan.change_seconds / 60).toFixed(1)} @ ${(plan.tool_change_seconds ?? 0).toFixed(0)} s/change)`;
  const out: string[] = [];
  for (const line of text.split("\n")) {
    if (line === "") continue;
    if (line.startsWith("# dxf:")) {
      out.push(line);
    } else if (line.startsWith("# plan:")) {
      out.push(planLine);
    } else if (line.startsWith("# tool: ")) {
      const fields = line.slice("# tool: ".length).split("|");
      const num = toolNumber.get(fields[0]!);
      if (num !== undefined) {
        fields[3] = String(num);
        out.push(`# tool: ${fields.join("|")}`);
      }
    } else if (
      line.startsWith("# tabs: ") || line.startsWith("# skipped: ") ||
      line.startsWith("# overcut: ") || line.startsWith("# post: ")
    ) {
      const layer = line.slice(line.indexOf(": ") + 2).split("|")[0]!;
      if (kept.has(layer)) out.push(line);
    } else if (line.startsWith("#")) {
      out.push(line);
    } else if (kept.has(line.split("|")[0]!)) {
      out.push(line);
    }
  }
  return `${out.join("\n")}\n`;
}

function splitReport(
  job: Obj,
  title: string,
  inventorySection: string,
  provenanceLines: string[],
): string {
  const stock = job.stock ?? {};
  const w = (stock.x_max ?? 0) - (stock.x_min ?? 0);
  const d = (stock.y_max ?? 0) - (stock.y_min ?? 0);
  const lines: string[] = [`# ${title}`, ""];
  if (typeof stock.thickness === "number") {
    lines.push(
      `Stock: ${fmt(w)} x ${fmt(d)} x ${fmt(stock.thickness)} mm, ` +
        `Z ${fmt(stock.z_min ?? 0)}..${fmt(stock.z_max ?? 0)}`,
      "",
    );
  }
  if (Array.isArray(job.parts) && job.parts.length > 0) {
    lines.push(`Parts (${job.parts.length}):`, "");
    for (const part of job.parts as Obj[]) {
      lines.push(
        `- ${part.name}: layers ${(part.layers ?? []).join(", ")}` +
          (typeof part.x_mm === "number"
            ? ` at (${fmt(part.x_mm)}, ${fmt(part.y_mm ?? 0)})`
            : ""),
      );
    }
    lines.push("");
  }
  if (job.material) {
    lines.push(
      `Material: ${job.material.x} x ${job.material.y} x ${job.material.thickness} mm.`,
      "",
    );
  } else if (job.suggested_material) {
    const s = job.suggested_material;
    lines.push(
      `Material: none given — suggested ${s.x} x ${s.y} x ${s.thickness} mm ` +
        (Array.isArray(job.parts) && job.parts.length > 0
          ? `(multi-part sheet footprint rounded up to 10 mm).`
          : `(footprint rounded up to 10 mm).`),
      "",
    );
  }
  const layers = (job.layers ?? []) as Obj[];
  lines.push(`Layers (${layers.length}):`, "");
  for (const l of layers) {
    lines.push(
      `- ${l.layer}: ${l.operation}, start ${fmt(l.start_depth)}, ` +
        `cut ${fmt(l.cut_depth)}, ${l.segment_count} segments`,
    );
  }
  lines.push("");
  const plans = (job.tool_plan?.plans ?? []) as Obj[];
  if (plans.length > 0) {
    const chosen = plans.find((p) => p.id === job.tool_plan.chosen) ?? plans[0]!;
    const reportPlans = [chosen, ...plans.filter((p) => p.id !== chosen.id)];
    lines.push(
      "Tool plan (recommendations from standard sizes — review against your VCarve library):",
      ...formatToolPlanReport({
        plans: reportPlans as never,
        error: job.tool_plan.error ?? null,
      }),
      "",
    );
  }
  lines.push(...provenanceLines, "");
  const flags = (job.flags ?? []) as string[];
  lines.push("Flags — read before cutting:");
  for (const f of flags) lines.push(`- ${f}`);
  lines.push("");
  if (inventorySection) lines.push(inventorySection.replace(/\n+$/, ""), "");
  return `${lines.join("\n")}\n`;
}

function copyTree(src: string, dst: string): void {
  mkdirSync(dst, { recursive: true });
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    const from = join(src, entry.name);
    const to = join(dst, entry.name);
    if (entry.isDirectory()) copyTree(from, to);
    else if (entry.isFile()) copyFileSync(from, to);
  }
}

/** Write one split side into its dir: filtered manifests,
 * rebuilt report, outputs collected, job.json + manifest.json
 * as byte-identical canonical JSON (the assembly rule). */
function publishSide(
  dir: string,
  job: Obj,
  manifestByPlan: Map<string, string>,
  title: string,
  inventorySection: string,
  provenanceLines: string[],
): void {
  const kept = new Set<string>((job.layers as Obj[]).map((l) => l.layer));
  const plans = (job.tool_plan?.plans ?? []) as Obj[];
  const written = new Set<string>();
  for (const plan of plans) {
    const original = manifestByPlan.get(plan.id);
    if (original === undefined) continue;
    const file = plan.id === job.tool_plan.chosen
      ? "manifest.txt"
      : `manifest_plan_${plan.id}.txt`;
    writeFileSync(join(dir, file), filterManifest(original, plan, kept));
    written.add(file);
  }
  for (const entry of readdirSync(dir)) {
    if (/^manifest(_plan_.+)?\.txt$/.test(entry) && !written.has(entry)) {
      rmSync(join(dir, entry), { force: true });
    }
  }
  writeFileSync(
    join(dir, "report.md"),
    splitReport(job, title, inventorySection, provenanceLines),
  );
  job.outputs = collectOutputs(dir);
  const blob = canonicalJsonBytes(job);
  writeFileSync(join(dir, "job.json"), blob);
  writeFileSync(join(dir, "manifest.json"), blob);
}

interface PlugPlacement {
  male: PairLayer;
  bbox: [number, number, number, number];
  x: number;
  y: number;
  w: number;
  d: number;
}

interface PlugPack {
  placements: PlugPlacement[];
  sheetW: number;
  sheetH: number;
  margin: number;
  gap: number;
}

/** Shelf-pack the male plug bboxes on plug stock (VCd):
 * clamp margin + spacing gap, rows in height order, sheet
 * area minimized over candidate row widths. A given
 * material bounds the sheet in either blank orientation —
 * a pack that cannot fit refuses inlay_plug_job_plug_
 * oversize by name, never a plug sheet the operator's
 * blank cannot hold. */
function packPlugs(job: Obj, males: PairLayer[]): PlugPack {
  const margin =
    typeof job.clamp_margin_mm === "number" &&
    Number.isFinite(job.clamp_margin_mm) && job.clamp_margin_mm >= 0
      ? job.clamp_margin_mm
      : 15;
  const gapRaw = job.spacing?.gap_mm;
  const gap = Math.max(
    10,
    typeof gapRaw === "number" && Number.isFinite(gapRaw) ? gapRaw : 10,
  );
  const items = males.map((male) => {
    const bbox = male.layer.est?.bbox_mm;
    if (
      !Array.isArray(bbox) || bbox.length !== 4 ||
      bbox.some((v: unknown) => typeof v !== "number" || !Number.isFinite(v)) ||
      !(bbox[2] > bbox[0]) || !(bbox[3] > bbox[1])
    ) {
      fail(
        "inlay_plug_job_unsupported_shape",
        `inlay_plug_job_unsupported_shape: male plug layer ${male.name} carries ` +
          `a degenerate bbox ${JSON.stringify(bbox ?? null)} — the plug cannot be ` +
          `nested on plug stock; refusing to emit a plug job`,
      );
    }
    return {
      male,
      bbox: bbox as [number, number, number, number],
      w: bbox[2] - bbox[0],
      d: bbox[3] - bbox[1],
    };
  });
  const sorted = [...items].sort(
    (a, b) =>
      round3(b.d) - round3(a.d) || round3(b.w) - round3(a.w) ||
      a.male.name.localeCompare(b.male.name),
  );
  const pack = (widthLimit: number): PlugPack | null => {
    if (sorted.some((it) => it.w > widthLimit + 1e-9)) return null;
    const placements: PlugPlacement[] = [];
    let x = margin;
    let y = margin;
    let rowH = 0;
    let sheetW = 0;
    for (const it of sorted) {
      if (x > margin && x + it.w > margin + widthLimit + 1e-9) {
        y += rowH + gap;
        x = margin;
        rowH = 0;
      }
      placements.push({ male: it.male, bbox: it.bbox, x, y, w: it.w, d: it.d });
      x += it.w + gap;
      rowH = Math.max(rowH, it.d);
      sheetW = Math.max(sheetW, x - gap + margin);
    }
    return { placements, sheetW, sheetH: y + rowH + margin, margin, gap };
  };
  const better = (a: PlugPack, b: PlugPack | null): boolean =>
    b === null ||
    a.sheetW * a.sheetH < b.sheetW * b.sheetH - 1e-9 ||
    (Math.abs(a.sheetW * a.sheetH - b.sheetW * b.sheetH) <= 1e-9 &&
      (a.sheetW + a.sheetH < b.sheetW + b.sheetH - 1e-9 ||
        (Math.abs(a.sheetW + a.sheetH - (b.sheetW + b.sheetH)) <= 1e-9 &&
          a.sheetW < b.sheetW)));
  const material = job.material;
  if (
    material && typeof material.x === "number" && typeof material.y === "number" &&
    Number.isFinite(material.x) && Number.isFinite(material.y)
  ) {
    let best: PlugPack | null = null;
    for (const [blankW, blankH] of [[material.x, material.y], [material.y, material.x]]) {
      const packed = pack(blankW - 2 * margin);
      if (
        packed && packed.sheetW <= blankW + 1e-9 && packed.sheetH <= blankH + 1e-9 &&
        better(packed, best)
      ) {
        best = packed;
      }
    }
    if (!best) {
      const widest = Math.max(...items.map((it) => it.w));
      fail(
        "inlay_plug_job_plug_oversize",
        `inlay_plug_job_plug_oversize: ${items.length} male plug(s) ` +
          `(${items.map((it) => `${it.male.name} ${fmt(it.w)}x${fmt(it.d)}`).join(", ")}) ` +
          `nested at ${fmt(margin)} mm margin / ${fmt(gap)} mm gap do not fit the ` +
          `given material ${fmt(material.x)}x${fmt(material.y)} mm in either ` +
          `orientation (widest plug ${fmt(widest)} mm) — give larger plug stock ` +
          `material or plan fewer inlay parts per sheet; no partial plug job`,
      );
    }
    return best!;
  }
  const limits = new Set<number>();
  let prefix = 0;
  sorted.forEach((it, i) => {
    prefix += it.w + (i > 0 ? gap : 0);
    limits.add(prefix);
  });
  const suggestedX = job.suggested_material?.x;
  if (typeof suggestedX === "number" && suggestedX > 2 * margin) {
    limits.add(suggestedX - 2 * margin);
  }
  limits.add(Math.ceil(Math.sqrt(items.reduce((a, it) => a + it.w * it.d, 0))));
  let best: PlugPack | null = null;
  for (const limit of limits) {
    const packed = pack(limit);
    if (packed && better(packed, best)) best = packed;
  }
  return best!;
}

/** Translate the male layers' DXF entities to their nested
 * plug placements (VCd). The female DXF stays verbatim;
 * the plug DXF carries only male entities at plug-sheet
 * coordinates. Missing/untranslatable male geometry
 * refuses by name before anything is written. */
function translatedPlugDxf(
  tmpDir: string,
  manifestText: string | undefined,
  pack: PlugPack,
): { file: string; text: string } {
  const named = manifestText?.match(/^# dxf: (.+)$/m)?.[1]?.trim();
  const dxfs = readdirSync(tmpDir).filter((f) => f.toLowerCase().endsWith(".dxf"));
  const file = named && dxfs.includes(named)
    ? named
    : dxfs.length === 1
      ? dxfs[0]!
      : undefined;
  if (!file) {
    fail(
      "inlay_plug_job_unsupported_shape",
      `inlay_plug_job_unsupported_shape: the multi-part inlay job carries ` +
        `${dxfs.length} root DXF file(s) and the manifest names ` +
        `${named ?? "none"} — the male plug geometry cannot be nested; ` +
        `refusing to emit a plug job`,
    );
  }
  let ents: DxfEntity[];
  try {
    ents = extractEntities(readFileSync(join(tmpDir, file!), "utf-8"));
  } catch (e) {
    fail(
      "inlay_plug_job_unsupported_shape",
      `inlay_plug_job_unsupported_shape: could not read male plug geometry ` +
        `from ${file} (${e instanceof Error ? e.message : String(e)}) — ` +
        `refusing to emit a plug job`,
    );
  }
  const byMale = new Map(pack.placements.map((pl) => [pl.male.name, pl]));
  const seen = new Set<string>();
  const out: DxfEntity[] = [];
  for (const ent of ents!) {
    const pl = byMale.get(ent.layer);
    if (!pl) continue;
    seen.add(ent.layer);
    const dx = pl.x - pl.bbox[0];
    const dy = pl.y - pl.bbox[1];
    if (ent.type === "LINE") {
      out.push({ ...ent, x1: ent.x1 + dx, y1: ent.y1 + dy, x2: ent.x2 + dx, y2: ent.y2 + dy });
    } else if (ent.type === "CIRCLE" || ent.type === "ARC") {
      out.push({ ...ent, cx: ent.cx + dx, cy: ent.cy + dy });
    } else if (ent.type === "LWPOLYLINE") {
      out.push({ ...ent, pts: ent.pts.map((pt) => ({ x: pt.x + dx, y: pt.y + dy })) });
    } else {
      fail(
        "inlay_plug_job_unsupported_shape",
        `inlay_plug_job_unsupported_shape: male plug layer ${ent.layer} carries ` +
          `${ent.ent} DXF geometry the plug nesting cannot translate — ` +
          `refusing to emit a plug job`,
      );
    }
  }
  for (const pl of pack.placements) {
    if (!seen.has(pl.male.name)) {
      fail(
        "inlay_plug_job_unsupported_shape",
        `inlay_plug_job_unsupported_shape: male plug layer ${pl.male.name} has ` +
          `no entities in ${file} — the plug cannot be nested; refusing to ` +
          `emit a plug job`,
      );
    }
  }
  return {
    file: file!,
    text: writeDxf(out, pack.placements.map((pl) => pl.male.name)),
  };
}

/**
 * Split an assembled inlay pair job in its temp dir into the
 * female job (rewritten in place in tmpDir) + a plug job in
 * a fresh temp sibling. Returns null when the job carries no
 * inlay pair layers (inlay off/absent/unavailable — the
 * byte-identical path). Every refusal is by name and happens
 * before anything is written or swapped.
 */
export function splitInlayPlugJob(args: {
  tmpDir: string;
  outdir: string;
  job: Obj;
}): InlaySplitResult | null {
  const { tmpDir, job } = args;
  const outdir = resolve(args.outdir);
  const pairs = pairLayers(job);
  if (pairs.length === 0) return null;

  const females = pairs.filter((p) => p.role === "female");
  const males = pairs.filter((p) => p.role === "male");
  if (males.length > 0 && females.length === 0) {
    fail(
      "inlay_plug_job_missing_female",
      `inlay_plug_job_missing_female: male plug layer(s) ${males.map((m) => m.name).join(", ")} ` +
        `have no female pocket layer — the plug has nothing to seat into; refusing to emit a plug job`,
    );
  }
  if (females.length > 0 && males.length === 0) {
    fail(
      "inlay_plug_job_missing_male",
      `inlay_plug_job_missing_male: female pocket layer(s) ${females.map((f) => f.name).join(", ")} ` +
        `have no male plug layer — the pair is incomplete; refusing to split`,
    );
  }
  for (const male of males) {
    if (!females.some((f) => f.base === male.base)) {
      fail(
        "inlay_plug_job_missing_female",
        `inlay_plug_job_missing_female: male plug layer ${male.name} has no matching ` +
          `female pocket layer ${male.base}_FEMALE — refusing to emit a plug job`,
      );
    }
  }
  for (const female of females) {
    if (!males.some((m) => m.base === female.base)) {
      fail(
        "inlay_plug_job_missing_male",
        `inlay_plug_job_missing_male: female pocket layer ${female.name} has no matching ` +
          `male plug layer ${female.base}_MALE — refusing to split`,
      );
    }
  }
  const multipart = Array.isArray(job.parts) && job.parts.length > 0;
  for (const side of [females, males]) {
    const seenBases = new Set<string>();
    for (const p of side) {
      if (seenBases.has(p.base)) {
        fail(
          "inlay_plug_job_unsupported_shape",
          `inlay_plug_job_unsupported_shape: duplicate inlay ${p.role} layer base ` +
            `${p.base} — the pair matching is ambiguous; refusing to split`,
        );
      }
      seenBases.add(p.base);
    }
  }
  if (job.toolpaths || job.sheets || job.flip_registration) {
    fail(
      "inlay_plug_job_unsupported_shape",
      `inlay_plug_job_unsupported_shape: the inlay pair job already carries ` +
        `${job.toolpaths ? "toolpaths" : job.sheets ? "sheets" : "flip_registration"} — ` +
        `the split runs at plan assembly before toolpaths; re-plan the job to split the pair`,
    );
  }

  const params = males[0]!.pair;
  const glue = params.glue_gap_mm;
  const start = params.start_depth_mm;
  const plugStock = params.plug_stock_mm;
  for (const male of males) {
    const p = male.pair;
    if (
      p.glue_gap_mm !== glue || p.start_depth_mm !== start ||
      p.plug_stock_mm !== plugStock
    ) {
      fail(
        "inlay_plug_job_unsupported_shape",
        `inlay_plug_job_unsupported_shape: male layer ${male.name} carries different ` +
          `inlay parameters than ${males[0]!.name} — one plug job carries one parameter set`,
      );
    }
    if (
      typeof plugStock !== "number" || !Number.isFinite(plugStock) ||
      plugStock <= p.pocket_depth_mm
    ) {
      fail(
        "inlay_pair_plug_stock_too_thin",
        `inlay_pair_plug_stock_too_thin: vcarve.inlay.plug_stock_mm ${plugStock} mm <= ` +
          `pocket depth ${p.pocket_depth_mm} mm — no backing would remain on the plug; ` +
          `refusing to emit a plug job`,
      );
    }
  }

  // VCd: nest the plugs before anything is written — an
  // oversize/degenerate pack refuses with no partial plug.
  const plugPack = multipart ? packPlugs(job, males) : null;
  const placementByMale = new Map(
    (plugPack?.placements ?? []).map((pl) => [pl.male.name, pl]),
  );
  const ceil10 = (v: number): number => Math.ceil(v / 10) * 10;
  const plugSheet = plugPack
    ? {
        x: ceil10(plugPack.sheetW),
        y: ceil10(plugPack.sheetH),
      }
    : null;

  const plugOutdir = `${outdir}-inlay-plug`;
  const femaleJobId = basename(outdir);
  const plugJobId = basename(plugOutdir);
  // Unwritable/unrelated sibling: refuse before writing
  // anything. A prior plug job for this female (re-plan /
  // female rerun) is replaced by the swap, like the female
  // job itself; anything else at that path is the operator's.
  if (existsSync(plugOutdir)) {
    let prior: Obj | null = null;
    try {
      if (statSync(plugOutdir).isDirectory()) {
        prior = JSON.parse(
          readFileSync(join(plugOutdir, "job.json"), "utf-8"),
        ) as Obj;
      }
    } catch {
      prior = null;
    }
    const rec = prior?.inlay_pair_job;
    if (!rec || rec.role !== "plug" || rec.female_job_id !== femaleJobId) {
      fail(
        "inlay_plug_job_unwritable",
        `inlay_plug_job_unwritable: plug job dir ${plugOutdir} already exists and is not ` +
          `a prior inlay plug job for ${femaleJobId} — refusing to overwrite it; ` +
          `move it aside or plan to a different --out`,
      );
    }
  }

  const femaleNames = females.map((f) => f.name);
  const maleNames = males.map((m) => m.name);
  const parameters = {
    glue_gap_mm: glue,
    start_depth_mm: start,
    plug_stock_mm: plugStock,
  };
  const pairSha256 = createHash("sha256")
    .update(canonicalJsonBytes({
      source_step_sha256: job.source_step_sha256 ?? null,
      female_job_id: femaleJobId,
      plug_job_id: plugJobId,
      parameters,
      female_layers: females.map((f) => ({
        layer: f.name, bbox_mm: f.layer.est?.bbox_mm ?? null,
        pocket_depth_mm: f.pair.pocket_depth_mm, proud_mm: f.pair.proud_mm,
      })),
      male_layers: males.map((m) => ({
        layer: m.name, bbox_mm: m.layer.est?.bbox_mm ?? null,
        pocket_depth_mm: m.pair.pocket_depth_mm, proud_mm: m.pair.proud_mm,
      })),
      ...(plugPack
        ? {
            plug_layout: {
              sheet_mm: [plugSheet!.x, plugSheet!.y],
              margin_mm: plugPack.margin,
              gap_mm: plugPack.gap,
              placements: plugPack.placements.map((pl) => ({
                male_layer: pl.male.name,
                part: pl.male.layer.part ?? null,
                x_mm: round3(pl.x), y_mm: round3(pl.y),
                w_mm: round3(pl.w), d_mm: round3(pl.d),
              })),
            },
          }
        : {}),
    }))
    .digest("hex");
  const record = (role: "female" | "plug"): InlayPairJobRecord => ({
    role,
    pair_id: pairSha256.slice(0, 16),
    pair_sha256: pairSha256,
    female_job_id: femaleJobId,
    plug_job_id: plugJobId,
    female_job_dir: femaleJobId,
    plug_job_dir: plugJobId,
    female_layers: femaleNames,
    male_layers: maleNames,
    parameters,
    pairs: males.map((m) => {
      const female = females.find((f) => f.base === m.base)!;
      const pl = placementByMale.get(m.name);
      return {
        female_layer: `${m.base}_FEMALE`,
        male_layer: m.name,
        pocket_depth_mm: m.pair.pocket_depth_mm,
        proud_mm: m.pair.proud_mm,
        ...(multipart
          ? {
              part: String(m.layer.part ?? female.layer.part ?? ""),
              glue_gap_mm: m.pair.glue_gap_mm,
              start_depth_mm: m.pair.start_depth_mm,
              female_bbox_mm: female.layer.est?.bbox_mm ?? null,
              male_bbox_mm: m.layer.est?.bbox_mm ?? null,
              plug_bbox_mm: pl
                ? [round3(pl.x), round3(pl.y), round3(pl.x + pl.w), round3(pl.y + pl.d)]
                : null,
            }
          : {}),
      };
    }),
    ...(plugPack
      ? {
          multipart: true,
          female_parts: (job.parts as Obj[]).map((part) => String(part.name)),
          plug_layout: {
            sheet_mm: [plugSheet!.x, plugSheet!.y] as [number, number],
            margin_mm: plugPack.margin,
            gap_mm: plugPack.gap,
            placements: plugPack.placements.map((pl) => ({
              male_layer: pl.male.name,
              part: String(pl.male.layer.part ?? ""),
              x_mm: round3(pl.x), y_mm: round3(pl.y),
              w_mm: round3(pl.w), d_mm: round3(pl.d),
            })),
          },
        }
      : {}),
  });
  const proud = males[0]!.pair.proud_mm;
  const backing = plugStock - males[0]!.pair.pocket_depth_mm;
  const backings = males.map((m) => plugStock - m.pair.pocket_depth_mm);
  const backingText = Math.min(...backings) === Math.max(...backings)
    ? `${fmt(backing)} mm`
    : `${fmt(Math.min(...backings))}-${fmt(Math.max(...backings))} mm`;
  const femaleFlag = multipart
    ? `inlay_plug_job: female pocket job — the male plugs (${maleNames.join(", ")}) ` +
      `are a separate nested job in sibling dir ${plugJobId} on ${fmt(plugStock)} mm plug ` +
      `stock (sheet ${fmt(plugSheet!.x)}x${fmt(plugSheet!.y)} mm, glue gap ${fmt(glue)} mm, ` +
      `start depth ${fmt(start)} mm, backing ${backingText}); cut both setups, glue each ` +
      `plug into its part's pocket proud ${fmt(Math.max(0, proud))} mm, sand flush after glue-up`
    : `inlay_plug_job: female pocket job — the male plug (${maleNames.join(", ")}) ` +
      `is a separate job in sibling dir ${plugJobId} on ${fmt(plugStock)} mm plug stock ` +
      `(glue gap ${fmt(glue)} mm, start depth ${fmt(start)} mm, backing ${fmt(backing)} mm); ` +
      `cut both setups aligned to the same XY origin, glue the plug in proud ` +
      `${fmt(Math.max(0, proud))} mm, sand flush after glue-up`;
  const plugFlag = multipart
    ? `inlay_plug_job: male plug job for female job ${femaleJobId} — cut ` +
      `${maleNames.join(", ")} nested on ${fmt(plugStock)} mm plug stock ` +
      `(sheet ${fmt(plugSheet!.x)}x${fmt(plugSheet!.y)} mm at ${fmt(plugPack!.margin)} mm ` +
      `margin / ${fmt(plugPack!.gap)} mm gap, glue gap ${fmt(glue)} mm, start depth ` +
      `${fmt(start)} mm, backing ${backingText} remains); glue each plug into its ` +
      `part's female pocket proud ${fmt(Math.max(0, proud))} mm, sand flush after ` +
      `glue-up; rerun the female job to regenerate the pair (this plug job does not rerun alone)`
    : `inlay_plug_job: male plug job for female job ${femaleJobId} — cut ` +
      `${maleNames.join(", ")} on ${fmt(plugStock)} mm plug stock (same XY footprint/origin ` +
      `as the female blank, glue gap ${fmt(glue)} mm, start depth ${fmt(start)} mm, ` +
      `backing ${fmt(backing)} mm remains); glue into the female pocket proud ` +
      `${fmt(Math.max(0, proud))} mm, sand flush after glue-up; rerun the female job ` +
      `to regenerate the pair (this plug job does not rerun alone)`;
  const keepFlags = ((job.flags ?? []) as string[]).filter(
    (f) => !/^(\[[^\]]+\] )?inlay_pair:/.test(f),
  );

  // Original manifests per plan id (manifest.txt = the
  // assembled chosen plan) and the report's inventory section
  // ride across the split verbatim where they still apply.
  const manifestByPlan = new Map<string, string>();
  const chosenId = job.tool_plan?.chosen;
  for (const plan of (job.tool_plan?.plans ?? []) as Obj[]) {
    const file = plan.id === chosenId
      ? "manifest.txt"
      : `manifest_plan_${plan.id}.txt`;
    const path = join(tmpDir, file);
    if (existsSync(path)) manifestByPlan.set(plan.id, readFileSync(path, "utf-8"));
  }
  let inventorySection = "";
  const reportPath = join(tmpDir, "report.md");
  if (existsSync(reportPath)) {
    const text = readFileSync(reportPath, "utf-8");
    const idx = text.indexOf("## Tool inventory");
    if (idx !== -1) inventorySection = text.slice(idx);
  }
  const stem = basename(String(job.source_step ?? "sign")).replace(/\.step$/i, "");
  // VCd: prove the male DXF geometry translates to the
  // nested placements before anything is written.
  const plugDxf = plugPack
    ? translatedPlugDxf(tmpDir, manifestByPlan.get(chosenId), plugPack)
    : null;

  // Plug job: male layers only, on plug stock. Multi-part
  // (VCd): a flat nested sheet — layers translated to their
  // placements, part/layout/spacing records dropped (the
  // provenance record carries the part mapping).
  const plugJob: Obj = clone(job);
  plugJob.job_id = plugJobId;
  plugJob.layers = males.map((m) => {
    const layer = clone(m.layer);
    const depthTotal = layer.depth_total ?? layer.start_depth + layer.cut_depth;
    layer.floor_z = round3(plugStock - depthTotal);
    const pl = placementByMale.get(m.name);
    if (pl) {
      delete layer.part;
      layer.est = {
        ...layer.est,
        bbox_mm: [round3(pl.x), round3(pl.y), round3(pl.x + pl.w), round3(pl.y + pl.d)],
      };
    }
    return layer;
  });
  if (plugPack && plugSheet) {
    plugJob.stock = {
      x_min: 0, x_max: plugSheet.x, y_min: 0, y_max: plugSheet.y,
      z_min: 0, z_max: plugStock, thickness: plugStock,
    };
    plugJob.suggested_material = {
      x: plugSheet.x, y: plugSheet.y, thickness: plugStock,
    };
    if (plugJob.material) {
      plugJob.material = { ...plugJob.material, thickness: plugStock };
    }
    for (const key of [
      "parts", "layout", "spacing", "nesting", "registration_pins",
      "usable_area_mm", "workholding", "excluded_parts", "sheets",
      "flip_registration",
    ]) {
      delete plugJob[key];
    }
    plugJob.clamp_margin_mm = plugPack.margin;
  } else {
    plugJob.stock = {
      ...clone(job.stock ?? {}),
      thickness: plugStock,
      z_min: 0,
      z_max: plugStock,
    };
    if (plugJob.suggested_material) {
      plugJob.suggested_material = {
        ...plugJob.suggested_material, thickness: plugStock,
      };
    }
    if (plugJob.material) {
      plugJob.material = { ...plugJob.material, thickness: plugStock };
    }
  }
  plugJob.z_top = plugStock;
  plugJob.holes = [];
  plugJob.pocket_count = males.length;
  plugJob.post_process = [];
  delete plugJob.bottom_features;
  plugJob.flags = [
    ...keepFlags.filter(
      (f) => !/^(\[[^\]]+\] )?vcarve_detected:/.test(f),
    ),
    plugFlag,
  ];
  plugJob.tool_plan = filterToolPlan(job, new Set(maleNames));
  plugJob.inlay_pair_job = record("plug");

  // Female job: every non-male layer, stock unchanged.
  const femaleJob: Obj = clone(job);
  const maleSet = new Set(maleNames);
  femaleJob.layers = ((job.layers ?? []) as Obj[])
    .filter((l) => !maleSet.has(l.layer))
    .map((l) => clone(l));
  if (multipart) {
    // Parts/layout/suggested stay exactly as laid out; only
    // the male entries leave each part's layer list.
    femaleJob.parts = (femaleJob.parts as Obj[]).map((part) => {
      const partMales = males.filter((m) => m.layer.part === part.name);
      const short = new Set(partMales.map((m) => {
        const prefix = `${part.name}__`;
        return m.name.startsWith(prefix) ? m.name.slice(prefix.length) : m.name;
      }));
      return {
        ...part,
        layers: ((part.layers ?? []) as string[]).filter((n) => !short.has(n)),
        pocket_count: Math.max(
          0,
          (typeof part.pocket_count === "number" ? part.pocket_count : 0) -
            partMales.length,
        ),
      };
    });
  }
  femaleJob.flags = [...keepFlags, femaleFlag];
  femaleJob.tool_plan = filterToolPlan(
    job,
    new Set(femaleJob.layers.map((l: Obj) => l.layer)),
  );
  femaleJob.inlay_pair_job = record("female");

  // Build the plug job in a temp sibling (proves the parent
  // is writable before the female swap); any failure here
  // removes the temp and refuses by name, female untouched.
  let plugTmpDir: string;
  try {
    plugTmpDir = makeTempSibling(plugOutdir);
    copyTree(tmpDir, plugTmpDir);
    // Stale cutting state never rides into the plug job.
    for (const stale of ["gcode", "sim"]) {
      rmSync(join(plugTmpDir, stale), { recursive: true, force: true });
    }
    if (plugDxf) {
      // Flat nested plug sheet: no per-part subdirs, and the
      // DXF carries only the translated male entities.
      rmSync(join(plugTmpDir, "parts"), { recursive: true, force: true });
      writeFileSync(join(plugTmpDir, plugDxf.file), plugDxf.text);
    }
    publishSide(
      plugTmpDir, plugJob, manifestByPlan,
      `${stem} — VCarve inlay plug report`, inventorySection,
      [
        "## Inlay pair",
        "",
        `- role: plug (male) — female job \`${femaleJobId}\` in the sibling dir`,
        `- pair: ${pairSha256.slice(0, 16)} (sha256 ${pairSha256})`,
        `- plug stock: ${fmt(plugStock)} mm, glue gap ${fmt(glue)} mm, ` +
          `start depth ${fmt(start)} mm, backing ${backingText}`,
      ],
    );
    if (multipart) {
      // Per-part subdirs are provenance for the female sheet:
      // male entries leave their manifest/report too, so no
      // female artifact still lists a plug layer as cut here.
      const partsDir = join(tmpDir, "parts");
      if (existsSync(partsDir)) {
        for (const entry of readdirSync(partsDir, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          const partDir = join(partsDir, entry.name);
          const short = new Set(males
            .filter((m) => m.layer.part === entry.name)
            .map((m) => {
              const prefix = `${entry.name}__`;
              return m.name.startsWith(prefix) ? m.name.slice(prefix.length) : m.name;
            }));
          if (short.size === 0) continue;
          const manTxt = join(partDir, "manifest.txt");
          if (existsSync(manTxt)) {
            writeFileSync(manTxt, readFileSync(manTxt, "utf-8")
              .split("\n")
              .filter((line) => !short.has(line.split("|")[0]!))
              .join("\n"));
          }
          const manJson = join(partDir, "manifest.json");
          if (existsSync(manJson)) {
            try {
              const partJob = JSON.parse(readFileSync(manJson, "utf-8")) as Obj;
              partJob.layers = ((partJob.layers ?? []) as Obj[])
                .filter((l) => !short.has(l.layer));
              partJob.flags = ((partJob.flags ?? []) as string[])
                .filter((f) => !f.startsWith("inlay_pair:"));
              if (typeof partJob.pocket_count === "number") {
                partJob.pocket_count = Math.max(
                  0, partJob.pocket_count - short.size,
                );
              }
              writeFileSync(manJson, canonicalJsonBytes(partJob));
            } catch {
              // A per-part manifest that does not parse is
              // provenance only; the top-level job is the
              // cutting definition and already filtered.
            }
          }
          const partReport = join(partDir, "report.md");
          if (existsSync(partReport)) {
            writeFileSync(partReport, readFileSync(partReport, "utf-8")
              .split("\n")
              .filter((line) =>
                ![...short].some((n) => line.includes(n)) &&
                !line.includes("inlay_pair:"))
              .join("\n"));
          }
        }
      }
    }
    publishSide(
      tmpDir, femaleJob, manifestByPlan,
      `${stem} — VCarve report`, inventorySection,
      [
        "## Inlay pair",
        "",
        `- role: female (pocket) — plug job \`${plugJobId}\` in the sibling dir`,
        `- pair: ${pairSha256.slice(0, 16)} (sha256 ${pairSha256})`,
        `- plug stock: ${fmt(plugStock)} mm, glue gap ${fmt(glue)} mm, ` +
          `start depth ${fmt(start)} mm, backing ${backingText}`,
      ],
    );
  } catch (e) {
    if (plugTmpDir!) rmSync(plugTmpDir, { recursive: true, force: true });
    if (e instanceof CamwiseError) throw e;
    fail(
      "inlay_plug_job_unwritable",
      `inlay_plug_job_unwritable: could not write the plug job beside ${outdir} ` +
        `(${e instanceof Error ? e.message : String(e)}) — no partial plug job; ` +
        `check the parent dir ${dirname(outdir)} is writable`,
    );
  }
  return { femaleJob, plugJob, plugTmpDir: plugTmpDir!, plugOutdir };
}
