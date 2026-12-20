// Missing ring bbox (islandhostinfer §4.3, v426ringbboxemit):
// fresh classify emits loop_rings[].bbox_mm ONLY on a loop
// carrying island(s) (v426loopislandattr conditional emission),
// so on a multi-loop pocket layer the sibling loops carry no
// bbox. A stored/hand record stripped of islands[].loop_index
// + wall_gap_mm therefore cannot exclude the sibling loops by
// containment, and host inference (islandhostinfer) cannot
// fire unless every loop happened to carry an island at
// classify time.
//
// Census on base 19d97c2 (probe
// ~/workspace/tmp-scratch/v426ringbboxemit/probe.ts): f13
// POCKET_D3.00 (2 loops, no island) rings bbox [null, null],
// POCKET_D6.00 (1 island loop) bbox [[-50,-25,0,25]]; machined
// 3 pocket rings + THROUGH_CUT ring all null; container /
// donut / eight_parts pocket rings all null. Stored five-job
// job.json: 0 loop_rings, 0 islands (old stored form).
//
// Fix pinned here: every fresh POCKET loop_rings record
// carries its loop's own bbox_mm (3 dp, the island-loop form
// unchanged); THROUGH_CUT rings stay bbox-less (no islands,
// no inference consumer — §4 residual). Layout translation
// already shifts any ring bbox (stages.ts), and the estimator
// consistency gate already accepts a valid ring bbox, so no
// consumer change is owed in this tree; the inference
// consumer is islandhostinfer (DONE awaiting stack).
//
// Run: bun test lib/pipeline/ring_bbox_emit.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { classifyStep, type PartManifest } from "./classify.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ResolvedConfig } from "../model/config.ts";
import { estFinish, makeEndmill, toolplanSettings, type PlanInputLayer } from "./toolplan.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import type { ToolplanConfig } from "../model/index.ts";

const REPO = new URL("../../", import.meta.url).pathname;
const TMP = join(REPO, "../tmp-scratch/v426ringbboxemit-test");

const CONFIG: ResolvedConfig = {
  clamp_margin_mm: 15,
  material: null,
  grain_direction: null,
  cut_direction: null,
  min_tool_mm: 0,
  only: null,
  orientation_penalties: {
    flip: 0, hole_not_from_top: 0, no_plan: 0, pocket_not_from_top: 0,
    post_cnc_3d: 0, post_decision_needed: 0, post_drill_press: 0,
    post_hand_router: 0, post_router_table: 0,
  },
  orientation_tie_minutes: 0,
  pin_clearance_mm: 3,
  pin_diameter_mm: 6,
  tol_mm: 0.01,
  toolplan: {
    feed_mm_s: null, finish_allowance_mm: 0, finish_corners: false,
    max_corner_radius_mm: null, max_plans: 3, plunge_mm_s: null,
    spindle_rpm: 18000, standard_endmills_in: [], standard_endmills_mm: [],
  },
  web_min_mm: 5,
  z_zero: "top",
  z_zero_source: "default",
  max_drill_mm: 20.0,
  post_method_overrides: {},
};

let kernel: Kernel;
const teardown = createKernelTeardown();
let f13: PartManifest;
let machined: PartManifest;

