// v428peckdrill — measured peck drilling cycle for
// deep holes (Round 53 refill).
//
// Verify-first on base v4 2c01b99f: the brief's premise
// (generic drill plunges full depth in one pass) is
// FALSE — buildDrill already pecks at a fixed one tool
// diameter with full retract to clearance, and the
// estimator mirrors it. But the increment is hard-coded
// ("no peck depth exists in the config"), unmeasured and
// unrecorded: no depth/diameter ratio census, no deep-
// hole territory, no recorded drill/increment/retract,
// no tool-mismatch/clamp/neighbour refusal, and a plan
// may silently bore a deep hole with an endmill instead.
// Nearest distinct gap (brief pivot clause): a MEASURED
// peck cycle under opt-in peckdrill.fly (default off
// byte-identical generic peck stands) — ratio/dia/depth/
// increment/count/retract measured from the solid +
// recorded config/crib drill only (never invented, no
// silent bore/endmill substitution), pecks before
// profile, hole preserved sim gouge 0. Shallow/ambiguous/
// tool-mismatch/clamp/hostile refused by name binding +
// remedy, generic drill stands; plain/shallow/bore
// controls unchanged never double-flown. Bottom deep
// hole side-B ready-flip only, else named not flown.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/peck_drill.test.ts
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
  root = mkdtempSync(join(SCRATCH, "peckdrill-"));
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
  const plate = () => box(0, 0, 0, 120, 90, 36);
  const cylZ = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const cutAll = (cutters: ShapeHandle[], base?: ShapeHandle) => {
    let p = base ?? plate();
    for (const c of cutters) p = cut(p, c);
    return p;
  };
  const variants: Record<string, () => ShapeHandle> = {
    // Deep blind D6 depth30 ratio5, centre (60,45).
    deep: () => cutAll([cylZ(60, 45, 6, 3, 31)]),
    deepThru: () => cutAll([cylZ(60, 45, -1, 3, 38)]),
    twoDeep: () => cutAll([cylZ(40, 45, 6, 3, 31), cylZ(80, 45, 6, 3, 31)]),
    // Pocket floor start6 + D6 depth24 ratio4.
    pocketDeep: () => cutAll([
      box(35, 25, 30, 85, 65, 37), cylZ(60, 45, 6, 3, 25),
    ]),
    bottom: () => cutAll([cylZ(60, 45, -1, 3, 31)]),
    neighbour: () => cutAll([cylZ(56, 45, 6, 3, 31), cylZ(64, 45, 6, 3, 31)]),
    edgeClose: () => cutAll([cylZ(4, 45, 6, 3, 31)]),
    shallow: () => cutAll([cylZ(60, 45, 24, 3, 13)]),
    // Controls.
    plain: () => cutAll([cylZ(60, 45, 30, 3, 7)]),
    plainThru: () => cutAll([cylZ(60, 45, -1, 6, 38)]),
    boreHole: () => cutAll([cylZ(60, 45, 6, 8, 31)]),
    noHole: () => plate(),
    // Bottom sheet part: 140x100x18, bottom D4 depth15
    // ratio3.75 + bottom pocket originating the flip.
    bottomSheetPart: () => cutAll(
      [cylZ(60, 50, -1, 2, 16), box(105, 10, -1, 130, 35, 4)],
      box(0, 0, 0, 140, 100, 18),
    ),
    plainSmall: () => box(0, 0, 0, 50, 40, 18),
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
    kernel.translate(load(steps.get("plainSmall")!), 160, 10, 0),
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

const peckLayers = (man: PartManifest) =>
  man.layers.filter((l) => (l.est as Obj)?.peckdrill) as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = {
  peckdrill: { fly: true, dia_mm: 6, peck_increment_mm: 2, retract_mm: 3 },
};

describe("peck drill detection (v428peckdrill)", () => {
  test("config: peckdrill.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(FLY, "test") as Obj;
    expect(ok.peckdrill.fly).toBe(true);
    expect(() =>
      validatePreferences({ peckdrill: { fly: "yes" } }, "test"),
    ).toThrow(/peckdrill/);
    expect(() =>
      validatePreferences({ peckdrill: { fly: true, dia_mm: -6 } }, "test"),
    ).toThrow(/peckdrill/);
    expect(() =>
      validatePreferences(
        { peckdrill: { fly: true, peck_increment_mm: 0 } }, "test"),
    ).toThrow(/peckdrill/);
    expect(() =>
      validatePreferences(
        { peckdrill: { fly: true, ball_dia_mm: 6 } }, "test"),
    ).toThrow(/peckdrill/);
  });

  test("default off: generic drill census, no peckdrill named", async () => {
    const { man } = await classify("deep");
    expect(man.layers.map((l) => l.layer)).toContain("DRILL_D6.00_D30.00");
    expect(peckLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("peckdrill"))).toBe(false);
    const bottom = await classify("bottom");
    expect(peckLayers(bottom.man)).toEqual([]);
    expect(bottom.man.flags.some((f) => f.includes("peckdrill"))).toBe(false);
  }, 1_800_000);

  test("opt-in deep blind: measured ratio/increment/count/retract, generic replaced", async () => {
    const { man } = await classify("deep", FLY);
    const dd = peckLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("PECKDRILL");
    expect(dd[0]!.operation).toBe("drill");
    const rec = dd[0]!.est.peckdrill;
    expect(rec.hole_dia_mm).toBeCloseTo(6, 3);
    expect(rec.hole_depth_mm).toBeCloseTo(30, 3);
    expect(rec.depth_ratio).toBeCloseTo(5, 3);
    expect(rec.peck_increment_mm).toBeCloseTo(2, 3);
    expect(rec.peck_count).toBe(15);
    expect(rec.retract_mm).toBeCloseTo(3, 3);
    expect(rec.tool_dia_mm).toBeCloseTo(6, 3);
    expect(rec.through).toBe(false);
    expect(rec.centres_mm).toEqual([[60, 45]]);
    expect(man.layers.some((l) => l.layer === "DRILL_D6.00_D30.00")).toBe(false);
    const flag = flagWith(man, "peckdrill_detected")!;
    expect(flag).toContain("5.00");
    expect(flag.toLowerCase()).toContain("peck");
    expect(flagWith(man, "peckdrill_not_flown")).toBeUndefined();
  }, 1_800_000);

  test("thru + two + pocket-floor deep holes measured", async () => {
    const thru = await classify("deepThru", FLY);
    expect(peckLayers(thru.man).length).toBe(1);
    expect(peckLayers(thru.man)[0]!.est.peckdrill.through).toBe(true);
    expect(peckLayers(thru.man)[0]!.est.peckdrill.hole_depth_mm)
      .toBeCloseTo(36, 3);
    expect(peckLayers(thru.man)[0]!.est.peckdrill.peck_count).toBe(18);
    const two = await classify("twoDeep", FLY);
    expect(peckLayers(two.man).length).toBe(1);
    expect(peckLayers(two.man)[0]!.centres.length).toBe(2);
    expect(peckLayers(two.man)[0]!.est.peckdrill.centres_mm.length).toBe(2);
    const pk = await classify("pocketDeep", FLY);
    expect(peckLayers(pk.man).length).toBe(1);
    expect(peckLayers(pk.man)[0]!.est.peckdrill.start_depth_mm)
      .toBeCloseTo(6, 3);
    expect(peckLayers(pk.man)[0]!.est.peckdrill.hole_depth_mm)
      .toBeCloseTo(24, 3);
  }, 1_800_000);

  test("crib drill flies; default increment dia/2; mismatch/no-tool/increment refused", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "D6.00", kind: "drill", dia_mm: 6, native_label: "6mm" },
        { id: "EM6.00", kind: "endmill", dia_mm: 6, native_label: "6mm" },
      ],
    });
    const { man } = await classify(
      "deep", { peckdrill: { fly: true } }, crib as Obj);
    expect(peckLayers(man).length).toBe(1);
    const rec = peckLayers(man)[0]!.est.peckdrill;
    expect(rec.tool_dia_mm).toBeCloseTo(6, 3);
    expect(rec.peck_increment_mm).toBeCloseTo(3, 3);
    expect(rec.peck_count).toBe(10);
    expect(flagWith(man, "peckdrill_detected")).toContain("crib");

    const cases: [Obj, Obj | undefined, RegExp][] = [
      [{ peckdrill: { fly: true, dia_mm: 8 } }, undefined, /tool|drill|dia|match/],
      [{ peckdrill: { fly: true, dia_mm: 6, peck_increment_mm: 9 } },
        undefined, /increment|peck/],
      [{ peckdrill: { fly: true, dia_mm: 6, peck_increment_mm: 0.5 } },
        undefined, /increment|peck/],
      [{ peckdrill: { fly: true, dia_mm: 6, retract_mm: 30 } },
        undefined, /retract/],
      [{ peckdrill: { fly: true } },
        validateToolCrib({
          version: 1,
          tools: [
            { id: "EM6.00", kind: "endmill", dia_mm: 6, native_label: "6mm" },
          ],
        }) as Obj, /tool|crib|drill/],
    ];
    for (const [cfg, crib2, re] of cases) {
      const r = await classify("deep", cfg, crib2);
      expect(peckLayers(r.man)).toEqual([]);
      const flag = flagWith(r.man, "peckdrill_not_flown")!;
      expect(flag).toBeDefined();
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|hand/);
      expect(r.man.layers.some((l) => l.layer === "DRILL_D6.00_D30.00"))
        .toBe(true);
    }
  }, 1_800_000);

  test("bottom: censused peckdrill side-B, named not flown in this setup", async () => {
    const { man } = await classify("bottom", FLY);
    expect(peckLayers(man)).toEqual([]);
    const bf = (man.bottom_features ?? []).find(
      (f: Obj) => f.type === "drill") as Obj;
    expect(bf).toBeDefined();
    expect(bf.peckdrill).toBeDefined();
    expect(bf.peckdrill.edge).toBe("bottom");
    expect(bf.peckdrill.depth_ratio).toBeCloseTo(5, 3);
    const flag = flagWith(man, "peckdrill_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
  }, 1_800_000);

  test("hostile classify: neighbour/edge/shallow named, generic stands", async () => {
    const cases: [string, RegExp][] = [
      ["neighbour", /neighbour|land|clearance|ambiguous/],
      ["edgeClose", /edge|profile|land|clearance/],
      ["shallow", /shallow|ratio|territory/],
    ];
    for (const [name, re] of cases) {
      const { man } = await classify(name, FLY);
      expect(peckLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("peckdrill_not_flown") || f.includes("peckdrill_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name}: no peckdrill flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|move|hand/);
      expect(man.layers.some((l) => l.operation === "drill")).toBe(true);
    }
  }, 1_800_000);

  test("controls unchanged opt-in, no peckdrill flag/layer, never double-flown", async () => {
    for (const name of ["plain", "plainThru", "boreHole", "noHole"]) {
      const { man } = await classify(name, FLY);
      expect(peckLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("peckdrill"))).toBe(false);
    }
  }, 1_800_000);
});

