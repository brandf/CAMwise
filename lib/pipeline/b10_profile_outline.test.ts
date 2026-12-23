// B10 (V4.25): PROFILE OUTLINE DIFFERS doesn't say which outline was taken.
// The flag, as emitted today, compares the largest single face's outer-wire
// area at each end (top vs bottom) and says only "profile taken from <source>".
// It never names the taken outline's area, and the comparison is unlike-quantity:
// when the top face is a wall-top ring/strip, its outer-wire shoelace is the
// FACE area (P01's top ring: 1365 mm2; the case's top strips: 179 mm2), while
// the bottom number is the part OUTLINE (P01 14172 mm2; case 6537 mm2).
// The fixed flag names the taken outline's area + face/source, and compares
// like quantities: the per-end OUTLINE (convex hull of the end faces'
// outer-wire points) on both ends. Pins are CLI/probe-measured (§0):
// P01 taken silhouette 14651 mm2 (DXF-measured), hull top 14651 / bottom 14172;
// case taken silhouette 6371 mm2 (DXF-measured), hull top 4919 / bottom 6537.
// Run: bun test lib/pipeline/b10_profile_outline.test.ts (~30 s).
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep, type PartManifest } from "./classify.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ResolvedConfig } from "../model/config.ts";

const REPO = new URL("../../", import.meta.url).pathname;
const TMP = join(tmpdir(), "b10-profile-outline-test");

// The parity runner's default config (lib/pipeline/classify.test.ts):
// no material, tol 0.01, no min-tool, no --only.
const CONFIG: ResolvedConfig = {
  clamp_margin_mm: 15,
  material: null,
  grain_direction: null,
  // B10 (merge-turn rebase fix): ResolvedConfig.cut_direction is required
  // since the f11cfg slice; the b10 test literal predates it (the b10 branch
  // was cut from d318b84, before f11cfg landed). Same one-line fix as b8 M3.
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

async function classify(tag: string, stepPath: string): Promise<PartManifest> {
  const jobDir = join(TMP, tag);
  rmSync(jobDir, { recursive: true, force: true });
  mkdirSync(jobDir, { recursive: true });
  const result = await teardown.track(classifyStep(kernel, stepPath, CONFIG, jobDirFromPath(jobDir)));
  return result.parts[0]!;
}

function profileFlag(man: PartManifest): string {
  const f = man.flags.find((x) => x.startsWith("PROFILE OUTLINE DIFFERS"));
  expect(f).toBeDefined();
  return f!;
}

/** "top outline 14,651 mm2" / "bottom outline 14,172 mm2" / "area 14,651 mm2" — the fixed shape. */
function outlineNumber(flag: string, label: string): number {
  const m = flag.match(new RegExp(`${label} ([\\d,]+) mm2`));
  expect(m, `flag lacks "${label} N mm2": ${flag}`).not.toBeNull();
  return Number(m![1]!.replace(/,/g, ""));
}

function withinPct(actual: number, expected: number, pct: number): boolean {
  return Math.abs(actual - expected) <= (pct / 100) * expected;
}

describe("corpus-b10: PROFILE OUTLINE DIFFERS names the taken outline", () => {
  test("P01 flag names the taken outline's area + face, and compares true outlines", async () => {
    const man = await classify(
      "p01",
      join(REPO, "docs-v4/bench/runs/jobs/kookabus/parts/P01_P01.step"),
    );
    const flag = profileFlag(man);
    // Taken outline: the silhouette union, 14651 mm2 (DXF-measured §0) — named with its face/source.
    expect(flag).toMatch(/profile taken from .+, area [\d,]+ mm2/);
    const taken = outlineNumber(flag, "area");
    expect(withinPct(taken, 14651, 2)).toBe(true);
    // Like-for-like outlines: the top outline is the top ring's outer boundary (14651),
    // NOT the wall-top ring's face area (1365). The bottom outline is 14172.
    const top = outlineNumber(flag, "top outline");
    const bot = outlineNumber(flag, "bottom outline");
    expect(withinPct(top, 14651, 2)).toBe(true);
    expect(withinPct(bot, 14172, 2)).toBe(true);
    // And the flag states the source face/region it was taken from.
    expect(flag).toContain("silhouette");
  }, 60000);

  test("case flag does not present a wall-top face area as the top outline", async () => {
    const man = await classify("case", join(REPO, "test/external/18650case.step"));
    const flag = profileFlag(man);
    // Taken outline: the silhouette union, 6371 mm2 (DXF-measured §0).
    expect(flag).toMatch(/profile taken from .+, area [\d,]+ mm2/);
    const taken = outlineNumber(flag, "area");
    expect(withinPct(taken, 6371, 2)).toBe(true);
    // The top outline is the hull of the top faces (4919) — NOT the wall-top strip face area (179).
    const top = outlineNumber(flag, "top outline");
    const bot = outlineNumber(flag, "bottom outline");
    expect(withinPct(top, 4919, 2)).toBe(true);
    expect(withinPct(bot, 6537, 2)).toBe(true);
    expect(flag).toContain("silhouette");
  }, 60000);
});
