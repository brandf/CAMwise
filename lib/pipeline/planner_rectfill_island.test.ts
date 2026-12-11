// Rect-fill step rescue with an island-bearing sibling
// (mergedholeextent §4.5 / partialshareunion §4.5,
// v426rectfillisland).
//
// islandStepRescue refused every sibling carrying islands,
// even a rectangular deeper sibling whose island stands far
// from the proving wall and cannot bound the step extent.
// Census (probe ~/workspace/tmp-scratch/v426rectfillisland/
// probe.ts; host [20,20,80,80], island [55,40,75,60] right
// gap 5, sibling [80,20,140,80], EM6.35 need extent
// dia-0.01-gap = 1.34, BR9.53 need 4.515):
//   sibling island [90,40,100,60] (wall distance 10):
//     generator flies 34, planner BR4.76 only;
//   island wall distance 1.4 / 2 / 4.6: flies 34;
//   distance 1 / touching the wall / far+near pair: clips 0;
//   island near the wall outside the attaining span
//     (y[65,75], y[70,80], y[20,30] at distance 1): clips 0
//     — the extent minimum runs over the shared interval,
//     so clearance is required of every sibling island,
//     whatever its span.
// Admission therefore where every sibling island record is
// well-formed (count matches, bbox inside the sibling bbox,
// perim > 0) and its bbox wall distance clears the needed
// extent + TOL, exactly as the sibling depth does. The bbox
// distance lower-bounds the true extent (island geometry
// lies inside its bbox), so the proof needs no shape trust
// beyond the records the rect-fill arm already reads.
// Anything else refuses exactly as today.
//
// Run: bun test lib/pipeline/planner_rectfill_island.test.ts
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
function host(): PlanInputLayer {
  return {
    layer: "POCKET_D4.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 4, floor_z: 4,
    est: {
      depth_mm: 4, area_mm2: 3600, min_width_mm: 60,
      perimeter_mm: 240, corner_radius_mm: 0,
      floor_fillet_radius_mm: 2,
      shrink: 8, loop_count: 1,
      bbox_mm: [20, 20, 80, 80],
      loop_rings: [{ perim_mm: 240, shrink: 8, collapse_mm: 30, notches: [] }],
      island_count: 1,
      islands: [{
        perim_mm: 80, bbox_mm: [55, 40, 75, 60],
        start_mm: [75, 50], outward_mm: [1, 0],
        wall_gap_mm: 5, wall_gap_face_mm: [80, 80, 80, 20],
        loop_index: 0,
      }],
    },
  };
}
function sibling(islands: Bbox[] | null, opts: {
  op?: string; islandCount?: number; perim?: number;
} = {}): PlanInputLayer {
  const op = opts.op ?? "pocket";
  return {
    layer: op === "profile" ? "PROFILE_THRU" : "POCKET_D8.00",
    operation: op as PlanInputLayer["operation"],
    part: "P01",
    start_depth: 0, cut_depth: 8, floor_z: 0,
    est: {
      bbox_mm: [80, 20, 140, 80], loop_count: 1, depth_mm: 8,
      area_mm2: 3600, perimeter_mm: 240, min_width_mm: 60,
      corner_radius_mm: 0, shrink: 8,
      loop_rings: [{ perim_mm: 240, shrink: 8, collapse_mm: 30, notches: [] }],
      ...(islands === null && opts.islandCount === undefined
        ? {}
        : {
            island_count: opts.islandCount ?? islands?.length ?? 0,
            ...(islands === null
              ? {}
              : {
                  islands: islands.map((b) => ({
                    perim_mm: opts.perim ??
                      2 * ((b[2] - b[0]) + (b[3] - b[1])),
                    bbox_mm: b,
                    start_mm: [b[2], (b[1] + b[3]) / 2] as [number, number],
                    outward_mm: [1, 0] as [number, number],
                  })),
                }),
          }),
    },
  };
}
function hostFinishes(layers: PlanInputLayer[]) {
  const { plans, error } = planTools(layers, st, 140, { P01: 8 });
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
const tools = (layers: PlanInputLayer[]) =>
  [...new Set(hostFinishes(layers).map((f) => f.tool_id))].sort();

describe("planner: island-bearing rect sibling rescues when islands clear the wall", () => {
  test("far island (distance 10) admits BR6.35/BR9.53, named", () => {
    const fin = hostFinishes([host(), sibling([[90, 40, 100, 60]])]);
    expect(fin.some((f) => f.tool_id === "BR6.35R2.00")).toBe(true);
    expect(fin.some((f) => f.tool_id === "BR9.53R2.00")).toBe(true);
    expect(fin.some((f) => f.tool_id === "BR4.76R2.00")).toBe(true);
    const rescued = fin.find((f) => f.tool_id === "BR6.35R2.00")!;
    expect(rescued.note).toContain("step edge");
    expect(rescued.note).toContain("POCKET_D8.00");
  });
  test("distance boundary: 1.4 admits BR6.35 only, 4.6 admits BR9.53", () => {
    const near = tools([host(), sibling([[81.4, 40, 91.4, 60]])]);
    expect(near).toContain("BR6.35R2.00");
    expect(near).not.toContain("BR9.53R2.00");
    const mid = tools([host(), sibling([[82, 40, 92, 60]])]);
    expect(mid).toContain("BR6.35R2.00");
    expect(mid).not.toContain("BR9.53R2.00");
    const far = tools([host(), sibling([[84.6, 40, 94.6, 60]])]);
    expect(far).toContain("BR9.53R2.00");
  });
  test("multiple far islands / profile sibling admit", () => {
    expect(tools([host(), sibling([[90, 25, 100, 35], [110, 45, 120, 65]])]))
      .toContain("BR9.53R2.00");
    expect(tools([host(), sibling([[90, 40, 100, 60]], { op: "profile" })])
      .some((t) => t.startsWith("BR9.53"))).toBe(true);
  });
  test("cross-shift: stored JSON round-trip admits identically", () => {
    const layers = [host(), sibling([[90, 40, 100, 60]])];
    const round = JSON.parse(JSON.stringify(layers)) as PlanInputLayer[];
    expect(tools(round)).toEqual(tools(layers));
    expect(tools(round)).toContain("BR9.53R2.00");
  });
});

describe("planner: island too near the wall / hostile records refuse as today", () => {
  const refuse = (layers: PlanInputLayer[]) => {
    const fin = hostFinishes(layers);
    expect(fin.filter((f) => f.dia > 5.01)).toEqual([]);
    expect(fin.some((f) => f.tool_id === "BR4.76R2.00")).toBe(true);
  };
  test("distance 1 / touching / near outside attaining span", () => {
    refuse([host(), sibling([[81, 40, 91, 60]])]);
    refuse([host(), sibling([[80, 40, 90, 60]])]);
    refuse([host(), sibling([[81, 65, 91, 75]])]);
    refuse([host(), sibling([[81, 20, 91, 30]])]);
  });
  test("one far + one near island refuses", () => {
    refuse([host(), sibling([[110, 40, 120, 60], [81, 40, 91, 60]])]);
  });
  test("hostile island records refuse", () => {
    // Count mismatch both ways, count without records.
    refuse([host(), sibling([[90, 40, 100, 60]], { islandCount: 2 })]);
    refuse([host(), sibling([[90, 40, 100, 60]], { islandCount: 0 })]);
    refuse([host(), sibling(null, { islandCount: 1 })]);
    // Bbox outside the sibling, degenerate, non-finite, perim 0.
    refuse([host(), sibling([[135, 40, 145, 60]])]);
    refuse([host(), sibling([[90, 40, 90, 60]])]);
    refuse([host(), sibling([[Number.NaN, 40, 100, 60]])]);
    refuse([host(), sibling([[90, 40, 100, 60]], { perim: 0 })]);
  });
});

// Generator pins: admitted forms fly, refused forms clip.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426rectfillisland-test");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});
type Pt = [number, number];
const poly = (layer: string, pts: Pt[]) =>
  `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n` +
  pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
const rect = (layer: string, b: Bbox) =>
  poly(layer, [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]]);
