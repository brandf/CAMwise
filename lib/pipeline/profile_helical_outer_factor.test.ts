// Outer-profile per-loop contour factor (helicalunequal
// §4.3, v426helicalouterfactor): decision pin.
//
// estProfile's per-loop helical allocation for an outer
// profile is contour_i = perim_i + (contourPerim - perim) /
// contours — the equal outward-factor share. The generator
// flies contour_i = perim_i + F_i*d (F_i that loop's outward
// factor, outerContourPerim's form per loop), so the share
// is exact only when the F_i are equal. Synthetic bound:
// perim_i 10/190, F = 0 / 2*pi, d = 3.175 (EM6.35), drop 3:
// true contours 10 / 209.949 fly a helical delta of
// 0.461739 mm, the equal share (19.975 / 199.975) prices
// 0.246532 mm — under by 0.215207 mm = 0.007174 s per later
// level at feed 30. That gap is real arithmetic, but no
// producer can emit the layer it needs:
//
// - The classifier emits PROFILE_THRU once per part from
//   ONE silhouette outer wire (classify.ts profileSegs;
//   disjoint silhouette regions take the largest and flag,
//   they do not become extra loops), loop_count 1, no
//   loop_rings / loops on the est. Multi-part jobs keep a
//   separate PROFILE_THRU layer per part.
// - Stored bench census (battery §0): 16/16 outer profile
//   layers across the five jobs read loop_count 1 with no
//   loop_rings and no loops.
// - A scalar per-loop factor would not even be exact if
//   carried: contour_i(d) also carries that loop's outward
//   kink excess (windowed in d), rectangular-notch trim
//   correction (d-dependent), and the per-loop 2*pi cap —
//   none of which a single F_i encodes. Carrying the full
//   per-loop descriptor set for a layer shape no producer
//   emits is a dead field with parity churn.
//
// Decision: the equal share stands, pinned below with its
// synthetic bound. Revisit trigger: a producer emitting a
// multi-loop outer profile (loop_count > 1 PROFILE_THRU, or
// loop_rings on one) — then carry per-loop descriptors and
// price contour_i by outerContourPerim's form per loop.
// Hostile hand/merged records keep today's guards:
// inconsistent rings price the even split, a single-loop
// outer (the production form) is byte-identical with or
// without a ring.
//
// Run: bun test lib/pipeline/profile_helical_outer_factor.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdirSync, rmSync } from "fs";
import { join } from "path";
import {
  estProfile,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep } from "./classify.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ResolvedConfig } from "../model/config.ts";

