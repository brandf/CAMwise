// v428bottompocketthread — bottom pocket-floor internal
// thread flown side-B opt-in (Round 27 refill).
//
// Verify-first census on base v4 f0bd26b5 (probe,
// TMPDIR=tmp-scratch, node_modules copied
// bottomcountersink sibling, never bun install;
// raw-kernel plate 100x60x12, bottom pocket
// x20..80 y15..45 floor Z4 depth 4, M6x1.0 tap-drill
// D5):
// - bpBlind (blind D5 depth 5 from pocket floor):
//   PROFILE only + bottom pocket/drill census; fly =>
//   thread_milling_not_flown intermediate face
//   pocket-floor ambiguity, hand tap despite the
//   side-B pocket + drill already flying in a flip.
// - bpThru (D5 pocket floor to top): fly => WRONG
//   ownership THREAD blind8.00 depth6.50 side A
//   (hole censuses blind_top), pocket-floor opening
//   ignored.
// - bpConeBlind (cone D9 depth 2 in floor, blind D5
//   above): fly => not_flown intermediate, HOLE NOT
//   FROM TOP no drill census; fly+countersink =>
//   countersink_ambiguous internal cone, thread still
//   not_flown, post stands.
// - bpConeThru: fly => WRONG top THREAD blind6.00
//   depth4.50 ignoring the pocket cone.
// - bpCbore (flat D10 depth 2 in floor over D5):
//   not_flown intermediate, counterbore unnamed,
//   D10 censused side-B drill, D5 no drill (flown
//   since v428bottompocketcbore — see
//   bottom_pocket_counterbore_thread_milling).
// - bothCones (bottom pocket cone + top cone):
//   fly => top THREAD from the top cone ignoring
//   the pocket cone (both-face ambiguity unnamed).
// - wall-close/shallow: not_flown intermediate,
//   binding reason unpriced.
//
// Slice shape (M2): opt-in only (existing
// thread_milling config, default off byte-identical,
// recorded config/crib thread mill only, tool data
// never invented). Opening-face ownership measured
// from the solid: a tap-drill hole whose bottom is
// a measured bottom pocket floor (axis inside the
// pocket outline, clear of walls/islands) — blind
// above the floor or thru to the top, optionally
// under a measured bottom pocket-floor countersink
// cone (thread starts where cone dia reaches major,
// cone flown by its own side-B countersink layer
// edge="bottom_pocket_floor", never double-flown;
// flown thread/countersink corrects a blind hole
// census to a side-B drill from the floor) — emits
// THREAD_SIDE_B_POCKET layer
// (est.thread_milling.edge="bottom_pocket_floor",
// handedness="right", opening_z_mm, pocket_depth_mm
// from the bottom face, pocket_wall_clearance_mm;
// depths from the pocket floor, layer start_depth =
// pocket depth + cone start) flown by plan synthesis
// ONLY in a ready flip setup with flown side-B work,
// after side-B pocket + drill (+ countersink),
// before side-B profile, mirrored through the flip
// datum, right-hand helix in machine coordinates.
// Tool reach priced from the bottom face (pocket
// depth + envelope — holder at the pocket rim in
// the flip). No flip / no flown side-B work /
// registration hole / tab-band strips + names hand
// tap, never side A. No tool, pitch mismatch,
// cannot-enter, reach short incl. pocket depth,
// shallow blind, blind runout, pocket wall/island
// clearance, profile/neighbour clearance, both-face
// cones, internal hole on no measured floor: named
// (counterbore-over-thread in the floor flies since
// v428bottompocketcbore)
// not flown/ambiguous with binding reason + remedy,
// drill census stands, never guessed, never
// top/bottom/top-pocket-flown. Hostile/wrong-handed/
// wrongly-mirrored record refused by synthesis +
// generator + sim by name; clamp/neighbour in major
// disc refuses. Sim declares exactly the validated
// helical groove from the measured record in both
// frames; undeclared overcut still gouge/oopsie.
// Top/bottom/pocket-floor thread ownership
// unchanged, never double-flown.
//
// E2E LEGS: bottom pocket-floor blind + cone sheets
// plan->toolpaths->gcode both setups verified->sim
// ok gouge 0 failed_probes 0 side_b pass,
// side-B pocket<drill<(+countersink)<thread<profile,
// RH helix proven; flag-off none; controls unchanged.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/bottom_pocket_thread_milling.test.ts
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
  root = mkdtempSync(join(SCRATCH, "bottompocketthread-"));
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
  // Bottom pocket x20..80 y15..45, floor Z4, depth 4.
  const pocket = () => box(20, 15, -1, 60, 30, 5);
  const variants: Record<string, () => ShapeHandle> = {
    bpBlind: () => cutAll([pocket(), cyl(50, 30, 4, 2.5, 5)]),
    bpThru: () => cutAll([pocket(), cyl(50, 30, 4, 2.5, 9)]),
    // Cone D9 depth 2 in the floor (wide Z4, narrow Z6).
    bpConeBlind: () =>
      cutAll([pocket(), cone(50, 30, 4, 4.5, 2.5, 2), cyl(50, 30, 6, 2.5, 5)]),
    bpConeThru: () =>
      cutAll([pocket(), cone(50, 30, 4, 4.5, 2.5, 2), cyl(50, 30, 6, 2.5, 7)]),
    // Flat D10 counterbore depth 2 in the floor under D5.
    bpCbore: () =>
      cutAll([pocket(), cyl(50, 30, 4, 5, 2), cyl(50, 30, 6, 2.5, 5)]),
    bpWallClose: () => cutAll([pocket(), cyl(76.8, 30, 4, 2.5, 5)]),
    bpShallow: () => cutAll([pocket(), cyl(50, 30, 4, 2.5, 2.5)]),
    bpNeighbour: () =>
      cutAll([pocket(), cyl(50, 30, 4, 2.5, 5), cyl(55.5, 30, 4, 2.5, 5)]),
    bothCones: () =>
      cutAll([
        pocket(), cone(50, 30, 4, 4.5, 2.5, 2),
        cyl(50, 30, 6, 2.5, 7), cone(50, 30, 10, 2.5, 5.5, 3),
      ]),
    internalNoPocket: () => cutAll([cyl(50, 30, 4, 2.5, 5)]),
    topThru: () => cutAll([cyl(50, 30, -1, 2.5, 14)]),
    bottomBlind: () => cutAll([cyl(50, 30, -1, 2.5, 10)]),
    // Top pocket floor control: round pocket D40 floor
    // Z8, blind D5 depth 7 below it.
    topPocketBlind: () =>
      cutAll([cyl(50, 30, 8, 20, 5), cyl(50, 30, 1, 2.5, 7)]),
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
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    );
  };
  for (const [sheet, part] of [
    ["sheetBlind", "bpBlind"],
    ["sheetCone", "bpConeBlind"],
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

describe("bottom pocket-floor thread milling detection", () => {
  test("default off: blind/thru/cone byte-identical control, no thread naming", async () => {
    for (const name of ["bpBlind", "bpThru", "bpConeBlind"]) {
      const man = await classify(name);
      expect(tmLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("thread_milling"))).toBe(false);
      expect(man.layers.some((l) => l.operation === "countersink")).toBe(false);
    }
    const b = await classify("bpBlind");
    expect(b.layers.map((l) => l.layer)).toEqual(["PROFILE_THRU"]);
    expect((b.bottom_features ?? []).map((f: Obj) => f.type))
      .toEqual(["pocket", "drill"]);
  }, 60_000);

  test("bp blind opt-in: THREAD_SIDE_B_POCKET measured from floor, drill census stands", async () => {
    const man = await classify("bpBlind", FLY);
    const tm = tmLayers(man);
    expect(tm.length).toBe(1);
    expect(tm[0]!.layer).toContain("THREAD_SIDE_B_POCKET");
    expect(tm[0]!.centres).toEqual([[50, 30]]);
    expect(tm[0]!.start_depth).toBeCloseTo(4, 3);
    const rec = tm[0]!.est.thread_milling;
    expect(rec.edge).toBe("bottom_pocket_floor");
    expect(rec.handedness).toBe("right");
    expect(rec.opening_z_mm).toBeCloseTo(4, 3);
    expect(rec.pocket_depth_mm).toBeCloseTo(4, 3);
    expect(rec.pocket_wall_clearance_mm).toBeCloseTo(15, 2);
    expect(rec.hole_kind).toBe("blind");
    expect(rec.hole_depth_mm).toBeCloseTo(5, 3);
    expect(rec.start_depth_mm).toBeCloseTo(0, 3);
    expect(rec.thread_depth_mm).toBeCloseTo(3.5, 3);
    expect(rec.turns).toBeCloseTo(5.5, 3);
    const flag = flagWith(man, "thread_milling_detected")!;
    expect(flag.toLowerCase()).toContain("bottom pocket floor");
    expect(flag.toLowerCase()).toContain("side-b");
    expect(flag).toContain("M6x1.0");
    const drill = (man.bottom_features ?? []).find(
      (f: Obj) => f.type === "drill");
    expect(drill).toBeDefined();
    expect(drill!.depth_mm).toBeCloseTo(5, 3);
    expect(drill!.start_depth_mm).toBeCloseTo(4, 3);
    expect(flagWith(man, "thread_milling_not_flown")).toBeUndefined();
  }, 60_000);

  test("bp thru opt-in: bottom pocket-floor owned, never top thread", async () => {
    const man = await classify("bpThru", FLY);
    const tm = tmLayers(man);
    expect(tm.length).toBe(1);
    expect(tm[0]!.layer).toContain("THREAD_SIDE_B_POCKET");
    const rec = tm[0]!.est.thread_milling;
    expect(rec.edge).toBe("bottom_pocket_floor");
    expect(rec.hole_kind).toBe("thru");
    expect(rec.hole_depth_mm).toBeCloseTo(8, 3);
    expect(rec.thread_depth_mm).toBeCloseTo(8, 3);
    expect(tm[0]!.start_depth).toBeCloseTo(4, 3);
    expect(flagWith(man, "thread_milling_detected")!.toLowerCase())
      .toContain("bottom pocket floor");
  }, 60_000);

  test("bp cone blind/thru: thread from cone, cone own side-B layer, drill corrected", async () => {
    const man = await classify("bpConeBlind", FLYCS);
    const tm = tmLayers(man);
    expect(tm.length).toBe(1);
    expect(tm[0]!.layer).toContain("THREAD_SIDE_B_POCKET");
    const rec = tm[0]!.est.thread_milling;
    expect(rec.edge).toBe("bottom_pocket_floor");
    expect(rec.hole_kind).toBe("blind");
    expect(rec.hole_depth_mm).toBeCloseTo(7, 3);
    // Cone D9 depth 2 at 90 deg reaches major D6 at
    // depth 1.5 above the bottom pocket floor.
    expect(rec.start_depth_mm).toBeCloseTo(1.5, 2);
    expect(rec.thread_depth_mm).toBeCloseTo(4, 2);
    expect(rec.countersink_top_dia_mm).toBeCloseTo(9, 2);
    expect(tm[0]!.start_depth).toBeCloseTo(5.5, 2);
    const cs = man.layers.filter((l) => l.operation === "countersink") as Obj[];
    expect(cs.length).toBe(1);
    expect(cs[0]!.layer).toContain("COUNTERSINK_SIDE_B");
    expect(cs[0]!.est.countersink.edge).toBe("bottom_pocket_floor");
    expect(cs[0]!.est.countersink.opening_z_mm).toBeCloseTo(4, 3);
    expect(cs[0]!.start_depth).toBeCloseTo(4, 3);
    const drill = (man.bottom_features ?? []).find(
      (f: Obj) => f.type === "drill");
    expect(drill).toBeDefined();
    expect(drill!.depth_mm).toBeCloseTo(7, 3);
    expect(drill!.start_depth_mm).toBeCloseTo(4, 3);
    expect(man.post_process.some((p) => p.feature === "countersink")).toBe(false);
    // Without countersink fly the cone is still measured,
    // the thread owns the floor opening, the drill census
    // is corrected to the floor, cone post stands.
    const noCs = await classify("bpConeBlind", FLY);
    expect(tmLayers(noCs).length).toBe(1);
    expect(tmLayers(noCs)[0]!.layer).toContain("THREAD_SIDE_B_POCKET");
    expect((noCs.bottom_features ?? []).some(
      (f: Obj) => f.type === "drill")).toBe(true);
    expect(noCs.post_process.some((p) => p.feature === "countersink")).toBe(true);

    const thru = await classify("bpConeThru", FLYCS);
    const tmT = tmLayers(thru);
    expect(tmT.length).toBe(1);
    expect(tmT[0]!.layer).toContain("THREAD_SIDE_B_POCKET");
    expect(tmT[0]!.est.thread_milling.hole_kind).toBe("thru");
    expect(tmT[0]!.est.thread_milling.hole_depth_mm).toBeCloseTo(8, 3);
    expect(tmT[0]!.est.thread_milling.thread_depth_mm).toBeCloseTo(6.5, 2);
  }, 60_000);

  test("hostile classify: no tool/pitch/cannot-enter/reach/shallow/wall/neighbour/both-cones/no-pocket named, never flown", async () => {
    const cases: [string, Obj, RegExp][] = [
      ["bpBlind", { thread_milling: { fly: true, thread: "M6x1.0" } }, /tool|crib/],
      ["bpBlind", {
        thread_milling: {
          fly: true, thread: "M6x1.0",
          tool_dia_mm: 4, tool_pitch_mm: 1.25, tool_reach_mm: 16,
        },
      }, /pitch/],
      ["bpBlind", {
        thread_milling: {
          fly: true, thread: "M6x1.0",
          tool_dia_mm: 5.5, tool_pitch_mm: 1, tool_reach_mm: 16,
        },
      }, /enter|dia/],
      // Reach 8 covers the envelope from the pocket
      // floor (4.5) but not from the bottom face (8.5).
      ["bpBlind", {
        thread_milling: {
          fly: true, thread: "M6x1.0",
          tool_dia_mm: 4, tool_pitch_mm: 1, tool_reach_mm: 8,
        },
      }, /reach/],
      ["bpShallow", FLY, /shallow|depth/],
      ["bpBlind", {
        thread_milling: {
          fly: true, thread: "M6x1.0", thread_depth_mm: 4.5,
          tool_dia_mm: 4, tool_pitch_mm: 1, tool_reach_mm: 16,
        },
      }, /clearance|runout|blind/],
      ["bpWallClose", FLY, /pocket wall|clearance/],
      ["bpNeighbour", FLY, /neighbour|clearance/],
      ["bothCones", FLYCS, /both|ambiguous/],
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

  test("top/bottom/top-pocket controls unchanged, never double-flown", async () => {
    const top = await classify("topThru", FLY);
    expect(tmLayers(top).length).toBe(1);
    expect(tmLayers(top)[0]!.layer).not.toContain("POCKET");
    expect(tmLayers(top)[0]!.layer).not.toContain("SIDE_B");
    expect(tmLayers(top)[0]!.est.thread_milling.edge).toBeUndefined();
    const bot = await classify("bottomBlind", FLY);
    expect(tmLayers(bot).length).toBe(1);
    expect(tmLayers(bot)[0]!.layer).toContain("THREAD_SIDE_B");
    expect(tmLayers(bot)[0]!.layer).not.toContain("POCKET");
    expect(tmLayers(bot)[0]!.est.thread_milling.edge).toBe("bottom");
    const pk = await classify("topPocketBlind", FLY);
    expect(tmLayers(pk).length).toBe(1);
    expect(tmLayers(pk)[0]!.layer).toContain("THREAD_POCKET");
    expect(tmLayers(pk)[0]!.layer).not.toContain("SIDE_B");
    expect(tmLayers(pk)[0]!.est.thread_milling.edge).toBe("pocket_floor");
  }, 60_000);
});

describe("bottom pocket thread synthesis hostile (unit)", () => {
  function synthetic(
    hole: [number, number], centre: [number, number] = [50, 30],
    recPatch: Obj = {},
  ) {
    const rec: Obj = {
      thread: "M6x1.0", major_dia_mm: 6, pitch_mm: 1, minor_dia_mm: 5,
      hole_dia_mm: 5, hole_kind: "blind", hole_depth_mm: 5,
      start_depth_mm: 0, thread_depth_mm: 3.5, turns: 5.5,
      tool_dia_mm: 4, tool_pitch_mm: 1, tool_reach_mm: 16,
      tool_source: "config", edge: "bottom_pocket_floor",
      handedness: "right", opening_z_mm: 4,
      pocket_depth_mm: 4, pocket_wall_clearance_mm: 15, ...recPatch,
    };
    const job: Obj = {
      layers: [
        {
          layer: "P01__PROFILE_THRU", part: "P01", operation: "profile",
          start_depth: 0, cut_depth: 12, segment_count: 4,
          est: { bbox_mm: [10, 10, 110, 70] },
        },
        {
          layer: "P01__THREAD_SIDE_B_POCKET_M6X1.0_BLIND5.00_D3.50_START4.00",
          part: "P01", operation: "thread_milling",
          start_depth: 4 + rec.start_depth_mm,
          cut_depth: rec.thread_depth_mm,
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
          footprint_mm: [20, 15, 80, 45], depth_mm: 4,
          floor_z_mm: 4, area_mm2: 1800,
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
    const { job, plan } = synthetic([52, 30]);
    synthesizeSideB(job as never, [plan as never]);
    expect(job.layers.some((l: Obj) => l.operation === "thread_milling")).toBe(false);
    expect(plan.layers.some((l: Obj) => l.operation === "thread_milling")).toBe(false);
    const flag = job.flags.find((f: string) => f.includes("thread_milling_not_flown"));
    expect(flag).toBeDefined();
    expect(flag).toContain("registration hole");
    expect(flag.toLowerCase()).toContain("hand tap");
    expect(plan.layers.some((l: Obj) => l.layer.includes("SIDE_B_POCKET"))).toBe(true);
  });

  test("no flip: stripped + named hand tap, never side A", () => {
    const { job, plan } = synthetic([5, 5]);
    job.flip_registration = { sheets: [{ sheet: 0, status: "refused", thickness_mm: 12, registration_holes: [] }] };
    synthesizeSideB(job as never, [plan as never]);
    expect(job.layers.some((l: Obj) => l.operation === "thread_milling")).toBe(false);
    expect(plan.layers.some((l: Obj) => l.operation === "thread_milling")).toBe(false);
    const flag = job.flags.find((f: string) => f.includes("thread_milling_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("hand tap");
  });

  test("major disc at profile edge past tab band: stripped + named; clear flies side B after pocket", () => {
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
      f.includes("SIDE-B THREAD") && f.includes("M6x1.0") &&
      f.toLowerCase().includes("bottom pocket floor"))).toBe(true);
  });

  test("wrong-handed / clearance / pocket-depth / over-deep record: stripped + named at synthesis", () => {
    for (const patch of [
      { handedness: "left" },
      { pocket_wall_clearance_mm: 2 },
      { pocket_depth_mm: 0 },
      { thread_depth_mm: 11, turns: 13 },
      { major_dia_mm: 9 },
    ]) {
      const { job, plan } = synthetic([5, 5], [50, 30], patch);
      synthesizeSideB(job as never, [plan as never]);
      expect(job.layers.some((l: Obj) => l.operation === "thread_milling")).toBe(false);
      expect(job.flags.some((f: string) =>
        f.includes("thread_milling_not_flown"))).toBe(true);
    }
  });
});

describe("bottom pocket-floor thread milling e2e", () => {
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
    expect(arcs.length).toBeGreaterThanOrEqual(8);
    let prev = moves[moves.indexOf(arcs[0]) - 1];
    let rise = 0;
    for (const a of arcs) {
      // Machine frame: CCW rising toward the opening is
      // a right-hand internal thread.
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

  test("blind sheet: side-B pocket<drill<thread<profile, RH helix, gcode+sim both setups clean; flag-off none", async () => {
    const { out, ctx } = await runJob(
      "e2e-blind", steps.get("sheetBlind")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planTm = chosen(job).layers.find((l: Obj) => l.operation === "thread_milling");
    expect(planTm).toBeDefined();
    expect(planTm.side).toBe("B");
    expect(planTm.note).toContain("M6x1.0");
    expect(planTm.note.toLowerCase()).toContain("bottom pocket floor");
    const ops = job.toolpaths.operations as Obj[];
    const pocketIdx = ops.findIndex((o) => o.layer.includes("SIDE_B_POCKET"));
    const drillIdx = ops.findIndex((o) => o.layer.includes("SIDE_B_DRILL"));
    const tmIdx = ops.findIndex((o) => o.operation === "thread_milling");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planTm.layer.split("__")[0]),
    );
    expect(pocketIdx).toBeGreaterThanOrEqual(0);
    expect(drillIdx).toBeGreaterThan(pocketIdx);
    expect(tmIdx).toBeGreaterThan(drillIdx);
    expect(ops[tmIdx]!.side).toBe("B");
    expect(profIdx).toBeGreaterThan(tmIdx);
    // Blind depth 3.5 + runout pitch both ends.
    expectRightHandHelix(ops[tmIdx]!, 5.5);
    expect(ops[tmIdx]!.notes.join(" ")).toContain("M6x1.0");
    expect(ops[tmIdx]!.notes.join(" ").toLowerCase()).toContain("bottom pocket floor");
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
      `bottom pocket thread e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} side_b ${(sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict} ` +
      `extra ${sim.validation?.parts?.map((p: Obj) => p.extra_volume_mm3).join("/")} ` +
      `oopsie ${sim.validation?.parts?.map((p: Obj) => p.oopsie_volume_mm3).join("/")}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect((sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict).toBe("pass");

    const off = await runJob(
      "e2e-blind-off", steps.get("sheetBlind")!,
      { toolplan: { tool_change_seconds: 120 } },
    );
    const offJob = readJob(off.out);
    expect(offJob.layers.some((l: Obj) => l.operation === "thread_milling")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("thread_milling"))).toBe(false);
  }, 300_000);

  test("cone sheet: side-B pocket<drill<countersink<thread<profile, sim clean, cone never double-flown", async () => {
    const { out, ctx } = await runJob(
      "e2e-cone", steps.get("sheetCone")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLYCS },
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const ops = job.toolpaths.operations as Obj[];
    const pocketIdx = ops.findIndex((o) => o.layer.includes("SIDE_B_POCKET"));
    const drillIdx = ops.findIndex((o) => o.layer.includes("SIDE_B_DRILL"));
    const csIdx = ops.findIndex((o) => o.operation === "countersink");
    const tmIdx = ops.findIndex((o) => o.operation === "thread_milling");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(ops[tmIdx]!.layer.split("__")[0]),
    );
    expect(pocketIdx).toBeGreaterThanOrEqual(0);
    expect(drillIdx).toBeGreaterThan(pocketIdx);
    expect(csIdx).toBeGreaterThan(drillIdx);
    expect(ops[csIdx]!.side).toBe("B");
    expect(tmIdx).toBeGreaterThan(csIdx);
    expect(ops[tmIdx]!.side).toBe("B");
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
      `bottom pocket cone thread e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} side_b ${(sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict} ` +
      `extra ${sim.validation?.parts?.map((p: Obj) => p.extra_volume_mm3).join("/")} ` +
      `oopsie ${sim.validation?.parts?.map((p: Obj) => p.oopsie_volume_mm3).join("/")}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect((sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict).toBe("pass");
  }, 300_000);

  test("hostile wrong-handed/clearance/over-deep record + wrong-mirror moves: generator/sim fail by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("sheetBlind")!,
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
    expect(existsSync(jobPath)).toBe(true);
  }, 300_000);

  test("clamp in major disc: generator refuses by name, nothing silently cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("sheetBlind")!,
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
