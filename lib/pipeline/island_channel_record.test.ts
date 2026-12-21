// Island/facing channel excursions (v426islandchannelrecord,
// nonrecttrimrecord §4.5): the parent-outer channel record
// does not transfer as a bridged correction — the island
// and facing generators fly offsetLoop (single, guarded),
// not offsetLoopAll, so a pinched channel nulls the whole
// contour instead of bridging it. Census on base 19d97c2
// (probe ~/workspace/tmp-scratch/v426islandchannelrecord/
// probe*.ts, offsetLoop flown vs factor price, EM6.35
// d 3.175 unless noted):
//   island hook notch w4: factor-exact below mouth/2
//     (d1.5875 flown 271.930 == factor), null at/above
//     (contour_max_mm 2.001 already prices the skip) —
//     no island channel record owed for deep channels.
//   island shallow notch/tab w20 h1: flown 221.949 vs
//     factor 219.224, +(4-pi)d — the trimrecord shallow
//     form, unrecorded on the island record.
//   facing tab4 (60x40 + 4x20 tab): inward contour null
//     from d 2.001 (raster only flown), estFacing prices
//     the full factor contour 259.949 mm phantom.
//   facing hook notch: factor price exact at every d
//     (joins gate on dMax) — no record owed there.
//   facing bulb tab: forms to d 6.0, null above — the
//     vanish is a bisection threshold, not mouth/2.
// The variant record: contour_inward_max_mm (facing,
// island contour_max_mm mirrored inward) +
// contour_shallow_excursions (island, [width, height]).
//
// Run: bun test lib/pipeline/island_channel_record.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFacing,
  estFinish,
  estProfile,
  fixFacingLayers,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import {
  facingContourInwardMaxMm,
  islandContourFields,
  mergeLayerEstimate,
} from "./classify.ts";
import type { ClassSeg, Pt } from "../geometry/index.ts";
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
const tool = makeEndmill(6.35, st); // feed 30, plunge 10, R 3.175

const loop = (pts: [number, number][]): ClassSeg[] =>
  pts.map((p, i) => ({
    kind: "line" as const,
    p1: { x: p[0], y: p[1] },
    p2: { x: pts[(i + 1) % pts.length]![0], y: pts[(i + 1) % pts.length]![1] },
  }));
const poly = (pts: [number, number][]): Pt[] => pts.map(([x, y]) => ({ x, y }));

const TAB4: [number, number][] = [
  [0, 0], [60, 0], [60, 40], [32, 40], [32, 60], [28, 60], [28, 40], [0, 40],
];
const HOOK_TAB: [number, number][] = [
  [0, 0], [60, 0], [60, 40], [32, 40], [32, 58], [14, 58], [14, 54],
  [28, 54], [28, 40], [0, 40],
];
const BULB_TAB: [number, number][] = [
  [0, 0], [60, 0], [60, 40], [32, 40], [32, 48], [40, 48], [40, 68],
  [20, 68], [20, 48], [28, 48], [28, 40], [0, 40],
];
const RECT: [number, number][] = [[0, 0], [60, 0], [60, 40], [0, 40]];
const HOOK_NOTCH: [number, number][] = [
  [0, 0], [60, 0], [60, 40], [32, 40], [32, 22], [14, 22], [14, 26],
  [28, 26], [28, 40], [0, 40],
];
const SHALLOW_NOTCH: [number, number][] = [
  [0, 0], [60, 0], [60, 40], [40, 40], [40, 39], [20, 39], [20, 40], [0, 40],
];
const SHALLOW_TAB: [number, number][] = [
  [0, 0], [60, 0], [60, 40], [40, 40], [40, 41], [20, 41], [20, 40], [0, 40],
];

