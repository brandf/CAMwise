// v428hingecup — hinge cup boring flown/measured
// (Round 48 refill).
//
// Verify-first on base v4 edbc2c3e (probe, TMPDIR=
// tmp-scratch, node_modules copied sibling
// biscuitslot, never bun install; plate 160x120x18,
// cup D35 depth 12 centre (23,60), pilots D3 depth 8
// at (23,37.5)/(23,82.5) spacing 45):
// - top: DRILL_D3.00_D8.00 + POCKET_D12.00 +
//   PROFILE_THRU, no flags — generic pocket + generic
//   drills; cup dia/depth/floor, pilot pattern,
//   edge distance and hinge seat unnamed.
// - bottom: PROFILE_THRU only + POCKET NOT FROM TOP
//   35x35 depth 12 + two HOLE NOT FROM TOP D3 depth 8
//   flags — no side-B hinge cup.
// - hingecup config key: unknown-key refusal.
// A shallow wide round blind cup (dia 24..42, depth
// 7..15, depth < 0.6x dia) with exactly two equal
// blind pilot holes (dia 2..5.5, spacing 32..58,
// midpoint at the cup centre) is hinge-cup territory,
// distinct from a plain pocket/bore (no pilot
// pattern / through / outside class), a mortise or
// biscuit slot (rectangular) and a dado (groove).
// Not already flown+seat-measured, so no pivot.
//
// Slice shape (M2): opt-in ONLY (config
// hingecup.fly=true, default off byte-identical).
// Classifier measures cup centre/dia/depth/floor,
// pilot centres/dia/depth/spacing/offset, edge
// distance/land from the solid; hinge seat measured
// against recorded hinge dims, else named unmeasured.
// Cup flown before profile only with a recorded
// config/crib endmill no wider than the cup (exact-dia
// plunge or smaller-bit contour + concentric clearing
// rings; tool/hinge data never invented, ball-nose/
// wider refused); pilots fly as the measured drill
// layers (side-B drill in a flip). Bottom cup side-B
// only in a ready flip mirrored; no-flip strip+name,
// never side A. Ambiguous/partial/no-tool/mismatch/
// neighbour/clamp/hostile refused by name
// binding+remedy, census stands; plain pocket/bore/
// mortise/biscuit/dado controls unchanged, never
// double-flown. Sim declares exactly the validated
// cup disc; hostile record fails by name
// generator+sim; undeclared overcut gouge/oopsie.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/hinge_cup.test.ts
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
  root = mkdtempSync(join(SCRATCH, "hingecup-"));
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
  // Hinge cup D35 depth 12 centre (23,60) (edge
  // distance 23, edge land 5.5) + pilots D3 depth 8
  // spacing 45. Top floor z6 / bottom floor z12.
  const cup = (cx = 23, cy = 60, bottom = false) =>
    cylZ(cx, cy, bottom ? -1 : 6, 17.5, 13);
  const pilots = (cx = 23, cy = 60, bottom = false) => [
    cylZ(cx, cy - 22.5, bottom ? -1 : 10, 1.5, 9),
    cylZ(cx, cy + 22.5, bottom ? -1 : 10, 1.5, 9),
  ];
  const hinge = (cx = 23, cy = 60, bottom = false) =>
    [cup(cx, cy, bottom), ...pilots(cx, cy, bottom)];
  const variants: Record<string, () => ShapeHandle> = {
    top: () => cutAll(hinge()),
    bottom: () => cutAll(hinge(23, 60, true)),
    two: () => cutAll([...hinge(23, 32), ...hinge(23, 88)]),
    merged: () => cutAll([...hinge(60, 60), ...hinge(95, 60)]),
    neighbourHole: () => cutAll([...hinge(), cylZ(44, 60, -1, 3, 20)]),
    edgeClose: () => cutAll(hinge(18, 60)),
    cupOnly: () => cutAll([cup()]),
    onePilot: () => cutAll([cup(), pilots()[0]!]),
    extraPilot: () => cutAll([...hinge(), cylZ(45, 60, 10, 1.5, 9)]),
    pilotMismatch: () => cutAll([
      cup(), cylZ(23, 37.5, 10, 1.5, 9), cylZ(23, 82.5, 13, 2, 6),
    ]),
    pilotSpacing: () => cutAll([
      cup(), cylZ(23, 45, 10, 1.5, 9), cylZ(23, 75, 10, 1.5, 9),
    ]),
    partialStep: () => cutAll([cup(), cylZ(23, 60, 4, 10, 15)]),
    partialHole: () => cutAll([...hinge(), cylZ(23, 60, -1, 3, 20)]),
    plainPocket: () => cutAll([box(50, 40, 12, 110, 80, 19)]),
    roundPocket: () => cutAll([cylZ(80, 60, 13, 10, 6)]),
    boreThru: () => cutAll([cylZ(80, 60, -1, 17.5, 20)]),
    deepMortise: () => cutAll([box(60, 53.8, 6, 100, 66.2, 19)]),
    biscuitSlot: () => cutAll([box(49.8, 48.3, 13, 110.2, 71.7, 19)]),
    dadoGroove: () => cutAll([box(70.8, -1, 12, 89.2, 121, 19)]),
    plainHole: () => cutAll([cylZ(80, 60, -1, 3, 20)]),
    plain: () => box(0, 0, 0, 50, 40, 18),
    bottomSheetPart: () => cutAll([
      ...hinge(23, 60, true), box(120, 8, -1, 150, 30, 4),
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

const hcLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "hingecup") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = { hingecup: { fly: true, dia_mm: 6 } };
const HINGE = {
  hinge_cup_dia_mm: 34.6, hinge_cup_depth_mm: 11.5,
  hinge_pilot_spacing_mm: 45, hinge_pilot_dia_mm: 3,
};

describe("hinge cup detection (v428hingecup)", () => {
  test("config: hingecup.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(
      { hingecup: { fly: true, dia_mm: 6, ...HINGE } }, "test",
    ) as Obj;
    expect(ok.hingecup.fly).toBe(true);
    expect(() =>
      validatePreferences({ hingecup: { fly: "yes" } }, "test"),
    ).toThrow(/hingecup/);
    expect(() =>
      validatePreferences({ hingecup: { fly: true, dia_mm: -6 } }, "test"),
    ).toThrow(/hingecup/);
    expect(() =>
      validatePreferences(
        { hingecup: { fly: true, hinge_cup_dia_mm: 34.6 } }, "test",
      ),
    ).toThrow(/hingecup/);
    expect(() =>
      validatePreferences(
        { hingecup: { fly: true, ball_dia_mm: 12 } }, "test",
      ),
    ).toThrow(/hingecup/);
  });

  test("default off: base census, cup/pilots unnamed generic pocket/drills/second-side", async () => {
    const { man } = await classify("top");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "DRILL_D3.00_D8.00", "POCKET_D12.00", "PROFILE_THRU",
    ]);
    expect(hcLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("hingecup"))).toBe(false);
    const bottom = await classify("bottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual(["PROFILE_THRU"]);
    expect(flagWith(bottom.man, "POCKET NOT FROM TOP")).toBeDefined();
    expect(
      bottom.man.flags.filter((f) => f.includes("HOLE NOT FROM TOP")).length,
    ).toBe(2);
    expect(bottom.man.flags.some((f) => f.includes("hingecup"))).toBe(false);
  }, 120_000);

  test("opt-in top: HINGECUP measured cup/pilots/edge, pocket consumed, pilots drill, seat unmeasured named", async () => {
    const { man, dxfs } = await classify("top", FLY);
    const dd = hcLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("HINGECUP");
    expect(dd[0]!.centres).toEqual([[23, 60]]);
    const rec = dd[0]!.est.hingecup;
    expect(rec.centre_mm).toEqual([23, 60]);
    expect(rec.cup_dia_mm).toBeCloseTo(35, 3);
    expect(rec.depth_mm).toBeCloseTo(12, 3);
    expect(rec.edge_distance_mm).toBeCloseTo(23, 3);
    expect(rec.edge_land_mm).toBeCloseTo(5.5, 3);
    expect(rec.pilot_centres_mm).toEqual([[23, 37.5], [23, 82.5]]);
    expect(rec.pilot_dia_mm).toBeCloseTo(3, 3);
    expect(rec.pilot_depth_mm).toBeCloseTo(8, 3);
    expect(rec.pilot_spacing_mm).toBeCloseTo(45, 3);
    expect(rec.pilot_offset_mm).toBeCloseTo(0, 3);
    expect(rec.tool_dia_mm).toBeCloseTo(6, 3);
    expect(rec.seat).toBeUndefined();
    expect(dxfs.has(dd[0]!.layer)).toBe(true);
    expect(man.layers.some((l) => l.operation === "pocket")).toBe(false);
    expect(man.layers.some((l) => l.operation === "drill")).toBe(true);
    const flag = flagWith(man, "hingecup_detected")!;
    expect(flag).toContain("35.00");
    expect(flag).toContain("45.00");
    expect(flag.toLowerCase()).toContain("seat unmeasured");
    expect(flagWith(man, "hingecup_not_flown")).toBeUndefined();
  }, 60_000);

  test("two cups + exact-dia tool: each named; exact-dia plunge tool", async () => {
    const two = await classify("two", FLY);
    expect(hcLayers(two.man).length).toBe(2);
    expect(
      two.man.flags.filter((f) => f.includes("hingecup_detected")).length,
    ).toBe(2);
    const exact = await classify(
      "top", { hingecup: { fly: true, dia_mm: 35 } });
    expect(hcLayers(exact.man)[0]!.est.hingecup.tool_dia_mm)
      .toBeCloseTo(35, 3);
    expect(flagWith(exact.man, "hingecup_detected")!.toLowerCase())
      .toContain("exact-dia");
  }, 120_000);

  test("crib endmill flies; recorded hinge seat measured; interference/no-tool/mismatch refused", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        { id: "EM12.70", kind: "endmill", dia_mm: 12.7, native_label: "1/2in" },
        { id: "EM40.00", kind: "endmill", dia_mm: 40, native_label: "40mm" },
      ],
    });
    const { man } = await classify(
      "top", { hingecup: { fly: true } }, crib as Obj);
    expect(hcLayers(man).length).toBe(1);
    // Largest crib endmill no wider than the cup.
    expect(hcLayers(man)[0]!.est.hingecup.tool_dia_mm).toBeCloseTo(12.7, 3);
    expect(flagWith(man, "hingecup_detected")).toContain("crib");

    const recJob = await classify("top", {
      hingecup: { fly: true, dia_mm: 6, ...HINGE },
    });
    const srec = hcLayers(recJob.man)[0]!.est.hingecup;
    expect(srec.seat.hinge_cup_dia_mm).toBeCloseTo(34.6, 3);
    expect(srec.seat.dia_clearance_mm).toBeCloseTo(0.4, 3);
    expect(srec.seat.depth_clearance_mm).toBeCloseTo(0.5, 3);
    expect(srec.seat.spacing_diff_mm).toBeCloseTo(0, 3);
    expect(srec.seat.pilot_dia_diff_mm).toBeCloseTo(0, 3);
    expect(flagWith(recJob.man, "hingecup_detected")!.toLowerCase())
      .toContain("seat");

    const cases: [Obj, Obj | undefined, RegExp][] = [
      [{ hingecup: { fly: true, dia_mm: 6, ...HINGE, hinge_cup_dia_mm: 36 } },
        undefined, /interference|seat|hinge|clearance/],
      [{ hingecup: { fly: true, dia_mm: 6, ...HINGE, hinge_cup_depth_mm: 13 } },
        undefined, /interference|bottom|seat|depth/],
      [{ hingecup: { fly: true, dia_mm: 6, ...HINGE, hinge_pilot_spacing_mm: 40 } },
        undefined, /pilot|spacing|seat|mismatch/],
      [{ hingecup: { fly: true, dia_mm: 40 } }, undefined, /tool|dia|wide|width/],
      [{ hingecup: { fly: true } },
        validateToolCrib({
          version: 1,
          tools: [
            { id: "EM40.00", kind: "endmill", dia_mm: 40, native_label: "40mm" },
            { id: "BN9.00", kind: "ball-nose", dia_mm: 9, native_label: "9mm" },
          ],
        }) as Obj, /tool|crib|endmill/],
    ];
    for (const [cfg, crib2, re] of cases) {
      const r = await classify("top", cfg, crib2);
      expect(hcLayers(r.man)).toEqual([]);
      const flag = flagWith(r.man, "hingecup_not_flown")!;
      expect(flag).toBeDefined();
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|hand/);
      expect(r.man.layers.some((l) => l.operation === "pocket")).toBe(true);
    }
  }, 180_000);

  test("bottom: SIDE_B measured, cup second-side artifact consumed, pilots second-side stand", async () => {
    const { man } = await classify("bottom", FLY);
    const dd = hcLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("HINGECUP_SIDE_B");
    expect(dd[0]!.est.hingecup.edge).toBe("bottom");
    expect(dd[0]!.est.hingecup.depth_mm).toBeCloseTo(12, 3);
    expect(flagWith(man, "POCKET NOT FROM TOP")).toBeUndefined();
    expect(
      man.flags.filter((f) => f.includes("HOLE NOT FROM TOP")).length,
    ).toBe(2);
    const flag = flagWith(man, "hingecup_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
  }, 120_000);

  test("hostile classify: neighbour/edge-close/merged/partial/pilot named, census stands", async () => {
    const cases: [string, RegExp][] = [
      ["neighbourHole", /neighbour|hole|land|clearance/],
      ["edgeClose", /edge|profile|land|clearance/],
      ["merged", /merged|land|neighbour/],
      ["cupOnly", /partial|pilot|ambiguous/],
      ["onePilot", /partial|pilot|ambiguous/],
      ["extraPilot", /partial|pilot|ambiguous/],
      ["pilotMismatch", /pilot|mismatch|ambiguous/],
      ["pilotSpacing", /pilot|spacing|land|ambiguous/],
      ["partialStep", /partial|step|depth|ambiguous/],
      ["partialHole", /partial|hole|floor|ambiguous/],
    ];
    for (const [name, re] of cases) {
      const { man } = await classify(name, FLY);
      expect(hcLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("hingecup_not_flown") || f.includes("hingecup_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name}: no hingecup flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|move|hand/);
      expect(man.layers.some((l) => l.operation === "pocket")).toBe(true);
    }
  }, 300_000);

  test("controls unchanged opt-in, no hingecup flag/layer, never double-flown", async () => {
    for (const name of [
      "plainPocket", "roundPocket", "boreThru", "deepMortise",
      "biscuitSlot", "dadoGroove", "plainHole",
    ]) {
      const { man } = await classify(name, FLY);
      expect(hcLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("hingecup"))).toBe(false);
    }
    // All joinery opt-ins on the hinge cup: hingecup
    // owns it, mortise/biscuit/dado never double-fly.
    const both = await classify("top", {
      ...FLY, mortise: { fly: true, dia_mm: 6 },
      biscuit: { fly: true, dia_mm: 6 },
      dado: { fly: true, dia_mm: 6 },
    });
    expect(hcLayers(both.man).length).toBe(1);
    expect(both.man.layers.filter((l) => l.operation === "mortise"))
      .toEqual([]);
    expect(both.man.layers.filter((l) => l.operation === "biscuit"))
      .toEqual([]);
    expect(both.man.layers.filter((l) => l.operation === "dado"))
      .toEqual([]);
    // Biscuit slot with both opt-ins: biscuit owns
    // it, no hingecup double-fly.
    const bisc = await classify("biscuitSlot", {
      ...FLY, biscuit: { fly: true, dia_mm: 6 },
    });
    expect(bisc.man.layers.filter((l) => l.operation === "biscuit").length)
      .toBe(1);
    expect(hcLayers(bisc.man)).toEqual([]);
  }, 300_000);
});

