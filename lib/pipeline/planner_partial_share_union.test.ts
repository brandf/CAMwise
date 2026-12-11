// Planner partial-share union: two siblings each sharing
// part of the proving face (extentcrossdip §4.3,
// sharedsteprecord §4.4). The classifier measures
// shared_step_mm pairs on the union of the deeper regions,
// but the planner's record proof required ONE qualifying
// sibling whose bbox contains the whole pair segment, and
// the rect-fill proof required one sibling whose span
// covers the attaining interval plus margin — so the
// touching/overlapping split refused every dia > gap+0.01
// finish while the generator flies it. Census §0
// (battery_v426partialshareunion_2026-12-11.log, probe
// ~/workspace/tmp-scratch/v426partialshareunion/probe.ts;
// host rect [20,20,80,80], island [55,40,75,60] right
// gap 5, attaining y[40,60] on face x=80):
//   rect split touching at y=50 / overlapping y[45,55]:
//     classifier pair [80,20.5,80,79.5,19.9,20], planner
//     BR4.76 only (record and no-record rect-fill alike),
//     generator EM6.35 flies 34;
//   gapped split y49/y51: pair on the lower segment only,
//     planner refuses, generator clips 0;
//   shallow side x81: pair extent 0.9, refuses, clips 0;
//   triangle split apex at the join: pair null, clips 0.
// Stored five-job census: 0 shared_step records —
// production delta zero; classifier-emitted form.
//
// Run: bun test lib/pipeline/planner_partial_share_union.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "../execution/toolpaths.ts";
import {
  planTools,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { islandSharedStepMm } from "./classify.ts";
import type { ClassSeg } from "../geometry/index.ts";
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
const FULL_PAIR: Pair[] = [[80, 20.5, 80, 79.5, 19.9, 20]];
function host(pairs: Pair[] | null = FULL_PAIR): PlanInputLayer {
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
        bbox_mm: [20, 20, 80, 80] as Bbox,
      }],
      island_count: 1,
      islands: [{
        perim_mm: 80, bbox_mm: [55, 40, 75, 60] as Bbox,
        start_mm: [75, 50], outward_mm: [1, 0],
        wall_gap_mm: 5,
        wall_gap_face_mm: [80, 80, 80, 20] as Bbox,
        wall_gap_clip_mm: [20, 40, 1, 1],
        ...(pairs === null ? {} : { shared_step_mm: pairs }),
        loop_index: 0,
      }],
    },
  };
}
function sibling(name: string, bbox: Bbox, opts: {
  op?: string; area?: number; floor_z?: number; part?: string;
} = {}): PlanInputLayer {
  const op = opts.op ?? "pocket";
  const w = bbox[2] - bbox[0];
  const h = bbox[3] - bbox[1];
  return {
    layer: name,
    operation: op as PlanInputLayer["operation"],
    part: opts.part ?? "P01",
    start_depth: 0, cut_depth: 8, floor_z: opts.floor_z ?? 0,
    est: {
      bbox_mm: bbox, loop_count: 1, depth_mm: 8,
      area_mm2: opts.area ?? w * h,
      perimeter_mm: 2 * (w + h), min_width_mm: Math.min(w, h),
      corner_radius_mm: 0, shrink: 8,
      loop_rings: [{ perim_mm: 2 * (w + h), shrink: 8, collapse_mm: 30, notches: [] }],
    },
  };
}
const lower = (bbox: Bbox = [80, 20, 140, 50]) =>
  sibling("POCKET_D8.00", bbox);
const upper = (bbox: Bbox = [80, 50, 140, 80]) =>
  sibling("POCKET_D10.00", bbox, { floor_z: -2 });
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
        note: l.note,
      })),
  );
}
const refuse = (layers: PlanInputLayer[]) => {
  const fin = hostFinishes(layers);
  expect(fin.filter((f) => f.dia > 5.01)).toEqual([]);
  expect(fin.some((f) => f.tool_id === "BR4.76R2.00")).toBe(true);
};