describe("classifier facingContourInwardMaxMm emission", () => {
  test("tab / hook-tab vanish at mouth/2, bulb-tab at its neck", () => {
    expect(facingContourInwardMaxMm(loop(TAB4), poly(TAB4))).toBeCloseTo(2.001, 3);
    expect(facingContourInwardMaxMm(loop(HOOK_TAB), poly(HOOK_TAB))).toBeCloseTo(2.001, 3);
    // Bulb chamber: on the stacked tree offsetLoop(loop,
    // -d, round) is null from d ~2 (probe 2026-12-11:
    // forms at 2, null at 2.5/3.175/6) — the cohort A/C
    // offsetter changes moved the vanish to mouth/2.
    expect(facingContourInwardMaxMm(loop(BULB_TAB), poly(BULB_TAB))).toBeCloseTo(2.001, 2);
  });

  test("rect: no record; hook-notch records its waist vanish", () => {
    // Rect collapse is the bbox min-side vanish estFacing
    // already prices, so no record. Hook-notch inward
    // forms to d 7.001 (probe: form at 6.35, null at 8 —
    // the hook arm's waist), before min-side/2 = 20, so
    // it records.
    expect(facingContourInwardMaxMm(loop(RECT), poly(RECT))).toBeUndefined();
    expect(facingContourInwardMaxMm(loop(HOOK_NOTCH), poly(HOOK_NOTCH)))
      .toBeCloseTo(7.001, 2);
  });
});

describe("estFacing inward channel vanish", () => {
  const tabEst: PlanInputLayer["est"] = {
    area_mm2: 2480, perimeter_mm: 240, min_width_mm: 60,
    bbox_mm: [0, 0, 60, 60], depth_mm: 3, loop_count: 1,
    contour_sharp: 8, contour_round: 21.425,
    contour_round_joins: [
      [1.571, 20.025], [1.571, 14.025], [1.571, 2.025],
      [1.571, 2.025], [1.571, 14.025], [1.571, 20.025],
    ],
  };
  const facing = (est: PlanInputLayer["est"]): PlanInputLayer => ({
    layer: "FACING", operation: "facing", part: "P01",
    start_depth: 0, cut_depth: 3, est,
  });

  test("absent record: factor contour stands (stored price)", () => {
    expect(estFacing(facing(tabEst), tool, st)).toBeCloseTo(59.259, 3);
  });

  test("record at/below toolR: contour + entry drop, raster stands", () => {
    // Contour-zero form measured on base via the min-side
    // vanish path (same contourLen = 0 code path).
    expect(
      estFacing(facing({ ...tabEst, contour_inward_max_mm: 2.001 }), tool, st),
    ).toBeCloseTo(48.561, 3);
  });

  test("record above toolR / hostile values: today price", () => {
    const today = estFacing(facing(tabEst), tool, st);
    for (const v of [3.2, 9999, Number.NaN, -1, 0, Infinity]) {
      expect(
        estFacing(facing({ ...tabEst, contour_inward_max_mm: v }), tool, st),
      ).toBeCloseTo(today, 9);
    }
  });

  test("rect facing unmoved by a min-side record", () => {
    const rectEst: PlanInputLayer["est"] = {
      area_mm2: 2400, perimeter_mm: 200, min_width_mm: 40,
      bbox_mm: [0, 0, 60, 40], depth_mm: 3, loop_count: 1,
      contour_sharp: 8, contour_round: 14.283,
      contour_round_joins: [
        [1.571, 20.025], [1.571, 20.025], [1.571, 20.025], [1.571, 20.025],
      ],
    };
    expect(estFacing(facing(rectEst), tool, st)).toBeCloseTo(51.133, 3);
    expect(
      estFacing(facing({ ...rectEst, contour_inward_max_mm: 20.025 }), tool, st),
    ).toBeCloseTo(51.133, 3);
  });

  test("merge drops the record (merged outlines unknown)", () => {
    const e0: PlanInputLayer["est"] = { contour_inward_max_mm: 2.001 };
    mergeLayerEstimate(e0, { contour_inward_max_mm: 3.001 });
    expect(e0.contour_inward_max_mm).toBeUndefined();
    const e1: PlanInputLayer["est"] = { contour_inward_max_mm: 2.001 };
    mergeLayerEstimate(e1, { perimeter_mm: 10 });
    expect(e1.contour_inward_max_mm).toBeUndefined();
  });

  test("fixFacingLayers copies the record from the profile est", () => {
    const layers = [{
      layer: "P01__PROFILE_THRU", part: "P01", operation: "profile",
      start_depth: 0, cut_depth: 8, segment_count: 8,
      est: { ...tabEst, contour_inward_max_mm: 2.001 },
    }] as Parameters<typeof fixFacingLayers>[0];
    const fix = fixFacingLayers(layers, [{ name: "P01", z_top: 8 }], 11);
    expect(fix.added).toEqual(["P01__FACING"]);
    const f = layers.find((l) => l.layer === "P01__FACING")!;
    expect(f.est.contour_inward_max_mm).toBe(2.001);
  });
});

