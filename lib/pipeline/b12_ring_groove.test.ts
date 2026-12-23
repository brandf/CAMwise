// B12 (V4.25): the ring groove is mischaracterized as a generic fillet.
// 6inRing.step carries a circular groove (R5.00 mm cross-section, 10 mm
// wide, 5 mm deep, centreline R76.20 mm) on the TOP face, opening upward.
// On base the classifier files it as a generic "fillet … decision_needed"
// with tool "roundover bit R5.00 mm" and no face named — a roundover bit
// cuts an edge roundover, not a channel. The fix names it as a circular
// groove (radius, width, depth, face) with the ball-nose recommendation.
// The two R1.00 beads stay fillets: the fix must not rename them.
//
// Run: bun test lib/pipeline/b12_ring_groove.test.ts (~10 s; kernel init
// dominates; the classify itself is <1 s).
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
const TMP = join(tmpdir(), "b12-ring-groove-test");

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

// Explicit 60_000 hook timeout (v426hooktimeoutcensus):
// createKernel first call 7.8-8.0 s under parallel load vs
// bun's 5 s default; record in kernel_hook_timeout_pin.test.ts.
beforeAll(async () => {
  kernel = await createKernel();
}, 60_000);

afterAll(() => {
  teardown.dispose(kernel);
});

async function classifyRing(): Promise<PartManifest> {
  const jobDir = join(TMP, "ring");
  rmSync(jobDir, { recursive: true, force: true });
  mkdirSync(jobDir, { recursive: true });
  // normalizeZ: the plan frame (stock 0..8) is what the user sees —
  // the groove floor reads Z 2.00 there, rim Z 7.00.
  const result = await teardown.track(classifyStep(
    kernel,
    join(REPO, "test/external/6inRing.step"),
    CONFIG,
    jobDirFromPath(jobDir),
    { normalizeZ: true },
  ));
  return result.parts[0]!;
}

describe("B12 ring groove mischaracterized", () => {
  test("the R5 groove is named as a circular groove on the top face, with a ball-nose", async () => {
    const man = await classifyRing();
    const groove = (man.post_process ?? []).find((e) => e.params.includes("R5.00"));
    expect(groove).toBeDefined();
    expect(groove!.feature).toBe("circular groove");
    expect(groove!.location).toBe("top face");
    // Radius, width, depth, centreline — all measured from the geometry.
    expect(groove!.params).toContain("R5.00 mm");
    expect(groove!.params).toContain("10.00 mm wide");
    expect(groove!.params).toContain("5.00 mm deep");
    expect(groove!.params).toContain("R76.20 mm");
    expect(groove!.tool).toContain("ball-nose");
    expect(groove!.tool).not.toContain("roundover");
    // No automated cut exists yet (F5/F6) — the method stays
    // decision_needed; only the naming + tool change.
    expect(groove!.method).toBe("decision_needed");
    const flag = (man.flags ?? []).find((f) => f.includes("R5.00"));
    expect(flag).toBeDefined();
    expect(flag!).toContain("circular groove");
    expect(flag!).toContain("top face");
    expect(flag!).toContain("ball-nose");
    // The old recommendation is gone (the step text still mentions a
    // roundover bit — only to say it cannot cut a groove).
    expect(flag!).not.toContain("roundover bit R5.00");
  }, 60_000);

  test("the two R1 beads stay fillets (no overreach)", async () => {
    const man = await classifyRing();
    const r1 = (man.post_process ?? []).filter((e) => e.params === "R1.00 mm");
    expect(r1).toHaveLength(2);
    for (const e of r1) {
      expect(e.feature).toBe("fillet");
      expect(e.tool).toBe("roundover bit R1.00 mm");
    }
    // The outer bead keeps its router-table call; the inner bead keeps
    // its decision_needed call (its location is genuinely unnamed).
    expect(r1.map((e) => e.method).sort()).toEqual(["decision_needed", "router_table"]);
  }, 60_000);

  test("method counts are unchanged (2 decision_needed, 1 router_table)", async () => {
    const man = await classifyRing();
    const counts: Record<string, number> = {};
    for (const e of man.post_process ?? []) {
      counts[e.method] = (counts[e.method] ?? 0) + 1;
    }
    expect(counts).toEqual({ decision_needed: 2, router_table: 1 });
  }, 60_000);
});
