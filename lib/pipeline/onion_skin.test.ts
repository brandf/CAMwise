// v428onionskin — onion-skin profile holding
// (Round 58 refill).
//
// Verify-first on base v4 46692540: grep onionskin /
// onion-skin in lib = zero hits. A through-profile
// part on sheet stock is held by tabs only (toolplan
// tabs default count 4 / length 5 / thickness 3, the
// generator rides tab height over each span on the
// bottom traversal) — tab witness marks on the edge,
// skin holding unmeasured. Distinct from tabs
// (retention bridges), commonline (shared edge flown
// once, tab bridges on it) and leadinout (tangent
// entry arcs, tabs still flown): none leaves a
// measured thin skin on the profile pass and severs
// it last. Gap: under opt-in onionskin.fly (default
// off byte-identical, tabs stand) the profile pass
// stops at a measured skin above the stock bottom
// (perimeter/stock thickness/skin/sever measured
// from the solid + recorded config/crib endmill
// only, never invented, no silent substitution),
// tabs are replaced (never both silently), and a
// final sever pass at full depth flies last, part
// wall preserved sim gouge 0. Ambiguous /
// tool-mismatch / clamp / hostile refused by name
// binding + remedy; tabbed profile, common-line,
// lead-in/out, ramp-entry controls unchanged, never
// double-flown. Bottom: the profile defers to side
// B last in a ready flip and skin+sever fly there;
// no flip, it flies side A named.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/onion_skin.test.ts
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
  root = mkdtempSync(join(SCRATCH, "onionskin-"));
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
  const plate = () => box(0, 0, 0, 160, 100, 18);
  const cylZ = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const variants: Record<string, () => ShapeHandle> = {
    plate: () => plate(),
    disc: () => cylZ(60, 60, 0, 50, 18),
    small: () => box(0, 0, 0, 20, 14, 18),
    thin: () => box(0, 0, 0, 160, 100, 2),
    pocketPlate: () => cut(plate(), box(55, 30, 10, 105, 70, 19)),
    drillPlate: () => cut(plate(), cylZ(80, 50, -1, 5, 20)),
    throughSlot: () => cut(plate(), box(40, 43, -1, 120, 57, 19)),
    bottomPocket: () => cut(plate(), box(55, 30, -1, 105, 70, 8)),
    bottomSheetPart: () => cut(
      cut(box(0, 0, 0, 100, 75, 18), box(20, 30, -1, 70, 55, 8)),
      box(75, 6, -1, 95, 26, 4),
    ),
    plainSmall: () => box(0, 0, 0, 40, 30, 18),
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
    kernel.translate(load(steps.get("plainSmall")!), 115, 8, 0),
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

const skinLayers = (man: PartManifest) =>
  man.layers.filter((l) => (l.est as Obj)?.onionskin) as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = { onionskin: { fly: true, dia_mm: 6 } };

describe("onion-skin detection (v428onionskin)", () => {
  test("config: onionskin.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(FLY, "test") as Obj;
    expect(ok.onionskin.fly).toBe(true);
    expect(() =>
      validatePreferences({ onionskin: { fly: "yes" } }, "test"),
    ).toThrow(/onionskin/);
    expect(() =>
      validatePreferences({ onionskin: { fly: true, dia_mm: -6 } }, "test"),
    ).toThrow(/onionskin/);
    expect(() =>
      validatePreferences(
        { onionskin: { fly: true, skin_mm: 0 } }, "test"),
    ).toThrow(/onionskin/);
    expect(() =>
      validatePreferences(
        { onionskin: { fly: true, ball_dia_mm: 6 } }, "test"),
    ).toThrow(/onionskin/);
  });

  test("default off: tabbed profile census, no onionskin named", async () => {
    const { man } = await classify("plate");
    expect(man.layers.some((l) => l.operation === "profile")).toBe(true);
    expect(skinLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("onionskin"))).toBe(false);
  }, 1_800_000);

  test("opt-in plate: measured perimeter/stock/skin/sever, tabs replaced", async () => {
    const { man } = await classify("plate", FLY);
    const dd = skinLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.operation).toBe("profile");
    const rec = dd[0]!.est.onionskin;
    expect(rec.perimeter_mm).toBeCloseTo(520, 3);
    expect(rec.bbox_mm).toEqual([0, 0, 160, 100]);
    expect(rec.depth_mm).toBeCloseTo(18, 3);
    expect(rec.tool_dia_mm).toBeCloseTo(6, 3);
    // Skin rule: clamp(depth/20, 0.4, 1.0) = 0.9 at 18.
    expect(rec.skin_mm).toBeCloseTo(0.9, 3);
    expect(rec.profile_depth_mm).toBeCloseTo(17.1, 3);
    expect(rec.sever_depth_mm).toBeCloseTo(18, 3);
    expect(rec.sever_increment_mm).toBeCloseTo(0.9, 3);
    expect(rec.skin_ratio).toBeCloseTo(0.05, 3);
    expect(rec.profile_depth_mm + rec.skin_mm)
      .toBeCloseTo(rec.sever_depth_mm, 3);
    const flag = flagWith(man, "onionskin_detected")!;
    expect(flag.toLowerCase()).toContain("skin");
    expect(flag.toLowerCase()).toContain("sever");
    expect(flag.toLowerCase()).toContain("tab");
    expect(flagWith(man, "onionskin_not_flown")).toBeUndefined();
  }, 1_800_000);

  test("disc profile skins too (no straight edge needed)", async () => {
    const { man } = await classify("disc", FLY);
    expect(skinLayers(man).length).toBe(1);
    const rec = skinLayers(man)[0]!.est.onionskin;
    expect(rec.perimeter_mm).toBeCloseTo(2 * Math.PI * 50, 1);
    expect(rec.skin_mm).toBeCloseTo(0.9, 3);
  }, 1_800_000);

  test("recorded skin_mm flies; crib endmill flies", async () => {
    const { man } = await classify(
      "plate", { onionskin: { fly: true, dia_mm: 6, skin_mm: 0.5 } });
    const rec = skinLayers(man)[0]!.est.onionskin;
    expect(rec.skin_mm).toBeCloseTo(0.5, 3);
    expect(rec.profile_depth_mm).toBeCloseTo(17.5, 3);

    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.00", kind: "endmill", dia_mm: 6, native_label: "6mm" },
        { id: "D6.00", kind: "drill", dia_mm: 6, native_label: "6mm" },
      ],
    });
    const r2 = await classify(
      "plate", { onionskin: { fly: true } }, crib as Obj);
    expect(skinLayers(r2.man).length).toBe(1);
    expect(skinLayers(r2.man)[0]!.est.onionskin.tool_dia_mm)
      .toBeCloseTo(6, 3);
    expect(flagWith(r2.man, "onionskin_detected")).toContain("crib");
  }, 1_800_000);

  test("mismatch/no-tool/skin territory refused by name, tabbed profile stands", async () => {
    const cases: [Obj, Obj | undefined, RegExp][] = [
      [{ onionskin: { fly: true, dia_mm: 1 } },
        undefined, /tool|dia|territory/],
      [{ onionskin: { fly: true, dia_mm: 6, skin_mm: 5 } },
        undefined, /skin/],
      [{ onionskin: { fly: true, dia_mm: 6, skin_mm: 0.1 } },
        undefined, /skin/],
      [{ onionskin: { fly: true } },
        validateToolCrib({
          version: 1,
          tools: [
            { id: "D6.00", kind: "drill", dia_mm: 6, native_label: "6mm" },
          ],
        }) as Obj, /tool|crib|endmill/],
    ];
    for (const [cfg, crib2, re] of cases) {
      const r = await classify("plate", cfg, crib2);
      expect(skinLayers(r.man)).toEqual([]);
      const flag = flagWith(r.man, "onionskin_not_flown")!;
      expect(flag).toBeDefined();
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|hand/);
      expect(r.man.layers.some((l) => l.operation === "profile")).toBe(true);
    }
  }, 1_800_000);

  test("hostile classify: small/thin named, tabbed profile stands", async () => {
    const cases: [string, RegExp][] = [
      ["small", /perimeter|tool|ambiguous|territory/],
      ["thin", /depth|skin|territory|thin/],
    ];
    for (const [name, re] of cases) {
      const { man } = await classify(name, FLY);
      expect(skinLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("onionskin_not_flown") ||
        f.includes("onionskin_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name}: no onionskin flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|move|hand/);
      expect(man.layers.some((l) => l.operation === "profile")).toBe(true);
    }
  }, 1_800_000);

  test("leadinout both opt-ins: never both silently, leadinout stands", async () => {
    const { man } = await classify("plate", {
      ...FLY, leadinout: { fly: true, dia_mm: 6 },
    });
    expect(skinLayers(man)).toEqual([]);
    expect(man.layers.some((l) => (l.est as Obj)?.leadinout)).toBe(true);
    const flag = flagWith(man, "onionskin_not_flown")!;
    expect(flag).toBeDefined();
    expect(flag.toLowerCase()).toContain("leadinout");
  }, 1_800_000);

  test("controls unchanged opt-in, exactly one onionskin (profile), never double-flown", async () => {
    for (const name of ["pocketPlate", "drillPlate", "throughSlot"]) {
      const { man } = await classify(name, FLY);
      const dd = skinLayers(man);
      expect(dd.length).toBe(1);
      expect(dd[0]!.operation).toBe("profile");
      for (const l of man.layers) {
        if (l.operation !== "profile") {
          expect((l.est as Obj)?.onionskin).toBeUndefined();
        }
      }
    }
  }, 1_800_000);
});

