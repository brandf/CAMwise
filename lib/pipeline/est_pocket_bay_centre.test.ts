// Bay centre offset (bayhostcompose §4.2, v426baycentreoffset).
//
// Source residual: "d>=r gap chord priced centred, residual
// +0.08..0.40 s on censused forms; bay_outer_mm would carry
// it." Census on base fbc6db86 (probe
// ~/workspace/tmp-scratch/v426baycentreoffset/probe{,2,3,4}.ts;
// EM6.35 feed 30 plunge 10 stepover 2.54 stepdown 3, depth 3,
// gap 5; flown toolpathsEnvelope nominal; bay = rect W x H +
// semicircular bay r on the north side, centre cx from west):
//
//   form              est(base)  flown    bayhostcompose est*
//   80x80 r5 cx40     96.648     131.157  131.753 (+0.396 over
//                                            flown+0.200 approach)
//   80x80 r5 cx25     96.648      79.607   79.960 (+0.153)
//   80x80 r5 cx55     96.648     115.798   79.960 (-35.8: bound
//                                            truncates at shorter
//                                            land, see below)
//   80x80 r5 cx15     96.648      42.004   (collapse 10.051)
//   80x80 r5 cx65     96.648      80.765   (collapse 10.051)
//   80x60 r8 cx40     75.066      96.597   97.173 (+0.376)
//   80x60 r8 cx55     75.066      98.665   (collapse 17.001)
//   40x40 r5 cx20     26.723      29.162   29.438 (+0.076)
//   40x40 r5 cx25     26.723      38.169   (collapse 10.051)
//
// * bayhostcompose (READY, NOT in this base) bayRingLen prices
// the d>=r ring as lines + join arc + gap chord to the west
// mouth line (c-r, H-d) + west north line (c-r-d). The
// generator flies ONE straight diagonal from the join-arc end
// to the west inset corner (d, H-d) — chord and west line are
// never flown separately (pocketRings segs + envelope moves,
// probe2 detail). The diagonal saving vs chord+line depends
// on the west (trailing) land c-r-d, hence on centre offset:
// summed over d>=r rings it is exactly the §4.2 residual
// (cx40 11.889 mm = 0.396 s, cx25 4.575 mm = 0.153 s,
// 80x60r8 11.280 mm = 0.376 s, 40x40 2.276 mm = 0.076 s).
// Centred forms are NOT exact — the saving is largest there.
//
// Second, larger centre effect the §4.2 census missed (it
// censused centred + west-short only): ring-forming bound.
// Trailing (west) land short: rings stop at d ~= trailing
// land (cx25: last d 18.415, land 20). Leading (east) land
// short: rings CONTINUE past it — east north line reverses
// (flown W-d -> c+r), diagonal still closes — out to
// d <= leading land + 2r (cx55: last d 28.575, bound 30;
// cx65: last 18.415, bound 20; exact-bound probe3). Bound
// (d>=r regime, 960-case grid, 3 equality cases):
//   d <= min(trailing land + ~0.05, leading land + 2r)
//   and d < min(W,H)/2.
// A shorter-land collapse bound therefore under-prices
// leading-short forms by whole rings (cx55 flown 115.798 vs
// shorter-land-bound price 79.960).
//
// Why no estimator fix on THIS base: neither bayRingLen
// (bayhostcompose) nor bay_outer_mm [side, centreOffset,
// radius] (bayclipmirror) is in fbc6db86 — both READY
// awaiting cohort merge. The scalar record here (perim /
// area / bbox / five 90s / collapse = shorter land) cannot
// distinguish cx25 from cx55 at all (identical est, flown
// 79.607 vs 115.798), so centre-correct pricing is
// information-theoretically impossible from stored scalars;
// it needs bay_outer_mm's side+centre at stack composition.
// M2 therefore lands the exact diagonal/bound helper
// (bayGapRingMm) for the stack wiring + decision pins here;
// five stored bench jobs carry no bay record (bayhostcompose
// §0: zero five-angle records), production delta zero.
//
// Run: bun test lib/pipeline/est_pocket_bay_centre.test.ts
import { describe, test, expect } from "bun:test";
import {
  bayGapRingMm,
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
const tool = makeEndmill(6.35, st);

function bay(W: number, H: number, r: number, collapse: number): PlanInputLayer {
  const perim = 2 * (W + H) - 2 * r + Math.PI * r;
  const area = W * H + (Math.PI * r * r) / 2;
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 3,
    est: {
      area_mm2: Math.round(area * 1000) / 1000,
      perimeter_mm: Math.round(perim * 1000) / 1000,
      min_width_mm: Math.min(W, H + r),
      depth_mm: 3,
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
          start_mm: [0, 0],
        },
      ],
      start_mm: [0, 0],
      winding_ccw: true,
    } as PlanInputLayer["est"],
  };
}

