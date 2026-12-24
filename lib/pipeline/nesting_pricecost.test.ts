// v428nestpricecost (NEd counterfactual pricing cost,
// Round 4) — M1 measurement + failing legs.
//
// Verify-first on base v4 87c0a65c (TMPDIR=tmp-scratch,
// node_modules copied from nestmotion sibling, never bun
// install; eight_parts bench STEP, cmdPlan full, same
// machine, load ~3-5 from sibling slices):
//   explicit false: 15.5 s wall, Plan A 4592.6, shelf
//     580x110 suggested.
//   default: 49.5 s (repeat under cpu-prof 60.8 s), nested
//     chosen, record shelf 4592.6 / nested 4669.0 (+76.4,
//     +1.66%), area -7.23%, combined 0.9432 — identical
//     verdict/record to the nestmotion landing pins.
//   Adjudication overhead is ~34 s, NOT mostly the
//   counterfactual Plan A pricing the brief named (~16 s
//   at nestmotion landing, faster load class): cpu-prof
//   inclusive shares of the 61.1 s profiled run —
//   packNested 39.2 s, of which pyRound/pyFormatFixed
//   35.5 s at layout.ts placedPoly construction: EVERY
//   candidate origin passing the score prune builds the
//   rounded placed polygon (~50-64 pts x 2 pyRound, each
//   a toPrecision(21) decimal expansion) BEFORE the
//   feasibility test, though only the feasible winner's
//   polygon is ever kept. priceCandidate (both layouts)
//   4.5 s inclusive; planTools 6.3 s total across SIX
//   calls (outer layout pre-plan + per counterfactual a
//   redundant identical pre-plan AND the priced final
//   plan + plan()'s re-plan of the chosen layout), ~1 s
//   each. classify ~8.8 s is common to both modes.
// Fix shape (M2, semantics-preserving only):
//   1. Defer placedPoly rounding until a candidate is
//      feasible (identical placements/polygons/record).
//   2. Share the outer layout's pre-plan profileDias into
//      both counterfactual layouts (same layers/settings/
//      plan id by construction — the CF pre-plan recomputes
//      the identical dias), skipping 2 planTools calls.
//   3. Reuse the chosen candidate's priced planJobLayers
//      result in plan() under a sha256 fingerprint of every
//      plan input (layers, parts, layout, material
//      thickness, settings, plan id): any config/material/
//      tool/layer change between layout() and plan() misses
//      the fingerprint and recomputes — stale reuse is
//      impossible by construction, never silent.
// Explicit false and single-part stay byte-identical (no
// record, no sharing, no reuse).
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/nesting_pricecost.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { ResolvedConfig } from "../model/config.ts";
import type { Job, PartInfo } from "../model/job.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import { packNested, type NestRect } from "./layout.ts";
import { layout, plan, type StageContext } from "./stages.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
type Obj = Record<string, any>;

const CONFIG: ResolvedConfig = {
  clamp_margin_mm: 15,
  material: null,
  grain_direction: null,
  cut_direction: null,
  min_tool_mm: 0,
  only: null,
  orientation_penalties: {
    flip: 0, hole_not_from_top: 0, no_plan: 0,
    pocket_not_from_top: 0, post_cnc_3d: 0,
    post_decision_needed: 0, post_drill_press: 0,
    post_hand_router: 0, post_router_table: 0,
  },
  orientation_tie_minutes: 0,
  pin_clearance_mm: 3,
  pin_diameter_mm: 6,
  tol_mm: 0.01,
  toolplan: {
    feed_mm_s: null, finish_allowance_mm: 0, finish_corners: false,
    max_corner_radius_mm: null, max_plans: 3, plunge_mm_s: null,
    spindle_rpm: 18000, standard_endmills_in: [],
    standard_endmills_mm: [3.175, 6.35, 12.7],
  },
  web_min_mm: 5,
  z_zero: "top",
  z_zero_source: "default",
  max_drill_mm: 20.0,
  post_method_overrides: {},
};

