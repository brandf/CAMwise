// v428leadinout — profile lead-in/lead-out tangent
// arcs with measured overlap (Round 55 refill).
//
// Verify-first on base v4 f5809090 (plate 160x100x18):
// census is a single PROFILE_THRU profile, perimeter
// 520, anchor start (160,100) corner; generator flies a
// radial lead-in ramp from outside to the corner-arc
// start at first-level depth, later levels plunge at
// the start then helical-descend along the contour, and
// there is no lead-out and no overlap — the wall is
// entered on-wall at the start point every level
// (witness/dwell nick territory), tangent deviation
// unmeasured. Common-line is a shared edge between two
// parts, ramp entry is pocket entry, tabs are
// retention bridges — none is a tangent lead-in/out.
// Gap: measured tangent lead-in arc before and lead-out
// arc after the closed profile contour plus overlap,
// under opt-in leadinout.fly (default off byte-
// identical generic profile stands) — perimeter/start
// point on the longest straight edge/lead radius+angle/
// overlap measured from the solid + recorded config/crib
// profile endmill only (never invented, no silent
// substitution), wall preserved sim gouge 0, tangent
// deviation vs the generic radial ramp measured.
// Ambiguous (no straight start edge) / no-waste-side /
// tool-too-large / clamp / neighbour / hostile refused
// by name binding + remedy, generic profile stands;
// pocket/drill/through-cut controls unchanged, never
// double-flown. Bottom: the profile defers to side B
// last in a ready flip and the lead arcs mirror with
// it; no flip, the profile flies side A named.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/lead_in_out.test.ts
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
  root = mkdtempSync(join(SCRATCH, "leadinout-"));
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
  const plate = () => box(0, 0, 0, 160, 100, 18);
  const cylZ = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const variants: Record<string, () => ShapeHandle> = {
    plate: () => plate(),
    vertPlate: () => box(0, 0, 0, 100, 160, 18),
    disc: () => cylZ(60, 60, 0, 50, 18),
    small: () => box(0, 0, 0, 24, 18, 18),
    pocketPlate: () => cut(plate(), box(55, 30, 10, 105, 70, 19)),
    drillPlate: () => cut(plate(), cylZ(80, 50, -1, 5, 20)),
    throughSlot: () => cut(plate(), box(40, 43, -1, 120, 57, 19)),
    bottomPocket: () => cut(plate(), box(55, 30, -1, 105, 70, 8)),
    bottomSheetPart: () => cut(
      cut(box(0, 0, 0, 100, 75, 18), box(20, 30, -1, 70, 55, 8)),
      box(75, 6, -1, 95, 26, 4),
    ),
    plainSmall: () => box(0, 0, 0, 40, 30, 18),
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
  const compound = (name: string, parts: ShapeHandle[]) => {
    const step = join(root, `${name}.step`);
    writeFileSync(step, kernel.exportStep(kernel.raw.makeCompound(parts)));
    steps.set(name, step);
  };
  compound("sheetBottom", [
    load(steps.get("bottomSheetPart")!),
    kernel.translate(load(steps.get("plainSmall")!), 115, 8, 0),
  ]);
}, 1_800_000);

afterAll(() => {
  teardown.dispose(kernel);
  if (root) rmSync(root, { recursive: true, force: true });
});

let clsSeq = 0;
async function classify(
  name: string,
  configFile?: Obj,
  toolCrib?: Obj,
): Promise<{ man: PartManifest; parts: PartManifest[] }> {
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
  return { man: res.parts[0]!, parts: res.parts };
}

const leadLayers = (man: PartManifest) =>
  man.layers.filter((l) => (l.est as Obj)?.leadinout) as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = { leadinout: { fly: true, dia_mm: 6 } };

