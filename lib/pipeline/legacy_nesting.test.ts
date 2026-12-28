// v428legacynesting (Round 4) — legacy multipart path
// nesting flag: M1 measurement + failing leg.
//
// Verify-first on base v4 39ebdd36 (TMPDIR=tmp-scratch,
// node_modules copied from the boundaryraster sibling,
// never bun install): the modern stages path adjudicates
// true-shape nesting (NEb packNested + NEc default-on +
// NEd motion criterion in stages.layout), but the legacy
// standalone assembly runMultiPart (multipart.ts, exported
// via pipeline/index and the stages.test agreement
// reference) never reads config.true_shape_nesting — its
// pack phase is packShelf only, MultiPartManifest carries
// no nesting field, and buildReport's nesting line is
// never fed by this caller. Measured on the NEc L-bracket
// job (4x 100x100x12 L, resolveConfig defaults):
//   legacy default / true / false: IDENTICAL shelf layout
//     (21.35,21.35) (139.05,21.35) (256.75,21.35)
//     (374.45,21.35) rot 0, suggested 500x150x12, Plan A
//     cutting 256.0, no nesting record, no nesting flag —
//     the flag is silently ignored, explicit true included.
//   modern same job (nesting_default pins): nested chosen
//     by default, yield 48.77 -> 65.68%, suggested
//     380x150x12, record + flag carried.
// Production cmdPlan routes multi-part jobs through the
// stages, so the legacy path is reachable as the exported
// library assembly + parity reference, not the CLI route;
// the two paths are contracted to agree on every fixture
// (stages.test header), so the fix wires the SAME
// adjudication into runMultiPart rather than refusing the
// flag: default-on (record+flag only when nested chosen,
// marked defaulted), explicit true record always,
// explicit false shelf byte-identical, grain 0/180 only,
// motion priced counterfactually (forced shelf / forced
// nested legacy runs into scratch — the Plan A totals the
// flown legacy job carries), infeasible named in the
// record reason, malformed flag / scene opt-in / grain
// conflict / oversize refused by name.
//
// M1: this file, RED on base (no record anywhere, scene
// opt-in silent, malformed flag accepted). M2 wires
// multipart.ts and re-measures the pins.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/legacy_nesting.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { resolveConfig } from "../model/config-validate.ts";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts"; // v428fullpassh2pins census wiring
import { runProgram } from "../design/run_program.ts";
import { runMultiPart } from "./multipart.ts";
import { verifyNestedSpacing } from "./layout.ts";
import { cmdPlan, cmdToolpaths, cmdGcode, type CmdCtx } from "../app/commands.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";
import { gcodeEnvelope } from "../execution/gcode.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
type Obj = Record<string, any>;

let root = "";
let progDir = "";
let kernel: Kernel;
const teardown = createKernelTeardown();
let lStep = "";
let squareStep = "";

async function compoundStep(
  name: string,
  progBody: string,
  offsets: number[],
): Promise<string> {
  const prog = join(progDir, `${name}.brep.ts`);
  writeFileSync(prog, progBody);
  const singlePath = join(root, `${name}-single.step`);
  await runProgram(prog, { stepPath: singlePath });
  const bytes = readFileSync(singlePath);
  const single = kernel.importStep(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
  );
  const copies = offsets.map((dx) =>
    dx === 0 ? single : kernel.translate(single, dx, 0, 0),
  );
  const step = join(root, `${name}.step`);
  writeFileSync(step, kernel.exportStep(kernel.raw.makeCompound(copies)));
  return step;
}

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "legacy-nesting-"));
  progDir = mkdtempSync(join(REPO, ".legacy-nesting-prog-"));
  kernel = await createKernel();
  lStep = await compoundStep(
    "ls",
    `import { box, cut, unwrap } from "brepjs";\n` +
      `export const partName = "L";\n` +
      `export default function build() {\n` +
      `  return unwrap(cut(box(100, 100, 12), box(60, 60, 16, { at: [70, 70, 6] })));\n}\n`,
    [0, 150, 300, 450],
  );
  squareStep = await compoundStep(
    "squares",
    `import { box } from "brepjs";\n` +
      `export const partName = "SQ";\n` +
      `export default function build() { return box(60, 60, 12); }\n`,
    [0, 100],
  );
}, 120_000);

afterAll(() => {
  teardown.dispose(kernel);
  if (root) rmSync(root, { recursive: true, force: true });
  if (progDir) rmSync(progDir, { recursive: true, force: true });
});

let seq = 0;
async function legacy(
  step: string,
  cfg: Obj,
  extra: Obj = {},
): Promise<{ out: string; manifest: Obj; report: string }> {
  const out = join(root, `legacy-${seq++}`);
  const config = resolveConfig({ configFile: cfg as never });
  const res = await teardown.track(
    runMultiPart(kernel, step, {
      config, outDir: out, ...extra,
    } as never),
  );
  return {
    out,
    manifest: res.manifest as unknown as Obj,
    report: readFileSync(join(out, "report.md"), "utf-8"),
  };
}

