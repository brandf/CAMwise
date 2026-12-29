// v428biscuitslot — biscuit/loose-tenon slot
// flown/measured (Round 47 refill).
//
// Verify-first on base v4 e0d1c601 (probe, TMPDIR=
// tmp-scratch, node_modules copied sibling
// mortiseedge, never bun install; plate 160x120x18,
// closed rectangular shallow wide slot 60.40x23.40
// depth 5, stopped all sides):
// - top: POCKET_D5.00 + PROFILE_THRU, no flags —
//   generic pocket, slot span/width/depth/floor,
//   biscuit size class and biscuit clearance unnamed.
// - bottom: PROFILE_THRU only + generic "POCKET NOT
//   FROM TOP (second-side pocket)" flag footprint
//   60.40x23.40 depth 5 — no side-B biscuit layer.
// - biscuit config key: unknown-key refusal.
// - mortise.fly / dado.fly / keyhole.fly do not claim
//   it (no layers, no flags): a shallow wide closed
//   slot (span 35..75, width 10..28, span 1.8..4x
//   width, depth 2.5..7 and < 0.5x width) is biscuit
//   territory, distinct from a mortise (deep socket,
//   depth >= 0.75x width), a dado (housing groove
//   across a face), a keyhole (entry + undercut slot)
//   and a plain pocket (outside the size class).
// Not already flown+clearance-measured, so no pivot.
//
// Slice shape (M2): opt-in ONLY (config
// biscuit.fly=true, default off byte-identical).
// Classifier measures span/width/depth/floor/walls/
// size class/corner radius from the solid; biscuit
// clearance measured against recorded biscuit dims or
// an exactly-one mating slot in the job, else named
// unmeasured. Flown only with recorded config/crib
// endmill exact-or-smaller than the slot width (tool/
// biscuit data never invented, no silent substitution,
// ball-nose/wider refused), contour+passes before
// profile, artifacts consumed, floor/wall surfaces
// preserved, sharp corners leave the recorded
// tool-radius fillet (named). Bottom slot side-B only
// in a ready flip mirrored; no-flip strip+name, never
// side A. Ambiguous/partial/no-tool/mismatch/
// neighbour/clamp/hostile refused by name
// binding+remedy, census stands; plain pocket/
// mortise/dado/keyhole controls unchanged, never
// double-flown. Sim declares exactly the validated
// slot void; hostile record fails by name
// generator+sim; undeclared overcut gouge/oopsie.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/biscuit_slot.test.ts
import {
  describe, test, expect, beforeAll, afterAll, afterEach,
} from "bun:test";
// fullpass_h3_env_gc (v428heavysuitemem): e2e legs run
// back to back in one bun process and peak RSS grows leg
// over leg (fingerjoint/tonguegroove OOM-killed solo at
// 5395/5198 MB in their bottom-sheet e2e, Dec 28 I2
// census); force a full GC between tests so each leg
// starts from a collected heap. Assertions unchanged.
afterEach(() => { Bun.gc(true); });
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
  root = mkdtempSync(join(SCRATCH, "biscuitslot-"));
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
  const plate = () => box(0, 0, 0, 160, 120, 18);
  const cylZ = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const cutAll = (cutters: ShapeHandle[], base?: ShapeHandle) => {
    let p = base ?? plate();
    for (const c of cutters) p = cut(p, c);
    return p;
  };
  // Biscuit slot 60.4 span (x 49.8..110.2) x 23.4
  // wide (y 48.3..71.7), depth 5 (floor z13 top /
  // z5 bottom): #20-class shallow wide slot.
  const slot = (x0 = 49.8, y0 = 48.3, z0 = 13, z1 = 19) =>
    box(x0, y0, z0, x0 + 60.4, y0 + 23.4, z1);
  const variants: Record<string, () => ShapeHandle> = {
    top: () => cutAll([slot()]),
    vertical: () => cutAll([box(68.3, 29.8, 13, 91.7, 90.2, 19)]),
    bottom: () => cutAll([slot(49.8, 48.3, -1, 5)]),
    two: () => cutAll([slot(15, 15), slot(85, 75)]),
    merged: () => cutAll([slot(49.8, 30), slot(49.8, 54.4)]),
    neighbourHole: () => cutAll([slot(), cylZ(80, 75.2, -1, 3, 20)]),
    edgeClose: () => cutAll([slot(49.8, 1)]),
    partialStep: () => cutAll([
      box(20, 48.3, 13, 65, 71.7, 19),
      box(65, 48.3, 15, 110, 71.7, 19),
    ]),
    partialHole: () => cutAll([slot(), cylZ(80, 60, -1, 3, 20)]),
    plainPocket: () => cutAll([box(50, 40, 12, 110, 80, 19)]),
    deepMortise: () => cutAll([box(60, 53.8, 6, 100, 66.2, 19)]),
    dadoGroove: () => cutAll([box(70.8, -1, 12, 89.2, 121, 19)]),
    // Keyhole control: entry D12, slot 6, undercut
    // 10x3 below a lip — never a biscuit slot.
    keyhole: () => cutAll([
      cylZ(35, 60, 12, 6, 7),
      box(35, 57, 15, 60, 63, 19), cylZ(60, 60, 15, 3, 4),
      box(35, 55, 12, 60, 65, 15), cylZ(60, 60, 12, 5, 3),
    ]),
    plainHole: () => cutAll([cylZ(80, 60, -1, 3, 20)]),
    plain: () => box(0, 0, 0, 50, 40, 18),
    // Mating part: identical slot (pair alignment
    // clearance 0) / mismatched slot span 56.4.
    matingPart: () => cutAll([slot()]),
    mismatchPart: () => cutAll([box(51.8, 48.3, 13, 108.2, 71.7, 19)]),
    bottomSheetPart: () => cutAll([
      slot(49.8, 48.3, -1, 5), box(120, 8, -1, 150, 30, 4),
    ]),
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
    kernel.translate(load(steps.get("plain")!), 200, 10, 0),
  ]);
  // Slot plate + exactly-one mating slot part.
  compound("matingJob", [
    load(steps.get("top")!),
    kernel.translate(load(steps.get("matingPart")!), 200, 0, 0),
  ]);
  compound("twoMating", [
    load(steps.get("top")!),
    kernel.translate(load(steps.get("matingPart")!), 200, 0, 0),
    kernel.translate(load(steps.get("matingPart")!), 200, 160, 0),
  ]);
  compound("mismatchJob", [
    load(steps.get("top")!),
    kernel.translate(load(steps.get("mismatchPart")!), 200, 0, 0),
  ]);
}, 180_000);

