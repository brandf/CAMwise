// v428pocketholeroundover — pocket-top / hole-edge
// modeled fillet ring measure + opt-in fly.
//
// Verify-first census on base v4 b8ee6d43 (probe,
// TMPDIR=tmp-scratch, node_modules copied from
// bottomedgesideb sibling, never bun install;
// raw-kernel constructive fixtures, plate 100x60x12):
// - pocketRectR2 (walls 30..70x20..40, floor Z6, top
//   fillet R2, opening 28..72x18..42; sequential
//   side/corner wedges — a fused keep solid loses
//   tangent cylinder components, only one fillet face
//   survives that form): POCKET_D2.00 rebate strip +
//   POCKET_D6.00 wall bbox [30,20,70,40] + PROFILE;
//   spurious POCKET SUPPRESSED fillet-wall floor Z10,
//   vcarve_ambiguous tapered-wall x3 (sphere corners),
//   THROUGH FEATURE MERGED WITH POCKET (83%) flags;
//   fly: roundover_not_flown pocket-top generic +
//   hand_router (x6 faces) / tapered cnc_3d (x3)
//   posts stand. No layer flown.
// - pocketCircR2 (wall R15, floor Z6, torus major17
//   minor2, opening R17): POCKET_D6.00 bbox
//   [35,15,65,45] + PROFILE, not_flown pocket-top,
//   hand_router post.
// - holeR15 (D10 thru, torus major6.5 minor1.5,
//   opening D13): PROFILE only — NO drill layer, HOLE
//   NOT FROM TOP blind_bottom Z0..10.50 (the widened
//   opening hides the thru hole), not_flown hole-edge,
//   hand post. The hole is not drilled at all today.
// - pocketPlusOuter (outer R3 + pocket R2): outer
//   ROUNDOVER_R3.00 flown, pocket not_flown + post,
//   same suppressed/merged spurious flags.
// - holeCountersink (D10, 90deg cone top D16):
//   DRILL_D10_THRU + COUNTERSUNK THRU flag, roundover
//   fly adds nothing (cone is countersink-owned,
//   never double-flown — control).
// - pocketPartialSouth (south edge R2 only):
//   POCKET_D2.00 rebate strip layer [28,18,72,20]
//   actually emitted + POCKET_D6.00, THROUGH MERGED
//   68%, not_flown pocket-top, post stands.
// - pocketNarrow (wall width 5, R2): POCKET_D6.00,
//   not_flown generic (no narrow/groove naming).
// - pocketShallow (depth 4, R2): POCKET_D4.00,
//   not_flown generic (no groove-floor naming).
// - pocketRgtDepth (depth 1.5 < R2): no pocket layer,
//   suppressed fillet-wall flag, post pocket floor.
// - holeSmall (D5, R1.5): FACING + PROFILE, blind_
//   bottom census, not_flown generic (no narrow-hole
//   naming; ball dia 6.35 > hole dia 5).
// - holeBottom (D10, bottom torus R1.5): DRILL_D10_
//   D10.50 blind (hole not thru), hand post, NO
//   roundover naming at all.
// - pocketBottom (bottom pocket ceiling Z6, bottom
//   fillet R2): PROFILE only, POCKET NOT FROM TOP
//   census entries for the band patches + the real
//   40x20 floor Z6 pocket, decision_needed post, no
//   roundover naming.
// - twoHoles (D10 R1.5 + D12 R2.5): one aggregated
//   not_flown R1.50/2.50 (2 faces), both blind_bottom,
//   no drills — per-edge measurement owed.
//
// Slice shape (M2): same opt-in roundover config,
// default off byte-identical. The classifier measures
// a uniform fillet ring on a top-face inner wire
// (opening contour; wall = contour shrunk by R,
// validated against the pocket outline / hole dia;
// face-area coverage rings the contour; depth and
// interior clearance measured), corrects the pocket
// outline / hole kind to the wall whether flown or
// not (thru hole under the ring drills, rebate /
// merged / blind_bottom artifacts consumed where the
// ring owns them), and emits ROUNDOVER_POCKET_R /
// ROUNDOVER_HOLE_R (operation roundover, edge
// pocket_top/hole) only with a recorded ball-nose
// whose groove clears the pocket floor (depth >=
// R+rb) and opposite wall (interior width / hole dia
// > ball dia). Passes are the existing arc-centre-
// locus family offset INWARD from the opening, rank
// after pocket/drill, before profile. No tool /
// groove collision: roundover_not_flown with the
// binding reason + remedy, post stands. Partial /
// mixed radii / BSpline / radius past the floor (no
// wall band): roundover_ambiguous, no layer guessed,
// rebate strip suppressed where the ring owns it.
// Bottom pocket-top/hole-edge: roundover_not_flown
// side-B naming, hole corrected thru, band census
// consumed. Countersink cone never a candidate.
// Generator refuses hostile internal records (missing
// depth/clearance, groove to floor/opposite wall,
// tab band, neighbour/clamp in groove reach) by
// name; sim design arc + ball envelope inside the
// opening from the measured record, never moves.
//
// E2E LEG: pocket + hole roundover part -> plan
// (roundover after pocket/drill, before profile) ->
// toolpaths -> gcode verified -> sim ok gouge 0
// failed_probes 0 oopsie 0, post consumed; hostile
// narrow/no-tool/partial named not flown (classify
// legs); flag-off no roundover layer/op.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/pocket_hole_roundover.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep, type PartManifest } from "./classify.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import { resolveConfig } from "../model/config-validate.ts";
import { validateToolCrib } from "../model/tool_crib.ts";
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
  root = mkdtempSync(join(SCRATCH, "pockethole-"));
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
  const sphere = (r: number, x: number, y: number, z: number) =>
    raw.translate(raw.makeSphere(r), x, y, z);
  const cylZ = (r: number, h: number, x: number, y: number, z: number) =>
    raw.translate(raw.makeCylinder(r, h), x, y, z);
  // Rect pocket walls x0..x1,y0..y1 floor fz, top-edge
  // fillet R (opening expanded R, arc centre locus on
  // the opening at z=T-R). Sequential side/corner
  // wedges: a fused keep solid loses tangent cylinder
  // components (only one fillet face survives).
  const pocketTop = (base: ShapeHandle, x0: number, y0: number, x1: number, y1: number, fz: number, R: number) => {
    const T = 12, zc = T - R;
    let p = cut(base, box(x0, y0, fz, x1, y1, T + 1));
    const sideWedges: [ShapeHandle, ShapeHandle][] = [
      [box(x0 - R, y0 - R, zc, x1 + R, y0, T + 1), cylX(R, x1 - x0 + 2 * R, x0 - R, y0 - R, zc)],
      [box(x0 - R, y1, zc, x1 + R, y1 + R, T + 1), cylX(R, x1 - x0 + 2 * R, x0 - R, y1 + R, zc)],
      [box(x0 - R, y0 - R, zc, x0, y1 + R, T + 1), cylY(R, y1 - y0 + 2 * R, x0 - R, y0 - R, zc)],
      [box(x1, y0 - R, zc, x1 + R, y1 + R, T + 1), cylY(R, y1 - y0 + 2 * R, x1 + R, y0 - R, zc)],
    ];
    for (const [b, c] of sideWedges) p = cut(p, cut(b, c));
    for (const [cx, cy] of [[x0 - R, y0 - R], [x1 + R, y0 - R], [x0 - R, y1 + R], [x1 + R, y1 + R]] as const) {
      const cb = box(Math.min(cx, cx < x0 ? x0 : x1), Math.min(cy, cy < y0 ? y0 : y1), zc,
        Math.max(cx, cx < x0 ? x0 : x1), Math.max(cy, cy < y0 ? y0 : y1), T + 1);
      p = cut(p, cut(cb, sphere(R, cx, cy, zc)));
    }
    return p;
  };
  const plate = () => box(0, 0, 0, 100, 60, 12);
  const holeTop = (base: ShapeHandle, cx: number, cy: number, holeR: number, R: number) => {
    let p = cut(base, cylZ(holeR, 14, cx, cy, -1));
    const tor = raw.translate(raw.makeTorus(holeR + R, R), cx, cy, 12 - R);
    return cut(p, cut(cylZ(holeR + R, R + 1, cx, cy, 12 - R), tor));
  };
  const topRound = (W: number, D: number, T: number, R: number) => {
    const keep = fuseAll([
      box(R, R, T - R, W - R, D - R, T + 1),
      cylX(R, W - 2 * R, R, R, T - R), cylX(R, W - 2 * R, R, D - R, T - R),
      cylY(R, D - 2 * R, R, R, T - R), cylY(R, D - 2 * R, W - R, R, T - R),
      sphere(R, R, R, T - R), sphere(R, W - R, R, T - R),
      sphere(R, R, D - R, T - R), sphere(R, W - R, D - R, T - R),
    ]);
    return cut(box(0, 0, 0, W, D, T), cut(box(-1, -1, T - R, W + 1, D + 1, T + 1), keep));
  };
  const variants: Record<string, () => ShapeHandle> = {
    pocketRectR2: () => pocketTop(plate(), 30, 20, 70, 40, 6, 2),
    pocketCircR2: () => {
      const p = cut(plate(), cylZ(15, 7, 50, 30, 6));
      const tor = raw.translate(raw.makeTorus(17, 2), 50, 30, 10);
      return cut(p, cut(cylZ(17, 3, 50, 30, 10), tor));
    },
    holeR15: () => holeTop(plate(), 50, 30, 5, 1.5),
    // Circular pocket (no sharp-corner rest residual
    // confounding the sim verdict) + hole, both flown.
    pocketPlusHole: () => {
      const p = cut(plate(), cylZ(15, 7, 35, 30, 6));
      const tor = raw.translate(raw.makeTorus(17, 2), 35, 30, 10);
      return holeTop(cut(p, cut(cylZ(17, 3, 35, 30, 10), tor)), 80, 30, 5, 1.5);
    },
    pocketPlusOuter: () => pocketTop(topRound(100, 60, 12, 3), 30, 20, 70, 40, 6, 2),
    holeCountersink: () => {
      const p = cut(plate(), cylZ(5, 14, 50, 30, -1));
      return cut(p, raw.translate(raw.makeCone(5, 8, 3), 50, 30, 9));
    },
    pocketPartialSouth: () => {
      let p = cut(plate(), box(30, 20, 6, 70, 40, 13));
      p = cut(p, cut(box(28, 18, 10, 72, 20, 13), cylX(2, 44, 28, 18, 10)));
      p = cut(p, cut(box(28, 18, 10, 30, 20, 13), sphere(2, 28, 18, 10)));
      p = cut(p, cut(box(70, 18, 10, 72, 20, 13), sphere(2, 72, 18, 10)));
      return p;
    },
    pocketNarrow: () => pocketTop(plate(), 47.5, 20, 52.5, 40, 6, 2),
    pocketShallow: () => pocketTop(plate(), 30, 20, 70, 40, 8, 2),
    pocketRgtDepth: () => pocketTop(plate(), 30, 20, 70, 40, 10.5, 2),
    holeSmall: () => holeTop(plate(), 50, 30, 2.5, 1.5),
    holeBottom: () => {
      const p = cut(plate(), cylZ(5, 14, 50, 30, -1));
      const tor = raw.translate(raw.makeTorus(6.5, 1.5), 50, 30, 1.5);
      return cut(p, cut(cylZ(6.5, 2.5, 50, 30, -1), tor));
    },
    pocketBottom: () => {
      let p = cut(plate(), box(30, 20, -1, 70, 40, 6));
      const sideWedges: [ShapeHandle, ShapeHandle][] = [
        [box(28, 18, -1, 72, 20, 2), cylX(2, 44, 28, 18, 2)],
        [box(28, 40, -1, 72, 42, 2), cylX(2, 44, 28, 42, 2)],
        [box(28, 18, -1, 30, 42, 2), cylY(2, 24, 28, 18, 2)],
        [box(70, 18, -1, 72, 42, 2), cylY(2, 24, 72, 18, 2)],
      ];
      for (const [b, c] of sideWedges) p = cut(p, cut(b, c));
      for (const [cx, cy] of [[28, 18], [72, 18], [28, 42], [72, 42]] as const) {
        const cb = box(Math.min(cx, cx < 30 ? 30 : 70), Math.min(cy, cy < 20 ? 20 : 40), -1,
          Math.max(cx, cx < 30 ? 30 : 70), Math.max(cy, cy < 20 ? 20 : 40), 2);
        p = cut(p, cut(cb, sphere(2, cx, cy, 2)));
      }
      return p;
    },
    twoHoles: () => holeTop(holeTop(plate(), 30, 30, 5, 1.5), 70, 30, 6, 2.5),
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

const FLY = { roundover: { fly: true, ball_dia_mm: 6.35 } };
const layerNames = (man: PartManifest) => man.layers.map((l) => l.layer);
const roundLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "roundover") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));

