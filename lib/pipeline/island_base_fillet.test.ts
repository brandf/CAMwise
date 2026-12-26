// v428islandbasefillet — island/boss-base fillet ring
// measured + opt-in fly (concave ring where the island
// wall meets the pocket floor, outward from the island).
//
// Verify-first census on base v4 6d643109 (probe,
// TMPDIR=tmp-scratch, node_modules copied sibling,
// never bun install; raw-kernel constructive fixtures,
// plate 100x60x12, pocket 25..75x15..45 floor Z6,
// island wall 45..55x25..35 top Z10, base fillet R2,
// roundover.fly ball 3.175):
// - baseRectR2: POCKET_D2.00 (island-top clearing) +
//   POCKET_D4.00 (tangent ring Z8) + POCKET_D6.00
//   floor_fillet R2 island tangent bbox 43..57x23..37;
//   post fillet bull-nose-covered x4 + tapered-wall
//   sphere corners x4. Fly identical to off: no
//   roundover naming, ring not separately flown.
// - baseCircR2 (pocket R20, island wall R8): D6.00
//   ffR2 island tangent R10, HOLE NOT FROM TOP D16
//   Z8..10 (island wall), bull-nose post claim.
// - floorPlusBase fly: pocket-floor ring flies, base
//   ring post bull-nose-covered (false claim: the ball
//   route suppresses the bull-nose finish) + tapered.
// - topPlusBase fly: island-top R1 flies, base post
//   stands, tangent D4.00 stands.
// - partial south / mixed R3+R2 / narrow gap 3 /
//   height=R: fly identical to off, no partial/mixed/
//   clearance/height naming; mixed also FLOOR FILLET
//   RADII DIFFER + ISLAND OUTLINE NOT SHRUNK.
// - No-tool identical to fly in every case.
//
// Slice shape (M2): same opt-in roundover config,
// default off byte-identical. Ring measured against
// the pocket floor face inner wire (tangent outline;
// wall = tangent shrunk by R, validated coverage vs
// wall perimeter, island height from the island top
// face, clearance run to pocket wall/opposite fillet/
// neighbour island). Concave: ball dia <= 2R, passes
// outward from the island wall on the concave arc
// centre locus (miter joins at sharp island corners),
// tip reaching the floor exactly; pocket island
// outline shrinks to the wall only when flown and the
// faces are claimed, so the bull-nose floor-fillet
// record/post is consumed for the flown ring (never
// double-flown); tangent-ring pocket + island-wall
// hole census consumed where the ring owns them.
// Partial/mixed/R>=height: roundover_ambiguous. No
// tool / ball too big / groove to pocket wall:
// roundover_not_flown with binding reason + remedy,
// post + bull-nose record stand. Floor ring measured
// but not flown on the same pocket: base named not
// flown (bull-nose finish owns both, never double).
// Rank after pocket, before profile; per-boundary
// floor stock in the pocket plan (outer vs island)
// so a sharp outer wall still finishes to the floor.
// Generator refuses hostile records by name; sim
// design arc/envelope from the measured record,
// never moves; hostile wrong-R record fails by name.
//
// E2E LEG: top+base part (sharp pocket wall, so
// per-boundary stock finishes it to the floor) -> plan (pocket, then
// roundovers, then profile) -> toolpaths -> gcode
// verified -> sim ok gouge 0 failed_probes 0 oopsie 0,
// post consumed; hostile narrow/no-tool named;
// flag-off no roundover layer.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/island_base_fillet.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep, type PartManifest } from "./classify.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import { resolveConfig } from "../model/config-validate.ts";
import {
  cmdGcode, cmdSim, cmdPlan, cmdToolpaths, type CmdCtx,
} from "../app/commands.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";
import { buildRoundover } from "../execution/toolpaths.ts";
import type { ShapeHandle } from "../kernel/index.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
type Obj = Record<string, any>;

