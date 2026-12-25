// v428circularchamfer — circular/top-ring edge chamfer
// detect + opt-in fly.
//
// Verify-first on base v4 0aa04093 (probe, TMPDIR=
// tmp-scratch, node_modules copied from boundaryraster
// sibling, never bun install; raw-kernel fixtures below):
// - disc (R25 wall to Z10, cone to R23 at Z12, width 2 /
//   height 2, included 90; census probe at R50, fixtures
//   shrunk for sim area): PROFILE_THRU bbox [0,0,50,50]
//   (silhouette = wall radius, profile already correct),
//   flags PROFILE OUTLINE DIFFERS + POST-PROCESS chamfer
//   45 deg at face (50,50) decision_needed — with
//   chamfer.fly=true + 90 deg V-bit IDENTICAL: the cone
//   ring is not measured, not flown, manual post work.
//   With countersink.fly too: countersink_ambiguous
//   "tapered hole ... cone top D100" (mis-owned).
// - boss (120x80x6 plate, R30 boss wall Z6..10, cone to
//   R28 at Z12): POCKET_D6 + PROFILE, post chamfer at
//   pocket top edge; chamfer.fly changes nothing.
// - pocket rim (70x50x12, pocket wall R15 Z6..10, cone
//   to R17 at Z12): POCKET_D6 bbox [20,10,50,40] (wall
//   radius) + PROFILE, post chamfer pocket top edge;
//   chamfer.fly changes nothing; countersink.fly names
//   it a tapered hole (mis-owned).
// - taper disc (cone R50->R47 full 12 mm): post tapered
//   wall, no chamfer_ambiguous under chamfer.fly.
// - fillet disc (R2 top roundover): chamfer_ambiguous
//   fillet named (control, already works).
// - partial disc (chamfered disc clipped at x80): post
//   chamfer decision_needed, no partial-arc naming under
//   chamfer.fly.
// - wide ring (cone width 8 / height 8): post tapered
//   wall; no reach naming under chamfer.fly.
// - bottom ring (cone R48 at Z0 -> R50 at Z2): post
//   chamfer decision_needed; chamfer.fly silent.
// - hole countersink (D6, cone top D12): chamfer.fly
//   silent (countersink-owned, correct not to fly, but
//   unnamed); both opt-ins fly COUNTERSINK only.
// - plain disc / plain pocket: no flags (controls).
//
// Slice shape (M2): opt-in ONLY (same config chamfer,
// default off byte-identical). A vertical cone face at
// the top face with a coaxial vertical cylinder wall
// below it is measured as a circular chamfer ring:
// outer/boss ring (cone narrows upward, wall radius =
// cone wide radius, contour = top circle) or pocket
// rim (cone widens upward, wall radius = cone narrow
// radius = pocket wall, contour = top opening circle);
// centre, contour/wall radius, width/height, included
// angle named. It flies as a CHAMFER_RING /
// CHAMFER_POCKET_RING layer (operation "chamfer", ring
// record on est.chamfer_edge) only with a config/crib
// V-bit matching the included angle within tolerance
// and reaching (height+tip margin)*tan(half) — the
// shared selectVBit rule, tool data never invented;
// else chamfer_not_flown + remedy, post stands. Profile
// / pocket outline stays at the wall radius whether
// flown or not (corrected when the silhouette is the
// top circle, e.g. top+bottom rings). A coaxial hole
// cone is countersink-owned: never double-flown, named
// under chamfer-only opt-in, and the countersink path
// no longer mis-names a claimed ring. Full-height taper
// (no wall band), fillet ring, partial/clipped arc,
// bottom ring: named ambiguous/not-flown, never guessed.
// Generator: V-bit axis offset outward (outer) / inward
// (pocket rim) from the contour, tip below the chamfer
// bottom, before the profile and after the pocket;
// neighbour/clamp inside the groove reach and a groove
// reaching the tab band refuse by name. Sim fill/probes
// + stock overlay carry the ring surface both ways.
//
// E2E LEG: chamfered disc and pocket-rim plate ->
// plan -> toolpaths (chamfer before profile; pocket
// before pocket-rim chamfer) -> gcode verified -> sim
// clean (gouge 0, failed probes 0, oopsie 0); default
// off: no chamfer layer/flag/op, post stands.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/circular_chamfer.test.ts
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
  root = mkdtempSync(join(SCRATCH, "circularchamfer-"));
  kernel = await createKernel();
  const raw: Obj = kernel.raw;
  const cyl = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const cone = (cx: number, cy: number, z: number, r1: number, r2: number, h: number) =>
    raw.translate(raw.makeCone(r1, r2, h), cx, cy, z);
  const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) =>
    raw.makeBoxFromCorners({ x: x0, y: y0, z: z0 }, { x: x1, y: y1, z: z1 });
  const solid = (s: ShapeHandle) => raw.getSubShapes(s, "solid")[0] as ShapeHandle;
  const fuse = (a: ShapeHandle, b: ShapeHandle) => solid(raw.fuse(a, b));
  const cut = (a: ShapeHandle, b: ShapeHandle) => solid(raw.cut(a, b));
  const disc = () => fuse(cyl(25, 25, 0, 25, 10), cone(25, 25, 10, 25, 23, 2));
  const variants: Record<string, () => ShapeHandle> = {
    disc,
    boss: () => fuse(box(0, 0, 0, 120, 80, 6),
      fuse(cyl(60, 40, 6, 30, 4), cone(60, 40, 10, 30, 28, 2))),
    pocketrim: () => cut(cut(box(0, 0, 0, 70, 50, 12), cyl(35, 25, 6, 15, 4)),
      cone(35, 25, 10, 15, 18, 3)),
    taperdisc: () => cone(25, 25, 0, 25, 22, 12),
    filletdisc: () => {
      const c = cyl(25, 25, 0, 25, 12);
      const edges = raw.getSubShapes(c, "edge").filter((e: ShapeHandle) => {
        const bb = raw.getBoundingBox(e);
        return Math.abs(bb.zmax - 12) < 0.01 && Math.abs(bb.zmin - 12) < 0.01;
      });
      return solid(raw.fillet(c, edges, 2));
    },
    partial: () => cut(disc(), box(40, -10, -1, 80, 60, 13)),
    wide: () => fuse(cyl(25, 25, 0, 25, 4), cone(25, 25, 4, 25, 17, 8)),
    bottomdisc: () => fuse(cone(25, 25, 0, 23, 25, 2), cyl(25, 25, 2, 25, 10)),
    bothdisc: () => fuse(cone(25, 25, 0, 23, 25, 2),
      fuse(cyl(25, 25, 2, 25, 8), cone(25, 25, 10, 25, 23, 2))),
    csink: () => cut(cut(box(0, 0, 0, 100, 60, 12), cyl(50, 30, -1, 3, 14)),
      cone(50, 30, 9, 3, 7, 4)),
    plaindisc: () => cyl(25, 25, 0, 25, 12),
    pocketplain: () => cut(box(0, 0, 0, 70, 50, 12), cyl(35, 25, 6, 15, 7)),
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
const BOTH90 = {
  ...FLY90,
  countersink: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 12.7 },
};

