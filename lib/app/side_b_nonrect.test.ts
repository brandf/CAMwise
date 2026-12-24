// v428sidebnonrect (F2e non-rectangular bottom pocket
// side B) — M1 repro + failing e2e.
//
// Verify-first on base e7c9d9e0: a two-sided job whose
// bottom pocket is L-shaped (floor area 975 of a 40x40
// bbox) or a round recess (area pi*11^2 of a 22x22 bbox)
// is censused (F2a) and flip-registered (F2b), but F2c's
// flown gate only proves a rectangular floor from
// footprint+area, so both pockets are named SIDE-B POCKET
// NOT FLOWN and never cut — the part comes off side B
// unfinished and sim verify (F2d) fails it leftover.
// The census carries no outline, so the shape cannot be
// flown without bbox-cutting the L's missing quadrant /
// the round recess's corners into the part.
//
// E2E LEG (mandatory): synthetic two-sided job (L bottom
// pocket + round bottom recess + bottom drill + top
// pocket + through hole, plain second plate) through
// plan -> guides -> toolpaths -> sim --verify -> gcode.
// Census carries the floor outline (outer + island
// inners) for non-rectangular pockets only (rectangular
// bottom + one-sided byte-identical); side-B clearing
// reuses buildPocket on the mirrored outline loops
// (profile-last side B, tabs side-aware, registration
// unchanged); no cutting move enters the L's missing
// quadrant or leaves the round recess; sim verify clean
// both sides (gouge ~0, failed probes 0), verified:true
// only when both sides verify.
// Hostile: degenerate outline (bowtie / area mismatch /
// missing outline on a legacy census) refused by name
// SIDE-B POCKET NOT FLOWN, never bbox-cut; pocket deeper
// than stock / misregistered flip / through double-cut
// still named refusals on the non-rect job.
//
// Run: bun test lib/app/side_b_nonrect.test.ts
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
import { synthesizeSideB } from "../pipeline/side_b.ts";
import { cmdGcode, cmdGuides, cmdPlan, cmdSim, cmdToolpaths } from "./commands.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const FIXTURE = join(REPO, "lib", "pipeline", "testdata", "guides-fixture");

type Obj = Record<string, any>;

let kernel: Kernel;
const teardown = createKernelTeardown();
let home: string;
let step: string;
let dir: string;
let baseJob: Obj;

beforeAll(async () => {
  kernel = await createKernel();
  mkdirSync(SCRATCH, { recursive: true });
  const root = mkdtempSync(join(SCRATCH, "sidebnonrect-"));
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
  // P01 80x60x12: L bottom pocket depth 4 (legs 15 wide,
  // footprint 40x40, floor 975), round bottom recess
  // R11 depth 4 at (22,12), bottom blind drill D6 depth 5
  // at (25,-18), top pocket, through hole D5 at (0,-25).
  // P02 plain plate (sheet flips whole, profile defers).
  // L floor as ONE face: cut the 40x40 rect, fuse the
  // missing quadrant back (sequential leg cuts split the
  // floor into two rectangular faces the census flies
  // separately — not the non-rect shape under test).
  const lPlate = raw.getSubShapes(
    raw.fuse(
      cutAll(box(-40, -30, 0, 40, 30, 12), [box(-30, -20, -1, 10, 20, 4)]),
      box(-15, -5, 0, 10, 20, 4),
    ),
    "solid",
  )[0];
  const p01 = cutAll(lPlate, [
    cyl(22, 12, -1, 11, 5),
    cyl(25, -18, -1, 3, 6),
    box(-30, 18, 9, -10, 26, 13),
    cyl(0, -25, -1, 2.5, 14),
  ]);
  const second = box(60, -20, 0, 110, 20, 12);
  step = join(root, "nonrect.step");
  writeFileSync(step, raw.exportStep(raw.makeCompound([p01, second])));

  dir = join(mkdtempSync(join(SCRATCH, "sidebnonrect-job-")), "job");
  await teardown.track(
    cmdPlan(ctx(), { step, out: dir, material: "220x120x12" }),
  );
  await cmdGuides(ctx(), { job_dir: dir });
  await cmdToolpaths(ctx(), { job_dir: dir });
  baseJob = readJob(dir);
}, 240_000);

afterAll(() => {
  teardown.dispose(kernel);
});

