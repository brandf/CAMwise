// v426partialfillcollapse (fillednonrectring §4.1): partial
// fill. A tool filling only SOME notches keeps the bbox
// march in estPocketFilled — the all-filled collapse does
// not describe the generator's subset-filled outline, so
// phantom rings price past the subset outline's collapse.
// Census first-hand on base fbc6db86 (probe
// ~/workspace/tmp-scratch/v426partialfillcollapse/probe.ts;
// EM feed30/plunge10/stepdown3/gap5, depth3, flown =
// generator envelope, classifier-true perim/shrink 3dp).
// Forms carry a 4-wide top slot + an 8-wide bottom slot;
// EM6.35 fills only the 4 (partial), EM9.53 fills both:
//   L-4+8       EM6.35 est 64.435 flown 12.945 ratio 4.977
//               rings flown 1, subset collapse 5.001
//               EM4.76 est 91.696 flown 25.974 ratio 3.530
//               EM9.53 est 35.622 flown 19.312 ratio 1.844
//               (all-filled collapse 10.001, 2 rings)
//   chamfer10-4+8 EM6.35 est 60.793 flown 40.129 1.515
//               rings flown 4, subset collapse 11.314
//   rect-4+8    EM6.35 est 64.553 flown 43.821 ratio 1.473
//               rings flown 4, subset collapse 13.001
// The bbox march prices 7 rings on every 60x40 EM6.35 form;
// the generator stops at the SUBSET-filled outline's
// collapse (offsetLoop null). Each notch joins the filled
// set at one diameter boundary b = max(width, mouth):
// inclusive when mouth > width (mouth <= dia fills),
// exclusive when width >= mouth (width < dia). So the
// classifier can emit per-boundary collapse steps
// loop_rings[].filled_collapse_steps_mm:
// [boundary_mm, inclusive01, collapse_mm] sorted, the
// collapse of the outline filled with exactly the notches
// whose boundary the tool diameter has crossed. The
// estimator caps rings at d < the applicable step's
// collapse, validated against the ledges (step boundary =
// max ledge boundary); absent/hostile/mismatched steps
// price as today. The last step is the all-filled
// collapse, so this subsumes fillednonrectring's
// filled_collapse_mm cap at the same price; a rect
// all-filled step at min/2 is a no-op.
// Five-job stored census: 2 notch layers, both kookabus
// (D18.80 two 1.6 divider ledges single-loop; D0.60 six
// notches, 11 loops), stored records carry no loop_rings
// — absent-field path, no stored exposure; fresh classify
// gains the field on notch layers only.
//
// Run: bun test lib/pipeline/partial_fill_collapse.test.ts
// Suite-debt re-pin (2026-12-20): filled nominal APPROACH rapid 10mm/50=0.200 (d1880clip 2fe1ecca, decision 0194b6c5 E3-netted); pins predate it, fresh-measured.
import { describe, test, expect } from "bun:test";
import {
  estPocket,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";
import {
  pocketFilledCollapseSteps,
  type ClassSeg,
} from "../geometry/segments.ts";
import { loopCollapseMm } from "../geometry/offset.ts";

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
const flat = makeEndmill(6.35, st);

type Notch = NonNullable<PlanInputLayer["est"]["notches"]>[number];
const slot4: Notch = {
  width_mm: 4, mouth_mm: 4, orig_mm: 24, bbox_mm: [13, 30, 17, 40],
};
const slot8: Notch = {
  width_mm: 8, mouth_mm: 8, orig_mm: 28, bbox_mm: [40, 0, 48, 10],
};

function filled(
  perim: number,
  shrink: number,
  notches: Notch[],
  steps?: unknown,
): PlanInputLayer {
  return {
    layer: "X", part: "P", operation: "pocket",
    start_depth: 0, cut_depth: 3,
    est: {
      area_mm2: 2000, perimeter_mm: perim, min_width_mm: 40,
      depth_mm: 3, bbox_mm: [0, 0, 60, 40], shrink, loop_count: 1,
      notches,
      ...(steps !== undefined
        ? {
            loop_rings: [{
              perim_mm: perim, shrink, notches,
              collapse_mm: 5.001,
              filled_collapse_steps_mm: steps as never,
            }],
          }
        : {}),
    },
  };
}
// L-4+8: steps at boundary 4 (subset collapse 5.001) and
// boundary 8 (all-filled collapse 10.001), both exclusive.
const lPartial = (steps?: unknown) =>
  filled(240, 8, [slot8, slot4], steps);
const L_STEPS = [[4, 0, 5.001], [8, 0, 10.001]];

describe("partial-fill collapse steps (v426partialfillcollapse)", () => {
  test("L-4+8 EM6.35: rings cap at subset collapse 5.001 (1 ring, flown 12.945)", () => {
    const est = estPocket(lPartial(L_STEPS), flat, st, null, 0, 0);
    expect(est).toBeCloseTo(13.066601, 6);
    expect(Math.abs(est / 12.945 - 1)).toBeLessThan(0.02);
  });

  test("chamfer10-4+8 EM6.35: cap 11.314 (4 rings, flown 40.129)", () => {
    const layer = filled(216.569, 6.627, [
      { width_mm: 8, mouth_mm: 8, orig_mm: 28, bbox_mm: [26, 0, 34, 10] },
      { width_mm: 4, mouth_mm: 4, orig_mm: 24, bbox_mm: [28, 30, 32, 40] },
    ], [[4, 0, 11.314], [8, 0, 17.072]]);
    const est = estPocket(layer, flat, st, null, 0, 0);
    expect(est).toBeCloseTo(40.198523, 6);
    expect(Math.abs(est / 40.129 - 1)).toBeLessThan(0.02);
  });

  test("rect-4+8 EM6.35: cap 13.001 (4 rings, flown 43.821)", () => {
    const layer = filled(240, 8, [
      { width_mm: 8, mouth_mm: 8, orig_mm: 28, bbox_mm: [26, 0, 34, 10] },
      { width_mm: 4, mouth_mm: 4, orig_mm: 24, bbox_mm: [28, 30, 32, 40] },
    ], [[4, 0, 13.001], [8, 0, 20.026]]);
    const est = estPocket(layer, flat, st, null, 0, 0);
    expect(est).toBeCloseTo(43.630869, 6);
    expect(Math.abs(est / 43.821 - 1)).toBeLessThan(0.02);
  });

  test("all-filled step caps at EM9.53 (2 rings, flown 19.312)", () => {
    const big = makeEndmill(9.53, st);
    const est = estPocket(lPartial(L_STEPS), big, st, null, 0, 0);
    // Residual +6.7% is ring-length/clip geometry at the
    // big tool, not count (2 rings both sides).
    expect(est).toBeCloseTo(20.805701, 6);
    expect(Math.abs(est / 19.312 - 1)).toBeLessThan(0.1);
  });

  test("absent steps price as today (stored records)", () => {
    expect(estPocket(lPartial(), flat, st, null, 0, 0))
      .toBeCloseTo(64.635, 3);
  });

  test("hostile steps price as today, never invent a cap", () => {
    const base = estPocket(lPartial(), flat, st, null, 0, 0);
    for (const steps of [
      "x", 42, null, [], [[4, 0, NaN]], [[4, 0, Infinity]],
      [[4, 0, -1]], [[4, 0, 0]], [[4, 0, 9999]],
      [[-4, 0, 5.001]], [[NaN, 0, 5.001]], [[4, 2, 5.001]],
      [[4, "0", 5.001]], [[4, 0]], [[4, 0, 5.001, 9]],
      [[8, 0, 10.001], [4, 0, 5.001]], // unsorted
      [[4, 0, 5.001], [4, 0, 6.001]], // duplicate boundary+flag
      Array.from({ length: 17 }, (_, i) => [i + 1, 0, 5.001]),
    ]) {
      expect(estPocket(lPartial(steps), flat, st, null, 0, 0))
        .toBeCloseTo(base, 9);
    }
  });

  test("step boundary mismatched to ledges is not this tool's cap", () => {
    // Only boundary-8 step recorded; EM6.35's ledges top out
    // at boundary 4, so the all-filled collapse must not cap.
    const base = estPocket(lPartial(), flat, st, null, 0, 0);
    expect(estPocket(lPartial([[8, 0, 10.001]]), flat, st, null, 0, 0))
      .toBeCloseTo(base, 9);
  });

  test("exclusive boundary: dia == width does not join the subset", () => {
    // Notches 4 and 6.35; EM6.35 fills only the 4, so the
    // boundary-4 step (5.001) caps, not boundary-6.35.
    const layer = filled(240, 8, [
      slot4,
      { width_mm: 6.35, mouth_mm: 6.35, orig_mm: 26.35, bbox_mm: [40, 0, 46.35, 10] },
    ], [[4, 0, 5.001], [6.35, 0, 10.001]]);
    const capped = estPocket(lPartial(L_STEPS), flat, st, null, 0, 0);
    expect(estPocket(layer, flat, st, null, 0, 0)).toBeCloseTo(capped, 6);
  });

  test("inclusive boundary: dia == mouth > width joins the subset", () => {
    // Slanted notch width 4 mouth 6 joins at dia 6 exactly;
    // EM6.00 fills it (and not the 8), cap 5.001 applies.
    const layer = filled(240, 8, [
      { width_mm: 4, mouth_mm: 6, orig_mm: 24, bbox_mm: [12, 30, 18, 40] },
      slot8,
    ], [[6, 1, 5.001], [8, 0, 10.001]]);
    const tool6 = makeEndmill(6, st);
    const est = estPocket(layer, tool6, st, null, 0, 0);
    const uncapped = estPocket(
      filled(240, 8, layer.est.notches!), tool6, st, null, 0, 0);
    expect(est).toBeLessThan(uncapped * 0.6);
  });

  test("classifier geometry: steps are the subset-outline collapses", () => {
    // L-4+8 outline: boundary-4 subset bridges only the
    // 4-slot (14 segs -> 10, collapse ceil 5.001);
    // boundary-8 bridges both (6 segs, collapse 10.001).
    const pts: [number, number][] = [
      [0, 0], [40, 0], [40, 10], [48, 10], [48, 0], [60, 0],
      [60, 20], [30, 20], [30, 40], [17, 40], [17, 30],
      [13, 30], [13, 40], [0, 40],
    ];
    const segs: ClassSeg[] = pts.map(([a, b], i) => {
      const [c, d] = pts[(i + 1) % pts.length]!;
      return { kind: "line", p1: { x: a, y: b }, p2: { x: c, y: d } };
    });
    const poly = pts.map(([x, y]) => ({ x, y }));
    const steps = pocketFilledCollapseSteps(segs, poly);
    expect(steps.map((s) => [s.boundary_mm, s.inclusive, s.segs.length]))
      .toEqual([[4, 0, 10], [8, 0, 6]]);
    const collapses = steps.map((s) => {
      const fpoly = s.segs.map((sg) => (sg.kind === "line" ? sg.p1 : { x: 0, y: 0 }));
      const c = loopCollapseMm(
        { layer: "", segs: s.segs as never, closed: true }, fpoly);
      return Math.ceil(c * 1000) / 1000;
    });
    expect(collapses[0]).toBeCloseTo(5.001, 9);
    expect(collapses[1]).toBeCloseTo(10.001, 9);
  });

  test("composition: all-filled filled_collapse_mm alone caps the all-ledge case", () => {
    // v426fillednonrectring's record (awaiting stack) is
    // the last step's collapse; with steps absent it caps
    // EM9.53 at the same price, and never caps partial
    // EM6.35.
    const layer = lPartial();
    layer.est.loop_rings = [{
      perim_mm: 240, shrink: 8, notches: [slot8, slot4],
      collapse_mm: 5.001,
      filled_collapse_mm: 10.001,
    } as never];
    expect(estPocket(layer, makeEndmill(9.53, st), st, null, 0, 0))
      .toBeCloseTo(20.805701, 6);
    expect(estPocket(layer, flat, st, null, 0, 0)).toBeCloseTo(64.635, 3);
  });

  test("cross-shift: pre-fix record (no steps) then post-fix record re-price deterministically", () => {
    const pre = estPocket(lPartial(), flat, st, null, 0, 0);
    const a = estPocket(lPartial(L_STEPS), flat, st, null, 0, 0);
    const b = estPocket(lPartial(L_STEPS), flat, st, null, 0, 0);
    expect(a).toBe(b);
    expect(a).toBeLessThan(pre);
    expect(Math.abs(a / 12.945 - 1)).toBeLessThan(0.25);
  });
});
