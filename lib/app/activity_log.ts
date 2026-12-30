// app/activity_log.ts — the MCP activity log in the job dir
// (V5.11a, v428activitylog).
//
// Agentic-first flight recorder: every MCP tool call under a
// valid session — auto and confirm tiers, refusals included —
// is appended in recorded order to <jobDir>/activity.jsonl,
// one JSON entry per line, so Brandon or a later agent session
// can audit what the agent did, in what order, under which
// session identity, and replay it after a restart. It is a
// machine-readable record, not a human-watching UI; readJob
// and the setup packet surface only a summary/pointer.
//
// Append-only discipline:
//   - entries are never rewritten; a plan/rerun swap into an
//     existing job dir preserves the prior log byte-for-byte
//     (assemble.ts swapIntoPlace), so a stage rewrite cannot
//     erase the record of how the job got there;
//   - appends are serialized in-process (concurrent sessions
//     interleave whole lines, seq contiguous in file order)
//     and each append is a single O_APPEND write, so a second
//     server process on the same job cannot tear a line;
//   - seq is the entry's line number, derived from the file
//     at append time, so it continues across restarts with no
//     server-side state to lose;
//   - a corrupt/truncated line (crash mid-append, hand edit)
//     is tolerated by name — readers skip it and report
//     activity_log_corrupt with the count; the next append
//     lands on its own line after it, never merging into it.
//
// Which job dir a call logs to is resolved from the call
// itself (resolveActivityJobDir): jobDir tools log there;
// classify logs to the job whose embedded inputs/input.step
// it classified; plan logs to the job it wrote (result
// job_dir, else its out arg). A call that names no existing
// job dir (missing job, refused plan to a fresh out, session
// refusals before any tool runs) writes no log anywhere —
// the logger never creates directories or files outside an
// existing job, and never writes job state (job.json).

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export const ACTIVITY_LOG_FILE = "activity.jsonl";
export const ACTIVITY_LOG_VERSION = 1;

export type ActivityOutcome = "ok" | "refused" | "error";
export type ActivityTier = "auto" | "confirm" | "never" | null;

export interface ActivityEntry {
  v: typeof ACTIVITY_LOG_VERSION;
  seq: number;
  ts: string;
  session_id: string;
  client: { name: string; version: string };
  tool: string;
  tier: ActivityTier;
  outcome: ActivityOutcome;
  /** Named error (confirmation_required, clamp_collision, …)
   * or null on success. */
  error: string | null;
  duration_ms: number;
  /** The call arguments verbatim (confirm included, so the
   * call is replayable), size-capped — see sanitize. */
  arguments: Record<string, unknown>;
  /** Panel approval record (V5.11b), present on confirm-tier
   * calls that reached the panel gate. */
  approval?: {
    request_id: string;
    decision: "approved" | "denied" | "timeout" | "forged";
    decided_by: "panel";
  };
  /** Undo snapshot id (V5.11b), present when an approved
   * confirm action snapshotted the job dir. */
  undo_id?: string;
}

/** The summary readJob / the setup packet surface. Absent
 * entirely (null here) for a job with no activity, so
 * byte-equal pins for untouched jobs do not move. */
export interface ActivitySummary {
  file: typeof ACTIVITY_LOG_FILE;
  entries: number;
  last_seq: number | null;
  last_tool: string | null;
  last_outcome: ActivityOutcome | null;
  last_error: string | null;
  last_ts: string | null;
  corrupt_lines: number;
  /** Present only when corrupt_lines > 0, by name. */
  error?: "activity_log_corrupt";
}

/** Errors that mean the call was refused before any handler
 * ran (ladder, schema, unknown tool) vs a stage that ran and
 * failed by name. */
const REFUSAL_ERRORS = new Set([
  "confirmation_required",
  "confirmation_denied",
  "confirmation_timeout",
  "confirmation_forged",
  "tool_never_allowed",
  "usage_error",
  "unknown_tool",
]);

export function activityOutcome(errorName: string | null): ActivityOutcome {
  if (errorName === null) return "ok";
  return REFUSAL_ERRORS.has(errorName) ? "refused" : "error";
}

export function activityLogPath(jobDir: string): string {
  return join(jobDir, ACTIVITY_LOG_FILE);
}

function isEntry(value: unknown): value is ActivityEntry {
  if (typeof value !== "object" || value === null) return false;
  const e = value as Record<string, unknown>;
  return (
    e.v === ACTIVITY_LOG_VERSION &&
    typeof e.seq === "number" &&
    typeof e.ts === "string" &&
    typeof e.tool === "string" &&
    (e.outcome === "ok" || e.outcome === "refused" || e.outcome === "error")
  );
}

