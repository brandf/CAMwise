// Island finish contours do not price kink joins
// (kinkfinish §4.3, v426kinkislandjoins).
//
// The generator flies offsetLoop(island, +d) at every island
// contour site (rough/filled d = toolR + allowance, finish
// d = toolR). The estimator priced every site Steiner,
// perim + 2*pi*d, and IslandRecord carried no contour fields.
//
// Measured §0 (battery_v426kinkislandjoins_2026-12-10.log,
// probe ~/workspace/tmp-scratch/v426kinkislandjoins/probe.ts,
// offsetLoop flown vs forms, EM6.35 d = 3.175):
//   kink30  (no reflex): flown 147.802, Steiner exact — the
//     2*pi cap absorbs the kink excess 2*(2*tan(15deg)-
//     30deg in rad)*d = 0.078; subtracting the excess from
//     Steiner would UNDER-price by that 0.078.
//   kinkL30 (one reflex corner): flown 154.892, Steiner
//     over by 1.363 = reflex deficit 1.285 + kink excess
//     0.078. The exact outward factor F = 5.879 (the
//     islandsteinerconcave contour_factor, DONE awaiting the
//     stacked cohort) removes the deficit and leaves the
//     excess: factor price 154.971, over by 0.078.
//     min(F - excess_in_window, 2*pi) is exact: 154.892.
//   kinkL8: window starts d ~7.42, so at d = 3.175 no excess
//     subtracts (factor resid 0.0005, miter regime).
//
// So the kink descriptor alone cannot price: without F the
// cap case and the reflex case are indistinguishable, and
// the safe price is Steiner (exact convex, over reflex —
// the deficit is islandsteinerconcave's term). This slice
// threads kink_joins_out onto island records and subtracts
// the excess in islandContourLen only when contour_factor
// is present and below the cap (a capped factor 6.283 is
// ambiguous: F_miter may sit above 2*pi with the excess
// already absorbed, so no subtraction there — bounded
// over-price <= excess*d in the small-deficit band).
// Absent fields price Steiner exactly as today.
//
// Run: bun test lib/pipeline/island_kink_joins.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFinish,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { islandKinkJoinsOut } from "./classify.ts";
import type { ClassSeg } from "../geometry/index.ts";
import type { ToolplanConfig } from "../model/index.ts";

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
const tool = makeEndmill(6.35, st);

const KINK30: [number, number, number][] = [
  [0.524, 0.295, 9999],
  [0.524, 0.295, 1347.116],
];

function island(extra: Record<string, unknown> = {}) {
  return {
    // kinkL30 island: perim 136.305, F_miter 5.879 (§0).
    perim_mm: 136.305,
    bbox_mm: [0, 0, 40, 40] as [number, number, number, number],
    start_mm: [40, 20] as [number, number],
    outward_mm: [1, 0] as [number, number],
    ...extra,
  };
}

function pocket(est: PlanInputLayer["est"]): PlanInputLayer {
  return {
    layer: "POCKET_D8.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 8,
    est,
  };
}

const OUTER = { perimeter_mm: 240, depth_mm: 8, loop_count: 1 };

// Island increment over the island-less pocket: contour
// helical + flat at feed 30, one plunge 5/10, one inter-
// contour rapid (5 + 8 + 10)/50.
function increment(contour: number): number {
  return (contour + Math.hypot(contour, 8)) / 30 + 0.5 + 0.46;
}

function islandIncrement(extra: Record<string, unknown>): number {
  const withIsland = pocket({
    ...OUTER, island_count: 1, islands: [island(extra)],
  });
  return estFinish(withIsland, tool, st) - estFinish(pocket({ ...OUTER }), tool, st);
}

