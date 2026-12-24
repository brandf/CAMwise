// v426bullstepdown (helical3d §4.3): bull-nose generator
// stepdown is toolEffectiveStepdownMm (toolpaths.ts: clamped
// >= corner radius, so no torus ridge survives below the
// finish's reach), but the estimators priced levels/drops at
// raw tool.stepdown_mm — a bull-nose whose stepdown sits
// below its corner radius was priced at up to rc/stepdown
// times the levels the generator flies.
//
// Generator audit (toolpaths.ts, read first-hand on base
// f9d3b6e): buildPocket and buildProfile take
// stepdown = toolEffectiveStepdownMm(tool); buildFacing
// (zLevels at tool.stepdown_mm) and the bore helix
// (pitch = tool.stepdown_mm) do NOT clamp. So the alignment
// is per-operation, not blanket: estPocket (incl. its filled
// and island sub-models, both buildPocket paths) and
// estProfile price the effective stepdown; estFacing and
// estBore keep raw, mirroring their generators. Aligning
// facing/bore too would manufacture the opposite divergence.
//
// toolEffectiveStepdownMm keys off the derived profile
// (profileForPlanTool -> makeBullNose): only 0 < rc < R is
// a bull-nose profile. rc == 0 normalises flat and rc == R
// normalises ball-nose, both unclamped; the estimator
// helper mirrors that classification (hostile controls).
//
// Bench census (battery §0): no bull-nose tool in any
// candidate plan of the five bench jobs (the planner assigns
// bull-noses only as pocket-fillet finish tools, priced by
// estFinish, which has no stepdown term) — the divergence is
// latent for planner output today and live for any direct
// estPocket/estProfile call with a bull-nose rough/profile
// tool. Five-job pins must not move.
//
// Pins are equivalences: a bull-nose (dia 6.35, rc 2,
// stepdown 0.5, feed 30, plunge 10, stepover 2.54) must
// price EXACTLY as the flat tool with stepdown = 2 (the
// effective stepdown) on pocket/profile, and exactly as
// the flat tool with stepdown = 0.5 (raw) on facing/bore.
// RED on base by the measured deltas in the test names;
// controls pass on both trees.
//
// Run: bun test lib/pipeline/bull_stepdown_est.test.ts
import { describe, test, expect } from "bun:test";
import {
  estBore,
  estPocket,
  estProfile,
  makeBullNosePlanTool,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  adaptive_clearing: false, // v428fullpasspinsweep: conventional-model pins; adaptive default-ON reprices morph pockets x1.1/chip-factor (fullpass_pin_sweep.test.ts)
  feed_mm_s: null,
  finish_allowance_mm: 0.5,
  finish_corners: true,
  max_corner_radius_mm: null,
  max_plans: 3,
  plunge_mm_s: null,
  spindle_rpm: 20000,
  standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625],
  standard_endmills_mm: [1, 0.8, 0.5],
  stepdown_mm: 0.5,
  stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: false, length_mm: 5, thickness_mm: 1 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};

const st = toolplanSettings(CFG);
st._part_z_top = {};
// BR6.35R2.00: stepdown 0.5 < rc 2 — effective stepdown 2.
const bull = makeBullNosePlanTool(6.35, 2, st);
// Flat equivalents: same dia/feed/plunge/stepover, stepdown
// at the effective (2) and raw (0.5) values.
const flatEff = makeEndmill(6.35, toolplanSettings({ ...CFG, stepdown_mm: 2 }));
const flatRaw = makeEndmill(6.35, st);

function layer(
  est: PlanInputLayer["est"],
  operation: PlanInputLayer["operation"] = "pocket",
  cutDepth = 9,
  extra: Partial<PlanInputLayer> = {},
): PlanInputLayer {
  return { layer: "X", part: "P", operation, start_depth: 0, cut_depth: cutDepth, est, ...extra };
}

const profileLayer: PlanInputLayer = {
  layer: "PROFILE_THRU",
  part: "P",
  operation: "profile",
  start_depth: 0,
  cut_depth: 10,
  est: { perimeter_mm: 96, depth_mm: 10, loop_count: 1 },
};

