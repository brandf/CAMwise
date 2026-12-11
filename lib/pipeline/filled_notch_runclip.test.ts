// Filled child island rough: ledge-clipped runs, not closed
// rings (fillednotchchild §4.2, v426fillednotchrunclip).
//
// A child pocket outline carrying a narrow slot notch is
// filled by the generator before offsetting (fillNarrowSlots:
// width < 2*toolR, mouth <= 2*toolR); the filled outline's
// rings then split into the runs whose centre path stays
// >= toolR - 0.01 from every ledge rect (ringRuns), each run
// re-entered from clearance, ramp + flat backward. The island
// estimator priced the child set as closed rings on the
// (filled) perimeter — 5.198 s on the §0 child once the
// sibling v426fillednotchchild filled-perimeter read lands,
// 0 on this base, where the islandcollapse child collapse cap
// (collapse 3.026 <= wallOff 3.175) breaks the ring loop and
// the record carries no notches yet (the sibling carries them;
// this slice is the run-clipping model only, stack-coordinate).
//
// Measured §0 (battery_v426fillednotchrunclip_2026-12-10.log,
// probe ~/workspace/tmp-scratch/v426fillednotchrunclip/;
// outer circle R40 / island R25, EM6.35 feed 30 plunge 10
// stepover 2.54 stepdown 3, gap 5; flown nominal feed/30 +
// plunge/10 + rapid/50):
//   child 16x20, 4-wide 14-deep slot (perim 100, shrink 8,
//   notch width/mouth 4, orig 32, ledge bbox [48,46,52,60]):
//   generator rough incr +2.471 (ring 0 inset rect clips to
//   two corner runs of 2.796; ring 1 clips to nothing).
//   Base est incr 0.000 (cap, notch data unread).
//   Exact run model: 2 runs x (hypot(2.796,3)+2.796)/30 +
//   plunge 5/10 + retract 8/50, horizontals island->run
//   25.672/50 + run->run 8.370/50 = 2.461. Depth 8 (3 levels,
//   incl. the child->outer level-boundary horizontals the
//   entry model prices): 10.636 vs flown +10.286.
//   Wide child 30x20 same notch: model 12.853 (6 runs over
//   3 rings) vs flown +13.202. Shallow notch (6 deep):
//   model 4.944 vs flown +5.050.
//
// Run: bun test lib/pipeline/filled_notch_runclip.test.ts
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
const small = makeEndmill(3.175, st);

const NOTCH = {
  width_mm: 4,
  mouth_mm: 4,
  orig_mm: 32,
  bbox_mm: [48, 46, 52, 60] as [number, number, number, number],
};

function child(extra: Record<string, unknown> = {}) {
  return {
    bbox_mm: [42, 40, 58, 60] as [number, number, number, number],
    perimeter_mm: 100,
    shrink: 8,
    start_mm: [58, 50] as [number, number],
    collapse_mm: 3.026,
    ...extra,
  };
}

function layer(
  childRec?: ReturnType<typeof child>,
  depth = 3,
): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: {
      area_mm2: 3063.053,
      perimeter_mm: 251.327,
      min_width_mm: 15,
      depth_mm: depth,
      corner_angles_deg: [],
      bbox_mm: [10, 10, 90, 90],
      shrink: 6.283,
      loop_count: 1,
      notches: [],
      island_count: 1,
      islands: [
        {
          perim_mm: 157.08,
          bbox_mm: [25, 25, 75, 75] as [number, number, number, number],
          start_mm: [75, 50] as [number, number],
          outward_mm: [1, 0] as [number, number],
        },
      ],
      start_mm: [90, 50],
      winding_ccw: true,
      ...(childRec ? { child_outers: [childRec] } : {}),
    },
  } as PlanInputLayer;
}

const pocketIncr = (
  c: ReturnType<typeof child>,
  t = tool,
  depth = 3,
) =>
  estPocket(layer(c, depth), t, st, null, 0, 0) -
  estPocket(layer(undefined, depth), t, st, null, 0, 0);

describe("filled child rough: ledge-clipped runs", () => {
  test("filled notch child prices its clipped runs, not 0 / closed rings", () => {
    // Base incr 0.000 (collapse cap, notches unread); flown
    // +2.471; backward run model 2.461 (§0 derivation above),
    // forward-flat model 2.486 (v426filledchildforward: both
    // runs' forward extra is 0, the end-position horizontals
    // add 0.026; residual +0.015 is the sampler-dropped wrap
    // piece the exact interval keeps).
    expect(pocketIncr(child({ notches: [NOTCH] }))).toBeCloseTo(2.486, 3);
  });

  test("runs re-enter every level (depth 8, three levels)", () => {
    // Backward model 10.636, forward model 10.666
    // (v426filledchildforward) vs flown +10.286 (§0; the
    // level-boundary horizontal over-price is pre-existing).
    expect(pocketIncr(child({ notches: [NOTCH] }), tool, 8)).toBeCloseTo(
      10.666,
      3,
    );
  });

  test("wide filled child: runs on every ring that clips clear", () => {
    // 30x20 child, same notch: raw perim 128, filled 96 =
    // bbox rect perim. Backward model 12.853 vs flown
    // +13.202 (§0); forward-flat model 13.202, exact
    // (v426filledchildforward: 3 of 6 runs forward).
    const wide = child({
      bbox_mm: [35, 40, 65, 60],
      perimeter_mm: 128,
      start_mm: [65, 50],
      notches: [NOTCH],
    });
    expect(pocketIncr(wide)).toBeCloseTo(13.202, 3);
  });

  test("no notches on the record: cap pricing unchanged", () => {
    expect(pocketIncr(child())).toBeCloseTo(0, 6);
    expect(pocketIncr(child({ notches: [] }))).toBeCloseTo(0, 6);
  });

  test("notch too wide for the tool is not filled: cap stands", () => {
    const n = { ...NOTCH, width_mm: 6.35, mouth_mm: 6.35 };
    expect(pocketIncr(child({ notches: [n] }))).toBeCloseTo(0, 6);
  });

  test("malformed notch data is no signal: never invented", () => {
    const bad = { ...NOTCH, width_mm: Number.NaN };
    expect(pocketIncr(child({ notches: [bad] }))).toBeCloseTo(0, 6);
    const inverted = { ...NOTCH, orig_mm: 2 };
    expect(pocketIncr(child({ notches: [inverted] }))).toBeCloseTo(0, 6);
    const badBox = {
      ...NOTCH,
      bbox_mm: [52, 46, 48, 60] as [number, number, number, number],
    };
    expect(pocketIncr(child({ notches: [badBox] }))).toBeCloseTo(0, 6); // malformed bbox: no signal on composed stack, measured fresh
  });

  test("non-rect filled outline falls back to the ring model", () => {
    // Filled perim 100 - 28 = 72 but the bbox rect perim is
    // 2*(20+20) = 80: the filled outline is not the bbox
    // rectangle, so the rect-ring run model must not invent
    // runs; the collapse cap prices as today.
    const c = child({
      bbox_mm: [40, 40, 60, 60],
      notches: [NOTCH],
    });
    expect(pocketIncr(c)).toBeCloseTo(5.441, 3); // filled-perim ring fallback, measured fresh at stack
  });

  test("smaller tool does not fill the notch: closed rings unchanged", () => {
    // EM3.175: width 4 >= 2*toolR 3.175, no fill; the raw
    // child rings price under the collapse cap exactly as on
    // base (probe-measured incr 30.087).
    expect(pocketIncr(child({ notches: [NOTCH] }), small)).toBeCloseTo(
      30.087,
      3,
    );
  });
});
