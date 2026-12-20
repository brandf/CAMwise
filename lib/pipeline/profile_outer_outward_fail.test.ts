// Outer-profile outward offset failure (offsetfailedwire
// §4.3, v426outeroutwardfail): decision pin, no record.
//
// The residual claimed an outer profile whose outward
// offsetLoopAll(loop, +toolR+allowance) is empty still
// charges the merged contour in estProfile, needing an
// outward lobe record (loopOutwardMaxMm is the
// non-trimming mirror). Census on base 19d97c2 refutes
// the producer form (battery_v426outeroutwardfail §0):
// the generator's trimming offsetter recovers the outer
// lobe of every simple outline probed — notched, slit,
// comb, dumbbell-neck, C-shaped, star/orthogonal fuzz
// (960 outlines, 0 empty) and all 15 fresh-classified
// bench PROFILE_THRU outlines (1 lobe at every radius
// 0.4..6.35, outwardMax Infinity throughout). The
// non-trimming offsetLoop DOES vanish on those outlines
// (U-notch4: loopOutwardMaxMm 2.000 < toolR 3.175, yet
// the generator flies 1 lobe) — that is the island
// form, whose generator uses offsetLoop; gating the
// outer profile on it would zero flown contours.
// offsetLoopAll outward is empty only on degenerate
// non-simple outlines (bowtie / collinear, signed area
// 0), which no classifier producer emits: PROFILE_THRU
// is one face silhouette wire per part (merge
// concatenates), and a face wire is simple. A record
// bisected on offsetLoopAll would read never-empty on
// every producer form — a dead field at split-path
// bisection cost. Decision: no outward record;
// estProfile's outer term stands. Revisit if a producer
// ever emits a non-simple outer wire or a simple outline
// whose trimming outward offset is empty.
//
// Run: bun test lib/pipeline/profile_outer_outward_fail.test.ts
// Suite-debt re-pin (2026-12-20): capramp3d ac4187ab entry-ramp true-3D term (+0.0158/contour EM6.35 depth8; probe L40 22.991058@ac4187ab^ -> 23.006840@HEAD, cap_ramp_3d 8/0). Fresh-measured pins; decomposition comments predate ramp term.
import { describe, test, expect } from "bun:test";
import {
  estProfile,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import {
  offsetLoop,
  offsetLoopAll,
  loopOutwardMaxMm,
} from "../geometry/offset.ts";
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
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);
st._part_z_top = {};
const tool = makeEndmill(6.35, st); // R 3.175, feed 30, plunge 10

const poly = (pts: [number, number][]): Loop => ({
  layer: "PROFILE_THRU",
  closed: true,
  segs: pts.map((p, i) => {
    const q = pts[(i + 1) % pts.length]!;
    return {
      kind: "line",
      p1: { x: p[0], y: p[1] },
      p2: { x: q[0], y: q[1] },
    } as Seg;
  }),
});
const unotch = (w: number, dep: number): [number, number][] => {
  const a = (40 - w) / 2;
  return [
    [0, 0], [40, 0], [40, 40], [a + w, 40],
    [a + w, 40 - dep], [a, 40 - dep], [a, 40], [0, 40],
  ];
};

