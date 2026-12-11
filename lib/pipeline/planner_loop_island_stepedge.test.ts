// Planner step-edge rescue for island finish admission
// (loopislandplanner §4.3, v426loopislandstepedge).
//
// islandFinishClipGapMm refused a finishVariant / bull-nose
// finish whenever a recorded island wall_gap_mm clips the
// finish dia, reading no siblings — even when a deeper /
// profile sibling's F13 step ring rides the shared wall and
// the finish flies whole (estFinish already prices that
// guarded form). Census §0 (battery_v426loopislandstepedge
// _2026-12-10.log, probe ~/workspace/tmp-scratch/
// v426loopislandstepedge/probe.ts; host rect [20,20,80,80],
// island [55,40,75,60] right gap 5, EM6.35 finish, stored
// stale min_width 60 — a fresh layer folds the gap into
// min_width and caps the tool below the clip dia):
//   rect sibling sharing the right wall: flies 34, est
//     22.734, planner admits no dia > 5.01 finish;
//   profile sibling sharing the wall: flies 34, refused;
//   sibling depth 2 (extent >= dia-0.01-gap = 1.34): flies
//     34; depth 1: flies 0 clipped;
//   sibling span y[30,70] / y[34,66]: flies 42; y[35,65] /
//     y[34.5,65.5]: flies 0 (shared interval shortened by
//     toolR each end, uniform tails still clip);
//   pentagon sibling, same bbox, point-touching the wall:
//     flies 0 clipped, est 22.734 — bbox records alone
//     cannot distinguish rescue from clip;
//   gap 2 (sub-toolR): flies 0, est 0 — no step ring
//     rescues it (wallgapsubr).
// Admission therefore only where the rescue is provable
// from the records: host and sibling both rectangular
// (single loop, area fills the bbox, perimeter the bbox
// perimeter — a simple loop inside its bbox with the
// bbox's area IS the rectangle), the proving face on a
// host bbox side with the island's other bbox gaps clear
// of the dia, a qualifying deeper/profile sibling filling
// its bbox against that side with extent at least
// dia-0.01-gap, and the island projection inside the
// shared interval shortened by toolR plus the tail-clear
// margin. Everything else refuses exactly as today.
//
// Run: bun test lib/pipeline/planner_loop_island_stepedge.test.ts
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
function host(opts: {
  fillet?: number | null;
  gap?: number;
  island?: Bbox;
  face?: Bbox | null;
  area?: number;
  loopCount?: number;
  childOuters?: boolean;
} = {}): PlanInputLayer {
  const isl = opts.island ?? [55, 40, 75, 60];
  return {
    layer: "POCKET_D4.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 4, floor_z: 4,
    est: {
      depth_mm: 4, area_mm2: opts.area ?? 3600, min_width_mm: 60,
      perimeter_mm: 240, corner_radius_mm: 0,
      floor_fillet_radius_mm: opts.fillet ?? null,
      shrink: 8, loop_count: opts.loopCount ?? 1,
      bbox_mm: [20, 20, 80, 80],
      loop_rings: [{ perim_mm: 240, shrink: 8, collapse_mm: 30, notches: [] }],
      island_count: 1,
      islands: [{
        perim_mm: 80, bbox_mm: isl,
        start_mm: [isl[2], (isl[1] + isl[3]) / 2], outward_mm: [1, 0],
        wall_gap_mm: opts.gap ?? 5,
        ...(opts.face === null
          ? {}
          : { wall_gap_face_mm: opts.face ?? [80, 80, 80, 20] as Bbox }),
        loop_index: 0,
      }],
      ...(opts.childOuters
        ? { child_outers: [{ bbox_mm: [58, 43, 72, 57] as Bbox, perimeter_mm: 44, shrink: 6.283, start_mm: [72, 50] as [number, number] }] }
        : {}),
    },
  };
}
function sibling(bbox: Bbox, opts: {
  op?: string; area?: number; floor_z?: number; part?: string;
  islands?: boolean; noArea?: boolean;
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
      ...(opts.noArea ? {} : { area_mm2: opts.area ?? w * h }),
      perimeter_mm: 2 * (w + h), min_width_mm: Math.min(w, h),
      corner_radius_mm: 0, shrink: 8,
      loop_rings: [{ perim_mm: 2 * (w + h), shrink: 8, collapse_mm: 30, notches: [] }],
      ...(opts.islands
        ? { island_count: 1, islands: [{ perim_mm: 40, bbox_mm: [81, 40, 91, 60] as Bbox, start_mm: [91, 50] as [number, number], outward_mm: [1, 0] as [number, number] }] }
        : {}),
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
        seconds: l.seconds,
        note: l.note,
      })),
  );
}

