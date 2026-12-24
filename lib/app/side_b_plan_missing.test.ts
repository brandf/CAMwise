// v428sidebplanmissing (Round 5) — M1 measurement +
// failing leg.
//
// Verify-first on base v4 e4cc4c97 (probe, TMPDIR=
// tmp-scratch, node_modules copied from the boundaryraster
// sibling, never bun install): eight_parts default config
// (cmdPlan test/eight_parts.step mode full, no config, no
// --auto) plans 28 layers, census carries exactly one
// bottom feature — P07_P07 pocket footprint
// (269.48,67.06)..(279.48,71.06) depth 22.50 floor Z
// 22.50, the ceiling face of P07's side slot (floor face
// Z 7.50 normal +Z is the side-A P07_P07__POCKET_D22.50
// layer, same footprint+depth) — flip registration ready,
// synthesizeSideB adjudicates it already-cut-from-side-A
// (flag "[P07_P07] SIDE-B FEATURE ALREADY CUT FROM SIDE
// A: ... not double-cut on side B"), flown set empty, so
// no side-B/registration plan layers. cmdToolpaths then
// refuses side_b_plan_missing ("planned before side-B
// synthesis — re-plan"), but re-planning reproduces the
// identical job: the gate's not-flown exemption matches
// only flags containing "SIDE-B" + "NOT FLOWN", and the
// already-cut disposition flag carries neither phrase
// pair. A default reachable job cannot generate
// toolpaths. The gate is also global, not per-feature:
// any one SIDE-B NOT FLOWN flag anywhere exempts every
// census feature, so a stored job mixing a not-flown
// feature with a flown-eligible feature missing its
// side-B layers passes silently, omitting second-side
// work (hostile leg below, RED on base).
//
// E2E LEG: eight_parts default plan -> guides ->
// toolpaths -> gcode (verified) -> sim verify clean
// (check A ok, gouge columns 0, failed probes 0,
// side-B residual gouge 0 / failed probes 0 with the
// already-cut feature accounted, never double-cut).
// Measured residual, pre-existing and unrelated to the
// gate: check-B validation fails stock_not_released
// P01 (attachment 44.8 mm2) + stock_extra parts and
// holder stock-top collisions 410 (30 mm stock vs
// default stickout) on this default job — cmdSim
// throws holder_collision; the leg pins check-A/side-B
// cleanliness, not that verdict.
// Hostile: census mutated to a flown-eligible feature
// with no side-B layers still refuses side_b_plan_missing
// by name, including when an unrelated SIDE-B NOT FLOWN
// flag is present.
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
  test("measurement: sole census feature already-cut, flip ready, no side-B layers", () => {
    const plan = planned.tool_plan.plans.find(
      (p: Obj) => p.id === planned.tool_plan.chosen,
    );
    expect(plan.layers).toHaveLength(28);
    expect(
      plan.layers.some(
        (l: Obj) => l.side === "B" || l.layer.startsWith("FLIP_REGISTRATION"),
      ),
    ).toBe(false);
    const census = planned.parts.filter(
      (p: Obj) => p.bottom_features?.length > 0,
    );
    expect(census).toHaveLength(1);
    expect(census[0].name).toBe("P07_P07");
    expect(census[0].bottom_features).toHaveLength(1);
    const f = census[0].bottom_features[0];
    expect(f.type).toBe("pocket");
    expect(f.depth_mm).toBe(22.5);
    expect(planned.flip_registration.status).toBe("ready");
    expect(planned.flags.join("\n")).toContain(
      "SIDE-B FEATURE ALREADY CUT FROM SIDE A",
    );
    // The side-A layer the census floor duplicates.
    const layer = planned.layers.find(
      (l: Obj) => l.layer === "P07_P07__POCKET_D22.50",
    );
    expect(layer).toBeDefined();
    expect(layer.est.bbox_mm).toEqual(f.footprint_mm);
    expect(layer.cut_depth).toBe(f.depth_mm);
  });

  test("hostile: flown-eligible census feature without side-B layers refuses by name", async () => {
    const job = structuredClone(planned);
    const f = job.parts.find((p: Obj) => p.name === "P07_P07")
      .bottom_features[0];
    // Move the footprint off the side-A layer: a real
    // bottom pocket the plan never synthesised layers for.
    f.footprint_mm = [269.48, 61.06, 279.48, 65.06];
    writeJob(job);
    await expect(
      cmdToolpaths(ctx(), { job_dir: jobDir } as never),
    ).rejects.toMatchObject({ errorName: "side_b_plan_missing" });

    // An unrelated not-flown flag must not exempt it
    // (the base gate is global flag-text, RED here).
    const job2 = structuredClone(job);
    job2.flags.push(
      "[P01_P01] SIDE-B POCKET NOT FLOWN: unrelated feature",
    );
    writeJob(job2);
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
    const sideB = sim.sim.side_b_sim;
    expect(sideB.residual.gouge_mm3).toBe(0);
    expect(sideB.residual.failed_probes).toBe(0);
    expect(sideB.residual.features_checked).toBe(0);
    expect(
      sideB.failures.every((f: Obj) => !f.code.startsWith("side_b_")),
    ).toBe(true);
  }, 600_000);
});
