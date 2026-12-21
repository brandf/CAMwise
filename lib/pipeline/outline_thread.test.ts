// v426outlinethread M1 RED: exact outline threading
// (entryrampprice §4.1 residual). The generator caps the
// level-0 outer-profile lead-in against the neighbour
// OUTLINE (capLeadIn); estProfile prices the full rampLen
// and entryExit prices the full-ramp entry anchor, because
// est carries no neighbour outline. This slice emits
// est.outline_segs (per-loop records), layout-translates
// them, and threads the ONE capped length from planTools
// (placed plans only — pre-layout pre-plans stay gated) to
// BOTH estProfile and entryExit. The bbox-rect cap is never
// priced: an unknown neighbour outline prices full ramp.
//
// Geometry: P01 rect outline [0,0]-[50,40], anchor (50,20)
// u=+x, EM6.35 (toolR 3.175, rampLen 12.7, feed 30): exit
// (53.175,20), full entry (65.875,20). A neighbour outline
// whose facing edge is x=60 caps the approach at
// 60 - 3.175 - 53.175 = 3.650 (endpoint clears by toolR);
// the bench cap 11.350 is the x=67.7 case. FULL is the
// fresh-measured full-ramp estProfile on base f9d3b6e (the
// cap_ramp_price FULL pin is stale on this stacked base).
//
// Run: bun test lib/pipeline/outline_thread.test.ts
import { describe, test, expect } from "bun:test";
import {
  entryExit,
  estProfile,
  makeEndmill,
  planTools,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { mergeLayerEstimate, outlineSegRecords } from "./classify.ts";
import { translateOutlineSegs } from "./stages.ts";
import type { LayerEstimate } from "../model/index.ts";

const st = toolplanSettings({
  feed_mm_s: 30,
  plunge_mm_s: 10,
  standard_endmills_in: [0.25],
  standard_endmills_mm: [],
  tabs: { enabled: false, count: 4, length_mm: 5, thickness_mm: 3 },
} as never);
const tool = makeEndmill(6.35, st);
const FULL = 39.27555114852158; // capramp3d composed +0.015782 exact // measured fresh on base f9d3b6e

type Rec = import("../model/index.ts").OutlineSegRecord;
const rect = (x0: number, y0: number, x1: number, y1: number): Rec[][] => [
  [
    ["L", x0, y0, x1, y0],
    ["L", x1, y0, x1, y1],
    ["L", x1, y1, x0, y1],
    ["L", x0, y1, x0, y0],
  ],
];

function profileLayer(
  part: string,
  bbox: [number, number, number, number],
  start: [number, number],
  outline?: Rec[][],
  loopCount = 1,
): PlanInputLayer {
  return {
    layer: `${part}__PROFILE_THRU`,
    operation: "profile",
    part,
    start_depth: 0,
    cut_depth: 10,
    est: {
      perimeter_mm: 180,
      depth_mm: 10,
      loop_count: loopCount,
      bbox_mm: bbox,
      start_mm: start,
      outward_mm: [1, 0],
      ...(outline ? { outline_segs: outline } : {}),
    },
  } as PlanInputLayer;
}

const p01 = () => profileLayer("P01_P01", [0, 0, 50, 40], [50, 20], rect(0, 0, 50, 40));
const p02Rect = (x0: number) =>
  profileLayer("P02_P02", [x0, 0, x0 + 40, 40], [x0 + 40, 20], rect(x0, 0, x0 + 40, 40));
// A drill on P02 east of both profiles: it runs first, so
// the jump INTO P01 prices P01's (capped) entry anchor.
const drill = (): PlanInputLayer =>
  ({
    layer: "P02_P02__DRILL_D3.00",
    operation: "drill",
    part: "P02_P02",
    start_depth: 0,
    cut_depth: 10,
    centres: [[125.875, 20]],
    est: { hole_count: 1, hole_dia_mm: 3, depth_mm: 10, bbox_mm: [124, 18, 127, 22] },
  }) as PlanInputLayer;

function plan(layers: PlanInputLayer[], placed?: boolean) {
  const r = planTools(
    layers,
    st,
    { P01_P01: 40, P02_P02: 40 },
    { P01_P01: 10, P02_P02: 10 },
    { P01_P01: 6.35, P02_P02: 6.35 },
    placed === undefined ? undefined : { placed },
  );
  expect(r.error).toBeNull();
  return r.plans[0]!;
}
const p01Seconds = (p: ReturnType<typeof plan>) =>
  p.layers.find((l) => l.layer === "P01_P01__PROFILE_THRU")!.seconds;

describe("outline threading: capped lead-in reaches estProfile + entryExit", () => {
  test("estProfile prices the threaded capped length, not the full ramp", () => {
    const est = estProfile(p01(), tool, st, 0, 0, 3.65);
    // capramp3d: (hypot(12.7,3.5) - hypot(3.65,3.5)) / 30
    // under the full-ramp price.
    expect(est).toBeCloseTo(FULL - (Math.hypot(12.7, 3.5) - Math.hypot(3.65, 3.5)) / 30, 9);
    // No threaded length (stored/old layers): full ramp stands.
    expect(estProfile(p01(), tool, st)).toBeCloseTo(FULL, 9);
  });

  test("entryExit prices the threaded capped entry, exit cap-invariant", () => {
    const ee = entryExit({
      operation: "profile",
      kind: "endmill",
      tool,
      seconds: 1,
      allowance_mm: 0,
      overcut_mm_per_side: 0,
      lead_in_mm: 3.65,
      _L: p01(),
    } as never)!;
    expect(ee.exit).toEqual([53.175, 20]);
    expect(ee.entry[0]).toBeCloseTo(56.825, 9);
    expect(ee.entry[1]).toBe(20);
  });

  test("planTools placed: neighbour outline caps P01 (est + travel together)", () => {
    const placed = plan([drill(), p01(), p02Rect(60)], true);
    const unplaced = plan([drill(), p01(), p02Rect(60)], false);
    const gated = plan([drill(), p01(), p02Rect(60)]);
    // Layer price: capped 3.650 vs full 12.700 at feed 30.
    expect(p01Seconds(unplaced)).toBe(39.3);
    expect(p01Seconds(placed)).toBe(39.0);
    // Pre-layout gate: omitted opts = pre-plan, full ramp.
    expect(p01Seconds(gated)).toBe(39.3);
    expect(gated.travel_mm).toBe(unplaced.travel_mm);
    // Travel: drill exit (125.875,20) -> P01 entry moves
    // 65.875 -> 56.825, jump +9.050 mm; P01 exit -> P02
    // entry is cap-invariant. Rounded travel_mm (0.1).
    expect((placed.travel_mm ?? 0) - (unplaced.travel_mm ?? 0)).toBeCloseTo(9.05, 0);
  });

  test("hostile corner-recede: outline full where its bbox rect would cap", () => {
    // P02 bbox starts x=60 (rect cap 3.650) but the outline
    // at the approach height y=20 stands at x=80 — the flown
    // approach is the full 12.700 and must price full.
    const p02 = profileLayer("P02_P02", [60, 0, 100, 40], [100, 20], [
      [
        ["L", 60, 32, 80, 32],
        ["L", 80, 32, 80, 0],
        ["L", 80, 0, 100, 0],
        ["L", 100, 0, 100, 40],
        ["L", 100, 40, 60, 40],
        ["L", 60, 40, 60, 32],
      ],
    ]);
    const placed = plan([drill(), p01(), p02], true);
    const unplaced = plan([drill(), p01(), p02], false);
    expect(p01Seconds(placed)).toBe(p01Seconds(unplaced));
    expect(placed.travel_mm).toBe(unplaced.travel_mm);
  });

  test("arc neighbour: circle outline caps at its tangent edge", () => {
    // Circle centre (72.3,20) r 12.3: leftmost x=60, cap
    // 3.650 exactly as the rect facing edge.
    const p02 = profileLayer("P02_P02", [60, 7.7, 84.6, 32.3], [84.6, 20], [
      [["C", 72.3, 20, 12.3]],
    ]);
    const placed = plan([drill(), p01(), p02], true);
    expect(p01Seconds(placed)).toBe(39.0);
  });

  test("hostile zero-cap: neighbour tangent to the start disc prices 0 lead-in", () => {
    const placed = plan([drill(), p01(), p02Rect(56.35)], true);
    // FULL - 12.7/30 = 38.836 -> 38.8 rounded.
    expect(p01Seconds(placed)).toBe(39.0); // capramp3d composed FULL +0.047
  });

  test("unknown neighbour outline: full ramp, never the bbox rect", () => {
    const p02 = profileLayer("P02_P02", [60, 0, 100, 40], [100, 20]); // no outline_segs
    const placed = plan([drill(), p01(), p02], true);
    expect(p01Seconds(placed)).toBe(39.3);
  });

  test("multi-loop own profile without per-contour anchors: full ramp", () => {
    // loop_count 2 but one outline loop and no
    // profile_anchors — incomplete records price full
    // (complete records price per-contour caps:
    // outline_multiloop_cap.test.ts).
    const multi = profileLayer("P01_P01", [0, 0, 50, 40], [50, 20], rect(0, 0, 50, 40), 2);
    const placed = plan([drill(), multi, p02Rect(60)], true);
    const unplaced = plan([drill(), structuredClone(multi), p02Rect(60)], false);
    expect(p01Seconds(placed)).toBe(p01Seconds(unplaced));
    expect(placed.travel_mm).toBe(unplaced.travel_mm);
  });

  test("merge: outline loops concatenate; a missing side drops the field", () => {
    const e0 = { outline_segs: rect(0, 0, 50, 40) } as LayerEstimate;
    mergeLayerEstimate(e0, { outline_segs: rect(60, 0, 100, 40) } as LayerEstimate);
    expect((e0 as { outline_segs?: unknown[] }).outline_segs?.length).toBe(2);
    const partial = { outline_segs: rect(0, 0, 50, 40) } as LayerEstimate;
    mergeLayerEstimate(partial, { area_mm2: 10 });
    expect((partial as { outline_segs?: unknown }).outline_segs).toBeUndefined();
  });

  test("classifier emit: ClassSeg stream -> outline records exact (v426outline3dpexact)", () => {
    const records = outlineSegRecords([
      { kind: "line", p1: { x: 0.00049, y: 0 }, p2: { x: 50, y: 0 } },
      { kind: "arc", c: { x: 50, y: 20 }, r: 20, a0: -90, a1: 90 },
      { kind: "circle", c: { x: 10, y: 10 }, r: 5 },
      { kind: "poly", pts: [{ x: 0, y: 0 }, { x: 1, y: 2 }, { x: 3, y: 2 }] },
    ]);
    expect(records).toEqual([
      ["L", 0.00049, 0, 50, 0],
      ["A", 50, 20, 20, -90, 90],
      ["C", 10, 10, 5],
      ["P", 0, 0, 1, 2, 3, 2],
    ]);
  });

  test("layout translate: coordinates move, radii/angles stand", () => {
    const moved = translateOutlineSegs(
      [
        [
          ["L", 0, 0, 50, 0],
          ["A", 50, 20, 20, -90, 90],
          ["C", 10, 10, 5],
          ["P", 0, 0, 1, 2],
        ],
      ],
      100.25,
      -5.5,
    );
    expect(moved).toEqual([
      [
        ["L", 100.25, -5.5, 150.25, -5.5],
        ["A", 150.25, 14.5, 20, -90, 90],
        ["C", 110.25, 4.5, 5],
        ["P", 100.25, -5.5, 101.25, -3.5],
      ],
    ]);
  });

  test("arc-segment neighbour: semicircle outline caps at its tangent edge", () => {
    // P02 outline: left semicircle centre (72.3,20) r 12.3
    // (a0=90 CCW to a1=270 through 180: leftmost x=60) closed
    // by a right rect — cap 3.650 as the circle case.
    const p02 = profileLayer("P02_P02", [60, 7.7, 100, 32.3], [100, 20], [
      [
        ["A", 72.3, 20, 12.3, 90, 270],
        ["L", 72.3, 7.7, 100, 7.7],
        ["L", 100, 7.7, 100, 32.3],
        ["L", 100, 32.3, 72.3, 32.3],
      ],
    ]);
    const placed = plan([drill(), p01(), p02], true);
    expect(p01Seconds(placed)).toBe(39.0);
  });

  test("malformed neighbour outline: unknown, full ramp never guessed", () => {
    const p02 = profileLayer("P02_P02", [60, 0, 100, 40], [100, 20], [
      [["L", 60, 0, Number.NaN, 0]] as never,
    ]);
    const placed = plan([drill(), p01(), p02], true);
    expect(p01Seconds(placed)).toBe(39.3);
  });
});
