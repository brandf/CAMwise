// v426anchorrawfallback (ringsnegshrink §4.4): the pocket
// exit-anchor fallback read raw loop_rings starts whenever
// pocketCuttingRings rejected the records — a shrink-bogus /
// perim-mismatched / malformed stored record still anchored
// entry/exit (NaN anchors, throws on missing notches / null
// records), while every other consumer priced the records as
// absent. Single-loop layers always took the raw path
// (pocketLoopRings' contours<=1 gate), so single-loop bogus
// fields were unvalidated too. Contract: the anchor reads
// only validated records (multi: pocketLoopRings set, cutting
// subset when nonempty; single: field-validated record);
// rejected records fall through to the centroid fallback,
// byte-identical to absent loop_rings. Genuine forms —
// including validated all-non-cutting multi-loop (tool too
// large, phantom anchor stands) — are unchanged.
//
// Run: bun test lib/pipeline/anchor_raw_fallback.test.ts
import { describe, test, expect } from "bun:test";
import {
  entryExit,
  makeEndmill,
  toolplanSettings,
  type AssignedEntry,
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
const SETTINGS = toolplanSettings(CFG);

function entry(est: Record<string, unknown>): AssignedEntry {
  return {
    layer: "L",
    operation: "pocket",
    tool: makeEndmill(6.35, SETTINGS),
    tool_id: "EM6.35",
    kind: "endmill",
    note: "",
    seconds: 100,
    allowance_mm: 0,
    overcut_mm_per_side: 0,
    depends_on_entry: null,
    _L: {
      layer: "L",
      operation: "pocket",
      start_depth: 0,
      cut_depth: 1,
      est: est as PlanInputLayer["est"],
    },
  };
}

const ring = (o: Record<string, unknown> = {}) => ({
  perim_mm: 100,
  shrink: 8,
  notches: [] as unknown[],
  collapse_mm: 15,
  start_mm: [0, 0],
  outward_mm: [-1, -1],
  offset_mm: [-1, -1],
  ...o,
});
const ring2 = (o: Record<string, unknown> = {}) =>
  ring({ start_mm: [100, 50], offset_mm: [1, 1], outward_mm: [1, 1], ...o });
const multi = (rings: unknown, extra: Record<string, unknown> = {}) => ({
  bbox_mm: [-10, -10, 110, 60],
  perimeter_mm: 200,
  loop_count: 2,
  shrink: 16,
  ...(rings === undefined ? {} : { loop_rings: rings }),
  ...extra,
});
const single = (r: unknown, extra: Record<string, unknown> = {}) => ({
  bbox_mm: [-10, -10, 50, 40],
  perimeter_mm: 100,
  loop_count: 1,
  shrink: 8,
  ...(r === undefined ? {} : { loop_rings: [r] }),
  ...extra,
});
const ABSENT_MULTI: { entry: [number, number]; exit: [number, number] } = {
  entry: [50, 25],
  exit: [50, 25],
};
const ABSENT_SINGLE: { entry: [number, number]; exit: [number, number] } = {
  entry: [20, 15],
  exit: [20, 15],
};
const noNotches = (r: Record<string, unknown>) => {
  const c = { ...r };
  delete c.notches;
  return c;
};

describe("pocket exit anchor reads validated loop_rings only", () => {
  test("controls: genuine multi/single, cutting subset, all-non-cutting, absent", () => {
    expect(entryExit(entry(multi([ring(), ring2()])))).toEqual({
      entry: [3.175, 3.175],
      exit: [89.205, 39.205],
    });
    expect(entryExit(entry(multi([ring({ collapse_mm: 1 }), ring2()])))).toEqual({
      entry: [96.825, 46.825],
      exit: [89.205, 39.205],
    });
    // Validated but no loop cuts: phantom anchor stands.
    expect(
      entryExit(entry(multi([ring({ collapse_mm: 1 }), ring2({ collapse_mm: 2 })]))),
    ).toEqual({ entry: [3.175, 3.175], exit: [96.825, 46.825] });
    expect(entryExit(entry(single(ring())))).toEqual({
      entry: [3.175, 3.175],
      exit: [10.795, 10.795],
    });
    expect(entryExit(entry(multi(undefined)))).toEqual(ABSENT_MULTI);
    expect(entryExit(entry(single(undefined)))).toEqual(ABSENT_SINGLE);
  });

  test("multi-loop rejected records anchor as absent, never NaN/throw", () => {
    const bogus: unknown[] = [
      [ring({ shrink: -8 }), ring2({ shrink: 24 })],
      [ring({ perim_mm: 10000 }), ring2()],
      [ring(), ring2({ collapse_mm: NaN })],
      [ring(), noNotches(ring2())],
      [ring({ start_mm: [NaN, 0] }), ring2()],
      [ring(), ring2(), ring2({ start_mm: [500, 500] })],
      [null, ring2()],
      [ring({ notches: [null] }), ring2()],
    ];
    for (const rings of bogus) {
      expect(entryExit(entry(multi(rings)))).toEqual(ABSENT_MULTI);
    }
  });

  test("single-loop bogus record anchors as absent, never NaN/throw", () => {
    const bogus: unknown[] = [
      ring({ shrink: -5 }),
      ring({ shrink: NaN }),
      ring({ collapse_mm: NaN }),
      ring({ collapse_mm: Infinity }),
      ring({ collapse_mm: -5 }),
      ring({ perim_mm: -100 }),
      ring({ perim_mm: NaN }),
      noNotches(ring()),
      ring({ notches: [null] }),
      ring({ start_mm: [Infinity, 0] }),
      null,
    ];
    for (const r of bogus) {
      expect(entryExit(entry(single(r)))).toEqual(ABSENT_SINGLE);
    }
  });

  test("cross-shift: repeat reads identical, genuine after bogus unmoved", () => {
    const bogus = entry(multi([ring({ shrink: -8 }), ring2({ shrink: 24 })]));
    expect(entryExit(bogus)).toEqual(entryExit(bogus));
    expect(entryExit(entry(multi([ring(), ring2()])))).toEqual({
      entry: [3.175, 3.175],
      exit: [89.205, 39.205],
    });
  });
});
