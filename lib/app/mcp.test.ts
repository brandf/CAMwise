// V5.1 MCP spike — protocol/hostile unit leg (v428mcphello),
// V5.10 session discipline (v428mcpsessions). The proof is the
// e2e legs (mcp_e2e / mcp_libtools_e2e / mcp_sessions_e2e:
// external client process, real bench job). These tests pin
// the edges an agent client will hit: version negotiation,
// the initialize handshake issuing a session (identity +
// capability), named refusals for missing/forged/expired/
// terminated sessions and non-localhost binds, named tool
// errors that do not kill the server, malformed frames,
// unknown tool/method, and the HTTP origin/host/method guards.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mcpToolDescriptors } from "./libtools.ts";
import { pageToolDescriptors } from "./page_tools.ts";
import { highlightToolDescriptors } from "./highlight_tool.ts";
import {
  createMcpHttpHandler,
  isLoopbackHost,
  McpServerCore,
  readJobSummary,
  startMcpHttpServer,
} from "./mcp.ts";

function syntheticJobDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "camwise-mcp-test-job-"));
  writeFileSync(
    join(dir, "job.json"),
    JSON.stringify({
      job_version: 2,
      job_id: "synthetic",
      cli_version: "2.0.0",
      created_at: "2026-12-23T00:00:00Z",
      source_step: "part.step",
      units: "mm",
      z_zero: "top",
      material: null,
      suggested_material: null,
      parts: [],
      layers: [],
      layout: [],
      spacing: null,
      tool_plan: { chosen: "", error: null, plans: [] },
      toolpaths: null,
      workholding: null,
      gcode: [],
      sim: null,
      validation: null,
      flags: [],
      cut_order: [],
      outputs: [],
    }),
  );
  return dir;
}

type Obj = Record<string, any>;

async function initialize(core: McpServerCore, version = "2025-06-18"): Promise<Obj> {
  const outcome = await core.handle({
    jsonrpc: "2.0", id: 1, method: "initialize",
    params: { protocolVersion: version, capabilities: {}, clientInfo: { name: "t", version: "0" } },
  });
  expect(outcome.response?.error).toBeUndefined();
  return outcome.response!.result as Obj;
}

function withSession(sessionId: string, params: Obj = {}): Obj {
  return { ...params, _meta: { sessionId } };
}

