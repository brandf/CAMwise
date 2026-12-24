// Bay mouth-corner connectors (bayhostcompose §4.4,
// v426baymouthconnect). Census first-hand on base fbc6db86
// (probe ~/workspace/tmp-scratch/v426baymouthconnect/
// probe{,2,3}.ts; pocketRings primitives, EM6.35 wallOff
// 3.175 pitch 2.54, bay = rect 80x80 + semicircular bay r5
// north, ring lengths invariant under start rotation,
// ringSum 3529.352 over 13 rings):
//
//   start vertex        connector sum   span
//   bbox corner (0,0)   43.105 = 12*sqrt(2)*pitch   43.105
//   land corner (80,80) 43.105 = 12*sqrt(2)*pitch   43.105
//   land corner (0,80)  43.105                      43.105
//   mouth arc-start (45,80) 30.480 = 12*pitch       30.480
//   mouth arc-end (35,80)   36.842 = 12*pitch+6.362 34.340
//
// So the premise as filed ("mouth-corner connectors price
// pitch, not sqrt(2)*pitch, ~0.4 s under on 80x80") is
// refuted for the mouth itself: the arc-start mouth flies
// exactly pitch (price correct), the arc-end mouth flies
// pitch plus ONE transition jump when the ring start
// leaves the merged bay arc for the opposite mouth line
// (excess 6.362 mm = 0.212 s/level at feed 30 on 80x80 r5;
// 11.557 mm = 0.385 s on 80x60 r8; 6.362 on 40x40 r5 and
// on cx25 — centre-independent; CW winding swaps which
// mouth is arc-end, sums identical). Pricing sqrt(2)*pitch
// for a mouth start would OVER-price by ~0.21 s/level.
// The true sqrt(2) miss is the rect-corner start: every
// rect corner (bbox corners and the bay-side land corners
// at y=H, which are not bbox corners) flies sqrt(2)*pitch
// connectors and span, while ringFeedFactor returns 1 for
// the bay (five 90s sum 2*tan(45)*5=10 != shrink 7.176, the
// arc-junction fallback) — under-price (sqrt(2)-1)*pitch
// per gap: 0.421 s/level feed on the flown 12 gaps, the
// filed ~0.4 s. In the base else-branch ring model (15
// rings from bbox, 14 gaps) the priced delta is
// 14*2.54*(sqrt(2)-1)/30 = 0.491 s at depth 3, plus the
// span rapid on level boundaries at depth 8.
//
// Fix (M2): ringFeedFactor proves the bay form from
// scalars (five 90s, perim/bbox solve r, area orientation,
// no notches, shrink band) and returns sqrt(2) only for a
// rect/land-corner start; mouth/apex/edge/hostile starts
// keep 1 (mouth excess decision-pinned, bounded above).
// Composition: bayhostcompose (READY, unmerged) prices its
// bay branch with a bbox-corner-only cornerStart — land
// corners and the mouth jump remain its §4 residual to
// widen at stack time; this hunk is in ringFeedFactor,
// disjoint from that branch. Five stored bench jobs: zero
// five-angle records (bayhostcompose §0) — delta zero.
//
// Run: bun test lib/pipeline/est_pocket_bay_mouth_connect.test.ts
import { describe, test, expect } from "bun:test";
import {
  estPocket,
  ringFeedFactor,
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
const tool = makeEndmill(6.35, st);

function bay(
  W: number,
  H: number,
  r: number,
  collapse: number,
  start: [number, number],
  depth = 3,
): PlanInputLayer {
  const perim = 2 * (W + H) - 2 * r + Math.PI * r;
  const area = W * H + (Math.PI * r * r) / 2;
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: {
      area_mm2: Math.round(area * 1000) / 1000,
      perimeter_mm: Math.round(perim * 1000) / 1000,
      min_width_mm: Math.min(W, H + r),
      depth_mm: depth,
      corner_angles_deg: [90, 90, 90, 90, 90],
      bbox_mm: [0, 0, W, H + r],
      shrink: 7.176,
      loop_count: 1,
      notches: [],
      loop_rings: [
        {
          perim_mm: Math.round(perim * 1000) / 1000,
          shrink: 7.176,
          notches: [],
          collapse_mm: collapse,
          start_mm: start,
        },
      ],
      start_mm: start,
      winding_ccw: true,
    } as PlanInputLayer["est"],
  };
}

