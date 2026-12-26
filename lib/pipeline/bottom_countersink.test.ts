// v428bottomcountersink — bottom + pocket-floor
// countersink flown opt-in (Round 21 refill).
//
// Verify-first census on base v4 6d643109 (probe,
// TMPDIR=tmp-scratch, node_modules copied
// bottominternalroundover sibling, never bun install;
// raw-kernel plate 100x60x12):
// - bottom (D6 hole, cone wide D12 depth 3 at bottom
//   face): DRILL_D6.00_D9.00 + PROFILE_THRU, drill-press
//   countersink post; fly => countersink_not_flown
//   "bottom countersink ... side-B work or drill-press
//   post", post stands — even with a bottom pocket on
//   the part (bottomPocket) whose flip setup exposes
//   that face.
// - pocketFloor (pocket floor Z6, cone top D12 depth 3
//   opening in the floor, D6 hole to the bottom):
//   POCKET_D6.00 + PROFILE_THRU only; post is chamfer/
//   pocket-floor cnc_3d, hole censused blind_bottom
//   HOLE NOT FROM TOP + bottom_features drill D6
//   depth 3 (no drill layer — the through hole under
//   the cone is mis-censused as second-side work);
//   fly => countersink_ambiguous "does not open on
//   the top face (pocket-floor/internal cone)".
// - bottomCounterbore (flat D12 depth 3 at bottom over
//   D6): DRILL_D6.00_D9.00 + bottom drill D12 censused,
//   fly names nothing (no flat-counterbore naming).
// - pocketCounterbore (flat D12 in pocket floor):
//   POCKET + DRILL_D12.00_D3.00_START6.00 flown, D6
//   blind_bottom censused, fly names nothing.
// - bottomWide (cone D24 depth 9): not_flown bottom
//   (reach never priced), post stands.
// - pocketClipped (cone crossing pocket wall):
//   countersink_ambiguous clipped, post stands.
// - bottomTaper (full-height cone, no cylinder):
//   countersink_ambiguous taper, THROUGH_CUT + post.
//
// Slice shape (M2): opt-in only (existing countersink
// config, default off byte-identical, recorded V-bit
// only via selectVBit, never invented). Bottom cone
// measured (hole dia, cone dia/depth, included angle,
// opening Z) -> COUNTERSINK_SIDE_B layer
// (est.countersink.edge="bottom") flown by plan
// synthesis ONLY in a ready flip setup with flown
// side-B work, after side-B pocket/drill, before
// side-B profile, mirrored; no flip / no flown side-B
// work / registration-hole disc collision / tab-band
// edge collision strips + countersink_not_flown named
// with remedy (drill press), never side A. Pocket-
// floor cone measured against its pocket floor
// (floor Z, tip margin to hole floor/bottom) ->
// COUNTERSINK_POCKET layer start_depth = pocket
// depth, depends_on pocket, flown after pocket
// clearing (and the corrected drill from the pocket
// floor) before profile; flown correction re-censuses
// the through hole under the cone as an internal
// drill from the pocket floor (no HOLE NOT FROM TOP,
// no bottom drill census). Counterbore (flat, bottom
// or pocket-floor), taper, clipped cone, wider than
// bit reach, angle mismatch, no recorded tool, blind
// hole floor above the apex (tip-through): named
// countersink_not_flown/ambiguous with binding reason
// + remedy, post stands, never guessed. Top
// countersink/chamfer/roundover never double-flown
// (circular-chamfer census leaves a pocket-floor hole
// cone countersink-owned when countersink.fly is on).
// Generator: plunge on axis in the opening frame
// (mirrored side B / pocket-floor start depth),
// hostile over-deep/wrong-angle record refused by
// name, neighbour/clamp disc collision refused.
// Sim: design cone/envelope from measured record +
// plan tool, never moves; bottom void below the
// design ceiling in the side-A overlay; hostile
// record drops -> countersink_record_missing.
//
// E2E LEGS: bottom sheet (side-B pocket, then
// countersink side B, then side-B profile) + pocket-
// floor plan->toolpaths->gcode both setups verified
// -> sim ok gouge 0 failed_probes 0 side_b pass, post
// consumed; no-flip hostile stripped+named, no cut;
// flag-off byte-identical; top control unchanged.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/bottom_countersink.test.ts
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
import { buildCountersink } from "../execution/toolpaths.ts";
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
  root = mkdtempSync(join(SCRATCH, "bottomcsink-"));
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
    // Bottom cone D12 depth 3 at (50,30), D6 hole above.
    bottom: () => cutAll([cyl(50, 30, -1, 3, 14), cone(50, 30, -1, 7, 3, 4)]),
    // Bottom pocket x20..50 depth 4 + bottom cone D10
    // depth 2 at (70,30) (depth < tab band).
    bottomPocket: () =>
      cutAll([
        cyl(70, 30, -1, 3, 14), cone(70, 30, -1, 6, 3, 3),
        box(20, 15, -1, 30, 30, 5),
      ]),
    // Circular pocket floor Z6 (no sharp-corner wedge
    // residual in sim), cone top D12 depth 3 in floor,
    // D6 hole through to bottom.
    pocketFloor: () =>
      cutAll([cyl(50, 30, 6, 20, 7), cyl(50, 30, -1, 3, 14), cone(50, 30, 3, 3, 7, 4)]),
    // Blind hole floor Z2 above cone apex Z0: tip-through.
    pocketBlindShallow: () =>
      cutAll([box(25, 10, 6, 50, 40, 7), cyl(50, 30, 2, 3, 1.5), cone(50, 30, 3, 3, 7, 4)]),
    bottomCounterbore: () => cutAll([cyl(50, 30, -1, 3, 14), cyl(50, 30, -1, 6, 4)]),
    pocketCounterbore: () =>
      cutAll([box(25, 10, 6, 50, 40, 7), cyl(50, 30, -1, 3, 14), cyl(50, 30, 3, 6, 4)]),
    // Bottom cone D24 depth 9 — past 12.7 bit reach.
    bottomWide: () => cutAll([cyl(50, 30, -1, 3, 14), cone(50, 30, -1, 13, 3, 10)]),
    // Cone crossing the pocket wall x75.
    pocketClipped: () =>
      cutAll([box(25, 10, 6, 50, 40, 7), cyl(72, 30, -1, 3, 14), cone(72, 30, 3, 3, 7, 4)]),
    bottomTaper: () => cutAll([cone(50, 30, -1, 6.25, 2.75, 14)]),
    // Top control.
    top: () => cutAll([cyl(50, 30, -1, 3, 14), cone(50, 30, 9, 3, 7, 4)]),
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
  for (const [sheet, part] of [["sheetBottom", "bottomPocket"], ["sheetNoFlip", "bottom"]] as const) {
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

const csLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "countersink") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY90 = { countersink: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 12.7 } };

