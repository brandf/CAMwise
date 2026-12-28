// v428astragaledge — modeled astragal edge profile
// flown opt-in (Round 36 refill).
//
// Verify-first on base v4 c34a35a7 (probe, TMPDIR=
// tmp-scratch, node_modules copied beadedge sibling,
// never bun install; raw-kernel plate 120x70x20,
// south top astragal: ledge plane y0..7 z6, concave
// bottom quirk/fillet R3 centre (y4,z6) arc (7,6)->
// (4,9), convex half-round R4 centre (y4,z13) arc
// (4,9)->(0,13)->(4,17), concave top quirk R3 centre
// (y4,z20) arc (4,17)->(7,20), face y>=7 z20, wall
// y0 below z6; profile width 7 height 14):
// - top: POCKET_D14.00 bbox [0,0,120,7] +
//   PROFILE_THRU bbox [0,0,120,70] + POST-PROCESS
//   hand_router fillet R3 at pocket top edge (floor
//   Z6) x2 + router_table fillet R4 outer edge x2 +
//   PROFILE OUTLINE DIFFERS 10%; no astragal named,
//   half-round/quirk radii+centres, ledge,
//   width/height/span unnamed — the edge read as a
//   rebate pocket + unnamed router post work,
//   clearing would scallop the half-round.
// - bottom (mirrored): PROFILE_THRU + POCKET NOT
//   FROM TOP (floor Z14) + post fillets R3/R4 +
//   outline differs 10%.
// - partial (span x30..90 step): POCKET_D14.00
//   bbox [30,0,90,7] + PROFILE_THRU + post R3/R4.
// - ownership vs bead: bead opt-in with a recorded
//   bead bit matching the upper profile (W7 H11 R4
//   quirk3) does NOT claim the astragal — no bead
//   layer/flag, census unchanged. Geometry is
//   distinct: bead foot sits on a ledge at the wall
//   point with a single top quirk; astragal carries
//   a second concave quirk below the half-round
//   rolling into an inset ledge plane (bead centre
//   height qb+R, not R). Distinct form-bit profile,
//   never double-flown (controls below).
// - astragal config key: unknown-key refusal today
//   (validatePreferences).
//
// Slice shape (M2): opt-in ONLY (config
// astragal.fly=true, default off byte-identical).
// Classifier measures each modeled astragal edge
// from solid faces (two concave horizontal-axis
// quirk cylinders centred on ledge/face planes,
// convex half-round cylinder between them, ledge
// plane; span endpoints+termination, profile
// width/height, half-round radius+centre, both
// quirk radii+centres, ledge, face top/bottom —
// never assumed) and flies ONE contour pass before
// profile only with recorded config/crib astragal
// bit whose profile/radii match measured edge and
// dia/2-width bearing positive; tool data never
// invented, bead/roundover/cove/ogee/astragal/
// core-box/ball never silently substituted.
// Pocket/post artifacts consumed, profile wall
// outline, half-round surface preserved, each edge
// named flag+plan+op note. Bottom astragal side-B
// only in ready flip mirrored; no-flip strip+name
// never side A. No tool/mismatch/partial/adjacent/
// neighbour/clamp-tab-registration/hostile:
// astragal_not_flown/ambiguous binding
// reason+remedy census stands; bead/astragal/
// roundover/chamfer/cove/ogee/plain ownership
// unchanged never double-flown. Sim declares
// exactly validated astragal void volume from
// measured record; hostile fails by name;
// undeclared overcut gouge/oopsie.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/astragal_edge.test.ts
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
  root = mkdtempSync(join(SCRATCH, "astragaledge-"));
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
  // South top astragal cutter, span x in [xa,xb]:
  // profile (y,z) ledge (0,6)->(7,6), bottom quirk
  // R3 centre (4,6) -> (4,9), half-round R4 centre
  // (4,13) -> (0,13) -> (4,17), top quirk R3 centre
  // (4,20) -> (7,20) -> (7,21) -> (-1,21) ->
  // (-1,6) -> close.
  const southCutter = (xa = -1, xb = 121): ShapeHandle => {
    const P = (y: number, z: number) => ({ x: xa, y, z });
    const edges = [
      raw.makeLineEdge(P(0, 6), P(7, 6)),
      raw.makeArcEdge(P(7, 6), P(6.12132034, 8.12132034), P(4, 9)),
      raw.makeArcEdge(P(4, 9), P(0, 13), P(4, 17)),
      raw.makeArcEdge(P(4, 17), P(6.12132034, 17.87867966), P(7, 20)),
      raw.makeLineEdge(P(7, 20), P(7, 21)),
      raw.makeLineEdge(P(7, 21), P(-1, 21)),
      raw.makeLineEdge(P(-1, 21), P(-1, 6)),
      raw.makeLineEdge(P(-1, 6), P(0, 6)),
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
    const P = (y: number, z: number) => ({ x: -1, y, z: 20 - z });
    const edges = [
      raw.makeLineEdge(P(0, 6), P(7, 6)),
      raw.makeArcEdge(P(7, 6), P(6.12132034, 8.12132034), P(4, 9)),
      raw.makeArcEdge(P(4, 9), P(0, 13), P(4, 17)),
      raw.makeArcEdge(P(4, 17), P(6.12132034, 17.87867966), P(7, 20)),
      raw.makeLineEdge(P(7, 20), P(7, 21)),
      raw.makeLineEdge(P(7, 21), P(-1, 21)),
      raw.makeLineEdge(P(-1, 21), P(-1, 6)),
      raw.makeLineEdge(P(-1, 6), P(0, 6)),
    ];
    return cut(plate(), raw.extrude(
      raw.makeFace(raw.makeWire(edges)), 122, 0, 0));
  };
  // Thumbnail control (ellipse crown + shoulder).
  const thumbnailTop = (): ShapeHandle => {
    const P = (y: number, z: number) => ({ x: -1, y, z });
    const edges = [
      raw.makeArcEdge(P(0, 12), P(1.41421356, 12.58578644), P(2, 14)),
      raw.makeLineEdge(P(2, 14), P(2, 16)),
      raw.makeEllipseArc(
        { x: -1, y: 12, z: 16 }, { x: 1, y: 0, z: 0 },
        10, 4, Math.PI / 2, Math.PI, { x: 0, y: 1, z: 0 }),
      raw.makeLineEdge(P(12, 20), P(12, 21)),
      raw.makeLineEdge(P(12, 21), P(-1, 21)),
      raw.makeLineEdge(P(-1, 21), P(-1, 12)),
      raw.makeLineEdge(P(-1, 12), P(0, 12)),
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
    neighbourHole: () => cut(southTop(), cylZ(60, 11, -1, 3, 22)),
    bottomSheetPart: () => cut(
      southBottom(), box(85, 30, -1, 110, 55, 4)),
    bead: () => beadTop(),
    thumbnail: () => thumbnailTop(),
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

const asLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "astragal") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const BIT = {
  dia_mm: 31.75, profile_width_mm: 7, profile_height_mm: 14,
  bead_radius_mm: 4, top_quirk_radius_mm: 3,
  bottom_quirk_radius_mm: 3,
};
const FLY = { astragal: { fly: true, ...BIT } };

describe("astragal edge detection (v428astragaledge)", () => {
  test("config: astragal.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences({ astragal: FLY.astragal }, "test") as Obj;
    expect(ok.astragal.fly).toBe(true);
    expect(() =>
      validatePreferences({ astragal: { fly: "yes" } }, "test"),
    ).toThrow(/astragal/);
    expect(() =>
      validatePreferences(
        { astragal: { fly: true, dia_mm: -31.75 } }, "test"),
      ).toThrow(/astragal/);
    expect(() =>
      validatePreferences(
        { astragal: { fly: true, dia_mm: 31.75 } }, "test"),
      ).toThrow(/astragal/);
    expect(() =>
      validatePreferences(
        { astragal: { fly: true, ball_dia_mm: 12 } }, "test"),
      ).toThrow(/astragal/);
  });

  test("default off: base census byte-identical, astragal unnamed sculpted+post work", async () => {
    const { man } = await classify("top");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D14.00", "PROFILE_THRU",
    ]);
    expect(asLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("astragal"))).toBe(false);
    expect(flagWith(man, "POST-PROCESS")).toBeDefined();
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 120, 70]);
    const bottom = await classify("bottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual([
      "PROFILE_THRU",
    ]);
    expect(asLayers(bottom.man)).toEqual([]);
    expect(bottom.man.flags.some((f) => f.includes("astragal"))).toBe(false);
    expect(flagWith(bottom.man, "POST-PROCESS")).toBeDefined();
  }, 120_000);

  test("opt-in + config astragal bit: ASTRAGAL measured, post consumed, profile wall outline", async () => {
    const { man, dxfs } = await classify("top", FLY);
    const th = asLayers(man);
    expect(th.length).toBe(1);
    expect(th[0]!.layer).toContain("ASTRAGAL");
    const rec = th[0]!.est.astragal;
    expect(rec.start_mm).toEqual([0, 0]);
    expect(rec.end_mm).toEqual([120, 0]);
    expect(rec.termination).toEqual(["corner", "corner"]);
    expect(rec.width_mm).toBeCloseTo(7, 3);
    expect(rec.height_mm).toBeCloseTo(14, 3);
    expect(rec.bead_radius_mm).toBeCloseTo(4, 3);
    expect(rec.bead_centre_mm[0]).toBeCloseTo(4, 3);
    expect(rec.bead_centre_mm[1]).toBeCloseTo(7, 3);
    expect(rec.top_quirk_radius_mm).toBeCloseTo(3, 3);
    expect(rec.top_quirk_centre_mm[0]).toBeCloseTo(4, 3);
    expect(rec.top_quirk_centre_mm[1]).toBeCloseTo(14, 3);
    expect(rec.bottom_quirk_radius_mm).toBeCloseTo(3, 3);
    expect(rec.bottom_quirk_centre_mm[0]).toBeCloseTo(4, 3);
    expect(rec.bottom_quirk_centre_mm[1]).toBeCloseTo(0, 3);
    expect(rec.ledge_mm).toBeCloseTo(7, 3);
    expect(rec.span_length_mm).toBeCloseTo(120, 3);
    expect(rec.tool.dia_mm).toBeCloseTo(31.75, 3);
    expect(rec.edge).toBeUndefined();
    expect(dxfs.has(th[0]!.layer)).toBe(true);
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 120, 70]);
    const flag = flagWith(man, "astragal_detected")!;
    expect(flag.toLowerCase()).toContain("astragal");
    expect(flag.toLowerCase()).toContain("half-round");
    expect(flag.toLowerCase()).toContain("quirk");
    expect(flagWith(man, "POST-PROCESS")).toBeUndefined();
    expect(flagWith(man, "astragal_not_flown")).toBeUndefined();
  }, 60_000);

  test("two opposite edges + west edge: each measured, own named layer", async () => {
    const two = await classify("twoEdges", FLY);
    expect(asLayers(two.man).length).toBe(2);
    expect(new Set(asLayers(two.man).map((l) => l.layer)).size).toBe(2);
    expect(
      two.man.flags.filter((f) => f.includes("astragal_detected")).length,
    ).toBe(2);
    const west = await classify("west", FLY);
    expect(asLayers(west.man).length).toBe(1);
    const rec = asLayers(west.man)[0]!.est.astragal;
    expect(rec.span_length_mm).toBeCloseTo(70, 3);
    expect(rec.width_mm).toBeCloseTo(7, 3);
  }, 120_000);

  test("crib astragal bit flies without config tool data; roundover/bead/thumbnail/cove/ogee/core-box bits never substituted", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "AS31.75W7.00H14.00", kind: "astragal", dia_mm: 31.75,
          native_label: "31.75 mm",
          profile_width_mm: 7, profile_height_mm: 14,
          bead_radius_mm: 4, top_quirk_radius_mm: 3,
          bottom_quirk_radius_mm: 3,
        },
      ],
    });
    const { man } = await classify(
      "top", { astragal: { fly: true } }, crib as Obj);
    expect(asLayers(man).length).toBe(1);
    expect(flagWith(man, "astragal_detected")).toContain("crib");
    const wrongBits = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "RB31.75R4.00", kind: "radius-bit", dia_mm: 31.75,
          native_label: "31.75 mm", radius_mm: 4,
        },
        {
          id: "BD31.75W7.00H14.00", kind: "bead", dia_mm: 31.75,
          native_label: "31.75 mm",
          profile_width_mm: 7, profile_height_mm: 14,
          bead_radius_mm: 4, quirk_radius_mm: 2,
        },
        {
          id: "CV31.75W7.00H14.00", kind: "cove", dia_mm: 31.75,
          native_label: "31.75 mm",
          profile_width_mm: 7, profile_height_mm: 14,
          radius_mm: 4,
        },
        {
          id: "OG31.75W7.00H14.00", kind: "ogee", dia_mm: 31.75,
          native_label: "31.75 mm",
          profile_width_mm: 7, profile_height_mm: 14,
          concave_radius_mm: 2, convex_radius_mm: 4,
        },
        {
          id: "TH31.75W7.00H14.00", kind: "thumbnail", dia_mm: 31.75,
          native_label: "31.75 mm",
          profile_width_mm: 7, profile_height_mm: 14,
          crown_a_mm: 4, crown_b_mm: 4, fillet_radius_mm: 3,
        },
        {
          id: "CB16.00", kind: "core-box", dia_mm: 16,
          native_label: "16 mm",
        },
      ],
    });
    const no = await classify(
      "top", { astragal: { fly: true } }, wrongBits as Obj);
    expect(asLayers(no.man)).toEqual([]);
    const flag = flagWith(no.man, "astragal_not_flown")!;
    expect(flag.toLowerCase()).toMatch(/astragal bit|tool|crib/);
  }, 120_000);

  test("bottom astragal: SIDE_B layer measured, post consumed", async () => {
    const { man } = await classify("bottom", FLY);
    const th = asLayers(man);
    expect(th.length).toBe(1);
    expect(th[0]!.layer).toContain("ASTRAGAL_SIDE_B");
    expect(th[0]!.est.astragal.edge).toBe("bottom");
    expect(asLayers(man)[0]!.est.astragal.width_mm).toBeCloseTo(7, 3);
    expect(asLayers(man)[0]!.est.astragal.height_mm).toBeCloseTo(14, 3);
    const flag = flagWith(man, "astragal_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
    expect(flagWith(man, "POST-PROCESS")).toBeUndefined();
  }, 60_000);

  test("hostile classify: no tool/profile mismatch/bearing/partial step/neighbour named, census stands (adjacent corner miters, see astragal_miter_corner)", async () => {
    const cases: [string, Obj, RegExp][] = [
      ["top", { astragal: { fly: true } }, /tool|crib|astragal bit/],
      ["top", { astragal: { fly: true, ...BIT, profile_width_mm: 6 } }, /width|profile|mismatch/],
      ["top", { astragal: { fly: true, ...BIT, profile_height_mm: 13 } }, /height|profile|mismatch/],
      ["top", { astragal: { fly: true, ...BIT, bead_radius_mm: 3 } }, /bead|half-round|radius|mismatch/],
      ["top", { astragal: { fly: true, ...BIT, top_quirk_radius_mm: 2 } }, /quirk|radius|mismatch/],
      ["top", { astragal: { fly: true, ...BIT, bottom_quirk_radius_mm: 2 } }, /quirk|radius|mismatch/],
      ["top", { astragal: { fly: true, ...BIT, dia_mm: 12 } }, /dia|bearing|width/],
      ["partial", FLY, /partial|step|termination|span/],
      ["neighbourHole", FLY, /neighbour|hole|clearance/],
    ];
    for (const [name, cfg, re] of cases) {
      const { man } = await classify(name, cfg);
      expect(asLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("astragal_not_flown") || f.includes("astragal_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name} cfg ${JSON.stringify(cfg)}: no ` +
          `astragal_not_flown/ambiguous flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag!.toLowerCase()).toMatch(re);
      expect(flag!.toLowerCase()).toMatch(
        /remedy|record|remodel|move|hand|router/,
      );
    }
  }, 600_000);

  test("roundover/chamfer/cove/ogee/bead/thumbnail/plain controls unchanged opt-in, no astragal flag; both-opt-ins never double-fly", async () => {
    for (const name of ["roundover", "chamfer", "cove", "ogee", "bead", "thumbnail", "plain"]) {
      const { man } = await classify(name, FLY);
      expect(asLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("astragal"))).toBe(false);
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
    expect(asLayers(both.man).length).toBe(1);
    expect(
      both.man.layers.filter(
        (l) => l.operation === "cove" || l.operation === "ogee" ||
          l.operation === "bead" || l.operation === "thumbnail" ||
          l.operation === "roundover" ||
          l.operation === "chamfer"),
    ).toEqual([]);
  }, 300_000);
});

describe("astragal edge e2e", () => {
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

  test("top sheet: astragal contour pass < profile, gcode+sim clean half-round preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planAs = chosen(job).layers.find((l: Obj) => l.operation === "astragal");
    expect(planAs).toBeDefined();
    expect(planAs.kind).toBe("astragal");
    expect(planAs.note.toLowerCase()).toContain("astragal");
    const ops = job.toolpaths.operations as Obj[];
    const asIdx = ops.findIndex((o) => o.operation === "astragal");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(asIdx).toBeGreaterThanOrEqual(0);
    expect(profIdx).toBeGreaterThan(asIdx);
    const moves = ops[asIdx]!.moves as Obj[];
    const feeds = moves.filter((m) => m.t === "feed");
    // Contour traverse along the south edge at tip
    // Z6 (ledge plane), centre offset outside the wall
    // by the bearing radius 8.875 (sheet layout offset
    // unknown: relative span/z asserted).
    const tipFeeds = feeds.filter((m) => Math.abs(m.z - 6) < 0.01);
    expect(tipFeeds.length).toBeGreaterThanOrEqual(2);
    const xs = tipFeeds.map((m) => m.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThanOrEqual(120);
    expect(ops[asIdx]!.notes.join(" ").toLowerCase()).toContain("astragal");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `astragal top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
    expect(offJob.layers.some((l: Obj) => l.operation === "astragal")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("astragal"))).toBe(false);
  }, 300_000);

  test("bottom sheet: side-B astragal < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 },
        clamp_margin_mm: 45, web_min_mm: 40, ...FLY },
      "320x175x20",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planAs = chosen(job).layers.find((l: Obj) => l.operation === "astragal");
    if (!planAs) {
      console.log("astragal bottom flags: " + job.flags.filter(
        (f: string) => /astragal|SIDE-B/i.test(f)).join(" | "));
    }
    expect(planAs).toBeDefined();
    expect(planAs.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const asIdx = ops.findIndex((o) => o.operation === "astragal");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planAs.layer.split("__")[0]),
    );
    expect(asIdx).toBeGreaterThanOrEqual(0);
    expect(ops[asIdx]!.side).toBe("B");
    expect(profIdx).toBeGreaterThan(asIdx);
    expect(job.flags.some((f: string) => f.includes("astragal_not_flown"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `astragal bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom astragal stripped + named, no astragal cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("astragal_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some((l: Obj) => l.operation === "astragal")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "astragal")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);

  test("hostile record + half-round-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const roundCut = JSON.parse(pristine) as Obj;
    for (const o of roundCut.toolpaths.operations) {
      if (o.operation !== "astragal") continue;
      for (const m of o.moves) if (m.t === "feed" && m.z < 21) m.y += 3;
    }
    writeFileSync(jobPath, JSON.stringify(roundCut));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie"),
    ).toBe(true);

    for (const patch of [
      { width_mm: 6 },
      { height_mm: 13 },
      { bead_radius_mm: 3 },
      { top_quirk_radius_mm: 2 },
      { bottom_quirk_radius_mm: 2 },
      { bead_centre_mm: [4, 4] },
      { span_length_mm: 60 },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find((l: Obj) => l.operation === "astragal")
          .est.astragal,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/astragal/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("astragal");
    }
    const hostileTool = JSON.parse(pristine) as Obj;
    hostileTool.layers.find((l: Obj) => l.operation === "astragal")
      .est.astragal.tool.profile_width_mm = 6;
    writeFileSync(jobPath, JSON.stringify(hostileTool));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/astragal/);
    const simTool = simVerifyEnvelope(out) as Obj;
    expect(simTool.ok).toBe(false);
    expect(JSON.stringify(simTool)).toContain("astragal");
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in astragal band: generator refuses by name, nothing silently cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const th = job.layers.find((l: Obj) => l.operation === "astragal");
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
      .rejects.toThrow(/astragal.*clamp|clamp.*astragal/i);
  }, 300_000);
});
