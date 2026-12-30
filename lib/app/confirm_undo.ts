// app/confirm_undo.ts — confirmation ladder UI+enforcement,
// undo (V5.11b, v428confirmundo).
//
// Agentic-first: the human approves outcomes in the agent
// panel, not click-driven setup. A confirm-tier (Ask) MCP call
// carrying confirm:true — the agent's declared intent — now
// also BLOCKS until a human approves or denies it in the
// panel; confirm:true alone is no longer self-consent. Deny
// and timeout refuse by name (confirmation_denied /
// confirmation_timeout) before any handler runs, so the job
// dir is unchanged (the refusal itself is recorded in
// activity.jsonl by the dispatcher).
//
// The MCP process and the web server are separate processes,
// so the rendezvous is file-based under the shared home
// (CAMWISE_AGENT_STATE_DIR relocates the root for both sides;
// pointing it somewhere the panel cannot see fails closed by
// timeout, never open):
//   <root>/agent-approvals/<id>.request.json   MCP side writes
//   <root>/agent-approvals/<id>.decision.json  web server writes
//                                              on panel decision
//   <root>/agent-approvals/<id>.outcome.json   MCP side writes
//                                              when the call
//                                              finishes (panel
//                                              outcome banner,
//                                              v429paneloutcome)
// A decision is bound to the exact request: binding is a
// sha256 over {id, tool, session_id, job_dir, arguments
// digest}, echoed by the panel from the server payload and
// re-validated by both sides. A forged decision, or one for a
// different action/session, refuses by name
// (approval_binding_mismatch at the endpoint,
// confirmation_forged at the MCP side, fail-closed). This is
// a localhost trust boundary: the binding stops cross-action
// and cross-session replay; it is not a defence against a
// local process with write access to the home (that process
// could write the job dir directly). Never-tier tools are
// never offered: a forged never-tier request is excluded from
// the panel payload and its decision refused by name
// (approval_tool_never_allowed).
//
// Undo: before an approved confirm action runs, the job dir
// is snapshotted under <root>/agent-undo/<id>/ (files/ copy +
// manifest.json with pre/post sha256 manifests).
// activity.jsonl is excluded from snapshot, manifests, and
// restore — it is the append-only flight recorder, and the
// undo itself is logged there; threads.json (V5.4a anchored
// discussion) and highlights.json (V5.5 pointing) are
// excluded the same way, since undoing an agent action must
// not roll back the conversation about it or what the agent
// was pointing at.
// Byte-equal means every other file. A plan into a fresh
// out dir snapshots "absent" and its undo removes the
// created dir. Undo refuses by name
// (undo_intervening_edit, files named) when the current tree
// no longer matches the post-action manifest — a manual edit
// since the action is never clobbered. Repeat undo refuses
// undo_already_undone; unknown id undo_not_found.

import { createHash } from "node:crypto";
import {
  copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync,
  renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { CamwiseError } from "../model/index.ts";
import { approvalsDir, undoRootDir } from "./agent_state.ts";
import { CONFIRMATION_LADDER } from "./libtools.ts";
import {
  ACTIVITY_LOG_FILE, humanArgumentValues,
  type HumanArgumentValue,
} from "./activity_log.ts";
import { THREADS_FILE } from "./anchor_threads.ts";
import { HIGHLIGHTS_FILE } from "./highlight_intents.ts";

/** Job-dir files undo never snapshots/restores: the flight
 * recorder, the anchored discussion, and highlight pointing
 * (see header). */
const UNDO_EXEMPT = new Set([ACTIVITY_LOG_FILE, THREADS_FILE, HIGHLIGHTS_FILE]);

export const CONFIRM_TIMEOUT_DEFAULT_MS = 180_000;
const POLL_MS = 100;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_.\-]*$/;

// The shared agent-state root lives in agent_state.ts (V5.6
// page tools rendezvous there too); re-exported for callers
// that learned the paths here.
export { agentStateRoot, approvalsDir, undoRootDir } from "./agent_state.ts";

