// v428dovetailgroove — modeled dovetail groove flown
// opt-in (Round 30 refill).
//
// Verify-first on base v4 79956dad (probe, TMPDIR=
// tmp-scratch, node_modules copied tslot sibling, never
// bun install; raw-kernel plate 120x70x16, entry
// widening 18x18 r4 at (25,35), groove top opening
// width 10 widening at 14.04 deg from vertical to
// floor width 16, depth 12, conical end centre
// (87,35)):
// - top: POCKET_D12.00 (suppressed, non-vertical
//   walls) + PROFILE_THRU; PARTIAL CYLINDER entry
//   corners, POCKET SUPPRESSED, SILHOUETTE disjoint,
//   THROUGH FEATURE MERGED, POST-PROCESS chamfer
//   76 deg + tapered wall semi-angle 14.0 deg — the
//   angled retaining walls are unnamed post work and
//   pocket-clearing the floor outline would destroy
//   them; no dovetail layer/flag named. Wall faces
//   measure plane n=(0,+-0.970,-0.243) z4..16, cone
//   end semi-angle -14.04 deg at (87,35).
// - bottom: PROFILE_THRU only + ~26 bottom pocket
//   fragments depth 12 + UNDERCUT CEILING flags +
//   POST-PROCESS chamfer/tapered; no dovetail named.
// - no-entry flat start / open-to-edge / through /
//   merged (opening wider than floor) grooves: same
//   suppressed-pocket/post-process census, entry form
//   unnamed — a dovetail bit plunged at a flat closed
//   start would cut through the angled walls.
// - dovetail config key: unknown-key refusal.
//
// Slice shape (M2): opt-in ONLY (config dovetail.fly=
// true, default off byte-identical). The classifier
// measures entry widening/open end, groove centreline/
// endpoints/direction, top opening width, floor width,
// wall angle (from vertical) and depth from the solid
// faces (angled wall planes + conical end + entry pad
// walls/corner cylinders + floor plane, never assumed)
// and flies only with a recorded config/crib dovetail
// bit whose cutter dia = floor width, angle matches
// the measured wall angle and cutter height reaches
// the depth (tool data never invented). The census
// artifacts are replaced by an entry/opening pocket on
// the TOP-OPENING outline cleared to the floor (angled
// wall wedges both sides stand), then the DOVETAIL
// layer plunges in the entry widening (or enters at
// the open end), traverses the centreline at floor
// depth, returns and retracts, before profile; each
// groove named in flag/plan/op notes. Bottom grooves
// fly side B only in a ready flip, stripped+named
// without one, never side A. No tool, cutter/angle/
// height mismatch, no entry, entry too small, wall
// overhang too thin, merged opening, neighbour/
// profile clearance, clamp/registration/tab collision,
// hostile record: dovetail_not_flown /
// dovetail_ambiguous named with binding reason+remedy,
// census stands, never guessed; tslot/keyhole/plain
// ownership unchanged, never double-flown (the angled
// wall distinguishes it from a T-slot undercut). Sim
// declares exactly the validated trapezoid volume from
// the measured record; hostile record fails by name
// in generator+sim; undeclared overcut (wall cut)
// still gouge/oopsie.
//
// E2E LEGS: top sheet opening pocket < dovetail
// plunge/traverse/return < profile, gcode verified,
// sim ok gouge 0 failed_probes 0 walls preserved;
// open-end sheet likewise; bottom sheet side-B pocket
// < dovetail < side-B profile both setups; flag-off
// byte-identical; no-flip bottom stripped+named;
// hostile record/moves/clamp refuse by name.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/dovetail_groove.test.ts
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

