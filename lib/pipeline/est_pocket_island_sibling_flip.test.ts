// Sibling flips to island of an even child (v426siblingflip,
// twochildtangent 34298ca7 section 4.2): the generator groups
// loops by nestingDepth -- each loop's FIRST point ray-cast
// against the chorded outline of every other loop. With two
// child loops inside one island, a sibling whose start reads
// inside the other (even) child flips to an island OF THAT
// CHILD's pocket (depth 3: outer + island + sibling): no
// rings for the flipped sibling, one contour inside the even
// child's set, and the even child's rings clip against it.
// The estimator prices both child ring sets regardless:
// gap0.5 C20 + childC5@35 + childC10@49.5 est 105.247 vs
// flown 108.083; tangent start90 (childC10@50 start 90, the
// sibling start on its boundary) est 105.154 vs flown
// 106.510. Disjoint from childwallgapclip (single child) and
// twochildtangent (odd child parented to the outer set):
// here exactly one child is even and the odd sibling reads
// inside it. Bay outer excluded (baychildadmit stack).
//
// Census (battery section 0, EM6.35 feed30 plunge10 stepover
// 2.54 stepdown3 depth3, rect 80x80 / circ R40, buildPocket
// flown vs estPocket, area-absent classifier-true records).
//
// Run: bun test lib/pipeline/est_pocket_island_sibling_flip.test.ts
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
const R = (x: number) => Math.round(x * 1000) / 1000;

type Shape =
  | { kind: "circle"; r: number; cx: number; cy: number; a?: number }
  | { kind: "rect"; w: number; h: number; cx: number; cy: number };
const C = (r: number, cx: number, cy: number, a = 0): Shape => ({ kind: "circle", r, cx, cy, a });
const Rc = (w: number, h: number, cx: number, cy: number): Shape => ({ kind: "rect", w, h, cx, cy });
const dims = (s: Shape) => (s.kind === "circle" ? [2 * s.r, 2 * s.r] : [s.w, s.h]);
const per = (s: Shape) => (s.kind === "circle" ? 2 * Math.PI * s.r : 2 * (s.w + s.h));
const startOf = (s: Shape): [number, number] =>
  s.kind === "circle"
    ? [s.cx + s.r * Math.cos(((s.a ?? 0) * Math.PI) / 180), s.cy + s.r * Math.sin(((s.a ?? 0) * Math.PI) / 180)]
    : [s.cx - s.w / 2, s.cy - s.h / 2];

function layer(
  outer: "rect" | "circ",
  isls: Shape[],
  children: Shape[] = [],
  depth = 3,
): PlanInputLayer {
  const o =
    outer === "rect"
      ? { perimeter_mm: 320, min_width_mm: 80, corner_angles_deg: [90, 90, 90, 90], bbox_mm: [0, 0, 80, 80], shrink: 8, start_mm: [0, 0] }
      : { perimeter_mm: 251.327, min_width_mm: 80, corner_angles_deg: [], bbox_mm: [0, 0, 80, 80], shrink: 6.283, start_mm: [80, 40] };
  return {
    layer: `POCKET_D${depth.toFixed(2)}`,
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: {
      ...o,
      depth_mm: depth,
      loop_count: 1,
      notches: [],
      island_count: isls.length,
      islands: isls.map((i) => {
        const [iw, ih] = dims(i);
        return {
          perim_mm: R(per(i)),
          bbox_mm: [R(i.cx - iw / 2), R(i.cy - ih / 2), R(i.cx + iw / 2), R(i.cy + ih / 2)],
          start_mm: [R(i.cx + iw / 2), R(i.cy)],
          outward_mm: [1, 0],
        };
      }),
      ...(children.length
        ? {
            child_outers: children.map((c) => {
              const [cw, ch] = dims(c);
              const s = startOf(c);
              return {
                bbox_mm: [R(c.cx - cw / 2), R(c.cy - ch / 2), R(c.cx + cw / 2), R(c.cy + ch / 2)],
                perimeter_mm: R(per(c)),
                start_mm: [R(s[0]), R(s[1])],
                shrink: c.kind === "rect" ? 8 : 6.283,
                collapse_mm: R(Math.min(cw, ch) / 2 + 0.026),
              };
            }),
          }
        : {}),
      winding_ccw: true,
    },
  } as unknown as PlanInputLayer;
}

