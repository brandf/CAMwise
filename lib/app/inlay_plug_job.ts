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
// rewritten per side. The female DXF is copied verbatim;
// the plug DXF carries only the male entities plus their
// profile copies (below). Both jobs carry inlay_pair_job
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
// only the male layers, DXF entities transformed to
// adjudicated placements on plug_stock_mm stock: true-
// shape nesting (VCe, v428plugnest — NEb packNested over
// the male DXF outline polygons, quadrant rotation,
// grain-constrained parts held 0/180) against the VCd
// shelf/bbox pack (clamp margin + spacing gap) on plug
// stock area, winner + forgone side named in the record,
// provenance extended per pair (part,
// glue/start measured per part, female/original-male/
// nested-plug bboxes, plug layout). Multi-sheet female
// jobs (VCf, v428inlaymultisheet): sheets/layout ride the
// female job unchanged (guides clamp per sheet, G-code
// posts per sheet), one plug job carries every sheet's
// plugs, provenance records female_sheets + per-pair
// female_sheet. Flip/two-sided female jobs (VCf):
// flip_registration + side-B/registration layers stay on
// the female job (guides finalise the datum there), the
// plug job is one-sided flat (no flip/bottom/side-B state
// rides into it), provenance records female_flip. A plug
// pack that cannot fit the given material refuses
// inlay_plug_job_plug_oversize.
//
// Plug profile cut (v428plugprofilecut): the plug job also
// carries one profile layer per male plug,
// `<base>_PLUG_PROFILE`, around the male outline at its
// plug-sheet placement, through the full plug stock —
// without it the plug is never released from plug stock
// and the operator hand-saws it out. The plug layers are
// re-planned through the normal planner (planTools with
// the run's toolplan settings: profile entries last, tabs
// on every profile, tab thickness capped at half the plug
// stock), the plug manifest is regenerated from that plan
// (# tabs + profile lines), and the plug DXF duplicates
// the male outline entities onto the profile layer. The
// profile kerf (chosen tool diameter outward from the
// outline) must fit the plug stock/sheet and clear
// neighbouring plugs; a profile that cannot fit refuses
// inlay_plug_job_plug_profile_oversize by name before any
// swap. Female job and DXF are byte-identical to the
// pre-profile split. Clamp/guide placement on the plug
// blank (v428plugclampguide): the plug job starts
// unguided (female workholding and its clamp/holder
// verdicts never ride in unchecked against the kerf),
// and guides on the plug job treat each plug outline as
// a filled keep-out — clamps in the waste frame clear of
// the profile kerf (tool + holder cylinders), never on a
// plug, or guides_plug_clamp_collision by name. A pair with toolpaths
// already generated, or a shape the split cannot prove
// (malformed sheet assignment, flip registration
// refused/not-ready, a pair layer on side B,
// degenerate/missing male geometry) refuses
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
import {
  adjudicateNesting, applyRequiredHolderStickout, choosePlan,
  formatToolPlanReport, holderStickoutFlags,
  manifestTxt, packNested, PackError, planTools, polygonArea,
  TOOLPLAN_DEFAULTS, type NestPolygon, type NestRect,
  type PlanInputLayer, type ToolplanSettings,
} from "../pipeline/index.ts";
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
  /** Regenerated manifests by plan id (the plug side's
   * re-plan, v428plugprofilecut): written verbatim instead
   * of filtering the assembled manifest. */
  manifestOverride?: Map<string, string>,
): void {
  const kept = new Set<string>((job.layers as Obj[]).map((l) => l.layer));
  const plans = (job.tool_plan?.plans ?? []) as Obj[];
  const written = new Set<string>();
  for (const plan of plans) {
    const override = manifestOverride?.get(plan.id);
    const original = manifestByPlan.get(plan.id);
    if (override === undefined && original === undefined) continue;
    const file = plan.id === job.tool_plan.chosen
      ? "manifest.txt"
      : `manifest_plan_${plan.id}.txt`;
    writeFileSync(
      join(dir, file),
      override ?? filterManifest(original!, plan, kept),
    );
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
  rotate: number;
}

interface PlugCandidate {
  placements: PlugPlacement[];
  sheetW: number;
  sheetH: number;
  fitsMaterial: boolean;
}

interface PlugPack extends PlugCandidate {
  margin: number;
  gap: number;
  chosen: "true_shape" | "shelf";
  shelf: PlugCandidate;
  nested: PlugCandidate | null;
  reason: string;
  grainConstrainedParts: string[];
  bboxFallbackLayers: string[];
}

const ceil10 = (v: number): number => Math.ceil(v / 10) * 10;
const candidateSheet = (c: PlugCandidate): [number, number] =>
  [ceil10(c.sheetW), ceil10(c.sheetH)];
const candidateArea = (c: PlugCandidate): number => {
  const [w, h] = candidateSheet(c);
  return w * h;
};

/** Read the male layers' DXF entities (VCd/VCe) before any
 * packing: the true-shape outline comes from these
 * entities, and missing/untranslatable male geometry
 * refuses by name before anything is written. */
function readPlugDxf(
  tmpDir: string,
  males: PairLayer[],
): { file: string; byMale: Map<string, DxfEntity[]> } {
  const manifestPath = join(tmpDir, "manifest.txt");
  const manifestText = existsSync(manifestPath)
    ? readFileSync(manifestPath, "utf-8")
    : undefined;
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
      `inlay_plug_job_unsupported_shape: the inlay job carries ` +
        `${dxfs.length} root DXF file(s) and the manifest names ` +
        `${named ?? "none"} — the male plug geometry cannot be placed ` +
        `or profiled; ` +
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
  const maleNames = new Set(males.map((m) => m.name));
  const byMale = new Map<string, DxfEntity[]>(
    males.map((m) => [m.name, []]),
  );
  for (const ent of ents!) {
    if (!maleNames.has(ent.layer)) continue;
    if (ent.type === "UNKNOWN") {
      fail(
        "inlay_plug_job_unsupported_shape",
        `inlay_plug_job_unsupported_shape: male plug layer ${ent.layer} carries ` +
          `${ent.ent} DXF geometry the plug split cannot translate — ` +
          `refusing to emit a plug job`,
      );
    }
    byMale.get(ent.layer)!.push(ent);
  }
  for (const male of males) {
    if (byMale.get(male.name)!.length === 0) {
      fail(
        "inlay_plug_job_unsupported_shape",
        `inlay_plug_job_unsupported_shape: male plug layer ${male.name} has ` +
          `no entities in ${file} — the plug cannot be placed or profiled; refusing to ` +
          `emit a plug job`,
      );
    }
  }
  return { file: file!, byMale };
}

/** The male plug outline polygon in footprint frame (origin
 * at the bbox min, extents w x d) chained from its DXF
 * entities (VCe): LINE/ARC pieces chained by endpoint,
 * arcs sampled at sagitta <= 0.005 mm (the NEb outline
 * rule), a lone CIRCLE sampled, a closed LWPOLYLINE taken
 * as-is. Null when the entities do not chain into exactly
 * one closed loop covering the bbox (multiple loops, open
 * chains, bulged polylines) — the caller nests that plug
 * by its bbox rect and names it bbox_fallback, the stages
 * precedent, never a guessed outline. */
function plugOutlinePolygon(
  ents: DxfEntity[],
  bbox: [number, number, number, number],
): NestPolygon | null {
  const w = bbox[2] - bbox[0];
  const d = bbox[3] - bbox[1];
  const rel = (x: number, y: number): [number, number] =>
    [x - bbox[0], y - bbox[1]];
  const arcPts = (
    cx: number, cy: number, r: number, a0: number, a1: number,
  ): [number, number][] => {
    let sweep = ((a1 - a0) % 360 + 360) % 360;
    if (sweep === 0) sweep = 360;
    const step = r > 0.005
      ? 2 * Math.acos(Math.max(-1, 1 - 0.005 / r)) * 180 / Math.PI
      : 15;
    const n = Math.min(256, Math.max(2, Math.ceil(sweep / Math.max(step, 0.5))));
    const pts: [number, number][] = [];
    for (let i = 0; i <= n; i++) {
      const a = (a0 + (sweep * i) / n) * Math.PI / 180;
      pts.push(rel(cx + r * Math.cos(a), cy + r * Math.sin(a)));
    }
    return pts;
  };
  let poly: [number, number][] | null = null;
  if (ents.length === 1 && ents[0]!.type === "CIRCLE") {
    const c = ents[0] as Extract<DxfEntity, { type: "CIRCLE" }>;
    poly = arcPts(c.cx, c.cy, c.r, 0, 360).slice(0, -1);
  } else {
    const pieces: [number, number][][] = [];
    for (const ent of ents) {
      if (ent.type === "LINE") {
        pieces.push([rel(ent.x1, ent.y1), rel(ent.x2, ent.y2)]);
      } else if (ent.type === "ARC") {
        pieces.push(arcPts(ent.cx, ent.cy, ent.r, ent.a0, ent.a1));
      } else if (ent.type === "LWPOLYLINE") {
        if ((ent.bulges ?? []).some((b) => b !== 0)) return null;
        const pts = ent.pts.map((p) => rel(p.x, p.y));
        if (ent.closed && pts.length > 0) pts.push(pts[0]!);
        pieces.push(pts);
      } else {
        return null;
      }
    }
    if (pieces.length === 0 || pieces.some((p) => p.length < 2)) return null;
    const near = (a: [number, number], b: [number, number]) =>
      Math.hypot(a[0] - b[0], a[1] - b[1]) <= 0.01;
    const used = new Set<number>([0]);
    const loop: [number, number][] = [...pieces[0]!];
    while (used.size < pieces.length) {
      const end = loop[loop.length - 1]!;
      let advanced = false;
      for (let i = 0; i < pieces.length; i++) {
        if (used.has(i)) continue;
        const piece = pieces[i]!;
        if (near(piece[0]!, end)) {
          loop.push(...piece.slice(1));
        } else if (near(piece[piece.length - 1]!, end)) {
          loop.push(...[...piece].reverse().slice(1));
        } else {
          continue;
        }
        used.add(i);
        advanced = true;
        break;
      }
      if (!advanced) return null;
    }
    if (!near(loop[loop.length - 1]!, loop[0]!)) return null;
    poly = loop.slice(0, -1);
  }
  const deduped = poly.filter((p, i) => {
    const q = poly![(i + 1) % poly!.length]!;
    return Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-9;
  });
  if (deduped.length < 3 || deduped.length > 900) return null;
  if (polygonArea(deduped) <= 1e-9) return null;
  const xs = deduped.map((p) => p[0]);
  const ys = deduped.map((p) => p[1]);
  const tol = 0.1;
  if (
    Math.min(...xs) < -tol || Math.min(...ys) < -tol ||
    Math.max(...xs) > w + tol || Math.max(...ys) > d + tol ||
    Math.abs(Math.min(...xs)) > tol || Math.abs(Math.min(...ys)) > tol ||
    Math.abs(Math.max(...xs) - w) > tol || Math.abs(Math.max(...ys) - d) > tol
  ) {
    return null;
  }
  return deduped;
}

/** Adjudicate the plug pack (VCe): true-shape nesting
 * (NEb packNested over the male outline polygons, quadrant
 * rotation, grain-constrained parts held 0/180) against
 * the VCd shelf/bbox pack, on plug stock area — the
 * suggested sheet (ceil 10 mm) area first, raw sheet area
 * breaking a suggested-area tie, shelf standing on an
 * exact tie (never silently worse stock). The verdict
 * reuses adjudicateNesting's area criterion: plug Plan A
 * motion is unpriceable at split (layer seconds do not
 * move with placement), named in the reason, never
 * invented. A given material bounds both candidates in
 * either blank orientation — nesting that fits where
 * shelf does not rescues the job; neither fitting refuses
 * inlay_plug_job_plug_oversize by name, no partial plug. */
function packPlugs(
  job: Obj,
  males: PairLayer[],
  dxfByMale: Map<string, DxfEntity[]>,
): PlugPack {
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
  const grainByPart = new Map<string, "x" | "y">();
  for (const p of (job.grain_constraint?.parts ?? []) as Obj[]) {
    if (typeof p?.name === "string" && (p.grain === "x" || p.grain === "y")) {
      grainByPart.set(p.name, p.grain);
    }
  }
  const grainConstrainedParts = items
    .map((it) => String(it.male.layer.part ?? ""))
    .filter((part) => grainByPart.has(part));
  const bboxFallbackLayers: string[] = [];
  const nestRects: NestRect[] = items.map((it) => {
    const polygon = plugOutlinePolygon(dxfByMale.get(it.male.name)!, it.bbox);
    if (polygon === null) bboxFallbackLayers.push(it.male.name);
    return {
      name: it.male.name,
      w: it.w,
      d: it.d,
      tool_dia: null,
      grain: grainByPart.get(String(it.male.layer.part ?? "")) ?? null,
      ...(polygon !== null ? { polygon } : {}),
    };
  });
  const material =
    job.material && typeof job.material.x === "number" &&
    typeof job.material.y === "number" &&
    Number.isFinite(job.material.x) && Number.isFinite(job.material.y)
      ? job.material
      : null;
  const fits = (c: PlugCandidate): boolean =>
    material === null ||
    ((c.sheetW <= material.x + 1e-9 && c.sheetH <= material.y + 1e-9) ||
      (c.sheetW <= material.y + 1e-9 && c.sheetH <= material.x + 1e-9));
  const better = (a: PlugCandidate, b: PlugCandidate | null): boolean => {
    if (b === null) return true;
    if (material !== null && fits(a) !== fits(b)) return fits(a);
    if (candidateArea(a) !== candidateArea(b)) {
      return candidateArea(a) < candidateArea(b);
    }
    const rawA = a.sheetW * a.sheetH;
    const rawB = b.sheetW * b.sheetH;
    if (Math.abs(rawA - rawB) > 1e-9) return rawA < rawB;
    if (Math.abs(a.sheetW + a.sheetH - (b.sheetW + b.sheetH)) > 1e-9) {
      return a.sheetW + a.sheetH < b.sheetW + b.sheetH;
    }
    return a.sheetW < b.sheetW;
  };

  // Shelf candidate: the VCd pack (clamp margin + spacing
  // gap, rows in height order, sheet area minimized over
  // candidate row widths; given material bounds the sheet
  // in either blank orientation).
  const sorted = [...items].sort(
    (a, b) =>
      round3(b.d) - round3(a.d) || round3(b.w) - round3(a.w) ||
      a.male.name.localeCompare(b.male.name),
  );
  const shelfPack = (widthLimit: number): PlugCandidate | null => {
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
      placements.push({
        male: it.male, bbox: it.bbox, x, y, w: it.w, d: it.d, rotate: 0,
      });
      x += it.w + gap;
      rowH = Math.max(rowH, it.d);
      sheetW = Math.max(sheetW, x - gap + margin);
    }
    const cand: PlugCandidate = {
      placements, sheetW, sheetH: y + rowH + margin, fitsMaterial: false,
    };
    cand.fitsMaterial = fits(cand);
    return cand;
  };
  const shelfLimits = new Set<number>();
  let prefix = 0;
  sorted.forEach((it, i) => {
    prefix += it.w + (i > 0 ? gap : 0);
    shelfLimits.add(prefix);
  });
  const suggestedX = job.suggested_material?.x;
  if (typeof suggestedX === "number" && suggestedX > 2 * margin) {
    shelfLimits.add(suggestedX - 2 * margin);
  }
  shelfLimits.add(Math.ceil(Math.sqrt(items.reduce((a, it) => a + it.w * it.d, 0))));
  if (material !== null) {
    shelfLimits.add(material.x - 2 * margin);
    shelfLimits.add(material.y - 2 * margin);
  }
  let shelf: PlugCandidate | null = null;
  for (const limit of shelfLimits) {
    if (!(limit > 0)) continue;
    const packed = shelfPack(limit);
    if (packed && better(packed, shelf)) shelf = packed;
  }
  shelf ??= shelfPack(Math.max(...items.map((it) => it.w)))!;

  // Nested candidate: packNested bounded by the given
  // material's usable area (either orientation), else by
  // the shelf usable envelope (either orientation) plus
  // area-equivalent candidate widths — nesting must fit
  // inside shelf's stock area to win an unbounded job (the
  // stages bound rule, widened so a rotated pack whose
  // envelope is neither shelf orientation still competes).
  const bounds: [number, number][] = [];
  const addBound = (bw: number, bd: number) => {
    if (!(bw > 0) || !(bd > 0)) return;
    const key = `${round3(bw)}x${round3(bd)}`;
    if (!bounds.some(([w, d]) => `${round3(w)}x${round3(d)}` === key)) {
      bounds.push([bw, bd]);
    }
  };
  if (material !== null) {
    addBound(material.x - 2 * margin, material.y - 2 * margin);
    addBound(material.y - 2 * margin, material.x - 2 * margin);
  } else {
    const usableW = shelf.sheetW - 2 * margin;
    const usableD = shelf.sheetH - 2 * margin;
    addBound(usableW, usableD);
    addBound(usableD, usableW);
    const usableArea = usableW * usableD;
    const widths = new Set<number>([
      Math.ceil(Math.sqrt(usableArea)),
      ...items.flatMap((it) => [it.w, it.d]),
    ]);
    let run = 0;
    for (const it of sorted) {
      run += Math.min(it.w, it.d) + gap;
      widths.add(run - gap);
    }
    for (const width of [...widths].sort((a, b) => a - b).slice(0, 8)) {
      addBound(width, usableArea / width);
      addBound(usableArea / width, width);
    }
    // Aspect sweep around the square bound: an interlocked
    // pack's envelope is often neither shelf orientation
    // nor a plug dimension (two L plugs interlock at
    // 94x66 usable inside a 56x122 shelf envelope).
    for (const f of [0.7, 0.85, 1.15, 1.3]) {
      const width = Math.sqrt(usableArea) * f;
      addBound(width, usableArea / width);
      addBound(usableArea / width, width);
    }
  }
  const byMale = new Map(items.map((it) => [it.male.name, it]));
  let nested: PlugCandidate | null = null;
  let nestError: string | null = null;
  for (const [boundW, boundD] of bounds) {
    let placed;
    try {
      placed = packNested(nestRects, gap, boundW, boundD);
    } catch (e) {
      if (!(e instanceof PackError)) throw e;
      nestError ??= e.message;
      continue;
    }
    const placements: PlugPlacement[] = placed.map((pl) => {
      const it = byMale.get(pl.name)!;
      return {
        male: it.male, bbox: it.bbox,
        x: pl.x + margin, y: pl.y + margin,
        w: pl.w, d: pl.d, rotate: pl.rotate_z,
      };
    });
    const cand: PlugCandidate = {
      placements,
      sheetW: Math.max(...placements.map((p) => p.x + p.w)) + margin,
      sheetH: Math.max(...placements.map((p) => p.y + p.d)) + margin,
      fitsMaterial: false,
    };
    cand.fitsMaterial = fits(cand);
    if (better(cand, nested)) nested = cand;
  }

  if (material !== null && !shelf.fitsMaterial &&
      (nested === null || !nested.fitsMaterial)) {
    const widest = Math.max(...items.map((it) => it.w));
    fail(
      "inlay_plug_job_plug_oversize",
      `inlay_plug_job_plug_oversize: ${items.length} male plug(s) ` +
        `(${items.map((it) => `${it.male.name} ${fmt(it.w)}x${fmt(it.d)}`).join(", ")}) ` +
        `nested at ${fmt(margin)} mm margin / ${fmt(gap)} mm gap do not fit the ` +
        `given material ${fmt(material.x)}x${fmt(material.y)} mm in either ` +
        `orientation under shelf packing (sheet ${fmt(shelf.sheetW)}x${fmt(shelf.sheetH)} mm) ` +
        `or true-shape nesting (${nested === null
          ? `infeasible: ${nestError ?? "no feasible bound"}`
          : `sheet ${fmt(nested.sheetW)}x${fmt(nested.sheetH)} mm`}) ` +
        `(widest plug ${fmt(widest)} mm) — give larger plug stock ` +
        `material or plan fewer inlay parts per sheet; no partial plug job`,
    );
  }

  const verdict = nested === null
    ? null
    : adjudicateNesting({
        shelfSheets: 1,
        nestedSheets: 1,
        shelfAreaMm2: candidateArea(shelf),
        nestedAreaMm2: candidateArea(nested),
        shelfPlanASeconds: null,
        nestedPlanASeconds: null,
      });
  const rawShelf = shelf.sheetW * shelf.sheetH;
  const rawNested = nested === null ? null : nested.sheetW * nested.sheetH;
  const chooseNested = nested !== null && verdict !== null &&
    (material !== null
      ? nested.fitsMaterial &&
        (!shelf.fitsMaterial || verdict.chooseNested ||
          (candidateArea(nested) === candidateArea(shelf) &&
            rawNested! < rawShelf - 1e-6))
      : verdict.chooseNested ||
        (candidateArea(nested) === candidateArea(shelf) &&
          rawNested! < rawShelf - 1e-6));
  const pct = (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;
  const areaTxt = (c: PlugCandidate) => {
    const [w, h] = candidateSheet(c);
    return `${candidateArea(c)} mm2 (${w}x${h} mm sheet, raw ${fmt(c.sheetW)}x${fmt(c.sheetH)})`;
  };
  const grainTxt = grainConstrainedParts.length > 0
    ? `; grain constraint held on ${grainConstrainedParts.join(", ")} ` +
      `(rotation 0/180 only, never cross-grain)`
    : "";
  const fallbackTxt = bboxFallbackLayers.length > 0
    ? `; bbox fallback outline for ${bboxFallbackLayers.join(", ")} ` +
      `(male DXF does not chain into one closed loop, nested by bbox rect)`
    : "";
  const criterionTxt =
    `; area criterion only (plug Plan A motion unpriceable at split: ` +
    `layer seconds do not move with placement)`;
  let reason: string;
  if (chooseNested && nested !== null && verdict !== null) {
    reason = material !== null && !shelf.fitsMaterial
      ? `true-shape nesting fits the given material ${fmt(material.x)}x${fmt(material.y)} mm ` +
        `at ${areaTxt(nested)} where shelf packing does not fit in either orientation ` +
        `(shelf sheet ${fmt(shelf.sheetW)}x${fmt(shelf.sheetH)} mm); forgone shelf pack named` +
        grainTxt + fallbackTxt + criterionTxt
      : `true-shape nesting wins plug stock area ${areaTxt(nested)} vs shelf ` +
        `${areaTxt(shelf)} (${pct(verdict.areaDeltaPct)} suggested area, ` +
        `${pct((100 * (rawNested! - rawShelf)) / rawShelf)} raw); ` +
        `forgone shelf area ${candidateArea(shelf) - candidateArea(nested)} mm2 named` +
        grainTxt + fallbackTxt + criterionTxt;
  } else if (nested === null) {
    reason =
      `shelf stands: true-shape nesting infeasible (${nestError ?? "no feasible bound"}); ` +
      `shelf plug stock area ${areaTxt(shelf)}; forgone nested pack named` +
      grainTxt + fallbackTxt + criterionTxt;
  } else if (material !== null && !nested.fitsMaterial) {
    reason =
      `shelf stands: true-shape nesting sheet ${fmt(nested.sheetW)}x${fmt(nested.sheetH)} mm ` +
      `does not fit the given material ${fmt(material.x)}x${fmt(material.y)} mm in either ` +
      `orientation; shelf plug stock area ${areaTxt(shelf)}; forgone nested pack named` +
      grainTxt + fallbackTxt + criterionTxt;
  } else {
    reason =
      `shelf stands: true-shape nesting ${areaTxt(nested)} does not beat shelf ` +
      `${areaTxt(shelf)} (${pct(verdict!.areaDeltaPct)} suggested area, ` +
      `${pct((100 * (rawNested! - rawShelf)) / rawShelf)} raw); ` +
      `forgone nested area ${candidateArea(nested) - candidateArea(shelf)} mm2 named` +
      grainTxt + fallbackTxt + criterionTxt;
  }
  const chosen = chooseNested && nested !== null ? nested : shelf;
  return {
    ...chosen,
    margin,
    gap,
    chosen: chooseNested ? "true_shape" : "shelf",
    shelf,
    nested,
    reason,
    grainConstrainedParts,
    bboxFallbackLayers,
  };
}

/** The plug profile layer name for one male plug
 * (v428plugprofilecut): `<base>_PLUG_PROFILE`, the base
 * carrying any part prefix (`P01_P01__VCARVE_D4.00` ->
 * `P01_P01__VCARVE_D4.00_PLUG_PROFILE`). Not a THROUGH_CUT
 * name: the generator offsets it outward as an outer
 * profile, tool disc in the waste frame, plug wall on the
 * male outline. */
const plugProfileName = (male: PairLayer): string =>
  `${male.base}_PLUG_PROFILE`;

/** Perimeter of the male outline entities (the profile
 * layer's est.perimeter_mm — the planner's tab tiers and
 * estProfile read it). LINE lengths, ARC/CIRCLE arc
 * lengths, LWPOLYLINE segment lengths (closing segment
 * when closed; bulge arcs priced as their chords — the
 * outline polygon fallback already names bulged outlines
 * bbox-fallback for nesting, and the chord sum is the
 * conservative tab-tier input). */
function outlinePerimeterMm(ents: DxfEntity[]): number {
  let perim = 0;
  for (const ent of ents) {
    if (ent.type === "LINE") {
      perim += Math.hypot(ent.x2 - ent.x1, ent.y2 - ent.y1);
    } else if (ent.type === "CIRCLE") {
      perim += 2 * Math.PI * ent.r;
    } else if (ent.type === "ARC") {
      let sweep = ((ent.a1 - ent.a0) % 360 + 360) % 360;
      if (sweep === 0) sweep = 360;
      perim += ent.r * sweep * Math.PI / 180;
    } else if (ent.type === "LWPOLYLINE") {
      const pts = ent.closed && ent.pts.length > 1
        ? [...ent.pts, ent.pts[0]!]
        : ent.pts;
      for (let i = 1; i < pts.length; i++) {
        perim += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y);
      }
    }
  }
  return perim;
}


