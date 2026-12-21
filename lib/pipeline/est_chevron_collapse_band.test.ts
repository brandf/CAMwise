// Chevron collapse band, estimator side (v426chevroncollapseband).
// A chevron loop (perim 134.164, shrink 15) as the second loop of
// a multi-loop pocket, EM18 (wallOff 9, inside the band
// (8.957, 9.271]): with the single-offset collapse record 8.957
// the skip test (collapse_mm > genWallOff) prices no entry for
// the loop, while the trimming lobe at d=9 (area 0.387) is a
// real ring the stacked generator flies (genringstopspike lobe
// march, READY). Fresh collapse emission must price it:
// +15.227 s at depth 8 (entry per level x3 + approach; ring
// length model perim-shrink*d is clamped at 0 in the band).
// Stored records are NOT rewritten: a stored 8.957 record prices
// byte-identically until the job is reclassified (standing rule,
// acutemiterloop §4.1 same exposure). Outside the band
// (EM12.7 wall 6.35, EM6.35 wall 3.175) the price is unmoved.
// Suite-debt re-pin: elsemultiloopmarch 3ebc10bd sole mover
// (probe parent = old pins exact, mover = HEAD exact;
// per-loop else ring march from collapse_mm, flown census
// in that commit). Stored == collapse-0 skip exact, fresh
// band ring +22.993, outside-band fresh == stored exact.
//
// Run: bun test lib/pipeline/est_chevron_collapse_band.test.ts
import { describe, expect, test } from "bun:test";
import { estPocket, makeEndmill, toolplanSettings } from "./toolplan.ts";
import { loopCollapseMm } from "../geometry/offset.ts";
import { loopPoints, type Loop } from "../geometry/loops.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  feed_mm_s: null, finish_allowance_mm: 0.5, finish_corners: true,
  max_corner_radius_mm: null, max_plans: 3, plunge_mm_s: null,
  spindle_rpm: 20000, standard_endmills_in: [0.25],
  standard_endmills_mm: [1], stepdown_mm: 3, stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6, max_endmill_floor_mm: 6.35,
} as ToolplanConfig;
const st = toolplanSettings(CFG);
(st as unknown as { _part_z_top: object })._part_z_top = {};

function layer(collapseMm: number) {
  return {
    layer: "POCKET_D8.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8,
    est: {
      area_mm2: 6900, perimeter_mm: 454.164, shrink: 23, loop_count: 2,
      bbox_mm: [0, 0, 110, 80], depth_mm: 8, notches: [],
      loop_rings: [
        { perim_mm: 320, shrink: 8, notches: [], collapse_mm: 40, start_mm: [0, 0] },
        { perim_mm: 134.164, shrink: 15, notches: [], collapse_mm: collapseMm, start_mm: [100, 0] },
      ],
    },
  } as Parameters<typeof estPocket>[0];
}

const CHEV: Loop = {
  layer: "", closed: true,
  segs: ([[40, 20], [0, 40], [10, 20], [0, 0]] as [number, number][]).map(([x, y], i, a) => {
    const q = a[(i + 1) % a.length]!;
    return { kind: "line" as const, p1: { x, y }, p2: { x: q[0], y: q[1] } };
  }),
};
const freshCollapse = () =>
  Math.ceil(loopCollapseMm(CHEV, loopPoints(CHEV)) * 1000) / 1000;

describe("chevron collapse band estimator", () => {
  test("fresh emission prices the band ring at EM18", () => {
    const tool = makeEndmill(18, st);
    const stored = estPocket(layer(8.957), tool, st, null, 0);
    const fresh = estPocket(layer(freshCollapse()), tool, st, null, 0);
    expect(fresh - stored).toBeCloseTo(22.993, 2);
  });

  test("stored record byte-identical; outside band unmoved", () => {
    const tool18 = makeEndmill(18, st);
    expect(estPocket(layer(8.957), tool18, st, null, 0)).toBeCloseTo(81.188, 3);
    for (const dia of [12.7, 6.35]) {
      const tool = makeEndmill(dia, st);
      expect(estPocket(layer(freshCollapse()), tool, st, null, 0))
        .toBe(estPocket(layer(8.957), tool, st, null, 0));
    }
    // Cross-shift: re-emission is deterministic.
    expect(freshCollapse()).toBe(freshCollapse());
  });
});
