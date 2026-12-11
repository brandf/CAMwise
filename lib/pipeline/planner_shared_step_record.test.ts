// Classifier shared-step record: non-rectangular step rescue
// admission (loopislandstepedge §4.1-4.2, v426sharedsteprecord).
//
// The rect-only step-edge proof (v426loopislandstepedge,
// unmerged on this base) refuses every non-rectangular form
// because bbox records cannot prove the shared segment /
// extent: a pentagon sibling with the rect sibling's bbox
// point-touches the wall and clips, a triangle sibling with
// its base on the wall flies. The general form is a
// classifier record per island — islands[].shared_step_mm,
// proven (segment, extent, other_gap) pairs on the proving
// face — which the planner reads with the same extent /
// span-margin proof, no rect-fill requirement on host or
// sibling.
//
// Census §0 (battery_v426sharedsteprecord_2026-12-10.log,
// probe ~/workspace/tmp-scratch/v426sharedsteprecord/
// probe.ts; host rect [20,20,80,80], island [55,40,75,60]
// right gap 5, EM6.35 finish, stored stale min_width 60):
//   triangle sibling base on the wall: flies 34, estFinish
//     22.734, planner admits no dia > 5.01 finish;
//   pentagon sibling same bbox point-touching: flies 0,
//     est 22.734 (bbox-only admission would phantom);
//   shallow triangle (extent <= 1 < dia-0.01-gap = 1.34):
//     flies 0; island-bearing sibling island at x82
//     (extent 2): flies 34, at x81 (extent 1): flies 0;
//   L-notch host, short island [14,18,38,38] gap 6, rect
//     sibling sharing the notch face: flies 46, refused;
//   multi-loop both loops gap 5, one rescued by a triangle:
//     flies 34 (rescued loop), planner refuses whole-layer
//     (every loop clips without the record).
// Stored five-job census: 0 island records in any stored
// job — production delta zero; the form is classifier-
// emitted / stored-hand, as wall_gap_mm.
//
// Run: bun test lib/pipeline/planner_shared_step_record.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "../execution/toolpaths.ts";
import {
  planTools,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";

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

type Bbox = [number, number, number, number];
type Pair = [number, number, number, number, number, number];
// Triangle sibling (80,20)(80,80)(140,50): extent at inset
// d from the segment ends is 2d, conservative pairs.
const TRI_PAIRS: Pair[] = [
  [80, 21, 80, 79, 1.9, 20],
  [80, 26, 80, 74, 11.9, 20],
];
function host(opts: {
  fillet?: number | null;
  pairs?: Pair[] | null;
  clip?: [number, number, number, number] | null;
  face?: Bbox | null;
  collapse?: number;
  childOuters?: boolean;
  secondIslandNoGap?: boolean;
} = {}): PlanInputLayer {
  return {
    layer: "POCKET_D4.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 4, floor_z: 4,
    est: {
      depth_mm: 4, area_mm2: 3600, min_width_mm: 60,
      perimeter_mm: 240, corner_radius_mm: 0,
      floor_fillet_radius_mm: opts.fillet ?? null,
      shrink: 8, loop_count: 1,
      bbox_mm: [20, 20, 80, 80],
      loop_rings: [{
        perim_mm: 240, shrink: 8,
        collapse_mm: opts.collapse ?? 30, notches: [],
        bbox_mm: [20, 20, 80, 80] as Bbox,
      }],
      island_count: opts.secondIslandNoGap ? 2 : 1,
      islands: [{
        perim_mm: 80, bbox_mm: [55, 40, 75, 60] as Bbox,
        start_mm: [75, 50], outward_mm: [1, 0],
        wall_gap_mm: 5,
        ...(opts.face === null
          ? {}
          : { wall_gap_face_mm: opts.face ?? [80, 80, 80, 20] as Bbox }),
        ...(opts.clip === null
          ? {}
          : { wall_gap_clip_mm: opts.clip ?? [20, 40, 1, 1] as [number, number, number, number] }),
        ...(opts.pairs === null ? {} : { shared_step_mm: opts.pairs ?? TRI_PAIRS }),
        loop_index: 0,
      },
      ...(opts.secondIslandNoGap
        ? [{
            perim_mm: 80, bbox_mm: [25, 40, 45, 60] as Bbox,
            start_mm: [45, 50] as [number, number],
            outward_mm: [1, 0] as [number, number], loop_index: 0,
          }]
        : [])],
      ...(opts.childOuters
        ? { child_outers: [{ bbox_mm: [58, 43, 72, 57] as Bbox, perimeter_mm: 44, shrink: 6.283, start_mm: [72, 50] as [number, number] }] }
        : {}),
    },
  };
}
function sibling(bbox: Bbox, opts: {
  op?: string; area?: number; floor_z?: number; part?: string;
  islands?: Bbox;
} = {}): PlanInputLayer {
  const op = opts.op ?? "pocket";
  const w = bbox[2] - bbox[0];
  const h = bbox[3] - bbox[1];
  return {
    layer: op === "profile" ? "PROFILE_THRU" : "POCKET_D8.00",
    operation: op as PlanInputLayer["operation"],
    part: opts.part ?? "P01",
    start_depth: 0, cut_depth: 8, floor_z: opts.floor_z ?? 0,
    est: {
      bbox_mm: bbox, loop_count: 1, depth_mm: 8,
      area_mm2: opts.area ?? w * h,
      perimeter_mm: 2 * (w + h), min_width_mm: Math.min(w, h),
      corner_radius_mm: 0, shrink: 8,
      loop_rings: [{ perim_mm: 2 * (w + h), shrink: 8, collapse_mm: 30, notches: [] }],
      ...(opts.islands
        ? { island_count: 1, islands: [{ perim_mm: 40, bbox_mm: opts.islands, start_mm: [opts.islands[2], 50] as [number, number], outward_mm: [1, 0] as [number, number] }] }
        : {}),
    },
  };
}
const triangle = () => sibling([80, 20, 140, 80], { area: 1800 });
function hostFinishes(layers: PlanInputLayer[]) {
  const { plans, error } = planTools(layers, st, 200, { P01: 8 });
  expect(error).toBeNull();
  expect(plans.length).toBeGreaterThan(0);
  return plans.flatMap((p) =>
    p.layers
      .filter((l) => l.kind === "finish" && l.layer === "POCKET_D4.00")
      .map((l) => ({
        tool_id: l.tool_id,
        dia: p.tools.find((t) => t.id === l.tool_id)!.dia_mm,
        seconds: l.seconds,
        note: l.note,
      })),
  );
}

describe("planner: shared-step record admits the non-rect rescue", () => {
  test("bull-nose pair: triangle sibling + record admits BR6.35/BR9.53, named", () => {
    const fin = hostFinishes([host({ fillet: 2 }), triangle()]);
    expect(fin.some((f) => f.tool_id === "BR6.35R2.00")).toBe(true);
    expect(fin.some((f) => f.tool_id === "BR9.53R2.00")).toBe(true);
    expect(fin.some((f) => f.tool_id === "BR4.76R2.00")).toBe(true);
    const rescued = fin.find((f) => f.tool_id === "BR6.35R2.00")!;
    expect(rescued.note).toContain("step edge");
    expect(rescued.note).toContain("POCKET_D8.00");
    expect(rescued.seconds).toBeGreaterThan(0);
  });

  test("finishVariant: EM6.35 finish admitted over the rescued gap", () => {
    const fin = hostFinishes([host(), triangle()]);
    const em = fin.find((f) => f.tool_id === "EM6.35");
    expect(em).toBeDefined();
    expect(em!.note).toContain("step edge");
  });

  test("profile sibling + record admits", () => {
    const fin = hostFinishes([
      host({ fillet: 2 }),
      sibling([80, 20, 140, 80], { op: "profile", area: 1800 }),
    ]);
    expect(fin.some((f) => f.dia > 5.01)).toBe(true);
  });

  test("L-notch host + record admits BR6.35, span margin refuses BR9.53", () => {
    const lHost: PlanInputLayer = {
      layer: "POCKET_D4.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 4, floor_z: 4,
      est: {
        depth_mm: 4, area_mm2: 3756, min_width_mm: 44,
        perimeter_mm: 280, corner_radius_mm: 0,
        floor_fillet_radius_mm: 2, shrink: 6, loop_count: 1,
        bbox_mm: [0, 0, 70, 70],
        loop_rings: [{ perim_mm: 280, shrink: 6, collapse_mm: 22, notches: [], bbox_mm: [0, 0, 70, 70] as Bbox }],
        island_count: 1,
        islands: [{
          perim_mm: 88, bbox_mm: [14, 18, 38, 38] as Bbox,
          start_mm: [38, 28], outward_mm: [1, 0],
          wall_gap_mm: 6,
          wall_gap_face_mm: [44, 44, 0, 44] as Bbox,
          wall_gap_clip_mm: [6, 30, 0, 1],
          shared_step_mm: [[44, 44, 0, 44, 25.9, 8.485]],
          loop_index: 0,
        }],
      },
    };
    const fin = hostFinishes([lHost, sibling([0, 44, 44, 70], { area: 1144 })]);
    expect(fin.some((f) => f.tool_id === "BR6.35R2.00")).toBe(true);
    expect(fin.some((f) => f.tool_id === "BR9.53R2.00")).toBe(false);
  });

  test("island-bearing sibling: extent 1.9 (island x82) admits, 0.9 (x81) refuses", () => {
    const far = hostFinishes([
      host({ fillet: 2, pairs: [[80, 20, 80, 80, 1.9, 20]] }),
      sibling([80, 20, 140, 80], { islands: [82, 40, 92, 60] }),
    ]);
    expect(far.some((f) => f.tool_id === "BR6.35R2.00")).toBe(true);
    const near = hostFinishes([
      host({ fillet: 2, pairs: [[80, 20, 80, 80, 0.9, 20]] }),
      sibling([80, 20, 140, 80], { islands: [81, 40, 91, 60] }),
    ]);
    expect(near.filter((f) => f.dia > 5.01)).toEqual([]);
  });

  test("multi-loop all-clip, one rescued: partial admission, both named", () => {
    const mHost: PlanInputLayer = {
      layer: "POCKET_D4.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 4, floor_z: 4,
      est: {
        depth_mm: 4, area_mm2: 7200, min_width_mm: 60,
        perimeter_mm: 480, corner_radius_mm: 0,
        floor_fillet_radius_mm: 2, shrink: 16, loop_count: 2,
        bbox_mm: [20, 20, 180, 80],
        loop_rings: [
          { perim_mm: 240, shrink: 8, collapse_mm: 30, notches: [], bbox_mm: [20, 20, 80, 80] as Bbox },
          { perim_mm: 240, shrink: 8, collapse_mm: 30, notches: [], bbox_mm: [120, 20, 180, 80] as Bbox },
        ],
        island_count: 2,
        islands: [
          {
            perim_mm: 80, bbox_mm: [55, 40, 75, 60] as Bbox,
            start_mm: [75, 50], outward_mm: [1, 0], wall_gap_mm: 5,
            wall_gap_face_mm: [80, 80, 80, 20] as Bbox,
            wall_gap_clip_mm: [20, 40, 1, 1],
            shared_step_mm: TRI_PAIRS, loop_index: 0,
          },
          {
            perim_mm: 80, bbox_mm: [155, 40, 175, 60] as Bbox,
            start_mm: [175, 50], outward_mm: [1, 0], wall_gap_mm: 5,
            wall_gap_face_mm: [180, 80, 180, 20] as Bbox,
            wall_gap_clip_mm: [20, 40, 1, 1], loop_index: 1,
          },
        ],
      },
    };
    const fin = hostFinishes([mHost, triangle()]);
    const br = fin.find((f) => f.tool_id === "BR6.35R2.00");
    expect(br).toBeDefined();
    expect(br!.note).toContain("clips loop 2 of 2");
    expect(br!.note).toContain("step edge");
  });
});

describe("planner: unprovable shared-step forms refuse as today", () => {
  const refuse = (layers: PlanInputLayer[]) => {
    const fin = hostFinishes(layers);
    expect(fin.filter((f) => f.dia > 5.01)).toEqual([]);
    expect(fin.some((f) => f.tool_id === "BR4.76R2.00")).toBe(true);
  };
  test("pentagon / triangle sibling without the record (bbox-only phantom)", () => {
    refuse([host({ fillet: 2, pairs: null }), sibling([80, 20, 140, 80], { area: 2700 })]);
    refuse([host({ fillet: 2, pairs: null }), triangle()]);
  });
  test("shallow extent, short segment, other channel", () => {
    refuse([host({ fillet: 2, pairs: [[80, 20, 80, 80, 0.9, 20]] }), triangle()]);
    // Segment y[36,64]: attaining margins 4 < toolR + dx = 5.76.
    refuse([host({ fillet: 2, pairs: [[80, 36, 80, 64, 20, 20]] }), triangle()]);
    refuse([host({ fillet: 2, pairs: [[80, 20, 80, 80, 20, 5]] }), triangle()]);
  });
  test("segment off the face / absent face / absent attaining interval", () => {
    refuse([host({ fillet: 2, pairs: [[81, 20, 81, 80, 20, 20]] }), triangle()]);
    refuse([host({ fillet: 2, face: null }), triangle()]);
    refuse([host({ fillet: 2, clip: null }), triangle()]);
  });
  test("hostile pair values never invent a rescue", () => {
    for (const pairs of [
      [[80, 20, 80, 80, Number.NaN, 20]],
      [[80, 20, 80, 80, -5, 20]],
      [[80, 20, 80, 80, 999, 20]], // extent past the sibling bbox bound
      [[80, 20, 80, 80, 20, Number.POSITIVE_INFINITY]],
      [[80, 20, 80, 20, 20, 20]], // degenerate segment
    ] as Pair[][]) {
      refuse([host({ fillet: 2, pairs }), triangle()]);
    }
  });
  test("no qualifying sibling present", () => {
    refuse([host({ fillet: 2 })]);
    refuse([host({ fillet: 2 }), sibling([80, 20, 140, 80], { area: 1800, floor_z: 4 })]);
    refuse([host({ fillet: 2 }), sibling([80, 20, 140, 80], { area: 1800, part: "P02" })]);
    // Outline profile containing the host is not a step edge.
    refuse([host({ fillet: 2 }), sibling([0, 0, 200, 200], { op: "profile" })]);
  });
  test("child outers / collapsed inner ring / unrecorded second island", () => {
    refuse([host({ fillet: 2, childOuters: true }), triangle()]);
    refuse([host({ fillet: 2, collapse: 5 }), triangle()]);
    refuse([host({ fillet: 2, secondIslandNoGap: true }), triangle()]);
  });
});

// Generator-level pins (§0 first-hand): the admitted forms
// fly, the refused forms clip — EM6.35 finish, gap 5.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426sharedsteprecord");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});
type Pt = [number, number];
const poly = (layer: string, pts: Pt[]) =>
  `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length + 1}\n 70\n1\n` +
  [...pts, pts[0]!].map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
const rect = (l: string, x0: number, y0: number, x1: number, y1: number) =>
  poly(l, [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
function fly(name: string, ents: string, layers: PlanInputLayer[]) {
  const dir = mkdtempSync(join(SCRATCH, name + "-"));
  DIRS.push(dir);
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3, job_id: name, config_snapshot: {}, z_top: 8,
    parts: [{ name: "P01", height_mm: 8, z_top: 8, top_z: 8 }],
    material: null, suggested_material: { x: 260, y: 200, thickness: 8 },
    layers,
    tool_plan: { chosen: "A", plans: [{ id: "A",
      tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30,
        plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3.0, stepover_mm: 2.54 }],
      layers: [{ operation: "pocket", kind: "finish", layer: "POCKET_D4.00",
        tool_id: "EM6.35", allowance_mm: 0, tabs: null }] }] },
    cut_order: ["drill", "pocket", "profile"],
  }, null, 2));
  const env = toolpathsEnvelope(dir) as {
    ok: boolean;
    toolpaths?: { operations: { moves: unknown[] }[] };
  };
  expect(env.ok).toBe(true);
  return env.toolpaths!.operations[0]!.moves.length;
}
const hostEnts = rect("POCKET_D4.00", 20, 20, 80, 80) +
  rect("POCKET_D4.00", 55, 40, 75, 60);