describe("MCP session handshake", () => {
  test("initialize echoes a supported version, answers newest otherwise, issues identity+capability session", async () => {
    const echo = await initialize(new McpServerCore(), "2024-11-05");
    expect(echo.protocolVersion).toBe("2024-11-05");
    const newest = await initialize(new McpServerCore(), "1999-01-01");
    expect(newest.protocolVersion).toBe("2025-06-18");

    expect(typeof echo.sessionId).toBe("string");
    expect(echo.sessionId.length).toBeGreaterThanOrEqual(32);
    expect(echo.session.id).toBe(echo.sessionId);
    expect(echo.session.client).toEqual({ name: "t", version: "0" });
    expect(echo.session.protocolVersion).toBe("2024-11-05");
    expect(echo.session.capabilities.tools.tiers).toEqual(["auto", "confirm"]);
    expect(echo.session.capabilities.tools.confirmationLadder).toBe(true);
    // Unguessable + unique per handshake.
    expect(newest.sessionId).not.toBe(echo.sessionId);
  });

  test("call before initialize refused mcp_session_required; forged id mcp_session_unknown", async () => {
    const core = new McpServerCore();
    const preInit = await core.handle({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(preInit.response?.error?.data).toEqual({ error: "mcp_session_required" });
    expect(preInit.httpStatus).toBe(400);

    const init = await initialize(core);
    const forged = await core.handle({
      jsonrpc: "2.0", id: 2, method: "tools/list",
      params: withSession("forged-session-id-not-issued-by-server"),
    });
    expect(forged.response?.error?.data).toEqual({ error: "mcp_session_unknown" });
    expect(forged.httpStatus).toBe(404);

    // No id presented on a non-connection-bound core: required,
    // even though a session exists server-side.
    const omitted = await core.handle({ jsonrpc: "2.0", id: 3, method: "tools/list" });
    expect(omitted.response?.error?.data).toEqual({ error: "mcp_session_required" });

    // Header/_meta disagreement is an unknown session, not a pick-one.
    const mismatch = await core.handle(
      { jsonrpc: "2.0", id: 4, method: "tools/list", params: withSession(init.sessionId) },
      { sessionId: "forged-session-id-not-issued-by-server" },
    );
    expect(mismatch.response?.error?.data).toEqual({ error: "mcp_session_unknown" });

    // The valid session still works after the refusals.
    const listed = await core.handle({
      jsonrpc: "2.0", id: 5, method: "tools/list", params: withSession(init.sessionId),
    });
    expect(listed.response?.error).toBeUndefined();
  });

  test("second initialize refused by name (connection-bound and presented-id)", async () => {
    const bound = new McpServerCore({ connectionBound: true });
    await initialize(bound);
    const again = await bound.handle({
      jsonrpc: "2.0", id: 2, method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } },
    });
    expect(again.response?.error?.data).toEqual({ error: "mcp_session_already_initialized" });

    const core = new McpServerCore();
    const init = await initialize(core);
    const presented = await core.handle(
      {
        jsonrpc: "2.0", id: 2, method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } },
      },
      { sessionId: init.sessionId },
    );
    expect(presented.response?.error?.data).toEqual({ error: "mcp_session_already_initialized" });
    const forgedInit = await core.handle(
      {
        jsonrpc: "2.0", id: 3, method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } },
      },
      { sessionId: "forged-session-id-not-issued-by-server" },
    );
    expect(forgedInit.response?.error?.data).toEqual({ error: "mcp_session_unknown" });
  });

  test("expired and terminated sessions refused mcp_session_unknown", async () => {
    let now = 1_000_000;
    const core = new McpServerCore({ sessionTtlMs: 60_000, now: () => now });
    const init = await initialize(core);
    now += 61_000;
    const expired = await core.handle({
      jsonrpc: "2.0", id: 2, method: "ping", params: withSession(init.sessionId),
    });
    expect(expired.response?.error?.data).toEqual({ error: "mcp_session_unknown" });
    expect(core.sessionCount).toBe(0);

    const second = await initialize(core);
    expect(core.terminate(second.sessionId)).toBe(true);
    expect(core.terminate(second.sessionId)).toBe(false);
    const terminated = await core.handle({
      jsonrpc: "2.0", id: 3, method: "ping", params: withSession(second.sessionId),
    });
    expect(terminated.response?.error?.data).toEqual({ error: "mcp_session_unknown" });
  });

  test("connection-bound (stdio) session: no id presents the connection, forged still refused", async () => {
    const core = new McpServerCore({ connectionBound: true });
    const preInit = await core.handle({ jsonrpc: "2.0", id: 1, method: "ping" });
    expect(preInit.response?.error?.data).toEqual({ error: "mcp_session_required" });
    await initialize(core);
    expect((await core.handle({ jsonrpc: "2.0", id: 2, method: "ping" })).response?.result).toEqual({});
    const forged = await core.handle({
      jsonrpc: "2.0", id: 3, method: "ping",
      params: withSession("forged-session-id-not-issued-by-server"),
    });
    expect(forged.response?.error?.data).toEqual({ error: "mcp_session_unknown" });
  });
});

