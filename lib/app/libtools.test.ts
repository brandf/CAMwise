// V5.7 library tools — registry + confirmation ladder unit
// leg (v428libtools). The proof is the e2e leg
// (mcp_libtools_e2e.test.ts: external client, bench job,
// compact summaries cross-checked vs CLI); these pin the
// ladder edges without a
// fixture: generated descriptors, never/confirm refusals by
// name before any handler runs, malformed-args usage_error.

import { describe, expect, test } from "bun:test";
import { CamwiseError } from "../model/index.ts";
import {
  callStageTool,
  CONFIRMATION_LADDER,
  mcpToolDescriptors,
  STAGE_TOOLS,
} from "./libtools.ts";

async function errorName(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (e) {
    if (e instanceof CamwiseError) return e.errorName;
    throw e;
  }
  throw new Error("expected a named refusal, call succeeded");
}

describe("stage registry + confirmation ladder", () => {
  test("ladder table covers every tool; descriptors generated for auto+confirm only", () => {
    expect(Object.keys(CONFIRMATION_LADDER).sort()).toEqual(
      [...STAGE_TOOLS.map((t) => t.name),
        "pageState", "pageNavigate", "pageSetField", "pageTrigger",
        "highlight",
        "openJob", "listAnchors", "listThreads", "createThread",
        "replyThread", "resolveThread", "simVerify"].sort(),
    );
    expect(CONFIRMATION_LADDER["simVerify"]).toBe("confirm");
    expect(CONFIRMATION_LADDER["createThread"]).toBe("auto");
    expect(CONFIRMATION_LADDER["validateJob"]).toBe("auto");
    expect(CONFIRMATION_LADDER["pageState"]).toBe("auto");
    expect(CONFIRMATION_LADDER["pageNavigate"]).toBe("auto");
    expect(CONFIRMATION_LADDER["pageSetField"]).toBe("confirm");
    expect(CONFIRMATION_LADDER["pageTrigger"]).toBe("confirm");
    expect(CONFIRMATION_LADDER["highlight"]).toBe("auto");
    expect(CONFIRMATION_LADDER["classify"]).toBe("auto");
    expect(CONFIRMATION_LADDER["verify"]).toBe("auto");
    expect(CONFIRMATION_LADDER["plan"]).toBe("confirm");
    expect(CONFIRMATION_LADDER["toolpaths"]).toBe("confirm");
    expect(CONFIRMATION_LADDER["gcode"]).toBe("confirm");
    expect(CONFIRMATION_LADDER["serve"]).toBe("never");
    expect(CONFIRMATION_LADDER["init"]).toBe("never");

    const descriptors = mcpToolDescriptors();
    const names = descriptors.map((d) => d.name);
    expect(names).not.toContain("serve");
    expect(names).not.toContain("init");
    for (const d of descriptors) {
      expect(d.confirmationTier).toBe(CONFIRMATION_LADDER[d.name as string]);
      const schema = d.inputSchema as { properties: Record<string, unknown> };
      // confirm flag is generated exactly on confirm-tier.
      expect("confirm" in schema.properties).toBe(d.confirmationTier === "confirm");
    }
  });

  test("never-tier refused by name, handler never runs", async () => {
    expect(await errorName(callStageTool("serve", {}))).toBe("tool_never_allowed");
    expect(await errorName(callStageTool("init", {}))).toBe("tool_never_allowed");
    expect(await errorName(callStageTool("build-view3d", { confirm: true }))).toBe(
      "tool_never_allowed",
    );
  });

  test("confirm-tier without confirm:true refused by name (missing, false, truthy-non-true)", async () => {
    expect(await errorName(callStageTool("plan", { step: "x.step" }))).toBe(
      "confirmation_required",
    );
    expect(await errorName(callStageTool("toolpaths", { jobDir: "x", confirm: false }))).toBe(
      "confirmation_required",
    );
    expect(
      await errorName(callStageTool("toolpaths", { jobDir: "x", confirm: "yes" as never })),
    ).toBe("confirmation_required");
  });

  test("malformed args are usage_error before the ladder/handler", async () => {
    expect(await errorName(callStageTool("classify", {}))).toBe("usage_error");
    expect(await errorName(callStageTool("classify", { step: 123 as never }))).toBe("usage_error");
    expect(await errorName(callStageTool("classify", { step: "x.step", bogus: 1 }))).toBe(
      "usage_error",
    );
    expect(
      await errorName(callStageTool("classify", { step: "x.step", orientChoice: "sideways" })),
    ).toBe("usage_error");
    expect(await errorName(callStageTool("verify", { jobDir: "" }))).toBe("usage_error");
    // Malformed beats confirmation: a bad call is usage, not a ladder refusal.
    expect(await errorName(callStageTool("plan", { step: 1 as never }))).toBe("usage_error");
  });

  test("auto-tier missing job is the stage's named error, not a ladder refusal", async () => {
    expect(await errorName(callStageTool("verify", { jobDir: "/nonexistent-libtools-job" }))).toBe(
      "job_not_found",
    );
  });
});