describe("legacy multipart nesting adjudication", () => {
  test(
    "default: nested chosen + record/flag/yield; true: same layout, no defaulted mark; false: shelf byte-shape, silent",
    async () => {
      const dflt = await legacy(lStep, {});
      const on = await legacy(lStep, { true_shape_nesting: true });
      const off = await legacy(lStep, { true_shape_nesting: false });

      // Explicit false: the measured base shelf layout,
      // no record, no flag (byte-identical shelf).
      expect(off.manifest.nesting).toBeUndefined();
      expect(off.manifest.flags.some((f: string) => f.includes("NESTING"))).toBe(false);
      expect(off.report).not.toContain("TRUE-SHAPE NESTING");
      expect(off.manifest.suggested_material).toEqual({ x: 500, y: 150, thickness: 12 });
      expect(
        off.manifest.layout.map((p: Obj) => [p.x_mm, p.y_mm, p.rotate_z_deg]),
      ).toEqual([
        [21.35, 21.35, 0], [139.05, 21.35, 0],
        [256.75, 21.35, 0], [374.45, 21.35, 0],
      ]);

      // Default: adjudicated, nested wins (modern pins).
      const rec = dflt.manifest.nesting;
      expect(rec).toBeDefined();
      expect(rec.chosen).toBe("true_shape");
      expect(rec.defaulted).toBe(true);
      expect(rec.shelf.yield_pct).toBeCloseTo(48.77, 1);
      expect(rec.nested.yield_pct).toBeCloseTo(65.68, 1);
      expect(rec.nested.sheets).toBeLessThanOrEqual(rec.shelf.sheets);
      expect(rec.motion).not.toBeNull();
      expect(rec.reason).toContain("nesting wins");
      expect(
        dflt.manifest.flags.some(
          (f: string) => f.includes("TRUE-SHAPE NESTING") && f.includes("default"),
        ),
      ).toBe(true);
      expect(dflt.report).toContain("TRUE-SHAPE NESTING");
      expect(dflt.manifest.suggested_material).toEqual({ x: 380, y: 150, thickness: 12 });
      // Record persisted in manifest.json, not just returned.
      const onDisk = JSON.parse(
        readFileSync(join(dflt.out, "manifest.json"), "utf-8"),
      ) as Obj;
      expect(onDisk.nesting.chosen).toBe("true_shape");

      // Placed polygons verify against the spacing rule.
      const placements = dflt.manifest.layout.map((pl: Obj) => ({
        name: pl.name, x: pl.x_mm - 15, y: pl.y_mm - 15,
        w: pl.w_mm, d: pl.d_mm, rotate_z: pl.rotate_z_deg,
        polygon: rec.polygons[pl.name],
      }));
      const dias = Object.fromEntries(
        dflt.manifest.layout.map((pl: Obj) => [pl.name, pl.profile_tool_dia_mm]),
      );
      expect(
        verifyNestedSpacing(
          placements, dias, dflt.manifest.spacing.gap_mm,
          dflt.manifest.spacing.web_min_mm,
          [rec.nested.required_mm[0], rec.nested.required_mm[1]],
        ),
      ).toEqual([]);
      console.log(
        `legacy nest: yield ${rec.shelf.yield_pct}% -> ${rec.nested.yield_pct}%, ` +
          `suggested ${dflt.manifest.suggested_material.x}x${dflt.manifest.suggested_material.y} ` +
          `vs shelf ${off.manifest.suggested_material.x}x${off.manifest.suggested_material.y}, ` +
          `Plan A shelf ${rec.motion.shelf_plan_a_seconds}s nested ` +
          `${rec.motion.nested_plan_a_seconds}s combined ${rec.motion.combined_ratio}, ` +
          `rotations ${dflt.manifest.layout.map((p: Obj) => p.rotate_z_deg).join(",")}`,
      );

      // Explicit true: same nested layout, record without
      // the defaulted mark.
      expect(on.manifest.nesting.chosen).toBe("true_shape");
      expect(on.manifest.nesting.defaulted).toBeUndefined();
      expect(JSON.stringify(on.manifest.layout)).toBe(
        JSON.stringify(dflt.manifest.layout),
      );
    },
    300_000,
  );

  test(
    "default no-win byte-identical to explicit false; explicit true records shelf-stands",
    async () => {
      const dflt = await legacy(squareStep, {});
      const off = await legacy(squareStep, { true_shape_nesting: false });
      expect(dflt.manifest.nesting).toBeUndefined();
      expect(JSON.stringify(dflt.manifest)).toBe(JSON.stringify(off.manifest));
      expect(dflt.report).toBe(off.report);

      const on = await legacy(squareStep, { true_shape_nesting: true });
      expect(on.manifest.nesting).toBeDefined();
      expect(on.manifest.nesting.chosen).toBe("shelf");
      expect(on.manifest.nesting.reason).toContain("shelf stands");
      expect(JSON.stringify(on.manifest.layout)).toBe(
        JSON.stringify(off.manifest.layout),
      );
    },
    300_000,
  );

  test(
    "grain-constrained default: rotations 0/180 only, grain record held",
    async () => {
      const dflt = await legacy(lStep, {
        grain_direction: "x",
        part_grain: { "*": "x" },
      });
      expect(dflt.manifest.grain_constraint).toBeDefined();
      for (const pl of dflt.manifest.layout) {
        expect([0, 180]).toContain(pl.rotate_z_deg);
        expect(pl.grain).toBe("x");
      }
      console.log(
        `legacy nest grain: rotations ` +
          `${dflt.manifest.layout.map((p: Obj) => p.rotate_z_deg).join(",")} ` +
          `nesting ${dflt.manifest.nesting?.chosen ?? "none (shelf stands, suppressed)"}`,
      );
    },
    300_000,
  );

  test("hostile: malformed flag refused by name", async () => {
    const config = resolveConfig({});
    (config as Obj).true_shape_nesting = "yes";
    await expect(
      teardown.track(
        runMultiPart(kernel, lStep, {
          config, outDir: join(root, `legacy-${seq++}`),
        }),
      ),
    ).rejects.toThrow(/true_shape_nesting_invalid/);
  }, 120_000);

  test("hostile: scene opt-in refused by name, never silently shelf/scene-packed", async () => {
    await expect(
      legacy(lStep, { true_shape_nesting: true }, {
        partsCfg: { layout: "scene" },
      }),
    ).rejects.toThrow(/true_shape_nesting_scene_unsupported/);
  }, 120_000);

  test("hostile: grain conflict in scene refused by name", async () => {
    await expect(
      legacy(lStep, { grain_direction: "x", part_grain: { "*": "x" } }, {
        partsCfg: {
          layout: "scene",
          parts: [{ rotate_z_deg: 45 }, {}, {}, {}],
        },
      }),
    ).rejects.toThrow(/grain_constraint_conflict/);
  }, 120_000);

  test("hostile: oversize part refused by name, no manifest", async () => {
    const out = join(root, `legacy-${seq++}`);
    const config = resolveConfig({
      configFile: { true_shape_nesting: true } as never,
    });
    await expect(
      teardown.track(
        runMultiPart(kernel, lStep, {
          config, outDir: out, material: "120x120x12",
        }),
      ),
    ).rejects.toThrow(/fit|usable/);
    expect(existsSync(join(out, "manifest.json"))).toBe(false);
  }, 120_000);
});

