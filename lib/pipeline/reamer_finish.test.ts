// v428reamerfinish — precision reaming after drill
// (Round 58 refill).
//
// Verify-first on base v4 46692540: no reamer/reaming
// anywhere (grep ream in lib: only "stream" hits).
// Holes drill at final dia and are left as-drilled —
// size/finish unmeasured against a fit tolerance.
// Distinct from spotdrill (entry prep cone before the
// drill), peckdrill (deep-hole drill cycle),
// thread milling (modeled thread), and helicalbore
// (endmill interpolation of a 12..20 bore): a reamer
// finish drills UNDERSIZE leaving a measured radial
// stock allowance, then a recorded reamer of exactly
// the hole dia flies the finish pass, only under
// opt-in reamerfinish.fly (default off
// byte-identical) with a recorded config/crib reamer
// (tool data never invented, endmill/drill never
// substituted). Spot may precede (entry prep is not
// replaced); countersink/counterbore/thread/peck-
// flown/helical/bore controls unchanged, never
// double-flown. Bottom hole side-B ready-flip only,
// else named not flown.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/reamer_finish.test.ts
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
  root = mkdtempSync(join(SCRATCH, "reamerfinish-"));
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
    bottom: () => cutAll([cylZ(60, 45, -1, 3, 13)]),
    neighbour: () => cutAll([cylZ(56, 45, 6, 3, 13), cylZ(64, 45, 6, 3, 13)]),
    edgeClose: () => cutAll([cylZ(4, 45, 6, 3, 13)]),
    shallow: () => cutAll([cylZ(60, 45, 15.5, 3, 3.5)]),
    // Deep D4 depth16 (ratio 4): peck territory.
    deepPeck: () => cutAll([cylZ(60, 45, 2, 2, 17)]),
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

const reamerLayers = (man: PartManifest) =>
  man.layers.filter((l) => (l.est as Obj)?.reamerfinish) as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = {
  reamerfinish: { fly: true, dia_mm: 6 },
};

