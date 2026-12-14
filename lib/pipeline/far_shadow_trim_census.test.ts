// v426farshadowtrim census/decision pin (farjoinland §4.4:
// "shadow wall that also trims neighbour lines (narrow
// neck/channel beyond notch/V records): excess priced, trim
// delta stands as before").
//
// Census on base fbc6db86 (probe
// ~/workspace/tmp-scratch/v426farshadowtrim/probe4.ts, flown
// offsetLoopAll(+d) vs priced outerContourPerim through
// estProfile, far excess (2tan(theta/2)-theta)d added from
// the farjoinland emission for the after-far resid):
// - Plain shadow step (terrace tread2): base resid -1.378
//   at d3.175 = -(excess 1.363 + 3dp rounding); after far
//   excess resid -0.015. Short-segment double shadow
//   (cornerstep g2h2, spike w2h2, stair tread1): base resid
//   -2x excess, after far exact. No trim delta beyond the
//   refused-join excess on step/neck line-line forms
//   (dumbbell neck w2 exact at d2..6, hourglass/mesa/finger/
//   L-leg/serpentine/C-bar exact within rounding).
// - Narrow channel beyond notch/V (stepped wall, mouth6):
//   the channel record [6, 46, -1.288, ~3.031] prices the
//   trim delta exact in base (resid -0.017/-0.021/-0.027 at
//   d3.175/4.5/6). Composition hazard at stack: the far
//   record emits for the three convex junctions inside/at
//   the mouth of this excursion (dMaxOut 3.025/2.025/3.025),
//   so adding far excess on top over-prices by 3x excess
//   (+4.071 contour at d3.175, +7.699 at d6). Far emission
//   must exclude channel-excursion junctions exactly as it
//   excludes notch/V mouth junctions (keep-both: channel
//   trim term + far excess only outside excursions).
// - Neck step (dumbbell, stepped neck wall): base resid
//   +1.918 at d3.175 is the elbow/chamber lobe band
//   (elbowlobeband owns, DONE awaiting cohort); at d6 the
//   channel+notch records price exact (-0.044) and far
//   excess would over-price +7.682 the same way.
// - Unequal-side valley (w4, mesa step2): base resid
//   +26.298 at d3.175, no notch/channel record (mouth
//   neighbours non-collinear) — the three-seg excursion
//   form shallowbottomtrim owns (DONE awaiting cohort,
//   bridged-exact there); not duplicated here.
// Decision: no new trim-delta term in this tree. The trim
// delta is priced by the channel record where it stands,
// owned by elbowlobeband/shallowbottomtrim in the band /
// three-seg forms, and zero beyond far excess on plain
// shadow forms. These pins hold the base prices and the
// composition bound so the stack merge cannot silently
// double-count far excess inside a priced excursion.
import { describe, test, expect } from "bun:test";
import { contourFactors, type ClassSeg } from "../geometry/segments.ts";
import { offsetLoopAll } from "../geometry/offset.ts";
import {
  estProfile,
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
  standard_endmills_in: [0.5],
  standard_endmills_mm: [1],
  stepdown_mm: 3,
  stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: false, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);
st._part_z_top = {};
const r3 = (x: number) => Math.round(x * 1000) / 1000;

