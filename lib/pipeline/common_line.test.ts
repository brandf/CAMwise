// v428commonline — common-line shared-edge cutting
// (Round 52 refill).
//
// Verify-first on base v4 1f9e4c19 (probe, TMPDIR=
// tmp-scratch, node_modules copied sibling kerfbend,
// never bun install; two 80x60x12 plates, material
// 300x160x12): shelf layout places P01 at x=21.35 and
// P02 at x=119.05 — gap 17.70 mm = D_A + D_B + web
// (6.35+6.35+5), each PROFILE_THRU flown separately
// with EM6.35, 4 tabs each; no commonline config key
// (unknown-key refusal), no shared-edge measurement,
// no kerf/time saving named. Scene placement at gap
// exactly one kerf (6.35) is likewise repacked to the
// same 17.70 gap by side_by_side, and a scene-layout
// adjacent pair still cuts the facing edges twice.
// Placement/nesting exists; shared-edge single-cut
// does not — distinct, no pivot.
//
// Slice shape (M2): opt-in ONLY (config
// commonline.fly=true, default off byte-identical
// separate profiles at the tool-spacing gap). An
// eligible adjacent pair (rectangular profile
// outlines, full straight facing edge of equal
// length, equal thickness/z-top, equal recorded
// profile tool dia — config dia_mm or crib/profile
// tool only, never invented/substituted) packs at
// gap = one kerf (tool dia) so both profile offset
// centrelines coincide; the shared segment is
// measured from the placed outlines (shared length,
// gap before/after, width + area saving) and flown
// exactly once as a COMMONLINE operation before the
// remaining (trimmed) profiles, with tab bridges on
// the shared segment so retention is never severed;
// both part surfaces preserved in sim gouge 0.
// Partial-overlap / kerf-mismatch / tab-conflict /
// clamp / hostile refused by name binding+remedy,
// separate profiles stand; non-adjacent / gapped /
// curved-edge controls unchanged, never double-flown.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/common_line.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { validatePreferences } from "../model/config-validate.ts";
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
  root = mkdtempSync(join(SCRATCH, "commonline-"));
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
  const cylZ = (cx: number, cy: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, 0);
  const compound = (name: string, parts: ShapeHandle[]) => {
    const step = join(root, `${name}.step`);
    writeFileSync(step, kernel.exportStep(kernel.raw.makeCompound(parts)));
    steps.set(name, step);
  };
  // Eligible pair: two 80x60x12 plates.
  compound("pair", [box(0, 0, 0, 80, 60, 12), box(200, 0, 0, 280, 60, 12)]);
  // Three plates: one shared edge + a normal neighbour.
  compound("trio", [
    box(0, 0, 0, 80, 60, 12), box(200, 0, 0, 280, 60, 12),
    box(400, 0, 0, 480, 60, 12),
  ]);
  // Partial overlap: facing edge lengths 60 vs 40.
  compound("partial", [box(0, 0, 0, 80, 60, 12), box(200, 0, 0, 280, 40, 12)]);
  // Unequal thickness.
  compound("thickMismatch", [
    box(0, 0, 0, 80, 60, 12), box(200, 0, 0, 280, 60, 18),
  ]);
  // Curved-edge control: two rounds.
  compound("rounds", [cylZ(40, 40, 30, 12), cylZ(200, 40, 30, 12)]);
  // Single plate control.
  compound("single", [box(0, 0, 0, 80, 60, 12)]);
  // Scene-adjacent at exactly one kerf, and gapped.
  compound("sceneAdjacent", [
    box(20, 20, 0, 100, 80, 12), box(106.35, 20, 0, 186.35, 80, 12),
  ]);
  compound("sceneGapped", [
    box(20, 20, 0, 100, 80, 12), box(130, 20, 0, 210, 80, 12),
  ]);
  compound("scenePartial", [
    box(20, 20, 0, 100, 80, 12), box(106.35, 30, 0, 186.35, 70, 12),
  ]);
}, 1_800_000);

afterAll(() => {
  teardown.dispose(kernel);
  if (root) rmSync(root, { recursive: true, force: true });
});