describe("reamer finish detection (v428reamerfinish)", () => {
  test("config: reamerfinish.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(FLY, "test") as Obj;
    expect(ok.reamerfinish.fly).toBe(true);
    expect(() =>
      validatePreferences({ reamerfinish: { fly: "yes" } }, "test"),
    ).toThrow(/reamerfinish/);
    expect(() =>
      validatePreferences({ reamerfinish: { fly: true, dia_mm: -6 } }, "test"),
    ).toThrow(/reamerfinish/);
    expect(() =>
      validatePreferences(
        { reamerfinish: { fly: true, drill_dia_mm: 0 } }, "test"),
    ).toThrow(/reamerfinish/);
    expect(() =>
      validatePreferences(
        { reamerfinish: { fly: true, ball_dia_mm: 6 } }, "test"),
    ).toThrow(/reamerfinish/);
  });

  test("default off: plain drill census, no reamerfinish named", async () => {
    const { man } = await classify("plain");
    expect(man.layers.map((l) => l.layer)).toContain("DRILL_D6.00_D12.00");
    expect(reamerLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("reamerfinish"))).toBe(false);
  }, 1_800_000);

  test("opt-in plain hole: undersize drill then measured reamer", async () => {
    const { man } = await classify("plain", FLY);
    const dd = reamerLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("REAMERFINISH");
    expect(dd[0]!.operation).toBe("reamerfinish");
    const rec = dd[0]!.est.reamerfinish;
    expect(rec.hole_dia_mm).toBeCloseTo(6, 3);
    expect(rec.hole_depth_mm).toBeCloseTo(12, 3);
    expect(rec.reamer_dia_mm).toBeCloseTo(6, 3);
    expect(rec.drill_dia_mm).toBeCloseTo(5.7, 3);
    expect(rec.radial_stock_mm).toBeCloseTo(0.15, 3);
    expect(rec.through).toBe(false);
    expect(rec.centres_mm).toEqual([[60, 45]]);
    // Drill is undersize and the reamer depends on it;
    // no full-dia drill remains.
    const drill = man.layers.find(
      (l) => l.layer === "DRILL_D5.70_D12.00") as Obj;
    expect(drill).toBeDefined();
    expect(drill.diameter).toBeCloseTo(5.7, 3);
    expect(dd[0]!.depends_on).toBe(drill.layer);
    expect(man.layers.some((l) => l.layer === "DRILL_D6.00_D12.00"))
      .toBe(false);
    const flag = flagWith(man, "reamerfinish_detected")!;
    expect(flag).toBeDefined();
    expect(flag.toLowerCase()).toContain("stock");
    expect(flagWith(man, "reamerfinish_not_flown")).toBeUndefined();
  }, 1_800_000);

  test("thru + two + pocket-floor holes measured; spot composes before drill", async () => {
    const thru = await classify("thru", FLY);
    expect(reamerLayers(thru.man).length).toBe(1);
    expect(reamerLayers(thru.man)[0]!.est.reamerfinish.through).toBe(true);
    expect(reamerLayers(thru.man)[0]!.est.reamerfinish.hole_depth_mm)
      .toBeCloseTo(18, 3);
    const two = await classify("two", FLY);
    expect(reamerLayers(two.man).length).toBe(1);
    expect(reamerLayers(two.man)[0]!.centres.length).toBe(2);
    expect(reamerLayers(two.man)[0]!.est.reamerfinish.centres_mm.length)
      .toBe(2);
    const pk = await classify("pocketHole", FLY);
    expect(reamerLayers(pk.man).length).toBe(1);
    expect(reamerLayers(pk.man)[0]!.est.reamerfinish.start_depth_mm)
      .toBeCloseTo(6, 3);
    expect(reamerLayers(pk.man)[0]!.est.reamerfinish.hole_depth_mm)
      .toBeCloseTo(8, 3);
    // Spot (entry prep) + reamer (finish) compose:
    // spot layer, undersize drill depends on spot,
    // reamer depends on drill. Neither replaces other.
    const both = await classify("plain", {
      ...FLY,
      spotdrill: { fly: true, dia_mm: 10, angle_deg: 90 },
    });
    const spot = both.man.layers.find(
      (l) => (l.est as Obj)?.spotdrill) as Obj;
    expect(spot).toBeDefined();
    const drill = both.man.layers.find(
      (l) => l.layer === "DRILL_D5.70_D12.00") as Obj;
    expect(drill.depends_on).toBe(spot.layer);
    expect(reamerLayers(both.man)[0]!.depends_on).toBe(drill.layer);
  }, 1_800_000);

  test("crib reamer flies; mismatch/allowance/no-tool refused", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "RM6.00", kind: "reamer", dia_mm: 6, native_label: "6mm" },
        { id: "EM6.00", kind: "endmill", dia_mm: 6, native_label: "6mm" },
      ],
    });
    const { man } = await classify(
      "plain", { reamerfinish: { fly: true } }, crib as Obj);
    expect(reamerLayers(man).length).toBe(1);
    const rec = reamerLayers(man)[0]!.est.reamerfinish;
    expect(rec.reamer_dia_mm).toBeCloseTo(6, 3);
    expect(flagWith(man, "reamerfinish_detected")).toContain("crib");

    const cases: [Obj, Obj | undefined, RegExp][] = [
      // Recorded reamer does not match the hole dia.
      [{ reamerfinish: { fly: true, dia_mm: 8 } },
        undefined, /reamer|match|dia/],
      // Allowance too small: drill at final dia leaves
      // no stock to ream.
      [{ reamerfinish: { fly: true, dia_mm: 6, drill_dia_mm: 6 } },
        undefined, /stock|allowance|drill/],
      // Allowance too large for a finish pass.
      [{ reamerfinish: { fly: true, dia_mm: 6, drill_dia_mm: 5 } },
        undefined, /stock|allowance|drill/],
      // Recorded radial stock out of band.
      [{ reamerfinish: { fly: true, dia_mm: 6, stock_mm: 0.01 } },
        undefined, /stock|allowance/],
      // Drill + stock recorded inconsistently.
      [{ reamerfinish: { fly: true, dia_mm: 6, drill_dia_mm: 5.7, stock_mm: 0.3 } },
        undefined, /stock|drill|inconsistent|ambiguous/],
      // Endmill/drill in crib never substituted.
      [{ reamerfinish: { fly: true } },
        validateToolCrib({
          version: 1,
          tools: [
            { id: "EM6.00", kind: "endmill", dia_mm: 6, native_label: "6mm" },
            { id: "D6.00", kind: "drill", dia_mm: 6, native_label: "6mm" },
          ],
        }) as Obj, /reamer|crib|tool/],
    ];
    for (const [cfg, crib2, re] of cases) {
      const r = await classify("plain", cfg, crib2);
      expect(reamerLayers(r.man)).toEqual([]);
      const flag = flagWith(r.man, "reamerfinish_not_flown")!;
      expect(flag).toBeDefined();
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|hand/);
      // Plain full-dia drill stands on refusal.
      expect(r.man.layers.some((l) => l.layer === "DRILL_D6.00_D12.00"))
        .toBe(true);
    }
  }, 1_800_000);

  test("bottom: censused reamerfinish side-B, named not flown in this setup", async () => {
    const { man } = await classify("bottom", FLY);
    expect(reamerLayers(man)).toEqual([]);
    const bf = (man.bottom_features ?? []).find(
      (f: Obj) => f.type === "drill") as Obj;
    expect(bf).toBeDefined();
    expect(bf.reamerfinish).toBeDefined();
    expect(bf.reamerfinish.edge).toBe("bottom");
    expect(bf.reamerfinish.drill_dia_mm).toBeCloseTo(5.7, 3);
    const flag = flagWith(man, "reamerfinish_detected")!;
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
      expect(reamerLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("reamerfinish_not_flown") ||
        f.includes("reamerfinish_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name}: no reamerfinish flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|move|hand/);
      expect(man.layers.some((l) => l.operation === "drill")).toBe(true);
    }
  }, 1_800_000);

  test("controls unchanged opt-in, no reamerfinish flag/layer, never double-flown", async () => {
    for (const name of ["countersink", "counterbore", "boreHole", "noHole"]) {
      const { man } = await classify(name, FLY);
      expect(reamerLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("reamerfinish"))).toBe(false);
    }
    // Peck-flown deep hole: peck stands, reamer silent.
    const peck = await classify("deepPeck", {
      peckdrill: { fly: true, dia_mm: 4 },
      reamerfinish: { fly: true, dia_mm: 4 },
    });
    expect(peck.man.layers.some((l) => l.layer.includes("PECKDRILL")))
      .toBe(true);
    expect(reamerLayers(peck.man)).toEqual([]);
    expect(peck.man.flags.some((f) => f.includes("reamerfinish")))
      .toBe(false);
    // Helical-flown bore: helical stands, reamer silent.
    const hb = await classify("boreHole", {
      helicalbore: { fly: true, dia_mm: 6 },
      reamerfinish: { fly: true, dia_mm: 16 },
    });
    expect(hb.man.layers.some((l) => l.layer.includes("HELICALBORE")))
      .toBe(true);
    expect(reamerLayers(hb.man)).toEqual([]);
    expect(hb.man.flags.some((f) => f.includes("reamerfinish"))).toBe(false);
  }, 1_800_000);
});

