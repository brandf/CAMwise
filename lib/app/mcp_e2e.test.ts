// V5.1 MCP transport spike — END-TO-END proof (v428mcphello).
//
// Brandon Dec 23: V5 verification is end-to-end testing; unit
// tests alone do not count. This leg is the proof: an EXTERNAL
// MCP client process (scripts/mcp-client-probe.ts, its own bun
// process, speaking MCP JSON-RPC — initialize, tools/list,
// tools/call) calls the readJob tool on a REAL bench job dir
// over BOTH transports (stdio and streamable HTTP) against a
// separate server process (camwise-mcp.ts), and structured job
// state comes back. Then the HTTP server is killed and
// restarted on the same port while the same client process is
// alive, and the client reconnects and calls again. Finally
// the no-server fallback is named and exercised: with nothing
// listening, the client reports mcp_server_unavailable and,
// with --fallback direct, returns the same structured state
// via the direct library readJob path.
//
// The bench job is gitignored (docs-v4/bench/runs/), so the
// job dir comes from CAMWISE_MCP_E2E_JOB_DIR when set, else
// the in-tree bench container job; absent fixture = named
// skip (item-G pattern), never a silent pass. Since V5.11a a
// readJob call appends to the job dir's activity.jsonl, so
// the fixture is scratch-copied (read-only) and the probe
// points at the copy — never the stored bench job in place.

import { describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPO = join(import.meta.dir, "..", "..");
const SERVER_ENTRY = join(REPO, "camwise-mcp.ts");
const CLIENT_ENTRY = join(REPO, "scripts", "mcp-client-probe.ts");
const JOB_DIR =
  process.env.CAMWISE_MCP_E2E_JOB_DIR ??
  join(REPO, "docs-v4", "bench", "runs", "jobs", "container");
const JOB_JSON = join(JOB_DIR, "job.json");
const HAVE_JOB = existsSync(JOB_JSON);
const SCRATCH = process.env.TMPDIR ?? join(REPO, "..", "tmp-scratch");

function scratchCopy(): string {
  mkdirSync(SCRATCH, { recursive: true });
  const dir = mkdtempSync(join(SCRATCH, "mcp-e2e-job-"));
  cpSync(JOB_DIR, dir, {
    recursive: true,
    filter: (src) => !src.startsWith(join(JOB_DIR, "sim")),
  });
  return dir;
}

interface ProbeLine {
  ok: boolean;
  transport?: string;
  protocolVersion?: string;
  tools?: string[];
  callMs?: number;
  error?: string;
  mcp_error?: string;
  structured?: {
    job_id?: string;
    job_version?: number;
    parts?: unknown[];
    layers?: { count?: number };
  };
}

/** Line-buffered reader over a spawned process's stdout, with
 * a hard timeout so a wedged server fails the test instead of
 * hanging the lane. */
class LineReader {
  private buffer = "";
  private lines: string[] = [];
  private waiters: ((line: string) => void)[] = [];
  private done = false;

  constructor(stream: ReadableStream<Uint8Array>) {
    void (async () => {
      const reader = stream.getReader();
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
          const waiter = this.waiters.shift();
          if (waiter) waiter(line);
          else this.lines.push(line);
        }
      }
      this.done = true;
      for (const waiter of this.waiters.splice(0)) waiter("");
    })();
  }

  async next(timeoutMs = 15_000): Promise<string> {
    const queued = this.lines.shift();
    if (queued !== undefined) return queued;
    if (this.done) return "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    return await Promise.race([
      new Promise<string>((resolve) => this.waiters.push(resolve)),
      new Promise<string>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("timed out waiting for process output line")),
          timeoutMs,
        );
      }),
    ]).finally(() => clearTimeout(timer));
  }
}

function spawnBun(entry: string, args: string[]) {
  return Bun.spawn([process.execPath, entry, ...args], {
    cwd: REPO,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, TMPDIR: process.env.TMPDIR ?? tmpdir() },
  });
}

async function runProbe(args: string[]): Promise<{ code: number; lines: ProbeLine[]; stderr: string }> {
  const proc = spawnBun(CLIENT_ENTRY, args);
  const reader = new LineReader(proc.stdout);
  const lines: ProbeLine[] = [];
  for (;;) {
    const line = await reader.next();
    if (!line) break;
    lines.push(JSON.parse(line) as ProbeLine);
  }
  const code = await proc.exited;
  const stderr = await new Response(proc.stderr).text();
  return { code, lines, stderr };
}

