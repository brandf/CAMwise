// estPocketIsland child tangent to the island wall
// (baychildadmit §4.4, v426childwallgapclip).
//
// Census first-hand on 5327669e (probe
// ~/workspace/tmp-scratch/v426childwallgapclip/probe*.ts,
// EM6.35 feed30 plunge10 stepover2.54 stepdown3 depth3,
// rect 80x80 / circ R40 outer, buildPocket flown vs
// estPocket, area-absent classifier-true records): a
// circle child inside a circle/rect island prices its
// rings at every wall gap > 0 (gap 0.001: est 100.857 /
// flown 100.587, the constant +0.27 control offset), but
// at exact tangency with the child's start_mm ON the
// island boundary the generator's nestingDepth first-
// point test (pointInLoop on the chorded island outline)
// can read the child as a second ISLAND of the outer
// loop: no child rings fly, one extra island contour
// (radius rChild + toolR + allowance) flies instead —
// east tangent C15+childC10 est 100.857 / flown 98.264
// (contour chained single-flat where its start coincides
// with the island contour start), north/south 101.164 /
// 102.200, diag 95.705 / 101.964, rect island east
// 89.819 / 91.643, circ outer east 69.346 / 66.823.
// The flip is start-point dependent: tangent with start
// elsewhere (start90: 101.027 / 100.756) and west/south-
// rect tangency (pointInLoop reads inside) fly child
// rings as today. Classifier emits the child record by
// centre-in-island regardless, so the record form is
// real; the estimator must mirror the generator's
// first-point nesting read for the proven-shape form.
//
// Run: bun test lib/pipeline/est_pocket_island_child_wallgap.test.ts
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
const R3 = (x: number) => Math.round(x * 1000) / 1000;

type Shape =
  | { kind: "circle"; r: number; cx: number; cy: number; a?: number }
  | { kind: "rect"; w: number; h: number; cx: number; cy: number };
const C = (r: number, cx: number, cy: number, a = 0): Shape => ({
  kind: "circle", r, cx, cy, a,
});
const Rc = (w: number, h: number, cx: number, cy: number): Shape => ({
  kind: "rect", w, h, cx, cy,
});
const dims = (s: Shape): [number, number] =>
  s.kind === "circle" ? [2 * s.r, 2 * s.r] : [s.w, s.h];
const per = (s: Shape) =>
  s.kind === "circle" ? 2 * Math.PI * s.r : 2 * (s.w + s.h);
const startOf = (s: Shape): [number, number] =>
  s.kind === "circle"
    ? [
        s.cx + s.r * Math.cos(((s.a ?? 0) * Math.PI) / 180),
        s.cy + s.r * Math.sin(((s.a ?? 0) * Math.PI) / 180),
      ]
    : [s.cx - s.w / 2, s.cy - s.h / 2];

function layer(
  outer: "rect" | "circ",
  isls: Shape[],
  children: Shape[] = [],
  depth = 3,
): PlanInputLayer {
  const o =
    outer === "rect"
      ? {
          perimeter_mm: 320, min_width_mm: 80,
          corner_angles_deg: [90, 90, 90, 90],
          bbox_mm: [0, 0, 80, 80] as [number, number, number, number],
          shrink: 8, start_mm: [0, 0] as [number, number],
        }
      : {
          perimeter_mm: 251.327, min_width_mm: 80,
          corner_angles_deg: [] as number[],
          bbox_mm: [0, 0, 80, 80] as [number, number, number, number],
          shrink: 6.283, start_mm: [80, 40] as [number, number],
        };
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
          perim_mm: R3(per(i)),
          bbox_mm: [R3(i.cx - iw / 2), R3(i.cy - ih / 2), R3(i.cx + iw / 2), R3(i.cy + ih / 2)] as [number, number, number, number],
          start_mm: [R3(i.cx + iw / 2), R3(i.cy)] as [number, number],
          outward_mm: [1, 0] as [number, number],
        };
      }),
      ...(children.length
        ? {
            child_outers: children.map((c) => {
              const [cw, ch] = dims(c);
              const s = startOf(c);
              return {
                bbox_mm: [R3(c.cx - cw / 2), R3(c.cy - ch / 2), R3(c.cx + cw / 2), R3(c.cy + ch / 2)] as [number, number, number, number],
                perimeter_mm: R3(per(c)),
                start_mm: [R3(s[0]), R3(s[1])] as [number, number],
                shrink: c.kind === "rect" ? 8 : 6.283,
                collapse_mm: R3(Math.min(cw, ch) / 2 + 0.026),
              };
            }),
          }
        : {}),
      winding_ccw: true,
    },
  } as PlanInputLayer;
}
const est = (l: PlanInputLayer, al = 0, oc = 0) =>
  estPocket(l, tool, st, null, al, oc);
// Flown band: the control offset is +0.20..0.27 on these
// forms; 1% / 0.35 s absorbs it without hiding the flip
// (base misses by 1.0..6.3 s on the flipped forms).
const band = (got: number, flown: number) =>
  expect(Math.abs(got - flown)).toBeLessThanOrEqual(
    Math.max(0.35, 0.01 * flown),
  );

