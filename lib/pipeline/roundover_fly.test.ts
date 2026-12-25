// v428roundoverfly — modeled top outer-edge fillet/
// roundover opt-in fly.
//
// Verify-first on base v4 0aa04093 (probe, TMPDIR=
// tmp-scratch, node_modules copied from chamfersideb
// sibling, never bun install; raw-kernel constructive
// fixtures below, plate 100x60x12):
// - topR3 (uniform R3 top outer-edge fillet, sharp
//   vertical corners): layers POCKET_D3.00 (the roundover
//   band read as a ring rebate pocket, floor = corner
//   ledge patches at Z 9) + PROFILE_THRU bbox wall
//   [0,0,100,60]; flags PROFILE OUTLINE DIFFERS (top
//   5058 vs bottom 5979) + POST-PROCESS fillet R3 outer
//   top (x4 cyl faces) + roundover R3 outer top (x4
//   sphere corner faces, router_table). The modeled
//   roundover is manual post work AND a rebate pocket
//   would be cut in its place.
// - bottomR3: PROFILE_THRU wall bbox, 4x POCKET NOT
//   FROM TOP corner-ledge census flags (floor Z 3),
//   PROFILE OUTLINE DIFFERS, post fillet+roundover R3
//   outer bottom (router table, flip).
// - bothR3: POCKET_D3.00 + PROFILE_THRU bbox INSET
//   [3,3,97,57] (silhouette = top face; part cut 3 mm
//   small per side), VERTICAL WALLS EXTEND 3.00, post
//   roundover top+bottom. Profile correction owed
//   whether flown or not (chamfer rule).
// - pocketTop (pocket 30..70x20..40 floor Z6, top edge
//   fillet R2): POCKET_D6.00 + PROFILE, post fillet R2
//   pocket top edge (hand_router), pocket suppressed
//   flag for the fillet band. Not an outer roundover.
// - holeTop (D10 hole, top edge fillet R2 torus):
//   PROFILE only, post fillet R2 at hole (hand),
//   HOLE NOT FROM TOP blind_bottom census (hole wall
//   ends at Z10 under the torus).
// - partialSouth (R3 south edge only): POCKET_D3.00
//   strip + PROFILE, post fillet/roundover R3 outer
//   top — a partial-edge roundover, no full contour.
// - plain plate: PROFILE_THRU, no flags/post (control).
// - roundover config key: unknown-key refusal today.
// - SlingShot corpus (b13): BSpline roundover faces
//   measure R5 top+bottom, post router_table — a
//   non-circular fillet, never a guessed contour.
// - real-container BSpline roundover (classify comment
//   + b13 profile measure): same freeform form.
//
// Slice shape (M2): opt-in ONLY (config roundover.fly=
// true, default off byte-identical). The classifier
// measures a uniform top outer-edge fillet from the
// solid faces (horizontal-cylinder / torus minor /
// sphere corner faces, one radius, z-band = R at the
// top face, touching the solid bbox; top contour = top
// face outer wire, wall = contour expanded by R
// validated against the solid bbox, face-area coverage
// of the contour ring), names roundover_detected with
// R/contour/profile correction, suppresses the rebate
// pocket the band masquerades as, corrects the profile
// to the wall outline whether flown or not, and emits
// a ROUNDOVER layer (operation "roundover") ONLY with
// a ball-nose named in config (roundover.ball_dia_mm)
// or recorded in the tool crib — tool data never
// invented, a V-bit never substituted for a radius.
// Passes are ball-nose contour levels on the arc
// centre locus (offset s=(R+rb)sin(phi), tip
// z=T-R+(R+rb)cos(phi)-rb, round joins), count priced
// from the named scallop target (roundover.scallop_mm,
// default 0.01 mm, the finish scallop). No matching
// tool: roundover_not_flown named with the remedy,
// post entry stands. Bottom / pocket-top / hole-edge
// fillet: roundover_not_flown named by location, never
// flown from the top setup. Non-uniform / partial /
// BSpline fillet: roundover_ambiguous named, no layer
// guessed. Generator refuses neighbour/clamp inside
// the groove reach (2*rb beyond the wall) by name;
// tab cap prices the groove floor. Sim F + stock
// overlay carry the design arc surface (distance to
// top contour) with the ball envelope in the corner-
// ledge band, so gouge reads 0 and the scallop
// residual reads as decomposed extra volume.
//
// E2E LEG: roundover plate -> plan (ROUNDOVER layer,
// ball-nose from config, before profile) -> toolpaths
// -> gcode verified -> sim clean (gouge 0, failed
// probes 0, oopsie 0, extra = scallop residual
// decomposed); default-off leg has no roundover
// layer/op and keeps the post entry.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/roundover_fly.test.ts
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
import {
  resolveConfig, validatePreferences,
} from "../model/config-validate.ts";
import { validateToolCrib } from "../model/tool_crib.ts";
import {
  cmdGcode, cmdSim, cmdPlan, cmdToolpaths, type CmdCtx,
} from "../app/commands.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";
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
  root = mkdtempSync(join(SCRATCH, "roundoverfly-"));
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
  // Horizontal cylinders: makeCylinder is Z-axis from the
  // origin; rotate (angle in RADIANS) onto X / Y.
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
  // Exact top-roundover solid: plate minus the wedge
  // outside the keep solid (inset top box + edge
  // cylinders + corner spheres, centres inset R at
  // z=T-R). Sharp vertical corners, corner ledges at
  // z=T-R — the OCCT top-edge fillet form.
  const topRound = (W: number, D: number, T: number, R: number) => {
    const keep = fuseAll([
      box(R, R, T - R, W - R, D - R, T + 1),
      cylX(R, W - 2 * R, R, R, T - R), cylX(R, W - 2 * R, R, D - R, T - R),
      cylY(R, D - 2 * R, R, R, T - R), cylY(R, D - 2 * R, W - R, R, T - R),
      sphere(R, R, R, T - R), sphere(R, W - R, R, T - R),
      sphere(R, R, D - R, T - R), sphere(R, W - R, D - R, T - R),
    ]);
    const wedge = cut(box(-1, -1, T - R, W + 1, D + 1, T + 1), keep);
    return cut(box(0, 0, 0, W, D, T), wedge);
  };
  const bottomRound = (W: number, D: number, T: number, R: number) => {
    const keep = fuseAll([
      box(R, R, -1, W - R, D - R, R),
      cylX(R, W - 2 * R, R, R, R), cylX(R, W - 2 * R, R, D - R, R),
      cylY(R, D - 2 * R, R, R, R), cylY(R, D - 2 * R, W - R, R, R),
      sphere(R, R, R, R), sphere(R, W - R, R, R),
      sphere(R, R, D - R, R), sphere(R, W - R, D - R, R),
    ]);
    const wedge = cut(box(-1, -1, -1, W + 1, D + 1, R), keep);
    return cut(box(0, 0, 0, W, D, T), wedge);
  };
  const variants: Record<string, () => ShapeHandle> = {
    topR3: () => topRound(100, 60, 12, 3),
    bottomR3: () => bottomRound(100, 60, 12, 3),
    bothR3: () => {
      const keep = fuseAll([
        box(3, 3, 9, 97, 57, 13),
        cylX(3, 94, 3, 3, 9), cylX(3, 94, 3, 57, 9),
        cylY(3, 54, 3, 3, 9), cylY(3, 54, 97, 3, 9),
        sphere(3, 3, 3, 9), sphere(3, 97, 3, 9),
        sphere(3, 3, 57, 9), sphere(3, 97, 57, 9),
      ]);
      const wedge = cut(box(-1, -1, 9, 101, 61, 13), keep);
      return cut(bottomRound(100, 60, 12, 3), wedge);
    },
    // South edge R3 only — partial-edge roundover.
    partialSouth: () => {
      const keep = fuseAll([
        box(-1, 3, 9, 101, 61, 13),
        cylX(3, 94, 3, 3, 9), sphere(3, 3, 3, 9), sphere(3, 97, 3, 9),
      ]);
      const wedge = cut(box(-1, -1, 9, 101, 3, 13), keep);
      return cut(box(0, 0, 0, 100, 60, 12), wedge);
    },
    // North edge R2, other edges R3 — non-uniform radii.
    nonuniform: () => {
      const keep = fuseAll([
        box(3, 3, 9, 97, 58, 13),
        cylX(3, 94, 3, 3, 9), cylX(2, 94, 3, 58, 10),
        cylY(3, 55, 3, 3, 9), cylY(3, 55, 97, 3, 9),
        sphere(3, 3, 3, 9), sphere(3, 97, 3, 9),
        sphere(2, 3, 58, 10), sphere(2, 97, 58, 10),
      ]);
      const wedge = cut(box(-1, -1, 9, 101, 61, 13), keep);
      return cut(box(0, 0, 0, 100, 60, 12), wedge);
    },
    // Pocket top-edge fillet R2 (opening 28..72x18..42
    // at top, walls 30..70x20..40, floor Z6).
    // Sequential side/corner wedges (a fused keep
    // solid loses tangent cylinder components — only
    // one fillet face survived the original form;
    // v428pocketholeroundover).
    pocketTop: () => {
      let p = cut(box(0, 0, 0, 100, 60, 12), box(30, 20, 6, 70, 40, 13));
      const sides: [ShapeHandle, ShapeHandle][] = [
        [box(28, 18, 10, 72, 20, 13), cylX(2, 44, 28, 18, 10)],
        [box(28, 40, 10, 72, 42, 13), cylX(2, 44, 28, 42, 10)],
        [box(28, 18, 10, 30, 42, 13), cylY(2, 24, 28, 18, 10)],
        [box(70, 18, 10, 72, 42, 13), cylY(2, 24, 72, 18, 10)],
      ];
      for (const [b, c] of sides) p = cut(p, cut(b, c));
      for (const [cx, cy] of [[28, 18], [72, 18], [28, 42], [72, 42]] as const) {
        const cb = box(Math.min(cx, cx < 30 ? 30 : 70), Math.min(cy, cy < 20 ? 20 : 40), 10,
          Math.max(cx, cx < 30 ? 30 : 70), Math.max(cy, cy < 20 ? 20 : 40), 13);
        p = cut(p, cut(cb, sphere(2, cx, cy, 10)));
      }
      return p;
    },
    // Hole top-edge fillet R2 (D10 hole, torus major 7
    // minor 2 at z=10, opening D14 at top).
    holeTop: () => {
      let p = cut(box(0, 0, 0, 100, 60, 12),
        raw.translate(raw.makeCylinder(5, 14), 50, 30, -1));
      const tor = raw.translate(raw.makeTorus(7, 2), 50, 30, 10);
      const band = raw.translate(raw.makeCylinder(7, 3), 50, 30, 10);
      return cut(p, cut(band, tor));
    },
    plain: () => box(0, 0, 0, 100, 60, 12),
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
const roundLayer = (man: PartManifest) =>
  man.layers.find((l) => l.operation === "roundover") as Obj | undefined;
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));

