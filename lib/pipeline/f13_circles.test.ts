// F13 circles classifier half (V4.26): test/f13_step_circles.step
// is Brandon's concentric-circles part (plate 100x70x10; pair A
// centre (-25,0): shallow disc blue r=15 floor Z=7, annulus
// r15..r25 floor Z=4; control pocket centre (25,15) r=14 floor
// Z=7). The annulus floor's inner wire is the blue circle — a
// SHALLOWER pocket's outline, i.e. an island the annulus must
// pocket around. On base the inner wire is "explained" as any
// pocket regardless of depth (the annulus loses its island) and
// the pocket-parent test uses the face centre, which lies in the
// annulus's hole (the annulus is parented to the shallow disc,
// start 3.0, and never clears Z 10..7): the layer reads
// POCKET_D6.00_START3.00 with 2 segments and no POCKET ISLAND
// flag. The V3 fix (da972f1): only a DEEPER pocket explains a
// floor inner wire, and the parent test uses a point ON the face.
//
// Run: bun test lib/pipeline/f13_circles.test.ts (~10 s; kernel
// init dominates).
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep, type PartManifest } from "./classify.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ResolvedConfig } from "../model/config.ts";

const REPO = new URL("../../", import.meta.url).pathname;
const TMP = join(tmpdir(), "f13-circles-test");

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
// Leg-timeout-safe teardown (v426dispose16suites): a
// timed-out leg keeps a live kernel until it settles;
// normal teardown still disposes synchronously.
const teardown = createKernelTeardown();

// Explicit 60_000 hook timeout (v426hooktimeoutcensus):
// createKernel first call 7.8-8.0 s under parallel load vs
// bun's 5 s default; record in kernel_hook_timeout_pin.test.ts.
beforeAll(async () => {
  kernel = await createKernel();
}, 60_000);

afterAll(() => {
  teardown.dispose(kernel);
});

async function classifyCircles(): Promise<PartManifest> {
  const jobDir = join(TMP, "circles");
  rmSync(jobDir, { recursive: true, force: true });
  mkdirSync(jobDir, { recursive: true });
  const result = await teardown.track(classifyStep(
    kernel,
    join(REPO, "test/f13_step_circles.step"),
    CONFIG,
    jobDirFromPath(jobDir),
    { normalizeZ: true },
  ));
  return result.parts[0]!;
}

describe("F13 circles classifier (annulus island + parent)", () => {
  test("the annulus is POCKET_D6.00 from the top, carrying its island loop", async () => {
    const man = await classifyCircles();
    const names = man.layers.map((l) => l.layer);
    expect(names).toContain("POCKET_D3.00");
    expect(names).toContain("POCKET_D6.00");
    expect(names).not.toContain("POCKET_D6.00_START3.00");
    const annulus = man.layers.find((l) => l.layer === "POCKET_D6.00")!;
    expect(annulus.start_depth).toBe(0);
    expect(annulus.cut_depth).toBe(6);
    expect(annulus.floor_z).toBe(4);
    // Outer loop (2 semicircular arcs) + island loop (the blue
    // circle): the island outline is in the layer so the pocket
    // clears around the shallow disc's slab.
    expect(annulus.segment_count).toBeGreaterThanOrEqual(3);
    expect(annulus.est.island_count).toBe(1);
  }, 60_000);

  test("the POCKET ISLAND flag fires for the annulus floor", async () => {
    const man = await classifyCircles();
    const flag = man.flags.find((f) => f.includes("POCKET ISLAND"));
    expect(flag).toBeDefined();
    expect(flag!).toContain("floor Z 4");
  }, 60_000);

  test("the shallow disc + control pocket stay POCKET_D3.00 floor Z=7", async () => {
    const man = await classifyCircles();
    const shallow = man.layers.find((l) => l.layer === "POCKET_D3.00")!;
    expect(shallow.start_depth).toBe(0);
    expect(shallow.cut_depth).toBe(3);
    expect(shallow.floor_z).toBe(7);
  }, 60_000);
});
