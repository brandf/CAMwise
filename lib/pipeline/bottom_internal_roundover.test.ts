// v428bottominternalroundover — bottom pocket-rim /
// hole-edge modeled roundover flown side B (Round 19
// refill).
//
// Verify-first census on base v4 1c5f0276 (probe,
// TMPDIR=tmp-scratch, node_modules copied
// pocketrimpartialarc sibling, never bun install;
// raw-kernel fixtures, plate 100x60x12):
// - pocketRect (bottom pocket walls 30..70x20..40
//   ceiling Z6 depth6, bottom fillet R2 opening
//   28..72x18..42): PROFILE only, bottom pocket
//   censused 40x20 depth6, decision_needed/cnc_3d
//   post x9. Fly+ball6.35: measured (opening 44x24,
//   depth6, clearance20, 3 band census consumed) but
//   roundover_not_flown side-B/handheld-router — tool
//   and flip never priced, identical with radius-bit
//   R2/dia12.7 recorded and with no tool.
// - pocketCirc (wall R15, torus major17 minor2):
//   same not_flown, clearance 29.95.
// - hole (D10 thru, bottom torus R1.5 opening D13):
//   DRILL_D10_D10.50 blind + hand post off; fly:
//   drill corrected THRU, roundover_not_flown
//   side-B/hand. pocketPlusHole: both not_flown even
//   though the bottom pocket is censused flip work.
// - narrow (clearance5) / shallow (depth4) / small
//   hole (D5 clearance5): same generic side-B
//   not_flown, no groove/floor/opposite-wall naming.
// - R>depth (depth1.5 R2): roundover_ambiguous
//   no-wall-band-ownership (no depth naming), band
//   census pockets stand.
// - partial south: roundover_ambiguous partial-edge
//   already, band census stands. twoHoles R1.5/R2.5:
//   each measured, both not_flown, drills THRU.
// - bottom countersink cone: DRILL_D10_D9.00 +
//   drill_press post, fly adds nothing (control).
// - bottom outer R3 + bottom pocket: ROUNDOVER_
//   SIDE_B flown (control, unchanged).
//
// Slice shape (M2): same opt-in roundover config,
// default off byte-identical. Bottom internal ring
// measured from the bottom-face inner wire (existing
// measurement/corrections), emitted ROUNDOVER_POCKET_
// SIDE_B / ROUNDOVER_HOLE_SIDE_B (edge bottom_pocket_
// top / bottom_hole) only with a recorded ball-nose
// or radius bit priced like the outer routes (ball
// groove clears floor/opposite wall; form disc clears
// floor/opposite wall), flown only side B after the
// side-B pocket/drill and before the side-B profile,
// mirrored through the flip datum. No tool / groove
// collision: roundover_not_flown binding reason +
// remedy, post stands. Synthesis strips + names on
// no ready flip / no flown side-B work / registration
// hole in groove / tab band (router/hand remedy in
// flag, bottom precedent) — never side A, never
// guessed. Partial/mixed/BSpline/R>depth ambiguous.
// Countersink cone never double-flown. Generator
// refuses hostile record/floor/opposite/tab/
// neighbour/clamp by name; sim cross-flip bottom
// void inside the opening from measured record +
// plan tool, never moves; hostile wrong-radius
// record fails by name.
//
// E2E LEG: bottom pocket + bottom hole sheet ->
// plan -> guides -> toolpaths (roundovers side B
// after side-B pocket, before side-B profile, absent
// side A) -> gcode both setups verified -> sim ok
// gouge 0 failed_probes 0 side_b pass, post consumed;
// no-flip named; flag-off byte-identical layers;
// top internal + bottom outer controls unchanged
// (adjacent suites).
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/bottom_internal_roundover.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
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
const BOTH = {
  roundover: {
    fly: true, ball_dia_mm: 6.35,
    radius_bit_radius_mm: 2, radius_bit_dia_mm: 12.7,
  },
};

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "bottominternal-"));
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
  const plate = () => box(0, 0, 0, 100, 60, 12);
  const pocketBottom = (base: ShapeHandle, x0: number, y0: number, x1: number, y1: number, cz: number, R: number) => {
    let p = cut(base, box(x0, y0, -1, x1, y1, cz));
    const wedges: [ShapeHandle, ShapeHandle][] = [
      [box(x0 - R, y0 - R, -1, x1 + R, y0, R), cylX(R, x1 - x0 + 2 * R, x0 - R, y0 - R, R)],
      [box(x0 - R, y1, -1, x1 + R, y1 + R, R), cylX(R, x1 - x0 + 2 * R, x0 - R, y1 + R, R)],
      [box(x0 - R, y0 - R, -1, x0, y1 + R, R), cylY(R, y1 - y0 + 2 * R, x0 - R, y0 - R, R)],
      [box(x1, y0 - R, -1, x1 + R, y1 + R, R), cylY(R, y1 - y0 + 2 * R, x1 + R, y0 - R, R)],
    ];
    for (const [b, c] of wedges) p = cut(p, cut(b, c));
    for (const [cx, cy] of [[x0 - R, y0 - R], [x1 + R, y0 - R], [x0 - R, y1 + R], [x1 + R, y1 + R]] as const) {
      const cb = box(Math.min(cx, cx < x0 ? x0 : x1), Math.min(cy, cy < y0 ? y0 : y1), -1,
        Math.max(cx, cx < x0 ? x0 : x1), Math.max(cy, cy < y0 ? y0 : y1), R);
      p = cut(p, cut(cb, sphere(R, cx, cy, R)));
    }
    return p;
  };
  const holeBottom = (base: ShapeHandle, cx: number, cy: number, holeR: number, R: number) => {
    let p = cut(base, cylZ(holeR, 14, cx, cy, -1));
    const tor = raw.translate(raw.makeTorus(holeR + R, R), cx, cy, R);
    return cut(p, cut(cylZ(holeR + R, R + 1, cx, cy, -1), tor));
  };
  const circPocket = (base: ShapeHandle) => {
    const p = cut(base, cylZ(15, 7, 35, 30, -1));
    const tor = raw.translate(raw.makeTorus(17, 2), 35, 30, 2);
    return cut(p, cut(cylZ(17, 3, 35, 30, -1), tor));
  };
  const bottomRound = (W: number, D: number, T: number, R: number) => {
    const keep = fuseAll([
      box(R, R, -1, W - R, D - R, R),
      cylX(R, W - 2 * R, R, R, R), cylX(R, W - 2 * R, R, D - R, R),
      cylY(R, D - 2 * R, R, R, R), cylY(R, D - 2 * R, W - R, R, R),
      sphere(R, R, R, R), sphere(R, W - R, R, R),
      sphere(R, R, D - R, R), sphere(R, W - R, D - R, R),
    ]);
    return cut(box(0, 0, 0, W, D, T), cut(box(-1, -1, -1, W + 1, D + 1, R), keep));
  };
  const variants: Record<string, () => ShapeHandle> = {
    pocketRect: () => pocketBottom(plate(), 30, 20, 70, 40, 6, 2),
    pocketCirc: () => circPocket(plate()),
    hole: () => holeBottom(plate(), 50, 30, 5, 1.5),
    pocketPlusHole: () => holeBottom(circPocket(plate()), 80, 30, 5, 1.5),
    pocketNarrow: () => pocketBottom(plate(), 47.5, 20, 52.5, 40, 6, 2),
    pocketShallow: () => pocketBottom(plate(), 30, 20, 70, 40, 4, 2),
    pocketRgtDepth: () => pocketBottom(plate(), 30, 20, 70, 40, 1.5, 2),
    holeSmall: () => holeBottom(plate(), 50, 30, 2.5, 1.5),
    twoHoles: () => holeBottom(holeBottom(plate(), 30, 30, 5, 1.5), 70, 30, 6, 2.5),
    csinkBottom: () => {
      const p = cut(plate(), cylZ(5, 14, 50, 30, -1));
      return cut(p, raw.translate(raw.makeCone(8, 5, 3), 50, 30, 0));
    },
    partialSouth: () => {
      let p = cut(plate(), box(30, 20, -1, 70, 40, 6));
      p = cut(p, cut(box(28, 18, -1, 72, 20, 2), cylX(2, 44, 28, 18, 2)));
      p = cut(p, cut(box(28, 18, -1, 30, 20, 2), sphere(2, 28, 18, 2)));
      p = cut(p, cut(box(70, 18, -1, 72, 20, 2), sphere(2, 72, 18, 2)));
      return p;
    },
    bottomOuter: () => cut(bottomRound(100, 60, 12, 3), box(35, 20, -1, 65, 40, 4)),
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
    ["sheetBoth", "pocketPlusHole"], ["sheetHoleNoFlip", "hole"],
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

describe("bottom internal roundover detection (v428bottominternalroundover)", () => {
  test("default off: no layer, no roundover flag, post + census stand", async () => {
    const man = await classify("pocketRect");
    expect(roundLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("roundover_"))).toBe(false);
    expect(man.post_process.length).toBeGreaterThan(0);
    const hole = await classify("hole");
    expect(roundLayers(hole)).toEqual([]);
    expect(hole.flags.some((f) => f.includes("roundover_"))).toBe(false);
  }, 60_000);

  test("bottom pocket R2 + ball: SIDE_B layer measured, census pocket stands, post consumed", async () => {
    const man = await classify("pocketRect", FLY);
    const ros = roundLayers(man);
    expect(ros.length).toBe(1);
    expect(ros[0]!.layer).toContain("ROUNDOVER_POCKET");
    expect(ros[0]!.layer).toContain("SIDE_B");
    expect(ros[0]!.est.bbox_mm).toEqual([28, 18, 72, 42]);
    expect(ros[0]!.est.roundover.edge).toBe("bottom_pocket_top");
    expect(ros[0]!.est.roundover.radius_mm).toBeCloseTo(2, 3);
    expect(ros[0]!.est.roundover.depth_mm).toBeCloseTo(6, 3);
    expect(ros[0]!.est.roundover.clearance_mm).toBeCloseTo(20, 2);
    const flag = flagWith(man, "roundover_detected");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("bottom");
    expect(flag!.toLowerCase()).toContain("side-b");
    expect(man.post_process.length).toBe(0);
    const census = man.flags.filter((f) => f.includes("POCKET NOT FROM TOP"));
    expect(census.length).toBe(1);
    expect(census[0]).toContain("40.00x20.00");
  }, 60_000);

  test("bottom hole R1.5 + ball: SIDE_B layer, drill thru, post consumed", async () => {
    const man = await classify("hole", FLY);
    const ros = roundLayers(man);
    expect(ros.length).toBe(1);
    expect(ros[0]!.layer).toContain("ROUNDOVER_HOLE");
    expect(ros[0]!.layer).toContain("SIDE_B");
    expect(ros[0]!.est.bbox_mm).toEqual([43.5, 23.5, 56.5, 36.5]);
    expect(ros[0]!.est.roundover.edge).toBe("bottom_hole");
    expect(ros[0]!.est.roundover.through).toBe(true);
    expect(man.layers.map((l) => l.layer)).toContain("DRILL_D10.00_THRU");
    expect(man.post_process.some((p) => p.method === "hand")).toBe(false);
  }, 60_000);

  test("pocket + hole both measured; two holes each flown", async () => {
    const both = await classify("pocketPlusHole", FLY);
    expect(roundLayers(both).length).toBe(2);
    expect(roundLayers(both).map((r) => r.est.roundover.edge).sort())
      .toEqual(["bottom_hole", "bottom_pocket_top"]);
    const two = await classify("twoHoles", FLY);
    expect(roundLayers(two).length).toBe(2);
    expect(roundLayers(two).map((r) => r.est.roundover.radius_mm).sort())
      .toEqual([1.5, 2.5]);
  }, 60_000);

  test("radius-bit only flies pocket; both routes priced, faster form chosen named", async () => {
    const bit = await classify("pocketRect", BIT);
    const ros = roundLayers(bit);
    expect(ros.length).toBe(1);
    expect(ros[0]!.est.roundover.route).toBe("radius-bit");
    expect(ros[0]!.est.roundover.passes).toBe(1);
    expect(bit.post_process.length).toBe(0);
    const both = await classify("pocketRect", BOTH);
    const bro = roundLayers(both)[0]!;
    expect(bro.est.roundover.route).toBe("radius-bit");
    expect(bro.est.roundover.route_choice.ball_passes).toBeGreaterThan(1);
    expect(flagWith(both, "roundover_detected")!.toLowerCase()).toContain("radius-bit");
    // Shallow pocket depth4: ball groove reaches floor,
    // form tip R2 clears — bit flies where ball cannot.
    const shallowBit = await classify("pocketShallow", BIT);
    expect(roundLayers(shallowBit).length).toBe(1);
  }, 60_000);

  test("no tool: NOT FLOWN named with both remedies, post stands, corrections stand", async () => {
    const man = await classify("pocketPlusHole", { roundover: { fly: true } });
    expect(roundLayers(man)).toEqual([]);
    const flags = man.flags.filter((f) => f.includes("roundover_not_flown"));
    expect(flags.length).toBe(2);
    for (const f of flags) {
      expect(f.toLowerCase()).toContain("bottom");
      expect(f.toLowerCase()).toMatch(/ball/);
      expect(f.toLowerCase()).toMatch(/radius bit|radius-bit/);
    }
    expect(man.post_process.length).toBeGreaterThan(0);
    expect(man.layers.map((l) => l.layer)).toContain("DRILL_D10.00_THRU");
  }, 60_000);

  test("narrow / shallow / small hole: groove collision named not flown", async () => {
    const narrow = await classify("pocketNarrow", FLY);
    expect(roundLayers(narrow)).toEqual([]);
    expect(flagWith(narrow, "roundover_not_flown")!.toLowerCase())
      .toMatch(/narrow|opposite wall|groove/);
    const shallow = await classify("pocketShallow", FLY);
    expect(roundLayers(shallow)).toEqual([]);
    const sf = flagWith(shallow, "roundover_not_flown")!;
    expect(sf.toLowerCase()).toMatch(/floor|groove|depth/);
    expect(sf.toLowerCase()).toContain("smaller ball");
    const small = await classify("holeSmall", FLY);
    expect(roundLayers(small)).toEqual([]);
    expect(flagWith(small, "roundover_not_flown")!.toLowerCase())
      .toMatch(/narrow|opposite wall|groove/);
  }, 120_000);

  test("R past pocket depth: ambiguous named; partial span flies side B (v428bottompartialinternal)", async () => {
    const deep = await classify("pocketRgtDepth", FLY);
    expect(roundLayers(deep)).toEqual([]);
    const df = flagWith(deep, "roundover_ambiguous") ?? flagWith(deep, "roundover_not_flown");
    expect(df).toBeDefined();
    expect(df!.toLowerCase()).toMatch(/depth|wall band|floor/);
    const partial = await classify("partialSouth", FLY);
    const ros = roundLayers(partial);
    expect(ros.length).toBe(1);
    expect(ros[0]!.layer).toContain("SIDE_B");
    expect(ros[0]!.est.roundover.partial?.kind).toBe("straight");
    expect(partial.post_process.length).toBe(0);
  }, 60_000);

  test("bottom countersink cone control: never a roundover; bottom outer unchanged", async () => {
    const cs = await classify("csinkBottom", FLY);
    expect(roundLayers(cs)).toEqual([]);
    expect(cs.flags.some((f) => f.includes("roundover_"))).toBe(false);
    const outer = await classify("bottomOuter", FLY);
    const ros = roundLayers(outer);
    expect(ros.length).toBe(1);
    expect(ros[0]!.est.roundover.edge).toBe("bottom");
  }, 60_000);
});

