// v428bridlecorner — adjacent bridle
// (open mortise-tenon) corner joint
// flown/measured (Round 44 refill).
//
// Verify-first on base v4 aec0753c (probe,
// TMPDIR=tmp-scratch, node_modules copied sibling
// never bun install): plate 120x70x18, bridle
// segments on adjacent south/west edges near the
// SW corner (tenon segment30 length12 thickness6
// cheeks6/6 root R6, mortise segment30.4 depth
// 12.2 channel6.4 lips5.8/5.8 bottom R6, mating
// clearance thickness0.40 depth0.20 segment0.40
// centre mismatch0 when seam-aligned): seam-
// aligned tenon+tenon (near shoulders offset12 =
// partner length from corner, seam end (12,12))
// census POCKET_D6.00+PROFILE_THRU, opt-in
// bridle_ambiguous x2 spans (12,0)-(42,0)/
// (0,12)-(0,42) segment30 R6 neither flown whole
// corner manual; gap offset16 both likewise
// ambiguous x2 though segment rectangles are
// separated; overlap offset6 tenon+tenon spans
// corner-truncated (12,0)-(36,0)/(0,12)-(0,36)
// segment24 R0 ambiguous, tenon+mortise overlap
// mortise truncated segment24.2 R0 misnamed
// mating segment interference, mortise+mortise
// overlap and both-to-corner partial segments
// vanish silently (side walls eaten by the
// partner channel/shoulder), asymmetric offset
// 6/20 south segment vanishes silently while west
// flies. Not already flown+clearance-measured,
// so no mitered-spline/loose-tenon pivot.
//
// Slice shape (M2): existing bridle.fly opt-in
// only (default off byte-identical). Perpendicular
// adjacent segments whose near-end offsets from
// the shared corner measure exactly the partner
// width (seam-aligned: near side-wall plane =
// partner shoulder/bottom plane, seam end one
// width inward from both walls) pair at the
// corner, validated corners[] records (corner,
// seam end, partner joint/span/normal/width/
// height/band/segment/centre/cheeks-lips/corner
// radius; same-joint profiles must match, mixed
// partner dims must equal the mating record so
// clearance is measured, asymmetric/one-sided
// corner hostile in validator+toolplan+
// generator+sim geometry). All combos tenon+
// tenon/mortise+mortise/tenon+mortise/mortise+
// tenon fly both contour loops before profile
// meeting at the corner seam, artifacts consumed,
// cheek/lip/shoulder/corner surfaces preserved,
// each edge named with measured clearance (mixed)
// or clearance unmeasured (same-joint). Bottom
// corner side-B ready-flip only mirrored (mixed
// face top side A + bottom side B), no-flip
// strips+names BOTH corner partners pair-
// atomically, never side A. Separated adjacent
// segments (both offsets past partner widths)
// fly independently, no corner record. Recorded
// config/crib MT bridle bit set only matching
// the measured joint, never invented/substituted.
// Refusals pair-atomic by name across corner/
// mating/adjacent graph with binding reason+
// remedy, census stands: corner-offset mismatch
// (overlap/truncated segment, partial corner
// segment), mismatched same-joint profile, mixed
// interference/bottoming/centre/segment mismatch,
// non-perpendicular diagonal partner measured+
// refused, no recorded tool, tool mismatch/fit,
// neighbour hole land<1.5, clamp/neighbour-part
// in segment rectangle. Single/plain/tonguegroove/
// fingerjoint/halflap ownership unchanged, never
// double-flown. Sim declares exactly the union of
// both validated segment voids incl the corner
// square; hostile corner record/asymmetry fails
// by name generator+sim, undeclared corner-cut
// gouge/oopsie.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/bridle_corner.test.ts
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
import { resolveConfig } from "../model/config-validate.ts";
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
  root = mkdtempSync(join(SCRATCH, "bridlecorner-"));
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
  // zlo..zhi, root corner radius6.
  const tenonSouth = (
    p: ShapeHandle, xa = 12, xb = 42, zlo = 6, zhi = 12,
  ) => {
    p = cut(p, box(-1, -1, -1, xa, 12, 19));
    p = cut(p, box(xb, -1, -1, 121, 12, 19));
    for (const [z0, z1] of [[zhi, 19], [-1, zlo]] as const) {
      let v = box(xa, -1, z0, xb, 6, z1);
      v = fuse(v, box(xa + 6, -1, z0, xb - 6, 12, z1));
      v = fuse(v, cylZ(xa + 6, 6, z0, 6, z1 - z0));
      v = fuse(v, cylZ(xb - 6, 6, z0, 6, z1 - z0));
      p = cut(p, v);
    }
    return p;
  };
  const tenonWest = (
    p: ShapeHandle, ya = 12, yb = 42, zlo = 6, zhi = 12,
  ) => {
    p = cut(p, box(-1, -1, -1, 12, ya, 19));
    p = cut(p, box(-1, yb, -1, 12, 71, 19));
    for (const [z0, z1] of [[zhi, 19], [-1, zlo]] as const) {
      let v = box(-1, ya, z0, 6, yb, z1);
      v = fuse(v, box(-1, ya + 6, z0, 12, yb - 6, z1));
      v = fuse(v, cylZ(6, ya + 6, z0, 6, z1 - z0));
      v = fuse(v, cylZ(6, yb - 6, z0, 6, z1 - z0));
      p = cut(p, v);
    }
    return p;
  };
  // West mortise slot ya..yb, depth12.2 (x0..12.2),
  // channel zlo..zhi, bottom corner radius6.
  const mortiseWest = (
    p: ShapeHandle, ya = 12, yb = 42.4, zlo = 5.8, zhi = 12.2,
    depth = 12.2,
  ) => {
    let v = box(-1, ya, zlo, depth - 6, yb, zhi);
    v = fuse(v, box(-1, ya + 6, zlo, depth, yb - 6, zhi));
    v = fuse(v, cylZ(depth - 6, ya + 6, zlo, 6, zhi - zlo));
    v = fuse(v, cylZ(depth - 6, yb - 6, zlo, 6, zhi - zlo));
    return cut(p, v);
  };
  const mortiseSouth = (
    p: ShapeHandle, xa = 12, xb = 42.4, zlo = 5.8, zhi = 12.2,
    depth = 12.2,
  ) => {
    let v = box(xa, -1, zlo, xb, depth - 6, zhi);
    v = fuse(v, box(xa + 6, -1, zlo, xb - 6, depth, zhi));
    v = fuse(v, cylZ(xa + 6, depth - 6, zlo, 6, zhi - zlo));
    v = fuse(v, cylZ(xb - 6, depth - 6, zlo, 6, zhi - zlo));
    return cut(p, v);
  };
  const rotZ = (s: ShapeHandle, deg: number) => raw.rotate(s,
    { point: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: 1 } },
    (deg * Math.PI) / 180);
  const variants: Record<string, () => ShapeHandle> = {
    // Seam-aligned corner combos (near offset =
    // partner width, seam end one width inward
    // from both walls).
    tt: () => tenonWest(tenonSouth(plate())),
    tm: () => mortiseWest(tenonSouth(plate(), 12.2, 42.2)),
    mt: () => tenonWest(mortiseSouth(plate()), 12.2, 42.2),
    mm: () => mortiseWest(
      mortiseSouth(plate(), 12.2, 42.6), 12.2, 42.6),
    ttBottom: () => tenonWest(
      tenonSouth(plate(), 12, 42, 5, 11), 12, 42, 5, 11),
    tmBottom: () => mortiseWest(
      tenonSouth(plate(), 12.2, 42.2, 5, 11),
      12, 42.4, 4.8, 11.2),
    // Mixed face: south tenon top (band z7..13,
    // face cheek5), west tenon bottom (band
    // z5..11) — profiles mirror across faces.
    ttMixedFace: () => tenonWest(
      tenonSouth(plate(), 12, 42, 7, 13), 12, 42, 5, 11),
    // Separated adjacent segments, offsets16.
    gap: () => tenonWest(tenonSouth(plate(), 16, 46), 16, 46),
    // Hostile geometry.
    mismatchTT: () => tenonWest(tenonSouth(plate()), 12, 42, 6.5, 11.5),
    interferenceTM: () => mortiseWest(
      tenonSouth(plate(), 12.2, 42.2), 12, 42.4, 6.1, 11.9),
    bottomingTM: () => mortiseWest(
      tenonSouth(plate(), 11, 41), 12, 42.4, 5.8, 12.2, 11),
    overlapTT: () => tenonWest(tenonSouth(plate(), 6, 36), 6, 36),
    overlapTM: () => mortiseWest(
      tenonSouth(plate(), 6, 36), 5.8, 36.2),
    overlapMM: () => mortiseWest(
      mortiseSouth(plate(), 5.8, 36.2), 5.8, 36.2),
    partialCorner: () => tenonWest(tenonSouth(plate(), 0, 30), 12, 42),
    asym: () => tenonWest(tenonSouth(plate(), 6, 36), 20, 50),
    neighbourHole: () => cut(
      mortiseWest(tenonSouth(plate(), 12.2, 42.2)),
      cylZ(27, 16, -1, 3, 22)),
    diagonalTenon: () => {
      // South tenon x48..78 (shoulder waste only
      // east of the chamfer foot x30) + diagonal
      // tenon segment30 length12 band z6..12
      // centred on the SW chamfer wall (30,0)-(0,30):
      // the diagonal segment meets the south segment
      // at the chamfer foot corner.
      let p = plate();
      p = cut(p, box(30, -1, -1, 48, 12, 19));
      p = cut(p, box(78, -1, -1, 121, 12, 19));
      for (const [z0, z1] of [[12, 19], [-1, 6]] as const) {
        let v = box(48, -1, z0, 78, 6, z1);
        v = fuse(v, box(54, -1, z0, 72, 12, z1));
        v = fuse(v, cylZ(54, 6, z0, 6, z1 - z0));
        v = fuse(v, cylZ(72, 6, z0, 6, z1 - z0));
        p = cut(p, v);
      }
      const rot = (s: ShapeHandle) =>
        raw.translate(rotZ(s, 135), 30, 0, 0);
      // Local u along wall, local y = -inward.
      const u0 = 6.21, u1 = 36.21;
      p = cut(p, rot(box(-1, -12, -1, u0, 1, 19)));
      p = cut(p, rot(box(u1, -12, -1, 43.43, 1, 19)));
      for (const [z0, z1] of [[12, 19], [-1, 6]] as const) {
        let v = rot(box(u0, -6, z0, u1, 1, z1));
        v = fuse(v, rot(box(u0 + 6, -12, z0, u1 - 6, 1, z1)));
        const c1 = rot(cylZ(u0 + 6, -6, z0, 6, z1 - z0));
        const c2 = rot(cylZ(u1 - 6, -6, z0, 6, z1 - z0));
        v = fuse(v, c1);
        v = fuse(v, c2);
        p = cut(p, v);
      }
      return p;
    },
    single: () => tenonSouth(plate()),
    plain: () => box(0, 0, 0, 50, 40, 18),
    tonguegroove: () => {
      let p = plate();
      p = cut(p, box(-1, -1, 13, 121, 8, 19));
      p = cut(p, box(-1, -1, -1, 121, 8, 7));
      p = cut(p, box(-1, 61.5, 6.8, 121, 71, 13.2));
      return p;
    },
    fingerjoint: () => {
      let p = plate();
      for (const [z0, z1] of [[-1, 4], [8, 12], [16, 19]] as const) {
        p = cut(p, box(-1, -1, z0, 121, 8, z1));
      }
      for (const [z0, z1] of [[3.8, 8.2], [11.8, 16.2]] as const) {
        p = cut(p, box(-1, 61.5, z0, 121, 71, z1));
      }
      return p;
    },
    halflap: () => {
      let p = cut(plate(), box(-1, -1, 8.8, 121, 12, 19));
      p = cut(p, box(-1, 57.5, -1, 121, 71, 9.2));
      return p;
    },
    tmBottomSheetPart: () => cut(
      mortiseWest(tenonSouth(plate(), 12.2, 42.2, 5, 11),
        12, 42.4, 4.8, 11.2),
      box(85, 30, -1, 110, 55, 4)),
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
  const main = load(steps.get("tmBottomSheetPart")!);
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
const brFlags = (man: PartManifest) =>
  man.flags.filter((f) =>
    f.includes("bridle_not_flown") || f.includes("bridle_ambiguous"));
const BIT = {
  dia_mm: 12, profile_height_mm: 18,
  tenon_thickness_mm: 6, mortise_width_mm: 6.4,
  tenon_length_mm: 12, mortise_depth_mm: 12.2,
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

describe("bridle corner detection (v428bridlecorner)", () => {
  test("default off: corner census byte-identical, no bridle named", async () => {
    const tt = await classify("tt");
    expect(tt.man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D6.00", "PROFILE_THRU",
    ]);
    expect(tt.man.flags.some((f) => f.includes("bridle"))).toBe(false);
    const tm = await classify("tm");
    expect(asLayers(tm.man)).toEqual([]);
    expect(tm.man.flags.some((f) => f.includes("bridle"))).toBe(false);
  }, 180_000);

  test("opt-in tenon+mortise corner: both spans measured to seam, partner records, mating clearance, artifacts consumed", async () => {
    const { man, dxfs } = await classify("tm", FLY);
    const th = asLayers(man);
    expect(th.length).toBe(2);
    const tenon = th.find((l) => l.est.bridle.joint === "tenon")!;
    const mortise = th.find((l) => l.est.bridle.joint === "mortise")!;
    const tr = tenon.est.bridle;
    expect(tr.start_mm).toEqual([12.2, 0]);
    expect(tr.end_mm).toEqual([42.2, 0]);
    expect(tr.termination).toEqual(["step", "step"]);
    expect(tr.width_mm).toBeCloseTo(12, 3);
    expect(tr.span_length_mm).toBeCloseTo(30, 3);
    expect(tr.corner_radius_mm).toBeCloseTo(6, 3);
    expect(tr.mating.clearance_mm).toBeCloseTo(0.4, 3);
    expect(tr.mating.depth_clearance_mm).toBeCloseTo(0.2, 3);
    expect(tr.mating.span_clearance_mm).toBeCloseTo(0.4, 3);
    expect(tr.mating.centre_mismatch_mm).toBeCloseTo(0, 3);
    expect(tr.corners.length).toBe(1);
    expect(tr.corners[0].corner_mm).toEqual([0, 0]);
    expect(tr.corners[0].seam_end_mm[0]).toBeCloseTo(12.2, 3);
    expect(tr.corners[0].seam_end_mm[1]).toBeCloseTo(12, 3);
    expect(tr.corners[0].partner_joint).toBe("mortise");
    expect(tr.corners[0].partner_start_mm).toEqual([0, 12]);
    expect(tr.corners[0].partner_end_mm).toEqual([0, 42.4]);
    expect(tr.corners[0].partner_width_mm).toBeCloseTo(12.2, 3);
    expect(tr.corners[0].partner_band_mm).toBeCloseTo(6.4, 3);
    expect(tr.corners[0].partner_segment_mm).toBeCloseTo(30.4, 3);
    const mr = mortise.est.bridle;
    expect(mr.start_mm).toEqual([0, 12]);
    expect(mr.end_mm).toEqual([0, 42.4]);
    expect(mr.width_mm).toBeCloseTo(12.2, 3);
    expect(mr.mating.clearance_mm).toBeCloseTo(0.4, 3);
    expect(mr.corners.length).toBe(1);
    expect(mr.corners[0].partner_joint).toBe("tenon");
    expect(mr.corners[0].partner_start_mm).toEqual([12.2, 0]);
    expect(mr.corners[0].seam_end_mm[0]).toBeCloseTo(12.2, 3);
    expect(mr.corners[0].seam_end_mm[1]).toBeCloseTo(12, 3);
    expect(dxfs.has(tenon.layer)).toBe(true);
    expect(dxfs.has(mortise.layer)).toBe(true);
    expect(man.layers.some((l) => l.layer.startsWith("POCKET"))).toBe(false);
    const flags = man.flags.filter((f) => f.includes("bridle_detected"));
    expect(flags.length).toBe(2);
    expect(flags.join(" ").toLowerCase()).toContain("corner");
    expect(flags.join(" ").toLowerCase()).toContain("seam");
    expect(flags.join(" ").toLowerCase()).toContain("clearance");
    expect(brFlags(man)).toEqual([]);
  }, 120_000);

  test("opt-in tenon+tenon, mortise+mortise, mortise+tenon corners both flown measured", async () => {
    for (const [name, seam] of [
      ["tt", [12, 12]], ["mm", [12.2, 12.2]], ["mt", [12, 12.2]],
    ] as const) {
      const { man } = await classify(name, FLY);
      const th = asLayers(man);
      expect(th.length).toBe(2);
      for (const l of th) {
        expect(l.est.bridle.corners.length).toBe(1);
        expect(l.est.bridle.corners[0].corner_mm).toEqual([0, 0]);
        expect(l.est.bridle.corners[0].seam_end_mm[0])
          .toBeCloseTo(seam[0], 3);
        expect(l.est.bridle.corners[0].seam_end_mm[1])
          .toBeCloseTo(seam[1], 3);
      }
      expect(brFlags(man)).toEqual([]);
      const flags = man.flags.filter((f) => f.includes("bridle_detected"));
      expect(flags.length).toBe(2);
      expect(flags.join(" ").toLowerCase()).toContain("corner");
    }
    // Same-joint clearance unmeasured named.
    const tt = await classify("tt", FLY);
    expect(tt.man.flags.filter((f) => f.includes("bridle_detected"))
      .join(" ").toLowerCase()).toContain("unmeasured");
    // Mixed corner clearance measured.
    const mt = await classify("mt", FLY);
    const mtTenon = asLayers(mt.man)
      .find((l) => l.est.bridle.joint === "tenon")!;
    expect(mtTenon.est.bridle.mating.clearance_mm).toBeCloseTo(0.4, 3);
  }, 600_000);

  test("bottom corner SIDE_B both, mixed-face corner top+bottom, gap segments fly independent no corner record", async () => {
    const bottom = await classify("tmBottom", FLY);
    const bth = asLayers(bottom.man);
    expect(bth.length).toBe(2);
    expect(bth.every((l) => l.layer.includes("SIDE_B"))).toBe(true);
    expect(bth.every((l) => l.est.bridle.edge === "bottom")).toBe(true);
    expect(bth.every((l) => l.est.bridle.corners.length === 1)).toBe(true);
    const ttBottom = await classify("ttBottom", FLY);
    expect(asLayers(ttBottom.man).length).toBe(2);
    expect(asLayers(ttBottom.man)
      .every((l) => l.est.bridle.corners.length === 1)).toBe(true);
    const mixed = await classify("ttMixedFace", FLY);
    const mth = asLayers(mixed.man);
    expect(mth.length).toBe(2);
    expect(mth.filter((l) => l.est.bridle.edge === "bottom").length).toBe(1);
    expect(mth.every((l) => l.est.bridle.corners.length === 1)).toBe(true);
    const gap = await classify("gap", FLY);
    const gth = asLayers(gap.man);
    expect(gth.length).toBe(2);
    expect(gth.every((l) => !l.est.bridle.corners)).toBe(true);
    expect(brFlags(gap.man)).toEqual([]);
  }, 600_000);

  test("crib bridle bit set flies corner; scotia bit never substituted pair-atomic", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "MT12.00W12.20H18.00", kind: "bridle", dia_mm: 12,
          native_label: "12 mm",
          profile_width_mm: 12.2, profile_height_mm: 18,
          tenon_thickness_mm: 6, mortise_width_mm: 6.4,
          tenon_length_mm: 12, mortise_depth_mm: 12.2,
          tenon_segment_mm: 30, mortise_segment_mm: 30.4,
          corner_radius_mm: 6,
        },
      ],
    });
    const { man } = await classify(
      "tm", { bridle: { fly: true } }, crib as Obj);
    expect(asLayers(man).length).toBe(2);
    expect(man.flags.filter((f) => f.includes("bridle_detected"))
      .join(" ")).toContain("crib");
    const wrong = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "SC38.10W12.20H18.00", kind: "scotia", dia_mm: 38.1,
          native_label: "38.1 mm",
          profile_width_mm: 12.2, profile_height_mm: 18,
          scoop_radius_mm: 6, top_fillet_radius_mm: 3,
          bottom_fillet_radius_mm: 2,
        },
      ],
    });
    const no = await classify(
      "tm", { bridle: { fly: true } }, wrong as Obj);
    expect(asLayers(no.man)).toEqual([]);
    expect(brFlags(no.man).length).toBe(2);
    expect(brFlags(no.man).join(" ").toLowerCase())
      .toMatch(/bridle bit|tool|crib|substitut/);
  }, 240_000);

  test("hostile classify: mismatch/interference/bottoming/overlap/partial/neighbour/diagonal/no-tool/tool-mismatch pair-atomic named, census stands", async () => {
    const cases: [string, Obj, RegExp][] = [
      ["mismatchTT", FLY, /mismatch|profile|thickness|corner/],
      ["interferenceTM",
        { bridle: { fly: true, ...BIT, mortise_width_mm: 5.8 } },
        /interference|clearance|mate|mating/],
      ["bottomingTM",
        { bridle: { fly: true, ...BIT, mortise_depth_mm: 11 } },
        /bottoming|depth|corner|offset|centre/],
      ["overlapTT", FLY, /corner|truncat|sharp|radius|segment|offset/],
      ["overlapTM", FLY, /corner|truncat|offset|segment/],
      ["overlapMM", FLY, /corner|truncat|offset|segment/],
      ["partialCorner", FLY, /partial|corner|truncat|segment/],
      ["neighbourHole", FLY, /neighbour|hole|clearance|land/],
      ["diagonalTenon", FLY, /diagonal|non-perpendicular|corner/],
      ["tm", { bridle: { fly: true } }, /tool|crib|bridle bit/],
      ["tm", { bridle: { fly: true, ...BIT, tenon_thickness_mm: 5 } },
        /tenon thickness|mismatch/],
      ["tm", { bridle: { fly: true, ...BIT, mortise_width_mm: 7 } },
        /mortise width|mismatch/],
      ["tm", { bridle: { fly: true, ...BIT, dia_mm: 32, corner_radius_mm: 16 } },
        /dia|corner|fit|segment/],
    ];
    for (const [name, cfg, re] of cases) {
      const { man } = await classify(name, cfg);
      if (asLayers(man).length !== 0) {
        throw new Error(
          `hostile case ${name}: expected 0 bridle layers, ` +
          `got ${asLayers(man).length}; flags: ` +
          brFlags(man).join(" | "));
      }
      const flags = brFlags(man);
      if (flags.length < 2) {
        throw new Error(
          `hostile case ${name}: expected 2 pair-atomic flags, got ` +
          `${flags.length}; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flags.join(" ").toLowerCase()).toMatch(re);
      expect(flags.join(" ").toLowerCase()).toMatch(
        /pair-atomic|neither|both/,
      );
      expect(flags.join(" ").toLowerCase()).toMatch(
        /remedy|record|remodel|move|hand|router/,
      );
    }
    // Asymmetric offset: south truncated segment
    // named, west segment flies (not a corner pair).
    const asym = await classify("asym", FLY);
    expect(asLayers(asym.man).length).toBe(1);
    expect(brFlags(asym.man).length).toBeGreaterThanOrEqual(1);
    expect(brFlags(asym.man).join(" ").toLowerCase())
      .toMatch(/truncat|sharp|segment|corner|radius/);
  }, 900_000);

  test("single/plain/tonguegroove/fingerjoint/halflap controls unchanged opt-in, no corner record, never double-flown", async () => {
    const single = await classify("single", FLY);
    expect(asLayers(single.man).length).toBe(1);
    expect(asLayers(single.man)[0]!.est.bridle.corners).toBeUndefined();
    for (const name of ["plain", "tonguegroove", "fingerjoint", "halflap"]) {
      const { man } = await classify(name, FLY);
      expect(asLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("bridle"))).toBe(false);
    }
    const both = await classify("tm", { ...FLY, ...TGFLY });
    expect(asLayers(both.man).length).toBe(2);
    expect(
      both.man.layers.filter((l) => l.operation === "tonguegroove"),
    ).toEqual([]);
  }, 600_000);
});

describe("bridle corner e2e", () => {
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
  const E2E = {
    toolplan: {
      tool_change_seconds: 120,
      tabs: { enabled: false, count: 4, length_mm: 5, thickness_mm: 3 },
    },
    dogbone_relief: { fly: true },
  };

  test("top sheet: tenon+mortise corner contours < profile, gcode+sim clean corner preserved clearance as modeled; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("tm")!, { ...E2E, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planBr = chosen(job).layers.filter(
      (l: Obj) => l.operation === "bridle");
    expect(planBr.length).toBe(2);
    expect(planBr[0].note.toLowerCase()).toContain("corner");
    expect(planBr[0].note.toLowerCase()).toContain("clearance");
    const ops = job.toolpaths.operations as Obj[];
    const brIdx = ops.map((o, i) => o.operation === "bridle" ? i : -1)
      .filter((i) => i >= 0);
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(brIdx.length).toBe(2);
    expect(profIdx).toBeGreaterThan(Math.max(...brIdx));
    for (const i of brIdx) {
      expect(ops[i]!.notes.join(" ").toLowerCase()).toContain("corner");
      expect(ops[i]!.notes.join(" ").toLowerCase()).toContain("seam");
      expect(ops[i]!.notes.join(" ").toLowerCase()).toContain("clearance");
    }
    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `bridle corner top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
      "e2e-off", steps.get("tm")!,
      { toolplan: { tool_change_seconds: 120 } },
    );
    const offJob = readJob(off.out);
    expect(offJob.layers.some((l: Obj) => l.operation === "bridle"))
      .toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("bridle")))
      .toBe(false);
  }, 300_000);

  test("bottom sheet: side-B tenon+mortise corner < side-B profile, gcode+sim both setups clean", async () => {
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
      console.log("bridle corner bottom flags: " + job.flags.filter(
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
      `bridle corner bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom corner stripped + named both, no bridle cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("tmBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const ops = job.toolpaths.operations as Obj[];
    expect(ops.filter((o) => o.operation === "bridle")).toEqual([]);
    const strip = (job.flags as string[]).filter((f) =>
      f.includes("bridle_not_flown"));
    expect(strip.length).toBeGreaterThanOrEqual(2);
    expect(strip.join(" ").toLowerCase()).toMatch(/flip|side-b/);
    expect(strip.join(" ").toLowerCase()).toMatch(/corner|pair/);
  }, 300_000);

  test("hostile corner record + corner-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("tm")!,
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

    const patches: ((rec: Obj) => void)[] = [
      (rec) => { rec.corners[0].corner_mm = [2, 0]; },
      (rec) => { rec.corners[0].seam_end_mm = [15, 12]; },
      (rec) => { rec.corners[0].partner_joint = rec.joint; },
      (rec) => { rec.corners[0].partner_start_mm = [0, 14]; },
      (rec) => { rec.corners[0].partner_width_mm = 10; },
      (rec) => { rec.corners[0].partner_band_mm = 5; },
      (rec) => { rec.corners[0].partner_segment_mm = 28; },
      (rec) => { rec.corners[0].partner_normal_mm = [1, 0]; },
      (rec) => { delete rec.corners; },
    ];
    for (const [pi, patch] of patches.entries()) {
      const hostile = JSON.parse(pristine) as Obj;
      patch(hostile.layers.find((l: Obj) => l.operation === "bridle")
        .est.bridle);
      writeFileSync(jobPath, JSON.stringify(hostile));
      let rejected = false;
      try {
        await cmdToolpaths(ctx, { job_dir: out });
      } catch (e) {
        rejected = /bridle/.test(String(e));
      }
      if (!rejected) {
        throw new Error(
          `hostile patch ${pi} did not refuse in generator`);
      }
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("bridle");
    }
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in corner square: generator refuses by name, nothing silently cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("tm")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const th = job.layers.find((l: Obj) => l.operation === "bridle");
    expect(th).toBeDefined();
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP", x_mm: 12.2, y_mm: 12,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/bridle.*clamp|clamp.*bridle/i);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);
});
