// V5.11a MCP activity log in the job dir — END-TO-END proof
// (v428activitylog).
//
// Verify-first on base 3a8951f9: an external MCP client session
// (probe --script, stdio) called readJob + unconfirmed
// toolpaths (refused confirmation_required) on a scratch copy
// of the bench container job and left NO durable record in the
// job dir — no activity.jsonl, nothing an agent or Brandon can
// audit or replay after a restart. The session identity
// (V5.10) and the confirmation ladder (V5.7) exist only in
// server memory and in the client's own transcript.
//
// Contract this leg pins (M2 implements it):
//   - every MCP tool call under a valid session — auto and
//     confirm tiers, refusals included — is appended in call
//     order to <jobDir>/activity.jsonl, one JSON entry per
//     line: {v, seq, ts, session_id, client, tool, tier,
//     outcome (ok|refused|error), error (named, or null),
//     duration_ms, arguments};
//   - the job dir is resolved from the call: jobDir tools log
//     there; classify logs to the job whose embedded
//     inputs/input.step it classified; plan logs to its out
//     job dir — and a plan/rerun swap into an existing job dir
//     preserves the prior log byte-for-byte (append-only
//     flight recorder, never erased by a stage rewrite);
//   - the log survives server restart byte-stable: a fresh
//     server/session appends after the existing entries, seq
//     continuing, prior bytes untouched;
//   - readJob surfaces an `activity` summary (file, entries,
//     last seq/tool/outcome/ts, corrupt line count) — absent
//     entirely for a job with no activity, so byte-equal pins
//     for untouched jobs do not move; the readJob response
//     includes its own entry, so it stays byte-equal the
//     direct-library summary read after the call.
//
// E2E LEG (Brandon Dec 23): external MCP client session on a
// scratch-copy bench container job makes ordered calls
// (readJob, classify, unconfirmed toolpaths refused, confirmed
// plan into the same job dir), kill/restart the server (fresh
// probe process = fresh server + session), readJob again; the
// activity log in the job dir shows all calls in order with
// outcomes, byte-stable across the restart. Bench fixture is
// read-only: CAMWISE_ACTIVITY_E2E_JOB_DIR when set, else the
// in-tree bench container; absent fixture = named skip, never
// a silent pass. MLDXF_HOME points at the bench home so
// classify/plan see the bench libraries.

import { describe, expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { readJobSummary } from "./mcp.ts";

const REPO = join(import.meta.dir, "..", "..");
const CLIENT_ENTRY = join(REPO, "scripts", "mcp-client-probe.ts");
const JOB_DIR =
  process.env.CAMWISE_ACTIVITY_E2E_JOB_DIR ??
  join(REPO, "docs-v4", "bench", "runs", "jobs", "container");
const BENCH_HOME =
  process.env.CAMWISE_ACTIVITY_E2E_HOME ?? join(REPO, "docs-v4", "bench", "home");
const HAVE_JOB = existsSync(join(JOB_DIR, "job.json")) && existsSync(join(JOB_DIR, "inputs", "input.step"));
const SKIP = HAVE_JOB ? "" : " (bench container fixture absent — copy it in read-only)";
const SCRATCH = process.env.TMPDIR ?? join(REPO, "..", "tmp-scratch");

type Obj = Record<string, any>;

interface CallLine {
  tool: string;
  ok: boolean;
  isError: boolean;
  structured: Obj | null;
  rpcError?: string;
}

/** Panel approver stand-in (V5.11b): confirm-tier calls block
 * for panel approval; this watcher plays the human in the
 * panel by approving each rendezvous request in the scratch
 * agent-state dir. The real panel leg is
 * server/agent_confirm_undo_e2e.test.ts. */
function startApprover(stateDir: string): () => void {
  const dir = join(stateDir, "agent-approvals");
  const timer = setInterval(() => {
    let names: string[] = [];
    try { names = readdirSync(dir); } catch { return; }
    for (const name of names) {
      if (!name.endsWith(".request.json")) continue;
      try {
        const req = JSON.parse(readFileSync(join(dir, name), "utf-8"));
        const decision = join(dir, `${req.id}.decision.json`);
        if (!existsSync(decision)) {
          writeFileSync(decision, JSON.stringify({
            id: req.id, decision: "approve", binding: req.binding,
            tool: req.tool, session_id: req.session_id,
            decided_at: new Date().toISOString(), decided_by: "panel",
          }) + "\n");
        }
      } catch { /* request mid-write; next tick */ }
    }
  }, 100);
  return () => clearInterval(timer);
}

async function runScript(
  wrapper: string,
  calls: Obj[],
): Promise<{ code: number; toolsLine: Obj | undefined; lines: CallLine[]; stderr: string }> {
  const scriptPath = join(wrapper, "mcp-script.json");
  writeFileSync(scriptPath, JSON.stringify(calls));
  const stateDir = join(wrapper, "agent-state");
  const stopApprover = startApprover(stateDir);
  const proc = Bun.spawn(
    [process.execPath, CLIENT_ENTRY, "--transport", "stdio", "--script", scriptPath, "--timeout-ms", "600000"],
    {
      cwd: REPO,
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env, TMPDIR: SCRATCH, MLDXF_HOME: BENCH_HOME,
        CAMWISE_AGENT_STATE_DIR: stateDir,
      },
    },
  );
  const stdout = await new Response(proc.stdout).text();
  const code = await proc.exited;
  stopApprover();
  const stderr = await new Response(proc.stderr).text();
  const parsed = stdout.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Obj);
  return {
    code,
    toolsLine: parsed.find((l) => l.event === "tools"),
    lines: parsed.filter((l) => typeof l.tool === "string") as CallLine[],
    stderr,
  };
}

