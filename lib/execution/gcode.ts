#!/usr/bin/env bun
// execution/gcode.ts — re-homed from ts/gcode.ts in V4.10, no logic change.
// This copy carries the B16 bottom-alignment rule (stockTopMm is the BOARD top, not the part top).
// V3.6 G-code driver — `camwise gcode <job-dir> [--post <post-id>]`
// (Bun; the Python CLI shells out to this and merges the entry
// into job.json, the cmd_toolpaths / cmd_sim pattern).
//
// Flow: load job.json -> resolve the post (getPost, `post_unknown`
// on an unknown id) -> postJob (the post's own limit checks —
// `post_limit_exceeded` refuses, never clamps) -> write
// gcode/<job-id>-<post-id>.nc (F1 slice b: a multi-sheet job
// writes gcode/<job-id>-sheet<N>-<post-id>.nc per sheet, each
// with only that sheet's operations) -> parse the file back
// (ts/gcode_parse.ts) -> round-trip re-simulate it
// (ts/gcode_verify.ts) -> print one JSON object on stdout
// (progress on stderr).
//
// V3.8 adds `--verify`: re-verify the RECORDED .nc for a post —
// the file as it sits on disk, against the toolpaths as they sit
// in job.json now. The driver checks the recorded entry exists,
// the file exists, the sha256 matches the entry, then parses the
// file back and round-trip re-simulates it. Nothing is written:
// the CLI syncs the recorded `verified` stamp to the observed
// result. This is what catches a file corrupted (or a toolpath
// changed) after posting — the stamp says verified while the
// bytes on disk are not the verified bytes.
//
// Output contract (mirrors the CLI's): exactly one JSON object
// on stdout, exit 0 when the file posted AND round-trip verified
// (or, in --verify mode, the recorded file verifies), 1 on a
// named failure, 2 on an internal error. On
// `gcode_unverified` the JSON still carries the `gcode` entry
// (verified: false) and the round-trip numbers, and the file IS
// on disk — so the CLI can record the unverified entry (the UI
// shows it as inspect-only, never ready to run) and then exit 1.
// A limit/unknown-post/tool failure writes no file and no entry.
//
// The file itself carries no timestamp (deterministic: re-posting
// an unchanged job through the same post produces byte-identical
// G-code and the same sha256); the `generated_at` timestamp lives
// in the job.json entry, which the CLI adds when it merges.

import { readFileSync, writeFileSync, mkdirSync, existsSync, openSync, readSync, writeSync, closeSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { join, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import { getPost } from "./posts/registry.ts";
import { postJobStreaming, PostError } from "./posts/common.ts";
import type { JobIn, ToolEntry } from "./posts/common.ts";
import { iterateParsedMoves, GcodeParseError } from "./gcode_parse.ts";
import { roundTripVerifyMoves } from "./gcode_verify.ts";
import { CamwiseError, throwIfCancelled, zZeroOf } from "../model/index.ts";
import type { ZZero } from "../model/index.ts";
import { stockTopMm as sharedStockTopMm } from "./stock_top.ts";
import {
  buildStockProbeProgram, verifyStockProbeProgram, StockProbeError,
  type StockProbePlan,
} from "./stock_probe.ts";
import {
  buildFlipProbeProgram, verifyFlipProbeProgram, FlipProbeError,
  type FlipProbePlan,
} from "./flip_probe.ts";

class NamedError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}
function fail(code: string, message: string): never {
  throw new NamedError(code, message);
}

/** Stream a file's lines (no terminators) in 1 MB chunks —
 * a posted side-B file is 50 MB / 1.48M lines; neither the
 * text nor a split array is ever held (v428kookabusgcodeoom).
 * Handles \r\n and a final line without a newline, matching
 * text.split(/\r?\n/) line numbering for the parser. */
function* fileLines(path: string): Generator<string> {
  const fd = openSync(path, "r");
  try {
    const decoder = new StringDecoder("utf-8");
    const buf = Buffer.alloc(1 << 20);
    let carry = "";
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      carry += decoder.write(buf.subarray(0, n));
      let idx: number;
      while ((idx = carry.indexOf("\n")) >= 0) {
        let line = carry.slice(0, idx);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        yield line;
        carry = carry.slice(idx + 1);
      }
    }
    carry += decoder.end();
    yield carry.endsWith("\r") ? carry.slice(0, -1) : carry;
  } finally {
    closeSync(fd);
  }
}

