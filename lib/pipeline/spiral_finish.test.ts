// v428spiralfinish — spiral finishing for a circular
// dish / round pocket floor (Round 56 refill).
//
// Verify-first on base v4 19d3e299 (plate 160x100x18,
// blind round pocket R30 depth8 centre (80,50)):
// census is a generic POCKET_D8.00 (bbox 50,20..110,80,
// perimeter 188.496, corner radius 30) + PROFILE_THRU;
// chosen plan clears adaptive with a morph spiral at
// engagement pitch 5.08 mm (40% of an unrecorded
// EM12.70) — a clearing spiral, not a measured finish:
// no centre/radius/stepover/turns/scallop/reversal
// record is named, no config records a finishing
// stepover or a ball-nose/endmill finishing tool, and
// the floor witness is unmeasured. A spherical dish
// censuses as sculpted post-process (constant-scallop
// 3D territory), flowline is trough boundaries,
// waterline steep walls — none finishes a flat round
// floor. Gap: measured Archimedean spiral finishing
// under opt-in spiralfinish.fly (default off
// byte-identical generic pocket stands) — centre /
// radius / depth measured from the solid, recorded
// config/crib ball-nose or endmill only (never
// invented, no silent substitution), helical wall-ring
// entry per level then constant-stepover spiral inward
// crossing the centre once, before profile, floor/wall
// preserved sim gouge 0, spiral-vs-raster scallop and
// reversal count measured. Ambiguous / non-circular /
// tool-mismatch / clamp / hostile refused by name
// binding + remedy, generic pocket stands; plain
// pocket / through / profile controls unchanged never
// double-flown. Bottom round pocket side-B ready-flip
// only, else named.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/spiral_finish.test.ts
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
  root = mkdtempSync(join(SCRATCH, "spiralfinish-"));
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
  const cutAll = (cutters: ShapeHandle[], base?: ShapeHandle) => {
    let p = base ?? plate();
    for (const c of cutters) p = cut(p, c);
    return p;
  };
  const variants: Record<string, () => ShapeHandle> = {
    // Blind round pocket R30 depth8 centre (80,50).
    round: () => cutAll([cylZ(80, 50, 10, 30, 9)]),
    twoRound: () => cutAll([
      cylZ(45, 50, 10, 15, 9), cylZ(115, 50, 10, 15, 9),
    ]),
    bottom: () => cutAll([cylZ(80, 50, -1, 30, 9)]),
    neighbour: () => cutAll([
      cylZ(80, 50, 10, 30, 9), cylZ(80, 84, 10, 3, 9),
    ]),
    edgeClose: () => cutAll([cylZ(80, 31, 10, 30, 9)]),
    shallow: () => cutAll([cylZ(80, 50, 17.5, 30, 2)]),
    // Stadium (non-circular) pocket.
    stadium: () => cutAll([
      box(65, 25, 10, 95, 75, 19),
      cylZ(65, 50, 10, 25, 9), cylZ(95, 50, 10, 25, 9),
    ]),
    // Controls.
    rect: () => cutAll([box(40, 25, 10, 120, 75, 19)]),
    through: () => cutAll([cylZ(80, 50, -1, 30, 20)]),
    plain: () => plate(),
    // Bottom sheet part: 100x75x18, bottom round
    // pocket R20 depth8 centre (35,37.5) + bottom
    // pocket originating the flip.
    bottomSheetPart: () => cutAll(
      [cylZ(35, 37.5, -1, 20, 9), box(75, 6, -1, 95, 26, 4)],
      box(0, 0, 0, 100, 75, 18),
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

const spiralLayers = (man: PartManifest) =>
  man.layers.filter((l) => (l.est as Obj)?.spiralfinish) as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = {
  spiralfinish: { fly: true, dia_mm: 6 },
};
// R30, dia6: path radius 27, stepover dia/4=1.5,
// turns 27/1.5=18, stepdown dia/2=3 -> 3 levels.
const PATH_R = 27;
const STEPOVER = 1.5;
const spiralLen = () => {
  const a = STEPOVER / (2 * Math.PI);
  const th = (2 * Math.PI * PATH_R) / STEPOVER;
  return (a / 2) * (th * Math.sqrt(th * th + 1) + Math.asinh(th));
};
const rasterLen = () => {
  let s = 0;
  for (let y = -PATH_R; y <= PATH_R + 1e-9; y += STEPOVER) {
    s += 2 * Math.sqrt(Math.max(0, PATH_R * PATH_R - y * y));
  }
  return s;
};

describe("spiral finish detection (v428spiralfinish)", () => {
  test("config: spiralfinish.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(FLY, "test") as Obj;
    expect(ok.spiralfinish.fly).toBe(true);
    expect(() =>
      validatePreferences({ spiralfinish: { fly: "yes" } }, "test"),
    ).toThrow(/spiralfinish/);
    expect(() =>
      validatePreferences({ spiralfinish: { fly: true, dia_mm: -6 } }, "test"),
    ).toThrow(/spiralfinish/);
    expect(() =>
      validatePreferences(
        { spiralfinish: { fly: true, tool_kind: "drill" } }, "test"),
    ).toThrow(/spiralfinish/);
    expect(() =>
      validatePreferences(
        { spiralfinish: { fly: true, angle_deg: 3 } }, "test"),
    ).toThrow(/spiralfinish/);
  });

  test("default off: generic pocket census, no spiralfinish named", async () => {
    const { man } = await classify("round");
    expect(man.layers.some((l) => l.operation === "pocket")).toBe(true);
    expect(spiralLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("spiralfinish"))).toBe(false);
    const bottom = await classify("bottom");
    expect(spiralLayers(bottom.man)).toEqual([]);
    expect(bottom.man.flags.some((f) => f.includes("spiralfinish")))
      .toBe(false);
  }, 1_800_000);

  test("opt-in round pocket: measured centre/radius/turns/scallop, generic replaced", async () => {
    const { man } = await classify("round", FLY);
    const dd = spiralLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("SPIRALFINISH");
    expect(dd[0]!.operation).toBe("pocket");
    const rec = dd[0]!.est.spiralfinish;
    expect(rec.edge).toBe("top");
    expect(rec.centres_mm).toEqual([[80, 50]]);
    expect(rec.radius_mm).toBeCloseTo(30, 3);
    expect(rec.depth_mm).toBeCloseTo(8, 3);
    expect(rec.tool_kind).toBe("endmill");
    expect(rec.tool_dia_mm).toBeCloseTo(6, 3);
    expect(rec.stepover_mm).toBeCloseTo(STEPOVER, 3);
    expect(rec.stepdown_mm).toBeCloseTo(3, 3);
    expect(rec.level_count).toBe(3);
    expect(rec.actual_stepdown_mm).toBeCloseTo(8 / 3, 3);
    expect(rec.path_radius_mm).toBeCloseTo(PATH_R, 3);
    expect(rec.turns).toBeCloseTo(18, 3);
    expect(rec.spiral_length_mm).toBeCloseTo(spiralLen(), 1);
    const wallRing = Math.hypot(2 * Math.PI * PATH_R, 8 / 3) +
      2 * Math.PI * PATH_R;
    expect(rec.wall_ring_length_mm).toBeCloseTo(wallRing, 1);
    expect(rec.total_length_mm).toBeCloseTo(
      3 * (spiralLen() + wallRing), 0);
    // Flat endmill on a flat floor: scallop 0, raster
    // at the same stepover also 0 — the measured win
    // is reversals 0 vs raster rows-1 and one centre
    // crossing.
    expect(rec.scallop_mm).toBeCloseTo(0, 6);
    expect(rec.raster_scallop_mm).toBeCloseTo(0, 6);
    expect(rec.raster_rows).toBe(37);
    expect(rec.raster_reversals).toBe(36);
    expect(rec.spiral_reversals).toBe(0);
    expect(rec.centre_crossings).toBe(1);
    expect(rec.raster_length_mm).toBeCloseTo(rasterLen(), 1);
    expect(man.layers.filter((l) => l.operation === "pocket").length)
      .toBe(1);
    const flag = flagWith(man, "spiralfinish_detected")!;
    expect(flag.toLowerCase()).toContain("spiral");
    expect(flag.toLowerCase()).toContain("scallop");
    expect(flagWith(man, "spiralfinish_not_flown")).toBeUndefined();
  }, 1_800_000);

  test("two round pockets measured merged; ball-nose scallop measured", async () => {
    const two = await classify("twoRound", FLY);
    expect(spiralLayers(two.man).length).toBe(1);
    const rec2 = spiralLayers(two.man)[0]!.est.spiralfinish;
    expect(rec2.centres_mm.length).toBe(2);
    expect(rec2.radius_mm).toBeCloseTo(15, 3);

    const ball = await classify("round", {
      spiralfinish: { fly: true, dia_mm: 6, tool_kind: "ball-nose" },
    });
    const rec = spiralLayers(ball.man)[0]!.est.spiralfinish;
    expect(rec.tool_kind).toBe("ball-nose");
    const scallop = 3 - Math.sqrt(9 - (STEPOVER / 2) ** 2);
    expect(rec.scallop_mm).toBeCloseTo(scallop, 4);
    expect(rec.raster_scallop_mm).toBeCloseTo(scallop, 4);
    expect(rec.spiral_reversals).toBe(0);
    expect(rec.raster_reversals).toBe(36);
  }, 1_800_000);

  test("crib ball-nose/endmill flies; mismatch/no-tool/stepover refused", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "BN6.00", kind: "ball-nose", dia_mm: 6, native_label: "6mm" },
        { id: "D6.00", kind: "drill", dia_mm: 6, native_label: "6mm" },
      ],
    });
    const { man } = await classify(
      "round", { spiralfinish: { fly: true } }, crib as Obj);
    expect(spiralLayers(man).length).toBe(1);
    const rec = spiralLayers(man)[0]!.est.spiralfinish;
    expect(rec.tool_kind).toBe("ball-nose");
    expect(rec.tool_dia_mm).toBeCloseTo(6, 3);
    expect(flagWith(man, "spiralfinish_detected")).toContain("crib");

    const cases: [Obj, Obj | undefined, RegExp][] = [
      [{ spiralfinish: { fly: true, dia_mm: 40 } },
        undefined, /tool|dia|radius|large|match/],
      [{ spiralfinish: { fly: true, dia_mm: 2 } },
        undefined, /tool|dia|radius|small|match/],
      [{ spiralfinish: { fly: true, dia_mm: 6, stepover_mm: 6 } },
        undefined, /stepover/],
      [{ spiralfinish: { fly: true, dia_mm: 6, stepover_mm: 0.2 } },
        undefined, /stepover/],
      [{ spiralfinish: { fly: true, dia_mm: 6, stepdown_mm: 12 } },
        undefined, /stepdown/],
      [{ spiralfinish: { fly: true } },
        validateToolCrib({
          version: 1,
          tools: [
            { id: "D6.00", kind: "drill", dia_mm: 6, native_label: "6mm" },
          ],
        }) as Obj, /tool|crib|endmill|ball/],
    ];
    for (const [cfg, crib2, re] of cases) {
      const r = await classify("round", cfg, crib2);
      expect(spiralLayers(r.man)).toEqual([]);
      const flag = flagWith(r.man, "spiralfinish_not_flown")!;
      expect(flag).toBeDefined();
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|hand/);
      expect(r.man.layers.some((l) => l.operation === "pocket")).toBe(true);
    }
  }, 1_800_000);

  test("bottom: censused spiralfinish side-B, named not flown in this setup", async () => {
    const { man } = await classify("bottom", FLY);
    expect(spiralLayers(man)).toEqual([]);
    const bf = (man.bottom_features ?? []).find(
      (f: Obj) => f.type === "pocket") as Obj;
    expect(bf).toBeDefined();
    expect(bf.spiralfinish).toBeDefined();
    expect(bf.spiralfinish.edge).toBe("bottom");
    expect(bf.spiralfinish.radius_mm).toBeCloseTo(30, 3);
    const flag = flagWith(man, "spiralfinish_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
  }, 1_800_000);

  test("hostile classify: neighbour/edge/stadium/shallow/rect named, generic stands", async () => {
    const cases: [string, RegExp][] = [
      ["neighbour", /neighbour|land|clearance|ambiguous/],
      ["edgeClose", /edge|profile|land|clearance/],
      ["stadium", /ambiguous|non-circular|circular|rounded/],
      ["shallow", /shallow|depth|territory/],
      ["rect", /ambiguous|non-circular|circular|rectangular/],
    ];
    for (const [name, re] of cases) {
      const { man } = await classify(name, FLY);
      expect(spiralLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("spiralfinish_not_flown") ||
        f.includes("spiralfinish_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name}: no spiralfinish flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|move|hand/);
      expect(man.layers.some((l) => l.operation === "pocket")).toBe(true);
    }
  }, 1_800_000);

  test("controls unchanged opt-in, never double-flown", async () => {
    for (const name of ["through", "plain"]) {
      const { man } = await classify(name, FLY);
      expect(spiralLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("spiralfinish"))).toBe(false);
    }
    // Ramp-entry opt-in on the rect pocket: ramp flies,
    // spiralfinish never double-flies/flags it; and on
    // the round pocket spiralfinish flies, rampentry
    // does not flag it ambiguous.
    const both = {
      ...FLY,
      rampentry: { fly: true, dia_mm: 6, angle_deg: 3 },
    };
    const rect = await classify("rect", both);
    expect(spiralLayers(rect.man)).toEqual([]);
    expect(rect.man.layers.some(
      (l) => (l.est as Obj)?.rampentry)).toBe(true);
    expect(rect.man.flags.some((f) => f.includes("spiralfinish")))
      .toBe(false);
    const round = await classify("round", both);
    expect(spiralLayers(round.man).length).toBe(1);
    expect(round.man.layers.some(
      (l) => (l.est as Obj)?.rampentry)).toBe(false);
    expect(round.man.flags.some((f) => f.includes("rampentry")))
      .toBe(false);
  }, 1_800_000);
});

