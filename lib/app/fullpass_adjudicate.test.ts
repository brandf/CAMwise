// v428fullpassadjudicate — Dec 24 full-pass red-leg adjudication.
//
// Verify-first on base v4 e4cc4c97 (full pass on de096a58,
// hidden_files/fullpass_de096a58_2026-12-24.log), reproduced
// first-hand solo (flock harness locks, TMPDIR=tmp-scratch,
// node_modules copied boundaryraster sibling, never bun install):
//
// 1. harness v24 2 pass/3 fail + v28 3 pass/16 fail, identical to
//    the full-pass log. Decomposition: intended-change pins, not
//    bugs. real_container Plan A 814.7 (v428adaptivedefault pin,
//    probe-measured, harness never run in that slice) ->
//    811.3 = -2.2 v428nestdefault/nestmotion nested layout chosen
//    by default (shelf 813.5 vs nested 811.3, P02 x 85.05 ->
//    85.06 rotate 180, bounds x_max 131.05 -> 131.06) -1.2
//    v428chipthinning adaptive feed-up (validation T12
//    812.5 -> 811.3 in that slice). rc-material 851.5 -> 847.3
//    = -3.0 nesting (shelf 850.3) -1.2 chip-thinning. Motion
//    258.5 -> 258.1 (chip feed-up; moves unchanged 1991), sim
//    checkpoint bytes 73181156 -> 73152004, time
//    258.54093029960353 -> 258.1041467589366. Every other v28
//    failure cascades from test 0's pin assert throwing BEFORE
//    the manifest-only + workholding fixtures are created
//    (server log: 1 job dir scanned), so NONJOB/WH 404, toolpaths
//    never generate (motion diff reads 259.5 = |-1 - 258.5|),
//    sim/gcode rc=1. No jobs-API bug.
// 2. eight_parts regen toolpaths rc=1 side_b_plan_missing on a
//    FRESH plan: the sole bottom feature (P07 pocket depth
//    22.50) is already cut from side A (P07_P07__POCKET_D22.50),
//    synthesizeSideB flies nothing and flags ALREADY CUT, but
//    the generator guard only exempts a SIDE-B + NOT FLOWN flag,
//    so a correct no-program plan refuses as if pre-synthesis.
//    REAL BUG (synthesis/guard disagreement), leg below.
// 3. kookabus regen toolpaths rc=2 job_invalid: every
//    FLIP_REGISTRATION + SIDE_B op z_top 22 vs model 21.8.
//    Suggested material thickness is ceil(tallest part) = 22;
//    the B7 stock-top rule (lib/execution/stock_top.ts) says the
//    suggestion never sets the board — stock top is tallest cut
//    part 21.8 (facing depths agree: P02 11.9+9.9, P03 9+12.8).
//    Flip sheet thickness_mm copies the suggested thickness, so
//    writer (sheet thickness) and validator (stockTopMm)
//    disagree by the ceil. REAL BUG (producer), leg below.
// 4. machined regen sim rc=1 stock_extra 666.57, gcode-verify
//    cascades. Decomposition: plan A profile/through tool
//    EM3.17 leaves the 26x8 THROUGH_CUT slot slug core standing
//    on its tabs (plan B EM6.35 profile: extra 165.117, worst
//    cluster moves to the POCKET_D5.00 corner; delta 501.5 is
//    the slug-core class) + EM12.70 pocket corner residue
//    ~165 (rest NOT FLOWN named, analytic 415.4; rest-on plan
//    byte-identical toolpaths, extra unchanged). Slug clearing
//    vs separated-slug carve-out is the recorded windowweb
//    decision (sim_validate.ts decision record, Brandon's, not
//    implemented) — root-caused named residual, not fixed here,
//    never weakened.
//
// M2: decomposed re-pins (v23/v24/v28), synthesis disposition
// flag, flip thickness B7 rule; harness v24+v28 green solo,
// eight/kookabus toolpaths green, machined named residual.
//
// Run: bun test lib/app/fullpass_adjudicate.test.ts
import { describe, expect, test } from "bun:test";
import { buildFlipRegistration } from "../pipeline/flip_registration.ts";
import { synthesizeSideB } from "../pipeline/side_b.ts";
import type { Job } from "../model/job.ts";

type Obj = Record<string, any>;

function bottomPocket(): Obj {
  return {
    type: "pocket",
    side: "bottom",
    footprint_mm: [269.48, 67.06, 279.48, 71.06],
    depth_mm: 22.5,
    floor_z_mm: 22.5,
    area_mm2: 40,
  };
}

