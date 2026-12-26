// v428pocketfloorkeyhole — pocket-floor keyhole slot
// flown opt-in (Round 29 refill).
//
// Verify-first on base v4 0c94feac (probe, TMPDIR=
// tmp-scratch, node_modules copied keyholeslot sibling,
// never bun install; plate 100x60x12, pocket depth 3
// (probe rect x20..80 y15..45; fixture circular D48 so
// host corner wedges do not mask the keyhole proof),
// entry D12 at (35,30)
// slot width 6 to end (60,30), lip 3 below the pocket
// floor, undercut width 10 height 3, floor 6 below the
// pocket floor):
// - top pocket floor (floor Z9, lip Z6..9, undercut
//   Z3..6): census POCKET_D3.00 + POCKET_D9.00_START3.00
//   (floor-union outline, clearing it destroys the
//   retaining lip) + PROFILE; five UNDERCUT CEILING
//   flags, PARTIAL CYLINDER entry/slot/undercut, POCKET
//   INNER WIRE at Z9. Opt-in keyhole.fly=true changes
//   NOTHING — not even named (detection requires the
//   opening on the top/bottom face).
// - bottom pocket floor (floor Z3, lip Z3..6, undercut
//   Z6..9): census POCKET_D6.00 from the top (lip band
//   read as a pocket) + PROFILE, bottom features host
//   pocket depth 3 + two depth-9 fragments, ceiling
//   flags; opt-in likewise unnamed, lip destroyed from
//   the top setup.
// - merged wide slot (width 12 over undercut 10, no
//   lip) in a pocket floor: two deeper pockets, unnamed.
//
// Slice shape (M2): existing keyhole opt-in only
// (default off byte-identical), recorded config/crib
// keyhole/T-slot bit only (tool data never invented).
// Classifier measures pocket floor plane/depth, entry
// dia/centre, slot width/length/direction/end, lip
// below the pocket floor, undercut width/height, floor
// depth from the pocket floor, and pocket wall
// clearance from the solid, emits
// KEYHOLE_POCKET_D<underW>_L<len> (top pocket floor) /
// KEYHOLE_SIDE_B_POCKET_... (bottom pocket floor,
// ready flip only, side-B pocket < opening pocket <
// keyhole < side-B profile; no-flip strip+name, never
// side A). Host pocket stands, entry/slot opening
// cleared on the opening outline from the pocket floor
// to the keyhole floor (artifacts consumed, lip
// preserved), then entry plunge + slot traverse +
// return before profile, each slot named. No tool /
// cutter/neck/height mismatch / small entry / thin or
// thick lip / narrow slot / wide undercut / merged
// opening / pocket-wall, neighbour, clamp, tab or
// registration collision / hostile record: named
// keyhole_not_flown / keyhole_ambiguous with binding
// reason + remedy, census stands; top/bottom keyhole
// and plain pocket ownership unchanged, never
// double-flown. Sim declares exactly the validated
// undercut volume from the measured record; hostile
// record fails by name; undeclared overcut still
// gouge/oopsie.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/pocket_floor_keyhole.test.ts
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
  entryR?: number;
  slotR?: number;
  underR?: number;
  lip?: number;
  pocketR?: number;
}

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "pocketfloorkeyhole-"));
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
  const cutAll = (cutters: ShapeHandle[]) => {
    let p = plate();
    for (const c of cutters) p = raw.getSubShapes(raw.cut(p, c), "solid")[0]!;
    return p;
  };
  // Pocket depth 3 (top floor Z9 / bottom floor Z3),
  // entry (35,30), slot end (60,30), lip below/above the
  // pocket floor, undercut height 3, floor 6 from the
  // pocket floor.
  const cutters = (s: Spec = {}): ShapeHandle[] => {
    const entryR = s.entryR ?? 6;
    const slotR = s.slotR ?? 3;
    const underR = s.underR ?? 5;
    const lip = s.lip ?? 3;
    const pocketR = s.pocketR ?? 24;
    // Circular host pocket (centre (47.5,30)): a
    // sharp-corner pocket leaves endmill corner wedges
    // that fail stock validation for reasons unrelated
    // to the keyhole; entry-disc wall clearance is
    // 24 - 12.5 - 6 = 5.5 mm.
    const hostPocket = (z0: number, z1: number): ShapeHandle[] => [
      cyl(47.5, 30, z0, pocketR, z1 - z0),
    ];
    if ((s.edge ?? "top") === "top") {
      const openZ = 9, lipZ = openZ - lip, floorZ = lipZ - 3;
      return [
        ...hostPocket(openZ, 13),
        cyl(35, 30, floorZ, entryR, openZ - floorZ),
        box(35, 30 - slotR, lipZ, 60, 30 + slotR, openZ),
        cyl(60, 30, lipZ, slotR, lip),
        box(35, 30 - underR, floorZ, 60, 30 + underR, lipZ),
        cyl(60, 30, floorZ, underR, 3),
      ];
    }
    const openZ = 3, lipZ = openZ + lip, floorZ = lipZ + 3;
    return [
      ...hostPocket(-1, openZ),
      cyl(35, 30, openZ, entryR, floorZ - openZ),
      box(35, 30 - slotR, openZ, 60, 30 + slotR, lipZ),
      cyl(60, 30, openZ, slotR, lip),
      box(35, 30 - underR, lipZ, 60, 30 + underR, floorZ),
      cyl(60, 30, lipZ, underR, 3),
    ];
  };
  const variants: Record<string, () => ShapeHandle> = {
    top: () => cutAll(cutters()),
    bottom: () => cutAll(cutters({ edge: "bottom" })),
    wallClose: () => cutAll(cutters({ pocketR: 19 })),
    merged: () => cutAll(cutters({ slotR: 6 })),
    smallEntry: () => cutAll(cutters({ entryR: 5.1 })),
    thinLip: () => cutAll(cutters({ lip: 1 })),
    thickLip: () => cutAll(cutters({ lip: 5 })),
    narrowSlot: () => cutAll(cutters({ slotR: 2.6 })),
    wideUnder: () => cutAll(cutters({ entryR: 7, underR: 6 })),
    neighbourHole: () => cutAll([...cutters(), cyl(55, 38, -1, 3, 14)]),
    plainPocketSlot: () => cutAll([
      cyl(47.5, 30, 9, 24, 4),
      box(35, 27, 6, 60, 33, 9), cyl(60, 30, 6, 3, 3),
      cyl(35, 30, 6, 3, 3),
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

const khLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "keyhole") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = {
  keyhole: {
    fly: true, cutter_dia_mm: 10, neck_dia_mm: 5, cutter_height_mm: 3,
  },
};

describe("pocket-floor keyhole detection (v428pocketfloorkeyhole)", () => {
  test("default off: census byte-identical, lip-destroying pockets stand unnamed", async () => {
    const { man } = await classify("top");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D3.00", "POCKET_D9.00_START3.00", "PROFILE_THRU",
    ]);
    expect(khLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("keyhole"))).toBe(false);
    expect(flagWith(man, "UNDERCUT CEILING")).toBeDefined();
    const bottom = await classify("bottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D6.00", "PROFILE_THRU",
    ]);
    expect(bottom.man.flags.some((f) => f.includes("keyhole"))).toBe(false);
  }, 120_000);

  test("opt-in top pocket floor: KEYHOLE_POCKET measured, host + opening pocket stand, artifacts consumed", async () => {
    const { man, dxfs } = await classify("top", FLY);
    const kh = khLayers(man);
    expect(kh.length).toBe(1);
    expect(kh[0]!.layer).toContain("KEYHOLE_POCKET");
    expect(kh[0]!.centres).toEqual([[35, 30]]);
    expect(kh[0]!.start_depth).toBeCloseTo(3, 3);
    expect(kh[0]!.cut_depth).toBeCloseTo(6, 3);
    const rec = kh[0]!.est.keyhole;
    expect(rec.edge).toBe("pocket_floor");
    expect(rec.opening_z_mm).toBeCloseTo(9, 3);
    expect(rec.pocket_depth_mm).toBeCloseTo(3, 3);
    expect(rec.pocket_wall_clearance_mm).toBeCloseTo(5.5, 1);
    expect(rec.entry_dia_mm).toBeCloseTo(12, 3);
    expect(rec.slot_width_mm).toBeCloseTo(6, 3);
    expect(rec.slot_length_mm).toBeCloseTo(25, 3);
    expect(rec.slot_end_mm).toEqual([60, 30]);
    expect(rec.lip_thickness_mm).toBeCloseTo(3, 3);
    expect(rec.undercut_width_mm).toBeCloseTo(10, 3);
    expect(rec.undercut_height_mm).toBeCloseTo(3, 3);
    expect(rec.floor_depth_mm).toBeCloseTo(6, 3);
    expect(dxfs.has(kh[0]!.layer)).toBe(true);
    const host = man.layers.find((l) => l.layer === "POCKET_D3.00") as Obj;
    const opening = man.layers.find(
      (l) => l.layer === "POCKET_D9.00_START3.00") as Obj;
    expect(host).toBeDefined();
    expect(opening).toBeDefined();
    expect(opening.start_depth).toBeCloseTo(3, 3);
    expect(opening.cut_depth).toBeCloseTo(6, 3);
    expect(opening.depends_on).toBe("POCKET_D3.00");
    expect(kh[0]!.depends_on).toBe(opening.layer);
    const flag = flagWith(man, "keyhole_detected")!;
    expect(flag.toLowerCase()).toContain("pocket floor");
    expect(flag.toLowerCase()).toContain("lip");
    expect(flagWith(man, "UNDERCUT CEILING")).toBeUndefined();
    expect(flagWith(man, "PARTIAL CYLINDER")).toBeUndefined();
    expect(flagWith(man, "POCKET INNER WIRE")).toBeUndefined();
    expect(flagWith(man, "keyhole_not_flown")).toBeUndefined();
  }, 60_000);

  test("opt-in bottom pocket floor: SIDE_B_POCKET measured, host + opening bottom pockets, top artifact consumed", async () => {
    const { man } = await classify("bottom", FLY);
    const kh = khLayers(man);
    expect(kh.length).toBe(1);
    expect(kh[0]!.layer).toContain("KEYHOLE_SIDE_B_POCKET");
    expect(kh[0]!.start_depth).toBeCloseTo(3, 3);
    expect(kh[0]!.cut_depth).toBeCloseTo(6, 3);
    const rec = kh[0]!.est.keyhole;
    expect(rec.edge).toBe("bottom_pocket_floor");
    expect(rec.opening_z_mm).toBeCloseTo(3, 3);
    expect(rec.pocket_depth_mm).toBeCloseTo(3, 3);
    expect(rec.pocket_wall_clearance_mm).toBeCloseTo(5.5, 1);
    expect(rec.floor_depth_mm).toBeCloseTo(6, 3);
    expect(man.layers.some((l) => l.layer === "POCKET_D6.00")).toBe(false);
    const bf = (man.bottom_features ?? []) as Obj[];
    const depths = bf.filter((f) => f.type === "pocket")
      .map((f) => f.depth_mm).sort((a, b) => a - b);
    expect(depths).toEqual([3, 9]);
    const opening = bf.find((f) => f.depth_mm === 9)!;
    expect(opening.min_width_mm).toBeCloseTo(6, 3);
    expect(opening.floor_z_mm).toBeCloseTo(9, 3);
    const flag = flagWith(man, "keyhole_detected")!;
    expect(flag.toLowerCase()).toContain("bottom pocket floor");
    expect(flag.toLowerCase()).toContain("side-b");
    expect(flagWith(man, "UNDERCUT CEILING")).toBeUndefined();
    expect(flagWith(man, "PARTIAL CYLINDER")).toBeUndefined();
  }, 60_000);

  test("hostile classify: no tool/mismatch/small entry/thin+thick lip/narrow/wide/merged/wall/neighbour named, census stands", async () => {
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
      ["wallClose", FLY, /pocket wall|clearance/],
      ["neighbourHole", FLY, /neighbour|hole|clearance/],
      ["bottom", { keyhole: { fly: true } }, /tool|crib/],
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
      expect(flag!.toLowerCase()).toContain("pocket floor");
      expect(flag!.toLowerCase()).toMatch(re);
      expect(flag!.toLowerCase()).toMatch(
        /remedy|record|enlarge|move|remodel|hand/,
      );
    }
  }, 300_000);

  test("plain pocket-floor slot control unchanged opt-in, no keyhole flag", async () => {
    const { man } = await classify("plainPocketSlot", FLY);
    expect(khLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("keyhole"))).toBe(false);
  }, 60_000);
});

