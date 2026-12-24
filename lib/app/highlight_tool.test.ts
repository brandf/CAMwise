// lib/app/highlight_tool.test.ts — highlight MCP tool +
// Design-tab pageSetField coverage (v428highlightmcp).
//
// Census on base v4 9fa86908 (verify-first): MCP tools/list =
// 12 stage tools (readJob..sendDesignToJobPrep) + 4 page tools
// (pageState/pageNavigate/pageSetField/pageTrigger); NO
// highlight tool — V5.5 highlights are HTTP/panel only, an
// external MCP agent cannot create/supersede/dismiss/list.
// PAGE_FIELDS = run-form only (step_path|material|plan|mode|
// min_tool|only|auto); Design-tab fields design_source
// (input name=design_source) and design_program (textarea
// name=design_program) are unreachable via pageSetField, absent
// from pageState, and the panel executor only searches the
// run-form. Design buttons (design-load/design-edit-apply/
// design-send-job-prep) are not named never-tier page actions.
//
// Contract (M2 implements):
//   - `highlight` MCP tool, auto tier (pointing only, writes
//     highlights.json, reversible by dismiss; suggest applies
//     nothing — same ladder reasoning as pageNavigate),
//     actions create|dismiss|list; supersede is create on an
//     anchor with an active highlight, named both ways.
//     Unknown action/intent/anchor/highlight refuse by name
//     (highlight_action_unknown / highlight_intent_unknown /
//     anchor_unknown / highlight_not_found /
//     highlight_not_active); orphan + corrupt lines named in
//     list (anchor_orphaned / highlights_corrupt), never
//     re-pointed or silently dropped. Job outputs unchanged.
//     Activity log records the call (jobDir arg).
//   - design_source/design_program join PAGE_FIELDS (Ask-tier
//     pageSetField, server-validated before approval):
//     design_source is a path (markup/scheme refused
//     page_value_invalid); design_program is program text
//     (markup chars + newlines legitimate, assigned via .value
//     only, capped, control chars refused). pageState carries
//     both; approval summary names design_program by size, not
//     by dumping the program. Design buttons refuse
//     tool_never_allowed as pageTrigger actions (their agent
//     paths are editDesignProgram/sendDesignToJobPrep).
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/app/highlight_tool.test.ts
import { describe, expect, test } from "bun:test";
import {
  appendFileSync, existsSync, mkdirSync, mkdtempSync,
  readFileSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  callHighlightTool, highlightTool, highlightToolDescriptors,
  validateHighlightArgs,
} from "./highlight_tool.ts";
import { CONFIRMATION_LADDER } from "./libtools.ts";
import { McpServerCore } from "./mcp.ts";
import {
  PAGE_ACTIONS, PAGE_FIELDS, pageApprovalSummary, pageTool,
  sanitizePageState, validatePageArgs,
} from "./page_tools.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = process.env.TMPDIR ?? join(REPO, "..", "tmp-scratch");
type Obj = Record<string, any>;
const POCKET = "pocket/P01_P01__POCKET_D6.00";

function syntheticJobDir(): string {
  mkdirSync(SCRATCH, { recursive: true });
  const dir = mkdtempSync(join(SCRATCH, "highlight-tool-job-"));
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3,
    job_id: "synthetic",
    parts: [{ name: "P01_P01", label: "P01" }],
    layers: [
      { layer: "P01_P01__POCKET_D6.00", operation: "pocket", part: "P01_P01" },
    ],
    workholding: { clamps: [] },
    outputs: [],
  }) + "\n");
  return dir;
}

async function errorName(p: Promise<unknown>): Promise<string> {
  try { await p; } catch (e) { return (e as Obj).errorName ?? String(e); }
  throw new Error("expected a named refusal, call succeeded");
}
function errorNameSync(fn: () => unknown): string {
  try { fn(); } catch (e) { return (e as Obj).errorName ?? String(e); }
  throw new Error("expected a named refusal, call succeeded");
}

