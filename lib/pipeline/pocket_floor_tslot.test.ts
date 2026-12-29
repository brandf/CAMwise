// v428pocketfloortslot — pocket-floor T-slot groove
// flown opt-in (Round 30 refill).
//
// Verify-first on base v4 79956dad (probe, TMPDIR=
// tmp-scratch, node_modules copied sibling, never bun
// install; plate 140x90x16, circular host pocket
// D68 depth 3 centre (60,45) (single-cutter floor,
// no seam fragments), entry widening 18x18 r4 at
// (40,45), slot width 8 to end (80,45),
// lip 3 below/above the pocket floor, undercut width
// 16 height 5, floor 8 from the pocket floor):
// - top pocket floor (floor Z13, lip Z10..13,
//   undercut Z5..10): census POCKET_D3.00 host +
//   POCKET_D11.00_START3.00 (floor-union outline,
//   clearing it destroys both retaining lips) +
//   PROFILE; UNDERCUT CEILING + PARTIAL CYLINDER +
//   POCKET INNER WIRE Z13 flags. Opt-in tslot.fly
//   changes NOTHING — not even named (detection
//   requires the opening on the top/bottom face; the
//   pocket-floor residual named in v428tslotgroove).
// - bottom pocket floor (floor Z3, lip Z3..6,
//   undercut Z6..11): census POCKET_D10.00 from the
//   top (lip band read as a pocket) + PROFILE, bottom
//   features host pocket depth 3 (one inner wire) +
//   depth-11 opening fragments, ceiling flags;
//   opt-in likewise unnamed, lips destroyed from the
//   top setup.
// - merged wide slot (width 18 over undercut 16, no
//   lips), no-entry flat start, and wall-close host
//   in a pocket floor: census pockets, unnamed.
//
// Slice shape (M2): existing tslot opt-in only
// (default off byte-identical), recorded config/crib
// T-slot bit only (tool data never invented).
// Classifier measures host pocket floor plane/depth,
// entry widening centre/width/length/corner, groove
// centreline/endpoints/direction, slot width, lip
// below the pocket floor, undercut width/height,
// floor depth from the pocket floor, and pocket wall
// clearance from the solid, emits
// TSLOT_POCKET_D<underW>_L<len> (top pocket floor) /
// TSLOT_SIDE_B_POCKET_... (bottom pocket floor, ready
// flip only, side-B host pocket < opening pocket <
// tslot < side-B profile; no-flip strip+name, never
// side A). Host pocket stands, entry/slot opening
// cleared on the opening outline from the pocket
// floor to the groove floor (artifacts consumed, lips
// preserved), then entry plunge + groove traverse +
// return before profile, each groove named. No tool /
// cutter/neck/height mismatch / no entry widening /
// small entry / thin or thick lip / narrow slot /
// wide undercut / merged opening / pocket-wall,
// neighbour, clamp, tab or registration collision /
// hostile record: named tslot_not_flown /
// tslot_ambiguous with binding reason + remedy, census
// stands; top/bottom tslot, keyhole (incl pocket-
// floor) and plain pocket/slot ownership unchanged,
// never double-flown. Sim declares exactly the
// validated undercut volume from the measured record
// with the pocket offset; hostile record fails by
// name; undeclared overcut still gouge/oopsie.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/pocket_floor_tslot.test.ts
import {
  describe, test, expect, beforeAll, afterAll, afterEach,
} from "bun:test";
// fullpass_h3_env_gc (v428heavysuitemem): e2e legs run
// back to back in one bun process and peak RSS grows leg
// over leg (fingerjoint/tonguegroove OOM-killed solo at
// 5395/5198 MB in their bottom-sheet e2e, Dec 28 I2
// census); force a full GC between tests so each leg
// starts from a collected heap. Assertions unchanged.
afterEach(() => { Bun.gc(true); });
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep, type PartManifest } from "./classify.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import { resolveConfig } from "../model/config-validate.ts";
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

