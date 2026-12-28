// v428bottompartialchamfer — bottom partial chamfer
// flies side-B in a ready flip setup (Round 18 refill).
//
// Verify-first census on base v4 1f10ed69 (probe,
// TMPDIR=tmp-scratch, node_modules copied from
// radiusbitroute sibling, never bun install; raw-kernel
// fixtures below):
// - bpStraight (100x60x12, south bottom chamfer width
//   2 / height 2 over x20..80 only, sharp remainder
//   x0..20 + x80..100): PROFILE_THRU bbox [0,0,100,60]
//   (wall outline already), post chamfer outer bottom
//   edge; chamfer.fly+90deg V-bit: chamfer_not_flown
//   "partial bottom-edge chamfer span (20.00,2.00)-
//   (80.00,2.00), length 60.00 mm, 2.00x2.00 mm, face
//   45.0 deg, included 90.0 deg, termination step/step
//   — NOT FLOWN from the top setup: a partial bottom
//   chamfer is side-B work or router-table post work".
//   Identical with a bottom pocket 30x20 depth 4 on
//   the part (flown side-B work censused) and with no
//   tool named — the span is measured, then refused
//   unconditionally, tool/flip never priced.
// - bpArc (bottom disc cone R23->R25 height 2 clipped
//   flat at x40): PROFILE bbox [0,0.11,40,49.89]
//   (silhouette chord sampling, not the wall arc),
//   PROFILE OUTLINE DIFFERS + VERTICAL WALLS EXTEND
//   0.11 + post chamfer decision_needed; chamfer.fly:
//   chamfer_not_flown "partial bottom circular chamfer
//   arc at centre (25.00,25.00), width 2.00 x height
//   2.00 — NOT FLOWN from the top setup" (no sweep /
//   endpoints / terminations measured). Identical
//   with a bottom pocket 20x20 depth 4 censused.
// - bpStraightShort (span x47..53): chamfer_ambiguous
//   span too short, feather zones need 9.00 mm
//   (already named). Top partial and bottom full
//   straight/ring chamfer already fly (adjacent legs).
//
// Slice shape (M2): opt-in ONLY (same chamfer config,
// default off byte-identical). The bottom partial span
// is measured exactly like the top one (straight:
// endpoints/normal/terminations, wall outline over the
// span only, sharp remainder unchanged; arc: centre,
// contour/wall radii, endpoint angles/sweep, flat
// terminations, wall arc + chord), profile corrected
// whether flown or not, and a CHAMFER_PARTIAL_SIDE_B /
// CHAMFER_PARTIAL_RING_SIDE_B layer (edge=bottom,
// partial span record) emitted only with a matching
// recorded V-bit (tool data never invented; else
// chamfer_not_flown with the binding reason + remedy,
// post stands). Plan synthesis flies it ONLY in a
// ready flip setup whose sheet already carries flown
// side-B work, before the side-B profile, mirrored
// through the flip datum; registration-hole reach is
// priced on the mirrored span groove, not the full
// edge; no flip / no flown side-B work / hole in span
// groove reach / height reaching the tab band strips
// it and names chamfer_not_flown + remedy — never
// flown from side A, never extended past the modeled
// span. Generator feathering cannot gouge the sharp
// remainder or terminating feature; neighbour/clamp
// inside the span groove (not the sharp remainder's)
// refuse by name. Sim design/groove surfaces derive
// from the span record + plan tool in both frames
// (mirrored span in the flipped setup, bottom void
// cross-flip), probes inside the span, at endpoints,
// and on the sharp remainder; an over-extended or
// wrongly-mirrored span record fails sim by name
// (verifier never weakened). Short span, ledge /
// non-uniform termination, angle mismatch, no tool,
// countersink-owned partial cone: named, none cut.
//
// E2E LEG: bottom partial straight + bottom partial
// arc sheets with flown side-B pocket work -> plan ->
// guides -> toolpaths both setups (chamfer side B
// before side-B profile, absent side A) -> gcode both
// setups verified -> sim ok gouge 0 failed_probes 0
// side_b pass, post consumed; no-flip variants named
// not flown with remedy, no chamfer cut; flag-off no
// chamfer layer/flag/op.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/bottom_partial_chamfer.test.ts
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
  root = mkdtempSync(join(SCRATCH, "bottompartialchamfer-"));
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
  const cyl = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const cone = (cx: number, cy: number, z: number, r1: number, r2: number, h: number) =>
    raw.translate(raw.makeCone(r1, r2, h), cx, cy, z);
  // Bottom wedge cutter: plane through (y=0, z=pz),
  // a=-45deg, pz=2 cuts the south bottom chamfer width
  // 2 / height 2 over x in [x0, x1] (partial_arc form).
  const wedge = (x0: number, x1: number, pz: number, a: number, v0 = 0, v1 = 16) =>
    raw.rotate(
      box(x0, -16, pz + v0, x1, 16, pz + v1),
      { point: { x: 0, y: 0, z: pz }, direction: { x: 1, y: 0, z: 0 } },
      a,
    );
  const plate = () => box(0, 0, 0, 100, 60, 12);
  const bottomDisc = () => fuse(cone(25, 25, 0, 23, 25, 2), cyl(25, 25, 2, 25, 10));
  const variants: Record<string, () => ShapeHandle> = {
    bpStraight: () => cut(plate(), wedge(20, 80, 2, -Math.PI / 4, -16, 0)),
    bpStraightPocket: () =>
      cut(cut(plate(), wedge(20, 80, 2, -Math.PI / 4, -16, 0)),
        box(35, 20, -1, 65, 40, 4)),
    // Full south edge chamfered, other edges sharp:
    // corner terminations at both span ends.
    bpStraightCorner: () => cut(plate(), wedge(-10, 110, 2, -Math.PI / 4, -16, 0)),
    bpStraightShort: () => cut(plate(), wedge(47, 53, 2, -Math.PI / 4, -16, 0)),
    // 45deg span x20..50 into a 63.4deg slope x50..80.
    bpLedge: () =>
      cut(cut(plate(), wedge(20, 50, 2, -Math.PI / 4, -16, 0)),
        wedge(50, 80, 2, -Math.atan(0.5), -16, 0)),
    bpArc: () => cut(bottomDisc(), box(40, -10, -1, 80, 60, 13)),
    bpArcPocket: () =>
      cut(cut(bottomDisc(), box(40, -10, -1, 80, 60, 13)),
        box(15, 15, -1, 35, 35, 4)),
    bottomDisc,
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
    ["sheetStraight", "bpStraightPocket"],
    ["sheetArc", "bpArcPocket"],
    ["sheetStraightNoFlip", "bpStraight"],
    ["sheetArcNoFlip", "bpArc"],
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

const chamferLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "chamfer") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const postChamfer = (man: PartManifest) =>
  man.post_process.some((p) => p.feature === "chamfer");

