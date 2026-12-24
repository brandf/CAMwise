// v428nestmotion (NEd motion-aware nesting adjudication,
// Round 3) — M1 measurement + failing e2e.
//
// NEc (v428nestdefault) made nesting default-ON adjudicated
// on sheet area alone. Verify-first on base v4 cafd22f2
// (TMPDIR=tmp-scratch, bench/home copied read-only to
// scratch, eight_parts bench STEP fresh cmdPlan full,
// node_modules copied from boundaryraster brepjs sibling,
// never bun install):
//   eight_parts explicit false: suggested 580x110, Plan A
//     cutting 3994.0 + change 600 = 4594.0, shelf req
//     548.6x72.7 = 39883 mm2, yield 40.43%.
//   eight_parts true/default: nested chosen, suggested
//     540x110, req 508.96x72.7 = 37001 mm2 (-7.23% area),
//     yield 43.57%, Plan A cutting 4070.4 (+76.4, +1.91%:
//     P01 facing 519.7 -> 586.2 rotated-90 raster +66.5,
//     priced travel 62.1 -> 71.9 +9.8), total 4670.4
//     (+1.66%). Area win silently bought motion loss —
//     nothing in the record/flag names the +76.4 s.
//   eight grain-x true: nested req 515.449x72.7 = 37473
//     (-6.04%), yield 43.03%, rotations all 0, Plan A
//     cutting 4005.6 (+11.6, +0.29%, travel/order only),
//     suggested 550x110 vs shelf 580x110.
//   Bartop 18-part (f1 corpus footprints, bed 1222.4):
//     shelf splits 2 sheets, default nesting 1 bed sheet
//     (req 1166.3x1177.2 per NEc) — sheet-count win.
//   L-brackets x4 (NEc e2e): nested yield 65.68 vs shelf
//     48.77%, suggested 380x150 vs 500x150, toolpath motion
//     252.2 vs 254.6 s — area AND motion win.
//
// Adjudication design (M2): price BOTH candidate layouts
// counterfactually at layout time (clone the pre-layout
// job, lay out shelf and forced-nested, re-plan each with
// planJobLayers — the same core plan() uses, so the
// estimate is the Plan A the job will actually carry, not
// a proxy), record shelf/nested Plan A seconds + area and
// motion deltas + the combined criterion in job.nesting,
// and choose on the combined criterion:
//   fewer sheets dominates (setup/sheet win; motion delta
//     still recorded and named when worse);
//   more sheets never wins on motion alone;
//   same sheets: nested iff (nestedArea/shelfArea) *
//     (nestedPlanA/shelfPlanA) < 1 — equal log weighting,
//     a % of motion costs exactly a % of sheet area.
//     eight: 0.9277 * 1.0166 = 0.943 < 1 nested stands,
//     forgone motion +76.4 s named. grain-x: 0.9396 *
//     1.0025 = 0.942 nested. A -2% area / +5% motion
//     candidate now leaves shelf standing with the forgone
//     area named; a +2% area / -5% motion candidate wins
//     nested with the forgone area named.
//   motion unpriceable (no layers / no plan / counter-
//     factual failure): named motion_unavailable in the
//     record, adjudication falls back to the NEc area
//     criterion — never a silently invented motion number.
// Explicit false stays shelf-silent byte-identical;
// explicit true record always (incl. shelf-stands, motion
// named); default record+flag only when nested chosen
// (NEc suppression preserved, so default no-win and
// single-part stay byte-identical to explicit false).
//
// M1 pins the criterion (pure adjudicateNesting, RED on
// base: not exported) + record shape at layout() (RED: no
// motion fields) + the L-bracket e2e leg (RED: record
// carries no motion). M2 implements + re-measures pins.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/nesting_motion.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { ResolvedConfig } from "../model/config.ts";
import type { Job, PartInfo } from "../model/job.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import { verifyNestedSpacing } from "./layout.ts";
import * as layoutModule from "./layout.ts";
// M1 RED: adjudicateNesting does not exist on base yet.
const adjudicateNesting = (layoutModule as Obj).adjudicateNesting as (i: Obj) => Obj;
import { layout, type StageContext } from "./stages.ts";
import { runProgram } from "../design/run_program.ts";
import { createKernel } from "../kernel/index.ts";
import { cmdPlan, cmdToolpaths, cmdGcode, type CmdCtx } from "../app/commands.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";
import { gcodeEnvelope } from "../execution/gcode.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
type Obj = Record<string, any>;

