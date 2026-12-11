// Stacked re-pin (v426stack57): bullslotpitch+bullmrrpitch both pitch;
// absorbed pins re-measured fresh on the stacked tree.
// v426bullpitchisland (islandcollapse §4.4 residual): the
// island set model steps its rings at the raw stepover, but
// the generator's pocketRings caps the ring pitch at the
// tool's floor radius when 0 < floorR < stepover (bull-nose
// floor coverage, V4.17: pitch = floorR; flat floorR = R;
// ball-nose / V-bit floorR = 0, never capped). A bull-nose
// island pocket therefore flies far more rings than the
// estimator prices.
//
// Measured on base a0f3ee6 (probe in
// ~/workspace/tmp-scratch/v426bullpitchisland/, outer R40 /
// island R25 concentric, depth 3 one level, gap 5, feed 30,
// plunge 10, stepover 2.54; flown = generator envelope
// feed/30 + plunge/10 + rapid/50):
//   flat EM6.35:        est 48.969, flown 48.769
//   bull BR6.35R2.00 (floorR 1.175): est 48.969 (identical
//     to flat — the model never reads the corner radius),
//     flown 75.929. Gap -26.960 s (-36% of flown).
//   bull R2 + child R10 set: est 54.351, flown 83.530.
//   bull R2, eccentric island R15 @ (60,50): est 88.980,
//     flown 165.877 (finer pitch also multiplies the
//     clipped-run entries).
//   flat stepover 3.81 > toolR: est 42.055, flown 42.237
//     (generator caps pitch at toolR 3.175).
//   ball-nose stepover 3.81: est 42.055, flown 41.855
//     (floorR 0 — no cap; a naive toolR-corner formula
//     would wrongly cap it like the flat tool).
//   bull R0.50 (floorR 2.675 > stepover): flown = flat.
// Post-fix pins are the entry-model arithmetic at
// pitch = min(stepover, floorR) (analytic replica validated
// exact against base estPocket at pitch = stepover on every
// geometry below), cross-checked against flown: bull R2
// 76.129 vs flown 75.929 (+0.200, the same systematic
// rapid-model residual as flat +0.200), child 83.730 vs
// 83.530, eccentric 166.093 vs 165.877, flat-wide 42.437 vs
// 42.237.
//
// Run: bun test lib/pipeline/est_pocket_island_bull_pitch.test.ts
import { describe, test, expect } from "bun:test";
import {
  estPocket,
  makeBullNosePlanTool,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { PlanTool, ToolplanConfig } from "../model/index.ts";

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
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};

const st = toolplanSettings(CFG);
st._part_z_top = {};

function layer(opts: { child?: boolean; eccentric?: boolean; depth?: number } = {}): PlanInputLayer {
  const depth = opts.depth ?? 3;
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: {
      // Hand outer-minus-island area, per island variant
      // (v426areawitnessproof: the eccentric R15 island kept
      // the concentric R25 net area 3063.053, an internally
      // inconsistent record the area witness refuses; the
      // consistent net is pi*(1600-225). Pin unchanged —
      // the island model does not price from area.)
      area_mm2: opts.eccentric ? 4319.69 : 3063.053,
      perimeter_mm: 251.327,
      min_width_mm: 15,
      depth_mm: depth,
      corner_angles_deg: [],
      bbox_mm: [10, 10, 90, 90],
      shrink: 6.283,
      loop_count: 1,
      notches: [],
      island_count: 1,
      islands: [
        opts.eccentric
          ? { perim_mm: 94.248, bbox_mm: [45, 35, 75, 65], start_mm: [75, 50], outward_mm: [1, 0] }
          : { perim_mm: 157.08, bbox_mm: [25, 25, 75, 75], start_mm: [75, 50], outward_mm: [1, 0] },
      ],
      start_mm: [90, 50],
      winding_ccw: true,
      ...(opts.child
        ? {
            child_outers: [
              { bbox_mm: [40, 40, 60, 60], perimeter_mm: 62.832, shrink: 6.283, start_mm: [60, 50] },
            ],
          }
        : {}),
    },
  } as PlanInputLayer;
}