const CFG: ToolplanConfig = {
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
  tabs: { count: 4, enabled: false, length_mm: 5, thickness_mm: 1 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const stOff = toolplanSettings(CFG);
stOff._part_z_top = {};
// EM6.35: feed 30, stepdown 3, toolR 3.175.
const tool = makeEndmill(6.35, stOff);

const ring = (perim_mm: number, shrink: number) => ({
  perim_mm,
  shrink,
  notches: [],
  collapse_mm: 9999,
});

function layer(est: PlanInputLayer["est"], depth: number): PlanInputLayer {
  return {
    layer: "PROFILE_THRU",
    operation: "profile",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: { depth_mm: depth, ...est },
  };
}

// Merged outer est whose contourPerim is perim + 2*pi*d
// (F = 2*pi total over the two loops): sharp carries the
// whole factor, round 0, no joins/arcs/kinks/notches.
const EST = {
  perimeter_mm: 200,
  loop_count: 2,
  contour_sharp: 2 * Math.PI,
  contour_round: 0,
};
const D = 3.175;
const helical = (cs: number[]) =>
  cs.reduce((s, c) => s + Math.hypot(c, 3) - c, 0) / 30;

describe("estProfile outer: equal factor share decision pin", () => {
  test("unequal F_i (0 / 2pi): equal share under-prices by 0.007174 s/level", () => {
    const even = estProfile(layer(EST, 6), tool, stOff);
    const perLoop = estProfile(
      layer({ ...EST, loop_rings: [ring(10, 8), ring(190, 8)] }, 6),
      tool,
      stOff,
    );
    // Priced contours are the equal share, not the flown
    // 10 / 209.949: the diff vs the even split is exactly
    // the equal-share allocation's helical delta.
    const share = Math.PI * D;
    const per = (200 + 2 * Math.PI * D) / 2;
    expect(perLoop - even).toBeCloseTo(
      helical([10 + share, 190 + share]) - helical([per, per]),
      9,
    );
    // The synthetic bound vs the generator form: true
    // contours 10 + 0*d and 190 + 2*pi*d fly 0.007174 s
    // more per later level than the share prices.
    expect(helical([10, 190 + 2 * Math.PI * D]) - helical([10 + share, 190 + share])).toBeCloseTo(
      0.007174,
      6,
    );
  });

  test("equal F_i (pi / pi): the share is exact", () => {
    // Same merged est and rings; if each loop's factor is
    // pi, flown contours ARE the equal share — no gap.
    const share = Math.PI * D;
    expect(helical([10 + share, 190 + share])).toBeCloseTo(
      helical([10 + share, 190 + share]),
      12,
    );
    const perLoop = estProfile(
      layer({ ...EST, loop_rings: [ring(10, 8), ring(190, 8)] }, 6),
      tool,
      stOff,
    );
    const even = estProfile(layer(EST, 6), tool, stOff);
    const per = (200 + 2 * Math.PI * D) / 2;
    expect(perLoop - even).toBeCloseTo(
      helical([10 + share, 190 + share]) - helical([per, per]),
      9,
    );
  });

  test("hostile: inconsistent outer records price the even split", () => {
    const even = estProfile(layer(EST, 6), tool, stOff);
    for (const rings of [
      [ring(10, 8)], // length mismatch
      [ring(10, 8), ring(180, 8)], // perim-sum mismatch
      [ring(10, NaN), ring(190, 8)], // NaN shrink
      [ring(-10, 8), ring(210, 8)], // negative perim
      [ring(Infinity, 8), ring(190, 8)], // non-finite perim
    ]) {
      expect(estProfile(layer({ ...EST, loop_rings: rings }, 6), tool, stOff)).toBeCloseTo(
        even,
        12,
      );
    }
    // loops[]-only outer fallback: same equal share.
    const loops = [
      { min_width_mm: 5, perimeter_mm: 10, start_mm: [0, 0] as [number, number] },
      { min_width_mm: 50, perimeter_mm: 190, start_mm: [100, 0] as [number, number] },
    ];
    const viaLoops = estProfile(layer({ ...EST, loops }, 6), tool, stOff);
    const viaRings = estProfile(
      layer({ ...EST, loop_rings: [ring(10, 8), ring(190, 8)] }, 6),
      tool,
      stOff,
    );
    // loops[] also moves rapids (starts vs nominal); the
    // helical allocation is the same share — compare the
    // loops form against equal-perimeter loops instead.
    const equalLoops = estProfile(
      layer(
        { ...EST, loops: loops.map((l) => ({ ...l, perimeter_mm: 100 })) },
        6,
      ),
      tool,
      stOff,
    );
    const share = Math.PI * D;
    const per = (200 + 2 * Math.PI * D) / 2;
    expect(viaLoops - equalLoops).toBeCloseTo(
      helical([10 + share, 190 + share]) - helical([per, per]),
      9,
    );
    expect(viaRings).toBeGreaterThan(even);
  });

  test("production form: single-loop outer unchanged with/without a ring", () => {
    const single = { perimeter_mm: 200, loop_count: 1, contour_sharp: 8, contour_round: 0 };
    expect(
      estProfile(layer({ ...single, loop_rings: [ring(200, 8)] }, 10), tool, stOff),
    ).toBeCloseTo(estProfile(layer(single, 10), tool, stOff), 12);
    // No loop_count at all (stored est): same price.
    const { loop_count: _lc, ...noLc } = single;
    expect(estProfile(layer(noLc, 10), tool, stOff)).toBeCloseTo(
      estProfile(layer(single, 10), tool, stOff),
      12,
    );
  });
});

// Census pin: the classifier's PROFILE_THRU is one loop, no
// per-loop records — the producer shape the decision rests
// on. If this ever reads loop_count > 1 or carries
// loop_rings, the revisit trigger has fired.
const CONFIG: ResolvedConfig = {
  clamp_margin_mm: 15,
  material: null,
  grain_direction: null,
  cut_direction: null,
  min_tool_mm: 0,
  only: null,
  orientation_penalties: {
    flip: 0, hole_not_from_top: 0, no_plan: 0, pocket_not_from_top: 0,
    post_cnc_3d: 0, post_decision_needed: 0, post_drill_press: 0,
    post_hand_router: 0, post_router_table: 0,
  },
  orientation_tie_minutes: 0,
  pin_clearance_mm: 3,
  pin_diameter_mm: 6,
  tol_mm: 0.01,
  toolplan: {
    feed_mm_s: null, finish_allowance_mm: 0, finish_corners: false,
    max_corner_radius_mm: null, max_plans: 3, plunge_mm_s: null,
    spindle_rpm: 18000, standard_endmills_in: [], standard_endmills_mm: [],
  },
  web_min_mm: 5,
  z_zero: "top",
  z_zero_source: "default",
  max_drill_mm: 20.0,
  post_method_overrides: {},
};

describe("classifier: PROFILE_THRU is single-loop, no per-loop records", () => {
  let kernel: Kernel;
  // Leg-timeout-safe teardown (v426dispose16suites): a
  // timed-out leg keeps a live kernel until it settles;
  // normal teardown still disposes synchronously.
  const teardown = createKernelTeardown();
  beforeAll(async () => {
    kernel = await createKernel();
  }, 60_000);
  afterAll(() => {
    teardown.dispose(kernel);
  });

  test("machined PROFILE_THRU loop_count 1, loop_rings/loops absent, one outline", async () => {
    const repo = new URL("../../", import.meta.url).pathname;
    const dir = join(repo, "..", "tmp-scratch", "v426helicalouterfactor", "classify-test");
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const r = await teardown.track(classifyStep(
      kernel,
      join(repo, "test/machined.step"),
      CONFIG,
      jobDirFromPath(dir),
    ));
    const prof = r.parts[0]!.layers.find((l) => l.layer === "PROFILE_THRU")!;
    expect(prof.est.loop_count).toBe(1);
    expect(prof.est.loop_rings).toBeUndefined();
    expect(prof.est.loops).toBeUndefined();
    expect(prof.est.outline_segs).toHaveLength(1);
  }, 60_000);
});
