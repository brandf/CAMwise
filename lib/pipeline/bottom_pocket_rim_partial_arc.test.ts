// v428bottompocketrimpartialarc — bottom pocket-rim
// partial arc chamfer flies side-B (Round 20 refill).
//
// Verify-first census on base v4 28c0d049 (probe,
// TMPDIR=tmp-scratch, node_modules copied from
// bottompartialchamfer sibling, never bun install;
// raw-kernel fixtures below, plate 70x50x12, bottom
// circular pocket centre (35,25) wall R15 ceiling Z6,
// cone R17@Z0 -> R15@Z2 width 2 / height 2 / incl 90):
// - flatClip (cone clipped x<=42, sweep 228.6 deg,
//   endpoints (42,40.49)/(42,9.51), sharp rim remainder
//   east): off = PROFILE_THRU + bottom pocket census
//   footprint [20,10,50,40] depth 6 floor Z6 + post
//   chamfer decision_needed. chamfer.fly+90 V-bit:
//   chamfer_ambiguous clipped/partial arc (face bbox
//   24x34) "no single coaxial partial wall band above
//   it (outer span 0.00, inner span 0.00)" — the pocket
//   wall is ONE trimmed cylinder reaching the bottom
//   face on the sharp sector, so the exact wall-band
//   match misses it (the relaxed band is top-only) and
//   the explicit bottom pocket-rim refusal below it is
//   unreachable; whole span to post. Identical naming
//   with the flown side-B pocket censused.
// - step180 / short25 / shallow (ceiling Z2.10, wall
//   band 0.10 above cone top): same ambiguous
//   no-wall-band naming (short also names its diagonal
//   step faces width-0 straight chamfer).
// - ledge (semi 86.4) / draft (semi 4.3): ambiguous
//   ledge/draft already named.
// - nonUniform (west 90 deg, east 53.1 deg cones):
//   both faces ambiguous no-wall-band, post stands.
// - csinkPartial (partial cone over hole D6):
//   chamfer_not_flown countersink-owned already named.
// - fullRim flies CHAMFER_POCKET_RING_SIDE_B, top
//   pocket-rim partial + bottom outer partial fly
//   (controls, existing legs).
//
// Slice shape (M2): opt-in ONLY (same chamfer config,
// default off byte-identical). A clipped bottom cone
// whose opening arc (contour = wide radius), coaxial
// inner wall band (wall = narrow radius, covering the
// arc angularly, band reaching the bottom face on the
// sharp sector), sweep/endpoints/terminations, and
// bottom pocket ceiling/outline measure cleanly flies
// as CHAMFER_PARTIAL_POCKET_RING_SIDE_B (ring "pocket"
// + edge "bottom" + partial arc span record, so
// synthesis/generator/geometry/sim validate the same
// span): V-bit axis inward from the opening over
// exactly the measured sweep in the mirrored frame,
// feathered at the terminations, only in a ready flip
// setup after the side-B pocket and before the side-B
// profile; pocket outline stands at the wall radius,
// sharp rim remainder uncut, post consumed. No ready
// flip / no flown side-B work, short arc, ledge/draft,
// shallow ceiling/tip margin, non-uniform/mismatched
// angle, no recorded tool, endpoint tab/clamp/
// neighbour/reg-hole reach, countersink-owned cone:
// named chamfer_ambiguous/chamfer_not_flown with the
// binding reason + remedy — never side A, never
// extended past the modeled arc, tool data never
// invented. Sim design/groove from the measured span
// record + plan tool in both frames, never the moves;
// hostile over-extended/wrongly-mirrored span fails
// sim by name.
//
// E2E LEG: flatClip sheet with flown side-B pocket ->
// plan -> guides -> toolpaths both setups (side-B
// pocket < chamfer < side-B profile, absent side A)
// -> gcode both verified -> sim ok gouge 0
// failed_probes 0 side_b pass, post consumed; no-flip
// named not flown, no chamfer cut; flag-off no
// chamfer layer/flag/op, side-B pocket still flies.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/bottom_pocket_rim_partial_arc.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync,
  readFileSync, readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createKernel, type Kernel, type ShapeHandle } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep, type PartManifest } from "./classify.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import { resolveConfig } from "../model/config-validate.ts";
