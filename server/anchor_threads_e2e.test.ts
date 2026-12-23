// server/anchor_threads_e2e.test.ts — V5.4a anchor model +
// threads storage (v428anchormodel) E2E leg.
//
// Verify-first on base a9b574ff: no anchor/thread model or API
// anywhere in lib/ or server/ (grep: only geometry lead-in
// anchors); panel data-role hooks exist (part/clamp in
// jobs.ts, controls in job-prep.ts/app.ts) but Brandon/agent
// discussion has no durable anchor to a pocket/part/control.
// A seeded threads.json in a bench container copy is WIPED by
// `camwise plan` into the same dir (swapIntoPlace preserves
// only activity.jsonl), so even a hand-kept thread file does
// not survive re-plan.
//
// Contract this leg pins (M2 implements it):
//   - GET /api/jobs/:id/anchors: machine-readable anchors
//     derived from job.json + the panel data-role hooks, stable
//     id = <data-role>/<feature identity>: part/P01_P01,
//     pocket/P01_P01__POCKET_D6.00, clamp/<clamp_id>@<x>,<y>
//     (position disambiguates duplicate clamp ids — the
//     container's two clamps share clamp_id test-tt-clamp),
//     control/<data-role> for panel controls.
//   - POST /api/jobs/:id/threads {anchor_id, author, body}
//     creates a thread on an anchor (201); unknown anchor
//     refused by name (anchor_unknown, naming the id), empty
//     body thread_body_required, missing job job_not_found.
//     Storage is <jobDir>/threads.json, append-only JSON-lines
//     event records (append-safe single writes, corrupt lines
//     tolerated by name threads_corrupt + line numbers, next
//     append lands after the damage). Creating a thread
//     changes no job file except adding threads.json.
//   - GET /api/jobs/:id/threads reads threads back with
//     anchor_status anchored|orphaned (anchor_orphaned by
//     name when the feature vanished — never silently
//     re-pointed at a different/similar feature).
//   - POST .../threads/:threadId/messages|resolve|reopen:
//     reply + resolve/reopen round-trip; double-resolve
//     thread_already_resolved, reopen-open thread_not_resolved,
//     unknown thread thread_not_found, all by name.
//   - Re-plan (`camwise plan` into the same job dir, the real
//     swap path) preserves threads.json byte-for-byte, the
//     pocket thread still resolves to the same pocket, and
//     the new job.json outputs never list threads.json.
//   - Rename/delete of the anchored feature orphans the
//     thread by name; other threads stay anchored.
//
// Real server + real bench container job copy (fixture
// read-only, copied in; absent fixture = named skip).
// Scratch under TMPDIR env or ~/workspace/tmp-scratch.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test server/anchor_threads_e2e.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  cpSync, existsSync, mkdirSync, readFileSync, readdirSync,
  rmSync, statSync, writeFileSync, appendFileSync, chmodSync,
} from "node:fs";
import { join } from "node:path";

const REPO = join(import.meta.dir, "..");
const SCRATCH_ROOT =
  process.env.TMPDIR ?? join(REPO, "..", "tmp-scratch");
const SCRATCH = join(SCRATCH_ROOT, `v428anchormodel-e2e-${process.pid}`);
const HOME = join(SCRATCH, "home");
const TMP = join(SCRATCH, "tmp");
const JOBS = join(HOME, "jobs");
const PORT = 21000 + (process.pid % 9000);
const BASE = `http://127.0.0.1:${PORT}`;
const BENCH_JOB = join(REPO, "docs-v4", "bench", "runs", "jobs", "container");
const HAVE_BENCH = existsSync(join(BENCH_JOB, "job.json"));
const SKIP = HAVE_BENCH ? "" : " (bench container fixture absent — copy it in read-only)";
const JOB_ID = "20261223-160000-anchor-fixture";
const JOB_DIR = join(JOBS, JOB_ID);
const POCKET_ANCHOR = "pocket/P01_P01__POCKET_D6.00";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let serverProc: ReturnType<typeof Bun.spawn> | null = null;
let threadId = "";
let partThreadId = "";

