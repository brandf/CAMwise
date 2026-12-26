// v428partialinternalroundover — partial internal
// roundover span measured + flown exactly span.
//
// Verify-first census on base v4 28c0d049 (probe,
// TMPDIR=tmp-scratch, node_modules copied from camwise-v4
// sibling, never bun install; raw-kernel fixtures,
// plate 100x60x12):
// - pocketPartialSouth (pocket walls 30..70x20..40 floor
//   Z6, south top fillet R2 only, opening south y18):
//   default POCKET_D2 rebate strip + POCKET_D6 +
//   THROUGH MERGED 68% + hand_router/cnc_3d posts;
//   fly: roundover_ambiguous "fillet face area 138 mm2
//   does not ring the opening contour (415 mm2) —
//   partial-edge roundover, not flown", rebate
//   suppressed, posts stand. No layer flown.
// - pocketPartialArc (circular pocket wall R15 floor
//   Z6, south-half torus R2 opening R17): POCKET_D6
//   wall bbox + hand_router post; fly:
//   roundover_ambiguous "opening shrunk by the radius
//   matches no pocket outline or hole wall".
// - holePartialArc (D10 thru, south-half torus R1.5
//   opening R6.5): DRILL_D10_THRU + spurious
//   THROUGH_CUT opening + hand post; fly: same
//   no-wall-match ambiguous, THROUGH_CUT stands.
// - pocketPartialShort (south fillet x45..55 only):
//   POCKET_D2 strip + POCKET_D6 + merged 74%; fly:
//   no-wall-match ambiguous (no short-span naming).
// - pocketPartialMixed (south R2 + north R3): fly:
//   non-uniform radii ambiguous (already named).
// - pocketPartialShallow (depth 4, south R2): fly:
//   ambiguous, no groove-floor naming.
// - holePartialSmall (D5, south R1.5): DRILL + spurious
//   THROUGH_CUT; fly: no-wall-match ambiguous (no
//   narrow/groove naming; ball dia 6.35 > hole dia 5).
// - pocketFloorPartial (floor fillet south only):
//   fly: roundover_ambiguous partial-edge not flown,
//   bull-nose post stands (named, subset not flown).
// - no-tool partial south / hole arc: same ambiguous
//   text, no tool remedy naming.
//
// Slice shape (M2): same opt-in roundover config,
// default off byte-identical. A partial pocket-top /
// hole-edge span is measured from the solid (straight
// span on the opening contour + inward normal, or arc
// span centre/contour+wall radii/endpoint angles/
// sweep; termination corner/step/flat; pocket/hole
// ownership, depth, clearance) and carried on the
// roundover record as `partial`; classifier, generator,
// geometry plausibility and both sim legs validate the
// same span. Flown only with a recorded ball-nose
// (never radius-bit for a partial internal span) whose
// groove clears floor/opposite wall and whose feather
// zones fit the span, passes over exactly the measured
// span after pocket/drill before profile, entry/exit
// feathered (straight axis shortened by each pass
// offset, miter-like; arc axis to the endpoint angles,
// ball tangent to the wall circle) so the sharp
// remainder is never gouged; post consumed for the
// flown span, rebate/merged/through-cut artifacts
// consumed where the span owns them. Short span,
// ledge/blend/draft termination, mixed radii,
// R>depth/clearance, no recorded tool, groove reaching
// opposite wall/tab/clamp/neighbour: named
// roundover_not_flown/ambiguous with binding reason +
// remedy, never extended past the modeled span. Full
// internal rings unchanged; countersink/chamfer never
// double-flown; floor/island partial spans stay named
// not flown (subset). Hostile over-extended/wrong-R
// span records refuse/fail by name.
//
// E2E LEG: partial pocket-top south + partial hole-edge
// arc part -> plan (roundover after pocket/drill,
// before profile) -> toolpaths -> gcode verified ->
// sim ok gouge 0 failed_probes 0 oopsie 0, sharp
// remainder uncut, post consumed; flag-off none.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/partial_internal_roundover.test.ts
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
  root = mkdtempSync(join(SCRATCH, "partialinternal-"));
  kernel = await createKernel();
  const raw: Obj = kernel.raw as Obj;
  const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) =>
    raw.makeBoxFromCorners({ x: x0, y: y0, z: z0 }, { x: x1, y: y1, z: z1 });
  const solid = (s: ShapeHandle) => raw.getSubShapes(s, "solid")[0] as ShapeHandle;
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
  // South straight fillet R on pocket south wall y=20,
  // span x0..x1 on the opening (sphere corner wedges).
  const southFillet = (p: ShapeHandle, x0: number, x1: number, R = 2) => {
    let q = cut(p, cut(box(x0, 20 - R, 12 - R, x1, 20, 13),
      cylX(R, x1 - x0, x0, 20 - R, 12 - R)));
    q = cut(q, cut(box(x0, 20 - R, 12 - R, x0 + R, 20, 13),
      sphere(R, x0, 20 - R, 12 - R)));
    q = cut(q, cut(box(x1 - R, 20 - R, 12 - R, x1, 20, 13),
      sphere(R, x1, 20 - R, 12 - R)));
    return q;
  };
  // South-half torus fillet wedge (flat radial
  // terminations at y=cy).
  const torusSouth = (cx: number, cy: number, wallR: number, R: number) => {
    const tor = raw.translate(raw.makeTorus(wallR + R, R), cx, cy, 12 - R);
    let w = cut(cylZ(wallR + R, R + 1, cx, cy, 12 - R), tor);
    w = cut(w, box(cx - wallR - R - 1, cy, 12 - R - 1,
      cx + wallR + R + 1, cy + wallR + R + 1, 13));
    return w;
  };
  const variants: Record<string, () => ShapeHandle> = {
    pocketPartialSouth: () =>
      southFillet(cut(plate(), box(30, 20, 6, 70, 40, 13)), 28, 72),
    pocketPartialArc: () =>
      cut(cut(plate(), cylZ(15, 7, 50, 30, 6)), torusSouth(50, 30, 15, 2)),
    holePartialArc: () =>
      cut(cut(plate(), cylZ(5, 14, 50, 30, -1)), torusSouth(50, 30, 5, 1.5)),
    pocketPlusHolePartial: () => {
      const p = cut(cut(plate(), cylZ(15, 7, 35, 30, 6)), torusSouth(35, 30, 15, 2));
      return cut(cut(p, cylZ(5, 14, 82, 30, -1)), torusSouth(82, 30, 5, 1.5));
    },
    pocketPartialShort: () =>
      southFillet(cut(plate(), box(30, 20, 6, 70, 40, 13)), 45, 55),
    pocketPartialMixed: () => {
      let p = southFillet(cut(plate(), box(30, 20, 6, 70, 40, 13)), 28, 72);
      p = cut(p, cut(box(27, 40, 9, 73, 43, 13), cylX(3, 46, 27, 43, 9)));
      return p;
    },
    pocketPartialShallow: () =>
      southFillet(cut(plate(), box(30, 20, 8, 70, 40, 13)), 28, 72),
    holePartialSmall: () =>
      cut(cut(plate(), cylZ(2.5, 14, 50, 30, -1)), torusSouth(50, 30, 2.5, 1.5)),
    pocketFloorPartial: () => {
      const p = cut(plate(), box(30, 20, 6, 70, 40, 13));
      const wedge = cut(box(30, 20, 6, 70, 22, 8), cylX(2, 40, 30, 22, 8));
      return solid(raw.fuse(p, wedge));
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

const FLY = { roundover: { fly: true, ball_dia_mm: 6.35 } };
const layerNames = (man: PartManifest) => man.layers.map((l) => l.layer);
const roundLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "roundover") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));

