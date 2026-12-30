// V5.10 MCP sessions/auth/localhost — END-TO-END proof
// (v428mcpsessions).
//
// Verify-first on base 164291b0: the MCP server is stateless —
// initialize issues no session id, tools/list and tools/call
// answer with no handshake at all (reproduced: tools/list as
// the first stdio frame returns the registry), and
// `camwise-mcp.ts --http --host 0.0.0.0` binds every interface
// while its listening line still claims 127.0.0.1. Any local
// process can drive confirm-tier writes; an accidental
// non-localhost bind exposes them off-box.
//
// Contract this leg pins (M2 implements it):
//   - initialize is a handshake that issues a session id and
//     records identity (clientInfo) + capability (the
//     confirmation-ladder tiers the session may call); the
//     session rides Mcp-Session-Id on HTTP and
//     params._meta.sessionId on both transports;
//   - tools/call before initialize is refused by name
//     (mcp_session_required); a forged/unknown session id is
//     refused by name (mcp_session_unknown); on HTTP a call
//     presenting no session is mcp_session_required;
//   - within a valid session the ladder still holds:
//     confirm-tier without confirm:true is
//     confirmation_required and writes nothing;
//   - the tool registry stays generated from the stage +
//     page + highlight declarations — tools/list is
//     byte-equal their composition, no hand-listed drift;
//   - localhost-only binding is enforced at startup: a
//     non-localhost --host is refused by name
//     (mcp_bind_forbidden), exits nonzero, never listens.
//
// E2E LEG (Brandon Dec 23): an EXTERNAL MCP client process
// (scripts/mcp-client-probe.ts --script, second client class)
// initializes a session, lists + calls readJob/classify on a
// scratch copy of the real bench container job — classify
// a compact summary whose totals match the direct CLI
// --json envelope (v429mcpresponsesummary), readJob
// byte-equal the direct-library summary (its named fallback)
// — with unauthenticated/forged-session calls refused by name
// in the same run, over stdio and over streamable HTTP; the
// server started with a non-localhost bind is refused. Bench
// fixture is read-only: CAMWISE_SESSIONS_E2E_JOB_DIR when set,
// else the in-tree bench container; absent fixture = named
// skip, never a silent pass. MLDXF_HOME points at the bench
// home so classify sees the bench libraries both sides.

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
import { invokeCli } from "./cli.ts";
import { mcpToolDescriptors } from "./libtools.ts";
import { pageToolDescriptors } from "./page_tools.ts";
import { highlightToolDescriptors } from "./highlight_tool.ts";
import { collabToolDescriptors } from "./collab_tools.ts";
import { readJobSummary } from "./mcp.ts";

const REPO = join(import.meta.dir, "..", "..");
const SERVER_ENTRY = join(REPO, "camwise-mcp.ts");
const CLIENT_ENTRY = join(REPO, "scripts", "mcp-client-probe.ts");
const JOB_DIR =
  process.env.CAMWISE_SESSIONS_E2E_JOB_DIR ??
  join(REPO, "docs-v4", "bench", "runs", "jobs", "container");
const BENCH_HOME =
  process.env.CAMWISE_SESSIONS_E2E_HOME ?? join(REPO, "docs-v4", "bench", "home");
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
  const dir = mkdtempSync(join(SCRATCH, `sessions-${tag}-`));
  cpSync(JOB_DIR, dir, {
    recursive: true,
    filter: (src) => !src.startsWith(join(JOB_DIR, "sim")),
  });
  return dir;
}