describe("onion-skin e2e", () => {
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

  test("top: skin pass stops at skin, sever last full depth, no tabs, gcode+sim clean; flag-off tabbed", async () => {
    const on = await runJob(
      "e2e-top", steps.get("plate")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planDd = chosen(job).layers.find(
      (l: Obj) => l.operation === "profile");
    expect(planDd).toBeDefined();
    expect(planDd.note.toLowerCase()).toContain("onionskin");
    expect(planDd.tabs).toBeNull();
    for (const p of job.tool_plan.plans) {
      for (const l of p.layers) {
        if (l.operation === "profile" &&
            job.layers.some((jl: Obj) => jl.layer === l.layer &&
              (jl.est as Obj)?.onionskin)) {
          const tool = p.tools.find((t: Obj) => t.id === l.tool_id);
          expect(tool.kind).toBe("endmill");
          expect(tool.dia_mm).toBeCloseTo(6, 3);
          expect(l.tabs).toBeNull();
        }
      }
    }
    const ops = job.toolpaths.operations as Obj[];
    const profOps = ops.filter((o) => o.operation === "profile");
    expect(profOps.length).toBeGreaterThan(1);
    // Tabs replaced: no tab field on any profile entry.
    for (const o of profOps) expect(o.tabs).toBeNull();
    // Sever is the last profile operation, at full
    // depth; every earlier profile entry stops at or
    // above the skin (sever minZ + skin_mm).
    const sever = profOps[profOps.length - 1]!;
    expect(sever.notes.join(" ").toLowerCase()).toContain("onionskin");
    expect(sever.notes.join(" ").toLowerCase()).toContain("sever");
    const skinZ = minZ(sever) + 0.9;
    for (const o of profOps.slice(0, -1)) {
      expect(minZ(o)).toBeGreaterThanOrEqual(skinZ - 0.01);
    }
    // The skin pass itself reaches the skin height.
    const skinPass = profOps[profOps.length - 2]!;
    expect(minZ(skinPass)).toBeCloseTo(skinZ, 2);
    expect(profOps[0]!.notes.join(" ").toLowerCase())
      .toContain("onionskin");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `onionskin top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
      `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);

    const off = await runJob(
      "e2e-off", steps.get("plate")!,
      { toolplan: { tool_change_seconds: 120 } },
    );
    const offJob = readJob(off.out);
    expect(offJob.layers.some(
      (l: Obj) => (l.est as Obj)?.onionskin)).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("onionskin")))
      .toBe(false);
    const offProf = chosen(offJob).layers.find(
      (l: Obj) => l.operation === "profile");
    expect(offProf.tabs).not.toBeNull();
    expect(offProf.tabs.count).toBeGreaterThan(0);
  }, 1_800_000);

  test("bottom sheet: side-B skin+sever last, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "200x125x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const ops = job.toolpaths.operations as Obj[];
    const profB = ops.filter(
      (o) => o.operation === "profile" && o.side === "B");
    expect(profB.length).toBeGreaterThan(0);
    for (const o of profB) expect(o.tabs).toBeNull();
    // Per part/layer: sever last, earlier entries
    // stop at or above the skin.
    const byLayer = new Map<string, Obj[]>();
    for (const o of profB) {
      byLayer.set(o.layer, [...(byLayer.get(o.layer) ?? []), o]);
    }
    expect(byLayer.size).toBeGreaterThan(0);
    for (const group of byLayer.values()) {
      const sever = group[group.length - 1]!;
      expect(sever.notes.join(" ").toLowerCase()).toContain("sever");
      const skinZ = minZ(sever) + 0.9;
      for (const o of group.slice(0, -1)) {
        expect(minZ(o)).toBeGreaterThanOrEqual(skinZ - 0.01);
      }
    }

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `onionskin bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("no flip: bottom pocket named, profile onionskin side A only", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottomPocket")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("onionskin"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/side-b|flip/);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.side === "B")).toBe(false);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "profile" &&
        (o.notes ?? []).join(" ").toLowerCase().includes("sever")))
      .toBe(true);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 1_800_000);

  test("hostile record + stripped sever: generator/sim fail by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("plate")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const cutMoves = JSON.parse(pristine) as Obj;
    const profOps = cutMoves.toolpaths.operations.filter(
      (o: Obj) => o.operation === "profile");
    // Strip the sever traversal: the skin is never
    // severed, sim must fail by name.
    profOps[profOps.length - 1]!.moves = [];
    writeFileSync(jobPath, JSON.stringify(cutMoves));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(JSON.stringify(simCut)).toContain("onionskin");

    for (const patch of [
      { perimeter_mm: 400 },
      { bbox_mm: [0, 0, 10, 10] },
      { depth_mm: 8 },
      { tool_dia_mm: 12 },
      { skin_mm: 5 },
      { skin_mm: 0.1 },
      { profile_depth_mm: 10 },
      { sever_depth_mm: 10 },
      { sever_increment_mm: 3 },
      { skin_ratio: 0.5 },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find(
          (l: Obj) => (l.est as Obj)?.onionskin).est.onionskin,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/onionskin/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("onionskin");
    }
    writeFileSync(jobPath, pristine);
  }, 1_800_000);

  test("clamp over sever contour: generator refuses by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("plate")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const prof = job.layers.find((l: Obj) => (l.est as Obj)?.onionskin);
    const rec = prof.est.onionskin;
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP",
        x_mm: rec.bbox_mm[0],
        y_mm: rec.bbox_mm[1],
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(join(out, "job.json"), JSON.stringify(job));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/onionskin.*clamp|clamp.*onionskin/i);
  }, 1_800_000);
});
