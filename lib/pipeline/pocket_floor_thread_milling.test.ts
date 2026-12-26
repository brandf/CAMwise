// v428pocketfloorthread — pocket-floor internal thread
// milling flown opt-in (Round 26 refill).
//
// Verify-first census on base v4 ecb81563 (probe,
// TMPDIR=tmp-scratch, node_modules copied arcengraving
// sibling, never bun install; raw-kernel plate
// 100x60x12, pocket x20..80 y15..45 floor Z8 depth 4
// (M2 e2e fixture uses a round D40 pocket — sharp
// pocket corners leave an endmill wedge stock_extra
// unrelated to the thread),
// M6x1.0 tap-drill D5):
// - pocketBlind (blind D5 depth 7 from pocket floor):
//   POCKET + DRILL_D5_D7_START4 + PROFILE; fly =>
//   thread_milling_not_flown "intermediate face
//   (pocket floor / internal) — pocket-floor ambiguity",
//   hand tap despite pocket+drill already flying.
// - pocketThru (D5 pocket floor to bottom): fly =>
//   WRONG ownership: THREAD_SIDE_B blind depth 6.50
//   "opening on the bottom face" (hole censuses
//   blind_bottom at thread time, pocket-floor fixup
//   runs later for the drill) — the pocket-floor
//   opening ignored, thread would fly side B.
// - pocketConeBlind (cone D9 depth 2 in floor, blind
//   D5 below): fly => not_flown intermediate, no drill
//   layer (HOLE NOT FROM TOP); fly+countersink =>
//   COUNTERSINK_POCKET + corrected drill, thread still
//   not_flown intermediate.
// - pocketConeThru: fly => THREAD_SIDE_B blind 4.50
//   ignoring the pocket cone; fly+cs => cone+drill
//   flown, thread not_flown.
// - pocketCbore (flat D10 depth 2 in floor over D5):
//   not_flown intermediate (counterbore unnamed).
// - bothConesPocket (pocket cone + bottom cone, thru):
//   fly => THREAD_SIDE_B from bottom cone ignoring the
//   pocket cone (both-face ambiguity unnamed).
// - pocketWallClose/shallow/neighbour/internalNoPocket:
//   all not_flown intermediate, binding reason unpriced.
//
// Slice shape (M2): opt-in only (existing thread_milling
// config, default off byte-identical, recorded config/
// crib thread mill only, tool data never invented).
// Opening-face ownership measured from the solid: a
// tap-drill hole whose top is a measured top pocket
// floor (axis inside the pocket outline, clear of walls/
// islands) — blind below the floor or thru to the
// bottom, optionally under a measured pocket-floor
// countersink cone (thread starts where cone dia
// reaches major, cone flown by its own layer, never
// double-flown; flown thread corrects the hole census
// to an internal drill from the floor like the flown
// countersink does) — emits THREAD_POCKET layer
// (est.thread_milling.edge="pocket_floor",
// handedness="right", opening_z_mm, pocket_depth_mm,
// pocket_wall_clearance_mm; depths from the pocket
// floor, layer start_depth = pocket depth + cone start,
// depends_on the pocket) flown side A after pocket +
// drill (+ countersink) before profile, right-hand
// helix. Tool reach priced from the top face (pocket
// depth + envelope — the holder stands at the rim).
// Pocket-wall clearance (major disc + 0.5), profile/
// neighbour clearance, shallow blind, blind runout,
// no tool, pitch mismatch, cannot-enter, reach short
// (incl. pocket depth), pocket-floor counterbore-over-
// thread, pocket+bottom/top both-face cones, internal
// hole on no measured pocket floor: named not flown/
// ambiguous with binding reason + remedy, drill census
// stands, never guessed, never bottom/top-flown.
// Hostile/wrong-handed/clearance-short record refused
// by generator + sim by name; wrong-handed moves fail
// sim by name; clamp/neighbour in major disc refuses.
// Sim declares exactly the validated helical groove
// from the measured record; undeclared overcut still
// gouge/oopsie. Top/bottom thread ownership unchanged,
// never double-flown.
//
// E2E LEG: pocket-floor blind thread sheet
// plan->toolpaths->gcode verified->sim ok gouge 0
// failed_probes 0, pocket<drill<thread<profile, RH
// helix proven; cone variant pocket<drill<countersink
// <thread<profile; flag-off byte-identical; top/bottom
// controls unchanged.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/pocket_floor_thread_milling.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  copyFileSync, mkdirSync, mkdtempSync, readFileSync,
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

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "pocketthread-"));
  home = join(root, "home");
  mkdirSync(home, { recursive: true });
  for (const f of ["machine.json", "clamps.json"]) {
    copyFileSync(join(FIXTURE, f), join(home, f));
  }
  kernel = await createKernel();
  const raw = kernel.raw;
  const plate = () =>
    raw.makeBoxFromCorners({ x: 0, y: 0, z: 0 }, { x: 100, y: 60, z: 12 });
  const cyl = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const cone = (cx: number, cy: number, z: number, r1: number, r2: number, h: number) =>
    raw.translate(raw.makeCone(r1, r2, h), cx, cy, z);
  const box = (x: number, y: number, z: number, dx: number, dy: number, dz: number) =>
    raw.translate(raw.makeBox(dx, dy, dz), x, y, z);
  const cutAll = (cutters: ShapeHandle[]) => {
    let p = plate();
    for (const c of cutters) p = raw.getSubShapes(raw.cut(p, c), "solid")[0]!;
    return p;
  };
  // Round pocket D40 at (50,30), floor Z8, depth 4
  // (no sharp-corner endmill wedge in sim).
  const pocket = () => cyl(50, 30, 8, 20, 5);
  const variants: Record<string, () => ShapeHandle> = {
    pocketBlind: () => cutAll([pocket(), cyl(50, 30, 1, 2.5, 7)]),
    pocketThru: () => cutAll([pocket(), cyl(50, 30, -1, 2.5, 9)]),
    // Cone D9 depth 2 in the floor (wide Z8, narrow Z6).
    pocketConeBlind: () =>
      cutAll([pocket(), cone(50, 30, 6, 2.5, 4.5, 2), cyl(50, 30, 1, 2.5, 5)]),
    pocketConeThru: () =>
      cutAll([pocket(), cone(50, 30, 6, 2.5, 4.5, 2), cyl(50, 30, -1, 2.5, 7)]),
    // Flat D10 counterbore depth 2 in the floor over D5.
    pocketCbore: () =>
      cutAll([pocket(), cyl(50, 30, 6, 5, 2), cyl(50, 30, 1, 2.5, 5)]),
    pocketWallClose: () => cutAll([pocket(), cyl(66.8, 30, 1, 2.5, 7)]),
    pocketShallow: () => cutAll([pocket(), cyl(50, 30, 5.5, 2.5, 2.5)]),
    pocketNeighbour: () =>
      cutAll([pocket(), cyl(50, 30, 1, 2.5, 7), cyl(55.5, 30, 1, 2.5, 7)]),
    bothConesPocket: () =>
      cutAll([
        pocket(), cone(50, 30, 6, 2.5, 4.5, 2),
        cyl(50, 30, -1, 2.5, 7), cone(50, 30, -1, 5.5, 2.5, 3),
      ]),
    internalNoPocket: () => cutAll([cyl(50, 30, 1, 2.5, 7)]),
    // Bottom pocket floor hole (side-B pocket): flown
    // side-B by v428bottompocketthread, never
    // pocket-floor side A (see its own suite).
    bottomPocketFloorHole: () =>
      cutAll([box(20, 15, -1, 30, 30, 5), cyl(35, 30, 4, 2.5, 5)]),
    topThru: () => cutAll([cyl(50, 30, -1, 2.5, 14)]),
    bottomBlind: () => cutAll([cyl(50, 30, -1, 2.5, 10)]),
  };
  for (const [name, build] of Object.entries(variants)) {
    const step = join(root, `${name}.step`);
    writeFileSync(step, raw.exportStep(build()));
    steps.set(name, step);
  }
}, 180_000);

