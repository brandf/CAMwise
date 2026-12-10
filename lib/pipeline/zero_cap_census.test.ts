// Zero-cap bound census (entryrampprice §4.2 residual,
// v426zerocapcensus): how far the corpus sits from the
// neighbour-tangent-to-start-disc limit, where the generator's
// level-0 lead-in cap is 0 and full-ramp pricing (entryExit
// anchor + estProfile lead-in term) is wrong by the whole
// rampLen. Census fresh on base a0f3ee6 (battery log §0):
// toolpathsEnvelope on scratch copies of the five stored bench
// jobs, flown approach vs rampLen = max(2*dia, 10) per outer
// profile. 16 lead-ins, 4 materially capped — container P01
// 17.700/25.400 (ratio 0.6969), real_container_auto P01 and
// eight_parts P02 11.350/12.700 (0.8937), eight_parts P04
// 11.8125/12.700 (0.9301); the other 12 fly the full ramp
// (ratio 1 within move rounding). Min ratio 0.6969, mean
// 0.9634, median 1, min cap 11.350 mm absolute. The worst
// realised shortfall is 30.3% of the zero-cap bound
// (container travel err 0.1540 s of the 0.5080 s EM12.70
// bound). Dia escalation (hostile, profile tool swapped in
// scratch copies): one standard size up, min ratio 0.4291
// (cap 8.175/19.050, real/eight P02); EM12.70 everywhere, min
// ratio 0.1969 with min cap still 5.000 mm — zero cap on the
// facing-edge geometry needs a ~17.7 mm tool on real/eight,
// beyond the standard list's 12.70 max. Exact capped pricing
// for placed plans is the open v426outlinethread line (not in
// this base; outline_segs absent here) — these pins govern
// the full-ramp fallback that remains wherever no capped
// length is threaded (stored/old layers, pre-layout
// pre-plans, unknown neighbour, multi-loop profile), and
// they stay true after that line lands: a direct entryExit
// with no threaded length prices the full ramp there too.
//
// Decision record (M2): no pricing change in this slice —
// exact capped pricing for placed plans is already built on
// the open v426outlinethread line, and duplicating it here
// would collide at stack time; the full-ramp fallback bound
// above is accepted for the paths that line deliberately
// leaves full (stored/old, pre-layout, unknown neighbour,
// multi-loop). Revisit trigger — extend exact pricing into a
// fallback path, or refuse the layout, when a fresh census
// on chosen plans shows ANY of: min cap ratio < 0.50 (half
// the ramp eaten; EM12.70 travel err beyond 0.254 s, combined
// beyond 0.677 s), any cap < 2.000 mm absolute (near
// plunge-at-start, an entry-steepness problem in the
// generator itself), or mean abs entry-travel error
// > 0.10 s/job (entryrampprice trigger, retained). Today:
// min ratio 0.6969, min cap 11.350 mm, mean abs 0.0448 s/job
// — no leg trips, but the ratio margin is one dia step: the
// one-size-up hostile census already crosses 0.50 (0.4291),
// so a larger-dia chosen plan on a tight layout is the
// expected first trip. The bbox-rect cap is never the fix
// (rectCap <= outlineCap overshoots the flown entry wherever
// the outline recedes from its bbox corner).
//
// Run: bun test lib/pipeline/zero_cap_census.test.ts
import { describe, test, expect } from "bun:test";
import {
  entryExit,
  makeEndmill,
  orderTravelMm,
  toolplanSettings,
  type AssignedEntry,
  type PlanInputLayer,
} from "./toolplan.ts";

const st = toolplanSettings({
  feed_mm_s: 30,
  plunge_mm_s: 10,
  standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125],
  standard_endmills_mm: [],
  tabs: { enabled: false, count: 4, length_mm: 5, thickness_mm: 3 },
} as never);
const RAPID = 50;
const FEED = 30;