const CONFIG: ResolvedConfig = {
  clamp_margin_mm: 15,
  material: null,
  grain_direction: null,
  cut_direction: null,
  min_tool_mm: 0,
  only: null,
  orientation_penalties: {
    flip: 0, hole_not_from_top: 0, no_plan: 0,
    pocket_not_from_top: 0, post_cnc_3d: 0,
    post_decision_needed: 0, post_drill_press: 0,
    post_hand_router: 0, post_router_table: 0,
  },
  orientation_tie_minutes: 0,
  pin_clearance_mm: 3,
  pin_diameter_mm: 6,
  tol_mm: 0.01,
  toolplan: {
    feed_mm_s: null, finish_allowance_mm: 0, finish_corners: false,
    max_corner_radius_mm: null, max_plans: 3, plunge_mm_s: null,
    spindle_rpm: 18000, standard_endmills_in: [], standard_endmills_mm: [],
  },
  web_min_mm: 5,
  z_zero: "top",
  z_zero_source: "default",
  max_drill_mm: 20.0,
  post_method_overrides: {},
};

describe("adjudicateNesting combined criterion (NEd)", () => {
  const base = {
    shelfSheets: 1, nestedSheets: 1,
    shelfAreaMm2: 39883, nestedAreaMm2: 37001,
    shelfPlanASeconds: 4594, nestedPlanASeconds: 4670.4,
  };
  test("eight_parts measured: -7.23% area, +1.66% Plan A -> nested, forgone motion quantified", () => {
    const r = adjudicateNesting(base);
    expect(r.chooseNested).toBe(true);
    expect(r.areaDeltaPct).toBeCloseTo(-7.23, 1);
    expect(r.motionDeltaPct).toBeCloseTo(1.66, 1);
    expect(r.combinedRatio).toBeCloseTo(0.943, 2);
    expect(r.combinedRatio!).toBeLessThan(1);
  });
  test("grain-x eight measured: -6.04% area, +0.25% Plan A -> nested", () => {
    const r = adjudicateNesting({
      ...base, nestedAreaMm2: 37473, nestedPlanASeconds: 4605.6,
    });
    expect(r.chooseNested).toBe(true);
    expect(r.combinedRatio!).toBeLessThan(1);
  });
  test("area win bought with bigger motion loss: shelf stands (forgone area)", () => {
    const r = adjudicateNesting({
      shelfSheets: 1, nestedSheets: 1,
      shelfAreaMm2: 10000, nestedAreaMm2: 9800,
      shelfPlanASeconds: 1000, nestedPlanASeconds: 1050,
    });
    expect(r.chooseNested).toBe(false);
    expect(r.combinedRatio!).toBeGreaterThan(1);
  });
  test("motion win bought with smaller area loss: nested (forgone area named by caller)", () => {
    const r = adjudicateNesting({
      shelfSheets: 1, nestedSheets: 1,
      shelfAreaMm2: 10000, nestedAreaMm2: 10200,
      shelfPlanASeconds: 1000, nestedPlanASeconds: 950,
    });
    expect(r.chooseNested).toBe(true);
    expect(r.areaDeltaPct).toBeCloseTo(2, 5);
    expect(r.motionDeltaPct).toBeCloseTo(-5, 5);
  });
  test("fewer sheets dominates even at +20% motion (Bartop shape)", () => {
    const r = adjudicateNesting({
      shelfSheets: 2, nestedSheets: 1,
      shelfAreaMm2: 20000, nestedAreaMm2: 21000,
      shelfPlanASeconds: 1000, nestedPlanASeconds: 1200,
    });
    expect(r.chooseNested).toBe(true);
  });
  test("more sheets never wins on motion alone", () => {
    const r = adjudicateNesting({
      shelfSheets: 1, nestedSheets: 2,
      shelfAreaMm2: 10000, nestedAreaMm2: 9000,
      shelfPlanASeconds: 1000, nestedPlanASeconds: 800,
    });
    expect(r.chooseNested).toBe(false);
  });
  test("motion unpriceable (null): NEc area criterion, combined null", () => {
    const win = adjudicateNesting({ ...base, shelfPlanASeconds: null, nestedPlanASeconds: null });
    expect(win.chooseNested).toBe(true);
    expect(win.combinedRatio).toBeNull();
    expect(win.motionDeltaPct).toBeNull();
    const lose = adjudicateNesting({
      ...base, nestedAreaMm2: 40000,
      shelfPlanASeconds: null, nestedPlanASeconds: null,
    });
    expect(lose.chooseNested).toBe(false);
  });
  test("exact match on area and motion: shelf stands", () => {
    const r = adjudicateNesting({
      shelfSheets: 1, nestedSheets: 1,
      shelfAreaMm2: 10000, nestedAreaMm2: 10000,
      shelfPlanASeconds: 1000, nestedPlanASeconds: 1000,
    });
    expect(r.chooseNested).toBe(false);
  });
});

