// v428thumbnailedge — modeled thumbnail edge profile
// flown opt-in (Round 35 refill).
//
// Verify-first on base v4 2cc08658 (probe, TMPDIR=
// tmp-scratch, node_modules copied from beadedge
// sibling, never bun install; raw-kernel plate
// 120x70x20, south top thumbnail: convex quarter-
// ellipse crown semi-axes a=10 (across) b=4 (height),
// centre (y=12,z=16), face point (y=12,z=20) tangent
// to the top face, crown foot (y=2,z=16) tangent
// vertical, plain shoulder plane y=2 z14..16, concave
// shoulder fillet R2 centre (y=0,z=14) from (y=2,z=14)
// to wall point (y=0,z=12), wall y=0 below; profile
// width 12 height 8):
// - top: FACING + PROFILE_THRU bbox [0,0,120,70] +
//   POST-PROCESS router_table fillet R2.00 +
//   POST-PROCESS cnc_3d sculpted surface
//   GeomAbs_SurfaceOfExtrusion (roundover radius not
//   measurable) at outer top edge + PROFILE OUTLINE
//   DIFFERS 17%; no thumbnail named, crown a/b, fillet
//   radius, shoulder, width/height/span unnamed — the
//   edge read as unnamed sculpted/3D-raster + router-
//   table post work, clearing would scallop the crown.
// - bottom (mirrored): FACING + PROFILE_THRU + post
//   cnc_3d sculpted at outer bottom edge + router
//   fillet R2 + outline differs 17%.
// - partial (span x30..90 step terminations):
//   PROFILE_THRU + post router fillet R2 + cnc_3d
//   sculpted at face (60,19.1) Z13.17.
// - ownership check vs roundover/bead: the crown face
//   is an extrusion (ellipse) surface, not a cylinder
//   — a roundover quarter-arc, bead half-round, cove
//   concave arc and ogee S-curve are all circular-arc
//   cylinders with a != b impossible; the ellipse
//   crown (a=10 != b=4) rolling into a concave fillet
//   + shoulder at the wall is indistinguishable from
//   none of them, so thumbnail is a distinct form-bit
//   profile, never double-flown (controls below).
// - thumbnail config key: unknown-key refusal today
//   (validatePreferences).
//
// Slice shape (M2): opt-in ONLY (config
// thumbnail.fly=true, default off byte-identical).
// The classifier measures each modeled thumbnail edge
// from the solid faces (concave shoulder-fillet
// cylinder centre on the wall plane, shoulder plane,
// ellipse-extrusion crown face whose sampled profile
// fits the measured semi-axes/centre; span endpoints
// + termination kind, profile width/height, crown
// a/b + centre, fillet radius + centre, shoulder
// height, face — never assumed) and flies it in ONE
// contour pass before profile only with a recorded
// config/crib thumbnail bit whose profile matches the
// measured edge and whose diameter leaves a positive
// bearing radius (dia/2 - width): tool data never
// invented, roundover/bead/cove/ogee/core-box/ball
// bits never silently substituted. Post artifacts
// consumed, profile corrected to the wall outline,
// crown surface preserved, each edge named
// flag+plan+op note. Bottom thumbnail flies side-B
// only in a ready flip, mirrored; no-flip strip+name,
// never side A. No tool / profile mismatch / partial
// step span / (adjacent perpendicular thumbnail
// corners miter since v428thumbnailmitercorner,
// covered there) /
// neighbour clearance / clamp-tab-registration
// collision / hostile record: thumbnail_not_flown /
// thumbnail_ambiguous named with binding
// reason+remedy, census stands, never guessed;
// roundover/chamfer/cove/ogee/bead/plain ownership
// unchanged, never double-flown. Sim declares exactly
// the validated thumbnail void volume from the
// measured record; hostile record/tool mismatch fail
// by name; undeclared overcut still gouge/oopsie.
//
// E2E LEGS: top sheet thumbnail contour < profile,
// gcode verified, sim ok gouge 0 failed_probes 0
// crown preserved; bottom sheet side-B thumbnail <
// side-B profile both setups; flag-off byte-identical;
// no-flip bottom stripped+named; hostile
// record/moves/clamp refuse by name.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/thumbnail_edge.test.ts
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
  root = mkdtempSync(join(SCRATCH, "thumbnailedge-"));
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
  const cylX = (r: number, len: number, x0: number, y: number, z: number) =>
    raw.translate(
      raw.rotate(raw.makeCylinder(r, len),
        { point: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 1, z: 0 } },
        Math.PI / 2),
      x0, y, z);
  const cylZ = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const plate = () => box(0, 0, 0, 120, 70, 20);
  const inter = (b: ShapeHandle, disc: ShapeHandle, big: ShapeHandle) =>
    cut(b, cut(big, disc));
  // South top thumbnail cutter, span x in [xa,xb]:
  // profile (y,z) wall point (0,12) -> fillet R2
  // centre (0,14) -> (2,14) -> shoulder (2,16) ->
  // ellipse crown centre (12,16) a10 b4 -> face
  // (12,20) -> (12,21) -> (-1,21) -> (-1,12) -> close.
  const southCutter = (xa = -1, xb = 121): ShapeHandle => {
    const P = (y: number, z: number) => ({ x: xa, y, z });
    const edges = [
      raw.makeArcEdge(P(0, 12), P(1.41421356, 12.58578644), P(2, 14)),
      raw.makeLineEdge(P(2, 14), P(2, 16)),
      raw.makeEllipseArc(
        { x: xa, y: 12, z: 16 }, { x: 1, y: 0, z: 0 },
        10, 4, Math.PI / 2, Math.PI, { x: 0, y: 1, z: 0 }),
      raw.makeLineEdge(P(12, 20), P(12, 21)),
      raw.makeLineEdge(P(12, 21), P(-1, 21)),
      raw.makeLineEdge(P(-1, 21), P(-1, 12)),
      raw.makeLineEdge(P(-1, 12), P(0, 12)),
    ];
    return raw.extrude(
      raw.makeFace(raw.makeWire(edges)), xb - xa, 0, 0);
  };
  const southTop = (xa = -1, xb = 121) =>
    cut(plate(), southCutter(xa, xb));
  const rotZ = (s: ShapeHandle, deg: number, cx = 0, cy = 0) =>
    raw.rotate(s,
      { point: { x: cx, y: cy, z: 0 }, direction: { x: 0, y: 0, z: 1 } },
      (deg * Math.PI) / 180);
  const northCutter = () => rotZ(southCutter(), 180, 60, 35);
  const westCutter = () =>
    raw.translate(rotZ(southCutter(), -90), 0, 70, 0);
  const southBottom = (): ShapeHandle => {
    const P = (y: number, z: number) => ({ x: -1, y, z });
    const edges = [
      raw.makeArcEdge(P(0, 8), P(1.41421356, 7.41421356), P(2, 6)),
      raw.makeLineEdge(P(2, 6), P(2, 4)),
      raw.makeEllipseArc(
        { x: -1, y: 12, z: 4 }, { x: 1, y: 0, z: 0 },
        10, 4, Math.PI, (3 * Math.PI) / 2, { x: 0, y: 1, z: 0 }),
      raw.makeLineEdge(P(12, 0), P(12, -1)),
      raw.makeLineEdge(P(12, -1), P(-1, -1)),
      raw.makeLineEdge(P(-1, -1), P(-1, 8)),
      raw.makeLineEdge(P(-1, 8), P(0, 8)),
    ];
    return cut(plate(), raw.extrude(
      raw.makeFace(raw.makeWire(edges)), 122, 0, 0));
  };
  // Bead control (half-round + quirk, bead ownership).
  const beadTop = (): ShapeHandle => {
    let p = cut(plate(), cut(
      box(-1, -1, 9, 121, 4, 21), cylX(4, 126, -3, 4, 13)));
    return cut(p, inter(
      box(-1, 4, 17, 121, 8, 21), cylX(3, 126, -3, 4, 20),
      box(-3, -10, 10, 123, 20, 30)));
  };
  // Cove control (single concave arc to the wall).
  const coveTop = () => cut(plate(), cut(
    box(-1, -1, 12, 121, 9, 21),
    cut(box(-3, -30, 10, 123, 30, 35), cylX(8, 124, -2, 0, 20))));
  // Ogee S-curve control (concave+convex pair).
  const R = Math.sqrt(200);
  const ogeeTop = () => {
    const up = cut(box(-1, -1, 12, 121, 9, 21),
      cut(box(-3, -30, 10, 123, 30, 35), cylX(R, 124, -2, -6, 22)));
    const lo = cut(box(-1, -1, 4, 121, 9, 12), cylX(R, 124, -2, 14, 2));
    return cut(cut(plate(), up), lo);
  };
  // Exact top-roundover solid (convex control).
  const topRound = (W: number, D: number, T: number, r: number) => {
    const fuseAll = (parts: ShapeHandle[]) => {
      let p = parts[0]!;
      for (const q of parts.slice(1)) p = solid(raw.fuse(p, q));
      return p;
    };
    const sphere = (rr: number, x: number, y: number, z: number) =>
      raw.translate(raw.makeSphere(rr), x, y, z);
    const cylY = (rr: number, len: number, x: number, y0: number, z: number) =>
      raw.translate(
        raw.rotate(raw.makeCylinder(rr, len),
          { point: { x: 0, y: 0, z: 0 }, direction: { x: 1, y: 0, z: 0 } },
          -Math.PI / 2),
        x, y0, z);
    const keep = fuseAll([
      box(r, r, T - r, W - r, D - r, T + 1),
      cylX(r, W - 2 * r, r, r, T - r), cylX(r, W - 2 * r, r, D - r, T - r),
      cylY(r, D - 2 * r, r, r, T - r), cylY(r, D - 2 * r, W - r, r, T - r),
      sphere(r, r, r, T - r), sphere(r, W - r, r, T - r),
      sphere(r, r, D - r, T - r), sphere(r, W - r, D - r, T - r),
    ]);
    const wedge = cut(box(-1, -1, T - r, W + 1, D + 1, T + 1), keep);
    return cut(box(0, 0, 0, W, D, T), wedge);
  };
  const variants: Record<string, () => ShapeHandle> = {
    top: () => southTop(),
    partial: () => southTop(30, 90),
    twoEdges: () => cut(southTop(), northCutter()),
    west: () => cut(plate(), westCutter()),
    adjacent: () => cut(southTop(), westCutter()),
    bottom: () => southBottom(),
    neighbourHole: () => cut(southTop(), cylZ(60, 16, -1, 3, 22)),
    bottomSheetPart: () => cut(
      southBottom(), box(85, 30, -1, 110, 55, 4)),
    bead: () => beadTop(),
    cove: () => coveTop(),
    ogee: () => ogeeTop(),
    chamfer: () => {
      const pts = [
        { x: -1, y: -1, z: 11 }, { x: -1, y: 5, z: 17 },
        { x: -1, y: -1, z: 21 },
      ];
      const face = raw.makeFace(raw.makeWire(
        pts.map((p, i) => raw.makeLineEdge(p, pts[(i + 1) % 3])),
      ));
      return cut(plate(), raw.extrude(face, 122, 0, 0));
    },
    roundover: () => topRound(100, 60, 12, 3),
    plain: () => box(0, 0, 0, 50, 40, 20),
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

const thLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "thumbnail") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const BIT = {
  dia_mm: 31.75, profile_width_mm: 12, profile_height_mm: 8,
  crown_a_mm: 10, crown_b_mm: 4, fillet_radius_mm: 2,
};
const FLY = { thumbnail: { fly: true, ...BIT } };

