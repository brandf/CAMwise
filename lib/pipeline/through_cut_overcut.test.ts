// V4.24 slice 11: through-cut overcut — the planner promises a cut the
// generator never makes.
//
// The live instance is kookabus P02_P02__THROUGH_CUT: the planner picks
// EM1.59 with overcut 0.075 mm/side (the B24 deal: "the generator centres
// the tool on the slot, so a too-wide tool overcuts both walls
// symmetrically by construction") and prices the centreline at 2505 s,
// but buildProfile offsets inward by the full tool radius and never
// applies the overcut, so all four loops skip and the motion is 0.
//
// The measurement (battery_v424k §1) shows neither side alone fixes it:
//   (a) generator honours the planner's 0.075 -> 0 loops survive
//       (the loops need 0.19-0.58 mm/side; the offset at -(toolR -
//       overcut - 0.01) = -0.70875 leaves zero lobes on all four);
//   (b) planner refuses overcut -> EM1.00 cuts 1 of 4 loops, and with
//       the TRUE min_width no tool fits without overcut at all, so the
//       plan fails outright.
// The complete fix is: classifier folds the narrowest-gap into the
// through-cut min_width (1.438 -> 0.361, the pocket precedent) so the
// planner picks EM0.50 (overcut 0.0695, within the 0.0904 limit);
// the generator offsets by wallOff = toolR - overcut - 0.01 = 0.1705,
// which every loop's inradius (min 0.2184) survives; the estimator
// prices the overcut-adjusted contour (perim - loopCount*2*pi*wallOff)
// on the TRUE perimeter (57.84, not the 83.294 that counts the phantom
// closing chords of the poly segs).
//
// These four tests pin the gap. All four are RED on the base tree
// (v4 6cecc9d) and go green with the fix.
//
// Run: bun test lib/pipeline/through_cut_overcut.test.ts
// (tests 1-2 are pure; test 3 needs the kernel, ~5 s; test 4 runs the
// generator on a minimal job dir built from the repo fixtures.)
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { readFileSync, writeFileSync, mkdirSync, rmSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { segsPerimeter } from "../geometry/segments.ts";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { classifyStep } from "./classify.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ResolvedConfig } from "../model/config.ts";
import { planTools, toolplanSettings } from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";
import { toolpathsEnvelope } from "../execution/toolpaths.ts";

const REPO = new URL("../../", import.meta.url).pathname;

// --- Test 1: segsPerimeter -------------------------------------------------
describe("segsPerimeter: a poly is one open discretised edge", () => {
  test("no closing chord on an open poly chain", () => {
    // Open chain (0,0) -> (3,0) -> (3,4): length 3 + 4 = 7.
    // Closing it would add the (3,4) -> (0,0) chord of 5.
    const poly = { kind: "poly", pts: [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 4 }] } as const;
    expect(segsPerimeter([poly as never])).toBeCloseTo(7, 9);
  });

  test("a closed periodic edge repeats its first point last, so the open sum loses nothing", () => {
    const pts = [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 4 }, { x: 0, y: 0 }];
    expect(segsPerimeter([{ kind: "poly", pts } as never])).toBeCloseTo(12, 9);
  });
});

// --- Test 2: planTools on the through-cut with the TRUE inputs -------------
// The classifier (after the fix) supplies min_width 0.361 and perim
// 57.84; the planner must pick EM0.50 at overcut 0.0695 and the
// estimator must price the overcut-adjusted contour at ~7341 s.
// On base the estimator prices the centreline (contourPerim = perim),
// giving ~7365 s -- RED by ~24 s.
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

