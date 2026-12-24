// Bay host composition (bayclipmirror §4.2, v426bayhostcompose).
//
// The single-island bay mirror is bayclipmirror's (READY,
// awaiting cohort merge, NOT in this base): its bay_outer_mm
// record is the admission proof for island clipping. This
// slice censuses the host forms around it on base 5f4baaf:
//
//   bay, no island   est 96.648 vs flown 131.157 (-26.3%)
//   bay 80x60 r8     est 75.066 vs flown 96.597 (-22.3%)
//   bay cx25 (lands 20/50) est 96.648 vs flown 79.607
//                    (+21.4% — collapse_mm ignored, ring count
//                    from bbox)
//   bay 40x40 r5     est 26.723 vs flown 29.162 (-8.4%)
//   bay depth 8      est 271.830 vs flown 373.181 (-27.2%)
//   rect 80x80 control est 88.537 vs flown 88.337 (+0.2%)
//   bay+island+child est 87.046 vs flown 170.959 (-49.1%)
//   bay+2 islands    est 88.937 vs flown 219.966 (-59.6%)
//   estFinish bay    21.055 vs flown 22.011; bay+island
//                    29.530 vs 31.609 (shrink-form contour
//                    302.924 vs true offset 320.257 at d=3.175)
//
// (EM6.35 feed 30 plunge 10 stepover 2.54 stepdown 3, depth 3
// one level, gap 5; generator toolpathsEnvelope, flown
// nominal feed/30 + plunge/10 + rapid/50; probe
// ~/workspace/tmp-scratch/v426bayhostcompose/probe{,2,6}.ts.
// Bay = rect W x H + semicircular bay r on the north side;
// classifier record per bayclipmirror §0: five 90deg angles,
// perim 2(W+H)-2r+pi*r, area W*H+pi*r^2/2, bbox [0,0,W,H+r],
// shrink 7.176, loop_rings collapse_mm = shorter-land bound
// measured by loopCollapseMm (35.051 centred 80x80 r5,
// 20.051 at cx25, 30.001 80x60 r8). Five stored bench jobs:
// zero island_count records, zero five-angle records —
// production delta zero either way.)
//
// Why the no-island bay under-prices: the else-branch ring
// sum prices ring k at perim - shrink*d_k (monotone decay)
// capped by the MRR area sweep. A bay's true offset length
// is non-monotone — the reflex mouth corners swing join
// arcs of radius d (270deg each while r/2 < d < r, one
// 2pi-atan(2r/d) arc plus the gap diagonal past d >= r), so
// rings stay ~240-320 mm out to the land bound instead of
// decaying to zero. Ring lengths measured on pocketRings
// across regimes (probe3/4): d <= r/2 merged arc
// (r-d)(pi+2asin(d/(r-d))) + lines 2(W+H)-8d-2sqrt(r^2-2rd);
// r/2 < d < r: perim + (2pi-8)d; d >= r: 2(W+H)-2r-8d +
// d(2pi-atan(2r/d)) + diagonal excess. Rings form iff
// d < collapse_mm (shorter land) and d < min(W,H)/2.
//
// Admission without bay_outer_mm: five 90deg angles +
// perim/bbox solve r = (2(bw+bh)-perim)/(4-pi) + area
// confirming the orientation + loop_rings collapse bound.
// Centre offset is not carried, so the d >= r diagonal uses
// the centred form (bounded residual, §4); bay+child and
// multi-island bay stay refused to MRR + fallthrough
// entries (decision pins below) until bay_outer_mm lands
// and child composition can be proven — false admission
// would under-price flown by ~49%.
//
// Run: bun test lib/pipeline/est_pocket_bay_host.test.ts
import { describe, test, expect } from "bun:test";
import {
  estPocket,
  estFinish,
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

type B = [number, number, number, number];
const isl = (cx: number, cy: number, r: number) => ({
  perim_mm: Math.round(2 * Math.PI * r * 1000) / 1000,
  bbox_mm: [cx - r, cy - r, cx + r, cy + r] as B,
  start_mm: [cx + r, cy] as [number, number],
  outward_mm: [1, 0] as [number, number],
});
const childCirc = (cx: number, cy: number, r: number) => ({
  bbox_mm: [cx - r, cy - r, cx + r, cy + r] as B,
  perimeter_mm: Math.round(2 * Math.PI * r * 1000) / 1000,
  shrink: 6.283,
  start_mm: [cx + r, cy] as [number, number],
  collapse_mm: r + 0.001,
});

function bay(
  W: number,
  H: number,
  r: number,
  collapse: number,
  opts: { depth?: number; islands?: object[]; children?: object[] } = {},
): PlanInputLayer {
  const perim = 2 * (W + H) - 2 * r + Math.PI * r;
  const area = W * H + (Math.PI * r * r) / 2;
  const islands = opts.islands ?? [];
  const islArea = islands.reduce(
    (s: number, i: any) => s + Math.PI * ((i.bbox_mm[2] - i.bbox_mm[0]) / 2) ** 2,
    0,
  );
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: opts.depth ?? 3,
    est: {
      area_mm2: Math.round((area - islArea) * 1000) / 1000,
      perimeter_mm: Math.round(perim * 1000) / 1000,
      min_width_mm: Math.min(W, H + r),
      depth_mm: opts.depth ?? 3,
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
      ...(islands.length ? { island_count: islands.length, islands } : {}),
      start_mm: [0, 0],
      winding_ccw: true,
      ...((opts.children ?? []).length ? { child_outers: opts.children } : {}),
    } as PlanInputLayer["est"],
  };
}