function eightLikeJob(): Job {
  return {
    job_id: "eight-like",
    flags: [],
    layers: [
      {
        layer: "P07_P07__POCKET_D22.50",
        part: "P07_P07",
        operation: "pocket",
        start_depth: 0,
        cut_depth: 22.5,
        est: { bbox_mm: [269.48, 67.06, 279.48, 71.06], area_mm2: 40, depth_mm: 22.5 },
      },
      {
        layer: "P07_P07__PROFILE_THRU",
        part: "P07_P07",
        operation: "profile",
        start_depth: 0,
        cut_depth: 30,
        est: { depth_mm: 30 },
      },
    ],
    parts: [
      { name: "P07_P07", height_mm: 30, z_top: 30, bottom_features: [bottomPocket()] },
    ],
    layout: [{ name: "P07_P07", x_mm: 240, y_mm: 30, w_mm: 60, d_mm: 40, sheet: 0 }],
    flip_registration: {
      status: "ready",
      sheets: [
        {
          sheet: 0,
          status: "ready",
          thickness_mm: 30,
          registration_holes: [{ x_mm: 10, y_mm: 10, diameter_mm: 6, depth_mm: 30 }],
        },
      ],
    },
  } as unknown as Job;
}

function kookaLikeJob(material: Obj | null): Job {
  return {
    job_id: "kooka-like",
    flags: [],
    material,
    suggested_material: { x: 480, y: 160, thickness: 22 },
    spacing: { pin_clearance_mm: 3 },
    registration_pins: null,
    layers: [],
    parts: [
      {
        name: "P01_P01",
        height_mm: 21.8,
        z_top: 21.8,
        bottom_features: [
          {
            type: "pocket",
            side: "bottom",
            footprint_mm: [60, 60, 90, 90],
            depth_mm: 2.2,
            floor_z_mm: 2.2,
            area_mm2: 900,
          },
        ],
      },
      { name: "P02_P02", height_mm: 11.9, z_top: 11.9, bottom_features: [] },
    ],
    layout: [
      { name: "P01_P01", x_mm: 40, y_mm: 40, w_mm: 100, d_mm: 80, sheet: 0 },
      { name: "P02_P02", x_mm: 200, y_mm: 40, w_mm: 80, d_mm: 60, sheet: 0 },
    ],
  } as unknown as Job;
}

describe("v428fullpassadjudicate", () => {
  test("eight: already-cut-only census records a SIDE-B NOT FLOWN disposition", () => {
    const job = eightLikeJob();
    const flew = synthesizeSideB(job, [{ layers: [], tools: [] } as never]);
    expect(flew).toBe(false);
    expect(job.flags.some((f) => f.includes("ALREADY CUT FROM SIDE A"))).toBe(true);
    // The generator guard exempts SIDE-B + NOT FLOWN; synthesis
    // must record that no program is required, with counts.
    const disposition = job.flags.find(
      (f) => f.includes("SIDE-B") && f.includes("NOT FLOWN"),
    );
    expect(disposition).toBeDefined();
    expect(disposition).toContain("already_cut=1");
  });

  test("hostile: eligible bottom feature flies, no disposition flag", () => {
    const job = eightLikeJob();
    // Remove the side-A pocket: the feature is now genuine
    // second-side work and must synthesise, never disposition.
    (job as Obj).layers = (job as Obj).layers.filter(
      (l: Obj) => l.operation !== "pocket",
    );
    const plan: Obj = {
      layers: [],
      tools: [
        {
          id: "EM6.35", kind: "endmill", dia_mm: 6.35, name: "EM",
          feed_mm_s: 20, plunge_mm_s: 5, spindle_rpm: 18000,
          stepdown_mm: 3, stepover_mm: 2.54, tool_number: 1,
        },
      ],
      cutting_seconds: 0,
      tool_changes: 0,
      tool_change_seconds: 0,
      total_seconds: 0,
    };
    const flew = synthesizeSideB(job, [plan as never]);
    expect(flew).toBe(true);
    expect(job.layers.some((l) => l.side === "bottom")).toBe(true);
    expect(
      job.flags.some((f) => f.includes("SIDE-B") && f.includes("NOT FLOWN")),
    ).toBe(false);
  });

  test("kookabus: suggested thickness never sets flip sheet thickness (B7)", () => {
    const flip = buildFlipRegistration(kookaLikeJob(null), { clamps: null });
    expect(flip?.status).toBe("ready");
    // Tallest part 21.8, suggested ceil 22: board top is 21.8.
    expect(flip!.sheets[0]!.thickness_mm).toBe(21.8);
    expect(flip!.sheets[0]!.registration_holes[0]!.depth_mm).toBe(21.8);
  });

  test("guard: explicit material thickness stands for flip sheet", () => {
    const flip = buildFlipRegistration(
      kookaLikeJob({ x: 480, y: 160, thickness: 25 }),
      { clamps: null },
    );
    expect(flip?.status).toBe("ready");
    expect(flip!.sheets[0]!.thickness_mm).toBe(25);
    expect(flip!.sheets[0]!.registration_holes[0]!.depth_mm).toBe(25);
  });
});
