// v428mortiseedge — closed mortise flown/measured
// (Round 46 refill).
//
// Verify-first on base v4 b702e8cb (probe, TMPDIR=
// tmp-scratch, node_modules copied sibling dadoedge,
// never bun install; plate 160x120x18, closed
// rectangular blind socket 40.00x12.40 depth 12,
// stopped all sides):
// - top: POCKET_D12.00 + PROFILE_THRU, no flags —
//   generic pocket, mortise length/width/depth/floor/
//   walls/corner radius and mating tenon clearance
//   unnamed/unmeasured.
// - bottom: PROFILE_THRU only + generic "POCKET NOT
//   FROM TOP (second-side pocket)" flag footprint
//   40.00x12.40 depth 12 — no side-B mortise layer.
// - mortise config key: not a known opt-in.
// - dado.fly misclaims it as a stopped housing groove
//   (shelf clearance nonsense for a tenon socket):
//   a closed deep socket (both end walls, depth
//   >= 0.75 width, width <= 30, length <= 6 width) is
//   mortise territory, distinct from a dado (shallow
//   housing groove across a face), a plain pocket
//   (wide/shallow), a bridle (open edge segment) and
//   dogbone relief (corner relief on a pocket).
// Not already flown+clearance-measured, so no
// biscuit/domino loose-tenon pivot.
//
// Slice shape (M2): opt-in ONLY (config
// mortise.fly=true, default off byte-identical).
// Classifier measures length/width/depth/floor/walls/
// corner radius from the solid; mating clearance
// measured against recorded tenon dims or an
// exactly-one mating tenon part in the job, else
// named unmeasured. Flown only with recorded
// config/crib endmill exact-or-smaller than the
// mortise width (tool data never invented, no silent
// substitution, ball-nose/wider refused),
// contour+passes before profile, artifacts consumed,
// floor/wall surfaces preserved, sharp corners leave
// the recorded tool-radius fillet (named). Bottom
// mortise side-B only in a ready flip mirrored;
// no-flip strip+name, never side A. Ambiguous/
// partial/no-tool/mismatch/neighbour/clamp/hostile
// refused by name binding+remedy, census stands;
// plain pocket/dado/bridle-open/dogbone controls
// unchanged, never double-flown. Sim declares exactly
// the validated mortise void; hostile record fails by
// name generator+sim; undeclared overcut gouge/oopsie.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/mortise_edge.test.ts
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
  root = mkdtempSync(join(SCRATCH, "mortiseedge-"));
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
  // Mortise 40 long (x 60..100) x 12.4 wide
  // (y 53.8..66.2), depth 12 (floor z6 top / z12 bottom).
  const mort = (x0 = 60, y0 = 53.8, z0 = 6, z1 = 19) =>
    box(x0, y0, z0, x0 + 40, y0 + 12.4, z1);
  const variants: Record<string, () => ShapeHandle> = {
    top: () => cutAll([mort()]),
    vertical: () => cutAll([box(73.8, 40, 6, 86.2, 80, 19)]),
    bottom: () => cutAll([mort(60, 53.8, -1, 12)]),
    two: () => cutAll([
      mort(25, 30), mort(95, 77.6),
    ]),
    merged: () => cutAll([mort(60, 53.8), mort(60, 67.2)]),
    neighbourHole: () => cutAll([mort(), cylZ(80, 69.7, -1, 3, 20)]),
    edgeClose: () => cutAll([mort(60, 1)]),
    partialStep: () => cutAll([
      box(55, 53.8, 6, 80, 66.2, 19),
      box(80, 53.8, 9, 105, 66.2, 19),
    ]),
    partialHole: () => cutAll([mort(), cylZ(80, 60, -1, 3, 20)]),
    plainPocket: () => cutAll([box(50, 40, 12, 110, 80, 19)]),
    shallowSlot: () => cutAll([box(60, 53.8, 12, 100, 66.2, 19)]),
    dadoGroove: () => cutAll([box(70.8, -1, 12, 89.2, 121, 19)]),
    // Open edge slot (bridle territory): channel open
    // to the north edge, no closed socket.
    openSlot: () => cutAll([box(60, 108, 6, 100, 121, 12.4)]),
    plainHole: () => cutAll([cylZ(80, 60, -1, 3, 20)]),
    plain: () => box(0, 0, 0, 50, 40, 18),
    bottomSheetPart: () => cutAll([
      mort(60, 53.8, -1, 12), box(120, 8, -1, 150, 30, 4),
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
  // Mortise plate + exactly-one loose tenon blank
  // 39.6 (width) x 12 (thickness) x 11 (length):
  // clearances 0.40 / 0.40 / 1.00.
  compound("tenonJob", [
    load(steps.get("top")!),
    box(200, 0, 0, 239.6, 12, 11),
  ]);
  compound("twoTenons", [
    load(steps.get("top")!),
    box(200, 0, 0, 239.6, 12, 11),
    box(200, 40, 0, 239.6, 52, 11),
  ]);
  compound("thickTenon", [
    load(steps.get("top")!),
    box(200, 0, 0, 239.6, 12.8, 11),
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

const mortiseLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "mortise") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = { mortise: { fly: true, dia_mm: 6 } };
const TENON = {
  tenon_thickness_mm: 12, tenon_width_mm: 39.6, tenon_length_mm: 11,
};

describe("mortise detection (v428mortiseedge)", () => {
  test("config: mortise.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(
      { mortise: { fly: true, dia_mm: 6, ...TENON } }, "test",
    ) as Obj;
    expect(ok.mortise.fly).toBe(true);
    expect(() =>
      validatePreferences({ mortise: { fly: "yes" } }, "test"),
    ).toThrow(/mortise/);
    expect(() =>
      validatePreferences({ mortise: { fly: true, dia_mm: -6 } }, "test"),
    ).toThrow(/mortise/);
    expect(() =>
      validatePreferences(
        { mortise: { fly: true, tenon_thickness_mm: 12 } }, "test",
      ),
    ).toThrow(/mortise/);
    expect(() =>
      validatePreferences(
        { mortise: { fly: true, ball_dia_mm: 12 } }, "test",
      ),
    ).toThrow(/mortise/);
  });

  test("default off: base census, socket unnamed generic pocket/second-side", async () => {
    const { man } = await classify("top");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D12.00", "PROFILE_THRU",
    ]);
    expect(mortiseLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("mortise"))).toBe(false);
    const bottom = await classify("bottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual(["PROFILE_THRU"]);
    expect(flagWith(bottom.man, "POCKET NOT FROM TOP")).toBeDefined();
    expect(bottom.man.flags.some((f) => f.includes("mortise"))).toBe(false);
  }, 120_000);

  test("opt-in top: MORTISE measured length/width/depth/corner, pocket consumed, clearance unmeasured named", async () => {
    const { man, dxfs } = await classify("top", FLY);
    const dd = mortiseLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("MORTISE");
    expect(dd[0]!.centres).toEqual([[80, 60]]);
    const rec = dd[0]!.est.mortise;
    expect(rec.start_mm).toEqual([60, 60]);
    expect(rec.end_mm).toEqual([100, 60]);
    expect(rec.length_mm).toBeCloseTo(40, 3);
    expect(rec.width_mm).toBeCloseTo(12.4, 3);
    expect(rec.depth_mm).toBeCloseTo(12, 3);
    expect(rec.tool_dia_mm).toBeCloseTo(6, 3);
    expect(rec.corner_radius_mm).toBeCloseTo(3, 3);
    expect(rec.mating).toBeUndefined();
    expect(dxfs.has(dd[0]!.layer)).toBe(true);
    expect(man.layers.some((l) => l.operation === "pocket")).toBe(false);
    const flag = flagWith(man, "mortise_detected")!;
    expect(flag).toContain("12.40");
    expect(flag.toLowerCase()).toContain("clearance unmeasured");
    expect(flagWith(man, "mortise_not_flown")).toBeUndefined();
  }, 60_000);

  test("vertical + exact-width tool: measured axis, single-pass tool", async () => {
    const vt = await classify("vertical", FLY);
    const rec = mortiseLayers(vt.man)[0]!.est.mortise;
    expect(rec.start_mm).toEqual([80, 40]);
    expect(rec.end_mm).toEqual([80, 80]);
    expect(rec.width_mm).toBeCloseTo(12.4, 3);
    const exact = await classify(
      "top", { mortise: { fly: true, dia_mm: 12.4 } });
    expect(mortiseLayers(exact.man)[0]!.est.mortise.tool_dia_mm)
      .toBeCloseTo(12.4, 3);
    expect(flagWith(exact.man, "mortise_detected")!.toLowerCase())
      .toContain("exact-width");
  }, 120_000);

  test("crib endmill flies; recorded tenon clearance measured; interference/no-tool/mismatch refused", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        { id: "EM9.53", kind: "endmill", dia_mm: 9.53, native_label: "3/8in" },
        { id: "EM12.70", kind: "endmill", dia_mm: 12.7, native_label: "1/2in" },
      ],
    });
    const { man } = await classify(
      "top", { mortise: { fly: true } }, crib as Obj);
    expect(mortiseLayers(man).length).toBe(1);
    // Largest crib endmill no wider than 12.4.
    expect(mortiseLayers(man)[0]!.est.mortise.tool_dia_mm).toBeCloseTo(9.53, 3);
    expect(flagWith(man, "mortise_detected")).toContain("crib");

    const tenon = await classify("top", {
      mortise: { fly: true, dia_mm: 6, ...TENON },
    });
    const srec = mortiseLayers(tenon.man)[0]!.est.mortise;
    expect(srec.mating.tenon_thickness_mm).toBeCloseTo(12, 3);
    expect(srec.mating.thickness_clearance_mm).toBeCloseTo(0.4, 3);
    expect(srec.mating.width_clearance_mm).toBeCloseTo(0.4, 3);
    expect(srec.mating.depth_clearance_mm).toBeCloseTo(1, 3);
    expect(flagWith(tenon.man, "mortise_detected")!.toLowerCase())
      .toContain("clearance");

    const cases: [Obj, Obj | undefined, RegExp][] = [
      [{ mortise: { fly: true, dia_mm: 6, ...TENON, tenon_thickness_mm: 13 } },
        undefined, /interference|tenon|clearance/],
      [{ mortise: { fly: true, dia_mm: 6, ...TENON, tenon_length_mm: 12.5 } },
        undefined, /interference|bottom|tenon|depth/],
      [{ mortise: { fly: true, dia_mm: 16 } }, undefined, /tool|dia|wide|width/],
      [{ mortise: { fly: true } },
        validateToolCrib({
          version: 1,
          tools: [
            { id: "EM16.00", kind: "endmill", dia_mm: 16, native_label: "16mm" },
            { id: "BN9.00", kind: "ball-nose", dia_mm: 9, native_label: "9mm" },
          ],
        }) as Obj, /tool|crib|endmill/],
    ];
    for (const [cfg, crib2, re] of cases) {
      const r = await classify("top", cfg, crib2);
      expect(mortiseLayers(r.man)).toEqual([]);
      const flag = flagWith(r.man, "mortise_not_flown")!;
      expect(flag).toBeDefined();
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|hand/);
      expect(r.man.layers.some((l) => l.operation === "pocket")).toBe(true);
    }
  }, 180_000);

  test("bottom: SIDE_B measured, second-side artifact consumed", async () => {
    const { man } = await classify("bottom", FLY);
    const dd = mortiseLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("MORTISE_SIDE_B");
    expect(dd[0]!.est.mortise.edge).toBe("bottom");
    expect(dd[0]!.est.mortise.depth_mm).toBeCloseTo(12, 3);
    expect(flagWith(man, "POCKET NOT FROM TOP")).toBeUndefined();
    const flag = flagWith(man, "mortise_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
  }, 120_000);

  test("two mortises + tenon part mating: each named; exactly-one tenon clearance measured, two tenons unmeasured, thick tenon named", async () => {
    const two = await classify("two", FLY);
    expect(mortiseLayers(two.man).length).toBe(2);
    expect(
      two.man.flags.filter((f) => f.includes("mortise_detected")).length,
    ).toBe(2);
    const job = await classify("tenonJob", FLY);
    const rec = mortiseLayers(job.man)[0]!.est.mortise;
    expect(rec.mating.tenon_thickness_mm).toBeCloseTo(12, 3);
    expect(rec.mating.thickness_clearance_mm).toBeCloseTo(0.4, 3);
    expect(rec.mating.width_clearance_mm).toBeCloseTo(0.4, 3);
    expect(job.man.flags.some((f) =>
      f.toLowerCase().includes("clearance"))).toBe(true);
    const twoT = await classify("twoTenons", FLY);
    expect(mortiseLayers(twoT.man)[0]!.est.mortise.mating).toBeUndefined();
    const thick = await classify("thickTenon", FLY);
    expect(mortiseLayers(thick.man)[0]!.est.mortise.mating).toBeUndefined();
    expect(thick.man.flags.some((f) =>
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
      expect(mortiseLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("mortise_not_flown") || f.includes("mortise_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name}: no mortise flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|move|hand/);
      expect(man.layers.some((l) => l.operation === "pocket")).toBe(true);
    }
  }, 300_000);

  test("controls unchanged opt-in, no mortise flag/layer, never double-flown", async () => {
    for (const name of [
      "plainPocket", "shallowSlot", "dadoGroove", "openSlot", "plainHole",
    ]) {
      const { man } = await classify(name, FLY);
      expect(mortiseLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("mortise"))).toBe(false);
    }
    // Both opt-ins on the mortise: mortise owns it,
    // dado never double-flies the closed socket.
    const both = await classify("top", {
      ...FLY, dado: { fly: true, dia_mm: 6 },
    });
    expect(mortiseLayers(both.man).length).toBe(1);
    expect(both.man.layers.filter((l) => l.operation === "dado"))
      .toEqual([]);
    // Dado alone names the closed socket as mortise
    // territory instead of misclaiming it.
    const dadoOnly = await classify("top", {
      dado: { fly: true, dia_mm: 6 },
    });
    expect(dadoOnly.man.layers.filter((l) => l.operation === "dado"))
      .toEqual([]);
    expect(dadoOnly.man.flags.some((f) =>
      f.toLowerCase().includes("mortise"))).toBe(true);
    // Dogbone both-opt-ins: mortise owns the socket,
    // no dogbone relief layer/flag on it.
    const dog = await classify("top", {
      ...FLY, dogbone_relief: { fly: true },
    });
    expect(mortiseLayers(dog.man).length).toBe(1);
    expect(dog.man.flags.some((f) => f.includes("dogbone_detected")))
      .toBe(false);
  }, 300_000);
});

describe("mortise e2e", () => {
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

  test("top: mortise contour/passes < profile, gcode+sim clean floor/walls preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planDd = chosen(job).layers.find((l: Obj) => l.operation === "mortise");
    expect(planDd).toBeDefined();
    expect(planDd.kind).toBe("endmill");
    expect(planDd.note.toLowerCase()).toContain("mortise");
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.operation === "mortise");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(profIdx).toBeGreaterThan(ddIdx);
    expect(ops.some((o) => o.operation === "pocket")).toBe(false);
    const feeds = (ops[ddIdx]!.moves as Obj[]).filter((m) => m.t === "feed");
    // Contour inset tool radius: x 63..97, y 56.8..63.2,
    // floor Z 6.
    expect(feeds.some((m) =>
      Math.abs(m.x - 63) < 0.01 && Math.abs(m.y - 56.8) < 0.01 &&
      Math.abs(m.z - 6) < 0.01)).toBe(true);
    expect(feeds.some((m) =>
      Math.abs(m.x - 97) < 0.01 && Math.abs(m.y - 63.2) < 0.01 &&
      Math.abs(m.z - 6) < 0.01)).toBe(true);
    expect(ops[ddIdx]!.notes.join(" ").toLowerCase()).toContain("floor");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `mortise top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
    expect(offJob.layers.some((l: Obj) => l.operation === "mortise")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("mortise"))).toBe(false);
  }, 300_000);

  test("bottom sheet: side-B mortise < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "380x200x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planDd = chosen(job).layers.find((l: Obj) => l.operation === "mortise");
    expect(planDd).toBeDefined();
    expect(planDd.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.operation === "mortise");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planDd.layer.split("__")[0]),
    );
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(ops[ddIdx]!.side).toBe("B");
    expect(profIdx).toBeGreaterThan(ddIdx);
    expect(job.flags.some((f: string) => f.includes("mortise_not_flown"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `mortise bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom mortise stripped + named, no mortise cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("mortise_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some((l: Obj) => l.operation === "mortise")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "mortise")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);

  test("hostile record + mortise-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const mortCut = JSON.parse(pristine) as Obj;
    for (const o of mortCut.toolpaths.operations) {
      if (o.operation !== "mortise") continue;
      for (const m of o.moves) if (m.t === "feed" && m.z < 10) m.y += 3;
    }
    writeFileSync(jobPath, JSON.stringify(mortCut));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie"),
    ).toBe(true);

    for (const patch of [
      { width_mm: 20 },
      { depth_mm: 9 },
      { tool_dia_mm: 16 },
      { length_mm: 30 },
      { corner_radius_mm: 9 },
      {
        mating: {
          tenon_thickness_mm: 12, tenon_width_mm: 39.6,
          tenon_length_mm: 11, thickness_clearance_mm: 2,
          width_clearance_mm: 0.4, depth_clearance_mm: 1,
          source: "recorded",
        },
      },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find((l: Obj) => l.operation === "mortise").est.mortise,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/mortise/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("mortise");
    }
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in mortise: generator refuses by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const dd = job.layers.find((l: Obj) => l.operation === "mortise");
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
      .rejects.toThrow(/mortise.*clamp|clamp.*mortise/i);
  }, 300_000);
});