describe("roundover detection (v428roundoverfly)", () => {
  test("config: roundover.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(
      { roundover: { fly: true, ball_dia_mm: 6.35, scallop_mm: 0.02 } },
      "test",
    ) as Obj;
    expect(ok.roundover.fly).toBe(true);
    expect(() =>
      validatePreferences({ roundover: { fly: "yes" } }, "test"),
    ).toThrow(/roundover/);
    expect(() =>
      validatePreferences(
        { roundover: { fly: true, ball_dia_mm: -1 } },
        "test",
      ),
    ).toThrow(/roundover/);
    expect(() =>
      validatePreferences(
        { roundover: { fly: true, scallop_mm: 5 } },
        "test",
      ),
    ).toThrow(/roundover/);
  });

  test("default off: base classification byte-identical (rebate pocket + post stand)", async () => {
    const { man } = await classify("topR3");
    expect(layerNames(man)).toEqual(["POCKET_D3.00", "PROFILE_THRU"]);
    expect(man.flags.some((f) => f.includes("roundover_detected"))).toBe(false);
    expect(man.flags.some((f) => f.includes("roundover_not_flown"))).toBe(false);
    expect(man.flags.some((f) => f.includes("roundover_ambiguous"))).toBe(false);
    expect(
      man.post_process.some(
        (p) => p.location === "outer top edge" && p.method === "router_table",
      ),
    ).toBe(true);
  }, 60_000);

  test("opt-in + config ball-nose: ROUNDOVER layer, rebate pocket consumed, post consumed", async () => {
    const { man, dxfs } = await classify("topR3", FLY);
    const ro = roundLayer(man);
    expect(ro).toBeDefined();
    expect(ro!.layer).toContain("ROUNDOVER");
    // Top contour 94x54 inset R3, not the wall.
    expect(ro!.est.bbox_mm).toEqual([3, 3, 97, 57]);
    expect(ro!.est.roundover.radius_mm).toBeCloseTo(3, 3);
    expect(ro!.est.roundover.ball_dia_mm).toBeCloseTo(6.35, 3);
    expect(ro!.est.roundover.scallop_mm).toBeCloseTo(0.01, 4);
    expect(ro!.est.roundover.passes).toBe(15);
    expect(dxfs.has(ro!.layer)).toBe(true);
    // The rebate pocket the band masqueraded as is gone.
    expect(layerNames(man)).not.toContain("POCKET_D3.00");
    // Profile is the wall outline.
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 100, 60]);
    const flag = flagWith(man, "roundover_detected");
    expect(flag).toBeDefined();
    expect(flag).toContain("R3.00");
    expect(flag!.toLowerCase()).toContain("ball");
    expect(flag!.toLowerCase()).toContain("scallop");
    // Flown roundover consumes the router-table post.
    expect(
      man.post_process.some((p) => p.location === "outer top edge"),
    ).toBe(false);
  }, 60_000);

  test("opt-in, no tool named and none in crib: NOT FLOWN named, post stands, pocket still consumed", async () => {
    const { man } = await classify("topR3", { roundover: { fly: true } });
    expect(roundLayer(man)).toBeUndefined();
    const flag = flagWith(man, "roundover_not_flown");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/ball|tool/);
    expect(
      man.post_process.some((p) => p.location === "outer top edge"),
    ).toBe(true);
    expect(layerNames(man)).not.toContain("POCKET_D3.00");
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 100, 60]);
  }, 60_000);

  test("crib ball-nose flies without config tool data", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "BN6.35", kind: "ball-nose", dia_mm: 6.35,
          native_label: "1/4in",
        },
      ],
    });
    const { man } = await classify(
      "topR3",
      { roundover: { fly: true } },
      crib as Obj,
    );
    const ro = roundLayer(man);
    expect(ro).toBeDefined();
    expect(ro!.est.roundover.ball_dia_mm).toBeCloseTo(6.35, 3);
    expect(flagWith(man, "roundover_detected")).toContain("crib");
  }, 60_000);

  // v428bottomedgesideb: a bottom roundover now emits
  // a SIDE_B layer flown only in a ready flip setup
  // (full leg in bottom_edge_side_b.test.ts).
  test("bottom roundover: SIDE_B layer proposed, post consumed, ledge census consumed", async () => {
    const { man } = await classify("bottomR3", FLY);
    const ro = roundLayer(man);
    expect(ro).toBeDefined();
    expect(ro!.layer).toContain("SIDE_B");
    expect(ro!.est.roundover.edge).toBe("bottom");
    const flag = flagWith(man, "roundover_detected");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("bottom");
    expect(flag!.toLowerCase()).toContain("side-b");
    expect(
      man.post_process.some((p) => p.location === "outer bottom edge"),
    ).toBe(false);
    // Corner-ledge patches are not second-side pockets.
    expect(
      man.flags.some((f) => f.includes("POCKET NOT FROM TOP")),
    ).toBe(false);
  }, 60_000);

  test("top+bottom: both layers, profile corrected to wall", async () => {
    const { man } = await classify("bothR3", FLY);
    const ros = man.layers.filter((l) => l.operation === "roundover") as Obj[];
    expect(ros.length).toBe(2);
    expect(ros.some((c) => c.est.roundover.edge === "top")).toBe(true);
    expect(ros.some((c) => c.est.roundover.edge === "bottom")).toBe(true);
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 100, 60]);
    expect(layerNames(man)).not.toContain("POCKET_D3.00");
    expect(
      man.post_process.some((p) => p.location === "outer top edge"),
    ).toBe(false);
    expect(
      man.post_process.some((p) => p.location === "outer bottom edge"),
    ).toBe(false);
  }, 60_000);

  // v428pocketholeroundover: pocket-top / hole-edge
  // rings now fly opt-in (full leg in
  // pocket_hole_roundover.test.ts).
  test("pocket-top fillet: flown as ROUNDOVER_POCKET, pocket stands", async () => {
    const { man } = await classify("pocketTop", FLY);
    const ro = roundLayer(man);
    expect(ro).toBeDefined();
    expect(ro!.layer).toContain("ROUNDOVER_POCKET");
    expect(ro!.est.roundover.edge).toBe("pocket_top");
    expect(flagWith(man, "roundover_detected")!.toLowerCase()).toContain("pocket");
    expect(layerNames(man)).toContain("POCKET_D6.00");
  }, 60_000);

  test("hole-edge fillet: flown as ROUNDOVER_HOLE, drill thru", async () => {
    const { man } = await classify("holeTop", FLY);
    const ro = roundLayer(man);
    expect(ro).toBeDefined();
    expect(ro!.layer).toContain("ROUNDOVER_HOLE");
    expect(ro!.est.roundover.edge).toBe("hole");
    expect(flagWith(man, "roundover_detected")!.toLowerCase()).toContain("hole");
    expect(layerNames(man)).toContain("DRILL_D10.00_THRU");
  }, 60_000);

  test("partial-edge roundover: ambiguous named, no layer guessed", async () => {
    const { man } = await classify("partialSouth", FLY);
    expect(roundLayer(man)).toBeUndefined();
    expect(flagWith(man, "roundover_ambiguous")).toBeDefined();
  }, 60_000);

  test("non-uniform radii: ambiguous named with both radii, no layer guessed", async () => {
    const { man } = await classify("nonuniform", FLY);
    expect(roundLayer(man)).toBeUndefined();
    const flag = flagWith(man, "roundover_ambiguous");
    expect(flag).toBeDefined();
    expect(flag).toContain("3");
    expect(flag).toContain("2");
  }, 60_000);

  test("plain plate opt-in: unchanged, no roundover flag", async () => {
    const { man } = await classify("plain", FLY);
    expect(layerNames(man)).toEqual(["PROFILE_THRU"]);
    expect(man.flags).toEqual([]);
    expect(man.post_process).toEqual([]);
  }, 60_000);

  test("BSpline roundover (SlingShot corpus): ambiguous named, no layer guessed", async () => {
    const dir = join(root, "cls-slingshot");
    mkdirSync(dir, { recursive: true });
    const res = await teardown.track(
      classifyStep(
        kernel,
        join(REPO, "test/external/SlingShot.step"),
        resolveConfig({ configFile: FLY as never }),
        jobDirFromPath(dir),
        { mode: "check" },
      ),
    );
    const man = res.parts[0]!;
    expect(roundLayer(man)).toBeUndefined();
    const flag = flagWith(man, "roundover_ambiguous");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/bspline|non-circular|spline/);
  }, 180_000);
});