describe("bull-nose est stepdown aligns to toolEffectiveStepdownMm (v426bullstepdown)", () => {
  test("estProfile: bull prices at effective stepdown 2, not raw 0.5 (-78.973 s)", () => {
    // Base: 109.138 (20 levels at 0.5); generator flies
    // 5 levels at 2: 30.165.
    // Suite-debt chunk L: +0.008124 = capramp3d through-cut excess
    // (hypot(12.7, 2.5) - 12.7) / 30 exact; bull == flatEff holds.
    expect(estProfile(profileLayer, flatEff, st)).toBeCloseTo(30.173580, 6);
    expect(estProfile(profileLayer, bull, st)).toBeCloseTo(
      estProfile(profileLayer, flatEff, st),
      9,
    );
  });

  test("estPocket else branch: bull prices at effective stepdown (-990.785 s)", () => {
    const L = layer(
      { area_mm2: 8000, perimeter_mm: 360, min_width_mm: 80, depth_mm: 7, bbox_mm: [0, 0, 100, 80], shrink: 8, loop_count: 1 },
      "pocket",
      7,
    );
    expect(estPocket(L, flatEff, st)).toBeCloseTo(406.928914, 6);
    // v426bullslotpitch: bull no longer equals flatEff here —
    // the else ring model now steps pitch = floorR 1.175
    // (32 rings vs 15), so cutT flips to the MRR cap
    // (419.948) and feed/span pitch: 442.323 = flatEff
    // 406.929 + 35.394 pitch. The stepdown alignment itself
    // is unchanged (4 passes at effective stepdown 2).
    expect(estPocket(L, bull, st)).toBeCloseTo(828.3494808672339, 6);
  });

  test("estPocket island branch: bull prices at effective stepdown (-142.179 s)", () => {
    const L = layer(
      {
        area_mm2: 942.478, perimeter_mm: 125.664, min_width_mm: 10, depth_mm: 7,
        corner_angles_deg: [], bbox_mm: [0, 0, 40, 40], shrink: 2 * Math.PI,
        loop_count: 1, notches: [], island_count: 1,
        islands: [{ perim_mm: 62.832, bbox_mm: [10, 10, 30, 30], start_mm: [30, 20], outward_mm: [1, 0] }],
        start_mm: [40, 20], winding_ccw: true,
      },
      "pocket",
      7,
    );
    expect(estPocket(L, flatEff, st)).toBeCloseTo(60.373261, 6); // -0.100 v426plungeentry entryZ composition (v426stack21)
    // Stacked: bull pitch (floorR) prices above flatEff.
    expect(estPocket(L, bull, st)).toBeCloseTo(84.83814204803694, 6);
  });

  test("estPocket filled branch: bull prices at effective stepdown (-565.828 s)", () => {
    const L = layer(
      {
        area_mm2: 2400, perimeter_mm: 200, min_width_mm: 40, depth_mm: 6,
        bbox_mm: [0, 0, 60, 40], shrink: 8, loop_count: 1,
        notches: [{ width_mm: 4, mouth_mm: 4, orig_mm: 12, bbox_mm: [25, 18, 35, 22] }],
      },
      "pocket",
      6,
    );
    expect(estPocket(L, flatEff, st)).toBeCloseTo(177.372824, 6); // v426filledbandchord interval ring model (was band 211.702)
    // v426bullfilledpitch: bull steps at generator pitch
    // (floorR 1.175) = flatEff at stepover = pitch.
    expect(estPocket(L, bull, st)).toBeCloseTo(
      estPocket(L, { ...flatEff, stepover_mm: 1.175 }, st),
      9,
    );
  });

  test("control: facing keeps raw stepdown (buildFacing does not clamp)", () => {
    const L = layer(
      { area_mm2: 597.917, perimeter_mm: 100, min_width_mm: 20, depth_mm: 3, bbox_mm: [550.25, 26.35, 580.25, 46.35], loop_count: 1, contour_sharp: 8 },
      "facing",
      3,
    );
    expect(estPocket(L, bull, st)).toBeCloseTo(estPocket(L, flatRaw, st), 9);
  });

  test("control: bore keeps raw stepdown (helix pitch does not clamp)", () => {
    const L = layer(
      { depth_mm: 7, hole_dia_mm: 12, hole_count: 1 },
      "bore",
      7,
      { centres: [[0, 0]], diameter: 12 },
    );
    expect(estBore(L, bull, st)).toBeCloseTo(estBore(L, flatRaw, st), 9);
  });

  test("control: rc below stepdown needs no clamp (bull stepdown 3, rc 2)", () => {
    const st3 = toolplanSettings({ ...CFG, stepdown_mm: 3 });
    st3._part_z_top = {};
    const bull3 = makeBullNosePlanTool(6.35, 2, st3);
    const flat3 = makeEndmill(6.35, st3);
    expect(estProfile(profileLayer, bull3, st3)).toBeCloseTo(
      estProfile(profileLayer, flat3, st3),
      9,
    );
  });

  test("hostile: rc == R normalises ball-nose in the generator — no clamp", () => {
    // makeBullNosePlanTool refuses rc >= R, but a stored/manual
    // tool can carry it; makeBullNose then returns a ball-nose
    // profile and toolEffectiveStepdownMm returns raw. A naive
    // max(stepdown, rc) helper would clamp to 3.175 and diverge.
    const ballish = { ...bull, corner_radius_mm: 3.175 };
    expect(estProfile(profileLayer, ballish, st)).toBeCloseTo(
      estProfile(profileLayer, flatRaw, st),
      9,
    );
  });

  test("hostile: rc == 0 normalises flat in the generator — no clamp", () => {
    const flatish = { ...bull, corner_radius_mm: 0 };
    expect(estProfile(profileLayer, flatish, st)).toBeCloseTo(
      estProfile(profileLayer, flatRaw, st),
      9,
    );
  });
});
