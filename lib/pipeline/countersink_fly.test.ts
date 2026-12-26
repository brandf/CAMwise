// v428countersinkfly — modeled hole countersink detection +
// opt-in fly.
//
// Verify-first on base v4 d1ab6a88 (probe, TMPDIR=tmp-scratch,
// node_modules copied from boundaryraster sibling, never bun
// install; raw-kernel fixtures below, plate 100x60x12):
// - csink90 (D6 thru hole, cone top D12, depth 3, included
//   90): layers DRILL_D6.00_THRU + PROFILE_THRU, flags
//   "COUNTERSUNK THRU HOLE: dia 6.00 at (50,30) under a 45
//   deg countersink — treated as thru" + POST-PROCESS
//   [drill_press] countersink semi-angle 45 — the modeled
//   cone is manual drill-press work, unflown. Same with
//   chamfer.fly on (edge-chamfer opt-in does not fly it).
// - csink82 (D5, top D10, included 82): same shape, 41 deg
//   semi-angle post entry.
// - counterbore (D6 under D12 flat floor depth 3) and
//   spotface (depth 0.5): both already flown as drill
//   layers + COUNTERBORE flag, no post — flat, not a cone.
// - taper hole (cone D6 bottom -> D12 top, full height, no
//   cylinder): THROUGH_CUT + tapered-wall post entry.
// - bottom countersink (cone at bottom face): DRILL_D6
//   blind from top + countersink drill-press post entry.
// - wide countersink (top D24, depth 9): countersunk flag
//   + post; past a 12.7 mm V-bit's reach.
// - edge-overlap countersink (centre x8, top D18 crossing
//   the plate edge): still flagged countersunk + post —
//   the clipped cone must not fly as a full cone.
// - plain D6 hole: drill + profile, no flags (control).
// - countersink config key: unknown-key refusal today.
//
// Slice shape (M2): opt-in ONLY (config countersink.fly=
// true, sibling of chamfer, default off byte-identical).
// The classifier measures each vertical cone face against
// its coaxial hole (hole dia, cone top dia/depth, included
// angle = 2*semi-angle), names countersink_detected, and
// emits a COUNTERSINK layer (operation "countersink", top
// circles + centres) ONLY when a V-bit named in config
// (countersink.vbit_angle_deg/vbit_dia_mm) or recorded in
// the tool crib matches the included angle within
// tolerance (default 2 deg) and reaches the cone top
// radius — the same tool-selection rule as chamfer
// (shared helper, never invented tool data). The generator
// plunges the V-bit on the hole axis to the cone apex
// (after the drill, before the profile); sim-verify F +
// stock overlay carry the cone surface. No matching tool /
// angle mismatch / wider than reach / bottom countersink:
// countersink_not_flown named with the remedy, post entry
// stands. Counterbore/spotface (flat), taper/reamer (no
// coaxial cylinder), clipped/edge-overlap cone, cone not
// meeting the hole dia: countersink_ambiguous named, no
// layer guessed.
//
// E2E LEG: countersunk plate -> plan (COUNTERSINK layer,
// V-bit from config) -> toolpaths (drill, then countersink,
// then profile) -> gcode verified -> sim clean (gouge 0,
// failed probes 0, oopsie 0); default-off leg has no
// countersink layer/flag and keeps the drill-press post.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/countersink_fly.test.ts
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
import {
  resolveConfig, validatePreferences,
} from "../model/config-validate.ts";
import { validateToolCrib } from "../model/tool_crib.ts";
import {
  cmdGcode, cmdSim, cmdPlan, cmdToolpaths, type CmdCtx,
} from "../app/commands.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";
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
  root = mkdtempSync(join(SCRATCH, "countersinkfly-"));
  kernel = await createKernel();
  const raw = kernel.raw;
  const plate = () =>
    raw.makeBoxFromCorners({ x: 0, y: 0, z: 0 }, { x: 100, y: 60, z: 12 });
  const cyl = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const cone = (
    cx: number, cy: number, z: number, r1: number, r2: number, h: number,
  ) => raw.translate(raw.makeCone(r1, r2, h), cx, cy, z);
  const cutAll = (cutters: ShapeHandle[]) => {
    let p = plate();
    for (const c of cutters) p = raw.getSubShapes(raw.cut(p, c), "solid")[0]!;
    return p;
  };
  const tan41 = Math.tan((41 * Math.PI) / 180);
  const d82 = 2.5 / tan41;
  const variants: Record<string, () => ShapeHandle> = {
    // D6 hole, cone top D12 depth 3, included 90.
    csink90: () => cutAll([cyl(50, 30, -1, 3, 14), cone(50, 30, 9, 3, 7, 4)]),
    // D5 hole, cone top D10, included 82.
    csink82: () =>
      cutAll([
        cyl(50, 30, -1, 2.5, 14),
        cone(50, 30, 12 - d82, 2.5, 2.5 + tan41 * (d82 + 1), d82 + 1),
      ]),
    counterbore: () => cutAll([cyl(50, 30, -1, 3, 14), cyl(50, 30, 9, 6, 4)]),
    spotface: () => cutAll([cyl(50, 30, -1, 3, 14), cyl(50, 30, 11.5, 6, 2)]),
    // Full-height taper hole D6 bottom -> D12 top, no cylinder.
    taper: () => cutAll([cone(50, 30, -1, 2.75, 6.25, 14)]),
    // Cone widening to the bottom face.
    bottom: () => cutAll([cyl(50, 30, -1, 3, 14), cone(50, 30, -1, 7, 3, 4)]),
    // Top D24 depth 9 — past a 12.7 mm bit's reach.
    wide: () => cutAll([cyl(50, 30, -1, 3, 14), cone(50, 30, 3, 3, 13, 10)]),
    // Top D18 centred x8 — cone clipped by the plate edge.
    edge: () => cutAll([cyl(8, 30, -1, 3, 14), cone(8, 30, 6, 3, 10, 7)]),
    plainhole: () => cutAll([cyl(50, 30, -1, 3, 14)]),
    // One 90 deg + one 82 deg countersink.
    two: () =>
      cutAll([
        cyl(30, 30, -1, 3, 14), cone(30, 30, 9, 3, 7, 4),
        cyl(70, 30, -1, 2.5, 14),
        cone(70, 30, 12 - d82, 2.5, 2.5 + tan41 * (d82 + 1), d82 + 1),
      ]),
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

const layerNames = (man: PartManifest) => man.layers.map((l) => l.layer);
const csLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "countersink") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const postCsink = (man: PartManifest) =>
  man.post_process.some((p) => p.feature === "countersink");

