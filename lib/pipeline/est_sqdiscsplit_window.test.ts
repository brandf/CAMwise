// Collinear-split square (5 pts) degenerate window
// (v426sqdiscsplit, sqdiscwindow §4.3): the 4-vertex square
// record excludes the split-edge form (STEP boolean/seam
// vertex on one edge), which flies nothing in the same
// window (side excess <= 0.00099 cap under the 0.001
// inset-area threshold; census split t=0.25/0.5/0.9, rot
// 0/0.3/1.0, cap edge flies 0) while producer collapse
// wallOff+0.026 / hand ~= apothem phantom-price. Non-square
// rectangle is rectexactwindow's class; width > 25.4 needs
// EM > 25.399 past the standard catalogue (residual).
// Census base ee78b4c0 EM6.35: finish multi gap 1.227,
// single 1.227 vs 0, child 1.227, pocket multi 3.640,
// pocket single 5.228 vs 0, cross-shift 3.333 vs 0.
// Keep-both/unify at stack with sqdiscwindow (4-pt),
// rectexactwindow, disc family; shared vanishing sites.
//
// Run: bun test lib/pipeline/est_sqdiscsplit_window.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFinish,
  estPocket,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { offsetLoopAll } from "../geometry/offset.ts";
import { sqdiscsplitWidthMm } from "./classify.ts";
import type { ClassSeg } from "../geometry/segments.ts";
import type { Loop, Seg } from "../geometry/loops.ts";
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
  tabs: { count: 4, enabled: false, length_mm: 5, thickness_mm: 1 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);
st._part_z_top = {};
const tool = makeEndmill(6.35, st);
const tool159 = makeEndmill(1.5875, st);

// Regular n-gon by flat-equivalent width F = 2*apothem.
function gon(n: number, F: number, rot = 0): Loop {
  const r = F / (2 * Math.cos(Math.PI / n));
  const segs: Seg[] = [];
  for (let i = 0; i < n; i++) {
    const a0 = rot + (i * 2 * Math.PI) / n;
    const a1 = rot + ((i + 1) * 2 * Math.PI) / n;
    segs.push({
      kind: "line",
      p1: { x: r * Math.cos(a0), y: r * Math.sin(a0) },
      p2: { x: r * Math.cos(a1), y: r * Math.sin(a1) },
    });
  }
  return { layer: "", segs, closed: true };
}

// Square, F = 6.3505 (in window), producer collapse 3.201.
const F = 6.3505;
const R = F / (2 * Math.cos(Math.PI / 4));
const PERIM = 4 * 2 * R * Math.sin(Math.PI / 4);
const SHRINK = 8 * Math.tan(Math.PI / 4);

const ring = (extra: Record<string, unknown> = {}) => ({
  perim_mm: PERIM,
  shrink: SHRINK,
  notches: [],
  collapse_mm: 3.201,
  sqdiscsplit_width_mm: F,
  ...extra,
});
const survivor = { perim_mm: 230.4, shrink: 8, notches: [], collapse_mm: 9999 };

function layer(
  operation: PlanInputLayer["operation"],
  est: PlanInputLayer["est"],
  depth = 8,
): PlanInputLayer {
  return {
    layer: operation.toUpperCase(),
    operation,
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: { depth_mm: depth, ...est },
  };
}
const multiEst = {
  perimeter_mm: PERIM + 230.4,
  loop_count: 2,
  shrink: SHRINK + 8,
};
const oracleRing = { ...ring(), collapse_mm: 3.175, sqdiscsplit_width_mm: undefined };