describe("child tangent island wall: nesting flip contour form", () => {
  const d = 5 / Math.SQRT2;
  const flipped: [string, PlanInputLayer, number, number?, number?][] = [
    ["rect east tangent", layer("rect", [C(15, 40, 40)], [C(10, 45, 40, 0)]), 98.264],
    ["rect north tangent", layer("rect", [C(15, 40, 40)], [C(10, 40, 45, 90)]), 102.2],
    ["rect south tangent", layer("rect", [C(15, 40, 40)], [C(10, 40, 35, 270)]), 102.2],
    ["rect diag tangent", layer("rect", [C(15, 40, 40)], [C(10, 40 + d, 40 + d, 45)]), 101.964],
    ["rect rectIsl east tangent", layer("rect", [Rc(36, 28, 40, 40)], [C(8, 50, 40, 0)]), 91.643],
    ["rect rectIsl north tangent", layer("rect", [Rc(36, 28, 40, 40)], [C(8, 40, 46, 90)]), 91.505],
    ["circ east tangent", layer("circ", [C(15, 40, 40)], [C(10, 45, 40, 0)]), 66.823],
    ["circ north tangent", layer("circ", [C(15, 40, 40)], [C(10, 40, 45, 90)]), 70.758],
    ["east tangent depth8", layer("rect", [C(15, 40, 40)], [C(10, 45, 40, 0)], 8), 284.853],
    ["east tangent allowance0.5", layer("rect", [C(15, 40, 40)], [C(10, 45, 40, 0)]), 103.33, 0.5],
    ["east tangent overcut0.5", layer("rect", [C(15, 40, 40)], [C(10, 45, 40, 0)]), 102.178, 0, 0.5],
    ["east tangent childC3", layer("rect", [C(15, 40, 40)], [C(3, 52, 40, 0)]), 96.798],
    ["east tangent childC14", layer("rect", [C(15, 40, 40)], [C(14, 41, 40, 0)]), 99.102],
    ["east tangent islC25", layer("rect", [C(25, 40, 40)], [C(10, 55, 40, 0)]), 96.419],
    ["east tangent isl offset", layer("rect", [C(15, 30, 35)], [C(10, 35, 35, 0)]), 120.912],
  ];
  for (const [name, l, flown, al, oc] of flipped) {
    test(name, () => band(est(l, al ?? 0, oc ?? 0), flown));
  }

  // No-flip forms stay byte-identical to base.
  const exact: [string, PlanInputLayer, number][] = [
    ["ctrl no child", layer("rect", [C(15, 40, 40)], []), 95.7050982544],
    ["west tangent pointInLoop inside", layer("rect", [C(15, 40, 40)], [C(10, 35, 40, 180)]), 101.329979999],
    ["tangent start90 elsewhere", layer("rect", [C(15, 40, 40)], [C(10, 45, 40, 90)]), 101.026736634],
    ["gap0.5 near wall", layer("rect", [C(15, 40, 40)], [C(10, 44.5, 40, 0)]), 100.866979999],
    ["rectIsl west tangent inside", layer("rect", [Rc(36, 28, 40, 40)], [C(8, 30, 40, 180)]), 90.412497828],
    ["rectIsl south tangent inside", layer("rect", [Rc(36, 28, 40, 40)], [C(8, 40, 34, 270)]), 90.168128462],
    // Hostile: straddle / outside / two-child (flip
    // interaction across children unmodelled) unchanged.
    ["straddle gap-0.5", layer("rect", [C(15, 40, 40)], [C(10, 45.5, 40, 0)]), 95.7050982544],
    ["child outside island", layer("rect", [C(15, 40, 40)], [C(5, 68, 40, 0)]), 97.3754606016],
    ["two children one tangent", layer("rect", [C(20, 40, 40)], [C(5, 35, 40), C(10, 50, 40, 0)]), 105.257458466],
  ];
  for (const [name, l, want] of exact) {
    test(name, () => expect(est(l)).toBeCloseTo(want, 6));
  }

  // Exact post-fix pins (M2): flipped contour form.
  const flippedExact: [string, PlanInputLayer, number][] = [
    ["east exact", layer("rect", [C(15, 40, 40)], [C(10, 45, 40, 0)]), 98.4644686994],
    ["north exact", layer("rect", [C(15, 40, 40)], [C(10, 40, 45, 90)]), 102.399717187],
    ["diag exact", layer("rect", [C(15, 40, 40)], [C(10, 40 + d, 40 + d, 45)]), 102.163865491],
    ["rectIsl east exact", layer("rect", [Rc(36, 28, 40, 40)], [C(8, 50, 40, 0)]), 91.7512147338],
    ["circ east exact", layer("circ", [C(15, 40, 40)], [C(10, 45, 40, 0)]), 67.023183388],
    ["depth8 exact", layer("rect", [C(15, 40, 40)], [C(10, 45, 40, 0)], 8), 287.70071252],
  ];
  for (const [name, l, want] of flippedExact) {
    test(name, () => expect(est(l)).toBeCloseTo(want, 6));
  }

  test("NaN child start refuses in kind", () => {
    const l = layer("rect", [C(15, 40, 40)], [C(10, 45, 40, 0)]);
    (l.est.child_outers![0] as { start_mm: [number, number] }).start_mm = [NaN, 40];
    expect(Number.isFinite(est(l))).toBe(true);
    expect(est(l)).not.toBeCloseTo(98.264, 0);
  });

  test("cross-shift: repeat deterministic, record unmutated", () => {
    const l = layer("rect", [C(15, 40, 40)], [C(10, 45, 40, 0)]);
    const snap = JSON.stringify(l);
    const a = est(l);
    const b = est(l);
    expect(b).toBe(a);
    expect(JSON.stringify(l)).toBe(snap);
  });
});
