// V5.7 library tools via MCP — END-TO-END proof (v428libtools).
//
// Verify-first on base 6b03b696: tools/list exposes exactly one
// tool (readJob, v428mcphello); tools/call classify answers
// JSON-RPC -32602 "unknown tool". The agent cannot run the
// library stages (classify/plan/toolpaths/verify) as tools.
//
// Contract this leg pins (M2 implements it):
//   - a generated registry over the library stage interfaces,
//     served by the existing MCP server; every listed tool
//     carries its confirmation tier (auto | confirm);
//   - structured JSON results byte-equal the direct CLI --json
//     envelope on the same job (classify/verify exactly; the
//     writing stages plan/toolpaths modulo the scratch path,
//     the created/generated timestamps each run stamps, and
//     the outputs sha256s of files embedding those timestamps
//     (part manifests/STEP headers) — named here, never
//     silently fuzzy);
//   - confirmation ladder server-enforced: confirm-tier
//     without arguments.confirm === true is refused by name
//     (confirmation_required) and writes nothing; never-tier
//     (serve) is refused by name (tool_never_allowed) in the
//     same session and is not listed;
//   - hostile: malformed args -> usage_error by name; a tool
//     on a missing job -> job_not_found, no partial writes.
//
// E2E LEG (Brandon Dec 23): an EXTERNAL MCP client process
// (scripts/mcp-client-probe.ts --script, its own bun process)
// runs classify -> plan -> toolpaths -> verify in one stdio
// session on a scratch copy of the real bench container job;
// the direct CLI (invokeCli, the --json envelope) runs the
// same stages for the byte comparison. Bench fixture is
// read-only: CAMWISE_LIBTOOLS_E2E_JOB_DIR when set, else the
// in-tree bench container; absent fixture = named skip,
// never a silent pass. MLDXF_HOME points at the bench home
// beside the fixture (../../home) so plan sees the bench
// libraries both sides.

import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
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
import { invokeCli } from "./cli.ts";

const REPO = join(import.meta.dir, "..", "..");
const CLIENT_ENTRY = join(REPO, "scripts", "mcp-client-probe.ts");
const JOB_DIR =
  process.env.CAMWISE_LIBTOOLS_E2E_JOB_DIR ??
  join(REPO, "docs-v4", "bench", "runs", "jobs", "container");
const BENCH_HOME = process.env.CAMWISE_LIBTOOLS_E2E_HOME ?? join(JOB_DIR, "..", "..", "home");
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

function scratchCopy(tag: string): string {
  mkdirSync(SCRATCH, { recursive: true });
  const dir = mkdtempSync(join(SCRATCH, `libtools-${tag}-`));
  cpSync(JOB_DIR, dir, {
    recursive: true,
    // The sim delta log is large and irrelevant here; the
    // recorded sim section in job.json is what gates read.
    filter: (src) => !src.startsWith(join(JOB_DIR, "sim")),
  });
  return dir;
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
  scratch: string,
  calls: { name: string; arguments?: Obj }[],
): Promise<{ code: number; tools: Obj[]; lines: CallLine[]; stderr: string }> {
  const scriptPath = join(scratch, "mcp-script.json");
  writeFileSync(scriptPath, JSON.stringify(calls));
  const stateDir = join(scratch, "agent-state");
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
  const toolsLine = parsed.find((l) => l.event === "tools");
  return {
    code,
    tools: (toolsLine?.tools ?? []) as Obj[],
    lines: parsed.filter((l) => typeof l.tool === "string") as CallLine[],
    stderr,
  };
}

/** Byte comparison modulo exactly the named volatiles: the
 * scratch roots (A vs B), run-stamped timestamps, and the
 * outputs hashes of files embedding those timestamps. */
function normalized(value: unknown, roots: string[]): string {
  let text = JSON.stringify(value);
  for (const root of roots) text = text.split(root).join("<SCRATCH>");
  text = text.replace(/"(created_at|generated_at)":"[^"]*"/g, '"$1":"<TS>"');
  text = text.replace(/"sha256":"[0-9a-f]{64}"/g, '"sha256":"<SHA>"');
  return text;
}

function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

