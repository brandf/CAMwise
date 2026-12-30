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
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mcpToolDescriptors } from "./libtools.ts";
import { pageToolDescriptors } from "./page_tools.ts";
import { highlightToolDescriptors } from "./highlight_tool.ts";
import { collabToolDescriptors } from "./collab_tools.ts";
import {
  createMcpHttpHandler,
  isLoopbackHost,
  McpServerCore,
  readJobSummary,
  startMcpHttpServer,
  summarizeStageResult,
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
      parts: [{
        name: "Widget", label: "Widget", footprint_mm: [10, 10],
        height_mm: 5, holes: [], pocket_count: 1, x_mm: 0, y_mm: 0,
      }],
      layers: [{ layer: "POCKET_D6.00", operation: "pocket", part: "Widget" }],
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
      ...highlightToolDescriptors(), ...collabToolDescriptors()]));
    expect(tools.map((t) => t.name)).toEqual([
      "readJob", "classify", "plan", "toolpaths", "verify", "validateJob",
      "inspectJob", "geometry", "guides", "gcode", "rerun", "editDesignProgram",
      "sendDesignToJobPrep",
      "pageState", "pageNavigate", "pageSetField", "pageTrigger",
      "highlight",
      "openJob", "listAnchors", "listThreads", "createThread",
      "replyThread", "resolveThread", "simVerify",
    ]);
    // verify is schema validation only and says so, pointing
    // at simVerify for the real simulation verdicts; the
    // validateJob alias carries the honest name.
    const verify = tools.find((t) => t.name === "verify")!;
    expect(verify.description).toContain("schema");
    expect(verify.description).toContain("simVerify");
    expect(tools.find((t) => t.name === "validateJob")!.confirmationTier)
      .toBe("auto");
    // Collaboration tiers: discussion/pointing auto (threads
    // write threads.json only, the highlight precedent);
    // simVerify writes sim/validation stamps, confirm-tier.
    for (const name of ["openJob", "listAnchors", "listThreads",
      "createThread", "replyThread", "resolveThread"]) {
      expect(tools.find((t) => t.name === name)!.confirmationTier).toBe("auto");
    }
    expect(tools.find((t) => t.name === "simVerify")!.confirmationTier)
      .toBe("confirm");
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

