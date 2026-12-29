// v428spotdrill — spot/center drill before drilling
// (Round 57 refill).
//
// Verify-first on base v4 3255bf85: no spot/center-drill
// anywhere (grep spotdrill/center-drill: zero hits in
// lib). Holes drill directly — entry location
// unprepared/unmeasured. Distinct from countersinkfly
// (modeled finished cone seat, wider than the hole,
// flown after the drill), peckdrill (deep-hole drill
// cycle replacing the generic drill), and engraving
// V-bit (surface trace): a spot is an unmodeled
// preparation cone, spot dia <= hole dia (cone volume a
// subset of the hole cylinder, wall/floor preserved),
// flown BEFORE its drill at every eligible hole only
// under opt-in spotdrill.fly (default off
// byte-identical) with a recorded config/crib
// spot/center drill (dia + included angle; tool data
// never invented, endmill/V-bit never substituted).
// Countersink/counterbore/thread/peck-flown/plain-bore
// controls unchanged, never double-flown. Bottom hole
// side-B ready-flip only, else named not flown.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/spot_drill.test.ts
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
  root = mkdtempSync(join(SCRATCH, "spotdrill-"));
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
  const plate = () => box(0, 0, 0, 120, 90, 18);
  const cylZ = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const coneZ = (
    cx: number, cy: number, z: number, r1: number, r2: number, h: number,
  ) => raw.translate(raw.makeCone(r1, r2, h), cx, cy, z);
  const cutAll = (cutters: ShapeHandle[], base?: ShapeHandle) => {
    let p = base ?? plate();
    for (const c of cutters) p = cut(p, c);
    return p;
  };
  const variants: Record<string, () => ShapeHandle> = {
    // D6 blind depth12, centre (60,45).
    plain: () => cutAll([cylZ(60, 45, 6, 3, 13)]),
    thru: () => cutAll([cylZ(60, 45, -1, 3, 20)]),
    two: () => cutAll([cylZ(40, 45, 6, 3, 13), cylZ(80, 45, 6, 3, 13)]),
    // Pocket floor start6 + D6 depth8.
    pocketHole: () => cutAll([
      box(35, 25, 12, 85, 65, 19), cylZ(60, 45, 4, 3, 9),
    ]),
    bottom: () => cutAll([cylZ(60, 45, 6, 3, 13)], box(0, 0, 0, 120, 90, 36)),
    neighbour: () => cutAll([cylZ(56, 45, 6, 3, 13), cylZ(64, 45, 6, 3, 13)]),
    edgeClose: () => cutAll([cylZ(4, 45, 6, 3, 13)]),
    shallow: () => cutAll([cylZ(60, 45, 15, 3, 4)]),
    // Controls: modeled countersink cone, counterbore,
    // bore-territory hole, no hole.
    countersink: () => cutAll([
      cylZ(60, 45, -1, 3, 20), coneZ(60, 45, 15, 3, 7, 4),
    ]),
    counterbore: () => cutAll([cylZ(60, 45, -1, 3, 20), cylZ(60, 45, 15, 6, 4)]),
    boreHole: () => cutAll([cylZ(60, 45, 6, 8, 13)]),
    noHole: () => plate(),
    // Bottom sheet part: 140x100x18, bottom D6 depth12
    // + bottom pocket originating the flip.
    bottomSheetPart: () => cutAll(
      [cylZ(60, 50, -1, 3, 13), box(105, 10, -1, 130, 35, 4)],
      box(0, 0, 0, 140, 100, 18),
    ),
    plainSmall: () => box(0, 0, 0, 50, 40, 18),
  };
  // bottom variant above is a top hole in a tall plate;
  // make it a true bottom hole instead.
  variants.bottom = () => cutAll([cylZ(60, 45, -1, 3, 13)]);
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

const spotLayers = (man: PartManifest) =>
  man.layers.filter((l) => (l.est as Obj)?.spotdrill) as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = {
  spotdrill: { fly: true, dia_mm: 10, angle_deg: 90 },
};

