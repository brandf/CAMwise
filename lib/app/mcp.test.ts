// V5.1 MCP spike — protocol/hostile unit leg (v428mcphello).
// The proof is the e2e leg (mcp_e2e.test.ts: external client
// process, real bench job, both transports, kill/restart,
// named fallback). These tests pin the edges an agent client
// will hit: version negotiation, named tool errors that do
// not kill the server, malformed frames, unknown tool/method,
// and the HTTP origin/method guards.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleMcpMessage, handleMcpText, mcpHttpHandler, readJobSummary } from "./mcp.ts";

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

describe("MCP protocol handler", () => {
  test("initialize echoes a supported version, answers newest otherwise", async () => {
    const echo = await handleMcpMessage({
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } },
    });
    expect((echo?.result as { protocolVersion: string }).protocolVersion).toBe("2024-11-05");
    const newest = await handleMcpMessage({
      jsonrpc: "2.0", id: 2, method: "initialize",
      params: { protocolVersion: "1999-01-01", capabilities: {}, clientInfo: { name: "t", version: "0" } },
    });
    expect((newest?.result as { protocolVersion: string }).protocolVersion).toBe("2025-06-18");
  });

  test("tools/list carries the generated stage registry with tiers, never-tier unlisted", async () => {
    const listed = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const tools = (
      listed?.result as {
        tools: { name: string; confirmationTier: string; inputSchema: { required: string[] } }[];
      }
    ).tools;
    expect(tools.map((t) => t.name)).toEqual([
      "readJob", "classify", "plan", "toolpaths", "verify",
      "inspectJob", "geometry", "guides", "gcode", "rerun",
    ]);
    expect(tools[0]!.inputSchema.required).toEqual(["jobDir"]);
    expect(tools.find((t) => t.name === "plan")!.confirmationTier).toBe("confirm");
    expect(tools.find((t) => t.name === "classify")!.confirmationTier).toBe("auto");
  });

  test("readJob returns structured state; missing job is a named tool error, server stays up", async () => {
    const dir = syntheticJobDir();
    const ok = await handleMcpMessage({
      jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "readJob", arguments: { jobDir: dir } },
    });
    const okResult = ok?.result as { isError: boolean; structuredContent: { job_id: string } };
    expect(okResult.isError).toBe(false);
    expect(okResult.structuredContent.job_id).toBe("synthetic");
    expect(readJobSummary(dir).job_id).toBe("synthetic");

    const missing = await handleMcpMessage({
      jsonrpc: "2.0", id: 2, method: "tools/call",
      params: { name: "readJob", arguments: { jobDir: join(dir, "nope") } },
    });
    const missingResult = missing?.result as {
      isError: boolean;
      structuredContent: { error: string };
    };
    expect(missingResult.isError).toBe(true);
    expect(missingResult.structuredContent.error).toBe("job_not_found");

    const badArgs = await handleMcpMessage({
      jsonrpc: "2.0", id: 3, method: "tools/call",
      params: { name: "readJob", arguments: {} },
    });
    expect((badArgs?.result as { structuredContent: { error: string } }).structuredContent.error).toBe("usage_error");

    // Still alive after both failures.
    expect((await handleMcpMessage({ jsonrpc: "2.0", id: 4, method: "ping" }))?.result).toEqual({});
  });

  test("unknown tool/method and malformed frames are JSON-RPC errors; notifications are silent", async () => {
    expect(
      (await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "nope" } }))?.error?.code,
    ).toBe(-32602);
    expect((await handleMcpMessage({ jsonrpc: "2.0", id: 2, method: "nope/nope" }))?.error?.code).toBe(-32601);
    expect((await handleMcpText("{not json"))?.error?.code).toBe(-32700);
    expect(await handleMcpMessage({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();
  });
});

describe("MCP streamable HTTP handler", () => {
  test("POST answers, notification 202, GET 405, foreign Origin 403, healthz ok", async () => {
    const post = await mcpHttpHandler(
      new Request("http://127.0.0.1/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
    );
    expect(post.status).toBe(200);
    const body = (await post.json()) as { result: { tools: { name: string }[] } };
    expect(body.result.tools[0]!.name).toBe("readJob");

    const notification = await mcpHttpHandler(
      new Request("http://127.0.0.1/mcp", {
        method: "POST",
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      }),
    );
    expect(notification.status).toBe(202);

    expect((await mcpHttpHandler(new Request("http://127.0.0.1/mcp"))).status).toBe(405);
    expect(
      (
        await mcpHttpHandler(
          new Request("http://127.0.0.1/mcp", {
            method: "POST",
            headers: { origin: "https://evil.example" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
          }),
        )
      ).status,
    ).toBe(403);
    expect((await mcpHttpHandler(new Request("http://127.0.0.1/healthz"))).status).toBe(200);
  });
});