describe("pocket/hole roundover detection (v428pocketholeroundover)", () => {
  test("default off: base classification stands (post + artifacts, no roundover naming)", async () => {
    const { man } = await classify("pocketRectR2");
    expect(layerNames(man)).toContain("POCKET_D6.00");
    expect(roundLayers(man).length).toBe(0);
    expect(man.flags.some((f) => f.includes("roundover_"))).toBe(false);
    expect(man.post_process.some((p) => p.method === "hand_router")).toBe(true);
    const hole = await classify("holeR15");
    expect(roundLayers(hole.man).length).toBe(0);
    expect(hole.man.flags.some((f) => f.includes("roundover_"))).toBe(false);
  }, 60_000);

  test("rect pocket-top R2 flies: ROUNDOVER_POCKET layer on opening, wall pocket, post+artifacts consumed", async () => {
    const { man, dxfs } = await classify("pocketRectR2", FLY);
    const ros = roundLayers(man);
    expect(ros.length).toBe(1);
    expect(ros[0]!.layer).toContain("ROUNDOVER_POCKET");
    expect(ros[0]!.est.bbox_mm).toEqual([28, 18, 72, 42]);
    expect(ros[0]!.est.roundover.edge).toBe("pocket_top");
    expect(ros[0]!.est.roundover.radius_mm).toBeCloseTo(2, 3);
    expect(ros[0]!.est.roundover.ball_dia_mm).toBeCloseTo(6.35, 3);
    expect(ros[0]!.est.roundover.depth_mm).toBeCloseTo(6, 3);
    expect(dxfs.has(ros[0]!.layer)).toBe(true);
    const pocket = man.layers.find((l) => l.layer === "POCKET_D6.00") as Obj;
    expect(pocket.est.bbox_mm).toEqual([30, 20, 70, 40]);
    const flag = flagWith(man, "roundover_detected");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("pocket");
    expect(flag).toContain("R2.00");
    expect(man.post_process.some((p) => p.method === "hand_router")).toBe(false);
    expect(man.flags.some((f) => f.includes("POCKET SUPPRESSED"))).toBe(false);
    expect(man.flags.some((f) => f.includes("THROUGH FEATURE MERGED"))).toBe(false);
  }, 60_000);

  test("circular pocket rim R2 flies: opening R17 contour, wall R15 pocket", async () => {
    const { man } = await classify("pocketCircR2", FLY);
    const ros = roundLayers(man);
    expect(ros.length).toBe(1);
    expect(ros[0]!.layer).toContain("ROUNDOVER_POCKET");
    expect(ros[0]!.est.bbox_mm).toEqual([33, 13, 67, 47]);
    expect(ros[0]!.est.roundover.edge).toBe("pocket_top");
    const pocket = man.layers.find((l) => l.layer === "POCKET_D6.00") as Obj;
    expect(pocket.est.bbox_mm).toEqual([35, 15, 65, 45]);
    expect(man.post_process.some((p) => p.method === "hand_router")).toBe(false);
  }, 60_000);

  test("hole-edge R1.5 flies: ROUNDOVER_HOLE, drill thru corrected, post+blind census consumed", async () => {
    const { man } = await classify("holeR15", FLY);
    const ros = roundLayers(man);
    expect(ros.length).toBe(1);
    expect(ros[0]!.layer).toContain("ROUNDOVER_HOLE");
    expect(ros[0]!.est.bbox_mm).toEqual([43.5, 23.5, 56.5, 36.5]);
    expect(ros[0]!.est.roundover.edge).toBe("hole");
    expect(ros[0]!.est.roundover.radius_mm).toBeCloseTo(1.5, 3);
    expect(layerNames(man)).toContain("DRILL_D10.00_THRU");
    expect(man.flags.some((f) => f.includes("HOLE NOT FROM TOP"))).toBe(false);
    expect(man.post_process.some((p) => p.method === "hand")).toBe(false);
    const flag = flagWith(man, "roundover_detected");
    expect(flag!.toLowerCase()).toContain("hole");
  }, 60_000);

  test("two holes different radii: each edge measured and flown, both drills thru", async () => {
    const { man } = await classify("twoHoles", FLY);
    const ros = roundLayers(man);
    expect(ros.length).toBe(2);
    expect(ros.map((r) => r.est.roundover.radius_mm).sort()).toEqual([1.5, 2.5]);
    expect(layerNames(man)).toContain("DRILL_D10.00_THRU");
    expect(layerNames(man)).toContain("DRILL_D12.00_THRU");
    expect(man.flags.some((f) => f.includes("HOLE NOT FROM TOP"))).toBe(false);
  }, 60_000);

  test("pocket-top + outer-edge both fly, both posts consumed", async () => {
    const { man } = await classify("pocketPlusOuter", FLY);
    const ros = roundLayers(man);
    expect(ros.length).toBe(2);
    expect(ros.some((r) => r.est.roundover.edge === "top")).toBe(true);
    expect(ros.some((r) => r.est.roundover.edge === "pocket_top")).toBe(true);
    expect(man.post_process.length).toBe(0);
  }, 60_000);

  test("no tool: NOT FLOWN named with remedy, post stands, wall/drill corrections stand", async () => {
    const { man } = await classify("pocketRectR2", { roundover: { fly: true } });
    expect(roundLayers(man).length).toBe(0);
    const flag = flagWith(man, "roundover_not_flown");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("pocket");
    expect(flag!.toLowerCase()).toMatch(/ball|tool/);
    expect(man.post_process.some((p) => p.method === "hand_router")).toBe(true);
    expect(man.flags.some((f) => f.includes("THROUGH FEATURE MERGED"))).toBe(false);
    const hole = await classify("holeR15", { roundover: { fly: true } });
    expect(roundLayers(hole.man).length).toBe(0);
    expect(flagWith(hole.man, "roundover_not_flown")!.toLowerCase()).toContain("hole");
    expect(layerNames(hole.man)).toContain("DRILL_D10.00_THRU");
    expect(hole.man.post_process.some((p) => p.method === "hand")).toBe(true);
  }, 60_000);

  test("crib ball-nose flies pocket-top without config tool data", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [{ id: "BN6.35", kind: "ball-nose", dia_mm: 6.35, native_label: "1/4in" }],
    });
    const { man } = await classify("pocketRectR2", { roundover: { fly: true } }, crib as Obj);
    expect(roundLayers(man).length).toBe(1);
    expect(flagWith(man, "roundover_detected")).toContain("crib");
  }, 60_000);

  test("narrow pocket / shallow pocket / small hole: groove collision named not flown", async () => {
    const narrow = await classify("pocketNarrow", FLY);
    expect(roundLayers(narrow.man).length).toBe(0);
    const nf = flagWith(narrow.man, "roundover_not_flown");
    expect(nf).toBeDefined();
    expect(nf!.toLowerCase()).toMatch(/narrow|opposite wall|groove/);
    expect(narrow.man.post_process.some((p) => p.method === "hand_router")).toBe(true);

    const shallow = await classify("pocketShallow", FLY);
    expect(roundLayers(shallow.man).length).toBe(0);
    const sf = flagWith(shallow.man, "roundover_not_flown");
    expect(sf).toBeDefined();
    expect(sf!.toLowerCase()).toMatch(/floor|groove|depth/);
    expect(sf!.toLowerCase()).toContain("smaller ball");

    const small = await classify("holeSmall", FLY);
    expect(roundLayers(small.man).length).toBe(0);
    const hf = flagWith(small.man, "roundover_not_flown");
    expect(hf).toBeDefined();
    expect(hf!.toLowerCase()).toMatch(/narrow|opposite wall|groove/);
  }, 120_000);

  test("radius past pocket depth: ambiguous named, no layer guessed", async () => {
    const { man } = await classify("pocketRgtDepth", FLY);
    expect(roundLayers(man).length).toBe(0);
    const flag = flagWith(man, "roundover_ambiguous") ?? flagWith(man, "roundover_not_flown");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/depth|wall band|floor/);
  }, 60_000);

  test("partial pocket-top fillet: span flown (v428partialinternalroundover), rebate suppressed, post consumed", async () => {
    const { man } = await classify("pocketPartialSouth", FLY);
    const ros = roundLayers(man);
    expect(ros.length).toBe(1);
    expect(ros[0]!.est.roundover.partial.kind).toBe("straight");
    expect(ros[0]!.est.roundover.partial.span_length_mm).toBeCloseTo(44, 2);
    const flag = flagWith(man, "roundover_detected");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("partial");
    expect(layerNames(man)).not.toContain("POCKET_D2.00");
    expect(layerNames(man)).toContain("POCKET_D6.00");
    expect(man.post_process.some((p) => p.method === "hand_router")).toBe(false);
  }, 60_000);

  test("countersink cone control: countersink-owned, never a roundover", async () => {
    const { man } = await classify("holeCountersink", FLY);
    expect(roundLayers(man).length).toBe(0);
    expect(man.flags.some((f) => f.includes("roundover_"))).toBe(false);
    expect(layerNames(man)).toContain("DRILL_D10.00_THRU");
  }, 60_000);

  test("bottom hole-edge / pocket-top: SIDE_B layers (v428bottominternalroundover), hole thru + band census consumed", async () => {
    const hole = await classify("holeBottom", FLY);
    expect(roundLayers(hole.man).length).toBe(1);
    expect(roundLayers(hole.man)[0]!.est.roundover.edge).toBe("bottom_hole");
    const hf = flagWith(hole.man, "roundover_detected");
    expect(hf).toBeDefined();
    expect(hf!.toLowerCase()).toMatch(/bottom|side-b/);
    expect(hf!.toLowerCase()).toContain("hole");
    expect(layerNames(hole.man)).toContain("DRILL_D10.00_THRU");

    const pocket = await classify("pocketBottom", FLY);
    expect(roundLayers(pocket.man).length).toBe(1);
    expect(roundLayers(pocket.man)[0]!.est.roundover.edge).toBe("bottom_pocket_top");
    const pf = flagWith(pocket.man, "roundover_detected");
    expect(pf).toBeDefined();
    expect(pf!.toLowerCase()).toMatch(/bottom|side-b/);
    expect(pf!.toLowerCase()).toContain("pocket");
    // Band census consumed; the real bottom pocket stands.
    const census = pocket.man.flags.filter((f) => f.includes("POCKET NOT FROM TOP"));
    expect(census.length).toBe(1);
    expect(census[0]).toContain("40.00x20.00");
  }, 60_000);
});

