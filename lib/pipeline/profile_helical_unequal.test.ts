// estProfile helical delta even-splits the merged contour
// across loops (helical3d §4.1, v426helicalunequal).
//
// hypot(perim_i, drop) is convex in perim_i, so the even
// split under-prices unequal loops (Jensen): contours
// 10+190 at drop 3 fly hypot(10,3)+hypot(190,3) = 200.464
// mm, the even split prices 2*hypot(100,3) = 200.090 —
// 0.374 mm / 0.012467 s at feed 30 per later level, measured
// fresh on base f9d3b6e (battery §0). The real case is
// kookabus P02's THROUGH_CUT: fresh classify per-loop
// perimeters 10.688/23.339/7.399/16.414 (merged 57.840,
// shrink hairpin-exploded), EM1.59, depth 11.9 tab 1 — the
// even split under-prices the helical delta by ~0.148 s
// (Steiner per loop) on that layer alone. Stored bench
// layers carry no per-loop records, so the five-job replan
// is unchanged; the fix is classifier emission + estimator.
//
// Fix form: the classifier carries per-loop records on the
// THROUGH_CUT est (loop_rings: perim_mm + shrink per wire,
// merge concatenates like pockets), and estProfile prices
// the later-level delta as the per-loop hypot sum —
// through-cut contour_i = perim_i - shrinkFactor(shrink_i)
// * wallOff (exact linear model; a hairpin shrink_i prices
// Steiner for that loop only), outer contour_i = perim_i +
// (contourPerim - perim)/contours (equal outward-factor
// share; the per-loop factor is not carried). Records are
// used only when complete and consistent (length ==
// loop_count > 1, perim/shrink sums match the merged est
// within 3 dp rounding); a degenerate contour_i <= 0 loop
// (generator skips it) contributes no helical length.
// Without loop_rings, loops[].perimeter_mm (already emitted
// on through-cuts) prices the same sum with the equal
// offset share; with neither, the even split stands.
//
// Run: bun test lib/pipeline/profile_helical_unequal.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdirSync, readFileSync, rmSync } from "fs";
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
const stTabs = toolplanSettings({
  ...CFG,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 1 },
});
stTabs._part_z_top = {};
// EM6.35: feed 30, stepdown 3. EM1.59: feed 8, stepdown 0.79375.
const tool = makeEndmill(6.35, stOff);
const tool159 = makeEndmill(1.5875, stOff);

const ring = (perim_mm: number, shrink: number) => ({
  perim_mm,
  shrink,
  notches: [],
  collapse_mm: 9999,
});

function layer(name: string, est: PlanInputLayer["est"], depth: number): PlanInputLayer {
  return {
    layer: name,
    operation: "profile",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: { depth_mm: depth, ...est },
  };
}