describe("sqdiscsplit degenerate window", () => {
  test("generator: in-window split square flies nothing", () => {
    const splitSq = (F: number, t = 0.5, rot = 0): Loop => {
      const c = [[-F/2,-F/2],[F/2,-F/2],[F/2,F/2],[-F/2,F/2]];
      const raw = [c[0]!, [c[0]![0]! + t * F, c[0]![1]!], c[1]!, c[2]!, c[3]!];
      const pts = raw.map(([x, y]) => ({
        x: x! * Math.cos(rot) - y! * Math.sin(rot),
        y: x! * Math.sin(rot) + y! * Math.cos(rot),
      }));
      return { layer: "", closed: true, segs: pts.map((p, i) => ({
        kind: "line" as const, p1: p, p2: pts[(i + 1) % 5]!,
      })) };
    };
    for (const rot of [0, 0.3, 1.0]) for (const t of [0.25, 0.5, 0.9]) {
      expect(offsetLoopAll(splitSq(6.3505, t, rot), -3.175).length).toBe(0);
      expect(offsetLoopAll(splitSq(6.35099, t, rot), -3.175).length).toBe(0);
    }
    expect(offsetLoopAll(splitSq(6.35104), -3.175).length).toBe(1);
    expect(offsetLoopAll(splitSq(1.588), -0.79375).length).toBe(0);
    expect(offsetLoopAll(splitSq(1.58849), -0.79375).length).toBe(0);
    expect(offsetLoopAll(splitSq(1.5885), -0.79375).length).toBe(1);
  });

  test("estFinish multi: split square loop drops flat+entry", () => {
    const got = estFinish(
      layer("pocket", { ...multiEst, loop_rings: [ring(), survivor] }),
      tool, st, [],
    );
    const oracle = estFinish(
      layer("pocket", { ...multiEst, loop_rings: [oracleRing, survivor] }),
      tool, st, [],
    );
    expect(got).toBeCloseTo(oracle, 9);
    expect(got).toBeCloseTo(14.631868, 6);
  });

  test("estFinish hand/band-edge collapse forms drop", () => {
    const oracle = estFinish(
      layer("pocket", { ...multiEst, loop_rings: [oracleRing, survivor] }),
      tool, st, [],
    );
    // Hand collapse~=apothem and band edge wallOff+0.036:
    // both stand under rectexactwindow's producer band.
    for (const collapse_mm of [3.176, 3.211]) {
      const got = estFinish(
        layer("pocket", {
          ...multiEst,
          loop_rings: [ring({ collapse_mm }), survivor],
        }),
        tool, st, [],
      );
      expect(got).toBeCloseTo(oracle, 9);
    }
  });

  test("estFinish single split square: zero", () => {
    const got = estFinish(
      layer("pocket", {
        perimeter_mm: PERIM, loop_count: 1, shrink: SHRINK,
        loop_rings: [ring()],
      }),
      tool, st, [],
    );
    expect(got).toBe(0);
  });

  test("estFinish split square child drops", () => {
    const childEst = {
      perimeter_mm: 230.4, loop_count: 1, shrink: 8,
      loop_rings: [survivor],
    };
    const child = (extra: Record<string, unknown> = {}) => ({
      bbox_mm: [0, 0, F, F] as [number, number, number, number],
      perimeter_mm: PERIM,
      shrink: SHRINK,
      start_mm: [0, 0] as [number, number],
      collapse_mm: 3.201,
      sqdiscsplit_width_mm: F,
      ...extra,
    });
    const got = estFinish(
      layer("pocket", { ...childEst, child_outers: [child()] }),
      tool, st, [],
    );
    const oracle = estFinish(
      layer("pocket", {
        ...childEst,
        child_outers: [child({ collapse_mm: 3.175, sqdiscsplit_width_mm: undefined })],
      }),
      tool, st, [],
    );
    expect(got).toBeCloseTo(oracle, 9);
  });

  test("estPocket multi: split square entry+tail drop", () => {
    const est = { ...multiEst, area_mm2: 500, min_width_mm: F };
    const got = estPocket(
      layer("pocket", { ...est, loop_rings: [ring(), survivor] }), tool, st,
    );
    const oracle = estPocket(
      layer("pocket", { ...est, loop_rings: [oracleRing, survivor] }),
      tool, st,
    );
    expect(got).toBeCloseTo(oracle, 9);
  });

  test("estPocket single split square: zero", () => {
    const got = estPocket(
      layer("pocket", {
        perimeter_mm: PERIM, loop_count: 1, shrink: SHRINK,
        area_mm2: 40.329, min_width_mm: F, loop_rings: [ring()],
      }),
      tool, st,
    );
    expect(got).toBe(0);
  });

  test("cross-shift EM1.5875 finish single drops", () => {
    const f2 = 1.588;
    const r2 = f2 / (2 * Math.cos(Math.PI / 4));
    const p2 = 4 * 2 * r2 * Math.sin(Math.PI / 4);
    const got = estFinish(
      layer("pocket", {
        perimeter_mm: p2, loop_count: 1, shrink: SHRINK,
        loop_rings: [{
          perim_mm: p2, shrink: SHRINK, notches: [],
          collapse_mm: 0.82, sqdiscsplit_width_mm: f2,
        }],
      }),
      tool159, st, [],
    );
    expect(got).toBe(0);
  });

  test("classifier: split square emits width, others null", () => {
    const pts = gon(4, 6.3505).segs.map((s) => (s as { p1: { x: number; y: number } }).p1);
    const mid = { x: (pts[0]!.x + pts[1]!.x) / 2, y: (pts[0]!.y + pts[1]!.y) / 2 };
    const split = [pts[0]!, mid, pts[1]!, pts[2]!, pts[3]!];
    expect(sqdiscsplitWidthMm([{ kind: "poly", pts: split }])).toBeCloseTo(6.3505, 6);
    expect(sqdiscsplitWidthMm([{ kind: "poly", pts: [...split, split[0]!] }])).toBeCloseTo(6.3505, 6);
    expect(sqdiscsplitWidthMm([{ kind: "poly", pts: [...split].reverse() }])).toBeCloseTo(6.3505, 6);
    // Off-centre split and line-seg form emit too.
    const q = { x: pts[0]!.x + 0.25 * (pts[1]!.x - pts[0]!.x), y: pts[0]!.y + 0.25 * (pts[1]!.y - pts[0]!.y) };
    expect(sqdiscsplitWidthMm([{ kind: "poly", pts: [pts[0]!, q, pts[1]!, pts[2]!, pts[3]!] }])).toBeCloseTo(6.3505, 6);
    const lineSegs: ClassSeg[] = split.map((p, i) => ({ kind: "line", p1: p, p2: split[(i + 1) % 5]! }));
    expect(sqdiscsplitWidthMm(lineSegs)).toBeCloseTo(6.3505, 6);
    const big = gon(4, 20).segs.map((s) => (s as { p1: { x: number; y: number } }).p1);
    const bigSplit = [big[0]!, { x: (big[0]!.x + big[1]!.x) / 2, y: (big[0]!.y + big[1]!.y) / 2 }, big[1]!, big[2]!, big[3]!];
    expect(sqdiscsplitWidthMm([{ kind: "poly", pts: bigSplit }])).toBeCloseTo(20, 6);
    // 4-pt square (sqdisc class), pentagon, wide, split
    // rectangle/rhombus, off-edge split, two splits (6 pts),
    // bowtie, arc/circle, hostile: null.
    expect(sqdiscsplitWidthMm([{ kind: "poly", pts }])).toBeNull();
    const gonSegs = (n: number, F: number): ClassSeg[] =>
      gon(n, F).segs.map((s) => s.kind === "line" ? { kind: "line" as const, p1: s.p1, p2: s.p2 } : s as never);
    expect(sqdiscsplitWidthMm(gonSegs(5, 6.3505))).toBeNull();
    expect(sqdiscsplitWidthMm(gonSegs(3, 6.3505))).toBeNull();
    const wide = gon(4, 30).segs.map((s) => (s as { p1: { x: number; y: number } }).p1);
    expect(sqdiscsplitWidthMm([{ kind: "poly", pts: [wide[0]!, { x: (wide[0]!.x + wide[1]!.x) / 2, y: (wide[0]!.y + wide[1]!.y) / 2 }, wide[1]!, wide[2]!, wide[3]!] }])).toBeNull();
    const rect = [{x:0,y:0},{x:10,y:0},{x:20,y:0},{x:20,y:6.3505},{x:0,y:6.3505}];
    expect(sqdiscsplitWidthMm([{ kind: "poly", pts: rect }])).toBeNull();
    const off = [pts[0]!, { x: mid.x, y: mid.y + 0.1 }, pts[1]!, pts[2]!, pts[3]!];
    expect(sqdiscsplitWidthMm([{ kind: "poly", pts: off }])).toBeNull();
    const two = [pts[0]!, mid, pts[1]!, { x: (pts[1]!.x + pts[2]!.x) / 2, y: (pts[1]!.y + pts[2]!.y) / 2 }, pts[2]!, pts[3]!];
    expect(sqdiscsplitWidthMm([{ kind: "poly", pts: two }])).toBeNull();
    const bowtie = [pts[0]!, mid, pts[2]!, pts[1]!, pts[3]!];
    expect(sqdiscsplitWidthMm([{ kind: "poly", pts: bowtie }])).toBeNull();
    expect(sqdiscsplitWidthMm([{ kind: "circle", c: { x: 0, y: 0 }, r: 3.17525 }])).toBeNull();
    expect(sqdiscsplitWidthMm([{ kind: "line", p1: { x: NaN, y: 0 }, p2: { x: 1, y: 0 } }])).toBeNull();
  });

  test("controls stand byte-identical: absent/above/below/hostile/inconsistent", () => {
    const base = estFinish(
      layer("pocket", {
        ...multiEst,
        loop_rings: [{ ...ring(), sqdiscsplit_width_mm: undefined }, survivor],
      }),
      tool, st, [],
    );
    const cases = [
      { sqdiscsplit_width_mm: 6.351 }, // above cap: axis bracket flies
      { sqdiscsplit_width_mm: 6.35104 }, // pentagon-cap form flies for square
      { sqdiscsplit_width_mm: 6.35 }, // at/below diameter: slit class stands
      { sqdiscsplit_width_mm: 6.3 },
      { sqdiscsplit_width_mm: NaN },
      { sqdiscsplit_width_mm: -6.3505 },
      { sqdiscsplit_width_mm: 0 },
      { sqdiscsplit_width_mm: Infinity },
      { sqdiscsplit_width_mm: 1e9 },
      { collapse_mm: 3.3 }, // inconsistent with producer/hand form
      { collapse_mm: NaN },
    ];
    for (const extra of cases) {
      const got = estFinish(
        layer("pocket", { ...multiEst, loop_rings: [ring(extra), survivor] }),
        tool, st, [],
      );
      expect(got).toBe(base);
    }
  });
});
