// v428facewireanchor — partial pocket-floor /
// island-top / island-base roundover span anchored
// on the face wire when the pocket/island plan
// corners are rounded (filletted vertical corners).
//
// Verify-first census on base v4 331e893b (probe,
// TMPDIR=tmp-scratch, node_modules copied from
// camwise-v4, never bun install; raw-kernel
// fixtures, plate 100x60x12, roundover.fly ball
// 3.175; rounded-rect prism = fused boxes + corner
// cylinders, so the floor/top face arrives as
// coplanar census fragments split by boolean seams
// at the plan corners):
// - floorRoundedStep (pocket 25..75x15..45 corner
//   R5 floor Z6, south floor fillet R2 step span
//   x38..62): span measured 24 mm on the south
//   fragment (wall read 40x5 mm, clearance run
//   2.86 mm) -> roundover_not_flown narrow, bull-
//   nose post + THROUGH MERGED flag stand. The true
//   clearance run is 30 mm; the fragment outline
//   (south strip x30..70 y15..20) is the anchor.
// - floorRoundedSouth (south fillet x30..70, flat
//   ends at the corner tangents): roundover_
//   ambiguous "span terminates in an arc of R5 mm
//   (blend termination)" — the wall segment on the
//   fragment outline wins the tangent search and
//   its neighbours are the plan-corner arcs.
// - islandTopRoundedStep/South (island 40..60x25..35
//   corner R3 top Z10 in a sharp pocket, south top
//   fillet R2 step x45..55 / full x43..57):
//   roundover_ambiguous blend arc R3, post stands
//   (anchor fragment carries the south wall line).
// - islandBaseRoundedStep/South (rounded island,
//   south base fillet step/full): already fly
//   exactly span (inner-wire anchor is whole),
//   post consumed — control.
// - islandBaseRoundedPocket (rounded island in
//   rounded pocket): flies, but clearance read
//   5 mm (fragment seam) against the true 10 mm
//   island-to-pocket-wall run.
// - floorIslandRounded (rounded pocket floor step
//   + rounded island-top step): floor not_flown
//   narrow + island-top ambiguous blend, both
//   posts stand.
// - Hostile on rounded pocket: short span x47..53
//   names narrow (fragment clearance), not short;
//   mixed south R2 + north R3 and multiple south+
//   north R2 each name two separate narrow
//   not-flown spans (one per fragment anchor), not
//   mixed/multiple ambiguous; ledge diagonal
//   termination already names ledge ambiguous;
//   narrow pocket (3 mm run) names narrow with
//   clearance 1.18 mm against the true 3 mm;
//   no-tool names ball remedy; radius-bit-only
//   names no radius-bit refusal.
//
// Slice shape (M2): same opt-in roundover config,
// default off byte-identical. The partial span
// anchor is the actual face wire: coplanar census
// fragments of the floor/top face (split by plan-
// corner seams) are merged by cancelling shared
// seam segments into the face boundary loop(s),
// and the span is measured on that loop with the
// existing partialfloorisland machinery (single
// span record shared classifier/generator/
// geometry/sim). Ring census is component-level:
// mixed radii / multiple spans on one face-wire
// ring name ambiguous, never flown per fragment.
// Clearance rays price against the face-wire loop
// (and its inner loops), sibling fragments of a
// flown face are suppressed so one pocket/clearing
// outline stands, merged-opening artifacts of the
// component are consumed. Ball-nose only, radius-
// bit partial refused by name, recorded tool only.
// Short/mixed/multiple/ledge/narrow/no-tool spans
// named with binding reason + remedy, post stands,
// never guessed. Full rings and straight-corner
// partials unchanged, never double-flown.
//
// E2E LEG: rounded pocket floor step span +
// rounded island-top step span -> plan (pocket <
// roundovers < profile) -> toolpaths -> gcode
// verified -> sim ok gouge 0 failed_probes 0
// oopsie 0, posts consumed, sharp remainder
// uncut; hostile over-extended record fails by
// name; flag-off none.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/partial_face_wire_anchor.test.ts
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
import { pocketFloorPassCount } from "../model/job.ts";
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
  root = mkdtempSync(join(SCRATCH, "facewireanchor-"));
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
  const plate = () => box(0, 0, 0, 100, 60, 12);
  // Rounded-rect prism (filletted vertical plan
  // corners): fused boxes + corner cylinders.
  const rr = (
    x0: number, y0: number, x1: number, y1: number,
    r: number, z0: number, z1: number,
  ) => fuseAll([
    box(x0 + r, y0, z0, x1 - r, y1, z1),
    box(x0, y0 + r, z0, x1, y1 - r, z1),
    cylZ(r, z1 - z0, x0 + r, y0 + r, z0),
    cylZ(r, z1 - z0, x1 - r, y0 + r, z0),
    cylZ(r, z1 - z0, x0 + r, y1 - r, z0),
    cylZ(r, z1 - z0, x1 - r, y1 - r, z0),
  ]);
  const roundedPocket = () => cut(plate(), rr(25, 15, 75, 45, 5, 6, 13));
  const sharpPocket = () => cut(plate(), box(25, 15, 6, 75, 45, 13));
  const floorWedge = (a: number, b: number) =>
    cut(box(a, 15, 6, b, 17, 8), cylX(2, b - a, a, 17, 8));
  const variants: Record<string, () => ShapeHandle> = {
    floorRoundedStep: () =>
      solid(raw.fuse(roundedPocket(), floorWedge(38, 62))),
    floorRoundedSouth: () =>
      solid(raw.fuse(roundedPocket(), floorWedge(30, 70))),
    floorRoundedShort: () =>
      solid(raw.fuse(roundedPocket(), floorWedge(47, 53))),
    floorRoundedMixed: () => {
      let p = solid(raw.fuse(roundedPocket(), floorWedge(38, 62)));
      p = solid(raw.fuse(p,
        cut(box(38, 42, 6, 62, 45, 9), cylX(3, 24, 38, 42, 9))));
      return p;
    },
    floorRoundedMultiple: () => {
      let p = solid(raw.fuse(roundedPocket(), floorWedge(38, 62)));
      p = solid(raw.fuse(p,
        cut(box(38, 43, 6, 62, 45, 8), cylX(2, 24, 38, 43, 8))));
      return p;
    },
    floorRoundedLedge: () => {
      let p = solid(raw.fuse(roundedPocket(), floorWedge(38, 62)));
      const diag = raw.translate(
        raw.rotate(box(-6, -6, 5, 6, 6, 9),
          { point: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: 1 } },
          Math.PI / 4),
        62 + 4.3, 16, 0);
      return cut(p, diag);
    },
    floorRoundedNarrow: () => {
      let p = cut(plate(), rr(30, 20, 70, 23, 1.4, 6, 13));
      p = solid(raw.fuse(p,
        cut(box(38, 20, 6, 62, 22, 8), cylX(2, 24, 38, 22, 8))));
      return p;
    },
    islandTopRoundedStep: () => {
      let isl = rr(40, 25, 60, 35, 3, 6, 10);
      isl = cut(isl, cut(box(45, 25, 8, 55, 27, 11), cylX(2, 10, 45, 27, 8)));
      return solid(raw.fuse(sharpPocket(), isl));
    },
    islandTopRoundedSouth: () => {
      let isl = rr(40, 25, 60, 35, 3, 6, 10);
      isl = cut(isl, cut(box(43, 25, 8, 57, 27, 11), cylX(2, 14, 43, 27, 8)));
      return solid(raw.fuse(sharpPocket(), isl));
    },
    islandBaseRoundedStep: () => {
      let isl = rr(40, 25, 60, 35, 3, 6, 10);
      isl = solid(raw.fuse(isl,
        cut(box(45, 23, 6, 55, 25, 8), cylX(2, 10, 45, 23, 8))));
      return solid(raw.fuse(sharpPocket(), isl));
    },
    islandBaseRoundedSouth: () => {
      let isl = rr(40, 25, 60, 35, 3, 6, 10);
      isl = solid(raw.fuse(isl,
        cut(box(43, 23, 6, 57, 25, 8), cylX(2, 14, 43, 23, 8))));
      return solid(raw.fuse(sharpPocket(), isl));
    },
    islandBaseRoundedPocket: () => {
      let isl = rr(40, 25, 60, 35, 3, 6, 10);
      isl = solid(raw.fuse(isl,
        cut(box(45, 23, 6, 55, 25, 8), cylX(2, 10, 45, 23, 8))));
      return solid(raw.fuse(roundedPocket(), isl));
    },
    floorIslandRounded: () => {
      let p = solid(raw.fuse(roundedPocket(), floorWedge(38, 62)));
      let isl = rr(40, 25, 60, 35, 3, 6, 10);
      isl = cut(isl, cut(box(45, 25, 8, 55, 27, 11), cylX(2, 10, 45, 27, 8)));
      return solid(raw.fuse(p, isl));
    },
    // Controls: straight-corner partial + full ring.
    floorSharpStep: () => {
      const p = cut(plate(), box(30, 20, 6, 70, 40, 13));
      const w = cut(box(38, 20, 6, 62, 22, 8), cylX(2, 24, 38, 22, 8));
      return solid(raw.fuse(p, w));
    },
    floorFullArc: () => {
      const p = cut(plate(), cylZ(15, 7, 50, 30, 6));
      let ring = cut(cylZ(15, 2, 50, 30, 6),
        raw.translate(raw.makeTorus(13, 2), 50, 30, 8));
      ring = cut(ring, cylZ(13, 4, 50, 30, 5));
      return solid(raw.fuse(p, ring));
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
const roundLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "roundover") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));

