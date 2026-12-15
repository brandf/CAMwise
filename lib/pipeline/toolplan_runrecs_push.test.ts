// v426runrecspush (lastrowspread battery §4.2): the
// runRecs push(...pool) pair in estPocketFilled's
// startCorner rotation (toolplan.ts) spreads the
// surviving-interval run pool as call arguments —
// RangeError past ~700k records (probe: 600k ok,
// 700k/800k throw). runRecs is record-unbounded in
// principle (<= 4 edges x obstacles; ledges + valid
// islands), but a direct huge-pool RED is infeasible:
// the obstacles dedupe upstream is O(n^2)
// findIndex+join (keptpush §4.2), so >= 175k obstacles
// would be needed. M1 therefore pins exact-output
// controls on both rotation forms plus a source pin
// (keptpush/lastrowspread precedent); the fix is an
// inline iterative append at each site, byte-identical
// for every previously-returning input.
//
// Controls measured fresh on base 3b40854b (probe
// scratch, EM6.35): multi4 120x80 no-start/BL
// 562.6427770248014, BR/TL 564.4224188128125, TR =
// no-start; two-top 300x40 no-start 597.6444098791106,
// BR 600.9965719151778, TL 597.4348325644235, TR
// 600.9189700299302; same-edge band 60x40 (zero-main
// multi-gap form + start corner) no-start
// 139.64953824340907, BR 139.86286863022906, TL
// 138.60274451149766, TR 139.43191532673654. Hostile /
// non-corner starts price the no-start twin exactly.
//
// Run: bun test lib/pipeline/toolplan_runrecs_push.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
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

type Rect = [number, number, number, number];
function layer(
  W: number, H: number, ledges: Rect[], perim: number, area: number,
  start?: unknown,
): PlanInputLayer {
  const notches = ledges.map(([x0, y0, x1, y1]) => {
    const w = Math.min(x1 - x0, y1 - y0);
    return {
      width_mm: w, mouth_mm: w,
      orig_mm: 2 * Math.max(x1 - x0, y1 - y0) + w,
      bbox_mm: [x0, y0, x1, y1] as Rect,
    };
  });
  return {
    layer: "X", part: "P", operation: "pocket",
    start_depth: 0, cut_depth: 6,
    est: {
      area_mm2: area, perimeter_mm: perim,
      min_width_mm: Math.min(W, H), depth_mm: 6,
      bbox_mm: [0, 0, W, H], shrink: 8, loop_count: 1, notches,
      ...(start !== undefined
        ? {
            loop_rings: [{
              perim_mm: perim, shrink: 8, notches,
              collapse_mm: Math.min(W, H) / 2, start_mm: start,
            }],
          }
        : {}),
    },
  } as PlanInputLayer;
}

// multi4 120x80: 2x8 slots top/bottom at x=30/90.
const M4: Rect[] = [[29, 0, 31, 8], [89, 0, 91, 8], [29, 72, 31, 80], [89, 72, 91, 80]];
const m4 = (start?: unknown) => estPocket(layer(120, 80, M4, 464, 9536, start), tool, st);
// two-top 300x40: 2x4 slots at x=75/225.
const TT: Rect[] = [[74, 36, 76, 40], [224, 36, 226, 40]];
const tt = (start?: unknown) => estPocket(layer(300, 40, TT, 696, 11984, start), tool, st);
// same-edge zero-main band 60x40, ledges y[15,19].
function layerA(start?: unknown): PlanInputLayer {
  const notches = ([[5, 15, 15, 19], [25, 15, 35, 19], [45, 15, 55, 19]] as Rect[])
    .map((b) => ({ width_mm: 4, mouth_mm: 4, orig_mm: 12, bbox_mm: b }));
  return {
    layer: "X", part: "P", operation: "pocket",
    start_depth: 0, cut_depth: 6,
    est: {
      area_mm2: 2400, perimeter_mm: 224, min_width_mm: 40,
      depth_mm: 6, bbox_mm: [0, 0, 60, 40], shrink: 8,
      loop_count: 1, notches,
      ...(start !== undefined
        ? {
            loop_rings: [{
              perim_mm: 224, shrink: 8, notches,
              collapse_mm: 20, start_mm: start,
            }],
          }
        : {}),
    },
  } as PlanInputLayer;
}
const a = (start?: unknown) => estPocket(layerA(start), tool, st);

describe("runRecs rotation append (v426runrecspush)", () => {
  test("control: start-corner sort arm exact (multi4 / two-top)", () => {
    expect(m4()).toBeCloseTo(562.6427770248014, 6);
    expect(m4([0, 0])).toBe(m4());
    expect(m4([120, 0])).toBeCloseTo(564.4224188128125, 6);
    expect(m4([0, 80])).toBeCloseTo(564.4224188128125, 6);
    expect(m4([120, 80])).toBe(m4());
    expect(tt()).toBeCloseTo(597.6444098791106, 6);
    expect(tt([300, 0])).toBeCloseTo(600.9965719151778, 6);
    expect(tt([0, 40])).toBeCloseTo(597.4348325644235, 6);
    expect(tt([300, 40])).toBeCloseTo(600.9189700299302, 6);
  });

  test("control: same-edge band + start corner exact", () => {
    expect(a()).toBeCloseTo(139.64953824340907, 6);
    expect(a([0, 0])).toBe(a());
    expect(a([60, 0])).toBeCloseTo(139.86286863022906, 6);
    expect(a([0, 40])).toBeCloseTo(138.60274451149766, 6);
    expect(a([60, 40])).toBeCloseTo(139.43191532673654, 6);
  });

  test("hostile / non-corner starts price the no-start twin, cross-shift repeat", () => {
    for (const bad of [[NaN, 0], [Infinity, 0], [60, 0], "120,0", null]) {
      expect(m4(bad)).toBe(m4());
    }
    expect(a([NaN, NaN])).toBe(a());
    const first = m4([120, 0]);
    tt([300, 0]);
    a([60, 0]);
    expect(m4([120, 0])).toBe(first);
    expect(a([60, 0])).toBeCloseTo(139.86286863022906, 6);
  });

  test("source pin: no runRecs push-spread remains", () => {
    const src = readFileSync(new URL("./toolplan.ts", import.meta.url), "utf8");
    expect(src.includes("runRecs.push(...")).toBe(false);
  });
});
