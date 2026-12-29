// v428flowline — flowline finishing between boundary
// curves (Round 54 refill).
//
// Verify-first on base v4 4b9e946e (probe, TMPDIR=
// tmp-scratch, node_modules copied sibling camwise-v4,
// never bun install; plate 160x120x18, internal concave
// cylindrical trough along X x30..130 centre y60,
// radius R30, depth 8, boundary span 40.79 between the
// two boundary curves where the surface meets the top
// face, flat stopped ends):
// - top: PROFILE_THRU + THROUGH_CUT, POST-PROCESS
//   fillet R30 flags; no flow passes between the
//   boundary curves, boundary span/arc/stepover/
//   scallop unnamed. Scallop opt-in changes nothing;
//   penciltrace/waterline do not claim it; fluting
//   names it but flat ends + no radius-matched
//   core-box leave it not flown.
// - bottom: PROFILE_THRU only + POST-PROCESS fillet.
// - flowline config key: unknown-key refusal.
// A wide concave trough (R12..60, depth 3..16,
// boundary angle 20..60deg, flat stopped ends, ball
// dia <= R so many passes) is flowline territory,
// distinct from scallop/raster area rows (planar
// stepover, arc spacing blows up at the boundary
// slope), waterline (constant-Z steep contours),
// penciltrace (valley contact line, tangent walls),
// fluting (core-box channel radius-matched, one
// centreline pass, spherical/open ends) and plain
// pocket/flat controls. Not already flowline-finished
// with scallop measured, no pivot.
//
// Slice shape (M2): opt-in ONLY (config
// flowline.fly=true, default off byte-identical).
// Classifier measures centreline endpoints/length,
// radius, depth, boundary span/angle, surface arc
// length, edge land from the solid; flow passes along
// the trough length at recorded arc stepover (default
// ball dia/2, even intervals so a centre pass stands)
// between the boundary curves before profile only
// with a recorded config/crib ball-nose (tool data
// never invented, endmill/core-box/too-large/tiny
// refused); flowline scallop vs raster-only scallop
// (planar stepover projected to arc spacing at the
// boundary slope) measured. Bottom trough side-B
// only in a ready flip mirrored; no-flip strip+name,
// never side A. Ambiguous/no-boundary-pair/tool/
// clamp/hostile refused by name binding+remedy,
// census stands; plain pocket/flat/fluting controls
// unchanged, never double-flown (scallop/penciltrace/
// fluting/waterline opt-ins on the trough). Sim
// declares exactly the validated trough volume;
// hostile record fails by name generator+sim;
// undeclared overcut gouge/oopsie.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/flowline.test.ts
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
  root = mkdtempSync(join(SCRATCH, "flowline-"));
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
  const cylY = (r: number, len: number, x: number, y0: number, z: number) =>
    raw.translate(
      raw.rotate(raw.makeCylinder(r, len),
        { point: { x: 0, y: 0, z: 0 }, direction: { x: 1, y: 0, z: 0 } },
        -Math.PI / 2),
      x, y0, z);
  const sphere = (r: number, x: number, y: number, z: number) =>
    raw.translate(raw.makeSphere(r), x, y, z);
  // Concave cylindrical trough cutter: horizontal-axis
  // cylinder, flat stopped ends, opening on top/bottom.
  const trough = (o: Obj = {}): ShapeHandle => {
    const R = o.R ?? 30;
    const depth = o.depth ?? 8;
    const centre = o.centre ?? 60;
    const start = o.start ?? 30;
    const len = o.len ?? 100;
    const bottom = o.bottom ?? false;
    const vertical = o.vertical ?? false;
    const axisZ = bottom ? depth - R : 18 - depth + R;
    const cutter = vertical
      ? cylY(R, len, centre, start, axisZ)
      : cylX(R, len, start, centre, axisZ);
    let p = (o.base as ShapeHandle | undefined) ?? plate();
    p = cut(p, cutter);
    for (const c of (o.extra ?? []) as ShapeHandle[]) p = cut(p, c);
    return p;
  };
  const cutAll = (cutters: ShapeHandle[], base?: ShapeHandle) => {
    let p = base ?? plate();
    for (const c of cutters) p = cut(p, c);
    return p;
  };
  const variants: Record<string, () => ShapeHandle> = {
    top: () => trough(),
    bottom: () => trough({ bottom: true }),
    two: () => trough({
      R: 20, depth: 5, centre: 32,
      extra: [cylX(20, 100, 30, 88, 18 - 5 + 20)],
    }),
    vertical: () => trough({ vertical: true, centre: 80, start: 25, len: 70 }),
    neighbourHole: () => trough({ extra: [cylZ(80, 83, -1, 2, 20)] }),
    edgeClose: () => trough({ start: 1 }),
    merged: () => trough({
      centre: 42,
      extra: [cylX(30, 100, 30, 78, 18 - 8 + 30)],
    }),
    partial: () => trough({ extra: [box(95, 72, 12, 130, 95, 19)] }),
    openEnds: () => trough({ start: 0, len: 160 }),
    shallow: () => trough({ depth: 2 }),
    deep: () => trough({ R: 20, depth: 14 }),
    smallRadius: () => trough({ R: 8, depth: 6 }),
    // Controls.
    plainPocket: () => cutAll([box(50, 40, 12, 110, 80, 19)]),
    fluting: () => cutAll([
      cylX(6, 70, 45, 60, 18), sphere(6, 45, 60, 18), sphere(6, 115, 60, 18),
    ]),
    plain: () => box(0, 0, 0, 50, 40, 18),
    // Bottom trough (vertical, sheet-friendly) + bottom
    // pocket originating the flip.
    bottomSheetPart: () => trough({
      bottom: true, vertical: true, centre: 70, start: 15, len: 70,
      base: box(0, 0, 0, 140, 100, 18),
      extra: [box(110, 10, -1, 135, 35, 4)],
    }),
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

const flLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "flowline") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = { flowline: { fly: true, ball_dia_mm: 6 } };