describe("packNested candidate rounding cost (eight_parts-class rounds)", () => {
  test("exact placements, wall time bounded (base: ~13 s on this fixture)", () => {
    const round = (name: string, d: number): NestRect => {
      const polygon: [number, number][] = [];
      for (let i = 0; i < 64; i++) {
        const a = (i / 64) * 2 * Math.PI;
        polygon.push([d / 2 + (d / 2) * Math.cos(a), d / 2 + (d / 2) * Math.sin(a)]);
      }
      return { name, w: d, d, tool_dia: 6.35, grain: null, polygon };
    };
    const rects: NestRect[] = [
      round("A", 60), round("B", 50),
      { name: "C", w: 70, d: 50, tool_dia: 6.35, grain: null },
      { name: "D", w: 80, d: 20, tool_dia: 6.35, grain: null },
      { name: "E", w: 40, d: 40, tool_dia: 6.35, grain: null },
      round("F", 50),
      { name: "G", w: 20, d: 12, tool_dia: 6.35, grain: null },
      { name: "H", w: 60, d: 60, tool_dia: 6.35, grain: null },
    ];
    const t0 = performance.now();
    const pl = packNested(rects, 10, 600, 90, 5);
    const ms = performance.now() - t0;
    console.log(`packNested rounds fixture: ${Math.round(ms)} ms`);
    // Exact base placements (87c0a65c): the optimisation
    // must not move a single origin/rotation/polygon.
    expect(pl.map((p) => ({
      name: p.name, x: p.x, y: p.y, w: p.w, d: p.d,
      rot: p.rotate_z, poly0: p.polygon[0], polyn: p.polygon.length,
    }))).toEqual([
      { name: "H", x: 6.35, y: 6.35, w: 60, d: 60, rot: 0, poly0: [6.35, 6.35], polyn: 4 },
      { name: "C", x: 84.06, y: 6.35, w: 50, d: 70, rot: 90, poly0: [134.06, 6.35], polyn: 4 },
      { name: "A", x: 151.77, y: 6.35, w: 60, d: 60, rot: 0, poly0: [211.77, 36.35], polyn: 64 },
      { name: "B", x: 229.48, y: 7.159, w: 50, d: 50, rot: 0, poly0: [279.48, 32.159], polyn: 64 },
      { name: "F", x: 294.807, y: 24.837, w: 50, d: 50, rot: 0, poly0: [344.807, 49.837], polyn: 64 },
      { name: "D", x: 358.304, y: 6.35, w: 80, d: 20, rot: 0, poly0: [358.304, 6.35], polyn: 4 },
      { name: "E", x: 456.014, y: 6.35, w: 40, d: 40, rot: 0, poly0: [456.014, 6.35], polyn: 4 },
      { name: "G", x: 362.517, y: 44.06, w: 20, d: 12, rot: 0, poly0: [362.517, 44.06], polyn: 4 },
    ]);
    // Cost bound: base measured 12.9 s (load ~3.5); the
    // deferred-rounding form keeps only feasibility work.
    expect(ms).toBeLessThan(4000);
  }, 120_000);
});

function makeJob(parts: [string, number, number, number][]): Job {
  const partInfos: PartInfo[] = parts.map(([name, w, d, h]) => ({
    name, label: name, flip_x: false, flip_y: false,
    footprint_mm: [w, d], height_mm: h, holes: [],
    layers: [`${name}__PROFILE_THRU`],
    pack_rotate_z_deg: 0, pocket_count: 0, profile_tool_dia_mm: null,
    rotate_z_deg: 0,
    stock: { thickness: h, x_min: 0, y_min: 0, x_max: w, y_max: d, z_min: 0, z_max: h },
    x_mm: null, y_mm: null, z_top: h,
  }));
  const layers = parts.map(([name, w, d, h]) => ({
    layer: `${name}__PROFILE_THRU`,
    part: name,
    operation: "profile",
    start_depth: 0,
    cut_depth: h,
    segment_count: 4,
    est: {
      perimeter_mm: 2 * (w + d),
      depth_mm: h,
      loop_count: 1,
      bbox_mm: [0, 0, w, d],
      start_mm: [w, d / 2],
      outward_mm: [1, 0],
      outline_segs: [[
        ["L", 0, 0, w, 0], ["L", w, 0, w, d],
        ["L", w, d, 0, d], ["L", 0, d, 0, 0],
      ]],
    },
  }));
  return {
    job_version: 2, job_id: "nesting-pricecost-test", cli_version: "test",
    created_at: "2026-12-24T00:00:00Z", source_step: "nest.step",
    source_step_sha256: "", units: "mm", clamp_margin_mm: 15,
    config_snapshot: null, z_zero: "top", z_zero_source: "default",
    material: null, parts: partInfos, layers, layout: [],
    spacing: null, suggested_material: null, usable_area_mm: null,
    registration_pins: null, tool_plan: { plans: [], error: null, chosen: "" },
    flags: [], outputs: [],
  } as unknown as Job;
}

