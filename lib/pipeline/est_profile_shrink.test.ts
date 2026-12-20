// estProfile through-cut contour: Steiner -> shrink pricing
// (estfinish §4 residual 1, v426estprofileshrink).
//
// estFinish prices the inward contour perim - shrink*toolR
// (sharp rectangle shrink 8, rounded 2*pi), but estProfile's
// through-cut rough contour still priced Steiner per loop
// (perim - 2*pi*wallOff*contours), so a sharp rectangle
// over-priced by (8 - 2*pi)*wallOff per contour traversal.
// THROUGH_CUT layers carry the classifier shrink since
// v426estfinish (merge sums it across wires), so the rough
// contour can price the contour the generator flies:
// perim - shrink*wallOff, where wallOff is the generator's
// inward offset (toolR - overcut - 0.01 nudge, buildProfile;
// wallOff == toolR when no overcut applies, estFinish's form).
// Steiner per loop stays the fallback when shrink is absent
// (stored ests predating the field — all five bench jobs'
// THROUGH_CUT layers) or degenerate (hairpin loop, shrink
// ~7e15, perim - shrink*wallOff hugely negative: the linear
// offset model has collapsed, never clamp the contour to 0
// and price the cut free).
//
// Measured §0 (battery_v426estprofileshrink_2026-12-09.log,
// probe ~/workspace/tmp-scratch/v426estprofileshrink/probe.ts,
// p06 minimal 40x8 slot, EM6.35 feed 30 plunge 10, depth 8,
// allowance 0, tab-less, generator toolpathsEnvelope):
//   flown rough feed XY per level 70.600 mm exactly
//   (levels z 5/2: 70.600; bottom z 0: 141.200 = level +
//   flat traversal), the shrink contour 96 - 8*3.175.
//   Steiner contour 96 - 2*pi*3.175 = 76.051 — over-price
//   5.451 mm per traversal, 0.182 s at feed 30. The
//   estimator charges the contour levels+1 times (levels
//   above the tabs + the bottom traversal): minimal case
//   tabs thickness 3, stepdown 3, depth 8 -> 2 levels + 1
//   bottom = 3 charges, over-price 0.545 s total.
//
// Minimal-case arithmetic (contour charges 3x at feed 30;
// plunge (5-0.5)/10 + (5+3)/10 = 1.250; rapids levels
// (5+3)/50 + 10/50 and (5+5)/50 + 10/50 = 0.760; no lead-in
// on a through-cut, no bottom reposition for one loop):
//   sharp shrink 8:   3*70.600/30 + 2.010 + 2.100 = 11.171 s
//   Steiner (base):   3*76.051/30 + 2.010 + 2.100 = 11.716 s
//
// v426stack15: pins carry the helical later-level delta
// (+0.001..0.002 s, measured on the stacked tree).
// Re-pin (v426tabbedbottom, Dec 10 2026): bottom tabbed
// lift/drop verticals move single-loop pins +2.100
// (3 tabs, 7 verticals x 3 mm / plunge 10) and two-loop
// pins +2.400 (8 verticals), measured fresh; the minimal
// arithmetic above gains the +2.100 vertical term.
// Run: bun test lib/pipeline/est_profile_shrink.test.ts
// Suite-debt re-pin (2026-12-20): capramp3d ac4187ab entry-ramp true-3D term (+0.0158/contour EM6.35 depth8; probe L40 22.991058@ac4187ab^ -> 23.006840@HEAD, cap_ramp_3d 8/0). Fresh-measured pins; decomposition comments predate ramp term.
import { describe, test, expect } from "bun:test";
import {
  estProfile,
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
// EM6.35: feed 30, plunge 10, stepdown 3 (makeEndmill
// defaults) — the minimal case's tool.
const tool = makeEndmill(6.35, st);

function layer(
  name: string,
  est: PlanInputLayer["est"],
): PlanInputLayer {
  return { layer: name, operation: "profile", part: "P06", start_depth: 0, cut_depth: 8, est };
}

describe("estProfile: the through-cut contour is shrink-priced", () => {
  test("sharp-rect through-cut 40x8 (shrink 8): est == flown contour, 11.187 s", () => {
    const L = layer("THROUGH_CUT", {
      perimeter_mm: 96, depth_mm: 8, loop_count: 1, shrink: 8,
    });
    // Base (Steiner): 11.716 s — over by 0.545 s (3 charges).
    expect(estProfile(L, tool, st)).toBeCloseTo(11.187, 3);
  });

  test("two sharp loops (merged shrink 16): 24.093 s", () => {
    // Contour 192 - 16*3.175 = 141.2 charged 3x; plunge
    // 2*1.250, rapids 0.720 + 0.800, bottom reposition
    // 2*((5+8)/50 + (5+8)/10) + 20/50 = 3.520.
    // Base (Steiner per loop, contour 152.102): 25.152 s.
    const L = layer("THROUGH_CUT", {
      perimeter_mm: 192, depth_mm: 8, loop_count: 2, shrink: 16,
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(24.093, 3);
  });

  test("overcut sharp-rect: shrink prices wallOff, not toolR, 11.595 s", () => {
    // Overcut 0.5: the generator offsets inward by
    // wallOff = 3.175 - 0.5 - 0.01 = 2.665 (buildProfile),
    // so the flown contour is 96 - 8*2.665 = 74.68, not
    // the toolR form 70.6 (that would under-price) and not
    // Steiner-at-wallOff 79.256 (base: 12.036 s).
    const L = layer("THROUGH_CUT", {
      perimeter_mm: 96, depth_mm: 8, loop_count: 1, shrink: 8,
    });
    expect(estProfile(L, tool, st, 0.5)).toBeCloseTo(11.595, 3);
  });

  test("rounded through-cut (shrink 2*pi): Steiner stands, 11.732 s", () => {
    // Classifier rounds shrink to 3 dp: 6.283. Contour
    // 96 - 6.283*3.175 = 76.051, the Steiner length — the
    // shrink price must not move a rounded outline.
    const L = layer("THROUGH_CUT", {
      perimeter_mm: 96, depth_mm: 8, loop_count: 1, shrink: 6.283,
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(11.732, 3);
  });

  test("through-cut without shrink: Steiner per loop fallback, 25.183 s", () => {
    // Stored ests predating the field (all five bench jobs):
    // contour 192 - 2*2*pi*3.175 = 152.102, same other terms
    // as the two-loop sharp case. Unchanged from base.
    const L = layer("THROUGH_CUT", {
      perimeter_mm: 192, depth_mm: 8, loop_count: 2,
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(25.183, 3);
  });

  test("degenerate shrink (hairpin loop): Steiner fallback, never zero", () => {
    // Kookabus P02 through-cut loops hairpin (turn ~pi), so
    // loopShrink reads ~7e15 and perim - shrink*wallOff is
    // hugely negative — fall back to Steiner per loop, not
    // clamp the contour to 0. Same numbers as no-shrink.
    const L = layer("THROUGH_CUT", {
      perimeter_mm: 192, depth_mm: 8, loop_count: 2, shrink: 7.06e15,
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(25.183, 3);
  });

  test("outer profile: shrink never leaks outward, 16.145 s", () => {
    // Hostile: an outer contour grows by Steiner
    // 96 + 2*pi*3.175 = 115.949 charged 3x, plunge 1.250,
    // rapids 0.760, lead-in max(2*6.35, 10)/30 = 0.423 —
    // a shrink field on the layer must not shrink it.
    const L = layer("PROFILE", {
      perimeter_mm: 96, depth_mm: 8, loop_count: 1, shrink: 8,
    });
    expect(estProfile(L, tool, st)).toBeCloseTo(16.145, 3);
  });
});
