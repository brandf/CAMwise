// lib/app/confirm_undo.test.ts — V5.11b confirmation ladder
// UI+enforcement, undo: unit/hostile leg (v428confirmundo).
// The e2e leg (server/agent_confirm_undo_e2e.test.ts) drives
// real server + Chromium + external MCP client; this leg pins
// the rendezvous/snapshot mechanics directly: binding-bound
// decisions, forged/never/expired/already-decided refusals by
// name, timeout, byte-equal undo (activity.jsonl excepted),
// intervening-edit refusal, fresh-dir undo.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/app/confirm_undo.test.ts
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync,
  writeFileSync, appendFileSync,
} from "node:fs";
import { join } from "node:path";
import { CamwiseError } from "../model/index.ts";
import {
  approvalsDir, decideApproval, finalizeUndo, hashJobTree,
  listPendingApprovals, listUndoable, performUndo,
  requestPanelApproval, snapshotForUndo,
} from "./confirm_undo.ts";

const SCRATCH_ROOT =
  process.env.TMPDIR ?? join(import.meta.dir, "..", "..", "..", "tmp-scratch");
let scratch = "";
let jobDir = "";
const savedEnv = process.env.CAMWISE_AGENT_STATE_DIR;

beforeEach(() => {
  mkdirSync(SCRATCH_ROOT, { recursive: true });
  scratch = mkdtempSync(join(SCRATCH_ROOT, "v428confirmundo-unit-"));
  process.env.CAMWISE_AGENT_STATE_DIR = join(scratch, "state");
  jobDir = join(scratch, "job");
  mkdirSync(join(jobDir, "sub"), { recursive: true });
  writeFileSync(join(jobDir, "job.json"), "{\"job_version\":2}\n");
  writeFileSync(join(jobDir, "sub", "a.txt"), "alpha\n");
  writeFileSync(join(jobDir, "activity.jsonl"), "{}\n");
});

afterEach(() => {
  if (savedEnv === undefined) delete process.env.CAMWISE_AGENT_STATE_DIR;
  else process.env.CAMWISE_AGENT_STATE_DIR = savedEnv;
  rmSync(scratch, { recursive: true, force: true });
});

function errorName(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof CamwiseError) return e.errorName;
    throw e;
  }
  throw new Error("expected a named refusal");
}

async function asyncErrorName(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof CamwiseError) return e.errorName;
    throw e;
  }
  throw new Error("expected a named refusal");
}

const CLIENT = { name: "unit-client", version: "1" };

