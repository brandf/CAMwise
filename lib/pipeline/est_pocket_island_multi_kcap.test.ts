// v426islandmultikcap (aggsteinerkcap §4.2 residual): a
// multi-loop else layer WITH islands and without complete
// loop_rings prices pure MRR area/(feed*pitch) with no ring
// count — the island branch is single-contour and the
// aggregate Steiner cap stands down on island_count — so
// large fine-pitch island loops price rings past the
// generator's k201 truncation (pocketRings pushes k201 then
// breaks k>200: at most 202 rings/loop fly). Ledge filled
// multi-loop stays filed (filled-outline convexity is not
// provable from aggregate records).
//
// Clipped runs and island contours fly ramp+flat (~2x the
// ring sum), so the honest cap is 2x the aggregate Steiner
// march — all-line convex outers (corner angles all <= 180,
// at least 3 per loop, shrink == 2*sum cot(theta/2)) give
// total ring length at offset d at most max(perim-2*pi*d, 0)
// — plus 2x the island contour Steiner lengths. Island
// records must be complete and exact-shape (rect perim ==
// 2(w+h) or circle perim == pi*w) so the contour provably
// flies and the generator's forward-chord exception (only
// when the contour vanished) cannot fire. Inter-ring feed
// bounded as the aggregate cap; ramp hypot excess bounded
// per item slot. Fires only when cap + feed < mrrT:
// non-binding cells stay byte-identical. Entry plunge/rapid
// terms unchanged (aggregate-cap precedent).
//
// Measured on base 92adf0bd (probe
// ~/workspace/tmp-scratch/v426islandmultikcap/, EM1 toolR0.5
// pitch0.4 feed30 plunge10 stepdown3 depth3 gap5 unless
// noted; 2 squares side s, rect island side s/2 in each;
// flown = pocketRings closed/run lengths + island contours):
//   s=300: est 11333.173, flown cut 11240.419 (186 rings/loop,
//     island reached) — 2x bound 28956.647 does not bind.
//   s=1000: est 125269.840, flown cut 49749.006 (202 closed
//     rings/loop, truncation before the island), bound total
//     104915.067.
//   s=1500: est 281653.173, flown cut 76815.672, bound total
//     159048.400.
//   s=1000 depth6: est 250274.720, bound total 209565.174.
//   circle islands d500 in s=1000: est 134211.583, bound
//     total 104857.840.
//   bull BR6.35R2 pitch1.175 s=3000: est 383780.470, bound
//     total 314647.221.
// Controls byte-identical (no honest bound / bound does not
// bind): no angles, concave angles, shrink inconsistent,
// serpentine island perim (not exact-shape), islands absent,
// island_count mismatch, ledge notch present, complete
// loop_rings (puremrrkcap's form), bogus perimeter 100
// (isoperimetric), s=300. Bbox absent caps like the
// aggregate form (bound needs no bbox).
//
// Run: bun test lib/pipeline/est_pocket_island_multi_kcap.test.ts
import { describe, test, expect } from "bun:test";
import {
  estPocket,
  makeBullNosePlanTool,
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
const tool = { ...makeEndmill(1, st), feed_mm_s: 30, plunge_mm_s: 10, stepover_mm: 0.4, stepdown_mm: 3 };
const bull = { ...makeBullNosePlanTool(6.35, 2, st), feed_mm_s: 30, plunge_mm_s: 10 };

function layer(est: object, depth = 3): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: { depth_mm: depth, notches: [], start_mm: [0, 0], winding_ccw: true, ...est },
  } as PlanInputLayer;
}
function multiIsland(s: number, depth = 3, extra: object = {}): PlanInputLayer {
  const isl = (cx: number) => ({
    perim_mm: 2 * s,
    bbox_mm: [cx + s / 4, s / 4, cx + (3 * s) / 4, (3 * s) / 4],
    start_mm: [cx + s / 4, s / 2],
    outward_mm: [-1, 0],
  });
  return layer(
    {
      area_mm2: 2 * (s * s - (s / 2) * (s / 2)),
      perimeter_mm: 8 * s,
      min_width_mm: s / 4,
      bbox_mm: [0, 0, 2 * s + 100, s],
      shrink: 16,
      loop_count: 2,
      corner_angles_deg: [90, 90, 90, 90, 90, 90, 90, 90],
      island_count: 2,
      islands: [isl(0), isl(s + 100)],
      ...extra,
    },
    depth,
  );
}