describe("legacy nesting e2e agreement (plan -> toolpaths -> gcode -> sim)", () => {
  test(
    "legacy nested layout == modern flown layout; toolpaths+gcode verify+sim clean, gouge 0",
    async () => {
      const leg = await legacy(lStep, {});
      expect(leg.manifest.nesting.chosen).toBe("true_shape");

      const home = join(root, "home");
      mkdirSync(home, { recursive: true });
      const cfgPath = join(root, "e2e-config.json");
      writeFileSync(cfgPath, JSON.stringify({}));
      const out = join(root, "e2e-modern");
      const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
      await cmdPlan(ctx, { step: lStep, out, mode: "full" });
      await cmdToolpaths(ctx, { job_dir: out });
      const job = JSON.parse(readFileSync(join(out, "job.json"), "utf-8")) as Obj;
      expect(job.nesting.chosen).toBe("true_shape");
      // The two paths agree on the nested layout.
      expect(
        leg.manifest.layout.map((p: Obj) => [p.x_mm, p.y_mm, p.rotate_z_deg]),
      ).toEqual(
        job.layout.map((p: Obj) => [p.x_mm, p.y_mm, p.rotate_z_deg]),
      );
      expect(leg.manifest.suggested_material).toEqual(job.suggested_material);
      expect(job.toolpaths.operations.length).toBeGreaterThan(0);
      await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
      const verify = gcodeEnvelope(out, "masso-mm", true) as Obj;
      expect(verify.ok).toBe(true);
      const sim = simVerifyEnvelope(out) as Obj;
      console.log(
        `legacy nest e2e sim: ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
          `failed_probes ${sim.counts?.failed_probes} motion ${job.toolpaths.motion_time_s}`,
      );
      expect(sim.ok).toBe(true);
      expect(sim.global.gouge_columns).toBe(0);
      expect(sim.counts.failed_probes).toBe(0);
    },
    300_000,
  );
});
