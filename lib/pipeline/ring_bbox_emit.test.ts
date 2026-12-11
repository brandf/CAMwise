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
let f13: PartManifest;
let machined: PartManifest;

async function classify(name: string, step: string): Promise<PartManifest> {
  const dir = join(TMP, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const r = await classifyStep(kernel, join(REPO, step), CONFIG, jobDirFromPath(dir), {
    normalizeZ: true,
  });
  return r.parts[0]!;
}

beforeAll(async () => {
  kernel = await createKernel();
  f13 = await classify("f13", "test/f13_step_circles.step");
  machined = await classify("machined", "test/machined.step");
}, 120000);

afterAll(() => {
  kernel[Symbol.dispose]();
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
    expect(d6.est.islands![0]!.wall_gap_mm).toBe(10);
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