describe("bottom internal roundover generator (direct)", () => {
  const priced = roundoverPassCount(2, 6.35, 0.01)!;
  const layer = (rec: Obj): Obj => ({
    layer: "ROUNDOVER_POCKET_SIDE_B_R2.00",
    operation: "roundover",
    start_depth: 0,
    cut_depth: 2 + 6.35 / 2,
    est: {
      roundover: {
        radius_mm: 2, ball_dia_mm: 6.35, scallop_mm: 0.01,
        passes: priced.passes, stepover_mm: priced.stepoverMm,
        contour_source: "bottom face inner wire (pocket opening)",
        tool_source: "config", edge: "bottom_pocket_top",
        depth_mm: 6, clearance_mm: 20,
        ...rec,
      },
    },
  });
  const loop: Obj = {
    layer: "ROUNDOVER_POCKET_SIDE_B_R2.00", closed: true,
    segs: [
      { kind: "line", p1: { x: 28, y: 18 }, p2: { x: 72, y: 18 } },
      { kind: "line", p1: { x: 72, y: 18 }, p2: { x: 72, y: 42 } },
      { kind: "line", p1: { x: 72, y: 42 }, p2: { x: 28, y: 42 } },
      { kind: "line", p1: { x: 28, y: 42 }, p2: { x: 28, y: 18 } },
    ],
  };
  const ball: Obj = {
    id: "BN6.35", kind: "ball-nose", dia_mm: 6.35,
    feed_mm_s: 10, plunge_mm_s: 5, spindle_rpm: 12000,
  };
  const bitTool: Obj = {
    id: "RB12.70R2.00", kind: "radius-bit", dia_mm: 12.7, radius_mm: 2,
    feed_mm_s: 10, plunge_mm_s: 5, spindle_rpm: 12000,
  };
  const part: Obj = { name: "P", top_z: 12 };
  const build = (l: Obj, tool: Obj = ball, ctx?: Obj) =>
    (buildRoundover as unknown as (...args: unknown[]) => Obj[])(
      l, {}, tool, part, 20, [loop], ctx);
  const errorNameOf = (fn: () => unknown): string => {
    try { fn(); } catch (e) { return ((e as Obj).code ?? (e as Obj).errorName) as string; }
    throw new Error("expected a named refusal, build succeeded");
  };

  test("ball passes offset inward from opening; radius-bit axis inward one pass", () => {
    const out = build(layer({}));
    const moves = out[0].moves as Obj[];
    const zs = moves.map((m) => m.z).filter((z) => typeof z === "number" && z < 20);
    expect(Math.min(...zs)).toBeCloseTo(12 - 2 - 6.35 / 2, 3);
    const deep = moves.filter((m) => typeof m.z === "number" && Math.abs(m.z - (12 - 2 - 6.35 / 2)) < 1e-6);
    expect(deep.some((m) => Math.abs(m.y - 23.175) < 0.01)).toBe(true);
    const bitLayer = layer({
      route: "radius-bit", ball_dia_mm: undefined,
      radius_bit: { radius_mm: 2, dia_mm: 12.7 },
      radius_tolerance_mm: 0.05, passes: 1, scallop_mm: 0, stepover_mm: 0,
    });
    const bitOut = build(bitLayer, bitTool);
    const bm = bitOut[0].moves as Obj[];
    // Axis locus inset dia/2=6.35 from opening 28..72x18..42.
    expect(bm.some((m) => Math.abs(m.y - 24.35) < 0.01)).toBe(true);
    expect(Math.min(...bm.map((m) => m.z).filter((z) => typeof z === "number" && z < 20)))
      .toBeCloseTo(10, 3);
  });

  test("hostile record / floor / opposite / tab / neighbour / clamp refuse by name", () => {
    expect(errorNameOf(() => build(layer({ depth_mm: 4 })))).toMatch(/roundover/);
    expect(errorNameOf(() => build(layer({ clearance_mm: 5 })))).toMatch(/roundover/);
    expect(errorNameOf(() => build(layer({ depth_mm: undefined })))).toMatch(/roundover/);
    expect(errorNameOf(() => build(layer({ edge: "bottom_sideways" })))).toMatch(/roundover/);
    expect(errorNameOf(() => build(layer({}), ball,
      { tabThicknessMm: 2, partThicknessMm: 12 }))).toMatch(/roundover_tab/);
    expect(errorNameOf(() => build(layer({}), ball,
      { keepOuts: [{ name: "PX", pts: [{ x: 24, y: 30 }] }] })))
      .toMatch(/roundover_neighbour/);
    expect(errorNameOf(() => build(layer({}), ball,
      { clamps: [{ id: "C1", x: 24, y: 30, w: 4, d: 4 }] })))
      .toMatch(/roundover_clamp/);
    const bitLayer = layer({
      route: "radius-bit", ball_dia_mm: undefined,
      radius_bit: { radius_mm: 3, dia_mm: 12.7 },
      radius_tolerance_mm: 0.05, passes: 1, scallop_mm: 0, stepover_mm: 0,
    });
    expect(errorNameOf(() => build(bitLayer,
      { ...bitTool, radius_mm: 3 }))).toMatch(/roundover/);
  });
});

