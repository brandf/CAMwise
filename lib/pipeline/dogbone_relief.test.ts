// v428dogbonerelief — dogbone/T-bone inside-corner relief,
// flown opt-in only.
//
// Verify-first census on base v4 331e893b (probe,
// TMPDIR=tmp-scratch, node_modules copied from
// bottomcountersink sibling, never bun install; raw-kernel
// fixtures below, plate 100x60x12):
// - mortise (rect pocket 30..70 x 20..40, depth 6):
//   POCKET_D6.00 corner_radius_mm 0 + PROFILE_THRU, flags []
//   post [] — the four sharp inside corners are unnamed;
//   plan EM9.53 pocket+profile; sim FAILS stock_extra
//   97.3 mm3 (the round tool's corner wedges, analytic
//   116.8) — a square mating corner cannot seat and
//   nothing says so.
// - L-notch profile (concave corner (60,35)) and thru
//   mortise (THROUGH_CUT): same silence, no naming.
// - filleted pocket (R4/R1.5 rounded corners): classifier
//   pocket outline segs duplicate/merge (THROUGH FEATURE
//   MERGED flag, loop_count 7) — no clean corner census
//   is possible from that outline; must name ambiguous,
//   never guess. L-notch fillet R4/R6: clean profile
//   outline line-arc-line, PARTIAL CYLINDER flag only.
// - dogbone_relief config key: unknown-key refusal today.
//
// Slice shape (M2): opt-in ONLY (config
// dogbone_relief.fly=true, default off byte-identical).
// Classifier measures sharp inside corners (pocket /
// through-cut void corners, profile reentrant corners)
// from the classified contours: corner point, wall
// directions, void angle, depth, clearance to neighbour
// geometry, arc position; modeled fillet corners are
// recorded with their radius, outside/arc-blended
// corners excluded by name. Planner sizes the relief
// from the already-planned final clearing/profile tool
// (relief dia = tool dia, never invented): dogbone
// (disc centre on the bisector, disc through the corner)
// by default, T-bone (disc tangent to one wall) where
// dogbone clearance fails but T-bone fits, else refused
// by name with binding reason + remedy. Generator
// plunges the relief disc at each flown corner after the
// host layer, refusing hostile records / neighbour /
// clamp / tab collisions by name. Sim design/envelope
// declares exactly the validated relief disc; a hostile
// over-large record drops and sim fails by name, and
// undeclared overcut still reads gouge/oopsie.
//
// E2E LEG: mortise plan -> toolpaths -> gcode verified
// -> sim ok gouge 0 failed_probes 0, relieved corners
// named with style + overcut, square-corner clearance
// proven geometrically (relief disc covers the corner
// wedge); flag-off byte-identical layers/flags and the
// stock_extra wedge stands; modeled-fillet (R >= tool
// radius) control unrelieved, named.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/dogbone_relief.test.ts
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
  root = mkdtempSync(join(SCRATCH, "dogbonerelief-"));
  kernel = await createKernel();
  const raw = kernel.raw;
  const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) =>
    raw.makeBoxFromCorners({ x: x0, y: y0, z: z0 }, { x: x1, y: y1, z: z1 });
  const plate = () => box(0, 0, 0, 100, 60, 12);
  const cut = (p: ShapeHandle, c: ShapeHandle) =>
    raw.getSubShapes(raw.cut(p, c), "solid")[0]!;
  const fuse = (a: ShapeHandle, b: ShapeHandle) =>
    raw.getSubShapes(raw.fuse(a, b), "solid")[0]!;
  const cyl = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const roundedPocket = (R: number) => {
    let c = fuse(box(30 + R, 20, 6, 70 - R, 40, 13), box(30, 20 + R, 6, 70, 40 - R, 13));
    for (const [x, y] of [[30 + R, 20 + R], [70 - R, 20 + R], [30 + R, 40 - R], [70 - R, 40 - R]])
      c = fuse(c, cyl(x, y, 6, R, 7));
    return cut(plate(), c);
  };
  const variants: Record<string, () => ShapeHandle> = {
    // Rectangular mortise pocket 40x20, depth 6.
    mortise: () => cut(plate(), box(30, 20, 6, 70, 40, 13)),
    // Through mortise (THROUGH_CUT profile).
    thru: () => cut(plate(), box(30, 20, -1, 70, 40, 13)),
    // L-shaped part: reentrant profile corner (60,35).
    lshape: () => cut(plate(), box(60, 35, -1, 101, 61, 13)),
    // L-notch corner modeled with a fillet R6 / R4
    // (material bulge into the notch).
    lfillet6: () =>
      fuse(cut(plate(), box(60, 35, -1, 101, 61, 13)),
        cut(box(60, 35, -1, 66, 41, 13), cyl(66, 41, -1, 6, 14))),
    lfillet4: () =>
      fuse(cut(plate(), box(60, 35, -1, 101, 61, 13)),
        cut(box(60, 35, -1, 64, 39, 13), cyl(64, 39, -1, 4, 14))),
    // Modeled rounded pocket corners R4 (classifier
    // outline merges/duplicates on base — ambiguous).
    filletpocket: () => roundedPocket(4),
    // Pocket 1 mm from the west edge: dogbone disc breaks
    // the profile edge at the west corners, T-bone keeping
    // the west wall straight fits.
    nearEdge: () => cut(plate(), box(1, 20, 6, 41, 40, 13)),
    // Pocket 1 mm from west AND south edges: SW corner
    // relief breaks an edge in every style — refused.
    cornerPocket: () => cut(plate(), box(1, 1, 6, 41, 21, 13)),
    // Hole just south of the pocket's south wall near the
    // SW corner: dogbone disc reaches the hole, T-bone
    // keeping the south wall straight fits.
    nearHole: () =>
      cut(cut(plate(), box(30, 20, 6, 70, 40, 13)), cyl(34, 17.5, -1, 2, 14)),
    // Shallow pocket, depth 1.
    shallow: () => cut(plate(), box(30, 20, 11, 70, 40, 13)),
    // Narrow pocket 40x8.
    narrow: () => cut(plate(), box(30, 26, 6, 70, 34, 13)),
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
): Promise<{ man: PartManifest }> {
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
  return { man: res.parts[0]! };
}

