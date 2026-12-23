#!/usr/bin/env bun
// mcp-client-probe — an EXTERNAL MCP client process (V5.1).
//
// This is the other end of the spike: a standalone process
// speaking MCP JSON-RPC (initialize -> notifications/initialized
// -> tools/list -> tools/call readJob) to a CAMwise MCP server
// it does not share memory with, over stdio (spawns
// camwise-mcp.ts --stdio) or streamable HTTP (--url). One JSON
// line per call on stdout, with measured call/total ms — the
// round-trip numbers the transport decision rests on.
//
//   bun scripts/mcp-client-probe.ts --transport stdio --job-dir DIR
//   bun scripts/mcp-client-probe.ts --transport http --url URL --job-dir DIR
//       [--calls N --between-file PATH]   wait for PATH between
//                                         calls, then reconnect
//                                         (fresh initialize) — the
//                                         kill/restart leg
//   bun scripts/mcp-client-probe.ts --transport stdio --script FILE
//       [--timeout-ms N]                  scripted session (V5.7):
//                                         FILE is a JSON array of
//                                         {name, arguments} tool
//                                         calls run in ONE session;
//                                         first line lists tools,
//                                         then one line per call
//                                         ({tool, ok, isError,
//                                         structured | rpcError}).
//                                         Tool errors are data,
//                                         exit stays 0.
//                                         Session discipline
//                                         (V5.10): initialize issues
//                                         a session id the probe
//                                         presents on every later
//                                         request (Mcp-Session-Id
//                                         header on HTTP,
//                                         params._meta.sessionId on
//                                         both); a script entry may
//                                         set session:"forged"|"omit"
//                                         or beforeInitialize:true
//                                         to exercise the named
//                                         refusals. The tools line
//                                         carries sessionId+session.
//       [--fallback direct]               no server reachable:
//                                         report mcp_server_unavailable
//                                         and return the same state
//                                         via direct library readJob
//
// Exit codes: 0 ok (including fallback), 3 mcp_server_unavailable
// with no fallback, 1 any other failure (JSON line names it).

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readJobSummary } from "../lib/app/mcp.ts";

const REPO = join(import.meta.dir, "..");
const SERVER_ENTRY = join(REPO, "camwise-mcp.ts");

let REQUEST_TIMEOUT_MS = 10_000;

class McpUnavailable extends Error {
  readonly errorName = "mcp_server_unavailable";
}

interface RpcResponse {
  jsonrpc: "2.0";
  id: number | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: { error?: string } };
}

/** How a request presents the session (V5.10): the issued id,
 * a forged id, or none at all (the hostile legs). */
type SessionMode = "valid" | "forged" | "omit";
const FORGED_SESSION_ID = "forged-session-id-not-issued-by-server";

interface McpTransport {
  readonly sessionId: string | null;
  request(
    method: string,
    params: Record<string, unknown>,
    opts?: { session?: SessionMode },
  ): Promise<Record<string, unknown>>;
  notify(method: string): Promise<void>;
  close(): Promise<void>;
}

/** The session id a request presents, or null to present none.
 * initialize itself never presents one. */
function presentedSession(
  method: string,
  issued: string | null,
  mode: SessionMode | undefined,
): string | null {
  if (method === "initialize" || mode === "omit") return null;
  if (mode === "forged") return FORGED_SESSION_ID;
  return issued;
}

function withSessionMeta(
  params: Record<string, unknown>,
  presented: string | null,
): Record<string, unknown> {
  if (presented === null) return params;
  const meta = (params._meta ?? {}) as Record<string, unknown>;
  return { ...params, _meta: { ...meta, sessionId: presented } };
}

/** A JSON-RPC error as a thrown Error carrying the named
 * refusal (error.data.error) when the server sent one. */
function rpcFailure(method: string, msg: RpcResponse): Error {
  const name = msg.error?.data?.error;
  return Object.assign(
    new Error(`${method} failed: [${msg.error?.code}] ${msg.error?.message}`),
    name ? { errorName: name } : {},
  );
}