/** Read the log tolerantly: valid entries in file order plus
 * the 1-based line numbers that do not parse as entries.
 * A missing log is empty, not an error. */
export function readActivityLog(jobDir: string): {
  entries: ActivityEntry[];
  corruptLines: number[];
} {
  let text: string;
  try {
    text = readFileSync(activityLogPath(jobDir), "utf-8");
  } catch {
    return { entries: [], corruptLines: [] };
  }
  const entries: ActivityEntry[] = [];
  const corruptLines: number[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === "") continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (isEntry(parsed)) entries.push(parsed);
      else corruptLines.push(i + 1);
    } catch {
      corruptLines.push(i + 1);
    }
  }
  return { entries, corruptLines };
}

/** Summary for readJob / setup packet, or null when the job
 * has no activity at all (no file, or an empty file). A log
 * whose every line is corrupt still surfaces, by name. */
export function activitySummary(jobDir: string): ActivitySummary | null {
  if (!existsSync(activityLogPath(jobDir))) return null;
  const { entries, corruptLines } = readActivityLog(jobDir);
  if (entries.length === 0 && corruptLines.length === 0) return null;
  const last = entries[entries.length - 1];
  return {
    file: ACTIVITY_LOG_FILE,
    entries: entries.length,
    last_seq: last?.seq ?? null,
    last_tool: last?.tool ?? null,
    last_outcome: last?.outcome ?? null,
    last_error: last?.error ?? null,
    last_ts: last?.ts ?? null,
    corrupt_lines: corruptLines.length,
    ...(corruptLines.length > 0 ? { error: "activity_log_corrupt" as const } : {}),
  };
}

/** Panel-sync normalization (V5.3b, v428panelsync): the wire
 * shape GET /api/agent/activity ships per recent entry. The log
 * is agent-writable truth, so every field is treated as hostile
 * on read: strings control-stripped and length-capped, missing
 * client/session named "unknown", invalid tier/duration
 * normalized, and raw arguments NEVER shipped — argument keys
 * (capped) plus human key = value pairs (v429paneloutcome:
 * paths as basenames, values capped/control-stripped, the
 * confirm flag omitted, same shape as the approval card), so
 * a hostile payload cannot bloat or inject through the panel.
 * An entry whose tool is "message"/"prose"
 * (or empty with a message) is conversation prose; every other
 * entry is a tool-result fact. A tool entry may also carry a
 * message, kept distinct from its facts. */
export const RECENT_ACTIVITY_CAP = 50;

export interface NormalizedActivityEntry {
  seq: number;
  ts: string;
  session_id: string;
  client: { name: string; version: string };
  kind: "tool_result" | "prose";
  tool: string | null;
  tier: ActivityTier;
  outcome: ActivityOutcome;
  error: string | null;
  duration_ms: number;
  message: string | null;
  argument_keys: string[];
  /** Human key = value pairs (v429paneloutcome), the same
   * shape the approval card shows — never arg names only. */
  argument_values: HumanArgumentValue[];
  /** Panel approval decision (V5.11b), sanitized; null when
   * the entry carries none. */
  approval_decision: string | null;
  undo_id: string | null;
}

function cleanString(value: unknown, cap: number, keepNewlines = false): string | null {
  if (typeof value !== "string") return null;
  const stripped = value.replace(
    keepNewlines ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g
      : /[\u0000-\u001f\u007f]/g,
    "",
  );
  return stripped.length <= cap ? stripped : stripped.slice(0, cap - 1) + "…";
}

/** One argument as the human reads it (v429approvalcards,
 * moved here v429paneloutcome so activity cards share it):
 * key = value, paths as basenames (input.step, live-planned),
 * long values truncated, the confirm flag itself omitted —
 * never arg names only, never a full filesystem path in the
 * primary view. */
export interface HumanArgumentValue {
  key: string;
  value: string;
}

function humanValue(value: unknown): string {
  if (typeof value === "string") {
    const clean = value.replace(/[\u0000-\u001f\u007f]/g, "");
    // Path-like strings read as their basename; a value with
    // slashes that is not a path (a layer id) keeps its tail
    // too — the card is for deciding, not for copying paths.
    const tail = clean.split(/[\\/]/).filter(Boolean).pop() ?? clean;
    const shown = clean.includes("/") || clean.includes("\\")
      ? tail : clean;
    return shown.length > 80 ? `${shown.slice(0, 77)}…` : shown;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value.slice(0, 8).map(humanValue).join(", ");
  }
  if (value === null) return "null";
  const json = JSON.stringify(value) ?? "";
  return json.length > 80 ? `${json.slice(0, 77)}…` : json;
}