describe("spiral finish e2e", () => {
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

  test("top: spiral < profile, centre once, reversals 0, gcode+sim clean; flag-off generic", async () => {
    const on = await runJob(
      "e2e-top", steps.get("round")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planDd = chosen(job).layers.find(
      (l: Obj) => l.layer.includes("SPIRALFINISH"));
    expect(planDd).toBeDefined();
    expect(planDd.note.toLowerCase()).toContain("spiral");
    expect(planDd.note.toLowerCase()).toContain("scallop");
    for (const p of job.tool_plan.plans) {
      for (const l of p.layers) {
        if (l.layer.includes("SPIRALFINISH")) {
          expect(l.clearing).toBeUndefined();
          const tool = p.tools.find((t: Obj) => t.id === l.tool_id);
          expect(tool.kind).toBe("endmill");
          expect(tool.dia_mm).toBeCloseTo(6, 3);
        }
      }
    }
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.layer.includes("SPIRALFINISH"));
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(profIdx).toBeGreaterThan(ddIdx);
    const ddOps = ops.filter((o) => o.layer.includes("SPIRALFINISH"));
    const feeds = ddOps.flatMap((o) => o.moves as Obj[])
      .filter((m) => m.t === "feed" || m.t === "arc");
    for (const m of feeds) {
      expect(Math.hypot(m.x - 80, m.y - 50)).toBeLessThanOrEqual(27.01);
    }
    expect(Math.min(...feeds.map((m) => m.z))).toBeCloseTo(10, 3);
    // Per level: radius monotonic non-increasing after
    // the helical wall ring, centre reached once at the
    // end, no direction reversals in the spiral body.
    let centreHits = 0;
    for (const op of ddOps) {
      const pts = (op.moves as Obj[])
        .filter((m) => m.t === "feed" || m.t === "arc");
      const radii = pts.map((m) => Math.hypot(m.x - 80, m.y - 50));
      expect(Math.max(...radii)).toBeLessThanOrEqual(27.01);
      expect(radii[radii.length - 1]!).toBeLessThan(0.01);
      centreHits += radii.filter((r) => r < 0.01).length;
      // Spiral body = points after first reaching floor
      // z of this level; radii there never increase.
      const zFloor = Math.min(...pts.map((m) => m.z));
      const body = radii.filter((_, i) => pts[i]!.z <= zFloor + 0.01);
      for (let i = 1; i < body.length; i++) {
        expect(body[i]!).toBeLessThanOrEqual(body[i - 1]! + 0.01);
      }
    }
    expect(centreHits).toBe(ddOps.length);
    expect(ops[ddIdx]!.notes.join(" ").toLowerCase()).toContain("scallop");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `spiralfinish top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
      `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);

    const off = await runJob(
      "e2e-off", steps.get("round")!,
      { toolplan: { tool_change_seconds: 120 } },
    );
    const offJob = readJob(off.out);
    expect(offJob.layers.some(
      (l: Obj) => (l.est as Obj)?.spiralfinish)).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("spiralfinish")))
      .toBe(false);
    expect(offJob.layers.some((l: Obj) => l.operation === "pocket"))
      .toBe(true);
  }, 1_800_000);

  test("ball-nose top: scallop extra decomposed, gcode+sim clean", async () => {
    const on = await runJob(
      "e2e-ball", steps.get("round")!,
      {
        toolplan: { tool_change_seconds: 120 },
        spiralfinish: { fly: true, dia_mm: 6, tool_kind: "ball-nose" },
      },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planDd = chosen(job).layers.find(
      (l: Obj) => l.layer.includes("SPIRALFINISH"));
    expect(planDd).toBeDefined();
    const tool = chosen(job).tools.find(
      (t: Obj) => t.id === planDd.tool_id);
    expect(tool.kind).toBe("ball-nose");
    expect(tool.dia_mm).toBeCloseTo(6, 3);
    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `spiralfinish ball e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
      `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);
  }, 1_800_000);

  test("bottom sheet: side-B spiralfinish < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "200x125x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const ops = job.toolpaths.operations as Obj[];
    const dd = ops.find((o) =>
      o.operation === "pocket" && o.side === "B" &&
      (o.notes ?? []).join(" ").toLowerCase().includes("spiral"));
    expect(dd).toBeDefined();
    const ddIdx = ops.indexOf(dd!);
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B");
    expect(profIdx).toBeGreaterThan(ddIdx);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `spiralfinish bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom spiralfinish named, no spiral cut side A", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("spiralfinish"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => (o.notes ?? []).join(" ").toLowerCase()
        .includes("spiralfinish") && o.side !== "B")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 1_800_000);

  test("hostile record + overcut moves: generator/sim fail by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("round")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const cutMoves = JSON.parse(pristine) as Obj;
    for (const o of cutMoves.toolpaths.operations) {
      if (!o.layer.includes("SPIRALFINISH")) continue;
      for (const m of o.moves) if (m.t === "feed" || m.t === "arc") m.z -= 3;
    }
    writeFileSync(jobPath, JSON.stringify(cutMoves));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie") ||
      JSON.stringify(simCut).includes("spiralfinish"),
    ).toBe(true);

    for (const patch of [
      { radius_mm: 20 },
      { depth_mm: 4 },
      { tool_dia_mm: 12 },
      { tool_kind: "drill" },
      { stepover_mm: 6 },
      { turns: 3 },
      { spiral_length_mm: 100 },
      { scallop_mm: 2 },
      { raster_reversals: 0 },
      { centre_crossings: 5 },
      { centres_mm: [[0, 0]] },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find(
          (l: Obj) => (l.est as Obj)?.spiralfinish).est.spiralfinish,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/spiralfinish/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("spiralfinish");
    }
    writeFileSync(jobPath, pristine);
  }, 1_800_000);

  test("clamp over pocket: generator refuses by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("round")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const dd = job.layers.find((l: Obj) => (l.est as Obj)?.spiralfinish);
    expect(dd).toBeDefined();
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP",
        x_mm: (dd.est.bbox_mm[0] + dd.est.bbox_mm[2]) / 2,
        y_mm: (dd.est.bbox_mm[1] + dd.est.bbox_mm[3]) / 2,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/spiralfinish.*clamp|clamp.*spiralfinish/i);
  }, 1_800_000);
});
