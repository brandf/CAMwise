// V5.4a anchor model + threads storage — hostile/unit leg
// (v428anchormodel). The bench e2e leg is
// server/anchor_threads_e2e.test.ts; these pin the edges on
// synthetic job dirs:
//   - anchor derivation: multi-part + flat single-part shapes,
//     duplicate clamp ids disambiguated by position, control
//     registry, duplicate layers deduped;
//   - unknown anchor / empty body / unknown thread / state
//     contradictions refuse by name and write nothing;
//   - corrupt lines (bad JSON, bad shape, duplicate creation,
//     event for unknown thread, resolve-of-resolved in file)
//     tolerated by name + line number; truncated last line
//     keeps its line and the next append lands after it;
//   - concurrent creates: every thread present, seq
//     contiguous in file order, ids unique;
//   - orphaning: renamed feature and deleted part orphan by
//     name with the snapshot unmoved, never re-pointed at a
//     similar surviving feature;
//   - swap into an existing job dir preserves threads.json
//     byte-for-byte; outputs collection never hashes it;
//   - hostile author/body sanitized and capped on write and
//     on read.

import { describe, expect, test } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  anchorsForJob, appendThreadMessage, createThread, readThreads,
  setThreadResolved,
} from "./anchor_threads.ts";
import { collectOutputs, swapIntoPlace } from "./assemble.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = process.env.TMPDIR ?? join(REPO, "..", "tmp-scratch");

type Obj = Record<string, any>;

function jobJson(over: Obj = {}): Obj {
  return {
    job_version: 3,
    job_id: "synthetic",
    parts: [
      { name: "P01_P01", label: "P01" },
      { name: "P02_P02", label: "P02" },
    ],
    layers: [
      { layer: "P01_P01__POCKET_D6.00", operation: "pocket", part: "P01_P01" },
      { layer: "P02_P02__POCKET_D5.00", operation: "pocket", part: "P02_P02" },
      { layer: "P01_P01__PROFILE_THRU", operation: "profile", part: "P01_P01" },
    ],
    workholding: {
      clamps: [
        { clamp_id: "test-tt-clamp", x_mm: 235, y_mm: 6 },
        { clamp_id: "test-tt-clamp", x_mm: 70, y_mm: 84 },
      ],
    },
    outputs: [],
    ...over,
  };
}

function syntheticJobDir(job: Obj = jobJson()): string {
  mkdirSync(SCRATCH, { recursive: true });
  const dir = mkdtempSync(join(SCRATCH, "anchor-unit-job-"));
  writeFileSync(join(dir, "job.json"), JSON.stringify(job) + "\n");
  return dir;
}

function errorName(e: unknown): string {
  return (e as Obj)?.errorName ?? String(e);
}

async function expectRefusal(p: Promise<unknown>, name: string): Promise<void> {
  let caught: unknown = null;
  try {
    await p;
  } catch (e) {
    caught = e;
  }
  expect(errorName(caught)).toBe(name);
}

describe("anchor derivation (V5.4a)", () => {
  test("multi-part job: part/feature/clamp/control ids, duplicate clamps distinct", () => {
    const anchors = anchorsForJob(jobJson());
    const ids = anchors.map((a) => a.id);
    expect(ids).toContain("part/P01_P01");
    expect(ids).toContain("pocket/P01_P01__POCKET_D6.00");
    expect(ids).toContain("pocket/P02_P02__POCKET_D5.00");
    expect(ids).toContain("profile/P01_P01__PROFILE_THRU");
    expect(ids).toContain("clamp/test-tt-clamp@235,6");
    expect(ids).toContain("clamp/test-tt-clamp@70,84");
    expect(ids).toContain("control/run-gcode");
    expect(ids).toContain("control/save-prefs");
    expect(new Set(ids).size).toBe(ids.length);
    const pocket = anchors.find((a) => a.id === "pocket/P01_P01__POCKET_D6.00")!;
    expect(pocket).toMatchObject({
      data_role: "pocket", kind: "feature", part: "P01_P01",
      feature: "P01_P01__POCKET_D6.00",
    });
  });

  test("flat single-part job: unprefixed layers anchor, no part anchors invented", () => {
    const anchors = anchorsForJob({
      job_version: 2,
      layers: [
        { layer: "POCKET_D6.00", operation: "pocket" },
        { layer: "PROFILE_THRU", operation: "profile" },
        { layer: "POCKET_D6.00", operation: "pocket" },
      ],
    });
    const ids = anchors.map((a) => a.id);
    expect(ids).toContain("pocket/POCKET_D6.00");
    expect(ids.filter((i) => i === "pocket/POCKET_D6.00")).toHaveLength(1);
    expect(anchors.some((a) => a.kind === "part")).toBe(false);
    expect(anchors.find((a) => a.id === "pocket/POCKET_D6.00")!.part).toBeNull();
  });

  test("hostile job shapes derive controls only, never crash", () => {
    for (const job of [null, 42, "x", [], { parts: "no", layers: [null, 7, {}] }]) {
      const anchors = anchorsForJob(job);
      expect(anchors.length).toBeGreaterThan(0);
      expect(anchors.every((a) => a.kind === "control")).toBe(true);
    }
  });
});

