// app/mcp.ts — the MCP head over the library (V5.1 transport
// spike v428mcphello; V5.7 library tools v428libtools;
// V5.10 sessions/auth/localhost v428mcpsessions; V5.11a
// activity log in the job dir v428activitylog; V5.11b
// confirmation ladder UI+enforcement, undo v428confirmundo;
// V5.6 page navigation/automation tools v428pagetools).
//
// Agentic-first core: Brandon's agent connects to CAMwise as an
// MCP client and drives the library directly — no manual
// operation-tree baggage, no panel UI (V5.3 later). V5 builds
// the server/tools, not the brain. The spike proved the
// transport with one hello-world tool, readJob; V5.7 serves
// the generated stage registry (lib/app/libtools.ts:
// classify/plan/toolpaths/verify + inspect/geometry/guides/
// gcode/rerun) over the same transports, confirmation ladder
// server-enforced, results byte-equal the CLI --json
// envelope. readJob keeps its summary body below.
//
// Transport decision (measured, docs-v4/spike-mcp/SPIKE.md):
// hand-rolled MCP JSON-RPC, zero new dependencies. The surface
// a tool server needs is small and stable —
// initialize / notifications/initialized / ping / tools/list /
// tools/call — over two transports:
//   - stdio: newline-delimited JSON-RPC (the local-agent
//     default; stdout is protocol-only, logs go to stderr);
//   - streamable HTTP: POST /mcp on loopback only, JSON
//     responses, GET 405 (no server-initiated SSE stream),
//     DELETE terminates a session, Origin + Host checked
//     against DNS rebinding.
//
// Activity log (V5.11a): every tools/call under a valid
// session — auto and confirm tiers, refusals included — is
// appended in recorded order to the job dir's activity.jsonl
// (lib/app/activity_log.ts: session identity, tool, tier,
// outcome/named error, timestamp, arguments), so what the
// agent did survives a server restart and can be audited or
// replayed. Session refusals (no/forged session) run no tool
// and write no log; a call naming no existing job dir logs
// nowhere — the recorder never creates directories and never
// writes job state. A recorder I/O failure is reported on
// stderr by name (activity_log_unwritable) and does not
// rewrite the call's outcome after a stage already ran.
//
// Session discipline (V5.10): initialize is a handshake, not a
// greeting — it issues an unguessable session id and records
// identity (clientInfo) + capability (the confirmation-ladder
// tiers the session may call, derived from the generated
// registry). Every later request must present that session:
// Mcp-Session-Id header on HTTP (the streamable-HTTP rule),
// params._meta.sessionId on either transport; on stdio the
// connection itself is bound to its session, so presenting
// none is presenting the connection's session, while a forged
// id is still refused. No session (call before initialize,
// HTTP call with no id) is refused mcp_session_required; a
// forged/unknown/expired/terminated id mcp_session_unknown —
// by name, before any tool runs. Sessions expire after an
// idle TTL and DELETE terminates one immediately. The session
// is identity + capability, not consent: confirm-tier tools
// require confirm:true inside a valid session AND a human
// panel approval (V5.11b, lib/app/confirm_undo.ts) — the call
// blocks until approve/deny/timeout, the approval and an undo
// snapshot id are recorded in the activity entry, and panel
// undo restores the job dir byte-equal (activity.jsonl
// excepted). The human approves outcomes, not click-driven
// setup. Binding
// is localhost-only, enforced at startup: a non-loopback host
// is refused mcp_bind_forbidden before anything listens.
// The official SDK would add a dependency tree to serve the
// same five methods; if V5.7's tool registry needs sampling /
// elicitation / resumable SSE, that is the point to re-decide
// with this spike's measurements as the baseline.
//
// No-runtime fallback, named: when no MCP server is reachable
// the client reports `mcp_server_unavailable` and falls back
// to the direct library path — readJobSummary() below, the
// same function the tool calls — so transport failure never
// blocks the agent from job state. The probe client
// (scripts/mcp-client-probe.ts) demonstrates both.

import { CamwiseError, jobDirFromPath, readJob, type Job } from "../model/index.ts";
import {
  activitySummary,
  appendActivityEntry,
  resolveActivityJobDir,
  type ActivitySummary,
  type ActivityTier,
} from "./activity_log.ts";
import {
  callStageTool, mcpToolDescriptors, stageTool, validateStageArgs,
} from "./libtools.ts";
import {
  finalizeUndo, requestPanelApproval, snapshotForUndo,
} from "./confirm_undo.ts";
import {
  callPageTool, pageApprovalSummary, pageTool,
  pageToolDescriptors, validatePageArgs,
} from "./page_tools.ts";
import {
  callHighlightTool, highlightTool, highlightToolDescriptors,
} from "./highlight_tool.ts";
import {
  callCollabTool, collabTool, collabToolDescriptors,
  validateCollabArgs,
} from "./collab_tools.ts";
import {
  designHandoffStatus, type DesignHandoffRecord,
  type DesignHandoffStatusName,
} from "./design_handoff.ts";

