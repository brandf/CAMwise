// v428waterline — Z-level waterline contour finishing
// of steep 3D walls (Round 53 refill).
//
// Verify-first on base v4 2c01b99f (probe, TMPDIR=
// tmp-scratch, node_modules copied sibling camwise-v4,
// never bun install; plate 160x120x18, internal conical
// crater centre (80,60), floor radius 22 at Z8, depth
// 10, steep wall 75deg from horizontal, opening radius
// 24.68 at Z18):
// - top: VCARVE_D10.00 tapered-wall pocket proposed
//   (30deg V-bit) + PROFILE_THRU; no constant-Z contour
//   levels, no steep-wall slope/stepdown/scallop
//   measured, raster/scallop/rest/penciltrace do not
//   waterline the steep wall.
// - bottom: PROFILE_THRU only, second-side pocket +
//   POST-PROCESS tapered-wall flags.
// - waterline config key: unknown-key refusal.
// - shallow 30deg cone: POCKET + vcarve_ambiguous +
//   POST-PROCESS taper; vertical cylinder pocket and
//   plain pocket/plain controls census normally.
// A steep conical wall (55..85deg, flat floor disc,
// circular opening) is waterline territory, distinct
// from scallop/raster area finishing (horizontal rows,
// scallop blows up on steep faces), rest machining
// (corner leftovers), pencil trace (valley contact
// line), v-carve (V-bit tapered pocket), countersink/
// chamfer cone (no floor disc) and plain pocket
// controls. Not already waterline-finished with
// scallop measured, no pivot.
//
// Slice shape (M2): opt-in ONLY (config
// waterline.fly=true, default off byte-identical).
// Classifier measures centre/opening+floor radii/depth/
// wall angle/edge land from the solid; constant-Z
// contour levels at recorded stepdown (default ball
// dia/4) plus inner clearing rings before profile only
// with a recorded config/crib ball-nose (tool data
// never invented, endmill/core-box/too-large/tiny
// refused); waterline scallop vs raster-only scallop
// measured (raster along-wall spacing over ball dia
// caps leftover at ball radius — rows miss the wall).
// Bottom crater side-B only in a ready flip mirrored;
// no-flip strip+name, never side A. Ambiguous/no-steep-
// wall/tool/clamp/hostile refused by name binding+
// remedy, census stands; shallow named, flat/vertical/
// plain-pocket controls unchanged, never double-flown
// (vcarve/scallop/penciltrace opt-ins on the crater).
// Sim declares exactly the validated crater volume;
// hostile record fails by name generator+sim;
// undeclared overcut gouge/oopsie.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/waterline.test.ts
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
  root = mkdtempSync(join(SCRATCH, "waterline-"));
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
  // Steep conical crater cutter: floor disc radius
  // floorR at depth below the opening face, wall angle
  // wallDeg from horizontal.
  const crater = (o: Obj = {}): ShapeHandle => {
    const cx = o.cx ?? 80;
    const cy = o.cy ?? 60;
    const wallDeg = o.wallDeg ?? 75;
    const depth = o.depth ?? 10;
    const floorR = o.floorR ?? 22;
    const bottom = o.bottom ?? false;
    const drdz = 1 / Math.tan((wallDeg * Math.PI) / 180);
    return bottom
      ? raw.translate(
        raw.makeCone(floorR + drdz * (depth + 1), floorR, depth + 1),
        cx, cy, -1)
      : raw.translate(
        raw.makeCone(floorR, floorR + drdz * (depth + 1), depth + 1),
        cx, cy, 18 - depth);
  };
  const variants: Record<string, () => ShapeHandle> = {
    top: () => cutAll([crater()]),
    bottom: () => cutAll([crater({ bottom: true })]),
    two: () => cutAll([crater({ cx: 42 }), crater({ cx: 118 })]),
    neighbourHole: () => cutAll([crater(), cylZ(107, 60, -1, 2, 20)]),
    edgeClose: () => cutAll([crater({ cx: 26 })]),
    merged: () => cutAll([crater({ cx: 55 }), crater({ cx: 105 })]),
    partial: () => cutAll([crater(), box(95, 40, 12, 130, 80, 19)]),
    shallow: () => cutAll([crater({ wallDeg: 30, floorR: 10 })]),
    tooSteep: () => cutAll([crater({ wallDeg: 88 })]),
    shallowDepth: () => cutAll([crater({ depth: 2 })]),
    deep: () => cutAll([crater({ depth: 17 })]),
    smallFloor: () => cutAll([crater({ floorR: 5 })]),
    // Controls.
    plainPocket: () => cutAll([box(50, 40, 12, 110, 80, 19)]),
    verticalPocket: () => cutAll([cylZ(80, 60, 8, 22, 11)]),
    plain: () => box(0, 0, 0, 50, 40, 18),
    // Bottom crater + bottom pocket originating flip.
    bottomSheetPart: () => cutAll(
      [crater({ bottom: true, cx: 70, cy: 50, depth: 8, floorR: 18 }),
        box(110, 10, -1, 135, 35, 4)],
      box(0, 0, 0, 140, 100, 18),
    ),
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
    kernel.translate(load(steps.get("plain")!), 160, 10, 0),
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

const wlLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "waterline") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = { waterline: { fly: true, ball_dia_mm: 6 } };

