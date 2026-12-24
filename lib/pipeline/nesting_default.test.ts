// v428nestdefault (NEc true-shape nesting default
// adjudication, Round 2 item 16) — M1 measurement +
// failing adjudication tests.
//
// NEb (v428trueshapenest) landed true_shape_nesting opt-in,
// default OFF, adjudicated against shelf (never silently
// worse: fewer sheets, or same sheets + strictly smaller
// required-extents area). This slice adjudicates the
// default on bench evidence (verify-first on base v4
// 9fa86908, TMPDIR=tmp-scratch, bench five jobs excl sim +
// bench/home copied read-only from the v4 tree,
// node_modules copied from the boundaryraster brepjs
// sibling, never bun install).
//
// Fresh plan from bench STEP + bench/home, config
// {true_shape_nesting:false} vs {true_shape_nesting:true}
// (absent == false on base; Plan A cutting/change s,
// suggested sheet, polygon yield from job.nesting):
//   container (2 parts) off=on layout/suggested 290x160x12
//     Plan A 273.2/300; nesting INFEASIBLE inside the shelf
//     envelope (two 100 mm rounds, P02 does not nest in
//     255.8x125.4 at the exact shelf separation) — shelf
//     stands, shelf yield 48.96%. No win, no loss.
//   real_container_auto (2) off=on 160x90x10, 167.1/1200;
//     nested req 122.41x58.7 vs shelf 122.4x58.7 (0.01 mm
//     wider) — does not beat shelf, shelf stands 46.25%.
//   machined (single part) off=on 368.3/300, no layout
//     nesting record either side.
//   kookabus (3) off=on 480x160x22, 11124.3/2400; nesting
//     INFEASIBLE inside shelf envelope 445.15x124.55 (P02
//     enclosure outline at exact shelf separation; the
//     rect-level packNested win 70.11 vs 64.44% bbox yield
//     rotating P03 90 does not survive the true outlines)
//     — shelf stands, yield 64.37%. No win, no loss.
//   eight_parts (8) shelf req 548.6x72.7 yield 40.43%
//     (bbox yield 44.48%), suggested 580x110x30, Plan A
//     3994/600; nested req 508.96x72.7 yield 43.57%
//     (bbox 47.94%), suggested 540x110x30 (-6.9% sheet
//     area), Plan A 4070.4/600 (+76.4 cutting, +1.9%:
//     P01 facing 519.7 -> 586.2 rotated 90 raster rows,
//     rest travel) — material win, bounded time cost.
// Rect-level bench yields (footprints+dias, packNested in
// the shelf envelope, pinned below): container 62.35=62.35,
// eight 47.94 vs 44.48, kookabus 70.11 vs 64.44, real
// 58.90=58.90 (bbox area / required area).
// Material-bounded: eight_parts --auto on 540x110x30,
// shelf splits 2 sheets (P07 alone on sheet 2) Plan A
// 4017.3/600; nesting fits 1 sheet (yield 44.55 vs shelf
// 41.44%) Plan A 4045.6/600.
// Grain composition: eight_parts grain-x on every part,
// nesting on: chosen true_shape, every rotation 0 (never
// cross-grain), req 515.449x72.7 yield 43.03 vs shelf
// 40.43, suggested 550x110 vs 580x110, Plan A 4005.6 vs
// 3994 (+11.6, no facing rotation). Grain-x L-brackets
// x4 default: nested chosen, rotations 0/180/0/180.
// L-brackets x4 (NEb
// e2e): nested 65.68 vs shelf 48.77%, suggested 380x150
// vs 500x150. Rounds x6 bounded: BLF loses (req area
// ratio 1.274, NEb pin) — adjudication keeps shelf.
//
// Adjudication (brief: default ON only if it wins/matches
// everywhere it fires, single-part/no-win byte-identical,
// explicit false byte-identical shelf; never force):
// evidence says YES for adjudicated-by-default. Where
// nesting fires it wins yield/sheet (eight, grain-x
// eight, L-brackets, material-bounded sheet count);
// where it cannot beat shelf (container, real, kookabus,
// rounds) the shelf layout already stands — the only
// default-mode change needed is suppressing the
// shelf-stands record/flag so no-win jobs stay
// byte-identical to explicit false. The eight_parts time
// cost (+1.9% Plan A cutting for -6.9% sheet area) is
// bounded and named in the record/flag, adaptive-default
// precedent (+0.35..3.17% flipped). Decision: absent key
// = adjudicate by default (record+flag only when nested
// chosen, marked defaulted); explicit true = NEb opt-in
// record always (incl. shelf-stands); explicit false =
// shelf, silent, byte-identical. Preferences false is an
// explicit off (file wins over preferences either way).
// Single-part and scene layouts never nest by default.
//
// M1 pins the measurement (green on base) + the
// adjudication semantics (RED on base: absent key is
// shelf-silent, explicit false resolves to no key). M2
// implements the tri-state + default adjudication,
// re-measures moved pins (stages/validation eight_parts),
// and proves validation-4 + stages + gcode gate.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/nesting_default.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { ResolvedConfig } from "../model/config.ts";
import type { Job, PartInfo } from "../model/job.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import { resolveConfig } from "../model/config-validate.ts";
import {
  packShelf, packNested, requiredUsableExtents,
  verifyNestedSpacing, type NestRect,
} from "./layout.ts";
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