interface Spec {
  edge?: "top" | "bottom";
  slotR?: number;
  underR?: number;
  lip?: number;
  padW?: number;
  padL?: number;
  noEntry?: boolean;
  hostR?: number;
}

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "pocketfloortslot-"));
  home = join(root, "home");
  mkdirSync(home, { recursive: true });
  for (const f of ["machine.json", "clamps.json"]) {
    copyFileSync(join(FIXTURE, f), join(home, f));
  }
  kernel = await createKernel();
  const raw = kernel.raw;
  const plate = () =>
    raw.makeBoxFromCorners({ x: 0, y: 0, z: 0 }, { x: 140, y: 90, z: 16 });
  const box = (
    x0: number, y0: number, z0: number,
    x1: number, y1: number, z1: number,
  ) => raw.makeBoxFromCorners({ x: x0, y: y0, z: z0 }, { x: x1, y: y1, z: z1 });
  const cyl = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const cutAll = (cutters: ShapeHandle[]) => {
    let p = plate();
    for (const c of cutters) p = raw.getSubShapes(raw.cut(p, c), "solid")[0]!;
    return p;
  };
  const roundedRect = (
    x0: number, y0: number, x1: number, y1: number, r: number,
    z0: number, z1: number,
  ): ShapeHandle[] => [
    box(x0 + r, y0, z0, x1 - r, y1, z1),
    box(x0, y0 + r, z0, x1, y1 - r, z1),
    cyl(x0 + r, y0 + r, z0, r, z1 - z0),
    cyl(x1 - r, y0 + r, z0, r, z1 - z0),
    cyl(x0 + r, y1 - r, z0, r, z1 - z0),
    cyl(x1 - r, y1 - r, z0, r, z1 - z0),
  ];
  // Host pocket depth 3 (top floor Z13 / bottom floor
  // Z3), entry widening at (40,45), groove end (80,45),
  // lip below/above the pocket floor, undercut height
  // 5, floor 8 from the pocket floor. Pocket wall
  // clearance: entry pad corner to the host wall
  // 34 - hypot(29,9) = 3.64 mm.
  const cutters = (s: Spec = {}): ShapeHandle[] => {
    const slotR = s.slotR ?? 4;
    const underR = s.underR ?? 8;
    const lip = s.lip ?? 3;
    const padW = s.padW ?? 18;
    const padL = s.padL ?? 18;
    const hostR = s.hostR ?? 34;
    const pad = (z0: number, z1: number): ShapeHandle[] =>
      s.noEntry ? [] : roundedRect(
        40 - padL / 2, 45 - padW / 2, 40 + padL / 2, 45 + padW / 2,
        4, z0, z1,
      );
    if ((s.edge ?? "top") === "top") {
      const openZ = 13, lipZ = openZ - lip, floorZ = lipZ - 5;
      return [
        cyl(60, 45, openZ, hostR, 4),
        ...pad(floorZ, openZ),
        box(40, 45 - slotR, lipZ, 80, 45 + slotR, openZ),
        cyl(80, 45, lipZ, slotR, lip),
        box(40, 45 - underR, floorZ, 80, 45 + underR, lipZ),
        cyl(80, 45, floorZ, underR, 5),
      ];
    }
    const openZ = 3, lipZ = openZ + lip, floorZ = lipZ + 5;
    return [
      cyl(60, 45, -1, hostR, 4),
      ...pad(openZ, floorZ),
      box(40, 45 - slotR, openZ, 80, 45 + slotR, lipZ),
      cyl(80, 45, openZ, slotR, lip),
      box(40, 45 - underR, lipZ, 80, 45 + underR, floorZ),
      cyl(80, 45, lipZ, underR, 5),
    ];
  };
  const variants: Record<string, () => ShapeHandle> = {
    top: () => cutAll(cutters()),
    bottom: () => cutAll(cutters({ edge: "bottom" })),
    noEntry: () => cutAll(cutters({ noEntry: true })),
    smallPad: () => cutAll(cutters({ padW: 16.2, padL: 16.2 })),
    thinLip: () => cutAll(cutters({ lip: 1 })),
    thickLip: () => cutAll(cutters({ lip: 6 })),
    narrowSlot: () => cutAll(cutters({ slotR: 3.2 })),
    wideUnder: () => cutAll(cutters({ underR: 9, padW: 20, padL: 20 })),
    merged: () => cutAll(cutters({ slotR: 9 })),
    wallClose: () => cutAll(cutters({ hostR: 31.5 })),
    neighbourHole: () => cutAll([...cutters(), cyl(65, 56, -1, 3, 18)]),
    // Pocket-floor keyhole control: entry D12, slot 6,
    // undercut 10x3, lip 3 below the pocket floor.
    pocketKeyhole: () => cutAll([
      cyl(60, 45, 13, 34, 4),
      cyl(40, 45, 7, 6, 6),
      box(40, 42, 10, 65, 48, 13), cyl(65, 45, 10, 3, 3),
      box(40, 40, 7, 65, 50, 10), cyl(65, 45, 7, 5, 3),
    ]),
    plainPocketSlot: () => cutAll([
      cyl(60, 45, 13, 34, 4),
      box(40, 41, 9, 80, 49, 13), cyl(80, 45, 9, 4, 4),
      cyl(40, 45, 9, 4, 4),
    ]),
    plain: () =>
      raw.makeBoxFromCorners({ x: 0, y: 0, z: 0 }, { x: 50, y: 40, z: 16 }),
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
  const main = load(steps.get("bottom")!);
  const plain = load(steps.get("plain")!);
  const sheet = join(root, "sheetBottom.step");
  writeFileSync(sheet, kernel.exportStep(kernel.raw.makeCompound([
    main, kernel.translate(plain, 150, 10, 0),
  ])));
  steps.set("sheetBottom", sheet);
}, 180_000);

