// v428partialfloorisland — partial pocket-floor /
// island-top / island-base roundover span measured +
// flown exactly span, opt-in.
//
// Verify-first census on base v4 460b4478 (probe,
// TMPDIR=tmp-scratch, node_modules copied sibling,
// never bun install; raw-kernel fixtures, plate
// 100x60x12, roundover.fly ball 3.175):
// - floorPartialSouth (pocket 30..70x20..40 floor Z6,
//   south floor fillet R2 + sphere corners): POCKET_D4
//   tangent + SUPPRESSED + THROUGH MERGED 92% + cnc_3d
//   fillet/tapered post; fly: roundover_ambiguous
//   "fillet face area 126 mm2 does not ring the wall
//   contour (415 mm2) — partial-edge roundover, not
//   flown", artifacts + post stand.
// - floorPartialStep (south fillet x38..62, flat step
//   terminations): POCKET_D6 ffR2 + cnc_3d post; fly:
//   same partial ambiguous (75 vs 440 mm2).
// - floorPartialArc (circular pocket R15, south-half
//   floor torus R2): POCKET_D6 ffR2, post stands; fly
//   identical to off — no roundover naming at all
//   (poly floor outline skips the ring census).
// - islandTopPartialSouth/Step (island top Z10, south
//   top fillet R2 full width / x42..58 step): D2
//   clearing ffR2 + D6 island + cnc_3d post; fly:
//   partial ambiguous, post stands.
// - islandTopPartialArc (island wall R8, south-half
//   top torus R2): D2 + D6, HOLE NOT ON POCKET FLOOR
//   D16 census, hand_router + cnc_3d post; fly
//   identical, no naming.
// - islandBasePartialSouth/Step (south base fillet
//   R2 + sphere corners / x42..58 step): tangent
//   island outline + ffR2 + post; fly: partial
//   ambiguous, post stands.
// - islandBasePartialArc (island wall R8, south-half
//   base torus R2): tangent island 40..60x20..38,
//   HOLE NOT FROM TOP D16, post; fly identical.
// - floorPartialMixed (south R2 + north R3): mixed
//   radii ambiguous (already named). Multiple south+
//   north R2: partial ambiguous, no multiple naming.
// - Short span x46..54 / narrow pocket: partial
//   ambiguous, no short/clearance naming. No-tool:
//   same ambiguous, no tool remedy naming.
//
// Slice shape (M2): same opt-in roundover config,
// default off byte-identical. A partial pocket-floor
// / island-top / island-base span is measured from
// the solid (straight span on the wall/top contour +
// groove normal, or arc centre/contour+wall radii/
// endpoint angles/sweep; corner/step/flat
// terminations; floor/island Z, clearance) and
// carried on the roundover record as `partial` — the
// single span definition classifier, generator,
// geometry plausibility, pocket floor-stock, and
// both sim legs validate. Flown ball-nose only
// (radius-bit refused by name) exactly the measured
// span after pocket before profile: concave floor/
// base passes on the arc-centre locus to the span
// endpoints (sphere tangent to wall + floor planes,
// sharp remainder never gouged), convex island-top
// passes feathered at terminations like the partial
// internal span. Pocket clearing leaves fillet wedge
// stock only along the measured span (span-aware
// floor stock), sharp remainder finishes to the
// floor. Post/bull-nose artifacts consumed for the
// flown span; full rings and pocket-top/hole/bottom
// roundover never double-flown. Short span, mixed
// radii, multiple spans, ledge/blend termination,
// narrow clearance, no recorded ball, ball too big
// for the concave ring / island groove: named
// roundover_not_flown/ambiguous with binding reason
// + remedy, never guessed, tool data never invented.
// Hostile over-extended/wrong-R span records refuse/
// fail by name.
//
// E2E LEG: partial floor step span + partial
// island-top step span part -> plan (pocket <
// roundovers < profile) -> toolpaths -> gcode
// verified -> sim ok gouge 0 failed_probes 0
// oopsie 0, post consumed, sharp remainder uncut;
// hostile over-extended record fails by name;
// flag-off none; full-ring control unchanged.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/partial_floor_island.test.ts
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
import { pocketFloorPassCount, roundoverPassCount } from "../model/job.ts";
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
  root = mkdtempSync(join(SCRATCH, "partialfloorisland-"));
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
  const cylZ = (r: number, h: number, x: number, y: number, z: number) =>
    raw.translate(raw.makeCylinder(r, h), x, y, z);
  const sphere = (r: number, x: number, y: number, z: number) =>
    raw.translate(raw.makeSphere(r), x, y, z);
  const plate = () => box(0, 0, 0, 100, 60, 12);
  const chamferPrism = (
    x0: number, y0: number, x1: number, y1: number,
    c: number, z0: number, z1: number,
  ) => {
    let p = box(x0, y0, z0, x1, y1, z1);
    for (const [cx, cy] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) {
      const d = raw.translate(
        raw.rotate(box(-c, -c, z0 - 1, c, c, z1 + 1),
          { point: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: 1 } },
          Math.PI / 4),
        cx, cy, 0);
      p = cut(p, d);
    }
    return p;
  };
  const pocketRect = () => cut(plate(), box(25, 15, 6, 75, 45, 13));
  // South floor wedge R2 on pocket 30..70x20..40
  // floor Z6, span x a..b (sphere corners optional).
  const floorSouth = (a: number, b: number, corner: boolean) => {
    const p = cut(plate(), box(30, 20, 6, 70, 40, 13));
    const parts = [cut(box(a, 20, 6, b, 22, 8), cylX(2, b - a, a, 22, 8))];
    if (corner) {
      parts.push(cut(box(a, 20, 6, a + 2, 22, 8), sphere(2, a + 2, 22, 8)));
      parts.push(cut(box(b - 2, 20, 6, b, 22, 8), sphere(2, b - 2, 22, 8)));
    }
    return solid(raw.fuse(p, fuseAll(parts)));
  };
  const variants: Record<string, () => ShapeHandle> = {
    floorPartialSouth: () => floorSouth(30, 70, true),
    floorPartialStep: () => floorSouth(38, 62, false),
    floorPartialShort: () => floorSouth(47, 53, false),
    floorPartialArc: () => {
      const p = cut(plate(), cylZ(15, 7, 50, 30, 6));
      let ring = cut(cylZ(15, 2, 50, 30, 6),
        raw.translate(raw.makeTorus(13, 2), 50, 30, 8));
      ring = cut(ring, cylZ(13, 4, 50, 30, 5));
      ring = cut(ring, box(30, 30, 5, 70, 50, 9));
      return solid(raw.fuse(p, ring));
    },
    floorFullArc: () => {
      const p = cut(plate(), cylZ(15, 7, 50, 30, 6));
      let ring = cut(cylZ(15, 2, 50, 30, 6),
        raw.translate(raw.makeTorus(13, 2), 50, 30, 8));
      ring = cut(ring, cylZ(13, 4, 50, 30, 5));
      return solid(raw.fuse(p, ring));
    },
    floorPartialMixed: () => {
      const p = floorSouth(30, 70, true);
      const w = cut(box(30, 37, 6, 70, 40, 9), cylX(3, 40, 30, 37, 9));
      return solid(raw.fuse(p, w));
    },
    floorPartialMultiple: () => {
      const p = floorSouth(30, 70, true);
      const w = fuseAll([
        cut(box(30, 38, 6, 70, 40, 8), cylX(2, 40, 30, 38, 8)),
        cut(box(30, 38, 6, 32, 40, 8), sphere(2, 32, 38, 8)),
        cut(box(68, 38, 6, 70, 40, 8), sphere(2, 68, 38, 8)),
      ]);
      return solid(raw.fuse(p, w));
    },
    floorPartialNarrowRun: () => {
      // Pocket y20..23 (3 mm run north of the south
      // wall), south fillet full width.
      const p = cut(plate(), box(30, 20, 6, 70, 23, 13));
      const w = cut(box(30, 20, 6, 70, 22, 8), cylX(2, 40, 30, 22, 8));
      return solid(raw.fuse(p, w));
    },
    floorPartialLedge: () => {
      // Step span with a diagonal (ledge) end face at
      // the east termination.
      let p = floorSouth(38, 62, false);
      const diag = raw.translate(
        raw.rotate(box(-6, -6, 5, 6, 6, 9),
          { point: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: 1 } },
          Math.PI / 4),
        62 + 4.3, 21, 0);
      p = cut(p, diag);
      return p;
    },
    islandTopPartialStep: () => {
      const p = pocketRect();
      let isl = box(35, 25, 6, 65, 35, 10);
      isl = cut(isl, cut(box(42, 25, 8, 58, 27, 11), cylX(2, 16, 42, 27, 8)));
      return solid(raw.fuse(p, isl));
    },
    islandTopPartialArc: () => {
      const p = cut(plate(), cylZ(20, 7, 50, 30, 6));
      let isl = cylZ(8, 4, 50, 30, 6);
      let wedge = cut(cylZ(8, 3, 50, 30, 8),
        raw.translate(raw.makeTorus(6, 2), 50, 30, 8));
      wedge = cut(wedge, cylZ(6, 4, 50, 30, 7));
      wedge = cut(wedge, box(30, 30, 7, 70, 50, 11));
      isl = cut(isl, wedge);
      return solid(raw.fuse(p, isl));
    },
    islandBasePartialSouth: () => {
      let isl = box(45, 25, 6, 55, 35, 10);
      isl = solid(raw.fuse(isl, cut(box(45, 23, 6, 55, 25, 8), cylX(2, 10, 45, 23, 8))));
      isl = solid(raw.fuse(isl, cut(box(43, 23, 6, 45, 25, 8), sphere(2, 43, 23, 8))));
      isl = solid(raw.fuse(isl, cut(box(55, 23, 6, 57, 25, 8), sphere(2, 57, 23, 8))));
      return solid(raw.fuse(pocketRect(), isl));
    },
    islandBasePartialStep: () => {
      const p = pocketRect();
      let isl = box(35, 25, 6, 65, 35, 10);
      isl = solid(raw.fuse(isl, cut(box(42, 23, 6, 58, 25, 8), cylX(2, 16, 42, 23, 8))));
      return solid(raw.fuse(p, isl));
    },
    islandBasePartialArc: () => {
      const p = cut(plate(), cylZ(20, 7, 50, 30, 6));
      let ring = cut(cylZ(10, 2, 50, 30, 6),
        raw.translate(raw.makeTorus(10, 2), 50, 30, 8));
      ring = cut(ring, cylZ(8, 4, 50, 30, 5));
      ring = cut(ring, box(30, 30, 5, 70, 50, 9));
      return solid(raw.fuse(solid(raw.fuse(p, cylZ(8, 4, 50, 30, 6))), ring));
    },
    islandBasePartialNarrow: () => {
      // Island south wall 3 mm from the pocket south
      // wall, south base fillet span full island width.
      const p = pocketRect();
      let isl = box(45, 18, 6, 55, 28, 10);
      isl = solid(raw.fuse(isl, cut(box(45, 16, 6, 55, 18, 8), cylX(2, 10, 45, 16, 8))));
      return solid(raw.fuse(p, isl));
    },
    floorPlusIslandTopPartial: () => {
      // E2E: pocket 25..75x15..45 (5 mm chamfered plan
      // corners) floor Z6, south floor fillet step span
      // x38..62; island 40..60x25..35 (3 mm chamfered
      // corners) top Z10, south top fillet step span
      // x45..55. Chamfered plan corners: sharp plan
      // corners leave a tool-radius corner residual
      // plain-pocket validation already names
      // stock_extra (measured sharp variant: extra
      // 1.9 mm3 at pocket corners, unrelated to spans);
      // rounded plan corners fragment the pocket census
      // outline and the span anchor names not-flown
      // (residual, post stands — never guessed).
      let p = cut(plate(), chamferPrism(25, 15, 75, 45, 5, 6, 13));
      const w = cut(box(38, 15, 6, 62, 17, 8), cylX(2, 24, 38, 17, 8));
      p = solid(raw.fuse(p, w));
      let isl = chamferPrism(40, 25, 60, 35, 3, 6, 10);
      isl = cut(isl, cut(box(45, 25, 8, 55, 27, 11), cylX(2, 10, 45, 27, 8)));
      return solid(raw.fuse(p, isl));
    },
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

