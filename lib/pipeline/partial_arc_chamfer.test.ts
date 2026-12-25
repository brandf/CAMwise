// v428partialarcchamfer — partial-arc / partial-edge
// chamfer measure + opt-in fly or true named refusal.
//
// Verify-first on base v4 1359ffa5 (probe, TMPDIR=
// tmp-scratch, node_modules copied from roundoverfly
// sibling, never bun install; raw-kernel fixtures below):
// - partialStraight (100x60x12, south top chamfer width
//   2 / height 2 over x20..80 only, sharp remainder
//   x0..20 + x80..100): PROFILE_THRU bbox [0,0,100,60]
//   (wall outline already), post chamfer outer top edge;
//   chamfer.fly+90deg V-bit: chamfer_ambiguous "top
//   contour expanded by the chamfer width 2.00 mm misses
//   the wall footprint by 2.00 mm (partial-edge chamfer
//   ...)" — whole span sent to post-processing.
// - partialDisc (disc R25 wall / cone to R23 top,
//   clipped flat at x40): PROFILE bbox
//   [0,0.11,40,49.89] (silhouette chord sampling, not
//   the wall arc), PROFILE OUTLINE DIFFERS + VERTICAL
//   WALLS EXTEND 0.11 + post chamfer decision_needed;
//   chamfer.fly: chamfer_ambiguous "clipped/partial arc
//   (face bbox 40.00x50.00 mm, not a full ring) — a
//   partial ring is not flown".
// - short span x47..53: chamfer_ambiguous "does not form
//   a wall outline" (no span/entry naming).
// - ledge termination (45deg span x20..50 into a
//   63.4deg slope x50..80): chamfer_ambiguous
//   non-uniform face angles 63.4/45.0 (already named).
// - bottom partial x20..80: chamfer_ambiguous bottom
//   contour misses wall footprint (no side-B naming).
// - pocket-rim partial cone: chamfer_ambiguous clipped/
//   partial arc (named; not flown in this slice).
// - plain plate: silent control.
//
// Slice shape (M2): opt-in ONLY (same chamfer config,
// default off byte-identical). A partial span is
// measured from the solid: straight span = one slanted
// planar top face whose top edge is a segment of the
// top contour (endpoints, outward normal, width/height/
// angle cross-checked by face area = span x slant and
// centre offset; wall outline = top contour with only
// the span segment expanded by the width, sharp span
// unchanged); arc span = a clipped cone face with a
// coaxial partial cylinder wall band (centre, contour/
// wall radius, endpoint angles, sweep; wall outline =
// wall arc + terminating chord). Termination kind is
// named per endpoint (step / flat / corner); blend/
// ledge/non-uniform/short-span/bottom/pocket-rim
// partials are named ambiguous/not-flown, never guessed.
// It flies only with a config/crib V-bit matching the
// included angle + reach (shared selectVBit, tool data
// never invented), as a CHAMFER_PARTIAL layer whose
// contour is the full top contour and whose record
// carries the measured span; the generator flies the
// V-bit axis over exactly that span (never extended
// past the endpoints), with entry/exit feathered so
// the cone never gouges the sharp remainder or the
// terminating feature: tip depth at an axis point is
// capped by its distance to the top contour / tan(half)
// (exact at convex flat terminations, feathered at
// reflex step terminations, residual decomposed in
// sim as expected-extra). Neighbour/clamp inside the
// groove reach and a groove reaching the tab band
// refuse by name; a hostile/over-extended span record
// refuses by name. Sim design/groove surfaces derive
// from the measured span record + plan tool, never the
// moves; probes inside the span, at the endpoints
// (feather floor), and on the sharp remainder.
//
// E2E LEG: partial straight + partial arc -> plan ->
// toolpaths (chamfer before profile, axis inside the
// measured span) -> gcode verified -> sim ok gouge 0
// failed_probes 0 oopsie 0, sharp remainder uncut by
// the chamfer op, post consumed for the flown span;
// default off: no chamfer layer/flag/op, post stands.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/partial_arc_chamfer.test.ts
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
  root = mkdtempSync(join(SCRATCH, "partialarcchamfer-"));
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
  // Half-plane cutter through (y=0, z=pz): plane direction
  // angle a from +y in the y-z plane, cutter on v in
  // [v0, v1] (rotated box). a=45deg, pz=10 cuts the south
  // top chamfer width 2 / height 2 over x in [x0, x1].
  const wedge = (x0: number, x1: number, pz: number, a: number, v0 = 0, v1 = 16) =>
    raw.rotate(
      box(x0, -16, pz + v0, x1, 16, pz + v1),
      { point: { x: 0, y: 0, z: pz }, direction: { x: 1, y: 0, z: 0 } },
      a,
    );
  const plate = () => box(0, 0, 0, 100, 60, 12);
  const disc = () => fuse(cyl(25, 25, 0, 25, 10), cone(25, 25, 10, 25, 23, 2));
  const variants: Record<string, () => ShapeHandle> = {
    partialStraight: () => cut(plate(), wedge(20, 80, 10, Math.PI / 4)),
    partialShort: () => cut(plate(), wedge(47, 53, 10, Math.PI / 4)),
    ledgeTerm: () =>
      cut(cut(plate(), wedge(20, 50, 10, Math.PI / 4)),
        wedge(50, 80, 10, Math.atan(0.5))),
    bottomPartial: () => cut(plate(), wedge(20, 80, 2, -Math.PI / 4, -16, 0)),
    partialDisc: () => cut(disc(), box(40, -10, -1, 80, 60, 13)),
    fullDisc: disc,
    plain: plate,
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

describe("partial chamfer detection (v428partialarcchamfer)", () => {
  test("default off: partial straight + arc base stands (no layer, no flag, post stands)", async () => {
    const s = await classify("partialStraight");
    expect(layerNames(s.man)).toEqual(["PROFILE_THRU"]);
    expect((s.man.layers[0]!.est as Obj).bbox_mm).toEqual([0, 0, 100, 60]);
    expect(s.man.flags.some((f) => f.includes("chamfer_detected"))).toBe(false);
    expect(s.man.flags.some((f) => f.includes("chamfer_not_flown"))).toBe(false);
    expect(s.man.flags.some((f) => f.includes("chamfer_ambiguous"))).toBe(false);
    expect(postChamfer(s.man)).toBe(true);
    const d = await classify("partialDisc");
    expect(chamferLayers(d.man).length).toBe(0);
    expect(d.man.flags.some((f) => f.includes("chamfer_detected"))).toBe(false);
    expect(postChamfer(d.man)).toBe(true);
  }, 60_000);

  test("opt-in + V-bit: partial straight span measured + flown layer, profile wall, post consumed", async () => {
    const { man, dxfs } = await classify("partialStraight", FLY90);
    const ch = chamferLayers(man);
    expect(ch.length).toBe(1);
    expect(ch[0]!.layer).toContain("CHAMFER_PARTIAL");
    const rec = ch[0]!.est.chamfer_edge;
    expect(rec.width_mm).toBeCloseTo(2, 3);
    expect(rec.height_mm).toBeCloseTo(2, 3);
    expect(rec.partial.kind).toBe("straight");
    expect(rec.partial.span_length_mm).toBeCloseTo(60, 3);
    const eps = rec.partial.endpoints_mm as number[][];
    expect(eps.length).toBe(2);
    const sorted = [...eps].sort((a, b) => a[0]! - b[0]!);
    expect(sorted[0]![0]).toBeCloseTo(20, 3);
    expect(sorted[0]![1]).toBeCloseTo(2, 3);
    expect(sorted[1]![0]).toBeCloseTo(80, 3);
    expect(sorted[1]![1]).toBeCloseTo(2, 3);
    expect(rec.partial.termination).toEqual(["step", "step"]);
    expect(dxfs.has(ch[0]!.layer)).toBe(true);
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 100, 60]);
    const flag = flagWith(man, "chamfer_detected");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("partial");
    expect(flag!.toLowerCase()).toContain("sharp");
    expect(postChamfer(man)).toBe(false);
  }, 60_000);

  test("opt-in + V-bit: partial arc span measured + flown layer, profile wall arc, post consumed", async () => {
    const { man, dxfs } = await classify("partialDisc", FLY90);
    const ch = chamferLayers(man);
    expect(ch.length).toBe(1);
    expect(ch[0]!.layer).toContain("CHAMFER_PARTIAL");
    const rec = ch[0]!.est.chamfer_edge;
    expect(rec.ring).toBe("outer");
    expect(rec.centre_mm).toEqual([25, 25]);
    expect(rec.contour_radius_mm).toBeCloseTo(23, 3);
    expect(rec.wall_radius_mm).toBeCloseTo(25, 3);
    expect(rec.partial.kind).toBe("arc");
    // Flat clip at x40: endpoint angles +-acos(15/23),
    // sweep = 360 - 2*49.29 = 261.4 deg.
    expect(rec.partial.sweep_deg).toBeCloseTo(261.4, 0);
    expect(rec.partial.span_length_mm).toBeCloseTo(23 * (261.4 * Math.PI / 180), 0);
    const eps = rec.partial.endpoints_mm as number[][];
    for (const e of eps) expect(e[0]).toBeCloseTo(40, 2);
    expect(rec.partial.termination).toEqual(["flat", "flat"]);
    expect(dxfs.has(ch[0]!.layer)).toBe(true);
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    // Wall arc bbox (arc sampling dust at the extremes).
    expect(prof.est.bbox_mm[0]).toBeCloseTo(0, 2);
    expect(prof.est.bbox_mm[1]).toBeCloseTo(0, 2);
    expect(prof.est.bbox_mm[2]).toBeCloseTo(40, 2);
    expect(prof.est.bbox_mm[3]).toBeCloseTo(50, 2);
    const flag = flagWith(man, "chamfer_detected");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("partial");
    expect(postChamfer(man)).toBe(false);
    expect(flagWith(man, "PROFILE OUTLINE DIFFERS")).toBeUndefined();
  }, 60_000);

  test("opt-in, no tool / angle mismatch: partial NOT FLOWN named, post stands", async () => {
    const noTool = await classify("partialStraight", { chamfer: { fly: true } });
    expect(chamferLayers(noTool.man).length).toBe(0);
    const f1 = flagWith(noTool.man, "chamfer_not_flown");
    expect(f1).toBeDefined();
    expect(f1!.toLowerCase()).toContain("partial");
    expect(f1!.toLowerCase()).toMatch(/v-bit|vbit|tool/);
    expect(postChamfer(noTool.man)).toBe(true);
    const off = await classify("partialDisc", {
      chamfer: { fly: true, vbit_angle_deg: 60, vbit_dia_mm: 12.7 },
    });
    expect(chamferLayers(off.man).length).toBe(0);
    expect(flagWith(off.man, "chamfer_not_flown")).toContain("90");
    expect(flagWith(off.man, "chamfer_not_flown")).toContain("60");
    expect(postChamfer(off.man)).toBe(true);
  }, 60_000);

  test("short span / ledge termination: ambiguous named, no layer guessed", async () => {
    const short = await classify("partialShort", FLY90);
    expect(chamferLayers(short.man).length).toBe(0);
    const f1 = flagWith(short.man, "chamfer_ambiguous");
    expect(f1).toBeDefined();
    expect(f1!.toLowerCase()).toMatch(/short|span|entry/);
    const ledge = await classify("ledgeTerm", FLY90);
    expect(chamferLayers(ledge.man).length).toBe(0);
    const f2 = flagWith(ledge.man, "chamfer_ambiguous");
    expect(f2).toBeDefined();
    expect(f2!.toLowerCase()).toMatch(/non-uniform|ledge|angle/);
  }, 60_000);

  // v428bottompartialchamfer supersedes the not-flown
  // naming: a bottom partial span now emits a SIDE_B
  // layer flown only in a ready flip setup (full leg in
  // bottom_partial_chamfer.test.ts), never from the top.
  test("bottom partial: SIDE_B layer proposed, never flown from top, post consumed", async () => {
    const { man } = await classify("bottomPartial", FLY90);
    const ch = chamferLayers(man);
    expect(ch.length).toBe(1);
    expect(ch[0]!.layer).toContain("CHAMFER_PARTIAL_SIDE_B");
    expect(ch[0]!.est.chamfer_edge.edge).toBe("bottom");
    expect(ch[0]!.est.chamfer_edge.partial.kind).toBe("straight");
    const flag = flagWith(man, "chamfer_detected");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("partial");
    expect(flag!.toLowerCase()).toContain("bottom");
    expect(flag!.toLowerCase()).toContain("side-b");
    expect(postChamfer(man)).toBe(false);
  }, 60_000);

  test("full ring + plain controls unchanged under opt-in", async () => {
    const full = await classify("fullDisc", FLY90);
    const ch = chamferLayers(full.man);
    expect(ch.length).toBe(1);
    expect(ch[0]!.layer).toContain("CHAMFER_RING");
    expect(ch[0]!.est.chamfer_edge.partial).toBeUndefined();
    const plain = await classify("plain", FLY90);
    expect(chamferLayers(plain.man).length).toBe(0);
    expect(plain.man.flags).toEqual([]);
    expect(plain.man.post_process).toEqual([]);
  }, 60_000);
});

