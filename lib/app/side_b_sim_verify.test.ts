// v428sidebsimverify (F2d side-B sim+verify) — M1 repro +
// failing e2e.
//
// Verify-first on base afd20bb4 (F2c landed): a two-sided
// job sim-verifies with check B as a NAMED RESIDUAL —
// sim.side_b_sim.verdict is "residual", validation is a
// stub expected_extra with zero volumes, and verified:true
// (G-code stamps) does not require the flipped stock to
// actually be the part. A misregistered flip (dowel hole
// offset in the datum), a side-B pocket deeper than the
// stock, or a through feature double-cut on side B all
// pass sim verify today as long as check A probes in the
// mirrored frame pass.
//
// E2E LEG (mandatory, Brandon Dec 23): synthetic two-sided
// job plan -> guides -> toolpaths -> gcode -> sim --verify
// clean with the cross-flip residual REPORTED (stock
// simulated across the flip: side A top cuts, mirrored
// frame, side B bottom cuts; residual vs the STEP-derived
// solid on both sides), side_b_sim verdict "pass" (never
// "residual"), validation a real check-B verdict, both
// G-code setups verified only after both sides verify.
// Hostile: misregistered flip (dowel offset / side-B
// centre offset) fails BY NAME side_b_misregistered with
// location; side-B pocket deeper than stock named
// side_b_pocket_deeper_than_stock; through feature flown
// on side B named side_b_double_cut; a side-B pocket cut
// too deep / too shallow named side_b_gouge /
// side_b_leftover with location; a boss-island bottom
// pocket flies on its outline and verifies (F2e), while
// the same pocket flown with its outline stripped
// (degenerate census) is named, never verified.
// Control: one-sided job carries no side_b_sim section
// and its validation carries no side-B note (byte-identical
// surface).
//
// v428basepinadjudicate (M1 measurement on base e8855336):
// the rect e2e leg fails sim_mismatch, global 318 gouge
// columns worst 3 mm, side_b_sim residual pass (201 probes,
// gouge/leftover 0), check-A probes 1874/0 failed. Gouge
// columns sit at ~(85-87, 68.2-68.6) h=0 F=3: P02's
// mirrored side-B profile tab strip (nesting default NEc/
// NEd rotates P02 90 deg, layout x109.535 w40 d50, mirrored
// top edge y68.175) superimposed in sheet coordinates with
// P01's side-A through-drill disc (centre 86.175,66.175
// r2.5, reaches y68.675). Different setups, different
// physical points (mirror images) — check A must verdict
// each setup in its own frame, never superimpose A cuts on
// B expectations. The hostile leg below guards the fix
// against blanket excuse: a same-setup (side-B) pocket
// shift still gouges by name.
//
// Run: bun test lib/app/side_b_sim_verify.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "../pipeline/kernel_teardown.ts";
import { cmdGcode, cmdGuides, cmdPlan, cmdSim, cmdToolpaths } from "./commands.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const FIXTURE = join(REPO, "lib", "pipeline", "testdata", "guides-fixture");

type Obj = Record<string, any>;

let kernel: Kernel;
const teardown = createKernelTeardown();
let home: string;
let twoSidedStep: string;
let bossStep: string;
let oneSidedStep: string;