async function runScript(
  scratch: string,
  transportArgs: string[],
  calls: Obj[],
): Promise<{ code: number; toolsLine: Obj | undefined; lines: CallLine[]; stderr: string }> {
  const scriptPath = join(scratch, "mcp-script.json");
  writeFileSync(scriptPath, JSON.stringify(calls));
  const proc = Bun.spawn(
    [process.execPath, CLIENT_ENTRY, ...transportArgs, "--script", scriptPath, "--timeout-ms", "300000"],
    {
      cwd: REPO,
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, TMPDIR: SCRATCH, MLDXF_HOME: BENCH_HOME },
    },
  );
  const stdout = await new Response(proc.stdout).text();
  const code = await proc.exited;
  const stderr = await new Response(proc.stderr).text();
  const parsed = stdout.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Obj);
  return {
    code,
    toolsLine: parsed.find((l) => l.event === "tools"),
    lines: parsed.filter((l) => typeof l.tool === "string") as CallLine[],
    stderr,
  };
}

function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** Byte comparison modulo the activity summary (V5.11a):
 * every tool call appends to the job's activity.jsonl, so a
 * readJob response and a direct summary read after later
 * calls legitimately differ in exactly that summary — the
 * job state itself must stay byte-equal. */
function withoutActivity(value: unknown): string {
  const copy = { ...(value as Obj) };
  delete copy.activity;
  return JSON.stringify(copy);
}

function expectSession(toolsLine: Obj | undefined): void {
  expect(typeof toolsLine?.sessionId).toBe("string");
  expect((toolsLine!.sessionId as string).length).toBeGreaterThanOrEqual(32);
  const session = toolsLine!.session as Obj;
  expect(session.id).toBe(toolsLine!.sessionId);
  expect(session.client.name).toBe("camwise-mcp-client-probe");
  expect(session.capabilities.tools.tiers).toEqual(["auto", "confirm"]);
  // Registry generated from the declarations, no drift:
  // stage (libtools) + page (v428pagetools) + highlight
  // (v428highlightmcp) + collab (v429mcptools), as mcp.ts
  // MCP_TOOLS composes them.
  expect(JSON.stringify(toolsLine!.tools)).toBe(JSON.stringify([
    ...mcpToolDescriptors(), ...pageToolDescriptors(),
    ...highlightToolDescriptors(), ...collabToolDescriptors(),
  ]));
}

