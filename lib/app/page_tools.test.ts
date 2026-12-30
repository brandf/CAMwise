// lib/app/page_tools.test.ts — V5.6 page navigation/automation
// tools (v428pagetools) unit leg.
//
// Verify-first on base 505f3f26 (= v4 HEAD, probe in
// tmp-scratch): tools/list is the ten library stage tools
// only; pageState/pageNavigate/pageSetField/pageTrigger are
// all unknown tool (-32602). The agent can call library
// stages and talk in the panel but cannot drive the page
// Brandon is looking at, so page state and agent state
// diverge.
//
// Contract this leg pins (M2 implements it):
//   - Named page tools over stable anchors/data-role controls,
//     never click scripting / selectors / markup:
//       pageState    auto    read last page-reported state
//       pageNavigate auto    {tab} one of the registered tabs
//       pageSetField confirm {control, value, confirm:true}
//       pageTrigger  confirm {action, confirm:true}
//     Ask-tier (confirm) blocks for panel approval in mcp.ts
//     (existing ladder); without confirm:true the call refuses
//     confirmation_required before anything is published.
//     Never-tier page actions (serve/init/build-view3d) refuse
//     tool_never_allowed and are never listed as choices.
//   - Unknown tab/control/action refuse by name
//     (page_tab_unknown / page_control_unknown /
//     page_action_unknown) before any approval prompt or
//     command publish. Hostile values (markup/script, bad
//     choice, negative/non-finite number, control chars)
//     refuse page_value_invalid by name, never injected.
//     Control ids accept the anchor form control/<field>.
//   - Rendezvous is file-based under the shared agent-state
//     root (MCP process / web server / page are separate):
//     MCP publishes a bound command, the page answers through
//     the web server, MCP validates the binding — a forged
//     result refuses page_result_forged, no page answering
//     within the timeout refuses page_unavailable, and
//     pageState with no fresh heartbeat refuses
//     page_unavailable (stale state is never served as fact).
//   - Page-reported state is sanitized server-side: known
//     tabs/fields only, strings capped + control-stripped.
//   - v429pagecontrol: pageSetField on a control the fresh
//     heartbeat does not report rendered (Result view, Setup
//     form behind Edit options; or another tab) refuses
//     page_control_not_rendered BEFORE approval/publish with
//     the true remedy (Edit options on Job prep, else
//     navigate to the control's tab) — never "navigate to
//     job-prep" while already there, no approval wasted. No
//     fresh heartbeat refuses page_unavailable likewise.
//   - Five-job replan pins exact (page tools move no plan).
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/app/page_tools.test.ts
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { CamwiseError } from "../model/index.ts";
import { replanJob } from "../pipeline/toolplan.ts";
import {
  answerPageCommand,
  callPageTool,
  listPendingPageCommands,
  PAGE_ACTIONS,
  PAGE_FIELDS,
  PAGE_TABS,
  pageApprovalSummary,
  pageTool,
  pageToolDescriptors,
  readPageState,
  recordPageState,
  sanitizePageState,
  validatePageArgs,
} from "./page_tools.ts";

type Obj = Record<string, any>;

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH_ROOT = process.env.TMPDIR ?? join(REPO, "..", "tmp-scratch");
const SCRATCH = join(SCRATCH_ROOT, `v428pagetools-unit-${process.pid}`);
const STATE_DIR = join(SCRATCH, "agent-state");
const BENCH = join(REPO, "docs-v4", "bench", "runs", "jobs");

const SESSION = { sessionId: "unit-session", client: { name: "unit", version: "0" } };

async function errorName(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (e) {
    if (e instanceof CamwiseError) return e.errorName;
    throw e;
  }
  throw new Error("expected a named refusal, call succeeded");
}

async function errorOf(promise: Promise<unknown>): Promise<CamwiseError> {
  try {
    await promise;
  } catch (e) {
    if (e instanceof CamwiseError) return e;
    throw e;
  }
  throw new Error("expected a named refusal, call succeeded");
}

