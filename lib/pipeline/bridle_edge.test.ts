// v428bridleedge — modeled bridle (open
// mortise-tenon) edge joint flown/measured opt-in
// (Round 43 refill).
//
// Verify-first on base v4 9bbbe3ec (probe,
// TMPDIR=tmp-scratch, node_modules copied sibling
// never bun install): plate 120x70x18, south
// central tenon segment x45..75 (segment width30,
// length12 y0..12, thickness6 z6..12, cheeks6/6,
// root corner radius6) + north open mortise slot
// x44.8..75.2 (segment width30.4, depth12.5
// y57.5..70, channel6.4 z5.8..12.2, lips5.8/5.8,
// bottom corner radius6); mating clearance
// thickness0.40 depth0.50 segment0.40 centre
// mismatch0: top census POCKET_D12.20 +
// POCKET_D6.00 + PROFILE_THRU + PARTIAL CYLINDER
// fillet flags + POCKET NOT FROM TOP second-side/
// undercut flags — tenon/mortise unnamed, span/
// terminations, cheek thickness, tenon/mortise
// width/depth, board height and mating clearance
// unmeasured, boards cannot be proven to mate.
// Tonguegroove/halflap/fingerjoint opt-ins do not
// claim it (central segment step/step shoulders,
// not a full-span band/lap/multi-band). Bridle
// config key: unknown-key refusal. Not already
// flown+clearance-measured, so no mitered-spline/
// loose-tenon pivot.
//
// Slice shape (M2): opt-in ONLY (config
// bridle.fly=true, default off byte-identical).
// Classifier measures each modeled bridle edge
// (central segment band pair with step/step
// shoulder terminations + side walls + measured
// inner corner radius) from solid faces (span/
// terminations, segment width, tenon length/
// mortise depth, tenon thickness/mortise channel
// width, cheek/lip thickness, centre offset,
// corner radius, board height, face top/bottom —
// never assumed), pairs tenon+mortise on same
// part/face and measures mating clearance
// (thickness, depth, segment, centre + segment-
// centre mismatch; interference/bottoming/
// mismatch refused by name), flies contour-loop
// passes before profile only with recorded
// config/crib bridle bit set (paired cheek discs /
// channel disc, dia/2 = measured corner radius)
// whose tenon/mortise thickness/length/depth/
// segment/profile height match the measured
// joint; tool data never invented, tonguegroove/
// fingerjoint/halflap/scotia/cove/bead/core-box
// never silently substituted. A disc-band contour
// traverse cannot form mortise side walls
// (capsule lobes gouge the cheeks beside the
// slot), so the axis runs contour loops inset by
// the cutter radius from side walls/bottom/
// shoulder and exits the mouth — exactly the
// modeled filleted-corner volume; sharp inner
// corners refuse by name. Pocket/bottom/post
// artifacts consumed, profile wall outline,
// tenon/mortise surfaces preserved, each edge
// named with measured clearance. Bottom joint
// side-B only ready flip mirrored; no-flip
// strip+name never side A. No tool/mismatch/
// partial/adjacent/neighbour/clamp/hostile:
// bridle_not_flown/ambiguous binding reason+
// remedy census stands; plain/step/tonguegroove/
// fingerjoint/halflap ownership unchanged never
// double-flown. Sim declares exactly validated
// joint volume from measured record; hostile
// fails by name; undeclared overcut gouge/oopsie.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/bridle_edge.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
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

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "bridleedge-"));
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
  const fuse = (a: ShapeHandle, b: ShapeHandle) => solid(raw.fuse(a, b));
  const cylZ = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const plate = () => box(0, 0, 0, 120, 70, 18);
  // South tenon segment xa..xb, length12, band
  // zlo..zhi, root corner radius r (0 = sharp).
  const tenonSouth = (
    p: ShapeHandle, xa = 45, xb = 75, zlo = 6, zhi = 12, r = 6,
  ) => {
    p = cut(p, box(-1, -1, -1, xa, 12, 19));
    p = cut(p, box(xb, -1, -1, 121, 12, 19));
    for (const [z0, z1] of [[zhi, 19], [-1, zlo]] as const) {
      if (r > 0) {
        let v = box(xa, -1, z0, xb, 12 - r, z1);
        v = fuse(v, box(xa + r, -1, z0, xb - r, 12, z1));
        v = fuse(v, cylZ(xa + r, 12 - r, z0, r, z1 - z0));
        v = fuse(v, cylZ(xb - r, 12 - r, z0, r, z1 - z0));
        p = cut(p, v);
      } else {
        p = cut(p, box(xa, -1, z0, xb, 12, z1));
      }
    }
    return p;
  };
  // North mortise slot xa..xb, depth to y=yb
  // (mouth y70), channel zlo..zhi, bottom corner
  // radius r (0 = sharp).
  const mortiseNorth = (
    p: ShapeHandle, xa = 44.8, xb = 75.2, yb = 57.5,
    zlo = 5.8, zhi = 12.2, r = 6,
  ) => {
    if (r > 0) {
      let v = box(xa, yb + r, zlo, xb, 71, zhi);
      v = fuse(v, box(xa + r, yb, zlo, xb - r, 71, zhi));
      v = fuse(v, cylZ(xa + r, yb + r, zlo, r, zhi - zlo));
      v = fuse(v, cylZ(xb - r, yb + r, zlo, r, zhi - zlo));
      return cut(p, v);
    }
    return cut(p, box(xa, yb, zlo, xb, 71, zhi));
  };
  const topJoint = () => mortiseNorth(tenonSouth(plate()));
  // Bottom joint mirrored centre8: tenon z5..11,
  // mortise channel z4.8..11.2.
  const bottomJoint = () =>
    mortiseNorth(tenonSouth(plate(), 45, 75, 5, 11),
      44.8, 75.2, 57.5, 4.8, 11.2);
  // West tenon segment y20..50, length12 x0..12.
  const tenonWest = (p: ShapeHandle, ya = 20, yb = 50) => {
    p = cut(p, box(-1, -1, -1, 12, ya, 19));
    p = cut(p, box(-1, yb, -1, 12, 71, 19));
    for (const [z0, z1] of [[12, 19], [-1, 6]] as const) {
      let v = box(-1, ya, z0, 6, yb, z1);
      v = fuse(v, box(-1, ya + 6, z0, 12, yb - 6, z1));
      v = fuse(v, cylZ(6, ya + 6, z0, 6, z1 - z0));
      v = fuse(v, cylZ(6, yb - 6, z0, 6, z1 - z0));
      p = cut(p, v);
    }
    return p;
  };
  const variants: Record<string, () => ShapeHandle> = {
    top: () => topJoint(),
    bottom: () => bottomJoint(),
    tenonOnly: () => tenonSouth(plate()),
    mortiseOnly: () => mortiseNorth(plate()),
    west: () => tenonWest(plate()),
    // Segment reaching the corner: corner/step.
    partial: () => mortiseNorth(
      tenonSouth(plate(), 0, 30), 0, 30.4),
    // Adjacent perpendicular tenons near SW corner.
    adjacent: () => tenonWest(tenonSouth(plate(), 6, 36), 6, 36),
    neighbourHole: () => cut(topJoint(), cylZ(60, 16, -1, 3, 22)),
    // Channel 5.8 < tenon thickness 6.
    interference: () => mortiseNorth(
      tenonSouth(plate()), 44.8, 75.2, 57.5, 6.1, 11.9),
    // Depth 11 < tenon length 12.
    bottoming: () => mortiseNorth(
      tenonSouth(plate()), 44.8, 75.2, 59),
    // Channel centre 9.5 vs tenon centre 9.
    centreMismatch: () => mortiseNorth(
      tenonSouth(plate()), 44.8, 75.2, 57.5, 6.3, 12.7),
    // Slot segment centre 65.2 vs tenon centre 60.
    spanMismatch: () => mortiseNorth(
      tenonSouth(plate()), 50, 80.4),
    sharp: () => mortiseNorth(
      tenonSouth(plate(), 45, 75, 6, 12, 0),
      44.8, 75.2, 57.5, 5.8, 12.2, 0),
    bottomSheetPart: () => cut(
      bottomJoint(), box(85, 30, -1, 110, 55, 4)),
    rebate: () => cut(plate(), box(-1, -1, 13, 121, 8, 19)),
    tonguegroove: () => {
      let p = plate();
      p = cut(p, box(-1, -1, 13, 121, 8, 19));
      p = cut(p, box(-1, -1, -1, 121, 8, 7));
      p = cut(p, box(-1, 61.5, 6.8, 121, 71, 13.2));
      return p;
    },
    halflap: () => {
      let p = cut(plate(), box(-1, -1, 8.8, 121, 12, 19));
      p = cut(p, box(-1, 57.5, -1, 121, 71, 9.2));
      return p;
    },
    plain: () => box(0, 0, 0, 50, 40, 18),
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
  const main = load(steps.get("bottomSheetPart")!);
  const plain = load(steps.get("plain")!);
  const sheet = join(root, "sheetBottom.step");
  writeFileSync(sheet, kernel.exportStep(kernel.raw.makeCompound([
    main, kernel.translate(plain, 150, 10, 0),
  ])));
  steps.set("sheetBottom", sheet);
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

const asLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "bridle") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const BIT = {
  dia_mm: 12, profile_height_mm: 18,
  tenon_thickness_mm: 6, mortise_width_mm: 6.4,
  tenon_length_mm: 12, mortise_depth_mm: 12.5,
  tenon_segment_mm: 30, mortise_segment_mm: 30.4,
  corner_radius_mm: 6,
};
const FLY = { bridle: { fly: true, ...BIT } };
const TGFLY = {
  tonguegroove: {
    fly: true, dia_mm: 38.1, profile_height_mm: 18,
    tongue_thickness_mm: 6, groove_width_mm: 6.4,
    tongue_protrusion_mm: 8, groove_depth_mm: 8.5,
  },
};
const HLFLY = {
  halflap: {
    fly: true, dia_mm: 38.1, profile_height_mm: 18,
    lower_thickness_mm: 8.8, upper_thickness_mm: 8.8,
    lower_length_mm: 12, upper_length_mm: 12.5,
  },
};

