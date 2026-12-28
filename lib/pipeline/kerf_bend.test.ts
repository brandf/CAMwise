// v428kerfbend — kerf-bend living hinge
// flown/measured (Round 51 refill).
//
// Verify-first on base v4 4e451cea (probe, TMPDIR=
// tmp-scratch, node_modules copied sibling, never bun
// install; panel 180x140x18, seven blind oblong slots
// 110x6, centres (90,34..106) pitch 12, land 6, depth
// 15, remaining skin 3):
// - top: POCKET_D15.00 + PROFILE_THRU generic, slot
//   count/pitch/land/skin/bendability unnamed (partial-
//   cylinder + through-merged flags only).
// - bottom (slots open on the bottom face, skin on
//   top): PROFILE_THRU only, POCKET NOT FROM TOP flags.
// - kerfbend config key: unknown-key refusal.
// A uniform repeated blind oblong slot array (>=5
// equal capsules, axis-aligned, uniform pitch, depth
// leaving a thin measured skin) is kerf-bend living
// hinge territory, distinct from a vent array (through
// slots, skin severed), a fold V-groove (single V),
// a dado/plain pocket/slot (single/few/rectangular).
// Not already flown+skin measured, so no pivot.
//
// Slice shape (M2): opt-in ONLY (config
// kerfbend.fly=true, default off byte-identical).
// Classifier measures centres/length/width/depth/
// thickness/skin/pitch/dev/alignment/land/edge land
// from the solid; bend clearance/strain measured
// against recorded bend radius+angle, else named
// unmeasured. Pattern flown before profile only with
// a recorded config/crib endmill no wider than the
// slot (tool data never invented, ball-nose/wider
// refused). Bottom pattern side-B only in a ready
// flip mirrored; no-flip strip+name, never side A.
// Ambiguous/partial/no-tool/mismatch/neighbour/clamp/
// hostile refused by name binding+remedy, census
// stands; plain pocket/slot/ventslot/foldvgroove/dado
// controls unchanged, never double-flown. Sim declares
// exactly the validated blind capsule volumes; hostile
// record fails by name generator+sim; undeclared
// overcut gouge/oopsie (skin severed).
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/kerf_bend.test.ts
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
const YS = [34, 46, 58, 70, 82, 94, 106];

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "kerfbend-"));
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
  const plate = () => box(0, 0, 0, 180, 140, 18);
  const cylZ = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const cutAll = (cutters: ShapeHandle[], base?: ShapeHandle) => {
    let p = base ?? plate();
    for (const c of cutters) p = cut(p, c);
    return p;
  };
  // Blind oblong slot: length L, width W, centre
  // (cx,cy), long axis x. Default top blind depth 15
  // (skin 3); bottom blind opens downward; thru severs.
  const slot = (
    cx: number, cy: number,
    o: { L?: number; W?: number; depth?: number; bottom?: boolean;
      thru?: boolean; rect?: boolean } = {},
  ): ShapeHandle[] => {
    const L = o.L ?? 110;
    const W = o.W ?? 6;
    const depth = o.depth ?? 15;
    const z0 = o.thru ? -1 : o.bottom ? -1 : 18 - depth;
    const z1 = o.thru ? 19 : o.bottom ? depth : 19;
    const half = (L - W) / 2;
    if (o.rect) return [box(cx - L / 2, cy - W / 2, z0, cx + L / 2, cy + W / 2, z1)];
    return [
      box(cx - half, cy - W / 2, z0, cx + half, cy + W / 2, z1),
      cylZ(cx - half, cy, z0, W / 2, z1 - z0),
      cylZ(cx + half, cy, z0, W / 2, z1 - z0),
    ];
  };
  const array = (ys = YS, o: Obj = {}) =>
    ys.flatMap((y) => slot(90, y, o));
  const variants: Record<string, () => ShapeHandle> = {
    top: () => cutAll(array()),
    bottom: () => cutAll(array(YS, { bottom: true })),
    twoPatterns: () => cutAll([
      ...YS.flatMap((y) => slot(45, y, { L: 70 })),
      ...YS.flatMap((y) => slot(135, y, { L: 70 })),
    ]),
    neighbourHole: () => cutAll([...array(), cylZ(90, 40, -1, 2, 20)]),
    edgeClose: () => cutAll(array([4, 16, 28, 40, 52, 64, 76])),
    merged: () => cutAll(array([49, 56, 63, 70, 77, 84, 91])),
    extraSlot: () => cutAll(array([...YS, 122])),
    mismatchWidth: () => cutAll([
      ...slot(90, 34), ...slot(90, 46), ...slot(90, 58, { W: 8 }),
      ...slot(90, 70), ...slot(90, 82), ...slot(90, 94), ...slot(90, 106),
    ]),
    mismatchLength: () => cutAll([
      ...slot(90, 34), ...slot(90, 46), ...slot(90, 58, { L: 80 }),
      ...slot(90, 70), ...slot(90, 82), ...slot(90, 94), ...slot(90, 106),
    ]),
    mismatchDepth: () => cutAll([
      ...slot(90, 34), ...slot(90, 46), ...slot(90, 58, { depth: 12 }),
      ...slot(90, 70), ...slot(90, 82), ...slot(90, 94), ...slot(90, 106),
    ]),
    pitchIrregular: () => cutAll(array([34, 46, 58, 70, 82, 94, 114])),
    alignment: () => cutAll([
      ...slot(90, 34), ...slot(90, 46), ...slot(93, 58),
      ...slot(90, 70), ...slot(90, 82), ...slot(90, 94), ...slot(90, 106),
    ]),
    partialThrough: () => cutAll([
      ...slot(90, 34), ...slot(90, 46), ...slot(90, 58, { thru: true }),
      ...slot(90, 70), ...slot(90, 82), ...slot(90, 94), ...slot(90, 106),
    ]),
    throughArray: () => cutAll(array(YS, { thru: true })),
    shallowArray: () => cutAll(array(YS, { depth: 6 })),
    skinThin: () => cutAll(array(YS, { depth: 17.5 })),
    singleSlot: () => cutAll(slot(90, 70)),
    twoSlots: () => cutAll([...slot(90, 58), ...slot(90, 82)]),
    fourSlots: () => cutAll(array([46, 58, 70, 82])),
    rectSlots: () => cutAll(array(YS, { rect: true })),
    plainPocket: () => cutAll([box(60, 50, 12, 120, 110, 19)]),
    dadoGroove: () => cutAll([box(-1, 60.8, 12, 181, 79.2, 19)]),
    ventArray: () => cutAll(
      [30, 50, 70, 90, 110].flatMap((y) =>
        slot(90, y, { L: 56, W: 8, thru: true }))),
    plain: () => box(0, 0, 0, 50, 40, 18),
    // Vertical pattern (slots along Y) so the guides
    // clamp placement clears the pattern on the sheet.
    bottomSheetPart: () => cutAll([
      box(140, 8, -1, 170, 30, 4),
      ...YS.flatMap((x) => [
        box(x - 3, 38, -1, x + 3, 102, 15),
        cylZ(x, 38, -1, 3, 16),
        cylZ(x, 102, -1, 3, 16),
      ]),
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

const kerfLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "kerfbend") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = { kerfbend: { fly: true, dia_mm: 5 } };

describe("kerf bend detection (v428kerfbend)", () => {
  test("config: kerfbend.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(
      { kerfbend: { fly: true, dia_mm: 5, bend_radius_mm: 40, bend_angle_deg: 90 } },
      "test",
    ) as Obj;
    expect(ok.kerfbend.fly).toBe(true);
    expect(() =>
      validatePreferences({ kerfbend: { fly: "yes" } }, "test"),
    ).toThrow(/kerfbend/);
    expect(() =>
      validatePreferences({ kerfbend: { fly: true, dia_mm: -5 } }, "test"),
    ).toThrow(/kerfbend/);
    expect(() =>
      validatePreferences(
        { kerfbend: { fly: true, bend_radius_mm: 40 } }, "test"),
    ).toThrow(/kerfbend/);
    expect(() =>
      validatePreferences(
        { kerfbend: { fly: true, bend_radius_mm: 40, bend_angle_deg: 270 } },
        "test"),
    ).toThrow(/kerfbend/);
    expect(() =>
      validatePreferences(
        { kerfbend: { fly: true, ball_dia_mm: 5 } }, "test"),
    ).toThrow(/kerfbend/);
  });

  test("default off: base census, pattern unnamed generic pocket", async () => {
    const { man } = await classify("top");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D15.00", "PROFILE_THRU",
    ]);
    expect(kerfLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("kerfbend"))).toBe(false);
    const bottom = await classify("bottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual([
      "PROFILE_THRU",
    ]);
    expect(bottom.man.flags.some((f) => f.includes("kerfbend"))).toBe(false);
  }, 1_800_000);

  test("opt-in top: KERFBEND measured pitch/land/skin, pocket consumed, bend unmeasured named", async () => {
    const { man, dxfs } = await classify("top", FLY);
    const dd = kerfLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("KERFBEND");
    expect(dd[0]!.centres).toEqual(YS.map((y) => [90, y]));
    const rec = dd[0]!.est.kerfbend;
    expect(rec.centres_mm).toEqual(YS.map((y) => [90, y]));
    expect(rec.slot_length_mm).toBeCloseTo(110, 3);
    expect(rec.slot_width_mm).toBeCloseTo(6, 3);
    expect(rec.depth_mm).toBeCloseTo(15, 3);
    expect(rec.thickness_mm).toBeCloseTo(18, 3);
    expect(rec.skin_mm).toBeCloseTo(3, 3);
    expect(rec.pitch_mm).toBeCloseTo(12, 3);
    expect(rec.pitch_dev_mm).toBeCloseTo(0, 3);
    expect(rec.land_mm).toBeCloseTo(6, 3);
    expect(rec.edge_land_mm).toBeCloseTo(31, 3);
    expect(rec.pattern_span_mm).toBeCloseTo(78, 3);
    expect(rec.tool_dia_mm).toBeCloseTo(5, 3);
    expect(rec.bend).toBeUndefined();
    expect(dxfs.has(dd[0]!.layer)).toBe(true);
    expect(man.layers.some((l) => l.layer === "POCKET_D15.00")).toBe(false);
    const flag = flagWith(man, "kerfbend_detected")!;
    expect(flag).toContain("12.00");
    expect(flag.toLowerCase()).toContain("skin");
    expect(flag.toLowerCase()).toContain("bend unmeasured");
    expect(flagWith(man, "kerfbend_not_flown")).toBeUndefined();
  }, 1_800_000);

  test("two patterns: each named flown", async () => {
    const two = await classify("twoPatterns", FLY);
    expect(kerfLayers(two.man).length).toBe(2);
    expect(
      two.man.flags.filter((f) => f.includes("kerfbend_detected")).length,
    ).toBe(2);
  }, 1_800_000);

  test("crib largest fitting tool flies; recorded bend measured; insufficient/tight/no-tool/mismatch refused", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM3.00", kind: "endmill", dia_mm: 3, native_label: "3mm" },
        { id: "EM5.00", kind: "endmill", dia_mm: 5, native_label: "5mm" },
        { id: "EM12.00", kind: "endmill", dia_mm: 12, native_label: "12mm" },
      ],
    });
    const { man } = await classify(
      "top", { kerfbend: { fly: true } }, crib as Obj);
    expect(kerfLayers(man).length).toBe(1);
    expect(kerfLayers(man)[0]!.est.kerfbend.tool_dia_mm).toBeCloseTo(5, 3);
    expect(flagWith(man, "kerfbend_detected")).toContain("crib");

    const bendJob = await classify("top", {
      kerfbend: { fly: true, dia_mm: 5, bend_radius_mm: 40, bend_angle_deg: 90 },
    });
    const brec = kerfLayers(bendJob.man)[0]!.est.kerfbend;
    const neutral = (40 + 1.5) * Math.PI / 2;
    expect(brec.bend.radius_mm).toBeCloseTo(40, 3);
    expect(brec.bend.angle_deg).toBeCloseTo(90, 3);
    expect(brec.bend.neutral_arc_mm).toBeCloseTo(neutral, 2);
    expect(brec.bend.clearance_mm).toBeCloseTo(78 - neutral, 2);
    expect(brec.bend.outer_strain_ratio).toBeCloseTo(1.5 / 41.5, 4);
    expect(flagWith(bendJob.man, "kerfbend_detected")!.toLowerCase())
      .toContain("bend clearance");

    const cases: [Obj, Obj | undefined, RegExp][] = [
      [{ kerfbend: { fly: true, dia_mm: 5, bend_radius_mm: 80, bend_angle_deg: 90 } },
        undefined, /bend|clearance|pattern|arc/],
      [{ kerfbend: { fly: true, dia_mm: 5, bend_radius_mm: 10, bend_angle_deg: 45 } },
        undefined, /bend|strain|tight|skin/],
      [{ kerfbend: { fly: true, dia_mm: 8 } }, undefined, /tool|dia|width|match/],
      [{ kerfbend: { fly: true, dia_mm: 1 } }, undefined, /tool|dia|width|match/],
      [{ kerfbend: { fly: true } },
        validateToolCrib({
          version: 1,
          tools: [
            { id: "EM12.00", kind: "endmill", dia_mm: 12, native_label: "12mm" },
            { id: "BN5.00", kind: "ball-nose", dia_mm: 5, native_label: "5mm" },
          ],
        }) as Obj, /tool|crib|endmill/],
    ];
    for (const [cfg, crib2, re] of cases) {
      const r = await classify("top", cfg, crib2);
      expect(kerfLayers(r.man)).toEqual([]);
      const flag = flagWith(r.man, "kerfbend_not_flown")!;
      expect(flag).toBeDefined();
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|hand/);
      expect(r.man.layers.some((l) => l.layer === "POCKET_D15.00")).toBe(true);
    }
  }, 1_800_000);

  test("bottom: SIDE_B measured skin, pocket flags consumed", async () => {
    const { man } = await classify("bottom", FLY);
    const dd = kerfLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("KERFBEND_SIDE_B");
    expect(dd[0]!.est.kerfbend.edge).toBe("bottom");
    expect(dd[0]!.est.kerfbend.depth_mm).toBeCloseTo(15, 3);
    expect(dd[0]!.est.kerfbend.skin_mm).toBeCloseTo(3, 3);
    const flag = flagWith(man, "kerfbend_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
  }, 1_800_000);

  test("hostile classify: neighbour/edge/merged/partial/mismatch/pitch/alignment/skin named, census stands", async () => {
    const cases: [string, RegExp][] = [
      ["neighbourHole", /neighbour|hole|land|clearance/],
      ["edgeClose", /edge|profile|land|clearance/],
      ["merged", /merged|land|pitch/],
      ["extraSlot", /partial|pitch|ambiguous/],
      ["mismatchWidth", /mismatch|width|ambiguous/],
      ["mismatchLength", /mismatch|length|ambiguous/],
      ["mismatchDepth", /mismatch|depth|skin|ambiguous/],
      ["pitchIrregular", /pitch|ambiguous/],
      ["alignment", /align|straight|ambiguous/],
      ["partialThrough", /partial|through|skin|ambiguous/],
      ["throughArray", /through|skin|sever|ambiguous/],
      ["shallowArray", /skin|depth|ambiguous/],
      ["skinThin", /skin|depth|ambiguous/],
    ];
    for (const [name, re] of cases) {
      const { man } = await classify(name, FLY);
      expect(kerfLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("kerfbend_not_flown") || f.includes("kerfbend_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name}: no kerfbend flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|move|hand/);
      expect(man.layers.some((l) => l.operation === "profile")).toBe(true);
    }
  }, 1_800_000);

  test("controls unchanged opt-in, no kerfbend flag/layer, never double-flown", async () => {
    for (const name of [
      "singleSlot", "twoSlots", "fourSlots", "rectSlots",
      "plainPocket", "dadoGroove", "ventArray",
    ]) {
      const { man } = await classify(name, FLY);
      expect(kerfLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("kerfbend"))).toBe(false);
    }
    // Ventslot opt-in too: ventslot owns its array,
    // kerfbend never double-flies it.
    const both = await classify("ventArray", {
      ...FLY, ventslot: { fly: true, dia_mm: 6 },
    });
    expect(both.man.layers.filter((l) => l.operation === "ventslot").length)
      .toBe(1);
    expect(kerfLayers(both.man)).toEqual([]);
    // Dado + fold opt-ins too on the pattern:
    // kerfbend owns it.
    const dado = await classify("top", {
      ...FLY, dado: { fly: true, dia_mm: 5 },
      foldvgroove: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 32 },
    });
    expect(kerfLayers(dado.man).length).toBe(1);
    expect(dado.man.layers.filter((l) => l.operation === "dado"))
      .toEqual([]);
    expect(dado.man.layers.filter((l) => l.operation === "foldvgroove"))
      .toEqual([]);
  }, 1_800_000);
});