describe("planner: provable step-edge rescue admits the finish", () => {
  test("bull-nose pair: rect deeper sibling sharing the wall admits BR6.35/BR9.53", () => {
    const fin = hostFinishes([host({ fillet: 2 }), sibling([80, 20, 140, 80])]);
    // Base: only BR4.76 (flies both sides of the gap).
    expect(fin.some((f) => f.tool_id === "BR6.35R2.00")).toBe(true);
    expect(fin.some((f) => f.tool_id === "BR9.53R2.00")).toBe(true);
    expect(fin.some((f) => f.tool_id === "BR4.76R2.00")).toBe(true);
    // The rescue is named, never silent.
    const rescued = fin.find((f) => f.tool_id === "BR6.35R2.00")!;
    expect(rescued.note).toContain("step edge");
    expect(rescued.note).toContain("POCKET_D8.00");
  });

  test("finishVariant: EM6.35 finish admitted over the rescued gap", () => {
    const fin = hostFinishes([host(), sibling([80, 20, 140, 80])]);
    expect(fin.some((f) => f.tool_id === "EM6.35")).toBe(true);
  });

  test("profile sibling sharing the wall admits", () => {
    const fin = hostFinishes([
      host({ fillet: 2 }), sibling([80, 20, 140, 80], { op: "profile" }),
    ]);
    expect(fin.some((f) => f.dia > 5.01)).toBe(true);
  });

  test("extent boundary: sibling depth 1.4 admits, depth 1 refuses", () => {
    // Needed extent dia-0.01-gap = 1.34 at EM/BR6.35.
    const deep = hostFinishes([host({ fillet: 2 }), sibling([80, 20, 81.4, 80])]);
    expect(deep.some((f) => f.tool_id === "BR6.35R2.00")).toBe(true);
    const shallow = hostFinishes([host({ fillet: 2 }), sibling([80, 20, 81, 80])]);
    expect(shallow.filter((f) => f.dia > 5.01)).toEqual([]);
  });

  test("span margin boundary: span y[34,66] admits, y[34.5,65.5] refuses", () => {
    const wide = hostFinishes([host({ fillet: 2 }), sibling([80, 34, 140, 66])]);
    expect(wide.some((f) => f.tool_id === "BR6.35R2.00")).toBe(true);
    const narrow = hostFinishes([host({ fillet: 2 }), sibling([80, 34.5, 140, 65.5])]);
    expect(narrow.filter((f) => f.dia > 5.01)).toEqual([]);
  });
});

describe("planner: unprovable rescue refuses exactly as today", () => {
  const refuse = (layers: PlanInputLayer[]) => {
    const fin = hostFinishes(layers);
    expect(fin.filter((f) => f.dia > 5.01)).toEqual([]);
    // Not a blanket ban: the flies-both BR4.76 pair stands.
    expect(fin.some((f) => f.tool_id === "BR4.76R2.00")).toBe(true);
  };
  test("no sibling / far-wall sibling", () => {
    refuse([host({ fillet: 2 })]);
    refuse([host({ fillet: 2 }), sibling([-40, 20, 20, 80])]);
  });
  test("pentagon sibling: same bbox, area does not fill it", () => {
    refuse([host({ fillet: 2 }), sibling([80, 20, 140, 80], { area: 2700 })]);
  });
  test("sibling area absent / sibling island near the wall", () => {
    // Island [81,40,91,60] stands 1 mm from the proving
    // wall, under the 1.34 extent EM/BR6.35 needs — clips
    // in the generator. A far island admits instead
    // (planner_rectfill_island.test.ts, v426rectfillisland).
    refuse([host({ fillet: 2 }), sibling([80, 20, 140, 80], { noArea: true })]);
    refuse([host({ fillet: 2 }), sibling([80, 20, 140, 80], { islands: true })]);
  });
  test("shallower / equal-floor / other-part sibling", () => {
    refuse([host({ fillet: 2 }), sibling([80, 20, 140, 80], { floor_z: 4 })]);
    refuse([host({ fillet: 2 }), sibling([80, 20, 140, 80], { floor_z: 6 })]);
    refuse([host({ fillet: 2 }), sibling([80, 20, 140, 80], { part: "P02" })]);
  });
  test("sub-toolR gap 2: no step ring rescues", () => {
    const fin = hostFinishes([
      host({ fillet: 2, gap: 2, island: [58, 40, 78, 60] }),
      sibling([80, 20, 140, 80]),
    ]);
    expect(fin.filter((f) => f.dia > 2.01)).toEqual([]);
  });
  test("absent / bogus proving face", () => {
    refuse([host({ fillet: 2, face: null }), sibling([80, 20, 140, 80])]);
    refuse([host({ fillet: 2, face: [70, 80, 70, 20] }), sibling([80, 20, 140, 80])]);
  });
  test("host not rectangular / multi-loop / child outers", () => {
    refuse([host({ fillet: 2, area: 3200 }), sibling([80, 20, 140, 80])]);
    refuse([host({ fillet: 2, loopCount: 2 }), sibling([80, 20, 140, 80])]);
    refuse([host({ fillet: 2, childOuters: true }), sibling([80, 20, 140, 80])]);
  });
  test("island near another wall: other bbox gap under the dia", () => {
    // Island [55,24,75,44]: bottom gap 4 clips at BR6.35
    // whatever the right-wall step ring does. Stacked
    // boguswallgap clamp: effective gap min(5, 4) = 4 also
    // clips BR4.76, so no dia > 4.01 finish stands.
    const fin = hostFinishes([host({ fillet: 2, island: [55, 24, 75, 44] }), sibling([80, 20, 140, 80])]);
    expect(fin.filter((f) => f.dia > 4.01)).toEqual([]);
  });
});

