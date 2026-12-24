// V5.5 highlight intents (v428highlight) — unit/hostile leg.
// Bench e2e leg: server/highlight_e2e.test.ts.
//
// Verify-first on base 114dda45 (= v4 HEAD): anchor model +
// thread UI landed (V5.4a/b — anchors derived from job.json,
// data-anchor-id on part/clamp/feature elements, control
// registry), but no highlight surface exists anywhere:
// lib/app/highlight_intents.ts missing, no /highlights API in
// server/server.ts, no highlight rendering in agent-panel.ts
// (grep clean). The agent cannot point at a control/row/
// preview feature to show a problem or suggest a change.
//
// Contract this leg pins (M2 implements it):
//   - Agent emits a highlight intent (show/problem/changed/
//     suggest) bound to a stable anchor id; stored append-only
//     in <jobDir>/highlights.json (JSON-lines events, threads
//     discipline). Highlighting never mutates job state: the
//     only job file written is highlights.json, preserved
//     byte-for-byte across re-plan swap, never in outputs.
//   - Unknown anchor refuses anchor_unknown by name, unknown
//     intent highlight_intent_unknown; both write nothing.
//   - Supersede: a new highlight on an anchor with an active
//     highlight replaces it, named both ways (new.supersedes,
//     old status superseded + superseded_by); one active
//     highlight per anchor, other anchors unaffected.
//   - Dismiss clears the active highlight; dismissing a
//     dismissed/superseded highlight refuses
//     highlight_not_active, unknown id highlight_not_found.
//   - Orphaned anchor (feature renamed/deleted) reads back
//     anchor_orphaned on the original snapshot, never
//     re-pointed; dismiss still works on an orphan.
//   - Corrupt lines tolerated by name + line number; hostile
//     message/author sanitized + capped (rendering is
//     textContent-only, pinned in the e2e leg).
//   - Five-job replan pins exact (highlighting moves no plan).
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/app/highlight_intents.test.ts
import { describe, expect, test } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  createHighlight, dismissHighlight, HIGHLIGHT_INTENTS,
  readHighlights,
} from "./highlight_intents.ts";
import { collectOutputs, swapIntoPlace } from "./assemble.ts";
import { replanJob } from "../pipeline/toolplan.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = process.env.TMPDIR ?? join(REPO, "..", "tmp-scratch");
const BENCH = join(REPO, "docs-v4", "bench", "runs", "jobs");

type Obj = Record<string, any>;

