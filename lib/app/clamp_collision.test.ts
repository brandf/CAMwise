// v428clampcollision (COa clamp collision check in sim verify)
// — M1 repro + failing e2e.
//
// Verify-first on base 164291b0 (probe, tmp-scratch): the guided
// bench job real_container_auto scratch-copied with clamp[0]
// relocated from (125, 84) onto a flown profile point
// (31.263, 21.682, z 6.5, move 157, P01_P01__PROFILE_THRU)
// passes sim verify's stock check (ok, 6617 probes, 0 gouge)
// and cmdSim fails only on the pre-existing Check B
// stock_extra_above — nothing names the clamp sitting in the
// profile path, although the tool cylinder (EM6.35) would drive
// straight through the clamp box as drawn. Worse, measured on
// the stored bench guides: container's clamp at (70, 84) sits
// over the P01 pocket interior (first cylinder collision move
// 170, helical pocket arc, min clearance -6.355 mm) and eight_parts' clamp
// at (130, 6) overlaps the P03 profile lead-in plunge (move
// 636, clearance -3.024 mm) — guides clear clamp rects against
// cut LOOPS, not against the flown toolpath, so those are true
// positives a verify check must name, not false positives to
// tune away. machined/kookabus/real_container_auto guides clear
// the cylinder check (min clearance 8.65 / 5.00 / 2.50 mm).
//
// E2E LEG (mandatory, Brandon Dec 23): scratch-copy the guided
// bench job (fixture read-only, sim/ excluded), relocate one
// clamp into the flown profile path in job state, run sim
// verify end-to-end -> named clamp_collision failure (clamp id
// + move index + layer, verified:false, cmdSim throws
// clamp_collision and stamps no fingerprint); restore the clamp
// -> verify passes the clamp check with the bench pins exact
// (6617 probes, 0 failed, 0 gouge, 14 boundary columns).
// No-clamp control: no clamp_collision / verified keys at all
// (byte-identical verify surface).
//
// Run: bun test lib/app/clamp_collision.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { cmdSim } from "./commands.ts";
import type { CmdCtx } from "./commands.ts";
import { CamwiseError } from "../model/errors.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";
import { canonicalJsonBytes } from "./assemble.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const FIXTURE = join(REPO, "docs-v4", "bench", "runs", "jobs", "real_container_auto");

type Obj = Record<string, any>;

let root = "";

function freshCopy(mutate?: (job: Obj) => void): string {
  if (!root) {
    mkdirSync(SCRATCH, { recursive: true });
    root = mkdtempSync(join(SCRATCH, "clampcollision-"));
  }
  const dir = mkdtempSync(join(root, "job-"));
  cpSync(FIXTURE, dir, {
    recursive: true,
    filter: (src) => !src.endsWith(`${join("real_container_auto", "sim")}`) &&
      !src.includes(`${join("real_container_auto", "sim")}/`),
  });
  if (mutate) {
    const job = JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;
    mutate(job);
    const blob = canonicalJsonBytes(job);
    writeFileSync(join(dir, "job.json"), blob, "utf-8");
    writeFileSync(join(dir, "manifest.json"), blob, "utf-8");
  }
  return dir;
}

/** First flown profile point below the stock top, with its
 * global move index and layer — the relocation target. */
function profilePoint(job: Obj): { index: number; layer: string; x: number; y: number } {
  const top = job.sim.stock.top_mm as number;
  let index = -1;
  for (const op of job.toolpaths.operations) {
    for (const m of op.moves) {
      index++;
      if (op.operation === "profile" && m.t !== "rapid" && m.z < top) {
        return { index, layer: op.layer, x: m.x, y: m.y };
      }
    }
  }
  throw new Error("no flown profile point on the bench job");
}