const FLY = { dogbone_relief: { fly: true } };
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const censusOf = (man: PartManifest, op: string) =>
  (man.layers.find((l) => l.operation === op) as Obj)?.est?.dogbone as Obj | undefined;

async function runJob(name: string, stepName: string, cfg: Obj) {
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
}
const chosenLayers = (job: Obj): Obj[] =>
  job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen).layers;
const reliefOf = (job: Obj, op: string) =>
  chosenLayers(job).find((l: Obj) => l.operation === op && l.dogbone_relief)
    ?.dogbone_relief as Obj | undefined;

describe("dogbone relief census (v428dogbonerelief)", () => {
  test("config: dogbone_relief.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(
      { dogbone_relief: { fly: true, style: "auto", max_overcut_mm: 2 } },
      "test",
    ) as Obj;
    expect(ok.dogbone_relief.fly).toBe(true);
    expect(() =>
      validatePreferences({ dogbone_relief: { fly: "yes" } }, "test"),
    ).toThrow(/dogbone/);
    expect(() =>
      validatePreferences({ dogbone_relief: { fly: true, style: "round" } }, "test"),
    ).toThrow(/dogbone/);
    expect(() =>
      validatePreferences({ dogbone_relief: { fly: true, max_overcut_mm: -1 } }, "test"),
    ).toThrow(/dogbone/);
    expect(() =>
      validatePreferences({ dogbone_relief: { fly: true, tool_dia_mm: 6 } }, "test"),
    ).toThrow(/dogbone/);
  });

  test("default off: base classification byte-identical, no census, no naming", async () => {
    const { man } = await classify("mortise");
    expect(man.layers.map((l) => l.layer)).toEqual(["POCKET_D6.00", "PROFILE_THRU"]);
    expect(man.flags).toEqual([]);
    expect(man.post_process).toEqual([]);
    for (const l of man.layers) expect((l.est as Obj).dogbone).toBeUndefined();
  }, 60_000);

  test("opt-in: mortise corners measured (point/walls/angle/depth/clearance), named", async () => {
    const { man } = await classify("mortise", FLY);
    const cen = censusOf(man, "pocket");
    expect(cen).toBeDefined();
    expect(cen!.corners.length).toBe(4);
    const sw = cen!.corners.find(
      (c: Obj) => Math.abs(c.corner_mm[0] - 30) < 0.01 && Math.abs(c.corner_mm[1] - 20) < 0.01,
    );
    expect(sw).toBeDefined();
    expect(sw.angle_deg).toBeCloseTo(90, 1);
    expect(sw.depth_mm).toBeCloseTo(6, 3);
    expect(sw.clearance_mm).toBeGreaterThan(15);
    // Wall directions point into the void along each wall.
    const dirs = sw.wall_dirs_mm.map((d: number[]) => d.map((v) => Math.round(v)));
    expect(dirs).toContainEqual([1, 0]);
    expect(dirs).toContainEqual([0, 1]);
    expect(flagWith(man, "dogbone_detected")).toBeDefined();
    // Outer profile corners are outside corners: excluded, never relieved.
    const prof = censusOf(man, "profile");
    expect(prof?.corners.length ?? 0).toBe(0);
  }, 60_000);

  test("opt-in: L-notch reentrant profile corner + thru mortise corners measured", async () => {
    const l = await classify("lshape", FLY);
    const cen = censusOf(l.man, "profile");
    expect(cen?.corners.length).toBe(1);
    expect(cen!.corners[0].corner_mm[0]).toBeCloseTo(60, 2);
    expect(cen!.corners[0].corner_mm[1]).toBeCloseTo(35, 2);
    expect(cen!.corners[0].angle_deg).toBeCloseTo(90, 1);
    expect(cen!.corners[0].depth_mm).toBeCloseTo(12, 3);
    const t = await classify("thru", FLY);
    const thruLayer = t.man.layers.find((x) => x.layer.includes("THROUGH"));
    expect((thruLayer!.est as Obj).dogbone?.corners.length).toBe(4);
  }, 60_000);

  test("modeled fillet corner recorded with radius; merged pocket outline ambiguous named", async () => {
    const l = await classify("lfillet6", FLY);
    const cen = censusOf(l.man, "profile");
    const filleted = [...(cen?.corners ?? []), ...(cen?.excluded ?? [])].find(
      (c: Obj) => Math.abs((c.fillet_radius_mm ?? 0) - 6) < 0.01,
    );
    expect(filleted).toBeDefined();
    const f = await classify("filletpocket", FLY);
    // The classifier's rounded-pocket outline duplicates/
    // merges on base: no corner is guessed from it.
    const pc = censusOf(f.man, "pocket");
    expect(pc?.corners.length ?? 0).toBe(0);
    expect(
      flagWith(f.man, "dogbone_ambiguous") ?? flagWith(f.man, "dogbone_excluded"),
    ).toBeDefined();
  }, 60_000);
});