/** Placed outline polygon for one plug (v428plugprofilecut
 * neighbour-kerf check): the chained male outline in
 * footprint frame transformed to its placement, or the
 * placement bbox rect when the outline does not chain
 * (the bbox-fallback form nesting already names). True-
 * shape interlocked plugs have overlapping bboxes but
 * outline distance = the pack gap, so the kerf check must
 * measure outlines, never bboxes. */
function placedOutlinePolygon(
  pl: PlugPlacement,
  ents: DxfEntity[],
): [number, number][] {
  const poly = plugOutlinePolygon(ents, pl.bbox);
  const w = pl.bbox[2] - pl.bbox[0];
  const d = pl.bbox[3] - pl.bbox[1];
  const pts: [number, number][] = poly ?? [
    [0, 0], [w, 0], [w, d], [0, d],
  ];
  return pts.map(([fx, fy]): [number, number] => {
    switch (((pl.rotate % 360) + 360) % 360) {
      case 90: return [pl.x + (d - fy), pl.y + fx];
      case 180: return [pl.x + (w - fx), pl.y + (d - fy)];
      case 270: return [pl.x + fy, pl.y + (w - fx)];
      default: return [pl.x + fx, pl.y + fy];
    }
  });
}

/** Minimum distance between two closed outline polygons
 * (0 when they touch, cross, or one contains the other —
 * a kerf reaching either way gouges the neighbour). */