const est = (l: PlanInputLayer, al = 0, oc = 0) => estPocket(l, tool, st, null, al, oc);
const d = 10 / Math.SQRT2;
describe("sibling flip to island of even child (v426siblingflip)", () => {
  // Flown-anchored bands (within 1.6% of flown; the base
  // control offset is +0.84 rect / +0.20 circ).
  const cases: [string, PlanInputLayer, number, number?, number?][] = [
    ["gap0.5 headline", layer("rect", [C(20, 40, 40)], [C(5, 35, 40), C(10, 49.5, 40)]), 108.083],
    ["gap0.5 order swap", layer("rect", [C(20, 40, 40)], [C(10, 49.5, 40), C(5, 35, 40)]), 108.083],
    ["tangent start90", layer("rect", [C(20, 40, 40)], [C(5, 35, 40), C(10, 50, 40, 90)]), 106.510],
    ["tangent start90 order swap", layer("rect", [C(20, 40, 40)], [C(10, 50, 40, 90), C(5, 35, 40)]), 106.510],
    ["even child deeper B@47", layer("rect", [C(20, 40, 40)], [C(5, 35, 40), C(10, 47, 40)]), 108.372],
    ["sibling C3", layer("rect", [C(20, 40, 40)], [C(3, 37, 40), C(10, 49.5, 40)]), 107.265],
    ["sibling C7", layer("rect", [C(20, 40, 40)], [C(7, 33, 40), C(10, 49.5, 40)]), 108.907],
    ["circ outer gap0.5", layer("circ", [C(20, 40, 40)], [C(5, 35, 40), C(10, 49.5, 40)]), 68.533],
    ["circ outer start90", layer("circ", [C(20, 40, 40)], [C(5, 35, 40), C(10, 50, 40, 90)]), 66.960],
    ["rect island gap", layer("rect", [Rc(36, 28, 40, 40)], [C(4, 36, 40), C(8, 47.5, 40)]), 93.980],
    ["rect island start90", layer("rect", [Rc(36, 28, 40, 40)], [C(4, 36, 40), C(8, 48, 40, 90)]), 93.127],
    ["north transposed gap", layer("rect", [C(20, 40, 40)], [C(5, 40, 35, 90), C(10, 40, 49.5, 90)]), 108.107],
    ["west mirror gap", layer("rect", [C(20, 40, 40)], [C(5, 45, 40, 180), C(10, 30.5, 40, 180)]), 108.201],
    ["diag gap", layer("rect", [C(20, 40, 40)], [C(5, 40 - 5 / Math.SQRT2, 40 - 5 / Math.SQRT2, 45), C(10, 40 + 9.5 / Math.SQRT2, 40 + 9.5 / Math.SQRT2, 45)]), 108.072],
    ["isl C15 gap", layer("rect", [C(15, 40, 40)], [C(3, 37, 40), C(8, 46.5, 40)]), 103.249],
    ["isl offset gap", layer("rect", [C(20, 35, 35)], [C(5, 30, 35), C(10, 44.5, 35)]), 118.784],
    ["gap depth8", layer("rect", [C(20, 40, 40)], [C(5, 35, 40), C(10, 49.5, 40)], 8), 321.029],
    ["gap allowance0.5", layer("rect", [C(20, 40, 40)], [C(5, 35, 40), C(10, 49.5, 40)]), 110.230, 0.5],
    ["gap overcut0.5", layer("rect", [C(20, 40, 40)], [C(5, 35, 40), C(10, 49.5, 40)]), 114.081, 0, 0.5],
    ["start90 depth8", layer("rect", [C(20, 40, 40)], [C(5, 35, 40), C(10, 50, 40, 90)], 8), 312.589],
    ["overlap C8+C8 parity form", layer("rect", [C(20, 40, 40)], [C(8, 36, 40), C(8, 46, 40)]), 105.532],
  ];
  for (const [name, l, flown, al = 0, oc = 0] of cases) {
    test(`${name}: within 1.6% of flown ${flown}`, () => {
      const got = est(l, al, oc);
      expect(Math.abs(got - flown) / flown).toBeLessThan(0.016);
    });
  }

  // Byte-identical controls: adjacent forms the mirror must
  // not move (base pins measured section 0).
  const controls: [string, PlanInputLayer, number][] = [
    ["single tangent child (childwallgapclip cell)", layer("rect", [C(20, 40, 40)], [C(10, 50, 40)]), 100.627585],
    ["two normal apart", layer("rect", [C(20, 40, 40)], [C(5, 30, 40), C(8, 48, 40)]), 103.636936],
    ["twochild headline both flip to outer", layer("rect", [C(20, 40, 40)], [C(5, 35, 40), C(10, 50, 40)]), 105.257458],
    ["west tangent reads inside", layer("rect", [C(20, 40, 40)], [C(5, 45, 40), C(10, 30, 40, 180)]), 105.130458],
    ["sibling start outside even child", layer("rect", [C(20, 40, 40)], [C(5, 35, 40, 90), C(10, 49.5, 40)]), 105.323198],
    ["three children residual", layer("rect", [C(20, 40, 40)], [C(4, 32, 34), C(4, 32, 46), C(10, 49.5, 40)]), 106.301879],
    ["rect child residual", layer("rect", [C(20, 40, 40)], [C(5, 33, 40), Rc(16, 12, 50, 40)]), 103.254443],
    ["tangent straddle hostile", layer("rect", [C(20, 40, 40)], [C(5, 35, 40), C(10, 50.5, 40, 90)]), 99.832577],
    ["child outside hostile", layer("rect", [C(20, 40, 40)], [C(5, 35, 40), C(5, 70, 40)]), 101.969939],
    ["multi-island residual", layer("rect", [C(15, 25, 40), C(15, 55, 40)], [C(4, 20, 40), C(8, 62, 40)]), 12.4],
  ];
  for (const [name, l, pin] of controls) {
    test(`control byte-identical: ${name}`, () => {
      expect(est(l)).toBeCloseTo(pin, 6);
    });
  }

  test("hostile records byte-identical (NaN/bogus/off-circle/concave-cf)", () => {
    const headline = () => layer("rect", [C(20, 40, 40)], [C(5, 35, 40), C(10, 49.5, 40)]);
    const muts: [(l: PlanInputLayer) => void, number][] = [
      [(l) => (l.est.child_outers![1]!.perimeter_mm = NaN), 11.54],
      [(l) => (l.est.child_outers![1]!.bbox_mm = [NaN, 30, 59.5, 50]), 11.54],
      [(l) => (l.est.child_outers![1]!.start_mm = [NaN, 40]), 11.54],
      [(l) => (l.est.child_outers![0]!.shrink = NaN), 105.247420],
      [(l) => (l.est.islands![0]!.perim_mm = NaN), 10.68],
      [(l) => (l.est.child_outers![1]!.perimeter_mm = 999), 230.066518],
      [(l) => (l.est.child_outers![1]!.start_mm = [55, 40]), 105.247458],
      [(l) => (l.est.child_outers![1]!.shrink = 8), 104.191918],
    ];
    for (const [mut, pin] of muts) {
      const l = headline();
      mut(l);
      const got = est(l);
      expect(Number.isFinite(got)).toBe(true);
      expect(got).toBeCloseTo(pin, 6);
    }
    const conc = layer("rect", [Rc(36, 28, 40, 40)], [C(4, 36, 40), C(8, 47.5, 40)]);
    conc.est.islands![0]!.contour_factor = 5.854;
    expect(est(conc)).toBeCloseTo(91.431142, 6);
  });

  test("exact pins (M2 tree)", () => {
    expect(est(layer("rect", [C(20, 40, 40)], [C(5, 35, 40), C(10, 49.5, 40)]))).toBeCloseTo(108.956205, 6);
    expect(est(layer("rect", [C(20, 40, 40)], [C(5, 35, 40), C(10, 50, 40, 90)]))).toBeCloseTo(107.418002, 6);
    expect(est(layer("circ", [C(20, 40, 40)], [C(5, 35, 40), C(10, 49.5, 40)]))).toBeCloseTo(68.733373, 6);
    expect(est(layer("rect", [Rc(36, 28, 40, 40)], [C(4, 36, 40), C(8, 47.5, 40)]))).toBeCloseTo(94.803132, 6);
    expect(est(layer("rect", [C(20, 40, 40)], [C(8, 36, 40), C(8, 46, 40)]))).toBeCloseTo(106.369230, 6);
  });

  test("cross-shift: repeat/unmutated, order swap equal, transposed", () => {
    const l = layer("rect", [C(20, 40, 40)], [C(5, 35, 40), C(10, 49.5, 40)]);
    const first = est(l);
    est(layer("rect", [C(20, 40, 40)], [C(5, 30, 40), C(8, 48, 40)]));
    expect(est(l)).toBe(first);
    expect(l.est.child_outers!.length).toBe(2);
    expect(l.est.islands!.length).toBe(1);
    // Generator grouping is record-order independent here:
    // flown order swap is identical, so the mirror price is.
    expect(est(layer("rect", [C(20, 40, 40)], [C(10, 49.5, 40), C(5, 35, 40)])))
      .toBeCloseTo(first, 9);
    // Transposed forms carry the flown entry-rapid asymmetry
    // (north 108.107 vs south 108.182 flown).
    const north = est(layer("rect", [C(20, 40, 40)], [C(5, 40, 35, 90), C(10, 40, 49.5, 90)]));
    const south = est(layer("rect", [C(20, 40, 40)], [C(5, 40, 45, 270), C(10, 40, 30.5, 270)]));
    expect(Math.abs(north - south)).toBeLessThan(0.1);
  });
});
