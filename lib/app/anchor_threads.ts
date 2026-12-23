// app/anchor_threads.ts — anchor model + discussion threads
// in the job dir (V5.4a, v428anchormodel).
//
// Agentic-first discussion: Brandon and the agent talk about
// the exact pocket/part/control, not a screenshot. An anchor
// is a machine-readable identity derived from the panel
// data-role hooks plus feature identity, stable across
// re-plan because it is re-derived from job.json every read:
//
//   part/<part name>                  data-role="part" (jobs.ts)
//   <operation>/<layer name>          pocket/drill/profile/…
//                                     feature layers of job.json
//   clamp/<clamp_id>@<x_mm>,<y_mm>    data-role="clamp"; the
//                                     position is part of the
//                                     identity because clamp ids
//                                     repeat (the bench container
//                                     has two test-tt-clamp
//                                     clamps) and an index would
//                                     silently re-point when a
//                                     clamp is removed
//   control/<data-role>               panel controls (job-prep.ts
//                                     / app.ts hooks, registry
//                                     below)
//
// A thread stores its anchor snapshot at creation. On every
// read the snapshot id is matched EXACTLY against the anchors
// re-derived from the current job.json: match = anchored
// (the current anchor is served), no match = orphaned by
// name (anchor_orphaned, snapshot served unchanged). There is
// no fuzzy/nearest matching — a renamed or deleted feature
// orphans its threads, never silently re-points them at a
// different or similar feature.
//
// Storage is <jobDir>/threads.json: append-only JSON-lines
// event records (thread_created / thread_message /
// thread_resolved / thread_reopened), one record per line,
// mirroring activity.jsonl discipline — appends are
// serialized in-process and each is a single O_APPEND write,
// so concurrent writers interleave whole records; seq is the
// record's line number, derived from the file, so it
// continues across restarts with no server state; thread ids
// are thread-<creation seq>. A corrupt/truncated/hand-edited
// line (bad JSON, bad shape, duplicate creation, event for an
// unknown thread, resolve-of-resolved) is tolerated by name —
// readers skip it and report threads_corrupt with the line
// numbers, and the next append lands on its own line after
// it. State is derived by folding records in file order;
// records are never rewritten.
//
// threads.json is discussion, not a stage output: a plan/
// rerun swap into the job dir preserves it byte-for-byte
// (assemble.ts swapIntoPlace, like activity.jsonl), outputs
// collection never hashes it into job.json, and agent-action
// undo leaves it in place (confirm_undo.ts). Creating or
// resolving a thread writes no job file except threads.json.

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CamwiseError } from "../model/index.ts";

export const THREADS_FILE = "threads.json";
export const THREADS_VERSION = 1;

export type AnchorKind = "part" | "feature" | "clamp" | "control";

export interface Anchor {
  /** Stable id: <data-role>/<feature identity>. */
  id: string;
  data_role: string;
  kind: AnchorKind;
  /** Owning part name for feature anchors, else null. */
  part: string | null;
  /** Feature identity: part name, layer name, clamp id, or
   * control data-role. */
  feature: string;
  label: string;
}

/** Panel control hooks a thread can anchor to. Every role
 * here is a real data-role in server/public/job-prep.ts or
 * app.ts; a control anchor resolves regardless of job state
 * because the control exists whenever the panel does. An
 * unlisted control role is anchor_unknown, by name. */
export const CONTROL_ANCHOR_ROLES = [
  "run-form",
  "drop-zone",
  "file-input",
  "run-toolpaths",
  "jp-gcode",
  "gcode-post",
  "run-gcode",
  "guides-open-clamps",
  "view3d",
  "design-source",
  "design-load",
  "design-view3d",
  "layout-preview",
  "sheet",
  "machine-post",
  "save-prefs",
] as const;

export interface ThreadMessage {
  author: string;
  body: string;
  ts: string;
}

export interface ThreadView {
  id: string;
  /** Current anchor when anchored; the creation snapshot,
   * unchanged, when orphaned. */
  anchor: Anchor;
  anchor_status: "anchored" | "orphaned";
  /** Present only when orphaned, by name. */
  anchor_error?: "anchor_orphaned";
  status: "open" | "resolved";
  messages: ThreadMessage[];
  created_at: string;
  updated_at: string;
}

type Obj = Record<string, unknown>;