class StdioTransport implements McpTransport {
  private proc!: ReturnType<typeof Bun.spawn>;
  private nextId = 1;
  private pending = new Map<number, (res: RpcResponse) => void>();
  private buffer = "";
  sessionId: string | null = null;

  constructor() {
    this.proc = Bun.spawn([process.execPath, SERVER_ENTRY, "--stdio"], {
      cwd: REPO,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "inherit",
      env: { ...process.env },
    });
    void (async () => {
      const reader = (this.proc.stdout as ReadableStream<Uint8Array>).getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        this.buffer += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = this.buffer.indexOf("\n")) >= 0) {
          const line = this.buffer.slice(0, idx).trim();
          this.buffer = this.buffer.slice(idx + 1);
          if (!line) continue;
          const msg = JSON.parse(line) as RpcResponse;
          if (msg.id !== null) this.pending.get(msg.id)?.(msg);
        }
      }
    })();
  }

  private send(payload: Record<string, unknown>): void {
    (this.proc.stdin as { write(data: string): void }).write(`${JSON.stringify(payload)}\n`);
  }

  async request(
    method: string,
    params: Record<string, unknown>,
    opts?: { session?: SessionMode },
  ): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    const response = new Promise<RpcResponse>((resolve) => this.pending.set(id, resolve));
    const presented = presentedSession(method, this.sessionId, opts?.session);
    this.send({ jsonrpc: "2.0", id, method, params: withSessionMeta(params, presented) });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const msg = await Promise.race([
      response,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new McpUnavailable(`stdio server did not answer ${method} in ${REQUEST_TIMEOUT_MS}ms`)),
          REQUEST_TIMEOUT_MS,
        );
      }),
    ]).finally(() => clearTimeout(timer));
    this.pending.delete(id);
    if (msg.error) throw rpcFailure(method, msg);
    if (method === "initialize" && typeof msg.result?.sessionId === "string") {
      this.sessionId = msg.result.sessionId;
    }
    return msg.result ?? {};
  }

  async notify(method: string): Promise<void> {
    const presented = presentedSession(method, this.sessionId, undefined);
    this.send({ jsonrpc: "2.0", method, params: withSessionMeta({}, presented) });
  }

  async close(): Promise<void> {
    (this.proc.stdin as { end(): void }).end();
    await this.proc.exited;
  }
}

class HttpTransport implements McpTransport {
  private nextId = 1;
  sessionId: string | null = null;
  constructor(private url: string) {}

