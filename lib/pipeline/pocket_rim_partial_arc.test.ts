// v428pocketrimpartialarc — partial pocket-rim arc
// chamfer measure + opt-in fly or true named refusal.
//
// Verify-first on base v4 1f10ed69 (probe, TMPDIR=
// tmp-scratch, node_modules sibling, never bun install;
// raw-kernel fixtures below, plate 70x50x12, circular
// pocket centre (35,25) wall R15 floor Z6, cone
// R15@Z10 -> R17@Z12 width 2 / height 2 / included 90):
// - flatClip (cone clipped by flat x<=42, top arc sweep
//   228.6 deg, endpoints (42,40.49)/(42,9.51), sharp rim
//   remainder east): off = POCKET_D6 bbox [20,10,50,40]
//   perim 94.25 (wall circle) + PROFILE, post hand_router
//   chamfer pocket top edge. chamfer.fly+90 V-bit:
//   chamfer_ambiguous clipped/partial arc (face bbox
//   24x34) "no single coaxial partial wall band below it
//   (outer span 0.00, inner span 0.00)" — the pocket wall
//   is ONE trimmed cylinder face Z6..12 (sharp sector
//   reaches the top), so the exact wall-band-top match
//   misses it; whole span to hand-router post.
// - step180 (west half cone, sweep 180, endpoints
//   (35,42)/(35,8)): same ambiguous wall-band naming.
// - short25 (25 deg sector, span 7.42 mm): ambiguous
//   no-wall-band (no short/entry naming) + diagonal step
//   faces named width-0 straight chamfer.
// - ledge (semi 86.4) / draft (semi 4.3): ambiguous
//   ledge/draft already named. shallow (floor Z9.90,
//   wall band 0.10 below cone bottom): ambiguous
//   no-wall-band, post cnc_3d pocket floor.
// - csinkPartial (partial cone over hole D6):
//   chamfer_not_flown countersink-owned already named.
// - nonUniform (west half 90 deg cone, east half
//   53.1 deg cone in two faces): all three faces
//   ambiguous "partial circular pocket-rim arc is not
//   flown in this slice", post x2.
// - fullRim flies CHAMFER_POCKET_RING, partial outer arc
//   flies CHAMFER_PARTIAL_RING (controls, existing legs).
//
// Slice shape (M2): opt-in ONLY (same chamfer config,
// default off byte-identical). A clipped cone whose
// opening arc (contour = wide radius), coaxial inner
// wall band (wall = narrow radius, covering the arc
// angularly), sweep/endpoints, and terminations measure
// cleanly flies as a CHAMFER_PARTIAL_POCKET_RING layer
// (ring "pocket" + partial arc span record, so generator
// and sim validate inward geometry): V-bit axis inward
// from the opening over exactly the measured sweep,
// entry/exit feathered by distance to the opening
// arc+chord loop so the cone never gouges the sharp rim
// remainder, pocket floor, or opposite wall; hard order
// after the pocket, before the profile; pocket outline
// stands at the wall radius, sharp remainder uncut,
// post consumed for the flown span. Short arc, ledge/
// draft, non-uniform/mismatched angle, no recorded tool,
// tip margin reaching the pocket floor, endpoint
// tab/clamp/neighbour, countersink-owned cone: named
// chamfer_ambiguous/chamfer_not_flown with the binding
// reason + remedy, never extended past the modeled arc,
// never guessed, tool data never invented. Sim design/
// groove from the measured span record + plan tool,
// never the moves; probes inside the arc, at the
// endpoints, and on the sharp rim remainder; a hostile
// over-extended span record fails sim by name.
//
// E2E LEG: flatClip -> plan -> toolpaths (pocket, then
// chamfer, then profile; axis radius inside the opening,
// angles inside the measured sweep) -> gcode verified ->
// sim ok gouge 0 failed_probes 0 oopsie 0, sharp
// remainder uncut, post consumed; default off: no
// chamfer layer/flag/op, post stands.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/pocket_rim_partial_arc.test.ts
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
import {
  cmdGcode, cmdSim, cmdPlan, cmdToolpaths, type CmdCtx,
} from "../app/commands.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";
import { buildChamfer } from "../execution/toolpaths.ts";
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
  root = mkdtempSync(join(SCRATCH, "pocketrimpartial-"));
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
  const base = (floorZ = 6) =>
    cut(box(0, 0, 0, 70, 50, 12), cyl(35, 25, floorZ, 15, 13 - floorZ));
  // Cone cutter width w / height h at the pocket rim,
  // clipped to x <= clipX (flat termination).
  const flatClip = (clipX: number, floorZ = 6, w = 2, h = 2) =>
    cut(base(floorZ),
      inter(cone(35, 25, 12 - h, 15, 15 + w * (3 / h), 3),
        box(-10, -10, 12 - h, clipX, 60, 13)));
  const halfCone = (west: boolean, w = 2, h = 2) =>
    inter(cone(35, 25, 12 - h, 15, 15 + w * (3 / h), 3),
      west ? box(-10, -10, 12 - h, 35, 60, 13) : box(35, -10, 12 - h, 80, 60, 13));
  const disc = () => fuse(cyl(25, 25, 0, 25, 10), cone(25, 25, 10, 25, 23, 2));
  const variants: Record<string, () => ShapeHandle> = {
    flatClip: () => flatClip(42),
    step180: () => cut(base(), halfCone(true)),
    short25: () => {
      const c = cone(35, 25, 10, 15, 18, 3);
      const b1 = rotZ(box(-30, -30, 10, 35, 80, 13), 77.5);
      const b2 = rotZ(box(-30, -30, 10, 35, 80, 13), -77.5);
      return cut(base(), inter(inter(c, b1), b2));
    },
    ledge: () => flatClip(42, 6, 8, 0.5),
    draft: () =>
      cut(base(), inter(cone(35, 25, 8, 15, 15.3, 4), box(-10, -10, 8, 42, 60, 13))),
    shallow: () => flatClip(42, 9.9),
    nonUniform: () => cut(cut(base(), halfCone(true, 2, 2)), halfCone(false, 1, 2)),
    csinkPartial: () =>
      cut(cut(box(0, 0, 0, 100, 60, 12), cyl(50, 30, -1, 3, 14)),
        inter(cone(50, 30, 9, 3, 7, 4), box(-10, -10, 9, 50, 70, 13))),
    fullRim: () => cut(base(), cone(35, 25, 10, 15, 18, 3)),
    partialDisc: () => cut(disc(), box(40, -10, -1, 80, 60, 13)),
    plainPocket: () => base(),
  };
  for (const [name, build] of Object.entries(variants)) {
    const step = join(root, `${name}.step`);
    writeFileSync(step, raw.exportStep(build()));
    steps.set(name, step);
  }
}, 120_000);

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

