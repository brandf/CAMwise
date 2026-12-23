// app/highlight_intents.ts — highlight intents on anchors
// (V5.5, v428highlight).
//
// Agentic-first pointing: the agent emits a highlight intent
// (show / problem / changed / suggest) bound to a stable
// anchor id (anchor_threads.ts model: part/<name>,
// <operation>/<layer>, clamp/<id>@<x>,<y>, control/<data-role>)
// and the page renders it in place on the anchored element —
// pro CAD highlights geometry; the legacy baggage (modal
// dialogs, manual hunting, screenshot arrows) is dropped.
// Highlighting never mutates job state: the only job file
// written is highlights.json, and Brandon dismisses from the
// panel. There is no approve/apply here — a suggest highlight
// points, it does not change anything.
//
// Semantics:
//   - One ACTIVE highlight per anchor. A new highlight on an
//     anchor with an active one supersedes it, named both
//     ways: the new view carries supersedes=<old id>, the old
//     reads status superseded + superseded_by=<new id>.
//   - Dismiss clears the active highlight (Brandon's action).
//     Dismissing a dismissed/superseded highlight refuses
//     highlight_not_active; unknown id highlight_not_found.
//   - Unknown anchor refuses anchor_unknown naming the id,
//     unknown intent highlight_intent_unknown; both write
//     nothing.
//   - Orphaned anchor (feature renamed/deleted since) reads
//     back anchor_orphaned on the creation snapshot, never
//     re-pointed at a similar feature; dismiss still works.
//
// Storage mirrors threads.json discipline: <jobDir>/
// highlights.json, append-only JSON-lines events
// (highlight_created / highlight_dismissed), appends
// serialized in-process, seq = line number derived from the
// file, ids highlight-<creation seq>. Corrupt lines (bad
// JSON/shape, duplicate creation, dismiss of unknown or
// non-active) are skipped and reported by line number; the
// next append lands on its own line after the damage.
// Supersede is derived by folding, never stored as a rewrite.
//
// highlights.json is pointing, not a stage output: a plan/
// rerun swap preserves it byte-for-byte (assemble.ts
// swapIntoPlace, like threads.json), outputs collection
// never hashes it, and agent-action undo leaves it in place
// (confirm_undo.ts). Job plan outputs are byte-unchanged.

import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CamwiseError } from "../model/index.ts";
import { readJobAnchors, type Anchor } from "./anchor_threads.ts";

export const HIGHLIGHTS_FILE = "highlights.json";
export const HIGHLIGHTS_VERSION = 1;

export const HIGHLIGHT_INTENTS = [
  "show", "problem", "changed", "suggest",
] as const;
export type HighlightIntent = (typeof HIGHLIGHT_INTENTS)[number];

export interface HighlightView {
  id: string;
  /** Current anchor when anchored; the creation snapshot,
   * unchanged, when orphaned. */
  anchor: Anchor;
  anchor_status: "anchored" | "orphaned";
  /** Present only when orphaned, by name. */
  anchor_error?: "anchor_orphaned";
  intent: HighlightIntent;
  message: string;
  author: string;
  status: "active" | "dismissed" | "superseded";
  /** Id of the active highlight this one replaced, else null. */
  supersedes: string | null;
  /** Present only when superseded: the replacing highlight. */
  superseded_by?: string;
  created_at: string;
  updated_at: string;
}

type Obj = Record<string, unknown>;