function fly(name: string, islands: Bbox[]) {
  const dir = mkdtempSync(join(SCRATCH, name + "-"));
  DIRS.push(dir);
  const ents = rect("POCKET_D4.00", [20, 20, 80, 80]) +
    rect("POCKET_D4.00", [55, 40, 75, 60]) +
    rect("POCKET_D8.00", [80, 20, 140, 80]) +
    islands.map((b) => rect("POCKET_D8.00", b)).join("");
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3, job_id: name, config_snapshot: {}, z_top: 8,
    parts: [{ name: "P01", height_mm: 8, z_top: 8, top_z: 8 }],
    material: null, suggested_material: { x: 200, y: 200, thickness: 8 },
    layers: [host(), sibling(islands)],
    tool_plan: { chosen: "A", plans: [{ id: "A",
      tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30,
        plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3.0, stepover_mm: 2.54 }],
      layers: [{ operation: "pocket", kind: "finish", layer: "POCKET_D4.00",
        tool_id: "EM6.35", allowance_mm: 0, tabs: null }] }] },
    cut_order: ["drill", "pocket", "profile"],
  }, null, 2));
  const env = toolpathsEnvelope(dir) as {
    ok: boolean;
    toolpaths?: { operations: { moves: unknown[]; skipped?: { reason: string }[] }[] };
  };
  expect(env.ok).toBe(true);
  const op = env.toolpaths!.operations[0]!;
  return { moves: op.moves.length, skipped: (op.skipped ?? []).map((s) => s.reason) };
}
describe("generator: admitted island forms fly, near forms clip", () => {
  test("far / distance 1.4 flies 34", () => {
    expect(fly("far", [[90, 40, 100, 60]]).moves).toBe(34);
    expect(fly("d14", [[81.4, 40, 91.4, 60]]).moves).toBe(34);
  });
  test("distance 1 / touching clips", () => {
    const near = fly("d1", [[81, 40, 91, 60]]);
    expect(near.moves).toBe(0);
    expect(near.skipped).toContain("finish_clipped_by_island");
    expect(fly("touch", [[80, 40, 90, 60]]).moves).toBe(0);
  });
});
