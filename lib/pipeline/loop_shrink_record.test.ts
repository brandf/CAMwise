// loops[]-only equal-share approximation
// (loopsminwidthpartial §4.2, v426loopshrinkrecord).
//
// A loops[]-only record (no loop_rings) prices each loop's
// contour with the EQUAL offset share —
// perimeter_mm + (contourPerim - perim)/contours — in both
// estProfile and estFinish. When the loops' shrink_i are
// unequal that share is not the flown contour: 35.4/shrink 8
// + 209.949/shrink 2pi fly contours 10/190 at EM6.35, the
// equal share prices 12.725/187.275. Census on base
// fbc6db86 (battery §0): estProfile depth 6 under-prices
// the loop_rings oracle by 0.003038 s (tabbed 0.001389,
// EM1.59 tabbed depth 11.9 0.000381), estFinish depth 8 by
// 0.016583 s (EM1.59 depth 11.9 0.006065); a degenerate
// contour_i -5 beside 205.400 prices equal-share
// -2.274/202.675, estFinish under by 0.090769 s. The
// partial-vanish form of the same gap (survivor contour
// 22.726 priced vs 20.000 flown) is loopsminwidthpartial
// §4.2 itself; its drop proof is not in this tree, so the
// record + the two base consumers land here and the drop
// reads the same field at composition. Stored five-job
// layers carry no loops[]/loop_rings at all (grep census),
// so the stored replan cannot move; exposure is fresh /
// stored-hand plans carrying loops[] without rings.
//
// Fix form: ThroughCutLoopRecord gains per-loop `shrink`
// (classifier emits loopShrink(tc.poly), the loop_rings
// value; merge concatenates records and layout translation
// spreads them, so the field rides both). estProfile /
// estFinish price contour_i = perim_i -
// shrinkFactor(shrink_i)*wallOff (pocket/through-cut) when
// every record carries a finite non-negative shrink and
// the shrink sum matches the merged est within 3 dp
// rounding (the loop_rings consistency guard); a hairpin
// shrink_i prices Steiner for that loop only. Outer
// profiles keep the equal outward-factor share (shrink is
// the inward factor). Absent/mixed/hostile/mismatched
// shrink falls back to today's equal share, byte-identical.
//
// Run: bun test lib/pipeline/loop_shrink_record.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdirSync, rmSync } from "fs";
import { join } from "path";
import {
  estProfile,
  estFinish,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";
import type { ThroughCutLoopRecord } from "../model/job.ts";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep, mergeLayerEstimate } from "./classify.ts";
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
const tool = makeEndmill(6.35, stOff);
const tool159 = makeEndmill(1.5875, stOff);

const ring = (perim_mm: number, shrink: number) => ({
  perim_mm,
  shrink,
  notches: [],
  collapse_mm: 9999,
});
type LoopRec = ThroughCutLoopRecord & { shrink?: number };
const loop = (perimeter_mm: number, shrink?: number, x = 0): LoopRec => ({
  min_width_mm: 8,
  perimeter_mm,
  start_mm: [x, 0] as [number, number],
  ...(shrink !== undefined ? { shrink } : {}),
});

function layer(
  name: string,
  operation: PlanInputLayer["operation"],
  est: PlanInputLayer["est"],
  depth: number,
): PlanInputLayer {
  return {
    layer: name,
    operation,
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: { depth_mm: depth, ...est },
  };
}
const tc = (est: PlanInputLayer["est"], depth = 6) =>
  layer("THROUGH_CUT", "profile", est, depth);

// Unequal shrink: contours 10/190 exact, 12.725/187.275
// equal-share. Merged shrink 14.283 is the 3 dp rounding
// of 8 + 2pi.
const EST = { perimeter_mm: 245.349, loop_count: 2, shrink: 14.283 };
const LOOPS_EQ = [loop(35.4, undefined, 0), loop(209.949, undefined, 100)];
const LOOPS_SH = [loop(35.4, 8, 0), loop(209.949, 2 * Math.PI, 100)];
const RINGS = [ring(35.4, 8), ring(209.949, 2 * Math.PI)];

