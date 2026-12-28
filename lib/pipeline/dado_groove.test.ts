// v428dadoedge — dado/housing groove flown/measured
// (Round 45 refill).
//
// Verify-first on base v4 b5a7d45d (probe, TMPDIR=
// tmp-scratch, node_modules copied sibling bridlecorner,
// never bun install; plate 160x120x18, rectangular
// flat-floor groove width 18.4 depth 6):
// - top through (span y0..120) / stopped (y20..100) /
//   horizontal: POCKET_D6.00 + PROFILE_THRU, no flags —
//   generic pocket flies the rectangle but groove
//   width/depth/terminations and mating shelf
//   clearance are unnamed/unmeasured.
// - bottom through/stopped: PROFILE_THRU only +
//   generic "POCKET NOT FROM TOP (second-side pocket)"
//   flag footprint 18.40x120.00/80.00 depth 6 — no
//   side-B dado layer, clearance unmeasured.
// - dado config key: not a known opt-in.
// Distinct from fluting (concave half-round channel),
// tslot/dovetail (undercut/slanted walls): dado =
// rectangular flat floor + vertical walls, shelf
// housing. Not already flown+clearance-measured, so
// no biscuit/domino pivot.
//
// Slice shape (M2): opt-in ONLY (config dado.fly=true,
// default off byte-identical). Classifier measures
// span/width/depth/floor/walls/terminations
// (through vs stopped) from the solid; mating
// clearance measured against a recorded shelf
// thickness or exactly-one span-matching shelf part
// in the job, else named unmeasured. Flown only with
// recorded config/crib endmill matching the groove
// (exact-width single pass or smaller-bit multi-pass
// contour+passes, tool data never invented, no silent
// substitution) before profile, artifacts consumed,
// floor/wall surfaces preserved, stopped corners
// leave the recorded tool-radius fillet (named).
// Bottom dado side-B only in a ready flip mirrored;
// no-flip strip+name, never side A. Ambiguous/
// partial/no-tool/mismatch/neighbour/clamp/hostile
// refused by name binding+remedy, census stands;
// fluting/tslot/dovetail/plain-pocket controls
// unchanged, never double-flown. Sim declares exactly
// the validated groove void; hostile record fails by
// name generator+sim; undeclared overcut gouge/oopsie.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/dado_groove.test.ts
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
  root = mkdtempSync(join(SCRATCH, "dadogroove-"));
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
  const cylX = (r: number, len: number, x0: number, y: number, z: number) =>
    raw.translate(
      raw.rotate(raw.makeCylinder(r, len),
        { point: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 1, z: 0 } },
        Math.PI / 2),
      x0, y, z);
  const cutAll = (cutters: ShapeHandle[], base?: ShapeHandle) => {
    let p = base ?? plate();
    for (const c of cutters) p = cut(p, c);
    return p;
  };
  // Groove width 18.4 (x 70.8..89.2), depth 6, span y.
  const groove = (y0 = -1, y1 = 121, z0 = 12, z1 = 19, x0 = 70.8) =>
    box(x0, y0, z0, x0 + 18.4, y1, z1);
  const variants: Record<string, () => ShapeHandle> = {
    through: () => cutAll([groove()]),
    stopped: () => cutAll([groove(20, 100)]),
    horiz: () => cutAll([box(-1, 50.8, 12, 161, 69.2, 19)]),
    bottom: () => cutAll([groove(-1, 121, -1, 6)]),
    bottomStopped: () => cutAll([groove(20, 100, -1, 6)]),
    two: () => cutAll([groove(-1, 121, 12, 19, 30), groove(-1, 121, 12, 19, 110)]),
    merged: () => cutAll([groove(-1, 121, 12, 19, 60), groove(-1, 121, 12, 19, 79.4)]),
    neighbourHole: () => cutAll([groove(), cylZ(92.7, 60, -1, 3, 20)]),
    edgeClose: () => cutAll([groove(-1, 121, 12, 19, 1)]),
    partialStep: () => cutAll([
      groove(-1, 60, 12, 19), groove(60, 121, 9, 19),
    ]),
    plainPocket: () => cutAll([box(50, 40, 12, 110, 80, 19)]),
    plainHole: () => cutAll([cylZ(80, 60, -1, 3, 20)]),
    fluting: () => cutAll([
      cylX(6, 70, 45, 60, 18),
      raw.translate(raw.makeSphere(6), 45, 60, 18),
      raw.translate(raw.makeSphere(6), 115, 60, 18),
    ]),
    // Dovetail-ish slanted-wall groove (trapezoid prism).
    dovetailish: () => {
      const pts = [
        { x: 74, y: -1, z: 19 }, { x: 86, y: -1, z: 19 },
        { x: 90, y: -1, z: 12 }, { x: 70, y: -1, z: 12 },
      ];
      const face = raw.makeFace(raw.makeWire(
        pts.map((p, i) => raw.makeLineEdge(p, pts[(i + 1) % 4])),
      ));
      return cutAll([raw.extrude(face, 0, 122, 0)]);
    },
    // Edge groove (tongue/groove territory): open along
    // the west edge, one wall only.
    edgeGroove: () => cutAll([box(-1, 50.8, 12, 12, 69.2, 19)]),
    plain: () => box(0, 0, 0, 50, 40, 18),
    bottomSheetPart: () => cutAll([
      groove(-1, 121, -1, 6), box(120, 8, -1, 150, 30, 4),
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
  // Panel + exactly-one shelf board (thickness 18,
  // span 120 matching the through dado).
  compound("shelfJob", [
    load(steps.get("through")!),
    box(200, 0, 0, 280, 120, 18),
  ]);
  compound("twoShelves", [
    load(steps.get("through")!),
    box(200, 0, 0, 280, 120, 18),
    box(200, 140, 0, 280, 260, 18),
  ]);
  compound("thickShelf", [
    load(steps.get("through")!),
    box(200, 0, 0, 280, 120, 19),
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

const dadoLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "dado") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = { dado: { fly: true, dia_mm: 6 } };

describe("dado groove detection (v428dadoedge)", () => {
  test("config: dado.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(
      { dado: { fly: true, dia_mm: 6, shelf_thickness_mm: 18 } }, "test",
    ) as Obj;
    expect(ok.dado.fly).toBe(true);
    expect(() =>
      validatePreferences({ dado: { fly: "yes" } }, "test"),
    ).toThrow(/dado/);
    expect(() =>
      validatePreferences({ dado: { fly: true, dia_mm: -6 } }, "test"),
    ).toThrow(/dado/);
    expect(() =>
      validatePreferences(
        { dado: { fly: true, shelf_thickness_mm: 0 } }, "test",
      ),
    ).toThrow(/dado/);
    expect(() =>
      validatePreferences(
        { dado: { fly: true, ball_dia_mm: 12 } }, "test",
      ),
    ).toThrow(/dado/);
  });

  test("default off: base census, groove unnamed generic pocket/second-side", async () => {
    const { man } = await classify("through");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D6.00", "PROFILE_THRU",
    ]);
    expect(dadoLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("dado"))).toBe(false);
    const bottom = await classify("bottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual(["PROFILE_THRU"]);
    expect(flagWith(bottom.man, "POCKET NOT FROM TOP")).toBeDefined();
    expect(bottom.man.flags.some((f) => f.includes("dado"))).toBe(false);
  }, 120_000);

  test("opt-in through: DADO measured span/width/depth/terminations, pocket consumed, clearance unmeasured named", async () => {
    const { man, dxfs } = await classify("through", FLY);
    const dd = dadoLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("DADO");
    expect(dd[0]!.centres).toEqual([[80, 60]]);
    const rec = dd[0]!.est.dado;
    expect(rec.start_mm).toEqual([80, 0]);
    expect(rec.end_mm).toEqual([80, 120]);
    expect(rec.start_form).toBe("through");
    expect(rec.end_form).toBe("through");
    expect(rec.width_mm).toBeCloseTo(18.4, 3);
    expect(rec.depth_mm).toBeCloseTo(6, 3);
    expect(rec.span_mm).toBeCloseTo(120, 3);
    expect(rec.tool_dia_mm).toBeCloseTo(6, 3);
    expect(rec.mating).toBeUndefined();
    expect(dxfs.has(dd[0]!.layer)).toBe(true);
    expect(man.layers.some((l) => l.operation === "pocket")).toBe(false);
    const flag = flagWith(man, "dado_detected")!;
    expect(flag).toContain("18.40");
    expect(flag.toLowerCase()).toContain("clearance unmeasured");
    expect(flagWith(man, "dado_not_flown")).toBeUndefined();
  }, 60_000);

  test("stopped + horizontal + exact-width tool: measured terminations, single-pass tool", async () => {
    const st = await classify("stopped", FLY);
    const rec = dadoLayers(st.man)[0]!.est.dado;
    expect(rec.start_mm).toEqual([80, 20]);
    expect(rec.end_mm).toEqual([80, 100]);
    expect(rec.start_form).toBe("stopped");
    expect(rec.end_form).toBe("stopped");
    expect(rec.corner_radius_mm).toBeCloseTo(3, 3);
    const hz = await classify("horiz", FLY);
    const hrec = dadoLayers(hz.man)[0]!.est.dado;
    expect(hrec.start_mm).toEqual([0, 60]);
    expect(hrec.end_mm).toEqual([160, 60]);
    expect(hrec.width_mm).toBeCloseTo(18.4, 3);
    const exact = await classify(
      "through", { dado: { fly: true, dia_mm: 18.4 } });
    expect(dadoLayers(exact.man)[0]!.est.dado.tool_dia_mm)
      .toBeCloseTo(18.4, 3);
    expect(flagWith(exact.man, "dado_detected")!.toLowerCase())
      .toContain("exact-width");
  }, 120_000);

  test("crib endmill flies; recorded shelf clearance measured; interference/no-tool/mismatch refused", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        { id: "EM12.70", kind: "endmill", dia_mm: 12.7, native_label: "1/2in" },
      ],
    });
    const { man } = await classify(
      "through", { dado: { fly: true } }, crib as Obj);
    expect(dadoLayers(man).length).toBe(1);
    expect(dadoLayers(man)[0]!.est.dado.tool_dia_mm).toBeCloseTo(12.7, 3);
    expect(flagWith(man, "dado_detected")).toContain("crib");

    const shelf = await classify("through", {
      dado: { fly: true, dia_mm: 6, shelf_thickness_mm: 18 },
    });
    const srec = dadoLayers(shelf.man)[0]!.est.dado;
    expect(srec.mating.shelf_thickness_mm).toBeCloseTo(18, 3);
    expect(srec.mating.clearance_mm).toBeCloseTo(0.4, 3);
    expect(flagWith(shelf.man, "dado_detected")!.toLowerCase())
      .toContain("clearance 0.40");

    const cases: [Obj, Obj | undefined, RegExp][] = [
      [{ dado: { fly: true, dia_mm: 6, shelf_thickness_mm: 19 } },
        undefined, /interference|shelf|clearance/],
      [{ dado: { fly: true, dia_mm: 25 } }, undefined, /tool|dia|wide|width/],
      [{ dado: { fly: true } },
        validateToolCrib({
          version: 1,
          tools: [
            { id: "EM25.40", kind: "endmill", dia_mm: 25.4, native_label: "25.40 mm" },
            { id: "BN12.00", kind: "ball-nose", dia_mm: 12, native_label: "12mm" },
          ],
        }) as Obj, /tool|crib|endmill/],
    ];
    for (const [cfg, crib2, re] of cases) {
      const r = await classify("through", cfg, crib2);
      expect(dadoLayers(r.man)).toEqual([]);
      const flag = flagWith(r.man, "dado_not_flown")!;
      expect(flag).toBeDefined();
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|hand/);
      // Census stands: generic pocket still there.
      expect(r.man.layers.some((l) => l.operation === "pocket")).toBe(true);
    }
  }, 180_000);

  test("bottom + bottom stopped: SIDE_B measured, second-side artifact consumed", async () => {
    const { man } = await classify("bottom", FLY);
    const dd = dadoLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("DADO_SIDE_B");
    expect(dd[0]!.est.dado.edge).toBe("bottom");
    expect(dd[0]!.est.dado.depth_mm).toBeCloseTo(6, 3);
    expect(flagWith(man, "POCKET NOT FROM TOP")).toBeUndefined();
    const flag = flagWith(man, "dado_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
    const st = await classify("bottomStopped", FLY);
    expect(dadoLayers(st.man)[0]!.est.dado.start_form).toBe("stopped");
  }, 120_000);

  test("two dados + shelf part mating: each named; exactly-one shelf clearance measured, two shelves unmeasured, thick shelf named", async () => {
    const two = await classify("two", FLY);
    expect(dadoLayers(two.man).length).toBe(2);
    expect(
      two.man.flags.filter((f) => f.includes("dado_detected")).length,
    ).toBe(2);
    const job = await classify("shelfJob", FLY);
    const rec = dadoLayers(job.man)[0]!.est.dado;
    expect(rec.mating.shelf_thickness_mm).toBeCloseTo(18, 3);
    expect(rec.mating.clearance_mm).toBeCloseTo(0.4, 3);
    expect(job.man.flags.some((f) =>
      f.toLowerCase().includes("clearance 0.40"))).toBe(true);
    const twoS = await classify("twoShelves", FLY);
    expect(dadoLayers(twoS.man)[0]!.est.dado.mating).toBeUndefined();
    const thick = await classify("thickShelf", FLY);
    expect(dadoLayers(thick.man)[0]!.est.dado.mating).toBeUndefined();
    expect(thick.man.flags.some((f) =>
      f.toLowerCase().includes("interference"))).toBe(true);
  }, 180_000);

  test("hostile classify: neighbour/edge-close/merged/partial-step named, census stands", async () => {
    const cases: [string, RegExp][] = [
      ["neighbourHole", /neighbour|hole|land|clearance/],
      ["edgeClose", /edge|profile|land|clearance/],
      ["merged", /merged|land|neighbour/],
      ["partialStep", /partial|step|depth|ambiguous/],
    ];
    for (const [name, re] of cases) {
      const { man } = await classify(name, FLY);
      expect(dadoLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("dado_not_flown") || f.includes("dado_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name}: no dado flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|move|hand/);
      expect(man.layers.some((l) => l.operation === "pocket")).toBe(true);
    }
  }, 300_000);

  test("controls unchanged opt-in, no dado flag/layer, never double-flown", async () => {
    for (const name of [
      "plainPocket", "plainHole", "fluting", "dovetailish", "edgeGroove",
    ]) {
      const { man } = await classify(name, FLY);
      expect(dadoLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("dado"))).toBe(false);
    }
    const both = await classify("fluting", {
      ...FLY, fluting: { fly: true, radius_mm: 6 },
    });
    expect(dadoLayers(both.man)).toEqual([]);
    expect(
      both.man.layers.filter((l) => l.operation === "fluting").length,
    ).toBe(1);
  }, 300_000);
});