function isObj(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cleanString(
  value: unknown, cap: number, keepNewlines = false,
): string | null {
  if (typeof value !== "string") return null;
  const stripped = value.replace(
    keepNewlines ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g
      : /[\u0000-\u001f\u007f]/g,
    "",
  );
  return stripped.length <= cap ? stripped : stripped.slice(0, cap - 1) + "…";
}

export function highlightsPath(jobDir: string): string {
  return join(jobDir, HIGHLIGHTS_FILE);
}

// ---------------------------------------------------------------- storage

type RecordType = "highlight_created" | "highlight_dismissed";

interface HighlightRecord {
  v: typeof HIGHLIGHTS_VERSION;
  seq: number;
  ts: string;
  type: RecordType;
  highlight_id: string;
  anchor?: Anchor;
  intent?: HighlightIntent;
  message?: string;
  author: string;
}

function asAnchor(value: unknown): Anchor | null {
  if (!isObj(value)) return null;
  const id = cleanString(value.id, 512);
  const dataRole = cleanString(value.data_role, 128);
  const feature = cleanString(value.feature, 512);
  const kind = value.kind;
  if (!id || !dataRole || !feature) return null;
  if (kind !== "part" && kind !== "feature" &&
      kind !== "clamp" && kind !== "control") return null;
  return {
    id,
    data_role: dataRole,
    kind,
    part: cleanString(value.part, 256),
    feature,
    label: cleanString(value.label, 512) ?? feature,
  };
}

function asRecord(value: unknown): HighlightRecord | null {
  if (!isObj(value)) return null;
  if (value.v !== HIGHLIGHTS_VERSION) return null;
  if (typeof value.seq !== "number" || !Number.isFinite(value.seq)) return null;
  if (typeof value.ts !== "string" || value.ts === "") return null;
  if (value.type !== "highlight_created" &&
      value.type !== "highlight_dismissed") return null;
  const highlightId = cleanString(value.highlight_id, 128);
  if (!highlightId) return null;
  const record: HighlightRecord = {
    v: HIGHLIGHTS_VERSION,
    seq: value.seq,
    ts: cleanString(value.ts, 64) ?? "",
    type: value.type,
    highlight_id: highlightId,
    author: cleanString(value.author, 128) || "unknown",
  };
  if (record.type === "highlight_created") {
    const anchor = asAnchor(value.anchor);
    const intent = value.intent;
    if (!anchor) return null;
    if (!(HIGHLIGHT_INTENTS as readonly string[]).includes(intent as string)) {
      return null;
    }
    record.anchor = anchor;
    record.intent = intent as HighlightIntent;
    record.message = cleanString(value.message, 2000, true) ?? "";
  }
  return record;
}

interface FoldedHighlight {
  id: string;
  anchor: Anchor;
  intent: HighlightIntent;
  message: string;
  author: string;
  status: "active" | "dismissed" | "superseded";
  supersedes: string | null;
  superseded_by?: string;
  created_at: string;
  updated_at: string;
}

/** Fold events in file order. A creation supersedes the
 * currently-active highlight on the same anchor (derived,
 * named both ways). Corrupt lines change nothing and are
 * reported by number. A missing file is empty. */
function foldHighlights(jobDir: string): {
  highlights: FoldedHighlight[];
  corruptLines: number[];
  priorLines: number;
  existing: string;
} {
  let existing = "";
  try {
    existing = readFileSync(highlightsPath(jobDir), "utf-8");
  } catch {
    existing = "";
  }
  const lines = existing === "" ? [] : existing.split("\n");
  const priorLines =
    existing === "" ? 0
    : lines.length - (existing.endsWith("\n") ? 1 : 0);
  const byId = new Map<string, FoldedHighlight>();
  const activeByAnchor = new Map<string, FoldedHighlight>();
  const corruptLines: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === "") continue;
    let record: HighlightRecord | null = null;
    try {
      record = asRecord(JSON.parse(line));
    } catch {
      record = null;
    }
    if (!record) {
      corruptLines.push(i + 1);
      continue;
    }
    if (record.type === "highlight_created") {
      if (byId.has(record.highlight_id)) {
        corruptLines.push(i + 1);
        continue;
      }
      const prior = activeByAnchor.get(record.anchor!.id);
      const folded: FoldedHighlight = {
        id: record.highlight_id,
        anchor: record.anchor!,
        intent: record.intent!,
        message: record.message ?? "",
        author: record.author,
        status: "active",
        supersedes: prior ? prior.id : null,
        created_at: record.ts,
        updated_at: record.ts,
      };
      if (prior) {
        prior.status = "superseded";
        prior.superseded_by = folded.id;
        prior.updated_at = record.ts;
      }
      byId.set(folded.id, folded);
      activeByAnchor.set(folded.anchor.id, folded);
      continue;
    }
    const target = byId.get(record.highlight_id);
    if (!target || target.status !== "active") {
      corruptLines.push(i + 1);
      continue;
    }
    target.status = "dismissed";
    target.updated_at = record.ts;
    if (activeByAnchor.get(target.anchor.id) === target) {
      activeByAnchor.delete(target.anchor.id);
    }
  }
  return { highlights: [...byId.values()], corruptLines, priorLines, existing };
}

function toView(h: FoldedHighlight, anchors: Anchor[]): HighlightView {
  const current = anchors.find((a) => a.id === h.anchor.id);
  return {
    id: h.id,
    anchor: current ?? h.anchor,
    anchor_status: current ? "anchored" : "orphaned",
    ...(current ? {} : { anchor_error: "anchor_orphaned" as const }),
    intent: h.intent,
    message: h.message,
    author: h.author,
    status: h.status,
    supersedes: h.supersedes,
    ...(h.superseded_by ? { superseded_by: h.superseded_by } : {}),
    created_at: h.created_at,
    updated_at: h.updated_at,
  };
}

