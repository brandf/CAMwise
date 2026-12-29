// v428trochoidalslot — trochoidal slot milling with
// measured engagement (Round 54 refill).
//
// Verify-first on base v4 4b9e946e (plate 160x100x18,
// rect slot 80x14 depth8): census is a generic POCKET
// + PROFILE, no trochoidal loops, no loop pitch /
// radial engagement measured, trochoidalslot config
// unknown; stadium slot likewise generic pocket +
// partial-cylinder flags; bottom rect slot is a clean
// second-side pocket census. Adaptive clearing is
// area morph-spiral engagement control, not slot
// loops. Gap: measured trochoidal loops under opt-in
// trochoidalslot.fly (default off byte-identical
// generic pocket stands) — slot width/length/depth/
// tool dia/loop pitch/radial engagement measured from
// the solid + recorded config/crib endmill only
// (never invented, no silent substitution), loops +
// wall finish before profile, walls/floor preserved
// sim gouge 0, engagement vs full-width slot measured
// reduced. Ambiguous/too-narrow/too-wide/tool-
// mismatch/clamp/hostile refused by name binding +
// remedy, generic pocket stands; plain pocket/profile
// controls unchanged never double-flown. Bottom slot
// side-B ready-flip only, else named not flown.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/trochoidal_slot.test.ts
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
  root = mkdtempSync(join(SCRATCH, "trochoidalslot-"));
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
    // Rect slot 80x14 depth8, x40..120 y43..57.
    slot: () => cutAll([box(40, 43, 10, 120, 57, 19)]),
    vertSlot: () => cutAll([box(73, 10, 10, 87, 90, 19)]),
    twoSlots: () => cutAll([
      box(20, 20, 10, 80, 34, 19), box(20, 60, 10, 80, 74, 19),
    ]),
    stadium: () => cutAll([
      box(47, 43, 10, 113, 57, 19),
      cylZ(47, 50, 10, 7, 9), cylZ(113, 50, 10, 7, 9),
    ]),
    bottom: () => cutAll([box(40, 43, -1, 120, 57, 8)]),
    neighbour: () => cutAll([
      box(40, 43, 10, 120, 57, 19), cylZ(80, 62, 10, 3, 9),
    ]),
    edgeClose: () => cutAll([box(40, 1, 10, 120, 15, 19)]),
    narrow: () => cutAll([box(40, 47, 10, 120, 53, 19)]),
    wideSlot: () => cutAll([box(40, 37, 10, 120, 63, 19)]),
    shortSlot: () => cutAll([box(65, 43, 10, 95, 57, 19)]),
    // Controls.
    plainPocket: () => cutAll([box(55, 30, 10, 105, 70, 19)]),
    plain: () => plate(),
    // Bottom sheet part: 100x75x18, bottom slot
    // 50x14 depth8 + bottom pocket originating flip.
    bottomSheetPart: () => cutAll(
      [box(20, 30, -1, 70, 44, 8), box(75, 6, -1, 95, 26, 4)],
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

const trochLayers = (man: PartManifest) =>
  man.layers.filter((l) => (l.est as Obj)?.trochoidalslot) as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = {
  trochoidalslot: { fly: true, dia_mm: 6, pitch_mm: 1.2 },
};

describe("trochoidal slot detection (v428trochoidalslot)", () => {
  test("config: trochoidalslot.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(FLY, "test") as Obj;
    expect(ok.trochoidalslot.fly).toBe(true);
    expect(() =>
      validatePreferences({ trochoidalslot: { fly: "yes" } }, "test"),
    ).toThrow(/trochoidalslot/);
    expect(() =>
      validatePreferences({ trochoidalslot: { fly: true, dia_mm: -6 } }, "test"),
    ).toThrow(/trochoidalslot/);
    expect(() =>
      validatePreferences(
        { trochoidalslot: { fly: true, pitch_mm: 0 } }, "test"),
    ).toThrow(/trochoidalslot/);
    expect(() =>
      validatePreferences(
        { trochoidalslot: { fly: true, ball_dia_mm: 6 } }, "test"),
    ).toThrow(/trochoidalslot/);
  });

  test("default off: generic pocket census, no trochoidalslot named", async () => {
    const { man } = await classify("slot");
    expect(man.layers.some((l) => l.operation === "pocket")).toBe(true);
    expect(trochLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("trochoidalslot"))).toBe(false);
    const bottom = await classify("bottom");
    expect(trochLayers(bottom.man)).toEqual([]);
    expect(bottom.man.flags.some((f) => f.includes("trochoidalslot")))
      .toBe(false);
  }, 1_800_000);

  test("opt-in slot: measured width/length/depth/pitch/engagement, generic replaced", async () => {
    const { man } = await classify("slot", FLY);
    const dd = trochLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("TROCHOIDALSLOT");
    expect(dd[0]!.operation).toBe("pocket");
    const rec = dd[0]!.est.trochoidalslot;
    expect(rec.edge).toBe("top");
    expect(rec.slot_width_mm).toBeCloseTo(14, 3);
    expect(rec.slot_length_mm).toBeCloseTo(80, 3);
    expect(rec.slot_depth_mm).toBeCloseTo(8, 3);
    expect(rec.tool_dia_mm).toBeCloseTo(6, 3);
    expect(rec.loop_radius_mm).toBeCloseTo(4, 3);
    expect(rec.pitch_mm).toBeCloseTo(1.2, 3);
    expect(rec.actual_pitch_mm).toBeCloseTo(1.2, 3);
    expect(rec.loop_count).toBe(56);
    expect(rec.engagement_mm).toBeCloseTo(1.2, 3);
    expect(rec.engagement_pct).toBeCloseTo(20, 2);
    expect(rec.full_width_engagement_pct).toBeCloseTo(100, 2);
    expect(rec.engagement_reduction_pct).toBeCloseTo(80, 2);
    expect(rec.slots_mm).toEqual([[40, 43, 120, 57]]);
    expect(man.layers.filter((l) => l.operation === "pocket").length)
      .toBe(1);
    const flag = flagWith(man, "trochoidalslot_detected")!;
    expect(flag).toContain("20");
    expect(flag.toLowerCase()).toContain("engagement");
    expect(flagWith(man, "trochoidalslot_not_flown")).toBeUndefined();
  }, 1_800_000);

  test("vertical + two slots measured merged", async () => {
    const vert = await classify("vertSlot", FLY);
    expect(trochLayers(vert.man).length).toBe(1);
    expect(trochLayers(vert.man)[0]!.est.trochoidalslot.slot_length_mm)
      .toBeCloseTo(80, 3);
    const two = await classify("twoSlots", FLY);
    expect(trochLayers(two.man).length).toBe(1);
    const rec = trochLayers(two.man)[0]!.est.trochoidalslot;
    expect(rec.slots_mm.length).toBe(2);
    // Each L60: travel46, ceil(46/1.2)+1=40 loops.
    expect(rec.loop_count).toBe(80);
    expect(rec.actual_pitch_mm).toBeCloseTo(46 / 39, 3);
  }, 1_800_000);

  test("crib endmill flies default pitch; mismatch/no-tool/pitch refused", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.00", kind: "endmill", dia_mm: 6, native_label: "6mm" },
        { id: "D6.00", kind: "drill", dia_mm: 6, native_label: "6mm" },
      ],
    });
    const { man } = await classify(
      "slot", { trochoidalslot: { fly: true } }, crib as Obj);
    expect(trochLayers(man).length).toBe(1);
    const rec = trochLayers(man)[0]!.est.trochoidalslot;
    expect(rec.tool_dia_mm).toBeCloseTo(6, 3);
    expect(rec.pitch_mm).toBeCloseTo(1.2, 3);
    expect(flagWith(man, "trochoidalslot_detected")).toContain("crib");

    const cases: [Obj, Obj | undefined, RegExp][] = [
      [{ trochoidalslot: { fly: true, dia_mm: 12 } },
        undefined, /tool|dia|width|narrow|match/],
      [{ trochoidalslot: { fly: true, dia_mm: 3 } },
        undefined, /tool|dia|width|wide|match/],
      [{ trochoidalslot: { fly: true, dia_mm: 6, pitch_mm: 4 } },
        undefined, /pitch|engagement/],
      [{ trochoidalslot: { fly: true, dia_mm: 6, pitch_mm: 0.3 } },
        undefined, /pitch|engagement/],
      [{ trochoidalslot: { fly: true } },
        validateToolCrib({
          version: 1,
          tools: [
            { id: "D6.00", kind: "drill", dia_mm: 6, native_label: "6mm" },
          ],
        }) as Obj, /tool|crib|endmill/],
    ];
    for (const [cfg, crib2, re] of cases) {
      const r = await classify("slot", cfg, crib2);
      expect(trochLayers(r.man)).toEqual([]);
      const flag = flagWith(r.man, "trochoidalslot_not_flown")!;
      expect(flag).toBeDefined();
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|hand/);
      expect(r.man.layers.some((l) => l.operation === "pocket")).toBe(true);
    }
  }, 1_800_000);

  test("bottom: censused trochoidalslot side-B, named not flown in this setup", async () => {
    const { man } = await classify("bottom", FLY);
    expect(trochLayers(man)).toEqual([]);
    const bf = (man.bottom_features ?? []).find(
      (f: Obj) => f.type === "pocket") as Obj;
    expect(bf).toBeDefined();
    expect(bf.trochoidalslot).toBeDefined();
    expect(bf.trochoidalslot.edge).toBe("bottom");
    expect(bf.trochoidalslot.engagement_pct).toBeCloseTo(20, 2);
    const flag = flagWith(man, "trochoidalslot_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
  }, 1_800_000);

  test("hostile classify: neighbour/edge/narrow/wide/short/stadium named, generic stands", async () => {
    const cases: [string, RegExp][] = [
      ["neighbour", /neighbour|land|clearance|ambiguous/],
      ["edgeClose", /edge|profile|land|clearance/],
      ["narrow", /narrow|width|tool|full-width/],
      ["wideSlot", /wide|width|pocket|territory/],
      ["shortSlot", /short|length|aspect|ambiguous|territory/],
      ["stadium", /ambiguous|rounded|rectangular|corner/],
    ];
    for (const [name, re] of cases) {
      const { man } = await classify(name, FLY);
      expect(trochLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("trochoidalslot_not_flown") ||
        f.includes("trochoidalslot_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name}: no trochoidalslot flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|move|hand/);
      expect(man.layers.some((l) => l.operation === "pocket")).toBe(true);
    }
  }, 1_800_000);

  test("controls unchanged opt-in, no trochoidalslot flag/layer, never double-flown", async () => {
    for (const name of ["plainPocket", "plain"]) {
      const { man } = await classify(name, FLY);
      expect(trochLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("trochoidalslot"))).toBe(false);
    }
  }, 1_800_000);
});

