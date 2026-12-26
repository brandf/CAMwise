// v428bottompocketcbore — bottom pocket-floor
// counterbore-over-thread flown side-B opt-in
// (Round 28 refill).
//
// Verify-first census on base v4 ad71a959 (probe,
// TMPDIR=tmp-scratch, node_modules copied
// bottomcountersink sibling, never bun install;
// raw-kernel plate 100x60x12, bottom pocket
// x20..80 y15..45 floor Z4 depth 4, counterbore
// D10 depth 2 ceiling Z6, M6x1.0 tap-drill D5):
// - bpCboreBlind (blind D5 Z6..11): PROFILE only +
//   bottom pocket + D10 census drill start_depth 4;
//   tap hole HOLE NOT FROM TOP internal no drill;
//   fly => thread_milling_not_flown bottom
//   pocket-floor flat counterbore ambiguity, hand
//   tap despite side-B pocket + counterbore flying.
// - bpCboreThru (D5 Z6..12): DRILL_D5_D6 top +
//   pocket/counterbore census; fly => not_flown
//   same ambiguity.
// - narrow D5.5 / shallow / neighbour / cbore+cone /
//   cross-top-pocket: all not_flown counterbore
//   ambiguity, binding reason unpriced.
// - wall-close (axis 3.2 mm from pocket wall) and
//   counterbore-wall (clearance 4 mm, counterbore
//   disc crosses the wall): not_flown intermediate
//   pocket-floor ambiguity, wall reason unnamed
//   (the counterbore opening merges with the pocket
//   outline, so outline containment fails).
// - both-face (bottom pocket counterbore + top
//   counterbore, tap Z6..9): wider cylinder merges
//   Z4..12 census, not_flown intermediate, both-face
//   unnamed. Stepped (D10 + D8): ambiguous stepped
//   already. Non-coaxial (counterbore axis offset
//   1 mm): ambiguous non-coaxial already.
//   Top-counterbore + bottom pocket floor:
//   ambiguous cross-face already.
//
// Slice shape (M2): opt-in only (existing
// thread_milling config, default off byte-identical,
// recorded config/crib thread mill only, tool data
// never invented). Bottom pocket floor +
// counterbore ceiling measured from the solid
// (pocket floor plane/depth, counterbore dia/depth/
// ceiling, coaxiality proven from hole centres,
// pocket wall clearance incl. the counterbore disc
// clearing the wall, thread hole start above the
// counterbore ceiling/depth) emits
// THREAD_SIDE_B_POCKET_CBORE layer
// (est.thread_milling.edge="bottom_pocket_floor" +
// counterbore_dia_mm/counterbore_depth_mm,
// handedness="right", opening_z_mm = counterbore
// ceiling, pocket_depth_mm from the bottom face,
// pocket_wall_clearance_mm; depths from the
// counterbore ceiling, layer start_depth = pocket
// depth + counterbore depth, reach priced from the
// bottom face through pocket + counterbore — holder
// at the pocket rim in the flip) flown by plan
// synthesis ONLY in a ready flip setup with flown
// side-B work, after side-B pocket + counterbore
// drill + tap drill (blind census drill corrected
// to start at the counterbore ceiling; thru keeps
// its top drill census so the cylinder still flies,
// never double-flown), before side-B profile,
// mirrored through the flip datum, right-hand helix
// in machine coordinates, counterbore/pocket never
// double-flown, each hole named in flag/plan/op
// note. No flip / no flown side-B work /
// registration hole / tab-band strips + names hand
// tap, never side A. No tool, pitch mismatch,
// cannot-enter, narrow counterbore, reach short
// incl. pocket + counterbore depth, shallow blind,
// blind runout, pocket-wall/neighbour clearance,
// both-face/stepped counterbores, counterbore+
// cone, cross-face counterbore/pocket ambiguity,
// non-coaxial merged opening: named not flown /
// ambiguous with binding reason + remedy, census
// stands, never guessed. Hostile/wrong-handed/
// wrong-mirror/narrow-counterbore/short-clearance
// record refused by synthesis + generator + sim by
// name; clamp in major disc refuses. Sim declares
// exactly the validated helical groove from the
// measured record in both frames; undeclared
// overcut still gouge/oopsie. Top/bottom/pocket-
// floor/bottom-pocket plain + counterbore thread
// ownership unchanged, never double-flown.
//
// E2E LEG: bottom pocket counterbore blind sheet
// plan->toolpaths->gcode both setups verified->sim
// ok gouge 0 failed_probes 0 side_b pass, side-B
// pocket<counterbore<drill<thread<profile, RH helix
// proven; flag-off none; controls unchanged.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/bottom_pocket_counterbore_thread_milling.test.ts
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
  root = mkdtempSync(join(SCRATCH, "bottompocketcbore-"));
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
  // Bottom pocket x20..80 y15..45, floor Z4, depth 4;
  // counterbore D10 Z4..6 unless noted.
  const pocket = () => box(20, 15, -1, 60, 30, 5);
  const cbore = (cx = 50, r = 5) => cyl(cx, 30, 4, r, 2);
  const variants: Record<string, () => ShapeHandle> = {
    bpCboreBlind: () => cutAll([pocket(), cbore(), cyl(50, 30, 6, 2.5, 5)]),
    bpCboreThru: () => cutAll([pocket(), cbore(), cyl(50, 30, 6, 2.5, 6)]),
    narrow: () => cutAll([pocket(), cbore(50, 2.75), cyl(50, 30, 6, 2.5, 5)]),
    shallow: () => cutAll([pocket(), cbore(), cyl(50, 30, 6, 2.5, 2.5)]),
    wallClose: () =>
      cutAll([pocket(), cbore(76.8), cyl(76.8, 30, 6, 2.5, 5)]),
    cboreWall: () =>
      cutAll([pocket(), cbore(76), cyl(76, 30, 6, 2.5, 5)]),
    neighbour: () =>
      cutAll([pocket(), cbore(), cyl(50, 30, 6, 2.5, 5), cyl(54.8, 30, 6, 1.5, 5)]),
    bothCbore: () =>
      cutAll([pocket(), cbore(), cyl(50, 30, 6, 2.5, 3), cyl(50, 30, 9, 5, 4)]),
    stepped: () =>
      cutAll([pocket(), cbore(), cyl(50, 30, 6, 4, 1), cyl(50, 30, 7, 2.5, 4)]),
    cboreCone: () =>
      cutAll([
        pocket(), cyl(50, 30, 4, 5, 1), cone(50, 30, 5, 4.5, 2.5, 2),
        cyl(50, 30, 7, 2.5, 4),
      ]),
    crossTopPocket: () =>
      cutAll([pocket(), cbore(), cyl(50, 30, 6, 2.5, 2), cyl(50, 30, 8, 20, 5)]),
    nonCoax: () => cutAll([pocket(), cbore(51), cyl(50, 30, 6, 2.5, 5)]),
    topCboreBottomPocket: () =>
      cutAll([pocket(), cyl(50, 30, 8, 5, 5), cyl(50, 30, 4, 2.5, 4)]),
    // Controls: plain bottom pocket, bottom counterbore,
    // pocket-floor counterbore, top counterbore.
    bpPlainBlind: () => cutAll([pocket(), cyl(50, 30, 4, 2.5, 5)]),
    bottomCboreBlind: () =>
      cutAll([cyl(50, 30, -1, 5, 5), cyl(50, 30, 4, 2.5, 7)]),
    pocketCboreBlind: () =>
      cutAll([cyl(50, 30, 8, 20, 5), cyl(50, 30, 6, 5, 2), cyl(50, 30, 1, 2.5, 5)]),
    topCboreBlind: () =>
      cutAll([cyl(50, 30, 8, 5, 5), cyl(50, 30, 1, 2.5, 7)]),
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
  const main = load(steps.get("bpCboreBlind")!);
  const plain = load(steps.get("plain")!);
  const sheet = join(root, "sheetBlind.step");
  writeFileSync(sheet, kernel.exportStep(kernel.raw.makeCompound([
    main, kernel.translate(plain, 150, 10, 0),
  ])));
  steps.set("sheetBlind", sheet);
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

describe("bottom pocket counterbore thread milling detection", () => {
  test("default off: blind/thru byte-identical control, no thread naming", async () => {
    for (const name of ["bpCboreBlind", "bpCboreThru"]) {
      const man = await classify(name);
      expect(tmLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("thread_milling"))).toBe(false);
    }
    const b = await classify("bpCboreBlind");
    expect(b.layers.map((l) => l.layer)).toEqual(["PROFILE_THRU"]);
    expect((b.bottom_features ?? []).map((f: Obj) => f.type))
      .toEqual(["pocket", "drill"]);
    const cboreDrill = (b.bottom_features ?? []).find(
      (f: Obj) => f.type === "drill");
    expect(cboreDrill!.dia_mm).toBeCloseTo(10, 3);
    expect(cboreDrill!.start_depth_mm).toBeCloseTo(4, 3);
  }, 60_000);

  test("blind opt-in: SIDE_B_POCKET_CBORE measured, census drills pocket<cbore<tap", async () => {
    const man = await classify("bpCboreBlind", FLY);
    const tm = tmLayers(man);
    expect(tm.length).toBe(1);
    expect(tm[0]!.layer).toContain("THREAD_SIDE_B_POCKET_CBORE");
    expect(tm[0]!.centres).toEqual([[50, 30]]);
    expect(tm[0]!.start_depth).toBeCloseTo(6, 3);
    const rec = tm[0]!.est.thread_milling;
    expect(rec.edge).toBe("bottom_pocket_floor");
    expect(rec.handedness).toBe("right");
    expect(rec.opening_z_mm).toBeCloseTo(6, 3);
    expect(rec.pocket_depth_mm).toBeCloseTo(4, 3);
    expect(rec.pocket_wall_clearance_mm).toBeCloseTo(15, 2);
    expect(rec.counterbore_dia_mm).toBeCloseTo(10, 3);
    expect(rec.counterbore_depth_mm).toBeCloseTo(2, 3);
    expect(rec.hole_kind).toBe("blind");
    expect(rec.hole_depth_mm).toBeCloseTo(5, 3);
    expect(rec.start_depth_mm).toBeCloseTo(0, 3);
    expect(rec.thread_depth_mm).toBeCloseTo(3.5, 3);
    expect(rec.turns).toBeCloseTo(5.5, 3);
    const flag = flagWith(man, "thread_milling_detected")!;
    expect(flag.toLowerCase()).toContain("bottom pocket");
    expect(flag.toLowerCase()).toContain("counterbore");
    expect(flag.toLowerCase()).toContain("side-b");
    expect(flag).toContain("M6x1.0");
    // Counterbore + tap drills censused once each side B,
    // tap drill corrected to the counterbore ceiling.
    const drills = (man.bottom_features ?? []).filter(
      (f: Obj) => f.type === "drill");
    expect(drills.length).toBe(2);
    expect(drills.some((f: Obj) =>
      f.dia_mm === 10 && f.depth_mm === 2 && f.start_depth_mm === 4)).toBe(true);
    expect(drills.some((f: Obj) =>
      f.dia_mm === 5 && f.depth_mm === 5 && f.start_depth_mm === 6)).toBe(true);
    expect(man.layers.some((l) => l.operation === "drill")).toBe(false);
    expect(flagWith(man, "thread_milling_not_flown")).toBeUndefined();
  }, 60_000);

  test("thru opt-in: bottom pocket counterbore owned, top drill census stands", async () => {
    const man = await classify("bpCboreThru", FLY);
    const tm = tmLayers(man);
    expect(tm.length).toBe(1);
    expect(tm[0]!.layer).toContain("THREAD_SIDE_B_POCKET_CBORE");
    const rec = tm[0]!.est.thread_milling;
    expect(rec.edge).toBe("bottom_pocket_floor");
    expect(rec.opening_z_mm).toBeCloseTo(6, 3);
    expect(rec.hole_kind).toBe("thru");
    expect(rec.hole_depth_mm).toBeCloseTo(6, 3);
    expect(rec.thread_depth_mm).toBeCloseTo(6, 3);
    expect(tm[0]!.start_depth).toBeCloseTo(6, 3);
    // Thru cylinder drills from the top (never excluded
    // as through side-B work leaving no drill), counterbore
    // censused side B once, never double-flown.
    expect(man.layers.some((l) => l.layer === "DRILL_D5.00_D6.00")).toBe(true);
    const drills = (man.bottom_features ?? []).filter(
      (f: Obj) => f.type === "drill");
    expect(drills.length).toBe(1);
    expect(drills[0]!.dia_mm).toBeCloseTo(10, 3);
  }, 60_000);

  test("hostile classify: no tool/pitch/enter/reach/narrow/shallow/runout/wall/neighbour/both/stepped/cone/cross/non-coax named, never flown", async () => {
    const cases: [string, Obj, RegExp][] = [
      ["bpCboreBlind", { thread_milling: { fly: true, thread: "M6x1.0" } }, /tool|crib/],
      ["bpCboreBlind", {
        thread_milling: {
          fly: true, thread: "M6x1.0",
          tool_dia_mm: 4, tool_pitch_mm: 1.25, tool_reach_mm: 16,
        },
      }, /pitch/],
      ["bpCboreBlind", {
        thread_milling: {
          fly: true, thread: "M6x1.0",
          tool_dia_mm: 5.5, tool_pitch_mm: 1, tool_reach_mm: 16,
        },
      }, /enter|dia/],
      // Reach 10 covers the envelope from the counterbore
      // ceiling (4.5) and from the pocket floor (6.5) but
      // not pocket + counterbore + envelope (10.5).
      ["bpCboreBlind", {
        thread_milling: {
          fly: true, thread: "M6x1.0",
          tool_dia_mm: 4, tool_pitch_mm: 1, tool_reach_mm: 10,
        },
      }, /reach/],
      ["narrow", FLY, /counterbore.*(enter|clear|major)|enter.*counterbore/],
      ["shallow", FLY, /shallow|depth/],
      ["bpCboreBlind", {
        thread_milling: {
          fly: true, thread: "M6x1.0", thread_depth_mm: 4.5,
          tool_dia_mm: 4, tool_pitch_mm: 1, tool_reach_mm: 16,
        },
      }, /clearance|runout|blind/],
      ["wallClose", FLY, /pocket wall|clearance/],
      ["cboreWall", FLY, /pocket wall|counterbore.*wall|clearance/],
      ["neighbour", FLY, /neighbour|clearance/],
      ["bothCbore", FLY, /both|ambiguous/],
      ["stepped", FLY, /stepped|both|ambiguous/],
      ["cboreCone", FLYCS, /counterbore.*(cone|countersink)|ambiguous|both/],
      ["crossTopPocket", FLY, /both|ambiguous|cross|pocket floor/],
      ["nonCoax", FLY, /non-coaxial|coaxial|merged|ambiguous/],
      ["topCboreBottomPocket", FLY, /both|ambiguous/],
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
  }, 240_000);

  test("plain/bottom/pocket/top counterbore controls unchanged, never double-flown", async () => {
    const plain = await classify("bpPlainBlind", FLY);
    expect(tmLayers(plain).length).toBe(1);
    expect(tmLayers(plain)[0]!.layer).toContain("THREAD_SIDE_B_POCKET");
    expect(tmLayers(plain)[0]!.layer).not.toContain("CBORE");
    expect(tmLayers(plain)[0]!.est.thread_milling.counterbore_dia_mm)
      .toBeUndefined();
    const bot = await classify("bottomCboreBlind", FLY);
    expect(tmLayers(bot).length).toBe(1);
    expect(tmLayers(bot)[0]!.layer).toContain("THREAD_SIDE_B_CBORE");
    expect(tmLayers(bot)[0]!.layer).not.toContain("POCKET");
    expect(tmLayers(bot)[0]!.est.thread_milling.edge).toBe("bottom");
    const pk = await classify("pocketCboreBlind", FLY);
    expect(tmLayers(pk).length).toBe(1);
    expect(tmLayers(pk)[0]!.layer).toContain("THREAD_POCKET_CBORE");
    expect(tmLayers(pk)[0]!.layer).not.toContain("SIDE_B");
    expect(tmLayers(pk)[0]!.est.thread_milling.edge).toBe("pocket_floor");
    const top = await classify("topCboreBlind", FLY);
    expect(tmLayers(top).length).toBe(1);
    expect(tmLayers(top)[0]!.layer).toContain("THREAD_CBORE");
    expect(tmLayers(top)[0]!.layer).not.toContain("SIDE_B");
    expect(tmLayers(top)[0]!.layer).not.toContain("POCKET");
  }, 60_000);
});

describe("bottom pocket counterbore synthesis hostile (unit)", () => {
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
      handedness: "right", opening_z_mm: 6,
      pocket_depth_mm: 4, pocket_wall_clearance_mm: 15,
      counterbore_dia_mm: 10, counterbore_depth_mm: 2, ...recPatch,
    };
    const job: Obj = {
      layers: [
        {
          layer: "P01__PROFILE_THRU", part: "P01", operation: "profile",
          start_depth: 0, cut_depth: 12, segment_count: 4,
          est: { bbox_mm: [10, 10, 110, 70] },
        },
        {
          layer: "P01__THREAD_SIDE_B_POCKET_CBORE_M6X1.0_BLIND5.00_D3.50_START6.00",
          part: "P01", operation: "thread_milling",
          start_depth: 6 + rec.start_depth_mm,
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
        bottom_features: [
          {
            type: "pocket", side: "bottom",
            footprint_mm: [20, 15, 80, 45], depth_mm: 4,
            floor_z_mm: 4, area_mm2: 1800,
          },
          {
            type: "drill", side: "bottom",
            footprint_mm: [45, 25, 55, 35], depth_mm: 2,
            floor_z_mm: 6, centre_mm: [50, 30], dia_mm: 10,
            start_depth_mm: 4,
          },
          {
            type: "drill", side: "bottom",
            footprint_mm: [47.5, 27.5, 52.5, 32.5], depth_mm: 5,
            floor_z_mm: 11, centre_mm: [50, 30], dia_mm: 5,
            start_depth_mm: 6,
          },
        ],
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

  test("no flip / no flown side-B work: stripped + named hand tap, never side A", () => {
    const noFlip = synthetic([5, 5]);
    noFlip.job.flip_registration = {
      sheets: [{ sheet: 0, status: "refused", thickness_mm: 12, registration_holes: [] }],
    };
    synthesizeSideB(noFlip.job as never, [noFlip.plan as never]);
    expect(noFlip.job.layers.some((l: Obj) => l.operation === "thread_milling")).toBe(false);
    expect(noFlip.plan.layers.some((l: Obj) => l.operation === "thread_milling")).toBe(false);
    expect(noFlip.job.flags.some((f: string) =>
      f.includes("thread_milling_not_flown") &&
      f.toLowerCase().includes("hand tap"))).toBe(true);

    const noWork = synthetic([5, 5]);
    noWork.job.parts[0].bottom_features = [];
    synthesizeSideB(noWork.job as never, [noWork.plan as never]);
    expect(noWork.job.layers.some((l: Obj) => l.operation === "thread_milling")).toBe(false);
    expect(noWork.plan.layers.some((l: Obj) => l.operation === "thread_milling")).toBe(false);
    expect(noWork.job.flags.some((f: string) =>
      f.includes("thread_milling_not_flown") &&
      f.toLowerCase().includes("hand tap"))).toBe(true);
  });

  test("tab band: stripped + named; clear flies side B pocket<counterbore<drill<thread<profile", () => {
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
    const idx = (pred: (l: Obj) => boolean) => ok.plan.layers.findIndex(pred);
    const pocketIdx = idx((l) => l.layer.includes("SIDE_B_POCKET"));
    const cboreIdx = idx((l) => l.layer.includes("SIDE_B_DRILL_D10"));
    const drillIdx = idx((l) => l.layer.includes("SIDE_B_DRILL_D5"));
    const tmIdx = idx((l) => l.operation === "thread_milling");
    const profIdx = idx((l) => l.operation === "profile");
    expect(pocketIdx).toBeGreaterThanOrEqual(0);
    expect(cboreIdx).toBeGreaterThan(pocketIdx);
    expect(drillIdx).toBeGreaterThan(cboreIdx);
    expect(tmIdx).toBeGreaterThan(drillIdx);
    expect(profIdx).toBeGreaterThan(tmIdx);
    expect(ok.job.flags.some((f: string) =>
      f.includes("SIDE-B THREAD") && f.includes("M6x1.0") &&
      f.toLowerCase().includes("bottom pocket floor") &&
      f.toLowerCase().includes("counterbore"))).toBe(true);
  });

  test("wrong-handed / narrow-cbore / short-clearance / over-deep record: stripped + named at synthesis", () => {
    for (const patch of [
      { handedness: "left" },
      { counterbore_dia_mm: 5.5 },
      { counterbore_depth_mm: 0 },
      { pocket_wall_clearance_mm: 4 },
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

describe("bottom pocket counterbore thread milling e2e", () => {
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

  test("blind sheet: side-B pocket<counterbore<drill<thread<profile, RH helix, gcode+sim both setups clean; flag-off none", async () => {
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
    expect(planTm.note.toLowerCase()).toContain("counterbore");
    const ops = job.toolpaths.operations as Obj[];
    const pocketIdx = ops.findIndex((o) => o.layer.includes("SIDE_B_POCKET"));
    const cboreIdx = ops.findIndex((o) => o.layer.includes("SIDE_B_DRILL_D10"));
    const drillIdx = ops.findIndex((o) => o.layer.includes("SIDE_B_DRILL_D5"));
    const tmIdx = ops.findIndex((o) => o.operation === "thread_milling");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planTm.layer.split("__")[0]),
    );
    expect(pocketIdx).toBeGreaterThanOrEqual(0);
    expect(cboreIdx).toBeGreaterThan(pocketIdx);
    expect(drillIdx).toBeGreaterThan(cboreIdx);
    expect(tmIdx).toBeGreaterThan(drillIdx);
    expect(ops[tmIdx]!.side).toBe("B");
    expect(profIdx).toBeGreaterThan(tmIdx);
    expect(ops.filter((o) => o.layer.includes("SIDE_B_DRILL_D10")).length).toBe(1);
    expect(ops.filter((o) =>
      o.operation === "pocket" && o.layer.includes("SIDE_B_POCKET_D")).length)
      .toBeGreaterThanOrEqual(1);
    expect(new Set(ops.filter((o) =>
      o.operation === "pocket" && o.layer.includes("SIDE_B_POCKET_D"))
      .map((o) => o.layer)).size).toBe(1);
    // Blind depth 3.5 + runout pitch both ends.
    expectRightHandHelix(ops[tmIdx]!, 5.5);
    expect(ops[tmIdx]!.notes.join(" ")).toContain("M6x1.0");
    expect(ops[tmIdx]!.notes.join(" ").toLowerCase()).toContain("bottom pocket floor");
    expect(ops[tmIdx]!.notes.join(" ").toLowerCase()).toContain("counterbore");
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
      `bottom pocket counterbore thread e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile wrong-handed/narrow-cbore/short-clearance/over-deep record + wrong-mirror moves: generator/sim fail by name", async () => {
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
      { counterbore_dia_mm: 5.5 },
      { counterbore_depth_mm: 0 },
      { pocket_wall_clearance_mm: 4 },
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
