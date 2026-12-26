// v428keyholeslot — modeled keyhole hanging slot flown
// opt-in (Round 28 refill).
//
// Verify-first on base v4 ad71a959 (probe, TMPDIR=
// tmp-scratch, node_modules copied arcengraving sibling,
// never bun install; raw-kernel plate 100x60x12, entry
// D12 at (35,30), slot width 6 to end centre (60,30),
// lip 3, undercut width 10 height 3, floor depth 6):
// - top: POCKET_D6.00 depth 6 whose outline is the FLOOR
//   union (bbox x29..65 y24.05..35.95) + PROFILE_THRU —
//   pocket-clearing that outline destroys the retaining
//   lip; five POCKET NOT FROM TOP (UNDERCUT CEILING)
//   flags name ceiling fragments, none names a keyhole;
//   PARTIAL CYLINDER flags for entry/slot/undercut ends;
//   THROUGH FEATURE MERGED WITH POCKET. No keyhole layer.
// - bottom: POCKET_D9.00 depth 9 from the top (the lip
//   band read as a pocket floor) + PROFILE, bottom
//   pocket fragments + undercut-ceiling flags — the
//   bottom keyhole is unnamed fragments, lip destroyed
//   from the top setup.
// - plain pocket slot / plain hole / thru slot census
//   normally (controls); merged wide top opening
//   (slot width 12 over undercut 10, no lip) censuses
//   as two pockets, unnamed.
// - keyhole config key: unknown-key refusal today.
//
// Slice shape (M2): opt-in ONLY (config keyhole.fly=
// true, default off byte-identical). The classifier
// measures entry dia/centre, slot centreline/width/
// length/direction/end, lip thickness, undercut
// width/height and floor depth from the solid faces
// (partial cylinders + side walls + lip/floor planes,
// never assumed) and flies only with a recorded
// config/crib keyhole/T-slot bit whose cutter dia =
// undercut width, neck dia clears the slot, cutter
// height = undercut height (tool data never invented).
// The census pocket artifact is replaced by an
// entry/slot pocket on the TOP-OPENING outline cleared
// to the floor (lip strips outside that outline stand),
// then the KEYHOLE layer plunges the cutter through
// the entry, traverses the slot at undercut depth,
// returns to the entry and retracts, before profile;
// each slot named in flag/plan/op notes. Bottom slots
// fly side B only in a ready flip (entry/slot side-B
// pocket first), stripped+named without one. No tool,
// cutter/neck/height mismatch, entry too small, lip
// too thin/thick for the recorded neck, slot too
// narrow, undercut wider than cutter, merged opening
// with no lip, neighbour/profile clearance, clamp/
// registration/tab collision: keyhole_not_flown /
// keyhole_ambiguous named with binding reason+remedy,
// census stands, never guessed; plain pocket/slot/
// hole ownership unchanged, never double-flown. Sim
// declares exactly the validated undercut capsule band
// from the measured record; hostile record fails by
// name in generator+sim; undeclared overcut (lip cut)
// still gouge/oopsie.
//
// E2E LEGS: top sheet entry/slot pocket < keyhole <
// profile, gcode verified, sim ok gouge 0 failed_probes
// 0 lip preserved; bottom sheet side-B pocket <
// keyhole < side-B profile both setups; flag-off
// byte-identical (no keyhole layer/flag); no-flip
// bottom stripped+named; hostile record/moves/clamp
// refuse by name.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/keyhole_slot.test.ts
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