function segsOf(pts: [number, number][]): ClassSeg[] {
  return pts.map((p, i) => ({
    kind: "line" as const,
    p1: { x: p[0], y: p[1] },
    p2: { x: pts[(i + 1) % pts.length]![0], y: pts[(i + 1) % pts.length]![1] },
  }));
}
function flown(pts: [number, number][], d: number): number {
  const lobes = offsetLoopAll({ layer: "", segs: segsOf(pts), closed: true } as never, d);
  let per = 0;
  for (const lobe of lobes)
    for (const sg of lobe as never[]) {
      const s = sg as { kind: string; p1: {x:number;y:number}; p2: {x:number;y:number}; r: number; a0: number; a1: number; ccw?: boolean };
      per +=
        s.kind === "line"
          ? Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y)
          : s.r *
            ((((s.ccw === false ? s.a0 - s.a1 : s.a1 - s.a0) % (2 * Math.PI)) +
              2 * Math.PI) %
              (2 * Math.PI) || 2 * Math.PI);
    }
  return per;
}
function descriptor(pts: [number, number][]): PlanInputLayer["est"] {
  const f = contourFactors(segsOf(pts));
  const perim = pts.reduce(
    (s, p, i) =>
      s + Math.hypot(pts[(i + 1) % pts.length]![0] - p[0], pts[(i + 1) % pts.length]![1] - p[1]),
    0,
  );
  const est: Record<string, unknown> = {
    perimeter_mm: r3(perim),
    depth_mm: 8,
    loop_count: 1,
    contour_sharp: r3(f.sharp),
    contour_round: r3(f.round),
  };
  if (f.arcs.length) est.contour_arcs = f.arcs.map((a) => a.map(r3));
  if (f.roundJoins.length)
    est.contour_round_joins = f.roundJoins.map(([t, dm]) => [r3(t), r3(dm)]);
  if (f.outerNotches.length)
    est.contour_outer_notches = f.outerNotches.map(([w, h, a, b]) => [
      r3(w), r3(h), a < 0 ? -1 : r3(a), b < 0 ? -1 : r3(b), 0,
    ]);
  if (f.outerVNotches.length)
    est.contour_outer_v_notches = f.outerVNotches.map(([w, h]) => [r3(w), r3(h)]);
  if (f.outerChannels.length)
    est.contour_outer_channels = f.outerChannels.map(([w, l, fe, c]) => [
      r3(w), r3(l), r3(fe), Math.ceil(c * 1000) / 1000,
    ]);
  if (f.kinkJoinsOut.length)
    est.contour_kink_joins_out = f.kinkJoinsOut.map(([dl, a, b]) => [
      r3(dl), Math.ceil(a * 1000) / 1000, Math.floor(b * 1000) / 1000,
    ]);
  return est as PlanInputLayer["est"];
}
function layer(est: PlanInputLayer["est"]): PlanInputLayer {
  return {
    layer: "PROFILE_THRU",
    operation: "profile",
    part: "P06",
    start_depth: 0,
    cut_depth: 8,
    est,
  } as PlanInputLayer;
}
/** Priced outer contour recovered from estProfile by
 * differential inversion against a Steiner reference whose
 * contour is the flown length (tabs disabled so tab-count
 * thresholds on perimeter_mm cannot pollute the slope). */
function pricedContour(pts: [number, number][], d: number, est = descriptor(pts)): number {
  const tool = makeEndmill(2 * d, st);
  const fl = flown(pts, d);
  const e0 = estProfile(layer(est), tool, st);
  const deriv =
    (estProfile(layer({ ...est, perimeter_mm: (est.perimeter_mm ?? 0) + 10 }), tool, st) - e0) / 10;
  const eRef = estProfile(
    layer({ perimeter_mm: fl - 2 * Math.PI * d, depth_mm: 8, loop_count: 1 }),
    tool,
    st,
  );
  return fl + (e0 - eRef) / deriv;
}
const excess = (d: number) => (2 - Math.PI / 2) * d;

const TERRACE: [number, number][] = [[0,0],[40,0],[40,10],[22,10],[22,12],[20,12],[20,24],[0,24]];
const CORNERSTEP: [number, number][] = [[0,0],[40,0],[40,22],[38,22],[38,24],[0,24]];
const CHANSTEP: [number, number][] = [[0,0],[40,0],[40,24],[23,24],[23,16],[21,16],[21,4],[17,4],[17,24],[0,24]];
const NECKSTEP: [number, number][] = [[0,0],[30,0],[30,12],[35,12],[35,14],[40,14],[40,0],[70,0],[70,30],[40,30],[40,18],[30,18],[30,30],[0,30]];
const VALLEY: [number, number][] = [[0,0],[46,0],[46,22],[29,22],[29,8],[25,8],[25,24],[0,24]];

