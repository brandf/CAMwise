// Intermediate trim regime census (shrinklarge §4.1,
// v426trimcapcensus): linear ring-0 positive but the spike is
// already trimmed, so estPocket under-prices (60x40 pocket +
// spike half-width 1: shrink 64.131, EM6.35 linear ring-0
// 54.42 vs true trimmed ring 174.63, price 7.547 vs Steiner
// form 40.718). The proposed cap shrink <= perim/collapse was
// censused against 34 legit/trimmed shapes x 4 offsets
// (battery_v426trimcapcensus §0) and REJECTED:
//   - legit tangential shapes sit at shrink/cap 1.000-1.002
//     (triangle 44.205/44.207, kite, regular polygons —
//     collapse is a bisection upper bound), non-tangential
//     legit shapes at 0.11-0.98: the cap never bites a legit
//     price, but it is vacuous there;
//   - collapse_mm is pinch-collapse of the non-trimming
//     offsetLoop, not inradius, and is non-monotonic in spike
//     width (w=0.5/1/2/3/5 collapse 14.862/6.294/14.287/
//     9.901/5.902), so the cap is 17.4/41.0/17.9/25.7/42.5 —
//     w=1 capped price 16.472 closes 13% of the gap to the
//     Steiner form, w=3 cap 25.684 > shrink 24.380 never
//     bites, w=1 at EM12.7 capped ring-0 is still <= 0;
//   - applied before the shrinklarge crossing fallback
//     (linear ring-0 <= 0 with a proven ring prices Steiner,
//     READY in the stacked cohort, not in this base) the cap
//     would pre-empt it: w=0.5 capped ring-0 203.68 > 0
//     prices 49.253 instead of the Steiner 75.436.
// Decision pins below: intermediate linear prices, capped-form
// prices (same est, shrink = perim/collapse), Steiner forms,
// and legit controls — linear-ring-0-positive constructions
// only, so every pin survives the shrinklarge merge unchanged.
// A future d-aware fix (classifier-emitted trim-event distance
// / post-trim shrink, piecewise-linear P(d)) moves the linear
// pins toward the Steiner/body form and must re-pin here.
//
// Suite-debt chunk54: slotcollapsecap 0eb489ae collapse-cap
// ring count sole mover (bisect); census values re-pinned,
// cap-rejection decision unchanged.
// Run: bun test lib/pipeline/shrink_trim_cap_census.test.ts
import { describe, test, expect } from "bun:test";
import {
  estPocket,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  adaptive_clearing: false, // v428fullpasspinsweep: conventional-model pins; adaptive default-ON reprices morph pockets x1.1/chip-factor (fullpass_pin_sweep.test.ts)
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
const STEINER = 2 * Math.PI;

// 60x40 pocket + spike (tip (30,70), base half-width w at
// y=40): perim/area/shrink/collapse probe-measured on base
// a0f3ee6 (census §0). cap = perim/collapse.
const SPIKES = {
  w1: { perim: 258.033, area: 2430, shrink: 64.131, collapse: 6.294 },
  w2: { perim: 256.133, area: 2460, shrink: 34.258, collapse: 14.287 },
  w3: { perim: 254.299, area: 2490, shrink: 24.38, collapse: 9.901 },
} as const;

function spike(
  s: (typeof SPIKES)[keyof typeof SPIKES],
  shrink: number,
): PlanInputLayer {
  return {
    layer: "SPIKE",
    part: "P01",
    operation: "pocket",
    start_depth: 0,
    cut_depth: 6,
    est: {
      area_mm2: s.area,
      perimeter_mm: s.perim,
      min_width_mm: 60,
      depth_mm: 6,
      bbox_mm: [0, 0, 60, 70],
      shrink,
      loop_count: 1,
      notches: [],
      loop_rings: [
        { perim_mm: s.perim, shrink, notches: [], collapse_mm: s.collapse },
      ],
    },
  };
}

describe("trim cap census: intermediate regime decision pins", () => {
  const em635 = makeEndmill(6.35, st);
  const em127 = makeEndmill(12.7, st);
  const em3175 = makeEndmill(3.175, st);

  test("w=1 EM6.35: linear 7.547, capped 16.472, Steiner 40.718", () => {
    const s = SPIKES.w1;
    const cap = s.perim / s.collapse;
    expect(cap).toBeCloseTo(40.997, 3); // rounded-input cap; unrounded census 40.996
    expect(estPocket(spike(s, s.shrink), em635, st)).toBeCloseTo(7.547, 3);
    expect(estPocket(spike(s, Math.min(s.shrink, cap)), em635, st)).toBeCloseTo(
      16.472,
      3,
    );
    expect(estPocket(spike(s, STEINER), em635, st)).toBeCloseTo(40.718, 3);
    // The cap closes only ~13% of the linear->Steiner gap.
    const lin = estPocket(spike(s, s.shrink), em635, st);
    const capped = estPocket(spike(s, cap), em635, st);
    const steiner = estPocket(spike(s, STEINER), em635, st);
    expect((capped - lin) / (steiner - lin)).toBeLessThan(0.3); // 0.269 post-slotcollapsecap (chunk54 bisect mover 0eb489ae)
  });

  test("w=2: cap bites harder but inconsistently (EM6.35/EM12.7)", () => {
    const s = SPIKES.w2;
    const cap = s.perim / s.collapse;
    expect(cap).toBeCloseTo(17.928, 3);
    expect(estPocket(spike(s, s.shrink), em635, st)).toBeCloseTo(21.522, 3);
    expect(estPocket(spike(s, cap), em635, st)).toBeCloseTo(45.449, 3);
    expect(estPocket(spike(s, STEINER), em635, st)).toBeCloseTo(75.200, 3);
    expect(estPocket(spike(s, s.shrink), em127, st)).toBeCloseTo(6.187, 3);
    expect(estPocket(spike(s, cap), em127, st)).toBeCloseTo(19.966, 3);
    expect(estPocket(spike(s, STEINER), em127, st)).toBeCloseTo(36.233, 3);
  });

  test("w=3: cap 25.684 > shrink 24.380 never bites", () => {
    const s = SPIKES.w3;
    const cap = s.perim / s.collapse;
    expect(cap).toBeCloseTo(25.684, 3);
    expect(cap).toBeGreaterThan(s.shrink);
    // EM6.35 linear happens to be exact here (trim event past
    // toolR); EM12.7 is trimmed and the cap does nothing.
    expect(estPocket(spike(s, s.shrink), em635, st)).toBeCloseTo(31.212, 3);
    expect(estPocket(spike(s, s.shrink), em127, st)).toBeCloseTo(11.832, 3);
    expect(estPocket(spike(s, STEINER), em127, st)).toBeCloseTo(23.321, 3);
  });

  test("w=1 EM3.175: linear 75.706, capped 135.552, Steiner 261.174", () => {
    const s = SPIKES.w1;
    const cap = s.perim / s.collapse;
    expect(estPocket(spike(s, s.shrink), em3175, st)).toBeCloseTo(75.706, 3);
    expect(estPocket(spike(s, cap), em3175, st)).toBeCloseTo(135.552, 3);
    expect(estPocket(spike(s, STEINER), em3175, st)).toBeCloseTo(261.174, 3);
  });

  test("control: legit large-shrink triangle cap is a no-op", () => {
    // Base10 h100 triangle: shrink 44.205 = perim/inradius,
    // cap 210.25/4.757 = 44.198 — tangential, cap within
    // rounding of shrink, linear price exact and unmoved.
    const tri = (shrink: number): PlanInputLayer => ({
      layer: "LEGITTRI",
      part: "P01",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 6,
      est: {
        area_mm2: 500,
        perimeter_mm: 210.25,
        min_width_mm: 10,
        depth_mm: 6,
        bbox_mm: [0, 0, 10, 100],
        shrink,
        loop_count: 1,
        notches: [],
        inradius_mm: 4.757,
        loop_rings: [
          { perim_mm: 210.25, shrink, notches: [], collapse_mm: 4.757 },
        ],
      },
    });
    expect(210.25 / 4.757).toBeCloseTo(44.198, 3);
    expect(estPocket(tri(44.205), em635, st)).toBeCloseTo(8.874, 3);
    // Capped form moves the legit price by +0.002 s — the
    // bisection-upper-bound undershoot, negligible.
    expect(estPocket(tri(Math.min(44.205, 210.25 / 4.757)), em635, st)).toBeCloseTo(
      8.876,
      3,
    );
  });

  test("control: plain 60x40 rect shrink 8 under cap 9.987", () => {
    const rect: PlanInputLayer = {
      layer: "RECT",
      part: "P01",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 6,
      est: {
        area_mm2: 2400,
        perimeter_mm: 200,
        min_width_mm: 40,
        depth_mm: 6,
        bbox_mm: [0, 0, 60, 40],
        shrink: 8,
        loop_count: 1,
        notches: [],
        loop_rings: [{ perim_mm: 200, shrink: 8, notches: [], collapse_mm: 20.025 }],
      },
    };
    expect(200 / 20.025).toBeCloseTo(9.988, 3);
    expect(estPocket(rect, em635, st)).toBeCloseTo(62.055, 3);
  });
});