async function classify(name: string, step: string): Promise<PartManifest> {
  const dir = join(TMP, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const r = await teardown.track(classifyStep(kernel, join(REPO, step), CONFIG, jobDirFromPath(dir), {
    normalizeZ: true,
  }));
  return r.parts[0]!;
}

beforeAll(async () => {
  kernel = await createKernel();
  f13 = await classify("f13", "test/f13_step_circles.step");
  machined = await classify("machined", "test/machined.step");
}, 120000);

afterAll(() => {
  teardown.dispose(kernel);
});

describe("fresh pocket loop_rings carry every loop's bbox_mm", () => {
  test("f13 multi-loop island-less layer: both sibling rings carry distinct bboxes unioning to the layer bbox", () => {
    const d3 = f13.layers.find((l) => l.layer === "POCKET_D3.00")!;
    const rings = d3.est.loop_rings!;
    expect(rings.length).toBe(2);
    for (const r of rings) expect(r.bbox_mm).toBeDefined();
    expect(rings[0]!.bbox_mm).not.toEqual(rings[1]!.bbox_mm);
    const union = [
      Math.min(...rings.map((r) => r.bbox_mm![0])),
      Math.min(...rings.map((r) => r.bbox_mm![1])),
      Math.max(...rings.map((r) => r.bbox_mm![2])),
      Math.max(...rings.map((r) => r.bbox_mm![3])),
    ];
    expect(union).toEqual(d3.est.bbox_mm!);
  });

  test("f13 island loop bbox + attribution unchanged", () => {
    const d6 = f13.layers.find((l) => l.layer === "POCKET_D6.00")!;
    expect(d6.est.loop_rings![0]!.bbox_mm).toEqual([-50, -25, 0, 25]);
    expect(d6.est.islands![0]!.loop_index).toBe(0);
    expect(d6.est.islands![0]!.wall_gap_mm).toBeCloseTo(10, 9); // suite-debt: exact-emission float, not a value change
    expect(d6.est.islands![0]!.bbox_mm).toEqual([-40, -15, -10, 15]);
  });

  test("machined single-loop pockets: ring bbox equals the layer bbox; THROUGH_CUT ring stays bbox-less", () => {
    for (const l of machined.layers) {
      const rings = l.est.loop_rings ?? [];
      if (l.operation === "pocket") {
        expect(rings.length).toBeGreaterThan(0);
        for (const r of rings) expect(r.bbox_mm).toEqual(l.est.bbox_mm!);
      }
      if (l.layer === "THROUGH_CUT") {
        for (const r of rings) expect(r.bbox_mm).toBeUndefined();
      }
    }
  });

  test("stripped-record reach: an island inside one fresh sibling ring is contained by exactly that ring", () => {
    // The islandhostinfer consumer shape: loop_index +
    // wall_gap_mm stripped, every ring bbox present => the
    // non-host loops are excluded by containment. On base
    // the sibling bboxes are absent and no exclusion proof
    // exists.
    const d3 = f13.layers.find((l) => l.layer === "POCKET_D3.00")!;
    const rings = d3.est.loop_rings!;
    const host = rings[0]!.bbox_mm!;
    const island: [number, number, number, number] = [
      host[0] + 2, host[1] + 2, host[2] - 2, host[3] - 2,
    ];
    const containing = rings.filter(
      (r) =>
        r.bbox_mm !== undefined &&
        island[0] >= r.bbox_mm[0] && island[1] >= r.bbox_mm[1] &&
        island[2] <= r.bbox_mm[2] && island[3] <= r.bbox_mm[3],
    );
    expect(containing.length).toBe(1);
    expect(containing[0]).toBe(rings[0]!);
  });
});

describe("stored/hand ring bbox hostile forms price as today", () => {
  // Two R30 loops, loop 0 island gap 5 attributed (the
  // est_finish_loop_island_attr form): valid or absent
  // sibling bbox subtracts to the clean loop 12.203; a bogus
  // sibling bbox (NaN / inverted) breaks the consistency
  // gate and prices full 30.897 — it never proves anything.
  const CFG: ToolplanConfig = {
    feed_mm_s: null, finish_allowance_mm: 0.5, finish_corners: true,
    max_corner_radius_mm: null, max_plans: 3, plunge_mm_s: null,
    spindle_rpm: 20000,
    standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625],
    standard_endmills_mm: [1, 0.8, 0.5], stepdown_mm: 3, stepover_pct: 40,
    tool_change_seconds: 120,
    tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
    max_endmill_ratio: 1 / 6, max_endmill_floor_mm: 6.35,
  };
  const st = toolplanSettings(CFG);
  st._part_z_top = {};
  const tool = makeEndmill(6.35, st);
  type Bbox = [number, number, number, number];
  const layer = (sibling?: Bbox): PlanInputLayer => ({
    layer: "POCKET_D8.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8, floor_z: 0,
    est: {
      perimeter_mm: 376.992, depth_mm: 8, loop_count: 2, shrink: 12.566,
      bbox_mm: [20, 20, 200, 80],
      loop_rings: [
        { perim_mm: 188.496, shrink: 6.283, notches: [], collapse_mm: 30, bbox_mm: [20, 20, 80, 80] },
        { perim_mm: 188.496, shrink: 6.283, notches: [], collapse_mm: 30,
          ...(sibling !== undefined ? { bbox_mm: sibling } : {}) },
      ],
      island_count: 1,
      islands: [{
        perim_mm: 62.832, bbox_mm: [55, 40, 75, 60],
        start_mm: [75, 50], outward_mm: [1, 0], loop_index: 0, wall_gap_mm: 5,
      }],
    },
  });
  test("valid / absent sibling bbox: 12.203; NaN / inverted: full 30.897", () => {
    expect(estFinish(layer([140, 20, 200, 80]), tool, st, [])).toBeCloseTo(12.203, 3);
    expect(estFinish(layer(undefined), tool, st, [])).toBeCloseTo(12.203, 3);
    expect(estFinish(layer([Number.NaN, 20, 200, 80]), tool, st, [])).toBeCloseTo(30.897, 3);
    expect(estFinish(layer([200, 80, 140, 20]), tool, st, [])).toBeCloseTo(30.897, 3);
  });
});
