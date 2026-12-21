// v426outlinemultiloopcap M1 RED: multi-loop outer profile
// per-contour lead-in caps (outlinethread §4 residual).
// The generator caps EACH contour's level-0 lead-in against
// the neighbour outlines (buildProfile per contour, own part
// excluded); the planner prices contours * full ramp because
// est carries one anchor (start_mm/outward_mm, the first
// merged loop's) — per-contour caps are not derivable from
// it. This slice threads per-contour anchors
// (est.profile_anchors: [x, y, ux, uy] per outline loop,
// classifier-emitted, merge-concatenated, layout-translated,
// all-or-nothing like outline_segs) and prices the SUM of
// the per-contour caps in estProfile, the FIRST contour's
// cap in entryExit (its entry is the layer entry). Stored /
// old layers without the records price the full ramp,
// byte-identical; the bbox rect is never priced.
//
// Geometry (generator-probed, scratch probe.ts): P01 two
// circle loops c(25,20) r20 + c(25,80) r20, anchors east
// (45,20)/(45,80) u=+x, EM6.35 (toolR 3.175, rampLen 12.7,
// feed 30): contour starts (48.175,20)/(48.175,80). Neighbour
// P02 circle c(72,20) r15 (leftmost x=57) caps loop 1 at
// 57 - 3.175 - 48.175 = 5.650; loop 2 flies the full 12.700
// (generator notes "lead-in capped to 5.65 mm", approaches
// 53.825->48.175 and 60.875->48.175). Flown sum 18.350 vs
// priced full 25.400: over-price 7.050/30 = 0.235 s, and the
// entry anchor sits 7.050 mm too far east. FULL_MULTI is the
// fresh-measured full-ramp estProfile on base 919b377.
//
// Run: bun test lib/pipeline/outline_multiloop_cap.test.ts
import { describe, test, expect } from "bun:test";
import {
  estProfile,
  makeEndmill,
  planTools,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { mergeLayerEstimate } from "./classify.ts";
import { translateProfileAnchors } from "./stages.ts";
import type { LayerEstimate } from "../model/index.ts";

const st = toolplanSettings({
  feed_mm_s: 30,
  plunge_mm_s: 10,
  standard_endmills_in: [0.25],
  standard_endmills_mm: [],
  tabs: { enabled: false, count: 4, length_mm: 5, thickness_mm: 3 },
} as never);
const tool = makeEndmill(6.35, st);
const FULL_MULTI = 64.44011732789565; // capramp3d composed +0.031564 exact (2 contours)

type Rec = import("../model/index.ts").OutlineSegRecord;
type Anchor = [number, number, number, number];

function multiLayer(est: Record<string, unknown> = {}): PlanInputLayer {
  return {
    layer: "P01__PROFILE_THRU",
    operation: "profile",
    part: "P01",
    start_depth: 0,
    cut_depth: 10,
    est: {
      perimeter_mm: 251.327,
      depth_mm: 10,
      loop_count: 2,
      bbox_mm: [5, 0, 45, 100],
      start_mm: [45, 20],
      outward_mm: [1, 0],
      outline_segs: [[["C", 25, 20, 20]], [["C", 25, 80, 20]]] as Rec[][],
      profile_anchors: [
        [45, 20, 1, 0],
        [45, 80, 1, 0],
      ] as Anchor[],
      ...est,
    },
  } as PlanInputLayer;
}

function neighbour(loops: [number, number][] = [[72, 20]], est: Record<string, unknown> = {}): PlanInputLayer {
  return {
    layer: "P02__PROFILE_THRU",
    operation: "profile",
    part: "P02",
    start_depth: 0,
    cut_depth: 10,
    est: {
      perimeter_mm: 94.248 * loops.length,
      depth_mm: 10,
      loop_count: loops.length,
      bbox_mm: [57, 5, 87, 95],
      start_mm: [87, 20],
      outward_mm: [1, 0],
      outline_segs: loops.map(([cx, cy]) => [["C", cx, cy, 15]]) as Rec[][],
      profile_anchors: loops.map(([, cy]) => [87, cy, 1, 0]) as Anchor[],
      ...est,
    },
  } as PlanInputLayer;
}

// A drill on P02 east of both profiles: it runs first, so
// the jump INTO P01 prices P01's (capped) first entry anchor.
const drill = (): PlanInputLayer =>
  ({
    layer: "P02__DRILL_D3.00",
    operation: "drill",
    part: "P02",
    start_depth: 0,
    cut_depth: 10,
    centres: [[120, 20]],
    est: { hole_count: 1, hole_dia_mm: 3, depth_mm: 10, bbox_mm: [118, 18, 122, 22] },
  }) as PlanInputLayer;

function plan(layers: PlanInputLayer[], placed?: boolean) {
  const r = planTools(
    layers,
    st,
    { P01: 40, P02: 30 },
    { P01: 10, P02: 10 },
    { P01: 6.35, P02: 6.35 },
    placed === undefined ? undefined : { placed },
  );
  expect(r.error).toBeNull();
  return r.plans[0]!;
}
const p01Seconds = (p: ReturnType<typeof plan>) =>
  p.layers.find((l) => l.layer === "P01__PROFILE_THRU")!.seconds;

describe("multi-loop outer profile: per-contour lead-in caps", () => {
  test("estProfile prices the threaded cap SUM, not contours * one length", () => {
    // Threaded total 5.650 + 12.700 = 18.350.
    // capramp3d per contour over capped sum/2 = 9.175.
    expect(estProfile(multiLayer(), tool, st, 0, 0, 18.35)).toBeCloseTo(
      FULL_MULTI - (2 * Math.hypot(12.7, 3.5) - 2 * Math.hypot(9.175, 3.5)) / 30,
      9,
    );
    // No threaded total (stored/old layers): full ramp stands.
    expect(estProfile(multiLayer(), tool, st)).toBeCloseTo(FULL_MULTI, 9);
    // A bogus total clamps to [0, contours * rampLen].
    expect(estProfile(multiLayer(), tool, st, 0, 0, 999)).toBeCloseTo(FULL_MULTI, 9);
    expect(estProfile(multiLayer(), tool, st, 0, 0, -5)).toBeCloseTo(
      FULL_MULTI - (2 * Math.hypot(12.7, 3.5) - 2 * 3.5) / 30,
      9,
    );
  });

  test("planTools placed: per-contour caps price est + first entry together", () => {
    const placed = plan([drill(), multiLayer(), neighbour()], true);
    const unplaced = plan([drill(), multiLayer(), neighbour()], false);
    const gated = plan([drill(), multiLayer(), neighbour()]);
    // Layer price: caps 5.650 + 12.700 vs full 25.400 at feed 30.
    expect(p01Seconds(unplaced)).toBe(64.4);
    expect(p01Seconds(placed)).toBe(64.2);
    // Pre-layout gate: omitted opts = pre-plan, full ramp.
    expect(p01Seconds(gated)).toBe(64.4);
    expect(gated.travel_mm).toBe(unplaced.travel_mm);
    // Travel: drill exit (120,20) -> P01 first entry moves
    // 60.875 -> 53.825, jump +7.050 mm (0.1 mm rounding).
    expect((placed.travel_mm ?? 0) - (unplaced.travel_mm ?? 0)).toBeCloseTo(7.05, 0);
  });

  test("both contours capped: caps sum, neither dilutes the other", () => {
    // Neighbour loops east of both P01 loops: 5.650 + 5.650.
    const placed = plan([drill(), multiLayer(), neighbour([[72, 20], [72, 80]])], true);
    const unplaced = plan([drill(), multiLayer(), neighbour([[72, 20], [72, 80]])], false);
    expect(p01Seconds(unplaced)).toBe(64.4);
    // FULL_MULTI - 14.100/30 = 63.939 -> 63.9.
    expect(p01Seconds(placed)).toBe(64.0); // capramp3d composed +0.043, rounding
  });

  test("zero-cap contour: tangent neighbour prices 0 for that contour only", () => {
    // Neighbour c(66.35,20) r15: leftmost 51.350, cap
    // 51.350 - 3.175 - 48.175 = 0; loop 2 full. Sum 12.700.
    const placed = plan([drill(), multiLayer(), neighbour([[66.35, 20]])], true);
    // FULL_MULTI - 12.700/30 = 63.985 -> 64.0.
    expect(p01Seconds(placed)).toBe(64.0);
  });

  test("merge: anchors concatenate; a missing side drops the field", () => {
    const e0 = { profile_anchors: [[45, 20, 1, 0]] } as unknown as LayerEstimate;
    mergeLayerEstimate(e0, { profile_anchors: [[45, 80, 1, 0]] } as unknown as LayerEstimate);
    expect(
      (e0 as unknown as { profile_anchors?: Anchor[] }).profile_anchors,
    ).toEqual([
      [45, 20, 1, 0],
      [45, 80, 1, 0],
    ]);
    const partial = { profile_anchors: [[45, 20, 1, 0]] } as unknown as LayerEstimate;
    mergeLayerEstimate(partial, { area_mm2: 10 });
    expect(
      (partial as unknown as { profile_anchors?: unknown }).profile_anchors,
    ).toBeUndefined();
    const incomingOnly = { area_mm2: 10 } as LayerEstimate;
    mergeLayerEstimate(
      incomingOnly,
      { profile_anchors: [[45, 80, 1, 0]] } as unknown as LayerEstimate,
    );
    expect(
      (incomingOnly as unknown as { profile_anchors?: unknown }).profile_anchors,
    ).toBeUndefined();
  });

  test("layout translate: anchor points move, outward units stand", () => {
    expect(
      translateProfileAnchors(
        [
          [45, 20, 1, 0],
          [45.00049, 80, 0.707, 0.707],
        ],
        100.25,
        -5.5,
      ),
    ).toEqual([
      [145.25, 14.5, 1, 0],
      // Unrounded shift (profilepocketislandanchor3dp):
      // 45.00049 + 100.25 exact, not re-rounded to 3 dp.
      [145.25049, 74.5, 0.707, 0.707],
    ]);
  });

  // Hostile guards: every incomplete/bogus record set prices
  // the full ramp exactly as base (placed == unplaced).
  const hostile: [string, () => PlanInputLayer[]][] = [
    ["anchors absent (stored layer)", () => [drill(), multiLayer({ profile_anchors: undefined }), neighbour()]],
    ["anchors short of loop_count", () => [drill(), multiLayer({ profile_anchors: [[45, 20, 1, 0]] }), neighbour()]],
    ["anchors beyond loop_count", () => [drill(), multiLayer({ profile_anchors: [[45, 20, 1, 0], [45, 80, 1, 0], [45, 140, 1, 0]] }), neighbour()]],
    ["outline loops short of loop_count", () => [drill(), multiLayer({ outline_segs: [[["C", 25, 20, 20]]] }), neighbour()]],
    ["outline absent", () => [drill(), multiLayer({ outline_segs: undefined }), neighbour()]],
    ["first anchor disagrees with start_mm", () => [drill(), multiLayer({ profile_anchors: [[40, 20, 1, 0], [45, 80, 1, 0]] }), neighbour()]],
    ["bogus second anchor (NaN)", () => [drill(), multiLayer({ profile_anchors: [[45, 20, 1, 0], [Number.NaN, 80, 1, 0]] }), neighbour()]],
    ["zero outward on second anchor", () => [drill(), multiLayer({ profile_anchors: [[45, 20, 1, 0], [45, 80, 0, 0]] }), neighbour()]],
    ["non-integer loop_count", () => [drill(), multiLayer({ loop_count: 2.5 }), neighbour()]],
    ["unknown neighbour outline", () => [drill(), multiLayer(), neighbour([[72, 20]], { outline_segs: undefined })]],
  ];
  for (const [name, layers] of hostile) {
    test(`hostile ${name}: full ramp, never guessed`, () => {
      const placed = plan(layers(), true);
      const unplaced = plan(layers(), false);
      expect(p01Seconds(placed)).toBe(p01Seconds(unplaced));
      expect(placed.travel_mm).toBe(unplaced.travel_mm);
    });
  }
});