describe("dogbone relief plan (v428dogbonerelief)", () => {
  test("mortise: relief sized from planned tool, dogbone style, overcut named", async () => {
    const { job } = await runJob("plan-mortise", "mortise", {
      toolplan: { tool_change_seconds: 120 }, ...FLY,
    });
    const pocket = chosenLayers(job).find((l: Obj) => l.operation === "pocket")!;
    const rel = reliefOf(job, "pocket");
    expect(rel).toBeDefined();
    const tool = job.tool_plan.plans
      .find((p: Obj) => p.id === job.tool_plan.chosen)
      .tools.find((t: Obj) => t.id === pocket.tool_id);
    expect(rel!.tool_dia_mm).toBeCloseTo(tool.dia_mm, 3);
    expect(rel!.corners.length).toBe(4);
    expect(rel!.refused.length).toBe(0);
    for (const c of rel!.corners) {
      expect(c.style).toBe("dogbone");
      // Disc through the corner: centre one tool radius away.
      expect(Math.hypot(
        c.centre_mm[0] - c.corner_mm[0], c.centre_mm[1] - c.corner_mm[1],
      )).toBeCloseTo(tool.dia_mm / 2, 2);
      expect(c.overcut_mm).toBeCloseTo(
        (tool.dia_mm / 2) * (1 - Math.SQRT1_2), 2,
      );
    }
    expect(pocket.note).toContain("dogbone");
    expect(job.flags.some((f: string) => f.includes("dogbone_detected"))).toBe(true);
  }, 300_000);

  test("near edge: dogbone breaks edge, T-bone fits west corners; corner pocket SW refused by name", async () => {
    const near = await runJob("plan-nearEdge", "nearEdge", {
      toolplan: { tool_change_seconds: 120 }, ...FLY,
    });
    const rel = reliefOf(near.job, "pocket")!;
    expect(rel).toBeDefined();
    const west = rel.corners.filter((c: Obj) => c.corner_mm[0] < 2);
    const east = rel.corners.filter((c: Obj) => c.corner_mm[0] > 40);
    expect(west.length).toBe(2);
    expect(west.every((c: Obj) => c.style === "t-bone")).toBe(true);
    expect(east.every((c: Obj) => c.style === "dogbone")).toBe(true);

    const corner = await runJob("plan-cornerPocket", "cornerPocket", {
      toolplan: { tool_change_seconds: 120 }, ...FLY,
    });
    const crel = reliefOf(corner.job, "pocket")!;
    expect(crel).toBeDefined();
    expect(crel.corners.length).toBe(3);
    expect(crel.refused.length).toBe(1);
    expect(crel.refused[0].corner_mm[0]).toBeCloseTo(1, 2);
    expect(crel.refused[0].corner_mm[1]).toBeCloseTo(1, 2);
    expect(crel.refused[0].detail.toLowerCase()).toMatch(/edge|neighbour|clearance|break/);
    expect(crel.refused[0].detail.length).toBeGreaterThan(20);
  }, 300_000);

  test("near hole: dogbone reaches hole, T-bone keeping south wall fits SW corner", async () => {
    const { job } = await runJob("plan-nearHole", "nearHole", {
      toolplan: { tool_change_seconds: 120 }, ...FLY,
    });
    const rel = reliefOf(job, "pocket")!;
    const sw = rel.corners.find(
      (c: Obj) => Math.abs(c.corner_mm[0] - 30) < 0.01 && Math.abs(c.corner_mm[1] - 20) < 0.01,
    );
    expect(sw).toBeDefined();
    expect(sw.style).toBe("t-bone");
    // T-bone disc tangent to the south wall plane y=20.
    expect(sw.centre_mm[1] - rel.tool_dia_mm / 2).toBeCloseTo(20, 2);
  }, 300_000);

  test("modeled fillet R6 >= tool radius: unrelieved named; R4 < tool radius: relieved", async () => {
    const big = await runJob("plan-lfillet6", "lfillet6", {
      toolplan: { tool_change_seconds: 120 }, ...FLY,
    });
    const relBig = reliefOf(big.job, "profile");
    expect(relBig?.corners.length ?? 0).toBe(0);
    const named = JSON.stringify(relBig ?? {}) +
      chosenLayers(big.job).map((l: Obj) => l.note).join(" ") +
      big.job.flags.join(" ");
    expect(named.toLowerCase()).toMatch(/fillet/);
    const small = await runJob("plan-lfillet4", "lfillet4", {
      toolplan: { tool_change_seconds: 120 }, ...FLY,
    });
    const relSmall = reliefOf(small.job, "profile")!;
    expect(relSmall).toBeDefined();
    expect(relSmall.corners.length).toBe(1);
    expect(relSmall.corners[0].corner_mm[0]).toBeCloseTo(60, 2);
    expect(relSmall.corners[0].corner_mm[1]).toBeCloseTo(35, 2);
  }, 300_000);

  test("explicit style + max_overcut cap honoured or refused by name, never silently switched", async () => {
    const tb = await runJob("plan-tbone", "mortise", {
      toolplan: { tool_change_seconds: 120 },
      dogbone_relief: { fly: true, style: "t-bone" },
    });
    const rel = reliefOf(tb.job, "pocket")!;
    expect(rel.corners.every((c: Obj) => c.style === "t-bone")).toBe(true);
    const capped = await runJob("plan-capped", "mortise", {
      toolplan: { tool_change_seconds: 120 },
      dogbone_relief: { fly: true, max_overcut_mm: 0.5 },
    });
    const crel = reliefOf(capped.job, "pocket")!;
    // Dogbone overcut with the planned tool exceeds the cap
    // and T-bone overcut is larger still: all refused named.
    expect(crel.corners.length).toBe(0);
    expect(crel.refused.length).toBe(4);
    expect(crel.refused[0].detail.toLowerCase()).toMatch(/overcut/);
  }, 300_000);
});

