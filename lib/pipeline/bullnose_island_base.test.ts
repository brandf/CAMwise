// v427bullnoseislandbase (gated-queue item 4, V4.17 follow-ups):
// island-base floor fillet + non-uniform floor-fillet radii.
//
// Fixtures (scripts/make_bullnose_island.ts): 120x80x14 plate,
// 60x40x5 pocket (floor z9, R8 plan corners) around a 20x16 island
// boss rising to the top. The pocket layer must carry the WALL
// outlines — outer [-30,-20,30,20], island [-10,-8,10,8] — in
// every variant, because the generator cuts the wall at the layer
// outline and the bull-nose finish ring rides it:
//
// - outer R2 + island R2: base v4 expands the outer floor outline
//   by the min radius (correct) but leaves the island outline at
//   its floor tangent [-12,-10,12,10] — a 2 mm ledge ring around
//   the island above the fillet, which sim-verify reads as
//   stock_extra. The island outline must shrink by its own
//   fillet radius to the island wall.
// - island R2 only (outer sharp): base expands the SHARP outer
//   outline by the island's radius to [-32,-22,32,22] — a 2 mm
//   gouge into the pocket wall (the min-radius rule applied to a
//   boundary that has no fillet). No outer fillet, no expansion.
// - outer R3 + island R1: base misses the R3 outer fillets
//   entirely (their face centres sit 2.12 mm outside the floor
//   outline, past locateFeature's 2.0 mm boundary test, so they
//   file as decision_needed), records only the island R1, and
//   expands the outer outline by 1 to [-28,-18,28,18] — a 2 mm
//   ledge. Each boundary expands/shrinks by its OWN radius; the
//   layer est (the bull-nose tool radius) stays the min, R1.
// - outer R2 only (island sharp): guard — already correct on
//   base; the sharp island outline must NOT shrink.
//
// min_width_mm stays the flat-floor channel width (8 mm in the
// both-R2 case: wall channel 12 minus both fillet radii) — the
// tool-fit width the planner already prices on.
//
// Run: bun test lib/pipeline/bullnose_island_base.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep, type PartManifest } from "./classify.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ResolvedConfig } from "../model/config.ts";

const REPO = new URL("../../", import.meta.url).pathname;
const TMP = join(process.env.HOME!, "workspace/tmp-scratch/v427bullnoseislandbase-test");

// The parity runner's default config (same as classify.test.ts).
const CONFIG: ResolvedConfig = {
  clamp_margin_mm: 15,
  material: null,
  grain_direction: null,
  cut_direction: null,
  min_tool_mm: 0,
  only: null,
  orientation_penalties: {
    flip: 0,
    hole_not_from_top: 0,
    no_plan: 0,
    pocket_not_from_top: 0,
    post_cnc_3d: 0,
    post_decision_needed: 0,
    post_drill_press: 0,
    post_hand_router: 0,
    post_router_table: 0,
  },
  orientation_tie_minutes: 0,
  pin_clearance_mm: 3,
  pin_diameter_mm: 6,
  tol_mm: 0.01,
  toolplan: {
    feed_mm_s: null,
    finish_allowance_mm: 0,
    finish_corners: false,
    max_corner_radius_mm: null,
    max_plans: 3,
    plunge_mm_s: null,
    spindle_rpm: 18000,
    standard_endmills_in: [],
    standard_endmills_mm: [],
  },
  web_min_mm: 5,
  z_zero: "top",
  z_zero_source: "default",
  max_drill_mm: 20.0,
  post_method_overrides: {},
};

let kernel: Kernel;
const teardown = createKernelTeardown();

beforeAll(async () => {
  kernel = await createKernel();
}, 60_000);

afterAll(() => {
  teardown.dispose(kernel);
});

async function classifyFixture(name: string): Promise<PartManifest> {
  const jobDir = join(TMP, name);
  rmSync(jobDir, { recursive: true, force: true });
  mkdirSync(jobDir, { recursive: true });
  const result = await teardown.track(
    classifyStep(kernel, join(REPO, "test", `${name}.step`), CONFIG, jobDirFromPath(jobDir)),
  );
  return result.parts[0]!;
}

function pocketLayer(man: PartManifest) {
  const layer = man.layers.find((l) => l.layer === "POCKET_D5.00");
  expect(layer).toBeDefined();
  return layer!;
}

const WALL_OUTER: [number, number, number, number] = [-30, -20, 30, 20];
const WALL_ISLAND: [number, number, number, number] = [-10, -8, 10, 8];

describe("bull-nose island-base + non-uniform floor fillets (v427bullnoseislandbase)", () => {
  test("outer R2 + island R2: island outline shrinks to the island wall", async () => {
    const man = await classifyFixture("bullnose_island");
    const layer = pocketLayer(man);
    expect(layer.est.floor_fillet_radius_mm).toBe(2);
    expect(layer.est.bbox_mm).toEqual(WALL_OUTER);
    expect(layer.est.island_count).toBe(1);
    expect(layer.est.islands![0]!.bbox_mm).toEqual(WALL_ISLAND);
    // Flat-floor channel width preserved (12 wall channel - R2 - R2).
    expect(layer.est.min_width_mm).toBeCloseTo(8, 6);
  }, 60_000);

  test("island R2 only: sharp outer wall is not over-expanded", async () => {
    const man = await classifyFixture("bullnose_island_only");
    const layer = pocketLayer(man);
    expect(layer.est.floor_fillet_radius_mm).toBe(2);
    expect(layer.est.bbox_mm).toEqual(WALL_OUTER);
    expect(layer.est.islands![0]!.bbox_mm).toEqual(WALL_ISLAND);
  }, 60_000);

  test("outer R3 + island R1: each boundary moves by its own radius, est is the min", async () => {
    const man = await classifyFixture("bullnose_outer3_island1");
    const layer = pocketLayer(man);
    expect(layer.est.floor_fillet_radius_mm).toBe(1);
    expect(layer.est.bbox_mm).toEqual(WALL_OUTER);
    expect(layer.est.islands![0]!.bbox_mm).toEqual(WALL_ISLAND);
    // The R3 outer fillets are pocket-floor fillets, not
    // decision_needed unknowns.
    const r3 = man.post_process.filter((e) => e.params.includes("R3.00"));
    expect(r3.length).toBeGreaterThan(0);
    for (const e of r3) {
      expect(e.location).toContain("pocket floor");
      expect(e.method).toBe("cnc_3d");
    }
    // Differing radii are named, never silent: one bull-nose
    // (R1, the min) cannot match both fillet profiles exactly.
    expect(man.flags.join("\n")).toMatch(/FLOOR FILLET RADII DIFFER/);
  }, 60_000);

  test("outer R2 only: sharp island outline does not shrink (guard)", async () => {
    const man = await classifyFixture("bullnose_outer_only_island");
    const layer = pocketLayer(man);
    expect(layer.est.floor_fillet_radius_mm).toBe(2);
    expect(layer.est.bbox_mm).toEqual(WALL_OUTER);
    expect(layer.est.islands![0]!.bbox_mm).toEqual(WALL_ISLAND);
  }, 60_000);
});
