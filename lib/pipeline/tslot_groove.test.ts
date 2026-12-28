// v428tslotgroove — modeled T-slot groove flown
// opt-in (Round 29 refill).
//
// Verify-first on base v4 0c94feac (probe, TMPDIR=
// tmp-scratch, node_modules copied keyholeslot sibling,
// never bun install; raw-kernel plate 120x70x16, entry
// widening 18x18 r4 at (25,35), top slot width 8 to end
// centre (87,35), lip 5, undercut width 16 height 5,
// floor depth 10):
// - top: POCKET_D10.00 depth 10 whose outline is the
//   FLOOR union (bbox x16..95 y26..44, area 1256.84) +
//   PROFILE_THRU — pocket-clearing that outline destroys
//   both retaining lips; five POCKET NOT FROM TOP
//   (UNDERCUT CEILING) flags name the lip undersides,
//   PARTIAL CYLINDER flags name the entry corners and
//   slot/undercut ends, THROUGH FEATURE MERGED WITH
//   POCKET; no T-slot layer/flag named.
// - no-entry groove (flat closed start, no widening):
//   POCKET_D10.00 floor-union bbox x25..95 y27..43 +
//   PROFILE, undercut-ceiling flags, no entry named —
//   a T-slot bit plunged at the slot end would cut
//   through the lips, unnamed today.
// - merged wide opening (slot width 18 over undercut
//   16, no lip): two pockets, unnamed.
// - tslot config key: not flown today (census stands).
//
// Slice shape (M2): opt-in ONLY (config tslot.fly=
// true, default off byte-identical). The classifier
// measures entry widening centre/width/length/corner
// radius, groove centreline/endpoints/direction, top
// slot width, lip thickness, undercut width/height
// and floor depth from the solid faces (slot/undercut
// end cylinders + side walls + entry pad walls + lip/
// floor planes, never assumed) and flies only with a
// recorded config/crib T-slot bit whose cutter dia =
// undercut width, neck dia clears the slot, cutter
// height = undercut height (tool data never invented).
// The census pocket artifact is replaced by an entry/
// slot pocket on the TOP-OPENING outline cleared to
// the floor (lip strips both sides stand), then the
// TSLOT layer plunges the cutter in the entry
// widening, traverses the groove at undercut depth,
// returns to the entry and retracts, before profile;
// each groove named in flag/plan/op notes. Bottom
// grooves fly side B only in a ready flip (entry/slot
// side-B pocket first), stripped+named without one,
// never side A. No tool, cutter/neck/height mismatch,
// no entry widening, entry too small, lip too thin/
// thick for the recorded neck, slot too narrow,
// undercut wider than cutter, merged opening with no
// lip, neighbour/profile clearance, clamp/
// registration/tab collision, hostile record:
// tslot_not_flown / tslot_ambiguous named with binding
// reason+remedy, census stands, never guessed;
// keyhole/plain pocket/slot/hole ownership unchanged,
// never double-flown. Sim declares exactly the
// validated undercut capsule band from the measured
// record; hostile record fails by name in generator+
// sim; undeclared overcut (lip cut) still gouge/oopsie.
//
// E2E LEGS: top sheet entry/slot pocket < tslot plunge/
// traverse/return < profile, gcode verified, sim ok
// gouge 0 failed_probes 0 lips preserved; bottom sheet
// side-B pocket < tslot < side-B profile both setups;
// flag-off byte-identical (no tslot layer/flag);
// no-flip bottom stripped+named; hostile record/
// moves/clamp refuse by name.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/tslot_groove.test.ts
import {
  describe, test, expect, beforeAll, afterAll, afterEach,
} from "bun:test";
// fullpass_h3_env_gc (v428fullpassh3env): e2e legs run
// back to back in one bun process and peak RSS grows leg
// over leg (bead_edge OOM-killed solo at 3869 MB in its
// second e2e sim); force a full GC between tests so each
// leg starts from a collected heap. Assertions unchanged.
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