describe("far shadow trim census (decision pin)", () => {
  test("plain shadow step: base under by exactly one far excess, no trim delta", () => {
    for (const d of [3.175, 4.5, 6]) {
      const resid = pricedContour(TERRACE, d) - flown(TERRACE, d);
      expect(resid).toBeCloseTo(-excess(d), 1);
      expect(Math.abs(resid + excess(d))).toBeLessThan(0.04);
    }
  });
  test("short-segment double shadow: base under by exactly two far excesses", () => {
    for (const d of [3.175, 6]) {
      const resid = pricedContour(CORNERSTEP, d) - flown(CORNERSTEP, d);
      expect(Math.abs(resid + 2 * excess(d))).toBeLessThan(0.04);
    }
  });
  test("stepped-wall channel: channel record prices trim exact in base", () => {
    const f = contourFactors(segsOf(CHANSTEP));
    expect(f.outerNotches).toEqual([]);
    expect(f.outerChannels.length).toBe(1);
    expect(f.outerChannels[0]![0]).toBeCloseTo(6, 3);
    expect(f.outerChannels[0]![1]).toBeCloseTo(46, 3);
    // Composed far-join exclusion: no roundJoinsOut inside
    // the channel excursion; the plain terrace keeps its
    // far record outside any excursion.
    expect(f.roundJoinsOut).toEqual([]);
    expect(contourFactors(segsOf(TERRACE)).roundJoinsOut.length)
      .toBeGreaterThan(0);
    for (const d of [3.175, 4.5, 6]) {
      const resid = pricedContour(CHANSTEP, d) - flown(CHANSTEP, d);
      expect(Math.abs(resid)).toBeLessThan(0.04);
      // Composition bound: three far excesses inside this
      // excursion would over-price by >4mm at d3.175 — the
      // stack must exclude excursion junctions from far.
      expect(3 * excess(d)).toBeGreaterThan(4);
    }
  });
  test("neck step: exact once channel+notch bridge (d6), lobe band below", () => {
    expect(Math.abs(pricedContour(NECKSTEP, 6) - flown(NECKSTEP, 6))).toBeLessThan(0.06);
    const band = pricedContour(NECKSTEP, 3.175) - flown(NECKSTEP, 3.175);
    expect(band).toBeGreaterThan(1.5);
    expect(band).toBeLessThan(2.5);
  });
  test("unequal valley: no record in base, trim stands (shallowbottomtrim form)", () => {
    const f = contourFactors(segsOf(VALLEY));
    expect(f.outerNotches).toEqual([]);
    expect(f.outerChannels).toEqual([]);
    const resid = pricedContour(VALLEY, 3.175) - flown(VALLEY, 3.175);
    expect(resid).toBeGreaterThan(20);
  });
  test("hostile channel records price bounded factor, never invent trim", () => {
    const est = descriptor(CHANSTEP);
    const tool = makeEndmill(6.35, st);
    const base = estProfile(layer({ ...est, contour_outer_channels: undefined }), tool, st);
    for (const bad of [
      [[Number.NaN, 46, -1.288, 3.031]],
      [[6, -46, -1.288, 3.031]],
      [[6, 46, 1e9, 3.031]],
      [[-6, 46, -1.288, 3.031]],
      "bogus",
      [null],
      [[6, 46, -1.288, Number.POSITIVE_INFINITY]],
    ] as never[]) {
      const v = estProfile(layer({ ...est, contour_outer_channels: bad }), tool, st);
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeCloseTo(base, 9);
    }
  });
  test("cross-shift: stored pre-record descriptor byte-identical, repeat plan identical", () => {
    const est = descriptor(CHANSTEP);
    const tool = makeEndmill(6.35, st);
    const stored = { ...est, contour_outer_channels: undefined };
    expect(estProfile(layer(stored), tool, st)).toBe(estProfile(layer(stored), tool, st));
    expect(estProfile(layer(est), tool, st)).toBe(estProfile(layer(descriptor(CHANSTEP)), tool, st));
    // Absent record prices the factor (trim unpriced), the
    // recorded form prices flown — the delta is the trim.
    expect(estProfile(layer(stored), tool, st)).toBeGreaterThan(estProfile(layer(est), tool, st));
  });
});
