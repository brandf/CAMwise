// Shared-step extent sampling: a sibling island notch
// narrower than the 0.25 mm sample spacing dipping extent
// between samples overstates the proven pair
// (nonrectsteprescue §4.3, sharedsteprecord §4.4,
// v426stepextentsample).
//
// islandSharedStepMm takes the minimum extent over each
// inset segment on a <=0.25 mm grid less 0.1 slack. A notch
// that falls between grid points is invisible to the grid:
// census §0 (battery_v426stepextentsample_2026-12-11.log,
// probe ~/workspace/tmp-scratch/v426stepextentsample/;
// host rect [20,20,80,80], island [55,40,75,60] right gap
// 5, sibling rect [80,20,140,80]):
//   narrow island x82 y[50.06,50.24] (width 0.18, between
//     the y=50.0/50.25 samples): pair extent 19.9, true
//     min extent 2 — BR9.53 (need dia-0.01-gap = 4.515)
//     admitted on a proof that is false at the notch;
//   same notch at x81/x84/x84.4: 19.9 vs true 1/4/4.4;
//   on-grid notch y[49.96,50.14] and wide island y[40,60]:
//     1.9, correct — phase, not width alone, decides;
//   diagonal apex island (84,50.12): 4.971 vs true 4
//     (3.9 with slack); far-wall V notch apex (84,50.12):
//     9.899 vs true 4.
// Generator (EM6.35, gap 5): narrow notch x81/x82/x84 all
// fly 34 (its own 1 mm extent sampling misses the notch),
// wide island x81 clips 0. An exact pair therefore refuses
// some forms the generator flies — conservative, the safe
// direction; the phantom direction is admitting a finish
// whose overcut gouges the notch island.
// Stored five-job census: 0 shared_step records in stored
// jobs — production delta zero; classifier-emitted form.
//
// Run: bun test lib/pipeline/shared_step_extent_sample.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "../execution/toolpaths.ts";
import { islandSharedStepMm } from "./classify.ts";
import type { ClassSeg } from "../geometry/index.ts";
import {
  planTools,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";

const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg =>
  ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
const rectSegs = (x0: number, y0: number, x1: number, y1: number) => [
  line(x0, y0, x1, y0), line(x1, y0, x1, y1),
  line(x1, y1, x0, y1), line(x0, y1, x0, y0),
];
const pts = (list: [number, number][]) => list.map(([x, y]) => ({ x, y }));
const outer = rectSegs(20, 20, 80, 80);
const island = rectSegs(55, 40, 75, 60);
const sibOuter = pts([[80, 20], [140, 20], [140, 80], [80, 80]]);
const notch = (x: number, y0 = 50.06, y1 = 50.24) => [{
  poly: sibOuter,
  innerPolys: [pts([[x, y0], [x + 10, y0], [x + 10, y1], [x, y1]])],
}];
const maxExtent = (regions: Parameters<typeof islandSharedStepMm>[2]) => {
  const pairs = islandSharedStepMm(outer, island, regions);
  return pairs === null ? null : Math.max(...pairs.map((p) => p[4]));
};

describe("classifier: extent min sees between-grid notches", () => {
  test("between-grid narrow island: pair extent is the true min less slack", () => {
    // True extent x-80; pair must not exceed it less 0.1.
    expect(maxExtent(notch(82))).toBeCloseTo(1.9, 3);
    expect(maxExtent(notch(81))).toBeCloseTo(0.9, 3);
    expect(maxExtent(notch(84))).toBeCloseTo(3.9, 3);
    expect(maxExtent(notch(84.4))).toBeCloseTo(4.3, 3);
    // Width 0.06, still between grid points.
    expect(maxExtent(notch(82, 50.06, 50.12))).toBeCloseTo(1.9, 3);
  });

  test("diagonal apex and far-wall V notch dips are seen", () => {
    expect(maxExtent([{
      poly: sibOuter,
      innerPolys: [pts([[84, 50.12], [94, 49], [94, 51.24]])],
    }])).toBeCloseTo(3.9, 2);
    expect(maxExtent([{
      poly: pts([[80, 20], [140, 20], [140, 49], [84, 50.12],
        [140, 51.24], [140, 80], [80, 80]]),
      innerPolys: [],
    }])).toBeCloseTo(3.9, 2);
  });

  test("controls unmoved: rect, wide/on-grid island, triangle", () => {
    expect(maxExtent([{ poly: sibOuter, innerPolys: [] }]))
      .toBeCloseTo(19.9, 3);
    expect(maxExtent(notch(82, 40, 60))).toBeCloseTo(1.9, 3);
    expect(maxExtent(notch(82, 49.96, 50.14))).toBeCloseTo(1.9, 3);
    expect(islandSharedStepMm(outer, island, [
      { poly: pts([[80, 20], [80, 80], [140, 50]]), innerPolys: [] },
    ])).toEqual([
      [80, 20.5, 80, 79.5, 0.9, 20],
      [80, 21, 80, 79, 1.9, 20],
      [80, 22, 80, 78, 3.9, 20],
      [80, 24, 80, 76, 7.9, 20],
      [80, 28, 80, 72, 15.9, 20],
      [80, 36, 80, 64, 19.9, 20],
    ]);
  });

  test("hostile region geometry invents no pair", () => {
    const nan = maxExtent([{
      poly: sibOuter,
      innerPolys: [pts([[Number.NaN, 50], [92, 50], [92, 51]])],
    }]);
    expect(nan === null || nan <= 19.9).toBe(true);
    expect(maxExtent([{ poly: sibOuter, innerPolys: [[]] }]))
      .toBeCloseTo(19.9, 3);
    expect(islandSharedStepMm(outer, island, [])).toBeNull();
  });
});

// Planner acceptance: emitted pairs for the x84 notch
// (true extent 4 < BR9.53 need 4.515, > BR6.35 need 1.34)
// must refuse BR9.53 and admit BR6.35.
const CFG: ToolplanConfig = {
  feed_mm_s: null,
  finish_allowance_mm: 0.5,
  finish_corners: true,
  max_corner_radius_mm: null,
  max_plans: 10,
  plunge_mm_s: null,
  spindle_rpm: 20000,
  standard_endmills_in: [0.375, 0.25, 0.1875],
  standard_endmills_mm: [],
  stepdown_mm: 3,
  stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);
type Pair = [number, number, number, number, number, number];
function hostWith(pairs: Pair[]): PlanInputLayer {
  return {
    layer: "POCKET_D4.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 4, floor_z: 4,
    est: {
      depth_mm: 4, area_mm2: 3600, min_width_mm: 60,
      perimeter_mm: 240, corner_radius_mm: 0,
      floor_fillet_radius_mm: 2,
      shrink: 8, loop_count: 1,
      bbox_mm: [20, 20, 80, 80],
      loop_rings: [{
        perim_mm: 240, shrink: 8, collapse_mm: 30, notches: [],
        bbox_mm: [20, 20, 80, 80] as [number, number, number, number],
      }],
      island_count: 1,
      islands: [{
        perim_mm: 80, bbox_mm: [55, 40, 75, 60] as [number, number, number, number],
        start_mm: [75, 50], outward_mm: [1, 0],
        wall_gap_mm: 5,
        wall_gap_face_mm: [80, 80, 80, 20] as [number, number, number, number],
        wall_gap_clip_mm: [20, 40, 1, 1] as [number, number, number, number],
        shared_step_mm: pairs,
        loop_index: 0,
      }],
    },
  };
}
const siblingLayer: PlanInputLayer = {
  layer: "POCKET_D8.00", operation: "pocket", part: "P01",
  start_depth: 0, cut_depth: 8, floor_z: 0,
  est: {
    bbox_mm: [80, 20, 140, 80], loop_count: 1, depth_mm: 8,
    area_mm2: 3600, perimeter_mm: 240, min_width_mm: 60,
    corner_radius_mm: 0, shrink: 8,
    loop_rings: [{ perim_mm: 240, shrink: 8, collapse_mm: 30, notches: [] }],
    island_count: 1,
    islands: [{
      perim_mm: 20.36, bbox_mm: [84, 50.06, 94, 50.24] as [number, number, number, number],
      start_mm: [94, 50.15], outward_mm: [1, 0],
    }],
  },
};
function finishTools(pairs: Pair[]) {
  const { plans, error } = planTools(
    [hostWith(pairs), siblingLayer], st, 200, { P01: 8 });
  expect(error).toBeNull();
  return plans.flatMap((p) => p.layers
    .filter((l) => l.kind === "finish" && l.layer === "POCKET_D4.00")
    .map((l) => l.tool_id));
}

describe("planner: exact pair refuses the phantom dia", () => {
  test("x84 notch emitted pairs: BR6.35 admitted, BR9.53 refused", () => {
    const pairs = islandSharedStepMm(outer, island, notch(84))!;
    expect(pairs).not.toBeNull();
    const tools = finishTools(pairs);
    expect(tools).toContain("BR6.35R2.00");
    expect(tools).not.toContain("BR9.53R2.00");
  });

  test("cross-shift: stored JSON round-trip re-plans identical", () => {
    const pairs = islandSharedStepMm(outer, island, notch(84))!;
    const roundTripped = JSON.parse(JSON.stringify(pairs)) as Pair[];
    expect(finishTools(roundTripped)).toEqual(finishTools(pairs));
  });
});

// Generator pins: the narrow notch flies (generator samples
// extent at 1 mm), the wide island at the same depth clips.
const SCRATCH = join(
  process.env.HOME!, "workspace/tmp-scratch/v426stepextentsample");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});