describe("V5.7 library tools via MCP (e2e, bench container)", () => {
  test.skipIf(!HAVE_JOB)(
    `external client classify->plan->toolpaths->verify byte-equal CLI, ladder enforced${SKIP}`,
    async () => {
      const a = scratchCopy("a");
      const b = scratchCopy("b");
      try {
        const stepA = join(a, "inputs", "input.step");
        const plannedA = join(a, "planned");
        const plannedB = join(b, "planned");
        const missing = join(a, "no-such-job");

        const session = await runScript(a, [
          { name: "classify", arguments: { step: stepA, auto: true } },
          // Confirm-tier without confirmation: refused, no writes.
          { name: "plan", arguments: { step: stepA, out: join(a, "unconfirmed"), auto: true } },
          { name: "plan", arguments: { step: stepA, out: plannedA, auto: true, confirm: true } },
          { name: "toolpaths", arguments: { jobDir: plannedA, confirm: true } },
          { name: "verify", arguments: { jobDir: plannedA } },
          // Never-tier, same session: refused by name.
          { name: "serve", arguments: {} },
          // Hostile: malformed args, missing job.
          { name: "classify", arguments: { step: 123 } },
          { name: "verify", arguments: { jobDir: missing } },
        ]);
        expect(session.stderr).not.toContain("error:");
        expect(session.code).toBe(0);

        // Registry: stage tools listed with tiers; never-tier absent.
        const byName = new Map(session.tools.map((t) => [t.name as string, t]));
        for (const name of ["readJob", "classify", "plan", "toolpaths", "verify"]) {
          expect(byName.has(name)).toBe(true);
        }
        expect(byName.get("classify")!.confirmationTier).toBe("auto");
        expect(byName.get("verify")!.confirmationTier).toBe("auto");
        expect(byName.get("plan")!.confirmationTier).toBe("confirm");
        expect(byName.get("toolpaths")!.confirmationTier).toBe("confirm");
        expect(byName.has("serve")).toBe(false);
        expect(byName.has("init")).toBe(false);

        const [classify, planRefused, plan, toolpaths, verify, serve, malformed, missingJob] =
          session.lines;
        expect(session.lines).toHaveLength(8);

        // Ladder refusals by name, nothing written.
        expect(planRefused!.isError).toBe(true);
        expect(planRefused!.structured?.error).toBe("confirmation_required");
        expect(existsSync(join(a, "unconfirmed"))).toBe(false);
        expect(serve!.isError).toBe(true);
        expect(serve!.structured?.error).toBe("tool_never_allowed");
        expect(malformed!.isError).toBe(true);
        expect(malformed!.structured?.error).toBe("usage_error");
        expect(missingJob!.isError).toBe(true);
        expect(missingJob!.structured?.error).toBe("job_not_found");
        expect(existsSync(missing)).toBe(false);

        // Chain succeeded.
        for (const line of [classify, plan, toolpaths, verify]) {
          expect(line!.rpcError).toBeUndefined();
          expect(line!.ok).toBe(true);
          expect(line!.structured?.ok).toBe(true);
        }
        expect(existsSync(join(plannedA, "job.json"))).toBe(true);

        // Byte-equal CLI: classify + verify exact on same inputs.
        const cliClassify = await invokeCli(["--json", "check", stepA, "--auto"], { home: BENCH_HOME });
        expect(cliClassify.code).toBe(0);
        expect(JSON.stringify(classify!.structured)).toBe(JSON.stringify(cliClassify.body));

        const cliVerify = await invokeCli(["--json", "validate-job", plannedA], { home: BENCH_HOME });
        expect(cliVerify.code).toBe(0);
        expect(JSON.stringify(verify!.structured)).toBe(JSON.stringify(cliVerify.body));

        // Writing stages: same chain on scratch B via CLI,
        // byte-equal modulo scratch root + run timestamps.
        const cliPlan = await invokeCli(
          ["--json", "plan", join(b, "inputs", "input.step"), "-o", plannedB, "--auto"],
          { home: BENCH_HOME },
        );
        expect(cliPlan.code).toBe(0);
        expect(normalized(plan!.structured, [a])).toBe(normalized(cliPlan.body, [b]));

        const cliToolpaths = await invokeCli(["--json", "toolpaths", plannedB], { home: BENCH_HOME });
        expect(cliToolpaths.code).toBe(0);
        expect(normalized(toolpaths!.structured, [a])).toBe(normalized(cliToolpaths.body, [b]));

        // Unconfirmed toolpaths on the finished job: refused,
        // job.json byte-identical after.
        const before = sha256File(join(plannedA, "job.json"));
        const hostile = await runScript(a, [{ name: "toolpaths", arguments: { jobDir: plannedA } }]);
        expect(hostile.code).toBe(0);
        expect(hostile.lines[0]!.structured?.error).toBe("confirmation_required");
        expect(sha256File(join(plannedA, "job.json"))).toBe(before);
      } finally {
        rmSync(a, { recursive: true, force: true });
        rmSync(b, { recursive: true, force: true });
      }
    },
    900_000,
  );
});