describe("kerf bend e2e", () => {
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

  test("top: kerfbend contour < profile, gcode+sim clean skin/lands preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planDd = chosen(job).layers.find((l: Obj) => l.operation === "kerfbend");
    expect(planDd).toBeDefined();
    expect(planDd.kind).toBe("endmill");
    expect(planDd.note.toLowerCase()).toContain("kerf");
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.operation === "kerfbend");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(profIdx).toBeGreaterThan(ddIdx);
    expect(ops.some((o) => o.layer === "POCKET_D15.00")).toBe(false);
    const feeds = (ops[ddIdx]!.moves as Obj[]).filter((m) => m.t === "feed");
    // Blind depth: feed reaches the floor Z3 (skin
    // preserved below) in every slot, never below it.
    for (const y of YS) {
      expect(feeds.some((m) =>
        Math.abs(m.y - y) < 1.01 && Math.abs(m.z - 3) < 0.01)).toBe(true);
    }
    expect(Math.min(...feeds.map((m) => m.z))).toBeGreaterThan(2.99);
    expect(ops[ddIdx]!.notes.join(" ").toLowerCase()).toContain("skin");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `kerfbend top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
    expect(offJob.layers.some((l: Obj) => l.operation === "kerfbend")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("kerfbend"))).toBe(false);
  }, 1_800_000);

  test("bottom sheet: side-B kerfbend < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "280x190x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planDd = chosen(job).layers.find((l: Obj) => l.operation === "kerfbend");
    expect(planDd).toBeDefined();
    expect(planDd.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.operation === "kerfbend");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planDd.layer.split("__")[0]),
    );
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(ops[ddIdx]!.side).toBe("B");
    expect(profIdx).toBeGreaterThan(ddIdx);
    expect(job.flags.some((f: string) => f.includes("kerfbend_not_flown"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `kerfbend bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom kerfbend stripped + named, no kerfbend cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("kerfbend_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some((l: Obj) => l.operation === "kerfbend")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "kerfbend")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 1_800_000);

  test("hostile record + kerfbend-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const cutMoves = JSON.parse(pristine) as Obj;
    for (const o of cutMoves.toolpaths.operations) {
      if (o.operation !== "kerfbend") continue;
      for (const m of o.moves) if (m.t === "feed" && m.z < 15) m.z -= 3;
    }
    writeFileSync(jobPath, JSON.stringify(cutMoves));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie"),
    ).toBe(true);

    for (const patch of [
      { slot_width_mm: 8 },
      { slot_length_mm: 30 },
      { depth_mm: 12 },
      { skin_mm: 6 },
      { thickness_mm: 20 },
      { tool_dia_mm: 8 },
      { pitch_mm: 10 },
      { land_mm: 3 },
      { pattern_span_mm: 60 },
      { centres_mm: YS.map((y, i) => [90, i === 6 ? 110 : y]) },
      {
        bend: {
          radius_mm: 40, angle_deg: 90, neutral_arc_mm: 65.19,
          clearance_mm: 0, outer_strain_ratio: 0.036,
        },
      },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find((l: Obj) => l.operation === "kerfbend").est.kerfbend,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/kerfbend/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("kerfbend");
    }
    writeFileSync(jobPath, pristine);
  }, 1_800_000);

  test("clamp in kerf pattern: generator refuses by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const dd = job.layers.find((l: Obj) => l.operation === "kerfbend");
    expect(dd).toBeDefined();
    const [cx, cy] = dd.centres[3];
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP", x_mm: cx, y_mm: cy,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/kerfbend.*clamp|clamp.*kerfbend/i);
  }, 1_800_000);
});