const FLY = { commonline: { fly: true, dia_mm: 6.35 } };
let seq = 0;
async function runJob(
  stepName: string, cfg: Obj,
  opts: { material?: string; parts?: Obj; crib?: Obj } = {},
) {
  const name = `job-${stepName}-${seq++}`;
  const cfgPath = join(root, `${name}-config.json`);
  writeFileSync(cfgPath, JSON.stringify(cfg));
  const out = join(root, name);
  let jobHome = home;
  if (opts.crib) {
    jobHome = join(root, `${name}-home`);
    mkdirSync(jobHome, { recursive: true });
    for (const f of ["machine.json", "clamps.json"]) {
      copyFileSync(join(FIXTURE, f), join(jobHome, f));
    }
    writeFileSync(join(jobHome, "tools.json"), JSON.stringify(opts.crib));
  }
  const ctx: CmdCtx = { json: true, configPath: cfgPath, home: jobHome, signal: null };
  let partsPath: string | undefined;
  if (opts.parts) {
    partsPath = join(root, `${name}-parts.json`);
    writeFileSync(partsPath, JSON.stringify(opts.parts));
  }
  await teardown.track(
    cmdPlan(ctx, {
      step: steps.get(stepName)!, out, mode: "full",
      material: opts.material ?? "340x160x12",
      ...(partsPath ? { parts: partsPath } : {}),
    } as never),
  );
  const job = JSON.parse(readFileSync(join(out, "job.json"), "utf-8")) as Obj;
  return { out, ctx, job };
}
const clLayers = (job: Obj) =>
  (job.layers as Obj[]).filter((l) => l.operation === "commonline");
const flagWith = (job: Obj, token: string) =>
  (job.flags as string[]).find((f) => f.includes(token));
const chosen = (job: Obj) =>
  job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen);
const gapBetween = (job: Obj) => {
  const [a, b] = job.layout;
  return b.x_mm - (a.x_mm + a.w_mm);
};