export function humanArgumentValues(
  args: Record<string, unknown>,
): HumanArgumentValue[] {
  return Object.entries(args)
    .filter(([k, v]) =>
      k !== "confirm" && v !== undefined &&
      // Machine ids are not human facts (v429panelreflect):
      // the undo entry showed its raw undo_id UUID, thread
      // entries their threadId. anchorId is the exception —
      // it names a place on the job, prefix included below.
      (k === "anchorId" || k === "anchor_id" ||
        !/(?:_id|Id)$/.test(k)))
    .slice(0, 8)
    .map(([key, value]) => ({
      key: key.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 64),
      // A design program is not a path or a label: its size
      // is the human fact, never a mangled code tail.
      // An anchor id keeps its kind prefix (pocket/<layer>,
      // part/<name>): the slash is identity, not a path.
      value: key === "program" && typeof value === "string"
        ? `${value.length} chars`
        : (key === "anchorId" || key === "anchor_id") &&
            typeof value === "string"
          ? (() => {
              const clean = value.replace(/[\u0000-\u001f\u007f]/g, "");
              return clean.length > 80
                ? `${clean.slice(0, 77)}…` : clean;
            })()
          : humanValue(value),
    }));
}

export function normalizeActivityEntry(entry: ActivityEntry): NormalizedActivityEntry {
  const raw = entry as unknown as Record<string, unknown>;
  const message = cleanString(raw.message, 2000, true);
  const toolRaw = cleanString(raw.tool, 128) ?? "";
  const isProse =
    toolRaw === "message" || toolRaw === "prose" ||
    (toolRaw === "" && message !== null && message !== "");
  const clientRaw =
    typeof raw.client === "object" && raw.client !== null
      ? (raw.client as Record<string, unknown>)
      : {};
  const argsRaw =
    typeof raw.arguments === "object" && raw.arguments !== null &&
    !Array.isArray(raw.arguments)
      ? (raw.arguments as Record<string, unknown>)
      : {};
  const duration = raw.duration_ms;
  return {
    seq: Number.isFinite(raw.seq) ? Math.max(0, Math.floor(raw.seq as number)) : 0,
    ts: cleanString(raw.ts, 64) ?? "",
    session_id: cleanString(raw.session_id, 128) || "unknown",
    client: {
      name: cleanString(clientRaw.name, 128) || "unknown",
      version: cleanString(clientRaw.version, 64) ?? "",
    },
    kind: isProse ? "prose" : "tool_result",
    tool: isProse ? null : toolRaw || "unknown",
    tier:
      raw.tier === "auto" || raw.tier === "confirm" || raw.tier === "never"
        ? raw.tier
        : null,
    outcome: entry.outcome,
    error: cleanString(raw.error, 128),
    duration_ms:
      typeof duration === "number" && Number.isFinite(duration)
        ? Math.min(86_400_000, Math.max(0, Math.round(duration)))
        : 0,
    message: message === "" ? null : message,
    argument_keys: Object.keys(argsRaw)
      .slice(0, 12)
      .map((k) => cleanString(k, 64) ?? ""),
    argument_values: humanArgumentValues(argsRaw),
    approval_decision: (() => {
      const a = (typeof raw.approval === "object" && raw.approval !== null)
        ? raw.approval as Record<string, unknown> : {};
      const d = cleanString(a.decision, 32);
      return d === "approved" || d === "denied" || d === "timeout" || d === "forged"
        ? d : null;
    })(),
    undo_id: cleanString(raw.undo_id, 128),
  };
}

/** The latest `cap` entries normalized, chronological (file
 * order), with truncation and corrupt lines named. Missing log
 * is empty, not an error. Read-only. */
export function recentActivity(
  jobDir: string,
  cap: number = RECENT_ACTIVITY_CAP,
): { entries: NormalizedActivityEntry[]; truncated: boolean; corruptLines: number[] } {
  const { entries, corruptLines } = readActivityLog(jobDir);
  return {
    entries: entries.slice(-cap).map(normalizeActivityEntry),
    truncated: entries.length > cap,
    corruptLines,
  };
}

const MAX_ARGUMENTS_JSON = 4096;

/** Arguments verbatim for replay, capped so a hostile or
 * malformed call cannot bloat the log: an oversized argument
 * object records its keys and the truncation, by name. */
