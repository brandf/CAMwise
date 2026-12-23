// v428validation4sidebpin M1 — repro + failing regression.
//
// Verify-first on base v4 ad0d4ea4 (probe, tmp-scratch, exact
// validation-section-4 recipes): the F2 side-B synthesis
// (bottomcensus/flipreg/sidebtoolpaths) moved three §4 jobs
// and the §4 pins never followed (proof-scope miss — the
// side-B slices never ran validation-4):
//   * test 3 two_part --mode full: layers 6 -> 8
//     (+FLIP_REGISTRATION_D6.00 side A,
//      +P02_P02__SIDE_B_POCKET_D3.00 side B for the bottom
//      pocket); flags still 2.
//   * test 13 real_container no --auto: layers 7 -> 16
//     (+FLIP_REGISTRATION_D6.00, +8x P02_P02__SIDE_B_DRILL_
//      D2.25_D1.55[_2.._8]; the two bottom pockets are
//      non-rectangular and NOT flown); flags 17 -> 18
//     (+1 SIDE-B POCKET NOT FLOWN).
//   * test 24 kookabus --mode full: layers 21 -> 38
//     (+FLIP_REGISTRATION_D6.00, +12 SIDE_B pockets
//      P03 D3.30 / P01 D15.00+D17.50+D21.20 / P02 D7.40x6+
//      D7.70+D10.12, +4x P01 SIDE_B_DRILL_D3.40_D1.45);
//     flags 192 -> 195 (+3 SIDE-B POCKET NOT FLOWN, one per
//     part); Plan A tools +EM4.76/EM1.59/EM3.17, changes
//     4 -> 8, total 9546.7 -> 13484.8 s (added layers
//     2738.1 s + 4 changes x 300 s = 3938.1).
// Not a regression: intended side-B synthesis. Residual
// inconsistency this test pins: a flown bottom feature's
// classify flag still says "no toolpath emitted in this
// setup; cut as second-side work after a flip" while the
// plan now emits its SIDE_B layer in the flipped setup.
// M2: synthesizeSideB rewrites the flown feature's own flag
// to name its side-B layer; not-flown and other-part flags
// stay byte-identical. §4 tests 3/13/24 re-pin at the
// measured values with the side-B layer names explicit.
//
// Run: bun test lib/pipeline/side_b_flag_consistency.test.ts
import { describe, expect, test } from "bun:test";
import { synthesizeSideB } from "./side_b.ts";

const POCKET_FLAG =
  "[P01_P01] POCKET NOT FROM TOP (second-side pocket, cavity opens downward): " +
  "footprint (10.00,10.00)..(40.00,40.00) 30.00x30.00 mm, floor Z 4.00, " +
  "depth 4.00 from the bottom face — no toolpath emitted in this setup; " +
  "cut as second-side work after a flip";
const DRILL_FLAG =
  "[P01_P01] HOLE NOT FROM TOP (blind_bottom): dia 6.00 at (50.00,20.00) " +
  "Z 0.00..5.00, depth 5.00 from the bottom face — second-side drill, " +
  "no toolpath emitted in this setup; cut as second-side work after a flip";
const NOT_FLOWN_FLAG =
  "[P01_P01] POCKET NOT FROM TOP (second-side pocket, cavity opens downward): " +
  "footprint (60.00,10.00)..(80.00,30.00) 20.00x20.00 mm, floor Z 3.00, " +
  "depth 3.00 from the bottom face — no toolpath emitted in this setup; " +
  "cut as second-side work after a flip";
// Hostile: same footprint/depth text as the flown pocket but
// another part's flag — must never be rewritten.
const OTHER_PART_FLAG = POCKET_FLAG.replace("[P01_P01]", "[P02_P02]");