describe("loops[] per-loop shrink prices the exact contour", () => {
  test("estProfile: loops+shrink == loop_rings oracle, +0.003038 vs equal share", () => {
    const equal = estProfile(tc({ ...EST, loops: LOOPS_EQ }), tool, stOff);
    const exact = estProfile(tc({ ...EST, loops: LOOPS_SH }), tool, stOff);
    const oracle = estProfile(
      tc({ ...EST, loops: LOOPS_EQ, loop_rings: RINGS }), tool, stOff);
    expect(exact).toBeCloseTo(oracle, 12);
    expect(exact - equal).toBeCloseTo(0.003038, 6);
  });

  test("estProfile tabbed + cross-shift EM1.59: oracle-exact", () => {
    const equalT = estProfile(tc({ ...EST, loops: LOOPS_EQ }), tool, stTabs);
    const exactT = estProfile(tc({ ...EST, loops: LOOPS_SH }), tool, stTabs);
    const oracleT = estProfile(
      tc({ ...EST, loops: LOOPS_EQ, loop_rings: RINGS }), tool, stTabs);
    expect(exactT).toBeCloseTo(oracleT, 12);
    expect(exactT - equalT).toBeCloseTo(0.001389, 6);
    const equal159 = estProfile(tc({ ...EST, loops: LOOPS_EQ }, 11.9), tool159, stTabs);
    const exact159 = estProfile(tc({ ...EST, loops: LOOPS_SH }, 11.9), tool159, stTabs);
    const oracle159 = estProfile(
      tc({ ...EST, loops: LOOPS_EQ, loop_rings: RINGS }, 11.9), tool159, stTabs);
    expect(exact159).toBeCloseTo(oracle159, 12);
    expect(exact159 - equal159).toBeCloseTo(0.000381, 6);
  });

  test("estFinish through-cut + pocket: oracle-exact, +0.016583 vs equal share", () => {
    for (const [name, op] of [["THROUGH_CUT", "profile"], ["POCKET", "pocket"]] as const) {
      const mk = (est: PlanInputLayer["est"]) => layer(name, op, est, 8);
      const sib = op === "pocket" ? [] : undefined;
      const equal = estFinish(mk({ ...EST, loops: LOOPS_EQ }), tool, stOff, sib);
      const exact = estFinish(mk({ ...EST, loops: LOOPS_SH }), tool, stOff, sib);
      const oracle = estFinish(
        mk({ ...EST, loops: LOOPS_EQ, loop_rings: RINGS }), tool, stOff, sib);
      expect(exact).toBeCloseTo(oracle, 12);
      expect(exact - equal).toBeCloseTo(0.016583, 6);
    }
    const equal159 = estFinish(tc({ ...EST, loops: LOOPS_EQ }, 11.9), tool159, stOff);
    const exact159 = estFinish(tc({ ...EST, loops: LOOPS_SH }, 11.9), tool159, stOff);
    expect(exact159 - equal159).toBeCloseTo(0.006065, 6);
  });

  test("degenerate contour_i <= 0: exact skip form, finish +0.090769 vs equal share", () => {
    // Contours -5 / 205.400 exact; equal share
    // -2.274/202.675 resurrects/shortens the flown loop.
    const est = { perimeter_mm: 245.749, loop_count: 2, shrink: 14.283 };
    const loopsEq = [loop(20.4, undefined, 0), loop(225.349, undefined, 100)];
    const loopsSh = [loop(20.4, 8, 0), loop(225.349, 2 * Math.PI, 100)];
    const rings = [ring(20.4, 8), ring(225.349, 2 * Math.PI)];
    const equalF = estFinish(tc({ ...est, loops: loopsEq }, 8), tool, stOff);
    const exactF = estFinish(tc({ ...est, loops: loopsSh }, 8), tool, stOff);
    const oracleF = estFinish(
      tc({ ...est, loops: loopsEq, loop_rings: rings }, 8), tool, stOff);
    expect(exactF).toBeCloseTo(oracleF, 12);
    expect(exactF - equalF).toBeCloseTo(0.090769, 6);
    const exactP = estProfile(tc({ ...est, loops: loopsSh }), tool, stOff);
    const oracleP = estProfile(
      tc({ ...est, loops: loopsEq, loop_rings: rings }), tool, stOff);
    expect(exactP).toBeCloseTo(oracleP, 12);
  });

  test("hairpin shrink_i prices Steiner for that loop only (rings oracle)", () => {
    const est = { perimeter_mm: 245.349, loop_count: 2, shrink: 7e15 + 8 };
    const loopsSh = [loop(35.4, 8, 0), loop(209.949, 7e15, 100)];
    const rings = [ring(35.4, 8), ring(209.949, 7e15)];
    const exact = estFinish(tc({ ...est, loops: loopsSh }, 8), tool, stOff);
    const oracle = estFinish(
      tc({ ...est, loops: LOOPS_EQ, loop_rings: rings }, 8), tool, stOff);
    expect(exact).toBeCloseTo(oracle, 12);
  });

  test("controls: absent/mixed/hostile/mismatched shrink = equal share byte-identical", () => {
    const equalP = estProfile(tc({ ...EST, loops: LOOPS_EQ }), tool, stOff);
    const equalF = estFinish(tc({ ...EST, loops: LOOPS_EQ }, 8), tool, stOff);
    const hostile: LoopRec[][] = [
      [loop(35.4, 8, 0), loop(209.949, undefined, 100)], // mixed missing
      [loop(35.4, NaN, 0), loop(209.949, 2 * Math.PI, 100)],
      [loop(35.4, -8, 0), loop(209.949, 22.283, 100)], // sum-preserving negative
      [loop(35.4, Infinity, 0), loop(209.949, 2 * Math.PI, 100)],
      [loop(35.4, 8, 0), loop(209.949, 9, 100)], // shrink-sum mismatch
    ];
    for (const loops of hostile) {
      expect(estProfile(tc({ ...EST, loops }), tool, stOff)).toBe(equalP);
      expect(estFinish(tc({ ...EST, loops }, 8), tool, stOff)).toBe(equalF);
    }
    // Perim-sum mismatch: records rejected whole — the
    // shrink-bearing form prices exactly as the same
    // records without shrink (even split + starts).
    const perimBadSh = [loop(35.4, 8, 0), loop(200, 2 * Math.PI, 100)];
    const perimBadEq = [loop(35.4, undefined, 0), loop(200, undefined, 100)];
    expect(estProfile(tc({ ...EST, loops: perimBadSh }), tool, stOff))
      .toBe(estProfile(tc({ ...EST, loops: perimBadEq }), tool, stOff));
    expect(estFinish(tc({ ...EST, loops: perimBadSh }, 8), tool, stOff))
      .toBe(estFinish(tc({ ...EST, loops: perimBadEq }, 8), tool, stOff));
    // Equal shrink: exact form IS the equal share.
    const estEq = { perimeter_mm: 250.8, loop_count: 2, shrink: 16 };
    const loopsEqSh = [loop(35.4, 8, 0), loop(215.4, 8, 100)];
    const loopsNoSh = [loop(35.4, undefined, 0), loop(215.4, undefined, 100)];
    expect(estProfile(tc({ ...estEq, loops: loopsEqSh }), tool, stOff))
      .toBe(estProfile(tc({ ...estEq, loops: loopsNoSh }), tool, stOff));
    expect(estFinish(tc({ ...estEq, loops: loopsEqSh }, 8), tool, stOff))
      .toBe(estFinish(tc({ ...estEq, loops: loopsNoSh }, 8), tool, stOff));
    // Outer profile: shrink is the inward factor — the
    // equal outward share stands with or without it.
    const outer = (est: PlanInputLayer["est"]) =>
      layer("PROFILE_THRU", "profile", est, 8);
    expect(estFinish(outer({ ...EST, loops: LOOPS_SH }), tool, stOff))
      .toBe(estFinish(outer({ ...EST, loops: LOOPS_EQ }), tool, stOff));
    expect(estProfile(layer("PROFILE_THRU", "profile", { ...EST, loops: LOOPS_SH }, 6), tool, stOff))
      .toBe(estProfile(layer("PROFILE_THRU", "profile", { ...EST, loops: LOOPS_EQ }, 6), tool, stOff));
  });

  test("merge concatenates loops records with shrink intact", () => {
    const e0: PlanInputLayer["est"] = { perimeter_mm: 35.4, shrink: 8, loops: [loop(35.4, 8, 0)] };
    mergeLayerEstimate(e0, {
      perimeter_mm: 209.949, shrink: 6.283,
      loops: [loop(209.949, 6.283, 100)],
    });
    expect(e0.loops).toHaveLength(2);
    expect((e0.loops![0] as LoopRec).shrink).toBe(8);
    expect((e0.loops![1] as LoopRec).shrink).toBe(6.283);
  });
});

// Classifier emission: the THROUGH_CUT loops[] record
// carries this wire's shrink (machined: single wire,
// perim 68, shrink 8 — the loop_rings value).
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

describe("classifier: THROUGH_CUT loops[] carries shrink", () => {
  let kernel: Kernel;
  const teardown = createKernelTeardown();
  beforeAll(async () => {
    kernel = await createKernel();
  }, 60_000);
  afterAll(() => {
    teardown.dispose(kernel);
  });

  test("machined THROUGH_CUT loops[0].shrink = 8", async () => {
    const repo = new URL("../../", import.meta.url).pathname;
    const dir = join(repo, "..", "tmp-scratch", "v426loopshrinkrecord", "classify-test");
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const r = await teardown.track(classifyStep(
      kernel,
      join(repo, "test/machined.step"),
      CONFIG,
      jobDirFromPath(dir),
    ));
    const tcLayer = r.parts[0]!.layers.find((l) => l.layer === "THROUGH_CUT")!;
    expect(tcLayer.est.loops).toHaveLength(1);
    expect(tcLayer.est.loops![0]!.perimeter_mm).toBe(68);
    expect((tcLayer.est.loops![0] as LoopRec).shrink).toBe(8);
  }, 60_000);
});