import {
  cmdGcode, cmdGuides, cmdPlan, cmdSim, cmdToolpaths, type CmdCtx,
} from "../app/commands.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";
import { buildChamfer } from "../execution/toolpaths.ts";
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
const FLY90 = { chamfer: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 12.7 } };

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "bottompocketrimpartial-"));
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
  const fuse = (a: ShapeHandle, b: ShapeHandle) => solid(raw.fuse(a, b));
  const inter = (a: ShapeHandle, b: ShapeHandle) => solid(raw.intersect(a, b));
  const cyl = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const cone = (cx: number, cy: number, z: number, r1: number, r2: number, h: number) =>
    raw.translate(raw.makeCone(r1, r2, h), cx, cy, z);
  const rotZ = (s: ShapeHandle, deg: number) =>
    raw.rotate(s, { point: { x: 35, y: 25, z: 0 }, direction: { x: 0, y: 0, z: 1 } },
      (deg * Math.PI) / 180);
  // Bottom pocket: wall R15, ceiling ceilZ.
  const base = (ceilZ = 6) =>
    cut(box(0, 0, 0, 70, 50, 12), cyl(35, 25, -1, 15, ceilZ + 1));
  // Cone cutter: opening R15+w at Z0 -> R15 at Z=h.
  const coneCutter = (w = 2, h = 2) => cone(35, 25, -1, 15 + w * (h + 1) / h, 15, h + 1);
  const flatClip = (clipX: number, ceilZ = 6, w = 2, h = 2) =>
    cut(base(ceilZ), inter(coneCutter(w, h), box(-10, -10, -1, clipX, 60, h)));
  const halfCone = (west: boolean, w = 2, h = 2) =>
    inter(coneCutter(w, h), west ? box(-10, -10, -1, 35, 60, h) : box(35, -10, -1, 80, 60, h));
  // Top pocket-rim partial control (pocket_rim form).
  const topBase = () => cut(box(0, 0, 0, 70, 50, 12), cyl(35, 25, 6, 15, 7));
  const topFlatClip = () =>
    cut(topBase(), inter(cone(35, 25, 10, 15, 18, 3), box(-10, -10, 10, 42, 60, 13)));
  // Bottom outer partial control (bottom_partial form).
  const bottomDisc = () => fuse(cone(25, 25, 0, 23, 25, 2), cyl(25, 25, 2, 25, 10));
  const variants: Record<string, () => ShapeHandle> = {
    flatClip: () => flatClip(42),
    step180: () => cut(base(), halfCone(true)),
    short25: () => {
      const b1 = rotZ(box(-30, -30, -1, 35, 80, 2), 77.5);
      const b2 = rotZ(box(-30, -30, -1, 35, 80, 2), -77.5);
      return cut(base(), inter(inter(coneCutter(), b1), b2));
    },
    ledge: () => flatClip(42, 6, 8, 0.5),
    draft: () => flatClip(42, 6, 0.3, 4),
    shallow: () => flatClip(42, 2.1),
    nonUniform: () => cut(cut(base(), halfCone(true, 2, 2)), halfCone(false, 1, 2)),
    csinkPartial: () =>
      cut(cut(box(0, 0, 0, 100, 60, 12), cyl(50, 30, -1, 3, 14)),
        inter(cone(50, 30, -1, 7, 3, 4), box(-10, -10, -1, 50, 70, 3))),
    fullRim: () => cut(base(), coneCutter()),
    topFlatClip,
    bottomOuterArc: () =>
      cut(cut(bottomDisc(), box(40, -10, -1, 80, 60, 13)), box(15, 15, -1, 35, 35, 4)),
    plainPocket: () => base(),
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
  const main = load(steps.get("flatClip")!);
  const plain = load(steps.get("plain")!);
  const sheet = join(root, "sheet.step");
  writeFileSync(sheet, kernel.exportStep(kernel.raw.makeCompound([
    main, kernel.translate(plain, 150, 10, 0),
  ])));
  steps.set("sheet", sheet);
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

const chamferLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "chamfer") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const postChamfer = (man: PartManifest) =>
  man.post_process.some((p) => p.feature === "chamfer");