afterAll(() => {
  teardown.dispose(kernel);
  if (root) rmSync(root, { recursive: true, force: true });
});

let clsSeq = 0;
async function classify(
  name: string,
  configFile?: Obj,
  toolCrib?: Obj,
): Promise<{ man: PartManifest; parts: PartManifest[]; dxfs: Map<string, unknown[]> }> {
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
  return {
    man: res.parts[0]!, parts: res.parts,
    dxfs: res.dxfs[0]! as Map<string, unknown[]>,
  };
}

const biscuitLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "biscuit") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = { biscuit: { fly: true, dia_mm: 6 } };
const BISCUIT = {
  biscuit_length_mm: 60, biscuit_width_mm: 23, biscuit_thickness_mm: 4,
};

describe("biscuit detection (v428biscuitslot)", () => {
  test("config: biscuit.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(
      { biscuit: { fly: true, dia_mm: 6, ...BISCUIT } }, "test",
    ) as Obj;
    expect(ok.biscuit.fly).toBe(true);
    expect(() =>
      validatePreferences({ biscuit: { fly: "yes" } }, "test"),
    ).toThrow(/biscuit/);
    expect(() =>
      validatePreferences({ biscuit: { fly: true, dia_mm: -6 } }, "test"),
    ).toThrow(/biscuit/);
    expect(() =>
      validatePreferences(
        { biscuit: { fly: true, biscuit_length_mm: 60 } }, "test",
      ),
    ).toThrow(/biscuit/);
    expect(() =>
      validatePreferences(
        { biscuit: { fly: true, ball_dia_mm: 12 } }, "test",
      ),
    ).toThrow(/biscuit/);
  });

  test("default off: base census, slot unnamed generic pocket/second-side", async () => {
    const { man } = await classify("top");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D5.00", "PROFILE_THRU",
    ]);
    expect(biscuitLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("biscuit"))).toBe(false);
    const bottom = await classify("bottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual(["PROFILE_THRU"]);
    expect(flagWith(bottom.man, "POCKET NOT FROM TOP")).toBeDefined();
    expect(bottom.man.flags.some((f) => f.includes("biscuit"))).toBe(false);
  }, 120_000);

  test("opt-in top: BISCUIT measured span/width/depth/size-class/corner, pocket consumed, clearance unmeasured named", async () => {
    const { man, dxfs } = await classify("top", FLY);
    const dd = biscuitLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("BISCUIT");
    expect(dd[0]!.centres).toEqual([[80, 60]]);
    const rec = dd[0]!.est.biscuit;
    expect(rec.start_mm).toEqual([49.8, 60]);
    expect(rec.end_mm).toEqual([110.2, 60]);
    expect(rec.span_mm).toBeCloseTo(60.4, 3);
    expect(rec.width_mm).toBeCloseTo(23.4, 3);
    expect(rec.depth_mm).toBeCloseTo(5, 3);
    expect(rec.size_class).toBe("#20");
    expect(rec.tool_dia_mm).toBeCloseTo(6, 3);
    expect(rec.corner_radius_mm).toBeCloseTo(3, 3);
    expect(rec.mating).toBeUndefined();
    expect(dxfs.has(dd[0]!.layer)).toBe(true);
    expect(man.layers.some((l) => l.operation === "pocket")).toBe(false);
    const flag = flagWith(man, "biscuit_detected")!;
    expect(flag).toContain("23.40");
    expect(flag).toContain("#20");
    expect(flag.toLowerCase()).toContain("clearance unmeasured");
    expect(flagWith(man, "biscuit_not_flown")).toBeUndefined();
  }, 60_000);

  test("vertical + exact-width tool: measured axis, single-pass tool", async () => {
    const vt = await classify("vertical", FLY);
    const rec = biscuitLayers(vt.man)[0]!.est.biscuit;
    expect(rec.start_mm).toEqual([80, 29.8]);
    expect(rec.end_mm).toEqual([80, 90.2]);
    expect(rec.width_mm).toBeCloseTo(23.4, 3);
    const exact = await classify(
      "top", { biscuit: { fly: true, dia_mm: 23.4 } });
    expect(biscuitLayers(exact.man)[0]!.est.biscuit.tool_dia_mm)
      .toBeCloseTo(23.4, 3);
    expect(flagWith(exact.man, "biscuit_detected")!.toLowerCase())
      .toContain("exact-width");
  }, 120_000);

  test("crib endmill flies; recorded biscuit clearance measured; interference/no-tool/mismatch refused", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        { id: "EM12.70", kind: "endmill", dia_mm: 12.7, native_label: "1/2in" },
        { id: "EM25.40", kind: "endmill", dia_mm: 25.4, native_label: "25.4mm" },
      ],
    });
    const { man } = await classify(
      "top", { biscuit: { fly: true } }, crib as Obj);
    expect(biscuitLayers(man).length).toBe(1);
    // Largest crib endmill no wider than 23.4.
    expect(biscuitLayers(man)[0]!.est.biscuit.tool_dia_mm).toBeCloseTo(12.7, 3);
    expect(flagWith(man, "biscuit_detected")).toContain("crib");

    const recJob = await classify("top", {
      biscuit: { fly: true, dia_mm: 6, ...BISCUIT },
    });
    const srec = biscuitLayers(recJob.man)[0]!.est.biscuit;
    expect(srec.mating.biscuit_length_mm).toBeCloseTo(60, 3);
    expect(srec.mating.span_clearance_mm).toBeCloseTo(0.4, 3);
    expect(srec.mating.width_clearance_mm).toBeCloseTo(0.4, 3);
    expect(srec.mating.depth_clearance_mm).toBeCloseTo(1, 3);
    expect(flagWith(recJob.man, "biscuit_detected")!.toLowerCase())
      .toContain("clearance");

    const cases: [Obj, Obj | undefined, RegExp][] = [
      [{ biscuit: { fly: true, dia_mm: 6, ...BISCUIT, biscuit_width_mm: 24 } },
        undefined, /interference|biscuit|clearance/],
      [{ biscuit: { fly: true, dia_mm: 6, ...BISCUIT, biscuit_thickness_mm: 5.5 } },
        undefined, /interference|bottom|biscuit|depth/],
      [{ biscuit: { fly: true, dia_mm: 30 } }, undefined, /tool|dia|wide|width/],
      [{ biscuit: { fly: true } },
        validateToolCrib({
          version: 1,
          tools: [
            { id: "EM30.00", kind: "endmill", dia_mm: 30, native_label: "30mm" },
            { id: "BN9.00", kind: "ball-nose", dia_mm: 9, native_label: "9mm" },
          ],
        }) as Obj, /tool|crib|endmill/],
    ];
    for (const [cfg, crib2, re] of cases) {
      const r = await classify("top", cfg, crib2);
      expect(biscuitLayers(r.man)).toEqual([]);
      const flag = flagWith(r.man, "biscuit_not_flown")!;
      expect(flag).toBeDefined();
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|hand/);
      expect(r.man.layers.some((l) => l.operation === "pocket")).toBe(true);
    }
  }, 180_000);

  test("bottom: SIDE_B measured, second-side artifact consumed", async () => {
    const { man } = await classify("bottom", FLY);
    const dd = biscuitLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("BISCUIT_SIDE_B");
    expect(dd[0]!.est.biscuit.edge).toBe("bottom");
    expect(dd[0]!.est.biscuit.depth_mm).toBeCloseTo(5, 3);
    expect(flagWith(man, "POCKET NOT FROM TOP")).toBeUndefined();
    const flag = flagWith(man, "biscuit_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
  }, 120_000);

  test("two slots + mating slot: each named; exactly-one mating clearance measured, two mating unmeasured, mismatch named", async () => {
    const two = await classify("two", FLY);
    expect(biscuitLayers(two.man).length).toBe(2);
    expect(
      two.man.flags.filter((f) => f.includes("biscuit_detected")).length,
    ).toBe(2);
    const job = await classify("matingJob", FLY);
    const rec = biscuitLayers(job.man)[0]!.est.biscuit;
    expect(rec.mating.source).toBe("measured_mating_slot");
    expect(rec.mating.span_clearance_mm).toBeCloseTo(0, 3);
    expect(rec.mating.width_clearance_mm).toBeCloseTo(0, 3);
    expect(job.man.flags.some((f) =>
      f.toLowerCase().includes("mating"))).toBe(true);
    const twoM = await classify("twoMating", FLY);
    expect(biscuitLayers(twoM.man)[0]!.est.biscuit.mating).toBeUndefined();
    const mismatch = await classify("mismatchJob", FLY);
    expect(biscuitLayers(mismatch.man)[0]!.est.biscuit.mating).toBeUndefined();
    expect(mismatch.man.flags.some((f) =>
      f.toLowerCase().includes("mismatch") ||
      f.toLowerCase().includes("interference"))).toBe(true);
  }, 180_000);

  test("hostile classify: neighbour/edge-close/merged/partial named, census stands", async () => {
    const cases: [string, RegExp][] = [
      ["neighbourHole", /neighbour|hole|land|clearance/],
      ["edgeClose", /edge|profile|land|clearance/],
      ["merged", /merged|land|neighbour/],
      ["partialStep", /partial|step|depth|ambiguous/],
      ["partialHole", /partial|hole|floor|ambiguous/],
    ];
    for (const [name, re] of cases) {
      const { man } = await classify(name, FLY);
      expect(biscuitLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("biscuit_not_flown") || f.includes("biscuit_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name}: no biscuit flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|move|hand/);
      expect(man.layers.some((l) => l.operation === "pocket")).toBe(true);
    }
  }, 300_000);

  test("controls unchanged opt-in, no biscuit flag/layer, never double-flown", async () => {
    for (const name of [
      "plainPocket", "deepMortise", "dadoGroove", "keyhole", "plainHole",
    ]) {
      const { man } = await classify(name, FLY);
      expect(biscuitLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("biscuit"))).toBe(false);
    }
    // Both opt-ins on the biscuit slot: biscuit owns
    // it, mortise/dado never double-fly the shallow
    // wide slot.
    const both = await classify("top", {
      ...FLY, mortise: { fly: true, dia_mm: 6 },
      dado: { fly: true, dia_mm: 6 },
    });
    expect(biscuitLayers(both.man).length).toBe(1);
    expect(both.man.layers.filter((l) => l.operation === "mortise"))
      .toEqual([]);
    expect(both.man.layers.filter((l) => l.operation === "dado"))
      .toEqual([]);
    // Mortise alone on the deep socket still owns it
    // with biscuit also on: no biscuit double-fly.
    const mort = await classify("deepMortise", {
      ...FLY, mortise: { fly: true, dia_mm: 6 },
    });
    expect(mort.man.layers.filter((l) => l.operation === "mortise").length)
      .toBe(1);
    expect(biscuitLayers(mort.man)).toEqual([]);
  }, 300_000);
});