describe("common line detection (v428commonline)", () => {
  test("config: commonline.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(
      { commonline: { fly: true, dia_mm: 6.35 } }, "test",
    ) as Obj;
    expect(ok.commonline.fly).toBe(true);
    expect(() =>
      validatePreferences({ commonline: { fly: "yes" } }, "test"),
    ).toThrow(/commonline/);
    expect(() =>
      validatePreferences({ commonline: { fly: true, dia_mm: -6 } }, "test"),
    ).toThrow(/commonline/);
    expect(() =>
      validatePreferences({ commonline: { fly: true, ball_dia_mm: 6 } }, "test"),
    ).toThrow(/commonline/);
  });

  test("default off: tool-spacing gap, separate profiles, unnamed", async () => {
    const { job } = await runJob("pair", {
      toolplan: { tool_change_seconds: 120 },
    });
    expect(gapBetween(job)).toBeCloseTo(17.7, 3);
    expect(clLayers(job)).toEqual([]);
    expect(job.flags.some((f: string) => f.includes("commonline"))).toBe(false);
    expect(job.layers.filter((l: Obj) => l.operation === "profile").length)
      .toBe(2);
  }, 1_800_000);

  test("opt-in pair: one-kerf gap, measured shared segment + savings", async () => {
    const { job } = await runJob("pair", {
      toolplan: { tool_change_seconds: 120 }, ...FLY,
    });
    expect(gapBetween(job)).toBeCloseTo(6.35, 3);
    const dd = clLayers(job);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("COMMONLINE");
    const rec = dd[0]!.est.commonline;
    expect(rec.shared_length_mm).toBeCloseTo(60, 3);
    expect(rec.tool_dia_mm).toBeCloseTo(6.35, 3);
    expect(rec.gap_before_mm).toBeCloseTo(17.7, 3);
    expect(rec.gap_after_mm).toBeCloseTo(6.35, 3);
    expect(rec.width_saving_mm).toBeCloseTo(11.35, 3);
    expect(rec.area_saving_mm2).toBeCloseTo(681, 1);
    expect(rec.flown_length_mm).toBeCloseTo(66.35, 3);
    expect(rec.parts.length).toBe(2);
    expect(rec.tab_count).toBeGreaterThanOrEqual(1);
    const flag = flagWith(job, "commonline_detected")!;
    expect(flag).toBeDefined();
    expect(flag).toContain("60");
    expect(flag.toLowerCase()).toContain("saving");
    expect(flagWith(job, "commonline_not_flown")).toBeUndefined();
    // Plan prices commonline before profiles, same tool.
    const plan = chosen(job);
    const clIdx = plan.layers.findIndex((l: Obj) => l.operation === "commonline");
    const profIdx = plan.layers.findIndex((l: Obj) => l.operation === "profile");
    expect(clIdx).toBeGreaterThanOrEqual(0);
    expect(profIdx).toBeGreaterThan(clIdx);
    expect(plan.layers[clIdx].tool_id).toBe(plan.layers[profIdx].tool_id);
    expect(plan.layers[clIdx].seconds).toBeGreaterThan(0);
  }, 1_800_000);

  test("crib/profile tool flies without config dia; kerf mismatch refused", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        { id: "BN6.35", kind: "ball-nose", dia_mm: 6.35, native_label: "1/4in" },
      ],
    });
    const ok = await runJob("pair", {
      toolplan: { tool_change_seconds: 120 },
      commonline: { fly: true },
    }, { crib: crib as Obj });
    expect(clLayers(ok.job).length).toBe(1);
    expect(clLayers(ok.job)[0]!.est.commonline.tool_dia_mm).toBeCloseTo(6.35, 3);

    for (const cfg of [
      { commonline: { fly: true, dia_mm: 12.7 } },
      { commonline: { fly: true, dia_mm: 3 } },
    ]) {
      const r = await runJob("pair", {
        toolplan: { tool_change_seconds: 120 }, ...cfg,
      });
      expect(clLayers(r.job)).toEqual([]);
      expect(gapBetween(r.job)).toBeCloseTo(17.7, 3);
      const flag = flagWith(r.job, "commonline_not_flown")!;
      expect(flag).toBeDefined();
      expect(flag.toLowerCase()).toMatch(/kerf|tool|dia|mismatch/);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|hand/);
    }
  }, 1_800_000);

  test("hostile: partial overlap / thickness mismatch / tab conflict named, separate profiles stand", async () => {
    const partial = await runJob("partial", {
      toolplan: { tool_change_seconds: 120 }, ...FLY,
    });
    expect(clLayers(partial.job)).toEqual([]);
    expect(gapBetween(partial.job)).toBeCloseTo(17.7, 3);
    const pf = flagWith(partial.job, "commonline_not_flown")!;
    expect(pf).toBeDefined();
    expect(pf.toLowerCase()).toMatch(/partial|overlap|edge|length/);
    expect(pf.toLowerCase()).toMatch(/remedy|record|remodel|move|hand/);

    const thick = await runJob("thickMismatch", {
      toolplan: { tool_change_seconds: 120 }, ...FLY,
    }, { material: "340x160x18" });
    expect(clLayers(thick.job)).toEqual([]);
    const tf = flagWith(thick.job, "commonline_not_flown")!;
    expect(tf).toBeDefined();
    expect(tf.toLowerCase()).toMatch(/thickness|depth|z/);

    const tab = await runJob("pair", {
      toolplan: {
        tool_change_seconds: 120,
        tabs: { enabled: true, count: 4, length_mm: 40, thickness_mm: 3 },
      },
      ...FLY,
    });
    expect(clLayers(tab.job)).toEqual([]);
    expect(gapBetween(tab.job)).toBeCloseTo(17.7, 3);
    const tabFlag = flagWith(tab.job, "commonline_not_flown")!;
    expect(tabFlag).toBeDefined();
    expect(tabFlag.toLowerCase()).toMatch(/tab/);
  }, 1_800_000);

  test("controls unchanged opt-in: rounds/single/gapped scene, never double-flown", async () => {
    for (const name of ["rounds", "single"]) {
      const { job } = await runJob(name, {
        toolplan: { tool_change_seconds: 120 }, ...FLY,
      });
      expect(clLayers(job)).toEqual([]);
      expect(job.flags.some((f: string) => f.includes("commonline"))).toBe(false);
    }
    const gapped = await runJob("sceneGapped", {
      toolplan: { tool_change_seconds: 120 }, ...FLY,
    }, { parts: { layout: "scene" } });
    expect(clLayers(gapped.job)).toEqual([]);
    expect(gapped.job.flags.some((f: string) => f.includes("commonline")))
      .toBe(false);
  }, 1_800_000);

  test("scene adjacent at one kerf flies; scene partial refused named", async () => {
    const adj = await runJob("sceneAdjacent", {
      toolplan: { tool_change_seconds: 120 }, ...FLY,
    }, { parts: { layout: "scene" } });
    expect(clLayers(adj.job).length).toBe(1);
    expect(clLayers(adj.job)[0]!.est.commonline.shared_length_mm)
      .toBeCloseTo(60, 3);

    const partial = await runJob("scenePartial", {
      toolplan: { tool_change_seconds: 120 }, ...FLY,
    }, { parts: { layout: "scene" } });
    expect(clLayers(partial.job)).toEqual([]);
    const flag = flagWith(partial.job, "commonline_not_flown")!;
    expect(flag).toBeDefined();
    expect(flag.toLowerCase()).toMatch(/partial|overlap|edge/);
  }, 1_800_000);

  test("trio: exactly one shared edge flown, third part normal spacing", async () => {
    const { job } = await runJob("trio", {
      toolplan: { tool_change_seconds: 120 }, ...FLY,
    });
    expect(clLayers(job).length).toBe(1);
    const [a, b, c] = job.layout;
    expect(b.x_mm - (a.x_mm + a.w_mm)).toBeCloseTo(6.35, 3);
    expect(c.x_mm - (b.x_mm + b.w_mm)).toBeCloseTo(17.7, 3);
  }, 1_800_000);
});

