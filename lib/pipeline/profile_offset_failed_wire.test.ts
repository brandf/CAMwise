// Offset-failed wire: tab distribution drops it but
// contour/helical/entry terms still charge the merged
// contour (tabbedlobesplit §4.2, v426offsetfailedwire).
//
// Generator truth (buildProfile, toolpaths.ts): a through-cut
// wire whose inward offsetLoopAll(loop, -wallOff) returns []
// flies nothing — no contour, no entry plunge, no rapids, no
// bottom traversal, no tabs (kookabus P02 at EM1.59 +
// overcut 0.075: all four wires offset_failed/tool_too_large,
// flown nothing; fresh-classify estProfile on base 19d97c2
// charges 384.0926 s, tabs 3x5x1 — battery §0). The estimator
// has no record of that: loop_rings.collapse_mm is the
// NON-trimming offsetLoop threshold, and a pinched wire whose
// lobes survive flies past it (dumbbell 8+8 neck1: collapse
// 2.249, lobes fly at wallOff 3.175, none at 6.35), so
// collapse alone must never zero a wire.
//
// Fix form: loop_rings[].lobe_collapse_mm — the smallest wall
// offset proven to produce no lobe from offsetLoopAll itself
// (bisection on the generator's own call, ceil 3 dp, 9999
// never; the collapse_mm convention mirrored to the trimming
// offsetter). estProfile drops a wire with
// lobe_collapse_mm <= wallOff from every term (contour,
// helical, entry, rapids path/ret, bottom, tab distribution,
// reposition) when the loop_rings record is complete and
// consistent; all wires failed prices exactly 0. Absent /
// hostile / inconsistent records price as today — stored
// bench jobs carry no loop_rings at all, so the five-job
// re-plan is unchanged (battery §3).
//
// Each case pins the survivor-only layer (the same est with
// the failed wire removed by hand): post-fix the two prices
// are identical, because the generator flies exactly the
// survivors. RED on base by the named deltas; controls pass
// on both trees.
//
// Run: bun test lib/pipeline/profile_offset_failed_wire.test.ts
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
import { offsetLoopAll } from "../geometry/offset.ts";
import type { Loop, Pt } from "../geometry/loops.ts";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { classifyStep } from "./classify.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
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
  tabs: { count: 3, enabled: true, length_mm: 5, thickness_mm: 1 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);
st._part_z_top = {};
// EM12.7: feed 30, plunge 10, stepdown 3, wallOff 6.35.
// EM6.35: wallOff 3.175.
const tool127 = makeEndmill(12.7, st);
const tool635 = makeEndmill(6.35, st);

const ring = (perim_mm: number, shrink: number, lobe?: number) =>
  ({
    perim_mm,
    shrink,
    notches: [],
    collapse_mm: 9999,
    ...(lobe !== undefined ? { lobe_collapse_mm: lobe } : {}),
  }) as NonNullable<PlanInputLayer["est"]["loop_rings"]>[number];

function layer(
  name: string,
  est: PlanInputLayer["est"],
  depth = 10,
): PlanInputLayer {
  return {
    layer: name,
    operation: "profile",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: { depth_mm: depth, ...est },
  };
}

// Wire A: 40x40 rect (perim 160, shrink 8, contour at EM12.7
// 160-8*6.35 = 109.2, flies). Wire B: 8x8 rect (perim 32,
// shrink 8, lobe collapse 4.01 < wallOff 6.35, flies nothing).
const loopA = { min_width_mm: 40, perimeter_mm: 160, start_mm: [0, 0] as [number, number] };
const loopB = { min_width_mm: 8, perimeter_mm: 32, start_mm: [100, 0] as [number, number] };
const estAB: PlanInputLayer["est"] = {
  perimeter_mm: 192,
  loop_count: 2,
  shrink: 16,
  loop_rings: [ring(160, 8, 20), ring(32, 8, 4.01)],
  loops: [loopA, loopB],
};
const estAOnly: PlanInputLayer["est"] = {
  perimeter_mm: 160,
  loop_count: 1,
  shrink: 8,
  loop_rings: [ring(160, 8, 20)],
  loops: [loopA],
};

describe("generator: offsetLoopAll empty is the flown-nothing form", () => {
  const poly = (pts: Pt[]): Loop => ({
    layer: "",
    closed: true,
    segs: pts.map((p, i) => ({
      kind: "line" as const,
      p1: p,
      p2: pts[(i + 1) % pts.length]!,
    })),
  });
  const rect8 = poly([
    { x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 8 }, { x: 0, y: 8 },
  ]);
  // Dumbbell 8+8, neck 1, corridor 4 (perim 70).
  const dumb = poly([
    { x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 3.5 }, { x: 12, y: 3.5 },
    { x: 12, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 8 }, { x: 12, y: 8 },
    { x: 12, y: 4.5 }, { x: 8, y: 4.5 }, { x: 8, y: 8 }, { x: 0, y: 8 },
  ]);
  test("rect 8x8: no lobe at wallOff 6.35, one at 3.175", () => {
    expect(offsetLoopAll(rect8, -6.35)).toHaveLength(0);
    expect(offsetLoopAll(rect8, -3.175)).toHaveLength(1);
  });
  test("dumbbell 8+8 neck1: lobes fly at 3.175 past collapse, none at 6.35", () => {
    expect(offsetLoopAll(dumb, -3.175)).toHaveLength(2);
    expect(offsetLoopAll(dumb, -6.35)).toHaveLength(0);
  });
});