/** Highlights for a job dir (all statuses; the panel renders
 * active) with anchor re-resolution against current job.json,
 * plus corrupt lines by number. Read-only: writes nothing. */
export function readHighlights(jobDir: string): {
  highlights: HighlightView[];
  corruptLines: number[];
} {
  const anchors = readJobAnchors(jobDir);
  const { highlights, corruptLines } = foldHighlights(jobDir);
  return {
    highlights: highlights.map((h) => toView(h, anchors)),
    corruptLines,
  };
}

// Appends serialize through this chain (threads discipline):
// validation + append inside the critical section, seq
// derived from the file stays contiguous in file order.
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
  record: Omit<HighlightRecord, "v" | "seq">,
): HighlightRecord {
  const full: HighlightRecord = {
    v: HIGHLIGHTS_VERSION,
    seq: priorLines + 1,
    ...record,
  };
  const separator = existing !== "" && !existing.endsWith("\n") ? "\n" : "";
  appendFileSync(
    highlightsPath(jobDir),
    `${separator}${JSON.stringify(full)}\n`, "utf-8");
  return full;
}

export interface CreateHighlightInput {
  anchorId: unknown;
  intent: unknown;
  message?: unknown;
  author?: unknown;
  /** Injectable clock for tests; defaults to wall time. */
  nowMs?: number;
}

/** Emit a highlight intent on an anchor of this job.
 * Supersedes the anchor's active highlight (named). Unknown
 * anchor/intent refuse by name and write nothing. The only
 * job file written is highlights.json. */
export function createHighlight(
  jobDir: string, input: CreateHighlightInput,
): Promise<HighlightView> {
  return serialized(() => {
    const intent = typeof input.intent === "string" ? input.intent : "";
    if (!(HIGHLIGHT_INTENTS as readonly string[]).includes(intent)) {
      throw new CamwiseError(
        "highlight_intent_unknown",
        `unknown highlight intent: ${intent || "(missing intent)"} ` +
        `(known: ${HIGHLIGHT_INTENTS.join(", ")})`,
      );
    }
    const anchors = readJobAnchors(jobDir);
    const anchorId = typeof input.anchorId === "string" ? input.anchorId : "";
    const anchor = anchors.find((a) => a.id === anchorId);
    if (!anchor) {
      throw new CamwiseError(
        "anchor_unknown",
        `unknown anchor for this job: ${anchorId || "(missing anchor_id)"}`,
      );
    }
    const { highlights, priorLines, existing } = foldHighlights(jobDir);
    const prior = highlights.find(
      (h) => h.status === "active" && h.anchor.id === anchor.id);
    const record = appendRecord(jobDir, priorLines, existing, {
      ts: new Date(input.nowMs ?? Date.now()).toISOString(),
      type: "highlight_created",
      highlight_id: `highlight-${priorLines + 1}`,
      anchor,
      intent: intent as HighlightIntent,
      message: cleanString(input.message, 2000, true)?.trim() ?? "",
      author: cleanString(input.author, 128)?.trim() || "agent",
    });
    return toView(
      {
        id: record.highlight_id,
        anchor,
        intent: record.intent!,
        message: record.message ?? "",
        author: record.author,
        status: "active",
        supersedes: prior ? prior.id : null,
        created_at: record.ts,
        updated_at: record.ts,
      },
      anchors,
    );
  });
}

/** Dismiss the active highlight (Brandon's action). Unknown
 * id refuses highlight_not_found; a dismissed/superseded
 * highlight refuses highlight_not_active naming its status. */
export function dismissHighlight(
  jobDir: string,
  highlightId: string,
  input: { author?: unknown; nowMs?: number } = {},
): Promise<HighlightView> {
  return serialized(() => {
    const anchors = readJobAnchors(jobDir);
    const { highlights, priorLines, existing } = foldHighlights(jobDir);
    const target = highlights.find((h) => h.id === highlightId);
    if (!target) {
      throw new CamwiseError(
        "highlight_not_found", `no such highlight: ${highlightId}`);
    }
    if (target.status !== "active") {
      throw new CamwiseError(
        "highlight_not_active",
        `highlight is not active (${target.status}): ${highlightId}`,
      );
    }
    const record = appendRecord(jobDir, priorLines, existing, {
      ts: new Date(input.nowMs ?? Date.now()).toISOString(),
      type: "highlight_dismissed",
      highlight_id: highlightId,
      author: cleanString(input.author, 128)?.trim() || "Brandon",
    });
    target.status = "dismissed";
    target.updated_at = record.ts;
    return toView(target, anchors);
  });
}