interface GrooveSpec {
  edge?: "top" | "bottom";
  entry?: [number, number];
  end?: [number, number];
  topHalf?: number;
  floorHalf?: number;
  depth?: number;
  padW?: number;
  padL?: number;
  form?: "pad" | "flat" | "open" | "through" | "trap";
}

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "dovetailgroove-"));
  home = join(root, "home");
  mkdirSync(home, { recursive: true });
  for (const f of ["machine.json", "clamps.json"]) {
    copyFileSync(join(FIXTURE, f), join(home, f));
  }
  kernel = await createKernel();
  const raw: Obj = kernel.raw as Obj;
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
  // Axis-aligned dovetail groove cutters (entry -> end
  // along x or y): trapezoid prism (top opening
  // 2*topHalf widening to floor 2*floorHalf at depth)
  // + conical end frustum matching the cutter end
  // form + optional entry widening pad.
  const grooveCutters = (s: GrooveSpec = {}): ShapeHandle[] => {
    const edge = s.edge ?? "top";
    const [ex, ey] = s.entry ?? [25, 35];
    const [sx, sy] = s.end ?? [87, 35];
    const topHalf = s.topHalf ?? 5;
    const floorHalf = s.floorHalf ?? 8;
    const depth = s.depth ?? 12;
    const form = s.form ?? "pad";
    const tan = (floorHalf - topHalf) / depth;
    const len = Math.hypot(sx - ex, sy - ey);
    const ux = (sx - ex) / len, uy = (sy - ey) / len;
    const nx = -uy, ny = ux;
    const zOpen = edge === "top" ? 17 : -1;
    const zFloor = edge === "top" ? 16 - depth : depth;
    const cs: ShapeHandle[] = [];
    if (form === "pad") {
      const padW = s.padW ?? 18;
      const padL = s.padL ?? 18;
      const r = 4;
      const z0 = edge === "top" ? zFloor : -1;
      const z1 = edge === "top" ? 17 : zFloor;
      const boxAP = (a0: number, p0: number, a1: number, p1: number) =>
        Math.abs(ux) > Math.abs(uy)
          ? box(ex + a0, ey + p0, z0, ex + a1, ey + p1, z1)
          : box(ex + p0, ey + a0, z0, ex + p1, ey + a1, z1);
      cs.push(
        boxAP(-padL / 2 + r, -padW / 2, padL / 2 - r, padW / 2),
        boxAP(-padL / 2, -padW / 2 + r, padL / 2, padW / 2 - r),
      );
      for (const a of [-padL / 2 + r, padL / 2 - r]) {
        for (const p of [-padW / 2 + r, padW / 2 - r]) {
          cs.push(Math.abs(ux) > Math.abs(uy)
            ? cyl(ex + a, ey + p, z0, r, z1 - z0)
            : cyl(ex + p, ey + a, z0, r, z1 - z0));
        }
      }
    }
    const startBack = form === "open" || form === "through" ? 5 : 0;
    const endFwd = form === "through" ? 5 : 0;
    const bx = ex - ux * startBack, by = ey - uy * startBack;
    const pts = [
      { x: bx - nx * (topHalf - tan), y: by - ny * (topHalf - tan), z: zOpen },
      { x: bx + nx * (topHalf - tan), y: by + ny * (topHalf - tan), z: zOpen },
      { x: bx + nx * floorHalf, y: by + ny * floorHalf, z: zFloor },
      { x: bx - nx * floorHalf, y: by - ny * floorHalf, z: zFloor },
    ];
    const face = raw.makeFace(raw.makeWire(
      pts.map((p, i) => raw.makeLineEdge(p, pts[(i + 1) % 4])),
    ));
    cs.push(raw.extrude(
      face, ux * (len + startBack + endFwd), uy * (len + startBack + endFwd), 0,
    ));
    if (form !== "through" && form !== "trap") {
      cs.push(edge === "top"
        ? raw.translate(
            raw.makeCone(floorHalf, topHalf - tan, depth + 1), sx, sy, zFloor)
        : raw.translate(
            raw.makeCone(topHalf - tan, floorHalf, depth + 1), sx, sy, -1));
    }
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
    noEntry: () => cutAll(grooveCutters({ form: "flat" })),
    smallPad: () => cutAll(grooveCutters({ padW: 16.2, padL: 16.2 })),
    thinWall: () => cutAll(grooveCutters({ topHalf: 7.2 })),
    wideFloor: () => cutAll(grooveCutters({ floorHalf: 9, padW: 20, padL: 20 })),
    merged: () => cutAll(grooveCutters({ topHalf: 9 })),
    neighbourHole: () => cutAll([...grooveCutters(), cyl(70, 46, -1, 3, 18)]),
    edgeClose: () => cutAll(grooveCutters({ entry: [10, 35], end: [72, 35] })),
    openEntry: () => cutAll(grooveCutters({ entry: [0, 35], form: "open" })),
    through: () => cutAll(grooveCutters({
      entry: [0, 35], end: [120, 35], form: "through",
    })),
    flatTrap: () => cutAll(grooveCutters({ form: "trap" })),
    // T-slot control: entry pad + slot 8 + undercut 16x5.
    tslot: () => cutAll([
      box(20, 26, 6, 30, 44, 17), box(16, 30, 6, 34, 40, 17),
      cyl(20, 30, 6, 4, 11), cyl(20, 40, 6, 4, 11),
      cyl(30, 30, 6, 4, 11), cyl(30, 40, 6, 4, 11),
      box(25, 31, 11, 87, 39, 17), cyl(87, 35, 11, 4, 6),
      box(25, 27, 6, 87, 43, 11), cyl(87, 35, 6, 8, 5),
    ]),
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

const dvLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "dovetail") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = {
  dovetail: {
    fly: true, cutter_dia_mm: 16, angle_deg: 14.04, cutter_height_mm: 12.7,
  },
};