describe("partial floor/island roundover detection (v428partialfloorisland)", () => {
  test("default off: base classification stands, no roundover naming", async () => {
    for (const name of ["floorPartialStep", "islandTopPartialStep", "islandBasePartialStep"]) {
      const { man } = await classify(name);
      expect(roundLayers(man).length).toBe(0);
      expect(man.flags.some((f) => f.includes("roundover_"))).toBe(false);
      expect(man.post_process.length).toBeGreaterThan(0);
    }
  }, 120_000);

  test("partial pocket-floor corner span flies exactly span, post+artifacts consumed", async () => {
    const { man, dxfs } = await classify("floorPartialSouth", FLY);
    const ros = roundLayers(man);
    expect(ros.length).toBe(1);
    expect(ros[0]!.layer).toContain("ROUNDOVER_POCKET_FLOOR");
    expect(ros[0]!.est.roundover.edge).toBe("pocket_floor");
    expect(ros[0]!.est.roundover.radius_mm).toBeCloseTo(2, 3);
    const partial = ros[0]!.est.roundover.partial;
    expect(partial).toBeDefined();
    expect(partial.kind).toBe("straight");
    expect(partial.span_length_mm).toBeCloseTo(40, 2);
    expect(partial.endpoints_mm).toEqual([[30, 20], [70, 20]]);
    expect(partial.normal_mm).toEqual([0, 1]);
    expect(partial.termination).toEqual(["corner", "corner"]);
    expect(dxfs.has(ros[0]!.layer)).toBe(true);
    const pocket = man.layers.find((l) => l.layer === "POCKET_D6.00") as Obj;
    expect(pocket).toBeDefined();
    expect(pocket.est.bbox_mm).toEqual([30, 20, 70, 40]);
    expect(pocket.est.floor_fillet_radius_mm).toBeUndefined();
    expect(flagWith(man, "roundover_detected")!.toLowerCase()).toContain("partial");
    expect(man.post_process.length).toBe(0);
    expect(man.flags.some((f) => f.includes("POCKET SUPPRESSED"))).toBe(false);
    expect(man.flags.some((f) => f.includes("THROUGH FEATURE MERGED"))).toBe(false);
  }, 60_000);

  test("partial pocket-floor step span flies, sharp remainder stands", async () => {
    const { man } = await classify("floorPartialStep", FLY);
    const ros = roundLayers(man);
    expect(ros.length).toBe(1);
    const partial = ros[0]!.est.roundover.partial;
    expect(partial.endpoints_mm).toEqual([[38, 20], [62, 20]]);
    expect(partial.normal_mm).toEqual([0, 1]);
    expect(partial.termination).toEqual(["step", "step"]);
    expect(partial.span_length_mm).toBeCloseTo(24, 2);
    const pocket = man.layers.find((l) => l.layer === "POCKET_D6.00") as Obj;
    expect(pocket.est.floor_fillet_radius_mm).toBeUndefined();
    expect(man.post_process.length).toBe(0);
  }, 60_000);

  test("partial island-top step span flies feathered, clearing pocket stands, post consumed", async () => {
    const { man } = await classify("islandTopPartialStep", FLY);
    const ros = roundLayers(man);
    expect(ros.length).toBe(1);
    expect(ros[0]!.layer).toContain("ROUNDOVER_ISLAND_TOP");
    expect(ros[0]!.est.roundover.edge).toBe("island_top");
    const partial = ros[0]!.est.roundover.partial;
    expect(partial.endpoints_mm).toEqual([[42, 27], [58, 27]]);
    expect(partial.normal_mm).toEqual([0, -1]);
    expect(partial.termination).toEqual(["step", "step"]);
    expect(layerNames(man)).toContain("POCKET_D2.00");
    const pocket = man.layers.find((l) => l.layer === "POCKET_D6.00") as Obj;
    expect(pocket.est.islands?.length).toBe(1);
    expect(man.post_process.length).toBe(0);
    expect(flagWith(man, "roundover_detected")!.toLowerCase()).toContain("partial");
  }, 60_000);

  test("partial island-base corner + step spans fly, island shrunk to wall, post consumed", async () => {
    const corner = await classify("islandBasePartialSouth", FLY);
    const ros = roundLayers(corner.man);
    expect(ros.length).toBe(1);
    expect(ros[0]!.layer).toContain("ROUNDOVER_ISLAND_BASE");
    expect(ros[0]!.est.roundover.edge).toBe("island_base");
    expect(ros[0]!.est.roundover.partial.endpoints_mm).toEqual([[45, 25], [55, 25]]);
    expect(ros[0]!.est.roundover.partial.normal_mm).toEqual([0, -1]);
    expect(ros[0]!.est.roundover.partial.termination).toEqual(["corner", "corner"]);
    const pocket = corner.man.layers.find((l) => l.layer === "POCKET_D6.00") as Obj;
    expect(pocket.est.islands[0].bbox_mm).toEqual([45, 25, 55, 35]);
    expect(pocket.est.floor_fillet_radius_mm).toBeUndefined();
    expect(corner.man.post_process.length).toBe(0);

    const step = await classify("islandBasePartialStep", FLY);
    const sros = roundLayers(step.man);
    expect(sros.length).toBe(1);
    expect(sros[0]!.est.roundover.partial.endpoints_mm).toEqual([[42, 25], [58, 25]]);
    expect(sros[0]!.est.roundover.partial.termination).toEqual(["step", "step"]);
    expect(step.man.post_process.length).toBe(0);
  }, 120_000);

  test("partial arc spans fly: floor / island-top / island-base centre+radii+sweep recorded", async () => {
    const floor = await classify("floorPartialArc", FLY);
    const fros = roundLayers(floor.man);
    expect(fros.length).toBe(1);
    expect(fros[0]!.est.roundover.edge).toBe("pocket_floor");
    const fp = fros[0]!.est.roundover.partial;
    expect(fp.kind).toBe("arc");
    expect(fp.centre_mm).toEqual([50, 30]);
    expect(fp.contour_radius_mm).toBeCloseTo(15, 3);
    expect(fp.wall_radius_mm).toBeCloseTo(13, 3);
    expect(fp.sweep_deg).toBeCloseTo(180, 1);
    expect(fp.span_length_mm).toBeCloseTo(Math.PI * 15, 1);
    expect(fp.termination).toEqual(["flat", "flat"]);
    const fpocket = floor.man.layers.find((l) => l.layer === "POCKET_D6.00") as Obj;
    expect(fpocket.est.bbox_mm).toEqual([35, 15, 65, 45]);
    expect(fpocket.est.floor_fillet_radius_mm).toBeUndefined();
    expect(floor.man.post_process.length).toBe(0);

    const top = await classify("islandTopPartialArc", FLY);
    const tros = roundLayers(top.man);
    expect(tros.length).toBe(1);
    expect(tros[0]!.est.roundover.edge).toBe("island_top");
    const tp = tros[0]!.est.roundover.partial;
    expect(tp.kind).toBe("arc");
    expect(tp.centre_mm).toEqual([50, 30]);
    expect(tp.contour_radius_mm).toBeCloseTo(6, 3);
    expect(tp.wall_radius_mm).toBeCloseTo(8, 3);
    expect(tp.sweep_deg).toBeCloseTo(180, 1);
    expect(top.man.flags.some((f) => f.includes("HOLE NOT"))).toBe(false);
    expect(top.man.post_process.length).toBe(0);

    const base = await classify("islandBasePartialArc", FLY);
    const bros = roundLayers(base.man);
    expect(bros.length).toBe(1);
    expect(bros[0]!.est.roundover.edge).toBe("island_base");
    const bp = bros[0]!.est.roundover.partial;
    expect(bp.kind).toBe("arc");
    expect(bp.contour_radius_mm).toBeCloseTo(8, 3);
    expect(bp.wall_radius_mm).toBeCloseTo(10, 3);
    expect(bp.sweep_deg).toBeCloseTo(180, 1);
    const bpocket = base.man.layers.find((l) => l.layer === "POCKET_D6.00") as Obj;
    expect(bpocket.est.islands[0].bbox_mm).toEqual([42, 22, 58, 38]);
    expect(bpocket.est.floor_fillet_radius_mm).toBeUndefined();
    expect(base.man.flags.some((f) => f.includes("HOLE NOT"))).toBe(false);
    expect(base.man.post_process.length).toBe(0);
  }, 180_000);

  test("full-ring control unchanged: circular floor ring flies, no partial record", async () => {
    const { man } = await classify("floorFullArc", FLY);
    const ros = roundLayers(man);
    expect(ros.length).toBe(1);
    expect(ros[0]!.est.roundover.edge).toBe("pocket_floor");
    expect(ros[0]!.est.roundover.partial).toBeUndefined();
    expect(man.post_process.length).toBe(0);
  }, 60_000);

  test("no tool: partial spans measured, NOT FLOWN named with remedy, post stands", async () => {
    for (const name of ["floorPartialStep", "islandTopPartialStep", "islandBasePartialStep"]) {
      const { man } = await classify(name, { roundover: { fly: true } });
      expect(roundLayers(man).length).toBe(0);
      const flag = flagWith(man, "roundover_not_flown");
      expect(flag).toBeDefined();
      expect(flag!.toLowerCase()).toContain("partial");
      expect(flag!.toLowerCase()).toMatch(/ball|tool/);
      expect(man.post_process.length).toBeGreaterThan(0);
    }
  }, 120_000);

  test("ball too big / short / narrow: named not flown with binding reason", async () => {
    const bigFloor = await classify("floorPartialStep",
      { roundover: { fly: true, ball_dia_mm: 6.35 } });
    expect(roundLayers(bigFloor.man).length).toBe(0);
    expect(flagWith(bigFloor.man, "roundover_not_flown")!.toLowerCase())
      .toMatch(/smaller ball|fit|concave/);
    const bigBase = await classify("islandBasePartialStep",
      { roundover: { fly: true, ball_dia_mm: 6.35 } });
    expect(roundLayers(bigBase.man).length).toBe(0);
    expect(flagWith(bigBase.man, "roundover_not_flown")!.toLowerCase())
      .toMatch(/smaller ball|fit|concave/);
    const bigTop = await classify("islandTopPartialStep",
      { roundover: { fly: true, ball_dia_mm: 6.35 } });
    expect(roundLayers(bigTop.man).length).toBe(0);
    expect(flagWith(bigTop.man, "roundover_not_flown")!.toLowerCase())
      .toMatch(/floor|groove|smaller ball/);

    const short = await classify("floorPartialShort", FLY);
    expect(roundLayers(short.man).length).toBe(0);
    const sf = flagWith(short.man, "roundover_not_flown") ??
      flagWith(short.man, "roundover_ambiguous");
    expect(sf!.toLowerCase()).toMatch(/short|feather/);
    expect(short.man.post_process.length).toBeGreaterThan(0);

    const narrow = await classify("floorPartialNarrowRun", FLY);
    expect(roundLayers(narrow.man).length).toBe(0);
    expect(flagWith(narrow.man, "roundover_not_flown")!.toLowerCase())
      .toMatch(/narrow|clearance|groove|opposite/);
    const narrowBase = await classify("islandBasePartialNarrow", FLY);
    expect(roundLayers(narrowBase.man).length).toBe(0);
    expect(flagWith(narrowBase.man, "roundover_not_flown")!.toLowerCase())
      .toMatch(/narrow|clearance|groove|pocket wall/);
  }, 240_000);

  test("mixed / multiple / ledge termination: ambiguous named, no layer guessed", async () => {
    const mixed = await classify("floorPartialMixed", FLY);
    expect(roundLayers(mixed.man).length).toBe(0);
    expect(flagWith(mixed.man, "roundover_ambiguous")!.toLowerCase())
      .toMatch(/mixed|non-uniform|radii/);
    const multiple = await classify("floorPartialMultiple", FLY);
    expect(roundLayers(multiple.man).length).toBe(0);
    const mf = flagWith(multiple.man, "roundover_ambiguous") ??
      flagWith(multiple.man, "roundover_not_flown");
    expect(mf!.toLowerCase()).toMatch(/multiple|mixed/);
    expect(multiple.man.post_process.length).toBeGreaterThan(0);
    const ledge = await classify("floorPartialLedge", FLY);
    expect(roundLayers(ledge.man).length).toBe(0);
    const lf = flagWith(ledge.man, "roundover_ambiguous") ??
      flagWith(ledge.man, "roundover_not_flown");
    expect(lf).toBeDefined();
    expect(lf!.toLowerCase()).toMatch(/ledge|blend|termination/);
    expect(ledge.man.post_process.length).toBeGreaterThan(0);
  }, 180_000);
});

