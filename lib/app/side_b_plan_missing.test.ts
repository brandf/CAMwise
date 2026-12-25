// v428sidebplanmissing (Round 5) — side_b_plan_missing
// gate; v428validation4kookabus census update.
//
// Original verify-first (base v4 e4cc4c97): eight_parts
// default config planned 28 layers with one census
// feature — P07's side-slot ceiling censused as a
// bottom pocket, adjudicated already-cut-from-side-A,
// flown set empty — and cmdToolpaths refused
// side_b_plan_missing forever (re-planning reproduced
// the identical job); the gate was also global
// flag-text, so any unrelated SIDE-B NOT FLOWN flag
// exempted a flown-eligible feature missing its
// side-B layers. Fix: per-feature structural
// accounting (already-cut / through / not-flown
// outline = accounted one-sided; flown-eligible with
// no side-B layers refuses by name).
//
// v428kookabussidebgouge then stopped censusing
// undercut ceilings at all: P07's ceiling (Z 22.50,
// solid below) is now an UNDERCUT CEILING flag, the
// eight census is EMPTY, no flip_registration, still
// 28 layers, side-A P07_P07__POCKET_D22.50 stands —
// so this leg was 0/3 on base v4 69030c5a (census
// assertion, hostile TypeError, e2e side_b_sim
// undefined; sim itself ok gouge 0). The gate is
// unchanged and still needs both controls, now on
// the injected pre-synthesis stored shape (census +
// ready flip, no side-B layers): already-cut
// footprint+depth matching the side-A pocket flies
// one-sided; a real bottom pocket off that layer
// refuses side_b_plan_missing by name, unrelated
// not-flown flag or not. Decomposition controls in
// lib/app/validation4_kookabus_census.test.ts.
//
// E2E LEG: eight_parts default plan -> guides ->
// toolpaths -> gcode (verified) -> sim verify clean
// (check A ok, gouge columns 0, failed probes 0, no
// side-B ops, no side_b_sim section — census empty,
// never double-cut). Measured residual, pre-existing
// and unrelated to the gate: check-B validation fails
// stock_not_released P01 + stock_extra parts on this
// default job; the leg pins check-A cleanliness, not
// that verdict.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test
//   lib/app/side_b_plan_missing.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync,
  readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { cmdGcode, cmdGuides, cmdPlan, cmdToolpaths } from "./commands.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const FIXTURE = join(REPO, "lib", "pipeline", "testdata", "guides-fixture");
type Obj = Record<string, any>;

let root = "";
let home = "";
let jobDir = "";
let planned: Obj;