describe("dovetail groove detection (v428dovetailgroove)", () => {
  test("config: dovetail.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences({ dovetail: FLY.dovetail }, "test") as Obj;
    expect(ok.dovetail.fly).toBe(true);
    expect(() =>
      validatePreferences({ dovetail: { fly: "yes" } }, "test"),
    ).toThrow(/dovetail/);
    expect(() =>
      validatePreferences(
        { dovetail: { fly: true, cutter_dia_mm: 16 } }, "test",
      ),
    ).toThrow(/dovetail/);
    expect(() =>
      validatePreferences(
        {
          dovetail: {
            fly: true, cutter_dia_mm: 16, angle_deg: 60,
            cutter_height_mm: 12.7,
          },
        },
        "test",
      ),
    ).toThrow(/dovetail/);
  });

  test("default off: base census byte-identical, angled walls unnamed post work", async () => {
    const { man } = await classify("top");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D12.00", "PROFILE_THRU",
    ]);
    expect(dvLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("dovetail"))).toBe(false);
    expect(flagWith(man, "POST-PROCESS")).toBeDefined();
    const bottom = await classify("bottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual(["PROFILE_THRU"]);
    expect(dvLayers(bottom.man)).toEqual([]);
    expect(bottom.man.flags.some((f) => f.includes("dovetail"))).toBe(false);
    expect(flagWith(bottom.man, "UNDERCUT CEILING")).toBeDefined();
  }, 120_000);

  test("opt-in + config bit: DOVETAIL measured, opening pocket on top opening, artifacts consumed", async () => {
    const { man, dxfs } = await classify("top", FLY);
    const dv = dvLayers(man);
    expect(dv.length).toBe(1);
    expect(dv[0]!.layer).toContain("DOVETAIL");
    expect(dv[0]!.centres).toEqual([[25, 35]]);
    const rec = dv[0]!.est.dovetail;
    expect(rec.entry_form).toBe("widening");
    expect(rec.entry_width_mm).toBeCloseTo(18, 3);
    expect(rec.entry_length_mm).toBeCloseTo(18, 3);
    expect(rec.opening_width_mm).toBeCloseTo(10, 3);
    expect(rec.floor_width_mm).toBeCloseTo(16, 3);
    expect(rec.wall_angle_deg).toBeCloseTo(14.036, 2);
    expect(rec.depth_mm).toBeCloseTo(12, 3);
    expect(rec.groove_length_mm).toBeCloseTo(62, 3);
    expect(rec.groove_end_mm).toEqual([87, 35]);
    expect(rec.tool_cutter_dia_mm).toBeCloseTo(16, 3);
    expect(rec.tool_angle_deg).toBeCloseTo(14.04, 3);
    expect(rec.tool_cutter_height_mm).toBeCloseTo(12.7, 3);
    expect(rec.edge).toBeUndefined();
    expect(dxfs.has(dv[0]!.layer)).toBe(true);
    const pocket = man.layers.find((l) => l.operation === "pocket") as Obj;
    expect(pocket).toBeDefined();
    expect(pocket.cut_depth).toBeCloseTo(12, 3);
    expect(dv[0]!.depends_on).toBe(pocket.layer);
    const flag = flagWith(man, "dovetail_detected")!;
    expect(flag).toContain("14.04");
    expect(flag.toLowerCase()).toContain("wall");
    expect(flagWith(man, "PARTIAL CYLINDER")).toBeUndefined();
    expect(flagWith(man, "POST-PROCESS")).toBeUndefined();
    expect(flagWith(man, "POCKET SUPPRESSED")).toBeUndefined();
    expect(flagWith(man, "THROUGH FEATURE MERGED")).toBeUndefined();
    expect(flagWith(man, "dovetail_not_flown")).toBeUndefined();
  }, 60_000);

  test("vertical groove + two grooves: direction measured, each groove named own layer", async () => {
    const v = await classify("vertical", FLY);
    expect(dvLayers(v.man).length).toBe(1);
    expect(dvLayers(v.man)[0]!.est.dovetail.groove_end_mm).toEqual([60, 52]);
    expect(dvLayers(v.man)[0]!.est.dovetail.groove_length_mm).toBeCloseTo(34, 3);
    const two = await classify("two", FLY);
    expect(dvLayers(two.man).length).toBe(2);
    expect(new Set(dvLayers(two.man).map((l) => l.layer)).size).toBe(2);
    expect(
      two.man.flags.filter((f) => f.includes("dovetail_detected")).length,
    ).toBe(2);
  }, 120_000);

  test("crib dovetail bit flies without config tool data", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "DV16.00A14.04", kind: "dovetail", dia_mm: 16,
          native_label: "16.00 mm", angle_deg: 14.04,
          head_height_mm: 12.7, head_bottom_mm: 0,
        },
      ],
    });
    const { man } = await classify(
      "top", { dovetail: { fly: true } }, crib as Obj);
    expect(dvLayers(man).length).toBe(1);
    expect(flagWith(man, "dovetail_detected")).toContain("crib");
  }, 60_000);

  test("bottom groove: SIDE_B layer measured, opening bottom feature, top artifacts consumed", async () => {
    const { man } = await classify("bottom", FLY);
    const dv = dvLayers(man);
    expect(dv.length).toBe(1);
    expect(dv[0]!.layer).toContain("DOVETAIL_SIDE_B");
    expect(dv[0]!.est.dovetail.edge).toBe("bottom");
    expect(dv[0]!.est.dovetail.depth_mm).toBeCloseTo(12, 3);
    const bf = (man.bottom_features ?? []) as Obj[];
    expect(bf.length).toBe(1);
    expect(bf[0]!.type).toBe("pocket");
    expect(bf[0]!.depth_mm).toBeCloseTo(12, 3);
    expect(bf[0]!.min_width_mm).toBeCloseTo(10, 3);
    const flag = flagWith(man, "dovetail_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
    expect(flagWith(man, "UNDERCUT CEILING")).toBeUndefined();
    expect(flagWith(man, "POST-PROCESS")).toBeUndefined();
  }, 60_000);

  test("open end + through groove: entry at the open end, measured", async () => {
    const open = await classify("openEntry", FLY);
    const dv = dvLayers(open.man);
    expect(dv.length).toBe(1);
    expect(dv[0]!.est.dovetail.entry_form).toBe("open_end");
    expect(dv[0]!.est.dovetail.groove_end_mm).toEqual([87, 35]);
    expect(dv[0]!.est.dovetail.entry_centre_mm[0]).toBeLessThan(0);
    const thru = await classify("through", FLY);
    const tv = dvLayers(thru.man);
    expect(tv.length).toBe(1);
    expect(tv[0]!.est.dovetail.entry_form).toBe("open_end");
    expect(tv[0]!.est.dovetail.end_form).toBe("open_end");
    expect(tv[0]!.est.dovetail.entry_centre_mm[0]).toBeLessThan(0);
    expect(tv[0]!.est.dovetail.groove_end_mm[0]).toBeGreaterThan(120);
  }, 120_000);

  test("hostile classify: no tool/cutter wide+narrow/angle/height/no entry/small entry/thin wall/wide floor/merged/neighbour/edge named, census stands", async () => {
    const cases: [string, Obj, RegExp][] = [
      ["top", { dovetail: { fly: true } }, /tool|crib/],
      ["top", {
        dovetail: {
          fly: true, cutter_dia_mm: 18, angle_deg: 14.04,
          cutter_height_mm: 12.7,
        },
      }, /cutter|floor|mismatch|wide/],
      ["top", {
        dovetail: {
          fly: true, cutter_dia_mm: 14, angle_deg: 14.04,
          cutter_height_mm: 12.7,
        },
      }, /cutter|floor|mismatch|narrow/],
      ["top", {
        dovetail: {
          fly: true, cutter_dia_mm: 16, angle_deg: 20,
          cutter_height_mm: 12.7,
        },
      }, /angle/],
      ["top", {
        dovetail: {
          fly: true, cutter_dia_mm: 16, angle_deg: 14.04,
          cutter_height_mm: 8,
        },
      }, /height|depth|short/],
      ["noEntry", FLY, /entry/],
      ["smallPad", FLY, /entry/],
      ["thinWall", {
        dovetail: {
          fly: true, cutter_dia_mm: 16, angle_deg: 3.81,
          cutter_height_mm: 12.7,
        },
      }, /wall|thin|overhang/],
      ["wideFloor", FLY, /floor|cutter/],
      ["merged", FLY, /merged|wall|opening/],
      ["neighbourHole", FLY, /neighbour|hole|clearance/],
      ["edgeClose", FLY, /edge|profile|clearance/],
    ];
    for (const [name, cfg, re] of cases) {
      const { man } = await classify(name, cfg);
      expect(dvLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("dovetail_not_flown") || f.includes("dovetail_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name} cfg ${JSON.stringify(cfg)}: no ` +
          `dovetail_not_flown/ambiguous flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag!.toLowerCase()).toMatch(re);
      expect(flag!.toLowerCase()).toMatch(
        /remedy|record|name|enlarge|deepen|move|remodel|hand|router/,
      );
    }
  }, 600_000);

  test("tslot/keyhole/plain controls unchanged opt-in, no dovetail flag; both opt-ins never double-fly", async () => {
    for (const name of ["tslot", "keyhole", "plainPocket", "plainHole", "flatTrap"]) {
      const { man } = await classify(name, FLY);
      expect(dvLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("dovetail"))).toBe(false);
    }
    const both = await classify("top", {
      ...FLY,
      tslot: {
        fly: true, cutter_dia_mm: 16, neck_dia_mm: 7,
        cutter_height_mm: 5,
      },
      keyhole: {
        fly: true, cutter_dia_mm: 16, neck_dia_mm: 7,
        cutter_height_mm: 5,
      },
    });
    expect(dvLayers(both.man).length).toBe(1);
    expect(
      both.man.layers.filter(
        (l) => l.operation === "tslot" || l.operation === "keyhole"),
    ).toEqual([]);
  }, 300_000);
});

describe("dovetail groove e2e", () => {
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

  test("top sheet: opening pocket < dovetail plunge/traverse/return < profile, gcode+sim clean walls preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planDv = chosen(job).layers.find((l: Obj) => l.operation === "dovetail");
    expect(planDv).toBeDefined();
    expect(planDv.kind).toBe("dovetail");
    expect(planDv.note.toLowerCase()).toContain("dovetail");
    expect(planDv.note.toLowerCase()).toContain("wall");
    const ops = job.toolpaths.operations as Obj[];
    const pocketIdx = ops.findIndex((o) => o.operation === "pocket");
    const dvIdx = ops.findIndex((o) => o.operation === "dovetail");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(pocketIdx).toBeGreaterThanOrEqual(0);
    expect(dvIdx).toBeGreaterThan(pocketIdx);
    expect(profIdx).toBeGreaterThan(dvIdx);
    const moves = ops[dvIdx]!.moves as Obj[];
    const feeds = moves.filter((m) => m.t === "feed");
    // Plunge in entry widening to floor Z4, traverse to
    // groove end (87,35) at floor, return to entry.
    expect(feeds.some((m) =>
      Math.abs(m.x - 25) < 0.01 && Math.abs(m.y - 35) < 0.01 &&
      Math.abs(m.z - 4) < 0.01)).toBe(true);
    expect(feeds.some((m) =>
      Math.abs(m.x - 87) < 0.01 && Math.abs(m.y - 35) < 0.01 &&
      Math.abs(m.z - 4) < 0.01)).toBe(true);
    expect(ops[dvIdx]!.notes.join(" ").toLowerCase()).toContain("wall");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `dovetail top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
    expect(offJob.layers.some((l: Obj) => l.operation === "dovetail")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("dovetail"))).toBe(false);
  }, 300_000);

  test("open-end sheet: opening pocket < dovetail entry traverse < profile, gcode+sim clean", async () => {
    const on = await runJob(
      "e2e-open", steps.get("openEntry")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const ops = job.toolpaths.operations as Obj[];
    const pocketIdx = ops.findIndex((o) => o.operation === "pocket");
    const dvIdx = ops.findIndex((o) => o.operation === "dovetail");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(pocketIdx).toBeGreaterThanOrEqual(0);
    expect(dvIdx).toBeGreaterThan(pocketIdx);
    expect(profIdx).toBeGreaterThan(dvIdx);
    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `dovetail open e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
      `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
  }, 300_000);

  test("bottom sheet: side-B opening pocket < dovetail < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "240x140x16",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planDv = chosen(job).layers.find((l: Obj) => l.operation === "dovetail");
    expect(planDv).toBeDefined();
    expect(planDv.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const pocketIdx = ops.findIndex((o) => o.layer.includes("SIDE_B_POCKET"));
    const dvIdx = ops.findIndex((o) => o.operation === "dovetail");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planDv.layer.split("__")[0]),
    );
    expect(pocketIdx).toBeGreaterThanOrEqual(0);
    expect(dvIdx).toBeGreaterThan(pocketIdx);
    expect(ops[dvIdx]!.side).toBe("B");
    expect(profIdx).toBeGreaterThan(dvIdx);
    expect(job.flags.some((f: string) => f.includes("dovetail_not_flown"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `dovetail bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom groove stripped + named, no dovetail cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("dovetail_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some((l: Obj) => l.operation === "dovetail")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "dovetail")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);

  test("hostile record + wall-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const wallCut = JSON.parse(pristine) as Obj;
    for (const o of wallCut.toolpaths.operations) {
      if (o.operation !== "dovetail") continue;
      for (const m of o.moves) if (m.t === "feed" && m.z < 10) m.y += 3;
    }
    writeFileSync(jobPath, JSON.stringify(wallCut));
    const simWall = simVerifyEnvelope(out) as Obj;
    expect(simWall.ok).toBe(false);
    expect(
      (simWall.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simWall).toLowerCase().includes("oopsie"),
    ).toBe(true);

    for (const patch of [
      { floor_width_mm: 18 },
      { opening_width_mm: 14 },
      { tool_angle_deg: 20 },
      { depth_mm: 15 },
      { entry_width_mm: 12 },
      { wall_angle_deg: 20 },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find((l: Obj) => l.operation === "dovetail")
          .est.dovetail,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/dovetail/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("dovetail");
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
    const dv = job.layers.find((l: Obj) => l.operation === "dovetail");
    expect(dv).toBeDefined();
    const [cx, cy] = dv.centres[0];
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP", x_mm: cx + 30, y_mm: cy,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/dovetail.*clamp|clamp.*dovetail/i);
  }, 300_000);
});