describe("estProfile: unequal loops price the per-loop hypot sum", () => {
  test("through-cut contours 10+190, unequal shrink: +0.012467 s vs even split", () => {
    // contour_i = perim_i - shrink_i*3.175: 35.4-8*3.175=10,
    // 209.949-2pi*3.175=190; merged perim 245.349, shrink
    // 14.283, contourPerim 200. Depth 6, one later level,
    // drop 3. The equal offset share (loops[] allocation)
    // would price contours 12.725/187.275 — the shrink_i
    // form is the exact one and must win when rings exist.
    // No loops[] either side: the baseline is the true even
    // split (loops[] alone would already price the equal
    // offset share — pinned separately below).
    const est = { perimeter_mm: 245.349, loop_count: 2, shrink: 14.283 };
    const even = estProfile(layer("THROUGH_CUT", est, 6), tool, stOff);
    const perLoop = estProfile(
      layer("THROUGH_CUT", { ...est, loop_rings: [ring(35.4, 8), ring(209.949, 2 * Math.PI)] }, 6),
      tool,
      stOff,
    );
    // Merged shrink rounds to 14.283 (14.283185...), so
    // contourPerim is 200.0006, not 200 — the diff carries
    // that rounding in both terms; pin the flown form.
    const c1 = 35.4 - 8 * 3.175;
    const c2 = 209.949 - 2 * Math.PI * 3.175;
    const per = (245.349 - 14.283 * 3.175) / 2;
    const flown =
      (Math.hypot(c1, 3) - c1 + (Math.hypot(c2, 3) - c2) - 2 * (Math.hypot(per, 3) - per)) / 30;
    expect(perLoop - even).toBeCloseTo(flown, 9);
    expect(perLoop - even).toBeCloseTo(0.012467, 6);
  });

  test("negative shrink_i (sum-preserving) is bogus: even split stands", () => {
    // v426ramphorizshrinkdist: genuine loopShrink is
    // abs-valued; -8 + 22.283 sums to the merged 14.283 but
    // the negative record cannot be genuine, and Steiner
    // substitution for it breaks the contour sum. Records
    // rejected, even split prices.
    const est = { perimeter_mm: 245.349, loop_count: 2, shrink: 14.283 };
    const even = estProfile(layer("THROUGH_CUT", est, 6), tool, stOff);
    const bogus = estProfile(
      layer("THROUGH_CUT", { ...est, loop_rings: [ring(35.4, -8), ring(209.949, 22.283)] }, 6),
      tool,
      stOff,
    );
    expect(bogus).toBeCloseTo(even, 9);
  });

  test("outer contours 30+190 (equal factor share): +0.003050 s vs even split", () => {
    // Steiner contourPerim = perim + 2pi*3.175*2 = 220 with
    // perim 180.102; contour_i = perim_i + 19.949.
    const perim = 220 - 2 * Math.PI * 3.175 * 2;
    const est = { perimeter_mm: perim, loop_count: 2 };
    const even = estProfile(layer("PROFILE_THRU", est, 6), tool, stOff);
    const perLoop = estProfile(
      layer(
        "PROFILE_THRU",
        { ...est, loop_rings: [ring(30 - 2 * Math.PI * 3.175, 8), ring(190 - 2 * Math.PI * 3.175, 8)] },
        6,
      ),
      tool,
      stOff,
    );
    expect(perLoop - even).toBeCloseTo(0.00305, 6);
  });

  test("kookabus scale: 4 unequal loops, one hairpin shrink, EM1.59 tab 1", () => {
    // Fresh-classify perimeters; shrink_i synthetic with the
    // hairpin on loop 3 (merged shrink exploded, contourPerim
    // Steiner-all 37.891). Per-loop contours 4.338/16.989/
    // 2.412/10.064 (hairpin loop Steiner, the rest exact).
    // 13 later levels, drops 0.79375 x12 + 0.58125.
    const perims = [10.688, 23.339, 7.399, 16.414];
    const shrinks = [8, 8, 7e15, 8];
    const est = { perimeter_mm: 57.84, loop_count: 4, shrink: 7e15 + 24 };
    const even = estProfile(layer("THROUGH_CUT", est, 11.9), tool159, stTabs);
    const perLoop = estProfile(
      layer("THROUGH_CUT", { ...est, loop_rings: perims.map((p, i) => ring(p, shrinks[i]!)) }, 11.9),
      tool159,
      stTabs,
    );
    const wall = tool159.dia_mm / 2;
    const cs = perims.map((p, i) => p - (shrinks[i]! <= 1000 ? shrinks[i]! : 2 * Math.PI) * wall);
    const perC = (57.84 - 2 * Math.PI * wall * 4) / 4;
    let diffMm = 0;
    for (let li = 1; li < 14; li++) {
      const drop = Math.min((li + 1) * tool159.stepdown_mm, 10.9) - li * tool159.stepdown_mm;
      diffMm +=
        cs.reduce((s, c) => s + Math.hypot(c, drop) - c, 0) -
        4 * (Math.hypot(perC, drop) - perC);
    }
    expect(perLoop - even).toBeCloseTo(diffMm / tool159.feed_mm_s, 9);
    expect(perLoop - even).toBeCloseTo(0.182348, 6);
  });

  test("loops[]-only fallback: equal offset share prices 10+190", () => {
    // No loop_rings (pre-emission fresh layer): loops[]
    // perimeters with the equal share — exact here because
    // both loops shrink 8. Same starts both sides, so only
    // the helical term moves.
    const loops = [
      { min_width_mm: 5, perimeter_mm: 35.4, start_mm: [0, 0] as [number, number] },
      { min_width_mm: 50, perimeter_mm: 215.4, start_mm: [100, 0] as [number, number] },
    ];
    const est = { perimeter_mm: 250.8, loop_count: 2, shrink: 16 };
    const even = estProfile(layer("THROUGH_CUT", est, 6), tool, stOff);
    // loops[] also moves the rapids (starts vs nominal) —
    // compare against the same starts with equal perimeters.
    const equalLoops = estProfile(
      layer(
        "THROUGH_CUT",
        {
          ...est,
          loops: loops.map((l) => ({ ...l, perimeter_mm: 125.4 })),
        },
        6,
      ),
      tool,
      stOff,
    );
    const perLoop = estProfile(layer("THROUGH_CUT", { ...est, loops }, 6), tool, stOff);
    expect(perLoop - equalLoops).toBeCloseTo(0.012467, 6);
    expect(even).toBeGreaterThan(0);
  });

  test("hostile: degenerate contour_i <= 0 loop contributes no helical length", () => {
    // Contours -5 + 205 (perim_i 20.4/230.4, shrink 8/8):
    // the generator skips the -5 loop; the even split
    // resurrects phantom length for it. Per-loop delta is
    // hypot(205,3)-205 only — LESS than the even split.
    const est = { perimeter_mm: 250.8, loop_count: 2, shrink: 16 };
    const even = estProfile(layer("THROUGH_CUT", est, 6), tool, stOff);
    const perLoop = estProfile(
      layer("THROUGH_CUT", { ...est, loop_rings: [ring(20.4, 8), ring(230.4, 8)] }, 6),
      tool,
      stOff,
    );
    expect(perLoop - even).toBeCloseTo(-0.002268, 6);
  });

  test("controls: equal loops, single loop, inconsistent records price as today", () => {
    const est = { perimeter_mm: 250.8, loop_count: 2, shrink: 16 };
    const even = estProfile(layer("THROUGH_CUT", est, 6), tool, stOff);
    // Equal loops: per-loop sum == even split exactly.
    expect(
      estProfile(layer("THROUGH_CUT", { ...est, loop_rings: [ring(125.4, 8), ring(125.4, 8)] }, 6), tool, stOff),
    ).toBeCloseTo(even, 12);
    // Length mismatch, perim-sum mismatch, shrink-sum
    // mismatch, NaN shrink, negative perim: even split.
    for (const rings of [
      [ring(35.4, 8)],
      [ring(35.4, 8), ring(200, 8)],
      [ring(35.4, 8), ring(215.4, 9)],
      [ring(35.4, NaN), ring(215.4, 8)],
      [ring(-35.4, 8), ring(286.2, 8)],
    ]) {
      expect(
        estProfile(layer("THROUGH_CUT", { ...est, loop_rings: rings }, 6), tool, stOff),
      ).toBeCloseTo(even, 12);
    }
    // Single loop with a ring: unchanged (even == exact).
    const single = { perimeter_mm: 96, loop_count: 1, shrink: 8 };
    expect(
      estProfile(layer("THROUGH_CUT", { ...single, loop_rings: [ring(96, 8)] }, 10), tool, stOff),
    ).toBeCloseTo(estProfile(layer("THROUGH_CUT", single, 10), tool, stOff), 12);
  });
});

