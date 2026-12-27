// v428pocketfloordovetail — pocket-floor dovetail
// groove flown opt-in (Round 31 refill).
//
// Verify-first on base v4 006b81b6 (probe, TMPDIR=
// tmp-scratch, node_modules copied dovetail sibling,
// never bun install; plate 140x90x16, circular host
// pocket D68 depth 3 centre (60,45), entry widening
// 18x18 r4 at (40,45), groove opening width 10 at
// the pocket floor widening at 20.56 deg from
// vertical to floor width 16, depth 8 below the
// pocket floor, conical end (80,45)):
// - top pocket floor (floor Z13, groove floor Z5):
//   census POCKET_D3.00 host + POCKET_D11.00_START3.00
//   (floor-union outline, clearing it destroys both
//   angled retaining walls) + PROFILE; PARTIAL
//   CYLINDER entry corners, POCKET SUPPRESSED
//   non-vertical walls, POST-PROCESS chamfer 69 deg +
//   tapered wall 20.6 deg, POCKET INNER WIRE Z13.
//   Opt-in dovetail.fly changes NOTHING — not even
//   named (detection requires the opening on the
//   top/bottom face; the pocket-floor residual named
//   in v428dovetailgroove).
// - bottom pocket floor (floor Z3, groove floor
//   Z11): census PROFILE only, bottom features host
//   pocket depth 3 (one inner wire) + ~27 depth-11
//   opening fragments, UNDERCUT CEILING + PARTIAL
//   CYLINDER + POST-PROCESS flags; opt-in likewise
//   unnamed, angled walls unnamed post work.
// - no-entry flat start / merged opening (width 18
//   over floor 16) / wall-close host in a pocket
//   floor: same census pockets, unnamed.
//
// Slice shape (M2): existing dovetail opt-in only
// (default off byte-identical), recorded config/crib
// dovetail bit only (tool data never invented).
// Classifier measures host pocket floor plane/depth,
// entry widening centre/width/length/corner, groove
// centreline/endpoints/direction, opening width at
// the pocket floor, floor width, wall angle, depth
// below the pocket floor, entry/end form and pocket
// wall clearance from the solid, emits
// DOVETAIL_POCKET_D<floorW>_A<angle>_L<len> (top
// pocket floor, start=pocket depth cut=groove depth)
// / DOVETAIL_SIDE_B_POCKET_... (bottom pocket floor,
// ready flip only, side-B host pocket < opening
// pocket < dovetail < side-B profile; no-flip
// strip+name, never side A). Host pocket stands,
// opening cleared on the opening outline from the
// pocket floor to the groove floor (artifacts
// consumed, angled walls preserved), then entry
// plunge + dovetail traverse + return before
// profile, each groove named. No tool / cutter
// wide+narrow / angle / height mismatch / no entry /
// small entry / thin wall / wide floor / merged
// opening / pocket-wall, neighbour, clamp, tab or
// registration collision / hostile record: named
// dovetail_not_flown / dovetail_ambiguous with
// binding reason + remedy, census stands; top/bottom
// dovetail, tslot/keyhole (incl pocket-floor) and
// plain pocket ownership unchanged, never
// double-flown. Sim declares exactly the validated
// trapezoid volume from the measured record with the
// pocket offset; hostile record fails by name;
// undeclared overcut still gouge/oopsie.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/pocket_floor_dovetail.test.ts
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

