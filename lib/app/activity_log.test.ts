// V5.11a MCP activity log — hostile/unit leg (v428activitylog).
// The bench e2e leg is mcp_activity_e2e.test.ts; these pin the
// edges an agent client will hit, on synthetic job dirs:
//   - refused never-tier / unconfirmed / malformed / unknown
//     calls are recorded as refusals by name, and nothing is
//     written to job state (job.json byte-identical);
//   - a job with no activity has no log file and no `activity`
//     key in the readJob summary (byte-equal pins unmoved);
//   - concurrent sessions interleave without corrupting lines:
//     every entry present, seq contiguous in file order;
//   - a corrupt/truncated last line is tolerated by name
//     (activity_log_corrupt in the summary), never a crash, and
//     the next append lands on its own line after it;
//   - classify on a job's embedded inputs/input.step logs to
//     that job even when the stage itself fails by name;
//   - a plan/rerun swap into an existing job dir preserves the
//     prior activity log byte-for-byte;
//   - the setup packet surfaces the log summary/pointer when
//     present and omits it entirely when absent.

import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { collectOutputs, swapIntoPlace } from "./assemble.ts";
import { McpServerCore, readJobSummary } from "./mcp.ts";
import { emitSetupSheets } from "./setup_sheet.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = process.env.TMPDIR ?? join(REPO, "..", "tmp-scratch");
const BENCH_JOB = join(REPO, "docs-v4", "bench", "runs", "jobs", "container");
const HAVE_BENCH = existsSync(join(BENCH_JOB, "job.json"));
const SKIP = HAVE_BENCH ? "" : " (bench container fixture absent — copy it in read-only)";

type Obj = Record<string, any>;

function syntheticJobDir(): string {
  mkdirSync(SCRATCH, { recursive: true });
  const dir = mkdtempSync(join(SCRATCH, "activity-unit-job-"));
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

function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function readEntries(jobDir: string): Obj[] {
  const bytes = readFileSync(join(jobDir, "activity.jsonl"), "utf-8");
  return bytes.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Obj);
}

let nextId = 1;
async function initialize(core: McpServerCore, clientName = "activity-test"): Promise<string> {
  const outcome = await core.handle({
    jsonrpc: "2.0",
    id: nextId++,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: clientName, version: "1" },
    },
  });
  expect(outcome.response?.error).toBeUndefined();
  return (outcome.response!.result as Obj).sessionId as string;
}

async function callTool(
  core: McpServerCore,
  sessionId: string,
  name: string,
  args: Obj,
): Promise<Obj> {
  const outcome = await core.handle({
    jsonrpc: "2.0",
    id: nextId++,
    method: "tools/call",
    params: { name, arguments: args, _meta: { sessionId } },
  });
  return outcome.response as Obj;
}

function structured(response: Obj): Obj {
  return (response.result as Obj).structuredContent as Obj;
}

