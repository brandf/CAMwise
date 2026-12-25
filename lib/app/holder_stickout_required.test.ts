// v428holder410regen — holder_collision 410 in the regen
// recipe (Round 6). M1 measurement + failing leg.
//
// Verify-first on base v4 c19455f7 (probe, TMPDIR=
// tmp-scratch, node_modules copied boundaryraster sibling,
// never bun install; bench read-only from camwise-v4):
// fresh eight_parts regen (cmdPlan test/eight_parts.step
// mode full, guides-fixture home, no config) -> guides ->
// toolpaths -> gcode (verified) -> simVerifyEnvelope:
// sim ok, gouge 0, failed probes 0, but holder_collision
// FAIL 412 = 410 stock_top + 2 clamp, min -9.53 (stock) /
// -1.19 (clamp (240,6), P06_P06__PROFILE_THRU EM6.35).
// Decomposition: NOT stale stored guides alone (stored
// bench eight_parts carries no holder stamps at all,
// pre-slice; clamps (130,6)...), and holder-aware guides
// placement works when toolpaths exist (re-running guides
// after toolpaths relocates to (245,6)..., clamp count 0,
// min_clamp +0.61) — the 410 stock-top hits remain either
// way. Root cause is a true collision under the stamped
// assumption: fresh plan stamps every tool the labelled
// default-unproven holder 19.05 dia / 25.4 stickout, but
// the stock top is 30 (tallest part P07 z_top 30, material
// null) and both chosen tools (EM6.35, EM3.17) fly tip
// z=0 (profile/drill thru), so the holder face rides at
// 25.4, 4.6 below the stock top, inside the stock
// footprint — every deep move strikes. No other bench job
// reaches it (stock tops container 12 / kookabus 21.8 /
// machined 14 / real_container_auto 9.5, all under the
// 25.4 default stickout). Stickout is an operator setup
// dimension, not a measured tool property, when its source
// is default-unproven: the plan must stamp the stickout
// the job requires (deepest tip depth below stock top +
// clearance) as the setup instruction, flagged by name,
// instead of assuming 25.4 and letting sim verify fail a
// correctly-planned job. A RECORDED stickout (crib/config)
// is never silently overridden — it stands, and sim keeps
// naming holder_collision (hostile leg).
//
// E2E LEG: eight_parts default plan -> guides ->
// toolpaths -> gcode verified -> sim ok, gouge 0, holder
// pass, collision_count 0, min clearance > 0; plan flag
// names the required stickout. Control: container (stock
// 12) default stickout byte-identical 25.4, no flag.
// Hostile: recorded config stickout 25.4 on eight_parts
// stands un-overridden with an insufficient-stickout flag.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test
//   lib/app/holder_stickout_required.test.ts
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

function ctx(configPath: string | null = null) {
  return { json: true, configPath, home, signal: null } as never;
}
function readJob(dir: string): Obj {
  return JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;
}
function chosenTools(job: Obj): Obj[] {
  return job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen).tools;
}

beforeAll(() => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "holder410regen-"));
  home = join(root, "home");
  mkdirSync(home, { recursive: true });
  for (const f of ["machine.json", "clamps.json"]) {
    copyFileSync(join(FIXTURE, f), join(home, f));
  }
});
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe("v428holder410regen eight_parts regen", () => {
  test("e2e: required stickout stamped, sim holder clean, gouge 0", async () => {
    const jobDir = join(root, "eight");
    await cmdPlan(ctx(), {
      step: join(REPO, "test", "eight_parts.step"),
      out: jobDir,
      mode: "full",
    } as never);
    let job = readJob(jobDir);
    // Stock top 30, deepest tip z=0: required stickout is
    // 30 + clearance, stamped on every default-unproven
    // tool, source label unchanged (still unproven — the
    // operator sets/verifies it, the flag says so).
    for (const t of chosenTools(job)) {
      expect(t.holder.length_mm, t.id).toBeGreaterThanOrEqual(32);
      expect(t.holder.sources.length_mm, t.id).toBe("default-unproven");
    }
    expect(
      job.flags.some((f: string) => f.includes("HOLDER STICKOUT REQUIRED")),
    ).toBe(true);

    await cmdGuides(ctx(), { job_dir: jobDir } as never);
    await cmdToolpaths(ctx(), { job_dir: jobDir } as never);
    await cmdGcode(ctx(), { job_dir: jobDir, post: "masso-mm" } as never);
    job = readJob(jobDir);
    expect(job.gcode[0].verified).toBe(true);
    expect(existsSync(join(jobDir, job.gcode[0].file))).toBe(true);

    const sim = simVerifyEnvelope(jobDir) as Obj;
    console.log(
      `holder410regen sim: ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
        `holder ${JSON.stringify(sim.holder_collision && {
          verdict: sim.holder_collision.verdict,
          count: sim.holder_collision.collision_count,
          min: sim.holder_collision.min_clearance_mm,
        })} error ${sim.error}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect(sim.holder_collision.verdict).toBe("pass");
    expect(sim.holder_collision.collision_count).toBe(0);
    expect(sim.holder_collision.min_clearance_mm).toBeGreaterThan(0);
    expect(sim.error).not.toBe("holder_collision");
  }, 600_000);

  test("control: shallow stock keeps default stickout, no flag", async () => {
    const jobDir = join(root, "container");
    await cmdPlan(ctx(), {
      step: join(REPO, "test", "container.step"),
      out: jobDir,
      mode: "full",
    } as never);
    const job = readJob(jobDir);
    for (const t of chosenTools(job)) {
      if (t.holder.sources.length_mm === "default-unproven") {
        expect(t.holder.length_mm, t.id).toBe(25.4);
      }
    }
    expect(
      job.flags.some((f: string) => f.includes("HOLDER STICKOUT")),
    ).toBe(false);
  }, 600_000);

  test("hostile: recorded short stickout stands, flagged insufficient", async () => {
    const cfgPath = join(root, "holder-config.json");
    writeFileSync(cfgPath, JSON.stringify({
      toolplan: { holder: { dia_mm: 19.05, length_mm: 25.4 } },
    }));
    const jobDir = join(root, "eight-recorded");
    await cmdPlan(ctx(cfgPath), {
      step: join(REPO, "test", "eight_parts.step"),
      out: jobDir,
      mode: "full",
    } as never);
    const job = readJob(jobDir);
    for (const t of chosenTools(job)) {
      expect(t.holder.length_mm, t.id).toBe(25.4);
      expect(t.holder.sources.length_mm, t.id).toBe("config");
    }
    expect(
      job.flags.some((f: string) => f.includes("HOLDER STICKOUT INSUFFICIENT")),
    ).toBe(true);
  }, 600_000);
});
