// F3 (v427f3thicknessoptions): thickness options, DroneAll.
// A job whose parts have two thicknesses is today forced into
// one stock choice: layout() suggests ONE board at the tallest
// part's thickness (710 x 130 x 12 on the minimized case
// below, measured on v4 dab140b4) and the 4 mm parts are
// silently faced 8 mm down — no alternative is ever presented.
// The plan must present BOTH priced options — one board +
// facing vs a board per thickness — with their pricing (board
// dims/count, stock volume, facing removal, setups) and NO
// silent default: choice stays null until the operator picks
// (picking a default is Brandon's call, out of scope). The
// as-laid-out layout is the one-board option, labeled as such,
// not a chosen default. Single-thickness jobs and jobs with
// an explicit --material (the operator already chose stock)
// stay byte-identical: no thickness_options record, no flag.
//
// The case is minimized but reachable: DroneAll-shape parts
// (4 mm profile parts + 12 mm parts) driven through
// stages.layout() with the Foreman bed in the stage context,
// the F1 test's pattern. No layers, so profile tools are null
// and spacing is the gap floor.
//
// Run: bun test lib/pipeline/f3_thickness_options.test.ts
import { describe, test, expect } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ResolvedConfig } from "../model/config.ts";
import type { Job, PartInfo } from "../model/job.ts";
import { layout, type StageContext } from "./stages.ts";
import { buildReport } from "./multipart.ts";
import { formatJobHuman } from "../app/format.ts";

const REPO = new URL("../../", import.meta.url).pathname;
const SCRATCH = join(REPO, "..", "tmp-scratch");

const CONFIG: ResolvedConfig = {
  clamp_margin_mm: 15,
  material: null,
  grain_direction: null,
  cut_direction: null,
  min_tool_mm: 0,
  only: null,
  orientation_penalties: {
    flip: 0,
    hole_not_from_top: 0,
    no_plan: 0,
    pocket_not_from_top: 0,
    post_cnc_3d: 0,
    post_decision_needed: 0,
    post_drill_press: 0,
    post_hand_router: 0,
    post_router_table: 0,
  },
  orientation_tie_minutes: 0,
  pin_clearance_mm: 3,
  pin_diameter_mm: 6,
  tol_mm: 0.01,
  toolplan: {
    feed_mm_s: null,
    finish_allowance_mm: 0,
    finish_corners: false,
    max_corner_radius_mm: null,
    max_plans: 3,
    plunge_mm_s: null,
    spindle_rpm: 18000,
    standard_endmills_in: [],
    standard_endmills_mm: [],
  },
  web_min_mm: 5,
  z_zero: "top",
  z_zero_source: "default",
  max_drill_mm: 20.0,
  post_method_overrides: {},
};

const BED = { width_mm: 1222.4, depth_mm: 1222.4 };
const MARGIN = 15;

/** Minimized DroneAll-shape parts: [name, w, d, height]. */
const DRONE: [string, number, number, number][] = [
  ["thin_a", 200, 80, 4],
  ["thin_b", 180, 60, 4],
  ["thick_a", 150, 100, 12],
  ["thick_b", 120, 90, 12],
];

function makeJob(parts: [string, number, number, number][]): Job {
  const partInfos: PartInfo[] = parts.map(([name, w, d, h]) => ({
    name,
    label: name,
    flip_x: false,
    flip_y: false,
    footprint_mm: [w, d],
    height_mm: h,
    holes: [],
    layers: [],
    pack_rotate_z_deg: 0,
    pocket_count: 0,
    profile_tool_dia_mm: null,
    rotate_z_deg: 0,
    stock: { thickness: h, x_min: 0, y_min: 0, x_max: w, y_max: d, z_min: 0, z_max: h },
    x_mm: null,
    y_mm: null,
    z_top: h,
  }));
  return {
    job_version: 2,
    job_id: "f3-thickness-test",
    cli_version: "test",
    created_at: "2026-12-22T00:00:00Z",
    source_step: "DroneAll.step",
    source_step_sha256: "",
    units: "mm",
    clamp_margin_mm: MARGIN,
    config_snapshot: null,
    z_zero: "top",
    z_zero_source: "default",
    material: null,
    parts: partInfos,
    layers: [],
    layout: [],
    spacing: null,
    suggested_material: null,
    tool_plan: { plans: [], error: null, chosen: "" },
    toolpaths: null,
    workholding: null,
    gcode: [],
    sim: null,
    validation: null,
    flags: [],
    cut_order: [],
    inputs_embedded: false,
    registration_pins: null,
    usable_area_mm: null,
    machine_profile: null,
    outputs: [],
  } as unknown as Job;
}