export function sanitizeActivityArguments(
  args: Record<string, unknown>,
): Record<string, unknown> {
  let json: string;
  try {
    json = JSON.stringify(args) ?? "{}";
  } catch {
    return { __unserializable__: true, keys: Object.keys(args) };
  }
  if (json.length <= MAX_ARGUMENTS_JSON) return JSON.parse(json) as Record<string, unknown>;
  return { __truncated__: true, keys: Object.keys(args) };
}

// Appends serialize through this chain: concurrent sessions
// (HTTP) interleave whole entries in recorded order, and seq
// (derived from the file inside the critical section) stays
// contiguous in file order.
let appendChain: Promise<void> = Promise.resolve();

export interface ActivityAppend {
  sessionId: string;
  client: { name: string; version: string };
  tool: string;
  tier: ActivityTier;
  error: string | null;
  durationMs: number;
  arguments: Record<string, unknown>;
  approval?: ActivityEntry["approval"];
  undoId?: string;
  /** Injectable clock for tests; defaults to wall time. */
  nowMs?: number;
}

/** Append one entry to the job's log. The caller has already
 * resolved an existing job dir; this never creates one.
 * Rejects on I/O failure — the dispatcher decides what a
 * recorder failure means for the call (it must not rewrite
 * the call's outcome after a stage already ran). */
export function appendActivityEntry(
  jobDir: string,
  append: ActivityAppend,
): Promise<ActivityEntry> {
  const run = appendChain.then(() => {
    const path = activityLogPath(jobDir);
    let existing = "";
    try {
      existing = readFileSync(path, "utf-8");
    } catch {
      existing = "";
    }
    // seq is the line number the entry will occupy: every
    // prior line counts, corrupt ones included, so seq is
    // stable across restarts and gaps name the damage.
    const priorLines = existing === "" ? 0 : existing.split("\n").length - (existing.endsWith("\n") ? 1 : 0);
    const entry: ActivityEntry = {
      v: ACTIVITY_LOG_VERSION,
      seq: priorLines + 1,
      ts: new Date(append.nowMs ?? Date.now()).toISOString(),
      session_id: append.sessionId,
      client: append.client,
      tool: append.tool,
      tier: append.tier,
      outcome: activityOutcome(append.error),
      error: append.error,
      duration_ms: Math.round(append.durationMs),
      arguments: sanitizeActivityArguments(append.arguments),
      ...(append.approval ? { approval: append.approval } : {}),
      ...(append.undoId ? { undo_id: append.undoId } : {}),
    };
    // A truncated last line keeps its own line: the new entry
    // starts fresh after it instead of merging into the damage.
    const separator = existing !== "" && !existing.endsWith("\n") ? "\n" : "";
    appendFileSync(path, `${separator}${JSON.stringify(entry)}\n`, "utf-8");
    return entry;
  });
  appendChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function isJobDir(path: string): boolean {
  return existsSync(join(path, "job.json"));
}

function stringArg(args: Record<string, unknown>, key: string): string | null {
  const value = args[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** The job dir a tool call logs to, or null when the call
 * names no existing job (nothing is written anywhere then).
 * `resultJobDir` is the plan result's job_dir when the stage
 * produced one — the job actually written, which covers a
 * defaulted out dir the arguments never named. */
export function resolveActivityJobDir(
  tool: string,
  args: Record<string, unknown>,
  resultJobDir?: string | null,
): string | null {
  const jobDir = stringArg(args, "jobDir");
  if (jobDir !== null) return isJobDir(jobDir) ? jobDir : null;
  // Collaboration tools (v429mcptools) may name the job by id
  // (openJob) or by session default; their result job_dir is
  // where the call acted, so it logs there.
  if (resultJobDir && isJobDir(resultJobDir)) return resultJobDir;
  if (tool === "plan") {
    if (resultJobDir && isJobDir(resultJobDir)) return resultJobDir;
    const out = stringArg(args, "out");
    if (out !== null && isJobDir(out)) return out;
    // A refused/failed plan that wrote no job falls through
    // to the source job below, so the refusal is still on
    // record where the agent was working.
  }
  const step = stringArg(args, "step");
  if (step !== null) {
    const stepDir = dirname(step);
    // The embedded-input layout: <job>/inputs/input.step.
    if (basename(stepDir) === "inputs" && isJobDir(dirname(stepDir))) {
      return dirname(stepDir);
    }
    if (isJobDir(stepDir)) return stepDir;
  }
  return null;
}
