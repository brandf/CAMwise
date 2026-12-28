// v428penciltrace — pencil tracing of concave
// fillet valley intersections (Round 52 refill).
//
// Verify-first on base v4 1f9e4c19 (probe, TMPDIR=
// tmp-scratch, node_modules copied sibling kerfbend,
// never bun install; plate 160x120x18, internal valley
// along X x30..130 centre y60, concave fillet R6,
// depth 6, symmetric 45deg tangent walls, opening
// width 16.97):
// - top: PROFILE_THRU + THROUGH_CUT generic, POST-
//   PROCESS chamfer45 + fillet R6 flags; valley contact
//   line length/depth/leftover scallop unnamed, no
//   pencil trace flown (raster/scallop/rest do not
//   trace the valley contact line).
// - bottom: PROFILE_THRU only + POST-PROCESS flags.
// - penciltrace config key: unknown-key refusal.
// A straight internal valley (two symmetric slanted
// walls tangent to a concave fillet arc, stopped ends)
// is pencil-trace territory, distinct from fluting
// (half-round channel, core-box, no walls), fold
// V-groove (sharp apex, spans profile), plain pocket/
// slot, sharp V and flat-floor trapezoid controls.
// Not already traced with leftover measured, no pivot.
//
// Slice shape (M2): opt-in ONLY (config
// penciltrace.fly=true, default off byte-identical).
// Classifier measures contact line endpoints/length,
// fillet radius, depth, opening width, wall angle,
// edge land from the solid; raster scallop leftover
// at the valley line measured from recorded/default
// stepover arithmetic, pencil leftover zero at the
// contact line. Valley finishing passes + final
// pencil trace before profile only with a recorded
// config/crib ball-nose fitting the fillet (tool data
// never invented, endmill/core-box/wider/tiny
// refused). Bottom valley side-B only in a ready flip
// mirrored; no-flip strip+name, never side A.
// Ambiguous/no-valley/tool/clamp/hostile refused by
// name binding+remedy, census stands; flat/convex/
// pocket/fluting/V/trapezoid controls unchanged,
// never double-flown. Sim declares exactly the
// validated valley opening volume; hostile record
// fails by name generator+sim; undeclared overcut
// gouge/oopsie.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/pencil_trace.test.ts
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
  root = mkdtempSync(join(SCRATCH, "penciltrace-"));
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
  const sphere = (r: number, x: number, y: number, z: number) =>
    raw.translate(raw.makeSphere(r), x, y, z);
  const cutAll = (cutters: ShapeHandle[], base?: ShapeHandle) => {
    let p = base ?? plate();
    for (const c of cutters) p = cut(p, c);
    return p;
  };
  // Valley cutter: cross-section (across,z) extruded
  // along the valley axis. Walls tangent to the
  // concave fillet arc (wall angle phi from horizontal,
  // left/right may differ for the asymmetric hostile).
  const valley = (o: Obj = {}): ShapeHandle => {
    const R = o.R ?? 6;
    const depth = o.depth ?? 6;
    const centre = o.centre ?? 60;
    const start = o.start ?? 30;
    const len = o.len ?? 100;
    const bottom = o.bottom ?? false;
    const vertical = o.vertical ?? false;
    const phiL = ((o.wallDegL ?? o.wallDeg ?? 45) * Math.PI) / 180;
    const phiR = ((o.wallDegR ?? o.wallDeg ?? 45) * Math.PI) / 180;
    const axisZ = bottom ? depth - R : 18 - depth + R;
    const openZ = bottom ? -1 : 19;
    const side = (phi: number, sign: number) => {
      const dy = R * Math.sin(phi);
      const tz = bottom ? axisZ + R * Math.cos(phi) : axisZ - R * Math.cos(phi);
      const openDy = dy + (Math.abs(openZ - tz) * Math.cos(phi)) / Math.sin(phi);
      return {
        tangent: [centre + sign * dy, tz] as [number, number],
        open: [centre + sign * openDy, openZ] as [number, number],
      };
    };
    const L = side(phiL, -1);
    const Rr = side(phiR, 1);
    const mid: [number, number] = [centre, bottom ? axisZ + R : axisZ - R];
    const P = ([across, z]: [number, number]) =>
      vertical
        ? { x: across, y: start, z }
        : { x: start, y: across, z };
    const edges = [
      raw.makeLineEdge(P(L.open), P(L.tangent)),
      raw.makeArcEdge(P(L.tangent), P(mid), P(Rr.tangent)),
      raw.makeLineEdge(P(Rr.tangent), P(Rr.open)),
      raw.makeLineEdge(P(Rr.open), P(L.open)),
    ];
    const face = raw.makeFace(raw.makeWire(edges));
    return vertical
      ? raw.extrude(face, 0, len, 0)
      : raw.extrude(face, len, 0, 0);
  };
  const variants: Record<string, () => ShapeHandle> = {
    top: () => cutAll([valley()]),
    bottom: () => cutAll([valley({ bottom: true })]),
    two: () => cutAll([valley({ centre: 35 }), valley({ centre: 85 })]),
    vertical: () => cutAll([valley({ vertical: true, centre: 80, start: 25, len: 70 })]),
    neighbourHole: () => cutAll([valley(), cylZ(80, 71.5, -1, 2, 20)]),
    edgeClose: () => cutAll([valley({ start: 1 })]),
    merged: () => cutAll([valley({ centre: 53 }), valley({ centre: 67 })]),
    asymmetric: () => cutAll([valley({ wallDegL: 45, wallDegR: 65 })]),
    shallow: () => cutAll([valley({ depth: 2 })]),
    deep: () => cutAll([valley({ depth: 12 })]),
    wideRadius: () => cutAll([valley({ R: 14 })]),
    smallRadius: () => cutAll([valley({ R: 2 })]),
    // Controls.
    plainPocket: () => cutAll([box(50, 40, 12, 110, 80, 19)]),
    sharpV: () => {
      const pts = [
        { x: 30, y: 54, z: 19 }, { x: 30, y: 66, z: 19 },
        { x: 30, y: 60, z: 12 },
      ];
      const face = raw.makeFace(raw.makeWire(
        pts.map((p, i) => raw.makeLineEdge(p, pts[(i + 1) % 3]))));
      return cutAll([raw.extrude(face, 100, 0, 0)]);
    },
    flatFloor: () => {
      const pts = [
        { x: 30, y: 51, z: 19 }, { x: 30, y: 56, z: 12 },
        { x: 30, y: 64, z: 12 }, { x: 30, y: 69, z: 19 },
      ];
      const face = raw.makeFace(raw.makeWire(
        pts.map((p, i) => raw.makeLineEdge(p, pts[(i + 1) % 4]))));
      return cutAll([raw.extrude(face, 100, 0, 0)]);
    },
    fluting: () => cutAll([
      cylX(6, 70, 45, 60, 18), sphere(6, 45, 60, 18), sphere(6, 115, 60, 18),
    ]),
    plain: () => box(0, 0, 0, 50, 40, 18),
    // Bottom valley (vertical, sheet-friendly) + bottom
    // pocket originating the flip.
    bottomSheetPart: () => cutAll(
      [valley({ bottom: true, vertical: true, centre: 90, start: 20, len: 100 }),
        box(150, 10, -1, 175, 35, 4)],
      box(0, 0, 0, 180, 140, 18),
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

const pencilLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "penciltrace") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = { penciltrace: { fly: true, ball_dia_mm: 6 } };

describe("pencil trace detection (v428penciltrace)", () => {
  test("config: penciltrace.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(
      { penciltrace: { fly: true, ball_dia_mm: 6, raster_stepover_mm: 3 } },
      "test",
    ) as Obj;
    expect(ok.penciltrace.fly).toBe(true);
    expect(() =>
      validatePreferences({ penciltrace: { fly: "yes" } }, "test"),
    ).toThrow(/penciltrace/);
    expect(() =>
      validatePreferences({ penciltrace: { fly: true, ball_dia_mm: -6 } }, "test"),
    ).toThrow(/penciltrace/);
    expect(() =>
      validatePreferences(
        { penciltrace: { fly: true, raster_stepover_mm: 0 } }, "test"),
    ).toThrow(/penciltrace/);
    expect(() =>
      validatePreferences(
        { penciltrace: { fly: true, dia_mm: 6 } }, "test"),
    ).toThrow(/penciltrace/);
  });

  test("default off: base census, valley unnamed post-process", async () => {
    const { man } = await classify("top");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "PROFILE_THRU", "THROUGH_CUT",
    ]);
    expect(pencilLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("penciltrace"))).toBe(false);
    const bottom = await classify("bottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual([
      "PROFILE_THRU",
    ]);
    expect(bottom.man.flags.some((f) => f.includes("penciltrace"))).toBe(false);
  }, 1_800_000);

  test("opt-in top: PENCILTRACE measured contact line/leftover, census consumed", async () => {
    const { man, dxfs } = await classify("top", FLY);
    const dd = pencilLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("PENCILTRACE");
    const rec = dd[0]!.est.penciltrace;
    expect(rec.start_mm).toEqual([30, 60]);
    expect(rec.end_mm).toEqual([130, 60]);
    expect(rec.length_mm).toBeCloseTo(100, 3);
    expect(rec.fillet_radius_mm).toBeCloseTo(6, 3);
    expect(rec.depth_mm).toBeCloseTo(6, 3);
    expect(rec.opening_width_mm).toBeCloseTo(16.971, 2);
    expect(rec.wall_angle_deg).toBeCloseTo(45, 2);
    expect(rec.edge_land_mm).toBeCloseTo(30, 2);
    expect(rec.ball_dia_mm).toBeCloseTo(6, 3);
    expect(rec.raster_stepover_mm).toBeCloseTo(3, 3);
    expect(rec.raster_leftover_mm).toBeGreaterThan(0.05);
    expect(rec.pencil_leftover_mm).toBeCloseTo(0, 3);
    expect(rec.leftover_reduction_mm).toBeCloseTo(rec.raster_leftover_mm, 3);
    expect(rec.trace_length_mm).toBeCloseTo(94, 3);
    expect(dxfs.has(dd[0]!.layer)).toBe(true);
    expect(man.layers.some((l) => l.layer === "THROUGH_CUT")).toBe(false);
    const flag = flagWith(man, "penciltrace_detected")!;
    expect(flag).toContain("100.00");
    expect(flag.toLowerCase()).toContain("leftover");
    expect(flag.toLowerCase()).toContain("contact line");
    expect(flagWith(man, "penciltrace_not_flown")).toBeUndefined();
  }, 1_800_000);

  test("two valleys + vertical: each named flown", async () => {
    const two = await classify("two", FLY);
    expect(pencilLayers(two.man).length).toBe(2);
    expect(
      two.man.flags.filter((f) => f.includes("penciltrace_detected")).length,
    ).toBe(2);
    const vert = await classify("vertical", FLY);
    expect(pencilLayers(vert.man).length).toBe(1);
    expect(pencilLayers(vert.man)[0]!.est.penciltrace.start_mm).toEqual([80, 25]);
    expect(pencilLayers(vert.man)[0]!.est.penciltrace.end_mm).toEqual([80, 95]);
  }, 1_800_000);

  test("crib largest fitting ball flies; recorded stepover measured; too-large/tiny/no-tool refused", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "BN3.00", kind: "ball-nose", dia_mm: 3, native_label: "3mm" },
        { id: "BN6.00", kind: "ball-nose", dia_mm: 6, native_label: "6mm" },
        { id: "BN16.00", kind: "ball-nose", dia_mm: 16, native_label: "16mm" },
      ],
    });
    const { man } = await classify(
      "top", { penciltrace: { fly: true } }, crib as Obj);
    expect(pencilLayers(man).length).toBe(1);
    expect(pencilLayers(man)[0]!.est.penciltrace.ball_dia_mm).toBeCloseTo(6, 3);
    expect(flagWith(man, "penciltrace_detected")).toContain("crib");

    const stepped = await classify("top", {
      penciltrace: { fly: true, ball_dia_mm: 6, raster_stepover_mm: 2 },
    });
    const srec = pencilLayers(stepped.man)[0]!.est.penciltrace;
    expect(srec.raster_stepover_mm).toBeCloseTo(2, 3);
    expect(srec.actual_stepover_mm).toBeLessThanOrEqual(2.001);

    const cases: [Obj, Obj | undefined, RegExp][] = [
      [{ penciltrace: { fly: true, ball_dia_mm: 16 } }, undefined, /tool|ball|fillet|large|fit/],
      [{ penciltrace: { fly: true, ball_dia_mm: 2 } }, undefined, /tool|ball|tiny|small|fit/],
      [{ penciltrace: { fly: true, ball_dia_mm: 6, raster_stepover_mm: 9 } },
        undefined, /stepover|scallop|leftover/],
      [{ penciltrace: { fly: true } },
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
      expect(pencilLayers(r.man)).toEqual([]);
      const flag = flagWith(r.man, "penciltrace_not_flown")!;
      expect(flag).toBeDefined();
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|hand/);
      expect(r.man.layers.some((l) => l.layer === "THROUGH_CUT")).toBe(true);
    }
  }, 1_800_000);

  test("bottom: SIDE_B measured, post-process consumed", async () => {
    const { man } = await classify("bottom", FLY);
    const dd = pencilLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("PENCILTRACE_SIDE_B");
    expect(dd[0]!.est.penciltrace.edge).toBe("bottom");
    expect(dd[0]!.est.penciltrace.depth_mm).toBeCloseTo(6, 3);
    const flag = flagWith(man, "penciltrace_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
  }, 1_800_000);

  test("hostile classify: neighbour/edge/merged/asymmetric/shallow/deep/radius named, census stands", async () => {
    const cases: [string, RegExp][] = [
      ["neighbourHole", /neighbour|hole|land|clearance/],
      ["edgeClose", /edge|profile|land|clearance/],
      ["merged", /merged|land|ambiguous|neighbour/],
      ["asymmetric", /asymmetr|wall|ambiguous/],
      ["shallow", /depth|shallow|ambiguous|territory/],
      ["deep", /depth|deep|ambiguous|territory/],
      ["wideRadius", /radius|ambiguous|territory/],
      ["smallRadius", /tool|ball|fillet|large|fit|radius/],
    ];
    for (const [name, re] of cases) {
      const { man } = await classify(name, FLY);
      expect(pencilLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("penciltrace_not_flown") || f.includes("penciltrace_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name}: no penciltrace flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|move|hand/);
      expect(man.layers.some((l) => l.operation === "profile")).toBe(true);
    }
  }, 1_800_000);

  test("controls unchanged opt-in, no penciltrace flag/layer, never double-flown", async () => {
    for (const name of [
      "plainPocket", "sharpV", "flatFloor", "fluting", "plain",
    ]) {
      const { man } = await classify(name, FLY);
      expect(pencilLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("penciltrace"))).toBe(false);
    }
    // Fluting + fold opt-ins too on the valley:
    // penciltrace owns it, never double-flown.
    const both = await classify("top", {
      ...FLY,
      fluting: { fly: true, radius_mm: 6 },
      foldvgroove: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 32 },
    });
    expect(pencilLayers(both.man).length).toBe(1);
    expect(both.man.layers.filter((l) => l.operation === "fluting"))
      .toEqual([]);
    expect(both.man.layers.filter((l) => l.operation === "foldvgroove"))
      .toEqual([]);
  }, 1_800_000);
});