describe("lead-in/out detection (v428leadinout)", () => {
  test("config: leadinout.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(FLY, "test") as Obj;
    expect(ok.leadinout.fly).toBe(true);
    expect(() =>
      validatePreferences({ leadinout: { fly: "yes" } }, "test"),
    ).toThrow(/leadinout/);
    expect(() =>
      validatePreferences({ leadinout: { fly: true, dia_mm: -6 } }, "test"),
    ).toThrow(/leadinout/);
    expect(() =>
      validatePreferences(
        { leadinout: { fly: true, radius_mm: 0 } }, "test"),
    ).toThrow(/leadinout/);
    expect(() =>
      validatePreferences(
        { leadinout: { fly: true, ball_dia_mm: 6 } }, "test"),
    ).toThrow(/leadinout/);
  });

  test("default off: generic profile census, no leadinout named", async () => {
    const { man } = await classify("plate");
    expect(man.layers.some((l) => l.operation === "profile")).toBe(true);
    expect(leadLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("leadinout"))).toBe(false);
  }, 1_800_000);

  test("opt-in plate: measured perimeter/start/radius/angle/overlap, tangent vs radial", async () => {
    const { man } = await classify("plate", FLY);
    const dd = leadLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.operation).toBe("profile");
    const rec = dd[0]!.est.leadinout;
    expect(rec.perimeter_mm).toBeCloseTo(520, 3);
    expect(rec.edge_length_mm).toBeCloseTo(160, 3);
    expect(rec.start_mm[0]).toBeCloseTo(80, 3);
    expect(rec.start_mm[1]).toBeCloseTo(0, 3);
    expect(rec.outward_mm[0]).toBeCloseTo(0, 6);
    expect(rec.outward_mm[1]).toBeCloseTo(-1, 6);
    expect(Math.abs(rec.tangent_mm[0])).toBeCloseTo(1, 6);
    expect(rec.tangent_mm[1]).toBeCloseTo(0, 6);
    expect(rec.depth_mm).toBeCloseTo(18, 3);
    expect(rec.tool_dia_mm).toBeCloseTo(6, 3);
    expect(rec.lead_radius_mm).toBeCloseTo(6, 3);
    expect(rec.lead_angle_deg).toBeCloseTo(90, 3);
    expect(rec.overlap_mm).toBeCloseTo(3, 3);
    expect(rec.arc_length_mm).toBeCloseTo(6 * Math.PI / 2, 3);
    expect(rec.waste_reach_mm).toBeCloseTo(12, 3);
    expect(rec.full_depth_before_wall_mm).toBeCloseTo(6 * Math.PI / 2, 3);
    expect(rec.tangent_deviation_deg).toBeCloseTo(0, 3);
    expect(rec.generic_tangent_deviation_deg).toBeGreaterThan(20);
    const flag = flagWith(man, "leadinout_detected")!;
    expect(flag.toLowerCase()).toContain("tangent");
    expect(flag.toLowerCase()).toContain("overlap");
    expect(flagWith(man, "leadinout_not_flown")).toBeUndefined();
  }, 1_800_000);

  test("vertical plate measured on its long edge", async () => {
    const { man } = await classify("vertPlate", FLY);
    expect(leadLayers(man).length).toBe(1);
    const rec = leadLayers(man)[0]!.est.leadinout;
    expect(rec.edge_length_mm).toBeCloseTo(160, 3);
    expect(rec.perimeter_mm).toBeCloseTo(520, 3);
    expect(Math.abs(rec.tangent_mm[1])).toBeCloseTo(1, 6);
  }, 1_800_000);

  test("crib endmill flies; mismatch/no-tool/radius/angle/overlap refused", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.00", kind: "endmill", dia_mm: 6, native_label: "6mm" },
        { id: "D6.00", kind: "drill", dia_mm: 6, native_label: "6mm" },
      ],
    });
    const { man } = await classify(
      "plate", { leadinout: { fly: true } }, crib as Obj);
    expect(leadLayers(man).length).toBe(1);
    expect(leadLayers(man)[0]!.est.leadinout.tool_dia_mm).toBeCloseTo(6, 3);
    expect(flagWith(man, "leadinout_detected")).toContain("crib");

    const cases: [Obj, Obj | undefined, RegExp][] = [
      [{ leadinout: { fly: true, dia_mm: 1 } },
        undefined, /tool|dia|territory/],
      [{ leadinout: { fly: true, dia_mm: 6, radius_mm: 30 } },
        undefined, /radius/],
      [{ leadinout: { fly: true, dia_mm: 6, radius_mm: 1 } },
        undefined, /radius/],
      [{ leadinout: { fly: true, dia_mm: 6, angle_deg: 10 } },
        undefined, /angle/],
      [{ leadinout: { fly: true, dia_mm: 6, overlap_mm: 20 } },
        undefined, /overlap/],
      [{ leadinout: { fly: true } },
        validateToolCrib({
          version: 1,
          tools: [
            { id: "D6.00", kind: "drill", dia_mm: 6, native_label: "6mm" },
          ],
        }) as Obj, /tool|crib|endmill/],
    ];
    for (const [cfg, crib2, re] of cases) {
      const r = await classify("plate", cfg, crib2);
      expect(leadLayers(r.man)).toEqual([]);
      const flag = flagWith(r.man, "leadinout_not_flown")!;
      expect(flag).toBeDefined();
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|hand/);
      expect(r.man.layers.some((l) => l.operation === "profile")).toBe(true);
    }
  }, 1_800_000);

  test("hostile classify: disc/small named, generic profile stands", async () => {
    const cases: [string, RegExp][] = [
      ["disc", /straight|ambiguous|start edge/],
      ["small", /tool|waste|margin|land|edge/],
    ];
    for (const [name, re] of cases) {
      const { man } = await classify(name, FLY);
      expect(leadLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("leadinout_not_flown") ||
        f.includes("leadinout_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name}: no leadinout flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|move|hand/);
      expect(man.layers.some((l) => l.operation === "profile")).toBe(true);
    }
  }, 1_800_000);

  test("controls unchanged opt-in, exactly one leadinout (profile), never double-flown", async () => {
    for (const name of ["pocketPlate", "drillPlate", "throughSlot"]) {
      const { man } = await classify(name, FLY);
      const dd = leadLayers(man);
      expect(dd.length).toBe(1);
      expect(dd[0]!.operation).toBe("profile");
      for (const l of man.layers) {
        if (l.operation !== "profile") {
          expect((l.est as Obj)?.leadinout).toBeUndefined();
        }
      }
    }
  }, 1_800_000);
});