function runLayout(
  parts: [string, number, number, number][],
  opts: { material?: { x: number; y: number; thickness: number } } = {},
): Job {
  mkdirSync(SCRATCH, { recursive: true });
  const dir = mkdtempSync(join(SCRATCH, "f3-thickness-"));
  try {
    const ctx = {
      kernel: undefined,
      config: CONFIG,
      dir: jobDirFromPath(dir),
      machine: { bed: BED },
    } as unknown as StageContext;
    return layout(ctx, makeJob(parts), opts);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function optionsOf(job: Job): any {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (job as any).thickness_options;
}

describe("F3 thickness options", () => {
  test("two thicknesses: both priced options presented, no silent default", () => {
    const job = runLayout(DRONE);
    const opts = optionsOf(job);
    expect(opts).toBeDefined();
    expect(opts.part_thicknesses_mm).toEqual([4, 12]);
    // No silent default: the choice is explicitly unmade.
    expect(opts.choice).toBeNull();
    expect(opts.options.length).toBe(2);

    // Option 1: one board + facing — the as-laid-out layout.
    const one = opts.options.find((o: { id: string }) => o.id === "one_board_facing");
    expect(one).toBeDefined();
    expect(one.boards.length).toBe(1);
    expect(one.boards[0].material).toEqual({ x: 710, y: 130, thickness: 12 });
    expect(one.boards[0].material).toEqual(job.suggested_material);
    expect([...one.boards[0].parts].sort()).toEqual(["thick_a", "thick_b", "thin_a", "thin_b"]);
    expect(one.board_count).toBe(1);
    expect(one.setups).toBe(1);
    expect(one.stock_volume_mm3).toBe(710 * 130 * 12);
    // The 4 mm parts face 8 mm down (bbox-area removal).
    expect([...one.facing_parts].sort()).toEqual(["thin_a", "thin_b"]);
    expect(one.facing_removal_bbox_mm3).toBe((200 * 80 + 180 * 60) * 8);

    // Option 2: a board per thickness — no facing, two setups.
    const per = opts.options.find((o: { id: string }) => o.id === "per_thickness_boards");
    expect(per).toBeDefined();
    expect(per.boards.length).toBe(2);
    expect(per.board_count).toBe(2);
    expect(per.setups).toBe(2);
    const thin = per.boards.find((b: { material: { thickness: number } }) => b.material.thickness === 4);
    const thick = per.boards.find((b: { material: { thickness: number } }) => b.material.thickness === 12);
    expect(thin.material).toEqual({ x: 420, y: 110, thickness: 4 });
    expect([...thin.parts].sort()).toEqual(["thin_a", "thin_b"]);
    expect(thick.material).toEqual({ x: 310, y: 130, thickness: 12 });
    expect([...thick.parts].sort()).toEqual(["thick_a", "thick_b"]);
    expect(per.stock_volume_mm3).toBe(420 * 110 * 4 + 310 * 130 * 12);
    expect(per.facing_parts).toEqual([]);
    expect(per.facing_removal_bbox_mm3).toBe(0);
    // The pricing actually discriminates: two boards buy less
    // stock volume but cost an extra setup.
    expect(per.stock_volume_mm3).toBeLessThan(one.stock_volume_mm3);

    // Loud flag naming both options and the unmade choice.
    const flag = job.flags.find((f) => f.startsWith("THICKNESS OPTIONS:"));
    expect(flag).toBeDefined();
    expect(flag).toContain("one board + facing");
    expect(flag).toContain("per-thickness boards");
    expect(flag).toContain("no default chosen");
  });

  test("report + job summary present both options, choice unmade", () => {
    const job = runLayout(DRONE);
    const report = buildReport({
      stem: "DroneAll",
      material: null,
      usable: null,
      margin: MARGIN,
      suggestedMaterial: job.suggested_material,
      placements: job.layout.map((pl) => ({
        name: pl.name,
        x: pl.x_mm - MARGIN,
        y: pl.y_mm - MARGIN,
        w: pl.w_mm,
        d: pl.d_mm,
        rotate_z: pl.rotate_z_deg,
      })),
      gap: 10,
      webMin: 5,
      profileToolSource: "fit-rule maxima (no merged plan)",
      profileDias: {},
      prepared: job.parts.map((p) => ({ prefix: p.name })),
      spacingCheck: null,
      twoSided: false,
      regPins: [],
      pinNote: null,
      partsOut: job.parts,
      toolPlan: { plans: [], error: null },
      combinedFlags: job.flags,
      bed: BED,
      sheets: job.sheets ?? [],
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      thicknessOptions: optionsOf(job) ?? null,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);
    expect(report).toContain("Thickness options");
    expect(report).toContain("one board + facing");
    expect(report).toContain("per-thickness boards");
    expect(report).toContain("no default chosen");

    const human = formatJobHuman(job as unknown as Record<string, unknown>, "/tmp/job");
    expect(human).toContain("thickness options:");
    expect(human).toContain("one board + facing");
    expect(human).toContain("per-thickness boards");
    expect(human).toContain("no default chosen");
  });

  test("single thickness: no options record, no flag (unchanged)", () => {
    const job = runLayout([
      ["a", 200, 150, 12],
      ["b", 180, 120, 12],
    ]);
    expect(optionsOf(job)).toBeUndefined();
    expect(job.flags.some((f) => f.startsWith("THICKNESS OPTIONS:"))).toBe(false);
  });

  test("near-equal heights within tolerance: no options record", () => {
    const job = runLayout([
      ["a", 200, 150, 12],
      ["b", 180, 120, 12.04],
    ]);
    expect(optionsOf(job)).toBeUndefined();
  });

  test("hostile non-finite height: no NaN pricing record", () => {
    const job = runLayout([
      ["a", 200, 150, Number.NaN],
      ["b", 180, 120, 12],
    ]);
    expect(optionsOf(job)).toBeUndefined();
  });

  test("explicit material: operator already chose stock, no options", () => {
    const job = runLayout(DRONE, { material: { x: 800, y: 400, thickness: 12 } });
    expect(optionsOf(job)).toBeUndefined();
    expect(job.flags.some((f) => f.startsWith("THICKNESS OPTIONS:"))).toBe(false);
  });
});