function isObj(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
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

function coord(value: number): string {
  return String(Math.round(value * 100) / 100);
}

/** Anchors re-derived from a parsed job.json (defensive over
 * unknown shapes: flat single-part jobs carry unprefixed
 * layers and no parts array; either shape anchors its
 * features). Duplicate ids keep the first derivation. */
export function anchorsForJob(job: unknown): Anchor[] {
  const anchors: Anchor[] = [];
  const seen = new Set<string>();
  const push = (anchor: Anchor) => {
    if (seen.has(anchor.id)) return;
    seen.add(anchor.id);
    anchors.push(anchor);
  };
  const root = isObj(job) ? job : {};

  if (Array.isArray(root.parts)) {
    for (const entry of root.parts) {
      if (!isObj(entry)) continue;
      const name = str(entry.name);
      if (!name) continue;
      push({
        id: `part/${name}`,
        data_role: "part",
        kind: "part",
        part: name,
        feature: name,
        label: str(entry.label) ?? name,
      });
    }
  }

  if (Array.isArray(root.layers)) {
    for (const entry of root.layers) {
      if (!isObj(entry)) continue;
      const layer = str(entry.layer);
      const operation = str(entry.operation);
      if (!layer || !operation) continue;
      push({
        id: `${operation}/${layer}`,
        data_role: operation,
        kind: "feature",
        part: str(entry.part),
        feature: layer,
        label: layer,
      });
    }
  }

  const workholding = isObj(root.workholding) ? root.workholding : null;
  if (workholding && Array.isArray(workholding.clamps)) {
    for (const entry of workholding.clamps) {
      if (!isObj(entry)) continue;
      const clampId = str(entry.clamp_id) ?? str(entry.method) ?? "clamp";
      const x = entry.x_mm;
      const y = entry.y_mm;
      const placed =
        typeof x === "number" && Number.isFinite(x) &&
        typeof y === "number" && Number.isFinite(y);
      push({
        id: placed ? `clamp/${clampId}@${coord(x)},${coord(y)}` : `clamp/${clampId}`,
        data_role: "clamp",
        kind: "clamp",
        part: null,
        feature: clampId,
        label: placed ? `${clampId} @ ${coord(x)},${coord(y)}` : clampId,
      });
    }
  }

  for (const role of CONTROL_ANCHOR_ROLES) {
    push({
      id: `control/${role}`,
      data_role: role,
      kind: "control",
      part: null,
      feature: role,
      label: role,
    });
  }
  return anchors;
}

export function threadsPath(jobDir: string): string {
  return join(jobDir, THREADS_FILE);
}

/** Anchors for a job dir. Throws job_not_found / job_invalid
 * by name — an anchor list for a non-job is never invented. */
export function readJobAnchors(jobDir: string): Anchor[] {
  const path = join(jobDir, "job.json");
  if (!existsSync(path)) {
    throw new CamwiseError("job_not_found", `job dir not found: ${jobDir}`);
  }
  let job: unknown;
  try {
    job = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    throw new CamwiseError("job_invalid", `job could not be read: ${jobDir}`);
  }
  return anchorsForJob(job);
}

// ---------------------------------------------------------------- storage

type RecordType =
  | "thread_created" | "thread_message"
  | "thread_resolved" | "thread_reopened";

interface ThreadRecord {
  v: typeof THREADS_VERSION;
  seq: number;
  ts: string;
  type: RecordType;
  thread_id: string;
  anchor?: Anchor;
  author: string;
  body?: string;
}

const RECORD_TYPES = new Set([
  "thread_created", "thread_message", "thread_resolved", "thread_reopened",
]);

function asAnchor(value: unknown): Anchor | null {
  if (!isObj(value)) return null;
  const id = cleanString(value.id, 512);
  const dataRole = cleanString(value.data_role, 128);
  const feature = cleanString(value.feature, 512);
  const kind = value.kind;
  if (!id || !dataRole || !feature) return null;
  if (kind !== "part" && kind !== "feature" && kind !== "clamp" && kind !== "control") {
    return null;
  }
  return {
    id,
    data_role: dataRole,
    kind,
    part: cleanString(value.part, 256),
    feature,
    label: cleanString(value.label, 512) ?? feature,
  };
}

function asRecord(value: unknown): ThreadRecord | null {
  if (!isObj(value)) return null;
  if (value.v !== THREADS_VERSION) return null;
  if (typeof value.seq !== "number" || !Number.isFinite(value.seq)) return null;
  if (typeof value.ts !== "string" || value.ts === "") return null;
  if (typeof value.type !== "string" || !RECORD_TYPES.has(value.type)) return null;
  const threadId = cleanString(value.thread_id, 128);
  if (!threadId) return null;
  const type = value.type as RecordType;
  const record: ThreadRecord = {
    v: THREADS_VERSION,
    seq: value.seq,
    ts: cleanString(value.ts, 64) ?? "",
    type,
    thread_id: threadId,
    author: cleanString(value.author, 128) || "unknown",
  };
  if (type === "thread_created") {
    const anchor = asAnchor(value.anchor);
    const body = cleanString(value.body, 8000, true);
    if (!anchor || !body || body.trim() === "") return null;
    record.anchor = anchor;
    record.body = body;
  }
  if (type === "thread_message") {
    const body = cleanString(value.body, 8000, true);
    if (!body || body.trim() === "") return null;
    record.body = body;
  }
  return record;
}

interface FoldedThread {
  id: string;
  anchor: Anchor;
  status: "open" | "resolved";
  messages: ThreadMessage[];
  created_at: string;
  updated_at: string;
}

/** Fold the event records in file order. Lines that do not
 * parse, do not validate, duplicate a creation, address an
 * unknown thread, or contradict the folded state
 * (resolve-of-resolved, reopen-of-open) are corrupt by line
 * number and change nothing. A missing file is empty. */
function foldThreads(jobDir: string): {
  threads: FoldedThread[];
  corruptLines: number[];
  priorLines: number;
  existing: string;
} {
  let existing = "";
  try {
    existing = readFileSync(threadsPath(jobDir), "utf-8");
  } catch {
    existing = "";
  }
  const lines = existing === "" ? [] : existing.split("\n");
  const priorLines =
    existing === "" ? 0
    : lines.length - (existing.endsWith("\n") ? 1 : 0);
  const byId = new Map<string, FoldedThread>();
  const corruptLines: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === "") continue;
    let record: ThreadRecord | null = null;
    try {
      record = asRecord(JSON.parse(line));
    } catch {
      record = null;
    }
    if (!record) {
      corruptLines.push(i + 1);
      continue;
    }
    if (record.type === "thread_created") {
      if (byId.has(record.thread_id)) {
        corruptLines.push(i + 1);
        continue;
      }
      byId.set(record.thread_id, {
        id: record.thread_id,
        anchor: record.anchor!,
        status: "open",
        messages: [{ author: record.author, body: record.body!, ts: record.ts }],
        created_at: record.ts,
        updated_at: record.ts,
      });
      continue;
    }
    const thread = byId.get(record.thread_id);
    if (!thread) {
      corruptLines.push(i + 1);
      continue;
    }
    if (record.type === "thread_message") {
      thread.messages.push({ author: record.author, body: record.body!, ts: record.ts });
    } else if (record.type === "thread_resolved") {
      if (thread.status === "resolved") {
        corruptLines.push(i + 1);
        continue;
      }
      thread.status = "resolved";
    } else {
      if (thread.status === "open") {
        corruptLines.push(i + 1);
        continue;
      }
      thread.status = "open";
    }
    thread.updated_at = record.ts;
  }
  return { threads: [...byId.values()], corruptLines, priorLines, existing };
}