describe("partial internal roundover detection (v428partialinternalroundover)", () => {
  test("default off: base classification stands, no roundover naming", async () => {
    const { man } = await classify("pocketPartialSouth");
    expect(layerNames(man)).toContain("POCKET_D6.00");
    expect(roundLayers(man).length).toBe(0);
    expect(man.flags.some((f) => f.includes("roundover_"))).toBe(false);
    expect(man.post_process.some((p) => p.method === "hand_router")).toBe(true);
    const hole = await classify("holePartialArc");
    expect(roundLayers(hole.man).length).toBe(0);
    expect(hole.man.flags.some((f) => f.includes("roundover_"))).toBe(false);
  }, 60_000);

  test("partial pocket-top straight span flies exactly span, post+artifacts consumed", async () => {
    const { man, dxfs } = await classify("pocketPartialSouth", FLY);
    const ros = roundLayers(man);
    expect(ros.length).toBe(1);
    expect(ros[0]!.layer).toContain("ROUNDOVER_POCKET");
    expect(ros[0]!.est.roundover.edge).toBe("pocket_top");
    expect(ros[0]!.est.roundover.radius_mm).toBeCloseTo(2, 3);
    const partial = ros[0]!.est.roundover.partial;
    expect(partial).toBeDefined();
    expect(partial.kind).toBe("straight");
    expect(partial.span_length_mm).toBeCloseTo(44, 2);
    expect(partial.endpoints_mm).toEqual([[28, 18], [72, 18]]);
    expect(partial.normal_mm).toEqual([0, 1]);
    expect(partial.termination).toEqual(["corner", "corner"]);
    expect(ros[0]!.est.roundover.depth_mm).toBeCloseTo(6, 3);
    expect(ros[0]!.est.roundover.clearance_mm).toBeCloseTo(20, 2);
    expect(dxfs.has(ros[0]!.layer)).toBe(true);
    expect(layerNames(man)).toContain("POCKET_D6.00");
    expect(layerNames(man)).not.toContain("POCKET_D2.00");
    const flag = flagWith(man, "roundover_detected");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("partial");
    expect(flag!.toLowerCase()).toContain("pocket");
    expect(man.post_process.some((p) => p.method === "hand_router")).toBe(false);
    expect(man.flags.some((f) => f.includes("THROUGH FEATURE MERGED"))).toBe(false);
  }, 60_000);

  test("partial pocket-top arc span flies: centre/radii/sweep recorded", async () => {
    const { man } = await classify("pocketPartialArc", FLY);
    const ros = roundLayers(man);
    expect(ros.length).toBe(1);
    expect(ros[0]!.est.roundover.edge).toBe("pocket_top");
    const partial = ros[0]!.est.roundover.partial;
    expect(partial.kind).toBe("arc");
    expect(partial.centre_mm).toEqual([50, 30]);
    expect(partial.contour_radius_mm).toBeCloseTo(17, 3);
    expect(partial.wall_radius_mm).toBeCloseTo(15, 3);
    expect(partial.sweep_deg).toBeCloseTo(180, 1);
    expect(partial.span_length_mm).toBeCloseTo(Math.PI * 17, 1);
    expect(partial.termination).toEqual(["flat", "flat"]);
    expect(layerNames(man)).toContain("POCKET_D6.00");
    expect(man.post_process.some((p) => p.method === "hand_router")).toBe(false);
  }, 60_000);

  test("partial hole-edge arc flies: drill stands, through-cut artifact + post consumed", async () => {
    const { man } = await classify("holePartialArc", FLY);
    const ros = roundLayers(man);
    expect(ros.length).toBe(1);
    expect(ros[0]!.layer).toContain("ROUNDOVER_HOLE");
    expect(ros[0]!.est.roundover.edge).toBe("hole");
    expect(ros[0]!.est.roundover.radius_mm).toBeCloseTo(1.5, 3);
    const partial = ros[0]!.est.roundover.partial;
    expect(partial.kind).toBe("arc");
    expect(partial.centre_mm).toEqual([50, 30]);
    expect(partial.contour_radius_mm).toBeCloseTo(6.5, 3);
    expect(partial.wall_radius_mm).toBeCloseTo(5, 3);
    expect(partial.sweep_deg).toBeCloseTo(180, 1);
    expect(ros[0]!.est.roundover.through).toBe(true);
    expect(layerNames(man)).toContain("DRILL_D10.00_THRU");
    expect(layerNames(man)).not.toContain("THROUGH_CUT");
    expect(man.post_process.some((p) => p.method === "hand")).toBe(false);
    const flag = flagWith(man, "roundover_detected");
    expect(flag!.toLowerCase()).toContain("partial");
    expect(flag!.toLowerCase()).toContain("hole");
  }, 60_000);

  test("no tool: partial span measured, NOT FLOWN named with remedy, post stands", async () => {
    const { man } = await classify("pocketPartialSouth", { roundover: { fly: true } });
    expect(roundLayers(man).length).toBe(0);
    const flag = flagWith(man, "roundover_not_flown");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("partial");
    expect(flag!.toLowerCase()).toMatch(/ball|tool/);
    expect(man.post_process.some((p) => p.method === "hand_router")).toBe(true);
    const hole = await classify("holePartialArc", { roundover: { fly: true } });
    expect(roundLayers(hole.man).length).toBe(0);
    expect(flagWith(hole.man, "roundover_not_flown")!.toLowerCase()).toContain("partial");
    expect(layerNames(hole.man)).not.toContain("THROUGH_CUT");
  }, 60_000);

  test("short span / shallow / small hole: named not flown with binding reason", async () => {
    const short = await classify("pocketPartialShort", FLY);
    expect(roundLayers(short.man).length).toBe(0);
    const sf = flagWith(short.man, "roundover_not_flown") ??
      flagWith(short.man, "roundover_ambiguous");
    expect(sf).toBeDefined();
    expect(sf!.toLowerCase()).toMatch(/short|feather/);
    expect(short.man.post_process.some((p) => p.method === "hand_router")).toBe(true);

    const shallow = await classify("pocketPartialShallow", FLY);
    expect(roundLayers(shallow.man).length).toBe(0);
    const hf = flagWith(shallow.man, "roundover_not_flown");
    expect(hf).toBeDefined();
    expect(hf!.toLowerCase()).toMatch(/floor|groove|depth/);
    expect(hf!.toLowerCase()).toContain("smaller ball");

    const small = await classify("holePartialSmall", FLY);
    expect(roundLayers(small.man).length).toBe(0);
    const nf = flagWith(small.man, "roundover_not_flown");
    expect(nf).toBeDefined();
    expect(nf!.toLowerCase()).toMatch(/narrow|opposite wall|groove/);
  }, 120_000);

  test("mixed radii partial: ambiguous named, no layer guessed", async () => {
    const { man } = await classify("pocketPartialMixed", FLY);
    expect(roundLayers(man).length).toBe(0);
    const flag = flagWith(man, "roundover_ambiguous");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/non-uniform|mixed|radii/);
  }, 60_000);

  test("partial pocket-floor fillet: named not flown (subset), bull-nose post stands", async () => {
    const { man } = await classify("pocketFloorPartial", FLY);
    expect(roundLayers(man).length).toBe(0);
    const flag = flagWith(man, "roundover_ambiguous") ??
      flagWith(man, "roundover_not_flown");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("partial");
    expect(man.post_process.length).toBeGreaterThan(0);
  }, 60_000);
});

