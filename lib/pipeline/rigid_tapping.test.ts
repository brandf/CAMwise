// v428rigidtapping — rigid tapping cycle for modeled
// threads (Round 59 refill).
//
// Verify-first on base v4 f25ea51f: grep rigid in lib
// finds only rigid-motion geometry — no rigid tapping,
// no tap tool kind, no synchronized feed/pitch cycle.
// A modeled M6x1.0 tap-drill (D5) hole censuses as a
// plain drill (threading unnamed hand-tap work) unless
// thread_milling flies a helical thread-mill pass.
// Distinct from thread milling (helical interpolation
// with a smaller thread mill — never double-flown, and
// tapping does not replace it where that opt-in flies),
// reamerfinish (undersize drill + reamer), spotdrill
// (entry cone before the tap drill — composes),
// peckdrill (deep-hole drill cycle — composes as the
// tap drill), countersink/counterbore (modeled
// finished openings — silent controls). M2: under new
// rigidtapping.fly opt-in only (default off
// byte-identical) with a recorded config/crib tap only
// (tool data never invented, endmill/thread-mill never
// substituted) and a recorded spindle, tap-drill then a
// synchronized tap cycle feed = pitch x spindle with
// measured reversal at thread depth + one pitch;
// bottom side-B ready-flip only, else named not flown.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/rigid_tapping.test.ts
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
  root = mkdtempSync(join(SCRATCH, "rigidtapping-"));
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
    // M6x1.0 tap-drill D5 thru, centre (60,45).
    thru5: () => cutAll([cylZ(60, 45, -1, 2.5, 20)]),
    two5: () => cutAll([cylZ(40, 45, -1, 2.5, 20), cylZ(80, 45, -1, 2.5, 20)]),
    // Blind D5 depth 12 (floor z6).
    blind5: () => cutAll([cylZ(60, 45, 6, 2.5, 13)]),
    bottom5: () => cutAll([cylZ(60, 45, -1, 2.5, 13)]),
    shallow5: () => cutAll([cylZ(60, 45, 15, 2.5, 4)]),
    over6: () => cutAll([cylZ(60, 45, -1, 3, 20)]),
    under4: () => cutAll([cylZ(60, 45, -1, 2, 20)]),
    plain10: () => cutAll([cylZ(60, 45, -1, 5, 20)]),
    edge5: () => cutAll([cylZ(3.5, 45, -1, 2.5, 20)]),
    neighbourBig: () => cutAll([
      cylZ(60, 45, -1, 2.5, 20), cylZ(68, 45, -1, 5, 20),
    ]),
    countersink5: () => cutAll([
      cylZ(60, 45, -1, 2.5, 20), coneZ(60, 45, 16, 2.5, 5.5, 3),
    ]),
    counterbore5: () => cutAll([
      cylZ(60, 45, -1, 2.5, 20), cylZ(60, 45, 15, 5, 4),
    ]),
    pocketHole5: () => cutAll([
      box(35, 25, 12, 85, 65, 19), cylZ(60, 45, 4, 2.5, 9),
    ]),
    noHole: () => plate(),
    bottomSheetPart: () => cutAll(
      [cylZ(60, 50, -1, 2.5, 13), box(105, 10, -1, 130, 35, 4)],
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

const rigidLayers = (man: PartManifest) =>
  man.layers.filter((l) => (l.est as Obj)?.rigidtapping) as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = {
  rigidtapping: {
    fly: true, thread: "M6x1.0",
    tap_dia_mm: 6, tap_pitch_mm: 1, tap_reach_mm: 24,
    spindle_rpm: 500,
  },
};

describe("rigid tapping detection (v428rigidtapping)", () => {
  test("config: rigidtapping.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(FLY, "test") as Obj;
    expect(ok.rigidtapping.fly).toBe(true);
    expect(ok.rigidtapping.thread).toBe("M6x1.0");
    for (const bad of [
      { rigidtapping: { fly: "yes", thread: "M6x1.0" } },
      { rigidtapping: { fly: true } },
      { rigidtapping: { fly: true, thread: "M6" } },
      { rigidtapping: { fly: true, thread: "1/4-20" } },
      // Half-named tap invents tool data.
      { rigidtapping: { fly: true, thread: "M6x1.0", tap_dia_mm: 6 } },
      { rigidtapping: { fly: true, thread: "M6x1.0", tap_dia_mm: -6, tap_pitch_mm: 1, tap_reach_mm: 24 } },
      { rigidtapping: { fly: true, thread: "M6x1.0", spindle_rpm: 0 } },
      { rigidtapping: { fly: true, thread: "M6x1.0", thread_depth_mm: 0 } },
      { rigidtapping: { fly: true, thread: "M6x1.0", bogus: 1 } },
    ]) {
      expect(() => validatePreferences(bad, "test")).toThrow(/rigidtapping/);
    }
    // Crib tap: TAP<dia>P<pitch> + recorded reach.
    const crib = validateToolCrib({
      version: 1,
      tools: [{
        id: "TAP6.00P1.00", kind: "tap", dia_mm: 6,
        native_label: "6mm", pitch_mm: 1, reach_mm: 24,
        feeds: { spindle_rpm: 400 },
      }],
    });
    expect(crib.tools[0]!.kind).toBe("tap");
    expect(() => validateToolCrib({
      version: 1,
      tools: [{
        id: "TAP6.00P1.00", kind: "tap", dia_mm: 6,
        native_label: "6mm", pitch_mm: 1,
      }],
    })).toThrow(/reach/);
  });

  test("default off: tap-drill hole is a plain drill, no rigidtapping named", async () => {
    const { man } = await classify("thru5");
    expect(man.layers.some((l) => l.operation === "drill")).toBe(true);
    expect(rigidLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("rigidtapping"))).toBe(false);
  }, 1_800_000);

  test("opt-in thru hole: tap drill then synchronized tap cycle measured", async () => {
    const { man } = await classify("thru5", FLY);
    const dd = rigidLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("RIGIDTAPPING");
    expect(dd[0]!.operation).toBe("rigidtapping");
    const rec = dd[0]!.est.rigidtapping;
    expect(rec.thread).toBe("M6x1.0");
    expect(rec.major_dia_mm).toBeCloseTo(6, 3);
    expect(rec.pitch_mm).toBeCloseTo(1, 3);
    expect(rec.minor_dia_mm).toBeCloseTo(5, 3);
    expect(rec.hole_dia_mm).toBeCloseTo(5, 3);
    expect(rec.hole_depth_mm).toBeCloseTo(18, 3);
    expect(rec.thread_depth_mm).toBeCloseTo(17, 3);
    expect(rec.reversal_depth_mm).toBeCloseTo(18, 3);
    expect(rec.turns).toBeCloseTo(17, 3);
    expect(rec.tap_dia_mm).toBeCloseTo(6, 3);
    expect(rec.spindle_rpm).toBe(500);
    // Feed/pitch sync: feed = pitch x spindle.
    expect(rec.feed_mm_min).toBeCloseTo(rec.pitch_mm * rec.spindle_rpm, 3);
    expect(rec.feed_mm_min).toBeCloseTo(500, 3);
    expect(rec.through).toBe(true);
    expect(rec.centres_mm).toEqual([[60, 45]]);
    const drill = man.layers.find(
      (l) => l.operation === "drill" && Math.abs((l.diameter ?? 0) - 5) < 0.01) as Obj;
    expect(drill).toBeDefined();
    expect(dd[0]!.depends_on).toBe(drill.layer);
    const flag = flagWith(man, "rigidtapping_detected")!;
    expect(flag).toBeDefined();
    expect(flag.toLowerCase()).toContain("reversal");
    expect(flagWith(man, "rigidtapping_not_flown")).toBeUndefined();
  }, 1_800_000);

  test("blind + two holes measured; spot and peck compose, reamer never double-flies", async () => {
    const blind = await classify("blind5", FLY);
    expect(rigidLayers(blind.man).length).toBe(1);
    const brec = rigidLayers(blind.man)[0]!.est.rigidtapping;
    expect(brec.through).toBe(false);
    expect(brec.thread_depth_mm).toBeCloseTo(10.5, 3);
    expect(brec.reversal_depth_mm).toBeCloseTo(11.5, 3);
    expect(brec.reversal_depth_mm).toBeLessThan(brec.hole_depth_mm);
    const two = await classify("two5", FLY);
    expect(rigidLayers(two.man).length).toBe(1);
    expect(rigidLayers(two.man)[0]!.centres.length).toBe(2);
    expect(rigidLayers(two.man)[0]!.est.rigidtapping.centres_mm.length).toBe(2);
    // Spot (entry prep) composes before the tap drill.
    const spot = await classify("blind5", {
      ...FLY,
      spotdrill: { fly: true, dia_mm: 10, angle_deg: 90 },
    });
    const spotLayer = spot.man.layers.find(
      (l) => (l.est as Obj)?.spotdrill) as Obj;
    expect(spotLayer).toBeDefined();
    const sdrill = spot.man.layers.find(
      (l) => l.operation === "drill") as Obj;
    expect(sdrill.depends_on).toBe(spotLayer.layer);
    expect(rigidLayers(spot.man)[0]!.depends_on).toBe(sdrill.layer);
    // Peck (deep-hole drill cycle) composes as tap drill.
    const peck = await classify("thru5", {
      ...FLY,
      peckdrill: { fly: true, dia_mm: 5 },
    });
    expect(peck.man.layers.some((l) => l.layer.includes("PECKDRILL")))
      .toBe(true);
    expect(rigidLayers(peck.man).length).toBe(1);
    expect(rigidLayers(peck.man)[0]!.depends_on).toContain("PECKDRILL");
    // Reamer on the same hole never double-flies.
    const ream = await classify("blind5", {
      ...FLY,
      reamerfinish: { fly: true, dia_mm: 5 },
    });
    expect(rigidLayers(ream.man).length).toBe(1);
    expect(ream.man.layers.some((l) => (l.est as Obj)?.reamerfinish))
      .toBe(false);
  }, 1_800_000);

  test("crib tap flies; mismatch/no-tap/no-spindle refused by name", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        {
          id: "TAP6.00P1.00", kind: "tap", dia_mm: 6,
          native_label: "6mm", pitch_mm: 1, reach_mm: 24,
          feeds: { spindle_rpm: 400 },
        },
        { id: "EM6.00", kind: "endmill", dia_mm: 6, native_label: "6mm" },
      ],
    });
    const { man } = await classify(
      "thru5",
      { rigidtapping: { fly: true, thread: "M6x1.0" } },
      crib as Obj,
    );
    expect(rigidLayers(man).length).toBe(1);
    const rec = rigidLayers(man)[0]!.est.rigidtapping;
    expect(rec.spindle_rpm).toBe(400);
    expect(rec.feed_mm_min).toBeCloseTo(400, 3);
    expect(flagWith(man, "rigidtapping_detected")).toContain("crib");

    const cases: [string, Obj, Obj | undefined, RegExp][] = [
      // Recorded tap dia does not match the major.
      ["thru5", { rigidtapping: { fly: true, thread: "M6x1.0", tap_dia_mm: 8, tap_pitch_mm: 1, tap_reach_mm: 24, spindle_rpm: 500 } },
        undefined, /tap|match|dia/],
      // Recorded tap pitch mismatch (cross-thread).
      ["thru5", { rigidtapping: { fly: true, thread: "M6x1.0", tap_dia_mm: 6, tap_pitch_mm: 1.25, tap_reach_mm: 24, spindle_rpm: 500 } },
        undefined, /pitch/],
      // Reach short of the reversal depth.
      ["thru5", { rigidtapping: { fly: true, thread: "M6x1.0", tap_dia_mm: 6, tap_pitch_mm: 1, tap_reach_mm: 10, spindle_rpm: 500 } },
        undefined, /reach/],
      // No recorded spindle: feed sync never invented.
      ["thru5", { rigidtapping: { fly: true, thread: "M6x1.0", tap_dia_mm: 6, tap_pitch_mm: 1, tap_reach_mm: 24 } },
        undefined, /spindle|feed/],
      // Spindle out of the rigid band.
      ["thru5", { rigidtapping: { fly: true, thread: "M6x1.0", tap_dia_mm: 6, tap_pitch_mm: 1, tap_reach_mm: 24, spindle_rpm: 10000 } },
        undefined, /spindle|rpm/],
      // No tap at all.
      ["thru5", { rigidtapping: { fly: true, thread: "M6x1.0", spindle_rpm: 500 } },
        undefined, /tap|crib|tool/],
      // Endmill/thread-mill in crib never substituted.
      ["thru5", { rigidtapping: { fly: true, thread: "M6x1.0", spindle_rpm: 500 } },
        validateToolCrib({
          version: 1,
          tools: [
            { id: "EM6.00", kind: "endmill", dia_mm: 6, native_label: "6mm" },
            {
              id: "TM4.00P1.00", kind: "thread-mill", dia_mm: 4,
              native_label: "4mm", pitch_mm: 1, reach_mm: 24,
            },
          ],
        }) as Obj, /tap|crib|tool/],
      // Blind thread depth reversal past the floor.
      ["blind5", { rigidtapping: { fly: true, thread: "M6x1.0", tap_dia_mm: 6, tap_pitch_mm: 1, tap_reach_mm: 24, spindle_rpm: 500, thread_depth_mm: 11.5 } },
        undefined, /floor|reversal|depth/],
    ];
    for (const [name, cfg, crib2, re] of cases) {
      const r = await classify(name, cfg, crib2);
      expect(rigidLayers(r.man)).toEqual([]);
      const flag = flagWith(r.man, "rigidtapping_not_flown")!;
      expect(flag).toBeDefined();
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|hand/);
      expect(r.man.layers.some((l) => l.operation === "drill")).toBe(true);
    }
  }, 1_800_000);

  test("bottom: censused rigidtapping side-B, named not flown in this setup", async () => {
    const { man } = await classify("bottom5", FLY);
    expect(rigidLayers(man)).toEqual([]);
    const bf = (man.bottom_features ?? []).find(
      (f: Obj) => f.type === "drill") as Obj;
    expect(bf).toBeDefined();
    expect(bf.rigidtapping).toBeDefined();
    expect(bf.rigidtapping.edge).toBe("bottom");
    expect(bf.rigidtapping.feed_mm_min).toBeCloseTo(500, 3);
    const flag = flagWith(man, "rigidtapping_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
  }, 1_800_000);

  test("hostile classify: oversize/undersize/shallow/edge/neighbour/pocket named, drill stands", async () => {
    const cases: [string, RegExp][] = [
      ["over6", /oversize/],
      ["under4", /undersize/],
      ["shallow5", /shallow|thread depth/],
      ["edge5", /edge|land|clearance/],
      ["neighbourBig", /neighbour|land|ambiguous/],
      ["pocketHole5", /pocket/],
    ];
    for (const [name, re] of cases) {
      const { man } = await classify(name, FLY);
      expect(rigidLayers(man).length).toBe(0);
      const flag = flagWith(man, "rigidtapping_not_flown");
      if (!flag) {
        throw new Error(
          `hostile case ${name}: no rigidtapping flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|move|hand/);
      expect(man.layers.some((l) => l.operation === "drill")).toBe(true);
    }
  }, 1_800_000);

  test("controls unchanged opt-in, never double-flown", async () => {
    for (const name of ["countersink5", "counterbore5", "plain10", "noHole"]) {
      const { man } = await classify(name, FLY);
      expect(rigidLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("rigidtapping"))).toBe(false);
    }
    // Thread milling flown: tapping does not replace it.
    const tm = await classify("thru5", {
      ...FLY,
      thread_milling: {
        fly: true, thread: "M6x1.0",
        tool_dia_mm: 4, tool_pitch_mm: 1, tool_reach_mm: 24,
      },
    });
    expect(tm.man.layers.some((l) => l.operation === "thread_milling"))
      .toBe(true);
    expect(rigidLayers(tm.man)).toEqual([]);
    expect(tm.man.flags.some((f) => f.includes("rigidtapping"))).toBe(false);
  }, 1_800_000);
});

describe("rigid tapping e2e", () => {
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

  test("top: spot < tap drill < rigid tap < profile, feed sync measured, gcode+sim clean; flag-off plain", async () => {
    const on = await runJob(
      "e2e-top", steps.get("two5")!,
      {
        toolplan: { tool_change_seconds: 120 },
        ...FLY,
        spotdrill: { fly: true, dia_mm: 10, angle_deg: 90 },
      },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planDd = chosen(job).layers.find(
      (l: Obj) => l.layer.includes("RIGIDTAPPING"));
    expect(planDd).toBeDefined();
    expect(planDd.kind).toBe("tap");
    expect(planDd.note.toLowerCase()).toContain("rigid tap");
    expect(planDd.note.toLowerCase()).toContain("reversal");
    for (const p of job.tool_plan.plans) {
      for (const l of p.layers) {
        if (l.layer.includes("RIGIDTAPPING")) expect(l.kind).toBe("tap");
      }
    }
    const ops = job.toolpaths.operations as Obj[];
    const spotIdx = ops.findIndex((o) => o.layer.includes("SPOTDRILL"));
    const drillIdx = ops.findIndex(
      (o) => (o.operation === "drill" || o.operation === "bore") && o.layer.includes("D5.00"));
    const tapIdx = ops.findIndex((o) => o.layer.includes("RIGIDTAPPING"));
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(spotIdx).toBeGreaterThanOrEqual(0);
    expect(drillIdx).toBeGreaterThan(spotIdx);
    expect(tapIdx).toBeGreaterThan(drillIdx);
    expect(profIdx).toBeGreaterThan(tapIdx);
    // Synchronized cycle per hole: feed in to reversal
    // Z 18-18=0 (far face), reverse out above opening;
    // feed = pitch x spindle within rounding.
    const tapOp = ops[tapIdx]!;
    expect(tapOp.spindle_rpm).toBe(500);
    expect(Math.abs(tapOp.feed_mm_s * 60 - 500)).toBeLessThan(1);
    expect(Math.abs(tapOp.plunge_mm_s * 60 - 500)).toBeLessThan(1);
    const feeds = (tapOp.moves as Obj[]).filter((m) => m.t === "feed");
    expect(feeds.length).toBe(4);
    const downZ = feeds.filter((m) => m.z <= 0);
    expect(downZ.length).toBe(2);
    for (const m of downZ) expect(m.z).toBeCloseTo(0, 3);
    expect(tapOp.notes.join(" ").toLowerCase()).toContain("reversal");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `rigidtapping top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
      `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);

    const off = await runJob(
      "e2e-off", steps.get("two5")!,
      { toolplan: { tool_change_seconds: 120 } },
    );
    const offJob = readJob(off.out);
    expect(offJob.layers.some(
      (l: Obj) => (l.est as Obj)?.rigidtapping)).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("rigidtapping")))
      .toBe(false);
  }, 1_800_000);

  test("bottom sheet: side-B tap drill < side-B rigid tap < side-B profile, gcode+sim clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "250x150x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const ops = job.toolpaths.operations as Obj[];
    const tap = ops.find((o) =>
      o.operation === "rigidtapping" && o.side === "B");
    expect(tap).toBeDefined();
    const tapIdx = ops.indexOf(tap!);
    const drillIdx = ops.findIndex(
      (o) => (o.operation === "drill" || o.operation === "bore") &&
        o.side === "B" && o.layer.includes("SIDE_B_DRILL"));
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B");
    expect(drillIdx).toBeGreaterThanOrEqual(0);
    expect(tapIdx).toBeGreaterThan(drillIdx);
    expect(profIdx).toBeGreaterThan(tapIdx);
    expect(tap!.spindle_rpm).toBe(500);
    expect(Math.abs(tap!.feed_mm_s * 60 - 500)).toBeLessThan(1);
    const feeds = (tap!.moves as Obj[]).filter((m) => m.t === "feed");
    expect(feeds.length).toBe(2);
    // Flipped frame: opening at thickness 18, reversal
    // depth 11.5 -> Z 6.5, reverse out to Z 20.
    expect(feeds[0]!.z).toBeCloseTo(6.5, 3);
    expect(feeds[1]!.z).toBeCloseTo(20, 3);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `rigidtapping bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom rigidtapping named, no tap cut side A", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom5")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("rigidtapping"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "rigidtapping" && o.side !== "B")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 1_800_000);

  test("hostile record + overcut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("blind5")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const cutMoves = JSON.parse(pristine) as Obj;
    for (const o of cutMoves.toolpaths.operations) {
      if (!o.layer.includes("RIGIDTAPPING")) continue;
      for (const m of o.moves) if (m.t === "feed" && m.z < 18) m.z -= 3;
    }
    writeFileSync(jobPath, JSON.stringify(cutMoves));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie") ||
      JSON.stringify(simCut).includes("rigidtapping"),
    ).toBe(true);

    for (const patch of [
      { hole_dia_mm: 8 },
      { hole_depth_mm: 6 },
      { tap_dia_mm: 5 },
      { tap_pitch_mm: 1.25 },
      { tap_reach_mm: 5 },
      { spindle_rpm: 1000 },
      { feed_mm_min: 250 },
      { reversal_depth_mm: 12 },
      { thread_depth_mm: 12 },
      { centres_mm: [[20, 45]] },
      { through: true },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find(
          (l: Obj) => (l.est as Obj)?.rigidtapping).est.rigidtapping,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      try {
        await cmdToolpaths(ctx, { job_dir: out });
        throw new Error(
          `hostile patch ${JSON.stringify(patch)} did not refuse`);
      } catch (e) {
        expect(String(e)).toMatch(/rigidtapping/);
      }
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("rigidtapping");
    }
    writeFileSync(jobPath, pristine);
  }, 1_800_000);

  test("clamp over hole: generator refuses by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("blind5")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const parsed = JSON.parse(readFileSync(jobPath, "utf-8")) as Obj;
    const dd = parsed.layers.find((l: Obj) => (l.est as Obj)?.rigidtapping);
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
      .rejects.toThrow(/rigidtapping.*clamp|clamp.*rigidtapping/i);
  }, 1_800_000);
});
