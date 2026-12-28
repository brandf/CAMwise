// v428bottompartialinternal — bottom partial internal
// roundover flown side-B opt-in (Round 22 refill).
//
// Verify-first census on base v4 460b4478 (probe,
// TMPDIR=tmp-scratch, node_modules copied
// bottomcountersink sibling, never bun install;
// raw-kernel fixtures, plate 100x60x12):
// - pocketPartialSouth (bottom pocket walls
//   30..70x20..40 ceiling Z6, south fillet R2 opening
//   y18 span x28..72): PROFILE only, census main
//   pocket + 2 corner-ledge band pockets 2x2 depth2,
//   decision_needed fillet + cnc_3d sphere posts.
//   Fly+ball6.35: roundover_ambiguous "fillet face
//   area 138 mm2 does not ring the opening contour
//   (415 mm2) — partial-edge roundover ring, not
//   flown from side A; round over in the side-B setup
//   by hand router", bands/posts stand, no layer —
//   even though the bottom pocket is flip work.
// - pocketPartialArc (bottom circ pocket wall R15
//   centre (35,30) ceiling Z6, south torus R2 opening
//   R17): same ambiguous (155 vs 328 mm2), post stands.
// - holePartialArc (D10 thru, south torus R1.5 opening
//   R6.5): DRILL_THRU + hand post; fly: same ambiguous
//   (41 vs 92 mm2). pocketPlusHole: both ambiguous.
// - short span x45..55 / shallow depth4 / small hole
//   D5: same generic ambiguous, no short/groove/
//   narrow binding naming. mixed south R2 + north R3:
//   non-uniform ambiguous (already named). ledge
//   (south fillet x28..52 into east 45deg chamfer
//   plane): same generic ambiguous, no ledge naming.
// - no-tool / radius-bit-only: same ambiguous text,
//   no tool remedy naming.
//
// Slice shape (M2): same opt-in roundover config,
// default off byte-identical. A bottom partial
// pocket-rim / hole-edge span is measured from the
// solid (straight endpoints+normal or arc centre/
// contour+wall radii/start/end/sweep, terminations,
// depth/clearance) as the single span definition for
// classifier/generator/geometry/sim in both frames,
// emitted ROUNDOVER_POCKET_SIDE_B / ROUNDOVER_HOLE_
// SIDE_B with the partial record, ball-nose only
// (radius-bit feathering unproven — refused by name),
// flown side B only in a ready flip setup with flown
// side-B work, after side-B pocket/drill and before
// side-B profile, mirrored exactly the measured span
// feathered, sharp remainder uncut, post + band
// census consumed. No-flip / no flown side-B work /
// registration-hole-in-span-groove / tab collision
// strips + names with remedy, never side A; a hole by
// the sharp remainder is safe. Short/mixed/ledge/
// blend/narrow/no matching tool named
// roundover_not_flown/ambiguous with binding reason +
// remedy, never guessed, tool data never invented;
// countersink/chamfer/full bottom ring never
// double-flown. Hostile over-extended/wrong-R/
// wrongly-mirrored span records refuse/fail by name.
//
// E2E LEG: bottom partial pocket-arc + hole-arc sheet
// -> plan -> guides -> toolpaths (roundovers side B
// after side-B pocket, before side-B profile, absent
// side A) -> gcode both setups verified -> sim ok
// gouge 0 failed_probes 0 side_b pass, post consumed,
// sharp remainder uncut; no-flip stripped + named;
// flag-off none; full bottom ring control unchanged.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/bottom_partial_internal_roundover.test.ts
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
import { createKernel, type Kernel, type ShapeHandle } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep, type PartManifest } from "./classify.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import { resolveConfig } from "../model/config-validate.ts";
import { roundoverPassCount } from "../model/job.ts";
import {
  cmdGcode, cmdGuides, cmdPlan, cmdSim, cmdToolpaths, type CmdCtx,
} from "../app/commands.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";
import { buildRoundover } from "../execution/toolpaths.ts";
import { synthesizeSideB } from "./side_b.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const FIXTURE = join(REPO, "lib", "pipeline", "testdata", "guides-fixture");
type Obj = Record<string, any>;

