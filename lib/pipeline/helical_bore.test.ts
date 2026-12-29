// v428helicalbore — helical bore interpolation
// (Round 56 refill).
//
// Verify-first on base v4 19d3e299: generic bore
// already helices (buildDrill bore branch: helical
// entry at pitch = tool stepdown per revolution, one
// full circular pass at the bottom, central-pillar
// clearing helices) — but the pitch is the tool's
// stepdown, unmeasured and unrecorded: no recorded
// pitch/revolutions/orbit/load census, no recorded-
// endmill-only rule (toolplan picks any fitting
// endmill, or drills the hole instead), no diameter-
// vs-drill-size freedom measurement, and no
// tool-too-large/small, pitch, clamp or neighbour
// refusal by name. Thread milling (helical thread
// form), counterbore (flat seat + coaxial tap hole)
// and peck drilling (drill cycle) are distinct and
// stay controls. Nearest distinct gap: a MEASURED
// helical bore under opt-in helicalbore.fly (default
// off byte-identical generic bore/drill stands) —
// centre/diameter/depth/orbit/pitch/revolutions/
// helix angle/load proxy/diameter freedom measured
// from the solid + recorded config/crib endmill only
// (never invented, never drill-substituted), helical
// descent at the recorded pitch + finish revolution
// at the floor before profile, wall/floor preserved
// sim gouge 0. Ambiguous/tool/pitch/clamp/hostile
// refused by name binding + remedy, generic stands;
// plain drill/counterbore/peck controls unchanged
// never double-flown. Bottom bore side-B ready-flip
// only, else named not flown.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/helical_bore.test.ts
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
  root = mkdtempSync(join(SCRATCH, "helicalbore-"));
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
    // Precision bore D18 depth12, centre (60,45).
    // (Dia > maxDrill 20 censuses as a circular
    // pocket, not a hole — pocket-form residual.)
    bore: () => cutAll([cylZ(60, 45, 24, 9, 13)]),
    boreThru: () => cutAll([cylZ(60, 45, -1, 9, 38)]),
    twoBore: () => cutAll([cylZ(35, 45, 24, 9, 13), cylZ(85, 45, 24, 9, 13)]),
    // Pocket floor start6 + D18 depth12.
    pocketBore: () => cutAll([
      box(30, 20, 30, 90, 70, 37), cylZ(60, 45, 18, 9, 13),
    ]),
    bottom: () => cutAll([cylZ(60, 45, -1, 9, 13)]),
    neighbour: () => cutAll([cylZ(51, 45, 24, 9, 13), cylZ(69, 45, 24, 9, 13)]),
    edgeClose: () => cutAll([cylZ(10, 45, 24, 9, 13)]),
    shallow: () => cutAll([cylZ(60, 45, 34, 9, 3)]),
    smallBore: () => cutAll([cylZ(60, 45, 24, 5, 13)]),
    // Controls.
    plain: () => cutAll([cylZ(60, 45, 30, 3, 7)]),
    deepPeck: () => cutAll([cylZ(60, 45, 6, 3, 31)]),
    counterbore: () => cutAll([cylZ(60, 45, 30, 9, 7), cylZ(60, 45, -1, 4.5, 38)]),
    noHole: () => plate(),
    // Bottom sheet part: 140x100x18, bottom D18
    // depth10 + bottom pocket originating the flip.
    bottomSheetPart: () => cutAll(
      [cylZ(60, 50, -1, 9, 11), box(105, 10, -1, 130, 35, 4)],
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

const boreLayers = (man: PartManifest) =>
  man.layers.filter((l) => (l.est as Obj)?.helicalbore) as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = {
  helicalbore: { fly: true, dia_mm: 6, pitch_mm: 1.5 },
};

describe("helical bore detection (v428helicalbore)", () => {
  test("config: helicalbore.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(FLY, "test") as Obj;
    expect(ok.helicalbore.fly).toBe(true);
    expect(() =>
      validatePreferences({ helicalbore: { fly: "yes" } }, "test"),
    ).toThrow(/helicalbore/);
    expect(() =>
      validatePreferences({ helicalbore: { fly: true, dia_mm: -6 } }, "test"),
    ).toThrow(/helicalbore/);
    expect(() =>
      validatePreferences(
        { helicalbore: { fly: true, pitch_mm: 0 } }, "test"),
    ).toThrow(/helicalbore/);
    expect(() =>
      validatePreferences(
        { helicalbore: { fly: true, drill_dia_mm: 24 } }, "test"),
    ).toThrow(/helicalbore/);
  });

  test("default off: generic drill/bore census, no helicalbore named", async () => {
    const { man } = await classify("bore");
    console.log(
      `helicalbore census default-off layers: ${man.layers.map((l) => l.layer).join(",")}`,
    );
    expect(man.layers.some((l) => l.operation === "drill")).toBe(true);
    expect(boreLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("helicalbore"))).toBe(false);
    const bottom = await classify("bottom");
    expect(boreLayers(bottom.man)).toEqual([]);
    expect(bottom.man.flags.some((f) => f.includes("helicalbore"))).toBe(false);
  }, 1_800_000);

  test("opt-in bore: measured orbit/pitch/revolutions/load/freedom, generic replaced", async () => {
    const { man } = await classify("bore", FLY);
    const dd = boreLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("HELICALBORE");
    expect(dd[0]!.operation).toBe("drill");
    const rec = dd[0]!.est.helicalbore;
    expect(rec.bore_dia_mm).toBeCloseTo(18, 3);
    expect(rec.bore_depth_mm).toBeCloseTo(12, 3);
    expect(rec.tool_dia_mm).toBeCloseTo(6, 3);
    expect(rec.orbit_radius_mm).toBeCloseTo(6, 3);
    expect(rec.dia_tool_ratio).toBeCloseTo(3, 3);
    expect(rec.pitch_mm).toBeCloseTo(1.5, 3);
    expect(rec.revolutions).toBe(8);
    expect(rec.actual_pitch_mm).toBeCloseTo(1.5, 3);
    expect(rec.helix_angle_deg).toBeCloseTo(
      Math.atan2(1.5, 2 * Math.PI * 6) * 180 / Math.PI, 2);
    expect(rec.load_proxy).toBeCloseTo(0.25, 3);
    expect(rec.diameter_freedom_mm).toBeCloseTo(12, 3);
    expect(rec.finish_revolutions).toBe(1);
    expect(rec.clearing_radii_mm).toEqual([6, 3]);
    expect(rec.through).toBe(false);
    expect(rec.centres_mm).toEqual([[60, 45]]);
    const flag = flagWith(man, "helicalbore_detected")!;
    expect(flag).toContain("pitch");
    expect(flagWith(man, "helicalbore_not_flown")).toBeUndefined();
  }, 1_800_000);

  test("thru + two + pocket-floor bores measured", async () => {
    const thru = await classify("boreThru", FLY);
    expect(boreLayers(thru.man).length).toBe(1);
    expect(boreLayers(thru.man)[0]!.est.helicalbore.through).toBe(true);
    expect(boreLayers(thru.man)[0]!.est.helicalbore.bore_depth_mm)
      .toBeCloseTo(36, 3);
    expect(boreLayers(thru.man)[0]!.est.helicalbore.revolutions).toBe(24);
    const two = await classify("twoBore", FLY);
    expect(boreLayers(two.man).length).toBe(1);
    expect(boreLayers(two.man)[0]!.centres.length).toBe(2);
    expect(boreLayers(two.man)[0]!.est.helicalbore.centres_mm.length).toBe(2);
    const pk = await classify("pocketBore", FLY);
    expect(boreLayers(pk.man).length).toBe(1);
    expect(boreLayers(pk.man)[0]!.est.helicalbore.start_depth_mm)
      .toBeCloseTo(6, 3);
    expect(boreLayers(pk.man)[0]!.est.helicalbore.bore_depth_mm)
      .toBeCloseTo(12, 3);
  }, 1_800_000);

  test("crib endmill flies; default pitch dia/4; tool/pitch/no-tool refused", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.00", kind: "endmill", dia_mm: 6, native_label: "6mm" },
        { id: "EM12.00", kind: "endmill", dia_mm: 12, native_label: "12mm" },
        { id: "D18.00", kind: "drill", dia_mm: 18, native_label: "18mm" },
      ],
    });
    const { man } = await classify(
      "bore", { helicalbore: { fly: true } }, crib as Obj);
    expect(boreLayers(man).length).toBe(1);
    const rec = boreLayers(man)[0]!.est.helicalbore;
    // Largest fitting crib endmill: D18/tool12 ratio1.5.
    expect(rec.tool_dia_mm).toBeCloseTo(12, 3);
    expect(rec.pitch_mm).toBeCloseTo(3, 3);
    expect(flagWith(man, "helicalbore_detected")).toContain("crib");

    const cases: [Obj, Obj | undefined, RegExp][] = [
      // Tool too large: ratio 18/14 = 1.29 < 1.4.
      [{ helicalbore: { fly: true, dia_mm: 14 } }, undefined, /tool|ratio|orbit/],
      // Tool too small: ratio 18/2.5 = 7.2 > 6.
      [{ helicalbore: { fly: true, dia_mm: 2.5 } }, undefined, /tool|ratio|orbit/],
      [{ helicalbore: { fly: true, dia_mm: 6, pitch_mm: 6 } },
        undefined, /pitch/],
      [{ helicalbore: { fly: true, dia_mm: 6, pitch_mm: 0.3 } },
        undefined, /pitch/],
      [{ helicalbore: { fly: true } },
        validateToolCrib({
          version: 1,
          tools: [
            { id: "D18.00", kind: "drill", dia_mm: 18, native_label: "18mm" },
          ],
        }) as Obj, /tool|crib|endmill/],
    ];
    for (const [cfg, crib2, re] of cases) {
      const r = await classify("bore", cfg, crib2);
      expect(boreLayers(r.man)).toEqual([]);
      const flag = flagWith(r.man, "helicalbore_not_flown")!;
      expect(flag).toBeDefined();
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|hand/);
      expect(r.man.layers.some((l) => l.operation === "drill")).toBe(true);
    }
  }, 1_800_000);

  test("bottom: censused helicalbore side-B, named not flown in this setup", async () => {
    const { man } = await classify("bottom", FLY);
    expect(boreLayers(man)).toEqual([]);
    const bf = (man.bottom_features ?? []).find(
      (f: Obj) => f.type === "drill") as Obj;
    expect(bf).toBeDefined();
    expect(bf.helicalbore).toBeDefined();
    expect(bf.helicalbore.edge).toBe("bottom");
    expect(bf.helicalbore.bore_dia_mm).toBeCloseTo(18, 3);
    const flag = flagWith(man, "helicalbore_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
  }, 1_800_000);

  test("hostile classify: neighbour/edge/shallow/small named, generic stands", async () => {
    const cases: [string, RegExp][] = [
      ["neighbour", /neighbour|land|clearance|ambiguous/],
      ["edgeClose", /edge|profile|land|clearance/],
      ["shallow", /shallow|depth|territory/],
      ["smallBore", /dia|territory|small/],
    ];
    for (const [name, re] of cases) {
      const { man } = await classify(name, FLY);
      expect(boreLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("helicalbore_not_flown") ||
        f.includes("helicalbore_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name}: no helicalbore flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|move|hand/);
      expect(man.layers.some((l) => l.operation === "drill")).toBe(true);
    }
  }, 1_800_000);

  test("controls unchanged opt-in, no helicalbore flag/layer, never double-flown", async () => {
    for (const name of ["plain", "deepPeck", "counterbore", "noHole"]) {
      const { man } = await classify(name, FLY);
      expect(boreLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("helicalbore"))).toBe(false);
    }
  }, 1_800_000);
});