describe("V5.10 MCP sessions/auth/localhost (e2e, bench container)", () => {
  test.skipIf(!HAVE_JOB)(
    `stdio: session handshake, readJob byte-equal + classify summary, hostile calls refused by name${SKIP}`,
    async () => {
      const scratch = scratchCopy("stdio");
      try {
        const step = join(scratch, "inputs", "input.step");
        const jobShaBefore = sha256File(join(scratch, "job.json"));
        const run = await runScript(scratch, ["--transport", "stdio"], [
          // Before initialize: no session exists — refused.
          { name: "readJob", arguments: { jobDir: scratch }, beforeInitialize: true },
          { name: "readJob", arguments: { jobDir: scratch } },
          { name: "classify", arguments: { step, auto: true } },
          // Forged session id inside a live connection.
          { name: "readJob", arguments: { jobDir: scratch }, session: "forged" },
          // Confirm-tier within the valid session still needs
          // confirm:true — the session is identity, not consent.
          { name: "toolpaths", arguments: { jobDir: scratch } },
          // Session still usable after the refusals.
          { name: "readJob", arguments: { jobDir: scratch } },
        ]);
        expect(run.stderr).not.toContain("error:");
        expect(run.code).toBe(0);
        expectSession(run.toolsLine);
        expect(run.lines).toHaveLength(6);
        const [preInit, readJob, classify, forged, unconfirmed, readAgain] = run.lines;

        expect(preInit!.ok).toBe(false);
        expect(preInit!.structured?.error).toBe("mcp_session_required");
        expect(forged!.ok).toBe(false);
        expect(forged!.structured?.error).toBe("mcp_session_unknown");
        expect(unconfirmed!.ok).toBe(false);
        expect(unconfirmed!.structured?.error).toBe("confirmation_required");
        expect(sha256File(join(scratch, "job.json"))).toBe(jobShaBefore);

        for (const line of [readJob, classify, readAgain]) {
          expect(line!.ok).toBe(true);
        }
        // readJob byte-equal the direct-library summary modulo
        // the activity summary (later calls appended entries);
        // classify is the compact summary (v429mcpresponsesummary)
        // whose totals match the direct CLI --json envelope.
        expect(readJob!.structured?.activity?.entries).toBe(1);
        expect(withoutActivity(readJob!.structured)).toBe(
          withoutActivity(readJobSummary(scratch)),
        );
        const cliClassify = await invokeCli(["--json", "check", step, "--auto"], {
          home: BENCH_HOME,
        });
        expect(cliClassify.code).toBe(0);
        expect(classify!.structured?.tool).toBe("classify");
        expect(classify!.structured?.classification?.totals).toEqual(
          (cliClassify.body as Obj).job.totals);
        expect(JSON.stringify(classify!.structured).length).toBeLessThan(8192);
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    },
    600_000,
  );

  test.skipIf(!HAVE_JOB)(
    `http: session header required, forged/omitted refused by name, valid call byte-equal${SKIP}`,
    async () => {
      const scratch = scratchCopy("http");
      const server = Bun.spawn([process.execPath, SERVER_ENTRY, "--http", "--port", "0"], {
        cwd: REPO,
        stdout: "pipe",
        stderr: "pipe",
        env: { ...process.env, TMPDIR: SCRATCH, MLDXF_HOME: BENCH_HOME },
      });
      try {
        const reader = (server.stdout as ReadableStream<Uint8Array>).getReader();
        const { value } = await reader.read();
        const hello = JSON.parse(new TextDecoder().decode(value).trim().split("\n")[0]!) as Obj;
        expect(hello.event).toBe("listening");
        expect(hello.url).toContain("127.0.0.1");

        const run = await runScript(scratch, ["--transport", "http", "--url", hello.url], [
          { name: "readJob", arguments: { jobDir: scratch }, beforeInitialize: true },
          { name: "readJob", arguments: { jobDir: scratch } },
          { name: "readJob", arguments: { jobDir: scratch }, session: "omit" },
          { name: "readJob", arguments: { jobDir: scratch }, session: "forged" },
          { name: "toolpaths", arguments: { jobDir: scratch } },
        ]);
        expect(run.code).toBe(0);
        expectSession(run.toolsLine);
        expect(run.lines).toHaveLength(5);
        const [preInit, readJob, omitted, forged, unconfirmed] = run.lines;
        expect(preInit!.structured?.error).toBe("mcp_session_required");
        expect(omitted!.structured?.error).toBe("mcp_session_required");
        expect(forged!.structured?.error).toBe("mcp_session_unknown");
        expect(unconfirmed!.structured?.error).toBe("confirmation_required");
        expect(readJob!.ok).toBe(true);
        expect(readJob!.structured?.activity?.entries).toBe(1);
        expect(withoutActivity(readJob!.structured)).toBe(
          withoutActivity(readJobSummary(scratch)),
        );
      } finally {
        server.kill("SIGKILL");
        await server.exited;
        rmSync(scratch, { recursive: true, force: true });
      }
    },
    120_000,
  );

  test("non-localhost bind refused by name at startup, never listens", async () => {
    for (const host of ["0.0.0.0", "::"]) {
      const proc = Bun.spawn(
        [process.execPath, SERVER_ENTRY, "--http", "--port", "0", "--host", host],
        {
          cwd: REPO,
          stdout: "pipe",
          stderr: "pipe",
          env: { ...process.env, TMPDIR: SCRATCH },
        },
      );
      const exited = await Promise.race([
        proc.exited.then((code) => code),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 10_000)),
      ]);
      if (exited === null) {
        proc.kill("SIGKILL");
        await proc.exited;
      }
      const stdout = await new Response(proc.stdout).text();
      const stderr = await new Response(proc.stderr).text();
      expect(exited).not.toBeNull();
      expect(exited).not.toBe(0);
      expect(stdout).not.toContain("listening");
      expect(stderr).toContain("mcp_bind_forbidden");
      expect(stderr).toContain(host);
    }
  }, 60_000);
});