/** Protocol revisions this server speaks, newest first.
 * Negotiation: echo the client's version when supported,
 * else answer with the newest and let the client decide. */
export const MCP_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
export const MCP_SERVER_INFO = { name: "camwise-mcp", version: "0.1.0" } as const;

/** Structured job state: the summary an agent needs to decide
 * its next call, not a job.json dump (96 KB–9 MB on the bench
 * jobs). Derived only from the library Job value; fields a
 * stage has not written yet read as null/false, never
 * invented. */
export interface ReadJobSummary {
  job_id: string;
  job_dir: string;
  job_version: number;
  cli_version: string;
  created_at: string;
  source_step: string;
  units: string;
  z_zero: string;
  material: Job["material"];
  suggested_material: Job["suggested_material"];
  parts: {
    name: string;
    label: string;
    footprint_mm: [number, number];
    height_mm: number;
    holes: number;
    pocket_count: number;
    x_mm: number | null;
    y_mm: number | null;
  }[];
  layers: { count: number; by_operation: Record<string, number>; names: string[] };
  layout: { placements: number; sheets: number };
  tool_plan: { chosen: string; error: string | null; plans: number };
  stages: {
    layout: boolean;
    spacing: boolean;
    toolpaths: boolean;
    workholding: boolean;
    gcode: boolean;
    sim: boolean;
    validation: boolean;
  };
  gcode: { count: number; files: string[]; all_verified: boolean };
  flags: string[];
  cut_order: string[];
  outputs: number;
  /** MCP activity summary/pointer (V5.11a). Present only when
   * the job dir carries an activity.jsonl; absent entirely
   * for a job no agent session has touched, so byte-equal
   * pins for untouched jobs do not move. */
  activity?: ActivitySummary;
  /** Design handoff provenance + revision state (V5.9).
   * Present only on a job sent from a verified design, so
   * byte-equal pins for directly planned jobs do not move.
   * design_handoff_status is current /
   * design_newer_revision_available / design_source_missing
   * / design_handoff_corrupt — a design edit after handoff
   * surfaces here, never as a silent job change. */
  design_handoff?: DesignHandoffRecord;
  design_handoff_status?: DesignHandoffStatusName;
}

export function summarizeJob(
  job: Job,
  jobDir: string,
  activity: ActivitySummary | null = null,
  handoff: {
    record: DesignHandoffRecord;
    status: DesignHandoffStatusName;
  } | null = null,
): ReadJobSummary {
  const byOperation: Record<string, number> = {};
  for (const layer of job.layers ?? []) {
    byOperation[layer.operation] = (byOperation[layer.operation] ?? 0) + 1;
  }
  const gcode = job.gcode ?? [];
  return {
    job_id: job.job_id,
    job_dir: jobDir,
    job_version: job.job_version,
    cli_version: job.cli_version,
    created_at: job.created_at,
    source_step: job.source_step,
    units: job.units,
    z_zero: job.z_zero,
    material: job.material ?? null,
    suggested_material: job.suggested_material ?? null,
    parts: (job.parts ?? []).map((part) => ({
      name: part.name,
      label: part.label,
      footprint_mm: part.footprint_mm,
      height_mm: part.height_mm,
      holes: part.holes?.length ?? 0,
      pocket_count: part.pocket_count,
      x_mm: part.x_mm,
      y_mm: part.y_mm,
    })),
    layers: {
      count: job.layers?.length ?? 0,
      by_operation: byOperation,
      names: (job.layers ?? []).map((layer) => layer.layer),
    },
    layout: { placements: job.layout?.length ?? 0, sheets: job.sheets?.length ?? 0 },
    tool_plan: {
      chosen: job.tool_plan?.chosen ?? "",
      error: job.tool_plan?.error ?? null,
      plans: job.tool_plan?.plans?.length ?? 0,
    },
    stages: {
      layout: (job.layout?.length ?? 0) > 0,
      spacing: job.spacing != null,
      toolpaths: job.toolpaths != null,
      workholding: job.workholding != null,
      gcode: gcode.length > 0,
      sim: job.sim != null,
      validation: job.validation != null,
    },
    gcode: {
      count: gcode.length,
      files: gcode.map((stamp) => stamp.file),
      all_verified: gcode.length > 0 && gcode.every((stamp) => stamp.verified),
    },
    flags: job.flags ?? [],
    cut_order: job.cut_order ?? [],
    outputs: job.outputs?.length ?? 0,
    ...(activity ? { activity } : {}),
    ...(handoff
      ? {
          design_handoff: handoff.record,
          design_handoff_status: handoff.status,
        }
      : {}),
  };
}