function makeJob(parts: [string, number, number, number][]): Job {
  const partInfos: PartInfo[] = parts.map(([name, w, d, h]) => ({
    name, label: name, flip_x: false, flip_y: false,
    footprint_mm: [w, d], height_mm: h, holes: [], layers: [],
    pack_rotate_z_deg: 0, pocket_count: 0, profile_tool_dia_mm: null,
    rotate_z_deg: 0,
    stock: { thickness: h, x_min: 0, y_min: 0, x_max: w, y_max: d, z_min: 0, z_max: h },
    x_mm: null, y_mm: null, z_top: h,
  }));
  return {
    job_version: 2, job_id: "nesting-motion-test", cli_version: "test",
    created_at: "2026-12-24T00:00:00Z", source_step: "nest.step",
    source_step_sha256: "", units: "mm", clamp_margin_mm: 15,
    config_snapshot: null, z_zero: "top", z_zero_source: "default",
    material: null, parts: partInfos, layers: [], layout: [],
    spacing: null, suggested_material: null, usable_area_mm: null,
    registration_pins: null, tool_plan: { plans: [], error: null, chosen: "" },
    flags: [], outputs: [],
  } as unknown as Job;
}

describe("layout() nesting motion record (NEd)", () => {
  let root = "";
  beforeAll(() => {
    mkdirSync(SCRATCH, { recursive: true });
    root = mkdtempSync(join(SCRATCH, "nesting-motion-layout-"));
  });
  afterAll(() => {
    if (root) rmSync(root, { recursive: true, force: true });
  });
  let seq = 0;
  const runLayout = (
    job: Job,
    nesting: boolean | undefined,
    extra: Obj = {},
    machine: Obj = null,
  ) => {
    const dir = join(root, `job-${seq++}`);
    mkdirSync(dir, { recursive: true });
    const ctx = {
      dir: jobDirFromPath(dir),
      config: {
        ...CONFIG,
        ...(nesting === undefined ? {} : { true_shape_nesting: nesting }),
        ...extra,
      },
      machine,
    } as unknown as StageContext;
    return layout(ctx, job, {}) as Obj;
  };
  const PARTS: [string, number, number, number][] = [
    ["A", 80, 80, 12], ["B", 80, 20, 12],
    ["C", 80, 20, 12], ["D", 80, 20, 12],
  ];

  test("default nested chosen, no layers: motion unavailable named, area fallback, criterion in record", () => {
    const dflt = runLayout(makeJob(PARTS), undefined);
    const rec = dflt.nesting;
    expect(rec).toBeDefined();
    expect(rec.chosen).toBe("true_shape");
    expect(rec.defaulted).toBe(true);
    // No layers to price: motion is null + named, never invented.
    expect(rec.motion).toBeNull();
    expect(typeof rec.motion_unavailable).toBe("string");
    expect(rec.motion_unavailable.length).toBeGreaterThan(0);
    expect(rec.reason).toContain("motion");
    const flag = dflt.flags.find((f: string) => f.includes("TRUE-SHAPE NESTING"));
    expect(flag).toContain("motion");
  });

  test("explicit true shelf-stands: record carries motion fields", () => {
    const squares: [string, number, number, number][] = [
      ["A", 60, 60, 12], ["B", 60, 60, 12],
    ];
    const on = runLayout(makeJob(squares), true);
    expect(on.nesting.chosen).toBe("shelf");
    expect("motion" in on.nesting).toBe(true);
    expect(on.nesting.motion).toBeNull();
    expect(typeof on.nesting.motion_unavailable).toBe("string");
  });

  test("explicit false + single-part default: no record, byte-identical layout/flags", () => {
    const off = runLayout(makeJob(PARTS), false);
    expect(off.nesting).toBeUndefined();
    expect(off.flags.some((f: string) => f.includes("NESTING"))).toBe(false);
    const singleOff = runLayout(makeJob([["A", 80, 50, 12]]), false);
    const singleDflt = runLayout(makeJob([["A", 80, 50, 12]]), undefined);
    expect(singleDflt.nesting).toBeUndefined();
    expect(JSON.stringify(singleDflt.layout)).toBe(JSON.stringify(singleOff.layout));
    expect(JSON.stringify(singleDflt.flags)).toBe(JSON.stringify(singleOff.flags));
  });

  test("Bartop 18-part default: fewer sheets dominates, motion named unavailable (synthetic, no layers)", () => {
    const BARTOP: [string, number, number, number][] = [
      ["P01_P01", 518.04, 427.687, 19.05], ["P02_P02", 518.04, 427.687, 19.05],
      ["P03_P03", 463.55, 460.278, 12.7], ["P04_P04", 463.55, 367.578, 12.7],
      ["P05_P05", 463.55, 178.797, 64.988], ["P06_P06", 368.3, 203.2, 12.7],
      ["P07_P07", 463.55, 138.088, 276.814], ["P08_P08", 463.55, 135.431, 53.368],
      ["P09_P09", 463.55, 69.448, 35.688], ["P10_P10", 463.55, 41.658, 91.727],
      ["P11_P11", 463.55, 30.346, 70.757], ["P12_P12", 368.3, 19.05, 19.05],
      ["P13_P13", 100.132, 60.203, 23.812], ["P14_P14", 100.132, 60.203, 23.813],
      ["P15_P15", 209.55, 19.05, 25.4], ["P16_P16", 209.55, 19.05, 25.4],
      ["P17_P17", 29.632, 25.316, 101.6], ["P18_P18", 25.704, 28.0, 101.6],
    ];
    const job = runLayout(makeJob(BARTOP), undefined, {}, {
      bed: { width_mm: 1222.4, depth_mm: 1222.4 },
    });
    expect(job.nesting.chosen).toBe("true_shape");
    expect(job.nesting.shelf.sheets).toBe(2);
    expect(job.nesting.nested.sheets).toBe(1);
    expect(job.nesting.motion).toBeNull();
    expect(typeof job.nesting.motion_unavailable).toBe("string");
    expect(job.sheets).toBeUndefined();
  }, 120_000);
});