  private async post(
    payload: Record<string, unknown>,
    presented: string | null,
  ): Promise<RpcResponse | null> {
    let res: Response;
    try {
      res = await fetch(this.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(presented ? { "mcp-session-id": presented } : {}),
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (e) {
      throw new McpUnavailable(`no MCP server at ${this.url}: ${e instanceof Error ? e.message : String(e)}`);
    }
    // The session id rides the Mcp-Session-Id response header
    // on initialize (streamable HTTP); capture it either way.
    const issued = res.headers.get("mcp-session-id");
    if (issued) this.sessionId = issued;
    if (res.status === 202) return null;
    const text = await res.text();
    // Streamable HTTP may answer JSON or an SSE stream; accept both.
    let msg: RpcResponse;
    if ((res.headers.get("content-type") ?? "").includes("text/event-stream")) {
      const data = text
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice("data:".length).trim())
        .pop();
      if (!data) throw new Error("empty SSE response from MCP server");
      msg = JSON.parse(data) as RpcResponse;
    } else {
      try {
        msg = JSON.parse(text) as RpcResponse;
      } catch {
        throw new Error(`HTTP ${res.status} from ${this.url}: ${text.slice(0, 200)}`);
      }
    }
    // A named session refusal arrives as a JSON-RPC error with
    // a non-200 status (400 missing / 404 unknown); surface the
    // name, not the status.
    if (!res.ok && !msg.error) {
      throw new Error(`HTTP ${res.status} from ${this.url}: ${text.slice(0, 200)}`);
    }
    return msg;
  }

  async request(
    method: string,
    params: Record<string, unknown>,
    opts?: { session?: SessionMode },
  ): Promise<Record<string, unknown>> {
    const presented = presentedSession(method, this.sessionId, opts?.session);
    const msg = await this.post(
      { jsonrpc: "2.0", id: this.nextId++, method, params: withSessionMeta(params, presented) },
      presented,
    );
    if (!msg) throw new Error(`${method}: empty response`);
    if (msg.error) throw rpcFailure(method, msg);
    if (method === "initialize" && typeof msg.result?.sessionId === "string") {
      this.sessionId = msg.result.sessionId;
    }
    return msg.result ?? {};
  }

  async notify(method: string): Promise<void> {
    const presented = presentedSession(method, this.sessionId, undefined);
    await this.post(
      { jsonrpc: "2.0", method, params: withSessionMeta({}, presented) },
      presented,
    );
  }

  async close(): Promise<void> {
    // Terminate the session (streamable HTTP DELETE); a server
    // without sessions answers 405 and that is not a failure.
    if (!this.sessionId) return;
    try {
      await fetch(this.url, {
        method: "DELETE",
        headers: { "mcp-session-id": this.sessionId },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      // Server already gone (kill/restart leg) — nothing to end.
    }
    this.sessionId = null;
  }
}

/** One full client sequence: initialize, list, call readJob.
 * A fresh transport per sequence is the reconnect: no state
 * carries across a server kill/restart. */
async function callReadJob(
  makeTransport: () => McpTransport,
  transportName: string,
  jobDir: string,
): Promise<Record<string, unknown>> {
  const totalStart = performance.now();
  const transport = makeTransport();
  try {
    const init = await transport.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "camwise-mcp-client-probe", version: "0.1.0" },
    });
    await transport.notify("notifications/initialized");
    const listed = await transport.request("tools/list", {});
    const tools = ((listed.tools ?? []) as { name: string }[]).map((tool) => tool.name);
    const callStart = performance.now();
    const called = await transport.request("tools/call", {
      name: "readJob",
      arguments: { jobDir },
    });
    const callMs = performance.now() - callStart;
    if (called.isError) {
      const structured = (called.structuredContent ?? {}) as Record<string, unknown>;
      throw Object.assign(new Error(String(structured.message ?? "readJob tool error")), {
        errorName: String(structured.error ?? "internal_error"),
      });
    }
    return {
      ok: true,
      transport: transportName,
      protocolVersion: init.protocolVersion,
      serverInfo: init.serverInfo,
      sessionId: transport.sessionId,
      session: init.session ?? null,
      tools,
      callMs: Math.round(callMs * 100) / 100,
      totalMs: Math.round((performance.now() - totalStart) * 100) / 100,
      structured: called.structuredContent,
    };
  } finally {
    await transport.close().catch(() => {});
  }
}

/** Scripted session (V5.7 libtools e2e): initialize, list,
 * then every scripted tools/call in the same session, one
 * JSON line each. A tool-level error (isError) or a JSON-RPC
 * error is reported on its line, never thrown — the caller
 * asserts on names. */
async function runScript(
  makeTransport: () => McpTransport,
  transportName: string,
  scriptPath: string,
): Promise<void> {
  const calls = JSON.parse(readFileSync(scriptPath, "utf-8")) as {
    name: string;
    arguments?: Record<string, unknown>;
    session?: SessionMode;
    beforeInitialize?: boolean;
  }[];
  const transport = makeTransport();
  try {
    let initialized = false;
    const initialize = async (): Promise<void> => {
      const init = await transport.request("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "camwise-mcp-client-probe", version: "0.1.0" },
      });
      await transport.notify("notifications/initialized");
      const listed = await transport.request("tools/list", {});
      console.log(
        JSON.stringify({
          event: "tools",
          transport: transportName,
          protocolVersion: init.protocolVersion,
          sessionId: transport.sessionId,
          session: init.session ?? null,
          tools: listed.tools ?? [],
        }),
      );
      initialized = true;
    };
    for (const call of calls) {
      if (!call.beforeInitialize && !initialized) await initialize();
      const start = performance.now();
      try {
        const called = await transport.request(
          "tools/call",
          { name: call.name, arguments: call.arguments ?? {} },
          { session: call.session },
        );
        console.log(
          JSON.stringify({
            tool: call.name,
            ok: called.isError !== true,
            isError: called.isError === true,
            callMs: Math.round((performance.now() - start) * 100) / 100,
            structured: called.structuredContent ?? null,
          }),
        );
      } catch (e) {
        if (e instanceof McpUnavailable) throw e;
        const named = e as Error & { errorName?: string };
        console.log(
          JSON.stringify({
            tool: call.name,
            ok: false,
            isError: true,
            callMs: Math.round((performance.now() - start) * 100) / 100,
            rpcError: e instanceof Error ? e.message : String(e),
            // A named refusal (session discipline) is data in
            // the same shape a tool error carries.
            structured: named.errorName
              ? { ok: false, error: named.errorName, message: named.message }
              : null,
          }),
        );
      }
    }
    if (!initialized) await initialize();
  } finally {
    await transport.close().catch(() => {});
  }
}