function readLog(jobDir: string): { bytes: string; entries: Obj[] } {
  const bytes = readFileSync(join(jobDir, "activity.jsonl"), "utf-8");
  const entries = bytes.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Obj);
  return { bytes, entries };
}

describe("V5.11a MCP activity log in job dir (e2e, bench container)", () => {
  test.skipIf(!HAVE_JOB)(
    `ordered calls logged, refused named, plan preserves log, restart appends byte-stable${SKIP}`,
    async () => {
      mkdirSync(SCRATCH, { recursive: true });
      const wrapper = mkdtempSync(join(SCRATCH, "activity-e2e-"));
      const scratch = join(wrapper, "job");
      cpSync(JOB_DIR, scratch, {
        recursive: true,
        filter: (src) => !src.startsWith(join(JOB_DIR, "sim")),
      });
      try {
        const step = join(scratch, "inputs", "input.step");
        // No activity yet: no log file, no activity key.
        expect(existsSync(join(scratch, "activity.jsonl"))).toBe(false);
        expect("activity" in (readJobSummary(scratch) as Obj)).toBe(false);

        const run1 = await runScript(wrapper, [
          { name: "readJob", arguments: { jobDir: scratch } },
          { name: "classify", arguments: { step, auto: true } },
          { name: "toolpaths", arguments: { jobDir: scratch } },
          { name: "plan", arguments: { step, out: scratch, auto: true, confirm: true } },
        ]);
        expect(run1.code).toBe(0);
        expect(run1.lines).toHaveLength(4);
        const [readJob, classify, unconfirmed, plan] = run1.lines;
        expect(readJob!.ok).toBe(true);
        expect(classify!.ok).toBe(true);
        expect(unconfirmed!.ok).toBe(false);
        expect(unconfirmed!.structured?.error).toBe("confirmation_required");
        expect(plan!.ok).toBe(true);
        // The first readJob response includes its own entry.
        expect(readJob!.structured?.activity?.entries).toBe(1);
        expect(readJob!.structured?.activity?.last_tool).toBe("readJob");

        const log1 = readLog(scratch);
        expect(log1.entries).toHaveLength(4);
        expect(log1.entries.map((e) => e.tool)).toEqual([
          "readJob",
          "classify",
          "toolpaths",
          "plan",
        ]);
        expect(log1.entries.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
        expect(log1.entries.map((e) => e.tier)).toEqual(["auto", "auto", "confirm", "confirm"]);
        expect(log1.entries.map((e) => e.outcome)).toEqual(["ok", "ok", "refused", "ok"]);
        expect(log1.entries.map((e) => e.error)).toEqual([
          null,
          null,
          "confirmation_required",
          null,
        ]);
        const session1 = run1.toolsLine?.sessionId as string;
        expect(typeof session1).toBe("string");
        for (const entry of log1.entries) {
          expect(entry.v).toBe(1);
          expect(entry.session_id).toBe(session1);
          expect(entry.client.name).toBe("camwise-mcp-client-probe");
          expect(Number.isNaN(Date.parse(entry.ts))).toBe(false);
          expect(typeof entry.duration_ms).toBe("number");
          expect(entry.arguments).toBeDefined();
        }
        expect(log1.entries[3]!.arguments.confirm).toBe(true);
        const stamps = log1.entries.map((e) => Date.parse(e.ts));
        expect(stamps).toEqual([...stamps].sort((a, b) => a - b));

        // Kill/restart: a fresh probe process is a fresh server
        // and a fresh session. The prior log bytes are untouched
        // and the new call appends as seq 5 under the new session.
        const run2 = await runScript(wrapper, [
          { name: "readJob", arguments: { jobDir: scratch } },
        ]);
        expect(run2.code).toBe(0);
        expect(run2.lines).toHaveLength(1);
        const readAgain = run2.lines[0]!;
        expect(readAgain.ok).toBe(true);
        expect(readAgain.structured?.activity?.entries).toBe(5);
        expect(readAgain.structured?.activity?.last_seq).toBe(5);
        expect(readAgain.structured?.activity?.file).toBe("activity.jsonl");
        expect(readAgain.structured?.activity?.corrupt_lines).toBe(0);
        // Byte-equal the direct-library summary after the call.
        expect(JSON.stringify(readAgain.structured)).toBe(
          JSON.stringify(readJobSummary(scratch)),
        );

        const log2 = readLog(scratch);
        expect(log2.bytes.startsWith(log1.bytes)).toBe(true);
        expect(log2.entries).toHaveLength(5);
        expect(log2.entries[4]!.tool).toBe("readJob");
        expect(log2.entries[4]!.seq).toBe(5);
        expect(log2.entries[4]!.session_id).toBe(run2.toolsLine?.sessionId);
        expect(log2.entries[4]!.session_id).not.toBe(session1);
      } finally {
        rmSync(wrapper, { recursive: true, force: true });
      }
    },
    900_000,
  );
});