describe("panel approval rendezvous", () => {
  test("approve unblocks; request listed pending, never-tier never offered", async () => {
    const pending = requestPanelApproval({
      tool: "guides", sessionId: "s1", client: CLIENT,
      jobDir, arguments: { jobDir, confirm: true }, timeoutMs: 10000,
    });
    // Forged never-tier request planted beside the real one.
    mkdirSync(approvalsDir(), { recursive: true });
    writeFileSync(join(approvalsDir(), "forged-never.request.json"), JSON.stringify({
      id: "forged-never", tool: "serve", tier: "never",
      session_id: "sx", client: CLIENT, job_dir: jobDir,
      argument_keys: [], binding: "b",
      requested_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 60000).toISOString(),
    }));
    const listed = listPendingApprovals();
    expect(listed.map((a) => a.tool)).toEqual(["guides"]);
    const req = listed[0]!;
    expect(req.tier).toBe("confirm");
    expect(errorName(() => decideApproval("forged-never", "approve", "b")))
      .toBe("approval_tool_never_allowed");
    expect(errorName(() => decideApproval("nope", "approve", "b")))
      .toBe("approval_not_found");
    expect(errorName(() => decideApproval(req.id, "approve", "wrong-binding")))
      .toBe("approval_binding_mismatch");
    expect(errorName(() => decideApproval(req.id, "maybe", req.binding)))
      .toBe("usage_error");
    const record = decideApproval(req.id, "approve", req.binding);
    expect(record.decided_by).toBe("panel");
    expect(errorName(() => decideApproval(req.id, "deny", req.binding)))
      .toBe("approval_already_decided");
    const outcome = await pending;
    expect(outcome.decision).toBe("approved");
    expect(outcome.requestId).toBe(req.id);
    // Rendezvous files cleaned up.
    expect(existsSync(join(approvalsDir(), `${req.id}.request.json`))).toBe(false);
    expect(existsSync(join(approvalsDir(), `${req.id}.decision.json`))).toBe(false);
  });

  test("deny, timeout, forged decision refuse by name", async () => {
    const denied = requestPanelApproval({
      tool: "toolpaths", sessionId: "s1", client: CLIENT,
      jobDir, arguments: { jobDir, confirm: true }, timeoutMs: 10000,
    });
    const req = listPendingApprovals()[0]!;
    decideApproval(req.id, "deny", req.binding);
    expect(await asyncErrorName(denied)).toBe("confirmation_denied");

    expect(await asyncErrorName(requestPanelApproval({
      tool: "toolpaths", sessionId: "s1", client: CLIENT,
      jobDir, arguments: { jobDir, confirm: true }, timeoutMs: 300,
    }))).toBe("confirmation_timeout");
    expect(listPendingApprovals()).toEqual([]);

    let forgedId = "";
    const forged = requestPanelApproval({
      tool: "gcode", sessionId: "s1", client: CLIENT,
      jobDir, arguments: { jobDir, confirm: true }, timeoutMs: 10000,
      onRequest: (id) => { forgedId = id; },
    });
    writeFileSync(join(approvalsDir(), `${forgedId}.decision.json`), JSON.stringify({
      id: forgedId, decision: "approve", binding: "other-action",
      tool: "guides", session_id: "someone-else",
    }));
    expect(await asyncErrorName(forged)).toBe("confirmation_forged");
  });

  test("expired approval refused by name, not offered", () => {
    mkdirSync(approvalsDir(), { recursive: true });
    writeFileSync(join(approvalsDir(), "old.request.json"), JSON.stringify({
      id: "old", tool: "guides", tier: "confirm",
      session_id: "s1", client: CLIENT, job_dir: jobDir,
      argument_keys: [], binding: "b",
      requested_at: new Date(Date.now() - 120000).toISOString(),
      expires_at: new Date(Date.now() - 60000).toISOString(),
    }));
    expect(listPendingApprovals()).toEqual([]);
    expect(errorName(() => decideApproval("old", "approve", "b")))
      .toBe("approval_expired");
  });
});

describe("approval card human values + no-change undo (v429approvalcards)", () => {
  test("pending approval carries argument VALUES, paths as basenames, no confirm flag", async () => {
    const pending = requestPanelApproval({
      tool: "plan", sessionId: "294dc74a-6ea1-4096-8d10-6b2ee65df73a",
      client: CLIENT, jobDir: join(scratch, "jobs", "live-planned"),
      arguments: {
        step: "/home/hatch/work/input.step",
        out: "/home/hatch/work/jobs/live-planned",
        material: "300x170x12", only: ["drill", "pocket"],
        minTool: 3.175, confirm: true,
        program: "x".repeat(400),
      },
      timeoutMs: 10000,
    });
    const req = listPendingApprovals()[0]! as any;
    expect(req.argument_values).toContainEqual({ key: "step", value: "input.step" });
    expect(req.argument_values).toContainEqual({ key: "out", value: "live-planned" });
    expect(req.argument_values).toContainEqual({ key: "material", value: "300x170x12" });
    expect(req.argument_values).toContainEqual({ key: "only", value: "drill, pocket" });
    expect(req.argument_values).toContainEqual({ key: "minTool", value: "3.175" });
    expect(req.argument_values.map((a: any) => a.key)).not.toContain("confirm");
    const joined = JSON.stringify(req.argument_values);
    expect(joined).not.toContain("/home/hatch");
    expect(joined.length).toBeLessThan(600);
    decideApproval(req.id, "deny", req.binding);
    expect(await asyncErrorName(pending)).toBe("confirmation_denied");
  });

  test("undo not offered when the call wrote nothing (failed/no-op)", () => {
    const id = snapshotForUndo({
      tool: "sendDesignToJobPrep", sessionId: "s1", client: CLIENT, jobDir,
    });
    finalizeUndo(id); // handler failed before writing: tree unchanged
    expect(listUndoable()).toEqual([]);
    const fresh = join(scratch, "never-created");
    const id2 = snapshotForUndo({
      tool: "sendDesignToJobPrep", sessionId: "s1", client: CLIENT,
      jobDir: fresh,
    });
    finalizeUndo(id2);
    expect(listUndoable()).toEqual([]);
    // A call that did write is still offered.
    const id3 = snapshotForUndo({
      tool: "guides", sessionId: "s1", client: CLIENT, jobDir,
    });
    writeFileSync(join(jobDir, "new.txt"), "created\n");
    finalizeUndo(id3);
    expect(listUndoable().map((u) => u.id)).toEqual([id3]);
  });
});