describe("trochoidal slot e2e", () => {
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

  test("top: loops < profile, engagement measured, gcode+sim clean; flag-off generic", async () => {
    const on = await runJob(
      "e2e-top", steps.get("slot")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planDd = chosen(job).layers.find(
      (l: Obj) => l.layer.includes("TROCHOIDALSLOT"));
    expect(planDd).toBeDefined();
    expect(planDd.note.toLowerCase()).toContain("trochoidal");
    expect(planDd.note.toLowerCase()).toContain("engagement");
    // No plan flies it adaptive/generic or with another tool.
    for (const p of job.tool_plan.plans) {
      for (const l of p.layers) {
        if (l.layer.includes("TROCHOIDALSLOT")) {
          expect(l.clearing).toBeUndefined();
          const tool = p.tools.find((t: Obj) => t.id === l.tool_id);
          expect(tool.kind).toBe("endmill");
          expect(tool.dia_mm).toBeCloseTo(6, 3);
        }
      }
    }
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.layer.includes("TROCHOIDALSLOT"));
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(profIdx).toBeGreaterThan(ddIdx);
    const moves = ops.filter((o) => o.layer.includes("TROCHOIDALSLOT"))
      .flatMap((o) => o.moves as Obj[]);
    const feeds = moves.filter((m) => m.t === "feed" || m.t === "arc");
    // Loops stay inside slot walls (tool centre inset >=0
    // from walls minus loop reach): centre y in 46..54,
    // x in 43..117 for loop/finish centres.
    for (const m of feeds) {
      expect(m.x).toBeGreaterThanOrEqual(42.9);
      expect(m.x).toBeLessThanOrEqual(117.1);
      expect(m.y).toBeGreaterThanOrEqual(45.9);
      expect(m.y).toBeLessThanOrEqual(54.1);
    }
    expect(Math.min(...feeds.map((m) => m.z))).toBeCloseTo(10, 3);
    expect(ops[ddIdx]!.notes.join(" ").toLowerCase())
      .toContain("engagement");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `trochoidalslot top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
      `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);

    const off = await runJob(
      "e2e-off", steps.get("slot")!,
      { toolplan: { tool_change_seconds: 120 } },
    );
    const offJob = readJob(off.out);
    expect(offJob.layers.some(
      (l: Obj) => (l.est as Obj)?.trochoidalslot)).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("trochoidalslot")))
      .toBe(false);
    expect(offJob.layers.some((l: Obj) => l.operation === "pocket"))
      .toBe(true);
  }, 1_800_000);

  test("bottom sheet: side-B trochoidalslot < side-B profile, gcode+sim both setups clean", async () => {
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
      (o.notes ?? []).join(" ").toLowerCase().includes("trochoidal"));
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
      `trochoidalslot bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom trochoidalslot named, no trochoidal cut side A", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("trochoidalslot"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => (o.notes ?? []).join(" ").toLowerCase()
        .includes("trochoidal") && o.side !== "B")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 1_800_000);

  test("hostile record + overcut moves: generator/sim fail by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("slot")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const cutMoves = JSON.parse(pristine) as Obj;
    for (const o of cutMoves.toolpaths.operations) {
      if (!o.layer.includes("TROCHOIDALSLOT")) continue;
      for (const m of o.moves) if (m.t === "feed" || m.t === "arc") m.z -= 3;
    }
    writeFileSync(jobPath, JSON.stringify(cutMoves));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie") ||
      JSON.stringify(simCut).includes("trochoidalslot"),
    ).toBe(true);

    for (const patch of [
      { slot_width_mm: 20 },
      { slot_length_mm: 40 },
      { slot_depth_mm: 4 },
      { tool_dia_mm: 12 },
      { loop_radius_mm: 1 },
      { pitch_mm: 4 },
      { actual_pitch_mm: 4 },
      { loop_count: 3 },
      { engagement_pct: 90 },
      { slots_mm: [[0, 0, 80, 14]] },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find(
          (l: Obj) => (l.est as Obj)?.trochoidalslot).est.trochoidalslot,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/trochoidalslot/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("trochoidalslot");
    }
    writeFileSync(jobPath, pristine);
  }, 1_800_000);

  test("clamp over slot: generator refuses by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("slot")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const dd = job.layers.find((l: Obj) => (l.est as Obj)?.trochoidalslot);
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
      .rejects.toThrow(/trochoidalslot.*clamp|clamp.*trochoidalslot/i);
  }, 1_800_000);
});