function outlineDistanceMm(
  a: [number, number][],
  b: [number, number][],
): number {
  const ptSeg = (
    p: [number, number], q: [number, number], r: [number, number],
  ): number => {
    const dx = r[0] - q[0];
    const dy = r[1] - q[1];
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0
      ? Math.max(0, Math.min(1, ((p[0] - q[0]) * dx + (p[1] - q[1]) * dy) / len2))
      : 0;
    return Math.hypot(p[0] - (q[0] + t * dx), p[1] - (q[1] + t * dy));
  };
  const inside = (p: [number, number], poly: [number, number][]): boolean => {
    let hit = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i]!;
      const [xj, yj] = poly[j]!;
      if ((yi > p[1]) !== (yj > p[1]) &&
          p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) {
        hit = !hit;
      }
    }
    return hit;
  };
  if (a.length > 0 && b.length > 0 &&
      (inside(a[0]!, b) || inside(b[0]!, a))) {
    return 0;
  }
  let best = Infinity;
  for (let i = 0; i < a.length; i++) {
    const a0 = a[i]!;
    const a1 = a[(i + 1) % a.length]!;
    for (let j = 0; j < b.length; j++) {
      const b0 = b[j]!;
      const b1 = b[(j + 1) % b.length]!;
      // Segment distance via endpoint-to-segment minima is
      // exact for non-crossing segments; crossing segments
      // have an endpoint within the other segment's span
      // only when they actually cross near an endpoint, so
      // check crossing explicitly.
      const d1 = (b1[0] - b0[0]) * (a0[1] - b0[1]) -
        (b1[1] - b0[1]) * (a0[0] - b0[0]);
      const d2 = (b1[0] - b0[0]) * (a1[1] - b0[1]) -
        (b1[1] - b0[1]) * (a1[0] - b0[0]);
      const d3 = (a1[0] - a0[0]) * (b0[1] - a0[1]) -
        (a1[1] - a0[1]) * (b0[0] - a0[0]);
      const d4 = (a1[0] - a0[0]) * (b1[1] - a0[1]) -
        (a1[1] - a0[1]) * (b1[0] - a0[0]);
      if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
          ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
        return 0;
      }
      best = Math.min(
        best,
        ptSeg(a0, b0, b1), ptSeg(a1, b0, b1),
        ptSeg(b0, a0, a1), ptSeg(b1, a0, a1),
      );
      if (best === 0) return 0;
    }
  }
  return best;
}