let root = "";
let home = "";
const steps = new Map<string, string>();
let kernel: Kernel;
const teardown = createKernelTeardown();

const FLY = { roundover: { fly: true, ball_dia_mm: 6.35 } };
const BIT = {
  roundover: { fly: true, radius_bit_radius_mm: 2, radius_bit_dia_mm: 12.7 },
};

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "bottompartialinternal-"));
  home = join(root, "home");
  mkdirSync(home, { recursive: true });
  for (const f of ["machine.json", "clamps.json"]) {
    copyFileSync(join(FIXTURE, f), join(home, f));
  }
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
  // Bottom south fillet R on pocket south wall y=20,
  // span x0..x1 on the opening (sphere corner wedges).
  const southFillet = (p: ShapeHandle, x0: number, x1: number, R = 2) => {
    let q = cut(p, cut(box(x0, 20 - R, -1, x1, 20, R),
      cylX(R, x1 - x0, x0, 20 - R, R)));
    q = cut(q, cut(box(x0, 20 - R, -1, x0 + R, 20, R),
      sphere(R, x0, 20 - R, R)));
    q = cut(q, cut(box(x1 - R, 20 - R, -1, x1, 20, R),
      sphere(R, x1, 20 - R, R)));
    return q;
  };
  // South-half torus fillet wedge at the bottom face
  // (flat radial terminations at y=cy).
  const torusSouthBottom = (cx: number, cy: number, wallR: number, R: number) => {
    const tor = raw.translate(raw.makeTorus(wallR + R, R), cx, cy, R);
    let w = cut(cylZ(wallR + R, R + 1, cx, cy, -1), tor);
    w = cut(w, box(cx - wallR - R - 1, cy, -1,
      cx + wallR + R + 1, cy + wallR + R + 1, R + 1));
    return w;
  };
  const variants: Record<string, () => ShapeHandle> = {
    pocketPartialSouth: () =>
      southFillet(cut(plate(), box(30, 20, -1, 70, 40, 6)), 28, 72),
    pocketPartialArc: () =>
      cut(cut(plate(), cylZ(15, 7, 35, 30, -1)), torusSouthBottom(35, 30, 15, 2)),
    holePartialArc: () =>
      cut(cut(plate(), cylZ(5, 14, 50, 30, -1)), torusSouthBottom(50, 30, 5, 1.5)),
    pocketPlusHolePartial: () => {
      const p = cut(cut(plate(), cylZ(15, 7, 35, 30, -1)), torusSouthBottom(35, 30, 15, 2));
      return cut(cut(p, cylZ(5, 14, 80, 30, -1)), torusSouthBottom(80, 30, 5, 1.5));
    },
    pocketPartialShort: () =>
      southFillet(cut(plate(), box(30, 20, -1, 70, 40, 6)), 45, 55),
    pocketPartialMixed: () => {
      let p = southFillet(cut(plate(), box(30, 20, -1, 70, 40, 6)), 28, 72);
      p = cut(p, cut(box(27, 40, -1, 73, 43, 3), cylX(3, 46, 27, 43, 3)));
      return p;
    },
    pocketPartialShallow: () =>
      southFillet(cut(plate(), box(30, 20, -1, 70, 40, 4)), 28, 72),
    holePartialSmall: () =>
      cut(cut(plate(), cylZ(2.5, 14, 50, 30, -1)), torusSouthBottom(50, 30, 2.5, 1.5)),
    pocketPartialLedge: () => {
      const p = southFillet(cut(plate(), box(30, 20, -1, 70, 40, 6)), 28, 52);
      // East termination into a 45deg chamfer plane
      // (y18,z0)-(y20,z2): ledge/blend band face.
      const wedge = raw.rotate(box(52, 18, -4, 70, 22, 0),
        { point: { x: 0, y: 18, z: 0 }, direction: { x: 1, y: 0, z: 0 } },
        Math.PI / 4);
      return cut(p, wedge);
    },
    fullPocketCirc: () => {
      const p = cut(plate(), cylZ(15, 7, 35, 30, -1));
      const tor = raw.translate(raw.makeTorus(17, 2), 35, 30, 2);
      return cut(p, cut(cylZ(17, 3, 35, 30, -1), tor));
    },
    csinkBottom: () => {
      const p = cut(plate(), cylZ(5, 14, 50, 30, -1));
      return cut(p, raw.translate(raw.makeCone(8, 5, 3), 50, 30, 0));
    },
    plain: () => box(0, 0, 0, 50, 40, 12),
  };
  for (const [name, build] of Object.entries(variants)) {
    const step = join(root, `${name}.step`);
    writeFileSync(step, raw.exportStep(build()));
    steps.set(name, step);
  }
  const load = (p: string) => {
    const bytes = readFileSync(p);
    return kernel.importStep(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    );
  };
  for (const [sheet, part] of [
    ["sheetBoth", "pocketPlusHolePartial"],
    ["sheetHoleNoFlip", "holePartialArc"],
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
async function classify(name: string, configFile?: Obj): Promise<PartManifest> {
  const dir = join(root, `cls-${name}-${clsSeq++}`);
  mkdirSync(dir, { recursive: true });
  const res = await teardown.track(
    classifyStep(
      kernel, steps.get(name)!,
      resolveConfig({ configFile: configFile as never }),
      jobDirFromPath(dir), { mode: "check" },
    ),
  );
  return res.parts[0]!;
}
const roundLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "roundover") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));

