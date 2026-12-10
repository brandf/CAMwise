// estFinish prices a clipped child loop inside a multi-loop
// merged layer (childreentrant §4.1 / childclipprice §4.2,
// v426childmultiloop).
//
// v426childclipprice taught estFinish per-loop child
// attribution for a SINGLE parent loop; a merged layer
// (loop_count >= 2) with child_outers and no complete
// loop_rings attribution got none, so a child loop clipped
// by its own island priced child + island contours the
// generator skips whole (finish_clipped_by_island). The
// child record carries its own bbox/perimeter, so the child
// clip is provable without splitting the merged parent
// contour: islands attribute to the smallest containing loop
// bbox (merged parent or a child), a child whose attributed
// island's bbox side gap proves the clip (gap < dia - 0.01,
// step-edge guard on the proving side) prices neither its
// wall contour nor its islands, and the merged parent loops
// price exactly as today. A parent-host island proving a
// clip against the merged bbox subtracts nothing: which
// parent loop clipped, and its perimeter share, are unknown
// without loop_rings (residual, priced as today).
//
// Measured §0 (battery_v426childmultiloop_2026-12-10.log,
// probe ~/workspace/tmp-scratch/v426childmultiloop/probe.ts,
// EM6.35 feed 30 plunge 10, depth 8, gap 5, stored/hand
// plan, sharp rects loop A outer 100 / island 70 / child 50
// / island2 10x20 gap 5 + disjoint loop B 60x60; merged
// perim 640, shrink 16, loop_count 2): generator flies
// outer + island + loop B (41 moves, clip skip on the child
// loop), flown nominal 62.167 s; base est 81.077, the
// clean-gap price — phantom 18.910 (child + island2, the
// childclipprice figure). Parent island gap 5 / child clean:
// generator 41 moves (child + island2 + loop B), est prices
// as today (merged parent contour unsplittable). A deeper
// pocket sharing the child's island-side wall rescues the
// child ring (75 moves, no skip) — the step-edge guard must
// keep the full price there.
//
// Run: bun test lib/pipeline/est_finish_child_multiloop.test.ts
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
function island(perim: number, bbox: B) {
  return {
    perim_mm: perim,
    bbox_mm: bbox,
    start_mm: [bbox[2], (bbox[1] + bbox[3]) / 2] as [number, number],
    outward_mm: [1, 0] as [number, number],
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

// Loop A outer 100 / island 70 / child 50 / island2 10x20
// (right gap to the child wall variable) + loop B 60x60 at
// x 200..260. Merged perim 640, shrink 16, bbox union.
// Contours: merged 589.200, island 299.949, child 174.600,
// island2 79.949 — clean price 81.077, child-clipped 62.167
// (§0).
const multiGap = (gap: number) => ({
  perimeter_mm: 640, depth_mm: 8, loop_count: 2, shrink: 16,
  bbox_mm: [20, 20, 260, 120] as B,
  island_count: 2,
  islands: [
    island(280, [35, 35, 105, 105]),
    island(60, [85 - gap, 60, 95 - gap, 80]),
  ],
  child_outers: [{
    bbox_mm: [45, 45, 95, 95] as B,
    perimeter_mm: 200, shrink: 8, start_mm: [95, 70] as [number, number],
  }],
});

describe("estFinish: clipped child in a multi-loop merged layer", () => {
  test("child island gap 5 < dia: merged parents + island only", () => {
    // Base: 81.077 (child + island2 phantom 18.910).
    expect(estFinish(pocket(multiGap(5)), tool, st, [])).toBeCloseTo(62.167, 3);
  });

  test("control gap 10: full price, no clip leak", () => {
    expect(estFinish(pocket(multiGap(10)), tool, st, [])).toBeCloseTo(81.077, 3);
  });

  test("boundary: gap 6.30 clipped, gap 6.34 flown at full price", () => {
    expect(estFinish(pocket(multiGap(6.3)), tool, st, [])).toBeCloseTo(62.167, 3);
    expect(estFinish(pocket(multiGap(6.34)), tool, st, [])).toBeCloseTo(81.077, 3);
  });

  test("parent island proves clip, child clean: priced as today", () => {
    // Island gap 5 to loop A's wall; generator flies child +
    // island2 + loop B (41 moves, §0) but the merged parent
    // contour cannot split without loop_rings, so nothing
    // subtracts — never zero the flown loop B / child.
    const est = multiGap(10);
    est.islands[0] = island(280, [45, 35, 115, 105]);
    expect(estFinish(pocket(est), tool, st, []))
      .toBeCloseTo(estFinish(pocket(est), tool, st), 9);
    expect(estFinish(pocket(est), tool, st, [])).toBeCloseTo(81.077, 3);
  });

  test("siblings unknown (absent): priced as today, never assumed none", () => {
    expect(estFinish(pocket(multiGap(5)), tool, st)).toBeCloseTo(81.077, 3);
  });

  test("smaller tool fits the child gap: priced, not clipped", () => {
    const small = makeEndmill(3.175, st);
    expect(estFinish(pocket(multiGap(5)), small, st, []))
      .toBeCloseTo(estFinish(pocket(multiGap(10)), small, st, []), 9);
  });

  test("invalid child bbox: attribution unprovable, priced as today", () => {
    const est = multiGap(5);
    est.child_outers[0]!.bbox_mm = [95, 45, 45, 95];
    expect(estFinish(pocket(est), tool, st, []))
      .toBeCloseTo(estFinish(pocket(est), tool, st), 9);
  });

  test("two children, one clipped: only the clipped child subtracts", () => {
    // Second clean child 30x30 inside loop B's area with no
    // island: its contour prices in both forms, so the
    // clipped form is exactly the one-child clipped price
    // plus the clean child's contour + entered terms.
    const est = multiGap(5);
    est.child_outers.push({
      bbox_mm: [215, 35, 245, 65] as B,
      perimeter_mm: 120, shrink: 8, start_mm: [245, 50] as [number, number],
    });
    const clean = multiGap(10);
    clean.child_outers.push({
      bbox_mm: [215, 35, 245, 65] as B,
      perimeter_mm: 120, shrink: 8, start_mm: [245, 50] as [number, number],
    });
    expect(estFinish(pocket(clean), tool, st, []) -
      estFinish(pocket(est), tool, st, [])).toBeCloseTo(18.909, 3);
  });
});

// Step-edge guard on the child proving side, multi-loop form.
function sibling(bbox: B): PlanInputLayer {
  return {
    layer: "POCKET_D12.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 12, floor_z: -4, est: { bbox_mm: bbox },
  };
}

describe("estFinish: step edge guards the multi-loop child clip", () => {
  test("deeper pocket sharing the child wall: priced as today", () => {
    expect(estFinish(pocket(multiGap(5)), tool, st, [sibling([95, 45, 145, 95])]))
      .toBeCloseTo(81.077, 3);
  });

  test("deeper pocket disjoint: subtraction stands", () => {
    expect(estFinish(pocket(multiGap(5)), tool, st, [sibling([300, 20, 360, 80])]))
      .toBeCloseTo(62.167, 3);
  });
});

// Generator-level hostile (§0 first-hand): the multi-loop
// rects fly 41 moves with finish_clipped_by_island; a deeper
// pocket sharing the child's right wall flies 75 and must
// price in full.
const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426childmultiloop-fix");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

function flyFinish(neighbour: "none" | "deeper-right") {
  const dir = mkdtempSync(join(SCRATCH, neighbour + "-"));
  DIRS.push(dir);
  const rect = (layer: string, b: B) =>
    `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n5\n 70\n1\n` +
    [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]]
      .map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  const loops: B[] = [
    [20, 20, 120, 120], [35, 35, 105, 105],
    [45, 45, 95, 95], [80, 60, 90, 80],
    [200, 20, 260, 80],
  ];
  let ents = loops.map((b) => rect("POCKET_D8.00", b)).join("");
  const layers: PlanInputLayer[] = [pocket(multiGap(5))];
  if (neighbour === "deeper-right") {
    ents += rect("POCKET_D12.00", [95, 45, 145, 95]);
    layers.push(sibling([95, 45, 145, 95]));
  }
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3, job_id: neighbour, config_snapshot: {}, z_top: 8.0,
    parts: [{ name: "P01", height_mm: 8, z_top: 8, top_z: 8 }],
    material: null, suggested_material: { x: 300, y: 200, thickness: 8 },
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
    estS: estFinish(layers[0]!, tool, st, layers.slice(1)),
  };
}

describe("generator hostile: clipped child in merged layer flies nothing", () => {
  test("control, no neighbour: flies 41 + clip skip, est parents+island", () => {
    const { moves, skipped, estS } = flyFinish("none");
    expect(moves).toBe(41);
    expect(skipped).toEqual(["finish_clipped_by_island"]);
    expect(estS).toBeCloseTo(62.167, 3);
  });

  test("deeper pocket sharing the child wall: flies 75, est priced", () => {
    const { moves, skipped, estS } = flyFinish("deeper-right");
    expect(moves).toBe(75);
    expect(skipped).toEqual([]);
    expect(estS).toBeCloseTo(81.077, 3);
  });
});