describe("waterline detection (v428waterline)", () => {
  test("config: waterline.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(
      { waterline: { fly: true, ball_dia_mm: 6, stepdown_mm: 1.5, raster_stepover_mm: 3 } },
      "test",
    ) as Obj;
    expect(ok.waterline.fly).toBe(true);
    expect(() =>
      validatePreferences({ waterline: { fly: "yes" } }, "test"),
    ).toThrow(/waterline/);
    expect(() =>
      validatePreferences({ waterline: { fly: true, ball_dia_mm: -6 } }, "test"),
    ).toThrow(/waterline/);
    expect(() =>
      validatePreferences(
        { waterline: { fly: true, stepdown_mm: 0 } }, "test"),
    ).toThrow(/waterline/);
    expect(() =>
      validatePreferences(
        { waterline: { fly: true, dia_mm: 6 } }, "test"),
    ).toThrow(/waterline/);
  });

  test("default off: base census, steep wall unnamed waterline", async () => {
    const { man } = await classify("top");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "VCARVE_D10.00", "PROFILE_THRU",
    ]);
    expect(wlLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("waterline"))).toBe(false);
    const bottom = await classify("bottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual([
      "PROFILE_THRU",
    ]);
    expect(bottom.man.flags.some((f) => f.includes("waterline"))).toBe(false);
  }, 1_800_000);

  test("opt-in top: WATERLINE measured steep wall/levels/scallop, vcarve consumed", async () => {
    const { man, dxfs } = await classify("top", FLY);
    const dd = wlLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("WATERLINE");
    const rec = dd[0]!.est.waterline;
    expect(rec.centre_mm).toEqual([80, 60]);
    expect(rec.opening_radius_mm).toBeCloseTo(24.68, 2);
    expect(rec.floor_radius_mm).toBeCloseTo(22, 3);
    expect(rec.depth_mm).toBeCloseTo(10, 3);
    expect(rec.wall_angle_deg).toBeCloseTo(75, 2);
    expect(rec.edge_land_mm).toBeCloseTo(35.32, 2);
    expect(rec.ball_dia_mm).toBeCloseTo(6, 3);
    expect(rec.stepdown_mm).toBeCloseTo(1.5, 3);
    expect(rec.level_count).toBe(7);
    expect(rec.actual_stepdown_mm).toBeLessThanOrEqual(1.501);
    expect(rec.waterline_scallop_mm).toBeGreaterThan(0.01);
    expect(rec.waterline_scallop_mm).toBeLessThan(0.2);
    expect(rec.raster_scallop_mm).toBeGreaterThan(rec.waterline_scallop_mm);
    expect(rec.scallop_reduction_mm).toBeCloseTo(
      rec.raster_scallop_mm - rec.waterline_scallop_mm, 3);
    expect(dxfs.has(dd[0]!.layer)).toBe(true);
    expect(man.layers.some((l) => l.operation === "vcarve")).toBe(false);
    const flag = flagWith(man, "waterline_detected")!;
    expect(flag).toContain("75");
    expect(flag.toLowerCase()).toContain("scallop");
    expect(flag.toLowerCase()).toContain("constant-z");
    expect(flagWith(man, "waterline_not_flown")).toBeUndefined();
  }, 1_800_000);

  test("two craters: each named flown", async () => {
    const two = await classify("two", FLY);
    expect(wlLayers(two.man).length).toBe(2);
    expect(
      two.man.flags.filter((f) => f.includes("waterline_detected")).length,
    ).toBe(2);
  }, 1_800_000);

  test("crib largest fitting ball flies; recorded stepdown measured; too-large/tiny/no-tool refused", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "BN3.00", kind: "ball-nose", dia_mm: 3, native_label: "3mm" },
        { id: "BN6.00", kind: "ball-nose", dia_mm: 6, native_label: "6mm" },
        { id: "BN30.00", kind: "ball-nose", dia_mm: 30, native_label: "30mm" },
      ],
    });
    const { man } = await classify(
      "top", { waterline: { fly: true } }, crib as Obj);
    expect(wlLayers(man).length).toBe(1);
    expect(wlLayers(man)[0]!.est.waterline.ball_dia_mm).toBeCloseTo(6, 3);
    expect(flagWith(man, "waterline_detected")).toContain("crib");

    const stepped = await classify("top", {
      waterline: { fly: true, ball_dia_mm: 6, stepdown_mm: 1 },
    });
    const srec = wlLayers(stepped.man)[0]!.est.waterline;
    expect(srec.stepdown_mm).toBeCloseTo(1, 3);
    expect(srec.actual_stepdown_mm).toBeLessThanOrEqual(1.001);
    expect(srec.level_count).toBeGreaterThan(7);

    const cases: [Obj, Obj | undefined, RegExp][] = [
      [{ waterline: { fly: true, ball_dia_mm: 30 } }, undefined, /tool|ball|large|fit|floor/],
      [{ waterline: { fly: true, ball_dia_mm: 1 } }, undefined, /tool|ball|tiny|small|fit/],
      [{ waterline: { fly: true, ball_dia_mm: 6, stepdown_mm: 6 } },
        undefined, /stepdown|scallop|level/],
      [{ waterline: { fly: true, ball_dia_mm: 6, raster_stepover_mm: 9 } },
        undefined, /stepover|scallop/],
      [{ waterline: { fly: true } },
        validateToolCrib({
          version: 1,
          tools: [
            { id: "EM6.00", kind: "endmill", dia_mm: 6, native_label: "6mm" },
            { id: "CB12.00", kind: "core-box", dia_mm: 12, native_label: "12mm" },
          ],
        }) as Obj, /tool|crib|ball/],
    ];
    for (const [cfg, crib2, re] of cases) {
      const r = await classify("top", cfg, crib2);
      expect(wlLayers(r.man)).toEqual([]);
      const flag = flagWith(r.man, "waterline_not_flown")!;
      expect(flag).toBeDefined();
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|hand/);
      expect(r.man.layers.some((l) => l.operation === "vcarve")).toBe(true);
    }
  }, 1_800_000);

  test("bottom: SIDE_B measured", async () => {
    const { man } = await classify("bottom", FLY);
    const dd = wlLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("WATERLINE_SIDE_B");
    expect(dd[0]!.est.waterline.edge).toBe("bottom");
    expect(dd[0]!.est.waterline.depth_mm).toBeCloseTo(10, 3);
    const flag = flagWith(man, "waterline_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
  }, 1_800_000);

  test("hostile classify: neighbour/edge/merged/partial/shallow/steep/depth/floor named, census stands", async () => {
    const cases: [string, RegExp][] = [
      ["neighbourHole", /neighbour|hole|land|clearance/],
      ["edgeClose", /edge|profile|land|clearance/],
      ["merged", /merged|land|ambiguous|neighbour/],
      ["partial", /partial|ambiguous|floor|opening|clipped/],
      ["shallow", /shallow|slope|steep|ambiguous|territory/],
      ["tooSteep", /steep|vertical|ambiguous|territory|slope/],
      ["shallowDepth", /depth|shallow|ambiguous|territory/],
      ["deep", /depth|deep|ambiguous|territory/],
      ["smallFloor", /tool|ball|floor|large|fit|radius|territory/],
    ];
    for (const [name, re] of cases) {
      const { man } = await classify(name, FLY);
      expect(wlLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("waterline_not_flown") || f.includes("waterline_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name}: no waterline flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|move|hand/);
      expect(man.layers.some((l) => l.operation === "profile")).toBe(true);
    }
  }, 1_800_000);

  test("controls unchanged opt-in, no waterline flag/layer, never double-flown", async () => {
    for (const name of ["plainPocket", "verticalPocket", "plain"]) {
      const { man } = await classify(name, FLY);
      expect(wlLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("waterline"))).toBe(false);
    }
    // Scallop + penciltrace opt-ins too on the crater:
    // waterline owns it, never double-flown.
    const both = await classify("top", {
      ...FLY,
      finish_constant_scallop_mm: 0.02,
      penciltrace: { fly: true, ball_dia_mm: 6 },
    });
    expect(wlLayers(both.man).length).toBe(1);
    expect(both.man.layers.filter((l) => l.operation === "penciltrace"))
      .toEqual([]);
    expect(both.man.layers.filter((l) => l.operation === "vcarve"))
      .toEqual([]);
  }, 1_800_000);
});