describe("bottom partial internal roundover detection (v428bottompartialinternal)", () => {
  test("default off: no layer, no roundover flag, post + band census stand", async () => {
    const man = await classify("pocketPartialSouth");
    expect(roundLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("roundover_"))).toBe(false);
    expect(man.post_process.length).toBeGreaterThan(0);
    expect((man.bottom_features ?? []).length).toBe(3);
    const hole = await classify("holePartialArc");
    expect(roundLayers(hole)).toEqual([]);
    expect(hole.flags.some((f) => f.includes("roundover_"))).toBe(false);
  }, 60_000);

  test("bottom pocket straight span: SIDE_B layer measured, bands+post consumed", async () => {
    const man = await classify("pocketPartialSouth", FLY);
    const ros = roundLayers(man);
    expect(ros.length).toBe(1);
    expect(ros[0]!.layer).toContain("ROUNDOVER_POCKET");
    expect(ros[0]!.layer).toContain("SIDE_B");
    expect(ros[0]!.est.roundover.edge).toBe("bottom_pocket_top");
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
    const flag = flagWith(man, "roundover_detected");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("bottom");
    expect(flag!.toLowerCase()).toContain("partial");
    expect(flag!.toLowerCase()).toContain("side-b");
    expect(man.post_process.length).toBe(0);
    const census = man.flags.filter((f) => f.includes("POCKET NOT FROM TOP"));
    expect(census.length).toBe(1);
    expect(census[0]).toContain("40.00x20.00");
    expect((man.bottom_features ?? []).length).toBe(1);
  }, 60_000);

  test("bottom pocket arc span: centre/radii/sweep recorded, post consumed", async () => {
    const man = await classify("pocketPartialArc", FLY);
    const ros = roundLayers(man);
    expect(ros.length).toBe(1);
    expect(ros[0]!.layer).toContain("SIDE_B");
    expect(ros[0]!.est.roundover.edge).toBe("bottom_pocket_top");
    const partial = ros[0]!.est.roundover.partial;
    expect(partial.kind).toBe("arc");
    expect(partial.centre_mm).toEqual([35, 30]);
    expect(partial.contour_radius_mm).toBeCloseTo(17, 3);
    expect(partial.wall_radius_mm).toBeCloseTo(15, 3);
    expect(partial.sweep_deg).toBeCloseTo(180, 1);
    expect(partial.span_length_mm).toBeCloseTo(Math.PI * 17, 1);
    expect(partial.termination).toEqual(["flat", "flat"]);
    expect(ros[0]!.est.roundover.depth_mm).toBeCloseTo(6, 3);
    expect(ros[0]!.est.roundover.clearance_mm).toBeCloseTo(30, 2);
    expect(man.post_process.length).toBe(0);
  }, 60_000);

  test("bottom hole arc span: SIDE_B layer, drill thru, post consumed", async () => {
    const man = await classify("holePartialArc", FLY);
    const ros = roundLayers(man);
    expect(ros.length).toBe(1);
    expect(ros[0]!.layer).toContain("ROUNDOVER_HOLE");
    expect(ros[0]!.layer).toContain("SIDE_B");
    expect(ros[0]!.est.roundover.edge).toBe("bottom_hole");
    expect(ros[0]!.est.roundover.radius_mm).toBeCloseTo(1.5, 3);
    const partial = ros[0]!.est.roundover.partial;
    expect(partial.kind).toBe("arc");
    expect(partial.centre_mm).toEqual([50, 30]);
    expect(partial.contour_radius_mm).toBeCloseTo(6.5, 3);
    expect(partial.wall_radius_mm).toBeCloseTo(5, 3);
    expect(partial.sweep_deg).toBeCloseTo(180, 1);
    expect(ros[0]!.est.roundover.through).toBe(true);
    expect(man.layers.map((l) => l.layer)).toContain("DRILL_D10.00_THRU");
    expect(man.post_process.some((p) => p.method === "hand")).toBe(false);
    const flag = flagWith(man, "roundover_detected");
    expect(flag!.toLowerCase()).toContain("bottom");
    expect(flag!.toLowerCase()).toContain("partial");
  }, 60_000);

  test("pocket + hole partial spans both measured", async () => {
    const both = await classify("pocketPlusHolePartial", FLY);
    expect(roundLayers(both).length).toBe(2);
    expect(roundLayers(both).map((r) => r.est.roundover.edge).sort())
      .toEqual(["bottom_hole", "bottom_pocket_top"]);
    expect(roundLayers(both).every((r) => r.est.roundover.partial)).toBe(true);
    expect(both.post_process.length).toBe(0);
  }, 60_000);

  test("no tool / radius-bit only: NOT FLOWN named ball-only, post stands", async () => {
    const man = await classify("pocketPartialSouth", { roundover: { fly: true } });
    expect(roundLayers(man)).toEqual([]);
    const flag = flagWith(man, "roundover_not_flown");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("bottom");
    expect(flag!.toLowerCase()).toContain("partial");
    expect(flag!.toLowerCase()).toMatch(/ball/);
    expect(man.post_process.length).toBeGreaterThan(0);
    expect((man.bottom_features ?? []).length).toBe(1);
    const bit = await classify("pocketPartialSouth", BIT);
    expect(roundLayers(bit)).toEqual([]);
    const bf = flagWith(bit, "roundover_not_flown");
    expect(bf).toBeDefined();
    expect(bf!.toLowerCase()).toMatch(/radius bit|radius-bit/);
    expect(bf!.toLowerCase()).toMatch(/ball/);
    expect(bit.post_process.length).toBeGreaterThan(0);
  }, 60_000);

  test("short / shallow / small hole: named not flown with binding reason", async () => {
    const short = await classify("pocketPartialShort", FLY);
    expect(roundLayers(short)).toEqual([]);
    const sf = flagWith(short, "roundover_not_flown") ??
      flagWith(short, "roundover_ambiguous");
    expect(sf).toBeDefined();
    expect(sf!.toLowerCase()).toMatch(/short|feather/);
    expect(short.post_process.length).toBeGreaterThan(0);

    const shallow = await classify("pocketPartialShallow", FLY);
    expect(roundLayers(shallow)).toEqual([]);
    const hf = flagWith(shallow, "roundover_not_flown");
    expect(hf).toBeDefined();
    expect(hf!.toLowerCase()).toMatch(/floor|groove|depth/);
    expect(hf!.toLowerCase()).toContain("smaller ball");

    const small = await classify("holePartialSmall", FLY);
    expect(roundLayers(small)).toEqual([]);
    const nf = flagWith(small, "roundover_not_flown");
    expect(nf).toBeDefined();
    expect(nf!.toLowerCase()).toMatch(/narrow|opposite wall|groove/);
  }, 120_000);

  test("mixed radii / ledge termination: ambiguous named, no layer guessed", async () => {
    const mixed = await classify("pocketPartialMixed", FLY);
    expect(roundLayers(mixed)).toEqual([]);
    const mf = flagWith(mixed, "roundover_ambiguous");
    expect(mf).toBeDefined();
    expect(mf!.toLowerCase()).toMatch(/non-uniform|mixed|radii/);
    const ledge = await classify("pocketPartialLedge", FLY);
    expect(roundLayers(ledge)).toEqual([]);
    const lf = flagWith(ledge, "roundover_ambiguous") ??
      flagWith(ledge, "roundover_not_flown");
    expect(lf).toBeDefined();
    expect(lf!.toLowerCase()).toMatch(/ledge|blend|draft|termination/);
    expect(ledge.post_process.length).toBeGreaterThan(0);
  }, 60_000);

  test("full bottom ring + countersink controls: never partial, never double-flown", async () => {
    const full = await classify("fullPocketCirc", FLY);
    const ros = roundLayers(full);
    expect(ros.length).toBe(1);
    expect(ros[0]!.est.roundover.edge).toBe("bottom_pocket_top");
    expect(ros[0]!.est.roundover.partial).toBeUndefined();
    const cs = await classify("csinkBottom", FLY);
    expect(roundLayers(cs)).toEqual([]);
    expect(cs.flags.some((f) => f.includes("roundover_"))).toBe(false);
  }, 60_000);
});