describe("bay centre offset (v426baycentreoffset)", () => {
  // Decision pins composed with bayhostcompose (cohort G
  // stack): bayRingLen prices the centred form bounded by
  // the shorter-land collapse — centred/trailing forms now
  // price near flown, leading-short forms under-price whole
  // rings (cx55/cx65/40x40) until bay_outer_mm (bayclipmirror,
  // cohort E) supplies the centre and bayGapRingMm wires in;
  // re-measure again on the E+F+G tree.
  const forms: [string, PlanInputLayer, number, number][] = [
    ["80x80 r5 cx40 centred", bay(80, 80, 5, 35.051), 131.157, 131.753498],
    ["80x80 r5 cx25 trailing-short", bay(80, 80, 5, 20.051), 79.607, 79.959519],
    ["80x80 r5 cx55 leading-short", bay(80, 80, 5, 20.051), 115.798, 79.959519],
    ["80x80 r5 cx65 leading-short", bay(80, 80, 5, 10.051), 80.765, 42.225458],
    ["80x60 r8 cx55 leading-short", bay(80, 60, 8, 17.001), 98.665, 60.790377],
    ["40x40 r5 cx25 leading-short", bay(40, 40, 5, 10.051), 38.169, 20.892592],
  ];
  for (const [name, l, flown, pin] of forms) {
    test(`${name}: decision pin (flown ${flown}, shorter-land bound, no centre record yet)`, () => {
      expect(estPocket(l, tool, st, null, 0, 0)).toBeCloseTo(pin, 6);
    });
  }


  // Stack wiring (cohort G rebase onto bayclipmirror):
  // bay_outer_mm [0, cx, r] supplies the centre; est =
  // flown + 0.200 approach on every censused form,
  // leading-short included (bound min(trailing,
  // leading+2r), diagonal ring form).
  const centred: [string, number, number, number, number, number, number, number][] = [
    ["80x80 r5 cx40", 80, 80, 5, 40, 35.051, 131.157, 131.357215],
    ["80x80 r5 cx25", 80, 80, 5, 25, 20.051, 79.607, 79.807015],
    ["80x80 r5 cx55", 80, 80, 5, 55, 20.051, 115.798, 115.997757],
    ["80x80 r5 cx65", 80, 80, 5, 65, 10.051, 80.765, 80.964796],
    ["80x60 r8 cx40", 80, 60, 8, 40, 32.001, 96.597, 96.79724],
    ["80x60 r8 cx55", 80, 60, 8, 55, 17.001, 98.665, 98.864952],
    ["40x40 r5 cx20", 40, 40, 5, 20, 15.051, 29.162, 29.362218],
    ["40x40 r5 cx25", 40, 40, 5, 25, 10.051, 38.169, 38.368805],
  ];
  for (const [name, W, H, r, cx, collapse, flown, pin] of centred) {
    test(`centre-wired ${name}: est = flown ${flown} + 0.200`, () => {
      const l: any = bay(W, H, r, collapse);
      l.est.bay_outer_mm = [0, cx, r];
      expect(estPocket(l, tool, st, null, 0, 0)).toBeCloseTo(pin, 6);
    });
  }

  // bayGapRingMm: exact flown ring lengths (pocketRings segs
  // with west line replaced by the flown diagonal, probe3
  // 960-case grid). Centre moves the length; leading-short
  // rings form past the shorter land.
  const rings: [string, [number, number, number, number, number], number][] = [
    ["80x80 r5 cx40 d8.255", [80, 80, 5, 40, 8.255], 292.339149],
    ["80x80 r5 cx25 d8.255", [80, 80, 5, 25, 8.255], 292.481234],
    ["80x80 r5 cx55 d8.255", [80, 80, 5, 55, 8.255], 292.290444],
    ["80x80 r5 cx55 d23.495 past shorter land", [80, 80, 5, 55, 23.495], 268.062276],
    ["80x80 r5 cx65 d18.415 past shorter land", [80, 80, 5, 65, 18.415], 287.324047],
    ["80x60 r8 cx40 d8.255", [80, 60, 8, 40, 8.255], 249.763437],
    ["80x60 r8 cx55 d28.575", [80, 60, 8, 55, 28.575], 225.867447],
    ["40x40 r5 cx25 d13.335 past shorter land", [40, 40, 5, 25, 13.335], 127.596656],
    ["80x80 r5 cx40 d33.655", [80, 80, 5, 40, 33.655], 243.399788],
  ];
  for (const [name, args, pin] of rings) {
    test(`bayGapRingMm ${name} = flown ring ${pin}`, () => {
      expect(bayGapRingMm(...args)).toBeCloseTo(pin, 6);
    });
  }
  test("bayGapRingMm bound: trailing land / leading+2r / min(W,H)/2", () => {
    expect(bayGapRingMm(80, 80, 5, 25, 20)).not.toBeNull(); // d == trailing land forms
    expect(bayGapRingMm(80, 80, 5, 25, 20.955)).toBeNull(); // past trailing land: no ring
    expect(bayGapRingMm(80, 80, 5, 55, 30)).not.toBeNull(); // d == leading land + 2r forms
    expect(bayGapRingMm(80, 80, 5, 55, 30.01)).toBeNull();
    expect(bayGapRingMm(80, 80, 5, 65, 20)).not.toBeNull();
    expect(bayGapRingMm(80, 80, 5, 65, 20.955)).toBeNull();
    expect(bayGapRingMm(80, 60, 8, 40, 30)).toBeNull(); // d == min(W,H)/2: no ring
  });
  test("bayGapRingMm hostile: never invents a length", () => {
    expect(bayGapRingMm(80, 80, 5, 40, 4.9)).toBeNull(); // d < r regime, not this form
    expect(bayGapRingMm(80, 80, 5, NaN, 8.255)).toBeNull();
    expect(bayGapRingMm(80, 80, -5, 40, 8.255)).toBeNull();
    expect(bayGapRingMm(80, 80, 5, 5, 8.255)).toBeNull(); // trailing land zero
    expect(bayGapRingMm(80, 80, 5, 75, 8.255)).toBeNull(); // leading land zero
    expect(bayGapRingMm(80, 80, 5, 40, 1e9)).toBeNull();
    expect(bayGapRingMm(-80, 80, 5, 40, 8.255)).toBeNull();
    expect(bayGapRingMm(80, 80, 5, 40, Infinity)).toBeNull();
  });

  // Scalar indistinguishability: cx25 and cx55 records are
  // identical in every stored scalar; est cannot separate
  // flown 79.607 from 115.798 without bay_outer_mm.
  test("cx25/cx55 scalar records price identically on base", () => {
    const a = estPocket(bay(80, 80, 5, 20.051), tool, st, null, 0, 0);
    const b = estPocket(bay(80, 80, 5, 20.051), tool, st, null, 0, 0);
    expect(a).toBe(b);
    expect(a).toBeCloseTo(79.959519, 6);
  });

  // Hostile + cross-shift: absent/hostile records never invent
  // a centre price; repeat plan byte-identical.
  const mut = (f: (l: any) => void) => {
    const l: any = JSON.parse(JSON.stringify(bay(80, 80, 5, 35.051)));
    f(l);
    return estPocket(l, tool, st, null, 0, 0);
  };
  test("cross-shift: no loop_rings (old stored) byte-identical", () => {
    // 97.138643 + elsemrrcap f421328a 3.163100 (chunk35).
    expect(mut((l) => delete l.est.loop_rings)).toBeCloseTo(100.301743, 6);
  });
  test("cross-shift: repeat plan byte-identical", () => {
    const l = bay(80, 80, 5, 20.051);
    expect(estPocket(l, tool, st, null, 0, 0)).toBe(estPocket(l, tool, st, null, 0, 0));
  });
  test("hostile: bay_outer_mm hostile ignored, valid centre wires in", () => {
    const l: any = bay(80, 80, 5, 35.051);
    l.est.bay_outer_mm = [0, 55, 5];
    expect(estPocket(l, tool, st, null, 0, 0)).toBeCloseTo(115.997757, 6);
    l.est.bay_outer_mm = [9, NaN, -5];
    expect(estPocket(l, tool, st, null, 0, 0)).toBeCloseTo(131.753498, 6);
    l.est.bay_outer_mm = "bogus";
    expect(estPocket(l, tool, st, null, 0, 0)).toBeCloseTo(131.753498, 6);
  });
  test("hostile: collapse negative/huge bounded finite, unchanged", () => {
    expect(mut((l) => (l.est.loop_rings[0].collapse_mm = -5))).toBeCloseTo(100.301743, 6);
    expect(mut((l) => (l.est.loop_rings[0].collapse_mm = 1e9))).toBeCloseTo(131.753498, 6);
  });
});