let root = "";
const steps = new Map<string, string>();
let kernel: Kernel;
const teardown = createKernelTeardown();

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "islandbase-"));
  kernel = await createKernel();
  const raw: Obj = kernel.raw as Obj;
  const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) =>
    raw.makeBoxFromCorners({ x: x0, y: y0, z: z0 }, { x: x1, y: y1, z: z1 });
  const solid = (s: ShapeHandle) => raw.getSubShapes(s, "solid")[0] as ShapeHandle;
  const fuseAll = (parts: ShapeHandle[]) => {
    let p = parts[0]!;
    for (const q of parts.slice(1)) p = solid(raw.fuse(p, q));
    return p;
  };
  const cut = (a: ShapeHandle, b: ShapeHandle) => solid(raw.cut(a, b));
  const cylX = (r: number, len: number, x0: number, y: number, z: number) =>
    raw.translate(
      raw.rotate(raw.makeCylinder(r, len),
        { point: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 1, z: 0 } }, Math.PI / 2),
      x0, y, z);
  const cylY = (r: number, len: number, x: number, y0: number, z: number) =>
    raw.translate(
      raw.rotate(raw.makeCylinder(r, len),
        { point: { x: 0, y: 0, z: 0 }, direction: { x: 1, y: 0, z: 0 } }, -Math.PI / 2),
      x, y0, z);
  const cylZ = (r: number, h: number, x: number, y: number, z: number) =>
    raw.translate(raw.makeCylinder(r, h), x, y, z);
  const sphere = (r: number, x: number, y: number, z: number) =>
    raw.translate(raw.makeSphere(r), x, y, z);
  const plate = () => box(0, 0, 0, 100, 60, 12);
  // Island wall x0..x1,y0..y1 on floor fz, top tz,
  // base fillet R (sharp top): wedges outside the wall
  // + sphere corners, fused sequentially.
  const islandBase = (x0: number, y0: number, x1: number, y1: number, fz: number, tz: number, R: number) => {
    const zc = fz + R;
    let p = box(x0, y0, fz, x1, y1, tz);
    const wedges = [
      cut(box(x0, y0 - R, fz, x1, y0, zc), cylX(R, x1 - x0, x0, y0 - R, zc)),
      cut(box(x0, y1, fz, x1, y1 + R, zc), cylX(R, x1 - x0, x0, y1 + R, zc)),
      cut(box(x0 - R, y0, fz, x0, y1, zc), cylY(R, y1 - y0, x0 - R, y0, zc)),
      cut(box(x1, y0, fz, x1 + R, y1, zc), cylY(R, y1 - y0, x1 + R, y0, zc)),
      cut(box(x0 - R, y0 - R, fz, x0, y0, zc), sphere(R, x0 - R, y0 - R, zc)),
      cut(box(x1, y0 - R, fz, x1 + R, y0, zc), sphere(R, x1 + R, y0 - R, zc)),
      cut(box(x0 - R, y1, fz, x0, y1 + R, zc), sphere(R, x0 - R, y1 + R, zc)),
      cut(box(x1, y1, fz, x1 + R, y1 + R, zc), sphere(R, x1 + R, y1 + R, zc)),
    ];
    for (const w of wedges) p = solid(raw.fuse(p, w));
    return p;
  };
  const islandTop = (x0: number, y0: number, x1: number, y1: number, fz: number, tz: number, R: number) => {
    const zc = tz - R;
    return fuseAll([
      box(x0, y0, fz, x1, y1, zc),
      box(x0 + R, y0 + R, zc, x1 - R, y1 - R, tz),
      cylX(R, x1 - x0 - 2 * R, x0 + R, y0 + R, zc),
      cylX(R, x1 - x0 - 2 * R, x0 + R, y1 - R, zc),
      cylY(R, y1 - y0 - 2 * R, x0 + R, y0 + R, zc),
      cylY(R, y1 - y0 - 2 * R, x1 - R, y0 + R, zc),
      sphere(R, x0 + R, y0 + R, zc), sphere(R, x1 - R, y0 + R, zc),
      sphere(R, x0 + R, y1 - R, zc), sphere(R, x1 - R, y1 - R, zc),
    ]);
  };
  const floorWedges = (x0: number, y0: number, x1: number, y1: number, fz: number, R: number) => {
    const zc = fz + R;
    const parts = [
      cut(box(x0, y0, fz, x1, y0 + R, zc), cylX(R, x1 - x0, x0, y0 + R, zc)),
      cut(box(x0, y1 - R, fz, x1, y1, zc), cylX(R, x1 - x0, x0, y1 - R, zc)),
      cut(box(x0, y0, fz, x0 + R, y1, zc), cylY(R, y1 - y0, x0 + R, y0, zc)),
      cut(box(x1 - R, y0, fz, x1, y1, zc), cylY(R, y1 - y0, x1 - R, y0, zc)),
    ];
    for (const [cx, cy, wx, wy] of [
      [x0 + R, y0 + R, x0, y0], [x1 - R, y0 + R, x1, y0],
      [x0 + R, y1 - R, x0, y1], [x1 - R, y1 - R, x1, y1],
    ] as const) {
      parts.push(cut(
        box(Math.min(cx, wx), Math.min(cy, wy), fz, Math.max(cx, wx), Math.max(cy, wy), zc),
        sphere(R, cx, cy, zc)));
    }
    return parts;
  };
  const fuseWedges = (base: ShapeHandle, parts: ShapeHandle[]) => {
    let p = base;
    for (const w of parts) p = solid(raw.fuse(p, w));
    return p;
  };
  const pocket = () => cut(plate(), box(25, 15, 6, 75, 45, 13));
  const variants: Record<string, () => ShapeHandle> = {
    baseRectR2: () => solid(raw.fuse(pocket(), islandBase(45, 25, 55, 35, 6, 10, 2))),
    baseCircR2: () => {
      const p = cut(plate(), cylZ(20, 7, 50, 30, 6));
      const ring = cut(cylZ(10, 2, 50, 30, 6),
        raw.translate(raw.makeTorus(10, 2), 50, 30, 8));
      return solid(raw.fuse(solid(raw.fuse(p, cylZ(8, 4, 50, 30, 6))), ring));
    },
    floorPlusBase: () => solid(raw.fuse(
      fuseWedges(pocket(), floorWedges(25, 15, 75, 45, 6, 2)),
      islandBase(45, 25, 55, 35, 6, 10, 2))),
    topPlusBase: () => solid(raw.fuse(pocket(), solid(raw.fuse(
      islandTop(45, 25, 55, 35, 6, 10, 1),
      islandBase(45, 25, 55, 35, 6, 8, 2))))),
    basePartialSouth: () => {
      let isl = box(45, 25, 6, 55, 35, 10);
      isl = solid(raw.fuse(isl, cut(box(45, 23, 6, 55, 25, 8), cylX(2, 10, 45, 23, 8))));
      isl = solid(raw.fuse(isl, cut(box(43, 23, 6, 45, 25, 8), sphere(2, 43, 23, 8))));
      isl = solid(raw.fuse(isl, cut(box(55, 23, 6, 57, 25, 8), sphere(2, 57, 23, 8))));
      return solid(raw.fuse(pocket(), isl));
    },
    baseMixed: () => {
      let isl = box(45, 25, 6, 55, 35, 10);
      const wedges = [
        cut(box(45, 22, 6, 55, 25, 9), cylX(3, 10, 45, 22, 9)),
        cut(box(45, 35, 6, 55, 37, 8), cylX(2, 10, 45, 37, 8)),
        cut(box(43, 25, 6, 45, 35, 8), cylY(2, 10, 43, 25, 8)),
        cut(box(55, 25, 6, 57, 35, 8), cylY(2, 10, 57, 25, 8)),
      ];
      for (const w of wedges) isl = solid(raw.fuse(isl, w));
      return solid(raw.fuse(pocket(), isl));
    },
    baseNarrow: () => solid(raw.fuse(pocket(), islandBase(28, 25, 38, 35, 6, 10, 2))),
    baseHeightEqR: () => solid(raw.fuse(pocket(), islandBase(45, 25, 55, 35, 6, 8, 2))),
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

const FLY = { roundover: { fly: true, ball_dia_mm: 3.175 } };
const layerNames = (man: PartManifest) => man.layers.map((l) => l.layer);
const roundLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "roundover") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));