describe("highlight MCP tool registry", () => {
  test("one auto-tier tool on the ladder, descriptor generated", () => {
    expect(highlightTool("highlight")!.tier).toBe("auto");
    expect(highlightTool("nope")).toBeUndefined();
    expect(CONFIRMATION_LADDER["highlight"]).toBe("auto");
    const [d] = highlightToolDescriptors();
    expect(d!.name).toBe("highlight");
    expect(d!.confirmationTier).toBe("auto");
    const schema = d!.inputSchema as Obj;
    expect(schema.required).toEqual(["jobDir", "action"]);
    expect(schema.properties.action.enum)
      .toEqual(["create", "dismiss", "list"]);
    expect(schema.properties.intent.enum)
      .toEqual(["show", "problem", "changed", "suggest"]);
    expect("confirm" in schema.properties).toBe(false);
  });

  test("create/supersede/list/dismiss round-trip, outputs unchanged", async () => {
    const dir = syntheticJobDir();
    const jobBefore = readFileSync(join(dir, "job.json"), "utf-8");
    const hostile = `<img src=x onerror="x()"> floor too deep`;
    const created = await callHighlightTool("highlight", {
      jobDir: dir, action: "create", anchorId: POCKET,
      intent: "problem", message: hostile,
    }) as Obj;
    expect(created.ok).toBe(true);
    expect(created.highlight.status).toBe("active");
    expect(created.highlight.anchor.id).toBe(POCKET);
    expect(created.highlight.anchor_status).toBe("anchored");
    expect(created.highlight.message).toBe(hostile);
    expect(created.highlight.supersedes).toBeNull();

    const superseding = await callHighlightTool("highlight", {
      jobDir: dir, action: "create", anchorId: POCKET,
      intent: "suggest", message: "try a smaller tool",
    }) as Obj;
    expect(superseding.highlight.supersedes).toBe(created.highlight.id);

    const listed = await callHighlightTool("highlight", {
      jobDir: dir, action: "list",
    }) as Obj;
    expect(listed.highlights).toHaveLength(2);
    const old = listed.highlights.find(
      (h: Obj) => h.id === created.highlight.id);
    expect(old.status).toBe("superseded");
    expect(old.superseded_by).toBe(superseding.highlight.id);
    expect(listed.corrupt_lines).toBe(0);

    const dismissed = await callHighlightTool("highlight", {
      jobDir: dir, action: "dismiss",
      highlightId: superseding.highlight.id,
    }) as Obj;
    expect(dismissed.highlight.status).toBe("dismissed");
    expect(readFileSync(join(dir, "job.json"), "utf-8")).toBe(jobBefore);
  });

  test("refusals by name write nothing", async () => {
    const dir = syntheticJobDir();
    expect(await errorName(callHighlightTool("highlight", {
      jobDir: dir, action: "explode",
    }))).toBe("highlight_action_unknown");
    expect(await errorName(callHighlightTool("highlight", {
      jobDir: dir, action: "create", anchorId: POCKET, intent: "shout",
    }))).toBe("highlight_intent_unknown");
    expect(await errorName(callHighlightTool("highlight", {
      jobDir: dir, action: "create", anchorId: "pocket/nope",
      intent: "show",
    }))).toBe("anchor_unknown");
    expect(await errorName(callHighlightTool("highlight", {
      jobDir: dir, action: "dismiss", highlightId: "highlight-99",
    }))).toBe("highlight_not_found");
    expect(errorNameSync(() => validateHighlightArgs(
      highlightTool("highlight")!, { jobDir: dir, action: "list", bogus: 1 },
    ))).toBe("usage_error");
    expect(errorNameSync(() => validateHighlightArgs(
      highlightTool("highlight")!, { action: "list" },
    ))).toBe("usage_error");
    expect(existsSync(join(dir, "highlights.json"))).toBe(false);

    const created = await callHighlightTool("highlight", {
      jobDir: dir, action: "create", anchorId: POCKET, intent: "show",
    }) as Obj;
    await callHighlightTool("highlight", {
      jobDir: dir, action: "dismiss", highlightId: created.highlight.id,
    });
    expect(await errorName(callHighlightTool("highlight", {
      jobDir: dir, action: "dismiss", highlightId: created.highlight.id,
    }))).toBe("highlight_not_active");
  });

  test("orphan + corrupt named in list, never re-pointed", async () => {
    const dir = syntheticJobDir();
    const created = await callHighlightTool("highlight", {
      jobDir: dir, action: "create", anchorId: POCKET, intent: "changed",
    }) as Obj;
    // Feature renamed away + a corrupt line appended.
    const job = JSON.parse(readFileSync(join(dir, "job.json"), "utf-8"));
    job.layers = [];
    writeFileSync(join(dir, "job.json"), JSON.stringify(job) + "\n");
    appendFileSync(join(dir, "highlights.json"), "not json{\n");
    const listed = await callHighlightTool("highlight", {
      jobDir: dir, action: "list",
    }) as Obj;
    expect(listed.highlights).toHaveLength(1);
    expect(listed.highlights[0].id).toBe(created.highlight.id);
    expect(listed.highlights[0].anchor_status).toBe("orphaned");
    expect(listed.highlights[0].anchor_error).toBe("anchor_orphaned");
    expect(listed.highlights[0].anchor.id).toBe(POCKET);
    expect(listed.error).toBe("highlights_corrupt");
    expect(listed.corrupt_lines).toBe(1);
    expect(listed.corrupt_line_numbers).toEqual([2]);
  });

  test("MCP dispatch: listed, callable in session, activity logged", async () => {
    const dir = syntheticJobDir();
    const core = new McpServerCore();
    const init = await core.handle({
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: {
        protocolVersion: "2025-06-18", capabilities: {},
        clientInfo: { name: "t", version: "0" },
      },
    });
    const sessionId = (init.response!.result as Obj).sessionId;
    const listed = await core.handle({
      jsonrpc: "2.0", id: 2, method: "tools/list",
      params: { _meta: { sessionId } },
    });
    const tools = (listed.response!.result as Obj).tools as Obj[];
    expect(tools.find((t) => t.name === "highlight")?.confirmationTier)
      .toBe("auto");
    const call = await core.handle({
      jsonrpc: "2.0", id: 3, method: "tools/call",
      params: {
        _meta: { sessionId }, name: "highlight",
        arguments: {
          jobDir: dir, action: "create", anchorId: POCKET,
          intent: "show", message: "look here",
        },
      },
    });
    const result = call.response!.result as Obj;
    expect(result.isError).toBe(false);
    expect(result.structuredContent.highlight.status).toBe("active");
    const activity = readFileSync(join(dir, "activity.jsonl"), "utf-8")
      .trim().split("\n").map((l) => JSON.parse(l));
    expect(activity).toHaveLength(1);
    expect(activity[0].tool).toBe("highlight");
    expect(activity[0].tier).toBe("auto");
    expect(activity[0].error).toBeNull();
  });
});