/** Transform the male layers' DXF entities to their plug
 * placements (VCd translation, VCe quadrant rotation
 * about the male bbox frame: 90 deg maps footprint-frame
 * (x, y) to (d - y, x), 180 to (w - x, d - y), 270 to
 * (y, w - x) — the rotateNestPolygon frame the packer
 * placed; single-part placements are the identity). The
 * female DXF stays verbatim; the plug DXF carries the
 * male entities plus a copy of each outline on its
 * `<base>_PLUG_PROFILE` layer (v428plugprofilecut) at
 * plug-sheet coordinates — no female/profile geometry. */
function transformedPlugDxf(
  file: string,
  dxfByMale: Map<string, DxfEntity[]>,
  placements: PlugPlacement[],
): { file: string; text: string } {
  const out: DxfEntity[] = [];
  for (const pl of placements) {
    const w = pl.bbox[2] - pl.bbox[0];
    const d = pl.bbox[3] - pl.bbox[1];
    const pt = (x: number, y: number): [number, number] => {
      const fx = x - pl.bbox[0];
      const fy = y - pl.bbox[1];
      switch (((pl.rotate % 360) + 360) % 360) {
        case 90: return [pl.x + (d - fy), pl.y + fx];
        case 180: return [pl.x + (w - fx), pl.y + (d - fy)];
        case 270: return [pl.x + fy, pl.y + (w - fx)];
        default: return [pl.x + fx, pl.y + fy];
      }
    };
    const moved: DxfEntity[] = [];
    for (const ent of dxfByMale.get(pl.male.name)!) {
      if (ent.type === "LINE") {
        const [x1, y1] = pt(ent.x1, ent.y1);
        const [x2, y2] = pt(ent.x2, ent.y2);
        moved.push({ ...ent, x1, y1, x2, y2 });
      } else if (ent.type === "CIRCLE") {
        const [cx, cy] = pt(ent.cx, ent.cy);
        moved.push({ ...ent, cx, cy });
      } else if (ent.type === "ARC") {
        const [cx, cy] = pt(ent.cx, ent.cy);
        moved.push({
          ...ent, cx, cy,
          a0: ent.a0 + pl.rotate, a1: ent.a1 + pl.rotate,
        });
      } else if (ent.type === "LWPOLYLINE") {
        moved.push({
          ...ent,
          pts: ent.pts.map((p) => {
            const [x, y] = pt(p.x, p.y);
            return { x, y };
          }),
        });
      }
    }
    out.push(...moved);
    // The profile outline is the male outline itself: the
    // same entities on the profile layer.
    const profileName = plugProfileName(pl.male);
    for (const ent of moved) out.push({ ...ent, layer: profileName });
  }
  return {
    file,
    text: writeDxf(out, placements.flatMap((pl) => [
      pl.male.name, plugProfileName(pl.male),
    ])),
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
  /** The run's toolplan settings (v428plugprofilecut):
   * the plug layers re-plan through planTools under the
   * same settings the assembled job was planned with, so
   * the profile tool/tabs obey the operator's config.
   * Absent (direct split-seam callers): planner defaults. */
  settings?: ToolplanSettings;
}): InlaySplitResult | null {
  const { tmpDir, job } = args;
  const settings: ToolplanSettings = args.settings ??
    { ...TOOLPLAN_DEFAULTS, tabs: { ...TOOLPLAN_DEFAULTS.tabs } };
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
  if (job.toolpaths) {
    fail(
      "inlay_plug_job_unsupported_shape",
      `inlay_plug_job_unsupported_shape: the inlay pair job already carries ` +
        `toolpaths — the split runs at plan assembly before toolpaths; ` +
        `re-plan the job to split the pair`,
    );
  }
  // VCf: multi-sheet female. Sheets/layout ride the female
  // job unchanged and one plug job carries every sheet's
  // plugs — but only a sheet assignment the split can prove:
  // every part on exactly one sheet, layout sheet indices
  // agreeing, per-sheet material sane. Anything else is a
  // malformed sheet record, refused by name (never a plug
  // whose female sheet provenance is a guess).
  const sheetOfPart = new Map<string, number>();
  let femaleSheets: {
    index: number; parts: string[];
    material: { x: number; y: number; thickness: number };
  }[] | null = null;
  if (job.sheets !== undefined && job.sheets !== null) {
    const sheetFail = (detail: string): never => fail(
      "inlay_plug_job_unsupported_shape",
      `inlay_plug_job_unsupported_shape: the inlay pair job's sheet ` +
        `assignment is malformed (${detail}) — refusing to split the pair ` +
        `across sheets it cannot prove; re-plan the job`,
    );
    if (!multipart) {
      sheetFail("sheets record on a non-multi-part job — one part cannot split across sheets");
    }
    if (!Array.isArray(job.sheets) || job.sheets.length < 2) {
      sheetFail(`sheets is ${Array.isArray(job.sheets) ? `${job.sheets.length} sheet(s)` : "not an array"}, expected 2+ sheets`);
    }
    const partNames = new Set((job.parts as Obj[]).map((p) => String(p.name)));
    femaleSheets = [];
    (job.sheets as Obj[]).forEach((sheet, i) => {
      if (!sheet || sheet.index !== i || !Array.isArray(sheet.parts) ||
          sheet.parts.length === 0) {
        sheetFail(`sheet ${i} carries index ${JSON.stringify(sheet?.index ?? null)} / parts ${JSON.stringify(sheet?.parts ?? null)}`);
      }
      const mat = sheet.material;
      if (!mat || !(mat.x > 0) || !(mat.y > 0) || !(mat.thickness > 0) ||
          ![mat.x, mat.y, mat.thickness].every(Number.isFinite)) {
        sheetFail(`sheet ${i} material ${JSON.stringify(mat ?? null)} is not a positive sheet size`);
      }
      for (const part of sheet.parts as unknown[]) {
        if (typeof part !== "string" || !partNames.has(part)) {
          sheetFail(`sheet ${i} names unknown part ${JSON.stringify(part)}`);
        }
        if (sheetOfPart.has(part as string)) {
          sheetFail(`part ${part} is assigned to both sheet ${sheetOfPart.get(part as string)} and sheet ${i}`);
        }
        sheetOfPart.set(part as string, i);
      }
      femaleSheets!.push({
        index: i,
        parts: [...(sheet.parts as string[])],
        material: { x: mat.x, y: mat.y, thickness: mat.thickness },
      });
    });
    for (const part of partNames) {
      if (!sheetOfPart.has(part)) {
        sheetFail(`part ${part} is assigned to no sheet`);
      }
    }
    for (const placement of (job.layout ?? []) as Obj[]) {
      const assigned = sheetOfPart.get(String(placement.name));
      if (assigned !== undefined && placement.sheet !== assigned) {
        sheetFail(
          `layout places part ${placement.name} on sheet ` +
            `${JSON.stringify(placement.sheet ?? null)} but the sheet ` +
            `assignment says sheet ${assigned}`,
        );
      }
    }
    for (const p of pairs) {
      const part = String(p.layer.part ?? "");
      if (!sheetOfPart.has(part)) {
        sheetFail(`inlay ${p.role} layer ${p.name} belongs to part ${part || "(none)"}, which is on no sheet`);
      }
    }
  }
  // VCf: flip/two-sided female. The flip plan and side-B
  // work stay on the female job; the plug is one-sided.
  // Only a ready datum splits — a refused flip registration
  // (DO NOT FLIP) is never split into a cuttable pair, and
  // an inlay pair layer on side B (pocket opening downward)
  // has no proven glue-up frame.
  let femaleFlip: { status: "ready"; sheets: number[] } | null = null;
  if (job.flip_registration !== undefined && job.flip_registration !== null) {
    const flip = job.flip_registration as Obj;
    const flipFail = (detail: string): never => fail(
      "inlay_plug_job_unsupported_shape",
      `inlay_plug_job_unsupported_shape: the inlay pair job's flip ` +
        `registration ${detail} — refusing to split a two-sided pair ` +
        `whose flip setup is not proven ready`,
    );
    if (flip.status !== "ready" || !Array.isArray(flip.sheets) ||
        flip.sheets.length === 0) {
      flipFail(
        `is ${JSON.stringify(flip.status ?? null)} (not ready) — ` +
          `do not flip for second-side work until the datum is ready`,
      );
    }
    const flipSheets: number[] = [];
    for (const sheet of flip.sheets as Obj[]) {
      if (!sheet || sheet.status !== "ready" ||
          !Number.isInteger(sheet.sheet) || sheet.sheet < 0 ||
          (femaleSheets !== null && sheet.sheet >= femaleSheets.length)) {
        flipFail(
          `sheet ${JSON.stringify(sheet?.sheet ?? null)} is ` +
            `${JSON.stringify(sheet?.status ?? null)} (not ready)`,
        );
      }
      flipSheets.push(sheet.sheet as number);
    }
    femaleFlip = { status: "ready", sheets: flipSheets };
  }
  for (const p of pairs) {
    const side = p.layer.side;
    if (side === "bottom" || side === "B") {
      fail(
        "inlay_plug_job_unsupported_shape",
        `inlay_plug_job_unsupported_shape: inlay ${p.role} layer ${p.name} ` +
          `sits on side B (bottom face) — a downward-opening inlay pocket ` +
          `has no proven plug glue-up frame; refusing to split`,
      );
    }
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

  // VCd/VCe: read the male DXF outlines and adjudicate
  // the plug pack before anything is written — an
  // oversize/degenerate pack refuses with no partial plug.
  // The outlines are read single-part too
  // (v428plugprofilecut): the profile cut flies them, so
  // missing male geometry refuses by name there as well.
  const plugDxfRead = readPlugDxf(tmpDir, males);
  const plugPack = multipart
    ? packPlugs(job, males, plugDxfRead.byMale)
    : null;
  // Plug placements for every male: the adjudicated pack
  // multi-part, the identity placement (same XY
  // footprint/origin) single-part.
  const plugPlacements: PlugPlacement[] = plugPack
    ? plugPack.placements
    : males.map((male) => {
        const bbox = male.layer.est?.bbox_mm;
        if (
          !Array.isArray(bbox) || bbox.length !== 4 ||
          bbox.some((v: unknown) => typeof v !== "number" || !Number.isFinite(v)) ||
          !(bbox[2] > bbox[0]) || !(bbox[3] > bbox[1])
        ) {
          fail(
            "inlay_plug_job_unsupported_shape",
            `inlay_plug_job_unsupported_shape: male plug layer ${male.name} carries ` +
              `a degenerate bbox ${JSON.stringify(bbox ?? null)} — the plug profile ` +
              `cannot be placed on plug stock; refusing to emit a plug job`,
          );
        }
        const bb = bbox as [number, number, number, number];
        return {
          male, bbox: bb, x: bb[0], y: bb[1],
          w: bb[2] - bb[0], d: bb[3] - bb[1], rotate: 0,
        };
      });
  const placementByMale = new Map(
    plugPlacements.map((pl) => [pl.male.name, pl]),
  );
  const plugProfileNames = males.map((m) => plugProfileName(m));
  const plugSheet = plugPack
    ? { x: ceil10(plugPack.sheetW), y: ceil10(plugPack.sheetH) }
    : null;
  const candidateRecord = (c: PlugCandidate | null) =>
    c === null
      ? null
      : {
          sheet_mm: candidateSheet(c),
          area_mm2: candidateArea(c),
          raw_sheet_mm: [round3(c.sheetW), round3(c.sheetH)] as [number, number],
          ...(job.material ? { fits_material: c.fitsMaterial } : {}),
        };
  const plugLayoutRecord = plugPack
    ? {
        sheet_mm: [plugSheet!.x, plugSheet!.y] as [number, number],
        margin_mm: plugPack.margin,
        gap_mm: plugPack.gap,
        chosen: plugPack.chosen,
        shelf: candidateRecord(plugPack.shelf)!,
        nested: candidateRecord(plugPack.nested),
        reason: plugPack.reason,
        ...(plugPack.grainConstrainedParts.length > 0
          ? { grain_constrained_parts: plugPack.grainConstrainedParts }
          : {}),
        ...(plugPack.bboxFallbackLayers.length > 0
          ? { bbox_fallback_layers: plugPack.bboxFallbackLayers }
          : {}),
        placements: plugPack.placements.map((pl) => ({
          male_layer: pl.male.name,
          part: String(pl.male.layer.part ?? ""),
          x_mm: round3(pl.x), y_mm: round3(pl.y),
          w_mm: round3(pl.w), d_mm: round3(pl.d),
          rotate_z_deg: pl.rotate,
        })),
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
      plug_profile_layers: plugProfileNames,
      ...(plugLayoutRecord ? { plug_layout: plugLayoutRecord } : {}),
      ...(femaleSheets ? { female_sheets: femaleSheets } : {}),
      ...(femaleFlip ? { female_flip: femaleFlip } : {}),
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
    plug_profile_layers: plugProfileNames,
    parameters,
    pairs: males.map((m) => {
      const female = females.find((f) => f.base === m.base)!;
      const pl = placementByMale.get(m.name);
      return {
        female_layer: `${m.base}_FEMALE`,
        male_layer: m.name,
        plug_profile_layer: plugProfileName(m),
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
              ...(femaleSheets
                ? {
                    female_sheet: sheetOfPart.get(
                      String(m.layer.part ?? female.layer.part ?? ""),
                    )!,
                  }
                : {}),
            }
          : {}),
      };
    }),
    ...(plugPack
      ? {
          multipart: true,
          female_parts: (job.parts as Obj[]).map((part) => String(part.name)),
          plug_layout: plugLayoutRecord!,
        }
      : {}),
    ...(femaleSheets ? { female_sheets: femaleSheets } : {}),
    ...(femaleFlip ? { female_flip: femaleFlip } : {}),
  });
  const proud = males[0]!.pair.proud_mm;
  const backing = plugStock - males[0]!.pair.pocket_depth_mm;
  const backings = males.map((m) => plugStock - m.pair.pocket_depth_mm);
  const backingText = Math.min(...backings) === Math.max(...backings)
    ? `${fmt(backing)} mm`
    : `${fmt(Math.min(...backings))}-${fmt(Math.max(...backings))} mm`;
  const sheetClause = femaleSheets
    ? `; the female job is split across ${femaleSheets.length} sheets (` +
      femaleSheets.map((s) => `sheet ${s.index + 1}: ${s.parts.join(", ")}`).join("; ") +
      `) — one plug job carries every sheet's plugs, per-pair female_sheet ` +
      `in inlay_pair_job names which sheet each plug seats into`
    : "";
  const flipClause = femaleFlip
    ? `; the female job is two-sided (flip registration ready on ` +
      `sheet(s) ${femaleFlip.sheets.map((s) => s + 1).join(", ")}) — ` +
      `side-B work stays on the female job, the plug job is one-sided`
    : "";
  const femaleFlag = (multipart
    ? `inlay_plug_job: female pocket job — the male plugs (${maleNames.join(", ")}) ` +
      `are a separate nested job in sibling dir ${plugJobId} on ${fmt(plugStock)} mm plug ` +
      `stock (sheet ${fmt(plugSheet!.x)}x${fmt(plugSheet!.y)} mm, glue gap ${fmt(glue)} mm, ` +
      `start depth ${fmt(start)} mm, backing ${backingText}; plug nesting adjudication: ` +
      `${plugPack!.reason}); cut both setups, glue each ` +
      `plug into its part's pocket proud ${fmt(Math.max(0, proud))} mm, sand flush after glue-up`
    : `inlay_plug_job: female pocket job — the male plug (${maleNames.join(", ")}) ` +
      `is a separate job in sibling dir ${plugJobId} on ${fmt(plugStock)} mm plug stock ` +
      `(glue gap ${fmt(glue)} mm, start depth ${fmt(start)} mm, backing ${fmt(backing)} mm); ` +
      `cut both setups aligned to the same XY origin, glue the plug in proud ` +
      `${fmt(Math.max(0, proud))} mm, sand flush after glue-up`) + sheetClause + flipClause;
  const plugFlag = (multipart
    ? `inlay_plug_job: male plug job for female job ${femaleJobId} — cut ` +
      `${maleNames.join(", ")} nested on ${fmt(plugStock)} mm plug stock ` +
      `(sheet ${fmt(plugSheet!.x)}x${fmt(plugSheet!.y)} mm at ${fmt(plugPack!.margin)} mm ` +
      `margin / ${fmt(plugPack!.gap)} mm gap, glue gap ${fmt(glue)} mm, start depth ` +
      `${fmt(start)} mm, backing ${backingText} remains; plug nesting adjudication: ` +
      `${plugPack!.reason}); glue each plug into its ` +
      `part's female pocket proud ${fmt(Math.max(0, proud))} mm, sand flush after ` +
      `glue-up; rerun the female job to regenerate the pair (this plug job does not rerun alone)`
    : `inlay_plug_job: male plug job for female job ${femaleJobId} — cut ` +
      `${maleNames.join(", ")} on ${fmt(plugStock)} mm plug stock (same XY footprint/origin ` +
      `as the female blank, glue gap ${fmt(glue)} mm, start depth ${fmt(start)} mm, ` +
      `backing ${fmt(backing)} mm remains); glue into the female pocket proud ` +
      `${fmt(Math.max(0, proud))} mm, sand flush after glue-up; rerun the female job ` +
      `to regenerate the pair (this plug job does not rerun alone)`) +
    `; profile cut ${plugProfileNames.join(", ")} flies last with tabs through ` +
    `the full ${fmt(plugStock)} mm plug stock, releasing ${males.length === 1 ? "the plug" : "each plug"} ` +
    `from the plug stock — sever the tabs by hand, no hand-sawing the plug out; ` +
    `run guides on this plug job before toolpaths: clamps sit in the waste frame ` +
    `clear of the profile kerf, never on a plug (guides refuse by name when no ` +
    `slot position clears the kerf)` +
    sheetClause + flipClause;
  const keepFlags = ((job.flags ?? []) as string[]).filter(
    (f) => !/^(\[[^\]]+\] )?inlay_pair:/.test(f),
  );
  // Sheet/flip flags describe the female setup only — the
  // plug is one flat sheet, one side. They never ride into
  // the plug job (the plug flag above names the female
  // sheets/flip provenance instead).
  const plugKeepFlags = keepFlags.filter((f) =>
    !(femaleSheets && /^MULTI-SHEET:/.test(f)) &&
    !(femaleFlip && /^(FLIP REGISTRATION|REGISTRATION PINS):/.test(f)) &&
    !(femaleFlip && /POCKET NOT FROM TOP|second-side|side-B/.test(f)),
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
  // Transform the male DXF geometry to the plug placements
  // before anything is written (VCd/VCe adjudicated pack,
  // identity single-part), with the profile outline copies
  // (v428plugprofilecut).
  const plugDxf = transformedPlugDxf(
    plugDxfRead.file, plugDxfRead.byMale, plugPlacements,
  );

  // Plug job: male layers + one tabbed profile layer per
  // plug (v428plugprofilecut, profile last), on plug stock.
  // Multi-part (VCd): a flat nested sheet — layers
  // translated to their placements, part/layout/spacing
  // records dropped (the provenance record carries the
  // part mapping).
  const plugJob: Obj = clone(job);
  plugJob.job_id = plugJobId;
  const malePlugLayers = males.map((m) => {
    const layer = clone(m.layer);
    const depthTotal = layer.depth_total ?? layer.start_depth + layer.cut_depth;
    layer.floor_z = round3(plugStock - depthTotal);
    const pl = placementByMale.get(m.name)!;
    delete layer.part;
    layer.est = {
      ...layer.est,
      bbox_mm: [round3(pl.x), round3(pl.y), round3(pl.x + pl.w), round3(pl.y + pl.d)],
    };
    return layer;
  });
  const profilePlugLayers = males.map((m) => {
    const pl = placementByMale.get(m.name)!;
    const ents = plugDxfRead.byMale.get(m.name)!;
    const polygon = plugOutlinePolygon(ents, pl.bbox);
    return {
      layer: plugProfileName(m),
      operation: "profile",
      start_depth: 0,
      cut_depth: plugStock,
      depth_total: plugStock,
      floor_z: 0,
      segment_count: ents.length,
      est: {
        bbox_mm: [
          round3(pl.x), round3(pl.y),
          round3(pl.x + pl.w), round3(pl.y + pl.d),
        ],
        perimeter_mm: round3(outlinePerimeterMm(ents)),
        area_mm2: round3(
          polygon !== null ? polygonArea(polygon) : pl.w * pl.d,
        ),
        min_width_mm: round3(Math.min(pl.w, pl.d)),
        depth_mm: plugStock,
        loop_count: 1,
      },
    } as Obj;
  });
  plugJob.layers = [...malePlugLayers, ...profilePlugLayers];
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
  // Clamp/guide state never rides into the plug job
  // (v428plugclampguide): workholding placed for the
  // female blank (and its clamp/holder collision verdicts)
  // was never checked against the plug profile kerf, and
  // a clamp over the kerf gets cut or holds the released
  // plug. The plug job starts unguided on every shape —
  // guides run on the plug job place clamps in the waste
  // frame clear of the kerf, or refuse by name.
  plugJob.workholding = null;
  delete plugJob.clamp_collision;
  delete plugJob.holder_collision;
  plugJob.holes = [];
  plugJob.pocket_count = males.length;
  plugJob.post_process = [];
  delete plugJob.bottom_features;
  if (femaleFlip) {
    // VCf: the plug is one-sided — no flip datum, pins, or
    // per-part bottom census rides into it (multipart plug
    // already drops parts/flip above; single-part strips
    // here so a one-sided plug never poses as two-sided).
    delete plugJob.flip_registration;
    plugJob.registration_pins = null;
    if (Array.isArray(plugJob.parts)) {
      plugJob.parts = (plugJob.parts as Obj[]).map((part) => {
        const { bottom_features: _bf, ...rest } = part;
        void _bf;
        return rest;
      });
    }
  }
  plugJob.flags = [
    ...plugKeepFlags.filter(
      (f) => !/^(\[[^\]]+\] )?vcarve_detected:/.test(f),
    ),
    plugFlag,
  ];
  // Re-plan the plug layers through the normal planner
  // (v428plugprofilecut): the profile entries price and
  // tab exactly like a normal part's outer profile
  // (profile-last ordering, tabsForLayer tiers), under the
  // run's toolplan settings with the tab thickness capped
  // at half the plug stock (the tabsForLayer part-thickness
  // rule, applied to the plug blank) and the endmill cap
  // read off the smallest plug. A planner refusal (no
  // usable V-bit on a male layer) refuses the split by
  // name — never a plug job with a guessed plan.
  const plugSettings: ToolplanSettings = {
    ...settings,
    tabs: {
      ...settings.tabs,
      thickness_mm: Math.min(
        settings.tabs.thickness_mm ?? 3.0, 0.5 * plugStock,
      ),
    },
  };
  const plugMinDim = Math.min(
    ...plugPlacements.map((pl) => Math.min(pl.w, pl.d)),
  );
  const replanned = planTools(
    plugJob.layers as PlanInputLayer[],
    plugSettings,
    plugMinDim,
    null,
    null,
    { placed: true },
  );
  if (replanned.plans.length === 0) {
    fail(
      "inlay_plug_job_unsupported_shape",
      `inlay_plug_job_unsupported_shape: the plug layers cannot be planned ` +
        `(${replanned.error ?? "no plan"}) — refusing to emit a plug job ` +
        `with a guessed tool plan`,
    );
  }
  // Required holder stickout (v428holder410regen): the
  // plug re-plan bypasses planJobLayers, so apply the same
  // stamping against the plug stock here.
  const plugHolderStickout = applyRequiredHolderStickout(
    replanned.plans,
    plugJob.layers as never,
    (plugJob.parts ?? []) as never,
    plugStock,
  );
  const plugChosen = choosePlan(
    replanned.plans, job.tool_plan?.chosen ?? null,
  )!;
  for (const flag of holderStickoutFlags(plugHolderStickout, plugChosen.id)) {
    if (!plugJob.flags.includes(flag)) plugJob.flags.push(flag);
  }
  plugJob.tool_plan = {
    chosen: plugChosen.id,
    error: null,
    plans: replanned.plans,
  };
  // Plug-stock bounds: the profile kerf (the chosen tool's
  // full diameter outward from the outline — the disc sits
  // one radius out and reaches one diameter) must fit the
  // plug stock/sheet, and must not reach a neighbouring
  // plug's outline. A profile that cannot fit refuses by
  // name before any swap; the operator gives a larger plug
  // blank / wider plug spacing, never a silent hand-saw.
  const stockRect = {
    x0: plugJob.stock.x_min ?? 0, y0: plugJob.stock.y_min ?? 0,
    x1: plugJob.stock.x_max ?? 0, y1: plugJob.stock.y_max ?? 0,
  };
  const chosenTools = new Map(
    (plugChosen.tools as Obj[]).map((t) => [t.id, t]),
  );
  for (const entry of plugChosen.layers as Obj[]) {
    if (entry.operation !== "profile") continue;
    const dia = chosenTools.get(entry.tool_id)?.dia_mm ?? 0;
    const layer = profilePlugLayers.find((l) => l.layer === entry.layer)!;
    const [bx0, by0, bx1, by1] = layer.est.bbox_mm as number[];
    const clearances: [string, number][] = [
      ["left", bx0! - stockRect.x0],
      ["bottom", by0! - stockRect.y0],
      ["right", stockRect.x1 - bx1!],
      ["top", stockRect.y1 - by1!],
    ];
    for (const [side, clearance] of clearances) {
      if (clearance < dia - 1e-9) {
        fail(
          "inlay_plug_job_plug_profile_oversize",
          `inlay_plug_job_plug_profile_oversize: plug profile ${entry.layer} ` +
            `outline sits ${fmt(clearance)} mm from the ${side} edge of the plug ` +
            `stock (${fmt(stockRect.x1 - stockRect.x0)}x${fmt(stockRect.y1 - stockRect.y0)} mm) ` +
            `but the profile kerf needs ${fmt(dia)} mm (${entry.tool_id}) of waste ` +
            `frame for the cut and its tabs — give a larger plug blank or move ` +
            `the pocket away from the blank edge; no partial plug job`,
        );
      }
    }
    for (const other of profilePlugLayers) {
      if (other.layer === entry.layer) continue;
      const [ox0, oy0, ox1, oy1] = other.est.bbox_mm as number[];
      const gapX = Math.max(ox0! - bx1!, bx0! - ox1!);
      const gapY = Math.max(oy0! - by1!, by0! - oy1!);
      const bboxGap = Math.max(gapX, gapY);
      // Bbox gap is only a pre-check: true-shape interlocked
      // plugs overlap bboxes while their outlines sit a pack
      // gap apart, so measure outline distance whenever the
      // bboxes come within a kerf.
      const gap = bboxGap >= dia
        ? bboxGap
        : outlineDistanceMm(
            placedOutlinePolygon(
              placementByMale.get(
                males.find((m) => plugProfileName(m) === entry.layer)!.name,
              )!,
              plugDxfRead.byMale.get(
                males.find((m) => plugProfileName(m) === entry.layer)!.name,
              )!,
            ),
            placedOutlinePolygon(
              placementByMale.get(
                males.find((m) => plugProfileName(m) === other.layer)!.name,
              )!,
              plugDxfRead.byMale.get(
                males.find((m) => plugProfileName(m) === other.layer)!.name,
              )!,
            ),
          );
      if (gap < dia - 1e-9) {
        fail(
          "inlay_plug_job_plug_profile_oversize",
          `inlay_plug_job_plug_profile_oversize: plug profile ${entry.layer} ` +
            `kerf (${fmt(dia)} mm, ${entry.tool_id}) would reach neighbouring ` +
            `plug ${other.layer} ${fmt(Math.max(gap, 0))} mm away — widen the ` +
            `plug spacing/gap so each profile kerf and its tabs fit between ` +
            `plugs; no partial plug job`,
        );
      }
    }
  }
  // Plug manifests regenerated from the re-plan (the
  // assembled manifest has no profile lines to filter).
  const plugManifestByPlan = new Map<string, string>(
    (replanned.plans as Obj[]).map((plan) => [
      plan.id,
      manifestTxt(
        plan as never,
        plugJob.layers as PlanInputLayer[],
        plugDxf.file,
        plugSettings,
        plugJob.flags,
      ),
    ]),
  );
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

  const provenanceExtra: string[] = [
    ...(femaleSheets
      ? [
          `- female sheets: ${femaleSheets.length} (` +
            femaleSheets.map(
              (s) => `sheet ${s.index + 1}: ${s.parts.join(", ")} ` +
                `on ${fmt(s.material.x)}x${fmt(s.material.y)}x${fmt(s.material.thickness)} mm`,
            ).join("; ") +
            `) — one plug job carries every sheet's plugs`,
        ]
      : []),
    ...(femaleFlip
      ? [
          `- female flip: two-sided, flip registration ready on sheet(s) ` +
            `${femaleFlip.sheets.map((s) => s + 1).join(", ")} — side-B work ` +
            `stays on the female job, the plug job is one-sided`,
        ]
      : []),
  ];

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
    if (multipart) {
      // Flat nested plug sheet: no per-part subdirs.
      rmSync(join(plugTmpDir, "parts"), { recursive: true, force: true });
    }
    // The plug DXF carries only the male outlines at their
    // plug placements plus the profile copies — no female
    // or female-profile geometry rides into the plug setup.
    writeFileSync(join(plugTmpDir, plugDxf.file), plugDxf.text);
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
        `- plug profile cut: ${plugProfileNames.join(", ")} last with tabs ` +
          `through the full plug stock — sever the tabs by hand to release ` +
          `${males.length === 1 ? "the plug" : "each plug"}`,
        ...provenanceExtra,
      ],
      plugManifestByPlan,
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
        ...provenanceExtra,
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