describe("partial internal roundover generator (direct)", () => {
  const priced = roundoverPassCount(2, 6.35, 0.01)!;
  const partial = {
    kind: "straight", span_length_mm: 44,
    endpoints_mm: [[28, 18], [72, 18]], normal_mm: [0, 1],
    termination: ["corner", "corner"],
  };
  const layer = (rec: Obj): Obj => ({
    layer: "ROUNDOVER_POCKET_R2.00",
    operation: "roundover",
    start_depth: 0,
    cut_depth: 2 + 6.35 / 2,
    est: {
      roundover: {
        radius_mm: 2, ball_dia_mm: 6.35, scallop_mm: 0.01,
        passes: priced.passes, stepover_mm: priced.stepoverMm,
        contour_source: "partial straight pocket-top span measured from the solid",
        tool_source: "config", edge: "pocket_top",
        depth_mm: 6, clearance_mm: 20, partial,
        ...rec,
      },
    },
  });
  const loop: Obj = {
    layer: "ROUNDOVER_POCKET_R2.00", closed: true,
    segs: [
      { kind: "line", p1: { x: 28, y: 18 }, p2: { x: 72, y: 18 } },
      { kind: "line", p1: { x: 72, y: 18 }, p2: { x: 72, y: 20 } },
      { kind: "line", p1: { x: 72, y: 20 }, p2: { x: 70, y: 20 } },
      { kind: "line", p1: { x: 70, y: 20 }, p2: { x: 70, y: 40 } },
      { kind: "line", p1: { x: 70, y: 40 }, p2: { x: 30, y: 40 } },
      { kind: "line", p1: { x: 30, y: 40 }, p2: { x: 30, y: 20 } },
      { kind: "line", p1: { x: 30, y: 20 }, p2: { x: 28, y: 20 } },
      { kind: "line", p1: { x: 28, y: 20 }, p2: { x: 28, y: 18 } },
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

  test("passes fly exactly the span, feathered: deepest axis shortened by offset, never north span", () => {
    const out = build(layer({}));
    const moves = out[0].moves as Obj[];
    const cut = moves.filter((m) => typeof m.z === "number" && m.z < 12);
    expect(cut.length).toBeGreaterThan(0);
    // No cut move on the sharp north/west/east remainder:
    // axis stays in the south band y<=18+(R+rb).
    for (const m of cut) {
      expect(m.y).toBeLessThanOrEqual(18 + 5.175 + 0.01);
      expect(m.x).toBeGreaterThanOrEqual(28 - 0.01);
      expect(m.x).toBeLessThanOrEqual(72 + 0.01);
    }
    const zs = cut.map((m) => m.z);
    expect(Math.min(...zs)).toBeCloseTo(12 - 2 - 6.35 / 2, 3);
    const deep = cut.filter((m) => Math.abs(m.z - (12 - 2 - 6.35 / 2)) < 1e-6);
    expect(deep.length).toBeGreaterThan(0);
    for (const m of deep) {
      expect(m.x).toBeGreaterThanOrEqual(28 + 5.175 - 0.01);
      expect(m.x).toBeLessThanOrEqual(72 - 5.175 + 0.01);
      expect(m.y).toBeCloseTo(18 + 5.175, 2);
    }
  });

  test("hostile partial record refuses by name: over-extended / wrong-R / short / neighbour", () => {
    expect(errorNameOf(() => build(layer({
      partial: { ...partial, span_length_mm: 60, endpoints_mm: [[20, 18], [80, 18]] },
    })))).toMatch(/roundover/);
    expect(errorNameOf(() => build(layer({ radius_mm: 3 })))).toMatch(/roundover/);
    expect(errorNameOf(() => build(layer({
      partial: {
        ...partial, span_length_mm: 8,
        endpoints_mm: [[46, 18], [54, 18]],
      },
    })))).toMatch(/roundover/);
    expect(errorNameOf(() => build(layer({}), {
      keepOuts: [{ name: "N", pts: [{ x: 50, y: 12 }] }],
    }))).toMatch(/roundover/);
    expect(errorNameOf(() => build(layer({}), {
      clamps: [{ id: "C1", x: 50, y: 12, w: 10, d: 10 }],
    }))).toMatch(/roundover/);
  });
});

describe("partial internal roundover e2e (plan -> toolpaths -> gcode -> sim)", () => {
  test(
    "partial pocket-top + partial hole-edge flown after pocket/drill before profile, sim clean; flag-off none",
    async () => {
      const step = steps.get("pocketPlusHolePartial")!;
      const run = async (name: string, cfg: Obj, toolpaths = true) => {
        const cfgPath = join(root, `${name}-config.json`);
        writeFileSync(cfgPath, JSON.stringify(cfg));
        const home = join(root, "home");
        mkdirSync(home, { recursive: true });
        const out = join(root, name);
        const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
        await cmdPlan(ctx, { step, out, mode: "full" });
        // Flag-off leg is plan-only: the base spurious
        // THROUGH_CUT opening destroys its tabs at
        // toolpaths (pre-existing base behaviour).
        if (toolpaths) await cmdToolpaths(ctx, { job_dir: out });
        const job = JSON.parse(readFileSync(join(out, "job.json"), "utf-8")) as Obj;
        return { out, job, ctx };
      };
      // Rest machining on (threshold 1 mm3): the rect
      // pocket's sharp corners are corner-rest residual,
      // not roundover extra.
      const base = { toolplan: { tool_change_seconds: 120, rest_machining: true, rest_threshold_mm3: 1 } };
      const on = await run("e2e-on", { ...base, ...FLY });
      const off = await run("e2e-off", base, false);

      const ros = on.job.layers.filter((l: Obj) => l.operation === "roundover");
      expect(ros.length).toBe(2);
      expect(ros.every((l: Obj) => l.est.roundover.partial)).toBe(true);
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
        `partial internal roundover e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
          `failed_probes ${sim.counts?.failed_probes} ` +
          `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
          `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3} ` +
          `error ${sim.validation?.parts?.[0]?.error}`,
      );
      expect(sim.ok).toBe(true);
      expect(sim.global.gouge_columns).toBe(0);
      expect(sim.counts.failed_probes).toBe(0);
      expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);
      expect(sim.validation.parts[0].extra_volume_mm3).toBeLessThan(80);

      expect(off.job.layers.some((l: Obj) => l.operation === "roundover")).toBe(false);
      expect(off.job.flags.some((f: string) => f.includes("roundover_detected"))).toBe(false);
      expect(existsSync(join(off.out, "job.json"))).toBe(true);
    },
    600_000,
  );
});