describe("island-base fillet detection (v428islandbasefillet)", () => {
  test("default off: base classification stands, bull-nose record, no roundover naming", async () => {
    const { man } = await classify("baseRectR2");
    expect(roundLayers(man).length).toBe(0);
    expect(man.flags.some((f) => f.includes("roundover_"))).toBe(false);
    const pocket = man.layers.find((l) => l.layer === "POCKET_D6.00") as Obj;
    expect(pocket.est.floor_fillet_radius_mm).toBeCloseTo(2, 3);
    expect(pocket.est.islands[0].bbox_mm).toEqual([43, 23, 57, 37]);
    expect(man.post_process.length).toBeGreaterThan(0);
  }, 60_000);

  test("rect island-base R2 flies: wall contour, island shrunk to wall, tangent+post+bull-nose consumed", async () => {
    const { man, dxfs } = await classify("baseRectR2", FLY);
    const ros = roundLayers(man);
    expect(ros.length).toBe(1);
    expect(ros[0]!.layer).toContain("ROUNDOVER_ISLAND_BASE");
    expect(ros[0]!.est.bbox_mm).toEqual([45, 25, 55, 35]);
    expect(ros[0]!.est.roundover.edge).toBe("island_base");
    expect(ros[0]!.est.roundover.radius_mm).toBeCloseTo(2, 3);
    expect(ros[0]!.est.roundover.ball_dia_mm).toBeCloseTo(3.175, 3);
    expect(dxfs.has(ros[0]!.layer)).toBe(true);
    const pocket = man.layers.find((l) => l.layer === "POCKET_D6.00") as Obj;
    expect(pocket.est.islands?.length).toBe(1);
    expect(pocket.est.islands[0].bbox_mm).toEqual([45, 25, 55, 35]);
    expect(pocket.est.floor_fillet_radius_mm).toBeUndefined();
    expect(layerNames(man)).toContain("POCKET_D2.00");
    expect(layerNames(man)).not.toContain("POCKET_D4.00");
    const flag = flagWith(man, "roundover_detected");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("island-base");
    expect(man.post_process.length).toBe(0);
  }, 60_000);

  test("circular island-base flies: wall R8 contour, hole census consumed, post consumed", async () => {
    const { man } = await classify("baseCircR2", FLY);
    const ros = roundLayers(man);
    expect(ros.length).toBe(1);
    expect(ros[0]!.est.roundover.edge).toBe("island_base");
    expect(ros[0]!.est.bbox_mm).toEqual([42, 22, 58, 38]);
    const pocket = man.layers.find((l) => l.layer === "POCKET_D6.00") as Obj;
    expect(pocket.est.islands?.length).toBe(1);
    expect(pocket.est.islands[0].bbox_mm).toEqual([42, 22, 58, 38]);
    expect(pocket.est.floor_fillet_radius_mm).toBeUndefined();
    expect(man.flags.some((f) => f.includes("HOLE NOT FROM TOP"))).toBe(false);
    expect(man.post_process.length).toBe(0);
  }, 60_000);

  test("floor + island-base both fly, never double, post consumed", async () => {
    const { man } = await classify("floorPlusBase", FLY);
    const ros = roundLayers(man);
    expect(ros.length).toBe(2);
    expect(ros.some((r) => r.est.roundover.edge === "pocket_floor")).toBe(true);
    expect(ros.some((r) => r.est.roundover.edge === "island_base")).toBe(true);
    const pocket = man.layers.find((l) => l.layer === "POCKET_D6.00") as Obj;
    expect(pocket.est.floor_fillet_radius_mm).toBeUndefined();
    expect(pocket.est.islands[0].bbox_mm).toEqual([45, 25, 55, 35]);
    expect(man.post_process.length).toBe(0);
  }, 60_000);

  test("island-top + island-base both fly, post consumed", async () => {
    const { man } = await classify("topPlusBase", FLY);
    const ros = roundLayers(man);
    expect(ros.length).toBe(2);
    expect(ros.some((r) => r.est.roundover.edge === "island_top")).toBe(true);
    expect(ros.some((r) => r.est.roundover.edge === "island_base")).toBe(true);
    expect(man.post_process.length).toBe(0);
  }, 60_000);

  test("no tool: NOT FLOWN named island-base, post + bull-nose record stand, tangent consumed", async () => {
    const { man } = await classify("baseRectR2", { roundover: { fly: true } });
    expect(roundLayers(man).length).toBe(0);
    const flag = flagWith(man, "roundover_not_flown");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("island-base");
    expect(flag!.toLowerCase()).toMatch(/ball|tool/);
    expect(man.post_process.length).toBeGreaterThan(0);
    const pocket = man.layers.find((l) => l.layer === "POCKET_D6.00") as Obj;
    expect(pocket.est.floor_fillet_radius_mm).toBeCloseTo(2, 3);
    expect(pocket.est.islands[0].bbox_mm).toEqual([43, 23, 57, 37]);
    expect(layerNames(man)).not.toContain("POCKET_D4.00");
  }, 60_000);

  test("ball too big for concave island-base R: named not flown", async () => {
    const { man } = await classify("baseRectR2",
      { roundover: { fly: true, ball_dia_mm: 6.35 } });
    expect(roundLayers(man).length).toBe(0);
    const flag = flagWith(man, "roundover_not_flown");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("island-base");
    expect(flag!.toLowerCase()).toMatch(/smaller ball|fit|concave/);
    expect(man.post_process.length).toBeGreaterThan(0);
  }, 60_000);

  test("narrow island-to-pocket-wall gap: groove collision named", async () => {
    const { man } = await classify("baseNarrow", FLY);
    expect(roundLayers(man).length).toBe(0);
    const flag = flagWith(man, "roundover_not_flown");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("island-base");
    expect(flag!.toLowerCase()).toMatch(/clearance|pocket wall|groove|narrow/);
    expect(man.post_process.length).toBeGreaterThan(0);
  }, 60_000);

  test("partial flown (v428partialfloorisland) / mixed / height=R: ambiguous named, no layer guessed", async () => {
    const partial = await classify("basePartialSouth", FLY);
    const pro = roundLayers(partial.man);
    expect(pro.length).toBe(1);
    expect(pro[0].est.roundover.partial).toBeDefined();
    expect(flagWith(partial.man, "roundover_detected")!.toLowerCase())
      .toMatch(/partial/);
    const mixed = await classify("baseMixed", FLY);
    expect(roundLayers(mixed.man).length).toBe(0);
    const mf = flagWith(mixed.man, "roundover_ambiguous") ??
      flagWith(mixed.man, "roundover_not_flown");
    expect(mf).toBeDefined();
    expect(mf!.toLowerCase()).toMatch(/mixed|non-uniform|radii/);
    const eq = await classify("baseHeightEqR", FLY);
    expect(roundLayers(eq.man).length).toBe(0);
    const ef = flagWith(eq.man, "roundover_ambiguous") ??
      flagWith(eq.man, "roundover_not_flown");
    expect(ef!.toLowerCase()).toMatch(/height|wall band|island top/);
  }, 120_000);
});

