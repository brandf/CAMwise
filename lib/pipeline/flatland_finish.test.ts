// v428flatlandfinish — horizontal flat-area
// (flatland) finishing of terraced flat floors
// (Round 57 refill).
//
// Verify-first on base v4 3255bf85 (plate
// 160x100x18, terraced rectangular flats
// [20,25]..[70,75] depth4 + [90,25]..[140,75]
// depth8): census is generic POCKET_D4.00 +
// POCKET_D8.00 + PROFILE_THRU; chosen plan clears
// adaptive morph spiral at engagement pitch 5.08 mm
// (40% of an unrecorded EM12.70) — clearing, not a
// measured finish: no flat area / Z level / finish
// stepover / cusp / wall-exclusion record is named,
// no config records a finishing stepover or a
// ball-nose/endmill finishing tool, and the sharp
// corners leave 361.3 mm3 extra (sim stock_extra)
// with the generic tool. Spiralfinish is circular
// floors only (rect terraced pockets refuse
// non-circular), waterline steep walls, flowline
// trough boundaries, boundary-raster/scallop 3D
// sculpted, rampentry single-depth rect entry+rings
// — none measures terraced flats at distinct Z
// levels. Gap: measured horizontal flatland
// finishing under opt-in flatlandfinish.fly
// (default off byte-identical generic pockets
// stand) — flats/levels/area measured from the
// solid, recorded config/crib ball-nose or endmill
// only (never invented, no silent substitution),
// fine-stepover raster on the flats only (tool
// centre inset one tool radius from every wall,
// steep-wall passes 0) per stepdown level before
// profile, cusp vs the 40%-dia clearing stepover
// measured, floors/walls preserved sim gouge 0.
// Single-level / nested-overlapping / rounded /
// circular / tool-mismatch / clamp / hostile
// refused by name binding + remedy, generic pocket
// stands; plain/through/profile controls unchanged
// never double-flown. Bottom terraced flats
// side-B ready-flip only, else named.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/flatland_finish.test.ts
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
  root = mkdtempSync(join(SCRATCH, "flatlandfinish-"));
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
    // Terraced flats: 50x50 depth4 + 50x50 depth8.
    terraced: () => cutAll([
      box(20, 25, 14, 70, 75, 19), box(90, 25, 10, 140, 75, 19),
    ]),
    // Three levels depth3/6/9.
    three: () => cutAll([
      box(15, 25, 15, 55, 75, 19), box(65, 25, 12, 105, 75, 19),
      box(115, 25, 9, 150, 75, 19),
    ]),
    // Same-depth pair + single flat: not terraced.
    sameDepth: () => cutAll([
      box(20, 25, 14, 70, 75, 19), box(90, 25, 14, 140, 75, 19),
    ]),
    single: () => cutAll([box(40, 25, 10, 120, 75, 19)]),
    // Nested stepped pocket: outer depth4, inner
    // depth10 — overlapping flats, ambiguous.
    nested: () => cutAll([
      box(40, 20, 14, 120, 80, 19), box(60, 35, 8, 100, 65, 19),
    ]),
    bottom: () => cutAll([
      box(20, 25, -1, 70, 75, 4), box(90, 25, -1, 140, 75, 8),
    ]),
    neighbour: () => cutAll([
      box(20, 25, 14, 70, 75, 19), box(90, 25, 10, 140, 75, 19),
      cylZ(45, 79, 10, 3, 9),
    ]),
    edgeClose: () => cutAll([
      box(20, 1, 14, 70, 51, 19), box(90, 25, 10, 140, 75, 19),
    ]),
    shallow: () => cutAll([
      box(20, 25, 17.5, 70, 75, 19), box(90, 25, 10, 140, 75, 19),
    ]),
    // Stadium (rounded) flat + rect flat.
    stadium: () => cutAll([
      box(35, 25, 14, 55, 75, 19),
      cylZ(35, 50, 14, 25, 5), cylZ(55, 50, 14, 25, 5),
      box(90, 25, 10, 140, 75, 19),
    ]),
    // Controls.
    circular: () => cutAll([cylZ(80, 50, 10, 30, 9)]),
    through: () => cutAll([box(40, 25, -1, 120, 75, 19)]),
    plain: () => plate(),
    // Bottom sheet part: 100x75x18, bottom terraced
    // flats depth4 + depth8 originating the flip.
    bottomSheetPart: () => cutAll(
      [box(10, 10, -1, 45, 40, 4), box(55, 10, -1, 90, 40, 8)],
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

const flatLayers = (man: PartManifest) =>
  man.layers.filter((l) => (l.est as Obj)?.flatlandfinish) as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = {
  flatlandfinish: { fly: true, dia_mm: 6 },
};
// 50x50 flat, dia6: inset span 44, stepover dia/4
// = 1.5 -> rows ceil(44/1.5)+1 = 31, actual spacing
// 44/30, raster/level 31*44 + 44 = 1408. Clearing
// stepover 40% dia = 2.4 -> rows ceil(44/2.4)+1 = 20.
const ROWS = 31;
const RASTER_LEN = 1408;
const cornerResidual = 4 * (9 - (Math.PI * 9) / 4);

describe("flatland finish detection (v428flatlandfinish)", () => {
  test("config: flatlandfinish.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(FLY, "test") as Obj;
    expect(ok.flatlandfinish.fly).toBe(true);
    expect(() =>
      validatePreferences({ flatlandfinish: { fly: "yes" } }, "test"),
    ).toThrow(/flatlandfinish/);
    expect(() =>
      validatePreferences({ flatlandfinish: { fly: true, dia_mm: -6 } }, "test"),
    ).toThrow(/flatlandfinish/);
    expect(() =>
      validatePreferences(
        { flatlandfinish: { fly: true, tool_kind: "drill" } }, "test"),
    ).toThrow(/flatlandfinish/);
    expect(() =>
      validatePreferences(
        { flatlandfinish: { fly: true, angle_deg: 3 } }, "test"),
    ).toThrow(/flatlandfinish/);
  });

  test("default off: generic pocket census, no flatlandfinish named", async () => {
    const { man } = await classify("terraced");
    expect(man.layers.filter((l) => l.operation === "pocket").length).toBe(2);
    expect(flatLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("flatlandfinish"))).toBe(false);
    const bottom = await classify("bottom");
    expect(flatLayers(bottom.man)).toEqual([]);
    expect(bottom.man.flags.some((f) => f.includes("flatlandfinish")))
      .toBe(false);
  }, 1_800_000);

  test("opt-in terraced: measured flats/levels/area/stepover/cusp, generic replaced", async () => {
    const { man } = await classify("terraced", FLY);
    const dd = flatLayers(man);
    expect(dd.length).toBe(2);
    expect(dd.map((l) => l.layer).sort()).toEqual([
      "FLATLANDFINISH_D4.00", "FLATLANDFINISH_D8.00",
    ]);
    for (const l of dd) expect(l.operation).toBe("pocket");
    const byDepth = new Map(dd.map((l) => [l.est.flatlandfinish.depth_mm, l]));
    const a = byDepth.get(4)!.est.flatlandfinish;
    const b = byDepth.get(8)!.est.flatlandfinish;
    for (const rec of [a, b]) {
      expect(rec.edge).toBe("top");
      expect(rec.z_levels_mm).toEqual([4, 8]);
      expect(rec.tool_kind).toBe("endmill");
      expect(rec.tool_dia_mm).toBeCloseTo(6, 3);
      expect(rec.stepover_mm).toBeCloseTo(1.5, 3);
      expect(rec.stepdown_mm).toBeCloseTo(3, 3);
      expect(rec.flat_area_mm2).toBeCloseTo(2500, 3);
      expect(rec.raster_rows).toBe(ROWS);
      expect(rec.raster_length_mm).toBeCloseTo(RASTER_LEN, 1);
      expect(rec.clearing_stepover_mm).toBeCloseTo(2.4, 3);
      expect(rec.clearing_rows).toBe(20);
      // Flat endmill on a flat floor: cusp 0 at both
      // stepovers — the measured win is the fine
      // finish stepover vs clearing pitch + wall
      // exclusion, named in the record.
      expect(rec.scallop_mm).toBeCloseTo(0, 6);
      expect(rec.clearing_scallop_mm).toBeCloseTo(0, 6);
      expect(rec.cusp_reduction_mm).toBeCloseTo(0, 6);
      expect(rec.wall_exclusion_mm).toBeCloseTo(3, 3);
      expect(rec.steep_wall_passes).toBe(0);
      expect(rec.corner_residual_area_mm2).toBeCloseTo(cornerResidual, 2);
    }
    expect(a.flats_mm).toEqual([[20, 25, 70, 75]]);
    expect(b.flats_mm).toEqual([[90, 25, 140, 75]]);
    expect(a.level_count).toBe(2);
    expect(a.actual_stepdown_mm).toBeCloseTo(2, 3);
    expect(a.total_length_mm).toBeCloseTo(2 * RASTER_LEN, 0);
    expect(b.level_count).toBe(3);
    expect(b.actual_stepdown_mm).toBeCloseTo(8 / 3, 3);
    expect(b.total_length_mm).toBeCloseTo(3 * RASTER_LEN, 0);
    expect(man.layers.filter((l) => l.operation === "pocket").length)
      .toBe(2);
    const flag = flagWith(man, "flatlandfinish_detected")!;
    expect(flag.toLowerCase()).toContain("flat");
    expect(flag.toLowerCase()).toContain("stepover");
    expect(flag.toLowerCase()).toContain("wall");
    expect(flagWith(man, "flatlandfinish_not_flown")).toBeUndefined();
  }, 1_800_000);

  test("three levels measured; ball-nose cusp vs clearing measured", async () => {
    const three = await classify("three", FLY);
    const dd = flatLayers(three.man);
    expect(dd.length).toBe(3);
    for (const l of dd) {
      expect(l.est.flatlandfinish.z_levels_mm).toEqual([3, 6, 9]);
    }

    const ball = await classify("terraced", {
      flatlandfinish: { fly: true, dia_mm: 6, tool_kind: "ball-nose" },
    });
    const rec = flatLayers(ball.man)[0]!.est.flatlandfinish;
    expect(rec.tool_kind).toBe("ball-nose");
    const scallop = 3 - Math.sqrt(9 - (1.5 / 2) ** 2);
    const clearing = 3 - Math.sqrt(9 - (2.4 / 2) ** 2);
    expect(rec.scallop_mm).toBeCloseTo(scallop, 4);
    expect(rec.clearing_scallop_mm).toBeCloseTo(clearing, 4);
    expect(rec.cusp_reduction_mm).toBeCloseTo(clearing - scallop, 4);
    expect(rec.cusp_reduction_mm).toBeGreaterThan(0.1);
  }, 1_800_000);

  test("crib ball-nose/endmill flies; mismatch/no-tool/stepover refused", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "BN6.00", kind: "ball-nose", dia_mm: 6, native_label: "6mm" },
        { id: "D6.00", kind: "drill", dia_mm: 6, native_label: "6mm" },
      ],
    });
    const { man } = await classify(
      "terraced", { flatlandfinish: { fly: true } }, crib as Obj);
    expect(flatLayers(man).length).toBe(2);
    const rec = flatLayers(man)[0]!.est.flatlandfinish;
    expect(rec.tool_kind).toBe("ball-nose");
    expect(rec.tool_dia_mm).toBeCloseTo(6, 3);
    expect(flagWith(man, "flatlandfinish_detected")).toContain("crib");

    const cases: [Obj, Obj | undefined, RegExp][] = [
      [{ flatlandfinish: { fly: true, dia_mm: 40 } },
        undefined, /tool|dia|large|match/],
      [{ flatlandfinish: { fly: true, dia_mm: 2 } },
        undefined, /tool|dia|small|match/],
      [{ flatlandfinish: { fly: true, dia_mm: 6, stepover_mm: 6 } },
        undefined, /stepover/],
      [{ flatlandfinish: { fly: true, dia_mm: 6, stepover_mm: 0.2 } },
        undefined, /stepover/],
      [{ flatlandfinish: { fly: true, dia_mm: 6, stepdown_mm: 12 } },
        undefined, /stepdown/],
      [{ flatlandfinish: { fly: true } },
        validateToolCrib({
          version: 1,
          tools: [
            { id: "D6.00", kind: "drill", dia_mm: 6, native_label: "6mm" },
          ],
        }) as Obj, /tool|crib|endmill|ball/],
    ];
    for (const [cfg, crib2, re] of cases) {
      const r = await classify("terraced", cfg, crib2);
      expect(flatLayers(r.man)).toEqual([]);
      const flag = flagWith(r.man, "flatlandfinish_not_flown")!;
      expect(flag).toBeDefined();
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|hand/);
      expect(r.man.layers.some((l) => l.operation === "pocket")).toBe(true);
    }
  }, 1_800_000);

  test("bottom: censused flatlandfinish side-B, named not flown in this setup", async () => {
    const { man } = await classify("bottom", FLY);
    expect(flatLayers(man)).toEqual([]);
    const bfs = (man.bottom_features ?? []).filter(
      (f: Obj) => f.type === "pocket") as Obj[];
    expect(bfs.length).toBe(2);
    for (const bf of bfs) {
      expect(bf.flatlandfinish).toBeDefined();
      expect(bf.flatlandfinish.edge).toBe("bottom");
      expect(bf.flatlandfinish.z_levels_mm).toEqual([4, 8]);
    }
    const flag = flagWith(man, "flatlandfinish_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
  }, 1_800_000);

  test("hostile classify: single/same/nested/neighbour/edge/stadium/shallow named, generic stands", async () => {
    const cases: [string, RegExp][] = [
      ["single", /single|level|terraced/],
      ["sameDepth", /single|level|terraced/],
      ["nested", /nested|overlap|ambiguous/],
      ["neighbour", /neighbour|land|clearance|ambiguous/],
      ["edgeClose", /edge|profile|land|clearance/],
      ["stadium", /ambiguous|rounded|rectangular/],
      ["shallow", /shallow|depth|territory/],
    ];
    for (const [name, re] of cases) {
      const { man } = await classify(name, FLY);
      expect(flatLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("flatlandfinish_not_flown") ||
        f.includes("flatlandfinish_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name}: no flatlandfinish flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      const named = man.flags.filter((f) =>
        f.includes("flatlandfinish")).join(" ").toLowerCase();
      expect(named).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|move|hand/);
      expect(man.layers.some((l) => l.operation === "pocket")).toBe(true);
    }
  }, 1_800_000);

  test("controls unchanged opt-in, never double-flown", async () => {
    for (const name of ["through", "plain"]) {
      const { man } = await classify(name, FLY);
      expect(flatLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("flatlandfinish"))).toBe(false);
    }
    // Spiralfinish opt-in on the circular pocket:
    // spiral flies, flatland never double-flies/flags
    // it; on terraced flats flatland flies,
    // spiralfinish does not flag them ambiguous.
    const bothSpiral = {
      ...FLY,
      spiralfinish: { fly: true, dia_mm: 6 },
    };
    const circ = await classify("circular", bothSpiral);
    expect(flatLayers(circ.man)).toEqual([]);
    expect(circ.man.layers.some(
      (l) => (l.est as Obj)?.spiralfinish)).toBe(true);
    expect(circ.man.flags.some((f) => f.includes("flatlandfinish")))
      .toBe(false);
    const terr = await classify("terraced", bothSpiral);
    expect(flatLayers(terr.man).length).toBe(2);
    expect(terr.man.layers.some(
      (l) => (l.est as Obj)?.spiralfinish)).toBe(false);
    expect(terr.man.flags.some((f) => f.includes("spiralfinish")))
      .toBe(false);
    // Rampentry opt-in on a single rect pocket: ramp
    // flies, flatland refusal suppressed; on terraced
    // flats flatland flies, ramp never double-flies.
    const bothRamp = {
      ...FLY,
      rampentry: { fly: true, dia_mm: 6, angle_deg: 3 },
    };
    const single = await classify("single", bothRamp);
    expect(flatLayers(single.man)).toEqual([]);
    expect(single.man.layers.some(
      (l) => (l.est as Obj)?.rampentry)).toBe(true);
    expect(single.man.flags.some((f) => f.includes("flatlandfinish")))
      .toBe(false);
    const terr2 = await classify("terraced", bothRamp);
    expect(flatLayers(terr2.man).length).toBe(2);
    expect(terr2.man.layers.some(
      (l) => (l.est as Obj)?.rampentry)).toBe(false);
    expect(terr2.man.flags.some((f) => f.includes("rampentry")))
      .toBe(false);
  }, 1_800_000);
});