describe("bottom internal synthesis hostile (unit)", () => {
  function synthetic(hole: [number, number], tabThickness: number) {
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
              contour_source: "bottom face inner wire (pocket opening)",
              tool_source: "config", edge: "bottom_pocket_top",
              depth_mm: 6, clearance_mm: 20,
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

  test("registration hole in groove annulus / tab band: stripped + named; clear flies", () => {
    // Opening bbox [48,38,92,62]; hole (50,50) sits in
    // the groove annulus inside the opening.
    const hit = synthetic([50, 50], 3);
    synthesizeSideB(hit.job as never, [hit.plan as never]);
    expect(hit.job.layers.some((l: Obj) => l.operation === "roundover")).toBe(false);
    const flag = hit.job.flags.find((f: string) => f.includes("roundover_not_flown"));
    expect(flag).toBeDefined();
    expect(flag).toContain("registration hole");
    expect(flag!.toLowerCase()).toMatch(/router|hand/);

    const tab = synthetic([5, 5], 2);
    synthesizeSideB(tab.job as never, [tab.plan as never]);
    expect(tab.job.layers.some((l: Obj) => l.operation === "roundover")).toBe(false);
    expect(tab.job.flags.some((f: string) =>
      f.includes("roundover_not_flown") && f.includes("tab"))).toBe(true);

    const ok = synthetic([5, 5], 3);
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
    expect(ok.job.flags.some((f: string) => f.includes("SIDE-B ROUNDOVER FLOWN"))).toBe(true);
  });
});

describe("bottom internal roundover e2e", () => {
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

  test("pocket + hole fly side B (form pocket + ball hole), gcode+sim clean; flag-off none", async () => {
    const { out, ctx } = await runJob("e2e-both", steps.get("sheetBoth")!, {
      toolplan: { tool_change_seconds: 120 }, ...BOTH,
    });
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const ros = job.layers.filter((l: Obj) => l.operation === "roundover");
    expect(ros.length).toBe(2);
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
      `bottom internal e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile wrong-radius record: sim fails by name", async () => {
    const { out, ctx } = await runJob("e2e-hostile", steps.get("sheetBoth")!, {
      toolplan: { tool_change_seconds: 120 }, ...FLY,
    });
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const ro = job.layers.find((l: Obj) => l.operation === "roundover");
    ro.est.roundover.radius_mm = 9;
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

  test("hostile no flip work: hole roundover stripped + named, no cut", async () => {
    const { out, ctx } = await runJob("e2e-noflip", steps.get("sheetHoleNoFlip")!, {
      toolplan: { tool_change_seconds: 120 }, ...FLY,
    });
    const job = readJob(out);
    const flag = (job.flags as string[]).find(
      (f) => f.includes("roundover_not_flown") && f.toLowerCase().includes("bottom"),
    );
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b|hand/);
    expect(job.layers.some((l: Obj) => l.operation === "roundover")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some((o: Obj) => o.operation === "roundover")).toBe(false);
  }, 900_000);
});
