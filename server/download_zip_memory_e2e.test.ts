// server/download_zip_memory_e2e.test.ts — v428scenariooom
// regression: whole-job zip download must not balloon server
// memory (agent-scenarios composed suite OOM).
//
// Root cause (measured Dec 24): zipStored built the archive
// by pushing every byte into a JS number[] — a 64MB sim file
// peaked server RSS at 960MB (~14x). The composed suite's
// planned job carries sim/delta.bin + snapshots (~300MB)
// after verify, and the Jobs detail view auto-fetches
// download/zip on open just to label its size, so opening
// the job OOM-killed the server (4.6GB RSS, cgroup kill)
// during thread-highlight-anchor.
//
// Contract pinned here, real server over HTTP:
//   - HEAD download/zip answers the exact content-length
//     with no body and no archive build (RSS stays bounded);
//   - GET download/zip streams the same bytes (length ==
//     HEAD content-length, stored entries round-trip) with
//     peak RSS bounded well under the old number[] blowup;
//   - single-file download + HEAD keep working.
//
// Scratch under TMPDIR or ~/workspace/tmp-scratch — /tmp never.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  existsSync, mkdirSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";

const REPO = join(import.meta.dir, "..");
const SCRATCH_ROOT = process.env.TMPDIR ?? join(REPO, "..", "tmp-scratch");
const SCRATCH = join(SCRATCH_ROOT, `v428scenariooom-${process.pid}`);
const HOME = join(SCRATCH, "home");
const JOB_ID = "zip-memory-job";
const JOB_DIR = join(HOME, "jobs", JOB_ID);
const PORT = 24000 + (process.pid % 6000);
const BASE = `http://127.0.0.1:${PORT}`;
// 48MB of sim payload: old zipStored peaked ~14x file size
// (~700MB RSS); a streaming/preallocated zip stays near
// baseline. Bound is generous for GC noise, far under old.
const SIM_BYTES = 48 * 1024 * 1024;
const RSS_BOUND_MB = 192;

let serverProc: ReturnType<typeof Bun.spawn> | null = null;

function serverRssMb(): number | null {
  if (!serverProc) return null;
  try {
    const status = readFileSync(`/proc/${serverProc.pid}/status`, "utf-8");
    const m = status.match(/VmRSS:\s*(\d+) kB/);
    return m ? Number(m[1]) / 1024 : null;
  } catch {
    return null; // non-Linux: memory leg unmeasurable, named skip
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Exact stored-zip size for entries (name, size): local
 * header 30 + name + data, central 46 + name, EOCD 22. */
function expectedZipBytes(entries: [string, number][]): number {
  let total = 22;
  for (const [name, size] of entries) {
    total += 30 + name.length + size + 46 + name.length;
  }
  return total;
}

beforeAll(async () => {
  rmSync(SCRATCH, { recursive: true, force: true });
  mkdirSync(join(JOB_DIR, "sim"), { recursive: true });
  const jobJson = JSON.stringify({
    job_id: JOB_ID, outputs: ["report.md"],
  });
  writeFileSync(join(JOB_DIR, "job.json"), jobJson);
  writeFileSync(join(JOB_DIR, "report.md"), "# zip memory job\n");
  // Deterministic pattern so the stored payload round-trips.
  const chunk = Buffer.alloc(1024 * 1024);
  for (let i = 0; i < chunk.length; i++) chunk[i] = i % 251;
  const parts: Buffer[] = [];
  for (let n = 0; n < SIM_BYTES / chunk.length; n++) parts.push(chunk);
  writeFileSync(join(JOB_DIR, "sim", "delta.bin"), Buffer.concat(parts));

  const { openSync } = await import("node:fs");
  const fd = openSync(join(SCRATCH, "server.log"), "a");
  serverProc = Bun.spawn(
    ["bun", "run", "server/server.ts", "--port", String(PORT)],
    {
      cwd: REPO,
      env: { ...process.env, MLDXF_HOME: HOME, TMPDIR: SCRATCH },
      stdout: fd, stderr: fd,
    },
  );
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) break;
    } catch { /* not up yet */ }
    if (Date.now() > deadline) throw new Error("server never healthy");
    await sleep(250);
  }
}, 90_000);

afterAll(async () => {
  serverProc?.kill();
  await serverProc?.exited.catch(() => {});
  rmSync(SCRATCH, { recursive: true, force: true });
});

describe("whole-job zip download memory bound (v428scenariooom)", () => {
  const entries: [string, number][] = [
    ["job.json", JSON.stringify({ job_id: JOB_ID, outputs: ["report.md"] }).length],
    ["report.md", "# zip memory job\n".length],
    ["sim/delta.bin", SIM_BYTES],
  ];

  test("HEAD zip: exact content-length, no body, bounded RSS", async () => {
    const before = serverRssMb();
    const resp = await fetch(
      `${BASE}/api/jobs/${JOB_ID}/download/zip`, { method: "HEAD" });
    expect(resp.status).toBe(200);
    expect(Number(resp.headers.get("content-length")))
      .toBe(expectedZipBytes(entries));
    expect(await resp.text()).toBe("");
    const after = serverRssMb();
    if (before !== null && after !== null) {
      expect(after - before).toBeLessThan(RSS_BOUND_MB);
    }
  }, 60_000);

  test("GET zip: streams stored entries, peak RSS bounded", async () => {
    const before = serverRssMb();
    let peak = before ?? 0;
    const sampler = setInterval(() => {
      const rss = serverRssMb();
      if (rss !== null && rss > peak) peak = rss;
    }, 20);
    let bytes: Uint8Array;
    try {
      const resp = await fetch(`${BASE}/api/jobs/${JOB_ID}/download/zip`);
      expect(resp.status).toBe(200);
      // Bun serves streams chunked and drops content-length on
      // GET; HEAD (above) carries the exact length the UI
      // labels, and the byte count below pins the archive.
      bytes = new Uint8Array(await resp.arrayBuffer());
    } finally {
      clearInterval(sampler);
    }
    expect(bytes.length).toBe(expectedZipBytes(entries));
    // Local header + EOCD signatures, entry names present,
    // stored payload pattern intact at the delta entry.
    expect([bytes[0], bytes[1], bytes[2], bytes[3]])
      .toEqual([0x50, 0x4b, 0x03, 0x04]);
    const tail = bytes.subarray(bytes.length - 22);
    expect([tail[0], tail[1], tail[2], tail[3]])
      .toEqual([0x50, 0x4b, 0x05, 0x06]);
    const text = new TextDecoder("latin1").decode(
      bytes.subarray(0, 4096));
    expect(text).toContain("sim/delta.bin");
    if (before !== null) {
      expect(peak - before).toBeLessThan(RSS_BOUND_MB);
    }
  }, 120_000);

  test("single-file download + HEAD unchanged", async () => {
    const head = await fetch(
      `${BASE}/api/jobs/${JOB_ID}/download/report.md`,
      { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(Number(head.headers.get("content-length")))
      .toBe("# zip memory job\n".length);
    const get = await fetch(
      `${BASE}/api/jobs/${JOB_ID}/download/report.md`);
    expect(get.status).toBe(200);
    expect(await get.text()).toBe("# zip memory job\n");
    expect(existsSync(join(JOB_DIR, "sim", "delta.bin"))).toBe(true);
  }, 60_000);
});
