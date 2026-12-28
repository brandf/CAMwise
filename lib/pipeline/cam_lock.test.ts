// v428camlock — cam-lock housing flown/measured
// (Round 49 refill).
//
// Verify-first on base v4 b6f577f9 (probe, TMPDIR=
// tmp-scratch, node_modules copied sibling, never bun
// install; plate 160x120x18, housing D15 depth 12.5
// centre (34,60), bolt hole D5 depth 10 at (20,60)
// toward the left edge, offset 14):
// - top: DRILL_D15.00_D12.50 + DRILL_D5.00_D10.00 +
//   PROFILE_THRU, no flags — generic drills; housing
//   dia/depth/floor, bolt alignment, edge distance
//   and cam seat unnamed.
// - bottom: PROFILE_THRU only + two HOLE NOT FROM
//   TOP flags (D5 depth 10, D15 depth 12.5) — no
//   side-B cam lock.
// - camlock config: ignored (no camlock named).
// A round blind housing bore (dia 12..20, depth
// 8..16, depth >= 0.5x dia) with exactly one blind
// bolt hole (dia 4..9, depth 5..16, centre offset
// 10..30) nearer the profile edge than the housing
// is cam-lock territory, distinct from a hinge cup
// (dia 24..42 shallow + two screw pilots), a plain
// pocket/bore (no bolt pattern / through / outside
// class), a mortise/biscuit slot (rectangular) and
// a dado (groove). Not already flown+seat-measured,
// so no pivot.
//
// Slice shape (M2): opt-in ONLY (config
// camlock.fly=true, default off byte-identical).
// Classifier measures housing centre/dia/depth/
// floor, bolt centre/dia/depth/offset, edge
// distances/lands from the solid; cam seat + bolt
// alignment measured against recorded cam dims,
// else named unmeasured. Housing flown before
// profile only with a recorded config/crib endmill
// no wider than the housing (exact-dia plunge or
// smaller-bit contour + concentric clearing rings;
// tool/cam data never invented, ball-nose/wider
// refused); bolt flies as the measured drill layer
// (side-B drill in a flip). Bottom housing side-B
// only in a ready flip mirrored; no-flip strip+
// name, never side A. Ambiguous/partial/no-tool/
// mismatch/neighbour/clamp/hostile refused by name
// binding+remedy, census stands; plain pocket/bore/
// hingecup/mortise/biscuit/dado controls unchanged,
// never double-flown. Sim declares exactly the
// validated housing disc; hostile record fails by
// name generator+sim; undeclared overcut
// gouge/oopsie.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/cam_lock.test.ts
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
  root = mkdtempSync(join(SCRATCH, "camlock-"));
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
  // Housing D15 depth 12.5 centre (34,60) (edge
  // distance 34, edge land 26.5) + bolt D5 depth 10
  // at (20,60) toward the left edge (offset 14,
  // bolt edge distance 20, bolt edge land 17.5).
  // Top floor z5.5 / bottom floor z12.5.
  const housing = (cx = 34, cy = 60, bottom = false) =>
    cylZ(cx, cy, bottom ? -1 : 5.5, 7.5, 13.5);
  const bolt = (cx = 34, cy = 60, bottom = false) =>
    cylZ(cx - 14, cy, bottom ? -1 : 8, 2.5, 11);
  const camlock = (cx = 34, cy = 60, bottom = false) =>
    [housing(cx, cy, bottom), bolt(cx, cy, bottom)];
  const variants: Record<string, () => ShapeHandle> = {
    top: () => cutAll(camlock()),
    bottom: () => cutAll(camlock(34, 60, true)),
    two: () => cutAll([...camlock(34, 32), ...camlock(34, 88)]),
    merged: () => cutAll([...camlock(60, 60), ...camlock(76, 60)]),
    neighbourHole: () => cutAll([...camlock(), cylZ(45, 60, -1, 3, 20)]),
    edgeClose: () => cutAll([housing(8, 60), cylZ(22, 60, 8, 2.5, 11)]),
    housingOnly: () => cutAll([housing()]),
    extraBolt: () => cutAll([...camlock(), cylZ(20, 45, 8, 2.5, 11)]),
    boltAway: () => cutAll([housing(), cylZ(48, 60, 8, 2.5, 11)]),
    boltFar: () => cutAll([housing(), cylZ(34, 20, 8, 2.5, 11)]),
    partialStep: () => cutAll([...camlock(), cylZ(34, 60, 3, 4, 16)]),
    partialHole: () => cutAll([...camlock(), cylZ(34, 60, -1, 2, 20)]),
    hingeCup: () => cutAll([
      cylZ(23, 60, 6, 17.5, 13),
      cylZ(23, 37.5, 10, 1.5, 9), cylZ(23, 82.5, 10, 1.5, 9),
    ]),
    plainPocket: () => cutAll([box(50, 40, 12, 110, 80, 19)]),
    roundPocket: () => cutAll([cylZ(80, 60, 13, 10, 6)]),
    boreThru: () => cutAll([cylZ(80, 60, -1, 7.5, 20)]),
    deepMortise: () => cutAll([box(60, 53.8, 6, 100, 66.2, 19)]),
    biscuitSlot: () => cutAll([box(49.8, 48.3, 13, 110.2, 71.7, 19)]),
    dadoGroove: () => cutAll([box(70.8, -1, 12, 89.2, 121, 19)]),
    plainHole: () => cutAll([cylZ(80, 60, -1, 3, 20)]),
    plain: () => box(0, 0, 0, 50, 40, 18),
    bottomSheetPart: () => cutAll([
      ...camlock(34, 60, true), box(120, 8, -1, 150, 30, 4),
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

const clLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "camlock") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = { camlock: { fly: true, dia_mm: 6 } };
const CAM = {
  cam_dia_mm: 14.6, cam_depth_mm: 12, cam_bolt_dia_mm: 5,
};

describe("cam lock detection (v428camlock)", () => {
  test("config: camlock.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(
      { camlock: { fly: true, dia_mm: 6, ...CAM } }, "test",
    ) as Obj;
    expect(ok.camlock.fly).toBe(true);
    expect(() =>
      validatePreferences({ camlock: { fly: "yes" } }, "test"),
    ).toThrow(/camlock/);
    expect(() =>
      validatePreferences({ camlock: { fly: true, dia_mm: -6 } }, "test"),
    ).toThrow(/camlock/);
    expect(() =>
      validatePreferences(
        { camlock: { fly: true, cam_dia_mm: 14.6 } }, "test",
      ),
    ).toThrow(/camlock/);
    expect(() =>
      validatePreferences(
        { camlock: { fly: true, ball_dia_mm: 12 } }, "test",
      ),
    ).toThrow(/camlock/);
  });

  test("default off: base census, housing/bolt unnamed generic drills/second-side", async () => {
    const { man } = await classify("top");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "DRILL_D15.00_D12.50", "DRILL_D5.00_D10.00", "PROFILE_THRU",
    ]);
    expect(clLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("camlock"))).toBe(false);
    const bottom = await classify("bottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual(["PROFILE_THRU"]);
    expect(
      bottom.man.flags.filter((f) => f.includes("HOLE NOT FROM TOP")).length,
    ).toBe(2);
    expect(bottom.man.flags.some((f) => f.includes("camlock"))).toBe(false);
  }, 120_000);

  test("opt-in top: CAMLOCK measured housing/bolt/edge, housing drill consumed, bolt drill, seat unmeasured named", async () => {
    const { man, dxfs } = await classify("top", FLY);
    const dd = clLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("CAMLOCK");
    expect(dd[0]!.centres).toEqual([[34, 60]]);
    const rec = dd[0]!.est.camlock;
    expect(rec.centre_mm).toEqual([34, 60]);
    expect(rec.housing_dia_mm).toBeCloseTo(15, 3);
    expect(rec.depth_mm).toBeCloseTo(12.5, 3);
    expect(rec.edge_distance_mm).toBeCloseTo(34, 3);
    expect(rec.edge_land_mm).toBeCloseTo(26.5, 3);
    expect(rec.bolt_centre_mm).toEqual([20, 60]);
    expect(rec.bolt_dia_mm).toBeCloseTo(5, 3);
    expect(rec.bolt_depth_mm).toBeCloseTo(10, 3);
    expect(rec.bolt_offset_mm).toBeCloseTo(14, 3);
    expect(rec.bolt_edge_distance_mm).toBeCloseTo(20, 3);
    expect(rec.bolt_edge_land_mm).toBeCloseTo(17.5, 3);
    expect(rec.tool_dia_mm).toBeCloseTo(6, 3);
    expect(rec.seat).toBeUndefined();
    expect(dxfs.has(dd[0]!.layer)).toBe(true);
    expect(man.layers.some((l) =>
      l.layer === "DRILL_D15.00_D12.50")).toBe(false);
    expect(man.layers.some((l) => l.operation === "drill")).toBe(true);
    const flag = flagWith(man, "camlock_detected")!;
    expect(flag).toContain("15.00");
    expect(flag).toContain("14.00");
    expect(flag.toLowerCase()).toContain("seat unmeasured");
    expect(flagWith(man, "camlock_not_flown")).toBeUndefined();
  }, 60_000);

  test("two housings + exact-dia tool: each named; exact-dia plunge tool", async () => {
    const two = await classify("two", FLY);
    expect(clLayers(two.man).length).toBe(2);
    expect(
      two.man.flags.filter((f) => f.includes("camlock_detected")).length,
    ).toBe(2);
    const exact = await classify(
      "top", { camlock: { fly: true, dia_mm: 15 } });
    expect(clLayers(exact.man)[0]!.est.camlock.tool_dia_mm)
      .toBeCloseTo(15, 3);
    expect(flagWith(exact.man, "camlock_detected")!.toLowerCase())
      .toContain("exact-dia");
  }, 120_000);

  test("crib endmill flies; recorded cam seat measured; interference/no-tool/mismatch refused", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        { id: "EM12.70", kind: "endmill", dia_mm: 12.7, native_label: "1/2in" },
        { id: "EM20.00", kind: "endmill", dia_mm: 20, native_label: "20mm" },
      ],
    });
    const { man } = await classify(
      "top", { camlock: { fly: true } }, crib as Obj);
    expect(clLayers(man).length).toBe(1);
    // Largest crib endmill no wider than the housing.
    expect(clLayers(man)[0]!.est.camlock.tool_dia_mm).toBeCloseTo(12.7, 3);
    expect(flagWith(man, "camlock_detected")).toContain("crib");

    const recJob = await classify("top", {
      camlock: { fly: true, dia_mm: 6, ...CAM },
    });
    const srec = clLayers(recJob.man)[0]!.est.camlock;
    expect(srec.seat.cam_dia_mm).toBeCloseTo(14.6, 3);
    expect(srec.seat.dia_clearance_mm).toBeCloseTo(0.4, 3);
    expect(srec.seat.depth_clearance_mm).toBeCloseTo(0.5, 3);
    expect(srec.seat.bolt_dia_diff_mm).toBeCloseTo(0, 3);
    expect(flagWith(recJob.man, "camlock_detected")!.toLowerCase())
      .toContain("seat");

    const cases: [Obj, Obj | undefined, RegExp][] = [
      [{ camlock: { fly: true, dia_mm: 6, ...CAM, cam_dia_mm: 16 } },
        undefined, /interference|seat|cam|clearance/],
      [{ camlock: { fly: true, dia_mm: 6, ...CAM, cam_depth_mm: 13.5 } },
        undefined, /interference|bottom|seat|depth/],
      [{ camlock: { fly: true, dia_mm: 6, ...CAM, cam_bolt_dia_mm: 7 } },
        undefined, /bolt|seat|mismatch/],
      [{ camlock: { fly: true, dia_mm: 20 } }, undefined, /tool|dia|wide|width/],
      [{ camlock: { fly: true } },
        validateToolCrib({
          version: 1,
          tools: [
            { id: "EM20.00", kind: "endmill", dia_mm: 20, native_label: "20mm" },
            { id: "BN9.00", kind: "ball-nose", dia_mm: 9, native_label: "9mm" },
          ],
        }) as Obj, /tool|crib|endmill/],
    ];
    for (const [cfg, crib2, re] of cases) {
      const r = await classify("top", cfg, crib2);
      expect(clLayers(r.man)).toEqual([]);
      const flag = flagWith(r.man, "camlock_not_flown")!;
      expect(flag).toBeDefined();
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|hand/);
      expect(r.man.layers.some((l) =>
        l.layer === "DRILL_D15.00_D12.50")).toBe(true);
    }
  }, 180_000);

  test("bottom: SIDE_B measured, housing second-side artifact consumed, bolt second-side stands", async () => {
    const { man } = await classify("bottom", FLY);
    const dd = clLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("CAMLOCK_SIDE_B");
    expect(dd[0]!.est.camlock.edge).toBe("bottom");
    expect(dd[0]!.est.camlock.depth_mm).toBeCloseTo(12.5, 3);
    expect(
      man.flags.filter((f) => f.includes("HOLE NOT FROM TOP")).length,
    ).toBe(1);
    const flag = flagWith(man, "camlock_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
  }, 120_000);

  test("hostile classify: neighbour/edge-close/merged/partial/bolt named, census stands", async () => {
    const cases: [string, RegExp][] = [
      ["neighbourHole", /neighbour|hole|land|clearance/],
      ["edgeClose", /edge|profile|land|bolt|clearance/],
      ["merged", /merged|land|neighbour/],
      ["housingOnly", /partial|bolt|ambiguous/],
      ["extraBolt", /partial|bolt|ambiguous/],
      ["boltAway", /bolt|edge|ambiguous/],
      ["boltFar", /partial|bolt|ambiguous/],
      ["partialStep", /partial|step|depth|ambiguous/],
      ["partialHole", /partial|hole|floor|ambiguous/],
    ];
    for (const [name, re] of cases) {
      const { man } = await classify(name, FLY);
      expect(clLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("camlock_not_flown") || f.includes("camlock_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name}: no camlock flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|move|hand/);
      expect(man.layers.some((l) => l.operation === "drill")).toBe(true);
    }
  }, 300_000);

  test("controls unchanged opt-in, no camlock flag/layer, never double-flown", async () => {
    for (const name of [
      "plainPocket", "roundPocket", "boreThru", "deepMortise",
      "biscuitSlot", "dadoGroove", "plainHole", "hingeCup",
    ]) {
      const { man } = await classify(name, FLY);
      expect(clLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("camlock"))).toBe(false);
    }
    // All joinery opt-ins on the cam lock: camlock
    // owns it, hingecup/mortise/biscuit/dado never
    // double-fly.
    const both = await classify("top", {
      ...FLY, hingecup: { fly: true, dia_mm: 6 },
      mortise: { fly: true, dia_mm: 6 },
      biscuit: { fly: true, dia_mm: 6 },
      dado: { fly: true, dia_mm: 6 },
    });
    expect(clLayers(both.man).length).toBe(1);
    expect(both.man.layers.filter((l) => l.operation === "hingecup"))
      .toEqual([]);
    expect(both.man.layers.filter((l) => l.operation === "mortise"))
      .toEqual([]);
    expect(both.man.layers.filter((l) => l.operation === "biscuit"))
      .toEqual([]);
    expect(both.man.layers.filter((l) => l.operation === "dado"))
      .toEqual([]);
    // Hinge cup with both opt-ins: hingecup owns
    // it, no camlock double-fly.
    const hinge = await classify("hingeCup", {
      ...FLY, hingecup: { fly: true, dia_mm: 6 },
    });
    expect(hinge.man.layers.filter((l) => l.operation === "hingecup").length)
      .toBe(1);
    expect(clLayers(hinge.man)).toEqual([]);
  }, 300_000);
});