describe("MCP protocol handler (in session)", () => {
  test("tools/list is the generated registry byte-equal, never-tier unlisted", async () => {
    const core = new McpServerCore();
    const init = await initialize(core);
    const listed = await core.handle({
      jsonrpc: "2.0", id: 2, method: "tools/list", params: withSession(init.sessionId),
    });
    const tools = (listed.response?.result as { tools: Obj[] }).tools;
    expect(JSON.stringify(tools)).toBe(JSON.stringify(
      [...mcpToolDescriptors(), ...pageToolDescriptors(),
      ...highlightToolDescriptors()]));
    expect(tools.map((t) => t.name)).toEqual([
      "readJob", "classify", "plan", "toolpaths", "verify",
      "inspectJob", "geometry", "guides", "gcode", "rerun", "editDesignProgram",
      "sendDesignToJobPrep",
      "pageState", "pageNavigate", "pageSetField", "pageTrigger",
      "highlight",
    ]);
    expect(tools[0]!.inputSchema.required).toEqual(["jobDir"]);
    expect(tools.find((t) => t.name === "plan")!.confirmationTier).toBe("confirm");
    expect(tools.find((t) => t.name === "classify")!.confirmationTier).toBe("auto");
  });

  test("readJob returns structured state; missing job is a named tool error, server stays up", async () => {
    const core = new McpServerCore();
    const init = await initialize(core);
    const dir = syntheticJobDir();
    const call = (id: number, args: Obj) =>
      core.handle({
        jsonrpc: "2.0", id, method: "tools/call",
        params: withSession(init.sessionId, { name: "readJob", arguments: args }),
      });

    const ok = await call(2, { jobDir: dir });
    const okResult = ok.response?.result as { isError: boolean; structuredContent: { job_id: string } };
    expect(okResult.isError).toBe(false);
    expect(okResult.structuredContent.job_id).toBe("synthetic");
    expect(readJobSummary(dir).job_id).toBe("synthetic");

    const missing = await call(3, { jobDir: join(dir, "nope") });
    const missingResult = missing.response?.result as {
      isError: boolean;
      structuredContent: { error: string };
    };
    expect(missingResult.isError).toBe(true);
    expect(missingResult.structuredContent.error).toBe("job_not_found");

    const badArgs = await call(4, {});
    expect(
      (badArgs.response?.result as { structuredContent: { error: string } }).structuredContent.error,
    ).toBe("usage_error");

    // Confirm-tier inside a valid session still requires
    // confirm:true — session is identity, not consent.
    const unconfirmed = await core.handle({
      jsonrpc: "2.0", id: 5, method: "tools/call",
      params: withSession(init.sessionId, { name: "toolpaths", arguments: { jobDir: dir } }),
    });
    expect(
      (unconfirmed.response?.result as { structuredContent: { error: string } }).structuredContent.error,
    ).toBe("confirmation_required");

    // Still alive after the failures.
    const ping = await core.handle({
      jsonrpc: "2.0", id: 6, method: "ping", params: withSession(init.sessionId),
    });
    expect(ping.response?.result).toEqual({});
  });

  test("unknown tool/method and malformed frames are JSON-RPC errors; notifications are silent", async () => {
    const core = new McpServerCore();
    const init = await initialize(core);
    const unknownTool = await core.handle({
      jsonrpc: "2.0", id: 2, method: "tools/call",
      params: withSession(init.sessionId, { name: "nope" }),
    });
    expect(unknownTool.response?.error?.code).toBe(-32602);
    const unknownMethod = await core.handle({
      jsonrpc: "2.0", id: 3, method: "nope/nope", params: withSession(init.sessionId),
    });
    expect(unknownMethod.response?.error?.code).toBe(-32601);
    expect((await core.handleText("{not json")).response?.error?.code).toBe(-32700);
    const notification = await core.handle({
      jsonrpc: "2.0", method: "notifications/initialized", params: withSession(init.sessionId),
    });
    expect(notification.response).toBeNull();
  });
});