describe("nesting default bench measurement (rect level, base)", () => {
  // [job, footprints, dia, shelf yield%, nested yield%]
  // bbox area / required-extents area, packNested bounded
  // by the shelf required envelope (the layout() bound for
  // an unbounded job).
  const BENCH: [string, [number, number][], number, number, number][] = [
    ["container", [[100, 100], [100, 100]], 12.7, 62.35, 62.35],
    ["eight_parts",
      [[50, 40], [40, 40], [70, 50], [80, 20], [40, 40], [60, 60], [12, 20], [60, 60]],
      6.35, 44.48, 47.94],
    ["kookabus", [[139, 105.5], [139, 105.5], [100, 64]], 9.525, 64.44, 70.11],
    ["real_container_auto", [[46, 46], [46, 46]], 6.35, 58.90, 58.90],
  ];
  for (const [name, parts, dia, shelfYield, nestedYield] of BENCH) {
    test(`${name}: shelf ${shelfYield}% vs nested ${nestedYield}% bbox yield`, () => {
      const rects: NestRect[] = parts.map(([w, d], i) => ({
        name: `P0${i + 1}`, w, d, tool_dia: dia,
      }));
      const dias = Object.fromEntries(rects.map((r) => [r.name, dia]));
      const shelf = packShelf(rects, 10, null, null, 5);
      const [sw, sd] = requiredUsableExtents(shelf, dias, 5);
      const nested = packNested(rects, 10, sw, sd, 5);
      const [nw, nd] = requiredUsableExtents(nested, dias, 5);
      const bboxArea = parts.reduce((s, [w, d]) => s + w * d, 0);
      expect((100 * bboxArea) / (sw * sd)).toBeCloseTo(shelfYield, 1);
      expect((100 * bboxArea) / (nw * nd)).toBeCloseTo(nestedYield, 1);
      // Adjudication criterion: nested is chosen only on a
      // strict required-area win; a match (container/real
      // nested req 0.01 mm wider — the sampled-arc guard)
      // leaves shelf standing, never a worse layout.
      expect(nw * nd).toBeLessThanOrEqual(sw * sd + 2);
    });
  }
});

