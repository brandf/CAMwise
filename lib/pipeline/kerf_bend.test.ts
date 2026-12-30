// v428kerfbend — kerf-bend living hinge
// flown/measured (Round 51 refill).
//
// Verify-first on base v4 4e451cea (probe, TMPDIR=
// tmp-scratch, node_modules copied sibling, never bun
// install; panel 180x140x18, seven blind oblong slots
// 110x6, centres (90,34..106) pitch 12, land 6, depth
// 15, remaining skin 3):
// - top: POCKET_D15.00 + PROFILE_THRU generic, slot
//   count/pitch/land/skin/bendability unnamed (partial-
//   cylinder + through-merged flags only).
// - bottom (slots open on the bottom face, skin on
//   top): PROFILE_THRU only, POCKET NOT FROM TOP flags.
// - kerfbend config key: unknown-key refusal.
// A uniform repeated blind oblong slot array (>=5
// equal capsules, axis-aligned, uniform pitch, depth
// leaving a thin measured skin) is kerf-bend living
// hinge territory, distinct from a vent array (through
// slots, skin severed), a fold V-groove (single V),
// a dado/plain pocket/slot (single/few/rectangular).
// Not already flown+skin measured, so no pivot.
//
// Slice shape (M2): opt-in ONLY (config
// kerfbend.fly=true, default off byte-identical).
// Classifier measures centres/length/width/depth/
// thickness/skin/pitch/dev/alignment/land/edge land
// from the solid; bend clearance/strain measured
// against recorded bend radius+angle, else named
// unmeasured. Pattern flown before profile only with
// a recorded config/crib endmill no wider than the
// slot (tool data never invented, ball-nose/wider
// refused). Bottom pattern side-B only in a ready
// flip mirrored; no-flip strip+name, never side A.
// Ambiguous/partial/no-tool/mismatch/neighbour/clamp/
// hostile refused by name binding+remedy, census
// stands; plain pocket/slot/ventslot/foldvgroove/dado
// controls unchanged, never double-flown. Sim declares
// exactly the validated blind capsule volumes; hostile
// record fails by name generator+sim; undeclared
// overcut gouge/oopsie (skin severed).
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/kerf_bend.test.ts
//
// v430heavysuitej1: crib/hostile-classify/controls/
// e2e/hostile legs chunked to kerf_bend_crib,
// kerf_bend_hostile_classify_a-c, kerf_bend_controls,
// kerf_bend_e2e_top/bottom, kerf_bend_hostile_a-d
// (full-pass J1, each file solo <900 s); this file
// keeps config/default/opt-in/two/bottom detection.
// Census in lib/app/fullpass_h3_env.test.ts.
import {
  describe, test, expect, beforeAll, afterAll, afterEach,
} from "bun:test";
// fullpass_h3_env_gc (v430heavysuitej1): e2e legs run
// back to back in one bun process and peak RSS grows leg
// over leg; force a full GC between tests so each leg
// starts from a collected heap. Assertions unchanged.
afterEach(() => { Bun.gc(true); });


