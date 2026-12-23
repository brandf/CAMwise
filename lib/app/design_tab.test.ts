// lib/app/design_tab.test.ts — V5.8a Design tab viewer/selector
// (v428designtab) unit leg.
//
// Verify-first on base ad0d4ea4 (= v4 HEAD): design programs
// exist (lib/design/, V5.2) and STEP loading lives in Job Prep,
// but there is no Design tab, no design load/selection API, and
// agent-panel anchors have no design surface to bind to (grep
// clean for design in server/public + server.ts + page_tools).
//
// Contract this leg pins (M2 implements it):
//   - loadDesign(source) loads a .brep.ts program (verified via
//     the V5.2 runProgram loop) or a STEP file (kernel import),
//     lists its parts with stable anchor ids part/<name> (the
//     V5.4a anchor model), volume/bbox/face count, and a mesh
//     for the reused 3D view. Program part identity comes from
//     the program's partName export (container Bottom), STEP
//     part naming follows classify (one solid -> file stem,
//     N solids -> P01_P01, P02_P02, ...) so design anchors are
//     the same ids a planned job carries — stable across
//     reload/re-plan, never an index.
//   - Unknown source kind refuses design_source_unknown,
//     missing/corrupt program design_program_invalid, missing
//     STEP step_file_not_found, corrupt STEP step_unreadable —
//     by name, nothing written.
//   - Selection is a fact both sides read: selectDesignPart
//     validates the anchor against a fresh load (unknown ->
//     anchor_unknown, selection unchanged) and stores it under
//     the agent-state root (never in a job dir); loadDesign
//     re-derives anchors and reports the stored selection
//     anchored, or orphaned by name (anchor_orphaned, snapshot
//     unmoved) when the part was renamed. A corrupt selection
//     file surfaces design_selection_corrupt, never a crash
//     and never an invented selection.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/app/design_tab.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  existsSync, mkdirSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { CamwiseError } from "../model/index.ts";
import { runProgram } from "../design/index.ts";
import {
  loadDesign, readDesignSelection, selectDesignPart,
} from "./design_tab.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH_ROOT = process.env.TMPDIR ?? join(REPO, "..", "tmp-scratch");
const SCRATCH = join(SCRATCH_ROOT, `v428designtab-unit-${process.pid}`);
const STATE_DIR = join(SCRATCH, "agent-state");
const BOTTOM_PROGRAM = join(
  REPO, "lib", "design", "programs", "container-bottom.brep.ts");
const BENCH_INPUT_STEP = join(
  REPO, "docs-v4", "bench", "runs", "jobs", "container",
  "inputs", "input.step");
const HAVE_BENCH = existsSync(BENCH_INPUT_STEP);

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
  rmSync(SCRATCH, { recursive: true, force: true });
  mkdirSync(STATE_DIR, { recursive: true });
  process.env.CAMWISE_AGENT_STATE_DIR = STATE_DIR;
});

afterAll(() => {
  delete process.env.CAMWISE_AGENT_STATE_DIR;
  rmSync(SCRATCH, { recursive: true, force: true });
});

