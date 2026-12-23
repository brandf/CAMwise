// V4.24 slice 1: classifier corner_angles_deg emission.
// Unit tests for pocketCornerAngles (the V3 _pocket_corner_angles
// port) + end-to-end emission checks on the two fixtures whose
// factor the estimator prices: kookabus D21.20 (a rectangle —
// four 90-degree corners, factor sqrt(2)) and container D6.00
// (a lone circle — no corners, factor 1.0).
//
// Run: bun test lib/pipeline/corner-angles.test.ts (~6 s, kernel
// init dominates; the classify itself is <1 s per part).
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep, pocketCornerAngles, type PartManifest } from "./classify.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ResolvedConfig } from "../model/config.ts";
import type { ClassSeg } from "../geometry/index.ts";

const REPO = new URL("../../", import.meta.url).pathname;
const TMP = join(tmpdir(), "corner-angles-test");

// The parity runner's config (lib/pipeline/classify.test.ts):
// no material, tol 0.01, no min-tool, no --only, all orientation
// penalties zero — the classification matches the bench.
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

function line(x1: number, y1: number, x2: number, y2: number): ClassSeg {
  return { kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } };
}

function expectAngles(got: number[], want: number[]): void {
  expect(got.length).toBe(want.length);
  got.forEach((g, i) => expect(g).toBeCloseTo(want[i]!, 3));
}

describe("pocketCornerAngles (V3 _pocket_corner_angles port)", () => {
  test("rectangle (CCW): four 90-degree corners, in wire order", () => {
    const segs = [
      line(0, 0, 10, 0),
      line(10, 0, 10, 5),
      line(10, 5, 0, 5),
      line(0, 5, 0, 0),
    ];
    expectAngles(pocketCornerAngles(segs), [90, 90, 90, 90]);
  });

  test("rectangle (CW): the same interior angles", () => {
    const segs = [
      line(0, 0, 0, 5),
      line(0, 5, 10, 5),
      line(10, 5, 10, 0),
      line(10, 0, 0, 0),
    ];
    expectAngles(pocketCornerAngles(segs), [90, 90, 90, 90]);
  });

  test("right triangle: 45, 45, 90 in wire order", () => {
    const segs = [line(0, 0, 10, 0), line(10, 0, 0, 10), line(0, 10, 0, 0)];
    expectAngles(pocketCornerAngles(segs), [45, 45, 90]);
  });

  test("obtuse + acute corners: 111.801, 68.199, 90, 90", () => {
    const segs = [
      line(0, 0, 10, 0),
      line(10, 0, 12, 5),
      line(12, 5, 0, 5),
      line(0, 5, 0, 0),
    ];
    expectAngles(pocketCornerAngles(segs), [111.801, 68.199, 90, 90]);
  });

  test("lone circle: no corners", () => {
    expect(pocketCornerAngles([{ kind: "circle", c: { x: 0, y: 0 }, r: 30 }])).toEqual([]);
  });

  test("empty outline: no corners", () => {
    expect(pocketCornerAngles([])).toEqual([]);
  });

  test("stadium (2 lines + 2 arcs): one 90 per arc, nothing for the line-arc junctions", () => {
    const segs: ClassSeg[] = [
      line(0, 0, 10, 0),
      { kind: "arc", c: { x: 10, y: 2.5 }, r: 2.5, a0: -90, a1: 90 },
      line(10, 5, 0, 5),
      { kind: "arc", c: { x: 0, y: 2.5 }, r: 2.5, a0: 90, a1: 270 },
    ];
    expectAngles(pocketCornerAngles(segs), [90, 90]);
  });

  test("collinear split edge: the 0-degree turn is not a corner", () => {
    const segs = [
      line(0, 0, 5, 0),
      line(5, 0, 10, 0),
      line(10, 0, 10, 5),
      line(10, 5, 0, 5),
      line(0, 5, 0, 0),
    ];
    expectAngles(pocketCornerAngles(segs), [90, 90, 90, 90]);
  });
});

describe("classifier emission (end to end)", () => {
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

  async function layerEst(fixture: string, stepPath: string, layerName: string) {
    const jobDir = join(TMP, fixture);
    rmSync(jobDir, { recursive: true, force: true });
    mkdirSync(jobDir, { recursive: true });
    const result: { parts: PartManifest[] } = await teardown.track(classifyStep(
      kernel,
      stepPath,
      CONFIG,
      jobDirFromPath(jobDir),
    ));
    const layer = result.parts
      .flatMap((p) => p.layers)
      .find((l) => l.layer === layerName);
    expect(layer).toBeDefined();
    return layer!.est;
  }

  // POCKET_D2.40 is the D21.20 outline: the same slot (area
  // 37.31, perim 45.2, shrink 8.0) the job prices as D21.20
  // (depth 21.2 = 18.8 + 2.4) — the per-part classify names
  // it D2.40 (its depth below the D18.80 floor). Asserting
  // the angles here proves the factor the estimator prices on
  // D21.20; the five-job re-plan proves the factor lands on
  // the job layer itself.
  test("kookabus D2.40 (= D21.20 outline) emits [90, 90, 90, 90] (factor sqrt(2))", async () => {
    const est = await layerEst(
      "kookabus",
      join(REPO, "docs-v4/bench/runs/jobs/kookabus/parts/P01_P01.step"),
      "POCKET_D2.40",
    );
    expect(est.corner_angles_deg).toEqual([90, 90, 90, 90]);
    expect(est.shrink).toBeCloseTo(8, 9); // suite-debt: exact-emission shrink sum float (7.999999999999999), not a value change
  }, 30000);

  test("container D6.00 emits [] (lone circle, factor 1.0)", async () => {
    const est = await layerEst(
      "container",
      join(REPO, "docs-v4/bench/runs/jobs/container/parts/P01_P01.step"),
      "POCKET_D6.00",
    );
    expect(est.corner_angles_deg).toEqual([]);
  }, 30000);
});
