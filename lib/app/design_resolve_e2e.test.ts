// lib/app/design_resolve_e2e.test.ts — hill-climb R1 major 1:
// design programs outside the CAMwise tree (v429designresolve).
//
// Brandon's own .brep.ts files live in home/design or his
// projects, NOT inside the CAMwise tree. Measured on base
// v4 86d4cc4f (probe program in tmp-scratch/home/design,
// TMPDIR=~/workspace/tmp-scratch, node_modules sibling copy,
// never bun install): runProgram refuses
// design_dependency_missing "Cannot find package 'brepjs'
// imported from .../home/design/part.brep.ts" with remedy
// "run `bun install` in the CAMwise repo root" — a remedy
// that cannot fix resolution from the program's directory
// (the repo install already exists; Bun resolves the bare
// specifier upward from the program file). editDesignProgram
// and sendDesignToJobPrep fail the same way, so the default
// design loop is broken for every real user program. The
// edit approval card also shows argument_values.program as
// a meaningless tail fragment of the program text (the
// humanValue path-tail truncation), so the human approves
// a change they cannot read.
//
// Contract this leg pins (M2 implements it):
//   - A program anywhere outside the tree (clean-home
//     design/ here, with a relative helper that itself
//     imports "brepjs") resolves brepjs to the repo's
//     pinned copy — the same instance design/ registers
//     (single-kernel ownership preserved) — and runProgram,
//     editDesignProgram and sendDesignToJobPrep all succeed.
//   - A different brepjs copy shadowing the program
//     (node_modules/brepjs beside it) is NOT used: the repo
//     pinned copy wins, so no second/unregistered kernel.
//   - brepjs/quick (its own kernel init) refuses by name
//     design_program_invalid naming the single-kernel rule
//     and the true remedy (import from "brepjs").
//   - A truly unresolvable brepjs subpath refuses
//     design_dependency_missing with a TRUE remedy (fix the
//     import; the repo copy is aliased) — never the false
//     "bun install in the repo" remedy when the repo install
//     is present and loadable.
//   - The editDesignProgram approval card argument_values
//     (and summary) show the source change (removed/added
//     lines), never a program-text fragment.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/app/design_resolve_e2e.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  existsSync, mkdirSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { runProgram } from "../design/index.ts";
import { CamwiseError } from "../model/index.ts";
import {
  decideApproval, listPendingApprovals, requestPanelApproval,
} from "./confirm_undo.ts";
import { editDesignProgram } from "./design_edit.ts";
import { sendDesignToJobPrep } from "./design_handoff.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH_ROOT = process.env.TMPDIR ?? join(REPO, "..", "tmp-scratch");
const SCRATCH = join(SCRATCH_ROOT, `v429designresolve-${process.pid}`);
// Clean-home layout: the program lives under a home/design
// dir outside the repo tree, with no node_modules anywhere
// beside it — exactly Brandon's layout.
const DESIGN_DIR = join(SCRATCH, "home", "design");
const HOME = join(SCRATCH, "home");
const STATE_DIR = join(SCRATCH, "agent-state");
const SOURCE = join(DESIGN_DIR, "plate.brep.ts");
const HELPER = join(DESIGN_DIR, "helper.ts");
const JOB = join(SCRATCH, "plate-job");

const HELPER_TEXT = [
  `import { box } from "brepjs";`,
  `export const plate = (thickness: number) => box(60, 40, thickness);`,
  ``,
].join("\n");
const ORIGINAL = [
  `import { plate } from "./helper.ts";`,
  `const THICKNESS_MM = 12;`,
  `export const partName = "Plate";`,
  `export default function build() { return plate(THICKNESS_MM); }`,
  ``,
].join("\n");
const THICKER = ORIGINAL.replace(
  "const THICKNESS_MM = 12;", "const THICKNESS_MM = 14;");

async function refusal(
  promise: Promise<unknown>,
): Promise<{ name: string; message: string }> {
  try {
    await promise;
  } catch (e) {
    if (e instanceof CamwiseError) {
      return { name: e.errorName, message: e.message };
    }
    throw e;
  }
  throw new Error("expected a named refusal, call succeeded");
}

let prevHome: string | undefined;

beforeAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
  mkdirSync(DESIGN_DIR, { recursive: true });
  mkdirSync(STATE_DIR, { recursive: true });
  prevHome = process.env.MLDXF_HOME;
  process.env.MLDXF_HOME = HOME;
  process.env.CAMWISE_AGENT_STATE_DIR = STATE_DIR;
  writeFileSync(HELPER, HELPER_TEXT);
  writeFileSync(SOURCE, ORIGINAL);
});

afterAll(() => {
  if (prevHome === undefined) delete process.env.MLDXF_HOME;
  else process.env.MLDXF_HOME = prevHome;
  delete process.env.CAMWISE_AGENT_STATE_DIR;
  rmSync(SCRATCH, { recursive: true, force: true });
});