function relocateClampIntoProfile(job: Obj): { index: number; layer: string; clampId: string } {
  const pt = profilePoint(job);
  const clamp = job.workholding.clamps[0];
  clamp.x_mm = pt.x;
  clamp.y_mm = pt.y;
  return { index: pt.index, layer: pt.layer, clampId: clamp.clamp_id };
}

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe("clamp collision in sim verify (guided bench job)", () => {
  test("clamp relocated into the flown profile path fails by name", () => {
    if (!existsSync(join(FIXTURE, "job.json"))) {
      console.log("bench real_container_auto job not present — skipping the clamp-collision e2e");
      return;
    }
    let target!: { index: number; layer: string; clampId: string };
    const dir = freshCopy((job) => { target = relocateClampIntoProfile(job); });
    const body = simVerifyEnvelope(dir) as Obj;
    // Stock still matches — the failure is the clamp, named.
    expect(body.ok).toBe(true);
    expect(body.verified).toBe(false);
    expect(body.error).toBe("clamp_collision");
    const cc = body.clamp_collision as Obj;
    expect(cc.verdict).toBe("fail");
    expect(cc.clamps_checked).toBe(2);
    expect(cc.collision_count).toBeGreaterThan(0);
    expect(cc.min_clearance_mm).toBeLessThan(0);
    const first = cc.collisions[0] as Obj;
    expect(first.clamp_id).toBe(target.clampId);
    expect(typeof first.move_index).toBe("number");
    expect(typeof first.layer).toBe("string");
    expect(body.message).toContain("clamp_collision");
    expect(body.message).toContain(target.clampId);
    // Pins unchanged: the toolpaths did not move, only the clamp.
    expect(body.counts).toEqual({ probes: 6617, failed_probes: 0 });
    expect(body.global.gouge_columns).toBe(0);
    expect(body.global.boundary_columns).toBe(14);
  }, 300_000);

  test("cmdSim throws clamp_collision and stamps no fingerprint", async () => {
    if (!existsSync(join(FIXTURE, "job.json"))) {
      console.log("bench real_container_auto job not present — skipping the clamp-collision e2e");
      return;
    }
    let target!: { index: number; layer: string; clampId: string };
    const dir = freshCopy((job) => { target = relocateClampIntoProfile(job); });
    const ctx: CmdCtx = { json: true, configPath: null, home: join(root, "home"), signal: null };
    let thrown: unknown = null;
    try {
      await cmdSim(ctx, { job_dir: dir, verify: true });
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(CamwiseError);
    const err = thrown as CamwiseError;
    expect(String(err.errorName)).toBe("clamp_collision");
    expect(err.message).toContain(target.clampId);
    expect(err.message).toMatch(/move \d+/);
    // Published diagnosis, no gate-opening fingerprint.
    const job = JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;
    expect(job.clamp_collision.verdict).toBe("fail");
    expect(job.clamp_collision.collisions[0].clamp_id).toBe(target.clampId);
    expect(job.sim.toolpaths_sha256).toBeUndefined();
  }, 300_000);

  test("restored clamp passes the clamp check, pins exact", () => {
    if (!existsSync(join(FIXTURE, "job.json"))) {
      console.log("bench real_container_auto job not present — skipping the clamp-collision e2e");
      return;
    }
    const dir = freshCopy();
    const body = simVerifyEnvelope(dir) as Obj;
    expect(body.ok).toBe(true);
    const cc = body.clamp_collision as Obj;
    expect(cc.verdict).toBe("pass");
    expect(cc.clamps_checked).toBe(2);
    expect(cc.collision_count).toBe(0);
    expect(cc.collisions).toEqual([]);
    // Measured cylinder clearance of the stored guides: 2.50 mm.
    expect(cc.min_clearance_mm).toBeGreaterThan(2);
    expect(cc.min_clearance_mm).toBeLessThan(3);
    expect(body.counts).toEqual({ probes: 6617, failed_probes: 0 });
    expect(body.global.gouge_columns).toBe(0);
    expect(body.global.boundary_columns).toBe(14);
  }, 300_000);

  test("no-clamp job carries no clamp keys (byte-identical surface)", () => {
    if (!existsSync(join(FIXTURE, "job.json"))) {
      console.log("bench real_container_auto job not present — skipping the clamp-collision e2e");
      return;
    }
    const dir = freshCopy((job) => { job.workholding = null; });
    const body = simVerifyEnvelope(dir) as Obj;
    expect(body.ok).toBe(true);
    expect("clamp_collision" in body).toBe(false);
    expect("verified" in body).toBe(false);
    expect(body.counts).toEqual({ probes: 6617, failed_probes: 0 });
  }, 300_000);
});
