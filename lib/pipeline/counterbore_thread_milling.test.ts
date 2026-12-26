// v428counterborethread — counterbore-over-thread flown
// opt-in (Round 27 refill).
//
// Verify-first census on base v4 f0bd26b5 (probe,
// TMPDIR=tmp-scratch, node_modules copied arcengraving
// sibling, never bun install; raw-kernel plate
// 100x60x12, M6x1.0 tap-drill D5, counterbore D10):
// - topBlind (cbore depth 4 floor Z8, blind D5 to Z1):
//   DRILL_D10_D4 + PROFILE, tap hole HOLE NOT FROM TOP
//   internal no drill; fly => thread_milling_not_flown
//   "flat counterbore ... not flown from the top setup".
// - topThru (cbore floor Z8, D5 thru): DRILL_D10_D4 +
//   DRILL_D5_THRU (counterbore fixup rewrites tap hole
//   thru to Z12, floor lost); fly => not_flown cbore.
// - bottomBlind (cbore depth 4 from bottom floor Z4,
//   blind D5 Z4..11): PROFILE only, both holes HOLE
//   NOT FROM TOP; fly => not_flown bottom counterbore
//   ambiguity. bottomThru: DRILL_D5_D8 from top +
//   bottom cbore census; fly => not_flown ambiguity.
// - pocketCboreBlind/Thru (round pocket D40 floor Z8,
//   cbore D10 depth 2 floor Z6, D5 below): POCKET +
//   DRILL_D10_D2_START4, tap hole no drill (blind) /
//   blind_bottom census (thru); fly => not_flown
//   pocket-floor counterbore ambiguity.
// - bothCbore (D10 cbores both faces, D5 Z3..9): the
//   two cbore cylinders merge into one D10 thru census,
//   fly => not_flown intermediate (both-face unnamed).
// - nonCoax (cbore axis offset 1 mm): not_flown
//   intermediate, non-coaxiality unnamed.
// - narrowCbore D5.5 / shallow / neighbour / cbore+cone
//   / top-cbore+bottom-cone: all not_flown counterbore
//   or intermediate, binding reason unpriced.
//
// Slice shape (M2): opt-in only (existing thread_milling
// config, default off byte-identical, recorded config/
// crib thread mill only, tool data never invented).
// Counterbore measured from the solid (dia/depth/floor
// plane, coaxiality proven from hole centres, thread
// hole dia/start below the floor/depth): top counterbore
// (THREAD_CBORE, no edge, handedness right, opening_z =
// floor), bottom counterbore (THREAD_SIDE_B_CBORE,
// edge="bottom", side-B flip only, mirrored RH helix),
// pocket-floor counterbore (THREAD_POCKET_CBORE,
// edge="pocket_floor" after pocket). Record carries
// counterbore_dia_mm/counterbore_depth_mm; depths from
// the counterbore floor, layer start = opening offset
// (counterbore depth, + pocket depth), tool reach priced
// from the opening face through the counterbore, groove
// disc must clear the counterbore wall (dia >= major+1)
// or the tool cannot enter through the counterbore.
// Flown thread corrects the tap-hole census to a drill
// from the counterbore floor (side A internal drill
// START offset depending on the counterbore drill; side
// B census drill start_depth = counterbore depth) so
// counterbore < drill < thread < profile, counterbore
// never double-flown. Both-face counterbores, stepped
// counterbores, counterbore+cone, non-coaxial/merged
// opening, narrow counterbore, no tool, pitch mismatch,
// cannot-enter, reach short incl. counterbore depth,
// shallow blind, blind runout, neighbour/profile
// clearance: named not flown/ambiguous with binding
// reason + remedy, census stands, never guessed. No
// flip strips bottom counterbore thread + names hand
// tap, never side A. Hostile/wrong-handed/narrow-
// counterbore record refused by generator + sim by
// name; wrong-handed moves fail sim by name; clamp in
// major disc refuses. Sim declares exactly the validated
// helical groove from the measured record; undeclared
// overcut still gouge/oopsie. Plain/countersink/pocket-
// floor/bottom thread ownership unchanged, never
// double-flown.
//
// E2E LEGS: top counterbore blind sheet and bottom
// counterbore sheet (ready flip, side-B pocket/drill)
// plan->toolpaths->gcode verified->sim ok gouge 0
// failed_probes 0, counterbore<drill<thread<profile,
// RH helix proven; flag-off none; no-flip stripped.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/counterbore_thread_milling.test.ts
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
import { synthesizeSideB } from "./side_b.ts";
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
  root = mkdtempSync(join(SCRATCH, "cbore-thread-"));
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
  const pocket = () => cyl(50, 30, 8, 20, 5);
  const variants: Record<string, () => ShapeHandle> = {
    topBlind: () => cutAll([cyl(50, 30, 8, 5, 5), cyl(50, 30, 1, 2.5, 7)]),
    topThru: () => cutAll([cyl(50, 30, 8, 5, 5), cyl(50, 30, -1, 2.5, 9)]),
    bottomBlind: () => cutAll([cyl(50, 30, -1, 5, 5), cyl(50, 30, 4, 2.5, 7)]),
    bottomThru: () => cutAll([cyl(50, 30, -1, 5, 5), cyl(50, 30, 4, 2.5, 9)]),
    // Bottom cbore at (70,30) + bottom pocket (flip work).
    bottomCborePocket: () =>
      cutAll([
        cyl(70, 30, -1, 5, 5), cyl(70, 30, 4, 2.5, 7),
        box(20, 15, -1, 30, 30, 5),
      ]),
    pocketCboreBlind: () =>
      cutAll([pocket(), cyl(50, 30, 6, 5, 2), cyl(50, 30, 1, 2.5, 5)]),
    pocketCboreThru: () =>
      cutAll([pocket(), cyl(50, 30, 6, 5, 2), cyl(50, 30, -1, 2.5, 7)]),
    bothCbore: () =>
      cutAll([cyl(50, 30, 9, 5, 4), cyl(50, 30, -1, 5, 4), cyl(50, 30, 3, 2.5, 6)]),
    nonCoax: () => cutAll([cyl(51, 30, 8, 5, 5), cyl(50, 30, 1, 2.5, 7)]),
    narrowCbore: () => cutAll([cyl(50, 30, 8, 2.75, 5), cyl(50, 30, 1, 2.5, 7)]),
    shallowCbore: () => cutAll([cyl(50, 30, 8, 5, 5), cyl(50, 30, 5.5, 2.5, 2.5)]),
    neighbour: () =>
      cutAll([cyl(50, 30, 8, 5, 5), cyl(50, 30, 1, 2.5, 7), cyl(55.5, 30, 1, 2.5, 7)]),
    cboreCone: () =>
      cutAll([cyl(50, 30, 9, 5, 4), cone(50, 30, 7, 2.5, 4.5, 2), cyl(50, 30, 1, 2.5, 6)]),
    topCboreBottomCone: () =>
      cutAll([cyl(50, 30, 8, 5, 5), cyl(50, 30, -1, 2.5, 9), cone(50, 30, -1, 5.5, 2.5, 3)]),
    plainThru: () => cutAll([cyl(50, 30, -1, 2.5, 14)]),
    csinkThru: () =>
      cutAll([cyl(50, 30, -1, 2.5, 14), cone(50, 30, 10, 2.5, 5.5, 3)]),
    pocketFloorBlind: () => cutAll([pocket(), cyl(50, 30, 1, 2.5, 7)]),
    plain: () =>
      raw.translate(
        raw.makeBoxFromCorners({ x: 0, y: 0, z: 0 }, { x: 50, y: 40, z: 12 }),
        0, 0, 0,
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
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    );
  };
  for (const [sheet, part] of [
    ["sheetBottom", "bottomCborePocket"],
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

describe("counterbore thread milling detection", () => {
  test("default off: top/bottom/pocket counterbore byte-identical control, no thread naming", async () => {
    for (const name of ["topBlind", "topThru", "bottomBlind", "pocketCboreBlind"]) {
      const man = await classify(name);
      expect(tmLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("thread_milling"))).toBe(false);
    }
    const b = await classify("topBlind");
    expect(b.layers.map((l) => l.layer)).toEqual([
      "DRILL_D10.00_D4.00", "PROFILE_THRU",
    ]);
  }, 60_000);

  test("top blind opt-in: THREAD_CBORE measured from floor, drill corrected from floor", async () => {
    const man = await classify("topBlind", FLY);
    const tm = tmLayers(man);
    expect(tm.length).toBe(1);
    expect(tm[0]!.layer).toContain("THREAD_CBORE");
    expect(tm[0]!.layer).not.toContain("SIDE_B");
    expect(tm[0]!.centres).toEqual([[50, 30]]);
    expect(tm[0]!.start_depth).toBeCloseTo(4, 3);
    expect(tm[0]!.depends_on).toBe("DRILL_D10.00_D4.00");
    const rec = tm[0]!.est.thread_milling;
    expect(rec.edge).toBeUndefined();
    expect(rec.handedness).toBe("right");
    expect(rec.opening_z_mm).toBeCloseTo(8, 3);
    expect(rec.counterbore_dia_mm).toBeCloseTo(10, 3);
    expect(rec.counterbore_depth_mm).toBeCloseTo(4, 3);
    expect(rec.hole_kind).toBe("blind");
    expect(rec.hole_depth_mm).toBeCloseTo(7, 3);
    expect(rec.start_depth_mm).toBeCloseTo(0, 3);
    expect(rec.thread_depth_mm).toBeCloseTo(5.5, 3);
    expect(rec.turns).toBeCloseTo(7.5, 3);
    const flag = flagWith(man, "thread_milling_detected")!;
    expect(flag.toLowerCase()).toContain("counterbore");
    expect(flag).toContain("M6x1.0");
    // Counterbore drill stands once, tap drill from floor.
    expect(man.layers.filter((l) => l.layer === "DRILL_D10.00_D4.00").length).toBe(1);
    expect(man.layers.some((l) => l.layer === "DRILL_D5.00_D7.00_START4.00")).toBe(true);
    expect(man.flags.some((f) => f.includes("HOLE NOT FROM TOP"))).toBe(false);
    expect(flagWith(man, "thread_milling_not_flown")).toBeUndefined();
  }, 60_000);

  test("top thru opt-in: thru from counterbore floor, never full-thickness thread", async () => {
    const man = await classify("topThru", FLY);
    const tm = tmLayers(man);
    expect(tm.length).toBe(1);
    expect(tm[0]!.layer).toContain("THREAD_CBORE");
    const rec = tm[0]!.est.thread_milling;
    expect(rec.hole_kind).toBe("thru");
    expect(rec.hole_depth_mm).toBeCloseTo(8, 3);
    expect(rec.thread_depth_mm).toBeCloseTo(8, 3);
    expect(man.layers.some((l) => l.layer === "DRILL_D5.00_D8.00_START4.00")).toBe(true);
    expect(man.layers.some((l) => l.layer === "DRILL_D5.00_THRU")).toBe(false);
  }, 60_000);

  test("bottom blind/thru opt-in: SIDE_B_CBORE measured, census drill from floor", async () => {
    const man = await classify("bottomBlind", FLY);
    const tm = tmLayers(man);
    expect(tm.length).toBe(1);
    expect(tm[0]!.layer).toContain("THREAD_SIDE_B_CBORE");
    expect(tm[0]!.start_depth).toBeCloseTo(4, 3);
    const rec = tm[0]!.est.thread_milling;
    expect(rec.edge).toBe("bottom");
    expect(rec.handedness).toBe("right");
    expect(rec.opening_z_mm).toBeCloseTo(4, 3);
    expect(rec.counterbore_dia_mm).toBeCloseTo(10, 3);
    expect(rec.counterbore_depth_mm).toBeCloseTo(4, 3);
    expect(rec.hole_kind).toBe("blind");
    expect(rec.hole_depth_mm).toBeCloseTo(7, 3);
    expect(rec.thread_depth_mm).toBeCloseTo(5.5, 3);
    expect(flagWith(man, "thread_milling_detected")!.toLowerCase())
      .toContain("counterbore");
    const census = (man.bottom_features ?? []).filter((f: Obj) => f.type === "drill");
    expect(census.some((f: Obj) => f.dia_mm === 10 && f.depth_mm === 4)).toBe(true);
    expect(census.some((f: Obj) =>
      f.dia_mm === 5 && f.depth_mm === 7 && f.start_depth_mm === 4)).toBe(true);
    expect(man.layers.some((l) => l.operation === "drill")).toBe(false);

    const thru = await classify("bottomThru", FLY);
    const tmT = tmLayers(thru);
    expect(tmT.length).toBe(1);
    expect(tmT[0]!.layer).toContain("THREAD_SIDE_B_CBORE");
    expect(tmT[0]!.est.thread_milling.hole_kind).toBe("thru");
    expect(tmT[0]!.est.thread_milling.hole_depth_mm).toBeCloseTo(8, 3);
    expect(tmT[0]!.est.thread_milling.thread_depth_mm).toBeCloseTo(8, 3);
    expect(thru.layers.some((l) => l.operation === "drill")).toBe(false);
  }, 60_000);

  test("pocket counterbore blind/thru: POCKET_CBORE after pocket, drill from cbore floor", async () => {
    const man = await classify("pocketCboreBlind", FLY);
    const tm = tmLayers(man);
    expect(tm.length).toBe(1);
    expect(tm[0]!.layer).toContain("THREAD_POCKET_CBORE");
    expect(tm[0]!.start_depth).toBeCloseTo(6, 3);
    const rec = tm[0]!.est.thread_milling;
    expect(rec.edge).toBe("pocket_floor");
    expect(rec.opening_z_mm).toBeCloseTo(6, 3);
    expect(rec.pocket_depth_mm).toBeCloseTo(4, 3);
    expect(rec.counterbore_dia_mm).toBeCloseTo(10, 3);
    expect(rec.counterbore_depth_mm).toBeCloseTo(2, 3);
    expect(rec.hole_kind).toBe("blind");
    expect(rec.hole_depth_mm).toBeCloseTo(5, 3);
    expect(rec.thread_depth_mm).toBeCloseTo(3.5, 3);
    expect(man.layers.some((l) => l.layer === "DRILL_D10.00_D2.00_START4.00")).toBe(true);
    expect(man.layers.some((l) => l.layer === "DRILL_D5.00_D5.00_START6.00")).toBe(true);
    expect(man.flags.some((f) => f.includes("HOLE NOT FROM TOP"))).toBe(false);

    const thru = await classify("pocketCboreThru", FLY);
    const tmT = tmLayers(thru);
    expect(tmT.length).toBe(1);
    expect(tmT[0]!.layer).toContain("THREAD_POCKET_CBORE");
    expect(tmT[0]!.est.thread_milling.hole_kind).toBe("thru");
    expect(tmT[0]!.est.thread_milling.hole_depth_mm).toBeCloseTo(6, 3);
    expect(tmT[0]!.est.thread_milling.thread_depth_mm).toBeCloseTo(6, 3);
  }, 60_000);

  test("hostile classify: no tool/pitch/enter/reach/narrow/shallow/runout/neighbour/both/non-coax/cone named, never flown", async () => {
    const cases: [string, Obj, RegExp][] = [
      ["topBlind", { thread_milling: { fly: true, thread: "M6x1.0" } }, /tool|crib/],
      ["topBlind", {
        thread_milling: {
          fly: true, thread: "M6x1.0",
          tool_dia_mm: 4, tool_pitch_mm: 1.25, tool_reach_mm: 16,
        },
      }, /pitch/],
      ["topBlind", {
        thread_milling: {
          fly: true, thread: "M6x1.0",
          tool_dia_mm: 5.5, tool_pitch_mm: 1, tool_reach_mm: 16,
        },
      }, /enter|dia/],
      // Reach 10 covers envelope from floor (6.5) but
      // not through the counterbore from top (10.5).
      ["topBlind", {
        thread_milling: {
          fly: true, thread: "M6x1.0",
          tool_dia_mm: 4, tool_pitch_mm: 1, tool_reach_mm: 10,
        },
      }, /reach/],
      ["narrowCbore", FLY, /counterbore.*(enter|clear|major)|enter.*counterbore/],
      ["shallowCbore", FLY, /shallow|depth/],
      ["topBlind", {
        thread_milling: {
          fly: true, thread: "M6x1.0", thread_depth_mm: 6.5,
          tool_dia_mm: 4, tool_pitch_mm: 1, tool_reach_mm: 16,
        },
      }, /clearance|runout|blind/],
      ["neighbour", FLY, /neighbour|clearance/],
      ["bothCbore", FLY, /both|ambiguous/],
      ["nonCoax", FLY, /non-coaxial|coaxial|merged|ambiguous/],
      ["cboreCone", FLYCS, /counterbore.*(cone|countersink)|ambiguous|both/],
      ["topCboreBottomCone", FLYCS, /both|ambiguous|counterbore/],
    ];
    for (const [name, cfg, re] of cases) {
      const man = await classify(name, cfg);
      expect(tmLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        (f.includes("thread_milling_not_flown") ||
          f.includes("thread_milling_ambiguous")) &&
        re.test(f.toLowerCase()));
      expect(flag).toBeDefined();
      expect(flag!.toLowerCase())
        .toMatch(/hand tap|remedy|deepen|move|name|record|remodel|enlarge/);
    }
  }, 180_000);

  test("plain/countersink/pocket-floor controls unchanged, never double-flown", async () => {
    const plain = await classify("plainThru", FLY);
    expect(tmLayers(plain).length).toBe(1);
    expect(tmLayers(plain)[0]!.layer).not.toContain("CBORE");
    expect(tmLayers(plain)[0]!.est.thread_milling.counterbore_dia_mm).toBeUndefined();
    const cs = await classify("csinkThru", FLYCS);
    expect(tmLayers(cs).length).toBe(1);
    expect(tmLayers(cs)[0]!.layer).not.toContain("CBORE");
    expect(tmLayers(cs)[0]!.est.thread_milling.countersink_top_dia_mm).toBeDefined();
    const pf = await classify("pocketFloorBlind", FLY);
    expect(tmLayers(pf).length).toBe(1);
    expect(tmLayers(pf)[0]!.layer).toContain("THREAD_POCKET");
    expect(tmLayers(pf)[0]!.layer).not.toContain("CBORE");
    expect(tmLayers(pf)[0]!.est.thread_milling.counterbore_dia_mm).toBeUndefined();
  }, 60_000);
});

describe("counterbore thread milling e2e", () => {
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

  test("top counterbore sheet: counterbore<drill<thread<profile, RH helix, gcode+sim clean; flag-off none", async () => {
    const { out, ctx } = await runJob(
      "e2e-top", steps.get("topBlind")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "240x140x12",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planTm = chosen(job).layers.find((l: Obj) => l.operation === "thread_milling");
    expect(planTm).toBeDefined();
    expect(planTm.note).toContain("M6x1.0");
    expect(planTm.note.toLowerCase()).toContain("counterbore");
    const ops = job.toolpaths.operations as Obj[];
    const cboreIdx = ops.findIndex((o) => o.layer.includes("DRILL_D10"));
    const drillIdx = ops.findIndex((o) => o.layer.includes("DRILL_D5"));
    const tmIdx = ops.findIndex((o) => o.operation === "thread_milling");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(cboreIdx).toBeGreaterThanOrEqual(0);
    expect(drillIdx).toBeGreaterThan(cboreIdx);
    expect(tmIdx).toBeGreaterThan(drillIdx);
    expect(profIdx).toBeGreaterThan(tmIdx);
    expect(ops.filter((o) => o.layer.includes("DRILL_D10")).length).toBe(1);
    expectRightHandHelix(ops[tmIdx]!, 7.5);
    expect(ops[tmIdx]!.notes.join(" ").toLowerCase()).toContain("counterbore");
    expect(job.flags.some((f: string) => f.includes("thread_milling_not_flown"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    const all = gcodeFiles.map((f) => readFileSync(join(out, "gcode", f), "utf-8")).join("\n");
    expect(all).toContain("TM4.00P1.00");
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `counterbore thread e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `extra ${sim.validation?.parts?.map((p: Obj) => p.extra_volume_mm3).join("/")} ` +
      `oopsie ${sim.validation?.parts?.map((p: Obj) => p.oopsie_volume_mm3).join("/")}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);

    const off = await runJob(
      "e2e-top-off", steps.get("topBlind")!,
      { toolplan: { tool_change_seconds: 120 } },
      "240x140x12",
    );
    const offJob = readJob(off.out);
    expect(offJob.layers.some((l: Obj) => l.operation === "thread_milling")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("thread_milling"))).toBe(false);
  }, 300_000);

  test("bottom counterbore sheet: side-B counterbore<drill<thread<profile, RH helix, sim clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "240x140x12",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planTm = chosen(job).layers.find((l: Obj) => l.operation === "thread_milling");
    expect(planTm).toBeDefined();
    expect(planTm.side).toBe("B");
    expect(planTm.note.toLowerCase()).toContain("counterbore");
    const ops = job.toolpaths.operations as Obj[];
    const cboreIdx = ops.findIndex((o) =>
      o.layer.includes("SIDE_B_DRILL_D10") || o.layer.includes("DRILL_D10"));
    const drillIdx = ops.findIndex((o) =>
      o.layer.includes("SIDE_B_DRILL_D5") || o.layer.includes("DRILL_D5"));
    const tmIdx = ops.findIndex((o) => o.operation === "thread_milling");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planTm.layer.split("__")[0]),
    );
    expect(cboreIdx).toBeGreaterThanOrEqual(0);
    expect(drillIdx).toBeGreaterThan(cboreIdx);
    expect(tmIdx).toBeGreaterThan(drillIdx);
    expect(ops[tmIdx]!.side).toBe("B");
    expect(profIdx).toBeGreaterThan(tmIdx);
    expectRightHandHelix(ops[tmIdx]!, 7.5);
    expect(job.flags.some((f: string) => f.includes("thread_milling_not_flown"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    const sideB = gcodeFiles.find((f) => f.includes("side-b"));
    const sideA = gcodeFiles.find((f) => f.includes("side-a"));
    expect(sideA).toBeDefined();
    expect(sideB).toBeDefined();
    expect(readFileSync(join(out, "gcode", sideB!), "utf-8")).toContain("TM4.00P1.00");
    expect(readFileSync(join(out, "gcode", sideA!), "utf-8")).not.toContain("TM4.00P1.00");
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `bottom counterbore thread e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} side_b ${(sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict} ` +
      `extra ${sim.validation?.parts?.map((p: Obj) => p.extra_volume_mm3).join("/")} ` +
      `oopsie ${sim.validation?.parts?.map((p: Obj) => p.oopsie_volume_mm3).join("/")}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect((sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict).toBe("pass");
  }, 300_000);

  test("hostile no flip: bottom counterbore thread stripped + named hand tap, never side A", () => {
    // Synthesis unit: a bottom counterbore thread layer
    // with no census/flip setup strips + names hand tap
    // (a real bottom-cbore part censuses its drills, so
    // its sheet flip is ready and it flies side B — the
    // e2e leg above; this is the no-flip disposition).
    const rec: Obj = {
      thread: "M6x1.0", major_dia_mm: 6, pitch_mm: 1, minor_dia_mm: 5,
      hole_dia_mm: 5, hole_kind: "blind", hole_depth_mm: 7,
      start_depth_mm: 0, thread_depth_mm: 5.5, turns: 7.5,
      tool_dia_mm: 4, tool_pitch_mm: 1, tool_reach_mm: 16,
      tool_source: "config", edge: "bottom", handedness: "right",
      opening_z_mm: 4, counterbore_dia_mm: 10, counterbore_depth_mm: 4,
    };
    const job: Obj = {
      layers: [{
        layer: "P01__THREAD_SIDE_B_CBORE_M6X1.0_BLIND7.00_D5.50_START4.00",
        part: "P01", operation: "thread_milling",
        start_depth: 4, cut_depth: 5.5, segment_count: 1,
        centres: [[50, 30]], diameter: 6,
        est: { bbox_mm: [47, 27, 53, 33], thread_milling: rec },
      }],
      parts: [{ name: "P01", bottom_features: [] }],
      layout: [{ name: "P01", sheet: 0 }],
      flags: [], post_process: [],
    };
    const plan: Obj = {
      tools: [{
        id: "TM4.00P1.00", kind: "thread-mill", dia_mm: 4, pitch_mm: 1,
        reach_mm: 16, name: "TM", feed_mm_s: 30, plunge_mm_s: 10,
        spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 5, tool_number: 2,
      }],
      layers: [{
        layer: job.layers[0].layer, operation: "thread_milling",
        kind: "thread-mill", tool_id: "TM4.00P1.00", seconds: 10,
        allowance_mm: 0, overcut_mm_per_side: 0, tabs: null, note: "",
      }],
      cutting_seconds: 10, tool_changes: 0, change_seconds: 0,
      tool_change_seconds: 300,
    };
    synthesizeSideB(job as never, [plan as never]);
    expect(job.layers.some((l: Obj) => l.operation === "thread_milling")).toBe(false);
    expect(plan.layers.some((l: Obj) => l.operation === "thread_milling")).toBe(false);
    const flag = job.flags.find((f: string) => f.includes("thread_milling_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    expect(flag!.toLowerCase()).toContain("hand tap");
  });

  test("hostile wrong-handed/narrow-cbore/over-deep record + wrong-handed moves: generator/sim fail by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("topBlind")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "240x140x12",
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
      { counterbore_dia_mm: 5.5 },
      { counterbore_depth_mm: 0 },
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
      "e2e-clamp", steps.get("topBlind")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "240x140x12",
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
