// v426producerstatsseams: verbatim-copy producer seams still
// propagate stored vcarve stats (descriptorproducerstats §4.2
// residual). That slice guards the classify merge fold + the
// layout stage; the remaining copy paths — classify addLayer
// first-copy spread, classify/orient/multipart rest spreads,
// assemble/manifest rest spreads, and plan() on a stored job
// without layout — spread the est verbatim, so hostile stats
// (NaN/negative/huge feed/count/depth) reach the planner and
// the published job untouched. Census on base 19d97c2: a
// hostile stored vcarve layer through plan() keeps every
// hostile stat and Plan A prices NaN; assembleSinglePart
// publishes them verbatim. Legit stats price 474.1, absent
// stats 7.8 (the fallback the hostile record must drop to).
//
// The pins below drive the two exported seams (plan,
// assembleSinglePart); the internal copy seams (addLayer
// first-copy, classify assemble, orient, multipart
// prefixLayers, assembleJob's JSON clone) share the same
// sanitize helper and are census-verified in the battery log.
// Caps mirror descriptorproducerstats / the consumer guard:
// summed length 0..1e6, count int 1..10000, summed depth
// 0..1000/run, flat dia 0<dia<=10000; a legit sum past a cap
// drops to the absent fallback (the pinned tradeoff).
//
// Run: bun test lib/pipeline/vcarve_stats_seams.test.ts
import { describe, test, expect, beforeAll } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { plan } from "./stages.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import { assembleSinglePart } from "../app/assemble.ts";
import type { Job, LayerEstimate, ResolvedConfig } from "../model/index.ts";

const SCRATCH = join(
  new URL("../../", import.meta.url).pathname,
  "..",
  "tmp-scratch",
  "v426producerstatsseams-test",
);

// The stages.test.ts CONFIG literal (Python DEFAULTS).
const CONFIG: ResolvedConfig = {
  clamp_margin_mm: 15,
  material: null,
  grain_direction: null,
  cut_direction: null,
  min_tool_mm: 0,
  only: null,
  orientation_penalties: {
    flip: 25.0,
    hole_not_from_top: 0.5,
    no_plan: 60.0,
    pocket_not_from_top: 5.0,
    post_cnc_3d: 30.0,
    post_decision_needed: 5.0,
    post_drill_press: 3.0,
    post_hand_router: 3.0,
    post_router_table: 2.0,
  },
  orientation_tie_minutes: 0.5,
  pin_clearance_mm: 3,
  pin_diameter_mm: 6,
  tol_mm: 0.01,
  toolplan: {
    feed_mm_s: null,
    finish_allowance_mm: 0.5,
    finish_corners: true,
    max_corner_radius_mm: null,
    max_plans: 3,
    plunge_mm_s: null,
    spindle_rpm: 20000,
    standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625],
    standard_endmills_mm: [1.0, 0.8, 0.5],
    stepdown_mm: 3.0,
    stepover_pct: 40,
    tool_change_seconds: 300,
    tabs: { enabled: true, count: 4, length_mm: 5.0, thickness_mm: 3.0 },
    max_endmill_ratio: 1 / 6,
    max_endmill_floor_mm: 6.35,
  },
  web_min_mm: 5,
  z_zero: "top",
  z_zero_source: "default",
  max_drill_mm: 20.0,
  post_method_overrides: {},
};

const STAT_KEYS = [
  "centerline_feed_mm",
  "centerline_runs",
  "centerline_first_depth_mm",
  "centerline_last_depth_mm",
  "centerline_across_mm",
  "flat_feed_mm",
  "flat_plunges",
  "flat_across_mm",
  "flat_boundary_feed_mm",
  "flat_boundary_plunges",
  "flat_strip_feed_mm",
  "flat_strip_plunges",
  "flat_strip_across_mm",
  "vcarve_entry_mm",
  "flat_endmill_dia_mm",
] as const;

