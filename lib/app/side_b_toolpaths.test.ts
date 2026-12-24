// v428sidebtoolpaths (F2c side-B toolpaths) — M1 repro +
// failing e2e.
//
// Verify-first on base a0f8a737 (probe, tmp-scratch): a
// two-part job whose P01 plate (80x60x12) carries a bottom
// pocket (30x30, depth 4), a bottom blind drill (D6, depth
// 5), a top pocket and a through hole plans/guides/
// toolpaths/gcode cleanly and F2b's flip datum is ready —
// but the bottom features are NOT cut: no side-B plan
// layers, no side-B operations, the outer PROFILE_THRU
// flies on side A (releasing the part before the flip, so
// it can never register for side B), the registration holes
// are an instruction only (no drill operation), and one
// G-code file posts the single setup. The flip instruction
// itself says "No side-B toolpaths are emitted yet (F2c)".
//
// E2E LEG (mandatory, Brandon Dec 23): synthetic two-sided
// job through the real handlers plan -> guides ->
// toolpaths -> gcode -> sim --verify. Side-B pocket/drill
// fly in the flipped frame (pocket centre mirrors EXACTLY),
// registration holes drill on side A, profile-last across
// BOTH setups (outer profile is the last work, on side B,
// tabs riding the side-B profile), through hole cut once
// on side A only, G-code posts one file per setup
// (side-a / side-b) with a setup packet beside each, sim
// verify passes with the side-B residual named (the
// heightfield sim cannot represent flipped stock — check A
// probes + clamp check run per setup, check B is the named
// residual, never a silent pass).
//
// Hostile: a bottom feature whose mirrored footprint
// collides with a dowel hole, or crosses the fence datum
// edge, refuses by name at toolpaths (no silent overlap);
// a censused "bottom drill" that actually reaches the top
// face is a through feature and refuses instead of
// double-cutting; a non-rectangular bottom pocket (boss
// island) flies on its census outline (F2e,
// v428sidebnonrect), clearing around the island — never
// cut as its bbox.
// Control: a one-sided job carries no side fields, no
// side-B guide layer, and the historical single G-code
// file name (byte-identical surface).
//
// Run: bun test lib/app/side_b_toolpaths.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "../pipeline/kernel_teardown.ts";
import { cmdGcode, cmdGuides, cmdPlan, cmdSim, cmdToolpaths } from "./commands.ts";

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
  const root = mkdtempSync(join(SCRATCH, "sideb-"));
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
  // P01: 80x60x12 plate — bottom pocket (-20,-15)..(10,15)
  // depth 4 (rectangular floor, area == bbox), bottom blind
  // drill D6 depth 5 at (28,-18), top pocket, through hole
  // D5 at (28,18). P02: plain plate (its profile must also
  // defer to side B — the sheet flips whole).
  const p01 = cutAll(box(-40, -30, 0, 40, 30, 12), [
    box(-20, -15, -1, 10, 15, 4),
    cyl(28, -18, -1, 3, 6),
    box(-30, 18, 9, -10, 26, 13),
    cyl(28, 18, -1, 2.5, 14),
  ]);
  const second = box(60, -20, 0, 110, 20, 12);
  twoSidedStep = join(root, "two_sided.step");
  writeFileSync(twoSidedStep, raw.exportStep(raw.makeCompound([p01, second])));
  // Boss island inside a bottom pocket: floor area (1080)
  // < bbox area (1200) — F2e flies it on the census
  // outline (outer + island inner), never bbox-cut.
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

async function planGuides(step: string, name: string): Promise<string> {
  const out = join(mkdtempSync(join(SCRATCH, `sideb-${name}-`)), "job");
  await teardown.track(cmdPlan(ctx(), { step, out, material: "220x120x12" }));
  await cmdGuides(ctx(), { job_dir: out });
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

function chosenPlan(job: Obj): Obj {
  return job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen);
}

/** Centre of an operation's cutting moves (feed/arc below
 * clearance) — the pocket/profile centre the flip frame
 * must mirror exactly. */
function cutCentre(op: Obj, clearance: number): [number, number] {
  const pts = op.moves.filter((m: Obj) => m.t !== "rapid" && m.z < clearance - 0.001);
  const xs = pts.map((m: Obj) => m.x);
  const ys = pts.map((m: Obj) => m.y);
  const r3 = (n: number) => Math.round(n * 1000) / 1000;
  return [r3((Math.min(...xs) + Math.max(...xs)) / 2), r3((Math.min(...ys) + Math.max(...ys)) / 2)];
}

