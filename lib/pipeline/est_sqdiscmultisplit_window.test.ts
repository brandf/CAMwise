// Multi-split square (6+ pts) degenerate window
// (v426sqdiscmultisplit, sqdiscsplit §4.3): the 4-vertex
// square record and the 5-vertex exactly-one-split record
// exclude the multi-split-edge form (STEP boolean/seam
// vertices on edges), which flies nothing in the same
// window (side excess <= 0.00099 cap under the 0.001
// inset-area threshold; census 6-20 pts same/adjacent/
// opposite edges, rot 0/0.3/1.0, cap edge flies 0) while
// midpoint-split / poly-merged producer collapse
// wallOff+0.026 / hand ~= apothem phantom-price
// (off-midpoint geom producer collapse reads the min
// segment <= wallOff, already vanishing). Non-square
// rectangle is rectexactwindow's class; width > 25.4
// needs EM > 25.399 past the standard catalogue
// (residual). Census base ee78b4c0 EM6.35: finish multi
// gap 1.227, single 1.227 vs 0, child 1.227, pocket
// multi 3.640, pocket single 5.228 vs 0, cross-shift
// 3.333 vs 0. Keep-both/unify at stack with sqdiscwindow
// (4-pt), sqdiscsplit (5-pt), rectexactwindow, disc
// family; shared vanishing sites.
//
// Run: bun test lib/pipeline/est_sqdiscmultisplit_window.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFinish,
  estPocket,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { offsetLoopAll } from "../geometry/offset.ts";
import { sqdiscmultisplitWidthMm } from "./classify.ts";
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

// Square side F centred, splits[e] = t positions on edge e.
function multiSqPts(F: number, splits: number[][], rot = 0) {
  const c = [[-F / 2, -F / 2], [F / 2, -F / 2], [F / 2, F / 2], [-F / 2, F / 2]];
  const raw: number[][] = [];
  for (let e = 0; e < 4; e++) {
    raw.push(c[e]!);
    const a = c[e]!, b = c[(e + 1) % 4]!;
    for (const t of [...(splits[e] ?? [])].sort((x, y) => x - y)) {
      raw.push([a[0]! + t * (b[0]! - a[0]!), a[1]! + t * (b[1]! - a[1]!)]);
    }
  }
  return raw.map(([x, y]) => ({
    x: x! * Math.cos(rot) - y! * Math.sin(rot),
    y: x! * Math.sin(rot) + y! * Math.cos(rot),
  }));
}
function multiSq(F: number, splits: number[][], rot = 0): Loop {
  const pts = multiSqPts(F, splits, rot);
  return {
    layer: "", closed: true,
    segs: pts.map((p, i) => ({
      kind: "line" as const, p1: p, p2: pts[(i + 1) % pts.length]!,
    })),
  };
}
const FORMS: number[][][] = [
  [[0.25, 0.75], [], [], []], // 6 same edge
  [[0.5], [0.5], [], []], // 6 adjacent midpoints
  [[0.5], [], [0.5], []], // 6 opposite midpoints
  [[0.1], [0.9], [], []], // 6 off-centre
  [[0.5], [0.5], [0.5], []], // 7
  [[0.5], [0.5], [0.5], [0.5]], // 8 each edge
  [[0.25, 0.5, 0.75], [0.25, 0.5, 0.75], [0.25, 0.5, 0.75], [0.25, 0.5, 0.75]], // 16
];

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
  sqdiscmultisplit_width_mm: F,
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
const oracleRing = { ...ring(), collapse_mm: 3.175, sqdiscmultisplit_width_mm: undefined };