afterAll(() => {
  teardown.dispose(kernel);
  if (root) rmSync(root, { recursive: true, force: true });
});

let clsSeq = 0;
async function classify(
  name: string,
  configFile?: Obj,
): Promise<{ man: PartManifest; dxfs: Map<string, unknown[]> }> {
  const dir = join(root, `cls-${name}-${clsSeq++}`);
  mkdirSync(dir, { recursive: true });
  const res = await teardown.track(
    classifyStep(
      kernel,
      steps.get(name)!,
      resolveConfig({ configFile: configFile as never }),
      jobDirFromPath(dir),
      { mode: "check" },
    ),
  );
  return { man: res.parts[0]!, dxfs: res.dxfs[0]! as Map<string, unknown[]> };
}

const tsLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "tslot") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = {
  tslot: {
    fly: true, cutter_dia_mm: 16, neck_dia_mm: 7, cutter_height_mm: 5,
  },
};

describe("pocket-floor tslot detection (v428pocketfloortslot)", () => {
  test("default off: census byte-identical, lip-destroying pockets stand unnamed", async () => {
    const { man } = await classify("top");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D3.00", "POCKET_D11.00_START3.00", "PROFILE_THRU",
    ]);
    expect(tsLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("tslot"))).toBe(false);
    expect(flagWith(man, "UNDERCUT CEILING")).toBeDefined();
    const bottom = await classify("bottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D10.00", "PROFILE_THRU",
    ]);
    expect(bottom.man.flags.some((f) => f.includes("tslot"))).toBe(false);
  }, 120_000);

  test("opt-in top pocket floor: TSLOT_POCKET measured, host + opening pocket stand, artifacts consumed", async () => {
    const { man, dxfs } = await classify("top", FLY);
    const ts = tsLayers(man);
    expect(ts.length).toBe(1);
    expect(ts[0]!.layer).toContain("TSLOT_POCKET");
    expect(ts[0]!.centres).toEqual([[40, 45]]);
    expect(ts[0]!.start_depth).toBeCloseTo(3, 3);
    expect(ts[0]!.cut_depth).toBeCloseTo(8, 3);
    const rec = ts[0]!.est.tslot;
    expect(rec.edge).toBe("pocket_floor");
    expect(rec.opening_z_mm).toBeCloseTo(13, 3);
    expect(rec.pocket_depth_mm).toBeCloseTo(3, 3);
    expect(rec.pocket_wall_clearance_mm).toBeCloseTo(3.6, 1);
    expect(rec.entry_width_mm).toBeCloseTo(18, 3);
    expect(rec.entry_length_mm).toBeCloseTo(18, 3);
    expect(rec.slot_width_mm).toBeCloseTo(8, 3);
    expect(rec.groove_length_mm).toBeCloseTo(40, 3);
    expect(rec.groove_end_mm).toEqual([80, 45]);
    expect(rec.lip_thickness_mm).toBeCloseTo(3, 3);
    expect(rec.undercut_width_mm).toBeCloseTo(16, 3);
    expect(rec.undercut_height_mm).toBeCloseTo(5, 3);
    expect(rec.floor_depth_mm).toBeCloseTo(8, 3);
    expect(dxfs.has(ts[0]!.layer)).toBe(true);
    const host = man.layers.find((l) => l.layer === "POCKET_D3.00") as Obj;
    const opening = man.layers.find(
      (l) => l.layer === "POCKET_D11.00_START3.00") as Obj;
    expect(host).toBeDefined();
    expect(opening).toBeDefined();
    expect(opening.start_depth).toBeCloseTo(3, 3);
    expect(opening.cut_depth).toBeCloseTo(8, 3);
    expect(opening.depends_on).toBe("POCKET_D3.00");
    expect(ts[0]!.depends_on).toBe(opening.layer);
    const flag = flagWith(man, "tslot_detected")!;
    expect(flag.toLowerCase()).toContain("pocket floor");
    expect(flag.toLowerCase()).toContain("lip");
    expect(flagWith(man, "UNDERCUT CEILING")).toBeUndefined();
    expect(flagWith(man, "PARTIAL CYLINDER")).toBeUndefined();
    expect(flagWith(man, "POCKET INNER WIRE")).toBeUndefined();
    expect(flagWith(man, "tslot_not_flown")).toBeUndefined();
    expect(flagWith(man, "tslot_ambiguous")).toBeUndefined();
  }, 60_000);

  test("opt-in bottom pocket floor: SIDE_B_POCKET measured, host + opening bottom pockets, top artifact consumed", async () => {
    const { man } = await classify("bottom", FLY);
    const ts = tsLayers(man);
    expect(ts.length).toBe(1);
    expect(ts[0]!.layer).toContain("TSLOT_SIDE_B_POCKET");
    expect(ts[0]!.start_depth).toBeCloseTo(3, 3);
    expect(ts[0]!.cut_depth).toBeCloseTo(8, 3);
    const rec = ts[0]!.est.tslot;
    expect(rec.edge).toBe("bottom_pocket_floor");
    expect(rec.opening_z_mm).toBeCloseTo(3, 3);
    expect(rec.pocket_depth_mm).toBeCloseTo(3, 3);
    expect(rec.pocket_wall_clearance_mm).toBeCloseTo(3.6, 1);
    expect(rec.floor_depth_mm).toBeCloseTo(8, 3);
    const bf = (man.bottom_features ?? []) as Obj[];
    const depths = bf.filter((f) => f.type === "pocket")
      .map((f) => f.depth_mm).sort((a, b) => a - b);
    expect(depths).toEqual([3, 11]);
    const opening = bf.find((f) => f.depth_mm === 11)!;
    expect(opening.min_width_mm).toBeCloseTo(8, 3);
    expect(opening.floor_z_mm).toBeCloseTo(11, 3);
    const flag = flagWith(man, "tslot_detected")!;
    expect(flag.toLowerCase()).toContain("bottom pocket floor");
    expect(flag.toLowerCase()).toContain("side-b");
    expect(flagWith(man, "UNDERCUT CEILING")).toBeUndefined();
    expect(flagWith(man, "PARTIAL CYLINDER")).toBeUndefined();
    expect(flagWith(man, "tslot_ambiguous")).toBeUndefined();
  }, 60_000);

  test("hostile classify: no tool/mismatch/no entry/small entry/thin+thick lip/narrow/wide/merged/wall/neighbour named, census stands", async () => {
    const cases: [string, Obj, RegExp][] = [
      ["top", { tslot: { fly: true } }, /tool|crib/],
      ["top", {
        tslot: {
          fly: true, cutter_dia_mm: 15, neck_dia_mm: 7,
          cutter_height_mm: 5,
        },
      }, /cutter|undercut|mismatch/],
      ["top", {
        tslot: {
          fly: true, cutter_dia_mm: 16, neck_dia_mm: 8.5,
          cutter_height_mm: 5,
        },
      }, /neck|slot/],
      ["top", {
        tslot: {
          fly: true, cutter_dia_mm: 16, neck_dia_mm: 7,
          cutter_height_mm: 6,
        },
      }, /height|lip|undercut/],
      ["noEntry", FLY, /entry/],
      ["smallPad", FLY, /entry/],
      ["thinLip", FLY, /lip/],
      ["thickLip", {
        tslot: { ...FLY.tslot, neck_length_mm: 3 },
      }, /lip|neck/],
      ["narrowSlot", FLY, /slot|neck/],
      ["wideUnder", FLY, /undercut|cutter/],
      ["merged", FLY, /merged|lip|ambiguous/],
      ["wallClose", FLY, /pocket wall|clearance/],
      ["neighbourHole", FLY, /neighbour|hole|clearance/],
      ["bottom", { tslot: { fly: true } }, /tool|crib/],
    ];
    for (const [name, cfg, re] of cases) {
      const { man } = await classify(name, cfg);
      expect(tsLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("tslot_not_flown") || f.includes("tslot_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name} cfg ${JSON.stringify(cfg)}: no ` +
          `tslot_not_flown/ambiguous flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag!.toLowerCase()).toContain("pocket floor");
      expect(flag!.toLowerCase()).toMatch(re);
      expect(flag!.toLowerCase()).toMatch(
        /remedy|record|enlarge|move|remodel|hand/,
      );
    }
  }, 600_000);

  test("plain pocket-floor slot + pocket-floor keyhole controls unchanged, both opt-ins never double-fly", async () => {
    const plain = await classify("plainPocketSlot", FLY);
    expect(tsLayers(plain.man)).toEqual([]);
    expect(plain.man.flags.some((f) => f.includes("tslot"))).toBe(false);
    const bothKh = await classify("pocketKeyhole", {
      ...FLY,
      keyhole: {
        fly: true, cutter_dia_mm: 10, neck_dia_mm: 5,
        cutter_height_mm: 3,
      },
    });
    expect(tsLayers(bothKh.man)).toEqual([]);
    expect(bothKh.man.flags.some((f) => f.includes("tslot"))).toBe(false);
    expect(
      bothKh.man.layers.filter((l) => l.operation === "keyhole").length,
    ).toBe(1);
    const bothTs = await classify("top", {
      ...FLY,
      keyhole: {
        fly: true, cutter_dia_mm: 16, neck_dia_mm: 7,
        cutter_height_mm: 5,
      },
    });
    expect(tsLayers(bothTs.man).length).toBe(1);
    expect(
      bothTs.man.layers.filter((l) => l.operation === "keyhole"),
    ).toEqual([]);
  }, 300_000);
});

describe("pocket-floor tslot e2e", () => {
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

  test("top: host pocket < opening pocket < tslot plunge/traverse/return < profile, gcode+sim clean lips preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120, rest_machining: true }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planTs = chosen(job).layers.find((l: Obj) => l.operation === "tslot");
    expect(planTs).toBeDefined();
    expect(planTs.kind).toBe("t-slot");
    expect(planTs.note.toLowerCase()).toContain("t-slot");
    expect(planTs.note.toLowerCase()).toContain("pocket floor");
    const ops = job.toolpaths.operations as Obj[];
    const hostIdx = ops.findIndex((o) => o.layer.includes("POCKET_D3"));
    const openIdx = ops.findIndex((o) => o.layer.includes("POCKET_D11"));
    const tsIdx = ops.findIndex((o) => o.operation === "tslot");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(hostIdx).toBeGreaterThanOrEqual(0);
    expect(openIdx).toBeGreaterThan(hostIdx);
    expect(tsIdx).toBeGreaterThan(openIdx);
    expect(profIdx).toBeGreaterThan(tsIdx);
    const feeds = (ops[tsIdx]!.moves as Obj[]).filter((m) => m.t === "feed");
    // Floor Z5 = top 16 - pocket 3 - floor-from-pocket 8.
    expect(feeds.some((m) =>
      Math.abs(m.x - 40) < 0.01 && Math.abs(m.y - 45) < 0.01 &&
      Math.abs(m.z - 5) < 0.01)).toBe(true);
    expect(feeds.some((m) =>
      Math.abs(m.x - 80) < 0.01 && Math.abs(m.y - 45) < 0.01 &&
      Math.abs(m.z - 5) < 0.01)).toBe(true);
    expect(ops[tsIdx]!.notes.join(" ").toLowerCase()).toContain("pocket floor");
    expect(ops[tsIdx]!.notes.join(" ").toLowerCase()).toContain("lip");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `pocket-floor tslot top e2e: sim ok ${sim.ok} gouge ` +
      `${sim.global?.gouge_columns} failed_probes ` +
      `${sim.counts?.failed_probes} extra ` +
      `${sim.validation?.parts?.[0]?.extra_volume_mm3} oopsie ` +
      `${sim.validation?.parts?.[0]?.oopsie_volume_mm3}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);

    const off = await runJob(
      "e2e-off", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120, rest_machining: true } },
    );
    const offJob = readJob(off.out);
    expect(offJob.layers.some((l: Obj) => l.operation === "tslot")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("tslot"))).toBe(false);
  }, 300_000);

  test("bottom sheet: side-B host pocket < opening pocket < tslot < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120, rest_machining: true }, ...FLY },
      "300x180x16",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planTs = chosen(job).layers.find((l: Obj) => l.operation === "tslot");
    expect(planTs).toBeDefined();
    expect(planTs.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const hostIdx = ops.findIndex((o) => o.layer.includes("SIDE_B_POCKET_D3"));
    const openIdx = ops.findIndex((o) => o.layer.includes("SIDE_B_POCKET_D11"));
    const tsIdx = ops.findIndex((o) => o.operation === "tslot");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planTs.layer.split("__")[0]),
    );
    expect(hostIdx).toBeGreaterThanOrEqual(0);
    expect(openIdx).toBeGreaterThan(hostIdx);
    expect(tsIdx).toBeGreaterThan(openIdx);
    expect(ops[tsIdx]!.side).toBe("B");
    expect(profIdx).toBeGreaterThan(tsIdx);
    expect(job.flags.some((f: string) => f.includes("tslot_not_flown"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `pocket-floor tslot bottom e2e: sim ok ${sim.ok} gouge ` +
      `${sim.global?.gouge_columns} failed_probes ` +
      `${sim.counts?.failed_probes} side_b ` +
      `${(sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict} extra ` +
      `${sim.validation?.parts?.map((p: Obj) => p.extra_volume_mm3).join("/")} ` +
      `oopsie ${sim.validation?.parts?.map((p: Obj) => p.oopsie_volume_mm3).join("/")}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect((sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict).toBe("pass");
  }, 300_000);

  test("hostile no flip: bottom pocket-floor groove stripped + named, no tslot cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120, rest_machining: true }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("tslot_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some((l: Obj) => l.operation === "tslot")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "tslot")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);

  test("hostile record + lip-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120, rest_machining: true }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const lipCut = JSON.parse(pristine) as Obj;
    for (const o of lipCut.toolpaths.operations) {
      if (o.operation !== "tslot") continue;
      for (const m of o.moves) if (m.t === "feed" && m.z < 13) m.y += 3;
    }
    writeFileSync(jobPath, JSON.stringify(lipCut));
    const simLip = simVerifyEnvelope(out) as Obj;
    expect(simLip.ok).toBe(false);
    expect(
      (simLip.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simLip).toLowerCase().includes("oopsie"),
    ).toBe(true);

    for (const patch of [
      { pocket_depth_mm: 0 },
      { pocket_wall_clearance_mm: 0.5 },
      { opening_z_mm: "pocket" },
      { floor_depth_mm: 13 },
      { undercut_width_mm: 18 },
      { entry_width_mm: 12 },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find((l: Obj) => l.operation === "tslot")
          .est.tslot,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/tslot/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("tslot");
    }
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in groove band: generator refuses by name, nothing silently cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120, rest_machining: true }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const ts = job.layers.find((l: Obj) => l.operation === "tslot");
    expect(ts).toBeDefined();
    const [cx, cy] = ts.centres[0];
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP", x_mm: cx + 20, y_mm: cy,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/tslot.*clamp|clamp.*tslot/i);
  }, 300_000);
});