interface KeyholeSpec {
  edge?: "top" | "bottom";
  entry?: [number, number];
  end?: [number, number];
  entryR?: number;
  slotR?: number;
  underR?: number;
  lip?: number;
  underH?: number;
}

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "keyholeslot-"));
  home = join(root, "home");
  mkdirSync(home, { recursive: true });
  for (const f of ["machine.json", "clamps.json"]) {
    copyFileSync(join(FIXTURE, f), join(home, f));
  }
  kernel = await createKernel();
  const raw = kernel.raw;
  const plate = () =>
    raw.makeBoxFromCorners({ x: 0, y: 0, z: 0 }, { x: 100, y: 60, z: 12 });
  const box = (
    x0: number, y0: number, z0: number,
    x1: number, y1: number, z1: number,
  ) => raw.makeBoxFromCorners({ x: x0, y: y0, z: z0 }, { x: x1, y: y1, z: z1 });
  const cyl = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const cutAll = (cutters: ShapeHandle[], base?: ShapeHandle) => {
    let p = base ?? plate();
    for (const c of cutters) p = raw.getSubShapes(raw.cut(p, c), "solid")[0]!;
    return p;
  };
  // Axis-aligned keyhole cutters (entry -> end along x or y).
  const keyholeCutters = (s: KeyholeSpec = {}): ShapeHandle[] => {
    const edge = s.edge ?? "top";
    const [ex, ey] = s.entry ?? [35, 30];
    const [sx, sy] = s.end ?? [60, 30];
    const entryR = s.entryR ?? 6;
    const slotR = s.slotR ?? 3;
    const underR = s.underR ?? 5;
    const lip = s.lip ?? 3;
    const underH = s.underH ?? 3;
    const floorDepth = lip + underH;
    const alongX = Math.abs(sx - ex) >= Math.abs(sy - ey);
    const capsuleBox = (r: number, z0: number, z1: number) => alongX
      ? box(Math.min(ex, sx), ey - r, z0, Math.max(ex, sx), ey + r, z1)
      : box(ex - r, Math.min(ey, sy), z0, ex + r, Math.max(ey, sy), z1);
    if (edge === "top") {
      const floorZ = 12 - floorDepth;
      const lipZ = 12 - lip;
      return [
        cyl(ex, ey, floorZ, entryR, floorDepth + 1),
        capsuleBox(slotR, lipZ, 13), cyl(sx, sy, lipZ, slotR, lip + 1),
        capsuleBox(underR, floorZ, lipZ), cyl(sx, sy, floorZ, underR, underH),
      ];
    }
    const floorZ = floorDepth;
    return [
      cyl(ex, ey, -1, entryR, floorDepth + 1),
      capsuleBox(slotR, -1, lip), cyl(sx, sy, -1, slotR, lip + 1),
      capsuleBox(underR, lip, floorZ), cyl(sx, sy, lip, underR, underH),
    ];
  };
  const variants: Record<string, () => ShapeHandle> = {
    top: () => cutAll(keyholeCutters()),
    bottom: () => cutAll(keyholeCutters({ edge: "bottom" })),
    vertical: () => cutAll(keyholeCutters({ entry: [30, 20], end: [30, 45] })),
    two: () => cutAll([
      ...keyholeCutters({ entry: [25, 20], end: [45, 20] }),
      ...keyholeCutters({ entry: [25, 42], end: [45, 42] }),
    ]),
    smallEntry: () => cutAll(keyholeCutters({ entryR: 5.1 })),
    thinLip: () => cutAll(keyholeCutters({ lip: 1 })),
    thickLip: () => cutAll(keyholeCutters({ lip: 5 })),
    narrowSlot: () => cutAll(keyholeCutters({ slotR: 2.6 })),
    wideUnder: () => cutAll(keyholeCutters({ entryR: 7, underR: 6 })),
    merged: () => cutAll(keyholeCutters({ slotR: 6 })),
    neighbourHole: () => cutAll([
      ...keyholeCutters(), cyl(55, 38, -1, 3, 14),
    ]),
    edgeClose: () => cutAll(keyholeCutters({ entry: [7, 30], end: [32, 30] })),
    plainPocket: () => cutAll([
      box(35, 27, 9, 60, 33, 13), cyl(60, 30, 9, 3, 4), cyl(35, 30, 9, 3, 4),
    ]),
    plainHole: () => cutAll([cyl(35, 30, -1, 3, 14)]),
    thruSlot: () => cutAll([
      box(35, 27, -1, 60, 33, 13), cyl(60, 30, -1, 3, 14),
      cyl(35, 30, -1, 3, 14),
    ]),
    plain: () =>
      raw.makeBoxFromCorners({ x: 0, y: 0, z: 0 }, { x: 50, y: 40, z: 12 }),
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
  for (const [sheet, part] of [
    ["sheetBottom", "bottom"],
    ["sheetTop", "top"],
  ] as const) {
    const main = load(steps.get(part)!);
    const plain = load(steps.get("plain")!);
    const step = join(root, `${sheet}.step`);
    writeFileSync(step, kernel.exportStep(kernel.raw.makeCompound([
      main, kernel.translate(plain, 150, 10, 0),
    ])));
    steps.set(sheet, step);
  }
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
): Promise<{ man: PartManifest; dxfs: Map<string, unknown[]> }> {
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
  return { man: res.parts[0]!, dxfs: res.dxfs[0]! as Map<string, unknown[]> };
}

const khLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "keyhole") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = {
  keyhole: {
    fly: true, cutter_dia_mm: 10, neck_dia_mm: 5, cutter_height_mm: 3,
  },
};

describe("keyhole slot detection (v428keyholeslot)", () => {
  test("config: keyhole.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences({ keyhole: FLY.keyhole }, "test") as Obj;
    expect(ok.keyhole.fly).toBe(true);
    expect(() =>
      validatePreferences({ keyhole: { fly: "yes" } }, "test"),
    ).toThrow(/keyhole/);
    expect(() =>
      validatePreferences(
        { keyhole: { fly: true, cutter_dia_mm: 10 } }, "test",
      ),
    ).toThrow(/keyhole/);
    expect(() =>
      validatePreferences(
        {
          keyhole: {
            fly: true, cutter_dia_mm: 5, neck_dia_mm: 10,
            cutter_height_mm: 3,
          },
        },
        "test",
      ),
    ).toThrow(/keyhole/);
  });

  test("default off: base census byte-identical, lip-destroying pocket stands unnamed", async () => {
    const { man } = await classify("top");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D6.00", "PROFILE_THRU",
    ]);
    expect(khLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("keyhole"))).toBe(false);
    expect(flagWith(man, "UNDERCUT CEILING")).toBeDefined();
    const bottom = await classify("bottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D9.00", "PROFILE_THRU",
    ]);
    expect(bottom.man.flags.some((f) => f.includes("keyhole"))).toBe(false);
  }, 120_000);

  test("opt-in + config bit: KEYHOLE measured, entry/slot pocket on top opening, artifacts consumed", async () => {
    const { man, dxfs } = await classify("top", FLY);
    const kh = khLayers(man);
    expect(kh.length).toBe(1);
    expect(kh[0]!.layer).toContain("KEYHOLE");
    expect(kh[0]!.centres).toEqual([[35, 30]]);
    const rec = kh[0]!.est.keyhole;
    expect(rec.entry_dia_mm).toBeCloseTo(12, 3);
    expect(rec.slot_width_mm).toBeCloseTo(6, 3);
    expect(rec.slot_length_mm).toBeCloseTo(25, 3);
    expect(rec.slot_end_mm).toEqual([60, 30]);
    expect(rec.lip_thickness_mm).toBeCloseTo(3, 3);
    expect(rec.undercut_width_mm).toBeCloseTo(10, 3);
    expect(rec.undercut_height_mm).toBeCloseTo(3, 3);
    expect(rec.floor_depth_mm).toBeCloseTo(6, 3);
    expect(rec.tool_cutter_dia_mm).toBeCloseTo(10, 3);
    expect(rec.tool_neck_dia_mm).toBeCloseTo(5, 3);
    expect(rec.tool_cutter_height_mm).toBeCloseTo(3, 3);
    expect(rec.edge).toBeUndefined();
    expect(dxfs.has(kh[0]!.layer)).toBe(true);
    // Entry/slot clearing pocket stands (top-opening
    // outline, not the floor union): bbox y within the
    // entry disc, never the undercut width at the slot.
    const pocket = man.layers.find((l) => l.operation === "pocket") as Obj;
    expect(pocket).toBeDefined();
    expect(pocket.cut_depth).toBeCloseTo(6, 3);
    expect(kh[0]!.depends_on).toBe(pocket.layer);
    const flag = flagWith(man, "keyhole_detected")!;
    expect(flag).toContain("12.00");
    expect(flag.toLowerCase()).toContain("lip");
    expect(flagWith(man, "UNDERCUT CEILING")).toBeUndefined();
    expect(flagWith(man, "PARTIAL CYLINDER")).toBeUndefined();
    expect(flagWith(man, "THROUGH FEATURE MERGED")).toBeUndefined();
    expect(flagWith(man, "keyhole_not_flown")).toBeUndefined();
  }, 60_000);

  test("vertical slot + two slots: direction measured, each slot named own layer", async () => {
    const v = await classify("vertical", FLY);
    expect(khLayers(v.man).length).toBe(1);
    expect(khLayers(v.man)[0]!.est.keyhole.slot_end_mm).toEqual([30, 45]);
    expect(khLayers(v.man)[0]!.est.keyhole.slot_length_mm).toBeCloseTo(25, 3);
    const two = await classify("two", FLY);
    expect(khLayers(two.man).length).toBe(2);
    expect(new Set(khLayers(two.man).map((l) => l.layer)).size).toBe(2);
    expect(
      two.man.flags.filter((f) => f.includes("keyhole_detected")).length,
    ).toBe(2);
  }, 120_000);

  test("crib T-slot bit flies without config tool data", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "TS10.00N5.00H3.00", kind: "t-slot", dia_mm: 10,
          native_label: "10.00 mm", neck_dia_mm: 5,
          head_height_mm: 3, head_bottom_mm: 0,
        },
      ],
    });
    const { man } = await classify("top", { keyhole: { fly: true } }, crib as Obj);
    expect(khLayers(man).length).toBe(1);
    expect(flagWith(man, "keyhole_detected")).toContain("crib");
  }, 60_000);

  test("bottom slot: SIDE_B layer measured, entry/slot bottom feature, top artifact consumed", async () => {
    const { man } = await classify("bottom", FLY);
    const kh = khLayers(man);
    expect(kh.length).toBe(1);
    expect(kh[0]!.layer).toContain("KEYHOLE_SIDE_B");
    expect(kh[0]!.est.keyhole.edge).toBe("bottom");
    expect(kh[0]!.est.keyhole.floor_depth_mm).toBeCloseTo(6, 3);
    expect(man.layers.some((l) => l.layer === "POCKET_D9.00")).toBe(false);
    const bf = (man.bottom_features ?? []) as Obj[];
    expect(bf.length).toBe(1);
    expect(bf[0]!.type).toBe("pocket");
    expect(bf[0]!.depth_mm).toBeCloseTo(6, 3);
    const flag = flagWith(man, "keyhole_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
  }, 60_000);

  test("hostile classify: no tool/mismatch/small entry/thin+thick lip/narrow slot/wide undercut/merged/neighbour/edge named, census stands", async () => {
    const cases: [string, Obj, RegExp][] = [
      ["top", { keyhole: { fly: true } }, /tool|crib/],
      ["top", {
        keyhole: {
          fly: true, cutter_dia_mm: 9.5, neck_dia_mm: 5,
          cutter_height_mm: 3,
        },
      }, /cutter|undercut|mismatch/],
      ["top", {
        keyhole: {
          fly: true, cutter_dia_mm: 10, neck_dia_mm: 6.5,
          cutter_height_mm: 3,
        },
      }, /neck|slot/],
      ["top", {
        keyhole: {
          fly: true, cutter_dia_mm: 10, neck_dia_mm: 5,
          cutter_height_mm: 4,
        },
      }, /height|lip|undercut/],
      ["smallEntry", FLY, /entry/],
      ["thinLip", FLY, /lip/],
      ["thickLip", {
        keyhole: { ...FLY.keyhole, neck_length_mm: 3 },
      }, /lip|neck/],
      ["narrowSlot", FLY, /slot|neck/],
      ["wideUnder", FLY, /undercut|cutter/],
      ["merged", FLY, /merged|lip|ambiguous/],
      ["neighbourHole", FLY, /neighbour|hole|clearance/],
      ["edgeClose", FLY, /edge|profile|clearance/],
    ];
    for (const [name, cfg, re] of cases) {
      const { man } = await classify(name, cfg);
      expect(khLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("keyhole_not_flown") || f.includes("keyhole_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name} cfg ${JSON.stringify(cfg)}: no ` +
          `keyhole_not_flown/ambiguous flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag!.toLowerCase()).toMatch(re);
      expect(flag!.toLowerCase()).toMatch(
        /remedy|record|name|enlarge|deepen|move|remodel|hand|router/,
      );
    }
  }, 300_000);

  test("plain pocket/slot/hole controls unchanged opt-in, no keyhole flag", async () => {
    for (const name of ["plainPocket", "plainHole", "thruSlot"]) {
      const { man } = await classify(name, FLY);
      expect(khLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("keyhole"))).toBe(false);
    }
    const hole = await classify("plainHole", FLY);
    expect(hole.man.layers.map((l) => l.layer)).toEqual([
      "DRILL_D6.00_THRU", "PROFILE_THRU",
    ]);
  }, 180_000);
});

describe("keyhole slot e2e", () => {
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

  test("top sheet: entry/slot pocket < keyhole plunge/traverse/return < profile, gcode+sim clean lip preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planKh = chosen(job).layers.find((l: Obj) => l.operation === "keyhole");
    expect(planKh).toBeDefined();
    expect(planKh.kind).toBe("t-slot");
    expect(planKh.note.toLowerCase()).toContain("keyhole");
    expect(planKh.note.toLowerCase()).toContain("lip");
    const ops = job.toolpaths.operations as Obj[];
    const pocketIdx = ops.findIndex((o) => o.operation === "pocket");
    const khIdx = ops.findIndex((o) => o.operation === "keyhole");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(pocketIdx).toBeGreaterThanOrEqual(0);
    expect(khIdx).toBeGreaterThan(pocketIdx);
    expect(profIdx).toBeGreaterThan(khIdx);
    const moves = ops[khIdx]!.moves as Obj[];
    const feeds = moves.filter((m) => m.t === "feed");
    // Plunge at entry to floor Z6, traverse to slot end
    // (60,30) at floor, return to entry, retract.
    expect(feeds.some((m) =>
      Math.abs(m.x - 35) < 0.01 && Math.abs(m.y - 30) < 0.01 &&
      Math.abs(m.z - 6) < 0.01)).toBe(true);
    expect(feeds.some((m) =>
      Math.abs(m.x - 60) < 0.01 && Math.abs(m.y - 30) < 0.01 &&
      Math.abs(m.z - 6) < 0.01)).toBe(true);
    expect(ops[khIdx]!.notes.join(" ").toLowerCase()).toContain("lip");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `keyhole top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
    expect(offJob.layers.some((l: Obj) => l.operation === "keyhole")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("keyhole"))).toBe(false);
  }, 300_000);

  test("bottom sheet: side-B entry/slot pocket < keyhole < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "240x140x12",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planKh = chosen(job).layers.find((l: Obj) => l.operation === "keyhole");
    expect(planKh).toBeDefined();
    expect(planKh.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const pocketIdx = ops.findIndex((o) => o.layer.includes("SIDE_B_POCKET"));
    const khIdx = ops.findIndex((o) => o.operation === "keyhole");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planKh.layer.split("__")[0]),
    );
    expect(pocketIdx).toBeGreaterThanOrEqual(0);
    expect(khIdx).toBeGreaterThan(pocketIdx);
    expect(ops[khIdx]!.side).toBe("B");
    expect(profIdx).toBeGreaterThan(khIdx);
    expect(job.flags.some((f: string) => f.includes("keyhole_not_flown"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `keyhole bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom keyhole stripped + named, no keyhole cut", async () => {
    // Single bottom part, no sheet/flip registration:
    // no ready flip exists to expose the bottom face.
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("keyhole_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some((l: Obj) => l.operation === "keyhole")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "keyhole")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);

  test("hostile record + lip-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    // Lip-cut moves: traverse offset into the lip strip.
    const lipCut = JSON.parse(pristine) as Obj;
    for (const o of lipCut.toolpaths.operations) {
      if (o.operation !== "keyhole") continue;
      for (const m of o.moves) if (m.t === "feed" && m.z < 9) m.y += 3;
    }
    writeFileSync(jobPath, JSON.stringify(lipCut));
    const simLip = simVerifyEnvelope(out) as Obj;
    expect(simLip.ok).toBe(false);
    expect(
      (simLip.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simLip).toLowerCase().includes("oopsie"),
    ).toBe(true);

    for (const patch of [
      { undercut_width_mm: 12 },
      { lip_thickness_mm: 0.5 },
      { tool_cutter_dia_mm: 12 },
      { floor_depth_mm: 11 },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find((l: Obj) => l.operation === "keyhole")
          .est.keyhole,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/keyhole/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("keyhole");
    }
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in slot band: generator refuses by name, nothing silently cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const kh = job.layers.find((l: Obj) => l.operation === "keyhole");
    expect(kh).toBeDefined();
    const [cx, cy] = kh.centres[0];
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP", x_mm: cx + 12, y_mm: cy,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/keyhole.*clamp|clamp.*keyhole/i);
  }, 300_000);
});