const layerNames = (man: PartManifest) => man.layers.map((l) => l.layer);
const chamferLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "chamfer") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const postChamfer = (man: PartManifest) =>
  man.post_process.some((p) => p.feature === "chamfer");

const FLY90 = { chamfer: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 12.7 } };

describe("partial pocket-rim arc detection (v428pocketrimpartialarc)", () => {
  test("default off: flat-clip base stands (no layer, no flag, post stands, pocket at wall)", async () => {
    const { man } = await classify("flatClip");
    expect(layerNames(man)).toEqual(["POCKET_D6.00", "PROFILE_THRU"]);
    const pocket = man.layers.find((l) => l.operation === "pocket") as Obj;
    expect(pocket.est.bbox_mm).toEqual([20, 10, 50, 40]);
    expect(pocket.est.perimeter_mm).toBeCloseTo(2 * Math.PI * 15, 3);
    expect(man.flags.some((f) => f.includes("chamfer_detected"))).toBe(false);
    expect(man.flags.some((f) => f.includes("chamfer_not_flown"))).toBe(false);
    expect(man.flags.some((f) => f.includes("chamfer_ambiguous"))).toBe(false);
    expect(postChamfer(man)).toBe(true);
  }, 60_000);

  test("opt-in + V-bit: flat-clip arc measured + flown layer, pocket wall, post consumed", async () => {
    const { man, dxfs } = await classify("flatClip", FLY90);
    const ch = chamferLayers(man);
    expect(ch.length).toBe(1);
    expect(ch[0]!.layer).toContain("CHAMFER_PARTIAL_POCKET_RING");
    const rec = ch[0]!.est.chamfer_edge;
    expect(rec.ring).toBe("pocket");
    expect(rec.centre_mm).toEqual([35, 25]);
    expect(rec.contour_radius_mm).toBeCloseTo(17, 3);
    expect(rec.wall_radius_mm).toBeCloseTo(15, 3);
    expect(rec.width_mm).toBeCloseTo(2, 3);
    expect(rec.height_mm).toBeCloseTo(2, 3);
    expect(rec.included_angle_deg).toBeCloseTo(90, 1);
    expect(rec.partial.kind).toBe("arc");
    // Flat clip at x42: endpoint angles +-acos(7/17) from
    // +x, sweep = 360 - 2*65.7 = 228.6 deg.
    expect(rec.partial.sweep_deg).toBeCloseTo(228.6, 0);
    expect(rec.partial.span_length_mm).toBeCloseTo(17 * (228.6 * Math.PI / 180), 0);
    const eps = [...(rec.partial.endpoints_mm as number[][])]
      .sort((a, b) => a[1]! - b[1]!);
    expect(eps[0]![0]).toBeCloseTo(42, 2);
    expect(eps[0]![1]).toBeCloseTo(9.51, 2);
    expect(eps[1]![0]).toBeCloseTo(42, 2);
    expect(eps[1]![1]).toBeCloseTo(40.49, 2);
    expect(rec.partial.termination).toEqual(["flat", "flat"]);
    expect(dxfs.has(ch[0]!.layer)).toBe(true);
    const pocket = man.layers.find((l) => l.operation === "pocket") as Obj;
    expect(pocket.est.bbox_mm).toEqual([20, 10, 50, 40]);
    const flag = flagWith(man, "chamfer_detected");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("partial");
    expect(flag!.toLowerCase()).toContain("pocket");
    expect(flag!.toLowerCase()).toContain("sharp");
    expect(postChamfer(man)).toBe(false);
  }, 60_000);

  test("opt-in + V-bit: step-terminated half arc measured + flown", async () => {
    const { man } = await classify("step180", FLY90);
    const ch = chamferLayers(man);
    expect(ch.length).toBe(1);
    const rec = ch[0]!.est.chamfer_edge;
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
    expect(chamferLayers(noTool.man).length).toBe(0);
    const f1 = flagWith(noTool.man, "chamfer_not_flown");
    expect(f1).toBeDefined();
    expect(f1!.toLowerCase()).toContain("partial");
    expect(f1!.toLowerCase()).toContain("pocket");
    expect(f1!.toLowerCase()).toMatch(/v-bit|vbit|tool/);
    expect(postChamfer(noTool.man)).toBe(true);
    const off = await classify("flatClip", {
      chamfer: { fly: true, vbit_angle_deg: 60, vbit_dia_mm: 12.7 },
    });
    expect(chamferLayers(off.man).length).toBe(0);
    expect(flagWith(off.man, "chamfer_not_flown")).toContain("90");
    expect(flagWith(off.man, "chamfer_not_flown")).toContain("60");
    expect(postChamfer(off.man)).toBe(true);
    const small = await classify("flatClip", {
      chamfer: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 3 },
    });
    expect(chamferLayers(small.man).length).toBe(0);
    expect(flagWith(small.man, "chamfer_not_flown")!.toLowerCase())
      .toMatch(/reach|radius|diameter|dia/);
    expect(postChamfer(small.man)).toBe(true);
  }, 60_000);

  test("short arc / ledge / draft / shallow floor: ambiguous named, no layer guessed", async () => {
    const short = await classify("short25", FLY90);
    expect(chamferLayers(short.man).length).toBe(0);
    const f1 = short.man.flags.find(
      (f) => f.includes("chamfer_ambiguous") && /short|span|entry/i.test(f) &&
        /arc|pocket/i.test(f),
    );
    expect(f1).toBeDefined();
    for (const name of ["ledge", "draft"]) {
      const r = await classify(name, FLY90);
      expect(chamferLayers(r.man).length).toBe(0);
      expect(flagWith(r.man, "chamfer_ambiguous")!.toLowerCase())
        .toMatch(/ledge|draft/);
    }
    const shallow = await classify("shallow", FLY90);
    expect(chamferLayers(shallow.man).length).toBe(0);
    const f4 = flagWith(shallow.man, "chamfer_ambiguous");
    expect(f4).toBeDefined();
    expect(f4!.toLowerCase()).toMatch(/floor|tip|wall band/);
  }, 60_000);

  test("non-uniform sectors: matching arc flies, mismatched named, post stands for it", async () => {
    const { man } = await classify("nonUniform", FLY90);
    const ch = chamferLayers(man);
    expect(ch.length).toBe(1);
    expect(ch[0]!.est.chamfer_edge.included_angle_deg).toBeCloseTo(90, 1);
    const nf = flagWith(man, "chamfer_not_flown");
    expect(nf).toBeDefined();
    expect(nf).toContain("53");
    expect(postChamfer(man)).toBe(true);
  }, 60_000);

  test("countersink-owned partial cone: never double-flown, named", async () => {
    const chamferOnly = await classify("csinkPartial", FLY90);
    expect(chamferLayers(chamferOnly.man).length).toBe(0);
    const flag = flagWith(chamferOnly.man, "chamfer_not_flown");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("countersink");
    const both = await classify("csinkPartial", {
      ...FLY90,
      countersink: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 12.7 },
    });
    expect(chamferLayers(both.man).length).toBe(0);
    expect(both.man.layers.filter((l) => l.operation === "countersink").length)
      .toBeLessThanOrEqual(1);
  }, 60_000);

  test("full pocket ring + partial outer arc + plain pocket controls unchanged", async () => {
    const full = await classify("fullRim", FLY90);
    const fch = chamferLayers(full.man);
    expect(fch.length).toBe(1);
    expect(fch[0]!.layer).toContain("CHAMFER_POCKET_RING");
    expect(fch[0]!.layer).not.toContain("PARTIAL");
    expect(fch[0]!.est.chamfer_edge.partial).toBeUndefined();
    const outer = await classify("partialDisc", FLY90);
    const och = chamferLayers(outer.man);
    expect(och.length).toBe(1);
    expect(och[0]!.layer).toContain("CHAMFER_PARTIAL_RING");
    expect(och[0]!.est.chamfer_edge.ring).toBe("outer");
    const plain = await classify("plainPocket", FLY90);
    expect(chamferLayers(plain.man).length).toBe(0);
    expect(plain.man.flags).toEqual([]);
    expect(plain.man.post_process).toEqual([]);
  }, 60_000);
});