describe("v428sidebtoolpaths side-B toolpaths (F2c)", () => {
  test("e2e two-sided: plan+toolpaths both setups, profile last on B, gcode per setup, sim verify across flip", async () => {
    const dir = await planGuides(twoSidedStep, "two");
    let job = readJob(dir);
    const flip = job.flip_registration;
    expect(flip.status).toBe("ready");
    const sheet = flip.sheets[0];
    const pocketFeat = sheet.bottom_features.find((f: Obj) => f.type === "pocket");
    const drillFeat = sheet.bottom_features.find((f: Obj) => f.type === "drill");
    expect(pocketFeat).toBeDefined();
    expect(drillFeat).toBeDefined();

    // Plan: registration + side-B layers in the chosen plan,
    // profile layers side B and last, tabs on the profile.
    const plan = chosenPlan(job);
    const planLayers: Obj[] = plan.layers;
    const regLayer = planLayers.find((l) => l.layer.includes("REGISTRATION"));
    expect(regLayer).toBeDefined();
    expect(regLayer!.side).toBe("A");
    const bPocket = planLayers.find((l) => l.layer.includes("SIDE_B") && l.operation === "pocket");
    const bDrill = planLayers.find((l) => l.layer.includes("SIDE_B") && l.operation === "drill");
    expect(bPocket).toBeDefined();
    expect(bDrill).toBeDefined();
    expect(bPocket!.side).toBe("B");
    expect(bDrill!.side).toBe("B");
    expect(bPocket!.seconds).toBeGreaterThan(0);
    const profileLayers = planLayers.filter((l) => l.operation === "profile");
    expect(profileLayers.length).toBeGreaterThan(0);
    for (const l of profileLayers) {
      expect(l.side).toBe("B");
      expect(l.tabs).not.toBeNull();
    }
    // Profile-last across both sides: every profile layer
    // sits after every non-profile layer in plan order.
    const lastNonProfile = Math.max(
      ...planLayers.map((l, i) => (l.operation === "profile" ? -1 : i)),
    );
    const firstProfile = Math.min(
      ...planLayers.map((l, i) => (l.operation === "profile" ? i : Infinity)),
    );
    expect(firstProfile).toBeGreaterThan(lastNonProfile);
    // Job layers carry the synthetic records (side-tagged).
    const jobLayers: Obj[] = job.layers;
    expect(jobLayers.find((l) => l.layer === bPocket!.layer)?.side).toBe("bottom");
    expect(jobLayers.find((l) => l.layer === regLayer!.layer)).toBeDefined();

    // Guides: side-B program in report + DXF guide layer.
    const report = readFileSync(join(dir, "report.md"), "utf-8");
    expect(report).toContain("Side-B program");
    expect(report).toContain("profile last");
    const dxf = readFileSync(join(dir, "two_sided.dxf"), "utf-8");
    expect(dxf).toContain("GUIDE_SIDE_B");
    expect(sheet.flip_instruction).not.toContain("No side-B toolpaths");

    await cmdToolpaths(ctx(), { job_dir: dir });
    job = readJob(dir);
    const ops: Obj[] = job.toolpaths.operations;
    const clearance = job.toolpaths.clearance_z_mm;
    // Every operation is side-tagged; A work precedes B work.
    expect(ops.every((o) => o.side === "A" || o.side === "B")).toBe(true);
    const sides = ops.map((o) => o.side);
    expect(sides.join("")).toMatch(/^A+B+$/);
    // Registration holes drill on side A at the datum pair.
    const regOps = ops.filter((o) => o.layer === regLayer!.layer);
    expect(regOps).toHaveLength(1);
    expect(regOps[0].side).toBe("A");
    for (const h of sheet.registration_holes) {
      const hit = regOps[0].moves.some(
        (m: Obj) => Math.abs(m.x - h.x_mm) < 3.01 && Math.abs(m.y - h.y_mm) < 3.01 && m.z <= 0.001,
      );
      expect(hit).toBe(true);
    }
    // Side-B pocket centre mirrors EXACTLY; floor at
    // thickness - depth in the flipped frame.
    const pocketOps = ops.filter((o) => o.layer === bPocket!.layer);
    expect(pocketOps.length).toBeGreaterThan(0);
    expect(pocketOps.every((o) => o.side === "B")).toBe(true);
    expect(cutCentre(pocketOps[pocketOps.length - 1], clearance)).toEqual(
      pocketFeat.side_b_centre_mm,
    );
    expect(pocketOps[0].z_top_mm).toBe(12);
    expect(pocketOps[0].z_bottom_mm).toBe(8);
    // Side-B drill at the mirrored centre, depth 5.
    const drillOps = ops.filter((o) => o.layer === bDrill!.layer);
    expect(drillOps).toHaveLength(1);
    expect(drillOps[0].side).toBe("B");
    expect(drillOps[0].z_bottom_mm).toBe(7);
    const drillHit = drillOps[0].moves.some(
      (m: Obj) =>
        Math.abs(m.x - drillFeat.side_b_centre_mm[0]) < 3.01 &&
        Math.abs(m.y - drillFeat.side_b_centre_mm[1]) < 3.01 &&
        m.z <= 7.001,
    );
    expect(drillHit).toBe(true);
    // Profile last, on side B, tabs riding it; the through
    // hole is cut once, on side A only (never double-cut).
    const profileOps = ops.filter((o) => o.operation === "profile");
    expect(profileOps.every((o) => o.side === "B")).toBe(true);
    expect(ops.slice(ops.length - profileOps.length)).toEqual(profileOps);
    expect(profileOps.some((o) => o.tabs !== null)).toBe(true);
    const thruOps = ops.filter((o) => o.layer.includes("DRILL") && o.layer.includes("THRU"));
    expect(thruOps).toHaveLength(1);
    expect(thruOps[0].side).toBe("A");

    // G-code: one file per setup, stamps side-tagged, a
    // setup packet beside each naming its setup.
    await cmdGcode(ctx(), { job_dir: dir, post: "masso-mm" });
    job = readJob(dir);
    expect(job.gcode).toHaveLength(2);
    const bySide = Object.fromEntries(job.gcode.map((g: Obj) => [g.side, g]));
    expect(bySide.A.file).toContain("side-a");
    expect(bySide.B.file).toContain("side-b");
    expect(bySide.A.verified).toBe(true);
    expect(bySide.B.verified).toBe(true);
    for (const side of ["A", "B"]) {
      const stem = bySide[side].file.replace(/\.[^/.]+$/, "");
      expect(existsSync(join(dir, bySide[side].file))).toBe(true);
      const packet = JSON.parse(readFileSync(join(dir, `${stem}.setup.json`), "utf-8")) as Obj;
      expect(packet.gcode.map((g: Obj) => g.side).sort()).toEqual(["A", "B"]);
      expect(packet.layers_in_order.some((l: Obj) => l.side === "B")).toBe(true);
      const md = readFileSync(join(dir, `${stem}.setup.md`), "utf-8");
      expect(md).toContain("Side-B program");
    }
    // Side-B file carries the mirrored pocket centre region;
    // side-A file does not cut the profile.
    const bText = readFileSync(join(dir, bySide.B.file), "utf-8");
    const bXs = [...bText.matchAll(/X(-?[\d.]+)/g)].map((m) => Number(m[1]));
    const cx = pocketFeat.side_b_centre_mm[0];
    // Pocket wall moves bracket the mirrored centre.
    expect(bXs.some((x) => x > cx - 15 && x < cx - 10)).toBe(true);
    expect(bXs.some((x) => x > cx + 10 && x < cx + 15)).toBe(true);

    // Sim verify: passes across the flip (F2d) — side_b_sim
    // verdict "pass" with the cross-flip residual reported,
    // check B a real verdict both sides (never the pre-F2d
    // named residual, never a silent pass).
    await cmdSim(ctx(), { job_dir: dir, verify: true });
    job = readJob(dir);
    expect(job.sim.side_b_sim).toBeDefined();
    expect(job.sim.side_b_sim.verdict).toBe("pass");
    expect(job.sim.side_b_sim.residual.features_checked).toBeGreaterThanOrEqual(2);
    expect(job.sim.side_b_sim.residual.failed_probes).toBe(0);
    expect(job.sim.side_b_sim.reason).toContain("side-B");
    expect(job.validation.verdict).not.toBe("fail");
    expect(JSON.stringify(job.validation)).toContain("side-B");
    if (job.clamp_collision) expect(job.clamp_collision.verdict).toBe("pass");
  }, 240_000);

  test("hostile: dowel collision / fence crossing / through feature refuse by name", async () => {
    const dir = await planGuides(twoSidedStep, "hostile");
    const base = readJob(dir);
    const sheet = base.flip_registration.sheets[0];
    const [w] = sheet.sheet_mm;
    const hole = sheet.registration_holes[0];

    // Mirrored footprint covering a dowel hole: census
    // footprint whose mirror is a 20x20 square on the hole.
    let job = structuredClone(base);
    const pocket = job.parts[0].bottom_features.find((f: Obj) => f.type === "pocket");
    pocket.footprint_mm = [w - (hole.x_mm + 6), hole.y_mm - 6, w - (hole.x_mm - 6), hole.y_mm + 6];
    pocket.area_mm2 = 144;
    writeJob(dir, job);
    await expect(cmdToolpaths(ctx(), { job_dir: dir })).rejects.toMatchObject({
      errorName: "side_b_feature_collides_dowel",
    });

    // Footprint crossing the fence datum edge (y = 0).
    job = structuredClone(base);
    const pocket2 = job.parts[0].bottom_features.find((f: Obj) => f.type === "pocket");
    pocket2.footprint_mm = [40, -5, 70, 25];
    pocket2.area_mm2 = 900;
    writeJob(dir, job);
    await expect(cmdToolpaths(ctx(), { job_dir: dir })).rejects.toMatchObject({
      errorName: "side_b_feature_collides_fence",
    });

    // A censused bottom drill reaching the top face is a
    // through feature — refuse, never double-cut.
    job = structuredClone(base);
    const drill = job.parts[0].bottom_features.find((f: Obj) => f.type === "drill");
    drill.depth_mm = 12;
    drill.floor_z_mm = 12;
    writeJob(dir, job);
    await expect(cmdToolpaths(ctx(), { job_dir: dir })).rejects.toMatchObject({
      errorName: "side_b_through_feature",
    });
  }, 180_000);

  test("non-rectangular bottom pocket (boss island): flown on outline around island (F2e)", async () => {
    const dir = await planGuides(bossStep, "boss");
    let job = readJob(dir);
    expect(job.flags.join("\n")).not.toContain("SIDE-B POCKET NOT FLOWN");
    const plan = chosenPlan(job);
    const bPocket = plan.layers.find(
      (l: Obj) => l.layer.includes("SIDE_B") && l.operation === "pocket",
    );
    expect(bPocket).toBeDefined();
    expect(bPocket!.side).toBe("B");
    expect(
      plan.layers.filter((l: Obj) => l.operation === "profile").every((l: Obj) => l.side === "B"),
    ).toBe(true);
    const census = job.parts[0].bottom_features.find((f: Obj) => f.type === "pocket");
    expect(census.outline_mm.inners).toHaveLength(1);
    await cmdToolpaths(ctx(), { job_dir: dir });
    job = readJob(dir);
    const ops = job.toolpaths.operations.filter(
      (o: Obj) => o.layer === bPocket!.layer,
    );
    expect(ops.length).toBeGreaterThan(0);
    expect(ops.every((o: Obj) => o.side === "B")).toBe(true);
    // No cutting move inside the mirrored boss island
    // (inset 1 mm): the outline, not the bbox, was cut.
    const sheet = job.flip_registration.sheets[0];
    const [W, H] = sheet.sheet_mm;
    const inner = census.outline_mm.inners[0];
    const xs = inner.map((p: number[]) => p[0]);
    const ys = inner.map((p: number[]) => p[1]);
    const mirrorX = (x: number) => (sheet.frame.axis === "vertical" ? W - x : x);
    const mirrorY = (y: number) => (sheet.frame.axis === "vertical" ? y : H - y);
    const ix = [mirrorX(Math.min(...xs)), mirrorX(Math.max(...xs))].sort((a, b) => a - b);
    const iy = [mirrorY(Math.min(...ys)), mirrorY(Math.max(...ys))].sort((a, b) => a - b);
    const clearance = job.toolpaths.clearance_z_mm;
    for (const o of ops) {
      for (const m of o.moves) {
        if (m.t === "rapid" || m.z >= clearance - 0.001) continue;
        const insideIsland =
          m.x > ix[0]! + 1 && m.x < ix[1]! - 1 &&
          m.y > iy[0]! + 1 && m.y < iy[1]! - 1;
        expect(insideIsland).toBe(false);
      }
    }
  }, 180_000);

  test("one-sided control: no side surface anywhere", async () => {
    const dir = await planGuides(oneSidedStep, "one");
    await cmdToolpaths(ctx(), { job_dir: dir });
    await cmdGcode(ctx(), { job_dir: dir, post: "masso-mm" });
    const job = readJob(dir);
    const plan = chosenPlan(job);
    expect(plan.layers.every((l: Obj) => !("side" in l))).toBe(true);
    expect(job.layers.every((l: Obj) => !("side" in l))).toBe(true);
    expect(job.toolpaths.operations.every((o: Obj) => !("side" in o))).toBe(true);
    expect(job.gcode).toHaveLength(1);
    expect(job.gcode[0].file).toBe("gcode/job-masso-mm.nc");
    expect("side" in job.gcode[0]).toBe(false);
    const dxf = readFileSync(join(dir, "one_sided.dxf"), "utf-8");
    expect(dxf).not.toContain("GUIDE_SIDE_B");
    const report = readFileSync(join(dir, "report.md"), "utf-8");
    expect(report).not.toContain("Side-B program");
  }, 180_000);
});
