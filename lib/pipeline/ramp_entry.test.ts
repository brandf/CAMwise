// v428rampentry — ramped pocket entry at a measured
// angle (Round 55 refill).
//
// Verify-first on base v4 f5809090 (plate 160x100x18,
// blind pocket 80x50 depth8): census is a generic
// POCKET + PROFILE, chosen plan clears adaptive with
// a two-turn entry ramp measured first-hand at
// 399.6 mm descending run per level for 3 mm
// stepdown = 0.43 deg — an unmeasured generic ramp:
// no entry angle/length/load proxy is named, no
// config records an entry angle, and the entry run
// is whatever the clearing spiral happens to take.
// Small pocket 30x30: same form, 118.4 mm / 1.45 deg
// unmeasured. Bottom pocket is a clean second-side
// pocket census; through opening is THROUGH_CUT.
// Adaptive clearing controls area engagement, not
// entry angle; trochoidalslot loops are slot
// territory (aspect >= 3); peckdrill is a hole
// cycle. Gap: measured ramp entry under opt-in
// rampentry.fly (default off byte-identical generic
// pocket stands) — pocket opening/floor/depth, wall
// ring perimeter, entry run length and ramp angle
// measured from the solid + recorded config/crib
// endmill only (never invented, no silent
// substitution), ramp entry along the wall ring at
// the recorded angle before pocket clearing rings
// and profile, walls/floor preserved sim gouge 0,
// plunge (90 deg) vs ramp angle / axial engagement
// per tool-dia of travel measured. Ambiguous /
// too-small-for-entry / tool-too-large-or-small /
// clamp / hostile refused by name binding + remedy,
// generic pocket stands; plain through/profile/
// drill/slot controls unchanged never double-flown.
// Bottom pocket side-B ready-flip only, else named.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/ramp_entry.test.ts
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
  root = mkdtempSync(join(SCRATCH, "rampentry-"));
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
    // Blind pocket 80x50 depth8, x40..120 y25..75.
    pocket: () => cutAll([box(40, 25, 10, 120, 75, 19)]),
    vertPocket: () => cutAll([box(55, 10, 10, 105, 90, 19)]),
    twoPockets: () => cutAll([
      box(15, 10, 10, 65, 45, 19), box(15, 55, 10, 65, 90, 19),
    ]),
    smallPocket: () => cutAll([box(68, 41, 10, 92, 59, 19)]),
    rounded: () => cutAll([
      box(65, 25, 10, 95, 75, 19),
      cylZ(65, 50, 10, 25, 9), cylZ(95, 50, 10, 25, 9),
    ]),
    bottom: () => cutAll([box(40, 25, -1, 120, 75, 8)]),
    neighbour: () => cutAll([
      box(40, 25, 10, 120, 75, 19), cylZ(80, 79, 10, 3, 9),
    ]),
    edgeClose: () => cutAll([box(40, 1, 10, 120, 51, 19)]),
    shallow: () => cutAll([box(40, 25, 17.5, 120, 75, 19)]),
    // Controls.
    slot: () => cutAll([box(40, 43, 10, 120, 57, 19)]),
    through: () => cutAll([box(40, 25, -1, 120, 75, 19)]),
    plain: () => plate(),
    // Bottom sheet part: 100x75x18, bottom pocket
    // 50x35 depth8 + bottom pocket originating flip.
    bottomSheetPart: () => cutAll(
      [box(10, 20, -1, 60, 55, 8), box(75, 6, -1, 95, 26, 4)],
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

const rampLayers = (man: PartManifest) =>
  man.layers.filter((l) => (l.est as Obj)?.rampentry) as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = {
  rampentry: { fly: true, dia_mm: 6, angle_deg: 3 },
};
// depth8, stepdown dia/2=3 -> 3 levels, actual
// 2.667; entry = 2.667/tan(3deg) = 50.88 mm/level.
const ENTRY = (8 / 3) / Math.tan((3 * Math.PI) / 180);

describe("ramp entry detection (v428rampentry)", () => {
  test("config: rampentry.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(FLY, "test") as Obj;
    expect(ok.rampentry.fly).toBe(true);
    expect(() =>
      validatePreferences({ rampentry: { fly: "yes" } }, "test"),
    ).toThrow(/rampentry/);
    expect(() =>
      validatePreferences({ rampentry: { fly: true, dia_mm: -6 } }, "test"),
    ).toThrow(/rampentry/);
    expect(() =>
      validatePreferences(
        { rampentry: { fly: true, angle_deg: 0 } }, "test"),
    ).toThrow(/rampentry/);
    expect(() =>
      validatePreferences(
        { rampentry: { fly: true, ball_dia_mm: 6 } }, "test"),
    ).toThrow(/rampentry/);
  });

  test("default off: generic pocket census, no rampentry named", async () => {
    const { man } = await classify("pocket");
    expect(man.layers.some((l) => l.operation === "pocket")).toBe(true);
    expect(rampLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("rampentry"))).toBe(false);
    const bottom = await classify("bottom");
    expect(rampLayers(bottom.man)).toEqual([]);
    expect(bottom.man.flags.some((f) => f.includes("rampentry")))
      .toBe(false);
  }, 1_800_000);

  test("opt-in pocket: measured opening/depth/angle/entry, generic replaced", async () => {
    const { man } = await classify("pocket", FLY);
    const dd = rampLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("RAMPENTRY");
    expect(dd[0]!.operation).toBe("pocket");
    const rec = dd[0]!.est.rampentry;
    expect(rec.edge).toBe("top");
    expect(rec.pocket_width_mm).toBeCloseTo(50, 3);
    expect(rec.pocket_length_mm).toBeCloseTo(80, 3);
    expect(rec.pocket_depth_mm).toBeCloseTo(8, 3);
    expect(rec.tool_dia_mm).toBeCloseTo(6, 3);
    expect(rec.angle_deg).toBeCloseTo(3, 3);
    expect(rec.entry_length_mm).toBeCloseTo(ENTRY, 2);
    // Wall ring inset tool radius: 2*((80-6)+(50-6)).
    expect(rec.ring_perimeter_mm).toBeCloseTo(236, 3);
    expect(rec.stepdown_mm).toBeCloseTo(3, 3);
    expect(rec.level_count).toBe(3);
    expect(rec.actual_stepdown_mm).toBeCloseTo(8 / 3, 3);
    expect(rec.stepover_mm).toBeCloseTo(3, 3);
    // Insets 3,6,..,24 (< 25): 8 rings.
    expect(rec.ring_count).toBe(8);
    expect(rec.entry_count).toBe(3);
    expect(rec.total_entry_length_mm).toBeCloseTo(ENTRY * 3, 1);
    expect(rec.axial_per_dia_mm)
      .toBeCloseTo(6 * Math.tan((3 * Math.PI) / 180), 3);
    expect(rec.plunge_angle_deg).toBeCloseTo(90, 3);
    expect(rec.angle_reduction_deg).toBeCloseTo(87, 3);
    expect(rec.pockets_mm).toEqual([[40, 25, 120, 75]]);
    expect(man.layers.filter((l) => l.operation === "pocket").length)
      .toBe(1);
    const flag = flagWith(man, "rampentry_detected")!;
    expect(flag).toContain("3");
    expect(flag.toLowerCase()).toContain("ramp");
    expect(flagWith(man, "rampentry_not_flown")).toBeUndefined();
  }, 1_800_000);

  test("vertical + two pockets measured merged", async () => {
    const vert = await classify("vertPocket", FLY);
    expect(rampLayers(vert.man).length).toBe(1);
    expect(rampLayers(vert.man)[0]!.est.rampentry.pocket_length_mm)
      .toBeCloseTo(80, 3);
    const two = await classify("twoPockets", FLY);
    expect(rampLayers(two.man).length).toBe(1);
    const rec = rampLayers(two.man)[0]!.est.rampentry;
    expect(rec.pockets_mm.length).toBe(2);
    expect(rec.entry_count).toBe(6);
    expect(rec.total_entry_length_mm).toBeCloseTo(ENTRY * 6, 1);
  }, 1_800_000);

  test("crib endmill flies default angle; mismatch/no-tool/angle refused", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.00", kind: "endmill", dia_mm: 6, native_label: "6mm" },
        { id: "D6.00", kind: "drill", dia_mm: 6, native_label: "6mm" },
      ],
    });
    const { man } = await classify(
      "pocket", { rampentry: { fly: true } }, crib as Obj);
    expect(rampLayers(man).length).toBe(1);
    const rec = rampLayers(man)[0]!.est.rampentry;
    expect(rec.tool_dia_mm).toBeCloseTo(6, 3);
    expect(rec.angle_deg).toBeCloseTo(3, 3);
    expect(flagWith(man, "rampentry_detected")).toContain("crib");

    const cases: [string, Obj, Obj | undefined, RegExp][] = [
      ["pocket", { rampentry: { fly: true, dia_mm: 40 } },
        undefined, /tool|dia|width|large|match/],
      ["pocket", { rampentry: { fly: true, dia_mm: 2 } },
        undefined, /tool|dia|width|small|match/],
      ["pocket", { rampentry: { fly: true, dia_mm: 6, angle_deg: 12 } },
        undefined, /angle/],
      ["pocket", { rampentry: { fly: true, dia_mm: 6, angle_deg: 0.5 } },
        undefined, /angle/],
      ["pocket",
        { rampentry: { fly: true, dia_mm: 6, stepdown_mm: 12 } },
        undefined, /stepdown/],
      ["pocket",
        { rampentry: { fly: true, dia_mm: 6, stepover_mm: 6 } },
        undefined, /stepover/],
      // Too small for the recorded angle: entry run
      // 2.667/tan(1deg)=152.8 > wall ring 60.
      ["smallPocket",
        { rampentry: { fly: true, dia_mm: 6, angle_deg: 1 } },
        undefined, /entry|angle|small|ring/],
      ["pocket", { rampentry: { fly: true } },
        validateToolCrib({
          version: 1,
          tools: [
            { id: "D6.00", kind: "drill", dia_mm: 6, native_label: "6mm" },
          ],
        }) as Obj, /tool|crib|endmill/],
    ];
    for (const [name, cfg, crib2, re] of cases) {
      const r = await classify(name, cfg, crib2);
      expect(rampLayers(r.man)).toEqual([]);
      const flag = flagWith(r.man, "rampentry_not_flown")!;
      expect(flag).toBeDefined();
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|hand/);
      expect(r.man.layers.some((l) => l.operation === "pocket")).toBe(true);
    }
  }, 1_800_000);

  test("bottom: censused rampentry side-B, named not flown in this setup", async () => {
    const { man } = await classify("bottom", FLY);
    expect(rampLayers(man)).toEqual([]);
    const bf = (man.bottom_features ?? []).find(
      (f: Obj) => f.type === "pocket") as Obj;
    expect(bf).toBeDefined();
    expect(bf.rampentry).toBeDefined();
    expect(bf.rampentry.edge).toBe("bottom");
    expect(bf.rampentry.angle_deg).toBeCloseTo(3, 3);
    const flag = flagWith(man, "rampentry_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
  }, 1_800_000);

  test("hostile classify: neighbour/edge/rounded/shallow/slot named, generic stands", async () => {
    const cases: [string, RegExp][] = [
      ["neighbour", /neighbour|land|clearance|ambiguous/],
      ["edgeClose", /edge|profile|land|clearance/],
      ["rounded", /ambiguous|rounded|rectangular|corner/],
      ["shallow", /shallow|depth|territory/],
      ["slot", /slot|aspect|territory|trochoidal/],
    ];
    for (const [name, re] of cases) {
      const { man } = await classify(name, FLY);
      expect(rampLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("rampentry_not_flown") ||
        f.includes("rampentry_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name}: no rampentry flag; flags: ${man.flags.join(" | ")}`,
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
      expect(rampLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("rampentry"))).toBe(false);
    }
    // Trochoidal slot opt-in on the slot: trochoidal
    // flies, rampentry never double-flies it; and on
    // the pocket rampentry flies, trochoidal does not.
    const both = {
      ...FLY,
      trochoidalslot: { fly: true, dia_mm: 6, pitch_mm: 1.2 },
    };
    const slot = await classify("slot", both);
    expect(rampLayers(slot.man)).toEqual([]);
    expect(slot.man.layers.some(
      (l) => (l.est as Obj)?.trochoidalslot)).toBe(true);
    const pocket = await classify("pocket", both);
    expect(rampLayers(pocket.man).length).toBe(1);
    expect(pocket.man.layers.some(
      (l) => (l.est as Obj)?.trochoidalslot)).toBe(false);
  }, 1_800_000);
});