describe("outer outward offset: trimming recovers every simple outline", () => {
  test("U-notch4: non-trimming max 2.000 < R, generator flies 1 lobe", () => {
    const loop = poly(unotch(4, 20));
    const pts = unotch(4, 20).map(([x, y]) => ({ x, y }));
    expect(loopOutwardMaxMm(loop, pts)).toBeCloseTo(2.0, 2);
    expect(offsetLoop(loop, 3.175)).toBeNull();
    expect(offsetLoopAll(loop, 3.175)).toHaveLength(1);
    expect(offsetLoopAll(loop, 6.35)).toHaveLength(1);
    // allowance form: d = toolR + 0.5 still flies
    expect(offsetLoopAll(loop, 3.675)).toHaveLength(1);
  });

  test("slit / dumbbell-neck / exact-tangency notch all fly", () => {
    // 0.1-wide, 39.9-deep slit: outwardMax 0.050
    expect(offsetLoopAll(poly(unotch(0.1, 39.9)), 3.175)).toHaveLength(1);
    // dumbbell 8+8, neck 0.01: single null at 6.35, lobe flies
    const dumb: [number, number][] = [
      [0, 0], [8, 0], [8, 3.995], [16, 3.995], [16, 0], [24, 0],
      [24, 8], [16, 8], [16, 4.005], [8, 4.005], [8, 8], [0, 8],
    ];
    expect(offsetLoop(poly(dumb), 6.35)).toBeNull();
    expect(offsetLoopAll(poly(dumb), 6.35)).toHaveLength(1);
    // notch width exactly 2d (mouth arcs tangent)
    expect(offsetLoopAll(poly(unotch(6.35, 20)), 3.175)).toHaveLength(1);
    // zero-width slit doubled back on itself
    const slit: [number, number][] = [
      [0, 0], [40, 0], [40, 40], [20, 40], [20, 10], [20, 40], [0, 40],
    ];
    expect(offsetLoopAll(poly(slit), 3.175)).toHaveLength(1);
  });

  test("degenerate non-simple outlines are the only empty form", () => {
    // Bowtie and collinear: signed area 0, no face wire
    // producer emits these; bounded hand-plan residual.
    expect(
      offsetLoopAll(poly([[0, 0], [40, 40], [40, 0], [0, 40]]), 3.175),
    ).toHaveLength(0);
    expect(
      offsetLoopAll(poly([[0, 0], [40, 0], [20, 0]]), 3.175),
    ).toHaveLength(0);
  });

  test("deterministic star-shaped fuzz subset: none empty", () => {
    let seed = 1234567;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let k = 0; k < 30; k++) {
      const n = 8 + Math.floor(rnd() * 9);
      const pts: [number, number][] = Array.from({ length: n }, (_, i) => {
        const a = (2 * Math.PI * i) / n + (rnd() - 0.5) * 0.2;
        const r = 2 + rnd() * 28;
        return [30 + r * Math.cos(a), 30 + r * Math.sin(a)];
      });
      expect(offsetLoopAll(poly(pts), 3.175).length).toBeGreaterThan(0);
    }
  });
});

describe("estProfile outer term stands (no outward record)", () => {
  const layer = (
    est: PlanInputLayer["est"],
    name = "PROFILE_THRU",
  ): PlanInputLayer => ({
    layer: name,
    operation: "profile",
    part: "P06",
    start_depth: 0,
    cut_depth: 8,
    est,
  });
  // U-notch4 outline: perim 200, Steiner fallback contour
  const unotchEst = { perimeter_mm: 200, depth_mm: 8, loop_count: 1 };

  test("legit notched outer profile charges the flown contour", () => {
    expect(estProfile(layer(unotchEst), tool, st)).toBeCloseTo(27.144, 3);
    expect(estProfile(layer(unotchEst), tool, st, 0, 0.5)).toBeCloseTo(
      27.458, // +capramp3d
      3,
    );
    expect(
      estProfile(
        layer({ perimeter_mm: 160, depth_mm: 8, loop_count: 1 }),
        tool,
        st,
      ),
    ).toBeCloseTo(23.144, 3);
  });

  test("hostile outward-max record never drops a flying contour", () => {
    // contour_max_mm is the island field; on an outer est
    // it (or any hostile value) must not zero the term —
    // the non-trimming max does not describe this
    // generator form.
    const base = estProfile(layer(unotchEst), tool, st);
    for (const v of [2.001, 0, -1, NaN, 1e9]) {
      const hostile = { ...unotchEst, contour_max_mm: v } as PlanInputLayer["est"];
      expect(estProfile(layer(hostile), tool, st)).toBe(base);
    }
  });

  test("inward through-cut form unchanged", () => {
    expect(
      estProfile(
        layer(
          { perimeter_mm: 32, depth_mm: 8, loop_count: 1, shrink: 8 },
          "THROUGH_CUT",
        ),
        tool,
        st,
      ),
    ).toBeCloseTo(2.730, 3);
  });
});