describe("island shallow excursion record", () => {
  test("classifier emission: shallow notch and tab both record", () => {
    expect(islandContourFields(loop(SHALLOW_NOTCH), poly(SHALLOW_NOTCH)))
      .toEqual({
        contour_factor: 5.425, contour_max_mm: 6.667, // chunk51 probe: offsetLoop forms to 6.66, null 6.67-9.99, form only at exactly d=10.00 (measure-zero, no band), null >=10.01; stacked 14.794 superseded
        contour_shallow_excursions: [[20, 1]],
      });
    expect(islandContourFields(loop(SHALLOW_TAB), poly(SHALLOW_TAB)))
      .toEqual({
        contour_factor: 5.425, contour_max_mm: 9999,
        contour_shallow_excursions: [[20, 1]],
        short_segments: [20, 20], // tab lands (islandshortseg)
      });
  });

  test("deep hook channel: no shallow record (contour_max governs)", () => {
    expect(islandContourFields(loop(HOOK_NOTCH), poly(HOOK_NOTCH)))
      .toEqual({ contour_factor: 4.996, contour_max_mm: 2.001, short_segments: [18, 14] }); // + islandshortseg sides (uncharged: R > contour_max)
  });

  const pocket = (est: PlanInputLayer["est"]): PlanInputLayer => ({
    layer: "POCKET_D8.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8, est,
  });
  const BASE = { perimeter_mm: 240, depth_mm: 8, loop_count: 1 };
  const incr = (extra: Record<string, unknown>): number => {
    const isl = {
      perim_mm: 202, bbox_mm: [0, 0, 60, 40] as [number, number, number, number],
      start_mm: [60, 20] as [number, number],
      outward_mm: [1, 0] as [number, number],
      contour_factor: 5.425, contour_max_mm: 10.001, ...extra,
    };
    return (
      estFinish(pocket({ ...BASE, island_count: 1, islands: [isl] }), tool, st) -
      estFinish(pocket({ ...BASE }), tool, st)
    );
  };

  test("absent record: factor contour stands (stored price)", () => {
    expect(incr({})).toBeCloseTo(15.580, 3);
  });

  test("record: +(4-pi)d shallow correction prices the flown contour", () => {
    // Flown 221.949 = factor 219.224 + (4-pi)*3.175.
    expect(incr({ contour_shallow_excursions: [[20, 1]] }))
      .toBeCloseTo(15.761, 3);
  });

  test("hostile / deep excursions price nothing extra", () => {
    const today = incr({});
    for (const v of [
      [[20, 5]], // height above d: factor exact
      [[Number.NaN, 1]], [[20, Number.NaN]], [[-20, 1]], [[20, -1]],
      [[Infinity, 1]], [[20, Infinity]],
      [null], ["x"], [[20]], "bogus", 42,
    ] as unknown as [number, number][][]) {
      expect(incr({ contour_shallow_excursions: v })).toBeCloseTo(today, 9);
    }
  });
});

describe("parent-outer channel pricing byte-identical", () => {
  test("U-notch4 outer trim record price unmoved", () => {
    // est_profile_outer.test.ts pin (trimrecord): the
    // island/facing variant must not move outerContourPerim.
    const L: PlanInputLayer = {
      layer: "PROFILE_THRU", operation: "profile", part: "P06",
      start_depth: 0, cut_depth: 8,
      est: {
        perimeter_mm: 240, depth_mm: 8, loop_count: 1,
        contour_sharp: 8, contour_round: 21.425,
        contour_round_joins: Array.from({ length: 6 }, () => [1.571, 10.025] as [number, number]),
        contour_outer_notches: [[4, 20]],
      },
    };
    expect(estProfile(L, tool, st)).toBeCloseTo(27.176, 3); // guard 27.160 + capramp3d 0.016
  });
});