describe("bottom partial chamfer detection (v428bottompartialchamfer)", () => {
  test("default off: straight + arc base stands (no layer, no chamfer flag, post stands)", async () => {
    const s = await classify("bpStraightPocket");
    expect(chamferLayers(s).length).toBe(0);
    expect(s.flags.some((f) => f.includes("chamfer_"))).toBe(false);
    expect(postChamfer(s)).toBe(true);
    const prof = s.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 100, 60]);
    const d = await classify("bpArcPocket");
    expect(chamferLayers(d).length).toBe(0);
    expect(d.flags.some((f) => f.includes("chamfer_"))).toBe(false);
    expect(postChamfer(d)).toBe(true);
  }, 60_000);

  test("opt-in + V-bit: bottom partial straight span measured, SIDE_B layer, profile wall, post consumed", async () => {
    const man = await classify("bpStraightPocket", FLY90);
    const ch = chamferLayers(man);
    expect(ch.length).toBe(1);
    expect(ch[0]!.layer).toContain("CHAMFER_PARTIAL");
    expect(ch[0]!.layer).toContain("SIDE_B");
    const rec = ch[0]!.est.chamfer_edge;
    expect(rec.edge).toBe("bottom");
    expect(rec.width_mm).toBeCloseTo(2, 3);
    expect(rec.height_mm).toBeCloseTo(2, 3);
    expect(rec.partial.kind).toBe("straight");
    expect(rec.partial.span_length_mm).toBeCloseTo(60, 3);
    const eps = [...(rec.partial.endpoints_mm as number[][])]
      .sort((a, b) => a[0]! - b[0]!);
    expect(eps[0]![0]).toBeCloseTo(20, 3);
    expect(eps[0]![1]).toBeCloseTo(2, 3);
    expect(eps[1]![0]).toBeCloseTo(80, 3);
    expect(eps[1]![1]).toBeCloseTo(2, 3);
    expect(rec.partial.normal_mm[0]).toBeCloseTo(0, 6);
    expect(rec.partial.normal_mm[1]).toBeCloseTo(-1, 6);
    expect(rec.partial.termination).toEqual(["step", "step"]);
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 100, 60]);
    const flag = flagWith(man, "chamfer_detected");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("partial");
    expect(flag!.toLowerCase()).toContain("bottom");
    expect(flag!.toLowerCase()).toContain("side-b");
    expect(flag!.toLowerCase()).toContain("sharp");
    expect(postChamfer(man)).toBe(false);
  }, 60_000);

  test("corner terminations: full south edge span measured corner/corner", async () => {
    const man = await classify("bpStraightCorner", FLY90);
    const ch = chamferLayers(man);
    expect(ch.length).toBe(1);
    const rec = ch[0]!.est.chamfer_edge;
    expect(rec.edge).toBe("bottom");
    expect(rec.partial.kind).toBe("straight");
    expect(rec.partial.span_length_mm).toBeCloseTo(100, 3);
    expect(rec.partial.termination).toEqual(["corner", "corner"]);
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 100, 60]);
    expect(postChamfer(man)).toBe(false);
  }, 60_000);

  test("opt-in + V-bit: bottom partial arc span measured, SIDE_B ring layer, profile wall arc, post consumed", async () => {
    const man = await classify("bpArcPocket", FLY90);
    const ch = chamferLayers(man);
    expect(ch.length).toBe(1);
    expect(ch[0]!.layer).toContain("CHAMFER_PARTIAL_RING");
    expect(ch[0]!.layer).toContain("SIDE_B");
    const rec = ch[0]!.est.chamfer_edge;
    expect(rec.edge).toBe("bottom");
    expect(rec.ring).toBe("outer");
    expect(rec.centre_mm).toEqual([25, 25]);
    expect(rec.contour_radius_mm).toBeCloseTo(23, 3);
    expect(rec.wall_radius_mm).toBeCloseTo(25, 3);
    expect(rec.partial.kind).toBe("arc");
    expect(rec.partial.sweep_deg).toBeCloseTo(261.4, 0);
    expect(rec.partial.span_length_mm).toBeCloseTo(23 * (261.4 * Math.PI / 180), 0);
    for (const e of rec.partial.endpoints_mm as number[][]) {
      expect(e[0]).toBeCloseTo(40, 2);
    }
    expect(rec.partial.termination).toEqual(["flat", "flat"]);
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm[0]).toBeCloseTo(0, 2);
    expect(prof.est.bbox_mm[1]).toBeCloseTo(0, 2);
    expect(prof.est.bbox_mm[2]).toBeCloseTo(40, 2);
    expect(prof.est.bbox_mm[3]).toBeCloseTo(50, 2);
    const flag = flagWith(man, "chamfer_detected");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("partial");
    expect(flag!.toLowerCase()).toContain("bottom");
    expect(flag!.toLowerCase()).toContain("side-b");
    expect(postChamfer(man)).toBe(false);
    expect(flagWith(man, "PROFILE OUTLINE DIFFERS")).toBeUndefined();
  }, 60_000);

  test("opt-in, no tool / angle mismatch: NOT FLOWN named with remedy, post stands", async () => {
    const noTool = await classify("bpStraight", { chamfer: { fly: true } });
    expect(chamferLayers(noTool).length).toBe(0);
    const f1 = flagWith(noTool, "chamfer_not_flown");
    expect(f1).toBeDefined();
    expect(f1!.toLowerCase()).toContain("partial");
    expect(f1!.toLowerCase()).toContain("bottom");
    expect(f1!.toLowerCase()).toMatch(/v-bit|vbit|tool/);
    expect(postChamfer(noTool)).toBe(true);
    const off = await classify("bpArc", {
      chamfer: { fly: true, vbit_angle_deg: 60, vbit_dia_mm: 12.7 },
    });
    expect(chamferLayers(off).length).toBe(0);
    const f2 = flagWith(off, "chamfer_not_flown");
    expect(f2).toBeDefined();
    expect(f2!.toLowerCase()).toContain("partial");
    expect(f2).toContain("90");
    expect(f2).toContain("60");
    expect(postChamfer(off)).toBe(true);
  }, 60_000);

  test("short span / ledge termination: ambiguous named, no layer guessed", async () => {
    const short = await classify("bpStraightShort", FLY90);
    expect(chamferLayers(short).length).toBe(0);
    const f1 = flagWith(short, "chamfer_ambiguous");
    expect(f1).toBeDefined();
    expect(f1!.toLowerCase()).toMatch(/short|span|entry/);
    const ledge = await classify("bpLedge", FLY90);
    expect(chamferLayers(ledge).length).toBe(0);
    const f2 = flagWith(ledge, "chamfer_ambiguous");
    expect(f2).toBeDefined();
    expect(f2!.toLowerCase()).toMatch(/non-uniform|ledge|angle/);
  }, 60_000);

  test("bottom full ring control unchanged (SIDE_B, no partial record)", async () => {
    const man = await classify("bottomDisc", FLY90);
    const ch = chamferLayers(man);
    expect(ch.length).toBe(1);
    expect(ch[0]!.layer).toContain("CHAMFER_RING_SIDE_B");
    expect(ch[0]!.est.chamfer_edge.partial).toBeUndefined();
  }, 60_000);
});