interface GrooveSpec {
  edge?: "top" | "bottom";
  entry?: [number, number];
  end?: [number, number];
  slotR?: number;
  underR?: number;
  lip?: number;
  underH?: number;
  padW?: number;
  padL?: number;
  noEntry?: boolean;
}

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "tslotgroove-"));
  home = join(root, "home");
  mkdirSync(home, { recursive: true });
  for (const f of ["machine.json", "clamps.json"]) {
    copyFileSync(join(FIXTURE, f), join(home, f));
  }
  kernel = await createKernel();
  const raw = kernel.raw;
  const plate = () =>
    raw.makeBoxFromCorners({ x: 0, y: 0, z: 0 }, { x: 120, y: 70, z: 16 });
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
  // Axis-aligned T-slot groove cutters (entry -> end
  // along x or y). Depths measure from the opening
  // face: lip band 0..lip, undercut lip..lip+underH,
  // entry widening 0..floor.
  const grooveCutters = (s: GrooveSpec = {}): ShapeHandle[] => {
    const edge = s.edge ?? "top";
    const [ex, ey] = s.entry ?? [25, 35];
    const [sx, sy] = s.end ?? [87, 35];
    const slotR = s.slotR ?? 4;
    const underR = s.underR ?? 8;
    const lip = s.lip ?? 5;
    const underH = s.underH ?? 5;
    const floor = lip + underH;
    const alongX = Math.abs(sx - ex) >= Math.abs(sy - ey);
    // Depth-from-opening-face -> z band [lo, hi].
    const zBand = (d0: number, d1: number): [number, number] =>
      edge === "top" ? [16 - d1, 16 - d0] : [d0, d1];
    // Box in (along, perp) coords about the centreline.
    const boxAP = (
      a0: number, p0: number, a1: number, p1: number,
      d0: number, d1: number,
    ) => {
      const [z0, z1] = zBand(d0, d1);
      return alongX
        ? box(ex + a0, ey + p0, z0, ex + a1, ey + p1, z1)
        : box(ex + p0, ey + a0, z0, ex + p1, ey + a1, z1);
    };
    const cylAP = (
      a: number, p: number, r: number, d0: number, d1: number,
    ) => {
      const [z0, z1] = zBand(d0, d1);
      return alongX
        ? cyl(ex + a, ey + p, z0, r, z1 - z0)
        : cyl(ex + p, ey + a, z0, r, z1 - z0);
    };
    const len = Math.hypot(sx - ex, sy - ey);
    const cs: ShapeHandle[] = [];
    if (!s.noEntry) {
      const padW = s.padW ?? 18;
      const padL = s.padL ?? 18;
      const r = 4;
      cs.push(
        boxAP(-padL / 2 + r, -padW / 2, padL / 2 - r, padW / 2, -1, floor),
        boxAP(-padL / 2, -padW / 2 + r, padL / 2, padW / 2 - r, -1, floor),
      );
      for (const a of [-padL / 2 + r, padL / 2 - r]) {
        for (const p of [-padW / 2 + r, padW / 2 - r]) {
          cs.push(cylAP(a, p, r, -1, floor));
        }
      }
    }
    cs.push(
      boxAP(0, -slotR, len, slotR, -1, lip),
      cylAP(len, 0, slotR, -1, lip),
      boxAP(0, -underR, len, underR, lip, floor),
      cylAP(len, 0, underR, lip, floor),
    );
    return cs;
  };
  const variants: Record<string, () => ShapeHandle> = {
    top: () => cutAll(grooveCutters()),
    bottom: () => cutAll(grooveCutters({ edge: "bottom" })),
    vertical: () => cutAll(grooveCutters({ entry: [60, 18], end: [60, 52] })),
    two: () => cutAll([
      ...grooveCutters({ entry: [25, 20], end: [87, 20] }),
      ...grooveCutters({ entry: [25, 50], end: [87, 50] }),
    ]),
    noEntry: () => cutAll(grooveCutters({ noEntry: true })),
    smallPad: () => cutAll(grooveCutters({ padW: 16.2, padL: 16.2 })),
    thinLip: () => cutAll(grooveCutters({ lip: 1 })),
    thickLip: () => cutAll(grooveCutters({ lip: 8 })),
    narrowSlot: () => cutAll(grooveCutters({ slotR: 3.2 })),
    wideUnder: () => cutAll(grooveCutters({ underR: 9, padW: 20, padL: 20 })),
    merged: () => cutAll(grooveCutters({ slotR: 9 })),
    neighbourHole: () => cutAll([...grooveCutters(), cyl(70, 46, -1, 3, 18)]),
    edgeClose: () => cutAll(grooveCutters({ entry: [10, 35], end: [72, 35] })),
    // Keyhole control: entry D12, slot 6, undercut 10x3.
    keyhole: () => cutAll([
      cyl(35, 35, 10, 6, 7),
      box(35, 32, 13, 60, 38, 17), cyl(60, 35, 13, 3, 4),
      box(35, 30, 10, 60, 40, 13), cyl(60, 35, 10, 5, 3),
    ]),
    plainPocket: () => cutAll([
      box(35, 31, 12, 87, 39, 17), cyl(87, 35, 12, 4, 5),
      cyl(35, 35, 12, 4, 5),
    ]),
    plainHole: () => cutAll([cyl(35, 35, -1, 3, 18)]),
    thruSlot: () => cutAll([
      box(35, 31, -1, 87, 39, 17), cyl(87, 35, -1, 4, 18),
      cyl(35, 35, -1, 4, 18),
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

const tsLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "tslot") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = {
  tslot: {
    fly: true, cutter_dia_mm: 16, neck_dia_mm: 7, cutter_height_mm: 5,
  },
};

describe("tslot groove detection (v428tslotgroove)", () => {
  test("config: tslot.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences({ tslot: FLY.tslot }, "test") as Obj;
    expect(ok.tslot.fly).toBe(true);
    expect(() =>
      validatePreferences({ tslot: { fly: "yes" } }, "test"),
    ).toThrow(/tslot/);
    expect(() =>
      validatePreferences(
        { tslot: { fly: true, cutter_dia_mm: 16 } }, "test",
      ),
    ).toThrow(/tslot/);
    expect(() =>
      validatePreferences(
        {
          tslot: {
            fly: true, cutter_dia_mm: 7, neck_dia_mm: 16,
            cutter_height_mm: 5,
          },
        },
        "test",
      ),
    ).toThrow(/tslot/);
  });

  test("default off: base census byte-identical, lip-destroying pocket stands unnamed", async () => {
    const { man } = await classify("top");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D10.00", "PROFILE_THRU",
    ]);
    expect(tsLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("tslot"))).toBe(false);
    expect(flagWith(man, "UNDERCUT CEILING")).toBeDefined();
    const bottom = await classify("bottom");
    expect(tsLayers(bottom.man)).toEqual([]);
    expect(bottom.man.flags.some((f) => f.includes("tslot"))).toBe(false);
    expect(flagWith(bottom.man, "UNDERCUT CEILING")).toBeDefined();
  }, 120_000);

  test("opt-in + config bit: TSLOT measured, entry/slot pocket on top opening, artifacts consumed", async () => {
    const { man, dxfs } = await classify("top", FLY);
    const ts = tsLayers(man);
    expect(ts.length).toBe(1);
    expect(ts[0]!.layer).toContain("TSLOT");
    expect(ts[0]!.centres).toEqual([[25, 35]]);
    const rec = ts[0]!.est.tslot;
    expect(rec.entry_width_mm).toBeCloseTo(18, 3);
    expect(rec.entry_length_mm).toBeCloseTo(18, 3);
    expect(rec.slot_width_mm).toBeCloseTo(8, 3);
    expect(rec.groove_length_mm).toBeCloseTo(62, 3);
    expect(rec.groove_end_mm).toEqual([87, 35]);
    expect(rec.lip_thickness_mm).toBeCloseTo(5, 3);
    expect(rec.undercut_width_mm).toBeCloseTo(16, 3);
    expect(rec.undercut_height_mm).toBeCloseTo(5, 3);
    expect(rec.floor_depth_mm).toBeCloseTo(10, 3);
    expect(rec.tool_cutter_dia_mm).toBeCloseTo(16, 3);
    expect(rec.tool_neck_dia_mm).toBeCloseTo(7, 3);
    expect(rec.tool_cutter_height_mm).toBeCloseTo(5, 3);
    expect(rec.edge).toBeUndefined();
    expect(dxfs.has(ts[0]!.layer)).toBe(true);
    const pocket = man.layers.find((l) => l.operation === "pocket") as Obj;
    expect(pocket).toBeDefined();
    expect(pocket.cut_depth).toBeCloseTo(10, 3);
    expect(ts[0]!.depends_on).toBe(pocket.layer);
    const flag = flagWith(man, "tslot_detected")!;
    expect(flag).toContain("18.00");
    expect(flag.toLowerCase()).toContain("lip");
    expect(flagWith(man, "UNDERCUT CEILING")).toBeUndefined();
    expect(flagWith(man, "PARTIAL CYLINDER")).toBeUndefined();
    expect(flagWith(man, "THROUGH FEATURE MERGED")).toBeUndefined();
    expect(flagWith(man, "tslot_not_flown")).toBeUndefined();
  }, 60_000);

  test("vertical groove + two grooves: direction measured, each groove named own layer", async () => {
    const v = await classify("vertical", FLY);
    expect(tsLayers(v.man).length).toBe(1);
    expect(tsLayers(v.man)[0]!.est.tslot.groove_end_mm).toEqual([60, 52]);
    expect(tsLayers(v.man)[0]!.est.tslot.groove_length_mm).toBeCloseTo(34, 3);
    const two = await classify("two", FLY);
    expect(tsLayers(two.man).length).toBe(2);
    expect(new Set(tsLayers(two.man).map((l) => l.layer)).size).toBe(2);
    expect(
      two.man.flags.filter((f) => f.includes("tslot_detected")).length,
    ).toBe(2);
  }, 120_000);

  test("crib T-slot bit flies without config tool data", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "TS16.00N7.00H5.00", kind: "t-slot", dia_mm: 16,
          native_label: "16.00 mm", neck_dia_mm: 7,
          head_height_mm: 5, head_bottom_mm: 0,
        },
      ],
    });
    const { man } = await classify("top", { tslot: { fly: true } }, crib as Obj);
    expect(tsLayers(man).length).toBe(1);
    expect(flagWith(man, "tslot_detected")).toContain("crib");
  }, 60_000);

  test("bottom groove: SIDE_B layer measured, entry/slot bottom feature, top artifacts consumed", async () => {
    const { man } = await classify("bottom", FLY);
    const ts = tsLayers(man);
    expect(ts.length).toBe(1);
    expect(ts[0]!.layer).toContain("TSLOT_SIDE_B");
    expect(ts[0]!.est.tslot.edge).toBe("bottom");
    expect(ts[0]!.est.tslot.floor_depth_mm).toBeCloseTo(10, 3);
    expect(man.layers.some((l) => l.layer === "POCKET_D11.00")).toBe(false);
    const bf = (man.bottom_features ?? []) as Obj[];
    expect(bf.length).toBe(1);
    expect(bf[0]!.type).toBe("pocket");
    expect(bf[0]!.depth_mm).toBeCloseTo(10, 3);
    expect(bf[0]!.min_width_mm).toBeCloseTo(8, 3);
    const flag = flagWith(man, "tslot_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
  }, 60_000);

  test("hostile classify: no tool/mismatch/no entry/small entry/thin+thick lip/narrow slot/wide undercut/merged/neighbour/edge named, census stands", async () => {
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
        tslot: { ...FLY.tslot, neck_length_mm: 5 },
      }, /lip|neck/],
      ["narrowSlot", FLY, /slot|neck/],
      ["wideUnder", FLY, /undercut|cutter/],
      ["merged", FLY, /merged|lip|ambiguous/],
      ["neighbourHole", FLY, /neighbour|hole|clearance/],
      ["edgeClose", FLY, /edge|profile|clearance/],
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
      expect(flag!.toLowerCase()).toMatch(re);
      expect(flag!.toLowerCase()).toMatch(
        /remedy|record|name|enlarge|deepen|move|remodel|hand|router/,
      );
    }
  }, 600_000);

  test("keyhole/plain pocket/slot/hole controls unchanged opt-in, no tslot flag; both opt-ins never double-fly", async () => {
    for (const name of ["keyhole", "plainPocket", "plainHole", "thruSlot"]) {
      const { man } = await classify(name, FLY);
      expect(tsLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("tslot"))).toBe(false);
    }
    const hole = await classify("plainHole", FLY);
    expect(hole.man.layers.map((l) => l.layer)).toEqual([
      "DRILL_D6.00_THRU", "PROFILE_THRU",
    ]);
    const both = await classify("top", {
      ...FLY,
      keyhole: {
        fly: true, cutter_dia_mm: 16, neck_dia_mm: 7,
        cutter_height_mm: 5,
      },
    });
    expect(tsLayers(both.man).length).toBe(1);
    expect(
      both.man.layers.filter((l) => l.operation === "keyhole"),
    ).toEqual([]);
  }, 300_000);
});

