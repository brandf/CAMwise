// estFinish reads wall_gap_mm in child clip attribution
// (childclipprice §4.1, v426childreentrant).
//
// v426childclipprice made the finish clip per-loop when
// child_outers are present, but its proof is the bbox side
// gap only: a reentrant child or parent wall (every bbox gap
// wide, true island-to-wall gap under dia) clips unseen and
// the estimator prices contours the generator skips whole.
// The single-loop and loop_rings-attributed forms already
// read the classifier's true wall_gap_mm (v426wallgapphantom
// / v426loopislandattr, islandProvesClip); the child
// attribution block is the last form that does not.
//
// Measured §0 (battery_v426childreentrant_2026-12-10.log,
// probe ~/workspace/tmp-scratch/v426childreentrant/probe.ts,
// EM6.35 feed 30 plunge 10, depth 8, gap 5, stored/hand
// plan, no complete loop_rings attribution):
//   child reentrant (outer 100 / island 70 / child L-notch
//     bbox 50 perim 200 / island2 30x15, bbox gaps
//     10/10/10/25, wall_gap_mm 6): generator flies parent +
//     island only (30 moves, finish_clipped_by_island on
//     the child loop), flown price 46.896 s; base est
//     67.802 — phantom 20.906 (child + island2). A deeper
//     pocket sharing the child's right wall still flies 30
//     clipped (the proving face is the notch, not that
//     wall), so the wall_gap guard's reaching test alone
//     governs, exactly as in islandProvesClip.
//   parent reentrant (L-notch outer bbox 70 perim 280 /
//     island 40x20 bbox gaps 14/16/18/32, wall_gap_mm 6 /
//     child 20x10 inside the island): generator flies the
//     child only (11 moves, clip skip on the parent loop),
//     child-only price 3.297 s (measured on base via the
//     bbox-proving parent-clip form with the same child);
//     base est 31.895 — phantom 28.598 (parent + island).
//
// Model: inside the existing child attribution (single
// parent loop, known siblings, valid layer bbox, every
// child bbox valid / inside / smaller), an attributed
// island proves its host loop clipped via islandProvesClip
// — bbox side gap OR wall_gap_mm under dia - 0.01, each
// under its step-edge guard (proving-side touch for the
// bbox proof, reaching-only for the wall_gap proof, which
// names no side). Absent / invalid wall_gap_mm, unknown
// siblings, and unprovable attribution price as today.
//
// Run: bun test lib/pipeline/est_finish_child_reentrant.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "../execution/toolpaths.ts";
import {
  estFinish,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { ToolplanConfig } from "../model/index.ts";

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
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};

const st = toolplanSettings(CFG);
st._part_z_top = {};
const tool = makeEndmill(6.35, st); // feed 30, plunge 10

type B = [number, number, number, number];
function island(perim: number, bbox: B, wallGap?: number) {
  return {
    perim_mm: perim,
    bbox_mm: bbox,
    start_mm: [bbox[2], (bbox[1] + bbox[3]) / 2] as [number, number],
    outward_mm: [1, 0] as [number, number],
    ...(wallGap !== undefined ? { wall_gap_mm: wallGap } : {}),
  };
}

function pocket(est: PlanInputLayer["est"]): PlanInputLayer {
  return {
    layer: "POCKET_D8.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 8,
    floor_z: 0,
    est,
  };
}

// Child L-notch (bbox 45..95, perim 200) inside island 70
// inside outer 100; island2 30x15 at bbox gaps 10/10/10/25
// from the child bbox, true gap to the notch face carried
// as wall_gap_mm. Parent island wall_gap 15 (true gap).
// Full price 67.802, child-clipped (parent + island) 46.896.
const childRe = (wallGap?: number) => pocket({
  perimeter_mm: 400, depth_mm: 8, loop_count: 1, shrink: 8,
  bbox_mm: [20, 20, 120, 120] as B,
  island_count: 2,
  islands: [
    island(280, [35, 35, 105, 105], 15),
    island(90, [55, 55, 85, 70], wallGap),
  ],
  child_outers: [{
    bbox_mm: [45, 45, 95, 95] as B,
    perimeter_mm: 200, shrink: 8, start_mm: [95, 70] as [number, number],
  }],
});