describe("common line e2e", () => {
  test("pair: common segment once before trimmed profiles, gcode+sim clean, flag-off none", async () => {
    const on = await runJob("pair", {
      toolplan: { tool_change_seconds: 120 }, ...FLY,
    });
    await cmdGuides(on.ctx, { job_dir: on.out });
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = JSON.parse(readFileSync(join(on.out, "job.json"), "utf-8")) as Obj;
    const ops = job.toolpaths.operations as Obj[];
    const clOps = ops.filter((o) => o.operation === "commonline");
    expect(clOps.length).toBeGreaterThanOrEqual(1);
    const clIdx = ops.findIndex((o) => o.operation === "commonline");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(profIdx).toBeGreaterThan(clIdx);
    // Shared centreline x: midpoint of the one-kerf gap.
    const [a, b] = job.layout;
    const midX = a.x_mm + a.w_mm + 3.175;
    const clFeeds = clOps.flatMap((o) => o.moves).filter((m: Obj) => m.t === "feed");
    expect(clFeeds.length).toBeGreaterThan(0);
    for (const m of clFeeds) expect(Math.abs(m.x - midX)).toBeLessThan(0.01);
    // Through depth reached, tab lift present (retention).
    expect(Math.min(...clFeeds.map((m: Obj) => m.z))).toBeLessThan(0.01);
    expect(clOps.some((o) => o.notes.join(" ").toLowerCase().includes("tab")))
      .toBe(true);
    // Trimmed profiles: no profile feed runs the shared
    // centreline segment (the segment is cut exactly once).
    const profFeeds = ops.filter((o) => o.operation === "profile")
      .flatMap((o) => o.moves).filter((m: Obj) => m.t === "feed" || m.t === "arc");
    const onShared = profFeeds.filter((m: Obj) =>
      Math.abs(m.x - midX) < 0.01 && m.y > a.y_mm + 1 && m.y < a.y_mm + a.d_mm - 1);
    expect(onShared).toEqual([]);
    // Profiles still tabbed on remaining edges.
    const profTabs = ops.filter((o) => o.operation === "profile" && o.tabs);
    expect(profTabs.length).toBe(2);
    for (const o of profTabs) expect(o.tabs.count).toBeGreaterThanOrEqual(2);

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    expect(readdirSync(join(on.out, "gcode")).length).toBeGreaterThan(0);
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `commonline e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `extra ${sim.validation?.parts?.map((p: Obj) => p.extra_volume_mm3).join("/")} ` +
      `oopsie ${sim.validation?.parts?.map((p: Obj) => p.oopsie_volume_mm3).join("/")}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    for (const p of sim.validation.parts) {
      expect(p.oopsie_volume_mm3).toBe(0);
    }

    const off = await runJob("pair", {
      toolplan: { tool_change_seconds: 120 },
    });
    expect(clLayers(off.job)).toEqual([]);
    expect(off.job.flags.some((f: string) => f.includes("commonline")))
      .toBe(false);
    // Time saving: opt-in plan total beats separate profiles.
    expect(chosen(on.job).cutting_seconds)
      .toBeLessThan(chosen(off.job).cutting_seconds);
  }, 1_800_000);

  test("hostile record + commonline-cut moves: generator/sim fail by name", async () => {
    const { out, ctx } = await runJob("pair", {
      toolplan: { tool_change_seconds: 120 }, ...FLY,
    });
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    // Undeclared overcut: shift commonline feeds into a part.
    const cutMoves = JSON.parse(pristine) as Obj;
    for (const o of cutMoves.toolpaths.operations) {
      if (o.operation !== "commonline") continue;
      for (const m of o.moves) if (m.t === "feed") m.x -= 3;
    }
    writeFileSync(jobPath, JSON.stringify(cutMoves));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie"),
    ).toBe(true);

    for (const patch of [
      { shared_length_mm: 40 },
      { flown_length_mm: 40 },
      { tool_dia_mm: 12.7 },
      { gap_after_mm: 17.7 },
      { width_saving_mm: 0 },
      { area_saving_mm2: 0 },
      { thickness_mm: 20 },
      { tab_count: 99 },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find((l: Obj) => l.operation === "commonline")
          .est.commonline,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/commonline/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("commonline");
    }
    writeFileSync(jobPath, pristine);
    expect(existsSync(jobPath)).toBe(true);
  }, 1_800_000);

  test("clamp on shared segment: generator refuses by name", async () => {
    const { out, ctx, job } = await runJob("pair", {
      toolplan: { tool_change_seconds: 120 }, ...FLY,
    });
    const rec = clLayers(job)[0]!.est.commonline;
    const [sx, sy] = rec.start_mm;
    const [ex, ey] = rec.end_mm;
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP",
        x_mm: (sx + ex) / 2, y_mm: (sy + ey) / 2,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(join(out, "job.json"), JSON.stringify(job));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/commonline.*clamp|clamp.*commonline/i);
  }, 1_800_000);
});