describe("tslot groove e2e", () => {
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

  test("top sheet: entry/slot pocket < tslot plunge/traverse/return < profile, gcode+sim clean lips preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planTs = chosen(job).layers.find((l: Obj) => l.operation === "tslot");
    expect(planTs).toBeDefined();
    expect(planTs.kind).toBe("t-slot");
    expect(planTs.note.toLowerCase()).toContain("t-slot");
    expect(planTs.note.toLowerCase()).toContain("lip");
    const ops = job.toolpaths.operations as Obj[];
    const pocketIdx = ops.findIndex((o) => o.operation === "pocket");
    const tsIdx = ops.findIndex((o) => o.operation === "tslot");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(pocketIdx).toBeGreaterThanOrEqual(0);
    expect(tsIdx).toBeGreaterThan(pocketIdx);
    expect(profIdx).toBeGreaterThan(tsIdx);
    const moves = ops[tsIdx]!.moves as Obj[];
    const feeds = moves.filter((m) => m.t === "feed");
    // Plunge in entry widening to floor Z6, traverse to
    // groove end (87,35) at floor, return to entry.
    expect(feeds.some((m) =>
      Math.abs(m.x - 25) < 0.01 && Math.abs(m.y - 35) < 0.01 &&
      Math.abs(m.z - 6) < 0.01)).toBe(true);
    expect(feeds.some((m) =>
      Math.abs(m.x - 87) < 0.01 && Math.abs(m.y - 35) < 0.01 &&
      Math.abs(m.z - 6) < 0.01)).toBe(true);
    expect(ops[tsIdx]!.notes.join(" ").toLowerCase()).toContain("lip");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `tslot top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
    expect(offJob.layers.some((l: Obj) => l.operation === "tslot")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("tslot"))).toBe(false);
  }, 300_000);

  test("bottom sheet: side-B entry/slot pocket < tslot < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "240x140x16",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planTs = chosen(job).layers.find((l: Obj) => l.operation === "tslot");
    expect(planTs).toBeDefined();
    expect(planTs.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const pocketIdx = ops.findIndex((o) => o.layer.includes("SIDE_B_POCKET"));
    const tsIdx = ops.findIndex((o) => o.operation === "tslot");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planTs.layer.split("__")[0]),
    );
    expect(pocketIdx).toBeGreaterThanOrEqual(0);
    expect(tsIdx).toBeGreaterThan(pocketIdx);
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
      `tslot bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom groove stripped + named, no tslot cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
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
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const lipCut = JSON.parse(pristine) as Obj;
    for (const o of lipCut.toolpaths.operations) {
      if (o.operation !== "tslot") continue;
      for (const m of o.moves) if (m.t === "feed" && m.z < 11) m.y += 3;
    }
    writeFileSync(jobPath, JSON.stringify(lipCut));
    const simLip = simVerifyEnvelope(out) as Obj;
    expect(simLip.ok).toBe(false);
    expect(
      (simLip.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simLip).toLowerCase().includes("oopsie"),
    ).toBe(true);

    for (const patch of [
      { undercut_width_mm: 18 },
      { lip_thickness_mm: 0.5 },
      { tool_cutter_dia_mm: 18 },
      { floor_depth_mm: 15 },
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
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const ts = job.layers.find((l: Obj) => l.operation === "tslot");
    expect(ts).toBeDefined();
    const [cx, cy] = ts.centres[0];
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP", x_mm: cx + 30, y_mm: cy,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/tslot.*clamp|clamp.*tslot/i);
  }, 300_000);
});