describe("V5.11a activity log hostile/unit", () => {
  test("refusals recorded by name in order; job state untouched; no-activity pin unmoved", async () => {
    const dir = syntheticJobDir();
    try {
      // No activity: no file, no summary key.
      expect(existsSync(join(dir, "activity.jsonl"))).toBe(false);
      expect("activity" in (readJobSummary(dir) as Obj)).toBe(false);
      const jobSha = sha256File(join(dir, "job.json"));

      const core = new McpServerCore();
      const sessionId = await initialize(core);
      const read = await callTool(core, sessionId, "readJob", { jobDir: dir });
      expect(structured(read).activity?.entries).toBe(1);
      // Byte-equal the direct-library summary after the call.
      expect(JSON.stringify(structured(read))).toBe(JSON.stringify(readJobSummary(dir)));

      const unconfirmed = await callTool(core, sessionId, "toolpaths", { jobDir: dir });
      expect(structured(unconfirmed).error).toBe("confirmation_required");
      const never = await callTool(core, sessionId, "serve", { jobDir: dir });
      expect(structured(never).error).toBe("tool_never_allowed");
      const unknown = await callTool(core, sessionId, "frobnicate", { jobDir: dir });
      expect(unknown.error?.code).toBe(-32602);
      const malformed = await callTool(core, sessionId, "readJob", { jobDir: dir, bogus: 1 });
      expect(structured(malformed).error).toBe("usage_error");

      // Nothing written to job state by any of it.
      expect(sha256File(join(dir, "job.json"))).toBe(jobSha);

      const entries = readEntries(dir);
      expect(entries.map((e) => e.tool)).toEqual([
        "readJob",
        "toolpaths",
        "serve",
        "frobnicate",
        "readJob",
      ]);
      expect(entries.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
      expect(entries.map((e) => e.tier)).toEqual(["auto", "confirm", "never", null, "auto"]);
      expect(entries.map((e) => e.outcome)).toEqual([
        "ok",
        "refused",
        "refused",
        "refused",
        "refused",
      ]);
      expect(entries.map((e) => e.error)).toEqual([
        null,
        "confirmation_required",
        "tool_never_allowed",
        "unknown_tool",
        "usage_error",
      ]);
      for (const entry of entries) {
        expect(entry.v).toBe(1);
        expect(entry.session_id).toBe(sessionId);
        expect(entry.client).toEqual({ name: "activity-test", version: "1" });
        expect(Number.isNaN(Date.parse(entry.ts))).toBe(false);
      }
      expect(entries[1]!.arguments).toEqual({ jobDir: dir });

      const summary = readJobSummary(dir) as Obj;
      expect(summary.activity).toMatchObject({
        file: "activity.jsonl",
        entries: 5,
        last_seq: 5,
        last_tool: "readJob",
        last_outcome: "refused",
        last_error: "usage_error",
        corrupt_lines: 0,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("concurrent sessions interleave intact: all entries, seq contiguous in file order", async () => {
    const dir = syntheticJobDir();
    try {
      const core = new McpServerCore();
      const a = await initialize(core, "agent-a");
      const b = await initialize(core, "agent-b");
      const calls: Promise<Obj>[] = [];
      for (let i = 0; i < 10; i++) {
        calls.push(callTool(core, a, "readJob", { jobDir: dir }));
        calls.push(callTool(core, b, "toolpaths", { jobDir: dir }));
      }
      await Promise.all(calls);
      const entries = readEntries(dir);
      expect(entries).toHaveLength(20);
      expect(entries.map((e) => e.seq)).toEqual(
        Array.from({ length: 20 }, (_, i) => i + 1),
      );
      expect(new Set(entries.map((e) => e.session_id))).toEqual(new Set([a, b]));
      expect(entries.filter((e) => e.outcome === "ok")).toHaveLength(10);
      expect(entries.filter((e) => e.error === "confirmation_required")).toHaveLength(10);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("corrupt/truncated last line tolerated by name; next append on its own line", async () => {
    const dir = syntheticJobDir();
    try {
      const seed = {
        v: 1,
        seq: 1,
        ts: "2026-12-23T00:00:00.000Z",
        session_id: "seed-session",
        client: { name: "seed", version: "0" },
        tool: "readJob",
        tier: "auto",
        outcome: "ok",
        error: null,
        duration_ms: 1,
        arguments: { jobDir: dir },
      };
      const truncated = '{"v":1,"seq":2,"tool":"pla';
      writeFileSync(join(dir, "activity.jsonl"), `${JSON.stringify(seed)}\n${truncated}`);

      const core = new McpServerCore();
      const sessionId = await initialize(core);
      const read = await callTool(core, sessionId, "readJob", { jobDir: dir });
      expect(structured(read).job_id).toBe("synthetic");
      expect(structured(read).activity).toMatchObject({
        entries: 2,
        corrupt_lines: 1,
        error: "activity_log_corrupt",
        last_tool: "readJob",
      });

      const lines = readFileSync(join(dir, "activity.jsonl"), "utf-8").split("\n");
      expect(lines[1]).toBe(truncated);
      const appended = JSON.parse(lines[2]!) as Obj;
      expect(appended.tool).toBe("readJob");
      expect(appended.seq).toBe(3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("classify on embedded inputs/input.step logs to that job, failure named", async () => {
    const dir = syntheticJobDir();
    try {
      mkdirSync(join(dir, "inputs"), { recursive: true });
      const core = new McpServerCore();
      const sessionId = await initialize(core);
      const res = await callTool(core, sessionId, "classify", {
        step: join(dir, "inputs", "input.step"),
        auto: true,
      });
      expect(structured(res).error).toBe("step_file_not_found");
      const entries = readEntries(dir);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        tool: "classify",
        tier: "auto",
        outcome: "error",
        error: "step_file_not_found",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("swap into an existing job dir preserves the activity log byte-for-byte", () => {
    const dir = syntheticJobDir();
    const tmp = mkdtempSync(join(SCRATCH, "activity-swap-tmp-"));
    try {
      const logBytes = '{"v":1,"seq":1,"tool":"readJob"}\n{"v":1,"seq":2,"tool":"plan"}\n';
      writeFileSync(join(dir, "activity.jsonl"), logBytes);
      writeFileSync(join(tmp, "job.json"), JSON.stringify({ job_version: 3, job_id: "new" }));
      swapIntoPlace(tmp, dir);
      expect(readFileSync(join(dir, "activity.jsonl"), "utf-8")).toBe(logBytes);
      expect(JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")).job_id).toBe("new");
      // The log is not a stage output: outputs collection
      // never hashes it into job.json (the hash would stale
      // on the next tool call).
      expect(collectOutputs(dir).map((o) => o.file)).not.toContain("activity.jsonl");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test.skipIf(!HAVE_BENCH)(
    `setup packet surfaces activity summary when present, omits when absent${SKIP}`,
    () => {
      mkdirSync(SCRATCH, { recursive: true });
      const wrapper = mkdtempSync(join(SCRATCH, "activity-setup-"));
      const dir = join(wrapper, "job");
      cpSync(BENCH_JOB, dir, {
        recursive: true,
        filter: (src) => !src.startsWith(join(BENCH_JOB, "sim")),
      });
      try {
        emitSetupSheets(dir, ["gcode/container-masso-mm.nc"]);
        const packetPath = join(dir, "gcode", "container-masso-mm.setup.json");
        const bare = JSON.parse(readFileSync(packetPath, "utf-8")) as Obj;
        expect("activity_log" in bare).toBe(false);

        writeFileSync(
          join(dir, "activity.jsonl"),
          `${JSON.stringify({
            v: 1,
            seq: 1,
            ts: "2026-12-23T00:00:00.000Z",
            session_id: "seed-session",
            client: { name: "seed", version: "0" },
            tool: "gcode",
            tier: "confirm",
            outcome: "ok",
            error: null,
            duration_ms: 5,
            arguments: { jobDir: dir, confirm: true },
          })}\n`,
        );
        emitSetupSheets(dir, ["gcode/container-masso-mm.nc"]);
        const packet = JSON.parse(readFileSync(packetPath, "utf-8")) as Obj;
        expect(packet.activity_log).toMatchObject({
          file: "activity.jsonl",
          entries: 1,
          last_seq: 1,
          last_tool: "gcode",
          last_outcome: "ok",
          corrupt_lines: 0,
        });
        const md = readFileSync(join(dir, "gcode", "container-masso-mm.setup.md"), "utf-8");
        expect(md).toContain("activity.jsonl");
      } finally {
        rmSync(wrapper, { recursive: true, force: true });
      }
    },
    120_000,
  );
});