// Synthetic anchor F=(50,20), u=(+1,0) (entry_ramp_price
// geometry): exit = F + toolR*u, entry = exit + rampLen*u.
function profile(dia: number): AssignedEntry {
  const layer = `P${dia}_PROFILE_THRU`;
  return {
    layer,
    operation: "profile",
    tool: makeEndmill(dia, st),
    tool_id: `EM${dia}`,
    kind: "endmill",
    note: "",
    seconds: 10,
    allowance_mm: 0,
    overcut_mm_per_side: 0,
    depends_on_entry: null,
    _L: {
      layer,
      operation: "profile",
      start_depth: 0,
      cut_depth: 1,
      est: {
        bbox_mm: [0, 0, 50, 40],
        start_mm: [50, 20],
        outward_mm: [1, 0],
      } as PlanInputLayer["est"],
    },
  };
}

function drill(x: number): AssignedEntry {
  const layer = `D${x}`;
  return {
    layer,
    operation: "drill",
    tool: makeEndmill(3.175, st),
    tool_id: "EM3.18",
    kind: "drill",
    note: "",
    seconds: 10,
    allowance_mm: 0,
    overcut_mm_per_side: 0,
    depends_on_entry: null,
    _L: {
      layer,
      operation: "drill",
      start_depth: 0,
      cut_depth: 1,
      est: { bbox_mm: [x - 1, 19, x + 1, 21] } as PlanInputLayer["est"],
      centres: [[x, 20]],
    },
  } as AssignedEntry;
}

// Collinear-east prev exit 60 mm beyond the priced entry: the
// jump-in error attains the (rampLen - cap) bound (entryramp
// §0), so err = -(rampLen - cap)/rapid exactly.
function collinearErrS(dia: number, cap: number): number {
  const ee = entryExit(profile(dia))!;
  const rampLen = ee.entry[0] - ee.exit[0];
  const priced = orderTravelMm([drill(ee.entry[0] + 60), profile(dia)]).travelMm;
  const flown = 60 + (rampLen - cap);
  return (priced - flown) / RAPID;
}

