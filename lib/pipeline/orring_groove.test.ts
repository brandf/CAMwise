// v428orringgroove — O-ring groove flown/measured
// (Round 51 refill).
//
// Verify-first on base v4 4e451cea (probe, TMPDIR=
// tmp-scratch, node_modules copied sibling, never bun
// install; manifold plate 160x120x18, bore D20 through
// centre (80,60), annular groove inner R20 outer R26
// width 6 depth 4 top / bottom):
// - top: DRILL_D20.00_THRU + POCKET_D4.00 +
//   PROFILE_THRU generic, POCKET ISLAND flag; groove
//   radii/width/depth/floor, bore land and seal
//   seat/squeeze unnamed.
// - bottom: DRILL + PROFILE_THRU + POCKET NOT FROM
//   TOP second-side flag; no side-B groove named,
//   seat unmeasured. (A D30 bore reads THROUGH_CUT
//   top-swallowed by the pocket island; its tabbed
//   slug extra is base generic behaviour, probed.)
// - orringgroove config key: unknown-key refusal.
// A closed circular annular groove (concentric inner/
// outer full-height walls, flat annular floor, island
// face at the opening plane, narrow width vs depth)
// is O-ring seal territory, distinct from a generic
// annular pocket and from a counterbore (inner wall
// continues below the floor to the bore), a plain
// bore/pocket and fluting (concave channel). Not
// already flown+seat measured, so no pivot.
//
// Slice shape (M2): opt-in ONLY (config
// orringgroove.fly=true, default off byte-identical).
// Classifier measures centre/inner+outer radii/width/
// depth/floor area/edge+bore lands from the solid;
// seal squeeze/clearance/stretch measured against
// recorded ring dims, else named unmeasured. Groove
// flown before profile only with a recorded config/
// crib endmill no wider than the groove width (tool
// data never invented, ball-nose/wider refused),
// pocket/second-side artifacts consumed, bore stands.
// Bottom groove side-B only in a ready flip mirrored;
// no-flip strip+name, never side A. Ambiguous/
// partial/no-tool/mismatch/neighbour/clamp/hostile
// refused by name binding+remedy, census stands;
// plain pocket/bore/counterbore/fluting/dado controls
// unchanged, never double-flown. Sim declares exactly
// the validated annulus volume; hostile record fails
// by name generator+sim; undeclared overcut
// gouge/oopsie.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/orring_groove.test.ts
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
  root = mkdtempSync(join(SCRATCH, "orringgroove-"));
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
  const annulus = (
    cx: number, cy: number, z: number,
    rIn: number, rOut: number, h: number,
  ) => solid(raw.cut(
    cylZ(cx, cy, z, rOut, h), cylZ(cx, cy, z - 1, rIn, h + 2)));
  interface GrooveSpec {
    cx?: number; cy?: number; rIn?: number; rOut?: number;
    depth?: number; bottom?: boolean; boreR?: number | null;
  }
  const grooved = (s: GrooveSpec = {}, extra: ShapeHandle[] = []) => {
    const cx = s.cx ?? 80, cy = s.cy ?? 60;
    const depth = s.depth ?? 4;
    let p = plate();
    const boreR = s.boreR === undefined ? 10 : s.boreR;
    if (boreR) p = cut(p, cylZ(cx, cy, -1, boreR, 20));
    p = cut(p, annulus(
      cx, cy, s.bottom ? -1 : 18 - depth,
      s.rIn ?? 20, s.rOut ?? 26, depth + 1));
    for (const c of extra) p = cut(p, c);
    return p;
  };
  const cylX = (r: number, len: number, x0: number, y: number, z: number) =>
    raw.translate(
      raw.rotate(raw.makeCylinder(r, len),
        { point: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 1, z: 0 } },
        Math.PI / 2),
      x0, y, z);
  const sphere = (r: number, x: number, y: number, z: number) =>
    raw.translate(raw.makeSphere(r), x, y, z);
  const variants: Record<string, () => ShapeHandle> = {
    top: () => grooved(),
    bottom: () => grooved({ bottom: true }),
    faceGroove: () => grooved({ boreR: null }),
    two: () => {
      let p = plate();
      for (const cx of [45, 115]) {
        p = cut(p, cylZ(cx, 60, -1, 10, 20));
        p = cut(p, annulus(cx, 60, 14, 20, 26, 5));
      }
      return p;
    },
    neighbourHole: () => grooved({}, [cylZ(80, 90, -1, 3, 20)]),
    edgeClose: () => grooved({ cx: 27 }),
    merged: () => {
      let p = plate();
      for (const cx of [53.5, 106.5]) {
        p = cut(p, cylZ(cx, 60, -1, 10, 20));
        p = cut(p, annulus(cx, 60, 14, 20, 26, 5));
      }
      return p;
    },
    floorHole: () => grooved({}, [cylZ(103, 60, -1, 2, 20)]),
    stepped: () => grooved({}, [annulus(80, 60, 12, 21, 25, 3)]),
    eccentric: () => {
      let p = plate();
      p = cut(p, cylZ(80, 60, -1, 15, 20));
      p = cut(p, cylZ(80, 60, 14, 26, 5));
      p = solid(raw.fuse(p, cylZ(83, 60, 14, 20, 4)));
      p = cut(p, cylZ(80, 60, -1, 15, 20));
      return p;
    },
    deepGroove: () => grooved({ depth: 12 }),
    wideGroove: () => grooved({ rIn: 10, boreR: 6 }),
    narrowGroove: () => grooved({ rIn: 24 }),
    shallowGroove: () => grooved({ depth: 1 }),
    boreLandClose: () => grooved({ boreR: 19 }),
    plainPocket: () => cut(plate(), box(50, 40, 12, 110, 80, 19)),
    roundPocket: () => cut(plate(), cylZ(80, 60, 13, 10, 6)),
    boreThru: () => cut(plate(), cylZ(80, 60, -1, 15, 20)),
    counterbore: () => {
      let p = cut(plate(), cylZ(80, 60, -1, 10, 20));
      p = cut(p, cylZ(80, 60, 12, 16, 7));
      return p;
    },
    fluting: () => {
      let p = plate();
      p = cut(p, cylX(6, 110, 25, 60, 18));
      p = cut(p, sphere(6, 25, 60, 18));
      p = cut(p, sphere(6, 135, 60, 18));
      return p;
    },
    dadoGroove: () => cut(plate(), box(70.8, -1, 12, 89.2, 121, 19)),
    plainHole: () => cut(plate(), cylZ(80, 60, -1, 3, 20)),
    plain: () => box(0, 0, 0, 50, 40, 18),
    bottomSheetPart: () => grooved(
      { bottom: true }, [box(120, 8, -1, 150, 30, 4)]),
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
    kernel.translate(load(steps.get("plain")!), 180, 10, 0),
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

const ogLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "orringgroove") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = { orringgroove: { fly: true, dia_mm: 4 } };
const RING = { ring_cross_section_mm: 5, ring_inner_dia_mm: 41 };