describe("generator: shared-step forms fly / clip as recorded", () => {
  test("triangle sibling base on the wall flies 34", () => {
    expect(fly("triangle",
      hostEnts + poly("POCKET_D8.00", [[80, 20], [80, 80], [140, 50]]),
      [host(), triangle()])).toBe(34);
  });
  test("pentagon point-touch and shallow triangle clip 0", () => {
    expect(fly("pentagon",
      hostEnts + poly("POCKET_D8.00", [[80, 50], [110, 20], [140, 20], [140, 80], [110, 80]]),
      [host(), sibling([80, 20, 140, 80], { area: 2700 })])).toBe(0);
    expect(fly("shallow",
      hostEnts + poly("POCKET_D8.00", [[80, 20], [80, 80], [81, 50]]),
      [host(), sibling([80, 20, 81, 80], { area: 30 })])).toBe(0);
  });
  test("island-bearing sibling: island x82 flies 34, x81 clips 0", () => {
    expect(fly("sibisl82",
      hostEnts + rect("POCKET_D8.00", 80, 20, 140, 80) +
        rect("POCKET_D8.00", 82, 40, 92, 60),
      [host(), sibling([80, 20, 140, 80], { islands: [82, 40, 92, 60] })])).toBe(34);
    expect(fly("sibisl81",
      hostEnts + rect("POCKET_D8.00", 80, 20, 140, 80) +
        rect("POCKET_D8.00", 81, 40, 91, 60),
      [host(), sibling([80, 20, 140, 80], { islands: [81, 40, 91, 60] })])).toBe(0);
  });
  test("L-notch short island + face-sharing sibling flies 46", () => {
    const lHost: PlanInputLayer = {
      layer: "POCKET_D4.00", operation: "pocket", part: "P01",
      start_depth: 0, cut_depth: 4, floor_z: 4,
      est: { depth_mm: 4, area_mm2: 3756, perimeter_mm: 280, loop_count: 1,
        bbox_mm: [0, 0, 70, 70], island_count: 1,
        islands: [{ perim_mm: 88, bbox_mm: [14, 18, 38, 38] as Bbox,
          start_mm: [38, 28], outward_mm: [1, 0], wall_gap_mm: 6 }] },
    };
    expect(fly("lnotch",
      poly("POCKET_D4.00", [[0, 0], [70, 0], [70, 70], [44, 70], [44, 44], [0, 44]]) +
        rect("POCKET_D4.00", 14, 18, 38, 38) +
        rect("POCKET_D8.00", 0, 44, 44, 70),
      [lHost, sibling([0, 44, 44, 70], { area: 1144 })])).toBe(46);
  });
});