beforeAll(async () => {
  kernel = await createKernel();
  mkdirSync(SCRATCH, { recursive: true });
  const root = mkdtempSync(join(SCRATCH, "sidebsim-"));
  home = join(root, "home");
  mkdirSync(home, { recursive: true });
  for (const f of ["machine.json", "clamps.json"]) {
    copyFileSync(join(FIXTURE, f), join(home, f));
  }
  const raw = kernel.raw;
  const box = (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number) =>
    raw.makeBoxFromCorners({ x: x1, y: y1, z: z1 }, { x: x2, y: y2, z: z2 });
  const cyl = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const cutAll = (p: any, cs: any[]) => {
    for (const c of cs) p = raw.getSubShapes(raw.cut(p, c), "solid")[0];
    return p;
  };
  // Same two-sided fixture as F2c: P01 80x60x12, bottom
  // pocket 30x30 depth 4, bottom blind drill D6 depth 5,
  // top pocket, through hole; P02 plain plate.
  const p01 = cutAll(box(-40, -30, 0, 40, 30, 12), [
    box(-20, -15, -1, 10, 15, 4),
    cyl(28, -18, -1, 3, 6),
    box(-30, 18, 9, -10, 26, 13),
    cyl(28, 18, -1, 2.5, 14),
  ]);
  const second = box(60, -20, 0, 110, 20, 12);
  twoSidedStep = join(root, "two_sided.step");
  writeFileSync(twoSidedStep, raw.exportStep(raw.makeCompound([p01, second])));
  const frame = raw.getSubShapes(
    raw.cut(box(-20, -15, -1, 20, 15, 4), box(-6, -5, -1, 6, 5, 4)),
    "solid",
  )[0]!;
  const bossPlate = cutAll(box(-40, -30, 0, 40, 30, 12), [frame]);
  bossStep = join(root, "boss.step");
  writeFileSync(bossStep, raw.exportStep(raw.makeCompound([bossPlate, second])));
  const plainPlate = box(-40, -30, 0, 40, 30, 12);
  oneSidedStep = join(root, "one_sided.step");
  writeFileSync(oneSidedStep, raw.exportStep(raw.makeCompound([plainPlate, second])));
}, 60_000);

afterAll(() => {
  teardown.dispose(kernel);
});

function ctx() {
  return { json: true, configPath: null, home, signal: null };
}

async function planGuidesToolpaths(step: string, name: string): Promise<string> {
  const out = join(mkdtempSync(join(SCRATCH, `sidebsim-${name}-`)), "job");
  await teardown.track(cmdPlan(ctx(), { step, out, material: "220x120x12" }));
  await cmdGuides(ctx(), { job_dir: out });
  await cmdToolpaths(ctx(), { job_dir: out });
  return out;
}

function readJob(dir: string): Obj {
  return JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;
}

function writeJob(dir: string, job: Obj): void {
  const blob = JSON.stringify(job);
  writeFileSync(join(dir, "job.json"), blob);
  writeFileSync(join(dir, "manifest.json"), blob);
}