describe("hinge cup e2e", () => {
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

  test("top: hingecup rings < profile, pilots drill, gcode+sim clean floor/wall preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planDd = chosen(job).layers.find((l: Obj) => l.operation === "hingecup");
    expect(planDd).toBeDefined();
    expect(planDd.kind).toBe("endmill");
    expect(planDd.note.toLowerCase()).toContain("hinge");
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.operation === "hingecup");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(profIdx).toBeGreaterThan(ddIdx);
    expect(ops.some((o) => o.operation === "pocket")).toBe(false);
    expect(ops.some((o) => o.operation === "drill")).toBe(true);
    const feeds = (ops[ddIdx]!.moves as Obj[]).filter((m) => m.t === "feed");
    // Outer contour ring radius 17.5-3=14.5 about
    // (23,60), floor Z 6.
    expect(feeds.some((m) =>
      Math.abs(Math.hypot(m.x - 23, m.y - 60) - 14.5) < 0.01 &&
      Math.abs(m.z - 6) < 0.01)).toBe(true);
    expect(ops[ddIdx]!.notes.join(" ").toLowerCase()).toContain("floor");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `hingecup top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
    expect(offJob.layers.some((l: Obj) => l.operation === "hingecup")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("hingecup"))).toBe(false);
  }, 300_000);

  test("bottom sheet: side-B hingecup < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "380x200x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planDd = chosen(job).layers.find((l: Obj) => l.operation === "hingecup");
    expect(planDd).toBeDefined();
    expect(planDd.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.operation === "hingecup");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planDd.layer.split("__")[0]),
    );
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(ops[ddIdx]!.side).toBe("B");
    expect(profIdx).toBeGreaterThan(ddIdx);
    expect(job.flags.some((f: string) => f.includes("hingecup_not_flown"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `hingecup bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom hingecup stripped + named, no hingecup cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("hingecup_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some((l: Obj) => l.operation === "hingecup")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "hingecup")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);

  test("hostile record + hingecup-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const cupCut = JSON.parse(pristine) as Obj;
    for (const o of cupCut.toolpaths.operations) {
      if (o.operation !== "hingecup") continue;
      for (const m of o.moves) if (m.t === "feed" && m.z < 15) m.y += 3;
    }
    writeFileSync(jobPath, JSON.stringify(cupCut));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie"),
    ).toBe(true);

    for (const patch of [
      { cup_dia_mm: 30 },
      { depth_mm: 9 },
      { tool_dia_mm: 40 },
      { pilot_spacing_mm: 30 },
      { edge_distance_mm: 99 },
      { pilot_centres_mm: [[23, 37.5], [23, 80]] },
      {
        seat: {
          hinge_cup_dia_mm: 34.6, hinge_cup_depth_mm: 11.5,
          hinge_pilot_spacing_mm: 45, hinge_pilot_dia_mm: 3,
          dia_clearance_mm: 2, depth_clearance_mm: 0.5,
          spacing_diff_mm: 0, pilot_dia_diff_mm: 0,
        },
      },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find((l: Obj) => l.operation === "hingecup").est.hingecup,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/hingecup/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("hingecup");
    }
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in hinge cup: generator refuses by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const dd = job.layers.find((l: Obj) => l.operation === "hingecup");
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
      .rejects.toThrow(/hingecup.*clamp|clamp.*hingecup/i);
  }, 300_000);
});
