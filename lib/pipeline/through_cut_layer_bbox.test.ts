// THROUGH_CUT layer est.bbox_mm emission (v426tclayerbbox —
// throughcutexactring §4.5, origin throughcutringbbox §4.1).
//
// Census first-hand on base fbc6db86 (probe
// ~/workspace/tmp-scratch/v426tclayerbbox/probe.ts): fresh
// machined THROUGH_CUT est.bbox_mm ABSENT (every pocket /
// profile / facing layer carries one); stored five-job
// job.json THROUGH_CUT records all bbox-absent, so no stored
// plan moves. Consumers of the layer bbox that a fresh
// THROUGH_CUT cannot satisfy today:
//   estFinish stepPossible / stepPossibleOnFace
//     (toolplan.ts): a qualifying profile sibling with no
//     valid bbox is step-possible everywhere — two-R30
//     pocket island clip 12.203 alone, 30.897 with a
//     fresh-form THROUGH_CUT sibling, 12.203 again only
//     when that sibling carries a far layer bbox; a near
//     bbox keeps 30.897 (the guard still guards).
//   E3 entryPos: centroid proxy null for fresh THROUGH_CUT
//     (no bbox, no centres), [510,510] with far bbox.
//   island admission / rescue reads (validBox-gated) and
//     descriptors/layout carriers already handle a present
//     bbox; mergeLayerEstimate already union-folds bbox_mm
//     across wires, so multi-wire emission needs no fold
//     change.
// Fix: emit bbox_mm (pyRound 3 dp segsBbox, pocket/profile
// form) on each THROUGH_CUT wire's est. Stored/hand records
// without bbox price byte-identical; hostile stored bbox
// stays behind the existing validBox/plausibleBbox gates.
//
// Run: bun test lib/pipeline/through_cut_layer_bbox.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdirSync, rmSync } from "fs";
import { join } from "path";
import {
  entryPos,
  estFinish,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep } from "./classify.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ResolvedConfig } from "../model/config.ts";

const REPO = new URL("../../", import.meta.url).pathname;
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
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 1 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);
st._part_z_top = {};
const tool = makeEndmill(6.35, st);

type Bbox = [number, number, number, number];
// Two R30 pocket loops, loop 0 island-clipped (gap 5): the
// throughcutringbbox sibling form, re-measured on fbc6db86.
const pocket: PlanInputLayer = {
  layer: "POCKET_D8.00",
  operation: "pocket",
  part: "P01",
  start_depth: 0,
  cut_depth: 8,
  floor_z: 0,
  est: {
    perimeter_mm: 376.992,
    depth_mm: 8,
    loop_count: 2,
    shrink: 12.566,
    bbox_mm: [20, 20, 200, 80],
    loop_rings: [
      { perim_mm: 188.496, shrink: 6.283, notches: [], collapse_mm: 30, bbox_mm: [20, 20, 80, 80] },
      { perim_mm: 188.496, shrink: 6.283, notches: [], collapse_mm: 30, bbox_mm: [140, 20, 200, 80] },
    ],
    island_count: 1,
    islands: [
      {
        perim_mm: 62.832,
        bbox_mm: [55, 40, 75, 60],
        start_mm: [75, 50],
        outward_mm: [1, 0],
        loop_index: 0,
        wall_gap_mm: 5,
      },
    ],
  },
};
const tcSibling = (bbox_mm?: Bbox): PlanInputLayer => ({
  layer: "THROUGH_CUT",
  operation: "profile",
  part: "P01",
  start_depth: 0,
  cut_depth: 8,
  est: {
    perimeter_mm: 68,
    loop_count: 1,
    ...(bbox_mm !== undefined ? { bbox_mm } : {}),
    loop_rings: [{ perim_mm: 68, shrink: 8, notches: [], collapse_mm: 4 }],
  },
});

describe("THROUGH_CUT layer bbox: sibling guard + E3 centroid", () => {
  test("far layer bbox unblocks the island clip; absent/near/hostile keep the guard", () => {
    const alone = estFinish(pocket, tool, st, []);
    expect(alone).toBeCloseTo(12.202823355870844, 12);
    // Fresh form today (no bbox): conservative block.
    expect(estFinish(pocket, tool, st, [tcSibling()])).toBeCloseTo(30.89724304291321, 12);
    // Emitted far bbox: proof restored, exact alone price.
    expect(estFinish(pocket, tool, st, [tcSibling([500, 500, 520, 520])])).toBe(alone);
    // Near bbox (reaching the island): guard still guards.
    expect(estFinish(pocket, tool, st, [tcSibling([70, 40, 90, 60])])).toBeCloseTo(
      30.89724304291321,
      12,
    );
    // Hostile stored bbox never proves: NaN / inverted / Inf
    // / short / string all keep the blocked price.
    for (const bad of [
      [NaN, 500, 520, 520],
      [520, 520, 500, 500],
      [-Infinity, -Infinity, Infinity, Infinity],
      [500, 500, 520],
      ["500", 500, 520, 520],
      null,
    ] as unknown[]) {
      const sib = tcSibling();
      (sib.est as Record<string, unknown>).bbox_mm = bad;
      expect(estFinish(pocket, tool, st, [sib])).toBeCloseTo(30.89724304291321, 12);
    }
  });

  test("entryPos centroid proxy reads the layer bbox", () => {
    const entry = (l: PlanInputLayer) =>
      entryPos({ operation: "profile", kind: "profile", _L: l } as never);
    expect(entry(tcSibling())).toBeNull();
    expect(entry(tcSibling([500, 500, 520, 520]))).toEqual([510, 510]);
    // Hostile bbox: no centroid invented.
    const bad = tcSibling([NaN, 0, 10, 10]);
    expect(entry(bad)).toBeNull();
  });

  test("cross-shift: repeat pricing identical, inputs unmutated", () => {
    const sib = tcSibling([500, 500, 520, 520]);
    const snap = JSON.stringify([pocket, sib]);
    const a = estFinish(pocket, tool, st, [sib]);
    const b = estFinish(pocket, tool, st, [sib]);
    expect(b).toBe(a);
    expect(JSON.stringify([pocket, sib])).toBe(snap);
  });
});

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

let kernel: Kernel;
const teardown = createKernelTeardown();
beforeAll(async () => {
  kernel = await createKernel();
}, 60_000);
afterAll(() => {
  teardown.dispose(kernel);
});

describe("fresh classify emits THROUGH_CUT layer bbox", () => {
  test("machined THROUGH_CUT bbox is the wire bbox [-48,18,-22,26]", async () => {
    const jobDir = join(REPO, "../tmp-scratch/v426tclayerbbox/classify-test");
    rmSync(jobDir, { recursive: true, force: true });
    mkdirSync(jobDir, { recursive: true });
    const result = await teardown.track(classifyStep(
      kernel,
      join(REPO, "test/machined.step"),
      CONFIG,
      jobDirFromPath(jobDir),
    ));
    const tc = result.parts[0]!.layers.find((l) => l.layer === "THROUGH_CUT")!;
    expect(tc.est.bbox_mm).toEqual([-48, 18, -22, 26]);
    // Controls: pocket/profile bboxes unmoved.
    const layers = result.parts[0]!.layers;
    expect(layers.find((l) => l.layer === "PROFILE_THRU")!.est.bbox_mm).toEqual([-60, -40, 60, 40]);
    expect(layers.find((l) => l.layer === "POCKET_D3.00")!.est.bbox_mm).toEqual([25, 5, 45, 25]);
  }, 60_000);
});