describe("o-ring groove detection (v428orringgroove)", () => {
  test("config: orringgroove.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(
      { orringgroove: { fly: true, dia_mm: 4, ...RING } },
      "test",
    ) as Obj;
    expect(ok.orringgroove.fly).toBe(true);
    expect(() =>
      validatePreferences({ orringgroove: { fly: "yes" } }, "test"),
    ).toThrow(/orringgroove/);
    expect(() =>
      validatePreferences({ orringgroove: { fly: true, dia_mm: -4 } }, "test"),
    ).toThrow(/orringgroove/);
    expect(() =>
      validatePreferences(
        { orringgroove: { fly: true, ring_cross_section_mm: 0 } }, "test"),
    ).toThrow(/orringgroove/);
    expect(() =>
      validatePreferences(
        { orringgroove: { fly: true, ball_dia_mm: 4 } }, "test"),
    ).toThrow(/orringgroove/);
  });

  test("default off: base census, groove unnamed generic pocket", async () => {
    const { man } = await classify("top");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "DRILL_D20.00_THRU", "POCKET_D4.00", "PROFILE_THRU",
    ]);
    expect(ogLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("orringgroove"))).toBe(false);
    const bottom = await classify("bottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual([
      "DRILL_D20.00_THRU", "PROFILE_THRU",
    ]);
    expect(bottom.man.flags.some((f) => f.includes("orringgroove")))
      .toBe(false);
  }, 120_000);

  test("opt-in top: ORRINGGROOVE measured radii/width/depth/lands, pocket consumed bore stands, seat unmeasured named", async () => {
    const { man, dxfs } = await classify("top", FLY);
    const dd = ogLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("ORRINGGROOVE");
    expect(dd[0]!.centres).toEqual([[80, 60]]);
    const rec = dd[0]!.est.orringgroove;
    expect(rec.centre_mm).toEqual([80, 60]);
    expect(rec.inner_radius_mm).toBeCloseTo(20, 3);
    expect(rec.outer_radius_mm).toBeCloseTo(26, 3);
    expect(rec.mean_radius_mm).toBeCloseTo(23, 3);
    expect(rec.groove_width_mm).toBeCloseTo(6, 3);
    expect(rec.depth_mm).toBeCloseTo(4, 3);
    expect(rec.floor_area_mm2).toBeCloseTo(Math.PI * (26 ** 2 - 20 ** 2), 1);
    expect(rec.edge_land_mm).toBeCloseTo(34, 3);
    expect(rec.bore_dia_mm).toBeCloseTo(20, 3);
    expect(rec.bore_land_mm).toBeCloseTo(10, 3);
    expect(rec.tool_dia_mm).toBeCloseTo(4, 3);
    expect(rec.seat).toBeUndefined();
    expect(dxfs.has(dd[0]!.layer)).toBe(true);
    expect(man.layers.some((l) => l.layer === "POCKET_D4.00")).toBe(false);
    expect(man.layers.some((l) => l.layer === "DRILL_D20.00_THRU")).toBe(true);
    const flag = flagWith(man, "orringgroove_detected")!;
    expect(flag).toContain("6.00");
    expect(flag).toContain("4.00");
    expect(flag.toLowerCase()).toContain("seat unmeasured");
    expect(flagWith(man, "orringgroove_not_flown")).toBeUndefined();
  }, 60_000);

  test("two grooves + face groove (no bore): each named flown", async () => {
    const two = await classify("two", FLY);
    expect(ogLayers(two.man).length).toBe(2);
    expect(
      two.man.flags.filter((f) => f.includes("orringgroove_detected")).length,
    ).toBe(2);
    const face = await classify("faceGroove", FLY);
    expect(ogLayers(face.man).length).toBe(1);
    expect(ogLayers(face.man)[0]!.est.orringgroove.bore_dia_mm)
      .toBeUndefined();
  }, 120_000);

  test("crib largest fitting tool flies; recorded ring seat measured; squeeze/interference/stretch/no-tool/mismatch refused", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM3.00", kind: "endmill", dia_mm: 3, native_label: "3mm" },
        { id: "EM6.00", kind: "endmill", dia_mm: 6, native_label: "6mm" },
        { id: "EM12.00", kind: "endmill", dia_mm: 12, native_label: "12mm" },
      ],
    });
    const { man } = await classify(
      "top", { orringgroove: { fly: true } }, crib as Obj);
    expect(ogLayers(man).length).toBe(1);
    expect(ogLayers(man)[0]!.est.orringgroove.tool_dia_mm).toBeCloseTo(6, 3);
    expect(flagWith(man, "orringgroove_detected")).toContain("crib");

    const recJob = await classify("top", {
      orringgroove: { fly: true, dia_mm: 4, ...RING },
    });
    const srec = ogLayers(recJob.man)[0]!.est.orringgroove;
    expect(srec.seat.ring_cross_section_mm).toBeCloseTo(5, 3);
    expect(srec.seat.squeeze_pct).toBeCloseTo(20, 3);
    expect(srec.seat.width_clearance_mm).toBeCloseTo(1, 3);
    expect(srec.seat.stretch_pct).toBeCloseTo(0, 3);
    expect(flagWith(recJob.man, "orringgroove_detected")!.toLowerCase())
      .toContain("squeeze");

    const cases: [Obj, Obj | undefined, RegExp][] = [
      // No squeeze: cross-section below groove depth.
      [{ orringgroove: { fly: true, dia_mm: 4, ring_cross_section_mm: 3.5, ring_inner_dia_mm: 42.5 } },
        undefined, /squeeze|seat|ring/],
      // Width interference: cross-section wider than groove.
      [{ orringgroove: { fly: true, dia_mm: 4, ring_cross_section_mm: 6.5, ring_inner_dia_mm: 39.5 } },
        undefined, /width|interference|seat|ring|squeeze/],
      // Over-stretch: ring mean dia far below groove mean dia.
      [{ orringgroove: { fly: true, dia_mm: 4, ring_cross_section_mm: 5, ring_inner_dia_mm: 30 } },
        undefined, /stretch|seat|ring/],
      // Partial recorded ring dims.
      [{ orringgroove: { fly: true, dia_mm: 4, ring_cross_section_mm: 5 } },
        undefined, /ring|seat|record/],
      [{ orringgroove: { fly: true, dia_mm: 8 } }, undefined, /tool|dia|width|match/],
      [{ orringgroove: { fly: true, dia_mm: 1 } }, undefined, /tool|dia|width|match/],
      [{ orringgroove: { fly: true } },
        validateToolCrib({
          version: 1,
          tools: [
            { id: "EM12.00", kind: "endmill", dia_mm: 12, native_label: "12mm" },
            { id: "BN4.00", kind: "ball-nose", dia_mm: 4, native_label: "4mm" },
          ],
        }) as Obj, /tool|crib|endmill/],
    ];
    for (const [cfg, crib2, re] of cases) {
      const r = await classify("top", cfg, crib2);
      expect(ogLayers(r.man)).toEqual([]);
      const flag = flagWith(r.man, "orringgroove_not_flown")!;
      expect(flag).toBeDefined();
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|hand/);
      expect(r.man.layers.some((l) => l.layer === "POCKET_D4.00")).toBe(true);
    }
  }, 180_000);

  test("bottom: SIDE_B measured, second-side pocket consumed", async () => {
    const { man } = await classify("bottom", FLY);
    const dd = ogLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("ORRINGGROOVE_SIDE_B");
    expect(dd[0]!.est.orringgroove.edge).toBe("bottom");
    expect(dd[0]!.est.orringgroove.depth_mm).toBeCloseTo(4, 3);
    expect(dd[0]!.est.orringgroove.groove_width_mm).toBeCloseTo(6, 3);
    const flag = flagWith(man, "orringgroove_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
    expect(man.flags.some((f) => f.includes("POCKET NOT FROM TOP")))
      .toBe(false);
  }, 120_000);

  test("hostile classify: neighbour/edge/merged/partial/eccentric/deep/wide/narrow/shallow/bore-land named, census stands", async () => {
    const cases: [string, RegExp][] = [
      ["neighbourHole", /neighbour|hole|land|clearance/],
      ["edgeClose", /edge|profile|land|clearance/],
      ["merged", /merged|land|groove/],
      ["floorHole", /partial|floor|hole|ambiguous/],
      ["stepped", /partial|step|floor|wall|ambiguous/],
      ["eccentric", /eccentric|concentric|ambiguous|width/],
      ["deepGroove", /depth|deep|groove|ambiguous/],
      ["wideGroove", /width|wide|groove|ambiguous/],
      ["narrowGroove", /tool|width|groove|match/],
      ["shallowGroove", /depth|shallow|groove|ambiguous/],
      ["boreLandClose", /bore|land|clearance/],
    ];
    for (const [name, re] of cases) {
      const { man } = await classify(name, FLY);
      expect(ogLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("orringgroove_not_flown") ||
        f.includes("orringgroove_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name}: no orringgroove flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|move|hand/);
      expect(man.layers.some((l) => l.operation === "profile")).toBe(true);
    }
  }, 300_000);

  test("controls unchanged opt-in, no orringgroove flag/layer, never double-flown", async () => {
    for (const name of [
      "plainPocket", "roundPocket", "boreThru", "counterbore",
      "fluting", "dadoGroove", "plainHole",
    ]) {
      const { man } = await classify(name, FLY);
      expect(ogLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("orringgroove"))).toBe(false);
    }
    // Dado opt-in too on the groove: orringgroove owns it.
    const dado = await classify("top", {
      ...FLY, dado: { fly: true, dia_mm: 4 },
    });
    expect(ogLayers(dado.man).length).toBe(1);
    expect(dado.man.layers.filter((l) => l.operation === "dado"))
      .toEqual([]);
  }, 300_000);
});

