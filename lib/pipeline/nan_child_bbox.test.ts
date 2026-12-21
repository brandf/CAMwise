// NaN child bbox (islandnotchcircularassign §4.4,
// v426nanchildbbox): census + decision pins — the premise
// "NaN child bbox prices NaN" is REFUTED on base ce75833.
//
// The residual was written on the islandnotchcircularassign
// branch (base 919b377) before the cohort stack landed
// v426descriptorfields2 (plausibleChildRecord whole-entry
// guard in estPocketIsland), v426invalidchildperchild
// (per-child non-host attribution in estFinish) and
// v426nestedbboxsanitize (translateChildOuters drops a
// hostile child at the layout seam) ahead of it. Measured
// first-hand on ce75833 (probe
// ~/workspace/tmp-scratch/v426nanchildbbox/, outer R40 /
// circular child R25 concentric at (50,50), EM6.35 feed 30
// plunge 10 stepover 2.54 stepdown 3, depth 3, gap 5):
//
// Consumer census (every child_outers reader in lib/):
// - estPocketIsland (assign): plausibleChildRecord refuses
//   a non-finite / inverted / zero-side / >10000-side /
//   >1e6-coord child bbox (also absent/null/short/string)
//   whole-entry -> estPocket falls through to the slot/MRR
//   path + island-contour entry term: 75.398 on the corner,
//   genuine and straddle forms alike (legit 138.460 /
//   118.780 / 131.671, no-child 110.129). Finite, never
//   NaN; the bound is the deliberate invalidchildperchild
//   decision (excluding the child would drop flown rings
//   unpriced; there is no per-child fallthrough term).
//   filledChildRuns is only reached past that guard and
//   itself refuses !(W > 0) / !(H > 0).
// - estFinish (finish/clip): the child bbox is read only
//   through validBox host attribution — a NaN-bbox child is
//   simply not a host, and its wall contour still prices
//   from perimeter/shrink (bbox never read there): 29.740,
//   byte-identical to the legit child. In the clip form
//   (island wall_gap 2 inside the child) the NaN child
//   cannot shield the parent: parent subtracts, child
//   contour stands, 10.003 (legit child-hosted clip
//   16.286). Same non-host form in the loop_rings and
//   absent-merged-bbox attributions and in the planner's
//   islandFinishClip childHosted test (validBox).
// - estPocketFilled: child_outers read only as a length
//   gate on the vanishing-runs form; a NaN child prices
//   byte-identical to legit and to no-child (123.665).
// - Layout (stages -> translateChildOuters): a hostile
//   child record drops at the shift seam, so the shifted
//   layer prices the no-child form (pocket 110.129, finish
//   19.736) — the cross-shift pin below.
// - Producer: classify emits child_outers only for a child
//   pocket whose centre a host island contains, bbox =
//   min/max of the outline poly rounded 3 dp — ordered and
//   finite by construction. A stored JSON record cannot
//   carry NaN at all (it serializes as null, the same
//   guarded form). Five-job census: 0 child_outers over
//   61 layers; the form is stored/hand-record only.
//
// Decision: no new mechanism — a second guard would
// duplicate descriptorfields2/invalidchildperchild. These
// pins lock the safe forms on the circular-assign surface
// the residual named (corner / straddle / perim-miss-pi*w
// / hostile magnitudes), so a future guard removal or
// assignment change cannot silently reintroduce NaN.
//
// Run: bun test lib/pipeline/nan_child_bbox.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFinish,
  estPocket,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { translateChildOuters } from "./nested_bbox.ts";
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

type B = [number, number, number, number];
const isl = (b: B, extra: object = {}) => ({
  perim_mm: Math.round(Math.PI * (b[2] - b[0]) * 1000) / 1000,
  bbox_mm: b,
  start_mm: [b[2], (b[1] + b[3]) / 2] as [number, number],
  outward_mm: [1, 0] as [number, number],
  ...extra,
});
const child = (bbox: unknown, perimeter_mm = 157.08) => ({
  bbox_mm: bbox,
  perimeter_mm,
  shrink: 6.283,
  start_mm: [75, 50] as [number, number],
  collapse_mm: 25.001,
});
const LEGIT: B = [25, 25, 75, 75];

function layer(
  island: ReturnType<typeof isl>,
  children: object[] = [],
  depth = 3,
): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: {
      area_mm2: 5026.548,
      perimeter_mm: 251.327,
      min_width_mm: 5,
      depth_mm: depth,
      corner_angles_deg: [],
      bbox_mm: [10, 10, 90, 90],
      shrink: 6.283,
      loop_count: 1,
      notches: [],
      island_count: 1,
      islands: [island],
      start_mm: [90, 50],
      winding_ccw: true,
      ...(children.length ? { child_outers: children } : {}),
    } as PlanInputLayer["est"],
  };
}
const corner = (children: object[], depth = 3) =>
  layer(isl([68, 68, 74, 74]), children, depth);