// Generator pins: the admitted forms fly, the refused
// hostile forms clip — admission tracks the generator.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426loopislandstepedge-test");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});
type Pt = [number, number];
const poly = (layer: string, pts: Pt[]) =>
  `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n` +
  pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
const rect = (layer: string, x0: number, y0: number, x1: number, y1: number) =>
  poly(layer, [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]);
const hostEnts = rect("POCKET_D4.00", 20, 20, 80, 80) + rect("POCKET_D4.00", 55, 40, 75, 60);
function fly(name: string, ents: string, layers: PlanInputLayer[]) {
  const dir = mkdtempSync(join(SCRATCH, name + "-"));
  DIRS.push(dir);
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3, job_id: name, config_snapshot: {}, z_top: 8,
    parts: [{ name: "P01", height_mm: 8, z_top: 8, top_z: 8 }],
    material: null, suggested_material: { x: 200, y: 200, thickness: 8 },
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
    toolpaths?: { operations: { moves: unknown[]; skipped?: { reason: string }[] }[] };
  };
  expect(env.ok).toBe(true);
  const op = env.toolpaths!.operations[0]!;
  return { moves: op.moves.length, skipped: (op.skipped ?? []).map((s) => s.reason) };
}
describe("generator: admitted rescue flies, hostile clips", () => {
  test("rect sibling full wall / depth 1.4 / span y[34,66]: flies", () => {
    expect(fly("full", hostEnts + rect("POCKET_D8.00", 80, 20, 140, 80),
      [host(), sibling([80, 20, 140, 80])]).moves).toBe(34);
    expect(fly("depth", hostEnts + rect("POCKET_D8.00", 80, 20, 81.4, 80),
      [host(), sibling([80, 20, 81.4, 80])]).moves).toBe(34);
    expect(fly("span", hostEnts + rect("POCKET_D8.00", 80, 34, 140, 66),
      [host(), sibling([80, 34, 140, 66])]).moves).toBe(42);
  });
  test("pentagon / depth 1 / span y[34.5,65.5]: clipped", () => {
    const pent = fly("pent",
      hostEnts + poly("POCKET_D8.00", [[80, 50], [110, 20], [140, 20], [140, 80], [110, 80], [80, 50]]),
      [host(), sibling([80, 20, 140, 80], { area: 2700 })]);
    expect(pent.moves).toBe(0);
    expect(pent.skipped).toContain("finish_clipped_by_island");
    expect(fly("depth1", hostEnts + rect("POCKET_D8.00", 80, 20, 81, 80),
      [host(), sibling([80, 20, 81, 80])]).moves).toBe(0);
    expect(fly("spanN", hostEnts + rect("POCKET_D8.00", 80, 34.5, 140, 65.5),
      [host(), sibling([80, 34.5, 140, 65.5])]).moves).toBe(0);
  });
});
