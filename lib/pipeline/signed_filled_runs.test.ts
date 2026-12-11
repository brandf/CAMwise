// Filled-child island runs for the concave filleted notch
// (signed_shrink) outline (signednotchouter §4.2,
// v426signedfilledruns).
//
// A child outline carrying BOTH a concave tangent arc
// (signed_shrink, v426concavefilletednotch) and a narrow slot
// the generator fills (notches, v426fillednotchchild) flies
// ledge-clipped runs on the filled outline — but
// filledChildRuns admits only filled outlines that ARE their
// bbox rectangle, so the signed form falls back to closed
// rings at raw abs shrink in the island child set.
//
// Measured §0 (battery_v426signedfilledruns_2026-12-11.log,
// probes ~/workspace/tmp-scratch/v426signedfilledruns/;
// outer circle R40 / island R25, EM6.35 feed 30 plunge 10
// stepover 2.54 stepdown 3, gap 5; flown = generator
// offsetLoop on the filled outline, runs clipped at
// toolR - 0.01 from the ledge rect, dense-sampled):
//   tri notch + slot (40x30 body, tri notch hw0.5 L15
//   rf0.05 top, sharp slot 4 wide 10 deep bottom):
//   P186.170 shrink48.131 signed8.794 filledP166.170
//   filledCollapse8.226. Flown runs d3.175: [127.921],
//   d5.715: [99.988]; no ring at d8.255. Ring lengths are
//   filledP - signed*d exact (138.250 / 115.913) and the
//   blocked stretch is the bbox-rect model's blocked
//   interval exact (10.330 / 15.925 — it lies on
//   bbox-coincident ring stretches), so the additive model
//   (rect kept intervals, whole ring-length delta to the
//   longest run) reproduces both runs. Base est incr
//   2.148 (closed rings, first ring 13.354 then clamped
//   zeros); model incr 18.034, depth 8 (3 levels) 57.2220.
//   rect slot fillet r1 + slot: P179.142 shrink8
//   signed8.858 filledP159.142 filledCollapse9.000.
//   Flown runs 120.688 / 92.591 / 74.194 (blocked
//   10.328 / 15.925 / 11.821, rect model exact). Base
//   incr 22.858; model 22.145.
//   two slots (2 wide + 5 wide, both fill at EM6.35):
//   flown runs [17.667, 85.309] / [17.675, 72.438]; the
//   middle run is the rect interval exact, the whole
//   delta lands in the long run. Model incr 18.464.
//   Partial fill: at EM3.175 only the 2-wide slot fills —
//   the all-candidate filled_collapse_mm does not bound
//   the subset-filled outline, so the model stands down
//   and today's price stands (31.753, cross-shift: the
//   same stored record priced by a smaller tool).
//   Near-ledge allocation is modelled, not located: slot
//   on the top edge beside the tri notch, flown blocked
//   17.497 vs rect-model 10.330 at d3.175 (excess inside
//   the blocked zone) — filed residual, still far closer
//   than the closed-ring fallback.
// Production census: no child_outers / signed_shrink in
// any of the five stored bench jobs — zero production
// delta, synthetic proven form.
//
// Run: bun test lib/pipeline/signed_filled_runs.test.ts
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

const SLOT = {
  width_mm: 4,
  mouth_mm: 4,
  orig_mm: 24,
  bbox_mm: [38, 30, 42, 40] as [number, number, number, number],
};

