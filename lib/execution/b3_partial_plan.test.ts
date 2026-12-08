// V4.25 corpus-b3 (B3 port): end-to-end — the cuttable part of a
// partially uncuttable job flows through toolpaths, validation,
// sim --verify and G-code, and the uncuttable pocket stays uncut.
//
// The job is a synthetic 60x40 mm part on a 70x50 mm sheet of 5 mm
// stock, the part inset 5 mm so the profile kerf stays inside the
// stock. It has one cuttable pocket (a 10 mm circle), the collet
// shape (a 0.28 mm wide slot, POCKET_D1.50 — no standard endmill
// fits: EM0.50 needs 0.110 mm/side overcut vs the 0.070 limit),
// and the outer profile. The slot's floor is the stock's own
// material: the sim must report the slot's uncut volume as
// expected-extra (skipped), not as a failure.
//
// On base this fails at planTools (no plans). On the branch the
// whole chain runs: toolpaths cover only the cuttable layers,
// validateJob passes, sim --verify returns expected_extra, and the
// masso-mm post runs. A control overlay built WITHOUT the
// planner-skipped set still fails (verdict fail) on both trees —
// that pins the fix to the marking, not to the geometry.
//
// Also pinned here: validateJob's toolplan.skipped shape check — a
// skipped layer that IS planned, or that names no job layer, is a
// validation failure (on base there is no such check, so the
// corrupt job passes — that is the RED for the validator half).
//
// Run: bun test lib/execution/b3_partial_plan.test.ts
import { describe, test, expect } from "bun:test";
import { existsSync, mkdirSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  planTools,
  toolplanSettings,
  type PlanInputLayer,
} from "../pipeline/toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";
import { toolpathsEnvelope } from "./toolpaths.ts";
import { validateJob } from "./validate_job.ts";
import { prepareSim } from "./sim.ts";
import { runPrepass } from "./sim_prepass.ts";
import { createSliceManager, createCpuSliceEngine, stepSlice } from "./sim_slices.ts";
import { loadJobGeometry, type LoadedJobGeometry } from "./geometry.ts";
import {
  validateStockJob,
  buildStockOverlay,
  validateStock,
  type ToolpathEntryIn,
} from "./sim_validate.ts";
import { gcodeEnvelope } from "./gcode.ts";
import type { PreparedSim } from "./sim.ts";
import type { SimGrid } from "./sim_grid.ts";
import { updateManifestSkips } from "../app/assemble.ts";
import { manifestTxt } from "../pipeline/toolplan.ts";

const CFG: ToolplanConfig = {
  feed_mm_s: null,
  finish_allowance_mm: 0.5,
  finish_corners: true,
  max_corner_radius_mm: null,
  max_plans: 3,
  plunge_mm_s: null,
  spindle_rpm: 20000,
  standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625],
  standard_endmills_mm: [1, 0.8, 0.5],
  stepdown_mm: 3,
  stepover_pct: 40,
  tool_change_seconds: 300,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const SETTINGS = toolplanSettings(CFG);