describe("bay mouth/land-corner connectors (v426baymouthconnect)", () => {
  // Rect-corner starts fly sqrt(2)*pitch connectors + span.
  for (const [name, s] of [
    ["bbox SW", [0, 0]],
    ["bbox SE", [80, 0]],
    ["land NE", [80, 80]],
    ["land NW", [0, 80]],
  ] as [string, [number, number]][]) {
    test(`bay80 ${name} start: factor sqrt(2)`, () => {
      expect(ringFeedFactor(bay(80, 80, 5, 35.051, s))).toBeCloseTo(Math.SQRT2, 9);
    });
  }
  test("bay80x60 r8 land corner: factor sqrt(2)", () => {
    expect(ringFeedFactor(bay(80, 60, 8, 30.001, [80, 60]))).toBeCloseTo(Math.SQRT2, 9);
    expect(ringFeedFactor(bay(80, 60, 8, 30.001, [0, 60]))).toBeCloseTo(Math.SQRT2, 9);
  });
  test("bay40x40 r5 land corner: factor sqrt(2)", () => {
    expect(ringFeedFactor(bay(40, 40, 5, 15.051, [40, 40]))).toBeCloseTo(Math.SQRT2, 9);
  });

  // Priced delta composed with bayhostcompose (cohort G):
  // the bay branch prices 12 ring gaps, feed 30, span rapid
  // 50 on the 2 level boundaries at depth 8 (3 passes).
  // Mouth-east start is the fac-1 control at the bay price.
  test("bay80 land-corner est delta = diagonal feed (+span at depth 8)", () => {
    const mouth = estPocket(bay(80, 80, 5, 35.051, [45, 80]), tool, st, null, 0, 0);
    expect(mouth).toBeCloseTo(131.332657, 6);
    const land = estPocket(bay(80, 80, 5, 35.051, [80, 80]), tool, st, null, 0, 0);
    expect(land - mouth).toBeCloseTo((12 * 2.54 * (Math.SQRT2 - 1)) / 30, 6);
    const mouth8 = estPocket(bay(80, 80, 5, 35.051, [45, 80], 8), tool, st, null, 0, 0);
    const land8 = estPocket(bay(80, 80, 5, 35.051, [80, 80], 8), tool, st, null, 0, 0);
    expect(land8 - mouth8).toBeCloseTo(
      (3 * 12 * 2.54 * (Math.SQRT2 - 1)) / 30 + (2 * 12 * 2.54 * (Math.SQRT2 - 1)) / 50,
      6,
    );
  });

  // Decision pins: mouth starts keep pitch. Arc-start mouth
  // flies pitch exact; arc-end excess is one transition
  // jump (6.362 mm on 80x80 r5), not sqrt(2) per gap —
  // pricing sqrt(2) would over-price as much as pitch
  // under-prices. Apex/edge starts are not corners.
  for (const [name, s] of [
    ["mouth arc-start", [45, 80]],
    ["mouth arc-end", [35, 80]],
    ["bay apex", [40, 85]],
    ["south edge", [40, 0]],
    ["interior", [40, 40]],
  ] as [string, [number, number]][]) {
    test(`bay80 ${name} start: factor 1 (decision pin)`, () => {
      const l = bay(80, 80, 5, 35.051, s);
      expect(ringFeedFactor(l)).toBe(1);
      expect(estPocket(l, tool, st, null, 0, 0)).toBeCloseTo(131.332657, 6);
    });
  }

  // Hostile + cross-shift: unproven records price exactly
  // as base; a stored record round-tripped through JSON
  // keeps the land-corner diagonal; repeat plans identical.
  const mut = (f: (l: any) => void) => {
    const l: any = JSON.parse(JSON.stringify(bay(80, 80, 5, 35.051, [80, 80])));
    f(l);
    return l as PlanInputLayer;
  };
  test("hostile starts/records: factor 1, finite base price", () => {
    for (const l of [
      mut((l) => (l.est.start_mm = [NaN, 80])),
      mut((l) => (l.est.start_mm = [1e9, 1e9])),
      mut((l) => (l.est.start_mm = "80,80")),
      mut((l) => (l.est.start_mm = [80])),
      mut((l) => delete l.est.start_mm),
      mut((l) => (l.est.perimeter_mm = NaN)),
      mut((l) => (l.est.area_mm2 = -1)),
      mut((l) => (l.est.notches = [{ width_mm: 4, mouth_mm: 4, orig_mm: 10, bbox_mm: [0, 0, 4, 10] }])),
      mut((l) => (l.est.corner_angles_deg = [90, 90, 90, 90])),
      mut((l) => (l.est.shrink = 8)),
      mut((l) => (l.est.shrink = NaN)),
      mut((l) => (l.est.bbox_mm = [0, 0, NaN, 85])),
    ]) {
      expect(ringFeedFactor(l)).toBe(1);
      const got = estPocket(l, tool, st, null, 0, 0);
      expect(Number.isFinite(got)).toBe(true);
    }
  });
  test("cross-shift: JSON round-trip land start keeps sqrt(2); repeat identical", () => {
    const l = mut(() => {});
    expect(ringFeedFactor(l)).toBeCloseTo(Math.SQRT2, 9);
    const a = estPocket(l, tool, st, null, 0, 0);
    expect(estPocket(l, tool, st, null, 0, 0)).toBe(a);
    // Old stored record (no start_mm / loop_rings): else
    // price 96.647662 + elsemrrcap f421328a 3.163100.
    const old = mut((x) => {
      delete x.est.start_mm;
      delete x.est.loop_rings;
    });
    expect(ringFeedFactor(old)).toBe(1);
    expect(estPocket(old, tool, st, null, 0, 0)).toBeCloseTo(99.810762, 6);
  });
});