describe("bottom partial internal roundover generator (direct)", () => {
  const priced = roundoverPassCount(2, 6.35, 0.01)!;
  const partial = {
    kind: "straight", span_length_mm: 44,
    endpoints_mm: [[28, 18], [72, 18]], normal_mm: [0, 1],
    termination: ["corner", "corner"],
  };
  const layer = (rec: Obj): Obj => ({
    layer: "ROUNDOVER_POCKET_SIDE_B_R2.00",
    operation: "roundover",
    start_depth: 0,
    cut_depth: 2 + 6.35 / 2,
    est: {
      roundover: {
        radius_mm: 2, ball_dia_mm: 6.35, scallop_mm: 0.01,
        passes: priced.passes, stepover_mm: priced.stepoverMm,
        contour_source: "partial straight bottom pocket-top span measured from the solid",
        tool_source: "config", edge: "bottom_pocket_top",
        depth_mm: 6, clearance_mm: 20, partial,
        ...rec,
      },
    },
  });
  const loop: Obj = {
    layer: "ROUNDOVER_POCKET_SIDE_B_R2.00", closed: true,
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

  test("passes fly exactly the span feathered; neighbour by sharp remainder safe", () => {
    const out = build(layer({}), {
      keepOuts: [{ name: "N", pts: [{ x: 50, y: 46 }] }],
    });
    const moves = out[0].moves as Obj[];
    const cut = moves.filter((m) => typeof m.z === "number" && m.z < 12);
    expect(cut.length).toBeGreaterThan(0);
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

  test("hostile record refuses by name: over-extended / wrongly-mirrored / wrong-R / short / neighbour / clamp / tab", () => {
    expect(errorNameOf(() => build(layer({
      partial: { ...partial, span_length_mm: 60, endpoints_mm: [[20, 18], [80, 18]] },
    })))).toMatch(/roundover/);
    // Wrongly-mirrored span: the north sharp remainder
    // recorded as the span — off the opening contour
    // span / normal into the remainder, never flown.
    expect(errorNameOf(() => build(layer({
      partial: {
        ...partial, endpoints_mm: [[72, 40], [28, 40]], normal_mm: [0, -1],
      },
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
    }))).toMatch(/roundover_neighbour/);
    expect(errorNameOf(() => build(layer({}), {
      clamps: [{ id: "C1", x: 50, y: 12, w: 10, d: 10 }],
    }))).toMatch(/roundover_clamp/);
    expect(errorNameOf(() => build(layer({}), {
      tabThicknessMm: 2, partThicknessMm: 12,
    }))).toMatch(/roundover_tab/);
  });
});

describe("bottom partial internal synthesis hostile (unit)", () => {
  function synthetic(hole: [number, number], tabThickness: number, spanRec?: Obj) {
    const priced = roundoverPassCount(2, 6.35, 0.01)!;
    const job: Obj = {
      layers: [
        {
          layer: "P01__PROFILE_THRU", part: "P01", operation: "profile",
          start_depth: 0, cut_depth: 12, segment_count: 4, est: {},
        },
        {
          layer: "P01__ROUNDOVER_POCKET_SIDE_B_R2.00",
          part: "P01", operation: "roundover",
          start_depth: 0, cut_depth: 5.175, segment_count: 4,
          est: {
            bbox_mm: [48, 38, 92, 62],
            roundover: {
              radius_mm: 2, ball_dia_mm: 6.35, scallop_mm: 0.01,
              passes: priced.passes, stepover_mm: priced.stepoverMm,
              contour_source: "partial straight bottom pocket-top span measured from the solid",
              tool_source: "config", edge: "bottom_pocket_top",
              depth_mm: 6, clearance_mm: 20,
              partial: spanRec ?? {
                kind: "straight", span_length_mm: 44,
                endpoints_mm: [[48, 38], [92, 38]], normal_mm: [0, 1],
                termination: ["corner", "corner"],
              },
            },
          },
        },
      ],
      parts: [{
        name: "P01",
        bottom_features: [{
          type: "pocket", side: "bottom",
          footprint_mm: [50, 40, 90, 60], depth_mm: 6,
          floor_z_mm: 6, area_mm2: 800,
        }],
      }],
      layout: [{ name: "P01", sheet: 0 }],
      flags: [],
      flip_registration: {
        sheets: [{
          sheet: 0, status: "ready", thickness_mm: 12,
          registration_holes: [
            { x_mm: hole[0], y_mm: hole[1], diameter_mm: 6 },
            { x_mm: 220, y_mm: 120, diameter_mm: 6 },
          ],
        }],
      },
    };
    const plan: Obj = {
      tools: [{
        id: "EM6.35", kind: "endmill", dia_mm: 6.35, name: "EM",
        feed_mm_s: 20, plunge_mm_s: 5, spindle_rpm: 20000,
        stepdown_mm: 3, stepover_mm: 2.54, tool_number: 1,
      }, {
        id: "BN6.35", kind: "ball-nose", dia_mm: 6.35,
        name: "BN", feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
        stepdown_mm: 3, stepover_mm: 5, tool_number: 2,
      }],
      layers: [
        {
          layer: job.layers[1].layer, operation: "roundover", kind: "ball-nose",
          tool_id: "BN6.35", seconds: 10, allowance_mm: 0,
          overcut_mm_per_side: 0, tabs: null, note: "",
        },
        {
          layer: "P01__PROFILE_THRU", operation: "profile", kind: "endmill",
          tool_id: "EM6.35", seconds: 60, allowance_mm: 0,
          overcut_mm_per_side: 0,
          tabs: { count: 4, length_mm: 10, thickness_mm: tabThickness }, note: "",
        },
      ],
      cutting_seconds: 70, tool_changes: 1, change_seconds: 300,
      tool_change_seconds: 300,
    };
    return { job, plan };
  }

  test("registration hole in span groove / tab / hostile span: stripped + named; sharp-remainder hole flies", () => {
    // Hole (70,34) sits 4 mm south of the span, inside
    // the ball groove reach from the span.
    const hit = synthetic([70, 34], 3);
    synthesizeSideB(hit.job as never, [hit.plan as never]);
    expect(hit.job.layers.some((l: Obj) => l.operation === "roundover")).toBe(false);
    const flag = hit.job.flags.find((f: string) => f.includes("roundover_not_flown"));
    expect(flag).toBeDefined();
    expect(flag).toContain("registration hole");
    expect(flag!.toLowerCase()).toContain("partial");
    expect(flag!.toLowerCase()).toMatch(/router|hand/);

    const tab = synthetic([5, 5], 2);
    synthesizeSideB(tab.job as never, [tab.plan as never]);
    expect(tab.job.layers.some((l: Obj) => l.operation === "roundover")).toBe(false);
    expect(tab.job.flags.some((f: string) =>
      f.includes("roundover_not_flown") && f.includes("tab"))).toBe(true);

    const hostile = synthetic([5, 5], 3, {
      kind: "straight", span_length_mm: 60,
      endpoints_mm: [[40, 38], [100, 38]], normal_mm: [0, 1],
      termination: ["corner", "corner"],
    });
    // span_length matches endpoints but feather/record
    // is over-extended past the opening bbox: synthesis
    // validates the record structurally; over-extension
    // past the contour is the generator/geometry leg.
    // A structurally hostile record strips here:
    const hostile2 = synthetic([5, 5], 3, {
      kind: "straight", span_length_mm: 44,
      endpoints_mm: [[40, 38], [100, 38]], normal_mm: [0, 1],
      termination: ["corner", "corner"],
    });
    synthesizeSideB(hostile2.job as never, [hostile2.plan as never]);
    expect(hostile2.job.layers.some((l: Obj) => l.operation === "roundover")).toBe(false);
    expect(hostile2.job.flags.some((f: string) =>
      f.includes("roundover_not_flown") && /partial|span/.test(f))).toBe(true);
    void hostile;

    // Hole (70,66) by the sharp north remainder: far
    // from the measured span, the span flies side B
    // after the side-B pocket, before the profile.
    const ok = synthetic([70, 66], 3);
    synthesizeSideB(ok.job as never, [ok.plan as never]);
    const planRo = ok.plan.layers.find((l: Obj) => l.operation === "roundover");
    expect(planRo).toBeDefined();
    expect(planRo.side).toBe("B");
    const profIdx = ok.plan.layers.findIndex((l: Obj) => l.operation === "profile");
    const pocketIdx = ok.plan.layers.findIndex(
      (l: Obj) => l.layer.includes("SIDE_B_POCKET"));
    expect(pocketIdx).toBeGreaterThanOrEqual(0);
    expect(ok.plan.layers.indexOf(planRo)).toBeGreaterThan(pocketIdx);
    expect(ok.plan.layers.indexOf(planRo)).toBeLessThan(profIdx);
    const flownFlag = ok.job.flags.find((f: string) =>
      f.includes("SIDE-B ROUNDOVER FLOWN"));
    expect(flownFlag).toBeDefined();
    expect(flownFlag!.toLowerCase()).toContain("partial");
  });
});

describe("bottom partial internal roundover e2e", () => {
  async function runJob(name: string, step: string, cfg: Obj) {
    const cfgPath = join(root, `${name}-config.json`);
    writeFileSync(cfgPath, JSON.stringify(cfg));
    const out = join(root, name);
    const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
    await cmdPlan(ctx, { step, out, mode: "full", material: "215x125x12" });
    return { out, ctx };
  }
  const readJob = (dir: string) =>
    JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;

  test("pocket-arc + hole-arc partial spans fly side B, gcode+sim clean; flag-off none", async () => {
    const { out, ctx } = await runJob("e2e-both", steps.get("sheetBoth")!, {
      toolplan: { tool_change_seconds: 120 }, ...FLY,
    });
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const ros = job.layers.filter((l: Obj) => l.operation === "roundover");
    expect(ros.length).toBe(2);
    expect(ros.every((l: Obj) => l.est.roundover.partial)).toBe(true);
    const chosen = job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen);
    const planRos = chosen.layers.filter((l: Obj) => l.operation === "roundover");
    expect(planRos.length).toBe(2);
    for (const p of planRos) expect(p.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const roOps = ops.filter((o) => o.operation === "roundover");
    expect(roOps.length).toBe(2);
    for (const o of roOps) {
      expect(o.side).toBe("B");
      expect(o.moves.length).toBeGreaterThan(0);
      expect(o.z_top_mm).toBeCloseTo(12, 3);
    }
    const pocketIdx = ops.findIndex(
      (o) => o.operation === "pocket" && o.side === "B");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planRos[0].layer.split("__")[0]));
    expect(pocketIdx).toBeGreaterThanOrEqual(0);
    for (const o of roOps) {
      expect(ops.indexOf(o)).toBeGreaterThan(pocketIdx);
      expect(ops.indexOf(o)).toBeLessThan(profIdx);
    }
    expect((job.parts as Obj[]).flatMap((pt) => pt.post_process ?? []).length).toBe(0);
    expect(job.flags.some((f: string) =>
      f.includes("roundover_not_flown"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    const sideB = gcodeFiles.find((f) => f.includes("side-b"))!;
    const sideA = gcodeFiles.find((f) => f.includes("side-a"))!;
    expect(sideB).toBeDefined();
    expect(readFileSync(join(out, "gcode", sideB), "utf-8")).toContain("BN6.35");
    expect(readFileSync(join(out, "gcode", sideA), "utf-8")).not.toContain("BN6.35");
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `bottom partial internal e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} side_b ${(sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict} ` +
      `extra ${sim.validation?.parts?.map((p: Obj) => p.extra_volume_mm3).join("/")} ` +
      `oopsie ${sim.validation?.parts?.map((p: Obj) => p.oopsie_volume_mm3).join("/")}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect((sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict).toBe("pass");

    const off = await runJob("e2e-off", steps.get("sheetBoth")!, {
      toolplan: { tool_change_seconds: 120 },
    });
    const offJob = readJob(off.out);
    expect(offJob.layers.some((l: Obj) => l.operation === "roundover")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("roundover_"))).toBe(false);
    expect(existsSync(join(off.out, "job.json"))).toBe(true);
  }, 900_000);

  test("hostile wrongly-mirrored span record: sim fails by name", async () => {
    const { out, ctx } = await runJob("e2e-hostile", steps.get("sheetBoth")!, {
      toolplan: { tool_change_seconds: 120 }, ...FLY,
    });
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const ro = job.layers.find((l: Obj) =>
      l.operation === "roundover" && l.est.roundover.partial?.kind === "arc");
    const span = ro.est.roundover.partial;
    // Mirror the arc to the sharp remainder: flipping
    // the sweep direction alone sweeps the same
    // endpoints through the sharp north remainder. The
    // record stays structurally valid but leaves the
    // opening contour — never excused, fails by name.
    span.ccw = !span.ccw;
    writeFileSync(join(out, "job.json"), JSON.stringify(job));
    let message = "";
    try {
      await cmdSim(ctx, { job_dir: out, verify: true });
      const sim = simVerifyEnvelope(out) as Obj;
      message = JSON.stringify(sim);
      expect(sim.ok).toBe(false);
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    expect(message).toMatch(/roundover_record_missing|roundover.*record/);
  }, 900_000);

  test("hostile no flip work: hole partial roundover stripped + named, no cut", async () => {
    const { out, ctx } = await runJob("e2e-noflip", steps.get("sheetHoleNoFlip")!, {
      toolplan: { tool_change_seconds: 120 }, ...FLY,
    });
    const job = readJob(out);
    const flag = (job.flags as string[]).find(
      (f) => f.includes("roundover_not_flown") && f.toLowerCase().includes("bottom"),
    );
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("partial");
    expect(flag!.toLowerCase()).toMatch(/flip|side-b|hand/);
    expect(job.layers.some((l: Obj) => l.operation === "roundover")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some((o: Obj) => o.operation === "roundover")).toBe(false);
  }, 900_000);
});
