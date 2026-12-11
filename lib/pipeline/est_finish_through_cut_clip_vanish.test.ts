// Through-cut clip composition decision pins
// (vanishislandcompose §4.2, v426throughcutclipvanish).
//
// Census (battery_v426throughcutclipvanish_2026-12-10.log §0,
// base fbc6db86, EM6.35 feed 30 plunge 10 depth 8): the
// attributed clip early return in estFinish is pocket-only,
// so the G form (vanishing loop0 collapse 3.0 + wide-gap
// island, clip-proven loop1 wall_gap 5, clean loop2) prices
// 14.975389 as a through-cut vs clean-only 2.772566. The
// delta is exactly the clip loop + its island priced whole
// on the fallthrough (clip-alone through 12.202823; pocket
// clip-alone 0 under the proven clip). The vanishing loop
// and its island already drop on the through fallthrough
// (vanish-alone through 0; G without the vanishing island
// reads the same 14.975389).
//
// Decision: no through-cut clip return. (1) No producer:
// classify's THROUGH_CUT est carries no islands, no
// island_count, no bbox_mm, and loop_rings without bbox_mm
// (classify.ts through-cut block), so a clip proof could
// never engage on a classifier record — the classifier-
// shaped G below (islands/bbox stripped) prices the same
// 14.975389. Stored census: 5 THROUGH_CUT layers across
// the five bench jobs, 0 islands / 0 loop_rings. (2) No
// flown clip to mirror: the clip skip is buildPocket
// finish behaviour (finish_clipped_by_island); buildProfile
// has no island handling and no clip skip — a through
// annulus's outer and inner wires each fly their offset
// contour, so zeroing the clip loop would under-price a
// flown contour if a profile finish is ever priced here.
// (3) No live call: the planner calls estFinish only for
// pocket finishes (finishVariant + bull-nose pair).
// Widening the pocket gate to isThroughCut would also
// import the pocket early return's vanishing-main
// resurrection on this base (pocket G 18.044201 > through
// G) until vanishislandcompose lands. The fallthrough
// price is therefore the bound: vanishing drops, clip +
// clean price whole — over-price bounded by the clip loop
// + island contours and entries, never a false zero.
//
// Revisit only if classify starts emitting islands on
// THROUGH_CUT *and* buildProfile gains an island clip
// skip; then the pocket proof transfers whole.
//
// Run: bun test lib/pipeline/est_finish_through_cut_clip_vanish.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFinish,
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
const tool = makeEndmill(6.35, st); // feed 30, plunge 10

type B = [number, number, number, number];
const island = (p: number, b: B, x: object = {}) => ({
  perim_mm: p, bbox_mm: b,
  start_mm: [b[2], (b[1] + b[3]) / 2] as [number, number],
  outward_mm: [1, 0] as [number, number], ...x,
});
const ring = (p: number, s: number, c: number, b?: B) => ({
  perim_mm: p, shrink: s, notches: [] as never[], collapse_mm: c,
  ...(b ? { bbox_mm: b } : {}),
});
// G: vanishing loop0 (collapse 3.0 <= toolR 3.175) + island,
// clip-proven loop1 (wall_gap 5 < dia - 0.01) + island,
// clean loop2.
const G = {
  perimeter_mm: 480.496, depth_mm: 8, loop_count: 3, shrink: 22.283,
  bbox_mm: [0, 0, 320, 80] as B,
  loop_rings: [
    ring(240, 8, 3, [0, 0, 60, 60]),
    ring(188.496, 6.283, 30, [90, 20, 150, 80]),
    ring(52, 8, 30, [260, 20, 280, 80]),
  ],
  island_count: 2,
  islands: [
    island(40, [25, 25, 35, 35], { loop_index: 0, wall_gap_mm: 25 }),
    island(62.832, [95, 40, 115, 60], { loop_index: 1, wall_gap_mm: 5 }),
  ],
};
const clean = {
  perimeter_mm: 52, depth_mm: 8, loop_count: 1, shrink: 8,
  bbox_mm: [260, 20, 280, 80] as B,
  loop_rings: [ring(52, 8, 30, [260, 20, 280, 80])],
  island_count: 0, islands: [] as never[],
};
const clipAlone = {
  perimeter_mm: 188.496, depth_mm: 8, loop_count: 1, shrink: 6.283,
  bbox_mm: [90, 20, 150, 80] as B,
  loop_rings: [ring(188.496, 6.283, 30, [90, 20, 150, 80])],
  island_count: 1,
  islands: [island(62.832, [95, 40, 115, 60], { loop_index: 0, wall_gap_mm: 5 })],
};
const vanishAlone = {
  perimeter_mm: 240, depth_mm: 8, loop_count: 1, shrink: 8,
  bbox_mm: [0, 0, 60, 60] as B,
  loop_rings: [ring(240, 8, 3, [0, 0, 60, 60])],
  island_count: 1,
  islands: [island(40, [25, 25, 35, 35], { loop_index: 0, wall_gap_mm: 25 })],
};
const layer = (
  name: string, operation: PlanInputLayer["operation"], est: unknown,
): PlanInputLayer =>
  ({ layer: name, operation, part: "P01", start_depth: 0, cut_depth: 8, floor_z: 0, est } as PlanInputLayer);