function baseEst(): LayerEstimate {
  return {
    area_mm2: 1558.377,
    bbox_mm: [32, 45, 115, 95],
    min_width_mm: 8,
    depth_mm: 6,
    perimeter_mm: 235.389,
    vbit_angle_deg: 90,
    vbit_dia_mm: 12,
  };
}

function legitEst(): LayerEstimate {
  return {
    ...baseEst(),
    centerline_feed_mm: 95.431,
    centerline_runs: 7,
    centerline_first_depth_mm: 19.848,
    centerline_last_depth_mm: 10.16,
    centerline_across_mm: 173.434,
    flat_feed_mm: 4409.88,
    flat_plunges: 77,
    flat_across_mm: 9.448,
    flat_boundary_feed_mm: 114.597,
    flat_boundary_plunges: 1,
    vcarve_entry_mm: 50,
    flat_endmill_dia_mm: 3.175,
  };
}

function hostileEst(): LayerEstimate {
  return {
    ...baseEst(),
    centerline_feed_mm: NaN,
    centerline_runs: 1e9,
    centerline_first_depth_mm: -5,
    flat_feed_mm: -100,
    flat_plunges: 2.5,
    flat_boundary_feed_mm: 1e12,
    flat_boundary_plunges: 1,
    flat_strip_feed_mm: 10,
    flat_strip_plunges: 0,
    vcarve_entry_mm: Infinity,
    flat_endmill_dia_mm: NaN,
  };
}

function mkJob(est: LayerEstimate): Job {
  return {
    job_version: 2,
    job_id: "probe",
    cli_version: "x",
    created_at: "",
    source_step: "",
    source_step_sha256: "",
    units: "mm",
    clamp_margin_mm: 15,
    config_snapshot: null,
    z_zero: "top",
    material: null,
    parts: [
      {
        name: "P01_P01",
        label: "P01",
        flip_x: false,
        flip_y: false,
        footprint_mm: [83, 50],
        height_mm: 12,
        holes: [],
        layers: ["P01_P01__VCARVE_D6"],
        pocket_count: 0,
        profile_tool_dia_mm: 0,
        rotate_z_deg: 0,
        pack_rotate_z_deg: 0,
        stock: {
          x_min: 0,
          y_min: 0,
          x_max: 83,
          y_max: 50,
          z_min: 0,
          z_max: 12,
          thickness: 12,
        },
        x_mm: 0,
        y_mm: 0,
        z_top: 12,
      },
    ],
    layers: [
      {
        layer: "P01_P01__VCARVE_D6",
        part: "P01_P01",
        operation: "vcarve",
        start_depth: 0,
        cut_depth: 6,
        segment_count: 1,
        est,
      },
    ],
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
    cut_order: ["drill", "pocket", "profile"],
    inputs_embedded: false,
    machine_profile: null,
    outputs: [],
    registration_pins: null,
    usable_area_mm: null,
  } as unknown as Job;
}

let seq = 0;
function runPlan(est: LayerEstimate): Job {
  const dirPath = join(SCRATCH, `job-${seq++}`);
  rmSync(dirPath, { recursive: true, force: true });
  mkdirSync(dirPath, { recursive: true });
  return plan(
    { kernel: null as never, config: CONFIG, dir: jobDirFromPath(dirPath) },
    mkJob(est),
    {},
  );
}

function runAssemble(est: LayerEstimate): { flatEst: LayerEstimate; job: Job } {
  const tmp = join(SCRATCH, `asm-${seq++}`);
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  const job = mkJob(est);
  const flat = assembleSinglePart(
    job,
    {
      z_top: 12,
      stock: {},
      holes: [],
      pocket_count: 0,
      post_process: [],
      suggested_material: null,
    } as never,
    {
      tmpdir: tmp,
      jobId: "probe",
      sourceStep: "x.step",
      sourceStepSha256: "",
      configSnapshot: { z_zero: "top" },
      inputsEmbedded: false,
      machineProfile: null,
      stepSource: null,
      partsSource: null,
      config: CONFIG,
    } as never,
    "manifest",
  ) as { layers: { est: LayerEstimate }[] };
  return { flatEst: flat.layers[0]!.est, job };
}

beforeAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
  mkdirSync(SCRATCH, { recursive: true });
});

describe("vcarve stat producer seams (v426producerstatsseams)", () => {
  test("plan() on a stored job without layout drops hostile stats to the absent fallback", () => {
    const out = runPlan(hostileEst());
    const est = out.layers[0]!.est;
    for (const k of STAT_KEYS) expect(est[k]).toBeUndefined();
    // Design fields are never touched.
    expect(est.vbit_angle_deg).toBe(90);
    expect(est.vbit_dia_mm).toBe(12);
    const total = out.tool_plan.plans[0]!.cutting_seconds;
    expect(Number.isFinite(total)).toBe(true);
    // Same price as the absent-stats record (census: 7.8).
    expect(total).toBe(runPlan(baseEst()).tool_plan.plans[0]!.cutting_seconds);
  });

  test("plan() legit stats byte-identical, price unmoved", () => {
    const est = legitEst();
    const out = runPlan(est);
    expect(out.layers[0]!.est).toEqual(legitEst());
    expect(out.tool_plan.plans[0]!.cutting_seconds).toBe(474.1);
  });

  test("plan() absent stats unchanged", () => {
    const out = runPlan(baseEst());
    expect(out.layers[0]!.est).toEqual(baseEst());
    expect(out.tool_plan.plans[0]!.cutting_seconds).toBe(7.8);
  });

  test("plan() subordinate poison drops alone, group stands", () => {
    const est = legitEst();
    est.centerline_across_mm = NaN;
    est.flat_across_mm = -1;
    const out = runPlan(est);
    const e = out.layers[0]!.est;
    expect(e.centerline_across_mm).toBeUndefined();
    expect(e.flat_across_mm).toBeUndefined();
    expect(e.centerline_feed_mm).toBe(95.431);
    expect(e.flat_feed_mm).toBe(4409.88);
  });

  test("plan() past-cap and partial groups drop whole (cap tradeoff)", () => {
    const pastCap = legitEst();
    pastCap.centerline_feed_mm = 2e6;
    const out1 = runPlan(pastCap);
    expect(out1.layers[0]!.est.centerline_feed_mm).toBeUndefined();
    expect(out1.layers[0]!.est.centerline_runs).toBeUndefined();
    expect(out1.layers[0]!.est.flat_feed_mm).toBe(4409.88);

    const partial = baseEst();
    partial.flat_feed_mm = 1000;
    const out2 = runPlan(partial);
    expect(out2.layers[0]!.est.flat_feed_mm).toBeUndefined();
  });

  test("plan() zero-feed dot stands (plausible measured geometry)", () => {
    const est = baseEst();
    est.centerline_feed_mm = 0;
    est.centerline_runs = 1;
    const out = runPlan(est);
    expect(out.layers[0]!.est.centerline_feed_mm).toBe(0);
    expect(out.layers[0]!.est.centerline_runs).toBe(1);
  });

  test("assembleSinglePart publishes no hostile stats, job record unmutated", () => {
    const { flatEst, job } = runAssemble(hostileEst());
    for (const k of STAT_KEYS) expect(flatEst[k]).toBeUndefined();
    expect(flatEst.vbit_angle_deg).toBe(90);
    // The published copy is cleaned; the caller's Job is not
    // rewritten by the assembly seam.
    expect(job.layers[0]!.est.centerline_runs).toBe(1e9);
  });

  test("assembleSinglePart legit stats byte-identical", () => {
    const { flatEst } = runAssemble(legitEst());
    expect(flatEst).toEqual(legitEst());
  });

  test("assembleSinglePart absent stats unchanged", () => {
    const { flatEst } = runAssemble(baseEst());
    expect(flatEst).toEqual(baseEst());
  });
});