/** The readJob tool body — and the direct-library fallback.
 * Throws the model's named errors (job_not_found /
 * job_invalid); the transports render them, never swallow. */
export function readJobSummary(jobDirPath: string): ReadJobSummary {
  const dir = jobDirFromPath(jobDirPath);
  const job = readJob(dir);
  // Handoff state only when the job carries provenance; a
  // corrupt record surfaces by name, never invented.
  let handoff: {
    record: DesignHandoffRecord;
    status: DesignHandoffStatusName;
  } | null = null;
  if (job.design_handoff !== undefined && job.design_handoff !== null) {
    const status = designHandoffStatus(dir.root);
    if (status.design_handoff) {
      handoff = { record: status.design_handoff, status: status.status };
    } else {
      handoff = {
        record: job.design_handoff,
        status: "design_handoff_corrupt",
      };
    }
  }
  return summarizeJob(job, dir.root, activitySummary(dir.root), handoff);
}

/** tools/list: library stage tools (V5.7), page tools
 * (V5.6, lib/app/page_tools.ts), then the highlight tool
 * (v428highlightmcp, lib/app/highlight_tool.ts), each
 * generated from its registry; never-tier is never listed. */
export const MCP_TOOLS = [
  ...mcpToolDescriptors(), ...pageToolDescriptors(),
  ...highlightToolDescriptors(), ...collabToolDescriptors(),
];

type JsonRpcId = string | number | null;

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

function result(id: JsonRpcId, value: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, result: value };
}

