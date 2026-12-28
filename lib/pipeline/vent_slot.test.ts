// v428ventslot — ventilation slot array
// flown/measured (Round 50 refill).
//
// Verify-first on base v4 6f1cd7ec (probe, TMPDIR=
// tmp-scratch, node_modules copied sibling, never bun
// install; enclosure panel 180x140x18, five oblong
// through slots 56x8, centres (90,30..110) pitch 20,
// land 12, open area 5*((56-8)*8+pi*16)=2171.33 mm2):
// - top: PROFILE_THRU + THROUGH_CUT generic, no flags
//   naming count/pitch/land/open area — slot spacing,
//   land survival and airflow area unmeasured.
// - bottom (slots flush on the bottom face, top opening
//   in a recessed pocket floor): POCKET + PROFILE_THRU,
//   the through slots vanish from the census entirely.
// - ventslot config key: unknown-key refusal.
// A uniform repeated oblong through-slot array (>=3
// equal capsules, axis-aligned, uniform pitch, measured
// land/edge distance/open area) is vent territory,
// distinct from a generic slot/pocket (single/two/
// rectangular/blind slots), a keyhole (entry+undercut)
// and a dado groove. Not already flown+open-area
// measured, so no pivot.
//
// Slice shape (M2): opt-in ONLY (config
// ventslot.fly=true, default off byte-identical).
// Classifier measures centres/length/width/pitch/dev/
// alignment/land/edge land/open area + panel ratio
// from the solid; airflow ratio measured against a
// recorded required open area, else named unmeasured.
// Array flown before profile only with a recorded
// config/crib endmill no wider than the slot (tool
// data never invented, ball-nose/wider refused).
// Bottom array (flush bottom opening only) side-B
// only in a ready flip mirrored; no-flip strip+name,
// never side A. Ambiguous/partial/no-tool/mismatch/
// neighbour/clamp/hostile refused by name
// binding+remedy, census stands; plain slot/pocket/
// keyhole/dado/shelfpin controls unchanged, never
// double-flown. Sim declares exactly the validated
// capsule volumes; hostile record fails by name
// generator+sim; undeclared overcut gouge/oopsie.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/vent_slot.test.ts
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
  root = mkdtempSync(join(SCRATCH, "ventslot-"));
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
  // Oblong slot: overall length L, width W, centre
  // (cx,cy), long axis x. Through unless blind.
  const slot = (
    cx: number, cy: number,
    o: { L?: number; W?: number; blindTop?: boolean; blindBottom?: boolean; rect?: boolean } = {},
  ): ShapeHandle[] => {
    const L = o.L ?? 56;
    const W = o.W ?? 8;
    const z0 = o.blindTop ? 10 : -1;
    const z1 = o.blindBottom ? 8 : 19;
    const half = (L - W) / 2;
    if (o.rect) return [box(cx - L / 2, cy - W / 2, z0, cx + L / 2, cy + W / 2, z1)];
    return [
      box(cx - half, cy - W / 2, z0, cx + half, cy + W / 2, z1),
      cylZ(cx - half, cy, z0, W / 2, z1 - z0),
      cylZ(cx + half, cy, z0, W / 2, z1 - z0),
    ];
  };
  const array = (ys = [30, 50, 70, 90, 110]) =>
    ys.flatMap((y) => slot(90, y));
  const variants: Record<string, () => ShapeHandle> = {
    top: () => cutAll(array()),
    bottom: () => cutAll([
      box(50, 18, 14, 130, 122, 19), ...array(),
    ]),
    twoArrays: () => cutAll([
      ...[40, 65, 90].flatMap((y) => slot(45, y, { L: 48 })),
      ...[40, 65, 90].flatMap((y) => slot(135, y, { L: 48 })),
    ]),
    neighbourHole: () => cutAll([...array(), cylZ(90, 38, -1, 3, 20)]),
    edgeClose: () => cutAll(array([5, 25, 45, 65, 85])),
    merged: () => cutAll(array([50, 59, 68, 77, 86])),
    extraSlot: () => cutAll(array([30, 50, 70, 90, 110, 126])),
    mismatchWidth: () => cutAll([
      ...slot(90, 30), ...slot(90, 50), ...slot(90, 70, { W: 10 }),
      ...slot(90, 90), ...slot(90, 110),
    ]),
    mismatchLength: () => cutAll([
      ...slot(90, 30), ...slot(90, 50), ...slot(90, 70, { L: 40 }),
      ...slot(90, 90), ...slot(90, 110),
    ]),
    pitchIrregular: () => cutAll(array([30, 50, 70, 90, 118])),
    alignment: () => cutAll([
      ...slot(90, 30), ...slot(90, 50), ...slot(93, 70),
      ...slot(90, 90), ...slot(90, 110),
    ]),
    partialBlind: () => cutAll([
      ...slot(90, 30), ...slot(90, 50),
      ...slot(90, 70, { blindTop: true }),
      ...slot(90, 90), ...slot(90, 110),
    ]),
    blindArray: () => cutAll(
      [30, 50, 70, 90, 110].flatMap((y) => slot(90, y, { blindTop: true }))),
    blindBottomArray: () => cutAll(
      [30, 50, 70, 90, 110].flatMap((y) => slot(90, y, { blindBottom: true }))),
    singleSlot: () => cutAll(slot(90, 70)),
    twoSlots: () => cutAll([...slot(90, 50), ...slot(90, 90)]),
    rectSlots: () => cutAll(
      [30, 50, 70, 90, 110].flatMap((y) => slot(90, y, { rect: true }))),
    plainPocket: () => cutAll([box(60, 50, 12, 120, 110, 19)]),
    dadoGroove: () => cutAll([box(-1, 60.8, 12, 181, 79.2, 19)]),
    shelfpinRow: () => cutAll(
      [42, 74, 106, 138].map((x) => cylZ(x, 37, 7, 2.5, 12))),
    plain: () => box(0, 0, 0, 50, 40, 18),
    bottomSheetPart: () => cutAll([
      box(50, 18, 14, 130, 122, 19),
      box(140, 8, -1, 170, 30, 4),
      ...array(),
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

const ventLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "ventslot") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = { ventslot: { fly: true, dia_mm: 6 } };
const OPEN = 5 * ((56 - 8) * 8 + Math.PI * 16);

describe("vent slot detection (v428ventslot)", () => {
  test("config: ventslot.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(
      { ventslot: { fly: true, dia_mm: 6, required_open_area_mm2: 1800 } },
      "test",
    ) as Obj;
    expect(ok.ventslot.fly).toBe(true);
    expect(() =>
      validatePreferences({ ventslot: { fly: "yes" } }, "test"),
    ).toThrow(/ventslot/);
    expect(() =>
      validatePreferences({ ventslot: { fly: true, dia_mm: -6 } }, "test"),
    ).toThrow(/ventslot/);
    expect(() =>
      validatePreferences(
        { ventslot: { fly: true, required_open_area_mm2: 0 } }, "test"),
    ).toThrow(/ventslot/);
    expect(() =>
      validatePreferences(
        { ventslot: { fly: true, ball_dia_mm: 6 } }, "test"),
    ).toThrow(/ventslot/);
  });

  test("default off: base census, array unnamed generic through cut", async () => {
    const { man } = await classify("top");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "PROFILE_THRU", "THROUGH_CUT",
    ]);
    expect(ventLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("ventslot"))).toBe(false);
    const bottom = await classify("bottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D4.00", "PROFILE_THRU",
    ]);
    expect(bottom.man.flags.some((f) => f.includes("ventslot"))).toBe(false);
  }, 120_000);

  test("opt-in top: VENTSLOT measured pitch/land/open area, through cut consumed, airflow unmeasured named", async () => {
    const { man, dxfs } = await classify("top", FLY);
    const dd = ventLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("VENTSLOT");
    expect(dd[0]!.centres).toEqual(
      [[90, 30], [90, 50], [90, 70], [90, 90], [90, 110]]);
    const rec = dd[0]!.est.ventslot;
    expect(rec.centres_mm).toEqual(
      [[90, 30], [90, 50], [90, 70], [90, 90], [90, 110]]);
    expect(rec.slot_length_mm).toBeCloseTo(56, 3);
    expect(rec.slot_width_mm).toBeCloseTo(8, 3);
    expect(rec.depth_mm).toBeCloseTo(18, 3);
    expect(rec.pitch_mm).toBeCloseTo(20, 3);
    expect(rec.pitch_dev_mm).toBeCloseTo(0, 3);
    expect(rec.land_mm).toBeCloseTo(12, 3);
    expect(rec.edge_land_mm).toBeCloseTo(26, 3);
    expect(rec.open_area_mm2).toBeCloseTo(OPEN, 1);
    expect(rec.panel_area_mm2).toBeCloseTo(180 * 140, 0);
    expect(rec.open_ratio).toBeCloseTo(OPEN / (180 * 140), 4);
    expect(rec.tool_dia_mm).toBeCloseTo(6, 3);
    expect(rec.airflow).toBeUndefined();
    expect(dxfs.has(dd[0]!.layer)).toBe(true);
    expect(man.layers.some((l) => l.layer === "THROUGH_CUT")).toBe(false);
    const flag = flagWith(man, "ventslot_detected")!;
    expect(flag).toContain("20.00");
    expect(flag).toContain("12.00");
    expect(flag.toLowerCase()).toContain("open area");
    expect(flag.toLowerCase()).toContain("airflow unmeasured");
    expect(flagWith(man, "ventslot_not_flown")).toBeUndefined();
  }, 60_000);

  test("two arrays: each named flown", async () => {
    const two = await classify("twoArrays", FLY);
    expect(ventLayers(two.man).length).toBe(2);
    expect(
      two.man.flags.filter((f) => f.includes("ventslot_detected")).length,
    ).toBe(2);
  }, 120_000);

  test("crib largest fitting tool flies; recorded airflow measured; insufficient/no-tool/mismatch refused", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM3.00", kind: "endmill", dia_mm: 3, native_label: "3mm" },
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        { id: "EM12.00", kind: "endmill", dia_mm: 12, native_label: "12mm" },
      ],
    });
    const { man } = await classify(
      "top", { ventslot: { fly: true } }, crib as Obj);
    expect(ventLayers(man).length).toBe(1);
    expect(ventLayers(man)[0]!.est.ventslot.tool_dia_mm).toBeCloseTo(6.35, 3);
    expect(flagWith(man, "ventslot_detected")).toContain("crib");

    const recJob = await classify("top", {
      ventslot: { fly: true, dia_mm: 6, required_open_area_mm2: 1800 },
    });
    const srec = ventLayers(recJob.man)[0]!.est.ventslot;
    expect(srec.airflow.required_open_area_mm2).toBeCloseTo(1800, 3);
    expect(srec.airflow.ratio).toBeCloseTo(OPEN / 1800, 3);
    expect(srec.airflow.surplus_mm2).toBeCloseTo(OPEN - 1800, 1);
    expect(flagWith(recJob.man, "ventslot_detected")!.toLowerCase())
      .toContain("airflow");

    const cases: [Obj, Obj | undefined, RegExp][] = [
      [{ ventslot: { fly: true, dia_mm: 6, required_open_area_mm2: 3000 } },
        undefined, /airflow|open area|required/],
      [{ ventslot: { fly: true, dia_mm: 10 } }, undefined, /tool|dia|width|match/],
      [{ ventslot: { fly: true, dia_mm: 1 } }, undefined, /tool|dia|width|match/],
      [{ ventslot: { fly: true } },
        validateToolCrib({
          version: 1,
          tools: [
            { id: "EM12.00", kind: "endmill", dia_mm: 12, native_label: "12mm" },
            { id: "BN6.00", kind: "ball-nose", dia_mm: 6, native_label: "6mm" },
          ],
        }) as Obj, /tool|crib|endmill/],
    ];
    for (const [cfg, crib2, re] of cases) {
      const r = await classify("top", cfg, crib2);
      expect(ventLayers(r.man)).toEqual([]);
      const flag = flagWith(r.man, "ventslot_not_flown")!;
      expect(flag).toBeDefined();
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|hand/);
      expect(r.man.layers.some((l) => l.layer === "THROUGH_CUT")).toBe(true);
    }
  }, 180_000);

  test("bottom: SIDE_B measured, recess pocket stands", async () => {
    const { man } = await classify("bottom", FLY);
    const dd = ventLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("VENTSLOT_SIDE_B");
    expect(dd[0]!.est.ventslot.edge).toBe("bottom");
    expect(dd[0]!.est.ventslot.depth_mm).toBeCloseTo(18, 3);
    expect(dd[0]!.est.ventslot.open_area_mm2).toBeCloseTo(OPEN, 1);
    const flag = flagWith(man, "ventslot_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
  }, 120_000);

  test("hostile classify: neighbour/edge/merged/partial/mismatch/pitch/alignment named, census stands", async () => {
    const cases: [string, RegExp][] = [
      ["neighbourHole", /neighbour|hole|land|clearance/],
      ["edgeClose", /edge|profile|land|clearance/],
      ["merged", /merged|land|pitch/],
      ["extraSlot", /partial|pitch|ambiguous/],
      ["mismatchWidth", /mismatch|width|ambiguous/],
      ["mismatchLength", /mismatch|length|ambiguous/],
      ["pitchIrregular", /pitch|ambiguous/],
      ["alignment", /align|straight|ambiguous/],
      ["partialBlind", /partial|through|blind|ambiguous/],
      ["blindArray", /partial|through|blind|ambiguous/],
      ["blindBottomArray", /partial|through|blind|ambiguous/],
    ];
    for (const [name, re] of cases) {
      const { man } = await classify(name, FLY);
      expect(ventLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("ventslot_not_flown") || f.includes("ventslot_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name}: no ventslot flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|move|hand/);
      expect(man.layers.some((l) => l.operation === "profile")).toBe(true);
    }
  }, 300_000);

  test("controls unchanged opt-in, no ventslot flag/layer, never double-flown", async () => {
    for (const name of [
      "singleSlot", "twoSlots", "rectSlots", "plainPocket",
      "dadoGroove", "shelfpinRow",
    ]) {
      const { man } = await classify(name, FLY);
      expect(ventLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("ventslot"))).toBe(false);
    }
    // Shelfpin opt-in too: shelfpin owns its row,
    // ventslot never double-flies it.
    const both = await classify("shelfpinRow", {
      ...FLY, shelfpin: { fly: true, dia_mm: 5 },
    });
    expect(both.man.layers.filter((l) => l.operation === "shelfpin").length)
      .toBe(1);
    expect(ventLayers(both.man)).toEqual([]);
    // Dado opt-in too on the array: ventslot owns it.
    const dado = await classify("top", {
      ...FLY, dado: { fly: true, dia_mm: 6 },
    });
    expect(ventLayers(dado.man).length).toBe(1);
    expect(dado.man.layers.filter((l) => l.operation === "dado"))
      .toEqual([]);
  }, 300_000);
});