describe("waterline e2e", () => {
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

  test("top: waterline contours < profile, gcode+sim clean wall preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planDd = chosen(job).layers.find((l: Obj) => l.operation === "waterline");
    expect(planDd).toBeDefined();
    expect(planDd.kind).toBe("ball-nose");
    expect(planDd.note.toLowerCase()).toContain("waterline");
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.operation === "waterline");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(profIdx).toBeGreaterThan(ddIdx);
    expect(ops.some((o) => o.operation === "vcarve")).toBe(false);
    const feeds = (ops[ddIdx]!.moves as Obj[]).filter((m) => m.t === "feed");
    // Constant-Z levels: distinct feed tip Z count is
    // the measured level count; floor Z8 reached, never
    // below; contour radius stays inside opening.
    const zs = [...new Set(feeds.map((m) => Math.round(m.z * 100) / 100))];
    expect(zs.length).toBe(7);
    expect(Math.min(...feeds.map((m) => m.z))).toBeGreaterThan(7.99);
    expect(Math.min(...feeds.map((m) => m.z))).toBeLessThan(8.01);
    const dd = job.layers.find((l: Obj) => l.operation === "waterline");
    const [cx, cy] = dd.centres[0];
    const maxR = Math.max(...feeds.map((m) => Math.hypot(m.x - cx, m.y - cy)));
    expect(maxR).toBeLessThan(24.68);
    expect(maxR).toBeGreaterThan(20);
    expect(ops[ddIdx]!.notes.join(" ").toLowerCase()).toContain("scallop");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `waterline top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
    expect(offJob.layers.some((l: Obj) => l.operation === "waterline")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("waterline"))).toBe(false);
  }, 1_800_000);

  test("bottom sheet: side-B waterline < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "250x150x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planDd = chosen(job).layers.find((l: Obj) => l.operation === "waterline");
    expect(planDd).toBeDefined();
    expect(planDd.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.operation === "waterline");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planDd.layer.split("__")[0]),
    );
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(ops[ddIdx]!.side).toBe("B");
    expect(profIdx).toBeGreaterThan(ddIdx);
    expect(job.flags.some((f: string) => f.includes("waterline_not_flown"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `waterline bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom waterline stripped + named, no waterline cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("waterline_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some((l: Obj) => l.operation === "waterline")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "waterline")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 1_800_000);

  test("hostile record + waterline-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const cutMoves = JSON.parse(pristine) as Obj;
    for (const o of cutMoves.toolpaths.operations) {
      if (o.operation !== "waterline") continue;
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
      { wall_angle_deg: 60 },
      { depth_mm: 6 },
      { opening_radius_mm: 20 },
      { floor_radius_mm: 18 },
      { ball_dia_mm: 30 },
      { stepdown_mm: 6 },
      { level_count: 3 },
      { waterline_scallop_mm: 0 },
      { centre_mm: [70, 60] },
      { edge_land_mm: 0.5 },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find((l: Obj) => l.operation === "waterline").est.waterline,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/waterline/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("waterline");
    }
    writeFileSync(jobPath, pristine);
  }, 1_800_000);

  test("clamp in crater: generator refuses by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const dd = job.layers.find((l: Obj) => l.operation === "waterline");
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
      .rejects.toThrow(/waterline.*clamp|clamp.*waterline/i);
  }, 1_800_000);
});