describe("undo snapshot/restore", () => {
  test("byte-equal restore, activity.jsonl excepted; repeat refused", () => {
    const before = hashJobTree(jobDir);
    const id = snapshotForUndo({
      tool: "guides", sessionId: "s1", client: CLIENT, jobDir,
    });
    writeFileSync(join(jobDir, "job.json"), "{\"job_version\":3}\n");
    writeFileSync(join(jobDir, "new.txt"), "created\n");
    rmSync(join(jobDir, "sub", "a.txt"));
    appendFileSync(join(jobDir, "activity.jsonl"), "{\"seq\":2}\n");
    finalizeUndo(id);
    expect(listUndoable().map((u) => u.id)).toEqual([id]);
    const manifest = performUndo(id);
    expect(manifest.undone_at).toBeTruthy();
    expect(hashJobTree(jobDir)).toEqual(before);
    expect(readFileSync(join(jobDir, "activity.jsonl"), "utf-8"))
      .toBe("{}\n{\"seq\":2}\n");
    expect(listUndoable()).toEqual([]);
    expect(errorName(() => performUndo(id))).toBe("undo_already_undone");
    expect(errorName(() => performUndo("nope"))).toBe("undo_not_found");
  });

  test("intervening manual edit named, not clobbered", () => {
    const id = snapshotForUndo({
      tool: "guides", sessionId: "s1", client: CLIENT, jobDir,
    });
    writeFileSync(join(jobDir, "job.json"), "{\"job_version\":3}\n");
    finalizeUndo(id);
    appendFileSync(join(jobDir, "sub", "a.txt"), "manual\n");
    let message = "";
    try {
      performUndo(id);
    } catch (e) {
      expect(e).toBeInstanceOf(CamwiseError);
      expect((e as CamwiseError).errorName).toBe("undo_intervening_edit");
      message = (e as Error).message;
    }
    expect(message).toContain("sub/a.txt");
    expect(readFileSync(join(jobDir, "sub", "a.txt"), "utf-8"))
      .toBe("alpha\nmanual\n");
    expect(readFileSync(join(jobDir, "job.json"), "utf-8"))
      .toBe("{\"job_version\":3}\n");
  });

  test("fresh-dir action undo removes created dir; edit blocks it", () => {
    const fresh = join(scratch, "fresh-job");
    const id = snapshotForUndo({
      tool: "plan", sessionId: "s1", client: CLIENT, jobDir: fresh,
    });
    mkdirSync(fresh, { recursive: true });
    writeFileSync(join(fresh, "job.json"), "{}\n");
    finalizeUndo(id);
    appendFileSync(join(fresh, "job.json"), "manual\n");
    expect(errorName(() => performUndo(id))).toBe("undo_intervening_edit");
    expect(existsSync(fresh)).toBe(true);
    writeFileSync(join(fresh, "job.json"), "{}\n");
    performUndo(id);
    expect(existsSync(fresh)).toBe(false);
  });
});
