// lib/app/design_edit.test.ts — V5.8b agent design edit loop
// (v428designloop) unit leg.
//
// Verify-first on base 94a38883 (= v4 HEAD): the Design tab
// views/selects (V5.8a) and runProgram verifies a .brep.ts
// (V5.2), but no edit path exists — grep clean for
// editDesign/design_edit/design_not_cuttable over lib+server+
// scripts; the MCP registry has no design tool. An agent edit
// still means hand-editing the file outside CAMwise with no
// verify gate and no last-good protection.
// Measured on base: bench container Bottom program verifies
// (75398.223686 mm3, 100x100x12, 13 faces) and its STEP
// classifies DRILL_D5.00_THRU/POCKET_D6.00/PROFILE_THRU, flags
// []; a bottom-pocket variant verifies as a solid but
// classifies POCKET NOT FROM TOP "no toolpath emitted" (plan:
// SIDE-B NOT FLOWN, single-part has no layout placement), and
// a 50x50 material refuses fit_error — the cuttability
// refusals this leg names design_not_cuttable.
//
// Contract this leg pins (M2 implements it):
//   - editDesignProgram(source, programText) is
//     verify-then-commit: the candidate is written beside the
//     target (brepjs resolves), run through runProgram (brep
//     valid) AND classifyStep on the exported STEP (cuttable:
//     layers present, no no-toolpath/suppressed/not-flown
//     flag); only then are program + verified STEP
//     (<stem>.step beside it) atomically renamed into place.
//   - A failed edit refuses by name (design_program_invalid /
//     design_solid_invalid / design_not_cuttable /
//     design_source_unknown) and the last-good program, STEP
//     and snapshot stay byte-for-byte; a failed create leaves
//     no file. Hostile empty/oversize program text refuses
//     design_program_invalid before anything is written.
//   - The previous bytes snapshot under the agent-state root
//     (agent-design/last-good/) on a successful commit, named
//     in the result with previous/new sha256, part anchor,
//     volume/bbox/faces and the cuttability proof (layers,
//     holes, pockets, flags).
//   - MCP: editDesignProgram is a confirm-tier stage tool
//     (panel approval in mcp.ts); without confirm:true it
//     refuses confirmation_required and writes nothing.
//   - loadDesign returns program_text for a program source so
//     the Design tab editor shows the last-good text.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/app/design_edit.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync, mkdirSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { CamwiseError } from "../model/index.ts";
import { loadDesign } from "./design_tab.ts";
import { editDesignProgram } from "./design_edit.ts";
import {
  callStageTool, CONFIRMATION_LADDER, mcpToolDescriptors,
} from "./libtools.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH_ROOT = process.env.TMPDIR ?? join(REPO, "..", "tmp-scratch");
const STATE_DIR = join(SCRATCH_ROOT, `v428designloop-unit-state-${process.pid}`);
// In-repo so the program's bare "brepjs" import resolves,
// exactly like a real program under lib/design/programs/.
const WORK = join(REPO, `.design-edit-unit-${process.pid}`);
const BOTTOM_PROGRAM = join(
  REPO, "lib", "design", "programs", "container-bottom.brep.ts");
const SOURCE = join(WORK, "container-bottom.brep.ts");
const STEP = join(WORK, "container-bottom.step");
const ORIGINAL = readFileSync(BOTTOM_PROGRAM, "utf-8");
const THICKER = ORIGINAL.replace(
  "const THICKNESS_MM = 12;", "const THICKNESS_MM = 14;");
const BOTTOM_POCKET = ORIGINAL.replace(
  "at: [0, 0, THICKNESS_MM - POCKET_DEPTH_MM]", "at: [0, 0, 0]");

const sha = (p: string) =>
  createHash("sha256").update(readFileSync(p)).digest("hex");

async function errorName(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (e) {
    if (e instanceof CamwiseError) return e.errorName;
    throw e;
  }
  throw new Error("expected a named refusal, call succeeded");
}

beforeAll(() => {
  rmSync(WORK, { recursive: true, force: true });
  rmSync(STATE_DIR, { recursive: true, force: true });
  mkdirSync(WORK, { recursive: true });
  mkdirSync(STATE_DIR, { recursive: true });
  process.env.CAMWISE_AGENT_STATE_DIR = STATE_DIR;
  writeFileSync(SOURCE, ORIGINAL);
});

afterAll(() => {
  delete process.env.CAMWISE_AGENT_STATE_DIR;
  rmSync(WORK, { recursive: true, force: true });
  rmSync(STATE_DIR, { recursive: true, force: true });
});