describe("MCP localhost binding", () => {
  test("isLoopbackHost: 127/8, ::1, localhost only", () => {
    for (const host of ["127.0.0.1", "127.0.0.2", "127.255.0.1", "::1", "[::1]", "localhost", "LOCALHOST"]) {
      expect(isLoopbackHost(host)).toBe(true);
    }
    for (const host of ["0.0.0.0", "::", "192.168.1.10", "10.0.0.5", "example.com", "127.0.0.999", ""]) {
      expect(isLoopbackHost(host)).toBe(false);
    }
  });

  test("startMcpHttpServer refuses non-localhost by name before listening", () => {
    for (const host of ["0.0.0.0", "::", "192.168.1.10"]) {
      let thrown: unknown;
      try {
        startMcpHttpServer({ port: 0, host });
      } catch (e) {
        thrown = e;
      }
      expect((thrown as { errorName?: string })?.errorName).toBe("mcp_bind_forbidden");
      expect((thrown as Error)?.message).toContain(host);
    }
    const server = startMcpHttpServer({ port: 0 });
    try {
      expect(server.host).toBe("127.0.0.1");
      expect(server.url).toContain("127.0.0.1");
    } finally {
      server.stop();
    }
  });
});

describe("MCP streamable HTTP handler", () => {
  function post(body: Obj, headers: Record<string, string> = {}): Request {
    return new Request("http://127.0.0.1/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  }
  const initBody = {
    jsonrpc: "2.0", id: 1, method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } },
  };

  test("initialize issues Mcp-Session-Id header; missing/forged refused 400/404 by name; DELETE terminates", async () => {
    const handler = createMcpHttpHandler();

    const preInit = await handler(post({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
    expect(preInit.status).toBe(400);
    expect(((await preInit.json()) as Obj).error.data.error).toBe("mcp_session_required");

    const init = await handler(post(initBody));
    expect(init.status).toBe(200);
    const sessionId = init.headers.get("mcp-session-id");
    expect(typeof sessionId).toBe("string");
    const initBodyJson = (await init.json()) as Obj;
    expect(initBodyJson.result.sessionId).toBe(sessionId);
    expect(initBodyJson.result.session.client.name).toBe("t");

    const listed = await handler(
      post({ jsonrpc: "2.0", id: 2, method: "tools/list" }, { "mcp-session-id": sessionId! }),
    );
    expect(listed.status).toBe(200);
    expect(((await listed.json()) as Obj).result.tools[0].name).toBe("readJob");

    const forged = await handler(
      post(
        { jsonrpc: "2.0", id: 3, method: "tools/list" },
        { "mcp-session-id": "forged-session-id-not-issued-by-server" },
      ),
    );
    expect(forged.status).toBe(404);
    expect(((await forged.json()) as Obj).error.data.error).toBe("mcp_session_unknown");

    const notification = await handler(
      post({ jsonrpc: "2.0", method: "notifications/initialized" }, { "mcp-session-id": sessionId! }),
    );
    expect(notification.status).toBe(202);

    const deleted = await handler(
      new Request("http://127.0.0.1/mcp", { method: "DELETE", headers: { "mcp-session-id": sessionId! } }),
    );
    expect(deleted.status).toBe(204);
    const afterDelete = await handler(
      post({ jsonrpc: "2.0", id: 4, method: "tools/list" }, { "mcp-session-id": sessionId! }),
    );
    expect(afterDelete.status).toBe(404);
    expect(((await afterDelete.json()) as Obj).error.data.error).toBe("mcp_session_unknown");

    const deleteMissing = await handler(new Request("http://127.0.0.1/mcp", { method: "DELETE" }));
    expect(deleteMissing.status).toBe(400);
    expect(((await deleteMissing.json()) as Obj).error).toBe("mcp_session_required");
  });

  test("GET 405, foreign Origin/Host 403, healthz ok", async () => {
    const handler = createMcpHttpHandler();
    expect((await handler(new Request("http://127.0.0.1/mcp"))).status).toBe(405);
    expect(
      (
        await handler(
          new Request("http://127.0.0.1/mcp", {
            method: "POST",
            headers: { origin: "https://evil.example" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
          }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await handler(
          new Request("http://evil.example/mcp", {
            method: "POST",
            body: JSON.stringify(initBody),
          }),
        )
      ).status,
    ).toBe(403);
    const healthz = await handler(new Request("http://127.0.0.1/healthz"));
    expect(healthz.status).toBe(200);
    expect(((await healthz.json()) as Obj).sessions).toBe(0);
  });
});