describe("bay host composition (v426bayhostcompose)", () => {
  // Flown-anchored bands: rect control prices flown + 0.200
  // (nominal approach); the bay ring model must land within
  // 2% of flown (centred-diagonal residual stands, §4).
  // Exact pins measured on the M2 tree: flown + 0.200
  // nominal approach + centred-chord residual (0.08-0.40).
  const noIsland: [string, PlanInputLayer, number, number][] = [
    ["bay80x80 r5", bay(80, 80, 5, 35.051), 131.157, 131.753498],
    ["bay80x80 r5 depth8", bay(80, 80, 5, 35.051, { depth: 8 }), 373.181, 376.293969],
    ["bay80x60 r8", bay(80, 60, 8, 30.001), 96.597, 97.173228],
    ["bay80 cx25 lands20/50", bay(80, 80, 5, 20.051), 79.607, 79.959519],
    ["bay40x40 r5", bay(40, 40, 5, 15.051), 29.162, 29.438081],
  ];
  for (const [name, l, flown, pin] of noIsland) {
    test(`${name} no island: ring model, not MRR/shrink-sum (flown ${flown})`, () => {
      const got = estPocket(l, tool, st, null, 0, 0);
      expect(Math.abs(got - flown) / flown).toBeLessThan(0.02);
      expect(got).toBeCloseTo(pin, 6);
    });
  }

  const finish: [string, PlanInputLayer, number, number][] = [
    ["bay80 finish", bay(80, 80, 5, 35.051), 22.011, 22.210943],
    ["bay80x60 r8 finish", bay(80, 60, 8, 30.001), 18.622, 18.822091],
  ];
  for (const [name, l, flown, pin] of finish) {
    test(`${name}: bay contour, not shrink-form (flown ${flown})`, () => {
      const got = estFinish(l, tool, st, []);
      expect(Math.abs(got - flown) / flown).toBeLessThan(0.02);
      expect(got).toBeCloseTo(pin, 6);
    });
  }
  test("bay+island finish: bay outer contour (flown 31.609, island residual §4)", () => {
    const l = bay(80, 80, 5, 35.051, { islands: [isl(40, 40, 15)] });
    expect(estFinish(l, tool, st, [])).toBeCloseTo(30.685397, 6);
  });

  // Decision pins: bay+child and multi-island bay refuse to
  // MRR + fallthrough island entries on this base — exact
  // current prices, bounded delta vs flown recorded above.
  // Admission waits on bayclipmirror's bay_outer_mm.
  test("bay+island+child refuses (decision pin, flown 170.959)", () => {
    const l = bay(80, 80, 5, 35.051, {
      islands: [isl(40, 40, 15)],
      children: [childCirc(40, 40, 5)],
    });
    expect(estPocket(l, tool, st, null, 0, 0)).toBeCloseTo(87.045977, 6);
  });
  test("bay+island+child depth8 refuses (decision pin, flown 506.314)", () => {
    const l = bay(80, 80, 5, 35.051, {
      depth: 8,
      islands: [isl(40, 40, 15)],
      children: [childCirc(40, 40, 5)],
    });
    expect(estPocket(l, tool, st, null, 0, 0)).toBeCloseTo(242.962985, 6);
  });
  test("multi-island bay refuses (decision pin, flown 219.966)", () => {
    const l = bay(80, 80, 5, 35.051, { islands: [isl(25, 40, 10), isl(55, 40, 10)] });
    expect(estPocket(l, tool, st, null, 0, 0)).toBeCloseTo(88.936673, 6);
  });

  // Hostile + cross-shift: unproven records price the
  // else-branch ring sum. Pins decomposed (suite-debt
  // chunk35): elsemrrcap f421328a uncapped cutT to fullT
  // (+3.163100 on the 80x80 r5 form, +1.850764 area+100,
  // +5.309093 NaN perim; probe c9315d28->f421328a exact),
  // then slotcollapsecap 0eb489ae capped else ring count
  // at validated collapse_mm (-3.959944 where loop_rings
  // survives the mutation; proven bay exempt, chunk28).
  const mut = (f: (l: any) => void) => {
    const l: any = JSON.parse(JSON.stringify(bay(80, 80, 5, 35.051)));
    f(l);
    return estPocket(l, tool, st, null, 0, 0);
  };
  test("cross-shift: no loop_rings (old stored record) byte-identical", () => {
    // Else-branch price + land-corner diagonal 0.490981
    // + elsemrrcap 3.163100.
    expect(mut((l) => delete l.est.loop_rings)).toBeCloseTo(100.301743, 6);
  });
  test("cross-shift: no corner angles byte-identical", () => {
    expect(mut((l) => delete l.est.corner_angles_deg)).toBeCloseTo(95.850818, 6);
  });
  test("hostile: area inconsistent with bay proof refuses", () => {
    // Bay proof refuses; else price = 97.959998
    // + elsemrrcap 1.850764 - slotcollapsecap 3.959944.
    expect(mut((l) => (l.est.area_mm2 += 100))).toBeCloseTo(95.850818, 6);
  });
  test("hostile: four angles (rect claim on bay scalars) refuses", () => {
    expect(mut((l) => (l.est.corner_angles_deg = [90, 90, 90, 90]))).toBeCloseTo(95.850818, 6);
  });
  test("hostile: collapse below wall offset prices no bay rings", () => {
    expect(mut((l) => (l.est.loop_rings[0].collapse_mm = 1))).toBeCloseTo(100.301743, 6);
  });
  test("hostile: huge collapse capped at centred land, same price", () => {
    expect(mut((l) => (l.est.loop_rings[0].collapse_mm = 1e9))).toBeCloseTo(131.753498, 6);
  });
  test("hostile: NaN perimeter never invents a bay price", () => {
    const l: any = bay(80, 80, 5, 35.051);
    l.est.perimeter_mm = NaN;
    expect(estPocket(l, tool, st, null, 0, 0)).toBeCloseTo(102.099822, 6);
  });
});