describe("design tab load (V5.8a)", () => {
  test("bench container program loads: Bottom part, stable anchor, mesh", async () => {
    const design = await loadDesign(BOTTOM_PROGRAM);
    expect(design.kind).toBe("program");
    expect(design.source).toBe(BOTTOM_PROGRAM);
    expect(design.parts.length).toBe(1);
    const bottom = design.parts[0]!;
    expect(bottom.name).toBe("Bottom");
    expect(bottom.anchor_id).toBe("part/Bottom");
    expect(bottom.data_role).toBe("part");
    expect(bottom.volume_mm3).toBeCloseTo(75398.223686, 3);
    expect(bottom.bbox_mm.xmax - bottom.bbox_mm.xmin).toBeCloseTo(100, 6);
    expect(bottom.bbox_mm.ymax - bottom.bbox_mm.ymin).toBeCloseTo(100, 6);
    expect(bottom.bbox_mm.zmax - bottom.bbox_mm.zmin).toBeCloseTo(12, 6);
    expect(bottom.face_count).toBe(13);
    expect(bottom.mesh.positions.length).toBeGreaterThan(0);
    expect(bottom.mesh.positions.length % 3).toBe(0);
    expect(bottom.mesh.indices.length).toBeGreaterThan(0);
    expect(bottom.mesh.indices.length % 3).toBe(0);
    // Reload re-derives the identical anchor (not an index).
    const again = await loadDesign(BOTTOM_PROGRAM);
    expect(again.parts.map((p) => p.anchor_id)).toEqual(["part/Bottom"]);
  }, 60000);

  test("STEP loads: single solid named by stem, bench container two parts", async () => {
    const stepPath = join(SCRATCH, "bottom.step");
    await runProgram(BOTTOM_PROGRAM, { stepPath });
    const single = await loadDesign(stepPath);
    expect(single.kind).toBe("step");
    expect(single.parts.map((p) => p.anchor_id)).toEqual(["part/bottom"]);
    expect(single.parts[0]!.volume_mm3).toBeCloseTo(75398.223686, 3);
    expect(single.parts[0]!.mesh.indices.length).toBeGreaterThan(0);

    if (HAVE_BENCH) {
      const bench = await loadDesign(BENCH_INPUT_STEP);
      expect(bench.kind).toBe("step");
      // Classify naming: the same anchors the planned job carries.
      expect(bench.parts.map((p) => p.anchor_id)).toEqual(
        ["part/P01_P01", "part/P02_P02"]);
      for (const part of bench.parts) {
        expect(part.volume_mm3).toBeGreaterThan(0);
        expect(part.mesh.indices.length).toBeGreaterThan(0);
      }
    }
  }, 60000);

  test("unknown/corrupt sources refuse by name", async () => {
    const txt = join(SCRATCH, "notes.txt");
    writeFileSync(txt, "not a design\n");
    expect(await errorName(loadDesign(txt))).toBe("design_source_unknown");
    expect(await errorName(loadDesign(join(SCRATCH, "nope.brep.ts"))))
      .toBe("design_program_invalid");
    expect(await errorName(loadDesign(join(SCRATCH, "nope.step"))))
      .toBe("step_file_not_found");

    const corruptProgram = join(SCRATCH, "corrupt.brep.ts");
    writeFileSync(corruptProgram, "export default function build( {\n");
    expect(await errorName(loadDesign(corruptProgram)))
      .toBe("design_program_invalid");

    const noBuild = join(SCRATCH, "nobuild.brep.ts");
    writeFileSync(noBuild, "export const x = 1;\n");
    expect(await errorName(loadDesign(noBuild)))
      .toBe("design_program_invalid");

    const corruptStep = join(SCRATCH, "corrupt.step");
    writeFileSync(corruptStep, "this is not STEP data at all\n");
    expect(await errorName(loadDesign(corruptStep))).toBe("step_unreadable");
  }, 60000);
});

describe("design selection fact (V5.8a)", () => {
  test("select Bottom, read back identical after reload; unknown anchor refused", async () => {
    expect(readDesignSelection().selection).toBeNull();
    const selection = await selectDesignPart(
      BOTTOM_PROGRAM, "part/Bottom", "Brandon");
    expect(selection.anchor_id).toBe("part/Bottom");
    expect(selection.source).toBe(BOTTOM_PROGRAM);
    expect(selection.part).toBe("Bottom");

    const read = readDesignSelection();
    expect(read.selection?.anchor_id).toBe("part/Bottom");

    const design = await loadDesign(BOTTOM_PROGRAM);
    expect(design.selection?.anchor_id).toBe("part/Bottom");
    expect(design.selection_status).toBe("anchored");

    expect(await errorName(
      selectDesignPart(BOTTOM_PROGRAM, "part/Nope", "agent")))
      .toBe("anchor_unknown");
    // Refusal changed nothing.
    expect(readDesignSelection().selection?.anchor_id).toBe("part/Bottom");
  }, 60000);

  test("renamed part orphans the selection by name, never re-points", async () => {
    // In-tree so the program's bare "brepjs" import resolves.
    const renamed = join(
      REPO, "lib", "design", "programs",
      `.hostile-renamed-${process.pid}.brep.ts`);
    const source = readFileSync(BOTTOM_PROGRAM, "utf-8")
      .replaceAll('"Bottom"', '"Renamed"');
    writeFileSync(renamed, source);
    try {
      await selectDesignPart(renamed, "part/Renamed", "agent");
      // Same path, part identity back to Bottom: the stored
      // part/Renamed anchor no longer derives from the source.
      writeFileSync(
        renamed,
        readFileSync(BOTTOM_PROGRAM, "utf-8") + "\n// part identity restored\n");
      const design = await loadDesign(renamed);
      expect(design.parts.map((p) => p.anchor_id)).toEqual(["part/Bottom"]);
      expect(design.selection_status).toBe("orphaned");
      expect(design.selection_error).toBe("anchor_orphaned");
      expect(design.selection?.anchor_id).toBe("part/Renamed");
    } finally {
      rmSync(renamed, { force: true });
    }
  }, 60000);

  test("corrupt selection file surfaces by name, no invented selection", async () => {
    const file = join(STATE_DIR, "agent-design", "selection.json");
    writeFileSync(file, "{not json\n");
    const read = readDesignSelection();
    expect(read.selection).toBeNull();
    expect(read.selection_error).toBe("design_selection_corrupt");
    const design = await loadDesign(BOTTOM_PROGRAM);
    expect(design.selection).toBeNull();
    expect(design.selection_error).toBe("design_selection_corrupt");
  }, 60000);
});
