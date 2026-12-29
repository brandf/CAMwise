// v428plungeroughing — plunge roughing for deep
// pockets (Round 59 refill).
//
// Verify-first on base v4 f25ea51f: grep
// plungeroughing / plunge_rough in lib = zero hits.
// A deep blind pocket censuses as a generic pocket
// cleared laterally (adaptive morph by default /
// raster rings) for the full depth — axial plunge
// roughing on a measured grid with a proven wall/
// floor allowance is unmeasured. Distinct from
// adaptive clearing (lateral area engagement),
// trochoidal slot (slot loops, aspect >= 3), ramp
// entry (measured entry angle, then lateral rings),
// helical bore (round bore helix) and flatland/
// spiral finishing (floor finish): none bulks a deep
// cavity axially. Gap: under opt-in
// plungeroughing.fly (default off byte-identical
// generic/adaptive pocket stands) a deep rectangular
// blind pocket is plunge-roughed on a measured grid
// (footprint/depth/pitch/overlap + wall/floor
// allowance measured from the solid + recorded
// config/crib endmill only, never invented, no
// silent substitution), then the existing finish
// sequence (wall-ring levels + floor raster) flies;
// walls/floor preserved sim gouge 0. Ambiguous /
// shallow / slot / tool-mismatch / allowance or
// overlap out of band / clamp / hostile refused by
// name binding + remedy, generic pocket stands;
// adaptive/trochoidal/ramp/flatland/spiral controls
// unchanged, never double-flown. Bottom deep pocket
// side-B ready-flip only, else named.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/plunge_roughing.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep, type PartManifest } from "./classify.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import {
  resolveConfig, validatePreferences,
} from "../model/config-validate.ts";
import { validateToolCrib } from "../model/tool_crib.ts";
import {
  cmdGcode, cmdGuides, cmdPlan, cmdSim, cmdToolpaths, type CmdCtx,
} from "../app/commands.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";
import type { ShapeHandle } from "../kernel/index.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const FIXTURE = join(REPO, "lib", "pipeline", "testdata", "guides-fixture");
type Obj = Record<string, any>;

let root = "";
let home = "";
const steps = new Map<string, string>();
let kernel: Kernel;
const teardown = createKernelTeardown();

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "plungeroughing-"));
  home = join(root, "home");
  mkdirSync(home, { recursive: true });
  for (const f of ["machine.json", "clamps.json"]) {
    copyFileSync(join(FIXTURE, f), join(home, f));
  }
  kernel = await createKernel();
  const raw: Obj = kernel.raw as Obj;
  const box = (
    x0: number, y0: number, z0: number,
    x1: number, y1: number, z1: number,
  ) => raw.makeBoxFromCorners({ x: x0, y: y0, z: z0 }, { x: x1, y: y1, z: z1 });
  const solid = (s: ShapeHandle) =>
    raw.getSubShapes(s, "solid")[0] as ShapeHandle;
  const cut = (a: ShapeHandle, b: ShapeHandle) => solid(raw.cut(a, b));
  // Thick stock 160x100x36; deep pocket 80x50 depth24.
  const plate = () => box(0, 0, 0, 160, 100, 36);
  const cylZ = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const cutAll = (cutters: ShapeHandle[], base?: ShapeHandle) => {
    let p = base ?? plate();
    for (const c of cutters) p = cut(p, c);
    return p;
  };
  const variants: Record<string, () => ShapeHandle> = {
    deep: () => cutAll([box(40, 25, 12, 120, 75, 37)]),
    shallow: () => cutAll([box(40, 25, 30, 120, 75, 37)]),
    slot: () => cutAll([box(20, 40, 12, 140, 60, 37)]),
    rounded: () => cutAll([
      box(65, 25, 12, 95, 75, 37),
      cylZ(65, 50, 12, 25, 25), cylZ(95, 50, 12, 25, 25),
    ]),
    drillPlate: () => cutAll([cylZ(80, 50, -1, 5, 38)]),
    through: () => cutAll([box(40, 25, -1, 120, 75, 37)]),
    plain: () => plate(),
    bottomDeep: () => cutAll([box(40, 25, -1, 120, 75, 24)]),
    // Bottom sheet part 120x90x36: bottom deep
    // pocket 70x45 depth24 + bottom step originating
    // the flip.
    bottomSheetPart: () => cutAll(
      [box(25, 22, -1, 95, 67, 24), box(100, 6, -1, 118, 24, 4)],
      box(0, 0, 0, 120, 90, 36),
    ),
    plainSmall: () => box(0, 0, 0, 40, 30, 36),
  };
  for (const [name, build] of Object.entries(variants)) {
    const step = join(root, `${name}.step`);
    writeFileSync(step, raw.exportStep(build()));
    steps.set(name, step);
  }
  const load = (p: string) => {
    const bytes = readFileSync(p);
    return kernel.importStep(
      bytes.buffer.slice(
        bytes.byteOffset, bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer,
    );
  };
  const compound = (name: string, parts: ShapeHandle[]) => {
    const step = join(root, `${name}.step`);
    writeFileSync(step, kernel.exportStep(kernel.raw.makeCompound(parts)));
    steps.set(name, step);
  };
  compound("sheetBottom", [
    load(steps.get("bottomSheetPart")!),
    kernel.translate(load(steps.get("plainSmall")!), 135, 8, 0),
  ]);
}, 1_800_000);

