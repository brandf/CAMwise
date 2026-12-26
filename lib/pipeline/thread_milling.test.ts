// v428threadmilling — internal thread milling, flown
// opt-in only.
//
// Verify-first on base v4 e3ede292 (probe below,
// TMPDIR=tmp-scratch, node_modules copied from
// facewireanchor sibling, never bun install; raw-kernel
// fixtures, plate 100x60x12):
// - thru D5 hole (M6x1.0 tap-drill dia): DRILL_D5.00_THRU
//   + PROFILE_THRU, flags [] post [] — threading is
//   unnamed hand-tap work, no thread in plan/setup.
// - blind D5 depth 9, D6 (major dia), D4, countersunk
//   D5: same drill-only silence (countersink post only
//   for the cone).
// - thread_milling config key: unknown-key refusal.
//
// Slice shape (M2): opt-in ONLY (config thread_milling
// {fly, thread:"M6x1.0", tool_dia_mm?, tool_pitch_mm?,
// tool_reach_mm?, thread_depth_mm?, hole_tolerance_mm?},
// default off byte-identical). The classifier censuses
// vertical holes from the solid (dia/depth/thru-blind/
// axis); a hole whose dia matches the thread tap-drill
// (major - pitch) within tolerance flies as a
// THREAD_MILLING layer only with a recorded config/crib
// thread mill (kind "thread-mill", TM<dia>P<pitch> +
// reach_mm) whose pitch matches, dia enters the hole,
// and reach covers the envelope bottom — tool data
// never invented. Generator: descend on axis, radial
// lead-in, helical interpolation one pitch/rev from one
// pitch below the thread bottom (runout) to one pitch
// above the thread top, radial lead-out; after drill
// (and countersink), before profile. A countersink on
// the same hole starts the thread where the cone dia
// reaches the major — the cone is never double-flown.
// No/mismatched tool, undersize/oversize hole, shallow
// blind hole, blind hole without runout clearance,
// counterbore/pocket-floor opening (bottom opening:
// v428bottomthreadmilling side-B), profile-edge
// clearance: thread_milling_not_flown named with binding
// reason + remedy, drill-only output stands. Sim
// design/envelope declares exactly the validated
// helical groove envelope (disc to major dia down to
// the runout bottom); a hostile over-deep/over-wide
// record drops and sim fails by name, undeclared
// overcut still gouge/oopsie.
//
// E2E LEG: threaded plate -> plan (THREAD layer named
// thread/tool/passes) -> toolpaths (drill < thread <
// profile, helical arcs pitch/rev, orbit reaches major
// radius) -> gcode verified -> sim ok gouge 0
// failed_probes 0 oopsie 0; flag-off byte-identical
// layers/flags, drill-only control unchanged.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/thread_milling.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync,
  writeFileSync,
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
  cmdGcode, cmdSim, cmdPlan, cmdToolpaths, type CmdCtx,
} from "../app/commands.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";
import type { ShapeHandle } from "../kernel/index.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
type Obj = Record<string, any>;

let root = "";
const steps = new Map<string, string>();
let kernel: Kernel;
const teardown = createKernelTeardown();

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "threadmilling-"));
  kernel = await createKernel();
  const raw = kernel.raw;
  const plate = () =>
    raw.makeBoxFromCorners({ x: 0, y: 0, z: 0 }, { x: 100, y: 60, z: 12 });
  const cyl = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const cone = (
    cx: number, cy: number, z: number, r1: number, r2: number, h: number,
  ) => raw.translate(raw.makeCone(r1, r2, h), cx, cy, z);
  const cutAll = (cutters: ShapeHandle[]) => {
    let p = plate();
    for (const c of cutters) p = raw.getSubShapes(raw.cut(p, c), "solid")[0]!;
    return p;
  };
  const variants: Record<string, () => ShapeHandle> = {
    // M6x1.0 tap-drill D5 thru.
    thru5: () => cutAll([cyl(50, 30, -1, 2.5, 14)]),
    // Two tap-drill holes.
    two5: () => cutAll([cyl(30, 30, -1, 2.5, 14), cyl(70, 30, -1, 2.5, 14)]),
    // Blind D5 depth 9 (floor z3).
    blind5: () => cutAll([cyl(50, 30, 3, 2.5, 10)]),
    // Blind D5 depth 3 — too shallow for M6x1.0.
    shallow5: () => cutAll([cyl(50, 30, 9, 2.5, 4)]),
    // Major dia D6 / undersize D4 / unrelated D10.
    over6: () => cutAll([cyl(50, 30, -1, 3, 14)]),
    under4: () => cutAll([cyl(50, 30, -1, 2, 14)]),
    plain10: () => cutAll([cyl(50, 30, -1, 5, 14)]),
    // D5 under a 90 deg countersink cone top D9 depth 2.
    csink5: () => cutAll([cyl(50, 30, -1, 2.5, 14), cone(50, 30, 10, 2.5, 5.5, 3)]),
    // D5 under a D10 counterbore depth 3.
    cbore5: () => cutAll([cyl(50, 30, -1, 2.5, 14), cyl(50, 30, 9, 5, 4)]),
    // Tap hole 2.8 mm from the west edge: major disc
    // (R3) crosses the profile outline.
    edge5: () => cutAll([cyl(2.8, 30, -1, 2.5, 14)]),
    // Blind D5 opening on the bottom face, depth 9.
    bottom5: () => cutAll([cyl(50, 30, -1, 2.5, 10)]),
  };
  for (const [name, build] of Object.entries(variants)) {
    const step = join(root, `${name}.step`);
    writeFileSync(step, raw.exportStep(build()));
    steps.set(name, step);
  }
}, 120_000);

