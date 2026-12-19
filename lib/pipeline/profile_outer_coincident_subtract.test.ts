// Outer-profile coincident-start subtraction
// (outline3dpexact §4 residual, v426coincidentstartsubtract).
//
// Census (eaaacc35, probe
// ~/workspace/tmp-scratch/v426coincidentstartsubtract/):
// - Producer: classify emits ONE outline loop
//   (outline_segs, exact coords/radii/angles) + one
//   profile_anchor + start_mm/outward_mm per PROFILE_THRU
//   part; multi-loop outer arises only by mergeLayerEstimate
//   concatenation (both sides must carry each field, a
//   missing/hostile side drops it and no later fold
//   resurrects it — cross-shift A/missing/A stays absent).
//   Layout translates outlines/anchors/start unrounded.
// - Generator: buildProfile offsets each loop outward
//   toolR+allowance (offsetLoopAll), reverses for climb /
//   keeps for conventional (per-loop grain decision, no
//   per-loop direction record on a merged est), rotates to
//   farthestPoint, and the bottom pass (tabbed + tab-less)
//   skips the reposition exactly when consecutive contour
//   starts are within 0.001, cyclically. Later levels and
//   the level-0 lead-in always reposition. A coincident
//   return pair also flies the tabbed start drop
//   (tabThick/plunge, or the placed-0 diagonal bound).
// - estProfile charged the nominal bottom bundle per
//   contour + APPROACH/RAPID horizontal regardless
//   (profile_outer_coincident_start decision: identical
//   anchors / 3 dp outlines could not prove coincidence —
//   tie-flip squares flown 31.459 apart at d=1.5875).
//   Exact outlines now let the est offset the record
//   itself, but a one-direction farthest pick is still
//   unsound: duplicate 20 mm squares pick NW climb / SW
//   conventional (24.490 apart at d=3.175), so direction
//   alone flips the start. The sound proof is
//   both-directions agreement with a tie-band margin:
//   tangent circles (r20 c(0,0) + r10 c(10,0), offset
//   starts both (23.175,0) at EM6.35) and duplicate
//   irregular outlines (unique farthest, band count 1,
//   margin 0.0073) agree in both directions; squares,
//   the tie-flip pair, and symmetric bite/slit outlines
//   do not and keep the nominal price.
// - Arc records lose traversal sense (ClassSeg arcs store
//   the CCW span; a concave arc traverses CW), so the
//   reconstructed outline must chain closed — the bite
//   reconstruction gaps 10 mm at the arc and offsets to
//   nothing. Hostile/wrong-count/inconsistent records
//   (perimeter, anchors, start) refuse whole: nominal.
// - Production: stored five jobs carry 16 outer
//   PROFILE_THRU layers, all loop_count 1, no
//   outline/anchor records — five-job delta zero by
//   construction; the form is merge-concat synthetic /
//   duplicate-tangent only.
//
// Price form (EM6.35, depth 8, gap 5, plunge 10): one
// proven skip subtracts (gap+depth)(1/RAPID+1/plunge) +
// APPROACH/RAPID = 1.56 + 0.2 = 1.76 s; a proven return
// pair adds the tabbed drop 3/10 = 0.3 s (first atom
// outside a span in these fixtures) or the placed-0
// diagonal bound 3/30 = 0.1 s. Each case is a delta
// against a matched no-outline control, so only the
// bottom term moves. RED on base by exactly the named
// delta; controls pass on both trees.
//
// Run: bun test lib/pipeline/profile_outer_coincident_subtract.test.ts
import { describe, test, expect } from "bun:test";
import {
  estProfile,
  entryExit,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { mergeLayerEstimate } from "./classify.ts";
import {
  translateOutlineSegs,
  translateProfileAnchors,
} from "./stages.ts";
import type {
  LayerEstimate,
  OutlineSegRecord,
  ToolplanConfig,
} from "../model/index.ts";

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
function settings(tabs: ToolplanConfig["tabs"]) {
  const st = toolplanSettings({ ...CFG, tabs });
  st._part_z_top = {};
  return st;
}
const stTabs = settings(CFG.tabs);
const stOff = settings({ ...CFG.tabs, enabled: false });
const stPlaced0 = settings({ ...CFG.tabs, count: 0 });
const tool = makeEndmill(6.35, stTabs); // feed 30, plunge 10

const SKIP = 13 / 50 + 13 / 10 + 10 / 50; // 1.76
const DROP = 3 / 10;
const DIAG = 3 / 30;

function layer(est: LayerEstimate, name = "PROFILE_THRU"): PlanInputLayer {
  return {
    layer: name,
    operation: "profile",
    part: "P06",
    start_depth: 0,
    cut_depth: 8,
    est,
  };
}

// Tangent circles r20 c(0,0) + r10 c(10,0): shared east
// design point (20,0), offset starts coincide (23.175,0).
const TANG_PERIM = 2 * Math.PI * 30;
const tangOutlines: OutlineSegRecord[][] = [
  [["C", 0, 0, 20]],
  [["C", 10, 0, 10]],
];
const tangEst: LayerEstimate = {
  perimeter_mm: TANG_PERIM,
  depth_mm: 8,
  loop_count: 2,
  outline_segs: tangOutlines,
  profile_anchors: [
    [20, 0, 1, 0],
    [20, 0, 1, 0],
  ],
  start_mm: [20, 0],
  outward_mm: [1, 0],
};
const tangControl: LayerEstimate = {
  perimeter_mm: TANG_PERIM,
  depth_mm: 8,
  loop_count: 2,
};

// Irregular quad, unique farthest offset point in both
// directions (probe: climb == conventional, band 1).
const IRR: [number, number][] = [[0, 0], [34, 3], [20, 17], [3, 11]];
const irrPerim = IRR.reduce((s, [x, y], i) => {
  const [x2, y2] = IRR[(i + 1) % IRR.length]!;
  return s + Math.hypot(x2 - x, y2 - y);
}, 0);
const irrOutline = (dx = 0): OutlineSegRecord[] =>
  IRR.map(([x, y], i) => {
    const [x2, y2] = IRR[(i + 1) % IRR.length]!;
    return ["L", x + dx, y, x2 + dx, y2] as OutlineSegRecord;
  });
const dupIrr: LayerEstimate = {
  perimeter_mm: 2 * irrPerim,
  depth_mm: 8,
  loop_count: 2,
  outline_segs: [irrOutline(), irrOutline()],
};
const dupIrrControl: LayerEstimate = {
  perimeter_mm: 2 * irrPerim,
  depth_mm: 8,
  loop_count: 2,
};

describe("proven coincident outer starts subtract the bottom bundle", () => {
  test("tangent circles: both pairs skip, tabbed drop / tab-less", () => {
    expect(
      estProfile(layer(tangEst), tool, stTabs) -
        estProfile(layer(tangControl), tool, stTabs),
    ).toBeCloseTo(-2 * SKIP + DROP, 9);
    expect(
      estProfile(layer(tangEst), tool, stOff) -
        estProfile(layer(tangControl), tool, stOff),
    ).toBeCloseTo(-2 * SKIP, 9);
  });

  test("duplicate irregular outlines: both pairs skip", () => {
    expect(
      estProfile(layer(dupIrr), tool, stTabs) -
        estProfile(layer(dupIrrControl), tool, stTabs),
    ).toBeCloseTo(-2 * SKIP + DROP, 9);
    expect(
      estProfile(layer(dupIrr), tool, stOff) -
        estProfile(layer(dupIrrControl), tool, stOff),
    ).toBeCloseTo(-2 * SKIP, 9);
  });

  test("near-coincident duplicate (0.0005 shift): generator skips, proof subtracts", () => {
    const near: LayerEstimate = {
      ...dupIrr,
      outline_segs: [irrOutline(), irrOutline(0.0005)],
    };
    expect(
      estProfile(layer(near), tool, stOff) -
        estProfile(layer(dupIrrControl), tool, stOff),
    ).toBeCloseTo(-2 * SKIP, 9);
  });

  test("return pair only (A,B,A): one skip + drop", () => {
    const aba: LayerEstimate = {
      perimeter_mm: 3 * irrPerim,
      depth_mm: 8,
      loop_count: 3,
      outline_segs: [irrOutline(), irrOutline(40), irrOutline()],
    };
    const control: LayerEstimate = {
      perimeter_mm: 3 * irrPerim,
      depth_mm: 8,
      loop_count: 3,
    };
    expect(
      estProfile(layer(aba), tool, stTabs) -
        estProfile(layer(control), tool, stTabs),
    ).toBeCloseTo(-SKIP + DROP, 9);
    expect(
      estProfile(layer(aba), tool, stOff) -
        estProfile(layer(control), tool, stOff),
    ).toBeCloseTo(-SKIP, 9);
  });

  test("placed-0 tabbed: diagonal bound instead of drop", () => {
    expect(
      estProfile(layer(tangEst), tool, stPlaced0) -
        estProfile(layer(tangControl), tool, stPlaced0),
    ).toBeCloseTo(-2 * SKIP + DIAG, 9);
  });

  test("allowance offsets the proof at toolR+allowance", () => {
    expect(
      estProfile(layer(tangEst), tool, stOff, 0, 0.5) -
        estProfile(layer(tangControl), tool, stOff, 0, 0.5),
    ).toBeCloseTo(-2 * SKIP, 9);
  });

  test("layout shift + JSON round-trip: same subtracted price", () => {
    const shifted: LayerEstimate = {
      ...tangEst,
      outline_segs: translateOutlineSegs(tangOutlines, 100.25, -50.5),
      profile_anchors: translateProfileAnchors(
        tangEst.profile_anchors!,
        100.25,
        -50.5,
      ),
      start_mm: [120.25, -50.5],
    };
    const roundTripped = JSON.parse(JSON.stringify(tangEst)) as LayerEstimate;
    for (const est of [shifted, roundTripped]) {
      expect(
        estProfile(layer(est), tool, stTabs) -
          estProfile(layer(tangControl), tool, stTabs),
      ).toBeCloseTo(-2 * SKIP + DROP, 9);
    }
  });

  test("merge concatenation carries the proof; missing side drops it for good", () => {
    const a: LayerEstimate = {
      perimeter_mm: 2 * Math.PI * 20,
      depth_mm: 8,
      loop_count: 1,
      outline_segs: [[["C", 0, 0, 20]]],
      profile_anchors: [[20, 0, 1, 0]],
      start_mm: [20, 0],
      outward_mm: [1, 0],
    };
    const b: LayerEstimate = {
      perimeter_mm: 2 * Math.PI * 10,
      depth_mm: 8,
      loop_count: 1,
      outline_segs: [[["C", 10, 0, 10]]],
      profile_anchors: [[20, 0, 1, 0]],
      start_mm: [20, 0],
      outward_mm: [1, 0],
    };
    const merged: LayerEstimate = JSON.parse(JSON.stringify(a));
    mergeLayerEstimate(merged, JSON.parse(JSON.stringify(b)));
    merged.loop_count = 2; // addLayer bumps per profile merge
    expect(
      estProfile(layer(merged), tool, stOff) -
        estProfile(layer(tangControl), tool, stOff),
    ).toBeCloseTo(-2 * SKIP, 9);
    // Cross-shift: a side without outlines drops the field;
    // a later outline side never resurrects the subset.
    const dropped: LayerEstimate = JSON.parse(JSON.stringify(a));
    mergeLayerEstimate(dropped, {
      perimeter_mm: 2 * Math.PI * 10,
      depth_mm: 8,
      loop_count: 1,
    });
    mergeLayerEstimate(dropped, JSON.parse(JSON.stringify(b)));
    dropped.loop_count = 3;
    dropped.perimeter_mm = TANG_PERIM;
    expect(dropped.outline_segs).toBeUndefined();
    const control3: LayerEstimate = {
      perimeter_mm: TANG_PERIM,
      depth_mm: 8,
      loop_count: 3,
    };
    expect(estProfile(layer(dropped), tool, stOff)).toBeCloseTo(
      estProfile(layer(control3), tool, stOff),
      9,
    );
  });

  test("tie-fragile middle contour: only the return pair proves", () => {
    const sq: OutlineSegRecord[] = [
      ["L", 0, 0, 20, 0],
      ["L", 20, 0, 20, 20],
      ["L", 20, 20, 0, 20],
      ["L", 0, 20, 0, 0],
    ];
    const est: LayerEstimate = {
      perimeter_mm: 2 * irrPerim + 80,
      depth_mm: 8,
      loop_count: 3,
      outline_segs: [irrOutline(), sq, irrOutline()],
    };
    const control: LayerEstimate = {
      perimeter_mm: 2 * irrPerim + 80,
      depth_mm: 8,
      loop_count: 3,
    };
    expect(
      estProfile(layer(est), tool, stTabs) -
        estProfile(layer(control), tool, stTabs),
    ).toBeCloseTo(-SKIP + DROP, 9);
  });

  test("loops[] composition: no double skip, wire jumps stand", () => {
    const loops = [
      {
        min_width_mm: 10,
        perimeter_mm: 2 * Math.PI * 20,
        start_mm: [0, 0] as [number, number],
        offset_mm: [1, 0] as [number, number],
      },
      {
        min_width_mm: 10,
        perimeter_mm: 2 * Math.PI * 10,
        start_mm: [40, 0] as [number, number],
        offset_mm: [1, 0] as [number, number],
      },
    ];
    // Distinct wire starts price path+ret; the outline
    // proof subtracts only the vertical bundle (no
    // APPROACH term to leave) plus the return drop.
    const est: LayerEstimate = { ...tangEst, loops };
    const control: LayerEstimate = { ...tangControl, loops };
    expect(
      estProfile(layer(est), tool, stTabs) -
        estProfile(layer(control), tool, stTabs),
    ).toBeCloseTo(-2 * (SKIP - 10 / 50) + DROP, 9);
    // Coincident wire starts already skip via loops[]:
    // the outline proof adds nothing.
    const eqLoops = loops.map((l) => ({ ...l, start_mm: [20, 0] as [number, number] }));
    expect(
      estProfile(layer({ ...tangEst, loops: eqLoops }), tool, stTabs),
    ).toBeCloseTo(
      estProfile(layer({ ...tangControl, loops: eqLoops }), tool, stTabs),
      9,
    );
  });

  test("entryExit unchanged by the proof (last anchor exit)", () => {
    const e = {
      operation: "profile" as const,
      kind: "rough" as const,
      tool: { dia_mm: 6.35 } as never,
      seconds: 0,
      allowance_mm: 0,
      overcut_mm_per_side: 0,
      _L: layer(tangEst),
    };
    const ee = entryExit(e as never)!;
    expect(ee.exit[0]).toBeCloseTo(23.175, 9);
    expect(ee.exit[1]).toBeCloseTo(0, 9);
  });
});

describe("unproven coincidence keeps the nominal price (controls)", () => {
  const sqOutline = (dx = 0): OutlineSegRecord[] =>
    ([[0, 0], [20, 0], [20, 20], [0, 20]] as [number, number][]).map(
      ([x, y], i, pts) => {
        const [x2, y2] = pts[(i + 1) % pts.length]!;
        return ["L", x + dx, y, x2 + dx, y2] as OutlineSegRecord;
      },
    );
  const sqControl: LayerEstimate = {
    perimeter_mm: 160,
    depth_mm: 8,
    loop_count: 2,
  };

  test("duplicate squares: directions disagree (tie), nominal", () => {
    const est: LayerEstimate = {
      ...sqControl,
      outline_segs: [sqOutline(), sqOutline()],
    };
    expect(estProfile(layer(est), tool, stTabs)).toBeCloseTo(
      estProfile(layer(sqControl), tool, stTabs),
      9,
    );
    expect(estProfile(layer(est), tool, stOff)).toBeCloseTo(
      estProfile(layer(sqControl), tool, stOff),
      9,
    );
  });

  test("tie-flip pair (exact records distinguish): nominal", () => {
    const b: OutlineSegRecord[] = [
      ["L", 0.0004, 0, 20, 0],
      ["L", 20, 0, 20, 20],
      ["L", 20, 20, 0, 20],
      ["L", 0, 20, 0.0004, 0],
    ];
    const est: LayerEstimate = {
      perimeter_mm: 80 + 80.0008,
      depth_mm: 8,
      loop_count: 2,
      outline_segs: [sqOutline(), b],
    };
    const control: LayerEstimate = { ...est, outline_segs: undefined };
    expect(estProfile(layer(est), tool, stOff)).toBeCloseTo(
      estProfile(layer(control), tool, stOff),
      9,
    );
  });

  test("old 3dp records (tie-flip rounded identical): nominal", () => {
    const est: LayerEstimate = {
      ...sqControl,
      outline_segs: [sqOutline(), sqOutline()],
      profile_anchors: [
        [0, 20, -0.707, 0.707],
        [0, 20, -0.707, 0.707],
      ],
    };
    expect(estProfile(layer(est), tool, stOff)).toBeCloseTo(
      estProfile(layer(sqControl), tool, stOff),
      9,
    );
  });

  test("distinct and near (0.002) duplicates: nominal", () => {
    for (const dx of [40, 0.002]) {
      const est: LayerEstimate = {
        ...dupIrr,
        outline_segs: [irrOutline(), irrOutline(dx)],
      };
      expect(estProfile(layer(est), tool, stOff)).toBeCloseTo(
        estProfile(layer(dupIrrControl), tool, stOff),
        9,
      );
    }
  });

  test("absent / wrong-count outlines: nominal", () => {
    const forms: LayerEstimate[] = [
      { ...tangControl },
      { ...tangControl, outline_segs: [tangOutlines[0]!] },
      {
        ...tangControl,
        outline_segs: [...tangOutlines, tangOutlines[0]!],
      },
      { ...tangControl, outline_segs: [] },
    ];
    for (const est of forms) {
      expect(estProfile(layer(est), tool, stOff)).toBeCloseTo(
        estProfile(layer(tangControl), tool, stOff),
        9,
      );
    }
  });

  test("hostile outlines: nominal, finite, never throw", () => {
    const hostile: unknown[] = [
      [[["C", NaN, 0, 20]], [["C", 10, 0, 10]]],
      [[["C", 0, 0, Infinity]], [["C", 10, 0, 10]]],
      [[["C", 1e9, 0, 20]], [["C", 10, 0, 10]]],
      [[["C", 0, 0, -20]], [["C", 10, 0, 10]]],
      [[["X", 0, 0, 20]], [["C", 10, 0, 10]]],
      [null, [["C", 10, 0, 10]]],
      [[], [["C", 10, 0, 10]]],
      ["ab", [["C", 10, 0, 10]]],
      [[["A", 0, 0, 20, 0, 1e12]], [["C", 10, 0, 10]]],
      // Discontinuous chain: concave-arc reconstruction
      // (traversal sense lost) gaps at the arc.
      [
        [
          ["L", 0, 0, 40, 0],
          ["L", 40, 0, 40, 20],
          ["L", 40, 20, 25, 20],
          ["A", 20, 20, 5, 180, 360],
          ["L", 15, 20, 0, 20],
          ["L", 0, 20, 0, 0],
        ],
        [
          ["L", 0, 0, 40, 0],
          ["L", 40, 0, 40, 20],
          ["L", 40, 20, 25, 20],
          ["A", 20, 20, 5, 180, 360],
          ["L", 15, 20, 0, 20],
          ["L", 0, 20, 0, 0],
        ],
      ],
    ];
    for (const outline_segs of hostile) {
      const est = {
        ...tangControl,
        perimeter_mm:
          Array.isArray(outline_segs) &&
          Array.isArray(outline_segs[0]) &&
          outline_segs[0].length > 1
            ? 2 * (110 + 5 * Math.PI)
            : TANG_PERIM,
        outline_segs,
      } as LayerEstimate;
      const v = estProfile(layer(est), tool, stOff);
      expect(Number.isFinite(v)).toBe(true);
      const control: LayerEstimate = {
        perimeter_mm: est.perimeter_mm,
        depth_mm: 8,
        loop_count: 2,
      };
      expect(v).toBeCloseTo(estProfile(layer(control), tool, stOff), 9);
    }
  });

  test("hostile anchors / start with tangent outlines: nominal", () => {
    const forms: LayerEstimate[] = [
      {
        ...tangEst,
        profile_anchors: [
          [NaN, 0, 1, 0],
          [20, 0, 1, 0],
        ],
      },
      { ...tangEst, profile_anchors: [[20, 0, 1, 0]] },
      {
        ...tangEst,
        profile_anchors: [
          [0, 0, 1, 0],
          [20, 0, 1, 0],
        ],
      },
      { ...tangEst, start_mm: [1e9, 0] },
      { ...tangEst, start_mm: null },
      { ...tangEst, outward_mm: [2, 0] },
    ];
    for (const est of forms) {
      expect(estProfile(layer(est), tool, stOff)).toBeCloseTo(
        estProfile(layer(tangControl), tool, stOff),
        9,
      );
    }
  });

  test("perimeter inconsistent with outlines: nominal", () => {
    const est: LayerEstimate = { ...tangEst, perimeter_mm: 160 };
    const control: LayerEstimate = {
      perimeter_mm: 160,
      depth_mm: 8,
      loop_count: 2,
    };
    expect(estProfile(layer(est), tool, stOff)).toBeCloseTo(
      estProfile(layer(control), tool, stOff),
      9,
    );
  });

  test("through-cut and single-contour forms: nominal", () => {
    expect(
      estProfile(layer(tangEst, "P01_THROUGH_CUT"), tool, stOff),
    ).toBeCloseTo(
      estProfile(layer(tangControl, "P01_THROUGH_CUT"), tool, stOff),
      9,
    );
    const single: LayerEstimate = {
      perimeter_mm: 2 * Math.PI * 20,
      depth_mm: 8,
      loop_count: 1,
      outline_segs: [[["C", 0, 0, 20]]],
    };
    const singleControl: LayerEstimate = {
      perimeter_mm: 2 * Math.PI * 20,
      depth_mm: 8,
      loop_count: 1,
    };
    expect(estProfile(layer(single), tool, stTabs)).toBeCloseTo(
      estProfile(layer(singleControl), tool, stTabs),
      9,
    );
  });
});