describe("thumbnail edge detection (v428thumbnailedge)", () => {
  test("config: thumbnail.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences({ thumbnail: FLY.thumbnail }, "test") as Obj;
    expect(ok.thumbnail.fly).toBe(true);
    expect(() =>
      validatePreferences({ thumbnail: { fly: "yes" } }, "test"),
    ).toThrow(/thumbnail/);
    expect(() =>
      validatePreferences(
        { thumbnail: { fly: true, dia_mm: -31.75 } }, "test"),
      ).toThrow(/thumbnail/);
    expect(() =>
      validatePreferences(
        { thumbnail: { fly: true, dia_mm: 31.75 } }, "test"),
      ).toThrow(/thumbnail/);
    expect(() =>
      validatePreferences(
        { thumbnail: { fly: true, ball_dia_mm: 12 } }, "test"),
      ).toThrow(/thumbnail/);
  });

  test("default off: base census byte-identical, thumbnail unnamed sculpted+post work", async () => {
    const { man } = await classify("top");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "FACING", "PROFILE_THRU",
    ]);
    expect(thLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("thumbnail"))).toBe(false);
    expect(flagWith(man, "POST-PROCESS")).toBeDefined();
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 120, 70]);
    const bottom = await classify("bottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual([
      "FACING", "PROFILE_THRU",
    ]);
    expect(thLayers(bottom.man)).toEqual([]);
    expect(bottom.man.flags.some((f) => f.includes("thumbnail"))).toBe(false);
    expect(flagWith(bottom.man, "POST-PROCESS")).toBeDefined();
  }, 120_000);

  test("opt-in + config thumbnail bit: THUMBNAIL measured, post consumed, profile wall outline", async () => {
    const { man, dxfs } = await classify("top", FLY);
    const th = thLayers(man);
    expect(th.length).toBe(1);
    expect(th[0]!.layer).toContain("THUMBNAIL");
    const rec = th[0]!.est.thumbnail;
    expect(rec.start_mm).toEqual([0, 0]);
    expect(rec.end_mm).toEqual([120, 0]);
    expect(rec.termination).toEqual(["corner", "corner"]);
    expect(rec.width_mm).toBeCloseTo(12, 3);
    expect(rec.height_mm).toBeCloseTo(8, 3);
    expect(rec.crown_a_mm).toBeCloseTo(10, 3);
    expect(rec.crown_b_mm).toBeCloseTo(4, 3);
    expect(rec.crown_centre_mm[0]).toBeCloseTo(12, 3);
    expect(rec.crown_centre_mm[1]).toBeCloseTo(4, 3);
    expect(rec.fillet_radius_mm).toBeCloseTo(2, 3);
    expect(rec.fillet_centre_mm[0]).toBeCloseTo(0, 3);
    expect(rec.fillet_centre_mm[1]).toBeCloseTo(2, 3);
    expect(rec.shoulder_mm).toBeCloseTo(2, 3);
    expect(rec.span_length_mm).toBeCloseTo(120, 3);
    expect(rec.tool.dia_mm).toBeCloseTo(31.75, 3);
    expect(rec.edge).toBeUndefined();
    expect(dxfs.has(th[0]!.layer)).toBe(true);
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 120, 70]);
    const flag = flagWith(man, "thumbnail_detected")!;
    expect(flag.toLowerCase()).toContain("thumbnail");
    expect(flag.toLowerCase()).toContain("crown");
    expect(flag.toLowerCase()).toContain("fillet");
    expect(flagWith(man, "POST-PROCESS")).toBeUndefined();
    expect(flagWith(man, "thumbnail_not_flown")).toBeUndefined();
  }, 60_000);

  test("two opposite edges + west edge: each measured, own named layer", async () => {
    const two = await classify("twoEdges", FLY);
    expect(thLayers(two.man).length).toBe(2);
    expect(new Set(thLayers(two.man).map((l) => l.layer)).size).toBe(2);
    expect(
      two.man.flags.filter((f) => f.includes("thumbnail_detected")).length,
    ).toBe(2);
    const west = await classify("west", FLY);
    expect(thLayers(west.man).length).toBe(1);
    const rec = thLayers(west.man)[0]!.est.thumbnail;
    expect(rec.span_length_mm).toBeCloseTo(70, 3);
    expect(rec.width_mm).toBeCloseTo(12, 3);
  }, 120_000);

  test("crib thumbnail bit flies without config tool data; roundover/bead/cove/ogee/core-box bits never substituted", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "TH31.75W12.00H8.00", kind: "thumbnail", dia_mm: 31.75,
          native_label: "31.75 mm",
          profile_width_mm: 12, profile_height_mm: 8,
          crown_a_mm: 10, crown_b_mm: 4, fillet_radius_mm: 2,
        },
      ],
    });
    const { man } = await classify(
      "top", { thumbnail: { fly: true } }, crib as Obj);
    expect(thLayers(man).length).toBe(1);
    expect(flagWith(man, "thumbnail_detected")).toContain("crib");
    const wrongBits = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "RB31.75R4.00", kind: "radius-bit", dia_mm: 31.75,
          native_label: "31.75 mm", radius_mm: 4,
        },
        {
          id: "BD31.75W12.00H8.00", kind: "bead", dia_mm: 31.75,
          native_label: "31.75 mm",
          profile_width_mm: 12, profile_height_mm: 8,
          bead_radius_mm: 4, quirk_radius_mm: 2,
        },
        {
          id: "CV31.75W12.00H8.00", kind: "cove", dia_mm: 31.75,
          native_label: "31.75 mm",
          profile_width_mm: 12, profile_height_mm: 8,
          radius_mm: 4,
        },
        {
          id: "OG31.75W12.00H8.00", kind: "ogee", dia_mm: 31.75,
          native_label: "31.75 mm",
          profile_width_mm: 12, profile_height_mm: 8,
          concave_radius_mm: 2, convex_radius_mm: 4,
        },
        {
          id: "CB16.00", kind: "core-box", dia_mm: 16,
          native_label: "16 mm",
        },
      ],
    });
    const no = await classify(
      "top", { thumbnail: { fly: true } }, wrongBits as Obj);
    expect(thLayers(no.man)).toEqual([]);
    const flag = flagWith(no.man, "thumbnail_not_flown")!;
    expect(flag.toLowerCase()).toMatch(/thumbnail bit|tool|crib/);
  }, 120_000);

  test("bottom thumbnail: SIDE_B layer measured, post consumed", async () => {
    const { man } = await classify("bottom", FLY);
    const th = thLayers(man);
    expect(th.length).toBe(1);
    expect(th[0]!.layer).toContain("THUMBNAIL_SIDE_B");
    expect(th[0]!.est.thumbnail.edge).toBe("bottom");
    expect(th[0]!.est.thumbnail.width_mm).toBeCloseTo(12, 3);
    expect(th[0]!.est.thumbnail.height_mm).toBeCloseTo(8, 3);
    const flag = flagWith(man, "thumbnail_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
    expect(flagWith(man, "POST-PROCESS")).toBeUndefined();
  }, 60_000);

  test("hostile classify: no tool/profile mismatch/bearing/partial step/neighbour named, census stands", async () => {
    const cases: [string, Obj, RegExp][] = [
      ["top", { thumbnail: { fly: true } }, /tool|crib|thumbnail bit/],
      ["top", { thumbnail: { fly: true, ...BIT, profile_width_mm: 11 } }, /width|profile|mismatch/],
      ["top", { thumbnail: { fly: true, ...BIT, profile_height_mm: 7 } }, /height|profile|mismatch/],
      ["top", { thumbnail: { fly: true, ...BIT, crown_a_mm: 9 } }, /crown|mismatch/],
      ["top", { thumbnail: { fly: true, ...BIT, crown_b_mm: 3 } }, /crown|mismatch/],
      ["top", { thumbnail: { fly: true, ...BIT, fillet_radius_mm: 3 } }, /fillet|radius|mismatch/],
      ["top", { thumbnail: { fly: true, ...BIT, dia_mm: 20 } }, /dia|bearing|width/],
      ["partial", FLY, /partial|step|termination|span/],
      ["neighbourHole", FLY, /neighbour|hole|clearance/],
    ];
    for (const [name, cfg, re] of cases) {
      const { man } = await classify(name, cfg);
      expect(thLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("thumbnail_not_flown") || f.includes("thumbnail_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name} cfg ${JSON.stringify(cfg)}: no ` +
          `thumbnail_not_flown/ambiguous flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag!.toLowerCase()).toMatch(re);
      expect(flag!.toLowerCase()).toMatch(
        /remedy|record|remodel|move|hand|router/,
      );
    }
  }, 600_000);

  test("roundover/chamfer/cove/ogee/bead/plain controls unchanged opt-in, no thumbnail flag; both-opt-ins never double-fly", async () => {
    for (const name of ["roundover", "chamfer", "cove", "ogee", "bead", "plain"]) {
      const { man } = await classify(name, FLY);
      expect(thLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("thumbnail"))).toBe(false);
    }
    const both = await classify("top", {
      ...FLY,
      bead: {
        fly: true, dia_mm: 31.75, profile_width_mm: 12,
        profile_height_mm: 8, bead_radius_mm: 4,
        quirk_radius_mm: 2,
      },
      cove: {
        fly: true, dia_mm: 31.75, profile_width_mm: 12,
        profile_height_mm: 8, radius_mm: 2,
      },
      ogee: {
        fly: true, dia_mm: 31.75, profile_width_mm: 12,
        profile_height_mm: 8, concave_radius_mm: 2,
        convex_radius_mm: 4,
      },
      roundover: { fly: true, ball_dia_mm: 12 },
      chamfer: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 12.7 },
    });
    expect(thLayers(both.man).length).toBe(1);
    expect(
      both.man.layers.filter(
        (l) => l.operation === "cove" || l.operation === "ogee" ||
          l.operation === "bead" || l.operation === "roundover" ||
          l.operation === "chamfer"),
    ).toEqual([]);
  }, 300_000);
});

describe("thumbnail edge e2e", () => {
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

  test("top sheet: thumbnail contour pass < profile, gcode+sim clean crown preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planTh = chosen(job).layers.find((l: Obj) => l.operation === "thumbnail");
    expect(planTh).toBeDefined();
    expect(planTh.kind).toBe("thumbnail");
    expect(planTh.note.toLowerCase()).toContain("thumbnail");
    const ops = job.toolpaths.operations as Obj[];
    const thIdx = ops.findIndex((o) => o.operation === "thumbnail");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(thIdx).toBeGreaterThanOrEqual(0);
    expect(profIdx).toBeGreaterThan(thIdx);
    const moves = ops[thIdx]!.moves as Obj[];
    const feeds = moves.filter((m) => m.t === "feed");
    // Contour traverse along the south edge at tip
    // Z12 (wall point), centre offset outside the wall
    // by the bearing radius 3.875 (sheet layout offset
    // unknown: relative span/z asserted).
    const tipFeeds = feeds.filter((m) => Math.abs(m.z - 12) < 0.01);
    expect(tipFeeds.length).toBeGreaterThanOrEqual(2);
    const xs = tipFeeds.map((m) => m.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThanOrEqual(120);
    expect(ops[thIdx]!.notes.join(" ").toLowerCase()).toContain("thumbnail");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `thumbnail top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
    expect(offJob.layers.some((l: Obj) => l.operation === "thumbnail")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("thumbnail"))).toBe(false);
  }, 300_000);

  test("bottom sheet: side-B thumbnail < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 },
        clamp_margin_mm: 45, web_min_mm: 40, ...FLY },
      "320x175x20",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planTh = chosen(job).layers.find((l: Obj) => l.operation === "thumbnail");
    if (!planTh) {
      console.log("thumbnail bottom flags: " + job.flags.filter(
        (f: string) => /thumbnail|SIDE-B/i.test(f)).join(" | "));
    }
    expect(planTh).toBeDefined();
    expect(planTh.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const thIdx = ops.findIndex((o) => o.operation === "thumbnail");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planTh.layer.split("__")[0]),
    );
    expect(thIdx).toBeGreaterThanOrEqual(0);
    expect(ops[thIdx]!.side).toBe("B");
    expect(profIdx).toBeGreaterThan(thIdx);
    expect(job.flags.some((f: string) => f.includes("thumbnail_not_flown"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `thumbnail bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom thumbnail stripped + named, no thumbnail cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("thumbnail_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some((l: Obj) => l.operation === "thumbnail")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "thumbnail")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);

  test("hostile record + crown-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const crownCut = JSON.parse(pristine) as Obj;
    for (const o of crownCut.toolpaths.operations) {
      if (o.operation !== "thumbnail") continue;
      for (const m of o.moves) if (m.t === "feed" && m.z < 21) m.y += 3;
    }
    writeFileSync(jobPath, JSON.stringify(crownCut));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie"),
    ).toBe(true);

    for (const patch of [
      { width_mm: 11 },
      { height_mm: 7 },
      { crown_a_mm: 9 },
      { crown_b_mm: 3 },
      { fillet_radius_mm: 3 },
      { crown_centre_mm: [10, 4] },
      { span_length_mm: 60 },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find((l: Obj) => l.operation === "thumbnail")
          .est.thumbnail,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/thumbnail/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("thumbnail");
    }
    const hostileTool = JSON.parse(pristine) as Obj;
    hostileTool.layers.find((l: Obj) => l.operation === "thumbnail")
      .est.thumbnail.tool.profile_width_mm = 11;
    writeFileSync(jobPath, JSON.stringify(hostileTool));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/thumbnail/);
    const simTool = simVerifyEnvelope(out) as Obj;
    expect(simTool.ok).toBe(false);
    expect(JSON.stringify(simTool)).toContain("thumbnail");
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in thumbnail band: generator refuses by name, nothing silently cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const th = job.layers.find((l: Obj) => l.operation === "thumbnail");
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
      .rejects.toThrow(/thumbnail.*clamp|clamp.*thumbnail/i);
  }, 300_000);
});