describe("bottom/pocket-floor countersink detection", () => {
  test("default off: bottom + pocket-floor byte-identical control, post stands", async () => {
    const b = await classify("bottomPocket");
    expect(csLayers(b)).toEqual([]);
    expect(b.flags.some((f) => f.includes("countersink_"))).toBe(false);
    expect(b.post_process.some((p) => p.feature === "countersink")).toBe(true);
    const pf = await classify("pocketFloor");
    expect(csLayers(pf)).toEqual([]);
    expect(pf.flags.some((f) => f.includes("countersink_"))).toBe(false);
    expect(pf.post_process.length).toBeGreaterThan(0);
    expect(pf.layers.map((l) => l.layer)).toEqual(["POCKET_D6.00", "PROFILE_THRU"]);
  }, 60_000);

  test("bottom opt-in + recorded V-bit: SIDE_B layer measured, post consumed", async () => {
    const man = await classify("bottomPocket", FLY90);
    const cs = csLayers(man);
    expect(cs.length).toBe(1);
    expect(cs[0]!.layer).toContain("COUNTERSINK_SIDE_B");
    expect(cs[0]!.centres).toEqual([[70, 30]]);
    expect(cs[0]!.est.countersink.edge).toBe("bottom");
    expect(cs[0]!.est.countersink.hole_dia_mm).toBeCloseTo(6, 3);
    expect(cs[0]!.est.countersink.top_dia_mm).toBeCloseTo(10, 2);
    expect(cs[0]!.est.countersink.depth_mm).toBeCloseTo(2, 3);
    expect(cs[0]!.est.countersink.included_angle_deg).toBeCloseTo(90, 1);
    expect(cs[0]!.est.countersink.apex_depth_mm).toBeCloseTo(5, 3);
    const flag = flagWith(man, "countersink_detected");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("bottom");
    expect(flag!.toLowerCase()).toContain("side-b");
    expect(man.post_process.some((p) => p.feature === "countersink")).toBe(false);
  }, 60_000);

  test("bottom no tool / mismatch / wider than reach: NOT FLOWN named, post stands", async () => {
    const noTool = await classify("bottom", { countersink: { fly: true } });
    expect(csLayers(noTool)).toEqual([]);
    expect(flagWith(noTool, "countersink_not_flown")!.toLowerCase()).toMatch(/v-bit|tool/);
    expect(noTool.post_process.some((p) => p.feature === "countersink")).toBe(true);
    const mismatch = await classify("bottom", {
      countersink: { fly: true, vbit_angle_deg: 60, vbit_dia_mm: 12.7 },
    });
    expect(csLayers(mismatch)).toEqual([]);
    const mf = flagWith(mismatch, "countersink_not_flown")!;
    expect(mf).toContain("90");
    expect(mf).toContain("60");
    const wide = await classify("bottomWide", FLY90);
    expect(csLayers(wide)).toEqual([]);
    expect(flagWith(wide, "countersink_not_flown")!.toLowerCase()).toMatch(/reach|radius|dia/);
    expect(wide.post_process.some((p) => p.feature === "countersink")).toBe(true);
  }, 60_000);

  test("pocket-floor opt-in: POCKET layer after pocket, hole census corrected, post consumed", async () => {
    const man = await classify("pocketFloor", FLY90);
    const cs = csLayers(man);
    expect(cs.length).toBe(1);
    expect(cs[0]!.layer).toContain("COUNTERSINK_POCKET");
    expect(cs[0]!.centres).toEqual([[50, 30]]);
    expect(cs[0]!.start_depth).toBeCloseTo(6, 3);
    expect(cs[0]!.est.countersink.edge).toBe("pocket_floor");
    expect(cs[0]!.est.countersink.top_dia_mm).toBeCloseTo(12, 2);
    expect(cs[0]!.est.countersink.depth_mm).toBeCloseTo(3, 3);
    expect(cs[0]!.est.countersink.opening_z_mm).toBeCloseTo(6, 3);
    expect(cs[0]!.depends_on).toContain("POCKET");
    const flag = flagWith(man, "countersink_detected")!;
    expect(flag.toLowerCase()).toContain("pocket");
    expect(man.post_process).toEqual([]);
    // Hole correction: drilled from pocket floor, not
    // second-side census.
    expect(man.layers.some((l) => l.layer.startsWith("DRILL_D6.00"))).toBe(true);
    expect(man.flags.some((f) => f.includes("HOLE NOT FROM TOP"))).toBe(false);
    expect((man.bottom_features ?? []).some(
      (f: Obj) => f.type === "drill" && f.dia_mm === 6,
    )).toBe(false);
  }, 60_000);

  test("pocket-floor no tool / blind tip-through: NOT FLOWN named, post + census stand", async () => {
    const noTool = await classify("pocketFloor", { countersink: { fly: true } });
    expect(csLayers(noTool)).toEqual([]);
    expect(flagWith(noTool, "countersink_not_flown")).toBeDefined();
    expect(noTool.post_process.length).toBeGreaterThan(0);
    const shallow = await classify("pocketBlindShallow", FLY90);
    expect(csLayers(shallow)).toEqual([]);
    const sf = flagWith(shallow, "countersink_not_flown")!;
    expect(sf.toLowerCase()).toMatch(/tip|apex|floor|gouge/);
  }, 60_000);

  test("hostile named: counterbore flat (bottom+pocket), taper, clipped — no layer guessed", async () => {
    for (const name of ["bottomCounterbore", "pocketCounterbore"]) {
      const man = await classify(name, FLY90);
      expect(csLayers(man)).toEqual([]);
      const f = flagWith(man, "countersink_ambiguous")!;
      expect(f.toLowerCase()).toMatch(/counterbore|spotface|flat/);
    }
    const taper = await classify("bottomTaper", FLY90);
    expect(csLayers(taper)).toEqual([]);
    expect(flagWith(taper, "countersink_ambiguous")!.toLowerCase()).toContain("taper");
    const clipped = await classify("pocketClipped", FLY90);
    expect(csLayers(clipped)).toEqual([]);
    expect(flagWith(clipped, "countersink_ambiguous")).toBeDefined();
    expect(clipped.post_process.some((p) => p.feature === "countersink")).toBe(true);
  }, 60_000);

  test("top control unchanged; chamfer fly does not double-fly pocket cone", async () => {
    const top = await classify("top", FLY90);
    const cs = csLayers(top);
    expect(cs.length).toBe(1);
    expect(cs[0]!.layer).not.toContain("SIDE_B");
    expect(cs[0]!.layer).not.toContain("POCKET");
    const both = await classify("pocketFloor", {
      ...FLY90,
      chamfer: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 12.7 },
    });
    expect(csLayers(both).length).toBe(1);
    expect(both.layers.some((l) => l.operation === "chamfer")).toBe(false);
  }, 60_000);
});