describe("partial chamfer generator hostile (v428partialarcchamfer)", () => {
  // Top contour of the partial-straight fixture.
  const contourLoop = (): Obj => ({
    layer: "CHAMFER_PARTIAL", closed: true,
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
    layer: "CHAMFER_PARTIAL_W2.00_H2.00",
    operation: "chamfer",
    start_depth: 0,
    cut_depth: 2.25,
    est: {
      vbit_angle_deg: 90,
      vbit_dia_mm: 12.7,
      chamfer_edge: {
        width_mm: 2, height_mm: 2, tip_margin_mm: 0.25,
        face_angle_from_vertical_deg: 45, included_angle_deg: 90,
        contour_source: "top face outer wire", tool_source: "config",
        edge: "top", partial,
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

  test("axis flies exactly the span, feathered at step endpoints, full depth mid-span", () => {
    const out = build(partialLayer(goodPartial()));
    const moves = out[0].moves as Obj[];
    const feed = moves.filter((m) => m.type === "feed" || m.kind === "feed" || typeof m.z === "number");
    const xs = moves.map((m) => m.x).filter((x) => typeof x === "number");
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(20 - 1e-9);
    expect(Math.max(...xs)).toBeLessThanOrEqual(80 + 1e-9);
    // Axis offset outward: y = 2 - 2.25 = -0.25 on the span.
    const spanMoves = moves.filter((m) => typeof m.x === "number" && m.x > 30 && m.x < 70);
    expect(spanMoves.length).toBeGreaterThan(0);
    for (const m of spanMoves) expect(m.y).toBeCloseTo(-0.25, 6);
    // Full depth mid-span, feathered (higher tip) at ends.
    const zAt = (x: number) => {
      const near = moves.filter((m) => typeof m.x === "number" && Math.abs(m.x - x) < 0.6 && typeof m.z === "number");
      return Math.min(...near.map((m) => m.z));
    };
    expect(zAt(50)).toBeCloseTo(9.75, 3);
    expect(zAt(20)).toBeGreaterThan(11);
    expect(zAt(80)).toBeGreaterThan(11);
    expect(feed.length).toBeGreaterThan(0);
  });

  test("neighbour / clamp / tab-band at the span refuse by name", () => {
    expect(errorNameOf(() => build(partialLayer(goodPartial()), {
      keepOuts: [{ name: "Neighbour", pts: [{ x: 50, y: -2 }] }],
    }))).toBe("chamfer_neighbour_collision");
    expect(errorNameOf(() => build(partialLayer(goodPartial()), {
      clamps: [{ id: "C1", x: 50, y: -6, w: 20, d: 12 }],
    }))).toBe("chamfer_clamp_collision");
    expect(errorNameOf(() => build(partialLayer(goodPartial()), {
      tabThicknessMm: 10, partThicknessMm: 12,
    }))).toBe("chamfer_tab_collision");
    expect(build(partialLayer(goodPartial()), {
      keepOuts: [{ name: "Neighbour", pts: [{ x: 50, y: -30 }] }],
      tabThicknessMm: 3, partThicknessMm: 12,
    }).length).toBe(1);
  });

  test("hostile / over-extended span record refuses by name", () => {
    // Endpoint off the contour (over-extended past the
    // measured span into the sharp remainder).
    expect(errorNameOf(() => build(partialLayer({
      ...goodPartial(), endpoints_mm: [[10, 2], [80, 2]], span_length_mm: 70,
    })))).toMatch(/chamfer_partial/);
    // Span length does not match the endpoints.
    expect(errorNameOf(() => build(partialLayer({
      ...goodPartial(), span_length_mm: 90,
    })))).toMatch(/chamfer_partial/);
    // Inward normal would fly the axis into the part.
    expect(errorNameOf(() => build(partialLayer({
      ...goodPartial(), normal_mm: [0, 1],
    })))).toMatch(/chamfer_partial/);
    // Too short for tool entry.
    expect(errorNameOf(() => build(partialLayer({
      ...goodPartial(), endpoints_mm: [[20, 2], [23, 2]], span_length_mm: 3,
    })))).toMatch(/chamfer_partial/);
  });
});

describe("partial chamfer fly e2e (plan -> toolpaths -> gcode -> sim)", () => {
  test(
    "partial straight + partial arc flown sim-clean; default off no chamfer",
    async () => {
      const run = async (name: string, stepName: string, cfg: Obj) => {
        const cfgPath = join(root, `${name}-config.json`);
        writeFileSync(cfgPath, JSON.stringify(cfg));
        const home = join(root, "home");
        mkdirSync(home, { recursive: true });
        const out = join(root, name);
        const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
        await cmdPlan(ctx, { step: steps.get(stepName)!, out, mode: "full" });
        await cmdToolpaths(ctx, { job_dir: out });
        const job = JSON.parse(readFileSync(join(out, "job.json"), "utf-8")) as Obj;
        return { out, job, ctx };
      };
      const base = { toolplan: { tool_change_seconds: 120 } };
      for (const [name, stepName] of [
        ["e2e-straight", "partialStraight"],
        ["e2e-arc", "partialDisc"],
      ] as const) {
        const on = await run(name, stepName, { ...base, ...FLY90 });
        const ch = on.job.layers.find((l: Obj) => l.operation === "chamfer");
        expect(ch).toBeDefined();
        expect(ch.layer).toContain("CHAMFER_PARTIAL");
        expect(on.job.flags.some((f: string) => f.includes("chamfer_detected"))).toBe(true);
        const chosen = on.job.tool_plan.plans.find(
          (p: Obj) => p.id === on.job.tool_plan.chosen,
        );
        const planCh = chosen.layers.find((l: Obj) => l.operation === "chamfer");
        expect(planCh).toBeDefined();
        expect(planCh.kind).toBe("v-bit");
        const ops = on.job.toolpaths.operations as Obj[];
        const chIdx = ops.findIndex((o) => o.operation === "chamfer");
        const profIdx = ops.findIndex((o) => o.operation === "profile");
        expect(chIdx).toBeGreaterThanOrEqual(0);
        expect(ops[chIdx]!.moves.length).toBeGreaterThan(0);
        expect(chIdx).toBeLessThan(profIdx);
        if (stepName === "partialStraight") {
          // Axis never leaves the measured span x20..80.
          const xs = ops[chIdx]!.moves.map((m: Obj) => m.x)
            .filter((x: unknown) => typeof x === "number");
          expect(Math.min(...xs)).toBeGreaterThanOrEqual(20 - 1e-9);
          expect(Math.max(...xs)).toBeLessThanOrEqual(80 + 1e-9);
        } else {
          // Axis never enters the clipped sector (x>40 flat
          // side beyond the endpoint angles): every move
          // stays within the endpoint angle sweep.
          for (const m of ops[chIdx]!.moves as Obj[]) {
            if (typeof m.x !== "number" || typeof m.y !== "number") continue;
            const ang = Math.atan2(m.y - 25, m.x - 25) * 180 / Math.PI;
            expect(Math.abs(ang)).toBeGreaterThanOrEqual(49.29 - 1);
          }
        }
        await cmdSim(on.ctx, { job_dir: on.out, verify: true });
        await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
        await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
        const sim = simVerifyEnvelope(on.out) as Obj;
        console.log(
          `${name} e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
            `failed_probes ${sim.counts?.failed_probes} ` +
            `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
            `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3} ` +
            `error ${sim.validation?.parts?.[0]?.error}`,
        );
        expect(sim.ok).toBe(true);
        expect(sim.global.gouge_columns).toBe(0);
        expect(sim.counts.failed_probes).toBe(0);
        expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);
      }
      const off = await run("e2e-off", "partialStraight", base);
      expect(off.job.layers.some((l: Obj) => l.operation === "chamfer")).toBe(false);
      expect(off.job.flags.some((f: string) => f.includes("chamfer_detected"))).toBe(false);
      expect(existsSync(join(off.out, "job.json"))).toBe(true);
    },
    300_000,
  );
});