describe("pocket-floor keyhole e2e", () => {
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

  test("top: host pocket < opening pocket < keyhole plunge/traverse/return < profile, gcode+sim clean lip preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120, rest_machining: true }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planKh = chosen(job).layers.find((l: Obj) => l.operation === "keyhole");
    expect(planKh).toBeDefined();
    expect(planKh.kind).toBe("t-slot");
    expect(planKh.note.toLowerCase()).toContain("keyhole");
    const ops = job.toolpaths.operations as Obj[];
    const hostIdx = ops.findIndex((o) => o.layer.includes("POCKET_D3"));
    const openIdx = ops.findIndex((o) => o.layer.includes("POCKET_D9"));
    const khIdx = ops.findIndex((o) => o.operation === "keyhole");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(hostIdx).toBeGreaterThanOrEqual(0);
    expect(openIdx).toBeGreaterThan(hostIdx);
    expect(khIdx).toBeGreaterThan(openIdx);
    expect(profIdx).toBeGreaterThan(khIdx);
    const feeds = (ops[khIdx]!.moves as Obj[]).filter((m) => m.t === "feed");
    // Floor Z3 = top 12 - pocket 3 - floor-from-pocket 6.
    expect(feeds.some((m) =>
      Math.abs(m.x - 35) < 0.01 && Math.abs(m.y - 30) < 0.01 &&
      Math.abs(m.z - 3) < 0.01)).toBe(true);
    expect(feeds.some((m) =>
      Math.abs(m.x - 60) < 0.01 && Math.abs(m.y - 30) < 0.01 &&
      Math.abs(m.z - 3) < 0.01)).toBe(true);
    expect(ops[khIdx]!.notes.join(" ").toLowerCase()).toContain("pocket floor");
    expect(ops[khIdx]!.notes.join(" ").toLowerCase()).toContain("lip");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `pocket-floor keyhole top e2e: sim ok ${sim.ok} gouge ` +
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
    expect(offJob.layers.some((l: Obj) => l.operation === "keyhole")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("keyhole"))).toBe(false);
  }, 300_000);

  test("bottom sheet: side-B host pocket < opening pocket < keyhole < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120, rest_machining: true }, ...FLY },
      "240x140x12",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planKh = chosen(job).layers.find((l: Obj) => l.operation === "keyhole");
    expect(planKh).toBeDefined();
    expect(planKh.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const hostIdx = ops.findIndex((o) => o.layer.includes("SIDE_B_POCKET_D3"));
    const openIdx = ops.findIndex((o) => o.layer.includes("SIDE_B_POCKET_D9"));
    const khIdx = ops.findIndex((o) => o.operation === "keyhole");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planKh.layer.split("__")[0]),
    );
    expect(hostIdx).toBeGreaterThanOrEqual(0);
    expect(openIdx).toBeGreaterThan(hostIdx);
    expect(khIdx).toBeGreaterThan(openIdx);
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
      `pocket-floor keyhole bottom e2e: sim ok ${sim.ok} gouge ` +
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

  test("hostile no flip: bottom pocket-floor keyhole stripped + named, no keyhole cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120, rest_machining: true }, ...FLY },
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
      { toolplan: { tool_change_seconds: 120, rest_machining: true }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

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
      { pocket_depth_mm: 0 },
      { pocket_wall_clearance_mm: 0.5 },
      { opening_z_mm: "pocket" },
      { floor_depth_mm: 11 },
      { undercut_width_mm: 12 },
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
      { toolplan: { tool_change_seconds: 120, rest_machining: true }, ...FLY },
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