const through = (est: unknown) => layer("THROUGH_CUT", "profile", est);
const pocket = (est: unknown) => layer("POCKET_D8.00", "pocket", est);

describe("estFinish through-cut clip composition (decision pins)", () => {
  test("G through 14.975389 = clean 2.772566 + clip-alone through 12.202823", () => {
    expect(estFinish(through(G), tool, st, [])).toBeCloseTo(14.975389, 6);
    expect(estFinish(through(clean), tool, st, [])).toBeCloseTo(2.772566, 6);
    expect(estFinish(pocket(clean), tool, st, [])).toBeCloseTo(2.772566, 6);
    expect(estFinish(through(clipAlone), tool, st, [])).toBeCloseTo(12.202823, 6);
    // The pocket clip proof itself is untouched: clip-alone
    // pocket prices 0 under the proven clip.
    expect(estFinish(pocket(clipAlone), tool, st, [])).toBe(0);
  });

  test("vanishing loop + island already drop on the through fallthrough", () => {
    expect(estFinish(through(vanishAlone), tool, st, [])).toBe(0);
    const noVanishIsland = { ...G, island_count: 1, islands: [G.islands[1]] };
    expect(estFinish(through(noVanishIsland), tool, st, [])).toBeCloseTo(14.975389, 6);
    for (const c of [0, 3.175]) {
      const g = { ...G, loop_rings: [ring(240, 8, c, [0, 0, 60, 60]), G.loop_rings[1]!, G.loop_rings[2]!] };
      expect(estFinish(through(g), tool, st, [])).toBeCloseTo(14.975389, 6);
    }
  });

  test("collapse past toolR / hostile collapse prices every loop (30.247024)", () => {
    for (const c of [3.176, -1, NaN, Infinity, 9999, 30]) {
      const g = { ...G, loop_rings: [ring(240, 8, c, [0, 0, 60, 60]), G.loop_rings[1]!, G.loop_rings[2]!] };
      expect(estFinish(through(g), tool, st, [])).toBeCloseTo(30.247024, 6);
    }
  });

  test("classifier-shaped through record (no islands/bbox) prices the same — gate widening would be dead", () => {
    const cls = {
      perimeter_mm: 480.496, depth_mm: 8, loop_count: 3, shrink: 22.283,
      loop_rings: [ring(240, 8, 3), ring(188.496, 6.283, 30), ring(52, 8, 30)],
    };
    expect(estFinish(through(cls), tool, st, [])).toBeCloseTo(14.975389, 6);
  });

  test("wall_gap values are never read on the through form (hostile included)", () => {
    for (const wg of [NaN, -1, 0, 0.005, 2, 5, 6.34, 9999]) {
      const g = {
        ...G,
        islands: [G.islands[0]!, island(62.832, [95, 40, 115, 60], { loop_index: 1, wall_gap_mm: wg })],
      };
      expect(estFinish(through(g), tool, st, [])).toBeCloseTo(14.975389, 6);
    }
  });

  test("hostile descriptor forms stay bounded at the fallthrough price", () => {
    expect(estFinish(through({ ...G, islands: "x" }), tool, st, [])).toBeCloseTo(14.975389, 6);
    expect(estFinish(through({ ...G, islands: [null, null] }), tool, st, [])).toBeCloseTo(14.975389, 6);
    expect(
      estFinish(through({ ...G, child_outers: [null, { perimeter_mm: NaN }] }), tool, st, []),
    ).toBeCloseTo(14.975389, 6);
    const nanPerim = estFinish(through({ ...G, perimeter_mm: NaN }), tool, st, []);
    expect(Number.isFinite(nanPerim)).toBe(true);
  });

  test("outer profile G unchanged 38.926887 (no vanish/clip drop outward)", () => {
    expect(estFinish(layer("PROFILE_THRU", "profile", G), tool, st, [])).toBeCloseTo(38.926887, 6);
  });

  test("cross-shift: same record re-priced across operation/siblings, unmutated, repeat-identical", () => {
    const rec = JSON.parse(JSON.stringify(clipAlone)) as typeof clipAlone;
    const before = JSON.stringify(rec);
    expect(estFinish(pocket(rec), tool, st, [])).toBe(0);
    expect(estFinish(through(rec), tool, st, [])).toBeCloseTo(12.202823, 6);
    // Unknown siblings change nothing on the through form
    // (no step-edge guard is ever consulted there).
    expect(estFinish(through(rec), tool, st)).toBeCloseTo(12.202823, 6);
    expect(estFinish(through(G), tool, st)).toBeCloseTo(14.975389, 6);
    expect(estFinish(through(rec), tool, st, [])).toBeCloseTo(12.202823, 6);
    expect(estFinish(pocket(rec), tool, st, [])).toBe(0);
    expect(JSON.stringify(rec)).toBe(before);
  });
});