afterAll(() => {
  teardown.dispose(kernel);
  if (root) rmSync(root, { recursive: true, force: true });
});

let clsSeq = 0;
async function classify(
  name: string,
  configFile?: Obj,
  toolCrib?: Obj,
): Promise<{ man: PartManifest; parts: PartManifest[] }> {
  const dir = join(root, `cls-${name}-${clsSeq++}`);
  mkdirSync(dir, { recursive: true });
  const res = await teardown.track(
    classifyStep(
      kernel,
      steps.get(name)!,
      resolveConfig({
        configFile: configFile as never,
        toolCrib: toolCrib as never,
      }),
      jobDirFromPath(dir),
      { mode: "check" },
    ),
  );
  return { man: res.parts[0]!, parts: res.parts };
}

const plungeLayers = (man: PartManifest) =>
  man.layers.filter((l) => (l.est as Obj)?.plungeroughing) as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = { plungeroughing: { fly: true, dia_mm: 8 } };

describe("plunge-roughing detection (v428plungeroughing)", () => {
  test("config: plungeroughing.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(FLY, "test") as Obj;
    expect(ok.plungeroughing.fly).toBe(true);
    expect(() =>
      validatePreferences({ plungeroughing: { fly: "yes" } }, "test"),
    ).toThrow(/plungeroughing/);
    expect(() =>
      validatePreferences(
        { plungeroughing: { fly: true, dia_mm: -8 } }, "test"),
    ).toThrow(/plungeroughing/);
    expect(() =>
      validatePreferences(
        { plungeroughing: { fly: true, pitch_mm: 0 } }, "test"),
    ).toThrow(/plungeroughing/);
    expect(() =>
      validatePreferences(
        { plungeroughing: { fly: true, ball_dia_mm: 8 } }, "test"),
    ).toThrow(/plungeroughing/);
  });

  test("default off: generic pocket census, no plungeroughing named", async () => {
    const { man } = await classify("deep");
    expect(man.layers.some((l) => l.operation === "pocket")).toBe(true);
    expect(plungeLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("plungeroughing"))).toBe(false);
  }, 1_800_000);

  test("opt-in deep pocket: measured grid/pitch/overlap/allowance", async () => {
    const { man } = await classify("deep", FLY);
    const dd = plungeLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.operation).toBe("pocket");
    const rec = dd[0]!.est.plungeroughing;
    expect(rec.pockets_mm).toEqual([[40, 25, 120, 75]]);
    expect(rec.pocket_length_mm).toBeCloseTo(80, 3);
    expect(rec.pocket_width_mm).toBeCloseTo(50, 3);
    expect(rec.pocket_depth_mm).toBeCloseTo(24, 3);
    expect(rec.tool_dia_mm).toBeCloseTo(8, 3);
    // Default pitch 0.7*dia, allowances 0.8/0.8.
    expect(rec.pitch_mm).toBeCloseTo(5.6, 3);
    expect(rec.wall_allowance_mm).toBeCloseTo(0.8, 3);
    expect(rec.floor_allowance_mm).toBeCloseTo(0.8, 3);
    expect(rec.grid_inset_mm).toBeCloseTo(4.8, 3);
    expect(rec.grid_cols).toBe(14);
    expect(rec.grid_rows).toBe(9);
    expect(rec.plunge_count).toBe(126);
    expect(rec.pitch_length_mm).toBeCloseTo(70.4 / 13, 3);
    expect(rec.pitch_width_mm).toBeCloseTo(40.4 / 8, 3);
    expect(rec.pitch_length_mm).toBeLessThanOrEqual(rec.pitch_mm + 0.001);
    expect(rec.overlap_mm).toBeCloseTo(8 - 70.4 / 13, 3);
    expect(rec.overlap_ratio).toBeCloseTo((8 - 70.4 / 13) / 8, 3);
    expect(rec.plunge_depth_mm).toBeCloseTo(23.2, 3);
    expect(rec.depth_dia_ratio).toBeCloseTo(3, 3);
    expect(rec.finish_level_count).toBe(6);
    expect(rec.floor_raster_rows).toBe(12);
    const flag = flagWith(man, "plungeroughing_detected")!;
    expect(flag.toLowerCase()).toContain("plunge");
    expect(flag.toLowerCase()).toContain("allowance");
    expect(flagWith(man, "plungeroughing_not_flown")).toBeUndefined();
  }, 1_800_000);

  test("recorded pitch/allowances fly; crib endmill flies", async () => {
    const { man } = await classify("deep", {
      plungeroughing: {
        fly: true, dia_mm: 8, pitch_mm: 6.4,
        wall_allowance_mm: 1.2, floor_allowance_mm: 0.5,
      },
    });
    const rec = plungeLayers(man)[0]!.est.plungeroughing;
    expect(rec.pitch_mm).toBeCloseTo(6.4, 3);
    expect(rec.wall_allowance_mm).toBeCloseTo(1.2, 3);
    expect(rec.floor_allowance_mm).toBeCloseTo(0.5, 3);
    expect(rec.plunge_depth_mm).toBeCloseTo(23.5, 3);
    expect(rec.overlap_mm).toBeGreaterThan(0);

    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM8.00", kind: "endmill", dia_mm: 8, native_label: "8mm" },
        { id: "D8.00", kind: "drill", dia_mm: 8, native_label: "8mm" },
      ],
    });
    const r2 = await classify(
      "deep", { plungeroughing: { fly: true } }, crib as Obj);
    expect(plungeLayers(r2.man).length).toBe(1);
    expect(plungeLayers(r2.man)[0]!.est.plungeroughing.tool_dia_mm)
      .toBeCloseTo(8, 3);
    expect(flagWith(r2.man, "plungeroughing_detected")).toContain("crib");
  }, 1_800_000);

  test("mismatch/no-tool/pitch/allowance refused by name, generic stands", async () => {
    const cases: [Obj, Obj | undefined, RegExp][] = [
      [{ plungeroughing: { fly: true, dia_mm: 20 } },
        undefined, /tool|dia|territory|width/],
      [{ plungeroughing: { fly: true, dia_mm: 8, pitch_mm: 7.9 } },
        undefined, /pitch|overlap/],
      [{ plungeroughing: { fly: true, dia_mm: 8, pitch_mm: 2 } },
        undefined, /pitch|overlap/],
      [{ plungeroughing: { fly: true, dia_mm: 8, wall_allowance_mm: 3 } },
        undefined, /allowance/],
      [{ plungeroughing: { fly: true, dia_mm: 8, floor_allowance_mm: 0.1 } },
        undefined, /allowance/],
      [{ plungeroughing: { fly: true } },
        validateToolCrib({
          version: 1,
          tools: [
            { id: "D8.00", kind: "drill", dia_mm: 8, native_label: "8mm" },
          ],
        }) as Obj, /tool|crib|endmill/],
    ];
    for (const [cfg, crib2, re] of cases) {
      const r = await classify("deep", cfg, crib2);
      expect(plungeLayers(r.man)).toEqual([]);
      const flag = flagWith(r.man, "plungeroughing_not_flown")!;
      expect(flag).toBeDefined();
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|hand/);
      expect(r.man.layers.some((l) => l.operation === "pocket")).toBe(true);
    }
  }, 1_800_000);

  test("hostile classify: shallow/slot/rounded named, generic stands", async () => {
    const cases: [string, RegExp][] = [
      ["shallow", /shallow|depth|deep/],
      ["slot", /slot|aspect/],
      ["rounded", /ambiguous|rectangular|outline/],
    ];
    for (const [name, re] of cases) {
      const { man } = await classify(name, FLY);
      expect(plungeLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("plungeroughing_not_flown") ||
        f.includes("plungeroughing_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name}: no plungeroughing flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|move|hand/);
      expect(man.layers.some((l) => l.operation === "pocket")).toBe(true);
    }
  }, 1_800_000);

  test("rampentry both opt-ins: never both silently, rampentry stands", async () => {
    const { man } = await classify("deep", {
      ...FLY, rampentry: { fly: true, dia_mm: 8 },
    });
    expect(plungeLayers(man)).toEqual([]);
    expect(man.layers.some((l) => (l.est as Obj)?.rampentry)).toBe(true);
    const flag = flagWith(man, "plungeroughing_not_flown")!;
    expect(flag).toBeDefined();
    expect(flag.toLowerCase()).toContain("rampentry");
  }, 1_800_000);

  test("controls unchanged opt-in, exactly one plungeroughing (pocket)", async () => {
    for (const name of ["drillPlate", "through", "plain"]) {
      const { man } = await classify(name, FLY);
      expect(plungeLayers(man)).toEqual([]);
    }
    const { man } = await classify("deep", FLY);
    expect(plungeLayers(man).length).toBe(1);
    for (const l of man.layers) {
      if (l.operation !== "pocket") {
        expect((l.est as Obj)?.plungeroughing).toBeUndefined();
      }
    }
  }, 1_800_000);
});