describe("spot drill detection (v428spotdrill)", () => {
  test("config: spotdrill.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(FLY, "test") as Obj;
    expect(ok.spotdrill.fly).toBe(true);
    expect(() =>
      validatePreferences({ spotdrill: { fly: "yes" } }, "test"),
    ).toThrow(/spotdrill/);
    expect(() =>
      validatePreferences({ spotdrill: { fly: true, dia_mm: -6 } }, "test"),
    ).toThrow(/spotdrill/);
    expect(() =>
      validatePreferences(
        { spotdrill: { fly: true, angle_deg: 0 } }, "test"),
    ).toThrow(/spotdrill/);
    expect(() =>
      validatePreferences(
        { spotdrill: { fly: true, ball_dia_mm: 6 } }, "test"),
    ).toThrow(/spotdrill/);
  });

  test("default off: plain drill census, no spotdrill named", async () => {
    const { man } = await classify("plain");
    expect(man.layers.map((l) => l.layer)).toContain("DRILL_D6.00_D12.00");
    expect(spotLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("spotdrill"))).toBe(false);
  }, 1_800_000);

  test("opt-in plain hole: measured spot before drill, drill stands", async () => {
    const { man } = await classify("plain", FLY);
    const dd = spotLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("SPOTDRILL");
    expect(dd[0]!.operation).toBe("spotdrill");
    const rec = dd[0]!.est.spotdrill;
    expect(rec.hole_dia_mm).toBeCloseTo(6, 3);
    expect(rec.hole_depth_mm).toBeCloseTo(12, 3);
    expect(rec.spot_dia_mm).toBeCloseTo(6, 3);
    expect(rec.spot_depth_mm).toBeCloseTo(3, 3);
    expect(rec.spot_ratio).toBeCloseTo(1, 3);
    expect(rec.angle_deg).toBeCloseTo(90, 3);
    expect(rec.tool_dia_mm).toBeCloseTo(10, 3);
    expect(rec.through).toBe(false);
    expect(rec.centres_mm).toEqual([[60, 45]]);
    // Drill stands, depends on the spot layer.
    const drill = man.layers.find(
      (l) => l.layer === "DRILL_D6.00_D12.00") as Obj;
    expect(drill).toBeDefined();
    expect(drill.depends_on).toBe(dd[0]!.layer);
    const flag = flagWith(man, "spotdrill_detected")!;
    expect(flag).toBeDefined();
    expect(flag.toLowerCase()).toContain("before");
    expect(flagWith(man, "spotdrill_not_flown")).toBeUndefined();
  }, 1_800_000);

  test("thru + two + pocket-floor holes measured", async () => {
    const thru = await classify("thru", FLY);
    expect(spotLayers(thru.man).length).toBe(1);
    expect(spotLayers(thru.man)[0]!.est.spotdrill.through).toBe(true);
    expect(spotLayers(thru.man)[0]!.est.spotdrill.hole_depth_mm)
      .toBeCloseTo(18, 3);
    const two = await classify("two", FLY);
    expect(spotLayers(two.man).length).toBe(1);
    expect(spotLayers(two.man)[0]!.centres.length).toBe(2);
    expect(spotLayers(two.man)[0]!.est.spotdrill.centres_mm.length).toBe(2);
    const pk = await classify("pocketHole", FLY);
    expect(spotLayers(pk.man).length).toBe(1);
    expect(spotLayers(pk.man)[0]!.est.spotdrill.start_depth_mm)
      .toBeCloseTo(6, 3);
    expect(spotLayers(pk.man)[0]!.est.spotdrill.hole_depth_mm)
      .toBeCloseTo(8, 3);
  }, 1_800_000);

  test("crib spot drill flies; mismatch/no-tool/relation refused", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "SD90-10.00", kind: "spot-drill", dia_mm: 10, angle_deg: 90, native_label: "10mm" },
        { id: "EM6.00", kind: "endmill", dia_mm: 6, native_label: "6mm" },
      ],
    });
    const { man } = await classify(
      "plain", { spotdrill: { fly: true } }, crib as Obj);
    expect(spotLayers(man).length).toBe(1);
    const rec = spotLayers(man)[0]!.est.spotdrill;
    expect(rec.tool_dia_mm).toBeCloseTo(10, 3);
    expect(rec.angle_deg).toBeCloseTo(90, 3);
    expect(flagWith(man, "spotdrill_detected")).toContain("crib");

    const cases: [Obj, Obj | undefined, RegExp][] = [
      // Spot wider than the hole: would cut a countersink
      // the model does not have.
      [{ spotdrill: { fly: true, dia_mm: 10, angle_deg: 90, spot_dia_mm: 8 } },
        undefined, /spot|hole|relation|wider/],
      // Spot wider than the recorded tool can reach.
      [{ spotdrill: { fly: true, dia_mm: 4, angle_deg: 90, spot_dia_mm: 6 } },
        undefined, /tool|reach|dia/],
      // Tool too small: spot/hole ratio below territory.
      [{ spotdrill: { fly: true, dia_mm: 2, angle_deg: 90 } },
        undefined, /ratio|spot|tool/],
      // Angle out of territory.
      [{ spotdrill: { fly: true, dia_mm: 10, angle_deg: 30 } },
        undefined, /angle/],
      // Half-recorded config tool (dia without angle).
      [{ spotdrill: { fly: true, dia_mm: 10 } },
        undefined, /angle|record/],
      // Endmill in crib is never substituted.
      [{ spotdrill: { fly: true } },
        validateToolCrib({
          version: 1,
          tools: [
            { id: "EM6.00", kind: "endmill", dia_mm: 6, native_label: "6mm" },
            { id: "VB90-6.35", kind: "v-bit", dia_mm: 6.35, angle_deg: 90, native_label: "6.35mm" },
          ],
        }) as Obj, /tool|crib|spot/],
    ];
    for (const [cfg, crib2, re] of cases) {
      const r = await classify("plain", cfg, crib2);
      expect(spotLayers(r.man)).toEqual([]);
      const flag = flagWith(r.man, "spotdrill_not_flown")!;
      expect(flag).toBeDefined();
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|hand/);
      expect(r.man.layers.some((l) => l.layer === "DRILL_D6.00_D12.00"))
        .toBe(true);
    }
  }, 1_800_000);

  test("bottom: censused spotdrill side-B, named not flown in this setup", async () => {
    const { man } = await classify("bottom", FLY);
    expect(spotLayers(man)).toEqual([]);
    const bf = (man.bottom_features ?? []).find(
      (f: Obj) => f.type === "drill") as Obj;
    expect(bf).toBeDefined();
    expect(bf.spotdrill).toBeDefined();
    expect(bf.spotdrill.edge).toBe("bottom");
    expect(bf.spotdrill.spot_dia_mm).toBeCloseTo(6, 3);
    const flag = flagWith(man, "spotdrill_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
  }, 1_800_000);

  test("hostile classify: neighbour/edge/shallow named, drill stands", async () => {
    const cases: [string, RegExp][] = [
      ["neighbour", /neighbour|land|clearance|ambiguous/],
      ["edgeClose", /edge|profile|land|clearance/],
      ["shallow", /shallow|depth|territory/],
    ];
    for (const [name, re] of cases) {
      const { man } = await classify(name, FLY);
      expect(spotLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("spotdrill_not_flown") || f.includes("spotdrill_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name}: no spotdrill flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|move|hand/);
      expect(man.layers.some((l) => l.operation === "drill")).toBe(true);
    }
  }, 1_800_000);

  test("controls unchanged opt-in, no spotdrill flag/layer, never double-flown", async () => {
    for (const name of ["countersink", "counterbore", "boreHole", "noHole"]) {
      const { man } = await classify(name, FLY);
      expect(spotLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("spotdrill"))).toBe(false);
    }
  }, 1_800_000);
});

