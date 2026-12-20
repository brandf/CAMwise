// Estimator capped-ramp pricing (v426outlinethread, retiring
// the v426caprampprice decision record): estProfile prices
// the capped lead-in length planTools threads from the
// neighbour OUTLINE (est.outline_segs, shared capLeadIn),
// and entryExit prices the same capped entry. Census at
// bb113ec: container P01 cap 17.700 of 25.400 (EM12.70, over
// 7.700 mm = 0.2567 s at feed 30), real_container P01 +
// eight_parts P02 cap 11.350 of 12.700 (0.0450 s each),
// eight P04 cap 11.813 (0.0296 s), machined/kookabus none —
// mean 0.075 s/job, caps bind only at the largest dia.
// Without a threaded length (stored/old layers, pre-layout
// pre-plans, unknown neighbour) the full ramp stands; the
// bbox-rect cap is never priced (rectCap <= outlineCap
// under-prices where the outline recedes from its bbox
// corner — outline_thread.test.ts pins the corner case).
//
// Geometry: P01 outline bbox [0,0,50,40], farthest anchor
// (50,20) outward +x, EM6.35 (toolR 3.175, rampLen 12.7,
// feed 30): contour start (53.175,20). A neighbour outline
// facing edge at x0 caps the approach at x0 - 56.35,
// clamped [0, 12.7].
//
// Run: bun test lib/pipeline/cap_ramp_price.test.ts
// Suite-debt re-pin (2026-12-20): capramp3d ac4187ab entry-ramp term; fresh-measured.
import { describe, test, expect } from "bun:test";
import {
  entryExit,
  estProfile,
  makeEndmill,
  planTools,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { OutlineSegRecord } from "../model/index.ts";

const st = toolplanSettings({
  feed_mm_s: 30,
  plunge_mm_s: 10,
  standard_endmills_in: [0.25],
  standard_endmills_mm: [],
  tabs: { enabled: false, count: 4, length_mm: 5, thickness_mm: 3 },
} as never);
const tool = makeEndmill(6.35, st); // feed 30, rampLen 12.7

const rect = (x0: number, y0: number, x1: number, y1: number): OutlineSegRecord[][] => [
  [
    ["L", x0, y0, x1, y0],
    ["L", x1, y0, x1, y1],
    ["L", x1, y1, x0, y1],
    ["L", x0, y1, x0, y0],
  ],
];

function profileLayer(part: string, bbox: [number, number, number, number], start: [number, number]): PlanInputLayer {
  return {
    layer: `${part}__PROFILE_THRU`,
    operation: "profile",
    part,
    start_depth: 0,
    cut_depth: 10,
    est: {
      perimeter_mm: 180,
      depth_mm: 10,
      loop_count: 1,
      bbox_mm: bbox,
      start_mm: start,
      outward_mm: [1, 0],
      outline_segs: rect(bbox[0], bbox[1], bbox[2], bbox[3]),
    },
  } as PlanInputLayer;
}

const p01 = profileLayer("P01_P01", [0, 0, 50, 40], [50, 20]);
// Full-ramp price of the P01 layer (measured fresh on base
// f9d3b6e; the caprampprice-era pin went stale under later
// stacked estProfile terms, the lead-in term unchanged).
const FULL = 39.27555114852158;
const capAt = (x0: number) => Math.max(0, Math.min(12.7, x0 - 56.35));

describe("estProfile prices the threaded capped lead-in (outline threading)", () => {
  test("capped at 11.350 (bench cap): threaded price is 0.045 s under full", () => {
    expect(capAt(67.7)).toBeCloseTo(11.35, 9);
    // capramp3d: capped ramp prices hypot(cap, dz), dz=3.5.
    expect(estProfile(p01, tool, st, 0, 0, capAt(67.7))).toBeCloseTo(FULL - (Math.hypot(12.7, 3.5) - Math.hypot(11.35, 3.5)) / 30, 9);
    // Unthreaded (stored/old layer, pre-plan): full stands.
    expect(estProfile(p01, tool, st)).toBeCloseTo(FULL, 9);
  });

  test("hostile uncapped (far neighbour): threaded full ramp, no gap", () => {
    expect(capAt(200)).toBe(12.7);
    expect(estProfile(p01, tool, st, 0, 0, capAt(200))).toBeCloseTo(FULL, 9);
  });

  test("hostile boundary cap == rampLen: neighbour exactly one ramp + toolR away", () => {
    expect(capAt(69.05)).toBeCloseTo(12.7, 9);
    expect(estProfile(p01, tool, st, 0, 0, capAt(69.05))).toBeCloseTo(FULL, 9);
  });

  test("hostile zero-cap (start disc tangent to neighbour): lead-in prices 0", () => {
    expect(capAt(56.35)).toBe(0);
    expect(estProfile(p01, tool, st, 0, 0, 0)).toBeCloseTo(FULL - (Math.hypot(12.7, 3.5) - 3.5) / 30, 9) // zero cap: vertical dz/feed remains;
  });

  test("container scale EM12.70 cap 17.700 of 25.400: threaded price 0.2567 s under full", () => {
    const big = makeEndmill(12.7, st); // feed 30, rampLen 25.4
    const fullBig = estProfile(p01, big, st);
    expect(fullBig).toBeCloseTo(43.01581137302895, 9);
    expect(estProfile(p01, big, st, 0, 0, 17.7)).toBeCloseTo(fullBig - (Math.hypot(25.4, 3.5) - Math.hypot(17.7, 3.5)) / 30, 9);
    expect(7.7 / 30).toBeCloseTo(0.25666666666666665, 9);
  });

  test("E3 entry anchor rides the same capped length (exitanchor interaction)", () => {
    const ee = entryExit({
      operation: "profile",
      kind: "endmill",
      tool,
      seconds: 1,
      allowance_mm: 0,
      overcut_mm_per_side: 0,
      lead_in_mm: 11.35,
      _L: p01,
    } as never)!;
    // exit = contour start (cap-invariant); entry = exit +
    // cap*u, the flown approach point.
    expect(ee.exit).toEqual([53.175, 20]);
    expect(ee.entry[0]).toBeCloseTo(64.525, 9);
    expect(ee.entry[1]).toBe(20);
  });

  test("FULL decomposition: bb113ec pin + helical3d later-level delta (adjudication pin)", () => {
    // FULL was measured on bb113ec, before helical3d priced
    // later profile levels at hypot(perContour, drop_i).
    // Depth 10 / stepdown 3 = 4 levels, later drops 3/3/1;
    // contourPerim = 180 + 2*pi*toolR (Steiner fallback).
    // The whole stale-pin gap is that flown helical length —
    // est minus the analytic delta returns the bb113ec pin.
    for (const [dia, pin] of [
      [6.35, 39.27396749718424],
      [12.7, 43.01437137677543],
    ] as const) {
      const c = 180 + 2 * Math.PI * (dia / 2);
      const helical = [3, 3, 1].reduce((a, d) => a + (Math.hypot(c, d) - c), 0) / 30;
      expect(estProfile(p01, makeEndmill(dia, st), st) - helical).toBeCloseTo(pin, 9);
    }
  });

  test("planTools placed: capped neighbour prices under far neighbour; pre-plan gated", () => {
    const plan = (x0: number, placed: boolean) => {
      const p02 = profileLayer("P02_P02", [x0, 0, x0 + 40, 40], [x0 + 40, 20]);
      const r = planTools(
        [structuredClone(p01), p02],
        st,
        { P01_P01: 40, P02_P02: 40 },
        { P01_P01: 10, P02_P02: 10 },
        { P01_P01: 6.35, P02_P02: 6.35 },
        { placed },
      );
      expect(r.error).toBeNull();
      return r.plans[0]!;
    };
    const p01Seconds = (p: ReturnType<typeof plan>) =>
      p.layers.find((l) => l.layer === "P01_P01__PROFILE_THRU")!.seconds;
    // Bench cap 11.350: layer seconds round to 39.2 placed
    // (FULL - 0.045 = 39.215) vs 39.3 far / gated.
    expect(p01Seconds(plan(67.7, true))).toBe(39.2);
    expect(p01Seconds(plan(200, true))).toBe(39.3);
    expect(p01Seconds(plan(67.7, false))).toBe(39.3);
  });
});
