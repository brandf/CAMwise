// app/mcp.ts — the MCP head over the library (V5.1 transport
// spike v428mcphello; V5.7 library tools v428libtools).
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
// a stateless tool server needs is small and stable —
// initialize / notifications/initialized / ping / tools/list /
// tools/call — over two transports:
//   - stdio: newline-delimited JSON-RPC (the local-agent
//     default; stdout is protocol-only, logs go to stderr);
//   - streamable HTTP: stateless POST /mcp on 127.0.0.1,
//     JSON responses, no session id, GET/DELETE 405 (no
//     server-initiated SSE stream in the spike), Origin
//     checked against DNS rebinding.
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
import { callStageTool, mcpToolDescriptors, stageTool } from "./libtools.ts";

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
}

export function summarizeJob(job: Job, jobDir: string): ReadJobSummary {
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
  };
}

/** The readJob tool body — and the direct-library fallback.
 * Throws the model's named errors (job_not_found /
 * job_invalid); the transports render them, never swallow. */
export function readJobSummary(jobDirPath: string): ReadJobSummary {
  const dir = jobDirFromPath(jobDirPath);
  return summarizeJob(readJob(dir), dir.root);
}

export const MCP_TOOLS = mcpToolDescriptors();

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

async function callTool(id: JsonRpcId, params: Record<string, unknown>): Promise<JsonRpcResponse> {
  const name = params.name;
  const tool = typeof name === "string" ? stageTool(name) : undefined;
  if (tool === undefined) {
    return rpcError(id, -32602, `unknown tool: ${JSON.stringify(name ?? null)}`);
  }
  const rawArgs = params.arguments ?? {};
  if (typeof rawArgs !== "object" || rawArgs === null || Array.isArray(rawArgs)) {
    return toolError(id, "usage_error", `${tool.name} requires arguments to be an object`);
  }
  const args = rawArgs as Record<string, unknown>;
  try {
    // readJob's body is the summary below (the direct-library
    // fallback); every other stage runs through the registry
    // (ladder + schema validation + CLI-envelope result).
    let structured: unknown;
    if (tool.name === "readJob") {
      const jobDir = args.jobDir;
      if (typeof jobDir !== "string" || jobDir.length === 0) {
        return toolError(id, "usage_error", "readJob requires arguments.jobDir (string path to a job dir)");
      }
      for (const key of Object.keys(args)) {
        if (key !== "jobDir") return toolError(id, "usage_error", `readJob: unknown argument: ${key}`);
      }
      structured = readJobSummary(jobDir);
    } else {
      structured = await callStageTool(tool.name, args);
    }
    return result(id, {
      content: [{ type: "text", text: JSON.stringify(structured) }],
      structuredContent: structured,
      isError: false,
    });
  } catch (e) {
    if (e instanceof CamwiseError) return toolError(id, e.errorName, e.message);
    return toolError(id, "internal_error", e instanceof Error ? e.message : String(e));
  }
}

/** Handle one MCP JSON-RPC message. Returns null for
 * notifications (no response owed). Stateless: initialize is
 * answered the same on either transport, tools work without
 * ceremony — the spike measures transport, not session state. */
export async function handleMcpMessage(message: unknown): Promise<JsonRpcResponse | null> {
  if (typeof message !== "object" || message === null) {
    return rpcError(null, -32600, "invalid request: not an object");
  }
  const msg = message as Record<string, unknown>;
  const id = (msg.id ?? null) as JsonRpcId;
  const isNotification = msg.id === undefined;
  const method = msg.method;
  if (typeof method !== "string") {
    return isNotification ? null : rpcError(id, -32600, "invalid request: missing method");
  }
  const params = (msg.params ?? {}) as Record<string, unknown>;
  switch (method) {
    case "initialize": {
      const wanted = params.protocolVersion;
      const protocolVersion =
        typeof wanted === "string" && (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(wanted)
          ? wanted
          : MCP_PROTOCOL_VERSIONS[0];
      return result(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: MCP_SERVER_INFO,
      });
    }
    case "ping":
      return result(id, {});
    case "tools/list":
      return result(id, { tools: MCP_TOOLS });
    case "tools/call":
      return await callTool(id, params);
    default:
      if (isNotification) return null; // notifications/initialized, cancelled, ...
      return rpcError(id, -32601, `method not found: ${method}`);
  }
}

/** Parse + handle one text frame; a malformed frame is a
 * -32700 parse error and the server stays alive for the next. */
export async function handleMcpText(text: string): Promise<JsonRpcResponse | null> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return rpcError(null, -32700, "parse error: frame is not valid JSON");
  }
  return await handleMcpMessage(parsed);
}

/** stdio transport: newline-delimited JSON-RPC on stdin/stdout.
 * Stdout is protocol-only. Resolves at stdin EOF (client
 * disconnect is a clean shutdown, not an error). */
export async function serveMcpStdio(
  input: AsyncIterable<Uint8Array> = process.stdin as AsyncIterable<Uint8Array>,
  write: (line: string) => void = (line) => process.stdout.write(line),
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
      const response = await handleMcpText(trimmed);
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

function isLocalOrigin(origin: string): boolean {
  try {
    const host = new URL(origin).hostname;
    return host === "127.0.0.1" || host === "localhost" || host === "::1";
  } catch {
    return false;
  }
}

/** Streamable-HTTP transport, stateless: POST /mcp answers
 * JSON (no session id — nothing to resume in the spike),
 * notifications get 202, GET/DELETE get 405 (no
 * server-initiated SSE stream). /healthz is the one non-MCP
 * route, for readiness/fallback detection. Localhost only:
 * the caller binds 127.0.0.1 and a non-local Origin is
 * refused (DNS-rebinding protection). */
export async function mcpHttpHandler(req: Request): Promise<Response> {
  const url = new URL(req.url);
  if (url.pathname === "/healthz") {
    return Response.json({ ok: true, server: MCP_SERVER_INFO });
  }
  if (url.pathname !== "/mcp") {
    return Response.json({ ok: false, error: "not_found" }, { status: 404 });
  }
  const origin = req.headers.get("origin");
  if (origin && !isLocalOrigin(origin)) {
    return Response.json({ ok: false, error: "origin_forbidden" }, { status: 403 });
  }
  if (req.method !== "POST") {
    return Response.json(
      { jsonrpc: "2.0", id: null, error: { code: -32000, message: "method not allowed: stateless spike, POST only" } },
      { status: 405, headers: { allow: "POST" } },
    );
  }
  const response = await handleMcpText(await req.text());
  if (response === null) return new Response(null, { status: 202 });
  return Response.json(response);
}

export interface McpHttpServer {
  port: number;
  url: string;
  stop: () => void;
}

/** Bind the HTTP transport. Port 0 = ephemeral (tests, probes);
 * host is pinned to loopback unless the caller insists. */
export function startMcpHttpServer(options: { port?: number; host?: string } = {}): McpHttpServer {
  const server = Bun.serve({
    port: options.port ?? 0,
    hostname: options.host ?? "127.0.0.1",
    fetch: mcpHttpHandler,
  });
  return {
    port: server.port!,
    url: `http://127.0.0.1:${server.port}/mcp`,
    stop: () => server.stop(true),
  };
}