describe("vent slot e2e", () => {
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

  test("top: ventslot contour < profile, gcode+sim clean lands preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planDd = chosen(job).layers.find((l: Obj) => l.operation === "ventslot");
    expect(planDd).toBeDefined();
    expect(planDd.kind).toBe("endmill");
    expect(planDd.note.toLowerCase()).toContain("vent");
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.operation === "ventslot");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(profIdx).toBeGreaterThan(ddIdx);
    expect(ops.some((o) => o.layer === "THROUGH_CUT")).toBe(false);
    const feeds = (ops[ddIdx]!.moves as Obj[]).filter((m) => m.t === "feed");
    // Through depth: feed reaches part bottom Z0 in
    // the slot centreline band of every slot.
    for (const y of [30, 50, 70, 90, 110]) {
      expect(feeds.some((m) =>
        Math.abs(m.y - y) < 1.01 && Math.abs(m.z) < 0.01)).toBe(true);
    }
    expect(ops[ddIdx]!.notes.join(" ").toLowerCase()).toContain("open area");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `ventslot top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
    expect(offJob.layers.some((l: Obj) => l.operation === "ventslot")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("ventslot"))).toBe(false);
  }, 300_000);

  test("bottom sheet: side-B ventslot < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "280x190x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planDd = chosen(job).layers.find((l: Obj) => l.operation === "ventslot");
    expect(planDd).toBeDefined();
    expect(planDd.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.operation === "ventslot");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planDd.layer.split("__")[0]),
    );
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(ops[ddIdx]!.side).toBe("B");
    expect(profIdx).toBeGreaterThan(ddIdx);
    expect(job.flags.some((f: string) => f.includes("ventslot_not_flown"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `ventslot bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom ventslot stripped + named, no ventslot cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("ventslot_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some((l: Obj) => l.operation === "ventslot")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "ventslot")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);

  test("hostile record + ventslot-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const cutMoves = JSON.parse(pristine) as Obj;
    for (const o of cutMoves.toolpaths.operations) {
      if (o.operation !== "ventslot") continue;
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
      { slot_width_mm: 10 },
      { slot_length_mm: 40 },
      { depth_mm: 10 },
      { tool_dia_mm: 10 },
      { pitch_mm: 16 },
      { land_mm: 4 },
      { open_area_mm2: 999 },
      { centres_mm: [[90, 30], [90, 50], [90, 70], [90, 90], [90, 114]] },
      {
        airflow: {
          required_open_area_mm2: 1800, ratio: 0.5, surplus_mm2: 371.33,
        },
      },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find((l: Obj) => l.operation === "ventslot").est.ventslot,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/ventslot/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("ventslot");
    }
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in vent slot array: generator refuses by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const dd = job.layers.find((l: Obj) => l.operation === "ventslot");
    expect(dd).toBeDefined();
    const [cx, cy] = dd.centres[2];
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP", x_mm: cx, y_mm: cy,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/ventslot.*clamp|clamp.*ventslot/i);
  }, 300_000);
});