// Parent L-notch (bbox 70, perim 280), island 40x20 at bbox
// gaps 14/16/18/32 with wall_gap_mm to the notch face,
// child 20x10 inside the island. Full price 31.895,
// parent-clipped (child only) 3.297.
const parentRe = (wallGap?: number) => pocket({
  perimeter_mm: 280, depth_mm: 8, loop_count: 1,
  bbox_mm: [0, 0, 70, 70] as B,
  island_count: 1,
  islands: [island(120, [14, 18, 54, 38], wallGap)],
  child_outers: [{
    bbox_mm: [24, 23, 44, 33] as B,
    perimeter_mm: 60, shrink: 8, start_mm: [44, 28] as [number, number],
  }],
});

function sibling(bbox: B): PlanInputLayer {
  return {
    layer: "POCKET_D12.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 12, floor_z: -4, est: { bbox_mm: bbox },
  };
}

describe("estFinish: wall_gap_mm proves the child clip at a reentrant wall", () => {
  test("child wall_gap 6, bbox gaps wide: parent + island only", () => {
    // Base: 67.802 (child + island2 phantom 20.906).
    expect(estFinish(childRe(6), tool, st, [])).toBeCloseTo(46.896, 3);
  });

  test("boundary: wall_gap 6.30 clipped, 6.34 flown at full price", () => {
    expect(estFinish(childRe(6.3), tool, st, [])).toBeCloseTo(46.896, 3);
    expect(estFinish(childRe(6.34), tool, st, [])).toBeCloseTo(67.802, 3);
  });

  test("absent / invalid wall_gap_mm: priced as today, never invented", () => {
    for (const g of [undefined, -1, Number.NaN]) {
      expect(estFinish(childRe(g), tool, st, [])).toBeCloseTo(67.802, 3);
    }
  });

  test("siblings unknown (absent): priced as today", () => {
    expect(estFinish(childRe(6), tool, st)).toBeCloseTo(67.802, 3);
  });

  test("smaller tool fits the true gap: priced, not clipped", () => {
    const small = makeEndmill(3.175, st);
    expect(estFinish(childRe(6), small, st, []))
      .toBeCloseTo(estFinish(childRe(), small, st, []), 9);
  });

  test("deeper pocket reaching island2: guard prices as today", () => {
    // Reaches within a diameter of island2 — a step edge on
    // the proving face cannot be ruled out (wall_gap proof
    // names no side).
    expect(estFinish(childRe(6), tool, st, [sibling([85, 55, 120, 90])]))
      .toBeCloseTo(67.802, 3);
  });

  test("deeper pocket on the child right wall only: subtraction stands", () => {
    // Touches the child bbox side but reaches nowhere near
    // island2; the proving face is the notch (generator
    // flies 30 clipped, pin below).
    expect(estFinish(childRe(6), tool, st, [sibling([95, 45, 145, 95])]))
      .toBeCloseTo(46.896, 3);
  });

  test("deeper pocket disjoint: subtraction stands", () => {
    expect(estFinish(childRe(6), tool, st, [sibling([200, 20, 260, 80])]))
      .toBeCloseTo(46.896, 3);
  });
});

describe("estFinish: wall_gap_mm proves the parent clip beside a clean child", () => {
  test("parent wall_gap 6, bbox gaps wide: child contour only", () => {
    // Base: 31.895 (parent + island phantom 28.598).
    expect(estFinish(parentRe(6), tool, st, [])).toBeCloseTo(3.297, 3);
  });

  test("boundary: wall_gap 6.30 clipped, 6.34 flown at full price", () => {
    expect(estFinish(parentRe(6.3), tool, st, [])).toBeCloseTo(3.297, 3);
    expect(estFinish(parentRe(6.34), tool, st, [])).toBeCloseTo(31.895, 3);
  });

  test("absent wall_gap_mm: priced as today", () => {
    expect(estFinish(parentRe(), tool, st, [])).toBeCloseTo(31.895, 3);
  });

  test("both loops reentrant-clipped: est 0, no approach terms", () => {
    const L = childRe(6);
    L.est.islands![0]!.wall_gap_mm = 6;
    expect(estFinish(L, tool, st, [])).toBe(0);
  });
});