const HOSTILE_BBOXES: unknown[] = [
  [NaN, 25, 75, 75],
  [25, NaN, 75, 75],
  [25, 25, NaN, 75],
  [25, 25, 75, NaN],
  [NaN, NaN, NaN, NaN],
  [25, 25, Infinity, 75],
  [-Infinity, 25, 75, 75],
  [25, 25, 1e9, 75],
  [-5e8, -5e8, 5e8, 5e8],
  [75, 75, 25, 25], // inverted
  [50, 50, 50, 50], // zero side
  undefined,
  null,
  [25, 25, 75], // short
  ["25", 25, 75, 75], // string coord (stored/hand JSON)
];

describe("nan child bbox: decision pins (premise refuted on ce75833)", () => {
  test("controls: legit corner / genuine / straddle / no-child", () => {
    expect(estPocket(corner([child(LEGIT)]), tool, st)).toBeCloseTo(138.46, 3);
    expect(
      estPocket(layer(isl([57, 57, 63, 63]), [child(LEGIT)]), tool, st),
    ).toBeCloseTo(118.78, 3);
    // Straddling island hosts outer; cohort F re-pin:
    // straddle cross-clip prices the outer runs
    // 131.671 -> 139.468.
    expect(
      estPocket(layer(isl([64, 64, 70, 70]), [child(LEGIT)]), tool, st),
    ).toBeCloseTo(139.468, 3);
    expect(estPocket(corner([]), tool, st)).toBeCloseTo(110.129, 3);
    expect(estFinish(corner([child(LEGIT)]), tool, st)).toBeCloseTo(29.74, 3);
    expect(estFinish(corner([]), tool, st)).toBeCloseTo(19.736, 3);
  });

  test("assign: hostile child bbox falls through finite, never NaN", () => {
    for (const bbox of HOSTILE_BBOXES) {
      const pocket = estPocket(corner([child(bbox)]), tool, st);
      expect(Number.isFinite(pocket)).toBe(true);
      // Whole-entry guard: slot/MRR + island entry term,
      // identical on corner / genuine / straddle forms —
      // no assignment is attempted on a degenerate record.
      expect(pocket).toBeCloseTo(75.398, 3);
      expect(
        estPocket(layer(isl([57, 57, 63, 63]), [child(bbox)]), tool, st),
      ).toBeCloseTo(75.398, 3);
      expect(
        estPocket(layer(isl([64, 64, 70, 70]), [child(bbox)]), tool, st),
      ).toBeCloseTo(75.398, 3);
    }
    // Depth / allowance variants stay finite on the fallback.
    expect(estPocket(corner([child([NaN, 25, 75, 75])], 8), tool, st))
      .toBeCloseTo(212.788, 3);
    expect(
      estPocket(corner([child([NaN, 25, 75, 75])]), tool, st, null, 0.5),
    ).toBeCloseTo(75.293, 3);
  });

  test("assign: one hostile child beside a legit child, whole-entry", () => {
    const nanSmall = child([NaN, 40, 60, 60], 62.832);
    expect(estPocket(corner([child(LEGIT), nanSmall]), tool, st))
      .toBeCloseTo(75.398, 3);
    expect(estPocket(corner([nanSmall, child(LEGIT)]), tool, st))
      .toBeCloseTo(75.398, 3);
    // Finish still prices both contours by perimeter.
    expect(estFinish(corner([child(LEGIT), nanSmall]), tool, st))
      .toBeCloseTo(33.462, 3);
  });

  test("circular perim misses pi*w, with and without NaN bbox", () => {
    // Legit bbox, perim off the proof band: bbox assignment
    // stands (circularassign bound pin, control).
    expect(estPocket(corner([child(LEGIT, 157.14)]), tool, st))
      .toBeCloseTo(101.835, 3);
    // NaN bbox: no circular proof is attempted; pocket
    // fallback, finish contour prices the recorded perim.
    expect(estPocket(corner([child([NaN, 25, 75, 75], 157.14)]), tool, st))
      .toBeCloseTo(75.398, 3);
    expect(estFinish(corner([child([NaN, 25, 75, 75], 157.14)]), tool, st))
      .toBeCloseTo(29.744, 3);
    expect(estPocket(corner([child([NaN, 25, 75, 75], 200)]), tool, st))
      .toBeCloseTo(75.398, 3);
    expect(estFinish(corner([child([NaN, 25, 75, 75], 200)]), tool, st))
      .toBeCloseTo(32.601, 3);
    // Hostile perim beside the NaN bbox: no contour invented.
    for (const perim of [NaN, Infinity, -1, 0, 1e9]) {
      expect(estPocket(corner([child([NaN, 25, 75, 75], perim)]), tool, st))
        .toBeCloseTo(75.398, 3);
      expect(estFinish(corner([child([NaN, 25, 75, 75], perim)]), tool, st))
        .toBeCloseTo(19.736, 3);
    }
  });

  test("finish/clip: NaN child is a non-host, contour stands", () => {
    for (const bbox of HOSTILE_BBOXES) {
      const finish = estFinish(corner([child(bbox)]), tool, st);
      expect(Number.isFinite(finish)).toBe(true);
      expect(finish).toBeCloseTo(29.74, 3);
    }
    // Clip form: island wall_gap 2 inside the child. Legit
    // child hosts the clip (child + island subtract);
    // NaN child cannot shield the parent (parent subtracts,
    // child contour stands) — invalidchildperchild form.
    const clipIsl = isl([45, 45, 55, 55], { wall_gap_mm: 2 });
    expect(estFinish(layer(clipIsl, [child(LEGIT)]), tool, st))
      .toBeCloseTo(16.286, 3);
    expect(estFinish(layer(clipIsl, [child([NaN, 25, 75, 75])]), tool, st))
      .toBeCloseTo(10.003, 3);
    expect(
      estFinish(layer(clipIsl, [child([25, 25, Infinity, 75])]), tool, st),
    ).toBeCloseTo(10.003, 3);
  });

  test("rect outer and filled outer: NaN child finite / ignored", () => {
    const rect = (children: object[]): PlanInputLayer => ({
      layer: "POCKET_D3.00",
      operation: "pocket",
      part: "P01",
      start_depth: 0,
      cut_depth: 3,
      est: {
        area_mm2: 6400,
        perimeter_mm: 320,
        min_width_mm: 5,
        depth_mm: 3,
        corner_angles_deg: [90, 90, 90, 90],
        bbox_mm: [10, 10, 90, 90],
        shrink: 8,
        loop_count: 1,
        notches: [],
        island_count: 1,
        islands: [isl([68, 68, 74, 74])],
        start_mm: [10, 10],
        winding_ccw: true,
        ...(children.length ? { child_outers: children } : {}),
      } as PlanInputLayer["est"],
    });
    expect(estPocket(rect([child(LEGIT)]), tool, st)).toBeCloseTo(152.944, 3);
    expect(estPocket(rect([child([NaN, 25, 75, 75])]), tool, st))
      .toBeCloseTo(95.53, 3);
    expect(estPocket(rect([]), tool, st)).toBeCloseTo(124.332, 3);
    // Filled branch takes precedence and never reads the
    // child bbox: NaN == legit == no-child.
    const filled = (children: object[]) => {
      const L = corner(children);
      (L.est as { notches: object[] }).notches = [
        { width_mm: 2, mouth_mm: 2, orig_mm: 10, bbox_mm: [40, 10, 60, 20] },
      ];
      return L;
    };
    expect(estPocket(filled([child(LEGIT)]), tool, st)).toBeCloseTo(123.665, 3) // firstseg/reclip -0.014 + APPROACH 0.200; equality is the pin;
    expect(estPocket(filled([child([NaN, 25, 75, 75])]), tool, st))
      .toBeCloseTo(123.665, 3) // firstseg/reclip -0.014 + APPROACH 0.200; equality is the pin;
    expect(estPocket(filled([]), tool, st)).toBeCloseTo(123.665, 3) // firstseg/reclip -0.014 + APPROACH 0.200; equality is the pin;
  });

  test("hostile-but-plausible magnitudes are cap-bound, finite", () => {
    // Inside the plausible caps (side <= 10000, |coord| <=
    // 1e6) a far / huge child is the protruding-child
    // today-form (circularassign pin): rings price where
    // the record puts them, bounded by the caps — filed
    // residual, not NaN and not invented geometry.
    const far = {
      ...child([999950, 25, 1000000, 75]),
      start_mm: [1000000, 50] as [number, number],
    };
    expect(estPocket(corner([far]), tool, st)).toBeCloseTo(20136.42, 3);
    const hugeSq = {
      ...child([-4950, -4950, 5050, 5050]),
      start_mm: [5050, 50] as [number, number],
    };
    expect(estPocket(corner([hugeSq]), tool, st)).toBeCloseTo(237.421, 3);
    expect(estFinish(corner([far]), tool, st)).toBeCloseTo(29.74, 3);
  });

  test("cross-shift: layout shift drops the hostile child", () => {
    // State carried across runs: the same record priced
    // unshifted (stored re-plan fallback 75.398) drops at
    // the layout seam, and the shifted layer prices the
    // no-child form. A legit child shifts intact.
    const nanChild = child([NaN, 25, 75, 75]) as never;
    expect(translateChildOuters([nanChild], 10, -5)).toEqual([]);
    expect(
      translateChildOuters([child([25, 25, Infinity, 75]) as never], 10, -5),
    ).toEqual([]);
    const shifted = translateChildOuters([child(LEGIT) as never], 10, -5);
    expect(shifted).toHaveLength(1);
    expect(shifted[0]!.bbox_mm).toEqual([35, 20, 85, 70]);
    expect(shifted[0]!.start_mm).toEqual([85, 45]);
    const afterShift = corner(
      translateChildOuters([nanChild], 10, -5) as object[],
    );
    expect(estPocket(afterShift, tool, st)).toBeCloseTo(110.129, 3);
    expect(estFinish(afterShift, tool, st)).toBeCloseTo(19.736, 3);
  });
});