describe("bottom partial chamfer generator hostile (v428bottompartialchamfer)", () => {
  // Bottom contour of the partial-straight fixture.
  const contourLoop = (): Obj => ({
    layer: "CHAMFER_PARTIAL_SIDE_B", closed: true,
    segs: [
      { kind: "line", p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 } },
      { kind: "line", p1: { x: 20, y: 0 }, p2: { x: 20, y: 2 } },
      { kind: "line", p1: { x: 20, y: 2 }, p2: { x: 80, y: 2 } },
      { kind: "line", p1: { x: 80, y: 2 }, p2: { x: 80, y: 0 } },
      { kind: "line", p1: { x: 80, y: 0 }, p2: { x: 100, y: 0 } },
      { kind: "line", p1: { x: 100, y: 0 }, p2: { x: 100, y: 60 } },
      { kind: "line", p1: { x: 100, y: 60 }, p2: { x: 0, y: 60 } },
      { kind: "line", p1: { x: 0, y: 60 }, p2: { x: 0, y: 0 } },
    ],
  });
  const partialLayer = (partial: Obj): Obj => ({
    layer: "CHAMFER_PARTIAL_SIDE_B_W2.00_H2.00",
    operation: "chamfer",
    start_depth: 0,
    cut_depth: 2.25,
    est: {
      vbit_angle_deg: 90,
      vbit_dia_mm: 12.7,
      chamfer_edge: {
        width_mm: 2, height_mm: 2, tip_margin_mm: 0.25,
        face_angle_from_vertical_deg: 45, included_angle_deg: 90,
        contour_source: "partial straight chamfer span measured from the solid",
        tool_source: "config", edge: "bottom", partial,
      },
    },
  });
  const goodPartial = (): Obj => ({
    kind: "straight",
    span_length_mm: 60,
    endpoints_mm: [[20, 2], [80, 2]],
    normal_mm: [0, -1],
    termination: ["step", "step"],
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

  test("axis flies exactly the span, feathered at step endpoints", () => {
    const out = build(partialLayer(goodPartial()));
    const moves = out[0].moves as Obj[];
    const xs = moves.map((m) => m.x).filter((x) => typeof x === "number");
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(20 - 1e-9);
    expect(Math.max(...xs)).toBeLessThanOrEqual(80 + 1e-9);
    const zAt = (x: number) => {
      const near = moves.filter((m) => typeof m.x === "number" && Math.abs(m.x - x) < 0.6 && typeof m.z === "number");
      return Math.min(...near.map((m) => m.z));
    };
    expect(zAt(50)).toBeCloseTo(9.75, 3);
    expect(zAt(20)).toBeGreaterThan(11);
    expect(zAt(80)).toBeGreaterThan(11);
  });

  test("neighbour / clamp inside span groove refuse; by sharp remainder fly", () => {
    expect(errorNameOf(() => build(partialLayer(goodPartial()), {
      keepOuts: [{ name: "Neighbour", pts: [{ x: 50, y: -2 }] }],
    }))).toBe("chamfer_neighbour_collision");
    expect(errorNameOf(() => build(partialLayer(goodPartial()), {
      clamps: [{ id: "C1", x: 50, y: -6, w: 20, d: 12 }],
    }))).toBe("chamfer_clamp_collision");
    // Sharp remainder only: the span groove cannot reach.
    expect(build(partialLayer(goodPartial()), {
      keepOuts: [{ name: "Neighbour", pts: [{ x: 10, y: -2 }] }],
      clamps: [{ id: "C1", x: 5, y: -8, w: 10, d: 8 }],
    }).length).toBe(1);
  });

  test("tab band priced from the bottom: height reaching tab refuses, thick tab flies", () => {
    expect(errorNameOf(() => build(partialLayer(goodPartial()), {
      tabThicknessMm: 1.5, partThicknessMm: 12,
    }))).toBe("chamfer_tab_collision");
    expect(build(partialLayer(goodPartial()), {
      tabThicknessMm: 3, partThicknessMm: 12,
    }).length).toBe(1);
    // A 10 mm tab bridge stands above the 2 mm bottom
    // chamfer plane — the top-form tip-depth check must
    // not refuse a bottom span.
    expect(build(partialLayer(goodPartial()), {
      tabThicknessMm: 10, partThicknessMm: 12,
    }).length).toBe(1);
  });

  test("hostile / over-extended / wrongly-oriented span record refuses by name", () => {
    expect(errorNameOf(() => build(partialLayer({
      ...goodPartial(), endpoints_mm: [[10, 2], [80, 2]], span_length_mm: 70,
    })))).toMatch(/chamfer_partial/);
    expect(errorNameOf(() => build(partialLayer({
      ...goodPartial(), span_length_mm: 90,
    })))).toMatch(/chamfer_partial/);
    expect(errorNameOf(() => build(partialLayer({
      ...goodPartial(), normal_mm: [0, 1],
    })))).toMatch(/chamfer_partial/);
    expect(errorNameOf(() => build(partialLayer({
      ...goodPartial(), endpoints_mm: [[20, 2], [23, 2]], span_length_mm: 3,
    })))).toMatch(/chamfer_partial/);
  });
});

describe("bottom partial chamfer synthesis hostile (unit)", () => {
  // Fabricated two-sided job: bottom pocket flies side
  // B, bottom partial chamfer span (40,22)-(100,22) on
  // the south edge of a part whose wall bbox is
  // [20,20,120,80]. Registration-hole reach is priced
  // on the span groove, not the full edge.
  function synthetic(hole: [number, number], tabThickness: number) {
    const job: Obj = {
      layers: [
        {
          layer: "P01__PROFILE_THRU", part: "P01", operation: "profile",
          start_depth: 0, cut_depth: 12, segment_count: 4, est: {},
        },
        {
          layer: "P01__CHAMFER_PARTIAL_SIDE_B_W2.00_H2.00",
          part: "P01", operation: "chamfer",
          start_depth: 0, cut_depth: 2.25, segment_count: 8,
          est: {
            bbox_mm: [20, 20, 120, 80],
            vbit_angle_deg: 90, vbit_dia_mm: 12.7,
            chamfer_edge: {
              width_mm: 2, height_mm: 2,
              face_angle_from_vertical_deg: 45,
              included_angle_deg: 90, tip_margin_mm: 0.25,
              contour_source: "partial straight chamfer span measured from the solid",
              tool_source: "config", edge: "bottom",
              partial: {
                kind: "straight", span_length_mm: 60,
                endpoints_mm: [[40, 22], [100, 22]],
                normal_mm: [0, -1],
                termination: ["step", "step"],
              },
            },
          },
        },
      ],
      parts: [{
        name: "P01",
        bottom_features: [{
          type: "pocket", side: "bottom",
          footprint_mm: [50, 35, 80, 55], depth_mm: 4,
          floor_z_mm: 4, area_mm2: 600,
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

  test("registration hole inside mirrored span groove: stripped + named", () => {
    // Hole (70,18) is 4 mm from the span segment;
    // groove reach 4.50 + pin radius 3 = 7.50.
    const { job, plan } = synthetic([70, 18], 3);
    synthesizeSideB(job as never, [plan as never]);
    expect(job.layers.some((l: Obj) => l.operation === "chamfer")).toBe(false);
    expect(plan.layers.some((l: Obj) => l.operation === "chamfer")).toBe(false);
    const flag = job.flags.find((f: string) => f.includes("chamfer_not_flown"));
    expect(flag).toBeDefined();
    expect(flag).toContain("registration hole");
    expect(plan.layers.some((l: Obj) => l.layer.includes("SIDE_B_POCKET"))).toBe(true);
  });

  test("hole by the sharp remainder only: flies side B before profile", () => {
    // Hole (25,18) is inside the full-edge groove reach
    // (2 mm from the wall) but 15.5 mm from the span
    // segment — the span groove cannot reach it.
    const { job, plan } = synthetic([25, 18], 3);
    synthesizeSideB(job as never, [plan as never]);
    const planCh = plan.layers.find((l: Obj) => l.operation === "chamfer");
    expect(planCh).toBeDefined();
    expect(planCh.side).toBe("B");
    const profIdx = plan.layers.findIndex((l: Obj) => l.operation === "profile");
    expect(plan.layers.indexOf(planCh)).toBeLessThan(profIdx);
    const flown = job.flags.find((f: string) => f.includes("SIDE-B CHAMFER FLOWN"));
    expect(flown).toBeDefined();
    expect(flown!.toLowerCase()).toContain("partial");
  });

  test("span height reaching the tab band: stripped + named", () => {
    const { job, plan } = synthetic([5, 5], 1.5);
    synthesizeSideB(job as never, [plan as never]);
    expect(job.layers.some((l: Obj) => l.operation === "chamfer")).toBe(false);
    expect(job.flags.some((f: string) =>
      f.includes("chamfer_not_flown") && f.includes("tab"))).toBe(true);
  });
});

describe("bottom partial chamfer side-B e2e", () => {
  async function runJob(name: string, step: string, cfg: Obj) {
    const cfgPath = join(root, `${name}-config.json`);
    writeFileSync(cfgPath, JSON.stringify(cfg));
    const out = join(root, name);
    const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
    await cmdPlan(ctx, { step, out, mode: "full", material: "240x140x12" });
    return { out, ctx };
  }
  const readJob = (dir: string) =>
    JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;

  async function e2eFlown(name: string, sheet: string) {
    const { out, ctx } = await runJob(name, steps.get(sheet)!, {
      toolplan: { tool_change_seconds: 120 }, ...FLY90,
    });
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const chosen = job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen);
    const planCh = chosen.layers.find((l: Obj) => l.operation === "chamfer");
    expect(planCh).toBeDefined();
    expect(planCh.side).toBe("B");
    expect(planCh.kind).toBe("v-bit");
    const jobCh = job.layers.find((l: Obj) => l.operation === "chamfer");
    expect(jobCh.est.chamfer_edge.edge).toBe("bottom");
    expect(jobCh.est.chamfer_edge.partial).toBeDefined();
    const ops = job.toolpaths.operations as Obj[];
    const chIdx = ops.findIndex((o) => o.operation === "chamfer");
    expect(chIdx).toBeGreaterThanOrEqual(0);
    expect(ops[chIdx]!.side).toBe("B");
    expect(ops[chIdx]!.moves.length).toBeGreaterThan(0);
    // Flipped frame: former bottom face at stock top 12,
    // tip 0.25 below the chamfer bottom (12-2-0.25).
    expect(ops[chIdx]!.z_top_mm).toBeCloseTo(12, 3);
    expect(ops[chIdx]!.z_bottom_mm).toBeCloseTo(9.75, 3);
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planCh.layer.split("__")[0]),
    );
    expect(profIdx).toBeGreaterThan(chIdx);
    expect(ops.some((o) => o.layer.startsWith("FLIP_REGISTRATION") && o.side === "A")).toBe(true);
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

  test("bottom partial straight + bottom pocket: span flies side B, gcode+sim clean", async () => {
    await e2eFlown("e2e-straight", "sheetStraight");
  }, 900_000);

  test("bottom partial arc + bottom pocket: arc flies side B, gcode+sim clean", async () => {
    await e2eFlown("e2e-arc", "sheetArc");
  }, 900_000);

  test("hostile no flip setup: both named not flown with remedy, no chamfer cut", async () => {
    for (const [name, sheet] of [
      ["e2e-straight-noflip", "sheetStraightNoFlip"],
      ["e2e-arc-noflip", "sheetArcNoFlip"],
    ] as const) {
      const { out, ctx } = await runJob(name, steps.get(sheet)!, {
        toolplan: { tool_change_seconds: 120 }, ...FLY90,
      });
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
    }
  }, 900_000);

  test("flag-off sheet: no chamfer layer/flag/op, side-B pocket still flies", async () => {
    const { out, ctx } = await runJob("e2e-off", steps.get("sheetStraight")!, {
      toolplan: { tool_change_seconds: 120 },
    });
    await cmdGuides(ctx, { job_dir: out });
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
    const { out, ctx } = await e2eFlown("e2e-hostile-base", "sheetStraight");
    const mutate = async (name: string, fn: (rec: Obj, layer: Obj) => void) => {
      const dir = join(root, name);
      cpSync(out, dir, { recursive: true });
      const job = readJob(dir);
      const layer = job.layers.find((l: Obj) => l.operation === "chamfer");
      fn(layer.est.chamfer_edge, layer);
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
    // Over-extended: span record reaches 15 mm past the
    // measured endpoint into the sharp remainder; the
    // moves never cut there, so design probes / void
    // must fail instead of passing on the record.
    await mutate("e2e-hostile-over", (rec) => {
      const p = rec.partial;
      const [e1, e2] = p.endpoints_mm;
      const dx = e2[0] - e1[0];
      const dy = e2[1] - e1[1];
      const L = Math.hypot(dx, dy);
      p.endpoints_mm = [
        [e1[0] - (dx / L) * 15, e1[1] - (dy / L) * 15],
        e2,
      ];
      p.span_length_mm = L + 15;
    });
    // Wrongly mirrored: span reflected across the part
    // centre to the sharp north edge.
    await mutate("e2e-hostile-mirror", (rec, layer) => {
      const p = rec.partial;
      const bb = layer.est.bbox_mm;
      p.endpoints_mm = p.endpoints_mm.map(
        (e: number[]) => [e[0], bb[1] + bb[3] - e[1]],
      );
      p.normal_mm = [p.normal_mm[0], -p.normal_mm[1]];
    });
  }, 900_000);
});