describe("ramp entry e2e", () => {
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

  test("top: ramp entry < profile, angle measured, gcode+sim clean; flag-off generic", async () => {
    const on = await runJob(
      "e2e-top", steps.get("pocket")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planDd = chosen(job).layers.find(
      (l: Obj) => l.layer.includes("RAMPENTRY"));
    expect(planDd).toBeDefined();
    expect(planDd.note.toLowerCase()).toContain("ramp");
    expect(planDd.note.toLowerCase()).toContain("angle");
    // No plan flies it adaptive/generic or with another tool.
    for (const p of job.tool_plan.plans) {
      for (const l of p.layers) {
        if (l.layer.includes("RAMPENTRY")) {
          expect(l.clearing).toBeUndefined();
          const tool = p.tools.find((t: Obj) => t.id === l.tool_id);
          expect(tool.kind).toBe("endmill");
          expect(tool.dia_mm).toBeCloseTo(6, 3);
        }
      }
    }
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.layer.includes("RAMPENTRY"));
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(profIdx).toBeGreaterThan(ddIdx);
    const moves = ops.filter((o) => o.layer.includes("RAMPENTRY"))
      .flatMap((o) => o.moves as Obj[]);
    const feeds = moves.filter((m) => m.t === "feed" || m.t === "arc");
    for (const m of feeds) {
      expect(m.x).toBeGreaterThanOrEqual(42.9);
      expect(m.x).toBeLessThanOrEqual(117.1);
      expect(m.y).toBeGreaterThanOrEqual(27.9);
      expect(m.y).toBeLessThanOrEqual(72.1);
    }
    expect(Math.min(...feeds.map((m) => m.z))).toBeCloseTo(10, 3);
    // Descending XY run = measured ramp entry only:
    // total length and angle match the record, and no
    // descending move is a straight plunge in stock
    // (z-only feeds land on the previous level surface).
    let descLen = 0;
    let descDz = 0;
    let prev: Obj | null = null;
    for (const op of ops.filter((o) => o.layer.includes("RAMPENTRY"))) {
      prev = null;
      for (const m of op.moves as Obj[]) {
        if (prev && (m.t === "feed" || m.t === "arc")) {
          const dxy = Math.hypot(m.x - prev.x, m.y - prev.y);
          const dz = m.z - prev.z;
          if (dxy > 1e-6 && dz < -1e-9) {
            descLen += dxy;
            descDz += -dz;
          }
        }
        prev = m;
      }
    }
    expect(descLen).toBeCloseTo(ENTRY * 3, 0);
    expect(descDz).toBeCloseTo(8, 2);
    expect((Math.atan2(descDz, descLen) * 180) / Math.PI)
      .toBeCloseTo(3, 1);
    expect(ops[ddIdx]!.notes.join(" ").toLowerCase()).toContain("angle");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `rampentry top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
      `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);

    const off = await runJob(
      "e2e-off", steps.get("pocket")!,
      { toolplan: { tool_change_seconds: 120 } },
    );
    const offJob = readJob(off.out);
    expect(offJob.layers.some(
      (l: Obj) => (l.est as Obj)?.rampentry)).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("rampentry")))
      .toBe(false);
    expect(offJob.layers.some((l: Obj) => l.operation === "pocket"))
      .toBe(true);
  }, 1_800_000);

  test("bottom sheet: side-B rampentry < side-B profile, gcode+sim both setups clean", async () => {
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
      (o.notes ?? []).join(" ").toLowerCase().includes("ramp"));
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
      `rampentry bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom rampentry named, no ramp cut side A", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("rampentry"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => (o.notes ?? []).join(" ").toLowerCase()
        .includes("rampentry") && o.side !== "B")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 1_800_000);

  test("hostile record + overcut moves: generator/sim fail by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("pocket")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const cutMoves = JSON.parse(pristine) as Obj;
    for (const o of cutMoves.toolpaths.operations) {
      if (!o.layer.includes("RAMPENTRY")) continue;
      for (const m of o.moves) if (m.t === "feed" || m.t === "arc") m.z -= 3;
    }
    writeFileSync(jobPath, JSON.stringify(cutMoves));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie") ||
      JSON.stringify(simCut).includes("rampentry"),
    ).toBe(true);

    for (const patch of [
      { pocket_width_mm: 20 },
      { pocket_length_mm: 40 },
      { pocket_depth_mm: 4 },
      { tool_dia_mm: 12 },
      { angle_deg: 12 },
      { entry_length_mm: 10 },
      { ring_perimeter_mm: 100 },
      { stepover_mm: 6 },
      { ring_count: 2 },
      { entry_count: 9 },
      { axial_per_dia_mm: 3 },
      { pockets_mm: [[0, 0, 80, 50]] },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find(
          (l: Obj) => (l.est as Obj)?.rampentry).est.rampentry,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/rampentry/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("rampentry");
    }
    writeFileSync(jobPath, pristine);
  }, 1_800_000);

  test("clamp over pocket: generator refuses by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("pocket")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const dd = job.layers.find((l: Obj) => (l.est as Obj)?.rampentry);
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
      .rejects.toThrow(/rampentry.*clamp|clamp.*rampentry/i);
  }, 1_800_000);
});