describe("planner: partial-share union admits", () => {
  test("touching split + record admits BR6.35/BR9.53, both siblings named", () => {
    const fin = hostFinishes([host(), lower(), upper()]);
    expect(fin.some((f) => f.tool_id === "BR6.35R2.00")).toBe(true);
    expect(fin.some((f) => f.tool_id === "BR9.53R2.00")).toBe(true);
    const rescued = fin.find((f) => f.tool_id === "BR6.35R2.00")!;
    expect(rescued.note).toContain("step edge");
    expect(rescued.note).toContain("POCKET_D8.00");
    expect(rescued.note).toContain("POCKET_D10.00");
  });

  test("overlapping split + record admits", () => {
    const fin = hostFinishes([
      host(), lower([80, 20, 140, 55]), upper([80, 45, 140, 80]),
    ]);
    expect(fin.some((f) => f.tool_id === "BR9.53R2.00")).toBe(true);
  });

  test("touching rect split without record admits via rect-fill union", () => {
    const fin = hostFinishes([host(null), lower(), upper()]);
    expect(fin.some((f) => f.tool_id === "BR6.35R2.00")).toBe(true);
    const rescued = fin.find((f) => f.tool_id === "BR6.35R2.00")!;
    expect(rescued.note).toContain("POCKET_D8.00");
    expect(rescued.note).toContain("POCKET_D10.00");
  });

  test("classifier pair measured on the union admits at the planner", () => {
    const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg =>
      ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
    const rectSegs = (x0: number, y0: number, x1: number, y1: number) => [
      line(x0, y0, x1, y0), line(x1, y0, x1, y1),
      line(x1, y1, x0, y1), line(x0, y1, x0, y0),
    ];
    const pts = (list: [number, number][]) => list.map(([x, y]) => ({ x, y }));
    const pairs = islandSharedStepMm(
      rectSegs(20, 20, 80, 80), rectSegs(55, 40, 75, 60), [
        { poly: pts([[80, 20], [140, 20], [140, 50], [80, 50]]), innerPolys: [] },
        { poly: pts([[80, 50], [140, 50], [140, 80], [80, 80]]), innerPolys: [] },
      ],
    ) as Pair[] | null;
    expect(pairs).toEqual(FULL_PAIR);
    const fin = hostFinishes([host(pairs), lower(), upper()]);
    expect(fin.some((f) => f.tool_id === "BR9.53R2.00")).toBe(true);
  });

  test("control: one full sibling still admits, single name", () => {
    const fin = hostFinishes([host(), sibling("POCKET_D8.00", [80, 20, 140, 80])]);
    const rescued = fin.find((f) => f.tool_id === "BR6.35R2.00")!;
    expect(rescued).toBeDefined();
    expect(rescued.note).toContain("into POCKET_D8.00");
    expect(rescued.note).not.toContain("+");
  });

  test("cross-shift: stored JSON round-trip re-plans identical", () => {
    const layers = [host(), lower(), upper()];
    const before = hostFinishes(layers).map((f) => f.tool_id).sort();
    const revived = JSON.parse(JSON.stringify(layers)) as PlanInputLayer[];
    const after = hostFinishes(revived).map((f) => f.tool_id).sort();
    expect(after).toEqual(before);
    expect(after).toContain("BR9.53R2.00");
  });
});

describe("planner: unprovable partial-share forms refuse", () => {
  test("gapped split: coverage hole refuses (record and rect-fill)", () => {
    refuse([host(), lower([80, 20, 140, 49]), upper([80, 51, 140, 80])]);
    refuse([host(null), lower([80, 20, 140, 49]), upper([80, 51, 140, 80])]);
  });

  test("shallow side: extent past that sibling's bound / depth refuses", () => {
    // Hand pair claims 19.9; the lower sibling is 1 mm deep.
    refuse([host(), lower([80, 20, 81, 50]), upper()]);
    refuse([host(null), lower([80, 20, 81, 50]), upper()]);
  });

  test("one non-qualifying side refuses", () => {
    refuse([host(), lower(),
      sibling("POCKET_D10.00", [80, 50, 140, 80], { floor_z: 4 })]);
    refuse([host(), lower(),
      sibling("POCKET_D10.00", [80, 50, 140, 80], { floor_z: -2, part: "P02" })]);
    refuse([host(null), lower(),
      sibling("POCKET_D10.00", [80, 50, 140, 80], { floor_z: 4 })]);
  });

  test("hostile pair values never invent a union rescue", () => {
    // Non-rect siblings (area half the bbox) so the
    // rect-fill arm cannot admit the split on its own —
    // this leg isolates the record proof.
    const triLower = sibling("POCKET_D8.00", [80, 20, 140, 50], { area: 900 });
    const triUpper = sibling("POCKET_D10.00", [80, 50, 140, 80],
      { area: 900, floor_z: -2 });
    for (const pairs of [
      [[80, 20.5, 80, 79.5, Number.NaN, 20]],
      [[80, 20.5, 80, 79.5, 999, 20]], // extent past every sibling bound
      [[80, 20.5, 80, 79.5, 19.9, Number.POSITIVE_INFINITY]],
    ] as Pair[][]) {
      refuse([host(pairs), triLower, triUpper]);
    }
  });

  test("one half only refuses", () => {
    refuse([host(), lower()]);
    refuse([host(null), upper()]);
  });
});

// Generator-level pins (§0 first-hand): the admitted split
// flies, the refused splits clip — EM6.35 finish, gap 5.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426partialshareunion");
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

describe("generator: partial-share forms fly / clip as recorded", () => {
  test("touching split flies 34", () => {
    expect(fly("touch",
      hostEnts + rect("POCKET_D8.00", 80, 20, 140, 50) +
        rect("POCKET_D10.00", 80, 50, 140, 80),
      [host(), lower(), upper()])).toBe(34);
  });
  test("gapped / shallow / one-half splits clip 0", () => {
    expect(fly("gap",
      hostEnts + rect("POCKET_D8.00", 80, 20, 140, 49) +
        rect("POCKET_D10.00", 80, 51, 140, 80),
      [host(), lower(), upper()])).toBe(0);
    expect(fly("shallow",
      hostEnts + rect("POCKET_D8.00", 80, 20, 81, 50) +
        rect("POCKET_D10.00", 80, 50, 140, 80),
      [host(), lower(), upper()])).toBe(0);
    expect(fly("half",
      hostEnts + rect("POCKET_D8.00", 80, 20, 140, 50),
      [host(), lower()])).toBe(0);
  });
});
