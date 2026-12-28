// v428shelfpin — shelf-pin hole pattern
// flown/measured (Round 49 refill).
//
// Verify-first on base v4 b6f577f9 (probe, TMPDIR=
// tmp-scratch, node_modules copied sibling, never bun
// install; cabinet side 160x180x18, row x=37,
// y=42/74/106/138 pitch 32, D5 depth 11):
// - top: generic DRILL + PROFILE_THRU, no flags —
//   pitch/edge distance/straightness/pin fit unnamed.
// - bottom: PROFILE_THRU + HOLE NOT FROM TOP flags —
//   no side-B shelf-pin row.
// - shelfpin config key: unknown-key refusal.
// A uniform blind row (>=4 equal dia/depth holes,
// axis-aligned, pitch 16..64 uniform, straight) at a
// measured edge distance is shelf-pin territory,
// distinct from a plain hole/drill pattern (<4 or
// through or outside class), a hinge-cup pilot pair
// and a dado groove. Not already flown+fit-measured,
// so no pivot.
//
// Slice shape (M2): opt-in ONLY (config
// shelfpin.fly=true, default off byte-identical).
// Classifier measures centres/dia/depth/pitch/pitch
// deviation/straightness/edge distance/land from the
// solid; pin fit measured against recorded pin dims,
// else named unmeasured. Row flown before profile
// only with a recorded config/crib tool exact-dia to
// the hole (tool/pin data never invented, ball-nose/
// wider/smaller refused). Bottom row side-B only in a
// ready flip mirrored; no-flip strip+name, never
// side A. Ambiguous/partial/no-tool/mismatch/
// neighbour/clamp/hostile refused by name
// binding+remedy, census stands; plain hole/drill/
// hingecup-pilot controls unchanged, never
// double-flown. Sim declares exactly the validated
// hole discs; hostile record fails by name
// generator+sim; undeclared overcut gouge/oopsie.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/shelf_pin.test.ts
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
  root = mkdtempSync(join(SCRATCH, "shelfpin-"));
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
  const plate = () => box(0, 0, 0, 160, 180, 18);
  const cylZ = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const cutAll = (cutters: ShapeHandle[], base?: ShapeHandle) => {
    let p = base ?? plate();
    for (const c of cutters) p = cut(p, c);
    return p;
  };
  // Shelf-pin row D5 depth 11, x=37 (edge distance
  // 37, edge land 34.5), y=42..138 pitch 32.
  // Top floor z7 / bottom floor z11.
  const hole = (cx: number, cy: number, bottom = false, r = 2.5, depth = 11) =>
    cylZ(cx, cy, bottom ? -1 : 18 - depth, r, depth + 1);
  const row = (cx = 37, bottom = false) =>
    [42, 74, 106, 138].map((y) => hole(cx, y, bottom));
  const variants: Record<string, () => ShapeHandle> = {
    top: () => cutAll(row()),
    bottom: () => cutAll(row(37, true)),
    twoRows: () => cutAll([...row(37), ...row(123)]),
    mergedRows: () => cutAll([...row(37), ...row(43)]),
    neighbourHole: () => cutAll([...row(), cylZ(43.5, 90, -1, 3, 20)]),
    edgeClose: () => cutAll(row(3.5)),
    extraHole: () => cutAll([...row(), hole(37, 154)]),
    mismatchDia: () => cutAll([
      hole(37, 42), hole(37, 74), hole(37, 106, false, 3), hole(37, 138),
    ]),
    mismatchDepth: () => cutAll([
      hole(37, 42), hole(37, 74), hole(37, 106, false, 2.5, 8), hole(37, 138),
    ]),
    pitchIrregular: () => cutAll(
      [42, 74, 106, 146].map((y) => hole(37, y))),
    straightness: () => cutAll([
      hole(37, 42), hole(38.2, 74), hole(37, 106), hole(37, 138),
    ]),
    partialThru: () => cutAll([
      hole(37, 42), hole(37, 74), hole(37, 106),
      cylZ(37, 138, -1, 2.5, 20),
    ]),
    pitchTight: () => cutAll(
      [42, 54, 66, 78].map((y) => hole(37, y))),
    threeRow: () => cutAll([42, 74, 106].map((y) => hole(37, y))),
    thruRow: () => cutAll(
      [42, 74, 106, 138].map((y) => cylZ(37, y, -1, 2.5, 20))),
    plainHole: () => cutAll([cylZ(80, 90, -1, 3, 20)]),
    plainPocket: () => cutAll([box(50, 60, 12, 110, 120, 19)]),
    dadoGroove: () => cutAll([box(70.8, -1, 12, 89.2, 181, 19)]),
    hingeCup: () => cutAll([
      cylZ(80, 90, 6, 17.5, 13),
      cylZ(80, 67.5, 10, 1.5, 9), cylZ(80, 112.5, 10, 1.5, 9),
    ]),
    plain: () => box(0, 0, 0, 50, 40, 18),
    bottomSheetPart: () => cutAll([
      ...row(37, true), box(120, 8, -1, 150, 30, 4),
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

const spLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "shelfpin") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = { shelfpin: { fly: true, dia_mm: 5 } };
const PIN = { pin_dia_mm: 4.8, pin_length_mm: 10 };

describe("shelf pin detection (v428shelfpin)", () => {
  test("config: shelfpin.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(
      { shelfpin: { fly: true, dia_mm: 5, ...PIN } }, "test",
    ) as Obj;
    expect(ok.shelfpin.fly).toBe(true);
    expect(() =>
      validatePreferences({ shelfpin: { fly: "yes" } }, "test"),
    ).toThrow(/shelfpin/);
    expect(() =>
      validatePreferences({ shelfpin: { fly: true, dia_mm: -5 } }, "test"),
    ).toThrow(/shelfpin/);
    expect(() =>
      validatePreferences(
        { shelfpin: { fly: true, pin_dia_mm: 4.8 } }, "test"),
    ).toThrow(/shelfpin/);
    expect(() =>
      validatePreferences(
        { shelfpin: { fly: true, ball_dia_mm: 5 } }, "test"),
    ).toThrow(/shelfpin/);
  });

  test("default off: base census, row unnamed generic drills/second-side", async () => {
    const { man } = await classify("top");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "DRILL_D5.00_D11.00", "PROFILE_THRU",
    ]);
    expect(spLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("shelfpin"))).toBe(false);
    const bottom = await classify("bottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual(["PROFILE_THRU"]);
    expect(
      bottom.man.flags.filter((f) => f.includes("HOLE NOT FROM TOP")).length,
    ).toBe(4);
    expect(bottom.man.flags.some((f) => f.includes("shelfpin"))).toBe(false);
  }, 120_000);

  test("opt-in top: SHELFPIN measured pitch/edge/straightness, drills consumed, fit unmeasured named", async () => {
    const { man, dxfs } = await classify("top", FLY);
    const dd = spLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("SHELFPIN");
    expect(dd[0]!.centres).toEqual(
      [[37, 42], [37, 74], [37, 106], [37, 138]]);
    const rec = dd[0]!.est.shelfpin;
    expect(rec.centres_mm).toEqual(
      [[37, 42], [37, 74], [37, 106], [37, 138]]);
    expect(rec.hole_dia_mm).toBeCloseTo(5, 3);
    expect(rec.depth_mm).toBeCloseTo(11, 3);
    expect(rec.pitch_mm).toBeCloseTo(32, 3);
    expect(rec.pitch_dev_mm).toBeCloseTo(0, 3);
    expect(rec.straightness_mm).toBeCloseTo(0, 3);
    expect(rec.edge_distance_mm).toBeCloseTo(37, 3);
    expect(rec.edge_land_mm).toBeCloseTo(34.5, 3);
    expect(rec.tool_dia_mm).toBeCloseTo(5, 3);
    expect(rec.fit).toBeUndefined();
    expect(dxfs.has(dd[0]!.layer)).toBe(true);
    expect(man.layers.some((l) => l.operation === "drill")).toBe(false);
    const flag = flagWith(man, "shelfpin_detected")!;
    expect(flag).toContain("32.00");
    expect(flag).toContain("37.00");
    expect(flag.toLowerCase()).toContain("fit unmeasured");
    expect(flagWith(man, "shelfpin_not_flown")).toBeUndefined();
  }, 60_000);

  test("two rows: each named flown", async () => {
    const two = await classify("twoRows", FLY);
    expect(spLayers(two.man).length).toBe(2);
    expect(
      two.man.flags.filter((f) => f.includes("shelfpin_detected")).length,
    ).toBe(2);
  }, 120_000);

  test("crib exact tool flies; recorded pin fit measured; interference/no-tool/mismatch refused", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM5.00", kind: "endmill", dia_mm: 5, native_label: "5mm" },
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
      ],
    });
    const { man } = await classify(
      "top", { shelfpin: { fly: true } }, crib as Obj);
    expect(spLayers(man).length).toBe(1);
    expect(spLayers(man)[0]!.est.shelfpin.tool_dia_mm).toBeCloseTo(5, 3);
    expect(flagWith(man, "shelfpin_detected")).toContain("crib");

    const recJob = await classify("top", {
      shelfpin: { fly: true, dia_mm: 5, ...PIN },
    });
    const srec = spLayers(recJob.man)[0]!.est.shelfpin;
    expect(srec.fit.pin_dia_mm).toBeCloseTo(4.8, 3);
    expect(srec.fit.dia_clearance_mm).toBeCloseTo(0.2, 3);
    expect(srec.fit.depth_clearance_mm).toBeCloseTo(1, 3);
    expect(flagWith(recJob.man, "shelfpin_detected")!.toLowerCase())
      .toContain("fit");

    const cases: [Obj, Obj | undefined, RegExp][] = [
      [{ shelfpin: { fly: true, dia_mm: 5, pin_dia_mm: 5.4, pin_length_mm: 10 } },
        undefined, /interference|fit|pin|clearance/],
      [{ shelfpin: { fly: true, dia_mm: 5, pin_dia_mm: 4.8, pin_length_mm: 12 } },
        undefined, /interference|bottom|fit|depth/],
      [{ shelfpin: { fly: true, dia_mm: 6.35 } }, undefined, /tool|dia|match/],
      [{ shelfpin: { fly: true, dia_mm: 3 } }, undefined, /tool|dia|match/],
      [{ shelfpin: { fly: true } },
        validateToolCrib({
          version: 1,
          tools: [
            { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
            { id: "BN5.00", kind: "ball-nose", dia_mm: 5, native_label: "5mm" },
          ],
        }) as Obj, /tool|crib|endmill/],
    ];
    for (const [cfg, crib2, re] of cases) {
      const r = await classify("top", cfg, crib2);
      expect(spLayers(r.man)).toEqual([]);
      const flag = flagWith(r.man, "shelfpin_not_flown")!;
      expect(flag).toBeDefined();
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|hand/);
      expect(r.man.layers.some((l) => l.operation === "drill")).toBe(true);
    }
  }, 180_000);

  test("bottom: SIDE_B measured, second-side hole artifacts consumed", async () => {
    const { man } = await classify("bottom", FLY);
    const dd = spLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("SHELFPIN_SIDE_B");
    expect(dd[0]!.est.shelfpin.edge).toBe("bottom");
    expect(dd[0]!.est.shelfpin.depth_mm).toBeCloseTo(11, 3);
    expect(
      man.flags.filter((f) => f.includes("HOLE NOT FROM TOP")).length,
    ).toBe(0);
    const flag = flagWith(man, "shelfpin_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
  }, 120_000);

  test("hostile classify: neighbour/edge/merged/partial/mismatch/pitch/straight named, census stands", async () => {
    const cases: [string, RegExp][] = [
      ["neighbourHole", /neighbour|hole|land|clearance/],
      ["edgeClose", /edge|profile|land|clearance/],
      ["mergedRows", /merged|land|neighbour/],
      ["extraHole", /partial|pitch|ambiguous/],
      ["mismatchDia", /mismatch|dia|ambiguous/],
      ["mismatchDepth", /mismatch|depth|ambiguous/],
      ["pitchIrregular", /pitch|ambiguous/],
      ["straightness", /straight|ambiguous/],
      ["partialThru", /partial|through|ambiguous/],
      ["pitchTight", /pitch|ambiguous/],
    ];
    for (const [name, re] of cases) {
      const { man } = await classify(name, FLY);
      expect(spLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("shelfpin_not_flown") || f.includes("shelfpin_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name}: no shelfpin flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|move|hand/);
      expect(man.layers.some((l) =>
        l.operation === "drill" || l.operation === "profile")).toBe(true);
    }
  }, 300_000);

  test("controls unchanged opt-in, no shelfpin flag/layer, never double-flown", async () => {
    for (const name of [
      "threeRow", "thruRow", "plainHole", "plainPocket",
      "dadoGroove", "hingeCup",
    ]) {
      const { man } = await classify(name, FLY);
      expect(spLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("shelfpin"))).toBe(false);
    }
    // Hingecup opt-in too: hingecup owns its cup,
    // shelfpin never double-flies the pilots.
    const both = await classify("hingeCup", {
      ...FLY, hingecup: { fly: true, dia_mm: 6 },
    });
    expect(both.man.layers.filter((l) => l.operation === "hingecup").length)
      .toBe(1);
    expect(spLayers(both.man)).toEqual([]);
    // Dado opt-in too on the row: shelfpin owns it.
    const dado = await classify("top", {
      ...FLY, dado: { fly: true, dia_mm: 6 },
    });
    expect(spLayers(dado.man).length).toBe(1);
    expect(dado.man.layers.filter((l) => l.operation === "dado"))
      .toEqual([]);
  }, 300_000);
});