describe("flowline detection (v428flowline)", () => {
  test("config: flowline.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(
      { flowline: { fly: true, ball_dia_mm: 6, stepover_mm: 3, raster_stepover_mm: 3 } },
      "test",
    ) as Obj;
    expect(ok.flowline.fly).toBe(true);
    expect(() =>
      validatePreferences({ flowline: { fly: "yes" } }, "test"),
    ).toThrow(/flowline/);
    expect(() =>
      validatePreferences({ flowline: { fly: true, ball_dia_mm: -6 } }, "test"),
    ).toThrow(/flowline/);
    expect(() =>
      validatePreferences(
        { flowline: { fly: true, stepover_mm: 0 } }, "test"),
    ).toThrow(/flowline/);
    expect(() =>
      validatePreferences(
        { flowline: { fly: true, dia_mm: 6 } }, "test"),
    ).toThrow(/flowline/);
  });

  test("default off: base census, trough unnamed flowline", async () => {
    const { man } = await classify("top");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "PROFILE_THRU", "THROUGH_CUT",
    ]);
    expect(flLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("flowline"))).toBe(false);
    const bottom = await classify("bottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual([
      "PROFILE_THRU",
    ]);
    expect(bottom.man.flags.some((f) => f.includes("flowline"))).toBe(false);
  }, 1_800_000);

  test("opt-in top: FLOWLINE measured boundary span/arc/scallop, census consumed", async () => {
    const { man, dxfs } = await classify("top", FLY);
    const dd = flLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("FLOWLINE");
    const rec = dd[0]!.est.flowline;
    expect(rec.start_mm).toEqual([30, 60]);
    expect(rec.end_mm).toEqual([130, 60]);
    expect(rec.length_mm).toBeCloseTo(100, 3);
    expect(rec.radius_mm).toBeCloseTo(30, 3);
    expect(rec.depth_mm).toBeCloseTo(8, 3);
    expect(rec.boundary_span_mm).toBeCloseTo(40.79, 2);
    expect(rec.boundary_angle_deg).toBeCloseTo(42.83, 2);
    expect(rec.arc_length_mm).toBeCloseTo(44.83, 2);
    expect(rec.edge_land_mm).toBeCloseTo(30, 2);
    expect(rec.ball_dia_mm).toBeCloseTo(6, 3);
    expect(rec.stepover_mm).toBeCloseTo(3, 3);
    expect(rec.actual_stepover_mm).toBeLessThanOrEqual(3.001);
    expect(rec.pass_count).toBeGreaterThan(10);
    expect(rec.pass_count % 2).toBe(1);
    expect(rec.flowline_scallop_mm).toBeGreaterThan(0.05);
    expect(rec.flowline_scallop_mm).toBeLessThan(0.6);
    expect(rec.raster_scallop_mm).toBeGreaterThan(rec.flowline_scallop_mm);
    expect(rec.scallop_reduction_mm).toBeCloseTo(
      rec.raster_scallop_mm - rec.flowline_scallop_mm, 3);
    expect(rec.pass_length_mm).toBeCloseTo(94, 3);
    expect(dxfs.has(dd[0]!.layer)).toBe(true);
    expect(man.layers.some((l) => l.layer === "THROUGH_CUT")).toBe(false);
    const flag = flagWith(man, "flowline_detected")!;
    expect(flag).toContain("100.00");
    expect(flag.toLowerCase()).toContain("scallop");
    expect(flag.toLowerCase()).toContain("boundary");
    expect(flagWith(man, "flowline_not_flown")).toBeUndefined();
  }, 1_800_000);

  test("two troughs + vertical: each named flown", async () => {
    const two = await classify("two", FLY);
    expect(flLayers(two.man).length).toBe(2);
    expect(
      two.man.flags.filter((f) => f.includes("flowline_detected")).length,
    ).toBe(2);
    const vert = await classify("vertical", FLY);
    expect(flLayers(vert.man).length).toBe(1);
    expect(flLayers(vert.man)[0]!.est.flowline.start_mm).toEqual([80, 25]);
    expect(flLayers(vert.man)[0]!.est.flowline.end_mm).toEqual([80, 95]);
  }, 1_800_000);

  test("crib largest fitting ball flies; recorded stepover measured; too-large/tiny/no-tool refused", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "BN3.00", kind: "ball-nose", dia_mm: 3, native_label: "3mm" },
        { id: "BN6.00", kind: "ball-nose", dia_mm: 6, native_label: "6mm" },
        { id: "BN40.00", kind: "ball-nose", dia_mm: 40, native_label: "40mm" },
      ],
    });
    const { man } = await classify(
      "top", { flowline: { fly: true } }, crib as Obj);
    expect(flLayers(man).length).toBe(1);
    expect(flLayers(man)[0]!.est.flowline.ball_dia_mm).toBeCloseTo(6, 3);
    expect(flagWith(man, "flowline_detected")).toContain("crib");

    const stepped = await classify("top", {
      flowline: { fly: true, ball_dia_mm: 6, stepover_mm: 2 },
    });
    const srec = flLayers(stepped.man)[0]!.est.flowline;
    expect(srec.stepover_mm).toBeCloseTo(2, 3);
    expect(srec.actual_stepover_mm).toBeLessThanOrEqual(2.001);
    expect(srec.pass_count).toBeGreaterThan(17);

    const cases: [Obj, Obj | undefined, RegExp][] = [
      [{ flowline: { fly: true, ball_dia_mm: 40 } }, undefined, /tool|ball|large|fit|radius/],
      [{ flowline: { fly: true, ball_dia_mm: 1 } }, undefined, /tool|ball|tiny|small|fit/],
      [{ flowline: { fly: true, ball_dia_mm: 6, stepover_mm: 9 } },
        undefined, /stepover|scallop/],
      [{ flowline: { fly: true, ball_dia_mm: 6, raster_stepover_mm: 9 } },
        undefined, /stepover|scallop/],
      [{ flowline: { fly: true } },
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
      expect(flLayers(r.man)).toEqual([]);
      const flag = flagWith(r.man, "flowline_not_flown")!;
      expect(flag).toBeDefined();
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|hand/);
      expect(r.man.layers.some((l) => l.layer === "THROUGH_CUT")).toBe(true);
    }
  }, 1_800_000);

  test("bottom: SIDE_B measured", async () => {
    const { man } = await classify("bottom", FLY);
    const dd = flLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("FLOWLINE_SIDE_B");
    expect(dd[0]!.est.flowline.edge).toBe("bottom");
    expect(dd[0]!.est.flowline.depth_mm).toBeCloseTo(8, 3);
    const flag = flagWith(man, "flowline_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
  }, 1_800_000);

  test("hostile classify: neighbour/edge/merged/partial/open/shallow/deep/radius named, census stands", async () => {
    const cases: [string, RegExp][] = [
      ["neighbourHole", /neighbour|hole|land|clearance/],
      ["edgeClose", /edge|profile|land|clearance/],
      ["merged", /merged|partial|land|ambiguous|neighbour|boundary/],
      ["partial", /partial|ambiguous|boundary|clipped/],
      ["openEnds", /open|boundary|ambiguous|end/],
      ["shallow", /depth|shallow|ambiguous|territory|boundary/],
      ["deep", /depth|deep|ambiguous|territory|boundary/],
      ["smallRadius", /radius|ambiguous|territory|tool|ball/],
    ];
    for (const [name, re] of cases) {
      const { man } = await classify(name, FLY);
      expect(flLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("flowline_not_flown") || f.includes("flowline_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name}: no flowline flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|move|hand/);
      expect(man.layers.some((l) => l.operation === "profile")).toBe(true);
    }
  }, 1_800_000);

  test("controls unchanged opt-in, no flowline flag/layer, never double-flown", async () => {
    for (const name of ["plainPocket", "fluting", "plain"]) {
      const { man } = await classify(name, FLY);
      expect(flLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("flowline"))).toBe(false);
    }
    // Scallop + penciltrace + fluting + waterline
    // opt-ins too on the trough: flowline owns it,
    // never double-flown.
    const both = await classify("top", {
      ...FLY,
      finish_constant_scallop_mm: 0.02,
      penciltrace: { fly: true, ball_dia_mm: 6 },
      fluting: { fly: true },
      waterline: { fly: true, ball_dia_mm: 6 },
    });
    expect(flLayers(both.man).length).toBe(1);
    expect(both.man.layers.filter((l) => l.operation === "penciltrace"))
      .toEqual([]);
    expect(both.man.layers.filter((l) => l.operation === "fluting"))
      .toEqual([]);
    expect(both.man.layers.filter((l) => l.operation === "waterline"))
      .toEqual([]);
    expect(both.man.flags.some((f) => f.includes("fluting_not_flown")))
      .toBe(false);
  }, 1_800_000);
});