const FLY90 = { countersink: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 12.7 } };

describe("countersink detection (v428countersinkfly)", () => {
  test("config: countersink.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(
      { countersink: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 12.7 } },
      "test",
    ) as Obj;
    expect(ok.countersink.fly).toBe(true);
    expect(() =>
      validatePreferences({ countersink: { fly: "yes" } }, "test"),
    ).toThrow(/countersink/);
    expect(() =>
      validatePreferences(
        { countersink: { fly: true, vbit_angle_deg: 190 } },
        "test",
      ),
    ).toThrow(/countersink/);
    expect(() =>
      validatePreferences(
        { countersink: { fly: true, vbit_angle_deg: 90 } },
        "test",
      ),
    ).toThrow(/countersink/);
  });

  test("default off: base classification byte-identical (post stands)", async () => {
    const { man } = await classify("csink90");
    expect(layerNames(man)).toEqual(["DRILL_D6.00_THRU", "PROFILE_THRU"]);
    expect(flagWith(man, "COUNTERSUNK THRU HOLE")).toBeDefined();
    expect(postCsink(man)).toBe(true);
    expect(man.flags.some((f) => f.includes("countersink_detected"))).toBe(false);
    expect(man.flags.some((f) => f.includes("countersink_not_flown"))).toBe(false);
    expect(man.flags.some((f) => f.includes("countersink_ambiguous"))).toBe(false);
  }, 60_000);

  test("opt-in + config V-bit: COUNTERSINK layer measured, post consumed", async () => {
    const { man, dxfs } = await classify("csink90", FLY90);
    const cs = csLayers(man);
    expect(cs.length).toBe(1);
    expect(cs[0]!.layer).toContain("COUNTERSINK");
    expect(cs[0]!.centres).toEqual([[50, 30]]);
    expect(cs[0]!.est.vbit_angle_deg).toBe(90);
    expect(cs[0]!.est.vbit_dia_mm).toBeCloseTo(12.7, 3);
    expect(cs[0]!.est.countersink.hole_dia_mm).toBeCloseTo(6, 3);
    expect(cs[0]!.est.countersink.top_dia_mm).toBeCloseTo(12, 2);
    expect(cs[0]!.est.countersink.depth_mm).toBeCloseTo(3, 3);
    expect(cs[0]!.est.countersink.included_angle_deg).toBeCloseTo(90, 1);
    expect(dxfs.has(cs[0]!.layer)).toBe(true);
    const flag = flagWith(man, "countersink_detected");
    expect(flag).toBeDefined();
    expect(flag).toContain("12.00");
    expect(postCsink(man)).toBe(false);
    // The thru drill stands (countersink flies after it).
    expect(layerNames(man)).toContain("DRILL_D6.00_THRU");
  }, 60_000);

  test("82 deg included: matching 82 deg bit flies, 90 deg bit does not", async () => {
    const on = await classify("csink82", {
      countersink: { fly: true, vbit_angle_deg: 82, vbit_dia_mm: 12.7 },
    });
    expect(csLayers(on.man).length).toBe(1);
    expect(csLayers(on.man)[0]!.est.countersink.top_dia_mm).toBeCloseTo(10, 2);
    expect(csLayers(on.man)[0]!.est.countersink.included_angle_deg).toBeCloseTo(82, 1);
    const off = await classify("csink82", FLY90);
    expect(csLayers(off.man).length).toBe(0);
    const flag = flagWith(off.man, "countersink_not_flown");
    expect(flag).toBeDefined();
    expect(flag).toContain("82");
    expect(flag).toContain("90");
    expect(postCsink(off.man)).toBe(true);
  }, 60_000);

  test("opt-in, no tool named and none in crib: NOT FLOWN named, post stands", async () => {
    const { man } = await classify("csink90", { countersink: { fly: true } });
    expect(csLayers(man).length).toBe(0);
    const flag = flagWith(man, "countersink_not_flown");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/v-bit|vbit|tool/);
    expect(postCsink(man)).toBe(true);
  }, 60_000);

  test("crib V-bit flies without config tool data", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "VB90-12.70", kind: "v-bit", dia_mm: 12.7,
          native_label: "12.70 mm", angle_deg: 90,
        },
      ],
    });
    const { man } = await classify(
      "csink90",
      { countersink: { fly: true } },
      crib as Obj,
    );
    expect(csLayers(man).length).toBe(1);
    expect(flagWith(man, "countersink_detected")).toContain("crib");
    expect(postCsink(man)).toBe(false);
  }, 60_000);

  test("cone wider than bit reach: NOT FLOWN named", async () => {
    const { man } = await classify("wide", FLY90);
    expect(csLayers(man).length).toBe(0);
    const flag = flagWith(man, "countersink_not_flown");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/reach|radius|diameter|dia/);
    expect(postCsink(man)).toBe(true);
  }, 60_000);

  test("bottom countersink: SIDE_B layer proposed, never flown from top (v428bottomcountersink)", async () => {
    const { man } = await classify("bottom", FLY90);
    const cs = csLayers(man);
    expect(cs.length).toBe(1);
    expect(cs[0]!.layer).toContain("COUNTERSINK_SIDE_B");
    expect(cs[0]!.est.countersink.edge).toBe("bottom");
    const flag = flagWith(man, "countersink_detected");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("bottom");
    expect(flag!.toLowerCase()).toContain("side-b");
    expect(postCsink(man)).toBe(false);
  }, 60_000);

  test("counterbore/spotface: ambiguous named flat, drills stand, no layer", async () => {
    for (const name of ["counterbore", "spotface"]) {
      const { man } = await classify(name, FLY90);
      expect(csLayers(man).length).toBe(0);
      const flag = flagWith(man, "countersink_ambiguous");
      expect(flag).toBeDefined();
      expect(flag!.toLowerCase()).toMatch(/counterbore|spotface|flat/);
      expect(flagWith(man, "COUNTERBORE THRU HOLE")).toBeDefined();
    }
  }, 60_000);

  test("taper hole: ambiguous named as taper, no layer guessed", async () => {
    const { man } = await classify("taper", FLY90);
    expect(csLayers(man).length).toBe(0);
    const flag = flagWith(man, "countersink_ambiguous");
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toContain("taper");
  }, 60_000);

  test("edge-overlap cone: ambiguous named, no layer guessed", async () => {
    const { man } = await classify("edge", FLY90);
    expect(csLayers(man).length).toBe(0);
    expect(flagWith(man, "countersink_ambiguous")).toBeDefined();
    expect(postCsink(man)).toBe(true);
  }, 60_000);

  test("plain hole opt-in: unchanged, no countersink flag", async () => {
    const { man } = await classify("plainhole", FLY90);
    expect(layerNames(man)).toEqual(["DRILL_D6.00_THRU", "PROFILE_THRU"]);
    expect(man.flags).toEqual([]);
    expect(man.post_process).toEqual([]);
  }, 60_000);

  test("two countersinks, one bit: matching flies, other NOT FLOWN named", async () => {
    const { man } = await classify("two", FLY90);
    const cs = csLayers(man);
    expect(cs.length).toBe(1);
    expect(cs[0]!.centres).toEqual([[30, 30]]);
    expect(flagWith(man, "countersink_detected")).toBeDefined();
    expect(flagWith(man, "countersink_not_flown")).toBeDefined();
    // Only the unflown 82 deg cone keeps its post entry.
    expect(man.post_process.filter((p) => p.feature === "countersink").length).toBe(1);
  }, 60_000);
});