describe("bottom countersink synthesis hostile (unit)", () => {
  function synthetic(hole: [number, number], depth: number, centre: [number, number] = [70, 30]) {
    const topDia = 6 + 2 * depth;
    const job: Obj = {
      layers: [
        {
          layer: "P01__PROFILE_THRU", part: "P01", operation: "profile",
          start_depth: 0, cut_depth: 12, segment_count: 4,
          est: { bbox_mm: [10, 10, 110, 70] },
        },
        {
          layer: `P01__COUNTERSINK_SIDE_B_D${topDia.toFixed(2)}_H6.00_A90`,
          part: "P01", operation: "countersink",
          start_depth: 0, cut_depth: topDia / 2, segment_count: 1,
          centres: [centre], diameter: topDia,
          est: {
            bbox_mm: [centre[0] - topDia / 2, centre[1] - topDia / 2,
              centre[0] + topDia / 2, centre[1] + topDia / 2],
            vbit_angle_deg: 90, vbit_dia_mm: 12.7,
            countersink: {
              hole_dia_mm: 6, top_dia_mm: topDia, depth_mm: depth,
              included_angle_deg: 90, apex_depth_mm: topDia / 2,
              tool_source: "config", edge: "bottom", opening_z_mm: 0,
            },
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
        id: "VB90-12.70", kind: "v-bit", dia_mm: 12.7, angle_deg: 90,
        name: "VB", feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
        stepdown_mm: 3, stepover_mm: 5, tool_number: 2,
      }],
      layers: [
        {
          layer: job.layers[1].layer, operation: "countersink", kind: "v-bit",
          tool_id: "VB90-12.70", seconds: 10, allowance_mm: 0,
          overcut_mm_per_side: 0, tabs: null, note: "",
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

  test("registration hole inside cone disc: stripped + named, pocket still flies", () => {
    const { job, plan } = synthetic([74, 30], 2);
    synthesizeSideB(job as never, [plan as never]);
    expect(job.layers.some((l: Obj) => l.operation === "countersink")).toBe(false);
    expect(plan.layers.some((l: Obj) => l.operation === "countersink")).toBe(false);
    const flag = job.flags.find((f: string) => f.includes("countersink_not_flown"));
    expect(flag).toBeDefined();
    expect(flag).toContain("registration hole");
    expect(plan.layers.some((l: Obj) => l.layer.includes("SIDE_B_POCKET"))).toBe(true);
  });

  test("cone disc at profile edge deeper than tab band: stripped + named; clear flies side B", () => {
    const tab = synthetic([5, 5], 3.5, [104, 30]);
    synthesizeSideB(tab.job as never, [tab.plan as never]);
    expect(tab.job.layers.some((l: Obj) => l.operation === "countersink")).toBe(false);
    expect(tab.job.flags.some((f: string) =>
      f.includes("countersink_not_flown") && f.includes("tab"))).toBe(true);

    const ok = synthetic([5, 5], 2);
    synthesizeSideB(ok.job as never, [ok.plan as never]);
    const planCs = ok.plan.layers.find((l: Obj) => l.operation === "countersink");
    expect(planCs).toBeDefined();
    expect(planCs.side).toBe("B");
    const pocketIdx = ok.plan.layers.findIndex((l: Obj) => l.layer.includes("SIDE_B_POCKET"));
    const profIdx = ok.plan.layers.findIndex((l: Obj) => l.operation === "profile");
    expect(pocketIdx).toBeGreaterThanOrEqual(0);
    expect(pocketIdx).toBeLessThan(ok.plan.layers.indexOf(planCs));
    expect(ok.plan.layers.indexOf(planCs)).toBeLessThan(profIdx);
    expect(ok.job.flags.some((f: string) => f.includes("SIDE-B COUNTERSINK FLOWN"))).toBe(true);
  });

  test("generator hostile: over-deep / wrong-angle record refused by name", () => {
    const layer: Obj = {
      layer: "COUNTERSINK_SIDE_B_D10.00_H6.00_A90", part: "P01",
      operation: "countersink", start_depth: 0, cut_depth: 9,
      centres: [[70, 30]], diameter: 10,
      est: {
        vbit_angle_deg: 90, vbit_dia_mm: 12.7,
        countersink: {
          hole_dia_mm: 6, top_dia_mm: 10, depth_mm: 2,
          included_angle_deg: 90, apex_depth_mm: 9,
          tool_source: "config", edge: "bottom",
        },
      },
    };
    const tool: Obj = {
      id: "VB90-12.70", kind: "v-bit", dia_mm: 12.7, angle_deg: 90,
      feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
    };
    const part: Obj = { name: "P01", top_z: 12 };
    expect(() =>
      buildCountersink(layer as never, {} as never, tool as never, part as never, 20, []),
    ).toThrow(/countersink_record_mismatch|apex/);
    layer.est.countersink.apex_depth_mm = 5;
    layer.est.countersink.included_angle_deg = 60;
    expect(() =>
      buildCountersink(layer as never, {} as never, tool as never, part as never, 20, []),
    ).toThrow(/countersink_record_mismatch|angle/);
  });
});

describe("bottom/pocket-floor countersink e2e", () => {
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

  test("bottom sheet: side-B pocket < countersink < profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY90 },
      "240x140x12",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const chosen = job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen);
    const planCs = chosen.layers.find((l: Obj) => l.operation === "countersink");
    expect(planCs).toBeDefined();
    expect(planCs.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const pocketIdx = ops.findIndex((o) => o.layer.includes("SIDE_B_POCKET"));
    const csIdx = ops.findIndex((o) => o.operation === "countersink");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planCs.layer.split("__")[0]),
    );
    expect(pocketIdx).toBeGreaterThanOrEqual(0);
    expect(csIdx).toBeGreaterThan(pocketIdx);
    expect(ops[csIdx]!.side).toBe("B");
    expect(ops[csIdx]!.moves.length).toBeGreaterThan(0);
    expect(ops[csIdx]!.z_top_mm).toBeCloseTo(12, 3);
    expect(ops[csIdx]!.z_bottom_mm).toBeCloseTo(7, 3);
    expect(profIdx).toBeGreaterThan(csIdx);
    expect(job.flags.some((f: string) => f.includes("countersink_not_flown"))).toBe(false);
    expect((job.post_process ?? []).some((p: Obj) => p.feature === "countersink")).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    const sideB = gcodeFiles.find((f) => f.includes("side-b"));
    const sideA = gcodeFiles.find((f) => f.includes("side-a"));
    expect(sideA).toBeDefined();
    expect(sideB).toBeDefined();
    expect(readFileSync(join(out, "gcode", sideB!), "utf-8")).toContain("VB90-12.70");
    expect(readFileSync(join(out, "gcode", sideA!), "utf-8")).not.toContain("VB90-12.70");

    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `bottom countersink e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} side_b ${(sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict} ` +
      `extra ${sim.validation?.parts?.map((p: Obj) => p.extra_volume_mm3).join("/")} ` +
      `oopsie ${sim.validation?.parts?.map((p: Obj) => p.oopsie_volume_mm3).join("/")}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect((sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict).toBe("pass");
  }, 300_000);

  test("hostile no flip: stripped + named with remedy, no countersink cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("sheetNoFlip")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY90 },
      "240x140x12",
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) => f.includes("countersink_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b|drill press/);
    expect(job.layers.some((l: Obj) => l.operation === "countersink")).toBe(false);
    const chosen = job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen);
    expect(chosen.layers.some((l: Obj) => l.operation === "countersink")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some((o: Obj) => o.operation === "countersink")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);

  test("pocket-floor: pocket < drill < countersink < profile, gcode verified, sim clean; flag-off none", async () => {
    const on = await runJob(
      "e2e-pocket", steps.get("pocketFloor")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY90 },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const ops = job.toolpaths.operations as Obj[];
    const pocketIdx = ops.findIndex((o) => o.operation === "pocket");
    const csIdx = ops.findIndex((o) => o.operation === "countersink");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(pocketIdx).toBeGreaterThanOrEqual(0);
    expect(csIdx).toBeGreaterThan(pocketIdx);
    expect(csIdx).toBeLessThan(profIdx);
    expect(ops[csIdx]!.z_top_mm).toBeCloseTo(6, 3);
    expect(ops[csIdx]!.z_bottom_mm).toBeCloseTo(0, 3);
    expect((job.post_process ?? []).length).toBe(0);

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `pocket-floor countersink e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
      `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);

    const off = await runJob(
      "e2e-pocket-off", steps.get("pocketFloor")!,
      { toolplan: { tool_change_seconds: 120 } },
    );
    const offJob = readJob(off.out);
    expect(offJob.layers.some((l: Obj) => l.operation === "countersink")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("countersink_detected"))).toBe(false);
  }, 300_000);
});