describe("circular chamfer ring detection (v428circularchamfer)", () => {
  test("default off: disc base classification stands (no layer, no flag, post stands)", async () => {
    const { man } = await classify("disc");
    expect(layerNames(man)).toEqual(["PROFILE_THRU"]);
    expect((man.layers[0]!.est as Obj).bbox_mm).toEqual([0, 0, 50, 50]);
    expect(man.flags.some((f) => f.includes("chamfer_detected"))).toBe(false);
    expect(man.flags.some((f) => f.includes("chamfer_not_flown"))).toBe(false);
    expect(man.flags.some((f) => f.includes("chamfer_ambiguous"))).toBe(false);
    expect(postChamfer(man)).toBe(true);
  }, 60_000);

  test("opt-in + config V-bit: disc ring measured + flown layer, profile wall, post consumed", async () => {
    const { man, dxfs } = await classify("disc", FLY90);
    const ch = chamferLayers(man);
    expect(ch.length).toBe(1);
    expect(ch[0]!.layer).toContain("CHAMFER_RING");
    expect(ch[0]!.est.chamfer_edge.ring).toBe("outer");
    expect(ch[0]!.est.chamfer_edge.centre_mm).toEqual([25, 25]);
    expect(ch[0]!.est.chamfer_edge.contour_radius_mm).toBeCloseTo(23, 3);
    expect(ch[0]!.est.chamfer_edge.wall_radius_mm).toBeCloseTo(25, 3);
    expect(ch[0]!.est.chamfer_edge.width_mm).toBeCloseTo(2, 3);
    expect(ch[0]!.est.chamfer_edge.height_mm).toBeCloseTo(2, 3);
    expect(ch[0]!.est.chamfer_edge.included_angle_deg).toBeCloseTo(90, 1);
    expect(ch[0]!.est.bbox_mm).toEqual([2, 2, 48, 48]);
    expect(dxfs.has(ch[0]!.layer)).toBe(true);
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 50, 50]);
    const flag = flagWith(man, "chamfer_detected");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("circular");
    expect(flag).toContain("23.00");
    expect(postChamfer(man)).toBe(false);
    expect(flagWith(man, "PROFILE OUTLINE DIFFERS")).toBeUndefined();
  }, 60_000);

  test("boss top ring flies; pocket + profile stand", async () => {
    const { man } = await classify("boss", FLY90);
    const ch = chamferLayers(man);
    expect(ch.length).toBe(1);
    expect(ch[0]!.est.chamfer_edge.ring).toBe("outer");
    expect(ch[0]!.est.chamfer_edge.centre_mm).toEqual([60, 40]);
    expect(ch[0]!.est.chamfer_edge.contour_radius_mm).toBeCloseTo(28, 3);
    expect(ch[0]!.est.chamfer_edge.wall_radius_mm).toBeCloseTo(30, 3);
    expect(layerNames(man)).toContain("PROFILE_THRU");
    expect(man.layers.some((l) => l.operation === "pocket")).toBe(true);
    expect(postChamfer(man)).toBe(false);
  }, 60_000);

  test("circular pocket rim flies inward ring; pocket outline at wall radius", async () => {
    const { man } = await classify("pocketrim", FLY90);
    const ch = chamferLayers(man);
    expect(ch.length).toBe(1);
    expect(ch[0]!.layer).toContain("CHAMFER_POCKET_RING");
    expect(ch[0]!.est.chamfer_edge.ring).toBe("pocket");
    expect(ch[0]!.est.chamfer_edge.centre_mm).toEqual([35, 25]);
    expect(ch[0]!.est.chamfer_edge.contour_radius_mm).toBeCloseTo(17, 3);
    expect(ch[0]!.est.chamfer_edge.wall_radius_mm).toBeCloseTo(15, 3);
    expect(ch[0]!.est.chamfer_edge.width_mm).toBeCloseTo(2, 3);
    const pocket = man.layers.find((l) => l.operation === "pocket") as Obj;
    expect(pocket.est.bbox_mm).toEqual([20, 10, 50, 40]);
    expect(flagWith(man, "chamfer_detected")!.toLowerCase()).toContain("pocket");
    expect(postChamfer(man)).toBe(false);
  }, 60_000);

  test("opt-in, no tool: NOT FLOWN named, post stands, profile wall", async () => {
    const { man } = await classify("disc", { chamfer: { fly: true } });
    expect(chamferLayers(man).length).toBe(0);
    const flag = flagWith(man, "chamfer_not_flown");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/v-bit|vbit|tool/);
    expect(flag!.toLowerCase()).toContain("circular");
    expect(postChamfer(man)).toBe(true);
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 50, 50]);
  }, 60_000);

  test("angle mismatch + wider than reach: NOT FLOWN named", async () => {
    const off = await classify("disc", {
      chamfer: { fly: true, vbit_angle_deg: 60, vbit_dia_mm: 12.7 },
    });
    expect(chamferLayers(off.man).length).toBe(0);
    expect(flagWith(off.man, "chamfer_not_flown")).toContain("90");
    expect(flagWith(off.man, "chamfer_not_flown")).toContain("60");
    const wide = await classify("wide", FLY90);
    expect(chamferLayers(wide.man).length).toBe(0);
    const flag = flagWith(wide.man, "chamfer_not_flown");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/reach|radius|diameter|dia/);
  }, 60_000);

  test("taper wall / fillet ring ambiguous; partial arc flies (v428partialarcchamfer)", async () => {
    const taper = await classify("taperdisc", FLY90);
    expect(chamferLayers(taper.man).length).toBe(0);
    expect(flagWith(taper.man, "chamfer_ambiguous")!.toLowerCase()).toContain("taper");
    const fillet = await classify("filletdisc", FLY90);
    expect(chamferLayers(fillet.man).length).toBe(0);
    expect(flagWith(fillet.man, "chamfer_ambiguous")!.toLowerCase()).toContain("fillet");
    // v428partialarcchamfer supersedes the ambiguous
    // naming: a clipped arc whose span measures cleanly
    // flies over exactly that span (full leg in
    // partial_arc_chamfer.test.ts).
    const partial = await classify("partial", FLY90);
    const pch = chamferLayers(partial.man);
    expect(pch.length).toBe(1);
    expect(pch[0]!.layer).toContain("CHAMFER_PARTIAL_RING");
    expect(pch[0]!.est.chamfer_edge.partial.kind).toBe("arc");
    const flag = flagWith(partial.man, "chamfer_detected");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/partial/);
  }, 60_000);

  // v428bottomedgesideb: a bottom ring now emits a
  // SIDE_B layer flown only in a ready flip setup
  // (full leg in bottom_edge_side_b.test.ts).
  test("bottom ring: SIDE_B layer proposed, never flown from top", async () => {
    const { man } = await classify("bottomdisc", FLY90);
    const ch = chamferLayers(man);
    expect(ch.length).toBe(1);
    expect(ch[0]!.layer).toContain("SIDE_B");
    expect(ch[0]!.est.chamfer_edge.edge).toBe("bottom");
    expect(ch[0]!.est.chamfer_edge.ring).toBe("outer");
    const flag = flagWith(man, "chamfer_detected");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("bottom");
    expect(flag!.toLowerCase()).toContain("side-b");
    expect(postChamfer(man)).toBe(false);
  }, 60_000);

  test("top+bottom rings: both layers, profile corrected to wall radius", async () => {
    const { man } = await classify("bothdisc", FLY90);
    const ch = chamferLayers(man);
    expect(ch.length).toBe(2);
    expect(ch.some((c) => c.est.chamfer_edge.edge === "top")).toBe(true);
    expect(ch.some((c) => c.est.chamfer_edge.edge === "bottom")).toBe(true);
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 50, 50]);
    expect(postChamfer(man)).toBe(false);
  }, 60_000);

  test("hole countersink is countersink-owned: never double-flown, named", async () => {
    const chamferOnly = await classify("csink", FLY90);
    expect(chamferLayers(chamferOnly.man).length).toBe(0);
    const flag = flagWith(chamferOnly.man, "chamfer_not_flown");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("countersink");
    const both = await classify("csink", BOTH90);
    expect(chamferLayers(both.man).length).toBe(0);
    expect(both.man.layers.filter((l) => l.operation === "countersink").length).toBe(1);
    // A claimed ring is not mis-named by the countersink path.
    const discBoth = await classify("disc", BOTH90);
    expect(chamferLayers(discBoth.man).length).toBe(1);
    expect(flagWith(discBoth.man, "countersink_ambiguous")).toBeUndefined();
    const rimBoth = await classify("pocketrim", BOTH90);
    expect(chamferLayers(rimBoth.man).length).toBe(1);
    expect(flagWith(rimBoth.man, "countersink_ambiguous")).toBeUndefined();
  }, 60_000);

  test("plain disc / plain pocket opt-in: unchanged, no chamfer flag", async () => {
    for (const name of ["plaindisc", "pocketplain"]) {
      const { man } = await classify(name, FLY90);
      expect(chamferLayers(man).length).toBe(0);
      expect(man.flags).toEqual([]);
      expect(man.post_process).toEqual([]);
    }
  }, 60_000);
});