// ---- E2E: four brep L-brackets, default vs explicit false ----
describe("nesting motion e2e (L-brackets -> plan -> toolpaths -> gcode -> sim)", () => {
  let root = "";
  let progDir = "";
  let step = "";
  beforeAll(async () => {
    mkdirSync(SCRATCH, { recursive: true });
    root = mkdtempSync(join(SCRATCH, "nesting-motion-e2e-"));
    progDir = mkdtempSync(join(REPO, ".nesting-motion-prog-"));
    const prog = join(progDir, "l.brep.ts");
    writeFileSync(
      prog,
      `import { box, cut, unwrap } from "brepjs";\n` +
        `export const partName = "L";\n` +
        `export default function build() {\n` +
        `  return unwrap(cut(box(100, 100, 12), box(60, 60, 16, { at: [70, 70, 6] })));\n` +
        `}\n`,
    );
    await runProgram(prog, { stepPath: join(root, "single.step") });
    const kernel = await createKernel();
    try {
      const bytes = readFileSync(join(root, "single.step"));
      const single = kernel.importStep(
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
      );
      const copies = [0, 150, 300, 450].map((dx) =>
        dx === 0 ? single : kernel.translate(single, dx, 0, 0),
      );
      step = join(root, "ls.step");
      writeFileSync(step, kernel.exportStep(kernel.raw.makeCompound(copies)));
    } finally {
      kernel[Symbol.dispose]();
    }
  }, 120_000);
  afterAll(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    if (progDir) rmSync(progDir, { recursive: true, force: true });
  });

  test(
    "default: record carries area + Plan A motion deltas matching the flown plans; false: shelf silent",
    async () => {
      const run = async (name: string, cfg: Obj) => {
        const cfgPath = join(root, `${name}-config.json`);
        writeFileSync(cfgPath, JSON.stringify(cfg));
        const home = join(root, "home");
        mkdirSync(home, { recursive: true });
        const out = join(root, name);
        const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
        await cmdPlan(ctx, { step, out, mode: "full" });
        await cmdToolpaths(ctx, { job_dir: out });
        const job = JSON.parse(readFileSync(join(out, "job.json"), "utf-8")) as Obj;
        const report = readFileSync(join(out, "report.md"), "utf-8");
        const planA = job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen);
        return { out, job, report, ctx, planATotal: planA.cutting_seconds + planA.change_seconds };
      };
      const dflt = await run("e2e-default", {});
      const off = await run("e2e-off", { true_shape_nesting: false });

      // Explicit false: shelf, no record/flag (NEc off leg).
      expect(off.job.nesting).toBeUndefined();
      expect(off.job.flags.some((f: string) => f.includes("NESTING"))).toBe(false);
      expect(off.job.suggested_material).toEqual({ x: 500, y: 150, thickness: 12 });

      // Default: nested chosen on the combined criterion,
      // record carries both deltas and they match the Plan A
      // totals the two jobs actually carry.
      const rec = dflt.job.nesting;
      expect(rec).toBeDefined();
      expect(rec.chosen).toBe("true_shape");
      expect(rec.defaulted).toBe(true);
      expect(rec.shelf.yield_pct).toBeCloseTo(48.77, 1);
      expect(rec.nested.yield_pct).toBeCloseTo(65.68, 1);
      expect(rec.motion).not.toBeNull();
      expect(rec.motion.shelf_plan_a_seconds).toBeCloseTo(off.planATotal, 0);
      expect(rec.motion.nested_plan_a_seconds).toBeCloseTo(dflt.planATotal, 0);
      expect(rec.motion.delta_seconds).toBeCloseTo(
        rec.motion.nested_plan_a_seconds - rec.motion.shelf_plan_a_seconds, 0,
      );
      expect(rec.motion.area_delta_pct).toBeLessThan(0);
      expect(rec.motion.combined_ratio).toBeLessThan(1);
      expect(rec.motion.criterion).toContain("area");
      expect(rec.motion.criterion).toContain("Plan A");
      const flag = dflt.job.flags.find((f: string) => f.includes("TRUE-SHAPE NESTING"));
      expect(flag).toContain("Plan A");
      expect(dflt.report).toContain("TRUE-SHAPE NESTING");
      expect(dflt.job.suggested_material).toEqual({ x: 380, y: 150, thickness: 12 });
      console.log(
        `nest motion e2e: area ${rec.motion.area_delta_pct}% Plan A ` +
          `${rec.motion.shelf_plan_a_seconds} -> ${rec.motion.nested_plan_a_seconds} ` +
          `(${rec.motion.delta_seconds}s, ${rec.motion.delta_pct}%) combined ` +
          `${rec.motion.combined_ratio}; flown totals off ${off.planATotal} dflt ${dflt.planATotal}`,
      );

      // Layout valid + toolpaths/gcode/sim clean, gouge 0.
      const placements = dflt.job.layout.map((pl: Obj) => ({
        name: pl.name, x: pl.x_mm - 15, y: pl.y_mm - 15,
        w: pl.w_mm, d: pl.d_mm, rotate_z: pl.rotate_z_deg,
        polygon: rec.polygons[pl.name],
      }));
      const dias = Object.fromEntries(
        dflt.job.layout.map((pl: Obj) => [pl.name, pl.profile_tool_dia_mm]),
      );
      expect(
        verifyNestedSpacing(
          placements, dias, dflt.job.spacing.gap_mm, dflt.job.spacing.web_min_mm,
          [rec.nested.required_mm[0], rec.nested.required_mm[1]],
        ),
      ).toEqual([]);
      expect(dflt.job.tool_plan.chosen).not.toBe("");
      expect(dflt.job.toolpaths.operations.length).toBeGreaterThan(0);
      await cmdGcode(dflt.ctx, { job_dir: dflt.out, post: "masso-mm" });
      const verify = gcodeEnvelope(dflt.out, "masso-mm", true) as Obj;
      expect(verify.ok).toBe(true);
      const sim = simVerifyEnvelope(dflt.out) as Obj;
      console.log(
        `nest motion e2e sim: ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
          `failed_probes ${sim.counts?.failed_probes}`,
      );
      expect(sim.ok).toBe(true);
      expect(sim.global.gouge_columns).toBe(0);
      expect(sim.counts.failed_probes).toBe(0);
      expect(existsSync(join(dflt.out, "job.json"))).toBe(true);
    },
    300_000,
  );
});