function errorNameSync(run: () => unknown): string {
  try {
    run();
  } catch (e) {
    if (e instanceof CamwiseError) return e.errorName;
    throw e;
  }
  throw new Error("expected a named refusal, call succeeded");
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Simulate the page: wait for the published command, answer
 * it with the given state (or refusal), return the command. */
async function answerNext(
  answer: { ok: boolean; error?: string; message?: string; state?: Obj },
): Promise<Obj> {
  const deadline = Date.now() + 5000;
  for (;;) {
    const pending = listPendingPageCommands();
    if (pending.length > 0) {
      const cmd = pending[0] as Obj;
      answerPageCommand(cmd.id, { binding: cmd.binding, ...answer });
      return cmd;
    }
    if (Date.now() > deadline) throw new Error("no page command published");
    await sleep(20);
  }
}

const STATE = {
  tab: "job-prep",
  tabs: ["job-prep", "jobs", "tools", "clamps-machine", "preferences"],
  fields: {
    step_path: "/x/container.step", material: "300x170x12",
    plan: "", mode: "full", min_tool: "", only: "", auto: true,
  },
  job_id: null,
  status: null,
  run_enabled: true,
};

beforeEach(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
  mkdirSync(STATE_DIR, { recursive: true });
  process.env.CAMWISE_AGENT_STATE_DIR = STATE_DIR;
  process.env.CAMWISE_PAGE_TIMEOUT_MS = "3000";
});

afterEach(() => {
  delete process.env.CAMWISE_AGENT_STATE_DIR;
  delete process.env.CAMWISE_PAGE_TIMEOUT_MS;
  rmSync(SCRATCH, { recursive: true, force: true });
});

describe("page tool registry + ladder tiers", () => {
  test("tabs/fields/actions are the stable page anchors", () => {
    expect([...PAGE_TABS]).toEqual(
      ["job-prep", "jobs", "design", "tools", "clamps-machine", "preferences"]);
    expect([...PAGE_FIELDS]).toEqual(
      ["step_path", "material", "plan", "mode", "min_tool", "only", "auto",
      "design_source", "design_program"]);
    expect(PAGE_ACTIONS["plan"]).toBe("confirm");
    expect(PAGE_ACTIONS["serve"]).toBe("never");
    expect(PAGE_ACTIONS["init"]).toBe("never");
    expect(PAGE_ACTIONS["build-view3d"]).toBe("never");
    expect(PAGE_ACTIONS["design-load"]).toBe("never");
    expect(PAGE_ACTIONS["design-edit-apply"]).toBe("never");
    expect(PAGE_ACTIONS["design-send-job-prep"]).toBe("never");
  });

  test("descriptors: state/navigate auto, set/trigger confirm, never unlisted", () => {
    const descriptors = pageToolDescriptors();
    expect(descriptors.map((d) => d.name)).toEqual(
      ["pageState", "pageNavigate", "pageSetField", "pageTrigger"]);
    const tier = (name: string) =>
      descriptors.find((d) => d.name === name)!.confirmationTier;
    expect(tier("pageState")).toBe("auto");
    expect(tier("pageNavigate")).toBe("auto");
    expect(tier("pageSetField")).toBe("confirm");
    expect(tier("pageTrigger")).toBe("confirm");
    for (const d of descriptors) {
      const schema = d.inputSchema as { properties: Obj };
      expect("confirm" in schema.properties)
        .toBe(d.confirmationTier === "confirm");
    }
    const trigger = descriptors.find((d) => d.name === "pageTrigger")!;
    const actionEnum = (trigger.inputSchema as Obj)
      .properties.action.enum as string[];
    expect(actionEnum).toContain("plan");
    for (const never of ["serve", "init", "build-view3d",
      "design-load", "design-edit-apply", "design-send-job-prep"]) {
      expect(actionEnum).not.toContain(never);
    }
    expect(pageTool("pageState")!.tier).toBe("auto");
    expect(pageTool("nope")).toBeUndefined();
  });
});

