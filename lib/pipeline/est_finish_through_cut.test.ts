// estFinish through-cut centred-perim over-price
// (roughfinish §4.3, v426estfinish).
//
// The generator's finish contour is the loop offset by exactly
// the tool radius — inward for a through-cut (toolpaths.ts
// buildProfile finish pass: offsetLoopAll(loop, -toolR); "a
// centred finish would re-gouge the band the rough pass just
// saved") — but estFinish priced the through-cut contour
// centred (contourPerim = perim), the same "centred" claim
// estProfile already dropped for the rough contour (F10).
// Reachability: the planner calls estFinish only for pocket
// finishes (finishVariant + bull-nose pair), so the through-cut
// branch prices no live plan today; it is the term a profile
// finish would be priced by, and it must price the contour the
// generator flies.
//
// Measured §0 (battery_v426estfinish_2026-12-09.log, probe
// ~/workspace/tmp-scratch/v426estfinish/probe.ts, p06 minimal
// 40x8 slot, EM6.35 feed 30 plunge 10, depth 8, allowance 0.5):
//   through-cut finish flown feed 146.652 mm (vertical feed-down
//   5.000 + helical hypot(70.6, 8) + flat 70.6), rapid 13.000.
//   Pocket finish on the same rectangle flies identically.
//   Base estFinish: through-cut 7.360 s (contour term
//   2*96/30 = 6.400 s vs flown contour feed 141.652/30 =
//   4.722 s), pocket 6.030 s (Steiner contour 76.051, no
//   helical length). Flown time at the estimator's nominal
//   approach: 10/50 + 5/10 + 141.652/30 + 13/50 = 5.682 s.
//
// The offset contour of a sharp rectangle shrinks by
// 8*toolR (shrink 8, loopShrink), not Steiner 2*pi*toolR:
// 96 - 8*3.175 = 70.6, the flown flat length exactly. The
// pocket est already carries the classifier shrink; the
// through-cut est must carry it too (merge sums it, like
// pockets). Without a shrink the fallback is Steiner per loop
// (estProfile's contour), never centred.
//
// Run: bun test lib/pipeline/est_finish_through_cut.test.ts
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
// EM6.35: feed 30, plunge 10 (makeEndmill defaults) — the
// minimal case's tool.
const tool = makeEndmill(6.35, st);

function layer(
  name: string,
  operation: PlanInputLayer["operation"],
  est: PlanInputLayer["est"],
): PlanInputLayer {
  return { layer: name, operation, part: "P06", start_depth: 0, cut_depth: 8, est };
}

describe("estFinish: the finish contour is offset, never centred", () => {
  test("through-cut minimal 40x8 (shrink 8): est == flown 5.682 s", () => {
    const L = layer("THROUGH_CUT", "profile", {
      perimeter_mm: 96, depth_mm: 8, loop_count: 1, shrink: 8,
    });
    // Contour 70.6; feed (70.6 + hypot(70.6, 8))/30 = 4.722;
    // plunge 5/10, approach 10/50, retract 13/50. Base: 7.360.
    expect(estFinish(L, tool, st)).toBeCloseTo(5.682, 3);
  });

  test("pocket minimal 40x8 (shrink 8): est == flown 5.682 s, not under-priced", () => {
    // Hostile: the pocket finish flies the identical contour
    // (§0 probe) — correcting the through-cut must not leave
    // the pocket on the Steiner over-price, nor drop it below
    // the flown time. Base: 6.030.
    const L = layer("POCKET", "pocket", {
      perimeter_mm: 96, depth_mm: 8, loop_count: 1, shrink: 8,
    });
    expect(estFinish(L, tool, st)).toBeCloseTo(5.682, 3);
  });

  test("rounded pocket (shrink 2*pi): helical length charged, est 6.044 s", () => {
    // A rounded outline's contour is the Steiner 76.051; the
    // only correction is the helical descent's true length
    // hypot(76.051, 8) over the flat 76.051 — the estimate
    // rises vs base (6.030), never under-prices. Classifier
    // rounds shrink to 3 dp: 6.283.
    const L = layer("POCKET", "pocket", {
      perimeter_mm: 96, depth_mm: 8, loop_count: 1, shrink: 6.283,
    });
    expect(estFinish(L, tool, st)).toBeCloseTo(6.044, 3);
  });

  test("through-cut without shrink: Steiner per loop, never centred", () => {
    // Two loops, merged perim 192, no shrink (pre-fix stored
    // est): contour 192 - 2*2*pi*3.175 = 152.102, helical per
    // loop hypot(76.051, 8); plunge 2*5/10, approach 10/50,
    // inter-loop (5+8+10)/50, retract 13/50. Base (centred):
    // 2*192/30 + 1.0 + 0.2 + 0.46 + 0.26 = 14.720.
    const L = layer("THROUGH_CUT", "profile", {
      perimeter_mm: 192, depth_mm: 8, loop_count: 2,
    });
    expect(estFinish(L, tool, st)).toBeCloseTo(12.088, 3);
  });

  test("degenerate shrink (hairpin loop): Steiner fallback, never zero", () => {
    // Kookabus P02 through-cut loops hairpin (turn ~pi), so
    // loopShrink reads ~7e15 and perim - shrink*toolR is
    // hugely negative — the linear offset model has collapsed.
    // The estimator must fall back to Steiner per loop, not
    // clamp the contour to 0 and price the finish free.
    // Same numbers as the no-shrink 2-loop case: 12.088 s.
    const L = layer("THROUGH_CUT", "profile", {
      perimeter_mm: 192, depth_mm: 8, loop_count: 2, shrink: 7.06e15,
    });
    expect(estFinish(L, tool, st)).toBeCloseTo(12.088, 3);
  });

  test("outer profile rectangle (contour_sharp only): Steiner, est 8.699 s", () => {
    // The outer finish offsets outward with ROUND joins
    // (offsetLoopAll default), so the flown contour is Steiner
    // 96 + 2*pi*3.175 = 115.949, not the miter 96 + 8*3.175 =
    // 121.4 this pin once charged (v426outersteiner §0: flown
    // 115.949 first-hand). contour_sharp alone (no
    // contour_round/joins) cannot carry the exact factor, so
    // the Steiner-per-loop fallback prices it; full-field
    // exact pricing is pinned in est_profile_outer.test.ts.
    const L = layer("PROFILE_THRU", "profile", {
      perimeter_mm: 96, depth_mm: 8, loop_count: 1, contour_sharp: 8,
    });
    expect(estFinish(L, tool, st)).toBeCloseTo(8.699, 3);
  });
});