afterAll(() => {
  teardown.dispose(kernel);
  if (root) rmSync(root, { recursive: true, force: true });
});

let clsSeq = 0;
async function classify(
  name: string,
  configFile?: Obj,
  toolCrib?: Obj,
): Promise<{ man: PartManifest; dxfs: Map<string, unknown[]> }> {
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
  return { man: res.parts[0]!, dxfs: res.dxfs[0]! as Map<string, unknown[]> };
}

const layerNames = (man: PartManifest) => man.layers.map((l) => l.layer);
const tmLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "thread_milling") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));

const FLY = {
  thread_milling: {
    fly: true, thread: "M6x1.0",
    tool_dia_mm: 4, tool_pitch_mm: 1, tool_reach_mm: 16,
  },
};

async function runJob(name: string, stepName: string, cfg: Obj) {
  const cfgPath = join(root, `${name}-config.json`);
  writeFileSync(cfgPath, JSON.stringify(cfg));
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const out = join(root, name);
  const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
  await cmdPlan(ctx, { step: steps.get(stepName)!, out, mode: "full" });
  await cmdToolpaths(ctx, { job_dir: out });
  const job = JSON.parse(readFileSync(join(out, "job.json"), "utf-8")) as Obj;
  return { out, job, ctx };
}
const chosenLayers = (job: Obj): Obj[] =>
  job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen).layers;