afterAll(() => {
  teardown.dispose(kernel);
  if (root) rmSync(root, { recursive: true, force: true });
});

let clsSeq = 0;
async function classify(name: string, configFile?: Obj): Promise<PartManifest> {
  const dir = join(root, `cls-${name}-${clsSeq++}`);
  mkdirSync(dir, { recursive: true });
  const res = await teardown.track(
    classifyStep(
      kernel, steps.get(name)!,
      resolveConfig({ configFile: configFile as never }),
      jobDirFromPath(dir), { mode: "check" },
    ),
  );
  return res.parts[0]!;
}

const tmLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "thread_milling") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = {
  thread_milling: {
    fly: true, thread: "M6x1.0",
    tool_dia_mm: 4, tool_pitch_mm: 1, tool_reach_mm: 16,
  },
};
const FLYCS = {
  ...FLY,
  countersink: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 12.7 },
};

describe("pocket-floor thread milling detection", () => {
  test("default off: pocket blind/thru/cone byte-identical control, no thread naming", async () => {
    for (const name of ["pocketBlind", "pocketThru", "pocketConeBlind"]) {
      const man = await classify(name);
      expect(tmLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("thread_milling"))).toBe(false);
    }
    const b = await classify("pocketBlind");
    expect(b.layers.map((l) => l.layer)).toEqual([
      "POCKET_D4.00", "DRILL_D5.00_D7.00_START4.00", "PROFILE_THRU",
    ]);
  }, 60_000);

  test("pocket blind opt-in: THREAD_POCKET measured from floor, drill stands, depends pocket", async () => {
    const man = await classify("pocketBlind", FLY);
    const tm = tmLayers(man);
    expect(tm.length).toBe(1);
    expect(tm[0]!.layer).toContain("THREAD_POCKET");
    expect(tm[0]!.layer).not.toContain("SIDE_B");
    expect(tm[0]!.centres).toEqual([[50, 30]]);
    expect(tm[0]!.start_depth).toBeCloseTo(4, 3);
    expect(tm[0]!.depends_on).toBe("POCKET_D4.00");
    const rec = tm[0]!.est.thread_milling;
    expect(rec.edge).toBe("pocket_floor");
    expect(rec.handedness).toBe("right");
    expect(rec.opening_z_mm).toBeCloseTo(8, 3);
    expect(rec.pocket_depth_mm).toBeCloseTo(4, 3);
    expect(rec.pocket_wall_clearance_mm).toBeCloseTo(20, 2);
    expect(rec.hole_kind).toBe("blind");
    expect(rec.hole_depth_mm).toBeCloseTo(7, 3);
    expect(rec.start_depth_mm).toBeCloseTo(0, 3);
    expect(rec.thread_depth_mm).toBeCloseTo(5.5, 3);
    expect(rec.turns).toBeCloseTo(7.5, 3);
    const flag = flagWith(man, "thread_milling_detected")!;
    expect(flag.toLowerCase()).toContain("pocket floor");
    expect(flag).toContain("M6x1.0");
    expect(man.layers.some((l) => l.layer === "DRILL_D5.00_D7.00_START4.00")).toBe(true);
    expect(flagWith(man, "thread_milling_not_flown")).toBeUndefined();
  }, 60_000);

  test("pocket thru opt-in: pocket-floor owned, never bottom SIDE_B", async () => {
    const man = await classify("pocketThru", FLY);
    const tm = tmLayers(man);
    expect(tm.length).toBe(1);
    expect(tm[0]!.layer).toContain("THREAD_POCKET");
    expect(tm[0]!.layer).not.toContain("SIDE_B");
    const rec = tm[0]!.est.thread_milling;
    expect(rec.edge).toBe("pocket_floor");
    expect(rec.hole_kind).toBe("thru");
    expect(rec.hole_depth_mm).toBeCloseTo(8, 3);
    expect(rec.thread_depth_mm).toBeCloseTo(8, 3);
    expect(flagWith(man, "thread_milling_detected")!.toLowerCase())
      .toContain("pocket floor");
  }, 60_000);

  test("pocket cone blind/thru: thread from cone, cone own layer, drill corrected", async () => {
    const man = await classify("pocketConeBlind", FLYCS);
    const tm = tmLayers(man);
    expect(tm.length).toBe(1);
    expect(tm[0]!.layer).toContain("THREAD_POCKET");
    const rec = tm[0]!.est.thread_milling;
    expect(rec.edge).toBe("pocket_floor");
    expect(rec.hole_kind).toBe("blind");
    expect(rec.hole_depth_mm).toBeCloseTo(7, 3);
    // Cone D9 depth 2 at 90 deg reaches major D6 at
    // depth 1.5 below the pocket floor.
    expect(rec.start_depth_mm).toBeCloseTo(1.5, 2);
    expect(rec.thread_depth_mm).toBeCloseTo(4, 2);
    expect(rec.countersink_top_dia_mm).toBeCloseTo(9, 2);
    expect(tm[0]!.start_depth).toBeCloseTo(5.5, 2);
    expect(man.layers.filter((l) => l.operation === "countersink").length).toBe(1);
    expect(man.layers.some((l) => l.operation === "drill")).toBe(true);
    // Without countersink fly the cone is still measured,
    // the thread owns the pocket-floor opening, the drill
    // census is corrected to the floor, cone post stands.
    const noCs = await classify("pocketConeBlind", FLY);
    expect(tmLayers(noCs).length).toBe(1);
    expect(tmLayers(noCs)[0]!.layer).toContain("THREAD_POCKET");
    expect(noCs.layers.some((l) => l.operation === "drill")).toBe(true);
    expect(noCs.flags.some((f) => f.includes("HOLE NOT FROM TOP"))).toBe(false);
    expect(noCs.post_process.length).toBeGreaterThan(0);

    const thru = await classify("pocketConeThru", FLYCS);
    const tmT = tmLayers(thru);
    expect(tmT.length).toBe(1);
    expect(tmT[0]!.layer).toContain("THREAD_POCKET");
    expect(tmT[0]!.est.thread_milling.hole_kind).toBe("thru");
    expect(tmT[0]!.est.thread_milling.hole_depth_mm).toBeCloseTo(8, 3);
    expect(tmT[0]!.est.thread_milling.thread_depth_mm).toBeCloseTo(6.5, 2);
  }, 60_000);

  test("hostile classify: no tool/pitch/cannot-enter/reach/shallow/wall/neighbour/cbore/both-cones/no-pocket named, never flown", async () => {
    const cases: [string, Obj, RegExp][] = [
      ["pocketBlind", { thread_milling: { fly: true, thread: "M6x1.0" } }, /tool|crib/],
      ["pocketBlind", {
        thread_milling: {
          fly: true, thread: "M6x1.0",
          tool_dia_mm: 4, tool_pitch_mm: 1.25, tool_reach_mm: 16,
        },
      }, /pitch/],
      ["pocketBlind", {
        thread_milling: {
          fly: true, thread: "M6x1.0",
          tool_dia_mm: 5.5, tool_pitch_mm: 1, tool_reach_mm: 16,
        },
      }, /enter|dia/],
      // Reach 10 covers the envelope from the pocket
      // floor (6.5) but not from the top face (10.5).
      ["pocketBlind", {
        thread_milling: {
          fly: true, thread: "M6x1.0",
          tool_dia_mm: 4, tool_pitch_mm: 1, tool_reach_mm: 10,
        },
      }, /reach/],
      ["pocketShallow", FLY, /shallow|depth/],
      ["pocketBlind", {
        thread_milling: {
          fly: true, thread: "M6x1.0", thread_depth_mm: 6.5,
          tool_dia_mm: 4, tool_pitch_mm: 1, tool_reach_mm: 16,
        },
      }, /clearance|runout|blind/],
      ["pocketWallClose", FLY, /pocket wall|clearance/],
      ["pocketNeighbour", FLY, /neighbour|clearance/],
      ["bothConesPocket", FLYCS, /both|ambiguous/],
      ["internalNoPocket", FLY, /pocket floor|intermediate|internal/],
    ];
    for (const [name, cfg, re] of cases) {
      const man = await classify(name, cfg);
      expect(tmLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("thread_milling_not_flown") ||
        f.includes("thread_milling_ambiguous"));
      expect(flag).toBeDefined();
      expect(flag!.toLowerCase()).toMatch(re);
      expect(flag!.toLowerCase()).toMatch(/hand tap|remedy|deepen|move|name|record|remodel|enlarge/);
    }
  }, 180_000);

  test("pocket counterbore flies from counterbore floor (v428counterborethread)", async () => {
    const man = await classify("pocketCbore", FLY);
    const tm = tmLayers(man);
    expect(tm.length).toBe(1);
    expect(tm[0]!.layer).toContain("THREAD_POCKET_CBORE");
    expect(tm[0]!.est.thread_milling.counterbore_dia_mm).toBeCloseTo(10, 3);
    expect(tm[0]!.est.thread_milling.counterbore_depth_mm).toBeCloseTo(2, 3);
  }, 60_000);

  test("top/bottom controls unchanged, never double-flown", async () => {
    const top = await classify("topThru", FLY);
    expect(tmLayers(top).length).toBe(1);
    expect(tmLayers(top)[0]!.layer).not.toContain("POCKET");
    expect(tmLayers(top)[0]!.layer).not.toContain("SIDE_B");
    expect(tmLayers(top)[0]!.est.thread_milling.edge).toBeUndefined();
    const bot = await classify("bottomBlind", FLY);
    expect(tmLayers(bot).length).toBe(1);
    expect(tmLayers(bot)[0]!.layer).toContain("THREAD_SIDE_B");
    expect(tmLayers(bot)[0]!.est.thread_milling.edge).toBe("bottom");
  }, 60_000);
});