describe("zero-cap bound: full-ramp fallback vs neighbour tangent to the start disc", () => {
  test("bound table per standard dia: rampLen, travel bound rampLen/50, est bound rampLen/30", () => {
    const table: [dia: number, rampLen: number][] = [
      [3.175, 10], // ramp floor max(2*dia, 10)
      [4.7625, 10], // floor still binds (2*dia = 9.525)
      [6.35, 12.7],
      [9.525, 19.05],
      [12.7, 25.4],
    ];
    for (const [dia, rampLen] of table) {
      const ee = entryExit(profile(dia))!;
      expect(ee.entry[0] - ee.exit[0]).toBeCloseTo(rampLen, 9);
      expect(ee.entry[1]).toBe(20);
      // Zero cap: flown entry at the contour start, collinear
      // err = -rampLen/rapid (EM12.70: -0.5080 s, the §4.2
      // synthetic; EM6.35: -0.2540 s).
      expect(collinearErrS(dia, 0)).toBeCloseTo(-rampLen / RAPID, 9);
      // estProfile lead-in over-price at zero cap, feed 30.
      expect(rampLen / FEED).toBeCloseTo(
        { 10: 0.3333333333333333, 12.7: 0.42333333333333334, 19.05: 0.635, 25.4: 0.8466666666666667 }[rampLen]!,
        9,
      );
    }
    // Combined worst per profile (travel + est, both fallback):
    // EM12.70 0.5080 + 0.8467 = 1.3547 s.
    expect(25.4 / RAPID + 25.4 / FEED).toBeCloseTo(1.3546666666666667, 9);
  });

  test("corpus cap ratios: 16 lead-ins, 4 capped, min 0.6969, mean 0.9634, median 1", () => {
    // Census constants (battery §0, fresh on a0f3ee6): capped
    // caps/ramps, then the 12 full-ramp lead-ins at ratio 1.
    const capped: [cap: number, rampLen: number][] = [
      [17.7, 25.4], // container P01 EM12.70
      [11.35, 12.7], // real_container_auto P01 EM6.35
      [11.35, 12.7], // eight_parts P02 EM6.35
      [11.8125, 12.7], // eight_parts P04 EM6.35
    ];
    const ratios = [...capped.map(([c, r]) => c / r), ...Array(12).fill(1)].sort((a, b) => a - b);
    expect(ratios).toHaveLength(16);
    expect(ratios.filter((r) => r < 0.999)).toHaveLength(4);
    expect(ratios[0]).toBeCloseTo(0.6968503937007874, 9);
    expect(ratios[1]).toBeCloseTo(0.8937007874015748, 9);
    expect(ratios[3]).toBeCloseTo(0.9301181102362205, 9);
    expect(ratios.reduce((s, r) => s + r, 0) / 16).toBeCloseTo(0.963398, 6);
    expect(ratios[8]).toBe(1); // median
    // Min cap absolute and worst shortfall fraction of bound.
    expect(Math.min(...capped.map(([c]) => c))).toBe(11.35);
    expect(1 - ratios[0]!).toBeCloseTo(0.3031496062992126, 9);
    // Worst realised combined error is that fraction of the
    // EM12.70 zero-cap bound: 0.1540 + 0.2567 = 0.4107 s.
    expect(collinearErrS(12.7, 17.7)).toBeCloseTo(-0.154, 9);
    expect(0.154 + 7.7 / FEED).toBeCloseTo(0.4106666666666667, 9);
  });

  test("dia escalation stays off zero: one size up min ratio 0.4291, EM12.70 everywhere min cap 5.000 mm", () => {
    // Hostile scratch swaps (battery §0): profile tool one
    // standard size up — real/eight P02 cap 8.175/19.050.
    expect(8.175 / 19.05).toBeCloseTo(0.42913385826771655, 9);
    expect(collinearErrS(9.525, 8.175)).toBeCloseTo(-0.2175, 9);
    // EM12.70 on every profile: real/eight P02 cap 5.000/25.400
    // — ratio 0.1969, yet still 5 mm of flown ramp; zero needs
    // a ~17.7 mm tool on that facing geometry.
    expect(5 / 25.4).toBeCloseTo(0.1968503937007874, 9);
    expect(collinearErrS(12.7, 5)).toBeCloseTo(-0.408, 9);
  });

  test("EM12.70 err ladder is monotone in cap ratio: full 0, corpus worst -0.154, half -0.254, max-dia hostile -0.408, zero -0.508", () => {
    const ladder: [cap: number, err: number][] = [
      [25.4, 0],
      [17.7, -0.154],
      [12.7, -0.254],
      [5, -0.408],
      [0, -0.508],
    ];
    let prev = Infinity;
    for (const [cap, err] of ladder) {
      const e = collinearErrS(12.7, cap);
      expect(e).toBeCloseTo(err, 9);
      expect(e).toBeLessThan(prev);
      prev = e;
    }
  });

  test("revisit trigger: no leg trips on the chosen-plan census; one dia up crosses the ratio leg", () => {
    const TRIGGER_MIN_RATIO = 0.5;
    const TRIGGER_MIN_CAP_MM = 2;
    const TRIGGER_MEAN_ABS_S = 0.1;
    // Chosen-plan census (battery §0): min ratio 17.7/25.4,
    // min cap 11.350 mm, mean abs entry err 0.0448 s/job.
    expect(17.7 / 25.4).toBeGreaterThan(TRIGGER_MIN_RATIO);
    expect(11.35).toBeGreaterThan(TRIGGER_MIN_CAP_MM);
    expect(0.0448).toBeLessThan(TRIGGER_MEAN_ABS_S);
    // Sensitivity: one standard dia up, min ratio 8.175/19.050
    // already crosses the ratio leg while the cap-absolute leg
    // (8.175 mm) stays clear — a larger-dia chosen plan on a
    // tight layout is the expected first trip.
    expect(8.175 / 19.05).toBeLessThan(TRIGGER_MIN_RATIO);
    expect(8.175).toBeGreaterThan(TRIGGER_MIN_CAP_MM);
    // At the ratio trigger itself (EM12.70, cap = rampLen/2)
    // the combined fallback error is half the zero-cap bound.
    expect(collinearErrS(12.7, 12.7)).toBeCloseTo(-0.254, 9);
    expect(12.7 / RAPID + 12.7 / FEED).toBeCloseTo(0.6773333333333333, 9);
  });
});