async function waitForFile(path: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(path)) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for between-file ${path}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function parseArgs(argv: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg.startsWith("--")) out.set(arg.slice(2), argv[++i] ?? "");
  }
  return out;
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  const transportName = args.get("transport") ?? "";
  const jobDir = args.get("job-dir") ?? "";
  const url = args.get("url") ?? "";
  const calls = Math.max(1, Number(args.get("calls") ?? "1") || 1);
  const betweenFile = args.get("between-file");
  const fallback = args.get("fallback");
  const script = args.get("script");
  REQUEST_TIMEOUT_MS = Math.max(1_000, Number(args.get("timeout-ms") ?? "10000") || 10_000);
  if (
    (transportName !== "stdio" && transportName !== "http") ||
    (!jobDir && !script) ||
    (transportName === "http" && !url)
  ) {
    console.log(JSON.stringify({ ok: false, error: "usage_error", message: "need --transport stdio|http, --job-dir DIR (or --script FILE), and --url for http" }));
    return 1;
  }
  const makeTransport = (): McpTransport =>
    transportName === "stdio" ? new StdioTransport() : new HttpTransport(url);
  if (script) {
    try {
      await runScript(makeTransport, transportName, script);
      return 0;
    } catch (e) {
      if (e instanceof McpUnavailable) {
        console.log(JSON.stringify({ ok: false, error: "mcp_server_unavailable", message: e.message }));
        return 3;
      }
      console.log(
        JSON.stringify({ ok: false, error: "internal_error", message: e instanceof Error ? e.message : String(e) }),
      );
      return 1;
    }
  }

  for (let call = 0; call < calls; call++) {
    if (call > 0 && betweenFile) await waitForFile(betweenFile);
    // Reconnect leg: after a kill/restart the server may need a
    // moment to bind; retry only subsequent calls so a dead
    // server on call 1 still fails (and falls back) promptly.
    const retryDeadline = call > 0 ? Date.now() + 10_000 : 0;
    for (;;) {
      try {
        const line = await callReadJob(makeTransport, transportName, jobDir);
        console.log(JSON.stringify(line));
        break;
      } catch (e) {
        if (e instanceof McpUnavailable && Date.now() < retryDeadline) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          continue;
        }
        if (e instanceof McpUnavailable) {
          if (fallback === "direct") {
            const start = performance.now();
            const structured = readJobSummary(jobDir);
            console.log(
              JSON.stringify({
                ok: true,
                transport: "direct-library-fallback",
                mcp_error: "mcp_server_unavailable",
                message: e.message,
                callMs: Math.round((performance.now() - start) * 100) / 100,
                structured,
              }),
            );
            return 0;
          }
          console.log(
            JSON.stringify({
              ok: false,
              error: "mcp_server_unavailable",
              fallback: "direct-library (rerun with --fallback direct, or call readJobSummary in-process)",
              message: e.message,
            }),
          );
          return 3;
        }
        const named = e as Error & { errorName?: string };
        console.log(
          JSON.stringify({ ok: false, error: named.errorName ?? "internal_error", message: named.message }),
        );
        return 1;
      }
    }
  }
  return 0;
}

process.exitCode = await main();