describe("argument validation refuses by name before publish", () => {
  test("unknown tab/control/action named; nothing published", async () => {
    expect(await errorName(callPageTool("pageNavigate", { tab: "nope" }, SESSION)))
      .toBe("page_tab_unknown");
    expect(await errorName(callPageTool("pageNavigate", { tab: "../jobs" }, SESSION)))
      .toBe("page_tab_unknown");
    expect(await errorName(callPageTool("pageSetField",
      { control: "nope", value: "x", confirm: true }, SESSION)))
      .toBe("page_control_unknown");
    expect(await errorName(callPageTool("pageSetField",
      { control: "control/nope", value: "x", confirm: true }, SESSION)))
      .toBe("page_control_unknown");
    expect(await errorName(callPageTool("pageTrigger",
      { action: "explode", confirm: true }, SESSION)))
      .toBe("page_action_unknown");
    expect(listPendingPageCommands()).toEqual([]);
  });

  test("never-tier page actions refused tool_never_allowed, nothing published", async () => {
    for (const action of ["serve", "init", "build-view3d",
      "design-load", "design-edit-apply", "design-send-job-prep"]) {
      expect(await errorName(callPageTool("pageTrigger",
        { action, confirm: true }, SESSION))).toBe("tool_never_allowed");
    }
    expect(listPendingPageCommands()).toEqual([]);
  });

  test("hostile values refuse page_value_invalid, never published", async () => {
    const hostile: [string, unknown][] = [
      ["material", "<img src=x onerror=alert(1)>"],
      ["material", "300x170"],
      ["material", "300x170x12; rm -rf /"],
      ["plan", "A<script>alert(1)</script>"],
      ["plan", "D"],
      ["mode", "full\" onclick=\"alert(1)"],
      ["step_path", 'x.step";alert(1)'],
      ["step_path", "<script>alert(1)</script>"],
      ["step_path", "javascript:alert(1)"],
      ["step_path", "/x/a\u0000b.step"],
      ["min_tool", -1],
      ["min_tool", Number.NaN],
      ["min_tool", "abc"],
      ["only", "drill;rm"],
      ["only", "drill,<b>pocket</b>"],
      ["auto", "yes"],
      ["auto", 1],
    ];
    for (const [control, value] of hostile) {
      expect(await errorName(callPageTool("pageSetField",
        { control, value, confirm: true }, SESSION)))
        .toBe("page_value_invalid");
    }
    expect(listPendingPageCommands()).toEqual([]);
  });

  test("valid values normalize; anchor form control/<field> accepted", () => {
    const tool = pageTool("pageSetField")!;
    expect(validatePageArgs(tool,
      { control: "control/material", value: "300x170x12", confirm: true }))
      .toEqual({ control: "material", value: "300x170x12" });
    expect(validatePageArgs(tool,
      { control: "min_tool", value: 3.5, confirm: true }))
      .toEqual({ control: "min_tool", value: 3.5 });
    expect(validatePageArgs(tool,
      { control: "auto", value: false, confirm: true }))
      .toEqual({ control: "auto", value: false });
    expect(validatePageArgs(tool,
      { control: "only", value: "drill,pocket", confirm: true }))
      .toEqual({ control: "only", value: "drill,pocket" });
    expect(validatePageArgs(pageTool("pageNavigate")!, { tab: "jobs" }))
      .toEqual({ tab: "jobs" });
    expect(errorNameSync(() =>
      validatePageArgs(tool, { control: "material", value: "1x2x3", bogus: 1 })))
      .toBe("usage_error");
  });

  test("confirm-tier without confirm:true refuses confirmation_required", async () => {
    expect(await errorName(callPageTool("pageSetField",
      { control: "material", value: "300x170x12" }, SESSION)))
      .toBe("confirmation_required");
    expect(await errorName(callPageTool("pageTrigger",
      { action: "plan", confirm: "yes" }, SESSION)))
      .toBe("confirmation_required");
    expect(listPendingPageCommands()).toEqual([]);
  });

  test("approval summary names the exact proposal for the panel card", () => {
    expect(pageApprovalSummary("pageSetField",
      { control: "material", value: "300x170x12" }))
      .toContain("material");
    expect(pageApprovalSummary("pageSetField",
      { control: "material", value: "300x170x12" }))
      .toContain("300x170x12");
    recordPageState(STATE);
    const summary = pageApprovalSummary("pageTrigger", { action: "plan" });
    expect(summary).toContain("plan");
    expect(summary).toContain("/x/container.step");
    expect(summary).toContain("300x170x12");
  });
});