describe("plunge-roughing e2e", () => {
  async function runJob(name: string, step: string, cfg: Obj, material?: string) {
    const cfgPath = join(root, `${name}-config.json`);
    writeFileSync(cfgPath, JSON.stringify(cfg));
    const out = join(root, name);
    const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
    await cmdPlan(ctx, {
      step, out, mode: "full", ...(material ? { material } : {}),
    });
    return { out, ctx };
  }
  const readJob = (dir: string) =>
    JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;
  const chosen = (job: Obj) =>
    job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen);
  const minZ = (o: Obj) =>
    Math.min(...(o.moves as Obj[]).map((m) => m.z));

  test("top: plunge grid first leaving allowance, finish after, gcode+sim clean; flag-off generic", async () => {
    const on = await runJob(
      "e2e-top", steps.get("deep")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planDd = chosen(job).layers.find(
      (l: Obj) => l.operation === "pocket");
    expect(planDd).toBeDefined();
    expect(planDd.note.toLowerCase()).toContain("plungeroughing");
    expect(planDd.clearing).toBeUndefined();
    for (const p of job.tool_plan.plans) {
      for (const l of p.layers) {
        if (l.operation === "pocket" &&
            job.layers.some((jl: Obj) => jl.layer === l.layer &&
              (jl.est as Obj)?.plungeroughing)) {
          const tool = p.tools.find((t: Obj) => t.id === l.tool_id);
          expect(tool.kind).toBe("endmill");
          expect(tool.dia_mm).toBeCloseTo(8, 3);
          expect(l.clearing).toBeUndefined();
        }
      }
    }
    const ops = (job.toolpaths.operations as Obj[])
      .filter((o) => o.operation === "pocket");
    expect(ops.length).toBeGreaterThan(2);
    // Plunge grid first: axial plunges only, bottom
    // at floor + floor allowance, centres inset
    // toolR + wall allowance from every wall.
    const plunge = ops[0]!;
    expect(plunge.notes.join(" ").toLowerCase()).toContain("plungeroughing");
    expect(plunge.notes.join(" ").toLowerCase()).toContain("plunge grid");
    const rec = job.layers.find(
      (l: Obj) => (l.est as Obj)?.plungeroughing).est.plungeroughing;
    const floorZ = minZ(ops[ops.length - 1]!);
    expect(minZ(plunge)).toBeCloseTo(floorZ + rec.floor_allowance_mm, 2);
    const plungeBottoms = (plunge.moves as Obj[])
      .filter((m) => Math.abs(m.z - minZ(plunge)) < 0.01);
    expect(plungeBottoms.length).toBe(rec.plunge_count);
    // Pocket rect in sheet frame from the record.
    const [rx0, ry0, rx1, ry1] = rec.pockets_mm[0];
    for (const m of plungeBottoms) {
      expect(m.x).toBeGreaterThanOrEqual(rx0 + rec.grid_inset_mm - 0.01);
      expect(m.x).toBeLessThanOrEqual(rx1 - rec.grid_inset_mm + 0.01);
      expect(m.y).toBeGreaterThanOrEqual(ry0 + rec.grid_inset_mm - 0.01);
      expect(m.y).toBeLessThanOrEqual(ry1 - rec.grid_inset_mm + 0.01);
    }
    // Finish after: wall-ring levels then floor
    // raster last at the floor.
    const finish = ops.slice(1);
    expect(finish[finish.length - 1]!.notes.join(" ").toLowerCase())
      .toContain("floor");
    expect(minZ(finish[finish.length - 1]!)).toBeCloseTo(floorZ, 2);
    for (const o of finish) {
      expect(o.notes.join(" ").toLowerCase()).toContain("plungeroughing");
    }

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `plungeroughing top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
      `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);

    const off = await runJob(
      "e2e-off", steps.get("deep")!,
      { toolplan: { tool_change_seconds: 120 } },
    );
    const offJob = readJob(off.out);
    expect(offJob.layers.some(
      (l: Obj) => (l.est as Obj)?.plungeroughing)).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("plungeroughing")))
      .toBe(false);
  }, 1_800_000);

  test("bottom sheet: side-B plunge grid then finish, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "260x160x36",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const ops = (job.toolpaths.operations as Obj[])
      .filter((o) => o.operation === "pocket" && o.side === "B" &&
        o.layer.includes("PLUNGEROUGHING"));
    expect(ops.length).toBeGreaterThan(2);
    expect(ops[0]!.notes.join(" ").toLowerCase()).toContain("plunge grid");
    const rec = job.layers
      .map((l: Obj) => (l.est as Obj)?.plungeroughing)
      .find(Boolean) ??
      (job.parts?.[0]?.bottom_features ?? [])
        .map((f: Obj) => f.plungeroughing).find(Boolean);
    expect(rec).toBeDefined();
    const plungeBottoms = (ops[0]!.moves as Obj[])
      .filter((m) => Math.abs(m.z - minZ(ops[0]!)) < 0.01);
    expect(plungeBottoms.length).toBe(rec.plunge_count);
    expect(minZ(ops[ops.length - 1]!))
      .toBeLessThan(minZ(ops[0]!) - 0.01);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `plungeroughing bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `side_b ${(sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict} ` +
      `extra ${sim.validation?.parts?.map((p: Obj) => p.extra_volume_mm3).join("/")} ` +
      `oopsie ${sim.validation?.parts?.map((p: Obj) => p.oopsie_volume_mm3).join("/")}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect((sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict).toBe("pass");
  }, 1_800_000);

  test("no flip: bottom deep pocket named side-B, never flown side A", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottomDeep")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("plungeroughing"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/side-b|flip/);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.side === "B")).toBe(false);
    expect(after.toolpaths.operations.some(
      (o: Obj) => (o.notes ?? []).join(" ").toLowerCase()
        .includes("plunge grid"))).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 1_800_000);

  test("hostile record + stripped plunge grid: generator/sim fail by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("deep")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const cutMoves = JSON.parse(pristine) as Obj;
    const pocketOps = cutMoves.toolpaths.operations.filter(
      (o: Obj) => o.operation === "pocket");
    pocketOps[0]!.moves = [];
    writeFileSync(jobPath, JSON.stringify(cutMoves));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(JSON.stringify(simCut)).toContain("plungeroughing");

    for (const patch of [
      { pocket_width_mm: 40 },
      { pocket_depth_mm: 12 },
      { tool_dia_mm: 12 },
      { pitch_mm: 7.9 },
      { wall_allowance_mm: 3 },
      { floor_allowance_mm: 0.1 },
      { plunge_count: 10 },
      { overlap_mm: 0 },
      { plunge_depth_mm: 10 },
      { grid_cols: 3 },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find(
          (l: Obj) => (l.est as Obj)?.plungeroughing).est.plungeroughing,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/plungeroughing/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("plungeroughing");
    }
    writeFileSync(jobPath, pristine);
  }, 1_800_000);

  test("clamp over pocket: generator refuses by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("deep")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const layer = job.layers.find(
      (l: Obj) => (l.est as Obj)?.plungeroughing);
    const rec = layer.est.plungeroughing;
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP",
        x_mm: (rec.pockets_mm[0][0] + rec.pockets_mm[0][2]) / 2,
        y_mm: (rec.pockets_mm[0][1] + rec.pockets_mm[0][3]) / 2,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(join(out, "job.json"), JSON.stringify(job));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/plungeroughing.*clamp|clamp.*plungeroughing/i);
  }, 1_800_000);
});