describe("estFinish: island kink joins price with contour_factor", () => {
  test("kinkL30 factor + kink descriptor: flown contour 154.892", () => {
    expect(
      islandIncrement({ contour_factor: 5.879, kink_joins_out: KINK30 }),
    ).toBeCloseTo(increment(154.892), 3);
  });

  test("control: factor alone keeps the kink excess (154.971)", () => {
    expect(islandIncrement({ contour_factor: 5.879 })).toBeCloseTo(
      increment(136.305 + 5.879 * 3.175), 3,
    );
  });

  test("control: kink descriptor alone prices Steiner (cap case indistinguishable)", () => {
    // kink30 no-reflex flown == Steiner exactly (§0); without
    // contour_factor the estimator cannot tell it from
    // kinkL30, so it must not subtract.
    expect(islandIncrement({ kink_joins_out: KINK30 })).toBeCloseTo(
      increment(136.305 + 2 * Math.PI * 3.175), 3,
    );
  });

  test("control: capped factor 6.283 + kink prices Steiner (excess absorbed)", () => {
    expect(
      islandIncrement({ contour_factor: 6.283, kink_joins_out: KINK30 }),
    ).toBeCloseTo(increment(136.305 + 2 * Math.PI * 3.175), 3);
  });

  test("control: window excluding toolR subtracts nothing (kinkL8 form)", () => {
    expect(
      islandIncrement({
        contour_factor: 5.854,
        kink_joins_out: [[0.14, 7.416, 9999], [0.14, 7.416, 9999]],
      }),
    ).toBeCloseTo(increment(136.305 + 5.854 * 3.175), 3);
  });

  test("hostile: bogus kink entries / factor price Steiner, never NaN", () => {
    const steiner = increment(136.305 + 2 * Math.PI * 3.175);
    for (const extra of [
      { contour_factor: 5.879, kink_joins_out: [[Number.NaN, 0, 9999]] },
      { contour_factor: 5.879, kink_joins_out: [[-0.5, 0, 9999]] },
      { contour_factor: 5.879, kink_joins_out: [[3.5, 0, 9999]] },
      { contour_factor: 5.879, kink_joins_out: [[0.524, 9, 1]] },
      { contour_factor: Number.NaN, kink_joins_out: KINK30 },
      { contour_factor: -100, kink_joins_out: KINK30 },
    ]) {
      const got = islandIncrement(extra as Record<string, unknown>);
      expect(Number.isFinite(got)).toBe(true);
      // Bogus kink with a usable factor prices the factor;
      // bogus factor prices Steiner. Neither subtracts.
      expect(got).toBeGreaterThanOrEqual(
        Math.min(steiner, increment(136.305 + 5.879 * 3.175)) - 1e-9,
      );
    }
  });
});

describe("classifier: islandKinkJoinsOut descriptor", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
    kind: "line",
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  });
  const arc = (cx: number, cy: number, r: number, a0: number, a1: number): ClassSeg => ({
    kind: "arc",
    c: { x: cx, y: cy },
    r,
    a0,
    a1,
  });
  const kinkL = (d: number): ClassSeg[] => {
    const t = Math.tan((d * Math.PI) / 180);
    return [
      line(0, 36 * t, 36, 0),
      arc(36, 4, 4, -90, 0),
      line(40, 4, 40 - 16 * t, 20),
      line(40 - 16 * t, 20, 20, 20),
      line(20, 20, 20, 40),
      line(20, 40, 0, 40),
      line(0, 40, 0, 36 * t),
    ];
  };

  test("kinkL30 island: two junctions, inward-rounded window", () => {
    expect(islandKinkJoinsOut(kinkL(30))).toEqual(KINK30);
  });

  test("tangent / rect island: no descriptor", () => {
    expect(islandKinkJoinsOut(kinkL(0))).toEqual([]);
    expect(
      islandKinkJoinsOut([
        line(0, 0, 20, 0), line(20, 0, 20, 20),
        line(20, 20, 0, 20), line(0, 20, 0, 0),
      ]),
    ).toEqual([]);
  });
});