describe("MCP response summary (v429mcpresponsesummary)", () => {
  // Ship blocker (b), Dec 29 live session: confirm-tier calls
  // returned the full job.json duplicated as text +
  // structuredContent (~150 KB structured, ~330-349 KB wire on
  // the bench container chain plan/toolpaths/guides/gcode;
  // inspectJob 346,896 wire bytes, geometry 33,912, readJob
  // 3,737 with its summary duplicated). The agent needs the
  // readJob-style summary + pointers, bounded <8 KB wire for a
  // bench-scale job; full state stays in job.json / readJob.
  function largeJobDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "camwise-mcp-test-large-job-"));
    const moves = Array.from({ length: 500 }, (_, i) => ({
      x: i * 0.5, y: i * 0.25, z: -1, feed: 800,
    }));
    writeFileSync(
      join(dir, "job.json"),
      JSON.stringify({
        job_version: 3,
        job_id: "large-synthetic",
        cli_version: "2.0.0",
        created_at: "2026-12-23T00:00:00Z",
        source_step: "part.step",
        units: "mm",
        z_zero: "top",
        material: null,
        suggested_material: null,
        parts: [{
          name: "P01", label: "P01", footprint_mm: [100, 80],
          height_mm: 12, holes: moves, pocket_count: 1,
          x_mm: 10, y_mm: 10,
        }],
        layers: [
          { layer: "P01__POCKET", operation: "pocket" },
          { layer: "P01__PROFILE_THRU", operation: "profile" },
        ],
        layout: [{}],
        sheets: [{}],
        spacing: null,
        tool_plan: { chosen: "A", error: null, plans: [{ blob: "x".repeat(20000) }] },
        toolpaths: {
          plan: "A",
          stats: { operations: 12, moves: 6000, rapid: 80, feed: 5900, arc: 20 },
          skipped: [],
          operations: Array.from({ length: 12 }, (_, i) => ({
            layer: `L${i}`, operation: "pocket", moves,
          })),
        },
        workholding: { clamps: [], recommendation: "none" },
        config_snapshot: { blob: "y".repeat(50000) },
        gcode: [{ file: "gcode/x.nc", verified: true }],
        sim: null,
        validation: null,
        flags: [],
        cut_order: ["P01__POCKET", "P01__PROFILE_THRU"],
        outputs: [{ file: "job.json", sha256: "0".repeat(64) }],
      }),
    );
    return dir;
  }

  test("inspectJob returns a bounded summary + pointers, not the job.json dump duplicated as text", async () => {
    const core = new McpServerCore();
    const init = await initialize(core);
    const dir = largeJobDir();
    const outcome = await core.handle({
      jsonrpc: "2.0", id: 2, method: "tools/call",
      params: withSession(init.sessionId, {
        name: "inspectJob", arguments: { jobDir: dir },
      }),
    });
    const wire = JSON.stringify(outcome.response);
    const result = outcome.response?.result as {
      isError: boolean;
      content: { type: string; text: string }[];
      structuredContent: Obj;
    };
    expect(result.isError).toBe(false);
    expect(Buffer.byteLength(wire)).toBeLessThan(8192);
    expect(result.structuredContent.ok).toBe(true);
    expect(result.structuredContent.tool).toBe("inspectJob");
    expect(result.structuredContent.job.job_id).toBe("large-synthetic");
    expect(result.structuredContent.job.job_dir).toBe(dir);
    expect(result.structuredContent.job.layers.count).toBe(2);
    expect(result.structuredContent.job.stages.toolpaths).toBe(true);
    // No dump sections ride along.
    expect(result.structuredContent.job.toolpaths).toBeUndefined();
    expect(result.structuredContent.job.config_snapshot).toBeUndefined();
    expect(JSON.stringify(result.structuredContent.next_steps)).toContain("readJob");
    // Text content is a short pointer line, not a second copy.
    expect(result.content[0]!.text.length).toBeLessThan(512);
    expect(result.content[0]!.text).toContain("inspectJob");
    expect(result.content[0]!.text.startsWith("{")).toBe(false);
  });

  test("readJob text content is a short pointer, not the summary duplicated", async () => {
    const core = new McpServerCore();
    const init = await initialize(core);
    const dir = largeJobDir();
    const outcome = await core.handle({
      jsonrpc: "2.0", id: 2, method: "tools/call",
      params: withSession(init.sessionId, {
        name: "readJob", arguments: { jobDir: dir },
      }),
    });
    const result = outcome.response?.result as {
      isError: boolean;
      content: { type: string; text: string }[];
      structuredContent: Obj;
    };
    expect(result.isError).toBe(false);
    expect(result.structuredContent.job_id).toBe("large-synthetic");
    expect(result.content[0]!.text.length).toBeLessThan(512);
    expect(result.content[0]!.text).toContain("readJob");
    expect(result.content[0]!.text.startsWith("{")).toBe(false);
  });

  test("summarizeStageResult: every stage shape compacts, extras kept, lists capped with totals", () => {
    const blob = "z".repeat(60000);
    const fullJob = {
      job_id: "j1", job_dir: "/jobs/j1", job_version: 3,
      cli_version: "2", created_at: "t", source_step: "p.step",
      units: "mm", z_zero: "top", material: null, suggested_material: null,
      parts: [{ name: "P01", label: "P01", footprint_mm: [10, 10], height_mm: 5, holes: [blob], pocket_count: 1, x_mm: 0, y_mm: 0 }],
      layers: [{ layer: "POCKET", operation: "pocket" }],
      layout: [{}], sheets: [{}], spacing: {},
      tool_plan: { chosen: "A", error: null, plans: [blob] },
      toolpaths: {
        plan: "A",
        stats: { operations: 2, moves: 100, rapid: 5, feed: 90, arc: 5 },
        skipped: Array.from({ length: 25 }, (_, i) => ({
          layer: "POCKET", loop: i, reason: "tool_too_large", detail: blob,
        })),
        operations: [{ layer: "POCKET", moves: [blob], tear_out_risks: [{}, {}] }],
      },
      workholding: {
        recommendation: blob,
        clamps: Array.from({ length: 20 }, (_, i) => ({
          clamp_id: `c${i}`, method: "t_track_clamp", x_mm: i, y_mm: 6,
          slot: "x-axis slot", reason: blob,
          force_check: { status: "unproven", required_hold_down_n: 30, note: blob },
        })),
        balance: { verdict: "unproven", note: blob, required_hold_down_max_n: 30, worst_cut: { force_n: 2, x_mm: 1, y_mm: 2, layer: "POCKET" } },
        alternatives: [{}, {}],
      },
      config_snapshot: { blob },
      gcode: [{ file: "gcode/j1.nc", verified: true }],
      flags: Array.from({ length: 20 }, () => blob),
      cut_order: ["POCKET"],
      outputs: [{ file: "job.json", sha256: blob }],
      excluded_parts: [{ part: "P02", reason: blob }],
    };
    const bounded = (v: unknown) =>
      expect(Buffer.byteLength(JSON.stringify(v))).toBeLessThan(8192);

    const plan = summarizeStageResult("plan", { ok: true, job: fullJob }) as Obj;
    bounded(plan);
    expect(plan.job.job_id).toBe("j1");
    expect(plan.job.truncated.flags).toBe(20);
    expect(plan.excluded_parts[0].part).toBe("P02");
    expect(JSON.stringify(plan)).not.toContain(blob);

    const toolpaths = summarizeStageResult("toolpaths", { ok: true, job: fullJob }) as Obj;
    bounded(toolpaths);
    expect(toolpaths.toolpaths.moves).toBe(100);
    expect(toolpaths.toolpaths.skipped).toHaveLength(10);
    expect(toolpaths.toolpaths.skipped_total).toBe(25);
    expect(toolpaths.toolpaths.tear_out_risks).toBe(2);

    const guides = summarizeStageResult("guides", { ok: true, job: fullJob }) as Obj;
    bounded(guides);
    expect(guides.workholding.clamps).toHaveLength(16);
    expect(guides.workholding.clamp_count).toBe(20);
    expect(guides.workholding.balance_verdict).toBe("unproven");
    expect(guides.workholding.clamps[0].force_status).toBe("unproven");

    const gcode = summarizeStageResult("gcode", {
      ok: true, job: fullJob,
      gcode: { file: "gcode/j1.nc", post_id: "masso-mm", verified: true, sha256: "a".repeat(64) },
      gcodes: [{ file: "gcode/j1.nc", post_id: "masso-mm", verified: true, sha256: "a".repeat(64) }],
      roundtrip: { mismatched: 0, columns: 10, maxCluster: 0, maxDiffMm: 0, toleranceMm: 0.1, blob },
      posted: { lines: 500, moves: 100, tools: [{ id: "T1", blob }] },
      setup_sheets: [{ file: "gcode/j1.setup.json", markdown_file: "gcode/j1.setup.md" }],
    }) as Obj;
    bounded(gcode);
    expect(gcode.gcode[0].verified).toBe(true);
    expect(gcode.roundtrip.mismatched).toBe(0);
    expect(gcode.posted).toEqual({ lines: 500, moves: 100, tools: ["T1"] });
    expect(gcode.setup_sheets[0].markdown_file).toContain(".md");

    const classify = summarizeStageResult("classify", {
      ok: true,
      job: {
        command: "check", source_step: "p.step", path: "multi",
        parts: [{ label: "P01", layers: 2, holes: 1, pockets: 1, flags: 1, flag_text: [blob] }],
        totals: { layers: 2, holes: 1, pockets: 1, flags: 1 },
      },
    }) as Obj;
    bounded(classify);
    expect(classify.classification.totals.layers).toBe(2);
    expect(classify.job).toBeUndefined();

    const dxf = summarizeStageResult("plan", {
      ok: true,
      job: { command: "plan", mode: "dxf", job_dir: "/jobs/d", layers: 3, holes: 1, pockets: 1, flags: 0, dxf: "/jobs/d/p.dxf", source_step: "p.step" },
    }) as Obj;
    expect(dxf.dxf.layers).toBe(3);
    expect(dxf.job).toBeUndefined();

    const verify = summarizeStageResult("verify", {
      ok: true, job_version: 3, has_toolpaths: true,
      checks: [
        { name: "a", ok: true },
        ...Array.from({ length: 30 }, (_, i) => ({ name: `f${i}`, ok: false, detail: blob })),
      ],
    }) as Obj;
    bounded(verify);
    expect(verify.validation.checks_total).toBe(31);
    expect(verify.validation.checks_passed).toBe(1);
    expect(verify.validation.checks_failed).toHaveLength(20);
    expect(verify.validation.checks_failed_total).toBe(30);

    const geometry = summarizeStageResult("geometry", {
      ok: true, job_id: "j1", dxf: "j1.dxf", bounds: { x: [0, 10] },
      layers: [{ layer: "POCKET", z_top_mm: 5, z_bottom_mm: 0, loops: [[blob], [blob]] }],
    }) as Obj;
    bounded(geometry);
    expect(geometry.geometry.layers[0].loop_count).toBe(2);
    expect(JSON.stringify(geometry)).not.toContain(blob);

    // Hostile: non-ok / unknown payloads never pass a dump through.
    const failed = summarizeStageResult("plan", { ok: false, error: "x", message: blob }) as Obj;
    bounded(failed);
    expect(failed.error).toBe("x");
    const unknown = summarizeStageResult("futureStage", { ok: true, blob }) as Obj;
    bounded(unknown);
    expect(unknown.result_keys).toEqual(["ok", "blob"]);
    expect(JSON.stringify(unknown)).not.toContain(blob);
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

// v429mcptools: Dec 29 live session — threads/anchors had no
// MCP tool (undocumented HTTP only), verify oversold schema
// validation, no sim-verify or open-job tool. These legs pin
// the collaboration tools wrapping the existing stores.
describe("MCP collaboration tools (v429mcptools)", () => {
  async function session() {
    const core = new McpServerCore();
    const init = await initialize(core);
    let id = 10;
    const call = async (name: string, args: Obj = {}) => {
      const out = await core.handle({
        jsonrpc: "2.0", id: id++, method: "tools/call",
        params: withSession(init.sessionId, { name, arguments: args }),
      });
      const r = out.response?.result as Obj | undefined;
      return {
        rpcError: out.response?.error,
        isError: r?.isError as boolean,
        structured: r?.structuredContent as Obj,
      };
    };
    return { core, call };
  }

  test("listAnchors + thread create/list/reply/resolve wrap the anchor store", async () => {
    const { call } = await session();
    const dir = syntheticJobDir();

    const anchors = await call("listAnchors", { jobDir: dir });
    expect(anchors.isError).toBe(false);
    const ids = (anchors.structured.anchors as Obj[]).map((a) => a.id);
    expect(ids).toContain("part/Widget");
    expect(ids).toContain("pocket/POCKET_D6.00");
    expect(ids).toContain("control/run-form");

    const created = await call("createThread", {
      jobDir: dir, anchorId: "pocket/POCKET_D6.00",
      author: "agent", body: "is this pocket deep enough?",
    });
    expect(created.isError).toBe(false);
    const threadId = created.structured.thread.id as string;
    expect(created.structured.thread.anchor_status).toBe("anchored");

    const replied = await call("replyThread", {
      jobDir: dir, threadId, author: "brandon", body: "yes, 5mm floor",
    });
    expect(replied.isError).toBe(false);
    expect(replied.structured.thread.messages).toHaveLength(2);

    const listed = await call("listThreads", { jobDir: dir });
    expect(listed.isError).toBe(false);
    expect(listed.structured.threads).toHaveLength(1);
    expect(listed.structured.threads[0].id).toBe(threadId);

    const resolved = await call("resolveThread", {
      jobDir: dir, threadId, resolved: true, author: "agent",
    });
    expect(resolved.isError).toBe(false);
    expect(resolved.structured.thread.status).toBe("resolved");

    // Hostile: named refusals, nothing written.
    const badAnchor = await call("createThread", {
      jobDir: dir, anchorId: "pocket/NOPE", body: "x",
    });
    expect(badAnchor.structured.error).toBe("anchor_unknown");
    const badThread = await call("replyThread", {
      jobDir: dir, threadId: "thread-999", body: "x",
    });
    expect(badThread.structured.error).toBe("thread_not_found");
    const emptyBody = await call("createThread", {
      jobDir: dir, anchorId: "part/Widget", body: "   ",
    });
    expect(emptyBody.structured.error).toBe("thread_body_required");
    const again = await call("resolveThread", {
      jobDir: dir, threadId, resolved: true,
    });
    expect(again.structured.error).toBe("thread_already_resolved");
    const after = await call("listThreads", { jobDir: dir });
    expect(after.structured.threads).toHaveLength(1);
    expect(after.structured.threads[0].messages).toHaveLength(2);
  });

  test("openJob by dir and by home job id binds the session default job", async () => {
    const { call } = await session();
    const dir = syntheticJobDir();

    // No job named and none open: usage_error naming openJob.
    const unbound = await call("listThreads", {});
    expect(unbound.structured.error).toBe("usage_error");
    expect(unbound.structured.message).toContain("openJob");

    const opened = await call("openJob", { jobDir: dir });
    expect(opened.isError).toBe(false);
    expect(opened.structured.job_id).toBe("synthetic");
    expect(opened.structured.job_dir).toBe(dir);
    expect(opened.structured.anchors).toBeGreaterThan(0);

    // Session default: jobDir now optional for collab tools.
    const threads = await call("listThreads", {});
    expect(threads.isError).toBe(false);
    expect(threads.structured.job_dir).toBe(dir);

    // By id under <MLDXF_HOME>/jobs; traversal refused by name.
    const home = mkdtempSync(join(tmpdir(), "camwise-mcp-home-"));
    const jobHome = join(home, "jobs", "synthetic");
    mkdirSync(jobHome, { recursive: true });
    cpSync(join(dir, "job.json"), join(jobHome, "job.json"));
    const prior = process.env.MLDXF_HOME;
    process.env.MLDXF_HOME = home;
    try {
      const byId = await call("openJob", { jobId: "synthetic" });
      expect(byId.isError).toBe(false);
      expect(byId.structured.job_dir).toBe(jobHome);
      expect(byId.structured.panel_hash).toBe("#job=synthetic");
      const traversal = await call("openJob", { jobId: "../synthetic" });
      expect(traversal.isError).toBe(true);
      expect(["usage_error", "job_not_found"])
        .toContain(traversal.structured.error);
      const missing = await call("openJob", { jobId: "nope" });
      expect(missing.structured.error).toBe("job_not_found");
    } finally {
      if (prior === undefined) delete process.env.MLDXF_HOME;
      else process.env.MLDXF_HOME = prior;
    }
  });

  test("simVerify is confirm-tier; unconfirmed writes nothing", async () => {
    const { call } = await session();
    const dir = syntheticJobDir();
    const unconfirmed = await call("simVerify", { jobDir: dir });
    expect(unconfirmed.structured.error).toBe("confirmation_required");
    expect(existsSync(join(dir, "sim"))).toBe(false);
  });

  // Bench legs: fixture copied in read-only for proof, absent
  // = named skip. Verdicts must match the CLI sim --verify
  // adjudication, gouge/stock named per part, never green.
  const REPO = join(import.meta.dir, "..", "..");
  const bench = (name: string) =>
    join(REPO, "docs-v4", "bench", "runs", "jobs", name);
  const haveBench = (name: string) =>
    existsSync(join(bench(name), "job.json"));

  async function simVerifyBench(name: string) {
    const scratch = process.env.TMPDIR ?? join(REPO, "..", "tmp-scratch");
    mkdirSync(scratch, { recursive: true });
    const dir = mkdtempSync(join(scratch, `mcptools-${name}-`));
    cpSync(bench(name), dir, {
      recursive: true,
      filter: (src) => !src.startsWith(join(bench(name), "sim")),
    });
    const stateDir = mkdtempSync(join(scratch, "mcptools-state-"));
    const priorState = process.env.CAMWISE_AGENT_STATE_DIR;
    const priorHome = process.env.MLDXF_HOME;
    process.env.CAMWISE_AGENT_STATE_DIR = stateDir;
    const benchHome = join(bench(name), "..", "..", "home");
    if (existsSync(benchHome)) process.env.MLDXF_HOME = benchHome;
    const approvals = join(stateDir, "agent-approvals");
    const timer = setInterval(() => {
      let names: string[] = [];
      try { names = readdirSync(approvals); } catch { return; }
      for (const n of names) {
        if (!n.endsWith(".request.json")) continue;
        try {
          const req = JSON.parse(readFileSync(join(approvals, n), "utf-8"));
          const decision = join(approvals, `${req.id}.decision.json`);
          if (!existsSync(decision)) {
            writeFileSync(decision, JSON.stringify({
              id: req.id, decision: "approve", binding: req.binding,
              tool: req.tool, session_id: req.session_id,
              decided_at: new Date().toISOString(), decided_by: "panel",
            }) + "\n");
          }
        } catch { /* mid-write; next tick */ }
      }
    }, 100);
    try {
      const { call } = await session();
      return await call("simVerify", { jobDir: dir, confirm: true });
    } finally {
      clearInterval(timer);
      if (priorState === undefined) delete process.env.CAMWISE_AGENT_STATE_DIR;
      else process.env.CAMWISE_AGENT_STATE_DIR = priorState;
      if (priorHome === undefined) delete process.env.MLDXF_HOME;
      else process.env.MLDXF_HOME = priorHome;
    }
  }

  // Adjudicated by CLI sim --verify on scratch copies
  // (v429mcptools M2): container fails clamp_collision with
  // P02 stock_extra_above; machined fails stock_oopsie with
  // extra volume named. simVerify must match that state
  // structured — named verdicts, never green, never bare.
  test.skipIf(!haveBench("container"))(
    "simVerify bench container matches CLI adjudication: clamp_collision + stock_extra_above named",
    async () => {
      const out = await simVerifyBench("container");
      expect(out.isError).toBe(true);
      expect(out.structured.error).toBe("clamp_collision");
      expect(out.structured.verdict).toBe("fail");
      expect(out.structured.clamp_collision).toBe("fail");
      expect(out.structured.stock.verdict).toBe("fail");
      const p02 = out.structured.stock.parts
        .find((part: Obj) => part.part === "P02_P02");
      expect(p02.error).toBe("stock_extra_above");
      expect(p02.extra_volume_mm3).toBeGreaterThan(0);
      expect(typeof p02.oopsie_volume_mm3).toBe("number");
      expect(out.structured.sim.fingerprint).toBe(false);
    },
    600_000,
  );

  test.skipIf(!haveBench("machined"))(
    "simVerify bench machined hostile: stock_oopsie + extra volume named, not green",
    async () => {
      const out = await simVerifyBench("machined");
      expect(out.isError).toBe(true);
      expect(out.structured.error).toBe("stock_oopsie");
      expect(out.structured.verdict).toBe("fail");
      const part = out.structured.stock.parts[0];
      expect(part.error).toBe("stock_oopsie");
      expect(part.oopsie_volume_mm3).toBeGreaterThan(0);
      expect(part.extra_volume_mm3).toBeGreaterThan(0);
      expect(out.structured.sim.fingerprint).toBe(false);
    },
    600_000,
  );
});