describe("bottom pocket-rim partial arc detection (v428bottompocketrimpartialarc)", () => {
  test("default off: flat-clip base stands (no layer, no chamfer flag, post stands, pocket census at wall)", async () => {
    const man = await classify("flatClip");
    expect(man.layers.map((l) => l.layer)).toEqual(["PROFILE_THRU"]);
    expect(man.flags.some((f) => f.includes("chamfer_detected"))).toBe(false);
    expect(man.flags.some((f) => f.includes("chamfer_not_flown"))).toBe(false);
    expect(man.flags.some((f) => f.includes("chamfer_ambiguous"))).toBe(false);
    expect(postChamfer(man)).toBe(true);
    const bf = (man.bottom_features ?? []) as Obj[];
    expect(bf.length).toBe(1);
    expect(bf[0]!.footprint_mm).toEqual([20, 10, 50, 40]);
    expect(bf[0]!.depth_mm).toBeCloseTo(6, 3);
    expect(bf[0]!.floor_z_mm).toBeCloseTo(6, 3);
  }, 60_000);

  test("opt-in + V-bit: flat-clip arc measured + SIDE_B pocket layer, pocket census stands, post consumed", async () => {
    const man = await classify("flatClip", FLY90);
    const ch = chamferLayers(man);
    expect(ch.length).toBe(1);
    expect(ch[0]!.layer).toContain("CHAMFER_PARTIAL_POCKET_RING");
    expect(ch[0]!.layer).toContain("SIDE_B");
    const rec = ch[0]!.est.chamfer_edge;
    expect(rec.edge).toBe("bottom");
    expect(rec.ring).toBe("pocket");
    expect(rec.centre_mm).toEqual([35, 25]);
    expect(rec.contour_radius_mm).toBeCloseTo(17, 3);
    expect(rec.wall_radius_mm).toBeCloseTo(15, 3);
    expect(rec.width_mm).toBeCloseTo(2, 3);
    expect(rec.height_mm).toBeCloseTo(2, 3);
    expect(rec.included_angle_deg).toBeCloseTo(90, 1);
    expect(rec.partial.kind).toBe("arc");
    expect(rec.partial.sweep_deg).toBeCloseTo(228.6, 0);
    expect(rec.partial.span_length_mm).toBeCloseTo(17 * (228.6 * Math.PI / 180), 0);
    const eps = [...(rec.partial.endpoints_mm as number[][])]
      .sort((a, b) => a[1]! - b[1]!);
    expect(eps[0]![0]).toBeCloseTo(42, 2);
    expect(eps[0]![1]).toBeCloseTo(9.51, 2);
    expect(eps[1]![0]).toBeCloseTo(42, 2);
    expect(eps[1]![1]).toBeCloseTo(40.49, 2);
    expect(rec.partial.termination).toEqual(["flat", "flat"]);
    const bf = (man.bottom_features ?? []) as Obj[];
    expect(bf.length).toBe(1);
    expect(bf[0]!.footprint_mm).toEqual([20, 10, 50, 40]);
    const flag = flagWith(man, "chamfer_detected");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("partial");
    expect(flag!.toLowerCase()).toContain("bottom");
    expect(flag!.toLowerCase()).toContain("pocket");
    expect(flag!.toLowerCase()).toContain("side-b");
    expect(flag!.toLowerCase()).toContain("sharp");
    expect(postChamfer(man)).toBe(false);
  }, 60_000);

  test("opt-in + V-bit: step-terminated half arc measured + flown SIDE_B", async () => {
    const man = await classify("step180", FLY90);
    const ch = chamferLayers(man);
    expect(ch.length).toBe(1);
    expect(ch[0]!.layer).toContain("SIDE_B");
    const rec = ch[0]!.est.chamfer_edge;
    expect(rec.edge).toBe("bottom");
    expect(rec.ring).toBe("pocket");
    expect(rec.partial.sweep_deg).toBeCloseTo(180, 0);
    expect(rec.partial.span_length_mm).toBeCloseTo(17 * Math.PI, 0);
    const eps = [...(rec.partial.endpoints_mm as number[][])]
      .sort((a, b) => a[1]! - b[1]!);
    expect(eps[0]).toEqual([35, 8]);
    expect(eps[1]).toEqual([35, 42]);
    expect(postChamfer(man)).toBe(false);
  }, 60_000);

  test("opt-in, no tool / angle mismatch / beyond reach: NOT FLOWN named, post stands", async () => {
    const noTool = await classify("flatClip", { chamfer: { fly: true } });
    expect(chamferLayers(noTool).length).toBe(0);
    const f1 = flagWith(noTool, "chamfer_not_flown");
    expect(f1).toBeDefined();
    expect(f1!.toLowerCase()).toContain("partial");
    expect(f1!.toLowerCase()).toContain("bottom");
    expect(f1!.toLowerCase()).toContain("pocket");
    expect(f1!.toLowerCase()).toMatch(/v-bit|vbit|tool/);
    expect(postChamfer(noTool)).toBe(true);
    const off = await classify("flatClip", {
      chamfer: { fly: true, vbit_angle_deg: 60, vbit_dia_mm: 12.7 },
    });
    expect(chamferLayers(off).length).toBe(0);
    expect(flagWith(off, "chamfer_not_flown")).toContain("90");
    expect(flagWith(off, "chamfer_not_flown")).toContain("60");
    expect(postChamfer(off)).toBe(true);
    const small = await classify("flatClip", {
      chamfer: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 3 },
    });
    expect(chamferLayers(small).length).toBe(0);
    expect(flagWith(small, "chamfer_not_flown")!.toLowerCase())
      .toMatch(/reach|radius|diameter|dia/);
    expect(postChamfer(small)).toBe(true);
  }, 60_000);

  test("short arc / ledge / draft / shallow ceiling: ambiguous named, no layer guessed", async () => {
    const short = await classify("short25", FLY90);
    expect(chamferLayers(short).length).toBe(0);
    const f1 = short.flags.find(
      (f) => f.includes("chamfer_ambiguous") && /short|span|entry/i.test(f) &&
        /arc|pocket/i.test(f),
    );
    expect(f1).toBeDefined();
    for (const name of ["ledge", "draft"]) {
      const r = await classify(name, FLY90);
      expect(chamferLayers(r).length).toBe(0);
      expect(flagWith(r, "chamfer_ambiguous")!.toLowerCase())
        .toMatch(/ledge|draft/);
    }
    const shallow = await classify("shallow", FLY90);
    expect(chamferLayers(shallow).length).toBe(0);
    const f4 = flagWith(shallow, "chamfer_ambiguous");
    expect(f4).toBeDefined();
    expect(f4!.toLowerCase()).toMatch(/ceiling|floor|tip|wall band/);
  }, 60_000);

  test("non-uniform sectors: matching arc flies SIDE_B, mismatched named, post stands for it", async () => {
    const man = await classify("nonUniform", FLY90);
    const ch = chamferLayers(man);
    expect(ch.length).toBe(1);
    expect(ch[0]!.layer).toContain("SIDE_B");
    expect(ch[0]!.est.chamfer_edge.included_angle_deg).toBeCloseTo(90, 1);
    const nf = flagWith(man, "chamfer_not_flown");
    expect(nf).toBeDefined();
    expect(nf).toContain("53");
    expect(postChamfer(man)).toBe(true);
  }, 60_000);

  test("countersink-owned partial cone: never double-flown, named", async () => {
    const chamferOnly = await classify("csinkPartial", FLY90);
    expect(chamferLayers(chamferOnly).length).toBe(0);
    const flag = flagWith(chamferOnly, "chamfer_not_flown");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("countersink");
    const both = await classify("csinkPartial", {
      ...FLY90,
      countersink: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 12.7 },
    });
    expect(chamferLayers(both).length).toBe(0);
    expect(both.layers.filter((l) => l.operation === "countersink").length)
      .toBeLessThanOrEqual(1);
  }, 60_000);

  test("full bottom ring + top pocket partial + bottom outer partial + plain controls unchanged", async () => {
    const full = await classify("fullRim", FLY90);
    const fch = chamferLayers(full);
    expect(fch.length).toBe(1);
    expect(fch[0]!.layer).toContain("CHAMFER_POCKET_RING_SIDE_B");
    expect(fch[0]!.layer).not.toContain("PARTIAL");
    expect(fch[0]!.est.chamfer_edge.partial).toBeUndefined();
    const top = await classify("topFlatClip", FLY90);
    const tch = chamferLayers(top);
    expect(tch.length).toBe(1);
    expect(tch[0]!.layer).toContain("CHAMFER_PARTIAL_POCKET_RING");
    expect(tch[0]!.layer).not.toContain("SIDE_B");
    expect(tch[0]!.est.chamfer_edge.edge).toBe("top");
    const outer = await classify("bottomOuterArc", FLY90);
    const och = chamferLayers(outer);
    expect(och.length).toBe(1);
    expect(och[0]!.layer).toContain("CHAMFER_PARTIAL_RING_SIDE_B");
    expect(och[0]!.est.chamfer_edge.ring).toBe("outer");
    const plain = await classify("plainPocket", FLY90);
    expect(chamferLayers(plain).length).toBe(0);
    expect(plain.flags.some((f) => f.includes("chamfer_"))).toBe(false);
    expect(postChamfer(plain)).toBe(false);
  }, 60_000);
});