describe("circular chamfer generator hostile (v428circularchamfer)", () => {
  const ringLayer = (ring: string, r: number): Obj => ({
    layer: ring === "pocket" ? "CHAMFER_POCKET_RING_R22.00_W2.00_H2.00"
      : "CHAMFER_RING_R48.00_W2.00_H2.00",
    operation: "chamfer",
    start_depth: 0,
    cut_depth: 2.25,
    est: {
      vbit_angle_deg: 90,
      vbit_dia_mm: 12.7,
      chamfer_edge: {
        width_mm: 2, height_mm: 2, tip_margin_mm: 0.25,
        face_angle_from_vertical_deg: 45, included_angle_deg: 90,
        contour_source: "cone face", tool_source: "config", edge: "top",
        ring, centre_mm: [50, 50], contour_radius_mm: r,
        wall_radius_mm: ring === "pocket" ? r - 2 : r + 2,
      },
    },
  });
  const circleLoop = (r: number): Obj => ({
    layer: "CHAMFER", closed: true,
    segs: [{ kind: "arc", c: { x: 50, y: 50 }, r, a0: 0, a1: 2 * Math.PI, ccw: true }],
  });
  const tool: Obj = {
    id: "VB90-12.70", kind: "v-bit", dia_mm: 12.7, angle_deg: 90,
    feed_mm_s: 10, plunge_mm_s: 5, spindle_rpm: 12000,
  };
  const part: Obj = { name: "P", top_z: 12 };
  const build = (layer: Obj, r: number, ctx?: Obj) =>
    (buildChamfer as unknown as (...args: unknown[]) => Obj[])(layer, {}, tool, part, 20, [circleLoop(r)], ctx);

  test("pocket rim axis offsets inward, outer ring outward", () => {
    const outer = build(ringLayer("outer", 48), 48);
    const ox = Math.max(...outer[0].moves.map((m: Obj) => m.x ?? -1e9));
    expect(ox).toBeCloseTo(50 + 50.25, 1);
    const pocket = build(ringLayer("pocket", 22), 22);
    const px = Math.max(...pocket[0].moves.map((m: Obj) => m.x ?? -1e9));
    expect(px).toBeCloseTo(50 + 19.75, 1);
    expect(pocket[0].z_bottom_mm).toBeCloseTo(9.75, 3);
  });

  const errorNameOf = (fn: () => unknown): string => {
    try { fn(); } catch (e) { return ((e as Obj).code ?? (e as Obj).errorName) as string; }
    throw new Error("expected a named refusal, build succeeded");
  };

  test("neighbour / clamp inside groove reach refuse by name", () => {
    expect(errorNameOf(() => build(ringLayer("outer", 48), 48, {
      keepOuts: [{ name: "Neighbour", pts: [{ x: 101, y: 50 }] }],
    }))).toBe("chamfer_neighbour_collision");
    expect(errorNameOf(() => build(ringLayer("outer", 48), 48, {
      clamps: [{ id: "C1", x: 104, y: 50, w: 20, d: 12 }],
    }))).toBe("chamfer_clamp_collision");
    // Clear neighbour/clamp fly.
    expect(build(ringLayer("outer", 48), 48, {
      keepOuts: [{ name: "Neighbour", pts: [{ x: 120, y: 50 }] }],
      clamps: [{ id: "C1", x: 130, y: 50, w: 20, d: 12 }],
    }).length).toBe(1);
  });

  test("groove reaching the tab band refuses by name", () => {
    expect(errorNameOf(() => build(ringLayer("outer", 48), 48, {
      tabThicknessMm: 10, partThicknessMm: 12,
    }))).toBe("chamfer_tab_collision");
    expect(build(ringLayer("outer", 48), 48, {
      tabThicknessMm: 3, partThicknessMm: 12,
    }).length).toBe(1);
  });
});

describe("circular chamfer fly e2e (plan -> toolpaths -> gcode -> sim)", () => {
  test(
    "disc + pocket rim flown sim-clean; default off no chamfer",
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
      for (const [name, stepName] of [["e2e-disc", "disc"], ["e2e-rim", "pocketrim"]] as const) {
        const on = await run(name, stepName, { ...base, ...FLY90 });
        const ch = on.job.layers.find((l: Obj) => l.operation === "chamfer");
        expect(ch).toBeDefined();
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
        if (stepName === "pocketrim") {
          const pocketIdx = ops.findIndex((o) => o.operation === "pocket");
          expect(pocketIdx).toBeGreaterThanOrEqual(0);
          expect(pocketIdx).toBeLessThan(chIdx);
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
      const off = await run("e2e-off", "disc", base);
      expect(off.job.layers.some((l: Obj) => l.operation === "chamfer")).toBe(false);
      expect(off.job.flags.some((f: string) => f.includes("chamfer_detected"))).toBe(false);
      expect(existsSync(join(off.out, "job.json"))).toBe(true);
    },
    300_000,
  );
});