describe("partial face-wire anchor detection (v428facewireanchor)", () => {
  test("default off: rounded-corner census stands, no roundover naming", async () => {
    for (const name of ["floorRoundedStep", "islandTopRoundedStep", "islandBaseRoundedStep"]) {
      const { man } = await classify(name);
      expect(roundLayers(man).length).toBe(0);
      expect(man.flags.some((f) => f.includes("roundover_"))).toBe(false);
      expect(man.post_process.length).toBeGreaterThan(0);
    }
  }, 120_000);

  test("rounded pocket-floor step span flies exactly span on the face wire, post+merged consumed", async () => {
    const { man, dxfs } = await classify("floorRoundedStep", FLY);
    const ros = roundLayers(man);
    expect(ros.length).toBe(1);
    expect(ros[0]!.layer).toContain("ROUNDOVER_POCKET_FLOOR");
    expect(ros[0]!.est.roundover.edge).toBe("pocket_floor");
    const partial = ros[0]!.est.roundover.partial;
    expect(partial.kind).toBe("straight");
    expect(partial.endpoints_mm).toEqual([[38, 15], [62, 15]]);
    expect(partial.normal_mm).toEqual([0, 1]);
    expect(partial.termination).toEqual(["step", "step"]);
    expect(partial.span_length_mm).toBeCloseTo(24, 2);
    expect(ros[0]!.est.roundover.clearance_mm).toBeCloseTo(30, 1);
    expect(dxfs.has(ros[0]!.layer)).toBe(true);
    const pocket = man.layers.find((l) => l.layer === "POCKET_D6.00") as Obj;
    expect(pocket).toBeDefined();
    expect(pocket.est.bbox_mm).toEqual([25, 15, 75, 45]);
    expect(pocket.est.floor_fillet_radius_mm).toBeUndefined();
    expect(flagWith(man, "roundover_detected")!.toLowerCase()).toContain("partial");
    expect(man.post_process.length).toBe(0);
    expect(man.flags.some((f) => f.includes("THROUGH FEATURE MERGED"))).toBe(false);
    expect(man.flags.some((f) => f.includes("POCKET SUPPRESSED"))).toBe(false);
  }, 60_000);

  test("rounded pocket-floor south span flies to the corner tangents, sharp remainder uncut", async () => {
    const { man } = await classify("floorRoundedSouth", FLY);
    const ros = roundLayers(man);
    expect(ros.length).toBe(1);
    const partial = ros[0]!.est.roundover.partial;
    expect(partial.endpoints_mm).toEqual([[30, 15], [70, 15]]);
    expect(partial.normal_mm).toEqual([0, 1]);
    expect(partial.termination).toEqual(["step", "step"]);
    expect(partial.span_length_mm).toBeCloseTo(40, 2);
    expect(man.post_process.length).toBe(0);
  }, 60_000);

  test("rounded island-top step + south spans fly feathered, clearing pocket stands, post consumed", async () => {
    const step = await classify("islandTopRoundedStep", FLY);
    const ros = roundLayers(step.man);
    expect(ros.length).toBe(1);
    expect(ros[0]!.layer).toContain("ROUNDOVER_ISLAND_TOP");
    expect(ros[0]!.est.roundover.partial.endpoints_mm).toEqual([[45, 27], [55, 27]]);
    expect(ros[0]!.est.roundover.partial.normal_mm).toEqual([0, -1]);
    expect(ros[0]!.est.roundover.partial.termination).toEqual(["step", "step"]);
    expect(step.man.layers.some((l) => l.layer === "POCKET_D2.00")).toBe(true);
    const pocket = step.man.layers.find((l) => l.layer === "POCKET_D6.00") as Obj;
    expect(pocket.est.islands?.length).toBe(1);
    expect(step.man.post_process.length).toBe(0);

    const south = await classify("islandTopRoundedSouth", FLY);
    const sros = roundLayers(south.man);
    expect(sros.length).toBe(1);
    expect(sros[0]!.est.roundover.partial.endpoints_mm).toEqual([[43, 27], [57, 27]]);
    expect(sros[0]!.est.roundover.partial.span_length_mm).toBeCloseTo(14, 2);
    expect(south.man.post_process.length).toBe(0);
  }, 120_000);

  test("rounded island-base spans fly (control); base in rounded pocket prices true clearance", async () => {
    const step = await classify("islandBaseRoundedStep", FLY);
    const ros = roundLayers(step.man);
    expect(ros.length).toBe(1);
    expect(ros[0]!.est.roundover.partial.endpoints_mm).toEqual([[45, 25], [55, 25]]);
    expect(step.man.post_process.length).toBe(0);

    const south = await classify("islandBaseRoundedSouth", FLY);
    const sros = roundLayers(south.man);
    expect(sros.length).toBe(1);
    expect(sros[0]!.est.roundover.partial.endpoints_mm).toEqual([[43, 25], [57, 25]]);
    expect(south.man.post_process.length).toBe(0);

    const inRounded = await classify("islandBaseRoundedPocket", FLY);
    const rros = roundLayers(inRounded.man);
    expect(rros.length).toBe(1);
    expect(rros[0]!.est.roundover.partial.endpoints_mm).toEqual([[45, 25], [55, 25]]);
    expect(rros[0]!.est.roundover.clearance_mm).toBeCloseTo(10, 1);
    expect(inRounded.man.post_process.length).toBe(0);
  }, 180_000);

  test("hostile rounded spans named, none guessed: short / mixed / multiple / ledge / narrow", async () => {
    const short = await classify("floorRoundedShort", FLY);
    expect(roundLayers(short.man).length).toBe(0);
    const sf = flagWith(short.man, "roundover_not_flown") ??
      flagWith(short.man, "roundover_ambiguous");
    expect(sf!.toLowerCase()).toMatch(/short|feather/);
    expect(short.man.post_process.length).toBeGreaterThan(0);

    const mixed = await classify("floorRoundedMixed", FLY);
    expect(roundLayers(mixed.man).length).toBe(0);
    expect(flagWith(mixed.man, "roundover_ambiguous")!.toLowerCase())
      .toMatch(/mixed|non-uniform|radii/);
    expect(mixed.man.post_process.length).toBeGreaterThan(0);

    const multiple = await classify("floorRoundedMultiple", FLY);
    expect(roundLayers(multiple.man).length).toBe(0);
    const mf = flagWith(multiple.man, "roundover_ambiguous") ??
      flagWith(multiple.man, "roundover_not_flown");
    expect(mf!.toLowerCase()).toMatch(/multiple/);
    expect(multiple.man.post_process.length).toBeGreaterThan(0);

    const ledge = await classify("floorRoundedLedge", FLY);
    expect(roundLayers(ledge.man).length).toBe(0);
    const lf = flagWith(ledge.man, "roundover_ambiguous") ??
      flagWith(ledge.man, "roundover_not_flown");
    expect(lf!.toLowerCase()).toMatch(/ledge|blend|termination/);
    expect(ledge.man.post_process.length).toBeGreaterThan(0);

    const narrow = await classify("floorRoundedNarrow", FLY);
    expect(roundLayers(narrow.man).length).toBe(0);
    const nf = flagWith(narrow.man, "roundover_not_flown")!;
    expect(nf.toLowerCase()).toMatch(/narrow|clearance/);
    expect(nf).toContain("clearance run 3.00 mm");
    expect(narrow.man.post_process.length).toBeGreaterThan(0);
  }, 300_000);

  test("no tool / radius-bit only: rounded span measured, NOT FLOWN named with remedy, post stands", async () => {
    const noTool = await classify("floorRoundedStep", { roundover: { fly: true } });
    expect(roundLayers(noTool.man).length).toBe(0);
    const flag = flagWith(noTool.man, "roundover_not_flown")!;
    expect(flag.toLowerCase()).toContain("partial");
    expect(flag.toLowerCase()).toMatch(/ball|tool/);
    expect(noTool.man.post_process.length).toBeGreaterThan(0);

    const bitOnly = await classify("islandTopRoundedStep", {
      roundover: { fly: true, radius_bit_radius_mm: 2, radius_bit_dia_mm: 12.7 },
    });
    expect(roundLayers(bitOnly.man).length).toBe(0);
    const bf = flagWith(bitOnly.man, "roundover_not_flown") ??
      flagWith(bitOnly.man, "roundover_ambiguous");
    expect(bf!.toLowerCase()).toMatch(/radius-bit/);
    expect(bitOnly.man.post_process.length).toBeGreaterThan(0);
  }, 120_000);

  test("controls unchanged: straight-corner partial flies, full ring flies with no partial record", async () => {
    const sharp = await classify("floorSharpStep", FLY);
    const sros = roundLayers(sharp.man);
    expect(sros.length).toBe(1);
    expect(sros[0]!.est.roundover.partial.endpoints_mm).toEqual([[38, 20], [62, 20]]);

    const full = await classify("floorFullArc", FLY);
    const fros = roundLayers(full.man);
    expect(fros.length).toBe(1);
    expect(fros[0]!.est.roundover.partial).toBeUndefined();
    expect(full.man.post_process.length).toBe(0);
  }, 120_000);
});