describe("estProfile: offset-failed wire drops from every term", () => {
  test("one wire fails, sibling flies: prices the survivor only (-18.003333 s)", () => {
    const both = estProfile(layer("THROUGH_CUT", estAB), tool127, st);
    const survivor = estProfile(layer("THROUGH_CUT", estAOnly), tool127, st);
    expect(survivor).toBeCloseTo(18.480747, 6); // +capramp 0.008
    expect(both).toBeCloseTo(survivor, 9);
  });

  test("all wires fail: exactly 0 (base charges 21.713806 s)", () => {
    const est: PlanInputLayer["est"] = {
      perimeter_mm: 64,
      loop_count: 2,
      shrink: 16,
      loop_rings: [ring(32, 8, 4.01), ring(32, 8, 4.01)],
      loops: [loopB, { ...loopB, start_mm: [0, 0] as [number, number] }],
    };
    expect(estProfile(layer("THROUGH_CUT", est), tool127, st)).toBe(0);
  });

  test("single wire fails: exactly 0 (base charges 2.156903 s)", () => {
    const est: PlanInputLayer["est"] = {
      perimeter_mm: 32,
      loop_count: 1,
      shrink: 8,
      loop_rings: [ring(32, 8, 4.01)],
      loops: [loopB],
    };
    expect(estProfile(layer("THROUGH_CUT", est), tool127, st)).toBe(0);
  });

  test("middle wire fails: rapids path/ret recompute over survivors (-13.503334 s)", () => {
    const loopA2 = { ...loopA, start_mm: [30, 0] as [number, number] };
    const est3: PlanInputLayer["est"] = {
      perimeter_mm: 352,
      loop_count: 3,
      shrink: 24,
      loop_rings: [ring(160, 8, 20), ring(32, 8, 4.01), ring(160, 8, 20)],
      loops: [loopA, loopB, loopA2],
    };
    const survivors: PlanInputLayer["est"] = {
      perimeter_mm: 320,
      loop_count: 2,
      shrink: 16,
      loop_rings: [ring(160, 8, 20), ring(160, 8, 20)],
      loops: [loopA, loopA2],
    };
    const survivor = estProfile(layer("THROUGH_CUT", survivors), tool127, st);
    expect(survivor).toBeCloseTo(43.761494, 6); // +capramp 2 contours 0.016
    expect(estProfile(layer("THROUGH_CUT", est3), tool127, st)).toBeCloseTo(
      survivor,
      9,
    );
  });

  test("pinched wire with surviving lobes is not dropped (dumbbell at EM6.35)", () => {
    // Lobe collapse 3.991 > wallOff 3.175: the wire flies its
    // lobes, so the record changes nothing at this tool; at
    // EM12.7 (wallOff 6.35) it flies nothing and prices 0.
    const est: PlanInputLayer["est"] = {
      perimeter_mm: 70,
      loop_count: 1,
      shrink: 10,
      loop_rings: [ring(70, 10, 3.991)],
      loops: [{ min_width_mm: 8, perimeter_mm: 70, start_mm: [0, 0] }],
    };
    const noRecord: PlanInputLayer["est"] = {
      ...est,
      loop_rings: [ring(70, 10)],
    };
    expect(estProfile(layer("THROUGH_CUT", est), tool635, st)).toBeCloseTo(
      estProfile(layer("THROUGH_CUT", noRecord), tool635, st),
      12,
    );
    expect(estProfile(layer("THROUGH_CUT", est), tool127, st)).toBe(0);
  });

  test("boundary: record == wallOff fails, record above wallOff flies", () => {
    const mk = (lobe: number): PlanInputLayer["est"] => ({
      perimeter_mm: 32,
      loop_count: 1,
      shrink: 8,
      loop_rings: [ring(32, 8, lobe)],
      loops: [loopB],
    });
    expect(estProfile(layer("THROUGH_CUT", mk(6.35)), tool127, st)).toBe(0);
    // Record above wallOff, but the 8x8 wire's shrunk
    // contour is non-positive and offsetLoopAll is empty
    // at wallOff 6.35 (generator test above): flown 0.
    expect(estProfile(layer("THROUGH_CUT", mk(6.351)), tool127, st)).toBe(0);
  });

  test("overcut moves wallOff across the record", () => {
    // EM12.7 overcut 2.0: wallOff 6.35-2.0-0.01 = 4.34 >= 4.01
    // failed; overcut 2.35: wallOff 3.99 < 4.01 flies.
    const est: PlanInputLayer["est"] = {
      perimeter_mm: 32,
      loop_count: 1,
      shrink: 8,
      loop_rings: [ring(32, 8, 4.01)],
      loops: [loopB],
    };
    expect(estProfile(layer("THROUGH_CUT", est), tool127, st, 2.0)).toBe(0);
    expect(
      estProfile(layer("THROUGH_CUT", est), tool127, st, 2.35),
    ).toBeGreaterThan(0);
  });
});