describe("island-base generator (direct)", () => {
  const tool: Obj = {
    id: "BN3.175", kind: "ball-nose", dia_mm: 3.175,
    feed_mm_s: 10, plunge_mm_s: 5, spindle_rpm: 12000,
  };
  const part: Obj = { name: "P", top_z: 12 };
  const errorNameOf = (fn: () => unknown): string => {
    try { fn(); } catch (e) { return ((e as Obj).code ?? (e as Obj).errorName) as string; }
    throw new Error("expected a named refusal, build succeeded");
  };
  // Concave pricing R2/ball3.175/scallop0.01: 6 passes.
  const baseLayer = (rec: Obj): Obj => ({
    layer: "ROUNDOVER_ISLAND_BASE_R2.00",
    operation: "roundover",
    start_depth: 4, cut_depth: 2,
    est: { roundover: {
      radius_mm: 2, ball_dia_mm: 3.175, scallop_mm: 0.01,
      passes: 6, stepover_mm: 0.628,
      contour_source: "pocket floor inner wire shrunk by radius (island wall)",
      tool_source: "config", edge: "island_base",
      depth_mm: 4, clearance_mm: 10, ...rec,
    } },
  });
  const wallLoop: Obj = {
    layer: "ROUNDOVER_ISLAND_BASE_R2.00", closed: true,
    segs: [
      { kind: "line", p1: { x: 45, y: 25 }, p2: { x: 55, y: 25 } },
      { kind: "line", p1: { x: 55, y: 25 }, p2: { x: 55, y: 35 } },
      { kind: "line", p1: { x: 55, y: 35 }, p2: { x: 45, y: 35 } },
      { kind: "line", p1: { x: 45, y: 35 }, p2: { x: 45, y: 25 } },
    ],
  };
  const buildBase = (l: Obj, ctx?: Obj) =>
    (buildRoundover as unknown as (...args: unknown[]) => Obj[])(
      l, {}, tool, part, 20, [wallLoop], ctx);

  test("passes offset outward from island wall on concave locus, tip reaches floor", () => {
    const out = buildBase(baseLayer({}));
    const moves = out[0].moves as Obj[];
    const zs = moves.map((m) => m.z).filter((z) => typeof z === "number" && z < 20);
    expect(Math.min(...zs)).toBeCloseTo(6, 3);
    expect(Math.max(...zs)).toBeCloseTo(8 - 1.5875, 2);
    const deep = moves.filter((m) => typeof m.z === "number" && Math.abs(m.z - 6) < 1e-6);
    expect(deep.some((m) => Math.abs(m.y - 23) < 0.01)).toBe(true);
    expect(deep.some((m) => Math.abs(m.x - 57) < 0.01)).toBe(true);
    const wall = moves.filter((m) =>
      typeof m.z === "number" && Math.abs(m.z - (8 - 1.5875)) < 0.001);
    expect(wall.some((m) => Math.abs(m.y - (25 - 1.5875)) < 0.01)).toBe(true);
    expect(wall.some((m) => Math.abs(m.x - (55 + 1.5875)) < 0.01)).toBe(true);
  });

  test("hostile record refuses by name: ball>R, clearance, missing, passes, neighbour, clamp", () => {
    expect(errorNameOf(() => buildBase(baseLayer({ ball_dia_mm: 6.35 }))))
      .toMatch(/roundover/);
    expect(errorNameOf(() => buildBase(baseLayer({ clearance_mm: 3 }))))
      .toMatch(/roundover/);
    expect(errorNameOf(() => buildBase(baseLayer({ depth_mm: undefined }))))
      .toMatch(/roundover/);
    expect(errorNameOf(() => buildBase(baseLayer({ passes: 9 }))))
      .toMatch(/roundover/);
    expect(errorNameOf(() => buildBase(baseLayer({}),
      { keepOuts: [{ name: "Q", pts: [{ x: 58, y: 30 }] }] })))
      .toMatch(/roundover_neighbour_collision/);
    expect(errorNameOf(() => buildBase(baseLayer({}),
      { clamps: [{ id: "C1", x: 58, y: 30, w: 4, d: 4 }] })))
      .toMatch(/roundover_clamp_collision/);
  });
});