/** sha256 of a file, chunked (never the whole text). */
function sha256FileStreaming(path: string): string {
  const hash = createHash("sha256");
  const fd = openSync(path, "r");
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
  return hash.digest("hex");
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** The stock top in job coords (B16, bottom-aligned Z): the board
 * the job was planned for — the given material's thickness, else the
 * tallest CUT part's z_top (or the top-level z_top for a
 * single-part job). The stock top is the BOARD top, not the part
 * top (parts are bottom-aligned; stock thicker than a part is
 * faced off by that part's FACING layer). The rule lives in
 * lib/execution/stock_top.ts (B7: a part with no layers in the
 * chosen plan never sets the board, and the suggested material
 * never sets it either); this is the throwing shell around it.
 * Exported for the B16 regression test. */
export function stockTopMm(job: Record<string, unknown>): number {
  const top = sharedStockTopMm(job);
  if (top !== null) return top;
  fail("post_no_stock_top", "job has no part z_top (or top-level z_top) — cannot determine the stock top");
}

/** One sheet's posting context (F1 slice b): the job record
 * filtered to that sheet (parts/layers/operations only, no
 * recorded whole-job sim stock) and its own stock top.
 * index null = the single-sheet job, unfiltered. */
interface SheetContext {
  index: number | null;
  /** Setup (v428sidebtoolpaths): "A"/"B" on a two-sided
   * job (one file per setup), null one-sided. */
  side: "A" | "B" | null;
  job: Record<string, unknown>;
  operations: Record<string, unknown>[];
  stockTop: number;
}

/** Split sheet contexts by setup: a sheet whose operations
 * carry side-B work posts two files (side A, then side B
 * after the flip); a one-sided sheet is unchanged. */
function setupContexts(
  job: Record<string, unknown>,
  tp: Record<string, unknown>,
  sheets: SheetContext[],
): SheetContext[] {
  const out: SheetContext[] = [];
  for (const ctx of sheets) {
    const hasB = ctx.operations.some((o) => o.side === "B");
    if (!hasB) {
      out.push(ctx);
      continue;
    }
    for (const side of ["A", "B"] as const) {
      const operations = ctx.operations.filter(
        (o) => (o.side === "B" ? "B" : "A") === side,
      );
      out.push({
        ...ctx,
        side,
        operations,
        job: {
          ...ctx.job,
          toolpaths: { ...(ctx.job.toolpaths as Record<string, unknown>), operations },
        },
      });
    }
  }
  void job;
  void tp;
  return out;
}

/** Partition a job's toolpath operations by sheet (F1 slice
 * b). Single-sheet: one unfiltered context, exactly as
 * before. Multi-sheet: operations join their sheet through
 * layer -> part -> job.sheets; an operation on no sheet
 * refuses by name (gcode_multi_sheet_unassigned) — never
 * silently dropped, never merged into another sheet's file.
 * The per-sheet stock top follows the B7 rule on the filtered
 * job: explicit material thickness (the same board each
 * sheet) or that sheet's tallest CUT part — the per-sheet
 * suggestion never sets the board. */
function sheetContexts(
  job: Record<string, unknown>,
  tp: Record<string, unknown>,
): SheetContext[] {
  const operations = tp.operations as Record<string, unknown>[];
  const sheets = job.sheets;
  if (!Array.isArray(sheets) || sheets.length <= 1) {
    return setupContexts(job, tp, [
      { index: null, side: null, job, operations, stockTop: stockTopMm(job) },
    ]);
  }
  const sheetOf = new Map<string, number>();
  for (const sheet of sheets as Record<string, unknown>[]) {
    const index = sheet.index as number;
    for (const name of (sheet.parts as string[]) ?? []) {
      if (sheetOf.has(name)) {
        fail(
          "gcode_multi_sheet_unassigned",
          `part ${name} is assigned to both sheet ${sheetOf.get(name)! + 1} and sheet ${index + 1} — G-code cannot cut it on two sheets; re-plan the job`,
        );
      }
      sheetOf.set(name, index);
    }
  }
  const layerPart = new Map<string, string>();
  for (const layer of (job.layers as Record<string, unknown>[]) ?? []) {
    if (isObj(layer) && typeof layer.layer === "string" && typeof layer.part === "string") {
      layerPart.set(layer.layer, layer.part);
    }
  }
  const opsBySheet = new Map<number, Record<string, unknown>[]>();
  for (const sheet of sheets as Record<string, unknown>[]) {
    opsBySheet.set(sheet.index as number, []);
  }
  for (const op of operations) {
    const part = typeof op.layer === "string" ? layerPart.get(op.layer) : undefined;
    const sheet = part !== undefined ? sheetOf.get(part) : undefined;
    if (sheet === undefined) {
      fail(
        "gcode_multi_sheet_unassigned",
        `toolpath operation on layer ${JSON.stringify(op.layer ?? null)} (part ${JSON.stringify(part ?? null)}) is assigned to no sheet on a ${sheets.length}-sheet job — G-code will not guess its sheet, drop it, or merge it into another sheet's file; re-plan the job`,
      );
    }
    opsBySheet.get(sheet)!.push(op);
  }
  return setupContexts(job, tp, (sheets as Record<string, unknown>[]).map((sheet) => {
    const index = sheet.index as number;
    const names = new Set((sheet.parts as string[]) ?? []);
    const filtered: Record<string, unknown> = {
      ...job,
      sheets: undefined,
      // The recorded sim stock describes the whole job; a
      // sheet verifies against stock derived from its own
      // cuts, never the overlapped whole.
      sim: null,
      suggested_material: sheet.material ?? job.suggested_material ?? null,
      parts: ((job.parts as Record<string, unknown>[]) ?? []).filter(
        (p) => isObj(p) && names.has(p.name as string),
      ),
      layers: ((job.layers as Record<string, unknown>[]) ?? []).filter(
        (l) => isObj(l) && names.has(l.part as string),
      ),
      toolpaths: { ...tp, operations: opsBySheet.get(index)! },
    };
    return {
      index,
      side: null,
      job: filtered,
      operations: opsBySheet.get(index)!,
      stockTop: stockTopMm(filtered),
    };
  }));
}

/** Stock-zero probe plan for one sheet context
 * (v428stockprobe), or null when the job carries no
 * stock_probe config (probe-off: no program, outputs
 * byte-identical). Stock/clamps come from the job state the
 * cutting post already reads: per-sheet material on a
 * multi-sheet job (the filtered context's suggested_material
 * is that sheet's material), else material else suggested;
 * clamps from workholding (null = guides not run, geometry
 * unknown — the plan names the warning). Refusals are
 * StockProbeError named codes, raised while planning every
 * sheet BEFORE any file is written. */
function stockProbePlanFor(
  job: Record<string, unknown>,
  ctx: SheetContext,
  postId: string,
  zZero: ZZero,
  twoSided: boolean,
): StockProbePlan | null {
  const config = job.stock_probe;
  if (config === undefined || config === null || config === false) return null;
  const stockOf = (v: unknown) =>
    isObj(v) && typeof v.x === "number" && typeof v.y === "number" &&
    typeof v.thickness === "number"
      ? { x_mm: v.x, y_mm: v.y, thickness_mm: v.thickness }
      : null;
  let stock: StockProbePlan["stock"] | null = null;
  if (ctx.index !== null) {
    const sheetStock = stockOf(ctx.job.suggested_material);
    if (sheetStock) stock = { ...sheetStock, source: "sheet_material" };
  } else {
    const material = stockOf(job.material);
    const suggested = stockOf(job.suggested_material);
    if (material) stock = { ...material, source: "material" };
    else if (suggested) stock = { ...suggested, source: "suggested_material" };
  }
  const clamps = clampsFor(job, ctx);
  return buildStockProbeProgram({
    jobId: typeof job.job_id === "string" ? job.job_id : "job",
    sheetIndex: ctx.index,
    postId,
    config: config as never,
    stock,
    stockTopMm: ctx.stockTop,
    zZero,
    clamps,
    twoSided,
  });
}

function stockProbeFile(jobId: string, ctx: SheetContext, postId: string): string {
  return ctx.index === null
    ? `gcode/${jobId}-probe-${postId}.nc`
    : `gcode/${jobId}-sheet${ctx.index + 1}-probe-${postId}.nc`;
}

function flipProbeFile(jobId: string, ctx: SheetContext, postId: string): string {
  return ctx.index === null
    ? `gcode/${jobId}-side-b-flip-probe-${postId}.nc`
    : `gcode/${jobId}-sheet${ctx.index + 1}-side-b-flip-probe-${postId}.nc`;
}

/** Placed clamps for one sheet context, or null when guides
 * have not run (geometry unknown — named warning). */
function clampsFor(job: Record<string, unknown>, ctx: SheetContext) {
  const wh = isObj(job.workholding) ? job.workholding : null;
  if (!wh) return null;
  const raw = Array.isArray(wh.sheets) && wh.sheets.length > 0
    ? ((wh.sheets as Record<string, unknown>[])
        .find((s) => s.index === ctx.index)?.workholding as Record<string, unknown> | undefined)?.clamps
    : (wh.clamps as unknown[] | undefined)?.filter(
        (c) => !isObj(c) || c.sheet === undefined || c.sheet === ctx.index,
      );
  return (Array.isArray(raw) ? raw : [])
    .filter(isObj)
    .map((c) => ({
      clamp_id: String(c.clamp_id ?? "?"),
      x_mm: c.x_mm as number,
      y_mm: c.y_mm as number,
      footprint_mm: c.footprint_mm as [number, number],
    }));
}

/** Flip re-register probe plan for a side-B context
 * (v428flipprobe), or null when flip_probe is not configured
 * / this is not side B. The flip sheet plan is the recorded
 * F2 record for this sheet (missing = named refusal in the
 * builder, never derived here); clamps mirror into the
 * side-B frame (re-clamp positions). Refusals are
 * FlipProbeError named codes, raised while planning every
 * context BEFORE any file is written. */
function flipProbePlanFor(
  job: Record<string, unknown>,
  ctx: SheetContext,
  postId: string,
  zZero: ZZero,
  twoSided: boolean,
): FlipProbePlan | null {
  const config = job.flip_probe;
  if (config === undefined || config === null || config === false) return null;
  if (ctx.side !== "B" && twoSided) return null;
  const flipReg = isObj(job.flip_registration) ? job.flip_registration : null;
  const sheets = flipReg && Array.isArray(flipReg.sheets)
    ? (flipReg.sheets as Record<string, unknown>[])
    : [];
  const sheet = sheets.find((s) => s.sheet === (ctx.index ?? 0)) ?? null;
  let clamps = clampsFor(job, ctx);
  const sheetMm = sheet && Array.isArray(sheet.sheet_mm) ? sheet.sheet_mm as number[] : null;
  const frame = sheet && isObj(sheet.frame) ? sheet.frame : null;
  if (clamps !== null && sheetMm && frame) {
    clamps = clamps.map((c) => frame.axis === "horizontal"
      ? { ...c, y_mm: sheetMm[1]! - c.y_mm }
      : { ...c, x_mm: sheetMm[0]! - c.x_mm });
  }
  const probe = job.stock_probe;
  return buildFlipProbeProgram({
    jobId: typeof job.job_id === "string" ? job.job_id : "job",
    sheetIndex: ctx.index,
    postId,
    config: config as never,
    probe: (probe === undefined || probe === null || probe === false)
      ? null
      : probe as never,
    flip: sheet as never,
    stockTopMm: ctx.stockTop,
    zZero,
    clamps,
    twoSided,
  });
}

/** Post (or re-verify) a job's G-code, in-process. Returns
 * the CLI envelope for either branch: {ok:true, ...} on a posted
 * + verified file, the {ok:false, error, message, ...} envelope
 * otherwise (gcode_unverified / gcode_sha_mismatch /
 * gcode_not_posted / gcode_file_missing are returned, not
 * thrown — the caller records the entry first, then fails).
 * main() prints it; the CLI calls it directly.
 *
 * F1 slice (b): a multi-sheet job posts one file per sheet
 * (gcode/<job-id>-sheet<N>-<post-id>.nc, entry.sheet = N-1),
 * each round-trip verified against that sheet's operations
 * only; the envelope carries every entry in `gcodes` (and
 * the first in `gcode`, the historical field). --verify
 * re-verifies every sheet's recorded file. A single-sheet
 * job's file name, entry and messages are unchanged. */
export function gcodeEnvelope(jobDir: string, postId: string, verifyMode: boolean, signal?: AbortSignal | null): Record<string, unknown> {
  try {
    let raw: string;
    try {
      raw = readFileSync(join(jobDir, "job.json"), "utf-8");
    } catch {
      fail("job_not_found", `${join(jobDir, "job.json")} does not exist — not a v2/v3 job dir`);
    }
    let job: Record<string, unknown>;
    try {
      job = JSON.parse(raw!);
    } catch (e: any) {
      fail("job_invalid", `job.json is not valid JSON: ${e?.message ?? e}`);
    }
    // The raw text (188 MB on fresh kookabus) is dead weight
    // beside the parsed job for the rest of the envelope.
    raw = "";
    const tp = job!.toolpaths;
    if (!isObj(tp) || tp.version !== 1 || !Array.isArray(tp.operations)) {
      fail("toolpaths_unavailable", `${jobDir} has no toolpaths — G-code posts the toolpaths. Run \`camwise toolpaths\` first`);
    }
    const plan = job!.tool_plan as { chosen?: unknown; plans?: { id?: unknown; tools?: unknown[] }[] } | undefined;
    const chosen = typeof plan?.chosen === "string" ? plan.chosen : null;
    const planEntry = (plan?.plans ?? []).find((p) => isObj(p) && p.id === chosen);
    if (!planEntry || !Array.isArray((planEntry as { tools?: unknown }).tools)) {
      fail("post_tool_missing", `job names no chosen plan with tools (chosen=${JSON.stringify(chosen)}) — cannot map toolpaths tools to T numbers`);
    }
    const planTools: ToolEntry[] = [];
    const toolByNumber = new Map<number, string>();
    for (const t of (planEntry as { tools: Record<string, unknown>[] }).tools) {
      if (!isObj(t) || typeof t.id !== "string") continue;
      const toolNumber = typeof t.tool_number === "number" ? t.tool_number : null;
      planTools.push({
        id: t.id,
        name: typeof t.name === "string" ? t.name : t.id,
        toolNumber: toolNumber ?? -1,
        diaMm: typeof t.dia_mm === "number" ? t.dia_mm : 0,
        kind: typeof t.kind === "string" ? t.kind : "?",
      });
      if (toolNumber !== null) toolByNumber.set(toolNumber, t.id);
    }
    // The job's Z-zero (ts/z_zero.ts): missing reads as "top",
    // the historical post behaviour — a corrupt value fails
    // here as job_invalid rather than posting under the wrong
    // zero. The validator (ts/validate_job.ts) refuses it at
    // publish time; this is the defence for hand-built jobs.
    const zZero: ZZero = (() => {
      try {
        return zZeroOf(job!);
      } catch (e: any) {
        fail("job_invalid", e?.message ?? "job z_zero is corrupt");
      }
    })();
    const post = getPost(postId);
    const contexts = sheetContexts(job!, tp as Record<string, unknown>);
    const multi = contexts.length > 1 || contexts[0]!.index !== null;
    const sheetLabel = (ctx: SheetContext) =>
      (ctx.index === null ? "" : `sheet ${ctx.index + 1} `) +
      (ctx.side === null ? "" : `side ${ctx.side} `);
    // Stock-zero probe (v428stockprobe): plan every sheet's
    // probe program up front — a named refusal (frame
    // mismatch, touch outside stock, clamp collision, ...)
    // writes no cutting file either. Probe-off jobs plan
    // null and post byte-identical to before.
    const twoSided = contexts.some((c) => c.side === "B");
    const flipConfigured =
      job!.flip_probe !== undefined && job!.flip_probe !== null &&
      job!.flip_probe !== false;
    // Stock-zero cycle posts for side A / one-sided only; on
    // a two-sided job without flip_probe PRa's refusal stands,
    // with flip_probe side B gets the re-register cycle.
    const probePlans = contexts.map((ctx) =>
      ctx.side === "B"
        ? null
        : stockProbePlanFor(job!, ctx, post.id, zZero, twoSided && !flipConfigured),
    );
    const flipPlans = contexts.map((ctx) =>
      flipProbePlanFor(job!, ctx, post.id, zZero, twoSided),
    );

    // --- V3.8 --verify: re-verify the recorded file(s), write nothing.
    if (verifyMode) {
      const entries = Array.isArray(job!.gcode) ? job!.gcode : [];
      const results: Record<string, unknown>[] = [];
      const failures: { error: string; message: string }[] = [];
      for (const ctx of contexts) {
        const recorded = (entries as Record<string, unknown>[]).find(
          (e) =>
            isObj(e) &&
            e.post_id === post.id &&
            (ctx.index === null ? e.sheet === undefined : e.sheet === ctx.index) &&
            (ctx.side === null ? e.side === undefined : e.side === ctx.side),
        ) as Record<string, unknown> | undefined;
        if (!recorded || typeof recorded.file !== "string" || !recorded.file) {
          failures.push({
            error: "gcode_not_posted",
            message: multi
              ? `no G-code entry for post ${post.id} ${sheetLabel(ctx)}in ${jobDir} — post it first (\`camwise gcode --post ${post.id}\` posts every sheet)`
              : `no G-code entry for post ${post.id} in ${jobDir} — post it first (\`camwise gcode --post ${post.id}\`)`,
          });
          continue;
        }
        const absFile = resolve(jobDir, recorded.file as string);
        const absDir = resolve(jobDir);
        if (absFile !== absDir && !absFile.startsWith(absDir + sep)) {
          fail("job_invalid", `recorded G-code file ${JSON.stringify(recorded.file)} escapes the job dir — not a verifiable entry`);
        }
        if (!existsSync(absFile)) {
          failures.push({
            error: "gcode_file_missing",
            message: `recorded G-code file ${recorded.file} (post ${post.id}${multi ? `, ${sheetLabel(ctx).trim()}` : ""}) is missing from the job dir — the verified stamp cannot stand for a file that is not there`,
          });
          results.push({ ...recorded, verified: false });
          continue;
        }
        const actualSha = sha256FileStreaming(absFile);
        if (typeof recorded.sha256 === "string" && recorded.sha256 !== actualSha) {
          failures.push({
            error: "gcode_sha_mismatch",
            message:
              `recorded G-code file ${recorded.file} (post ${post.id}${multi ? `, ${sheetLabel(ctx).trim()}` : ""}) no longer matches its entry: ` +
              `on disk sha256 ${actualSha.slice(0, 12)}…, recorded ${String(recorded.sha256).slice(0, 12)}… — ` +
              `the file was changed after it was verified; it is not the verified file`,
          });
          results.push({ ...recorded, verified: false, _sha256: actualSha });
          continue;
        }
        // Cancellation lands before the re-simulation (V4.10
        // slice C) — the sweep itself checks every 1024 moves.
        // Parsed moves stream from the file into the sweep:
        // no text, no split array, no parsed-move array.
        throwIfCancelled(signal);
        const roundtrip = roundTripVerifyMoves(
          ctx.job,
          iterateParsedMoves(fileLines(absFile), {
            stockTopMm: ctx.stockTop, zZero, toolByNumber,
          }),
          signal,
        );
        const entry: Record<string, unknown> = {
          post_id: post.id,
          ...(ctx.index !== null ? { sheet: ctx.index } : {}),
          ...(ctx.side !== null ? { side: ctx.side } : {}),
          file: recorded.file as string,
          sha256: actualSha,
          verified: roundtrip.verified,
          _roundtrip: roundtrip,
        };
        results.push(entry);
        if (!roundtrip.verified) {
          failures.push({
            error: "gcode_unverified",
            message:
              `recorded G-code through ${post.id}${multi ? ` (${sheetLabel(ctx).trim()})` : ""} does NOT round-trip against the current toolpaths: ` +
              `${roundtrip.mismatched} of ${roundtrip.columns} dexel columns still differ after the band test ` +
              `(largest mismatch cluster ${roundtrip.maxCluster} columns, max ${roundtrip.maxDiffMm} mm) — ` +
              `the file or the toolpaths changed after posting; it is never ready to run`,
          });
        }
      }
      // Stock-zero probe re-verify (v428stockprobe): the
      // recorded probe program must exist, match its sha, and
      // still verify against the plan rebuilt from current
      // job state — a tampered or stale probe file refuses by
      // name, never silently stands as verified.
      const probeResults: Record<string, unknown>[] = [];
      contexts.forEach((ctx, i) => {
        const plan = probePlans[i];
        if (!plan) return;
        const recordedPrograms = Array.isArray(job!.stock_probe_programs)
          ? (job!.stock_probe_programs as Record<string, unknown>[])
          : [];
        const recorded = recordedPrograms.find(
          (e) => isObj(e) && e.post_id === post.id &&
            (ctx.index === null ? e.sheet === undefined : e.sheet === ctx.index),
        );
        if (!recorded || typeof recorded.file !== "string") {
          failures.push({
            error: "stock_probe_not_posted",
            message: `stock_probe_not_posted: stock probe is configured but no probe program is recorded for post ${post.id}${multi ? ` ${sheetLabel(ctx).trim()}` : ""} — post it first (\`camwise gcode --post ${post.id}\`)`,
          });
          return;
        }
        const absFile = resolve(jobDir, recorded.file);
        const absDir = resolve(jobDir);
        if (absFile !== absDir && !absFile.startsWith(absDir + sep)) {
          fail("job_invalid", `recorded stock probe file ${JSON.stringify(recorded.file)} escapes the job dir — not a verifiable entry`);
        }
        if (!existsSync(absFile)) {
          failures.push({
            error: "stock_probe_file_missing",
            message: `stock_probe_file_missing: recorded stock probe program ${recorded.file} is missing from the job dir — the verified stamp cannot stand for a file that is not there`,
          });
          probeResults.push({ ...recorded, verified: false });
          return;
        }
        const actualSha = sha256FileStreaming(absFile);
        if (typeof recorded.sha256 === "string" && recorded.sha256 !== actualSha) {
          failures.push({
            error: "stock_probe_sha_mismatch",
            message: `stock_probe_sha_mismatch: recorded stock probe program ${recorded.file} no longer matches its entry (on disk sha256 ${actualSha.slice(0, 12)}…, recorded ${String(recorded.sha256).slice(0, 12)}…) — the file was changed after posting; it is not the verified probe cycle`,
          });
          probeResults.push({ ...recorded, verified: false });
          return;
        }
        const verdict = verifyStockProbeProgram(readFileSync(absFile, "utf-8"), plan);
        probeResults.push({
          post_id: post.id,
          ...(ctx.index !== null ? { sheet: ctx.index } : {}),
          file: recorded.file,
          sha256: actualSha,
          verified: verdict.ok,
        });
        if (!verdict.ok) {
          failures.push({
            error: "stock_probe_unverified",
            message: `stock_probe_unverified: recorded stock probe program ${recorded.file} does NOT verify against the current job stock/frame: ${verdict.problems.join("; ")} — re-post G-code to regenerate it; never run it as-is`,
          });
        }
      });
      // Flip re-register probe re-verify (v428flipprobe):
      // recorded program must exist, match sha, and still
      // verify against the plan rebuilt from current job
      // state — tamper/stale refuses by name.
      const flipResults: Record<string, unknown>[] = [];
      contexts.forEach((ctx, i) => {
        const plan = flipPlans[i];
        if (!plan) return;
        const recordedPrograms = Array.isArray(job!.flip_probe_programs)
          ? (job!.flip_probe_programs as Record<string, unknown>[])
          : [];
        const recorded = recordedPrograms.find(
          (e) => isObj(e) && e.post_id === post.id && e.side === "B" &&
            (ctx.index === null ? e.sheet === undefined : e.sheet === ctx.index),
        );
        if (!recorded || typeof recorded.file !== "string") {
          failures.push({
            error: "flip_probe_not_posted",
            message: `flip_probe_not_posted: flip_probe is configured but no re-register program is recorded for post ${post.id} side B — post it first (\`camwise gcode --post ${post.id}\`)`,
          });
          return;
        }
        const absFile = resolve(jobDir, recorded.file);
        const absDir = resolve(jobDir);
        if (absFile !== absDir && !absFile.startsWith(absDir + sep)) {
          fail("job_invalid", `recorded flip probe file ${JSON.stringify(recorded.file)} escapes the job dir — not a verifiable entry`);
        }
        if (!existsSync(absFile)) {
          failures.push({
            error: "flip_probe_file_missing",
            message: `flip_probe_file_missing: recorded flip re-register program ${recorded.file} is missing from the job dir — the verified stamp cannot stand for a file that is not there`,
          });
          flipResults.push({ ...recorded, verified: false });
          return;
        }
        const actualSha = sha256FileStreaming(absFile);
        if (typeof recorded.sha256 === "string" && recorded.sha256 !== actualSha) {
          failures.push({
            error: "flip_probe_sha_mismatch",
            message: `flip_probe_sha_mismatch: recorded flip re-register program ${recorded.file} no longer matches its entry (on disk sha256 ${actualSha.slice(0, 12)}…, recorded ${String(recorded.sha256).slice(0, 12)}…) — the file was changed after posting; it is not the verified re-register cycle`,
          });
          flipResults.push({ ...recorded, verified: false });
          return;
        }
        const verdict = verifyFlipProbeProgram(readFileSync(absFile, "utf-8"), plan);
        flipResults.push({
          post_id: post.id,
          ...(ctx.index !== null ? { sheet: ctx.index } : {}),
          side: "B",
          file: recorded.file,
          sha256: actualSha,
          verified: verdict.ok,
        });
        if (!verdict.ok) {
          failures.push({
            error: "flip_probe_unverified",
            message: `flip_probe_unverified: recorded flip re-register program ${recorded.file} does NOT verify against the current flip datum: ${verdict.problems.join("; ")} — re-post G-code to regenerate it; never run it as-is`,
          });
        }
      });
      const gcodes = results.map(({ _roundtrip, _sha256, ...entry }) => entry);
      const roundtrips = results
        .map((r) => r._roundtrip as Record<string, unknown> | undefined)
        .filter((r): r is Record<string, unknown> => r !== undefined);
      const roundtrip = aggregateRoundtrips(roundtrips);
      if (failures.length > 0) {
        const first = gcodes[0] ?? null;
        return {
          ok: false,
          error: failures[0]!.error,
          message: failures.map((f) => f.message).join("; "),
          gcode: first,
          gcodes,
          ...(probeResults.length > 0 ? { stock_probe_programs: probeResults } : {}),
          ...(flipResults.length > 0 ? { flip_probe_programs: flipResults } : {}),
          ...(roundtrips.length > 0 ? { roundtrip } : {}),
          ...(typeof results[0]?._sha256 === "string"
            ? { sha256: results[0]._sha256 }
            : typeof first?.sha256 === "string"
              ? { sha256: first.sha256 }
              : {}),
        };
      }
      const first = gcodes[0]!;
      return {
        ok: true,
        post_id: post.id,
        file: first.file,
        sha256: first.sha256,
        verified: true,
        gcode: first,
        gcodes,
        ...(probeResults.length > 0 ? { stock_probe_programs: probeResults } : {}),
        ...(flipResults.length > 0 ? { flip_probe_programs: flipResults } : {}),
        roundtrip,
      };
    }

    // --- Post: one file per sheet (one file total single-sheet).
    // Every sheet posts (and writes) even if another sheet's
    // round-trip fails — the unverified entries are recorded
    // as such, never presented as ready to run. A limit/tool
    // refusal (postJob throw) still writes nothing further;
    // sheets already written stay on disk unrecorded, exactly
    // as a single-sheet refusal leaves its file unwritten —
    // the partition above runs before any write, so an
    // unassigned operation writes no file at all.
    const jobId = typeof job!.job_id === "string" ? job!.job_id : "job";
    const gcodes: Record<string, unknown>[] = [];
    const roundtrips: Record<string, unknown>[] = [];
    let postedLines = 0;
    const postedMoves = { rapid: 0, feed: 0, arc: 0, total: 0 };
    const postedTools: unknown[] = [];
    const unverifiedSheets: string[] = [];
    const probePrograms: Record<string, unknown>[] = [];
    const probeUnverified: string[] = [];
    const flipPrograms: Record<string, unknown>[] = [];
    const flipUnverified: string[] = [];
    for (const [ctxIndex, ctx] of contexts.entries()) {
      const jobIn: JobIn = {
        job_id: typeof job!.job_id === "string" ? job!.job_id : undefined,
        toolpaths: { ...(tp as Record<string, unknown>), operations: ctx.operations } as JobIn["toolpaths"],
        planTools,
        stockTopMm: ctx.stockTop,
        zZero,
      };
      const relFile =
        ctx.index === null && ctx.side === null
          ? `gcode/${jobId}-${post.id}.nc`
          : ctx.index === null
            ? `gcode/${jobId}-side-${ctx.side!.toLowerCase()}-${post.id}.nc`
            : ctx.side === null
              ? `gcode/${jobId}-sheet${ctx.index + 1}-${post.id}.nc`
              : `gcode/${jobId}-sheet${ctx.index + 1}-side-${ctx.side.toLowerCase()}-${post.id}.nc`;
      mkdirSync(join(jobDir, "gcode"), { recursive: true });
      // Stream the post to the file + sha256 in chunks
      // (v428kookabusgcodeoom): byte-identical file, but the
      // 1.48M line strings and 52 MB text never coexist with
      // the job. A limit/tool refusal mid-stream leaves the
      // partial file on disk unrecorded, as before.
      const absOut = join(jobDir, relFile);
      const hash = createHash("sha256");
      const fd = openSync(absOut, "w");
      let chunk = "";
      let posted: ReturnType<typeof postJobStreaming>;
      try {
        posted = postJobStreaming(jobIn, post, (line) => {
          chunk += line + "\n";
          if (chunk.length >= 262144) {
            hash.update(chunk, "utf-8");
            writeSync(fd, chunk, null, "utf-8");
            chunk = "";
          }
        });
        if (chunk.length > 0) {
          hash.update(chunk, "utf-8");
          writeSync(fd, chunk, null, "utf-8");
          chunk = "";
        }
      } finally {
        closeSync(fd);
      }
      const sha256 = hash.digest("hex");
      // Round-trip: parse the file we just wrote (streamed)
      // and re-simulate it against this sheet's operations.
      // Cancellation lands before the re-simulation (V4.10
      // slice C).
      throwIfCancelled(signal);
      const roundtrip = roundTripVerifyMoves(
        ctx.job,
        iterateParsedMoves(fileLines(absOut), {
          stockTopMm: ctx.stockTop, zZero, toolByNumber,
        }),
        signal,
      );
      roundtrips.push(roundtrip as unknown as Record<string, unknown>);
      gcodes.push({
        post_id: post.id,
        ...(ctx.index !== null ? { sheet: ctx.index } : {}),
        ...(ctx.side !== null ? { side: ctx.side } : {}),
        file: relFile,
        sha256,
        verified: roundtrip.verified,
      });
      postedLines += posted.lines;
      postedMoves.rapid += posted.moves.rapid;
      postedMoves.feed += posted.moves.feed;
      postedMoves.arc += posted.moves.arc;
      postedMoves.total += posted.moves.total;
      for (const t of posted.tools) {
        if (!postedTools.some((x) => isObj(x) && isObj(t) && x.id === t.id)) postedTools.push(t);
      }
      if (!roundtrip.verified) {
        unverifiedSheets.push(
          multi
            ? `${sheetLabel(ctx).trim()} (${relFile}: ${roundtrip.mismatched} of ${roundtrip.columns} columns differ, largest cluster ${roundtrip.maxCluster}, max ${roundtrip.maxDiffMm} mm)`
            : `${roundtrip.mismatched} of ${roundtrip.columns} dexel columns still differ after the band test (largest mismatch cluster ${roundtrip.maxCluster} columns, max ${roundtrip.maxDiffMm} mm)`,
        );
      }
      // Stock-zero probe program beside the cutting file
      // (v428stockprobe): separate program, not a pre-program
      // — zeroing is its own operator step with its own M0
      // gates, and the cutting file stays byte-identical
      // probe-on vs probe-off. Verified through the probe
      // parser/verifier before the entry is recorded.
      const probePlan = probePlans[ctxIndex];
      if (probePlan) {
        const probeFile = stockProbeFile(jobId, ctx, post.id);
        writeFileSync(join(jobDir, probeFile), probePlan.text, "utf-8");
        const probeSha = createHash("sha256").update(probePlan.text, "utf-8").digest("hex");
        const verdict = verifyStockProbeProgram(probePlan.text, probePlan);
        probePrograms.push({
          post_id: post.id,
          ...(ctx.index !== null ? { sheet: ctx.index } : {}),
          file: probeFile,
          sha256: probeSha,
          verified: verdict.ok,
        });
        if (!verdict.ok) {
          probeUnverified.push(`${probeFile}: ${verdict.problems.join("; ")}`);
        }
      }
      // Flip re-register program beside the side-B cutting
      // file (v428flipprobe): separate program run after the
      // flip, before side B cuts; cutting files byte-identical
      // probe-on vs probe-off.
      const flipPlan = flipPlans[ctxIndex];
      if (flipPlan) {
        const flipFile = flipProbeFile(jobId, ctx, post.id);
        writeFileSync(join(jobDir, flipFile), flipPlan.text, "utf-8");
        const flipSha = createHash("sha256").update(flipPlan.text, "utf-8").digest("hex");
        const verdict = verifyFlipProbeProgram(flipPlan.text, flipPlan);
        flipPrograms.push({
          post_id: post.id,
          ...(ctx.index !== null ? { sheet: ctx.index } : {}),
          side: "B",
          file: flipFile,
          sha256: flipSha,
          verified: verdict.ok,
        });
        if (!verdict.ok) {
          flipUnverified.push(`${flipFile}: ${verdict.problems.join("; ")}`);
        }
      }
    }
    const roundtrip = aggregateRoundtrips(roundtrips);
    const first = gcodes[0]!;
    const posted = { lines: postedLines, moves: postedMoves, tools: postedTools };
    if (unverifiedSheets.length > 0) {
      return {
        ok: false,
        error: "gcode_unverified",
        message: multi
          ? `posted G-code through ${post.id} does NOT round-trip on ${unverifiedSheets.join("; ")} — the files are on disk for inspection and the entries are recorded unverified; they are never ready to run`
          : `posted G-code through ${post.id} does NOT round-trip: ` +
            `${unverifiedSheets[0]} — the file is on disk for inspection ` +
            `(${first.file}) and the entry is recorded unverified; it is never ready to run`,
        gcode: first,
        gcodes,
        ...(probePrograms.length > 0 ? { stock_probe_programs: probePrograms } : {}),
        ...(flipPrograms.length > 0 ? { flip_probe_programs: flipPrograms } : {}),
        roundtrip,
        posted,
      };
    }
    if (probeUnverified.length > 0) {
      return {
        ok: false,
        error: "stock_probe_unverified",
        message:
          `stock_probe_unverified: posted stock probe program does NOT verify: ${probeUnverified.join("; ")} — ` +
          `the file is on disk for inspection and the entry is recorded unverified; it is never ready to run`,
        gcode: first,
        gcodes,
        stock_probe_programs: probePrograms,
        ...(flipPrograms.length > 0 ? { flip_probe_programs: flipPrograms } : {}),
        roundtrip,
        posted,
      };
    }
    if (flipUnverified.length > 0) {
      return {
        ok: false,
        error: "flip_probe_unverified",
        message:
          `flip_probe_unverified: posted flip re-register program does NOT verify: ${flipUnverified.join("; ")} — ` +
          `the file is on disk for inspection and the entry is recorded unverified; it is never ready to run`,
        gcode: first,
        gcodes,
        ...(probePrograms.length > 0 ? { stock_probe_programs: probePrograms } : {}),
        flip_probe_programs: flipPrograms,
        roundtrip,
        posted,
      };
    }
    return {
      ok: true,
      post_id: post.id,
      file: first.file,
      sha256: first.sha256,
      verified: true,
      gcode: first,
      gcodes,
      ...(probePrograms.length > 0 ? { stock_probe_programs: probePrograms } : {}),
      ...(flipPrograms.length > 0 ? { flip_probe_programs: flipPrograms } : {}),
      roundtrip,
      posted,
    };
  } catch (e: any) {
    if (e instanceof CamwiseError) {
      return { ok: false, error: e.errorName, message: e.message };
    }
    if (e instanceof PostError || e instanceof GcodeParseError || e instanceof NamedError || e instanceof StockProbeError || e instanceof FlipProbeError) {
      const code = e.code;
      return {
        ok: false, error: code, message: e.message,
      };
    }
    return {
      ok: false, error: "internal_error",
      message: `gcode failed: ${e?.message ?? e}`,
    };
  }
}

/** Sum per-sheet round-trips into the envelope's headline
 * numbers (single-sheet: the one round-trip, unchanged). */
function aggregateRoundtrips(
  roundtrips: Record<string, unknown>[],
): Record<string, unknown> {
  if (roundtrips.length === 1) return roundtrips[0]!;
  const num = (key: string) =>
    roundtrips.reduce((sum, r) => sum + (typeof r[key] === "number" ? (r[key] as number) : 0), 0);
  const max = (key: string) =>
    roundtrips.reduce((m, r) => Math.max(m, typeof r[key] === "number" ? (r[key] as number) : 0), 0);
  return {
    verified: roundtrips.every((r) => r.verified === true),
    mismatched: num("mismatched"),
    columns: num("columns"),
    maxCluster: max("maxCluster"),
    maxDiffMm: max("maxDiffMm"),
    toleranceMm: max("toleranceMm"),
    movesParsed: num("movesParsed"),
  };
}

export function main(): void {
  const argv = process.argv.slice(2);
  const jsonMode = argv.includes("--json");
  void jsonMode;
  const verifyMode = argv.includes("--verify");
  const rest = argv.filter((a) => a !== "--json" && a !== "--verify");
  const postIdx = rest.indexOf("--post");
  let postId: string | null = null;
  if (postIdx >= 0) {
    postId = rest[postIdx + 1] ?? null;
    rest.splice(postIdx, 2);
  }
  const jobDir = rest[0];
  if (!jobDir || !postId) {
    console.log(JSON.stringify({
      ok: false, error: "usage_error",
      message: "usage: bun ts/gcode.ts <job-dir> --post <post-id> [--verify] [--json]",
    }));
    process.exit(1);
  }

  const body = gcodeEnvelope(jobDir, postId, verifyMode);
  console.log(JSON.stringify(body));
  process.exit(body.ok === true ? 0 : body.error === "internal_error" ? 2 : 1);
}

if (import.meta.main) main();