describe("pencil trace e2e", () => {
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

  test("top: penciltrace < profile, gcode+sim clean valley preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planDd = chosen(job).layers.find((l: Obj) => l.operation === "penciltrace");
    expect(planDd).toBeDefined();
    expect(planDd.kind).toBe("ball-nose");
    expect(planDd.note.toLowerCase()).toContain("pencil");
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.operation === "penciltrace");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(profIdx).toBeGreaterThan(ddIdx);
    expect(ops.some((o) => o.layer === "THROUGH_CUT")).toBe(false);
    const feeds = (ops[ddIdx]!.moves as Obj[]).filter((m) => m.t === "feed");
    // Trace reaches valley bottom Z12 on contact line
    // y=60, never below it.
    expect(feeds.some((m) =>
      Math.abs(m.y - 60) < 0.01 && Math.abs(m.z - 12) < 0.01)).toBe(true);
    expect(Math.min(...feeds.map((m) => m.z))).toBeGreaterThan(11.99);
    expect(ops[ddIdx]!.notes.join(" ").toLowerCase()).toContain("leftover");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `penciltrace top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
    expect(offJob.layers.some((l: Obj) => l.operation === "penciltrace")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("penciltrace"))).toBe(false);
  }, 1_800_000);

  test("bottom sheet: side-B penciltrace < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "280x190x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planDd = chosen(job).layers.find((l: Obj) => l.operation === "penciltrace");
    expect(planDd).toBeDefined();
    expect(planDd.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.operation === "penciltrace");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planDd.layer.split("__")[0]),
    );
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(ops[ddIdx]!.side).toBe("B");
    expect(profIdx).toBeGreaterThan(ddIdx);
    expect(job.flags.some((f: string) => f.includes("penciltrace_not_flown"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `penciltrace bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom penciltrace stripped + named, no penciltrace cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("penciltrace_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some((l: Obj) => l.operation === "penciltrace")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "penciltrace")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 1_800_000);

  test("hostile record + penciltrace-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const cutMoves = JSON.parse(pristine) as Obj;
    for (const o of cutMoves.toolpaths.operations) {
      if (o.operation !== "penciltrace") continue;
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
      { fillet_radius_mm: 8 },
      { depth_mm: 4 },
      { opening_width_mm: 12 },
      { wall_angle_deg: 30 },
      { ball_dia_mm: 16 },
      { length_mm: 60 },
      { edge_land_mm: 0.5 },
      { raster_leftover_mm: 0 },
      { trace_length_mm: 100 },
      { start_mm: [20, 60] },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find((l: Obj) => l.operation === "penciltrace").est.penciltrace,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/penciltrace/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("penciltrace");
    }
    writeFileSync(jobPath, pristine);
  }, 1_800_000);

  test("clamp in valley: generator refuses by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const dd = job.layers.find((l: Obj) => l.operation === "penciltrace");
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
      .rejects.toThrow(/penciltrace.*clamp|clamp.*penciltrace/i);
  }, 1_800_000);
});