describe("thread milling census (v428threadmilling)", () => {
  test("config: thread_milling validates; hostile spec/tool values refuse by name", () => {
    const ok = validatePreferences(FLY, "test") as Obj;
    expect(ok.thread_milling.thread).toBe("M6x1.0");
    for (const bad of [
      { thread_milling: { fly: "yes", thread: "M6x1.0" } },
      { thread_milling: { fly: true } },
      { thread_milling: { fly: true, thread: "M6" } },
      { thread_milling: { fly: true, thread: "1/4-20" } },
      { thread_milling: { fly: true, thread: "M6x0" } },
      { thread_milling: { fly: true, thread: "M6x7" } },
      { thread_milling: { fly: true, thread: "M0.5x1.0" } },
      // Half-named tool invents tool data.
      { thread_milling: { fly: true, thread: "M6x1.0", tool_dia_mm: 4 } },
      { thread_milling: { fly: true, thread: "M6x1.0", tool_dia_mm: -4, tool_pitch_mm: 1, tool_reach_mm: 16 } },
      { thread_milling: { fly: true, thread: "M6x1.0", thread_depth_mm: 0 } },
      { thread_milling: { fly: true, thread: "M6x1.0", bogus: 1 } },
    ]) {
      expect(() => validatePreferences(bad, "test")).toThrow(/thread_milling/);
    }
    // Crib thread mill: TM<dia>P<pitch> + recorded reach.
    const crib = validateToolCrib({
      version: 1,
      tools: [{
        id: "TM4.00P1.00", kind: "thread-mill", dia_mm: 4,
        native_label: "4.00 mm", pitch_mm: 1, reach_mm: 16,
      }],
    });
    expect(crib.tools[0]!.kind).toBe("thread-mill");
    expect(() => validateToolCrib({
      version: 1,
      tools: [{
        id: "TM4.00P1.00", kind: "thread-mill", dia_mm: 4,
        native_label: "4.00 mm", pitch_mm: 1,
      }],
    })).toThrow(/reach/);
    expect(() => validateToolCrib({
      version: 1,
      tools: [{
        id: "TM4.00P1.00", kind: "thread-mill", dia_mm: 4,
        native_label: "4.00 mm", pitch_mm: 1.25, reach_mm: 16,
      }],
    })).toThrow(/pitch/);
  });

  test("default off: base classification byte-identical, threading unnamed", async () => {
    const { man } = await classify("thru5");
    expect(layerNames(man)).toEqual(["DRILL_D5.00_THRU", "PROFILE_THRU"]);
    expect(man.flags).toEqual([]);
    expect(man.post_process).toEqual([]);
    const blind = await classify("blind5");
    expect(layerNames(blind.man)).toContain("DRILL_D5.00_D9.00");
    expect(blind.man.flags.some((f) => f.includes("thread"))).toBe(false);
  }, 60_000);

  test("opt-in + config tool: thru hole censused, THREAD layer measured + named", async () => {
    const { man, dxfs } = await classify("thru5", FLY);
    const tm = tmLayers(man);
    expect(tm.length).toBe(1);
    expect(tm[0]!.layer).toContain("THREAD");
    expect(tm[0]!.centres).toEqual([[50, 30]]);
    const rec = tm[0]!.est.thread_milling;
    expect(rec.thread).toBe("M6x1.0");
    expect(rec.major_dia_mm).toBeCloseTo(6, 3);
    expect(rec.pitch_mm).toBeCloseTo(1, 3);
    expect(rec.minor_dia_mm).toBeCloseTo(5, 3);
    expect(rec.hole_dia_mm).toBeCloseTo(5, 3);
    expect(rec.hole_kind).toBe("thru");
    expect(rec.hole_depth_mm).toBeCloseTo(12, 3);
    expect(rec.thread_depth_mm).toBeCloseTo(12, 3);
    expect(rec.tool_dia_mm).toBeCloseTo(4, 3);
    expect(rec.tool_pitch_mm).toBeCloseTo(1, 3);
    expect(rec.tool_reach_mm).toBeCloseTo(16, 3);
    expect(rec.turns).toBeGreaterThanOrEqual(12);
    expect(dxfs.has(tm[0]!.layer)).toBe(true);
    const flag = flagWith(man, "thread_milling_detected");
    expect(flag).toBeDefined();
    expect(flag).toContain("M6x1.0");
    expect(layerNames(man)).toContain("DRILL_D5.00_THRU");
  }, 60_000);

  test("blind hole: thread depth leaves runout clearance above the floor", async () => {
    const { man } = await classify("blind5", FLY);
    const tm = tmLayers(man);
    expect(tm.length).toBe(1);
    const rec = tm[0]!.est.thread_milling;
    expect(rec.hole_kind).toBe("blind");
    expect(rec.hole_depth_mm).toBeCloseTo(9, 3);
    // Depth + one pitch runout + margin stays off floor.
    expect(rec.thread_depth_mm).toBeLessThan(9 - 1);
    expect(rec.thread_depth_mm).toBeGreaterThanOrEqual(2);
    expect(flagWith(man, "thread_milling_detected")).toContain("blind");
  }, 60_000);

  test("two holes merge into one layer, both centres named", async () => {
    const { man } = await classify("two5", FLY);
    const tm = tmLayers(man);
    expect(tm.length).toBe(1);
    expect(tm[0]!.centres).toEqual([[30, 30], [70, 30]]);
  }, 60_000);

  test("crib thread mill flies without config tool data", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "TM4.00P1.00", kind: "thread-mill", dia_mm: 4,
          native_label: "4.00 mm", pitch_mm: 1, reach_mm: 16,
        },
      ],
    });
    const { man } = await classify(
      "thru5",
      { thread_milling: { fly: true, thread: "M6x1.0" } },
      crib as Obj,
    );
    expect(tmLayers(man).length).toBe(1);
    expect(flagWith(man, "thread_milling_detected")).toContain("crib");
  }, 60_000);

  test("no tool / pitch mismatch / tool cannot enter / reach short: NOT FLOWN named", async () => {
    const cases: [Obj, RegExp][] = [
      [{ thread_milling: { fly: true, thread: "M6x1.0" } }, /tool|crib/],
      [{
        thread_milling: {
          fly: true, thread: "M6x1.0",
          tool_dia_mm: 4, tool_pitch_mm: 1.25, tool_reach_mm: 16,
        },
      }, /pitch/],
      [{
        thread_milling: {
          fly: true, thread: "M6x1.0",
          tool_dia_mm: 5.5, tool_pitch_mm: 1, tool_reach_mm: 16,
        },
      }, /enter|hole|diameter|dia/],
      [{
        thread_milling: {
          fly: true, thread: "M6x1.0",
          tool_dia_mm: 4, tool_pitch_mm: 1, tool_reach_mm: 8,
        },
      }, /reach/],
    ];
    for (const [cfg, re] of cases) {
      const { man } = await classify("thru5", cfg);
      expect(tmLayers(man).length).toBe(0);
      const flag = flagWith(man, "thread_milling_not_flown");
      expect(flag).toBeDefined();
      expect(flag!.toLowerCase()).toMatch(re);
      expect(layerNames(man)).toContain("DRILL_D5.00_THRU");
    }
  }, 120_000);

  test("oversize/undersize/shallow/edge: NOT FLOWN named, unrelated untouched; counterbore + bottom fly", async () => {
    const cases: [string, RegExp][] = [
      ["over6", /oversize|major|too (large|big)/],
      ["under4", /undersize|tap|too small/],
      ["shallow5", /shallow|depth/],
      ["edge5", /edge|clearance|profile|wall/],
    ];
    for (const [name, re] of cases) {
      const { man } = await classify(name, FLY);
      expect(tmLayers(man).length).toBe(0);
      const flag = flagWith(man, "thread_milling_not_flown");
      expect(flag).toBeDefined();
      expect(flag!.toLowerCase()).toMatch(re);
    }
    // Bottom opening (v428bottomthreadmilling): flies
    // as a side-B layer, never top, never not-flown.
    const bottom = await classify("bottom5", FLY);
    expect(tmLayers(bottom.man).length).toBe(1);
    expect(tmLayers(bottom.man)[0]!.layer).toContain("THREAD_SIDE_B");
    expect(tmLayers(bottom.man)[0]!.est.thread_milling.edge).toBe("bottom");
    // Counterbore over thread (v428counterborethread):
    // flies from the counterbore floor, never not-flown.
    const cbore = await classify("cbore5", FLY);
    expect(tmLayers(cbore.man).length).toBe(1);
    expect(tmLayers(cbore.man)[0]!.layer).toContain("THREAD_CBORE");
    expect(tmLayers(cbore.man)[0]!.est.thread_milling.counterbore_dia_mm)
      .toBeCloseTo(10, 3);
    const plain = await classify("plain10", FLY);
    expect(tmLayers(plain.man).length).toBe(0);
    expect(plain.man.flags.some((f) => f.includes("thread_milling"))).toBe(false);
  }, 180_000);

  test("named thread depth past blind clearance: NOT FLOWN named", async () => {
    const { man } = await classify("blind5", {
      thread_milling: { ...FLY.thread_milling, thread_depth_mm: 8.5 },
    });
    expect(tmLayers(man).length).toBe(0);
    const flag = flagWith(man, "thread_milling_not_flown");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/clearance|floor|depth/);
  }, 60_000);

  test("countersink same hole: thread starts below cone, cone never double-flown", async () => {
    const cfg = {
      ...FLY,
      countersink: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 12.7 },
    };
    const { man } = await classify("csink5", cfg);
    const tm = tmLayers(man);
    expect(tm.length).toBe(1);
    const rec = tm[0]!.est.thread_milling;
    // Cone D9 depth 2 at 90 deg reaches major D6 at
    // depth 1.5 — thread top sits there, not at the face.
    expect(rec.start_depth_mm).toBeCloseTo(1.5, 2);
    expect(man.layers.filter((l) => l.operation === "countersink").length).toBe(1);
    expect(flagWith(man, "thread_milling_detected")!.toLowerCase())
      .toContain("countersink");
  }, 60_000);
});

