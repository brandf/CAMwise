// B13 (V4.25): SlingShot roundovers name no radius. The 30 sculpted-surface
// flags give positions + Z only, and the recommendation is always "3D rough +
// finish from an STL, or hand shaping", never the router-table roundover.
// Acceptance: the flags name the measured radius + the bit + the router-table
// option. SlingShot's edge treatment measures R5.00 mm (see the battery log
// §0: 20 straight-run faces fit R=5.000 rms 0.0000; the 12 corner wraps share
// the same 5.000 mm band; the 2 wall faces are straight, no radius).
//
// Run: bun test lib/pipeline/b13_slingshot_roundover.test.ts (~40 s).
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep, type PartManifest, type PostProcessEntry } from "./classify.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ResolvedConfig } from "../model/config.ts";

const REPO = new URL("../../", import.meta.url).pathname;
const TMP = join(tmpdir(), "b13-slingshot-test");

// The parity runner's default config (lib/pipeline/classify.test.ts):
// no material, tol 0.01, no min-tool, no --only.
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
let manifest: PartManifest;

beforeAll(async () => {
  kernel = await createKernel();
  const jobDir = join(TMP, "slingshot");
  rmSync(jobDir, { recursive: true, force: true });
  mkdirSync(jobDir, { recursive: true });
  const result = await teardown.track(classifyStep(
    kernel,
    join(REPO, "test/external/SlingShot.step"),
    CONFIG,
    jobDirFromPath(jobDir),
  ));
  manifest = result.parts[0]!;
}, 180000);

afterAll(() => {
  teardown.dispose(kernel);
});

function facesOf(e: PostProcessEntry): number {
  return e.count ?? 1;
}

describe("corpus-b13: SlingShot roundovers name a measured radius", () => {
  test("no sculpted-surface STL recommendation remains", () => {
    const sculpted = manifest.post_process.filter((e) => e.feature === "sculpted surface");
    expect(sculpted).toEqual([]);
    expect(manifest.flags.filter((f) => f.includes("3D rough + finish from an STL"))).toEqual([]);
  });

  test("the roundovers name the measured radius, the bit, and the router table", () => {
    const roundovers = manifest.post_process.filter((e) => e.feature === "roundover");
    expect(roundovers.length).toBeGreaterThan(0);
    // 28 roundover faces: 14 top + 14 bottom (8 clean + 6 corner-wrap each).
    expect(roundovers.reduce((n, e) => n + facesOf(e), 0)).toBe(28);
    for (const e of roundovers) {
      expect(e.method).toBe("router_table");
      expect(e.params).toMatch(/^R5\.00 mm/);
      expect(e.tool).toBe("roundover bit R5.00 mm");
      expect(e.step).toContain("router table");
      expect(e.step).toContain("R5.00 mm");
      expect(e.cnc_alternative).toContain("CNC 3D instead");
    }
    const byLocation = new Map<string, number>();
    for (const e of roundovers) {
      byLocation.set(e.location, (byLocation.get(e.location) ?? 0) + facesOf(e));
    }
    expect(byLocation.get("outer top edge")).toBe(14);
    expect(byLocation.get("outer bottom edge")).toBe(14);
  });

  test("the corner wraps are qualified, not given a fitted radius", () => {
    const corner = manifest.post_process.filter(
      (e) => e.feature === "roundover" && e.params.includes("(corner wrap)"),
    );
    expect(corner.reduce((n, e) => n + facesOf(e), 0)).toBe(12);
    // The qualifier is the only difference from the clean faces: same R5.00.
    for (const e of corner) expect(e.params).toMatch(/^R5\.00 mm \(corner wrap\)$/);
  });

  test("the straight walls are named as walls, not roundovers", () => {
    const walls = manifest.post_process.filter((e) => e.feature === "vertical wall");
    // One entry per wall face (their locations differ: the two half-part walls).
    expect(walls.length).toBe(2);
    expect(walls.reduce((n, e) => n + facesOf(e), 0)).toBe(2);
    for (const w of walls) {
      expect(w.params).toContain("straight, Z 5.00");
      expect(w.step).toContain("profile pass");
      expect(w.step).not.toContain("3D rough + finish from an STL");
    }
    // No roundover entry claims the mid-height wall faces.
    expect(manifest.post_process.filter((e) => e.feature === "roundover" && e.location.includes("Z 10.00"))).toEqual([]);
  });

  test("the post-processing plan collapses to the counted entries", () => {
    // 4 roundover entries (top/bottom x clean/corner-wrap) + 2 wall entries.
    expect(manifest.post_process.length).toBe(6);
    expect(manifest.flags.filter((f) => f.startsWith("POST-PROCESS")).length).toBe(6);
  });
});