describe("pocket/hole roundover generator (direct)", () => {
  const priced = roundoverPassCount(2, 6.35, 0.01)!;
  const layer = (rec: Obj): Obj => ({
    layer: "ROUNDOVER_POCKET_R2.00",
    operation: "roundover",
    start_depth: 0,
    cut_depth: 2 + 6.35 / 2,
    est: {
      roundover: {
        radius_mm: 2, ball_dia_mm: 6.35, scallop_mm: 0.01,
        passes: priced.passes, stepover_mm: priced.stepoverMm,
        contour_source: "top face inner wire (pocket opening)",
        tool_source: "config", edge: "pocket_top",
        depth_mm: 6, clearance_mm: 20,
        ...rec,
      },
    },
  });
  const loop: Obj = {
    layer: "ROUNDOVER_POCKET_R2.00", closed: true,
    segs: [
      { kind: "line", p1: { x: 28, y: 18 }, p2: { x: 72, y: 18 } },
      { kind: "line", p1: { x: 72, y: 18 }, p2: { x: 72, y: 42 } },
      { kind: "line", p1: { x: 72, y: 42 }, p2: { x: 28, y: 42 } },
      { kind: "line", p1: { x: 28, y: 42 }, p2: { x: 28, y: 18 } },
    ],
  };
  const tool: Obj = {
    id: "BN6.35", kind: "ball-nose", dia_mm: 6.35,
    feed_mm_s: 10, plunge_mm_s: 5, spindle_rpm: 12000,
  };
  const part: Obj = { name: "P", top_z: 12 };
  const build = (l: Obj, ctx?: Obj) =>
    (buildRoundover as unknown as (...args: unknown[]) => Obj[])(
      l, {}, tool, part, 20, [loop], ctx);
  const errorNameOf = (fn: () => unknown): string => {
    try { fn(); } catch (e) { return ((e as Obj).code ?? (e as Obj).errorName) as string; }
    throw new Error("expected a named refusal, build succeeded");
  };

  test("passes offset inward from the opening, tip depth R+rb at wall tangent", () => {
    const out = build(layer({}));
    const moves = out[0].moves as Obj[];
    const xs = moves.map((m) => m.x).filter((x) => typeof x === "number");
    const ys = moves.map((m) => m.y).filter((y) => typeof y === "number");
    // Centre locus inside the opening: max offset
    // R+rb=5.175 inward from 28..72x18..42.
    expect(Math.min(...xs)).toBeCloseTo(28, 3);
    expect(Math.max(...xs)).toBeCloseTo(72, 3);
    expect(Math.min(...ys)).toBeCloseTo(18, 3);
    const zs = moves.map((m) => m.z).filter((z) => typeof z === "number" && z < 20);
    expect(Math.min(...zs)).toBeCloseTo(12 - 2 - 6.35 / 2, 3);
    // Deepest pass is the innermost miter contour:
    // south locus y=18+5.175, west locus x=28+5.175,
    // miter corners (a round join lobe would gouge
    // the top face outside the opening).
    const deep = moves.filter((m) => typeof m.z === "number" && Math.abs(m.z - (12 - 2 - 6.35 / 2)) < 1e-6);
    expect(deep.length).toBeGreaterThan(0);
    for (const m of deep) {
      if (typeof m.x === "number") {
        expect(m.x).toBeGreaterThanOrEqual(28 + 5.175 - 0.01);
        expect(m.x).toBeLessThanOrEqual(72 - 5.175 + 0.01);
      }
      if (typeof m.y === "number") {
        expect(m.y).toBeGreaterThanOrEqual(18 + 5.175 - 0.01);
        expect(m.y).toBeLessThanOrEqual(42 - 5.175 + 0.01);
      }
    }
    expect(deep.some((m) => Math.abs(m.y - 23.175) < 0.01)).toBe(true);
    expect(deep.some((m) => Math.abs(m.x - 33.175) < 0.01)).toBe(true);
  });

  test("hostile internal record refuses by name: floor / opposite wall / missing depth", () => {
    expect(errorNameOf(() => build(layer({ depth_mm: 4 })))).toMatch(/roundover/);
    expect(errorNameOf(() => build(layer({ clearance_mm: 5 })))).toMatch(/roundover/);
    expect(errorNameOf(() => build(layer({ depth_mm: undefined })))).toMatch(/roundover/);
    expect(errorNameOf(() => build(layer({ edge: "sideways" })))).toMatch(/roundover/);
  });
});