describe("counterfactual pricing sharing + chosen-plan reuse", () => {
  let root = "";
  beforeAll(() => {
    mkdirSync(SCRATCH, { recursive: true });
    root = mkdtempSync(join(SCRATCH, "nesting-pricecost-"));
  });
  afterAll(() => {
    if (root) rmSync(root, { recursive: true, force: true });
  });
  let seq = 0;
  const ctxFor = (extra: Obj = {}): StageContext => {
    const dir = join(root, `job-${seq++}`);
    mkdirSync(dir, { recursive: true });
    return {
      dir: jobDirFromPath(dir),
      config: { ...CONFIG, ...extra },
      machine: null,
    } as unknown as StageContext;
  };
  const PARTS: [string, number, number, number][] = [
    ["A", 80, 80, 12], ["B", 80, 20, 12],
    ["C", 80, 20, 12], ["D", 80, 20, 12],
  ];
  const stats = async (): Promise<Obj> => {
    const mod = (await import("./stages.ts")) as Obj;
    expect(mod.nestingPriceStats).toBeDefined();
    return mod.nestingPriceStats;
  };

  test("default: both CF pre-plans shared, chosen plan reused in plan(), record = flown Plan A", async () => {
    const s = await stats();
    const shared0 = s.counterfactualPrePlanShared;
    const reused0 = s.chosenPlanReused;
    const ctx = ctxFor();
    const job = layout(ctx, makeJob(PARTS), {}) as Obj;
    expect(job.nesting).toBeDefined();
    expect(job.nesting.motion).not.toBeNull();
    // Both counterfactual layouts share the outer pre-plan.
    expect(s.counterfactualPrePlanShared - shared0).toBe(2);
    const planned = plan(ctx, job as Job, {}) as Obj;
    expect(s.chosenPlanReused - reused0).toBe(1);
    const chosen = planned.tool_plan.plans.find(
      (p: Obj) => p.id === planned.tool_plan.chosen,
    );
    const flown = chosen.cutting_seconds + chosen.change_seconds;
    const recorded = planned.nesting.chosen === "true_shape"
      ? planned.nesting.motion.nested_plan_a_seconds
      : planned.nesting.motion.shelf_plan_a_seconds;
    expect(flown).toBeCloseTo(recorded, 0);
  }, 120_000);

  test("hostile: config change between layout() and plan() refuses reuse, re-plans", async () => {
    const s = await stats();
    const reused0 = s.chosenPlanReused;
    const ctx = ctxFor();
    const job = layout(ctx, makeJob(PARTS), {}) as Obj;
    expect(job.nesting.motion).not.toBeNull();
    // Tool/feed change after pricing: fingerprint must miss.
    (ctx.config.toolplan as Obj).feed_mm_s = 5;
    const planned = plan(ctx, job as Job, {}) as Obj;
    expect(s.chosenPlanReused - reused0).toBe(0);
    expect(planned.tool_plan.plans.length).toBeGreaterThan(0);
  }, 120_000);

  test("hostile: material change between layout() and plan() refuses reuse", async () => {
    const s = await stats();
    const reused0 = s.chosenPlanReused;
    const ctx = ctxFor();
    const job = layout(ctx, makeJob(PARTS), {}) as Obj;
    job.material = { x: 600, y: 200, thickness: 18 };
    const planned = plan(ctx, job as Job, {}) as Obj;
    expect(s.chosenPlanReused - reused0).toBe(0);
    expect(planned.tool_plan.plans.length).toBeGreaterThan(0);
  }, 120_000);

  test("explicit false + single-part default: no record, no sharing, no reuse", async () => {
    const s = await stats();
    const shared0 = s.counterfactualPrePlanShared;
    const reused0 = s.chosenPlanReused;
    const ctxOff = ctxFor({ true_shape_nesting: false });
    const off = layout(ctxOff, makeJob(PARTS), {}) as Obj;
    expect(off.nesting).toBeUndefined();
    plan(ctxOff, off as Job, {});
    const ctxSingle = ctxFor();
    const single = layout(ctxSingle, makeJob([["A", 80, 50, 12]]), {}) as Obj;
    expect(single.nesting).toBeUndefined();
    plan(ctxSingle, single as Job, {});
    expect(s.counterfactualPrePlanShared - shared0).toBe(0);
    expect(s.chosenPlanReused - reused0).toBe(0);
  }, 120_000);
});
