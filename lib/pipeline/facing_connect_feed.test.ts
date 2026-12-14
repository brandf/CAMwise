// V4.26 facingconnectfeed (facingcutlen §4 residual):
// estFacing prices every raster line as a clearance re-entry
// (plunge + retract + horizontal rapid per line), never the
// generator's connectSafe feed between runs. Census Dec 10,
// 2026 (base 19d97c2; battery log §0): connectSafe passes are
// near-impossible by construction — run endpoints snap to the
// keep() boundary, clearance in [toolR-0.01, toolR-0.0095]
// (0.5 mm snap bisection, 10 iterations), and connectSafe
// samples both endpoints and rejects clearance < toolR-0.005.
// Measured: 0 passes / 15,479 attempts (18 synthetic shapes x
// 9 dias, island/multi-run/multi-outer included), 0 / 38,519
// fuzz star/island polygons, 0 / 31,435 corpus DXF facing
// layers x 9 dias; max endpoint clearance toolR-0.009512.
// The one pass form: a huge-radius arc outline whose
// loopPoints sampling (5° steps) insets the raster bbox from
// the true arc by r(1-cos2.5°) ~ 0.000952r; when that inset
// exceeds toolR-0.005 (r >~ 1000*toolR: EM0.5 at r=300,
// EM6.35 would need r >~ 3.3 m) bbox-edge run endpoints clear
// the connect test and zigzag connects feed at depth
// (r=300/EM0.5/stepover5: 19 passes, 143.220 mm/level;
// stepover2: 81 passes, 211.177 mm). Five-job/corpus facings
// (bbox <= 139 mm, dia >= 6.35) can never reach it.
//
// M2 contract (RED on base): the facingRasterReplication
// carries the flown connect term — facingConnectFeed(est,
// toolR, stepover) -> { passes, connectLen } | null (null =
// no outlines, freeform candidate model stands) — replicating
// buildFacing's traversal (contour end, then zigzag runs,
// connectSafe verbatim, outer-only: island-clipped raster
// stays the facingisland decision). estFacing subtracts each
// pass from the entry count (plunge/vertical/horizontal rapid
// saved) and adds connectLen at feed, per level. Scoped to
// the exact form: single outline, single-run lines
// (runs == lines) — multi-outer contour entries and
// multi-run re-entries are the facingperouterentry residual,
// byte-identical here. No-pass forms byte-identical.
//
// Run: bun test lib/pipeline/facing_connect_feed.test.ts
import { describe, test, expect } from "bun:test";
import * as tp from "./toolplan.ts";
import {
  estFacing,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { pocketGeometry, facingRaster } from "../execution/toolpaths.ts";
import {
  offsetLoop,
  pointInLoop,
  distToLoopExact,
  segStart,
  type Loop,
  type Seg,
} from "../geometry/index.ts";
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
const SETTINGS = toolplanSettings(CFG);

type Pt = [number, number];
const tuples = (pts: Pt[]): number[][] =>
  pts.map((p, i) => {
    const q = pts[(i + 1) % pts.length]!;
    return [0, p[0], p[1], q[0], q[1]];
  });
const rectPts = (x0: number, y0: number, x1: number, y1: number): Pt[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];
function layer(est: PlanInputLayer["est"]): PlanInputLayer {
  return {
    layer: "L",
    operation: "facing",
    start_depth: 0,
    cut_depth: est.depth_mm ?? 0,
    est,
  };
}
const connectFeed = (tp as Record<string, unknown>).facingConnectFeed as
  | ((
      est: PlanInputLayer["est"],
      toolR: number,
      stepover: number,
    ) => { passes: number; connectLen: number } | null)
  | undefined;

/** Generator truth: buildFacing traversal over one outer,
 * connectSafe verbatim — passes + connect-feed length. */
function flownConnects(
  loop: Loop,
  toolR: number,
  stepover: number,
): { lines: number; passes: number; connectLen: number } {
  const outer = pocketGeometry([loop]).outers[0]!;
  const lines = facingRaster(outer, toolR, stepover);
  const connectSafe = (
    from: { x: number; y: number },
    to: { x: number; y: number },
  ): boolean => {
    const d = Math.hypot(to.x - from.x, to.y - from.y);
    const n = Math.max(1, Math.ceil(d / 0.5));
    for (let i = 0; i <= n; i++) {
      const p = {
        x: from.x + ((to.x - from.x) * i) / n,
        y: from.y + ((to.y - from.y) * i) / n,
      };
      if (!pointInLoop(p, outer.pts)) return false;
      if (distToLoopExact(p, outer.loop) < toolR - 0.005) return false;
      for (const isl of outer.islands) {
        if (pointInLoop(p, isl.pts)) return false;
        if (distToLoopExact(p, isl.loop) < toolR - 0.005) return false;
      }
    }
    return true;
  };
  let cur: { x: number; y: number } | null = null;
  const off = offsetLoop(outer.loop, -toolR, { join: "round" });
  if (off && off.length) cur = segStart(off[0]!); // closed: end == start
  let passes = 0;
  let connectLen = 0;
  let dir = 1;
  for (const line of lines) {
    const runs =
      dir === 1
        ? line.runs
        : [...line.runs].reverse().map(([a, b]) => [b, a] as [number, number]);
    for (const [rx0, rx1] of runs) {
      const start = { x: rx0, y: line.y };
      const end = { x: rx1, y: line.y };
      if (cur && !(cur.x === start.x && cur.y === start.y)) {
        if (connectSafe(cur, start)) {
          passes++;
          connectLen += Math.hypot(start.x - cur.x, start.y - cur.y);
        }
      } else if (cur) {
        passes++; // coincident: no entry, no feed
      }
      cur = end;
    }
    dir = -dir;
  }
  return { lines: lines.length, passes, connectLen };
}

const loopOf = (pts: Pt[]): Loop => ({
  layer: "FACING",
  closed: true,
  segs: pts.map((p, i): Seg => {
    const q = pts[(i + 1) % pts.length]!;
    return { kind: "line", p1: { x: p[0], y: p[1] }, p2: { x: q[0], y: q[1] } };
  }),
});

// Huge-arc pass form: r=300 circle, arc seam rotated 2.5° so
// loopPoints insets the bbox by ~0.286 mm; EM0.5 (toolR 0.25)
// hand tool, stepover 5, depth 3 (one level).
const R = 300;
const A0 = (2.5 * Math.PI) / 180;
const hugeLoop: Loop = {
  layer: "FACING",
  closed: true,
  segs: [{ kind: "arc", c: { x: R, y: R }, r: R, a0: A0, a1: A0 + 2 * Math.PI, ccw: true }],
};
const hugeEst = {
  area_mm2: Math.PI * R * R,
  perimeter_mm: 2 * Math.PI * R,
  min_width_mm: 2 * R,
  depth_mm: 3,
  bbox_mm: [0, 0, 2 * R, 2 * R],
  loop_count: 1,
  edge_ys_mm: [],
  facing_outlines_mm: [[[1, R, R, R, A0, A0 + 2 * Math.PI, 1]]],
} as unknown as PlanInputLayer["est"];
const hugeTool = { ...makeEndmill(0.5, SETTINGS), stepover_mm: 5, stepdown_mm: 3 };

describe("facingconnectfeed", () => {
  test("generator truth: huge arc passes, legit forms never", () => {
    const huge = flownConnects(hugeLoop, 0.25, 5);
    expect(huge.lines).toBe(121);
    expect(huge.passes).toBe(19);
    expect(huge.connectLen).toBeCloseTo(143.22, 2);
    // No-pass forms: rect, island-clipped (multi-run), U multi-run.
    const tool635 = makeEndmill(6.35, SETTINGS);
    const so = Math.max(tool635.stepover_mm, 0.1);
    expect(flownConnects(loopOf(rectPts(0, 0, 40, 30)), 3.175, so).passes).toBe(0);
    expect(
      flownConnects(
        loopOf([[0, 0], [60, 0], [60, 45], [42, 45], [42, 18], [18, 18], [18, 45], [0, 45]]),
        3.175,
        so,
      ).passes,
    ).toBe(0);
  });

  test("facingConnectFeed carries the flown connect term", () => {
    expect(connectFeed).toBeDefined();
    const term = connectFeed!(hugeEst, 0.25, 5);
    expect(term).not.toBeNull();
    expect(term!.passes).toBe(19);
    expect(term!.connectLen).toBeCloseTo(143.22, 2);
  });

  test("estFacing prices connects instead of re-entries (huge arc)", () => {
    // Base price 7701.303676670967 (measured base 19d97c2);
    // each pass saves one plunge (5+3)/plunge + one vertical
    // rapid (5+3)/50 + one horizontal rapid stepover/50 and
    // adds connectLen/feed. One level (depth = stepdown = 3).
    const flown = flownConnects(hugeLoop, 0.25, 5);
    const expected =
      7701.303676670967 -
      flown.passes *
        (8 / hugeTool.plunge_mm_s + 8 / 50 + 5 / 50) +
      flown.connectLen / hugeTool.feed_mm_s;
    expect(estFacing(layer(hugeEst), hugeTool, SETTINGS)).toBeCloseTo(expected, 6);
  });

  test("no-pass forms byte-identical (base pins)", () => {
    const tool635 = makeEndmill(6.35, SETTINGS);
    const rectEst = {
      area_mm2: 1200, perimeter_mm: 140, min_width_mm: 30, depth_mm: 3,
      bbox_mm: [0, 0, 40, 30], loop_count: 1, edge_ys_mm: [0, 30],
      contour_sharp: 8, contour_round: 0,
      facing_outlines_mm: [tuples(rectPts(0, 0, 40, 30))],
    } as unknown as PlanInputLayer["est"];
    expect(estFacing(layer(rectEst), tool635, SETTINGS)).toBe(29.026638020833335);
    expect(connectFeed!(rectEst, 3.175, tool635.stepover_mm)).toEqual({
      passes: 0,
      connectLen: 0,
    });
    // Island-bearing generator form: est is outer-only
    // (facingisland decision) and its price stands.
    const islEst = {
      area_mm2: 4800, perimeter_mm: 280, min_width_mm: 60, depth_mm: 3,
      bbox_mm: [0, 0, 80, 60], loop_count: 1, edge_ys_mm: [0, 60],
      contour_sharp: 8, contour_round: 0,
      facing_outlines_mm: [tuples(rectPts(0, 0, 80, 60))],
    } as unknown as PlanInputLayer["est"];
    expect(estFacing(layer(islEst), tool635, SETTINGS)).toBe(90.55754010416666);
    // Multi-outer: per-outer entry residual stands, unchanged.
    const multiEst = {
      area_mm2: 1800, perimeter_mm: 240, min_width_mm: 20, depth_mm: 3,
      bbox_mm: [0, 0, 90, 30], loop_count: 2, edge_ys_mm: [0, 20, 30],
      contour_sharp: 16, contour_round: 0,
      facing_outlines_mm: [
        tuples(rectPts(0, 0, 40, 30)),
        tuples(rectPts(60, 0, 90, 20)),
      ],
    } as unknown as PlanInputLayer["est"];
    expect(estFacing(layer(multiEst), tool635, SETTINGS)).toBe(45.122686458333334);
    expect(connectFeed!(multiEst, 3.175, tool635.stepover_mm)).toEqual({
      passes: 0,
      connectLen: 0,
    });
    // U multi-run: re-entry-per-run residual stands, unchanged.
    const uEst = {
      area_mm2: 60 * 45 - 24 * 27, perimeter_mm: 2 * (60 + 45) + 2 * 27,
      min_width_mm: 45, depth_mm: 3, bbox_mm: [0, 0, 60, 45],
      loop_count: 1, edge_ys_mm: [0, 18, 45], contour_sharp: 8,
      contour_round: 0,
      facing_outlines_mm: [
        tuples([[0, 0], [60, 0], [60, 45], [42, 45], [42, 18], [18, 18], [18, 45], [0, 45]]),
      ],
    } as unknown as PlanInputLayer["est"];
    expect(estFacing(layer(uEst), tool635, SETTINGS)).toBe(63.297253125000005);
    // Freeform (no outlines): candidate model stands, term null.
    const freeEst = {
      area_mm2: Math.PI * 2500, perimeter_mm: 2 * Math.PI * 50,
      min_width_mm: 100, depth_mm: 3, bbox_mm: [0, 0, 100, 100],
      loop_count: 1, edge_ys_mm: [],
    } as unknown as PlanInputLayer["est"];
    expect(estFacing(layer(freeEst), tool635, SETTINGS)).toBe(147.98870446977847);
    expect(connectFeed!(freeEst, 3.175, tool635.stepover_mm)).toBeNull();
  });

  test("hostile outlines invent no connect term", () => {
    const tool635 = makeEndmill(6.35, SETTINGS);
    const base = {
      area_mm2: 1200, perimeter_mm: 140, min_width_mm: 30, depth_mm: 3,
      bbox_mm: [0, 0, 40, 30], loop_count: 1, edge_ys_mm: [0, 30],
      contour_sharp: 8, contour_round: 0,
    };
    const nanEst = {
      ...base,
      facing_outlines_mm: [[[0, 0, 0, Number.NaN, 0]]],
    } as unknown as PlanInputLayer["est"];
    // v426facingabovebandmeanrun: rect scalars price the
    // exact replicated flown form (= outlines price),
    // hostile outlines refused whole invent nothing.
    expect(estFacing(layer(nanEst), tool635, SETTINGS)).toBe(29.026638020833335);
    // Cohort D composition: the replication well-formed
    // guard refuses hostile outlines whole, so the term is
    // null (caller prices zero connect) and estFacing keeps
    // the scalar-rect price above.
    expect(connectFeed!(nanEst, 3.175, tool635.stepover_mm)).toBeNull();
    const negEst = {
      ...base,
      facing_outlines_mm: [[[1, 20, 15, -5, 0, 6.28, 1]]],
    } as unknown as PlanInputLayer["est"];
    expect(estFacing(layer(negEst), tool635, SETTINGS)).toBe(29.026638020833335);
    expect(connectFeed!(negEst, 3.175, tool635.stepover_mm)).toBeNull();
  });
});