describe("bottom pocket-rim partial generator hostile (v428bottompocketrimpartialarc)", () => {
  const a0 = Math.acos(7 / 17);
  const e1 = { x: 42, y: 25 + Math.sqrt(289 - 49) };
  const e2 = { x: 42, y: 25 - Math.sqrt(289 - 49) };
  const contourLoop = (): Obj => ({
    layer: "CHAMFER_PARTIAL_POCKET_RING_SIDE_B", closed: true,
    segs: [
      { kind: "arc", c: { x: 35, y: 25 }, r: 17, a0, a1: 2 * Math.PI - a0, ccw: true },
      { kind: "line", p1: e2, p2: e1 },
    ],
  });
  const partialLayer = (partial: Obj, ring = "pocket", contourR = 17, wallR = 15): Obj => ({
    layer: "CHAMFER_PARTIAL_POCKET_RING_SIDE_B_R17.00_W2.00_H2.00",
    operation: "chamfer",
    start_depth: 0,
    cut_depth: 2.25,
    est: {
      vbit_angle_deg: 90,
      vbit_dia_mm: 12.7,
      chamfer_edge: {
        width_mm: 2, height_mm: 2, tip_margin_mm: 0.25,
        face_angle_from_vertical_deg: 45, included_angle_deg: 90,
        contour_source: "partial arc chamfer span measured from the solid",
        tool_source: "config", edge: "bottom", ring,
        centre_mm: [35, 25], contour_radius_mm: contourR,
        wall_radius_mm: wallR, partial,
      },
    },
  });
  const sweepDeg = 360 - 2 * (a0 * 180 / Math.PI);
  const goodPartial = (): Obj => ({
    kind: "arc",
    span_length_mm: 17 * (sweepDeg * Math.PI / 180),
    endpoints_mm: [[e1.x, e1.y], [e2.x, e2.y]],
    termination: ["flat", "flat"],
    start_angle_deg: a0 * 180 / Math.PI,
    end_angle_deg: 360 - a0 * 180 / Math.PI,
    sweep_deg: sweepDeg,
    ccw: true,
  });
  const tool: Obj = {
    id: "VB90-12.70", kind: "v-bit", dia_mm: 12.7, angle_deg: 90,
    feed_mm_s: 10, plunge_mm_s: 5, spindle_rpm: 12000,
  };
  const part: Obj = { name: "P", top_z: 12 };
  const build = (layer: Obj, ctx?: Obj) =>
    (buildChamfer as unknown as (...args: unknown[]) => Obj[])(
      layer, {}, tool, part, 20, [contourLoop()], ctx);
  const errorNameOf = (fn: () => unknown): string => {
    try { fn(); } catch (e) { return ((e as Obj).code ?? (e as Obj).errorName) as string; }
    throw new Error("expected a named refusal, build succeeded");
  };

  test("axis flies inward over exactly the sweep, feathered at flat endpoints", () => {
    const out = build(partialLayer(goodPartial()));
    const moves = out[0].moves as Obj[];
    const feed = moves.filter((m) => typeof m.x === "number" && typeof m.z === "number" && m.z < 20);
    expect(feed.length).toBeGreaterThan(10);
    for (const m of feed) {
      const r = Math.hypot(m.x - 35, m.y - 25);
      expect(r).toBeCloseTo(14.75, 2);
      const ang = ((Math.atan2(m.y - 25, m.x - 35) * 180 / Math.PI) + 360) % 360;
      expect(ang).toBeGreaterThanOrEqual(a0 * 180 / Math.PI - 0.01);
      expect(ang).toBeLessThanOrEqual(360 - a0 * 180 / Math.PI + 0.01);
      expect(m.x + (12 - m.z)).toBeLessThanOrEqual(42 + 1e-6);
    }
    const zAt = (angDeg: number) => {
      const near = feed.filter((m) => {
        const ang = ((Math.atan2(m.y - 25, m.x - 35) * 180 / Math.PI) + 360) % 360;
        return Math.abs(ang - angDeg) < 1;
      });
      return Math.min(...near.map((m) => m.z));
    };
    expect(zAt(180)).toBeCloseTo(9.75, 3);
    expect(zAt(a0 * 180 / Math.PI)).toBeGreaterThan(10.5);
    expect(zAt(360 - a0 * 180 / Math.PI)).toBeGreaterThan(10.5);
  });

  test("neighbour at endpoint / clamp inside groove refuse; by sharp remainder fly", () => {
    expect(errorNameOf(() => build(partialLayer(goodPartial()), {
      keepOuts: [{ name: "Neighbour", pts: [{ x: 40, y: 38 }] }],
    }))).toBe("chamfer_neighbour_collision");
    expect(errorNameOf(() => build(partialLayer(goodPartial()), {
      clamps: [{ id: "C1", x: 25, y: 25, w: 10, d: 10 }],
    }))).toBe("chamfer_clamp_collision");
    expect(build(partialLayer(goodPartial()), {
      keepOuts: [{ name: "Neighbour", pts: [{ x: 90, y: 25 }] }],
      tabThicknessMm: 3, partThicknessMm: 12,
    }).length).toBe(1);
  });

  test("hostile over-extended / wrongly-mirrored span, ring mismatch, axis collapse refuse by name", () => {
    expect(errorNameOf(() => build(partialLayer({
      ...goodPartial(),
      sweep_deg: sweepDeg + 30,
      span_length_mm: 17 * ((sweepDeg + 30) * Math.PI / 180),
    })))).toMatch(/chamfer_partial/);
    expect(errorNameOf(() => build(partialLayer({
      ...goodPartial(), endpoints_mm: [[50, 25], [e2.x, e2.y]],
    })))).toMatch(/chamfer_partial/);
    // Wrongly mirrored: span reflected to the sharp east
    // remainder (angles +180, endpoints reflected).
    const gp = goodPartial();
    expect(errorNameOf(() => build(partialLayer({
      ...gp,
      endpoints_mm: gp.endpoints_mm.map((e: number[]) => [70 - e[0]!, 50 - e[1]!]),
      start_angle_deg: (gp.start_angle_deg + 180) % 360,
      end_angle_deg: (gp.end_angle_deg + 180) % 360,
    })))).toMatch(/chamfer_partial/);
    expect(errorNameOf(() => build(partialLayer(goodPartial(), "outer"))))
      .toMatch(/chamfer_partial|chamfer_record/);
    expect(errorNameOf(() => build(partialLayer(goodPartial(), "pocket", 2, 0.5))))
      .toMatch(/chamfer_ring_axis_collapse|chamfer_partial/);
  });
});