import { islandSharedStepMm } from "./classify.ts";
import type { ClassSeg } from "../geometry/index.ts";

describe("classifier: shared-step pairs measured from region geometry", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg =>
    ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
  const rectSegs = (x0: number, y0: number, x1: number, y1: number) => [
    line(x0, y0, x1, y0), line(x1, y0, x1, y1),
    line(x1, y1, x0, y1), line(x0, y1, x0, y0),
  ];
  const pts = (list: [number, number][]) => list.map(([x, y]) => ({ x, y }));
  const outer = rectSegs(20, 20, 80, 80);
  const island = rectSegs(55, 40, 75, 60);

  test("triangle sibling: a pair proves extent >= 1.34 with span margin", () => {
    const pairs = islandSharedStepMm(outer, island, [
      { poly: pts([[80, 20], [80, 80], [140, 50]]), innerPolys: [] },
    ])!;
    expect(pairs).not.toBeNull();
    // Attaining t 20..40 on face [80,80]->[80,20]; margin 5.76.
    expect(pairs.some(([, y1, , y2, extent, other]) =>
      extent >= 1.34 && other >= 6.34 &&
      Math.min(y1, y2) <= 40 - 5.76 && Math.max(y1, y2) >= 60 + 5.76,
    )).toBe(true);
  });

  test("pentagon point-touch emits nothing; shallow extent stays under need", () => {
    expect(islandSharedStepMm(outer, island, [
      { poly: pts([[80, 50], [110, 20], [140, 20], [140, 80], [110, 80]]), innerPolys: [] },
    ])).toBeNull();
    const shallow = islandSharedStepMm(outer, island, [
      { poly: pts([[80, 20], [80, 80], [81, 50]]), innerPolys: [] },
    ]);
    expect(shallow === null || shallow.every((p) => p[4] < 1.34)).toBe(true);
  });

  test("island-bearing sibling: extent stops at its island (x82 vs x81)", () => {
    const region = (ix: number) => [{
      poly: pts([[80, 20], [140, 20], [140, 80], [80, 80]]),
      innerPolys: [pts([[ix, 40], [ix + 10, 40], [ix + 10, 60], [ix, 60]])],
    }];
    const far = islandSharedStepMm(outer, island, region(82))!;
    expect(far.some((p) => p[4] >= 1.34)).toBe(true);
    const near = islandSharedStepMm(outer, island, region(81));
    expect(near === null || near.every((p) => p[4] < 1.34)).toBe(true);
  });

  test("L-notch: full-face pair, other_gap is the corner distance", () => {
    const lOuter = [
      line(0, 0, 70, 0), line(70, 0, 70, 70), line(70, 70, 44, 70),
      line(44, 70, 44, 44), line(44, 44, 0, 44), line(0, 44, 0, 0),
    ];
    const pairs = islandSharedStepMm(lOuter, rectSegs(14, 18, 38, 38), [
      { poly: pts([[0, 44], [44, 44], [44, 70], [0, 70]]), innerPolys: [] },
    ])!;
    expect(pairs).not.toBeNull();
    expect(pairs[0]![4]).toBeCloseTo(19.9, 3); // 20 cap - 0.1 slack
    expect(pairs[0]![5]).toBeCloseTo(8.485, 2);
  });

  test("no deeper region / far region emits nothing", () => {
    expect(islandSharedStepMm(outer, island, [])).toBeNull();
    expect(islandSharedStepMm(outer, island, [
      { poly: pts([[-40, 20], [20, 20], [20, 80], [-40, 80]]), innerPolys: [] },
    ])).toBeNull();
  });
});