import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, rmSync, writeFileSync,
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
const YS = [34, 46, 58, 70, 82, 94, 106];

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "kerfbend-"));
  home = join(root, "home");
  mkdirSync(home, { recursive: true });
  for (const f of ["machine.json", "clamps.json"]) {
    copyFileSync(join(FIXTURE, f), join(home, f));
  }
  kernel = await createKernel();
  const raw: Obj = kernel.raw as Obj;
  const box = (
    x0: number, y0: number, z0: number,
    x1: number, y1: number, z1: number,
  ) => raw.makeBoxFromCorners({ x: x0, y: y0, z: z0 }, { x: x1, y: y1, z: z1 });
  const solid = (s: ShapeHandle) =>
    raw.getSubShapes(s, "solid")[0] as ShapeHandle;
  const cut = (a: ShapeHandle, b: ShapeHandle) => solid(raw.cut(a, b));
  const plate = () => box(0, 0, 0, 180, 140, 18);
  const cylZ = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const cutAll = (cutters: ShapeHandle[], base?: ShapeHandle) => {
    let p = base ?? plate();
    for (const c of cutters) p = cut(p, c);
    return p;
  };
  // Blind oblong slot: length L, width W, centre
  // (cx,cy), long axis x. Default top blind depth 15
  // (skin 3); bottom blind opens downward; thru severs.
  const slot = (
    cx: number, cy: number,
    o: { L?: number; W?: number; depth?: number; bottom?: boolean;
      thru?: boolean; rect?: boolean } = {},
  ): ShapeHandle[] => {
    const L = o.L ?? 110;
    const W = o.W ?? 6;
    const depth = o.depth ?? 15;
    const z0 = o.thru ? -1 : o.bottom ? -1 : 18 - depth;
    const z1 = o.thru ? 19 : o.bottom ? depth : 19;
    const half = (L - W) / 2;
    if (o.rect) return [box(cx - L / 2, cy - W / 2, z0, cx + L / 2, cy + W / 2, z1)];
    return [
      box(cx - half, cy - W / 2, z0, cx + half, cy + W / 2, z1),
      cylZ(cx - half, cy, z0, W / 2, z1 - z0),
      cylZ(cx + half, cy, z0, W / 2, z1 - z0),
    ];
  };
  const array = (ys = YS, o: Obj = {}) =>
    ys.flatMap((y) => slot(90, y, o));
  const variants: Record<string, () => ShapeHandle> = {
    top: () => cutAll(array()),
    bottom: () => cutAll(array(YS, { bottom: true })),
    twoPatterns: () => cutAll([
      ...YS.flatMap((y) => slot(45, y, { L: 70 })),
      ...YS.flatMap((y) => slot(135, y, { L: 70 })),
    ]),
    neighbourHole: () => cutAll([...array(), cylZ(90, 40, -1, 2, 20)]),
    edgeClose: () => cutAll(array([4, 16, 28, 40, 52, 64, 76])),
    merged: () => cutAll(array([49, 56, 63, 70, 77, 84, 91])),
    extraSlot: () => cutAll(array([...YS, 122])),
    mismatchWidth: () => cutAll([
      ...slot(90, 34), ...slot(90, 46), ...slot(90, 58, { W: 8 }),
      ...slot(90, 70), ...slot(90, 82), ...slot(90, 94), ...slot(90, 106),
    ]),
    mismatchLength: () => cutAll([
      ...slot(90, 34), ...slot(90, 46), ...slot(90, 58, { L: 80 }),
      ...slot(90, 70), ...slot(90, 82), ...slot(90, 94), ...slot(90, 106),
    ]),
    mismatchDepth: () => cutAll([
      ...slot(90, 34), ...slot(90, 46), ...slot(90, 58, { depth: 12 }),
      ...slot(90, 70), ...slot(90, 82), ...slot(90, 94), ...slot(90, 106),
    ]),
    pitchIrregular: () => cutAll(array([34, 46, 58, 70, 82, 94, 114])),
    alignment: () => cutAll([
      ...slot(90, 34), ...slot(90, 46), ...slot(93, 58),
      ...slot(90, 70), ...slot(90, 82), ...slot(90, 94), ...slot(90, 106),
    ]),
    partialThrough: () => cutAll([
      ...slot(90, 34), ...slot(90, 46), ...slot(90, 58, { thru: true }),
      ...slot(90, 70), ...slot(90, 82), ...slot(90, 94), ...slot(90, 106),
    ]),
    throughArray: () => cutAll(array(YS, { thru: true })),
    shallowArray: () => cutAll(array(YS, { depth: 6 })),
    skinThin: () => cutAll(array(YS, { depth: 17.5 })),
    singleSlot: () => cutAll(slot(90, 70)),
    twoSlots: () => cutAll([...slot(90, 58), ...slot(90, 82)]),
    fourSlots: () => cutAll(array([46, 58, 70, 82])),
    rectSlots: () => cutAll(array(YS, { rect: true })),
    plainPocket: () => cutAll([box(60, 50, 12, 120, 110, 19)]),
    dadoGroove: () => cutAll([box(-1, 60.8, 12, 181, 79.2, 19)]),
    ventArray: () => cutAll(
      [30, 50, 70, 90, 110].flatMap((y) =>
        slot(90, y, { L: 56, W: 8, thru: true }))),
    plain: () => box(0, 0, 0, 50, 40, 18),
    // Vertical pattern (slots along Y) so the guides
    // clamp placement clears the pattern on the sheet.
    bottomSheetPart: () => cutAll([
      box(140, 8, -1, 170, 30, 4),
      ...YS.flatMap((x) => [
        box(x - 3, 38, -1, x + 3, 102, 15),
        cylZ(x, 38, -1, 3, 16),
        cylZ(x, 102, -1, 3, 16),
      ]),
    ]),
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
  const compound = (name: string, parts: ShapeHandle[]) => {
    const step = join(root, `${name}.step`);
    writeFileSync(step, kernel.exportStep(kernel.raw.makeCompound(parts)));
    steps.set(name, step);
  };
  compound("sheetBottom", [
    load(steps.get("bottomSheetPart")!),
    kernel.translate(load(steps.get("plain")!), 200, 10, 0),
  ]);
}, 1_800_000);

afterAll(() => {
  teardown.dispose(kernel);
  if (root) rmSync(root, { recursive: true, force: true });
});