describe("estProfile: absent/hostile/inconsistent records price as today", () => {
  const base = estProfile(
    layer("THROUGH_CUT", { ...estAB, loop_rings: [ring(160, 8), ring(32, 8)] }),
    tool127,
    st,
  );
  test("absent field on the failed wire: partial-vanish proof drops it", () => {
    // Perim 32 <= 2*pi*wallOff 39.9 proves wire B empty
    // (profilevanishloops) without the lobe field: survivor
    // price, not the merged phantom 36.576.
    expect(base).toBeCloseTo(18.480747, 6);
    const oneSided: PlanInputLayer["est"] = {
      ...estAB,
      loop_rings: [ring(160, 8, 20), ring(32, 8)],
    };
    expect(estProfile(layer("THROUGH_CUT", oneSided), tool127, st)).toBeCloseTo(
      base,
      12,
    );
  });
  test("hostile lobe_collapse values never invent a zero", () => {
    for (const lobe of [NaN, -1, 0, Infinity, 1e9]) {
      const est: PlanInputLayer["est"] = {
        ...estAB,
        loop_rings: [ring(160, 8, 20), ring(32, 8, lobe)],
      };
      expect(estProfile(layer("THROUGH_CUT", est), tool127, st)).toBeCloseTo(
        base,
        12,
      );
    }
  });
  test("incomplete or inconsistent loop_rings: price as today", () => {
    for (const rings of [
      [ring(32, 8, 4.01)],
      [ring(160, 8, 20), ring(32, 8, 4.01), ring(32, 8, 4.01)],
      [ring(150, 8, 20), ring(32, 8, 4.01)],
      [ring(160, 9, 20), ring(32, 8, 4.01)],
      [ring(160, NaN, 20), ring(32, 8, 4.01)],
      [ring(-160, 8, 20), ring(352, 8, 4.01)],
    ]) {
      const est: PlanInputLayer["est"] = { ...estAB, loop_rings: rings };
      // Incomplete/inconsistent records prove nothing:
      // merged phantom stands (36.576 + capramp/entry 0.018).
      expect(estProfile(layer("THROUGH_CUT", est), tool127, st)).toBeCloseTo(
        36.594041,
        6,
      );
    }
  });
  test("outer profile: inward record never applies", () => {
    const withRec = estProfile(layer("PROFILE_THRU", estAB), tool127, st);
    const without = estProfile(
      layer("PROFILE_THRU", { ...estAB, loop_rings: [ring(160, 8), ring(32, 8)] }),
      tool127,
      st,
    );
    expect(withRec).toBeCloseTo(without, 12);
  });
  test("no loop_rings at all (stored/hand plan): unchanged", () => {
    const est: PlanInputLayer["est"] = {
      perimeter_mm: 192,
      loop_count: 2,
      shrink: 16,
      loops: [loopA, loopB],
    };
    expect(estProfile(layer("THROUGH_CUT", est), tool127, st)).toBeCloseTo(
      36.594041,
      6,
    );
  });
});

// Classifier emission: the THROUGH_CUT loop_rings record
// carries lobe_collapse_mm (machined: single wire perim 68,
// collapse 4.026 — the lobe threshold of its 8 mm waist is
// ~4.01, just under the non-trimming collapse).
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

describe("classifier: THROUGH_CUT loop_rings carries lobe_collapse_mm", () => {
  let kernel: Kernel;
  const teardown = createKernelTeardown();
  beforeAll(async () => {
    kernel = await createKernel();
  });
  afterAll(() => {
    teardown.dispose(kernel);
  });

  test("machined THROUGH_CUT lobe_collapse_mm ~4.01", async () => {
    const repo = new URL("../../", import.meta.url).pathname;
    const dir = join(
      repo,
      "..",
      "tmp-scratch",
      "v426offsetfailedwire",
      "classify-test",
    );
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
    const lobe = (tc.est.loop_rings![0] as { lobe_collapse_mm?: number })
      .lobe_collapse_mm;
    expect(lobe).toBeGreaterThan(3.9);
    expect(lobe).toBeLessThan(4.1);
  }, 60_000);
});
