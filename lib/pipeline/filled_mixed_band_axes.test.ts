// v426mixedbandaxes (filledmultibandclip §4.3): mixed-
// orientation ledges (horiz + vert) allegedly read cross/along
// axes from a bands[0] legacy frame, so union/intersection
// accounting applied in the first band's frame regardless of
// later bands' orientation. Census on base 22204d8 refutes
// the premise in this tree: filledbandchord (c8ecd10, in
// stack34) made the interval ring model unconditional and
// deleted the band model — estPocketFilled has no bands, no
// bands[0] frame, and no per-band axis read. Each ledge is a
// finite rect obstacle; forbidden intervals are computed per
// ring edge in true 2D (roundedRectSdf vs toolR - 0.01) and
// unioned on the perimeter, so ledge orientation and ledge
// order cannot select a frame. These pins lock that in:
// order permutations price bit-identically, mixed forms land
// near flown (buildPocket moves priced rapid 50 / vertical
// feed at plunge / other feed 3D at feed; probe in battery
// log), and transposes stay in the same bound. No production
// change: this is the decision pin for a closed residual.
//
// Bench census (stored job.json, read-only): notch ests only
// on kookabus — D18.80 two x-long ledges, loop_count 1 (the
// filled dispatch form, single orientation); D0.60 six ledges
// mixed x/y-long but loop_count 11 (filled branch requires 1
// contour, never priced here). Zero mixed-orientation filled
// exposure in the five jobs; synth only below.
//
// Synth (60x40 unless noted, depth 6, EM6.35 feed 30 plunge
// 10 stepdown 3 stepover 2.54, allowance 0, shrink 8):
//   mixed1 top slot + left slot   est 123.450 flown 122.803
//   mixed1 transpose 40x60        est 124.564 flown 125.141
//   mixed2 horiz + vert dividers  est 129.902 flown 128.458
//   mixed2 transpose              est 129.435 flown 128.430
//   mixed3 divider pair + vert    est 145.367 flown 141.420
// mixed3's +3.95 is the sampler-missed fragment family
// (filledbandchord divider residual: interval fragments the
// generator's 2 mm clipRing sampler never samples still
// price an entry) — filed in the battery log, not an axis
// effect: all three ledge orders price identically.
//
// Run: bun test lib/pipeline/filled_mixed_band_axes.test.ts
// (pure).
// Suite-debt re-pin (2026-12-20): filled nominal APPROACH rapid 10mm/50=0.200 (d1880clip 2fe1ecca, decision 0194b6c5 E3-netted); pins predate it, fresh-measured.
import { describe, test, expect } from "bun:test";
import {
  estPocket,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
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

type Notch = NonNullable<PlanInputLayer["est"]["notches"]>[number];
const slot = (bbox: [number, number, number, number]): Notch =>
  ({ width_mm: 2, mouth_mm: 2, orig_mm: 10, bbox_mm: bbox });

function price(
  W: number, H: number, notches: Notch[], perim: number, area: number,
): number {
  return estPocket({
    layer: "X", part: "P", operation: "pocket",
    start_depth: 0, cut_depth: 6,
    est: {
      area_mm2: area, perimeter_mm: perim,
      min_width_mm: Math.min(W, H), depth_mm: 6,
      bbox_mm: [0, 0, W, H], shrink: 8, loop_count: 1, notches,
    },
  }, tool, st);
}

// mixed1: y-long top slot + x-long left slot.
const TOP = slot([29, 36, 31, 40]);
const LEFT = slot([0, 19, 4, 21]);
// mixed2: x-long divider from the left wall + y-long divider
// from the bottom wall.
const HDIV: Notch = {
  width_mm: 1.6, mouth_mm: 1.6, orig_mm: 55.6,
  bbox_mm: [0, 18.2, 27, 19.8],
};
const VDIV: Notch = {
  width_mm: 1.6, mouth_mm: 1.6, orig_mm: 29.6,
  bbox_mm: [38.2, 0, 39.8, 14],
};

describe("mixed-orientation ledges: no bands[0] frame (v426mixedbandaxes)", () => {
  test("mixed1 edge slots: order-invariant, near flown 122.803", () => {
    const a = price(60, 40, [TOP, LEFT], 216, 2384);
    const b = price(60, 40, [LEFT, TOP], 216, 2384);
    expect(b).toBe(a);
    expect(Math.abs(a - 122.803)).toBeLessThan(2.0);
  });

  test("mixed1 transpose 40x60: near flown 125.141", () => {
    const got = price(40, 60, [slot([36, 29, 40, 31]), slot([19, 0, 21, 4])], 216, 2384);
    expect(Math.abs(got - 125.141)).toBeLessThan(2.0);
  });

  test("mixed2 dividers: order-invariant, near flown 128.458", () => {
    const a = price(60, 40, [HDIV, VDIV], 282, 2334.4);
    const b = price(60, 40, [VDIV, HDIV], 282, 2334.4);
    expect(b).toBe(a);
    expect(Math.abs(a - 128.458)).toBeLessThan(2.0);
  });

  test("mixed2 transpose: near flown 128.430", () => {
    const got = price(40, 60, [
      { ...HDIV, bbox_mm: [18.2, 0, 19.8, 27] },
      { ...VDIV, bbox_mm: [0, 38.2, 14, 39.8] },
    ], 282, 2334.4);
    expect(Math.abs(got - 128.430)).toBeLessThan(2.0);
  });

  test("mixed3 divider pair + vert divider: every order identical", () => {
    const hd2: Notch = { ...HDIV, bbox_mm: [33, 18.2, 60, 19.8] };
    const vd3: Notch = {
      width_mm: 1.6, mouth_mm: 1.6, orig_mm: 25.6,
      bbox_mm: [29.2, 28, 30.8, 40],
    };
    const a = price(60, 40, [HDIV, hd2, vd3], 332, 2294.4);
    expect(price(60, 40, [vd3, HDIV, hd2], 332, 2294.4)).toBe(a);
    expect(price(60, 40, [hd2, vd3, HDIV], 332, 2294.4)).toBe(a);
    // Sampler-missed fragment bound (see header), not axes.
    expect(Math.abs(a - 141.420)).toBeLessThan(4.5);
  });

  test("single-orientation controls unmoved (exact pins)", () => {
    expect(price(60, 40, [TOP], 208, 2392)).toBeCloseTo(118.302187, 6);
    expect(price(60, 40, [LEFT], 208, 2392)).toBeCloseTo(117.285492, 6);
    // Multi-gap same-edge fragments (filled_band_chord form):
    // two top slots, flown 123.151 — fragment summing is the
    // interval union's, unchanged by mixed-orientation work.
    const two = price(60, 40, [slot([14, 36, 16, 40]), slot([44, 36, 46, 40])], 216, 2384);
    expect(two).toBeCloseTo(123.931024, 6); // suite-debt: fragment-rapid pricing supersedes, closer to flown 123.151 (err +0.780 vs +0.920)
    expect(Math.abs(two - 123.151)).toBeLessThan(2.0);
  });

  test("hostile mixed descriptors stay bounded, never invent", () => {
    const cases: Notch[][] = [
      // NaN bbox: that ledge drops at isLedgeNotch, the
      // surviving ledge prices alone.
      [{ width_mm: 2, mouth_mm: 2, orig_mm: 10, bbox_mm: [NaN, 36, 31, 40] }, LEFT],
      // Inverted bboxes: both drop (plausibleRecordBox), the
      // unfilled branch prices — finite, no invented ledge.
      [slot([31, 40, 29, 36]), slot([4, 21, 0, 19])],
      // Huge covering ledge + a real one.
      [slot([0, 0, 1e6, 1e6]), LEFT],
      // Negative width drops that ledge only.
      [{ width_mm: -2, mouth_mm: 2, orig_mm: 10, bbox_mm: [29, 36, 31, 40] }, LEFT],
    ];
    for (const notches of cases) {
      const got = price(60, 40, notches, 216, 2384);
      expect(Number.isFinite(got)).toBe(true);
      expect(got).toBeGreaterThanOrEqual(0);
    }
  });

  test("cross-shift: repeat pricing after other forms is identical", () => {
    const first = price(60, 40, [TOP, LEFT], 216, 2384);
    price(60, 40, [HDIV, VDIV], 282, 2334.4);
    price(40, 60, [slot([36, 29, 40, 31]), slot([19, 0, 21, 4])], 216, 2384);
    expect(price(60, 40, [LEFT, TOP], 216, 2384)).toBe(first);
  });
});