describe("flowline e2e", () => {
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

  test("top: flow passes < profile, gcode+sim clean surface preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planDd = chosen(job).layers.find((l: Obj) => l.operation === "flowline");
    expect(planDd).toBeDefined();
    expect(planDd.kind).toBe("ball-nose");
    expect(planDd.note.toLowerCase()).toContain("flowline");
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.operation === "flowline");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(profIdx).toBeGreaterThan(ddIdx);
    expect(ops.some((o) => o.layer === "THROUGH_CUT")).toBe(false);
    const feeds = (ops[ddIdx]!.moves as Obj[]).filter((m) => m.t === "feed");
    // Flow passes along the length between the boundary
    // curves: distinct across offsets = pass count,
    // inset by the ball radius at the stopped ends,
    // trough bottom Z10 reached, never below, boundary
    // span never crossed by a ball centre.
    const dd = job.layers.find((l: Obj) => l.operation === "flowline");
    const rec = dd.est.flowline;
    const ys = [...new Set(feeds.map((m) => Math.round(m.y * 100) / 100))];
    expect(ys.length).toBe(rec.pass_count);
    expect(Math.min(...feeds.map((m) => m.x))).toBeGreaterThan(32.99);
    expect(Math.max(...feeds.map((m) => m.x))).toBeLessThan(127.01);
    expect(Math.min(...feeds.map((m) => m.z))).toBeGreaterThan(9.99);
    expect(Math.min(...feeds.map((m) => m.z))).toBeLessThan(10.01);
    expect(Math.max(...feeds.map((m) => Math.abs(m.y - 60))))
      .toBeLessThan(rec.boundary_span_mm / 2);
    expect(ops[ddIdx]!.notes.join(" ").toLowerCase()).toContain("scallop");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `flowline top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
    expect(offJob.layers.some((l: Obj) => l.operation === "flowline")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("flowline"))).toBe(false);
  }, 1_800_000);

  test("bottom sheet: side-B flowline < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "250x150x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planDd = chosen(job).layers.find((l: Obj) => l.operation === "flowline");
    expect(planDd).toBeDefined();
    expect(planDd.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.operation === "flowline");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planDd.layer.split("__")[0]),
    );
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(ops[ddIdx]!.side).toBe("B");
    expect(profIdx).toBeGreaterThan(ddIdx);
    expect(job.flags.some((f: string) => f.includes("flowline_not_flown"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `flowline bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom flowline stripped + named, no flowline cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("flowline_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some((l: Obj) => l.operation === "flowline")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "flowline")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 1_800_000);

  test("hostile record + flowline-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const cutMoves = JSON.parse(pristine) as Obj;
    for (const o of cutMoves.toolpaths.operations) {
      if (o.operation !== "flowline") continue;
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
      { radius_mm: 20 },
      { depth_mm: 5 },
      { boundary_span_mm: 30 },
      { boundary_angle_deg: 30 },
      { ball_dia_mm: 40 },
      { stepover_mm: 9 },
      { pass_count: 5 },
      { flowline_scallop_mm: 0 },
      { start_mm: [20, 60] },
      { edge_land_mm: 0.5 },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find((l: Obj) => l.operation === "flowline").est.flowline,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/flowline/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("flowline");
    }
    writeFileSync(jobPath, pristine);
  }, 1_800_000);

  test("clamp in trough: generator refuses by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const dd = job.layers.find((l: Obj) => l.operation === "flowline");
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
      .rejects.toThrow(/flowline.*clamp|clamp.*flowline/i);
  }, 1_800_000);
});