describe("v428sidebsimverify side-B sim+verify (F2d)", () => {
  test("e2e two-sided: cross-flip sim verify clean, residual reported, both setups verified", async () => {
    const dir = await planGuidesToolpaths(twoSidedStep, "two");
    await cmdGcode(ctx(), { job_dir: dir, post: "masso-mm" });
    // Cross-frame precondition (v428basepinadjudicate):
    // nesting rotates P02 90 deg so its mirrored side-B tab
    // strip overlaps P01's side-A through-drill disc in
    // sheet coordinates — the verdict must still be clean.
    const planned = readJob(dir);
    expect(planned.nesting?.chosen).toBe("true_shape");
    expect(planned.layout[1].rotate_z_deg).toBe(90);
    const body = simVerifyEnvelope(dir) as Obj;
    expect(body.global.gouge_columns).toBe(0);
    expect(body.ok).toBe(true);
    expect(body.error).toBeNull();
    expect(body.verified).toBe(true);
    // Check B really ran across the flip — no residual stub.
    expect(body.sim.side_b_sim).toBeDefined();
    expect(body.sim.side_b_sim.verdict).toBe("pass");
    expect(body.sim.side_b_sim.failures).toEqual([]);
    const residual = body.sim.side_b_sim.residual;
    expect(residual).toBeDefined();
    expect(residual.features_checked).toBeGreaterThanOrEqual(2);
    expect(residual.probes).toBeGreaterThan(0);
    expect(residual.failed_probes).toBe(0);
    expect(residual.gouge_mm3).toBeLessThanOrEqual(1);
    expect(residual.leftover_mm3).toBeLessThanOrEqual(1);
    expect(body.validation.verdict).not.toBe("fail");
    expect(JSON.stringify(body.validation)).toContain("side-B");
    expect(JSON.stringify(body.validation)).not.toContain("not run");
    // cmdSim publishes the pass; G-code both setups verified.
    await cmdSim(ctx(), { job_dir: dir, verify: true });
    let job = readJob(dir);
    expect(job.sim.side_b_sim.verdict).toBe("pass");
    expect(job.sim.toolpaths_sha256).toMatch(/^[0-9a-f]{64}$/);
    await cmdGcode(ctx(), { job_dir: dir, post: "masso-mm" });
    job = readJob(dir);
    expect(job.gcode).toHaveLength(2);
    expect(job.gcode.every((g: Obj) => g.verified === true)).toBe(true);
  }, 300_000);

  test("hostile: misregistered flip fails by name with location", async () => {
    const dir = await planGuidesToolpaths(twoSidedStep, "misreg");
    const base = readJob(dir);

    // Dowel offset: one registration hole shifted 2 mm —
    // the pair no longer mirrors onto the pins.
    let job = structuredClone(base);
    job.flip_registration.sheets[0].registration_holes[0].x_mm += 2;
    writeJob(dir, job);
    let body = simVerifyEnvelope(dir) as Obj;
    expect(body.verified).not.toBe(true);
    expect(body.error).toBe("side_b_misregistered");
    expect(body.sim.side_b_sim.verdict).toBe("fail");
    expect(body.sim.side_b_sim.failures[0].code).toBe("side_b_misregistered");
    expect(typeof body.sim.side_b_sim.failures[0].x_mm).toBe("number");
    await expect(cmdSim(ctx(), { job_dir: dir, verify: true })).rejects.toMatchObject({
      errorName: "side_b_misregistered",
    });

    // Side-B centre offset: the mapped feature no longer
    // mirrors its side-A centre through the datum.
    job = structuredClone(base);
    const feat = job.flip_registration.sheets[0].bottom_features.find(
      (f: Obj) => f.type === "pocket",
    );
    feat.side_b_centre_mm = [feat.side_b_centre_mm[0] + 1.5, feat.side_b_centre_mm[1]];
    writeJob(dir, job);
    body = simVerifyEnvelope(dir) as Obj;
    expect(body.error).toBe("side_b_misregistered");
    expect(body.sim.side_b_sim.failures[0].message).toContain("side-B");
  }, 300_000);

  test("hostile: deeper-than-stock pocket and through double-cut named", async () => {
    const dir = await planGuidesToolpaths(twoSidedStep, "deep");
    const base = readJob(dir);

    let job = structuredClone(base);
    const pocket = job.parts[0].bottom_features.find((f: Obj) => f.type === "pocket");
    pocket.depth_mm = 13;
    pocket.floor_z_mm = 13;
    writeJob(dir, job);
    let body = simVerifyEnvelope(dir) as Obj;
    expect(body.verified).not.toBe(true);
    expect(body.error).toBe("side_b_pocket_deeper_than_stock");
    expect(body.sim.side_b_sim.failures[0].code).toBe(
      "side_b_pocket_deeper_than_stock",
    );

    job = structuredClone(base);
    const drill = job.parts[0].bottom_features.find((f: Obj) => f.type === "drill");
    drill.depth_mm = 12;
    drill.floor_z_mm = 12;
    writeJob(dir, job);
    body = simVerifyEnvelope(dir) as Obj;
    expect(body.error).toBe("side_b_double_cut");
    expect(body.sim.side_b_sim.failures[0].code).toBe("side_b_double_cut");
  }, 300_000);

  test("hostile: side-B pocket gouge and leftover named with location", async () => {
    const dir = await planGuidesToolpaths(twoSidedStep, "gouge");
    const base = readJob(dir);
    const pocketLayer = base.toolpaths.operations.find(
      (o: Obj) => o.side === "B" && o.operation === "pocket",
    ).layer;

    // Cut 1 mm too deep in the flipped frame (floor 8 -> 7):
    // material the part solid keeps is removed — gouge.
    let job = structuredClone(base);
    for (const op of job.toolpaths.operations) {
      if (op.layer !== pocketLayer) continue;
      op.z_bottom_mm = 7;
      for (const m of op.moves) if (m.z < 8.001 && m.z > 0) m.z = Math.max(7, m.z - 1);
    }
    writeJob(dir, job);
    let body = simVerifyEnvelope(dir) as Obj;
    expect(body.verified).not.toBe(true);
    expect(body.error).toBe("side_b_gouge");
    expect(body.sim.side_b_sim.failures[0].code).toBe("side_b_gouge");
    expect(typeof body.sim.side_b_sim.failures[0].x_mm).toBe("number");
    expect(typeof body.sim.side_b_sim.failures[0].y_mm).toBe("number");

    // Cut 1 mm too shallow (floor 8 -> 9): pocket material
    // remains — leftover.
    job = structuredClone(base);
    for (const op of job.toolpaths.operations) {
      if (op.layer !== pocketLayer) continue;
      op.z_bottom_mm = 9;
      for (const m of op.moves) if (m.z < 8.001 && m.z > 0) m.z = m.z + 1;
    }
    writeJob(dir, job);
    body = simVerifyEnvelope(dir) as Obj;
    expect(body.error).toBe("side_b_leftover");
    expect(body.sim.side_b_sim.failures[0].code).toBe("side_b_leftover");
    expect(typeof body.sim.side_b_sim.failures[0].x_mm).toBe("number");
  }, 300_000);

  test("boss-island bottom pocket: outline flown verifies; stripped outline degenerate, never verified (F2e)", async () => {
    const dir = await planGuidesToolpaths(bossStep, "boss");
    let body = simVerifyEnvelope(dir) as Obj;
    expect(body.verified).toBe(true);
    expect(body.sim.side_b_sim.verdict).toBe("pass");
    expect(body.sim.side_b_sim.residual.failed_probes).toBe(0);
    expect(body.sim.side_b_sim.residual.gouge_mm3).toBeLessThanOrEqual(1);
    // Legacy/degenerate census: outline stripped but the
    // side-B pocket still flown — named degenerate.
    const job = readJob(dir);
    for (const f of job.parts[0].bottom_features) delete f.outline_mm;
    for (const l of job.layers) delete l.outline_mm;
    writeJob(dir, job);
    body = simVerifyEnvelope(dir) as Obj;
    expect(body.verified).not.toBe(true);
    expect(body.error).toBe("side_b_outline_degenerate");
    expect(body.sim.side_b_sim.verdict).toBe("fail");
    await expect(cmdSim(ctx(), { job_dir: dir, verify: true })).rejects.toMatchObject({
      errorName: "side_b_outline_degenerate",
    });
    const after = readJob(dir);
    expect(after.sim?.toolpaths_sha256 ?? null).toBeNull();
    expect(body.sim.side_b_sim.failures[0].code).toBe("side_b_outline_degenerate");
  }, 300_000);

  test("hostile: same-setup side-B pocket shift still gouges by name (no blanket cross-frame excuse)", async () => {
    const dir = await planGuidesToolpaths(twoSidedStep, "bshift");
    const job = readJob(dir);
    // Shift P01's side-B pocket program 2 mm in +x (side-B
    // frame): the pocket now cuts outside its mirrored
    // footprint where F expects uncut stock — a real
    // same-setup gouge the per-setup verdict must keep
    // naming. (A profile shift is not used: profile F
    // kerf follows the moves by design, check B names it.)
    let shifted = 0;
    for (const op of job.toolpaths.operations) {
      if (op.side !== "B" || op.layer !== "P01_P01__SIDE_B_POCKET_D4.00") continue;
      for (const m of op.moves) { m.x += 2; shifted++; }
    }
    expect(shifted).toBeGreaterThan(0);
    writeJob(dir, job);
    const body = simVerifyEnvelope(dir) as Obj;
    expect(body.ok).toBe(false);
    expect(body.verified).not.toBe(true);
    // Check-A gouge columns are the assertion; the named
    // error may be the side-B code (side_b_leftover /
    // stock_oopsie) which takes precedence in the envelope
    // when both fail.
    expect(body.global.gouge_columns).toBeGreaterThan(0);
    expect(body.error).toMatch(/sim_mismatch|stock_oopsie|side_b_/);
  }, 300_000);

  test("one-sided control: no side-B surface, verify unchanged", async () => {
    const dir = await planGuidesToolpaths(oneSidedStep, "one");
    const body = simVerifyEnvelope(dir) as Obj;
    expect(body.ok).toBe(true);
    expect(body.error).toBeNull();
    expect(body.sim.side_b_sim).toBeUndefined();
    expect(JSON.stringify(body.validation)).not.toContain("side-B");
    await cmdSim(ctx(), { job_dir: dir, verify: true });
    const job = readJob(dir);
    expect(job.sim.side_b_sim).toBeUndefined();
    expect(job.sim.toolpaths_sha256).toMatch(/^[0-9a-f]{64}$/);
  }, 300_000);
});