describe("biscuit e2e", () => {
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

  test("top: biscuit contour/passes < profile, gcode+sim clean floor/walls preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planDd = chosen(job).layers.find((l: Obj) => l.operation === "biscuit");
    expect(planDd).toBeDefined();
    expect(planDd.kind).toBe("endmill");
    expect(planDd.note.toLowerCase()).toContain("biscuit");
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.operation === "biscuit");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(profIdx).toBeGreaterThan(ddIdx);
    expect(ops.some((o) => o.operation === "pocket")).toBe(false);
    const feeds = (ops[ddIdx]!.moves as Obj[]).filter((m) => m.t === "feed");
    // Contour inset tool radius: x 52.8..107.2,
    // y 51.3..68.7, floor Z 13.
    expect(feeds.some((m) =>
      Math.abs(m.x - 52.8) < 0.01 && Math.abs(m.y - 51.3) < 0.01 &&
      Math.abs(m.z - 13) < 0.01)).toBe(true);
    expect(feeds.some((m) =>
      Math.abs(m.x - 107.2) < 0.01 && Math.abs(m.y - 68.7) < 0.01 &&
      Math.abs(m.z - 13) < 0.01)).toBe(true);
    expect(ops[ddIdx]!.notes.join(" ").toLowerCase()).toContain("floor");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `biscuit top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
      `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);

    const off = await runJob(
      "e2e-off", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 } },
    );
    const offJob = readJob(off.out);
    expect(offJob.layers.some((l: Obj) => l.operation === "biscuit")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("biscuit"))).toBe(false);
  }, 300_000);

  test("bottom sheet: side-B biscuit < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "380x200x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planDd = chosen(job).layers.find((l: Obj) => l.operation === "biscuit");
    expect(planDd).toBeDefined();
    expect(planDd.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.operation === "biscuit");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planDd.layer.split("__")[0]),
    );
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(ops[ddIdx]!.side).toBe("B");
    expect(profIdx).toBeGreaterThan(ddIdx);
    expect(job.flags.some((f: string) => f.includes("biscuit_not_flown"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `biscuit bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `side_b ${(sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict} ` +
      `extra ${sim.validation?.parts?.map((p: Obj) => p.extra_volume_mm3).join("/")} ` +
      `oopsie ${sim.validation?.parts?.map((p: Obj) => p.oopsie_volume_mm3).join("/")}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect((sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict).toBe("pass");
  }, 300_000);

  test("hostile no flip: bottom biscuit stripped + named, no biscuit cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("biscuit_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some((l: Obj) => l.operation === "biscuit")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "biscuit")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);

  test("hostile record + biscuit-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const slotCut = JSON.parse(pristine) as Obj;
    for (const o of slotCut.toolpaths.operations) {
      if (o.operation !== "biscuit") continue;
      for (const m of o.moves) if (m.t === "feed" && m.z < 16) m.y += 3;
    }
    writeFileSync(jobPath, JSON.stringify(slotCut));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie"),
    ).toBe(true);

    for (const patch of [
      { width_mm: 20 },
      { depth_mm: 9 },
      { tool_dia_mm: 30 },
      { span_mm: 50 },
      { corner_radius_mm: 9 },
      { size_class: "#0" },
      {
        mating: {
          biscuit_length_mm: 60, biscuit_width_mm: 23,
          biscuit_thickness_mm: 4, span_clearance_mm: 2,
          width_clearance_mm: 0.4, depth_clearance_mm: 1,
          source: "recorded",
        },
      },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find((l: Obj) => l.operation === "biscuit").est.biscuit,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/biscuit/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("biscuit");
    }
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in biscuit slot: generator refuses by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const dd = job.layers.find((l: Obj) => l.operation === "biscuit");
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
      .rejects.toThrow(/biscuit.*clamp|clamp.*biscuit/i);
  }, 300_000);
});