export function confirmTimeoutMs(): number {
  const raw = Number(process.env.CAMWISE_CONFIRM_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0
    ? Math.floor(raw)
    : CONFIRM_TIMEOUT_DEFAULT_MS;
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
}

function sha256(text: string | Buffer): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Human key = value pairs for the approval card
 * (v429approvalcards) live in activity_log.ts since
 * v429paneloutcome, shared with activity cards. */
export type ApprovalArgumentValue = HumanArgumentValue;
export { humanArgumentValues };

/** The editDesignProgram approval card (v429designresolve):
 * the human approves a change they can read — removed/added
 * source lines vs the program on disk — never a fragment of
 * the proposed program text (the old card showed the
 * path-tail truncation of the whole program). Diff is
 * common-prefix/suffix line trim: exact for the parametric
 * one-line edit, honest counts for larger rewrites, and
 * linear on hostile-size input. */
export function designEditApproval(
  source: unknown,
  program: unknown,
): { argument_values: ApprovalArgumentValue[]; summary: string } {
  const sourcePath = typeof source === "string" ? source : "";
  const base = sourcePath.split(/[\\/]/).filter(Boolean).pop() ??
    "design program";
  const proposed = typeof program === "string" ? program : "";
  const linesOf = (text: string): string[] => {
    const lines = text.split("\n");
    if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    return lines;
  };
  const newLines = linesOf(proposed);
  const tail =
    "commits only if brep-valid + cuttable; last-good preserved on refusal";
  let change: string;
  let summary: string;
  let current: string | null = null;
  if (sourcePath && existsSync(sourcePath)) {
    try {
      current = readFileSync(sourcePath, "utf-8");
    } catch {
      current = null;
    }
  }
  if (current === null) {
    change = sourcePath && existsSync(sourcePath)
      ? `proposed program (${newLines.length} lines)`
      : `new program (${newLines.length} lines)`;
    summary = `${change.startsWith("new") ? "create" : "edit"} design ` +
      `program ${base} (${newLines.length} lines) — ${tail}`;
  } else if (current === proposed) {
    change = `no source change (identical, ${newLines.length} lines)`;
    summary = `edit design program ${base}: no source change — ${tail}`;
  } else {
    const oldLines = linesOf(current);
    let prefix = 0;
    while (
      prefix < oldLines.length && prefix < newLines.length &&
      oldLines[prefix] === newLines[prefix]
    ) prefix++;
    let suffix = 0;
    while (
      suffix < oldLines.length - prefix &&
      suffix < newLines.length - prefix &&
      oldLines[oldLines.length - 1 - suffix] ===
        newLines[newLines.length - 1 - suffix]
    ) suffix++;
    const removed = oldLines.slice(prefix, oldLines.length - suffix);
    const added = newLines.slice(prefix, newLines.length - suffix);
    const show = (line: string): string => {
      const clean = line.trim().replace(/[\u0000-\u001f\u007f]/g, "");
      return clean.length > 48 ? `${clean.slice(0, 45)}…` : clean;
    };
    const parts: string[] = [];
    if (removed.length > 0) parts.push(`- ${show(removed[0]!)}`);
    if (added.length > 0) parts.push(`+ ${show(added[0]!)}`);
    const more = (removed.length > 1 ? `-${removed.length - 1} more` : "") +
      (added.length > 1
        ? `${removed.length > 1 ? "/" : ""}+${added.length - 1} more`
        : "");
    change = parts.join(" ") + (more ? ` (${more} lines)` : "");
    if (change.length > 96) change = `${change.slice(0, 93)}…`;
    summary = `edit design program ${base}: ${parts.join(" ")}` +
      (more ? ` (${more} lines)` : "") + ` — ${tail}`;
  }
  return {
    argument_values: [
      { key: "source", value: base.slice(0, 96) },
      { key: "change", value: change },
    ],
    summary,
  };
}

export interface ApprovalRequest {
  id: string;
  tool: string;
  tier: string;
  session_id: string;
  client: { name: string; version: string };
  job_dir: string | null;
  argument_keys: string[];
  /** Human key = value pairs for the card (v429approvalcards). */
  argument_values: ApprovalArgumentValue[];
  /** The exact proposal in plain words (V5.6 page tools:
   * "set material = ..." / "trigger plan on the page (...)"),
   * so the human approves an outcome they can read, not just
   * argument keys. Null for stage tools. Capped + control-
   * stripped on write and read; panel renders textContent. */
  summary: string | null;
  binding: string;
  requested_at: string;
  expires_at: string;
}

export interface ApprovalDecision {
  id: string;
  decision: "approve" | "deny";
  binding: string;
  tool: string;
  session_id: string;
  decided_at: string;
  decided_by: "panel";
}

function bindingFor(parts: {
  id: string;
  tool: string;
  session_id: string;
  job_dir: string | null;
  arguments: Record<string, unknown>;
}): string {
  return sha256(canonical({
    id: parts.id,
    tool: parts.tool,
    session_id: parts.session_id,
    job_dir: parts.job_dir,
    arguments_digest: sha256(canonical(parts.arguments)),
  }));
}

function writeJsonAtomic(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${crypto.randomUUID()}`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", "utf-8");
  renameSync(tmp, path);
}

function readJson(path: string): unknown | null {
  try {
    return JSON.parse(readFileSync(path, "utf-8")) as unknown;
  } catch {
    return null;
  }
}

function asRequest(value: unknown): ApprovalRequest | null {
  if (typeof value !== "object" || value === null) return null;
  const r = value as Record<string, unknown>;
  if (
    typeof r.id !== "string" || !SAFE_ID.test(r.id) ||
    typeof r.tool !== "string" || typeof r.tier !== "string" ||
    typeof r.session_id !== "string" || typeof r.binding !== "string" ||
    typeof r.requested_at !== "string" || typeof r.expires_at !== "string"
  ) return null;
  const client = (typeof r.client === "object" && r.client !== null)
    ? r.client as Record<string, unknown> : {};
  return {
    id: r.id,
    tool: r.tool,
    tier: r.tier,
    session_id: r.session_id,
    client: {
      name: typeof client.name === "string" ? client.name : "unknown",
      version: typeof client.version === "string" ? client.version : "",
    },
    job_dir: typeof r.job_dir === "string" ? r.job_dir : null,
    argument_keys: Array.isArray(r.argument_keys)
      ? r.argument_keys.filter((k): k is string => typeof k === "string").slice(0, 12)
      : [],
    argument_values: Array.isArray(r.argument_values)
      ? r.argument_values
          .filter((a): a is Record<string, unknown> =>
            typeof a === "object" && a !== null &&
            typeof (a as Record<string, unknown>).key === "string" &&
            typeof (a as Record<string, unknown>).value === "string")
          .slice(0, 8)
          .map((a) => ({
            key: (a.key as string)
              .replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 64),
            value: capOutcomeText(
              (a.value as string).replace(/[\u0000-\u001f\u007f]/g, ""), 96),
          }))
      : [],
    summary: typeof r.summary === "string"
      ? capOutcomeText(r.summary.replace(/[\u0000-\u001f\u007f]/g, ""), 512)
      : null,
    binding: r.binding,
    requested_at: r.requested_at,
    expires_at: r.expires_at,
  };
}

/** Pending confirm-tier approvals for the panel payload.
 * Never-tier / unknown-tool / malformed / expired requests are
 * never offered. Read-only: writes nothing. */
export function listPendingApprovals(nowMs: number = Date.now()): ApprovalRequest[] {
  const dir = approvalsDir();
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out: ApprovalRequest[] = [];
  for (const name of names.sort()) {
    if (!name.endsWith(".request.json")) continue;
    const req = asRequest(readJson(join(dir, name)));
    if (!req) continue;
    if (CONFIRMATION_LADDER[req.tool] !== "confirm" || req.tier !== "confirm") continue;
    if (Date.parse(req.expires_at) <= nowMs) continue;
    if (existsSync(join(dir, `${req.id}.decision.json`))) continue;
    out.push(req);
  }
  return out;
}

/** Record a panel decision. Throws named CamwiseErrors the
 * server renders: approval_not_found, approval_tool_never_allowed,
 * approval_expired, approval_binding_mismatch,
 * approval_already_decided, usage_error. */
export function decideApproval(
  id: string,
  decision: unknown,
  binding: unknown,
  nowMs: number = Date.now(),
): ApprovalDecision {
  if (decision !== "approve" && decision !== "deny") {
    throw new CamwiseError("usage_error", "decision must be approve|deny", 1);
  }
  if (!SAFE_ID.test(id)) {
    throw new CamwiseError("approval_not_found", `no pending approval: ${id}`, 1);
  }
  const dir = approvalsDir();
  const req = asRequest(readJson(join(dir, `${id}.request.json`)));
  if (!req || req.id !== id) {
    throw new CamwiseError("approval_not_found", `no pending approval: ${id}`, 1);
  }
  if (CONFIRMATION_LADDER[req.tool] !== "confirm" || req.tier !== "confirm") {
    throw new CamwiseError(
      "approval_tool_never_allowed",
      `${req.tool} is never-tier on the confirmation ladder — it is not offered for approval and will not run`,
      1,
    );
  }
  if (Date.parse(req.expires_at) <= nowMs) {
    throw new CamwiseError(
      "approval_expired",
      `approval ${id} for ${req.tool} expired at ${req.expires_at} — the call was refused by timeout`,
      1,
    );
  }
  if (typeof binding !== "string" || binding !== req.binding) {
    throw new CamwiseError(
      "approval_binding_mismatch",
      `approval binding does not match the pending ${req.tool} request — a decision for a different action/session does not approve this one`,
      1,
    );
  }
  const decisionPath = join(dir, `${id}.decision.json`);
  if (existsSync(decisionPath)) {
    throw new CamwiseError(
      "approval_already_decided",
      `approval ${id} for ${req.tool} was already decided`,
      1,
    );
  }
  const record: ApprovalDecision = {
    id,
    decision,
    binding: req.binding,
    tool: req.tool,
    session_id: req.session_id,
    decided_at: new Date(nowMs).toISOString(),
    decided_by: "panel",
  };
  writeJsonAtomic(decisionPath, record);
  return record;
}

export interface ApprovalOutcome {
  requestId: string;
  decision: "approved" | "denied";
}

/** The finished confirm-tier call, for the panel outcome
 * banner (v429paneloutcome, R1 major 2): approve -> done,
 * deny -> nothing written, approved-but-failed -> the named
 * error, all visible where Brandon clicked. The MCP process
 * writes <id>.outcome.json under agent-approvals/ when the
 * call finishes (request/decision files are cleaned up; the
 * outcome persists); the web server ships the latest few in
 * GET /api/agent/activity and the panel shows the newest
 * until dismissed or replaced. This is the only outcome
 * surface for design/page tools, which write no activity
 * log. Human fields only: job name + argument values, never
 * a session UUID or full path in the primary view. */
export interface ApprovalOutcomeRecord {
  id: string;
  tool: string;
  decision: "approved" | "denied" | "timeout" | "forged";
  outcome: "ok" | "refused" | "error";
  error: string | null;
  message: string | null;
  job_dir: string | null;
  job_name: string | null;
  /** True when job_dir holds a written job (job.json) the
   * banner may open. A denied/failed plan to a fresh out
   * names the out job (job_name) but is not openable — no
   * Open-job button for an unwritten job
   * (v429panelreflect, R2 shot 07). */
  job_openable: boolean;
  client: { name: string; version: string };
  argument_values: ApprovalArgumentValue[];
  summary: string | null;
  finished_at: string;
}

const OUTCOME_KEEP = 20;

/** Cap a banner string; truncation is visible, never a
 * hard cut mid-word (v429panelreflect, R2 shot 11:
 * "...see job.json \"validatio"). */
function capOutcomeText(clean: string, cap: number): string {
  return clean.length <= cap ? clean : `${clean.slice(0, cap - 1)}…`;
}

function cleanOutcomeString(value: unknown, cap: number): string | null {
  if (typeof value !== "string") return null;
  const clean = capOutcomeText(
    value.replace(/[\u0000-\u001f\u007f]/g, ""), cap);
  return clean === "" ? null : clean;
}

/** A job dir the banner may open: a written job.json is
 * there. Checked at record/read time so a denied fresh
 * out (never written) and a since-undone plan both read
 * not-openable. */
function jobOpenable(jobDir: string | null): boolean {
  return jobDir !== null && existsSync(join(jobDir, "job.json"));
}

function asOutcomeRecord(value: unknown): ApprovalOutcomeRecord | null {
  if (typeof value !== "object" || value === null) return null;
  const r = value as Record<string, unknown>;
  if (
    typeof r.id !== "string" || !SAFE_ID.test(r.id) ||
    typeof r.tool !== "string" ||
    CONFIRMATION_LADDER[r.tool] !== "confirm" ||
    (r.decision !== "approved" && r.decision !== "denied" &&
      r.decision !== "timeout" && r.decision !== "forged") ||
    (r.outcome !== "ok" && r.outcome !== "refused" &&
      r.outcome !== "error") ||
    typeof r.finished_at !== "string" ||
    Number.isNaN(Date.parse(r.finished_at))
  ) return null;
  const client = (typeof r.client === "object" && r.client !== null)
    ? r.client as Record<string, unknown> : {};
  const jobDir = cleanOutcomeString(r.job_dir, 512);
  return {
    id: r.id,
    tool: r.tool.slice(0, 128),
    decision: r.decision,
    outcome: r.outcome,
    error: cleanOutcomeString(r.error, 128),
    message: cleanOutcomeString(r.message, 512),
    job_dir: jobDir,
    job_name: cleanOutcomeString(r.job_name, 256) ??
      (jobDir
        ? jobDir.split(/[\\/]/).filter(Boolean).pop() ?? null
        : null),
    // Derived at read time, not trusted from the record:
    // a job undone/removed since the outcome is no longer
    // openable, and older records carry no field.
    job_openable: jobOpenable(jobDir),
    client: {
      name: cleanOutcomeString(client.name, 128) ?? "unknown",
      version: cleanOutcomeString(client.version, 64) ?? "",
    },
    argument_values: Array.isArray(r.argument_values)
      ? r.argument_values
          .filter((a): a is Record<string, unknown> =>
            typeof a === "object" && a !== null &&
            typeof (a as Record<string, unknown>).key === "string" &&
            typeof (a as Record<string, unknown>).value === "string")
          .slice(0, 8)
          .map((a) => ({
            key: (a.key as string)
              .replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 64),
            value: capOutcomeText(
              (a.value as string).replace(/[\u0000-\u001f\u007f]/g, ""), 96),
          }))
      : [],
    summary: cleanOutcomeString(r.summary, 512),
    finished_at: r.finished_at,
  };
}

/** Latest finished confirm-tier outcomes, newest first.
 * Never-tier / malformed records are never offered.
 * Read-only: writes nothing. */
export function listApprovalOutcomes(
  limit: number = 5,
): ApprovalOutcomeRecord[] {
  const dir = approvalsDir();
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out: ApprovalOutcomeRecord[] = [];
  for (const name of names) {
    if (!name.endsWith(".outcome.json")) continue;
    const record = asOutcomeRecord(readJson(join(dir, name)));
    if (record) out.push(record);
  }
  out.sort((a, b) => b.finished_at.localeCompare(a.finished_at));
  return out.slice(0, Math.max(0, limit));
}

/** MCP side: record how a confirm-tier call finished so the
 * panel can show the outcome. Prunes to the newest
 * OUTCOME_KEEP records. Throws on I/O failure — the caller
 * names it on stderr and never rewrites the call's outcome. */
export function recordApprovalOutcome(input: {
  id: string;
  tool: string;
  decision: ApprovalOutcomeRecord["decision"];
  outcome: ApprovalOutcomeRecord["outcome"];
  error: string | null;
  message?: string | null;
  jobDir: string | null;
  client: { name: string; version: string };
  arguments: Record<string, unknown>;
  summary?: string | null;
  /** Card argument values overriding the humanized raw
   * arguments (design edit change, v429designresolve). */
  argumentValues?: ApprovalArgumentValue[];
  nowMs?: number;
}): ApprovalOutcomeRecord {
  const record: ApprovalOutcomeRecord = {
    id: input.id,
    tool: input.tool,
    decision: input.decision,
    outcome: input.outcome,
    error: input.error,
    message: input.message
      ? capOutcomeText(input.message.replace(/[\u0000-\u001f\u007f]/g, ""), 512)
      : null,
    job_dir: input.jobDir,
    job_name: input.jobDir
      ? input.jobDir.split(/[\\/]/).filter(Boolean).pop() ?? null
      : null,
    job_openable: jobOpenable(input.jobDir),
    client: input.client,
    argument_values: input.argumentValues ??
      humanArgumentValues(input.arguments),
    summary: input.summary
      ? capOutcomeText(input.summary.replace(/[\u0000-\u001f\u007f]/g, ""), 512)
      : null,
    finished_at: new Date(input.nowMs ?? Date.now()).toISOString(),
  };
  const dir = approvalsDir();
  writeJsonAtomic(join(dir, `${input.id}.outcome.json`), record);
  // Prune old outcomes so the rendezvous dir stays bounded.
  try {
    const stale = listApprovalOutcomes(OUTCOME_KEEP + 100)
      .slice(OUTCOME_KEEP);
    for (const old of stale) {
      rmSync(join(dir, `${old.id}.outcome.json`), { force: true });
    }
  } catch { /* pruning is housekeeping, never the outcome */ }
  return record;
}

/** MCP side: publish the request and block until the panel
 * decides, the timeout refuses, or a forged decision
 * fail-closes. Resolves only on approval; throws
 * confirmation_denied / confirmation_timeout /
 * confirmation_forged. Request+decision files are cleaned up
 * on every outcome. */
export async function requestPanelApproval(input: {
  tool: string;
  sessionId: string;
  client: { name: string; version: string };
  jobDir: string | null;
  arguments: Record<string, unknown>;
  /** Plain-words proposal for the panel card (V5.6 page
   * tools); capped + control-stripped before it lands. */
  summary?: string;
  timeoutMs?: number;
  /** Called with the request id once published, so refusals
   * can record it too. */
  onRequest?: (requestId: string) => void;
}): Promise<ApprovalOutcome> {
  const timeoutMs = input.timeoutMs ?? confirmTimeoutMs();
  const id = crypto.randomUUID();
  const now = Date.now();
  // editDesignProgram card (v429designresolve): the change
  // summary is computed from the program on disk vs the
  // proposal, overriding any caller summary — a char count
  // or program fragment is not approvable information.
  const designEdit = input.tool === "editDesignProgram"
    ? designEditApproval(input.arguments.source, input.arguments.program)
    : null;
  const request: ApprovalRequest = {
    id,
    tool: input.tool,
    tier: "confirm",
    session_id: input.sessionId,
    client: input.client,
    job_dir: input.jobDir,
    argument_keys: Object.keys(input.arguments).slice(0, 12),
    argument_values: designEdit?.argument_values ??
      humanArgumentValues(input.arguments),
    summary: (designEdit?.summary ?? input.summary)
      ? capOutcomeText(
          (designEdit?.summary ?? input.summary)!
            .replace(/[\u0000-\u001f\u007f]/g, ""), 512)
      : null,
    binding: bindingFor({
      id,
      tool: input.tool,
      session_id: input.sessionId,
      job_dir: input.jobDir,
      arguments: input.arguments,
    }),
    requested_at: new Date(now).toISOString(),
    expires_at: new Date(now + timeoutMs).toISOString(),
  };
  const dir = approvalsDir();
  const requestPath = join(dir, `${id}.request.json`);
  const decisionPath = join(dir, `${id}.decision.json`);
  writeJsonAtomic(requestPath, request);
  input.onRequest?.(id);
  const cleanup = () => {
    rmSync(requestPath, { force: true });
    rmSync(decisionPath, { force: true });
  };
  const deadline = now + timeoutMs;
  try {
    for (;;) {
      if (existsSync(decisionPath)) {
        const raw = readJson(decisionPath);
        const d = (typeof raw === "object" && raw !== null)
          ? raw as Record<string, unknown> : null;
        if (
          !d || d.id !== id || d.binding !== request.binding ||
          d.tool !== input.tool || d.session_id !== input.sessionId ||
          (d.decision !== "approve" && d.decision !== "deny")
        ) {
          throw new CamwiseError(
            "confirmation_forged",
            `${input.tool}: approval decision does not match this request (binding/tool/session) — refused fail-closed, nothing was written`,
            1,
          );
        }
        if (d.decision === "deny") {
          throw new CamwiseError(
            "confirmation_denied",
            `${input.tool} was denied in the agent panel — nothing was written`,
            1,
          );
        }
        return { requestId: id, decision: "approved" };
      }
      if (Date.now() >= deadline) {
        throw new CamwiseError(
          "confirmation_timeout",
          `${input.tool}: no panel approval within ${timeoutMs}ms — refused by name, nothing was written. Open the agent panel and re-call.`,
          1,
        );
      }
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
  } finally {
    cleanup();
  }
}

// ---------------------------------------------------------------- undo

export interface UndoManifest {
  id: string;
  tool: string;
  session_id: string;
  client: { name: string; version: string };
  job_dir: string;
  existed: boolean;
  created_at: string;
  pre: Record<string, string>;
  post: Record<string, string> | null;
  undone_at: string | null;
}

/** sha256 per file under root, activity.jsonl at the root
 * excepted (append-only recorder). Missing root = empty. */
export function hashJobTree(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string, rel: string): void => {
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const name of names) {
      const p = join(dir, name);
      const r = rel ? `${rel}/${name}` : name;
      let st;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(p, r);
      else if (!UNDO_EXEMPT.has(r)) out[r] = sha256(readFileSync(p));
    }
  };
  walk(root, "");
  return out;
}

function copyTree(src: string, dst: string, rel = ""): void {
  mkdirSync(dst, { recursive: true });
  for (const name of readdirSync(src).sort()) {
    const p = join(src, name);
    const r = rel ? `${rel}/${name}` : name;
    if (statSync(p).isDirectory()) copyTree(p, join(dst, name), r);
    else if (!UNDO_EXEMPT.has(r)) copyFileSync(p, join(dst, name));
  }
}

function manifestPath(id: string): string {
  return join(undoRootDir(), id, "manifest.json");
}

function asManifest(value: unknown): UndoManifest | null {
  if (typeof value !== "object" || value === null) return null;
  const m = value as Record<string, unknown>;
  if (
    typeof m.id !== "string" || !SAFE_ID.test(m.id) ||
    typeof m.tool !== "string" || typeof m.job_dir !== "string" ||
    typeof m.existed !== "boolean" || typeof m.created_at !== "string" ||
    typeof m.pre !== "object" || m.pre === null
  ) return null;
  const client = (typeof m.client === "object" && m.client !== null)
    ? m.client as Record<string, unknown> : {};
  return {
    id: m.id,
    tool: m.tool,
    session_id: typeof m.session_id === "string" ? m.session_id : "unknown",
    client: {
      name: typeof client.name === "string" ? client.name : "unknown",
      version: typeof client.version === "string" ? client.version : "",
    },
    job_dir: m.job_dir,
    existed: m.existed,
    created_at: m.created_at,
    pre: m.pre as Record<string, string>,
    post: (typeof m.post === "object" && m.post !== null)
      ? m.post as Record<string, string> : null,
    undone_at: typeof m.undone_at === "string" ? m.undone_at : null,
  };
}

/** Snapshot the job dir before an approved confirm action.
 * A fresh plan out dir snapshots as absent. Returns the undo
 * id; finalizeUndo records the post-action manifest. */
export function snapshotForUndo(input: {
  tool: string;
  sessionId: string;
  client: { name: string; version: string };
  jobDir: string;
}): string {
  const id = crypto.randomUUID();
  const existed = existsSync(input.jobDir);
  const manifest: UndoManifest = {
    id,
    tool: input.tool,
    session_id: input.sessionId,
    client: input.client,
    job_dir: input.jobDir,
    existed,
    created_at: new Date().toISOString(),
    pre: existed ? hashJobTree(input.jobDir) : {},
    post: null,
    undone_at: null,
  };
  if (existed) copyTree(input.jobDir, join(undoRootDir(), id, "files"));
  writeJsonAtomic(manifestPath(id), manifest);
  return id;
}

export function finalizeUndo(id: string): void {
  const manifest = asManifest(readJson(manifestPath(id)));
  if (!manifest) return;
  manifest.post = hashJobTree(manifest.job_dir);
  writeJsonAtomic(manifestPath(id), manifest);
}

/** Undoable actions for the panel payload, newest first.
 * Read-only. A call that wrote nothing (failed before any
 * write, or a no-op) is NOT offered: pre == post means there
 * is nothing to undo (v429approvalcards — Dec 29 offered undo
 * for a failed sendDesignToJobPrep that wrote nothing). */
export function listUndoable(): UndoManifest[] {
  let names: string[];
  try {
    names = readdirSync(undoRootDir());
  } catch {
    return [];
  }
  const out: UndoManifest[] = [];
  for (const name of names) {
    const m = asManifest(readJson(manifestPath(name)));
    if (m && m.post !== null && m.undone_at === null &&
        diffFiles(m.pre, m.post).length > 0) out.push(m);
  }
  return out.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
}

function diffFiles(
  a: Record<string, string>, b: Record<string, string>,
): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].filter((k) => a[k] !== b[k]).sort();
}

/** Restore the pre-action job dir byte-equal (activity.jsonl
 * excepted). Throws undo_not_found / undo_already_undone /
 * undo_intervening_edit by name; on intervening edit nothing
 * is touched. */
export function performUndo(id: string): UndoManifest {
  if (!SAFE_ID.test(id)) {
    throw new CamwiseError("undo_not_found", `no undo record: ${id}`, 1);
  }
  const manifest = asManifest(readJson(manifestPath(id)));
  if (!manifest || manifest.id !== id || manifest.post === null) {
    throw new CamwiseError("undo_not_found", `no undo record: ${id}`, 1);
  }
  if (manifest.undone_at !== null) {
    throw new CamwiseError(
      "undo_already_undone",
      `${manifest.tool} on ${manifest.job_dir} was already undone at ${manifest.undone_at}`,
      1,
    );
  }
  const current = hashJobTree(manifest.job_dir);
  const changed = diffFiles(current, manifest.post);
  if (changed.length > 0) {
    throw new CamwiseError(
      "undo_intervening_edit",
      `undo of ${manifest.tool} refused: ${changed.length} file(s) changed since the action (${changed.slice(0, 12).join(", ")}) — manual edits are never clobbered`,
      1,
    );
  }
  if (!manifest.existed) {
    rmSync(manifest.job_dir, { recursive: true, force: true });
  } else {
    // Clear current contents except the flight recorder,
    // discussion threads, and highlights; restore the snapshot.
    for (const name of readdirSync(manifest.job_dir)) {
      if (UNDO_EXEMPT.has(name)) continue;
      rmSync(join(manifest.job_dir, name), { recursive: true, force: true });
    }
    copyTree(join(undoRootDir(), id, "files"), manifest.job_dir);
  }
  manifest.undone_at = new Date().toISOString();
  writeJsonAtomic(manifestPath(id), manifest);
  return manifest;
}