describe("dado groove e2e", () => {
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

  test("top through: dado contour/passes < profile, gcode+sim clean floor/walls preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("through")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planDd = chosen(job).layers.find((l: Obj) => l.operation === "dado");
    expect(planDd).toBeDefined();
    expect(planDd.kind).toBe("endmill");
    expect(planDd.note.toLowerCase()).toContain("dado");
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.operation === "dado");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(profIdx).toBeGreaterThan(ddIdx);
    expect(ops.some((o) => o.operation === "pocket")).toBe(false);
    const feeds = (ops[ddIdx]!.moves as Obj[]).filter((m) => m.t === "feed");
    // Multi-pass across the 18.4 width with dia 6:
    // outermost pass centres at x 73.8 / 86.2 (walls
    // 70.8 / 89.2), floor Z 12.
    expect(feeds.some((m) =>
      Math.abs(m.x - 73.8) < 0.01 && Math.abs(m.z - 12) < 0.01)).toBe(true);
    expect(feeds.some((m) =>
      Math.abs(m.x - 86.2) < 0.01 && Math.abs(m.z - 12) < 0.01)).toBe(true);
    expect(ops[ddIdx]!.notes.join(" ").toLowerCase()).toContain("floor");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `dado top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
      `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);

    const off = await runJob(
      "e2e-off", steps.get("through")!,
      { toolplan: { tool_change_seconds: 120 } },
    );
    const offJob = readJob(off.out);
    expect(offJob.layers.some((l: Obj) => l.operation === "dado")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("dado"))).toBe(false);
  }, 300_000);

  test("stopped: toolpaths+sim clean, corner fillet declared", async () => {
    const { out, ctx } = await runJob(
      "e2e-stopped", steps.get("stopped")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `dado stopped e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
      `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
  }, 300_000);

  test("bottom sheet: side-B dado < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "380x200x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planDd = chosen(job).layers.find((l: Obj) => l.operation === "dado");
    expect(planDd).toBeDefined();
    expect(planDd.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.operation === "dado");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planDd.layer.split("__")[0]),
    );
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(ops[ddIdx]!.side).toBe("B");
    expect(profIdx).toBeGreaterThan(ddIdx);
    expect(job.flags.some((f: string) => f.includes("dado_not_flown"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `dado bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom dado stripped + named, no dado cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("dado_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some((l: Obj) => l.operation === "dado")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "dado")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);

  test("hostile record + groove-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("through")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const grooveCut = JSON.parse(pristine) as Obj;
    for (const o of grooveCut.toolpaths.operations) {
      if (o.operation !== "dado") continue;
      for (const m of o.moves) if (m.t === "feed" && m.z < 15) m.x += 3;
    }
    writeFileSync(jobPath, JSON.stringify(grooveCut));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie"),
    ).toBe(true);

    for (const patch of [
      { width_mm: 20 },
      { depth_mm: 9 },
      { tool_dia_mm: 25 },
      { span_mm: 100 },
      { corner_radius_mm: 9 },
      { mating: { shelf_thickness_mm: 18, clearance_mm: 2, source: "recorded" } },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find((l: Obj) => l.operation === "dado").est.dado,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/dado/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("dado");
    }
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in groove band: generator refuses by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("through")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const dd = job.layers.find((l: Obj) => l.operation === "dado");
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
      .rejects.toThrow(/dado.*clamp|clamp.*dado/i);
  }, 300_000);
});