describe("shelf pin e2e", () => {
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

  test("top: shelfpin plunges < profile, gcode+sim clean floor/wall preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planDd = chosen(job).layers.find((l: Obj) => l.operation === "shelfpin");
    expect(planDd).toBeDefined();
    expect(planDd.kind).toBe("endmill");
    expect(planDd.note.toLowerCase()).toContain("shelf");
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.operation === "shelfpin");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(profIdx).toBeGreaterThan(ddIdx);
    expect(ops.some((o) => o.operation === "drill")).toBe(false);
    const feeds = (ops[ddIdx]!.moves as Obj[]).filter((m) => m.t === "feed");
    // Plunge to floor Z7 at each measured centre.
    for (const y of [42, 74, 106, 138]) {
      expect(feeds.some((m) =>
        Math.abs(m.x - 37) < 0.01 && Math.abs(m.y - y) < 0.01 &&
        Math.abs(m.z - 7) < 0.01)).toBe(true);
    }
    expect(ops[ddIdx]!.notes.join(" ").toLowerCase()).toContain("floor");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `shelfpin top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
    expect(offJob.layers.some((l: Obj) => l.operation === "shelfpin")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("shelfpin"))).toBe(false);
  }, 300_000);

  test("bottom sheet: side-B shelfpin < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "380x220x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planDd = chosen(job).layers.find((l: Obj) => l.operation === "shelfpin");
    expect(planDd).toBeDefined();
    expect(planDd.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.operation === "shelfpin");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planDd.layer.split("__")[0]),
    );
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(ops[ddIdx]!.side).toBe("B");
    expect(profIdx).toBeGreaterThan(ddIdx);
    expect(job.flags.some((f: string) => f.includes("shelfpin_not_flown"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `shelfpin bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom shelfpin stripped + named, no shelfpin cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("shelfpin_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some((l: Obj) => l.operation === "shelfpin")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "shelfpin")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);

  test("hostile record + shelfpin-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const cutMoves = JSON.parse(pristine) as Obj;
    for (const o of cutMoves.toolpaths.operations) {
      if (o.operation !== "shelfpin") continue;
      for (const m of o.moves) if (m.t === "feed" && m.z < 15) m.x += 3;
    }
    writeFileSync(jobPath, JSON.stringify(cutMoves));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie"),
    ).toBe(true);

    for (const patch of [
      { hole_dia_mm: 6 },
      { depth_mm: 8 },
      { tool_dia_mm: 6.35 },
      { pitch_mm: 30 },
      { edge_distance_mm: 99 },
      { centres_mm: [[37, 42], [37, 74], [37, 106], [37, 140]] },
      {
        fit: {
          pin_dia_mm: 4.8, pin_length_mm: 10,
          dia_clearance_mm: 1.5, depth_clearance_mm: 1,
        },
      },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find((l: Obj) => l.operation === "shelfpin").est.shelfpin,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/shelfpin/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("shelfpin");
    }
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in shelf pin row: generator refuses by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const dd = job.layers.find((l: Obj) => l.operation === "shelfpin");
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
      .rejects.toThrow(/shelfpin.*clamp|clamp.*shelfpin/i);
  }, 300_000);
});