let clsSeq = 0;
async function classify(
  name: string,
  configFile?: Obj,
  toolCrib?: Obj,
): Promise<{ man: PartManifest; parts: PartManifest[]; dxfs: Map<string, unknown[]> }> {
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
  return {
    man: res.parts[0]!, parts: res.parts,
    dxfs: res.dxfs[0]! as Map<string, unknown[]>,
  };
}

const kerfLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "kerfbend") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = { kerfbend: { fly: true, dia_mm: 5 } };

describe("kerf bend detection (v428kerfbend)", () => {
  test("config: kerfbend.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(
      { kerfbend: { fly: true, dia_mm: 5, bend_radius_mm: 40, bend_angle_deg: 90 } },
      "test",
    ) as Obj;
    expect(ok.kerfbend.fly).toBe(true);
    expect(() =>
      validatePreferences({ kerfbend: { fly: "yes" } }, "test"),
    ).toThrow(/kerfbend/);
    expect(() =>
      validatePreferences({ kerfbend: { fly: true, dia_mm: -5 } }, "test"),
    ).toThrow(/kerfbend/);
    expect(() =>
      validatePreferences(
        { kerfbend: { fly: true, bend_radius_mm: 40 } }, "test"),
    ).toThrow(/kerfbend/);
    expect(() =>
      validatePreferences(
        { kerfbend: { fly: true, bend_radius_mm: 40, bend_angle_deg: 270 } },
        "test"),
    ).toThrow(/kerfbend/);
    expect(() =>
      validatePreferences(
        { kerfbend: { fly: true, ball_dia_mm: 5 } }, "test"),
    ).toThrow(/kerfbend/);
  });

  test("default off: base census, pattern unnamed generic pocket", async () => {
    const { man } = await classify("top");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D15.00", "PROFILE_THRU",
    ]);
    expect(kerfLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("kerfbend"))).toBe(false);
    const bottom = await classify("bottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual([
      "PROFILE_THRU",
    ]);
    expect(bottom.man.flags.some((f) => f.includes("kerfbend"))).toBe(false);
  }, 1_800_000);

  test("opt-in top: KERFBEND measured pitch/land/skin, pocket consumed, bend unmeasured named", async () => {
    const { man, dxfs } = await classify("top", FLY);
    const dd = kerfLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("KERFBEND");
    expect(dd[0]!.centres).toEqual(YS.map((y) => [90, y]));
    const rec = dd[0]!.est.kerfbend;
    expect(rec.centres_mm).toEqual(YS.map((y) => [90, y]));
    expect(rec.slot_length_mm).toBeCloseTo(110, 3);
    expect(rec.slot_width_mm).toBeCloseTo(6, 3);
    expect(rec.depth_mm).toBeCloseTo(15, 3);
    expect(rec.thickness_mm).toBeCloseTo(18, 3);
    expect(rec.skin_mm).toBeCloseTo(3, 3);
    expect(rec.pitch_mm).toBeCloseTo(12, 3);
    expect(rec.pitch_dev_mm).toBeCloseTo(0, 3);
    expect(rec.land_mm).toBeCloseTo(6, 3);
    expect(rec.edge_land_mm).toBeCloseTo(31, 3);
    expect(rec.pattern_span_mm).toBeCloseTo(78, 3);
    expect(rec.tool_dia_mm).toBeCloseTo(5, 3);
    expect(rec.bend).toBeUndefined();
    expect(dxfs.has(dd[0]!.layer)).toBe(true);
    expect(man.layers.some((l) => l.layer === "POCKET_D15.00")).toBe(false);
    const flag = flagWith(man, "kerfbend_detected")!;
    expect(flag).toContain("12.00");
    expect(flag.toLowerCase()).toContain("skin");
    expect(flag.toLowerCase()).toContain("bend unmeasured");
    expect(flagWith(man, "kerfbend_not_flown")).toBeUndefined();
  }, 1_800_000);

  test("two patterns: each named flown", async () => {
    const two = await classify("twoPatterns", FLY);
    expect(kerfLayers(two.man).length).toBe(2);
    expect(
      two.man.flags.filter((f) => f.includes("kerfbend_detected")).length,
    ).toBe(2);
  }, 1_800_000);

  test("bottom: SIDE_B measured skin, pocket flags consumed", async () => {
    const { man } = await classify("bottom", FLY);
    const dd = kerfLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("KERFBEND_SIDE_B");
    expect(dd[0]!.est.kerfbend.edge).toBe("bottom");
    expect(dd[0]!.est.kerfbend.depth_mm).toBeCloseTo(15, 3);
    expect(dd[0]!.est.kerfbend.skin_mm).toBeCloseTo(3, 3);
    const flag = flagWith(man, "kerfbend_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
  }, 1_800_000);
});