describe("bottom pocket-rim partial synthesis hostile (unit)", () => {
  // Fabricated two-sided job: bottom pocket flies side
  // B, bottom pocket-rim partial arc centre (70,50)
  // opening R17 wall R15 flat clip x<=77 (sweep 228.6).
  // Registration-hole reach priced on the mirrored
  // groove; tab band priced against chamfer height.
  function synthetic(hole: [number, number], tabThickness: number) {
    const a0 = Math.acos(7 / 17) * 180 / Math.PI;
    const sweep = 360 - 2 * a0;
    const job: Obj = {
      layers: [
        {
          layer: "P01__PROFILE_THRU", part: "P01", operation: "profile",
          start_depth: 0, cut_depth: 12, segment_count: 4, est: {},
        },
        {
          layer: "P01__CHAMFER_PARTIAL_POCKET_RING_SIDE_B_R17.00_W2.00_H2.00",
          part: "P01", operation: "chamfer",
          start_depth: 0, cut_depth: 2.25, segment_count: 2,
          est: {
            bbox_mm: [53, 33, 77, 67],
            vbit_angle_deg: 90, vbit_dia_mm: 12.7,
            chamfer_edge: {
              width_mm: 2, height_mm: 2,
              face_angle_from_vertical_deg: 45,
              included_angle_deg: 90, tip_margin_mm: 0.25,
              contour_source: "partial arc chamfer span measured from the solid",
              tool_source: "config", edge: "bottom", ring: "pocket",
              centre_mm: [70, 50],
              contour_radius_mm: 17, wall_radius_mm: 15,
              partial: {
                kind: "arc",
                span_length_mm: 17 * (sweep * Math.PI / 180),
                endpoints_mm: [
                  [77, 50 + Math.sqrt(240)], [77, 50 - Math.sqrt(240)],
                ],
                termination: ["flat", "flat"],
                start_angle_deg: a0, end_angle_deg: 360 - a0,
                sweep_deg: sweep, ccw: true,
              },
            },
          },
        },
      ],
      parts: [{
        name: "P01",
        bottom_features: [{
          type: "pocket", side: "bottom",
          footprint_mm: [55, 35, 85, 65], depth_mm: 6,
          floor_z_mm: 6, area_mm2: 706.858,
          outline_mm: {
            outer: Array.from({ length: 64 }, (_, i) => {
              const a = (i / 64) * 2 * Math.PI;
              return [70 + 15 * Math.cos(a), 50 + 15 * Math.sin(a)];
            }),
            inners: [],
          },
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
        id: "VB90-12.70", kind: "v-bit", dia_mm: 12.7, angle_deg: 90,
        name: "VB", feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
        stepdown_mm: 3, stepover_mm: 5, tool_number: 2,
      }],
      layers: [
        {
          layer: job.layers[1].layer, operation: "chamfer", kind: "v-bit",
          tool_id: "VB90-12.70", seconds: 10, allowance_mm: 0,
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

  test("registration hole inside mirrored groove: stripped + named", () => {
    const { job, plan } = synthetic([53, 50], 3);
    synthesizeSideB(job as never, [plan as never]);
    expect(job.layers.some((l: Obj) => l.operation === "chamfer")).toBe(false);
    expect(plan.layers.some((l: Obj) => l.operation === "chamfer")).toBe(false);
    const flag = job.flags.find((f: string) => f.includes("chamfer_not_flown"));
    expect(flag).toBeDefined();
    expect(flag).toContain("registration hole");
    expect(plan.layers.some((l: Obj) => l.layer.includes("SIDE_B_POCKET"))).toBe(true);
  });

  test("hole by the sharp remainder only: flies side B after pocket before profile", () => {
    const { job, plan } = synthetic([95, 50], 3);
    synthesizeSideB(job as never, [plan as never]);
    const planCh = plan.layers.find((l: Obj) => l.operation === "chamfer");
    expect(planCh).toBeDefined();
    expect(planCh.side).toBe("B");
    const pocketIdx = plan.layers.findIndex((l: Obj) => l.layer.includes("SIDE_B_POCKET"));
    const profIdx = plan.layers.findIndex((l: Obj) => l.operation === "profile");
    expect(pocketIdx).toBeGreaterThanOrEqual(0);
    expect(plan.layers.indexOf(planCh)).toBeGreaterThan(pocketIdx);
    expect(plan.layers.indexOf(planCh)).toBeLessThan(profIdx);
    const flown = job.flags.find((f: string) => f.includes("SIDE-B CHAMFER FLOWN"));
    expect(flown).toBeDefined();
    expect(flown!.toLowerCase()).toContain("partial");
  });

  test("chamfer height reaching the tab band: stripped + named", () => {
    const { job, plan } = synthetic([5, 5], 1.5);
    synthesizeSideB(job as never, [plan as never]);
    expect(job.layers.some((l: Obj) => l.operation === "chamfer")).toBe(false);
    expect(job.flags.some((f: string) =>
      f.includes("chamfer_not_flown") && f.includes("tab"))).toBe(true);
  });
});

describe("bottom pocket-rim partial side-B e2e", () => {
  async function runJob(name: string, cfg: Obj, guides: boolean, material: string | null = "240x140x12", stepName = "sheet") {
    const cfgPath = join(root, `${name}-config.json`);
    writeFileSync(cfgPath, JSON.stringify(cfg));
    const out = join(root, name);
    const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
    await cmdPlan(ctx, {
      step: steps.get(stepName)!, out, mode: "full",
      ...(material ? { material } : {}),
    });
    if (guides) await cmdGuides(ctx, { job_dir: out });
    return { out, ctx };
  }
  const readJob = (dir: string) =>
    JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;

  async function e2eFlown(name: string) {
    const { out, ctx } = await runJob(name, {
      toolplan: { tool_change_seconds: 120 }, ...FLY90,
    }, true);
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const chosen = job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen);
    const planCh = chosen.layers.find((l: Obj) => l.operation === "chamfer");
    expect(planCh).toBeDefined();
    expect(planCh.side).toBe("B");
    expect(planCh.kind).toBe("v-bit");
    const jobCh = job.layers.find((l: Obj) => l.operation === "chamfer");
    expect(jobCh.layer).toContain("CHAMFER_PARTIAL_POCKET_RING");
    expect(jobCh.layer).toContain("SIDE_B");
    expect(jobCh.est.chamfer_edge.edge).toBe("bottom");
    expect(jobCh.est.chamfer_edge.ring).toBe("pocket");
    expect(jobCh.est.chamfer_edge.partial).toBeDefined();
    const postEntries = (job.post_process ??
      (job.parts ?? []).flatMap((p: Obj) => p.post_process ?? [])) as Obj[];
    expect(postEntries.some((p: Obj) => p.feature === "chamfer")).toBe(false);
    const ops = job.toolpaths.operations as Obj[];
    const pocketIdx = ops.findIndex(
      (o) => o.layer.includes("SIDE_B_POCKET") && o.side === "B");
    const chIdx = ops.findIndex((o) => o.operation === "chamfer");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planCh.layer.split("__")[0]));
    expect(pocketIdx).toBeGreaterThanOrEqual(0);
    expect(chIdx).toBeGreaterThan(pocketIdx);
    expect(profIdx).toBeGreaterThan(chIdx);
    expect(ops[chIdx]!.side).toBe("B");
    expect(ops[chIdx]!.moves.length).toBeGreaterThan(0);
    expect(ops[chIdx]!.z_top_mm).toBeCloseTo(12, 3);
    expect(ops[chIdx]!.z_bottom_mm).toBeCloseTo(9.75, 3);
    expect(ops.some((o) => o.operation === "chamfer" && o.side === "A")).toBe(false);
    expect(job.flags.some((f: string) =>
      f.includes("chamfer_not_flown") && f.toLowerCase().includes("bottom"))).toBe(false);
    expect(job.flags.some((f: string) =>
      f.includes("SIDE-B CHAMFER FLOWN") && f.toLowerCase().includes("partial"))).toBe(true);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    const sideB = gcodeFiles.find((f) => f.includes("side-b"));
    const sideA = gcodeFiles.find((f) => f.includes("side-a"));
    expect(sideA).toBeDefined();
    expect(sideB).toBeDefined();
    expect(readFileSync(join(out, "gcode", sideB!), "utf-8")).toContain("VB90-12.70");
    expect(readFileSync(join(out, "gcode", sideA!), "utf-8")).not.toContain("VB90-12.70");

    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `${name} e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} side_b ${(sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict} ` +
      `extra ${sim.validation?.parts?.map((p: Obj) => p.extra_volume_mm3).join("/")} ` +
      `oopsie ${sim.validation?.parts?.map((p: Obj) => p.oopsie_volume_mm3).join("/")}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect((sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict).toBe("pass");
    return { out, ctx };
  }

  test("flat-clip + flown side-B pocket: arc flies side B after pocket before profile, gcode+sim clean", async () => {
    await e2eFlown("e2e-flatclip");
  }, 900_000);

  test("hostile no ready flip: named not flown with remedy, no chamfer cut", async () => {
    // Stock too tight for a registration-hole pair:
    // flip registration is refused, so no ready flip
    // setup exists to expose the bottom rim.
    const { out, ctx } = await runJob("e2e-noflip", {
      toolplan: { tool_change_seconds: 120 }, ...FLY90,
    }, false, "115x95x12", "flatClip");
    const job = readJob(out);
    const flag = (job.flags as string[]).find(
      (f) => f.includes("chamfer_not_flown") && f.toLowerCase().includes("bottom"),
    );
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("partial");
    expect(flag!.toLowerCase()).toMatch(/flip|side-b|router/);
    expect(job.layers.some((l: Obj) => l.operation === "chamfer")).toBe(false);
    const chosen = job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen);
    expect(chosen.layers.some((l: Obj) => l.operation === "chamfer")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some((o: Obj) => o.operation === "chamfer")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 900_000);

  test("flag-off sheet: no chamfer layer/flag/op, side-B pocket still flies", async () => {
    const { out, ctx } = await runJob("e2e-off", {
      toolplan: { tool_change_seconds: 120 },
    }, true);
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    expect(job.layers.some((l: Obj) => l.operation === "chamfer")).toBe(false);
    expect(job.flags.some((f: string) => f.includes("chamfer_detected"))).toBe(false);
    expect(job.flags.some((f: string) => f.includes("chamfer_not_flown"))).toBe(false);
    expect(job.toolpaths.operations.some((o: Obj) => o.operation === "chamfer")).toBe(false);
    expect(job.toolpaths.operations.some(
      (o: Obj) => o.layer.includes("SIDE_B_POCKET") && o.side === "B")).toBe(true);
  }, 900_000);

  test("hostile over-extended / wrongly-mirrored span record: sim fails by name", async () => {
    const { out, ctx } = await e2eFlown("e2e-hostile-base");
    const mutate = async (name: string, fn: (rec: Obj) => void) => {
      const dir = join(root, name);
      cpSync(out, dir, { recursive: true });
      const job = readJob(dir);
      const layer = job.layers.find((l: Obj) => l.operation === "chamfer");
      fn(layer.est.chamfer_edge);
      writeFileSync(join(dir, "job.json"), JSON.stringify(job));
      let message = "";
      let ok: unknown = null;
      try {
        await cmdSim(ctx, { job_dir: dir, verify: true });
        const sim = simVerifyEnvelope(dir) as Obj;
        ok = sim.ok;
        message = JSON.stringify(sim);
      } catch (e) {
        message = e instanceof Error ? e.message : String(e);
      }
      console.log(`${name}: sim ok ${ok} message ${message.slice(0, 400)}`);
      expect(ok).not.toBe(true);
      expect(message).toMatch(/chamfer|probe|gouge|oopsie|side_b|failed/i);
    };
    await mutate("e2e-hostile-over", (rec) => {
      rec.partial.sweep_deg += 30;
      rec.partial.span_length_mm += 17 * (30 * Math.PI / 180);
      rec.partial.end_angle_deg = (rec.partial.end_angle_deg + 30) % 360;
    });
    await mutate("e2e-hostile-mirror", (rec) => {
      const [cx, cy] = rec.centre_mm;
      rec.partial.endpoints_mm = rec.partial.endpoints_mm.map(
        (e: number[]) => [2 * cx - e[0], 2 * cy - e[1]],
      );
      rec.partial.start_angle_deg = (rec.partial.start_angle_deg + 180) % 360;
      rec.partial.end_angle_deg = (rec.partial.end_angle_deg + 180) % 360;
    });
  }, 900_000);
});