describe("spot drill e2e", () => {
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

  test("top: spot < drill < profile, measured cone, gcode+sim clean; flag-off plain", async () => {
    const on = await runJob(
      "e2e-top", steps.get("two")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planDd = chosen(job).layers.find(
      (l: Obj) => l.layer.includes("SPOTDRILL"));
    expect(planDd).toBeDefined();
    expect(planDd.kind).toBe("spot-drill");
    expect(planDd.note.toLowerCase()).toContain("spot");
    for (const p of job.tool_plan.plans) {
      for (const l of p.layers) {
        if (l.layer.includes("SPOTDRILL")) expect(l.kind).toBe("spot-drill");
      }
    }
    const ops = job.toolpaths.operations as Obj[];
    const spotIdx = ops.findIndex((o) => o.layer.includes("SPOTDRILL"));
    const drillIdx = ops.findIndex((o) => o.layer === "DRILL_D6.00_D12.00");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(spotIdx).toBeGreaterThanOrEqual(0);
    expect(drillIdx).toBeGreaterThan(spotIdx);
    expect(profIdx).toBeGreaterThan(drillIdx);
    // One spot plunge per hole, tip at opening(18)-3=15.
    const feeds = (ops[spotIdx]!.moves as Obj[])
      .filter((m) => m.t === "feed");
    expect(feeds.length).toBe(2);
    for (const m of feeds) expect(m.z).toBeCloseTo(15, 3);
    expect(ops[spotIdx]!.notes.join(" ").toLowerCase()).toContain("ratio");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `spotdrill top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
      `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);

    const off = await runJob(
      "e2e-off", steps.get("two")!,
      { toolplan: { tool_change_seconds: 120 } },
    );
    const offJob = readJob(off.out);
    expect(offJob.layers.some(
      (l: Obj) => (l.est as Obj)?.spotdrill)).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("spotdrill")))
      .toBe(false);
    expect(offJob.layers.some((l: Obj) => l.layer === "DRILL_D6.00_D12.00"))
      .toBe(true);
  }, 1_800_000);

  test("bottom sheet: side-B spot < side-B drill < side-B profile, gcode+sim clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      {
        toolplan: { tool_change_seconds: 120 },
        spotdrill: { fly: true, dia_mm: 10, angle_deg: 90 },
      },
      "250x150x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const ops = job.toolpaths.operations as Obj[];
    const spot = ops.find((o) =>
      o.operation === "spotdrill" && o.side === "B");
    expect(spot).toBeDefined();
    const spotIdx = ops.indexOf(spot!);
    const drillIdx = ops.findIndex(
      (o) => (o.operation === "drill" || o.operation === "bore") &&
        o.side === "B" && o.layer.includes("SIDE_B_DRILL"));
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B");
    expect(drillIdx).toBeGreaterThan(spotIdx);
    expect(profIdx).toBeGreaterThan(drillIdx);
    const feeds = (spot!.moves as Obj[]).filter((m) => m.t === "feed");
    expect(feeds.length).toBe(1);
    // Flipped frame: opening at thickness 18, tip 15.
    expect(feeds[0]!.z).toBeCloseTo(15, 3);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `spotdrill bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom spotdrill named, no spot cut side A", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("spotdrill"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "spotdrill" && o.side !== "B")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 1_800_000);

  test("hostile record + overcut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("plain")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const cutMoves = JSON.parse(pristine) as Obj;
    for (const o of cutMoves.toolpaths.operations) {
      if (!o.layer.includes("SPOTDRILL")) continue;
      for (const m of o.moves) if (m.t === "feed") m.z -= 3;
    }
    writeFileSync(jobPath, JSON.stringify(cutMoves));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie") ||
      JSON.stringify(simCut).includes("spotdrill"),
    ).toBe(true);

    for (const patch of [
      { hole_dia_mm: 8 },
      { hole_depth_mm: 6 },
      { spot_dia_mm: 8 },
      { spot_depth_mm: 6 },
      { spot_ratio: 0.2 },
      { angle_deg: 30 },
      { tool_dia_mm: 4 },
      { centres_mm: [[20, 45]] },
      { through: true },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find(
          (l: Obj) => (l.est as Obj)?.spotdrill).est.spotdrill,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      try {
        await cmdToolpaths(ctx, { job_dir: out });
        throw new Error(
          `hostile patch ${JSON.stringify(patch)} did not refuse`);
      } catch (e) {
        expect(String(e)).toMatch(/spotdrill/);
      }
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("spotdrill");
    }
    writeFileSync(jobPath, pristine);
  }, 1_800_000);

  test("clamp over hole: generator refuses by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("plain")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readFileSync(jobPath, "utf-8");
    const parsed = JSON.parse(job) as Obj;
    const dd = parsed.layers.find((l: Obj) => (l.est as Obj)?.spotdrill);
    expect(dd).toBeDefined();
    const [cx, cy] = dd.centres[0];
    parsed.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP", x_mm: cx, y_mm: cy,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(jobPath, JSON.stringify(parsed));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/spotdrill.*clamp|clamp.*spotdrill/i);
  }, 1_800_000);
});
