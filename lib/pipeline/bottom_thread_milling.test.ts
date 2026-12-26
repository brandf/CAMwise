// v428bottomthreadmilling — bottom internal thread
// milling flown side-B opt-in (Round 25 refill).
//
// Verify-first census on base v4 048f033a (probe,
// TMPDIR=tmp-scratch, node_modules copied
// bottomcountersink sibling, never bun install;
// raw-kernel plate 100x60x12, M6x1.0 tap-drill D5):
// - bottomBlindPocket (blind D5 depth 9 from bottom +
//   bottom pocket): PROFILE only; fly =>
//   thread_milling_not_flown "opens on the bottom face
//   — thread milling flies from the top setup only
//   (side-B thread milling is not flown)", HOLE NOT
//   FROM TOP + bottom drill census stand — even though
//   the flip setup exposes that face.
// - bottomThruCone (D5 thru, bottom cone D9 depth 2):
//   hole censuses blind_top D10; fly => TOP blind
//   THREAD depth 8.50 ignoring the bottom cone;
//   fly+countersink => COUNTERSINK_SIDE_B proposed +
//   top thread stands (wrong-side thread, cone/thread
//   split across setups, no bottom_features so the
//   countersink strips at plan).
// - bottomCbore (D10 counterbore depth 3 at bottom
//   over D5): fly => TOP blind THREAD depth 7.50, the
//   counterbore-over-thread ambiguity unnamed.
// - bottomPocketFloorHole (D5 opening in bottom pocket
//   floor): thread_milling_not_flown intermediate face.
// - bottomShallow (blind D5 depth 3): not_flown bottom
//   (depth never priced).
// - topThru control: top THREAD depth 12 unchanged.
//
// Slice shape (M2): opt-in only (existing thread_milling
// config, default off byte-identical, recorded config/
// crib thread mill only, tool data never invented).
// Bottom-opening tap-drill hole measured from the solid
// (blind_bottom, or thru/blind under a measured bottom
// countersink cone — thread starts where the cone dia
// reaches the major, cone flown by its own side-B layer,
// never double-flown) -> THREAD_SIDE_B layer
// (est.thread_milling.edge="bottom", handedness="right")
// flown by plan synthesis ONLY in a ready flip setup
// with flown side-B work, after side-B drill/countersink,
// before side-B profile, mirrored through the flip datum
// with right-hand helix in machine coordinates (CCW
// rising toward the opening; the pre-mirror build is CW
// so the mirror lands RH, never a left-hand thread).
// No flip / no flown side-B work / registration-hole in
// major disc / tab-band edge collision strips +
// thread_milling_not_flown named with remedy (hand tap),
// never side A. No tool, pitch mismatch, cannot-enter,
// reach short, shallow blind, blind runout clearance,
// bottom counterbore-over-thread, pocket-floor opening,
// both-face countersinks, profile-edge/neighbour
// clearance: named not flown/ambiguous, drill census
// stands, never guessed, never top-flown. Hostile
// over-deep/over-wide/wrong-handed record refused by
// generator + sim by name; wrongly-mirrored (CW rising)
// moves fail sim by name. Sim declares exactly the
// validated helical groove envelope in both frames;
// undeclared overcut still gouge/oopsie. Top-face thread
// milling unchanged, never double-flown.
//
// E2E LEGS: bottom sheet (side-B pocket/drill, then
// thread side B, then side-B profile) + thru+cone sheet
// (drill A, countersink B, thread B, profile B)
// plan->toolpaths->gcode both setups verified -> sim ok
// gouge 0 failed_probes 0 side_b pass, RH helix proven;
// no-flip hostile stripped+named, no thread cut;
// flag-off byte-identical; top control unchanged.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/bottom_thread_milling.test.ts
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
  root = mkdtempSync(join(SCRATCH, "bottomthread-"));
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
  const variants: Record<string, () => ShapeHandle> = {
    // Blind D5 depth 9 from bottom at (70,30) + bottom
    // pocket x20..50 depth 4 (flown side-B work).
    bottomBlindPocket: () =>
      cutAll([cyl(70, 30, -1, 2.5, 10), box(20, 15, -1, 30, 30, 5)]),
    bottomBlind: () => cutAll([cyl(50, 30, -1, 2.5, 10)]),
    // Blind D5 depth 9 under bottom cone D9 depth 2.
    bottomBlindCone: () =>
      cutAll([cyl(50, 30, -1, 2.5, 10), cone(50, 30, -1, 5.5, 2.5, 3)]),
    // D5 thru under bottom cone D9 depth 2.
    bottomThruCone: () =>
      cutAll([cyl(50, 30, -1, 2.5, 14), cone(50, 30, -1, 5.5, 2.5, 3)]),
    // Thru+cone at (70,30) + bottom pocket (flip work).
    bottomThruConePocket: () =>
      cutAll([
        cyl(70, 30, -1, 2.5, 14), cone(70, 30, -1, 5.5, 2.5, 3),
        box(20, 15, -1, 30, 30, 5),
      ]),
    // D10 counterbore depth 3 at bottom over D5.
    bottomCbore: () => cutAll([cyl(50, 30, -1, 2.5, 14), cyl(50, 30, -1, 5, 4)]),
    // D5 opening in bottom pocket floor Z4, depth 5 up.
    bottomPocketFloorHole: () =>
      cutAll([box(20, 15, -1, 30, 30, 5), cyl(35, 30, 4, 2.5, 5)]),
    bottomShallow: () => cutAll([cyl(50, 30, -1, 2.5, 4)]),
    // Cones on both faces of a thru D5.
    bothCones: () =>
      cutAll([
        cyl(50, 30, -1, 2.5, 14), cone(50, 30, -1, 5.5, 2.5, 3),
        cone(50, 30, 10, 2.5, 5.5, 3),
      ]),
    // Bottom blind D5 2.8 mm from the west edge.
    bottomEdge: () => cutAll([cyl(2.8, 30, -1, 2.5, 10)]),
    topThru: () => cutAll([cyl(50, 30, -1, 2.5, 14)]),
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
    ["sheetBottom", "bottomBlindPocket"],
    ["sheetThruCone", "bottomThruConePocket"],
    ["sheetNoFlip", "bottomThruCone"],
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

describe("bottom thread milling detection", () => {
  test("default off: bottom blind + thru-cone byte-identical control, no thread naming", async () => {
    const b = await classify("bottomBlindPocket");
    expect(tmLayers(b)).toEqual([]);
    expect(b.flags.some((f) => f.includes("thread_milling"))).toBe(false);
    expect(b.layers.map((l) => l.layer)).toEqual(["PROFILE_THRU"]);
    const t = await classify("bottomThruCone");
    expect(tmLayers(t)).toEqual([]);
    expect(t.flags.some((f) => f.includes("thread_milling"))).toBe(false);
    expect(t.post_process.some((p) => p.feature === "countersink")).toBe(true);
  }, 60_000);

  test("bottom blind opt-in: SIDE_B layer measured RH, drill census stands", async () => {
    const man = await classify("bottomBlindPocket", FLY);
    const tm = tmLayers(man);
    expect(tm.length).toBe(1);
    expect(tm[0]!.layer).toContain("THREAD_SIDE_B");
    expect(tm[0]!.centres).toEqual([[70, 30]]);
    const rec = tm[0]!.est.thread_milling;
    expect(rec.edge).toBe("bottom");
    expect(rec.handedness).toBe("right");
    expect(rec.hole_kind).toBe("blind");
    expect(rec.hole_depth_mm).toBeCloseTo(9, 3);
    expect(rec.start_depth_mm).toBeCloseTo(0, 3);
    expect(rec.thread_depth_mm).toBeCloseTo(7.5, 3);
    expect(rec.turns).toBeCloseTo(9.5, 3);
    const flag = flagWith(man, "thread_milling_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
    expect(flag).toContain("M6x1.0");
    // The tap hole still drills on side B (census stands).
    expect((man.bottom_features ?? []).some(
      (f: Obj) => f.type === "drill" && f.dia_mm === 5,
    )).toBe(true);
    expect(flagWith(man, "thread_milling_not_flown")).toBeUndefined();
  }, 60_000);

  test("bottom thru+cone: thread side-B from cone, cone own layer, never top", async () => {
    const man = await classify("bottomThruCone", FLYCS);
    const tm = tmLayers(man);
    expect(tm.length).toBe(1);
    expect(tm[0]!.layer).toContain("THREAD_SIDE_B");
    const rec = tm[0]!.est.thread_milling;
    expect(rec.edge).toBe("bottom");
    expect(rec.hole_kind).toBe("thru");
    expect(rec.hole_depth_mm).toBeCloseTo(12, 3);
    // Cone D9 depth 2 at 90 deg reaches major D6 at
    // depth 1.5 from the bottom face.
    expect(rec.start_depth_mm).toBeCloseTo(1.5, 2);
    expect(rec.thread_depth_mm).toBeCloseTo(10.5, 2);
    expect(rec.countersink_top_dia_mm).toBeCloseTo(9, 2);
    expect(man.layers.filter((l) => l.operation === "countersink").length).toBe(1);
    expect(flagWith(man, "thread_milling_detected")!.toLowerCase())
      .toContain("countersink");
    // Without countersink fly the cone is still measured
    // and the thread still owns the bottom opening; the
    // cone post entry stands.
    const noCs = await classify("bottomThruCone", FLY);
    expect(tmLayers(noCs).length).toBe(1);
    expect(tmLayers(noCs)[0]!.layer).toContain("SIDE_B");
    expect(noCs.post_process.some((p) => p.feature === "countersink")).toBe(true);
  }, 60_000);

  test("bottom blind+cone: start below cone, runout clearance above ceiling", async () => {
    const man = await classify("bottomBlindCone", FLYCS);
    const tm = tmLayers(man);
    expect(tm.length).toBe(1);
    const rec = tm[0]!.est.thread_milling;
    expect(rec.hole_kind).toBe("blind");
    expect(rec.hole_depth_mm).toBeCloseTo(9, 3);
    expect(rec.start_depth_mm).toBeCloseTo(1.5, 2);
    expect(rec.thread_depth_mm).toBeCloseTo(6, 2);
    expect(rec.start_depth_mm + rec.thread_depth_mm + rec.pitch_mm)
      .toBeLessThan(rec.hole_depth_mm);
  }, 60_000);

  test("hostile classify: no tool/pitch/reach/shallow/both-cones/edge named, never top-flown", async () => {
    const cases: [string, Obj, RegExp][] = [
      ["bottomBlind", { thread_milling: { fly: true, thread: "M6x1.0" } }, /tool|crib/],
      ["bottomBlind", {
        thread_milling: {
          fly: true, thread: "M6x1.0",
          tool_dia_mm: 4, tool_pitch_mm: 1.25, tool_reach_mm: 16,
        },
      }, /pitch/],
      ["bottomBlind", {
        thread_milling: {
          fly: true, thread: "M6x1.0",
          tool_dia_mm: 4, tool_pitch_mm: 1, tool_reach_mm: 8,
        },
      }, /reach/],
      ["bottomShallow", FLY, /shallow|depth/],
      ["bothCones", FLYCS, /both|ambiguous/],
      ["bottomEdge", FLY, /edge|clearance|profile/],
    ];
    for (const [name, cfg, re] of cases) {
      const man = await classify(name, cfg);
      expect(tmLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("thread_milling_not_flown") ||
        f.includes("thread_milling_ambiguous"));
      expect(flag).toBeDefined();
      expect(flag!.toLowerCase()).toMatch(re);
      expect(flag!.toLowerCase()).toMatch(/hand tap|remedy|deepen|move|name|record|remodel/);
    }
  }, 180_000);

  test("bottom counterbore flies side-B from counterbore floor (v428counterborethread)", async () => {
    const man = await classify("bottomCbore", FLY);
    const tm = tmLayers(man);
    expect(tm.length).toBe(1);
    expect(tm[0]!.layer).toContain("THREAD_SIDE_B_CBORE");
    expect(tm[0]!.est.thread_milling.counterbore_dia_mm).toBeCloseTo(10, 3);
    expect(tm[0]!.est.thread_milling.counterbore_depth_mm).toBeCloseTo(3, 3);
  }, 60_000);

  test("bottom pocket-floor hole flies side-B pocket (v428bottompocketthread)", async () => {
    const man = await classify("bottomPocketFloorHole", FLY);
    const tm = tmLayers(man);
    expect(tm.length).toBe(1);
    expect(tm[0]!.layer).toContain("THREAD_SIDE_B_POCKET");
    expect(tm[0]!.layer).not.toContain("CBORE");
    const rec = tm[0]!.est.thread_milling;
    expect(rec.edge).toBe("bottom_pocket_floor");
    expect(rec.handedness).toBe("right");
    expect(rec.opening_z_mm).toBeCloseTo(4, 3);
    expect(rec.pocket_depth_mm).toBeCloseTo(4, 3);
    expect(rec.pocket_wall_clearance_mm).toBeCloseTo(15, 3);
    expect(rec.hole_kind).toBe("blind");
    expect(rec.hole_depth_mm).toBeCloseTo(5, 3);
    expect(rec.thread_depth_mm).toBeCloseTo(3.5, 2);
    expect(rec.counterbore_dia_mm).toBeUndefined();
  }, 60_000);

  test("top control unchanged: plain thru flies top, no edge record", async () => {
    const man = await classify("topThru", FLY);
    const tm = tmLayers(man);
    expect(tm.length).toBe(1);
    expect(tm[0]!.layer).not.toContain("SIDE_B");
    expect(tm[0]!.est.thread_milling.edge).toBeUndefined();
    expect(tm[0]!.est.thread_milling.thread_depth_mm).toBeCloseTo(12, 3);
  }, 60_000);
});

describe("bottom thread synthesis hostile (unit)", () => {
  function synthetic(
    hole: [number, number], centre: [number, number] = [70, 30],
    recPatch: Obj = {},
  ) {
    const rec: Obj = {
      thread: "M6x1.0", major_dia_mm: 6, pitch_mm: 1, minor_dia_mm: 5,
      hole_dia_mm: 5, hole_kind: "blind", hole_depth_mm: 9,
      start_depth_mm: 0, thread_depth_mm: 7.5, turns: 9.5,
      tool_dia_mm: 4, tool_pitch_mm: 1, tool_reach_mm: 16,
      tool_source: "config", edge: "bottom", handedness: "right",
      opening_z_mm: 0, ...recPatch,
    };
    const job: Obj = {
      layers: [
        {
          layer: "P01__PROFILE_THRU", part: "P01", operation: "profile",
          start_depth: 0, cut_depth: 12, segment_count: 4,
          est: { bbox_mm: [10, 10, 110, 70] },
        },
        {
          layer: "P01__THREAD_SIDE_B_M6X1.0_BLIND9.00_D7.50",
          part: "P01", operation: "thread_milling",
          start_depth: rec.start_depth_mm, cut_depth: rec.thread_depth_mm,
          segment_count: 1, centres: [centre], diameter: 6,
          est: {
            bbox_mm: [centre[0] - 3, centre[1] - 3, centre[0] + 3, centre[1] + 3],
            thread_milling: rec,
          },
        },
      ],
      parts: [{
        name: "P01",
        bottom_features: [{
          type: "pocket", side: "bottom",
          footprint_mm: [30, 25, 60, 55], depth_mm: 4,
          floor_z_mm: 4, area_mm2: 900,
        }],
      }],
      layout: [{ name: "P01", sheet: 0 }],
      flags: [],
      post_process: [],
      flip_registration: {
        sheets: [{
          sheet: 0, status: "ready", thickness_mm: 12,
          registration_holes: [
            { x_mm: hole[0], y_mm: hole[1], diameter_mm: 6 },
            { x_mm: 220, y_mm: 120, diameter_mm: 6 },
          ],
        }],
      },
    };
    const plan: Obj = {
      tools: [{
        id: "EM6.35", kind: "endmill", dia_mm: 6.35, name: "EM",
        feed_mm_s: 20, plunge_mm_s: 5, spindle_rpm: 20000,
        stepdown_mm: 3, stepover_mm: 2.54, tool_number: 1,
      }, {
        id: "TM4.00P1.00", kind: "thread-mill", dia_mm: 4, pitch_mm: 1,
        reach_mm: 16, name: "TM", feed_mm_s: 30, plunge_mm_s: 10,
        spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 5, tool_number: 2,
      }],
      layers: [
        {
          layer: job.layers[1].layer, operation: "thread_milling",
          kind: "thread-mill", tool_id: "TM4.00P1.00", seconds: 10,
          allowance_mm: 0, overcut_mm_per_side: 0, tabs: null, note: "",
        },
        {
          layer: "P01__PROFILE_THRU", operation: "profile", kind: "endmill",
          tool_id: "EM6.35", seconds: 60, allowance_mm: 0,
          overcut_mm_per_side: 0,
          tabs: { count: 4, length_mm: 10, thickness_mm: 3 }, note: "",
        },
      ],
      cutting_seconds: 70, tool_changes: 1, change_seconds: 300,
      tool_change_seconds: 300,
    };
    return { job, plan };
  }

  test("registration hole inside major disc: stripped + named hand tap, pocket still flies", () => {
    const { job, plan } = synthetic([72, 30]);
    synthesizeSideB(job as never, [plan as never]);
    expect(job.layers.some((l: Obj) => l.operation === "thread_milling")).toBe(false);
    expect(plan.layers.some((l: Obj) => l.operation === "thread_milling")).toBe(false);
    const flag = job.flags.find((f: string) => f.includes("thread_milling_not_flown"));
    expect(flag).toBeDefined();
    expect(flag).toContain("registration hole");
    expect(flag.toLowerCase()).toContain("hand tap");
    expect(plan.layers.some((l: Obj) => l.layer.includes("SIDE_B_POCKET"))).toBe(true);
  });

  test("major disc at profile edge past tab band: stripped + named; clear flies side B", () => {
    const tab = synthetic([5, 5], [108, 30]);
    synthesizeSideB(tab.job as never, [tab.plan as never]);
    expect(tab.job.layers.some((l: Obj) => l.operation === "thread_milling")).toBe(false);
    expect(tab.job.flags.some((f: string) =>
      f.includes("thread_milling_not_flown") && f.includes("tab"))).toBe(true);

    const ok = synthetic([5, 5]);
    synthesizeSideB(ok.job as never, [ok.plan as never]);
    const planTm = ok.plan.layers.find((l: Obj) => l.operation === "thread_milling");
    expect(planTm).toBeDefined();
    expect(planTm.side).toBe("B");
    const pocketIdx = ok.plan.layers.findIndex((l: Obj) => l.layer.includes("SIDE_B_POCKET"));
    const profIdx = ok.plan.layers.findIndex((l: Obj) => l.operation === "profile");
    expect(pocketIdx).toBeGreaterThanOrEqual(0);
    expect(pocketIdx).toBeLessThan(ok.plan.layers.indexOf(planTm));
    expect(ok.plan.layers.indexOf(planTm)).toBeLessThan(profIdx);
    expect(ok.job.flags.some((f: string) =>
      f.includes("SIDE-B THREAD") && f.includes("M6x1.0"))).toBe(true);
  });

  test("wrong-handed / over-deep record: stripped + named at synthesis, never flown", () => {
    for (const patch of [
      { handedness: "left" },
      { thread_depth_mm: 11, turns: 13 },
      { major_dia_mm: 9 },
    ]) {
      const { job, plan } = synthetic([5, 5], [70, 30], patch);
      synthesizeSideB(job as never, [plan as never]);
      expect(job.layers.some((l: Obj) => l.operation === "thread_milling")).toBe(false);
      expect(job.flags.some((f: string) =>
        f.includes("thread_milling_not_flown"))).toBe(true);
    }
  });
});

describe("bottom thread milling e2e", () => {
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
      // Machine frame: CCW (cw=false) rising toward the
      // opening is a right-hand internal thread; CW
      // rising would cut a left-hand thread.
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

  test("bottom sheet: side-B pocket/drill < thread < profile, RH helix, gcode+sim both setups clean", async () => {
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
    expect(planTm.note).toContain("M6x1.0");
    const ops = job.toolpaths.operations as Obj[];
    const pocketIdx = ops.findIndex((o) => o.layer.includes("SIDE_B_POCKET"));
    const drillIdx = ops.findIndex((o) => o.layer.includes("SIDE_B_DRILL"));
    const tmIdx = ops.findIndex((o) => o.operation === "thread_milling");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planTm.layer.split("__")[0]),
    );
    expect(pocketIdx).toBeGreaterThanOrEqual(0);
    expect(drillIdx).toBeGreaterThanOrEqual(0);
    expect(tmIdx).toBeGreaterThan(pocketIdx);
    expect(tmIdx).toBeGreaterThan(drillIdx);
    expect(ops[tmIdx]!.side).toBe("B");
    expect(profIdx).toBeGreaterThan(tmIdx);
    // Blind depth 7.5 + runout pitch both ends.
    expectRightHandHelix(ops[tmIdx]!, 9.5);
    expect(ops[tmIdx]!.notes.join(" ")).toContain("M6x1.0");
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
      `bottom thread e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} side_b ${(sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict} ` +
      `extra ${sim.validation?.parts?.map((p: Obj) => p.extra_volume_mm3).join("/")} ` +
      `oopsie ${sim.validation?.parts?.map((p: Obj) => p.oopsie_volume_mm3).join("/")}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect((sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict).toBe("pass");
  }, 300_000);

  test("thru+cone sheet: drill A, countersink B < thread B < profile B, sim clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-thrucone", steps.get("sheetThruCone")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLYCS },
      "240x140x12",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const ops = job.toolpaths.operations as Obj[];
    const csIdx = ops.findIndex((o) => o.operation === "countersink");
    const tmIdx = ops.findIndex((o) => o.operation === "thread_milling");
    expect(csIdx).toBeGreaterThanOrEqual(0);
    expect(ops[csIdx]!.side).toBe("B");
    expect(tmIdx).toBeGreaterThan(csIdx);
    expect(ops[tmIdx]!.side).toBe("B");
    // Thru depth 10.5 from start 1.5: helix rise depth +
    // top runout pitch (bottom runout clamps at stock).
    expectRightHandHelix(ops[tmIdx]!, 11.5);
    expect((job.post_process ?? []).some((p: Obj) => p.feature === "countersink")).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `bottom thru+cone thread e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} side_b ${(sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict} ` +
      `extra ${sim.validation?.parts?.map((p: Obj) => p.extra_volume_mm3).join("/")} ` +
      `oopsie ${sim.validation?.parts?.map((p: Obj) => p.oopsie_volume_mm3).join("/")}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect((sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict).toBe("pass");
  }, 300_000);

  test("hostile no flip: thread stripped + named hand tap, no thread cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("sheetNoFlip")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLYCS },
      "240x140x12",
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) => f.includes("thread_milling_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    expect(flag!.toLowerCase()).toContain("hand tap");
    expect(job.layers.some((l: Obj) => l.operation === "thread_milling")).toBe(false);
    expect(chosen(job).layers.some((l: Obj) => l.operation === "thread_milling")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some((o: Obj) => o.operation === "thread_milling")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);

  test("hostile wrong-handed/over-deep record + wrong-mirror moves: generator/sim fail by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "240x140x12",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    // Wrong-mirror moves: flip every helix arc to CW
    // rising (a left-hand thread) — sim must fail named.
    const mirrored = JSON.parse(pristine) as Obj;
    for (const o of mirrored.toolpaths.operations) {
      if (o.operation !== "thread_milling") continue;
      for (const m of o.moves) if (m.t === "arc") m.cw = !m.cw;
    }
    writeFileSync(jobPath, JSON.stringify(mirrored));
    const simMirror = simVerifyEnvelope(out) as Obj;
    expect(simMirror.ok).toBe(false);
    expect(JSON.stringify(simMirror)).toMatch(/thread_milling.*(hand|mirror)|hand.*thread/i);

    // Wrong-handed record.
    const wrongHand = JSON.parse(pristine) as Obj;
    wrongHand.layers.find((l: Obj) => l.operation === "thread_milling")
      .est.thread_milling.handedness = "left";
    writeFileSync(jobPath, JSON.stringify(wrongHand));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/thread_milling/);
    const simHand = simVerifyEnvelope(out) as Obj;
    expect(simHand.ok).toBe(false);
    expect(JSON.stringify(simHand)).toContain("thread_milling");

    // Over-deep past the blind ceiling.
    const overDeep = JSON.parse(pristine) as Obj;
    const layer = overDeep.layers.find((l: Obj) => l.operation === "thread_milling");
    layer.est.thread_milling.thread_depth_mm = 11;
    layer.est.thread_milling.turns = 13;
    layer.cut_depth = 11;
    writeFileSync(jobPath, JSON.stringify(overDeep));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/thread_milling/);
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in major disc: generator refuses by name, nothing silently cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("sheetBottom")!,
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
