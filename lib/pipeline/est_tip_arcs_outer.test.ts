// Filleted-tip arc-vanish add-back on the parent-outer /
// through-cut / island ring-set consumers
// (v426hairpintipouter, hairpinfilletedtip §4.3 +
// hairpinsteiner §4.3).
//
// A convex tangent arc's miter term in the classifier shrink
// is 2*tan(theta/2), but the flown inward contour shrinks the
// arc by its sweep theta while it survives (d < r) and miters
// at the virtual sharp corner once it vanishes — flown =
// perim - shrink*d + (2*tan(theta/2) - theta) * min(d, r)
// per arc, exact (err 0.000) at every offset flown in the §0
// probe (~/workspace/tmp-scratch/v426hairpintipouter/probe.ts,
// generator offsetLoop, faithful 12-sample/edge loopShrink):
//   tri spike hw5 L20 rf1: P105.883 S12.877 collapse6.404
//     theta2.651635; d3.175 flown 70.347 vs linear 64.999,
//     d5.715 flown 37.640 vs 32.291 (add-back 5.348 capped
//     at r=1), d8.255 null (collapse) — no resurrection.
//   rounded rect 20x20 r2 x4: P76.566 S8.000 theta pi/2;
//     d3.175 flown 54.600 vs linear 51.166, d5.715 34.280
//     vs 30.846, d8.255 13.960 vs 10.526 (add-back 3.434).
// The child finish contour is the filletedtip slice's
// consumer (unchanged here); this slice prices the same
// add-back where the parent pocket rings, the through-cut
// contour, the finish wall contour, and the island branch's
// child ring sets read the linear shrink form. Absent or
// hostile tip_arcs price as today; a kinked tip arc carries
// no record (emission, segments.test.ts).
//
// Run: bun test lib/pipeline/est_tip_arcs_outer.test.ts
// Suite-debt re-pin (2026-12-20): capramp3d ac4187ab entry-ramp term; fresh-measured.
import { describe, test, expect } from "bun:test";
import {
  estPocket,
  estProfile,
  estFinish,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";
import { mergeLayerEstimate } from "./classify.ts";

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
// EM6.35: feed 30, plunge 10, stepover 2.54, stepdown 3.
const tool = makeEndmill(6.35, st);

const RR_TIPS: [number, number][] = [
  [1.570796, 2],
  [1.570796, 2],
  [1.570796, 2],
  [1.570796, 2],
];
const HW5_TIPS: [number, number][] = [[2.651635, 1]];

const parentRR = (extra: object = {}): PlanInputLayer => ({
  layer: "POCKET_D3.00",
  operation: "pocket",
  part: "P01",
  start_depth: 0,
  cut_depth: 3,
  est: {
    area_mm2: 396.566,
    perimeter_mm: 76.566,
    min_width_mm: 20,
    depth_mm: 3,
    bbox_mm: [30, 30, 50, 50],
    loop_count: 1,
    shrink: 8,
    corner_angles_deg: [],
    notches: [],
    loop_rings: [
      {
        perim_mm: 76.566,
        shrink: 8,
        notches: [],
        collapse_mm: 10.025,
        start_mm: [32, 30],
        tip_arcs: RR_TIPS,
      },
    ],
    tip_arcs: RR_TIPS,
    ...extra,
  },
});

const parentHW5 = (extra: object = {}): PlanInputLayer => ({
  layer: "POCKET_D3.00",
  operation: "pocket",
  part: "P01",
  start_depth: 0,
  cut_depth: 3,
  est: {
    area_mm2: 497,
    perimeter_mm: 105.883,
    min_width_mm: 20,
    depth_mm: 3,
    bbox_mm: [30, 30, 50, 70],
    loop_count: 1,
    shrink: 12.877,
    corner_angles_deg: [90, 90, 90, 90],
    notches: [],
    loop_rings: [
      {
        perim_mm: 105.883,
        shrink: 12.877,
        notches: [],
        collapse_mm: 6.404,
        start_mm: [30, 30],
        tip_arcs: HW5_TIPS,
      },
    ],
    tip_arcs: HW5_TIPS,
    ...extra,
  },
});

describe("tip_arcs add-back: parent pocket rings (estPocket)", () => {
  test("rounded rect parent: ring sum + tail price the flown rings", () => {
    // Rings at d 3.175/5.715/8.255 flown 54.600/34.280/13.960
    // vs linear 51.166/30.846/10.526; ring 0 ramp + rings
    // k>=1 flat + bottom tail, add-back 3.434 each.
    // Base (no field read): 5.822.
    expect(estPocket(parentRR(), tool, st)).toBeCloseTo(6.28, 3);
  });

  test("filleted spike parent: add-back capped at r, vanished ring stays vanished", () => {
    // Rings d3.175 flown 70.347 (linear 64.999), d5.715
    // 37.640 (32.291), d8.255 past collapse 6.404 — linear
    // -0.416 clamps to 0 and the add-back must not resurrect
    // it. Base: 6.441. Suite-debt chunk O: slotcollapsecap
    // 0eb489ae sole mover, phantom gap feed -2.54/30 exact
    // (base 6.357); add-back +0.535 intact.
    expect(estPocket(parentHW5(), tool, st)).toBeCloseTo(6.891, 3);
  });

  test("stored parent without tip_arcs prices as today", () => {
    const L = parentRR();
    delete L.est.tip_arcs;
    delete L.est.loop_rings![0]!.tip_arcs;
    expect(estPocket(L, tool, st)).toBeCloseTo(5.822, 3);
  });

  test("hostile tip_arcs price as today", () => {
    for (const tips of [
      [[Math.PI, 1]],
      [[-Math.PI, 1]], // -2.65 is a valid signed concave arc stacked
      [[3.14, 1e9]],
      [[Number.NaN, 1]],
      [[1.57, -2]],
      Array.from({ length: 65 }, () => [1.57, 2]),
    ] as [number, number][][]) {
      const L = parentRR({ tip_arcs: tips });
      L.est.loop_rings![0]!.tip_arcs = tips;
      expect(estPocket(L, tool, st)).toBeCloseTo(5.822, 3);
    }
  });

  test("multi-loop parent: per-loop tail add-back", () => {
    // Two rounded-rect loops, else branch: only the bottom
    // tail reads the per-loop records, +2 * 3.434 / 30.
    // Base: 16.140 (MRR cut term). Suite-debt chunk O:
    // elsemultiloopmarch 3ebc10bd sole mover (per-loop ring
    // march supersedes MRR; base 12.245, tips delta +0.229
    // exact; multi = 2x single-loop form - shared entry).
    const L: PlanInputLayer = {
      layer: "POCKET_D3.00",
      operation: "pocket",
      part: "P01",
      start_depth: 0,
      cut_depth: 3,
      est: {
        area_mm2: 793.132,
        perimeter_mm: 153.132,
        min_width_mm: 20,
        depth_mm: 3,
        bbox_mm: [30, 30, 90, 50],
        loop_count: 2,
        shrink: 16,
        corner_angles_deg: [],
        notches: [],
        loop_rings: [0, 1].map((i) => ({
          perim_mm: 76.566,
          shrink: 8,
          notches: [],
          collapse_mm: 10.025,
          start_mm: [32 + i * 40, 30] as [number, number],
          tip_arcs: RR_TIPS,
        })),
        tip_arcs: [...RR_TIPS, ...RR_TIPS],
      },
    };
    expect(estPocket(L, tool, st)).toBeCloseTo(12.474, 3);
  });
});

describe("tip_arcs add-back: through-cut + finish contours", () => {
  const tc = (extra: object = {}): PlanInputLayer => ({
    layer: "THROUGH_CUT",
    operation: "profile",
    part: "P01",
    start_depth: 0,
    cut_depth: 6,
    est: {
      perimeter_mm: 105.883,
      min_width_mm: 10,
      depth_mm: 6,
      loop_count: 1,
      shrink: 12.877,
      loops: [{ min_width_mm: 10, perimeter_mm: 105.883, start_mm: [30, 30] }],
      loop_rings: [
        {
          perim_mm: 105.883,
          shrink: 12.877,
          notches: [],
          collapse_mm: 6.404,
          tip_arcs: HW5_TIPS,
        },
      ],
      tip_arcs: HW5_TIPS,
      ...extra,
    },
  });

  test("through-cut contour prices the flown contour per traversal", () => {
    // Contour flown 70.347 vs linear 64.999; one rough level
    // (tabs) + bottom traversal = 2 x 5.348 / 30.
    // Base: 7.243.
    expect(estProfile(tc(), tool, st)).toBeCloseTo(7.616, 3);
  });

  test("through-cut without tip_arcs prices as today", () => {
    const L = tc();
    delete L.est.tip_arcs;
    delete L.est.loop_rings![0]!.tip_arcs;
    expect(estProfile(L, tool, st)).toBeCloseTo(7.259, 3);
  });

  test("two-wire through-cut: merged contour + per-loop helical", () => {
    // Depth 9, tabs: 2 rough levels + bottom = 3 merged
    // traversals of 2 loops (3 x 2 x 5.348 / 30), plus one
    // helical level priced per loop — the helical term is
    // hypot(c, drop) - c, which shrinks as c grows
    // (-0.0004 total). Base: 26.224.
    const L: PlanInputLayer = {
      layer: "THROUGH_CUT",
      operation: "profile",
      part: "P01",
      start_depth: 0,
      cut_depth: 9,
      est: {
        perimeter_mm: 211.766,
        min_width_mm: 10,
        depth_mm: 9,
        loop_count: 2,
        shrink: 25.754,
        loops: [0, 1].map((i) => ({
          min_width_mm: 10,
          perimeter_mm: 105.883,
          start_mm: [30 + i * 40, 30] as [number, number],
        })),
        loop_rings: [0, 1].map(() => ({
          perim_mm: 105.883,
          shrink: 12.877,
          notches: [],
          collapse_mm: 6.404,
          tip_arcs: HW5_TIPS,
        })),
        tip_arcs: [...HW5_TIPS, ...HW5_TIPS],
      },
    };
    expect(estProfile(L, tool, st)).toBeCloseTo(27.325, 3);
  });

  test("finish wall contour prices the flown contour helical + flat", () => {
    // Base: 5.310 (contour 64.999); flown 70.347.
    const L: PlanInputLayer = {
      layer: "POCKET_D8.00",
      operation: "pocket",
      part: "P01",
      start_depth: 0,
      cut_depth: 8,
      est: {
        perimeter_mm: 105.883,
        depth_mm: 8,
        loop_count: 1,
        shrink: 12.877,
        tip_arcs: HW5_TIPS,
      },
    };
    expect(estFinish(L, tool, st)).toBeCloseTo(5.665, 3);
  });

  test("two-loop finish: merged flat + per-loop helical", () => {
    // Base: 10.619.
    const L: PlanInputLayer = {
      layer: "POCKET_D8.00",
      operation: "pocket",
      part: "P01",
      start_depth: 0,
      cut_depth: 8,
      est: {
        perimeter_mm: 211.766,
        depth_mm: 8,
        loop_count: 2,
        shrink: 25.754,
        loop_rings: [0, 1].map(() => ({
          perim_mm: 105.883,
          shrink: 12.877,
          notches: [],
          collapse_mm: 6.404,
          tip_arcs: HW5_TIPS,
        })),
        tip_arcs: [...HW5_TIPS, ...HW5_TIPS],
      },
    };
    expect(estFinish(L, tool, st)).toBeCloseTo(11.33, 3);
  });

  test("hostile merged tip_arcs price the finish as today", () => {
    const L: PlanInputLayer = {
      layer: "POCKET_D8.00",
      operation: "pocket",
      part: "P01",
      start_depth: 0,
      cut_depth: 8,
      est: {
        perimeter_mm: 105.883,
        depth_mm: 8,
        loop_count: 1,
        shrink: 12.877,
        tip_arcs: [[3.14, 1e9]],
      },
    };
    expect(estFinish(L, tool, st)).toBeCloseTo(5.31, 3);
  });
});

describe("tip_arcs add-back: island child ring set (estPocketIsland)", () => {
  function islandLayer(child: object | null): PlanInputLayer {
    return {
      layer: "POCKET_D3.00",
      operation: "pocket",
      part: "P01",
      start_depth: 0,
      cut_depth: 3,
      est: {
        area_mm2: 3063.053,
        perimeter_mm: 251.327,
        min_width_mm: 15,
        depth_mm: 3,
        corner_angles_deg: [],
        bbox_mm: [10, 10, 90, 90],
        loop_count: 1,
        shrink: 6.283,
        island_count: 1,
        islands: [
          {
            perim_mm: 157.08,
            bbox_mm: [25, 25, 75, 75],
            start_mm: [75, 50],
            outward_mm: [1, 0],
          },
        ],
        start_mm: [90, 50],
        winding_ccw: true,
        child_outers: child ? [child] : [],
      } as PlanInputLayer["est"],
    };
  }
  const childHW5 = (extra: object = {}) => ({
    bbox_mm: [30, 30, 50, 70],
    perimeter_mm: 105.883,
    shrink: 12.877,
    start_mm: [30, 30],
    collapse_mm: 6.404,
    ...extra,
  });
  const childRR = (extra: object = {}) => ({
    bbox_mm: [40, 40, 60, 60],
    perimeter_mm: 76.566,
    shrink: 8,
    start_mm: [42, 40],
    collapse_mm: 10.025,
    ...extra,
  });

  test("filleted-spike child rings price the flown ring lengths", () => {
    // Child rings d3.175/5.715 flown 70.347/37.640 vs linear
    // 64.999/32.291; d8.255 past collapse, no ring. Ring 0
    // prices ramp + bottom flat, so its add-back counts
    // twice: 3 x 5.348 / 30. Base: 55.959, no-child 48.969.
    expect(estPocket(islandLayer(childHW5({ tip_arcs: HW5_TIPS })), tool, st))
      .toBeCloseTo(56.494, 3);
  });

  test("rounded-rect child rings price the flown ring lengths", () => {
    // Three rings, add-back 3.434 each, ring 0 ramp + flat:
    // 4 x 3.434 / 30. Base: 55.249.
    expect(estPocket(islandLayer(childRR({ tip_arcs: RR_TIPS })), tool, st))
      .toBeCloseTo(55.707, 3);
  });

  test("child without tip_arcs / hostile tip_arcs price as today", () => {
    expect(estPocket(islandLayer(childHW5()), tool, st)).toBeCloseTo(55.959, 3);
    expect(
      estPocket(islandLayer(childHW5({ tip_arcs: [[Math.PI, 1]] })), tool, st),
    ).toBeCloseTo(55.959, 3);
  });
});

describe("tip_arcs merge (classify)", () => {
  test("merged layer tip_arcs concatenate per outline", () => {
    const e0 = { perimeter_mm: 76.566, shrink: 8, tip_arcs: RR_TIPS };
    mergeLayerEstimate(e0, {
      perimeter_mm: 105.883,
      shrink: 12.877,
      tip_arcs: HW5_TIPS,
    });
    expect(e0.tip_arcs).toEqual([...RR_TIPS, ...HW5_TIPS]);
    expect(e0.shrink).toBeCloseTo(20.877, 3);
  });
});