describe("bridle edge detection (v428bridleedge)", () => {
  test("config: bridle.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(
      { bridle: FLY.bridle }, "test") as Obj;
    expect(ok.bridle.fly).toBe(true);
    expect(() =>
      validatePreferences({ bridle: { fly: "yes" } }, "test"),
    ).toThrow(/bridle/);
    expect(() =>
      validatePreferences(
        { bridle: { fly: true, dia_mm: -12 } }, "test"),
    ).toThrow(/bridle/);
    expect(() =>
      validatePreferences(
        { bridle: { fly: true, dia_mm: 12 } }, "test"),
    ).toThrow(/bridle/);
    expect(() =>
      validatePreferences(
        { bridle: { fly: true, ball_dia_mm: 12 } }, "test"),
    ).toThrow(/bridle/);
  });

  test("default off: base census byte-identical, tenon/mortise unnamed pocket+manual work", async () => {
    const { man } = await classify("top");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D12.20", "POCKET_D6.00", "PROFILE_THRU",
    ]);
    expect(asLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("bridle"))).toBe(false);
    expect(flagWith(man, "POCKET NOT FROM TOP")).toBeDefined();
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 120, 70]);
  }, 120_000);

  test("opt-in + config bit set: tenon+mortise measured with mating clearance, artifacts consumed, profile wall outline", async () => {
    const { man, dxfs } = await classify("top", FLY);
    const th = asLayers(man);
    expect(th.length).toBe(2);
    const tenon = th.find((l) => l.est.bridle.joint === "tenon")!;
    const mortise = th.find((l) => l.est.bridle.joint === "mortise")!;
    expect(tenon.layer).toContain("BRIDLETENON");
    expect(mortise.layer).toContain("BRIDLEMORTISE");
    const tr = tenon.est.bridle;
    expect(tr.start_mm).toEqual([45, 0]);
    expect(tr.end_mm).toEqual([75, 0]);
    expect(tr.termination).toEqual(["step", "step"]);
    expect(tr.width_mm).toBeCloseTo(12, 3);
    expect(tr.height_mm).toBeCloseTo(18, 3);
    expect(tr.band_thickness_mm).toBeCloseTo(6, 3);
    expect(tr.span_length_mm).toBeCloseTo(30, 3);
    expect(tr.corner_radius_mm).toBeCloseTo(6, 3);
    expect(tr.face_cheek_mm).toBeCloseTo(6, 3);
    expect(tr.tip_cheek_mm).toBeCloseTo(6, 3);
    expect(tr.tool.dia_mm).toBeCloseTo(12, 3);
    expect(tr.edge).toBeUndefined();
    expect(tr.mating.clearance_mm).toBeCloseTo(0.4, 3);
    expect(tr.mating.depth_clearance_mm).toBeCloseTo(0.5, 3);
    expect(tr.mating.span_clearance_mm).toBeCloseTo(0.4, 3);
    expect(tr.mating.centre_mismatch_mm).toBeCloseTo(0, 3);
    const mr = mortise.est.bridle;
    expect(mr.width_mm).toBeCloseTo(12.5, 3);
    expect(mr.band_thickness_mm).toBeCloseTo(6.4, 3);
    expect(mr.span_length_mm).toBeCloseTo(30.4, 3);
    expect(mr.corner_radius_mm).toBeCloseTo(6, 3);
    expect(mr.mating.clearance_mm).toBeCloseTo(0.4, 3);
    expect(dxfs.has(tenon.layer)).toBe(true);
    expect(dxfs.has(mortise.layer)).toBe(true);
    expect(man.layers.some((l) => l.layer.startsWith("POCKET"))).toBe(false);
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 120, 70]);
    const flags = man.flags.filter((f) => f.includes("bridle_detected"));
    expect(flags.length).toBe(2);
    expect(flags.join(" ").toLowerCase()).toContain("tenon");
    expect(flags.join(" ").toLowerCase()).toContain("mortise");
    expect(flags.join(" ").toLowerCase()).toContain("clearance");
    expect(flagWith(man, "POCKET NOT FROM TOP")).toBeUndefined();
    expect(flagWith(man, "bridle_not_flown")).toBeUndefined();
  }, 60_000);

  test("bottom joint: SIDE_B tenon+mortise measured, artifacts consumed", async () => {
    const { man } = await classify("bottom", FLY);
    const th = asLayers(man);
    expect(th.length).toBe(2);
    expect(th.every((l) => l.layer.includes("SIDE_B"))).toBe(true);
    expect(th.every((l) => l.est.bridle.edge === "bottom")).toBe(true);
    expect(man.flags.filter((f) => f.includes("bridle_detected"))
      .join(" ").toLowerCase()).toContain("bottom");
  }, 60_000);

  test("tenon-only + mortise-only + west tenon: each measured, own named layer, clearance unmeasured named", async () => {
    const p = await classify("tenonOnly", FLY);
    expect(asLayers(p.man).length).toBe(1);
    expect(asLayers(p.man)[0]!.est.bridle.joint).toBe("tenon");
    expect(asLayers(p.man)[0]!.est.bridle.mating).toBeUndefined();
    expect(flagWith(p.man, "bridle_detected")!.toLowerCase())
      .toContain("clearance");
    const s = await classify("mortiseOnly", FLY);
    expect(asLayers(s.man).length).toBe(1);
    expect(asLayers(s.man)[0]!.est.bridle.joint).toBe("mortise");
    const west = await classify("west", FLY);
    expect(asLayers(west.man).length).toBe(1);
    const rec = asLayers(west.man)[0]!.est.bridle;
    expect(rec.span_length_mm).toBeCloseTo(30, 3);
    expect(rec.width_mm).toBeCloseTo(12, 3);
  }, 180_000);

  test("crib bridle bit set flies without config tool data; tonguegroove/fingerjoint/halflap/scotia/cove/bead/core-box bits never substituted", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "MT12.00W12.50H18.00", kind: "bridle", dia_mm: 12,
          native_label: "12 mm",
          profile_width_mm: 12.5, profile_height_mm: 18,
          tenon_thickness_mm: 6, mortise_width_mm: 6.4,
          tenon_length_mm: 12, mortise_depth_mm: 12.5,
          tenon_segment_mm: 30, mortise_segment_mm: 30.4,
          corner_radius_mm: 6,
        },
      ],
    });
    const { man } = await classify(
      "top", { bridle: { fly: true } }, crib as Obj);
    expect(asLayers(man).length).toBe(2);
    expect(flagWith(man, "bridle_detected")).toContain("crib");
    const wrongBits = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "TG38.10W12.50H18.00", kind: "tonguegroove", dia_mm: 38.1,
          native_label: "38.1 mm",
          profile_width_mm: 12.5, profile_height_mm: 18,
          tongue_thickness_mm: 6, groove_width_mm: 6.4,
          tongue_protrusion_mm: 12, groove_depth_mm: 12.5,
        },
        {
          id: "FJ38.10W12.50H18.00", kind: "fingerjoint", dia_mm: 38.1,
          native_label: "38.1 mm",
          profile_width_mm: 12.5, profile_height_mm: 18,
          pin_thickness_mm: 4, socket_width_mm: 4.4,
          pin_protrusion_mm: 12, socket_depth_mm: 12.5,
          pin_count: 2, pitch_mm: 8,
          pin_centre_offset_mm: 6, socket_centre_offset_mm: 6,
        },
        {
          id: "HL38.10W12.50H18.00", kind: "halflap", dia_mm: 38.1,
          native_label: "38.1 mm",
          profile_width_mm: 12.5, profile_height_mm: 18,
          lower_thickness_mm: 8.8, upper_thickness_mm: 8.8,
          lower_length_mm: 12, upper_length_mm: 12.5,
        },
        {
          id: "SC38.10W12.50H18.00", kind: "scotia", dia_mm: 38.1,
          native_label: "38.1 mm",
          profile_width_mm: 12.5, profile_height_mm: 18,
          scoop_radius_mm: 6, top_fillet_radius_mm: 3,
          bottom_fillet_radius_mm: 2,
        },
        {
          id: "CV38.10W12.50H18.00", kind: "cove", dia_mm: 38.1,
          native_label: "38.1 mm",
          profile_width_mm: 12.5, profile_height_mm: 18,
          radius_mm: 6,
        },
        {
          id: "BD38.10W12.50H18.00", kind: "bead", dia_mm: 38.1,
          native_label: "38.1 mm",
          profile_width_mm: 12.5, profile_height_mm: 18,
          bead_radius_mm: 6, quirk_radius_mm: 3,
        },
        {
          id: "CB16.00", kind: "core-box", dia_mm: 16,
          native_label: "16 mm",
        },
      ],
    });
    const no = await classify(
      "top", { bridle: { fly: true } }, wrongBits as Obj);
    expect(asLayers(no.man)).toEqual([]);
    const flag = flagWith(no.man, "bridle_not_flown")!;
    expect(flag.toLowerCase()).toMatch(/bridle bit|tool|crib/);
  }, 120_000);

  test("hostile classify: no tool/mismatch/fit/partial/adjacent/neighbour/interference/bottoming/centre/span/sharp named, census stands", async () => {
    const cases: [string, Obj, RegExp][] = [
      ["top", { bridle: { fly: true } }, /tool|crib|bridle bit/],
      ["top", { bridle: { fly: true, ...BIT, tenon_thickness_mm: 5 } }, /tenon thickness|mismatch/],
      ["top", { bridle: { fly: true, ...BIT, mortise_width_mm: 7 } }, /mortise width|mismatch/],
      ["top", { bridle: { fly: true, ...BIT, tenon_length_mm: 11 } }, /tenon length|mismatch/],
      ["top", { bridle: { fly: true, ...BIT, mortise_depth_mm: 11.5 } }, /mortise depth|mismatch|bottoming/],
      ["top", { bridle: { fly: true, ...BIT, tenon_segment_mm: 28 } }, /tenon segment|mismatch/],
      ["top", { bridle: { fly: true, ...BIT, mortise_segment_mm: 32 } }, /mortise segment|mismatch/],
      ["top", { bridle: { fly: true, ...BIT, profile_height_mm: 17 } }, /height|mismatch/],
      ["top", { bridle: { fly: true, ...BIT, dia_mm: 32, corner_radius_mm: 16 } }, /dia|corner|fit|segment/],
      ["partial", FLY, /partial|step|termination|corner|span/],
      ["adjacent", FLY, /adjacent|corner|neighbour/],
      ["neighbourHole", FLY, /neighbour|hole|clearance/],
      ["interference", { bridle: { fly: true, ...BIT, mortise_width_mm: 5.8 } }, /interference|clearance|mate|mating/],
      ["bottoming", { bridle: { fly: true, ...BIT, mortise_depth_mm: 11 } }, /bottoming|depth|clearance|mate|mating/],
      ["centreMismatch", FLY, /centre|mismatch|mate|mating/],
      ["spanMismatch", FLY, /segment|centre|mismatch|mate|mating/],
      ["sharp", FLY, /corner|radius|sharp/],
    ];
    for (const [name, cfg, re] of cases) {
      const { man } = await classify(name, cfg);
      expect(asLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("bridle_not_flown") ||
        f.includes("bridle_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name} cfg ${JSON.stringify(cfg)}: no ` +
          `bridle_not_flown/ambiguous flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag!.toLowerCase()).toMatch(re);
      expect(flag!.toLowerCase()).toMatch(
        /remedy|record|remodel|move|hand|router/,
      );
    }
  }, 900_000);

  test("plain/rebate/tonguegroove/halflap controls unchanged opt-in, no bridle flag; both-opt-ins never double-fly", async () => {
    for (const name of ["rebate", "tonguegroove", "halflap", "plain"]) {
      const { man } = await classify(name, FLY);
      expect(asLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("bridle"))).toBe(false);
    }
    const both = await classify("top", { ...FLY, ...TGFLY, ...HLFLY });
    expect(asLayers(both.man).length).toBe(2);
    expect(
      both.man.layers.filter((l) => l.operation === "tonguegroove"),
    ).toEqual([]);
    expect(
      both.man.layers.filter((l) => l.operation === "halflap"),
    ).toEqual([]);
    const tgBoth = await classify("tonguegroove", { ...FLY, ...TGFLY });
    expect(asLayers(tgBoth.man)).toEqual([]);
    expect(
      tgBoth.man.layers.filter((l) => l.operation === "tonguegroove").length,
    ).toBe(2);
    const hlBoth = await classify("halflap", { ...FLY, ...HLFLY });
    expect(asLayers(hlBoth.man)).toEqual([]);
    expect(
      hlBoth.man.layers.filter((l) => l.operation === "halflap").length,
    ).toBe(2);
  }, 600_000);
});

describe("bridle edge e2e", () => {
  async function runJob(name: string, step: string, cfg: Obj, material?: string) {
    const cfgPath = join(root, `${name}-config.json`);
    writeFileSync(cfgPath, JSON.stringify(cfg));
    const out = join(root, name);
    const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
    await cmdPlan(ctx, {
      step, out, mode: "full", ...(material ? { material } : {}),
    });
    return { out, ctx };
  }
  const readJob = (dir: string) =>
    JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;
  const chosen = (job: Obj) =>
    job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen);

  // The tenon root is a reentrant profile corner
  // (shoulder step): a round profile tool leaves a
  // corner wedge attaching the part to the shoulder
  // waste (sim stock_not_released by name), relieved
  // by the existing dogbone_relief opt-in; tabs off
  // (vacuum hold-down) because tab placement on the
  // concave outline puts a tab in the relief reach.
  const E2E = {
    toolplan: {
      tool_change_seconds: 120,
      tabs: { enabled: false, count: 4, length_mm: 5, thickness_mm: 3 },
    },
    dogbone_relief: { fly: true },
  };
  test("top sheet: tenon+mortise contour loops < profile, gcode+sim clean surfaces preserved clearance as modeled; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("top")!, { ...E2E, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planBr = chosen(job).layers.filter(
      (l: Obj) => l.operation === "bridle");
    expect(planBr.length).toBe(2);
    expect(planBr.every((l: Obj) => l.kind === "bridle")).toBe(true);
    expect(planBr[0].note.toLowerCase()).toContain("clearance");
    const ops = job.toolpaths.operations as Obj[];
    const brIdx = ops.map((o, i) => o.operation === "bridle" ? i : -1)
      .filter((i) => i >= 0);
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(brIdx.length).toBe(2);
    expect(profIdx).toBeGreaterThan(Math.max(...brIdx));
    for (const i of brIdx) {
      const feeds = (ops[i]!.moves as Obj[]).filter((m) => m.t === "feed");
      const tipFeeds = feeds.filter((m) => Math.abs(m.z - 0) < 0.01);
      expect(tipFeeds.length).toBeGreaterThanOrEqual(4);
      expect(ops[i]!.notes.join(" ").toLowerCase()).toContain("clearance");
    }
    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `bridle top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
      `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);
    expect(sim.validation.parts[0].extra_volume_mm3).toBeLessThan(5);

    const off = await runJob(
      "e2e-off", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 } },
    );
    const offJob = readJob(off.out);
    expect(offJob.layers.some((l: Obj) => l.operation === "bridle"))
      .toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("bridle")))
      .toBe(false);
  }, 300_000);

  test("bottom sheet: side-B tenon+mortise < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { ...E2E, clamp_margin_mm: 45, web_min_mm: 40, ...FLY },
      "320x175x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planBr = chosen(job).layers.filter(
      (l: Obj) => l.operation === "bridle");
    if (planBr.length !== 2) {
      console.log("bridle bottom flags: " + job.flags.filter(
        (f: string) => /bridle|SIDE-B/i.test(f)).join(" | "));
    }
    expect(planBr.length).toBe(2);
    expect(planBr.every((l: Obj) => l.side === "B")).toBe(true);
    const ops = job.toolpaths.operations as Obj[];
    const brOps = ops.filter((o) => o.operation === "bridle");
    expect(brOps.length).toBe(2);
    expect(brOps.every((o) => o.side === "B")).toBe(true);
    const profBIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B");
    const brBIdx = ops.findIndex(
      (o) => o.operation === "bridle" && o.side === "B");
    expect(profBIdx).toBeGreaterThan(brBIdx);
    expect(job.flags.some((f: string) => f.includes("bridle_not_flown")))
      .toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `bridle bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `side_b ${(sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict} ` +
      `extra ${sim.validation?.parts?.map((p: Obj) => p.extra_volume_mm3).join("/")} ` +
      `oopsie ${sim.validation?.parts?.map((p: Obj) => p.oopsie_volume_mm3).join("/")}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect((sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict).toBe("pass");
  }, 300_000);

  test("hostile no flip: bottom tenon+mortise stripped + named, no bridle cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const ops = job.toolpaths.operations as Obj[];
    expect(ops.filter((o) => o.operation === "bridle")).toEqual([]);
    const strip = (job.flags as string[]).filter((f) =>
      f.includes("bridle_not_flown"));
    expect(strip.length).toBeGreaterThanOrEqual(1);
    expect(strip.join(" ").toLowerCase()).toMatch(/flip|side-b/);
  }, 300_000);

  test("hostile record + tenon-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const cutMoves = JSON.parse(pristine) as Obj;
    for (const o of cutMoves.toolpaths.operations) {
      if (o.operation !== "bridle") continue;
      for (const m of o.moves) if (m.t === "feed" && m.z < 19) m.y += 3;
    }
    writeFileSync(jobPath, JSON.stringify(cutMoves));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie"),
    ).toBe(true);

    for (const patch of [
      { width_mm: 11 },
      { height_mm: 17 },
      { band_thickness_mm: 5 },
      { span_length_mm: 28 },
      { corner_radius_mm: 3 },
      { centre_offset_mm: 7 },
      { mating: { clearance_mm: 2, depth_clearance_mm: 0.5, span_clearance_mm: 0.4, centre_mismatch_mm: 0, segment_centre_mismatch_mm: 0, partner_band_mm: 6.4, partner_width_mm: 12.5, partner_centre_offset_mm: 9, partner_span_mm: 30.4, partner_segment_centre_offset_mm: 60 } },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find((l: Obj) => l.operation === "bridle")
          .est.bridle,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/bridle/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("bridle");
    }
    const hostileTool = JSON.parse(pristine) as Obj;
    hostileTool.layers.find((l: Obj) => l.operation === "bridle")
      .est.bridle.tool.tenon_thickness_mm = 5;
    writeFileSync(jobPath, JSON.stringify(hostileTool));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/bridle/);
    const simTool = simVerifyEnvelope(out) as Obj;
    expect(simTool.ok).toBe(false);
    expect(JSON.stringify(simTool)).toContain("bridle");
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in bridle band: generator refuses by name, nothing silently cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const th = job.layers.find((l: Obj) => l.operation === "bridle");
    expect(th).toBeDefined();
    const [cx, cy] = th.centres[0];
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP", x_mm: cx, y_mm: cy,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/bridle.*clamp|clamp.*bridle/i);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);
});