describe("design programs outside the repo tree (v429designresolve)", () => {
  test("clean-home program + brepjs-importing helper verifies via runProgram", async () => {
    expect(SOURCE.startsWith(REPO)).toBe(false);
    const result = await runProgram(SOURCE);
    expect(result.solid_count).toBe(1);
    expect(result.part_name).toBe("Plate");
    expect(result.volume_mm3).toBeCloseTo(60 * 40 * 12, 6);
    expect(result.bbox_mm.zmax - result.bbox_mm.zmin).toBeCloseTo(12, 6);
    expect(result.face_count).toBe(6);
  }, 120000);

  test("editDesignProgram outside the tree commits program + STEP", async () => {
    const result = await editDesignProgram(SOURCE, THICKER, { author: "agent" });
    expect(result.volume_mm3).toBeCloseTo(60 * 40 * 14, 6);
    expect(result.bbox_mm.zmax - result.bbox_mm.zmin).toBeCloseTo(14, 6);
    expect(readFileSync(SOURCE, "utf-8")).toBe(THICKER);
    expect(existsSync(join(DESIGN_DIR, "plate.step"))).toBe(true);
    // No candidate litter beside the user's program.
    const { readdirSync } = await import("node:fs");
    expect(readdirSync(DESIGN_DIR).sort()).toEqual(
      ["helper.ts", "plate.brep.ts", "plate.step"]);
  }, 120000);

  test("sendDesignToJobPrep outside the tree plans a job with provenance", async () => {
    const result = await sendDesignToJobPrep(SOURCE, {
      out: JOB, material: "150x150x14", home: HOME, author: "agent",
    });
    expect(result.kind).toBe("program");
    expect(result.anchor_id).toBe("part/Plate");
    expect(result.status).toBe("current");
    const job = JSON.parse(readFileSync(join(JOB, "job.json"), "utf-8"));
    expect(job.design_handoff.source).toBe(SOURCE);
    expect(job.source_step).toBe(join(DESIGN_DIR, "plate.step"));
  }, 180000);

  test("edit approval card shows the source change, not a program fragment", async () => {
    const cardSource = join(DESIGN_DIR, "card.brep.ts");
    writeFileSync(cardSource, ORIGINAL);
    const pending = requestPanelApproval({
      tool: "editDesignProgram",
      sessionId: "s-resolve",
      client: { name: "unit-client", version: "1" },
      jobDir: null,
      arguments: { source: cardSource, program: THICKER, confirm: true },
      timeoutMs: 10000,
    });
    const req = listPendingApprovals()
      .find((a) => a.tool === "editDesignProgram");
    expect(req).toBeDefined();
    const joined = JSON.stringify(req!.argument_values);
    // The change itself is readable: thickness 12 -> 14.
    expect(joined).toContain("THICKNESS_MM = 12");
    expect(joined).toContain("THICKNESS_MM = 14");
    // No meaningless fragment of the program text.
    expect(joined).not.toContain("export default");
    expect(req!.argument_values.map((a) => a.key)).not.toContain("program");
    expect(req!.summary ?? "").toContain("THICKNESS_MM");
    decideApproval(req!.id, "deny", req!.binding);
    expect((await refusal(pending)).name).toBe("confirmation_denied");
  }, 60000);

  test("hostile: shadowing brepjs copy beside the program is not used", async () => {
    const shadowDir = join(SCRATCH, "shadow", "design");
    const fakePkg = join(shadowDir, "node_modules", "brepjs");
    mkdirSync(fakePkg, { recursive: true });
    writeFileSync(join(fakePkg, "package.json"), JSON.stringify({
      name: "brepjs", version: "0.0.0-fake", type: "module",
      main: "./index.js", exports: { ".": "./index.js" },
    }));
    writeFileSync(join(fakePkg, "index.js"),
      `export const box = () => { throw new Error("fake brepjs kernel not initialized"); };\n`);
    const program = join(shadowDir, "shadowed.brep.ts");
    writeFileSync(program, [
      `import { box } from "brepjs";`,
      `export default function build() { return box(10, 10, 10); }`,
      ``,
    ].join("\n"));
    const result = await runProgram(program);
    expect(result.volume_mm3).toBeCloseTo(1000, 6);
  }, 120000);

  test("hostile: brepjs/quick refuses by name, single-kernel remedy", async () => {
    const program = join(DESIGN_DIR, "quick.brep.ts");
    writeFileSync(program, [
      `import "brepjs/quick";`,
      `import { box } from "brepjs";`,
      `export default function build() { return box(10, 10, 10); }`,
      ``,
    ].join("\n"));
    const err = await refusal(runProgram(program));
    expect(err.name).toBe("design_program_invalid");
    expect(err.message).toContain("brepjs/quick");
    expect(err.message).toContain(`import from "brepjs"`);
  }, 120000);

  test("hostile: unresolvable brepjs subpath refuses with a true remedy", async () => {
    const program = join(DESIGN_DIR, "badsub.brep.ts");
    writeFileSync(program, [
      `import { box } from "brepjs/no-such-subpath";`,
      `export default function build() { return box(10, 10, 10); }`,
      ``,
    ].join("\n"));
    const err = await refusal(runProgram(program));
    expect(err.name).toBe("design_dependency_missing");
    expect(err.message).toContain("brepjs/no-such-subpath");
    // The repo install is present: bun install cannot fix a
    // bad specifier, so it must not be the remedy.
    expect(err.message).not.toContain("Remedy: run `bun install`");
  }, 120000);
});