describe("reamer finish e2e", () => {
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

  test("top: spot < undersize drill < reamer < profile, gcode+sim clean; flag-off plain", async () => {
    const on = await runJob(
      "e2e-top", steps.get("two")!,
      {
        toolplan: { tool_change_seconds: 120 },
        ...FLY,
        spotdrill: { fly: true, dia_mm: 10, angle_deg: 90 },
      },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planDd = chosen(job).layers.find(
      (l: Obj) => l.layer.includes("REAMERFINISH"));
    expect(planDd).toBeDefined();
    expect(planDd.kind).toBe("reamer");
    expect(planDd.note.toLowerCase()).toContain("reamer");
    expect(planDd.note.toLowerCase()).toContain("stock");
    for (const p of job.tool_plan.plans) {
      for (const l of p.layers) {
        if (l.layer.includes("REAMERFINISH")) expect(l.kind).toBe("reamer");
      }
    }
    const ops = job.toolpaths.operations as Obj[];
    const spotIdx = ops.findIndex((o) => o.layer.includes("SPOTDRILL"));
    const drillIdx = ops.findIndex((o) => o.layer === "DRILL_D5.70_D12.00");
    const reamerIdx = ops.findIndex((o) => o.layer.includes("REAMERFINISH"));
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(spotIdx).toBeGreaterThanOrEqual(0);
    expect(drillIdx).toBeGreaterThan(spotIdx);
    expect(reamerIdx).toBeGreaterThan(drillIdx);
    expect(profIdx).toBeGreaterThan(reamerIdx);
    // One reamer plunge per hole to the measured floor
    // opening(18)-12=6; undersize drill same floor.
    const feeds = (ops[reamerIdx]!.moves as Obj[])
      .filter((m) => m.t === "feed");
    expect(feeds.length).toBe(2);
    for (const m of feeds) expect(m.z).toBeCloseTo(6, 3);
    expect(ops[reamerIdx]!.notes.join(" ").toLowerCase()).toContain("stock");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `reamerfinish top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
      (l: Obj) => (l.est as Obj)?.reamerfinish)).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("reamerfinish")))
      .toBe(false);
    expect(offJob.layers.some((l: Obj) => l.layer === "DRILL_D6.00_D12.00"))
      .toBe(true);
  }, 1_800_000);

  test("bottom sheet: side-B undersize drill < side-B reamer < side-B profile, gcode+sim clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      {
        toolplan: { tool_change_seconds: 120 },
        reamerfinish: { fly: true, dia_mm: 6 },
      },
      "250x150x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const ops = job.toolpaths.operations as Obj[];
    const reamer = ops.find((o) =>
      o.operation === "reamerfinish" && o.side === "B");
    expect(reamer).toBeDefined();
    const reamerIdx = ops.indexOf(reamer!);
    const drillIdx = ops.findIndex(
      (o) => (o.operation === "drill" || o.operation === "bore") &&
        o.side === "B" && o.layer.includes("SIDE_B_DRILL"));
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B");
    expect(drillIdx).toBeGreaterThanOrEqual(0);
    expect(reamerIdx).toBeGreaterThan(drillIdx);
    expect(profIdx).toBeGreaterThan(reamerIdx);
    const feeds = (reamer!.moves as Obj[]).filter((m) => m.t === "feed");
    expect(feeds.length).toBe(1);
    // Flipped frame: opening at thickness 18, floor 6.
    expect(feeds[0]!.z).toBeCloseTo(6, 3);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `reamerfinish bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom reamerfinish named, no reamer cut side A", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("reamerfinish"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "reamerfinish" && o.side !== "B")).toBe(false);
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
      if (!o.layer.includes("REAMERFINISH")) continue;
      for (const m of o.moves) if (m.t === "feed") m.z -= 3;
    }
    writeFileSync(jobPath, JSON.stringify(cutMoves));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie") ||
      JSON.stringify(simCut).includes("reamerfinish"),
    ).toBe(true);

    for (const patch of [
      { hole_dia_mm: 8 },
      { hole_depth_mm: 6 },
      { drill_dia_mm: 6 },
      { drill_dia_mm: 5 },
      { reamer_dia_mm: 5.7 },
      { radial_stock_mm: 0.4 },
      { centres_mm: [[20, 45]] },
      { through: true },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find(
          (l: Obj) => (l.est as Obj)?.reamerfinish).est.reamerfinish,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      try {
        await cmdToolpaths(ctx, { job_dir: out });
        throw new Error(
          `hostile patch ${JSON.stringify(patch)} did not refuse`);
      } catch (e) {
        expect(String(e)).toMatch(/reamerfinish/);
      }
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("reamerfinish");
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
    const dd = parsed.layers.find((l: Obj) => (l.est as Obj)?.reamerfinish);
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
      .rejects.toThrow(/reamerfinish.*clamp|clamp.*reamerfinish/i);
  }, 1_800_000);
});