describe("pocket/hole roundover e2e (plan -> toolpaths -> gcode -> sim)", () => {
  test(
    "pocket + hole flown after pocket/drill before profile, sim clean; flag-off none",
    async () => {
      const step = steps.get("pocketPlusHole")!;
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
      const roIdxs = ops.map((o, i) => (o.operation === "roundover" ? i : -1)).filter((i) => i >= 0);
      const pocketIdx = ops.findIndex((o) => o.operation === "pocket");
      const drillIdx = ops.findIndex((o) => o.operation === "drill");
      const profIdx = ops.findIndex((o) => o.operation === "profile");
      expect(roIdxs.length).toBe(2);
      for (const i of roIdxs) {
        expect(ops[i]!.moves.length).toBeGreaterThan(0);
        expect(i).toBeGreaterThan(pocketIdx);
        expect(i).toBeGreaterThan(drillIdx);
        expect(i).toBeLessThan(profIdx);
      }

      await cmdSim(on.ctx, { job_dir: on.out, verify: true });
      await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
      await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
      const sim = simVerifyEnvelope(on.out) as Obj;
      console.log(
        `pocket/hole roundover e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

      expect(off.job.layers.some((l: Obj) => l.operation === "roundover")).toBe(false);
      expect(off.job.flags.some((f: string) => f.includes("roundover_detected"))).toBe(false);
      expect(existsSync(join(off.out, "job.json"))).toBe(true);
    },
    600_000,
  );
});