describe("page state facts", () => {
  test("no heartbeat / stale heartbeat refuses page_unavailable", async () => {
    expect(await errorName(callPageTool("pageState", {}, SESSION)))
      .toBe("page_unavailable");
    recordPageState(STATE, Date.now() - 60_000);
    expect(await errorName(callPageTool("pageState", {}, SESSION)))
      .toBe("page_unavailable");
  });

  test("fresh heartbeat served as facts with age", async () => {
    recordPageState(STATE);
    const result = await callPageTool("pageState", {}, SESSION) as Obj;
    expect(result.ok).toBe(true);
    expect(result.state.tab).toBe("job-prep");
    expect(result.state.fields.material).toBe("300x170x12");
    expect(result.state.fields.auto).toBe(true);
    expect(typeof result.age_ms).toBe("number");
    expect(readPageState()?.state.tab).toBe("job-prep");
  });

  test("sanitize: known tabs/fields only, hostile strings capped/stripped", () => {
    const clean = sanitizePageState({
      tab: "jobs",
      tabs: ["jobs", "evil-tab"],
      fields: { material: "1x2x3\u0007", evil: "<script>", auto: "yes" },
      job_id: "job-1",
      status: "Complete",
      run_enabled: "yes",
      extra: "dropped",
    });
    expect(clean.tab).toBe("jobs");
    expect(clean.tabs).toEqual(["jobs"]);
    expect(clean.fields).toEqual({ material: "1x2x3" });
    expect(clean.run_enabled).toBeNull();
    expect(errorNameSync(() => sanitizePageState({ tab: "nope" })))
      .toBe("page_state_invalid");
    expect(errorNameSync(() => sanitizePageState("nope")))
      .toBe("page_state_invalid");
  });
});