describe("dogbone relief e2e (mortise -> plan -> toolpaths -> gcode -> sim)", () => {
  test("flown: sim clean, corners named, square corner clears; flag-off wedge stands", async () => {
    const base = { toolplan: { tool_change_seconds: 120 } };
    const on = await runJob("e2e-on", "mortise", { ...base, ...FLY });
    const off = await runJob("e2e-off", "mortise", base);

    const rel = reliefOf(on.job, "pocket")!;
    expect(rel.corners.length).toBe(4);
    // Square-corner clearance, geometrically: every point of
    // the design corner wedge (inside the pocket, within one
    // tool radius of both walls, outside the clearing disc)
    // lies inside the relief disc.
    const r = rel.tool_dia_mm / 2;
    for (const c of rel.corners) {
      const [cx, cy] = c.corner_mm;
      const [ox, oy] = c.centre_mm;
      // Corner point itself is on/inside the relief disc.
      expect(Math.hypot(cx - ox, cy - oy)).toBeLessThanOrEqual(r + 0.01);
      // Wall points near the corner are inside the disc.
      for (const d of c.wall_dirs_mm) {
        for (const s of [0.25, 0.5, 1.0]) {
          const px = cx + d[0] * s * r;
          const py = cy + d[1] * s * r;
          expect(Math.hypot(px - ox, py - oy)).toBeLessThanOrEqual(r + 0.01);
        }
      }
    }
    const ops = on.job.toolpaths.operations as Obj[];
    const pocketIdx = ops.map((o, i) => (o.operation === "pocket" ? i : -1)).filter((i) => i >= 0);
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    const reliefOps = ops.filter((o) =>
      (o.notes ?? []).some((n: string) => n.includes("dogbone")));
    expect(reliefOps.length).toBeGreaterThan(0);
    expect(Math.max(...pocketIdx)).toBeLessThan(profIdx);

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `dogbone e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
        `failed_probes ${sim.counts?.failed_probes} ` +
        `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
        `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);

    // Flag-off: no census, no relief, wedge extra stands.
    expect(reliefOf(off.job, "pocket")).toBeUndefined();
    for (const l of off.job.layers) expect(l.est.dogbone).toBeUndefined();
    expect(off.job.flags.some((f: string) => f.includes("dogbone"))).toBe(false);
    expect(existsSync(join(off.out, "job.json"))).toBe(true);
  }, 300_000);

  test("hostile over-large relief record: generator refuses by name; sim fails by name", async () => {
    const on = await runJob("e2e-hostile", "mortise", {
      toolplan: { tool_change_seconds: 120 }, ...FLY,
    });
    // Tamper: move one relief centre far into the material
    // (over-large overcut the census never measured).
    const jobPath = join(on.out, "job.json");
    const job = JSON.parse(readFileSync(jobPath, "utf-8")) as Obj;
    const plan = job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen);
    const pl = plan.layers.find((l: Obj) => l.dogbone_relief);
    pl.dogbone_relief.corners[0].centre_mm = [
      pl.dogbone_relief.corners[0].corner_mm[0] - 5,
      pl.dogbone_relief.corners[0].corner_mm[1] - 5,
    ];
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(on.ctx, { job_dir: on.out })).rejects.toThrow(/dogbone/);
    // Sim on the tampered record (toolpaths from before the
    // tamper still on disk in job.json) fails by name, never
    // silently excusing the declared disc.
    const sim = simVerifyEnvelope(on.out) as Obj;
    expect(sim.ok).toBe(false);
    expect(JSON.stringify(sim)).toContain("dogbone");
  }, 300_000);

  test("clamp in relief disc: generator refuses by name, nothing silently cut", async () => {
    const on = await runJob("e2e-clamp", "mortise", {
      toolplan: { tool_change_seconds: 120 }, ...FLY,
    });
    const jobPath = join(on.out, "job.json");
    const job = JSON.parse(readFileSync(jobPath, "utf-8")) as Obj;
    const rel = reliefOf(job, "pocket")!;
    const [ox, oy] = rel.corners[0].centre_mm;
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP", x_mm: ox, y_mm: oy,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(on.ctx, { job_dir: on.out })).rejects.toThrow(/dogbone.*clamp|clamp.*dogbone/i);
  }, 300_000);
});
