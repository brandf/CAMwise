// v426ramphoriz (capramp3d §4.3): pocket/bore/facing ramp terms
// still priced horizontal. Generator audit (toolpaths.ts):
// - Pocket first ring: contourMoves(prevZ, levelZ) — ramp drop is
//   the level step (stepdown, partial last level less, shallow
//   single level = depth). Slot branch priced it horizontal;
//   else branch priced hypot(len, stepdown) every level
//   (capramp3d §4.5: overstates partial/shallow).
// - Pocket re-entered ring/run/island contour + filled runs:
//   entryZ = max(prevZ, min(zTop, levelZ+stepdown)), so the ramp
//   drop is min(stepdown, depth) every level, then a flat
//   traversal. Island/filled priced both traversals horizontal.
// - Bore helix: dzPerArc = helixDepth/(revs*2) per semicircle,
//   then a flat bottom circle. Priced (revs+1) horizontal circles.
// - Facing contour/raster: enterFromClearance feeds straight to
//   levelZ and contourMoves(levelZ, levelZ) is flat — horizontal
//   is EXACT there, decision pin (control below), no hypot.
// - Pure-MRR pocket (else-branch guards fail): cut term is an
//   area sweep, not a traversal sum; the else/slot branches add
//   no ramp delta on top of a winning MRR either. Decision pin
//   (control below), magnitude in the battery log.
//
// Run: bun test lib/pipeline/ramp_horiz_3d.test.ts (pure).
import { describe, test, expect } from "bun:test";
import {
  estBore,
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

// EM6.35: feed 30, plunge 10, stepdown 3, stepover 2.54, gap 5.
const st = toolplanSettings(CFG);
st._part_z_top = {};
const tool = makeEndmill(6.35, st);

function layer(
  est: PlanInputLayer["est"],
  operation: PlanInputLayer["operation"] = "pocket",
  cutDepth = 9,
  extra: Partial<PlanInputLayer> = {},
): PlanInputLayer {
  return { layer: "X", part: "P", operation, start_depth: 0, cut_depth: cutDepth, est, ...extra };
}

describe("pocket/bore ramp terms at true 3D length (v426ramphoriz)", () => {
  test("slot branch ring 0 ramps per level (30x12 slot, depth 9)", () => {
    // Rings 58.6 + 38.28, ringT wins over MRR; ring 0 is the
    // ramp (drop 3 x3 levels), ring 1 flat, + inter-ring feed,
    // plunges, rapids, bottom tail (flat ring 0).
    const got = estPocket(
      layer({ area_mm2: 360, perimeter_mm: 84, min_width_mm: 12, depth_mm: 9, bbox_mm: [0, 0, 30, 12], shrink: 8, loop_count: 1 }),
      tool, st,
    );
    const expected =
      (3 * (Math.hypot(58.6, 3) + 38.28)) / 30 +
      (2.54 * 3) / 30 + // inter-ring feed
      2.4 + // plunges (5+8+11)/10
      (8 + 11 + 14) / 50 + // retracts
      (10 + 2 * 2.54) / 50 + // approaches: nominal, then span
      58.6 / 30; // bottom tail, flat
    expect(got).toBeCloseTo(expected, 6);
  });

  test("else branch ring 0 drop is the level step, partial last level (100x80, depth 7)", () => {
    // 15 rings, full ring sum wins over MRR. Drops 3, 3, 1 —
    // base priced hypot(len0, 3) on all three levels.
    const lens = Array.from({ length: 15 }, (_, k) => Math.max(0, 360 - 8 * (3.175 + k * 2.54)));
    const other = lens.reduce((a, b) => a + b, 0) - lens[0]!;
    const got = estPocket(
      layer({ area_mm2: 8000, perimeter_mm: 360, min_width_mm: 80, depth_mm: 7, bbox_mm: [0, 0, 100, 80], shrink: 8, loop_count: 1 }, "pocket", 7),
      tool, st,
    );
    const expected =
      (3 * other + 2 * Math.hypot(lens[0]!, 3) + Math.hypot(lens[0]!, 1)) / 30 +
      (14 * 2.54 * 3) / 30 + // inter-ring feeds
      (5 + 8 + 11) / 10 + // plunges
      (8 + 11 + 12) / 50 + // retracts (level depths 3, 6, 7)
      (10 + 2 * 14 * 2.54) / 50 + // approaches
      lens[0]! / 30; // bottom tail, flat
    expect(got).toBeCloseTo(expected, 6);
  });

  test("else branch shallow single level drops the depth, not stepdown (depth 1.5)", () => {
    const lens = Array.from({ length: 15 }, (_, k) => Math.max(0, 360 - 8 * (3.175 + k * 2.54)));
    const other = lens.reduce((a, b) => a + b, 0) - lens[0]!;
    const got = estPocket(
      layer({ area_mm2: 8000, perimeter_mm: 360, min_width_mm: 80, depth_mm: 1.5, bbox_mm: [0, 0, 100, 80], shrink: 8, loop_count: 1 }, "pocket", 1.5),
      tool, st,
    );
    const expected =
      (other + Math.hypot(lens[0]!, 1.5)) / 30 +
      (14 * 2.54) / 30 +
      5 / 10 +
      (5 + 1.5) / 50 +
      10 / 50 +
      lens[0]! / 30;
    expect(got).toBeCloseTo(expected, 6);
  });

  test("else branch MRR-wins control: ramp delta absorbed by the min, unchanged", () => {
    // Wiggly outline (perim 600 on 100x80): full ring sum loses
    // to MRR, so the ring-0 hypot form cannot move the total.
    const got = estPocket(
      layer({ area_mm2: 8000, perimeter_mm: 600, min_width_mm: 80, depth_mm: 7, bbox_mm: [0, 0, 100, 80], shrink: 8, loop_count: 1 }, "pocket", 7),
      tool, st,
    );
    expect(got).toBeCloseTo(342.3123632545932, 6);
  });

  test("island branch: first ring drops the level step, island contour drops min(stepdown, depth)", () => {
    // Concentric annulus R20/R10, depth 7 (drops 3, 3, 1).
    // Entries: first ring (chain: ring 1 flat) + island contour
    // re-entered (ramp drop 3 every level + flat).
    const first = 125.664 - 2 * Math.PI * 3.175;
    const chain = 125.664 - 2 * Math.PI * 5.715 + 2.54;
    const isl = 62.832 + 2 * Math.PI * 3.175;
    const got = estPocket(
      layer({
        area_mm2: 942.478, perimeter_mm: 125.664, min_width_mm: 10, depth_mm: 7,
        corner_angles_deg: [], bbox_mm: [0, 0, 40, 40], shrink: 2 * Math.PI,
        loop_count: 1, notches: [], island_count: 1,
        islands: [{ perim_mm: 62.832, bbox_mm: [10, 10, 30, 30], start_mm: [30, 20], outward_mm: [1, 0] }],
        start_mm: [40, 20], winding_ccw: true,
      }, "pocket", 7),
      tool, st,
    );
    let expected = 0;
    const drops = [3, 3, 1];
    const levelDepths = [3, 6, 7];
    // Horizontals: nominal first approach, then start-to-start
    // (first entry ends at ring-1 start x=34.285, island entry
    // starts/ends x=33.175, first entry starts x=36.825).
    const horiz = [10, 1.11, 3.65, 1.11, 3.65, 1.11];
    let hi = 0;
    for (let li = 0; li < 3; li++) {
      const firstFeed = Math.hypot(first, drops[li]!) + (li === 2 ? first : 0) + chain;
      const islFeed = Math.hypot(isl, 3) + isl;
      for (const feedLen of [firstFeed, islFeed]) {
        expected += feedLen / 30 + (5 + li * 3) / 10 + (5 + levelDepths[li]!) / 50 + horiz[hi++]! / 50;
      }
    }
    expect(got).toBeCloseTo(expected, 6);
  });

  test("filled branch: every run ramps min(stepdown, depth) then flats (60x40, depth 6)", () => {
    // Centred ledge band: 5 straddle rings (2 runs each, equal
    // arcs) + 2 closed rings; 12 runs, 2 levels, drop 3.
    const runLens = [72.95, 72.95, 62.79, 62.79, 52.63, 52.63, 42.47, 42.47, 32.31, 32.31, 65.0, 44.68];
    const got = estPocket(
      layer({
        area_mm2: 2400, perimeter_mm: 200, min_width_mm: 40, depth_mm: 6,
        bbox_mm: [0, 0, 60, 40], shrink: 8, loop_count: 1,
        notches: [{ width_mm: 4, mouth_mm: 4, orig_mm: 12, bbox_mm: [25, 18, 35, 22] }],
      }, "pocket", 6),
      tool, st,
    );
    const cut = (2 * runLens.reduce((s, len) => s + Math.hypot(len, 3) + len, 0)) / 30;
    const expected =
      cut +
      12 * 1.3 + // entry plunges per run (0.5 + 0.8)
      12 * 0.38 + // retracts per run ((8+11)/50)
      (2 * 432.10374101662705) / 50 + // horizontal rapids, 2 levels
      0.31314258733043643; // inter-level rapid
    expect(got).toBeCloseTo(expected, 6);
  });

  test("bore helix arcs are 3D semicircles + flat bottom circle (dia 12, depth 7)", () => {
    // rh 2.825, revs 3, dzPerArc 7/6; entry gap/plunge, retract.
    const got = estBore(
      layer({ depth_mm: 7, hole_dia_mm: 12, hole_count: 1 }, "bore", 7, { centres: [[0, 0]], diameter: 12 }),
      tool, st,
    );
    const expected =
      (2 * 3 * Math.hypot(Math.PI * 2.825, 7 / 6) + 2 * Math.PI * 2.825) / 30 +
      5 / 10 +
      (5 + 7) / 50;
    expect(got).toBeCloseTo(expected, 6);
  });

  test("bore pillar helices are 3D too, per radius (dia 20, depth 10, 2 centres)", () => {
    // Radii 6.825 + 3.175 (pillar), revs 4, dzPerArc 1.25.
    const got = estBore(
      layer({ depth_mm: 10, hole_dia_mm: 20, hole_count: 2 }, "bore", 10, { centres: [[0, 0], [50, 0]], diameter: 20 }),
      tool, st,
    );
    const arc = [6.825, 3.175].reduce(
      (s, r) => s + (2 * 4 * Math.hypot(Math.PI * r, 1.25) + 2 * Math.PI * r) / 30, 0,
    );
    const perHole = arc + 2 * (5 / 10) + Math.hypot(3.65, 15) / 50 + 15 / 50;
    expect(got).toBeCloseTo(2 * perHole + 50 / 50, 6);
  });

  test("bore rapid-down helices only the cut depth, still 3D (start 5, cut 7)", () => {
    const st2 = toolplanSettings(CFG);
    st2._part_z_top = {};
    st2._layer_names = new Set(["POCKET1"]);
    st2._layer_op = { POCKET1: "pocket" };
    const got = estBore(
      layer({ depth_mm: 7, hole_dia_mm: 12, hole_count: 1 }, "bore", 7,
        { centres: [[0, 0]], diameter: 12, start_depth: 5, depends_on: "POCKET1" }),
      tool, st2,
    );
    const expected =
      (2 * 3 * Math.hypot(Math.PI * 2.825, 7 / 6) + 2 * Math.PI * 2.825) / 30 +
      (5 + 5 - 1) / 50 + 1 / 10 + // rapid down cleared column + 1 mm plunge
      (5 + 12) / 50; // retract from full depth
    expect(got).toBeCloseTo(expected, 6);
  });

  test("facing control: contour is flat (plunge to level, then planar), horizontal exact", () => {
    const got = estPocket(
      layer({ area_mm2: 597.917, perimeter_mm: 100, min_width_mm: 20, depth_mm: 3, bbox_mm: [550.25, 26.35, 580.25, 46.35], loop_count: 1, contour_sharp: 8 }, "facing", 3),
      tool, st,
    );
    expect(got).toBeCloseTo(16.439273802454593, 6);
  });

  test("pure-MRR control: multi-loop area sweep stands, no ramp delta on top", () => {
    const got = estPocket(
      layer({ area_mm2: 2000, perimeter_mm: 200, min_width_mm: 30, depth_mm: 6, loop_count: 2 }, "pocket", 6),
      tool, st,
    );
    expect(got).toBeCloseTo(62.6551345418668, 6);
  });
});