describe("threads storage (V5.4a)", () => {
  test("create/read/reply/resolve/reopen; refusals by name write nothing", async () => {
    const dir = syntheticJobDir();
    try {
      expect(readThreads(dir)).toEqual({ threads: [], corruptLines: [] });
      expect(existsSync(join(dir, "threads.json"))).toBe(false);

      await expectRefusal(
        createThread(dir, { anchorId: "pocket/NOPE", body: "hi" }),
        "anchor_unknown",
      );
      await expectRefusal(
        createThread(dir, { anchorId: "control/nope", body: "hi" }),
        "anchor_unknown",
      );
      await expectRefusal(
        createThread(dir, { anchorId: "part/P01_P01", body: "  " }),
        "thread_body_required",
      );
      expect(existsSync(join(dir, "threads.json"))).toBe(false);

      const thread = await createThread(dir, {
        anchorId: "pocket/P01_P01__POCKET_D6.00",
        author: "brandon", body: "Check depth",
      });
      expect(thread.id).toBe("thread-1");
      expect(thread).toMatchObject({ status: "open", anchor_status: "anchored" });

      await appendThreadMessage(dir, thread.id, { author: "agent", body: "Checked" });
      await expectRefusal(
        appendThreadMessage(dir, "thread-99", { body: "hi" }),
        "thread_not_found",
      );
      await expectRefusal(setThreadResolved(dir, thread.id, false), "thread_not_resolved");
      const resolved = await setThreadResolved(dir, thread.id, true, { author: "brandon" });
      expect(resolved.status).toBe("resolved");
      expect(resolved.messages).toHaveLength(2);
      await expectRefusal(setThreadResolved(dir, thread.id, true), "thread_already_resolved");
      const reopened = await setThreadResolved(dir, thread.id, false);
      expect(reopened.status).toBe("open");

      const { threads, corruptLines } = readThreads(dir);
      expect(corruptLines).toEqual([]);
      expect(threads).toHaveLength(1);
      expect(threads[0]!.messages.map((m) => m.body)).toEqual(["Check depth", "Checked"]);
      // job.json untouched by all of it.
      expect(JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")).job_id)
        .toBe("synthetic");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("corrupt lines named by number; truncated tail keeps its line", async () => {
    const dir = syntheticJobDir();
    try {
      const created = JSON.stringify({
        v: 1, seq: 1, ts: "2026-12-23T00:00:00.000Z", type: "thread_created",
        thread_id: "thread-1",
        anchor: {
          id: "part/P01_P01", data_role: "part", kind: "part",
          part: "P01_P01", feature: "P01_P01", label: "P01",
        },
        author: "seed", body: "seeded",
      });
      const lines = [
        created,
        "{bad json",
        JSON.stringify({ v: 1, seq: 3, ts: "t", type: "thread_created", thread_id: "thread-1", anchor: {}, author: "x", body: "dup" }),
        JSON.stringify({ v: 1, seq: 4, ts: "t", type: "thread_message", thread_id: "thread-99", author: "x", body: "ghost" }),
        JSON.stringify({ v: 1, seq: 5, ts: "t", type: "thread_resolved", thread_id: "thread-1", author: "x" }),
        JSON.stringify({ v: 1, seq: 6, ts: "t", type: "thread_resolved", thread_id: "thread-1", author: "x" }),
        '{"v":1,"seq":7,"type":"thread_mess',
      ];
      writeFileSync(join(dir, "threads.json"), lines.join("\n"));
      const before = readThreads(dir);
      expect(before.threads).toHaveLength(1);
      expect(before.threads[0]!.status).toBe("resolved");
      expect(before.corruptLines).toEqual([2, 3, 4, 6, 7]);

      const next = await createThread(dir, {
        anchorId: "control/run-gcode", author: "agent", body: "after damage",
      });
      expect(next.id).toBe("thread-8");
      const raw = readFileSync(join(dir, "threads.json"), "utf-8").split("\n");
      expect(raw[6]).toBe('{"v":1,"seq":7,"type":"thread_mess');
      expect(JSON.parse(raw[7]!).thread_id).toBe("thread-8");
      expect(readThreads(dir).threads).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("concurrent creates: all present, seq contiguous, ids unique", async () => {
    const dir = syntheticJobDir();
    try {
      const created = await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          createThread(dir, {
            anchorId: "part/P01_P01", author: `a${i}`, body: `note ${i}`,
          })),
      );
      expect(new Set(created.map((t) => t.id)).size).toBe(20);
      const records = readFileSync(join(dir, "threads.json"), "utf-8")
        .trim().split("\n").map((l) => JSON.parse(l));
      expect(records.map((r: Obj) => r.seq)).toEqual(
        Array.from({ length: 20 }, (_, i) => i + 1),
      );
      expect(readThreads(dir).threads).toHaveLength(20);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("renamed feature / deleted part orphan by name, never re-pointed", async () => {
    const dir = syntheticJobDir();
    try {
      const pocket = await createThread(dir, {
        anchorId: "pocket/P01_P01__POCKET_D6.00", author: "brandon", body: "depth?",
      });
      const part = await createThread(dir, {
        anchorId: "part/P02_P02", author: "agent", body: "lid note",
      });
      // Rename the P01 pocket (P02 pocket survives, similar)
      // and delete part P02 entirely.
      const job = jobJson({
        parts: [{ name: "P01_P01", label: "P01" }],
        layers: [
          { layer: "P01_P01__POCKET_D6.50", operation: "pocket", part: "P01_P01" },
          { layer: "P02_P02__POCKET_D5.00", operation: "pocket", part: "P02_P02" },
        ],
      });
      writeFileSync(join(dir, "job.json"), JSON.stringify(job) + "\n");
      const { threads } = readThreads(dir);
      const orphanedPocket = threads.find((t) => t.id === pocket.id)!;
      expect(orphanedPocket.anchor_status).toBe("orphaned");
      expect(orphanedPocket.anchor_error).toBe("anchor_orphaned");
      expect(orphanedPocket.anchor.id).toBe("pocket/P01_P01__POCKET_D6.00");
      expect(orphanedPocket.anchor.feature).toBe("P01_P01__POCKET_D6.00");
      const orphanedPart = threads.find((t) => t.id === part.id)!;
      expect(orphanedPart.anchor_status).toBe("orphaned");
      expect(orphanedPart.anchor.id).toBe("part/P02_P02");
      // Control threads never orphan.
      const control = await createThread(dir, {
        anchorId: "control/save-prefs", author: "agent", body: "prefs",
      });
      expect(control.anchor_status).toBe("anchored");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("hostile author/body sanitized and capped", async () => {
    const dir = syntheticJobDir();
    try {
      const thread = await createThread(dir, {
        anchorId: "part/P01_P01",
        author: "evil\u0000" + "x".repeat(500),
        body: "hi\u0007 there\nsecond line" + "y".repeat(9000),
      });
      const msg = thread.messages[0]!;
      expect(msg.author).not.toContain("\u0000");
      expect(msg.author.length).toBeLessThanOrEqual(128);
      expect(msg.body).not.toContain("\u0007");
      expect(msg.body).toContain("second line");
      expect(msg.body.length).toBeLessThanOrEqual(8000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("swap preserves threads.json byte-for-byte; outputs never hash it", async () => {
    const dir = syntheticJobDir();
    const tmp = mkdtempSync(join(SCRATCH, "anchor-swap-tmp-"));
    try {
      await createThread(dir, {
        anchorId: "pocket/P01_P01__POCKET_D6.00", author: "brandon", body: "depth?",
      });
      const bytes = readFileSync(join(dir, "threads.json"), "utf-8");
      writeFileSync(join(tmp, "job.json"), JSON.stringify(jobJson({ job_id: "replannned" })));
      swapIntoPlace(tmp, dir);
      expect(readFileSync(join(dir, "threads.json"), "utf-8")).toBe(bytes);
      expect(collectOutputs(dir).map((o) => o.file)).not.toContain("threads.json");
      expect(readThreads(dir).threads[0]!.anchor_status).toBe("anchored");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("missing job refuses job_not_found by name", async () => {
    const dir = mkdtempSync(join(SCRATCH, "anchor-nojob-"));
    try {
      expect(() => readThreads(dir)).toThrow();
      let caught: unknown = null;
      try {
        readThreads(dir);
      } catch (e) {
        caught = e;
      }
      expect(errorName(caught)).toBe("job_not_found");
      await expectRefusal(
        createThread(dir, { anchorId: "part/P01_P01", body: "hi" }),
        "job_not_found",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