describe("2x aggregate Steiner k201 cap for multi-loop island layers without loop_rings", () => {
  test("s=1000 / s=1500 / depth6 cap at the 2x bound, above flown", () => {
    const e = estPocket(multiIsland(1000), tool, st);
    expect(e).toBeGreaterThan(49749.006); // flown cut
    expect(e).toBeCloseTo(104915.067, 2);
    expect(estPocket(multiIsland(1500), tool, st)).toBeCloseTo(159048.400, 2);
    expect(estPocket(multiIsland(1000, 6), tool, st)).toBeCloseTo(209565.174, 2);
    // bbox absent: the bound needs no bbox
    expect(estPocket(multiIsland(1000, 3, { bbox_mm: undefined }), tool, st)).toBeCloseTo(104915.067, 2);
  });

  test("circle islands and bull pitch cap at the bound", () => {
    const circ = multiIsland(1000, 3, {
      area_mm2: 2 * (1000000 - Math.PI * 250 * 250),
      islands: [
        { perim_mm: Math.PI * 500, bbox_mm: [250, 250, 750, 750], start_mm: [250, 500], outward_mm: [-1, 0] },
        { perim_mm: Math.PI * 500, bbox_mm: [1350, 250, 1850, 750], start_mm: [1350, 500], outward_mm: [-1, 0] },
      ],
    });
    expect(estPocket(circ, tool, st)).toBeCloseTo(104857.840, 2);
    expect(estPocket(multiIsland(3000), bull, st)).toBeCloseTo(314647.221, 2);
  });

  test("no honest bound stands down byte-identical", () => {
    const base = 125269.84;
    expect(estPocket(multiIsland(1000, 3, { corner_angles_deg: undefined }), tool, st)).toBeCloseTo(base, 9);
    // concave angles (L loops, shrink 8 consistent): no convex proof
    const concave = multiIsland(1000, 3, {
      corner_angles_deg: [90, 90, 90, 90, 90, 270, 90, 90, 90, 90, 90, 270],
      shrink: 8,
    });
    expect(estPocket(concave, tool, st)).toBeCloseTo(125269.97333333334, 9);
    // shrink inconsistent with angles
    expect(estPocket(multiIsland(1000, 3, { shrink: 20 }), tool, st)).toBeCloseTo(125269.77333333333, 9);
    // serpentine island perim: not exact-shape, contour/chord unproven
    const serp = multiIsland(1000, 3, {
      islands: [
        { perim_mm: 9000, bbox_mm: [250, 250, 750, 750], start_mm: [250, 500], outward_mm: [-1, 0] },
        { perim_mm: 9000, bbox_mm: [1350, 250, 1850, 750], start_mm: [1350, 500], outward_mm: [-1, 0] },
      ],
    });
    expect(estPocket(serp, tool, st)).toBeCloseTo(base, 9);
    // islands absent / count mismatch: contour term unproven
    expect(estPocket(multiIsland(1000, 3, { islands: undefined }), tool, st)).toBeCloseTo(125268.12, 9);
    expect(estPocket(multiIsland(1000, 3, { island_count: 1 }), tool, st)).toBeCloseTo(125268.12, 9);
    // ledge notch present: filled form, stays filed
    const ledge = multiIsland(1000, 3, {
      notches: [{ width_mm: 0.8, mouth_mm: 0.8, orig_mm: 24, bbox_mm: [498, 990, 502, 1000] }],
    });
    expect(estPocket(ledge, tool, st)).toBeCloseTo(base, 9);
    // complete loop_rings: puremrrkcap's form, not this one
    const complete = multiIsland(1000, 3, {
      loop_rings: [
        { collapse_mm: 500, perim_mm: 4000, shrink: 8, start_mm: [0, 0], notches: [] },
        { collapse_mm: 500, perim_mm: 4000, shrink: 8, start_mm: [1100, 0], notches: [] },
      ],
    });
    expect(estPocket(complete, tool, st)).toBeCloseTo(125291.64, 9);
    // bogus perimeter: area breaks the isoperimetric bound
    expect(estPocket(multiIsland(1000, 3, { perimeter_mm: 100 }), tool, st)).toBeCloseTo(125006.50666666667, 9);
  });

  test("non-binding cell byte-identical; cross-shift repeat identical, unmutated", () => {
    expect(estPocket(multiIsland(300), tool, st)).toBeCloseTo(11333.173333333332, 9);
    const l = multiIsland(1000);
    const before = JSON.stringify(l);
    const a = estPocket(l, tool, st);
    expect(estPocket(l, tool, st)).toBe(a);
    expect(JSON.stringify(l)).toBe(before);
  });
});