describe("island-base e2e (plan -> toolpaths -> gcode -> sim)", () => {
  test(
    "island-top + island-base flown after pocket before profile, sim clean; flag-off none",
    async () => {
      const step = steps.get("topPlusBase")!;
      const run = async (name: string, cfg: Obj) => {
        const cfgPath = join(root, `${name}-config.json`);
        writeFileSync(cfgPath, JSON.stringify(cfg));
        const home = join(root, "home");
        mkdirSync(home, { recursive: true });
        const out = join(root, name);
        const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
        await cmdPlan(ctx, { step, out, mode: "full" });
        await cmdToolpaths(ctx, { job_dir: out });
        const job = JSON.parse(readFileSync(join(out, "job.json"), "utf-8")) as Obj;
        return { out, job, ctx };
      };
      const base = { toolplan: { tool_change_seconds: 120 } };
      const on = await run("e2e-on", { ...base, ...FLY });
      const off = await run("e2e-off", base);

      const ros = on.job.layers.filter((l: Obj) => l.operation === "roundover");
      expect(ros.length).toBe(2);
      expect(on.job.post_process.length).toBe(0);
      const ops = on.job.toolpaths.operations as Obj[];
      const roIdxs = ops.map((o, i) => (o.operation === "roundover" ? i : -1))
        .filter((i) => i >= 0);
      const pocketIdx = ops.findIndex((o) => o.operation === "pocket");
      const profIdx = ops.findIndex((o) => o.operation === "profile");
      expect(roIdxs.length).toBe(2);
      for (const i of roIdxs) {
        expect(ops[i]!.moves.length).toBeGreaterThan(0);
        expect(i).toBeGreaterThan(pocketIdx);
        expect(i).toBeLessThan(profIdx);
      }

      await cmdSim(on.ctx, { job_dir: on.out, verify: true });
      await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
      await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
      const sim = simVerifyEnvelope(on.out) as Obj;
      console.log(
        `island-base e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
          `failed_probes ${sim.counts?.failed_probes} ` +
          `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
          `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3} ` +
          `error ${sim.validation?.parts?.[0]?.error}`,
      );
      expect(sim.ok).toBe(true);
      expect(sim.global.gouge_columns).toBe(0);
      expect(sim.counts.failed_probes).toBe(0);
      expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);
      expect(sim.validation.parts[0].extra_volume_mm3).toBeLessThan(60);

      // Hostile wrong-R record: sim fails by name, never
      // flies the guessed radius.
      const hostileOut = join(root, "e2e-hostile");
      cpSync(on.out, hostileOut, { recursive: true });
      const hostileJob = JSON.parse(
        readFileSync(join(hostileOut, "job.json"), "utf-8")) as Obj;
      const baseLayerRec = hostileJob.layers.find(
        (l: Obj) => l.est?.roundover?.edge === "island_base") as Obj;
      baseLayerRec.est.roundover.radius_mm = 3;
      writeFileSync(join(hostileOut, "job.json"), JSON.stringify(hostileJob));
      let hostileErr = "";
      try {
        await cmdSim(on.ctx, { job_dir: hostileOut, verify: true });
      } catch (e) {
        hostileErr = `${(e as Obj).errorName ?? ""} ${(e as Error).message}`;
      }
      expect(hostileErr).toMatch(/roundover_record_missing|sim_mismatch/);

      expect(off.job.layers.some((l: Obj) => l.operation === "roundover")).toBe(false);
      expect(off.job.flags.some((f: string) => f.includes("roundover_detected"))).toBe(false);
      expect(existsSync(join(off.out, "job.json"))).toBe(true);
    },
    600_000,
  );
});
