// Filled child island runs step at the generator pitch, not
// raw stepover (signedfilledruns §4.5, v426bullchildrunpitch).
//
// filledChildRuns marches its ledge-clipped rings at
// dK = wallOff + k*stepover, but the generator's pocketRings
// caps the ring pitch at the tool's floor radius when
// 0 < floorR < stepover (bull-nose floor coverage; flat
// floorR = toolR; ball-nose / V-bit floorR = 0, never
// capped). The island branch already derives that pitch for
// its ring sets (v426bullpitchisland) but passed raw stepover
// to filledChildRuns, so a bull-nose filled child priced the
// flat tool's runs while flying far more.
//
// Measured §0 (probe ~/workspace/tmp-scratch/
// v426bullchildrunpitch/probe.ts; outer R40 / island R25,
// feed 30 plunge 10 stepover 2.54 stepdown 3, gap 5; wide
// child 30x20, 4-wide 14-deep slot notch, filled outline =
// bbox rect, runclip §0 form):
//   generator pocketRings on the child outline: flat 3 rings,
//     bull BR6.35R2.00 (floorR 1.175) 6 rings, flat stepover
//     3.81 3 rings (pitch capped at toolR 3.175), ball-nose
//     stepover 3.81 2 rings (no cap).
//   base est incr: bull R2 12.853 = flat exactly (corner
//     radius unread on this path); flat-wide 9.428 (2-ring
//     march) vs 3 flown rings.
//   pitch-marched model incr: bull R2 23.970 (depth 8:
//     84.763), flat-wide 11.865 (depth 8: 42.689).
//   narrow 16x20 child: bull incr 2.461 = flat — the inner
//     pitch rings clip to nothing against the ledge, so the
//     finer march prices no extra runs there (control).
// Production census: no child_outers and no bull tools in
// any of the five stored bench jobs — zero production
// delta, synthetic proven form.
//
// Run: bun test lib/pipeline/filled_child_bull_pitch.test.ts
import { describe, test, expect } from "bun:test";
import {
  estPocket,
  makeBullNosePlanTool,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { PlanTool, ToolplanConfig } from "../model/index.ts";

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
const bull2 = makeBullNosePlanTool(6.35, 2, st); // floorR 1.175 < stepover 2.54

const NOTCH = {
  width_mm: 4,
  mouth_mm: 4,
  orig_mm: 32,
  bbox_mm: [48, 46, 52, 60] as [number, number, number, number],
};

function child(wide: boolean) {
  return wide
    ? {
        bbox_mm: [35, 40, 65, 60] as [number, number, number, number],
        perimeter_mm: 128,
        shrink: 8,
        start_mm: [65, 50] as [number, number],
        collapse_mm: 3.026,
        notches: [NOTCH],
      }
    : {
        bbox_mm: [42, 40, 58, 60] as [number, number, number, number],
        perimeter_mm: 100,
        shrink: 8,
        start_mm: [58, 50] as [number, number],
        collapse_mm: 3.026,
        notches: [NOTCH],
      };
}

function layer(wide?: boolean, depth = 3): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: {
      area_mm2: 3063.053,
      perimeter_mm: 251.327,
      min_width_mm: 15,
      depth_mm: depth,
      corner_angles_deg: [],
      bbox_mm: [10, 10, 90, 90],
      shrink: 6.283,
      loop_count: 1,
      notches: [],
      island_count: 1,
      islands: [
        {
          perim_mm: 157.08,
          bbox_mm: [25, 25, 75, 75] as [number, number, number, number],
          start_mm: [75, 50] as [number, number],
          outward_mm: [1, 0] as [number, number],
        },
      ],
      start_mm: [90, 50],
      winding_ccw: true,
      ...(wide === undefined ? {} : { child_outers: [child(wide)] }),
    },
  } as PlanInputLayer;
}

const incr = (tool: PlanTool, wide = true, depth = 3) =>
  estPocket(layer(wide, depth), tool, st, null, 0, 0) -
  estPocket(layer(undefined, depth), tool, st, null, 0, 0);

describe("filled child runs step at generator pitch (floorR cap)", () => {
  test("bull-nose filled child runs march at floorR, not stepover", () => {
    // Base 12.853 (= flat, 3-ring march); generator flies 6
    // rings; pitch model 23.970.
    expect(incr(bull2)).toBeCloseTo(24.810635, 6); // +forward-flat composition
  });

  test("bull pitch applies on every level (depth 8)", () => {
    expect(incr(bull2, true, 8)).toBeCloseTo(87.285936, 6); // 3 levels x forward delta 0.841 exact
  });

  test("flat tool with stepover > toolR caps run pitch at toolR", () => {
    // Base 9.428 (2-ring march at 3.81); generator flies 3
    // rings at pitch 3.175; model 11.865.
    const flatWide = { ...flat, stepover_mm: 3.81 };
    expect(incr(flatWide)).toBeCloseTo(12.251055, 6); // +forward-flat
    expect(incr(flatWide, true, 8)).toBeCloseTo(43.846872, 6); // 3x forward delta 0.386 exact
    expect(incr({ ...flatWide, kind: "drill" as const })).toBeCloseTo(
      12.251055,
      6,
    );
  });

  test("no cap when floorR >= stepover: flat and bull R0.50 unchanged", () => {
    expect(incr(flat)).toBeCloseTo(13.202339, 6); // forward-flat flown exact 13.202 (d854aa7b)
    expect(incr(makeBullNosePlanTool(6.35, 0.5, st))).toBeCloseTo(
      13.202339,
      6,
    );
  });

  test("narrow child: inner pitch rings clip to nothing, bull = flat", () => {
    expect(incr(bull2, false)).toBeCloseTo(2.486209, 6); // +forward-flat
    expect(incr(flat, false)).toBeCloseTo(2.486209, 6);
  });

  test("ball-nose / V-bit floorR is 0 — never capped at wide stepover", () => {
    const wide = { ...flat, stepover_mm: 3.81 };
    expect(incr({ ...wide, kind: "ball-nose" as const })).toBeCloseTo(
      9.732268, // +forward-flat
      6,
    );
    expect(
      incr({ ...wide, kind: "v-bit" as const, angle_deg: 90 }),
    ).toBeCloseTo(9.732268, 6); // +forward-flat
  });

  test("bull-nose with absent / NaN / >= R corner radius invents no cap", () => {
    const wide = { ...bull2, stepover_mm: 3.81 };
    const noRc: PlanTool = { ...wide };
    delete noRc.corner_radius_mm;
    for (const tool of [
      noRc,
      { ...wide, corner_radius_mm: Number.NaN },
      { ...wide, corner_radius_mm: 3.175 },
      { ...wide, corner_radius_mm: 4 },
    ]) {
      expect(incr(tool)).toBeCloseTo(9.732268, 6); // +forward-flat
    }
  });

  test("cross-shift: repeat pricing of the stored-form record is identical", () => {
    expect(incr(bull2)).toBe(incr(bull2));
    expect(incr(flat)).toBe(incr(flat));
  });
});