describe("partial pocket-rim generator hostile (v428pocketrimpartialarc)", () => {
  // Opening arc R17 sweep 65.7 -> 294.3 deg + flat chord.
  const a0 = Math.acos(7 / 17);
  const e1 = { x: 42, y: 25 + Math.sqrt(289 - 49) };
  const e2 = { x: 42, y: 25 - Math.sqrt(289 - 49) };
  const contourLoop = (): Obj => ({
    layer: "CHAMFER_PARTIAL_POCKET_RING", closed: true,
    segs: [
      { kind: "arc", c: { x: 35, y: 25 }, r: 17, a0, a1: 2 * Math.PI - a0, ccw: true },
      { kind: "line", p1: e2, p2: e1 },
    ],
  });
  const partialLayer = (partial: Obj, ring = "pocket", contourR = 17, wallR = 15): Obj => ({
    layer: "CHAMFER_PARTIAL_POCKET_RING_R17.00_W2.00_H2.00",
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
        tool_source: "config", edge: "top", ring,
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
      expect(r).toBeCloseTo(14.75, 2); // move coords r3-rounded
      const ang = ((Math.atan2(m.y - 25, m.x - 35) * 180 / Math.PI) + 360) % 360;
      expect(ang).toBeGreaterThanOrEqual(a0 * 180 / Math.PI - 0.01); // r3 coord rounding
      expect(ang).toBeLessThanOrEqual(360 - a0 * 180 / Math.PI + 0.01);
      // Groove disc never crosses the flat chord x=42.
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

  test("neighbour at endpoint / clamp / tab band refuse by name", () => {
    expect(errorNameOf(() => build(partialLayer(goodPartial()), {
      keepOuts: [{ name: "Neighbour", pts: [{ x: 40, y: 38 }] }],
    }))).toBe("chamfer_neighbour_collision");
    expect(errorNameOf(() => build(partialLayer(goodPartial()), {
      clamps: [{ id: "C1", x: 25, y: 25, w: 10, d: 10 }],
    }))).toBe("chamfer_clamp_collision");
    expect(errorNameOf(() => build(partialLayer(goodPartial()), {
      tabThicknessMm: 10, partThicknessMm: 12,
    }))).toBe("chamfer_tab_collision");
    expect(build(partialLayer(goodPartial()), {
      keepOuts: [{ name: "Neighbour", pts: [{ x: 90, y: 25 }] }],
      tabThicknessMm: 3, partThicknessMm: 12,
    }).length).toBe(1);
  });

  test("hostile / over-extended span, ring mismatch, axis collapse refuse by name", () => {
    // Sweep extended past the modeled arc into the sharp
    // remainder (endpoints no longer land).
    expect(errorNameOf(() => build(partialLayer({
      ...goodPartial(),
      sweep_deg: sweepDeg + 30,
      span_length_mm: 17 * ((sweepDeg + 30) * Math.PI / 180),
    })))).toMatch(/chamfer_partial/);
    // Endpoint moved into the sharp remainder.
    expect(errorNameOf(() => build(partialLayer({
      ...goodPartial(), endpoints_mm: [[50, 25], [e2.x, e2.y]],
    })))).toMatch(/chamfer_partial/);
    // Pocket radii claimed as an outer ring (wall inside
    // contour) — inward/outward geometry mismatch.
    expect(errorNameOf(() => build(partialLayer(goodPartial(), "outer"))))
      .toMatch(/chamfer_partial|chamfer_record/);
    // Opening so small the inward axis reaches the centre
    // / opposite wall.
    expect(errorNameOf(() => build(partialLayer(goodPartial(), "pocket", 2, 0.5))))
      .toMatch(/chamfer_ring_axis_collapse|chamfer_partial/);
  });
});

describe("partial pocket-rim fly e2e (plan -> toolpaths -> gcode -> sim)", () => {
  const runJob = async (name: string, stepName: string, cfg: Obj) => {
    const cfgPath = join(root, `${name}-config.json`);
    writeFileSync(cfgPath, JSON.stringify(cfg));
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    const out = join(root, name);
    const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
    await cmdPlan(ctx, { step: steps.get(stepName)!, out, mode: "full" });
    return { out, ctx };
  };
  const base = { toolplan: { tool_change_seconds: 120 } };

  test(
    "flat-clip flown after pocket before profile, sim-clean; default off no chamfer",
    async () => {
      const on = await runJob("e2e-flatclip", "flatClip", { ...base, ...FLY90 });
      await cmdToolpaths(on.ctx, { job_dir: on.out });
      const job = JSON.parse(readFileSync(join(on.out, "job.json"), "utf-8")) as Obj;
      const ch = job.layers.find((l: Obj) => l.operation === "chamfer");
      expect(ch).toBeDefined();
      expect(ch.layer).toContain("CHAMFER_PARTIAL_POCKET_RING");
      expect(job.flags.some((f: string) => f.includes("chamfer_detected"))).toBe(true);
      expect(job.post_process.some((p: Obj) => p.feature === "chamfer")).toBe(false);
      const chosen = job.tool_plan.plans.find(
        (p: Obj) => p.id === job.tool_plan.chosen,
      );
      const planCh = chosen.layers.find((l: Obj) => l.operation === "chamfer");
      expect(planCh).toBeDefined();
      expect(planCh.kind).toBe("v-bit");
      const ops = job.toolpaths.operations as Obj[];
      const pocketIdx = ops.findIndex((o) => o.operation === "pocket");
      const chIdx = ops.findIndex((o) => o.operation === "chamfer");
      const profIdx = ops.findIndex((o) => o.operation === "profile");
      expect(pocketIdx).toBeGreaterThanOrEqual(0);
      expect(chIdx).toBeGreaterThan(pocketIdx);
      expect(chIdx).toBeLessThan(profIdx);
      expect(ops[chIdx]!.moves.length).toBeGreaterThan(0);
      // Axis inside the opening, angles inside the sweep,
      // groove disc never crossing the flat chord.
      for (const m of ops[chIdx]!.moves as Obj[]) {
        if (typeof m.x !== "number" || typeof m.y !== "number") continue;
        const r = Math.hypot(m.x - 35, m.y - 25);
        expect(r).toBeCloseTo(14.75, 2);
        const ang = ((Math.atan2(m.y - 25, m.x - 35) * 180 / Math.PI) + 360) % 360;
        expect(ang).toBeGreaterThanOrEqual(65.7 - 1);
        expect(ang).toBeLessThanOrEqual(294.3 + 1);
      }
      await cmdSim(on.ctx, { job_dir: on.out, verify: true });
      await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
      await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
      const sim = simVerifyEnvelope(on.out) as Obj;
      console.log(
        `e2e-flatclip: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
          `failed_probes ${sim.counts?.failed_probes} ` +
          `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
          `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3} ` +
          `error ${sim.validation?.parts?.[0]?.error}`,
      );
      expect(sim.ok).toBe(true);
      expect(sim.global.gouge_columns).toBe(0);
      expect(sim.counts.failed_probes).toBe(0);
      expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);
      const off = await runJob("e2e-off", "flatClip", base);
      await cmdToolpaths(off.ctx, { job_dir: off.out });
      const offJob = JSON.parse(readFileSync(join(off.out, "job.json"), "utf-8")) as Obj;
      expect(offJob.layers.some((l: Obj) => l.operation === "chamfer")).toBe(false);
      expect(offJob.flags.some((f: string) => f.includes("chamfer_detected"))).toBe(false);
      expect(offJob.post_process.some((p: Obj) => p.feature === "chamfer")).toBe(true);
      expect(existsSync(join(off.out, "job.json"))).toBe(true);
    },
    300_000,
  );

  test(
    "hostile over-extended span record: sim fails by name",
    async () => {
      const on = await runJob("e2e-hostile", "flatClip", { ...base, ...FLY90 });
      await cmdToolpaths(on.ctx, { job_dir: on.out });
      const job = JSON.parse(readFileSync(join(on.out, "job.json"), "utf-8")) as Obj;
      const ch = job.layers.find((l: Obj) => l.operation === "chamfer");
      expect(ch).toBeDefined();
      ch.est.chamfer_edge.partial.sweep_deg += 30;
      ch.est.chamfer_edge.partial.span_length_mm += 17 * (30 * Math.PI / 180);
      ch.est.chamfer_edge.partial.end_angle_deg =
        (ch.est.chamfer_edge.partial.end_angle_deg + 30) % 360;
      writeFileSync(join(on.out, "job.json"), JSON.stringify(job));
      let message = "";
      try {
        await cmdSim(on.ctx, { job_dir: on.out, verify: true });
        const sim = simVerifyEnvelope(on.out) as Obj;
        message = JSON.stringify(sim);
        expect(sim.ok).toBe(false);
      } catch (e) {
        message = e instanceof Error ? e.message : String(e);
      }
      expect(message).toMatch(/chamfer_record_missing|chamfer.*record|partial/);
    },
    300_000,
  );
});