function ctx() {
  return { json: true, configPath: null, home, signal: null } as never;
}
function readJob(): Obj {
  return JSON.parse(readFileSync(join(jobDir, "job.json"), "utf-8")) as Obj;
}
function writeJob(job: Obj): void {
  const blob = JSON.stringify(job);
  writeFileSync(join(jobDir, "job.json"), blob);
  writeFileSync(join(jobDir, "manifest.json"), blob);
}

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "sidebplanmissing-"));
  home = join(root, "home");
  mkdirSync(home, { recursive: true });
  for (const f of ["machine.json", "clamps.json"]) {
    copyFileSync(join(FIXTURE, f), join(home, f));
  }
  jobDir = join(root, "job");
  await cmdPlan(ctx(), {
    step: join(REPO, "test", "eight_parts.step"),
    out: jobDir,
    mode: "full",
  } as never);
  await cmdGuides(ctx(), { job_dir: jobDir } as never);
  planned = readJob();
}, 300_000);

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe("v428sidebplanmissing eight_parts default", () => {
  test("measurement: census empty, P07 undercut named, no side-B layers", () => {
    const plan = planned.tool_plan.plans.find(
      (p: Obj) => p.id === planned.tool_plan.chosen,
    );
    expect(plan.layers).toHaveLength(28);
    expect(
      plan.layers.some(
        (l: Obj) => l.side === "B" || l.layer.startsWith("FLIP_REGISTRATION"),
      ),
    ).toBe(false);
    // The P07 side-slot ceiling is an undercut ceiling
    // (solid below), not second-side work: census
    // empty, no flip datum, named flag, side-A pocket
    // layer stands with the ceiling footprint.
    expect(
      planned.parts.filter((p: Obj) => p.bottom_features?.length > 0),
    ).toHaveLength(0);
    expect(planned.flip_registration ?? null).toBeNull();
    const undercut = planned.flags.filter(
      (f: string) => f.includes("UNDERCUT CEILING"));
    expect(undercut.length).toBe(1);
    expect(undercut[0]).toContain("[P07_P07]");
    expect(undercut[0]).toContain("ceiling Z 22.50");
    const layer = planned.layers.find(
      (l: Obj) => l.layer === "P07_P07__POCKET_D22.50",
    );
    expect(layer).toBeDefined();
    expect(layer.est.bbox_mm).toEqual([269.48, 67.06, 279.48, 71.06]);
    expect(layer.cut_depth).toBe(22.5);
  });

  // Gate controls on the pre-synthesis stored shape:
  // injected census + ready flip, no side-B layers.
  const inject = (footprint: number[]) => {
    const job = structuredClone(planned);
    const p07 = job.parts.find((p: Obj) => p.name === "P07_P07");
    p07.bottom_features = [{
      type: "pocket",
      side: "bottom",
      footprint_mm: footprint,
      depth_mm: 22.5,
      floor_z_mm: 22.5,
      area_mm2: 40,
    }];
    job.flip_registration = {
      status: "ready",
      sheets: [{ sheet: 0, status: "ready", thickness_mm: 30 }],
    };
    return job;
  };

  test("already-cut control: census matching side-A pocket flies one-sided", async () => {
    writeJob(inject([269.48, 67.06, 279.48, 71.06]));
    await cmdToolpaths(ctx(), { job_dir: jobDir } as never);
    const job = readJob();
    expect(job.toolpaths.operations.length).toBeGreaterThan(0);
    expect(
      job.toolpaths.operations.some((o: Obj) => o.side === "B"),
    ).toBe(false);
    writeJob(structuredClone(planned));
  }, 120_000);

  test("hostile: flown-eligible census feature without side-B layers refuses by name", async () => {
    // Footprint off the side-A layer: a real bottom
    // pocket the plan never synthesised layers for.
    const job = inject([269.48, 61.06, 279.48, 65.06]);
    writeJob(job);
    await expect(
      cmdToolpaths(ctx(), { job_dir: jobDir } as never),
    ).rejects.toMatchObject({ errorName: "side_b_plan_missing" });

    // An unrelated not-flown flag must not exempt it.
    job.flags.push(
      "[P01_P01] SIDE-B POCKET NOT FLOWN: unrelated feature",
    );
    writeJob(job);
    await expect(
      cmdToolpaths(ctx(), { job_dir: jobDir } as never),
    ).rejects.toMatchObject({ errorName: "side_b_plan_missing" });
    writeJob(structuredClone(planned));
  }, 120_000);

  test("e2e default: toolpaths + gcode verify + sim clean, no double-cut", async () => {
    writeJob(structuredClone(planned));
    await cmdToolpaths(ctx(), { job_dir: jobDir } as never);
    let job = readJob();
    const ops: Obj[] = job.toolpaths.operations;
    expect(ops.length).toBeGreaterThan(0);
    expect(ops.some((o) => o.side === "B")).toBe(false);
    expect(
      ops.filter((o) => o.layer === "P07_P07__POCKET_D22.50").length,
    ).toBeGreaterThan(0);

    await cmdGcode(ctx(), { job_dir: jobDir, post: "masso-mm" } as never);
    job = readJob();
    expect(job.gcode).toHaveLength(1);
    expect(job.gcode[0].verified).toBe(true);
    expect(existsSync(join(jobDir, job.gcode[0].file))).toBe(true);

    const sim = simVerifyEnvelope(jobDir) as Obj;
    console.log(
      `sidebplanmissing sim: ok ${sim.ok} gouge_columns ` +
        `${sim.global?.gouge_columns} probes ${sim.counts?.probes} ` +
        `failed ${sim.counts?.failed_probes} side_b ` +
        `${JSON.stringify(sim.sim?.side_b_sim?.residual)} ` +
        `validation ${sim.validation?.verdict} (pre-existing residual)`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    // Census empty: no side-B sim section at all — the
    // undercut ceiling is not second-side work and is
    // never double-cut.
    expect(sim.sim.side_b_sim).toBeUndefined();
  }, 600_000);
});