function ctx() {
  return { json: true, configPath: null, home, signal: null };
}

function readJob(d: string): Obj {
  return JSON.parse(readFileSync(join(d, "job.json"), "utf-8")) as Obj;
}

function writeJob(d: string, job: Obj): void {
  const blob = JSON.stringify(job);
  writeFileSync(join(d, "job.json"), blob);
  writeFileSync(join(d, "manifest.json"), blob);
}

function chosenPlan(job: Obj): Obj {
  return job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen);
}

describe("v428sidebnonrect non-rect bottom pocket side B (F2e)", () => {
  test("e2e: L + round bottom pockets fly mirrored outline, sim clean, both setups verified", async () => {
    const job = structuredClone(baseJob);
    // Census: both non-rect pockets carry a floor outline.
    const census = job.parts[0].bottom_features.filter(
      (f: Obj) => f.type === "pocket",
    );
    expect(census).toHaveLength(2);
    for (const f of census) {
      expect(f.outline_mm).toBeDefined();
      expect(f.outline_mm.outer.length).toBeGreaterThanOrEqual(6);
      expect(Array.isArray(f.outline_mm.inners)).toBe(true);
    }
    expect(job.flags.join("\n")).not.toContain("SIDE-B POCKET NOT FLOWN");

    // Plan: two side-B pockets + drill, profile last on B.
    const plan = chosenPlan(job);
    const bPockets = plan.layers.filter(
      (l: Obj) => l.layer.includes("SIDE_B") && l.operation === "pocket",
    );
    expect(bPockets).toHaveLength(2);
    expect(bPockets.every((l: Obj) => l.side === "B" && l.seconds > 0)).toBe(true);
    const profiles = plan.layers.filter((l: Obj) => l.operation === "profile");
    expect(profiles.length).toBeGreaterThan(0);
    expect(profiles.every((l: Obj) => l.side === "B" && l.tabs !== null)).toBe(true);
    const lastNonProfile = Math.max(
      ...plan.layers.map((l: Obj, i: number) => (l.operation === "profile" ? -1 : i)),
    );
    const firstProfile = Math.min(
      ...plan.layers.map((l: Obj, i: number) => (l.operation === "profile" ? i : Infinity)),
    );
    expect(firstProfile).toBeGreaterThan(lastNonProfile);

    // Toolpaths: cutting moves stay inside the mirrored
    // outline — never the L's missing quadrant (bbox-cut),
    // never outside the round recess.
    const sheet = job.flip_registration.sheets[0];
    const [W, H] = sheet.sheet_mm;
    const mirror = (x: number, y: number): [number, number] =>
      sheet.frame.axis === "vertical" ? [W - x, y] : [x, H - y];
    const clearance = job.toolpaths.clearance_z_mm;
    const ops: Obj[] = job.toolpaths.operations;
    expect(ops.map((o) => o.side).join("")).toMatch(/^A+B+$/);
    const pocketOps = ops.filter(
      (o) => o.side === "B" && o.operation === "pocket",
    );
    expect(pocketOps.length).toBeGreaterThan(0);
    const byLayer = new Map<string, Obj[]>();
    for (const o of pocketOps) {
      byLayer.set(o.layer, [...(byLayer.get(o.layer) ?? []), o]);
    }
    expect(byLayer.size).toBe(2);
    // Identify L vs round by census footprint size, mirrored.
    const lFeat = census.find(
      (f: Obj) => Math.abs(f.footprint_mm[2] - f.footprint_mm[0] - 40) < 0.01,
    );
    const rFeat = census.find(
      (f: Obj) => Math.abs(f.footprint_mm[2] - f.footprint_mm[0] - 22) < 0.01,
    );
    expect(lFeat).toBeDefined();
    expect(rFeat).toBeDefined();
    const cutPts = (layerOps: Obj[]) =>
      layerOps.flatMap((o) =>
        o.moves.filter((m: Obj) => m.t !== "rapid" && m.z < clearance - 0.001),
      );
    // L layer = the one whose cut bbox spans ~40 in x.
    let lPts: Obj[] = [];
    let rPts: Obj[] = [];
    for (const layerOps of byLayer.values()) {
      const pts = cutPts(layerOps);
      const spanX = Math.max(...pts.map((m) => m.x)) - Math.min(...pts.map((m) => m.x));
      if (spanX > 30) lPts = pts;
      else rPts = pts;
    }
    expect(lPts.length).toBeGreaterThan(0);
    expect(rPts.length).toBeGreaterThan(0);
    // Missing quadrant in side-A frame: the bbox corner the
    // L does not occupy (footprint minus legs). Derive it:
    // outline vertices tell which corner is missing — the
    // bbox corner farthest from every outline vertex.
    const [fx1, fy1, fx2, fy2] = lFeat.footprint_mm;
    const corners: [number, number][] = [
      [fx1, fy1], [fx2, fy1], [fx2, fy2], [fx1, fy2],
    ];
    const missing = corners
      .map((c) => ({
        c,
        d: Math.min(
          ...lFeat.outline_mm.outer.map(([x, y]: number[]) =>
            Math.hypot(x - c[0], y - c[1]),
          ),
        ),
      }))
      .sort((a, b) => b.d - a.d)[0]!.c;
    // Inset 5 mm from the missing corner toward bbox centre:
    // no L cutting move may land in that quadrant box.
    const [mcx, mcy] = mirror(
      missing[0] + Math.sign((fx1 + fx2) / 2 - missing[0]) * 5,
      missing[1] + Math.sign((fy1 + fy2) / 2 - missing[1]) * 5,
    );
    const [mbx, mby] = mirror(missing[0], missing[1]);
    for (const m of lPts) {
      const inMissing =
        m.x >= Math.min(mcx, mbx) && m.x <= Math.max(mcx, mbx) &&
        m.y >= Math.min(mcy, mby) && m.y <= Math.max(mcy, mby);
      expect(inMissing).toBe(false);
    }
    // Round: every cutting move within R11 of mirrored centre.
    const rcx = (rFeat.footprint_mm[0] + rFeat.footprint_mm[2]) / 2;
    const rcy = (rFeat.footprint_mm[1] + rFeat.footprint_mm[3]) / 2;
    const [mrcx, mrcy] = mirror(rcx, rcy);
    for (const m of rPts) {
      expect(Math.hypot(m.x - mrcx, m.y - mrcy)).toBeLessThanOrEqual(11.01);
    }

    // Sim verify clean both sides; gcode verified only after.
    writeJob(dir, structuredClone(baseJob));
    const body = simVerifyEnvelope(dir) as Obj;
    expect(body.ok).toBe(true);
    expect(body.verified).toBe(true);
    expect(body.sim.side_b_sim.verdict).toBe("pass");
    expect(body.sim.side_b_sim.residual.failed_probes).toBe(0);
    expect(body.sim.side_b_sim.residual.gouge_mm3).toBeLessThanOrEqual(1);
    expect(body.sim.side_b_sim.residual.features_checked).toBeGreaterThanOrEqual(3);
    await cmdSim(ctx(), { job_dir: dir, verify: true });
    await cmdGcode(ctx(), { job_dir: dir, post: "masso-mm" });
    const after = readJob(dir);
    expect(after.gcode).toHaveLength(2);
    expect(after.gcode.every((g: Obj) => g.verified === true)).toBe(true);
    writeJob(dir, structuredClone(baseJob));
  }, 300_000);

  test("hostile: deeper-than-stock / misregistered / double-cut still named", async () => {
    // Pocket deeper than stock.
    let job = structuredClone(baseJob);
    const pocket = job.parts[0].bottom_features.find((f: Obj) => f.type === "pocket");
    pocket.depth_mm = 13;
    pocket.floor_z_mm = 13;
    writeJob(dir, job);
    let body = simVerifyEnvelope(dir) as Obj;
    expect(body.verified).not.toBe(true);
    expect(body.error).toBe("side_b_pocket_deeper_than_stock");

    // Misregistered flip: side-B centre offset.
    job = structuredClone(baseJob);
    const feat = job.flip_registration.sheets[0].bottom_features.find(
      (f: Obj) => f.type === "pocket",
    );
    feat.side_b_centre_mm = [feat.side_b_centre_mm[0] + 1.5, feat.side_b_centre_mm[1]];
    writeJob(dir, job);
    body = simVerifyEnvelope(dir) as Obj;
    expect(body.verified).not.toBe(true);
    expect(body.error).toBe("side_b_misregistered");

    // Through feature double-cut on side B.
    job = structuredClone(baseJob);
    const drill = job.parts[0].bottom_features.find((f: Obj) => f.type === "drill");
    drill.depth_mm = 12;
    drill.floor_z_mm = 12;
    writeJob(dir, job);
    body = simVerifyEnvelope(dir) as Obj;
    expect(body.verified).not.toBe(true);
    expect(body.error).toBe("side_b_double_cut");
    writeJob(dir, structuredClone(baseJob));
  }, 300_000);

  test("hostile: degenerate / missing outline refused by name, never bbox-cut", () => {
    const mkJob = (feature: Obj): Obj => ({
      layers: [
        {
          layer: "P01__PROFILE_THRU", part: "P01", operation: "profile",
          start_depth: 0, cut_depth: 12, segment_count: 4, est: {},
        },
      ],
      parts: [{ name: "P01", bottom_features: [feature] }],
      layout: [{ name: "P01", sheet: 0 }],
      flags: [],
      flip_registration: {
        sheets: [
          {
            sheet: 0, status: "ready", thickness_mm: 12,
            registration_holes: [
              { x_mm: 5, y_mm: 5, diameter_mm: 6 },
              { x_mm: 95, y_mm: 55, diameter_mm: 6 },
            ],
          },
        ],
      },
    });
    const plan = (): Obj => ({
      tools: [
        {
          id: "EM6.35", kind: "endmill", dia_mm: 6.35, name: "End Mill 6.35 mm",
          feed_mm_s: 20, plunge_mm_s: 5, spindle_rpm: 20000,
          stepdown_mm: 3, stepover_mm: 2.54, tool_number: 1,
        },
      ],
      layers: [
        {
          layer: "P01__PROFILE_THRU", operation: "profile", kind: "endmill",
          tool_id: "EM6.35", seconds: 60, allowance_mm: 0,
          overcut_mm_per_side: 0, tabs: null, note: "",
        },
      ],
      cutting_seconds: 60, tool_changes: 0, change_seconds: 0,
      tool_change_seconds: 300,
    });
    const base = {
      type: "pocket", side: "bottom",
      footprint_mm: [10, 10, 50, 50], depth_mm: 4, floor_z_mm: 4,
      area_mm2: 975,
    };
    // Bowtie (self-intersecting) outline.
    let job = mkJob({
      ...base,
      outline_mm: {
        outer: [[10, 10], [50, 50], [50, 10], [10, 50]],
        inners: [],
      },
    });
    expect(synthesizeSideB(job as any, [plan() as any])).toBe(false);
    expect(job.flags.join("\n")).toContain("SIDE-B POCKET NOT FLOWN");
    expect(job.flags.join("\n")).toContain("degenerate");
    expect(job.layers.some((l: Obj) => l.layer.includes("SIDE_B"))).toBe(false);

    // Outline area disagrees with census floor area.
    job = mkJob({
      ...base,
      outline_mm: {
        outer: [[10, 10], [50, 10], [50, 25], [25, 25], [25, 50], [10, 50]],
        inners: [],
      },
      area_mm2: 200,
    });
    expect(synthesizeSideB(job as any, [plan() as any])).toBe(false);
    expect(job.flags.join("\n")).toContain("degenerate");

    // Legacy census: non-rect pocket, no outline at all.
    job = mkJob({ ...base });
    expect(synthesizeSideB(job as any, [plan() as any])).toBe(false);
    expect(job.flags.join("\n")).toContain("SIDE-B POCKET NOT FLOWN");
    expect(job.layers.some((l: Obj) => l.layer.includes("SIDE_B"))).toBe(false);

    // Valid L outline flies.
    job = mkJob({
      ...base,
      outline_mm: {
        outer: [[10, 10], [50, 10], [50, 25], [25, 25], [25, 50], [10, 50]],
        inners: [],
      },
    });
    const p = plan();
    expect(synthesizeSideB(job as any, [p as any])).toBe(true);
    const layer = job.layers.find((l: Obj) => l.layer.includes("SIDE_B_POCKET"));
    expect(layer).toBeDefined();
    expect(layer.outline_mm.outer).toHaveLength(6);
    expect(p.layers.some((l: Obj) => l.layer === layer.layer && l.side === "B")).toBe(true);
  });
});
