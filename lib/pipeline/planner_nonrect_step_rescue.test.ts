// Non-rectangular step rescue: census + decision pin
// (loopislandstepedge §4.1, v426nonrectsteprescue).
//
// Census first-hand on base ce75833 (probe
// ~/workspace/tmp-scratch/v426nonrectsteprescue/probe.ts;
// host rect [20,20,80,80], island [55,40,75,60] right
// gap 5, EM6.35 finish, stored stale min_width 60):
//   rect sibling sharing the wall (control): flies 34,
//     planner admits BR4.76/6.35/9.53 (rect-fill proof,
//     v426loopislandstepedge, merged in stack34);
//   triangle sibling, base on the wall: flies 34,
//     estFinish 22.734, planner admits no dia > 5.01;
//   pentagon sibling, same bbox, point-touching the
//     wall: flies 0 clipped, estFinish 22.734 — bbox
//     records alone cannot distinguish rescue from clip,
//     so bbox-only admission would phantom;
//   rect sibling carrying an island at x82 (step extent
//     2 >= dia-0.01-gap = 1.34): flies 34, refused;
//   L-notch host, short island [14,18,38,38] gap 6, rect
//     sibling sharing the notch face: flies 46, refused;
//   multi-loop, both loops gap 5, one triangle-rescued:
//     flies 34 (rescued loop) + clip skip, refused whole.
// The records on this base (bbox/area/perimeter/face/clip)
// cannot prove the shared segment or its extent for the
// non-rectangular forms, and the general form — a
// classifier shared-step record (segment + extent per
// island) with a planner reader — is already built and
// READY in v426sharedsteprecord (tip 9df9053, triangle /
// L-notch / island-sibling / multi-loop partial admission,
// deeper-pocket emission), with profile/filleted emission
// in v426profilesteprecord (tip 592f7ad), both awaiting
// the stacked cohort merge and neither an ancestor of
// ce75833. Duplicating that mechanism here would collide
// at the stack; this slice therefore pins the decision:
// without a shared-step record the non-rectangular forms
// refuse exactly as today (the no-record refusal those
// slices also pin, so these pins stand after the union),
// the rect-fill rescue is unchanged, and admission of the
// flown forms arrives with the record at stack time
// (sharedsteprecord §4.1 composition: union the rect-fill
// and record proofs, one rescued-note shape).
//
// Run: bun test lib/pipeline/planner_nonrect_step_rescue.test.ts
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
type Pt = [number, number];
function host(opts: { secondIslandAbsentGap?: boolean } = {}): PlanInputLayer {
  return {
    layer: "POCKET_D4.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 4, floor_z: 4,
    est: {
      depth_mm: 4, area_mm2: 3600, min_width_mm: 60,
      perimeter_mm: 240, corner_radius_mm: 0,
      floor_fillet_radius_mm: 2,
      shrink: 8, loop_count: 1, bbox_mm: [20, 20, 80, 80],
      loop_rings: [{ perim_mm: 240, shrink: 8, collapse_mm: 30, notches: [], bbox_mm: [20, 20, 80, 80] as Bbox }],
      island_count: opts.secondIslandAbsentGap ? 2 : 1,
      islands: [
        {
          perim_mm: 80, bbox_mm: [55, 40, 75, 60] as Bbox,
          start_mm: [75, 50] as Pt, outward_mm: [1, 0] as Pt,
          wall_gap_mm: 5, wall_gap_face_mm: [80, 80, 80, 20] as Bbox,
          loop_index: 0,
        },
        ...(opts.secondIslandAbsentGap
          ? [{
              perim_mm: 40, bbox_mm: [30, 30, 40, 40] as Bbox,
              start_mm: [40, 35] as Pt, outward_mm: [1, 0] as Pt,
              loop_index: 0,
            }]
          : []),
      ],
    },
  };
}
function sibling(bbox: Bbox, opts: {
  area?: number; perim?: number; islands?: boolean;
} = {}): PlanInputLayer {
  const w = bbox[2] - bbox[0];
  const h = bbox[3] - bbox[1];
  return {
    layer: "POCKET_D8.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8, floor_z: 0,
    est: {
      bbox_mm: bbox, loop_count: 1, depth_mm: 8,
      area_mm2: opts.area ?? w * h,
      perimeter_mm: opts.perim ?? 2 * (w + h),
      min_width_mm: Math.min(w, h), corner_radius_mm: 0, shrink: 8,
      loop_rings: [{ perim_mm: opts.perim ?? 2 * (w + h), shrink: 8, collapse_mm: 30, notches: [] }],
      ...(opts.islands
        ? { island_count: 1, islands: [{ perim_mm: 80, bbox_mm: [82, 40, 102, 60] as Bbox, start_mm: [102, 50] as Pt, outward_mm: [1, 0] as Pt }] }
        : {}),
    },
  };
}
const triangle = () => sibling([80, 20, 140, 80], { area: 1800, perim: 194.164 });
const pentagon = () => sibling([80, 20, 140, 80], { area: 2700, perim: 223.606 });
function lhost(): PlanInputLayer {
  return {
    layer: "POCKET_D4.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 4, floor_z: 4,
    est: {
      depth_mm: 4, area_mm2: 3756, min_width_mm: 60,
      perimeter_mm: 280, corner_radius_mm: 0,
      floor_fillet_radius_mm: 2,
      shrink: 8, loop_count: 1, bbox_mm: [0, 0, 70, 70],
      loop_rings: [{ perim_mm: 280, shrink: 8, collapse_mm: 30, notches: [], bbox_mm: [0, 0, 70, 70] as Bbox }],
      island_count: 1,
      islands: [{
        perim_mm: 88, bbox_mm: [14, 18, 38, 38] as Bbox,
        start_mm: [38, 28] as Pt, outward_mm: [1, 0] as Pt,
        wall_gap_mm: 6, wall_gap_face_mm: [44, 44, 0, 44] as Bbox,
        wall_gap_clip_mm: [6, 30, 0, 1] as Bbox, loop_index: 0,
      }],
    },
  };
}
function multihost(): PlanInputLayer {
  const isl = (y: number, li: number) => ({
    perim_mm: 80, bbox_mm: [55, y + 20, 75, y + 40] as Bbox,
    start_mm: [75, y + 30] as Pt, outward_mm: [1, 0] as Pt,
    wall_gap_mm: 5, wall_gap_face_mm: [80, y + 60, 80, y] as Bbox,
    loop_index: li,
  });
  return {
    layer: "POCKET_D4.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 4, floor_z: 4,
    est: {
      depth_mm: 4, area_mm2: 7200, min_width_mm: 60,
      perimeter_mm: 480, corner_radius_mm: 0,
      floor_fillet_radius_mm: 2,
      shrink: 16, loop_count: 2, bbox_mm: [20, 20, 80, 160],
      loop_rings: [
        { perim_mm: 240, shrink: 8, collapse_mm: 30, notches: [], bbox_mm: [20, 20, 80, 80] as Bbox },
        { perim_mm: 240, shrink: 8, collapse_mm: 30, notches: [], bbox_mm: [20, 100, 80, 160] as Bbox },
      ],
      island_count: 2, islands: [isl(20, 0), isl(100, 1)],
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
const refuse = (layers: PlanInputLayer[], maxDia = 5.01) => {
  const fin = hostFinishes(layers);
  expect(fin.filter((f) => f.dia > maxDia)).toEqual([]);
  // Not a blanket ban: the flies-both BR4.76 pair stands.
  expect(fin.some((f) => f.tool_id === "BR4.76R2.00")).toBe(true);
};

describe("planner: non-rect step rescue without a shared-step record refuses", () => {
  test("rect control: rect-fill proof still admits, rescue named", () => {
    const fin = hostFinishes([host(), sibling([80, 20, 140, 80])]);
    expect(fin.some((f) => f.tool_id === "BR6.35R2.00")).toBe(true);
    expect(fin.some((f) => f.tool_id === "BR9.53R2.00")).toBe(true);
    const rescued = fin.find((f) => f.tool_id === "BR6.35R2.00")!;
    expect(rescued.note).toContain("rescued by the step edge into POCKET_D8.00");
  });
  test("triangle-base sibling: flown form, no record, refused", () => {
    refuse([host(), triangle()]);
  });
  test("pentagon sibling, same bbox: bbox-only admission would phantom", () => {
    refuse([host(), pentagon()]);
  });
  test("L-notch host, rect sibling on the notch face: refused", () => {
    refuse([lhost(), sibling([0, 44, 44, 70])], 6.01);
  });
  // Hostile / composition forms (brief): each flies or
  // would phantom under a weaker proof, and each refuses
  // without the record — the same refusals the record
  // slices pin, so they stand after the stack union.
  test("sibling with islands (extent 2 at the wall): rect-fill island proof admits (flown 34)", () => {
    // v426rectfillisland: island bbox clears proving wall by
    // needed extent; census form flies, admission correct.
    const fin = hostFinishes([host(), sibling([80, 20, 140, 80], { islands: true })]);
    expect(fin.some((f) => f.tool_id === "BR6.35R2.00")).toBe(true);
  });
  test("multi-loop all-clip, one triangle-rescued: refused whole", () => {
    refuse([multihost(), triangle()]);
  });
  test("absent wall_gap on a second island blocks even the rect rescue", () => {
    refuse([host({ secondIslandAbsentGap: true }), sibling([80, 20, 140, 80])]);
  });
  test("hostile sibling records (NaN / negative / huge area) invent no admission", () => {
    refuse([host(), sibling([80, 20, 140, 80], { area: NaN })]);
    refuse([host(), sibling([80, 20, 140, 80], { area: -3600 })]);
    refuse([host(), sibling([80, 20, 140, 80], { area: 1e12, perim: 1e12 })]);
  });
  // Cross-shift: the stored form is the reachable one, so
  // a JSON round-trip of the layers (stored job re-planned
  // in a later run) must plan identically — refusal and
  // rect admission alike, notes included.
  test("stored round-trip: re-planned layers identical", () => {
    for (const layers of [
      [host(), triangle()],
      [host(), sibling([80, 20, 140, 80])],
    ]) {
      const stored = JSON.parse(JSON.stringify(layers)) as PlanInputLayer[];
      expect(hostFinishes(stored)).toEqual(hostFinishes(layers));
    }
  });
});

// Generator pins: the refused forms fly (triangle / L-notch)
// or clip (pentagon) exactly as the census measured — the
// refusal is a records proof gap, not a generator limit,
// and the pentagon is why bbox-only admission cannot close it.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426nonrectsteprescue-test");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});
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
describe("generator: census forms fly / clip as measured", () => {
  test("triangle-base sibling flies 34; pentagon clips 0", () => {
    const tri = fly("tri",
      hostEnts + poly("POCKET_D8.00", [[80, 20], [140, 50], [80, 80], [80, 20]]),
      [host(), triangle()]);
    expect(tri.moves).toBe(34);
    const pent = fly("pent",
      hostEnts + poly("POCKET_D8.00", [[80, 50], [110, 20], [140, 20], [140, 80], [110, 80], [80, 50]]),
      [host(), pentagon()]);
    expect(pent.moves).toBe(0);
    expect(pent.skipped).toContain("finish_clipped_by_island");
  });
  test("sibling island at x82 flies 34; multi-loop rescued loop flies 34 + clip skip", () => {
    const isl = fly("sibisl",
      hostEnts + rect("POCKET_D8.00", 80, 20, 140, 80) + rect("POCKET_D8.00", 82, 40, 102, 60),
      [host(), sibling([80, 20, 140, 80], { islands: true })]);
    expect(isl.moves).toBe(34);
    const multi = fly("multi",
      hostEnts + rect("POCKET_D4.00", 20, 100, 80, 160) +
      rect("POCKET_D4.00", 55, 120, 75, 140) +
      poly("POCKET_D8.00", [[80, 20], [140, 50], [80, 80], [80, 20]]),
      [multihost(), triangle()]);
    expect(multi.moves).toBe(34);
    expect(multi.skipped).toContain("finish_clipped_by_island");
  });
  test("L-notch short island + rect sibling on notch face flies 46", () => {
    const l = fly("lnotch",
      poly("POCKET_D4.00", [[0, 0], [70, 0], [70, 70], [44, 70], [44, 44], [0, 44], [0, 0]]) +
      rect("POCKET_D4.00", 14, 18, 38, 38) + rect("POCKET_D8.00", 0, 44, 44, 70),
      [lhost(), sibling([0, 44, 44, 70])]);
    expect(l.moves).toBe(46);
  });
});
