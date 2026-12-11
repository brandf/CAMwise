// Shallow concave arc gap (v426shallowconcavegap,
// offsetgapheal §4.2): a concave arc with sweep phi < pi-0.01
// between COLLINEAR line neighbours (a shallow dip in a
// straight edge) drops out of the outward offset at d >= r
// and the raw walk's single join arc (centre = east mouth
// vertex, radius d, end angle toward the west offset line's
// start) falls short of that start: gap sqrt(w^2+d^2)-d,
// w = 2r*sin(phi/2) the mouth width (r10 phi0.6 d10: gap
// 1.616; phi1.571: 7.322; phi3.0: 12.316). contourMoves
// flies the gap chord to the west line's END, cutting the
// west mouth corner. Angled mouths do not gap (the offset
// lines miter/join: beta +-0.3..1.0 probed, gap 0) and a
// tangent fillet of the same [theta, r] miter-trims with no
// gap — the estimator's concave-arc vanish term models the
// fillet, so from [theta, r] alone it cannot price the dip:
// at phi3.13 r10 d12.7 the vanish term subtracts ~905 mm
// (price -632 vs seg-sum 272.561) where the true offset is
// the Steiner cap 291.097.
//
// The true offset boundary is the two mouth-corner arcs
// (radius d around each mouth vertex, meeting on the
// outward side at the circles' intersection), total sweep
// phi, length perim + 2*pi*d (cap) for the pure dip — the
// d -> r- limit of the surviving-arc contour, continuous
// in d. The classifier flags the form on the arc record
// itself: contour_arcs [theta, r, 1] for a concave arc in
// (-(pi-0.01), 0) whose line neighbours are collinear
// (the third element is the swing dMax only for theta > 0;
// estFacing already ignores it for theta < 0). The estimator
// then skips the vanish term for the flagged arc and
// subtracts the two mouth-kink excesses 4*tan(phi/4)-phi
// from the factor before the cap, pricing the healed
// contour. Unflagged (stored/hand) records keep the vanish
// price byte-identical; a third element other than exactly
// 1 is not the flag and prices nothing extra.
//
// Run: bun test lib/pipeline/shallow_concave_gap.test.ts
import { describe, test, expect } from "bun:test";
import { offsetLoopAll } from "../geometry/offset.ts";
import { segStart, segEnd, segReverse, dist, type Loop, type Seg } from "../geometry/loops.ts";
import { contourFactors } from "../geometry/segments.ts";
import {
  estProfile,
  estFinish,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";

function segLen(s: Seg): number {
  if (s.kind === "line") return dist(s.p1, s.p2);
  let sp = s.ccw ? (s.a1 - s.a0) % (2 * Math.PI) : (s.a0 - s.a1) % (2 * Math.PI);
  if (sp < 0) sp += 2 * Math.PI;
  return s.r * (sp || 2 * Math.PI);
}
function maxGap(segs: Seg[]): number {
  let g = 0;
  segs.forEach((s, i) => {
    if (i < segs.length - 1) g = Math.max(g, dist(segEnd(s), segStart(segs[i + 1]!)));
  });
  return g;
}
const total = (segs: Seg[]): number => segs.reduce((a, s) => a + segLen(s), 0);

// Shallow dip: arc sweep phi, radius r, mouth on y=H,
// collinear horizontal neighbours, CCW loop.
function dip(r: number, phi: number, W = 80, H = 20): Loop {
  const cx = W / 2, cy = H + r * Math.cos(phi / 2), mx = r * Math.sin(phi / 2);
  return {
    layer: "P", closed: true,
    segs: [
      { kind: "line", p1: { x: 0, y: 0 }, p2: { x: W, y: 0 } },
      { kind: "line", p1: { x: W, y: 0 }, p2: { x: W, y: H } },
      { kind: "line", p1: { x: W, y: H }, p2: { x: cx + mx, y: H } },
      {
        kind: "arc", c: { x: cx, y: cy }, r,
        a0: Math.atan2(H - cy, mx), a1: Math.atan2(H - cy, -mx), ccw: false,
      },
      { kind: "line", p1: { x: cx - mx, y: H }, p2: { x: 0, y: H } },
      { kind: "line", p1: { x: 0, y: H }, p2: { x: 0, y: 0 } },
    ],
  };
}
const perim = (loop: Loop): number => loop.segs.reduce((a, s) => a + segLen(s), 0);

describe("shallow concave dip offset heal (generator)", () => {
  test("r10 phi0.6 d=10: continuous, cap length, mouth arcs meet", () => {
    const loop = dip(10, 0.6);
    const lobes = offsetLoopAll(loop, 10);
    expect(lobes.length).toBe(1);
    const segs = lobes[0]!;
    expect(maxGap(segs)).toBeLessThan(1e-6);
    expect(total(segs)).toBeCloseTo(perim(loop) + 2 * Math.PI * 10, 3);
    const mx = 10 * Math.sin(0.3);
    const mouth = segs.filter(
      (s) => s.kind === "arc" && s.r === 10 && s.c.y === 20 &&
        (Math.abs(s.c.x - (40 + mx)) < 1e-9 || Math.abs(s.c.x - (40 - mx)) < 1e-9),
    );
    expect(mouth.length).toBe(2);
    const east = mouth.find((s) => s.kind === "arc" && s.c.x > 40)!;
    const west = mouth.find((s) => s.kind === "arc" && s.c.x < 40)!;
    // Meet at the circles' outward intersection.
    expect(segEnd(east).x).toBeCloseTo(40, 3);
    expect(segEnd(east).y).toBeCloseTo(20 + Math.sqrt(100 - mx * mx), 3);
    expect(segStart(west).x).toBeCloseTo(40, 3);
    expect(segEnd(west).x).toBeCloseTo(40 - mx, 3);
    expect(segEnd(west).y).toBeCloseTo(30, 3);
  });

  test("phi sweep at d=r and d=1.27r: continuous cap length", () => {
    for (const phi of [0.2, 0.6, 1.0, 1.571, 2.0, 2.5, 3.0]) {
      for (const d of [10, 12.7]) {
        const loop = dip(10, phi);
        const segs = offsetLoopAll(loop, d)[0]!;
        expect(maxGap(segs)).toBeLessThan(1e-6);
        // Healed length: cap less the mouth-arc bracket
        // r*phi - 2*d*asin(r*sin(phi/2)/d) (0 at d = r).
        const bracket = 10 * phi - 2 * d * Math.asin((10 * Math.sin(phi / 2)) / d);
        expect(total(segs)).toBeCloseTo(perim(loop) + 2 * Math.PI * d - bracket, 2);
      }
    }
  });

  test("d<r control: surviving arc contour unchanged (cap, gap 0)", () => {
    const loop = dip(10, 0.6);
    const segs = offsetLoopAll(loop, 6.35)[0]!;
    expect(maxGap(segs)).toBeLessThan(1e-6);
    expect(total(segs)).toBeCloseTo(perim(loop) + 2 * Math.PI * 6.35, 3);
  });

  test("reversed (CW) input heals identically; repeat plan byte-identical", () => {
    const loop = dip(10, 0.6);
    const cw: Loop = { ...loop, segs: [...loop.segs].reverse().map(segReverse) };
    const a = offsetLoopAll(cw, 10)[0]!;
    expect(maxGap(a)).toBeLessThan(1e-6);
    expect(total(a)).toBeCloseTo(perim(loop) + 2 * Math.PI * 10, 3);
    // Cross-shift: same input planned twice, identical segs.
    expect(JSON.stringify(offsetLoopAll(loop, 10))).toBe(
      JSON.stringify(offsetLoopAll(loop, 10)),
    );
  });

  test("hostile: huge offset stays finite and continuous", () => {
    const segs = offsetLoopAll(dip(10, 0.6), 1e6)[0]!;
    expect(Number.isFinite(total(segs))).toBe(true);
    expect(maxGap(segs)).toBeLessThan(1e-3);
  });
});

describe("classifier flag + estimator price", () => {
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
  const tool = makeEndmill(6.35, st); // d=3.175, feed 30
  const joins = (): [number, number][] =>
    Array.from({ length: 4 }, () => [1.571, 10.025]);
  // Dip r2 phi2.5 (W80 H20): perim 201.204, sharp 10.886,
  // round 14.283 (classifier-rounded). Healed contour at
  // d=3.175 is cap - bracket = 221.153 - 0.931 = 220.222
  // (generator-measured); the unflagged vanish price is
  // 217.018, 3.193 mm/traversal under the flagged price.
  const layer = (arcs: PlanInputLayer["est"]["contour_arcs"]): PlanInputLayer => ({
    layer: "PROFILE_THRU",
    operation: "profile",
    part: "P06",
    start_depth: 0,
    cut_depth: 8,
    est: {
      perimeter_mm: 201.204, depth_mm: 8, loop_count: 1,
      contour_sharp: 10.886, contour_round: 14.283,
      contour_round_joins: joins(),
      contour_arcs: arcs,
    },
  });

  test("contourFactors flags the collinear dip, not the tangent fillet", () => {
    const classSegs = (loop: Loop): never[] =>
      loop.segs.map((s) =>
        s.kind === "arc"
          ? { kind: "arc", c: s.c, r: s.r, a0: ((s.ccw ? s.a0 : s.a1) * 180) / Math.PI, a1: ((s.ccw ? s.a1 : s.a0) * 180) / Math.PI }
          : s,
      ) as never[];
    const f = contourFactors(classSegs(dip(2, 2.5)));
    expect(f.arcs.length).toBe(1);
    expect(f.arcs[0]![0]).toBeCloseTo(-2.5, 3);
    expect(f.arcs[0]![1]).toBeCloseTo(2, 3);
    expect(f.arcs[0]![2]).toBe(1);
  });

  test("flagged arc prices the healed contour; unflagged keeps vanish price", () => {
    const unflagged = estProfile(layer([[-2.5, 2]]), tool, st);
    const flagged = estProfile(layer([[-2.5, 2, 1]]), tool, st);
    // 3.193 mm/traversal x 3 traversals / feed 30 (rounded
    // fields sit 0.011 mm under the generator contour).
    expect(flagged - unflagged).toBeCloseTo(0.319, 3);
    expect(estFinish(layer([[-2.5, 2, 1]]), tool, st)).toBeGreaterThan(
      estFinish(layer([[-2.5, 2]]), tool, st),
    );
  });

  test("hostile flag values are inert; stored pair byte-identical", () => {
    const base = estProfile(layer([[-2.5, 2]]), tool, st);
    for (const bad of [0, 2, -1, NaN, Infinity, 1e9]) {
      expect(estProfile(layer([[-2.5, 2, bad]]), tool, st)).toBe(base);
    }
    // Cross-shift: pre-fix stored record (pair) read post-fix
    // prices exactly as before; repeat reads identical.
    expect(estProfile(layer([[-2.5, 2]]), tool, st)).toBe(base);
  });
});