describe("sqdiscmultisplit degenerate window", () => {
  test("generator: in-window multi-split square flies nothing", () => {
    for (const splits of FORMS) {
      for (const rot of [0, 0.3, 1.0]) {
        expect(offsetLoopAll(multiSq(6.3505, splits, rot), -3.175).length).toBe(0);
        expect(offsetLoopAll(multiSq(6.35099, splits, rot), -3.175).length).toBe(0);
      }
    }
    // Midpoint forms fly above the cap; off-midpoint forms
    // still fly 0 there (safe-direction over-price stands).
    expect(offsetLoopAll(multiSq(6.35104, [[0.5], [0.5], [], []]), -3.175).length).toBe(1);
    expect(offsetLoopAll(multiSq(6.35104, [[0.5], [0.5], [0.5], [0.5]]), -3.175).length).toBe(1);
    expect(offsetLoopAll(multiSq(1.588, [[0.5], [0.5], [], []]), -0.79375).length).toBe(0);
    expect(offsetLoopAll(multiSq(1.58849, [[0.5], [0.5], [], []]), -0.79375).length).toBe(0);
    expect(offsetLoopAll(multiSq(1.5885, [[0.5], [0.5], [], []]), -0.79375).length).toBe(1);
  });

  test("estFinish multi: multi-split square loop drops flat+entry", () => {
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

  test("estFinish single multi-split square: zero", () => {
    const got = estFinish(
      layer("pocket", {
        perimeter_mm: PERIM, loop_count: 1, shrink: SHRINK,
        loop_rings: [ring()],
      }),
      tool, st, [],
    );
    expect(got).toBe(0);
  });

  test("estFinish multi-split square child drops", () => {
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
      sqdiscmultisplit_width_mm: F,
      ...extra,
    });
    const got = estFinish(
      layer("pocket", { ...childEst, child_outers: [child()] }),
      tool, st, [],
    );
    const oracle = estFinish(
      layer("pocket", {
        ...childEst,
        child_outers: [child({ collapse_mm: 3.175, sqdiscmultisplit_width_mm: undefined })],
      }),
      tool, st, [],
    );
    expect(got).toBeCloseTo(oracle, 9);
  });

  test("estPocket multi: multi-split square entry+tail drop", () => {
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

  test("estPocket single multi-split square: zero", () => {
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
          collapse_mm: 0.82, sqdiscmultisplit_width_mm: f2,
        }],
      }),
      tool159, st, [],
    );
    expect(got).toBe(0);
  });

  test("classifier: multi-split square emits width, others null", () => {
    for (const splits of FORMS) {
      const pts = multiSqPts(6.3505, splits);
      expect(sqdiscmultisplitWidthMm([{ kind: "poly", pts }])).toBeCloseTo(6.3505, 6);
    }
    const adj = multiSqPts(6.3505, [[0.5], [0.5], [], []]);
    expect(sqdiscmultisplitWidthMm([{ kind: "poly", pts: [...adj, adj[0]!] }])).toBeCloseTo(6.3505, 6);
    expect(sqdiscmultisplitWidthMm([{ kind: "poly", pts: [...adj].reverse() }])).toBeCloseTo(6.3505, 6);
    expect(sqdiscmultisplitWidthMm([{ kind: "poly", pts: multiSqPts(6.3505, [[0.5], [0.5], [], []], 0.3) }])).toBeCloseTo(6.3505, 6);
    const lineSegs: ClassSeg[] = adj.map((p, i) => ({ kind: "line", p1: p, p2: adj[(i + 1) % adj.length]! }));
    expect(sqdiscmultisplitWidthMm(lineSegs)).toBeCloseTo(6.3505, 6);
    expect(sqdiscmultisplitWidthMm([{ kind: "poly", pts: multiSqPts(20, [[0.5], [0.5], [0.5], [0.5]]) }])).toBeCloseTo(20, 6);
    // 4-pt square (sqdisc class), 5-pt one split
    // (sqdiscsplit class), pentagon/hexagon/triangle, wide,
    // multi-split rectangle, off-edge split, duplicate
    // split/corner, bowtie, arc/circle, hostile: null.
    expect(sqdiscmultisplitWidthMm([{ kind: "poly", pts: multiSqPts(6.3505, [[], [], [], []]) }])).toBeNull();
    expect(sqdiscmultisplitWidthMm([{ kind: "poly", pts: multiSqPts(6.3505, [[0.5], [], [], []]) }])).toBeNull();
    const gonSegs = (n: number, F: number): ClassSeg[] =>
      gon(n, F).segs.map((s) => s.kind === "line" ? { kind: "line" as const, p1: s.p1, p2: s.p2 } : s as never);
    expect(sqdiscmultisplitWidthMm(gonSegs(5, 6.3505))).toBeNull();
    expect(sqdiscmultisplitWidthMm(gonSegs(6, 6.3505))).toBeNull();
    expect(sqdiscmultisplitWidthMm(gonSegs(3, 6.3505))).toBeNull();
    expect(sqdiscmultisplitWidthMm([{ kind: "poly", pts: multiSqPts(30, [[0.5], [0.5], [], []]) }])).toBeNull();
    const rect = [
      { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 },
      { x: 20, y: 3.17525 }, { x: 20, y: 6.3505 }, { x: 0, y: 6.3505 },
    ];
    expect(sqdiscmultisplitWidthMm([{ kind: "poly", pts: rect }])).toBeNull();
    const off = adj.map((p, i) => i === 1 ? { x: p.x, y: p.y + 0.1 } : p);
    expect(sqdiscmultisplitWidthMm([{ kind: "poly", pts: off }])).toBeNull();
    const dupSplit = [adj[0]!, adj[1]!, adj[1]!, ...adj.slice(2)];
    expect(sqdiscmultisplitWidthMm([{ kind: "poly", pts: dupSplit }])).toBeNull();
    const dupCorner = [adj[0]!, adj[0]!, ...adj.slice(1)];
    expect(sqdiscmultisplitWidthMm([{ kind: "poly", pts: dupCorner }])).toBeNull();
    const bowtie = [adj[0]!, adj[1]!, adj[3]!, adj[2]!, adj[4]!, adj[5]!];
    expect(sqdiscmultisplitWidthMm([{ kind: "poly", pts: bowtie }])).toBeNull();
    expect(sqdiscmultisplitWidthMm([{ kind: "circle", c: { x: 0, y: 0 }, r: 3.17525 }])).toBeNull();
    expect(sqdiscmultisplitWidthMm([{ kind: "line", p1: { x: NaN, y: 0 }, p2: { x: 1, y: 0 } }])).toBeNull();
  });

  test("controls stand byte-identical: absent/above/below/hostile/inconsistent", () => {
    const base = estFinish(
      layer("pocket", {
        ...multiEst,
        loop_rings: [{ ...ring(), sqdiscmultisplit_width_mm: undefined }, survivor],
      }),
      tool, st, [],
    );
    const cases = [
      { sqdiscmultisplit_width_mm: 6.351 }, // above cap: midpoint bracket flies
      { sqdiscmultisplit_width_mm: 6.35104 },
      { sqdiscmultisplit_width_mm: 6.35 }, // at/below diameter: slit class stands
      { sqdiscmultisplit_width_mm: 6.3 },
      { sqdiscmultisplit_width_mm: NaN },
      { sqdiscmultisplit_width_mm: -6.3505 },
      { sqdiscmultisplit_width_mm: 0 },
      { sqdiscmultisplit_width_mm: Infinity },
      { sqdiscmultisplit_width_mm: 1e9 },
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