async function startHttpServer(port: number) {
  const proc = spawnBun(SERVER_ENTRY, ["--http", "--port", String(port)]);
  const reader = new LineReader(proc.stdout);
  const line = await reader.next();
  if (!line) {
    const stderr = await new Response(proc.stderr).text();
    throw new Error(`MCP HTTP server exited before listening: ${stderr}`);
  }
  const hello = JSON.parse(line) as { event?: string; port?: number; url?: string };
  expect(hello.event).toBe("listening");
  expect(typeof hello.port).toBe("number");
  return { proc, port: hello.port!, url: hello.url! };
}

function expectedJob(): { job_id: string; parts: number; layers: number; job_version: number } {
  const job = JSON.parse(readFileSync(JOB_JSON, "utf-8")) as {
    job_id: string;
    parts: unknown[];
    layers: unknown[];
    job_version: number;
  };
  return {
    job_id: job.job_id,
    parts: job.parts.length,
    layers: job.layers.length,
    job_version: job.job_version,
  };
}

function expectStructured(line: ProbeLine): void {
  const want = expectedJob();
  expect(line.ok).toBe(true);
  expect(line.structured?.job_id).toBe(want.job_id);
  expect(line.structured?.job_version).toBe(want.job_version);
  expect(line.structured?.parts?.length).toBe(want.parts);
  expect(line.structured?.layers?.count).toBe(want.layers);
}

describe("V5.1 MCP e2e: external client process, real bench job", () => {
  test.skipIf(!HAVE_JOB)(
    `stdio: external MCP client calls readJob on ${JOB_DIR}`,
    async () => {
      const scratch = scratchCopy();
      try {
      const { code, lines, stderr } = await runProbe([
        "--transport", "stdio",
        "--job-dir", scratch,
      ]);
      expect(stderr).not.toContain("error");
      expect(code).toBe(0);
      expect(lines.length).toBe(1);
      expect(lines[0]!.transport).toBe("stdio");
      expect(lines[0]!.tools).toContain("readJob");
      expect(["2025-06-18", "2025-03-26", "2024-11-05"]).toContain(lines[0]!.protocolVersion as string);
      expect(typeof lines[0]!.callMs).toBe("number");
      expectStructured(lines[0]!);
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    },
    30_000,
  );

  test.skipIf(!HAVE_JOB)(
    "streamable HTTP: external client calls readJob, server kill/restart, same client reconnects",
    async () => {
      const scratch = scratchCopy();
      const betweenFile = join(SCRATCH, `camwise-mcp-e2e-between-${process.pid}.flag`);
      const first = await startHttpServer(0);
      const client = spawnBun(CLIENT_ENTRY, [
        "--transport", "http",
        "--url", first.url,
        "--job-dir", scratch,
        "--calls", "2",
        "--between-file", betweenFile,
      ]);
      try {
        const reader = new LineReader(client.stdout);
        const line1 = JSON.parse(await reader.next()) as ProbeLine;
        expect(line1.transport).toBe("http");
        expect(line1.tools).toContain("readJob");
        expectStructured(line1);

        // Kill the server out from under the live client, then
        // restart it on the same port; the client must
        // reconnect (fresh initialize) and call again.
        first.proc.kill("SIGKILL");
        await first.proc.exited;
        const second = await startHttpServer(first.port);
        try {
          writeFileSync(betweenFile, "restarted\n");
          const line2 = JSON.parse(await reader.next()) as ProbeLine;
          expect(line2.transport).toBe("http");
          expectStructured(line2);
          expect(await client.exited).toBe(0);
        } finally {
          second.proc.kill("SIGKILL");
          await second.proc.exited;
        }
      } finally {
        client.kill("SIGKILL");
        rmSync(scratch, { recursive: true, force: true });
        rmSync(betweenFile, { force: true });
      }
    },
    30_000,
  );

  test.skipIf(!HAVE_JOB)(
    "no-server fallback is named: mcp_server_unavailable, direct-library fallback returns same state",
    async () => {
      const scratch = scratchCopy();
      try {
      // A port with nothing listening: start a server, kill it,
      // reuse its (now dead) port.
      const dead = await startHttpServer(0);
      const deadUrl = dead.url;
      dead.proc.kill("SIGKILL");
      await dead.proc.exited;

      const refused = await runProbe([
        "--transport", "http",
        "--url", deadUrl,
        "--job-dir", scratch,
      ]);
      expect(refused.code).toBe(3);
      expect(refused.lines[0]?.ok).toBe(false);
      expect(refused.lines[0]?.error).toBe("mcp_server_unavailable");

      const fallback = await runProbe([
        "--transport", "http",
        "--url", deadUrl,
        "--job-dir", scratch,
        "--fallback", "direct",
      ]);
      expect(fallback.code).toBe(0);
      expect(fallback.lines[0]?.transport).toBe("direct-library-fallback");
      expect(fallback.lines[0]?.mcp_error).toBe("mcp_server_unavailable");
      expectStructured(fallback.lines[0]!);
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    },
    30_000,
  );
});