function syntheticJob(): Record<string, any> {
  return {
    layers: [
      {
        layer: "P01_P01__PROFILE_THRU",
        part: "P01_P01",
        operation: "profile",
        start_depth: 0,
        cut_depth: 12,
        segment_count: 4,
        est: {},
      },
    ],
    parts: [
      {
        name: "P01_P01",
        bottom_features: [
          {
            type: "pocket",
            side: "bottom",
            footprint_mm: [10, 10, 40, 40],
            depth_mm: 4,
            floor_z_mm: 4,
            area_mm2: 900,
          },
          {
            type: "drill",
            side: "bottom",
            footprint_mm: [47, 17, 53, 23],
            centre_mm: [50, 20],
            dia_mm: 6,
            depth_mm: 5,
            floor_z_mm: 5,
          },
          {
            // Non-rectangular (area << bbox): not flown.
            type: "pocket",
            side: "bottom",
            footprint_mm: [60, 10, 80, 30],
            depth_mm: 3,
            floor_z_mm: 3,
            area_mm2: 100,
          },
        ],
      },
    ],
    layout: [{ name: "P01_P01", sheet: 0 }],
    flags: [POCKET_FLAG, DRILL_FLAG, NOT_FLOWN_FLAG, OTHER_PART_FLAG],
    flip_registration: {
      sheets: [
        {
          sheet: 0,
          status: "ready",
          thickness_mm: 12,
          registration_holes: [
            { x_mm: 5, y_mm: 5, diameter_mm: 6 },
            { x_mm: 95, y_mm: 55, diameter_mm: 6 },
          ],
        },
      ],
    },
  };
}

function syntheticPlan(): Record<string, any> {
  return {
    tools: [
      {
        id: "EM6.35",
        kind: "endmill",
        dia_mm: 6.35,
        name: "End Mill 6.35 mm",
        feed_mm_s: 20,
        plunge_mm_s: 5,
        spindle_rpm: 20000,
        stepdown_mm: 3,
        stepover_mm: 2.54,
        tool_number: 1,
      },
    ],
    layers: [
      {
        layer: "P01_P01__PROFILE_THRU",
        operation: "profile",
        kind: "endmill",
        tool_id: "EM6.35",
        seconds: 60,
        allowance_mm: 0,
        overcut_mm_per_side: 0,
        tabs: null,
        note: "",
      },
    ],
    cutting_seconds: 60,
    tool_changes: 0,
    change_seconds: 0,
    tool_change_seconds: 300,
  };
}

describe("side-B flag consistency (v428validation4sidebpin)", () => {
  test("flown pocket/drill flags name their SIDE_B layer; not-flown + other-part flags unchanged", () => {
    const job = syntheticJob();
    const plan = syntheticPlan();
    expect(synthesizeSideB(job as any, [plan as any])).toBe(true);
    const names = job.layers.map((l: any) => l.layer);
    expect(names).toContain("FLIP_REGISTRATION_D6.00");
    expect(names).toContain("P01_P01__SIDE_B_POCKET_D4.00");
    expect(names).toContain("P01_P01__SIDE_B_DRILL_D6.00_D5.00");

    const pocketFlag = job.flags.find((f: string) =>
      f.startsWith("[P01_P01] POCKET NOT FROM TOP") && f.includes("(10.00,10.00)"),
    )!;
    expect(pocketFlag).not.toContain("no toolpath emitted");
    expect(pocketFlag).toContain("P01_P01__SIDE_B_POCKET_D4.00");

    const drillFlag = job.flags.find((f: string) =>
      f.startsWith("[P01_P01] HOLE NOT FROM TOP"),
    )!;
    expect(drillFlag).not.toContain("no toolpath emitted");
    expect(drillFlag).toContain("P01_P01__SIDE_B_DRILL_D6.00_D5.00");

    // Not flown: the classify flag stays true, byte-identical,
    // and the SIDE-B POCKET NOT FLOWN flag names it.
    expect(job.flags).toContain(NOT_FLOWN_FLAG);
    expect(
      job.flags.some((f: string) => f.includes("SIDE-B POCKET NOT FLOWN")),
    ).toBe(true);
    // Hostile other-part flag with identical geometry text.
    expect(job.flags).toContain(OTHER_PART_FLAG);
  });
});