describe("o-ring groove e2e", () => {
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

  test("top: groove rings < profile, gcode+sim clean seat preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planDd = chosen(job).layers.find(
      (l: Obj) => l.operation === "orringgroove");
    expect(planDd).toBeDefined();
    expect(planDd.kind).toBe("endmill");
    expect(planDd.note.toLowerCase()).toContain("o-ring");
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.operation === "orringgroove");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(profIdx).toBeGreaterThan(ddIdx);
    expect(ops.some((o) => o.layer === "POCKET_D4.00")).toBe(false);
    const feeds = (ops[ddIdx]!.moves as Obj[]).filter((m) => m.t === "feed");
    // Groove floor Z14 reached on the mean-radius ring.
    expect(feeds.some((m) =>
      Math.abs(Math.hypot(m.x - 80, m.y - 60) - 23) < 1.01 &&
      Math.abs(m.z - 14) < 0.01)).toBe(true);
    expect(ops[ddIdx]!.notes.join(" ").toLowerCase()).toContain("seat");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `orringgroove top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
    expect(offJob.layers.some((l: Obj) => l.operation === "orringgroove"))
      .toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("orringgroove")))
      .toBe(false);
  }, 300_000);

  test("bottom sheet: side-B groove < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "260x170x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planDd = chosen(job).layers.find(
      (l: Obj) => l.operation === "orringgroove");
    expect(planDd).toBeDefined();
    expect(planDd.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.operation === "orringgroove");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planDd.layer.split("__")[0]),
    );
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(ops[ddIdx]!.side).toBe("B");
    expect(profIdx).toBeGreaterThan(ddIdx);
    expect(job.flags.some((f: string) => f.includes("orringgroove_not_flown")))
      .toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `orringgroove bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom groove stripped + named, no groove cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("orringgroove_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some((l: Obj) => l.operation === "orringgroove"))
      .toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "orringgroove")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);

  test("hostile record + groove-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const cutMoves = JSON.parse(pristine) as Obj;
    for (const o of cutMoves.toolpaths.operations) {
      if (o.operation !== "orringgroove") continue;
      for (const m of o.moves) if (m.t === "feed" && m.z < 17) m.x += 3;
    }
    writeFileSync(jobPath, JSON.stringify(cutMoves));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie"),
    ).toBe(true);

    for (const patch of [
      { inner_radius_mm: 17 },
      { outer_radius_mm: 29 },
      { groove_width_mm: 9 },
      { depth_mm: 7 },
      { tool_dia_mm: 8 },
      { edge_land_mm: 1 },
      { bore_land_mm: 1 },
      { centre_mm: [84, 60] },
      {
        seat: {
          ring_cross_section_mm: 5, ring_inner_dia_mm: 41,
          squeeze_pct: 2, width_clearance_mm: 1, stretch_pct: 0,
        },
      },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find((l: Obj) => l.operation === "orringgroove")
          .est.orringgroove,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/orringgroove/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("orringgroove");
    }
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in groove: generator refuses by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const dd = job.layers.find((l: Obj) => l.operation === "orringgroove");
    expect(dd).toBeDefined();
    const [ccx, ccy] = dd.centres[0];
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP", x_mm: ccx + 23, y_mm: ccy,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/orringgroove.*clamp|clamp.*orringgroove/i);
  }, 300_000);
});