describe("nesting default config (tri-state)", () => {
  test("absent: no resolved key (default adjudication); explicit false/true resolve", () => {
    expect(resolveConfig({}).true_shape_nesting).toBeUndefined();
    expect(
      resolveConfig({ configFile: { true_shape_nesting: false } as never })
        .true_shape_nesting,
    ).toBe(false);
    expect(
      resolveConfig({ configFile: { true_shape_nesting: true } as never })
        .true_shape_nesting,
    ).toBe(true);
    // Preferences carry the same tri-state; config file wins.
    expect(
      resolveConfig({ preferences: { true_shape_nesting: false } as never })
        .true_shape_nesting,
    ).toBe(false);
    expect(
      resolveConfig({ preferences: { true_shape_nesting: true } as never })
        .true_shape_nesting,
    ).toBe(true);
    expect(
      resolveConfig({
        preferences: { true_shape_nesting: true } as never,
        configFile: { true_shape_nesting: false } as never,
      }).true_shape_nesting,
    ).toBe(false);
    expect(
      resolveConfig({
        preferences: { true_shape_nesting: false } as never,
        configFile: { true_shape_nesting: true } as never,
      }).true_shape_nesting,
    ).toBe(true);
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
    job_version: 2, job_id: "nesting-default-test", cli_version: "test",
    created_at: "2026-12-24T00:00:00Z", source_step: "nest.step",
    source_step_sha256: "", units: "mm", clamp_margin_mm: 15,
    config_snapshot: null, z_zero: "top", z_zero_source: "default",
    material: null, parts: partInfos, layers: [], layout: [],
    spacing: null, suggested_material: null, usable_area_mm: null,
    registration_pins: null, tool_plan: { plans: [], error: null, chosen: "" },
    flags: [], outputs: [],
  } as unknown as Job;
}

describe("layout() nesting default adjudication", () => {
  let root = "";
  beforeAll(() => {
    mkdirSync(SCRATCH, { recursive: true });
    root = mkdtempSync(join(SCRATCH, "nesting-default-layout-"));
  });
  afterAll(() => {
    if (root) rmSync(root, { recursive: true, force: true });
  });
  let seq = 0;
  const runLayout = (
    job: Job,
    nesting: boolean | undefined,
    extra: Obj = {},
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
      machine: null,
    } as unknown as StageContext;
    return layout(ctx, job, {});
  };
  // Tall part + three short: shelf single row wastes the
  // depth beside the shorts; nesting folds (NEb unit leg).
  const PARTS: [string, number, number, number][] = [
    ["A", 80, 80, 12], ["B", 80, 20, 12],
    ["C", 80, 20, 12], ["D", 80, 20, 12],
  ];

  test("default (absent key): nested chosen where it wins, record marked defaulted", () => {
    const off = runLayout(makeJob(PARTS), false);
    const dflt = runLayout(makeJob(PARTS), undefined);
    const rec = (dflt as Obj).nesting;
    expect(rec).toBeDefined();
    expect(rec.chosen).toBe("true_shape");
    expect(rec.defaulted).toBe(true);
    expect(rec.nested.yield_pct).toBeGreaterThan(rec.shelf.yield_pct);
    expect(rec.nested.sheets).toBeLessThanOrEqual(rec.shelf.sheets);
    const flag = dflt.flags.find((f) => f.includes("TRUE-SHAPE NESTING"));
    expect(flag).toBeDefined();
    expect(flag).toContain("default");
    expect(flag).toContain("true_shape_nesting");
    expect(
      dflt.suggested_material!.x * dflt.suggested_material!.y,
    ).toBeLessThanOrEqual(
      off.suggested_material!.x * off.suggested_material!.y,
    );
    // Explicit true chooses the same nested layout (NEb),
    // without the defaulted mark.
    const on = runLayout(makeJob(PARTS), true);
    expect((on as Obj).nesting.chosen).toBe("true_shape");
    expect((on as Obj).nesting.defaulted).toBeUndefined();
    expect(JSON.stringify(on.layout)).toBe(JSON.stringify(dflt.layout));
  });

  test("default no-win: byte-identical to explicit false (no record, no flag)", () => {
    // Two squares: nesting cannot beat the shelf row.
    const squares: [string, number, number, number][] = [
      ["A", 60, 60, 12], ["B", 60, 60, 12],
    ];
    const off = runLayout(makeJob(squares), false) as Obj;
    const dflt = runLayout(makeJob(squares), undefined) as Obj;
    expect(dflt.nesting).toBeUndefined();
    expect(dflt.flags.some((f: string) => f.includes("NESTING"))).toBe(false);
    expect(JSON.stringify(dflt.layout)).toBe(JSON.stringify(off.layout));
    expect(JSON.stringify(dflt.flags)).toBe(JSON.stringify(off.flags));
    expect(dflt.suggested_material).toEqual(off.suggested_material);
    // Explicit true still records the shelf-stands
    // adjudication (NEb opt-in semantics unchanged).
    const on = runLayout(makeJob(squares), true) as Obj;
    expect(on.nesting).toBeDefined();
    expect(on.nesting.chosen).toBe("shelf");
    expect(JSON.stringify(on.layout)).toBe(JSON.stringify(off.layout));
  });

  test("default single-part: byte-identical to explicit false", () => {
    const off = runLayout(makeJob([["A", 80, 50, 12]]), false) as Obj;
    const dflt = runLayout(makeJob([["A", 80, 50, 12]]), undefined) as Obj;
    expect(dflt.nesting).toBeUndefined();
    expect(JSON.stringify(dflt.layout)).toBe(JSON.stringify(off.layout));
    expect(JSON.stringify(dflt.flags)).toBe(JSON.stringify(off.flags));
    expect(dflt.suggested_material).toEqual(off.suggested_material);
  });

  test("default grain-constrained: nested chosen, rotations 0/180 only", () => {
    const dflt = runLayout(makeJob(PARTS), undefined, {
      grain_direction: "x",
      part_grain: { "*": "x" },
    }) as Obj;
    const rec = dflt.nesting;
    expect(rec).toBeDefined();
    expect(rec.chosen).toBe("true_shape");
    for (const pl of dflt.layout) {
      expect([0, 180]).toContain(pl.rotate_z_deg);
      expect(pl.grain).toBe("x");
    }
    expect(dflt.grain_constraint).toBeDefined();
  });
});

// ---- E2E: four brep L-brackets, default vs explicit false ----
describe("nesting default e2e (L-brackets -> plan -> toolpaths -> gcode -> sim)", () => {
  let root = "";
  let progDir = "";
  let step = "";
  beforeAll(async () => {
    mkdirSync(SCRATCH, { recursive: true });
    root = mkdtempSync(join(SCRATCH, "nesting-default-e2e-"));
    progDir = mkdtempSync(join(REPO, ".nesting-default-prog-"));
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
    "default: nested layout, yield before/after, toolpaths+gcode+sim clean; explicit false: shelf byte-shape",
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
        return { out, job, report, ctx };
      };
      const dflt = await run("e2e-default", {});
      const off = await run("e2e-off", { true_shape_nesting: false });

      // Explicit false: shelf, no record/flag (NEb off leg).
      expect(off.job.nesting).toBeUndefined();
      expect(off.job.flags.some((f: string) => f.includes("NESTING"))).toBe(false);
      expect(off.job.parts.length).toBe(4);
      expect(off.job.suggested_material).toEqual({ x: 500, y: 150, thickness: 12 });

      // Default: nesting adjudicated and chosen, yields +
      // sheets reported, marked as the default.
      const rec = dflt.job.nesting;
      expect(rec).toBeDefined();
      expect(rec.chosen).toBe("true_shape");
      expect(rec.defaulted).toBe(true);
      expect(rec.shelf.yield_pct).toBeCloseTo(48.77, 1);
      expect(rec.nested.yield_pct).toBeCloseTo(65.68, 1);
      expect(rec.nested.sheets).toBeLessThanOrEqual(rec.shelf.sheets);
      expect(
        dflt.job.flags.some(
          (f: string) => f.includes("TRUE-SHAPE NESTING") && f.includes("default"),
        ),
      ).toBe(true);
      expect(dflt.report).toContain("TRUE-SHAPE NESTING");
      expect(dflt.job.suggested_material).toEqual({ x: 380, y: 150, thickness: 12 });
      console.log(
        `nest default e2e: shelf yield ${rec.shelf.yield_pct}% -> nested ` +
          `${rec.nested.yield_pct}%, suggested ${dflt.job.suggested_material.x}x` +
          `${dflt.job.suggested_material.y} vs off ${off.job.suggested_material.x}x` +
          `${off.job.suggested_material.y}, motion ${dflt.job.toolpaths.motion_time_s} ` +
          `vs off ${off.job.toolpaths.motion_time_s}`,
      );

      // Layout valid: polygon separation + kerf insets.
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

      // Toolpaths + gcode verify + sim clean, gouge 0.
      expect(dflt.job.tool_plan.chosen).not.toBe("");
      expect(dflt.job.toolpaths.operations.length).toBeGreaterThan(0);
      await cmdGcode(dflt.ctx, { job_dir: dflt.out, post: "masso-mm" });
      const verify = gcodeEnvelope(dflt.out, "masso-mm", true) as Obj;
      expect(verify.ok).toBe(true);
      const sim = simVerifyEnvelope(dflt.out) as Obj;
      console.log(
        `nest default e2e sim: ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
          `failed_probes ${sim.counts?.failed_probes}`,
      );
      expect(sim.ok).toBe(true);
      expect(sim.global.gouge_columns).toBe(0);
      expect(sim.counts.failed_probes).toBe(0);
      expect(existsSync(join(dflt.out, "job.json"))).toBe(true);
    },
    300_000,
  );

  test(
    "default grain-constrained L-brackets: never cross-grain",
    async () => {
      const cfgPath = join(root, "e2e-grain-config.json");
      writeFileSync(cfgPath, JSON.stringify({
        grain_direction: "x",
        part_grain: { "*": "x" },
      }));
      const home = join(root, "home");
      mkdirSync(home, { recursive: true });
      const out = join(root, "e2e-grain");
      const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
      await cmdPlan(ctx, { step, out, mode: "full" });
      const job = JSON.parse(readFileSync(join(out, "job.json"), "utf-8")) as Obj;
      for (const pl of job.layout) {
        expect([0, 180]).toContain(pl.rotate_z_deg);
      }
      console.log(
        `nest default grain e2e: rotations ` +
          `${job.layout.map((p: Obj) => p.rotate_z_deg).join(",")} ` +
          `nesting ${job.nesting?.chosen ?? "none (shelf stands, suppressed)"}`,
      );
    },
    300_000,
  );
});