describe("command rendezvous", () => {
  test("navigate publishes a bound command; page answer is the result state", async () => {
    const call = callPageTool("pageNavigate", { tab: "jobs" }, SESSION);
    const cmd = await answerNext({
      ok: true, state: { ...STATE, tab: "jobs", fields: {} },
    });
    expect(cmd.tool).toBe("pageNavigate");
    expect(cmd.arguments).toEqual({ tab: "jobs" });
    expect(cmd.session_id).toBe("unit-session");
    expect(cmd.binding).toBeTruthy();
    const result = await call as Obj;
    expect(result.ok).toBe(true);
    expect(result.state.tab).toBe("jobs");
    expect(listPendingPageCommands()).toEqual([]);
  });

  test("setField + trigger carry normalized args; page refusal named through", async () => {
    recordPageState(STATE);
    const set = callPageTool("pageSetField",
      { control: "control/material", value: "300x170x12", confirm: true },
      SESSION);
    const cmd = await answerNext({ ok: true, state: STATE });
    expect(cmd.arguments).toEqual({ control: "material", value: "300x170x12" });
    expect((await set as Obj).state.fields.material).toBe("300x170x12");

    const trigger = callPageTool("pageTrigger",
      { action: "plan", confirm: true }, SESSION);
    await answerNext({
      ok: false, error: "page_action_unavailable",
      message: "Run is disabled", state: STATE,
    });
    expect(await errorName(trigger)).toBe("page_action_unavailable");
  });

  test("setField unrendered on Job prep (Setup behind Edit options) refuses pre-publish, true remedy", async () => {
    recordPageState({ ...STATE, fields: {} });
    const err = await errorOf(callPageTool("pageSetField",
      { control: "material", value: "300x170x12", confirm: true }, SESSION));
    expect(err.errorName).toBe("page_control_not_rendered");
    expect(err.message).toContain("Edit options");
    expect(err.message).not.toContain("navigate to job-prep");
    expect(listPendingPageCommands()).toEqual([]);
  }, 15000);

  test("setField unrendered on another tab refuses pre-publish, navigate remedy", async () => {
    recordPageState({ ...STATE, tab: "jobs", fields: {} });
    const err = await errorOf(callPageTool("pageSetField",
      { control: "material", value: "300x170x12", confirm: true }, SESSION));
    expect(err.errorName).toBe("page_control_not_rendered");
    expect(err.message).toContain("navigate to job-prep");
    expect(listPendingPageCommands()).toEqual([]);
    recordPageState(STATE);
    const designErr = await errorOf(callPageTool("pageSetField",
      { control: "design_source", value: "/x/a.design", confirm: true },
      SESSION));
    expect(designErr.errorName).toBe("page_control_not_rendered");
    expect(designErr.message).toContain("navigate to design");
    expect(listPendingPageCommands()).toEqual([]);
  }, 15000);

  test("setField with no fresh heartbeat refuses page_unavailable pre-publish", async () => {
    const err = await errorOf(callPageTool("pageSetField",
      { control: "material", value: "300x170x12", confirm: true }, SESSION));
    expect(err.errorName).toBe("page_unavailable");
    expect(err.message).toContain("no fresh page heartbeat");
    expect(listPendingPageCommands()).toEqual([]);
  }, 15000);

  test("forged result binding refuses page_result_forged fail-closed", async () => {
    const call = callPageTool("pageNavigate", { tab: "jobs" }, SESSION);
    const deadline = Date.now() + 5000;
    let cmd: Obj | undefined;
    while (!cmd && Date.now() < deadline) {
      cmd = listPendingPageCommands()[0] as Obj | undefined;
      if (!cmd) await sleep(20);
    }
    expect(cmd).toBeTruthy();
    // Endpoint side refuses the mismatched binding by name…
    expect(errorNameSync(() => answerPageCommand(cmd!.id,
      { binding: "forged", ok: true, state: STATE })))
      .toBe("page_binding_mismatch");
    expect(errorNameSync(() => answerPageCommand("no-such-id",
      { binding: "x", ok: true, state: STATE })))
      .toBe("page_command_not_found");
    // …and a result file planted directly with a wrong binding
    // is refused by the MCP side, never served as page state.
    const { writeFileSync, mkdirSync: mk } = await import("node:fs");
    mk(join(STATE_DIR, "agent-page", "results"), { recursive: true });
    writeFileSync(
      join(STATE_DIR, "agent-page", "results", `${cmd!.id}.json`),
      JSON.stringify({
        id: cmd!.id, binding: "forged", tool: "pageNavigate",
        session_id: "someone-else", ok: true, state: STATE,
      }) + "\n",
    );
    expect(await errorName(call)).toBe("page_result_forged");
  });

  test("no page answering refuses page_unavailable; command cleaned up", async () => {
    process.env.CAMWISE_PAGE_TIMEOUT_MS = "400";
    expect(await errorName(
      callPageTool("pageNavigate", { tab: "jobs" }, SESSION)))
      .toBe("page_unavailable");
    expect(listPendingPageCommands()).toEqual([]);
  });
});

describe("five-job replan pins exact (page tools move no plan)", () => {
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