const flat = makeEndmill(6.35, st);
const bull2 = makeBullNosePlanTool(6.35, 2, st); // floorR 1.175 < stepover 2.54
const est = (tool: PlanTool, opts?: Parameters<typeof layer>[0], allowance = 0, overcut = 0) =>
  estPocket(layer(opts), tool, st, null, allowance, overcut);

describe("island set pitch = generator pitch (floorR cap)", () => {
  test("bull-nose rings step at floorR, not stepover", () => {
    expect(est(bull2)).toBeCloseTo(76.129288909, 6);
  });

  test("child ring set steps at floorR too", () => {
    expect(est(bull2, { child: true })).toBeCloseTo(83.73049749, 6);
  });

  test("eccentric island: finer pitch multiplies clipped-run entries", () => {
    expect(est(bull2, { eccentric: true })).toBeCloseTo(166.092681933, 6);
  });

  test("allowance and overcut move wallOff, pitch stays floorR", () => {
    expect(est(bull2, {}, 0.5, 0)).toBeCloseTo(69.475295903, 6);
    expect(est(bull2, {}, 0, 0.5)).toBeCloseTo(82.976799221, 6);
  });

  test("multi-level: pitch applies on every level (depth 8, 3 passes)", () => {
    expect(est(bull2, { depth: 8 })).toBeCloseTo(214.92827492099977, 6);
    expect(est(bull2, { depth: 8, child: true })).toBeCloseTo(237.02006250700452, 6);
  });

  test("flat tool with stepover > toolR caps pitch at toolR (generator floorR = R)", () => {
    const flatWide = { ...flat, stepover_mm: 3.81 };
    expect(est(flatWide)).toBeCloseTo(42.436713909, 6);
    expect(est(flatWide, { child: true })).toBeCloseTo(47.461818324, 6);
    // Drill profile is flat too (profileForPlanTool).
    expect(est({ ...flatWide, kind: "drill" as const })).toBeCloseTo(42.436713909, 6);
  });

  test("no cap when floorR >= stepover: flat, bull R0.50, bull floorR == stepover", () => {
    expect(est(flat)).toBeCloseTo(48.969351575, 6);
    expect(est(makeBullNosePlanTool(6.35, 0.5, st))).toBeCloseTo(48.969351575, 6);
    expect(est(makeBullNosePlanTool(6.35, 0.635, st))).toBeCloseTo(48.969351575, 6);
  });

  test("ball-nose / V-bit floorR is 0 — never capped, even at wide stepover", () => {
    const wide = { ...flat, stepover_mm: 3.81 };
    expect(est({ ...wide, kind: "ball-nose" as const })).toBeCloseTo(42.054676742, 6);
    expect(est({ ...wide, kind: "v-bit" as const, angle_deg: 90 })).toBeCloseTo(42.054676742, 6);
  });

  test("bull-nose with absent / NaN / >= R corner radius invents no cap", () => {
    // The generator refuses absent/NaN/>R loudly
    // (profileForPlanTool / makeBullNose); rc == R is a
    // ball-nose profile (floorR 0). The estimator must not
    // invent a floor radius for any of them: stepover
    // pricing stands (wide stepover makes an invented
    // toolR cap visible).
    const wide = { ...bull2, stepover_mm: 3.81 };
    const noRc: PlanTool = { ...wide };
    delete noRc.corner_radius_mm;
    for (const tool of [
      noRc,
      { ...wide, corner_radius_mm: Number.NaN },
      { ...wide, corner_radius_mm: 3.175 },
      { ...wide, corner_radius_mm: 4 },
    ]) {
      expect(est(tool)).toBeCloseTo(42.054676742, 6);
    }
  });
});