describe("planTools: through-cut with the true narrowest width", () => {
  test("EM0.50 at overcut 0.0695, priced at the overcut-adjusted contour (~7341 s)", () => {
    const st = toolplanSettings(PLAN_CFG);
    const layers = [
      {
        layer: "P02_P02__THROUGH_CUT",
        operation: "profile",
        part: "P02_P02",
        start_depth: 0,
        cut_depth: 11.9,
        segment_count: 983,
        est: { perimeter_mm: 57.84, min_width_mm: 0.361, depth_mm: 11.9, loop_count: 4 },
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
    // Fixed: contourPerim 53.56 x 44 levels / 8 + plunges 6490.5 +
    // rapids 382.7 + tabs 173.2 = ~7341. Base prices the centreline
    // (57.84) and lands ~7365 -- outside this band.
    expect(entry.seconds).toBeGreaterThanOrEqual(7341 - 2);
    expect(entry.seconds).toBeLessThanOrEqual(7341 + 2);
  });
});

// --- Test 3: the classifier folds the narrowest gap into min_width --------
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

describe("classifyStep: kookabus P02 through-cut carries the true width", () => {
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
  test("min_width 0.361 (not the 1.438 bbox lie) and perimeter 57.84 (not 83.294)", async () => {
    const tmp = join(tmpdir(), "through-cut-overcut-test");
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
    const dir = jobDirFromPath(tmp);
    const stepPath = join(REPO, "test/external/kookabus_bra20_out/parts/P02_P02.step");
    const result = await teardown.track(classifyStep(kernel, stepPath, CLASSIFY_CONFIG, dir));
    const part = result.parts[0]!;
    const tc = part.layers.find((l) => l.layer === "THROUGH_CUT");
    expect(tc).toBeDefined();
    expect(tc!.est.min_width_mm).toBeCloseTo(0.361, 3);
    expect(tc!.est.perimeter_mm).toBeCloseTo(57.84, 2);
    expect(tc!.est.loop_count).toBe(4);
    // v426estfinish: the through-cut est carries the loop shrink
    // (merged sum, like pockets) so estFinish prices the inward
    // offset contour, never the centred perimeter.
    expect(typeof tc!.est.shrink).toBe("number");
    expect(tc!.est.shrink!).toBeGreaterThan(0);
  }, 180_000);
});

// --- Test 4: the generator honours the overcut ----------------------------
// Minimal single-part P02 job dir: the repo's P02 DXF plus a hand-written
// job.json whose plan assigns EM0.50 at overcut 0.0695 (the fixed plan).
// On base the generator offsets by the full tool radius (0.25), so loop
// 2 (inradius 0.2184) skips -- RED. After the fix it offsets by wallOff
// 0.1705 and all four loops emit with no skips.
describe("toolpathsEnvelope: the through-cut is actually generated", () => {
  test("all four loops emit, no skips, motion > 0", () => {
    const jobDir = join(tmpdir(), "through-cut-overcut-job");
    rmSync(jobDir, { recursive: true, force: true });
    mkdirSync(jobDir, { recursive: true });
    copyFileSync(
      join(REPO, "test/external/kookabus_bra20_out/parts/P02_P02/P02_P02.dxf"),
      join(jobDir, "through-cut.dxf"),
    );
    const job = {
      layers: [
        {
          layer: "THROUGH_CUT",
          operation: "profile",
          start_depth: 0,
          cut_depth: 11.9,
          segment_count: 983,
          est: { perimeter_mm: 57.84, min_width_mm: 0.361, depth_mm: 11.9, loop_count: 4 },
        },
      ],
      parts: null,
      z_top: 11.9,
      cut_order: ["profile"],
      tool_plan: {
        chosen: "A",
        plans: [
          {
            tools: [
              {
                id: "EM0.50",
                kind: "endmill",
                dia_mm: 0.5,
                feed_mm_s: 8,
                plunge_mm_s: 2.67,
                spindle_rpm: 20000,
                stepdown_mm: 0.25,
                stepover_mm: 0.2,
              },
            ],
            layers: [
              {
                operation: "profile",
                kind: "endmill",
                layer: "THROUGH_CUT",
                tool_id: "EM0.50",
                allowance_mm: 0,
                overcut_mm_per_side: 0.0695,
                tabs: { count: 3, length_mm: 5, thickness_mm: 1 },
              },
            ],
          },
        ],
      },
    };
    writeFileSync(join(jobDir, "job.json"), JSON.stringify(job, null, 2));
    const result = toolpathsEnvelope(jobDir) as {
      ok: boolean;
      error?: string;
      message?: string;
      toolpaths?: {
        operations: { layer: string; moves: unknown[] }[];
        skipped: { layer: string; loop: number; reason: string }[];
        motion_time_s: number;
        stats: { operations: number; moves: number };
      };
    };
    expect(result.ok).toBe(true);
    const tp = result.toolpaths!;
    const tcOps = tp.operations.filter((o) => o.layer === "THROUGH_CUT");
    expect(tcOps.length).toBeGreaterThan(0);
    expect(tcOps.reduce((n, o) => n + o.moves.length, 0)).toBeGreaterThan(0);
    const tcSkipped = tp.skipped.filter((s) => s.layer === "THROUGH_CUT");
    expect(tcSkipped).toEqual([]);
    expect(tp.motion_time_s).toBeGreaterThan(0);
  });
});