interface Spec {
  edge?: "top" | "bottom";
  host?: boolean;
  topHalf?: number;
  floorHalf?: number;
  padW?: number;
  padL?: number;
  noEntry?: boolean;
  hostR?: number;
}

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "pocketfloordovetail-"));
  home = join(root, "home");
  mkdirSync(home, { recursive: true });
  for (const f of ["machine.json", "clamps.json"]) {
    copyFileSync(join(FIXTURE, f), join(home, f));
  }
  kernel = await createKernel();
  const raw: Obj = kernel.raw as Obj;
  const plate = () =>
    raw.makeBoxFromCorners({ x: 0, y: 0, z: 0 }, { x: 140, y: 90, z: 16 });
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
  const roundedRect = (
    x0: number, y0: number, x1: number, y1: number, r: number,
    z0: number, z1: number,
  ): ShapeHandle[] => [
    box(x0 + r, y0, z0, x1 - r, y1, z1),
    box(x0, y0 + r, z0, x1, y1 - r, z1),
    cyl(x0 + r, y0 + r, z0, r, z1 - z0),
    cyl(x1 - r, y0 + r, z0, r, z1 - z0),
    cyl(x0 + r, y1 - r, z0, r, z1 - z0),
    cyl(x1 - r, y1 - r, z0, r, z1 - z0),
  ];
  // Host pocket depth 3 (top floor Z13 / bottom floor
  // Z3) or the bare face, entry widening at (40,45),
  // groove end (80,45), opening width 10 at the
  // opening plane, floor width 16, depth 8 from the
  // opening plane. Pocket wall clearance: entry pad
  // corner to the host wall 34 - hypot(29,9) = 3.64.
  const cutters = (s: Spec = {}): ShapeHandle[] => {
    const topHalf = s.topHalf ?? 5;
    const floorHalf = s.floorHalf ?? 8;
    const depth = 8;
    const padW = s.padW ?? 18;
    const padL = s.padL ?? 18;
    const hostR = s.hostR ?? 34;
    const tan = (floorHalf - topHalf) / depth;
    const host = s.host ?? true;
    const cs: ShapeHandle[] = [];
    const pad = (z0: number, z1: number): ShapeHandle[] =>
      s.noEntry ? [] : roundedRect(
        40 - padL / 2, 45 - padW / 2, 40 + padL / 2, 45 + padW / 2,
        4, z0, z1,
      );
    if ((s.edge ?? "top") === "top") {
      const openZ = host ? 13 : 16, floorZ = openZ - depth;
      if (host) cs.push(cyl(60, 45, openZ, hostR, 4));
      cs.push(...pad(floorZ, openZ));
      const pts = [
        { x: 40, y: 45 - (topHalf - tan), z: openZ + 1 },
        { x: 40, y: 45 + (topHalf - tan), z: openZ + 1 },
        { x: 40, y: 45 + floorHalf, z: floorZ },
        { x: 40, y: 45 - floorHalf, z: floorZ },
      ];
      const face = raw.makeFace(raw.makeWire(
        pts.map((p, i) => raw.makeLineEdge(p, pts[(i + 1) % 4])),
      ));
      cs.push(raw.extrude(face, 40, 0, 0));
      cs.push(raw.translate(
        raw.makeCone(floorHalf, topHalf - tan, depth + 1), 80, 45, floorZ));
    } else {
      const openZ = host ? 3 : 0, floorZ = openZ + depth;
      if (host) cs.push(cyl(60, 45, -1, hostR, 4));
      cs.push(...pad(openZ, floorZ));
      const pts = [
        { x: 40, y: 45 - (topHalf - tan), z: openZ - 1 },
        { x: 40, y: 45 + (topHalf - tan), z: openZ - 1 },
        { x: 40, y: 45 + floorHalf, z: floorZ },
        { x: 40, y: 45 - floorHalf, z: floorZ },
      ];
      const face = raw.makeFace(raw.makeWire(
        pts.map((p, i) => raw.makeLineEdge(p, pts[(i + 1) % 4])),
      ));
      cs.push(raw.extrude(face, 40, 0, 0));
      cs.push(raw.translate(
        raw.makeCone(topHalf - tan, floorHalf, depth + 1), 80, 45, openZ - 1));
    }
    return cs;
  };
  const variants: Record<string, () => ShapeHandle> = {
    top: () => cutAll(cutters()),
    bottom: () => cutAll(cutters({ edge: "bottom" })),
    noEntry: () => cutAll(cutters({ noEntry: true })),
    smallPad: () => cutAll(cutters({ padW: 16.2, padL: 16.2 })),
    thinWall: () => cutAll(cutters({ topHalf: 7.2 })),
    wideFloor: () => cutAll(cutters({ floorHalf: 9, padW: 20, padL: 20 })),
    merged: () => cutAll(cutters({ topHalf: 9 })),
    wallClose: () => cutAll(cutters({ hostR: 31.5 })),
    neighbourHole: () => cutAll([...cutters(), cyl(65, 56, -1, 3, 18)]),
    topDovetail: () => cutAll(cutters({ host: false })),
    bottomDovetail: () => cutAll(cutters({ edge: "bottom", host: false })),
    // Pocket-floor T-slot control: entry 18x18, slot 8,
    // lip 3 below the pocket floor, undercut 16x5.
    pocketTslot: () => cutAll([
      cyl(60, 45, 13, 34, 4),
      ...roundedRect(31, 36, 49, 54, 4, 5, 13),
      box(40, 41, 10, 80, 49, 13), cyl(80, 45, 10, 4, 3),
      box(40, 37, 5, 80, 53, 10), cyl(80, 45, 5, 8, 5),
    ]),
    // Pocket-floor keyhole control: entry D12, slot 6,
    // undercut 10x3, lip 3 below the pocket floor.
    pocketKeyhole: () => cutAll([
      cyl(60, 45, 13, 34, 4),
      cyl(40, 45, 7, 6, 6),
      box(40, 42, 10, 65, 48, 13), cyl(65, 45, 10, 3, 3),
      box(40, 40, 7, 65, 50, 10), cyl(65, 45, 7, 5, 3),
    ]),
    plainPocketSlot: () => cutAll([
      cyl(60, 45, 13, 34, 4),
      box(40, 41, 9, 80, 49, 13), cyl(80, 45, 9, 4, 4),
      cyl(40, 45, 9, 4, 4),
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
    fly: true, cutter_dia_mm: 16, angle_deg: 20.56, cutter_height_mm: 9,
  },
};

describe("pocket-floor dovetail detection (v428pocketfloordovetail)", () => {
  test("default off: census byte-identical, wall-destroying pockets stand unnamed", async () => {
    const { man } = await classify("top");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D3.00", "POCKET_D11.00_START3.00", "PROFILE_THRU",
    ]);
    expect(dvLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("dovetail"))).toBe(false);
    expect(flagWith(man, "POST-PROCESS")).toBeDefined();
    expect(flagWith(man, "POCKET INNER WIRE")).toBeDefined();
    const bottom = await classify("bottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual(["PROFILE_THRU"]);
    expect(bottom.man.flags.some((f) => f.includes("dovetail"))).toBe(false);
    expect(flagWith(bottom.man, "UNDERCUT CEILING")).toBeDefined();
  }, 120_000);

  test("opt-in top pocket floor: DOVETAIL_POCKET measured, host + opening pocket stand, artifacts consumed", async () => {
    const { man, dxfs } = await classify("top", FLY);
    const dv = dvLayers(man);
    expect(dv.length).toBe(1);
    expect(dv[0]!.layer).toContain("DOVETAIL_POCKET");
    expect(dv[0]!.centres).toEqual([[40, 45]]);
    expect(dv[0]!.start_depth).toBeCloseTo(3, 3);
    expect(dv[0]!.cut_depth).toBeCloseTo(8, 3);
    const rec = dv[0]!.est.dovetail;
    expect(rec.edge).toBe("pocket_floor");
    expect(rec.opening_z_mm).toBeCloseTo(13, 3);
    expect(rec.pocket_depth_mm).toBeCloseTo(3, 3);
    expect(rec.pocket_wall_clearance_mm).toBeCloseTo(3.6, 1);
    expect(rec.entry_form).toBe("widening");
    expect(rec.entry_width_mm).toBeCloseTo(18, 3);
    expect(rec.entry_length_mm).toBeCloseTo(18, 3);
    expect(rec.opening_width_mm).toBeCloseTo(10, 3);
    expect(rec.floor_width_mm).toBeCloseTo(16, 3);
    expect(rec.wall_angle_deg).toBeCloseTo(20.556, 2);
    expect(rec.depth_mm).toBeCloseTo(8, 3);
    expect(rec.groove_length_mm).toBeCloseTo(40, 3);
    expect(rec.groove_end_mm).toEqual([80, 45]);
    expect(dxfs.has(dv[0]!.layer)).toBe(true);
    const host = man.layers.find((l) => l.layer === "POCKET_D3.00") as Obj;
    const opening = man.layers.find(
      (l) => l.layer === "POCKET_D11.00_START3.00") as Obj;
    expect(host).toBeDefined();
    expect(opening).toBeDefined();
    expect(opening.start_depth).toBeCloseTo(3, 3);
    expect(opening.cut_depth).toBeCloseTo(8, 3);
    expect(opening.depends_on).toBe("POCKET_D3.00");
    expect(dv[0]!.depends_on).toBe(opening.layer);
    const flag = flagWith(man, "dovetail_detected")!;
    expect(flag.toLowerCase()).toContain("pocket floor");
    expect(flag.toLowerCase()).toContain("wall");
    expect(flagWith(man, "PARTIAL CYLINDER")).toBeUndefined();
    expect(flagWith(man, "POST-PROCESS")).toBeUndefined();
    expect(flagWith(man, "POCKET SUPPRESSED")).toBeUndefined();
    expect(flagWith(man, "POCKET INNER WIRE")).toBeUndefined();
    expect(flagWith(man, "dovetail_not_flown")).toBeUndefined();
    expect(flagWith(man, "dovetail_ambiguous")).toBeUndefined();
  }, 60_000);

  test("crib dovetail bit flies pocket-floor groove without config tool data", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "DV16.00A20.56", kind: "dovetail", dia_mm: 16,
          native_label: "16.00 mm", angle_deg: 20.56,
          head_height_mm: 9, head_bottom_mm: 0,
        },
      ],
    });
    const { man } = await classify(
      "top", { dovetail: { fly: true } }, crib as Obj);
    expect(dvLayers(man).length).toBe(1);
    expect(flagWith(man, "dovetail_detected")).toContain("crib");
  }, 60_000);

  test("opt-in bottom pocket floor: SIDE_B_POCKET measured, host + opening bottom pockets, fragments consumed", async () => {
    const { man } = await classify("bottom", FLY);
    const dv = dvLayers(man);
    expect(dv.length).toBe(1);
    expect(dv[0]!.layer).toContain("DOVETAIL_SIDE_B_POCKET");
    expect(dv[0]!.start_depth).toBeCloseTo(3, 3);
    expect(dv[0]!.cut_depth).toBeCloseTo(8, 3);
    const rec = dv[0]!.est.dovetail;
    expect(rec.edge).toBe("bottom_pocket_floor");
    expect(rec.opening_z_mm).toBeCloseTo(3, 3);
    expect(rec.pocket_depth_mm).toBeCloseTo(3, 3);
    expect(rec.pocket_wall_clearance_mm).toBeCloseTo(3.6, 1);
    expect(rec.depth_mm).toBeCloseTo(8, 3);
    const bf = (man.bottom_features ?? []) as Obj[];
    const depths = bf.filter((f) => f.type === "pocket")
      .map((f) => f.depth_mm).sort((a, b) => a - b);
    expect(depths).toEqual([3, 11]);
    const opening = bf.find((f) => f.depth_mm === 11)!;
    expect(opening.min_width_mm).toBeCloseTo(10, 3);
    expect(opening.floor_z_mm).toBeCloseTo(11, 3);
    const flag = flagWith(man, "dovetail_detected")!;
    expect(flag.toLowerCase()).toContain("bottom pocket floor");
    expect(flag.toLowerCase()).toContain("side-b");
    expect(flagWith(man, "UNDERCUT CEILING")).toBeUndefined();
    expect(flagWith(man, "PARTIAL CYLINDER")).toBeUndefined();
    expect(flagWith(man, "POST-PROCESS")).toBeUndefined();
    expect(flagWith(man, "dovetail_ambiguous")).toBeUndefined();
  }, 60_000);

  test("hostile classify: no tool/cutter wide+narrow/angle/height/no entry/small entry/thin wall/wide floor/merged/wall/neighbour named, census stands", async () => {
    const cases: [string, Obj, RegExp][] = [
      ["top", { dovetail: { fly: true } }, /tool|crib/],
      ["top", {
        dovetail: {
          fly: true, cutter_dia_mm: 18, angle_deg: 20.56,
          cutter_height_mm: 9,
        },
      }, /cutter|floor|mismatch|wide/],
      ["top", {
        dovetail: {
          fly: true, cutter_dia_mm: 14, angle_deg: 20.56,
          cutter_height_mm: 9,
        },
      }, /cutter|floor|mismatch|narrow/],
      ["top", {
        dovetail: {
          fly: true, cutter_dia_mm: 16, angle_deg: 25,
          cutter_height_mm: 9,
        },
      }, /angle/],
      ["top", {
        dovetail: {
          fly: true, cutter_dia_mm: 16, angle_deg: 20.56,
          cutter_height_mm: 5,
        },
      }, /height|depth|short/],
      ["noEntry", FLY, /entry/],
      ["smallPad", FLY, /entry/],
      ["thinWall", {
        dovetail: {
          fly: true, cutter_dia_mm: 16, angle_deg: 5.71,
          cutter_height_mm: 9,
        },
      }, /wall|thin|overhang/],
      ["wideFloor", FLY, /floor|cutter/],
      ["merged", FLY, /merged|wall|opening/],
      ["wallClose", FLY, /pocket wall|clearance/],
      ["neighbourHole", FLY, /neighbour|hole|clearance/],
      ["bottom", { dovetail: { fly: true } }, /tool|crib/],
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
      expect(flag!.toLowerCase()).toContain("pocket floor");
      expect(flag!.toLowerCase()).toMatch(re);
      expect(flag!.toLowerCase()).toMatch(
        /remedy|record|enlarge|move|remodel|hand/,
      );
    }
  }, 600_000);

  test("top/bottom dovetail + pocket tslot/keyhole/plain controls unchanged, all opt-ins never double-fly", async () => {
    const topDv = await classify("topDovetail", FLY);
    expect(dvLayers(topDv.man).length).toBe(1);
    expect(dvLayers(topDv.man)[0]!.layer).toContain("DOVETAIL_D");
    expect(dvLayers(topDv.man)[0]!.layer).not.toContain("POCKET");
    expect(dvLayers(topDv.man)[0]!.est.dovetail.edge).toBeUndefined();
    const botDv = await classify("bottomDovetail", FLY);
    expect(dvLayers(botDv.man).length).toBe(1);
    expect(dvLayers(botDv.man)[0]!.layer).toContain("DOVETAIL_SIDE_B_D");
    expect(dvLayers(botDv.man)[0]!.est.dovetail.edge).toBe("bottom");
    const plain = await classify("plainPocketSlot", FLY);
    expect(dvLayers(plain.man)).toEqual([]);
    expect(plain.man.flags.some((f) => f.includes("dovetail"))).toBe(false);
    const tsCfg = {
      tslot: {
        fly: true, cutter_dia_mm: 16, neck_dia_mm: 7,
        cutter_height_mm: 5,
      },
    };
    const bothTs = await classify("pocketTslot", { ...FLY, ...tsCfg });
    expect(dvLayers(bothTs.man)).toEqual([]);
    expect(bothTs.man.flags.some((f) => f.includes("dovetail"))).toBe(false);
    expect(
      bothTs.man.layers.filter((l) => l.operation === "tslot").length,
    ).toBe(1);
    const bothKh = await classify("pocketKeyhole", {
      ...FLY,
      keyhole: {
        fly: true, cutter_dia_mm: 10, neck_dia_mm: 5,
        cutter_height_mm: 3,
      },
    });
    expect(dvLayers(bothKh.man)).toEqual([]);
    expect(bothKh.man.flags.some((f) => f.includes("dovetail"))).toBe(false);
    expect(
      bothKh.man.layers.filter((l) => l.operation === "keyhole").length,
    ).toBe(1);
    const all = await classify("top", {
      ...FLY, ...tsCfg,
      keyhole: {
        fly: true, cutter_dia_mm: 16, neck_dia_mm: 7,
        cutter_height_mm: 5,
      },
    });
    expect(dvLayers(all.man).length).toBe(1);
    expect(
      all.man.layers.filter(
        (l) => l.operation === "tslot" || l.operation === "keyhole"),
    ).toEqual([]);
  }, 300_000);
});