// Generator-level hostile (§0 first-hand): the reentrant
// forms fly only the unclipped loops; the est must agree.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426childreentrant-fix");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

type Pt = [number, number];
const rect = (b: B): Pt[] =>
  [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]];

function flyFinish(
  name: string,
  polys: Pt[][],
  layer: PlanInputLayer,
  neighbour?: PlanInputLayer,
) {
  const dir = mkdtempSync(join(SCRATCH, name + "-"));
  DIRS.push(dir);
  const poly = (lay: string, pts: Pt[]) =>
    `  0\nLWPOLYLINE\n  8\n${lay}\n 90\n${pts.length}\n 70\n1\n` +
    pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  let ents = polys.map((p) => poly("POCKET_D8.00", p)).join("");
  const layers: PlanInputLayer[] = [layer];
  if (neighbour) {
    ents += poly("POCKET_D12.00", rect(neighbour.est.bbox_mm as B));
    layers.push(neighbour);
  }
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3, job_id: name, config_snapshot: {}, z_top: 8.0,
    parts: [{ name: "P01", height_mm: 8, z_top: 8, top_z: 8 }],
    material: null, suggested_material: { x: 300, y: 300, thickness: 8 },
    layers,
    tool_plan: { chosen: "A", plans: [{ id: "A",
      tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30,
        plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3.0, stepover_mm: 2.54 }],
      layers: [{ operation: "pocket", kind: "finish", layer: "POCKET_D8.00",
        tool_id: "EM6.35", allowance_mm: 0, tabs: null }] }] },
    cut_order: ["drill", "pocket", "profile"],
  }, null, 2));
  const env = toolpathsEnvelope(dir) as {
    ok: boolean;
    toolpaths?: { operations: { moves: unknown[]; skipped: { reason: string }[] }[] };
  };
  expect(env.ok).toBe(true);
  const op = env.toolpaths!.operations[0]!;
  return {
    moves: op.moves.length,
    skipped: op.skipped.map((s) => s.reason),
    estS: estFinish(layer, tool, st, layers.slice(1)),
  };
}

const childPolys: Pt[][] = [
  rect([20, 20, 120, 120]),
  rect([35, 35, 105, 105]),
  [[45, 45], [95, 45], [95, 95], [76, 95], [76, 76], [45, 76], [45, 45]],
  rect([55, 55, 85, 70]),
];

describe("generator hostile: reentrant loops fly nothing", () => {
  test("child reentrant: flies 30 + clip skip, est parent+island", () => {
    const { moves, skipped, estS } = flyFinish("child", childPolys, childRe(6));
    expect(moves).toBe(30);
    expect(skipped).toEqual(["finish_clipped_by_island"]);
    expect(estS).toBeCloseTo(46.896, 3);
  });

  test("child reentrant + deeper right wall: flies 30, est parent+island", () => {
    const { moves, skipped, estS } = flyFinish(
      "child-right", childPolys, childRe(6), sibling([95, 45, 145, 95]));
    expect(moves).toBe(30);
    expect(skipped).toEqual(["finish_clipped_by_island"]);
    expect(estS).toBeCloseTo(46.896, 3);
  });

  test("parent reentrant: flies 11 + clip skip, est child only", () => {
    const polys: Pt[][] = [
      [[0, 0], [70, 0], [70, 70], [44, 70], [44, 44], [0, 44], [0, 0]],
      rect([14, 18, 54, 38]),
      rect([24, 23, 44, 33]),
    ];
    const { moves, skipped, estS } = flyFinish("parent", polys, parentRe(6));
    expect(moves).toBe(11);
    expect(skipped).toEqual(["finish_clipped_by_island"]);
    expect(estS).toBeCloseTo(3.297, 3);
  });
});