describe("v426islandkinkagg: island kink aggregate guard", () => {
  const rep = (n: number, e: [number, number, number]) =>
    Array.from({ length: n }, () => e);
  const steiner = increment(136.305 + 2 * Math.PI * 3.175);
  const factor = increment(136.305 + 5.879 * 3.175);

  test("controls: pair / 20x / gated-off 600 / delta-0 600 unmoved", () => {
    expect(
      islandIncrement({ contour_factor: 5.879, kink_joins_out: KINK30 }),
    ).toBeCloseTo(increment(154.892), 3);
    // 20 x [0.524,0,9999]: excess 0.247 < F, stands.
    expect(
      islandIncrement({
        contour_factor: 5.879,
        kink_joins_out: rep(20, [0.524, 0, 9999]),
      }),
    ).toBeCloseTo(11.246, 3);
    // Gated-off entries are not charged and do not trigger.
    expect(
      islandIncrement({
        contour_factor: 5.879,
        kink_joins_out: rep(600, [0.524, 9, 10]),
      }),
    ).toBeCloseTo(factor, 3);
    // Delta 0 (rounded hairline classifier form) subtracts 0.
    expect(
      islandIncrement({
        contour_factor: 5.879,
        kink_joins_out: rep(600, [0, 0, 9999]),
      }),
    ).toBeCloseTo(factor, 3);
    // Capped factor (legit gear/comb form): no subtraction.
    expect(
      islandIncrement({
        contour_factor: 6.283,
        kink_joins_out: rep(600, [0.524, 0, 9999]),
      }),
    ).toBeCloseTo(steiner, 3);
  });

  test("bogus aggregate: excess past contour_factor prices Steiner", () => {
    // Headline: 600 x [0.524,0,9999], excess sum 7.397 > F
    // 5.879, factor-after -1.518 — prices 9.734 on base vs
    // factor 11.298 / Steiner 11.384.
    expect(
      islandIncrement({
        contour_factor: 5.879,
        kink_joins_out: rep(600, [0.524, 0, 9999]),
      }),
    ).toBeCloseTo(steiner, 3);
    // Boundary: 476 entries excess 5.868 < F stands (factor
    // 0.011); 477 excess 5.881 > F falls back.
    expect(
      islandIncrement({
        contour_factor: 5.879,
        kink_joins_out: rep(476, [0.524, 0, 9999]),
      }),
    ).toBeCloseTo(
      increment(136.305 + (5.879 - 476 * (2 * Math.tan(0.262) - 0.524)) * 3.175),
      3,
    );
    expect(
      islandIncrement({
        contour_factor: 5.879,
        kink_joins_out: rep(477, [0.524, 0, 9999]),
      }),
    ).toBeCloseTo(steiner, 3);
  });

  test("bogus per-entry / above-cap factor / malformed price Steiner", () => {
    // Single delta 3.14 (term ~2516 > 1000 cap) at large
    // perim: exact > 0 on base, under-prices.
    const big = (extra: Record<string, unknown>) => {
      const isl = { ...island(extra), perim_mm: 10000 };
      const withIsland = pocket({ ...OUTER, island_count: 1, islands: [isl] });
      return estFinish(withIsland, tool, st) - estFinish(pocket({ ...OUTER }), tool, st);
    };
    expect(big({ contour_factor: 5.879, kink_joins_out: [[3.14, 0, 9999]] }))
      .toBeCloseTo(big({}), 3);
    // Factor above the emitted cap band (99) with excess
    // pulling it below 2*pi: no subtraction, Steiner cap.
    expect(
      islandIncrement({
        contour_factor: 99,
        kink_joins_out: rep(7500, [0.524, 0, 9999]),
      }),
    ).toBeCloseTo(steiner, 3);
    // Malformed entry: Steiner, never a throw.
    expect(
      islandIncrement({ contour_factor: 5.879, kink_joins_out: [5] }),
    ).toBeCloseTo(steiner, 3);
  });
});