function toView(thread: FoldedThread, anchors: Anchor[]): ThreadView {
  const current = anchors.find((a) => a.id === thread.anchor.id);
  return {
    id: thread.id,
    anchor: current ?? thread.anchor,
    anchor_status: current ? "anchored" : "orphaned",
    ...(current ? {} : { anchor_error: "anchor_orphaned" as const }),
    status: thread.status,
    messages: thread.messages,
    created_at: thread.created_at,
    updated_at: thread.updated_at,
  };
}

/** Threads for a job dir with anchor re-resolution against
 * the current job.json, plus corrupt lines by number.
 * Read-only: writes nothing. */
export function readThreads(jobDir: string): {
  threads: ThreadView[];
  corruptLines: number[];
} {
  const anchors = readJobAnchors(jobDir);
  const { threads, corruptLines } = foldThreads(jobDir);
  return { threads: threads.map((t) => toView(t, anchors)), corruptLines };
}

// Appends serialize through this chain (the activity_log
// discipline): validation and the append happen inside the
// critical section, so concurrent creates/resolves cannot
// interleave a state check with another writer's record, and
// seq (derived from the file) stays contiguous in file order.
let appendChain: Promise<void> = Promise.resolve();

function serialized<T>(run: () => T): Promise<T> {
  const result = appendChain.then(run);
  appendChain = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

function appendRecord(
  jobDir: string,
  priorLines: number,
  existing: string,
  record: Omit<ThreadRecord, "v" | "seq">,
): ThreadRecord {
  const full: ThreadRecord = {
    v: THREADS_VERSION,
    seq: priorLines + 1,
    ...record,
  };
  // A truncated last line keeps its own line: the new record
  // starts fresh after it instead of merging into the damage.
  const separator = existing !== "" && !existing.endsWith("\n") ? "\n" : "";
  appendFileSync(threadsPath(jobDir), `${separator}${JSON.stringify(full)}\n`, "utf-8");
  return full;
}

function cleanAuthor(author: unknown): string {
  return cleanString(author, 128)?.trim() || "unknown";
}

function cleanBody(body: unknown): string {
  const cleaned = cleanString(body, 8000, true)?.trim() ?? "";
  if (cleaned === "") {
    throw new CamwiseError(
      "thread_body_required",
      "a thread message needs a non-empty body",
    );
  }
  return cleaned;
}

export interface CreateThreadInput {
  anchorId: unknown;
  author?: unknown;
  body: unknown;
  /** Injectable clock for tests; defaults to wall time. */
  nowMs?: number;
}

/** Create a thread on an anchor of this job. Unknown anchor
 * refuses anchor_unknown naming the id and writes nothing. */
export function createThread(
  jobDir: string, input: CreateThreadInput,
): Promise<ThreadView> {
  return serialized(() => {
    const anchors = readJobAnchors(jobDir);
    const anchorId = typeof input.anchorId === "string" ? input.anchorId : "";
    const anchor = anchors.find((a) => a.id === anchorId);
    if (!anchor) {
      throw new CamwiseError(
        "anchor_unknown",
        `unknown anchor for this job: ${anchorId || "(missing anchor_id)"}`,
      );
    }
    const body = cleanBody(input.body);
    const { priorLines, existing } = foldThreads(jobDir);
    const record = appendRecord(jobDir, priorLines, existing, {
      ts: new Date(input.nowMs ?? Date.now()).toISOString(),
      type: "thread_created",
      thread_id: `thread-${priorLines + 1}`,
      anchor,
      author: cleanAuthor(input.author),
      body,
    });
    return toView(
      {
        id: record.thread_id,
        anchor,
        status: "open",
        messages: [{ author: record.author, body, ts: record.ts }],
        created_at: record.ts,
        updated_at: record.ts,
      },
      anchors,
    );
  });
}

function findThread(jobDir: string, threadId: string): {
  thread: FoldedThread;
  priorLines: number;
  existing: string;
} {
  const { threads, priorLines, existing } = foldThreads(jobDir);
  const thread = threads.find((t) => t.id === threadId);
  if (!thread) {
    throw new CamwiseError("thread_not_found", `no such thread: ${threadId}`);
  }
  return { thread, priorLines, existing };
}

/** Reply on a thread. Unknown thread refuses by name. */
export function appendThreadMessage(
  jobDir: string,
  threadId: string,
  input: { author?: unknown; body: unknown; nowMs?: number },
): Promise<ThreadView> {
  return serialized(() => {
    const anchors = readJobAnchors(jobDir);
    const { thread, priorLines, existing } = findThread(jobDir, threadId);
    const body = cleanBody(input.body);
    const record = appendRecord(jobDir, priorLines, existing, {
      ts: new Date(input.nowMs ?? Date.now()).toISOString(),
      type: "thread_message",
      thread_id: threadId,
      author: cleanAuthor(input.author),
      body,
    });
    thread.messages.push({ author: record.author, body, ts: record.ts });
    thread.updated_at = record.ts;
    return toView(thread, anchors);
  });
}

/** Resolve or reopen a thread. A transition that contradicts
 * the current state refuses by name and writes nothing. */
export function setThreadResolved(
  jobDir: string,
  threadId: string,
  resolved: boolean,
  input: { author?: unknown; nowMs?: number } = {},
): Promise<ThreadView> {
  return serialized(() => {
    const anchors = readJobAnchors(jobDir);
    const { thread, priorLines, existing } = findThread(jobDir, threadId);
    if (resolved && thread.status === "resolved") {
      throw new CamwiseError(
        "thread_already_resolved", `thread is already resolved: ${threadId}`,
      );
    }
    if (!resolved && thread.status === "open") {
      throw new CamwiseError(
        "thread_not_resolved", `thread is not resolved: ${threadId}`,
      );
    }
    const record = appendRecord(jobDir, priorLines, existing, {
      ts: new Date(input.nowMs ?? Date.now()).toISOString(),
      type: resolved ? "thread_resolved" : "thread_reopened",
      thread_id: threadId,
      author: cleanAuthor(input.author),
    });
    thread.status = resolved ? "resolved" : "open";
    thread.updated_at = record.ts;
    return toView(thread, anchors);
  });
}