describe("countersink fly e2e (plate -> plan -> toolpaths -> gcode -> sim)", () => {
  test(
    "flown: drill then countersink then profile, sim clean; default off: post stands",
    async () => {
      const step = steps.get("csink90")!;
      const run = async (name: string, cfg: Obj) => {
        const cfgPath = join(root, `${name}-config.json`);
        writeFileSync(cfgPath, JSON.stringify(cfg));
        const home = join(root, "home");
        mkdirSync(home, { recursive: true });
        const out = join(root, name);
        const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
        await cmdPlan(ctx, { step, out, mode: "full" });
        await cmdToolpaths(ctx, { job_dir: out });
        const job = JSON.parse(
          readFileSync(join(out, "job.json"), "utf-8"),
        ) as Obj;
        return { out, job, ctx };
      };
      const base = { toolplan: { tool_change_seconds: 120 } };
      const on = await run("e2e-on", { ...base, ...FLY90 });
      const off = await run("e2e-off", base);

      const cs = on.job.layers.find((l: Obj) => l.operation === "countersink");
      expect(cs).toBeDefined();
      expect(
        on.job.flags.some((f: string) => f.includes("countersink_detected")),
      ).toBe(true);
      const chosen = on.job.tool_plan.plans.find(
        (p: Obj) => p.id === on.job.tool_plan.chosen,
      );
      const planCs = chosen.layers.find((l: Obj) => l.operation === "countersink");
      expect(planCs).toBeDefined();
      expect(planCs.kind).toBe("v-bit");
      const ops = on.job.toolpaths.operations as Obj[];
      const drillIdx = ops.findIndex((o) => o.operation === "drill");
      const csIdx = ops.findIndex((o) => o.operation === "countersink");
      const profIdx = ops.findIndex((o) => o.operation === "profile");
      expect(csIdx).toBeGreaterThan(drillIdx);
      expect(csIdx).toBeLessThan(profIdx);
      expect(ops[csIdx]!.moves.length).toBeGreaterThan(0);

      await cmdSim(on.ctx, { job_dir: on.out, verify: true });
      await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
      await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
      const sim = simVerifyEnvelope(on.out) as Obj;
      console.log(
        `countersink e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
          `failed_probes ${sim.counts?.failed_probes} ` +
          `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
          `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3} ` +
          `error ${sim.validation?.parts?.[0]?.error}`,
      );
      expect(sim.ok).toBe(true);
      expect(sim.global.gouge_columns).toBe(0);
      expect(sim.counts.failed_probes).toBe(0);
      expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);

      expect(
        off.job.layers.some((l: Obj) => l.operation === "countersink"),
      ).toBe(false);
      expect(
        off.job.flags.some((f: string) => f.includes("countersink_detected")),
      ).toBe(false);
      expect(existsSync(join(off.out, "job.json"))).toBe(true);
    },
    300_000,
  );
});