describe("agent design edit loop (V5.8b)", () => {
  test("verified edit commits program + STEP, cuttability proof returned", async () => {
    expect(THICKER).not.toBe(ORIGINAL);
    const result = await editDesignProgram(SOURCE, THICKER, { author: "agent" });
    expect(result.source).toBe(SOURCE);
    expect(result.step_path).toBe(STEP);
    expect(result.part_name).toBe("Bottom");
    expect(result.anchor_id).toBe("part/Bottom");
    // Analytic: R50x14 disc - R30x6 pocket - 8x D5x14 holes.
    const analytic =
      Math.PI * 50 ** 2 * 14 - Math.PI * 30 ** 2 * 6 -
      8 * Math.PI * 2.5 ** 2 * 14;
    expect(Math.abs(result.volume_mm3 - analytic)).toBeLessThan(0.01);
    expect(result.bbox_mm.zmax - result.bbox_mm.zmin).toBeCloseTo(14, 6);
    expect(result.face_count).toBe(13);
    expect(result.cuttability.layers).toEqual(
      ["DRILL_D5.00_THRU", "POCKET_D6.00", "PROFILE_THRU"]);
    expect(result.cuttability.holes).toBe(8);
    expect(result.cuttability.pockets).toBe(1);
    expect(result.cuttability.flags).toEqual([]);
    // Committed bytes are exactly the verified candidate.
    expect(readFileSync(SOURCE, "utf-8")).toBe(THICKER);
    expect(result.sha256).toBe(sha(SOURCE));
    expect(result.previous_sha256).toBe(
      createHash("sha256").update(ORIGINAL).digest("hex"));
    expect(readFileSync(STEP, "utf-8")).toContain("ISO-10303-21");
    // Last-good snapshot holds the previous bytes exactly.
    expect(result.last_good_path).not.toBeNull();
    expect(readFileSync(result.last_good_path!, "utf-8")).toBe(ORIGINAL);
    // The Design tab load shows the committed program text.
    const design = await loadDesign(SOURCE);
    expect(design.program_text).toBe(THICKER);
    expect(design.parts[0]!.anchor_id).toBe("part/Bottom");
  }, 120000);

  test("corrupt and uncuttable edits refuse by name, last-good byte-identical", async () => {
    const programSha = sha(SOURCE);
    const stepSha = sha(STEP);
    expect(await errorName(
      editDesignProgram(SOURCE, "export default function build( {\n")))
      .toBe("design_program_invalid");
    expect(sha(SOURCE)).toBe(programSha);
    expect(sha(STEP)).toBe(stepSha);

    expect(BOTTOM_POCKET).not.toBe(ORIGINAL);
    expect(await errorName(editDesignProgram(SOURCE, BOTTOM_POCKET)))
      .toBe("design_not_cuttable");
    expect(sha(SOURCE)).toBe(programSha);
    expect(sha(STEP)).toBe(stepSha);
    // No candidate litter beside the target.
    const { readdirSync } = await import("node:fs");
    expect(readdirSync(WORK).sort()).toEqual(
      ["container-bottom.brep.ts", "container-bottom.step"]);
  }, 120000);

  test("hostile inputs refuse by name; failed create leaves no file", async () => {
    const programSha = sha(SOURCE);
    expect(await errorName(editDesignProgram(join(WORK, "notes.txt"), ORIGINAL)))
      .toBe("design_source_unknown");
    expect(await errorName(editDesignProgram(SOURCE, "")))
      .toBe("design_program_invalid");
    expect(await errorName(editDesignProgram(SOURCE, `//${"x".repeat(300_000)}\n`)))
      .toBe("design_program_invalid");
    expect(sha(SOURCE)).toBe(programSha);

    const fresh = join(WORK, "fresh-part.brep.ts");
    expect(await errorName(editDesignProgram(fresh, "not typescript {{{\n")))
      .toBe("design_program_invalid");
    expect(existsSync(fresh)).toBe(false);
    expect(existsSync(join(WORK, "fresh-part.step"))).toBe(false);

    const created = await editDesignProgram(fresh, ORIGINAL);
    expect(created.previous_sha256).toBeNull();
    expect(created.last_good_path).toBeNull();
    expect(readFileSync(fresh, "utf-8")).toBe(ORIGINAL);
    expect(existsSync(join(WORK, "fresh-part.step"))).toBe(true);
  }, 120000);

  test("MCP editDesignProgram is confirm-tier; unconfirmed writes nothing", async () => {
    expect(CONFIRMATION_LADDER["editDesignProgram"]).toBe("confirm");
    const descriptor = mcpToolDescriptors()
      .find((d) => d.name === "editDesignProgram");
    expect(descriptor).toBeDefined();
    expect(descriptor!.confirmationTier).toBe("confirm");
    const schema = descriptor!.inputSchema as {
      properties: Record<string, unknown>; required: string[];
    };
    expect(schema.required).toEqual(["source", "program"]);
    expect("confirm" in schema.properties).toBe(true);

    const programSha = sha(SOURCE);
    expect(await errorName(callStageTool("editDesignProgram", {
      source: SOURCE, program: ORIGINAL,
    }))).toBe("confirmation_required");
    expect(sha(SOURCE)).toBe(programSha);

    const envelope = await callStageTool("editDesignProgram", {
      source: SOURCE, program: ORIGINAL, confirm: true,
    }) as { ok: boolean; design_edit: { anchor_id: string; sha256: string } };
    expect(envelope.ok).toBe(true);
    expect(envelope.design_edit.anchor_id).toBe("part/Bottom");
    expect(readFileSync(SOURCE, "utf-8")).toBe(ORIGINAL);
    expect(envelope.design_edit.sha256).toBe(sha(SOURCE));
  }, 120000);
});
