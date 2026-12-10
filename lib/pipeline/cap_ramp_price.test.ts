// Estimator capped-ramp pricing (capleadin §4 residual 4,
// v426caprampprice): characterisation pins for the decision
// record at estProfile's level-0 lead-in term.
//
// The generator caps the level-0 outer-profile lead-in against
// the neighbour OUTLINE (capLeadIn, toolpaths.ts); estProfile
// prices the full rampLen = max(2*dia, 10) regardless. Census
// at bb113ec (battery log §0): container P01 cap 17.700 of
// 25.400 (EM12.70, over 7.700 mm = 0.2567 s), real_container
// P01 + eight_parts P02 cap 11.350 of 12.700 (0.0450 s each),
// eight P04 cap 11.813 (0.0296 s), machined/kookabus none —
// mean 0.075 s/job, caps bind only at the largest dia, no
// candidate ranking gap under 13.7 s. Exact pricing needs the
// neighbour outline in est (not emitted; only bbox + farthest
// anchor) threaded to estProfile AND the E3 entry anchor;
// pricing the bbox-rect cap instead under-prices wherever the
// outline recedes from its bbox corner (capleadin corner
// synthetic: outline full 12.700, rect 10.373). Decision:
// full-ramp pricing stands, recorded at the term; these pins
// quantify the gap so an exact-threading slice flips them
// deliberately.
//
// Geometry: P01 outline bbox [0,0,50,40], farthest anchor
// (50,20) outward +x, EM6.35 (toolR 3.175, rampLen 12.7, feed
// 30): contour start (53.175,20). A neighbour rect at
// [x0,0,x0+40,40] caps the approach at x0 - 56.35 (segment
// endpoint must clear the rect by toolR), clamped [0, 12.7] —
// the bench caps bind on the facing edge where rect ==
// outline, so the rect cap is the generator's cap here.
//
// Run: bun test lib/pipeline/cap_ramp_price.test.ts
import { describe, test, expect } from "bun:test";
import {
  entryExit,
  estProfile,
  makeEndmill,
  planTools,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";

const st = toolplanSettings({
  feed_mm_s: 30,
  plunge_mm_s: 10,
  standard_endmills_in: [0.25],
  standard_endmills_mm: [],
  tabs: { enabled: false, count: 4, length_mm: 5, thickness_mm: 3 },
} as never);
const tool = makeEndmill(6.35, st); // feed 30, rampLen 12.7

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
    },
  } as PlanInputLayer;
}

const p01 = profileLayer("P01_P01", [0, 0, 50, 40], [50, 20]);
// Full-ramp price of the P01 layer (measured on base bb113ec).
const FULL = 39.258185558382536;
// Rect cap for a neighbour rect starting at x0 (see header).
const rectCap = (x0: number) => Math.max(0, Math.min(12.7, x0 - 56.35));

describe("estProfile prices the full rampLen when the lead-in cap binds (decision record)", () => {
  test("capped at 11.350 (bench cap): over-price 1.350 mm = 0.045 s at feed 30", () => {
    expect(rectCap(67.7)).toBeCloseTo(11.35, 9);
    const est = estProfile(p01, tool, st);
    expect(est).toBeCloseTo(FULL, 9);
    // The capped-length price would be 0.045 s lower.
    expect((12.7 - rectCap(67.7)) / 30).toBeCloseTo(0.045, 9);
    expect(est - 0.045).toBeCloseTo(FULL - 0.045, 9);
  });

  test("hostile uncapped (far neighbour): full ramp is the flown length, no gap", () => {
    expect(rectCap(200)).toBe(12.7);
    expect(estProfile(p01, tool, st)).toBeCloseTo(FULL, 9);
  });

  test("hostile boundary cap == rampLen: neighbour exactly one ramp + toolR away", () => {
    expect(rectCap(69.05)).toBeCloseTo(12.7, 9);
    expect(estProfile(p01, tool, st)).toBeCloseTo(FULL, 9);
  });

  test("hostile zero-cap (start disc tangent to neighbour): still full ramp, over 0.423 s", () => {
    expect(rectCap(56.35)).toBe(0);
    expect(estProfile(p01, tool, st)).toBeCloseTo(FULL, 9);
    expect(12.7 / 30).toBeCloseTo(0.42333333333333334, 9);
  });

  test("container scale EM12.70 cap 17.700 of 25.400: over-price 0.2567 s", () => {
    const big = makeEndmill(12.7, st); // feed 30, rampLen 25.4
    // Contour start 50 + 6.35 = 56.35; neighbour rect at
    // 56.35 + 17.7 + 6.35 = 80.4 caps at 17.7 (rect == outline
    // on the container tangent bind).
    expect(Math.max(0, Math.min(25.4, 80.4 - 56.35 - 6.35))).toBeCloseTo(17.7, 9);
    expect(estProfile(p01, big, st)).toBeCloseTo(43.00637111676507, 9);
    expect((25.4 - 17.7) / 30).toBeCloseTo(0.25666666666666665, 9);
  });

  test("E3 entry anchor also rides the full ramp (exitanchor interaction)", () => {
    const ee = entryExit({
      operation: "profile",
      kind: "endmill",
      tool,
      seconds: 1,
      allowance_mm: 0,
      overcut_mm_per_side: 0,
      _L: p01,
    } as never)!;
    // exit = contour start (cap-invariant); entry = exit +
    // rampLen*u even where the generator's approach point sits
    // at exit + cap*u — E3 travel into a capped profile is off
    // by <= (rampLen - cap) mm at the rapid rate.
    expect(ee.exit).toEqual([53.175, 20]);
    expect(ee.entry).toEqual([65.875, 20]);
  });

  test("planTools: capped vs far neighbour plan identically (no layout reaches estProfile)", () => {
    const plan = (x0: number) => {
      const p02 = profileLayer("P02_P02", [x0, 0, x0 + 40, 40], [x0 + 40, 20]);
      const r = planTools(
        [structuredClone(p01), p02],
        st,
        { P01_P01: 40, P02_P02: 40 },
        { P01_P01: 10, P02_P02: 10 },
        { P01_P01: 6.35, P02_P02: 6.35 },
      );
      expect(r.error).toBeNull();
      return r.plans[0]!;
    };
    const capped = plan(67.7); // P01 cap 11.350
    const far = plan(200); // no cap
    const p01Seconds = (p: typeof capped) =>
      p.layers.find((l) => l.layer === "P01_P01__PROFILE_THRU")!.seconds;
    expect(p01Seconds(capped)).toBe(p01Seconds(far));
    // Travel differs (E3 anchors move with P02); the layer
    // price does not — that is the recorded gap.
    expect(capped.layers.map((l) => l.seconds)).toEqual(far.layers.map((l) => l.seconds));
  });
});