describe("partial floor/island generator (direct)", () => {
  const tool: Obj = {
    id: "BN3.175", kind: "ball-nose", dia_mm: 3.175,
    feed_mm_s: 10, plunge_mm_s: 5, spindle_rpm: 12000,
  };
  const part: Obj = { name: "P", top_z: 12 };
  const errorNameOf = (fn: () => unknown): string => {
    try { fn(); } catch (e) { return ((e as Obj).code ?? (e as Obj).errorName) as string; }
    throw new Error("expected a named refusal, build succeeded");
  };
  const rectLoop = (layer: string, x0: number, y0: number, x1: number, y1: number): Obj => ({
    layer, closed: true,
    segs: [
      { kind: "line", p1: { x: x0, y: y0 }, p2: { x: x1, y: y0 } },
      { kind: "line", p1: { x: x1, y: y0 }, p2: { x: x1, y: y1 } },
      { kind: "line", p1: { x: x1, y: y1 }, p2: { x: x0, y: y1 } },
      { kind: "line", p1: { x: x0, y: y1 }, p2: { x: x0, y: y0 } },
    ],
  });
  const concavePriced = pocketFloorPassCount(2, 3.175, 0.01)!;
  const floorPartial = {
    kind: "straight", span_length_mm: 24,
    endpoints_mm: [[38, 20], [62, 20]], normal_mm: [0, 1],
    termination: ["step", "step"],
  };
  const floorLayer = (rec: Obj): Obj => ({
    layer: "ROUNDOVER_POCKET_FLOOR_R2.00",
    operation: "roundover",
    start_depth: 4, cut_depth: 2,
    est: { roundover: {
      radius_mm: 2, ball_dia_mm: 3.175, scallop_mm: 0.01,
      passes: concavePriced.passes, stepover_mm: concavePriced.stepoverMm,
      contour_source: "partial straight pocket-floor span measured from the solid",
      tool_source: "config", edge: "pocket_floor",
      depth_mm: 6, clearance_mm: 18, partial: floorPartial, ...rec,
    } },
  });
  const floorLoop = rectLoop("ROUNDOVER_POCKET_FLOOR_R2.00", 30, 20, 70, 40);
  const buildFloor = (l: Obj, ctx?: Obj) =>
    (buildRoundover as unknown as (...args: unknown[]) => Obj[])(
      l, {}, tool, part, 20, [floorLoop], ctx);

  test("floor passes fly exactly the span on the concave locus, tip reaches floor, sharp remainder uncut", () => {
    const out = buildFloor(floorLayer({}));
    const moves = out[0].moves as Obj[];
    const cut = moves.filter((m) => typeof m.z === "number" && m.z < 20);
    expect(cut.length).toBeGreaterThan(0);
    for (const m of cut) {
      expect(m.x).toBeGreaterThanOrEqual(38 - 0.01);
      expect(m.x).toBeLessThanOrEqual(62 + 0.01);
      expect(m.y).toBeGreaterThanOrEqual(20 + 1.5875 - 0.01);
      expect(m.y).toBeLessThanOrEqual(22 + 0.01);
    }
    const zs = cut.map((m) => m.z);
    expect(Math.min(...zs)).toBeCloseTo(6, 3);
    const deep = cut.filter((m) => Math.abs(m.z - 6) < 1e-6);
    expect(deep.some((m) => Math.abs(m.y - 22) < 0.01 && Math.abs(m.x - 38) < 0.01)).toBe(true);
    expect(deep.some((m) => Math.abs(m.y - 22) < 0.01 && Math.abs(m.x - 62) < 0.01)).toBe(true);
  });

  test("hostile floor partial record refuses by name; neighbour by sharp remainder is safe", () => {
    expect(errorNameOf(() => buildFloor(floorLayer({
      partial: { ...floorPartial, span_length_mm: 60, endpoints_mm: [[20, 20], [80, 20]] },
    })))).toMatch(/roundover/);
    expect(errorNameOf(() => buildFloor(floorLayer({ radius_mm: 3 }))))
      .toMatch(/roundover/);
    expect(errorNameOf(() => buildFloor(floorLayer({
      partial: { ...floorPartial, span_length_mm: 6, endpoints_mm: [[47, 20], [53, 20]] },
    })))).toMatch(/roundover/);
    expect(errorNameOf(() => buildFloor(floorLayer({}), {
      keepOuts: [{ name: "N", pts: [{ x: 50, y: 17 }] }],
    }))).toMatch(/roundover_neighbour_collision/);
    expect(errorNameOf(() => buildFloor(floorLayer({}), {
      clamps: [{ id: "C1", x: 50, y: 17, w: 4, d: 4 }],
    }))).toMatch(/roundover_clamp_collision/);
    // Neighbour north of the sharp remainder wall is
    // outside the span groove reach: no refusal.
    const ok = buildFloor(floorLayer({}), {
      keepOuts: [{ name: "N", pts: [{ x: 50, y: 42 }] }],
    });
    expect(ok[0].moves.length).toBeGreaterThan(0);
  });

  test("island-top partial passes offset outward feathered; island-base partial outward concave", () => {
    const priced = roundoverPassCount(2, 3.175, 0.01)!;
    const topLayer: Obj = {
      layer: "ROUNDOVER_ISLAND_TOP_R2.00",
      operation: "roundover",
      start_depth: 2, cut_depth: 2 + 1.5875,
      est: { roundover: {
        radius_mm: 2, ball_dia_mm: 3.175, scallop_mm: 0.01,
        passes: priced.passes, stepover_mm: priced.stepoverMm,
        contour_source: "partial straight island-top span measured from the solid",
        tool_source: "config", edge: "island_top",
        depth_mm: 4, clearance_mm: 10,
        partial: {
          kind: "straight", span_length_mm: 16,
          endpoints_mm: [[42, 27], [58, 27]], normal_mm: [0, -1],
          termination: ["step", "step"],
        },
      } },
    };
    // Top outline carries the span notch (south edge
    // steps in to y27 over the span) — the layer
    // contour the classifier measures.
    const topLoop: Obj = {
      layer: topLayer.layer, closed: true,
      segs: [
        { kind: "line", p1: { x: 35, y: 25 }, p2: { x: 42, y: 25 } },
        { kind: "line", p1: { x: 42, y: 25 }, p2: { x: 42, y: 27 } },
        { kind: "line", p1: { x: 42, y: 27 }, p2: { x: 58, y: 27 } },
        { kind: "line", p1: { x: 58, y: 27 }, p2: { x: 58, y: 25 } },
        { kind: "line", p1: { x: 58, y: 25 }, p2: { x: 65, y: 25 } },
        { kind: "line", p1: { x: 65, y: 25 }, p2: { x: 65, y: 35 } },
        { kind: "line", p1: { x: 65, y: 35 }, p2: { x: 35, y: 35 } },
        { kind: "line", p1: { x: 35, y: 35 }, p2: { x: 35, y: 25 } },
      ],
    };
    const out = (buildRoundover as unknown as (...args: unknown[]) => Obj[])(
      topLayer, {}, tool, part, 20, [topLoop]);
    const cut = (out[0].moves as Obj[])
      .filter((m) => typeof m.z === "number" && m.z < 20);
    for (const m of cut) {
      expect(m.y).toBeLessThanOrEqual(27 + 0.01);
      expect(m.x).toBeGreaterThanOrEqual(42 - 0.01);
      expect(m.x).toBeLessThanOrEqual(58 + 0.01);
    }
    const zs = cut.map((m) => m.z);
    expect(Math.min(...zs)).toBeCloseTo(10 - 2 - 1.5875, 2);
    const deep = cut.filter((m) => Math.abs(m.z - (10 - 2 - 1.5875)) < 0.01);
    expect(deep.length).toBeGreaterThan(0);
    for (const m of deep) {
      expect(m.y).toBeCloseTo(27 - 3.5875, 2);
      expect(m.x).toBeGreaterThanOrEqual(42 + 3.5875 - 0.01);
      expect(m.x).toBeLessThanOrEqual(58 - 3.5875 + 0.01);
    }

    const baseLayer: Obj = {
      layer: "ROUNDOVER_ISLAND_BASE_R2.00",
      operation: "roundover",
      start_depth: 4, cut_depth: 2,
      est: { roundover: {
        radius_mm: 2, ball_dia_mm: 3.175, scallop_mm: 0.01,
        passes: concavePriced.passes, stepover_mm: concavePriced.stepoverMm,
        contour_source: "partial straight island-base span measured from the solid",
        tool_source: "config", edge: "island_base",
        depth_mm: 4, clearance_mm: 10,
        partial: {
          kind: "straight", span_length_mm: 16,
          endpoints_mm: [[42, 25], [58, 25]], normal_mm: [0, -1],
          termination: ["step", "step"],
        },
      } },
    };
    const baseLoop = rectLoop(baseLayer.layer, 35, 25, 65, 35);
    const bout = (buildRoundover as unknown as (...args: unknown[]) => Obj[])(
      baseLayer, {}, tool, part, 20, [baseLoop]);
    const bcut = (bout[0].moves as Obj[])
      .filter((m) => typeof m.z === "number" && m.z < 20);
    for (const m of bcut) {
      expect(m.x).toBeGreaterThanOrEqual(42 - 0.01);
      expect(m.x).toBeLessThanOrEqual(58 + 0.01);
      expect(m.y).toBeLessThanOrEqual(25 - 1.5875 + 0.01);
      expect(m.y).toBeGreaterThanOrEqual(23 - 0.01);
    }
    expect(Math.min(...bcut.map((m) => m.z))).toBeCloseTo(6, 3);
  });
});

describe("partial floor/island e2e (plan -> toolpaths -> gcode -> sim)", () => {
  test(
    "partial floor + partial island-top flown after pocket before profile, sim clean; hostile + flag-off",
    async () => {
      const step = steps.get("floorPlusIslandTopPartial")!;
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
      expect(ros.every((l: Obj) => l.est.roundover.partial)).toBe(true);
      // Span artifacts consumed; the chamfered plan
      // corners keep their own named chamfer post.
      expect(on.job.post_process.every(
        (e: Obj) => e.feature === "chamfer")).toBe(true);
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
        `partial floor/island e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

      // Hostile over-extended span record: sim fails by
      // name, never flies the guessed span.
      const hostileOut = join(root, "e2e-hostile");
      cpSync(on.out, hostileOut, { recursive: true });
      const hostileJob = JSON.parse(
        readFileSync(join(hostileOut, "job.json"), "utf-8")) as Obj;
      const floorLayer = hostileJob.layers.find(
        (l: Obj) => l.est?.roundover?.edge === "pocket_floor") as Obj;
      floorLayer.est.roundover.partial.endpoints_mm = [[20, 15], [80, 15]];
      floorLayer.est.roundover.partial.span_length_mm = 60;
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