describe("partial face-wire anchor generator (direct)", () => {
  const tool: Obj = {
    id: "BN3.175", kind: "ball-nose", dia_mm: 3.175,
    feed_mm_s: 10, plunge_mm_s: 5, spindle_rpm: 12000,
  };
  const part: Obj = { name: "P", top_z: 12 };
  const errorNameOf = (fn: () => unknown): string => {
    try { fn(); } catch (e) { return ((e as Obj).code ?? (e as Obj).errorName) as string; }
    throw new Error("expected a named refusal, build succeeded");
  };
  // Rounded-rect wall contour 25..75x15..45 corner R5.
  const roundedLoop = (layer: string): Obj => ({
    layer, closed: true,
    segs: [
      { kind: "line", p1: { x: 30, y: 15 }, p2: { x: 70, y: 15 } },
      { kind: "arc", c: { x: 70, y: 20 }, r: 5, a0: -90, a1: 0 },
      { kind: "line", p1: { x: 75, y: 20 }, p2: { x: 75, y: 40 } },
      { kind: "arc", c: { x: 70, y: 40 }, r: 5, a0: 0, a1: 90 },
      { kind: "line", p1: { x: 70, y: 45 }, p2: { x: 30, y: 45 } },
      { kind: "arc", c: { x: 30, y: 40 }, r: 5, a0: 90, a1: 180 },
      { kind: "line", p1: { x: 25, y: 40 }, p2: { x: 25, y: 20 } },
      { kind: "arc", c: { x: 30, y: 20 }, r: 5, a0: 180, a1: 270 },
    ],
  });
  const priced = pocketFloorPassCount(2, 3.175, 0.01)!;
  const floorPartial = {
    kind: "straight", span_length_mm: 24,
    endpoints_mm: [[38, 15], [62, 15]], normal_mm: [0, 1],
    termination: ["step", "step"],
  };
  const floorLayer = (rec: Obj): Obj => ({
    layer: "ROUNDOVER_POCKET_FLOOR_R2.00",
    operation: "roundover",
    start_depth: 4, cut_depth: 2,
    est: { roundover: {
      radius_mm: 2, ball_dia_mm: 3.175, scallop_mm: 0.01,
      passes: priced.passes, stepover_mm: priced.stepoverMm,
      contour_source: "partial straight pocket-floor span measured from the solid",
      tool_source: "config", edge: "pocket_floor",
      depth_mm: 6, clearance_mm: 30, partial: floorPartial, ...rec,
    } },
  });
  const buildFloor = (l: Obj) =>
    (buildRoundover as unknown as (...args: unknown[]) => Obj[])(
      l, {}, tool, part, 20, [roundedLoop(l.layer)]);

  test("floor passes fly exactly the span against the rounded contour, sharp remainder uncut", () => {
    const out = buildFloor(floorLayer({}));
    const cut = (out[0].moves as Obj[])
      .filter((m) => typeof m.z === "number" && m.z < 20);
    expect(cut.length).toBeGreaterThan(0);
    for (const m of cut) {
      expect(m.x).toBeGreaterThanOrEqual(38 - 0.01);
      expect(m.x).toBeLessThanOrEqual(62 + 0.01);
      expect(m.y).toBeGreaterThanOrEqual(15 + 1.5875 - 0.01);
      expect(m.y).toBeLessThanOrEqual(17 + 0.01);
    }
    expect(Math.min(...cut.map((m) => m.z))).toBeCloseTo(6, 3);
  });

  test("hostile over-extended into the plan-corner arc / wrong-R record refuses by name", () => {
    expect(errorNameOf(() => buildFloor(floorLayer({
      partial: { ...floorPartial, span_length_mm: 44, endpoints_mm: [[28, 15], [72, 15]] },
    })))).toMatch(/roundover/);
    expect(errorNameOf(() => buildFloor(floorLayer({ radius_mm: 3 }))))
      .toMatch(/roundover/);
  });
});

describe("partial face-wire anchor e2e (plan -> toolpaths -> gcode -> sim)", () => {
  test(
    "rounded floor + rounded island-top flown after pocket before profile, sim clean; hostile + flag-off",
    async () => {
      const step = steps.get("floorIslandRounded")!;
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
        `partial face-wire e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