function rpcError(id: JsonRpcId, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

/** A tool-level failure is a result with isError, carrying the
 * named CamwiseError — the agent can act on the name; a
 * protocol failure is a JSON-RPC error. The two never blur. */
function toolError(id: JsonRpcId, errorName: string, message: string): JsonRpcResponse {
  const payload = { ok: false, error: errorName, message };
  return result(id, {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
    isError: true,
  });
}

/** One tool call's outcome, for the activity recorder: the
 * response plus what the log entry records (tool, tier,
 * named error or null, arguments, and the job dir a plan
 * result names). */
interface ToolCallOutcome {
  response: JsonRpcResponse;
  tool: string;
  tier: ActivityTier;
  error: string | null;
  args: Record<string, unknown>;
  resultJobDir: string | null;
  /** Panel approval record (V5.11b) for the activity entry. */
  approval?: {
    request_id: string;
    decision: "approved" | "denied" | "timeout" | "forged";
    decided_by: "panel";
  };
  undoId?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toolResult(id: JsonRpcId, structured: unknown): JsonRpcResponse {
  return result(id, {
    content: [{ type: "text", text: JSON.stringify(structured) }],
    structuredContent: structured,
    isError: false,
  });
}

async function callTool(
  id: JsonRpcId,
  params: Record<string, unknown>,
  session: {
    id: string; client: { name: string; version: string };
    openJobDir: string | null;
  },
): Promise<ToolCallOutcome> {
  const name = params.name;
  const rawArgs = params.arguments ?? {};
  const args =
    typeof rawArgs === "object" && rawArgs !== null && !Array.isArray(rawArgs)
      ? (rawArgs as Record<string, unknown>)
      : {};
  const stage = typeof name === "string" ? stageTool(name) : undefined;
  const page = typeof name === "string" ? pageTool(name) : undefined;
  const highlight = typeof name === "string" ? highlightTool(name) : undefined;
  const collab = typeof name === "string" ? collabTool(name) : undefined;
  const tool = stage ?? page ?? highlight ?? collab;
  if (tool === undefined) {
    return {
      response: rpcError(id, -32602, `unknown tool: ${JSON.stringify(name ?? null)}`),
      tool: typeof name === "string" ? name.slice(0, 128) : "<invalid>",
      tier: null,
      error: "unknown_tool",
      args,
      resultJobDir: null,
    };
  }
  const base = { tool: tool.name, tier: tool.tier as ActivityTier, args, resultJobDir: null };
  if (typeof rawArgs !== "object" || rawArgs === null || Array.isArray(rawArgs)) {
    return {
      ...base,
      response: toolError(id, "usage_error", `${tool.name} requires arguments to be an object`),
      error: "usage_error",
    };
  }
  // Confirmation gate (V5.11b): confirm-tier with confirm:true
  // blocks for panel approval, then snapshots the job dir for
  // undo before the handler runs. Malformed args and a missing
  // confirm flag refuse before any human is prompted.
  let approval: ToolCallOutcome["approval"];
  let undoId: string | undefined;
  try {
    if (tool.tier === "confirm" && args["confirm"] === true) {
      // Validation before any human is prompted: unknown
      // tab/control/action and hostile page values refuse by
      // name here, never reaching the approval card or page.
      const normalizedPageArgs = page ? validatePageArgs(page, args) : null;
      if (stage) validateStageArgs(stage, args);
      if (collab) validateCollabArgs(collab, args);
      const targetJobDir =
        typeof args.jobDir === "string" ? args.jobDir
        : collab && session.openJobDir !== null ? session.openJobDir
        : (tool.name === "plan" || tool.name === "sendDesignToJobPrep") &&
            typeof args.out === "string" ? args.out
        : null;
      let requestId = "";
      try {
        const outcome = await requestPanelApproval({
          onRequest: (rid) => { requestId = rid; },
          tool: tool.name,
          sessionId: session.id,
          client: session.client,
          jobDir: targetJobDir,
          arguments: args,
          // Page proposals name the exact outcome on the card
          // (V5.6): the field+value, or the action plus the
          // field values currently on the page.
          ...(normalizedPageArgs
            ? { summary: pageApprovalSummary(tool.name, normalizedPageArgs) }
            : tool.name === "editDesignProgram"
              ? {
                  summary:
                    `edit design program ${String(args.source)} ` +
                    `(${typeof args.program === "string" ? args.program.length : 0} chars) — ` +
                    "commits only if brep-valid + cuttable; last-good preserved on refusal",
                }
              : tool.name === "sendDesignToJobPrep"
                ? {
                    summary:
                      `send design ${String(args.source)} to Job Prep` +
                      `${typeof args.out === "string" ? ` job ${args.out}` : ""} — ` +
                      "exports the verified STEP, plans the job from it, " +
                      "records program revision + STEP hash provenance; " +
                      "corrupt/unverified refused, no partial job",
                  }
                : {}),
        });
        approval = {
          request_id: outcome.requestId,
          decision: "approved",
          decided_by: "panel",
        };
      } catch (e) {
        if (e instanceof CamwiseError) {
          approval = {
            request_id: requestId,
            decision:
              e.errorName === "confirmation_denied" ? "denied"
              : e.errorName === "confirmation_timeout" ? "timeout"
              : "forged",
            decided_by: "panel",
          };
          return {
            ...base, response: toolError(id, e.errorName, e.message),
            error: e.errorName, approval,
          };
        }
        throw e;
      }
      if (targetJobDir !== null) {
        undoId = snapshotForUndo({
          tool: tool.name,
          sessionId: session.id,
          client: session.client,
          jobDir: targetJobDir,
        });
      }
    }
    // readJob's body is the summary below (the direct-library
    // fallback); every other stage runs through the registry
    // (ladder + schema validation + CLI-envelope result).
    let structured: unknown;
    if (tool.name === "readJob") {
      const jobDir = args.jobDir;
      if (typeof jobDir !== "string" || jobDir.length === 0) {
        return {
          ...base,
          response: toolError(id, "usage_error", "readJob requires arguments.jobDir (string path to a job dir)"),
          error: "usage_error",
        };
      }
      for (const key of Object.keys(args)) {
        if (key !== "jobDir") {
          return {
            ...base,
            response: toolError(id, "usage_error", `readJob: unknown argument: ${key}`),
            error: "usage_error",
          };
        }
      }
      structured = readJobSummary(jobDir);
    } else if (collab) {
      // Collaboration tools (v429mcptools): anchors/threads/
      // openJob/simVerify wrapping the existing stores and
      // the CLI sim stage; openJob binds session.openJobDir.
      structured = await callCollabTool(tool.name, args, session);
    } else if (highlight) {
      // Highlight tool (v428highlightmcp): auto-tier pointing
      // over the V5.5 store; writes highlights.json only, no
      // undo snapshot (undo preserves highlights by design).
      structured = await callHighlightTool(tool.name, args);
    } else if (page) {
      // Page tools (V5.6): bound command rendezvous with the
      // page; confirm-tier already approved above. No job-dir
      // undo snapshot — a page proposal writes no job dir
      // itself (a triggered plan creates its job through the
      // web server, like a manual Run).
      structured = await callPageTool(tool.name, args, {
        sessionId: session.id,
        client: session.client,
      });
    } else {
      structured = await callStageTool(tool.name, args);
    }
    const job = (structured as { job?: { job_dir?: unknown } } | null)?.job;
    const structuredJobDir =
      (structured as { job_dir?: unknown } | null)?.job_dir;
    if (undoId) finalizeUndo(undoId);
    // A structured ok:false (simVerify failing verdict) is a
    // tool error carrying the named verdicts, not a success.
    const structuredError =
      isRecord(structured) && structured.ok === false
        && typeof structured.error === "string"
        ? structured.error : null;
    return {
      ...base,
      response: structuredError === null
        ? toolResult(id, structured)
        : result(id, {
            content: [{ type: "text", text: JSON.stringify(structured) }],
            structuredContent: structured,
            isError: true,
          }),
      error: structuredError,
      resultJobDir:
        typeof job?.job_dir === "string" ? job.job_dir
        : typeof structuredJobDir === "string" ? structuredJobDir
        : null,
      ...(approval ? { approval } : {}),
      ...(undoId ? { undoId } : {}),
    };
  } catch (e) {
    // A failed approved action still finalizes its snapshot:
    // partial writes are undoable too.
    if (undoId) finalizeUndo(undoId);
    const extra = {
      ...(approval ? { approval } : {}),
      ...(undoId ? { undoId } : {}),
    };
    if (e instanceof CamwiseError) {
      return { ...base, ...extra, response: toolError(id, e.errorName, e.message), error: e.errorName };
    }
    const message = e instanceof Error ? e.message : String(e);
    return { ...base, ...extra, response: toolError(id, "internal_error", message), error: "internal_error" };
  }
}

/** Idle lifetime of a session; a request presenting an
 * expired id is refused mcp_session_unknown, same as forged. */
export const MCP_SESSION_TTL_MS = 30 * 60_000;

/** What initialize issues: identity (who the client says it
 * is) + capability (the ladder tiers this session may call,
 * derived from the generated registry — never-tier is not a
 * capability any session gets). */
export interface McpSessionInfo {
  id: string;
  client: { name: string; version: string };
  protocolVersion: string;
  capabilities: { tools: { tiers: string[]; confirmationLadder: true } };
  createdAt: string;
  lastSeenAt: string;
}

interface McpSession extends McpSessionInfo {
  lastSeenMs: number;
  initializedNotification: boolean;
  /** Job bound by openJob (v429mcptools): the session
   * default for job-scoped collaboration tools. */
  openJobDir: string | null;
}

export interface McpHandleOutcome {
  /** Null for notifications (no response owed). */
  response: JsonRpcResponse | null;
  /** Set on initialize: the issued session id (the HTTP
   * transport renders it as the Mcp-Session-Id header). */
  sessionId?: string;
  /** HTTP status for a refusal (400 missing / 404 unknown
   * session, per streamable HTTP); 200 otherwise. */
  httpStatus?: number;
}

function sessionRefusal(
  id: JsonRpcId,
  errorName: "mcp_session_required" | "mcp_session_unknown" | "mcp_session_already_initialized",
  message: string,
): McpHandleOutcome {
  const code =
    errorName === "mcp_session_required" ? -32001 : errorName === "mcp_session_unknown" ? -32002 : -32003;
  return {
    response: { jsonrpc: "2.0", id, error: { code, message, data: { error: errorName } } },
    httpStatus: errorName === "mcp_session_unknown" ? 404 : 400,
  };
}

function sessionInfo(session: McpSession): McpSessionInfo {
  const {
    lastSeenMs: _lastSeenMs, initializedNotification: _initialized,
    openJobDir: _openJobDir, ...info
  } = session;
  return info;
}

/** The session-aware MCP dispatcher. One core per server:
 * HTTP cores hold many sessions (presented by header/_meta);
 * a connection-bound core (stdio) binds its one session to
 * the connection, so a request presenting no id presents the
 * connection's session — but a forged id is refused anywhere,
 * and a call before initialize has no session to present. */
export class McpServerCore {
  private sessions = new Map<string, McpSession>();
  private connectionSessionId: string | null = null;

  constructor(
    private options: {
      connectionBound?: boolean;
      sessionTtlMs?: number;
      now?: () => number;
    } = {},
  ) {}

  get sessionCount(): number {
    this.prune();
    return this.sessions.size;
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  private prune(): void {
    const ttl = this.options.sessionTtlMs ?? MCP_SESSION_TTL_MS;
    const cutoff = this.now() - ttl;
    for (const [id, session] of this.sessions) {
      if (session.lastSeenMs <= cutoff) this.sessions.delete(id);
    }
    if (this.connectionSessionId && !this.sessions.has(this.connectionSessionId)) {
      this.connectionSessionId = null;
    }
  }

  /** Terminate a session (HTTP DELETE). False when the id is
   * unknown/expired — the caller renders the named refusal. */
  terminate(sessionId: string): boolean {
    this.prune();
    const existed = this.sessions.delete(sessionId);
    if (this.connectionSessionId === sessionId) this.connectionSessionId = null;
    return existed;
  }

  private presentedId(
    params: Record<string, unknown>,
    headerSessionId: string | null | undefined,
  ): { presented: string | null; mismatch: boolean } {
    const meta = params._meta as Record<string, unknown> | undefined;
    const metaId = typeof meta?.sessionId === "string" ? meta.sessionId : null;
    const headerId = headerSessionId ?? null;
    return {
      presented: headerId ?? metaId,
      mismatch: headerId !== null && metaId !== null && headerId !== metaId,
    };
  }

  /** Resolve the session a non-initialize request runs under,
   * or the named refusal. Touches lastSeen on success. */
  private resolveSession(
    id: JsonRpcId,
    params: Record<string, unknown>,
    headerSessionId: string | null | undefined,
  ): { session: McpSession } | { refusal: McpHandleOutcome } {
    this.prune();
    const { presented, mismatch } = this.presentedId(params, headerSessionId);
    if (mismatch) {
      return {
        refusal: sessionRefusal(
          id,
          "mcp_session_unknown",
          "Mcp-Session-Id header and params._meta.sessionId disagree — present the one session id initialize issued",
        ),
      };
    }
    const sessionId = presented ?? this.connectionSessionId;
    if (sessionId === null) {
      return {
        refusal: sessionRefusal(
          id,
          "mcp_session_required",
          "no MCP session: call initialize first and present the issued session id (Mcp-Session-Id header / params._meta.sessionId) on every later request",
        ),
      };
    }
    const session = this.sessions.get(sessionId);
    if (!session) {
      return {
        refusal: sessionRefusal(
          id,
          "mcp_session_unknown",
          "unknown MCP session id (forged, expired, or terminated) — call initialize to start a new session",
        ),
      };
    }
    session.lastSeenMs = this.now();
    session.lastSeenAt = new Date(session.lastSeenMs).toISOString();
    return { session };
  }

  private initialize(
    id: JsonRpcId,
    params: Record<string, unknown>,
    headerSessionId: string | null | undefined,
  ): McpHandleOutcome {
    this.prune();
    const { presented } = this.presentedId(params, headerSessionId);
    if (presented !== null) {
      return this.sessions.has(presented)
        ? sessionRefusal(
            id,
            "mcp_session_already_initialized",
            "this session is already initialized — initialize once per session, then present the issued session id",
          )
        : sessionRefusal(
            id,
            "mcp_session_unknown",
            "initialize presented an unknown session id — initialize without one to start a new session",
          );
    }
    if (this.options.connectionBound && this.connectionSessionId !== null) {
      return sessionRefusal(
        id,
        "mcp_session_already_initialized",
        "this connection already has an initialized session — initialize once per connection",
      );
    }
    const wanted = params.protocolVersion;
    const protocolVersion =
      typeof wanted === "string" && (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(wanted)
        ? wanted
        : MCP_PROTOCOL_VERSIONS[0];
    const clientInfo = (params.clientInfo ?? {}) as Record<string, unknown>;
    const nowMs = this.now();
    const session: McpSession = {
      id: crypto.randomUUID(),
      client: {
        name: typeof clientInfo.name === "string" ? clientInfo.name : "unknown",
        version: typeof clientInfo.version === "string" ? clientInfo.version : "",
      },
      protocolVersion,
      capabilities: {
        tools: {
          tiers: [...new Set(MCP_TOOLS.map((tool) => tool.confirmationTier as string))],
          confirmationLadder: true,
        },
      },
      createdAt: new Date(nowMs).toISOString(),
      lastSeenAt: new Date(nowMs).toISOString(),
      lastSeenMs: nowMs,
      initializedNotification: false,
      openJobDir: null,
    };
    this.sessions.set(session.id, session);
    if (this.options.connectionBound) this.connectionSessionId = session.id;
    return {
      sessionId: session.id,
      response: result(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: MCP_SERVER_INFO,
        sessionId: session.id,
        session: sessionInfo(session),
      }),
    };
  }

  /** Handle one MCP JSON-RPC message under session discipline.
   * `sessionId` is the transport-presented id (HTTP header);
   * params._meta.sessionId is honored on either transport. */
  async handle(
    message: unknown,
    options: { sessionId?: string | null } = {},
  ): Promise<McpHandleOutcome> {
    if (typeof message !== "object" || message === null) {
      return { response: rpcError(null, -32600, "invalid request: not an object") };
    }
    const msg = message as Record<string, unknown>;
    const id = (msg.id ?? null) as JsonRpcId;
    const isNotification = msg.id === undefined;
    const method = msg.method;
    if (typeof method !== "string") {
      return { response: isNotification ? null : rpcError(id, -32600, "invalid request: missing method") };
    }
    const params = (msg.params ?? {}) as Record<string, unknown>;
    if (method === "initialize" && !isNotification) {
      return this.initialize(id, params, options.sessionId);
    }
    if (isNotification) {
      // Notifications owe no response, refused or not; a valid
      // one touches its session, notifications/initialized is
      // recorded as the lifecycle completing.
      const resolved = this.resolveSession(id, params, options.sessionId);
      if ("session" in resolved && method === "notifications/initialized") {
        resolved.session.initializedNotification = true;
      }
      return { response: null };
    }
    const resolved = this.resolveSession(id, params, options.sessionId);
    if ("refusal" in resolved) return resolved.refusal;
    switch (method) {
      case "ping":
        return { response: result(id, {}) };
      case "tools/list":
        return { response: result(id, { tools: MCP_TOOLS }) };
      case "tools/call": {
        const startedMs = performance.now();
        const outcome = await callTool(id, params, resolved.session);
        // Flight recorder (V5.11a): append the call to its
        // job dir's activity log before answering, so the
        // record is durable when the client sees the outcome.
        const jobDir = resolveActivityJobDir(outcome.tool, outcome.args, outcome.resultJobDir);
        if (jobDir !== null) {
          try {
            await appendActivityEntry(jobDir, {
              sessionId: resolved.session.id,
              client: resolved.session.client,
              tool: outcome.tool,
              tier: outcome.tier,
              error: outcome.error,
              durationMs: performance.now() - startedMs,
              arguments: outcome.args,
              ...(outcome.approval ? { approval: outcome.approval } : {}),
              ...(outcome.undoId ? { undoId: outcome.undoId } : {}),
            });
          } catch (e) {
            // The stage already ran (or was refused); a
            // recorder failure must not rewrite that outcome.
            // Named on stderr — stdout is protocol-only.
            console.error(
              `activity_log_unwritable: could not append ${outcome.tool} to ${jobDir}/activity.jsonl: ${
                e instanceof Error ? e.message : String(e)
              }`,
            );
          }
          if (outcome.tool === "readJob" && outcome.error === null) {
            // The summary includes this call's own entry, so
            // the response stays byte-equal the direct-library
            // summary read after the call.
            return { response: toolResult(id, readJobSummary(jobDir)) };
          }
        }
        return { response: outcome.response };
      }
      default:
        return { response: rpcError(id, -32601, `method not found: ${method}`) };
    }
  }

  /** Parse + handle one text frame; a malformed frame is a
   * -32700 parse error and the server stays alive. */
  async handleText(
    text: string,
    options: { sessionId?: string | null } = {},
  ): Promise<McpHandleOutcome> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { response: rpcError(null, -32700, "parse error: frame is not valid JSON") };
    }
    return await this.handle(parsed, options);
  }
}

/** stdio transport: newline-delimited JSON-RPC on stdin/stdout.
 * Stdout is protocol-only. The connection is bound to the
 * session initialize issues. Resolves at stdin EOF (client
 * disconnect is a clean shutdown, not an error). */
export async function serveMcpStdio(
  input: AsyncIterable<Uint8Array> = process.stdin as AsyncIterable<Uint8Array>,
  write: (line: string) => void = (line) => process.stdout.write(line),
  core: McpServerCore = new McpServerCore({ connectionBound: true }),
): Promise<void> {
  const decoder = new TextDecoder();
  let buffer = "";
  // Serialized: a stage call (plan) must finish before the
  // next frame is handled, so responses stay in call order
  // even if a client pipelines.
  let queue: Promise<void> = Promise.resolve();
  const dispatch = (line: string): void => {
    const trimmed = line.trim();
    if (!trimmed) return;
    queue = queue.then(async () => {
      const { response } = await core.handleText(trimmed);
      if (response) write(`${JSON.stringify(response)}\n`);
    });
  };
  for await (const chunk of input) {
    buffer += decoder.decode(chunk, { stream: true });
    let idx: number;
    while ((idx = buffer.indexOf("\n")) >= 0) {
      dispatch(buffer.slice(0, idx));
      buffer = buffer.slice(idx + 1);
    }
  }
  if (buffer.trim()) dispatch(buffer);
  await queue;
}

/** Loopback hosts the HTTP transport may bind / be addressed
 * by: 127.0.0.0/8, ::1, localhost. Everything else — 0.0.0.0,
 * ::, a LAN address, a hostname — is not localhost. */
export function isLoopbackHost(host: string): boolean {
  const normalized = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (normalized === "localhost" || normalized === "::1" || normalized === "0:0:0:0:0:0:0:1") {
    return true;
  }
  const match = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(normalized);
  return match !== null && match.slice(1).every((octet) => Number(octet) <= 255);
}

function isLocalOrigin(origin: string): boolean {
  try {
    return isLoopbackHost(new URL(origin).hostname);
  } catch {
    return false;
  }
}

/** Streamable-HTTP transport over a session core: POST /mcp
 * answers JSON, initialize carries the Mcp-Session-Id header,
 * notifications get 202, DELETE terminates the presented
 * session (204; missing id 400 mcp_session_required, unknown
 * 404 mcp_session_unknown), GET gets 405 (no server-initiated
 * SSE stream). /healthz is the one non-MCP route, for
 * readiness/fallback detection. Localhost only: the caller
 * binds loopback (enforced in startMcpHttpServer) and a
 * non-local Origin or Host is refused (DNS rebinding). */
export function createMcpHttpHandler(
  core: McpServerCore = new McpServerCore(),
): (req: Request) => Promise<Response> {
  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    if (url.pathname === "/healthz") {
      return Response.json({ ok: true, server: MCP_SERVER_INFO, sessions: core.sessionCount });
    }
    if (url.pathname !== "/mcp") {
      return Response.json({ ok: false, error: "not_found" }, { status: 404 });
    }
    const origin = req.headers.get("origin");
    if (origin && !isLocalOrigin(origin)) {
      return Response.json({ ok: false, error: "origin_forbidden" }, { status: 403 });
    }
    if (!isLoopbackHost(url.hostname)) {
      return Response.json(
        { ok: false, error: "origin_forbidden", message: `non-localhost Host refused: ${url.hostname}` },
        { status: 403 },
      );
    }
    const presented = req.headers.get("mcp-session-id");
    if (req.method === "DELETE") {
      if (!presented) {
        return Response.json(
          { ok: false, error: "mcp_session_required", message: "DELETE requires the Mcp-Session-Id header" },
          { status: 400 },
        );
      }
      if (!core.terminate(presented)) {
        return Response.json(
          { ok: false, error: "mcp_session_unknown", message: "unknown MCP session id" },
          { status: 404 },
        );
      }
      return new Response(null, { status: 204 });
    }
    if (req.method !== "POST") {
      return Response.json(
        { jsonrpc: "2.0", id: null, error: { code: -32000, message: "method not allowed: POST or DELETE only" } },
        { status: 405, headers: { allow: "POST, DELETE" } },
      );
    }
    const outcome = await core.handleText(await req.text(), { sessionId: presented });
    if (outcome.response === null) return new Response(null, { status: 202 });
    return Response.json(outcome.response, {
      status: outcome.httpStatus ?? 200,
      headers: outcome.sessionId ? { "mcp-session-id": outcome.sessionId } : {},
    });
  };
}

export interface McpHttpServer {
  port: number;
  host: string;
  url: string;
  stop: () => void;
}

/** Bind the HTTP transport, loopback only. Port 0 = ephemeral
 * (tests, probes). A non-loopback host is refused by name
 * (mcp_bind_forbidden) before anything listens — there is no
 * flag that exposes confirm-tier writes off-box. */
export function startMcpHttpServer(options: { port?: number; host?: string } = {}): McpHttpServer {
  const host = options.host ?? "127.0.0.1";
  if (!isLoopbackHost(host)) {
    throw new CamwiseError(
      "mcp_bind_forbidden",
      `refusing to bind MCP HTTP server to non-localhost host ${JSON.stringify(host)} — loopback only (127.0.0.1, ::1, localhost)`,
      1,
    );
  }
  const server = Bun.serve({
    port: options.port ?? 0,
    hostname: host,
    fetch: createMcpHttpHandler(),
  });
  const urlHost = host === "localhost" ? "127.0.0.1" : host.includes(":") ? `[${host.replace(/^\[|\]$/g, "")}]` : host;
  return {
    port: server.port!,
    host,
    url: `http://${urlHost}:${server.port}/mcp`,
    stop: () => server.stop(true),
  };
}