function jobJson(over: Obj = {}): Obj {
  return {
    job_version: 3,
    job_id: "synthetic",
    parts: [{ name: "P01_P01", label: "P01" }, { name: "P02_P02", label: "P02" }],
    layers: [
      { layer: "P01_P01__POCKET_D6.00", operation: "pocket", part: "P01_P01" },
      { layer: "P02_P02__POCKET_D5.00", operation: "pocket", part: "P02_P02" },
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
  const dir = mkdtempSync(join(SCRATCH, "highlight-unit-job-"));
  writeFileSync(join(dir, "job.json"), JSON.stringify(job) + "\n");
  return dir;
}

async function expectRefusal(p: Promise<unknown>, name: string): Promise<void> {
  let caught: unknown = null;
  try { await p; } catch (e) { caught = e; }
  expect((caught as Obj)?.errorName ?? String(caught)).toBe(name);
}

const POCKET = "pocket/P01_P01__POCKET_D6.00";

describe("highlight intents (V5.5)", () => {
  test("each intent creates an active highlight on its anchor", async () => {
    expect([...HIGHLIGHT_INTENTS]).toEqual(
      ["show", "problem", "changed", "suggest"]);
    const dir = syntheticJobDir();
    const anchors = ["part/P01_P01", POCKET, "clamp/test-tt-clamp@70,84",
      "control/layout-preview"];
    for (let i = 0; i < 4; i++) {
      const h = await createHighlight(dir, {
        anchorId: anchors[i], intent: HIGHLIGHT_INTENTS[i],
        message: `look here ${i}`,
      });
      expect(h.status).toBe("active");
      expect(h.intent).toBe(HIGHLIGHT_INTENTS[i]!);
      expect(h.anchor.id).toBe(anchors[i]!);
      expect(h.anchor_status).toBe("anchored");
      expect(h.author).toBe("agent");
      expect(h.supersedes).toBeNull();
    }
    const { highlights, corruptLines } = readHighlights(dir);
    expect(corruptLines).toEqual([]);
    expect(highlights.filter((h) => h.status === "active")).toHaveLength(4);
  });

  test("unknown anchor / unknown intent refuse by name, write nothing", async () => {
    const dir = syntheticJobDir();
    await expectRefusal(
      createHighlight(dir, { anchorId: "pocket/NOPE", intent: "show" }),
      "anchor_unknown");
    await expectRefusal(
      createHighlight(dir, { anchorId: POCKET, intent: "explode" }),
      "highlight_intent_unknown");
    await expectRefusal(
      createHighlight(dir, { anchorId: "control/not-a-control", intent: "show" }),
      "anchor_unknown");
    expect(existsSync(join(dir, "highlights.json"))).toBe(false);
  });

  test("supersede replaces active on same anchor, named both ways", async () => {
    const dir = syntheticJobDir();
    const first = await createHighlight(dir, {
      anchorId: POCKET, intent: "problem", message: "floor too deep",
    });
    const other = await createHighlight(dir, {
      anchorId: "part/P01_P01", intent: "show", message: "this part",
    });
    const second = await createHighlight(dir, {
      anchorId: POCKET, intent: "changed", message: "depth fixed",
    });
    expect(second.supersedes).toBe(first.id);
    const { highlights } = readHighlights(dir);
    const byId = new Map(highlights.map((h) => [h.id, h]));
    expect(byId.get(first.id)!.status).toBe("superseded");
    expect(byId.get(first.id)!.superseded_by).toBe(second.id);
    expect(byId.get(second.id)!.status).toBe("active");
    expect(byId.get(other.id)!.status).toBe("active");
    expect(highlights.filter(
      (h) => h.status === "active" && h.anchor.id === POCKET)).toHaveLength(1);
  });

  test("dismiss clears; re-dismiss / superseded / unknown refuse by name", async () => {
    const dir = syntheticJobDir();
    const first = await createHighlight(dir, {
      anchorId: POCKET, intent: "problem", message: "x",
    });
    const second = await createHighlight(dir, {
      anchorId: POCKET, intent: "suggest", message: "y",
    });
    await expectRefusal(
      dismissHighlight(dir, first.id, { author: "Brandon" }),
      "highlight_not_active");
    const dismissed = await dismissHighlight(
      dir, second.id, { author: "Brandon" });
    expect(dismissed.status).toBe("dismissed");
    await expectRefusal(
      dismissHighlight(dir, second.id, { author: "Brandon" }),
      "highlight_not_active");
    await expectRefusal(
      dismissHighlight(dir, "highlight-999", { author: "Brandon" }),
      "highlight_not_found");
    expect(readHighlights(dir).highlights
      .filter((h) => h.status === "active")).toHaveLength(0);
    // A fresh highlight after dismiss supersedes nothing.
    const third = await createHighlight(dir, {
      anchorId: POCKET, intent: "show", message: "again",
    });
    expect(third.supersedes).toBeNull();
    expect(third.status).toBe("active");
  });

  test("orphaned anchor named on snapshot, never re-pointed; dismiss works", async () => {
    const dir = syntheticJobDir();
    const h = await createHighlight(dir, {
      anchorId: POCKET, intent: "problem", message: "floor?",
    });
    const job = jobJson();
    job.layers[0].layer = "P01_P01__POCKET_D6.50";
    writeFileSync(join(dir, "job.json"), JSON.stringify(job) + "\n");
    const { highlights } = readHighlights(dir);
    expect(highlights).toHaveLength(1);
    expect(highlights[0]!.anchor_status).toBe("orphaned");
    expect(highlights[0]!.anchor_error).toBe("anchor_orphaned");
    expect(highlights[0]!.anchor.id).toBe(POCKET);
    expect(highlights[0]!.status).toBe("active");
    const dismissed = await dismissHighlight(dir, h.id, { author: "Brandon" });
    expect(dismissed.status).toBe("dismissed");
    expect(dismissed.anchor.id).toBe(POCKET);
  });

  test("corrupt lines named by number; hostile text sanitized + capped", async () => {
    const dir = syntheticJobDir();
    const h = await createHighlight(dir, {
      anchorId: POCKET, intent: "problem",
      message: `<img src=x onerror="x">\u0007 floor`,
      author: "agent\u0000x",
    });
    expect(h.message).toContain("<img");
    expect(h.message).not.toContain("\u0007");
    expect(h.author).not.toContain("\u0000");
    const path = join(dir, "highlights.json");
    const good = readFileSync(path, "utf-8");
    writeFileSync(path, good + "not json\n" +
      JSON.stringify({ v: 1, seq: 99, type: "highlight_dismissed",
        highlight_id: "highlight-404", ts: "t", author: "x" }) + "\n" +
      '{"truncated"');
    const { highlights, corruptLines } = readHighlights(dir);
    expect(highlights.filter((x) => x.status === "active")).toHaveLength(1);
    expect(corruptLines).toEqual([2, 3, 4]);
    // Next append lands on its own line after the damage.
    const next = await createHighlight(dir, {
      anchorId: "part/P01_P01", intent: "show", message: "ok",
    });
    expect(next.status).toBe("active");
    expect(readHighlights(dir).highlights
      .filter((x) => x.status === "active")).toHaveLength(2);
  });

  test("concurrent creates on one anchor: exactly one active", async () => {
    const dir = syntheticJobDir();
    const made = await Promise.all([0, 1, 2].map((i) =>
      createHighlight(dir, {
        anchorId: POCKET, intent: "show", message: `m${i}`,
      })));
    expect(new Set(made.map((h) => h.id)).size).toBe(3);
    const { highlights } = readHighlights(dir);
    expect(highlights.filter((h) => h.status === "active")).toHaveLength(1);
    expect(highlights.filter((h) => h.status === "superseded")).toHaveLength(2);
  });

  test("swap preserves highlights.json; outputs never hash it", async () => {
    const dir = syntheticJobDir();
    await createHighlight(dir, {
      anchorId: POCKET, intent: "show", message: "keep me",
    });
    writeFileSync(join(dir, "plan.txt"), "old\n");
    const before = readFileSync(join(dir, "highlights.json"), "utf-8");
    expect(collectOutputs(dir).map((o) => o.file))
      .not.toContain("highlights.json");
    const fresh = syntheticJobDir();
    writeFileSync(join(fresh, "plan.txt"), "new\n");
    swapIntoPlace(fresh, dir);
    expect(readFileSync(join(dir, "highlights.json"), "utf-8")).toBe(before);
    expect(readFileSync(join(dir, "plan.txt"), "utf-8")).toBe("new\n");
    expect(readHighlights(dir).highlights[0]!.message).toBe("keep me");
  });
});

describe("five-job replan pins exact (highlighting moves no plan)", () => {
  const PINS: Record<string, [number, number]> = {
    container: [246.2, 120], // v428chipthinning ADc feed-up pins (ADb 247.9/172.5/215.7/687.3/5387.8, cap1 exact)
    real_container_auto: [171.3, 240],
    machined: [214.5, 120],
    eight_parts: [685.9, 120],
    kookabus: [5383.6, 360],
  };
  for (const [name, pin] of Object.entries(PINS)) {
    test.skipIf(!existsSync(join(BENCH, name, "job.json")))(
      `${name}: replan ${pin[0]}/${pin[1]}`,
      () => {
        const job = JSON.parse(
          readFileSync(join(BENCH, name, "job.json"), "utf-8")) as Obj;
        const cfg = job.config_snapshot.libraries.preferences.contents.toolplan;
        const r = replanJob(job as never, cfg as never) as Obj;
        expect(r.error).toBeNull();
        expect([r.plans[0].cutting_seconds, r.plans[0].change_seconds])
          .toEqual(pin);
      }, 60_000);
  }
});