describe("pocket-floor dovetail e2e", () => {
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

  test("top: host pocket < opening pocket < dovetail plunge/traverse/return < profile, gcode+sim clean walls preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120, rest_machining: true }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planDv = chosen(job).layers.find((l: Obj) => l.operation === "dovetail");
    expect(planDv).toBeDefined();
    expect(planDv.kind).toBe("dovetail");
    expect(planDv.note.toLowerCase()).toContain("dovetail");
    expect(planDv.note.toLowerCase()).toContain("pocket floor");
    const ops = job.toolpaths.operations as Obj[];
    const hostIdx = ops.findIndex((o) => o.layer.includes("POCKET_D3"));
    const openIdx = ops.findIndex((o) => o.layer.includes("POCKET_D11"));
    const dvIdx = ops.findIndex((o) => o.operation === "dovetail");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(hostIdx).toBeGreaterThanOrEqual(0);
    expect(openIdx).toBeGreaterThan(hostIdx);
    expect(dvIdx).toBeGreaterThan(openIdx);
    expect(profIdx).toBeGreaterThan(dvIdx);
    const feeds = (ops[dvIdx]!.moves as Obj[]).filter((m) => m.t === "feed");
    // Groove floor Z5 = top 16 - pocket 3 - depth 8.
    expect(feeds.some((m) =>
      Math.abs(m.x - 40) < 0.01 && Math.abs(m.y - 45) < 0.01 &&
      Math.abs(m.z - 5) < 0.01)).toBe(true);
    expect(feeds.some((m) =>
      Math.abs(m.x - 80) < 0.01 && Math.abs(m.y - 45) < 0.01 &&
      Math.abs(m.z - 5) < 0.01)).toBe(true);
    expect(ops[dvIdx]!.notes.join(" ").toLowerCase()).toContain("pocket floor");
    expect(ops[dvIdx]!.notes.join(" ").toLowerCase()).toContain("wall");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `pocket-floor dovetail top e2e: sim ok ${sim.ok} gouge ` +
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
    expect(offJob.layers.some((l: Obj) => l.operation === "dovetail")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("dovetail"))).toBe(false);
  }, 300_000);

  test("bottom sheet: side-B host pocket < opening pocket < dovetail < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120, rest_machining: true }, ...FLY },
      "300x180x16",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planDv = chosen(job).layers.find((l: Obj) => l.operation === "dovetail");
    expect(planDv).toBeDefined();
    expect(planDv.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const hostIdx = ops.findIndex((o) => o.layer.includes("SIDE_B_POCKET_D3"));
    const openIdx = ops.findIndex((o) => o.layer.includes("SIDE_B_POCKET_D11"));
    const dvIdx = ops.findIndex((o) => o.operation === "dovetail");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planDv.layer.split("__")[0]),
    );
    expect(hostIdx).toBeGreaterThanOrEqual(0);
    expect(openIdx).toBeGreaterThan(hostIdx);
    expect(dvIdx).toBeGreaterThan(openIdx);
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
      `pocket-floor dovetail bottom e2e: sim ok ${sim.ok} gouge ` +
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

  test("hostile no flip: bottom pocket-floor groove stripped + named, no dovetail cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120, rest_machining: true }, ...FLY },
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
      { toolplan: { tool_change_seconds: 120, rest_machining: true }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const wallCut = JSON.parse(pristine) as Obj;
    for (const o of wallCut.toolpaths.operations) {
      if (o.operation !== "dovetail") continue;
      for (const m of o.moves) if (m.t === "feed" && m.z < 13) m.y += 3;
    }
    writeFileSync(jobPath, JSON.stringify(wallCut));
    const simWall = simVerifyEnvelope(out) as Obj;
    expect(simWall.ok).toBe(false);
    expect(
      (simWall.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simWall).toLowerCase().includes("oopsie"),
    ).toBe(true);

    for (const patch of [
      { pocket_depth_mm: 0 },
      { pocket_wall_clearance_mm: 0.5 },
      { opening_z_mm: "pocket" },
      { depth_mm: 11 },
      { floor_width_mm: 18 },
      { opening_width_mm: 14 },
      { tool_angle_deg: 25 },
      { entry_width_mm: 12 },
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
      { toolplan: { tool_change_seconds: 120, rest_machining: true }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const dv = job.layers.find((l: Obj) => l.operation === "dovetail");
    expect(dv).toBeDefined();
    const [cx, cy] = dv.centres[0];
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP", x_mm: cx + 20, y_mm: cy,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/dovetail.*clamp|clamp.*dovetail/i);
  }, 300_000);
});