describe("lead-in/out e2e", () => {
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

  test("top: tangent lead-in/out + overlap, gcode+sim clean; flag-off generic", async () => {
    const on = await runJob(
      "e2e-top", steps.get("plate")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planDd = chosen(job).layers.find(
      (l: Obj) => l.operation === "profile");
    expect(planDd).toBeDefined();
    expect(planDd.note.toLowerCase()).toContain("leadinout");
    for (const p of job.tool_plan.plans) {
      for (const l of p.layers) {
        if (l.operation === "profile" &&
            job.layers.some((jl: Obj) => jl.layer === l.layer &&
              (jl.est as Obj)?.leadinout)) {
          const tool = p.tools.find((t: Obj) => t.id === l.tool_id);
          expect(tool.kind).toBe("endmill");
          expect(tool.dia_mm).toBeCloseTo(6, 3);
        }
      }
    }
    const ops = job.toolpaths.operations as Obj[];
    const profOps = ops.filter((o) => o.operation === "profile");
    expect(profOps.length).toBeGreaterThan(1);
    const moves = profOps.flatMap((o) => o.moves as Obj[]);
    // Tangent lead-in arc R6 ending on the offset contour
    // start (80,-3); lead-out arc R6 exiting to (71,-9)
    // after the 3 mm overlap along the bottom edge.
    const leadIn = moves.filter((m) => m.t === "arc" &&
      Math.abs(Math.hypot(m.i, m.j) - 6) < 0.01 &&
      Math.abs(m.x - 80) < 0.01 && Math.abs(m.y + 3) < 0.01);
    expect(leadIn.length).toBeGreaterThanOrEqual(profOps.length);
    const leadOut = moves.filter((m) => m.t === "arc" &&
      Math.abs(Math.hypot(m.i, m.j) - 6) < 0.01 &&
      Math.abs(m.x - 71) < 0.01 && Math.abs(m.y + 9) < 0.01);
    expect(leadOut.length).toBeGreaterThanOrEqual(1);
    expect(profOps[0]!.notes.join(" ").toLowerCase()).toContain("leadinout");
    expect(profOps[0]!.notes.join(" ").toLowerCase()).toContain("overlap");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `leadinout top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
      `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);

    const off = await runJob(
      "e2e-off", steps.get("plate")!,
      { toolplan: { tool_change_seconds: 120 } },
    );
    const offJob = readJob(off.out);
    expect(offJob.layers.some(
      (l: Obj) => (l.est as Obj)?.leadinout)).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("leadinout")))
      .toBe(false);
    expect(offJob.layers.some((l: Obj) => l.operation === "profile"))
      .toBe(true);
  }, 1_800_000);

  test("bottom sheet: side-B profile lead arcs mirrored, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "200x125x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const ops = job.toolpaths.operations as Obj[];
    const profB = ops.filter(
      (o) => o.operation === "profile" && o.side === "B");
    expect(profB.length).toBeGreaterThan(0);
    expect(profB.some((o) =>
      (o.notes ?? []).join(" ").toLowerCase().includes("leadinout")))
      .toBe(true);
    const leadArcs = profB.flatMap((o) => o.moves as Obj[])
      .filter((m) => m.t === "arc" &&
        Math.abs(Math.hypot(m.i, m.j) - 6) < 0.01);
    expect(leadArcs.length).toBeGreaterThanOrEqual(2);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `leadinout bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `side_b ${(sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict} ` +
      `extra ${sim.validation?.parts?.map((p: Obj) => p.extra_volume_mm3).join("/")} ` +
      `oopsie ${sim.validation?.parts?.map((p: Obj) => p.oopsie_volume_mm3).join("/")}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect((sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict).toBe("pass");
  }, 1_800_000);

  test("no flip: bottom pocket named, profile leadinout side A only", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottomPocket")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("leadinout"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/side-b|flip/);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.side === "B")).toBe(false);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "profile" &&
        (o.notes ?? []).join(" ").toLowerCase().includes("leadinout")))
      .toBe(true);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 1_800_000);

  test("hostile record + overcut moves: generator/sim fail by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("plate")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const cutMoves = JSON.parse(pristine) as Obj;
    for (const o of cutMoves.toolpaths.operations) {
      if (o.operation !== "profile") continue;
      // Strip the tangent lead arcs (R6): the flown
      // moves no longer match the record, sim must
      // fail by name.
      o.moves = o.moves.filter((m: Obj) =>
        !(m.t === "arc" && Math.abs(Math.hypot(m.i, m.j) - 6) < 0.01));
    }
    writeFileSync(jobPath, JSON.stringify(cutMoves));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie") ||
      JSON.stringify(simCut).includes("leadinout"),
    ).toBe(true);

    for (const patch of [
      { perimeter_mm: 400 },
      { edge_length_mm: 40 },
      { start_mm: [0, 0] },
      { tangent_mm: [0, 1] },
      { outward_mm: [0, 1] },
      { depth_mm: 8 },
      { tool_dia_mm: 12 },
      { lead_radius_mm: 2 },
      { lead_angle_deg: 10 },
      { overlap_mm: 20 },
      { arc_length_mm: 1 },
      { waste_reach_mm: 1 },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find(
          (l: Obj) => (l.est as Obj)?.leadinout).est.leadinout,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/leadinout/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("leadinout");
    }
    writeFileSync(jobPath, pristine);
  }, 1_800_000);

  test("clamp over lead arc: generator refuses by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("plate")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    // Lead-in arc start sits in the waste below the
    // bottom edge near (86,-9) in part frame; clamp
    // there in sheet frame via the profile bbox offset.
    const prof = job.layers.find((l: Obj) => (l.est as Obj)?.leadinout);
    const rec = prof.est.leadinout;
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP",
        x_mm: rec.start_mm[0] + 6,
        y_mm: rec.start_mm[1] - 9,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(join(out, "job.json"), JSON.stringify(job));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/leadinout.*clamp|clamp.*leadinout/i);
  }, 1_800_000);
});