function child(extra: Record<string, unknown> = {}) {
  return {
    bbox_mm: [30, 30, 70, 60] as [number, number, number, number],
    perimeter_mm: 186.17,
    shrink: 48.131,
    start_mm: [70, 45] as [number, number],
    collapse_mm: 4.0,
    signed_shrink: 8.794,
    notches: [SLOT],
    filled_collapse_mm: 8.226,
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

const incr = (c: ReturnType<typeof child>, t = tool, depth = 3) =>
  estPocket(layer(c, depth), t, st, null, 0, 0) -
  estPocket(layer(undefined, depth), t, st, null, 0, 0);

describe("filled child runs: signed (concave filleted notch) outline", () => {
  test("tri notch + filled slot prices its clipped runs, not closed rings", () => {
    // Base 2.148; flown runs 127.921 + 99.988, model 18.034.
    expect(incr(child())).toBeCloseTo(18.034, 3);
  });

  test("runs re-enter every level (depth 8, three levels)", () => {
    expect(incr(child(), tool, 8)).toBeCloseTo(57.2220, 3);
  });

  test("rect slot fillet + filled slot: signed-positive form exact too", () => {
    const rect = child({
      perimeter_mm: 179.142,
      shrink: 8,
      signed_shrink: 8.858,
      filled_collapse_mm: 9.0,
    });
    // Base 22.858; flown runs 120.688/92.591/74.194, model 22.145.
    expect(incr(rect)).toBeCloseTo(22.145, 3);
  });

  test("two filled slots: whole delta in the long run, middle run exact", () => {
    const two = child({
      perimeter_mm: 206.17,
      notches: [
        { width_mm: 2, mouth_mm: 2, orig_mm: 22, bbox_mm: [34, 30, 36, 40] },
        { width_mm: 5, mouth_mm: 5, orig_mm: 25, bbox_mm: [60, 30, 65, 40] },
      ],
    });
    // Base 2.148; flown [17.667, 85.309] / [17.675, 72.438].
    expect(incr(two)).toBeCloseTo(18.464, 3);
  });

  test("absent filled_collapse_mm: today's closed rings stand (stored record)", () => {
    expect(incr(child({ filled_collapse_mm: undefined }))).toBeCloseTo(2.148, 3);
  });

  test("absent signed_shrink: today's closed rings stand", () => {
    expect(incr(child({ signed_shrink: undefined }))).toBeCloseTo(2.148, 3);
  });

  test("hostile signed_shrink / filled_collapse_mm price as today", () => {
    for (const signed_shrink of [-8.794, 0, Number.NaN, 1e9]) {
      expect(incr(child({ signed_shrink }))).toBeCloseTo(2.148, 3);
    }
    for (const filled_collapse_mm of [-8.226, 0, Number.NaN, 1e9]) {
      expect(incr(child({ filled_collapse_mm }))).toBeCloseTo(2.148, 3);
    }
  });

  test("hairpin factor keeps precedence over the signed filled form", () => {
    const hp = child({ hairpin_factor: 8.844, hairpin_dmin_mm: 0.138 });
    expect(incr(hp)).toBeCloseTo(2.148, 3);
  });

  test("partial fill stands down: smaller tool fills only one slot (cross-shift)", () => {
    const two = child({
      perimeter_mm: 206.17,
      notches: [
        { width_mm: 2, mouth_mm: 2, orig_mm: 22, bbox_mm: [34, 30, 36, 40] },
        { width_mm: 5, mouth_mm: 5, orig_mm: 25, bbox_mm: [60, 30, 65, 40] },
      ],
    });
    // EM3.175 fills the 2-wide slot only; the all-candidate
    // collapse does not bound that outline — today stands.
    expect(incr(two, small)).toBeCloseTo(31.753, 3);
  });

  test("rect filled child unmoved by the signed fields (rect admission first)", () => {
    // fillednotchrunclip §0 child: filled outline is its
    // bbox rectangle; a (hand-written) signed pair must not
    // displace the exact rect run model.
    const rect = {
      bbox_mm: [42, 40, 58, 60] as [number, number, number, number],
      perimeter_mm: 100,
      shrink: 8,
      start_mm: [58, 50] as [number, number],
      collapse_mm: 3.026,
      signed_shrink: 8.794,
      filled_collapse_mm: 8.226,
      notches: [
        {
          width_mm: 4,
          mouth_mm: 4,
          orig_mm: 32,
          bbox_mm: [48, 46, 52, 60] as [number, number, number, number],
        },
      ],
    };
    expect(incr(rect as ReturnType<typeof child>)).toBeCloseTo(2.486, 3);
  });
});