describe("design-tab pageSetField coverage", () => {
  test("design fields registered; design buttons never-tier by name", () => {
    expect([...PAGE_FIELDS]).toContain("design_source");
    expect([...PAGE_FIELDS]).toContain("design_program");
    for (const action of
      ["design-load", "design-edit-apply", "design-send-job-prep"]) {
      expect(PAGE_ACTIONS[action]).toBe("never");
      expect(errorNameSync(() => validatePageArgs(pageTool("pageTrigger")!,
        { action, confirm: true }))).toBe("tool_never_allowed");
    }
    const trigger = pageTool("pageTrigger")!;
    const enumArg = trigger.args.find((a) => a.name === "action")!;
    expect(enumArg.choices).not.toContain("design-edit-apply");
  });

  test("design_source validated as a path, hostile refused", () => {
    const tool = pageTool("pageSetField")!;
    expect(validatePageArgs(tool, {
      control: "design_source",
      value: "/x/container-bottom.brep.ts", confirm: true,
    })).toEqual({
      control: "design_source", value: "/x/container-bottom.brep.ts",
    });
    expect(validatePageArgs(tool, {
      control: "control/design_source", value: "part.step", confirm: true,
    })).toEqual({ control: "design_source", value: "part.step" });
    for (const value of [
      "<script>alert(1)</script>", "javascript:alert(1)",
      'x.step";alert(1)', "/x/a\u0000b.step",
    ]) {
      expect(errorNameSync(() => validatePageArgs(tool,
        { control: "design_source", value, confirm: true })))
        .toBe("page_value_invalid");
    }
  });

  test("design_program is program text: markup/newlines ok, capped", () => {
    const tool = pageTool("pageSetField")!;
    const program =
      "export const partName = \"Bottom\";\n" +
      "export default () => box(10, 10, 5); // a < b && c > d\n";
    expect(validatePageArgs(tool, {
      control: "design_program", value: program, confirm: true,
    })).toEqual({ control: "design_program", value: program });
    for (const value of [
      "x\u0000y", "x".repeat(70_000), 42, true,
    ]) {
      expect(errorNameSync(() => validatePageArgs(tool,
        { control: "design_program", value, confirm: true })))
        .toBe("page_value_invalid");
    }
    // Approval card names the proposal without dumping it.
    const summary = pageApprovalSummary("pageSetField",
      { control: "design_program", value: program });
    expect(summary).toContain("design_program");
    expect(summary).toContain(`${program.length} chars`);
    expect(summary).not.toContain("partName");
  });

  test("pageState carries design fields, sanitized", () => {
    const clean = sanitizePageState({
      tab: "design",
      tabs: ["design"],
      fields: {
        design_source: "/x/a.brep.ts",
        design_program: "export default () => box(1,1,1);\n",
        evil: "<script>",
      },
      job_id: null, status: null, run_enabled: null,
    });
    expect(clean.fields.design_source).toBe("/x/a.brep.ts");
    expect(clean.fields.design_program)
      .toBe("export default () => box(1,1,1);\n");
    expect(clean.fields).not.toHaveProperty("evil");
  });
});