describe("helical bore e2e", () => {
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

  test("top: helix at recorded pitch + finish revolution < profile, gcode+sim clean; flag-off generic", async () => {
    const on = await runJob(
      "e2e-top", steps.get("bore")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planDd = chosen(job).layers.find(
      (l: Obj) => l.layer.includes("HELICALBORE"));
    expect(planDd).toBeDefined();
    expect(planDd.kind).toBe("bore");
    expect(planDd.note.toLowerCase()).toContain("pitch");
    // No plan may drill the helicalbore hole.
    for (const p of job.tool_plan.plans) {
      for (const l of p.layers) {
        if (l.layer.includes("HELICALBORE")) expect(l.kind).toBe("bore");
      }
    }
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.layer.includes("HELICALBORE"));
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(profIdx).toBeGreaterThan(ddIdx);
    const arcs = (ops[ddIdx]!.moves as Obj[]).filter((m) => m.t === "arc");
    // Radii 6 + 3: 8 revolutions x 2 semicircles +
    // 1 finish revolution (2 semicircles) each = 36.
    expect(arcs.length).toBe(36);
    expect(Math.min(...arcs.map((m) => m.z))).toBeCloseTo(24, 3);
    // Finish revolution at the floor: per radius the
    // last helix semicircle + 2 finish semicircles end
    // at z24 = 6 arcs.
    expect(arcs.filter((m) => Math.abs(m.z - 24) < 0.01).length).toBe(6);
    // Helical descent: first radius-9 arcs drop
    // 0.75 mm per semicircle = pitch 1.5/rev.
    const wallArcs = arcs.filter(
      (m) => Math.abs(Math.hypot(m.x - 60, m.y - 45) - 6) < 0.01);
    expect(wallArcs.length).toBe(18);
    expect(wallArcs[0]!.z).toBeCloseTo(35.25, 3);
    expect(wallArcs[1]!.z).toBeCloseTo(34.5, 3);
    expect(ops[ddIdx]!.notes.join(" ").toLowerCase()).toContain("pitch");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `helicalbore top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
      `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);

    const off = await runJob(
      "e2e-off", steps.get("bore")!,
      { toolplan: { tool_change_seconds: 120 } },
    );
    const offJob = readJob(off.out);
    expect(offJob.layers.some(
      (l: Obj) => (l.est as Obj)?.helicalbore)).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("helicalbore")))
      .toBe(false);
    expect(offJob.layers.some((l: Obj) => l.operation === "drill"))
      .toBe(true);
  }, 1_800_000);

  test("bottom sheet: side-B helicalbore < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "250x150x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const ops = job.toolpaths.operations as Obj[];
    const dd = ops.find((o) =>
      o.operation === "bore" && o.side === "B" &&
      (o.notes ?? []).join(" ").toLowerCase().includes("helicalbore"));
    expect(dd).toBeDefined();
    const ddIdx = ops.indexOf(dd!);
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B");
    expect(profIdx).toBeGreaterThan(ddIdx);
    const arcs = (dd!.moves as Obj[]).filter((m) => m.t === "arc");
    expect(arcs.length).toBeGreaterThan(0);
    expect(Math.min(...arcs.map((m) => m.z))).toBeCloseTo(8, 3);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `helicalbore bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom helicalbore named, no helicalbore cut side A", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("helicalbore"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => (o.notes ?? []).join(" ").toLowerCase()
        .includes("helicalbore") && o.side !== "B")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 1_800_000);

  test("hostile record + overcut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("bore")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const cutMoves = JSON.parse(pristine) as Obj;
    for (const o of cutMoves.toolpaths.operations) {
      if (!o.layer.includes("HELICALBORE")) continue;
      for (const m of o.moves) if (m.t === "arc") m.z -= 3;
    }
    writeFileSync(jobPath, JSON.stringify(cutMoves));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie") ||
      JSON.stringify(simCut).includes("helicalbore"),
    ).toBe(true);

    for (const patch of [
      { bore_dia_mm: 20 },
      { bore_depth_mm: 20 },
      { orbit_radius_mm: 5 },
      { pitch_mm: 6 },
      { revolutions: 3 },
      { actual_pitch_mm: 4 },
      { tool_dia_mm: 12 },
      { centres_mm: [[20, 45]] },
      { through: true },
      { load_proxy: 2 },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find(
          (l: Obj) => (l.est as Obj)?.helicalbore).est.helicalbore,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/helicalbore/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("helicalbore");
    }
    writeFileSync(jobPath, pristine);
  }, 1_800_000);

  test("clamp over bore: generator refuses by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("bore")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, `${"job"}.json`);
    const job = readJob(out);
    const dd = job.layers.find((l: Obj) => (l.est as Obj)?.helicalbore);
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
      .rejects.toThrow(/helicalbore.*clamp|clamp.*helicalbore/i);
  }, 1_800_000);
});