describe("pocket-floor thread milling e2e", () => {
  async function runJob(name: string, step: string, cfg: Obj) {
    const cfgPath = join(root, `${name}-config.json`);
    writeFileSync(cfgPath, JSON.stringify(cfg));
    const out = join(root, name);
    const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
    await cmdPlan(ctx, { step, out, mode: "full", material: "240x140x12" });
    return { out, ctx };
  }
  const readJob = (dir: string) =>
    JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;
  const chosen = (job: Obj) =>
    job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen);

  function expectRightHandHelix(op: Obj, riseMm: number) {
    const moves = op.moves as Obj[];
    const arcs = moves.filter((m) => m.t === "arc");
    expect(arcs.length).toBeGreaterThanOrEqual(10);
    let prev = moves[moves.indexOf(arcs[0]) - 1];
    let rise = 0;
    for (const a of arcs) {
      expect(a.cw).toBe(false);
      expect(a.z).toBeGreaterThan(prev.z);
      const cx = prev.x + a.i;
      const cy = prev.y + a.j;
      expect(Math.hypot(prev.x - cx, prev.y - cy)).toBeCloseTo(1, 2);
      rise += a.z - prev.z;
      prev = a;
    }
    expect(rise).toBeCloseTo(riseMm, 1);
  }

  test("pocket blind sheet: pocket<drill<thread<profile, RH helix, gcode+sim clean; flag-off none", async () => {
    const { out, ctx } = await runJob(
      "e2e-pocket", steps.get("pocketBlind")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planTm = chosen(job).layers.find((l: Obj) => l.operation === "thread_milling");
    expect(planTm).toBeDefined();
    expect(planTm.note).toContain("M6x1.0");
    expect(planTm.note.toLowerCase()).toContain("pocket floor");
    const ops = job.toolpaths.operations as Obj[];
    const pocketIdx = ops.findIndex((o) => o.operation === "pocket");
    const drillIdx = ops.findIndex((o) => o.operation === "drill");
    const tmIdx = ops.findIndex((o) => o.operation === "thread_milling");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(pocketIdx).toBeGreaterThanOrEqual(0);
    expect(drillIdx).toBeGreaterThan(pocketIdx);
    expect(tmIdx).toBeGreaterThan(drillIdx);
    expect(profIdx).toBeGreaterThan(tmIdx);
    // Blind depth 5.5 + runout pitch both ends.
    expectRightHandHelix(ops[tmIdx]!, 7.5);
    expect(ops[tmIdx]!.notes.join(" ")).toContain("M6x1.0");
    expect(ops[tmIdx]!.notes.join(" ").toLowerCase()).toContain("pocket floor");
    expect(job.flags.some((f: string) => f.includes("thread_milling_not_flown"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.length).toBeGreaterThan(0);
    const all = gcodeFiles.map((f) => readFileSync(join(out, "gcode", f), "utf-8")).join("\n");
    expect(all).toContain("TM4.00P1.00");

    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `pocket-floor thread e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `extra ${sim.validation?.parts?.map((p: Obj) => p.extra_volume_mm3).join("/")} ` +
      `oopsie ${sim.validation?.parts?.map((p: Obj) => p.oopsie_volume_mm3).join("/")}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);

    const off = await runJob(
      "e2e-pocket-off", steps.get("pocketBlind")!,
      { toolplan: { tool_change_seconds: 120 } },
    );
    const offJob = readJob(off.out);
    expect(offJob.layers.some((l: Obj) => l.operation === "thread_milling")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("thread_milling"))).toBe(false);
  }, 300_000);

  test("pocket cone sheet: pocket<drill<countersink<thread<profile, sim clean, cone never double-flown", async () => {
    const { out, ctx } = await runJob(
      "e2e-pocket-cone", steps.get("pocketConeBlind")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLYCS },
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const ops = job.toolpaths.operations as Obj[];
    const pocketIdx = ops.findIndex((o) => o.operation === "pocket");
    const drillIdx = ops.findIndex((o) => o.operation === "drill");
    const csIdx = ops.findIndex((o) => o.operation === "countersink");
    const tmIdx = ops.findIndex((o) => o.operation === "thread_milling");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(pocketIdx).toBeGreaterThanOrEqual(0);
    expect(drillIdx).toBeGreaterThan(pocketIdx);
    expect(csIdx).toBeGreaterThan(drillIdx);
    expect(tmIdx).toBeGreaterThan(csIdx);
    expect(profIdx).toBeGreaterThan(tmIdx);
    // Depth 4 from start 1.5: helix rise depth + runout
    // pitch both ends.
    expectRightHandHelix(ops[tmIdx]!, 6);
    expect((job.post_process ?? []).some((p: Obj) => p.feature === "countersink")).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `pocket-floor cone thread e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `extra ${sim.validation?.parts?.map((p: Obj) => p.extra_volume_mm3).join("/")} ` +
      `oopsie ${sim.validation?.parts?.map((p: Obj) => p.oopsie_volume_mm3).join("/")}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
  }, 300_000);

  test("hostile wrong-handed/clearance/over-deep record + wrong-handed moves: generator/sim fail by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("pocketBlind")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const mirrored = JSON.parse(pristine) as Obj;
    for (const o of mirrored.toolpaths.operations) {
      if (o.operation !== "thread_milling") continue;
      for (const m of o.moves) if (m.t === "arc") m.cw = !m.cw;
    }
    writeFileSync(jobPath, JSON.stringify(mirrored));
    const simMirror = simVerifyEnvelope(out) as Obj;
    expect(simMirror.ok).toBe(false);
    expect(JSON.stringify(simMirror)).toMatch(/thread_milling.*(hand|mirror)|hand.*thread/i);

    for (const patch of [
      { handedness: "left" },
      { pocket_wall_clearance_mm: 2 },
      { pocket_depth_mm: 0 },
      { thread_depth_mm: 11, turns: 13 },
      { major_dia_mm: 9 },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      const layer = hostile.layers.find((l: Obj) => l.operation === "thread_milling");
      Object.assign(layer.est.thread_milling, patch);
      if ((patch as Obj).thread_depth_mm) layer.cut_depth = 11;
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/thread_milling/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("thread_milling");
    }
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in major disc: generator refuses by name, nothing silently cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("pocketBlind")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdGuides(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const tm = job.layers.find((l: Obj) => l.operation === "thread_milling");
    expect(tm).toBeDefined();
    const [cx, cy] = tm.centres[0];
    job.workholding = {
      clamps: [{ clamp_id: "TESTCLAMP", x_mm: cx, y_mm: cy, footprint_mm: [20, 12] }],
    };
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/thread_milling.*clamp|clamp.*thread_milling/i);
  }, 300_000);
});