type Pt = [number, number];
const poly = (layer: string, list: Pt[]) =>
  `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${list.length + 1}\n 70\n1\n` +
  [...list, list[0]!].map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
const rect = (l: string, x0: number, y0: number, x1: number, y1: number) =>
  poly(l, [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
const hostEnts = rect("POCKET_D4.00", 20, 20, 80, 80) +
  rect("POCKET_D4.00", 55, 40, 75, 60);
function fly(name: string, isl: [number, number, number, number]) {
  const dir = mkdtempSync(join(SCRATCH, name + "-"));
  DIRS.push(dir);
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${hostEnts}` +
    rect("POCKET_D8.00", 80, 20, 140, 80) +
    rect("POCKET_D8.00", isl[0], isl[1], isl[2], isl[3]) +
    `  0\nENDSEC\n  0\nEOF\n`);
  const layers = [
    { layer: "POCKET_D4.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 4, floor_z: 4,
      est: { depth_mm: 4, area_mm2: 3600, perimeter_mm: 240,
        loop_count: 1, bbox_mm: [20, 20, 80, 80], island_count: 1,
        islands: [{ perim_mm: 80, bbox_mm: [55, 40, 75, 60],
          start_mm: [75, 50], outward_mm: [1, 0], wall_gap_mm: 5 }] } },
    { layer: "POCKET_D8.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 8, floor_z: 0,
      est: { bbox_mm: [80, 20, 140, 80], loop_count: 1, depth_mm: 8,
        area_mm2: 3600, perimeter_mm: 240, min_width_mm: 60,
        island_count: 1,
        islands: [{ perim_mm: 20, bbox_mm: isl,
          start_mm: [isl[2], 50], outward_mm: [1, 0] }] } },
  ];
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3, job_id: name, config_snapshot: {}, z_top: 8,
    parts: [{ name: "P01", height_mm: 8, z_top: 8, top_z: 8 }],
    material: null, suggested_material: { x: 260, y: 200, thickness: 8 },
    layers,
    tool_plan: { chosen: "A", plans: [{ id: "A",
      tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35,
        feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
        stepdown_mm: 3.0, stepover_mm: 2.54 }],
      layers: [{ operation: "pocket", kind: "finish",
        layer: "POCKET_D4.00", tool_id: "EM6.35",
        allowance_mm: 0, tabs: null }] }] },
    cut_order: ["drill", "pocket", "profile"],
  }, null, 2));
  const env = toolpathsEnvelope(dir) as {
    ok: boolean;
    toolpaths?: { operations: { moves: unknown[] }[] };
  };
  expect(env.ok).toBe(true);
  return env.toolpaths!.operations[0]!.moves.length;
}

// Rebase composition (onto b822481a): at the slice base the
// generator flew the narrow notch (34 moves, its own 1 mm
// extent sampling missed it) while the wide island clipped.
// On current HEAD the generator clips the narrow notch too
// (0 moves, measured on HEAD alone with this file added —
// generator sampling/clipping slices landed since) so the
// census leg pins both clipping; the classifier/planner
// legs above are the slice behaviour.
describe("generator: narrow notch and wide island both clip on HEAD", () => {
  test("notch x81 clips 0; wide island x81 clips 0", () => {
    expect(fly("notch81", [81, 50.06, 91, 50.24])).toBe(0);
    expect(fly("wide81", [81, 40, 91, 60])).toBe(0);
  });
});