function hashTree(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string, rel: string) => {
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name);
      const r = rel ? `${rel}/${name}` : name;
      if (statSync(p).isDirectory()) walk(p, r);
      else out.set(r, createHash("sha256").update(readFileSync(p)).digest("hex"));
    }
  };
  if (existsSync(root)) walk(root, "");
  return out;
}

async function api(
  method: string, path: string, body?: unknown,
): Promise<{ status: number; body: any }> {
  const res = await fetch(BASE + path, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

beforeAll(async () => {
  if (!HAVE_BENCH) return;
  rmSync(SCRATCH, { recursive: true, force: true });
  mkdirSync(HOME, { recursive: true });
  mkdirSync(TMP, { recursive: true });
  mkdirSync(JOBS, { recursive: true });
  const env = { ...process.env, MLDXF_HOME: HOME, TMPDIR: TMP };
  const init = Bun.spawnSync(["bun", "camwise.ts", "init"], {
    cwd: REPO, env, stdout: "pipe", stderr: "pipe",
  });
  if (init.exitCode !== 0) {
    throw new Error(`camwise init failed:\n${init.stdout}\n${init.stderr}`);
  }
  cpSync(BENCH_JOB, JOB_DIR, {
    recursive: true,
    filter: (src) => !src.startsWith(join(BENCH_JOB, "sim")),
  });
  const unreadonly = (dir: string) => {
    chmodSync(dir, 0o755);
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) unreadonly(p);
      else chmodSync(p, 0o644);
    }
  };
  unreadonly(JOB_DIR);

  serverProc = Bun.spawn(["bun", "run", "server/server.ts", "--port", String(PORT)], {
    cwd: REPO, env, stdout: "pipe", stderr: "pipe",
  });
  const deadline = Date.now() + 30000;
  for (;;) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) break;
    } catch { /* not up yet */ }
    if (Date.now() > deadline) throw new Error("server did not become healthy");
    await sleep(250);
  }
}, 90000);

afterAll(async () => {
  serverProc?.kill();
  await Promise.allSettled([serverProc?.exited]);
  rmSync(SCRATCH, { recursive: true, force: true });
});

