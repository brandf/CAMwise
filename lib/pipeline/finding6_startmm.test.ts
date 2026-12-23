// V4.24 Finding-6 start_mm port — the kookabus P02 rapids residual.
//
// Slice 11 measured the P02_P02__THROUGH_CUT layer gap at −144.1 s,
// all of it in the rapids: est rapids 391.9 s vs motion rapid 536.0 s.
// The first-hand decomposition (battery_v424f6 §1.3) shows the
// vertical retracts are EXACT (355.904 s both sides) and the whole
// gap is the horizontal approaches: the estimator charges a nominal
// 10 mm per approach (180 × 10 mm = 36.0 s) while the generator
// rapids between the loops' TRUE starts — 121.301 mm of inter-loop
// path per level, 77.963 mm of level-boundary return, 115.36 mm
// first approach — 9,004.313 mm = 180.086 s total.
//
// V3's Finding-6 `start_mm` is the mechanism: the classifier emits
// each loop's start in `est["loops"][i]["start_mm"]` (one record per
// through-cut wire, extended across wires on merge) and `_est_pocket`
// / `_est_profile` price `path` = Σ consecutive start distances
// once per level plus `ret` = last start → first start for the tab
// pass. V3's comment assumes the snake order alternates per level
// (boundary jump 0); V4's `buildProfile` does NOT snake — one entry
// per level, contours in the SAME order every level — so the port
// must also price `(levels − 1) × ret` for the level boundaries.
// The level-0 first approach stays nominal 10 mm: the previous
// op's end is invisible to the layer estimator (E3's domain — the
// through-cut carries no bbox_mm in V4, so E3's travel proxy skips
// it; filed as a follow-up, not done here).
//
// Predicted new est horizontal: 10 + 44×121.301 + 43×77.963 + tab
// (121.301 + 77.963) = 8,898.917 mm = 177.978 s; new est rapids
// 533.882 s vs motion 535.990 s → gap −2.11 s, of which 2.107 s is
// the level-0 first approach (115.36 − 10 = 105.36 mm).
//
// These two tests pin the gap. Both are RED on the base tree
// (v4 85d749e) and go green with the fix.
//
// Run: bun test lib/pipeline/finding6_startmm.test.ts
// (test 1 needs the kernel, ~5 s; test 2 is pure.)
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { readFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { classifyStep } from "./classify.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ResolvedConfig } from "../model/config.ts";
import { planTools, toolplanSettings } from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";

const REPO = new URL("../../", import.meta.url).pathname;

// The four contour starts, measured first-hand from the motion
// (decompose_thrucut.ts on the base tree) — in JOB coords, where
// P02 is placed at ≈(186.05, 29.18). The classifier emits the
// DESIGN loop starts via loopStartMm in the classified frame, so
// the test asserts them two ways: (a) the exact emitted values in
// the fixture frame (the P02 fixture STEP is translated by
// (186.05, 23.0) from the assembly frame — the 6.18 mm Y gap
// between the fixture starts and the motion starts is the layout
// placement offset, NOT a different vertex); (b) the path/ret the
// emitted starts imply, which is translation-invariant and must
// match the motion's path 121.301 / ret 77.963 within 1 mm —
// this is what the estimator actually prices. The generator
// rapids to the OFFSET contour's start, within wallOff (0.17 mm)
// of the design start, so the design-start path/ret lands within
// 0.36 mm of the motion's.
const MOTION_STARTS: [number, number][] = [
  [226.73, 58.458],
  [220.782, 67.536],
  [315.869, 67.711],
  [302.759, 75.717],
];
// The design loop starts in the fixture frame, as the classifier
// emits them (loopStartMm on the through-cut wires).
const FIXTURE_STARTS: [number, number][] = [
  [226.9, 52.215],
  [220.612, 61.356],
  [315.798, 62.124],
  [302.543, 69.537],
];

// --- Test 1: the classifier emits one start_mm per through-cut wire -----
const CLASSIFY_CONFIG: ResolvedConfig = {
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

describe("classifyStep: kookabus P02 through-cut carries per-loop starts", () => {
  let kernel: Kernel;
  // Explicit 60_000 hook timeout (v426hooktimeoutcensus):
  // createKernel first call 7.8-8.0 s under parallel load vs
  // bun's 5 s default; record in kernel_hook_timeout_pin.test.ts.
 // Leg-timeout-safe teardown (v426disposelegtimeout): a
  // timed-out classify leg keeps a live kernel until it
  // settles; normal teardown still disposes synchronously.
  const teardown = createKernelTeardown();
  beforeAll(async () => {
    kernel = await createKernel();
  }, 60_000);

  afterAll(() => {
   teardown.dispose(kernel);
  });

  // 180_000 (v426hooktimeoutcensus): kookabus P02 classifyStep
  // leg timed out at its old 60000 under fleet load ~22-26
  // (twice, no assert failure); b14 classify-leg form.
  test("loops[4] with start_mm at the loops' true starts, in generator order", async () => {
    const tmp = join(tmpdir(), "finding6-startmm-test");
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
    const dir = jobDirFromPath(tmp);
    const stepPath = join(REPO, "test/external/kookabus_bra20_out/parts/P02_P02.step");
    const result = await teardown.track(classifyStep(kernel, stepPath, CLASSIFY_CONFIG, dir));
    const part = result.parts[0]!;
    const tc = part.layers.find((l) => l.layer === "THROUGH_CUT");
    expect(tc).toBeDefined();
    // RED on base: the through-cut est carries no loops at all.
    const loops = (tc!.est as { loops?: { start_mm: [number, number] }[] }).loops;
    expect(loops).toBeDefined();
    expect(loops!.length).toBe(4);
    // (a) The emitted starts are the design loop starts, in wire
    // order, in the fixture frame.
    for (let i = 0; i < 4; i++) {
      const s = loops![i]!.start_mm;
      expect(s.length).toBe(2);
      expect(Math.abs(s[0] - FIXTURE_STARTS[i]![0])).toBeLessThanOrEqual(0.01);
      expect(Math.abs(s[1] - FIXTURE_STARTS[i]![1])).toBeLessThanOrEqual(0.01);
    }
    // (b) The path/ret the emitted starts imply matches the motion's
    // (translation-invariant — the frame difference cancels).
    let path = 0;
    for (let i = 1; i < 4; i++) {
      path += Math.hypot(
        loops![i]!.start_mm[0] - loops![i - 1]!.start_mm[0],
        loops![i]!.start_mm[1] - loops![i - 1]!.start_mm[1],
      );
    }
    const ret = Math.hypot(
      loops![3]!.start_mm[0] - loops![0]!.start_mm[0],
      loops![3]!.start_mm[1] - loops![0]!.start_mm[1],
    );
    expect(Math.abs(path - 121.301)).toBeLessThanOrEqual(1);
    expect(Math.abs(ret - 77.963)).toBeLessThanOrEqual(1);
  }, 180_000);
});

// --- Test 2: estProfile prices the true horizontal approaches -------------
// The planner must price the P02 THROUGH_CUT at ~7483 s, not ~7341 s:
// old horizontal 36.0 s (180 nominal 10 mm approaches) -> new 177.978 s
// (10 + 44 x 121.301 + 43 x 77.963 + tab 199.264, all / 50 mm/s).
// Delta +141.978 s on the slice-11 pin 7341. On base the estimator
// charges the nominal and lands ~7341 -- RED by ~142 s.
const PLAN_CFG: ToolplanConfig = {
  feed_mm_s: null,
  finish_allowance_mm: 0.5,
  finish_corners: true,
  max_corner_radius_mm: null,
  max_plans: 3,
  plunge_mm_s: null,
  spindle_rpm: 20000,
  standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625],
  standard_endmills_mm: [1, 0.8, 0.5],
  stepdown_mm: 3,
  stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 3, enabled: true, length_mm: 5, thickness_mm: 1 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};

describe("planTools: through-cut with per-loop starts prices the true rapids", () => {
  test("EM0.50 at overcut 0.0695, priced at ~7483 s (not ~7341 s)", () => {
    const st = toolplanSettings(PLAN_CFG);
    const layers = [
      {
        layer: "P02_P02__THROUGH_CUT",
        operation: "profile",
        part: "P02_P02",
        start_depth: 0,
        cut_depth: 11.9,
        segment_count: 983,
        est: {
          perimeter_mm: 57.84,
          min_width_mm: 0.361,
          depth_mm: 11.9,
          loop_count: 4,
          loops: MOTION_STARTS.map((s) => ({ start_mm: s })),
        },
      },
    ] as never;
    const { plans, error } = planTools(
      layers,
      st,
      46.0,
      { P01_P01: 21.8, P02_P02: 11.9, P03_P03: 100 },
      null,
    );
    expect(error).toBeNull();
    expect(plans.length).toBeGreaterThan(0);
    const entry = plans[0]!.layers[0]!;
    expect(entry.layer).toBe("P02_P02__THROUGH_CUT");
    expect(entry.tool_id).toBe("EM0.50");
    expect(entry.overcut_mm_per_side).toBeGreaterThanOrEqual(0.069);
    expect(entry.overcut_mm_per_side).toBeLessThanOrEqual(0.07);
    // New: cut 294.6 + plunges 6647.8 + rapids 533.9 + tab feed 6.7
    // = ~7483. Base prices the nominal approaches and lands ~7341.
    expect(entry.seconds).toBeGreaterThanOrEqual(7483 - 2);
    expect(entry.seconds).toBeLessThanOrEqual(7483 + 2);
  });
});