describe("flatland finish e2e", () => {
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

  test("top: flats < profile, walls excluded, stepover measured, gcode+sim clean; flag-off generic", async () => {
    const on = await runJob(
      "e2e-top", steps.get("terraced")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    for (const p of job.tool_plan.plans) {
      for (const l of p.layers) {
        if (l.layer.includes("FLATLANDFINISH")) {
          expect(l.clearing).toBeUndefined();
          expect(l.note.toLowerCase()).toContain("flatland");
          const tool = p.tools.find((t: Obj) => t.id === l.tool_id);
          expect(tool.kind).toBe("endmill");
          expect(tool.dia_mm).toBeCloseTo(6, 3);
        }
      }
    }
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.layer.includes("FLATLANDFINISH"));
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(profIdx).toBeGreaterThan(ddIdx);
    const ddOps = ops.filter((o) => o.layer.includes("FLATLANDFINISH"));
    // Walls excluded: every feed move centre inset
    // >= tool radius from its flat's walls, z never
    // below its floor.
    const flats: Record<string, [number, number, number, number, number]> = {
      "FLATLANDFINISH_D4.00": [20, 25, 70, 75, 14],
      "FLATLANDFINISH_D8.00": [90, 25, 140, 75, 10],
    };
    for (const op of ddOps) {
      const [x0, y0, x1, y1, floorZ] = flats[op.layer]!;
      const feeds = (op.moves as Obj[])
        .filter((m) => m.t === "feed" || m.t === "arc");
      for (const m of feeds) {
        expect(m.x).toBeGreaterThanOrEqual(x0 + 2.99);
        expect(m.x).toBeLessThanOrEqual(x1 - 2.99);
        expect(m.y).toBeGreaterThanOrEqual(y0 + 2.99);
        expect(m.y).toBeLessThanOrEqual(y1 - 2.99);
        expect(m.z).toBeGreaterThanOrEqual(floorZ - 0.01);
      }
    }
    for (const [layer, [, , , , floorZ]] of Object.entries(flats)) {
      const layerFeeds = ddOps.filter((o) => o.layer === layer)
        .flatMap((o) => o.moves as Obj[])
        .filter((m) => m.t === "feed" || m.t === "arc");
      expect(Math.min(...layerFeeds.map((m) => m.z))).toBeCloseTo(floorZ, 3);
    }
    // Finish stepover measured on the floor level:
    // distinct row Ys at floor z, spacing <= 1.5.
    const floorOp = ddOps.filter(
      (o) => o.layer === "FLATLANDFINISH_D8.00").at(-1)!;
    const rowYs = [...new Set((floorOp.moves as Obj[])
      .filter((m) => (m.t === "feed") && Math.abs(m.z - 10) < 0.01)
      .map((m) => Math.round(m.y * 1000) / 1000))].sort((a, b) => a - b);
    expect(rowYs.length).toBe(ROWS);
    for (let i = 1; i < rowYs.length; i++) {
      expect(rowYs[i]! - rowYs[i - 1]!).toBeLessThanOrEqual(1.51);
    }
    expect(ops[ddIdx]!.notes.join(" ").toLowerCase()).toContain("wall");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `flatlandfinish top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
      `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);

    const off = await runJob(
      "e2e-off", steps.get("terraced")!,
      { toolplan: { tool_change_seconds: 120 } },
    );
    const offJob = readJob(off.out);
    expect(offJob.layers.some(
      (l: Obj) => (l.est as Obj)?.flatlandfinish)).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("flatlandfinish")))
      .toBe(false);
    expect(offJob.layers.filter((l: Obj) => l.operation === "pocket").length)
      .toBe(2);
  }, 1_800_000);

  test("ball-nose top: cusp extra decomposed, gcode+sim clean", async () => {
    const on = await runJob(
      "e2e-ball", steps.get("terraced")!,
      {
        toolplan: { tool_change_seconds: 120 },
        flatlandfinish: { fly: true, dia_mm: 6, tool_kind: "ball-nose" },
      },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planDd = chosen(job).layers.find(
      (l: Obj) => l.layer.includes("FLATLANDFINISH"));
    expect(planDd).toBeDefined();
    const tool = chosen(job).tools.find(
      (t: Obj) => t.id === planDd.tool_id);
    expect(tool.kind).toBe("ball-nose");
    expect(tool.dia_mm).toBeCloseTo(6, 3);
    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `flatlandfinish ball e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
      `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);
  }, 1_800_000);

  test("bottom sheet: side-B flatlandfinish < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "200x125x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const ops = job.toolpaths.operations as Obj[];
    const dd = ops.filter((o) =>
      o.operation === "pocket" && o.side === "B" &&
      (o.notes ?? []).join(" ").toLowerCase().includes("flatland"));
    expect(dd.length).toBeGreaterThanOrEqual(1);
    const ddIdx = ops.indexOf(dd[0]!);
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
      `flatlandfinish bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom flatlandfinish named, no flatland cut side A", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("flatlandfinish"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => (o.notes ?? []).join(" ").toLowerCase()
        .includes("flatlandfinish") && o.side !== "B")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 1_800_000);

  test("hostile record + overcut moves: generator/sim fail by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("terraced")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const cutMoves = JSON.parse(pristine) as Obj;
    for (const o of cutMoves.toolpaths.operations) {
      if (!o.layer.includes("FLATLANDFINISH")) continue;
      for (const m of o.moves) if (m.t === "feed" || m.t === "arc") m.z -= 3;
    }
    writeFileSync(jobPath, JSON.stringify(cutMoves));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie") ||
      JSON.stringify(simCut).includes("flatlandfinish"),
    ).toBe(true);

    for (const patch of [
      { depth_mm: 2 },
      { tool_dia_mm: 12 },
      { tool_kind: "drill" },
      { stepover_mm: 6 },
      { z_levels_mm: [4] },
      { flats_mm: [[0, 0, 50, 50]] },
      { raster_rows: 3 },
      { total_length_mm: 100 },
      { scallop_mm: 2 },
      { steep_wall_passes: 1 },
      { wall_exclusion_mm: 0 },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find(
          (l: Obj) => (l.est as Obj)?.flatlandfinish).est.flatlandfinish,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/flatlandfinish/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("flatlandfinish");
    }
    writeFileSync(jobPath, pristine);
  }, 1_800_000);

  test("clamp over flat: generator refuses by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("terraced")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const dd = job.layers.find((l: Obj) => (l.est as Obj)?.flatlandfinish);
    expect(dd).toBeDefined();
    const flat = dd.est.flatlandfinish.flats_mm[0];
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP",
        x_mm: (flat[0] + flat[2]) / 2,
        y_mm: (flat[1] + flat[3]) / 2,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/flatlandfinish.*clamp|clamp.*flatlandfinish/i);
  }, 1_800_000);
});