describe(`anchor model + threads (V5.4a)${SKIP}`, () => {
  test.skipIf(!HAVE_BENCH)("anchors derived from job + data-role hooks, stable ids", async () => {
    const { status, body } = await api("GET", `/api/jobs/${JOB_ID}/anchors`);
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    const byId = new Map(body.anchors.map((a: any) => [a.id, a]));
    expect(byId.get(POCKET_ANCHOR)).toMatchObject({
      id: POCKET_ANCHOR, data_role: "pocket", kind: "feature",
      part: "P01_P01", feature: "P01_P01__POCKET_D6.00",
    });
    expect(byId.get("part/P01_P01")).toMatchObject({
      data_role: "part", kind: "part", feature: "P01_P01",
    });
    expect(byId.has("part/P02_P02")).toBe(true);
    expect(byId.has("drill/P01_P01__DRILL_D5.00_THRU")).toBe(true);
    expect(byId.has("profile/P01_P01__PROFILE_THRU")).toBe(true);
    // Duplicate clamp_id in the container: position in the id
    // keeps the two clamps distinct anchors.
    const clamps = body.anchors.filter((a: any) => a.kind === "clamp");
    expect(clamps).toHaveLength(2);
    expect(new Set(clamps.map((a: any) => a.id)).size).toBe(2);
    for (const c of clamps) {
      expect(c.data_role).toBe("clamp");
      expect(c.feature).toBe("test-tt-clamp");
      expect(c.id).toMatch(/^clamp\/test-tt-clamp@[\d.]+,[\d.]+$/);
    }
    expect(byId.get("control/run-gcode")).toMatchObject({
      data_role: "run-gcode", kind: "control",
    });
    expect(byId.has("control/save-prefs")).toBe(true);
    // No duplicates anywhere.
    expect(byId.size).toBe(body.anchors.length);
  }, 30000);

  test.skipIf(!HAVE_BENCH)("create thread on pocket anchor; only threads.json added", async () => {
    const before = hashTree(JOB_DIR);
    const { status, body } = await api("POST", `/api/jobs/${JOB_ID}/threads`, {
      anchor_id: POCKET_ANCHOR, author: "brandon",
      body: "Pocket floor looks deep — check the 6mm depth?",
    });
    expect(status).toBe(201);
    expect(body.ok).toBe(true);
    threadId = body.thread.id;
    expect(threadId).toMatch(/^thread-\d+$/);
    expect(body.thread).toMatchObject({
      status: "open", anchor_status: "anchored",
    });
    expect(body.thread.anchor.id).toBe(POCKET_ANCHOR);
    expect(body.thread.messages).toHaveLength(1);
    expect(body.thread.messages[0]).toMatchObject({
      author: "brandon",
      body: "Pocket floor looks deep — check the 6mm depth?",
    });
    const after = hashTree(JOB_DIR);
    const added = [...after.keys()].filter((k) => !before.has(k));
    const changed = [...before.keys()].filter((k) => after.get(k) !== before.get(k));
    expect(added).toEqual(["threads.json"]);
    expect(changed).toEqual([]);
  }, 30000);

  test.skipIf(!HAVE_BENCH)("hostile: unknown anchor / empty body / missing job refused by name", async () => {
    const threadsBytes = readFileSync(join(JOB_DIR, "threads.json"), "utf-8");
    const unknown = await api("POST", `/api/jobs/${JOB_ID}/threads`, {
      anchor_id: "pocket/P99__POCKET_D9.99", author: "agent", body: "hi",
    });
    expect(unknown.status).toBe(404);
    expect(unknown.body.error).toBe("anchor_unknown");
    expect(unknown.body.message).toContain("pocket/P99__POCKET_D9.99");

    const badControl = await api("POST", `/api/jobs/${JOB_ID}/threads`, {
      anchor_id: "control/no-such-control", author: "agent", body: "hi",
    });
    expect(badControl.body.error).toBe("anchor_unknown");

    const empty = await api("POST", `/api/jobs/${JOB_ID}/threads`, {
      anchor_id: POCKET_ANCHOR, author: "agent", body: "   ",
    });
    expect(empty.status).toBe(400);
    expect(empty.body.error).toBe("thread_body_required");

    const missing = await api("GET", "/api/jobs/no-such-job/threads");
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe("job_not_found");

    // Refusals wrote nothing.
    expect(readFileSync(join(JOB_DIR, "threads.json"), "utf-8")).toBe(threadsBytes);
  }, 30000);

  test.skipIf(!HAVE_BENCH)("reply + resolve/reopen round-trip, state errors by name", async () => {
    const reply = await api(
      "POST", `/api/jobs/${JOB_ID}/threads/${threadId}/messages`,
      { author: "agent", body: "Depth is the classifier's D6.00 floor at z=6." },
    );
    expect(reply.status).toBe(201);
    expect(reply.body.thread.messages).toHaveLength(2);

    const resolved = await api(
      "POST", `/api/jobs/${JOB_ID}/threads/${threadId}/resolve`,
      { author: "brandon" },
    );
    expect(resolved.status).toBe(200);
    expect(resolved.body.thread.status).toBe("resolved");

    const again = await api(
      "POST", `/api/jobs/${JOB_ID}/threads/${threadId}/resolve`, {},
    );
    expect(again.status).toBe(409);
    expect(again.body.error).toBe("thread_already_resolved");

    const reopened = await api(
      "POST", `/api/jobs/${JOB_ID}/threads/${threadId}/reopen`,
      { author: "agent" },
    );
    expect(reopened.status).toBe(200);
    expect(reopened.body.thread.status).toBe("open");

    const reopenOpen = await api(
      "POST", `/api/jobs/${JOB_ID}/threads/${threadId}/reopen`, {},
    );
    expect(reopenOpen.status).toBe(409);
    expect(reopenOpen.body.error).toBe("thread_not_resolved");

    const unknownThread = await api(
      "POST", `/api/jobs/${JOB_ID}/threads/thread-9999/resolve`, {},
    );
    expect(unknownThread.status).toBe(404);
    expect(unknownThread.body.error).toBe("thread_not_found");

    const resolved2 = await api(
      "POST", `/api/jobs/${JOB_ID}/threads/${threadId}/resolve`,
      { author: "brandon" },
    );
    expect(resolved2.body.thread.status).toBe("resolved");

    // A second thread on the part anchor, for the orphan leg.
    const part = await api("POST", `/api/jobs/${JOB_ID}/threads`, {
      anchor_id: "part/P01_P01", author: "agent", body: "Part-level note.",
    });
    expect(part.status).toBe(201);
    partThreadId = part.body.thread.id;
  }, 30000);

  test.skipIf(!HAVE_BENCH)("corrupt threads.json line tolerated by name; appends continue", async () => {
    const path = join(JOB_DIR, "threads.json");
    const linesBefore = readFileSync(path, "utf-8").trim().split("\n").length;
    appendFileSync(path, "{corrupt line\n");
    const { status, body } = await api("GET", `/api/jobs/${JOB_ID}/threads`);
    expect(status).toBe(200);
    expect(body.error).toBe("threads_corrupt");
    expect(body.corrupt_lines).toBe(1);
    expect(body.corrupt_line_numbers).toEqual([linesBefore + 1]);
    expect(body.threads.map((t: any) => t.id)).toContain(threadId);

    const created = await api("POST", `/api/jobs/${JOB_ID}/threads`, {
      anchor_id: "control/run-gcode", author: "brandon",
      body: "Post choice for this job?",
    });
    expect(created.status).toBe(201);
    const after = await api("GET", `/api/jobs/${JOB_ID}/threads`);
    expect(after.body.threads).toHaveLength(3);
    expect(after.body.error).toBe("threads_corrupt");
  }, 30000);

  test.skipIf(!HAVE_BENCH)("re-plan preserves threads byte-for-byte; pocket still resolves", async () => {
    const threadsBytes = readFileSync(join(JOB_DIR, "threads.json"), "utf-8");
    const env = { ...process.env, MLDXF_HOME: HOME, TMPDIR: TMP };
    const plan = Bun.spawnSync(
      ["bun", "camwise.ts", "plan", join(JOB_DIR, "inputs", "input.step"),
        "-o", JOB_DIR, "--json"],
      { cwd: REPO, env, stdout: "pipe", stderr: "pipe" },
    );
    expect(plan.exitCode).toBe(0);
    expect(readFileSync(join(JOB_DIR, "threads.json"), "utf-8")).toBe(threadsBytes);

    const job = JSON.parse(readFileSync(join(JOB_DIR, "job.json"), "utf-8"));
    expect(job.outputs.map((o: any) => o.file)).not.toContain("threads.json");
    expect(job.layers.map((l: any) => l.layer)).toContain("P01_P01__POCKET_D6.00");

    const { body } = await api("GET", `/api/jobs/${JOB_ID}/threads`);
    const pocket = body.threads.find((t: any) => t.id === threadId);
    expect(pocket.anchor_status).toBe("anchored");
    expect(pocket.anchor.id).toBe(POCKET_ANCHOR);
    expect(pocket.status).toBe("resolved");
    expect(pocket.messages).toHaveLength(2);
  }, 180000);

  test.skipIf(!HAVE_BENCH)("renamed feature orphans by name, never re-points; part stays anchored", async () => {
    for (const file of ["job.json", "manifest.json"]) {
      const p = join(JOB_DIR, file);
      writeFileSync(
        p,
        readFileSync(p, "utf-8").replaceAll(
          "P01_P01__POCKET_D6.00", "P01_P01__POCKET_D6.50",
        ),
      );
    }
    const anchors = await api("GET", `/api/jobs/${JOB_ID}/anchors`);
    const ids = anchors.body.anchors.map((a: any) => a.id);
    expect(ids).not.toContain(POCKET_ANCHOR);
    expect(ids).toContain("pocket/P01_P01__POCKET_D6.50");

    const { body } = await api("GET", `/api/jobs/${JOB_ID}/threads`);
    const pocket = body.threads.find((t: any) => t.id === threadId);
    expect(pocket.anchor_status).toBe("orphaned");
    expect(pocket.anchor_error).toBe("anchor_orphaned");
    // The stored anchor snapshot is the original pocket — not
    // silently re-pointed at the renamed/similar feature.
    expect(pocket.anchor.id).toBe(POCKET_ANCHOR);
    expect(pocket.anchor.feature).toBe("P01_P01__POCKET_D6.00");
    const part = body.threads.find((t: any) => t.id === partThreadId);
    expect(part.anchor_status).toBe("anchored");
  }, 30000);
});