// Classifier emission: the THROUGH_CUT est carries one
// loop_rings record per wire (machined: single wire, perim
// 68, shrink 8 — the parity-ref re-baseline case).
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

describe("classifier: THROUGH_CUT est carries loop_rings", () => {
  let kernel: Kernel;
  // 60 s, matching the test below and the sibling kernel
  // hooks (b8 60000): createKernel alone is 2.6 s solo
  // and overruns bun's 5 s hook default under parallel
  // load — see the decision pin at the end of this file.
  // Leg-timeout-safe teardown (v426dispose16suites): a
  // timed-out leg keeps a live kernel until it settles;
  // normal teardown still disposes synchronously.
  const teardown = createKernelTeardown();
  beforeAll(async () => {
    kernel = await createKernel();
  }, 60_000);
  afterAll(() => {
    // Guarded: if the hook ever fails, dispose must not
    // mask it with a secondary undefined-kernel failure.
    teardown.dispose(kernel);
  });

  test("machined THROUGH_CUT loop_rings = [{perim 68, shrink 8}]", async () => {
    const repo = new URL("../../", import.meta.url).pathname;
    const dir = join(repo, "..", "tmp-scratch", "v426helicalunequal", "classify-test");
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const r = await teardown.track(classifyStep(
      kernel,
      join(repo, "test/machined.step"),
      CONFIG,
      jobDirFromPath(dir),
    ));
    const tc = r.parts[0]!.layers.find((l) => l.layer === "THROUGH_CUT")!;
    expect(tc.est.loop_rings).toHaveLength(1);
    expect(tc.est.loop_rings![0]!.perim_mm).toBe(68);
    expect(tc.est.loop_rings![0]!.shrink).toBe(8);
    expect(tc.est.loop_rings![0]!.notches).toEqual([]);
    expect(tc.est.loop_rings![0]!.collapse_mm).toBeGreaterThan(0);
  }, 60_000);
});

// Decision pin (v426helicalhooktimeout): the classifier
// describe's kernel beforeAll must carry an explicit
// >= 60 s timeout, the sibling pattern (b8 60000;
// b13/b14/b15 180000). Census at base 919b377: 18
// createKernel beforeAll hooks in lib/**/*.test.ts, only
// 4 with an explicit timeout, 14 on bun's 5 s hook
// default. createKernel alone measures 2.62-2.69 s solo
// and 2.82-5.94 s for the first call under 4-way parallel
// load (Dec 10, 2026) — over half the default before any
// contention, so the default hook times out under the
// parallel harness load (base run: hook timeout at
// 5000.92 ms, 6 pass / 2 fail, the second failure the
// afterAll dispose of the never-assigned kernel). The
// classifier test below already carries 60_000; the hook
// that feeds it must not be the tighter bound. No
// assertion/pin values change — test-infra only.
describe("decision pin: kernel hook timeout >= 60 s", () => {
  test("classifier beforeAll carries an explicit >= 60_000 ms timeout", () => {
    const src = readFileSync(new URL(import.meta.url), "utf-8");
    // The hook's closing `}, <timeout>);` right after the
    // createKernel assignment; absent (5 s default) or a
    // bogus smaller value both fail this pin.
    const m = src.match(/createKernel\(\);\s*\},\s*([\d_]+)\)/);
    expect(m).not.toBeNull();
    expect(Number(m![1]!.replaceAll("_", ""))).toBeGreaterThanOrEqual(60_000);
  });
});