describe("thread milling e2e (plate -> plan -> toolpaths -> gcode -> sim)", () => {
  test(
    "flown: drill < thread < profile, helical pitch/rev to major, sim clean; flag-off drill-only",
    async () => {
      const base = { toolplan: { tool_change_seconds: 120 } };
      const on = await runJob("e2e-on", "thru5", { ...base, ...FLY });
      const off = await runJob("e2e-off", "thru5", base);

      const tm = on.job.layers.find((l: Obj) => l.operation === "thread_milling");
      expect(tm).toBeDefined();
      expect(
        on.job.flags.some((f: string) => f.includes("thread_milling_detected")),
      ).toBe(true);
      const planTm = chosenLayers(on.job)
        .find((l: Obj) => l.operation === "thread_milling");
      expect(planTm).toBeDefined();
      expect(planTm!.kind).toBe("thread-mill");
      expect(planTm!.note).toContain("M6x1.0");
      const tool = on.job.tool_plan.plans
        .find((p: Obj) => p.id === on.job.tool_plan.chosen)
        .tools.find((t: Obj) => t.id === planTm!.tool_id);
      expect(tool.kind).toBe("thread-mill");
      expect(tool.pitch_mm).toBeCloseTo(1, 3);
      expect(tool.reach_mm).toBeCloseTo(16, 3);

      const ops = on.job.toolpaths.operations as Obj[];
      const drillIdx = ops.findIndex((o) => o.operation === "drill");
      const tmIdx = ops.findIndex((o) => o.operation === "thread_milling");
      const profIdx = ops.findIndex((o) => o.operation === "profile");
      expect(tmIdx).toBeGreaterThan(drillIdx);
      expect(tmIdx).toBeLessThan(profIdx);
      // Helical geometry: arc moves orbit the hole axis
      // at (major - tool dia)/2 = 1 mm, rising one pitch
      // per revolution, tool edge reaching major radius.
      const moves = ops[tmIdx]!.moves as Obj[];
      const arcs = moves.filter((m) => m.t === "arc");
      expect(arcs.length).toBeGreaterThanOrEqual(24);
      let prev = moves[moves.indexOf(arcs[0]) - 1];
      let rise = 0;
      for (const a of arcs) {
        const cx = prev.x + a.i;
        const cy = prev.y + a.j;
        expect(cx).toBeCloseTo(50, 2);
        expect(cy).toBeCloseTo(30, 2);
        expect(Math.hypot(prev.x - cx, prev.y - cy)).toBeCloseTo(1, 2);
        rise += a.z - prev.z;
        prev = a;
      }
      expect(rise).toBeCloseTo(13, 1); // depth 12 + top runout pitch; bottom runout clamps at the part bottom (stock bottom), never below
      expect(ops[tmIdx]!.notes.join(" ")).toContain("M6x1.0");

      await cmdSim(on.ctx, { job_dir: on.out, verify: true });
      await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
      await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
      const sim = simVerifyEnvelope(on.out) as Obj;
      console.log(
        `thread e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
          `failed_probes ${sim.counts?.failed_probes} ` +
          `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
          `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3} ` +
          `error ${sim.validation?.parts?.[0]?.error}`,
      );
      expect(sim.ok).toBe(true);
      expect(sim.global.gouge_columns).toBe(0);
      expect(sim.counts.failed_probes).toBe(0);
      expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);

      expect(
        off.job.layers.some((l: Obj) => l.operation === "thread_milling"),
      ).toBe(false);
      expect(off.job.flags.some((f: string) => f.includes("thread_milling")))
        .toBe(false);
      expect(existsSync(join(off.out, "job.json"))).toBe(true);
    },
    300_000,
  );

  test("hostile over-deep/over-wide record: generator refuses by name; sim fails by name", async () => {
    const on = await runJob("e2e-hostile", "blind5", {
      toolplan: { tool_change_seconds: 120 }, ...FLY,
    });
    const jobPath = join(on.out, "job.json");
    const job = JSON.parse(readFileSync(jobPath, "utf-8")) as Obj;
    const layer = job.layers.find((l: Obj) => l.operation === "thread_milling");
    // Over-deep: thread depth past the blind hole floor.
    layer.est.thread_milling.thread_depth_mm = 11;
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(on.ctx, { job_dir: on.out }))
      .rejects.toThrow(/thread_milling/);
    const sim = simVerifyEnvelope(on.out) as Obj;
    expect(sim.ok).toBe(false);
    expect(JSON.stringify(sim)).toContain("thread_milling");

    // Over-wide: major dia the hole/tool never measured.
    const on2 = await runJob("e2e-hostile2", "thru5", {
      toolplan: { tool_change_seconds: 120 }, ...FLY,
    });
    const job2 = JSON.parse(readFileSync(join(on2.out, "job.json"), "utf-8")) as Obj;
    job2.layers.find((l: Obj) => l.operation === "thread_milling")
      .est.thread_milling.major_dia_mm = 9;
    writeFileSync(join(on2.out, "job.json"), JSON.stringify(job2));
    await expect(cmdToolpaths(on2.ctx, { job_dir: on2.out }))
      .rejects.toThrow(/thread_milling/);
  }, 300_000);

  test("clamp in groove disc: generator refuses by name, nothing silently cut", async () => {
    const on = await runJob("e2e-clamp", "thru5", {
      toolplan: { tool_change_seconds: 120 }, ...FLY,
    });
    const jobPath = join(on.out, "job.json");
    const job = JSON.parse(readFileSync(jobPath, "utf-8")) as Obj;
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP", x_mm: 50, y_mm: 30,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(on.ctx, { job_dir: on.out }))
      .rejects.toThrow(/thread_milling.*clamp|clamp.*thread_milling/i);
  }, 300_000);
});
