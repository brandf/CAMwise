// v428pocketfloorfillet — pocket floor-fillet +
// island/boss-top fillet ring measure + opt-in fly.
//
// Verify-first census on base v4 1c5f0276 (probe,
// TMPDIR=tmp-scratch, node_modules copied sibling,
// never bun install; raw-kernel constructive fixtures,
// plate 100x60x12, roundover.fly ball 3.175):
// - floorRectR2 (walls 30..70x20..40, floor Z6, floor
//   fillet R2, sharp plan corners): POCKET_D4.00 wall
//   bbox + PROFILE only; POCKET SUPPRESSED floor Z6
//   (sphere corners read freeform), THROUGH MERGED
//   92%, post cnc_3d fillet pocket-floor x3 +
//   tapered-wall x4. No roundover naming, pocket
//   depth/outline wrong, bull-nose NOT recorded.
// - floorCircR2 (wall R15, floor Z6, torus major13
//   minor2): POCKET_D6.00 + PROFILE, post annotated
//   bull-nose-covered (floor fillet recorded on the
//   pocket — already flown by the bull-nose finish
//   when the plan carries it; an opt-in ball route
//   must not double-fly it).
// - islandTopR2 (pocket 25..75x15..45 floor Z6,
//   island wall 45..55x25..35 top Z10 fillet R2):
//   spurious POCKET_D2.00 (island top) + POCKET_D4.00
//   (tangent ring) + real POCKET_D6.00 with island;
//   post fillet "pocket floor (Z 10.00)" x4 falsely
//   annotated bull-nose-covered + tapered x4. The
//   island-top ring is not flown and its coverage
//   claim is wrong.
// - islandCircR2 (pocket R20, island wall R8 top Z10
//   R2): POCKET_D2.00 island bbox + POCKET_D6.00 with
//   NO island record, HOLE NOT FROM TOP D16 Z6..8
//   (island wall read as a hole), bull-nose claim.
// - topPlusFloor (pocket-top R2 + floor R2): pocket-
//   top roundover_ambiguous (wall pocket is D4, no
//   outline match), floor post stands — neither flies.
// - floorPartialSouth / floorNarrow (width 5) /
//   floorShallowBand (depth 2.5): same D4/suppressed/
//   merged/post shape, no partial/narrow naming.
// - floorDepthEqR (depth 2 = R): no pocket layer,
//   suppressed + vcarve_ambiguous + internal-top
//   roundover_ambiguous, post stands.
// - floorMixed (south R3, rest R2): POCKET_D6.00,
//   FLOOR FILLET RADII DIFFER, bull-nose R2 recorded
//   (larger fillet cut to R2 profile, named).
// - islandCloseWall (gap 3) / islandLow (height 3) /
//   islandPartialSouth: spurious pockets + post, no
//   clearance/height/partial naming.
// - bossFlushTop (island top Z12 = part top):
//   roundover_ambiguous island/boss, spurious
//   POCKET_D2.00, hand_router post stands.
// - Default off identical to fly in every case above
//   (no roundover_ naming at all off).
//
// Slice shape (M2): same opt-in roundover config,
// default off byte-identical. Floor ring measured
// against the pocket floor face (wall = floor outline
// expanded by R, coverage rings the wall contour,
// pocket corrected to full depth whether flown or
// not, tangent-ring/suppressed/merged artifacts
// consumed where the ring owns them); island-top
// ring measured against the island top face (wall =
// top outline expanded by R, validated against the
// containing pocket's island wire / wall gap, spurious
// island-top/tangent pockets and the island-wall hole
// census consumed). Floor fillet is concave: ball
// radius must fit R (dia <= 2R), passes on the arc
// centre locus inset from the wall, tip reaching the
// floor exactly; clearance = run from wall to the
// opposite fillet/island obstruction. Island-top is
// convex: passes offset outward from the top contour
// (outer-edge locus), groove must clear the pocket
// floor (height >= R+rb) and pocket wall (gap > ball
// dia). Flown floor ring suppresses the pocket's
// bull-nose floor-fillet record (never double-flown);
// not-flown leaves it standing. Partial / mixed /
// R>=depth / no wall band: roundover_ambiguous.
// No tool / ball too big / groove collision:
// roundover_not_flown with binding reason + remedy,
// post stands. Rank after pocket, before profile.
// Generator refuses hostile records by name; sim
// design arc/envelope from the measured record,
// never moves; hostile wrong-R record fails by name.
//
// E2E LEG: floor-fillet + island-top part -> plan
// (pocket, then roundovers, then profile) ->
// toolpaths -> gcode verified -> sim ok gouge 0
// failed_probes 0 oopsie 0, post consumed; hostile
// narrow/no-tool named; flag-off no roundover layer;
// pocket-top control in topPlusFloor classify leg.
//
// v428fullpassh1real census (Dec 27 full pass, base
// v4 5d056f2a): e2e leg below red, sim stock_oopsie
// 27.7 mm3 over 23136 columns max depth 1.30 mm,
// worst cluster at the island centre (50,30), extra
// 3.1 mm3 floor-fillet scallop decomposed. Isolation:
// dropping island/floor roundover ops, pocket D2,
// profile, or pocket D6 finish ops leaves the oopsie
// byte-identical — the flown pocket floor (z6) reads
// against a raised design void floor. Root cause in
// sim_validate pocket void: when the floor fillet is
// flown via the pocket_floor roundover (bull-nose
// record suppressed), rc falls to the scalar
// filletLoAtCropped all-boundary surface, which raises
// the void floor along the fillet arc around EVERY
// mask boundary — including the sharp island base
// (island-top fillet is at the top, base is sharp),
// where the intended floor is flat z6. The
// v428islandbasefillet bands form (arc only along
// each flown ring's own boundary, sharp opposite
// boundary flat) triggers only with an island_base
// ring or a partial span, missing the floor-ring-only
// + island case. Predicted ring: island perimeter
// 40 mm x arc integral 0.86 mm2 ~= 34 mm3 before
// boundary-excuse columns, matching 27.7. M2 fix:
// bands form whenever a flown pocket_floor ring
// supplies the arc; bull-nose scalar unchanged;
// oopsie gate itself untouched (hostile lowered
// pocket still fails stock_oopsie by name).
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/pocket_floor_fillet.test.ts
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
import { roundoverPassCount } from "../model/job.ts";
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
  root = mkdtempSync(join(SCRATCH, "pocketfloor-"));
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
  // Floor-fillet wedge material for a rect pocket
  // (walls x0..x1,y0..y1, floor fz, fillet R): side
  // wedges + sphere corners, fused into the pocket.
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
  // Sequential fuse: one fused wedge solid loses the
  // north tangent cylinder face (kernel tangent fuse).
  const fuseWedges = (base: ShapeHandle, parts: ShapeHandle[]) => {
    let p = base;
    for (const w of parts) p = solid(raw.fuse(p, w));
    return p;
  };
  const pocketFloor = (base: ShapeHandle, x0: number, y0: number, x1: number, y1: number, fz: number, R: number) =>
    fuseWedges(cut(base, box(x0, y0, fz, x1, y1, 13)), floorWedges(x0, y0, x1, y1, fz, R));
  const pocketTop = (base: ShapeHandle, x0: number, y0: number, x1: number, y1: number, fz: number, R: number) => {
    const T = 12, zc = T - R;
    let p = cut(base, box(x0, y0, fz, x1, y1, T + 1));
    const wedges: [ShapeHandle, ShapeHandle][] = [
      [box(x0 - R, y0 - R, zc, x1 + R, y0, T + 1), cylX(R, x1 - x0 + 2 * R, x0 - R, y0 - R, zc)],
      [box(x0 - R, y1, zc, x1 + R, y1 + R, T + 1), cylX(R, x1 - x0 + 2 * R, x0 - R, y1 + R, zc)],
      [box(x0 - R, y0 - R, zc, x0, y1 + R, T + 1), cylY(R, y1 - y0 + 2 * R, x0 - R, y0 - R, zc)],
      [box(x1, y0 - R, zc, x1 + R, y1 + R, T + 1), cylY(R, y1 - y0 + 2 * R, x1 + R, y0 - R, zc)],
    ];
    for (const [b, c] of wedges) p = cut(p, cut(b, c));
    for (const [cx, cy] of [[x0 - R, y0 - R], [x1 + R, y0 - R], [x0 - R, y1 + R], [x1 + R, y1 + R]] as const) {
      const cb = box(Math.min(cx, cx < x0 ? x0 : x1), Math.min(cy, cy < y0 ? y0 : y1), zc,
        Math.max(cx, cx < x0 ? x0 : x1), Math.max(cy, cy < y0 ? y0 : y1), T + 1);
      p = cut(p, cut(cb, sphere(R, cx, cy, zc)));
    }
    return p;
  };
  // Island wall x0..x1,y0..y1 on floor fz, top tz,
  // top-edge fillet R (top face inset R).
  const island = (x0: number, y0: number, x1: number, y1: number, fz: number, tz: number, R: number) => {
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
  const variants: Record<string, () => ShapeHandle> = {
    floorRectR2: () => pocketFloor(plate(), 30, 20, 70, 40, 6, 2),
    floorCircR2: () => {
      const p = cut(plate(), cylZ(15, 7, 50, 30, 6));
      const ring = cut(cylZ(15, 2, 50, 30, 6),
        raw.translate(raw.makeTorus(13, 2), 50, 30, 8));
      return solid(raw.fuse(p, ring));
    },
    islandTopR2: () => solid(raw.fuse(
      cut(plate(), box(25, 15, 6, 75, 45, 13)),
      island(45, 25, 55, 35, 6, 10, 2))),
    islandCircR2: () => {
      const p = cut(plate(), cylZ(20, 7, 50, 30, 6));
      const isl = fuseAll([
        cylZ(8, 2, 50, 30, 6), cylZ(6, 2, 50, 30, 8),
        raw.translate(raw.makeTorus(6, 2), 50, 30, 8),
      ]);
      return solid(raw.fuse(p, isl));
    },
    floorPlusIslandTop: () => solid(raw.fuse(
      pocketFloor(plate(), 25, 15, 75, 45, 6, 2),
      island(45, 25, 55, 35, 6, 10, 2))),
    topPlusFloor: () => fuseWedges(
      pocketTop(plate(), 30, 20, 70, 40, 6, 2),
      floorWedges(30, 20, 70, 40, 6, 2)),
    floorPartialSouth: () => {
      const p = cut(plate(), box(30, 20, 6, 70, 40, 13));
      const w = fuseAll([
        cut(box(30, 20, 6, 70, 22, 8), cylX(2, 40, 30, 22, 8)),
        cut(box(30, 20, 6, 32, 22, 8), sphere(2, 32, 22, 8)),
        cut(box(68, 20, 6, 70, 22, 8), sphere(2, 68, 22, 8)),
      ]);
      return solid(raw.fuse(p, w));
    },
    floorMixed: () => {
      const p = cut(plate(), box(30, 20, 6, 70, 40, 13));
      const parts = [
        cut(box(30, 20, 6, 70, 23, 9), cylX(3, 40, 30, 23, 9)),
        cut(box(30, 38, 6, 70, 40, 8), cylX(2, 40, 30, 38, 8)),
        cut(box(30, 20, 6, 32, 40, 8), cylY(2, 20, 32, 20, 8)),
        cut(box(68, 20, 6, 70, 40, 8), cylY(2, 20, 68, 20, 8)),
      ];
      return solid(raw.fuse(p, fuseAll(parts)));
    },
    floorNarrow: () => pocketFloor(plate(), 47.5, 20, 52.5, 40, 6, 2),
    floorDepthEqR: () => pocketFloor(plate(), 30, 20, 70, 40, 10, 2),
    islandCloseWall: () => solid(raw.fuse(
      cut(plate(), box(25, 15, 6, 75, 45, 13)),
      island(28, 25, 38, 35, 6, 10, 2))),
    islandLow: () => solid(raw.fuse(
      cut(plate(), box(25, 15, 6, 75, 45, 13)),
      island(45, 25, 55, 35, 6, 9, 2))),
    islandPartialSouth: () => {
      const p = cut(plate(), box(25, 15, 6, 75, 45, 13));
      let isl = box(45, 25, 6, 55, 35, 10);
      isl = cut(isl, cut(box(45, 25, 8, 55, 27, 11), cylX(2, 10, 45, 27, 8)));
      return solid(raw.fuse(p, isl));
    },
    bossFlushTop: () => solid(raw.fuse(
      cut(plate(), box(25, 15, 6, 75, 45, 13)),
      island(45, 25, 55, 35, 6, 12, 2))),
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

describe("pocket floor / island-top fillet detection (v428pocketfloorfillet)", () => {
  test("default off: base classification stands, no roundover naming", async () => {
    const { man } = await classify("floorRectR2");
    expect(roundLayers(man).length).toBe(0);
    expect(man.flags.some((f) => f.includes("roundover_"))).toBe(false);
    expect(man.post_process.some((p) => p.method === "cnc_3d")).toBe(true);
    const isl = await classify("islandTopR2");
    expect(roundLayers(isl.man).length).toBe(0);
    expect(isl.man.flags.some((f) => f.includes("roundover_"))).toBe(false);
  }, 60_000);

  test("rect floor fillet R2 flies: wall contour, pocket corrected D6, post+artifacts consumed, no bull-nose double", async () => {
    const { man, dxfs } = await classify("floorRectR2", FLY);
    const ros = roundLayers(man);
    expect(ros.length).toBe(1);
    expect(ros[0]!.layer).toContain("ROUNDOVER_POCKET_FLOOR");
    expect(ros[0]!.est.bbox_mm).toEqual([30, 20, 70, 40]);
    expect(ros[0]!.est.roundover.edge).toBe("pocket_floor");
    expect(ros[0]!.est.roundover.radius_mm).toBeCloseTo(2, 3);
    expect(ros[0]!.est.roundover.ball_dia_mm).toBeCloseTo(3.175, 3);
    expect(dxfs.has(ros[0]!.layer)).toBe(true);
    const pocket = man.layers.find((l) => l.layer === "POCKET_D6.00") as Obj;
    expect(pocket).toBeDefined();
    expect(pocket.est.bbox_mm).toEqual([30, 20, 70, 40]);
    expect(pocket.est.floor_fillet_radius_mm).toBeUndefined();
    expect(layerNames(man)).not.toContain("POCKET_D4.00");
    const flag = flagWith(man, "roundover_detected");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("floor");
    expect(man.post_process.length).toBe(0);
    expect(man.flags.some((f) => f.includes("POCKET SUPPRESSED"))).toBe(false);
    expect(man.flags.some((f) => f.includes("THROUGH FEATURE MERGED"))).toBe(false);
  }, 60_000);

  test("circular floor fillet flies: wall R15 contour, bull-nose record suppressed", async () => {
    const { man } = await classify("floorCircR2", FLY);
    const ros = roundLayers(man);
    expect(ros.length).toBe(1);
    expect(ros[0]!.est.roundover.edge).toBe("pocket_floor");
    expect(ros[0]!.est.bbox_mm).toEqual([35, 15, 65, 45]);
    const pocket = man.layers.find((l) => l.layer === "POCKET_D6.00") as Obj;
    expect(pocket.est.floor_fillet_radius_mm).toBeUndefined();
    expect(man.post_process.length).toBe(0);
  }, 60_000);

  test("island-top R2 flies: top contour, tangent pocket gone, island + top-clearing pockets stand, post consumed", async () => {
    const { man } = await classify("islandTopR2", FLY);
    const ros = roundLayers(man);
    expect(ros.length).toBe(1);
    expect(ros[0]!.layer).toContain("ROUNDOVER_ISLAND_TOP");
    expect(ros[0]!.est.bbox_mm).toEqual([47, 27, 53, 33]);
    expect(ros[0]!.est.roundover.edge).toBe("island_top");
    expect(ros[0]!.est.roundover.radius_mm).toBeCloseTo(2, 3);
    expect(layerNames(man)).toContain("POCKET_D2.00");
    expect(layerNames(man)).not.toContain("POCKET_D4.00");
    const pocket = man.layers.find((l) => l.layer === "POCKET_D6.00") as Obj;
    expect(pocket.est.islands?.length).toBe(1);
    expect(man.post_process.length).toBe(0);
    expect(flagWith(man, "roundover_detected")!.toLowerCase()).toContain("island");
  }, 60_000);

  test("circular island-top flies: island record restored, hole census consumed", async () => {
    const { man } = await classify("islandCircR2", FLY);
    const ros = roundLayers(man);
    expect(ros.length).toBe(1);
    expect(ros[0]!.est.roundover.edge).toBe("island_top");
    expect(ros[0]!.est.bbox_mm).toEqual([44, 24, 56, 36]);
    expect(layerNames(man)).toContain("POCKET_D2.00");
    const pocket = man.layers.find((l) => l.layer === "POCKET_D6.00") as Obj;
    expect(pocket.est.islands?.length).toBe(1);
    expect(man.flags.some((f) => f.includes("HOLE NOT FROM TOP"))).toBe(false);
    expect(man.post_process.length).toBe(0);
  }, 60_000);

  test("pocket-top + floor both fly, never double, post consumed", async () => {
    const { man } = await classify("topPlusFloor", FLY);
    const ros = roundLayers(man);
    expect(ros.length).toBe(2);
    expect(ros.some((r) => r.est.roundover.edge === "pocket_top")).toBe(true);
    expect(ros.some((r) => r.est.roundover.edge === "pocket_floor")).toBe(true);
    expect(man.post_process.length).toBe(0);
  }, 60_000);

  test("flush boss-top flies as island-top, post consumed", async () => {
    const { man } = await classify("bossFlushTop", FLY);
    const ros = roundLayers(man);
    expect(ros.length).toBe(1);
    expect(ros[0]!.est.roundover.edge).toBe("island_top");
    expect(layerNames(man)).not.toContain("POCKET_D2.00");
    expect(man.post_process.length).toBe(0);
  }, 60_000);

  test("no tool: NOT FLOWN named floor+island, post stands, corrections stand", async () => {
    const floor = await classify("floorRectR2", { roundover: { fly: true } });
    expect(roundLayers(floor.man).length).toBe(0);
    const ff = flagWith(floor.man, "roundover_not_flown");
    expect(ff).toBeDefined();
    expect(ff!.toLowerCase()).toContain("floor");
    expect(ff!.toLowerCase()).toMatch(/ball|tool/);
    expect(floor.man.post_process.length).toBeGreaterThan(0);
    expect(layerNames(floor.man)).toContain("POCKET_D6.00");
    const isl = await classify("islandTopR2", { roundover: { fly: true } });
    expect(roundLayers(isl.man).length).toBe(0);
    expect(flagWith(isl.man, "roundover_not_flown")!.toLowerCase()).toContain("island");
    expect(isl.man.post_process.length).toBeGreaterThan(0);
    expect(layerNames(isl.man)).toContain("POCKET_D2.00");
  }, 60_000);

  test("ball too big for concave floor R / island groove to floor: named not flown", async () => {
    const big = await classify("floorRectR2",
      { roundover: { fly: true, ball_dia_mm: 6.35 } });
    expect(roundLayers(big.man).length).toBe(0);
    const bf = flagWith(big.man, "roundover_not_flown");
    expect(bf).toBeDefined();
    expect(bf!.toLowerCase()).toMatch(/smaller ball|fit|concave/);
    const isl = await classify("islandTopR2",
      { roundover: { fly: true, ball_dia_mm: 6.35 } });
    expect(roundLayers(isl.man).length).toBe(0);
    expect(flagWith(isl.man, "roundover_not_flown")!.toLowerCase())
      .toMatch(/floor|groove|smaller ball/);
  }, 60_000);

  test("narrow floor pocket / close island / low island: groove collision named", async () => {
    const narrow = await classify("floorNarrow", FLY);
    expect(roundLayers(narrow.man).length).toBe(0);
    expect(flagWith(narrow.man, "roundover_not_flown")!.toLowerCase())
      .toMatch(/narrow|opposite wall|clearance|groove/);
    const close = await classify("islandCloseWall", FLY);
    expect(roundLayers(close.man).length).toBe(0);
    expect(flagWith(close.man, "roundover_not_flown")!.toLowerCase())
      .toMatch(/clearance|pocket wall|groove|narrow/);
    const low = await classify("islandLow", FLY);
    expect(roundLayers(low.man).length).toBe(0);
    expect(flagWith(low.man, "roundover_not_flown")!.toLowerCase())
      .toMatch(/floor|groove|smaller ball/);
  }, 120_000);

  test("partial flown (v428partialfloorisland) / mixed / depth=R: ambiguous named, no layer guessed", async () => {
    const partial = await classify("floorPartialSouth", FLY);
    const pro = roundLayers(partial.man);
    expect(pro.length).toBe(1);
    expect(pro[0].est.roundover.partial).toBeDefined();
    expect(flagWith(partial.man, "roundover_detected")!.toLowerCase())
      .toMatch(/partial/);
    const mixed = await classify("floorMixed", FLY);
    expect(roundLayers(mixed.man).length).toBe(0);
    const mf = flagWith(mixed.man, "roundover_ambiguous") ??
      flagWith(mixed.man, "roundover_not_flown");
    expect(mf).toBeDefined();
    expect(mf!.toLowerCase()).toMatch(/mixed|non-uniform|radii|partial/);
    const eq = await classify("floorDepthEqR", FLY);
    expect(roundLayers(eq.man).length).toBe(0);
    const ef = flagWith(eq.man, "roundover_ambiguous") ??
      flagWith(eq.man, "roundover_not_flown");
    expect(ef!.toLowerCase()).toMatch(/depth|wall band|floor/);
    const islPartial = await classify("islandPartialSouth", FLY);
    const iro = roundLayers(islPartial.man);
    expect(iro.length).toBe(1);
    expect(iro[0].est.roundover.partial).toBeDefined();
  }, 120_000);
});

describe("pocket floor / island-top generator (direct)", () => {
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
  const floorLayer = (rec: Obj): Obj => ({
    layer: "ROUNDOVER_POCKET_FLOOR_R2.00",
    operation: "roundover",
    start_depth: 4, cut_depth: 2,
    est: { roundover: {
      radius_mm: 2, ball_dia_mm: 3.175, scallop_mm: 0.01,
      passes: 6, stepover_mm: 0.628,
      contour_source: "pocket floor outline expanded by radius (wall)",
      tool_source: "config", edge: "pocket_floor",
      depth_mm: 6, clearance_mm: 18, ...rec,
    } },
  });
  const floorLoop: Obj = {
    layer: "ROUNDOVER_POCKET_FLOOR_R2.00", closed: true,
    segs: [
      { kind: "line", p1: { x: 30, y: 20 }, p2: { x: 70, y: 20 } },
      { kind: "line", p1: { x: 70, y: 20 }, p2: { x: 70, y: 40 } },
      { kind: "line", p1: { x: 70, y: 40 }, p2: { x: 30, y: 40 } },
      { kind: "line", p1: { x: 30, y: 40 }, p2: { x: 30, y: 20 } },
    ],
  };
  const buildFloor = (l: Obj, ctx?: Obj) =>
    (buildRoundover as unknown as (...args: unknown[]) => Obj[])(
      l, {}, tool, part, 20, [floorLoop], ctx);

  test("floor passes inset from wall on concave locus, tip reaches floor", () => {
    const out = buildFloor(floorLayer({}));
    const moves = out[0].moves as Obj[];
    const zs = moves.map((m) => m.z).filter((z) => typeof z === "number" && z < 20);
    expect(Math.min(...zs)).toBeCloseTo(6, 3);
    expect(Math.max(...zs)).toBeCloseTo(8 - 1.5875, 2);
    const deep = moves.filter((m) => typeof m.z === "number" && Math.abs(m.z - 6) < 1e-6);
    expect(deep.some((m) => Math.abs(m.y - 22) < 0.01)).toBe(true);
    expect(deep.some((m) => Math.abs(m.x - 32) < 0.01)).toBe(true);
    const wall = moves.filter((m) =>
      typeof m.z === "number" && Math.abs(m.z - (8 - 1.5875)) < 0.001);
    expect(wall.some((m) => Math.abs(m.y - 21.5875) < 0.01)).toBe(true);
  });

  test("hostile floor record refuses by name: ball>R, clearance, missing, tab/clamp/neighbour", () => {
    expect(errorNameOf(() => buildFloor(floorLayer({ ball_dia_mm: 6.35 }))))
      .toMatch(/roundover/);
    expect(errorNameOf(() => buildFloor(floorLayer({ clearance_mm: 3 }))))
      .toMatch(/roundover/);
    expect(errorNameOf(() => buildFloor(floorLayer({ depth_mm: undefined }))))
      .toMatch(/roundover/);
    expect(errorNameOf(() => buildFloor(floorLayer({ passes: 9 }))))
      .toMatch(/roundover/);
  });

  test("island-top passes offset outward from top contour, groove tip below top", () => {
    const priced = roundoverPassCount(2, 3.175, 0.01)!;
    const layer: Obj = {
      layer: "ROUNDOVER_ISLAND_TOP_R2.00",
      operation: "roundover",
      start_depth: 2, cut_depth: 2 + 1.5875,
      est: { roundover: {
        radius_mm: 2, ball_dia_mm: 3.175, scallop_mm: 0.01,
        passes: priced.passes, stepover_mm: priced.stepoverMm,
        contour_source: "island top face outline",
        tool_source: "config", edge: "island_top",
        depth_mm: 4, clearance_mm: 10,
      } },
    };
    const loop: Obj = {
      layer: layer.layer, closed: true,
      segs: [
        { kind: "line", p1: { x: 47, y: 27 }, p2: { x: 53, y: 27 } },
        { kind: "line", p1: { x: 53, y: 27 }, p2: { x: 53, y: 33 } },
        { kind: "line", p1: { x: 53, y: 33 }, p2: { x: 47, y: 33 } },
        { kind: "line", p1: { x: 47, y: 33 }, p2: { x: 47, y: 27 } },
      ],
    };
    const out = (buildRoundover as unknown as (...args: unknown[]) => Obj[])(
      layer, {}, tool, part, 20, [loop]);
    const moves = out[0].moves as Obj[];
    const xs = moves.map((m) => m.x).filter((x) => typeof x === "number");
    const zs = moves.map((m) => m.z).filter((z) => typeof z === "number" && z < 20);
    expect(Math.min(...xs)).toBeCloseTo(47 - 3.5875, 2);
    expect(Math.min(...zs)).toBeCloseTo(10 - 2 - 1.5875, 2);
    const hostile = JSON.parse(JSON.stringify(layer));
    hostile.est.roundover.clearance_mm = 3;
    expect(errorNameOf(() =>
      (buildRoundover as unknown as (...args: unknown[]) => Obj[])(
        hostile, {}, tool, part, 20, [loop]))).toMatch(/roundover/);
  });
});

describe("pocket floor / island-top e2e (plan -> toolpaths -> gcode -> sim)", () => {
  test(
    "floor + island-top flown after pocket before profile, sim clean; flag-off none",
    async () => {
      const step = steps.get("floorPlusIslandTop")!;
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
        `pocket floor/island-top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
      const floorLayer = hostileJob.layers.find(
        (l: Obj) => l.est?.roundover?.edge === "pocket_floor") as Obj;
      floorLayer.est.roundover.radius_mm = 3;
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