function failedChecks(job: Record<string, unknown>): string[] {
  const { checks } = validateJob(job) as unknown as {
    checks: { name: string; ok: boolean; detail: string }[];
  };
  return checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`);
}

function layer(
  name: string,
  operation: PlanInputLayer["operation"],
  cut: number,
  minWidth: number,
  area: number,
  perim: number,
  bbox: [number, number, number, number],
): PlanInputLayer {
  return {
    layer: name,
    operation,
    part: "P01",
    start_depth: 0,
    cut_depth: cut,
    floor_z: 5 - cut,
    est: {
      perimeter_mm: perim,
      area_mm2: area,
      depth_mm: cut,
      min_width_mm: minWidth,
      bbox_mm: bbox,
      loop_count: 1,
    },
  };
}

// Part (5,5)-(65,45) on a 70x50 sheet; the pocket is a 10 mm circle
// at (25,25); the slot is 0.28x20 at (45,15)-(45.28,35).
const LAYERS: PlanInputLayer[] = [
  layer("POCKET_D2.00", "pocket", 2, 10, 78.54, 31.416, [20, 20, 30, 30]),
  layer("POCKET_D1.50", "pocket", 1.5, 0.28, 5.6, 40.56, [45, 15, 45.28, 35]),
  layer("PROFILE_THRU", "profile", 5, 40, 2400, 200, [5, 5, 65, 45]),
];

const DXF = [
  "0", "SECTION", "2", "ENTITIES",
  // Outer profile: square (5,5)-(65,45), closed.
  "0", "LWPOLYLINE", "8", "PROFILE_THRU", "70", "1", "90", "5",
  "10", "5", "20", "5",
  "10", "65", "20", "5",
  "10", "65", "20", "45",
  "10", "5", "20", "45",
  "10", "5", "20", "5",
  // Cuttable pocket: circle Ø10 at (25,25).
  "0", "CIRCLE", "8", "POCKET_D2.00", "10", "25", "20", "25", "40", "5",
  // Uncuttable slot: 0.28x20 rectangle (45,15)-(45.28,35), closed.
  "0", "LWPOLYLINE", "8", "POCKET_D1.50", "70", "1", "90", "5",
  "10", "45", "20", "15",
  "10", "45.28", "20", "15",
  "10", "45.28", "20", "35",
  "10", "45", "20", "35",
  "10", "45", "20", "15",
  "0", "ENDSEC", "0", "EOF",
].join("\n") + "\n";

function writeJobDir(dir: string, job: Record<string, unknown>): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "job.json"), JSON.stringify(job, null, 2), "utf-8");
  writeFileSync(join(dir, `${dir.split("/").pop()}.dxf`), DXF, "utf-8");
}

// Single-part jobs carry no `part` field on their layers
// (toolpaths.ts: "Layers without a `part` field belong to the
// single part"); the planner input keeps part: "P01" for the
// tool-size cap, but the job.json copy drops it or the envelope
// fails part_missing.
function jobLayers(): Record<string, unknown>[] {
  return LAYERS.map(({ part, ...rest }) => rest as unknown as Record<string, unknown>);
}

function baseJob(plans: unknown[], chosenId: unknown): Record<string, unknown> {
  return {
    job_version: 3,
    job_id: "b3-e2e",
    config_snapshot: {},
    z_top: 5,
    parts: null,
    material: null,
    suggested_material: { x: 70, y: 50, thickness: 5 },
    layers: jobLayers(),
    cut_order: ["POCKET_D2.00", "POCKET_D1.50", "PROFILE_THRU"],
    tool_plan: { chosen: chosenId, plans, error: null },
  };
}

// The CPU sim (the sim_validate.test.ts runCpuSim pattern): the
// slice manager over the prepared job.
function runCpuSim(dir: string): { prep: PreparedSim; grid: SimGrid; loaded: LoadedJobGeometry } {
  const loaded = loadJobGeometry(dir);
  const job = loaded.job as Record<string, unknown>;
  const prep = prepareSim(job, loaded.bounds);
  const pp = runPrepass(prep);
  const man = createSliceManager(prep, pp, createCpuSliceEngine(), { retainDeltaLog: false });
  while (stepSlice(man) !== null) {}
  return { prep, grid: man.grid, loaded };
}

function entriesOf(job: Record<string, unknown>): ToolpathEntryIn[] {
  const tp = job["toolpaths"] as { operations?: Record<string, unknown>[] } | undefined;
  return (tp?.operations ?? []).map((o) => ({
    layer: typeof o["layer"] === "string" ? o["layer"] : "",
    operation: typeof o["operation"] === "string" ? o["operation"] : "",
    tool_id: typeof o["tool_id"] === "string" ? o["tool_id"] : "",
    tabs: (o["tabs"] as ToolpathEntryIn["tabs"]) ?? null,
    skipped: (o["skipped"] as ToolpathEntryIn["skipped"]) ?? [],
    z_bottom_mm: typeof o["z_bottom_mm"] === "number" ? o["z_bottom_mm"] : undefined,
    moves: Array.isArray(o["moves"]) ? (o["moves"] as ToolpathEntryIn["moves"]) : undefined,
  }));
}

describe("B3 end-to-end: the cuttable part flows, the slot stays uncut", () => {
  test("plan -> toolpaths -> validate -> sim --verify -> gcode", () => {
    const dir = join(tmpdir(), `b3-e2e-${process.pid}`);
    rmSync(dir, { recursive: true, force: true });
    try {
      const { plans, error } = planTools(LAYERS, SETTINGS, 60);
      expect(error).toBeNull();
      expect(plans.length).toBeGreaterThan(0);
      const chosen = plans[0]!;
      expect(chosen.layers.map((l) => l.layer).sort()).toEqual(
        ["POCKET_D2.00", "PROFILE_THRU"].sort(),
      );

      const job = baseJob(plans, chosen.id);
      writeJobDir(dir, job);

      // Toolpaths: only the cuttable layers get operations; the slot
      // gets none (it is planner-skipped, never generator-skipped).
      const tp = toolpathsEnvelope(dir);
      expect(tp.ok).toBe(true);
      const opLayers = (tp.toolpaths as { operations: { layer: string }[] }).operations.map((o) => o.layer);
      expect(opLayers).toContain("POCKET_D2.00");
      expect(opLayers).toContain("PROFILE_THRU");
      expect(opLayers).not.toContain("POCKET_D1.50");
      job.toolpaths = tp.toolpaths;
      writeJobDir(dir, job);

      // Validation accepts a job with a skipped layer.
      expect(failedChecks(job)).toEqual([]);

      // Sim --verify: the slot's uncut volume is expected-extra,
      // not a failure — the part is clean apart from it.
      const { prep, grid, loaded } = runCpuSim(dir);
      const res = validateStockJob(dir, prep, grid, loaded);
      expect(res).not.toBeNull();
      expect(res!.verdict).toBe("expected_extra");
      expect(res!.parts[0]!.verdict).toBe("expected_extra");
      expect(res!.parts[0]!.oopsie_volume_mm3).toBe(0);

      // G-code posts for the cuttable part.
      const g = gcodeEnvelope(dir, "masso-mm", false);
      expect(g.ok).toBe(true);
      const gFile = (g as { file?: string }).file;
      expect(typeof gFile).toBe("string");
      expect(existsSync(join(dir, gFile!))).toBe(true);
      expect(readFileSync(join(dir, gFile!), "utf-8").length).toBeGreaterThan(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);

  test("control: the same overlay without the planner-skipped set fails", () => {
    // The fix is the marking, not the geometry: build the overlay
    // the base way (planner-skipped layers NOT marked skipped) and
    // the slot's uncut volume must fail the verify. Passes on both
    // trees; pins that the e2e's expected_extra comes from the fix.
    // The job is built from the cuttable-only plan (which plans on
    // both trees) — only the overlay's marking differs.
    const dir = join(tmpdir(), `b3-e2e-ctrl-${process.pid}`);
    rmSync(dir, { recursive: true, force: true });
    try {
      const cuttable = LAYERS.filter((l) => l.layer !== "POCKET_D1.50");
      const { plans, error } = planTools(cuttable, SETTINGS, 60);
      expect(error).toBeNull();
      const chosen = plans[0]!;
      const job = baseJob(plans, chosen.id);
      writeJobDir(dir, job);
      const tp = toolpathsEnvelope(dir);
      expect(tp.ok).toBe(true);
      job.toolpaths = tp.toolpaths;
      writeJobDir(dir, job);

      const { prep, grid, loaded } = runCpuSim(dir);
      const toolRadiusById = new Map<string, number>();
      for (const [id, t] of prep.tools) toolRadiusById.set(id, t.radiusMm);
      const heights = new Map<string, number>([["__single__", 5]]);
      // No planner-skipped set passed (the base behaviour): the
      // slot void is unmarked, so its uncut volume counts as
      // extraRemaining and the verify fails.
      const overlay = buildStockOverlay(loaded, heights, grid, entriesOf(job), toolRadiusById);
      const res = validateStock(grid, overlay, {});
      expect(res.verdict).toBe("fail");
      expect(res.parts[0]!.extra_volume_mm3).toBeGreaterThan(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);

  test("validateJob rejects a corrupt toolplan.skipped", () => {
    // A skipped layer that IS planned (or names no job layer) is a
    // validation failure — the record must be self-consistent. On
    // base there is no such check, so this corrupt job passes:
    // that is the RED for the validator half of the fix. The job
    // is built from the cuttable-only plan (which plans on both
    // trees) with real toolpaths attached, so the skipped check is
    // the only thing that can fail it.
    const dir = join(tmpdir(), `b3-corrupt-${process.pid}`);
    rmSync(dir, { recursive: true, force: true });
    try {
      const cuttable = LAYERS.filter((l) => l.layer !== "POCKET_D1.50");
      const { plans, error } = planTools(cuttable, SETTINGS, 60);
      expect(error).toBeNull();
      const job = baseJob(plans, plans[0]!.id);
      writeJobDir(dir, job);
      const tp = toolpathsEnvelope(dir);
      expect(tp.ok).toBe(true);
      job.toolpaths = tp.toolpaths;

      const corrupt = (skip: Record<string, unknown>[]) => {
        const j = JSON.parse(JSON.stringify(job)) as Record<string, unknown>;
        const tpj = j.tool_plan as { plans: { skipped?: unknown }[] };
        tpj.plans[0]!.skipped = skip;
        return j;
      };
      const goodSkip = [{
        layer: "POCKET_D1.50",
        operation: "pocket",
        reason: "no_tool_fits",
        detail: "no standard endmill fits: pocket 0.28 mm wide",
        min_width_mm: 0.28,
        required_overcut_mm_per_side: 0.11,
        overcut_limit_mm_per_side: 0.07,
        closest_tool_id: "EM0.50",
      }];
      // A well-formed skip passes.
      expect(failedChecks(corrupt(goodSkip))).toEqual([]);
      // A planned layer listed as skipped fails.
      const planned = failedChecks(corrupt([{ ...goodSkip[0]!, layer: "PROFILE_THRU" }]));
      expect(planned.length).toBeGreaterThan(0);
      expect(planned.some((c) => c.includes("skipped"))).toBe(true);
      // A skipped layer that names no job layer fails.
      const ghost = failedChecks(corrupt([{ ...goodSkip[0]!, layer: "POCKET_D9.99" }]));
      expect(ghost.length).toBeGreaterThan(0);
      expect(ghost.some((c) => c.includes("skipped"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("updateManifestSkips merges plan skips with generator skips", () => {
    // The manifest is written at plan time (carrying the plan
    // skips); the toolpaths-time rewrite must keep them and add
    // the generator skips — not strip the plan skips (the
    // addGeneratorSkipsToManifest rewrite drops every
    // `# skipped:` line and re-adds only the skips it is given).
    const dir = join(tmpdir(), `b3-manifest-${process.pid}`);
    rmSync(dir, { recursive: true, force: true });
    try {
      const { plans, error } = planTools(LAYERS, SETTINGS, 60);
      expect(error).toBeNull();
      const chosen = plans[0]!;
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "manifest.txt"), manifestTxt(chosen, LAYERS, "b3.dxf", SETTINGS), "utf-8");
      const before = readFileSync(join(dir, "manifest.txt"), "utf-8");
      expect(before).toContain("# skipped: POCKET_D1.50|no_tool_fits|");
      const job: Record<string, unknown> = {
        tool_plan: { chosen: chosen.id, plans },
        toolpaths: {
          skipped: [{ layer: "POCKET_D2.00", loop: 0, reason: "tool_too_large", detail: "no ring fits" }],
        },
      };
      updateManifestSkips(dir, job);
      const after = readFileSync(join(dir, "manifest.txt"), "utf-8");
      // The plan skip survives the rewrite, and the generator
      // skip is added alongside it (both clauses on # plan:).
      expect(after).toContain("# skipped: POCKET_D1.50|no_tool_fits|");
      expect(after).toContain("# skipped: POCKET_D2.00|tool_too_large|no ring fits");
      expect(after).toContain("; skipped: POCKET_D1.50 — no_tool_fits:");
      expect(after).toContain("; skipped: POCKET_D2.00 — tool_too_large:");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