describe("peck drill e2e", () => {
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

  test("top: pecks < profile, measured increments+retract, gcode+sim clean; flag-off generic", async () => {
    const on = await runJob(
      "e2e-top", steps.get("deep")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planDd = chosen(job).layers.find(
      (l: Obj) => l.layer.includes("PECKDRILL"));
    expect(planDd).toBeDefined();
    expect(planDd.kind).toBe("drill");
    expect(planDd.note.toLowerCase()).toContain("peck");
    // No plan may bore the peckdrill hole.
    for (const p of job.tool_plan.plans) {
      for (const l of p.layers) {
        if (l.layer.includes("PECKDRILL")) expect(l.kind).toBe("drill");
      }
    }
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.layer.includes("PECKDRILL"));
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(profIdx).toBeGreaterThan(ddIdx);
    expect(ops.some((o) => o.layer === "DRILL_D6.00_D30.00")).toBe(false);
    const feeds = (ops[ddIdx]!.moves as Obj[])
      .filter((m) => m.t === "feed" && Math.abs(m.x - 60) < 0.01);
    // 15 pecks: feed bottoms at 34,32,...,6 (top z36).
    expect(feeds.length).toBe(15);
    expect(Math.min(...feeds.map((m) => m.z))).toBeCloseTo(6, 3);
    expect(Math.max(...feeds.map((m) => m.z))).toBeCloseTo(34, 3);
    const rapids = (ops[ddIdx]!.moves as Obj[])
      .filter((m) => m.t === "rapid" && Math.abs(m.x - 60) < 0.01);
    // Retract to opening+3 = 39 between pecks.
    expect(rapids.some((m) => Math.abs(m.z - 39) < 0.01)).toBe(true);
    expect(ops[ddIdx]!.notes.join(" ").toLowerCase()).toContain("ratio");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `peckdrill top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
      (l: Obj) => (l.est as Obj)?.peckdrill)).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("peckdrill")))
      .toBe(false);
    expect(offJob.layers.some((l: Obj) => l.layer === "DRILL_D6.00_D30.00"))
      .toBe(true);
  }, 1_800_000);

  test("bottom sheet: side-B peckdrill < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      {
        toolplan: { tool_change_seconds: 120 },
        peckdrill: { fly: true, dia_mm: 4, peck_increment_mm: 2, retract_mm: 3 },
      },
      "250x150x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const ops = job.toolpaths.operations as Obj[];
    const dd = ops.find((o) =>
      o.operation === "drill" && o.side === "B" &&
      (o.notes ?? []).join(" ").toLowerCase().includes("peckdrill"));
    expect(dd).toBeDefined();
    const ddIdx = ops.indexOf(dd!);
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B");
    expect(profIdx).toBeGreaterThan(ddIdx);
    const feeds = (dd!.moves as Obj[]).filter((m) => m.t === "feed");
    // Depth15 increment2 => 8 pecks, bottom z3.
    expect(feeds.length).toBe(8);
    expect(Math.min(...feeds.map((m) => m.z))).toBeCloseTo(3, 3);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `peckdrill bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom peckdrill named, no peckdrill cut side A", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("peckdrill"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => (o.notes ?? []).join(" ").toLowerCase()
        .includes("peckdrill") && o.side !== "B")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 1_800_000);

  test("hostile record + overcut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("deep")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const cutMoves = JSON.parse(pristine) as Obj;
    for (const o of cutMoves.toolpaths.operations) {
      if (!o.layer.includes("PECKDRILL")) continue;
      for (const m of o.moves) if (m.t === "feed") m.z -= 3;
    }
    writeFileSync(jobPath, JSON.stringify(cutMoves));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie") ||
      JSON.stringify(simCut).includes("peckdrill"),
    ).toBe(true);

    for (const patch of [
      { hole_dia_mm: 8 },
      { hole_depth_mm: 20 },
      { depth_ratio: 2 },
      { peck_increment_mm: 9 },
      { peck_count: 3 },
      { retract_mm: 30 },
      { tool_dia_mm: 8 },
      { centres_mm: [[20, 45]] },
      { through: true },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find(
          (l: Obj) => (l.est as Obj)?.peckdrill).est.peckdrill,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/peckdrill/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("peckdrill");
    }
    writeFileSync(jobPath, pristine);
  }, 1_800_000);

  test("clamp over hole: generator refuses by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("deep")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const dd = job.layers.find((l: Obj) => (l.est as Obj)?.peckdrill);
    expect(dd).toBeDefined();
    const [cx, cy] = dd.centres[0];
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP", x_mm: cx, y_mm: cy,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/peckdrill.*clamp|clamp.*peckdrill/i);
  }, 1_800_000);
});