describe("roundover fly e2e (plate -> plan -> toolpaths -> gcode -> sim)", () => {
  test(
    "flown: ball-nose roundover before profile, sim clean; default off: no roundover",
    async () => {
      const step = steps.get("topR3")!;
      const run = async (name: string, cfg: Obj) => {
        const cfgPath = join(root, `${name}-config.json`);
        writeFileSync(cfgPath, JSON.stringify(cfg));
        const home = join(root, "home");
        mkdirSync(home, { recursive: true });
        const out = join(root, name);
        const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
        await cmdPlan(ctx, { step, out, mode: "full" });
        await cmdToolpaths(ctx, { job_dir: out });
        const job = JSON.parse(
          readFileSync(join(out, "job.json"), "utf-8"),
        ) as Obj;
        return { out, job, ctx };
      };
      const base = { toolplan: { tool_change_seconds: 120 } };
      const on = await run("e2e-on", { ...base, ...FLY });
      const off = await run("e2e-off", base);

      const ro = on.job.layers.find((l: Obj) => l.operation === "roundover");
      expect(ro).toBeDefined();
      expect(
        on.job.flags.some((f: string) => f.includes("roundover_detected")),
      ).toBe(true);
      expect(
        on.job.layers.some((l: Obj) => l.layer.includes("POCKET_D3")),
      ).toBe(false);
      const chosen = on.job.tool_plan.plans.find(
        (p: Obj) => p.id === on.job.tool_plan.chosen,
      );
      const planRo = chosen.layers.find((l: Obj) => l.operation === "roundover");
      expect(planRo).toBeDefined();
      expect(planRo.kind).toBe("ball-nose");
      const ops = on.job.toolpaths.operations as Obj[];
      const roIdx = ops.findIndex((o) => o.operation === "roundover");
      const profIdx = ops.findIndex((o) => o.operation === "profile");
      expect(roIdx).toBeGreaterThanOrEqual(0);
      expect(ops[roIdx]!.moves.length).toBeGreaterThan(0);
      expect(roIdx).toBeLessThan(profIdx);

      await cmdSim(on.ctx, { job_dir: on.out, verify: true });
      await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
      await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
      const sim = simVerifyEnvelope(on.out) as Obj;
      console.log(
        `roundover e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
          `failed_probes ${sim.counts?.failed_probes} ` +
          `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
          `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3} ` +
          `error ${sim.validation?.parts?.[0]?.error}`,
      );
      expect(sim.ok).toBe(true);
      expect(sim.global.gouge_columns).toBe(0);
      expect(sim.counts.failed_probes).toBe(0);
      expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);
      // Scallop residual vs the modeled solid, decomposed
      // (named scallop target; not hidden, not a gouge).
      expect(sim.validation.parts[0].extra_volume_mm3).toBeGreaterThan(0);
      expect(sim.validation.parts[0].extra_volume_mm3).toBeLessThan(60);

      expect(
        off.job.layers.some((l: Obj) => l.operation === "roundover"),
      ).toBe(false);
      expect(
        off.job.flags.some((f: string) => f.includes("roundover_detected")),
      ).toBe(false);
      expect(existsSync(join(off.out, "job.json"))).toBe(true);
    },
    300_000,
  );
});