describe("cam lock e2e", () => {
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

  test("top: camlock rings < profile, bolt drill, gcode+sim clean floor/wall preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planDd = chosen(job).layers.find((l: Obj) => l.operation === "camlock");
    expect(planDd).toBeDefined();
    expect(planDd.kind).toBe("endmill");
    expect(planDd.note.toLowerCase()).toContain("cam");
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.operation === "camlock");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(profIdx).toBeGreaterThan(ddIdx);
    expect(ops.some((o) =>
      o.operation === "drill" && o.layer === "DRILL_D15.00_D12.50")).toBe(false);
    expect(ops.some((o) => o.operation === "drill")).toBe(true);
    const feeds = (ops[ddIdx]!.moves as Obj[]).filter((m) => m.t === "feed");
    // Outer contour ring radius 7.5-3=4.5 about
    // (34,60), floor Z 5.5.
    expect(feeds.some((m) =>
      Math.abs(Math.hypot(m.x - 34, m.y - 60) - 4.5) < 0.01 &&
      Math.abs(m.z - 5.5) < 0.01)).toBe(true);
    expect(ops[ddIdx]!.notes.join(" ").toLowerCase()).toContain("floor");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `camlock top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
    expect(offJob.layers.some((l: Obj) => l.operation === "camlock")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("camlock"))).toBe(false);
  }, 300_000);

  test("bottom sheet: side-B camlock < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "380x200x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planDd = chosen(job).layers.find((l: Obj) => l.operation === "camlock");
    expect(planDd).toBeDefined();
    expect(planDd.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.operation === "camlock");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planDd.layer.split("__")[0]),
    );
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(ops[ddIdx]!.side).toBe("B");
    expect(profIdx).toBeGreaterThan(ddIdx);
    expect(job.flags.some((f: string) => f.includes("camlock_not_flown"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `camlock bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom camlock stripped + named, no camlock cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("camlock_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some((l: Obj) => l.operation === "camlock")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "camlock")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);

  test("hostile record + camlock-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const cutMoves = JSON.parse(pristine) as Obj;
    for (const o of cutMoves.toolpaths.operations) {
      if (o.operation !== "camlock") continue;
      for (const m of o.moves) if (m.t === "feed" && m.z < 15) m.y += 3;
    }
    writeFileSync(jobPath, JSON.stringify(cutMoves));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie"),
    ).toBe(true);

    for (const patch of [
      { housing_dia_mm: 18 },
      { depth_mm: 9 },
      { tool_dia_mm: 20 },
      { bolt_offset_mm: 20 },
      { edge_distance_mm: 99 },
      { bolt_centre_mm: [18, 60] },
      {
        seat: {
          cam_dia_mm: 14.6, cam_depth_mm: 12, cam_bolt_dia_mm: 5,
          dia_clearance_mm: 2, depth_clearance_mm: 0.5,
          bolt_dia_diff_mm: 0,
        },
      },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find((l: Obj) => l.operation === "camlock").est.camlock,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/camlock/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("camlock");
    }
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in cam lock housing: generator refuses by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const dd = job.layers.find((l: Obj) => l.operation === "camlock");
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
      .rejects.toThrow(/camlock.*clamp|clamp.*camlock/i);
  }, 300_000);
});
